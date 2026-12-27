import { Box3, Quaternion, Vector3 } from 'three';
import type { BufferGeometry } from 'three';
import { ENEMY_JOINT_REST_POSITIONS, SKELETON_JOINT_NAMES } from './skeleton-rest-train-wake-kick';
import { TRAIN_FLOOR_Y } from './train-glass-station-fire';
import { isSweptByMovingTrain, resolveTrainEntryDoor, trainFloorHeightAt, trainWallPushOut } from './station-nav-grid';

type RigidTraceFn = (origin: any, direction: any, maxDistance: number) => any;

/** Luggage that has spilled its contents: [kind, x, z, facing]. */
export const SPILLED_LUGGAGE_SPOTS: [string, number, number, number][] = [
    ["trunk", -6.98, 17.5, 1.04],
    ["basket", 7.12, 13.69, -1.14],
    ["trunk", 4.73, -14.525, 0.279],
    ["basket", -7.79, -3.81, 1.79],
    ["trunk", -5.355, -19.455, -0.74],
];
/** Small prop kinds: [name, material, radius, half length, and two physical factors]. */
export const SMALL_PROP_KINDS: [string, string, number, number, number, number][] = [
    ["bottle", "glass", 0.041, 0.107, 0.28, 1.4],
    ["tin", "can", 0.036, 0.042, 0.46, 1.1],
    ["mug", "ceramic", 0.047, 0.015, 0.25, 1.73],
    ["orange", "soft", 0.044, 0, 0.35, 0.94],
    ["chunk", "spall", 0.074, 0.012, 0.27, 4.7],
    ["brown", "glass", 0.034, 0.074, 0.29, 1.18],
    ["ginChip", "glass", 0.006, 0.007, 0.36, 3.1],
    ["chinaChip", "ceramic", 0.008, 0.009, 0.27, 3.7],
];
/** Loose clusters of small props: [x, z, prop kind indices]. */
export const SMALL_PROP_CLUSTERS: [number, number, number[]][] = [
    [-4.51, 14.3, [2, 1, 4, 5, 5, 4]],
    [6.865, 8, [1, 5, 1, 4]],
    [6.325, -21.4, [2, 0, 4, 5, 1]],
    [6.39, 22.905, [4, 1, 0, 4, 1]],
    [5.74, 1.8, [5, 5, 2, 1, 4]],
    [6.58, -6.9, [1, 2, 1, 0]],
    [4.64, 26.19, [1, 5, 4]],
    [-6.13, 24.155, [0, 1, 4, 2]],
    [-6.42, -10.2, [2, 5, 0, 1, 1]],
    [-4.74, 1.02, [4, 5, 5, 1, 0]],
];

/** Scatters bottles, tins, mugs and the like around luggage and cluster spots, calling `place` for each one. */
export function scatterPlatformSmallProps(
  nav: any,
  random: () => number,
  place: (kind: number, x: number, z: number, size: number, yaw: number) => void,
): void {
  const placed: { x: number; z: number; rad: number }[] = [];
  function scatter(centerX: number, centerZ: number, kinds: number[], facing: number = 0, spilled: number = 0): void {
    for (const kind of kinds)
      for (let attempt = 0; attempt < 30; attempt++) {
        const angle = facing + (random() - 0.5) * (spilled ? 2.79 : 6.28);
        const distance = (spilled ? 0.42 : 0.051) + random() * (spilled ? 0.93 : 1.25);
        const x = centerX + Math.sin(angle) * distance;
        const z = centerZ + Math.cos(angle) * distance;
        if (Math.abs(x) < 3.712 || Math.abs(x) > 8.67 || nav.ground(x, z) !== 0 || !nav.free(x, z, 0, 0.13, 0.239))
          continue;
        const size = kind === 4 ? 0.39 + 0.45 * random() : 0.9 + random() * 0.195;
        const footprint = (SMALL_PROP_KINDS[kind][2] + SMALL_PROP_KINDS[kind][3]) * size;
        if (!placed.some((other) => (other.x - x) ** 2 + (other.z - z) ** 2 < (other.rad + footprint + 0.037) ** 2)) {
          placed.push({ x: x, z: z, rad: footprint });
          place(kind, x, z, size, random() * 6.283);
          break;
        }
      }
  }
  for (const [kind, x, z, facing] of SPILLED_LUGGAGE_SPOTS)
    scatter(x, z, kind === 'basket' ? [3, 3, 3, 3, 3, 3, 0, 1] : [2, 5, 1, 1, 0], facing, 1);
  for (const [x, z, kinds] of SMALL_PROP_CLUSTERS) scatter(x, z, kinds);
}

export const TUMBLING_UP_AXIS = new Vector3(0, 1, 0);
export const TUMBLING_DOWN_AXIS = new Vector3(0, -1, 0);
export const tumblingLocalNormal = new Vector3();
export const tumblingTorqueAxis = new Vector3();
export const tumblingContactPoint = new Vector3();
export const tumblingContactNormal = new Vector3();
export const tumblingContactVelocity = new Vector3();
export const tumblingFloorProbeOrigin = new Vector3();
export const tumblingTravelDirection = new Vector3();
export const tumblingSpinStep = new Quaternion();
export const tumblingInverseRotation = new Quaternion();
export const severedHeadHullCache = new WeakMap<object, any>();
export const HEAD_BONE_INDEX = SKELETON_JOINT_NAMES.indexOf('head');
export const TUMBLING_TICK_RATE = 90;
export const TUMBLING_TICK_SECONDS = 1 / TUMBLING_TICK_RATE;

/** Finds the head vertices of an enemy mesh, rebinds them to bone `looseBone`, and returns their collision hull. */
export function extractSeveredHeadHull(geometry: BufferGeometry, enemyType: string, looseBone: number) {
  const { position: position, uv: uv, skinIndex: skinIndex, skinWeight: skinWeight } = geometry.attributes as any;
  const bounds = new Box3();
  const points: Vector3[] = [];
  for (let i = 0; i < position.count; i++) {
    if (skinIndex.getX(i) !== HEAD_BONE_INDEX || skinWeight.getX(i) !== 1 || uv.getY(i) < 0.5) continue;
    const point = new Vector3().fromBufferAttribute(position, i);
    bounds.expandByPoint(point);
    points.push(point);
  }
  if (!points.length) return null;
  const center = bounds.getCenter(new Vector3());
  const offset = center.clone().sub(tumblingLocalNormal.fromArray(ENEMY_JOINT_REST_POSITIONS[enemyType].head));
  const reboundSkinIndex = skinIndex.clone();
  for (let i = 0; i < position.count; i++)
    if (skinIndex.getX(i) === HEAD_BONE_INDEX && skinWeight.getX(i) === 1 && uv.getY(i) >= 0.5)
      reboundSkinIndex.setX(i, looseBone);
  geometry.setAttribute('skinIndex', reboundSkinIndex);
  return { offset: offset, ...buildExtremePointHull(points, center) };
}

/** Widens or narrows a shambler head hull to match one of its three head-width variants. */
export function scaleShamblerHeadHull(head: any, variant: number) {
  const widthScale = [0.84, 1, 1.176][variant];
  const stretch = (point: Vector3) => new Vector3(point.x * widthScale, point.y, point.z);
  const hull: Vector3[] = head.hull.map(stretch);
  const radius = Math.max(...hull.map((point) => point.length()));
  return { hull: hull, radius: radius, inertia: 1 / (0.37 * radius * radius), offset: stretch(head.offset), scale: widthScale };
}

/** Recentres `points` on `center` and keeps the extreme point in each of 26 directions as a coarse convex hull. */
export function buildExtremePointHull(points: Vector3[], center: Vector3) {
  const extremes = new Set<Vector3>();
  let radius = 0;
  for (const point of points) radius = Math.max(radius, point.sub(center).length());
  for (let i = 0; i < 27; i++) {
    if (i === 13) continue;
    tumblingLocalNormal.set((i % 3) - 1, (Math.floor(i / 3) % 3) - 1, Math.floor(i / 9) - 1);
    let farthest = -Infinity;
    let extreme: any;
    for (const point of points) {
      const reach = point.dot(tumblingLocalNormal);
      if (reach > farthest) {
        farthest = reach;
        extreme = point;
      }
    }
    extremes.add(extreme);
  }
  return { hull: [...extremes], radius: radius, inertia: 1 / (0.37 * radius * radius) };
}

/** A small tumbling rigid body (convex point hull) stepped at a fixed 90 Hz against the station and the train. */
export class TumblingHullBody {
  declare hull: Vector3[];
  declare radius: number;
  declare inertia: number;
  declare center: Vector3;
  declare velocity: Vector3;
  declare spin: Vector3;
  declare q: Quaternion;
  declare tick: number;
  declare quiet: number;
  declare door: any;
  declare railZ: number | null | undefined;
  declare railSpeed: number;
  declare until: number | undefined;
  constructor(shape: any) {
    Object.assign(this, shape);
    this.center = new Vector3();
    this.velocity = new Vector3();
    this.spin = new Vector3();
    this.q = new Quaternion();
    this.tick = 0;
    this.quiet = 0;
  }
  /** Pushes the body out of a plane it penetrates and applies the bounce and friction impulse. Returns whether it touched. */
  contact(normal: Vector3, distance: number): boolean {
    tumblingLocalNormal.copy(normal).applyQuaternion(tumblingInverseRotation.copy(this.q).invert());
    let deepest = 0;
    for (const point of this.hull) {
      const depth = -tumblingLocalNormal.dot(point);
      if (depth > deepest) {
        deepest = depth;
        tumblingContactPoint.copy(point);
      }
    }
    if (deepest <= distance) return false;
    this.center.addScaledVector(normal, deepest - distance + 6e-4);
    tumblingContactPoint.applyQuaternion(this.q);
    tumblingContactVelocity.crossVectors(this.spin, tumblingContactPoint).add(this.velocity);
    const approach = tumblingContactVelocity.dot(normal);
    if (approach >= 0) return true;
    tumblingTorqueAxis.crossVectors(tumblingContactPoint, normal);
    const restitution = approach < -0.86 ? 0.31 : 0.01;
    const impulse = (-approach * (1 + restitution)) / (1 + tumblingTorqueAxis.lengthSq() * this.inertia);
    this.velocity.addScaledVector(normal, impulse);
    this.spin.addScaledVector(tumblingTorqueAxis, impulse * this.inertia);
    tumblingContactVelocity.addScaledVector(normal, -approach);
    const friction = -Math.min(0.48 * impulse, tumblingContactVelocity.length() * 0.34);
    tumblingContactVelocity.normalize();
    this.velocity.addScaledVector(tumblingContactVelocity, friction);
    this.spin.addScaledVector(tumblingTorqueAxis.crossVectors(tumblingContactPoint, tumblingContactVelocity), friction * this.inertia);
    this.spin.multiplyScalar(0.94);
    return true;
  }
  /** Collides with the train carriage: its floor and doorway when inside, its box when outside. */
  carriage(train: any): void {
    const center = this.center;
    const radius = this.radius;
    if (center.y - radius >= train.maxY || center.y + radius <= train.minY) return;
    if (this.door) {
      if (center.x < train.x - train.w2 + radius && center.y < TRAIN_FLOOR_Y - 0.01) {
        this.contact(tumblingContactNormal.set(-1, 0, 0), train.x - train.w2 - center.x);
        return;
      }
      const floorY = trainFloorHeightAt(train, center.x);
      if (Number.isFinite(floorY)) this.contact(TUMBLING_UP_AXIS, center.y - floorY);
      const overlap = trainWallPushOut(train, this.door, center.x, center.z, radius);
      if (overlap) this.contact(tumblingContactNormal.set(Math.sign(overlap), 0, 0), radius - Math.abs(overlap));
      return;
    }
    const dx = center.x - train.x;
    const dz = center.z - train.z;
    const gapX = Math.abs(dx) - train.w2;
    const gapZ = Math.abs(dz) - train.d2;
    const gapY = center.y - train.maxY;
    if (!(gapX >= radius || gapZ >= radius)) {
      if (gapY > Math.max(gapX, gapZ)) this.contact(TUMBLING_UP_AXIS, gapY);
      else if (gapX > gapZ) this.contact(tumblingContactNormal.set(dx < 0 ? -1 : 1, 0, 0), gapX);
      else if (this.contact(tumblingContactNormal.set(0, 0, dz < 0 ? -1 : 1), gapZ) && dz > 0 && this.railSpeed > 0) {
        const shove = Math.min(6.3, this.railSpeed * 0.36);
        this.velocity.z = Math.max(this.velocity.z, shove);
        const side = dx < 0 ? -1 : 1;
        this.velocity.x = side * Math.max(this.velocity.x * side, shove * 0.73);
      }
    }
  }
  /** One fixed tick: gravity, spin, sweep against the station, floor support, train contact. */
  step(nav: any, trace?: RigidTraceFn | null): void {
    this.velocity.multiplyScalar(0.995);
    this.velocity.y -= 9.81 * TUMBLING_TICK_SECONDS;
    this.spin.multiplyScalar(0.993);
    const turnAngle = this.spin.length() * TUMBLING_TICK_SECONDS;
    if (turnAngle > 1e-5)
      this.q.premultiply(tumblingSpinStep.setFromAxisAngle(tumblingTorqueAxis.copy(this.spin).normalize(), turnAngle)).normalize();
    const travel = this.velocity.length() * TUMBLING_TICK_SECONDS;
    const center = this.center;
    const startX = center.x;
    const startZ = center.z;
    tumblingTravelDirection.copy(this.velocity).normalize();
    const sweepHit = trace?.(center, tumblingTravelDirection, travel + this.radius);
    center.addScaledVector(this.velocity, TUMBLING_TICK_SECONDS);
    if (sweepHit) {
      tumblingContactNormal.copy(sweepHit.normal).normalize();
      if (tumblingTravelDirection.dot(tumblingContactNormal) > 0) tumblingContactNormal.negate();
      this.contact(tumblingContactNormal, (travel - sweepHit.distance) * tumblingTravelDirection.dot(tumblingContactNormal));
    }
    const probe = this.radius + 0.016;
    const floorHit = trace?.(tumblingFloorProbeOrigin.copy(center).addScaledVector(TUMBLING_UP_AXIS, probe), TUMBLING_DOWN_AXIS, 2 * probe);
    if (floorHit && floorHit.normal.y > 0.33) {
      tumblingContactNormal.copy(floorHit.normal).normalize();
      this.contact(tumblingContactNormal, (floorHit.distance - probe) * tumblingContactNormal.y);
    } else {
      const groundY = nav?.ground(center.x, center.z) ?? 0;
      if (Number.isFinite(groundY)) {
        if (groundY > center.y + probe && nav.ground(startX, startZ) < center.y + probe) {
          tumblingContactNormal.set(startX - center.x, 0, startZ - center.z).normalize();
          center.set(startX, center.y, startZ);
          this.contact(tumblingContactNormal, 0);
        } else this.contact(TUMBLING_UP_AXIS, center.y - groundY);
      }
    }
    if (nav?.train?.move) this.carriage(nav.train);
    this.quiet = this.velocity.lengthSq() < 44e-5 && this.spin.lengthSq() < 0.028 ? this.quiet + 1 : 0;
    this.tick++;
  }
  /** Catches the body up to simulation time `time`, riding the train when it lies inside a carriage. */
  advance(time: number, nav: any, trace: RigidTraceFn | null | undefined, doorSource: any): void {
    const train = nav?.train;
    const center = this.center;
    if (!this.tick) this.door = resolveTrainEntryDoor(doorSource);
    if (this.door && train?.move && this.railZ != null && Math.abs(center.x - train.x) < train.w2)
      center.z += train.z - this.railZ;
    const nowTick = Math.round(time * TUMBLING_TICK_RATE);
    if (
      (this.quiet >= 11 || this.tick >= Math.round((this.until ?? 3.2) * TUMBLING_TICK_RATE)) &&
      isSweptByMovingTrain(train, this.railZ, center.x, center.y, center.z, this.radius)
    ) {
      this.tick = Math.max(this.tick, nowTick - 1);
      this.until = Math.max(this.until ?? 3.2, time + 1.45);
      this.quiet = 0;
    }
    const endTick = Math.round(Math.min(this.until ?? 3.2, time) * TUMBLING_TICK_RATE);
    this.railSpeed =
      train?.move && this.railZ != null ? ((train.z - this.railZ) * TUMBLING_TICK_RATE) / Math.max(1, endTick - this.tick) : 0;
    const doorsClosingAtRest = this.door && train?.closing && (this.tick >= endTick || this.quiet >= 11);
    if (train?.move && (doorsClosingAtRest || (train.z !== this.railZ && this.tick >= endTick))) this.carriage(train);
    while (this.tick < endTick && this.quiet < 11) this.step(nav, trace);
    this.railZ = train?.move ? train.z : null;
  }
}
