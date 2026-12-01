// The audio graph: hub worklet -> per-deck channel strips (trim, 3-band EQ, pan, fader,
// two post-fader sends) -> master, with a reverb and a tempo delay on the sends.
import { params, MAX_DECKS, DELAY_DIVS, faderGain } from "./params.js";
import { SR } from "./timeline.js";

const dbGain = (v) => 10 ** (v / 20);

export class Audio {
  static async create(lead) {
    // iPad / iPhone: play even with the ring switch on silent
    try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch { /* older Safari */ }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx({ sampleRate: SR, latencyHint: "interactive" });
    await ctx.resume();
    if (!ctx.audioWorklet) throw new Error("This browser needs a secure page (https or localhost) for audio worklets.");
    await ctx.audioWorklet.addModule(new URL("./worklet/hub-worklet.js", import.meta.url));
    return new Audio(ctx, lead);
  }

  constructor(ctx, lead) {
    this.ctx = ctx;
    this.bpm = 120;
    this.lead = Math.max(lead, 12288); // until the hub says
    this.hub = new AudioWorkletNode(ctx, "fm1-hub", {
      numberOfInputs: 0,
      numberOfOutputs: MAX_DECKS,
      outputChannelCount: new Array(MAX_DECKS).fill(2),
      processorOptions: { lead },
    });
    this.baseLead = lead;
    this.hub.port.onmessage = ({ data }) => {
      if (data.type !== "stats") return;
      this.lead = data.lead; // the furthest any deck renders ahead: the transport allows for it
      this.onStats?.(data.under, data.full);
    };
    this.channels = new Map();

    // master: level, then a limiter so a stack of loud firmwares does not clip
    this.master = ctx.createGain();
    this.limiter = ctx.createDynamicsCompressor();
    Object.entries({ threshold: -4, knee: 4, ratio: 20, attack: 0.002, release: 0.12 }).forEach(([k, v]) => { this.limiter[k].value = v; });
    this.masterMeter = this.meter();
    // the mixer's output; closed when the FM-1s are "unplugged"
    this.mixOut = ctx.createGain();
    this.master.connect(this.limiter).connect(this.mixOut).connect(ctx.destination);
    this.mixOut.connect(this.masterMeter);
    // 3D sound: each channel's panner adds in here (the lift makes up for distance)
    this.spatialBus = ctx.createGain();
    this.spatialBus.gain.value = 1.8;
    this.spatialBus.connect(this.master);
    this.places = new Map();   // deck index -> [x, y, z] in the room

    this.buildReverb();
    this.buildDelay();
    this.apply();
    params.subscribe((key) => this.apply(key));
  }

  /** The timeline frame leaving the speakers at wall-clock time 0, smoothed. */
  clockOffset() {
    const stamp = this.ctx.getOutputTimestamp?.();
    const offset = stamp?.performanceTime > 0
      ? stamp.contextTime * SR - (stamp.performanceTime * SR) / 1000
      : (this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0)) * SR - (performance.now() * SR) / 1000;
    if (this.offset === undefined || Math.abs(offset - this.offset) > SR / 20) this.offset = offset;
    else this.offset += (offset - this.offset) * 0.02;
    return this.offset;
  }

  /** The frame heard at `ms` on performance.now()'s clock (MIDI timestamps), and back. */
  frameAt(ms) { return this.clockOffset() + (ms * SR) / 1000; }
  timeOf(frame) { return ((frame - this.clockOffset()) * 1000) / SR; }

  /** Frame now on the shared timeline (the worklet's clock). */
  now() { return Math.round(this.ctx.currentTime * SR); }

  setLead(lead) { this.baseLead = lead; this.hub.port.postMessage({ type: "lead", lead }); }

  /** Which decks are being played: those run close to the present. */
  setActive(slots) { this.hub.port.postMessage({ type: "active", slots }); }

  meter() {
    const a = this.ctx.createAnalyser();
    a.fftSize = 1024;
    a.data = new Float32Array(a.fftSize);
    return a;
  }

  /** Peak of the last ~23 ms, 0..1+. */
  level(analyser) {
    analyser.getFloatTimeDomainData(analyser.data);
    let peak = 0;
    for (const v of analyser.data) { const a = Math.abs(v); if (a > peak) peak = a; }
    return peak;
  }

  buildReverb() {
    const { ctx } = this;
    const rev = (this.rev = { in: ctx.createGain(), pre: ctx.createDelay(0.2), tone: ctx.createBiquadFilter(), out: ctx.createGain(), conv: null, size: 0 });
    rev.tone.type = "lowpass";
    rev.tone.Q.value = 0.2;
    rev.in.connect(rev.pre);
    rev.tone.connect(rev.out).connect(this.master);
  }

  /** Swap in a new room of `size` seconds, fading across so a turned knob does not click. */
  setReverbSize(size) {
    const { ctx, rev } = this;
    const n = Math.round(size * ctx.sampleRate);
    const ir = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      let low = 0;
      for (let i = 0; i < n; i++) {
        const t = i / n;
        // the tail darkens as it decays (-60 dB at the end)
        const k = 0.95 - 0.75 * t;
        low += k * (Math.random() * 2 - 1 - low);
        d[i] = low * Math.exp(-6.9 * t) * Math.min(1, i / 220);
      }
    }
    const conv = ctx.createConvolver();
    conv.buffer = ir;
    const gain = ctx.createGain();
    const t = ctx.currentTime;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(1, t + 0.15);
    rev.pre.connect(conv).connect(gain).connect(rev.tone);
    const old = rev.conv;
    rev.conv = { conv, gain };
    if (old) {
      old.gain.gain.setValueAtTime(1, t);
      old.gain.gain.linearRampToValueAtTime(0, t + 0.15);
      setTimeout(() => { rev.pre.disconnect(old.conv); old.gain.disconnect(); }, 250);
    }
    rev.size = size;
  }

  buildDelay() {
    const { ctx } = this;
    const d = (this.dly = { in: ctx.createGain(), out: ctx.createGain() });
    const line = () => {
      const delay = ctx.createDelay(4);
      const tone = ctx.createBiquadFilter();
      tone.type = "lowpass";
      tone.Q.value = 0.2;
      const feedback = ctx.createGain();
      delay.connect(tone).connect(feedback);
      return { delay, tone, feedback };
    };
    // straight: one stereo line feeding itself
    d.straight = line();
    d.straightIn = ctx.createGain();
    d.in.connect(d.straightIn).connect(d.straight.delay);
    d.straight.feedback.connect(d.straight.delay);
    d.straight.tone.connect(d.out);
    // ping-pong: a mono feed into the left line, which feeds the right, which feeds the left
    d.a = line();
    d.b = line();
    const mono = ctx.createGain();
    mono.channelCount = 1;
    mono.channelCountMode = "explicit";
    d.pingIn = ctx.createGain();
    d.in.connect(d.pingIn).connect(mono).connect(d.a.delay);
    d.a.feedback.connect(d.b.delay);
    d.b.feedback.connect(d.a.delay);
    const merge = ctx.createChannelMerger(2);
    d.a.tone.connect(merge, 0, 0);
    d.b.tone.connect(merge, 0, 1);
    merge.connect(d.out);
    d.out.connect(this.master);
    d.lines = [d.straight, d.a, d.b];
  }

  setTempo(bpm) {
    this.bpm = bpm;
    this.apply("dly.div");
  }

  addChannel(i) {
    if (this.channels.has(i)) return this.channels.get(i);
    const { ctx } = this;
    const filter = (type, freq) => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      return f;
    };
    const c = {
      plug: ctx.createGain(),    // the cable
      direct: ctx.createGain(),  // to the master in plain stereo..
      into3d: ctx.createGain(),  // ..or by way of a place in the room
      panner: this.panner(14, 1.2),
      trim: ctx.createGain(),
      low: filter("lowshelf", 180),
      mid: filter("peaking", 900),
      high: filter("highshelf", 4500),
      pan: ctx.createStereoPanner(),
      fader: ctx.createGain(),
      rev: ctx.createGain(),
      dly: ctx.createGain(),
      meter: this.meter(),
    };
    c.mid.Q.value = 0.8;
    this.hub.connect(c.plug, i);
    c.plug.connect(c.trim).connect(c.low).connect(c.mid).connect(c.high).connect(c.pan).connect(c.fader);
    c.fader.connect(c.direct).connect(this.master);
    c.into3d.gain.value = 0;
    c.into3d.connect(c.panner).connect(this.spatialBus);
    c.fader.connect(c.meter);
    c.fader.connect(c.rev).connect(this.rev.in);
    c.fader.connect(c.dly).connect(this.dly.in);
    this.channels.set(i, c);
    for (const name of ["trim", "low", "mid", "midFreq", "high", "pan", "fader", "rev", "dly"]) this.apply(`ch.${i}.${name}`);
    this.applySpatial(c);
    this.applyPlug(i, c);
    return c;
  }

  // ------------------------------------------------------------------ the room: 3D sound, tiny speakers

  panner(reference, rolloff) {
    const p = this.ctx.createPanner();
    p.panningModel = "HRTF";
    p.distanceModel = "exponential";
    p.refDistance = reference;
    p.rolloffFactor = rolloff;
    return p;
  }

  applySpatial(c) {
    const on = !!params.get("room.spatial");
    clearTimeout(c.unhook);
    if (on && !c.hooked) { c.fader.connect(c.into3d); c.hooked = true; }
    this.ramp(c.into3d.gain, on ? 1 : 0, 0.05);
    this.ramp(c.direct.gain, on ? 0 : 1, 0.05);
    // switched off, the panner is given nothing to work on
    if (!on && c.hooked) c.unhook = setTimeout(() => { c.fader.disconnect(c.into3d); c.hooked = false; }, 500);
  }

  /** The FM-1's own little speaker: mono, thin, honky and easily overdriven. */
  tinySpeaker(i) {
    const { ctx } = this;
    const filter = (type, frequency, Q, gain = 0) => {
      const f = ctx.createBiquadFilter();
      Object.assign(f, { type });
      f.frequency.value = frequency;
      f.Q.value = Q;
      f.gain.value = gain;
      return f;
    };
    const mono = ctx.createGain();
    mono.channelCount = 1;
    mono.channelCountMode = "explicit";
    const drive = ctx.createWaveShaper();
    drive.curve = Float32Array.from({ length: 1025 }, (_, n) => Math.tanh(((n - 512) / 512) * 2.6) * 0.42);
    const out = ctx.createGain();
    const panner = this.panner(11, 1.5);
    const chain = [mono, filter("highpass", 480, 0.8), filter("highpass", 380, 0.7), filter("peaking", 1500, 1.6, 9),
      filter("peaking", 3400, 2.5, 6), filter("lowpass", 6200, 0.9), drive, out, panner];
    chain.reduce((a, b) => a.connect(b));
    const meter = this.meter();
    out.connect(meter);
    panner.connect(ctx.destination);
    const place = this.places.get(i);
    if (place) this.move(panner, place, true);
    return { in: mono, out, panner, meter };
  }

  applyPlug(i, c) {
    const out = !!params.get("room.unplugged");
    this.ramp(c.plug.gain, out ? 0 : 1, 0.01);
    clearTimeout(c.silence);
    if (out) {
      if (!c.tiny) { c.tiny = this.tinySpeaker(i); this.hub.connect(c.tiny.in, i); }
      c.tiny.out.gain.setTargetAtTime(1, this.ctx.currentTime, 0.03);
    } else if (c.tiny) {
      c.tiny.out.gain.setTargetAtTime(0, this.ctx.currentTime, 0.02);
      c.silence = setTimeout(() => this.dropTiny(i, c), 300);
    }
  }

  dropTiny(i, c) {
    if (!c.tiny) return;
    this.hub.disconnect(c.tiny.in, i);
    c.tiny.panner.disconnect();
    c.tiny = null;
  }

  /** The thump of a plug coming out (or going in). */
  thunk() {
    const { ctx } = this;
    const n = Math.round(ctx.sampleRate * 0.16);
    const buffer = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = buffer.getChannelData(0);
    for (let i = 0; i < n; i++) {
      const t = i / ctx.sampleRate;
      d[i] = 0.35 * Math.sin(2 * Math.PI * 70 * t) * Math.exp(-t * 28) + (Math.random() * 2 - 1) * 0.28 * Math.exp(-t * 130);
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start();
  }

  move(node, [x, y, z], now = false) {
    if (node.positionX) {
      const t = this.ctx.currentTime;
      for (const [param, v] of [[node.positionX, x], [node.positionY, y], [node.positionZ, z]]) {
        if (now) param.setValueAtTime(v, t); else param.setTargetAtTime(v, t, 0.04);
      }
    } else node.setPosition(x, y, z); // older Safari
  }

  /** Where each FM-1 sits and where you are: { sources: [[index, [x,y,z]]], at, forward, up } */
  setScene({ sources, at, forward, up }) {
    for (const [i, place] of sources) {
      this.places.set(i, place);
      const c = this.channels.get(i);
      if (!c) continue;
      this.move(c.panner, place);
      if (c.tiny) this.move(c.tiny.panner, place);
    }
    const l = this.ctx.listener;
    if (l.positionX) {
      this.move(l, at);
      const t = this.ctx.currentTime;
      [[l.forwardX, forward[0]], [l.forwardY, forward[1]], [l.forwardZ, forward[2]], [l.upX, up[0]], [l.upY, up[1]], [l.upZ, up[2]]]
        .forEach(([param, v]) => param.setTargetAtTime(v, t, 0.04));
    } else {
      l.setPosition(...at);
      l.setOrientation(...forward, ...up);
    }
  }

  removeChannel(i) {
    const c = this.channels.get(i);
    if (!c) return;
    this.hub.disconnect(c.plug, i);
    this.dropTiny(i, c);
    clearTimeout(c.unhook);
    clearTimeout(c.silence);
    c.panner.disconnect();
    c.direct.disconnect();
    c.fader.disconnect();
    c.rev.disconnect();
    c.dly.disconnect();
    this.channels.delete(i);
    this.apply(`ch.${i}.solo`);
  }

  ramp(param, v, time = 0.015) { param.setTargetAtTime(v, this.ctx.currentTime, time); }

  applyLevels() {
    const soloed = [...this.channels.keys()].some((i) => params.get(`ch.${i}.solo`));
    for (const [i, c] of this.channels) {
      const on = !params.get(`ch.${i}.mute`) && (!soloed || params.get(`ch.${i}.solo`));
      this.ramp(c.fader.gain, on ? faderGain(params.get(`ch.${i}.fader`)) : 0);
    }
  }

  apply(key) {
    if (!key) {
      for (const k of ["rev.size", "rev.tone", "rev.predelay", "rev.return", "dly.div", "dly.feedback", "dly.tone", "dly.pingpong", "dly.return", "master.level", "room.spatial", "room.unplugged"]) this.apply(k);
      return;
    }
    const m = key.match(/^ch\.(\d+)\.(\w+)$/);
    if (m) {
      const c = this.channels.get(Number(m[1]));
      const name = m[2];
      if (name === "fader" || name === "mute" || name === "solo") return this.applyLevels();
      if (!c) return;
      const v = params.get(key);
      if (name === "trim") this.ramp(c.trim.gain, dbGain(v));
      else if (name === "low" || name === "mid" || name === "high") this.ramp(c[name].gain, v);
      else if (name === "midFreq") this.ramp(c.mid.frequency, v);
      else if (name === "pan") this.ramp(c.pan.pan, v);
      else this.ramp(c[name].gain, v);
      return;
    }
    const v = params.get(key);
    const { rev, dly } = this;
    if (key === "rev.size") {
      clearTimeout(this.sizeTimer);
      if (!rev.conv) this.setReverbSize(v);
      else this.sizeTimer = setTimeout(() => this.setReverbSize(params.get(key)), 180);
    } else if (key === "rev.tone") this.ramp(rev.tone.frequency, v);
    else if (key === "rev.predelay") this.ramp(rev.pre.delayTime, v, 0.05);
    else if (key === "rev.return") this.ramp(rev.out.gain, faderGain(v) * 0.9);
    else if (key === "dly.div") {
      const seconds = (60 / this.bpm) * DELAY_DIVS[params.get("dly.div")][1];
      for (const l of dly.lines) this.ramp(l.delay.delayTime, Math.min(3.9, seconds), 0.08);
    } else if (key === "dly.feedback") for (const l of dly.lines) this.ramp(l.feedback.gain, v);
    else if (key === "dly.tone") for (const l of dly.lines) this.ramp(l.tone.frequency, v);
    else if (key === "dly.pingpong") { this.ramp(dly.pingIn.gain, v ? 1 : 0); this.ramp(dly.straightIn.gain, v ? 0 : 1); }
    else if (key === "dly.return") this.ramp(dly.out.gain, faderGain(v));
    else if (key === "master.level") this.ramp(this.master.gain, faderGain(v));
    else if (key === "room.spatial") for (const c of this.channels.values()) this.applySpatial(c);
    else if (key === "room.unplugged") {
      this.ramp(this.mixOut.gain, v ? 0 : 1, 0.01);
      for (const [i, c] of this.channels) this.applyPlug(i, c);
    }
  }
}
