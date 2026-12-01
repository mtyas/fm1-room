// The control panel inside VR, where the page's own bars and dialogs cannot be seen:
// transport, tempo, the selected FM-1, and a firmware browser. Drawn on a canvas;
// a controller ray gives the point that was clicked.
import * as THREE from "three";
import { canvasTexture, FONT } from "./fm1.js";
import { DECK_COLOURS } from "../params.js";

const W = 1024, H = 768;
const KINDS = ["all", "mine", "synth", "drums", "groove", "chords", "tracker", "other"];
const PER_PAGE = 7;

export class VRPanel {
  /** app: see main.js (vrApp). */
  constructor(app) {
    this.app = app;
    this.page = "main";
    this.kind = "all";
    this.first = 0;
    this.buttons = [];
    this.hover = -1;
    this.drawn = "";
    this.kept = [];       // sessions kept in this browser
    this.armed = null;    // a session waiting for its second click
    this.texture = canvasTexture(W, H, () => {});
    this.canvas = this.texture.image;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(8, 6),
      new THREE.MeshBasicMaterial({ map: this.texture, toneMapped: false, fog: false }));
    this.mesh.userData.control = { kind: "panel", panel: this };
    this.draw();
  }

  button(x, y, w, h, label, action, { on = false, colour = "#f2a33a", size = 30, disabled = false, align = "center", sub = "" } = {}) {
    this.buttons.push({ x, y, w, h, label, action: disabled ? null : action, on, colour, size, disabled, align, sub });
  }

  text(x, y, text, size = 26, colour = "#9a9ca8", weight = 600, max = W - x - 24) {
    this.labels.push({ x, y, text, size, colour, weight, max });
  }

  layoutMain() {
    const a = this.app, t = a.transport;
    this.button(24, 24, 180, 96, t.playing ? "■ Stop" : "▶ Play", () => t.toggle(), { on: t.playing, colour: "#3ca55c", size: 36 });
    this.text(236, 62, `${a.showBpm(t.bpm)} BPM${t.external ? " (external)" : ""}`, 46, "#f2a33a", 800, 400);
    [["3D sound", "room.spatial"], ["Unplug", "room.unplugged"]].forEach(([label, key], i) => {
      this.button(660 + i * 176, 40, 164, 70, label, () => a.toggle(key), { on: !!a.value(key), size: 26 });
    });
    const pos = t.position();
    this.text(236, 108, pos.running ? `bar ${pos.bar}  beat ${pos.beat}` : "stopped", 26);
    [["÷2", (v) => v / 2], ["−5", (v) => v - 5], ["−1", (v) => v - 1], ["+1", (v) => v + 1], ["+5", (v) => v + 5], ["×2", (v) => v * 2]].forEach(([label, f], i) => {
      this.button(24 + i * 134, 144, 124, 70, label, () => t.setBpm(f(t.bpm)), { disabled: t.external });
    });
    this.button(828, 144, 172, 70, "Tap", () => a.tap(), { disabled: t.external });

    const decks = a.decks();
    const w = Math.min(120, (W - 48) / Math.max(1, decks.length) - 8);
    decks.forEach((d, n) => {
      this.button(24 + n * (w + 8), 244, w, 72, String(d.index + 1), () => a.select(d.index), { on: d.index === a.selected(), colour: DECK_COLOURS[d.index], size: 34 });
    });

    const d = decks.find((x) => x.index === a.selected()) || decks[0];
    if (!d) return;
    this.text(24, 368, d.entry ? d.entry.name : "Empty", 44, DECK_COLOURS[d.index], 800);
    this.text(24, 406, d.entry ? (d.status === "live" ? `${[d.entry.version, d.entry.author].filter(Boolean).join(" · ")}   ·   ${Math.round(d.load_ * 100)}% of a core` : d.message || d.status) : "Choose a firmware for it", 24);
    this.button(24, 432, 316, 80, "Choose firmware", () => { this.page = "firmware"; this.first = 0; });
    const modes = { midi: "MIDI clock", play: "PLAY button", off: "Free" };
    const next = { midi: "play", play: "off", off: "midi" };
    this.button(354, 432, 316, 80, `Sync: ${modes[d.mode]}`, () => d.setSync(next[d.mode]), { disabled: !d.entry });
    this.button(684, 432, 316, 80, d.running ? "■ This one" : "▶ This one", () => (d.running ? d.stopOnBar() : d.startOnBar()), { on: d.running, colour: "#3ca55c", disabled: d.status !== "live" || d.mode === "off" });
    this.button(24, 526, 240, 66, d.powered ? "Power off" : "Power on", () => d.setPower(!d.powered), { disabled: !d.entry, size: 26 });
    this.button(276, 526, 240, 66, "Reboot", () => d.reload(), { disabled: !d.entry, size: 26 });
    this.button(528, 526, 230, 66, "+ FM-1", () => a.addDeck(), { disabled: !a.canAdd(), size: 26 });
    this.button(770, 526, 230, 66, "Remove", () => a.removeDeck(d.index), { disabled: decks.length < 2, size: 26 });

    const row = [
      ["Hold keys", () => a.setLatch(!a.latch()), a.latch()], ["Notes off", () => a.panic()],
      ["Sessions", () => this.showSessions()], ["Recentre", () => a.recentre()], ["Leave VR", () => a.leave()],
    ];
    row.forEach(([label, action, on], i) => this.button(24 + i * 197, 620, 188, 66, label, action, { on: !!on, size: 26 }));
    this.text(24, 726, "Trigger: press and turn  ·  Grip: move yourself  ·  A / X: play  ·  B / Y: hide this panel", 22);
  }

  showSessions() {
    this.page = "sessions";
    this.armed = null;
    this.first = 0;
    this.refreshSessions();
  }

  async refreshSessions() {
    this.kept = await this.app.sessions();
    this.draw();
  }

  layoutSessions() {
    const a = this.app;
    this.button(24, 20, 180, 64, "← Back", () => { this.page = "main"; }, { size: 26 });
    this.text(228, 62, "Sessions in this browser", 32, "#f2a33a", 800);
    this.button(24, 104, 976, 64, "Save the room now", async () => { await a.saveSession(); this.refreshSessions(); }, { size: 28 });
    this.kept.slice(this.first, this.first + 6).forEach((s, i) => {
      const armed = this.armed === s.name;
      this.button(24, 184 + i * 80, 976, 72, armed ? `Click again to replace the room: ${s.name}` : s.name, () => {
        if (!armed) { this.armed = s.name; return; }
        this.armed = null;
        this.page = "main";
        a.loadSession(s.name);
      }, { align: "left", size: 28, sub: armed ? "" : s.summary, on: armed });
    });
    if (!this.kept.length) this.text(24, 232, "None yet.");
    this.button(24, 684, 220, 64, "◀ Previous", () => { this.first -= 6; }, { disabled: this.first === 0, size: 26 });
    this.button(780, 684, 220, 64, "Next ▶", () => { this.first += 6; }, { disabled: this.first + 6 >= this.kept.length, size: 26 });
  }

  layoutFirmware() {
    const a = this.app;
    this.button(24, 20, 180, 64, "← Back", () => { this.page = "main"; }, { size: 26 });
    this.text(228, 62, `Firmware for FM-1 number ${a.selected() + 1}`, 32, DECK_COLOURS[a.selected()], 800);
    KINDS.forEach((k, i) => this.button(24 + i * 123, 100, 115, 54, k, () => { this.kind = k; this.first = 0; }, { on: this.kind === k, size: 22 }));
    const list = a.firmwares(this.kind);
    this.first = Math.max(0, Math.min(this.first, Math.max(0, list.length - 1)));
    list.slice(this.first, this.first + PER_PAGE).forEach((f, i) => {
      this.button(24, 168 + i * 72, 976, 64, f.name, () => { a.load(a.selected(), f); this.page = "main"; },
        { align: "left", size: 28, sub: `${f.version || ""} ${f.about || ""}`.trim() });
    });
    if (!list.length) this.text(24, 220, "Nothing here yet.");
    this.button(24, 684, 220, 64, "◀ Previous", () => { this.first -= PER_PAGE; }, { disabled: this.first === 0, size: 26 });
    this.text(400, 724, list.length ? `${this.first + 1}–${Math.min(list.length, this.first + PER_PAGE)} of ${list.length}` : "", 26);
    this.button(780, 684, 220, 64, "Next ▶", () => { this.first += PER_PAGE; }, { disabled: this.first + PER_PAGE >= list.length, size: 26 });
  }

  /** Redraw if anything shown has changed. */
  draw() {
    this.buttons = [];
    this.labels = [];
    if (this.page === "main") this.layoutMain();
    else if (this.page === "sessions") this.layoutSessions();
    else this.layoutFirmware();
    const signature = JSON.stringify([this.labels, this.buttons.map((b) => [b.label, b.sub, b.on, b.disabled, b.x, b.y]), this.hover]);
    if (signature === this.drawn) return;
    this.drawn = signature;
    const g = this.canvas.getContext("2d");
    g.fillStyle = "#12141b";
    g.fillRect(0, 0, W, H);
    g.strokeStyle = "#f2a33a";
    g.lineWidth = 4;
    g.strokeRect(2, 2, W - 4, H - 4);
    g.textBaseline = "alphabetic";
    for (const l of this.labels) {
      g.fillStyle = l.colour;
      g.font = `${l.weight} ${l.size}px ${FONT}`;
      g.textAlign = "left";
      g.fillText(l.text, l.x, l.y, l.max);
    }
    this.buttons.forEach((b, i) => {
      g.beginPath();
      g.roundRect ? g.roundRect(b.x, b.y, b.w, b.h, 14) : g.rect(b.x, b.y, b.w, b.h);
      g.fillStyle = b.on ? b.colour : i === this.hover && b.action ? "#454a5c" : "#272a35";
      g.fill();
      g.globalAlpha = b.disabled ? 0.35 : 1;
      g.fillStyle = b.on ? "#121214" : "#e9e7e1";
      g.font = `700 ${b.size}px ${FONT}`;
      g.textBaseline = "middle";
      g.textAlign = b.align;
      const x = b.align === "left" ? b.x + 18 : b.x + b.w / 2;
      if (b.sub) {
        g.fillText(b.label, x, b.y + b.h * 0.34, b.w - 36);
        g.fillStyle = "#9a9ca8";
        g.font = `500 19px ${FONT}`;
        g.fillText(b.sub.slice(0, 110), x, b.y + b.h * 0.74, b.w - 36);
      } else g.fillText(b.label, x, b.y + b.h / 2, b.w - 16);
      g.globalAlpha = 1;
    });
    this.texture.needsUpdate = true;
  }

  at(uv) {
    const x = uv.x * W, y = (1 - uv.y) * H;
    return this.buttons.findIndex((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
  }

  point(uv) {
    const i = uv ? this.at(uv) : -1;
    if (i !== this.hover) { this.hover = i; this.draw(); }
  }

  click(uv) {
    const b = this.buttons[this.at(uv)];
    if (!b?.action) return false;
    b.action();
    this.draw();
    return true;
  }
}
