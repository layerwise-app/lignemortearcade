import { BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, MeshStandardMaterial, Vector2, Vector3 } from 'three';
import { paintBloodSpatterAtlas } from './blood-spatter-atlas';
import { getEnemyHeadOrSternumPosition, getSeveredStumpPosition } from './severed-limb-fragment';
import { getCorpseHits } from './ragdoll-verlet-solver';

export const { min: bloodMin, max: bloodMax, abs: bloodAbs, sin: bloodSin, cos: bloodCos, exp: bloodExp, PI: BLOOD_PI } = Math;
export const newBloodVector = (): Vector3 => new Vector3();
export const BLOOD_WORLD_UP = new Vector3(0, 1, 0);
export const BLOOD_WORLD_RIGHT = new Vector3(1, 0, 0);
export const BLOOD_TWO_PI = BLOOD_PI * 2;
export const bloodClamp01 = (value: number): number => bloodMin(1, bloodMax(0, value));
export const bloodTravelDirScratch = newBloodVector();
export const bloodTangentScratch = newBloodVector();
export const bloodBitangentScratch = newBloodVector();
export const bloodPointScratch = newBloodVector();
export const bloodInwardNormalScratch = newBloodVector();
export const bloodOffsetScratch = newBloodVector();
/** Number of airborne droplets simulated at once. */
export const BLOOD_DROPLET_CAPACITY = 192;
/** Vertices around each ring of a droplet. */
export const BLOOD_DROPLET_RING_SEGMENTS = 6;
/** Vertices per droplet: nose, tail and three rings. */
export const BLOOD_DROPLET_VERTEX_COUNT = 2 + 3 * BLOOD_DROPLET_RING_SEGMENTS;

/** Creates a hidden mesh whose positions and normals are rewritten every frame. */
export function createDynamicBloodMesh(name: string, vertexCount: number, indices: number[], uvs: number[], material: any): any {
  const geometry = new BufferGeometry();
  geometry.name = name;
  geometry.userData.dynamic = true;
  const normals = new Float32Array(vertexCount * 3);
  for (let index = 1; index < normals.length; index += 3) normals[index] = 1;
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(vertexCount * 3), 3));
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geometry.setIndex(indices);
  const mesh = new Mesh(geometry, material);
  mesh.name = name;
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.userData.noShadow = true;
  return mesh;
}

/** Patch pools by kind: 0 floor splash, 1 wall splash, 2 small drop, 3 pool. */
export const BLOOD_PATCH_POOLS = [
  { count: 32, edges: 12 },
  { count: 32, edges: 12 },
  { count: 144, edges: 4 },
  { count: 36, edges: 16 },
];

/**
 * Builds a summed-area table of the spatter atlas's opaque pixels and returns a
 * sampler giving the blood coverage (0..1) around an atlas uv.
 */
export function createSpatterCoverageSampler(material: any): (u: number, v: number, uvArea: number) => number {
  const image = material.map.image;
  const size = image.width;
  const pixels = image.data ?? image.getContext('2d').getImageData(0, 0, size, size).data;
  const cells = size / 4;
  const stride = cells + 1;
  const table = new Uint32Array(stride * stride);
  const threshold = 255 * material.alphaTest;
  for (let y = 0; y < size; y++) {
    const rowStart = (1 + (y >> 2)) * stride + 1;
    for (let x = 0, offset = 4 * size * y + 3; x < size; x++, offset += 4) {
      if (pixels[offset] >= threshold) table[rowStart + (x >> 2)]++;
    }
  }
  for (let row = 1; row <= cells; row++) {
    let running = 0;
    for (let index = row * stride + 1; index < (row + 1) * stride; index++) {
      running += table[index];
      table[index] = running + table[index - stride];
    }
  }
  return (u: number, v: number, uvArea: number): number => {
    const halfWidth = 0.0275 * cells * Math.sqrt(uvArea);
    const left = Math.floor(u * cells - halfWidth);
    const top = Math.floor(v * cells - halfWidth);
    const width = Math.ceil(u * cells + halfWidth) - left;
    const height = Math.ceil(v * cells + halfWidth) - top;
    const tile = cells / 4;
    const tileLeft = Math.floor(u * 4) * tile;
    const tileTop = Math.floor(v * 4) * tile;
    const x0 = bloodMax(left, tileLeft);
    const x1 = bloodMin(left + width, tileLeft + tile);
    const y0 = bloodMax(top, tileTop) * stride;
    const y1 = bloodMin(top + height, tileTop + tile) * stride;
    const coverage = (table[y1 + x1] - table[y0 + x1] - table[y1 + x0] + table[y0 + x0]) / (16 * width * height);
    return bloodClamp01((coverage - 0.13) / 0.84);
  };
}

/** Blood coverage of one patch at a world point: finds the fan triangle under it and samples the mask there. */
export function sampleBloodPatchCoverage(
  patch: any,
  x: number,
  y: number,
  z: number,
  attributes: any,
  mask: (u: number, v: number, uvArea: number) => number,
): number {
  const { first, ring } = patch;
  const positions = attributes.position.array;
  const uvs = attributes.uv.array;
  const centerOffset = first * 3;
  const centerUv = first * 2;
  const dx = x - positions[centerOffset];
  const dz = z - positions[centerOffset + 2];
  for (let corner = 1; corner <= ring.length; corner++) {
    const nextCorner = corner === ring.length ? 1 : corner + 1;
    const cornerOffset = centerOffset + 3 * corner;
    const nextOffset = centerOffset + 3 * nextCorner;
    const edgeAx = positions[cornerOffset] - positions[centerOffset];
    const edgeAz = positions[cornerOffset + 2] - positions[centerOffset + 2];
    const edgeBx = positions[nextOffset] - positions[centerOffset];
    const edgeBz = positions[nextOffset + 2] - positions[centerOffset + 2];
    const area = edgeAx * edgeBz - edgeBx * edgeAz;
    if (bloodAbs(area) < 1e-10) continue;
    const weightA = (dx * edgeBz - dz * edgeBx) / area;
    const weightB = (dz * edgeAx - dx * edgeAz) / area;
    if (weightA < -1e-6 || weightB < -1e-6 || weightA + weightB > 1 + 1e-6) continue;
    const surfaceY =
      positions[centerOffset + 1] +
      weightA * (positions[cornerOffset + 1] - positions[centerOffset + 1]) +
      weightB * (positions[nextOffset + 1] - positions[centerOffset + 1]);
    if (bloodAbs(surfaceY - y) > 0.04) return 0;
    const uvAu = uvs[centerUv + 2 * corner] - uvs[centerUv];
    const uvAv = uvs[centerUv + 2 * corner + 1] - uvs[centerUv + 1];
    const uvBu = uvs[centerUv + 2 * nextCorner] - uvs[centerUv];
    const uvBv = uvs[centerUv + 2 * nextCorner + 1] - uvs[centerUv + 1];
    return mask(uvs[centerUv] + weightA * uvAu + weightB * uvBu, uvs[centerUv + 1] + weightA * uvAv + weightB * uvBv, bloodAbs((uvAu * uvBv - uvBu * uvAv) / area));
  }
  return 0;
}

/**
 * Pool of blood decal patches (triangle fans in one mesh) laid on station
 * surfaces. With a `history` the stains are handed to it instead of the mesh.
 */
export class BloodStainPatches {
  declare history: any;
  declare groups: any[];
  declare maps: any;
  declare mesh: any;
  declare transfer: any[];
  declare mask: (u: number, v: number, uvArea: number) => number;
  declare wet: boolean;
  declare now: number;

  constructor(history: any) {
    this.history = history;
    const uvs: number[] = [];
    const indices: number[] = [];
    this.groups = BLOOD_PATCH_POOLS.map(({ count, edges }, kind) => {
      const patches: any[] = [];
      for (let slot = 0; slot < count; slot++) {
        const first = uvs.length / 2;
        const column = (slot % 4) + 0.5;
        const row = kind + 0.5;
        uvs.push(column / 4, row / 4);
        const ring: any[] = [];
        for (let edge = 0; edge < edges; edge++) {
          const angle = (BLOOD_TWO_PI * (edge + 0.5)) / edges;
          const reach = edges === 4 ? Math.SQRT2 : 1;
          const x = reach * bloodCos(angle);
          const y = reach * bloodSin(angle);
          ring.push({ x, y, target: newBloodVector() });
          uvs.push((column + x * 0.49) / 4, (row - y * 0.49) / 4);
          indices.push(first, first + 1 + edge, first + 1 + ((edge + 1) % edges));
        }
        patches.push({
          first,
          ring,
          kind,
          reach: 0,
          center: newBloodVector(),
          normal: newBloodVector(),
          down: kind === 1 ? newBloodVector() : null,
          active: false,
        });
      }
      return { patches, next: 0 };
    });
    this.maps = paintBloodSpatterAtlas();
    this.mesh = createDynamicBloodMesh(
      'Blood on station surfaces',
      uvs.length / 2,
      indices,
      uvs,
      new MeshStandardMaterial({
        ...this.maps,
        side: DoubleSide,
        alphaTest: 0.31,
        normalScale: new Vector2(0.92, 0.92),
        roughness: 1,
        metalness: 1,
      }),
    );
    this.transfer = [...this.groups[3].patches, ...this.groups[0].patches];
    this.mask = createSpatterCoverageSampler(this.mesh.material);
  }

  /** Lays a new stain of the given kind, wrapping its rim onto nearby surfaces found by `raycast`. */
  add(
    raycast: any,
    kind: number,
    position: Vector3,
    normal: Vector3,
    direction: Vector3,
    size: number,
    stretch: number,
    spin: number,
    time: number,
  ): void {
    const group = this.groups[kind];
    const patch = group.patches[group.next];
    group.next = (group.next + 1) % group.patches.length;
    const persistent = this.history && raycast?.visit;
    patch.active = true;
    patch.start = time;
    patch.duration = kind === 3 ? 3.04 : kind === 1 ? 0.81 : 0.075;
    patch.normal.copy(normal);
    patch.reach = normal.y > 0.57 ? size * bloodMax(1, stretch) + 0.045 : 0;
    const lift = 0.00135 + 24e-5 * (group.next % 5);
    patch.center.copy(position).addScaledVector(normal, lift);
    if (kind === 1) bloodBitangentScratch.copy(BLOOD_WORLD_UP);
    else bloodBitangentScratch.copy(direction);
    bloodBitangentScratch.addScaledVector(normal, -bloodBitangentScratch.dot(normal));
    if (bloodBitangentScratch.lengthSq() < 1e-4) bloodBitangentScratch.crossVectors(normal, bloodAbs(normal.y) > 0.8 ? BLOOD_WORLD_RIGHT : BLOOD_WORLD_UP);
    bloodBitangentScratch.normalize().applyAxisAngle(normal, spin);
    if (patch.down) patch.down.copy(bloodBitangentScratch).negate();
    bloodTangentScratch.crossVectors(bloodBitangentScratch, normal).normalize();
    if (persistent) {
      const atlasColumn = Math.floor(this.mesh.geometry.attributes.uv.getX(patch.first) * 4);
      const stain = this.history.stain(raycast, position, normal, bloodTangentScratch, bloodBitangentScratch, size, size * stretch, kind, atlasColumn, this.now);
      patch.reach = 0;
      if (stain?.transfer) this.wet = true;
      patch.active = false;
      return;
    }
    bloodInwardNormalScratch.copy(normal).negate();
    for (const { x, y, target } of patch.ring) {
      bloodOffsetScratch.copy(bloodTangentScratch)
        .multiplyScalar(x * size)
        .addScaledVector(bloodBitangentScratch, y * size * stretch);
      target.copy(patch.center).add(bloodOffsetScratch);
      if (!raycast || kind === 2 || size < 0.084) continue;
      let shrink = 1;
      for (let attempt = 0; attempt < 3; attempt++) {
        bloodPointScratch.copy(position).addScaledVector(bloodOffsetScratch, shrink).addScaledVector(normal, 0.038);
        const hit = raycast(bloodPointScratch, bloodInwardNormalScratch, 0.082);
        if (hit && normal.dot(hit.normal) > 0.76) {
          target.copy(bloodPointScratch).addScaledVector(normal, lift - hit.distance);
          break;
        }
        shrink *= 0.49;
        target.copy(patch.center).addScaledVector(bloodOffsetScratch, shrink);
      }
    }
    this.mesh.visible = this.wet = true;
  }

  /** Animates the spreading of the active patches. */
  update(time: number): void {
    if (!this.mesh.visible) return;
    const { position, normal } = this.mesh.geometry.attributes;
    let changed = false;
    for (const { patches } of this.groups)
      for (const patch of patches) {
        if (!patch.active) continue;
        changed = true;
        const { first, ring, center, normal: patchNormal, start, duration } = patch;
        const progress = bloodClamp01((time - start) / duration);
        const burst = bloodClamp01((time - start) / 0.068);
        const spread = duration > 1 ? 0.088 + 0.912 * Math.sqrt(progress * (2 - progress)) : 0.47 + 0.53 * (1 - (1 - burst) ** 3);
        position.setXYZ(first, center.x, center.y, center.z);
        normal.setXYZ(first, patchNormal.x, patchNormal.y, patchNormal.z);
        for (let corner = 0; corner < ring.length; corner++) {
          bloodPointScratch.lerpVectors(center, ring[corner].target, spread);
          if (patch.down && ring[corner].y < 0) {
            const drop = bloodOffsetScratch.subVectors(bloodPointScratch, center).dot(patch.down);
            bloodPointScratch.addScaledVector(patch.down, -0.51 * (1 - progress) ** 2 * drop);
          }
          position.setXYZ(first + corner + 1, bloodPointScratch.x, bloodPointScratch.y, bloodPointScratch.z);
          normal.setXYZ(first + corner + 1, patchNormal.x, patchNormal.y, patchNormal.z);
        }
        if (progress >= 1) patch.active = false;
      }
    if (changed) position.needsUpdate = normal.needsUpdate = true;
  }

  /** How much wet blood (0..1) lies at a world point, for bloody footprints. */
  bloodAt(x: number, y: number, z: number, time: number): number {
    if (!this.wet || !Number.isFinite(x + y + z)) return 0;
    if (this.history && !this.mesh.visible) return this.history.bloodAt(x, y, z, this.now, this.mask);
    let amount = 0;
    for (let index = 0; index < this.transfer.length; index++) {
      const patch = this.transfer[index];
      if (!patch.reach) continue;
      const dx = x - patch.center.x;
      const dz = z - patch.center.z;
      if (dx * dx + dz * dz > patch.reach * patch.reach) continue;
      const wetness = patch.kind === 3 ? 1 : 0.65 * bloodClamp01((24 - (time - patch.start)) / 14);
      if (!(wetness <= amount)) {
        amount = bloodMax(amount, wetness * sampleBloodPatchCoverage(patch, x, y, z, this.mesh.geometry.attributes, this.mask));
        if (amount >= 1) break;
      }
    }
    return amount;
  }

  reset(): void {
    for (const patch of this.transfer) patch.reach = 0;
    for (const group of this.groups) {
      group.next = 0;
      for (const patch of group.patches) {
        patch.active = false;
        patch.receiver = null;
      }
    }
    this.mesh.geometry.attributes.position.array.fill(0);
    this.mesh.visible = this.wet = false;
  }
}

/** Builds the shared mesh for all airborne droplets (teardrop: nose, three rings, tail). */
export function createBloodDropletMesh(): any {
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let droplet = 0; droplet < BLOOD_DROPLET_CAPACITY; droplet++) {
    const base = droplet * BLOOD_DROPLET_VERTEX_COUNT;
    uvs.push(0.5, 0, 0.5, 1);
    for (let vertex = 0; vertex < 3 * BLOOD_DROPLET_RING_SEGMENTS; vertex++) {
      uvs.push(0.5 + 0.5 * bloodCos((vertex * BLOOD_TWO_PI) / BLOOD_DROPLET_RING_SEGMENTS), 0.5 + 0.5 * bloodSin((vertex * BLOOD_TWO_PI) / BLOOD_DROPLET_RING_SEGMENTS));
      const current = base + 2 + vertex;
      const next = vertex % BLOOD_DROPLET_RING_SEGMENTS === BLOOD_DROPLET_RING_SEGMENTS - 1 ? current - BLOOD_DROPLET_RING_SEGMENTS + 1 : current + 1;
      if (vertex < BLOOD_DROPLET_RING_SEGMENTS) indices.push(base, current, next);
      if (vertex < 2 * BLOOD_DROPLET_RING_SEGMENTS) indices.push(current, current + BLOOD_DROPLET_RING_SEGMENTS, next, next, current + BLOOD_DROPLET_RING_SEGMENTS, next + BLOOD_DROPLET_RING_SEGMENTS);
      else indices.push(base + 1, next, current);
    }
  }
  return createDynamicBloodMesh(
    'Blood droplets',
    BLOOD_DROPLET_CAPACITY * BLOOD_DROPLET_VERTEX_COUNT,
    indices,
    uvs,
    new MeshStandardMaterial({ color: 4589577, roughness: 0.39, metalness: 0, side: DoubleSide }),
  );
}

/** Writes one droplet's vertices into draw slot `slot`, stretched along its velocity and shrunk near the camera. */
export function writeBloodDropletVertices(attributes: any, slot: number, droplet: any, cameraPosition: Vector3): void {
  const { position, normal } = attributes;
  const { p: center, v: velocity } = droplet;
  const first = slot * BLOOD_DROPLET_VERTEX_COUNT;
  const cameraDistance = cameraPosition.distanceTo(center);
  if (cameraDistance < 0.16) {
    position.array.fill(0, first * 3, (first + BLOOD_DROPLET_VERTEX_COUNT) * 3);
    return;
  }
  const nearFade = bloodClamp01((cameraDistance - 0.16) / 1.56);
  const radius = droplet.radius * (0.15 + 0.67 * nearFade);
  const speed = velocity.length();
  bloodTravelDirScratch.copy(velocity).normalize();
  if (speed < 0.001) bloodTravelDirScratch.copy(BLOOD_WORLD_UP);
  bloodTangentScratch.crossVectors(bloodTravelDirScratch, bloodAbs(bloodTravelDirScratch.y) < 0.8 ? BLOOD_WORLD_UP : BLOOD_WORLD_RIGHT).normalize();
  bloodBitangentScratch.crossVectors(bloodTravelDirScratch, bloodTangentScratch);
  bloodPointScratch.copy(center).addScaledVector(bloodTravelDirScratch, radius);
  position.setXYZ(first, bloodPointScratch.x, bloodPointScratch.y, bloodPointScratch.z);
  normal.setXYZ(first, bloodTravelDirScratch.x, bloodTravelDirScratch.y, bloodTravelDirScratch.z);
  const tail = bloodMin(0.074, 0.0046 * speed + radius * 1.87) * (0.12 + 0.88 * nearFade);
  bloodPointScratch.copy(center).addScaledVector(bloodTravelDirScratch, -tail);
  position.setXYZ(first + 1, bloodPointScratch.x, bloodPointScratch.y, bloodPointScratch.z);
  normal.setXYZ(first + 1, -bloodTravelDirScratch.x, -bloodTravelDirScratch.y, -bloodTravelDirScratch.z);
  for (let segment = 0; segment < BLOOD_DROPLET_RING_SEGMENTS; segment++) {
    const angle = (BLOOD_TWO_PI * segment) / BLOOD_DROPLET_RING_SEGMENTS;
    bloodOffsetScratch.copy(bloodTangentScratch).multiplyScalar(bloodCos(angle)).addScaledVector(bloodBitangentScratch, bloodSin(angle));
    bloodPointScratch.copy(center).addScaledVector(bloodOffsetScratch, radius);
    const vertex = first + segment + 2;
    position.setXYZ(vertex, bloodPointScratch.x, bloodPointScratch.y, bloodPointScratch.z);
    normal.setXYZ(vertex, bloodOffsetScratch.x, bloodOffsetScratch.y, bloodOffsetScratch.z);
    bloodPointScratch.copy(center)
      .addScaledVector(bloodTravelDirScratch, -tail * 0.31)
      .addScaledVector(bloodOffsetScratch, 0.76 * radius);
    position.setXYZ(vertex + BLOOD_DROPLET_RING_SEGMENTS, bloodPointScratch.x, bloodPointScratch.y, bloodPointScratch.z);
    normal.setXYZ(vertex + BLOOD_DROPLET_RING_SEGMENTS, bloodOffsetScratch.x, bloodOffsetScratch.y, bloodOffsetScratch.z);
    bloodPointScratch.copy(center)
      .addScaledVector(bloodTravelDirScratch, -tail * 0.73)
      .addScaledVector(bloodOffsetScratch, 0.32 * radius);
    position.setXYZ(vertex + 2 * BLOOD_DROPLET_RING_SEGMENTS, bloodPointScratch.x, bloodPointScratch.y, bloodPointScratch.z);
    normal.setXYZ(vertex + 2 * BLOOD_DROPLET_RING_SEGMENTS, bloodOffsetScratch.x, bloodOffsetScratch.y, bloodOffsetScratch.z);
  }
}

/** Seconds of flight covered by one collision look-ahead. */
export const BLOOD_DROPLET_LOOKAHEAD = 0.075;

/** Displacement after `duration` seconds of flight under linear drag and gravity. */
export function integrateDropletDisplacement(velocity: Vector3, drag: number, duration: number, out: Vector3): void {
  const dragTime = (1 - bloodExp(-drag * duration)) / drag;
  out.copy(velocity).multiplyScalar(dragTime);
  out.y -= (9.81 * (duration - dragTime)) / drag;
}

/** Looks ahead along a droplet's next flight segment and records where and when it lands. */
export function predictDropletContact(droplet: any, raycast: any, nav: any): void {
  integrateDropletDisplacement(droplet.v, droplet.drag, BLOOD_DROPLET_LOOKAHEAD, bloodTravelDirScratch);
  const travel = bloodTravelDirScratch.length();
  bloodTravelDirScratch.normalize();
  const hit = raycast?.(droplet.p, bloodTravelDirScratch, travel);
  droplet.until = BLOOD_DROPLET_LOOKAHEAD;
  droplet.contact = false;
  droplet.blocked = false;
  if (hit && hit.distance >= 0 && hit.distance <= travel) {
    droplet.blocked = hit.window || hit.material === 'water';
    droplet.until = (BLOOD_DROPLET_LOOKAHEAD * hit.distance) / travel;
    droplet.target.copy(droplet.p).addScaledVector(bloodTravelDirScratch, hit.distance);
    droplet.n.copy(hit.normal).normalize();
    if (bloodTravelDirScratch.dot(droplet.n) > 0) droplet.n.negate();
    droplet.contact = true;
  } else if (!raycast && nav) {
    bloodPointScratch.copy(droplet.p).addScaledVector(bloodTravelDirScratch, travel);
    const ground = nav.ground(bloodPointScratch.x, bloodPointScratch.z);
    if (bloodPointScratch.y <= ground && droplet.p.y >= ground && bloodTravelDirScratch.y < 0) {
      const distance = (ground - droplet.p.y) / bloodTravelDirScratch.y;
      droplet.until = (BLOOD_DROPLET_LOOKAHEAD * distance) / travel;
      droplet.target.copy(droplet.p).addScaledVector(bloodTravelDirScratch, distance);
      droplet.n.copy(BLOOD_WORLD_UP);
      droplet.contact = true;
    }
  }
}

/** Flies a droplet for `dt` seconds; true when it lands on a surface. */
export function advanceBloodDroplet(droplet: any, dt: number, raycast: any, nav: any): boolean {
  if (droplet.delay > 0) {
    const waited = bloodMin(dt, droplet.delay);
    dt -= waited;
    droplet.delay -= waited;
  }
  while (dt > 1e-7) {
    if (droplet.until <= 1e-7) predictDropletContact(droplet, raycast, nav);
    const step = bloodMin(dt, droplet.until);
    integrateDropletDisplacement(droplet.v, droplet.drag, step, bloodOffsetScratch);
    droplet.p.add(bloodOffsetScratch);
    const damping = bloodExp(-droplet.drag * step);
    droplet.v.multiplyScalar(damping);
    droplet.v.y -= (9.81 * (1 - damping)) / droplet.drag;
    droplet.age += step;
    droplet.until -= step;
    dt -= step;
    if (droplet.until <= 1e-7 && droplet.contact) {
      droplet.p.copy(droplet.target);
      return true;
    }
  }
  return false;
}

/**
 * Blood effects of the station: hit sprays, drips from wounds, pools under
 * corpses, drag trails, and the stains they leave on surfaces.
 */
export function createStationBloodTransfer(history: any): any {
  const root = new Group();
  root.name = 'Station blood transfer';
  const stains = new BloodStainPatches(history);
  const dropletMesh = createBloodDropletMesh();
  root.add(stains.mesh, dropletMesh);
  const bleeders: any[] = [];
  const trails: any[] = [];
  const droplets: any[] = Array.from({ length: BLOOD_DROPLET_CAPACITY }, () => ({ active: false, p: newBloodVector(), v: newBloodVector(), target: newBloodVector(), n: newBloodVector() }));
  const cameraPosition = newBloodVector();
  const probe = newBloodVector();
  const down = new Vector3(0, -1, 0);
  let clock = 0;
  let nextDroplet = 0;
  let seed = 169119;
  let seenEvents = new WeakSet<object>();
  const random = (): number => ((seed = (Math.imul(1664525, seed) + 1013904223) | 0) >>> 0) / 4294967296;
  /** Takes the next droplet from the ring buffer and returns its velocity for the caller to fill in. */
  function spawnDroplet(position: Vector3, radius: number, delay: number, stain: number, drag: number): Vector3 {
    const droplet = droplets[nextDroplet];
    nextDroplet = (nextDroplet + 1) % droplets.length;
    droplet.active = true;
    droplet.p.copy(position);
    droplet.radius = radius;
    droplet.delay = delay;
    droplet.stain = stain;
    droplet.drag = drag;
    droplet.until = droplet.age = 0;
    return droplet.v;
  }
  function sprayFromHit(state: any, hit: any): void {
    if (hit.armor === 'blocked' || hit.weapon === 'arc' || hit.weapon === 'fire') return;
    const heavy = hit.weapon === 'shotgun' || hit.weapon === 'marksman' || hit.sever;
    const melee = hit.weapon === 'melee';
    const enemy = state.enemies?.find((candidate: any) => candidate.id === hit.id);
    const power = hit.fragment ? 0.64 : melee ? 0.48 : heavy ? 1.18 : 1;
    const dropletCount = (hit.fragment ? 10 : heavy ? 26 : melee ? 6 : 16) + (hit.kill ? 7 : 0) + (hit.head ? 4 : 0);
    bloodTravelDirScratch.copy(hit.dir).normalize();
    bloodTangentScratch.crossVectors(bloodTravelDirScratch, bloodAbs(bloodTravelDirScratch.y) < 0.8 ? BLOOD_WORLD_UP : BLOOD_WORLD_RIGHT).normalize();
    bloodBitangentScratch.crossVectors(bloodTangentScratch, bloodTravelDirScratch);
    const lateral = enemy ? bloodTangentScratch.dot(bloodOffsetScratch.subVectors(hit.pos, enemy)) : 0;
    const sideSign = bloodAbs(lateral) > 0.037 ? Math.sign(lateral) : random() < 0.5 ? -1 : 1;
    let sideways: any;
    let upward: any;
    let forward: any;
    let speed: any;
    for (let index = 0; index < dropletCount; index++) {
      const isMain = index === 0;
      const isJet = index % 4 === 1;
      if (isMain) {
        sideways = 0.057 * (random() - 0.5);
        upward = 0.11 * random();
        forward = 1;
        speed = 12;
      } else if (isJet) {
        const jet = (index - 1) / 4;
        sideways = (jet < 2 ? 1.33 : 0.62 + 0.74 * random()) * (jet % 3 === 1 ? -sideSign : sideSign);
        upward = (jet === 0 ? 0.29 : jet === 1 ? -0.61 : -0.89) + 1.4 * random();
        forward = jet < 2 ? -0.25 - 0.35 * random() : jet % 3 === 0 ? -0.51 : 0.48 + 0.66 * random();
        speed = 4.9 + 4.3 * random();
      }
      const radius = isMain ? 0.0124 : isJet ? 0.0073 + 0.0056 * random() : 0.0027 + 0.0046 * random();
      const delay = isMain ? 0 : isJet ? 0.001 : 0.006 * ((index - 1) % 4) + 0.017 * random();
      const stain = isMain ? 0.239 + 0.081 * random() + (hit.kill ? 0.069 : 0) + (heavy ? 0.079 : 0) : 0.018 + radius * 4.4 + 0.021 * random();
      const scatter = isMain ? 0 : isJet ? 0.052 : 0.14 + 0.085 * (index % 4);
      const launchSpeed = power * speed * (isJet || isMain ? 1 : 0.49 + 0.48 * random());
      const velocity = spawnDroplet(hit.pos, radius, delay, stain, isMain ? 0.53 : (isJet ? 0.81 : 1.52) + random() * 1.14);
      velocity.copy(bloodTravelDirScratch).multiplyScalar(forward + scatter * (2 * random() - 1));
      velocity.addScaledVector(bloodTangentScratch, sideways + scatter * (2 * random() - 1));
      velocity
        .addScaledVector(bloodBitangentScratch, upward + scatter * (2 * random() - 1))
        .normalize()
        .multiplyScalar(launchSpeed);
    }
    if (enemy && history && hit.kill && !trails.some((trail: any) => trail.body === enemy)) {
      if (trails.length >= 18) trails.shift();
      trails.push({ body: enemy, head: hit.head, p: newBloodVector(), next: clock + 0.094, segments: 0 });
    }
    if (hit.sever && enemy)
      for (const loose of [false, true]) {
        const bleeder = {
          body: enemy,
          region: hit.sever,
          loose,
          kill: hit.kill,
          start: clock,
          previous: clock,
          at: clock + (loose ? 1.42 : hit.kill ? 1.08 : 0.82),
          next: clock + 0.034,
          pos: newBloodVector(),
        };
        if (getSeveredStumpPosition(enemy, hit.sever, loose, bleeder.pos)) bleeders.push(bleeder);
      }
    else if (hit.kill) bleeders.push({ body: enemy, head: hit.head, at: clock + 0.91, next: clock + 0.105, pos: newBloodVector().copy(hit.pos) });
  }
  /** A wound that is still bleeding sheds a few drops that inherit its motion. */
  function dripFromWound(bleeder: any): void {
    const { body, head, pos } = bleeder;
    if (!body) return;
    if (bleeder.region) {
      if (!getSeveredStumpPosition(body, bleeder.region, bleeder.loose, probe)) return;
    } else if (!getEnemyHeadOrSternumPosition(body, head, probe)) return;
    const remaining = bloodClamp01((bleeder.at - clock) / 0.8);
    const rate = bleeder.region ? 1 / bloodMax(0.025, clock - bleeder.previous) : 5.1;
    bleeder.previous = clock;
    bloodOffsetScratch.subVectors(probe, pos)
      .multiplyScalar(rate)
      .clampLength(0, bleeder.region ? 6.8 : 3.8);
    pos.copy(probe);
    for (let index = 0; index < 3; index++) {
      const velocity = spawnDroplet(pos, 0.0038 + 0.004 * random(), 0.027 * random(), 0.041 + 0.042 * random(), 1.72);
      velocity.set(random() - 0.5, -0.44 - 0.86 * random(), random() - 0.5).multiplyScalar(0.78 + remaining);
      velocity.addScaledVector(bloodOffsetScratch, (bleeder.region ? 0.82 : 0.51) * remaining);
    }
  }
  /** A falling corpse smears a trail on the floor while its head or chest slides along it. */
  function smearTrail(trail: any, raycast: any): void {
    if (clock < trail.next || !raycast?.visit) return;
    trail.next = clock + 0.051;
    if (!getEnemyHeadOrSternumPosition(trail.body, trail.head, probe)) return;
    const previous = trail.p;
    if (trail.last && probe.distanceToSquared(trail.last) < 0.0014) return;
    trail.last ??= newBloodVector();
    trail.last.copy(probe);
    probe.y += 0.038;
    const hit = raycast(probe, down, trail.head ? 0.219 : 0.326);
    if (!hit || hit.normal.y < 0.72 || hit.window || hit.material === 'water') {
      trail.grounded = false;
      return;
    }
    probe.y -= hit.distance;
    if (trail.grounded) {
      if (probe.distanceToSquared(previous) < 0.0052) return;
      const width = (trail.head ? 0.071 : 0.139) * (1 - 0.066 * trail.segments);
      if (history.drag(raycast, previous, probe, hit.normal, width, stains.now)) trail.segments++;
    }
    trail.grounded = true;
    previous.copy(probe);
  }
  /** When a wound stops bleeding, leaves a pool on the floor under it. */
  function leavePool(state: any, raycast: any, bleeder: any): void {
    const { body, head, pos } = bleeder;
    if (bleeder.region) {
      if (!bleeder.loose && !bleeder.kill) return;
      getSeveredStumpPosition(body, bleeder.region, bleeder.loose, pos);
    } else if ((!body || !getEnemyHeadOrSternumPosition(body, head, pos)) && body) pos.set(body.x, body.y + 0.24, body.z);
    probe.copy(pos).addScaledVector(BLOOD_WORLD_UP, 0.14);
    const hit = raycast?.(probe, down, 1.58);
    if (hit?.window || hit?.material === 'water') return;
    if (hit && hit.normal.y > 0.57) pos.copy(probe).addScaledVector(down, hit.distance);
    else {
      const ground = state.nav?.ground(pos.x, pos.z);
      if (!Number.isFinite(ground) || bloodAbs(pos.y - ground) > 1.3) return;
      pos.y = ground;
    }
    const normal = hit?.normal?.y > 0.57 ? newBloodVector().copy(hit.normal).normalize() : BLOOD_WORLD_UP;
    const size = bleeder.loose ? 0.151 + 0.112 * random() : 0.42 + 0.199 * random();
    stains.add(raycast, 3, pos, normal, BLOOD_WORLD_RIGHT, size, 0.96 + 0.44 * random(), BLOOD_TWO_PI * random(), clock);
  }
  function update(state: any, dt: number, view: any, raycast: any): void {
    dt = bloodMin(0.25, bloodMax(0, dt || 0));
    clock += dt;
    stains.now = state.time ?? clock;
    if (view?.camera?.matrixWorld) cameraPosition.setFromMatrixPosition(view.camera.matrixWorld);
    else if (state.camera) cameraPosition.copy(state.camera);
    for (const event of state.events || [])
      if (!seenEvents.has(event)) {
        if (event.type === 'hit') sprayFromHit(state, event);
        else if (event.type === 'shot') {
          const hits = getCorpseHits(event);
          if (!hits) continue;
          for (const hit of hits) sprayFromHit(state, hit);
        } else continue;
        seenEvents.add(event);
      }
    for (let index = bleeders.length - 1; index >= 0; index--) {
      const bleeder = bleeders[index];
      if (clock < bleeder.at) {
        if (clock >= bleeder.next) {
          dripFromWound(bleeder);
          bleeder.next = clock + (bleeder.region && clock - bleeder.start < 0.31 ? 0.033 + 0.015 * random() : 0.115 + 0.056 * random());
        }
        continue;
      }
      if (bleeder.loose && clock - bleeder.start < 2.86 && getSeveredStumpPosition(bleeder.body, bleeder.region, true, probe) && probe.distanceToSquared(bleeder.pos) > 0.0016) {
        bleeder.pos.copy(probe);
        bleeder.next = bleeder.at = clock + 0.119;
        continue;
      }
      leavePool(state, raycast, bleeder);
      bleeders.splice(index, 1);
    }
    for (let index = trails.length - 1; index >= 0; index--) {
      const trail = trails[index];
      if (trail.body.death > 4.35 || trail.segments >= 8 || !state.enemies.includes(trail.body)) trails.splice(index, 1);
      else smearTrail(trail, raycast);
    }
    const attributes = dropletMesh.geometry.attributes;
    let drawn = 0;
    for (let index = 0; index < droplets.length; index++) {
      const droplet = droplets[index];
      if (droplet.active) {
        if (advanceBloodDroplet(droplet, dt, raycast, state.nav)) {
          const isSmall = droplet.stain < 0.12;
          const isWall = bloodAbs(droplet.n.y) < 0.53;
          const grazing = 1 - bloodAbs(droplet.v.dot(droplet.n)) / bloodMax(0.001, droplet.v.length());
          const kind = isSmall ? 2 : isWall ? 1 : 0;
          const spin = isWall ? (random() - 0.5) * 0.24 : (random() - 0.5) * 1.21;
          if (!droplet.blocked) stains.add(raycast, kind, droplet.p, droplet.n, droplet.v, droplet.stain, 1 + 0.74 * grazing, spin, clock);
          droplet.active = false;
        } else if (droplet.age > 1.55) droplet.active = false;
        if (droplet.active && droplet.delay <= 0) writeBloodDropletVertices(attributes, drawn++, droplet, cameraPosition);
      }
    }
    dropletMesh.visible = drawn > 0;
    if (drawn) {
      dropletMesh.geometry.userData.dynamicCount = drawn * BLOOD_DROPLET_VERTEX_COUNT;
      dropletMesh.geometry.setDrawRange(0, drawn * BLOOD_DROPLET_RING_SEGMENTS * 18);
      attributes.position.needsUpdate = attributes.normal.needsUpdate = true;
    }
    stains.update(clock);
  }
  function reset(): void {
    clock = nextDroplet = 0;
    seed = 169119;
    seenEvents = new WeakSet();
    bleeders.length = trails.length = 0;
    for (const droplet of droplets) droplet.active = false;
    dropletMesh.geometry.attributes.position.array.fill(0);
    dropletMesh.visible = false;
    stains.reset();
  }
  function dispose(): void {
    for (const child of root.children as any[]) {
      child.geometry.dispose();
      child.material.dispose();
    }
    for (const texture of new Set<any>(Object.values(stains.maps))) texture.dispose();
  }
  return {
    root,
    update,
    reset,
    dispose,
    bloodAt: (x: number, y: number, z: number) => stains.bloodAt(x, y, z, clock),
    pigment: stains.mesh.material.map,
    meniscus: stains.mesh.material.normalMap,
  };
}
