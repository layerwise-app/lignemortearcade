import { HDR_COLOR_FORMAT } from './webgpu-device-toolkit';
import powerFlameFieldShader from '../shaders/power-flame-field.wgsl?raw';
import { fetchTransportBinary } from './station-transport-geometry-loader';
import { SKELETON_JOINT_NAMES, collectCellsLitBySources } from '../core/skeleton-rest-train-wake-kick';
import { MAX_TRAIN_GLASS_HOLES, TRAIN_COACH_LENGTH, TRAIN_DOOR_LEAF_TRAVEL, addTrainGlassHole, getTrainDoorRattleOffset } from '../core/train-glass-station-fire';
import { t } from '../i18n';

/** The probe volumes of incident light, recomputed on the GPU when power circuits or fires change. */
export class LightProbeField {
  declare main: GPUTexture;
  declare reserve: GPUTexture;
  declare layout: GPUBindGroupLayout;
  declare groups: number[];
  declare gpu: any;
  declare fireCells: number;
  declare sparse: GPUComputePipeline;
  declare pipe: GPUComputePipeline;
  declare bind: GPUBindGroup;

  constructor(gpu: any, dims: number[]) {
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | 0;
    const [width, height, depth] = dims;
    this.main = gpu.texture('Incident spherical harmonics', width, height, HDR_COLOR_FORMAT, depth * 6, 1, usage, '3d');
    this.reserve = gpu.texture(
      'Backup power spherical harmonics',
      width,
      height,
      HDR_COLOR_FORMAT,
      depth * 5,
      1,
      usage,
      '3d',
    );
    this.layout = gpu.layout('storage', 'storage', 'storage', 'storage', 'field', 'field', 'storage');
    this.groups = dims.map((extent) => Math.ceil(extent / 4));
    this.gpu = gpu;
  }

  async load(lightStates: GPUBuffer, fires: any): Promise<void> {
    const gpu = this.gpu;
    const compilePipelines = async () => {
      const shaderModule = await gpu.module('Light groups', powerFlameFieldShader);
      return Promise.all(
        ['updatePower', 'updateFlames'].map((entryPoint) =>
          gpu.compute(entryPoint, shaderModule, [this.layout], entryPoint),
        ),
      );
    };
    const [[powerPipeline, flamePipeline], normalField, emergencyField, switchGroups] = await Promise.all([
      compilePipelines(),
      fetchTransportBinary('field'),
      fetchTransportBinary('emergency'),
      fetchTransportBinary('switches'),
    ]);
    const probeCount = (this.main.width * this.main.height * this.reserve.depthOrArrayLayers) / 5;
    if (
      normalField.byteLength !== probeCount * 40 ||
      emergencyField.byteLength !== probeCount * 40 ||
      switchGroups.byteLength < (probeCount + 1) * 4 ||
      new Uint32Array(switchGroups)[probeCount] * 4 !== switchGroups.byteLength
    )
      throw Error(t('Lighting volumes and groups have different dimensions'));
    const storageBuffer = (label: string, data: ArrayBufferLike) =>
      gpu.createBuffer(label, GPUBufferUsage.STORAGE, new Uint8Array(data));
    const fireProbes = collectCellsLitBySources(new Uint32Array(switchGroups), probeCount, fires);
    this.fireCells = fireProbes[0];
    this.sparse = flamePipeline;
    this.pipe = powerPipeline;
    this.bind = gpu.bind(
      this.layout,
      storageBuffer('Normal lighting', normalField),
      storageBuffer('Emergency lighting', emergencyField),
      storageBuffer('Directional light groups', switchGroups),
      lightStates,
      this.main,
      this.reserve,
      storageBuffer('Probes reached by firelight', fireProbes.buffer),
    );
  }

  /** Recomputes the whole volume, or only the probes reached by firelight when `full` is false. */
  update(commands: GPUCommandEncoder, full: boolean = true): void {
    if (!full && !this.fireCells) return;
    const label = full ? 'Lighting change' : 'Firelight';
    const computePass = commands.beginComputePass({ label, timestampWrites: this.gpu.timer.stamps(label) });
    computePass.setPipeline(full ? this.pipe : this.sparse);
    computePass.setBindGroup(0, this.bind);
    if (full) computePass.dispatchWorkgroups(...(this.groups as [number, number, number]));
    else computePass.dispatchWorkgroups(Math.ceil(this.fireCells / 64));
    computePass.end();
  }
}

export const CONTACT_GRID_COLUMNS = 24;
export const CONTACT_GRID_ROWS = 56;
export const MAX_CONTACT_BODIES = 64;
/** Maps a world coordinate to a 2 m grid cell index, clamped to `cellCount` cells centred on the origin. */
export const contactGridCellIndex = (coordinate: number, cellCount: number): number =>
  Math.max(0, Math.min(cellCount - 1, Math.floor(coordinate * 0.5 + cellCount * 0.5)));
/** Body capsules used for contact shadows: [start bone index, end bone index, radius]. */
export const CONTACT_BODY_CAPSULES: any[] = [
  ['hips', 'neck', 0.186],
  ['neck', 'head', 0.121],
  ...['L', 'R'].flatMap((side) => [
    ['thigh' + side, 'knee' + side, 0.096],
    ['knee' + side, 'foot' + side, 0.073],
    ['foot' + side, 'foot' + side, 0.069],
    ['arm' + side, 'elbow' + side, 0.072],
    ['elbow' + side, 'wrist' + side, 0.063],
  ]),
].map(([startBone, endBone, radius]) => [SKELETON_JOINT_NAMES.indexOf(startBone as string), SKELETON_JOINT_NAMES.indexOf(endBone as string), radius]);
export const CONTACT_CAPSULES_PER_BODY = CONTACT_BODY_CAPSULES.length;
export const CONTACT_FLOATS_PER_BODY = CONTACT_CAPSULES_PER_BODY * 8;

/** Sets the bit of one body in every grid cell within `reach` of (x, z). */
export function markContactGridCells(
  bits: Uint32Array,
  base: number,
  bodyIndex: number,
  x: number,
  z: number,
  reach: number,
): void {
  const mask = 1 << (bodyIndex & 31);
  const minColumn = contactGridCellIndex(x - reach, CONTACT_GRID_COLUMNS);
  const maxColumn = contactGridCellIndex(x + reach, CONTACT_GRID_COLUMNS);
  const minRow = contactGridCellIndex(z - reach, CONTACT_GRID_ROWS);
  const maxRow = contactGridCellIndex(z + reach, CONTACT_GRID_ROWS);
  for (let row = minRow; row <= maxRow; row++) {
    let word = (row * CONTACT_GRID_COLUMNS + minColumn) * 2 + (bodyIndex >>> 5) + base;
    for (let column = minColumn; column <= maxColumn; column++, word += 2) bits[word] |= mask;
  }
}

/** Packs the bounding spheres, grid bitmasks and limb capsules of nearby bodies for contact shadows. */
export class ContactShadowBodies {
  declare data: Uint32Array;
  declare bounds: Float32Array;
  declare bits: Uint32Array;
  declare capsules: Float32Array;
  declare prefix: number;

  constructor() {
    const gridWords = CONTACT_GRID_COLUMNS * CONTACT_GRID_ROWS * 2;
    const prefix = MAX_CONTACT_BODIES * 4 + gridWords * 2;
    this.data = new Uint32Array(prefix + MAX_CONTACT_BODIES * CONTACT_FLOATS_PER_BODY);
    this.bounds = new Float32Array(this.data.buffer, 0, MAX_CONTACT_BODIES * 4);
    this.bits = this.data.subarray(MAX_CONTACT_BODIES * 4, prefix);
    this.capsules = new Float32Array(this.data.buffer, prefix * 4);
    this.prefix = prefix;
  }

  /** Fills the buffers from the live enemies and extra rigs; returns the number of words in use. */
  write(enemies: any[], rigs: Map<any, any>, extras: any[] = []): number {
    this.bits.fill(0);
    const bounds = this.bounds;
    const capsules = this.capsules;
    let bodyCount = 0;
    for (let index = 0; index < enemies.length + extras.length && bodyCount !== MAX_CONTACT_BODIES; index++) {
      const isEnemy = index < enemies.length;
      const body = isEnemy ? enemies[index] : extras[index - enemies.length];
      const bones = isEnemy ? rigs.get(body.id)?.bones : body.bones;
      if (!bones) continue;
      const scale = body.type === 'brute' ? 1.22 : body.type === 'runner' ? 0.94 : 1;
      const root = bones[0].matrixWorld.elements;
      const rootX = root[12];
      const rootY = root[13];
      const rootZ = root[14];
      let farthestSquared = 0;
      for (let capsuleIndex = 0; capsuleIndex < CONTACT_CAPSULES_PER_BODY; capsuleIndex++) {
        const capsule = CONTACT_BODY_CAPSULES[capsuleIndex];
        const offset = bodyCount * CONTACT_FLOATS_PER_BODY + capsuleIndex * 8;
        if (bones[capsule[0]].userData?.retired) {
          capsules[offset] = rootX;
          capsules[offset + 1] = rootY;
          capsules[offset + 2] = rootZ;
          capsules[offset + 3] = 1e-5;
          capsules[offset + 4] = capsules[offset + 5] = capsules[offset + 6] = 0;
          capsules[offset + 7] = 1;
          continue;
        }
        const stump = bones[capsule[1]].userData?.stump;
        const endMatrix = bones[capsule[1]].matrixWorld.elements;
        const startMatrix = stump && capsuleIndex === 1 ? endMatrix : bones[capsule[0]].matrixWorld.elements;
        const sameBone = capsule[0] === capsule[1];
        const radius = capsule[2] * scale;
        let lengthSquared = 0;
        let startDistanceSquared = 0;
        let endDistanceSquared = 0;
        for (let axis = 0; axis < 3; axis++) {
          const start = startMatrix[12 + axis] - (sameBone ? 0.039 * scale * startMatrix[8 + axis] : 0);
          const span =
            (stump && capsuleIndex !== 1
              ? stump[axis]
              : endMatrix[12 + axis] +
                (sameBone
                  ? 0.152 * scale * startMatrix[8 + axis]
                  : capsuleIndex === 1
                    ? 0.101 * scale * endMatrix[4 + axis]
                    : 0)) - start;
          const fromRoot = start - root[12 + axis];
          capsules[offset + axis] = start;
          capsules[offset + 4 + axis] = span;
          lengthSquared += span * span;
          startDistanceSquared += fromRoot * fromRoot;
          endDistanceSquared += (fromRoot + span) * (fromRoot + span);
        }
        farthestSquared = Math.max(farthestSquared, startDistanceSquared, endDistanceSquared);
        capsules[offset + 3] = radius;
        capsules[offset + 7] = 1 / Math.max(1e-6, lengthSquared);
      }
      const boundingRadius = Math.sqrt(farthestSquared) + 0.19 * scale;
      bounds[bodyCount * 4] = rootX;
      bounds[bodyCount * 4 + 1] = rootY;
      bounds[bodyCount * 4 + 2] = rootZ;
      bounds[bodyCount * 4 + 3] = boundingRadius;
      markContactGridCells(this.bits, 0, bodyCount, rootX, rootZ, Math.max(4.59, boundingRadius + 0.7));
      markContactGridCells(this.bits, CONTACT_GRID_COLUMNS * CONTACT_GRID_ROWS * 2, bodyCount, rootX, rootZ, boundingRadius + 0.602);
      bodyCount++;
    }
    return this.prefix + bodyCount * CONTACT_FLOATS_PER_BODY;
  }
}

export const PANE_CUT_BIN_COUNT = 64;

/**
 * Bullet marks binned along the track axis for the shaders: cuts in laminated
 * glass panes, or dents in the train's enamel when `enamel` is set.
 */
export class BulletMarkBins {
  declare enamel: boolean;
  declare count: number;
  declare data: Float32Array;
  declare buffer: GPUBuffer;
  declare bins: number[][];
  declare hits: any[];
  declare motion: any[];
  declare trace: any;
  declare revision: any;
  declare line: any;
  declare start: any;
  declare dirty: boolean;
  declare last: any;
  declare speed: any;
  declare open: any;

  constructor(gpu?: any, enamel: boolean = false) {
    this.enamel = enamel;
    this.count = enamel ? 128 : PANE_CUT_BIN_COUNT;
    this.data = new Float32Array(4 * (this.count + 2 * MAX_TRAIN_GLASS_HOLES));
    if (gpu)
      this.buffer = gpu.createBuffer(
        enamel ? 'Enamel dents' : 'Laminated pane cuts',
        GPUBufferUsage.STORAGE | GPUBufferUsage.UNIFORM,
        this.data,
      );
    this.bins = Array.from({ length: this.count }, () => []);
    this.hits = [];
    this.motion = [];
  }

  begin(): void {
    for (const bin of this.bins) bin.length = 0;
  }

  cell(z: number): number {
    return Math.max(0, Math.min(this.count - 1, Math.floor(z * (this.enamel ? 2 : 0.5)) + this.count / 2));
  }

  add(x: number, y: number, z: number, w: number): void {
    const reach = this.enamel ? 0.172 : 0.88;
    const firstCell = this.cell(z - reach);
    const lastCell = this.cell(z + reach);
    for (let cell = firstCell; cell <= lastCell; cell++) this.bins[cell].push(x, y, z, w);
  }

  /** Writes the bin table followed by the binned marks and uploads it. */
  finish(gpu?: any, total: number = this.hits.length): void {
    let cursor = this.count * 4;
    this.data[2] = total;
    for (let cell = 0; cell < this.count; cell++) {
      const bin = this.bins[cell];
      this.data[cell * 4] = cursor / 4;
      this.data[cell * 4 + 1] = bin.length / 4;
      if (bin.length) {
        this.data.set(bin, cursor);
        cursor += bin.length;
      }
    }
    gpu?.q.writeBuffer(this.buffer, 0, this.data, 0, cursor);
  }

  /** Rebuilds the bins from the holes shot through the station's fixed panes. */
  staticPanes(gpu: any, trace: any): void {
    if (trace === this.trace && trace.revision === this.revision) return;
    this.trace = trace;
    this.revision = trace.revision;
    this.begin();
    const holes = trace.holes;
    for (let offset = 4; offset <= holes[0] * 4; offset += 4)
      this.add(holes[offset], holes[offset + 1], holes[offset + 2], holes[offset + 3]);
    this.finish(gpu, holes[0]);
  }

  /** Tracks the marks on the passing train and re-bins them as the coaches and doors move. */
  carriage(gpu: any, train: any, time: number): void {
    if (this.line !== train || this.start !== train.start) {
      this.line = train;
      this.start = train.start;
      this.dirty = this.hits.length > 0;
      this.hits.length = 0;
      this.last = null;
    }
    const cuts = !this.enamel && train.cuts;
    const shots = train.shots;
    if (cuts?.length) {
      if (this.last !== cuts.at(-1)) {
        this.hits = cuts.slice();
        this.last = cuts.at(-1);
        this.dirty = true;
      }
    } else if (shots.length && shots.at(-1) !== this.last) {
      const firstNew = this.last ? shots.lastIndexOf(this.last) + 1 : 0;
      this.last = shots.at(-1);
      for (let index = firstNew; index < shots.length; index++) {
        let shot = shots[index];
        if (!(shot.material !== (this.enamel ? 'metal' : 'glass') || shot.aperture)) {
          if (this.enamel && shot.coach == null) {
            const { x, y, z } = shot.pos;
            const coach = Math.min(2, Math.max(0, 1 + Math.round(z / TRAIN_COACH_LENGTH)));
            const coachOffset = getTrainDoorRattleOffset(shot.time ?? time, train.speed, coach);
            shot = { ...shot, coach, pos: { x: x - coachOffset.x, y: y - coachOffset.y, z } };
          }
          addTrainGlassHole(this.hits, shot, this.enamel);
          this.dirty = true;
        }
      }
    }
    if (!(!this.dirty && (!this.hits.length || (!train.speed && this.speed === 0 && this.open === train.open)))) {
      this.speed = train.speed;
      this.open = train.open;
      this.dirty = false;
      this.begin();
      for (let coach = 0; coach < 3; coach++) this.motion[coach] = getTrainDoorRattleOffset(time, train.speed, coach);
      for (const hit of this.hits) {
        const pos = hit.pos;
        const coachOffset = this.motion[hit.coach];
        const x = pos.x + (coachOffset?.x || 0);
        const y = pos.y + (coachOffset?.y || 0);
        const z = pos.z + (hit.leaf || 0) * TRAIN_DOOR_LEAF_TRAVEL * train.open;
        if (this.enamel) {
          const dentRadius =
            hit.weapon === 'marksman'
              ? 0.081
              : hit.weapon === 'shotgun'
                ? 0.043
                : hit.weapon === 'smg'
                  ? 0.05
                  : 0.059;
          const jitter = Math.abs(pos.x * 7.82 + pos.y * 33.4 + pos.z * 16.36) % 1;
          this.add(x, y, z, (hit.leaf || 0) + dentRadius + 1e-4 + jitter * 8e-4);
          continue;
        }
        const jitter = Math.abs(pos.x * 3.13 + pos.y * 11.4 + pos.z * 4.63) % 1;
        const gap = (Math.round((hit.gap || 0.175) * 1e3) + 0.05 + jitter * 0.9) * 0.001;
        this.add(x, y, z, -gap);
      }
      this.finish(gpu);
    }
  }
}
