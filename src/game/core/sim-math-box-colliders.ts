/** Plain x/y/z triple used by the simulation (no three.js dependency). */
interface SimPoint {
  x: number;
  y: number;
  z: number;
}

/** Authoring data of an oriented box or floor slab: centre, width (local x), depth (local z), yaw. */
interface BoxColliderSpec {
  x: number;
  z: number;
  w: number;
  d: number;
  yaw?: number;
  rise?: number;
  material?: string;
  [key: string]: any;
}

export const clampSim = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));
/** Smoothstep of a value already in 0..1. */
export const smoothstepUnit = (value: number): number => value * value * (3 - 2 * value);
/** Frame-rate independent exponential approach of `current` towards `target`. */
export const dampToward = (current: number, target: number, rate: number, delta: number): number =>
  target + (current - target) * Math.exp(-rate * delta);
/** Wraps an angle to -PI..PI. */
export const wrapAngleSim = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle));
export const clonePoint3 = ({ x, y, z }: SimPoint): SimPoint => ({ x: x, y: y, z: z });
export const raisePoint3 = (point: SimPoint, lift: number): SimPoint => ({ x: point.x, y: point.y + lift, z: point.z });
export const addScaledPoint3 = (point: SimPoint, direction: SimPoint, scale: number): SimPoint => ({
  x: point.x + direction.x * scale,
  y: point.y + direction.y * scale,
  z: point.z + direction.z * scale,
});
/** Horizontal (x/z) distance. */
export const horizontalDistance = (a: { x: number; z: number }, b: { x: number; z: number }): number =>
  Math.hypot(a.x - b.x, a.z - b.z);

/** Unit view direction for a yaw/pitch pair (yaw 0 looks down -z). */
export function viewDirectionFromAngles({ yaw, pitch }: { yaw: number; pitch: number }): SimPoint {
  const pitchCos = Math.cos(pitch);
  return { x: -Math.sin(yaw) * pitchCos, y: Math.sin(pitch), z: -Math.cos(yaw) * pitchCos };
}

/** Seeded random generator returning values in 0..1; the simulation's deterministic source. */
export function createSimRandom(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 1831565813) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** Cell size of the coarse collider grid. */
export const COLLIDER_GRID_CELL = 2;
/** Cell size of the fine walkability grid. */
export const WALK_GRID_CELL = 0.25;
/** Largest height difference still considered walkable. */
export const WALKABLE_MAX_STEP = 1.18;
/** Default body radius used for collision and walkability tests. */
export const DEFAULT_BODY_RADIUS = 0.26;
export const COLLISION_EPSILON = 1e-5;

/** Precomputes what the collision tests need for a box or floor: yaw sine/cosine, half sizes, extents, slope. */
export function prepareBoxCollider(spec: BoxColliderSpec) {
  const yawCos = Math.cos(spec.yaw || 0);
  const yawSin = Math.sin(spec.yaw || 0);
  return {
    ...spec,
    c: yawCos,
    s: yawSin,
    w2: spec.w / 2,
    d2: spec.d / 2,
    ex: (Math.abs(yawCos) * spec.w + Math.abs(yawSin) * spec.d) / 2,
    ez: (Math.abs(yawSin) * spec.w + Math.abs(yawCos) * spec.d) / 2,
    slope: (spec.rise || 0) / spec.d,
    material: spec.material || 'concrete',
    stamp: 0,
  };
}

/** Whether the point (x, z) lies within the box footprint. */
export function boxContainsPointXZ(box: any, x: number, z: number): boolean {
  const dx = x - box.x;
  const dz = z - box.z;
  return (
    Math.abs(dx * box.c - dz * box.s) <= box.w2 + COLLISION_EPSILON && Math.abs(dx * box.s + dz * box.c) <= box.d2 + COLLISION_EPSILON
  );
}

/** Floor height at (x, z), following the slope of a ramp. */
export function floorHeightAt(floor: any, x: number, z: number): number {
  return floor.y + ((x - floor.x) * floor.s + (z - floor.z) * floor.c) * floor.slope;
}

/** Push-out vector that moves a standing cylinder (feet at `y`) out of the box, or null when they do not overlap. */
export function pushCylinderOutOfBox(
  box: any,
  x: number,
  z: number,
  y: number,
  radius: number,
  height: number,
): { x: number; z: number } | null {
  if (box.move === false || box.maxY <= y + 0.17 || box.minY >= y + height) return null;
  const dx = x - box.x;
  const dz = z - box.z;
  const localX = dx * box.c - dz * box.s;
  const localZ = dx * box.s + dz * box.c;
  if (Math.abs(localX) >= box.w2 + radius || Math.abs(localZ) >= box.d2 + radius) return null;
  const outsideX = localX - clampSim(localX, -box.w2, box.w2);
  const outsideZ = localZ - clampSim(localZ, -box.d2, box.d2);
  const outside2 = outsideX * outsideX + outsideZ * outsideZ;
  if (outside2 >= radius * radius) return null;
  let pushX = 0;
  let pushZ = 0;
  if (outside2 > COLLISION_EPSILON * COLLISION_EPSILON) {
    const scale = (radius + COLLISION_EPSILON) / Math.sqrt(outside2) - 1;
    pushX = outsideX * scale;
    pushZ = outsideZ * scale;
  } else if (box.w2 - Math.abs(localX) < box.d2 - Math.abs(localZ)) {
    pushX = (box.w2 + radius + COLLISION_EPSILON) * (localX < 0 ? -1 : 1) - localX;
  } else {
    pushZ = (box.d2 + radius + COLLISION_EPSILON) * (localZ < 0 ? -1 : 1) - localZ;
  }
  return { x: pushX * box.c + pushZ * box.s, z: pushZ * box.c - pushX * box.s };
}

/** Ray against the box (slab test in box space): entry distance, surface normal and material, or null. */
export function raycastBoxCollider(
  box: any,
  origin: SimPoint,
  direction: SimPoint,
  maxDistance: number,
): { distance: number; normal: SimPoint; material: any } | null {
  const dx = origin.x - box.x;
  const dz = origin.z - box.z;
  const localX = dx * box.c - dz * box.s;
  const localZ = dx * box.s + dz * box.c;
  const dirX = direction.x * box.c - direction.z * box.s;
  const dirZ = direction.x * box.s + direction.z * box.c;
  let enter = -Infinity;
  let exit = maxDistance;
  let enterAxis = 0;
  for (let axis = 0; axis < 3; axis++) {
    const axisDirection = axis === 0 ? dirX : axis === 1 ? dirZ : direction.y;
    const axisOrigin = axis === 0 ? localX : axis === 1 ? localZ : origin.y;
    const low = axis === 0 ? -box.w2 : axis === 1 ? -box.d2 : box.minY;
    const high = axis === 0 ? box.w2 : axis === 1 ? box.d2 : box.maxY;
    if (Math.abs(axisDirection) < 1e-8) {
      if (axisOrigin < low || axisOrigin > high) return null;
      continue;
    }
    const near = ((axisDirection > 0 ? low : high) - axisOrigin) / axisDirection;
    const far = ((axisDirection > 0 ? high : low) - axisOrigin) / axisDirection;
    if (near > enter) {
      enter = near;
      enterAxis = axis;
    }
    exit = Math.min(exit, far);
    if (exit < enter || exit < 0) return null;
  }
  if (enter < 0 || enter > maxDistance) return null;
  const sign = -Math.sign(enterAxis === 0 ? dirX : enterAxis === 1 ? dirZ : direction.y);
  const normal =
    enterAxis === 0
      ? { x: sign * box.c, y: 0, z: -sign * box.s }
      : enterAxis === 1
        ? { x: sign * box.s, y: 0, z: sign * box.c }
        : { x: 0, y: sign, z: 0 };
  return { distance: enter, normal: normal, material: box.material };
}
