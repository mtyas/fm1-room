// Jamming together, the network part. Every player's browser runs its own FM-1s and makes
// its own sound; only touches, settings and the clock travel between them, so players can
// be anywhere. One player hosts: it lets others in, passes everyone's touches on, decides
// who holds a knob and keeps the tempo.
//
// Browsers find each other through the free PeerJS service, using a short code; after that
// they talk directly (or through its relay). No screen code here (tests/jam.test.mjs uses
// a pretend network).
import { Locks } from "./locks.js";

const PEERJS = "https://cdn.jsdelivr.net/npm/peerjs@1.5.4/+esm";
const PREFIX = "fm1room-";
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I to mix up
export const MAX_GUESTS = 15; // sixteen players in all
export const PLAYER_COLOURS = ["#f2a33a", "#39e0ff", "#ff5fd2", "#9dff5c", "#b58cff", "#ff5c5c", "#fff04d", "#4dffcf",
  "#6f9bff", "#ffad99", "#d4ff3d", "#ff9ee6", "#7ff7ff", "#ffcf70", "#a8ffa8", "#ffffff"];

export function newCode(random = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  return [...random(8)].map((b) => ALPHABET[b % ALPHABET.length]).join("").replace(/(.{4})/, "$1-");
}
/** What someone typed, as a code, or null. */
export function readCode(text) {
  const s = String(text).toUpperCase().replace(/[^A-Z0-9]/g, "");
  return s.length === 8 && [...s].every((c) => ALPHABET.includes(c)) ? `${s.slice(0, 4)}-${s.slice(4)}` : null;
}

export const loadPeer = async () => (await import(PEERJS)).Peer;

// ---------------------------------------------------------------- host

export class Host {
  /**
   * app: { hello(begin) -> Promise<state for a newcomer; begin() marks the moment it is taken>, action(message, player),
   *        left(player), ask(player) -> Promise<bool>, changed() }
   */
  constructor(app, now = () => performance.now()) {
    this.app = app;
    this.now = now;
    this.me = 0;
    this.locks = new Locks(now);
    this.guests = new Map(); // player number -> { conn, waiting }
    this.code = null;
    this.peer = null;
  }

  get players() { return 1 + [...this.guests.values()].filter((g) => !g.waiting).length; }

  async start(Peer, code = newCode()) {
    this.peer = new Peer(PREFIX + code.replace("-", ""));
    await new Promise((ok, fail) => {
      this.peer.on("open", ok);
      this.peer.on("error", (e) => fail(new Error(e.type === "unavailable-id" ? "that code is taken, try again" : `the meeting service did not answer (${e.type || e.message})`)));
    });
    this.code = code;
    this.peer.on("connection", (conn) => this.arrive(conn));
    this.peer.on("disconnected", () => this.peer?.reconnect?.());
    return code;
  }

  async arrive(conn) {
    await new Promise((ok) => (conn.open ? ok() : conn.on("open", ok)));
    let player = 1;
    while (this.guests.has(player)) player++;
    const refuse = (why) => { conn.send({ t: "no", why }); setTimeout(() => conn.close(), 500); };
    if (player > MAX_GUESTS) return refuse("the jam is full");
    const guest = { conn, waiting: true };
    this.guests.set(player, guest);
    const gone = () => { if (this.guests.get(player) === guest) this.leave(player); };
    conn.on("close", gone);
    conn.on("error", gone);
    conn.on("data", (m) => this.receive(player, m));
    if (!(await this.app.ask(player))) { this.guests.delete(player); return refuse("the host did not let you in"); }
    if (this.guests.get(player) !== guest) return; // they gave up while waiting
    await this.welcome(player);
    this.app.changed();
  }

  /** Send the room as it is: on arrival, and when the guest asks again. */
  async welcome(player) {
    const guest = this.guests.get(player);
    if (!guest) return;
    // touches made after the state is taken are held back, to follow it in order
    const state = await this.app.hello(() => { guest.queue = []; });
    if (this.guests.get(player) !== guest) return;
    guest.conn.send({ t: "hello", you: player, locks: this.locks.list(), ...state });
    for (const m of guest.queue || []) guest.conn.send(m);
    guest.queue = null;
    guest.waiting = false;
  }

  leave(player) {
    const guest = this.guests.get(player);
    if (!guest) return;
    this.guests.delete(player);
    guest.conn.close();
    this.locks.drop(player);
    if (!guest.waiting) this.app.left(player);
    this.app.changed();
  }

  receive(player, m) {
    const guest = this.guests.get(player);
    if (!guest || guest.waiting || !m || typeof m.t !== "string") return;
    if (m.t === "ping") guest.conn.send({ t: "pong", sent: m.sent, host: this.now() });
    else if (m.t === "touch") { if (typeof m.control === "string" && m.control.length < 60) this.locks.claim(m.control, player); }
    else if (m.t === "again") this.welcome(player);
    else if (m.t === "act") this.app.action(m, player);
    else if (m.t === "need") this.app.need?.(m.deck, player);
  }

  send(player, message) { this.guests.get(player)?.conn.send(message); }

  broadcast(message, except) {
    for (const [player, g] of this.guests) {
      if (player === except) continue;
      if (g.queue) g.queue.push(message); else if (!g.waiting) g.conn.send(message);
    }
  }

  /** The host's own touch. */
  claim(control) { return this.players === 1 || this.locks.claim(control, 0); }
  /** Controls others hold: [control, player] */
  others() { return this.locks.list().filter(([, p]) => p !== 0); }

  stop() {
    for (const player of [...this.guests.keys()]) this.leave(player);
    this.peer?.destroy();
    this.peer = null;
    this.code = null;
  }
}

// ---------------------------------------------------------------- guest

export class Guest {
  /** app: { welcome(hello), message(m), closed(why) } */
  constructor(app, now = () => performance.now()) {
    this.app = app;
    this.now = now;
    this.locks = new Locks(now);
    this.me = null;
    this.touched = new Map(); // control -> when the host was last told
    this.joined = false;
    this.samples = [];        // clock comparisons: { trip, offset }
    this.offset = 0;          // host's clock minus mine, ms
  }

  /** Resolves with the host's first hello, once let in. */
  join(Peer, code) {
    return new Promise((ok, fail) => {
      let settled = false;
      const end = (why) => {
        if (this.closed) return;
        this.closed = true;
        clearTimeout(this.pinger);
        this.peer?.destroy();
        if (!settled) { settled = true; fail(new Error(why)); } else this.app.closed(why);
      };
      this.peer = new Peer();
      this.peer.on("error", (e) => end(e.type === "peer-unavailable" ? "no jam is open with that code" : `could not connect (${e.type || e.message})`));
      this.peer.on("open", () => {
        const conn = (this.conn = this.peer.connect(PREFIX + code.replace("-", ""), { reliable: true }));
        conn.on("close", () => end("the jam has ended"));
        conn.on("error", () => end("the connection was lost"));
        conn.on("data", (m) => {
          if (!m || typeof m.t !== "string") return;
          if (m.t === "no") return end(m.why);
          if (m.t === "hello") {
            this.me = m.you;
            this.locks.replace(m.locks);
            if (this.joined) return this.app.welcome(m);
            this.joined = settled = true;
            this.ping();
            return ok(m);
          }
          if (!this.joined) return;
          if (m.t === "pong") this.pong(m);
          else if (m.t === "locks") this.locks.replace(m.list);
          else this.app.message(m);
        });
      });
    });
  }

  /** Compare clocks: often at first, then now and again. */
  ping() {
    if (this.closed) return;
    this.send({ t: "ping", sent: this.now() });
    this.pinger = setTimeout(() => this.ping(), this.samples.length < 8 ? 250 : 2000);
  }

  pong({ sent, host }) {
    const now = this.now();
    this.samples.push({ trip: now - sent, offset: host - (sent + now) / 2 });
    if (this.samples.length > 12) this.samples.shift();
    // the quickest round trip is the least lopsided one
    const best = this.samples.reduce((a, b) => (b.trip < a.trip ? b : a));
    this.offset = best.offset;
    this.trip = best.trip;
  }

  /** A time on the host's clock, on mine. */
  local(hostTime) { return hostTime - this.offset; }

  send(message) { if (this.conn?.open) this.conn.send(message); }
  again() { this.send({ t: "again" }); }

  /** My touch: false when someone else holds the control. */
  claim(control) {
    const owner = this.locks.owner(control);
    if (owner !== null && owner !== this.me) return false;
    this.locks.claim(control, this.me);
    if (this.now() - (this.touched.get(control) ?? -Infinity) > 700) {
      this.touched.set(control, this.now());
      this.send({ t: "touch", control });
    }
    return true;
  }

  others() { return this.locks.list().filter(([, p]) => p !== this.me); }

  leave() {
    this.closed = true;
    clearTimeout(this.pinger);
    this.peer?.destroy();
  }
}
