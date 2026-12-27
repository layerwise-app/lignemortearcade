import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Vector2,
  Vector3,
} from 'three';
import type { Object3D } from 'three';
import { SKELETON_JOINT_NAMES } from './skeleton-rest-train-wake-kick';

/** The skin attributes a wound sample is taken from. */
interface WoundSkinSource {
  position: any;
  skinIndex: any;
  skinWeight: any;
}

/** One grid cell of a wound patch: a point on a skinned triangle, as barycentric weights. */
interface WoundSample {
  source: WoundSkinSource;
  t: number;
  i: number;
  j: number;
  k: number;
  w0: number;
  w1: number;
  w2: number;
  depth: number;
  sign: number;
}

/** A spatial bucket of triangles with its bounding sphere and the bone matrices that move it. */
interface WoundTriangleBatch {
  x: number;
  y: number;
  z: number;
  r: number;
  joints: number[];
  faces: Uint16Array | Uint32Array;
  vertices: Uint16Array;
}

/** Wound patches are a 13 x 13 grid of points projected onto the body. */
export const WOUND_GRID_SIZE = 13;
export const WOUND_GRID_LAST = WOUND_GRID_SIZE - 1;
export const WOUND_GRID_CELLS = WOUND_GRID_SIZE * WOUND_GRID_SIZE;
/** Number of wound patches one mesh keeps before reusing the oldest. */
export const WOUND_PATCH_LIMIT = 6;
export const WOUND_VERTEX_COUNT = WOUND_GRID_CELLS * WOUND_PATCH_LIMIT;
export const { max: woundMax, min: woundMin, floor: woundFloor, ceil: woundCeil, abs: woundAbs } = Math;
/** Body part ("head", "armL", "legR", "torso"...) of each skeleton bone, in bone order. */
export const BODY_PART_BY_BONE: string[] = SKELETON_JOINT_NAMES.map((bone: string) =>
  bone === 'head' || bone === 'jaw' || bone === 'neck'
    ? 'head'
    : bone.startsWith('arm') || bone.startsWith('elbow') || bone.startsWith('wrist') || bone.startsWith('d')
      ? 'arm' + bone.slice(-1)
      : bone.startsWith('thigh') || bone.startsWith('knee') || bone.startsWith('foot')
        ? 'leg' + bone.slice(-1)
        : 'torso',
);

/** Body part of the triangle corner that dominates a wound sample. */
export function bodyPartOfWoundSample({ source, i, j, k, w0, w1, w2 }: WoundSample): string {
  const corner = w0 > w1 ? (w0 > w2 ? i : k) : w1 > w2 ? j : k;
  return BODY_PART_BY_BONE[source.skinIndex.array[corner * 4]];
}

export const boneRotationMatrixScratch = new Matrix4();
/** Current 3 x 4 skinning matrix (bind to posed) of every skeleton bone, row-major. */
export const boneSkinMatrixTable = new Float32Array(12 * SKELETON_JOINT_NAMES.length);
export const woundPointScratch = new Vector3();
export const woundPointScratchB = new Vector3();
export const woundPointScratchC = new Vector3();
export const woundDepthAxis = new Vector3();
export const woundRightAxis = new Vector3();
export const woundUpAxis = new Vector3();
export const woundOrigin = new Vector3();
export let projectedVertexScratch = new Float32Array(0);

/** Fills the bone matrix table from a pose. */
export function fillBoneSkinMatrixTable(pose: any): void {
  for (let bone = 0; bone < SKELETON_JOINT_NAMES.length; bone++) {
    const name = SKELETON_JOINT_NAMES[bone];
    const rotation = boneRotationMatrixScratch.makeRotationFromQuaternion(pose.q[name]).elements;
    const position = pose.p[name];
    const bind = pose.bind[name];
    const offset = 12 * bone;
    boneSkinMatrixTable[offset] = rotation[0];
    boneSkinMatrixTable[offset + 1] = rotation[4];
    boneSkinMatrixTable[offset + 2] = rotation[8];
    boneSkinMatrixTable[offset + 3] = position.x - rotation[0] * bind.x - rotation[4] * bind.y - rotation[8] * bind.z;
    boneSkinMatrixTable[offset + 4] = rotation[1];
    boneSkinMatrixTable[offset + 5] = rotation[5];
    boneSkinMatrixTable[offset + 6] = rotation[9];
    boneSkinMatrixTable[offset + 7] = position.y - rotation[1] * bind.x - rotation[5] * bind.y - rotation[9] * bind.z;
    boneSkinMatrixTable[offset + 8] = rotation[2];
    boneSkinMatrixTable[offset + 9] = rotation[6];
    boneSkinMatrixTable[offset + 10] = rotation[10];
    boneSkinMatrixTable[offset + 11] = position.z - rotation[2] * bind.x - rotation[6] * bind.y - rotation[10] * bind.z;
  }
}

/** Skins one vertex on the CPU with the bone matrix table. */
export function skinVertexOnCpu(target: Vector3, source: WoundSkinSource, vertex: number): void {
  const positions = source.position.array;
  const skinIndices = source.skinIndex.array;
  const skinWeights = source.skinWeight.array;
  const x = positions[vertex * 3];
  const y = positions[vertex * 3 + 1];
  const z = positions[vertex * 3 + 2];
  let skinnedX = 0;
  let skinnedY = 0;
  let skinnedZ = 0;
  for (let slot = vertex * 4, end = slot + 4; slot < end && skinWeights[slot] > 0; slot++) {
    const matrix = skinIndices[slot] * 12;
    const weight = skinWeights[slot];
    skinnedX +=
      weight * (x * boneSkinMatrixTable[matrix] + y * boneSkinMatrixTable[matrix + 1] + z * boneSkinMatrixTable[matrix + 2] + boneSkinMatrixTable[matrix + 3]);
    skinnedY +=
      weight * (x * boneSkinMatrixTable[matrix + 4] + y * boneSkinMatrixTable[matrix + 5] + z * boneSkinMatrixTable[matrix + 6] + boneSkinMatrixTable[matrix + 7]);
    skinnedZ +=
      weight * (x * boneSkinMatrixTable[matrix + 8] + y * boneSkinMatrixTable[matrix + 9] + z * boneSkinMatrixTable[matrix + 10] + boneSkinMatrixTable[matrix + 11]);
  }
  target.set(skinnedX, skinnedY, skinnedZ);
}

export const woundTriangleBatchesByGeometry = new WeakMap<BufferGeometry, { batches: WoundTriangleBatch[]; source: WoundSkinSource }>();
/** Depth range, along the shot, in which a surface can take a wound. */
export const WOUND_DEPTH_MIN = -0.21;
export const WOUND_DEPTH_MAX = 0.185;

/** Buckets a body geometry's triangles into 10 cm cells so that wound projection only visits nearby ones. */
export function buildWoundTriangleBatches(geometry: BufferGeometry): void {
  if (woundTriangleBatchesByGeometry.has(geometry) || geometry.name === 'anatomy' || geometry.name === 'section') return;
  const { position, skinIndex, skinWeight } = geometry.attributes as any;
  const boneIndex = geometry.userData.separated && geometry.name === 'face' ? skinIndex.clone() : skinIndex;
  if (boneIndex !== skinIndex) {
    const headBone = SKELETON_JOINT_NAMES.indexOf('head');
    for (let slot = 0; slot < boneIndex.array.length; slot++) {
      if (boneIndex.array[slot] >= SKELETON_JOINT_NAMES.length) {
        boneIndex.array[slot] = headBone;
      }
    }
  }
  const indices = (geometry.index as BufferAttribute).array;
  const cells = new Map<number, number[]>();
  for (let corner = 0; corner < indices.length; corner += 3) {
    if (boneIndex.getX(indices[corner]) >= SKELETON_JOINT_NAMES.length) continue;
    woundPointScratch
      .fromBufferAttribute(position, indices[corner])
      .add(woundPointScratchB.fromBufferAttribute(position, indices[corner + 1]))
      .add(woundPointScratchB.fromBufferAttribute(position, indices[corner + 2]))
      .multiplyScalar(10 / 3);
    const cellKey = woundFloor(woundPointScratch.x) + 128 * (woundFloor(woundPointScratch.y) + 128 * woundFloor(woundPointScratch.z));
    if (!cells.has(cellKey)) {
      cells.set(cellKey, []);
    }
    (cells.get(cellKey) as number[]).push(corner / 3);
  }
  const batches: WoundTriangleBatch[] = [];
  const joints = new Set<number>();
  const vertices = new Set<number>();
  const bounds = new Box3();
  const FaceArray = indices.length / 3 <= 65536 ? Uint16Array : Uint32Array;
  for (const faces of cells.values()) {
    bounds.makeEmpty();
    joints.clear();
    vertices.clear();
    for (const face of faces)
      for (let corner = face * 3; corner < face * 3 + 3; corner++) {
        const vertex = indices[corner];
        if (!vertices.has(vertex)) {
          vertices.add(vertex);
          bounds.expandByPoint(woundPointScratch.fromBufferAttribute(position, vertex));
          for (let slot = vertex * 4; slot < vertex * 4 + 4 && skinWeight.array[slot] > 0; slot++)
            joints.add(boneIndex.array[slot] * 12);
        }
      }
    const { x, y, z } = bounds.getCenter(woundPointScratch);
    const radius = 0.5 * bounds.getSize(woundPointScratchB).length() + 1e-4;
    batches.push({ x, y, z, r: radius, joints: [...joints], faces: new FaceArray(faces), vertices: Uint16Array.from(vertices) });
  }
  woundTriangleBatchesByGeometry.set(geometry, { batches, source: { position, skinIndex: boneIndex, skinWeight } });
}

/** True when a triangle batch, moved by any of its bones, can reach the wound projection box. */
export function batchReachesWoundBox({ x, y, z, r: radius, joints }: WoundTriangleBatch, halfSize: number): boolean {
  const reach = halfSize + radius;
  let outside = 63;
  for (const matrix of joints) {
    woundPointScratch
      .set(
        x * boneSkinMatrixTable[matrix] + y * boneSkinMatrixTable[matrix + 1] + z * boneSkinMatrixTable[matrix + 2] + boneSkinMatrixTable[matrix + 3],
        x * boneSkinMatrixTable[matrix + 4] + y * boneSkinMatrixTable[matrix + 5] + z * boneSkinMatrixTable[matrix + 6] + boneSkinMatrixTable[matrix + 7],
        x * boneSkinMatrixTable[matrix + 8] + y * boneSkinMatrixTable[matrix + 9] + z * boneSkinMatrixTable[matrix + 10] + boneSkinMatrixTable[matrix + 11],
      )
      .sub(woundOrigin);
    const right = woundRightAxis.dot(woundPointScratch);
    const up = woundUpAxis.dot(woundPointScratch);
    const depth = woundDepthAxis.dot(woundPointScratch);
    outside &=
      ((right > reach) as any) |
      (((right < -reach) as any) << 1) |
      (((up > reach) as any) << 2) |
      (((up < -reach) as any) << 3) |
      (((depth > WOUND_DEPTH_MAX + radius) as any) << 4) |
      (((depth < WOUND_DEPTH_MIN - radius) as any) << 5);
    if (!outside) return true;
  }
  return false;
}

/** Projects one skinned geometry into the wound grid, keeping the nearest surface per cell. */
export function projectGeometryIntoWoundGrid(geometry: BufferGeometry, grid: (WoundSample | null)[], halfSize: number): void {
  if (!woundTriangleBatchesByGeometry.has(geometry)) {
    buildWoundTriangleBatches(geometry);
  }
  const { batches, source } = woundTriangleBatchesByGeometry.get(geometry) as { batches: WoundTriangleBatch[]; source: WoundSkinSource };
  const vertexCount = source.position.count;
  if (projectedVertexScratch.length < vertexCount * 3) {
    projectedVertexScratch = new Float32Array(vertexCount * 3);
  }
  const gridScale = WOUND_GRID_LAST / (halfSize * 2);
  const gridCenter = WOUND_GRID_LAST * 0.5;
  const projected = projectedVertexScratch;
  const indices = (geometry.index as BufferAttribute).array;
  for (const batch of batches) {
    if (!batchReachesWoundBox(batch, halfSize)) continue;
    const batchVertices = batch.vertices;
    for (let n = 0; n < batchVertices.length; n++) {
      const vertex = batchVertices[n];
      skinVertexOnCpu(woundPointScratch, source, vertex);
      woundPointScratch.sub(woundOrigin);
      projected[3 * vertex] = gridCenter + woundRightAxis.dot(woundPointScratch) * gridScale;
      projected[3 * vertex + 1] = gridCenter + woundUpAxis.dot(woundPointScratch) * gridScale;
      projected[3 * vertex + 2] = woundDepthAxis.dot(woundPointScratch);
    }
    rasterizeBatchIntoWoundGrid(batch, source, indices, projected, grid);
  }
}

/** Rasterises a batch's projected triangles into the wound grid. */
export function rasterizeBatchIntoWoundGrid(
  { faces }: WoundTriangleBatch,
  source: WoundSkinSource,
  indices: ArrayLike<number>,
  projected: Float32Array,
  grid: (WoundSample | null)[],
): void {
  for (let n = 0; n < faces.length; n++) {
    const face = 3 * faces[n];
    const a = indices[face] * 3;
    const b = indices[face + 1] * 3;
    const c = indices[face + 2] * 3;
    const ax = projected[a];
    const bx = projected[b];
    const cx = projected[c];
    if (woundMax(ax, bx, cx) < 0 || woundMin(ax, bx, cx) > WOUND_GRID_LAST) continue;
    const ay = projected[a + 1];
    const by = projected[b + 1];
    const cy = projected[c + 1];
    if (woundMax(ay, by, cy) < 0 || woundMin(ay, by, cy) > WOUND_GRID_LAST) continue;
    const minColumn = woundMax(0, woundCeil(woundMin(ax, bx, cx)));
    const maxColumn = woundMin(WOUND_GRID_LAST, woundFloor(woundMax(ax, bx, cx)));
    const minRow = woundMax(0, woundCeil(woundMin(ay, by, cy)));
    const maxRow = woundMin(WOUND_GRID_LAST, woundFloor(woundMax(ay, by, cy)));
    const abx = bx - ax;
    const aby = by - ay;
    const acx = cx - ax;
    const acy = cy - ay;
    const area = abx * acy - aby * acx;
    if (!(woundAbs(area) < 1e-5))
      for (let row = minRow; row <= maxRow; row++)
        for (let column = minColumn; column <= maxColumn; column++) {
          const w1 = ((column - ax) * acy - (row - ay) * acx) / area;
          const w2 = (abx * (row - ay) - aby * (column - ax)) / area;
          const w0 = 1 - w1 - w2;
          if (woundMin(w0, w1, w2) < -1e-5) continue;
          const depth = w0 * projected[a + 2] + w1 * projected[b + 2] + w2 * projected[c + 2];
          const current = grid[row * WOUND_GRID_SIZE + column];
          if (
            depth < WOUND_DEPTH_MIN ||
            depth > WOUND_DEPTH_MAX ||
            (current && current.depth > depth) ||
            (current && current.depth === depth && (current.source !== source || current.t <= face))
          )
            continue;
          grid[row * WOUND_GRID_SIZE + column] = {
            source,
            t: face,
            i: a / 3,
            j: b / 3,
            k: c / 3,
            w0,
            w1,
            w2,
            depth,
            sign: Math.sign(area),
          };
        }
  }
}

/**
 * Projects a hit onto an infected's skin: returns the 13 x 13 grid of surface samples around the impact,
 * limited to the body part that was struck, or null when too little surface was found.
 */
export function projectHitOntoSkin(root: Object3D, hit: any, roll: number): any {
  const yaw = root.rotation.y;
  const cosYaw = Math.cos(yaw);
  const sinYaw = Math.sin(yaw);
  const toLocal = (vector: Vector3): Vector3 =>
    vector.set(cosYaw * vector.x - sinYaw * vector.z, vector.y, sinYaw * vector.x + cosYaw * vector.z);
  toLocal(woundOrigin.copy(hit.pos).sub(root.position));
  toLocal(woundDepthAxis.copy(hit.dir).negate()).normalize();
  woundUpAxis.set(0, 1, 0);
  if (woundAbs(woundDepthAxis.y) > 0.96) {
    woundUpAxis.set(0, 0, 1);
  }
  woundRightAxis.crossVectors(woundUpAxis, woundDepthAxis).normalize().applyAxisAngle(woundDepthAxis, roll);
  woundUpAxis.crossVectors(woundDepthAxis, woundRightAxis);
  const isShotgun = hit.weapon === 'shotgun';
  const halfSize =
    (hit.weapon === 'fire' ? 0.194 : hit.weapon === 'arc' ? 0.122 : isShotgun ? 0.144 : 0.104) *
    (hit.head ? 0.76 : 1) *
    (hit.kill ? 1.14 : 1);
  const grid: any[] = Array(WOUND_GRID_CELLS).fill(null);
  for (const child of root.children as any[]) {
    if (!child.isSkinnedMesh || child.geometry.name === 'anatomy' || child.geometry.name === 'section') continue;
    projectGeometryIntoWoundGrid(child.geometry, grid, halfSize);
  }
  let central: any = null;
  let centralDistance = Infinity;
  for (let cell = 0; cell < WOUND_GRID_CELLS; cell++) {
    if (!grid[cell]) continue;
    const distance = ((cell % WOUND_GRID_SIZE) - WOUND_GRID_LAST * 0.5) ** 2 + (woundFloor(cell / WOUND_GRID_SIZE) - WOUND_GRID_LAST * 0.5) ** 2;
    if (distance < centralDistance) {
      central = grid[cell];
      centralDistance = distance;
    }
  }
  if (!central) return null;
  const kept: number[] = [];
  const part = bodyPartOfWoundSample(central);
  for (let cell = 0; cell < WOUND_GRID_CELLS; cell++) {
    const sample = grid[cell];
    if (sample && bodyPartOfWoundSample(sample) === part && woundAbs(sample.depth - central.depth) < halfSize + 0.017) {
      kept.push(cell);
    } else {
      grid[cell] = null;
    }
  }
  if (kept.length < 6) return null;
  for (let cell = 0; cell < WOUND_GRID_CELLS; cell++) {
    if (grid[cell]) continue;
    let nearest = Infinity;
    for (const keptCell of kept) {
      const distance =
        ((keptCell % WOUND_GRID_SIZE) - (cell % WOUND_GRID_SIZE)) ** 2 + (woundFloor(keptCell / WOUND_GRID_SIZE) - woundFloor(cell / WOUND_GRID_SIZE)) ** 2;
      if (distance < nearest) {
        grid[cell] = grid[keptCell];
        nearest = distance;
      }
    }
  }
  return grid;
}

/** Empty geometry for six wound patches, with the atlas cell of the wound (or scorch) texture as UVs. */
export function createWoundPatchGeometry(isScorch: boolean): BufferGeometry {
  const geometry = new BufferGeometry();
  const uvs = new Float32Array(WOUND_VERTEX_COUNT * 2);
  const indices: number[] = [];
  for (let vertex = 0; vertex < WOUND_VERTEX_COUNT; vertex++) {
    const column = vertex % WOUND_GRID_SIZE;
    const row = woundFloor((vertex % WOUND_GRID_CELLS) / WOUND_GRID_SIZE);
    uvs[vertex * 2] = isScorch ? (774 + (244 * column) / WOUND_GRID_LAST) / 1024 : (1542 + (244 * column) / WOUND_GRID_LAST) / 2048;
    uvs[vertex * 2 + 1] = isScorch
      ? (262 + 244 * (1 - row / WOUND_GRID_LAST)) / 1024
      : (1542 + 244 * (1 - row / WOUND_GRID_LAST)) / 2048;
    if (column < WOUND_GRID_LAST && row < WOUND_GRID_LAST) {
      indices.push(vertex, vertex + 1, vertex + WOUND_GRID_SIZE, vertex + WOUND_GRID_SIZE, vertex + 1, vertex + WOUND_GRID_SIZE + 1);
    }
  }
  geometry.name = 'wounds';
  geometry.userData.dynamic = true;
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(WOUND_VERTEX_COUNT * 3), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(WOUND_VERTEX_COUNT * 3), 3));
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

/** Wound (or scorch) decals of one infected: patches of skin-following geometry laid over each hit. */
export class InfectedWoundPatches {
  declare root: Object3D;
  declare patches: any[];
  declare next: number;
  declare mesh: Mesh<BufferGeometry, MeshStandardMaterial>;
  declare tick: number | undefined;

  constructor(root: Object3D, textures: any, isScorch: boolean = false) {
    this.root = root;
    this.patches = [];
    this.next = 0;
    const material = new MeshStandardMaterial({
      ...textures,
      side: DoubleSide,
      alphaTest: 0.34,
      roughness: 1,
      metalness: 1,
      normalScale: new Vector2(0.76, 0.76),
    });
    this.mesh = new Mesh(createWoundPatchGeometry(isScorch), material);
    this.mesh.name = root.name + (isScorch ? '/scorch' : '/wounds');
    this.mesh.userData.noShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    root.add(this.mesh);
  }

  strike(pose: any, hit: any): void {
    if (hit.weapon === 'melee') return;
    fillBoneSkinMatrixTable(pose);
    const roll = Math.sin((hit.time || 0) * 17.18 + this.next * 1.81) * 0.89;
    const patch = projectHitOntoSkin(this.root, hit, roll);
    if (!patch) return;
    patch.zone = hit.zone;
    patch.part = bodyPartOfWoundSample(patch[(WOUND_GRID_CELLS - 1) / 2]);
    this.patches[this.next] = patch;
    this.next = (this.next + 1) % WOUND_PATCH_LIMIT;
    this.mesh.visible = true;
    this.tick = undefined;
    const geometry = this.mesh.geometry;
    geometry.userData.dynamicCount = this.patches.length * WOUND_GRID_CELLS;
    geometry.setDrawRange(0, this.patches.length * WOUND_GRID_LAST * WOUND_GRID_LAST * 6);
  }

  /** Drops the patches on a body part that was severed. */
  discard(part: string): void {
    this.patches = this.patches.filter((patch) => patch.part !== part);
    this.next = this.patches.length % WOUND_PATCH_LIMIT;
    this.tick = undefined;
    const count = this.patches.length;
    this.mesh.visible = count > 0;
    this.mesh.geometry.userData.dynamicCount = count * WOUND_GRID_CELLS;
    this.mesh.geometry.setDrawRange(0, count * WOUND_GRID_LAST * WOUND_GRID_LAST * 6);
  }

  /** Re-skins every patch point to the current pose, at most once per simulation tick. */
  follow(pose: any, tick?: number): void {
    if (!this.mesh.visible || (tick !== undefined && tick === this.tick)) return;
    this.tick = tick;
    fillBoneSkinMatrixTable(pose);
    const { position, normal } = this.mesh.geometry.attributes as any;
    for (let patchIndex = 0; patchIndex < this.patches.length; patchIndex++) {
      const patch = this.patches[patchIndex];
      for (let cell = 0; cell < WOUND_GRID_CELLS; cell++) {
        const { source, i, j, k, w0, w1, w2, sign } = patch[cell];
        skinVertexOnCpu(woundPointScratch, source, i);
        skinVertexOnCpu(woundPointScratchB, source, j);
        skinVertexOnCpu(woundPointScratchC, source, k);
        woundOrigin.copy(woundPointScratch).multiplyScalar(w0).addScaledVector(woundPointScratchB, w1).addScaledVector(woundPointScratchC, w2);
        woundDepthAxis.crossVectors(woundPointScratchB.sub(woundPointScratch), woundPointScratchC.sub(woundPointScratch)).normalize().multiplyScalar(sign);
        woundOrigin.addScaledVector(woundDepthAxis, 0.0031);
        const vertex = patchIndex * WOUND_GRID_CELLS + cell;
        position.setXYZ(vertex, woundOrigin.x, woundOrigin.y, woundOrigin.z);
        normal.setXYZ(vertex, woundDepthAxis.x, woundDepthAxis.y, woundDepthAxis.z);
      }
    }
    position.needsUpdate = normal.needsUpdate = true;
  }

  dispose(): void {
    this.root.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
