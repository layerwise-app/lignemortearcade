import { MOVING_TRAIN_TRACK_X, TRAIN_COACH_HALF_WIDTH, TRAIN_FLOOR_Y } from '../core/train-glass-station-fire';
import { addScaledPoint3, clampSim } from '../core/sim-math-box-colliders';

interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/** One ear of the near-field head model: a tiny delay and a high shelf. */
interface HeadEarParams {
  time: AudioParam;
  gain: AudioParam;
}

interface HeadShadowStage {
  output: ChannelMergerNode;
  left: HeadEarParams;
  right: HeadEarParams;
}

/** How a surface material passes and reflects sound. */
interface AcousticMaterial {
  transmit: number;
  low: number;
  reflect: number;
  high: number;
}

/** Partial cover between listener and source: the blocking material and how open its edges are. */
interface PartialCover {
  material: string;
  open: number;
  bias: number;
}

/** Where a sound sits relative to the listener. */
interface SourceSpatialisation {
  pan: number;
  volume: number;
  cutoff: number;
  distance: number;
  hidden: boolean;
  cover: any;
  behind: number;
}

/** One early reflection probed from the listener. */
interface ReflectionTap {
  path: number;
  high: number;
  delay: number;
  distance: number;
  material: string | null;
  movingTrain: boolean;
  index: number;
  pan?: number;
  gain?: number;
  cutoff?: number;
}

interface RoomAcoustics {
  taps: ReflectionTap[];
  echoes: ReflectionTap[];
  enclosure: number;
  vault: number;
  close: number;
}

interface RoomImpulses {
  vault: AudioBuffer;
  close: AudioBuffer;
}

type ParamSetter = (param: AudioParam, value: number) => void;

/**
 * Inserts a per-ear delay and high shelf after a stereo node so that close
 * sources get interaural time and level differences. Returns undefined when
 * the context lacks the needed nodes.
 */
export function createHeadShadowStage(stereoNode: any): HeadShadowStage | undefined {
  const context = stereoNode.context;
  if (!context?.createChannelSplitter || !context?.createChannelMerger || !context?.createDelay) return;
  const splitter = context.createChannelSplitter(2);
  const merger = context.createChannelMerger(2);
  stereoNode.connect(splitter);
  function createEar(channel: number): HeadEarParams {
    const delay = context.createDelay(0.001);
    const shelf = context.createBiquadFilter();
    shelf.type = 'highshelf';
    shelf.frequency.value = 1e3;
    splitter.connect(delay, channel);
    delay.connect(shelf);
    shelf.connect(merger, 0, channel);
    return { time: delay.delayTime, gain: shelf.gain };
  }
  return { output: merger, left: createEar(0), right: createEar(1) };
}

/**
 * Drives the head model for one close source and returns the gain factor to
 * apply to its volume.
 */
export function applyHeadShadowForSource(
  head: HeadShadowStage,
  panner: StereoPannerNode,
  spatial: SourceSpatialisation,
  setParam: ParamSetter,
  filter: BiquadFilterNode,
): number {
  const { pan: pan, distance: distance, behind: behind, hidden: hidden } = spatial;
  const nearness = hidden ? 0 : Math.min(1, Math.max(0, (8 - distance) / 4));
  const lateral = Math.min(1, Math.abs(pan) / 0.963);
  const rearNear = nearness * behind * behind;
  setParam(panner.pan, pan * (1 - 0.37 * nearness));
  setParam(filter.Q, 0.61 - 6.5 * rearNear);
  const farEarShadowDb = 14 * lateral * (2 - lateral);
  const nearEarBoostDb = lateral * (5.5 - 5 * lateral);
  const interauralDelay = (0.0875 / 343) * (Math.asin(lateral) + lateral);
  const farEarDelay = nearness * Math.max(0, interauralDelay - 135e-7 * (farEarShadowDb + nearEarBoostDb));
  const nearEar = pan < 0 ? head.left : head.right;
  const farEar = pan < 0 ? head.right : head.left;
  setParam(nearEar.time, 1e-12);
  setParam(farEar.time, 1e-12 + farEarDelay);
  setParam(nearEar.gain, nearness * nearEarBoostDb);
  setParam(farEar.gain, -nearness * farEarShadowDb);
  return 1 + 0.067 * rearNear + 0.1 * nearness * lateral * (1 - lateral);
}

/** Transmission (through the material) and reflection (off it) per surface type; `low`/`high` are cutoffs in Hz. */
export const ACOUSTIC_MATERIALS: Record<string, AcousticMaterial> = {
  concrete: { transmit: 0.36, low: 1040, reflect: 0.208, high: 4320 },
  metal: { transmit: 0.3, low: 890, reflect: 0.246, high: 7100 },
  train: { transmit: 0.18, low: 655, reflect: 0.267, high: 5950 },
  tile: { transmit: 0.33, low: 990, reflect: 0.226, high: 6150 },
  wood: { transmit: 0.49, low: 1560, reflect: 0.128, high: 2430 },
  glass: { transmit: 0.68, low: 4130, reflect: 0.178, high: 7680 },
  gravel: { transmit: 0.48, low: 1370, reflect: 0.097, high: 1890 },
  water: { transmit: 0.56, low: 1420, reflect: 0.154, high: 3790 },
  soft: { transmit: 0.61, low: 2210, reflect: 0.059, high: 1570 },
};
export const acousticMaterialFor = (material: any): AcousticMaterial => ACOUSTIC_MATERIALS[material] || ACOUSTIC_MATERIALS.concrete;

/** Acoustic material name of a trace hit, or null when nothing was hit. */
export function acousticMaterialOfHit(hit: any): string | null {
  return Number.isFinite(hit?.distance)
    ? hit.window || hit.material === 'glass'
      ? 'glass'
      : hit.movingTrain
        ? 'train'
        : hit.response || hit.material || 'concrete'
    : null;
}

/**
 * A ray entered an opening in the side of the moving train. Decides whether
 * it leaves again through the far side or is stopped inside the car.
 */
export function traceSoundThroughTrainOpening(line: any, apertureHit: any, origin: Vec3Like, direction: Vec3Like, maxDistance: number): any {
  const absDirX = Math.abs(direction.x);
  const farSideDistance = (MOVING_TRAIN_TRACK_X + Math.sign(direction.x) * TRAIN_COACH_HALF_WIDTH - origin.x) / direction.x;
  const reach = Math.min(farSideDistance, maxDistance);
  const heightAtReach = origin.y + direction.y * reach;
  if (
    heightAtReach < TRAIN_FLOOR_Y ||
    heightAtReach > 2.18 ||
    Math.abs(origin.z + direction.z * reach - line.z) > line.hull.d2
  )
    return apertureHit;
  if (maxDistance < farSideDistance - 0.14 / absDirX) return null;
  const outsideDistance = farSideDistance + 0.01 / absDirX;
  const reversed = { x: -direction.x, y: -direction.y, z: -direction.z };
  const backHit = line.trace(
    addScaledPoint3(origin, direction, outsideDistance),
    reversed,
    outsideDistance - apertureHit.distance,
    true,
  );
  if (backHit && !backHit.aperture) {
    const hitDistance = outsideDistance - backHit.distance;
    return hitDistance > maxDistance ? null : { ...backHit, distance: hitDistance, normal: apertureHit.normal };
  }
  return line.damage.trace(origin, direction, maxDistance);
}

/** Traces a sound ray against the train line first, then the station, and returns the nearest hit. */
export function traceSoundRay(world: any, origin: Vec3Like, direction: Vec3Like, maxDistance: number): any {
  const line = world.line;
  if (!line?.active || !line.trace || (!world.raycast && !world.nav?.trace))
    return world.trace
      ? world.trace(origin, direction, maxDistance)
      : world.nav?.trace?.(origin, direction, maxDistance);
  let lineHit = line.trace(origin, direction, maxDistance, true);
  if (lineHit?.aperture && lineHit.movingTrain && lineHit.normal.x)
    lineHit = traceSoundThroughTrainOpening(line, lineHit, origin, direction, maxDistance);
  const limit = lineHit?.distance ?? maxDistance;
  let stationHit = world.raycast?.(origin, direction, limit);
  if (stationHit === undefined) stationHit = world.nav?.trace?.(origin, direction, limit);
  return stationHit && stationHit.distance >= 0 && stationHit.distance <= limit ? stationHit : lineHit;
}

/**
 * What lies between the listener and a source: null (clear), a material
 * name (fully covered), or a partial cover when sound can bend around an edge.
 */
export function probeSoundCover(
  world: any,
  listener: Vec3Like,
  source: Vec3Like,
  dx: number,
  dy: number,
  dz: number,
  distance: number,
): string | PartialCover | null {
  const directHit = traceSoundRay(world, listener, { x: dx / distance, y: dy / distance, z: dz / distance }, distance - 0.12);
  const material = acousticMaterialOfHit(directHit);
  if (!material)
    return directHit !== null && world.nav?.clear && !world.nav.clear(listener, source, 0.12) ? 'concrete' : null;
  if (distance > 22 || distance < 0.85 || material === 'glass') return material;
  const horizontal = Math.hypot(dx, dz);
  if (horizontal < 0.1) return material;
  const sideOffset = Math.min(1.1, 0.23 + 0.2 * Math.sqrt(distance));
  const sideX = -dz / horizontal;
  const sideZ = dx / horizontal;
  const sideDistance = Math.sqrt(distance * distance + sideOffset * sideOffset);
  const blocker = acousticMaterialFor(material);
  function edgeOpenness(side: number): number {
    const offsetX = sideX * side;
    const offsetZ = sideZ * side;
    const earPosition = { x: listener.x + offsetX * 0.084, y: listener.y, z: listener.z + offsetZ * 0.084 };
    const sideDirection = {
      x: (dx + offsetX * sideOffset) / sideDistance,
      y: dy / sideDistance,
      z: (dz + offsetZ * sideOffset) / sideDistance,
    };
    const sideMaterial = acousticMaterialOfHit(traceSoundRay(world, earPosition, sideDirection, sideDistance - 0.12));
    return sideMaterial ? Math.max(0, acousticMaterialFor(sideMaterial).transmit - blocker.transmit) : 1;
  }
  const openLeft = edgeOpenness(-1);
  const openRight = edgeOpenness(1);
  return !openLeft && !openRight
    ? material
    : { material: material, open: (openLeft + openRight) * 0.5, bias: ((openRight - openLeft) * sideOffset) / distance };
}

/**
 * Pan, volume and low-pass cutoff of a world position as heard from the
 * camera. `cover` may be supplied by the caller to skip the occlusion trace.
 */
export function spatialiseSoundSource(world: any, position: Vec3Like, occlude: boolean = true, cover?: any): SourceSpatialisation {
  const camera = world.camera;
  const dx = position.x - camera.x;
  const dy = position.y - camera.y;
  const dz = position.z - camera.z;
  const distance = Math.max(0.01, Math.hypot(dx, dy, dz));
  const sinYaw = Math.sin(camera.yaw || 0);
  const cosYaw = Math.cos(camera.yaw || 0);
  const forward = (-dx * sinYaw - dz * cosYaw) / distance;
  const pitch = camera.pitch || 0;
  const roll = camera.roll || 0;
  const sinPitch = Math.sin(pitch);
  const cosPitch = Math.cos(pitch);
  const behind = Math.max(0, -forward * cosPitch - (dy / distance) * sinPitch);
  let blocking: any = null;
  if (occlude && distance > 0.42)
    blocking = cover === undefined ? probeSoundCover(world, camera, position, dx, dy, dz, distance) : cover;
  const right = (dx * cosYaw - dz * sinYaw) / distance;
  const up = (dy / distance) * cosPitch - forward * sinPitch;
  const lateral = right * Math.cos(roll) + up * Math.sin(roll);
  const pan = clampSim(0.963 * lateral + 0.44 * forward * (blocking?.bias || 0), -0.963, 0.963);
  let volume = (1 / Math.sqrt(1 + Math.max(0, distance - 0.72) ** 2 / 37)) * (1 - 0.072 * behind);
  let cutoff = (17400 - 12e3 * behind) / (1 + distance * 0.033);
  if (blocking) {
    const blocker = acousticMaterialFor(blocking.material || blocking);
    const open = blocking.open || 0;
    volume *= blocker.transmit + (1 - blocker.transmit) * 0.68 * open;
    cutoff = Math.min(cutoff, (blocker.low + 4230 * open) * (1 - 0.19 * behind));
  }
  return {
    pan: pan,
    volume: volume,
    cutoff: cutoff,
    distance: distance,
    hidden: !!blocking,
    cover: blocking,
    behind: behind,
  };
}

/** Z component that makes the two diagonal probe directions unit length. */
export const DIAGONAL_PROBE_Z = Math.sqrt(1 - 0.72 ** 2 - 0.68 ** 2);
/** World-space directions probed for early reflections: four walls, ceiling, floor, two diagonals. */
export const REFLECTION_PROBE_DIRECTIONS: Vec3Like[] = [
  { x: -1, y: 0, z: 0 },
  { x: 1, y: 0, z: 0 },
  { x: 0, y: 0, z: -1 },
  { x: 0, y: 0, z: 1 },
  { x: 0, y: 1, z: 0 },
  { x: 0, y: -1, z: 0 },
  { x: -0.72, y: 0.68, z: -DIAGONAL_PROBE_Z },
  { x: 0.72, y: 0.68, z: DIAGONAL_PROBE_Z },
];
/** Reflection weight of each probe direction. */
export const REFLECTION_PROBE_WEIGHTS = [1.02, 1.02, 0.9, 0.9, 0.62, 0.33, 0.71, 0.71];
/** Number of reflection delay lines that play at once. */
export const REFLECTION_VOICE_COUNT = 6;

/** Recomputes pan, gain and cutoff of every reflection tap for the listener's orientation. */
export function orientReflectionTaps(taps: ReflectionTap[], orientation: { yaw?: number; pitch?: number; roll?: number }): void {
  const { yaw: yaw = 0, pitch: pitch = 0, roll: roll = 0 } = orientation;
  const sinYaw = Math.sin(yaw);
  const cosYaw = Math.cos(yaw);
  const sinPitch = Math.sin(pitch);
  const cosPitch = Math.cos(pitch);
  const sinRoll = Math.sin(roll);
  const cosRoll = Math.cos(roll);
  for (let index = 0; index < REFLECTION_PROBE_DIRECTIONS.length; ++index) {
    const tap = taps[index];
    const probe = REFLECTION_PROBE_DIRECTIONS[index];
    const forwardFlat = -probe.x * sinYaw - probe.z * cosYaw;
    const forward = forwardFlat * cosPitch + probe.y * sinPitch;
    const up = probe.y * cosPitch - forwardFlat * sinPitch;
    tap.pan = 0.94 * ((probe.x * cosYaw - probe.z * sinYaw) * cosRoll + up * sinRoll);
    tap.gain = tap.path * (0.84 + 0.21 * forward);
    tap.cutoff = tap.high * (0.87 + 0.13 * forward);
  }
}

/** Probes the space around the camera and derives reflections and reverb send levels. */
export function probeRoomAcoustics(world: any): RoomAcoustics {
  const camera = world.camera;
  let wallCloseness = 0;
  let absorption = 0;
  const taps: ReflectionTap[] = REFLECTION_PROBE_DIRECTIONS.map((probe, index) => {
    const hit = traceSoundRay(world, camera, probe, 63);
    const material = acousticMaterialOfHit(hit);
    const surface = acousticMaterialFor(material);
    const distance = material ? Math.max(0.15, hit.distance) : 63;
    const normal = hit?.normal;
    const facing = normal ? clampSim(-normal.x * probe.x - normal.y * probe.y - normal.z * probe.z, 0, 1) : 1;
    const path = material ? (surface.reflect * (0.31 + 0.69 * facing) * REFLECTION_PROBE_WEIGHTS[index]) / (1 + 0.068 * distance) : 0;
    const high = surface.high / (1 + 0.028 * distance);
    const closeness = clampSim((5 - distance) / 4, 0, 1);
    if (index < 4) wallCloseness += closeness;
    absorption += Math.max(0, 0.195 - surface.reflect) * closeness;
    return {
      path: path,
      high: high,
      delay: (2 * distance) / 343 + 0.0017,
      distance: distance,
      material: material,
      movingTrain: !!hit?.movingTrain,
      index: index,
    };
  });
  orientReflectionTaps(taps, camera);
  const lowCeiling = clampSim((4.5 - taps[4].distance) / 3.2, 0, 1);
  const lowDiagonals = clampSim((8 - taps[6].distance - taps[7].distance) / 5, 0, 1);
  const enclosure = clampSim(0.53 * lowCeiling + 0.16 * lowDiagonals + 0.17 * wallCloseness, 0, 1);
  const longAxis = clampSim((Math.max(taps[2].distance, taps[3].distance) - 13) / 17, 0, 1);
  const liveness = clampSim(1 - 0.55 * absorption, 0.64, 1);
  const echoes = taps.slice(0, 4);
  const strongestOverhead = taps
    .slice(4)
    .sort((a, b) => b.path - a.path)
    .slice(0, REFLECTION_VOICE_COUNT - 4);
  echoes.push(...strongestOverhead.sort((a, b) => a.index - b.index));
  return {
    taps: taps,
    echoes: echoes,
    enclosure: enclosure,
    vault: (0.295 + 0.106 * longAxis) * (1 - 0.76 * enclosure) * liveness,
    close: (0.041 + 0.249 * enclosure) * liveness,
  };
}

/** Last target requested for each AudioParam, to skip redundant automation events. */
export const audioParamTargets = new WeakMap<AudioParam, number>();

/** Glides an AudioParam to `value`, unless that is already its target. */
export function glideAudioParam(param: AudioParam, value: number, time: number, timeConstant: number = 0.04): void {
  if (audioParamTargets.get(param) !== value) {
    audioParamTargets.set(param, value);
    param.setTargetAtTime(value, time, timeConstant);
  }
}

/** Creates a gain node already connected to `destination`. */
export function createConnectedGain(context: BaseAudioContext, destination: any, gain: number = 1): GainNode {
  const node = context.createGain();
  node.gain.value = gain;
  node.connect(destination);
  return node;
}

/** Creates a biquad filter already connected to `destination`, with its frequency kept below Nyquist. */
export function createConnectedFilter(
  context: BaseAudioContext,
  destination: any,
  type: BiquadFilterType,
  frequency: number,
  q: number = 0.62,
): BiquadFilterNode {
  const filter = context.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = Math.min(frequency, context.sampleRate * 0.48);
  filter.Q.value = q;
  filter.connect(destination);
  return filter;
}

/** Sample rate the room impulse responses were authored at (their levels are normalised for it). */
export const ROOM_IMPULSE_SAMPLE_RATE = 48e3;

/**
 * Copies `duration` seconds of a stereo buffer starting at `startSeconds`
 * into a new buffer at the context's sample rate (linear interpolation),
 * scaling levels by `referenceRate / context.sampleRate`.
 */
export function resampleStereoSegment(
  context: BaseAudioContext,
  source: AudioBuffer,
  startSeconds: number,
  duration: number,
  referenceRate: number,
): AudioBuffer {
  const outLength = Math.round(duration * context.sampleRate);
  const startSample = Math.round(startSeconds * source.sampleRate);
  const endSample = Math.min(source.length, startSample + Math.round(duration * source.sampleRate));
  const step = source.sampleRate / context.sampleRate;
  const level = referenceRate / context.sampleRate;
  const result = context.createBuffer(2, outLength, context.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const input = source.getChannelData(channel);
    const output = result.getChannelData(channel);
    if (step === 1 && level === 1) {
      output.set(input.subarray(startSample, endSample));
      continue;
    }
    for (let i = 0; i < outLength; ++i) {
      const position = startSample + i * step;
      const whole = Math.floor(position);
      if (whole + 1 >= endSample) break;
      output[i] = level * (input[whole] + (input[whole + 1] - input[whole]) * (position - whole));
    }
  }
  return result;
}

/** Splits the decoded 3.9 s "rooms" recording into the vault and close-room impulse responses. */
export function splitRoomImpulses(context: BaseAudioContext, recording: any): RoomImpulses | null {
  return recording?.numberOfChannels !== 2 ||
    !recording.length ||
    !recording.sampleRate ||
    Math.abs(recording.length - 3.9 * recording.sampleRate) > 2
    ? null
    : {
        vault: resampleStereoSegment(context, recording, 0, 3, ROOM_IMPULSE_SAMPLE_RATE),
        close: resampleStereoSegment(context, recording, 3.025, 0.875, ROOM_IMPULSE_SAMPLE_RATE),
      };
}

/** Wires input -> convolver -> silent gain -> destination and returns the send gain param. */
export function createConvolutionSend(
  context: BaseAudioContext,
  input: AudioNode,
  destination: AudioNode,
  impulse: AudioBuffer,
): AudioParam {
  const send = createConnectedGain(context, destination, 0);
  const convolver = context.createConvolver();
  convolver.normalize = false;
  convolver.buffer =
    impulse.sampleRate === context.sampleRate
      ? impulse
      : resampleStereoSegment(context, impulse, 0, impulse.length / impulse.sampleRate, impulse.sampleRate);
  input.connect(convolver);
  convolver.connect(send);
  return send.gain;
}

/** Mixes weighted buses down to one mono bus. */
export function createMonoBusMix(context: BaseAudioContext, weightedBuses: [AudioNode, number][]): GainNode {
  const mono = context.createGain();
  mono.channelCount = 1;
  mono.channelCountMode = 'explicit';
  for (const [bus, weight] of weightedBuses) bus.connect(createConnectedGain(context, mono, weight));
  return mono;
}

/**
 * One early-reflection voice: two cross-fading delay lines into a low-pass
 * and a panner. Returns the function that updates it from a reflection tap.
 */
export function createReflectionVoice(
  context: BaseAudioContext,
  input: AudioNode,
  destination: AudioNode,
): (tap: any, wet: number, time: number) => void {
  const panner = context.createStereoPanner();
  panner.connect(destination);
  const level = createConnectedGain(context, panner, 0);
  const lowpass = createConnectedFilter(context, level, 'lowpass', 4700);
  const lines = [0, 1].map(() => {
    const lineGain = createConnectedGain(context, lowpass, 0);
    const delay = context.createDelay(0.4);
    input.connect(delay);
    delay.connect(lineGain);
    return { time: delay.delayTime, gain: lineGain.gain };
  });
  let active = 0;
  let currentDelay: number | null = null;
  return (tap: any, wet: number, time: number) => {
    if (currentDelay === null) {
      lines[active].time.setValueAtTime(tap.delay, time);
      lines[active].gain.setValueAtTime(1, time);
      currentDelay = tap.delay;
    } else if (Math.abs(tap.delay - currentDelay) > 8e-4) {
      const previous = lines[active];
      active = 1 - active;
      const next = lines[active];
      next.time.setValueAtTime(tap.delay, time);
      previous.gain.setValueAtTime(1, time);
      previous.gain.linearRampToValueAtTime(0, time + 0.037);
      next.gain.setValueAtTime(0, time);
      next.gain.linearRampToValueAtTime(1, time + 0.037);
      currentDelay = tap.delay;
    }
    glideAudioParam(level.gain, tap.gain * wet, time, 0.048);
    glideAudioParam(panner.pan, tap.pan, time, 0.023);
    glideAudioParam(lowpass.frequency, Math.min(tap.cutoff, context.sampleRate * 0.48), time, 0.076);
  };
}

/** Soft-knee limiter in front of `destination`; returns its input node. */
export function createSoftLimiter(context: BaseAudioContext, destination: AudioNode): GainNode {
  const shaper = context.createWaveShaper();
  const curve = new Float32Array(4097);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / 2048 - 1) * 3;
    const magnitude = Math.abs(x);
    curve[i] = magnitude < 0.6 ? x : Math.sign(x) * (0.6 + 0.34 * Math.tanh((magnitude - 0.6) / 0.34));
  }
  shaper.curve = curve;
  shaper.oversample = '2x';
  shaper.connect(destination);
  return createConnectedGain(context, shaper, 1 / 3);
}

/**
 * The effects mixer: one bus per sound category, a limiter, the room reverbs
 * and the early reflections, all ducked and filtered by game mode.
 */
export class EffectsBusMixer {
  declare context: BaseAudioContext;
  declare master: GainNode;
  declare world: BiquadFilterNode;
  declare gear: GainNode;
  declare enemy: GainNode;
  declare threat: GainNode;
  declare impact: GainNode;
  declare spark: GainNode;
  declare ambient: GainNode;
  declare detail: GainNode;
  declare body: GainNode;
  declare shot: GainNode;
  declare contact: GainNode;
  declare transmitted: BiquadFilterNode;
  declare slaps: ((tap: any, wet: number, time: number) => void)[];
  declare nextProbe: number;
  declare nextTurn: number;
  declare vault: AudioParam | undefined;
  declare close: AudioParam;
  declare lastWet: number | undefined;
  declare lastYaw: number;
  declare lastPitch: number;
  declare lastRoll: number;
  declare room: RoomAcoustics | null;

  constructor(audioContext: BaseAudioContext, destination: AudioNode, masterGain: number, rooms?: any) {
    const context = (this.context = audioContext);
    this.master = createConnectedGain(context, destination, masterGain);
    const highpass = createConnectedFilter(context, createSoftLimiter(context, this.master), 'highpass', 28);
    this.world = createConnectedFilter(context, highpass, 'lowpass', 17500);
    const busNames = ['gear', 'enemy', 'threat', 'impact', 'spark', 'ambient', 'detail', 'body', 'shot', 'contact'];
    for (const name of busNames) (this as any)[name] = createConnectedGain(context, name === 'shot' ? highpass : this.world);
    this.transmitted = createConnectedFilter(context, this.body, 'lowpass', 216, 0.72);
    this.setRooms(rooms);
    const reflectionInput = context.createBiquadFilter();
    reflectionInput.type = 'highpass';
    reflectionInput.frequency.value = 172;
    createMonoBusMix(context, [
      [this.shot, 1.06],
      [this.impact, 0.34],
      [this.spark, 0.34],
      [this.enemy, 0.18],
      [this.gear, 0.32],
      [this.detail, 0.18],
    ]).connect(reflectionInput);
    this.slaps = Array.from({ length: REFLECTION_VOICE_COUNT }, () => createReflectionVoice(context, reflectionInput, this.world));
    this.nextProbe = 0;
    this.nextTurn = 0;
  }

  /** Installs the two convolution reverbs once their impulse responses are available. */
  setRooms(rooms?: any): void {
    if (this.vault || !rooms?.vault || !rooms.close) return;
    const context = this.context;
    const reverbInput = createMonoBusMix(context, [
      [this.shot, 0.8],
      [this.impact, 0.55],
      [this.gear, 0.34],
      [this.enemy, 0.392],
      [this.detail, 0.54],
      [this.contact, 0.17],
      [this.spark, 0.283],
    ]);
    const reverbTone = createConnectedFilter(context, this.world, 'lowpass', 6780);
    const vaultSend = createConvolutionSend(context, reverbInput, reverbTone, rooms.vault);
    this.close = createConvolutionSend(context, reverbInput, reverbTone, rooms.close);
    this.vault = vaultSend;
    this.lastWet = undefined;
  }

  /** Sets bus levels for the game mode and refreshes the room acoustics around the camera. */
  update(state: any, time: number, mode: string, muffle: number = 0): void {
    const camera = state?.camera;
    const playing = mode === 'play';
    const upgrading = mode === 'upgrade';
    const paused = mode === 'pause' || upgrading;
    const dead = mode === 'dead';
    const damage = (playing && state?.hud?.damage) || 0;
    const dulling = Math.min(1, Math.max(muffle * 0.39, damage));
    const worldCutoff = upgrading ? 14500 : paused ? 700 : dead ? 1330 : playing ? 17700 * (1 - 0.91 * dulling) : 7600;
    glideAudioParam(this.world.frequency, Math.min(this.context.sampleRate * 0.48, worldCutoff), time, 0.046);
    glideAudioParam(
      this.ambient.gain,
      upgrading ? 0 : paused ? 0.21 : dead ? 0.37 : playing ? 1 - dulling * 0.76 : 0.73,
      time,
      0.072,
    );
    glideAudioParam(this.detail.gain, upgrading ? 0 : paused ? 0.03 : playing ? 1 - dulling * 0.55 : 0.64, time);
    const hostileGain = playing ? 1 - dulling * 0.18 : 0;
    glideAudioParam(this.enemy.gain, hostileGain, time);
    glideAudioParam(this.threat.gain, hostileGain, time);
    glideAudioParam(this.spark.gain, paused ? 0 : 1, time);
    glideAudioParam(this.gear.gain, paused ? 0 : 1, time);
    glideAudioParam(this.impact.gain, paused ? 0 : 1, time);
    glideAudioParam(this.contact.gain, playing || upgrading ? 1 : 0, time, 0.015);
    glideAudioParam(this.shot.gain, playing || upgrading ? 1 : 0, time, 0.026);
    if (!camera) return;
    const wet = upgrading ? 0.057 : paused ? 0.11 : 1;
    const { yaw: yaw = 0, pitch: pitch = 0, roll: roll = 0 } = camera;
    const turned = Math.abs(yaw - this.lastYaw) + Math.abs(pitch - this.lastPitch) + Math.abs(roll - this.lastRoll);
    if (time >= this.nextProbe) {
      this.nextProbe = time + 0.095;
      this.room = state.trace || state.nav?.trace ? probeRoomAcoustics(state) : null;
    } else if (this.room && time >= this.nextTurn && turned > 0.012) orientReflectionTaps(this.room.taps, camera);
    else if (wet === this.lastWet) return;
    this.lastWet = wet;
    this.lastYaw = yaw;
    this.lastPitch = pitch;
    this.lastRoll = roll;
    this.nextTurn = time + 0.023;
    if (this.vault) {
      glideAudioParam(this.vault, wet * (this.room?.vault ?? 0.29), time, 0.16);
      glideAudioParam(this.close, wet * (this.room?.close ?? 0.08), time, 0.1);
    }
    if (this.room) for (let index = 0; index < this.slaps.length; ++index) this.slaps[index](this.room.echoes[index], wet, time);
  }
}
