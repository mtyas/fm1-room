// The master clock as a box on the desk, beside the mixer: a display, four beat lamps, a
// big tempo knob and buttons. It shows and drives the room's transport.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { canvasTexture, painted, merged, FONT } from "./fm1.js";

export const CLOCK_WIDTH = 3.6, CLOCK_DEPTH = 6.1;
const PPU = 128;
const QUANTIZE = { bar: "BAR", beat: "BEAT", now: "NOW" };
// [action, label, x, z, width, colour]
const BUTTONS = [
  ["half", "÷2", -1.08, 0.95, 0.92, "#3a3e4a"], ["tap", "TAP", 0, 0.95, 0.92, "#7a5320"], ["double", "×2", 1.08, 0.95, 0.92, "#3a3e4a"],
  ["minus", "−1", -1.08, 1.65, 0.92, "#3a3e4a"], ["quantize", "BAR", 0, 1.65, 0.92, "#27404a"], ["plus", "+1", 1.08, 1.65, 0.92, "#3a3e4a"],
  ["play", "▶  PLAY", -0.56, 2.45, 2.0, "#2f6b41"], ["more", "MORE", 1.08, 2.45, 0.92, "#3a3e4a"],
];
const KNOB_Z = -0.25;
const OFF = new THREE.Color("#242731"), BEAT = new THREE.Color("#ffb347"), BAR = new THREE.Color("#ff5a52");

export class ClockBox {
  constructor() {
    this.group = new THREE.Group();
    this.interactive = [];
    this.width = CLOCK_WIDTH;
    this.shown = "";
    this.labels = new Map();
    this.build();
  }

  hit(mesh, data) {
    mesh.userData.control = { ...data, clock: this };
    this.interactive.push(mesh);
    return mesh;
  }

  /** A flat label on top of a button, redrawn when its words change. */
  label(text, width, depth, size = 44) {
    const texture = canvasTexture(Math.round(width * PPU), Math.round(depth * PPU), () => {});
    const draw = (words) => {
      const g = texture.image.getContext("2d");
      const { width: w, height: h } = texture.image;
      g.clearRect(0, 0, w, h);
      g.fillStyle = "#f1eee7";
      g.font = `800 ${size}px ${FONT}`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(words, w / 2, h / 2 + 2, w - 8);
      texture.needsUpdate = true;
    };
    draw(text);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, depth), new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }));
    mesh.rotation.x = -Math.PI / 2;
    return { mesh, draw };
  }

  build() {
    const body = new THREE.Mesh(new RoundedBoxGeometry(CLOCK_WIDTH, 0.3, CLOCK_DEPTH, 3, 0.12), new THREE.MeshStandardMaterial({ color: "#2b2530", roughness: 0.5, metalness: 0.4 }));
    this.hit(body, { kind: "clock" });
    this.group.add(body);

    // the display
    this.screen = canvasTexture(448, 208, () => {});
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(3.15, 1.46), new THREE.MeshBasicMaterial({ map: this.screen, toneMapped: false }));
    screen.rotation.x = -Math.PI / 2;
    screen.position.set(0, 0.155, -2.1);
    this.hit(screen, { kind: "action", action: "more", label: "Clock settings" });
    this.group.add(screen);

    this.lamps = [0, 1, 2, 3].map((i) => {
      const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.08, 16), new THREE.MeshBasicMaterial({ color: OFF, toneMapped: false }));
      lamp.position.set((i - 1.5) * 0.7, 0.18, -1.15);
      this.group.add(lamp);
      return lamp;
    });

    const knob = merged("clock-knob", () => {
      const skirt = new THREE.CylinderGeometry(0.62, 0.68, 0.36, 28).toNonIndexed();
      skirt.computeVertexNormals();
      skirt.translate(0, 0.18, 0);
      const cap = new THREE.CylinderGeometry(0.48, 0.5, 0.07, 28);
      cap.translate(0, 0.39, 0);
      const mark = new THREE.BoxGeometry(0.08, 0.03, 0.34);
      mark.translate(0, 0.43, -0.28);
      return [painted(skirt, new THREE.Color("#3c3f47")), painted(cap, new THREE.Color("#8a8f9b")), painted(mark, new THREE.Color("#ffb347").multiplyScalar(2))];
    });
    this.knob = new THREE.Mesh(knob, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.5 }));
    this.knob.position.set(0, 0.15, KNOB_Z);
    const grab = new THREE.Mesh(new THREE.CylinderGeometry(0.82, 0.82, 0.55, 14), new THREE.MeshBasicMaterial({ visible: false }));
    grab.position.set(0, 0.42, KNOB_Z);
    this.hit(grab, { kind: "tempo", label: "Tempo" });
    this.group.add(this.knob, grab);
    for (const [text, x] of [["SLOWER", -1.25], ["FASTER", 1.25]]) {
      const l = this.label(text, 0.85, 0.28, 26);
      l.mesh.position.set(x, 0.155, KNOB_Z + 0.55);
      this.group.add(l.mesh);
    }

    this.buttons = new Map();
    for (const [action, text, x, z, w, colour] of BUTTONS) {
      const material = new THREE.MeshStandardMaterial({ color: colour, roughness: 0.45, metalness: 0.15 });
      const mesh = new THREE.Mesh(new RoundedBoxGeometry(w, 0.16, 0.55, 1, 0.05), material);
      mesh.position.set(x, 0.2, z);
      const l = this.label(text, w, 0.5);
      l.mesh.position.set(0, 0.085, 0);
      mesh.add(l.mesh);
      this.labels.set(action, l);
      this.buttons.set(action, { mesh, material, base: new THREE.Color(colour) });
      this.hit(mesh, { kind: "action", action, label: { half: "Half speed", double: "Double speed", tap: "Tap tempo", quantize: "Start and stop on: bar, beat or at once", more: "Clock settings" }[action] });
      this.group.add(mesh);
    }
  }

  /** A button dips as it is used. */
  press(action) {
    const b = this.buttons.get(action);
    if (!b) return;
    b.mesh.position.y = 0.15;
    setTimeout(() => { b.mesh.position.y = 0.2; }, 120);
  }

  setLock(colour) {
    this.ring?.removeFromParent();
    this.ring = null;
    if (!colour) return;
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(0.8, 0.045, 8, 40), new THREE.MeshBasicMaterial({ color: colour, toneMapped: false }));
    this.ring.rotation.x = Math.PI / 2;
    this.ring.position.set(0, 0.2, KNOB_Z);
    this.group.add(this.ring);
  }

  /** state: { bpm, playing, external, quantize, beat: { bar, beat, phase, running } } */
  update({ bpm, playing, external, quantize, beat }) {
    // the knob's travel is logarithmic, 1 to 999 over most of a turn
    const turn = Math.log(Math.max(1, bpm)) / Math.log(999);
    this.knob.rotation.y = -((-140 + 280 * turn) * Math.PI) / 180;
    this.lamps.forEach((lamp, i) => {
      lamp.material.color.copy(OFF);
      if (beat.running && beat.beat === i + 1) lamp.material.color.lerp(i ? BEAT : BAR, 1 - beat.phase * 0.85);
    });
    const text = String(Math.round(bpm * 10) / 10);
    const place = beat.running ? `${beat.bar}.${beat.beat}` : "stopped";
    const signature = `${text}|${place}|${playing}|${external}|${quantize}`;
    if (signature === this.shown) return;
    this.shown = signature;
    const g = this.screen.image.getContext("2d");
    g.fillStyle = "#0b120d";
    g.fillRect(0, 0, 448, 208);
    g.textBaseline = "alphabetic";
    g.fillStyle = external ? "#5cc8ff" : "#8dffb0";
    g.textAlign = "center";
    g.font = `800 112px ui-monospace, Consolas, monospace`;
    g.fillText(text, 224, 118, 420);
    g.font = `700 30px ${FONT}`;
    g.textAlign = "left";
    g.fillText("BPM", 22, 180);
    g.textAlign = "center";
    g.fillText(place, 224, 180);
    g.textAlign = "right";
    g.fillText(external ? "EXT" : "INT", 426, 180);
    this.screen.needsUpdate = true;
    this.labels.get("play").draw(playing ? "■  STOP" : "▶  PLAY");
    this.labels.get("quantize").draw(QUANTIZE[quantize] || "BAR");
    const play = this.buttons.get("play");
    play.material.emissive.copy(play.base).multiplyScalar(playing ? 0.9 : 0);
  }
}
