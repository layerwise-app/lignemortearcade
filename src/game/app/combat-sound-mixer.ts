import { clampSim, createSimRandom, raisePoint3 } from '../core/sim-math-box-colliders';
import { EffectsBusMixer, applyHeadShadowForSource, createHeadShadowStage, glideAudioParam, spatialiseSoundSource, splitRoomImpulses } from './spatial-audio-acoustics';
import { ChannelLevelRouter, cutFixtureShardClips, playArcadeEventSound, playFixtureBreak, renderArcadeToneClips, resolveSoundChannel, scoreEventTone } from './audio-channel-levels-arcade-tones';
import { StationAmbience, isArcadeBlackoutWave, playStationPowerSwitch, renderPowerSweepClips } from './station-ambience-emitters';
import { DebrisImpactAudio, RailLineAudio } from './rail-line-audio-emitter';
import { SOUND_BANK_SAMPLE_RATE, SOUND_BANK_SLICES } from './sound-bank-slice-table';
import { scheduleCasingDropSound } from './casing-drop-audio-wearer-state';
import { describeTrainGlassHit, getHitImpactSurface } from '../core/train-glass-station-fire';
import { playPlayerBodyEvent, updatePlayerBreathAndHeartbeat } from './player-body-foley';
import { zombieFootfallIndex } from '../core/zombie-rig-body-pose';

// The in-game sound mixer: turns simulation events (shots, impacts, hits,
// kills, enemy voices, reloads...) into scheduled, spatialised foley voices.

export const ENEMY_FOOTSTEP_BY_MATERIAL: Record<string, string> = { water: 'stepwet', gravel: 'stepgrit', metal: 'stepdeck' };
export const IMPACT_SOUND_BY_FINISH: Record<string, string> = {
  metal: 'metal',
  steel: 'metal',
  glass: 'glass',
  wood: 'wood',
  water: 'water',
};
/** Soft surface finishes: [sound name, playback speed, level]. */
export const SOFT_FINISH_IMPACT_SOUNDS: Record<string, [string, number, number]> = {
  film: ['tear', 1.31, 0.157],
  hide: ['soft', 0.91, 0.208],
  rubber: ['soft', 1.19, 0.172],
  card: ['tear', 1.12, 0.18],
  plastic: ['tear', 1.56, 0.225],
  sacking: ['soft', 1.27, 0.191],
};
export const SOFT_IMPACT_ENVELOPE_SHAPE = [1, 0.027, 0.136, 0];
export const MAX_FOLEY_VOICES = 64;
export const FOLEY_SCHEDULE_LEAD_SECONDS = 0.07;
export const BUSY_FOLEY_VOICE_COUNT = 45;
export const PRIORITY_FOLEY_SOUND_NAMES = new Set([
  'releaseDoors',
  'doorRail',
  'closeDoors',
  'interlock',
  'railAlarm',
  'strikePlate',
  'shatterPlate',
  'surge',
]);
export const ENEMY_VOICE_PITCH_BY_TYPE: Record<string, number> = { runner: 1.025, shambler: 0.931, brute: 0.836 };
export const WEAPON_ACTION_SOUND_NAMES: Record<string, string> = {
  carbine: 'actionCarbine',
  shotgun: 'actionShotgun',
  marksman: 'actionMarksman',
  smg: 'actionSmg',
};
export const MAGAZINE_RELOAD_SOUNDS: Record<string, { slice: number[]; out: number; in: number; bolt: number }> = {
  carbine: { slice: [0, 3], out: 0.31, in: 0.323, bolt: 0.27 },
  marksman: { slice: [3, 3], out: 0.303, in: 0.301, bolt: 0.272 },
  smg: { slice: [6, 3], out: 0.332, in: 0.285, bolt: 0.252 },
};
export const WEAPON_ROOM_RETURN_SOUND_NAMES: Record<string, string> = {
  carbine: 'return',
  shotgun: 'longReturn',
  marksman: 'marksmanReturn',
  smg: 'smgReturn',
};

/**
 * Picks which recorded variation of a sound to play next. Each key gets its
 * own seeded shuffle bag, so no variation repeats until all have played and
 * the same one never plays twice in a row.
 */
export function pickSoundVariation(mixer: any, key: string, count: number, first: number = 0, initial?: any): number {
  if (count < 2) return first;
  let bag = mixer.choices.get(key);
  if (!bag || bag.n !== count || bag.initial !== initial) {
    let hash = 23930;
    for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
    const indices = Array.from({ length: count }, (_value, index) => index);
    const order = initial ? indices.filter((index) => !initial[first + index][2]) : indices;
    bag = { n: count, left: 0, order: order, initial: initial, last: bag?.last ?? -1, draw: createSimRandom(hash) };
    mixer.choices.set(key, bag);
  }
  count = bag.order.length;
  if (!bag.left) {
    for (let i = count - 1; i > 0; i--) {
      const j = Math.floor(bag.draw() * (i + 1));
      const swapped = bag.order[i];
      bag.order[i] = bag.order[j];
      bag.order[j] = swapped;
    }
    if (bag.last === bag.order[count - 1]) {
      bag.order[count - 1] = bag.order[0];
      bag.order[0] = bag.last;
    }
    bag.left = count;
  }
  bag.last = bag.order[--bag.left];
  return first + bag.last;
}

/** Voice pitch and the range of recordings one enemy uses for a kind of vocalisation. */
export function enemyVoiceProfile(kind: string, enemy: any): { scale: number; slice: number[] | null } {
  const hash = Math.imul((enemy.seed ?? enemy.id) | 0, 2654435761) >>> 0;
  const isRunner = enemy.type === 'runner';
  const isBrute = enemy.type === 'brute';
  const altVoice = !isBrute && (isRunner ? (hash & 3) !== 1 : (hash & 7) === 2);
  const scale =
    (enemy.role === 'boss' ? 0.776 : enemy.role === 'crawler' ? 1.091 : ENEMY_VOICE_PITCH_BY_TYPE[enemy.type] || 1) *
    (0.948 + ((hash >>> 8) & 255) * 4e-4);
  const deepBreath = isBrute || (!isRunner && (hash & 3) === 0);
  return {
    scale: scale,
    slice:
      kind === 'rush'
        ? isRunner || altVoice
          ? [6, 9]
          : [0, 6]
        : kind === 'pain'
          ? altVoice
            ? [7, 6]
            : [0, 7]
          : kind === 'lastBreath'
            ? altVoice
              ? [5, 4]
              : deepBreath
                ? [9, 4]
                : [0, 5]
            : kind === 'death'
              ? isBrute
                ? [8, 2]
                : altVoice
                  ? [6, 2]
                  : [0, 6]
              : kind === 'stalk'
                ? isBrute
                  ? [7, 2]
                  : isRunner
                    ? [4, 3]
                    : [0, 4]
                : null,
  };
}

/** Where, how late and how loud the room's echo of a gunshot comes back to the listener. */
export function locateGunshotRoomReturn(
  camera: any,
  room: any,
): { pos: { x: number; y: number; z: number }; delay: number; level: number; speed: number } {
  const forwardX = -Math.sin(camera.yaw || 0);
  const forwardZ = -Math.cos(camera.yaw || 0);
  const taps = room?.taps;
  if (!taps) {
    return {
      pos: { x: camera.x + 17 * forwardX, y: 1.94, z: camera.z + 17 * forwardZ },
      delay: 0.084,
      level: 1,
      speed: 1,
    };
  }
  let weightSum = 0;
  let distanceSum = 0;
  let pathSum = 0;
  let offsetX = 0;
  let offsetZ = 0;
  let trainSum = 0;
  for (let i = 0; i < 4; i++) {
    const tap = taps[i];
    const dirX = i === 0 ? -1 : i === 1 ? 1 : 0;
    const dirZ = i === 2 ? -1 : i === 3 ? 1 : 0;
    const facing = Math.max(0, dirX * forwardX + dirZ * forwardZ);
    const weight = 0.034 + facing * facing;
    const reach = 0.075 + tap.path;
    weightSum += weight;
    distanceSum += weight * clampSim(tap.distance, 1, 24);
    pathSum += weight * tap.path;
    offsetX += dirX * facing * reach;
    offsetZ += dirZ * facing * reach;
    if (tap.movingTrain) trainSum += weight;
  }
  const enclosure = room.enclosure || 0;
  const meanDistance = distanceSum / weightSum;
  const stretch = Math.max(1.25, meanDistance - 0.34) / Math.hypot(offsetX, offsetZ);
  return {
    pos: { x: camera.x + offsetX * stretch, y: camera.y + 0.28, z: camera.z + offsetZ * stretch },
    delay: clampSim(0.018 + (1.6 * meanDistance) / 343, 0.029, 0.115),
    level: (0.68 + (2.92 * pathSum) / weightSum + (0.144 * trainSum) / weightSum) * (1 - 0.39 * enclosure),
    speed: 0.952 + 0.19 * enclosure + (0.126 * trainSum) / weightSum,
  };
}

/** A point offset from an actor's feet in its own (yawed and tilted) frame. */
export function offsetFromTiltedActor(
  actor: any,
  up: number,
  forward: number = 0,
  right: number = 0,
): { x: number; y: number; z: number } {
  const tilt = actor.tilt || 0;
  const yaw = actor.yaw || 0;
  const sinTilt = Math.sin(tilt);
  const cosTilt = Math.cos(tilt);
  const along = up * sinTilt + forward * cosTilt;
  return {
    x: actor.x + Math.cos(yaw) * right + Math.sin(yaw) * along,
    y: actor.y + cosTilt * up - sinTilt * forward,
    z: actor.z - Math.sin(yaw) * right + Math.cos(yaw) * along,
  };
}

/** Where an enemy's voice comes from: its head, lowered while crawling or collapsing. */
export function enemyVoicePosition(enemy: any): { x: number; y: number; z: number } {
  const crawl = enemy.crawl || 0;
  const headHeight = (enemy.type === 'brute' ? 1.52 : 1.31) * (1 - 0.69 * crawl);
  return offsetFromTiltedActor(enemy, Math.max(0.19, headHeight - Math.max(0, enemy.death || 0) * 2.2), 0.471 * crawl);
}

/** Fades a voice out quickly and stops its source. */
export function fadeOutFoleyVoice(voice: any, time: number, fade: number = 0.026): void {
  if (voice.fading) return;
  voice.fading = true;
  const gainParam = voice.gain.gain;
  gainParam.cancelScheduledValues(time);
  gainParam.setTargetAtTime(0, time, fade * 0.25);
  voice.source.stop(Math.min(voice.ends, time + fade));
}

/** Updates a positioned voice's pan, level and occlusion filter; returns its distance from the listener. */
export function spatializeFoleyVoice(game: any, voice: any, time: number, immediate: boolean = false, binaural: boolean = false): number {
  const probeNow = immediate || time >= voice.probe;
  const heard = spatialiseSoundSource(game, voice.pos, voice.sight, probeNow ? undefined : voice.cover);
  if (probeNow) {
    voice.probe = time + 0.082;
    voice.cover = heard.cover;
  }
  const setParam = (param: AudioParam, value: number): void => {
    if (immediate) param.value = value;
    else glideAudioParam(param, value, time, 0.027);
  };
  const loudness = heard.hidden ? heard.volume : heard.volume ** voice.falloff;
  if (immediate && binaural && heard.distance < 10) voice.head = createHeadShadowStage(voice.pan);
  let headGain = 1;
  if (voice.head) headGain = applyHeadShadowForSource(voice.head, voice.pan, heard, setParam, voice.filter);
  else setParam(voice.pan.pan, heard.pan);
  setParam(voice.gain.gain, voice.level * loudness * headGain);
  setParam(voice.filter.frequency, Math.min(voice.cutoff, heard.cutoff));
  return heard.distance;
}

/** Adds the synthesised and derived sound sets to a decoded sound library. */
export function buildDerivedSoundLibrary(context: any, { foley, variations, vault, rooms }: any): any {
  return {
    foley: foley,
    variations: variations,
    vault: vault,
    tones: renderArcadeToneClips(context, foley),
    power: renderPowerSweepClips(context, foley),
    rooms: splitRoomImpulses(context, rooms),
    fixtures: cutFixtureShardClips(context, foley),
  };
}

export class CombatSoundMixer {
  declare context: AudioContext;
  declare fx: any;
  declare headphones: boolean;
  declare foley: AudioBuffer;
  declare variations: AudioBuffer;
  declare tones: any;
  declare power: any;
  declare fixtures: any;
  declare voices: Set<any>;
  declare channels: any;
  declare ambient: any;
  declare line: any;
  declare clatter: any;
  declare random: () => number;
  declare fixtureRandom: () => number;
  declare choices: Map<string, any>;
  declare pending: { name: string; level: number; options: any }[];
  declare wearer: any;
  declare nextBreather: number;
  declare lastBreather: any;
  declare tracks: Map<any, any>;
  declare lastEvents: any;
  declare mode: string;
  declare pressure: number;
  declare volley: number;
  declare lastShot: number;
  declare rapidUntil: number;
  declare attackUntil: number;
  declare foot: number;
  declare lastTime: number;
  declare lastScore: number;
  declare scoreIndex: number;
  declare nextReturn: number;
  declare nextRing: number;
  declare nextCasing: number;
  declare nextExit: number;
  declare nextArcade: number;
  declare nextTear: number;
  declare followUps: number;
  declare lastStrike: number;
  declare nextSplit: number;
  declare density: number;
  declare nextVoice: number;
  declare nextImpact: number;
  declare nextFlesh: number;
  declare nextCritical: number;
  declare nextPulse: number;
  declare pain: WeakMap<any, number>;
  declare clock: number | null;
  declare burst: any;
  declare game: any;

  constructor(context: AudioContext, library: any, masterLevel: number = 1, destination: AudioNode = context.destination) {
    if (!library.tones) library = buildDerivedSoundLibrary(context, library);
    this.context = context;
    this.fx = new EffectsBusMixer(context, destination, masterLevel, library.rooms);
    this.headphones = false;
    this.foley = library.foley;
    this.variations = library.variations;
    this.tones = library.tones;
    this.power = library.power;
    this.fixtures = library.fixtures;
    this.voices = new Set();
    this.channels = new ChannelLevelRouter(context, this.fx);
    this.ambient = new StationAmbience(this, library.vault);
    this.line = new RailLineAudio(this);
    this.clatter = new DebrisImpactAudio(this);
    this.reset();
  }

  reset(mode: string = ''): void {
    const now = this.context.currentTime;
    for (const voice of this.voices) fadeOutFoleyVoice(voice, now);
    this.random = createSimRandom(28952);
    this.fixtureRandom = createSimRandom(10786);
    this.choices = new Map();
    this.pending = [];
    this.wearer = null;
    this.nextBreather = now + 0.7;
    this.lastBreather = null;
    this.tracks = new Map();
    this.lastEvents = null;
    this.mode = mode;
    this.pressure = this.volley = 0;
    this.lastShot = this.rapidUntil = this.attackUntil = -Infinity;
    this.foot = 1;
    this.lastTime = now;
    this.lastScore = -1;
    this.scoreIndex = 0;
    this.nextReturn = this.nextRing = this.nextCasing = 0;
    this.nextExit = this.nextArcade = this.nextTear = 0;
    this.followUps = 0;
    this.lastStrike = this.nextSplit = -Infinity;
    this.density = 0;
    this.nextVoice = this.nextImpact = this.nextFlesh = this.nextCritical = this.nextPulse = 0;
    this.pain = new WeakMap();
    this.clock = null;
    this.burst = null;
    this.ambient.reset();
    this.line.reset();
    this.clatter.reset();
  }

  levels(settings: any, time: any): void {
    this.channels.set(settings, time);
    if (typeof settings.headphones == 'boolean') this.headphones = settings.headphones;
  }

  route(channel: any, bus: any): any {
    return this.channels.route(channel, bus);
  }

  volume(level: number): void {
    glideAudioParam(this.fx.master.gain, clampSim(level, 0, 1), this.context.currentTime, 0.018);
  }

  /** Disconnects a finished voice's nodes and forgets it. */
  release(voice: any): void {
    voice.source.onended = null;
    voice.source.disconnect();
    voice.envelope?.disconnect();
    voice.lift?.disconnect();
    voice.gain.disconnect();
    voice.filter?.disconnect();
    voice.pan.disconnect();
    voice.head?.output.disconnect();
    this.voices.delete(voice);
  }

  /** Hard stop of everything, used when audio output is suspended. */
  interrupt(): void {
    const now = this.context.currentTime;
    for (const voice of this.voices) {
      voice.source.stop(now);
      this.release(voice);
    }
    this.clock = this.burst = null;
    this.pending.length = 0;
    this.lastShot = this.rapidUntil = this.attackUntil = -Infinity;
    this.nextReturn = this.nextRing = this.nextCasing = 0;
    this.pressure = 0;
    this.nextExit = this.nextArcade = this.nextTear = 0;
    this.followUps = 0;
    this.nextVoice = this.nextImpact = this.nextFlesh = this.nextCritical = this.nextPulse = 0;
    this.pain = new WeakMap();
    this.wearer = null;
    this.nextBreather = now + 0.44;
    this.lastStrike = this.nextSplit = -Infinity;
    this.density = 0;
    this.tracks.clear();
    this.ambient.reset();
    this.line.reset();
    this.clatter.reset();
    this.fx.nextProbe = 0;
    glideAudioParam(this.ambient.pressure, 0, now, 0.014);
    this.volume(0);
    this.fx.master.gain.setValueAtTime(0, now);
  }

  fixture(fixture: any, time: any): void {
    playFixtureBreak(this, fixture, time);
  }

  stop(voice: any, fade?: number): void {
    if (voice && this.voices.has(voice)) fadeOutFoleyVoice(voice, this.context.currentTime, fade);
  }

  /** How far ahead of its start time a sound may be handed to the audio graph. */
  lead(): number {
    return this.voices.size >= BUSY_FOLEY_VOICE_COUNT ? 0.042 : FOLEY_SCHEDULE_LEAD_SECONDS;
  }

  /** Plays now if the start time is near, otherwise queues the sound until it is. */
  defer(name: string, level: number, options: any): any {
    if (options.at <= this.context.currentTime + this.lead()) return this.play(name, level, options);
    if (this.pending.length < 48) this.pending.push({ name: name, level: level, options: options });
  }

  flushPending(now: number): void {
    let kept = 0;
    for (const entry of this.pending) {
      const { name, level, options } = entry;
      if (options.at > now + this.lead()) this.pending[kept++] = entry;
      else if (options.at >= now - 0.035) this.play(name, level, options);
    }
    this.pending.length = kept;
  }

  /** Starts one foley voice and returns its record, or undefined when nothing was played. */
  play(name: string, level: number, options: any = {}): any {
    const variants = SOUND_BANK_SLICES[name];
    const clip = options.clip;
    if ((!clip && (!variants || !this.foley)) || !level) return;
    const context = this.context;
    const now = context.currentTime;
    const startAt = Math.max(now, options.at ?? now);
    const isShot = options.bus === 'shot' || name.startsWith('action');
    const isImportant = options.reload || options.priority || options.bus === 'contact' || PRIORITY_FOLEY_SOUND_NAMES.has(name);
    if (this.voices.size >= MAX_FOLEY_VOICES - (isShot ? 0 : isImportant ? 4 : 8)) return;
    const sampleRate = clip?.sampleRate || SOUND_BANK_SAMPLE_RATE;
    let offset = 0;
    let length = clip?.length;
    let buffer = this.foley;
    if (!clip) {
      const slice = options.slice;
      const first = slice?.[0] ?? 0;
      const count = slice?.[1] ?? variants.length;
      const choiceKey = slice ? name + '@' + first + '+' + count : name;
      const variant = variants[pickSoundVariation(this, choiceKey, count, first, this.variations ? null : variants)];
      if (variant[2]) buffer = this.variations;
      offset = variant[0];
      length = variant[1];
    }
    const speed = options.speed ?? 0.974 + this.random() * 0.052;
    const elapsed = options.elapsed || 0;
    if (elapsed > 0 && !options.loop) {
      const skipped = Math.round(elapsed * speed * sampleRate);
      if (skipped >= length - 0.03 * sampleRate * speed) return;
      offset += skipped;
      length -= skipped;
    }
    const source = context.createBufferSource();
    const gain = context.createGain();
    const pan = context.createStereoPanner();
    const pos = options.pos;
    const voice: any = {
      source: source,
      gain: gain,
      pan: pan,
      level: level,
      pos: pos,
      name: name,
      actor: options.actor,
      finish: options.bus === 'contact' || options.bus === 'shot' || name.startsWith('action'),
      sight: options.sight !== false,
      falloff: options.falloff ?? 1,
      cutoff: options.cutoff ?? Infinity,
    };
    if (options.reload) voice.reload = { action: options.reload, at: startAt };
    if (options.swipe) voice.swipe = options.swipe;
    source.buffer = clip || buffer;
    source.playbackRate.value = speed;
    if (options.attack) voice.attackAt = startAt;
    if (elapsed > 0 || options.shape) {
      const envelope: GainNode = (voice.envelope = context.createGain());
      source.connect(envelope).connect(gain);
      const [startGain = 1, holdUntil = 0, fadeUntil = 0, endGain = 1] = options.shape || [];
      const shapeAt = (t: number): number =>
        t <= holdUntil
          ? startGain
          : t >= fadeUntil
            ? endGain
            : startGain + ((endGain - startGain) * (t - holdUntil)) / (fadeUntil - holdUntil);
      const fadeIn = elapsed > 0 ? 0.018 : 0;
      envelope.gain.setValueAtTime(fadeIn ? 0 : startGain, startAt);
      if (fadeIn) envelope.gain.linearRampToValueAtTime(shapeAt(elapsed + fadeIn), startAt + fadeIn);
      if (holdUntil > elapsed + fadeIn) envelope.gain.setValueAtTime(startGain, startAt + holdUntil - elapsed);
      if (fadeUntil > elapsed + fadeIn) envelope.gain.linearRampToValueAtTime(endGain, startAt + fadeUntil - elapsed);
    } else {
      source.connect(gain);
    }
    if (pos && this.game?.camera) {
      const filter: BiquadFilterNode = (voice.filter = context.createBiquadFilter());
      filter.type = 'lowpass';
      filter.Q.value = 0.61;
      gain.connect(filter).connect(pan);
      if (options.moving) {
        voice.moving = true;
        gain.gain.value = 0;
      } else {
        const binaural = this.headphones && options.actor != null && options.bus === 'enemy';
        spatializeFoleyVoice(this.game, voice, startAt, true, binaural);
      }
    } else {
      pan.pan.value = options.pan || 0;
      gain.gain.value = level;
      gain.connect(pan);
    }
    voice.channel = resolveSoundChannel(name, options);
    const output = voice.head?.output || pan;
    output.connect(this.route(voice.channel, options.bus || 'gear'));
    if (options.attack) {
      voice.lift = context.createGain();
      voice.lift.gain.value = 0;
      output.connect(voice.lift).connect(this.route(voice.channel, 'threat'));
    }
    this.voices.add(voice);
    source.onended = () => this.release(voice);
    if (options.loop) {
      source.loop = true;
      source.loopStart = offset / sampleRate;
      source.loopEnd = (offset + length) / sampleRate;
      voice.ends = Infinity;
    } else {
      voice.ends = startAt + length / (sampleRate * source.playbackRate.value);
    }
    if (!options.loop && options.shape?.[3] === 0) {
      voice.ends = Math.min(voice.ends, startAt + Math.max(0.002, options.shape[2] - elapsed));
    }
    source.start(startAt, offset / sampleRate);
    if (!options.loop) source.stop(voice.ends);
    return voice;
  }

  /** Reacts to a change of game mode (play, pause, upgrade, title, dead, won). */
  transition(mode: string, time: number): void {
    const previousMode = this.mode;
    this.pending.length = 0;
    this.mode = mode;
    this.clock = null;
    this.lastShot = this.rapidUntil = this.attackUntil = -Infinity;
    const isUpgrade = mode === 'upgrade';
    if (isUpgrade) this.ambient.nextUpdate = 0;
    if (isUpgrade || mode === 'pause' || mode === 'title' || mode === 'dead' || mode === 'won') {
      for (const voice of this.voices) {
        if (!(isUpgrade && voice.finish)) fadeOutFoleyVoice(voice, time, isUpgrade || mode === 'pause' ? 0.051 : 0.121);
      }
    }
    if (mode === 'play') {
      const resuming = previousMode === 'pause' || previousMode === 'upgrade';
      this.play(resuming ? 'switch' : 'grab', 0.164, { pan: 0.18, channel: resuming ? 'arcade' : 'weapons' });
      if (!resuming) this.play('relay', 0.086, { bus: 'detail', pan: -0.38, at: time + 0.11 });
    } else if (mode === 'dead') {
      this.play('collapse', 0.57, { channel: 'player', bus: 'body', speed: 0.84 });
      this.play('sling', 0.224, { channel: 'player', bus: 'body', speed: 0.79, at: time + 0.32 });
    } else if (mode === 'won') {
      this.play('relay', 0.37, { pan: 0.12 });
      this.play('steam', 0.22, { pan: -0.47, at: time + 0.24 });
      this.play('groan', 0.147, { bus: 'detail', pan: 0.49, at: time + 0.51 });
    } else if (mode === 'title') {
      this.play('switch', 0.122, { channel: 'arcade', bus: 'body' });
    } else if (mode === 'pause') {
      this.play('switch', 0.09, { channel: 'arcade', bus: 'body', speed: 0.81 });
    }
  }

  /** Makes an enemy vocalise, replacing whatever it was already saying. */
  speak(enemy: any, kind: string, level: number, time: number, speed?: number): void {
    for (const voice of this.voices) {
      if (voice.actor === enemy.id) fadeOutFoleyVoice(voice, time);
    }
    const profile = enemyVoiceProfile(kind, enemy);
    const options = {
      at: time,
      bus: 'enemy',
      actor: enemy.id,
      pos: enemyVoicePosition(enemy),
      slice: profile.slice,
      priority: kind === 'rush',
      attack: kind === 'rush',
      falloff: kind === 'pain' || kind === 'lastBreath' || kind === 'death' ? 0.71 : 1,
      speed: (speed || profile.scale) * (0.975 + this.random() * 0.05),
    };
    if (kind === 'death' || kind === 'lastBreath') this.impact(kind, level, options);
    else this.play(kind, level, options);
  }

  /** Plays a sound, queueing it instead when the mixer is busy. */
  impact(name: string, level: number, options: any): void {
    if (this.voices.size >= BUSY_FOLEY_VOICE_COUNT) this.defer(name, level, options);
    else this.play(name, level, options);
  }

  /** Flesh, bone and pain sounds for a hit on an enemy. */
  strike(hit: any, enemy: any, time: number): void {
    const camera = this.game.camera;
    const random = this.random;
    const distance = Math.hypot(camera.x - hit.pos.x, camera.y - hit.pos.y, camera.z - hit.pos.z);
    if (hit.weapon === 'train' || (hit.armor === 'blocked' && !hit.kill)) return;
    if ((hit.weapon === 'fire' || hit.weapon === 'arc') && !hit.kill) {
      if (enemy && time >= (this.pain.get(enemy) || 0)) {
        this.speak(enemy, 'pain', 0.286, time + distance / 343);
        this.pain.set(enemy, time + 0.82 + random() * 0.31);
      }
      return;
    }
    const isMelee = hit.weapon === 'melee';
    const isFlare = hit.weapon === 'flare';
    const isHeavy =
      isFlare || hit.weapon === 'shotgun' || hit.weapon === 'marksman' || hit.weapon === 'explosion';
    const hitAt =
      time + (isMelee ? 0 : (isFlare ? 0.091 : isHeavy ? 0.038 : 0.021) + Math.min(0.103, distance / 343));
    const base = { bus: 'contact', channel: 'weapons', pos: hit.pos, falloff: 0.38, sight: false };
    const sinceStrike = time - this.lastStrike;
    let density = this.density;
    if (!isFlare && time >= this.nextFlesh) {
      density = this.density * Math.exp(-sinceStrike / 0.91);
      this.density = Math.min(1.7, density + 0.745);
      this.lastStrike = time;
    }
    const isolated = clampSim((sinceStrike - 0.215) / 0.19, 0, 1) * clampSim((distance - 5.3) / 3.2, 0, 1);
    const crowding = clampSim((density - 0.18) / 0.67, 0, 1) * (1 - 0.89 * isolated);
    if (isFlare) {
      if (hit.kill && time >= this.nextPulse) {
        this.nextPulse = time + 0.103;
        this.impact('flesh', 0.816, { ...base, at: hitAt, speed: 0.79 + 0.087 * random() });
        this.impact('split', 0.742, { ...base, at: hitAt + 0.038, speed: 0.722 + 0.133 * random() });
        this.impact('pulse', 0.417, { ...base, at: hitAt + 0.084, speed: 0.682 + 0.118 * random() });
      }
    } else if (time >= this.nextFlesh) {
      this.nextFlesh = time + 0.044;
      this.followUps = 0;
      const isLimb = hit.zone === 'arm' || hit.zone === 'leg';
      const level = isMelee ? 0.78 : hit.head ? 1.037 : isHeavy ? 0.942 : isLimb ? 0.774 : 1.021;
      const speed = (isMelee ? 0.73 : isHeavy ? 0.89 : isLimb ? 1.14 : 1) * (0.91 + random() * 0.18);
      this.impact(hit.head ? 'skull' : isLimb ? 'limb' : 'flesh', level, { ...base, at: hitAt, speed: speed });
      if (hit.head || isHeavy || isMelee || hit.kill) {
        const split = (hit.kill || hit.head || isMelee) && (time >= this.nextSplit || isolated > 0.64);
        if (split) this.nextSplit = time + 0.35 + 0.416 * crowding;
        const wetLevel = isHeavy ? 0.68 : hit.head ? 0.588 : 0.462;
        this.impact(split ? 'split' : 'flesh', wetLevel * (split ? 1 - 0.281 * crowding : 0.49), {
          ...base,
          at: hitAt + (isMelee ? 0.027 : 0.026 + random() * 0.028),
          speed: 0.712 + random() * 0.206,
          cutoff: 16e3 - 10800 * Math.sqrt(crowding),
          shape: crowding > 0.46 ? [1, 0.041, 0.191, 0] : null,
        });
      }
    } else if (hit.penetration > 0 && hit.weapon !== 'shotgun' && this.followUps < 2) {
      this.followUps++;
      this.impact(hit.head ? 'skull' : 'flesh', 0.392 / this.followUps, {
        ...base,
        at: hitAt + 0.031 * this.followUps,
        speed: 0.826 + 0.13 * random(),
      });
    }
    if (!isFlare && hit.sever && time >= this.nextTear) {
      this.nextTear = time + 0.112;
      const isLeg = hit.sever.startsWith('leg');
      this.impact('tear', (isLeg ? 0.39 : 0.34) * (1 - 0.333 * crowding), {
        ...base,
        at: hitAt + 0.073,
        speed: 0.68 + 0.114 * random(),
        cutoff: 13e3 - 7800 * crowding,
      });
      if (enemy && !enemy.airborne) {
        const fallTime = Math.sqrt(Math.max(0, hit.pos.y - enemy.y) / 4.905);
        const floorPos = { x: hit.pos.x, y: enemy.y + 0.064, z: hit.pos.z };
        this.impact('soft', isLeg ? 0.225 : 0.178, {
          pos: floorPos,
          bus: 'impact',
          at: hitAt + fallTime,
          speed: isLeg ? 0.63 : 0.83,
        });
      }
    }
    if (!isFlare && hit.head && time >= this.nextCritical) {
      this.nextCritical = time + 0.069;
      this.impact('critical', 0.235 - 0.061 * crowding, {
        ...base,
        at: hitAt + 0.033 + random() * 0.037,
        speed: 0.91 + random() * 0.29,
        slice: crowding > 0.51 ? [6, 4] : [0, 6],
        cutoff: 17e3 - 9500 * crowding,
      });
    }
    if (!isFlare && hit.kill && time >= this.nextPulse) {
      this.nextPulse = time + 0.103;
      this.impact('pulse', hit.head ? 0.617 : 0.598, {
        ...base,
        at: hitAt + (isHeavy ? 0.098 : 0.076),
        speed: 0.794 + random() * 0.134,
      });
    }
    if (enemy && !hit.kill && time >= (this.pain.get(enemy) || 0)) {
      this.speak(enemy, 'pain', enemy.type === 'brute' ? 0.53 : 0.44, hitAt + 0.03);
      this.pain.set(enemy, time + 0.235 + random() * 0.082);
    }
  }

  /** Turns one simulation event into sound. */
  emit(event: any, time: number): void {
    const random = this.random;
    const game = this.game;
    const isShotgun = event.weapon === 'shotgun';
    const isMarksman = event.weapon === 'marksman';
    const isSmg = event.weapon === 'smg';
    const enemy = event.id ? game.enemies.find((candidate: any) => candidate.id === event.id) : null;
    if (this.burst && time !== this.burst.time) this.burst = null;
    switch (event.type) {
      case 'clatter':
        this.clatter.add(event, time);
        break;
      case 'threshold':
      case 'armor':
      case 'pounce':
      case 'charge':
      case 'breach':
      case 'crush':
      case 'rupture':
      case 'failure':
      case 'shock':
      case 'wallSlam':
        this.line.emit(event, time, enemy);
        break;
      case 'charged':
      case 'overdrive':
      case 'bank':
      case 'roulette':
      case 'jackpot':
      case 'upgrade':
      case 'draft':
      case 'hotspot':
      case 'inside':
      case 'missed':
        playArcadeEventSound(this, event, time);
        break;
      case 'score':
      case 'chainEnd': {
        const cue = scoreEventTone(event, this.burst);
        if (!cue) break;
        let delay = cue.delay;
        if (event.type === 'score' && event.location !== 'flare' && event.location !== 'wave') {
          this.scoreIndex = time === this.lastScore ? this.scoreIndex + 1 : 0;
          this.lastScore = time;
          if (this.scoreIndex >= 5) break;
          delay += this.scoreIndex * 0.057;
        }
        const choiceKey = 'score/' + cue.type;
        const variation = cue.type === 'tick' || cue.type === 'precise' ? pickSoundVariation(this, choiceKey, 3) : 0;
        this.play(choiceKey, cue.level, {
          clip: this.tones[cue.type + (variation || '')],
          speed: cue.speed,
          bus: 'contact',
          at: time + delay,
        });
        break;
      }
      case 'shot': {
        const sinceShot = time - this.lastShot;
        if (sinceShot < 0.16) this.rapidUntil = time + 0.135;
        this.volley = sinceShot < 0.28 ? 1 + this.volley * Math.exp(-sinceShot / 1.26) : 1;
        const sustained = clampSim((this.volley - 2.55) / 3.72, 0, 1);
        this.lastShot = time;
        const pressure = clampSim(this.pressure, 0, 1);
        const level =
          (isShotgun ? 1.2 : isMarksman ? 0.991 : isSmg ? 0.806 - pressure * 0.082 : 0.987 - pressure * 0.132) *
          (0.938 + 0.124 * random());
        this.play(event.weapon, level * (event.weapon === 'carbine' ? 1.391 - pressure * 0.179 : 1), {
          at: time,
          bus: 'shot',
          pan: 0.045,
          speed: 0.966 + 0.067 * random(),
          shape:
            event.weapon === 'carbine'
              ? [1, 0.039 - 0.006 * sustained, 0.058 - 0.005 * sustained, 0.536 - 0.21 * sustained]
              : null,
        });
        this.play(WEAPON_ACTION_SOUND_NAMES[event.weapon], isShotgun ? 0.119 : isMarksman ? 0.29 : isSmg ? 0.15 : 0.205, {
          at: time + (isShotgun ? 0.021 : isMarksman ? 0.035 : isSmg ? 0.016 : 0.024),
          bus: 'gear',
          pan: 0.225 + 0.072 * random(),
          channel: 'weapons',
          speed: 0.938 + 0.139 * random(),
        });
        if (time >= this.nextReturn && game.camera) {
          const echo = locateGunshotRoomReturn(game.camera, this.fx.room);
          this.play(
            WEAPON_ROOM_RETURN_SOUND_NAMES[event.weapon],
            (isShotgun ? 0.223 : isMarksman ? 0.169 : isSmg ? 0.081 : 0.107) * echo.level,
            {
              channel: 'weapons',
              pos: echo.pos,
              at: time + echo.delay,
              bus: 'detail',
              sight: false,
              falloff: 0.35,
              speed: echo.speed * (0.91 + random() * 0.16),
            },
          );
          this.nextReturn = time + (isSmg ? 0.693 : 0.513);
        }
        const lowAmmo = isMarksman ? 2 : isSmg ? 6 : 5;
        if (!isShotgun && event.ammo <= lowAmmo) {
          const empty = event.ammo === 0;
          const emptiness = 1 - event.ammo / lowAmmo;
          this.play('dry', empty ? 0.209 : 0.078 + 0.056 * emptiness, {
            at: time + (isMarksman ? 0.054 : isSmg ? 0.023 : 0.036),
            pan: 0.215,
            speed: empty ? 0.81 : 1.02 + 0.192 * emptiness,
          });
        }
        this.pressure = isShotgun || isMarksman ? 1 : Math.min(1, this.pressure + (isSmg ? 0.381 : 0.54));
        break;
      }
      case 'eject':
        scheduleCasingDropSound(this, event, time);
        break;
      case 'impact': {
        if (time < (event.exit ? this.nextExit : this.nextImpact)) break;
        const finish = game.raycast?.finish?.(event) ?? getHitImpactSurface(event);
        const softFinish = SOFT_FINISH_IMPACT_SOUNDS[finish];
        if (event.exit) {
          this.nextExit = time + 0.05;
          const isMetal = finish === 'metal';
          const isSoft = finish === 'soft' || !!softFinish;
          this.impact(
            isSoft ? 'tear' : isMetal ? 'spall' : 'splinters',
            isSoft ? 0.151 : isMarksman ? 0.322 : 0.253,
            {
              at: time + Math.min(0.35, event.distance * 0.0041) + (isMetal ? 0.021 : 0.029),
              pos: event.pos,
              bus: 'impact',
              speed: (softFinish ? 1.26 : 0.863) + 0.27 * random(),
              sight: false,
            },
          );
          break;
        }
        this.nextImpact = time + 0.048;
        const impactAt = time + Math.min(0.35, event.distance * 0.0041);
        if (softFinish) {
          this.impact(softFinish[0], softFinish[2] * (isShotgun ? 1.32 : 1), {
            at: impactAt,
            pos: event.pos,
            bus: 'impact',
            speed: softFinish[1] * (0.92 + 0.16 * random()),
            shape: SOFT_IMPACT_ENVELOPE_SHAPE,
            sight: false,
          });
          break;
        }
        if (describeTrainGlassHit(event, game.line).spent) {
          const chips = this.fixtures.chips;
          this.impact('shard', 0.091, {
            at: impactAt,
            pos: event.pos,
            bus: 'impact',
            speed: 0.79 + 0.39 * random(),
            sight: false,
            channel: 'weapons',
            clip: chips[Math.floor(random() * chips.length)],
          });
          break;
        }
        const isSoft = finish === 'soft';
        const impactName = isSoft ? 'soft' : IMPACT_SOUND_BY_FINISH[finish] || 'concrete';
        if (impactName === 'metal' && time >= this.nextRing) {
          this.nextRing = time + 0.57;
          this.impact(
            event.movingTrain || isShotgun || isMarksman ? 'dent' : 'glance',
            event.movingTrain ? 0.42 : 0.29,
            {
              at: time + 0.018 + Math.min(0.25, event.distance / 343),
              pos: event.pos,
              bus: 'impact',
              sight: false,
              speed: 0.88 + 0.21 * random(),
            },
          );
        }
        this.impact(impactName, (isShotgun ? 0.3 : 0.208) * (isSoft ? 0.75 : 1), {
          at: impactAt,
          pos: event.pos,
          bus: 'impact',
          speed: isSoft ? 0.72 + random() * 0.16 : 0.85 + random() * 0.37,
          sight: false,
        });
        break;
      }
      case 'hit':
        this.strike(event, enemy, time);
        break;
      case 'kill': {
        if (event.weapon === 'train') {
          for (const voice of this.voices) {
            if (voice.actor === event.id) fadeOutFoleyVoice(voice, time);
          }
          break;
        }
        const collapseIndex = event.weapon === 'flare' && this.burst ? this.burst.collapses++ : 0;
        if (collapseIndex >= 2) {
          for (const voice of this.voices) {
            if (voice.actor === event.id) fadeOutFoleyVoice(voice, time);
          }
          break;
        }
        if (enemy?.sever === 'head') {
          for (const voice of this.voices) {
            if (voice.actor === event.id) fadeOutFoleyVoice(voice, time);
          }
        } else if (enemy) {
          const breathOut = enemy.hitHead || enemy.lastImpact?.weapon === 'shotgun' || random() < 0.38;
          this.speak(
            enemy,
            breathOut ? 'lastBreath' : 'death',
            enemy.hitHead ? 0.264 : 0.392,
            time + 0.118 + collapseIndex * 0.079,
          );
        }
        const bulk = enemy?.type === 'brute' ? 1.3 : enemy?.type === 'runner' ? 0.92 : 1;
        const standing = 1 - 0.68 * (enemy?.crawl || 0);
        const fallDelay = 0.397 * Math.sqrt(standing) + collapseIndex * 0.115 + random() * 0.07;
        const fallPos = raisePoint3(event.pos, 0.085);
        if (enemy) {
          fallPos.x += clampSim((enemy.vx || 0) * fallDelay, -0.52, 0.52);
          fallPos.z += clampSim((enemy.vz || 0) * fallDelay, -0.52, 0.52);
          fallPos.y = enemy.y + 0.114;
        }
        this.defer('collapse', 0.41 * bulk * standing, {
          pos: fallPos,
          at: time + fallDelay,
          channel: 'enemies',
          bus: 'impact',
          speed: (0.935 + random() * 0.136) / Math.sqrt(bulk),
          falloff: 0.59,
        });
        break;
      }
      case 'hurt':
      case 'step':
      case 'jump':
      case 'mantle':
      case 'land':
        playPlayerBodyEvent(this, event, time);
        break;
      case 'pump':
        this.play('rack', 0.2, { at: time, pan: 0.15 });
        break;
      case 'dry':
        this.play('dry', 0.206, { at: time, pan: 0.13 });
        break;
      case 'light':
        this.play('switch', 0.153, { channel: 'player', at: time, pan: 0.21, speed: event.on ? 1.108 : 0.85 });
        break;
      case 'swap':
        this.play('grab', 0.211, { at: time, pan: 0.19, speed: 1.13 });
        break;
      case 'reload': {
        this.play('cloth', 0.127, { channel: 'weapons', at: time, pan: -0.27 });
        if (isShotgun) break;
        const duration = event.duration ?? 1.9;
        const reloadAction = game.arsenal?.reload;
        const magazine = MAGAZINE_RELOAD_SOUNDS[event.weapon] || MAGAZINE_RELOAD_SOUNDS.carbine;
        this.play('magOut', magazine.out, {
          at: time + duration * 0.182,
          slice: magazine.slice,
          pan: 0.13,
          speed: 1,
          reload: reloadAction,
        });
        this.play('sling', 0.084, {
          at: time + duration * 0.515,
          pan: -0.22,
          speed: isSmg ? 1.12 : isMarksman ? 0.93 : 1,
          reload: reloadAction,
          channel: 'weapons',
        });
        break;
      }
      case 'insert': {
        if (isShotgun) {
          this.play('shell', 0.235, { at: time, pan: 0.11, speed: 1 });
          break;
        }
        const magazine = MAGAZINE_RELOAD_SOUNDS[event.weapon] || MAGAZINE_RELOAD_SOUNDS.carbine;
        this.play('magIn', magazine.in, { at: time, slice: magazine.slice, pan: 0.11, speed: 1 });
        if (event.empty ?? game.weapon.reloadEmpty) {
          this.play('bolt', magazine.bolt, {
            at: time + (event.duration ?? 2.45) * 0.116,
            slice: magazine.slice,
            pan: 0.24,
            speed: 1,
            reload: game.arsenal?.reload,
          });
        }
        break;
      }
      case 'ready':
        if (isShotgun) this.play('grab', 0.103, { at: time + (event.recover || 0) * 0.86, pan: -0.08, speed: 1.3 });
        else this.play('cloth', 0.077, { at: time, pan: -0.08, speed: 1.16, channel: 'weapons' });
        break;
      case 'supply':
        this.play('case', 0.238, {
          at: time,
          pan: -0.21,
          channel: event.kind === 'health' ? 'player' : 'weapons',
        });
        if (event.kind === 'health') this.play('cloth', 0.176, { at: time + 0.289, speed: 0.91 });
        break;
      case 'melee':
        this.play('swing', 0.206, { at: time + 0.032, pan: 0.18 });
        break;
      case 'throw':
        this.play('swing', 0.201, { channel: 'weapons', at: time, pan: -0.29, speed: 0.87 });
        this.play('arc', 0.236, {
          channel: 'weapons',
          at: time + 0.008,
          bus: 'detail',
          pos: event.pos,
          speed: 1.31,
        });
        break;
      case 'bounce': {
        const bounceName = event.material === 'water' ? 'water' : event.material === 'metal' ? 'brass' : 'wood';
        const travel =
          Math.hypot(event.pos.x - game.camera.x, event.pos.y - game.camera.y, event.pos.z - game.camera.z) / 343;
        this.play(bounceName, event.strength * 0.31, {
          channel: 'weapons',
          at: time + travel,
          bus: 'impact',
          pos: event.pos,
          speed: 0.76 + random() * 0.209,
          slice: bounceName === 'brass' ? [0, 4] : undefined,
        });
        break;
      }
      case 'burnout':
        this.play('steam', 0.067, { at: time, bus: 'detail', pos: event.pos, speed: 1.64 });
        break;
      case 'detonate': {
        this.burst = { time: time, kills: event.kills, scored: 0, collapses: 0 };
        const camera = game.camera;
        const blastAt =
          time + 0.038 + Math.hypot(event.pos.x - camera.x, event.pos.y - camera.y, event.pos.z - camera.z) / 343;
        const base = { pos: event.pos, sight: false, falloff: 0.6, channel: 'weapons' };
        this.play('burst', 1.084, { ...base, at: blastAt, bus: 'shot', speed: 0.915 + 0.11 * random() });
        this.play('arc', 0.364, { ...base, at: blastAt + 0.038, bus: 'impact', speed: 0.71 + 0.23 * random() });
        this.play('spall', 0.196, { ...base, at: blastAt + 0.224, bus: 'impact', speed: 0.78 + random() * 0.183 });
        this.play('embers', 0.283, { ...base, at: blastAt + 0.267, bus: 'detail', speed: 0.62 + 0.2 * random() });
        this.pressure = 1;
        break;
      }
      case 'snarl': {
        if (!enemy || enemy.death >= 0) break;
        const range = Math.hypot(enemy.x - game.camera.x, enemy.z - game.camera.z);
        if (time < this.nextVoice - (range < 4.5 ? 0.155 : 0) || enemy.attack) break;
        const voiceName =
          event.kind === 'brute'
            ? 'bellow'
            : event.kind === 'runner'
              ? 'shriek'
              : enemy.passenger && (enemy.seed & 3) !== 1
                ? 'snarl'
                : 'rasp';
        const closeness = clampSim((8 - range) / 4, 0, 1);
        this.speak(enemy, voiceName, (voiceName === 'shriek' ? 0.296 : 0.412) * (1 + 0.264 * closeness), time);
        this.nextVoice = time + 0.386;
        break;
      }
      case 'attack':
        if (enemy && enemy.death < 0) {
          this.speak(enemy, 'rush', 0.348, time);
          const swipeAt = time + (event.contact ?? 0.445) - 0.158;
          const swipe = { actor: enemy, at: swipeAt, committed: event.contact != null || enemy.attack > 0 };
          this.play('swing', 0.186, { bus: 'enemy', at: swipeAt, pos: enemyVoicePosition(enemy), swipe: swipe });
        }
        break;
      case 'wave':
      case 'extract':
        if (event.type === 'wave' && isArcadeBlackoutWave(game, event.wave)) {
          playStationPowerSwitch(this, time, false);
          break;
        }
        this.play('relay', 0.189, { bus: 'detail', at: time, pan: -0.29 });
        this.play('groan', 0.101, { bus: 'detail', at: time + 0.293, pan: 0.47 });
        break;
      case 'break':
        if (isArcadeBlackoutWave(game, event.wave)) {
          playStationPowerSwitch(this, time, true);
          break;
        }
        this.play('steam', 0.102, { bus: 'detail', pan: 0.63, at: time + 0.12 });
        break;
    }
  }

  /** Per-frame upkeep of live voices, enemy footsteps and idle enemy breathing. */
  follow(game: any, time: number): void {
    const rapidFire = time < this.rapidUntil;
    const calm = !rapidFire && time >= this.attackUntil;
    let liftVoice: any;
    let liftDistance = 2.6;
    for (const voice of this.voices) {
      if (voice.reload && time < voice.reload.at && voice.reload.action !== game.arsenal?.reload) {
        fadeOutFoleyVoice(voice, time, 0.003);
      }
      if (voice.swipe && !voice.fading) {
        const { actor, at, committed } = voice.swipe;
        if (time < at && (actor.death >= 0 || !game.enemies.includes(actor) || (committed && !actor.attack))) {
          fadeOutFoleyVoice(voice, time, 0.003);
        } else {
          voice.pos = enemyVoicePosition(actor);
        }
      }
      if (!voice.filter || voice.fading || voice.moving) continue;
      if (voice.actor) {
        const speaker = game.enemies.find((candidate: any) => candidate.id === voice.actor);
        if (speaker) voice.pos = enemyVoicePosition(speaker);
      }
      const distance = spatializeFoleyVoice(game, voice, time);
      if (
        rapidFire &&
        time >= this.attackUntil &&
        voice.attackAt != null &&
        time - voice.attackAt < 0.105 &&
        !voice.cover &&
        distance < liftDistance
      ) {
        liftVoice = voice;
        liftDistance = distance;
      }
    }
    if (liftVoice) {
      const liftAt = Math.max(time, liftVoice.attackAt);
      const liftGain = liftVoice.lift.gain;
      const liftLevel = 1.05 * clampSim((2.6 - liftDistance) / 1.4, 0, 1);
      liftGain.setValueAtTime(0, liftAt);
      liftGain.linearRampToValueAtTime(liftLevel, liftAt + 0.012);
      liftGain.setValueAtTime(liftLevel, liftVoice.attackAt + 0.175);
      this.attackUntil = liftVoice.attackAt + 0.315;
      liftGain.linearRampToValueAtTime(0, this.attackUntil);
    }
    for (const id of this.tracks.keys()) {
      if (!game.enemies.some((enemy: any) => enemy.id === id && enemy.death < 0)) this.tracks.delete(id);
    }
    const breatherDue = calm && time >= this.nextBreather && this.voices.size < 37;
    let breather: any = null;
    let breatherDistance = 6.8;
    for (const enemy of game.enemies) {
      if (enemy.death >= 0) continue;
      if (breatherDue && !enemy.attack && !enemy.entry?.arrival && !enemy.airborne) {
        const range =
          Math.hypot(enemy.x - game.camera.x, enemy.z - game.camera.z) + (enemy.id === this.lastBreather ? 1.8 : 0);
        if (range < breatherDistance) {
          let silent = true;
          for (const voice of this.voices) {
            if (voice.actor === enemy.id && !voice.fading && voice.ends > time) {
              silent = false;
              break;
            }
          }
          if (silent) {
            breatherDistance = range;
            breather = enemy;
          }
        }
      }
      const stepIndex = zombieFootfallIndex(enemy);
      const previousStep = this.tracks.get(enemy.id);
      this.tracks.set(enemy.id, stepIndex);
      if (previousStep == null || stepIndex === previousStep || enemy.speed < 0.26) continue;
      const isRunner = enemy.type === 'runner';
      const isBrute = enemy.type === 'brute';
      if (Math.hypot(enemy.x - game.camera.x, enemy.z - game.camera.z) > 18 || enemy.airborne || enemy.entry?.arrival) {
        continue;
      }
      const material = game.nav?.material?.(enemy.x, enemy.z);
      const crawling = enemy.crawl > 0.5;
      const sideOffset = stepIndex % 2 ? -0.132 : 0.132;
      const footPos = offsetFromTiltedActor(enemy, crawling ? 0.086 : 0.18, crawling ? 0.32 : 0, sideOffset);
      const stepName = enemy.tilt ? 'stepgrit' : ENEMY_FOOTSTEP_BY_MATERIAL[material] || (crawling ? 'cloth' : 'stepdry');
      const stepSpeed = crawling ? 0.839 : isBrute ? 0.62 : isRunner ? 0.95 : 0.74;
      const stepLevel =
        enemy.charge?.wait <= 0 ? 0.298 : isBrute ? 0.152 : crawling ? 0.134 : isRunner ? 0.127 : 0.094;
      this.play(stepName, stepLevel, { at: time, bus: 'enemy', pos: footPos, speed: stepSpeed + this.random() * 0.12 });
    }
    if (breather) {
      this.speak(breather, 'stalk', 0.175, time + 0.006);
      this.lastBreather = breather.id;
      this.nextBreather = time + 0.81 + this.random() * 0.91;
    } else if (breatherDue) {
      this.nextBreather = time + 0.125;
    }
  }

  update(dt: any, game: any, mode: string = 'play'): void {
    this.game = game;
    const now = this.context.currentTime;
    this.pressure *= Math.exp(-Math.max(0, now - this.lastTime) * 4.9);
    this.lastTime = now;
    if (mode !== this.mode) this.transition(mode, now);
    if (mode === 'play' && game) {
      const events = game.events;
      if (events?.length && events !== this.lastEvents) {
        const firstTime = events[0].time;
        const offset = now + 0.003 - firstTime;
        if (this.clock === null || Math.abs(offset - this.clock) > 0.047) this.clock = offset;
        this.clock = Math.max(now - firstTime, this.clock as number);
        for (const event of events) this.emit(event, event.time + this.clock);
      }
      this.flushPending(now);
      this.follow(game, now);
    }
    updatePlayerBreathAndHeartbeat(this, game, now, mode);
    this.lastEvents = game?.events;
    this.fx.update(game, now, mode, this.pressure);
    this.ambient.update(game, now, mode === 'upgrade' ? 'pause' : mode);
    this.line.update(game, mode, dt);
    this.clatter.flush(mode === 'play');
  }
}
