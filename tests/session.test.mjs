// node --test tests/
// Session files: a round trip, and what a hostile or damaged file is not allowed to do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { encode, decode, check, encodeLink, decodeLink, fileName, FORMAT } from "../js/session.js";

const pkg = Uint8Array.from({ length: 200_000 }, (_, i) => (i * 31) & 255);
const flash = new Uint8Array(4100 * 3).fill(7);

const sample = () => ({
  name: "Jam", saved: "2026-12-01T10:00:00Z", bpm: 133.5,
  mix: { "ch.0.fader": 0.5, "ch.3.high": -6, "rev.size": 4, "master.level": 0.7 },
  clock: { quantize: "beat", source: "internal", outputs: ["Real FM-1"], offsetMs: -12 },
  keyboard: { followSelected: false, decks: [0, 3], outputs: [], channel: 2, octave: 3, velocity: 90, touchVelocity: false },
  midi: { routes: { Pad: ["keys", "mixer", 3] }, decks: { 3: { accept: 10, send: "auto" } }, mappings: [{ port: "Pad", kind: "cc", channel: 1, number: 7, target: "ch.0.fader" }] },
  decks: [
    { index: 0, entry: { id: "felucca", name: "Felucca", version: "1.8.4", repo: "https://example.org/r" }, pkg, flash, mode: "midi", nudge: -5, mhz: 160, powered: true, pot: 512 },
    { index: 3, entry: null, pkg: null, flash: null, mode: "play", nudge: 0, mhz: 120, powered: false, pot: 900 },
  ],
});

test("a session comes back as it was saved", async () => {
  const file = await encode(sample());
  assert.deepEqual([...file.slice(0, 2)], [0x1f, 0x8b]);
  const s = await decode(file);
  const want = sample();
  assert.equal(s.name, "Jam");
  assert.equal(s.bpm, 133.5);
  assert.deepEqual(s.mix, want.mix);
  assert.deepEqual(s.clock, want.clock);
  assert.deepEqual(s.keyboard, want.keyboard);
  assert.deepEqual(s.midi, want.midi);
  assert.deepEqual(s.decks[0].pkg, pkg);
  assert.deepEqual(s.decks[0].flash, flash);
  assert.equal(s.decks[0].entry.name, "Felucca");
  assert.equal(s.decks[0].mhz, 160);
  assert.equal(s.decks[1].entry, null);
});

test("other files are refused", async () => {
  await assert.rejects(() => decode(new TextEncoder().encode("hello")), /not an FM-1 Room session/);
  await assert.rejects(() => decode(new TextEncoder().encode('{"format":"other"}')), /not an FM-1 Room session/);
  assert.throws(() => check({ format: FORMAT, version: 99, decks: [] }), /newer version/);
  assert.throws(() => check({ format: FORMAT, version: 1, decks: [] }), /no FM-1s/);
  const damaged = { format: FORMAT, version: 1, decks: [{ index: 0, entry: { id: "x" }, flash: btoa("short") }] };
  assert.throws(() => check(damaged), /damaged/);
});

test("values from a file are limited to what the room understands", () => {
  const s = check({
    format: FORMAT, version: 1, bpm: 1e9,
    mix: { "ch.0.fader": 50, "ch.99.fader": 1, "ch.0.__proto__": 1, "ch.0.constructor": 1, toString: 1, "nonsense": 3 },
    midi: { routes: { a: ["keys", 99, "x", 2] }, mappings: [{ target: "nonsense", kind: "cc" }, { target: "transport.play", kind: "sysex" }] },
    clock: { quantize: "never", outputs: [5, "ok"] },
    decks: [
      { index: 0, entry: { id: "a", repo: "javascript:alert(1)", package: "file:///etc/passwd" }, mode: "evil", mhz: 99999, pot: -4 },
      { index: 0, entry: { id: "again" } },
      { index: 400, entry: { id: "far" } },
    ],
  });
  assert.equal(s.bpm, 999);
  assert.deepEqual(s.mix, { "ch.0.fader": 1 });
  assert.deepEqual(s.midi.routes, { a: ["keys", 2] });
  assert.deepEqual(s.midi.mappings, []);
  assert.deepEqual(s.clock, { quantize: "bar", source: "internal", outputs: ["ok"], offsetMs: 0 });
  assert.equal(s.decks.length, 1);
  assert.deepEqual([s.decks[0].entry.repo, s.decks[0].entry.package, s.decks[0].mode, s.decks[0].mhz, s.decks[0].pot], [null, null, "play", 100, 0]);
});

test("a session name makes a safe file name", () => {
  assert.equal(fileName('my set: "one"/two'), "my set- -one-two.fm1room");
  assert.equal(fileName("..\\..\\x").includes("\\"), false);
  assert.equal(fileName(""), "session.fm1room");
});

test("a link carries the setup, and saved data only when asked", async () => {
  const session = sample();
  session.decks[0].hash = "0123456789abcdef0123";
  session.decks.push({ index: 1, entry: { id: "local:x/y.fwsc", name: "mine", mine: true }, flash, hash: "ab".repeat(10), mode: "play", nudge: 0, mhz: 120, powered: true, pot: 900 });
  const plain = await encodeLink(session);
  const full = await encodeLink(session, { data: true });
  assert.match(plain, /^z[A-Za-z0-9_-]+$/);
  assert.ok(plain.length < 600, `${plain.length}`);
  assert.ok(full.length > plain.length && full.length < 1500, `${full.length}`);
  const a = await decodeLink(plain);
  assert.equal(a.bpm, 133.5);
  assert.deepEqual(a.mix, session.mix);
  assert.equal(a.decks[0].id, "felucca");
  assert.equal(a.decks[0].flash, null);
  assert.equal(a.midi, undefined, "no MIDI ports in a link");
  const b = await decodeLink(full);
  assert.deepEqual(b.decks[0].flash, flash);
  assert.equal(b.decks[0].hash, session.decks[0].hash);
  const own = b.decks.find((d) => d.index === 1);
  assert.deepEqual([own.id, own.own, own.flash], [null, "mine", null], "your own firmware and its data stay out");
});

test("a damaged or hostile link is refused or trimmed", async () => {
  await assert.rejects(() => decodeLink("zAAAA"), /damaged/);
  await assert.rejects(() => decodeLink("<script>"), /damaged/);
  await assert.rejects(() => decodeLink(""), /damaged/);
  const code = `j${Buffer.from(JSON.stringify({ v: 1, b: -4, d: [{ i: 0, f: "felucca", s: "zz", c: 1, package: "https://evil" }] })).toString("base64url")}`;
  const s = await decodeLink(code);
  assert.equal(s.bpm, 1);
  assert.deepEqual([s.decks[0].mode, s.decks[0].mhz, "package" in s.decks[0]], ["play", 100, false]);
});
