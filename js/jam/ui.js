// Jamming, on the room's side: starting or joining, passing my touches on, playing the
// others' on my own FM-1s, and showing who has hold of what.
import { Host, Guest, loadPeer, readCode, PLAYER_COLOURS } from "./net.js";
import { readAction, readReplay, controlFor, shared, HOST_ONLY, DELAYABLE } from "./actions.js";
import { params, CHANNEL, GLOBAL, MAX_DECKS } from "../params.js";
import { encode, decode } from "../session.js";
import { hash } from "../deck.js";
import { shareBase } from "../session-ui.js";
import { tickAt, framesPerTick, TICKS_PER_BAR, SR } from "../timeline.js";

const $ = (s) => document.querySelector(s);
const el = (tag, className, ...kids) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  e.append(...kids);
  return e;
};
const button = (text, onClick) => {
  const b = el("button", "", text);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
};
export const mixKeys = () => [
  ...Array.from({ length: MAX_DECKS }, (_, i) => Object.keys(CHANNEL).map((name) => `ch.${i}.${name}`)).flat(),
  ...Object.keys(GLOBAL),
];
export const controlOf = (hit) => (hit.kind === "enc" ? `d${hit.deck}.e${hit.enc}` : hit.kind === "pot" ? `d${hit.deck}.pot` : hit.kind === "tempo" ? "bpm" : hit.param || null);

export class Jam {
  /**
   * room: { audio, transport, catalog }, app: { decks, models, view(), toast(text), holding(),
   *         capture(name) -> session, apply(session), addDeck(index), removeDeck(index), measure() }
   */
  constructor(room, app) {
    this.room = room;
    this.app = app;
    this.link = null;      // a Host or a Guest
    this.Peer = null;      // (tests put a pretend network here)
    this.applying = 0;     // above 0 while someone else's touch is being played here
    this.when = "now";     // others' playing: "now" or "bar"
    try { this.when = localStorage.getItem("fm1room.jamwhen") === "bar" ? "bar" : "now"; } catch { /* private mode */ }
    this.down = new Map(); // player -> keys and notes they hold down
    this.shown = new Map();
    this.toldAt = 0;
    this.clockSent = "";
    this.clockAt = 0;
    setInterval(() => this.tick(), 66);
    params.subscribe((key, v) => { if (shared(key)) this.local("param", null, key, v); });
  }

  get hosting() { return this.link instanceof Host && !!this.link.code; }
  get guest() { return this.link instanceof Guest; }

  /** Do something that is not this player's touch (and so is not passed on). */
  async quietly(action) {
    this.applying++;
    try { return await action(); } finally { this.applying--; }
  }

  // ------------------------------------------------------------------ my touches

  /** Called for everything done here; passed on to the others. */
  local(name, deck, ...args) {
    if (!this.link || this.applying) return;
    const t = this.room.transport;
    const message = { t: "act", name, deck, args, tick: t?.playing ? this.nowTick() : null };
    if (this.hosting) this.link.broadcast({ ...message, from: 0 });
    else if (this.guest) this.link.send(message);
  }

  nowTick() { return tickAt(this.room.transport.state(), this.room.audio.now()); }

  /** My touch on a control: false (and said so) when someone else has it. */
  claim(control) {
    if (!this.link || !control || this.applying) return true;
    if (this.link.claim(control)) return true;
    this.told();
    return false;
  }

  told() {
    if (performance.now() - this.toldAt < 2500) return;
    this.toldAt = performance.now();
    this.app.toast("Another player has hold of that. It frees up 3 seconds after they let go.");
  }

  // ------------------------------------------------------------------ their touches

  /** Now, or exactly a bar after it was played, so it lands in time. */
  play(action, from) {
    const t = this.room.transport;
    let wait = 0;
    if (this.when === "bar" && t.playing && action.tick !== null && DELAYABLE.has(action.name)) {
      wait = ((action.tick + TICKS_PER_BAR - this.nowTick()) * framesPerTick(t.bpm) * 1000) / SR;
      if (wait > ((2 * TICKS_PER_BAR * framesPerTick(t.bpm)) / SR) * 1000) wait = 0;
    }
    if (wait > 5) setTimeout(() => this.perform(action, from), wait);
    else this.perform(action, from);
  }

  perform({ name, deck, args }, from) {
    const { decks, models } = this.app;
    const t = this.room.transport;
    const d = deck === null ? null : decks.get(deck);
    if (deck !== null && !d) return;
    const held = this.down.get(from) || this.down.set(from, { keys: new Set(), notes: new Set() }).get(from);
    this.quietly(() => {
      const [a, b] = args;
      if (name === "key") { held.keys[b ? "add" : "delete"](`${deck}:${a}`); d.key(a, b); }
      else if (name === "enc") { d.encoder(a, b); models.get(deck)?.turn(a, b); }
      else if (name === "pot") { d.setPot(a); models.get(deck)?.setPot(a); }
      else if (name === "midi") {
        const type = a[0] & 0xf0;
        if (type === 0x90 || type === 0x80) held.notes[type === 0x90 && a[2] ? "add" : "delete"](`${deck}:${a[0] & 15}:${a[1]}`);
        d.midi(a);
      } else if (name === "sync") d.setSync(a);
      else if (name === "run") { if (a) d.startOnBar(); else d.stopOnBar(); }
      else if (name === "reload") d.reload();
      else if (name === "load") d.take(a, b);
      else if (name === "eject") d.unload();
      else if (name === "param") params.set(a, b, "remote");
      else if (name === "add") this.app.addDeck(a);
      else if (name === "remove") this.app.removeDeck(a);
      else if (name === "bpm") t.setBpm(a, "remote");
      else if (name === "transport") { if (a) t.start("remote"); else t.stop("remote"); }
    });
  }

  /** Someone left: nothing they were holding stays held. */
  release(player) {
    const held = this.down.get(player);
    if (!held) return;
    this.down.delete(player);
    const send = (action) => { this.perform(action, player); if (this.hosting) this.link.broadcast({ t: "act", ...action, from: player }); };
    for (const k of [...held.keys]) { const [deck, id] = k.split(":").map(Number); send({ name: "key", deck, args: [id, false], tick: null }); }
    for (const n of [...held.notes]) { const [deck, ch, note] = n.split(":").map(Number); send({ name: "midi", deck, args: [[0x80 | ch, note, 0]], tick: null }); }
  }

  // ------------------------------------------------------------------ rings and the clock

  showLocks() {
    const now = new Map((this.link?.others() || []).map(([c, p]) => [c, PLAYER_COLOURS[p % PLAYER_COLOURS.length]]));
    const changed = [...new Set([...now.keys(), ...this.shown.keys()])].filter((c) => now.get(c) !== this.shown.get(c));
    this.shown = now;
    for (const control of changed) {
      const colour = now.get(control) || null;
      const deck = control.match(/^d(\d+)\.(?:e(\d)|(pot))$/);
      if (deck) this.app.models.get(Number(deck[1]))?.setLock(deck[3] ? "pot" : Number(deck[2]), colour);
      else if (control === "bpm") this.app.view()?.clockBox.setLock(colour);
      else this.app.view()?.mixer.setLock(control, colour);
    }
    // (the flat mixer is redrawn at times: mark it every pass)
    for (const node of document.querySelectorAll("[data-param], #bpm")) {
      const colour = now.get(node.id === "bpm" ? "bpm" : node.dataset.param);
      node.classList.toggle("locked", !!colour);
      if (colour) node.style.setProperty("--lock", colour);
    }
  }

  tick() {
    if (!this.link) return;
    for (const control of this.app.holding()) this.link.claim(control); // held is still held
    this.showLocks();
    if (this.hosting && this.link.players > 1) {
      const list = this.link.locks.list();
      if (list.length || this.locksSent) this.link.broadcast({ t: "locks", list });
      this.locksSent = list.length;
      this.sendClock();
    }
  }

  /** The host's tempo and bar position, on the host's own clock. */
  clockMessage() {
    const t = this.room.transport.state();
    return { t: "clock", playing: t.playing, bpm: t.bpm, tick: t.epochTick, time: this.room.audio.timeOf(t.epoch) };
  }

  sendClock() {
    const t = this.room.transport.state();
    const signature = `${t.playing} ${t.bpm} ${t.epoch} ${t.epochTick}`;
    if (signature === this.clockSent && performance.now() - this.clockAt < 1000) return;
    this.clockSent = signature;
    this.clockAt = performance.now();
    this.link.broadcast(this.clockMessage());
  }

  followClock(m) {
    if (!Number.isFinite(m.time) || !Number.isFinite(m.tick) || !Number.isFinite(m.bpm)) return;
    this.quietly(() => this.room.transport.adopt({ playing: !!m.playing, bpm: m.bpm, tick: m.tick, frame: this.room.audio.frameAt(this.link.local(m.time)) }));
  }

  // ------------------------------------------------------------------ hosting

  async host() {
    const host = new Host({
      hello: (begin) => this.hello(begin),
      action: (m, player) => this.fromGuest(m, player),
      left: (player) => { this.release(player); this.app.toast("A player left the jam."); },
      ask: () => this.ask(),
      need: (deck, player) => { const data = this.app.decks.get(deck)?.pkg; if (data) this.link.send(player, { t: "pkg", deck, data }); },
      changed: () => { this.clockSent = ""; this.room.transport.startDelay = this.link?.players > 1 ? Math.round(SR * 0.9) : 0; this.render(); },
    });
    const code = await host.start(this.Peer || (await loadPeer()));
    this.link = host;
    params.guard = (key) => !shared(key) || this.claim(key);
    this.room.transport.guard = (c) => this.claim(c);
    this.render();
    return code;
  }

  /** The room for a newcomer: what each FM-1 started with, and every touch since. */
  async hello(begin) {
    const session = await this.app.capture("Jam");
    begin();
    const clock = this.clockMessage();
    const logs = {};
    for (const d of session.decks) {
      const deck = this.app.decks.get(d.index);
      if (!d.entry) continue;
      d.flash = deck.bootFlash;
      logs[d.index] = { log: deck.log.slice(), hash: deck.packageHash };
      // (a firmware from the lists each player can fetch: not sent unless they ask)
      if (!d.entry.mine && !/^(local|file):/.test(d.entry.id)) d.pkg = null;
    }
    delete session.midi;
    delete session.keyboard;
    return { session: await encode(session), logs, clock };
  }

  fromGuest(m, player) {
    const action = readAction(m);
    if (!action || HOST_ONLY.has(action.name)) return;
    const control = controlFor(action);
    if (control && !this.link.locks.claim(control, player)) return this.refuse(action, player, control);
    if (action.name === "add") { // the host chooses the number, then tells everyone
      const index = this.quietly(() => this.app.addDeck(null));
      index.then((i) => { if (i !== undefined) this.link.broadcast({ t: "act", name: "add", deck: null, args: [i], from: 0 }); });
      return;
    }
    // the tempo and transport come back to everyone as the clock
    if (action.name !== "bpm" && action.name !== "transport") this.link.broadcast({ t: "act", ...action, from: player }, player);
    this.play(action, player);
  }

  /** Put a guest back where the room really is. */
  refuse(action, player, control) {
    this.link.send(player, { t: "held", control });
    const back = (name, args) => this.link.send(player, { t: "act", name, deck: action.deck, args, tick: null, from: 0 });
    if (action.name === "enc") back("enc", [action.args[0], -action.args[1]]);
    else if (action.name === "pot") back("pot", [this.app.decks.get(action.deck)?.pot ?? 900]);
    else if (action.name === "param") this.link.send(player, { t: "act", name: "param", deck: null, args: [control, params.get(control)], tick: null, from: 0 });
    else if (action.name === "bpm") this.link.send(player, this.clockMessage());
  }

  /** The host changed the whole room (opened a session): everyone starts again from it. */
  resendAll() {
    if (!this.hosting) return;
    for (const player of this.link.guests.keys()) this.link.welcome(player);
  }

  end() {
    this.link?.stop?.();
    this.link = null;
    params.guard = null;
    if (this.room.transport) Object.assign(this.room.transport, { guard: null, startDelay: 0 });
    this.showLocks();
    this.render();
  }

  /** Someone at the door: nobody gets in without the host's say-so. */
  ask() {
    return new Promise((answer) => {
      const bar = $("#join-ask");
      const done = (yes) => { clearTimeout(timer); bar.hidden = true; answer(yes); if (yes) this.app.toast("A player is joining the jam."); };
      const timer = setTimeout(() => done(false), 45_000);
      bar.hidden = false;
      bar.querySelector(".yes").onclick = () => done(true);
      bar.querySelector(".no").onclick = () => done(false);
    });
  }

  // ------------------------------------------------------------------ joining

  /** Join the jam behind `code`; resolves with the host's welcome. */
  async join(code) {
    const guest = new Guest({
      welcome: (hello) => this.enter(hello),
      message: (m) => this.heard(m),
      closed: (why) => this.ended(why),
    });
    const hello = await guest.join(this.Peer || (await loadPeer()), code);
    this.link = guest;
    this.code = code;
    return hello;
  }

  /** Build the host's room here, on my own FM-1s. */
  async enter(hello) {
    this.arriving = true;
    const waiting = [];
    this.queue = waiting; // touches that arrive while the FM-1s boot
    await this.quietly(async () => {
      const session = await decode(new Uint8Array(hello.session));
      await Promise.all(session.decks.map(async (d) => {
        const info = hello.logs?.[d.index];
        d.replay = readReplay(info?.log);
        d.keepSaves = false;
        if (d.entry && !d.pkg) d.pkg = await this.obtain(d, info?.hash);
      }));
      await this.app.apply(session);
    });
    this.arriving = false;
    this.followClock(hello.clock);
    for (const m of waiting.splice(0)) this.heard(m);
    if (!this.wired) {
      this.wired = true;
      params.guard = (key) => !shared(key) || this.claim(key);
      Object.assign(this.room.transport, {
        // the host keeps the clock: my transport buttons ask it
        delegate: (name, v) => { if (name !== "bpm" || this.claim("bpm")) this.link.send({ t: "act", name, deck: null, args: [v], tick: null }); },
      });
    }
    this.render();
  }

  /** The very package the host runs: from the lists if they still have it, else from the host. */
  async obtain(d, wanted) {
    const listed = this.room.catalog.find(d.entry.id);
    if (listed && !listed.mine) {
      try {
        const pkg = await this.room.catalog.fetchPackage(listed);
        if ((await hash(pkg)) === wanted) return pkg;
      } catch { /* ask the host */ }
    }
    return new Promise((ok) => {
      const timer = setTimeout(() => ok(null), 30_000);
      (this.wanted ??= new Map()).set(d.index, (pkg) => { clearTimeout(timer); ok(pkg); });
      this.link.send({ t: "need", deck: d.index });
    });
  }

  heard(m) {
    if (m.t === "pkg") {
      const data = m.data instanceof Uint8Array ? m.data : m.data instanceof ArrayBuffer ? new Uint8Array(m.data) : null;
      if (data && data.length <= 8 << 20) this.wanted?.get(m.deck)?.(data);
      return;
    }
    if (this.arriving) { this.queue.push(m); return; }
    if (m.t === "clock") this.followClock(m);
    else if (m.t === "held") this.told();
    else if (m.t === "act") { const action = readAction(m); if (action) this.play(action, m.from ?? 0); }
  }

  ended(why) {
    this.room.transport?.stop("remote");
    $("#jam-ended .why").textContent = `The jam is over: ${why}.`;
    $("#jam-ended").hidden = false;
  }

  // ------------------------------------------------------------------ the dialog

  open() {
    $("#jam-dialog").showModal();
    this.render();
  }

  label() { return this.guest ? "Jamming" : this.hosting ? `Jam · ${this.link.players}` : "Jam"; }

  render() {
    $("#jam").setAttribute("aria-pressed", String(!!this.link));
    $("#jam").textContent = this.label();
    if (!$("#jam-dialog").open) return;
    const body = $("#jam-dialog .jam-body");
    const when = el("select", "jam-when");
    when.add(new Option("as it arrives", "now"));
    when.add(new Option("one bar later, in time", "bar"));
    when.value = this.when;
    when.addEventListener("change", () => {
      this.when = when.value;
      try { localStorage.setItem("fm1room.jamwhen", this.when); } catch { /* private mode */ }
    });
    const timing = el("label", "", "Play the others' touches ", when);
    if (this.guest) {
      const again = button("Match the host again", () => { this.link.again(); $("#jam-dialog").close(); this.app.toast("Fetching the host's room again…"); });
      body.replaceChildren(
        el("p", "", `You are in the jam ${this.code}${this.link.trip ? ` (${Math.round(this.link.trip)} ms there and back)` : ""}. Your device makes your sound.`),
        timing, el("p", "small", "If your FM-1s have drifted from the host's, fetch the room again: they restart as the host's are now."),
        el("div", "row", again, button("Leave the jam", () => { location.href = location.pathname; })));
      return;
    }
    if (!this.hosting) {
      const status = el("p", "small");
      const start = button("Start a jam", async () => {
        start.disabled = true;
        start.textContent = "Starting…";
        try { await this.host(); } catch (error) { console.error(error); start.disabled = false; start.textContent = "Start a jam"; status.textContent = `It did not start: ${error.message}.`; }
      });
      const code = el("input", "jam-code");
      Object.assign(code, { type: "text", maxLength: 12, placeholder: "ABCD-EFGH", autocomplete: "off" });
      code.setAttribute("autocapitalize", "characters");
      code.setAttribute("aria-label", "Jam code");
      const join = button("Join", () => {
        const c = readCode(code.value);
        if (!c) { status.textContent = "A code is eight letters and numbers."; return; }
        location.hash = `jam=${c}`;
        location.reload();
      });
      body.replaceChildren(
        el("p", "", "Play this room with someone anywhere: you give them a code, and they can use every FM-1 and the mixer with you."),
        start, status, el("h3", "", "Or join someone"), el("div", "row", code, join));
      return;
    }
    const link = `${shareBase()}#jam=${this.link.code}`;
    const field = el("input", "link-text");
    Object.assign(field, { type: "text", readOnly: true, value: link });
    field.setAttribute("aria-label", "Link to join");
    const copy = button("Copy", async () => { field.select(); try { await navigator.clipboard.writeText(link); } catch { document.execCommand("copy"); } this.app.toast("Link copied."); });
    const share = button("Share…", () => navigator.share({ title: "Join my FM-1 jam", url: link }).catch(() => {}));
    share.hidden = !navigator.share;
    const players = el("ul", "players", ...[...this.link.guests].filter(([, g]) => !g.waiting).map(([p]) => {
      const name = el("b", "", `Player ${p + 1}`);
      name.style.color = PLAYER_COLOURS[p];
      return el("li", "", name, button("Remove", () => this.link.leave(p)));
    }));
    body.replaceChildren(
      el("p", "", "Give this code to the other player:"), el("p", "code-big", this.link.code),
      el("div", "row", field, copy, share),
      players.children.length ? players : el("p", "small", "Nobody has joined yet. You will be asked before anyone gets in."),
      timing, button("End the jam", () => this.end()));
  }
}

