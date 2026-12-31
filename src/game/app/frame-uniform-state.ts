import {
  Box3,
  Frustum,
  Matrix4,
  OrthographicCamera,
  PerspectiveCamera,
  Quaternion,
  Vector3,
  WebGPUCoordinateSystem,
} from 'three';
import { MAX_STATION_FIRES, MOVING_TRAIN_HULL_HALF_LENGTH, MOVING_TRAIN_TRACK_X, StationFireSet, TRAIN_AWAY_Z, TRAIN_COACH_HALF_WIDTH, TRAIN_DOOR_LEAF_TRAVEL, getArcadeWaveIntensity, getDarknessAttenuation, getLatestTrainGlassHole, getTrainDoorRattleOffset, guessStationLightSourceRadius } from '../core/train-glass-station-fire';
import { LOCAL_LIGHT_BLOCK_FLOATS, LocalLightSelector } from './local-light-selector';
import { clampSim } from '../core/sim-math-box-colliders';
import { STATION_FLOOR_ELLIPSE_ZONES } from '../core/station-layout-collision';
import { ViewmodelBodySway, getViewmodelFieldOfView } from '../core/weapon-viewmodel-pose';
import { BROKEN_LIGHT_UNIFORM_FLOATS, BrokenStationLights } from '../core/broken-station-light-fixtures';
import { SUPPLY_LAMP_UNIFORM_FLOATS, SupplyCrateLamps } from './supply-crate-lamps';
import { WaterSplashTracker } from './reflection-probes-water-splashes';
import { sampleTitleTourView, temporalJitterOffset } from './title-flyby-jitter';
import { RENDER_QUALITY_TIERS, stepCountForRenderRate } from './render-quality-governor';
import { boxInHeadlampBeam, boxTouchesTorchCone, collectVisibleCellRanges, trainSweepInFrustum } from './pass-visibility-masks-culling';

export const MOTION_HISTORY_FLOATS = 56;
export const IDENTITY_RECEIVER_MATRIX = new Matrix4();

/** Previous-frame view model and rail state, written for temporal reprojection. */
export class ViewModelMotionHistory {
  oldReceiver = new Matrix4();
  oldLens = new Matrix4();
  current = new Matrix4();
  map = new Matrix4();
  mounts = new Float32Array(6);
  declare u: number | undefined;
  declare v: number | undefined;
  declare x: number | undefined;
  declare y: number | undefined;
  declare z: number | undefined;
  declare line: boolean;
  declare railZ: number;
  declare open: number;
  declare arm: any;
  declare flash: number | undefined;
  declare mode: any;

  write(values: Float32Array, offset: number, frame: any, weapon: any, viewModel: any, mode: any): void {
    const handProjection: Matrix4 = frame.hand.projectionMatrix;
    const receiverMatrix: Matrix4 = viewModel?.matrixWorld ?? IDENTITY_RECEIVER_MATRIX;
    const sameMode: any = frame.history && mode === this.mode;
    const sameWeapon: any = sameMode && weapon.weapon === this.arm;
    const jitterU: number = frame.camera.projectionMatrix.elements[8] * -0.5;
    const jitterV: number = frame.camera.projectionMatrix.elements[9] * 0.5;
    values.set([jitterU, jitterV, this.u ?? 0, this.v ?? 0], offset);
    values.set([this.x ?? 0, this.y ?? 0, this.z ?? 0, +sameWeapon], offset + 4);
    const railVisible = values[343] > 0.001;
    const railContinuous: any = sameMode && this.line && railVisible && Math.abs(this.railZ - values[341]) < 5.3;
    values.set(
      [
        railContinuous ? this.railZ - values[341] : 0,
        railContinuous ? (this.open - values[344]) * TRAIN_DOOR_LEAF_TRAVEL : 0,
        +!!railContinuous,
        Math.abs((this.flash ?? 0) - values[155]),
      ],
      offset + 8,
    );
    for (let coach = 0; coach < 3; coach++) {
      const mount = getTrainDoorRattleOffset(values[176], values[345], coach);
      const at = offset + 12 + coach * 4;
      values[at] = railContinuous ? this.mounts[2 * coach] - mount.x : 0;
      values[at + 1] = railContinuous ? this.mounts[2 * coach + 1] - mount.y : 0;
      this.mounts[2 * coach] = mount.x;
      this.mounts[2 * coach + 1] = mount.y;
    }
    this.current.copy(receiverMatrix).invert();
    this.map.multiplyMatrices(this.oldLens, this.oldReceiver).multiply(this.current);
    this.map.toArray(values, offset + 24);
    this.oldLens.toArray(values, offset + 40);
    this.oldReceiver.copy(receiverMatrix);
    this.oldLens.copy(handProjection);
    this.u = jitterU;
    this.v = jitterV;
    this.x = values[128];
    this.y = values[129];
    this.z = values[130];
    this.line = railVisible;
    this.railZ = values[341];
    this.open = values[344];
    this.arm = weapon.weapon;
    this.flash = values[155];
    this.mode = mode;
  }
}
export const LINE_HAZARD_SLOTS = 14;
export const LINE_SHOT_SLOTS = 16;
export const FRAME_LINE_OFFSET = 340;
export const FRAME_FLAMES_OFFSET = FRAME_LINE_OFFSET + 24 + 8 * LINE_HAZARD_SLOTS + 4 * LINE_SHOT_SLOTS;
export const FRAME_SMOKE_OFFSET = FRAME_FLAMES_OFFSET + 8 * MAX_STATION_FIRES;
export const FRAME_MOTION_HISTORY_OFFSET = FRAME_SMOKE_OFFSET + LOCAL_LIGHT_BLOCK_FLOATS;
export const FRAME_FIXTURES_OFFSET = FRAME_MOTION_HISTORY_OFFSET + MOTION_HISTORY_FLOATS + 16 + 4;

/** Writes the line (train), hazard and hotspot block of the frame uniforms; returns the outage level they call for. */
export function writeLineFrameUniforms(values: Float32Array, state: any, idle: any, options: any): number {
  const line = state.line;
  const lineEnabled = !idle && line?.enabled;
  const lineActive = lineEnabled && line.active;
  const hotspot = !idle && state.arcade?.hotspot;
  const hotspotRadius = hotspot?.radius || 0;
  const time = state.time;
  const damageOutage = (lineEnabled && line.damage.outage) || 0;
  const overdrive = (lineEnabled && state.arcade?.overdrive) || 0;
  const overdriveKick = overdrive > 0 ? clampSim(1 - ((state.arcade.duration ?? 7) - overdrive) / 0.45, 0, 1) : 0;
  const alarm = lineEnabled ? line.alarm : 0;
  const lineEndZ = lineActive ? line.z + MOVING_TRAIN_HULL_HALF_LENGTH : TRAIN_AWAY_Z;
  const headlightLevel = lineActive ? (line.assault || line.phase === 'unload' ? 0.24 : 1) : 0;
  const lineElapsed = line?.elapsed || 0;
  const alarmPulse = alarm * clampSim(0.47 + Math.sin(time * 12) * 0.75, 0, 1);
  const alarmFlicker = alarm * clampSim(Math.sin(lineElapsed * 15.34) + Math.sin(lineElapsed * 26.22) * 0.63, 0, 1);
  let hazardCount = 0;
  let shotCount = 0;
  const hazardBase = FRAME_LINE_OFFSET + 24;
  if (lineEnabled)
    for (const hazard of line.damage.active) {
      if (hazard.kind === 'panel' || !hazard.fired || !hazard.radius) continue;
      const at = hazardBase + hazardCount++ * 8;
      values[at] = hazard.dx;
      values[at + 1] = hazard.floor;
      values[at + 2] = hazard.dz;
      values[at + 3] = hazard.radius;
      values[at + 4] = hazard.kind === 'water' ? 0 : hazard.kind === 'fuel' ? 1 : 2;
      values[at + 5] = hazard.age;
      values[at + 6] = hazard.power;
      values[at + 7] = hazard.charged || 0;
    }
  if (lineActive)
    for (let i = line.shots.length - 1; i >= 0 && shotCount < LINE_SHOT_SLOTS; i--) {
      const shot = line.shots[i];
      const pos = shot.pos;
      if (Math.abs(pos.z + line.z - state.camera.z) > 25) continue;
      const at = hazardBase + 8 * LINE_HAZARD_SLOTS + shotCount++ * 4;
      const mount = shot.coach == null ? null : getTrainDoorRattleOffset(time, line.speed, shot.coach);
      values[at] = pos.x + (mount?.x || 0);
      values[at + 1] = pos.y + (mount?.y || 0);
      values[at + 2] = pos.z + (shot.leaf || 0) * TRAIN_DOOR_LEAF_TRAVEL * line.open;
      values[at + 3] = shot.material === 'glass' ? -(shot.gap || 0.165) : shot.weapon === 'marksman' ? 0.058 : 0.035;
    }
  values.set(
    [
      MOVING_TRAIN_TRACK_X,
      lineActive ? line.z : TRAIN_AWAY_Z,
      lineEndZ,
      headlightLevel,
      lineActive ? line.open : 0,
      lineActive ? line.speed : 0,
      alarmPulse,
      lineEnabled ? line.surge : 0,
      hazardCount,
      shotCount,
      lineEnabled ? line.rush : 0,
      lineEnabled ? line.rumble : 0,
      hotspot?.x || 0,
      hotspot?.y || 0,
      hotspot?.z || 0,
      hotspot?.active ? -hotspotRadius : hotspotRadius,
      Math.min(1, overdrive * 2.5),
      lineEnabled && options.rain !== false && options.weather !== 0 ? line.wet : 0,
      overdriveKick * overdriveKick,
      options.motion ?? 1,
      hotspot?.remaining || 0,
      alarm,
      lineActive && (line.last || line.opening) ? 1 : 0,
      alarmFlicker,
    ],
    FRAME_LINE_OFFSET,
  );
  values[FRAME_FIXTURES_OFFSET - 2] = hotspot ? hotspot.remaining / hotspot.duration : 0;
  return Math.max(damageOutage, 0.68 * alarmFlicker);
}

/** Camera shake from the passing line. */
export function applyLineCameraShake(camera: PerspectiveCamera, state: any, options: any): void {
  const line = state.line;
  if (!line?.enabled) return;
  const motion = Math.min(1, options.motion ?? state.options.motion ?? 1);
  const time = state.time;
  const shake = motion * line.shake;
  const rumble = motion * line.rumble;
  const rush = motion * line.rush;
  camera.rotation.x +=
    (0.00142 * rumble + shake * 0.0041) * Math.sin(time * 86.3) + 0.0014 * rush * Math.sin(time * 22);
  camera.rotation.z +=
    (0.0017 * rumble + shake * 0.0096) * Math.sin(time * 49.13) + 0.0036 * rush * Math.sin(time * 17.4);
  camera.position.y += (0.0035 * rumble + 0.011 * shake) * Math.sin(time * 63.315);
}

interface SignalLightOrigin {
  x: number;
  y: number;
  z: number;
  coach: number | null;
  open?: number;
  apertures?: any;
}

/** Tracks which of the three shadowed signal lights (two flares, one blast) moved and need re-tracing. */
export class SignalShadowTracker {
  origins: SignalLightOrigin[] = Array.from({ length: 3 }, () => ({ x: Infinity, y: 0, z: 0, coach: null }));

  update(values: Float32Array, burstAge: number, line: any): number {
    let traceCount = 0;
    for (let slot = 0; slot < 3; slot++) {
      const base = slot === 2 ? 268 : 188 + slot * 4;
      const origin = this.origins[slot];
      values[272 + slot] = 0;
      if (values[275] < 0.5 || (slot === 2 ? burstAge < 0 || burstAge > 0.91 : values[base + 3] < 0.001)) {
        origin.x = Infinity;
        continue;
      }
      const x = values[base];
      const y = values[base + 1];
      const z = values[base + 2];
      const lineDistance = Math.abs(z - (line?.z || 0));
      let coach: number | null = null;
      let open = 0;
      let apertures: any;
      if (line?.active && Math.abs(x - MOVING_TRAIN_TRACK_X) < 11 + TRAIN_COACH_HALF_WIDTH && lineDistance < MOVING_TRAIN_HULL_HALF_LENGTH + 11) {
        open = line.open || 0;
        apertures = getLatestTrainGlassHole(line);
        coach = lineDistance < MOVING_TRAIN_HULL_HALF_LENGTH - 11 && !open && !apertures ? Infinity : line.z;
      }
      if (
        (x - origin.x) ** 2 + (y - origin.y) ** 2 + (z - origin.z) ** 2 > 625e-6 ||
        origin.coach !== coach ||
        origin.open !== open ||
        origin.apertures !== apertures
      ) {
        origin.open = open;
        origin.apertures = apertures;
        origin.x = x;
        origin.y = y;
        origin.z = z;
        origin.coach = coach;
        values[272 + slot] = 1;
        traceCount = slot + 1;
      }
    }
    return traceCount;
  }
}
export const WORLD_UP_DIRECTION_FRAME_UNIFORM = { x: 0, y: 1, z: 0 };

interface LensRainDrop {
  x: number;
  y: number;
  radius: number;
  seed: number;
  start: number;
  previous: number;
  sx: number;
  sy: number;
}

/** Things on the visor: blood stains, powder haze and rain drops. */
export class VisorCoverState {
  declare events: WeakSet<object>;
  declare stains: number[][];
  declare drops: LensRainDrop[];
  declare seed: number;
  declare nextDrop: number;
  declare exposed: any;
  declare powder: number;
  declare last: number;

  constructor() {
    this.clear();
  }

  clear(): void {
    this.events = new WeakSet();
    this.stains = [];
    this.drops = [];
    this.seed = 719333;
    this.nextDrop = 0;
    this.exposed = false;
    this.powder = 0;
    this.last = -1;
  }

  roll(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  rain(state: any, values: Float32Array): void {
    const camera = state.camera;
    const time: number = state.time;
    const drops = this.drops;
    while (drops.length && time - drops[0].start > 4.18) drops.shift();
    if (time >= this.nextDrop) {
      this.nextDrop = time + 0.138;
      const underOpening = STATION_FLOOR_ELLIPSE_ZONES.some(
        (opening: any) => ((camera.x - opening.x) / opening.rx) ** 2 + ((camera.z - opening.z) / opening.rz) ** 2 < 0.77,
      );
      const wet = state.line?.wet || 0;
      this.exposed = wet > 0.24 || (underOpening && !state.trace(camera, WORLD_UP_DIRECTION_FRAME_UNIFORM, 8));
      if (this.exposed) {
        const lookUp = Math.max(0, Math.sin(camera.pitch));
        this.nextDrop = time + (0.14 + this.roll() * 0.54) / (1 + lookUp * 0.871 + wet * 2.1);
        const dropX = (this.roll() > 0.5 ? 1 : -1) * (0.138 + this.roll() * 0.313);
        const dropY = this.roll() * 0.741 - 0.451;
        const dropRadius = 0.0047 + 0.012 * this.roll() ** 1.74;
        if (drops.length === 6) drops.shift();
        drops.push({
          x: dropX,
          y: dropY,
          radius: dropRadius,
          seed: this.roll() * 5,
          start: time,
          previous: time,
          sx: 0,
          sy: 0,
        });
      }
    }
    const aspect = values[186] / values[187];
    let at = 316;
    for (const drop of drops) {
      const age = time - drop.start;
      const slideAge = Math.max(0, age - 0.52 - drop.seed * 0.17);
      const weight = drop.radius * 72;
      const slide =
        weight * weight * slideAge * 0.054 * Math.max(0.13, Math.cos(camera.pitch)) * Math.max(0, time - drop.previous);
      drop.previous = time;
      drop.sx += slide * Math.sin(camera.roll);
      drop.sy += slide * Math.cos(camera.roll);
      const screenX = drop.x * aspect + 0.0028 * Math.sin(drop.seed + age * 2.7) + drop.sx;
      values[at++] = screenX;
      values[at++] = drop.y + drop.sy;
      values[at++] = drop.radius * (1 + 0.168 * Math.exp(-age * 18) * Math.sin(age * 58));
      values[at++] = age + 0.001;
    }
    values[254] = drops.length;
  }

  update(state: any, live: any, values: Float32Array, rainEnabled: any): void {
    const camera = state.camera;
    const dt = this.last < 0 ? 0 : Math.max(0, state.time - this.last);
    this.last = state.time;
    this.powder = Math.max(
      (state.line?.rush || 0) * 0.45,
      this.powder * Math.exp(-dt * (0.061 + 0.15 * (state.line?.wet || 0))),
    );
    if (live)
      for (const event of state.events) {
        if (this.events.has(event)) continue;
        this.events.add(event);
        if (
          (event.type === 'failure' && (event.kind === 'fuel' || event.kind === 'panel')) ||
          event.type === 'breach' ||
          event.type === 'wallSlam'
        ) {
          const distanceSquared =
            (event.pos.x - camera.x) ** 2 + (event.pos.y - camera.y) ** 2 + (event.pos.z - camera.z) ** 2;
          this.powder = Math.min(1, this.powder + Math.max(0, 1 - distanceSquared / 53) * 0.827);
        }
        const isHurt = event.type === 'hurt';
        const isFleshHit =
          event.type === 'hit' && event.armor !== 'blocked' && event.weapon !== 'fire' && event.weapon !== 'arc';
        if (!isHurt && !isFleshHit) continue;
        const dx = event.pos.x - camera.x;
        const dz = event.pos.z - camera.z;
        const distance = Math.hypot(dx, dz, event.pos.y - camera.y);
        if (!isHurt && (!event.kill || distance > 2.65)) continue;
        const bearing = Math.atan2(dx, -dz) + camera.yaw;
        const hash = event.time * 719.1 + (event.id ?? 0) * 12.281;
        const wobble = Math.sin(hash) * 0.21;
        const angle = isHurt ? event.angle + wobble : Math.PI * 0.61 * Math.sign(Math.sin(bearing) || 1) + wobble;
        const stains = this.stains;
        stains.unshift([angle, event.time, isHurt ? 0.92 : Math.min(0.86, (2.81 - distance) * 0.61), hash % 17.3]);
        if (stains.length > 3) stains.pop();
      }
    const health = state.player.health;
    values.set([health / 100, +live, 0, live && rainEnabled ? this.powder : 0], 252);
    if (live && rainEnabled) this.rain(state, values);
    else this.exposed = false;
    if (live) for (const [i, stain] of this.stains.entries()) values.set(stain, 256 + 4 * i);
  }
}

/** Camera angular velocity, smoothed, for the sensor readout smear (frame uniforms 8..11 of its block). */
export class SensorMotionSampler {
  uniform = new Float32Array(12);
  mount = new ViewmodelBodySway();
  previous = new Quaternion();
  position = new Vector3();
  delta = new Quaternion();
  rate = new Vector3();
  declare active: any;

  sample(camera: PerspectiveCamera, dt: number, weapon: any, options: any, steady: any): void {
    const uniform = this.uniform;
    const strength = Math.min(options.motion ?? 1, weapon.motion ?? 1) * Math.min(1, options.readout ?? 0.65);
    const delta = this.delta.copy(this.previous).invert().multiply(camera.quaternion);
    const continuous =
      steady &&
      this.active &&
      dt > 0 &&
      dt <= 0.1 &&
      this.position.distanceToSquared(camera.position) < 1 &&
      Math.abs(delta.w) > 0.97;
    this.previous.copy(camera.quaternion);
    this.position.copy(camera.position);
    this.active = strength > 0 && !options.debug;
    if (!continuous || !this.active) {
      this.rate.set(0, 0, 0);
      uniform.fill(0, 8);
      return;
    }
    const axisLength = Math.hypot(delta.x, delta.y, delta.z);
    const angularScale = axisLength > 1e-8 ? (Math.sign(delta.w) * 2 * Math.asin(axisLength)) / (axisLength * dt) : 0;
    const blend = -Math.expm1(-90 * dt);
    const rate = this.rate;
    rate.x += (delta.x * angularScale - rate.x) * blend;
    rate.y += (delta.y * angularScale - rate.y) * blend;
    rate.z += (delta.z * angularScale - rate.z) * blend;
    const gain = 0.007 * strength * (1 - 0.91 * (weapon.ads ?? 0));
    const tanHalfFov = 1 / camera.projectionMatrix.elements[5];
    const smear = gain * rate.length();
    if (smear < 8e-6) {
      uniform.fill(0, 8);
      return;
    }
    const limited = gain / Math.hypot(1, smear / (0.021 * tanHalfFov));
    uniform[8] = rate.x * limited;
    uniform[9] = rate.y * limited;
    uniform[10] = rate.z * limited;
    uniform[11] = tanHalfFov;
  }
}
export const scratchFirePoint = new Vector3();
/** Refreshes a camera's world matrix and writes its view-projection into `target`. */
export const writeViewProjection = (camera: PerspectiveCamera | OrthographicCamera, target: Matrix4): Matrix4 => {
  camera.updateMatrixWorld(true);
  return target.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
};

/** Switches a camera to WebGPU clip space. */
export function useWebGpuClipSpace<T extends PerspectiveCamera | OrthographicCamera>(camera: T): T {
  camera.coordinateSystem = WebGPUCoordinateSystem;
  camera.updateProjectionMatrix();
  return camera;
}
export class ReversedDepthCamera extends PerspectiveCamera {
  get reversedDepth(): boolean {
    return true;
  }
}

/** Per-frame cameras, culling frusta and the big "Frame" uniform buffer shared by every pass. */
export class FrameUniformState {
  declare gpu: any;
  declare scene: any;
  declare camera: ReversedDepthCamera;
  declare hand: ReversedDepthCamera;
  declare sun: OrthographicCamera;
  declare torch: PerspectiveCamera;
  declare nearSun: OrthographicCamera;
  declare handSun: OrthographicCamera;
  declare handKey: OrthographicCamera;
  declare nearVP: Matrix4;
  declare handVP: Matrix4;
  declare keyVP: Matrix4;
  declare aimPoint: Vector3;
  declare forward: Vector3;
  declare brightest: Vector3;
  declare cover: VisorCoverState;
  declare sensor: SensorMotionSampler;
  declare fixtures: any;
  declare crateLamps: SupplyCrateLamps;
  declare values: Float32Array;
  declare wakes: any[];
  declare puddles: any;
  declare flames: any;
  declare smoke: any;
  declare motionHistory: ViewModelMotionHistory;
  declare fires: { p: Vector3; scale: number }[];
  declare signals: SignalShadowTracker;
  declare uniform: GPUBuffer;
  declare layout: GPUBindGroupLayout;
  declare bind: GPUBindGroup;
  declare vp: Matrix4;
  declare inv: Matrix4;
  declare prev: Matrix4;
  declare sunVP: Matrix4;
  declare torchVP: Matrix4;
  declare visible: Frustum;
  declare shadow: Frustum;
  declare headlamps: PerspectiveCamera;
  declare headMatrix: Matrix4;
  declare headView: Frustum;
  declare actorSun: Frustum;
  declare signalPoint: Vector3;
  declare index: number;
  declare outage: number;
  declare relays: number[];
  declare muzzle: Vector3;
  declare elapsed: number;
  declare titleTime: number;
  declare reduceMotion: MediaQueryList | undefined;
  declare history: boolean;
  declare cells: any[];
  declare burst: { event: any; at: number } | null | undefined;
  declare titleView: any;
  declare preview: any;
  declare torchOn: any;
  declare handOn: any;
  declare lighting: number;
  declare apertures: any;
  declare traceCount: number;
  declare daylight: number;
  declare railLit: any;
  declare fireUpdate: any;
  declare rays: any;

  constructor(gpu: any, scene: any) {
    this.gpu = gpu;
    this.scene = scene;
    this.camera = useWebGpuClipSpace(new ReversedDepthCamera(72, 1, 0.031, 153));
    this.hand = useWebGpuClipSpace(new ReversedDepthCamera(62, 1, 0.008, 4));
    this.sun = useWebGpuClipSpace(new OrthographicCamera(-27, 27, 51, -51, 0.1, 154));
    this.sun.up.set(0, 0, -1);
    this.sun.position.fromArray(scene.sun).multiplyScalar(74);
    this.sun.lookAt(0, 0, 0);
    this.torch = useWebGpuClipSpace(new PerspectiveCamera(64, 1, 0.14, 48));
    const squareShadowCamera = (halfSize: number, far: number) =>
      useWebGpuClipSpace(new OrthographicCamera(-halfSize, halfSize, halfSize, -halfSize, 0.05, far));
    this.nearSun = squareShadowCamera(13.71, 51);
    this.handSun = squareShadowCamera(0.948, 5);
    this.handKey = squareShadowCamera(0.902, 5);
    this.nearSun.up.copy(this.sun.up);
    this.handSun.up.copy(this.sun.up);
    this.nearVP = new Matrix4();
    this.handVP = new Matrix4();
    this.keyVP = new Matrix4();
    this.aimPoint = new Vector3();
    this.forward = new Vector3();
    this.brightest = new Vector3();
    this.cover = new VisorCoverState();
    this.sensor = new SensorMotionSampler();
    this.fixtures = new BrokenStationLights(scene);
    this.crateLamps = new SupplyCrateLamps(scene);
    this.values = new Float32Array(FRAME_FIXTURES_OFFSET + BROKEN_LIGHT_UNIFORM_FLOATS + SUPPLY_LAMP_UNIFORM_FLOATS);
    this.wakes = [];
    this.puddles = new WaterSplashTracker();
    this.flames = new StationFireSet(scene);
    this.smoke = new LocalLightSelector(scene);
    this.motionHistory = new ViewModelMotionHistory();
    this.fires = this.flames.list.map(({ mark }: { mark: any }) => {
      const scale = mark.data[0];
      return { p: new Vector3().fromArray(mark.p).add(new Vector3(0, scale * 0.816, 0)), scale: scale };
    });
    this.signals = new SignalShadowTracker();
    this.uniform = gpu.createBuffer('Frame', GPUBufferUsage.UNIFORM, this.values);
    this.layout = gpu.layout('ubo', 'linear', 'linear', 'compare');
    this.bind = gpu.bind(this.layout, this.uniform, gpu.linear, gpu.repeat, gpu.shadow);
    this.vp = new Matrix4();
    this.inv = new Matrix4();
    this.prev = new Matrix4();
    this.sunVP = writeViewProjection(this.sun, new Matrix4());
    this.torchVP = new Matrix4();
    this.visible = new Frustum();
    this.shadow = new Frustum();
    this.headlamps = useWebGpuClipSpace(new PerspectiveCamera(60, 2, 0.081, 56));
    this.headlamps.rotation.y = Math.PI;
    this.headMatrix = new Matrix4();
    this.headView = new Frustum();
    this.actorSun = new Frustum();
    this.signalPoint = new Vector3();
    this.index = 0;
    this.outage = 0;
    this.relays = scene.lights.map(guessStationLightSourceRadius);
    this.muzzle = new Vector3();
    this.elapsed = 0;
    this.titleTime = 0;
    this.reduceMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
    this.history = false;
    this.cells = scene.cells.map((cell: any) => ({
      ...cell,
      box: new Box3(new Vector3().fromArray(cell.bbox), new Vector3().fromArray(cell.bbox, 3)),
    }));
  }

  update(
    state: any,
    dt: number,
    size: any,
    options: any,
    mode: any,
    muzzleOffset: Vector3,
    signalLight: any,
    viewModel: any,
  ): void {
    const eye = state.camera;
    const weapon = state.weapon;
    const hud = state.hud;
    const { width, height } = size;
    const isTitle = mode === 'title';
    const values = this.values;
    const aspect = width / height;
    this.elapsed += dt;
    const camera = this.camera;
    const ads = weapon.ads ?? 0;
    this.prev.copy(this.vp);
    camera.position.set(eye.x, eye.y, eye.z);
    camera.rotation.set(eye.pitch, eye.yaw, eye.roll || 0, 'YXZ');
    for (const event of state.events)
      if (event.type === 'detonate' && this.burst?.event !== event) this.burst = { event: event, at: state.time };
    const burstAge = this.burst ? state.time - this.burst.at : -1;
    if (burstAge >= 0 && burstAge < 0.34 && !isTitle) {
      const distance = Math.max(2.5, camera.position.distanceTo(this.burst!.event.pos));
      const kick = (Math.exp(-10 * burstAge) * Math.min(1, options.motion ?? 1)) / distance;
      camera.rotation.x += Math.cos(burstAge * 64) * 0.028 * kick;
      camera.rotation.z += Math.sin(burstAge * 51) * 0.039 * kick;
    }
    if (isTitle) {
      this.titleTime =
        this.reduceMotion?.matches || options.motion === 0 ? 0 : this.titleTime + dt * (options.motion ?? 1);
      const titleView = sampleTitleTourView(this.titleTime);
      if (titleView.index !== this.titleView?.index) this.history = false;
      this.titleView = titleView;
      camera.position.set(titleView.x, titleView.y, titleView.z);
      camera.rotation.set(titleView.pitch, titleView.yaw, titleView.roll, 'YXZ');
    }
    this.preview =
      isTitle && this.titleView.preview && state.line?.enabled
        ? {
            camera: this.titleView,
            time: this.titleTime,
            line: { ...this.titleView.preview, damage: state.line.damage, debris: state.line.debris },
          }
        : null;
    const sway = this.sensor.mount.update(
      weapon,
      isTitle || options.debug ? 0 : Math.min(options.motion ?? 1, weapon.motion ?? 1),
    );
    if (!isTitle) {
      camera.rotation.z += sway.viewRoll;
      applyLineCameraShake(camera, state, options);
    }
    camera.fov = isTitle ? this.titleView.fov : eye.fov;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    if (options.temporal) {
      const [jitterX, jitterY] = temporalJitterOffset(this.index);
      camera.projectionMatrix.elements[8] -= (2 * jitterX) / width;
      camera.projectionMatrix.elements[9] += (2 * jitterY) / height;
    }
    this.sensor.sample(camera, dt, weapon, options, this.history && !isTitle);
    writeViewProjection(camera, this.vp);
    this.inv.copy(this.vp).invert();
    this.visible.setFromProjectionMatrix(this.vp, WebGPUCoordinateSystem, true);
    this.hand.fov = getViewmodelFieldOfView(weapon);
    this.hand.aspect = aspect;
    this.hand.updateProjectionMatrix();
    this.hand.projectionMatrix.elements[8] = camera.projectionMatrix.elements[8];
    this.hand.projectionMatrix.elements[9] = camera.projectionMatrix.elements[9];
    this.hand.projectionMatrixInverse.copy(this.hand.projectionMatrix).invert();
    const forward = camera.getWorldDirection(this.forward);
    this.torch.position
      .set(0.103 - 0.073 * sway.yaw, -0.129 + 0.086 * sway.roll, -0.03 - 0.09 * sway.yaw)
      .applyMatrix4(camera.matrixWorld);
    this.torch.quaternion.copy(camera.quaternion);
    this.torch.rotateX(0.009 + 0.53 * sway.pitch);
    this.torch.rotateY(0.009 + 0.51 * sway.yaw);
    writeViewProjection(this.torch, this.torchVP);
    this.shadow.setFromProjectionMatrix(this.torchVP, WebGPUCoordinateSystem);
    this.torchOn = !isTitle && hud.flashlight;
    this.handOn = !isTitle && mode !== 'won' && mode !== 'dead' && options.weapon !== false;
    this.muzzle.copy(muzzleOffset).applyMatrix4(camera.matrixWorld);
    const muzzleFlash =
      weapon.shotAge < 0.094
        ? Math.exp(-weapon.shotAge * 42) *
          (weapon.weapon === 'shotgun' ? 1.65 : weapon.weapon === 'marksman' ? 1.72 : weapon.weapon === 'smg' ? 0.58 : 1)
        : 0;
    [
      this.vp,
      this.inv,
      this.prev,
      camera.matrixWorld,
      this.hand.projectionMatrix,
      this.hand.projectionMatrixInverse,
      this.sunVP,
      this.torchVP,
    ].forEach((matrix, i) => matrix.toArray(values, i * 16));
    const lighting = (this.lighting = options.detail === false ? 0 : (size.lighting ?? 3));
    const { sun, energy, sky, probes } = this.scene;
    values.set(
      [
        ...camera.position,
        this.elapsed,
        ...forward,
        dt,
        width,
        height,
        1 / width,
        1 / height,
        ...sun,
        +this.torchOn,
        ...energy,
        options.sun ?? 1,
        ...sky,
        options.gi ?? 1,
        ...this.muzzle,
        muzzleFlash,
        hud.damage || 0,
        hud.damageAngle || 0,
        weapon.recoil || 0,
        ads,
        ...probes.min,
        probes.step,
        options.fog ?? 1,
        options.ao ?? 1,
        options.reflections ?? 1,
        options.bloom ?? 1,
        options.distortion ?? 1,
        options.grain ?? 1,
        (options.exposure ?? 1) * (isTitle ? 0.76 : 1),
        +options.hdr,
        +this.history,
        +!!options.temporal,
        this.index % 256,
        options.sharpness ?? 0.56,
        state.time,
        isTitle ? this.titleView.fade : 0,
        options.vignette ?? 1,
        options.debug ?? 0,
        ...this.torch.position,
        RENDER_QUALITY_TIERS[lighting].rate,
        options.aberration ?? 1,
        options.motion ?? 1,
        size.outWidth,
        size.outHeight,
      ],
      128,
    );
    values.fill(0, 188, 340);
    let flareAt = 188;
    for (const flare of state.flares) {
      values.set(
        [
          flare.x + flare.axis.x * 0.118,
          flare.y + flare.axis.y * 0.118 + 0.104,
          flare.z + flare.axis.z * 0.118,
          flare.brightness * (0.882 + 0.11 * Math.sin(flare.age * 27.3) + 0.089 * Math.sin(flare.age * 37.72)),
        ],
        flareAt,
      );
      flareAt += 4;
    }
    if (signalLight?.visible && flareAt < 196) {
      signalLight.getWorldPosition(this.signalPoint);
      const fovRatio = this.hand.projectionMatrix.elements[5] / camera.projectionMatrix.elements[5];
      this.signalPoint.x *= fovRatio;
      this.signalPoint.y *= fovRatio;
      this.signalPoint.applyMatrix4(camera.matrixWorld);
      values.set([...this.signalPoint, 0.24 * signalLight.userData.spill], flareAt);
    }
    values[271] = -1;
    if (burstAge >= 0 && burstAge < 1.6 && !isTitle) {
      const { x, y, z } = this.burst!.event.pos;
      values.set([x, y + 0.161, z, burstAge], 268);
    } else this.burst = null;
    values[275] = options.signalShadows ?? 1;
    this.apertures = state.line?.active ? getLatestTrainGlassHole(state.line) : undefined;
    this.traceCount = this.signals.update(values, burstAge, state.line);
    values[196] = options.relief ?? 1;
    values[197] = options.weather ?? 1;
    values[198] = options.ambient ?? 1;
    values[199] = options.contrast ?? 1;
    const bossWave = hud.mode === 'arcade' && hud.phase === 'wave' && hud.wave % 3 === 0;
    const eclipse = isTitle ? 0 : getArcadeWaveIntensity(state);
    this.daylight = getDarknessAttenuation(eclipse);
    const outageTarget = Math.max(
      +bossWave,
      0.37 * eclipse,
      writeLineFrameUniforms(values, this.preview || state, isTitle && !this.preview, options),
    );
    this.outage =
      options.outage ??
      (this.outage < outageTarget
        ? Math.min(outageTarget, this.outage + dt / (values[361] > 0.01 ? 0.15 : 0.472))
        : Math.max(outageTarget, this.outage - dt / 0.812));
    this.railLit =
      values[343] > 0.005 &&
      values[342] < camera.position.z + 23 &&
      values[342] > camera.position.z - 97 &&
      trainSweepInFrustum(this.visible, values[340], values[342]);
    if (this.railLit) {
      this.headlamps.position.set(values[340], 0.496, values[342] + 0.116);
      writeViewProjection(this.headlamps, this.headMatrix).toArray(values, FRAME_FIXTURES_OFFSET - 20);
      this.headView.setFromProjectionMatrix(this.headMatrix, WebGPUCoordinateSystem);
    }
    const line = isTitle ? this.preview?.line : state.line;
    this.fireUpdate = this.flames.update(this.elapsed, line, values, FRAME_FLAMES_OFFSET, options.firelight !== false);
    this.weather(state, isTitle, options, camera, values);
    this.cover.update(state, !isTitle && !options.debug, values, options.rain !== false && options.weather !== 0);
    const fixtures = this.fixtures;
    fixtures.hit(isTitle ? [] : state.events, state.time);
    fixtures.advance(isTitle ? null : state);
    const crateLamps = this.crateLamps;
    crateLamps.update(isTitle ? null : state, dt, this.flames.gain);
    this.shadowSetup(camera, forward, values);
    const airShadowQuality =
      options.airShadows === false || values[164] <= 0 || options.debug ? 0 : lighting < 2 ? 1 : 2;
    this.smoke.update(this, FRAME_SMOKE_OFFSET, airShadowQuality, state, isTitle, dt);
    values[FRAME_SMOKE_OFFSET + 3] = this.daylight;
    values[147] *= this.daylight ** 1.21;
    if (options.temporal) this.motionHistory.write(values, FRAME_MOTION_HISTORY_OFFSET, this, weapon, viewModel, mode);
    const fixturesChanged = fixtures.written !== fixtures.revision || crateLamps.written !== crateLamps.revision;
    if (fixturesChanged) {
      fixtures.write(values, FRAME_FIXTURES_OFFSET);
      crateLamps.write(values, FRAME_FIXTURES_OFFSET, fixtures.broken.length);
    }
    this.rays?.prepare(values, options, size);
    this.gpu.q.writeBuffer(this.uniform, 0, values, 0, fixturesChanged ? values.length : FRAME_FIXTURES_OFFSET);
    this.index++;
    this.history = true;
  }

  /** Puddle wakes and the two nearest on-screen fires (for heat shimmer on the weapon). */
  weather(state: any, isTitle: boolean, options: any, camera: PerspectiveCamera, values: Float32Array): void {
    const wakes = this.wakes;
    const wet = !isTitle && options.weather !== 0;
    this.puddles.collect(state, camera.position, wakes, wet, !isTitle);
    if (!wet) return;
    let at = 276;
    for (const wake of wakes) {
      const { x, y, z } = wake.pos;
      values[at++] = x;
      values[at++] = z;
      values[at++] = y;
      values[at++] = (state.time - wake.time + 0.001) * (wake.type === 'impact' ? -1 : 1);
    }
    if (!this.handOn || !values[185] || values[183] < 0.75 || options.particles === false) return;
    let nearest = Infinity;
    let secondNearest = Infinity;
    const fuelFires = state.line?.damage?.fuel;
    for (let i = 0; i < this.fires.length + (fuelFires?.length || 0); i++) {
      let scale: number;
      let point: Vector3;
      if (i < this.fires.length) {
        point = this.fires[i].p;
        scale = this.fires[i].scale;
      } else {
        const fuel = fuelFires[i - this.fires.length];
        if (!fuel.fired || fuel.power < 0.12) continue;
        scale = (1.38 + fuel.radius * 0.23) * Math.sqrt(fuel.power);
        point = scratchFirePoint.set(fuel.dx, fuel.floor + scale * 0.69, fuel.dz);
      }
      const distance = camera.position.distanceTo(point);
      if (distance > 23 || distance >= secondNearest) continue;
      scratchFirePoint.copy(point).applyMatrix4(camera.matrixWorldInverse);
      if (scratchFirePoint.z > -0.2) continue;
      const screenRadius = (-0.5 * scale * camera.projectionMatrix.elements[5]) / scratchFirePoint.z;
      scratchFirePoint.applyMatrix4(camera.projectionMatrix);
      if (Math.abs(scratchFirePoint.x) > 1 + screenRadius * 2 || Math.abs(scratchFirePoint.y) > 1 + screenRadius * 2) continue;
      let slot = 312;
      if (distance < nearest) {
        values.copyWithin(312, 308, 312);
        secondNearest = nearest;
        nearest = distance;
        slot = 308;
      } else secondNearest = distance;
      values[slot] = 0.5 + 0.5 * scratchFirePoint.x;
      values[slot + 1] = 0.5 - 0.5 * scratchFirePoint.y;
      values[slot + 2] = distance;
      values[slot + 3] = screenRadius;
    }
  }

  /** Close-range sun cascade, weapon shadow cameras and the brightest local light on the weapon. */
  shadowSetup(camera: PerspectiveCamera, forward: Vector3, values: Float32Array): void {
    const focus = this.aimPoint.copy(camera.position).addScaledVector(forward, 4.95);
    const sunPosition = this.sun.position;
    this.nearSun.position.copy(focus).addScaledVector(sunPosition, 24 / 74);
    this.nearSun.lookAt(focus);
    writeViewProjection(this.nearSun, this.nearVP).toArray(values, 200);
    this.actorSun.setFromProjectionMatrix(this.nearVP, WebGPUCoordinateSystem);
    focus.set(0.038, -0.18, -0.427).applyMatrix4(camera.matrixWorld);
    this.handSun.position.copy(focus).addScaledVector(sunPosition, 2.4 / 74);
    this.handSun.lookAt(focus);
    writeViewProjection(this.handSun, this.handVP).toArray(values, 216);
    let bestWeight = 0;
    let bestLight = -1;
    for (const [i, light] of this.scene.lights.entries()) {
      const dx = light.p[0] - focus.x;
      const dy = light.p[1] - focus.y;
      const dz = light.p[2] - focus.z;
      const distanceSquared = dx * dx + dy * dy + dz * dz;
      if (distanceSquared >= light.radius * light.radius || distanceSquared < 0.001 || this.fixtures.down[i]) continue;
      const relay = this.relays[i];
      const relayGain =
        1 +
        (relay - 1) * (relay > 1 ? Math.max(0, (this.outage - 0.81) / 0.19) : Math.min(1, this.outage / 0.37));
      const weight =
        (this.flames.gain[i] *
          relayGain *
          (0.3 * light.rgb[0] + 0.59 * light.rgb[1] + 0.11 * light.rgb[2]) *
          (1 - distanceSquared / (light.radius * light.radius)) ** 2) /
        (distanceSquared + 0.116 + light.size ** 2);
      if (weight > bestWeight) {
        bestLight = i;
        bestWeight = weight;
        this.brightest.set(dx, dy, dz).normalize();
      }
    }
    if (bestLight < 0) this.brightest.set(-0.4, 0.75, -0.3).normalize();
    this.handKey.position.copy(focus).addScaledVector(this.brightest, 2.4);
    this.handKey.lookAt(focus);
    writeViewProjection(this.handKey, this.keyVP).toArray(values, 232);
    values.set(
      [bestLight, bestWeight, Math.min(1, this.outage / 0.37), Math.max(0, (this.outage - 0.81) / 0.19)],
      248,
    );
  }

  /** Scene cells to draw for a view: 'sun', 'headlamps', 'torch' or the main camera. */
  select(view: string): any[] {
    if (view === 'sun') return this.cells.filter((cell) => cell.kind === 0);
    if (view === 'headlamps')
      return collectVisibleCellRanges(this.cells, this.headView, this.headlamps.position, true, 16, (cell: any) =>
        boxInHeadlampBeam(cell, this.headlamps.position, this.visible),
      );
    const isTorch = view === 'torch';
    const frustum = isTorch ? this.shadow : this.visible;
    const cellLimit = stepCountForRenderRate(this.values[183]);
    return collectVisibleCellRanges(
      this.cells,
      frustum,
      this.camera.position,
      isTorch,
      cellLimit,
      isTorch ? (cell: any) => boxTouchesTorchCone(cell, this.torch) : null,
    );
  }
}
