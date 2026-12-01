// The hub: the one place all decks meet the audio clock. Each deck's worker sends it
// blocks stamped with their timeline frame; this plays every deck's block for the same
// frame at the same moment (one stereo output per deck, mixed by Web Audio nodes), and
// asks each worker to stay ahead by that deck's `lead`. Late audio is dropped, never
// shifted, so a deck that stumbles stays in time with the others.
//
// How far ahead is the cushion against a stall (a busy processor, a pause in the browser),
// and also how long a touch takes to be heard. So a deck nobody is touching gets a deep
// cushion, which costs nothing, and only the ones being played run close to the present.
// A deck that does run out is given more room at once, taken back slowly when all is calm.

const CAP = 32768;          // frames of ring per deck (a power of two)
const MASK = CAP - 1;
const MAX_LEAD = 17664;     // 0.4 s
const RESTING = 9216;       // an untouched deck: about 0.2 s
const MORE = 1536;          // added when a deck runs out
const LESS = 512;           // given back after each calm stretch
const CALM = 15 * 345;      // quanta of 128 frames: about 15 seconds

class Hub extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.lead = options.processorOptions.lead; // the least a played deck stays ahead
    this.active = new Set();                   // the decks being played
    this.slots = new Array(options.numberOfOutputs).fill(null);
    this.quantum = 0;
    this.port.onmessage = ({ data: m }) => {
      if (m.type === "attach") this.attach(m.slot, m.port);
      else if (m.type === "detach") { this.slots[m.slot]?.port.close(); this.slots[m.slot] = null; }
      else if (m.type === "lead") this.lead = m.lead;
      else if (m.type === "active") this.active = new Set(m.slots);
    };
  }

  leadFor(index, slot) {
    return Math.min(MAX_LEAD, (this.active.has(index) ? this.lead : Math.max(this.lead, RESTING)) + slot.extra);
  }

  attach(index, port) {
    this.slots[index]?.port.close();
    // a firmware that has just started is still being compiled: begin with extra room
    const slot = {
      port, l: new Float32Array(CAP), r: new Float32Array(CAP), begin: 0, end: 0, live: false,
      waiting: 0, under: 0, extra: 2 * MORE, calm: 0, grew: 0,
    };
    this.slots[index] = slot;
    port.onmessage = ({ data }) => {
      slot.waiting = 0;
      if (!data.ack) this.write(slot, data);
    };
  }

  write(slot, { f, l, r }) {
    const now = currentFrame;
    const from = Math.max(0, now - f);                     // already too late
    const to = Math.min(l.length, now + CAP - 128 - f);    // too far ahead to hold
    if (to <= from) return;
    if (f + from !== slot.end) slot.begin = f + from;
    for (let i = from; i < to; i++) {
      const at = (f + i) & MASK;
      slot.l[at] = l[i];
      slot.r[at] = r[i];
    }
    slot.end = f + to;
    slot.live = true;
  }

  process(_inputs, outputs) {
    const now = currentFrame;
    for (let s = 0; s < this.slots.length; s++) {
      const slot = this.slots[s];
      if (!slot) continue;
      const out = outputs[s];
      const n = out[0].length;
      if (slot.end >= now + n && slot.begin <= now) {
        const at = now & MASK;                              // quanta never wrap: CAP % n == 0
        out[0].set(slot.l.subarray(at, at + n));
        out[1]?.set(slot.r.subarray(at, at + n));
        if (++slot.calm >= CALM) {
          slot.calm = 0;
          slot.extra = Math.max(0, slot.extra - LESS);
        }
      } else if (slot.live) {
        if (slot.end < now - sampleRate / 4) slot.live = false;   // switched off, not struggling
        else {
          slot.under++;
          slot.calm = 0;
          if (now - slot.grew > sampleRate / 4) {
            slot.grew = now;
            slot.extra = Math.min(MAX_LEAD, slot.extra + MORE);
          }
        }
      }
      // one request at a time, once there is room for a few blocks; ask again if an answer goes missing
      const lead = this.leadFor(s, slot);
      const hungry = !slot.live || slot.end < now + lead - n;
      if (slot.waiting ? ++slot.waiting > 200 : hungry) {
        slot.waiting = 1;
        slot.port.postMessage({ p: now + n, lead });
      }
    }
    if (++this.quantum % 172 === 0) {                       // about twice a second
      let lead = this.lead;
      const under = [], full = [];
      this.slots.forEach((slot, s) => {
        under.push(slot ? slot.under : 0);
        full.push(!!slot && this.leadFor(s, slot) >= MAX_LEAD);
        if (!slot) return;
        slot.under = 0;
        // how far ahead decks may already have rendered: what the transport must allow for
        lead = Math.max(lead, this.leadFor(s, slot), slot.end - currentFrame);
      });
      this.port.postMessage({ type: "stats", under, full, lead });
    }
    return true;
  }
}

registerProcessor("fm1-hub", Hub);
