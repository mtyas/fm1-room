// A whole room in one file (.fm1room): every FM-1's firmware (the exact package), what it
// has saved to its flash, how it follows the clock, and the mixer, clock, keyboard and
// MIDI settings. Gzipped JSON; no screen code (tests/session.test.mjs runs it under Node).
//
// A session file is input from outside: decode() keeps only what it recognises.
import { CHANNEL, GLOBAL, MAX_DECKS, definition } from "./params.js";

export const FORMAT = "fm1room-session";
export const VERSION = 1;
export const EXTENSION = ".fm1room";
/** Where shared links point when the room is running from your own computer. */
export const PUBLIC_URL = "https://mtyas.github.io/fm1-room/";
const MAX_LINK = 200_000;
const MAX_PACKAGE = 8 << 20;
const SECTOR_RECORD = 4100;
const MAX_FLASH = SECTOR_RECORD * 256;
const MAX_FILE = 140 << 20; // unpacked

const toBase64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromBase64 = (text) => {
  const s = atob(text);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
};

async function pipe(bytes, stream, limit) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.length) > limit) { reader.cancel(); throw new Error("that file is far larger than a session"); }
    parts.push(value);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

export async function encode(session) {
  const json = JSON.stringify({
    ...session,
    format: FORMAT,
    version: VERSION,
    decks: session.decks.map((d) => ({ ...d, pkg: d.pkg ? toBase64(d.pkg) : null, flash: d.flash ? toBase64(d.flash) : null })),
  });
  const bytes = new TextEncoder().encode(json);
  return typeof CompressionStream === "function" ? pipe(bytes, new CompressionStream("gzip"), MAX_FILE) : bytes;
}

// ---------------------------------------------------------------- checking

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
const number = (v, min, max, fallback) => (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);
const one = (v, list, fallback) => (list.includes(v) ? v : fallback);
const list = (v, max = 200) => (Array.isArray(v) ? v.slice(0, max) : []);
const https = (v) => (typeof v === "string" && /^https:\/\//i.test(v) ? v.slice(0, 500) : null);
const channel = (v, fallback = 0) => (Number.isInteger(v) && v >= 0 && v <= 16 ? v : fallback);
const deckIndex = (v) => Number.isInteger(v) && v >= 0 && v < MAX_DECKS;

function bytes(value, max, what) {
  if (value == null) return null;
  if (typeof value !== "string" || value.length > max * 1.4) throw new Error(`the session's ${what} is not usable`);
  const out = fromBase64(value);
  if (out.length > max) throw new Error(`the session's ${what} is too large`);
  return out;
}

export function sanitizeEntry(e) {
  if (!isObject(e) || !text(e.id)) return null;
  return {
    id: text(e.id), name: text(e.name) || text(e.id), version: text(e.version, 60), author: text(e.author, 100),
    about: text(e.about, 2000), kind: text(e.kind, 30) || "other", repo: https(e.repo),
    package: https(e.package), fallback: https(e.fallback),
    minMhz: number(e.minMhz, 0, 240, 0), mine: e.mine === true, installs: 0, tested: e.tested === true,
  };
}

function mix(source) {
  const out = {};
  if (!isObject(source)) return out;
  for (const [key, v] of Object.entries(source)) {
    const m = key.match(/^ch\.(\d+)\.(\w+)$/);
    const d = m ? (deckIndex(Number(m[1])) && Object.hasOwn(CHANNEL, m[2]) ? CHANNEL[m[2]] : null) : Object.hasOwn(GLOBAL, key) ? GLOBAL[key] : null;
    if (d && Number.isFinite(v)) out[key] = Math.min(d.max, Math.max(d.min, v));
  }
  return out;
}

const knownTarget = (t) => t === "transport.play" || t === "transport.tap" || Object.keys(mix({ [t]: 0 })).length === 1;

function midi(source = {}) {
  const routes = {}, decks = {};
  for (const [port, to] of Object.entries(isObject(source.routes) ? source.routes : {}).slice(0, 64)) {
    if (port === "__proto__") continue;
    routes[port.slice(0, 200)] = list(to, 20).filter((d) => d === "keys" || d === "mixer" || deckIndex(d));
  }
  for (const [i, s] of Object.entries(isObject(source.decks) ? source.decks : {})) {
    if (deckIndex(Number(i)) && isObject(s)) decks[Number(i)] = { accept: channel(s.accept), send: s.send === "auto" ? "auto" : channel(s.send) };
  }
  const mappings = list(source.mappings, 500)
    .filter((m) => isObject(m) && knownTarget(m.target) && ["cc", "note", "bend"].includes(m.kind))
    .map((m) => ({ port: text(m.port), kind: m.kind, channel: channel(m.channel, 1) || 1, number: number(m.number, 0, 127, 0), target: m.target }));
  return { routes, decks, mappings };
}

/** The parts of a parsed session this room understands, each within its limits. */
export function check(raw) {
  if (!isObject(raw) || raw.format !== FORMAT) throw new Error("that is not an FM-1 Room session");
  if (!(raw.version <= VERSION)) throw new Error("that session was made by a newer version of the room");
  const seen = new Set();
  const decks = [];
  for (const d of list(raw.decks, MAX_DECKS)) {
    if (!isObject(d) || !deckIndex(d.index) || seen.has(d.index)) continue;
    seen.add(d.index);
    const flash = bytes(d.flash, MAX_FLASH, "saved flash");
    if (flash && flash.length % SECTOR_RECORD) throw new Error("the session's saved flash is damaged");
    const e = sanitizeEntry(d.entry);
    decks.push({
      index: d.index, entry: e, pkg: e ? bytes(d.pkg, MAX_PACKAGE, "firmware") : null, flash: e ? flash : null,
      mode: one(d.mode, ["midi", "play", "off"], "play"), nudge: number(d.nudge, -80, 80, 0),
      mhz: one(d.mhz, [80, 100, 120, 160, 200, 240], 100), powered: d.powered !== false, pot: number(d.pot, 0, 1023, 900),
    });
  }
  if (!decks.length) throw new Error("that session has no FM-1s in it");
  const clock = isObject(raw.clock) ? raw.clock : {};
  const kb = isObject(raw.keyboard) ? raw.keyboard : {};
  return {
    name: text(raw.name, 100) || "Session",
    saved: text(raw.saved, 40),
    bpm: number(raw.bpm, 1, 999, 120),
    mix: mix(raw.mix),
    clock: {
      quantize: one(clock.quantize, ["bar", "beat", "now"], "bar"), source: text(clock.source) || "internal",
      outputs: list(clock.outputs, 32).map((o) => text(o)).filter(Boolean), offsetMs: number(clock.offsetMs, -100, 100, 0),
    },
    keyboard: {
      followSelected: kb.followSelected !== false, decks: list(kb.decks, MAX_DECKS).filter(deckIndex),
      outputs: list(kb.outputs, 32).map((o) => text(o)).filter(Boolean), channel: channel(kb.channel),
      octave: number(Math.round(kb.octave), 0, 8, 4), velocity: number(Math.round(kb.velocity), 1, 127, 100), touchVelocity: kb.touchVelocity !== false,
    },
    midi: midi(isObject(raw.midi) ? raw.midi : {}),
    decks,
  };
}

export async function decode(input) {
  let data = input;
  if (data[0] === 0x1f && data[1] === 0x8b) {
    if (typeof DecompressionStream !== "function") throw new Error("this browser cannot unpack session files");
    data = await pipe(data, new DecompressionStream("gzip"), MAX_FILE);
  }
  if (data.length > MAX_FILE) throw new Error("that file is far larger than a session");
  let raw;
  try { raw = JSON.parse(new TextDecoder().decode(data)); } catch { throw new Error("that is not an FM-1 Room session"); }
  return check(raw);
}

// ---------------------------------------------------------------- shared links
//
// A link carries the setup after "#", which browsers do not send to any server: tempo,
// mixer, which firmware is on which FM-1 and how it follows the clock, and if asked, what
// each one has saved. Firmware packages do not fit in a link: whoever opens it gets them
// from the usual lists, so your own builds and opened files need a session file instead.
// MIDI ports and routing stay out: they belong to your computer.

const shareable = (entry) => !!entry && !entry.mine && !/^(local|file):/.test(entry.id);
const base64url = (bytes) => toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64url = (s) => fromBase64(s.replace(/-/g, "+").replace(/_/g, "/"));

/** The part after "#s=". `data`: include what each FM-1 has saved. */
export async function encodeLink(session, { data = false } = {}) {
  const changed = Object.entries(session.mix).filter(([key, v]) => Math.abs(v - definition(key).def) > 1e-6)
    .map(([key, v]) => [key, Math.round(v * 1000) / 1000]);
  const used = new Set(session.decks.map((d) => d.index));
  const compact = {
    v: 1, n: session.name, b: session.bpm, q: session.clock.quantize,
    m: Object.fromEntries(changed.filter(([key]) => !key.startsWith("ch.") || used.has(Number(key.split(".")[1])))),
    d: session.decks.map((d) => {
      const ok = shareable(d.entry);
      const out = { i: d.index, f: ok ? d.entry.id : null, s: d.mode, t: d.nudge, c: d.mhz, p: d.powered ? 1 : 0, l: d.pot };
      if (d.entry && !ok) out.own = d.entry.name;
      if (ok && data && d.flash && d.hash) { out.h = d.hash; out.x = base64url(d.flash); }
      return out;
    }),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(compact));
  if (typeof CompressionStream !== "function") return `j${base64url(bytes)}`;
  return `z${base64url(await pipe(bytes, new CompressionStream("gzip"), MAX_FILE))}`;
}

/** A link's setup, checked. Decks name a firmware by its list id only: no addresses are taken from a link. */
export async function decodeLink(code) {
  if (typeof code !== "string" || code.length > MAX_LINK || !/^[zj][A-Za-z0-9_-]+$/.test(code)) throw new Error("that link's setup is damaged or cut short");
  let raw;
  try {
    let bytes = fromBase64url(code.slice(1));
    if (code[0] === "z") bytes = await pipe(bytes, new DecompressionStream("gzip"), 4 << 20);
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch { throw new Error("that link's setup is damaged or cut short"); }
  if (!isObject(raw) || !(raw.v <= 1)) throw new Error("that link was made by a newer version of the room");
  const seen = new Set();
  const decks = [];
  for (const d of list(raw.d, MAX_DECKS)) {
    if (!isObject(d) || !deckIndex(d.i) || seen.has(d.i)) continue;
    seen.add(d.i);
    const flash = d.x ? fromBase64url(String(d.x)) : null;
    if (flash && (flash.length > MAX_FLASH || flash.length % SECTOR_RECORD)) throw new Error("the link's saved data is damaged");
    decks.push({
      index: d.i, id: text(d.f) || null, own: text(d.own) || null, hash: /^[0-9a-f]{8,64}$/.test(d.h) ? d.h : null, flash,
      mode: one(d.s, ["midi", "play", "off"], "play"), nudge: number(d.t, -80, 80, 0),
      mhz: one(d.c, [80, 100, 120, 160, 200, 240], 100), powered: d.p !== 0, pot: number(d.l, 0, 1023, 900),
    });
  }
  if (!decks.length) throw new Error("that link has no FM-1s in it");
  return {
    name: text(raw.n, 100) || "Shared setup", bpm: number(raw.b, 1, 999, 120),
    clock: { quantize: one(raw.q, ["bar", "beat", "now"], "bar") }, mix: mix(raw.m), decks,
  };
}

export const fileName = (name) => `${name.replace(/[^\p{L}\p{N} ._-]+/gu, "-").trim().slice(0, 80) || "session"}${EXTENSION}`;
