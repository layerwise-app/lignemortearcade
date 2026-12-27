import type { Matrix4 } from 'three';
import { stepCountForRenderRate } from './render-quality-governor';
import { buildCellDrawClusters } from './rolling-stock-renderer';
import clusterCullingShader from '../shaders/cluster-culling.wgsl?raw';

/** A large axis-aligned wall (constant x) used by the GPU visibility pass as an occluder. */
interface OccluderWall {
  x: number;
  bottom: number;
  top: number;
  left: number;
  right: number;
}

/** A contiguous range of the station index buffer. */
interface IndexRange {
  kind?: number;
  start: number;
  count: number;
}

/**
 * Finds big rectangles lying in a constant-x plane (two triangles that share a
 * diagonal) in the kind 0 cells of the station mesh. Vertices are 4 floats.
 */
export function findStationOccluderWalls(cells: IndexRange[], indices: ArrayLike<number>, vertices: Float32Array): OccluderWall[] {
  const halves = new Map<string, number>();
  const walls: OccluderWall[] = [];
  for (const cell of cells)
    if (cell.kind === 0)
      for (let first = cell.start; first < cell.start + cell.count; first += 3) {
        // One bit per rectangle corner the point sits on, 0 when it is not a corner.
        const cornerBit = function (y: number, z: number): number {
          return (y !== bottom && y !== top) || (z !== left && z !== right)
            ? 0
            : 1 << ((y === top ? 1 : 0) + (z === right ? 2 : 0));
        };
        const offsetA = indices[first] * 4;
        const offsetB = indices[first + 1] * 4;
        const offsetC = indices[first + 2] * 4;
        const planeX = vertices[offsetA];
        if (planeX !== vertices[offsetB] || planeX !== vertices[offsetC]) continue;
        const yA = vertices[offsetA + 1];
        const yB = vertices[offsetB + 1];
        const yC = vertices[offsetC + 1];
        const zA = vertices[offsetA + 2];
        const zB = vertices[offsetB + 2];
        const zC = vertices[offsetC + 2];
        const bottom = Math.min(yA, yB, yC);
        const top = Math.max(yA, yB, yC);
        const left = Math.min(zA, zB, zC);
        const right = Math.max(zA, zB, zC);
        if ((right - left) * (top - bottom) < 23 || bottom > 4 || top < 0) continue;
        const corners = cornerBit(yA, zA) | cornerBit(yB, zB) | cornerBit(yC, zC);
        if (corners !== 7 && corners !== 11 && corners !== 13 && corners !== 14) continue;
        const key = [planeX, bottom, top, left, right].join(',');
        const otherHalf = ({ 7: 14, 11: 13, 13: 11, 14: 7 } as Record<number, number>)[corners];
        if (halves.get(key) === otherHalf) {
          walls.push({ x: planeX, bottom: bottom, top: top, left: left, right: right });
          halves.delete(key);
        } else {
          halves.set(key, corners);
        }
      }
  return walls;
}

/** Distance the camera may move before the visibility result is recomputed. */
export const VISIBILITY_EYE_SLACK = 0.16;
/** Change of a frustum plane normal that forces a recompute. */
export const VISIBILITY_NORMAL_SLACK = 0.066;

/**
 * Tracks the conservative view envelope the last visibility result was built
 * for, so the compute pass only runs again when the camera leaves it.
 */
export class StationVisibilityEnvelope {
  declare detail: any[];
  declare include: Uint32Array;
  declare normals: Float32Array;
  declare ready: boolean;
  declare near: number;
  declare far: number;
  declare corner: number;
  declare x: number;
  declare y: number;
  declare z: number;

  constructor(detail: any[]) {
    this.detail = detail;
    this.include = new Uint32Array(detail.length + 1);
    this.include[0] = 1;
    this.normals = new Float32Array(18);
    this.ready = false;
  }

  /** Returns true when the visibility pass has to run again. */
  update(frame: any, ranges: IndexRange[]): boolean {
    const { camera, visible } = frame;
    const eye = camera.position;
    const projection = camera.projectionMatrix.elements;
    const corner =
      camera.near *
      Math.hypot(1, (1 + Math.abs(projection[8])) / projection[0], (1 + Math.abs(projection[9])) / projection[5]);
    let stale =
      !this.ready ||
      this.near !== camera.near ||
      this.far !== camera.far ||
      corner > this.corner ||
      (eye.x - this.x) ** 2 + (eye.y - this.y) ** 2 + (eye.z - this.z) ** 2 > VISIBILITY_EYE_SLACK * VISIBILITY_EYE_SLACK;
    const detailDistance = stepCountForRenderRate(frame.values[183]);
    for (let i = 0; i < this.detail.length; i++) {
      const item = this.detail[i];
      const included = +(
        item.box.distanceToPoint(eye) <= detailDistance ||
        (item.count <= 576 &&
          ranges.some(
            (range) => range.kind === 1 && range.start <= item.start && item.start + item.count <= range.start + range.count,
          ))
      );
      if (this.include[i + 1] !== included) {
        stale = true;
        this.include[i + 1] = included;
      }
    }
    for (let i = 0; !stale && i < 6; i++) {
      const normal = visible.planes[i].normal;
      const offset = 3 * i;
      stale =
        (normal.x - this.normals[offset]) ** 2 +
          (normal.y - this.normals[offset + 1]) ** 2 +
          (normal.z - this.normals[offset + 2]) ** 2 >
        VISIBILITY_NORMAL_SLACK * VISIBILITY_NORMAL_SLACK;
    }
    if (!stale) return false;
    this.ready = true;
    this.near = camera.near;
    this.far = camera.far;
    this.corner = corner + 0.05;
    this.x = eye.x;
    this.y = eye.y;
    this.z = eye.z;
    for (let i = 0; i < 6; i++) visible.planes[i].normal.toArray(this.normals, 3 * i);
    return true;
  }

  /** Writes eye, frustum planes, occluder walls and detail flags into the uniform block. */
  encode(frame: any, walls: OccluderWall[], floats: Float32Array, words: Uint32Array): void {
    const { camera, visible } = frame;
    const eye = camera.position;
    eye.toArray(floats, 0);
    floats[3] = VISIBILITY_EYE_SLACK;
    floats[4] = VISIBILITY_NORMAL_SLACK + 1e-5;
    let offset = 8;
    for (const plane of visible.planes) {
      plane.normal.toArray(floats, offset);
      floats[offset + 3] = plane.constant;
      offset += 4;
    }
    let wallCount = 0;
    for (const wall of walls) {
      const side = wall.x - eye.x;
      if (Math.abs(side) < VISIBILITY_EYE_SLACK + this.corner + 0.05 || wallCount >= 24) continue;
      const inset = 0.009 + Math.abs(side) * 4e-4;
      floats[offset] = wall.x;
      floats[offset + 1] = Math.sign(side);
      floats[offset + 2] = Math.abs(side);
      floats[offset + 4] = wall.bottom + inset;
      floats[offset + 5] = wall.left + inset;
      floats[offset + 6] = wall.top - inset;
      floats[offset + 7] = wall.right - inset;
      wallCount++;
      offset += 8;
    }
    words[5] = wallCount;
    words.set(this.include, 224);
  }
}

/** Entry points of the visibility compute shader, in dispatch order. */
export const VISIBILITY_COMPUTE_STAGES = ['classify', 'scan', 'compact'];

/**
 * Builds the GPU-driven visibility pass for the station (cluster culling into
 * an indirect draw). Returns undefined when the device cannot run it.
 */
export async function createStationVisibilityCuller(renderer: any, station: any): Promise<any> {
  const { gpu, frame } = renderer;
  const { device } = gpu;
  const { limits } = device;
  if (
    new URLSearchParams(location.search).has('direct') ||
    typeof GPURenderPassEncoder > 'u' ||
    !GPURenderPassEncoder.prototype.drawIndexedIndirect ||
    limits.maxStorageBuffersPerShaderStage < 7 ||
    limits.maxComputeInvocationsPerWorkgroup < 256 ||
    limits.maxComputeWorkgroupSizeX < 256 ||
    limits.maxComputeWorkgroupStorageSize < 2048 ||
    renderer.index.size > limits.maxStorageBufferBindingSize
  )
    return;
  const clustered = buildCellDrawClusters(frame.cells, station.tree);
  const clusterCount = clustered.clusters.length / 8;
  if (
    !clusterCount ||
    clusterCount > Math.min(65536, limits.maxComputeWorkgroupsPerDimension) ||
    clustered.detail.length > 65535
  )
    return;
  const layout = gpu.layout('storage', 'storage', 'storage', 'rw', 'rw', 'rw', 'rw');
  let stages: GPUComputePipeline[];
  try {
    const shaderModule = await gpu.module('Station visibility', clusterCullingShader);
    stages = await Promise.all(
      VISIBILITY_COMPUTE_STAGES.map((entry) => gpu.compute('Visibility · ' + entry, shaderModule, [layout], entry)),
    );
  } catch (error) {
    console.warn('Static visibility fallback', error);
    return;
  }
  const { bytes } = station;
  const walls = findStationOccluderWalls(
    frame.cells,
    station.indices,
    new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4),
  );
  const blockCount = Math.ceil(clusterCount / 256);
  const envelope = new StationVisibilityEnvelope(clustered.detail);
  const uniformFloats = new Float32Array(224 + envelope.include.length);
  const uniformWords = new Uint32Array(uniformFloats.buffer);
  uniformWords[6] = clusterCount;
  uniformWords[7] = blockCount;
  const usage = GPUBufferUsage;
  const commands = gpu.createBuffer('Station draw', usage.STORAGE | usage.INDIRECT | usage.COPY_SRC, 20);
  const visibleIndices = gpu.createBuffer('Visible station indices', usage.STORAGE | usage.INDEX, 4 * clustered.indices);
  const frustum = gpu.createBuffer('Station frustum', usage.STORAGE, uniformFloats.byteLength);
  const bindGroup = gpu.bind(
    layout,
    frustum,
    gpu.createBuffer('Station clusters', usage.STORAGE, clustered.clusters),
    renderer.index,
    gpu.createBuffer('Cluster offsets', usage.STORAGE, clusterCount * 4),
    gpu.createBuffer('Block offsets', usage.STORAGE, blockCount * 4),
    commands,
    visibleIndices,
  );
  return {
    enabled: true,
    commands: commands,
    indices: visibleIndices,
    envelope: envelope,
    prepare(this: any, encoder: GPUCommandEncoder, ranges: IndexRange[]): void {
      if (!this.enabled) return;
      this.candidates = ranges.reduce(
        (total: number, range: any) => total + (range.kind < 2 ? range.count : 0),
        0,
      );
      this.refresh = envelope.update(frame, ranges);
      if (!this.refresh) return;
      envelope.encode(frame, walls, uniformFloats, uniformWords);
      gpu.q.writeBuffer(frustum, 0, uniformFloats);
      const label = 'Station visibility';
      const pass = encoder.beginComputePass({ label: label, timestampWrites: gpu.timer.stamps(label) });
      pass.setBindGroup(0, bindGroup);
      pass.setPipeline(stages[0]);
      pass.dispatchWorkgroups(blockCount);
      pass.setPipeline(stages[1]);
      pass.dispatchWorkgroups(1);
      pass.setPipeline(stages[2]);
      pass.dispatchWorkgroups(clusterCount);
      pass.end();
    },
    draw(this: any, pass: GPURenderPassEncoder, pipelineName: string, stats: any): boolean {
      if (pipelineName !== 'stone' || !this.enabled) return false;
      pass.setIndexBuffer(visibleIndices, 'uint32');
      pass.drawIndexedIndirect(commands, 0);
      stats.calls++;
      stats.indirect = 1;
      stats.visibilityRefresh = this.refresh;
      stats.triangles += this.candidates / 3;
      return true;
    },
  };
}

/** Remembers what the carriage headlamp shadow map was last rendered with, so it can be reused. */
export class HeadlampShadowCache {
  declare target: any;
  declare ranges: IndexRange[];
  declare matrix: Matrix4;

  /** True when the existing shadow map still matches; otherwise records the new inputs. */
  match(frame: any, target: any, ranges: IndexRange[], draws: any[]): boolean {
    for (const draw of draws)
      if (draw.mask & 8 && !draw.weapon && !draw.noShadow && !draw.coated) {
        this.target = null;
        return false;
      }
    const headMatrix = frame.headMatrix;
    if (this.target === target && headMatrix.equals(this.matrix) && indexRangesMatch(ranges, this.ranges)) return true;
    this.target = target;
    this.ranges = ranges;
    if (this.matrix) this.matrix.copy(headMatrix);
    else this.matrix = headMatrix.clone();
    return false;
  }
}

export function indexRangesMatch(a: IndexRange[], b: IndexRange[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i].start !== b[i].start || a[i].count !== b[i].count) return false;
  return true;
}
