// The mixing desk on the table: the same parameters as the flat mixer, as knobs and
// faders you can grab. One strip per deck, then the effects and master.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { params, toUnit, DECK_COLOURS } from "../params.js";
import { canvasTexture, painted, merged, FONT } from "./fm1.js";

const STRIP = 1.15, FX = 2.3, DEPTH = 6.1;
const FADER_TOP = 1.65, FADER_BOTTOM = 2.8;
const ROWS = [["high", "HIGH", -2.15], ["mid", "MID", -1.6], ["low", "LOW", -1.05], ["rev", "REVERB", -0.45], ["dly", "DELAY", 0.1], ["pan", "PAN", 0.65]];
const PPU = 128; // face texture pixels per unit

const knobShape = (colour) => merged(`desk-knob${colour}`, () => {
  const body = new THREE.CylinderGeometry(0.17, 0.19, 0.2, 16);
  const mark = new THREE.BoxGeometry(0.03, 0.012, 0.14);
  mark.translate(0, 0.108, -0.08);
  return [painted(body, new THREE.Color("#3a3d44")), painted(mark, new THREE.Color(colour).multiplyScalar(1.8))];
});
const grabGeometry = new THREE.CylinderGeometry(0.28, 0.28, 0.3, 10);
const capGeometry = new RoundedBoxGeometry(0.46, 0.2, 0.24, 2, 0.04);
const buttonGeometry = new RoundedBoxGeometry(0.4, 0.1, 0.26, 2, 0.03);

export class Mixer3D {
  constructor() {
    this.group = new THREE.Group();
    this.interactive = [];
    this.controls = new Map(); // param key -> update(value)
    this.meters = new Map();   // deck index | "master" -> mesh
    this.width = 0;
    this.unsubscribe = params.subscribe((key, v) => this.controls.get(key)?.(v));
  }

  hit(mesh, data) {
    mesh.userData.control = { ...data, mixer: this };
    this.interactive.push(mesh);
  }

  /** Rebuild for these decks: [{ index, name }]. */
  build(strips) {
    this.group.traverse((o) => { if (o.material) { o.material.map?.dispose(); o.material.dispose(); } });
    this.group.clear();
    this.interactive.length = 0;
    this.controls.clear();
    this.meters.clear();
    this.rings?.clear();
    const width = (this.width = strips.length * STRIP + FX + 0.3);
    const left = -width / 2 + 0.15;

    const body = new THREE.Mesh(new RoundedBoxGeometry(width, 0.3, DEPTH, 3, 0.12), new THREE.MeshStandardMaterial({ color: "#23252b", roughness: 0.5, metalness: 0.4 }));
    this.hit(body, { kind: "desk" });
    this.group.add(body);

    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(width - 0.16, DEPTH - 0.16),
      new THREE.MeshStandardMaterial({ transparent: true, roughness: 0.7, map: canvasTexture(Math.round((width - 0.16) * PPU), Math.round((DEPTH - 0.16) * PPU), (g, w, h) => this.drawFace(g, w, h, strips, left)) }));
    face.rotation.x = -Math.PI / 2;
    face.position.y = 0.152;
    this.group.add(face);

    strips.forEach(({ index }, n) => {
      const x = left + STRIP * n + STRIP / 2;
      const colour = DECK_COLOURS[index];
      for (const [name, , z] of ROWS) this.knob(`ch.${index}.${name}`, x, z, name === "pan" ? "#d9d5cc" : name === "rev" || name === "dly" ? "#5b86c9" : "#8a8f98");
      this.button(`ch.${index}.mute`, x - 0.25, 1.18, "#e5484d");
      this.button(`ch.${index}.solo`, x + 0.25, 1.18, "#ffd60a");
      this.fader(`ch.${index}.fader`, x - 0.12, colour);
      this.meter(index, x + 0.34);
    });

    const x0 = left + STRIP * strips.length;
    const a = x0 + 0.58, b = x0 + 1.68;
    this.knob("rev.size", a, -2.15, "#5b86c9");
    this.knob("rev.tone", a, -1.6, "#5b86c9");
    this.knob("rev.predelay", a, -1.05, "#5b86c9");
    this.knob("rev.return", a, -0.45, "#d9d5cc");
    this.knob("dly.div", b, -2.15, "#4bb7a3");
    this.knob("dly.feedback", b, -1.6, "#4bb7a3");
    this.knob("dly.tone", b, -1.05, "#4bb7a3");
    this.knob("dly.return", b, -0.45, "#d9d5cc");
    this.button("dly.pingpong", b, 0.2, "#4bb7a3");
    this.fader("master.level", x0 + FX / 2 - 0.15, "#e5484d");
    this.meter("master", x0 + FX / 2 + 0.35);
  }

  drawFace(g, w, h, strips, left) {
    const X = (x) => (x + (this.width - 0.16) / 2) * PPU;
    const Z = (z) => (z + (DEPTH - 0.16) / 2) * PPU;
    g.textAlign = "center";
    g.textBaseline = "middle";
    const label = (text, x, z, size = 17, colour = "#b9bcc4", max = STRIP * PPU - 14) => {
      g.fillStyle = colour;
      g.font = `700 ${size}px ${FONT}`;
      g.fillText(text, X(x), Z(z), max);
    };
    strips.forEach(({ index, name }, n) => {
      const x = left + STRIP * n + STRIP / 2;
      g.fillStyle = n % 2 ? "#2a2d34" : "#26282f";
      g.fillRect(X(x - STRIP / 2) + 2, 4, STRIP * PPU - 4, h - 8);
      g.fillStyle = DECK_COLOURS[index];
      g.fillRect(X(x - STRIP / 2) + 8, Z(-2.85), STRIP * PPU - 16, 8);
      label(`${index + 1}  ${name || "empty"}`, x, -2.6, 19, "#f1eee7");
      for (const [, text, z] of ROWS) label(text, x, z + 0.27, 14);
      label("MUTE", x - 0.25, 1.43, 12, "#b9bcc4", 56);
      label("SOLO", x + 0.25, 1.43, 12, "#b9bcc4", 56);
      this.slot(g, X(x - 0.12), Z(FADER_TOP + 0.12), Z(FADER_BOTTOM + 0.05));
    });
    const x0 = left + STRIP * strips.length;
    g.fillStyle = "#1d2630";
    g.fillRect(X(x0) + 4, 4, FX * PPU - 8, h - 8);
    const a = x0 + 0.58, b = x0 + 1.68;
    label("REVERB", a, -2.6, 20, "#8fb7f2");
    label("DELAY", b, -2.6, 20, "#7fe0cd");
    [["SIZE", "TIME", -2.15], ["TONE", "FEEDBACK", -1.6], ["PRE-DELAY", "TONE", -1.05], ["RETURN", "RETURN", -0.45]].forEach(([l, r, z]) => {
      label(l, a, z + 0.27, 14);
      label(r, b, z + 0.27, 14);
    });
    label("PING-PONG", b, 0.45, 14);
    label("MASTER", x0 + FX / 2, 1.25, 20, "#ff9a9d");
    this.slot(g, X(x0 + FX / 2 - 0.15), Z(FADER_TOP + 0.12), Z(FADER_BOTTOM + 0.05));
  }

  slot(g, x, y0, y1) {
    g.fillStyle = "#0b0c0f";
    g.fillRect(x - 4, y0, 8, y1 - y0);
    g.fillStyle = "#6d7078";
    const unity = y1 - 0.8 * (y1 - y0);
    g.fillRect(x - 26, unity - 1, 18, 2);
    g.fillRect(x + 8, unity - 1, 18, 2);
  }

  knob(key, x, z, colour) {
    const knob = new THREE.Mesh(knobShape(colour), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.4 }));
    knob.position.set(x, 0.25, z);
    const grab = new THREE.Mesh(grabGeometry, new THREE.MeshBasicMaterial({ visible: false }));
    grab.position.copy(knob.position);
    this.hit(grab, { kind: "knob", param: key });
    this.group.add(knob, grab);
    const update = (v) => { knob.rotation.y = -((-135 + 270 * toUnit(key, v)) * Math.PI) / 180; };
    this.controls.set(key, update);
    update(params.get(key));
  }

  fader(key, x, colour) {
    const cap = new THREE.Mesh(capGeometry, new THREE.MeshStandardMaterial({ color: colour, roughness: 0.35, metalness: 0.25 }));
    cap.position.set(x, 0.27, FADER_BOTTOM);
    const line = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.012, 0.025), new THREE.MeshBasicMaterial({ color: "#15161a" }));
    line.position.y = 0.105;
    cap.add(line);
    const ends = [new THREE.Vector3(x, 0.25, FADER_BOTTOM), new THREE.Vector3(x, 0.25, FADER_TOP)];
    // the whole slot grabs the fader
    const grab = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.3, FADER_BOTTOM - FADER_TOP + 0.3), new THREE.MeshBasicMaterial({ visible: false }));
    grab.position.set(x, 0.28, (FADER_TOP + FADER_BOTTOM) / 2);
    this.hit(grab, { kind: "fader", param: key, ends });
    this.group.add(cap, grab);
    const update = (v) => { cap.position.z = FADER_BOTTOM + (FADER_TOP - FADER_BOTTOM) * toUnit(key, v); };
    this.controls.set(key, update);
    update(params.get(key));
  }

  button(key, x, z, colour) {
    const material = new THREE.MeshStandardMaterial({ color: "#44474f", roughness: 0.5 });
    const mesh = new THREE.Mesh(buttonGeometry, material);
    mesh.position.set(x, 0.19, z);
    this.hit(mesh, { kind: "toggle", param: key });
    this.group.add(mesh);
    const update = (v) => {
      material.color.set(v ? colour : "#44474f");
      material.emissive.set(v ? colour : "#000000").multiplyScalar(0.5);
    };
    this.controls.set(key, update);
    update(params.get(key));
  }

  meter(id, x) {
    const length = FADER_BOTTOM - FADER_TOP;
    const geometry = new THREE.BoxGeometry(0.1, 0.03, length);
    geometry.translate(0, 0, -length / 2);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: "#3ddc84" }));
    mesh.position.set(x, 0.17, FADER_BOTTOM);
    mesh.scale.z = 0.001;
    this.group.add(mesh);
    this.meters.set(id, mesh);
  }

  /** Ring a control in another player's colour; null: no ring. */
  setLock(param, colour) {
    const target = this.interactive.find((m) => m.userData.control.param === param);
    this.rings ??= new Map();
    this.rings.get(param)?.removeFromParent();
    this.rings.delete(param);
    if (!target || !colour) return;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.035, 8, 28), new THREE.MeshBasicMaterial({ color: colour, toneMapped: false }));
    ring.rotation.x = Math.PI / 2;
    ring.position.copy(target.position);
    ring.position.y += 0.02;
    if (target.userData.control.kind === "fader") ring.scale.set(1.2, 2.2, 1);
    this.group.add(ring);
    this.rings.set(param, ring);
  }

  /** `level`: 0..1 on the meter. */
  setMeter(id, level, peak) {
    const m = this.meters.get(id);
    if (!m) return;
    m.scale.z = Math.max(0.001, level);
    m.material.color.set(peak > 0.9 ? "#ff5a52" : level > 0.75 ? "#ffd60a" : "#3ddc84");
  }
}
