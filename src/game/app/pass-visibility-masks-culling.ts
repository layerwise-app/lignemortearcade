import { Box3, Matrix4, Vector3 } from 'three';
import sunReduceShader from '../shaders/sun-reduce.wgsl?raw';

/**
 * Splits large solid station cells into parts along their bounding tree, so
 * that each part (under 12288 indices, or one leaf) can be culled on its own.
 * `nodes` holds 8 numbers per tree node: min xyz, max xyz, skip/start, count.
 */
export function splitLargeStationCells(cells: any, nodes: any): void {
  const firstIndexUnder = (node: number): number => {
    for (; !nodes[node * 8 + 7];) node++;
    return nodes[node * 8 + 6];
  };
  for (const cell of cells) {
    const splitNode = function (node: number, start: number, end: number): void {
      const offset = node * 8;
      if (end - start < 12288 || nodes[offset + 7]) {
        const box = new Box3(new Vector3().fromArray(nodes, offset), new Vector3().fromArray(nodes, offset + 3));
        cell.parts.push({
          start: start,
          count: end - start,
          box: box,
          root: node,
          end: nodes[offset + 7] ? node + 1 : nodes[offset + 6],
        });
        return;
      }
      const leftChild = node + 1;
      const rightChild = nodes[leftChild * 8 + 7] ? leftChild + 1 : nodes[leftChild * 8 + 6];
      const middle = firstIndexUnder(rightChild);
      splitNode(leftChild, start, middle);
      splitNode(rightChild, middle, end);
    };
    if (cell.kind > 1 || cell.count < 12288) continue;
    cell.parts = [];
    splitNode(cell.root, cell.start, cell.start + cell.count);
  }
}

/** Collects the index ranges of the cells a frustum sees, merging ranges that nearly touch. */
export function collectVisibleCellRanges(cells: any, frustum: any, eye: Vector3, solidOnly: any, detailRange: number, accepts?: any): any[] {
  const ranges: any[] = [];
  let lastRange: any;
  function addRange(kind: number, start: number, count: number): void {
    if (lastRange && lastRange.kind === kind && start - lastRange.start - lastRange.count <= 576)
      lastRange.count = start + count - lastRange.start;
    else {
      lastRange = { kind: kind, start: start, count: count };
      ranges.push(lastRange);
    }
  }
  for (const cell of cells) {
    if ((solidOnly && cell.kind >= 2) || !frustum.intersectsBox(cell.box) || (accepts && !accepts(cell.box))) continue;
    if (cell.kind === 1 && cell.box.distanceToPoint(eye) > (solidOnly ? 10 : detailRange)) continue;
    if (cell.kind > 1) ranges.push(cell);
    else if (cell.parts) {
      for (const part of cell.parts)
        if (frustum.intersectsBox(part.box) && (!accepts || accepts(part.box))) addRange(cell.kind, part.start, part.count);
    } else addRange(cell.kind, cell.start, cell.count);
  }
  return ranges;
}

/** True when a box is within 38 m of the torch and touches its light cone. */
export function boxTouchesTorchCone(box: Box3, torch: any): boolean {
  if (box.distanceToPoint(torch.position) > 38) return false;
  const view = torch.matrixWorldInverse.elements;
  const min = box.min;
  const max = box.max;
  const centerX = (min.x + max.x) * 0.5;
  const centerY = (min.y + max.y) * 0.5;
  const centerZ = (min.z + max.z) * 0.5;
  const halfX = (max.x - min.x) * 0.5;
  const halfY = (max.y - min.y) * 0.5;
  const halfZ = (max.z - min.z) * 0.5;
  const sideDistance = Math.max(
    0,
    Math.abs(view[0] * centerX + view[4] * centerY + view[8] * centerZ + view[12]) -
      Math.abs(view[0]) * halfX -
      Math.abs(view[4]) * halfY -
      Math.abs(view[8]) * halfZ,
  );
  const upDistance = Math.max(
    0,
    Math.abs(view[1] * centerX + view[5] * centerY + view[9] * centerZ + view[13]) -
      Math.abs(view[1]) * halfX -
      Math.abs(view[5]) * halfY -
      Math.abs(view[9]) * halfZ,
  );
  const coneRadius =
    0.63 *
      (-(view[2] * centerX + view[6] * centerY + view[10] * centerZ + view[14]) +
        Math.abs(view[2]) * halfX +
        Math.abs(view[6]) * halfY +
        Math.abs(view[10]) * halfZ) +
    0.03;
  return sideDistance * sideDistance + upDistance * upDistance <= coneRadius * coneRadius;
}

/** True when a box lies in the 52 m beam ahead (+z) of the train headlamps and near the view frustum. */
export function boxInHeadlampBeam(box: Box3, lamp: Vector3, frustum: any): boolean {
  const min = box.min;
  const max = box.max;
  const reach = Math.min(52, max.z - lamp.z);
  if (reach < 0 || min.z > lamp.z + 52) return false;
  const halfWidth = 1.45 + 0.59 * reach;
  if (
    min.x > lamp.x + halfWidth ||
    max.x < lamp.x - halfWidth ||
    min.y > lamp.y + 0.42 + 0.36 * reach ||
    max.y < lamp.y - 0.42 - 0.48 * reach
  )
    return false;
  for (const plane of frustum.planes) {
    const { x: normalX, y: normalY, z: normalZ } = plane.normal;
    if (
      normalX * (normalX < 0 ? min.x : max.x) + normalY * (normalY < 0 ? min.y : max.y) + normalZ * (normalZ < 0 ? min.z : max.z) + plane.constant <
      Math.min(0, plane.distanceToPoint(lamp)) - 2
    )
      return false;
  }
  return true;
}

export const cullScratchBox = new Box3();
export const cullScratchVector = new Vector3();
export const cullScratchHalfSize = new Vector3();

/** Grows the shared scratch box by an oriented box (center and half size) under a transform. */
export function expandCullBoxByOrientedBox(matrix: Matrix4, center: Vector3, half: Vector3): void {
  const elements = matrix.elements;
  const { x: x, y: y, z: z } = cullScratchVector.copy(center).applyMatrix4(matrix);
  const extentX = Math.abs(elements[0]) * half.x + Math.abs(elements[4]) * half.y + Math.abs(elements[8]) * half.z;
  const extentY = Math.abs(elements[1]) * half.x + Math.abs(elements[5]) * half.y + Math.abs(elements[9]) * half.z;
  const extentZ = Math.abs(elements[2]) * half.x + Math.abs(elements[6]) * half.y + Math.abs(elements[10]) * half.z;
  cullScratchBox.min.min(cullScratchVector.set(x - extentX, y - extentY, z - extentZ));
  cullScratchBox.max.max(cullScratchVector.set(x + extentX, y + extentY, z + extentZ));
}

/** Sets the shared scratch box to a local box under a transform. */
export function setCullBoxFromLocalBox(box: Box3, matrix: Matrix4): void {
  cullScratchBox.makeEmpty();
  expandCullBoxByOrientedBox(matrix, box.getCenter(cullScratchVector), box.getSize(cullScratchHalfSize).multiplyScalar(0.5));
  cullScratchBox.expandByScalar(0.003);
}

export function skeletonPassMask(skeleton: any, view: any): number {
  cullScratchBox.makeEmpty();
  for (const bone of skeleton.bones) cullScratchBox.expandByPoint(cullScratchVector.setFromMatrixPosition(bone.matrixWorld));
  return boxPassMask(cullScratchBox.expandByScalar(0.73), view);
}

export const skinJointBoundsCache = new WeakMap<object, any[]>();
export const jointScratchMatrix = new Matrix4();

/** Bind-pose bounds of the vertices each joint influences, cached per geometry. */
export function skinJointBounds(geometry: any): any[] {
  const cached = skinJointBoundsCache.get(geometry);
  if (cached) return cached;
  const { position: position, skinIndex: skinIndex, skinWeight: skinWeight } = geometry.attributes;
  const boxes: Box3[] = [];
  for (let vertex = 0; vertex < position.count; vertex++) {
    cullScratchVector.fromBufferAttribute(position, vertex);
    for (let influence = vertex * 4; influence < vertex * 4 + 4; influence++)
      if (skinWeight.array[influence] > 0) {
        const joint = skinIndex.array[influence];
        (boxes[joint] ??= new Box3()).expandByPoint(cullScratchVector);
      }
  }
  const jointBounds: any[] = [];
  boxes.forEach((box, joint) => {
    const center = box.getCenter(new Vector3());
    const half = box.getSize(new Vector3()).multiplyScalar(0.5);
    jointBounds.push({ joint: joint, center: center, half: half });
  });
  skinJointBoundsCache.set(geometry, jointBounds);
  return jointBounds;
}

/** Visibility mask of a skinned mesh from the exact bounds of its posed joints. */
export function skinnedMeshPassMask(mesh: any, view: any, mask: number): number {
  if (mesh.userData.noShadow) mask &= 1;
  if (!mask) return 0;
  const { geometry: geometry, skeleton: skeleton } = mesh;
  const jointBounds = skinJointBounds(geometry);
  cullScratchBox.makeEmpty();
  for (const { joint: joint, center: center, half: half } of jointBounds) {
    jointScratchMatrix.multiplyMatrices(skeleton.bones[joint].matrixWorld, skeleton.boneInverses[joint]);
    expandCullBoxByOrientedBox(jointScratchMatrix, center, half);
  }
  return boxPassMask(cullScratchBox.expandByScalar(0.003), view, mask);
}

export function meshPassMask(mesh: any, view: any): number {
  if (mesh.skeleton) return skeletonPassMask(mesh.skeleton, view);
  const geometry = mesh.geometry;
  if (geometry.userData.dynamic) return 7;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  setCullBoxFromLocalBox(geometry.boundingBox, mesh.matrixWorld);
  return boxPassMask(cullScratchBox, view);
}

/** Bit mask of the passes a box is needed in: 1 camera, 2 sun shadow, 4 torch shadow, 8 headlamp shadow. */
export function boxPassMask(box: Box3, view: any, mask: number = 15): number {
  return (
    (mask & 1 && view.visible.intersectsBox(box) ? 1 : 0) |
    (mask & 2 && view.actorSun.intersectsBox(box) && (!view.sunlight || view.sunlight.reaches(box)) ? 2 : 0) |
    (mask & 4 && view.torchOn && view.shadow.intersectsBox(box) && (!view.torch || boxTouchesTorchCone(box, view.torch)) ? 4 : 0) |
    (mask & 8 && view.railLit && view.headView.intersectsBox(box) && boxInHeadlampBeam(box, view.headlamps.position, view.visible) ? 8 : 0)
  );
}

/**
 * Reduced sun depth map read back from the GPU, used to tell whether sunlight
 * can reach a box at all (most of the station is under a roof).
 */
export class SunlightCoverageMap {
  declare depths: Float32Array;
  declare size: number;
  declare m: any;
  declare abs: any;
  declare height: Float32Array;

  constructor(depths: Float32Array, size: number, sunViewProjection: Matrix4) {
    this.depths = depths;
    this.size = size;
    this.m = sunViewProjection.elements;
    this.abs = this.m.map(Math.abs);
    const inverse = sunViewProjection.clone().invert().elements;
    const heights = (this.height = new Float32Array(depths.length));
    const texelHeight = (Math.abs(inverse[1]) + Math.abs(inverse[5])) / size;
    for (let texel = 0; texel < depths.length; texel++) {
      const clipX = (((texel % size) + 0.5) * 2) / size - 1;
      const clipY = 1 - ((Math.floor(texel / size) + 0.5) * 2) / size;
      heights[texel] = inverse[1] * clipX + inverse[5] * clipY + inverse[9] * depths[texel] + inverse[13] - texelHeight;
    }
  }
  reaches(box: Box3): boolean {
    const { size: size, m: m, abs: abs, depths: depths, height: heights } = this;
    const min = box.min;
    const max = box.max;
    const centerX = (min.x + max.x) * 0.5;
    const centerY = (min.y + max.y) * 0.5;
    const centerZ = (min.z + max.z) * 0.5;
    const halfX = (max.x - min.x) * 0.5 + 0.09;
    const halfY = (max.y - min.y) * 0.5 + 0.09;
    const halfZ = (max.z - min.z) * 0.5 + 0.09;
    const column = (m[0] * centerX + m[4] * centerY + m[8] * centerZ + m[12] + 1) * 0.5 * size;
    const row = (1 - m[1] * centerX - m[5] * centerY - m[9] * centerZ - m[13]) * 0.5 * size;
    const columnExtent = (abs[0] * halfX + abs[4] * halfY + abs[8] * halfZ) * 0.5 * size;
    const rowExtent = (abs[1] * halfX + abs[5] * halfY + abs[9] * halfZ) * 0.5 * size;
    const nearDepth = m[2] * centerX + m[6] * centerY + m[10] * centerZ + m[14] - abs[2] * halfX - abs[6] * halfY - abs[10] * halfZ;
    const firstColumn = Math.max(0, Math.floor(column - columnExtent));
    const lastColumn = Math.min(size - 1, Math.floor(column + columnExtent));
    const firstRow = Math.max(0, Math.floor(row - rowExtent));
    const lastRow = Math.min(size - 1, Math.floor(row + rowExtent));
    for (let y = firstRow; y <= lastRow; y++) {
      const rowEnd = y * size + lastColumn;
      for (let texel = y * size + firstColumn; texel <= rowEnd; texel++)
        if (depths[texel] >= nearDepth && heights[texel] <= max.y + 0.1) return true;
    }
    return false;
  }
  equipment(holder: any): boolean {
    cullScratchBox.min.copy(holder.position).addScalar(-1.36);
    cullScratchBox.max.copy(holder.position).addScalar(1.36);
    return this.reaches(cullScratchBox);
  }
}

/** True unless a frustum plane rejects the volume a train body at (x, z) sweeps over 52 m of track. */
export function trainSweepInFrustum(frustum: any, x: number, z: number): boolean {
  for (const plane of frustum.planes) {
    const normal = plane.normal;
    const absX = Math.abs(normal.x);
    const absY = Math.abs(normal.y);
    const distance = normal.x * x + normal.y * 0.456 + normal.z * z + plane.constant + 2.18 * absX + 1.12 * absY;
    const slope = normal.z - 0.058 * normal.y + 0.61 * absX + 0.45 * absY;
    if (distance < 0 && distance + 52 * slope < 0) return false;
  }
  return true;
}

/** Bounding box of one named part of a mesh (7 floats per vertex), padded for parts that move. */
export function computeSolidPartCullBox(part: any, vertices: any, indices: any): Box3 {
  const box = new Box3();
  for (let index = part.start, end = index + part.count; index < end; index++)
    box.expandByPoint(cullScratchVector.fromArray(vertices, 7 * indices[index]));
  const min = box.min;
  const max = box.max;
  if (/^(passenger|close)/.test(part.name)) {
    const depth = Math.max(0, max.z - 0.162);
    const sidePad = 0.162 + 0.11 * depth;
    min.x -= sidePad;
    max.x += sidePad;
    min.y -= 0.158 + 0.052 * depth;
    max.y += 0.025 + 0.205 * depth;
    min.z -= 0.34 + 0.549 * Math.max(0, min.z - 0.162);
    max.z += 0.118;
  } else if (part.name === 'trunk') {
    max.x += 0.042;
    max.y += 0.123;
  }
  return box;
}

/** Clears the pass bits (1 camera, 2 torch shadow, 4 sun shadow) a part is not needed in. */
export function solidPartPassMask(part: any, matrix: Matrix4, mask: number, view: any, clampX?: number): number {
  setCullBoxFromLocalBox(part.box, matrix);
  if (clampX !== undefined) {
    cullScratchBox.min.x = Math.max(clampX - 1.28, Math.min(clampX + 1.12, cullScratchBox.min.x));
    cullScratchBox.max.x = Math.min(clampX + 1.28, Math.max(clampX - 1.12, cullScratchBox.max.x));
  }
  if (mask & 1 && !view.visible.intersectsBox(cullScratchBox)) mask &= -2;
  if (mask & 2 && (!view.shadow.intersectsBox(cullScratchBox) || !boxTouchesTorchCone(cullScratchBox, view.torch))) mask &= -3;
  if (mask & 4 && (!view.actorSun.intersectsBox(cullScratchBox) || (view.sunlight && !view.sunlight.reaches(cullScratchBox)))) mask &= -5;
  return mask;
}

/**
 * Copies a batch's instance rows into the shared instance buffer, once per
 * pass (camera, plus two shadow passes when the batch casts shadows). Passes
 * that draw every instance share one copy. Returns the next free row.
 */
export function packInstanceRowsByPass(batch: any, target: any, cursor: number, rowSize: number): number {
  const { n: instanceCount, rows: rows, masks: masks, shadow: shadow, base: base, drawCount: drawCount } = batch;
  let sharedBase = -1;
  for (let pass = 0; pass < (shadow ? 3 : 1); pass++) {
    const bit = 1 << pass;
    drawCount[pass] = 0;
    if (!(batch.mask & bit)) continue;
    if (batch.common & bit) {
      if (sharedBase < 0) {
        sharedBase = cursor;
        target.set(rows.subarray(0, instanceCount * rowSize), cursor * rowSize);
        cursor += instanceCount;
      }
      base[pass] = sharedBase;
      drawCount[pass] = instanceCount;
    } else {
      base[pass] = cursor;
      for (let instance = 0; instance < instanceCount; instance++)
        if (masks[instance] & bit) {
          const from = instance * rowSize;
          const to = cursor++ * rowSize;
          for (let offset = 0; offset < rowSize; offset++) target[to + offset] = rows[from + offset];
        }
      drawCount[pass] = cursor - base[pass];
    }
  }
  return cursor;
}

/**
 * Prepares the one-off compute pass that reduces the sun shadow map 16 times.
 * The returned function encodes the pass and returns a second function that
 * reads the result back and stores it as `view.sunlight`.
 */
export async function prepareRoofCoverageReadback(gpu: any, sunDepth: any, view: any) {
  const size = sunDepth.width / 16;
  const byteLength = size * size * 4;
  const layout = gpu.layout('depth', 'rw');
  const shaderModule = await gpu.module('Roof coverage', sunReduceShader);
  const pipeline = await gpu.compute('Roof coverage', shaderModule, [layout], 'reduceSun');
  const reduced = gpu.createBuffer('Roof coverage', GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, byteLength);
  const readback = gpu.device.createBuffer({
    label: 'Roof heights',
    size: byteLength,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const bindGroup = gpu.bind(layout, sunDepth, reduced);
  return (encoder: GPUCommandEncoder) => {
    const pass = encoder.beginComputePass({ label: 'Roof coverage' });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(size / 8), Math.ceil(size / 8));
    pass.end();
    encoder.copyBufferToBuffer(reduced, 0, readback, 0, byteLength);
    return async () => {
      try {
        await readback.mapAsync(GPUMapMode.READ);
        const depths = new Float32Array(readback.getMappedRange().slice(0));
        view.sunlight = new SunlightCoverageMap(depths, size, view.sunVP);
      } catch {
      } finally {
        readback.destroy();
        reduced.destroy();
      }
    };
  };
}
