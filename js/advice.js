// What would help an FM-1 that is struggling. Two different troubles look alike:
//   * the firmware runs short of its own (emulated) processor: it wants a higher clock;
//   * your device cannot run the emulation fast enough: it wants a lower clock, or less to do.
// No screen or audio code here (tests/advice.test.mjs).
import { recipeFor } from "./recipes.js";

export const CLOCKS = [80, 100, 120, 160, 200, 240];
const SHORT = 25;     // blocks of audio left unfilled in five seconds
const BUSY = 0.95;    // of one processor core

/**
 * deck: { entry, mhz, starving, load_, bad, floor } -> { kind, to, text } or null.
 * `floor`: a clock this firmware has already proved to need.
 */
export function adviceFor({ entry, mhz, starving = 0, load_ = 0, bad = 0, floor: proven = 0 }) {
  if (!entry) return null;
  const name = entry.name;
  const behind = bad >= 2 || load_ > BUSY;
  if (starving >= SHORT) {
    const to = CLOCKS.find((c) => c > mhz);
    if (!to) return { kind: "max", to: null, text: `${name} cannot keep up even at ${mhz} MHz, the highest clock. Play fewer notes at once, or use a lighter sound.` };
    // a faster clock costs this device more, roughly in proportion
    const heavy = behind || (load_ * to) / mhz > BUSY;
    return {
      kind: "raise", to,
      text: `${name} is running short of its own processor at ${mhz} MHz, which breaks up its sound. ${to} MHz should help${heavy ? ", though this device is near its limit too: powering off another FM-1 would make room" : ""}. Changing restarts it: save on the FM-1 first.`,
    };
  }
  if (behind) {
    const floor = Math.max(entry.minMhz || 0, recipeFor(entry).mhz || 0, proven, CLOCKS[0]);
    const to = [...CLOCKS].reverse().find((c) => c < mhz && c >= floor) || null;
    return to
      ? { kind: "lower", to, text: `This device cannot run ${name} fast enough at ${mhz} MHz. ${to} MHz asks less of it; powering off an FM-1 you are not using helps too. Changing restarts it: save on the FM-1 first.` }
      : { kind: "overload", to: null, text: `This device cannot keep up with ${name}, which needs at least ${mhz} MHz. Power off or remove an FM-1 you are not using.` };
  }
  return null;
}
