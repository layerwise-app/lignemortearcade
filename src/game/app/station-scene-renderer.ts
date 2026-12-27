import { Vector3 } from 'three';
import { getNamedLightSourceRadius } from '../core/train-glass-station-fire';
import { FallenRemainsKeeper, SkinnedMotionHistory, easeWeaponObstruction } from './fallen-actor-remains';
import { SpallingDamageRenderer, SpentCaseRenderer } from './spent-cases-spalling-renderers';
import { SurfaceDepositTracker, createWaterSprayTexture } from './surface-wetness-deposits';
import { RollingStockRenderer } from './rolling-stock-renderer';
import { ASSET_BASE_PATH, fetchGameAsset, loadStationGeometryWithTrace } from './station-transport-geometry-loader';
import { meshPassMask, skeletonPassMask, skinJointBounds, skinnedMeshPassMask, splitLargeStationCells } from './pass-visibility-masks-culling';
import { HeadlampShadowCache, createStationVisibilityCuller } from './station-gpu-occlusion-pass';
import { loadWeaponViewmodel } from '../core/weapon-optics-viewmodel-assembly';
import { createStationCloth } from '../core/station-cloth-sim';
import { createPlatformPaperDrafts } from '../core/platform-paper-drafts';
import { createStationBloodTransfer } from '../core/station-blood-transfer';
import { createStationRats } from '../core/station-rats';
import { createPlayerBodyRig } from '../core/player-body-leg-rig';
import { createSpentAmmunition } from '../core/spent-casing-litter';
import { createTreadFootprintStains } from '../core/tread-footprint-stains';
import { createStationFragments } from '../core/station-fracture-fragments';
import { createSignalFlareModel } from '../core/signal-flare-finger-morphs';
import { loadInfectedActorLibrary } from '../core/infected-flinch-actor-library';
import framePreludeShader from '../shaders/frame-prelude.wgsl?raw';
import gbufferShader from '../shaders/gbuffer.wgsl?raw';
import materialStructShader from '../shaders/material-struct.wgsl?raw';
import worldSurfacesShader from '../shaders/world-surfaces.wgsl?raw';
import rollingStockShader from '../shaders/rolling-stock.wgsl?raw';
import actorsShader from '../shaders/actors.wgsl?raw';
import { GBUFFER_TARGET_FORMATS, SUN_SHADOW_DEPTH_FORMAT } from './webgpu-device-toolkit';
import { withEnemiesWaitingAboard } from './train-rider-poses';
import { viewportDetailLimitForTier } from './render-quality-governor';

/** Yields to the browser between heavy loading steps. */
export const yieldToBrowser = (): Promise<void> =>
  (globalThis as any).scheduler?.yield?.() ?? new Promise((resolve) => setTimeout(resolve, 0));

/** Alpha blending for colour that is already multiplied where it is written. */
export const PREMULTIPLIED_ALPHA_BLEND = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

/** Vertex formats of the station mesh, indexed by shader location. */
export const STATION_VERTEX_FORMATS = ['float32x3', 'snorm16x2', 'float32x2', 'unorm8x4', 'unorm16x2', 'unorm8x4'];

/** Vertex formats of actor meshes (position, normal, uv, joints, weights, colour). */
export const ACTOR_VERTEX_FORMATS = ['float32x3', 'float32x3', 'float32x2', 'uint16x4', 'float32x4', 'unorm8x4'];

/** One interleaved vertex buffer whose attributes use consecutive shader locations. */
export const sequentialVertexLayout = (arrayStride: number, formats: string[], offsets: number[]) => [
  {
    arrayStride: arrayStride,
    attributes: formats.map((format, location) => ({
      shaderLocation: location,
      format: format,
      offset: offsets[location],
    })),
  },
];

/** A station vertex buffer layout carrying the given shader locations. */
export function stationVertexLayout(arrayStride: number, locations: number[], offsets: number[]) {
  return {
    arrayStride: arrayStride,
    attributes: locations.map((location, i) => ({
      format: STATION_VERTEX_FORMATS[location],
      shaderLocation: location,
      offset: offsets[i],
    })),
  };
}

/** Station layout for depth-only passes: positions only. */
export const STATION_DEPTH_VERTEX_LAYOUT = [stationVertexLayout(16, [0], [0])];

/** Station layout for shaded passes: position buffer plus surface buffer. */
export const STATION_SHADED_VERTEX_LAYOUT = [stationVertexLayout(16, [0, 3], [0, 12]), stationVertexLayout(20, [1, 2, 4, 5], [0, 4, 12, 16])];

/** Actor layout: one 60 byte vertex. */
export const ACTOR_VERTEX_LAYOUT = sequentialVertexLayout(60, ACTOR_VERTEX_FORMATS, [0, 12, 24, 32, 40, 56]);

/** Shader prefix that silences the derivative uniformity diagnostic. */
export const WGSL_DERIVATIVE_DIAGNOSTIC_OFF = `diagnostic(off, derivative_uniformity);
`;

/**
 * Packs the scene materials into the GPU parameter table and drops the 1024px
 * texture layers that are replaced by a relief (2048px) material.
 */
export function packStationMaterialTable(scene: any, reliefs: any[]): { layers: any[]; params: Float32Array } {
  const reliefSlot = new Map<any, number>(reliefs.map((relief, i) => [relief.source, i + 1]));
  const keptSources = new Set(['dirty_concrete', 'cracked_concrete_02']);
  const remapped = new Map<any, number>();
  const layers = scene.layers
    .filter((layer: any) => layer.size !== 1024 || keptSources.has(layer.key) || !reliefSlot.has(layer.key))
    .map((layer: any) => {
      if (layer.size !== 1024) return layer;
      const id = remapped.size;
      remapped.set(layer.id, id);
      return { ...layer, id: id };
    });
  const params = new Float32Array(
    scene.materials.flatMap((material: any) => [
      ...material.base,
      material.emission || 0,
      material.rough,
      material.metal,
      material.normal,
      material.damage,
      material.size === 1024 ? (remapped.get(material.layer) ?? -1) : material.layer,
      material.style,
      material.size,
      reliefSlot.get(material.source) ?? 0,
      getNamedLightSourceRadius(material),
      +(material.source === 'concrete_road_barrier_02_0'),
      material.metalMean ?? material.metal,
      +(material.source === 'rubber_boots_1'),
    ]),
  );
  return { layers: layers, params: params };
}

/** GPU buffers of one mesh geometry. */
interface MeshShape {
  vb: GPUBuffer;
  ib: GPUBuffer;
  fmt: string;
  count: number;
  stream?: Float32Array | null;
  shadow?: MeshShape;
  distant?: MeshShape;
  pVersion?: number;
  nVersion?: number;
}

/**
 * Draws the station architecture and everything that moves in it (infected,
 * weapon, debris, trains): owns their GPU buffers, pipelines and the per-frame
 * draw list.
 */
export class StationSceneRenderer {
  declare gpu: any;
  declare frame: any;
  declare scene: any;
  declare remains: any;
  declare models: Map<any, any>;
  declare cast: any[];
  declare shapes: WeakMap<any, MeshShape>;
  declare maps: WeakMap<any, any>;
  declare streamMap: (map: any, srgb: any) => any;
  declare surfaces: WeakMap<any, any>;
  declare muzzle: Vector3;
  declare ejection: Vector3;
  declare bones: Float32Array;
  declare props: Float32Array;
  declare objectBuffer: any;
  declare boneBuffer: any;
  declare spent: any;
  declare damage: any;
  declare deposits: any;
  declare depositBuffer: any;
  declare poses: any;
  declare objectLayout: any;
  declare textureLayout: any;
  declare stoneLayout: any;
  declare rolling: any;
  declare draws: any[];
  declare skeletons: Map<any, number>;
  declare poseSets: any[];
  declare poseSlot: number;
  declare objectBind: any;
  declare white: any;
  declare flat: any;
  declare trace: any;
  declare vertex: any;
  declare surface: any;
  declare index: any;
  declare secondary: any;
  declare indirect: any;
  declare headlightShadow: any;
  declare dirt: any;
  declare stoneBind: any;
  declare weapon: any;
  declare litter: any;
  declare spatter: any;
  declare tread: any;
  declare fracture: any;
  declare debris: any[];
  declare flares: any[];
  declare up: Vector3;
  declare library: any;
  declare stone: any;
  declare paint: any;
  declare sun: any;
  declare torch: any;
  declare actors: any;
  declare coat: any;
  declare actorSun: any;
  declare actorTorch: any;
  declare handSun: any;
  declare handKey: any;
  declare headlamps: any;
  declare actorRail: any;
  declare movingSkin: any;
  declare guard: any;
  declare usedBones: number;
  declare drawCast: any[];
  declare stats: any;
  declare builtSun: boolean;
  declare panes: any[];

  constructor(gpu: any, frame: any) {
    this.gpu = gpu;
    this.frame = frame;
    this.scene = frame.scene;
    this.remains = new FallenRemainsKeeper();
    this.models = new Map();
    this.cast = [
      {
        id: -1,
        seed: 0,
        type: 'shambler',
        x: -4.141,
        y: 0,
        z: 10.567,
        yaw: -0.714,
        speed: 0,
        time: 0,
        death: -1,
      },
      { id: -2, seed: 2, type: 'runner', x: -6.29, y: 0, z: 2.08, yaw: 0.91, speed: 0, time: 0, death: -1 },
    ];
    this.shapes = new WeakMap();
    this.maps = new WeakMap();
    if (gpu.compact) this.streamMap = (map: any, srgb: any) => this.uploadMap(map, srgb, map.name);
    this.surfaces = new WeakMap();
    this.muzzle = new Vector3();
    this.ejection = new Vector3();
    this.bones = new Float32Array(2048 * 94);
    this.props = new Float32Array(32 * 946);
    this.objectBuffer = gpu.createBuffer('Actors', GPUBufferUsage.STORAGE, this.props);
    this.boneBuffer = gpu.createBuffer('Skeletons', GPUBufferUsage.STORAGE, this.bones);
    this.spent = new SpentCaseRenderer();
    this.damage = new SpallingDamageRenderer();
    this.deposits = new SurfaceDepositTracker();
    this.depositBuffer = gpu.createBuffer('Impact projections', GPUBufferUsage.STORAGE, this.deposits.data);
    this.poses = new SkinnedMotionHistory();
    this.objectLayout = gpu.layout('storage', 'storage', 'storage', 'texture', 'storage', 'storage');
    this.textureLayout = gpu.layout('texture', 'texture', 'texture');
    this.stoneLayout = gpu.layout(
      'storage',
      ...Array(5).fill('texture:2d-array'),
      'texture',
      'texture:2d-array',
      'texture:2d-array',
    );
    this.rolling = new RollingStockRenderer(gpu, frame, this.stoneLayout);
    this.draws = [];
    this.skeletons = new Map();
  }

  async load(onProgress: (fraction: number) => void): Promise<void> {
    const gpu = this.gpu;
    const poseTexture = createWaterSprayTexture(gpu);
    const objectBuffers = [
      this.objectBuffer,
      gpu.createBuffer('Actors alternate', GPUBufferUsage.STORAGE, this.props.byteLength),
    ];
    const boneBuffers = [
      this.boneBuffer,
      gpu.createBuffer('Skeletons alternate', GPUBufferUsage.STORAGE, this.bones.byteLength),
    ];
    this.poseSets = objectBuffers.map((buffer, slot) => ({
      buffer: buffer,
      bones: boneBuffers[slot],
      group: gpu.bind(
        this.objectLayout,
        buffer,
        boneBuffers[slot],
        this.depositBuffer,
        poseTexture,
        objectBuffers[1 - slot],
        boneBuffers[1 - slot],
      ),
    }));
    this.poseSlot = 0;
    this.objectBind = this.poseSets[0].group;
    this.white = this.solid(4294967295, true);
    this.flat = this.solid(4294934656, false);
    await Promise.all([
      this.loadStation(),
      this.loadMaterials(onProgress),
      this.loadGear(),
      this.loadCast(),
      this.pipelines(),
      this.rolling.load(),
      this.spent.load(this.gpu, this.frame, this.textureLayout),
      this.damage.load(this.gpu, this.frame),
    ]);
    this.rolling.stockMaterials(this.damage.profiles);
    this.damage.scree = this.fracture.scree;
    this.spent.geometry(this.gpu, this.fracture.scree);
    this.damage.bind = this.gpu.bind(
      this.damage.layout,
      this.damage.profiles,
      this.maps.get(this.spatter.pigment),
      this.maps.get(this.tread.root.material.map),
      this.maps.get(this.spatter.meniscus),
      this.maps.get(this.tread.root.material.normalMap),
    );
  }

  async loadStation(): Promise<void> {
    const { scene, gpu } = this;
    const station = await loadStationGeometryWithTrace(scene);
    this.trace = station.trace;
    splitLargeStationCells(this.frame.cells, station.tree);
    this.vertex = gpu.createBuffer(
      'Saint-Martin vertices',
      GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE,
      station.bytes,
    );
    await yieldToBrowser();
    this.surface = gpu.createBuffer(
      'Saint-Martin surfaces',
      GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE,
      station.surface,
    );
    await yieldToBrowser();
    this.index = gpu.createBuffer(
      'Saint-Martin indices',
      GPUBufferUsage.INDEX | GPUBufferUsage.STORAGE,
      station.indices,
    );
    await yieldToBrowser();
    this.secondary = gpu.createBuffer('Secondary BVH', GPUBufferUsage.STORAGE, station.secondary);
    this.indirect = await createStationVisibilityCuller(this, station);
    this.headlightShadow = new HeadlampShadowCache();
  }

  async loadMaterials(onProgress: (fraction: number) => void): Promise<void> {
    const { scene, gpu } = this;
    const reliefs = await fetchGameAsset('materials/relief.json').then((response: any) => response.json());
    const { layers, params } = packStationMaterialTable(scene, reliefs);
    let done = 0;
    const total = 2 * reliefs.length + layers.reduce((sum: number, layer: any) => sum + (layer.size === 2048 ? 1 : 2), 0);
    const step = () => onProgress(++done / total);
    const [transport, layerArrays, reliefArrays] = await Promise.all([
      gpu.bitmap('transport/light.webp').then((bitmap: any) => {
        const texture =
          gpu.blocks && bitmap.height % 4 === 0
            ? gpu.blocks.atlas('Indirect transport', bitmap)
            : gpu.image('Indirect transport', bitmap, false, false, false);
        bitmap.close();
        return texture;
      }),
      Promise.all(
        [1024, 512, 2048].flatMap((size) =>
          (size === 2048 ? [false] : [false, true]).map((normals) => gpu.array(layers, size, normals, step)),
        ),
      ),
      Promise.all([false, true].map((normals) => gpu.array(reliefs, 2048, normals, step, gpu.compact))),
    ]);
    const materials = gpu.createBuffer('Materials', GPUBufferUsage.STORAGE, params);
    this.dirt = reliefArrays[0];
    this.stoneBind = gpu.bind(
      this.stoneLayout,
      materials,
      ...layerArrays.map((texture: any) => texture.createView({ dimension: '2d-array' })),
      transport,
      ...reliefArrays.map((texture: any) => texture.createView({ dimension: '2d-array' })),
    );
  }

  /** Builds the weapon and every kind of debris, and uploads their meshes. */
  async loadGear(): Promise<void> {
    const [weapon, { rags, papers, spatter, rats }] = await Promise.all([
      loadWeaponViewmodel(this.streamMap),
      (async () => {
        const ragSet = createStationCloth();
        const paperSet = createPlatformPaperDrafts();
        await yieldToBrowser();
        const spatterSet = createStationBloodTransfer(this.damage);
        await yieldToBrowser();
        return { rags: ragSet, papers: paperSet, spatter: spatterSet, rats: createStationRats() };
      })(),
    ]);
    this.weapon = weapon;
    const casings = createPlayerBodyRig(weapon);
    this.litter = createSpentAmmunition(weapon, this.damage);
    this.spatter = spatter;
    this.tread = createTreadFootprintStains(casings, spatter, this.damage, this.models);
    this.fracture = createStationFragments(true);
    this.debris = [spatter, this.litter, casings, this.tread, rags, papers, this.fracture, rats];
    const flare = createSignalFlareModel();
    this.flares = [flare, flare.clone()];
    this.up = new Vector3(0, 1, 0);
    await yieldToBrowser();
    weapon.root.traverse((node: any) => {
      if (node.isMesh) this.mesh(node);
    });
    await yieldToBrowser();
    for (const item of this.debris)
      if (item !== rags && item !== papers)
        item.root.traverse((node: any) => {
          if (node.isMesh) this.mesh(node);
        });
  }

  /** Loads the infected library and warms the GPU with every type and variant. */
  async loadCast(): Promise<void> {
    const library = (this.library = await loadInfectedActorLibrary(ASSET_BASE_PATH + 'infected/', this.streamMap));
    for (const type of ['shambler', 'runner', 'brute'])
      for (let seed = 0; seed < 3; seed++) {
        await yieldToBrowser();
        const model = library.create(type, seed);
        model.root.traverse((node: any) => {
          if (node.isMesh) this.mesh(node);
        });
        for (const cut of model.prepareCuts?.() || []) this.mesh(cut);
        model.dispose?.();
      }
  }

  /** A 1x1 texture of one packed RGBA value. */
  solid(rgba: number, srgb: boolean): any {
    const texture = this.gpu.texture(
      'Constant',
      1,
      1,
      srgb ? 'rgba8unorm-srgb' : 'rgba8unorm',
      1,
      1,
      GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    );
    this.gpu.q.writeTexture({ texture: texture }, new Uint32Array([rgba]), {}, [1, 1]);
    return texture;
  }

  async pipelines(): Promise<void> {
    const gpu = this.gpu;
    const frameLayout = this.frame.layout;
    const [architecture, actorModule] = await Promise.all([
      gpu.module('Architecture', WGSL_DERIVATIVE_DIAGNOSTIC_OFF + framePreludeShader + gbufferShader + materialStructShader + worldSurfacesShader + rollingStockShader),
      gpu.module('Actors', WGSL_DERIVATIVE_DIAGNOSTIC_OFF + framePreludeShader + gbufferShader + actorsShader),
    ]);
    const stoneLayouts = [frameLayout, this.stoneLayout];
    const texturedActorLayouts = [frameLayout, this.objectLayout, this.textureLayout];
    const actorLayouts = [frameLayout, this.objectLayout];
    const torchDepth = { depth: true, depthBias: 2, slope: 1.55 };
    const sunDepth = { depth: true, depthFormat: SUN_SHADOW_DEPTH_FORMAT, slope: 1.55 };
    const blended = { depth: 'read', reverse: true, blend: [PREMULTIPLIED_ALPHA_BLEND], writeMask: [7, 0, 0] };
    const build = (
      shaderModule: any,
      layouts: any[],
      label: string,
      vertexEntry: string,
      fragmentEntry: string | null,
      options: any,
    ) =>
      gpu.pipeline(label, shaderModule, layouts, vertexEntry, fragmentEntry, fragmentEntry ? GBUFFER_TARGET_FORMATS : [], {
        buffers: shaderModule === architecture ? (fragmentEntry ? STATION_SHADED_VERTEX_LAYOUT : STATION_DEPTH_VERTEX_LAYOUT) : ACTOR_VERTEX_LAYOUT,
        ...options,
      });
    [
      this.stone,
      this.paint,
      this.sun,
      this.torch,
      this.actors,
      this.coat,
      this.actorSun,
      this.actorTorch,
      this.handSun,
      this.handKey,
      this.headlamps,
      this.actorRail,
      this.movingSkin,
    ] = await Promise.all([
      build(architecture, stoneLayouts, 'Architecture', 'world', 'matter', { depth: true, reverse: true }),
      build(architecture, stoneLayouts, 'Transfers', 'world', 'markings', blended),
      build(architecture, [frameLayout], 'Sun visibility', 'sunDepth', null, sunDepth),
      build(architecture, [frameLayout], 'Torch visibility', 'torchDepth', null, torchDepth),
      build(actorModule, texturedActorLayouts, 'Skinned + rigid', 'actor', 'shadeActor', { depth: true, reverse: true }),
      build(actorModule, texturedActorLayouts, 'Optics', 'actor', 'coated', blended),
      build(actorModule, actorLayouts, 'Actor sun', 'actorSun', null, sunDepth),
      build(actorModule, actorLayouts, 'Actor torch', 'actorTorch', null, torchDepth),
      build(actorModule, actorLayouts, 'Weapon sun', 'equipSun', null, sunDepth),
      build(actorModule, actorLayouts, 'Weapon key', 'equipKey', null, sunDepth),
      build(architecture, [frameLayout], 'Cab projector', 'railDepth', null, torchDepth),
      build(actorModule, actorLayouts, 'Passing silhouettes', 'actorRail', null, torchDepth),
      build(actorModule, texturedActorLayouts, 'Pose velocity', 'actorMotion', 'shadeActor', {
        depth: true,
        reverse: true,
      }),
      this.rolling.pipelines(architecture, blended),
    ]);
  }

  /**
   * Interleaves a geometry into 15 floats (60 bytes) per vertex. With `target`
   * only the dynamic parts (position, normal and optionally uv) are refreshed.
   */
  encodeMesh(geometry: any, target?: Float32Array | null, vertexCount: number = geometry.attributes.position.count): Float32Array {
    const { position, normal, uv, skinIndex, skinWeight, color } = geometry.attributes;
    const floats = target || new Float32Array(vertexCount * 15);
    const shorts = new Uint16Array(floats.buffer);
    const bytes = new Uint8Array(floats.buffer);
    for (let i = 0; i < vertexCount; i++) {
      const offset = i * 15;
      floats[offset] = position.getX(i);
      floats[offset + 1] = position.getY(i);
      floats[offset + 2] = position.getZ(i);
      floats[offset + 3] = normal.getX(i);
      floats[offset + 4] = normal.getY(i);
      floats[offset + 5] = normal.getZ(i);
      if (uv && (!target || geometry.userData.dynamicUV)) {
        floats[offset + 6] = uv.getX(i);
        floats[offset + 7] = uv.getY(i);
      }
      if (!target) {
        if (skinIndex) {
          shorts.set(skinIndex.array.subarray(i * 4, i * 4 + 4), offset * 2 + 16);
          floats.set(skinWeight.array.subarray(i * 4, i * 4 + 4), offset + 10);
        } else if (geometry.userData.dynamic) {
          floats[offset + 10] = floats[offset];
          floats[offset + 11] = floats[offset + 1];
          floats[offset + 12] = floats[offset + 2];
          floats[offset + 13] = 1;
        }
        for (let channel = 0; channel < 4; channel++)
          bytes[4 * offset + 56 + channel] =
            color && channel < 3 ? Math.round(color.array[i * color.itemSize + channel] * 255) : 255;
      }
    }
    return floats;
  }

  uploadMap(map: any, srgb: any, label: string): any {
    const texture = this.gpu.image(label, map.image, srgb, map.flipY);
    this.maps.set(map, texture);
    map.image.close?.();
    if (map.isCanvasTexture) map.image = null;
    return texture;
  }

  /** Returns the GPU buffers of a mesh, uploading geometry and material maps on first use. */
  mesh(mesh: any): MeshShape {
    const geometry = mesh.geometry;
    const gpu = this.gpu;
    const material = mesh.material;
    let shape = this.shapes.get(geometry);
    if (!shape) {
      const vertices = this.encodeMesh(geometry);
      if (geometry.attributes.skinIndex) skinJointBounds(geometry);
      let indices = geometry.index?.array;
      if (!indices)
        indices = Uint32Array.from({ length: geometry.attributes.position.count }, (_unused, i) => i);
      const vertexBuffer = gpu.createBuffer('Body ' + mesh.name, GPUBufferUsage.VERTEX, vertices);
      const indexBuffer = gpu.createBuffer('Faces ' + mesh.name, GPUBufferUsage.INDEX, indices);
      shape = {
        vb: vertexBuffer,
        ib: indexBuffer,
        fmt: indices.BYTES_PER_ELEMENT === 2 ? 'uint16' : 'uint32',
        count: indices.length,
        stream: geometry.userData.dynamic ? vertices : null,
      };
      const shadowIndex = geometry.userData.shadowIndex;
      if (shadowIndex)
        shape.shadow = {
          vb: vertexBuffer,
          ib: gpu.createBuffer('Shadow ' + mesh.name, GPUBufferUsage.INDEX, shadowIndex),
          fmt: 'uint16',
          count: shadowIndex.length,
        };
      const farIndex = geometry.userData.farIndex;
      if (farIndex)
        shape.distant = {
          vb: vertexBuffer,
          ib: gpu.createBuffer('Distant ' + mesh.name, GPUBufferUsage.INDEX, farIndex),
          fmt: 'uint16',
          count: farIndex.length,
        };
      this.shapes.set(geometry, shape);
    }
    if (!this.surfaces.has(material)) {
      const view = (map: any, fallback: any, srgb = false) =>
        map ? this.maps.get(map) || this.uploadMap(map, srgb, map.name || mesh.name) : fallback;
      this.surfaces.set(
        material,
        gpu.bind(
          this.textureLayout,
          view(material.map, this.white, true),
          view(material.normalMap, this.flat),
          view(material.roughnessMap, this.white),
        ),
      );
    }
    return mesh.userData.distant && shape.distant ? shape.distant : shape;
  }

  reset(): void {
    this.guard = null;
    this.deposits.clear();
    this.damage.reset();
    this.rolling.wake.reset();
    for (const model of this.models.values()) model.dispose?.();
    this.models.clear();
    this.remains.reset();
    for (const item of this.debris) item.reset();
  }

  update(state: any, dt: number, mode: string): void {
    this.draws.length = 0;
    this.skeletons.clear();
    this.usedBones = 0;
    this.animate(state, dt, mode);
  }

  animate(state: any, dt: number, mode: string): void {
    this.guard = mode === 'play' ? easeWeaponObstruction(state, this.guard, dt) : null;
    this.weapon.update(state.weapon, dt, this.guard ?? 0);
    this.weapon.muzzle.getWorldPosition(this.muzzle);
    this.weapon.ejection.getWorldPosition(this.ejection);
  }

  /** Queues every visible mesh of an actor for the passes selected by `passMask`. */
  drawActor(model: any, distant?: any, passMask = 15, forceDetail = false): void {
    let skinnedMask: number | undefined;
    model.root.traverseVisible((node: any) => {
      if (node.isMesh) {
        if (forceDetail) {
          if (distant && /(?:fray|strands|wounds|scorch)$/.test(node.name)) return;
          node.userData.distant = distant;
        }
        if (!node.skeleton) {
          this.queue(node, false, meshPassMask(node, this.frame) & passMask);
          return;
        }
        if (skinnedMask === undefined) {
          model.bones = node.skeleton.bones;
          skinnedMask = skeletonPassMask(node.skeleton, this.frame) & passMask;
        }
        if (skinnedMask) this.queue(node, false, skinnedMeshPassMask(node, this.frame, skinnedMask), forceDetail || model.shadowLOD);
      }
    });
  }

  /** Advances all moving things and builds this frame's draw list and GPU tables. */
  collect(state: any, dt: number, mode: string): void {
    const cut = this.frame.values[173] === 1;
    this.poses.begin(cut);
    if (cut) this.poseSlot = 1 - this.poseSlot;
    const poseSet = this.poseSets[this.poseSlot];
    this.objectBuffer = poseSet.buffer;
    this.boneBuffer = poseSet.bones;
    this.objectBind = poseSet.group;
    this.rolling.prepare(this.frame.preview || state, this.trace);
    if (mode === 'title' && this.remains.list.length) this.remains.reset();
    const cast = (this.drawCast = mode === 'title' ? this.cast : withEnemiesWaitingAboard(state));
    for (const [id, model] of this.models)
      if (!cast.some((actor: any) => actor.id === id)) {
        if (mode === 'title' || !this.remains.keep(model)) model.dispose?.();
        this.models.delete(id);
      }
    const lod = viewportDetailLimitForTier(this.frame.values[137], this.frame.camera.projectionMatrix.elements[5], this.frame.lighting);
    for (const actor of cast) {
      if (mode === 'title') actor.time = this.frame.elapsed;
      if (!this.models.has(actor.id)) this.models.set(actor.id, this.library.create(actor.type, actor.seed));
      const model = this.models.get(actor.id);
      model.lastPose = actor;
      model.inPlay = mode !== 'title' && state.enemies.includes(actor);
      if (!model.fall) model.service = state.line?.start;
      model.update(
        actor,
        dt,
        state.nav,
        state.events,
        this.trace,
        this.frame.camera.position,
        model.inPlay ? this.remains.supports : undefined,
        lod,
      );
      model.root.updateMatrixWorld(true);
      const distanceSquared = model.root.position.distanceToSquared(this.frame.camera.position);
      model.shadowLOD = distanceSquared > (model.shadowLOD ? 16 : 4.5 * 4.5);
      this.drawActor(model);
    }
    if (mode !== 'title') {
      this.remains.update(state, dt, this);
      const queueTree = (root: any) => {
        root.updateMatrixWorld(true);
        root.traverseVisible((node: any) => {
          if (node.isMesh) this.queue(node, false);
        });
      };
      for (const item of this.debris) {
        item.update(state, dt, this.frame, this.trace);
        queueTree(item.root);
      }
      for (let i = 0; i < state.flares.length; i++) {
        const flare = state.flares[i];
        const flareMesh = this.flares[i];
        flareMesh.position.copy(flare);
        flareMesh.quaternion.setFromUnitVectors(this.up, flare.axis);
        queueTree(flareMesh);
      }
      this.deposits.update(state, this.frame);
      const firstWeaponDraw = this.draws.length;
      let pupilDraw = -1;
      this.weapon.root.traverseVisible((node: any) => {
        if (node.isMesh) {
          this.queue(node, true);
          if (node.userData.pupil != null) {
            pupilDraw = this.draws.length - 1;
            this.props[pupilDraw * 32 + 30] = node.userData.pupil;
          }
        }
      });
      if (pupilDraw >= 0)
        for (let i = firstWeaponDraw; i < this.draws.length; i++) this.props[i * 32 + 31] = -1 - pupilDraw;
      this.deposits.upload(this.gpu, this.depositBuffer);
    }
    this.damage.prepare(state, this.trace, this.gpu, this.frame, mode);
    this.spent.prepare(this.gpu, this.frame, this.litter.spent, mode);
    if (this.usedBones) this.gpu.q.writeBuffer(this.boneBuffer, 0, this.bones, 0, this.usedBones * 16);
    if (this.draws.length) this.gpu.q.writeBuffer(this.objectBuffer, 0, this.props, 0, this.draws.length * 32);
  }

  /** Adds one mesh to the draw list and writes its 32 float record. */
  queue(mesh: any, isWeapon: boolean, passMask?: number, distantCaster: any = false): void {
    passMask ??= isWeapon ? 7 : meshPassMask(mesh, this.frame);
    if (!passMask) return;
    const shape = this.mesh(mesh);
    const props = this.props;
    const drawIndex = this.draws.length;
    const offset = drawIndex * 32;
    let boneStart: number | undefined = -1;
    if (mesh.skeleton) {
      const skeleton = mesh.skeleton;
      if (!this.skeletons.has(skeleton)) {
        skeleton.update();
        this.skeletons.set(skeleton, this.usedBones);
        this.bones.set(skeleton.boneMatrices, this.usedBones * 16);
        this.usedBones += skeleton.bones.length;
      }
      boneStart = this.skeletons.get(skeleton);
    }
    const attributes = mesh.geometry.attributes;
    if (shape.stream && (shape.pVersion !== attributes.position.version || shape.nVersion !== attributes.normal.version)) {
      shape.pVersion = attributes.position.version;
      shape.nVersion = attributes.normal.version;
      const liveCount = mesh.geometry.userData.dynamicCount ?? attributes.position.count;
      this.encodeMesh(mesh.geometry, shape.stream, liveCount);
      this.gpu.q.writeBuffer(shape.vb, 0, shape.stream, 0, liveCount * 15);
      if (mesh.geometry.userData.dynamicCount !== undefined)
        shape.count = Math.min(mesh.geometry.drawRange.count, mesh.geometry.index?.count ?? attributes.position.count);
    }
    mesh.matrixWorld.toArray(props, offset);
    const material = mesh.material;
    const emissive = material.emissive;
    const emissiveIntensity = material.emissiveIntensity;
    const shading = isWeapon
      ? material.name === 'gloves' || material.name === 'jacket'
        ? 2
        : 1
      : mesh.userData.caseBatch
        ? -1
        : 0;
    props.set(
      [
        material.color.r,
        material.color.g,
        material.color.b,
        material.opacity,
        emissive.r * emissiveIntensity,
        emissive.g * emissiveIntensity,
        emissive.b * emissiveIntensity,
        isWeapon ? this.deposits.index(mesh) : 0,
        material.roughness,
        material.metalness,
        material.normalScale.x,
        material.normalScale.y,
        boneStart,
        shading,
        material.alphaTest,
        /\/(face|body|skin)$/.test(mesh.name) ? 1 : 0,
      ],
      offset + 16,
    );
    if (this.poses.enabled && !material.transparent) props[offset + 19] = this.poses.link(mesh, drawIndex, shape);
    const caster = isWeapon ? shape.shadow : distantCaster ? shape.distant : null;
    this.draws.push({
      shape: shape,
      caster: caster,
      mask: passMask,
      group: this.surfaces.get(material),
      idx: drawIndex,
      weapon: isWeapon,
      noShadow: mesh.userData.noShadow,
      coated: material.transparent,
    });
  }

  /** Draws the station with the named pipeline, through the GPU-culled path when it is available. */
  drawStatic(pass: GPURenderPassEncoder, pipelineName: string, ranges: any[]): void {
    const depthOnly = pipelineName === 'torch' || pipelineName === 'sun' || pipelineName === 'headlamps';
    const isPaint = pipelineName === 'paint';
    pass.setPipeline((this as any)[pipelineName]);
    pass.setBindGroup(0, this.frame.bind);
    if (!depthOnly) pass.setBindGroup(1, this.stoneBind);
    pass.setVertexBuffer(0, this.vertex);
    if (!depthOnly) pass.setVertexBuffer(1, this.surface);
    if (!this.indirect?.draw(pass, pipelineName, this.stats)) {
      pass.setIndexBuffer(this.index, 'uint32');
      for (const range of ranges) {
        if (range.kind === 3 || (range.kind === 2) !== isPaint) continue;
        pass.drawIndexed(range.count, 1, range.start);
        this.stats.calls++;
        this.stats.triangles += range.count / 3;
      }
    }
  }

  /** Draws the queued moving meshes that belong in the named pass. */
  drawMoving(pass: GPURenderPassEncoder, pipelineName: string, viewport?: any): void {
    const isHand = pipelineName === 'handSun' || pipelineName === 'handKey';
    const isShadow =
      isHand || pipelineName === 'actorTorch' || pipelineName === 'actorSun' || pipelineName === 'actorRail';
    pass.setPipeline(pipelineName === 'actors' && this.poses.enabled ? this.movingSkin : (this as any)[pipelineName]);
    pass.setBindGroup(0, this.frame.bind);
    pass.setBindGroup(1, this.objectBind);
    const passBit =
      pipelineName === 'actorSun' ? 2 : pipelineName === 'actorTorch' ? 4 : pipelineName === 'actorRail' ? 8 : 1;
    let weaponDepthRange: any = false;
    for (const draw of this.draws) {
      if (
        (passBit & draw.mask) === 0 ||
        (draw.noShadow && isShadow) ||
        (isShadow && draw.weapon !== isHand) ||
        (draw.weapon && !this.frame.handOn) ||
        draw.coated !== (pipelineName === 'coat')
      )
        continue;
      const { vb: vertexBuffer, ib: indexBuffer, fmt: indexFormat, count: indexCount } = (isShadow && draw.caster) || draw.shape;
      if (indexCount) {
        if (viewport && draw.weapon !== weaponDepthRange) {
          weaponDepthRange = draw.weapon;
          pass.setViewport(
            0,
            0,
            viewport.width,
            viewport.height,
            weaponDepthRange ? 0.5 : 0,
            weaponDepthRange ? 1 : 0.5,
          );
        }
        if (!isShadow) pass.setBindGroup(2, draw.group);
        pass.setVertexBuffer(0, vertexBuffer);
        pass.setIndexBuffer(indexBuffer, indexFormat);
        pass.drawIndexed(indexCount, 1, 0, 0, draw.idx);
        this.stats.calls++;
        this.stats.triangles += indexCount / 3;
      }
    }
    if (weaponDepthRange) pass.setViewport(0, 0, viewport.width, viewport.height, 0, 0.5);
  }

  /** Records the shadow passes and the main material pass for this frame. */
  render(encoder: GPUCommandEncoder, colorTargets: any, depthTarget: any, shadowTargets: any): void {
    const gpu = this.gpu;
    this.stats = { calls: 0, triangles: 0, actors: this.models.size };
    const worldRanges = this.frame.select('world');
    this.indirect?.prepare(encoder, worldRanges);
    if (!this.builtSun) {
      const sunPass = gpu.pass(encoder, 'Sun · fixed geometry', [], shadowTargets.sun);
      this.drawStatic(sunPass, 'sun', this.frame.select('sun'));
      sunPass.end();
      this.builtSun = true;
    }
    const actorSunPass = gpu.pass(encoder, 'Sun · moving silhouettes', [], shadowTargets.actors);
    this.drawMoving(actorSunPass, 'actorSun');
    this.rolling.draw(actorSunPass, 'sun', this);
    actorSunPass.end();
    if (this.frame.handOn) {
      const handSunPass = gpu.pass(encoder, 'First person sunlight', [], shadowTargets.hand);
      if (!this.frame.sunlight || this.frame.sunlight.equipment(this.frame.camera))
        this.drawMoving(handSunPass, 'handSun');
      handSunPass.end();
      const handKeyPass = gpu.pass(encoder, 'First person key light', [], shadowTargets.key);
      this.drawMoving(handKeyPass, 'handKey');
      handKeyPass.end();
    }
    const torchPass = gpu.pass(encoder, 'Weapon light', [], shadowTargets.torch);
    if (this.frame.torchOn) {
      this.drawStatic(torchPass, 'torch', this.frame.select('torch'));
      this.drawMoving(torchPass, 'actorTorch');
      this.rolling.draw(torchPass, 'torch', this);
    }
    torchPass.end();
    if (this.frame.railLit) {
      const headlampRanges = this.frame.select('headlamps');
      if (this.headlightShadow.match(this.frame, shadowTargets.headlamps, headlampRanges, this.draws))
        this.stats.reusedHeadlights = 1;
      else {
        const headlampPass = gpu.pass(encoder, 'Carriage headlamps', [], shadowTargets.headlamps);
        this.drawStatic(headlampPass, 'headlamps', headlampRanges);
        this.drawMoving(headlampPass, 'actorRail');
        headlampPass.end();
      }
    }
    const mainPass = gpu.pass(encoder, 'Material & transport', colorTargets, depthTarget, false, undefined, 0);
    mainPass.setViewport(0, 0, depthTarget.width, depthTarget.height, 0, 0.5);
    this.panes = worldRanges.filter((range: any) => range.kind === 3);
    this.stats.cells = worldRanges.length;
    this.drawStatic(mainPass, 'stone', worldRanges);
    this.drawStatic(mainPass, 'paint', worldRanges);
    this.damage.draw(mainPass, this.frame, this.stats);
    this.spent.draw(mainPass, this.frame, this.surfaces.get(this.weapon.casings), this.stats);
    this.rolling.draw(mainPass, 'metal', this);
    this.drawMoving(mainPass, 'actors', depthTarget);
    this.rolling.draw(mainPass, 'paint', this);
    this.drawMoving(mainPass, 'coat', depthTarget);
    mainPass.end();
  }
}
