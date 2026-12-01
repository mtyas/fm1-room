// How each firmware best joins the room's transport.
//
// "midi": it gets MIDI clock, Start and Stop on its MIDI IN jack, and follows them.
// "play": the room presses its PLAY button on the bar line; set the tempo on the FM-1.
//
// `macro` is a few panel presses run after boot to switch the firmware to external clock.
// Only what has been checked in the emulator is listed (2026-12-01); everything else
// starts as "play", and the choice you make on a deck is remembered for that firmware.

// panel matrix ids (fm1-emu): button HOME = 8; encoder KNOB3 = 4
const FELUCCA_TRS_CLOCK = [["key", 8], ["key", 8], ["enc", 4, -4], ["enc", 4, 2], ["key", 8]];
const FELUCCA_OWN_CLOCK = [["key", 8], ["key", 8], ["enc", 4, -4], ["key", 8]];

const RECIPES = {
  felucca: { mode: "midi", macro: FELUCCA_TRS_CLOCK, undo: FELUCCA_OWN_CLOCK, note: "The room sets its clock source to TRS for you (HOME, HOME, KNOB 3)." },
  // (30 ms behind the beat by itself in the emulator: started a little early)
  x0x: { mode: "midi", nudge: -25, channel: 10, mhz: 160, note: "Follows the room clock by itself." },
  hortator: { mode: "play", channel: 10 },
  melodee: { mode: "play", mhz: 120 },
  "mvave-v15": { mode: "play", mhz: 160 },
  choralroot: { mode: "play", channel: 2 },
  "amb": { mode: "midi", note: "Follows the room clock by itself (shows EXT)." },
};

const BY_HAND = "Starts with its PLAY button on the bar. Set its tempo to match, or set its clock source to TRS and pick MIDI clock.";

export function recipeFor(entry) {
  // (mhz: the emulated clock needed to keep up when played hard; 0: the list's own figure)
  return { mode: "play", nudge: 0, channel: 0, mhz: 0, note: BY_HAND, ...RECIPES[entry.id] };
}
