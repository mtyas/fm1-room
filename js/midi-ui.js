// The screens for MIDI: the main keyboard panel and the routing / learn dialog.
import { DECK_COLOURS } from "./params.js";
import { portKey, describeTarget, describeSource } from "./midi.js";

const el = (tag, className, ...kids) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  e.append(...kids);
  return e;
};
const button = (text, onClick, className = "") => {
  const b = el("button", className, text);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
};
const select = (options, value, onChange, label) => {
  const s = el("select");
  for (const [v, t] of options) s.add(new Option(t, v));
  s.value = value;
  s.setAttribute("aria-label", label);
  s.addEventListener("change", () => onChange(s.value));
  return s;
};
const CHANNELS = Array.from({ length: 16 }, (_, i) => [i + 1, `Ch ${i + 1}`]);
const BLACK = new Set([1, 3, 6, 8, 10]);
// computer keys, from the C of the chosen octave up
export const NOTE_KEYS = ["KeyA", "KeyW", "KeyS", "KeyE", "KeyD", "KeyF", "KeyT", "KeyG", "KeyY", "KeyH", "KeyU", "KeyJ", "KeyK", "KeyO", "KeyL", "KeyP", "Semicolon", "Quote"];

export class KeyboardUI {
  constructor(root, keyboard, router, room) {
    this.root = root;
    this.keyboard = keyboard;
    this.router = router;
    this.room = room;          // { decks() -> [index], deckName(i), selected() }
    this.pointers = new Map(); // pointer id -> note
    this.switches = root.querySelector(".switches");
    this.keys = root.querySelector(".piano");
    this.bend = root.querySelector(".bend");
    this.mod = root.querySelector(".mod");
    this.keyNodes = new Map();
    this.signature = "";
    keyboard.subscribe(() => this.refresh());
    router.subscribe(() => this.refresh());
    this.listen();
    new ResizeObserver(() => this.layout()).observe(this.keys);
  }

  get open() { return !this.root.hidden; }

  listen() {
    const { keys, keyboard: k } = this;
    const noteAt = (e) => {
      const node = document.elementFromPoint(e.clientX, e.clientY)?.closest?.("[data-note]");
      if (!node || !keys.contains(node)) return null;
      const r = node.getBoundingClientRect();
      const down = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
      return { note: Number(node.dataset.note), velocity: k.state.touchVelocity ? 35 + down * 92 : k.state.velocity };
    };
    keys.addEventListener("contextmenu", (e) => e.preventDefault());
    keys.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      const at = noteAt(e);
      if (!at) return;
      keys.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, at.note);
      k.noteOn(`pointer:${e.pointerId}`, at.note, at.velocity);
    });
    keys.addEventListener("pointermove", (e) => {
      if (!this.pointers.has(e.pointerId) || k.latched) return;
      const at = noteAt(e);
      if (!at || at.note === this.pointers.get(e.pointerId)) return;
      this.pointers.set(e.pointerId, at.note);
      k.noteOn(`pointer:${e.pointerId}`, at.note, at.velocity);
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      keys.addEventListener(type, (e) => {
        if (this.pointers.delete(e.pointerId)) k.noteOff(`pointer:${e.pointerId}`);
      });
    }
    // the bend wheel springs back; the mod wheel stays where it is left
    this.bend.addEventListener("input", () => k.setBend(Number(this.bend.value) / 100));
    for (const type of ["pointerup", "pointercancel", "change", "blur"]) {
      this.bend.addEventListener(type, () => { if (Number(this.bend.value)) { this.bend.value = 0; k.setBend(0); } });
    }
    this.mod.addEventListener("input", () => k.setMod(Number(this.mod.value)));
  }

  /** Computer-keyboard shortcuts while the panel is open; true when used. */
  key(e, down) {
    const k = this.keyboard;
    const note = NOTE_KEYS.indexOf(e.code);
    if (note >= 0 && !e.shiftKey) {
      if (down && !e.repeat) k.noteOn(`computer:${e.code}`, 12 * (k.state.octave + 1) + note);
      else if (!down) k.noteOff(`computer:${e.code}`);
      return true;
    }
    if (e.code === "KeyB") { if (!e.repeat) k.setSustain((this.pedal = down)); return true; }
    if (!down) return false;
    if (e.code === "KeyZ") k.set({ octave: Math.max(0, k.state.octave - 1) });
    else if (e.code === "KeyX") k.set({ octave: Math.min(8, k.state.octave + 1) });
    else if (e.code === "KeyC") k.set({ velocity: Math.max(1, k.state.velocity - 10) });
    else if (e.code === "KeyV") k.set({ velocity: Math.min(127, k.state.velocity + 10) });
    else if (e.code === "KeyN") { if (!e.repeat) k.setLatch(!k.latched); }
    else if (e.code === "Backspace") k.panic();
    else if (e.shiftKey && /^Digit[0-9]$/.test(e.code)) {
      const n = Number(e.code.slice(5));
      if (!n) k.set({ followSelected: !k.state.followSelected });
      else { const i = this.room.decks()[n - 1]; if (i !== undefined) k.toggleDeck(i); }
    } else return false;
    return true;
  }

  releaseComputer() {
    if (this.pedal) this.keyboard.setSustain((this.pedal = false));
    for (const id of [...this.keyboard.held.keys()]) if (id.startsWith("computer:")) this.keyboard.noteOff(id);
  }

  show(on) {
    this.root.hidden = !on;
    if (on) { this.signature = ""; this.refresh(); this.layout(); }
    else {
      for (const id of [...this.keyboard.held.keys()]) if (id.startsWith("pointer:") || id.startsWith("computer:")) this.keyboard.noteOff(id);
      this.pointers.clear();
    }
  }

  /** As many keys as fit, starting at the C of the chosen octave. */
  layout() {
    if (!this.open) return;
    const whites = Math.max(8, Math.min(29, Math.floor(this.keys.clientWidth / 34)));
    const start = 12 * (this.keyboard.state.octave + 1);
    const nodes = [];
    this.keyNodes.clear();
    let white = 0;
    for (let note = start; white < whites && note < 128; note++) {
      const black = BLACK.has(note % 12);
      const node = el("div", black ? "key black" : "key white");
      node.dataset.note = note;
      const shortcut = NOTE_KEYS[note - start];
      if (note % 12 === 0) node.append(el("span", "", `C${note / 12 - 1}`));
      if (shortcut) node.title = shortcut.replace("Key", "").replace("Semicolon", ";").replace("Quote", "'");
      if (black) node.style.left = `calc(${(white / whites) * 100}% - ${30 / whites}%)`;
      else { node.style.left = `${(white / whites) * 100}%`; node.style.width = `${100 / whites}%`; white++; }
      if (black) node.style.width = `${60 / whites}%`;
      nodes.push(node);
      this.keyNodes.set(note, node);
    }
    this.keys.replaceChildren(...nodes);
    this.light();
  }

  light() {
    const on = this.keyboard.notes();
    for (const [note, node] of this.keyNodes) node.classList.toggle("on", on.has(note));
  }

  refresh() {
    if (!this.open) return;
    const k = this.keyboard, s = k.state;
    const decks = this.room.decks();
    const outputs = this.router.outputs().map(portKey);
    const inputs = this.router.inputs().map((p) => [portKey(p), this.router.routes(portKey(p)).has("keys")]);
    const signature = JSON.stringify([s, decks, outputs, inputs, !!this.router.access, this.room.selected(), k.latched, k.sustained, this.room.compact(), decks.map((i) => this.room.deckName(i))]);
    if (signature !== this.signature) {
      const octave = this.octaveShown !== s.octave;
      this.octaveShown = s.octave;
      this.signature = signature;
      this.drawSwitches(decks, outputs);
      if (octave) this.layout();
    }
    this.light();
  }

  /** A list of hardware ports behind one button, however many there are. */
  portMenu({ label, title, ports, on, flip }) {
    const chosen = ports.filter((p) => on(p)).length;
    const list = el("div", "menu-list", ...ports.map((port) => {
      const box = el("input");
      box.type = "checkbox";
      box.checked = on(port);
      box.addEventListener("change", () => flip(port, box.checked));
      return el("label", "", box, ` ${port}`);
    }));
    if (!ports.length) list.append(el("p", "small", "None found yet: plug one in."));
    const summary = el("summary", chosen ? "on" : "", `${label}${chosen ? ` (${chosen})` : ""}`);
    summary.title = title;
    const menu = el("details", "outputs", summary, list);
    menu.dataset.menu = label;
    menu.open = this.openMenu === label;
    if (menu.open) requestAnimationFrame(() => this.anchor(summary, list));
    menu.addEventListener("toggle", () => {
      if (menu.open) {
        this.anchor(summary, list);
        this.openMenu = label;
        for (const other of this.switches.querySelectorAll("details.outputs")) if (other !== menu) other.open = false;
      } else if (this.openMenu === label) this.openMenu = null;
    });
    return menu;
  }

  /** Open the list just above its button, wherever the button is. */
  anchor(summary, list) {
    const r = summary.getBoundingClientRect();
    list.style.left = `${Math.max(6, Math.min(r.left, innerWidth - 260))}px`;
    list.style.bottom = `${innerHeight - r.top + 4}px`;
  }

  /** Which hardware inputs play the main keyboard. */
  inputMenu() {
    const { router } = this;
    if (!router.access) {
      const list = [el("p", "small", navigator.requestMIDIAccess ? "The browser asks once for access to your MIDI devices." : "This browser has no Web MIDI (Chrome, Edge and Firefox do).")];
      if (navigator.requestMIDIAccess) list.push(button("Enable hardware MIDI", () => router.enable().catch((e) => this.room.toast?.(`MIDI was not allowed: ${e.message}`))));
      const menu = el("details", "outputs", el("summary", "", "⇤ MIDI in"), el("div", "menu-list", ...list));
      menu.dataset.menu = "⇤ MIDI in";
      menu.open = this.openMenu === "⇤ MIDI in";
      if (menu.open) requestAnimationFrame(() => this.anchor(menu.querySelector("summary"), menu.querySelector(".menu-list")));
      menu.addEventListener("toggle", () => {
        if (menu.open) this.anchor(menu.querySelector("summary"), menu.querySelector(".menu-list"));
        this.openMenu = menu.open ? "⇤ MIDI in" : null;
      });
      return menu;
    }
    return this.portMenu({
      label: "⇤ MIDI in", title: "Which hardware MIDI inputs play this keyboard",
      ports: router.inputs().map(portKey), on: (p) => router.routes(p).has("keys"), flip: (p, yes) => router.setRoute(p, "keys", yes),
    });
  }

  /** The one row a phone has room for: which FM-1 to play, the octave, sustain. */
  drawCompact(decks) {
    const k = this.keyboard, s = k.state;
    const selected = this.room.selected();
    const chips = decks.map((i) => {
      const b = button(String(i + 1), () => {
        k.set({ followSelected: true, decks: [] });
        this.room.choose(i);
      }, "target");
      b.setAttribute("aria-pressed", String(i === selected));
      b.setAttribute("aria-label", `Play FM-1 ${i + 1}, ${this.room.deckName(i) || "empty"}`);
      b.style.setProperty("--c", DECK_COLOURS[i]);
      return b;
    });
    const sustain = button("Sus", () => k.setSustain(!k.sustained));
    sustain.setAttribute("aria-pressed", String(!!k.sustained));
    const octave = el("div", "group-row",
      button("−", () => k.set({ octave: Math.max(0, s.octave - 1) })),
      el("b", "", `C${s.octave}`),
      button("+", () => k.set({ octave: Math.min(8, s.octave + 1) })));
    const more = button("⚙", () => this.expand(true));
    more.setAttribute("aria-label", "More keyboard switches");
    this.switches.replaceChildren(el("div", "group-row", ...chips), octave, sustain, more);
  }

  expand(on) {
    this.more = on;
    this.signature = "";
    this.refresh();
    this.room.resized();
  }

  drawSwitches(decks, outputs) {
    if (this.room.compact() && !this.more) return this.drawCompact(decks);
    const k = this.keyboard, s = k.state;
    const toggle = (text, on, click, title, colour) => {
      const b = button(text, click);
      b.setAttribute("aria-pressed", String(!!on));
      if (title) b.title = title;
      if (colour) b.style.setProperty("--c", colour);
      return b;
    };
    const group = (label, ...kids) => el("div", "group-row", el("span", "small", label), ...kids);
    const to = group("To",
      toggle("Selected", s.followSelected, () => k.set({ followSelected: !s.followSelected }), "Follow whichever FM-1 is selected (Shift+0)"),
      ...decks.map((i, n) => {
        const b = toggle(String(i + 1), s.decks.includes(i), () => k.toggleDeck(i), `${this.room.deckName(i) || "empty"} (Shift+${n + 1})`, DECK_COLOURS[i]);
        b.classList.add("target");
        if (s.followSelected && i === this.room.selected()) { b.classList.add("follows"); b.style.setProperty("--c", DECK_COLOURS[i]); }
        return b;
      }),
      this.inputMenu(),
      ...(outputs.length ? [this.portMenu({
        label: "⇥ Hardware out", title: "Send the keyboard to hardware MIDI outputs",
        ports: outputs, on: (o) => k.state.outputs.includes(o), flip: (o) => k.toggleOutput(o),
      })] : []));
    const channel = select([[0, "Ch auto"], ...CHANNELS], s.channel, (v) => k.set({ channel: Number(v) }), "MIDI channel");
    channel.title = "Auto uses each FM-1's channel from the MIDI panel";
    const octave = group("Octave",
      button("−", () => k.set({ octave: Math.max(0, s.octave - 1) })),
      el("b", "", String(s.octave)),
      button("+", () => k.set({ octave: Math.min(8, s.octave + 1) })));
    const velocity = el("input");
    Object.assign(velocity, { type: "range", min: 1, max: 127, value: s.velocity });
    velocity.setAttribute("aria-label", "Velocity");
    const amount = el("b", "", String(s.velocity));
    velocity.addEventListener("input", () => { amount.textContent = velocity.value; s.velocity = Number(velocity.value); });
    velocity.addEventListener("change", () => k.set({ velocity: Number(velocity.value) }));
    this.switches.replaceChildren(
      ...(this.room.compact() ? [button("◀ Less", () => this.expand(false))] : []),
      to, channel, octave,
      group("Velocity", velocity, amount, toggle("Touch", s.touchVelocity, () => k.set({ touchVelocity: !s.touchVelocity }), "Lower on the key plays harder (screen keys)")),
      toggle("Sustain", k.sustained, () => k.setSustain(!k.sustained), "Sustain pedal (hold B)"),
      toggle("Latch", k.latched, () => k.setLatch(!k.latched), "Notes stay on until played again (N)"),
      button("Panic", () => k.panic(), "panic"));
  }
}

export class MidiDialog {
  constructor(dialog, router, room, startLearn) {
    this.dialog = dialog;
    this.router = router;
    this.room = room;
    this.status = dialog.querySelector(".status");
    this.body = dialog.querySelector(".midi-body");
    router.subscribe(() => { if (dialog.open) this.render(); });
    dialog.querySelector(".learn").addEventListener("click", () => { dialog.close(); startLearn(); });
  }

  async open() {
    this.dialog.showModal();
    this.render();
    if (this.router.access) return;
    if (!navigator.requestMIDIAccess) {
      this.status.textContent = "This browser has no Web MIDI, so hardware ports are not available here (Chrome, Edge and Firefox on a computer or Android have it; Safari on iPad and iPhone does not). The main keyboard still works.";
      return;
    }
    this.status.textContent = "Asking the browser for MIDI access…";
    try { await this.router.enable(); } catch (error) { this.status.textContent = `MIDI was not allowed: ${error.message}`; return; }
    this.render();
  }

  render() {
    const { router } = this;
    const decks = this.room.decks();
    const inputs = router.inputs();
    if (router.access) {
      this.status.textContent = inputs.length ? "Tick where each hardware input goes. A new port starts on the main keyboard."
        : "No MIDI inputs found. Plug one in: it appears here by itself.";
    }
    const table = el("table");
    if (inputs.length) {
      const head = el("tr", "", el("th", "", "Input port"), el("th", "", "Keys"), el("th", "", "Mixer"),
        ...decks.map((i) => { const th = el("th", "", String(i + 1)); th.style.color = DECK_COLOURS[i]; th.title = this.room.deckName(i) || "empty"; return th; }));
      table.append(head);
      for (const input of inputs) {
        const key = portKey(input);
        const routes = router.routes(key);
        const cell = (destination, label) => {
          const box = el("input");
          box.type = "checkbox";
          box.checked = routes.has(destination);
          box.setAttribute("aria-label", `${key} to ${label}`);
          box.addEventListener("change", () => router.setRoute(key, destination, box.checked));
          return el("td", "", box);
        };
        table.append(el("tr", "", el("th", "port", key), cell("keys", "main keyboard"), cell("mixer", "mixer"), ...decks.map((i) => cell(i, `FM-1 ${i + 1}`))));
      }
    }
    const channels = el("table");
    channels.append(el("tr", "", el("th", "", "FM-1"), el("th", "", "Takes from hardware"), el("th", "", "Sends it on")));
    for (const i of decks) {
      const s = router.deckSettings(i);
      const auto = this.room.defaultChannel(i);
      const name = el("th", "port", `${i + 1} · ${this.room.deckName(i) || "empty"}`);
      name.style.color = DECK_COLOURS[i];
      channels.append(el("tr", "", name,
        el("td", "", select([[0, "All channels"], ...CHANNELS], s.accept, (v) => router.setDeck(i, { accept: Number(v) }), `FM-1 ${i + 1} takes`)),
        el("td", "", select([["auto", auto ? `Auto (ch ${auto})` : "Auto (as played)"], [0, "As played"], ...CHANNELS], s.send, (v) => router.setDeck(i, { send: v === "auto" ? v : Number(v) }), `FM-1 ${i + 1} channel`))));
    }
    const maps = el("ul", "mappings");
    for (const m of router.state.mappings) {
      maps.append(el("li", "", el("b", "", describeTarget(m.target)), el("span", "", `${describeSource(m)} · ${m.port}`), button("✕", () => router.forget(m))));
    }
    this.body.replaceChildren(
      el("div", "scroll", table),
      el("h3", "", "Channels"), el("div", "scroll", channels),
      el("h3", "", "Mixer MIDI learn"),
      router.state.mappings.length ? maps : el("p", "small", "Nothing mapped yet."),
      ...(router.state.mappings.length ? [button("Clear all mappings", () => { if (confirm("Forget every mixer mapping?")) router.clearMappings(); })] : []));
  }
}
