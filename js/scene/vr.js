// The room in a VR headset (WebXR). Controllers point and pull the trigger, tap keys with
// their tips, and move you about; tracked hands pinch to point and play keys with a fingertip.
import * as THREE from "three";
import { VRPanel } from "./vr-panel.js";
import { params, toUnit, fromUnit } from "../params.js";

// metres per room unit: an FM-1 comes out about 42 cm wide, a little over life size, so
// that its keys are comfortable to hit
export const METRES = 0.065;
const DESK_HEIGHT = 0.86;   // metres from your floor to the front desk
const TIP = 0.12;           // touching distance, room units (about 8 mm)
const KNOBS = ["enc", "pot", "knob", "tempo"];

export class VR {
  static async supported() {
    try { return !!(await navigator.xr?.isSessionSupported("immersive-vr")); } catch { return false; }
  }

  constructor(room, app) {
    this.room = room;
    this.app = app;
    this.session = null;
    this.rig = new THREE.Group();
    this.raycaster = new THREE.Raycaster();
    this.panel = new VRPanel(app);
    this.panelTimer = 0;
    this.hands = [];
    const { xr } = room.renderer;
    xr.enabled = true;
    for (let i = 0; i < 2; i++) this.hands.push(this.makeHand(xr, i));
  }

  get active() { return !!this.session; }

  makeHand(xr, i) {
    const ray = xr.getController(i), skeleton = xr.getHand(i);
    const hand = { i, ray, skeleton, source: null, grab: null, grip: null, touch: null, buttons: [], turned: false };
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]),
      new THREE.LineBasicMaterial({ color: "#f2a33a", transparent: true, opacity: 0.7, fog: false }));
    line.frustumCulled = false;
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), new THREE.MeshBasicMaterial({ color: "#ffffff", depthTest: false, fog: false }));
    dot.renderOrder = 10;
    // the controller as you see it: a stub with a tip to tap keys with
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.017, 0.09, 12), new THREE.MeshStandardMaterial({ color: "#2b2e38", roughness: 0.4 }));
    handle.rotation.x = Math.PI / 2;
    handle.position.z = 0.045;
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.008, 12, 10), new THREE.MeshBasicMaterial({ color: "#f2a33a", fog: false }));
    tip.position.z = -0.012;
    ray.add(line, handle, tip);
    Object.assign(hand, { line, dot, handle, tip, joints: new Map() });
    ray.addEventListener("connected", ({ data }) => { hand.source = data; handle.visible = tip.visible = !data.hand; });
    ray.addEventListener("disconnected", () => { this.letGo(hand); this.untouch(hand); hand.source = null; });
    ray.addEventListener("selectstart", () => this.selectStart(hand));
    ray.addEventListener("selectend", () => this.letGo(hand));
    ray.addEventListener("squeezestart", () => { hand.grip = ray.position.clone(); });
    ray.addEventListener("squeezeend", () => { hand.grip = null; });
    return hand;
  }

  async enter() {
    if (this.session) return;
    const session = await navigator.xr.requestSession("immersive-vr", { requiredFeatures: ["local-floor"], optionalFeatures: ["bounded-floor", "hand-tracking"] });
    const { renderer, camera, scene } = this.room;
    renderer.xr.setReferenceSpaceType("local-floor");
    renderer.xr.setFramebufferScaleFactor(1);
    this.session = session;
    this.saved = { position: camera.position.clone(), quaternion: camera.quaternion.clone(), near: camera.near, far: camera.far };
    camera.near = 0.02;  // metres: your hands come close
    camera.far = 40;
    camera.position.set(0, 0, 0);
    camera.quaternion.identity();
    this.rig.add(camera, ...this.hands.flatMap((h) => [h.ray, h.skeleton]));
    scene.add(this.rig, this.panel.mesh, ...this.hands.map((h) => h.dot));
    session.addEventListener("end", () => this.ended());
    this.room.setImmersive(true, -DESK_HEIGHT / METRES, METRES);
    this.recentre();
    this.centred = false; // again once the headset says where your head is
    this.panel.mesh.visible = true;
    await renderer.xr.setSession(session);
    renderer.xr.setFoveation?.(0.6);
    this.app.entered?.();
  }

  leave() { this.session?.end(); }

  ended() {
    for (const h of this.hands) { this.letGo(h); this.untouch(h); h.grip = null; }
    const { camera, scene } = this.room;
    this.rig.remove(camera);
    scene.remove(this.rig, this.panel.mesh, ...this.hands.map((h) => h.dot));
    Object.assign(camera, { near: this.saved.near, far: this.saved.far });
    camera.position.copy(this.saved.position);
    camera.quaternion.copy(this.saved.quaternion);
    this.session = null;
    this.room.setImmersive(false);
    this.app.left?.();
  }

  /** Stand just in front of the desk, facing it, wherever you are in your own room. */
  recentre() {
    const front = this.room.frontEdge();
    this.rig.scale.setScalar(1 / METRES);
    this.rig.rotation.set(0, 0, 0);
    this.rig.position.set(0, -DESK_HEIGHT / METRES, front + 0.32 / METRES);
    // take your own offset from the middle of your play space out again
    // (the camera, a child of the rig, carries the head's position in metres)
    const head = this.room.camera.position;
    if (this.session && Number.isFinite(head.x) && head.lengthSq() < 100) {
      this.rig.position.x -= head.x / METRES;
      this.rig.position.z -= head.z / METRES;
    }
    this.rig.updateMatrixWorld(true);
    this.placePanel();
  }

  /** Above and behind the desk, to the right, turned towards you. */
  placePanel() {
    const { halfWidth, frontEdge } = this.room.bounds();
    const m = this.panel.mesh;
    m.position.set(halfWidth + 2.6, 4.4, frontEdge - 5);
    m.lookAt(new THREE.Vector3(0, this.rig.position.y + 1.45 / METRES, frontEdge + 0.35 / METRES));
  }

  // ------------------------------------------------------------------ pointing

  cast(hand) {
    const origin = new THREE.Vector3().setFromMatrixPosition(hand.ray.matrixWorld);
    const direction = new THREE.Vector3(0, 0, -1).transformDirection(hand.ray.matrixWorld);
    this.raycaster.set(origin, direction);
    const targets = this.room.targets();
    if (this.panel.mesh.visible) targets.push(this.panel.mesh);
    const hits = this.raycaster.intersectObjects(targets, false);
    if (!hits.length) return null;
    const solid = hits.find((h) => !["body", "desk", "clock"].includes(h.object.userData.control.kind));
    const hit = solid && solid.distance < hits[0].distance + 0.6 ? solid : hits[0];
    return { control: hit.object.userData.control, point: hit.point, uv: hit.uv, distance: hit.distance };
  }

  pulse(hand, strength = 0.35, ms = 18) {
    hand.source?.gamepad?.hapticActuators?.[0]?.pulse?.(strength, ms);
  }

  roll(hand) { return new THREE.Euler().setFromQuaternion(hand.ray.quaternion, "YXZ").z; }

  selectStart(hand) {
    if (!this.active || hand.touch || (hand.source?.hand && hand.near)) return; // a finger at the keys is playing them
    const hit = this.cast(hand);
    if (!hit) return;
    const c = hit.control;
    if (c.kind === "panel") { if (c.panel.click(hit.uv)) this.pulse(hand); return; }
    if (c.param && this.room.hooks.learn(c.param)) return;
    if ((KNOBS.includes(c.kind) || c.kind === "fader") && !this.room.hooks.touch(c)) return;
    this.pulse(hand);
    if (c.kind === "key") {
      const name = `${c.deck}:${c.id}`;
      if (this.room.latched.has(name)) { this.room.latched.delete(name); this.room.press(c.model, c.id, false); return; }
      this.room.press(c.model, c.id, true);
      if (this.room.latchMode) this.room.latched.set(name, c.model);
      else hand.grab = { control: c, mode: "key" };
    } else if (KNOBS.includes(c.kind)) {
      hand.grab = { control: c, mode: c.kind, acc: 0, y: hand.ray.position.y, roll: this.roll(hand), u: c.param ? toUnit(c.param, params.get(c.param)) : 0 };
    } else if (c.kind === "fader") {
      const at = this.alongFader(hand, c);
      if (at !== null) hand.grab = { control: c, mode: "fader", from: at, u: toUnit(c.param, params.get(c.param)) };
    } else if (c.kind === "toggle") params.set(c.param, params.get(c.param) ? 0 : 1);
    else if (c.kind === "action") this.room.hooks.clockAction(c.action);
    else if (c.deck !== undefined) {
      this.app.select(c.deck);
      if (c.kind === "screen" && this.app.empty(c.deck)) { this.panel.page = "firmware"; this.panel.mesh.visible = true; }
      this.panel.draw();
    }
  }

  letGo(hand) {
    const g = hand.grab;
    if (!g) return;
    if (g.mode === "key") this.room.press(g.control.model, g.control.id, false);
    hand.grab = null;
  }

  /** Where the ray meets a fader's travel: 0 at the bottom, 1 at the top. */
  alongFader(hand, control) {
    const matrix = this.room.mixer.group.matrixWorld;
    const [a, b] = control.ends.map((v) => v.clone().applyMatrix4(matrix));
    const up = new THREE.Vector3(0, 1, 0).transformDirection(matrix);
    this.cast(hand); // aims the raycaster
    const at = this.raycaster.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(up, a), new THREE.Vector3());
    if (!at) return null;
    const travel = b.sub(a);
    return at.sub(a).dot(travel) / travel.lengthSq();
  }

  drag(hand) {
    const g = hand.grab, c = g.control;
    if (g.mode === "key") {
      if (!c.note) return;
      const over = this.cast(hand)?.control;
      if (over?.note && (over.deck !== c.deck || over.id !== c.id)) {
        this.room.press(c.model, c.id, false);
        this.room.press(over.model, over.id, true);
        g.control = over;
        this.pulse(hand, 0.2, 10);
      }
    } else if (g.mode === "fader") {
      const at = this.alongFader(hand, c);
      if (at !== null) params.set(c.param, fromUnit(c.param, g.u + at - g.from));
    } else {
      // raise the hand, or twist the wrist clockwise, to turn up
      const y = hand.ray.position.y, roll = this.roll(hand);
      let twist = g.roll - roll;
      if (Math.abs(twist) > Math.PI) twist = 0;
      const turn = (y - g.y) * 800 + twist * 110;
      g.y = y;
      g.roll = roll;
      this.room.turnControl(g, c, turn);
    }
  }

  // ------------------------------------------------------------------ touching

  tipOf(hand, out) {
    if (!hand.source) return null;
    if (hand.source.hand) {
      const joint = hand.skeleton.joints?.["index-finger-tip"];
      return joint?.visible === false || !joint ? null : out.setFromMatrixPosition(joint.matrixWorld);
    }
    return out.setFromMatrixPosition(hand.tip.matrixWorld);
  }

  untouch(hand) {
    if (!hand.touch) return;
    const { model, id, latched } = hand.touch;
    if (!latched) this.room.press(model, id, false);
    hand.touch = null;
  }

  /** Keys and buttons pressed by pushing the tip into them. */
  touch(hand) {
    const tip = this.tipOf(hand, (this.scratch ??= new THREE.Vector3()));
    hand.near = false;
    if (!tip || hand.grab || hand.grip) { this.untouch(hand); return; }
    let found = null;
    const local = new THREE.Vector3();
    for (const model of this.room.models) {
      local.copy(tip);
      model.group.worldToLocal(local);
      const area = model.reach(local, TIP);
      if (area.near) hand.near = true;
      if (area.id !== null) { found = { model, id: area.id, depth: area.depth }; break; }
    }
    const held = hand.touch;
    if (held && found && found.model === held.model && found.id === held.id) return;
    // a held key lets go only once the tip is clearly above it, or off it
    if (held) {
      local.copy(tip);
      held.model.group.worldToLocal(local);
      const still = held.model.reach(local, TIP * 2.2);
      if (still.id === held.id) return;
      this.untouch(hand);
    }
    // only a push from above counts, not a hand passing under the desk
    if (!found || found.depth < -0.7) return;
    const name = `${found.model.index}:${found.id}`;
    if (this.room.latched.has(name)) { this.room.latched.delete(name); this.room.press(found.model, found.id, false); hand.touch = { ...found, latched: true }; }
    else {
      this.room.press(found.model, found.id, true);
      const latched = this.room.latchMode;
      if (latched) this.room.latched.set(name, found.model);
      hand.touch = { ...found, latched };
    }
    this.pulse(hand, 0.5, 20);
  }

  // ------------------------------------------------------------------ every frame

  /** Thumbsticks move and turn you; A / X plays, B / Y shows or hides the panel. */
  sticks(hand, dt) {
    const pad = hand.source?.gamepad;
    if (!pad) return;
    const pressed = (i) => !!pad.buttons[i]?.pressed;
    const went = (i) => pressed(i) && !hand.buttons[i];
    if (went(4)) this.app.transport.toggle();
    if (went(5)) this.panel.mesh.visible = !this.panel.mesh.visible;
    hand.buttons = pad.buttons.map((b) => b.pressed);
    const x = pad.axes[2] || 0, y = pad.axes[3] || 0;
    const head = this.room.renderer.xr.getCamera();
    if (hand.source.handedness === "left") {
      if (Math.abs(y) > 0.3) this.rig.position.y -= (y * dt * 0.5) / METRES; // push up to rise
      return;
    }
    if (Math.abs(x) > 0.7 && !hand.turned) { // turn in steps, around your head
      const angle = -Math.sign(x) * (Math.PI / 6);
      const about = head.getWorldPosition(new THREE.Vector3());
      this.rig.position.sub(about).applyAxisAngle(new THREE.Vector3(0, 1, 0), angle).add(about);
      this.rig.rotation.y += angle;
      hand.turned = true;
    } else if (Math.abs(x) < 0.3) hand.turned = false;
    if (Math.abs(y) > 0.3) {
      const forward = head.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
      this.rig.position.addScaledVector(forward, (-y * dt * 0.7) / METRES);
    }
  }

  update(dt) {
    if (!this.active) return;
    if (!this.centred && this.room.camera.position.y > 0.3) { this.centred = true; this.recentre(); }
    for (const hand of this.hands) {
      if (!hand.source) { hand.line.visible = hand.dot.visible = false; continue; }
      if (hand.source.hand) this.drawHand(hand);
      if (hand.grip) { // drag the room by the grip
        const moved = hand.ray.position.clone().sub(hand.grip).applyQuaternion(this.rig.quaternion).multiplyScalar(1 / METRES);
        this.rig.position.sub(moved);
        hand.grip.copy(hand.ray.position);
      }
      this.sticks(hand, dt);
      this.rig.updateMatrixWorld(true);
      this.touch(hand);
      if (hand.grab) this.drag(hand);
      const hit = hand.touch || hand.near ? null : this.cast(hand);
      hand.line.visible = !hand.touch && !hand.near;
      hand.line.scale.z = hit ? hit.distance * METRES : 1.5;
      hand.dot.visible = !!hit;
      if (hit) hand.dot.position.copy(hit.point);
      hand.over = hit?.control.kind === "panel" ? hit.uv : null;
    }
    const pointed = this.hands.find((h) => h.over)?.over;
    this.panel.point(pointed || null);
    if ((this.panelTimer += dt) > 0.25) { this.panelTimer = 0; this.panel.draw(); }
  }

  /** Dots on the joints of a tracked hand. */
  drawHand(hand) {
    for (const [name, joint] of Object.entries(hand.skeleton.joints || {})) {
      if (hand.joints.get(name) === joint) continue;
      const tip = name === "index-finger-tip";
      joint.add(new THREE.Mesh(
        (this.jointGeometry ??= new THREE.SphereGeometry(0.007, 8, 6)),
        new THREE.MeshBasicMaterial({ color: tip ? "#f2a33a" : "#c9cdd8", fog: false })));
      hand.joints.set(name, joint);
    }
  }
}
