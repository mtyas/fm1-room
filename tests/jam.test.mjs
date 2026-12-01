// node --test tests/
// Jamming: codes, who holds a knob, what may arrive from another player, and a host and
// guest talking over a pretend network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Locks, HOLD_MS } from "../js/jam/locks.js";
import { Host, Guest, newCode, readCode } from "../js/jam/net.js";
import { readAction, controlFor, readReplay, shared, HOST_ONLY } from "../js/jam/actions.js";
import { Transport } from "../js/transport.js";
import { SR } from "../js/timeline.js";

test("the first to touch a knob keeps it until three seconds after the last touch", () => {
  let now = 0;
  const locks = new Locks(() => now);
  assert.equal(HOLD_MS, 3000);
  assert.equal(locks.claim("d0.e2", 0), true);
  assert.equal(locks.claim("d0.e2", 1), false);
  assert.equal(locks.claim("d0.e3", 1), true, "another knob is free");
  now = 2500;
  assert.equal(locks.claim("d0.e2", 0), true, "touching again");
  now = 5400;
  assert.equal(locks.claim("d0.e2", 1), false, "2.9 s after the last touch");
  now = 5501;
  assert.equal(locks.claim("d0.e2", 1), true);
  assert.equal(locks.claim("d0.e2", 0), false, "now it is theirs");
  locks.drop(1);
  assert.equal(locks.owner("d0.e2"), null);
});

test("codes are readable and forgiving to type", () => {
  const code = newCode();
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(readCode(code.toLowerCase().replace("-", " ")), code);
  assert.equal(readCode("ABCD-EFG"), null);
  assert.equal(readCode("ABCD-EFG0"), null);
});

test("only well-formed touches are taken from another player", () => {
  assert.deepEqual(readAction({ name: "enc", deck: 2, args: [3, -1], tick: 12 }), { name: "enc", deck: 2, args: [3, -1], tick: 12 });
  for (const bad of [
    { name: "enc", deck: 16, args: [0, 1] }, { name: "enc", deck: 0, args: [9, 1] }, { name: "key", deck: 0, args: [99, true] },
    { name: "midi", deck: 0, args: [[0xf0, 1, 2]] }, { name: "param", args: ["master.level", 1] }, { name: "param", args: ["__proto__", 1] },
    { name: "factoryReset", deck: 0, args: [] }, { name: "constructor", args: [] }, { name: "load", deck: 0, args: [{ id: "x" }, "text"] }, null,
  ]) assert.equal(readAction(bad), null, JSON.stringify(bad));
  assert.equal(shared("ch.3.fader"), true);
  assert.deepEqual([shared("ch.15.pan"), shared("ch.16.pan")], [true, false]);
  assert.equal(shared("room.unplugged"), false, "my own listening stays mine");
  assert.ok(HOST_ONLY.has("remove") && HOST_ONLY.has("eject"));
  const load = readAction({ name: "load", deck: 1, args: [{ id: "a", repo: "javascript:1" }, new Uint8Array(10)] });
  assert.equal(load.args[0].repo, null);
  assert.equal(controlFor({ name: "pot", deck: 4, args: [1] }), "d4.pot");
  assert.equal(controlFor({ name: "key", deck: 4, args: [1, true] }), null, "keys are never locked");
  assert.deepEqual(readReplay([[999, "e", 1, 1], [1, "x", 0], [5, "k", 20, 1]]), [[250, "e", 1, 1], [5, "k", 20, 1]]);
});

/** PeerJS's shape, delivered through promises. */
function network() {
  const peers = new Map();
  let n = 0;
  const emitter = () => {
    const handlers = {};
    return { on(e, f) { (handlers[e] ||= []).push(f); }, emit(e, v) { for (const f of handlers[e] || []) f(v); } };
  };
  return class Peer {
    constructor(id = `guest${n++}`) {
      Object.assign(this, emitter());
      this.id = id;
      peers.set(id, this);
      queueMicrotask(() => this.emit("open"));
    }
    connect(id) {
      const mine = { ...emitter(), open: false }, theirs = { ...emitter(), open: false };
      const wire = (a, b) => {
        a.send = (m) => { const copy = structuredClone(m); queueMicrotask(() => b.emit("data", copy)); };
        a.close = () => { if (!a.open && !b.open) return; a.open = b.open = false; queueMicrotask(() => { a.emit("close"); b.emit("close"); }); };
      };
      wire(mine, theirs);
      wire(theirs, mine);
      queueMicrotask(() => {
        if (!peers.has(id)) return this.emit("error", { type: "peer-unavailable" });
        peers.get(id).emit("connection", theirs);
        mine.open = theirs.open = true;
        theirs.emit("open");
        mine.emit("open");
      });
      return mine;
    }
    destroy() { peers.delete(this.id); }
  };
}
const settle = () => new Promise((ok) => setTimeout(ok, 30));

test("a guest is let in, sends touches, holds knobs, and is released on leaving", async () => {
  const Peer = network();
  const got = [], left = [], heard = [];
  let letIn = true;
  const host = new Host({
    hello: async (begin) => { begin(); host.broadcast({ t: "act", n: "during" }); return { session: new Uint8Array([1]) }; },
    action: (m, p) => got.push([p, m.name]), left: (p) => left.push(p), ask: async () => letIn, changed() {},
  });
  await host.start(Peer, "ABCD-EFGH");
  const guest = new Guest({ welcome() {}, message: (m) => heard.push(m), closed: (why) => heard.push({ t: "closed", why }) });
  const hello = await guest.join(Peer, "ABCD-EFGH");
  assert.equal(hello.you, 1);
  await settle();
  assert.deepEqual(heard.map((m) => m.n), ["during"], "a touch during the welcome follows it");
  assert.equal(host.players, 2);

  guest.send({ t: "act", name: "key", deck: 0, args: [1, true] });
  assert.equal(guest.claim("d0.e1"), true);
  await settle();
  assert.deepEqual(got, [[1, "key"]]);
  assert.equal(host.claim("d0.e1"), false, "the guest has it");
  assert.deepEqual(host.others().map(([c, p]) => [c, p]), [["d0.e1", 1]]);
  assert.ok(Math.abs(guest.offset) < 20, "clocks compared");

  guest.leave();
  host.leave(1);
  assert.deepEqual(left, [1]);
  assert.equal(host.claim("d0.e1"), true);

  letIn = false;
  const other = new Guest({ welcome() {}, message() {}, closed() {} });
  await assert.rejects(() => other.join(Peer, "ABCD-EFGH"), /did not let you in/);
  await assert.rejects(() => new Guest({}).join(Peer, "WXYZ-2345"), /no jam is open/);
  host.stop();
  guest.leave();
  other.leave();
});

/** A transport over pretend audio, with one deck that notes what it is told. */
function room(mode = "midi") {
  let frame = SR;
  const log = [];
  const deck = {
    mode, running: false, send: (m) => log.push(m),
    startAt(at, o) { this.running = true; log.push({ start: at, ...o }); },
    stopAt(at) { this.running = false; log.push({ stop: at }); },
  };
  const transport = new Transport({ lead: 1792, now: () => frame, setTempo() {}, ctx: {} }, () => [deck]);
  return { transport, deck, log, at: (f) => { frame = f; } };
}

test("a guest's transport starts with the host's and stays on its beat", () => {
  const r = room();
  const ahead = r.transport.soon() + SR / 2; // news that arrives in good time
  r.transport.adopt({ playing: true, bpm: 100, tick: 0, frame: ahead });
  assert.equal(r.transport.playing, true);
  assert.equal(r.log.find((m) => m.start !== undefined).start, ahead);
  r.at(SR * 5);
  r.log.length = 0;
  r.transport.adopt({ playing: true, bpm: 100, tick: 0, frame: ahead });
  assert.equal(r.log.filter((m) => m.type === "tempo").length, 0, "already in step");
  r.transport.adopt({ playing: true, bpm: 100, tick: 0, frame: ahead + 400 }); // 9 ms adrift
  assert.equal(r.log.filter((m) => m.type === "tempo").length, 1);
  r.transport.adopt({ playing: false, bpm: 100, tick: 0, frame: ahead });
  assert.equal(r.transport.playing, false);
  assert.ok(r.log.some((m) => m.stop !== undefined));
});

test("late news: a clocked FM-1 catches up, a PLAY-button one waits for a bar", () => {
  for (const mode of ["midi", "play"]) {
    const r = room(mode);
    const past = r.transport.soon() - 2000;
    r.transport.adopt({ playing: true, bpm: 120, tick: 0, frame: past });
    const start = r.log.find((m) => m.start !== undefined);
    if (mode === "midi") assert.equal(start.rewind, true);
    else assert.equal(start.start, past + 2 * SR);
  }
});

test("a guest's buttons ask the host", () => {
  const r = room();
  const asked = [];
  r.transport.delegate = (name, v) => asked.push([name, v]);
  r.transport.toggle();
  r.transport.setBpm(133);
  r.transport.setBpm(99, "system");
  assert.deepEqual(asked, [["transport", true], ["bpm", 133]]);
  assert.equal(r.transport.playing, false);
  assert.equal(r.transport.bpm, 120);
});
