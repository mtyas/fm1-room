// Tap tempo: the tempo from the last few taps. One counter for every way of tapping.

const PAUSE_MS = 4500; // longer than a beat at about 13 BPM: a new count

export class TapTempo {
  constructor() { this.times = []; }

  get count() { return this.times.length; }

  /** Count a tap at `now` (ms). Returns the tempo, or null until there are two. */
  tap(now) {
    const { times } = this;
    if (times.length) {
      const gap = now - times.at(-1);
      if (gap < 40) return this.bpm(); // a switch bouncing
      const usual = times.length > 1 ? (times.at(-1) - times[0]) / (times.length - 1) : null;
      // a long wait, or a very different speed, starts again from this pair
      if (gap > PAUSE_MS) times.length = 0;
      else if (usual && (gap > usual * 1.8 || gap < usual * 0.55)) times.splice(0, times.length - 1);
    }
    times.push(now);
    if (times.length > 6) times.shift();
    return this.bpm();
  }

  bpm() {
    const { times } = this;
    if (times.length < 2) return null;
    return Math.round((600000 * (times.length - 1)) / (times.at(-1) - times[0])) / 10;
  }
}
