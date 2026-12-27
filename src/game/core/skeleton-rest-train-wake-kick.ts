import { Vector3 } from 'three';
import { MOVING_TRAIN_HULL_HALF_LENGTH, MOVING_TRAIN_TRACK_X, TRAIN_COACH_HALF_WIDTH } from './train-glass-station-fire';

/**
 * Lists the lighting cells whose packed light records (8 words each) name one
 * of the given sources. Slot 0 of the result holds the number of cells found.
 */
export function collectCellsLitBySources(
  cellTable: Uint32Array,
  cellCount: number,
  sources: Iterable<{ source: number }>,
): Uint32Array {
  const isListedSource = new Uint8Array(256);
  for (const entry of sources) isListedSource[entry.source] = 1;
  const matches = new Uint32Array(cellCount + 1);
  let matchCount = 0;
  for (let cell = 0; cell < cellCount; cell++)
    for (let offset = cellTable[cell]; offset < cellTable[cell + 1]; offset += 8)
      if (isListedSource[cellTable[offset] >>> 24]) {
        matches[++matchCount] = cell;
        break;
      }
  matches[0] = matchCount;
  return matches.slice(0, matchCount + 1);
}

/** Skeleton joint names, in bone-index order. */
export const SKELETON_JOINT_NAMES: string[] = [
    "hips",
    "lumbar",
    "chest",
    "neck",
    "head",
    "jaw",
    "shoulderL",
    "armL",
    "elbowL",
    "wristL",
    "thighL",
    "kneeL",
    "footL",
    "d11L",
    "d12L",
    "d13L",
    "d21L",
    "d22L",
    "d23L",
    "d31L",
    "d32L",
    "d33L",
    "d41L",
    "d42L",
    "d43L",
    "d51L",
    "d52L",
    "d53L",
    "shoulderR",
    "armR",
    "elbowR",
    "wristR",
    "thighR",
    "kneeR",
    "footR",
    "d11R",
    "d12R",
    "d13R",
    "d21R",
    "d22R",
    "d23R",
    "d31R",
    "d32R",
    "d33R",
    "d41R",
    "d42R",
    "d43R",
    "d51R",
    "d52R",
    "d53R",
];

/** Rest position of every joint (and the eye) for each enemy type. */
export const ENEMY_JOINT_REST_POSITIONS: Record<string, Record<string, number[]>> = {
    shambler: {
      hips: [0, 0.956596, 0],
      lumbar: [0, 1.116308, -0.024333],
      chest: [0, 1.314823, -0.0596],
      neck: [0, 1.5249, 0.006605],
      head: [0, 1.618957, 0.038002],
      jaw: [0, 1.626335, 0.054726],
      shoulderL: [0.116028, 1.464854, 0.01717],
      armL: [0.18841, 1.418593, 0.010549],
      elbowL: [0.356494, 1.229865, 0.013902],
      wristL: [0.485856, 1.107153, 0.196234],
      thighL: [0.114486, 0.942513, -0.010812],
      kneeL: [0.155748, 0.524392, 0.023257],
      footL: [0.192103, 0.074012, 0.005183],
      d11L: [0.48742, 1.100973, 0.244116],
      d12L: [0.464753, 1.092363, 0.26682],
      d13L: [0.450937, 1.079245, 0.301294],
      d21L: [0.515946, 1.067871, 0.299384],
      d22L: [0.519474, 1.052274, 0.322448],
      d23L: [0.518728, 1.035137, 0.340906],
      d31L: [0.533742, 1.055595, 0.281034],
      d32L: [0.541261, 1.027947, 0.304218],
      d33L: [0.543665, 1.00566, 0.322985],
      d41L: [0.541433, 1.046663, 0.262558],
      d42L: [0.551069, 1.020359, 0.2787],
      d43L: [0.555881, 0.998539, 0.293235],
      d51L: [0.542726, 1.03597, 0.242041],
      d52L: [0.549231, 1.015992, 0.251021],
      d53L: [0.551291, 1.000805, 0.25783],
      shoulderR: [-0.116028, 1.464854, 0.01717],
      armR: [-0.18841, 1.418593, 0.010549],
      elbowR: [-0.356494, 1.229865, 0.013902],
      wristR: [-0.485856, 1.107153, 0.196234],
      thighR: [-0.114486, 0.942513, -0.010812],
      kneeR: [-0.155748, 0.524392, 0.023257],
      footR: [-0.192103, 0.074012, 0.005183],
      d11R: [-0.48742, 1.100973, 0.244116],
      d12R: [-0.464753, 1.092363, 0.26682],
      d13R: [-0.450937, 1.079245, 0.301294],
      d21R: [-0.515946, 1.067871, 0.299384],
      d22R: [-0.519474, 1.052274, 0.322448],
      d23R: [-0.518728, 1.035137, 0.340906],
      d31R: [-0.533742, 1.055595, 0.281034],
      d32R: [-0.541261, 1.027947, 0.304218],
      d33R: [-0.543665, 1.00566, 0.322985],
      d41R: [-0.541433, 1.046663, 0.262558],
      d42R: [-0.551069, 1.020359, 0.2787],
      d43R: [-0.555881, 0.998539, 0.293235],
      d51R: [-0.542726, 1.03597, 0.242041],
      d52R: [-0.549231, 1.015992, 0.251021],
      d53R: [-0.551291, 1.000805, 0.25783],
      eye: [0.029893, 1.658328, 0.123294],
    },
    runner: {
      hips: [0, 0.910379, 0],
      lumbar: [0, 1.062818, -0.022881],
      chest: [0, 1.250691, -0.054111],
      neck: [0, 1.451196, 0.007562],
      head: [0, 1.542635, 0.042171],
      jaw: [0, 1.550682, 0.053291],
      shoulderL: [0.106999, 1.392896, 0.017101],
      armL: [0.179736, 1.349697, 0.012575],
      elbowL: [0.33978, 1.168091, 0.012809],
      wristL: [0.465434, 1.049015, 0.189855],
      thighL: [0.106469, 0.901995, -0.010396],
      kneeL: [0.147209, 0.499667, 0.022669],
      footL: [0.184387, 0.083972, 0.009287],
      d11L: [0.466806, 1.042916, 0.236288],
      d12L: [0.44489, 1.034706, 0.258364],
      d13L: [0.431697, 1.021743, 0.291632],
      d21L: [0.494461, 1.010672, 0.29004],
      d22L: [0.497854, 0.995628, 0.312281],
      d23L: [0.497234, 0.979149, 0.330135],
      d31L: [0.511584, 0.998643, 0.27212],
      d32L: [0.519093, 0.972141, 0.294531],
      d33L: [0.521708, 0.950525, 0.312985],
      d41L: [0.519345, 0.990077, 0.254368],
      d42L: [0.528965, 0.96483, 0.27002],
      d43L: [0.533552, 0.943592, 0.284089],
      d51L: [0.520778, 0.979924, 0.234458],
      d52L: [0.527002, 0.960453, 0.243104],
      d53L: [0.528812, 0.945635, 0.249595],
      shoulderR: [-0.106999, 1.392896, 0.017101],
      armR: [-0.179736, 1.349697, 0.012575],
      elbowR: [-0.33978, 1.168091, 0.012809],
      wristR: [-0.465434, 1.049015, 0.189855],
      thighR: [-0.106469, 0.901995, -0.010396],
      kneeR: [-0.147209, 0.499667, 0.022669],
      footR: [-0.184387, 0.083972, 0.009287],
      d11R: [-0.466806, 1.042916, 0.236288],
      d12R: [-0.44489, 1.034706, 0.258364],
      d13R: [-0.431697, 1.021743, 0.291632],
      d21R: [-0.494461, 1.010672, 0.29004],
      d22R: [-0.497854, 0.995628, 0.312281],
      d23R: [-0.497234, 0.979149, 0.330135],
      d31R: [-0.511584, 0.998643, 0.27212],
      d32R: [-0.519093, 0.972141, 0.294531],
      d33R: [-0.521708, 0.950525, 0.312985],
      d41R: [-0.519345, 0.990077, 0.254368],
      d42R: [-0.528965, 0.96483, 0.27002],
      d43R: [-0.533552, 0.943592, 0.284089],
      d51R: [-0.520778, 0.979924, 0.234458],
      d52R: [-0.527002, 0.960453, 0.243104],
      d53R: [-0.528812, 0.945635, 0.249595],
      eye: [0.02888, 1.582847, 0.120576],
    },
    brute: {
      hips: [0, 1.106884, 0],
      lumbar: [0, 1.287666, -0.028705],
      chest: [0, 1.514126, -0.068704],
      neck: [0, 1.752361, 0.009283],
      head: [0, 1.861473, 0.047931],
      jaw: [0, 1.869494, 0.068453],
      shoulderL: [0.145264, 1.683472, 0.023079],
      armL: [0.2424, 1.632247, 0.015836],
      elbowL: [0.458028, 1.415358, 0.016053],
      wristL: [0.629592, 1.270474, 0.249017],
      thighL: [0.143944, 1.096381, -0.013138],
      kneeL: [0.197996, 0.62044, 0.029117],
      footL: [0.253917, 0.11097, 0.010865],
      d11L: [0.631749, 1.263338, 0.308927],
      d12L: [0.602033, 1.253359, 0.337316],
      d13L: [0.584149, 1.237977, 0.380309],
      d21L: [0.668693, 1.224809, 0.378025],
      d22L: [0.673232, 1.206777, 0.406703],
      d23L: [0.672402, 1.187059, 0.429798],
      d31L: [0.691961, 1.210431, 0.355093],
      d32L: [0.701833, 1.178678, 0.383924],
      d33L: [0.705305, 1.152978, 0.407588],
      d41L: [0.702419, 1.200273, 0.332122],
      d42L: [0.715008, 1.169996, 0.352202],
      d43L: [0.721288, 1.144714, 0.37037],
      d51L: [0.704087, 1.188069, 0.306368],
      d52L: [0.712508, 1.164921, 0.317511],
      d53L: [0.71525, 1.147327, 0.326039],
      shoulderR: [-0.145264, 1.683472, 0.023079],
      armR: [-0.2424, 1.632247, 0.015836],
      elbowR: [-0.458028, 1.415358, 0.016053],
      wristR: [-0.629592, 1.270474, 0.249017],
      thighR: [-0.143944, 1.096381, -0.013138],
      kneeR: [-0.197996, 0.62044, 0.029117],
      footR: [-0.253917, 0.11097, 0.010865],
      d11R: [-0.631749, 1.263338, 0.308927],
      d12R: [-0.602033, 1.253359, 0.337316],
      d13R: [-0.584149, 1.237977, 0.380309],
      d21R: [-0.668693, 1.224809, 0.378025],
      d22R: [-0.673232, 1.206777, 0.406703],
      d23R: [-0.672402, 1.187059, 0.429798],
      d31R: [-0.691961, 1.210431, 0.355093],
      d32R: [-0.701833, 1.178678, 0.383924],
      d33R: [-0.705305, 1.152978, 0.407588],
      d41R: [-0.702419, 1.200273, 0.332122],
      d42R: [-0.715008, 1.169996, 0.352202],
      d43R: [-0.721288, 1.144714, 0.37037],
      d51R: [-0.704087, 1.188069, 0.306368],
      d52R: [-0.712508, 1.164921, 0.317511],
      d53R: [-0.71525, 1.147327, 0.326039],
      eye: [0.04006, 1.905888, 0.150334],
    },
};

export const { abs: wakeAbs, min: wakeMin, max: wakeMax } = Math;

export const pressureRayScratch = new Vector3();

export const wakeSourceScratch = new Vector3();

/** True when geometry lies between a pressure source and the point it would push. */
export const isPressureBlocked = (trace: any, target: Vector3, source: Vector3): boolean => {
  if (!trace) return false;
  pressureRayScratch.subVectors(target, source);
  pressureRayScratch.y += 0.043;
  const distance = pressureRayScratch.length();
  return distance > 0.11 && !!trace(source, pressureRayScratch.multiplyScalar(1 / distance), distance - 0.08);
};

interface PressurePulse {
  p: Vector3;
  r2: number;
  step: boolean;
  energy: number;
}

/**
 * Samples, once per frame, everything that can shove loose debris around: the
 * wake of the moving train, footsteps and landings, and explosions.
 */
export class DebrisPressureField {
  declare start: number | undefined;
  declare previous: number | undefined;
  declare seen: WeakSet<object>;
  declare pulses: PressurePulse[];
  declare trace: any;
  declare time: number;
  declare power: number;
  declare center: number;
  declare active: boolean;
  declare prev: number;
  declare run: number | undefined;
  declare low: number;
  declare high: number;
  declare live: boolean;

  reset(): void {
    this.start = this.previous = undefined;
    this.seen = new WeakSet();
    this.pulses = [];
  }

  constructor() {
    this.reset();
  }

  sample(state: any, dt: number, trace: any): this {
    this.pulses.length = 0;
    this.trace = trace;
    this.time = state.time;
    const line: any = state.line;
    this.power = line?.active ? wakeMin(1, (line.speed ?? 0) / 23) : 0;
    this.start = line?.start ?? 0;
    this.center = line?.z ?? 0;
    this.active = !!line?.active;
    this.prev =
      this.previous == null || this.run !== this.start || !this.active || this.previous > line.z
        ? this.center - (line?.speed ?? 0) * dt
        : this.previous;
    this.previous = this.active ? this.center : undefined;
    this.run = this.start;
    this.low = this.prev - MOVING_TRAIN_HULL_HALF_LENGTH;
    this.high = this.center + MOVING_TRAIN_HULL_HALF_LENGTH;
    for (const event of state.events ?? []) {
      if (this.seen.has(event) || !event.pos) continue;
      const isFootfall = event.type === 'step' || event.type === 'land';
      const isBlast =
        event.type === 'detonate' ||
        (event.type === 'failure' && (event.kind === 'panel' || event.kind === 'fuel'));
      if (!isFootfall && !isBlast) continue;
      this.seen.add(event);
      const radius = isBlast
        ? event.kind === 'fuel'
          ? 5.4
          : event.kind === 'panel'
            ? 3.26
            : (event.radius ?? 3.11)
        : event.type === 'land'
          ? 0.48
          : 0.29;
      this.pulses.push({
        p: event.pos,
        r2: radius * radius,
        step: isFootfall,
        energy: isFootfall ? (event.type === 'land' ? 1.87 : 1.04) : 4.63,
      });
    }
    this.live = this.power > 0.12 || this.pulses.length > 0;
    return this;
  }

  /** Train wake: pushes an item once as the nose passes it and once as the tail leaves. */
  train(item: any, position: Vector3, impulse: Vector3): boolean {
    if (this.power < 0.12 || position.y > 2.65 || position.y < -1.32) return false;
    const offsetX = position.x - MOVING_TRAIN_TRACK_X;
    const gap = wakeAbs(offsetX) - TRAIN_COACH_HALF_WIDTH;
    if (gap > 4.35 || gap < -0.29) return false;
    const lead = 0.98 - 0.17 * gap;
    const frontZ = position.z - lead;
    const backZ = position.z + 0.43;
    const frontPassed = frontZ > this.prev + MOVING_TRAIN_HULL_HALF_LENGTH && frontZ <= this.high;
    const backPassed = backZ > this.low && backZ <= this.center - MOVING_TRAIN_HULL_HALF_LENGTH;
    if (!frontPassed && !backPassed) return false;
    const wakeKey = frontPassed ? 'frontWake' : 'backWake';
    if (item[wakeKey] === this.start) return false;
    item[wakeKey] = this.start;
    const side = offsetX < 0 ? -1 : 1;
    wakeSourceScratch.set(
      MOVING_TRAIN_TRACK_X + side * (TRAIN_COACH_HALF_WIDTH + 0.04),
      wakeMax(-0.03, position.y) + 0.361,
      position.z - (backPassed ? 0.76 : 0.38),
    );
    if (isPressureBlocked(this.trace, position, wakeSourceScratch)) return false;
    const falloff = 1 - wakeMax(0, gap) / 4.35;
    const strength = this.power * falloff * falloff * (backPassed ? 0.87 : 1);
    if (strength < 0.035) return false;
    impulse
      .set((backPassed ? -0.67 : 1.39) * side, backPassed ? 0.84 : 1.21, backPassed ? 2.54 : 1.83)
      .multiplyScalar(strength);
    return true;
  }

  /** Writes the impulse this frame's pressure gives an item; false when there is none. */
  kick(item: any, position: Vector3, impulse: Vector3, scale = 1): boolean {
    if (!this.live) return false;
    if (this.train(item, position, impulse)) {
      impulse.multiplyScalar(scale);
      return true;
    }
    for (const pulse of this.pulses) {
      const distanceSq = position.distanceToSquared(pulse.p);
      if (distanceSq >= pulse.r2) continue;
      if (pulse.step) {
        if (wakeAbs(position.y - pulse.p.y) > 0.159 || this.time < item.kickedUntil) continue;
        item.kickedUntil = this.time + 0.26;
      } else if (isPressureBlocked(this.trace, position, pulse.p)) continue;
      const strength = pulse.energy * scale * (1 - Math.sqrt(distanceSq / pulse.r2));
      if (!(strength < 0.068)) {
        impulse.subVectors(position, pulse.p).setY(0).normalize();
        impulse.y = pulse.step ? 0.37 : 0.69;
        impulse.multiplyScalar(strength);
        return true;
      }
    }
    return false;
  }

  /** Collides a small item with the moving train body, pushing it ahead or aside. */
  hull(position: Vector3, velocity: Vector3, radius: number): boolean {
    if (
      !this.active ||
      position.y < -0.883 - radius ||
      position.y > 2.52 + radius ||
      position.z > this.high + radius ||
      position.z < this.center - MOVING_TRAIN_HULL_HALF_LENGTH - radius
    )
      return false;
    const offsetX = position.x - MOVING_TRAIN_TRACK_X;
    const halfWidth = TRAIN_COACH_HALF_WIDTH + radius;
    if (wakeAbs(offsetX) >= halfWidth) return false;
    const side = offsetX < 0 ? -1 : 1;
    const noseDepth = this.high + radius - position.z;
    if (
      noseDepth < halfWidth - wakeAbs(offsetX) ||
      (this.power > 0.018 && noseDepth < 0.97 && position.z >= this.prev + MOVING_TRAIN_HULL_HALF_LENGTH - radius)
    ) {
      position.z = this.high + radius + 0.001;
      velocity.z = wakeMax(0.26, -velocity.z * 0.48, this.power * 18.74);
      velocity.x = side * wakeMin(5.1, wakeAbs(velocity.x) + this.power * 2.16);
      velocity.y = wakeMax(velocity.y, wakeMin(2.5, this.power * 2.42));
    } else {
      position.x = MOVING_TRAIN_TRACK_X + side * (halfWidth + 0.001);
      velocity.x = side * wakeMax(0.24, wakeAbs(velocity.x) * 0.46);
      velocity.z += this.power * 0.63;
    }
    return true;
  }
}
