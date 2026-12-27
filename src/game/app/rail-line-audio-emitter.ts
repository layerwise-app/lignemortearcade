import { clampSim, clonePoint3, createSimRandom } from '../core/sim-math-box-colliders';
import { MOVING_TRAIN_HULL_HALF_LENGTH, MOVING_TRAIN_TRACK_X, TRAIN_COACH_HALF_WIDTH, TRAIN_COACH_LENGTH, TRAIN_COACH_Z_OFFSETS, TRAIN_DOOR_Z_OFFSETS, TRAIN_STOP_Z } from '../core/train-glass-station-fire';
import { glideAudioParam, spatialiseSoundSource } from './spatial-audio-acoustics';

interface RailPoint {
  x: number;
  y: number;
  z: number;
}

export const clampUnitRailLine = (value: number): number => clampSim(value, 0, 1);
/** A point on the track centreline at the given z. */
export const trackCentrePoint = (z: number, y: number = 0.4): RailPoint => ({ x: MOVING_TRAIN_TRACK_X, y: y, z: z });
/** Offsets of every wheel axle along the train, relative to a rail joint. */
export const TRAIN_AXLE_OFFSETS: number[] = TRAIN_COACH_Z_OFFSETS.flatMap((carOffset: number) =>
  [5.147, -5.147].flatMap((bogieOffset: number) => [
    carOffset + bogieOffset + 0.857,
    carOffset + bogieOffset - 0.857,
  ]),
);
export const ENEMY_LINE_EVENT_TYPES = new Set(['threshold', 'charge', 'wallSlam', 'pounce', 'breach']);
export const TRAIN_DOOR_SOUND_Z: number[] = TRAIN_DOOR_Z_OFFSETS.map((doorOffset: number) => doorOffset + TRAIN_STOP_Z);
export const soundPointDistance = (a: any, b: any): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const blastPressureFalloff = (a: any, b: any): number => Math.max(0.26, 1 / (1 + soundPointDistance(a, b) / 17));

/** Where the train is heard from: nearest point of the train, its middle, doppler and roll-off. */
export function trainListeningGeometry(listener: any, train: any): any {
  const alongTrain = clampSim(listener.z - train.z, -MOVING_TRAIN_HULL_HALF_LENGTH, MOVING_TRAIN_HULL_HALF_LENGTH);
  const nearPoint = trackCentrePoint(train.z + alongTrain, -0.36);
  const middlePoint = trackCentrePoint(train.z, 0.48);
  const gap = soundPointDistance(listener, nearPoint);
  const closingSpeed = (train.speed * (listener.z - middlePoint.z)) / Math.max(0.01, soundPointDistance(listener, middlePoint));
  const doppler = 343 / (343 - clampSim(closingSpeed, -52, 52));
  return { near: nearPoint, middle: middlePoint, gap: gap, doppler: doppler, roll: 1 / Math.sqrt(1 + (gap / 13) ** 2) };
}

/** All sound of the rail line: the train itself, its doors, track hazards and line events. */
export class RailLineAudio {
  declare mixer: any;
  declare loops: Map<string, any>;
  declare rng: () => number;
  declare next: Record<string, number>;
  declare start: any;
  declare z: any;
  declare phase: any;
  declare horn: any;
  declare brake: any;
  declare pass: any;
  declare flange: any;
  declare shudder: any;
  declare throng: any;
  declare join: boolean;
  declare epoch: number;
  declare joint: number;
  declare elapsed: number;

  constructor(mixer: any) {
    this.mixer = mixer;
    this.loops = new Map();
  }

  reset(): void {
    this.rng = createSimRandom(1577367);
    this.loops.clear();
    this.next = {};
    this.start = this.z = this.phase = this.horn = this.brake = null;
    this.pass = this.flange = this.shudder = this.throng = null;
    this.join = false;
    this.epoch = 0;
  }

  /** Rate limiter: true (and re-arms the named timer) when the cooldown has run out. */
  ready(key: string, time: number, interval: number, jitter: number = 0): boolean {
    if (this.next[key] > time) return false;
    this.next[key] = time + interval + (jitter ? this.rng() * jitter : 0);
    return true;
  }

  emit(lineEvent: any, time: number, actor?: any): void {
    const mixer = this.mixer;
    const camera = mixer.game.camera;
    const position = lineEvent.pos;
    if (!camera || !position) return;
    const channel =
      lineEvent.type === 'armor' ? 'weapons' : ENEMY_LINE_EVENT_TYPES.has(lineEvent.type) ? 'enemies' : 'environment';
    const base = { pos: position, channel: channel, bus: 'impact', at: time + soundPointDistance(camera, position) / 343 };
    const pitch = 0.916 + this.rng() * 0.163;
    switch (lineEvent.type) {
      case 'threshold': {
        if (!this.ready('threshold', time, 0.105)) break;
        const isRunner = lineEvent.kind === 'runner';
        mixer.play(isRunner ? 'stumble' : 'sill', isRunner ? 0.394 : 0.451, {
          ...base,
          bus: 'enemy',
          speed: pitch * (isRunner ? 1.08 : 0.944),
          sight: false,
          falloff: 0.61,
        });
        if (!isRunner)
          mixer.play('stepgrit', 0.179, {
            ...base,
            speed: pitch,
            at: base.at + 0.302,
            pos: { ...position, x: position.x + 0.73 },
          });
        if (
          actor?.death < 0 &&
          soundPointDistance(camera, position) < 13 &&
          time >= mixer.nextVoice &&
          this.ready('exitCall', time, 0.83, 0.31)
        ) {
          mixer.speak(actor, isRunner ? 'shriek' : 'snarl', isRunner ? 0.392 : 0.524, base.at, isRunner ? 0.978 : 0.841);
          mixer.nextVoice = time + 0.39;
        }
        break;
      }
      case 'armor': {
        if (!this.ready(lineEvent.broken ? 'break' : 'plate', time, 0.047)) break;
        const plateOptions = { ...base, bus: 'contact', falloff: 0.5, at: base.at + 0.016, speed: pitch, sight: false };
        mixer.play(lineEvent.broken ? 'shatterPlate' : 'strikePlate', lineEvent.broken ? 0.66 : 0.59, plateOptions);
        if (lineEvent.broken) {
          mixer.play('spall', 0.34, { ...base, at: base.at + 0.061, speed: 0.88 * pitch });
        } else if (lineEvent.zone === 'head') {
          mixer.play('brass', 0.138, { ...plateOptions, at: base.at + 0.079, speed: 0.75 * pitch });
        }
        break;
      }
      case 'charge': {
        if (!this.ready('charge', time, 0.38)) break;
        if (actor && actor.death < 0) mixer.speak(actor, 'bellow', 0.64, time, actor.rage ? 0.78 : 0.67);
        mixer.play('stepdeck', 0.419, { ...base, speed: 0.56, falloff: 0.57 });
        mixer.play('strikePlate', 0.313, { ...base, speed: 0.35, at: base.at + 0.084 });
        break;
      }
      case 'wallSlam': {
        if (!this.ready('wallSlam', time, 0.141)) break;
        const force = 0.43 + 0.57 * clampUnitRailLine(lineEvent.strength ?? 0.8);
        const surface = ['metal', 'wood', 'glass'].includes(lineEvent.material) ? lineEvent.material : 'concrete';
        const slamOptions = { ...base, speed: pitch * 0.786, falloff: 0.59, sight: false };
        mixer.play('strikePlate', force * 0.54, { ...slamOptions, speed: 0.46 * pitch });
        mixer.play(surface, force * 0.644, { ...slamOptions, at: base.at + 0.008 });
        mixer.play('bogie', force * 0.459, { ...slamOptions, at: base.at + 0.031, speed: pitch * 0.67 });
        const debrisSound = surface === 'wood' ? 'splinters' : 'spall';
        const debrisPosition = {
          x: position.x + 0.32 * (lineEvent.normal?.x || 0),
          y: position.y - 0.67,
          z: position.z + 0.32 * (lineEvent.normal?.z || 0),
        };
        mixer.play(debrisSound, force * 0.284, { ...slamOptions, pos: debrisPosition, at: base.at + 0.119, speed: pitch });
        if (actor && actor.death < 0) mixer.speak(actor, 'pain', 0.51 * force, base.at + 0.065, 0.638);
        mixer.pressure = Math.max(mixer.pressure, 0.53 * force * blastPressureFalloff(camera, position));
        break;
      }
      case 'pounce': {
        if (!this.ready('pounce', time, 0.158)) break;
        const airTime = actor?.entry?.duration ?? Math.sqrt(Math.abs(position.y - lineEvent.to.y) / 5.93);
        if (actor && actor.death < 0 && !actor.entry?.abort) mixer.speak(actor, 'shriek', 0.505, time, 1.31);
        mixer.play('swing', 0.41, { ...base, pos: lineEvent.to, speed: 0.68 * pitch, at: base.at + airTime * 0.51 });
        mixer.play('stepgrit', 0.36, {
          ...base,
          pos: lineEvent.to,
          bus: 'enemy',
          speed: 0.65 * pitch,
          at: base.at + airTime,
        });
        break;
      }
      case 'breach':
        if (!this.ready('breach', time, 0.162)) break;
        mixer.play(lineEvent.glass ? 'glass' : 'metal', 0.388, { ...base, sight: false, speed: pitch * 0.7 });
        mixer.play(lineEvent.glass ? 'spall' : 'splinters', 0.218, {
          ...base,
          at: base.at + 0.072,
          speed: pitch * 0.73,
        });
        break;
      case 'crush':
        if (lineEvent.id && !this.ready('crush', time, 0.11)) break;
        mixer.play('bogie', lineEvent.id ? 0.45 : 0.77, { ...base, speed: 0.64 * pitch, falloff: 0.62, sight: false });
        mixer.play('collapse', lineEvent.id ? 0.31 : 0.56, {
          ...base,
          speed: pitch,
          at: base.at + 0.04,
          sight: false,
        });
        break;
      case 'shock':
        if (!this.ready('shock', time, 0.169)) break;
        mixer.play('discharge', 0.318, { ...base, speed: 1.52 * pitch });
        mixer.play('arc', 0.235, { ...base, speed: 1.24 * pitch });
        break;
      case 'rupture':
        if (lineEvent.kind === 'panel') {
          mixer.play('groan', 0.318, { ...base, speed: 1.47 });
          mixer.play('metal', 0.295, { ...base, speed: 0.61 * pitch, at: base.at + 0.073 });
        } else if (lineEvent.kind === 'fuel') {
          mixer.play('steam', 0.213, { ...base, speed: 2.64 * pitch });
        } else {
          mixer.play('spall', 0.325, { ...base, speed: pitch });
        }
        break;
      case 'failure':
        if (lineEvent.kind === 'fuel') {
          mixer.play('fireball', 0.95, { ...base, bus: 'shot', falloff: 0.53, speed: 0.88 * pitch, sight: false });
          mixer.play('metal', 0.51, { ...base, speed: 0.57 * pitch, at: base.at + 0.109 });
          mixer.play('embers', 0.326, { ...base, speed: 0.63 * pitch, at: base.at + 0.247 });
          mixer.pressure = Math.max(mixer.pressure, blastPressureFalloff(position, camera));
        } else if (lineEvent.kind === 'panel') {
          mixer.play('collapse', 0.63, { ...base, speed: 0.74 * pitch, falloff: 0.6 });
          mixer.play('concrete', 0.47, { ...base, speed: 0.66 * pitch });
          mixer.play('spall', 0.27, { ...base, speed: 0.57, at: base.at + 0.172 });
        } else if (lineEvent.kind === 'water') {
          mixer.play('water', 0.46, { ...base, speed: 0.71 * pitch });
          mixer.play('steam', 0.281, { ...base, speed: pitch, at: base.at + 0.064 });
        } else if (lineEvent.kind === 'arc') {
          mixer.play('arc', 0.462, { ...base, speed: 0.77 * pitch });
          mixer.play('flashover', 0.411, { ...base, speed: 0.53 });
          mixer.play('short', 0.32, { ...base, speed: 0.71 });
        }
        break;
    }
  }

  /** Keeps a named moving loop alive for this update and steers its level, pan, filter and pitch. */
  bed(
    loopName: string,
    position: any,
    level: number,
    speed: number,
    bus: string = 'detail',
    attenuate: boolean = false,
  ): void {
    if (level < 0.002) return;
    const mixer = this.mixer;
    const now = mixer.context.currentTime;
    let voice = this.loops.get(loopName);
    if (!voice || voice.fading || !mixer.voices.has(voice)) {
      voice = mixer.play(loopName, level, {
        channel: 'environment',
        bus: bus,
        loop: true,
        moving: true,
        pos: position,
        speed: speed,
      });
      if (!voice) return;
      this.loops.set(loopName, voice);
    }
    const cue = spatialiseSoundSource(mixer.game, position, attenuate, now >= voice.probe ? undefined : voice.cover);
    voice.pos = position;
    if (!(voice.probe > now)) {
      voice.probe = now + 0.146;
      voice.cover = cue.cover;
    }
    voice.epoch = this.epoch;
    const targetLevel = attenuate ? level * cue.volume : level;
    glideAudioParam(voice.gain.gain, targetLevel, now, 0.045);
    glideAudioParam(voice.pan.pan, cue.pan * (attenuate ? 0.89 : 0.68), now, 0.031);
    glideAudioParam(voice.filter.frequency, cue.cutoff, now, 0.032);
    glideAudioParam(voice.source.playbackRate, speed, now, 0.044);
  }

  /** Loops and crackles for the strongest burst water main, fuel fire and live arc near the listener. */
  hazards(game: any, line: any, time: number): void {
    if (!line.damage?.active.length) return;
    let waterHazard: any;
    let fuelHazard: any;
    let arcHazard: any;
    let waterStrength = 0.003;
    let fuelStrength = 0.003;
    let arcStrength = 0.03;
    const camera = game.camera;
    for (const hazard of line.damage.active) {
      if (!hazard.fired || !hazard.power) continue;
      const strength = hazard.power / (1 + soundPointDistance(camera, hazard) * 0.24);
      if (hazard.kind === 'water' && strength > waterStrength) {
        waterHazard = hazard;
        waterStrength = strength;
      }
      if (hazard.kind === 'fuel' && strength > fuelStrength) {
        fuelHazard = hazard;
        fuelStrength = strength;
      }
      const electricStrength = hazard.kind === 'arc' ? strength : hazard.charged * strength;
      if (electricStrength > arcStrength) {
        arcHazard = hazard;
        arcStrength = electricStrength;
      }
    }
    if (waterHazard)
      this.bed('waterMain', waterHazard, 0.164 * waterHazard.power, 0.893 + 0.19 * waterHazard.power, 'ambient', true);
    if (fuelHazard) {
      const firePosition = { x: fuelHazard.dx, y: fuelHazard.floor + 0.37, z: fuelHazard.dz };
      this.bed('barrelFire', firePosition, 0.238 * fuelHazard.power, 0.75 + 0.146 * fuelHazard.power, 'ambient', true);
      if (fuelStrength > 0.25 && this.ready('embers', time, 0.79, 0.86))
        this.mixer.play('embers', 0.13, {
          pos: firePosition,
          channel: 'environment',
          bus: 'detail',
          speed: 0.62 + this.rng() * 0.72,
        });
    }
    if (arcHazard && this.ready('spark', time, 0.442, 0.25))
      this.mixer.play('short', 0.134 * arcHazard.power, {
        pos: arcHazard,
        channel: 'environment',
        bus: 'detail',
        speed: 0.91 + this.rng() * 0.3,
      });
  }

  /** Plays a door sound at the train door nearest the listener, with a quieter echo from the next one. */
  doors(game: any, soundName: string, level: number, speed: number = 1, elapsed: number = 0): void {
    const camera = game.camera;
    const doorX = MOVING_TRAIN_TRACK_X + Math.sign(camera.x - MOVING_TRAIN_TRACK_X) * (TRAIN_COACH_HALF_WIDTH + 0.056);
    let nearestDoorZ = TRAIN_DOOR_SOUND_Z[0];
    for (const doorZ of TRAIN_DOOR_SOUND_Z) {
      if (Math.abs(camera.z - doorZ) < Math.abs(camera.z - nearestDoorZ)) nearestDoorZ = doorZ;
    }
    const now = this.mixer.context.currentTime;
    const shape = soundName === 'releaseDoors' ? [1, 0.26, 0.78, 0.38] : undefined;
    this.mixer.play(soundName, level, {
      channel: 'environment',
      at: now,
      speed: speed,
      elapsed: elapsed,
      shape: shape,
      pos: { x: doorX, y: 1.29, z: nearestDoorZ },
      bus: 'detail',
      sight: false,
      falloff: 0.49,
    });
    const neighbourDoorZ = nearestDoorZ + (nearestDoorZ > TRAIN_STOP_Z ? -TRAIN_COACH_LENGTH : TRAIN_COACH_LENGTH);
    this.mixer.play(soundName, level * 0.38, {
      channel: 'environment',
      at: now + Math.max(0, 0.044 - elapsed),
      speed: speed * 0.975,
      shape: shape,
      elapsed: Math.max(0, elapsed - 0.044),
      pos: { x: doorX, y: 1.26, z: neighbourDoorZ },
      bus: 'detail',
      sight: false,
    });
  }

  /** Sequences the train's cues from its phase clock, able to join a phase part-way through. */
  train(game: any, line: any, time: number): void {
    const mixer = this.mixer;
    const camera = game.camera;
    const { elapsed: elapsed, remaining: remaining, phase: phase, speed: trainSpeed, z: trainZ } = line;
    const isNewRun = this.start !== line.start;
    if (isNewRun) {
      this.start = line.start;
      this.joint = Math.round(camera.z / 11.7) * 11.7;
    }
    const joining = this.join || isNewRun;
    const previousElapsed = this.join
      ? elapsed
      : isNewRun || this.phase !== phase
        ? Math.max(-0.01, elapsed - 0.18)
        : this.elapsed;
    this.join = false;
    const crossed = (cueTime: number) => previousElapsed < cueTime && elapsed >= cueTime;
    const phaseLength = elapsed + remaining;
    /** Seconds since the cue should have started, or null when it should not start now. */
    const cueOffset = (cueTime: number) =>
      joining ? (elapsed >= cueTime ? elapsed - cueTime : null) : crossed(cueTime) ? 0 : null;
    const doorCue = (cueTime: number, soundName: string, level: number, speed?: number) => {
      const offset = cueOffset(cueTime);
      if (offset !== null) this.doors(game, soundName, level, speed, offset);
    };
    const hornPosition = trackCentrePoint(trainZ + MOVING_TRAIN_HULL_HALF_LENGTH + 0.06, 1.97);
    const { near: nearPoint, middle: middlePoint, gap: gap, doppler: doppler, roll: roll } = trainListeningGeometry(camera, line);
    const arriving = phase === 'arrival';
    const stopped = phase === 'unload' || phase === 'assault';
    if (phase === 'warning' && crossed(0)) mixer.play('arrivalBell', 0.218, { bus: 'detail', speed: 1, at: time });
    if (phase === 'warning' || (joining && !line.opening && (arriving || phase === 'express'))) {
      const offset = cueOffset(phase === 'warning' ? phaseLength - 1.035 : -1.035);
      if (offset !== null)
        this.horn = mixer.play('railHorn', 0.672, {
          pos: hornPosition,
          bus: 'detail',
          speed: 1.054,
          falloff: 0.35,
          sight: false,
          elapsed: offset,
        });
    }
    if (arriving || (joining && stopped)) {
      const arrivalEnd = arriving ? phaseLength : 0;
      const trainOptions = { pos: nearPoint, bus: 'detail', sight: false, falloff: 0.48 };
      const trainCue = (
        leadTime: number,
        field: string,
        soundName: string,
        level: number,
        speed: number,
        bus: string = 'detail',
        shape?: number[],
      ) => {
        const offset = cueOffset(arrivalEnd - leadTime);
        if (offset !== null)
          (this as any)[field] = mixer.play(soundName, level, {
            ...trainOptions,
            bus: bus,
            speed: speed,
            shape: shape,
            elapsed: offset,
          });
      };
      trainCue(3.92, 'pass', 'cabRush', 0.568, 1.04);
      trainCue(3.26, 'flange', 'flange', 0.317, 1.016);
      trainCue(2.93, 'throng', 'cabin', 0.34, 1.053, 'enemy');
      trainCue(2.18, 'shudder', 'pounding', 0.285, 1.16, 'detail', [1, 1.87, 2.62, 0.21]);
      if (arriving && crossed(arrivalEnd - 0.266)) mixer.play('brakeCatch', 0.488, { ...trainOptions, speed: 1 });
      if (line.last) {
        const offset = cueOffset(arrivalEnd - 3.98);
        if (offset !== null)
          this.brake = mixer.play('brake', 0.357, {
            ...trainOptions,
            speed: 0.971,
            falloff: 0.55,
            elapsed: offset,
            shape: [1, 1.84, 2.51, 0.49],
          });
        doorCue(arrivalEnd - 0.582, 'releaseDoors', 0.421);
        doorCue(arrivalEnd - 0.46, 'doorRail', 0.412, 1.2);
      }
    }
    if (phase === 'unload') {
      doorCue(0, 'releaseDoors', 0.421);
      doorCue(0.125, 'doorRail', 0.494, 1.19);
      if (crossed(0.812)) this.doors(game, 'interlock', 0.303, 1.081);
      doorCue(phaseLength - 1.42, 'railAlarm', 0.242, 0.993);
    } else if (phase === 'assault') {
      doorCue(phaseLength - 2.65, 'railAlarm', 0.243);
      doorCue(phaseLength - 1.37, 'railAlarm', 0.252, 1.012);
    } else if (phase === 'depart') {
      doorCue(0, 'closeDoors', 0.465);
      if (line.last && crossed(0)) mixer.play('short', 0.273, { bus: 'impact', speed: 0.66 });
      const offset = cueOffset(0);
      if (offset !== null && offset < 0.493)
        mixer.play('interlock', 0.323, {
          pos: nearPoint,
          bus: 'detail',
          at: time + 0.493 - offset,
          speed: 0.978,
          sight: false,
        });
    }
    const breakoutOffset = stopped ? cueOffset(phase === 'unload' ? 0.396 : 0) : null;
    if (breakoutOffset !== null) {
      const facing = Math.cos(camera.yaw) < 0 ? 1 : -1;
      let aheadDoorZ = TRAIN_DOOR_SOUND_Z[0];
      for (const doorZ of TRAIN_DOOR_SOUND_Z) {
        if (Math.abs(doorZ - camera.z - 4 * facing) < Math.abs(aheadDoorZ - camera.z - 4 * facing)) aheadDoorZ = doorZ;
      }
      mixer.play('breakout', phase === 'unload' ? 0.471 : 0.358, {
        pos: { x: MOVING_TRAIN_TRACK_X + Math.sign(camera.x - MOVING_TRAIN_TRACK_X) * 1.084, y: 1.471, z: aheadDoorZ },
        bus: 'enemy',
        speed: 0.938,
        falloff: 0.61,
        sight: false,
        shape: [1.25, 0.68, 2.4, 0.91],
        elapsed: breakoutOffset,
      });
    }
    if (this.pass) this.pass.pos = trackCentrePoint(trainZ + MOVING_TRAIN_HULL_HALF_LENGTH - 0.4, 0.697);
    if (this.flange) this.flange.pos = nearPoint;
    if (this.shudder) this.shudder.pos = { ...nearPoint, y: 1.157, z: nearPoint.z - 1.6 };
    if (this.throng) this.throng.pos = { ...nearPoint, y: 1.471, z: nearPoint.z - 3.1 };
    if (this.horn) this.horn.pos = hornPosition;
    if (this.brake) this.brake.pos = nearPoint;
    const fastness = clampUnitRailLine(trainSpeed / 28);
    const rolling = Math.sqrt(clampUnitRailLine(trainSpeed / 12));
    const ducking = 1 - mixer.pressure * 0.27;
    this.bed('wheels', nearPoint, 0.55 * roll * rolling * ducking, (0.65 + 0.402 * fastness) * doppler);
    this.bed(
      'traction',
      middlePoint,
      (0.166 + 0.229 * fastness) * rolling * roll * ducking,
      (0.699 + 0.457 * fastness) * doppler,
      'ambient',
    );
    this.bed('slipstream', nearPoint, 0.457 * line.rush * ducking, (1 + 0.132 * fastness) * doppler, 'body');
    this.bed('inverter', nearPoint, 0.146 * roll * (1 - fastness), 0.96 + 0.162 * fastness, 'ambient');
    if (!isNewRun && gap < 36 && trainSpeed > 1.4 && trainZ > this.z && trainZ - this.z < 7)
      for (const axleOffset of TRAIN_AXLE_OFFSETS) {
        const crossingZ = this.joint - axleOffset;
        if (this.z >= crossingZ || crossingZ > trainZ) continue;
        const jointPosition = trackCentrePoint(this.joint, -0.64);
        const sinceCrossing = (trainZ - crossingZ) / trainSpeed;
        const clackTime = time + Math.max(0, soundPointDistance(camera, jointPosition) / 343 - sinceCrossing);
        const clackSpeed = 0.893 + 0.163 * this.rng();
        const clackLevel = 0.427 * rolling * ducking;
        mixer.play('bogie', clackLevel, {
          channel: 'environment',
          bus: 'impact',
          speed: clackSpeed,
          pos: jointPosition,
          sight: false,
          at: clackTime,
        });
      }
    this.phase = phase;
    this.elapsed = elapsed;
    this.z = trainZ;
  }

  update(game: any, mode: string, _unused?: any): void {
    const line = game?.line;
    const now = this.mixer.context.currentTime;
    this.epoch++;
    if (mode !== 'play' && this.phase) this.join = true;
    if (mode === 'play' && line?.enabled && game.camera) {
      if (line.running) this.train(game, line, now);
      this.hazards(game, line, now);
    } else if (mode === 'title' && game?.camera?.preview) {
      const preview = game.camera.preview;
      const { near: nearPoint, middle: middlePoint, doppler: doppler, roll: roll } = trainListeningGeometry(game.camera, preview);
      const presence = Math.sqrt(clampUnitRailLine(preview.speed / 14)) * (1 - game.camera.fade);
      this.bed('wheels', nearPoint, 0.224 * presence * roll, (0.58 + 0.015 * preview.speed) * doppler);
      this.bed('traction', middlePoint, 0.125 * presence * roll, (0.61 + 0.017 * preview.speed) * doppler, 'ambient');
    }
    for (const [loopName, voice] of this.loops) {
      if (voice.epoch !== this.epoch) {
        this.mixer.stop(voice, mode === 'play' ? 0.217 : 0.044);
        this.loops.delete(loopName);
      }
    }
  }
}

/** Picks the single most audible debris impact of a frame and plays it on flush. */
export class DebrisImpactAudio {
  declare mixer: any;
  declare random: () => number;
  declare next: number;
  declare shatter: number;
  declare best: any;

  constructor(mixer: any) {
    this.mixer = mixer;
    this.reset();
  }

  reset(): void {
    this.random = createSimRandom(5922697);
    this.next = this.shatter = 0;
    this.best = null;
  }

  add(impact: any, time: number): void {
    const camera = this.mixer.game?.camera;
    if (!camera || !impact.pos || !Number.isFinite(impact.energy) || impact.energy <= 0) return;
    const shattered = impact.broken && (impact.kind === 'glass' || impact.kind === 'ceramic');
    if (time < (shattered ? this.shatter : this.next)) return;
    const distance = Math.hypot(camera.x - impact.pos.x, camera.y - impact.pos.y, camera.z - impact.pos.z);
    const energy = clampSim(impact.energy, 0, 1);
    if (!Number.isFinite(distance) || distance > (shattered ? 17 : 5 + energy * 7)) return;
    const rank = (energy + (shattered ? 0.64 : 0)) / (1 + distance * distance * 0.069);
    if (rank < 0.052 || (this.best && rank <= this.best.rank)) return;
    this.best = { e: impact, t: time, rank: rank, energy: energy, broken: shattered, distance: distance };
  }

  flush(audible: any): void {
    const best = this.best;
    this.best = null;
    if (!audible || !best) return;
    const { e: impact, t: time, energy: energy, broken: shattered, distance: distance } = best;
    const mixer = this.mixer;
    if (mixer.voices.size >= (shattered ? 48 : 40)) return;
    this.next = time + (shattered ? 0.093 : 0.068);
    if (shattered) this.shatter = time + 0.067;
    const loudness = Math.sqrt(shattered ? Math.max(0.46, energy) : energy);
    const pitch = 0.92 + this.random() * 0.16;
    const position = clonePoint3(impact.pos);
    const arrivalTime = time + distance / 343;
    const detailed = mixer.voices.size < 32 && distance < 7;
    const playDebris = (soundName: string, level: number, speed: number, delay: number = 0, clip?: AudioBuffer) =>
      mixer.play(soundName, level * loudness, {
        channel: 'environment',
        bus: 'detail',
        pos: position,
        at: arrivalTime + delay,
        speed: speed * pitch,
        clip: clip,
      });
    const playShard = (level: number, speed: number, delay: number) => {
      const chips = mixer.fixtures.chips;
      playDebris('shard', level, speed, delay, chips[Math.floor(this.random() * chips.length)]);
    };
    switch (impact.kind) {
      case 'glass':
        if (shattered) {
          playDebris('glass', 0.147, 1.53);
          if (detailed) playShard(0.067, 1.14, 0.072);
        } else {
          playShard(0.085, 0.86, 0);
        }
        break;
      case 'can':
        playDebris('metal', 0.077, 1.93);
        if (detailed && energy > 0.39) playDebris('brass', 0.033, 0.929, 0.039);
        break;
      case 'ceramic':
        playDebris(shattered ? 'concrete' : 'wood', shattered ? 0.121 : 0.071, 1.57);
        if (detailed) playShard(shattered ? 0.091 : 0.056, shattered ? 0.79 : 0.568, shattered ? 0.041 : 0.003);
        break;
      case 'spall':
        playDebris('spall', 0.112, 1.21);
        break;
      case 'soft':
        playDebris('soft', 0.086, 1.02);
        break;
    }
  }
}
