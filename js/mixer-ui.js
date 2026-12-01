// The flat mixer: the same parameters as the 3D desk, laid out for fingers.
import { params, definition, toUnit, fromUnit, DECK_COLOURS } from "./params.js";

const el = (tag, className, ...kids) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  e.append(...kids);
  return e;
};

/** Drag, wheel, arrow keys and double-click-to-reset for one control. */
function wire(node, key, travel, learn, ui) {
  const d = definition(key);
  const nudge = (steps) => {
    if (d.step) params.set(key, params.get(key) + Math.sign(steps) * d.step);
    else params.set(key, fromUnit(key, toUnit(key, params.get(key)) + steps * 0.025));
  };
  node.tabIndex = 0;
  node.setAttribute("role", "slider");
  node.setAttribute("aria-label", `${key.replace(/^ch\.(\d+)\./, (_, i) => `channel ${Number(i) + 1} `).replace(".", " ")}`);
  node.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if (learn(key) || !ui.touch(key)) return;
    ui.holding.add(key);
    node.setPointerCapture(e.pointerId);
    let x = e.clientX, y = e.clientY, u = toUnit(key, params.get(key));
    const move = (m) => {
      u = Math.min(1, Math.max(0, u + (travel ? -(m.clientY - y) / travel() : (m.clientX - x - (m.clientY - y)) / 170)));
      x = m.clientX;
      y = m.clientY;
      params.set(key, fromUnit(key, u));
    };
    const end = () => {
      ui.holding.delete(key);
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerup", end);
      node.removeEventListener("pointercancel", end);
    };
    node.addEventListener("pointermove", move);
    node.addEventListener("pointerup", end);
    node.addEventListener("pointercancel", end);
  });
  node.addEventListener("dblclick", () => params.reset(key));
  node.addEventListener("wheel", (e) => { e.preventDefault(); nudge(e.deltaY < 0 ? 1 : -1); }, { passive: false });
  node.addEventListener("keydown", (e) => {
    const steps = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (steps) { e.preventDefault(); e.stopPropagation(); nudge(steps); }
  });
}

export class MixerUI {
  /** `learn(key)`: true when a touch picked this control for MIDI learn.
   *  `touch(key)`: false when someone else in a jam holds it. */
  constructor(root, learn = () => false, touch = () => true) {
    this.touch = touch;
    this.holding = new Set();
    this.root = root;
    this.learn = learn;
    this.controls = new Map();
    this.meters = new Map();
    params.subscribe((key, v) => this.controls.get(key)?.(v));
  }

  knob(key, colour) {
    const d = definition(key);
    const dial = el("div", "dial");
    const value = el("output");
    const node = el("div", "knob", el("label", "", d.label), dial, value);
    dial.dataset.param = key;
    if (colour) node.style.setProperty("--c", colour);
    wire(dial, key, null, this.learn, this);
    const update = (v) => {
      dial.style.setProperty("--a", `${-135 + 270 * toUnit(key, v)}deg`);
      dial.setAttribute("aria-valuetext", d.fmt(v));
      value.textContent = d.fmt(v);
    };
    this.controls.set(key, update);
    update(params.get(key));
    return node;
  }

  toggle(key, text, colour) {
    const b = el("button", "toggle", text);
    b.type = "button";
    b.style.setProperty("--c", colour);
    b.dataset.param = key;
    b.addEventListener("click", () => { if (!this.learn(key)) params.set(key, params.get(key) ? 0 : 1); });
    const update = (v) => b.setAttribute("aria-pressed", String(!!v));
    this.controls.set(key, update);
    update(params.get(key));
    return b;
  }

  fader(key, meterId, colour) {
    const cap = el("div", "cap");
    const track = el("div", "track", cap);
    const bar = el("div", "bar");
    const value = el("output");
    wire(track, key, () => track.clientHeight - 20, this.learn, this);
    track.dataset.param = key;
    track.style.setProperty("--c", colour);
    const update = (v) => {
      track.style.setProperty("--u", String(toUnit(key, v)));
      value.textContent = definition(key).fmt(v);
    };
    this.controls.set(key, update);
    update(params.get(key));
    this.meters.set(meterId, bar);
    return el("div", "fader", el("div", "fader-row", track, el("div", "vu", bar)), value);
  }

  build(strips) {
    this.controls.clear();
    this.meters.clear();
    const channels = strips.map(({ index, name }) => {
      const p = `ch.${index}.`;
      const strip = el("section", "strip",
        el("h3", "", el("b", "", String(index + 1)), el("span", "", name || "empty")),
        this.knob(`${p}trim`),
        el("div", "group", this.knob(`${p}high`), this.knob(`${p}mid`), this.knob(`${p}midFreq`), this.knob(`${p}low`)),
        el("div", "group sends", this.knob(`${p}rev`, "#7fb0ff"), this.knob(`${p}dly`, "#5fd6c0")),
        this.knob(`${p}pan`, "#e8e4da"),
        el("div", "pair", this.toggle(`${p}mute`, "M", "#e5484d"), this.toggle(`${p}solo`, "S", "#ffd60a")),
        this.fader(`${p}fader`, index, DECK_COLOURS[index]));
      strip.style.setProperty("--deck", DECK_COLOURS[index]);
      return strip;
    });
    const reverb = el("section", "strip fx", el("h3", "", el("span", "", "Reverb")),
      ...["rev.size", "rev.tone", "rev.predelay", "rev.return"].map((k) => this.knob(k, "#7fb0ff")));
    const delay = el("section", "strip fx", el("h3", "", el("span", "", "Delay")),
      ...["dly.div", "dly.feedback", "dly.tone", "dly.return"].map((k) => this.knob(k, "#5fd6c0")),
      this.toggle("dly.pingpong", "Ping-pong", "#5fd6c0"));
    const master = el("section", "strip master", el("h3", "", el("span", "", "Master")),
      this.toggle("room.spatial", "3D", "#5cc8ff"), this.toggle("room.unplugged", "Unplug", "#f2a33a"),
      this.fader("master.level", "master", "#e5484d"));
    this.root.replaceChildren(...channels, reverb, delay, master);
  }

  setMeter(id, level, peak) {
    const bar = this.meters.get(id);
    if (!bar) return;
    bar.style.transform = `scaleY(${level.toFixed(3)})`;
    bar.dataset.hot = peak > 0.9 ? "2" : level > 0.75 ? "1" : "0";
  }
}
