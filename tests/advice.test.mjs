// node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { adviceFor } from "../js/advice.js";

const felucca = { id: "felucca", name: "Felucca" };

test("all is well: nothing to say", () => {
  assert.equal(adviceFor({ entry: felucca, mhz: 100, starving: 3, load_: 0.5 }), null);
  assert.equal(adviceFor({ entry: null, mhz: 100, starving: 900 }), null);
});

test("a firmware short of its own processor is offered the next clock up", () => {
  const a = adviceFor({ entry: felucca, mhz: 100, starving: 80, load_: 0.4 });
  assert.deepEqual([a.kind, a.to], ["raise", 120]);
  assert.match(a.text, /save on the FM-1 first/);
  assert.doesNotMatch(a.text, /near its limit/);
  assert.match(adviceFor({ entry: felucca, mhz: 160, starving: 80, load_: 0.9 }).text, /near its limit/);
  assert.deepEqual([adviceFor({ entry: felucca, mhz: 240, starving: 80 }).kind, adviceFor({ entry: felucca, mhz: 240, starving: 80 }).to], ["max", null]);
});

test("a device that cannot keep up is offered a lower clock, never below what the firmware needs", () => {
  const a = adviceFor({ entry: felucca, mhz: 160, load_: 1.1 });
  assert.deepEqual([a.kind, a.to], ["lower", 120]);
  assert.deepEqual([adviceFor({ entry: { id: "x0x", name: "X0X" }, mhz: 160, load_: 1.1 }).kind], ["overload"]);
  assert.equal(adviceFor({ entry: { id: "a", name: "A", minMhz: 120 }, mhz: 120, bad: 3 }).to, null);
  // raised once for the firmware's sake: not offered back down, or the two would take turns
  assert.equal(adviceFor({ entry: felucca, mhz: 120, load_: 1.1, floor: 120 }).to, null);
});
