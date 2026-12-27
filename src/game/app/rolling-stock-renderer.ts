import { Euler, Matrix4, Quaternion, Sphere, Vector3 } from 'three';
import { MeshoptDecoder } from 'meshoptimizer';
import { clampSim, createSimRandom, smoothstepUnit } from '../core/sim-math-box-colliders';
import { TRAIN_RIDERS_BY_CAR, TrainRiderReactions, buildPartIndexBuffers } from './train-rider-poses';
import { PlatformLitterSheets } from '../core/platform-litter-sheets';
import { BulletMarkBins } from './light-field-contact-grids';
import { fetchGameAsset } from './station-transport-geometry-loader';
import { computeSolidPartCullBox, packInstanceRowsByPass, solidPartPassMask } from './pass-visibility-masks-culling';
import { GBUFFER_TARGET_FORMATS, HDR_COLOR_FORMAT, SUN_SHADOW_DEPTH_FORMAT } from './webgpu-device-toolkit';
import trainWindowsShader from '../shaders/train-windows.wgsl?raw';
import { MOVING_TRAIN_TRACK_X, STATION_Z_MARKERS_E6, TRAIN_COACH_LENGTH, TRAIN_COACH_Z_OFFSETS, TRAIN_DOOR_LEAF_TRAVEL, getTrainDoorRattleOffset } from '../core/train-glass-station-fire';
import { SPILLED_LUGGAGE_SPOTS } from '../core/platform-small-props-tumbling-body';
import { t } from '../i18n';

/** 5x7 dot-matrix glyphs for the platform departure board: five column bytes in hex per character. */
export const DEPARTURE_BOARD_GLYPHS: Record<string, string> = {
    A: "7e0909097e",
    B: "7f49494936",
    C: "3e41414122",
    D: "7f4141221c",
    E: "7f49494941",
    F: "7f09090901",
    G: "3e41495172",
    H: "7f0808087f",
    I: "00417f4100",
    J: "203040403f",
    K: "7f08142241",
    L: "7f40404040",
    M: "7f020c027f",
    N: "7f0408107f",
    O: "3e4141413e",
    P: "7f09090906",
    Q: "3e4151215e",
    R: "7f09192946",
    S: "4649494931",
    T: "01017f0101",
    U: "3f4040403f",
    V: "1f2040201f",
    W: "7f2018207f",
    X: "6314081463",
    Y: "0304780403",
    Z: "6151494543",
    0: "3e4551493e",
    1: "00427f4000",
    2: "4261514946",
    3: "2241494936",
    4: "1814127f10",
    5: "2745454539",
    6: "3e49494932",
    7: "0171090503",
    8: "3649494936",
    9: "264949493e",
    ":": "0000360000",
    ".": "0000606000",
    "!": "00005f0000",
    "-": "0808080808",
    ">": "0041221408",
    " ": "0000000000",
};
export const DEPARTURE_BOARD_WIDTH = 160;
export const DEPARTURE_BOARD_HEIGHT = 12;
export const padCountdownSeconds = (seconds: number): string =>
  String(Math.max(0, Math.ceil(seconds - 1e-6))).padStart(2, '0');

/** Formats a countdown as mm:ss (never more than one minute). */
export function formatBoardCountdown(seconds: number): string {
  const text = padCountdownSeconds(seconds);
  return text === '60' ? '01:00' : '00:' + text;
}

/** Departure board placements: x, y, z, yaw, pitch, roll. */
export const DEPARTURE_BOARD_PLACEMENTS = [
  [-6.846, 3.34, 12.944, 0.096, 0.021, -0.093],
  [-6.572, 3.009, -14.097, Math.PI, 0, 0],
  [6.238, 3.167, -7.653, Math.PI, 0, 0],
  [6.238, 3.167, 19.84, 0, 0, 0],
];

/** Text shown on the departure boards for the current train phase. */
export function departureBoardMessage(line: any, time: number): string {
  const remaining = line.remaining;
  switch (line.phase) {
    case 'warning':
      return line.last ? 'DERNIER MÉTRO    ' + formatBoardCountdown(remaining + 6) : 'TRAIN SANS ARRÊT    ' + formatBoardCountdown(remaining);
    case 'express':
      return 'ÉLOIGNEZ-VOUS DU BORD';
    case 'arrival':
      return 'NE PAS MONTER    ' + formatBoardCountdown(remaining);
    case 'unload':
      return remaining < 1.6 ? 'FERMETURE DES PORTES' : 'ÉVACUEZ LE QUAI';
    case 'assault':
      return remaining <= 5 ? 'FERMETURE DES PORTES' : 'DÉPART DANS    ' + formatBoardCountdown(remaining);
    case 'depart':
      return 'VOIE INTERDITE';
    default:
      return time % 19 < 15 ? 'SERVICE INTERROMPU' : 'STATION FERMÉE';
  }
}

/** Rasterises the departure board message into a small single-channel texture. */
export class DepartureBoardTexture {
  data = new Uint8Array(DEPARTURE_BOARD_WIDTH * DEPARTURE_BOARD_HEIGHT);
  declare g: any;
  declare texture: GPUTexture;
  declare last: string | undefined;

  constructor(gpu: any) {
    this.g = gpu;
    this.texture = gpu.texture(
      'Service status',
      DEPARTURE_BOARD_WIDTH,
      DEPARTURE_BOARD_HEIGHT,
      'r8unorm',
      1,
      1,
      GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
    );
  }

  set(text: string): void {
    if (this.last === text) return;
    this.last = text;
    this.data.fill(0);
    let column = 1 + Math.floor((DEPARTURE_BOARD_WIDTH - text.length * 6) * 0.5);
    for (const char of text) {
      const glyph = DEPARTURE_BOARD_GLYPHS[char === 'É' || char === 'Ê' ? 'E' : char];
      if (!glyph) throw Error(t('No glyph {character}', { character: char }));
      if (char === 'É' || char === 'Ê') {
        this.data[column + 2 + DEPARTURE_BOARD_WIDTH] = this.data[column + 1 + 2 * DEPARTURE_BOARD_WIDTH] = 255;
        if (char === 'Ê') this.data[column + 3 + 2 * DEPARTURE_BOARD_WIDTH] = 255;
      }
      for (let glyphColumn = 0; glyphColumn < 5; glyphColumn++) {
        const bits = parseInt(glyph.slice(2 * glyphColumn, 2 * glyphColumn + 2), 16);
        for (let row = 0; row < 7; row++)
          if (bits & (1 << row)) this.data[column + glyphColumn + (row + 3) * DEPARTURE_BOARD_WIDTH] = 255;
      }
      column += 6;
    }
    this.g.q.writeTexture({ texture: this.texture }, this.data, { bytesPerRow: DEPARTURE_BOARD_WIDTH }, [DEPARTURE_BOARD_WIDTH, DEPARTURE_BOARD_HEIGHT]);
  }
}

export const ROLLING_VERTEX_LAYOUT: any[] = [
  {
    arrayStride: 28,
    attributes: [
      { format: 'float32x3', shaderLocation: 0, offset: 0 },
      { format: 'snorm16x2', shaderLocation: 1, offset: 12 },
      { format: 'float32x2', shaderLocation: 2, offset: 16 },
      { format: 'unorm8x4', shaderLocation: 3, offset: 24 },
    ],
  },
];
export const ROLLING_SHADOW_VERTEX_LAYOUT = [{ arrayStride: 28, attributes: [ROLLING_VERTEX_LAYOUT[0].attributes[0], ROLLING_VERTEX_LAYOUT[0].attributes[2]] }];
export const stationPartPosition = new Vector3();
export const stationPartScale = new Vector3();
export const stationPartRotation = new Quaternion();
export const stationPartEuler = new Euler(0, 0, 0, 'YXZ');
export const stationPartMatrix = new Matrix4();
export const stationPartCullSphere = new Sphere();
export const STATION_QUARTER_TURN = Math.PI * 0.5;
export const DOOR_LEAF_SIDES = [-1, 1];
/** Maximum number of station part instances per frame. */
export const MAX_STATION_PART_INSTANCES = 1184;
/** Floats per instance row: a 4x4 matrix plus four parameters. */
export const STATION_PART_ROW_FLOATS = 20;
export const clampStationUnit = (value: number): number => clampSim(value, 0, 1);
export const isOverlayPartName = (name: string): boolean => /^(glass|ink|tags|window|cabink|cabglass)/.test(name);
export const isShadowCastingPartName = (name: string): boolean =>
  !isOverlayPartName(name) && !/^(detail|cabsign|cabexpress|paper|splinter|tracks|warning)/.test(name);
/** Scratch pose reused for every rider. */
export const riderScratchPose: any = {};
/** Seeded debris pieces thrown out when a ceiling panel hits the platform. */
export const PANEL_DEBRIS_PIECES = Array.from({ length: 44 }, (_unused, index) => {
  const random = createSimRandom(73211 + 27 * index);
  const angle = random() * 6.283;
  return {
    x: Math.cos(angle),
    z: Math.sin(angle),
    type: index % 7 === 0 ? 'splinter' : 'chunk',
    seed: random(),
    velocity: random() * 2.89 + 0.71,
    lift: 1.25 + random() * 3.04,
    q: random(),
    scale: 0.27 + random() * 0.87,
  };
});

/** Draws the train, its passengers, and the instanced station props (boards, litter, hazards). */
export class RollingStockRenderer {
  declare g: any;
  declare f: any;
  declare schedule: DepartureBoardTexture;
  declare riders: any;
  declare wake: any;
  declare enamel: any;
  declare laminate: any;
  declare layout: any[];
  declare data: Float32Array;
  declare buffer: GPUBuffer;
  declare byName: Record<string, any>;
  declare parts: any[];
  declare windows: any[];
  declare overlay: any[];
  declare solid: any[];
  declare forest: Uint32Array;
  declare vb: GPUBuffer;
  declare ib: GPUBuffer;
  declare casters: GPUBuffer;
  declare indexFormat: GPUIndexFormat;
  declare ink: any;
  declare crowd: any;
  declare bind: GPUBindGroup;
  declare metal: GPURenderPipeline;
  declare riderMetal: GPURenderPipeline;
  declare paint: GPURenderPipeline;
  declare sun: GPURenderPipeline;
  declare torch: GPURenderPipeline;
  declare paneLayout: GPUBindGroupLayout;
  declare glass: GPURenderPipeline;
  declare glassMap: GPUBindGroup;
  declare count: number;
  declare bits: number;

  constructor(gpu: any, frame: any, stoneLayout: GPUBindGroupLayout) {
    this.g = gpu;
    this.f = frame;
    this.schedule = new DepartureBoardTexture(gpu);
    this.riders = new TrainRiderReactions();
    this.wake = new PlatformLitterSheets();
    this.enamel = new BulletMarkBins(gpu, true);
    this.layout = [
      frame.layout,
      stoneLayout,
      gpu.layout('storage', 'texture', 'texture', 'texture', 'storage', 'texture'),
    ];
    this.data = new Float32Array(3 * STATION_PART_ROW_FLOATS * MAX_STATION_PART_INSTANCES);
    this.buffer = gpu.createBuffer('Train and station motion', GPUBufferUsage.STORAGE, this.data);
  }

  async load(): Promise<void> {
    const gpu = this.g;
    const [meshFile, lineBitmap, crowdBitmap] = await Promise.all([
      fetchGameAsset('rolling/express.mesh').then((response: Response) => response.arrayBuffer()),
      gpu.bitmap('rolling/line.webp'),
      gpu.bitmap('rolling/crowd.webp'),
      MeshoptDecoder.ready,
    ]);
    const headerBytes = new DataView(meshFile).getUint32(0, true);
    const {
      nv: vertexCount,
      nt: triangleCount,
      ranges: ranges,
      size: vertexBytes,
      indexBytes: indexBytes,
      trees: trees,
      faces: faces,
    } = JSON.parse(new TextDecoder().decode(new Uint8Array(meshFile, 4, headerBytes)));
    this.byName = ranges;
    this.parts = Object.values(ranges);
    this.windows = [];
    this.overlay = [];
    this.solid = [];
    for (const [name, part] of Object.entries<any>(ranges)) {
      (/^(glass|window|cabglass)/.test(name) ? this.windows : isOverlayPartName(name) ? this.overlay : this.solid).push(part);
      part.shadow = isShadowCastingPartName(name);
      part.base = new Uint32Array(3);
      part.drawCount = new Uint32Array(3);
      part.name = name;
      part.rider = /^(passenger|close)/.test(name);
    }
    const vertexData = new Uint8Array(vertexCount * 28);
    const indexData = new Uint8Array(triangleCount * 12);
    MeshoptDecoder.decodeVertexBuffer(vertexData, vertexCount, 28, new Uint8Array(meshFile, headerBytes + 4, vertexBytes));
    MeshoptDecoder.decodeIndexBuffer(
      indexData,
      triangleCount * 3,
      4,
      new Uint8Array(meshFile, headerBytes + vertexBytes + 4, indexBytes),
    );
    const vertexFloats = new Float32Array(vertexData.buffer);
    const indices = new Uint32Array(indexData.buffer);
    for (const part of this.solid) part.box = computeSolidPartCullBox(part, vertexFloats, indices);
    if (trees)
      this.forest = await packTrainTraceForest(
        meshFile.slice(4 + headerBytes + vertexBytes + indexBytes),
        trees,
        faces,
        vertexData,
        indexData,
      );
    this.vb = gpu.createBuffer('Passenger service', GPUBufferUsage.VERTEX, vertexData);
    const remapped = buildPartIndexBuffers(this.parts, vertexFloats, indices);
    this.indexFormat = remapped.format as GPUIndexFormat;
    this.ib = gpu.createBuffer('Train detail', GPUBufferUsage.INDEX, remapped.camera);
    this.casters = gpu.createBuffer('Coach silhouettes', GPUBufferUsage.INDEX, remapped.shadow);
    this.ink = gpu.image('Route boards and enamel plates', lineBitmap, true);
    lineBitmap.close?.();
    this.crowd = gpu.image('Passenger profiles', crowdBitmap, true);
    crowdBitmap.close?.();
  }

  stockMaterials(stockTexture: any): void {
    this.bind = this.g.bind(
      this.layout[2],
      this.buffer,
      this.ink,
      this.crowd,
      this.schedule.texture,
      this.enamel.buffer,
      stockTexture,
    );
  }

  async pipelines(shaderModule: GPUShaderModule, paintOptions: any): Promise<void> {
    const build = (label: string, vertexEntry: string, fragmentEntry: string | null, options?: any): any =>
      this.g.pipeline(label, shaderModule, this.layout, vertexEntry, fragmentEntry, fragmentEntry ? GBUFFER_TARGET_FORMATS : [], {
        buffers: fragmentEntry ? ROLLING_VERTEX_LAYOUT : ROLLING_SHADOW_VERTEX_LAYOUT,
        depth: true,
        reverse: !!fragmentEntry,
        ...options,
      });
    [this.metal, this.riderMetal, this.paint, this.sun, this.torch] = await Promise.all([
      build('Rolling stock', 'rolling', 'metalBody'),
      build('Passenger surfaces', 'rolling', 'passengerBody'),
      build('Coach windows', 'rolling', 'laminateBody', paintOptions),
      build('Passing sun', 'rollingSun', null, { depthFormat: SUN_SHADOW_DEPTH_FORMAT, slope: 1.55 }),
      build('Passing shadows', 'rollingTorch', null, { depthBias: 2, slope: 1.55 }),
    ]);
  }

  async panePipeline(shaderSource: string, stoneLayout: GPUBindGroupLayout): Promise<void> {
    const gpu = this.g;
    const paneLayout = (this.paneLayout = gpu.layout('texture:2d-array', 'texture', 'storage', 'storage'));
    const shaderModule = await gpu.module('Rolling glass', shaderSource + trainWindowsShader);
    const blend = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
    this.glass = await gpu.pipeline(
      'Carriage reflections',
      shaderModule,
      [this.f.layout, stoneLayout, paneLayout],
      'stockWindow',
      'movingTriplex',
      [HDR_COLOR_FORMAT],
      { buffers: ROLLING_VERTEX_LAYOUT, blend: { color: blend, alpha: blend }, writeMask: [7] },
    );
  }

  setupPanes(reflectionView: any, sceneView: any): void {
    this.laminate = new BulletMarkBins(this.g);
    this.glassMap = this.g.bind(this.paneLayout, reflectionView, sceneView, this.laminate.buffer, this.buffer);
  }

  drawPanes(pass: GPURenderPassEncoder, stats: any): void {
    if (!this.count) return;
    let bound = false;
    for (const part of this.windows) {
      const instances = part.n && part.drawCount[0];
      if (instances) {
        if (!bound) {
          pass.setPipeline(this.glass);
          pass.setBindGroup(2, this.glassMap);
          pass.setVertexBuffer(0, this.vb);
          pass.setIndexBuffer(this.ib, this.indexFormat);
          bound = true;
        }
        pass.drawIndexed(part.count, instances, part.start, part.vertexBase, part.base[0]);
        stats.calls++;
        stats.triangles += (part.count * instances) / 3;
      }
    }
  }

  /** Visibility bits for a bounding sphere: 1 = camera, 2 = torch shadow, 4 = sun shadow. */
  mask(x: number, y: number, z: number, radius: number): number {
    const frame = this.f;
    stationPartCullSphere.center.set(x, y, z);
    stationPartCullSphere.radius = radius;
    return (
      +frame.visible.intersectsSphere(stationPartCullSphere) |
      (frame.torchOn && frame.shadow.intersectsSphere(stationPartCullSphere) ? 2 : 0) |
      (frame.actorSun.intersectsSphere(stationPartCullSphere) ? 4 : 0)
    );
  }

  /** Queues one instance of a named mesh part with its transform and four shader parameters. */
  add(
    name: string,
    x: number,
    y: number,
    z: number,
    yaw: number = 0,
    pitch: number = 0,
    roll: number = 0,
    scale: number = 1,
    kind: number = 0,
    paramA: number = 0,
    paramB: number = 0,
    paramC: number = 0,
    bits: number = this.bits,
  ): void {
    const part = this.byName[name];
    const row = part.n;
    if (!part.shadow) bits &= 1;
    if (!bits) return;
    stationPartPosition.set(x, y, z);
    stationPartScale.setScalar(scale);
    stationPartRotation.setFromEuler(stationPartEuler.set(pitch, yaw, roll));
    stationPartMatrix.compose(stationPartPosition, stationPartRotation, stationPartScale);
    if (part.box) bits = solidPartPassMask(part, stationPartMatrix, bits, this.f, kind === 2 ? MOVING_TRAIN_TRACK_X : undefined);
    if (!bits) return;
    if (!part.rows || part.rows.length < (row + 1) * STATION_PART_ROW_FLOATS) {
      const grownRows = new Float32Array(Math.max(4 * STATION_PART_ROW_FLOATS, (row + 1) * STATION_PART_ROW_FLOATS * 2));
      if (part.rows) grownRows.set(part.rows);
      const grownMasks = new Uint8Array(grownRows.length / STATION_PART_ROW_FLOATS);
      if (part.masks) grownMasks.set(part.masks);
      part.masks = grownMasks;
      part.rows = grownRows;
    }
    const rows = part.rows;
    const offset = row * STATION_PART_ROW_FLOATS;
    stationPartMatrix.toArray(rows, offset);
    rows[offset + 16] = kind;
    rows[offset + 17] = paramA;
    rows[offset + 18] = paramB;
    rows[offset + 19] = paramC;
    part.masks[row] = bits;
    part.mask |= bits;
    part.common &= bits;
    part.n++;
  }

  /** Queues the three carriages, their doors and their passengers. */
  cars(state: any, cameraPosition: Vector3): void {
    const line = state.line;
    const time = state.time;
    const trainZ = line.z;
    this.laminate.carriage(this.g, line, time);
    this.enamel.carriage(this.g, line, time);
    if (line.last || line.opening) this.riders.update(line, time);
    for (let car = 0; car < 3; car++) {
      const carZ = trainZ + TRAIN_COACH_Z_OFFSETS[car];
      const sway = getTrainDoorRattleOffset(time, line.speed, car);
      const carX = MOVING_TRAIN_TRACK_X + sway.x;
      const carY = sway.y;
      const distance = Math.max(0, Math.abs(carZ - cameraPosition.z) - 7.512);
      const carBits = (this.bits = this.mask(carX, 0.87, carZ, 8.52));
      if (!carBits || Math.abs(carZ) > 87) continue;
      const addCarPart = (name: string, offsetZ: number = 0, yaw: number = 0, paramA: number = 0): void =>
        this.add(name, carX, carY, carZ + offsetZ, yaw, 0, 0, 1, 1, paramA, car, trainZ);
      addCarPart('body');
      if (distance < 39) addCarPart('inside');
      if (distance < 29) addCarPart('detail');
      if (distance < 31) addCarPart('bogie');
      addCarPart('glass');
      addCarPart('ink');
      if (car < 2) addCarPart('joint', TRAIN_COACH_LENGTH * 0.5);
      if (car !== 1) {
        const end = car - 1;
        for (const cabPart of [car ? 'front' : 'back', 'ink', 'glass', line.last || line.opening ? 'sign' : 'express'])
          addCarPart('cab' + cabPart, end * (TRAIN_COACH_LENGTH * 0.5 - 0.294), car ? 0 : Math.PI);
      }
      for (const leaf of DOOR_LEAF_SIDES) {
        const slide = leaf * line.open * TRAIN_DOOR_LEAF_TRAVEL;
        for (const doorPart of ['slide', 'window', 'tags']) addCarPart(doorPart + leaf, slide, 0, leaf);
      }
      if (!(!(line.last || line.opening) || distance > 39 || !(carBits & 3)))
        for (const rider of TRAIN_RIDERS_BY_CAR[car]) {
          if (!rider.front && distance > 12) continue;
          this.riders.pose(rider, riderScratchPose);
          const riderX = carX + riderScratchPose.x;
          const riderZ = carZ + riderScratchPose.z;
          const closeUp =
            rider.front &&
            (riderX - cameraPosition.x) ** 2 + (riderZ - cameraPosition.z) ** 2 < 57 &&
            this.byName['close' + rider.id];
          this.add(
            (closeUp ? 'close' : 'passenger') + rider.id,
            riderX,
            carY + riderScratchPose.y,
            riderZ,
            riderScratchPose.yaw,
            riderScratchPose.pitch,
            riderScratchPose.roll,
            rider.height,
            2,
            rider.phase,
            riderScratchPose.impact,
            rider.id + 0.5 * riderScratchPose.cover,
            carBits & 3,
          );
        }
    }
  }

  /** Queues the loose paper sheets stirred up by passing trains. */
  notices(state: any, delta: number): void {
    const cameraPosition = this.f.camera.position;
    const lowDetail = this.f.values[183] < 1;
    this.wake.update(state, delta, lowDetail);
    for (const sheet of this.wake.sheets) {
      if (sheet.hidden || sheet.p.distanceToSquared(cameraPosition) > (sheet.active ? 529 : lowDetail ? 63 : 179))
        continue;
      const { x, y, z } = sheet.p;
      stationPartCullSphere.center.copy(sheet.p);
      stationPartCullSphere.radius = 0.19 * sheet.scale;
      if (this.f.visible.intersectsSphere(stationPartCullSphere))
        this.add('paper', x, y, z, sheet.yaw, sheet.pitch, sheet.roll, sheet.scale, 6, sheet.phase, sheet.speed, sheet.lifted, 1);
    }
  }

  /** Queues a falling ceiling panel, its two halves and the debris it throws. */
  panel(source: any): void {
    const { x, y, z, age, fall, seed } = source;
    this.add('ties', x, y, z);
    for (const side of DOOR_LEAF_SIDES) {
      const fallSquared = fall * fall;
      const shake = age > -0.959 && age < 0 ? 0.039 * Math.sin(age * 56) : 0;
      const sinceLanding = Math.max(0, age - Math.sqrt((y - 0.14) / 4.905));
      const bounce = Math.max(0, Math.sin(Math.min(1, sinceLanding * 3.31) * Math.PI)) * 0.151;
      const tilt = 0.181 * Math.sin(fall * Math.PI) + 0.038 * fallSquared;
      const panelY = y * (1 - fallSquared) + 0.139 * fallSquared + bounce + shake * side;
      this.add(
        'panel' + side,
        x + side * (0.534 + 0.124 * fallSquared),
        panelY,
        z + 0.06 * side * fallSquared,
        (seed - 0.55) * fallSquared * 0.48,
        tilt * side * 0.66,
        -side * (tilt + shake),
        1,
        3,
        age > -0.959 && age < 0 ? 0.5 + 0.49 * Math.sin(age * 49) : 0,
      );
      if (age > 0 && age < 1.45)
        this.add('chunk', x + side * 0.569, panelY + 0.21, z - 0.45, 0.3, age * 3.5, age * 6, 0.955);
    }
    if (!source.fired) return;
    const sinceImpact = age - Math.sqrt((y - 0.14) / 4.905);
    for (const piece of PANEL_DEBRIS_PIECES) {
      const flight = Math.max(0, sinceImpact - piece.seed * 0.081);
      const progress = Math.min(1, flight / (0.63 + piece.seed * 0.53));
      const spread = progress * (2 - progress) * piece.velocity;
      const firstArc = Math.max(0, piece.lift * flight - 6.3 * flight * flight);
      const afterLanding = flight - piece.lift / 6.3;
      const height =
        firstArc + (afterLanding > 0 ? Math.max(0, piece.lift * 0.32 * afterLanding - 5.2 * afterLanding * afterLanding) : 0);
      const pieceZ = z + piece.z * (1.34 + spread);
      const pieceX = x + piece.x * (1 + spread);
      if (!(Math.abs(pieceX) < 3.56 || Math.abs(pieceX) > 9.3 || Math.abs(pieceZ) > 29.7))
        this.add(
          piece.type,
          pieceX,
          0.007 + piece.scale * 0.031 + height,
          pieceZ,
          (piece.seed + progress) * 17,
          progress * 8.1,
          progress * 5.2,
          piece.scale,
        );
    }
  }

  /** Queues departure boards, track sections and the station's hazard props. */
  service(state: any): void {
    const line = state.line;
    const time = state.time;
    this.schedule.set(departureBoardMessage(line, time));
    const alarm = line.alarm > 0 || line.phase === 'express' || (line.assault && line.remaining <= 5);
    for (const [x, y, z, yaw, pitch, roll] of DEPARTURE_BOARD_PLACEMENTS) {
      this.bits = this.mask(x, y - 0.434, z, 1.48);
      this.add('schedule', x, y, z, yaw, pitch, roll, 1, 5, Math.abs(z), +alarm);
    }
    for (const trackZ of STATION_Z_MARKERS_E6) {
      this.bits = this.mask(3.63, 0.041, trackZ, 0.71);
      this.add('tracks', 3.649, 0.023, trackZ, -STATION_QUARTER_TURN);
    }
    for (const source of line.damage.sources) {
      const { x, y, z, kind, age, fired } = source;
      const wallYaw = -Math.sign(x) * STATION_QUARTER_TURN;
      this.bits = this.mask(x, y, z, kind === 'panel' ? 8 : kind === 'water' ? 3.7 : 1.84);
      if (this.bits) {
        if (kind === 'panel') this.panel(source);
        if (kind === 'water') {
          this.add('main', x, y, z, wallYaw);
          if (!fired) this.add('valve', x, y, z, wallYaw, 0, source.seed * 2);
          else {
            const blown = clampStationUnit(age * 0.99);
            this.add(
              'valve',
              x - Math.sign(x) * blown * 2.49,
              Math.max(0.198, y + 1.17 * blown - 4.93 * blown * blown),
              z - 0.37 * blown,
              wallYaw + blown * 4.8,
              blown * 7.82,
              4 * blown,
            );
          }
        }
        if (kind === 'arc') {
          this.add('arc', x, y, z, wallYaw);
          const swing = fired ? smoothstepUnit(clampStationUnit(age * 3.46)) : 0;
          this.add(
            'fuse',
            x - Math.sign(x) * swing * 0.114,
            y - 0.077 * swing,
            z + swing * 0.331,
            wallYaw + 0.009 * Math.sin(22 * time) * swing,
            -0.38 * swing,
            -0.73 * swing,
          );
        }
        if (kind === 'fuel' && !fired) {
          const cosYaw = Math.cos(source.yaw);
          const sinYaw = Math.sin(source.yaw);
          for (const side of DOOR_LEAF_SIDES) {
            const reach = (source.d * 0.5 + 0.018) * side;
            this.add(
              'warning',
              x + sinYaw * reach,
              y + 0.083,
              z + cosYaw * reach,
              source.yaw + (side < 0 ? Math.PI : 0),
              0,
              0,
              0.862,
            );
          }
        }
      }
    }
  }

  /** Queues fixed platform litter and the breakable debris near the camera. */
  litter(line: any): void {
    const { x: cameraX, z: cameraZ } = this.f.camera.position;
    for (const [name, x, z, yaw] of SPILLED_LUGGAGE_SPOTS)
      if (!((x - cameraX) ** 2 + (z - cameraZ) ** 2 > 529)) {
        this.bits = this.mask(x, 0.143, z, 0.772);
        this.add(name, x, 0, z, yaw, 0, 0, 1, name === 'trunk' ? 4 : 0);
      }
    const addNearby = (items: any[], maxDistanceSquared: number): void => {
      for (const item of items)
        if (!(item.broken || (item.x - cameraX) ** 2 + (item.z - cameraZ) ** 2 > maxDistanceSquared)) {
          this.bits = this.mask(item.x, item.y, item.z, item.radius + item.l + 0.06);
          this.add(item.name, item.x, item.y, item.z, item.yaw, item.pitch, item.roll, item.scale);
        }
    };
    addNearby(line.debris.items, 225);
    addNearby(line.debris.chips, 39);
  }

  /** Rebuilds the instance buffer for this frame. */
  prepare(state: any, delta: number): void {
    this.count = 0;
    for (const part of this.parts) {
      part.n = 0;
      part.mask = 0;
      part.common = 7;
    }
    if (!state.line?.enabled) return;
    this.service(state);
    this.litter(state.line);
    this.notices(state, delta);
    if (state.line.active) this.cars(state, this.f.camera.position);
    let rowsWritten = 0;
    for (const part of this.parts)
      if (part.n) {
        this.count += part.n;
        if (this.count > MAX_STATION_PART_INSTANCES) throw Error(t('Station part budget exceeded'));
        rowsWritten = packInstanceRowsByPass(part, this.data, rowsWritten, STATION_PART_ROW_FLOATS);
      }
    if (rowsWritten) this.g.q.writeBuffer(this.buffer, 0, this.data, 0, rowsWritten * STATION_PART_ROW_FLOATS);
  }

  /** Draws one pass: 'metal', 'paint', 'sun' or 'torch'. */
  draw(pass: GPURenderPassEncoder, passName: string, scene: any): void {
    if (!this.count) return;
    const view = passName === 'sun' ? 2 : passName === 'torch' ? 1 : 0;
    let riderPipeline: any = false;
    pass.setPipeline((this as any)[passName]);
    pass.setBindGroup(0, this.f.bind);
    pass.setBindGroup(1, scene.stoneBind);
    pass.setBindGroup(2, this.bind);
    pass.setVertexBuffer(0, this.vb);
    pass.setIndexBuffer(view ? this.casters : this.ib, this.indexFormat);
    for (const part of passName === 'paint' ? this.overlay : this.solid) {
      const instances = part.n && part.drawCount[view];
      if (instances) {
        if (passName === 'metal' && riderPipeline !== part.rider) {
          riderPipeline = part.rider;
          pass.setPipeline(riderPipeline ? this.riderMetal : this.metal);
        }
        pass.drawIndexed(part.count, instances, part.start, part.vertexBase, part.base[view]);
        scene.stats.calls++;
        scene.stats.triangles += (part.count * instances) / 3;
      }
    }
  }
}

/**
 * Unpacks the gzipped ray-tracing trees appended to the train mesh and lays out one buffer:
 * tree roots, tree nodes, triangles, then vertices.
 */
export async function packTrainTraceForest(
  compressedNodes: ArrayBuffer,
  trees: number[][],
  faceCount: number,
  vertexData: Uint8Array,
  indexData: Uint8Array,
): Promise<Uint32Array> {
  const stream = new Blob([compressedNodes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const nodes = new Uint32Array(await new Response(stream).arrayBuffer());
  const faceIndices = new Uint32Array(indexData.buffer, 0, faceCount * 3);
  const vertexWords = new Uint32Array(vertexData.buffer);
  let vertexCount = 0;
  for (let i = 0; i < faceIndices.length; i++) vertexCount = Math.max(vertexCount, faceIndices[i] + 1);
  const faceBase = trees.length + nodes.length / 4;
  const vertexBase = faceBase + faceCount;
  const packed = new Uint32Array((vertexBase + vertexCount * 2) * 4);
  for (let tree = 0; tree < trees.length; tree++) {
    const [rootNode, rootInfo] = trees[tree];
    packed.set([trees.length + rootNode, rootInfo, faceBase, vertexBase], tree * 4);
  }
  packed.set(nodes, 4 * trees.length);
  for (let face = 0; face < faceCount; face++) {
    const offset = (faceBase + face) * 4;
    packed[offset] = faceIndices[face * 3];
    packed[offset + 1] = faceIndices[face * 3 + 1];
    packed[offset + 2] = faceIndices[face * 3 + 2];
  }
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const offset = vertexBase * 4 + vertex * 8;
    const source = vertex * 7;
    for (let word = 0; word < 7; word++) packed[offset + word] = vertexWords[source + word];
  }
  return packed;
}

/** Splits each cell's bounding tree into draw clusters of at most `maxTriangles` triangles. */
export function buildCellDrawClusters(
  cells: any[],
  tree: any,
  maxTriangles: number = 128,
): { clusters: Uint32Array; indices: number; detail: any[] } {
  const clusterWords = new Uint32Array(tree.length);
  const clusterFloats = new Float32Array(clusterWords.buffer);
  const detailCells: any[] = [];
  let cursor = 0;
  let detailId = 0;
  let indexTotal = 0;
  function emit(node: number, start: number, end: number): void {
    const nodeOffset = node * 8;
    const indexCount = end - start;
    if (indexCount <= 3 * maxTriangles || tree[nodeOffset + 7]) {
      clusterFloats[cursor] = tree[nodeOffset];
      clusterFloats[cursor + 1] = tree[nodeOffset + 1];
      clusterFloats[cursor + 2] = tree[nodeOffset + 2];
      clusterWords[cursor + 3] = start;
      clusterFloats[cursor + 4] = tree[nodeOffset + 3];
      clusterFloats[cursor + 5] = tree[nodeOffset + 4];
      clusterFloats[cursor + 6] = tree[nodeOffset + 5];
      clusterWords[cursor + 7] = (detailId << 16) | indexCount;
      cursor += 8;
      return;
    }
    const left = node + 1;
    const right = tree[left * 8 + 7] ? left + 1 : tree[left * 8 + 6];
    let firstRightLeaf = right;
    while (!tree[firstRightLeaf * 8 + 7]) firstRightLeaf++;
    const split = tree[firstRightLeaf * 8 + 6];
    emit(left, start, split);
    emit(right, split, end);
  }
  for (const cell of cells)
    if (!(cell.kind > 1)) {
      detailId = cell.kind === 1 ? detailCells.push(cell) : 0;
      emit(cell.root, cell.start, cell.start + cell.count);
      indexTotal += cell.count;
    }
  return { clusters: clusterWords.subarray(0, cursor), indices: indexTotal, detail: detailCells };
}
