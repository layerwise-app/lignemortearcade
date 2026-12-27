import framePreludeShader from '../shaders/frame-prelude.wgsl?raw';
import gbufferShader from '../shaders/gbuffer.wgsl?raw';
import spentCasesShader from '../shaders/spent-cases.wgsl?raw';
import { GBUFFER_TARGET_FORMATS } from './webgpu-device-toolkit';
import { buildCasingLodMeshData } from '../core/spent-casing-litter';
import { SurfaceDecalHistory } from '../core/surface-decal-pages';
import surfaceDamageShader from '../shaders/surface-damage.wgsl?raw';

export const SPENT_CASE_WEAPON_INDEX: Record<string, number> = { carbine: 0, marksman: 1, smg: 2, shotgun: 3 };

/** Draws the spent cartridge cases on the floor and the settled chips of broken masonry. */
export class SpentCaseRenderer {
  declare layout: GPUBindGroupLayout;
  declare pipeline: GPURenderPipeline;
  declare flakes: GPURenderPipeline;
  declare size: number;
  declare near: number;
  declare far: number;
  declare data: Float32Array;
  declare ib: GPUBuffer;
  declare instances: GPUBuffer;
  declare bind: GPUBindGroup;
  declare sphere: { radius: number; center: any };
  declare close: any[];
  declare med: any[];
  declare scree: any;
  declare count: number;
  declare rest: Float32Array;
  declare fragments: GPUBuffer;
  declare rock: GPUBindGroup;
  declare visible: any[];
  declare enabled: boolean;
  declare revision: any;
  declare show: boolean;
  declare version: any;

  async load(gpu: any, view: any, materialLayout: GPUBindGroupLayout): Promise<void> {
    const layout = (this.layout = gpu.layout('storage', 'storage'));
    const shaderModule = await gpu.module(
      'Spent cases',
      'diagnostic(off, derivative_uniformity);\n' + framePreludeShader + gbufferShader + spentCasesShader,
    );
    const depthOptions = { depth: true, reverse: true };
    [this.pipeline, this.flakes] = await Promise.all([
      gpu.pipeline('Spent cases', shaderModule, [view.layout, layout, materialLayout], 'brass', 'spent', GBUFFER_TARGET_FORMATS, depthOptions),
      gpu.pipeline('Settled chips', shaderModule, [view.layout, layout], 'chip', 'flake', GBUFFER_TARGET_FORMATS, depthOptions),
    ]);
    const { size, data, indices, near, far } = buildCasingLodMeshData();
    this.size = size;
    this.near = near;
    this.far = far;
    this.data = new Float32Array(1024 * 8);
    this.ib = gpu.createBuffer('Cartridge faces', GPUBufferUsage.INDEX, indices);
    this.instances = gpu.createBuffer('Spent cases', GPUBufferUsage.STORAGE, this.data.byteLength);
    this.bind = gpu.bind(layout, gpu.createBuffer('Axial profiles', GPUBufferUsage.STORAGE, data), this.instances);
    this.sphere = { radius: 0.038, center: null };
    this.close = [];
    this.med = [];
  }

  /** Receives the chip meshes from the debris simulation and allocates their instance buffer. */
  geometry(gpu: any, scree: any): void {
    this.scree = scree;
    const { count, data } = scree.geometry();
    this.count = count;
    this.rest = new Float32Array(scree.capacity * 8);
    this.fragments = gpu.createBuffer('Settled chips', GPUBufferUsage.STORAGE, this.rest.byteLength);
    this.rock = gpu.bind(
      this.layout,
      gpu.createBuffer('Cut profiles', GPUBufferUsage.STORAGE, data),
      this.fragments,
    );
    this.visible = [];
  }

  /** Selects the settled chips near enough and in view, re-uploading them only when the set changes. */
  chips(gpu: any, view: any, mode: string): void {
    this.enabled = mode !== 'title';
    if (!this.enabled) return;
    const scree = this.scree;
    const eye = view.camera.position;
    const reduced = view.values[183] < 1;
    let visibleCount = 0;
    let changed = this.revision !== scree.version;
    this.revision = scree.version;
    for (const group of [scree.shoulders, scree.slots])
      for (const chip of group) {
        if (!chip.active || (chip.anchor && !chip.anchor.n)) continue;
        const range = Math.min(reduced ? 6.6 : 12, chip.size * (reduced ? 341 : 612) + 0.94);
        if (chip.pos.distanceToSquared(eye) > range * range) continue;
        this.sphere.center = chip.pos;
        this.sphere.radius = chip.size * 1.14;
        if (view.visible.intersectsSphere(this.sphere)) {
          if (this.visible[visibleCount] !== chip) changed = true;
          this.visible[visibleCount++] = chip;
        }
      }
    if (!changed && visibleCount === this.visible.length) return;
    this.visible.length = visibleCount;
    let offset = 0;
    for (const chip of this.visible) {
      chip.pos.toArray(this.rest, offset);
      this.rest[offset + 3] = chip.model + chip.size;
      chip.orientation.toArray(this.rest, offset + 4);
      offset += 8;
    }
    if (offset) gpu.q.writeBuffer(this.fragments, 0, this.rest, 0, offset);
  }

  /** Sorts the visible cases into a detailed near set and a coarse far set and uploads their instances. */
  prepare(gpu: any, view: any, cases: any, mode: string): void {
    this.chips(gpu, view, mode);
    this.sphere.radius = 0.038;
    this.show = mode !== 'title' && cases.slots.length > 0;
    if (!this.show) {
      this.close.length = this.med.length = 0;
      return;
    }
    const reduced = view.values[183] < 1;
    const eye = view.camera.position;
    let closeCount = 0;
    let medCount = 0;
    let changed = this.version !== cases.version;
    this.version = cases.version;
    for (const spentCase of cases.slots) {
      const distanceSquared = spentCase.p.distanceToSquared(eye);
      if (!spentCase.active || distanceSquared > (reduced ? 46 : 135)) continue;
      this.sphere.center = spentCase.p;
      if (view.visible.intersectsSphere(this.sphere)) {
        if (distanceSquared < (reduced ? 5 : 12)) {
          if (this.close[closeCount] !== spentCase) changed = true;
          this.close[closeCount++] = spentCase;
        } else {
          if (this.med[medCount] !== spentCase) changed = true;
          this.med[medCount++] = spentCase;
        }
      }
    }
    if (!changed && this.close.length === closeCount && this.med.length === medCount) return;
    this.close.length = closeCount;
    this.med.length = medCount;
    let offset = 0;
    for (const list of [this.close, this.med])
      for (const spentCase of list) {
        spentCase.p.toArray(this.data, offset);
        this.data[offset + 3] = SPENT_CASE_WEAPON_INDEX[spentCase.weapon] * this.size + spentCase.phase;
        spentCase.q.toArray(this.data, offset + 4);
        offset += 8;
      }
    if (offset) gpu.q.writeBuffer(this.instances, 0, this.data, 0, offset);
  }

  draw(renderPass: GPURenderPassEncoder, view: any, materialBind: GPUBindGroup, stats: any): void {
    if (this.enabled && this.visible.length) {
      renderPass.setPipeline(this.flakes);
      renderPass.setBindGroup(0, view.bind);
      renderPass.setBindGroup(1, this.rock);
      renderPass.draw(this.count, this.visible.length);
      stats.calls++;
      stats.triangles += (this.count * this.visible.length) / 3;
    }
    if (!this.show || (!this.close.length && !this.med.length)) return;
    renderPass.setPipeline(this.pipeline);
    renderPass.setBindGroup(0, view.bind);
    renderPass.setBindGroup(1, this.bind);
    renderPass.setBindGroup(2, materialBind);
    renderPass.setIndexBuffer(this.ib, 'uint16');
    if (this.close.length) {
      renderPass.drawIndexed(this.near, this.close.length);
      stats.calls++;
    }
    if (this.med.length) {
      renderPass.drawIndexed(this.far, this.med.length, this.near, 0, this.close.length);
      stats.calls++;
    }
    stats.triangles += (this.near * this.close.length + this.far * this.med.length) / 3;
  }
}

export const SPALLING_VERTEX_LAYOUT = [
  {
    arrayStride: 24,
    attributes: [
      { shaderLocation: 0, format: 'float32x3', offset: 0 },
      { shaderLocation: 1, format: 'snorm16x2', offset: 12 },
      { shaderLocation: 2, format: 'snorm16x2', offset: 16 },
      { shaderLocation: 3, format: 'uint32', offset: 20 },
    ],
  },
];

/** GPU side of the surface damage decals: blast residue and exposed fractures on walls. */
export class SpallingDamageRenderer extends SurfaceDecalHistory {
  declare bind: GPUBindGroup;
  declare layout: GPUBindGroupLayout;
  declare profiles: GPUTexture;
  declare powder: GPURenderPipeline;
  declare chip: GPURenderPipeline;
  declare buffer: GPUBuffer;
  declare index: GPUBuffer;
  declare show: boolean;
  declare eye: any;
  declare fast: boolean;

  async load(gpu: any, view: any): Promise<void> {
    const layout = (this.layout = gpu.layout('texture', 'texture', 'texture', 'texture', 'texture'));
    const modulePromise = gpu.module(
      'Spalling',
      'diagnostic(off, derivative_uniformity);\n' + framePreludeShader + gbufferShader + surfaceDamageShader,
    );
    const profileBitmap = await gpu.bitmap('materials/spalling.webp');
    this.profiles = gpu.image('Fracture profiles', profileBitmap);
    profileBitmap.close();
    const shaderModule = await modulePromise;
    const baseOptions = { buffers: SPALLING_VERTEX_LAYOUT, depth: 'read', reverse: true, depthBias: 4 };
    const createPipeline = (label: string, fragmentEntry: string, extraOptions: any) =>
      gpu.pipeline(label, shaderModule, [view.layout, layout], 'imprint', fragmentEntry, GBUFFER_TARGET_FORMATS, {
        ...baseOptions,
        ...extraOptions,
      });
    const alphaBlend = {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };
    [this.powder, this.chip] = await Promise.all([
      createPipeline('Blast residue', 'powder', { blend: [alphaBlend], writeMask: [15, 0, 0] }),
      createPipeline('Exposed fracture', 'spall', { writeMask: [15, 15, 0] }),
    ]);
    this.buffer = gpu.createBuffer('Impact receivers', GPUBufferUsage.VERTEX, this.data.byteLength);
    this.index = gpu.createBuffer('Visible damage', GPUBufferUsage.INDEX, this.indices.byteLength);
  }

  prepare(impacts: any, trace: any, gpu: any, view: any, mode: string): void {
    this.show = mode !== 'title';
    if (!this.show) return;
    this.eye = view.camera.position;
    this.fast = view.values[183] < 1;
    this.update(impacts, trace);
    if (this.select(view)) {
      for (const page of this.pages) page.upload(gpu.q, this.buffer, this.data);
      if (this.total) gpu.q.writeBuffer(this.index, 0, this.indices, 0, this.total);
    }
  }

  draw(renderPass: GPURenderPassEncoder, view: any, stats: any): void {
    if (!this.show || !this.total) return;
    renderPass.setBindGroup(0, view.bind);
    renderPass.setBindGroup(1, this.bind);
    stats.triangles += this.total / 3;
    stats.calls += +!!this.soot + +(this.total > this.soot);
    renderPass.setVertexBuffer(0, this.buffer);
    renderPass.setIndexBuffer(this.index, 'uint32');
    if (this.soot) {
      renderPass.setPipeline(this.powder);
      renderPass.drawIndexed(this.soot);
    }
    if (this.total > this.soot) {
      renderPass.setPipeline(this.chip);
      renderPass.drawIndexed(this.total - this.soot, 1, this.soot);
    }
  }
}

export const DROPLET_TEXTURE_SIZE = 512;

/**
 * Generates the tiling 512 x 512 droplet texture ("Water and spray") from a
 * fixed seed: tangent-space slope in RG, thickness in B, coverage in A.
 */
export function generateDropletTexturePixels(): Uint8Array {
  const pixels = new Uint8Array(DROPLET_TEXTURE_SIZE * DROPLET_TEXTURE_SIZE * 4);
  new Uint32Array(pixels.buffer).fill(32896);
  let seed = 638848;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  function stampDroplet(centerX: number, centerY: number, radius: number, stretch: number): void {
    const wobblePhase = random() * 6.283;
    const extentX = Math.ceil(radius + 0.5);
    const extentY = Math.ceil(radius * stretch + 0.5);
    for (let dy = -extentY; dy <= extentY; dy++)
      for (let dx = -extentX; dx <= extentX; dx++) {
        const u = (dx + 0.37) / radius;
        const v = dy / (radius * stretch);
        const distanceSquared = u * u + v * v;
        if (distanceSquared > 1.77) continue;
        const pixel = 4 * ((Math.floor(centerX + dx) & 511) + DROPLET_TEXTURE_SIZE * (Math.floor(centerY + dy) & 511));
        const shaped =
          distanceSquared *
          (1 + 0.122 * Math.sin(5 * Math.atan2(v, u) + wobblePhase) + 0.057 * Math.sin(wobblePhase + v * 12));
        const coverage = Math.min(1, (1 - shaped) * radius * 0.67 + 0.5);
        if (coverage * 255 <= pixels[pixel + 3]) continue;
        const slope = 0.97 * coverage * Math.min(1, radius * 0.48);
        pixels[pixel] = 128 + Math.max(-124, Math.min(124, 111 * slope * u));
        pixels[pixel + 1] = 128 + Math.max(-124, Math.min(124, 111 * slope * v));
        pixels[pixel + 2] = Math.sqrt(Math.max(0, 1 - shaped)) * (radius > 3 ? 234 : 155);
        pixels[pixel + 3] = 255 * coverage;
      }
  }
  for (let drop = 0; drop < 875; drop++) {
    const x = random() * DROPLET_TEXTURE_SIZE;
    const y = random() * DROPLET_TEXTURE_SIZE;
    const radius = 0.53 + Math.pow(random(), 5.22) * 6.45;
    stampDroplet(x, y, radius, 1 + random() ** 3 * 0.96);
    if (radius > 3)
      for (let satellite = 0; satellite < 7; satellite++) {
        const angle = random() * 6.283;
        const distance = radius * (0.83 + 4 * random() ** 2);
        stampDroplet(
          x + Math.cos(angle) * distance,
          y + Math.sin(angle) * distance,
          radius * (0.07 + 0.21 * random()),
          1 + random() * 0.65,
        );
      }
  }
  return pixels;
}
