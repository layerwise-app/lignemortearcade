import { Vector3 } from 'three';
import { getHitImpactSurface } from './train-glass-station-fire';

export const { abs: decalAbs, min: decalMin, max: decalMax, round: decalRound } = Math;

export const DECAL_UP_AXIS = new Vector3(0, 1, 0);

export const DECAL_FORWARD_AXIS = new Vector3(0, 0, 1);

export const DECAL_DOWN_AXIS = new Vector3(0, -1, 0);

/** Decal tangent (u axis) for the projection in progress. */
export const decalTangent = new Vector3();

/** Decal bitangent (v axis) for the projection in progress. */
export const decalBitangent = new Vector3();

export const decalNormalScratch = new Vector3();

export const decalCenterScratch = new Vector3();

export const decalBoundsMin = new Vector3();

export const decalBoundsMax = new Vector3();

export const decalEdgeScratchA = new Vector3();

export const decalEdgeScratchB = new Vector3();

export const decalTriangleNormal = new Vector3();

export const decalVertexScratch = new Vector3();

interface PointLike {
  x: number;
  y: number;
  z: number;
}

export const distanceSquaredBetween = (a: PointLike, b: PointLike): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;

export const clampUnitSurfaceDecal = (value: number): number => decalMin(1, decalMax(0, value));

/** Soft surface finishes that get their own bullet-hole look. */
export const SOFT_FINISH_SKIN_IDS: Record<string, number> = { film: 1, hide: 2, rubber: 3, card: 4, plastic: 5, sacking: 6 };

/** Bullet-hole radius per soft finish (index from the table above). */
export const SOFT_FINISH_HOLE_RADII = [0, 0.074, 0.042, 0.044, 0.068, 0.053, 0.077];

/** Bullet-hole kind per hard surface material. */
export const MATERIAL_HOLE_KINDS: Record<string, number> = { tile: 0, concrete: 1, gravel: 1, metal: 2, wood: 3, glass: 0 };

/** Bullet-hole radius per hole kind. */
export const HOLE_KIND_RADII = [0.099, 0.076, 0.044, 0.058, 1];

/** 32-bit words per decal vertex: xyz, packed uv, packed normal, packed style. */
export const DECAL_VERTEX_WORDS = 6;

/** Packs two values in -1..1 as signed 16-bit halves of one word. */
export const packSnorm16Pair = (u: number, v: number): number => (decalRound(u * 32767) & 65535) | (decalRound(v * 32767) << 16);

/** Octahedral encoding of a unit normal into one word. */
export function packOctahedralNormal(normal: Vector3): number {
  const scale = 1 / (decalAbs(normal.x) + decalAbs(normal.y) + decalAbs(normal.z));
  const octX = normal.x * scale;
  const octY = normal.y * scale;
  return normal.z >= 0
    ? packSnorm16Pair(octX, octY)
    : packSnorm16Pair((1 - decalAbs(octY)) * (octX < 0 ? -1 : 1), (1 - decalAbs(octX)) * (octY < 0 ? -1 : 1));
}

/** Scratch vertices of the decal being projected (float view). */
export const decalScratchFloats = new Float32Array(DECAL_VERTEX_WORDS * 3 * 248);

/** The same scratch vertices as 32-bit words. */
export const decalScratchWords = new Uint32Array(decalScratchFloats.buffer);

/** Number of scratch words written by the last projection. */
export let decalScratchLength = 0;

export function pushDecalScratchVertex(position: Vector3, u: number, v: number, packedNormal: number, packedStyle: number): void {
  decalScratchFloats[decalScratchLength] = position.x;
  decalScratchFloats[decalScratchLength + 1] = position.y;
  decalScratchFloats[decalScratchLength + 2] = position.z;
  decalScratchWords[decalScratchLength + 3] = packSnorm16Pair(u, v);
  decalScratchWords[decalScratchLength + 4] = packedNormal;
  decalScratchWords[decalScratchLength + 5] = packedStyle;
  decalScratchLength += DECAL_VERTEX_WORDS;
}

interface ClipVertex {
  u: number;
  v: number;
  w: number;
}

export const createDecalClipVertex = (): ClipVertex => ({ u: 0, v: 0, w: 0 });

export const decalClipPolygonA: ClipVertex[] = Array.from({ length: 10 }, createDecalClipVertex);

export const decalClipPolygonB: ClipVertex[] = Array.from({ length: 10 }, createDecalClipVertex);

/** Clips a polygon against one face of the unit decal box; returns the new vertex count. */
export function clipDecalPolygonToPlane(
  input: ClipVertex[],
  output: ClipVertex[],
  count: number,
  axis: 'u' | 'v' | 'w',
  sign: number,
): number {
  let outCount = 0;
  let previous = input[count - 1];
  let previousSide = sign * previous[axis] - 1;
  for (let i = 0; i < count; i++) {
    const current = input[i];
    const currentSide = sign * current[axis] - 1;
    if (previousSide > 0 != currentSide > 0) {
      const t = previousSide / (previousSide - currentSide);
      const crossing = output[outCount++];
      crossing.u = previous.u + (current.u - previous.u) * t;
      crossing.v = previous.v + (current.v - previous.v) * t;
      crossing.w = previous.w + (current.w - previous.w) * t;
    }
    if (currentSide <= 0) {
      const kept = output[outCount++];
      kept.u = current.u;
      kept.v = current.v;
      kept.w = current.w;
    }
    previous = current;
    previousSide = currentSide;
  }
  return outCount;
}

/**
 * Projects a decal box (axes decalTangent, decalBitangent and `normal`) onto the world
 * triangles it touches, leaving the clipped triangles in the scratch buffer.
 * Returns true when any of them belongs to a detail mesh.
 */
export function projectDecalOntoSurfaces(
  trace: any,
  center: Vector3,
  normal: Vector3,
  halfU: number,
  halfV: number,
  halfDepth: number,
  onlyMaterial: any,
  packedStyle: number,
  maxTriangles: number,
  options?: any,
): boolean {
  decalBoundsMin.set(
    decalAbs(decalTangent.x) * halfU + decalAbs(decalBitangent.x) * halfV + decalAbs(normal.x) * halfDepth,
    decalAbs(decalTangent.y) * halfU + decalAbs(decalBitangent.y) * halfV + decalAbs(normal.y) * halfDepth,
    decalAbs(decalTangent.z) * halfU + decalAbs(decalBitangent.z) * halfV + decalAbs(normal.z) * halfDepth,
  );
  decalBoundsMax.addVectors(center, decalBoundsMin);
  decalBoundsMin.subVectors(center, decalBoundsMin);
  decalScratchLength = 0;
  let touchesDetail = false;
  const toBoxSpace = (vertex: ClipVertex, coords: any, offset: number): number => {
    const dx = coords[offset] - center.x;
    const dy = coords[offset + 1] - center.y;
    const dz = coords[offset + 2] - center.z;
    vertex.u = (decalTangent.x * dx + decalTangent.y * dy + decalTangent.z * dz) / halfU;
    vertex.v = (decalBitangent.x * dx + decalBitangent.y * dy + decalBitangent.z * dz) / halfV;
    vertex.w = (normal.x * dx + normal.y * dy + normal.z * dz) / halfDepth;
    return (
      (vertex.u > 1 ? 1 : vertex.u < -1 ? 2 : 0) |
      (vertex.v > 1 ? 4 : vertex.v < -1 ? 8 : 0) |
      (vertex.w > 1 ? 16 : vertex.w < -1 ? 32 : 0)
    );
  };
  const emit = (vertex: ClipVertex, packedNormal: number): void => {
    decalVertexScratch
      .copy(center)
      .addScaledVector(decalTangent, vertex.u * halfU)
      .addScaledVector(decalBitangent, vertex.v * halfV)
      .addScaledVector(normal, vertex.w * halfDepth);
    if (options?.du)
      pushDecalScratchVertex(decalVertexScratch, options.u + vertex.u * options.du, options.v + vertex.v * options.dv, packedNormal, packedStyle);
    else pushDecalScratchVertex(decalVertexScratch, vertex.u, vertex.v, packedNormal, packedStyle);
  };
  trace.visit(
    decalBoundsMin,
    decalBoundsMax,
    (coords: any, a: number, b: number, c: number, material: any, isDetail: any): false | void => {
      if (
        (onlyMaterial ? onlyMaterial !== material : material === 'glass' || material === 'water') ||
        (coords[a] < decalBoundsMin.x && coords[b] < decalBoundsMin.x && coords[c] < decalBoundsMin.x) ||
        (coords[a] > decalBoundsMax.x && coords[b] > decalBoundsMax.x && coords[c] > decalBoundsMax.x) ||
        (coords[a + 1] < decalBoundsMin.y && coords[b + 1] < decalBoundsMin.y && coords[c + 1] < decalBoundsMin.y) ||
        (coords[a + 1] > decalBoundsMax.y && coords[b + 1] > decalBoundsMax.y && coords[c + 1] > decalBoundsMax.y) ||
        (coords[a + 2] < decalBoundsMin.z && coords[b + 2] < decalBoundsMin.z && coords[c + 2] < decalBoundsMin.z) ||
        (coords[a + 2] > decalBoundsMax.z && coords[b + 2] > decalBoundsMax.z && coords[c + 2] > decalBoundsMax.z)
      )
        return;
      const outsideA = toBoxSpace(decalClipPolygonA[0], coords, a);
      const outsideB = toBoxSpace(decalClipPolygonA[1], coords, b);
      const outsideC = toBoxSpace(decalClipPolygonA[2], coords, c);
      if (outsideA & outsideB & outsideC) return;
      decalEdgeScratchA.set(coords[b] - coords[a], coords[b + 1] - coords[a + 1], coords[b + 2] - coords[a + 2]);
      decalEdgeScratchB.set(coords[c] - coords[a], coords[c + 1] - coords[a + 1], coords[c + 2] - coords[a + 2]);
      decalTriangleNormal.crossVectors(decalEdgeScratchA, decalEdgeScratchB).normalize();
      const facing = decalTriangleNormal.dot(normal);
      if (decalAbs(facing) < (options?.cos ?? (onlyMaterial ? 0.49 : 0.27))) return;
      if (facing < 0) decalTriangleNormal.negate();
      let count = 3;
      if (outsideA | outsideB | outsideC) {
        for (const axis of ['u', 'v', 'w'] as const) {
          count = clipDecalPolygonToPlane(decalClipPolygonA, decalClipPolygonB, count, axis, 1);
          if (count < 3) return;
          count = clipDecalPolygonToPlane(decalClipPolygonB, decalClipPolygonA, count, axis, -1);
          if (count < 3) return;
        }
      }
      const packedNormal = packOctahedralNormal(decalTriangleNormal);
      for (let i = 2; i < count; i++) {
        if (decalScratchLength >= maxTriangles * 3 * DECAL_VERTEX_WORDS) return false;
        emit(decalClipPolygonA[0], packedNormal);
        emit(decalClipPolygonA[i - 1], packedNormal);
        emit(decalClipPolygonA[i], packedNormal);
      }
      if (isDetail) touchesDetail = true;
    },
  );
  return touchesDetail;
}

/** A fixed range of the shared decal vertex buffer, reused as a ring. */
export class DecalVertexPage {
  declare start: number;
  declare end: number;
  declare items: any[];
  declare cursor: number;
  declare dirty: number;
  declare wrapped: number;

  constructor(start: number, size: number) {
    this.start = start;
    this.end = start + size;
    this.clear();
  }

  clear(): void {
    if (this.items) for (const item of this.items) item.n = 0;
    this.items = [];
    this.cursor = this.start;
    this.dirty = this.end;
    this.wrapped = this.end;
  }

  /** Reserves room for the scratch decal, evicting the oldest decals it overwrites. */
  store(center: Vector3, radius: number, detail: any, kind: number): any {
    if (!decalScratchLength) return;
    const vertexCount = decalScratchLength / DECAL_VERTEX_WORDS;
    if (this.cursor + vertexCount > this.end) {
      while (this.items.length && this.items[0].first >= this.cursor) this.items.shift().n = 0;
      this.wrapped = decalMin(this.wrapped, this.dirty);
      this.dirty = this.cursor = this.start;
    }
    const first = this.cursor;
    this.dirty = decalMin(this.dirty, first);
    this.cursor += vertexCount;
    const items = this.items;
    while (items.length && items[0].first >= first && items[0].first < this.cursor) items.shift().n = 0;
    const item = {
      center: new Vector3().copy(center),
      radius: radius,
      detail: detail,
      kind: kind,
      first: first,
      n: vertexCount,
      visible: false,
    };
    items.push(item);
    return item;
  }

  upload(queue: any, buffer: any, data: any): void {
    if (this.wrapped < this.end)
      queue.writeBuffer(
        buffer,
        this.wrapped * DECAL_VERTEX_WORDS * 4,
        data,
        this.wrapped * DECAL_VERTEX_WORDS,
        (this.end - this.wrapped) * DECAL_VERTEX_WORDS,
      );
    if (this.dirty < this.cursor)
      queue.writeBuffer(
        buffer,
        this.dirty * DECAL_VERTEX_WORDS * 4,
        data,
        this.dirty * DECAL_VERTEX_WORDS,
        (this.cursor - this.dirty) * DECAL_VERTEX_WORDS,
      );
    this.dirty = this.end;
    this.wrapped = this.end;
  }
}

/**
 * All persistent marks on the station: bullet holes, scorch marks, blood
 * pools, stains and drops, footprints, and the rings under resting casings.
 */
export class SurfaceDecalHistory {
  declare smoke: DecalVertexPage;
  declare contacts: DecalVertexPage;
  declare landmarks: DecalVertexPage;
  declare holes: DecalVertexPage;
  declare pools: DecalVertexPage;
  declare stains: DecalVertexPage;
  declare drops: DecalVertexPage;
  declare prints: DecalVertexPage;
  declare pages: DecalVertexPage[];
  declare data: Uint32Array;
  declare coords: Float32Array;
  declare indices: Uint32Array;
  declare previous: number;
  declare seed: number;
  declare regions: Set<number>;
  declare wet: any[];
  declare seen: WeakSet<object>;
  declare dirty: boolean;
  declare total: number;
  declare soot: number;
  declare eye: any;
  declare scree: any;
  declare fast: any;

  constructor() {
    this.smoke = new DecalVertexPage(0, 12288);
    this.contacts = new DecalVertexPage(this.smoke.end, 24576);
    this.landmarks = new DecalVertexPage(this.contacts.end, 16384);
    this.holes = new DecalVertexPage(this.landmarks.end, 49152);
    this.pools = new DecalVertexPage(this.holes.end, 16384);
    this.stains = new DecalVertexPage(this.pools.end, 30720);
    this.drops = new DecalVertexPage(this.stains.end, 9216);
    this.prints = new DecalVertexPage(this.drops.end, 18432);
    this.pages = [
      this.smoke,
      this.contacts,
      this.landmarks,
      this.holes,
      this.pools,
      this.stains,
      this.drops,
      this.prints,
    ];
    this.data = new Uint32Array(this.prints.end * DECAL_VERTEX_WORDS);
    this.coords = new Float32Array(this.data.buffer);
    this.indices = new Uint32Array(this.prints.end);
    this.reset();
  }

  reset(): void {
    for (const page of this.pages) page.clear();
    this.previous = -1;
    this.seed = 8111;
    this.regions = new Set();
    this.wet = [];
    this.seen = new WeakSet();
    this.dirty = true;
    this.total = this.soot = 0;
  }

  rand(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  /** Copies the scratch decal into a page. */
  add(page: DecalVertexPage, center: Vector3, radius: number, detail: any, kind: number): any {
    const item = page.store(center, radius, detail, kind);
    if (item) {
      this.data.set(decalScratchWords.subarray(0, decalScratchLength), item.first * DECAL_VERTEX_WORDS);
      this.dirty = true;
    }
    return item;
  }

  /** Contact shadow under a casing that came to rest. */
  contact(trace: any, casing: any): any {
    if (!trace?.visit) return;
    const surface = casing.surface;
    decalBitangent.copy(casing.long);
    decalTangent.crossVectors(decalBitangent, surface);
    decalCenterScratch.copy(casing.p).addScaledVector(surface, -casing.radius);
    const halfWidth = casing.radius * 1.94;
    const halfLength = casing.length + casing.radius * 0.87;
    const packedStyle = 68 | (decalRound((halfLength / halfWidth) * 32) << 8);
    const detail = projectDecalOntoSurfaces(trace, decalCenterScratch, surface, halfWidth, halfLength, 0.0057, null, packedStyle, 8, { cos: 0.823 });
    return this.add(this.contacts, decalCenterScratch, halfLength + halfWidth, detail, 4);
  }

  /** Blood mark: kind 0 = stain, 2 = drop, 3 = pool. */
  stain(
    trace: any,
    center: Vector3,
    normal: Vector3,
    tangent: Vector3,
    bitangent: Vector3,
    halfU: number,
    halfV: number,
    kind: number,
    variant: number,
    time: number,
  ): any {
    if (!trace?.visit || (kind === 2 && decalMax(halfU, halfV) < 0.047)) return;
    const packedStyle = 5 | (variant << 3) | (kind << 5) | ((decalRound(time * 64) & 16777215) << 7);
    const page = kind === 3 ? this.pools : kind === 2 ? this.drops : this.stains;
    decalTangent.copy(tangent);
    decalBitangent.copy(bitangent);
    const size = decalMax(halfU, halfV);
    const detail = projectDecalOntoSurfaces(
      trace,
      center,
      normal,
      halfU,
      halfV,
      kind === 3 ? 0.036 : kind === 2 ? 0.007 : 0.021,
      null,
      packedStyle,
      kind === 3 ? 88 : kind === 2 ? 9 : 35,
      { cos: 0.74 },
    );
    const item = this.add(page, center, size * 1.38, detail, 5);
    if (item && normal.y > 0.57 && (kind === 3 || kind === 0)) {
      item.transfer = { time: decalRound(time * 64) / 64, kind: kind, variant: variant };
      if (this.wet.length >= 192) this.wet.shift();
      this.wet.push(item);
    }
    return item;
  }

  /** Smear between two points on the same surface. */
  drag(trace: any, from: Vector3, to: Vector3, normal: Vector3, halfWidth: number, time: number): any {
    if (!trace?.visit) return;
    decalNormalScratch.copy(normal);
    decalBitangent.subVectors(to, from);
    const offPlane = decalBitangent.dot(normal);
    if (decalAbs(offPlane) > 0.048) return;
    decalBitangent.addScaledVector(normal, -offPlane);
    const length = decalBitangent.length();
    if (length < 0.047 || length > 0.79) return;
    decalBitangent.multiplyScalar(1 / length);
    decalTangent.crossVectors(decalBitangent, normal);
    decalCenterScratch.lerpVectors(from, to, 0.5);
    const halfLength = length * 0.5 + 0.047;
    const packedStyle = 2147483653 | (Math.floor(4 * this.rand()) << 3) | (decalRound(time * 64) << 7);
    const detail = projectDecalOntoSurfaces(trace, decalCenterScratch, decalNormalScratch, halfWidth, halfLength, 0.024, null, packedStyle, 48, { cos: 0.78 });
    return this.add(this.stains, decalCenterScratch, Math.hypot(halfWidth, halfLength), detail, 5);
  }

  /** How much wet blood lies under a point (0..1), for bloody footprints. */
  bloodAt(x: number, y: number, z: number, time: number, sampleTexture: any): number {
    let amount = 0;
    for (let i = this.wet.length - 1; i >= 0; i--) {
      const item = this.wet[i];
      const transfer = item.transfer;
      const age = time - transfer.time;
      if (age >= 116) break;
      if (!item.n || (age >= 24 && transfer.kind !== 3)) continue;
      const center = item.center;
      const dx = x - center.x;
      const dz = z - center.z;
      if (!(dx * dx + dz * dz > item.radius * item.radius)) {
        amount = decalMax(amount, this.blood(item, x, y, z, time, sampleTexture));
        if (amount >= 1) return 1;
      }
    }
    return amount;
  }

  /** Samples one blood decal at a world point by finding the triangle that contains it. */
  blood(item: any, x: number, y: number, z: number, time: number, sampleTexture: any): number {
    if (!item?.n || !item.transfer) return 0;
    const { kind, variant, time: startTime } = item.transfer;
    const spread = clampUnitSurfaceDecal(decalMax(0, time - startTime) / 3.04);
    const isPool = kind === 3;
    const splash = clampUnitSurfaceDecal((time - startTime) / 0.068);
    const growth = isPool ? 0.088 + 0.912 * Math.sqrt(spread * (2 - spread)) : 0.47 + 0.53 * (1 - (1 - splash) ** 3);
    const uAt = (word: number): number => ((this.data[word + 3] << 16) >> 16) / 32767;
    const vAt = (word: number): number => (this.data[word + 3] >> 16) / 32767;
    const coords = this.coords;
    for (let v0 = item.first * DECAL_VERTEX_WORDS; v0 < (item.first + item.n) * DECAL_VERTEX_WORDS; v0 += 3 * DECAL_VERTEX_WORDS) {
      const v1 = v0 + DECAL_VERTEX_WORDS;
      const v2 = v1 + DECAL_VERTEX_WORDS;
      const edge1X = coords[v1] - coords[v0];
      const edge1Z = coords[v1 + 2] - coords[v0 + 2];
      const edge2X = coords[v2] - coords[v0];
      const edge2Z = coords[v2 + 2] - coords[v0 + 2];
      const area = edge1X * edge2Z - edge2X * edge1Z;
      if (decalAbs(area) < 1e-10) continue;
      const bary1 = ((x - coords[v0]) * edge2Z - (z - coords[v0 + 2]) * edge2X) / area;
      const bary2 = ((z - coords[v0 + 2]) * edge1X - (x - coords[v0]) * edge1Z) / area;
      if (bary1 < -1e-5 || bary2 < -1e-5 || bary1 + bary2 > 1.00001) continue;
      const height = coords[v0 + 1] + bary1 * (coords[v1 + 1] - coords[v0 + 1]) + bary2 * (coords[v2 + 1] - coords[v0 + 1]);
      if (decalAbs(height - y) > 0.013) continue;
      const du1 = uAt(v1) - uAt(v0);
      const dv1 = vAt(v1) - vAt(v0);
      const du2 = uAt(v2) - uAt(v0);
      const dv2 = vAt(v2) - vAt(v0);
      const u = (uAt(v0) + bary1 * du1 + bary2 * du2) / growth;
      const v = (vAt(v0) + bary1 * dv1 + bary2 * dv2) / growth;
      if (u * u + v * v > 0.956) return 0;
      const footprint = decalAbs((du1 * dv2 - du2 * dv1) / area) * ((0.49 * 0.25) / growth) ** 2;
      const wetness = isPool
        ? 1 - clampUnitSurfaceDecal((time - startTime - 47) / 69)
        : 0.65 * clampUnitSurfaceDecal((24 - time + startTime) / 14);
      return sampleTexture((variant + 0.5 + 0.49 * u) / 4, (kind + 0.5 - 0.49 * v) / 4, footprint) * wetness;
    }
    return 0;
  }

  /** Footprint, in up to three sections along the sole according to what each part stepped in. */
  print(trace: any, foot: any, sections: any[], bounds: number[], time: number): void {
    if (!trace?.visit) return;
    const { yaw, tilt, sole, side, serial } = foot;
    decalTangent.set(Math.cos(yaw), 0, -Math.sin(yaw));
    decalBitangent.set(Math.sin(yaw) * Math.cos(tilt), -Math.sin(tilt), Math.cos(yaw) * Math.cos(tilt));
    decalNormalScratch.crossVectors(decalBitangent, decalTangent);
    for (let section = 0; section < 3; section++) {
      const residue = sections[section];
      if (!residue || residue.amount < 0.132) continue;
      const from = bounds[section * 2];
      while (section < 2 && residue === sections[section + 1]) section++;
      const to = bounds[2 * section + 2];
      const middle = 0.5 * (from + to);
      const halfLength = 0.14 * (to - from);
      decalCenterScratch.copy(sole).addScaledVector(decalBitangent, 0.28 * middle - 0.2);
      decalCenterScratch.y -= 0.001;
      const row = (serial & 1) + (residue.blood ? 2 : 0);
      const kind = residue.blood ? 6 : 7;
      const packedStyle = kind | (decalRound(time * 4) << 4);
      const uvOptions = {
        cos: 0.866,
        u: (residue.level - 0.5) / 8,
        du: (side < 0 ? -1 : 1) / 16,
        v: (row + middle) / 4,
        dv: (to - from) / 8,
      };
      const detail = projectDecalOntoSurfaces(trace, decalCenterScratch, decalNormalScratch, 0.07, halfLength, 0.014, null, packedStyle, 32, uvOptions);
      const item = this.add(this.prints, decalCenterScratch, halfLength + 0.087, detail, kind);
      if (item && !residue.blood) item.expiry = time + 36;
    }
  }

  /** Bullet hole (or wall-slam dent); repeated hits on one spot tear a bigger hole. */
  impact(trace: any, hit: any, scale = 1): void {
    const { pos, normal, dir, weapon } = hit;
    if (!normal || !pos || hit.window || hit.movingTrain || hit.hazard || hit.aperture) return;
    const finish = trace.finish?.(hit) ?? getHitImpactSurface(hit);
    const skin = SOFT_FINISH_SKIN_IDS[finish] ?? 0;
    const kind = skin ? 2 : MATERIAL_HOLE_KINDS[finish];
    if (kind === undefined) return;
    const isShotgun = weapon === 'shotgun';
    const isWood = kind === 3;
    const isMasonry = kind < 2;
    const weaponScale = (weapon === 'marksman' ? 1.39 : isShotgun ? 0.67 : weapon === 'smg' ? 0.83 : 1) * scale;
    const size = (SOFT_FINISH_HOLE_RADII[skin] || HOLE_KIND_RADII[kind]) * weaponScale * (hit.exit ? 1.39 : 1) * (0.88 + 0.26 * this.rand());
    const spin = this.rand();
    let crowding = 0;
    let sameSpot: any;
    for (const items of [this.holes.items, this.landmarks.items])
      for (let i = items.length - 1; i >= decalMax(0, items.length - 64); i--) {
        const other = items[i];
        if (!other.n || other.kind !== kind || other.skin !== skin || other.normal.dot(normal) < 0.85) continue;
        const closeness = distanceSquaredBetween(other.center, pos) / (size * size);
        if (closeness > 0.32) continue;
        crowding += 1 - closeness / 0.32;
        if (closeness < 0.015) sameSpot = other;
      }
    const torn = clampUnitSurfaceDecal(decalMax(crowding * 0.32, sameSpot ? sameSpot.torn + 0.33 : 0));
    if (sameSpot && sameSpot.torn >= 1 && size <= sameSpot.size) return;
    const radius = decalMax(size, sameSpot?.size ?? 0) * (1 + torn * (isMasonry ? 0.79 : 0.4));
    const grazing = dir ? clampUnitSurfaceDecal(1 - decalAbs(normal.x * dir.x + normal.y * dir.y + normal.z * dir.z)) : 0;
    decalTangent.copy(decalAbs(normal.y) > 0.82 ? DECAL_FORWARD_AXIS : DECAL_UP_AXIS)
      .cross(normal)
      .normalize();
    if (isWood) decalTangent.applyAxisAngle(normal, (hit.response === 'wood' ? 0 : Math.PI * 0.5) + 0.095 * (spin - 0.5));
    else if (grazing > 0.22) {
      decalTangent.copy(dir);
      decalTangent.addScaledVector(normal, -decalTangent.dot(normal)).normalize();
    } else decalTangent.applyAxisAngle(normal, spin * 6.283185);
    decalBitangent.crossVectors(normal, decalTangent);
    const stretch = skin === 1 || skin === 4 || skin === 6 ? 1.27 : skin ? 0.94 : 1;
    const halfU = radius * (isWood ? 0.794 : (1 + grazing * 1.1) * stretch);
    const halfV = radius * (isWood ? 0.97 : (0.91 + this.rand() * 0.18) / stretch);
    const roll = Math.floor(this.rand() * 4);
    const variant = skin === 3 ? roll & 1 : skin === 5 ? 2 + (roll & 1) : roll;
    const packedStyle =
      kind | (variant << 3) | (decalRound(this.rand() * 255) << 8) | (decalRound(torn * 255) << 16) | (skin << 24);
    const halfDepth = skin ? decalMin(0.008, radius * 0.14) : decalMin(0.011, radius * (isMasonry ? 0.101 : 0.081));
    const detail = projectDecalOntoSurfaces(trace, pos, normal, halfU, halfV, halfDepth, finish, packedStyle, 92);
    if (!decalScratchLength) return;
    const region =
      (Math.floor(pos.x / 1.5) + 64) * 4096 + (Math.floor(pos.z / 1.5) + 128) * 16 + Math.floor(pos.y / 1.5);
    const isLandmark = !this.regions.has(region) && !hit.exit && decalScratchLength <= DECAL_VERTEX_WORDS * 60;
    if (isLandmark) this.regions.add(region);
    const item = this.add(isLandmark ? this.landmarks : this.holes, pos, Math.hypot(halfU, halfV), detail, kind);
    item.skin = skin;
    item.normal = new Vector3().copy(normal);
    item.torn = torn;
    item.size = decalMax(size, sameSpot?.size ?? 0);
    if (sameSpot && sameSpot.first >= this.holes.start) sameSpot.n = 0;
    if ((!this.eye || distanceSquaredBetween(this.eye, pos) < 144) && (!isShotgun || hit.pellet < 2))
      this.scree?.attach(item, trace, finish, decalTangent, decalBitangent, halfU, halfV, this.fast);
  }

  /** Scorch marks (and, for panels and fuel, debris impacts) around an explosion or failure. */
  fallout(trace: any, event: any): void {
    const origin = event.pos;
    const isPanel = event.kind === 'panel';
    const isFuel = event.kind === 'fuel';
    const isArc = event.kind === 'arc';
    if (!isPanel && !isFuel && !isArc && event.type !== 'detonate') return;
    const reach = isPanel ? 1.63 : isFuel ? 1.95 : isArc ? 0.41 : 1.04;
    const count = isPanel ? 8 : isFuel ? 6 : isArc ? 4 : 2;
    for (let i = 0; i < count; i++) {
      const angle = ((i + this.rand()) * Math.PI * 2) / count;
      const sin = Math.sin(angle);
      const cos = Math.cos(angle);
      const distance = i ? reach * (0.37 + 0.53 * this.rand()) : 0;
      decalCenterScratch.copy(origin);
      if (isArc) decalNormalScratch.set(sin, 0.25 - this.rand() * 0.5, cos).normalize();
      else {
        decalCenterScratch.x += sin * distance;
        decalCenterScratch.z += cos * distance;
        decalCenterScratch.y += 0.21;
        decalNormalScratch.copy(DECAL_DOWN_AXIS);
      }
      const surfaceHit = trace(decalCenterScratch, decalNormalScratch, isArc ? 0.78 : 2.26);
      if (!surfaceHit || surfaceHit.material === 'water' || surfaceHit.material === 'glass') continue;
      const normal = surfaceHit.normal;
      decalCenterScratch.addScaledVector(decalNormalScratch, surfaceHit.distance);
      decalTangent.copy(decalAbs(normal.y) > 0.82 ? DECAL_FORWARD_AXIS : DECAL_UP_AXIS)
        .cross(normal)
        .normalize()
        .applyAxisAngle(normal, angle);
      decalBitangent.crossVectors(normal, decalTangent);
      const radius = reach * (i ? 0.19 + this.rand() * 0.29 : 1);
      const packedStyle = 4 | (Math.floor(this.rand() * 4) << 3) | (isPanel ? 32 : 0);
      const detail = projectDecalOntoSurfaces(trace, decalCenterScratch, normal, radius, radius * 0.81, 0.095, null, packedStyle, 210);
      this.add(this.smoke, decalCenterScratch, radius * 1.4, detail, 4);
      if (isPanel || (isFuel && i === 0))
        this.impact(trace, { pos: decalCenterScratch, normal: normal, ...surfaceHit }, 1.42 + this.rand() * 1.94);
    }
  }

  update(state: any, trace: any): void {
    if (state.time < this.previous) this.reset();
    this.previous = state.time;
    if (!trace?.visit) return;
    for (const event of state.events) {
      if (this.seen.has(event)) continue;
      if (event.type === 'impact') this.impact(trace, event);
      else if (event.type === 'wallSlam') this.impact(trace, event, decalMax(0.81, event.strength * 2.35));
      else if (event.type === 'failure' || event.type === 'detonate') this.fallout(trace, event);
      else continue;
      this.seen.add(event);
    }
  }

  /** Rebuilds the list of visible decal vertices; returns false when nothing changed. */
  select(view: any): boolean {
    const eye = view.camera.position;
    const reduced = view.values[183] !== 1;
    const detailRange = reduced ? 16 : 27;
    const plainRange = reduced ? 15 : 31;
    for (const page of this.pages)
      for (const item of page.items) {
        if (!item.n) {
          if (item.visible) this.dirty = true;
          item.visible = false;
          continue;
        }
        const range =
          page === this.contacts
            ? reduced
              ? 3.5
              : 6.4
            : decalMin(item.detail ? detailRange : plainRange, 9 + item.radius * 134);
        const visible =
          !(item.expiry <= this.previous) &&
          distanceSquaredBetween(eye, item.center) < range * range &&
          view.visible.intersectsSphere(item);
        if (item.visible !== visible) {
          item.visible = visible;
          this.dirty = true;
        }
      }
    if (!this.dirty) return false;
    this.dirty = false;
    let count = 0;
    for (const page of this.pages) {
      for (const item of page.items)
        if (item.visible) {
          const end = item.first + item.n;
          for (let vertex = item.first; vertex < end; vertex++) this.indices[count++] = vertex;
        }
      if (page === this.contacts) this.soot = count;
    }
    this.total = count;
    return true;
  }
}
