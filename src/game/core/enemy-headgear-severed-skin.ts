import { Bone, BufferAttribute, BufferGeometry, Vector3 } from 'three';
import { TUMBLING_UP_AXIS, TumblingHullBody, extractSeveredHeadHull, scaleShamblerHeadHull, severedHeadHullCache, tumblingFloorProbeOrigin, tumblingInverseRotation, tumblingTorqueAxis, tumblingTravelDirection } from './platform-small-props-tumbling-body';
import { ENEMY_JOINT_REST_POSITIONS, SKELETON_JOINT_NAMES } from './skeleton-rest-train-wake-kick';
import { t } from '../i18n';

/** Helmet or hat: rides the head bone until a head shot knocks it loose, then tumbles as a rigid body. */
export class EnemyHeadgear extends TumblingHullBody {
  declare bone: Bone;
  declare type: string;
  declare loose: boolean;
  declare time: number;
  declare offset: Vector3;
  declare scale: number | undefined;

  constructor(type: string, bodyOptions: any) {
    super(bodyOptions);
    this.bone = new Bone();
    this.bone.name = 'headgear';
    this.bone.position.fromArray(ENEMY_JOINT_REST_POSITIONS[type].head);
    this.type = type;
    this.loose = false;
  }

  /** Detaches the headgear and throws it away from the hit. */
  knock(rig: any, root: any, hit: any): void {
    if (this.loose || hit.zone !== 'head') return;
    const isBrute = this.type === 'brute';
    const isShambler = this.type === 'shambler';
    if (isBrute && !hit.kill && hit.weapon !== 'shotgun' && (hit.count || 1) < 2) return;
    this.loose = true;
    this.tick = this.quiet = 0;
    this.time = hit.time || 0;
    this.q.copy(root.quaternion).multiply(rig.q.head);
    this.center
      .copy(this.offset)
      .applyQuaternion(rig.q.head)
      .add(rig.p.head)
      .applyQuaternion(root.quaternion)
      .add(root.position);
    tumblingTravelDirection.copy(hit.dir).normalize();
    tumblingTorqueAxis.crossVectors(tumblingTravelDirection, TUMBLING_UP_AXIS);
    if (tumblingTorqueAxis.lengthSq() < 0.001) tumblingTorqueAxis.set(1, 0, 0);
    tumblingTorqueAxis.normalize();
    tumblingFloorProbeOrigin.subVectors(hit.pos, this.center);
    const sideSign = tumblingTorqueAxis.dot(tumblingFloorProbeOrigin) < 0 ? -1 : 1;
    const strength = (hit.weapon === 'shotgun' ? 1.24 : 1) * (isBrute ? 0.74 : 1);
    this.velocity
      .copy(tumblingTravelDirection)
      .multiplyScalar(isShambler ? -0.47 : 1.47)
      .addScaledVector(tumblingTorqueAxis, sideSign * (isShambler ? 1.63 : 1.92))
      .addScaledVector(TUMBLING_UP_AXIS, isShambler ? 1.37 : 2.43)
      .multiplyScalar(strength);
    this.spin
      .crossVectors(tumblingFloorProbeOrigin, tumblingTravelDirection)
      .multiplyScalar(59)
      .addScaledVector(tumblingTorqueAxis, isShambler ? -7.3 : -5.7)
      .addScaledVector(tumblingTravelDirection, 7.83 * sideSign)
      .addScaledVector(TUMBLING_UP_AXIS, sideSign * 4.86)
      .clampLength(0, 16.9);
  }

  update(rig: any, root: any, pose: any, world: any, trace: any): void {
    this.bone.scale.x = this.scale ?? 1;
    if (!this.loose) {
      this.bone.position.copy(rig.p.head);
      this.bone.quaternion.copy(rig.q.head);
      return;
    }
    this.advance((pose.time || 0) - this.time, world, trace, pose);
    tumblingInverseRotation.copy(root.quaternion).invert();
    this.bone.quaternion.copy(tumblingInverseRotation).multiply(this.q);
    this.bone.position
      .copy(this.center)
      .sub(pose)
      .applyQuaternion(tumblingInverseRotation)
      .sub(tumblingFloorProbeOrigin.copy(this.offset).applyQuaternion(this.bone.quaternion));
  }
}

/** Neck cut plane parameters (head severing follows a slanted, slightly ragged plane instead of skin weights). */
interface NeckCutPlane {
  pivot: number[];
  height: number;
  slope: number;
}

/** Describes which bones fall on the far (severed) side of a cut for one body region. */
interface SeverRegion {
  region: string;
  head: boolean;
  leg: boolean;
  side: string;
  socket: string;
  pivot: string;
  distal: boolean[];
  neck: NeckCutPlane | null;
  owner: number[];
}

type CutEdge = [Vector3, Vector3];

interface SeveredSkinPart {
  geometry: BufferGeometry;
  edges: CutEdge[];
  farEdges?: CutEdge[];
}

interface CutVertex {
  a: number;
  b: number;
  t: number;
  point: Vector3;
}

export const severedSkinCache = new WeakMap<object, Map<any, SeveredSkinPart>>();
export const severSectionCache = new WeakMap<object, Map<string, BufferGeometry>>();
export const newSeverVector = (): Vector3 => new Vector3();
export const severEdgeKey = (a: number, b: number): number => (a < b ? a * 65536 + b : b * 65536 + a);
export const lerpSeverAttribute = (from: number, to: number, t: number): number => from + (to - from) * t;

export function describeSeverRegion(region: string, enemyType?: string): SeverRegion {
  const side = region.slice(-1);
  const isHead = region === 'head';
  const isLeg = region.startsWith('leg');
  const socket = isHead ? 'neck' : (isLeg ? 'thigh' : 'arm') + side;
  const pivot = isHead ? 'head' : (isLeg ? 'knee' : 'elbow') + side;
  const distal: boolean[] = SKELETON_JOINT_NAMES.map((boneName: string) =>
    isHead
      ? boneName === 'head' || boneName === 'jaw'
      : boneName.endsWith(side) &&
        (isLeg
          ? boneName.startsWith('knee') || boneName.startsWith('foot')
          : boneName.startsWith('wrist') || boneName.startsWith('elbow') || boneName.startsWith('d')),
  );
  if (isHead) {
    for (let i = SKELETON_JOINT_NAMES.length; i < SKELETON_JOINT_NAMES.length + 13; i++) distal[i] = i !== SKELETON_JOINT_NAMES.length + 6;
  }
  const neck: NeckCutPlane | null =
    isHead && enemyType
      ? {
          pivot: ENEMY_JOINT_REST_POSITIONS[enemyType].neck,
          height: enemyType === 'brute' ? 0.03 : 0.0125,
          slope: enemyType === 'brute' ? 0.6 : 0.36,
        }
      : null;
  return {
    region: region,
    head: isHead,
    leg: isLeg,
    side: side,
    socket: socket,
    pivot: pivot,
    distal: distal,
    neck: neck,
    owner: [SKELETON_JOINT_NAMES.indexOf(socket), SKELETON_JOINT_NAMES.indexOf(pivot)],
  };
}

/** Signed height of a vertex above the ragged neck cut plane. */
export function neckCutPlaneHeight(position: BufferAttribute, index: number, neck: NeckCutPlane): number {
  const x = position.getX(index);
  const y = position.getY(index) - neck.pivot[1];
  const z = position.getZ(index) - neck.pivot[2];
  return (
    y -
    neck.height * neck.pivot[1] +
    neck.slope * z -
    0.053 * x +
    0.0028 * Math.sin(91 * x - 68 * z) +
    0.0017 * Math.cos(142 * z + 57 * x)
  );
}

/** Darkens vertex colours to blood red in a ragged band around the neck cut. */
export function stainNeckCutColors(geometry: BufferGeometry, neck: NeckCutPlane): void {
  const { position, color } = geometry.attributes as Record<string, BufferAttribute>;
  const tint = color ?? new BufferAttribute(new Float32Array(3 * position.count).fill(1), 3);
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const z = position.getZ(i);
    if (Math.abs(x) > 0.127 || Math.abs(position.getY(i) - neck.pivot[1]) > 0.128) continue;
    const height = neckCutPlaneHeight(position, i, neck);
    const raggedness = 0.5 + 0.3 * Math.sin(x * 107 + z * 213) + 0.2 * Math.sin(x * 301 - z * 82);
    const bandWidth = height < 0 ? 0.034 + 0.068 * raggedness * raggedness : 0.017 + 0.018 * raggedness;
    const falloff = Math.max(0, 1 - Math.abs(height) / bandWidth);
    const stain = falloff * falloff * (3 - 2 * falloff);
    tint.setXYZ(
      i,
      tint.getX(i) * (1 - 0.66 * stain),
      tint.getY(i) * (1 - 0.975 * stain),
      tint.getZ(i) * (1 - 0.963 * stain),
    );
  }
  geometry.setAttribute('color', tint);
}

/**
 * Splits a skinned geometry along the cut: triangles crossing it are divided, each cut point is duplicated
 * (one copy per side) and every vertex ends up weighted to bones of its own side only.
 */
export function splitSkinAlongSever(geometry: BufferGeometry, cut: SeverRegion): SeveredSkinPart {
  const { distal, owner } = cut;
  const { skinIndex, skinWeight, position } = geometry.attributes as Record<string, BufferAttribute>;
  const boneIndices: any = skinIndex.array;
  const boneWeights: any = skinWeight.array;
  const neckPlane = (geometry.name === 'skin' || geometry.name === 'face') && cut.neck;
  const vertexCount = position.count;
  const distalWeight = new Float32Array(vertexCount);
  const sideOf = new Uint8Array(vertexCount);
  let blended = false;
  let distalCount = 0;
  for (let i = 0, slot = 0; i < vertexCount; i++, slot += 4) {
    let weight = 0;
    for (let k = slot; k < slot + 4; k++) {
      if (distal[boneIndices[k]]) weight += boneWeights[k];
    }
    distalWeight[i] = neckPlane ? 0.5 + neckCutPlaneHeight(position, i, neckPlane) : weight;
    distalCount += sideOf[i] = distalWeight[i] >= 0.5 ? 1 : 0;
    if (Math.abs(sideOf[i] - weight) > 1e-4) blended = true;
  }
  if (!blended) {
    if (!distalCount || distalCount === vertexCount) return { geometry: geometry, edges: [] };
    const crossesCut = (indices: ArrayLike<number>): boolean => {
      for (let i = 0; i < indices.length; i += 3) {
        if (sideOf[indices[i]] !== sideOf[indices[i + 1]] || sideOf[indices[i]] !== sideOf[indices[i + 2]]) {
          return true;
        }
      }
      return false;
    };
    if (!crossesCut(geometry.index!.array) && !(geometry.userData.farIndex && crossesCut(geometry.userData.farIndex))) {
      return { geometry: geometry, edges: [] };
    }
  }
  const edges: CutEdge[] = [];
  const farEdges: CutEdge[] = [];
  const cutVertices: CutVertex[] = [];
  const cutVertexByEdge = new Map<number, number>();
  // Returns the index of the first of the two new vertices created where edge a-b crosses the cut.
  function cutEdge(a: number, b: number): number {
    const key = severEdgeKey(a, b);
    if (cutVertexByEdge.has(key)) return cutVertexByEdge.get(key)!;
    const t = (0.5 - distalWeight[a]) / (distalWeight[b] - distalWeight[a]);
    const newIndex = vertexCount + cutVertices.length * 2;
    cutVertexByEdge.set(key, newIndex);
    cutVertices.push({
      a: a,
      b: b,
      t: t,
      point: newSeverVector().fromBufferAttribute(position, a).lerp(newSeverVector().fromBufferAttribute(position, b), t),
    });
    return newIndex;
  }
  function splitTriangles(indices: ArrayLike<number>, edgesOut: CutEdge[]): Uint16Array {
    const result: number[] = [];
    for (let i = 0; i < indices.length; i += 3) {
      let a = indices[i];
      let b = indices[i + 1];
      let c = indices[i + 2];
      if (sideOf[a] === sideOf[b] && sideOf[b] === sideOf[c]) {
        result.push(a, b, c);
        continue;
      }
      // Rotate so that `a` is the vertex alone on its side.
      if (sideOf[a] === sideOf[b]) {
        const lone = c;
        c = b;
        b = a;
        a = lone;
      } else if (sideOf[a] === sideOf[c]) {
        const first = a;
        a = b;
        b = c;
        c = first;
      }
      const loneSide = sideOf[a];
      const cutAB = cutEdge(a, b);
      const cutAC = cutEdge(a, c);
      result.push(
        a,
        cutAB + loneSide,
        cutAC + loneSide,
        b,
        c,
        cutAC + 1 - loneSide,
        cutAC + 1 - loneSide,
        cutAB + 1 - loneSide,
        b,
      );
      edgesOut.push([
        cutVertices[(cutAB - vertexCount) / 2].point,
        cutVertices[(cutAC - vertexCount) / 2].point,
      ]);
    }
    return new Uint16Array(result);
  }
  const severed = new BufferGeometry();
  severed.name = geometry.name;
  severed.userData.separated = true;
  severed.setIndex(new BufferAttribute(splitTriangles(geometry.index!.array, edges), 1));
  if (geometry.userData.farIndex) severed.userData.farIndex = splitTriangles(geometry.userData.farIndex, farEdges);
  if (vertexCount + cutVertices.length * 2 >= 65536) throw Error(t('Severed skin exceeds index range'));
  for (const [name, attribute] of Object.entries(geometry.attributes) as [string, any][]) {
    const source = attribute.array;
    const itemSize = attribute.itemSize;
    const extended = new source.constructor(source.length + 2 * itemSize * cutVertices.length);
    extended.set(source);
    for (let i = 0; i < cutVertices.length; i++) {
      const { a: from, b: to, t: t } = cutVertices[i];
      const base = (vertexCount + i * 2) * itemSize;
      for (let copy = 0; copy < 2; copy++) {
        const offset = base + copy * itemSize;
        if (name === 'skinIndex') extended[offset] = owner[copy];
        else if (name === 'skinWeight') extended[offset] = 1;
        else {
          for (let component = 0; component < itemSize; component++) {
            extended[offset + component] = lerpSeverAttribute(
              source[itemSize * from + component],
              source[itemSize * to + component],
              t,
            );
          }
        }
      }
    }
    severed.setAttribute(name, new BufferAttribute(extended, itemSize, attribute.normalized));
  }
  const newIndices: any = severed.attributes.skinIndex.array;
  const newWeights: any = severed.attributes.skinWeight.array;
  for (let i = 0; i < vertexCount; i++) {
    if (!neckPlane && (distalWeight[i] < 1e-4 || distalWeight[i] > 0.9999)) continue;
    let kept = 0;
    let total = 0;
    for (let k = 4 * i; k < 4 * i + 4; k++) {
      if (+!!distal[boneIndices[k]] !== sideOf[i] || boneWeights[k] <= 0) continue;
      const slot = 4 * i + kept++;
      newIndices[slot] = boneIndices[k];
      total += newWeights[slot] = boneWeights[k];
    }
    if (!kept) {
      newIndices[4 * i] = owner[sideOf[i]];
      newWeights[4 * i] = 1;
      kept = 1;
    } else if (Math.abs(1 - total) > 1e-6) {
      for (let k = 4 * i; k < 4 * i + kept; k++) newWeights[k] /= total;
    }
    for (let k = i * 4 + kept; k < i * 4 + 4; k++) newIndices[k] = newWeights[k] = 0;
  }
  if (neckPlane) stainNeckCutColors(severed, neckPlane);
  return { geometry: severed, edges: edges, farEdges: farEdges };
}

/** Cached `splitSkinAlongSever` per source geometry and cut. */
export function getSeveredSkinPart(geometry: BufferGeometry, cut: SeverRegion): SeveredSkinPart {
  if (!severedSkinCache.has(geometry)) severedSkinCache.set(geometry, new Map());
  const cache = severedSkinCache.get(geometry)!;
  const key = cut.neck ? cut.neck.pivot : cut.region;
  if (!cache.has(key)) cache.set(key, splitSkinAlongSever(geometry, cut));
  return cache.get(key)!;
}

/**
 * Builds the gore cross-section that closes both sides of a cut: a layered rim (skin, flesh, bone) on the
 * near index and a flat fan on the far (low detail) index. Returns null when nothing was actually cut.
 */
export function buildSeverSectionGeometry(enemyType: string, cut: SeverRegion, parts: SeveredSkinPart[]): BufferGeometry | null {
  const cutParts = parts.filter((part) => part.edges.length);
  if (!cutParts.length) return null;
  const firstGeometry = cutParts[0].geometry;
  if (!severSectionCache.has(firstGeometry)) severSectionCache.set(firstGeometry, new Map());
  const cache = severSectionCache.get(firstGeometry)!;
  const cacheKey = enemyType + cut.region + cutParts.map((part) => part.geometry.id).join('.');
  if (cache.has(cacheKey)) return cache.get(cacheKey)!;
  const edges = cutParts.flatMap((part) => part.edges);
  const farEdges = cutParts.flatMap((part) => (part.farEdges!.length ? part.farEdges! : part.edges));
  const centroid = newSeverVector();
  let totalLength = 0;
  for (const [start, end] of edges) {
    const length = start.distanceTo(end);
    centroid.addScaledVector(start, length).addScaledVector(end, length);
    totalLength += length;
  }
  centroid.divideScalar(2 * totalLength);
  const axis = newSeverVector()
    .fromArray(ENEMY_JOINT_REST_POSITIONS[enemyType][cut.pivot])
    .sub(newSeverVector().fromArray(ENEMY_JOINT_REST_POSITIONS[enemyType][cut.socket]))
    .normalize();
  if (cut.neck) axis.set(-0.053, 1, cut.neck.slope).normalize();
  const tangent = newSeverVector()
    .crossVectors(axis, Math.abs(axis.x) < 0.65 ? newSeverVector().set(1, 0, 0) : newSeverVector().set(0, 0, 1))
    .normalize();
  const bitangent = newSeverVector().crossVectors(axis, tangent);
  const positions: number[] = [];
  const skinIndices: number[] = [];
  const skinWeights: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const farIndices: number[] = [];
  // `tile` selects a cell of the 4x4 gore atlas.
  const addVertex = (point: Vector3, tile: number, bone: number, shade: number): number => {
    const index = positions.length / 3;
    const fromCentroid = newSeverVector().subVectors(point, centroid);
    positions.push(point.x, point.y, point.z);
    skinIndices.push(bone, 0, 0, 0);
    skinWeights.push(1, 0, 0, 0);
    colors.push(0.71 * shade, 0.62 * shade, 0.56 * shade);
    uvs.push(
      ((tile & 3) + 0.5 + Math.max(-0.48, Math.min(0.48, fromCentroid.dot(tangent) * 3.1))) * 0.25,
      ((tile >> 2) + 0.5 + Math.max(-0.48, Math.min(0.48, fromCentroid.dot(bitangent) * 3.1))) * 0.25,
    );
    return index;
  };
  const core = centroid.clone().addScaledVector(tangent, cut.head ? 0.01 : 0.004);
  const capRanges: [number, number, number][] = [];
  for (let capSide = 0; capSide < 2; capSide++) {
    const bone = cut.owner[capSide];
    const facing = capSide ? -1 : 1;
    const builtByPoint = new Map<Vector3, any>();
    // Ten concentric vertices from the skin edge inwards for one point of the cut outline.
    const rimColumn = function (edgePoint: Vector3): number[] {
      if (builtByPoint.has(edgePoint)) return builtByPoint.get(edgePoint);
      const spoke = edgePoint.clone().sub(core);
      const angle = Math.atan2(spoke.dot(bitangent), spoke.dot(tangent));
      const wobble =
        0.61 * Math.sin(5 * angle + capSide) + 0.25 * Math.cos(9 * angle + 1.3) + 0.14 * Math.sin(17 * angle);
      const mottle = 0.5 + 0.5 * Math.sin(19 * angle - 0.47);
      const column: number[] = [];
      function addRing(tile: number, radial: number, depth: number, shade: number): void {
        const point = spoke
          .clone()
          .multiplyScalar(radial)
          .add(core)
          .addScaledVector(axis, depth * facing);
        column.push(addVertex(point, tile, bone, shade * (0.89 + 0.11 * mottle)));
      }
      addRing(12, 1, 0, 0.62);
      addRing(12, 0.949, 0.004 + 0.003 * wobble, 0.87);
      addRing(12, 0.853 + 0.032 * wobble, 0.007 + 0.005 * wobble, 0.79);
      addRing(13, 0.853 + 0.032 * wobble, 0.007 + 0.005 * wobble, 0.75);
      addRing(13, 0.707 + 0.051 * wobble, 0.001 + 0.004 * wobble, 0.67);
      addRing(13, 0.443 + 0.049 * wobble, -0.008 + 0.003 * wobble, 0.37);
      addRing(12, 0.443 + 0.049 * wobble, -0.008 + 0.003 * wobble, 0.32);
      addRing(12, 0.217 + 0.032 * wobble, -0.012 + 0.003 * wobble, 0.22);
      addRing(14, 0.217 + 0.032 * wobble, -0.012 + 0.003 * wobble, 0.24);
      addRing(14, 0.144 + 0.025 * wobble, 0.005 + 0.004 * wobble, 0.79);
      builtByPoint.set(edgePoint, column);
      return column;
    };
    const farVertex = function (edgePoint: Vector3): number {
      if (!builtByPoint.has(edgePoint)) builtByPoint.set(edgePoint, addVertex(edgePoint, 12, bone, 0.65));
      return builtByPoint.get(edgePoint);
    };
    const hub = addVertex(core.clone().addScaledVector(axis, facing * 0.002), 14, bone, 0.52);
    const toStart = newSeverVector();
    const toEnd = newSeverVector();
    for (const [start, end] of edges) {
      if (start.distanceToSquared(end) < 1e-12) continue;
      const forward = toStart.subVectors(start, core).cross(toEnd.subVectors(end, core)).dot(axis) * facing > 0;
      const columnA = rimColumn(forward ? start : end);
      const columnB = rimColumn(forward ? end : start);
      for (const ring of [0, 1, 3, 4, 6, 8]) {
        indices.push(columnA[ring], columnB[ring], columnA[ring + 1], columnA[ring + 1], columnB[ring], columnB[ring + 1]);
      }
      indices.push(columnA[9], columnB[9], hub);
    }
    const farCenter = addVertex(centroid, 12, bone, 0.48);
    builtByPoint.clear();
    for (const [start, end] of farEdges) {
      const forward =
        toStart.subVectors(start, centroid).cross(toEnd.subVectors(end, centroid)).dot(axis) * facing > 0;
      farIndices.push(farVertex(forward ? start : end), farVertex(forward ? end : start), farCenter);
    }
    capRanges.push([farCenter, positions.length / 3, facing]);
  }
  const section = new BufferGeometry();
  section.userData.farIndex = new Uint16Array(farIndices);
  section.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  section.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
  section.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  section.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(skinIndices), 4));
  section.setAttribute('skinWeight', new BufferAttribute(new Float32Array(skinWeights), 4));
  section.setIndex(indices);
  section.computeVertexNormals();
  for (const [first, end, facing] of capRanges) {
    for (let i = first; i < end; i++) {
      section.attributes.normal.setXYZ(i, facing * axis.x, facing * axis.y, facing * axis.z);
    }
  }
  section.name = 'section';
  cache.set(cacheKey, section);
  return section;
}

/** Makes the rigid body for an enemy's severed head, or null when the mesh has no separable head. */
export function createSeveredHeadBody(geometry: BufferGeometry, enemyType: string, looseBone: number, variant: number = 1): any {
  if (!severedHeadHullCache.has(geometry)) severedHeadHullCache.set(geometry, extractSeveredHeadHull(geometry, enemyType, looseBone));
  const head = severedHeadHullCache.get(geometry);
  return head ? new EnemyHeadgear(enemyType, enemyType === 'shambler' ? scaleShamblerHeadHull(head, variant) : head) : null;
}
