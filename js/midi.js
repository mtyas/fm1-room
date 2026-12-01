// MIDI in the room, without any screen code (tests/midi.test.mjs runs it under Node):
//   * MainKeyboard: the master keyboard; sends what is played to any FM-1s and hardware outputs.
//   * MidiRouter: which physical input feeds which FM-1, the main keyboard or the mixer,
//     and the mixer's MIDI learn.
import { definition, fromUnit, params as roomParams } from "./params.js";

const memory = (name) => ({
  load() { try { return JSON.parse(localStorage.getItem(`fm1room.${name}`)) || {}; } catch { return {}; } },
  save(v) { try { localStorage.setItem(`fm1room.${name}`, JSON.stringify(v)); } catch { /* private mode or Node */ } },
});

const withChannel = (status, channel) => (status & 0xf0) | (channel - 1);

// ---------------------------------------------------------------- main keyboard

export class MainKeyboard {
  /**
   * room: { decks() -> [index], selected() -> index, deckChannel(index) -> 0 (keep) | 1..16,
   *         sendDeck(index, bytes), sendOutput(portKey, bytes) }
   */
  constructor(room, store = memory("keyboard")) {
    this.room = room;
    this.store = store;
    this.state = { followSelected: true, decks: [], outputs: [], channel: 0, octave: 4, velocity: 100, touchVelocity: true, ...store.load() };
    this.held = new Map();      // source id -> { note, sent: [{ target, channel, note }] }
    this.latched = false;
    this.sustained = false;
    this.listeners = new Set();
  }

  set(changes) {
    // controls held on the old destinations are let go before the destinations change
    if (["followSelected", "decks", "outputs", "channel"].some((k) => k in changes)) this.releaseControls();
    Object.assign(this.state, changes);
    this.store.save(this.state);
    if ("followSelected" in changes || "decks" in changes || "outputs" in changes || "channel" in changes) this.restoreControls();
    this.changed();
  }

  changed() { for (const f of this.listeners) f(); }
  subscribe(f) { this.listeners.add(f); }

  toggleDeck(i) {
    const decks = new Set(this.state.decks);
    if (!decks.delete(i)) decks.add(i);
    this.set({ decks: [...decks].sort((a, b) => a - b) });
  }

  toggleOutput(key) {
    const outputs = new Set(this.state.outputs);
    if (!outputs.delete(key)) outputs.add(key);
    this.set({ outputs: [...outputs] });
  }

  /** Where a message goes now, with the channel each destination gets. */
  destinations(incoming = 1) {
    const present = new Set(this.room.decks());
    const indices = new Set(this.state.decks.filter((i) => present.has(i)));
    if (this.state.followSelected && present.has(this.room.selected())) indices.add(this.room.selected());
    const fixed = this.state.channel;
    return [
      ...[...indices].sort((a, b) => a - b).map((i) => ({ target: { deck: i }, channel: fixed || this.room.deckChannel(i) || incoming })),
      ...this.state.outputs.map((o) => ({ target: { output: o }, channel: fixed || incoming })),
    ];
  }

  deliver(target, bytes) {
    if (target.output !== undefined) this.room.sendOutput(target.output, bytes);
    else this.room.sendDeck(target.deck, bytes);
  }

  /** A channel message (controller, bend, pressure, program) to every destination. */
  through([status, ...data]) {
    for (const d of this.destinations((status & 15) + 1)) this.deliver(d.target, [withChannel(status, d.channel), ...data]);
  }

  noteOn(id, note, velocity = this.state.velocity, incoming = 1) {
    if (note < 0 || note > 127) return;
    // with Latch on, playing a held note again lets it go
    if (this.latched) {
      const same = [...this.held].find(([, h]) => h.note === note && h.latched);
      if (same) { this.release(same[0]); return; }
    }
    if (this.held.has(id)) this.release(id);
    const sent = this.destinations(incoming).map((d) => {
      this.deliver(d.target, [0x90 | (d.channel - 1), note, Math.max(1, Math.min(127, Math.round(velocity)))]);
      return { ...d, note };
    });
    const key = this.latched ? `latch:${note}` : id;
    this.held.set(key, { note, sent, latched: this.latched });
    this.changed();
  }

  noteOff(id) {
    if (!this.held.has(id)) return; // (a latched note stays: it is kept under its own id)
    this.release(id);
  }

  release(id) {
    const h = this.held.get(id);
    if (!h) return;
    this.held.delete(id);
    // the note goes off where it went on, even if the destinations have changed since
    for (const s of h.sent) this.deliver(s.target, [0x80 | (s.channel - 1), s.note, 0]);
    this.changed();
  }

  /** The notes sounding, for lighting keys. */
  notes() { return new Set([...this.held.values()].map((h) => h.note)); }

  setLatch(on) {
    this.latched = on;
    if (!on) for (const [id, h] of [...this.held]) if (h.latched) this.release(id);
    this.changed();
  }

  setSustain(on) {
    if (on === this.sustained) return;
    this.sustained = on;
    this.through([0xb0, 64, on ? 127 : 0]);
    this.changed();
  }

  setMod(v) { this.mod = v; this.through([0xb0, 1, v]); }

  /** -1..1 */
  setBend(v) {
    const n = Math.max(0, Math.min(16383, Math.round(8192 + v * 8191.5)));
    this.bend = v;
    this.through([0xe0, n & 127, n >> 7]);
  }

  releaseControls() {
    if (this.sustained) this.through([0xb0, 64, 0]);
    if (this.bend) this.through([0xe0, 0, 64]);
  }

  restoreControls() {
    if (this.sustained) this.through([0xb0, 64, 127]);
  }

  /** Everything off, everywhere the keyboard can reach. */
  panic() {
    for (const id of [...this.held.keys()]) this.release(id);
    this.sustained = false;
    this.bend = 0;
    this.mod = 0;
    const targets = [...this.room.decks().map((deck) => ({ deck })), ...this.state.outputs.map((output) => ({ output }))];
    for (const t of targets) {
      for (let c = 0; c < 16; c++) {
        for (const [cc, v] of [[64, 0], [1, 0], [123, 0], [120, 0]]) this.deliver(t, [0xb0 | c, cc, v]);
        this.deliver(t, [0xe0 | c, 0, 64]);
      }
    }
    this.changed();
  }

  /** A message from a physical input routed to the keyboard. */
  fromInput(port, bytes) {
    const [status, a, b] = bytes;
    const type = status & 0xf0, channel = (status & 15) + 1;
    const id = `in:${port}:${channel}:${a}`;
    if (type === 0x90 && b > 0) this.noteOn(id, a, b, channel);
    else if (type === 0x80 || type === 0x90) this.noteOff(id);
    else {
      if (type === 0xb0 && a === 64) { this.sustained = b >= 64; this.changed(); }
      this.through(bytes);
    }
  }
}

// ---------------------------------------------------------------- routing and learn

export const portKey = (port) => [port.manufacturer, port.name].filter(Boolean).join(" ") || port.id;

const isToggle = (target) => {
  if (target.startsWith("transport.")) return true; // buttons: play / stop, tap
  const d = definition(target);
  return d.step === 1 && d.min === 0 && d.max === 1;
};

/** A 0..1 position from a 7-bit value, with 64 exactly in the middle for centred controls. */
export function unitFrom(target, value) {
  const d = definition(target);
  if (d.min === -d.max) return value <= 64 ? value / 128 : 0.5 + (value - 64) / 126;
  return value / 127;
}

export class MidiRouter {
  /** room: { keyboard, decks() -> [index], deckChannel(i), sendDeck(i, bytes), play() } */
  constructor(room, { store = memory("midi"), params = roomParams } = {}) {
    this.room = room;
    this.store = store;
    this.params = params;
    this.state = { enabled: false, routes: {}, decks: {}, mappings: [], ...store.load() };
    this.access = null;
    this.learning = false;
    this.target = null;      // the control waiting for a hardware knob
    this.last = new Map();   // mapping source -> last value, for button edges
    this.sounding = new Map(); // "port:channel:note" -> where it went
    this.listeners = new Set();
  }

  subscribe(f) { this.listeners.add(f); }
  changed() { for (const f of this.listeners) f(); }
  save() { this.store.save(this.state); this.changed(); }

  async enable(request = () => navigator.requestMIDIAccess()) {
    if (this.access) return this.access;
    this.access = await request();
    this.access.onstatechange = () => this.listen();
    this.state.enabled = true;
    this.listen();
    this.save();
    return this.access;
  }

  inputs() { return this.access ? [...this.access.inputs.values()].filter((p) => p.state !== "disconnected") : []; }
  outputs() { return this.access ? [...this.access.outputs.values()].filter((p) => p.state !== "disconnected") : []; }

  listen() {
    // a port unplugged with notes down: end them
    const present = new Set(this.inputs().map(portKey));
    for (const id of [...this.sounding.keys()]) if (!present.has(id.split("\n")[0])) this.releaseSounding(id);
    for (const id of [...this.room.keyboard.held.keys()]) {
      const port = id.match(/^in:(.*):\d+:\d+$/)?.[1];
      if (port !== undefined && !present.has(port)) this.room.keyboard.release(id);
    }
    for (const input of this.inputs()) {
      const key = portKey(input);
      // a port seen for the first time plays the main keyboard
      if (!this.state.routes[key]) { this.state.routes[key] = ["keys"]; this.store.save(this.state); }
      input.onmidimessage = ({ data, timeStamp }) => this.handle(key, [...data], timeStamp);
    }
    this.changed();
  }

  sendOutput(key, bytes, when) {
    try { this.outputs().find((p) => portKey(p) === key)?.send(bytes, when); } catch { /* the port went away */ }
  }

  routes(port) { return new Set(this.state.routes[port] || []); }

  /** destination: "keys", "mixer" or a deck index */
  setRoute(port, destination, on) {
    const routes = this.routes(port);
    if (on) routes.add(destination); else routes.delete(destination);
    // notes still down on this port end now, before their way out changes
    for (const id of [...this.sounding.keys()]) if (id.startsWith(`${port}\n`)) this.releaseSounding(id);
    for (const id of [...this.room.keyboard.held.keys()]) if (id.startsWith(`in:${port}:`)) this.room.keyboard.release(id);
    this.state.routes[port] = [...routes];
    this.save();
  }

  releaseSounding(id, velocity = 0) {
    for (const s of this.sounding.get(id) || []) this.room.sendDeck(s.deck, [0x80 | (s.channel - 1), s.note, velocity]);
    this.sounding.delete(id);
  }

  /** accept: 0 (all) or the one channel taken; send: "auto" | 0 (keep) | 1..16 */
  deckSettings(i) { return { accept: 0, send: "auto", ...this.state.decks[i] }; }
  setDeck(i, changes) { this.state.decks[i] = { ...this.deckSettings(i), ...changes }; this.save(); }

  handle(port, bytes, time) {
    const [status, a = 0, b = 0] = bytes;
    if (status >= 0xf8) { this.room.clock?.(port, status, time || undefined); return; } // clock, start, stop
    if (status === undefined || status < 0x80 || status >= 0xf0) return;
    const routes = this.routes(port);
    if (this.learning && this.target && this.learn(port, status, a, b)) return;
    if (routes.has("mixer") && this.control(port, status, a, b)) return; // a mapped control goes no further
    if (routes.has("keys")) this.room.keyboard.fromInput(port, bytes);

    const type = status & 0xf0, channel = (status & 15) + 1;
    const noteId = `${port}\n${channel}:${a}`;
    if (type === 0x80 || (type === 0x90 && b === 0)) { this.releaseSounding(noteId, b); return; }
    const sent = [];
    for (const i of this.room.decks()) {
      if (!routes.has(i)) continue;
      const accept = this.deckSettings(i).accept;
      if (accept && accept !== channel) continue;
      const out = this.room.deckChannel(i) || channel;
      this.room.sendDeck(i, [withChannel(status, out), ...bytes.slice(1)]);
      sent.push({ deck: i, channel: out, note: a });
    }
    if (type === 0x90 && sent.length) this.sounding.set(noteId, sent);
  }

  // ------------------------------------------------------------------ mixer

  source(status, a) {
    const type = status & 0xf0;
    const kind = type === 0xb0 ? "cc" : type === 0x90 || type === 0x80 ? "note" : type === 0xe0 ? "bend" : null;
    return kind && { kind, channel: (status & 15) + 1, number: kind === "bend" ? 0 : a };
  }

  matches(m, port, s) { return m.port === port && m.kind === s.kind && m.channel === s.channel && m.number === s.number; }

  /** Apply a mapped control; true when the message belonged to the mixer. */
  control(port, status, a, b) {
    const s = this.source(status, a);
    if (!s) return false;
    const found = this.state.mappings.filter((m) => this.matches(m, port, s));
    for (const m of found) {
      const value = s.kind === "bend" ? b : s.kind === "note" ? ((status & 0xf0) === 0x80 ? 0 : b ? 127 : 0) : b;
      if (isToggle(m.target)) {
        const id = `${port} ${s.kind} ${s.channel} ${s.number} ${m.target}`;
        const before = this.last.get(id) || 0;
        this.last.set(id, value);
        if (value < 64 || before >= 64) continue; // acts as the button goes down
        if (m.target === "transport.play") this.room.play();
        else if (m.target === "transport.tap") this.room.tap?.();
        else this.params.set(m.target, this.params.get(m.target) ? 0 : 1);
      } else {
        const unit = s.kind === "bend" ? ((b << 7) | a) / 16383 : unitFrom(m.target, value);
        this.params.set(m.target, fromUnit(m.target, unit));
      }
    }
    return found.length > 0;
  }

  setLearning(on) {
    this.learning = on;
    this.target = null;
    this.changed();
  }

  /** In learn mode a touched control becomes the target (and does not move). */
  pick(target) {
    if (!this.learning) return false;
    this.target = target;
    this.changed();
    return true;
  }

  learn(port, status, a, b) {
    const s = this.source(status, a);
    if (!s) return false;
    if (s.kind === "note" && ((status & 0xf0) === 0x80 || b === 0)) return false;
    if (s.kind === "note" && !isToggle(this.target)) return false; // a key cannot turn a knob
    if (s.kind === "bend" && isToggle(this.target)) return false;
    const target = this.target;
    this.state.mappings = this.state.mappings.filter((m) => m.target !== target && !this.matches(m, port, s));
    this.state.mappings.push({ port, ...s, target });
    const routes = this.routes(port);
    routes.add("mixer");
    this.state.routes[port] = [...routes];
    this.last.set(`${port} ${s.kind} ${s.channel} ${s.number} ${target}`, 127);
    this.learned = { port, ...s, target };
    this.target = null;
    this.save();
    return true;
  }

  forget(mapping) {
    this.state.mappings = this.state.mappings.filter((m) => m !== mapping);
    this.save();
  }

  clearMappings() { this.state.mappings = []; this.save(); }
}

export function describeTarget(target) {
  if (target === "transport.play") return "Play / stop";
  if (target === "transport.tap") return "Tap tempo";
  const m = target.match(/^ch\.(\d+)\.(\w+)$/);
  const d = definition(target);
  if (m) return `FM-1 ${Number(m[1]) + 1} · ${d.label}`;
  const where = target.startsWith("rev") ? "Reverb" : target.startsWith("dly") ? "Delay" : target.startsWith("room") ? "Room" : "";
  return where ? `${where} · ${d.label}` : d.label;
}

export const describeSource = (m) => (m.kind === "cc" ? `CC ${m.number}` : m.kind === "note" ? `Note ${m.number}` : "Pitch bend") + ` · ch ${m.channel}`;
