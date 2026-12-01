// One emulated FM-1: the fm1-emu WebAssembly instance, driven in 128-frame blocks on the
// room's shared timeline. No browser APIs here, so tests/sync.test.mjs runs it under Node.
//
// jitImports is adapted from fm1-emu's web/worklet.js (MIT, (c) 2026 Joakim Eriksson).
import { SR, BLOCK, tickAt, tickFrame } from "../timeline.js";

// each block is run in two halves, so clock bytes and key presses land within 1.5 ms
const STEP = BLOCK / 2;

const SECTOR = 4096;
export const KEY_PLAY = 12;

function jitImports(exports) {
  let next;
  return {
    fm1_jit_compile(ptr, len, hRead, hWrite, hOp) {
      try {
        const x = exports();
        const bytes = new Uint8Array(x.memory.buffer, ptr, len).slice();
        const table = x.__indirect_function_table;
        const env = { memory: x.memory, h_read: table.get(hRead), h_write: table.get(hWrite), h_op: table.get(hOp) };
        const run = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env }).exports.run;
        if (next === undefined || next >= table.length) { next = table.length; table.grow(256); }
        const slot = next++;
        table.set(slot, run);
        return slot;
      } catch {
        return 0; // the emulator interprets that block instead
      }
    },
  };
}

export class Engine {
  /** Boot a whole update package (.fwsc). `sectors`: saved flash sectors to restore. */
  static async boot(module, { pkg, mhz, sectors }) {
    let x;
    x = (await WebAssembly.instantiate(module, { env: jitImports(() => x) })).exports;
    x.fm1_jit(1, 16); // quick to compile while booting; live() slows it down
    // the emulator's even pace: emulated time follows the audio block by block instead of
    // jumping a whole DMA buffer at once, which is what keeps incoming MIDI clock steady
    x.fm1_ahead?.(1024);
    const copy = (bytes) => {
      const p = x.fm1_alloc(bytes.byteLength);
      new Uint8Array(x.memory.buffer, p, bytes.byteLength).set(new Uint8Array(bytes.buffer ?? bytes, bytes.byteOffset ?? 0, bytes.byteLength));
      return p;
    };
    if (x.fm1_boot_fwsc(copy(pkg), pkg.byteLength, 0, 0, mhz) !== 0) {
      throw new Error("not an FM-1 update package the emulator can unpack");
    }
    if (x.fm1_board() !== 0) throw new Error("this package is for the SMK-37, not the FM-1");
    let restored = false;
    if (sectors?.byteLength) restored = x.fm1_flash_restore(copy(sectors), sectors.byteLength) === 0;
    const engine = new Engine(x, mhz);
    engine.restored = restored;
    return engine;
  }

  constructor(x, mhz) {
    this.x = x;
    this.mhz = mhz;
    this.pos = 0;            // timeline frame of the next block
    this.mode = "play";      // "midi": clock + start/stop | "play": press PLAY | "off"
    this.nudge = 0;          // frames: this deck's timing offset
    this.transport = { playing: false, bpm: 120, epoch: 0, epochTick: 0 };
    this.tempoQueue = [];
    this.events = [];
    this.nextTick = 0;
    this.silent = 0;         // blocks in a row that came back short of audio
  }

  /** Audio is wanted from now: compile new code a little at a time, so no block stalls. */
  live() { this.x.fm1_jit(1, 3); }

  get ms() { return this.x.fm1_ms(); }
  get halted() { return this.x.fm1_halted() !== 0; }
  get starved() { return this.x.fm1_starved?.() ?? 0; }

  /** Run the machine for `frames` of audio; returns the frames that are real audio. */
  run(frames = BLOCK) {
    // 20 ms of emulated time at most, so a boot is quick and a long DMA half buffer fits;
    // a firmware that has gone quiet gets less, so it cannot eat a whole CPU core.
    const seconds = this.silent > 80 ? (1.5 * frames) / SR : 0.02;
    const have = this.x.fm1_render(frames, this.mhz * 1e6 * seconds);
    this.silent = have < frames ? this.silent + 1 : 0;
    return have;
  }

  /** Run `ms` of emulated time without keeping the audio. */
  skip(ms) {
    const until = this.ms + ms;
    for (let i = 0; this.ms < until && !this.halted && i < 20000; i++) this.run();
  }

  key(id, down) { this.x.fm1_key(id, down ? 1 : 0); }
  encoder(enc, clicks) { this.x.fm1_enc(enc, clicks); }
  pot(value) { this.x.fm1_pot(value); }
  midi(bytes) { for (const b of bytes) this.x.fm1_midi(b); }

  /** Panel steps run off the timeline, after boot: ["key", id] | ["enc", enc, clicks] | ["wait", ms]. */
  macroStep([kind, a, b]) {
    if (kind === "key") { this.key(a, true); this.skip(90); this.key(a, false); this.skip(250); }
    else if (kind === "enc") { for (let i = 0; i < Math.abs(b); i++) { this.encoder(a, Math.sign(b)); this.skip(70); } this.skip(200); }
    else if (kind === "wait") this.skip(a);
  }

  /** Touches recorded on another player's FM-1, [wait ms, kind, a, b], as fast as this core goes. */
  replayStep([wait, kind, a, b]) {
    if (wait) this.skip(wait);
    // PLAY and REC are left out: the room starts and stops this FM-1 itself
    if (kind === "k") { if (a !== KEY_PLAY && a !== 13) this.key(a, !!b); }
    else if (kind === "e") this.encoder(a, b);
    else if (kind === "p") this.pot(a);
    else if (kind === "m") this.midi(a);
    this.skip(8);
  }

  // ------------------------------------------------------------------ timeline

  seek(frame) {
    this.pos = frame;
    this.nextTick = Math.ceil(tickAt(this.transport, frame - this.nudge) - 1e-9);
    // presses whose time has passed are dropped, but a held PLAY is let go
    this.events = this.events.filter((e) => {
      if (e.at + this.nudge >= frame) return true;
      if (e.kind === "playUp") this.key(KEY_PLAY, false);
      return false;
    });
  }

  setTransport(t) {
    this.transport = { ...t };
    this.tempoQueue = [];
    this.nextTick = Math.ceil(tickAt(this.transport, this.pos - this.nudge) - 1e-9);
  }

  /** A tempo change that takes effect on tick `tick`, frame `at`. */
  changeTempo({ at, tick, bpm }) { this.tempoQueue.push({ at, tick, bpm }); }

  /** "start" | "continue" | "stop" (MIDI transport) or "play" (the PLAY button) at a frame. */
  schedule(event) {
    this.events.push(event);
    this.events.sort((a, b) => a.at - b.at);
  }

  setSync(mode, nudge) {
    this.mode = mode;
    if (nudge !== this.nudge) {
      this.nudge = nudge;
      this.nextTick = Math.ceil(tickAt(this.transport, this.pos - nudge) - 1e-9);
    }
  }

  apply(event) {
    if (event.kind === "start") {
      if (this.mode !== "midi") return;
      this.midi([0xfa]);
      // an external clock started a moment ago: the ticks since then follow at once
      if (event.rewind) this.nextTick = 0;
    } else if (event.kind === "continue") { if (this.mode === "midi") this.midi([0xfb]); }
    else if (event.kind === "stop") { if (this.mode === "midi") this.midi([0xfc]); }
    else if (event.kind === "play") {
      this.key(KEY_PLAY, true);
      this.schedule({ kind: "playUp", at: event.at + Math.round(0.07 * SR) });
    } else if (event.kind === "playUp") this.key(KEY_PLAY, false);
  }

  /** Everything due before frame `end`, in time order; an event beats a tick on the same frame. */
  dispatch(end) {
    for (;;) {
      while (this.tempoQueue.length && tickFrame(this.transport, this.nextTick) >= this.tempoQueue[0].at - 0.5) {
        const c = this.tempoQueue.shift();
        this.transport = { ...this.transport, bpm: c.bpm, epoch: c.at, epochTick: c.tick };
      }
      const tick = tickFrame(this.transport, this.nextTick) + this.nudge;
      const event = this.events[0];
      const due = event ? event.at + this.nudge : Infinity;
      if (due < end && due <= tick + 0.5) { this.events.shift(); this.apply(event); continue; }
      if (tick < end) {
        if (this.mode === "midi") this.midi([0xf8]);
        this.onTick?.(this.nextTick, tick);
        this.nextTick++;
        continue;
      }
      return;
    }
  }

  /** Render the block at `pos` into outL/outR at `offset`. */
  render(outL, outR, offset = 0) {
    for (let done = 0; done < BLOCK; done += STEP) {
      this.dispatch(this.pos + STEP);
      this.run(STEP);
      const buffer = this.x.memory.buffer;
      if (this.views?.buffer !== buffer) {
        this.views = { buffer, l: new Float32Array(buffer, this.x.fm1_out_l(), STEP), r: new Float32Array(buffer, this.x.fm1_out_r(), STEP) };
      }
      outL.set(this.views.l, offset + done);
      outR.set(this.views.r, offset + done);
      this.pos += STEP;
    }
  }

  // ------------------------------------------------------------------ screen, LEDs, flash

  lcdRevision() { return this.x.fm1_lcd_revision(); }
  lcd() { return new Uint16Array(this.x.memory.buffer, this.x.fm1_lcd(), 240 * 240).slice(); }

  leds() { return new Float32Array(this.x.memory.buffer, this.x.fm1_leds(), 41).slice(); }

  flashRevision() { return this.x.fm1_flash_revision(); }
  flashBusy() { return this.x.fm1_flash_busy() !== 0; }

  /** The 4 KiB sectors that differ from the package's flash, as the emulator restores them. */
  savedSectors() {
    const { x } = this;
    const length = x.fm1_flash_len();
    const base = new Uint32Array(x.memory.buffer, x.fm1_flash_base(), length / 4);
    const flash = new Uint32Array(x.memory.buffer, x.fm1_flash(), length / 4);
    const changed = [];
    for (let s = 0; s < length / SECTOR; s++) {
      const from = (s * SECTOR) / 4;
      for (let i = from; i < from + SECTOR / 4; i++) if (base[i] !== flash[i]) { changed.push(s); break; }
    }
    const out = new Uint8Array(changed.length * (SECTOR + 4));
    changed.forEach((s, n) => {
      const at = n * (SECTOR + 4);
      new DataView(out.buffer).setUint32(at, s * SECTOR, true);
      out.set(new Uint8Array(x.memory.buffer, x.fm1_flash() + s * SECTOR, SECTOR), at + 4);
    });
    return out;
  }
}
