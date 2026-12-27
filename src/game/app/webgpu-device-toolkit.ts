import textureBlockAnalysisShader from '../shaders/texture-block-analysis.wgsl?raw';
import astcEncoderShader from '../shaders/astc-encoder.wgsl?raw';
import bc7EncoderShader from '../shaders/bc7-encoder.wgsl?raw';
import { decodeTextureBitmap, loadTextureBlob } from '../core/packed-texture-loader-weapon-geometry';
import { t } from '../i18n';

interface BlockMipLevel {
  dim: number;
  offset: number;
  bytesPerRow: number;
  length: number;
  level: number;
  groups: number;
  map?: GPUBindGroup;
}

interface BlockScratch {
  buffer: GPUBuffer;
  mips: BlockMipLevel[];
  texture: GPUTexture;
}

/** Compresses material textures to ASTC or BC7 blocks on the GPU with a compute shader. */
export class MaterialBlockEncoder {
  declare g: GpuToolkit;
  declare layout: GPUBindGroupLayout;
  declare temporary: Map<number, BlockScratch>;
  declare format: string;
  declare pipe: GPUComputePipeline;

  static async create(gpu: GpuToolkit): Promise<MaterialBlockEncoder | null> {
    const hasAstc = gpu.device.features.has('texture-compression-astc');
    if (!hasAstc && !gpu.device.features.has('texture-compression-bc')) return null;
    const encoder = new MaterialBlockEncoder(gpu);
    encoder.format = hasAstc ? 'astc-4x4-unorm' : 'bc7-rgba-unorm';
    const shaderModule = await gpu.module(
      'Material block encoder',
      textureBlockAnalysisShader + '\n' + (hasAstc ? astcEncoderShader : bc7EncoderShader),
    );
    encoder.pipe = await gpu.compute('Fit ' + encoder.format, shaderModule, [encoder.layout], 'encode');
    return encoder;
  }

  constructor(gpu: GpuToolkit) {
    this.g = gpu;
    this.layout = gpu.layout('texture', 'rw');
    this.temporary = new Map();
  }

  /** Creates a square block-compressed texture array with a full mip chain. */
  texture(label: string, size: number, layers: number, srgb?: boolean): GPUTexture {
    return this.g.texture(
      label,
      size,
      size,
      this.format + (srgb ? '-srgb' : ''),
      layers,
      Math.floor(Math.log2(size)) + 1,
      GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    );
  }

  /** Compresses a single-level image (the lighting atlas) into a block texture. */
  atlas(label: string, source: any): GPUTexture {
    const gpu = this.g;
    const { width, height } = source;
    const staging = gpu.texture(
      label + ' staging',
      width,
      height,
      'rgba8unorm',
      1,
      1,
      GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    );
    const compressed = gpu.texture(
      label,
      width,
      height,
      this.format,
      1,
      1,
      GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    );
    const bytesPerRow = Math.ceil(width / 64) * 256;
    const blockBuffer = gpu.createBuffer(
      label + ' blocks',
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      (bytesPerRow * height) / 4,
    );
    gpu.q.copyExternalImageToTexture({ source }, { texture: staging }, [width, height]);
    const commands = gpu.device.createCommandEncoder();
    const computePass = commands.beginComputePass({ label: 'Compress lighting atlas' });
    computePass.setPipeline(this.pipe);
    computePass.setBindGroup(0, gpu.bind(this.layout, staging, blockBuffer));
    computePass.dispatchWorkgroups(Math.ceil(width / 32), Math.ceil(height / 32));
    computePass.end();
    commands.copyBufferToTexture({ buffer: blockBuffer, bytesPerRow }, { texture: compressed }, [
      width,
      height,
    ]);
    gpu.q.submit([commands.finish()]);
    staging.destroy();
    blockBuffer.destroy();
    return compressed;
  }

  /** Returns the cached staging texture and block buffer for one size and colour space. */
  scratch(size: number, srgb: boolean): BlockScratch {
    const key = size * 2 + Number(srgb);
    let entry = this.temporary.get(key);
    if (entry) return entry;
    const gpu = this.g;
    const texture = gpu.device.createTexture({
      label: 'Material staging',
      size: [size, size],
      format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm',
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
      viewFormats: srgb ? ['rgba8unorm'] : [],
      mipLevelCount: Math.floor(Math.log2(size)) + 1,
    });
    let totalBytes = 0;
    const mips: BlockMipLevel[] = [];
    for (let level = 0; level < texture.mipLevelCount; level++) {
      const dim = Math.ceil((size >> level) / 4) * 4;
      const bytesPerRow = Math.ceil(dim / 64) * 256;
      const length = bytesPerRow * (dim / 4);
      mips.push({ dim, offset: totalBytes, bytesPerRow, length, level, groups: Math.ceil(dim / 32) });
      totalBytes += length;
    }
    const buffer = gpu.createBuffer(
      'Material blocks',
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      totalBytes,
    );
    for (const mip of mips) {
      const view = texture.createView({ format: 'rgba8unorm', baseMipLevel: mip.level, mipLevelCount: 1 });
      mip.map = gpu.bind(this.layout, view, { buffer, offset: mip.offset, size: mip.length });
    }
    entry = { buffer, mips, texture };
    this.temporary.set(key, entry);
    return entry;
  }

  /** Uploads an image into one layer of a block texture, building and compressing every mip. */
  upload(target: GPUTexture, layer: number, source: any, flipY: boolean = false, normal: boolean = false): void {
    const size = target.width;
    const gpu = this.g;
    const { texture, buffer, mips } = this.scratch(size, target.format.endsWith('srgb'));
    const commands = gpu.device.createCommandEncoder();
    const fullSource = gpu.uploadBase(texture, 0, source, flipY, normal, commands);
    gpu.generateMips(texture, commands, normal);
    const computePass = commands.beginComputePass({ label: 'Compress material' });
    computePass.setPipeline(this.pipe);
    for (const mip of mips) {
      computePass.setBindGroup(0, mip.map);
      computePass.dispatchWorkgroups(mip.groups, mip.groups);
    }
    computePass.end();
    for (const { dim, offset, bytesPerRow, level } of mips)
      commands.copyBufferToTexture(
        { buffer, offset, bytesPerRow },
        { texture: target, mipLevel: level, origin: [0, 0, layer] },
        [dim, dim],
      );
    gpu.q.submit([commands.finish()]);
    fullSource?.destroy();
  }

  release(): void {
    for (const { texture, buffer } of this.temporary.values()) {
      texture.destroy();
      buffer.destroy();
    }
    this.temporary.clear();
  }
}

/** Samples GPU pass timings with timestamp queries every few frames. */
export class GpuFrameTimer {
  declare device: GPUDevice;
  declare period: number;
  declare enabled: boolean;
  declare details: boolean;
  declare started: boolean;
  declare result: Record<string, number | null>;
  declare capacity: number;
  declare set: GPUQuerySet;
  declare resolve: GPUBuffer;
  declare dest: GPUBuffer;
  declare active: any;
  declare pending: boolean;
  declare names: string[];

  constructor(device: GPUDevice) {
    this.device = device;
    this.period = 13;
    this.enabled = device.features.has('timestamp-query');
    if (this.enabled) {
      this.details = false;
      this.started = false;
      this.result = { total: null };
      this.capacity = this.details ? 96 : 2;
      this.set = device.createQuerySet({ type: 'timestamp', count: this.capacity });
      this.resolve = device.createBuffer({
        size: 8 * this.capacity,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      this.dest = device.createBuffer({
        label: 'Frame timestamps',
        size: 8 * this.capacity,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      });
    }
  }

  begin(frame: number): void {
    this.active = this.enabled && !this.pending && frame % this.period === 2;
    this.started = false;
    if (this.active && this.details) this.names = [];
  }

  /** Timestamp writes for the pass with this label, if the current frame is being measured. */
  stamps(label: string): any {
    if (this.active) {
      if (this.details) {
        const writeIndex = this.names.length * 2;
        if (writeIndex >= this.capacity) return undefined;
        this.names.push(label);
        return { querySet: this.set, beginningOfPassWriteIndex: writeIndex, endOfPassWriteIndex: writeIndex + 1 };
      }
      if (!this.started) {
        this.started = true;
        return { querySet: this.set, beginningOfPassWriteIndex: 0 };
      }
      if (label === 'Lens') return { querySet: this.set, endOfPassWriteIndex: 1 };
    }
  }

  /** Resolves the queries into the readback buffer; returns a function that reads them after submit. */
  end(commands: GPUCommandEncoder): any {
    if (!this.active) return;
    this.active = false;
    const names = this.names;
    const queryCount = this.details ? names.length * 2 : 2;
    commands.resolveQuerySet(this.set, 0, queryCount, this.resolve, 0);
    commands.copyBufferToBuffer(this.resolve, 0, this.dest, 0, 8 * queryCount);
    this.pending = true;
    return async () => {
      try {
        await this.dest.mapAsync(GPUMapMode.READ);
        const times = new BigUint64Array(this.dest.getMappedRange(0, queryCount * 8));
        const timings: Record<string, number> = { total: Number(times[queryCount - 1] - times[0]) * 1e-6 };
        let latestEnd = times[0];
        names?.forEach((name, passIndex) => {
          const start = times[passIndex * 2] > latestEnd ? times[passIndex * 2] : latestEnd;
          const finish = times[passIndex * 2 + 1];
          const milliseconds = Number(finish - start) * 1e-6;
          timings[name] = (timings[name] || 0) + Math.max(0, milliseconds);
          if (finish > latestEnd) latestEnd = finish;
        });
        if (timings.total > 0 && timings.total < 1e3) this.result = timings;
        this.dest.unmap();
      } catch {
        this.enabled = false;
      }
      this.pending = false;
    };
  }
}

export const HDR_COLOR_FORMAT = 'rgba16float';
export const GBUFFER_TARGET_FORMATS = ['rgba8unorm-srgb', 'r32uint', 'r32uint'];
export const SCENE_DEPTH_FORMAT = 'depth32float';
export const SUN_SHADOW_DEPTH_FORMAT = 'depth16unorm';

/** Requests the WebGPU adapter and device and configures the canvas for presentation. */
export async function openWebGpuCanvasTarget(canvas: HTMLCanvasElement, reportError: (message: string) => void): Promise<any> {
  if (!navigator.gpu) throw Error(t('WebGPU needs a current browser and a secure origin such as localhost.'));
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter)
    throw Error(
      navigator.maxTouchPoints > 0
        ? t('WebGPU is unavailable. On iPhone or iPad, use Safari 26 or later on a device with WebGPU support.')
        : t('No WebGPU adapter available. Enable hardware acceleration or try a current Chrome or Safari.'),
    );
  const query = new URLSearchParams(location.search);
  const compressionFeatures = ['texture-compression-bc', 'texture-compression-astc'];
  if (query.has('astc')) compressionFeatures.reverse();
  const requiredFeatures = ['timestamp-query', 'rg11b10ufloat-renderable'].filter((feature) =>
    adapter.features.has(feature),
  );
  const compression = compressionFeatures.find((feature) => adapter.features.has(feature));
  if (compression && !query.has('unpacked')) requiredFeatures.push(compression);
  const device = await adapter.requestDevice({
    label: 'Ligne Morte',
    requiredFeatures: requiredFeatures as GPUFeatureName[],
  });
  const context = canvas.getContext('webgpu');
  if (!context) throw Error(t('Unable to open the WebGPU canvas.'));
  device.onuncapturederror = (event) => reportError(event.error.message);
  device.lost.then((info) => {
    if (info.reason !== 'destroyed') reportError(t('Graphics device lost.') + ' ' + info.message);
  });
  let canvasFormat: any;
  /** Reconfigures the canvas; returns true when extended (HDR) tone mapping was accepted. */
  function configureDisplay(extended: boolean): boolean {
    const configuration: any = {
      device,
      colorSpace: 'srgb',
      alphaMode: 'opaque',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    };
    if (extended && (context as any).getConfiguration)
      try {
        (context as any).configure({ ...configuration, format: HDR_COLOR_FORMAT, toneMapping: { mode: 'extended' } });
        if ((context as any).getConfiguration()?.toneMapping?.mode === 'extended') {
          canvasFormat = HDR_COLOR_FORMAT;
          return true;
        }
      } catch {}
    canvasFormat = navigator.gpu.getPreferredCanvasFormat();
    (context as any).configure({ ...configuration, format: canvasFormat });
    return false;
  }
  configureDisplay(false);
  return {
    device,
    context,
    display: configureDisplay,
    canvas,
    get format() {
      return canvasFormat;
    },
    adapter: adapter.info,
  };
}

/** Thin convenience layer over the WebGPU device: buffers, layouts, pipelines, passes and texture uploads. */
export class GpuToolkit {
  declare compact: boolean;
  declare staging: Map<string, GPUTexture>;
  declare target: any;
  declare device: GPUDevice;
  declare q: GPUQueue;
  declare radiance: string;
  declare timer: GpuFrameTimer;
  declare cache: Map<string, GPUBindGroupLayout>;
  declare linear: GPUSampler;
  declare repeat: GPUSampler;
  declare shadow: GPUSampler;
  declare pyramid: GPUBindGroupLayout;
  declare mipPipes: Record<string, GPURenderPipeline>;
  declare blocks: MaterialBlockEncoder | null;

  constructor(target: any, compact: boolean = false) {
    this.compact = compact;
    this.staging = new Map();
    this.target = target;
    this.device = target.device;
    this.q = this.device.queue;
    this.radiance = this.device.features.has('rg11b10ufloat-renderable') ? 'rg11b10ufloat' : HDR_COLOR_FORMAT;
    this.timer = new GpuFrameTimer(this.device);
    this.cache = new Map();
    const filtering: GPUSamplerDescriptor = { minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear' };
    this.linear = this.device.createSampler(filtering);
    this.repeat = this.device.createSampler({
      ...filtering,
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      maxAnisotropy: 8,
    });
    this.shadow = this.device.createSampler({
      minFilter: 'linear',
      magFilter: 'linear',
      compare: 'less-equal',
    });
  }

  /** Creates a buffer of the given byte size, or one initialised from a typed array. */
  createBuffer(label: string, usage: number, sizeOrData: any): GPUBuffer {
    const buffer = this.device.createBuffer({
      label,
      usage: usage | GPUBufferUsage.COPY_DST,
      size: ((typeof sizeOrData == 'number' ? sizeOrData : sizeOrData.byteLength) + 3) & -4,
      mappedAtCreation: typeof sizeOrData != 'number',
    });
    if (typeof sizeOrData != 'number') {
      new Uint8Array(buffer.getMappedRange()).set(
        new Uint8Array(sizeOrData.buffer, sizeOrData.byteOffset, sizeOrData.byteLength),
      );
      buffer.unmap();
    }
    return buffer;
  }

  /** Builds (and caches) a bind group layout from short binding kinds such as 'ubo' or 'texture:cube'. */
  layout(...kinds: string[]): GPUBindGroupLayout {
    const cacheKey = kinds.join(',');
    if (this.cache.has(cacheKey)) return this.cache.get(cacheKey) as GPUBindGroupLayout;
    const vertexStage = GPUShaderStage.VERTEX;
    const fragmentStage = GPUShaderStage.FRAGMENT;
    const computeStage = GPUShaderStage.COMPUTE;
    const entries = kinds.map((spec, binding) => {
      const [kind, dimension] = spec.split(':');
      const entry: any = { binding, visibility: fragmentStage | computeStage };
      if (kind === 'ubo' || kind === 'storage') {
        entry.visibility |= vertexStage;
        entry.buffer = { type: kind === 'ubo' ? 'uniform' : 'read-only-storage' };
      } else if (kind === 'eyeDepth') {
        entry.visibility = vertexStage | fragmentStage;
        entry.texture = { sampleType: 'depth' };
      } else if (kind === 'rw') {
        entry.visibility = computeStage;
        entry.buffer = { type: 'storage' };
      } else if (kind === 'sheet') {
        entry.visibility = computeStage;
        entry.storageTexture = { format: HDR_COLOR_FORMAT, viewDimension: '2d', access: 'write-only' };
      } else if (kind === 'field') {
        entry.visibility = computeStage;
        entry.storageTexture = { format: HDR_COLOR_FORMAT, viewDimension: '3d', access: 'write-only' };
      } else if (kind === 'visibility') {
        entry.visibility = computeStage;
        entry.storageTexture = {
          format: 'rgba8unorm',
          viewDimension: '2d-array',
          access: 'write-only',
        };
      } else if (kind === 'linear' || kind === 'compare') {
        entry.sampler = { type: kind === 'compare' ? 'comparison' : 'filtering' };
      } else {
        entry.texture = {
          sampleType: kind === 'depth' ? 'depth' : kind === 'uint' ? 'uint' : 'float',
          viewDimension: dimension || '2d',
        };
      }
      return entry;
    });
    const layout = this.device.createBindGroupLayout({ entries });
    this.cache.set(cacheKey, layout);
    return layout;
  }

  bind(layout: GPUBindGroupLayout, ...resources: any[]): GPUBindGroup {
    return this.device.createBindGroup({
      layout,
      entries: resources.map((resource, binding) => ({
        binding,
        resource:
          resource instanceof GPUBuffer
            ? { buffer: resource }
            : resource instanceof GPUTexture
              ? resource.createView()
              : resource,
      })),
    });
  }

  texture(
    label: string,
    width: number,
    height: number,
    format: string = HDR_COLOR_FORMAT,
    depthOrLayers: number = 1,
    mipLevelCount: number = 1,
    usage: number = 0,
    dimension: string = '2d',
  ): GPUTexture {
    return this.device.createTexture({
      label,
      format: format as GPUTextureFormat,
      dimension: dimension as GPUTextureDimension,
      size: [width, height, depthOrLayers],
      mipLevelCount,
      usage: usage || GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  /** Compiles a WGSL module and throws with the offending source lines if it has errors. */
  async module(label: string, code: string): Promise<GPUShaderModule> {
    const shaderModule = this.device.createShaderModule({ label, code });
    const errors = (await shaderModule.getCompilationInfo()).messages.filter(
      (message) => message.type === 'error',
    );
    if (errors.length)
      throw Error(
        label +
          '\n' +
          errors
            .map((message) => message.lineNum + ': ' + message.message + '\n' + code.split('\n')[message.lineNum - 1])
            .join('\n'),
      );
    return shaderModule;
  }

  pipeline(
    label: string,
    shaderModule: GPUShaderModule,
    bindGroupLayouts: GPUBindGroupLayout[],
    vertexEntry: string,
    fragmentEntry: string | null,
    targetFormats: any[],
    options: any = {},
  ): Promise<GPURenderPipeline> {
    const {
      buffers = [],
      depth = false,
      cullMode = 'none',
      blend,
      writeMask,
      depthBias = 0,
      slope = 0,
      constants = {},
    } = options;
    return this.device.createRenderPipelineAsync({
      label,
      layout: this.device.createPipelineLayout({ bindGroupLayouts }),
      vertex: { module: shaderModule, entryPoint: vertexEntry, buffers },
      fragment: fragmentEntry
        ? {
            module: shaderModule,
            entryPoint: fragmentEntry,
            constants,
            targets: targetFormats.map((format, targetIndex) => ({
              format,
              blend: Array.isArray(blend) ? blend[targetIndex] : blend,
              writeMask: writeMask?.[targetIndex] ?? GPUColorWrite.ALL,
            })),
          }
        : undefined,
      primitive: { topology: 'triangle-list', cullMode },
      depthStencil: depth
        ? {
            format: options.depthFormat ?? SCENE_DEPTH_FORMAT,
            depthWriteEnabled: depth !== 'read',
            depthCompare: options.reverse ? 'greater-equal' : 'less-equal',
            depthBias,
            depthBiasSlopeScale: slope,
          }
        : undefined,
    });
  }

  compute(
    label: string,
    shaderModule: GPUShaderModule,
    bindGroupLayouts: GPUBindGroupLayout[],
    entryPoint: string,
  ): Promise<GPUComputePipeline> {
    return this.device.createComputePipelineAsync({
      label,
      layout: this.device.createPipelineLayout({ bindGroupLayouts }),
      compute: { module: shaderModule, entryPoint },
    });
  }

  /** Begins a render pass over the given colour targets (textures or views). */
  pass(
    commands: GPUCommandEncoder,
    label: string,
    colorTargets: any[],
    depthTarget: any = null,
    load: boolean = false,
    clearValue: number[] = [0, 0, 0, 0],
    depthClearValue: number = 1,
  ): GPURenderPassEncoder {
    const colorAttachments: any[] = colorTargets.map((target) => ({
      view: target instanceof GPUTexture ? target.createView() : target,
      loadOp: load ? 'load' : 'clear',
      storeOp: 'store',
      clearValue,
    }));
    const depthStencilAttachment: any = depthTarget
      ? {
          view: depthTarget instanceof GPUTexture ? depthTarget.createView() : depthTarget,
          depthLoadOp: load ? 'load' : 'clear',
          depthClearValue,
          depthStoreOp: 'store',
        }
      : undefined;
    return commands.beginRenderPass({
      label,
      timestampWrites: this.timer.stamps(label),
      colorAttachments,
      depthStencilAttachment,
    });
  }

  /** Draws one full-screen triangle into the target with the given pipeline and bind groups. */
  fullscreen(
    commands: GPUCommandEncoder,
    label: string,
    target: any,
    pipeline: GPURenderPipeline,
    ...bindGroups: GPUBindGroup[]
  ): void {
    const renderPass = this.pass(commands, label, Array.isArray(target) ? target : [target]);
    renderPass.setPipeline(pipeline);
    bindGroups.forEach((group, groupIndex) => renderPass.setBindGroup(groupIndex, group));
    renderPass.draw(3);
    renderPass.end();
  }

  /** Prepares the mip downsampling pipelines and, when supported, the block encoder. */
  async initMips(): Promise<void> {
    const blockEncoder = MaterialBlockEncoder.create(this);
    const pyramidModule = await this.module(
      'Texture pyramid',
        `
      @group(0) @binding(0) var src:texture_2d<f32>;
      @group(0) @binding(1) var ss:sampler;
      @vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
        return vec4f(vec2f(f32((i<<1u)&2u),f32(i&2u))*2-1,0,1);
      }
      @fragment fn fs(@builtin(position) pixel:vec4f)->@location(0) vec4f {
        return textureSampleLevel(src,ss,pixel.xy*2/vec2f(textureDimensions(src)),0);
      }
      // Recover the missing variance of the tangent normals as the
      // footprint grows. The stored gradient is half the signed slope.
      // Keep height or metal coverage in alpha throughout the pyramid.
      @fragment fn variance(@builtin(position) pixel:vec4f)->@location(0) vec4f {
        let q=vec2i(pixel.xy)*2;
        let a=textureLoad(src,q,0);
        let b=textureLoad(src,q+vec2i(1,0),0);
        let c=textureLoad(src,q+vec2i(0,1),0);
        let d=textureLoad(src,q+vec2i(1,1),0);
        let m=(a+b+c+d)*.25;
        let u=a.xy-m.xy;
        let v=b.xy-m.xy;
        let w=c.xy-m.xy;
        let x=d.xy-m.xy;
        let slope=dot(u,u)+dot(v,v)+dot(w,w)+dot(x,x);
        let rough=vec4f(a.z,b.z,c.z,d.z);
        let alpha=rough*rough;
        let lobe=dot(alpha,alpha)*.25+min(.041,.20*slope);
        return vec4f(m.xy,sqrt(sqrt(lobe)),m.w);
      }`,
    );
    this.pyramid = this.layout('texture', 'linear');
    this.mipPipes = {};
    await Promise.all(
      ['rgba8unorm-srgb', 'rgba8unorm'].map(async (format) => {
        this.mipPipes[format] = await this.pipeline(
          'Downsample ' + format,
          pyramidModule,
          [this.pyramid],
          'vs',
          'fs',
          [format],
        );
      }),
    );
    this.mipPipes.normal = await this.pipeline(
      'Filter normal variance',
      pyramidModule,
      [this.pyramid],
      'vs',
      'variance',
      ['rgba8unorm'],
    );
    this.blocks = await blockEncoder;
  }

  /** Fills every mip of every layer by repeated downsampling (variance-preserving for normal maps). */
  generateMips(texture: GPUTexture, commands?: GPUCommandEncoder | null, normal: boolean = false): void {
    const encoder = commands || this.device.createCommandEncoder();
    for (let layer = 0; layer < texture.depthOrArrayLayers; layer++) {
      const mipView = (level: number) =>
        texture.createView({
          dimension: '2d',
          baseMipLevel: level,
          mipLevelCount: 1,
          baseArrayLayer: layer,
          arrayLayerCount: 1,
        });
      let previous = mipView(0);
      for (let level = 1; level < texture.mipLevelCount; level++) {
        const current = mipView(level);
        const bindGroup = this.bind(this.pyramid, previous, this.linear);
        this.fullscreen(encoder, 'Downsample', current, this.mipPipes[normal ? 'normal' : texture.format], bindGroup);
        previous = current;
      }
    }
    if (!commands) this.q.submit([encoder.finish()]);
  }

  async bitmap(path: string): Promise<any> {
    const response = await loadTextureBlob('./' + path);
    return decodeTextureBitmap(response as Blob);
  }

  /**
   * Writes the top mip of one layer from pixels or an image. A source twice the
   * texture's size is halved through a staging texture, which is returned when
   * the caller owns the command encoder and must destroy it after submitting.
   */
  uploadBase(
    texture: GPUTexture,
    layer: number,
    source: any,
    flipY?: boolean,
    normal?: boolean,
    commands?: GPUCommandEncoder,
  ): GPUTexture | undefined {
    const { width, height, format } = texture;
    const destination = { texture, origin: [0, 0, layer] };
    if (source instanceof Uint32Array) {
      this.q.writeTexture(destination, source as any, { bytesPerRow: width * 4 }, [width, height]);
      return;
    }
    const external = { source, flipY };
    if (source.width === width && source.height === height) {
      this.q.copyExternalImageToTexture(external, destination, [width, height]);
      return;
    }
    if (source.width !== width * 2 || source.height !== height * 2)
      throw Error(t('Mismatched texture dimensions for {texture}', { texture: texture.label }));
    const encoder = commands || this.device.createCommandEncoder();
    const reusable = source.width === 2048;
    const fullSource =
      (reusable && this.staging.get(format)) ||
      this.texture(
        'Full source',
        width * 2,
        height * 2,
        format,
        1,
        1,
        GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
      );
    if (reusable) this.staging.set(format, fullSource);
    this.q.copyExternalImageToTexture(external, { texture: fullSource }, [width * 2, height * 2]);
    const layerView = texture.createView({
      dimension: '2d',
      baseArrayLayer: layer,
      arrayLayerCount: 1,
      mipLevelCount: 1,
    });
    this.fullscreen(
      encoder,
      'First mobile mip',
      layerView,
      this.mipPipes[normal ? 'normal' : format],
      this.bind(this.pyramid, fullSource, this.linear),
    );
    if (!commands) this.q.submit([encoder.finish()]);
    if (!reusable) {
      if (commands) return fullSource;
      fullSource.destroy();
    }
  }

  releaseStaging(): void {
    for (const texture of this.staging.values()) texture.destroy();
    this.staging.clear();
  }

  /** Creates a texture from an image, block-compressed when it is a large enough power-of-two square. */
  image(label: string, source: any, srgb: boolean = false, flipY: boolean = false, mips: boolean = true): GPUTexture {
    const halve =
      this.compact &&
      mips &&
      source.width === source.height &&
      source.width >= 2048 &&
      (source.width & (source.width - 1)) === 0;
    const width = halve ? source.width / 2 : source.width;
    const height = halve ? width : source.height;
    if (this.blocks && mips && width === height && width >= 512 && (width & (width - 1)) === 0) {
      const compressed = this.blocks.texture(label, width, 1, srgb);
      this.blocks.upload(compressed, 0, source, flipY);
      return compressed;
    }
    const texture = this.texture(
      label,
      width,
      height,
      srgb ? 'rgba8unorm-srgb' : 'rgba8unorm',
      1,
      mips ? Math.floor(Math.log2(Math.max(width, height))) + 1 : 1,
      GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
    );
    this.uploadBase(texture, 0, source, flipY, false);
    if (mips) this.generateMips(texture);
    return texture;
  }

  /**
   * Loads every material of one size into a texture array (albedo, or
   * normal/roughness when `normalRoughness` is set), a few downloads at a time.
   */
  async array(
    materials: any[],
    size: number,
    normalRoughness: boolean,
    onProgress?: () => void,
    halve: boolean = false,
  ): Promise<GPUTexture> {
    const matching = materials.filter((material) => material.size === size);
    const layerSize = halve ? size / 2 : size;
    const label = (normalRoughness ? 'Roughness ' : 'Albedo ') + layerSize;
    const useBlocks = this.blocks && matching.length > 0;
    const texture = useBlocks
      ? (this.blocks as MaterialBlockEncoder).texture(label, layerSize, matching.length, !normalRoughness)
      : this.texture(
          label,
          layerSize,
          layerSize,
          normalRoughness ? 'rgba8unorm' : 'rgba8unorm-srgb',
          matching.length,
          Math.floor(Math.log2(layerSize)) + 1,
          GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
        );
    let flatPixels: Uint32Array | undefined;
    const queue = matching.slice();
    await Promise.all(
      Array.from({ length: this.compact ? 2 : 5 }, async () => {
        while (queue.length) {
          const material = queue.shift();
          if (normalRoughness && !material.nr) {
            flatPixels ??= new Uint32Array(layerSize * layerSize).fill(4288643200);
            if (useBlocks) (this.blocks as MaterialBlockEncoder).upload(texture, material.id, flatPixels, false, normalRoughness);
            else
              this.q.writeTexture(
                { texture, origin: [0, 0, material.id] },
                flatPixels as any,
                { bytesPerRow: layerSize * 4 },
                [layerSize, layerSize, 1],
              );
          } else {
            const bitmap = await this.bitmap(
              'materials/' + material.key + (normalRoughness ? '-nr' : '') + '.webp',
            );
            if (useBlocks) (this.blocks as MaterialBlockEncoder).upload(texture, material.id, bitmap, false, normalRoughness);
            else this.uploadBase(texture, material.id, bitmap, false, normalRoughness);
            bitmap.close();
          }
          onProgress?.();
        }
      }),
    );
    if (!useBlocks) this.generateMips(texture, null, normalRoughness);
    return texture;
  }
}
