import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  Group,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  RepeatWrapping,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { DebrisPressureField } from './skeleton-rest-train-wake-kick';
import { describeTrainGlassHit, getHitImpactSurface } from './train-glass-station-fire';
import { t } from '../i18n';

type RandomSource = () => number;

/** A dynamic triangle soup mesh with per-vertex position, normal and colour. */
interface FragmentBatch {
  mesh: Mesh<BufferGeometry, MeshStandardMaterial>;
  p: BufferAttribute;
  n: BufferAttribute;
  flush: () => void;
  clear: () => void;
}

export const FRAGMENT_TAU = Math.PI * 2;
export const FRAGMENT_AXIS_UP = new Vector3(0, 1, 0);
export const FRAGMENT_AXIS_DOWN = new Vector3(0, -1, 0);
export const FRAGMENT_AXIS_FORWARD = new Vector3(0, 0, 1);
export const fragmentScratchPoint = new Vector3();
export const fragmentScratchNormal = new Vector3();
export const fragmentScratchDirection = new Vector3();
export const fragmentScratchLocal = new Vector3();
export const fragmentScratchTangent = new Vector3();
export const fragmentScratchRotation = new Quaternion();
export const fragmentScratchEdge = new Vector3();
/** Camera position of the current frame, used for distance culling. */
export const fragmentCameraPosition = new Vector3();
export const clampFragmentValue = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
/** Seeded linear congruential generator returning values in [0, 1). */
export const createFragmentRandom = (seed: number) => () =>
  (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;

/** Generates the tiling noise colour map and matching normal map shared by all fragment materials. */
export function createFractureNoiseTextures(): { map?: CanvasTexture<OffscreenCanvas>; normalMap?: CanvasTexture<OffscreenCanvas> } {
  if (typeof OffscreenCanvas > 'u') return {};
  const random = createFragmentRandom(39718);
  const size = 128;
  const heights = new Float32Array(size * size);
  for (let cell = 1; cell <= 16; cell *= 2) {
    const lattice = size / cell;
    const values = Float32Array.from({ length: lattice * lattice }, () => random() - 0.5);
    for (let index = 0; index < heights.length; index++) {
      const x = (index % size) / cell;
      const y = Math.floor(index / size) / cell;
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      const fx = x - x0;
      const fy = y - y0;
      const x1 = (x0 + 1) % lattice;
      const y1 = (y0 + 1) % lattice;
      heights[index] +=
        (values[y0 * lattice + x0] * (1 - fx) + values[y0 * lattice + x1] * fx) * (1 - fy) +
        (values[y1 * lattice + x0] * (1 - fx) + values[y1 * lattice + x1] * fx) * fy;
    }
  }
  function bake(asNormalMap: boolean) {
    const canvas = new OffscreenCanvas(size, size);
    const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
    const image = context.createImageData(size, size);
    const pixels = image.data;
    for (let index = 0; index < heights.length; index++) {
      const x = index % size;
      const y = Math.floor(index / size);
      const shade = clampFragmentValue(211 + heights[index] * 68, 109, 255);
      pixels[4 * index] = asNormalMap ? 128 + (heights[index] - heights[y * size + ((x + 1) % size)]) * 96 : shade;
      pixels[4 * index + 1] = asNormalMap
        ? 128 + (heights[index] - heights[(index + size) % heights.length]) * 96
        : shade;
      pixels[4 * index + 2] = asNormalMap ? 255 : shade;
      pixels[4 * index + 3] = 255;
    }
    context.putImageData(image, 0, 0);
    const texture = new CanvasTexture(canvas);
    texture.name = asNormalMap ? 'Fracture relief' : 'Exposed aggregate';
    if (!asNormalMap) texture.colorSpace = SRGBColorSpace;
    texture.wrapS = texture.wrapT = RepeatWrapping;
    texture.flipY = false;
    return texture;
  }
  return { map: bake(false), normalMap: bake(true) };
}

/** Chip profiles of the hard station materials, keyed by impact material. */
export const HARD_CHIP_PROFILES: Record<string, any> = {
  tile: {
    name: "Glazed ceramic",
    limit: 62,
    count: 6,
    radius: 0.035,
    thickness: 0.41,
    bounce: 0.31,
    drag: 0.21,
    rough: 0.33,
    metal: 0,
    colors: [14278617, 15325624, 8678999],
  },
  concrete: {
    name: "Masonry",
    limit: 68,
    count: 5,
    radius: 0.036,
    thickness: 1.12,
    bounce: 0.25,
    drag: 0.12,
    rough: 0.89,
    metal: 0,
    colors: [9735036, 11313813, 5524806],
  },
  glass: {
    name: "Laminated glass",
    limit: 94,
    count: 11,
    radius: 0.042,
    thickness: 0.104,
    bounce: 0.42,
    drag: 0.34,
    rough: 0.105,
    metal: 0.36,
    colors: [8237235, 14024693, 3627349],
  },
  metal: {
    name: "Oxide and steel",
    limit: 36,
    count: 3,
    radius: 0.017,
    thickness: 0.14,
    bounce: 0.23,
    drag: 1.48,
    rough: 0.47,
    metal: 0.55,
    colors: [10507305, 13675395, 5326137],
  },
  wood: {
    name: "Splintered timber",
    limit: 40,
    count: 6,
    radius: 0.041,
    thickness: 0.117,
    bounce: 0.23,
    drag: 0.61,
    rough: 0.84,
    metal: 0,
    colors: [10317638, 14002805, 7426100],
  },
};
/** Chip profiles of the soft surface finishes that get ripped off (used by the scree pool). */
export const SOFT_SCRAP_PROFILES: Record<string, any> = {
  film: {
    colors: [1909025, 3487800, 921103],
    radius: 0.026,
    thickness: 0.039,
    rough: 0.36,
    bounce: 0.09,
    drag: 4.29,
    fold: 0.28,
  },
  hide: {
    colors: [5389354, 11769193, 10123342],
    radius: 0.014,
    thickness: 0.128,
    rough: 0.83,
    bounce: 0.16,
    drag: 0.94,
    fold: 0.19,
  },
  rubber: {
    colors: [2631461, 4407358, 1841945],
    radius: 0.011,
    thickness: 0.37,
    rough: 0.68,
    bounce: 0.39,
    drag: 0.37,
    fold: 0.04,
  },
  card: {
    colors: [11040841, 13412722, 11766364],
    radius: 0.028,
    thickness: 0.091,
    rough: 0.92,
    bounce: 0.11,
    drag: 2.33,
    fold: 0.18,
  },
  plastic: {
    colors: [4280404, 10067082, 2633783],
    radius: 0.017,
    thickness: 0.122,
    rough: 0.44,
    bounce: 0.34,
    drag: 0.72,
    fold: 0.01,
  },
  sacking: {
    colors: [11511180, 13747371, 8747111],
    radius: 0.031,
    thickness: 0.042,
    rough: 0.95,
    bounce: 0.09,
    drag: 2.57,
    fold: 0.217,
  },
};
for (const profile of Object.values(SOFT_SCRAP_PROFILES)) profile.metal = 0;

/** Creates a hidden dynamic mesh under `parent` whose vertices are filled in later. */
export function createFragmentBatchMesh(
  parent: Group,
  name: string,
  colors: number[],
  roughness: number,
  metalness: number,
  noShadow: boolean,
): FragmentBatch {
  const geometry = new BufferGeometry();
  const positions = new BufferAttribute(new Float32Array(colors.length), 3);
  const normals = new BufferAttribute(new Float32Array(colors.length), 3);
  for (let index = 0; index < normals.count; index++) normals.setY(index, 1);
  geometry.setAttribute('position', positions);
  geometry.setAttribute('normal', normals);
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
  geometry.setIndex(
    new BufferAttribute(
      Uint16Array.from({ length: normals.count }, (_unused, index) => index),
      1,
    ),
  );
  geometry.userData.dynamic = true;
  const mesh = new Mesh(
    geometry,
    new MeshStandardMaterial({ roughness: roughness, metalness: metalness, vertexColors: true }),
  );
  mesh.name = name;
  mesh.userData.noShadow = noShadow;
  mesh.frustumCulled = mesh.visible = false;
  parent.add(mesh);
  function flush() {
    positions.needsUpdate = normals.needsUpdate = true;
  }
  function clear() {
    mesh.visible = false;
    positions.array.fill(0);
    flush();
  }
  return { mesh: mesh, p: positions, n: normals, flush: flush, clear: clear };
}

/**
 * Builds one chip: a faceted three-ring solid (bevelled top, girdle, bottom) with random outline.
 * Appends its per-vertex colours to `colors` and returns the chip with its physics state.
 */
export function buildFractureChip(kind: string, profile: any, random: RandomSource, colors: number[]): any {
  const isConcrete = kind === 'concrete';
  const start = colors.length / 3;
  const sides = 3 + Math.floor(random() * (kind === 'glass' ? 3 : 4));
  const flatten = (0.53 + random() * 0.44) * (kind === 'wood' ? 0.163 : kind === 'glass' ? 0.65 : 1);
  const halfThickness = profile.thickness * (0.39 + 0.2 * random());
  const brightness = 0.67 + 0.31 * random();
  const color = new Color();
  const points: Vector3[] = [];
  const indices: number[] = [];
  const normals: Vector3[] = [];
  const girdle = sides;
  const bottom = sides * 2;
  for (let side = 0; side < sides; side++) {
    const angle = (FRAGMENT_TAU * (side + 0.34 * (random() - 0.5))) / sides;
    const reach = 0.66 + random() * 0.34;
    const x = Math.cos(angle) * reach;
    const y = Math.sin(angle) * reach * flatten * (kind === 'wood' ? 1 - 0.74 * x : 1);
    const topInset = 1 - (isConcrete ? 0.15 + 0.27 * random() : 0.05 + 0.14 * random());
    const bottomInset = isConcrete ? 0.56 + 0.37 * random() : 0.89 + 0.1 * random();
    points[side] = new Vector3(x * topInset, y * topInset, halfThickness * (isConcrete ? 0.6 + 0.52 * random() : 1));
    points[side + girdle] = new Vector3(x, y, halfThickness * (0.64 - random() * (isConcrete ? 1.1 : 0.63)));
    points[side + bottom] = new Vector3(x * bottomInset, y * bottomInset, -halfThickness);
    if (profile.fold) {
      const bend = profile.fold * (Math.abs(x + 0.32 * y) - 0.342);
      points[side].z += bend;
      points[side + girdle].z += bend;
      points[side + bottom].z += bend;
    }
  }
  function addFace(a: number, b: number, c: number, colorIndex: number, shade: number) {
    fragmentScratchDirection.subVectors(points[b], points[a]).cross(fragmentScratchEdge.subVectors(points[c], points[a])).normalize();
    normals.push(fragmentScratchDirection.clone());
    indices.push(a, b, c);
    color.setHex(profile.colors[colorIndex]).multiplyScalar(shade * brightness);
    for (let corner = 0; corner < 3; corner++)
      colors.push(Math.min(1, color.r), Math.min(1, color.g), Math.min(1, color.b));
  }
  for (let side = 1; side < sides - 1; side++) {
    addFace(0, side, side + 1, 0, isConcrete ? 0.69 + random() * 0.5 : 1);
    addFace(bottom, bottom + side + 1, bottom + side, 2, 0.92);
  }
  for (let side = 0; side < sides; side++) {
    const next = (side + 1) % sides;
    const shade = 0.73 + 0.54 * random();
    addFace(side, girdle + side, next, 1, shade);
    addFace(next, girdle + side, girdle + next, 1, shade * (0.67 + 0.31 * random()));
    addFace(girdle + side, bottom + side, girdle + next, 1, 0.39 + 0.61 * random());
    addFace(girdle + next, bottom + side, bottom + next, 1, 0.27 + 0.48 * random());
  }
  return {
    start: start,
    points: points,
    indices: indices,
    normals: normals,
    transformed: points.map(() => new Vector3()),
    pos: new Vector3(),
    velocity: new Vector3(),
    axis: new Vector3(),
    orientation: new Quaternion(),
    surface: new Vector3(),
    target: new Quaternion(),
    active: false,
    asleep: false,
    profile: profile,
  };
}

/** Writes a chip's current pose into the batch vertex buffers (zeroes it when inactive). */
export function writeFractureChipVertices(batch: FragmentBatch, chip: any) {
  const {
    start: start,
    points: points,
    transformed: transformed,
    orientation: orientation,
    indices: indices,
    pos: pos,
    size: size,
  } = chip;
  if (!chip.active) {
    batch.p.array.fill(0, start * 3, (start + indices.length) * 3);
    return;
  }
  for (let index = 0; index < points.length; index++)
    transformed[index].copy(points[index]).multiplyScalar(size).applyQuaternion(orientation).add(pos);
  for (let index = 0; index < indices.length; index++) {
    const point = transformed[indices[index]];
    if (!(index % 3)) fragmentScratchNormal.copy(chip.normals[index / 3]).applyQuaternion(orientation);
    batch.p.setXYZ(start + index, point.x, point.y, point.z);
    batch.n.setXYZ(start + index, fragmentScratchNormal.x, fragmentScratchNormal.y, fragmentScratchNormal.z);
  }
}

/** How far the chip's hull extends against `direction` (world space), i.e. its support distance. */
export function fractureChipSupportExtent(chip: any, direction: Vector3) {
  fragmentScratchLocal.copy(direction).applyQuaternion(fragmentScratchRotation.copy(chip.orientation).invert());
  let extent = 0;
  for (const point of chip.points) extent = Math.max(extent, -point.dot(fragmentScratchLocal));
  return extent * chip.size;
}

/** Resolves a chip hitting a surface: pushes it out, then bounces it or starts settling it flat. */
export function resolveFractureChipContact(chip: any, normal: Vector3, penetration: number, material: string) {
  const { pos: pos, velocity: velocity, profile: profile } = chip;
  pos.addScaledVector(normal, penetration + 0.00115);
  const approach = -velocity.dot(normal);
  if (approach <= 0) return;
  const isSoftGround = material === 'water' || material === 'gravel';
  const isFloor = normal.y > 0.54;
  const rebound = approach * (isSoftGround ? 0.09 : profile.bounce);
  velocity.addScaledVector(normal, approach).multiplyScalar(isSoftGround ? 0.32 : isFloor ? 0.67 : 0.81);
  chip.spin *= 0.63;
  chip.bounces++;
  if (isFloor && (isSoftGround || chip.bounces > 6 || (rebound < 0.46 && velocity.lengthSq() < 1))) {
    fragmentScratchTangent.copy(FRAGMENT_AXIS_FORWARD).applyQuaternion(chip.orientation);
    if (fragmentScratchTangent.dot(normal) < 0) fragmentScratchTangent.negate();
    chip.target.copy(chip.orientation).premultiply(fragmentScratchRotation.setFromUnitVectors(fragmentScratchTangent, normal));
    chip.surface.copy(normal);
    chip.settle = 0.063 + 1.68 * chip.size;
  } else velocity.addScaledVector(normal, rebound);
}

/** Puts a settled chip to sleep, unless there is a gap below it, in which case it drops onto the floor. */
export function restFractureChip(chip: any, raycast: any) {
  chip.asleep = true;
  if (!raycast) return;
  let gap = Infinity;
  for (const point of chip.points) {
    fragmentScratchPoint.copy(point).multiplyScalar(chip.size).applyQuaternion(chip.orientation).add(chip.pos);
    fragmentScratchPoint.y += 0.005;
    const hit = raycast(fragmentScratchPoint, FRAGMENT_AXIS_DOWN, 1.34);
    if (!hit || hit.normal.y < 0.32) continue;
    gap = Math.min(gap, hit.distance - 0.005);
    if (gap <= 0.004) return;
  }
  if (!Number.isFinite(gap)) return;
  const extent = fractureChipSupportExtent(chip, FRAGMENT_AXIS_UP);
  fragmentScratchPoint.copy(chip.pos).y += 0.005;
  const centerHit = raycast(fragmentScratchPoint, FRAGMENT_AXIS_DOWN, extent + 0.005 + gap);
  if (centerHit) gap = Math.min(gap, centerHit.distance - extent - 0.005);
  if (!(gap <= 0.004)) {
    chip.drop = gap - 0.00115;
    chip.velocity.y = 0;
    chip.asleep = false;
  }
}

/** One physics step of a flying chip: drop, settle, or ballistic flight with collision. */
export function stepFractureChip(chip: any, dt: number, raycast: any, nav: any) {
  const { pos: pos, velocity: velocity, size: size, profile: profile } = chip;
  chip.age += dt;
  if (chip.drop > 0) {
    velocity.y -= 9.81 * dt;
    const fall = Math.min(chip.drop, -velocity.y * dt);
    pos.y -= fall;
    chip.drop -= fall;
    chip.asleep = chip.drop <= 1e-7;
    return;
  }
  if (chip.settle > 0) {
    const blend = Math.min(1, dt / chip.settle);
    const surface = chip.surface;
    const extentBefore = fractureChipSupportExtent(chip, surface);
    chip.orientation.slerp(chip.target, blend * (2 - blend));
    pos.addScaledVector(surface, fractureChipSupportExtent(chip, surface) - extentBefore);
    chip.settle -= dt;
    if (chip.settle < 1e-6) restFractureChip(chip, raycast);
    return;
  }
  if (chip.age > 4 || pos.y < -6) {
    chip.active = false;
    return;
  }
  chip.orientation.premultiply(fragmentScratchRotation.setFromAxisAngle(chip.axis, chip.spin * dt));
  velocity.y -= 9.81 * dt;
  velocity.multiplyScalar(Math.exp(-profile.drag * dt));
  const travel = velocity.length() * dt;
  if (travel < 1e-8) return;
  fragmentScratchDirection.copy(velocity).normalize();
  const hit = raycast?.(pos, fragmentScratchDirection, travel + 2.4 * size);
  pos.addScaledVector(velocity, dt);
  if (hit) {
    fragmentScratchNormal.copy(hit.normal);
    const incidence = -fragmentScratchDirection.dot(fragmentScratchNormal);
    const penetration = fractureChipSupportExtent(chip, fragmentScratchNormal) + (travel - hit.distance) * incidence;
    if (incidence > 0.035 && penetration >= 0) {
      resolveFractureChipContact(chip, fragmentScratchNormal, penetration, hit.material);
      return;
    }
  }
  if (velocity.y >= 0) return;
  const groundHeight = nav?.ground(pos.x, pos.z);
  const previousY = pos.y - velocity.y * dt;
  if (!Number.isFinite(groundHeight) || groundHeight > previousY || pos.y - size * 1.3 > groundHeight) return;
  fragmentScratchPoint.copy(pos).y += 0.061 + size;
  const floorHit = raycast?.(fragmentScratchPoint, FRAGMENT_AXIS_DOWN, 0.32 + size);
  if (floorHit && floorHit.normal.y > 0.5 && fragmentScratchPoint.y - floorHit.distance <= previousY) {
    fragmentScratchNormal.copy(floorHit.normal);
    const penetration = fractureChipSupportExtent(chip, fragmentScratchNormal) + (fragmentScratchPoint.y - floorHit.distance - pos.y) * fragmentScratchNormal.y;
    if (penetration >= 0) resolveFractureChipContact(chip, fragmentScratchNormal, penetration, floorHit.material);
  } else {
    const penetration = groundHeight + fractureChipSupportExtent(chip, FRAGMENT_AXIS_UP) - pos.y;
    if (penetration >= 0) resolveFractureChipContact(chip, FRAGMENT_AXIS_UP, penetration, 'concrete');
  }
}

/** Launches a chip from an impact event: resets its state and throws it off the surface. */
export function launchFractureChip(chip: any, event: any, random: RandomSource, time: number, size: number) {
  const { normal: normal, dir: dir } = event;
  chip.frontWake = chip.backWake = chip.kickedUntil = undefined;
  chip.active = true;
  chip.asleep = false;
  chip.size = size;
  chip.bounces = chip.age = chip.settle = chip.drop = 0;
  chip.pending = clampFragmentValue(time - (event.time ?? time), 0, 0.25);
  fragmentScratchNormal.copy(normal);
  fragmentScratchTangent.set(Math.abs(normal.y) > 0.8 ? 1 : 0, Math.abs(normal.y) > 0.8 ? 0 : 1, 0)
    .cross(fragmentScratchNormal)
    .normalize()
    .applyAxisAngle(fragmentScratchNormal, FRAGMENT_TAU * random());
  chip.orientation
    .setFromUnitVectors(FRAGMENT_AXIS_FORWARD, fragmentScratchNormal)
    .premultiply(fragmentScratchRotation.setFromAxisAngle(fragmentScratchNormal, random() * FRAGMENT_TAU));
  chip.pos
    .copy(event.pos)
    .addScaledVector(fragmentScratchTangent, size * 0.58)
    .addScaledVector(fragmentScratchNormal, fractureChipSupportExtent(chip, fragmentScratchNormal) + 0.0013);
  const facing = clampFragmentValue(-fragmentScratchNormal.dot(dir), 0.04, 1);
  const power = (event.weapon === 'shotgun' ? 0.83 : 1) * (1.22 - (0.43 * size) / chip.profile.radius);
  chip.velocity
    .copy(dir)
    .addScaledVector(fragmentScratchNormal, facing)
    .multiplyScalar(1.43 + random() * 1.82)
    .addScaledVector(fragmentScratchNormal, (1.06 + random() * 2.47) * Math.sqrt(facing))
    .addScaledVector(fragmentScratchTangent, 0.63 + random() * 2.02)
    .multiplyScalar(power);
  chip.axis
    .crossVectors(fragmentScratchNormal, fragmentScratchTangent)
    .addScaledVector(fragmentScratchNormal, random() - 0.5)
    .normalize();
  chip.spin = (random() > 0.5 ? 1 : -1) * power * (9 + random() * 25);
}

/** Re-aims a freshly launched chip so it falls from the rim of a hole (window breach, train glass). */
export function aimFractureChipFromHoleRim(chip: any, event: any, random: RandomSource, index: number, count: number) {
  const isBreach = event.type === 'breach';
  const normal = event.normal;
  const lip =
    event.lip ?? (isBreach ? 0.342 : event.weapon === 'marksman' ? 0.082 : event.weapon === 'shotgun' ? 0.071 : 0.049);
  fragmentScratchTangent.copy(Math.abs(normal.y) > 0.8 ? FRAGMENT_AXIS_FORWARD : FRAGMENT_AXIS_UP)
    .cross(normal)
    .normalize()
    .applyAxisAngle(normal, (FRAGMENT_TAU * (index + random() * 0.84)) / count);
  const side = !isBreach && !event.movingTrain && index % 3 === 2 ? -1 : 1;
  const inner = Math.min(0.91, 0.091 + (event.missing || 0));
  const radius = lip * (inner + (0.947 - inner) * random());
  chip.pos
    .copy(event.pos)
    .addScaledVector(fragmentScratchTangent, radius)
    .addScaledVector(normal, side * (0.014 + chip.size * 0.27));
  if (isBreach) chip.pos.y -= 0.036 + Math.max(0, chip.pos.y - event.pos.y) * 0.43;
  const push = (0.96 + random() * 2.38) * (index < 3 ? 0.69 : 1);
  chip.velocity
    .copy(fragmentScratchTangent)
    .multiplyScalar(0.69 + random() * (isBreach ? 1.95 : 1.26))
    .addScaledVector(normal, side * push);
  chip.velocity.y += random() * 0.72 - (isBreach ? 0.27 : 0.08);
  chip.axis.crossVectors(normal, fragmentScratchTangent).normalize();
  chip.spin = (index % 2 ? 1 : -1) * (0.73 + 0.61 * random()) * Math.min(31, 0.58 / chip.size);
}

export const screeScratchLean = new Vector3();
export const screeScratchSide = new Vector3();
export const screeScratchFacing = new Vector3();
export const screeScratchTwist = new Quaternion();
/** Number of loose scree chips kept by the scree pool. */
export const SCREE_LOOSE_CAPACITY = 640;
/** Number of chips kept attached around torn holes by the scree pool. */
export const SCREE_SHOULDER_CAPACITY = 384;
/** How strongly a passing train throws resting chips of each material. */
export const fractureChipThrowFactor = (kind: string) =>
  kind === 'wood' ? 1.04 : kind === 'glass' ? 0.83 : kind === 'concrete' ? 0.39 : 0.51;

/** Wakes a sleeping chip when the train wake kicks it; `kickVelocity` receives the kick. */
export function kickSleepingFractureChip(chip: any, kickVelocity: Vector3, wake: any) {
  if (!chip.asleep || !wake.kick(chip, chip.pos, kickVelocity, chip.throwFactor)) return false;
  chip.velocity.copy(kickVelocity);
  chip.axis.set(kickVelocity.z, 0.057, -kickVelocity.x).normalize();
  chip.spin = kickVelocity.length() * 9.2;
  chip.bounces = chip.settle = chip.age = chip.drop = 0;
  chip.asleep = false;
  return true;
}

/** Simulates a chip for `duration` seconds in 1/120 s steps, keeping it clear of the train hull. */
export function simulateFractureChip(chip: any, duration: number, raycast: any, nav: any, wake: any) {
  for (let remaining = duration; remaining > 1e-7 && !chip.asleep && chip.active; remaining -= 1 / 120) {
    stepFractureChip(chip, Math.min(1 / 120, remaining), raycast, nav);
    if (wake.hull(chip.pos, chip.velocity, chip.size)) {
      chip.asleep = false;
      chip.settle = chip.drop = 0;
    }
  }
}

/**
 * Instanced chip pool ("scree"): keeps retired chips lying around, the scraps ripped from soft
 * finishes, and the chips left standing around torn holes. Rendered elsewhere from `slots`,
 * `shoulders` and the template geometry.
 */
export class FractureScreePool {
  templates: any[] = [];
  sources: Record<string, any[]> = {};
  slots: any[] = [];
  shoulders: any[] = [];
  version = 0;
  capacity = SCREE_LOOSE_CAPACITY + SCREE_SHOULDER_CAPACITY;
  declare cursor: number;
  declare tip: number;
  declare flying: number;
  declare sample: RandomSource;
  constructor() {
    const random = createFragmentRandom(33362);
    for (const [kind, profile] of Object.entries(SOFT_SCRAP_PROFILES)) {
      const colors: number[] = [];
      for (let index = 0; index < 6; index++) this.register(kind, buildFractureChip(kind, profile, random, colors), colors);
    }
  }
  reset() {
    this.slots.length = this.shoulders.length = this.cursor = this.tip = this.flying = 0;
    this.version++;
    this.sample = createFragmentRandom(3211785);
  }
  register(kind: string, chip: any, colors: number[]) {
    this.sources[kind] ??= [];
    this.sources[kind].push(chip);
    chip.model = this.templates.length;
    this.templates.push({ chip: chip, colors: colors });
  }
  /** Packs every template into 8 floats per vertex: position, packed colour+metal, normal, roughness. */
  geometry() {
    const data = new Float32Array(this.templates.length * 96 * 8);
    const words = new Uint32Array(data.buffer);
    const toByte = (value: number) => Math.round(clampFragmentValue(value, 0, 1) * 255);
    for (const { chip: chip, colors: colors } of this.templates) {
      const { indices: indices, normals: normals, points: points, model: model, start: start, profile: profile } = chip;
      if (indices.length > 96) throw Error(t('Fracture profile too large'));
      for (let index = 0; index < indices.length; index++) {
        const offset = (model * 96 + index) * 8;
        const colorOffset = (start + index) * 3;
        points[indices[index]].toArray(data, offset);
        words[offset + 3] =
          toByte(colors[colorOffset]) |
          (toByte(colors[colorOffset + 1]) << 8) |
          (toByte(colors[colorOffset + 2]) << 16) |
          (toByte(profile.metal) << 24);
        normals[(index / 3) | 0].toArray(data, offset + 4);
        data[offset + 7] = profile.rough;
      }
    }
    return { data: data, count: 96 };
  }
  /** Claims the next loose slot (recycling the oldest) and gives it the template's shape. */
  take(template: any) {
    const slot = (this.slots[this.cursor] ??= {
      pos: new Vector3(),
      velocity: new Vector3(),
      axis: new Vector3(),
      orientation: new Quaternion(),
      surface: new Vector3(),
      target: new Quaternion(),
    });
    if (slot.active && !slot.asleep) this.flying--;
    this.cursor = (this.cursor + 1) % SCREE_LOOSE_CAPACITY;
    slot.profile = template.profile;
    slot.points = template.points;
    slot.model = template.model;
    this.version++;
    return slot;
  }
  /** Copies a resting chip into the pool before its mesh slot is reused. */
  retire(chip: any) {
    if (!chip.active || !chip.asleep || chip.size < 0.012) return;
    const slot = this.take(chip);
    slot.pos.copy(chip.pos);
    slot.orientation.copy(chip.orientation);
    slot.throwFactor = chip.throwFactor;
    slot.frontWake = chip.frontWake;
    slot.backWake = chip.backWake;
    slot.kickedUntil = chip.kickedUntil;
    slot.size = chip.size;
    slot.active = slot.asleep = true;
  }
  /** Throws scraps of a soft finish from an impact. Returns false when the finish is not a soft one. */
  rip(finish: string, event: any, time: number, lowDetail: boolean, single: boolean) {
    const profile = SOFT_SCRAP_PROFILES[finish];
    if (!profile) return false;
    const random = this.sample;
    const templates = this.sources[finish];
    const count = single ? 1 : finish === 'film' || finish === 'sacking' ? 4 : 2;
    for (let index = 0; index < (lowDetail ? 1 : count) && this.flying < 9; index++) {
      const slot = this.take(templates[Math.floor(templates.length * random())]);
      launchFractureChip(slot, event, random, time, profile.radius * (0.51 + 0.58 * random()));
      slot.velocity.multiplyScalar(finish === 'film' ? 0.73 : 0.85);
      slot.throwFactor = Math.min(1.71, 0.69 + profile.drag * 0.37);
      this.flying++;
    }
    return true;
  }
  /** Plants chips around the edge of a torn hole (`anchor`), where the surface is still intact. */
  attach(
    anchor: any,
    raycast: any,
    material: string,
    tangent: Vector3,
    bitangent: Vector3,
    width: number,
    height: number,
    single?: boolean,
  ) {
    const templates = this.sources[material];
    if (!templates || material === 'glass' || (material === 'metal' && anchor.torn < 0.32)) return;
    const isWood = material === 'wood';
    const isConcrete = material === 'concrete';
    const softProfile = SOFT_SCRAP_PROFILES[material];
    const random = this.sample;
    const count = single ? 1 : (isWood ? 4 : isConcrete ? 2 : 1) + Math.floor(random() * 2 + anchor.torn * 1.41);
    const normal = anchor.normal;
    fragmentScratchDirection.copy(normal).negate();
    for (let index = 0; index < count; index++) {
      const angle = (FRAGMENT_TAU * (index + random())) / count;
      const across = isWood
        ? (index % 2 ? 1 : -1) * (0.109 + random() * 0.138)
        : (0.213 + 0.121 * random()) * Math.cos(angle);
      const up = isWood ? (0.5 - random()) * 0.64 : (0.217 + 0.146 * random()) * Math.sin(angle);
      fragmentScratchPoint.copy(anchor.center)
        .addScaledVector(tangent, width * across)
        .addScaledVector(bitangent, height * up)
        .addScaledVector(normal, 0.018);
      const hit = raycast(fragmentScratchPoint, fragmentScratchDirection, 0.024);
      if (
        !hit ||
        normal.dot(hit.normal) < 0.954 ||
        Math.abs(hit.distance - 0.018) > 0.0032 ||
        (softProfile
          ? raycast.finish({ ...hit, pos: fragmentScratchEdge.copy(fragmentScratchPoint).addScaledVector(normal, -hit.distance) })
          : hit.response || hit.material) !== material
      )
        continue;
      const shoulder = (this.shoulders[this.tip] ??= {
        pos: new Vector3(),
        orientation: new Quaternion(),
        active: true,
      });
      this.tip = (this.tip + 1) % SCREE_SHOULDER_CAPACITY;
      shoulder.anchor = anchor;
      shoulder.model = templates[Math.floor(templates.length * random())].model;
      shoulder.size = isWood
        ? height * (0.186 + 0.141 * random())
        : Math.min(width, height) * (0.054 + 0.092 * random());
      const lean = isWood ? (up > 0 ? -Math.PI * 0.5 : Math.PI * 0.5) + 0.19 * (random() - 0.5) : angle + 1.31;
      screeScratchLean.copy(tangent).multiplyScalar(Math.cos(lean)).addScaledVector(bitangent, Math.sin(lean));
      screeScratchSide.crossVectors(normal, screeScratchLean);
      screeScratchFacing
        .copy(screeScratchLean)
        .multiplyScalar(isWood ? -(0.23 + 0.46 * random()) : 0.31 * (0.5 - random()))
        .add(normal)
        .normalize();
      shoulder.orientation.setFromUnitVectors(FRAGMENT_AXIS_FORWARD, screeScratchFacing);
      fragmentScratchLocal.set(1, 0, 0).applyQuaternion(shoulder.orientation);
      const twist = Math.atan2(fragmentScratchLocal.dot(screeScratchSide), fragmentScratchLocal.dot(screeScratchLean));
      shoulder.orientation.premultiply(screeScratchTwist.setFromAxisAngle(screeScratchFacing, -twist));
      shoulder.pos
        .copy(fragmentScratchPoint)
        .addScaledVector(normal, -hit.distance + (isWood ? 0.016 : isConcrete ? -0.267 : -0.029) * shoulder.size);
      this.version++;
    }
  }
  update(dt: number, raycast: any, nav: any, wake: any) {
    if (!this.flying && !wake.live) return;
    for (const slot of this.slots) {
      if (!slot.active) continue;
      if (slot.asleep) {
        if (this.flying >= 9 || !kickSleepingFractureChip(slot, fragmentScratchTangent, wake)) continue;
        this.flying++;
      }
      simulateFractureChip(slot, dt, raycast, nav, wake);
      if (slot.asleep || !slot.active) this.flying--;
      this.version++;
    }
  }
}

/** Fixed pool of flying chips of one hard material, drawn as one dynamic mesh. */
export function createFractureChipPool(parent: Group, kind: string, profile: any, random: RandomSource, scree: any) {
  const colors: number[] = [];
  const chips: any[] = Array.from({ length: profile.limit }, () => buildFractureChip(kind, profile, random, colors));
  const batch = createFragmentBatchMesh(parent, profile.name, colors, profile.rough, profile.metal, kind === 'metal');
  const uvs = new BufferAttribute(new Float32Array(batch.p.count * 2), 2);
  for (const chip of chips)
    for (let index = 0; index < chip.indices.length; index++) {
      const point = chip.points[chip.indices[index]];
      uvs.setXY(chip.start + index, 0.5 + 0.37 * point.x + 0.18 * point.z, 0.5 + 0.39 * point.y - 0.21 * point.z);
    }
  batch.mesh.geometry.setAttribute('uv', uvs);
  batch.mesh.material.normalScale.setScalar(kind === 'glass' ? 0.045 : kind === 'tile' ? 0.13 : 0.49);
  const kickVelocity = new Vector3();
  for (const chip of chips) {
    chip.throwFactor = fractureChipThrowFactor(kind);
    scree?.register(kind, chip, colors);
  }
  let cursor = 0;
  return {
    add(event: any, time: number, eventRandom: RandomSource, count: number, scale: number) {
      for (let index = 0; index < count; index++) {
        const sizeFactor = index === 0 ? 0.79 + 0.21 * eventRandom() : 0.25 + 0.55 * eventRandom() ** 1.18;
        const chip = chips[cursor];
        scree?.retire(chip);
        cursor = (cursor + 1) % chips.length;
        launchFractureChip(chip, event, eventRandom, time, profile.radius * sizeFactor * scale);
        if (event.window || (event.movingTrain && kind === 'glass')) aimFractureChipFromHoleRim(chip, event, eventRandom, index, count);
      }
    },
    update(dt: number, raycast: any, nav: any, wake: any) {
      let anyNear = false;
      let dirty = false;
      let kicked = 0;
      let drawCount = 0;
      for (const chip of chips) {
        if (!chip.active) continue;
        if (kicked < 5 && kickSleepingFractureChip(chip, kickVelocity, wake)) kicked++;
        if (!chip.asleep && (dt || chip.pending !== null)) {
          const duration = chip.pending ?? dt;
          chip.pending = null;
          simulateFractureChip(chip, duration, raycast, nav, wake);
          writeFractureChipVertices(batch, chip);
          dirty = true;
        }
        if (chip.active) {
          drawCount = chip.start + chip.indices.length;
          if (fragmentCameraPosition.distanceToSquared(chip.pos) < 784) anyNear = true;
        }
      }
      batch.mesh.visible = anyNear;
      if (dirty) {
        const geometry = batch.mesh.geometry;
        geometry.userData.dynamicCount = drawCount;
        geometry.setDrawRange(0, drawCount);
        batch.flush();
      }
    },
    reset() {
      cursor = 0;
      for (const chip of chips) chip.active = false;
      batch.clear();
    },
  };
}

/** Raised rim and crack decals left around bullet holes, per material. */
export const FRACTURE_RIM_PROFILES: Record<string, any> = {
  tile: { slots: 14, size: 0.042, rays: 6, colors: [4273446, 11836279, 11120290, 2630942] },
  concrete: { slots: 11, size: 0.032, rays: 3, colors: [4011308, 8616037, 6314576, 2236184] },
  glass: { slots: 10, size: 0.043, rays: 13, colors: [3560275, 9483951, 5796981, 9023661] },
  metal: { slots: 9, size: 0.019, rays: 0, colors: [4534563, 12167315, 9327406, 2170137] },
};

/**
 * Builds one rim decal in unit space: a ragged raised ring plus radiating cracks. Appends its
 * per-vertex colours to `colors`.
 */
export function buildFractureRim(kind: string, profile: any, random: RandomSource, colors: number[]) {
  const start = colors.length / 3;
  const isGlass = kind === 'glass';
  const anchors: any[] = [];
  const triangles: any[] = [];
  const color = new Color();
  function addAnchor(angle: number, radius: number) {
    const anchor = {
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      angle: angle,
      radius: radius,
      world: new Vector3(),
    };
    anchors.push(anchor);
    return anchor;
  }
  const corner = (anchor: any, height: number, offsetX = 0, offsetY = 0) => ({
    p: anchor,
    height: height,
    x: offsetX,
    y: offsetY,
  });
  function addTriangle(a: any, b: any, c: any, colorIndex: number, shade: number) {
    triangles.push(a, b, c);
    color.setHex(profile.colors[colorIndex]).multiplyScalar(shade);
    for (let vertex = 0; vertex < 3; vertex++) {
      const tint = 0.46 + random() * 0.54;
      colors.push(color.r * tint, color.g * tint, color.b * tint);
    }
  }
  const segments = (kind === 'metal' ? 10 : 16) + Math.floor(4 * random());
  const ring: any[] = [];
  for (let segment = 0; segment < segments; segment++) {
    const angle = (FRAGMENT_TAU * (segment + 0.53 * (random() - 0.5))) / segments;
    const reach = 0.59 + 0.42 * random();
    const innerAnchor = addAnchor(angle, reach * (0.34 + 0.19 * random()));
    const outerAnchor = addAnchor(angle + 0.09 * (random() - 0.5), reach);
    ring.push({
      inner: corner(innerAnchor, 0.008),
      ridge: corner(
        innerAnchor,
        0.029 + random() * 0.067,
        (outerAnchor.x - innerAnchor.x) * 0.54,
        (outerAnchor.y - innerAnchor.y) * 0.54,
      ),
      outer: corner(outerAnchor, 0),
    });
  }
  for (let segment = 0; segment < segments; segment++) {
    const current = ring[segment];
    const next = ring[(segment + 1) % segments];
    const shade = 0.36 + 0.61 * random();
    if (!(random() < 0.09)) {
      addTriangle(current.inner, current.ridge, next.inner, 0, shade);
      addTriangle(next.inner, current.ridge, next.ridge, 1, shade);
      if (random() < 0.59) addTriangle(current.ridge, current.outer, next.ridge, 2, shade);
      if (random() < 0.39) addTriangle(next.ridge, current.outer, next.outer, 1, shade * 0.67);
    }
  }
  function addCrack(from: any, to: any, fromHalfWidth: number, toHalfWidth: number) {
    const length = Math.max(0.001, Math.hypot(to.x - from.x, to.y - from.y));
    const sideX = (from.y - to.y) / length;
    const sideY = (to.x - from.x) / length;
    const edge = (anchor: any, halfWidth: number) => corner(anchor, 0.007, sideX * halfWidth, sideY * halfWidth);
    const fromLeft = edge(from, fromHalfWidth);
    const fromRight = edge(from, -fromHalfWidth);
    const toLeft = edge(to, toHalfWidth);
    const toRight = edge(to, -toHalfWidth);
    const shade = isGlass ? 0.09 + 0.81 * random() ** 2 : 0.53 + 0.42 * random();
    addTriangle(fromLeft, fromRight, toLeft, 3, shade);
    if (toHalfWidth > 0) addTriangle(toLeft, fromRight, toRight, 3, shade);
    if (!isGlass && random() < 0.41) addTriangle(fromLeft, toLeft, edge(from, fromHalfWidth * 2.45), 1, shade * 0.76);
  }
  const previousRay: any[] = [];
  for (let ray = 0; ray < profile.rays; ray++) {
    let angle = (FRAGMENT_TAU * (ray + (random() - 0.5) * 0.93)) / profile.rays;
    const reach = (isGlass ? 0.82 : 0.59) + (isGlass ? 3.9 : 1.86) * random() ** 1.49;
    let from = addAnchor(angle, 0.48);
    const steps = 3 + Math.ceil(reach * 0.87);
    const baseHalfWidth = (isGlass ? 0.018 : 0.024) * (0.61 + random() * 0.71);
    for (let step = 0; step < steps; step++) {
      angle += ((random() - 0.5) * (isGlass ? 0.28 : 0.43)) / Math.max(1, from.radius);
      const radius = 0.6 + ((step + 0.75 + random() * 0.37) / steps) * reach;
      const to = addAnchor(angle, radius);
      const halfWidth = baseHalfWidth * (1 - (0.49 * step) / steps);
      addCrack(from, to, halfWidth, halfWidth * (step === steps - 1 ? 0 : 0.82));
      if (isGlass && step < 3) {
        const neighbour = previousRay[step];
        if (neighbour && random() < 0.53 && angle - neighbour.angle > 0.2 && angle - neighbour.angle < 0.92) {
          const bridge = addAnchor((angle + neighbour.angle) * 0.5, (radius + neighbour.radius) * (0.385 + random() * 0.14));
          addCrack(neighbour, bridge, 0.012, 0.01);
          addCrack(bridge, to, 0.01, 0.005);
        }
        previousRay[step] = to;
      }
      if (step < steps - 1 && random() < (isGlass ? 0.36 : 0.22)) {
        const turn = ((random() < 0.5 ? -1 : 1) * (0.17 + random() * 0.25)) / radius;
        const branch = addAnchor(angle + turn, radius + 0.12 + random() * 0.32);
        addCrack(to, branch, halfWidth * 0.83, halfWidth * 0.44);
        addCrack(branch, addAnchor(angle + turn * 1.37, branch.radius + 0.34 * random()), halfWidth * 0.56, 0);
      }
      from = to;
    }
  }
  const farthestBySector: any[] = [];
  for (const anchor of anchors) {
    const sector = (anchor.sector = Math.floor((anchor.angle / FRAGMENT_TAU) * 12 + 12) % 12);
    if (anchor.radius > 1 && (!farthestBySector[sector] || farthestBySector[sector].radius < anchor.radius))
      farthestBySector[sector] = anchor;
  }
  const probes = ring
    .filter((_segment, index) => index % 2 === 0)
    .map((segment) => segment.outer.p)
    .concat(farthestBySector.filter(Boolean));
  return { start: start, anchors: anchors, triangles: triangles, probes: probes, center: new Vector3(), active: false };
}

/** Pools of rim decals for every material, drawn as one dynamic mesh. */
export function createFractureRimPools(parent: Group, random: RandomSource) {
  const colors: number[] = [];
  const rims: any[] = [];
  const pools: Record<string, any> = {};
  for (const [kind, profile] of Object.entries(FRACTURE_RIM_PROFILES)) {
    const pool = Array.from({ length: profile.slots }, () => buildFractureRim(kind, profile, random, colors));
    rims.push(...pool);
    pools[kind] = { pool: pool, profile: profile, cursor: 0 };
  }
  const batch = createFragmentBatchMesh(parent, 'Fractured rims', colors, 0.58, 0.08, true);
  const uvs = new BufferAttribute(new Float32Array(batch.p.count * 2), 2);
  for (const rim of rims)
    for (let index = 0; index < rim.triangles.length; index++) {
      const corner = rim.triangles[index];
      uvs.setXY(rim.start + index, 0.62 * (corner.p.x + corner.x), 0.62 * (corner.p.y + corner.y));
    }
  batch.mesh.geometry.setAttribute('uv', uvs);
  batch.mesh.material.normalScale.setScalar(0.52);
  const tangent = new Vector3();
  const bitangent = new Vector3();
  const cornerA = new Vector3();
  const cornerB = new Vector3();
  const cornerC = new Vector3();
  function placeCorner(target: Vector3, corner: any, scale: number) {
    target
      .copy(corner.p.world)
      .addScaledVector(tangent, scale * corner.x)
      .addScaledVector(bitangent, scale * corner.y)
      .addScaledVector(fragmentScratchNormal, 0.00152 + scale * corner.height);
  }
  return {
    add(event: any, raycast: any, eventRandom: RandomSource, scale: number) {
      const entry = pools[event.material];
      if (!entry || fragmentCameraPosition.distanceToSquared(event.pos) > 324) return;
      const { pool: pool, profile: profile } = entry;
      const size = profile.size * scale * (0.84 + eventRandom() * 0.33);
      if (pool.some((other: any) => other.active && other.center.distanceToSquared(event.pos) < size * size * 0.59))
        return;
      const rim = pool[entry.cursor];
      entry.cursor = (entry.cursor + 1) % pool.length;
      rim.active = true;
      rim.center.copy(event.pos);
      fragmentScratchNormal.copy(event.normal);
      tangent
        .copy(Math.abs(fragmentScratchNormal.y) > 0.81 ? FRAGMENT_AXIS_FORWARD : FRAGMENT_AXIS_UP)
        .cross(fragmentScratchNormal)
        .normalize()
        .applyAxisAngle(fragmentScratchNormal, eventRandom() * FRAGMENT_TAU);
      bitangent.crossVectors(fragmentScratchNormal, tangent);
      fragmentScratchDirection.copy(fragmentScratchNormal).negate();
      for (const anchor of rim.anchors) {
        anchor.world
          .copy(event.pos)
          .addScaledVector(tangent, size * anchor.x)
          .addScaledVector(bitangent, size * anchor.y);
        anchor.valid = true;
      }
      if (raycast) {
        // Probe the outline; sectors whose probe leaves the surface get every anchor re-checked.
        let suspectSectors = 0;
        for (const probe of rim.probes) {
          fragmentScratchPoint.copy(probe.world).addScaledVector(fragmentScratchNormal, 0.021);
          const hit = raycast(fragmentScratchPoint, fragmentScratchDirection, 0.022);
          if (
            !hit ||
            hit.material !== event.material ||
            fragmentScratchNormal.dot(hit.normal) < 0.9997 ||
            Math.abs(hit.distance - 0.021) > 32e-5
          )
            suspectSectors |= (1 << probe.sector) | (1 << ((probe.sector + 1) % 12)) | (1 << ((probe.sector + 11) % 12));
        }
        if (suspectSectors)
          for (const anchor of rim.anchors) {
            if (!(suspectSectors & (1 << anchor.sector))) continue;
            fragmentScratchPoint.copy(anchor.world).addScaledVector(fragmentScratchNormal, 0.021);
            const hit = raycast(fragmentScratchPoint, fragmentScratchDirection, 0.029);
            anchor.valid =
              !!hit &&
              hit.material === event.material &&
              fragmentScratchNormal.dot(hit.normal) > 0.89 &&
              Math.abs(hit.distance - 0.021) < 0.0045;
            if (anchor.valid) anchor.world.addScaledVector(fragmentScratchNormal, 0.021 - hit.distance);
          }
      }
      const triangles = rim.triangles;
      for (let index = 0; index < triangles.length; index += 3) {
        const vertex = rim.start + index;
        if (!triangles[index].p.valid || !triangles[index + 1].p.valid || !triangles[index + 2].p.valid) {
          batch.p.array.fill(0, vertex * 3, (vertex + 3) * 3);
          continue;
        }
        placeCorner(cornerA, triangles[index], size);
        placeCorner(cornerB, triangles[index + 1], size);
        placeCorner(cornerC, triangles[index + 2], size);
        batch.p.setXYZ(vertex, cornerA.x, cornerA.y, cornerA.z);
        batch.p.setXYZ(vertex + 1, cornerB.x, cornerB.y, cornerB.z);
        batch.p.setXYZ(vertex + 2, cornerC.x, cornerC.y, cornerC.z);
        fragmentScratchLocal.subVectors(cornerB, cornerA).cross(fragmentScratchEdge.subVectors(cornerC, cornerA)).normalize();
        for (let offset = 0; offset < 3; offset++)
          batch.n.setXYZ(vertex + offset, fragmentScratchLocal.x, fragmentScratchLocal.y, fragmentScratchLocal.z);
      }
      batch.flush();
    },
    update() {
      batch.mesh.visible = rims.some((rim) => rim.active && fragmentCameraPosition.distanceToSquared(rim.center) < 400);
    },
    reset() {
      for (const entry of Object.values(pools)) entry.cursor = 0;
      for (const rim of rims) rim.active = false;
      batch.clear();
    },
  };
}

/**
 * Station fragment system: turns impact, breach and failure events into flying chips and rim
 * decals. With `withScree` the chips persist in an instanced scree pool instead of rim decals.
 */
export function createStationFragments(withScree = false) {
  const root = new Group();
  root.name = 'Station fragments';
  const wake = new DebrisPressureField();
  const buildRandom = createFragmentRandom(712619);
  const chipPools: Record<string, any> = {};
  const scree = withScree ? new FractureScreePool() : null;
  for (const [kind, profile] of Object.entries(HARD_CHIP_PROFILES))
    chipPools[kind] = createFractureChipPool(root, kind, profile, buildRandom, scree);
  const rims = withScree ? null : createFractureRimPools(root, buildRandom);
  const textures = createFractureNoiseTextures();
  for (const child of root.children) Object.assign((child as any).material, textures);
  const systems: any[] = [...Object.values(chipPools), scree || rims];
  let handled: WeakSet<object>;
  let lastTime: number;
  let eventRandom: RandomSource;
  let pelletTime: number;
  let pelletCount: number;
  function reset() {
    lastTime = pelletTime = -1;
    pelletCount = 0;
    wake.reset();
    eventRandom = createFragmentRandom(82751);
    handled = new WeakSet();
    for (const system of systems) system.reset();
  }
  reset();
  function update(state: any, frameDelta: number, view: any, raycast: any) {
    const time = state.time;
    if (time < lastTime) reset();
    if (time === lastTime) return;
    const dt = clampFragmentValue(lastTime < 0 ? frameDelta : time - lastTime, 0, 0.25);
    lastTime = time;
    if (view?.camera?.matrixWorld) fragmentCameraPosition.setFromMatrixPosition(view.camera.matrixWorld);
    else fragmentCameraPosition.copy(state.camera);
    wake.sample(state, dt, raycast);
    const lowDetail = view?.values?.[183] < 1;
    for (const event of state.events) {
      if (handled.has(event)) continue;
      if (event.type === 'breach' && event.glass) {
        handled.add(event);
        if (fragmentCameraPosition.distanceToSquared(event.pos) < 625) {
          const normal = { x: -1, y: 0, z: 0 };
          chipPools.glass.add(
            { ...event, window: true, normal: normal, dir: { x: 1, y: 0, z: 0 } },
            time,
            eventRandom,
            lowDetail ? 12 : 25,
            2.1,
          );
        }
        continue;
      }
      if (event.type === 'failure' && (event.kind === 'panel' || event.kind === 'fuel')) {
        handled.add(event);
        if (fragmentCameraPosition.distanceToSquared(event.pos) < 784) {
          const burst = { ...event, normal: FRAGMENT_AXIS_UP, dir: FRAGMENT_AXIS_DOWN };
          chipPools.concrete.add(burst, time, eventRandom, lowDetail ? 4 : 9, 1.56);
          chipPools.metal.add(burst, time, eventRandom, lowDetail ? 3 : 7, 1.8);
        }
        continue;
      }
      if (event.type !== 'impact') continue;
      handled.add(event);
      const material = event.material === 'gravel' ? 'concrete' : event.material;
      if (!chipPools[material]) continue;
      const distanceSquared = fragmentCameraPosition.distanceToSquared(event.pos);
      if (distanceSquared > 784) continue;
      const isShotgun = event.weapon === 'shotgun';
      if (event.time !== pelletTime) {
        pelletTime = event.time;
        pelletCount = 0;
      }
      const isExtraPellet = isShotgun && pelletCount++ > 0;
      if (scree && raycast?.finish && scree.rip(raycast.finish(event), event, time, lowDetail, isExtraPellet)) continue;
      const response = material === 'metal' ? getHitImpactSurface(event) : material;
      if (response === 'soft') continue;
      const pool = chipPools[response];
      const source = response === 'glass' && event.movingTrain ? describeTrainGlassHit(event, state.line) : event;
      let count = distanceSquared > 225 ? 2 : Math.ceil(HARD_CHIP_PROFILES[response].count * (lowDetail ? 0.61 : 1));
      let scale = (isExtraPellet ? 0.45 : isShotgun ? 0.84 : 1) * (event.material === 'gravel' ? 0.78 : 1);
      if (source.lip) {
        const spent = source.spent;
        count = spent ? 2 : Math.ceil(count * (0.66 + source.lip * 4.52));
        scale *= spent ? 0.47 : 0.691 + source.lip * 4.94;
      }
      if (
        rims &&
        response === material &&
        !event.window &&
        !event.movingTrain &&
        !event.hazard &&
        (!isExtraPellet || pelletCount <= 4 || response === 'glass')
      )
        rims.add(event, raycast, eventRandom, scale);
      pool.add(source, time, eventRandom, isExtraPellet ? 1 : count, scale);
    }
    for (const system of systems) system.update(dt, raycast, state.nav, wake);
  }
  return { root: root, update: update, reset: reset, scree: scree };
}
