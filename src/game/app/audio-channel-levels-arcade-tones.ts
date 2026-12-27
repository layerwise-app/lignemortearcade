import { SOUND_BANK_SAMPLE_RATE, SOUND_BANK_SLICES } from './sound-bank-slice-table';
import { clampSim } from '../core/sim-math-box-colliders';

/** Default volume of each user-adjustable audio channel. */
export const DEFAULT_CHANNEL_LEVELS: Record<string, number> = {
  weapons: 0.9,
  environment: 0.9,
  enemies: 0.9,
  player: 0.9,
  arcade: 0.8,
};
export const WEAPON_CHANNEL_SOUNDS = new Set(
    "carbine shotgun marksman smg grab magOut magIn bolt shell rack dry brass case casing hull longReturn return smgReturn marksmanReturn actionCarbine actionShotgun actionMarksman actionSmg soft concrete metal glass wood water spall splinters flesh skull limb pulse critical split tear glance dent strikePlate shatterPlate burst".split(
      " ",
    ),
);
export const ENEMY_CHANNEL_SOUNDS = new Set(
    "rasp shriek rush pain bellow death lastBreath collapse stalk sill stumble cabin breakout snarl pounding".split(
      " ",
    ),
);
export const PLAYER_CHANNEL_SOUNDS = new Set(
    "breath inhale winded injury vest exert heart cloth swing sling scuff plant deckFlex".split(" "),
);

/** Decides which volume channel a sound belongs to from its name and play options. */
export function resolveSoundChannel(soundName: string, options: any): string {
  return Object.hasOwn(DEFAULT_CHANNEL_LEVELS, options.channel)
    ? options.channel
    : options.bus === 'enemy' || options.actor != null || ENEMY_CHANNEL_SOUNDS.has(soundName)
      ? 'enemies'
      : soundName.startsWith('score/') || soundName.startsWith('arcade/')
        ? 'arcade'
        : options.reload || WEAPON_CHANNEL_SOUNDS.has(soundName)
          ? 'weapons'
          : PLAYER_CHANNEL_SOUNDS.has(soundName) || soundName.startsWith('step')
            ? 'player'
            : 'environment';
}

/** Per-channel volume: lazily creates one gain node per (channel, effect bus) pair. */
export class ChannelLevelRouter {
  declare context: AudioContext;
  declare fx: Record<string, AudioNode>;
  declare level: Record<string, number>;
  declare nodes: Record<string, Map<string, GainNode>>;

  constructor(context: AudioContext, fx: Record<string, AudioNode>) {
    this.context = context;
    this.fx = fx;
    this.level = { ...DEFAULT_CHANNEL_LEVELS };
    this.nodes = {};
    for (const channel in DEFAULT_CHANNEL_LEVELS) this.nodes[channel] = new Map();
  }

  route(channel: string, bus: string): GainNode {
    const channelNodes = this.nodes[channel];
    let node = channelNodes.get(bus);
    if (!node) {
      node = this.context.createGain();
      node.gain.value = this.level[channel];
      node.connect(this.fx[bus]);
      channelNodes.set(bus, node);
    }
    return node;
  }

  set(levels: Record<string, any>, immediate: boolean = false): void {
    const now = this.context.currentTime;
    for (const channel in this.level) {
      const requested = levels[channel];
      if (!Number.isFinite(requested)) continue;
      const clamped = Math.min(1, Math.max(0, requested));
      if (clamped !== this.level[channel]) {
        this.level[channel] = clamped;
        for (const node of this.nodes[channel].values()) {
          const gainParam = node.gain;
          const currentValue = gainParam.value;
          gainParam.cancelScheduledValues(now);
          if (immediate || now === 0) {
            gainParam.setValueAtTime(clamped, now);
          } else {
            gainParam.setValueAtTime(currentValue, now);
            gainParam.linearRampToValueAtTime(clamped, now + 0.016);
          }
        }
      }
    }
  }
}

interface FixtureBreakProfile {
  level: number;
  speed: number;
  buzz: number;
  decay: number;
  pitch: number;
  count: number;
}

/** Sound profile of each kind of light fixture when it is shot out. */
export const FIXTURE_BREAK_PROFILES: Record<string, FixtureBreakProfile> = {
    tube: { level: 0.692, speed: 1.05, buzz: 0.217, decay: 1, pitch: 1.25, count: 3 },
    headlamp: { level: 0.386, speed: 0.85, buzz: 0.126, decay: 1.46, pitch: 0.77, count: 2 },
    signal: { level: 0.34, speed: 0.91, buzz: 0.097, decay: 1.72, pitch: 0.94, count: 2 },
    beacon: { level: 0.31, speed: 1.21, buzz: 0.103, decay: 1.88, pitch: 1.12, count: 2 },
};
export const SHARD_FALL_DIRECTION = { x: 0, y: -1, z: 0 };

/** Cuts the glass shard slices of the foley sheet into individual buffers. */
export function cutFixtureShardClips(context: BaseAudioContext, foley?: AudioBuffer | null): { chips: AudioBuffer[] } {
  if (!foley) return { chips: [] };
  const rateRatio = foley.sampleRate / SOUND_BANK_SAMPLE_RATE;
  const cutSlice = ([sliceStart, sliceLength]: number[]) => {
    const frameCount = Math.round(sliceLength * rateRatio);
    const firstFrame = Math.round(sliceStart * rateRatio);
    const buffer = context.createBuffer(1, frameCount, foley.sampleRate);
    buffer.getChannelData(0).set(foley.getChannelData(0).subarray(firstFrame, firstFrame + frameCount));
    return buffer;
  };
  return { chips: SOUND_BANK_SLICES.shard.map(cutSlice) };
}

/** A light fixture breaks: electric snap, ballast buzz, then glass shards hitting the floor. */
export function playFixtureBreak(mixer: any, position: any, fixtureKind: string): void {
  const game = mixer.game;
  const profile = FIXTURE_BREAK_PROFILES[fixtureKind];
  if (!profile || !position || mixer.mode !== 'play' || !game?.camera) return;
  const { x: fixtureX, y: fixtureY, z: fixtureZ } = position;
  const camera = game.camera;
  const distance = Math.hypot(fixtureX - camera.x, fixtureY - camera.y, fixtureZ - camera.z);
  if (!Number.isFinite(distance) || distance > 46) return;
  const random = mixer.fixtureRandom;
  const fixtureClips = mixer.fixtures;
  const arrivalTime = mixer.context.currentTime + 0.003 + distance * 0.0041;
  const snapTime = arrivalTime + 0.029 + random() * 0.008;
  const fixturePosition = { x: fixtureX, y: fixtureY, z: fixtureZ };
  mixer.play('electricSnap', profile.level, {
    channel: 'environment',
    bus: 'spark',
    pos: fixturePosition,
    at: snapTime,
    speed: profile.speed * (0.93 + random() * 0.14),
  });
  mixer.play('ballast', profile.buzz, {
    channel: 'environment',
    bus: 'spark',
    pos: fixturePosition,
    at: snapTime + 0.012,
    speed: profile.decay * (0.997 + random() * 0.006),
  });
  if (distance > 27 || mixer.voices.size > 46) return;
  const firstChip = Math.floor(random() * fixtureClips.chips.length);
  for (let shardIndex = 0; shardIndex < profile.count; shardIndex++) {
    const spread = 0.26 + 0.28 * shardIndex;
    const shardPosition = {
      x: fixtureX + spread * (random() - 0.5),
      y: fixtureY - 0.29,
      z: fixtureZ + spread * (random() - 0.5),
    };
    const floorHit = game.trace?.(shardPosition, SHARD_FALL_DIRECTION, 8);
    const floorY = floorHit?.pos?.y ?? game.nav?.ground?.(shardPosition.x, shardPosition.z);
    const dropHeight = clampSim(Number.isFinite(floorY) ? fixtureY - floorY : 1.8, 0.16, 8);
    shardPosition.y = fixtureY - dropHeight + 0.035;
    const fallTime = Math.sqrt((2 * dropHeight) / 9.81) + shardIndex * 0.076 + (random() - 0.5) * 0.092;
    const surfaceGain = floorHit?.material === 'water' || floorHit?.material === 'gravel' ? 0.39 : 1;
    mixer.play('shard', (0.138 - 0.031 * shardIndex) * surfaceGain, {
      channel: 'environment',
      clip: fixtureClips.chips[(firstChip + shardIndex) % fixtureClips.chips.length],
      bus: 'spark',
      pos: shardPosition,
      at: arrivalTime + fallTime,
      speed: profile.pitch * (0.88 + random() * 0.24),
    });
  }
}

/** Arcade score jingles: each note is [start time, semitone offset, level, length]. */
export const ARCADE_TONE_SCORES: Record<string, [number, number, number, number][]> = {
  tick: [[0, 0, 0.9, 0.082]],
  precise: [[0, 0, 0.88, 0.114]],
  rise: [
    [0, -5, 0.78, 0.082],
    [0.052, 0, 0.94, 0.102],
    [0.099, 7, 0.74, 0.121],
  ],
  streak: [
    [0, -12, 0.86, 0.112],
    [0.052, -5, 0.8, 0.086],
    [0.097, 0, 1, 0.146],
    [0.147, 7, 0.61, 0.158],
  ],
  clear: [
    [0, -12, 1, 0.147],
    [0.099, -5, 0.87, 0.179],
    [0.214, 0, 0.98, 0.28],
  ],
  perfect: [
    [0, -12, 1, 0.139],
    [0.078, -5, 0.86, 0.161],
    [0.156, 0, 0.87, 0.186],
    [0.244, 3, 0.68, 0.22],
    [0.244, 7, 0.79, 0.265],
  ],
  dropped: [
    [0, -5, 0.9, 0.072],
    [0.084, -12, 0.76, 0.125],
  ],
  banked: [
    [0, -12, 0.87, 0.118],
    [0.042, 0, 0.71, 0.085],
    [0.108, -5, 0.69, 0.12],
    [0.165, 7, 0.92, 0.23],
    [0.165, 12, 0.63, 0.21],
  ],
  jackpot: [
    [0, -5, 0.82, 0.118],
    [0.051, 0, 0.83, 0.152],
    [0.102, 3, 0.84, 0.152],
    [0.151, 7, 0.91, 0.152],
    [0.217, 12, 1, 0.221],
    [0.217, 7, 0.59, 0.22],
  ],
  charged: [
    [0, 0, 0.74, 0.092],
    [0.067, 7, 0.88, 0.146],
    [0.148, 7, 0.81, 0.153],
  ],
  overdrive: [
    [0, -19, 0.8, 0.123],
    [0.03, -12, 0.8, 0.11],
    [0.062, -5, 0.89, 0.124],
    [0.094, 0, 0.86, 0.14],
    [0.131, 7, 1, 0.218],
  ],
  roulette: [
    [0, 5, 0.53, 0.073],
    [0.038, 3, 0.62, 0.067],
    [0.091, 0, 0.73, 0.076],
    [0.163, -5, 0.81, 0.126],
  ],
  arrival: [
    [0, 7, 0.84, 0.189],
    [0.114, 0, 0.85, 0.256],
  ],
};

/** Renders every arcade score jingle from punch, bell and gong slices of the foley sheet. */
export function renderArcadeToneClips(context: BaseAudioContext, foley?: AudioBuffer | null): Record<string, AudioBuffer> {
  if (!foley) return {};
  const tones: Record<string, AudioBuffer> = {};
  const rateRatio = foley.sampleRate / SOUND_BANK_SAMPLE_RATE;
  const foleySamples = foley.getChannelData(0);
  function mixSlice(
    output: Float32Array,
    slice: number[],
    startTime: number,
    playbackRate: number,
    level: number,
    maxDuration: number,
    fadeTime: number,
  ): void {
    const startFrame = Math.round(startTime * SOUND_BANK_SAMPLE_RATE);
    const [sliceStart, sliceLength] = slice;
    const frameCount = Math.min(
      output.length - startFrame,
      Math.round(SOUND_BANK_SAMPLE_RATE * maxDuration),
      Math.floor((sliceLength - 3) / playbackRate),
    );
    for (let frame = 0; frame < frameCount; frame++) {
      const readPosition = (sliceStart + frame * playbackRate) * rateRatio;
      const readIndex = Math.floor(readPosition);
      const sample =
        foleySamples[readIndex] +
        (foleySamples[readIndex + 1] - foleySamples[readIndex]) * (readPosition - readIndex);
      const fade = Math.min(1, (frameCount - frame) / (SOUND_BANK_SAMPLE_RATE * fadeTime));
      output[startFrame + frame] += level * sample * fade * fade;
    }
  }
  function renderTone(
    toneName: string,
    notes: [number, number, number, number][],
    variant: number,
  ): AudioBuffer {
    const isPrecise = toneName === 'precise';
    const isTick = toneName === 'tick' || isPrecise;
    const isBanked = toneName === 'banked';
    const isRoulette = toneName === 'roulette';
    const isOverdrive = toneName === 'overdrive';
    const isJackpot = toneName === 'jackpot';
    const mechanismLength = isBanked ? 0.526 : isRoulette ? 0.487 : isOverdrive ? 0.645 : isJackpot ? 0.624 : 0;
    const lengthScale = isTick ? 1.31 : isBanked || isJackpot ? 1.59 : 1.18;
    const frameCount = Math.ceil(
      SOUND_BANK_SAMPLE_RATE *
        Math.max(mechanismLength, ...notes.map(([noteStart, , , noteLength]) => noteStart + noteLength * lengthScale)),
    );
    const buffer = context.createBuffer(1, frameCount, SOUND_BANK_SAMPLE_RATE);
    const output = buffer.getChannelData(0);
    if (isBanked) mixSlice(output, SOUND_BANK_SLICES.cashier[2], 0, 0.965, 0.98, 0.46, 0.104);
    if (isRoulette) mixSlice(output, SOUND_BANK_SLICES.selector[0], 0, 1.53, 0.81, 0.47, 0.088);
    if (isOverdrive) mixSlice(output, SOUND_BANK_SLICES.solenoid[0], 0, 1.16, 0.85, 0.64, 0.157);
    if (isJackpot) mixSlice(output, SOUND_BANK_SLICES.selector[1], 0, 1.61, 0.39, 0.362, 0.151);
    const isDull = toneName === 'dropped' || isRoulette;
    const gongTuning = isBanked ? 0.87 : isOverdrive ? 0.78 : isJackpot ? 1.28 : 0.979;
    for (let noteIndex = 0; noteIndex < notes.length; noteIndex++) {
      const [noteStart, semitones, noteLevel, noteLength] = notes[noteIndex];
      const ringLength = noteLength * lengthScale;
      const pitchRatio = 2 ** (semitones / 12);
      if (isTick) {
        const punchIndex = variant * 2 + (isPrecise ? 1 : 0);
        mixSlice(output, SOUND_BANK_SLICES.punch[punchIndex], noteStart, isPrecise ? 1.17 : 0.94, 0.94, 0.09, 0.033);
        mixSlice(
          output,
          SOUND_BANK_SLICES.bell[0],
          noteStart + 0.002,
          isPrecise ? 0.294 : 0.219,
          isPrecise ? 0.169 : 0.073,
          ringLength * 0.92,
          ringLength * 0.8,
        );
      } else {
        const isClimb = toneName === 'rise' || toneName === 'streak';
        mixSlice(
          output,
          SOUND_BANK_SLICES.punch[(noteIndex + (isDull ? 3 : 2)) % SOUND_BANK_SLICES.punch.length],
          noteStart,
          Math.sqrt(pitchRatio) * 1.1,
          (isDull ? 0.48 : isClimb ? 0.51 : 0.254) * noteLevel,
          Math.min(0.09, ringLength),
          0.026,
        );
        if (!isDull)
          mixSlice(
            output,
            SOUND_BANK_SLICES.gong[noteIndex % 3],
            noteStart,
            pitchRatio * gongTuning,
            noteLevel * (isClimb ? 0.142 : 0.426),
            ringLength,
            ringLength * 0.65,
          );
        mixSlice(
          output,
          SOUND_BANK_SLICES.bell[0],
          noteStart,
          pitchRatio * (isBanked ? 0.163 : isJackpot ? 0.327 : 0.237),
          noteLevel * (isDull ? 0.412 : isClimb ? 0.176 : 0.254),
          ringLength * 0.83,
          ringLength * 0.63,
        );
      }
    }
    let peak = 0;
    for (const sample of output) peak = Math.max(peak, Math.abs(sample));
    for (let frame = 0; frame < frameCount; frame++) output[frame] *= (isTick ? 0.82 : 0.884) / Math.max(peak, 0.04);
    return buffer;
  }
  for (const [toneName, notes] of Object.entries(ARCADE_TONE_SCORES)) {
    tones[toneName] = renderTone(toneName, notes, 0);
    if (toneName === 'tick' || toneName === 'precise') {
      tones[toneName + '1'] = renderTone(toneName, notes, 1);
      tones[toneName + '2'] = renderTone(toneName, notes, 2);
    }
  }
  return tones;
}

/** Semitone offset of the score tick for each combo multiplier. */
export const MULTIPLIER_SEMITONES = [0, 0, 2, 3, 5, 7, 9, 10, 12];
/** Semitone ladder for successive kills of one flare multi-kill. */
export const MULTI_KILL_SEMITONES = [0, 3, 5, 7, 8, 10, 12, 15];

/** Picks the jingle (type, pitch, level, delay) for a score event, or null for none. */
export function scoreEventTone(scoreEvent: any, multiKill: any = null): any {
  if (scoreEvent.location === 'bank') return null;
  if (scoreEvent.type === 'chainEnd')
    return scoreEvent.combo < 3 ? null : { type: 'dropped', level: 0.18, speed: 0.83, delay: 0 };
  if (scoreEvent.location === 'wave')
    return {
      type: scoreEvent.label === 'PERFECT WAVE' ? 'perfect' : 'clear',
      level: 0.388,
      speed: 1,
      delay: 0.272 + (multiKill?.kills || 0) * 0.069,
    };
  if (scoreEvent.location === 'flare' && multiKill?.kills > 1) {
    const killIndex = multiKill.scored++;
    const isLastKill = killIndex === multiKill.kills - 1;
    const toneType = isLastKill ? (multiKill.kills > 2 ? 'streak' : 'rise') : killIndex ? 'precise' : 'tick';
    const pitch = 2 ** (((MULTI_KILL_SEMITONES[killIndex] ?? 15) - 4 + MULTIPLIER_SEMITONES[scoreEvent.multiplier] * 0.5) / 12);
    return { type: toneType, speed: pitch, level: isLastKill ? 0.371 : 0.259, delay: 0.165 + killIndex * 0.069 };
  }
  const isMilestone = scoreEvent.combo % 10 === 0 || (scoreEvent.levelUp && scoreEvent.multiplier === 8);
  const toneType = isMilestone
    ? 'streak'
    : scoreEvent.levelUp
      ? 'rise'
      : scoreEvent.location === 'head'
        ? 'precise'
        : 'tick';
  const pitch = 2 ** (MULTIPLIER_SEMITONES[scoreEvent.multiplier] / 12);
  const level = isMilestone || scoreEvent.levelUp ? 0.397 : scoreEvent.location === 'head' ? 0.296 : 0.253;
  return { type: toneType, speed: pitch, level: level, delay: 0.114 };
}

/** Plays the sound for an arcade-mode event (charge, overdrive, bank, roulette, hotspot...). */
export function playArcadeEventSound(mixer: any, arcadeEvent: any, time: number): void {
  const playArcade = (soundName: string, level: number, options: any) =>
    mixer.play(soundName, level, { ...options, channel: 'arcade' });
  function playTone(toneName: string, level: number, speed: number = 1, delay: number = 0, pan: number = 0): void {
    playArcade('arcade/' + toneName, level, {
      clip: mixer.tones[toneName],
      at: time + delay,
      speed: speed,
      bus: 'contact',
      pan: pan,
    });
  }
  switch (arcadeEvent.type) {
    case 'charged':
      playTone('charged', 0.282, 1, 0.291);
      break;
    case 'overdrive':
      playArcade('arc', 0.208, { bus: 'impact', speed: 0.76, at: time, pan: -0.16 });
      if (mixer.power.on)
        playArcade('surge', 0.233, { bus: 'body', clip: mixer.power.on, speed: 1.32, at: time });
      playTone('overdrive', 0.46, 0.95, 0.022);
      break;
    case 'bank':
      playTone('banked', 0.525, Math.min(1.28, 0.93 + (arcadeEvent.combo || 0) * 0.019));
      break;
    case 'roulette':
      playTone('roulette', 0.328, 1.02);
      break;
    case 'jackpot':
      playTone('jackpot', 0.496, 1, 0.242);
      break;
    case 'missed':
      playTone('dropped', 0.146, 0.68);
      break;
    case 'upgrade':
      playArcade('switch', 0.145, { at: time, pan: -0.12, speed: 0.8 });
      playTone('rise', 0.323, 0.98 + (arcadeEvent.rank || 1) * 0.07, 0.044);
      break;
    case 'draft':
      playArcade('relay', 0.126, { at: time + 0.047, pan: 0.14, speed: 1.3 });
      break;
    case 'hotspot': {
      const camera = mixer.game.camera;
      const offsetX = arcadeEvent.pos.x - camera.x;
      const offsetZ = arcadeEvent.pos.z - camera.z;
      const pan =
        ((offsetX * Math.cos(camera.yaw) - offsetZ * Math.sin(camera.yaw)) * 0.83) /
        Math.max(1, Math.hypot(offsetX, offsetZ));
      playTone('arrival', 0.187, 0.78, 0, pan);
      break;
    }
    case 'inside':
      if (time < mixer.nextArcade) break;
      mixer.nextArcade = time + 1.25;
      playTone('precise', 0.257, 1.34);
      break;
  }
}
