// A cable from each FM-1 to the desk. Pulled out, the plugs dangle off its sides.
import * as THREE from "three";
import { DECK_COLOURS } from "../params.js";
import { DEPTH } from "./fm1.js";

const rubber = new THREE.MeshStandardMaterial({ color: "#111216", roughness: 0.75 });
const metal = new THREE.MeshStandardMaterial({ color: "#cfd3da", roughness: 0.25, metalness: 0.9 });
const shaft = new THREE.CylinderGeometry(0.06, 0.06, 0.42, 10);
const grip = new THREE.CylinderGeometry(0.13, 0.13, 0.46, 12);
const ease = (t) => t * t * (3 - 2 * t);

export class Cables {
  constructor() {
    this.group = new THREE.Group();
    this.list = [];
    this.pulled = 0;  // 0 plugged in .. 1 out
    this.target = 0;
  }

  /** New FM-1s or a new arrangement. `mixer`: the Mixer3D, placed already. */
  /** `taken`: room used up on the desk's right (the clock box), which pulled cables clear. */
  build(models, mixer, taken = 0) {
    for (const c of this.list) { c.tube.geometry.dispose(); c.grip.material.dispose(); }
    this.group.clear();
    mixer.group.updateMatrixWorld(true);
    const local = (x, y, z) => mixer.group.localToWorld(new THREE.Vector3(x, y, z));
    const half = mixer.width / 2;
    this.list = models.map((model, n) => {
      model.group.updateMatrixWorld(true);
      // the left half of the cables fall off the left of the desk, the rest off the right
      const hand = n < models.length / 2 ? -1 : 1;
      const rank = hand < 0 ? n : models.length - 1 - n;
      const side = (n - (models.length - 1) / 2) * 1.15; // the deck's strip on the desk
      const jack = model.group.localToWorld(new THREE.Vector3(side > 0 ? 1.2 : -1.2, 0.02, -DEPTH / 2 + 0.05));
      const cable = {
        jack,
        in: local(side - 1.15, 0.06, -3.55), // the back edge, clear of the names
        corner: local(hand * (half + 0.25 + (hand > 0 ? taken / 0.8 : 0)), hand > 0 && taken ? 0.9 : 0.35, -3.1),
        out: local(hand * (half + 0.8 + (rank % 3) * 0.45 + (hand > 0 ? taken / 0.8 : 0)), -1.3 - (rank % 4) * 0.4, -1.4 + (rank % 4) * 1.1),
        tube: new THREE.Mesh(new THREE.BufferGeometry(), rubber),
        plug: new THREE.Group(),
        grip: new THREE.Mesh(grip, new THREE.MeshStandardMaterial({ color: DECK_COLOURS[model.index], roughness: 0.4 })),
      };
      const tip = new THREE.Mesh(shaft, metal);
      tip.position.y = 0.4;
      cable.plug.add(cable.grip, tip);
      this.group.add(cable.tube, cable.plug);
      return cable;
    });
    for (const c of this.list) this.shape(c);
  }

  shape(c) {
    const t = ease(this.pulled);
    const end = c.in.clone().lerp(c.out, t);
    end.y += Math.sin(Math.PI * t) * 1.6; // lifted out and over, not dragged through
    const sag = Math.min(c.jack.y, end.y) - 1.4;
    const points = [
      c.jack,
      c.jack.clone().add(new THREE.Vector3(0, -0.15, -0.7)),
      new THREE.Vector3(c.jack.x * 0.9 + end.x * 0.1, sag, c.jack.z - 0.5),
      new THREE.Vector3((c.jack.x + end.x) / 2, sag - 0.4, (c.jack.z + c.in.z) / 2 - 0.4),
    ];
    // pulled out, it comes round the back corner of the desk and drops
    points.push(c.in.clone().add(new THREE.Vector3(0, -0.5, -0.9)).lerp(c.corner, t));
    points.push(end);
    const curve = new THREE.CatmullRomCurve3(points, false, "centripetal");
    c.tube.geometry.dispose();
    c.tube.geometry = new THREE.TubeGeometry(curve, 48, 0.065, 6);
    c.plug.position.copy(end);
    c.plug.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), curve.getTangent(1).normalize());
  }

  setUnplugged(on) { this.target = on ? 1 : 0; }

  update(dt) {
    if (this.pulled === this.target) return;
    const step = dt * 2.4;
    this.pulled = this.target > this.pulled ? Math.min(this.target, this.pulled + step) : Math.max(this.target, this.pulled - step);
    for (const c of this.list) this.shape(c);
  }
}
