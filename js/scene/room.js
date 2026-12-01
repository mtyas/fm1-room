// The room itself: furniture and light, where each FM-1 and the desk stand, the camera,
// and turning pointers (several at once on a touch screen) into presses and turns.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { Mixer3D } from "./mixer3d.js";
import { Cables } from "./cables.js";
import { ClockBox, CLOCK_DEPTH } from "./clockbox.js";
import { WIDTH, DEPTH, FONT, canvasTexture } from "./fm1.js";
import { params, definition, toUnit, fromUnit } from "../params.js";

const TILT = 0.36, MIXER_TILT = 0.2, MIXER_SCALE = 0.8;
const GAP = 0.7, ROW_Z = 4.35, ROW_Y = 1.9;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const TURNING = ["enc", "pot", "knob", "tempo"]; // things you turn
const LAMP_BEAT = new THREE.Color("#ffb347"), LAMP_BAR = new THREE.Color("#ff5a52");

export class Room3D {
  constructor(canvas, hooks) {
    this.canvas = canvas;
    this.hooks = hooks;
    this.touch = matchMedia("(pointer: coarse)").matches;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color("#0b0c11");
    this.scene.fog = new THREE.Fog("#0b0c11", 55, 120);
    this.camera = new THREE.PerspectiveCamera(36, 1, 0.5, 300);
    this.raycaster = new THREE.Raycaster();
    this.models = [];
    this.mixer = new Mixer3D();
    this.mixer.group.scale.setScalar(MIXER_SCALE);
    this.mixer.group.rotation.x = MIXER_TILT;
    this.scene.add(this.mixer.group);
    this.clockBox = new ClockBox();
    this.clockBox.group.scale.setScalar(MIXER_SCALE);
    this.clockBox.group.rotation.x = MIXER_TILT;
    this.scene.add(this.clockBox.group);
    this.furniture = new THREE.Group();
    this.scene.add(this.furniture);
    this.cables = new Cables();
    this.scene.add(this.cables.group);
    this.view = { type: "room" };
    this.orbit = { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 };
    this.goal = { target: new THREE.Vector3(), yaw: 0, pitch: 0.85, dist: 30 };
    this.cam = null;
    this.insets = { top: 60, bottom: 110 };
    this.pointers = new Map();
    this.latched = new Map(); // "deck:id" -> model
    this.wheel = 0;
    this.lastInput = 0;
    this.moving = true;
    this.floorY = -8;
    this.immersive = false;
    this.buildEnvironment();
    this.listen();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  // ------------------------------------------------------------------ scenery

  buildEnvironment() {
    const s = this.scene;
    s.add(new THREE.HemisphereLight("#c5d6ff", "#33251b", 1.0));
    const sun = new THREE.DirectionalLight("#fff4e6", 1.5);
    sun.position.set(7, 18, 12);
    s.add(sun);
    const warm = new THREE.PointLight("#ff9a4d", 140, 60);
    warm.position.set(-20, 7, -4);
    const cool = new THREE.PointLight("#4d8bff", 140, 60);
    cool.position.set(20, 7, -4);
    s.add(warm, cool);
    this.lamps = [warm, cool];

    const planks = canvasTexture(512, 512, (g) => {
      for (let y = 0; y < 512; y += 64) {
        for (let x = (y / 64) % 2 ? -128 : 0; x < 512; x += 256) {
          g.fillStyle = `hsl(24 32% ${13 + Math.random() * 6}%)`;
          g.fillRect(x, y, 254, 62);
        }
      }
    });
    planks.wrapS = planks.wrapT = THREE.RepeatWrapping;
    planks.repeat.set(12, 12);
    const floor = (this.floor = new THREE.Mesh(new THREE.PlaneGeometry(160, 160), new THREE.MeshStandardMaterial({ map: planks, roughness: 0.8 })));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -8;
    s.add(floor);
    const rug = (this.rug = new THREE.Mesh(new THREE.CircleGeometry(17, 48), new THREE.MeshStandardMaterial({ color: "#3a2440", roughness: 1 })));
    rug.rotation.x = -Math.PI / 2;
    rug.position.set(0, -7.95, 0);
    s.add(rug);

    this.back = new THREE.Group();
    s.add(this.back);
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(120, 50), new THREE.MeshStandardMaterial({ color: "#1b1d27", roughness: 0.95 }));
    wall.position.y = 15;
    this.back.add(wall);
    // acoustic foam
    const foam = new THREE.BoxGeometry(3.4, 3.4, 0.4);
    const shades = ["#2b2e3b", "#35283f", "#23343d", "#3c2d2a"].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 1 }));
    const places = shades.map(() => []);
    for (let x = -9; x <= 9; x++) {
      for (let y = 0; y < 4; y++) {
        if (Math.abs(x) < 4 && y > 1) continue;
        places[(x * 7 + y * 3 + 90) % 4].push([x * 3.7, y * 3.7 - 3, 0.25]);
      }
    }
    // one draw per colour, however many panels
    const at = new THREE.Matrix4();
    places.forEach((list, shade) => {
      const panels = new THREE.InstancedMesh(foam, shades[shade], list.length);
      list.forEach((p, i) => panels.setMatrixAt(i, at.makeTranslation(...p)));
      this.back.add(panels);
    });
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 3.4),
      new THREE.MeshBasicMaterial({
        transparent: true, toneMapped: false,
        map: canvasTexture(1024, 192, (g) => {
          g.font = `800 112px ${FONT}`;
          g.textAlign = "center";
          g.textBaseline = "middle";
          g.shadowColor = "#ff7a2f";
          g.shadowBlur = 34;
          g.fillStyle = "#ffd9a8";
          for (let i = 0; i < 2; i++) g.fillText("FM-1  ROOM", 512, 100);
        }),
      }));
    sign.position.set(0, 8.6, 0.5);
    this.back.add(sign);
    // four lamps that count the beat
    this.beatLamps = [];
    for (let i = 0; i < 4; i++) {
      const lamp = new THREE.Mesh(new RoundedBoxGeometry(2.2, 0.35, 0.3, 2, 0.12), new THREE.MeshBasicMaterial({ color: "#262932", toneMapped: false }));
      lamp.position.set((i - 1.5) * 2.7, 6.1, 0.5);
      this.back.add(lamp);
      this.beatLamps.push(lamp);
    }

    // a pair of monitors, whose cones move with the master level
    this.speakers = [-1, 1].map((side) => {
      const g = new THREE.Group();
      const cabinet = new THREE.Mesh(new RoundedBoxGeometry(3.4, 5.4, 2.8, 3, 0.2), new THREE.MeshStandardMaterial({ color: "#17181d", roughness: 0.6 }));
      g.add(cabinet);
      const cones = [[-1, 1.15], [1.35, 0.55]].map(([y, r]) => {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.12, 10, 32), new THREE.MeshStandardMaterial({ color: "#555a66", metalness: 0.7, roughness: 0.3 }));
        ring.position.set(0, y, 1.42);
        const cone = new THREE.Mesh(new THREE.CircleGeometry(r * 0.94, 32), new THREE.MeshStandardMaterial({ color: "#2b2d34", roughness: 0.4 }));
        cone.position.set(0, y, 1.41);
        const dome = new THREE.Mesh(new THREE.SphereGeometry(r * 0.3, 20, 12), new THREE.MeshStandardMaterial({ color: "#c9a15a", metalness: 0.6, roughness: 0.35 }));
        dome.position.set(0, y, 1.3);
        dome.scale.z = 0.6;
        g.add(ring, cone, dome);
        return dome;
      });
      g.rotation.y = -side * 0.4;
      s.add(g);
      return { g, cones, side };
    });
  }

  // ------------------------------------------------------------------ layout

  /** Show these deck models and a desk strip for each. */
  setDecks(models, strips) {
    for (const m of this.models) if (!models.includes(m)) { this.scene.remove(m.group); m.dispose(); }
    for (const m of models) if (!this.models.includes(m)) this.scene.add(m.group);
    this.models = models;
    this.mixer.build(strips);
    this.layout();
    this.reframe();
  }

  columns() {
    const n = this.models.length;
    if (this.immersive) return n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4; // within arm's reach
    const { width, height } = this.canvas.getBoundingClientRect();
    const aspect = width / Math.max(1, height - this.insets.top - this.insets.bottom);
    let best = 1, bestScale = 0;
    for (let c = 1; c <= Math.min(4, n); c++) {
      const rows = Math.ceil(n / c);
      // one column (a narrow screen): the clock box sits in front of the desk, not beside it
      const desk = c > 1 ? this.mixer.width + this.clockBox.width + 0.5 : this.mixer.width;
      const w = Math.max(c * (WIDTH + GAP), desk * MIXER_SCALE);
      const h = rows * 3.9 + (c > 1 ? 4.4 : 8.4);
      const scale = Math.min(aspect / w, 1 / h) * (c === 3 && n === 4 ? 0.8 : 1);
      if (scale > bestScale) { bestScale = scale; best = c; }
    }
    return best;
  }

  layout() {
    const n = this.models.length;
    const cols = (this.cols = this.columns());
    const rows = Math.max(1, Math.ceil(n / cols));
    this.furniture.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    this.furniture.clear();
    const wood = new THREE.MeshStandardMaterial({ color: "#6b4a32", roughness: 0.55 });
    const dark = new THREE.MeshStandardMaterial({ color: "#20222a", roughness: 0.7, metalness: 0.3 });
    const slab = (w, d, x, y, z, material = wood) => {
      const m = new THREE.Mesh(new RoundedBoxGeometry(w, 0.3, d, 2, 0.08), material);
      m.position.set(x, y, z);
      this.furniture.add(m);
    };
    const leg = (x, z, top) => {
      const h = top - this.floorY;
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.35, h, 0.35), dark);
      m.position.set(x, this.floorY + h / 2, z);
      this.furniture.add(m);
    };
    const deskWidth = cols * (WIDTH + GAP) + 0.8;
    this.models.forEach((model, i) => {
      const row = Math.floor(i / cols);
      const inRow = Math.min(cols, n - row * cols);
      const level = rows - 1 - row; // deck 1 reads first: top left, at the back
      model.group.position.set((i % cols - (inRow - 1) / 2) * (WIDTH + GAP), level * ROW_Y + 0.55, -level * ROW_Z);
      model.group.rotation.set(TILT, 0, 0);
    });
    for (let level = 0; level < rows; level++) {
      const y = level * ROW_Y - 0.58, z = -level * ROW_Z;
      slab(deskWidth, 4.25, 0, y, z);
      for (const x of [-1, 1]) leg(x * (deskWidth / 2 - 0.4), z - 1.4, y);
    }
    // the desk and, beside it or in front of it, the clock box
    const mw = this.mixer.width * MIXER_SCALE, cw = this.clockBox.width * MIXER_SCALE;
    const beside = cols > 1;
    const total = beside ? mw + 0.4 + cw : Math.max(mw, cw);
    const mixerX = beside ? -total / 2 + mw / 2 : 0;
    const clockZ = beside ? 4.75 : 4.75 + CLOCK_DEPTH * MIXER_SCALE + 0.3;
    this.mixer.group.position.set(mixerX, -0.55, 4.75);
    this.clockBox.group.position.set(beside ? total / 2 - cw / 2 : 0, -0.55 - (beside ? 0 : 0.5), clockZ);
    slab(total + 0.7, 5.1, 0, -1.4, 4.75, dark);
    if (!beside) slab(cw + 0.7, 5.1, 0, -1.9, clockZ, dark);
    for (const x of [-1, 1]) leg(x * (total / 2), 6.6, -1.4);
    this.deskFront = clockZ + (CLOCK_DEPTH * MIXER_SCALE) / 2;
    this.cables.build(this.models, this.mixer, beside ? cw + 0.5 : 0);
    const half = (this.halfWidth = Math.max(deskWidth, total) / 2);
    this.back.position.z = -rows * ROW_Z - 4;
    for (const sp of this.speakers) {
      sp.g.position.set(sp.side * (half + 3.4), (rows - 1) * ROW_Y * 0.5 + 0.8, -(rows - 1) * ROW_Z * 0.5 - 1);
    }
  }

  // ------------------------------------------------------------------ in a headset

  /**
   * Rearrange for VR (floor under your feet, desks within reach) or back for the screen.
   * `metres`: the size of a room unit in the headset. Light and fog are reckoned in the
   * viewer's space, so a viewer scaled up needs them scaled down.
   */
  setImmersive(on, floorY = -8, metres = 1) {
    const k = on ? metres : 1;
    for (const lamp of this.lamps) { lamp.intensity = 140 * k * k; lamp.distance = 60 * k; }
    this.scene.fog.near = 55 * k;
    this.scene.fog.far = 120 * k;
    this.immersive = on;
    this.floorY = on ? floorY : -8;
    this.floor.position.y = this.floorY;
    this.rug.position.y = this.floorY + 0.05;
    const standalone = on && /OculusBrowser|Quest|Pico|Mobile VR/i.test(navigator.userAgent);
    for (const sp of this.speakers) sp.g.visible = !standalone;
    this.layout();
    if (!on) { this.cam = null; this.resize(); }
  }

  /** The front of the desk and clock, in room units. */
  frontEdge() { return this.deskFront || 4.75 + (6.1 * MIXER_SCALE) / 2; }
  bounds() { return { halfWidth: this.halfWidth || 8, frontEdge: this.frontEdge() }; }

  targets() {
    const targets = [...this.mixer.interactive, ...this.clockBox.interactive];
    for (const m of this.models) targets.push(...m.interactive);
    return targets;
  }

  // ------------------------------------------------------------------ camera

  resize() {
    const { width, height } = this.canvas.getBoundingClientRect();
    if (!width || !height || this.immersive) return;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, this.touch ? 1.6 : 2));
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    if (this.models.length && this.columns() !== this.cols) this.layout();
    this.reframe();
  }

  setInsets(insets) { this.insets = insets; this.resize(); }

  setView(view) {
    this.view = view;
    this.orbit = { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 };
    this.reframe();
  }

  corners(group, w, d) {
    group.updateMatrixWorld(true);
    return [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => new THREE.Vector3((a * w) / 2, 0.3, (b * d) / 2).applyMatrix4(group.matrixWorld));
  }

  /** Work out where the camera should sit for the current view. */
  reframe() {
    if (!this.models.length) return;
    let points = [], pitch = 0.86;
    const model = this.view.type === "deck" && this.models.find((m) => m.index === this.view.index);
    if (model) {
      points = this.corners(model.group, WIDTH, DEPTH);
      pitch = Math.PI / 2 - TILT - 0.1;
    } else if (this.view.type === "mixer") {
      points = this.corners(this.mixer.group, this.mixer.width, 6.1);
      pitch = Math.PI / 2 - MIXER_TILT - 0.12;
    } else if (this.view.type === "clock") {
      points = this.corners(this.clockBox.group, this.clockBox.width, CLOCK_DEPTH);
      pitch = Math.PI / 2 - MIXER_TILT - 0.12;
    } else {
      for (const m of this.models) points.push(...this.corners(m.group, WIDTH, DEPTH));
      points.push(...this.corners(this.mixer.group, this.mixer.width, 6.1));
      points.push(...this.corners(this.clockBox.group, this.clockBox.width, CLOCK_DEPTH));
    }
    const { width, height } = this.canvas.getBoundingClientRect();
    if (!width || !height) return;
    // the part of the window the panels leave free, in clip coordinates
    const top = 1 - (2 * this.insets.top) / height, bottom = -1 + (2 * this.insets.bottom) / height;
    const probe = this.camera.clone();
    const target = new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3());
    let dist = 30;
    const v = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3();
    for (let i = 0; i < 12; i++) {
      this.place(probe, target, 0, pitch, dist);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of points) {
        v.copy(p).project(probe);
        x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x);
        y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
      }
      const scale = Math.max((x1 - x0) / 1.94, (y1 - y0) / Math.max(0.3, top - bottom - 0.04));
      const half = Math.tan((probe.fov * Math.PI) / 360) * dist;
      right.setFromMatrixColumn(probe.matrixWorld, 0);
      up.setFromMatrixColumn(probe.matrixWorld, 1);
      target.addScaledVector(right, ((x0 + x1) / 2) * half * probe.aspect);
      target.addScaledVector(up, ((y0 + y1) / 2 - (top + bottom) / 2) * half);
      dist = Math.max(4, dist * scale);
    }
    this.goal = { target, yaw: 0, pitch, dist };
  }

  place(camera, target, yaw, pitch, dist) {
    camera.position.set(
      target.x + dist * Math.sin(yaw) * Math.cos(pitch),
      target.y + dist * Math.sin(pitch),
      target.z + dist * Math.cos(yaw) * Math.cos(pitch));
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
  }

  moveCamera(dt) {
    const { goal, orbit } = this;
    const want = {
      target: goal.target.clone(),
      yaw: goal.yaw + orbit.yaw,
      pitch: clamp(goal.pitch + orbit.pitch, 0.2, 1.52),
      dist: goal.dist * orbit.zoom,
    };
    want.target.x += orbit.panX;
    want.target.y += orbit.panY;
    if (!this.cam) this.cam = { ...want, target: want.target.clone(), dist: want.dist * 1.5 };
    this.moving = this.cam.target.distanceToSquared(want.target) > 1e-4 || Math.abs(this.cam.yaw - want.yaw) > 1e-3
      || Math.abs(this.cam.pitch - want.pitch) > 1e-3 || Math.abs(this.cam.dist - want.dist) > 1e-2;
    const k = 1 - Math.exp(-dt * 9);
    this.cam.target.lerp(want.target, k);
    for (const key of ["yaw", "pitch", "dist"]) this.cam[key] += (want[key] - this.cam[key]) * k;
    this.place(this.camera, this.cam.target, this.cam.yaw, this.cam.pitch, this.cam.dist);
  }

  // ------------------------------------------------------------------ a frame

  /** For 3D sound: where each FM-1 is, and where the viewer is and looks. */
  soundScene() {
    const camera = this.camera;
    camera.updateMatrixWorld();
    const at = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    const forward = new THREE.Vector3(0, 0, -1).transformDirection(camera.matrixWorld);
    const up = new THREE.Vector3(0, 1, 0).transformDirection(camera.matrixWorld);
    return {
      sources: this.models.map((m) => [m.index, [m.group.position.x, m.group.position.y + 0.4, m.group.position.z]]),
      at: at.toArray(), forward: forward.toArray(), up: up.toArray(),
    };
  }

  /** Is anything moving that deserves a smooth picture? (Otherwise half as often will do.) */
  busy() {
    return this.moving || this.pointers.size > 0 || performance.now() - this.lastInput < 700 || this.cables.pulled !== this.cables.target;
  }

  frame(dt, { level = 0, beat = null, bounce = null, clock = null } = {}) {
    if (clock) this.clockBox.update({ ...clock, beat });
    this.cables.update(dt);
    // unplugged, each FM-1 shakes with its own little speaker
    for (const m of this.models) m.group.scale.setScalar(1 + (bounce?.get(m.index) || 0) * 0.035);
    if (!this.immersive) this.moveCamera(dt); // in VR your head is the camera
    for (const sp of this.speakers) for (const c of sp.cones) c.position.z = 1.3 + Math.min(0.28, level * 0.4);
    this.beatLamps.forEach((lamp, i) => {
      const on = beat?.running && beat.beat === i + 1;
      lamp.material.color.set("#262932");
      if (on) lamp.material.color.lerp(i ? LAMP_BEAT : LAMP_BAR, 1 - beat.phase * 0.85);
    });
    this.renderer.render(this.scene, this.camera);
  }

  // ------------------------------------------------------------------ pointers

  pick(event) {
    const r = this.canvas.getBoundingClientRect();
    const at = new THREE.Vector2(((event.clientX - r.left) / r.width) * 2 - 1, 1 - ((event.clientY - r.top) / r.height) * 2);
    this.raycaster.setFromCamera(at, this.camera);
    const hits = this.raycaster.intersectObjects(this.targets(), false);
    if (!hits.length) return null;
    // a knob's generous grab area wins over the body just in front of it
    const solid = hits.find((h) => !["body", "desk", "clock"].includes(h.object.userData.control.kind));
    const hit = solid && solid.distance < hits[0].distance + 0.6 ? solid : hits[0];
    return hit.object.userData.control;
  }

  screenPoint(local) {
    const r = this.canvas.getBoundingClientRect();
    const v = local.clone().applyMatrix4(this.mixer.group.matrixWorld).project(this.camera);
    return [((v.x + 1) / 2) * r.width, ((1 - v.y) / 2) * r.height];
  }

  press(model, id, down) {
    this.hooks.key(model.index, id, down);
  }

  /** The knobs and faders under a pointer right now. */
  holding() {
    return [...this.pointers.values()].filter((p) => TURNING.includes(p.mode) || p.mode === "fader").map((p) => p.hit);
  }

  releaseLatched() {
    for (const [name, model] of this.latched) this.press(model, Number(name.split(":")[1]), false);
    this.latched.clear();
  }

  listen() {
    const c = this.canvas;
    c.addEventListener("contextmenu", (e) => e.preventDefault());
    c.addEventListener("pointerdown", (e) => this.down(e));
    c.addEventListener("pointermove", (e) => this.move(e));
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) c.addEventListener(type, (e) => this.up(e, type !== "pointerup"));
    c.addEventListener("pointerleave", () => this.hooks.hover(null));
    c.addEventListener("wheel", (e) => this.scroll(e), { passive: false });
    c.addEventListener("dblclick", (e) => {
      const hit = this.pick(e);
      if (hit?.param) params.reset(hit.param);
      else if (hit?.kind === "tempo") this.hooks.clockAction("reset");
      else if (hit?.kind === "clock") this.hooks.focus({ type: "clock" });
      else if (hit?.kind === "body") this.hooks.focus({ type: "deck", index: hit.deck });
      else if (hit?.kind === "desk") this.hooks.focus({ type: "mixer" });
      else if (!hit) this.hooks.focus({ type: "room" });
    });
  }

  down(e) {
    e.preventDefault();
    this.lastInput = performance.now();
    this.canvas.setPointerCapture(e.pointerId);
    this.hooks.hover(null);
    const hit = this.pick(e);
    const p = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t: performance.now(), hit, mode: "camera", acc: 0 };
    this.pointers.set(e.pointerId, p);
    if (hit?.param && this.hooks.learn(hit.param)) { p.mode = "none"; return; }
    // in a jam, whoever touches a knob first has it
    if (hit && (TURNING.includes(hit.kind) || hit.kind === "fader") && !this.hooks.touch(hit)) { p.mode = "none"; return; }
    const secondary = e.button === 2 || e.shiftKey;
    if (e.button === 1) return;
    if (hit?.kind === "key") {
      p.mode = "key";
      const name = `${hit.deck}:${hit.id}`;
      if (this.latched.has(name)) { this.latched.delete(name); this.press(hit.model, hit.id, false); p.mode = "none"; }
      else {
        this.press(hit.model, hit.id, true);
        if (secondary || this.latchMode) { this.latched.set(name, hit.model); p.mode = "none"; }
      }
    } else if (hit?.kind === "tempo") p.mode = "tempo";
    else if (hit?.kind === "action") {
      this.hooks.clockAction(hit.action);
      p.mode = "none";
    } else if (hit?.kind === "enc") p.mode = "enc";
    else if (hit?.kind === "pot") p.mode = "pot";
    else if (hit?.kind === "knob" || hit?.kind === "fader") {
      p.mode = hit.kind;
      p.u = toUnit(hit.param, params.get(hit.param));
    } else if (hit?.kind === "toggle") {
      params.set(hit.param, params.get(hit.param) ? 0 : 1);
      p.mode = "none";
    } else if (e.button === 2) p.mode = "pan";
  }

  move(e) {
    const p = this.pointers.get(e.pointerId);
    this.lastInput = performance.now();
    if (!p) {
      if (e.pointerType === "mouse" && !this.hovering) {
        // looking for what is under the mouse costs: once a frame is plenty
        this.hovering = requestAnimationFrame(() => {
        this.hovering = 0;
        const hit = this.pick(e);
        this.canvas.style.cursor = !hit || ["body", "desk", "clock"].includes(hit.kind) ? "grab"
          : TURNING.includes(hit.kind) || hit.kind === "fader" ? "ns-resize" : "pointer";
        this.hooks.hover(hit, e.clientX, e.clientY);
        });
      }
      return;
    }
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    const turn = dx - dy; // up or right turns clockwise
    const { hit } = p;
    if (TURNING.includes(p.mode)) {
      this.turnControl(p, hit, turn);
      if (p.mode === "knob") this.hooks.value(hit.param, e.clientX, e.clientY);
      return;
    }
    if (p.mode === "key" && hit.note) {
      const over = this.pick(e);
      if (over?.note && over.deck === hit.deck && over.id !== hit.id) {
        this.press(hit.model, hit.id, false);
        this.press(over.model, over.id, true);
        p.hit = over;
      }
    } else if (p.mode === "fader") {
      const [a, b] = hit.ends.map((v) => this.screenPoint(v));
      const vx = b[0] - a[0], vy = b[1] - a[1];
      p.u = clamp(p.u + (dx * vx + dy * vy) / Math.max(1, vx * vx + vy * vy), 0, 1);
      params.set(hit.param, fromUnit(hit.param, p.u));
      this.hooks.value(hit.param, e.clientX, e.clientY);
    } else if (p.mode === "camera" || p.mode === "pan") {
      const others = [...this.pointers.values()].filter((o) => o !== p && o.mode === "camera");
      if (others.length) { // two fingers: pinch to zoom, drag to move
        const o = others[0];
        const before = Math.hypot(p.x - dx - o.x, p.y - dy - o.y), after = Math.hypot(p.x - o.x, p.y - o.y);
        if (before > 10 && after > 10) this.orbit.zoom = clamp(this.orbit.zoom * (before / after), 0.3, 2);
        this.pan(dx / 2, dy / 2);
      } else if (p.mode === "pan") this.pan(dx, dy);
      else if (Math.hypot(p.x - p.x0, p.y - p.y0) > 6) {
        this.orbit.yaw = clamp(this.orbit.yaw - dx * 0.005, -1.1, 1.1);
        this.orbit.pitch = clamp(this.orbit.pitch + dy * 0.004, -0.75, 0.7);
      }
    }
  }

  /** Turn the knob being held by `turn` (about a pixel of mouse travel each). */
  turnControl(p, hit, turn) {
    if (p.mode === "tempo") {
      p.acc += turn;
      const steps = Math.trunc(p.acc / 6);
      if (steps) { p.acc -= steps * 6; this.hooks.tempo(steps); }
    } else if (p.mode === "enc") {
      p.acc += turn;
      const clicks = Math.trunc(p.acc / 10);
      if (clicks) { p.acc -= clicks * 10; this.hooks.enc(hit.deck, hit.enc, clicks); }
    } else if (p.mode === "pot") this.hooks.pot(hit.deck, turn * 5);
    else {
      p.u = clamp(p.u + turn / 170, 0, 1);
      params.set(hit.param, fromUnit(hit.param, p.u));
    }
  }

  pan(dx, dy) {
    const k = (this.goal.dist * this.orbit.zoom) / 900;
    this.orbit.panX -= dx * k;
    this.orbit.panY += dy * k;
  }

  up(e, cancelled) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    this.pointers.delete(e.pointerId);
    if (p.mode === "key") this.press(p.hit.model, p.hit.id, false);
    this.hooks.value(null);
    if (cancelled || p.mode !== "camera") return;
    // a tap, not a drag
    if (Math.hypot(p.x - p.x0, p.y - p.y0) < 8 && performance.now() - p.t < 400) {
      if (p.hit?.kind === "screen") this.hooks.screen(p.hit.deck);
      else if (p.hit?.kind === "body" && this.touch && this.view.type === "room") this.hooks.focus({ type: "deck", index: p.hit.deck });
      else if (p.hit?.kind === "desk" && this.touch && this.view.type === "room") this.hooks.focus({ type: "mixer" });
      else if (p.hit?.kind === "clock" && this.touch && this.view.type === "room") this.hooks.focus({ type: "clock" });
    }
  }

  scroll(e) {
    e.preventDefault();
    this.lastInput = performance.now();
    const hit = this.pick(e);
    const delta = e.deltaY * (e.deltaMode === 1 ? 33 : 1);
    if (hit && (TURNING.includes(hit.kind) || hit.kind === "fader")) {
      this.wheel += delta;
      const steps = -Math.trunc(this.wheel / 50);
      if (!steps) return;
      this.wheel += steps * 50;
      if (hit.kind === "tempo") { if (this.hooks.touch(hit)) this.hooks.tempo(clamp(steps, -4, 4)); }
      else if (hit.kind === "enc") this.hooks.enc(hit.deck, hit.enc, clamp(steps, -4, 4));
      else if (hit.kind === "pot") this.hooks.pot(hit.deck, steps * 40);
      else {
        const d = definition(hit.param);
        if (d.step) params.set(hit.param, params.get(hit.param) + Math.sign(steps) * d.step);
        else params.set(hit.param, fromUnit(hit.param, toUnit(hit.param, params.get(hit.param)) + steps * 0.025));
        this.hooks.value(hit.param, e.clientX, e.clientY, true);
      }
    } else this.orbit.zoom = clamp(this.orbit.zoom * Math.exp(delta * 0.001), 0.3, 2);
  }
}
