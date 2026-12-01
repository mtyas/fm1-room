// One FM-1 in the room: its worker, the firmware in it, and how it follows the transport.
import { db } from "./db.js";
import { recipeFor } from "./recipes.js";
import { adviceFor } from "./advice.js";
import { SR } from "./timeline.js";

export const MHZ = [80, 100, 120, 160, 200, 240];
const KEY_PLAY = 12;

const store = {
  frozen: false, // true while a guest in a jam: this browser's own room is left as it was
  get(key) { try { return JSON.parse(localStorage.getItem(`fm1room.${key}`)); } catch { return null; } },
  set(key, v) { if (this.frozen) return; try { localStorage.setItem(`fm1room.${key}`, JSON.stringify(v)); } catch { /* private mode */ } },
};

export const guestStorage = () => { store.frozen = true; };

export const hash = async (bytes) => {
  const d = await crypto.subtle.digest("SHA-1", bytes);
  return [...new Uint8Array(d)].slice(0, 10).map((b) => b.toString(16).padStart(2, "0")).join("");
};

export class Deck {
  constructor(index, room) {
    this.index = index;
    this.room = room;        // { audio, transport, catalog, module, changed(deck, what) }
    this.worker = null;
    this.entry = null;
    this.status = "empty";   // empty | loading | booting | live | error
    this.message = "";
    this.mode = "midi";
    this.nudgeMs = 0;
    this.mhz = 120;
    this.running = false;    // as far as the room knows, this deck is playing
    this.powered = true;
    this.lcd = null;
    this.leds = new Float32Array(41);
    this.held = new Set();
    this.load_ = 0;
    this.starved = 0;
    this.dropouts = 0;
    this.pot = 900;
    this.generation = 0;
    this.log = [];           // touches since this firmware started
    this.bootFlash = null;   // the saved flash it started from
    this.marks = [];
    this.lastUsed = 0;
  }

  changed(what) { this.room.changed(this, what); }

  /** Pass a touch on to the others in a jam. */
  report(name, ...args) { this.room.local?.(name, this.index, ...args); }

  /** Note a touch, so someone joining later can play it back. */
  record(kind, a, b) {
    this.used = true;
    this.lastUsed = performance.now();
    this.room.touched?.(this.index);
    if (this.status !== "live") return;
    const now = performance.now();
    this.log.push([Math.min(250, Math.round(now - (this.loggedAt || now))), kind, a, b]);
    this.loggedAt = now;
    if (this.log.length > 4000) this.log.splice(0, 500);
  }

  key_(name) { return `${this.room.prefix || ""}${name}`; } // where this FM-1 keeps things

  /** A firmware picked by hand: the one on offer now, not a version a session brought. */
  async choose(entry) {
    await db.del(this.key_(`pin:${this.index}`));
    if (this.room.jamming?.()) {
      // the others are sent the very package, so theirs is the same (and your own builds work)
      try {
        const pkg = await this.room.catalog.fetchPackage(entry);
        this.report("load", entry, pkg);
        return this.take(entry, pkg);
      } catch (error) { return this.fail(error.message); }
    }
    return this.load(entry);
  }

  /** Load this exact package. */
  async take(entry, pkg) {
    await db.set(this.key_(`pin:${this.index}`), { id: entry.id, entry, pkg });
    return this.load(entry);
  }

  /**
   * Load a firmware: a new worker each time, so the old machine's memory is freed.
   * `mode`, `nudge`, `mhz`: given by a session; otherwise as last used with this firmware.
   */
  async load(entry, { mhz, mode, nudge, replay } = {}) {
    const generation = ++this.generation;
    await this.stopWorker();
    if (generation !== this.generation) return;
    const recipe = recipeFor(entry);
    const prefs = store.get(`fw.${entry.id}`) || {};
    this.entry = entry;
    this.mode = mode || (prefs.syncChosen && prefs.mode) || recipe.mode;
    this.syncChosen = !!prefs.syncChosen;
    this.nudgeMs = nudge ?? prefs.nudge ?? recipe.nudge;
    // enough emulated clock for the firmware to keep up when played hard: measured ones are
    // in the recipes; one nobody has run here gets some margin
    this.mhzChosen = !!prefs.chosen;
    this.floor = prefs.floor || 0;
    this.mhz = mhz || (prefs.chosen && prefs.mhz) || Math.max(entry.minMhz || 0, recipe.mhz || (entry.tested ? 100 : 120));
    this.status = "loading";
    this.message = "downloading";
    this.running = false;
    this.powered = true;
    this.lcd = null;
    this.leds = new Float32Array(41);
    this.held.clear();
    this.starved = this.dropouts = this.load_ = 0;
    this.used = this.running = false;
    this.marks = [];
    this.starving = 0;
    this.advice = null;
    this.bad = this.busySince = 0;
    this.changed("firmware");
    store.set(`deck.${this.index}`, entry.id);
    try {
      // a session pins the exact package it was saved with, which its saved flash belongs to
      const pin = await db.get(this.key_(`pin:${this.index}`));
      const pkg = pin?.id === entry.id ? pin.pkg : await this.room.catalog.fetchPackage(entry);
      if (generation !== this.generation) return;
      this.pkg = pkg;
      const id = await hash(pkg);
      this.saveKey = this.key_(`save:${this.index}:${entry.id}`);
      const save = await db.get(this.saveKey);
      if (generation !== this.generation) return;
      const sectors = save && save.hash === id ? save.sectors : null;
      this.packageHash = id;
      this.bootFlash = sectors?.byteLength ? sectors.slice() : null;
      this.log = replay ? replay.slice() : [];
      this.loggedAt = 0;

      const worker = new Worker(new URL("./worker/deck-worker.js", import.meta.url), { type: "module" });
      const channel = new MessageChannel();
      this.worker = worker;
      worker.onmessage = ({ data }) => { if (generation === this.generation) this.receive(data); };
      worker.onerror = (e) => { if (generation === this.generation) this.fail(e.message || "the deck's worker failed"); };
      this.room.audio.hub.port.postMessage({ type: "attach", slot: this.index, port: channel.port1 }, [channel.port1]);
      worker.postMessage({ type: "init", module: this.room.module, port: channel.port2 }, [channel.port2]);
      this.status = "booting";
      this.message = "booting";
      const copy = pkg.slice();
      worker.postMessage({
        type: "boot", pkg: copy, mhz: this.mhz, sectors,
        // put the firmware's clock source where this deck's sync mode needs it
        macro: this.mode === "midi" ? recipe.macro : sectors ? recipe.undo : null,
        mode: this.mode, nudge: this.nudgeFrames(), transport: this.room.transport.state(), replay,
        frameMs: (this.room.deckCount?.() || 0) > 6 ? 90 : 45,
      }, [copy.buffer]);
      this.changed("status");
    } catch (error) {
      if (generation === this.generation) this.fail(error.message);
    }
  }

  fail(message) {
    this.status = "error";
    this.message = message;
    this.changed("status");
  }

  receive(m) {
    if (m.type === "frame") {
      if (m.lcd) this.lcd = m.lcd;
      this.leds = m.leds;
      if (this.status === "booting") this.progress = m.booting ?? 1;
      else this.load_ = this.load_ ? this.load_ * 0.8 + m.load * 0.2 : m.load;
      this.starved = m.starved;
      if (this.status === "live" && this.powered) this.measure(m.starved);
      if (m.halted && this.status !== "error") this.fail("the firmware halted in the emulator (it may need a different CPU clock)");
      this.changed(m.lcd ? "screen" : "leds");
    } else if (m.type === "booted") {
      this.status = "live";
      this.message = "";
      this.liveSince = performance.now();
      this.pot !== 900 && this.send({ type: "pot", value: this.pot });
      this.send({ type: "transport", state: this.room.transport.state() });
      if (this.startOff) { this.startOff = false; this.setPower(false); }
      this.changed("status");
    } else if (m.type === "live") {
      if (this.room.transport.playing && this.mode !== "off") this.startAt(this.room.transport.launch());
    } else if (m.type === "flash") {
      db.set(this.saveKey, { hash: this.packageHash, sectors: m.sectors, saved: Date.now() });
    } else if (m.type === "resync") {
      this.dropouts++;
    } else if (m.type === "error") {
      this.fail(m.message);
    } else if (m.type === "snapshot") {
      this.snapshots?.get(m.id)?.(m.sectors);
    } else if (m.type === "flushed") {
      this.flushed?.();
    }
  }

  /** Keep count of the audio the firmware did not fill in time, over the last few seconds. */
  measure(starved) {
    const now = performance.now();
    this.marks.push([now, starved]);
    while (this.marks.length > 2 && now - this.marks[0][0] > 5000) this.marks.shift();
    this.starving = starved - this.marks[0][1];
    // a firmware that has just started is still being compiled: no verdict on that
    if (now - this.liveSince < 12_000) return;
    // "this device is too slow" only when it has been so for several seconds, not one busy moment
    this.busySince = this.load_ > 0.95 ? this.busySince || now : 0;
    const sustained = this.busySince && now - this.busySince > 4000;
    // advice stays up until things have been fine for a while
    const wanted = adviceFor({ entry: this.entry, mhz: this.mhz, floor: this.floor, starving: this.starving, load_: sustained ? this.load_ : 0, bad: this.bad });
    if (wanted) { this.advice = wanted; this.advisedAt = now; }
    else if (this.advice && now - this.advisedAt > 20_000) this.advice = null;
  }

  /** Whether a restart now would interrupt or lose nothing the player is doing. */
  idle() {
    return this.status === "live" && !this.running && !this.held.size && performance.now() - this.lastUsed > 8000;
  }

  /**
   * Another emulated clock: the FM-1 restarts, as if switched off and on, with what it has
   * saved. Edits it has not saved are lost.
   */
  async changeClock(mhz) {
    if (!this.entry || mhz === this.mhz) return;
    await this.snapshot(); // stored, so the restart finds it
    if (this.advice?.kind === "raise" && mhz > this.mhz) this.floor = mhz;
    this.mhz = mhz;
    this.mhzChosen = true;
    this.remember();
    await this.load(this.entry, { mhz });
  }

  send(message) { this.worker?.postMessage(message); }

  /** What this FM-1 has saved to its flash, as of now (null: nothing beyond the firmware). */
  async snapshot() {
    if (!this.entry) return null;
    if (this.worker && this.status === "live") {
      this.snapshots ??= new Map();
      const id = (this.snapshotId = (this.snapshotId || 0) + 1);
      const sectors = await new Promise((ok) => {
        this.snapshots.set(id, ok);
        this.send({ type: "snapshot", id });
        setTimeout(() => ok(undefined), 3000);
      });
      this.snapshots.delete(id);
      if (sectors) {
        db.set(this.saveKey, { hash: this.packageHash, sectors, saved: Date.now() });
        return sectors.byteLength ? sectors : null;
      }
    }
    const save = await db.get(this.key_(`save:${this.index}:${this.entry.id}`));
    return save && save.hash === this.packageHash && save.sectors.byteLength ? save.sectors : null;
  }

  /** Take on a session's state for this FM-1. */
  async restore(saved) {
    this.generation++;
    await this.stopWorker(); // (its last flash is stored before the session's replaces it)
    const { entry } = saved;
    if (!entry) return this.unload();
    if (saved.pkg) await db.set(this.key_(`pin:${this.index}`), { id: entry.id, entry, pkg: saved.pkg });
    else await db.del(this.key_(`pin:${this.index}`));
    const key = this.key_(`save:${this.index}:${entry.id}`);
    if (saved.flash && saved.pkg) await db.set(key, { hash: await hash(saved.pkg), sectors: saved.flash, saved: Date.now() });
    else if (!saved.keepSaves) await db.del(key);
    this.entry = null;
    this.pot = saved.pot;
    this.startOff = !saved.powered;
    await this.load(entry, { mhz: saved.mhz, mode: saved.mode, nudge: saved.nudge, replay: saved.replay });
    this.remember();
  }

  async stopWorker() {
    const worker = this.worker;
    if (!worker) return;
    // give it a moment to hand over unsaved flash
    await new Promise((ok) => {
      this.flushed = ok;
      worker.onmessage = ({ data }) => this.receiveFinal(data, ok);
      worker.postMessage({ type: "flush" });
      setTimeout(ok, 400);
    });
    worker.terminate();
    if (this.worker === worker) this.worker = null;
    this.room.audio.hub.port.postMessage({ type: "detach", slot: this.index });
  }

  receiveFinal(m, done) {
    if (m.type === "flash") db.set(this.saveKey, { hash: this.packageHash, sectors: m.sectors, saved: Date.now() });
    else if (m.type === "flushed") done();
  }

  async unload() {
    this.generation++;
    await this.stopWorker();
    this.entry = null;
    this.pkg = null;
    db.del(this.key_(`pin:${this.index}`));
    this.status = "empty";
    this.running = false;
    this.lcd = null;
    this.leds = new Float32Array(41);
    store.set(`deck.${this.index}`, null);
    this.changed("firmware");
  }

  async reload() {
    if (!this.entry) return;
    this.report("reload");
    // your own build is read from disk again
    if (this.entry.id.startsWith("local:") && !this.room.jamming?.()) await db.del(this.key_(`pin:${this.index}`));
    return this.load(this.entry, { mhz: this.mhz });
  }

  /** Throw away this deck's saved settings and patterns for its firmware, and reboot it. */
  async factoryReset() {
    if (!this.entry) return;
    this.generation++;
    await this.stopWorker();
    await db.del(this.saveKey);
    await this.load(this.entry, { mhz: this.mhz });
  }

  // ------------------------------------------------------------------ the panel

  key(id, down) {
    if (down === this.held.has(id)) return;
    this.room.touched?.(this.index);
    if (down) this.held.add(id); else this.held.delete(id);
    this.send({ type: "key", id, down });
    this.record("k", id, down ? 1 : 0);
    this.report("key", id, down);
    // a PLAY pressed by hand starts or stops it; remember, so the room's Stop agrees
    if (id === KEY_PLAY && down && this.mode === "play") { this.running = !this.running; this.changed("sync"); }
    this.changed("input");
  }

  encoder(enc, clicks) {
    this.send({ type: "enc", enc, clicks });
    this.record("e", enc, clicks);
    this.report("enc", enc, Math.max(-8, Math.min(8, clicks)));
  }

  setPot(v) {
    this.pot = Math.max(0, Math.min(1023, Math.round(v)));
    this.send({ type: "pot", value: this.pot });
    this.record("p", this.pot);
    this.report("pot", this.pot);
  }

  midi(bytes) {
    this.used = true; // being played: never restarted under the player's hands
    this.lastUsed = performance.now();
    this.room.touched?.(this.index);
    this.send({ type: "midi", bytes });
    if ((bytes[0] & 0xe0) !== 0x80) this.record("m", [...bytes]); // notes leave no mark; controllers do
    this.report("midi", [...bytes]);
  }

  // ------------------------------------------------------------------ transport

  nudgeFrames() { return Math.round((this.nudgeMs / 1000) * SR); }

  remember() {
    if (this.entry) store.set(`fw.${this.entry.id}`, { mode: this.mode, syncChosen: this.syncChosen, nudge: this.nudgeMs, mhz: this.mhz, chosen: this.mhzChosen, floor: this.floor });
  }

  setSync(mode, nudgeMs = this.nudgeMs) {
    const switched = mode !== this.mode;
    if (switched) this.report("sync", mode);
    if (switched && this.running) this.stopAt(this.room.transport.soon());
    this.mode = mode;
    if (switched) this.syncChosen = true;
    this.nudgeMs = Math.max(-80, Math.min(80, nudgeMs));
    this.remember();
    this.send({ type: "sync", mode, nudge: this.nudgeFrames() });
    if (switched && this.entry && this.status === "live") {
      const recipe = recipeFor(this.entry);
      const steps = mode === "midi" ? recipe.macro : recipe.undo;
      if (steps) this.send({ type: "macro", steps });
    }
    this.changed("sync");
  }

  startAt(at, { rewind = false, resume = false } = {}) {
    if (this.mode === "off" || this.status !== "live" || this.running) return;
    this.running = true;
    const kind = this.mode !== "midi" ? "play" : resume ? "continue" : "start";
    this.send({ type: "event", event: { kind, at, rewind } });
    this.changed("sync");
  }

  stopAt(at) {
    if (this.status !== "live" || !this.running) return;
    this.running = false;
    this.send({ type: "event", event: { kind: this.mode === "midi" ? "stop" : "play", at } });
    this.changed("sync");
  }

  // on the next bar, beat, or at once: the clock panel's choice
  startOnBar() { this.report("run", true); this.startAt(this.room.transport.launch()); }
  stopOnBar() { this.report("run", false); this.stopAt(this.room.transport.launch()); }

  /** Turn SELECT, which most sequencer firmwares use for tempo, by a number of BPM. */
  nudgeTempo(clicks) { this.encoder(0, clicks); }

  setPower(on) {
    this.powered = on;
    if (!on) { this.running = false; this.load_ = 0; }
    this.send({ type: "power", on });
    this.changed("status");
  }
}

export const savedFirmware = (index) => store.get(`deck.${index}`);
