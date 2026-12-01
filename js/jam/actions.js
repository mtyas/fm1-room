// What may travel between players: each touch, checked before it reaches anything.
// Messages come from another person's browser, so only these shapes are taken.
import { definition, MAX_DECKS } from "../params.js";
import { sanitizeEntry } from "../session.js";

const MAX_PACKAGE = 8 << 20;
const int = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const bytes = (v) => (v instanceof Uint8Array ? v : v instanceof ArrayBuffer ? new Uint8Array(v) : null);

/** Mix settings everyone shares. Your own listening (master level, 3D, unplugging) stays yours. */
export const shared = (key) => /^(ch\.(\d|1[0-5])\.[a-zA-Z]+|(rev|dly)\.[a-z]+)$/.test(key) && !!definition(key);

// name -> [needs a deck, check of the arguments]
const KINDS = {
  key: [true, ([id, down]) => int(id, 0, 40) && typeof down === "boolean"],
  enc: [true, ([enc, clicks]) => int(enc, 0, 6) && int(clicks, -8, 8)],
  pot: [true, ([v]) => int(v, 0, 1023)],
  midi: [true, ([m]) => Array.isArray(m) && m.length >= 2 && m.length <= 3 && int(m[0], 0x80, 0xef) && m.slice(1).every((x) => int(x, 0, 127))],
  sync: [true, ([mode]) => ["midi", "play", "off"].includes(mode)],
  run: [true, ([on]) => typeof on === "boolean"],
  reload: [true, () => true],
  load: [true, ([entry, pkg]) => !!sanitizeEntry(entry) && !!bytes(pkg) && bytes(pkg).length <= MAX_PACKAGE],
  eject: [true, () => true],
  add: [false, ([i]) => i === undefined || i === null || int(i, 0, MAX_DECKS - 1)],
  remove: [false, ([i]) => int(i, 0, MAX_DECKS - 1)],
  param: [false, ([key, v]) => typeof key === "string" && shared(key) && Number.isFinite(v)],
  bpm: [false, ([v]) => Number.isFinite(v) && v >= 1 && v <= 999],
  transport: [false, ([on]) => typeof on === "boolean"],
};

/** Only the host may do these. */
export const HOST_ONLY = new Set(["eject", "remove"]);

/** { name, deck, args, tick } cleaned, or null. */
export function readAction(m) {
  const kind = m && Object.hasOwn(KINDS, m.name) ? KINDS[m.name] : null;
  if (!kind || !Array.isArray(m.args)) return null;
  if (kind[0] && !int(m.deck, 0, MAX_DECKS - 1)) return null;
  if (!kind[1](m.args)) return null;
  const args = m.name === "load" ? [sanitizeEntry(m.args[0]), bytes(m.args[1])] : m.args.slice(0, 3);
  return { name: m.name, deck: kind[0] ? m.deck : null, args, tick: Number.isFinite(m.tick) ? m.tick : null };
}

/** The knob, fader or tempo an action turns: one player at a time. */
export function controlFor({ name, deck, args }) {
  if (name === "enc") return `d${deck}.e${args[0]}`;
  if (name === "pot") return `d${deck}.pot`;
  if (name === "param") return args[0];
  if (name === "bpm") return "bpm";
  return null;
}

/** Touches that can be held back a bar, to land in time. */
export const DELAYABLE = new Set(["key", "enc", "pot", "midi"]);

/** An FM-1's touches since it started, for a newcomer to play back: [wait ms, kind, a, b] */
export function readReplay(log) {
  if (!Array.isArray(log)) return [];
  return log.slice(-4000).filter((e) => Array.isArray(e) && Number.isFinite(e[0]) && (
    (e[1] === "k" && int(e[2], 0, 40) && (e[3] === 0 || e[3] === 1)) ||
    (e[1] === "e" && int(e[2], 0, 6) && int(e[3], -8, 8)) ||
    (e[1] === "p" && int(e[2], 0, 1023)) ||
    (e[1] === "m" && Array.isArray(e[2]) && e[2].length <= 3 && e[2].every((x) => int(x, 0, 255)))
  )).map((e) => [Math.max(0, Math.min(250, e[0])), e[1], e[2], e[3]]);
}
