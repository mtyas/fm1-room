// Every knob and fader of the mixer, in one store both the 3D desk and the flat mixer
// read and write. Kept in this browser between visits.

export const MAX_DECKS = 16;
export const DELAY_DIVS = [["1/2", 2], ["1/4", 1], ["1/8 dot", 0.75], ["1/4 trip", 2 / 3], ["1/8", 0.5], ["1/8 trip", 1 / 3], ["1/16", 0.25]];
export const DECK_COLOURS = ["#f2a33a", "#5cc8ff", "#7ee081", "#ff6f91", "#c79bff", "#ffe066", "#4de0c0", "#ff9255", "#9fb4ff", "#e58bd0", "#b5e655", "#ff7a6b", "#53d3ff", "#d9b38c", "#a6f0c6", "#f78fb3"];

const db = (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)} dB`;
const pct = (v) => `${Math.round(v * 100)}%`;
const hz = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`);
const pan = (v) => (Math.abs(v) < 0.02 ? "C" : `${v < 0 ? "L" : "R"}${Math.round(Math.abs(v) * 100)}`);

/** Fader position (0..1, 0.8 = unity) to gain. */
export const faderGain = (v) => (v <= 0.001 ? 0 : (v / 0.8) ** 2.6);
const fader = (v) => (v <= 0.001 ? "off" : db(20 * Math.log10(faderGain(v))));

export const CHANNEL = {
  trim: { label: "Trim", min: -18, max: 18, def: 0, fmt: db },
  high: { label: "High", min: -15, max: 15, def: 0, fmt: db },
  mid: { label: "Mid", min: -15, max: 15, def: 0, fmt: db },
  midFreq: { label: "Mid Hz", min: 150, max: 6000, def: 900, log: true, fmt: hz },
  low: { label: "Low", min: -15, max: 15, def: 0, fmt: db },
  rev: { label: "Reverb", min: 0, max: 1, def: 0.15, fmt: pct },
  dly: { label: "Delay", min: 0, max: 1, def: 0, fmt: pct },
  pan: { label: "Pan", min: -1, max: 1, def: 0, fmt: pan },
  fader: { label: "Level", min: 0, max: 1, def: 0.8, fmt: fader },
  mute: { label: "Mute", min: 0, max: 1, def: 0, step: 1 },
  solo: { label: "Solo", min: 0, max: 1, def: 0, step: 1 },
};

export const GLOBAL = {
  "rev.size": { label: "Size", min: 0.3, max: 7, def: 2.2, log: true, fmt: (v) => `${v.toFixed(1)} s` },
  "rev.tone": { label: "Tone", min: 600, max: 14000, def: 5500, log: true, fmt: hz },
  "rev.predelay": { label: "Pre-delay", min: 0, max: 0.12, def: 0.02, fmt: (v) => `${Math.round(v * 1000)} ms` },
  "rev.return": { label: "Return", min: 0, max: 1, def: 0.8, fmt: fader },
  "dly.div": { label: "Time", min: 0, max: DELAY_DIVS.length - 1, def: 2, step: 1, fmt: (v) => DELAY_DIVS[v][0] },
  "dly.feedback": { label: "Feedback", min: 0, max: 0.9, def: 0.38, fmt: pct },
  "dly.tone": { label: "Tone", min: 500, max: 12000, def: 3500, log: true, fmt: hz },
  "dly.pingpong": { label: "Ping-pong", min: 0, max: 1, def: 1, step: 1, fmt: (v) => (v ? "On" : "Off") },
  "dly.return": { label: "Return", min: 0, max: 1, def: 0.8, fmt: fader },
  "master.level": { label: "Master", min: 0, max: 1, def: 0.8, fmt: fader },
  "room.spatial": { label: "3D sound", min: 0, max: 1, def: 0, step: 1, fmt: (v) => (v ? "On" : "Off") },
  "room.unplugged": { label: "Unplugged", min: 0, max: 1, def: 0, step: 1, fmt: (v) => (v ? "On" : "Off") },
};

export const definition = (key) => {
  const m = key.match(/^ch\.(\d+)\.(\w+)$/);
  return m ? CHANNEL[m[2]] : GLOBAL[key];
};

/** A value as its 0..1 position on a control, and back. */
export function toUnit(key, v) {
  const d = definition(key);
  return d.log ? Math.log(v / d.min) / Math.log(d.max / d.min) : (v - d.min) / (d.max - d.min);
}
export function fromUnit(key, u) {
  const d = definition(key);
  u = Math.min(1, Math.max(0, u));
  let v = d.log ? d.min * (d.max / d.min) ** u : d.min + u * (d.max - d.min);
  if (d.step) v = Math.round(v / d.step) * d.step;
  return v;
}

const STORE = "fm1room.mix";
let saved = {};
try { saved = JSON.parse(localStorage.getItem(STORE)) || {}; } catch { /* first visit */ }
const values = new Map(Object.entries(saved));
const listeners = new Set();
let saveTimer = 0;

export const params = {
  get(key) {
    const v = values.get(key);
    return Number.isFinite(v) ? v : definition(key).def;
  },
  guard: null,     // in a jam: (key) => false when another player holds the control
  volatile: false, // a guest's copy of the host's mix is not kept
  /** `source`: "remote" or "system" for changes that are not this player's touch. */
  set(key, v, source) {
    const d = definition(key);
    v = Math.min(d.max, Math.max(d.min, d.step ? Math.round(v / d.step) * d.step : v));
    if (v === this.get(key)) return;
    if (!source && this.guard && !this.guard(key)) return;
    values.set(key, v);
    for (const f of listeners) f(key, v);
    if (this.volatile) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(values))); } catch { /* private mode */ }
    }, 400);
  },
  reset(key) { this.set(key, definition(key).def); },
  subscribe(f) { listeners.add(f); return () => listeners.delete(f); },
};
