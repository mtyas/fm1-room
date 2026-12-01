// node --test tests/
// The clock: following jittery external ticks, extreme tempos, and sending the clock out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ClockFollower, ClockSync, ClockOut } from "../js/clock.js";
import { Transport } from "../js/transport.js";
import { Engine } from "../js/worker/engine.js";
import { SR, BLOCK, tickFrame } from "../js/timeline.js";

const memory = () => { let v = {}; return { load: () => structuredClone(v), save: (n) => { v = structuredClone(n); } }; };
const msPerTick = (bpm) => 60000 / bpm / 24;
let seed = 7;
const jitter = (ms) => { seed = (seed * 48271) % 2147483647; return ((seed / 2147483647) * 2 - 1) * ms; };

test("the follower measures slow, normal and very fast clocks through jitter", () => {
  for (const bpm of [1, 37.5, 120, 999]) {
    const f = new ClockFollower();
    for (let i = 0; i < 300; i++) f.tick(1000 + i * msPerTick(bpm) + jitter(1.5));
    assert.ok(Math.abs(f.bpm - bpm) / bpm < 0.005, `${bpm}: measured ${f.bpm}`);
    assert.ok(Math.abs(f.timeOf(299) - (1000 + 299 * msPerTick(bpm))) < 1, `${bpm}: phase`);
  }
});

test("the follower settles on a new tempo quickly", () => {
  const f = new ClockFollower();
  let t = 0;
  for (let i = 0; i < 100; i++) f.tick((t += msPerTick(90)));
  for (let i = 0; i < 30; i++) f.tick((t += msPerTick(300)));
  assert.ok(Math.abs(f.bpm - 300) < 2, `${f.bpm}`);
});

/** A room with pretend audio and one clocked deck on a dry engine. Wall time drives everything. */
function rig(mode = "midi") {
  let frame = 0;
  const audio = { lead: 1792, now: () => frame, setTempo() {}, ctx: {} };
  const engine = new Engine({}, 120);
  const out = [];
  engine.midi = (b) => out.push({ frame: engine.pos, byte: b[0] });
  engine.key = (id, down) => out.push({ frame: engine.pos, key: id, down });
  engine.run = () => 0;
  engine.setSync(mode, 0);
  const deck = {
    mode, running: false,
    send(m) {
      if (m.type === "transport") engine.setTransport(m.state);
      else if (m.type === "tempo") engine.changeTempo(m);
      else if (m.type === "event") engine.schedule({ ...m.event });
    },
    startAt(at, o = {}) { this.running = true; this.send({ type: "event", event: { kind: mode === "midi" ? (o.resume ? "continue" : "start") : "play", at, rewind: o.rewind } }); },
    stopAt(at) { this.running = false; this.send({ type: "event", event: { kind: mode === "midi" ? "stop" : "play", at } }); },
  };
  const transport = new Transport(audio, () => [deck]);
  const time = { now: () => (frame / SR) * 1000, frameAt: (ms) => (ms / 1000) * SR, timeOf: (f) => (f / SR) * 1000 };
  const sync = new ClockSync(transport, time, memory());
  /** Advance to wall time `ms`; the engine renders `lead` ahead as the real decks do. */
  const advance = (ms) => {
    frame = Math.floor(time.frameAt(ms) / 128) * 128;
    while (engine.pos < frame + audio.lead) { engine.dispatch(engine.pos + BLOCK); engine.pos += BLOCK; }
  };
  return { engine, out, deck, transport, sync, time, advance };
}

for (const bpm of [20, 128, 400]) {
  test(`an external ${bpm} BPM clock takes over, and the deck's ticks line up with it`, () => {
    const r = rig();
    r.sync.set({ source: "auto" });
    const step = msPerTick(bpm), start = 2000, ticks = Math.ceil(12000 / step);
    // clock runs before Start, as most gear sends it
    let t = 500;
    for (; t < start - 5; t += step) { r.advance(t); r.sync.message("gear", 0xf8, t + jitter(1)); }
    r.advance(start - 2);
    r.sync.message("gear", 0xfa, start - 2);
    const beats = [];
    for (let i = 0; i < ticks; i++) {
      const at = start + i * step;
      beats.push(at);
      r.advance(at);
      r.sync.message("gear", 0xf8, at + jitter(1));
      r.sync.watch(at);
    }
    assert.equal(r.transport.external, true);
    assert.ok(Math.abs(r.transport.bpm - bpm) / bpm < 0.01, `tempo ${r.transport.bpm}`);
    const startAt = r.out.findIndex((e) => e.byte === 0xfa);
    assert.ok(startAt >= 0, "the deck got Start");
    const sent = r.out.slice(startAt + 1).filter((e) => e.byte === 0xf8);
    const external = Math.floor((r.engine.pos / SR * 1000 - start) / step);
    assert.ok(Math.abs(sent.length - external) <= 2, `tick count: sent ${sent.length}, external ${external}`);
    // once settled, tick n leaves the room when the external tick n arrives
    for (let n = Math.floor(sent.length / 2); n < Math.min(sent.length, beats.length); n++) {
      const error = (sent[n].frame / SR) * 1000 - (start + n * step);
      assert.ok(Math.abs(error) < 6, `tick ${n} off by ${error.toFixed(1)} ms`);
    }
  });
}

test("the external Stop stops, and losing the clock hands the tempo back", () => {
  const r = rig();
  r.sync.set({ source: "gear" });
  let t = 100;
  r.sync.message("other", 0xf8, t);
  assert.equal(r.sync.port, null, "only the chosen port is followed");
  r.sync.message("gear", 0xfa, t);
  for (let i = 0; i < 96; i++, t += msPerTick(150)) { r.advance(t); r.sync.message("gear", 0xf8, t); }
  assert.equal(r.transport.playing, true);
  r.sync.message("gear", 0xfc, t);
  assert.equal(r.transport.playing, false);
  r.transport.setBpm(77);
  assert.notEqual(r.transport.bpm, 77, "the external clock still leads");
  r.sync.watch(t + 5000);
  assert.equal(r.transport.external, false);
  r.transport.setBpm(77);
  assert.equal(r.transport.bpm, 77);
});

test("the room's clock runs from 1 to 999 BPM, and a change at 1 BPM is immediate", () => {
  const r = rig();
  r.transport.setBpm(5000);
  assert.equal(r.transport.bpm, 999);
  r.transport.setBpm(0.01);
  assert.equal(r.transport.bpm, 1);
  r.advance(100);
  r.transport.start();
  r.advance(1000);
  const before = r.out.filter((e) => e.byte === 0xf8).length;
  r.transport.setBpm(600); // the next 1 BPM tick would be over a second away
  r.advance(1600);
  const after = r.out.filter((e) => e.byte === 0xf8).length - before;
  assert.ok(after > 60, `${after} ticks in the 0.4 s after the change`);
});

test("start quantise: bar, beat or at once", () => {
  const r = rig();
  r.transport.start();
  r.advance(3000);
  const soon = r.transport.soon();
  r.transport.quantize = "now";
  assert.equal(r.transport.launch(), soon);
  r.transport.quantize = "beat";
  const beat = r.transport.launch();
  assert.ok(beat >= soon && beat - soon <= SR / 2 + 1);
  r.transport.quantize = "bar";
  const bar = r.transport.launch();
  assert.ok(bar >= soon && Math.abs(((bar - r.transport.t.epoch) / (SR * 2)) % 1) < 1e-3);
});

test("the clock goes to hardware outputs: Start before the first tick, evenly spaced", () => {
  const r = rig();
  const sent = [];
  r.sync.set({ outputs: ["synth"] });
  const out = new ClockOut(r.transport, r.time, r.sync, (port, bytes, when) => sent.push({ port, byte: bytes[0], when }));
  r.transport.onstart = (frame, status) => out.message(status, frame);
  r.advance(100);
  r.transport.setBpm(150);
  r.transport.start();
  for (let ms = 100; ms < 3000; ms += 25) { r.advance(ms); out.pump(ms); }
  const startMsg = sent.find((m) => m.byte === 0xfa);
  const first = tickFrame(r.transport.t, 0) / SR * 1000;
  assert.ok(Math.abs(startMsg.when - first) < 1);
  const ticks = sent.filter((m) => m.byte === 0xf8 && m.when > first - 0.01).map((m) => m.when).sort((a, b) => a - b);
  assert.ok(ticks.length > 100);
  for (let i = 1; i < ticks.length; i++) assert.ok(Math.abs(ticks[i] - ticks[i - 1] - msPerTick(150)) < 0.05, `gap ${i}: ${ticks[i] - ticks[i - 1]}`);
});
