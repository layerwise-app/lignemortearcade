import framePreludeShader from '../shaders/frame-prelude.wgsl?raw';
import materialStructShader from '../shaders/material-struct.wgsl?raw';
import secondaryBvhShader from '../shaders/secondary-bvh.wgsl?raw';
import bounceLightShader from '../shaders/bounce-light.wgsl?raw';
import contactShadowsShader from '../shaders/contact-shadows.wgsl?raw';
import stationReflectionsShader from '../shaders/station-reflections.wgsl?raw';
import lightFieldGatherShader from '../shaders/light-field-gather.wgsl?raw';
import { FRAME_FIXTURES_OFFSET } from './frame-uniform-state';

/** CPU copy of the local emitter list, diffed against the last traced frame to decide what must be re-traced. */
export class BounceEmitterCache {
  declare stride: number;
  declare uniform: Float32Array;
  declare data: Float32Array;
  declare flags: Uint32Array;
  declare previous: Float32Array;
  declare count: number;
  declare visibility: any;
  declare railX: number | null;
  declare railZ: number | null;
  declare open: number;
  declare apertures: any;
  declare x: number;
  declare y: number;
  declare z: number;
  declare dirty: number;
  declare trace: number;
  declare gather: boolean;

  constructor(capacity: number, stride: number) {
    this.stride = stride;
    this.uniform = new Float32Array(capacity * stride + 4);
    this.data = this.uniform.subarray(0, -4);
    this.flags = new Uint32Array(this.uniform.buffer, this.data.byteLength);
    this.previous = new Float32Array(this.data.length);
    this.count = 0;
  }

  /** Reorders this frame's emitters so each keeps the slot it had last frame where possible. */
  align(count: number): void {
    const { data, previous, stride } = this;
    const end = Math.min(count, this.count) * stride;
    let matched = 0;
    for (let slot = 0; slot < end; slot += stride)
      if (sameEmitterPlacement(previous, slot, data, slot)) matched |= 1 << (slot / stride);
    for (let slot = 0; slot < end; slot += stride)
      if (!(matched & (1 << (slot / stride)))) {
        for (let other = 0; other < count * stride; other += stride)
          if (!(matched & (1 << (other / stride)) || !sameEmitterPlacement(previous, slot, data, other))) {
            for (let i = 0; i < stride; i++) {
              const swapped = data[slot + i];
              data[slot + i] = data[other + i];
              data[other + i] = swapped;
            }
            matched |= 1 << (slot / stride);
            break;
          }
      }
  }

  update(count: number, values: Float32Array, visibility: any, apertures: any, patchCount: number = 64): void {
    const { data, previous, stride } = this;
    const cellX = Math.floor(values[128]);
    const cellY = Math.floor(values[129]);
    const cellZ = Math.floor(values[130]);
    const railVisible = values[343] >= 0.001;
    const railX = railVisible ? values[340] : null;
    const railZ = railVisible ? values[341] : null;
    const open = (railVisible && values[344]) || 0;
    const sceneChanged =
      this.flags[2] !== patchCount ||
      visibility !== this.visibility ||
      railX !== this.railX ||
      railZ !== this.railZ ||
      open !== this.open ||
      apertures !== this.apertures;
    const cellChanged = cellX !== this.x || cellY !== this.y || cellZ !== this.z;
    let retrace = 0;
    let recolor = 0;
    for (let slot = 0; slot < count; slot++) {
      const at = slot * stride;
      if (slot >= this.count || sceneChanged || !sameEmitterPlacement(data, at, previous, at)) retrace |= 1 << slot;
      else
        for (let i = at + 8; i < at + 11; i++)
          if (data[i] !== previous[i]) {
            recolor |= 1 << slot;
            break;
          }
    }
    this.flags[2] = patchCount;
    this.dirty = this.flags[0] = retrace | recolor;
    this.trace = this.flags[1] = retrace;
    this.gather = !!(this.dirty || cellChanged || count !== this.count);
    if (this.dirty) previous.set(data);
    this.open = open;
    this.apertures = apertures;
    this.railX = railX;
    this.railZ = railZ;
    this.visibility = visibility;
    this.count = count;
    this.x = cellX;
    this.y = cellY;
    this.z = cellZ;
  }
}

/** True when two emitter records have the same placement (position, shape, direction and range). */
export function sameEmitterPlacement(a: Float32Array, aOffset: number, b: Float32Array, bOffset: number): boolean {
  if (a[aOffset + 11] !== b[bOffset + 11]) return false;
  for (let i = 0; i < 8; i++) if (a[aOffset + i] !== b[bOffset + i]) return false;
  return true;
}
export const MAX_BOUNCE_EMITTERS = 12;
export const MAX_PATCHES_PER_EMITTER = 64;
export const BOUNCE_EMITTER_STRIDE = 12;
export const computeTargetTextureUsage = (): number =>
  GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC;

/** Compute passes that ray trace bounce light from local emitters and off-screen mirror reflections. */
export class BounceLightTracer {
  declare gpu: any;
  declare frame: any;
  declare objects: any;
  declare geometry: GPUBindGroupLayout;
  declare target: GPUBindGroupLayout;
  declare emit: GPUBindGroupLayout;
  declare grid: GPUBindGroupLayout;
  declare cache: BounceEmitterCache;
  declare data: Float32Array;
  declare sources: GPUBuffer;
  declare response: GPUBuffer;
  declare patches: GPUBuffer;
  declare distances: GPUBuffer;
  declare volume: GPUTexture;
  declare emitMap: GPUBindGroup;
  declare gridMap: GPUBindGroup;
  declare reflection: GPUComputePipeline;
  declare illuminate: GPUComputePipeline;
  declare occlusion: GPUComputePipeline;
  declare gather: GPUComputePipeline;
  declare bvh: GPUBindGroup;
  declare shadows: any;
  declare signal: any;
  declare visibility: any;
  declare animated: any;
  declare lightBuffer: any;
  declare lightGrid: any;
  declare field: GPUTexture;
  declare glint: GPUTexture;
  declare patchCount: number;
  declare mirrorMap: GPUBindGroup;
  declare count: number;
  declare gloss: any;
  declare transmission: boolean;

  constructor(gpu: any, frame: any, objects: any) {
    this.gpu = gpu;
    this.frame = frame;
    this.objects = objects;
    this.geometry = gpu.layout('storage', 'storage', 'storage', 'storage', 'ubo');
    this.target = gpu.layout(
      'depth',
      'texture',
      'uint',
      'depth',
      'texture:2d-array',
      'storage',
      'storage',
      'sheet',
      'storage',
      'texture:2d-array',
      'depth',
      'depth',
      'sheet',
    );
    this.emit = gpu.layout('ubo', 'rw', 'rw', 'rw');
    this.grid = gpu.layout('storage', 'field', 'storage');
    this.cache = new BounceEmitterCache(MAX_BOUNCE_EMITTERS, BOUNCE_EMITTER_STRIDE);
    this.data = this.cache.data;
    this.sources = gpu.createBuffer('Local emitters', GPUBufferUsage.UNIFORM, this.cache.uniform);
    this.response = gpu.createBuffer('Diffuse surface response', GPUBufferUsage.STORAGE, MAX_PATCHES_PER_EMITTER * MAX_BOUNCE_EMITTERS * 16);
    this.patches = gpu.createBuffer(
      'Secondary radiance',
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      MAX_PATCHES_PER_EMITTER * MAX_BOUNCE_EMITTERS * 48,
    );
    this.distances = gpu.createBuffer(
      'Bounce visibility',
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      MAX_PATCHES_PER_EMITTER * MAX_BOUNCE_EMITTERS * 64 * 4,
    );
    this.volume = gpu.texture('Directional bounce', 32, 24, 'rgba16float', 44, 1, computeTargetTextureUsage(), '3d');
    this.emitMap = gpu.bind(this.emit, this.sources, this.patches, this.distances, this.response);
    this.gridMap = gpu.bind(this.grid, this.patches, this.volume, this.distances);
  }

  async setup(): Promise<void> {
    const { gpu, frame, objects } = this;
    const sceneLayouts = [frame.layout, objects.stoneLayout, this.geometry];
    const buildCompute = async (label: string, code: string, layouts: any[], entryPoint: string) =>
      gpu.compute(label, await gpu.module(label, code), layouts, entryPoint);
    const traceShader = framePreludeShader + materialStructShader + secondaryBvhShader;
    const lightPathModule = gpu.module('Dynamic light paths', traceShader + bounceLightShader);
    [this.reflection, this.illuminate, this.occlusion, this.gather] = await Promise.all([
      buildCompute(
        'Off-screen reflections',
        traceShader + contactShadowsShader + stationReflectionsShader,
        [...sceneLayouts, this.target],
        'reflectStation',
      ),
      lightPathModule.then((module: any) =>
        gpu.compute('Diffuse ray hits', module, [...sceneLayouts, this.emit], 'illuminate'),
      ),
      lightPathModule.then((module: any) =>
        gpu.compute('Bounce visibility', module, [...sceneLayouts, this.emit], 'patchVisibility'),
      ),
      buildCompute('Integrate diffuse light', framePreludeShader + lightFieldGatherShader, [frame.layout, this.grid], 'gather'),
    ]);
  }

  bind(lighting: any): void {
    const { gpu, objects } = this;
    this.bvh = gpu.bind(
      this.geometry,
      objects.vertex,
      objects.index,
      objects.secondary,
      objects.surface,
      objects.rolling.laminate.buffer,
    );
    this.shadows = lighting.shadowMaps;
    this.signal = lighting.signalMap;
    this.visibility = lighting.visibility;
    this.animated = lighting.casters;
    this.lightBuffer = lighting.lightBuffer;
    this.lightGrid = lighting.lightGrid;
  }

  resize(
    { mirrorWidth, mirrorHeight, patches }: { mirrorWidth: number; mirrorHeight: number; patches: number },
    { depth, targets }: { depth: any; targets: any[] },
  ): void {
    const gpu = this.gpu;
    this.field?.destroy();
    this.glint?.destroy();
    this.patchCount = patches;
    this.field = gpu.texture('World reflections', mirrorWidth, mirrorHeight, 'rgba16float', 1, 1, computeTargetTextureUsage());
    this.glint = gpu.texture(
      'Reflected volumes',
      this.field.width,
      this.field.height,
      'rgba16float',
      1,
      1,
      computeTargetTextureUsage(),
    );
    const { sun, torch, headlamps } = this.shadows;
    this.mirrorMap = gpu.bind(
      this.target,
      depth,
      targets[0],
      targets[1],
      sun,
      this.visibility,
      this.lightBuffer,
      this.lightGrid,
      this.field,
      this.animated,
      this.signal,
      torch,
      headlamps,
      this.glint,
    );
  }

  /** Appends one emitter (position, colour, range, shape, direction, extra) unless full or too dim. */
  source(
    x: number,
    y: number,
    z: number,
    red: number,
    green: number,
    blue: number,
    range: number,
    shape: number = 2,
    dirX: number = 0,
    dirY: number = 1,
    dirZ: number = 0,
    extra: number = 0,
  ): void {
    if (this.count >= MAX_BOUNCE_EMITTERS || red + green + blue < 0.036) return;
    const data = this.data;
    let at = this.count++ * BOUNCE_EMITTER_STRIDE;
    data[at++] = x;
    data[at++] = y;
    data[at++] = z;
    data[at++] = shape;
    const inverseLength = 1 / Math.sqrt(dirX * dirX + dirY * dirY + dirZ * dirZ);
    data[at++] = dirX * inverseLength;
    data[at++] = dirY * inverseLength;
    data[at++] = dirZ * inverseLength;
    data[at++] = extra;
    data[at++] = red;
    data[at++] = green;
    data[at++] = blue;
    data[at] = range;
  }

  /** Builds this frame's emitter list from the frame uniforms and uploads it when it changed. */
  prepare(values: Float32Array, options: any, size: any): void {
    this.count = 0;
    const enabled = size.detail && options.detail !== false && !options.debug && (options.rays ?? 1) > 0;
    this.gloss = enabled && values[166] > 0 && options.mirror !== false;
    values[FRAME_FIXTURES_OFFSET - 4] = +this.gloss;
    values[FRAME_FIXTURES_OFFSET - 3] = 0;
    this.transmission = options.transmission !== false;
    values[FRAME_FIXTURES_OFFSET - 1] = +this.transmission;
    if (!(!enabled || values[151] === 0 || options.bounce === false)) {
      if (values[143] > 0.5)
        this.source(values[180], values[181], values[182], 23.2, 25, 28, 11.25, 0.056, values[115], values[119], values[123]);
      if (values[155] > 0.015)
        this.source(
          values[152],
          values[153],
          values[154],
          8.42 * values[155],
          3.55 * values[155],
          0.873 * values[155],
          0.339,
        );
      for (let at = 188; at < 196; at += 4) {
        const brightness = values[at + 3];
        if (brightness > 0.01)
          this.source(values[at], values[at + 1], values[at + 2], 6.39 * brightness, 0.297 * brightness, 0.091 * brightness, 0.531);
      }
      if (values[271] >= 0 && values[271] < 0.91) {
        const age = values[271];
        const glow = Math.exp(-age * 6.37);
        const flash = Math.exp(-age * 32.4);
        this.source(
          values[268],
          values[269] + age * 0.846,
          values[270],
          21.3 * glow + 86 * flash,
          1.72 * glow + 46 * flash,
          0.274 * glow + 22 * flash,
          0.52,
        );
      }
      if (values[343] > 0.001 && values[342] > values[130] - 36 && values[342] < values[130] + 22) {
        const power = 102 * values[343];
        for (const side of [-1, 1])
          this.source(
            values[340] + side * 0.938,
            0.456,
            values[342] + 0.14,
            power,
            0.838 * power,
            0.649 * power,
            3.34,
            0.048,
            0.057 * side,
            -0.058,
            1,
            side,
          );
      }
      for (let i = 0; i < values[348]; i++) {
        const at = 364 + i * 8;
        const power = values[at + 6];
        if (
          power > 0.03 &&
          values[at + 4] > 0 &&
          !(Math.abs(values[128] - values[at]) > 19 || Math.abs(values[130] - values[at + 2]) > 24)
        )
          if (values[at + 4] === 1) {
            const ignition = Math.exp(-9 * values[at + 5]);
            this.source(
              values[at],
              values[at + 1] + 0.84,
              values[at + 2],
              8.12 * power + 268 * ignition,
              1.68 * power + 82 * ignition,
              0.32 * power + 21 * ignition,
              0.35,
            );
          } else
            this.source(
              values[at] + 0.84 * Math.sign(values[at]),
              values[at + 1] + 1.884,
              values[at + 2],
              0.894 * power,
              4.62 * power,
              9.13 * power,
              0.35,
            );
      }
      if (values[343] > 0.001) {
        const railX = values[340];
        const side = values[128] > railX ? 1 : -1;
        for (let coach = -1; coach <= 1; coach++)
          for (const windowOffset of [-5.22, 0, 5.22]) {
            const z = values[341] + coach * 15.36 + windowOffset;
            if (Math.abs(z - values[130]) > 12) continue;
            const power = 0.61 + 0.82 * values[344] + 1.17 * values[347];
            const isMiddle = coach === 0;
            this.source(
              railX + side * 1.36,
              1.49,
              z,
              power * (isMiddle ? 0.39 : 0.97),
              power * (isMiddle ? 0.71 : 0.47),
              power * (isMiddle ? 0.81 : 0.16),
              0.73,
              0.68,
              side,
              -0.56,
              0,
              windowOffset,
            );
          }
      }
      values[FRAME_FIXTURES_OFFSET - 3] = this.count;
      if (this.count) {
        if (this.count > 1) this.cache.align(this.count);
        this.cache.update(this.count, values, this.transmission, this.frame.apertures, this.patchCount);
        if (this.cache.dirty) this.gpu.q.writeBuffer(this.sources, 0, this.cache.uniform);
      }
    }
  }

  trace(
    encoder: GPUCommandEncoder,
    label: string,
    pipeline: GPUComputePipeline,
    bindGroup: GPUBindGroup,
    groupsX: number,
    groupsY: number = 1,
  ): void {
    const pass = encoder.beginComputePass({ label: label, timestampWrites: this.gpu.timer.stamps(label) });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.frame.bind);
    pass.setBindGroup(1, this.objects.stoneBind);
    pass.setBindGroup(2, this.bvh);
    pass.setBindGroup(3, bindGroup);
    pass.dispatchWorkgroups(groupsX, groupsY);
    pass.end();
  }

  diffuse(encoder: GPUCommandEncoder): void {
    if (!this.count || !this.cache.gather) return;
    if (this.cache.dirty) {
      this.trace(encoder, 'Bounce rays', this.illuminate, this.emitMap, this.count);
      if (this.transmission)
        this.trace(encoder, 'Bounce visibility', this.occlusion, this.emitMap, this.count * this.patchCount);
    }
    const pass = encoder.beginComputePass({
      label: 'Diffuse field',
      timestampWrites: this.gpu.timer.stamps('Diffuse field'),
    });
    pass.setPipeline(this.gather);
    pass.setBindGroup(0, this.frame.bind);
    pass.setBindGroup(1, this.gridMap);
    pass.dispatchWorkgroups(this.volume.width / 4, this.volume.height / 8, this.volume.depthOrArrayLayers / 4);
    pass.end();
  }

  glossy(encoder: GPUCommandEncoder): void {
    if (this.gloss)
      this.trace(
        encoder,
        'Mirror rays',
        this.reflection,
        this.mirrorMap,
        Math.ceil(this.field.width / 8),
        Math.ceil(this.field.height / 8),
      );
  }
}
