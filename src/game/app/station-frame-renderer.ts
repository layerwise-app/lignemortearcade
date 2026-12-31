import capsuleStructShader from '../shaders/capsule-struct.wgsl?raw';
import lightSourcesShader from '../shaders/light-sources.wgsl?raw';
import { GBUFFER_TARGET_FORMATS, GpuToolkit, HDR_COLOR_FORMAT, SCENE_DEPTH_FORMAT, SUN_SHADOW_DEPTH_FORMAT, openWebGpuCanvasTarget } from './webgpu-device-toolkit';
import { buildStationLightGrid, fetchGameAsset, fetchTransportBinary } from './station-transport-geometry-loader';
import { BrokenLightBinFilter, qualityTierSettingsForViewport, usesTouchResolutionBudget } from './render-quality-governor';
import { FrameUniformState } from './frame-uniform-state';
import { STATION_SHADED_VERTEX_LAYOUT, StationSceneRenderer } from './station-scene-renderer';
import { clearTexturePackDownloads, detectWebpAlphaMode, startBitmapWorkerPool } from '../core/packed-texture-loader-weapon-geometry';
import { prepareRoofCoverageReadback } from './pass-visibility-masks-culling';
import { ImpactAtmosphereParticles } from './impact-atmosphere-particle-stream';
import { BounceLightTracer } from './bounce-light-tracer';
import { LOCAL_LIGHT_SLOTS } from './local-light-selector';
import { STATION_FLOOR_ELLIPSE_ZONES } from '../core/station-layout-collision';
import { BulletMarkBins, ContactShadowBodies, LightProbeField } from './light-field-contact-grids';
import { guessStationLightSourceRadius } from '../core/train-glass-station-fire';
import { loadReflectionProbeArray } from './reflection-probes-water-splashes';
import framePreludeShader from '../shaders/frame-prelude.wgsl?raw';
import exposureAdaptShader from '../shaders/exposure-adapt.wgsl?raw';
import reflectedFieldShader from '../shaders/reflected-field.wgsl?raw';
import laminateSamplingShader from '../shaders/laminate-sampling.wgsl?raw';
import laminatedGlassShader from '../shaders/laminated-glass.wgsl?raw';
import materialStructShader from '../shaders/material-struct.wgsl?raw';
import secondaryBvhShader from '../shaders/secondary-bvh.wgsl?raw';
import signalShadowShader from '../shaders/signal-shadow.wgsl?raw';
import silhouetteShadowShader from '../shaders/silhouette-shadow.wgsl?raw';
import airVolumeAccumulateShader from '../shaders/air-volume-accumulate.wgsl?raw';
import gbufferShader from '../shaders/gbuffer.wgsl?raw';
import breachViewShader from '../shaders/breach-view.wgsl?raw';
import deferredLightingShader from '../shaders/deferred-lighting.wgsl?raw';
import ambientOcclusionShader from '../shaders/ambient-occlusion.wgsl?raw';
import compositeShader from '../shaders/composite.wgsl?raw';
import temporalUpscaleShader from '../shaders/temporal-upscale.wgsl?raw';
import bloomDownUpShader from '../shaders/bloom-down-up.wgsl?raw';
import lensFilmCoverShader from '../shaders/lens-film-cover.wgsl?raw';
import { updateReticleLineWidths } from '../core/weapon-optics-viewmodel-assembly';
import { upscaledRenderSize } from './title-flyby-jitter';

/** Render settings read by the frame renderer each frame. */
interface FrameRenderOptions {
  temporal?: any;
  debug?: any;
  motion?: any;
  caseMotion?: any;
  particles?: any;
  fog?: number;
  hdr?: any;
  [key: string]: any;
}

/** Pixels of the presented frame, read back from the GPU. */
interface FrameReadback {
  data: Uint8Array;
  width: number;
  height: number;
  format: GPUTextureFormat;
}

/** Shared shader source for volumetric air: silhouette shadows plus the air lighting library. */
export const AIR_LIGHTING_SHADER_PRELUDE = capsuleStructShader + lightSourcesShader;


/**
 * In `transport/station.json` each texture layer names its material under
 * `material`. The game reads it as `key`; the file avoids that word because
 * publish-time secret scanners mistake `"key": "<long name>"` for an API key.
 */
function restoreStationLayerKeys(stationData: any): any {
  stationData.layers = stationData.layers.map(({ material, ...layer }: any) => ({ key: material, ...layer }));
  return stationData;
}

/**
 * Creates the GPU device wrapper, loads the station and every pipeline, and
 * returns the ready frame renderer. `reportProgress` receives 0..1.
 */
export async function createStationFrameRenderer(
  canvas: any,
  reportProgress: (fraction: number) => void,
  deviceOptions: any,
  resolutionSetting: any,
): Promise<StationFrameRenderer> {
  const [context, stationData] = await Promise.all([
    openWebGpuCanvasTarget(canvas, deviceOptions),
    fetchGameAsset('transport/station.json')
      .then((response: Response) => response.json())
      .then(restoreStationLayerKeys),
  ]);
  const gpu = new GpuToolkit(context, usesTouchResolutionBudget(resolutionSetting));
  const frame = new FrameUniformState(gpu, stationData);
  const objects = new StationSceneRenderer(gpu, frame);
  const renderer = new StationFrameRenderer(gpu, frame, objects);
  await Promise.all([gpu.initMips(), detectWebpAlphaMode(gpu.device)]);
  reportProgress(0.05);
  const endTextureLoading = startBitmapWorkerPool(gpu.compact);
  try {
    await Promise.all([
      objects.load((fraction: number) => reportProgress(0.05 + 0.76 * fraction)),
      renderer.setup(),
      renderer.effects.setup(),
      gpu.bitmap('materials/lamination.webp').then((bitmap: ImageBitmap) => {
        renderer.laminate = gpu.image('Triplex breakage', bitmap);
        bitmap.close();
      }),
      renderer.transport(),
      prepareRoofCoverageReadback(gpu, renderer.shadowMaps.sun, frame).then((bakeRoof: any) => {
        renderer.roof = bakeRoof;
      }),
    ]);
  } finally {
    endTextureLoading();
    clearTexturePackDownloads();
  }
  gpu.blocks?.release();
  gpu.releaseStaging();
  renderer.signalBind = gpu.bind(renderer.signalLayout, renderer.signalMap);
  renderer.bindLighting();
  renderer.setupPanes();
  renderer.rays.bind(renderer);
  reportProgress(0.91);
  await context.device.queue.onSubmittedWorkDone();
  return renderer;
}

/**
 * Owns the per-frame render graph: shadow and light buffers, the G-buffer,
 * volumetric air, reflections, temporal integration, bloom, exposure and the
 * final lens pass.
 */
export class StationFrameRenderer {
  declare gpu: any;
  declare frame: any;
  declare objects: any;
  declare scene: any;
  declare effects: any;
  declare rays: any;
  declare target: any;
  declare canvas: HTMLCanvasElement;
  declare frameImages: GPUTexture[];
  declare sources: GPUBindGroupLayout;
  declare smokeLayout: GPUBindGroupLayout;
  declare silhouettes: GPUTexture;
  declare signalLayout: GPUBindGroupLayout;
  declare signalMap: GPUTexture;
  declare signalBind: GPUBindGroup;
  declare gbuffer: GPUBindGroupLayout;
  declare fogTarget: GPUBindGroupLayout;
  declare openings: GPUBuffer;
  declare resolve: GPUBindGroupLayout;
  declare glassLayout: GPUBindGroupLayout;
  declare temporal: GPUBindGroupLayout;
  declare pyramid: GPUBindGroupLayout;
  declare meter: GPUBindGroupLayout;
  declare lens: GPUBindGroupLayout;
  declare caseMotion: GPUBuffer;
  declare exposure: GPUBuffer;
  declare shadowMaps: Record<string, any>;
  declare flip: number;
  declare stats: any;
  declare contacts: any;
  declare circuits: any;
  declare bulbs: Float32Array;
  declare lightBuffer: GPUBuffer;
  declare radiance: any;
  declare visibility: GPUTexture;
  declare liveGrid: any;
  declare lightGrid: GPUBuffer;
  declare casters: GPUBuffer;
  declare smokeMap: GPUBindGroup;
  declare lighting: GPUBindGroup;
  declare laminate: any;
  declare roof: any;
  declare shade: GPURenderPipeline;
  declare air: GPURenderPipeline;
  declare ssr: GPURenderPipeline;
  declare taa: GPURenderPipeline;
  declare down: GPURenderPipeline;
  declare up: GPURenderPipeline;
  declare sdr: GPURenderPipeline;
  declare hdr: GPURenderPipeline;
  declare adapt: GPUComputePipeline;
  declare triplex: GPURenderPipeline;
  declare signalShadow: GPUComputePipeline;
  declare integrate: GPUComputePipeline;
  declare silhouetteShadow: GPUComputePipeline;
  declare cover: GPURenderPipeline;
  declare holes: any;
  declare glazing: GPUBindGroup;
  declare size: any;
  declare dust: GPUTexture | undefined;
  declare coverReady: boolean;
  declare fogMap: GPUBindGroup;
  declare images: any;
  declare gMap: GPUBindGroup;
  declare resMap: GPUBindGroup;
  declare historyMap: GPUBindGroup[] | null;
  declare scales: GPUTexture[];
  declare combined: GPUTexture[];
  declare pyramidMaps: GPUBindGroup[];
  declare upMaps: GPUBindGroup[];
  declare temporalOn: boolean | null;
  declare meterMap: GPUBindGroup;
  declare downMaps: GPUBindGroup[][];
  declare finalMaps: GPUBindGroup[];
  declare powerRevision: any;
  declare crateRevision: number;
  declare daylight: any;
  declare shutterActive: any;

  constructor(gpu: any, frame: any, objects: any) {
    Object.assign(this, { gpu: gpu, frame: frame, objects: objects, scene: frame.scene });
    this.effects = new ImpactAtmosphereParticles(gpu, frame);
    this.rays = frame.rays = new BounceLightTracer(gpu, frame, objects);
    this.target = gpu.target;
    this.canvas = this.target.canvas;
    this.frameImages = [];
    this.sources = gpu.layout(
      'depth',
      'depth',
      'depth',
      'texture:2d-array',
      'texture:3d',
      'storage',
      'storage',
      'storage',
      'depth',
      'depth',
      'texture:3d',
      'texture:2d-array',
      'depth',
      'texture:3d',
      'texture:2d-array',
    );
    this.smokeLayout = gpu.layout('storage', 'visibility');
    this.silhouettes = gpu.texture(
      'Volumetric silhouettes',
      96,
      96,
      'rgba8unorm',
      LOCAL_LIGHT_SLOTS,
      1,
      GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
    );
    this.signalLayout = gpu.layout('visibility');
    this.signalMap = gpu.texture(
      'Signal visibility',
      128,
      128,
      'rgba8unorm',
      3,
      1,
      GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
    );
    this.gbuffer = gpu.layout('depth', 'texture', 'uint', 'uint');
    this.fogTarget = gpu.layout('field', 'ubo');
    const skylightEllipses = STATION_FLOOR_ELLIPSE_ZONES.flatMap(({ x: centerX, z: centerZ, rx: radiusX, rz: radiusZ }: any) => [
      centerX,
      centerZ,
      1 / (1.26 * radiusX),
      1 / (1.26 * radiusZ),
    ]);
    this.openings = gpu.createBuffer('Skylights', GPUBufferUsage.UNIFORM, new Float32Array(skylightEllipses));
    this.resolve = gpu.layout(
      'depth',
      'texture',
      'uint',
      'texture',
      'texture:3d',
      'texture',
      'texture:2d-array',
      'texture',
      'texture',
    );
    this.glassLayout = gpu.layout('texture:2d-array', 'texture', 'storage');
    this.temporal = gpu.layout('texture', 'texture', 'depth', 'uint', 'uint');
    this.pyramid = gpu.layout('texture', 'texture');
    this.meter = gpu.layout('texture', 'rw');
    this.lens = gpu.layout('texture', 'texture', 'storage', 'ubo', 'uint', 'texture');
    this.caseMotion = gpu.createBuffer('Ejection and sensor scan', GPUBufferUsage.UNIFORM, frame.sensor.uniform);
    this.exposure = gpu.createBuffer(
      'Exposure',
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      new Float32Array([1, 0, 0, 0, 0, 0, 0, 0]),
    );
    this.shadowMaps = {
      sun: gpu.texture('Sun atlas', 4096, 4096, SUN_SHADOW_DEPTH_FORMAT),
      hand: gpu.texture('Equipment', 768, 768, SUN_SHADOW_DEPTH_FORMAT),
      key: gpu.texture('Glove key', 512, 512, SUN_SHADOW_DEPTH_FORMAT),
    };
    this.flip = 0;
    this.stats = {};
    this.contacts = new ContactShadowBodies();
  }

  /** Loads the baked light transport data and creates the luminaire buffers. */
  async transport(): Promise<void> {
    const { gpu: gpu, scene: scene } = this;
    const circuits = (this.circuits = new LightProbeField(gpu, scene.probes.dims));
    this.bulbs = new Float32Array((scene.lights.length + 1) * 16);
    this.bulbs.set(
      scene.lights.flatMap((light: any) => [
        ...light.p,
        light.radius,
        ...light.rgb,
        light.size,
        ...light.axis,
        light.style,
        guessStationLightSourceRadius(light),
        0,
        0,
        0,
      ]),
    );
    const lightBuffer = (this.lightBuffer = gpu.createBuffer('Luminaires', GPUBufferUsage.STORAGE, this.bulbs));
    const [shadowBytes, radiance] = await Promise.all([
      fetchTransportBinary('shadows'),
      loadReflectionProbeArray(gpu),
      circuits.load(lightBuffer, this.frame.flames.list),
    ]);
    this.radiance = radiance;
    const usage = GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING;
    const visibility = (this.visibility = gpu.texture(
      'Static source visibility',
      scene.occSize,
      scene.occSize,
      'r8unorm',
      scene.lights.length,
      1,
      usage,
    ));
    gpu.q.writeTexture({ texture: visibility }, shadowBytes, { bytesPerRow: scene.occSize, rowsPerImage: scene.occSize }, [
      scene.occSize,
      scene.occSize,
      scene.lights.length,
    ]);
    this.liveGrid = new BrokenLightBinFilter(buildStationLightGrid(scene.lights), scene.lights.length);
    this.lightGrid = gpu.createBuffer('Grid', GPUBufferUsage.STORAGE, this.liveGrid.base);
  }

  /** Creates the shadow caster buffer (character poses followed by the rolling stock BVH). */
  bindLighting(): void {
    const gpu = this.gpu;
    const rolling = this.objects.rolling;
    const contactBytes = this.contacts.data.byteLength;
    this.casters = gpu.createBuffer(
      'Poses and rolling stock',
      GPUBufferUsage.STORAGE,
      contactBytes + rolling.forest.byteLength,
    );
    gpu.q.writeBuffer(this.casters, contactBytes, rolling.forest);
    rolling.forest = null;
    this.smokeMap = gpu.bind(this.smokeLayout, this.casters, this.silhouettes);
  }

  /** (Re)creates the dynamic shadow maps at the given size and rebinds the light sources. */
  shadowSize(shadowResolution: number): void {
    const maps = this.shadowMaps;
    if (maps.actors?.width === shadowResolution) return;
    const { gpu: gpu, lightGrid: lightGrid, lightBuffer: lightBuffer, visibility: visibility } = this;
    const { main: mainCircuit, reserve: reserveCircuit } = this.circuits;
    maps.headlamps?.destroy();
    maps.torch?.destroy();
    maps.actors?.destroy();
    maps.headlamps = gpu.texture('Headlight shadows', shadowResolution, shadowResolution / 2, SCENE_DEPTH_FORMAT);
    maps.actors = gpu.texture('Characters', shadowResolution, shadowResolution, SUN_SHADOW_DEPTH_FORMAT);
    maps.torch = gpu.texture('Torch', shadowResolution, shadowResolution, SCENE_DEPTH_FORMAT);
    const { sun: sun, actors: actors, torch: torch, hand: hand, key: key, headlamps: headlamps } = maps;
    this.lighting = gpu.bind(
      this.sources,
      sun,
      actors,
      torch,
      visibility,
      mainCircuit,
      lightBuffer,
      lightGrid,
      this.casters,
      hand,
      key,
      reserveCircuit,
      this.signalMap,
      headlamps,
      this.rays.volume,
      this.silhouettes,
    );
  }

  /** Compiles every pipeline of the frame graph. */
  async setup(): Promise<void> {
    const gpu = this.gpu;
    const frameLayout = this.frame.layout;
    const fullscreenPipeline = async (
      label: string,
      shaderSource: string,
      layouts: GPUBindGroupLayout[],
      entryPoint: string,
      formats: any[] = [HDR_COLOR_FORMAT],
    ) => {
      const shaderModule = await gpu.module(
        label,
        `diagnostic(off, derivative_uniformity);
` +
          framePreludeShader +
          shaderSource,
      );
      return gpu.pipeline(label, shaderModule, [frameLayout, ...layouts], 'fullscreen', entryPoint, formats);
    };
    const adaptationPipeline = async () =>
      gpu.compute(
        'Meter luminance',
        await gpu.module('Adaptation', framePreludeShader + exposureAdaptShader),
        [frameLayout, this.meter],
        'adapt',
      );
    const lightingLayouts = [this.sources, this.gbuffer];
    const triplexPipeline = async () => {
      const shaderModule = await gpu.module(
        'Windscreens',
        `diagnostic(off, derivative_uniformity);
` +
          framePreludeShader +
          reflectedFieldShader +
          laminateSamplingShader +
          laminatedGlassShader,
      );
      const premultiplied = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
      return gpu.pipeline(
        'Triplex',
        shaderModule,
        [frameLayout, this.resolve, this.glassLayout],
        'laminated',
        'triplex',
        [HDR_COLOR_FORMAT],
        {
          buffers: STATION_SHADED_VERTEX_LAYOUT,
          blend: { color: premultiplied, alpha: premultiplied },
          writeMask: [7],
        },
      );
    };
    const signalShadowPipeline = async () =>
      gpu.compute(
        'Flares',
        await gpu.module('Station BVH', framePreludeShader + materialStructShader + secondaryBvhShader + signalShadowShader),
        [frameLayout, this.objects.stoneLayout, this.rays.geometry, this.signalLayout],
        'signalShadow',
      );
    const silhouettePipeline = async () =>
      gpu.compute(
        'Silhouettes',
        await gpu.module('Air occlusion', framePreludeShader + capsuleStructShader + silhouetteShadowShader),
        [frameLayout, this.smokeLayout],
        'silhouetteShadow',
      );
    const airPipeline = async () =>
      gpu.compute(
        'Integrate air',
        await gpu.module('Atmosphere', framePreludeShader + AIR_LIGHTING_SHADER_PRELUDE + airVolumeAccumulateShader),
        [frameLayout, this.sources, this.fogTarget],
        'accumulate',
      );
    const pipelines = await Promise.all([
      fullscreenPipeline(
        'Local & distant light',
        gbufferShader + AIR_LIGHTING_SHADER_PRELUDE + breachViewShader + deferredLightingShader,
        lightingLayouts,
        'lighting',
        [gpu.radiance],
      ),
      fullscreenPipeline('Local occlusion', AIR_LIGHTING_SHADER_PRELUDE + ambientOcclusionShader, lightingLayouts, 'ambientOcclusion', ['rg16float']),
      fullscreenPipeline('Reflections and fog', reflectedFieldShader + compositeShader, [this.resolve], 'composite'),
      fullscreenPipeline('Temporal integration', temporalUpscaleShader, [this.temporal], 'temporal'),
      fullscreenPipeline('Diffusion', bloomDownUpShader, [this.pyramid], 'down', [gpu.radiance]),
      fullscreenPipeline('Halation', bloomDownUpShader, [this.pyramid], 'up', [gpu.radiance]),
      fullscreenPipeline('SDR', lensFilmCoverShader, [this.lens], 'lens', [this.target.format]),
      fullscreenPipeline('Extended range', lensFilmCoverShader, [this.lens], 'lens'),
      adaptationPipeline(),
      triplexPipeline(),
      signalShadowPipeline(),
      airPipeline(),
      silhouettePipeline(),
      fullscreenPipeline('Camera cover', lensFilmCoverShader, [], 'cover', ['rg8unorm']),
      this.rays.setup(),
      this.objects.rolling.panePipeline(
        `diagnostic(off, derivative_uniformity);
` +
          framePreludeShader +
          reflectedFieldShader +
          laminateSamplingShader,
        this.resolve,
      ),
    ]);
    [
      this.shade,
      this.air,
      this.ssr,
      this.taa,
      this.down,
      this.up,
      this.sdr,
      this.hdr,
      this.adapt,
      this.triplex,
      this.signalShadow,
      this.integrate,
      this.silhouetteShadow,
      this.cover,
    ] = pipelines;
  }

  /** Binds the laminated glass resources (dirt array, breakage pattern, bullet holes). */
  setupPanes(): void {
    const { gpu: gpu, objects: objects } = this;
    this.holes = new BulletMarkBins(gpu);
    const dirtView = objects.dirt.createView({ dimension: '2d-array' });
    this.glazing = gpu.bind(this.glassLayout, dirtView, this.laminate, this.holes.buffer);
    objects.rolling.setupPanes(dirtView, this.laminate);
  }

  /** Draws the train windows, then the station's static glass panes. */
  drawPanes(pass: GPURenderPassEncoder): void {
    const { gpu: gpu, objects: objects } = this;
    objects.rolling.drawPanes(pass, objects.stats);
    if (!!objects.panes.length) {
      this.holes.staticPanes(gpu, objects.trace);
      pass.setPipeline(this.triplex);
      pass.setBindGroup(2, this.glazing);
      pass.setVertexBuffer(0, objects.vertex);
      pass.setVertexBuffer(1, objects.surface);
      pass.setIndexBuffer(objects.index, 'uint32');
      for (const pane of objects.panes) {
        pass.drawIndexed(pane.count, 1, pane.start);
        objects.stats.calls++;
        objects.stats.triangles += pane.count / 3;
      }
    }
  }

  reset(): void {
    this.objects.reset();
    this.frame.cover.clear();
    this.frame.fixtures.clear();
    this.frame.crateLamps.reset();
    this.frame.smoke.reset();
    this.frame.burst = null;
    this.frame.wakes.length = 0;
    this.frame.puddles.last = null;
    this.frame.outage = 0;
    this.frame.titleTime = 0;
    this.frame.history = false;
    this.gpu.q.writeBuffer(this.exposure, 0, new Float32Array([1, 0, 0, -1, 0, 0, 0, 0]));
    this.effects?.reset();
  }

  /**
   * Sizes the canvas and every frame image. `overscan` enlarges the internal
   * frame around the output; `lightingTier` selects the quality of the
   * lighting buffers.
   */
  resize(
    outWidth: number,
    outHeight: number,
    overscan: number = 1,
    detail: boolean = true,
    lightingTier: number = detail ? 3 : 0,
  ): void {
    const maxDimension = this.gpu.device.limits.maxTextureDimension2D;
    outWidth = Math.max(16, Math.min(maxDimension, Math.round(outWidth)));
    outHeight = Math.max(16, Math.min(maxDimension, Math.round(outHeight)));
    const withOverscan = (length: number) =>
      Math.max(16, Math.min(maxDimension, length + 2 * Math.round(((overscan - 1) * length) / 2)));
    const width = withOverscan(outWidth);
    const height = withOverscan(outHeight);
    if (
      this.size &&
      this.size.width === width &&
      this.size.height === height &&
      this.size.outWidth === outWidth &&
      this.size.outHeight === outHeight &&
      this.size.detail === detail &&
      this.size.lighting === lightingTier
    )
      return;
    if (this.canvas.width !== outWidth) this.canvas.width = outWidth;
    if (this.canvas.height !== outHeight) this.canvas.height = outHeight;
    if (this.size?.height !== height) updateReticleLineWidths(this.objects.weapon.root, height);
    const plan = qualityTierSettingsForViewport(width, height, lightingTier);
    this.size = {
      outWidth: outWidth,
      outHeight: outHeight,
      width: width,
      height: height,
      detail: detail,
      lighting: lightingTier,
    };
    this.frame.history = false;
    const gpu = this.gpu;
    if (this.dust?.width !== outWidth || this.dust?.height !== outHeight) {
      this.dust?.destroy();
      this.dust = gpu.texture('Cover grime', outWidth, outHeight, 'rg8unorm');
      this.coverReady = false;
    }
    for (const image of this.frameImages) image.destroy();
    this.frameImages = [];
    const frameImage = (label: string, format: any = HDR_COLOR_FORMAT, scale: number = 1): GPUTexture => {
      const texture = gpu.texture(
        label,
        Math.max(1, Math.floor(width * scale)),
        Math.max(1, Math.floor(height * scale)),
        format,
        1,
        1,
        label === 'Wet reflection'
          ? GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
          : 0,
      );
      this.frameImages.push(texture);
      return texture;
    };
    const albedo = frameImage('Pigment and roughness', GBUFFER_TARGET_FORMATS[0]);
    const normal = frameImage('Normal and Fresnel', GBUFFER_TARGET_FORMATS[1]);
    const irradiance = frameImage('Path traced irradiance', GBUFFER_TARGET_FORMATS[2]);
    const depth = frameImage('Camera depth', SCENE_DEPTH_FORMAT);
    const sceneColor = frameImage('HDR scene', gpu.radiance);
    const mist = gpu.texture(
      'Integrated air',
      plan.mistWidth,
      plan.mistHeight,
      HDR_COLOR_FORMAT,
      plan.slices,
      1,
      GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      '3d',
    );
    this.frameImages.push(mist);
    this.fogMap = gpu.bind(this.fogTarget, mist, this.openings);
    const occlusion = frameImage('Depth and occlusion', 'rg16float', plan.occlusion);
    const composite = frameImage('Wet reflection');
    const history: GPUTexture[] = [];
    this.images = {
      targets: [albedo, normal, irradiance],
      depth: depth,
      scene: sceneColor,
      mist: mist,
      ao: occlusion,
      composite: composite,
      history: history,
    };
    this.gMap = gpu.bind(this.gbuffer, depth, albedo, normal, irradiance);
    this.shadowSize(plan.shadow);
    this.rays.resize(plan, this.images);
    this.resMap = gpu.bind(
      this.resolve,
      depth,
      albedo,
      normal,
      sceneColor,
      mist,
      occlusion,
      this.radiance,
      this.rays.field,
      this.rays.glint,
    );
    this.historyMap = null;
    this.scales = Array.from({ length: 6 }, (_unused, level) =>
      frameImage('Glare ' + level, gpu.radiance, 1 / 2 ** (level + 1)),
    );
    this.combined = this.scales
      .slice(1)
      .map((_scale, level) => frameImage('Bloom ' + level, gpu.radiance, 1 / 2 ** (level + 1)));
    this.pyramidMaps = this.scales
      .slice(1)
      .map((_scale, level) => gpu.bind(this.pyramid, this.scales[level], this.scales[level]));
    this.upMaps = this.combined.map((_bloom, level) =>
      gpu.bind(this.pyramid, this.scales[level], this.combined[level + 1] || this.scales[level + 1]),
    );
    this.temporalOn = null;
    this.meterMap = gpu.bind(this.meter, this.scales[4], this.exposure);
    this.effects?.resize(depth, this.size, mist);
  }

  /** Creates or drops the temporal history images and the bind groups that depend on them. */
  temporalTargets(enabled: boolean): void {
    if (enabled === this.temporalOn) return;
    this.temporalOn = enabled;
    this.frame.history = false;
    this.flip = 0;
    const {
      gpu: gpu,
      images: { history: history, composite: composite, depth: depth, targets: targets },
    } = this;
    if (enabled) {
      for (const suffix of ['A', 'B']) {
        const texture = gpu.texture('Temporal ' + suffix, ...upscaledRenderSize(this.size));
        history.push(texture);
        this.frameImages.push(texture);
      }
      this.historyMap = history.map((_texture: GPUTexture, index: number) =>
        gpu.bind(this.temporal, composite, history[1 - index], depth, targets[1], targets[2]),
      );
    } else {
      this.frameImages = this.frameImages.filter((image) => !history.includes(image));
      for (const texture of history) texture.destroy();
      history.length = 0;
      this.historyMap = null;
    }
    const finalSources = enabled ? history : [composite];
    this.downMaps = finalSources.map((source: GPUTexture) => [
      gpu.bind(this.pyramid, source, source),
      ...this.pyramidMaps,
    ]);
    this.finalMaps = finalSources.map((source: GPUTexture) =>
      gpu.bind(this.lens, source, this.combined[0], this.exposure, this.caseMotion, targets[2], this.dust),
    );
  }

  updateContacts(): void {
    const byteCount = this.contacts.write(this.objects.drawCast, this.objects.models, this.objects.remains.contacts);
    this.gpu.q.writeBuffer(this.casters, 0, this.contacts.data, 0, byteCount);
  }

  /**
   * Renders one frame. With `capture` it returns a promise of the presented
   * pixels, otherwise nothing.
   */
  render(
    state: any,
    dt: any,
    options: FrameRenderOptions,
    mode: string = 'play',
    capture: boolean = false,
  ): Promise<FrameReadback> | undefined {
    const { frame: frame, objects: objects, images: images, gpu: gpu } = this;
    this.temporalTargets(!!options.temporal);
    objects.update(state, dt, mode);
    frame.update(state, dt, this.size, options, mode, objects.muzzle, objects.weapon.tip, objects.weapon.gun);
    if (this.liveGrid.update(frame.fixtures, state.time)) gpu.q.writeBuffer(this.lightGrid, 0, this.liveGrid.bins);
    const powerChanged = this.powerRevision !== frame.fixtures.revision || this.daylight !== frame.daylight;
    if (powerChanged) {
      this.daylight = frame.daylight;
      this.bulbs[this.bulbs.length - 1] = frame.daylight;
      this.powerRevision = frame.fixtures.revision;
      const { down: down, broken: broken } = frame.fixtures;
      for (let index = 0; index < down.length; index++) this.bulbs[index * 16 + 13] = down[index];
      for (const breakage of broken)
        this.bulbs[breakage.fixture.source * 16 + 14] = breakage.cold ? -100 : breakage.time;
    }
    const crateLamps = frame.crateLamps;
    const cratesChanged = this.crateRevision !== crateLamps.revision;
    if (cratesChanged || powerChanged) {
      this.crateRevision = crateLamps.revision;
      for (const { source, level } of crateLamps.list) {
        // A gain of zero means "no gain" to the shaders, so a dark crate is switched off, without a break arc.
        this.bulbs[source * 16 + 13] = level ? 0 : 1;
        this.bulbs[source * 16 + 14] = -100;
        this.bulbs[source * 16 + 15] = level;
      }
    }
    if (frame.fireUpdate || powerChanged || cratesChanged) {
      for (const { source: source, gain: gain } of frame.flames.list) this.bulbs[source * 16 + 15] = gain;
      gpu.q.writeBuffer(this.lightBuffer, 0, this.bulbs);
    }
    objects.collect(state, dt, mode);
    const litterMotion = objects.litter.motion;
    const ejectionVisible =
      mode !== 'title' &&
      !options.debug &&
      options.motion !== 0 &&
      options.caseMotion !== false &&
      litterMotion[3] > 0;
    const sensorUniform = frame.sensor.uniform;
    const shutterActive = ejectionVisible || sensorUniform[11] > 0;
    if (shutterActive || this.shutterActive) {
      if (ejectionVisible) sensorUniform.set(litterMotion);
      else sensorUniform.fill(0, 0, 8);
      this.shutterActive = shutterActive;
      gpu.q.writeBuffer(this.caseMotion, 0, sensorUniform);
    }
    if (gpu.blocks?.temporary.size) gpu.blocks.release();
    this.updateContacts();
    if (options.particles !== false && !options.debug) this.effects.update(state, dt, mode, objects);
    else this.effects.count = 0;
    const encoder: GPUCommandEncoder = gpu.device.createCommandEncoder({ label: 'Ligne Morte' });
    const flip = this.flip;
    const lightingBinds = [frame.bind, this.lighting, this.gMap];
    gpu.timer.begin(frame.index);
    if (powerChanged || frame.fireUpdate) this.circuits.update(encoder, powerChanged);
    if (frame.traceCount) {
      const pass = encoder.beginComputePass({
        label: 'Signal shadows',
        timestampWrites: gpu.timer.stamps('Signal shadows'),
      });
      pass.setPipeline(this.signalShadow);
      pass.setBindGroup(0, frame.bind);
      pass.setBindGroup(1, objects.stoneBind);
      pass.setBindGroup(2, this.rays.bvh);
      pass.setBindGroup(3, this.signalBind);
      pass.dispatchWorkgroups(this.signalMap.width / 8, this.signalMap.height / 8, frame.traceCount);
      pass.end();
    }
    if (frame.smoke.count) {
      const pass = encoder.beginComputePass({
        label: 'Air shadows',
        timestampWrites: gpu.timer.stamps('Air shadows'),
      });
      pass.setPipeline(this.silhouetteShadow);
      pass.setBindGroup(0, frame.bind);
      pass.setBindGroup(1, this.smokeMap);
      pass.dispatchWorkgroups(this.silhouettes.width / 8, this.silhouettes.height / 8, frame.smoke.count);
      pass.end();
    }
    this.rays.diffuse(encoder);
    objects.render(encoder, images.targets, images.depth, this.shadowMaps);
    const afterRoofBake = this.roof?.(encoder);
    this.roof = null;
    this.rays.glossy(encoder);
    gpu.fullscreen(encoder, 'Light', images.scene, this.shade, ...lightingBinds);
    if ((options.fog ?? 1) > 0 && !options.debug) {
      const pass = encoder.beginComputePass({ label: 'Haze', timestampWrites: gpu.timer.stamps('Haze') });
      pass.setPipeline(this.integrate);
      pass.setBindGroup(0, frame.bind);
      pass.setBindGroup(1, this.lighting);
      pass.setBindGroup(2, this.fogMap);
      pass.dispatchWorkgroups(Math.ceil(images.mist.width / 8), Math.ceil(images.mist.height / 8));
      pass.end();
    }
    gpu.fullscreen(encoder, 'Contact', images.ao, this.air, ...lightingBinds);
    const compositePass: GPURenderPassEncoder = gpu.pass(encoder, 'Reflections, glass and particles', [
      images.composite,
    ]);
    compositePass.setPipeline(this.ssr);
    compositePass.setBindGroup(0, frame.bind);
    compositePass.setBindGroup(1, this.resMap);
    compositePass.draw(3);
    if (!options.debug) this.drawPanes(compositePass);
    this.effects?.draw(compositePass);
    compositePass.end();
    if (this.temporalOn)
      gpu.fullscreen(encoder, 'Reproject', images.history[flip], this.taa, frame.bind, this.historyMap![flip]);
    for (let level = 0; level < this.scales.length; level++)
      gpu.fullscreen(encoder, 'Downsample', this.scales[level], this.down, frame.bind, this.downMaps[flip][level]);
    const exposurePass = encoder.beginComputePass({ label: 'Auto exposure' });
    exposurePass.setPipeline(this.adapt);
    exposurePass.setBindGroup(0, frame.bind);
    exposurePass.setBindGroup(1, this.meterMap);
    exposurePass.dispatchWorkgroups(1);
    exposurePass.end();
    for (let level = this.combined.length - 1; level >= 0; level--)
      gpu.fullscreen(encoder, 'Glare', this.combined[level], this.up, frame.bind, this.upMaps[level]);
    if (!this.coverReady) {
      gpu.fullscreen(encoder, 'Fixed cover', this.dust, this.cover, frame.bind);
      this.coverReady = true;
    }
    const presented: GPUTexture = this.target.context.getCurrentTexture();
    gpu.fullscreen(encoder, 'Lens', presented, options.hdr ? this.hdr : this.sdr, frame.bind, this.finalMaps[flip]);
    const resolveTimings = gpu.timer.end(encoder);
    const readPixels = capture ? this.read(encoder, presented) : null;
    gpu.q.submit([encoder.finish()]);
    resolveTimings?.();
    afterRoofBake?.();
    this.flip = this.temporalOn ? 1 - flip : 0;
    this.stats = {
      ...objects.stats,
      frame: frame.index,
      size: this.size,
      format: presented.format,
      gpu: gpu.timer.result,
    };
    if (readPixels) return readPixels();
  }

  /** Queues a copy of `texture` and returns a function that resolves to its tightly packed pixels. */
  read(encoder: GPUCommandEncoder, texture: GPUTexture): () => Promise<FrameReadback> {
    const { width: width, height: height, format: format } = texture;
    const bytesPerPixel = format === HDR_COLOR_FORMAT ? 8 : 4;
    const bytesPerRow = Math.ceil((width * bytesPerPixel) / 256) * 256;
    const buffer: GPUBuffer = this.gpu.device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    encoder.copyTextureToBuffer({ texture: texture }, { buffer: buffer, bytesPerRow: bytesPerRow }, [width, height]);
    return async () => {
      await buffer.mapAsync(GPUMapMode.READ);
      const padded = new Uint8Array(buffer.getMappedRange());
      const data = new Uint8Array(width * height * bytesPerPixel);
      for (let row = 0; row < height; row++)
        data.set(
          padded.subarray(row * bytesPerRow, row * bytesPerRow + width * bytesPerPixel),
          row * width * bytesPerPixel,
        );
      buffer.unmap();
      buffer.destroy();
      return { data: data, width: width, height: height, format: format };
    };
  }
}
