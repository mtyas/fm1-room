// Who has hold of what. The first player to touch a knob keeps it until three seconds after
// their last touch, so two people cannot fight over one control.

export const HOLD_MS = 3000;

export class Locks {
  constructor(now = () => performance.now()) {
    this.now = now;
    this.held = new Map(); // control -> { player, until }
  }

  /** Who holds `control`, or null. */
  owner(control) {
    const lock = this.held.get(control);
    if (!lock) return null;
    if (lock.until <= this.now()) { this.held.delete(control); return null; }
    return lock.player;
  }

  /** `player` touches `control`: true if it is theirs (now, or already). */
  claim(control, player) {
    const owner = this.owner(control);
    if (owner !== null && owner !== player) return false;
    this.held.set(control, { player, until: this.now() + HOLD_MS });
    return true;
  }

  /** A player who has left holds nothing. */
  drop(player) {
    for (const [control, lock] of this.held) if (lock.player === player) this.held.delete(control);
  }

  /** For sending: [control, player, ms left] */
  list() {
    const now = this.now();
    return [...this.held].filter(([, l]) => l.until > now).map(([c, l]) => [c, l.player, Math.round(l.until - now)]);
  }

  /** Take on a received list in place of what was known. */
  replace(list) {
    const now = this.now();
    this.held = new Map(list.map(([control, player, left]) => [control, { player, until: now + left }]));
  }
}
