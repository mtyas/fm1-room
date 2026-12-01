// A 3D FM-1: body, screen, knobs, buttons and the 27 keys, laid out from the emulator's
// own front panel (fm1-emu's crates/fm1-live/src/panel.rs, MIT, (c) 2026 Joakim Eriksson),
// in its pixel units: 1280 x 820, scaled 1/200.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const S = 1 / 200;
export const WIDTH = 1280 * S, DEPTH = 820 * S;
const TOP = 0.18;
const px = (x) => (x - 640) * S;
const pz = (y) => (y - 410) * S;

let COLOURS = null; // RGB565 -> RGBA, made once
const AMBER = new THREE.Color("#f2a33a"), GREEN = new THREE.Color("#62d36e");

const THEMES = [
  { name: "Grey", body: ["#5E6166", "#4A4D52"], tray: "#2B2C2F", silk: "#C9C6BD", btn: "#4B4E54", ink: "#b9b6ae", key: "#6A5557", line: "#8F7C7E" },
  { name: "Cool Gray", body: ["#DAD1CC", "#CCC3BC"], tray: "#424649", silk: "#57524d", btn: "#44484B", ink: "#c8c4be", key: "#393D40", line: "#7c8083" },
  { name: "Black", body: ["#3A3C3B", "#303131"], tray: "#181818", silk: "#a5a5a5", btn: "#2E2E2E", ink: "#a0a0a0", key: "#1C1C1C", line: "#6a6a6a" },
  { name: "Orange", body: ["#AE6246", "#9A5538"], tray: "#945B4C", silk: "#f3e0d4", btn: "#B06045", ink: "#fbe7da", key: "#8C5347", line: "#b48d84" },
  { name: "Black & Green", body: ["#3A3A3D", "#2E2E30"], tray: "#75C0B7", silk: "#A0D8D0", btn: "#65C6B8", ink: "#12261f", key: "#65C6B8", line: "#9bdad1" },
  { name: "Purple", body: ["#B58BC9", "#A078B5"], tray: "#7C72B3", silk: "#f3eafa", btn: "#9070AE", ink: "#f2e9fa", key: "#746AB1", line: "#a49dcb" },
  { name: "White & Blue", body: ["#EAE7E0", "#DCD8D0"], tray: "#5A7795", silk: "#47566a", btn: "#516F8F", ink: "#e3e9f0", key: "#516F8F", line: "#8da1b7" },
];
export const THEME_NAMES = THEMES.map((t) => t.name);

// [label, matrix encoder, x, y, radius]
export const ENCODERS = [
  ["SELECT", 0, 250, 135, 44], ["PRESETS", 6, 110, 295, 44], ["ALGORITHM", 1, 250, 295, 44],
  ["KNOB1", 2, 935, 120, 36], ["KNOB2", 3, 1027, 120, 36], ["KNOB3", 4, 1119, 120, 36], ["KNOB4", 5, 1211, 120, 36],
];
const POT = [110, 135, 44];

const BUTTONS = [["OCT-", 0, 62, 398, 112, 44], ["OCT+", 1, 186, 398, 112, 44]];
[["FX", "SCL", "ENV", "LFO", "EDIT", "GLO"], ["HOME", "SAVE", "ARP", "SEQ", "PLAY", "REC"]].forEach((row, r) =>
  row.forEach((name, i) => BUTTONS.push([name, 2 + r * 6 + i, 906 + i * 58, 232 + r * 76, 50, 64])));

const KEYS = []; // [matrix id, x, y, w, h]
for (const [i, n] of [0, 2, 4, 6, 7, 9, 11, 12, 14, 16, 18, 19, 21, 23, 24, 26].entries()) KEYS.push([14 + n, 61 + i * 73, 680, 62, 106]);
for (const [n, after] of [[1, 0], [3, 1], [5, 2], [8, 4], [10, 5], [13, 7], [15, 8], [17, 9], [20, 11], [22, 12], [25, 14]]) {
  KEYS.push([14 + n, 61 + (after + 1) * 73 - 5 - 31, 574, 62, 94]);
}

// ---------------------------------------------------------------- shared geometry
const cache = new Map();
const shared = (key, make) => { if (!cache.has(key)) cache.set(key, make()); return cache.get(key); };

/** A part of a merged shape, painted one colour (a Color, which may be brighter than white). */
export function painted(geometry, colour) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  const n = g.attributes.position.count;
  const colours = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) colour.toArray(colours, i * 3);
  g.setAttribute("color", new THREE.BufferAttribute(colours, 3));
  return g;
}
export const merged = (key, parts) => shared(key, () => mergeGeometries(parts()));

const box = (w, h, d, r) => shared(`box${w},${h},${d}`, () => new RoundedBoxGeometry(w, h, d, 1, r));
const cylinder = (r1, r2, h, n) => shared(`cyl${r1},${r2},${h},${n}`, () => new THREE.CylinderGeometry(r1, r2, h, n));

/** A note key and its ridge as one shape. `ridge`: the ridge's colour relative to the key's. */
function pill(w, h, ridge) {
  return merged(`pill${w}x${h}:${ridge.getHexString()}:${ridge.r.toFixed(2)}`, () => {
    const r = (w / 2) * S - 0.012, y = (h / 2) * S - 0.012 - r;
    const shape = new THREE.Shape();
    shape.absarc(0, y, r, 0, Math.PI, false);
    shape.absarc(0, -y, r, Math.PI, Math.PI * 2, false);
    shape.closePath();
    const body = new THREE.ExtrudeGeometry(shape, { depth: 0.09, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.025, bevelSegments: 1, curveSegments: 6 });
    body.rotateX(-Math.PI / 2);
    const strip = new THREE.BoxGeometry(0.028, 0.025, (h - 36) * S);
    strip.translate(0, 0.122, 0);
    return [painted(body, new THREE.Color(1, 1, 1)), painted(strip, ridge)];
  });
}

/** A knob: skirt, cap and pointer as one shape. */
function knobShape(r, mark) {
  return merged(`knob${r}:${mark}`, () => {
    const skirt = new THREE.CylinderGeometry(r * S * 0.93, r * S, 0.28, 20).toNonIndexed();
    skirt.computeVertexNormals(); // flat sides, so it reads as knurled
    skirt.translate(0, 0.14, 0);
    const cap = new THREE.CylinderGeometry(r * S * 0.7, r * S * 0.72, 0.05, 20);
    cap.translate(0, 0.3, 0);
    const pointer = new THREE.BoxGeometry(0.035, 0.02, r * S * 0.55);
    pointer.translate(0, 0.335, -r * S * 0.42);
    return [painted(skirt, new THREE.Color("#34363b")), painted(cap, new THREE.Color("#686c74")), painted(pointer, new THREE.Color(mark).multiplyScalar(1.6))];
  });
}

export function canvasTexture(w, h, draw) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d");
  draw(g, w, h);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export const FONT = '"Segoe UI", system-ui, -apple-system, Roboto, sans-serif';

function roundRect(g, x, y, w, h, r, fill) {
  g.beginPath();
  g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h);
  g.fillStyle = fill;
  g.fill();
}

export class FM1Model {
  constructor(index, themeIndex, accent) {
    this.index = index;
    this.accent = accent;
    this.theme = THEMES[themeIndex % THEMES.length];
    this.group = new THREE.Group();
    this.interactive = [];
    this.keys = new Map();
    this.knobs = [];
    this.title = "";
    this.build();
  }

  hit(mesh, data) {
    mesh.userData.control = { ...data, deck: this.index, model: this };
    this.interactive.push(mesh);
    return mesh;
  }

  build() {
    const t = this.theme;
    const body = new THREE.Mesh(box(WIDTH - 0.14, TOP * 2, DEPTH - 0.14, 0.14), new THREE.MeshStandardMaterial({ color: t.body[1], roughness: 0.55, metalness: 0.25 }));
    this.hit(body, { kind: "body" });
    this.group.add(body);

    // the printed face
    this.faceCanvas = document.createElement("canvas");
    this.faceCanvas.width = 1280;
    this.faceCanvas.height = 820;
    this.faceTexture = new THREE.CanvasTexture(this.faceCanvas);
    this.faceTexture.colorSpace = THREE.SRGBColorSpace;
    this.faceTexture.anisotropy = 8;
    this.drawFace();
    const face = new THREE.Mesh(new THREE.PlaneGeometry(WIDTH, DEPTH), new THREE.MeshStandardMaterial({ map: this.faceTexture, transparent: true, roughness: 0.6, metalness: 0.1 }));
    face.rotation.x = -Math.PI / 2;
    face.position.y = TOP + 0.002;
    this.group.add(face);

    // the screen
    this.pixels = new Uint8Array(240 * 240 * 4);
    this.screenTexture = new THREE.DataTexture(this.pixels, 240, 240, THREE.RGBAFormat);
    this.screenTexture.colorSpace = THREE.SRGBColorSpace;
    this.screenTexture.magFilter = THREE.LinearFilter;
    this.screenTexture.minFilter = THREE.LinearFilter;
    this.screenTexture.needsUpdate = true;
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(480 * S, 480 * S), new THREE.MeshBasicMaterial({ map: this.screenTexture, toneMapped: false }));
    // (the picture's first row is its top)
    const uv = screen.geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
    screen.rotation.x = -Math.PI / 2;
    screen.position.set(px(610), TOP + 0.006, pz(282));
    this.hit(screen, { kind: "screen" });
    this.group.add(screen);

    // knobs: one shape each
    const knobMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.5 });
    const knob = (x, y, r, data) => {
      const mesh = new THREE.Mesh(knobShape(r, data.kind === "pot" ? this.accent : "#f4f0e8"), knobMaterial);
      mesh.position.set(px(x), TOP, pz(y));
      const grab = new THREE.Mesh(cylinder(r * S * 1.15, r * S * 1.15, 0.36, 10), new THREE.MeshBasicMaterial({ visible: false }));
      grab.position.set(px(x), TOP + 0.18, pz(y));
      this.hit(grab, data);
      this.group.add(mesh, grab);
      return mesh;
    };
    ENCODERS.forEach(([label, enc, x, y, r], i) => { this.knobs[enc] = knob(x, y, r, { kind: "enc", enc, label, i }); });
    this.potKnob = knob(...POT, { kind: "pot", label: "MASTER" });
    this.setPot(900);

    // buttons, with their names printed on one sheet per group
    for (const [name, id, x, y, w, h] of BUTTONS) {
      const material = new THREE.MeshStandardMaterial({ color: t.btn, roughness: 0.5, metalness: 0.15 });
      const mesh = new THREE.Mesh(box(w * S, 0.12, h * S, 0.035), material);
      mesh.position.set(px(x + w / 2), TOP + 0.05, pz(y + h / 2));
      this.hit(mesh, { kind: "key", id, label: name });
      this.group.add(mesh);
      this.keys.set(id, { mesh, material, rest: TOP + 0.05, base: new THREE.Color(t.btn), tint: id === 12 ? GREEN : AMBER, level: -1 });
    }
    for (const group of [BUTTONS.slice(0, 2), BUTTONS.slice(2)]) {
      const x0 = Math.min(...group.map((b) => b[2])), y0 = Math.min(...group.map((b) => b[3]));
      const w = Math.max(...group.map((b) => b[2] + b[4])) - x0, h = Math.max(...group.map((b) => b[3] + b[5])) - y0;
      const sheet = new THREE.Mesh(
        new THREE.PlaneGeometry(w * S, h * S),
        new THREE.MeshBasicMaterial({
          transparent: true, depthWrite: false,
          map: canvasTexture(w * 2, h * 2, (g) => {
            g.fillStyle = t.ink;
            g.textAlign = "center";
            g.textBaseline = "middle";
            for (const [name, , x, y, bw, bh] of group) {
              g.font = `700 ${name.length > 3 ? 30 : 34}px ${FONT}`;
              g.fillText(name, (x - x0 + bw / 2) * 2, (y - y0 + bh / 2) * 2);
            }
          }),
        }));
      sheet.rotation.x = -Math.PI / 2;
      sheet.position.set(px(x0 + w / 2), TOP + 0.113, pz(y0 + h / 2));
      this.group.add(sheet);
    }
    // note keys
    const base = new THREE.Color(t.key), line = new THREE.Color(t.line);
    const ratio = new THREE.Color(...["r", "g", "b"].map((c) => Math.min(4, line[c] / Math.max(0.004, base[c]))));
    for (const [id, x, y, w, h] of KEYS) {
      const material = new THREE.MeshStandardMaterial({ color: t.key, vertexColors: true, roughness: 0.4, metalness: 0.12 });
      const mesh = new THREE.Mesh(pill(w, h, ratio), material);
      mesh.position.set(px(x + w / 2), TOP + 0.025, pz(y + h / 2));
      this.hit(mesh, { kind: "key", id, note: true });
      this.group.add(mesh);
      this.keys.set(id, { mesh, material, rest: TOP + 0.025, base, tint: AMBER, level: -1, note: true });
    }
  }

  drawFace() {
    const t = this.theme;
    const g = this.faceCanvas.getContext("2d");
    g.clearRect(0, 0, 1280, 820);
    const body = g.createLinearGradient(0, 0, 0, 820);
    body.addColorStop(0, t.body[0]);
    body.addColorStop(1, t.body[1]);
    roundRect(g, 16, 16, 1248, 788, 30, body);
    roundRect(g, 352, 24, 516, 516, 22, "#0c0c0e");
    roundRect(g, 50, 388, 260, 64, 14, t.tray);
    roundRect(g, 896, 222, 360, 160, 16, t.tray);
    roundRect(g, 34, 562, 1212, 236, 26, "#2a2a2e");
    g.strokeStyle = "#4fa35c";
    g.lineWidth = 3;
    g.beginPath();
    g.rect(1134, 303, 112, 70);
    g.stroke();
    g.fillStyle = t.silk;
    g.font = `700 19px ${FONT}`;
    g.textAlign = "center";
    g.textBaseline = "alphabetic";
    g.fillText("MASTER", POT[0], POT[1] - POT[2] - 12);
    for (const [name, , x, y, r] of ENCODERS) g.fillText(name, x, y - r - 12);
    // which deck, and what is in it
    roundRect(g, 896, 420, 70, 70, 16, this.accent);
    g.fillStyle = "#121214";
    g.font = `800 46px ${FONT}`;
    g.textBaseline = "middle";
    g.fillText(String(this.index + 1), 931, 457);
    g.textAlign = "left";
    g.fillStyle = t.silk;
    const [first, second] = this.title ? this.title : ["FM-1", "empty"];
    const fit = (text, size, weight, x, y, max) => {
      g.font = `${weight} ${size}px ${FONT}`;
      while (g.measureText(text).width > max && size > 18) g.font = `${weight} ${--size}px ${FONT}`;
      g.fillText(text, x, y, max);
    };
    fit(first, 36, 800, 982, 441, 262);
    fit(second, 24, 500, 982, 477, 262);
    g.font = `600 20px ${FONT}`;
    g.globalAlpha = 0.75;
    g.fillText("M-VAVE FM-1 · emulated", 896, 524);
    g.globalAlpha = 1;
    this.faceTexture.needsUpdate = true;
  }

  setTitle(first, second) {
    this.title = first ? [first, second] : null;
    this.drawFace();
  }

  /** The firmware's framebuffer (240 x 240, RGB565, rows top first). */
  setScreen(lcd) {
    // done here on the page's thread, so the threads making sound have nothing extra to do
    const colours = (COLOURS ??= Uint32Array.from({ length: 65536 }, (_, p) => {
      const r = ((p >> 8) & 0xf8) | (p >> 13), g = ((p >> 3) & 0xfc) | ((p >> 9) & 3), b = ((p << 3) & 0xf8) | ((p >> 2) & 7);
      return (0xff000000 | (b << 16) | (g << 8) | r) >>> 0; // little-endian: red first in memory
    }));
    const out = (this.words ??= new Uint32Array(this.pixels.buffer));
    for (let i = 0; i < 57600; i++) out[i] = colours[lcd[i]];
    this.screenTexture.needsUpdate = true;
  }

  /** The room's own message on the screen: empty, downloading, an error. */
  setMessage(title, text = "", progress = null) {
    const canvas = (this.messageCanvas ??= Object.assign(document.createElement("canvas"), { width: 240, height: 240 }));
    const g = canvas.getContext("2d", { willReadFrequently: true });
    g.fillStyle = "#101216";
    g.fillRect(0, 0, 240, 240);
    g.textAlign = "center";
    g.fillStyle = this.accent;
    g.font = `800 22px ${FONT}`;
    g.fillText(title, 120, 96, 224);
    g.fillStyle = "#c9c6bd";
    g.font = `500 14px ${FONT}`;
    const words = text.split(" ");
    let line = "", y = 124;
    for (const w of words) {
      if (line && g.measureText(`${line} ${w}`).width > 210) { g.fillText(line, 120, y); y += 19; line = w; }
      else line = line ? `${line} ${w}` : w;
    }
    g.fillText(line, 120, y, 224);
    if (progress !== null) {
      g.fillStyle = "#2a2d33";
      g.fillRect(40, 200, 160, 8);
      g.fillStyle = this.accent;
      g.fillRect(40, 200, 160 * progress, 8);
    }
    this.pixels.set(g.getImageData(0, 0, 240, 240).data);
    this.screenTexture.needsUpdate = true;
  }

  setLeds(leds, held) {
    for (const [id, k] of this.keys) {
      // a fully lit LED is on about one scan tick in eleven
      const lit = Math.min(1, Math.max(0, (leds[id] || 0) / 0.08));
      const down = held.has(id);
      const level = Math.round(lit * 32) + (down ? 100 : 0);
      if (level === k.level) continue;
      k.level = level;
      k.mesh.position.y = k.rest - (down ? 0.045 : 0);
      const heat = Math.max(down ? 0.6 : 0, lit * (k.note ? 0.55 : 0.85));
      k.material.color.copy(k.base).lerp(k.tint, heat);
      k.material.emissive.copy(k.tint).multiplyScalar(heat * 0.55);
    }
  }

  /**
   * What a fingertip at `p` (in this FM-1's own coordinates) is on: `id` of the key or
   * button touched within `margin` of its top, `depth` of the tip relative to that top,
   * and `near`: whether the tip is close over the instrument at all.
   */
  reach(p, margin) {
    const near = Math.abs(p.x) < WIDTH / 2 + 0.3 && Math.abs(p.z) < DEPTH / 2 + 0.3 && p.y > -0.6 && p.y < 1.4;
    if (near) {
      for (const [id, k] of this.keys) {
        if (!k.area) {
          k.mesh.geometry.computeBoundingBox();
          const b = k.mesh.geometry.boundingBox;
          k.area = { x0: k.mesh.position.x + b.min.x, x1: k.mesh.position.x + b.max.x, z0: k.mesh.position.z + b.min.z, z1: k.mesh.position.z + b.max.z, top: k.rest + b.max.y };
        }
        const a = k.area;
        if (p.x >= a.x0 && p.x <= a.x1 && p.z >= a.z0 && p.z <= a.z1 && p.y - a.top < margin && p.y - a.top > -0.9) return { near, id, depth: p.y - a.top };
      }
    }
    return { near, id: null, depth: 0 };
  }

  /** Ring a knob (an encoder's number, or "pot") in another player's colour; null: no ring. */
  setLock(which, colour) {
    const knob = which === "pot" ? this.potKnob : this.knobs[which];
    if (!knob) return;
    knob.userData.ring?.removeFromParent();
    knob.userData.ring = null;
    if (!colour) return;
    const radius = (which === "pot" || which === 0 || which === 6 || which === 1 ? 44 : 36) * S * 1.22;
    const ring = new THREE.Mesh(
      shared(`ring${radius}`, () => new THREE.TorusGeometry(radius, 0.035, 8, 32)),
      new THREE.MeshBasicMaterial({ color: colour, toneMapped: false }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.06;
    knob.add(ring);
    knob.userData.ring = ring;
  }

  turn(enc, clicks) { if (this.knobs[enc]) this.knobs[enc].rotation.y -= (clicks * 18 * Math.PI) / 180; }
  setPot(v) { this.potKnob.rotation.y = -((-135 + (270 * v) / 1023) * Math.PI) / 180; }

  dispose() {
    this.group.traverse((o) => {
      if (!o.material) return;
      o.material.map?.dispose();
      o.material.dispose();
    });
  }
}
