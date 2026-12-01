// The clock dialog: the virtual clock's tempo, where the tempo comes from, and where it goes.
import { MIN_BPM, MAX_BPM } from "./transport.js";
import { portKey } from "./midi.js";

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

// the slider is logarithmic: as much travel from 1 to 30 BPM as from 30 to 999
const fromSlider = (u) => { const v = MIN_BPM * (MAX_BPM / MIN_BPM) ** u; return v < 30 ? Math.round(v * 10) / 10 : Math.round(v); };
const toSlider = (bpm) => Math.log(bpm / MIN_BPM) / Math.log(MAX_BPM / MIN_BPM);
export const showBpm = (bpm) => String(Math.round(bpm * 10) / 10);

export class ClockDialog {
  constructor(dialog, { transport, sync, router, decks }) {
    Object.assign(this, { dialog, transport, sync, router, decks });
    const q = (s) => dialog.querySelector(s);
    this.big = q(".big-bpm");
    this.slider = q(".tempo-slider");
    this.nudges = q(".tempo-buttons");
    this.quantize = q(".quantize");
    this.source = q(".source");
    this.status = q(".clock-status");
    this.offset = q(".offset");
    this.offsetValue = q(".offset-value");
    this.outputs = q(".clock-outputs");
    this.enable = q(".enable-midi");

    const by = (f) => () => transport.setBpm(f(transport.bpm));
    this.nudges.append(
      button("÷2", by((v) => v / 2)), button("−10", by((v) => v - 10)), button("−1", by((v) => v - 1)), button("−0.1", by((v) => v - 0.1)),
      button("+0.1", by((v) => v + 0.1)), button("+1", by((v) => v + 1)), button("+10", by((v) => v + 10)), button("×2", by((v) => v * 2)));
    for (const v of [1, 10, 40, 90, 120, 174, 300, 600, 999]) q(".presets").append(button(String(v), () => transport.setBpm(v)));
    this.slider.addEventListener("input", () => transport.setBpm(fromSlider(Number(this.slider.value))));
    this.quantize.addEventListener("change", () => sync.set({ quantize: this.quantize.value }));
    this.source.addEventListener("change", () => {
      sync.set({ source: this.source.value });
      if (this.source.value !== "internal") this.askForMidi();
    });
    this.offset.addEventListener("input", () => sync.set({ offsetMs: Number(this.offset.value) }));
    this.enable.addEventListener("click", () => this.askForMidi());
    for (const b of dialog.querySelectorAll("[data-all]")) {
      b.addEventListener("click", () => { for (const d of decks()) d.setSync(b.dataset.all); });
    }
    sync.subscribe(() => this.render(true));
    router.subscribe(() => this.render(true));
  }

  async askForMidi() {
    try { await this.router.enable(); } catch (error) { this.status.textContent = `Hardware MIDI is not available here: ${error.message}`; return; }
    this.render(true);
  }

  open() {
    this.dialog.showModal();
    this.render(true);
  }

  /** `ports`: redraw the port lists too (not wanted several times a second). */
  render(ports = false) {
    if (!this.dialog.open) return;
    const { transport, sync, router } = this;
    const external = transport.external;
    this.big.textContent = `${showBpm(transport.bpm)} BPM${external ? " · external" : ""}`;
    if (document.activeElement !== this.slider) this.slider.value = toSlider(transport.bpm);
    this.slider.disabled = external;
    for (const b of this.dialog.querySelectorAll(".tempo-buttons button, .presets button")) b.disabled = external;
    this.status.textContent = sync.state.source === "internal" ? "The room runs on its own clock."
      : sync.locked ? `Following ${sync.port}: ${showBpm(sync.follower.bpm)} BPM.`
        : "Waiting for clock; the room's own tempo is used until it arrives.";
    this.offsetValue.textContent = `${sync.state.offsetMs} ms`;
    if (!ports) return;
    this.quantize.value = sync.state.quantize;
    this.offset.value = sync.state.offsetMs;
    const inputs = router.inputs().map(portKey);
    const options = [["internal", "Internal (the room's virtual clock)"], ["auto", "Auto: external when one is sending"], ...inputs.map((n) => [n, `External: ${n}`])];
    if (!options.some(([v]) => v === sync.state.source)) options.push([sync.state.source, `External: ${sync.state.source} (not connected)`]);
    this.source.replaceChildren(...options.map(([v, t]) => new Option(t, v)));
    this.source.value = sync.state.source;
    this.enable.hidden = !!router.access || !navigator.requestMIDIAccess;
    const outputs = router.outputs().map(portKey);
    this.outputs.replaceChildren(...(outputs.length ? outputs.map((name) => {
      const box = el("input");
      box.type = "checkbox";
      box.checked = sync.state.outputs.includes(name);
      box.addEventListener("change", () => {
        const set = new Set(sync.state.outputs);
        if (box.checked) set.add(name); else set.delete(name);
        sync.set({ outputs: [...set] });
      });
      return el("label", "", box, ` ${name}`);
    }) : [el("p", "small", router.access ? "No hardware MIDI outputs found." : navigator.requestMIDIAccess ? "Enable hardware MIDI to choose outputs." : "This browser has no Web MIDI.")]));
  }
}
