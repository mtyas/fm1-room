// node --test tests/
// The main keyboard, port routing and mixer learn, with pretend ports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MainKeyboard, MidiRouter, unitFrom } from "../js/midi.js";
import { params } from "../js/params.js";

const memory = (initial = {}) => { let v = initial; return { load: () => structuredClone(v), save: (n) => { v = structuredClone(n); } }; };

function rig({ decks = [0, 1, 2], channels = {} } = {}) {
  const sent = [];            // [destination, ...bytes]
  let selected = 0, plays = 0;
  const room = {
    decks: () => decks,
    selected: () => selected,
    deckChannel: (i) => router.deckSettings(i).send === "auto" ? channels[i] || 0 : router.deckSettings(i).send,
    sendDeck: (i, b) => sent.push([i, ...b]),
    sendOutput: (key, b) => sent.push([key, ...b]),
    play: () => plays++,
  };
  const keyboard = (room.keyboard = new MainKeyboard(room, memory()));
  const router = new MidiRouter(room, { store: memory() });
  const port = (name) => ({ id: name, name, manufacturer: "", state: "connected", onmidimessage: null });
  const inputs = new Map([["pad", port("pad")], ["keys", port("keys")]]);
  const access = { inputs, outputs: new Map(), onstatechange: null };
  const take = () => sent.splice(0);
  const play = (name, ...data) => inputs.get(name).onmidimessage({ data });
  return { room, keyboard, router, access, inputs, take, play, select: (i) => { selected = i; }, plays: () => plays };
}

test("the keyboard follows the selected FM-1 and releases a note where it began", () => {
  const r = rig();
  r.keyboard.noteOn("a", 60, 90);
  assert.deepEqual(r.take(), [[0, 0x90, 60, 90]]);
  r.select(2);
  r.keyboard.noteOff("a");
  assert.deepEqual(r.take(), [[0, 0x80, 60, 0]]);
});

test("several destinations, each on its own channel; a chosen channel overrides", () => {
  const r = rig({ channels: { 1: 10 } });
  r.keyboard.set({ decks: [1], outputs: ["Real FM-1"] });
  r.take();
  r.keyboard.noteOn("a", 36, 100);
  assert.deepEqual(r.take(), [[0, 0x90, 36, 100], [1, 0x99, 36, 100], ["Real FM-1", 0x90, 36, 100]]);
  r.keyboard.noteOff("a");
  r.take();
  r.keyboard.set({ channel: 3, followSelected: false });
  r.take();
  r.keyboard.noteOn("b", 40, 1);
  assert.deepEqual(r.take(), [[1, 0x92, 40, 1], ["Real FM-1", 0x92, 40, 1]]);
});

test("latch holds a note until it is played again; panic ends everything", () => {
  const r = rig();
  r.keyboard.setLatch(true);
  r.keyboard.noteOn("pointer:1", 64, 80);
  r.keyboard.noteOff("pointer:1");
  assert.deepEqual(r.take(), [[0, 0x90, 64, 80]]);
  r.keyboard.noteOn("pointer:2", 64, 80);
  assert.deepEqual(r.take(), [[0, 0x80, 64, 0]]);
  r.keyboard.noteOn("pointer:3", 65, 80);
  r.take();
  r.keyboard.panic();
  const out = r.take();
  assert.ok(out.some((m) => m[0] === 0 && m[1] === 0x80 && m[2] === 65));
  assert.ok(out.some((m) => m[0] === 2 && m[1] === 0xbf && m[2] === 123));
  assert.equal(r.keyboard.held.size, 0);
});

test("a new port plays the main keyboard; clock from hardware is ignored", async () => {
  const r = rig();
  await r.router.enable(async () => r.access);
  r.play("keys", 0x90, 60, 70);
  assert.deepEqual(r.take(), [[0, 0x90, 60, 70]]);
  r.play("keys", 0xf8);
  r.play("keys", 0xfa);
  assert.deepEqual(r.take(), []);
  r.play("keys", 0x80, 60, 0);
  assert.deepEqual(r.take(), [[0, 0x80, 60, 0]]);
});

test("a port routed straight to FM-1s: channel filter, remap, and matching note-off", async () => {
  const r = rig({ channels: { 2: 2 } });
  await r.router.enable(async () => r.access);
  r.router.setRoute("pad", "keys", false);
  r.router.setRoute("pad", 1, true);
  r.router.setRoute("pad", 2, true);
  r.router.setDeck(1, { accept: 10, send: 3 });
  r.play("pad", 0x90, 36, 100); // channel 1: FM-1 2 takes only channel 10
  assert.deepEqual(r.take(), [[2, 0x91, 36, 100]]);
  r.play("pad", 0x99, 38, 100);
  assert.deepEqual(r.take(), [[1, 0x92, 38, 100], [2, 0x91, 38, 100]]);
  r.router.setDeck(1, { send: 5 }); // changed while the note is down
  r.play("pad", 0x99, 38, 0);
  assert.deepEqual(r.take(), [[1, 0x82, 38, 0], [2, 0x81, 38, 0]]);
});

test("unrouting or unplugging a port ends its notes", async () => {
  const r = rig();
  await r.router.enable(async () => r.access);
  r.router.setRoute("pad", 1, true);
  r.play("pad", 0x90, 50, 100);
  r.take();
  r.inputs.delete("pad");
  r.access.onstatechange();
  const out = r.take();
  assert.ok(out.some((m) => m[0] === 1 && m[1] === 0x80 && m[2] === 50), "direct note ended");
  assert.ok(out.some((m) => m[0] === 0 && m[1] === 0x80 && m[2] === 50), "keyboard note ended");
});

test("mixer learn: a knob to a fader, a button to mute and to play", async () => {
  const r = rig();
  await r.router.enable(async () => r.access);
  r.router.setLearning(true);
  assert.equal(r.router.pick("ch.0.fader"), true);
  r.play("pad", 0xb0, 7, 10);
  r.router.pick("ch.0.mute");
  r.play("pad", 0x90, 40, 127);
  r.router.pick("transport.play");
  r.play("pad", 0xb0, 41, 127);
  r.router.setLearning(false);
  assert.equal(r.router.state.mappings.length, 3);
  assert.ok(r.router.routes("pad").has("mixer"));
  r.take();

  r.play("pad", 0xb0, 7, 127);
  assert.equal(params.get("ch.0.fader"), 1);
  r.play("pad", 0xb0, 7, 0);
  assert.equal(params.get("ch.0.fader"), 0);
  assert.deepEqual(r.take(), [], "a mapped control does not reach the instruments");

  params.set("ch.0.mute", 0);
  r.play("pad", 0x80, 40, 0);
  r.play("pad", 0x90, 40, 127);
  assert.equal(params.get("ch.0.mute"), 1);
  r.play("pad", 0x80, 40, 0);
  assert.equal(params.get("ch.0.mute"), 1, "release does nothing");
  r.play("pad", 0x90, 40, 127);
  assert.equal(params.get("ch.0.mute"), 0);

  r.play("pad", 0xb0, 41, 0);
  r.play("pad", 0xb0, 41, 127);
  r.play("pad", 0xb0, 41, 127);
  assert.equal(r.plays(), 1, "once per press");

  r.play("keys", 0xb0, 7, 99); // the same number on another port is not mapped
  assert.equal(params.get("ch.0.fader"), 0);
});

test("a note cannot be learned onto a knob; relearning replaces", async () => {
  const r = rig();
  await r.router.enable(async () => r.access);
  r.router.setLearning(true);
  r.router.pick("ch.1.pan");
  r.play("pad", 0x90, 40, 127);
  assert.equal(r.router.state.mappings.length, 0);
  r.play("pad", 0xb0, 10, 64);
  r.router.pick("ch.1.pan");
  r.play("pad", 0xb0, 11, 64);
  assert.deepEqual(r.router.state.mappings.map((m) => m.number), [11]);
});

test("64 is the middle of centred controls", () => {
  assert.equal(unitFrom("ch.0.pan", 64), 0.5);
  assert.equal(unitFrom("ch.0.high", 64), 0.5);
  assert.equal(unitFrom("ch.0.high", 127), 1);
  assert.equal(unitFrom("ch.0.fader", 127), 1);
});
