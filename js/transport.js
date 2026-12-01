// The room's transport: tempo, play and stop, owned here and mirrored to every deck.
// The tempo is the room's own (the virtual MIDI clock) or an external clock's.
import { SR, TICKS_PER_BAR, PPQ, alignBlock, tickAt, tickFrame, nextBar } from "./timeline.js";

export const MIN_BPM = 1, MAX_BPM = 999;
const clampBpm = (v) => Math.max(MIN_BPM, Math.min(MAX_BPM, v));

export class Transport {
  constructor(audio, decks) {
    this.audio = audio;
    this.decks = decks;      // () => the room's decks
    let bpm = 120;
    try { bpm = clampBpm(Number(localStorage.getItem("fm1room.bpm")) || 120); } catch { /* private mode */ }
    this.t = { playing: false, bpm, epoch: 0, epochTick: 0 };
    this.segments = [this.t]; // recent tempo history, for the clock sent to hardware
    this.generation = 0;      // counts re-seatings of the timeline
    this.external = false;    // an external clock sets the tempo
    this.quantize = "bar";    // when a deck is started or stopped: "bar" | "beat" | "now"
    this.delayBpm = bpm;
    audio.setTempo(bpm);
  }

  get playing() { return this.t.playing; }
  get bpm() { return this.t.bpm; }
  state() { return { ...this.t }; }

  /** The earliest frame every deck can still act on: past what they have already rendered. */
  soon() { return alignBlock(this.audio.now() + this.audio.lead + Math.round(SR * 0.15)); }

  nextBar() { return Math.round(nextBar(this.t, this.soon()).frame); }

  /** Where a deck started or stopped now should come in. */
  launch() {
    const from = this.soon();
    if (this.quantize === "now") return from;
    if (this.quantize === "beat") return Math.round(tickFrame(this.t, Math.ceil(tickAt(this.t, from) / PPQ - 1e-9) * PPQ));
    return this.nextBar();
  }

  /** Move every deck to a new timeline outright. */
  reseat(state) {
    this.t = state;
    this.segments = [state];
    this.generation++;
    for (const d of this.decks()) d.send({ type: "transport", state: this.state() });
  }

  /** A new tempo and position from frame `at` on, without a jump. */
  change({ at, tick, bpm }) {
    this.t = { ...this.t, bpm, epoch: at, epochTick: tick };
    this.segments.push(this.t);
    if (this.segments.length > 24) this.segments.shift();
    for (const d of this.decks()) d.send({ type: "tempo", at, tick, bpm });
  }

  frameOfTick(tick) {
    let s = this.segments[0];
    for (let i = this.segments.length - 1; i >= 0; i--) if (this.segments[i].epochTick <= tick) { s = this.segments[i]; break; }
    return tickFrame(s, tick);
  }

  /** `source`: "remote" when another player asked for it. */
  start(source) {
    if (this.delegate && !source) return this.delegate("transport", true); // in a jam, the host keeps the clock
    if (this.t.playing) return;
    // (with players elsewhere, far enough ahead for the news to reach them first)
    const at = this.soon() + (this.startDelay || 0);
    this.reseat({ playing: true, bpm: this.t.bpm, epoch: at, epochTick: 0 });
    for (const d of this.decks()) { d.running = false; d.startAt(at); }
    this.onstart?.(at, 0xfa);
    this.onchange?.();
  }

  stop(source) {
    if (this.delegate && !source) return this.delegate("transport", false);
    if (!this.t.playing) return;
    const at = this.soon();
    this.t = { ...this.t, playing: false };
    for (const d of this.decks()) d.stopAt(at);
    this.onstart?.(at, 0xfc);
    this.onchange?.();
  }

  toggle() { if (this.t.playing) this.stop(); else this.start(); }

  /** The room's own tempo; ignored while an external clock leads. */
  setBpm(bpm, source) {
    if (this.external || !Number.isFinite(bpm)) return;
    if (this.delegate) { if (!source) this.delegate("bpm", Math.round(clampBpm(bpm) * 100) / 100); return; }
    if (!source && this.guard && !this.guard("bpm")) return; // another player has the tempo
    bpm = Math.round(clampBpm(bpm) * 100) / 100;
    if (bpm === this.t.bpm) return;
    // from "soon", not from the next tick: at 1 BPM that is seconds away
    const at = Math.max(this.soon(), this.t.epoch);
    this.change({ at, tick: tickAt(this.t, at), bpm });
    this.delayTempo(bpm);
    if (!this.volatile) try { localStorage.setItem("fm1room.bpm", String(bpm)); } catch { /* private mode */ }
    this.onchange?.();
  }

  delayTempo(bpm) {
    if (Math.abs(bpm - this.delayBpm) < (this.external ? 0.5 : 0.001)) return;
    this.delayBpm = bpm;
    this.audio.setTempo(bpm);
  }

  // ------------------------------------------------------------------ another player's clock

  /** Keep to a jam host's transport: tick `tick` sounds on my frame `frame`. */
  adopt({ playing, bpm, tick, frame }) {
    bpm = clampBpm(bpm);
    const theirs = { playing, bpm, epoch: frame, epochTick: tick };
    const soon = this.soon();
    const was = this.t.playing;
    if (playing && !was) {
      this.reseat(theirs);
      const first = Math.round(this.frameOfTick(0));
      for (const d of this.decks()) {
        d.running = false;
        if (first >= soon) d.startAt(first);
        // the news came late: a clocked FM-1 catches up, the others wait for a bar line
        else if (d.mode === "midi" && tickAt(this.t, soon) < TICKS_PER_BAR) d.startAt(soon, { rewind: true });
        else d.startAt(Math.round(nextBar(this.t, soon).frame));
      }
    } else {
      if (!playing && was) {
        this.t = { ...this.t, playing: false };
        for (const d of this.decks()) d.stopAt(soon);
      }
      // nudge back into line when more than a twentieth of a tick out, or at another tempo
      const target = tickAt(theirs, soon);
      if (bpm !== this.t.bpm || Math.abs(target - tickAt(this.t, soon)) > 0.05) this.follow(soon, target, bpm);
    }
    this.delayTempo(bpm);
    this.onchange?.();
  }

  // ------------------------------------------------------------------ external clock

  setExternal(on) {
    if (on === this.external) return;
    this.external = on;
    this.onchange?.();
  }

  /** The external Start: its first tick fell on `frame0`, a moment ago. */
  externalStart(frame0, bpm) {
    this.external = true;
    this.reseat({ playing: true, bpm: clampBpm(bpm), epoch: frame0, epochTick: 0 });
    const at = this.soon();
    for (const d of this.decks()) {
      d.running = false;
      // clocked decks start now and are sent the ticks they missed; the others wait for a bar line
      if (d.mode === "midi") d.startAt(at, { rewind: true });
      else d.startAt(Math.round(nextBar(this.t, at).frame));
    }
    this.delayTempo(this.t.bpm);
    this.onstart?.(at, 0xfa);
    this.onchange?.();
  }

  externalContinue() {
    if (this.t.playing) return;
    this.t = { ...this.t, playing: true };
    const at = this.soon();
    for (const d of this.decks()) {
      d.send({ type: "transport", state: this.state() });
      d.startAt(d.mode === "midi" ? at : this.nextBar(), { resume: true });
    }
    this.onstart?.(at, 0xfb);
    this.onchange?.();
  }

  /** Keep to the external clock: tick `tick` belongs on frame `at`. */
  follow(at, tick, bpm) {
    bpm = Math.round(clampBpm(bpm) * 1000) / 1000;
    if (Math.abs(tick - tickAt(this.t, at)) > 12) this.reseat({ ...this.t, bpm, epoch: at, epochTick: tick });
    else this.change({ at, tick, bpm });
    this.delayTempo(bpm);
    this.onchange?.();
  }

  // ------------------------------------------------------------------

  /** Where the sound leaving the speakers is: { bar, beat, phase (0..1 of the beat) }. */
  position() {
    const latency = (this.audio.ctx.outputLatency || this.audio.ctx.baseLatency || 0) * SR;
    const tick = tickAt(this.t, this.audio.now() - latency);
    if (!this.t.playing || tick < 0) return { bar: 1, beat: 1, phase: 0, running: false };
    return {
      bar: Math.floor(tick / TICKS_PER_BAR) + 1,
      beat: Math.floor((tick % TICKS_PER_BAR) / PPQ) + 1,
      phase: (tick % PPQ) / PPQ,
      running: true,
    };
  }
}
