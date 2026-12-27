import {
  BufferAttribute,
  BufferGeometry,
  Group,
  LatheGeometry,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector2,
  Vector3,
} from 'three';
import { DebrisPressureField } from './skeleton-rest-train-wake-kick';
import { MAGAZINE_DROP_RELOAD_PROGRESS } from './weapon-viewmodel-pose';

export const { abs: casingAbs, min: casingMin, max: casingMax, sqrt: casingSqrt } = Math;

export const clampSymmetric = (value: number, limit: number): number => casingMin(limit, casingMax(-limit, value));

export const settleMoveScratch = new Vector3();

export const casingSeparationScratch = new Vector3();

export const floorProbeScratch = new Vector3();

export const settleSideAxisScratch = new Vector3();

export const SETTLE_DOWN_AXIS = new Vector3(0, -1, 0);

export const settleCandidateScratch = new Vector3();

export const settleBestScratch = new Vector3();

/** Sleeping casings near the one currently being settled. */
export const restingCasingNeighbours: any[] = [];

/**
 * How clear a casing lying at `position` is of its resting neighbours:
 * 1 when free, less than 1 when its capsule overlaps one of them.
 */
export function casingNeighbourClearance(position: Vector3, casing: any): number {
  let clearance = 1;
  const axis = casing.long;
  const halfLength = casing.length - 0.33 * casing.radius;
  for (const other of restingCasingNeighbours) {
    const otherAxis = other.long;
    const otherHalfLength = other.length - 0.33 * other.radius;
    casingSeparationScratch.subVectors(position, other.p);
    const reach = halfLength + otherHalfLength + casing.radius + other.radius + 0.001;
    if (casingSeparationScratch.lengthSq() > reach * reach) continue;
    const alongSelf = axis.dot(casingSeparationScratch);
    const alongOther = otherAxis.dot(casingSeparationScratch);
    const axesDot = axis.dot(otherAxis);
    const denominator = 1 - axesDot * axesDot;
    let selfT = denominator < 1e-5 ? 0 : clampSymmetric((axesDot * alongOther - alongSelf) / denominator, halfLength);
    const otherT = clampSymmetric(alongOther + axesDot * selfT, otherHalfLength);
    selfT = clampSymmetric(axesDot * otherT - alongSelf, halfLength);
    casingSeparationScratch.addScaledVector(axis, selfT).addScaledVector(otherAxis, -otherT);
    const minDistance = casing.radius + other.radius + 32e-5;
    clearance = casingMin(clearance, casingSeparationScratch.lengthSq() / (minDistance * minDistance));
  }
  return clearance;
}

/** Height correction that rests a casing on the floor under its centre and both ends. */
export function casingFloorLift(position: Vector3, casing: any, trace: any): number {
  if (!trace) return 0;
  let lift = -Infinity;
  const halfLength = casing.length - casing.radius * 0.42;
  for (let end = -1; end <= 1; end++) {
    floorProbeScratch.copy(position).addScaledVector(casing.long, end * halfLength);
    floorProbeScratch.y += 0.023;
    const hit = trace(floorProbeScratch, SETTLE_DOWN_AXIS, casing.radius + 0.062);
    if (!hit || hit.normal.y < 0.59) continue;
    const correction = 0.023 - hit.distance + (casing.radius + 48e-5) / hit.normal.y;
    lift = casingMax(lift, correction);
  }
  return lift;
}

/** Settles a casing that just fell asleep: seats it on the floor and nudges it off its neighbours. */
export function settleRestingCasing(casing: any, lists: any[][], trace: any): void {
  casing.long ??= new Vector3();
  casing.long.set(0, 0, 1).applyQuaternion(casing.q);
  restingCasingNeighbours.length = 0;
  for (const list of lists)
    for (const other of list) {
      if (other === casing || !other.active || !other.asleep || !other.long) continue;
      if (casing.p.distanceToSquared(other.p) < 0.024) restingCasingNeighbours.push(other);
    }
  const lift = casingFloorLift(casing.p, casing, trace);
  if (casingAbs(lift) < 0.029) casing.p.y += lift;
  let clearance = casingNeighbourClearance(casing.p, casing);
  if (clearance >= 1) {
    restingCasingNeighbours.length = 0;
    return;
  }
  settleSideAxisScratch.crossVectors(casing.long, casing.surface).normalize();
  settleBestScratch.copy(casing.p);
  for (let attempt = 0; attempt < 16; attempt++) {
    const angle = 2.39996323 * attempt + 6.283185 * casing.phase;
    const offset = casingSqrt(attempt + 1) * casingMin(0.021, 0.0094 + casing.radius * 0.54);
    settleCandidateScratch.copy(casing.p)
      .addScaledVector(settleSideAxisScratch, Math.cos(angle) * offset)
      .addScaledVector(casing.long, Math.sin(angle) * offset);
    if (casingNeighbourClearance(settleCandidateScratch, casing) <= clearance) continue;
    const candidateLift = casingFloorLift(settleCandidateScratch, casing, trace);
    if (casingAbs(candidateLift) > 0.011) continue;
    settleMoveScratch.subVectors(settleCandidateScratch, casing.p);
    const moveLength = settleMoveScratch.length();
    if (trace?.(casing.p, settleMoveScratch.multiplyScalar(1 / moveLength), moveLength)) continue;
    settleCandidateScratch.y += candidateLift;
    const candidateClearance = casingNeighbourClearance(settleCandidateScratch, casing);
    if (!(candidateClearance <= clearance)) {
      settleBestScratch.copy(settleCandidateScratch);
      clearance = candidateClearance;
      if (clearance >= 1) break;
    }
  }
  casing.p.copy(settleBestScratch);
  restingCasingNeighbours.length = 0;
}

/** Lathe profile of a rifle case: [radius mm, height mm, texture row]. */
export const RIFLE_CASE_PROFILE: number[][] = [
    [-8, 0, 8],
    [-21.8, 2.75, 37],
    [-22.35, 2.81, 46],
    [-22.4, 3.12, 49],
    [-22.27, 3.23, 53],
    [-19.2, 3.26, 68],
    [-16.66, 4.51, 81],
    [-16.25, 4.6, 85],
    [18.31, 4.8, 353],
    [18.73, 4.78, 360],
    [19.24, 4.12, 365],
    [20.17, 4.1, 377],
    [20.61, 4.88, 384],
    [22.08, 4.9, 405],
    [22.39, 4.58, 415],
    [22.39, 2.26, 462],
    [22.21, 2.09, 468],
    [22.44, 1.98, 475],
    [22.49, 0.68, 490],
    [22.1, 0, 504],
];

export const MARKSMAN_CASE_PROFILE: number[][] = RIFLE_CASE_PROFILE.map(([radius, height, row]) => [radius * 1.15, height * 1.24, row]);

/** Lathe profile of a pistol-calibre case: [radius mm, height mm]. */
export const SMG_CASE_PROFILE: number[][] = [
    [-2, 0],
    [-9.2, 4.09],
    [-9.54, 4.18],
    [-9.58, 4.47],
    [-9.29, 4.66],
    [-7.9, 4.73],
    [-6.94, 4.74],
    [-6.72, 4.74],
    [6.6, 4.83],
    [6.8, 4.83],
    [7.18, 4.24],
    [7.69, 4.21],
    [8.1, 4.96],
    [9.22, 4.94],
    [9.49, 4.68],
    [9.49, 2.43],
    [9.34, 2.16],
    [9.51, 1.89],
    [9.57, 0.7],
    [9.25, 0],
];

/** Lathe profile of a shotgun hull: [radius mm, height mm, texture row]. */
export const SHOTGUN_HULL_PROFILE: number[][] = [
    [-2, 0, 8],
    [-33.8, 8.91, 40],
    [-35, 9.23, 47],
    [-34.78, 9.67, 50],
    [-32, 9.91, 62],
    [19.83, 9.91, 301],
    [20.07, 10.15, 305],
    [20.56, 10.22, 311],
    [32.37, 10.24, 376],
    [33.12, 10.98, 384],
    [34.66, 10.98, 405],
    [35, 10.49, 415],
    [35, 3.95, 462],
    [34.78, 3.63, 468],
    [34.98, 3.47, 475],
    [35, 0.96, 490],
    [34.36, 0, 504],
];

interface MagazineShape {
  key: string;
  center: Vector3;
  length: number;
  depth: number;
}

export const DROPPED_MAGAZINE_SHAPES: Record<string, MagazineShape> = {
  carbine: { key: 'r', center: new Vector3(0, -0.1215, -0.0853), length: 0.106, depth: 0.0504 },
  marksman: { key: 'v', center: new Vector3(0, -0.109, -0.081), length: 0.096, depth: 0.049 },
  smg: { key: 'k', center: new Vector3(0, -0.139, -0.102), length: 0.126, depth: 0.077 },
};

export const CASING_LONG_AXIS = new Vector3(0, 0, 1);

export const MAGAZINE_FLAT_AXIS = new Vector3(1, 0, 0);

export const CASING_UP_AXIS = new Vector3(0, 1, 0);

export const CASING_DOWN_AXIS = new Vector3(0, -1, 0);

export const casingFloorProbeOrigin = new Vector3();

export const casingTravelDirection = new Vector3();

export const casingHitNormal = new Vector3();

export const casingVectorScratch = new Vector3();

export const casingQuaternionScratch = new Quaternion();

export const casingLayFlatScratch = new Vector3();

/** One dynamic mesh that draws every ejected case of a kind (brass or shotgun hulls). */
export function createCasingBatchMesh(parent: any, profile: number[][], capacity: number, isShotgun: boolean, material?: any) {
  function buildLathe(points: number[][]): LatheGeometry {
    const lathe = new LatheGeometry(
      points.map(([radius, height]) => new Vector2(height * 0.001, radius * 0.001)),
      isShotgun ? 20 : 16,
    );
    lathe.normalizeNormals();
    lathe.rotateX(Math.PI * 0.5);
    return lathe;
  }
  const baseGeometry = buildLathe(profile);
  const variantAttributes: any = isShotgun
    ? {}
    : { marksman: buildLathe(MARKSMAN_CASE_PROFILE).attributes, smg: buildLathe(SMG_CASE_PROFILE).attributes };
  const { position: basePosition, uv: baseUv } = baseGeometry.attributes;
  const baseIndices = baseGeometry.index!.array;
  const vertexCount = basePosition.count;
  const geometry = new BufferGeometry();
  const colors = new Float32Array(vertexCount * 3 * capacity);
  const uvs = new Float32Array(vertexCount * 2 * capacity);
  const indices = new Uint16Array(baseIndices.length * capacity);
  const positions = new BufferAttribute(new Float32Array(vertexCount * 3 * capacity), 3);
  const normals = new BufferAttribute(new Float32Array(vertexCount * 3 * capacity), 3);
  for (let vertex = 0; vertex < normals.count; vertex++) normals.setZ(vertex, 1);
  for (let slot = 0; slot < capacity; slot++) {
    for (let i = 0; i < baseIndices.length; i++) indices[slot * baseIndices.length + i] = slot * vertexCount + baseIndices[i];
    const uOffset = ((slot * 89) % 256) / 256;
    const tint = 0.954 + 0.042 * Math.sin(slot * 17);
    for (let i = 0; i < vertexCount; i++) {
      const vertex = slot * vertexCount + i;
      uvs[vertex * 2] = 1 - baseUv.getX(i) + uOffset;
      uvs[vertex * 2 + 1] = (profile[i % profile.length][2] + (isShotgun ? 512 : 0)) / 1024;
      colors[vertex * 3] = 0.48 + 0.52 * tint;
      colors[vertex * 3 + 1] = tint;
      colors[vertex * 3 + 2] = tint * tint;
    }
  }
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.setAttribute('position', positions);
  geometry.setAttribute('normal', normals);
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  geometry.userData.dynamic = true;
  geometry.userData.dynamicCount = 0;
  geometry.setDrawRange(0, 0);
  const mesh = new Mesh(
    geometry,
    material ??
      new MeshStandardMaterial({
        color: isShotgun ? 10891554 : 12226641,
        vertexColors: true,
        roughness: isShotgun ? 0.48 : 0.31,
        metalness: isShotgun ? 0.23 : 0.82,
      }),
  );
  mesh.userData.caseBatch = true;
  mesh.name = isShotgun ? 'Spent F12 hulls' : 'Ejected brass';
  mesh.userData.noShadow = true;
  mesh.frustumCulled = false;
  mesh.visible = false;
  parent.add(mesh);
  const scratch = new Vector3();
  return {
    mesh: mesh,
    finish(usedSlots: number, visible: boolean): void {
      mesh.visible = visible;
      geometry.userData.dynamicCount = vertexCount * usedSlots;
      geometry.setDrawRange(0, baseIndices.length * usedSlots);
    },
    write(slot: number, casing: any): void {
      const firstVertex = vertexCount * slot;
      if (casing) {
        const { position: sourcePosition, normal: sourceNormal } = variantAttributes[casing.weapon] ?? baseGeometry.attributes;
        for (let i = 0; i < vertexCount; i++) {
          scratch
            .fromBufferAttribute(sourcePosition, i)
            .applyQuaternion(casing.q)
            .add(casing.p)
            .toArray(positions.array, 3 * (firstVertex + i));
          scratch
            .fromBufferAttribute(sourceNormal, i)
            .applyQuaternion(casing.q)
            .toArray(normals.array, 3 * (firstVertex + i));
        }
      } else {
        positions.array.fill(0, 3 * firstVertex, 3 * (firstVertex + vertexCount));
        for (let vertex = firstVertex; vertex < firstVertex + vertexCount; vertex++) normals.setXYZ(vertex, 0, 0, 1);
      }
      positions.needsUpdate = normals.needsUpdate = true;
    },
  };
}

/** Half extent of a casing or magazine along a world direction. */
export function casingExtentAlong(item: any, direction: Vector3): number {
  casingVectorScratch.copy(direction).applyQuaternion(casingQuaternionScratch.copy(item.q).invert());
  return item.magazine
    ? 0.0178 * Math.abs(casingVectorScratch.x) + (item.length - 0.005) * Math.abs(casingVectorScratch.y) + item.depth * Math.abs(casingVectorScratch.z)
    : item.radius + (item.length - item.radius) * Math.abs(casingVectorScratch.z);
}

/** Starts the short blend that lays an item flat on the surface it came to rest on. */
export function beginCasingLanding(item: any, normal: Vector3): void {
  const axis = casingVectorScratch.copy(item.magazine ? MAGAZINE_FLAT_AXIS : CASING_LONG_AXIS).applyQuaternion(item.q);
  if (item.magazine) {
    if (axis.dot(normal) < 0) axis.negate();
    casingQuaternionScratch.setFromUnitVectors(axis, normal);
  } else {
    casingLayFlatScratch.copy(axis).addScaledVector(normal, -axis.dot(normal));
    if (casingLayFlatScratch.lengthSq() < 1e-6) casingLayFlatScratch.crossVectors(normal, MAGAZINE_FLAT_AXIS);
    casingQuaternionScratch.setFromUnitVectors(axis, casingLayFlatScratch.normalize());
  }
  item.target.copy(item.q).premultiply(casingQuaternionScratch);
  item.surface.copy(normal);
  item.landing = item.magazine ? 0.146 : 0.077;
}

/** Bounces an item off a surface, and lets it settle once the bounce is weak enough. */
export function bounceCasing(item: any, normal: Vector3, material: string): void {
  const approachSpeed = Math.max(0, -item.v.dot(normal));
  const isSoft = material === 'water' || material === 'gravel';
  const isFloor = normal.y > 0.59;
  const rebound = approachSpeed * (isSoft ? 0.12 : item.elasticity);
  const damping = isSoft ? 0.32 : isFloor ? (item.magazine ? 0.47 : 0.68) : 0.81;
  item.v.addScaledVector(normal, approachSpeed).multiplyScalar(damping).addScaledVector(normal, rebound);
  item.speed *= 0.68;
  item.hits++;
  if (isFloor && (rebound < 0.41 || item.hits > 6 || isSoft)) beginCasingLanding(item, normal);
}

/** One physics substep of a flying casing or magazine. */
export function stepCasingPhysics(item: any, dt: number, trace: any, state: any): void {
  if (item.landing > 0) {
    const surface = item.surface;
    const extentBefore = casingExtentAlong(item, surface);
    const blend = Math.min(1, dt / item.landing);
    item.q.slerp(item.target, blend * (2 - blend));
    item.p.addScaledVector(surface, casingExtentAlong(item, surface) - extentBefore);
    item.landing -= dt;
    item.asleep = item.landing <= 1e-6;
    return;
  }
  item.q.premultiply(casingQuaternionScratch.setFromAxisAngle(item.axis, item.speed * dt));
  item.v.y -= 9.81 * dt;
  const speed = item.v.length();
  if (speed < 1e-6) return;
  const travel = speed * dt;
  casingTravelDirection.copy(item.v).multiplyScalar(1 / speed);
  const hit = trace?.(item.p, casingTravelDirection, travel + 2.6 * item.length);
  item.p.addScaledVector(casingTravelDirection, travel);
  if (hit) {
    casingHitNormal.copy(hit.normal);
    const approach = -casingTravelDirection.dot(casingHitNormal);
    const penetration = casingExtentAlong(item, casingHitNormal) + (travel - hit.distance) * approach;
    if (approach > 0.04 && penetration >= 0) {
      item.p.addScaledVector(casingHitNormal, penetration + 6e-4);
      bounceCasing(item, casingHitNormal, hit.material);
      return;
    }
  }
  if (!trace || item.p.y < state.player.y + 0.11) {
    const groundY = state.nav?.ground?.(item.p.x, item.p.z);
    if (!Number.isFinite(groundY)) return;
    const extentUp = casingExtentAlong(item, CASING_UP_AXIS);
    if (item.p.y >= groundY + extentUp || item.v.y >= 0) return;
    casingFloorProbeOrigin.copy(item.p).addScaledVector(CASING_UP_AXIS, item.length + 0.051);
    const floorHit = trace?.(casingFloorProbeOrigin, CASING_DOWN_AXIS, item.length + 0.267);
    if (floorHit && floorHit.normal.y > 0.55) {
      casingHitNormal.copy(floorHit.normal);
      const penetration = casingExtentAlong(item, casingHitNormal) + (casingFloorProbeOrigin.y - floorHit.distance - item.p.y) * casingHitNormal.y;
      if (penetration > 0) {
        item.p.addScaledVector(casingHitNormal, penetration + 6e-4);
        bounceCasing(item, casingHitNormal, floorHit.material);
      }
      return;
    }
    item.p.y = groundY + extentUp + 5e-4;
    bounceCasing(item, CASING_UP_AXIS, 'concrete');
  }
}

/** A fresh, inactive casing ('carbine', 'shotgun') or dropped magazine ('magazine'). */
export function createCasingBody(kind: string): any {
  const isMagazine = kind === 'magazine';
  const isShotgun = kind === 'shotgun';
  return {
    p: new Vector3(),
    v: new Vector3(),
    axis: new Vector3(),
    q: new Quaternion(),
    target: new Quaternion(),
    surface: new Vector3(),
    landing: 0,
    pending: null,
    active: false,
    asleep: false,
    magazine: isMagazine,
    speed: 0,
    hits: 0,
    age: 0,
    length: isMagazine ? 0.106 : isShotgun ? 0.035 : 0.0225,
    radius: isMagazine ? 0.0178 : isShotgun ? 0.0106 : 0.00488,
    elasticity: isMagazine ? 0.235 : isShotgun ? 0.34 : 0.41,
  };
}

export const casingKickImpulse = new Vector3();

/** Drops the floor contact mark of an item that is about to move or be recycled. */
export function clearCasingContactMark(item: any): void {
  if (item.contact) {
    item.contact.n = 0;
    item.contact = null;
  }
}

/** Wakes a resting item when the train wake, a footstep or a blast kicks it. */
export function wakeCasingIfKicked(item: any, pressure: any): boolean {
  const scale = item.magazine ? 0.34 : item.weapon === 'shotgun' ? 0.71 : 0.97;
  if (!item.asleep || !pressure.kick(item, item.p, casingKickImpulse, scale)) return false;
  clearCasingContactMark(item);
  item.v.copy(casingKickImpulse);
  item.axis.set(casingKickImpulse.z, 0.11, -casingKickImpulse.x).normalize();
  item.speed = casingKickImpulse.length() * (item.magazine ? 3.5 : 12.87);
  item.landing = item.hits = 0;
  item.asleep = false;
  return true;
}

/** Advances an item by `dt` in fixed 1/120 s substeps until it falls asleep. */
export function advanceCasing(item: any, dt: number, trace: any, state: any, pressure: any): void {
  for (let remaining = dt; remaining > 1e-7 && !item.asleep; remaining -= 1 / 120) {
    stepCasingPhysics(item, Math.min(remaining, 1 / 120), trace, state);
    if (pressure.hull(item.p, item.v, item.radius)) {
      item.asleep = false;
      item.landing = 0;
    }
  }
}

/** Ring of up to 1024 casings that came to rest and were retired from the live pools. */
export class RestingCasingRing {
  slots: any[] = [];
  lists: any[][] = [this.slots];
  cursor = 0;
  version = 0;
  flying = 0;
  declare history: any;

  reset(): void {
    this.slots.length = this.cursor = this.flying = 0;
    this.version++;
  }

  /** Takes over a resting casing and hands back a free one for the live pool. */
  keep(casing: any, kind: string): any {
    if (!casing.active || !casing.asleep) return casing;
    this.version++;
    const recycled = this.slots[this.cursor] ?? createCasingBody(kind);
    clearCasingContactMark(recycled);
    if (recycled.active && !recycled.asleep) this.flying--;
    if (kind === 'shotgun') {
      recycled.radius = 0.0106;
      recycled.length = 0.035;
      recycled.elasticity = 0.34;
    } else recycled.elasticity = 0.41;
    this.slots[this.cursor] = casing;
    this.cursor = (this.cursor + 1) % 1024;
    recycled.active = false;
    recycled.pending = null;
    return recycled;
  }

  land(casing: any, trace: any): void {
    settleRestingCasing(casing, this.lists, trace);
    if (this.history && trace?.visit) casing.contact = this.history.contact(trace, casing);
  }

  step(dt: number, trace: any, state: any, pressure: any): void {
    if (!this.flying && !pressure.live) return;
    for (const casing of this.slots) {
      if (!casing.active) continue;
      if (casing.asleep) {
        if (this.flying >= 12 || !wakeCasingIfKicked(casing, pressure)) continue;
        this.flying++;
      }
      casing.age += dt;
      advanceCasing(casing, dt, trace, state, pressure);
      if (casing.p.y < -6) casing.active = false;
      if (casing.asleep && casing.active) this.land(casing, trace);
      if (casing.asleep || !casing.active) this.flying--;
      this.version++;
    }
  }
}

/**
 * Low-poly casing meshes (rifle, marksman, pistol, shotgun) packed as
 * 8 floats per vertex, with a full and a half-resolution index list.
 */
export function buildCasingLodMeshData() {
  const ringPoints = [
    [0, 1, 3, 5, 7, 8, 10, 12, 14, 15, 19],
    [0, 1, 3, 4, 5, 7, 9, 10, 11, 12, 16],
  ];
  const data = new Float32Array(484 * 8);
  for (const [variant, profile] of [RIFLE_CASE_PROFILE, MARKSMAN_CASE_PROFILE, SMG_CASE_PROFILE, SHOTGUN_HULL_PROFILE].entries()) {
    const points = ringPoints[+(variant === 3)];
    const lathe = new LatheGeometry(
      points.map((point) => new Vector2(profile[point][1] * 0.001, profile[point][0] * 0.001)),
      10,
    );
    lathe.normalizeNormals();
    lathe.rotateX(Math.PI * 0.5);
    const { position, normal, uv } = lathe.attributes;
    for (let vertex = 0; vertex < 121; vertex++) {
      const offset = (121 * variant + vertex) * 8;
      data.set(position.array.subarray(vertex * 3, vertex * 3 + 3), offset);
      data[offset + 3] = 1 - uv.getX(vertex);
      data.set(normal.array.subarray(vertex * 3, vertex * 3 + 3), offset + 4);
      data[offset + 7] =
        ((variant === 3 ? SHOTGUN_HULL_PROFILE : RIFLE_CASE_PROFILE)[points[vertex % 11]][2] + (variant === 3 ? 512 : 0)) / 1024;
    }
    lathe.dispose();
  }
  const indexList: number[] = [];
  function addGrid(stride: number): void {
    for (let row = 0; row < 10; row += stride)
      for (let column = 0; column < 10; column += stride) {
        const corner = row * 11 + column;
        const nextRow = corner + 11 * stride;
        indexList.push(corner, nextRow, corner + stride, nextRow + stride, corner + stride, nextRow);
      }
  }
  addGrid(1);
  const nearCount = indexList.length;
  addGrid(2);
  return { data: data, size: 121, indices: new Uint16Array(indexList), near: nearCount, far: indexList.length - nearCount };
}

/** A fixed-size pool of live casings (batched mesh) or dropped magazines (cloned models). */
export function createCasingPool(
  parent: any,
  kind: string,
  capacity: number,
  magazineModels?: any,
  material?: any,
  spent?: any,
) {
  const items: any[] = Array.from({ length: capacity }, () => createCasingBody(kind));
  const batch: any = magazineModels
    ? null
    : createCasingBatchMesh(parent, kind === 'shotgun' ? SHOTGUN_HULL_PROFILE : RIFLE_CASE_PROFILE, capacity, kind === 'shotgun', material);
  if (magazineModels)
    for (const item of items) {
      const holder = new Group();
      for (const [weapon, model] of Object.entries<any>(magazineModels)) {
        const copy = model.clone();
        copy.visible = false;
        copy.position.copy(DROPPED_MAGAZINE_SHAPES[weapon].center).negate();
        copy.quaternion.identity();
        copy.remove(copy.getObjectByName(DROPPED_MAGAZINE_SHAPES[weapon].key + 'Top'));
        holder.add(copy);
      }
      holder.name = 'Discarded magazine';
      holder.visible = false;
      parent.add(holder);
      item.item = holder;
    }
  if (spent) spent.lists.push(items);
  let cursor = 0;
  return {
    next(weapon: string): any {
      if (spent) items[cursor] = spent.keep(items[cursor], kind);
      const item = items[cursor];
      clearCasingContactMark(item);
      item.phase = ((cursor * 89) % 256) / 256;
      cursor = (cursor + 1) % capacity;
      item.frontWake = item.backWake = item.kickedUntil = undefined;
      item.active = true;
      item.asleep = false;
      item.hits = item.age = item.landing = 0;
      item.weapon = weapon;
      if (magazineModels) {
        const shape = DROPPED_MAGAZINE_SHAPES[weapon];
        item.length = shape.length;
        item.depth = shape.depth;
        for (const child of item.item.children) child.visible = child.name === shape.key + 'Mag';
        if (weapon === 'carbine')
          for (let tape = 0; tape < 4; tape++) {
            const tapeName = 'rTape' + tape;
            item.item.getObjectByName(tapeName).visible = magazineModels.carbine.getObjectByName(tapeName).visible;
          }
      } else if (kind === 'carbine') {
        item.length = weapon === 'marksman' ? 0.02588 : weapon === 'smg' ? 0.00959 : 0.0225;
        item.radius = weapon === 'marksman' ? 0.0061 : weapon === 'smg' ? 0.00498 : 0.00488;
      }
      return item;
    },
    reset(): void {
      cursor = 0;
      items.forEach((item, slot) => {
        if (item.item) item.item.visible = false;
        else if (item.active) batch.write(slot, null);
        clearCasingContactMark(item);
        item.active = false;
      });
      if (batch) batch.finish(0, false);
    },
    step(
      dt: number,
      trace: any,
      state: any,
      eye: Vector3,
      camera: any,
      motion: Float32Array,
      pressure: any,
    ): void {
      let anyNear = false;
      let usedSlots = 0;
      for (let slot = 0; slot < capacity; slot++) {
        const item = items[slot];
        if (!item.active) continue;
        wakeCasingIfKicked(item, pressure);
        const moving = !item.asleep && (item.pending != null || dt > 0);
        const elapsed = item.pending ?? dt;
        item.pending = null;
        item.age += elapsed;
        if ((item.age > 85 && item.asleep) || item.p.y < eye.y - 18) {
          if (spent) items[slot] = spent.keep(item, kind);
          items[slot].active = false;
          if (item.item) item.item.visible = false;
          else batch.write(slot, null);
          continue;
        }
        advanceCasing(item, elapsed, trace, state, pressure);
        if (spent && moving && item.asleep) spent.land(item, trace);
        const near = item.p.distanceToSquared(eye) < (item.magazine ? 324 : 144);
        anyNear ||= near;
        if (item.item) {
          item.item.visible = near;
          item.item.position.copy(item.p);
          item.item.quaternion.copy(item.q);
        } else {
          usedSlots = slot + 1;
          if (moving) batch.write(slot, item);
          if (item.age < 0.15 && !item.hits && near && !item.asleep) recordCasingMotionStreak(item, camera, motion);
        }
      }
      if (batch) batch.finish(usedSlots, anyNear);
    },
  };
}

export const casingBlurAheadScratch = new Vector3();

export const casingBlurScreenScratch = new Vector3();

/** Records the screen-space streak of the nearest freshly ejected case, for motion blur. */
export function recordCasingMotionStreak(item: any, camera: any, motion: Float32Array): void {
  casingVectorScratch.copy(item.p).applyMatrix4(camera.matrixWorldInverse);
  const depth = -casingVectorScratch.z;
  if (depth < 0.07 || depth > 0.7 || (motion[3] > 0 && motion[3] < depth)) return;
  const projection = camera.projectionMatrix.elements;
  casingBlurAheadScratch.copy(item.p).addScaledVector(item.v, 0.00172).project(camera);
  casingBlurScreenScratch.copy(item.p).project(camera);
  const screenX = 0.5 + 0.5 * casingBlurScreenScratch.x;
  const screenY = 0.5 - 0.5 * casingBlurScreenScratch.y;
  const halfWidth = ((item.length + 0.018) * 0.5 * projection[0]) / depth;
  const halfHeight = ((item.length + 0.018) * 0.5 * projection[5]) / depth;
  if (screenX + halfWidth < 0 || screenX - halfWidth > 1 || screenY + halfHeight < 0 || screenY - halfHeight > 1) return;
  const deltaX = (casingBlurAheadScratch.x - casingBlurScreenScratch.x) * 0.5;
  const deltaY = (casingBlurScreenScratch.y - casingBlurAheadScratch.y) * 0.5;
  const streak = Math.hypot(deltaX * camera.aspect, deltaY);
  if (streak < 0.001) return;
  const limit = Math.min(1, 0.024 / streak);
  motion[0] = screenX;
  motion[1] = screenY;
  motion[2] = halfWidth;
  motion[3] = depth;
  motion[4] = deltaX * limit;
  motion[5] = deltaY * limit;
  motion[6] = halfHeight;
  motion[7] = Math.min(1, item.age / 0.00172);
}

/** Everything the weapon throws away: ejected brass, shotgun hulls and dropped magazines. */
export function createSpentAmmunition(viewmodel: any, history: any) {
  const root = new Group();
  root.name = 'Spent ammunition';
  const magazineModels: any = {};
  for (const [weapon, { key: prefix }] of Object.entries(DROPPED_MAGAZINE_SHAPES)) {
    const model = viewmodel.root.getObjectByName(prefix + 'Mag');
    if (model) magazineModels[weapon] = model;
  }
  const magazines = createCasingPool(root, 'magazine', 4, magazineModels);
  const spent = new RestingCasingRing();
  const pressure = new DebrisPressureField();
  spent.history = history;
  const brass = createCasingPool(root, 'carbine', 42, null, viewmodel.casings, spent);
  const hulls = createCasingPool(root, 'shotgun', 10, null, viewmodel.casings, spent);
  const pools = [brass, hulls, magazines];
  const motion = new Float32Array(8);
  const cameraRotation = new Quaternion();
  const cameraPosition = new Vector3();
  let lastTime = -1;
  let lastEjectTime = -Infinity;
  let lastMagazineSerial = 0;
  let seed = 31691;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  function reset(): void {
    motion.fill(0);
    for (const pool of pools) pool.reset();
    spent.reset();
    pressure.reset();
    lastTime = -1;
    lastEjectTime = -Infinity;
    lastMagazineSerial = 0;
    seed = 31691;
  }
  function launch(pool: any, state: any, view: any, elapsed: number, weapon: string): void {
    const item = pool.next(weapon);
    item.pending = Math.min(0.25, Math.max(0, elapsed));
    const anchor = item.magazine ? viewmodel.magazineRelease : viewmodel.ejection;
    if (item.magazine) item.p.copy(DROPPED_MAGAZINE_SHAPES[weapon].center);
    else item.p.set(0, 0, 0);
    anchor.localToWorld(item.p);
    item.p.z *= view.camera.projectionMatrix.elements[5] / view.hand.projectionMatrix.elements[5];
    item.p.applyMatrix4(view.camera.matrixWorld);
    anchor.getWorldQuaternion(item.q).premultiply(cameraRotation);
    if (item.magazine) {
      item.v.set(-0.81 - random() * 0.26, -1.47, -0.26);
      item.speed = 4.2 + random() * 3.3;
      item.axis
        .set(0.5, 0.4 - random(), -0.72)
        .normalize()
        .applyQuaternion(cameraRotation);
      item.v.applyQuaternion(cameraRotation);
    } else {
      const isHull = pool === hulls;
      item.v.set(1.95 + random() * 0.81, 1.31 + random() * 0.74, random() * 0.53 - 0.35);
      if (isHull || weapon === 'marksman') item.v.multiplyScalar(isHull ? 0.81 : 1.19);
      if (weapon === 'smg') item.v.z += 0.68;
      item.speed = (isHull ? 15 : 24) * (1 + random() * 0.67);
      item.axis
        .set(random() * 0.8 - 0.4, 1, random() - 0.5)
        .normalize()
        .applyQuaternion(item.q);
      item.v.applyQuaternion(item.q);
      item.q.multiply(casingQuaternionScratch.setFromAxisAngle(CASING_UP_AXIS, 0.68 + random() * 0.48));
    }
    const player = state.player;
    item.v.x += player.vx * 0.57;
    item.v.y += player.vy * 0.45;
    item.v.z += player.vz * 0.57;
  }
  function update(state: any, dt: number, view: any, trace: any): void {
    if (state.time < lastTime) reset();
    const step = Math.max(0, Math.min(0.25, lastTime >= 0 ? state.time - lastTime : dt));
    lastTime = state.time;
    cameraRotation.setFromRotationMatrix(view.camera.matrixWorld);
    cameraPosition.setFromMatrixPosition(view.camera.matrixWorld);
    for (const event of state.events) {
      if (event.type !== 'eject' || event.time <= lastEjectTime) continue;
      lastEjectTime = event.time;
      launch(event.weapon === 'shotgun' ? hulls : brass, state, view, lastTime - event.time, event.weapon);
    }
    const serial = viewmodel.magazineRelease.userData.serial;
    if (serial > lastMagazineSerial) {
      const weapon = viewmodel.magazineRelease.userData.weapon;
      launch(
        magazines,
        state,
        view,
        (state.weapon.reload - MAGAZINE_DROP_RELOAD_PROGRESS) * (state.weapon.reloadDuration || 2.45),
        magazineModels[weapon] ? weapon : 'carbine',
      );
    }
    lastMagazineSerial = serial;
    motion.fill(0);
    pressure.sample(state, step, trace);
    if (step > 0 && spent.slots.length) spent.step(step, trace, state, pressure);
    for (const pool of pools) pool.step(step, trace, state, cameraPosition, view.camera, motion, pressure);
  }
  return { root: root, update: update, reset: reset, motion: motion, spent: spent };
}
