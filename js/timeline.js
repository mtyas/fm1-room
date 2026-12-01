// The shared timeline: sample positions on the audio clock, 24 clock ticks per beat.
// Used by the page (which owns the transport) and by every deck's worker (which turns it
// into MIDI clock), so that all decks compute exactly the same tick positions.

export const SR = 44100;
export const BLOCK = 128;
export const PPQ = 24;
export const TICKS_PER_BAR = PPQ * 4;

export const framesPerTick = (bpm) => (SR * 60) / bpm / PPQ;
export const alignBlock = (frame) => Math.ceil(frame / BLOCK) * BLOCK;

/** A transport state: tick `epochTick` falls on frame `epoch`, at `bpm` from there. */
export const tickFrame = (t, tick) => t.epoch + (tick - t.epochTick) * framesPerTick(t.bpm);
export const tickAt = (t, frame) => t.epochTick + (frame - t.epoch) / framesPerTick(t.bpm);

/** The first bar line at or after `frame`: { tick, frame }. */
export function nextBar(t, frame) {
  const tick = Math.ceil(tickAt(t, frame) / TICKS_PER_BAR - 1e-9) * TICKS_PER_BAR + 0; // (never -0)
  return { tick, frame: tickFrame(t, tick) };
}
