// node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { TapTempo } from "../js/tap.js";

const tapAll = (t, times) => times.map((ms) => t.tap(ms)).at(-1);

test("the tempo of steady taps, fast or slow, through uneven fingers", () => {
  assert.equal(tapAll(new TapTempo(), [0]), null);
  assert.equal(tapAll(new TapTempo(), [0, 500]), 120);
  assert.equal(tapAll(new TapTempo(), [0, 3000, 6000]), 20);
  assert.equal(tapAll(new TapTempo(), [0, 150, 300, 450]), 400);
  assert.ok(Math.abs(tapAll(new TapTempo(), [0, 612, 1190, 1810, 2398, 3005]) - 100) < 1);
});

test("a pause or a new speed starts a new count; a bounce is ignored", () => {
  const t = new TapTempo();
  tapAll(t, [0, 500, 1000]);
  assert.equal(t.tap(1010), 120);
  assert.equal(t.tap(9000), null);
  assert.equal(t.tap(9400), 150);
  assert.equal(tapAll(t, [9800, 10200]), 150);
  assert.equal(t.tap(11200), 60);
});
