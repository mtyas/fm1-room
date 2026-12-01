// MIDI clock in and out, without any screen code (tests/clock.test.mjs runs it under Node).
//   * ClockFollower: works out tempo and beat position from jittery incoming ticks.
//   * ClockSync: lets an external clock take over the room's transport.
//   * ClockOut: sends the room's clock, Start and Stop to hardware outputs.
import { SR, PPQ, tickAt } from "./timeline.js";

const WINDOW_MS = 1500; // ticks this recent are averaged (never fewer than 24 of them)
const MAX_TICKS = 640;
const JUMP_MS = 80;     // a new tempo is judged over at least this long, so jitter does not look like one

export class ClockFollower {
  constructor() { this.restart(); }

  /** Forget everything; the next tick is number 0. */
  restart() {
    this.ticks = [];       // [index, time]
    this.index = -1;
    this.slope = 0;        // ms per tick
    this.base = 0;         // time of tick 0 on the fitted line
  }

  get bpm() { return this.slope ? 60000 / (this.slope * PPQ) : 0; }
  get last() { return this.ticks.at(-1)?.[1] ?? -Infinity; }

  tick(time) {
    const gap = time - this.last;
    this.index++;
    if (this.slope && gap > 8 * this.slope + 50) this.ticks = []; // a long silence: start measuring again
    this.ticks.push([this.index, time]);
    if (this.slope) {
      // the last few ticks well away from the measured speed: a new tempo, forget the old ones
      const n = Math.max(6, Math.ceil(JUMP_MS / this.slope));
      if (this.ticks.length > n + 2) {
        const ratio = (time - this.ticks.at(-1 - n)[1]) / n / this.slope;
        if (ratio > 1.2 || ratio < 0.8) this.ticks = this.ticks.slice(-1 - n);
      }
    }
    while (this.ticks.length > MAX_TICKS || (this.ticks.length > PPQ && time - this.ticks[0][1] > WINDOW_MS)) this.ticks.shift();
    this.fit();
  }

  /** The straight line through the recent ticks: late and early arrivals average out. */
  fit() {
    const n = this.ticks.length;
    if (n < 2) { if (n) this.base = this.ticks[0][1] - this.ticks[0][0] * this.slope; return; }
    let x = 0, y = 0;
    for (const [i, t] of this.ticks) { x += i; y += t; }
    x /= n; y /= n;
    let top = 0, bottom = 0;
    for (const [i, t] of this.ticks) { top += (i - x) * (t - y); bottom += (i - x) ** 2; }
    this.slope = top / bottom;
    this.base = y - x * this.slope;
  }

  timeOf(index) { return this.base + index * this.slope; }
  indexAt(time) { return (time - this.base) / this.slope; }
}

const memory = (name) => ({
  load() { try { return JSON.parse(localStorage.getItem(`fm1room.${name}`)) || {}; } catch { return {}; } },
  save(v) { try { localStorage.setItem(`fm1room.${name}`, JSON.stringify(v)); } catch { /* private mode or Node */ } },
});

export class ClockSync {
  /**
   * transport: the room's; time: { frameAt(ms), now() in ms }.
   * source: "internal" | "auto" (any input sending clock) | an input port's key
   */
  constructor(transport, time, store = memory("clock")) {
    this.transport = transport;
    this.time = time;
    this.store = store;
    this.state = { source: "internal", outputs: [], quantize: "bar", offsetMs: 0, ...store.load() };
    transport.quantize = this.state.quantize;
    this.follower = new ClockFollower();
    this.port = null;          // the input being followed
    this.starting = false;     // Start received, waiting for its first tick
    this.mapped = false;       // external tick numbers are tied to the room's
    this.offset = 0;
    this.updated = -Infinity;
    this.heard = new Map();    // port -> when it last sent clock
    this.listeners = new Set();
  }

  subscribe(f) { this.listeners.add(f); }
  changed() { for (const f of this.listeners) f(); }

  set(changes) {
    Object.assign(this.state, changes);
    if (!this.transport.volatile) this.store.save(this.state);
    if ("source" in changes) this.release();
    this.transport.quantize = this.state.quantize;
    this.changed();
  }

  get locked() { return this.port !== null && this.follower.ticks.length > 1; }

  release() {
    this.port = null;
    this.starting = this.mapped = false;
    this.follower.restart();
    this.transport.setExternal(false);
    this.changed();
  }

  /** A system real-time byte from an input port. */
  message(port, status, at = this.time.now()) {
    if (status === 0xf8) this.heard.set(port, at);
    const { source } = this.state;
    if (source === "internal" || (source !== "auto" && source !== port)) return;
    if (this.port === null) {
      if (status !== 0xf8 && status !== 0xfa) return;
      this.port = port;
      this.mapped = false;
      this.follower.restart();
    } else if (this.port !== port) return;

    if (status === 0xfa) {
      // keep the tempo already measured; number the ticks afresh
      const { slope } = this.follower;
      this.follower.restart();
      this.follower.slope = slope;
      this.starting = true;
      this.transport.setExternal(true);
    } else if (status === 0xf8) this.tick(at);
    else if (status === 0xfb) this.transport.externalContinue();
    else if (status === 0xfc) this.transport.stop();
  }

  tick(at) {
    const f = this.follower;
    f.tick(at);
    const offset = (this.state.offsetMs / 1000) * SR;
    if (this.starting) {
      this.starting = false;
      this.mapped = true;
      this.offset = 0;
      const bpm = f.bpm || this.transport.bpm;
      if (!f.slope) { f.slope = 60000 / bpm / PPQ; f.base = at; }
      this.updated = at;
      this.transport.externalStart(this.time.frameAt(at) + offset, bpm);
      this.changed();
      return;
    }
    // a few ticks are enough to know the tempo; after that, correct ten times a second
    if (f.ticks.length < 3 || at - this.updated < 100) return;
    const fresh = this.updated === -Infinity || !this.transport.external;
    this.updated = at;
    this.transport.setExternal(true);
    const frame = this.transport.soon();
    const ext = f.indexAt(this.time.timeOf(frame - offset));
    if (!this.mapped) { // joined without a Start: take the nearest whole tick of the room's
      this.mapped = true;
      this.offset = Math.round(tickAt(this.transport.state(), frame) - ext);
    }
    this.transport.follow(frame, ext + this.offset, f.bpm);
    if (fresh) this.changed();
  }

  /** Call a few times a second: an external clock that stops arriving hands control back. */
  watch(now = this.time.now()) {
    if (this.port === null) return;
    const patience = Math.max(600, 6 * (this.follower.slope || 0));
    if (now - this.follower.last > patience && !this.starting) this.release();
  }
}

export class ClockOut {
  /** time: { frameAt(ms), timeOf(frame), now() }; send(portKey, bytes, whenMs) */
  constructor(transport, time, sync, send) {
    this.transport = transport;
    this.time = time;
    this.sync = sync;
    this.send = send;
    this.next = null;
    this.generation = -1;
    this.sent = -Infinity; // frame of the last tick sent
  }

  outputs() { return this.sync.state.outputs.filter((o) => o !== this.sync.port); }

  message(status, frame) {
    for (const o of this.outputs()) this.send(o, [status], this.time.timeOf(frame) - 0.3);
  }

  /** Queue the ticks due in the next eighth of a second. */
  pump(nowMs = this.time.now()) {
    const outputs = this.outputs();
    if (!outputs.length) { this.next = null; return; }
    const t = this.transport.state();
    const now = this.time.frameAt(nowMs), horizon = this.time.frameAt(nowMs + 125);
    if (this.next === null || this.generation !== this.transport.generation) {
      this.generation = this.transport.generation;
      this.next = Math.ceil(tickAt(t, now));
    }
    // far behind (a sleeping tab): rejoin at the present
    if (this.transport.frameOfTick(this.next) < now - SR / 10) this.next = Math.ceil(tickAt(t, now));
    for (let n = 0; n < 400; n++) {
      const frame = this.transport.frameOfTick(this.next);
      if (frame >= horizon) return;
      // never two ticks on top of each other when the timeline is re-seated
      if (frame >= now - SR / 200 && frame > this.sent + 40) {
        for (const o of outputs) this.send(o, [0xf8], this.time.timeOf(frame));
        this.sent = frame;
      }
      this.next++;
    }
  }
}
