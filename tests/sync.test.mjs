// node --test tests/
// The timeline and the engine under Node: do decks that join at different moments get
// identical clock ticks, and do real firmwares follow them?
// Engine tests use any packages in tests/packages/ or in FM1_PACKAGES; without them they skip.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { Engine } from "../js/worker/engine.js";
import { SR, BLOCK, alignBlock, framesPerTick, tickAt, tickFrame, nextBar, TICKS_PER_BAR } from "../js/timeline.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const packages = process.env.FM1_PACKAGES || path.join(here, "packages");
const wasm = readFileSync(path.join(here, "../vendor/fm1-emu/fm1_web.wasm"));

/** An engine's timeline logic without a machine: records what it would send. */
function dryEngine(mode = "midi", nudge = 0) {
  const log = [];
  const engine = new Engine({}, 120);
  engine.midi = (b) => log.push({ frame: engine.pos, midi: b[0] });
  engine.key = (id, down) => log.push({ frame: engine.pos, key: id, down });
  engine.run = () => 0;
  engine.onTick = (tick, frame) => log.push({ tick, at: frame });
  engine.setSync(mode, nudge);
  return { engine, log, advance(until) { while (engine.pos < until) { engine.dispatch(engine.pos + BLOCK); engine.pos += BLOCK; } } };
}

test("tick positions and bar lines", () => {
  const t = { epoch: 1000, epochTick: 0, bpm: 120 };
  assert.equal(framesPerTick(120), 918.75);
  assert.equal(tickFrame(t, TICKS_PER_BAR), 1000 + 2 * SR);
  assert.equal(tickAt(t, 1000 + SR), 48);
  assert.deepEqual(nextBar(t, 1001), { tick: 96, frame: 1000 + 2 * SR });
  assert.deepEqual(nextBar(t, 1000), { tick: 0, frame: 1000 });
});

test("decks joining at different times get the same ticks, through a tempo change", () => {
  const start = { playing: true, bpm: 128, epoch: 12800, epochTick: 0 };
  const a = dryEngine(), b = dryEngine();
  a.engine.setTransport(start);
  b.engine.setTransport(start);
  a.engine.seek(0);
  b.engine.seek(alignBlock(100_000)); // joins late
  const tick = 400, at = tickFrame(start, tick);
  for (const d of [a, b]) d.engine.changeTempo({ at, tick, bpm: 93 });
  a.advance(SR * 20);
  b.advance(SR * 20);
  const ticks = (d) => new Map(d.log.filter((e) => e.tick !== undefined).map((e) => [e.tick, e.at]));
  const ta = ticks(a), tb = ticks(b);
  assert.ok(tb.size > 500);
  for (const [n, frame] of tb) assert.ok(Math.abs(ta.get(n) - frame) < 1e-6, `tick ${n}`);
  assert.ok(Math.abs(ta.get(401) - ta.get(400) - framesPerTick(93)) < 1e-6);
  assert.ok(Math.abs(ta.get(400) - ta.get(399) - framesPerTick(128)) < 1e-6);
});

test("Start goes out before the clock tick on the same frame; PLAY is pressed on the bar", () => {
  const t = { playing: true, bpm: 120, epoch: 6400, epochTick: 0 };
  const midi = dryEngine("midi"), play = dryEngine("play");
  for (const d of [midi, play]) {
    d.engine.setTransport(t);
    d.engine.seek(0);
    d.engine.schedule({ kind: d === midi ? "start" : "play", at: 6400 });
    d.advance(SR);
  }
  const bytes = midi.log.filter((e) => e.midi && e.frame >= 6400).slice(0, 2).map((e) => e.midi);
  assert.deepEqual(bytes, [0xfa, 0xf8]);
  assert.ok(!play.log.some((e) => e.midi), "a PLAY-button deck gets no MIDI");
  const presses = play.log.filter((e) => e.key !== undefined);
  assert.deepEqual(presses.map((e) => e.down), [true, false]);
  assert.ok(Math.abs(presses[0].frame - 6400) < BLOCK);
});

test("a nudge shifts this deck's events", () => {
  const t = { playing: true, bpm: 120, epoch: 6400, epochTick: 0 };
  const late = dryEngine("play", 1280);
  late.engine.setTransport(t);
  late.engine.seek(0);
  late.engine.schedule({ kind: "play", at: 6400 });
  late.advance(SR);
  assert.ok(Math.abs(late.log.find((e) => e.down).frame - 7680) < BLOCK);
});

// ------------------------------------------------------------------ with real firmware

const pkg = (name) => { const f = path.join(packages, `${name}.fwsc`); return existsSync(f) ? readFileSync(f) : null; };

async function boot(bytes, options = {}) {
  const module = await WebAssembly.compile(wasm);
  return Engine.boot(module, { pkg: new Uint8Array(bytes), mhz: 120, ...options });
}

function render(engine, until, each) {
  const l = new Float32Array(BLOCK), r = new Float32Array(BLOCK);
  while (engine.pos < until) { engine.render(l, r); each?.(); }
}

/** Where Felucca's playhead is: the brightest column in the step dashes at the foot of its home screen. */
function playhead(engine) {
  const lcd = engine.lcd();
  let best = 120, at = null;
  for (let y = 196; y < 224; y++) {
    for (let x = 0; x < 240; x++) {
      const p = lcd[y * 240 + x], light = (p >> 11) * 2 + ((p >> 5) & 63) + (p & 31) * 2;
      if (light > best) { best = light; at = x; }
    }
  }
  return at;
}

const felucca = pkg("felucca");
test("Felucca follows the room tempo after the macro, and keeps the setting", { skip: !felucca && "no felucca.fwsc", timeout: 240_000 }, async () => {
  const { recipeFor } = await import("../js/recipes.js");
  let sectors;
  for (const bpm of [90, 150]) { // neither is its own 120
    const engine = await boot(felucca);
    engine.skip(3500);
    for (const step of recipeFor({ id: "felucca" }).macro) engine.macroStep(step);
    engine.setSync("midi", 0);
    engine.setTransport({ playing: true, bpm, epoch: SR, epochTick: 0 });
    engine.seek(0);
    engine.schedule({ kind: "start", at: SR });
    let steps = 0, last = null;
    render(engine, SR * 8, () => {
      if (engine.pos % (BLOCK * 4)) return;
      const at = playhead(engine);
      if (engine.pos > SR * 2 && last !== null && at !== last) steps++;
      last = at;
    });
    const expected = (6 * bpm * 4) / 60; // sixteenths in the six seconds counted
    assert.ok(Math.abs(steps - expected) <= 2, `${bpm} BPM: ${steps} steps, expected about ${expected}`);
    sectors = engine.savedSectors();
  }
  assert.equal(sectors.byteLength % 4100, 0);
  if (sectors.byteLength) assert.equal((await boot(felucca, { sectors })).restored, true);
});

for (const name of ["felucca", "x0x", "amb", "melodee"]) {
  const bytes = pkg(name);
  test(`${name}: boots and renders in real time or better`, { skip: !bytes && `no ${name}.fwsc`, timeout: 240_000 }, async () => {
    const engine = await boot(bytes);
    engine.skip(3500);
    engine.seek(0);
    const t0 = performance.now();
    render(engine, SR * 4);
    const speed = 4000 / (performance.now() - t0);
    assert.ok(!engine.halted);
    console.log(`  ${name}: ${speed.toFixed(1)}x real time on one core at 120 MHz, starved ${engine.starved}`);
    assert.ok(speed > 1);
  });
}
