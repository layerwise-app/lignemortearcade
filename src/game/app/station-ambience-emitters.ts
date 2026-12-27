import { SOUND_BANK_SAMPLE_RATE, SOUND_BANK_SLICES } from './sound-bank-slice-table';
import { STATION_FLOOR_ELLIPSE_ZONES, STATION_LOOSE_PROPS } from '../core/station-layout-collision';
import { createConnectedFilter, createConnectedGain, glideAudioParam, spatialiseSoundSource } from './spatial-audio-acoustics';
import { addScaledPoint3, createSimRandom } from '../core/sim-math-box-colliders';
import { getArcadeWaveIntensity } from '../core/train-glass-station-fire';

interface AmbiencePoint {
  x: number;
  y: number;
  z: number;
}

/** Listener-relative result of the spatialiser: loudness, stereo position and lowpass cutoff. */
interface SpatialCue {
  volume: number;
  pan: number;
  cutoff: number;
}

type AmbienceLoopUpdater = (cue: SpatialCue, level: number, time: number) => void;

/**
 * Renders the power-off / power-on motor sweeps and the station gong by resampling
 * slices of the foley sheet with a gliding playback rate and a two-pole lowpass.
 */
export function renderPowerSweepClips(context: BaseAudioContext, foley?: AudioBuffer | null): any {
  if (!foley) return {};
  const foleySamples = foley.getChannelData(0);
  const rateRatio = foley.sampleRate / SOUND_BANK_SAMPLE_RATE;
  function renderSweep(
    sliceGroup: string,
    sliceIndex: number,
    duration: number,
    startOffset: number,
    speedFrom: number,
    speedTo: number,
    glideTime: number,
    cutoffHz: number,
  ): AudioBuffer {
    const [sliceStart, sliceLength] = SOUND_BANK_SLICES[sliceGroup][sliceIndex];
    const buffer = context.createBuffer(1, Math.ceil(duration * SOUND_BANK_SAMPLE_RATE), SOUND_BANK_SAMPLE_RATE);
    const output = buffer.getChannelData(0);
    const smoothing = 1 - Math.exp((-2 * Math.PI * cutoffHz) / SOUND_BANK_SAMPLE_RATE);
    let readPosition = (sliceStart + startOffset * SOUND_BANK_SAMPLE_RATE) * rateRatio;
    let lowpassA = 0;
    let lowpassB = 0;
    let peak = 0;
    const readEnd = (sliceStart + sliceLength) * rateRatio - 1;
    for (let i = 0; i < output.length && readPosition < readEnd; i++) {
      const time = i / SOUND_BANK_SAMPLE_RATE;
      const readIndex = Math.floor(readPosition);
      const glide = Math.min(1, time / glideTime);
      const sample =
        foleySamples[readIndex] +
        (foleySamples[readIndex + 1] - foleySamples[readIndex]) * (readPosition - readIndex);
      readPosition += rateRatio * (speedFrom + (speedTo - speedFrom) * glide * glide * (3 - 2 * glide));
      lowpassA += (sample - lowpassA) * smoothing;
      lowpassB += (lowpassA - lowpassB) * smoothing;
      const fadeIn = Math.min(1, time / (sliceGroup === 'metal' ? 0.008 : 0.067));
      const fadeOut = Math.min(1, (duration - time) / (sliceGroup === 'metal' ? 0.14 : duration * 0.71));
      output[i] = lowpassB * fadeIn * fadeOut * fadeOut;
      peak = Math.max(peak, Math.abs(output[i]));
    }
    for (let i = 0; i < output.length; i++) output[i] *= 0.87 / Math.max(0.001, peak);
    return buffer;
  }
  return {
    off: renderSweep('groan', 0, 0.86, 0.047, 1.17, 0.36, 0.47, 1340),
    on: renderSweep('groan', 1, 0.62, 0.08, 0.51, 1.37, 0.39, 1140),
    gong: renderSweep('metal', 0, 0.73, 0.022, 0.638, 0.63, 0.27, 1280),
  };
}

/** True on every third arcade wave (the lights-out waves). */
export function isArcadeBlackoutWave(game: any, wave: number): boolean {
  return game.hud?.mode === 'arcade' && wave > 0 && wave % 3 === 0;
}

/** Plays the relay / motor / switch sequence for the station power going on or off. */
export function playStationPowerSwitch(mixer: any, time: number, poweringOn: boolean): void {
  const powerClips = mixer.power;
  mixer.play('relay', poweringOn ? 0.173 : 0.295, {
    bus: 'impact',
    pan: -0.29,
    at: time,
    speed: poweringOn ? 1.12 : 0.82,
  });
  mixer.play(poweringOn ? 'motorUp' : 'motorDown', poweringOn ? 0.138 : 0.197, {
    clip: poweringOn ? powerClips.on : powerClips.off,
    bus: 'detail',
    pan: 0.26,
    at: time + 0.044,
    speed: 1,
  });
  mixer.play('switch', poweringOn ? 0.1 : 0.143, {
    bus: 'impact',
    pan: 0.43,
    at: time + (poweringOn ? 0.211 : 0.402),
    speed: poweringOn ? 1.18 : 0.79,
  });
  if (!poweringOn) {
    mixer.play('arc', 0.093, { bus: 'detail', pan: -0.39, at: time + 0.055, speed: 0.96 });
    mixer.play('stationGong', 0.129, {
      clip: powerClips.gong,
      at: time + 0.449,
      bus: 'detail',
      pan: 0.17,
      speed: 1,
    });
    mixer.play('stationGong', 0.106, {
      clip: powerClips.gong,
      at: time + 0.719,
      bus: 'detail',
      pan: -0.2,
      speed: 0.753,
    });
  }
}

export const CEILING_VENT_SOUND_POINTS: AmbiencePoint[] = STATION_FLOOR_ELLIPSE_ZONES.map((vent: any) => ({ x: vent.x, y: 3.6, z: vent.z }));
export const GENERATOR_SOUND_POINTS: AmbiencePoint[] = STATION_LOOSE_PROPS
  .filter((prop: any) => prop[0] === 'generator')
  .map((prop: any) => ({ x: prop[1], y: prop[7] + prop[5], z: prop[2] }));
export const DEFAULT_LEAK_SOUND_POINTS: AmbiencePoint[] = [
  ...CEILING_VENT_SOUND_POINTS,
  { x: 1.8, y: 0.3, z: -37.5 },
  { x: -18.3, y: 2.4, z: -6.8 },
];
export const METAL_GROAN_SOUND_POINTS: AmbiencePoint[] = [
  { x: -2, y: 1.5, z: -9 },
  { x: 1.8, y: 0.4, z: 17.6 },
  { x: 0.9, y: 0.7, z: 30.5 },
];

/** Returns the point of the list that is nearest to the listener on the ground plane. */
export function nearestSoundPoint(listener: any, points: any[]): any {
  let nearest = points[0];
  let nearestDistanceSq = Infinity;
  for (const point of points) {
    const distanceSq = (point.x - listener.x) ** 2 + (point.z - listener.z) ** 2;
    if (distanceSq < nearestDistanceSq) {
      nearest = point;
      nearestDistanceSq = distanceSq;
    }
  }
  return nearest;
}

/** Starts a silent looping source (optionally a named foley slice) and returns its gain param. */
export function startSilentFoleyLoop(
  context: any,
  destination: AudioNode,
  buffer?: AudioBuffer | null,
  sliceName?: string,
  startOffset: number = 0,
): AudioParam {
  const gainNode = createConnectedGain(context, destination, 0);
  if (!buffer) return gainNode.gain;
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  if (sliceName) {
    const [[sliceStart, sliceLength]] = SOUND_BANK_SLICES[sliceName];
    source.loopStart = sliceStart / SOUND_BANK_SAMPLE_RATE;
    source.loopEnd = (sliceStart + sliceLength) / SOUND_BANK_SAMPLE_RATE;
    startOffset = source.loopStart + (startOffset % (sliceLength / SOUND_BANK_SAMPLE_RATE));
  }
  source.connect(gainNode);
  source.start(0, startOffset);
  return gainNode.gain;
}

/** Builds a panned, lowpassed foley loop and returns the function that steers it each update. */
export function createSpatialFoleyLoop(
  mixer: any,
  sliceName: string,
  maxCutoff: number,
  startOffset: number = 0,
  smoothTime: number = 0.22,
  bus: string = 'ambient',
): AmbienceLoopUpdater {
  const context = mixer.context;
  const panner = context.createStereoPanner();
  panner.connect(mixer.route('environment', bus));
  const lowpass = createConnectedFilter(context, panner, 'lowpass', maxCutoff);
  const gain = startSilentFoleyLoop(context, lowpass, mixer.foley, sliceName, startOffset);
  return (cue: SpatialCue, level: number, time: number) => {
    glideAudioParam(gain, cue.volume * level, time, smoothTime);
    glideAudioParam(panner.pan, cue.pan * 0.78, time, Math.min(0.135, smoothTime));
    glideAudioParam(lowpass.frequency, Math.min(maxCutoff, cue.cutoff), time, Math.min(0.19, smoothTime));
  };
}

/** Station ambience: room bed, vents, leaks, fires, flares, transformer hum and random one-shots. */
export class StationAmbience {
  declare mixer: any;
  declare vent: AmbienceLoopUpdater;
  declare seep: AmbienceLoopUpdater;
  declare fire: AmbienceLoopUpdater;
  declare flare: AmbienceLoopUpdater;
  declare hum: AmbienceLoopUpdater;
  declare pressure: AudioParam;
  declare signals: any[];
  declare bed: AudioParam | undefined;
  declare nextUpdate: number;
  declare fires: any[];
  declare flares: any[];
  declare leaks: any[];
  declare vents: any[];
  declare markedArcs: boolean;
  declare random: () => number;
  declare nextSpark: number;
  declare nextDrop: number;
  declare nextArc: number;
  declare nextMetal: number;
  declare nextEmber: number;

  constructor(mixer: any, bedBuffer?: AudioBuffer | null) {
    const context = mixer.context;
    const ambientBus = mixer.route('environment', 'ambient');
    this.mixer = mixer;
    if (bedBuffer) this.setBed(bedBuffer);
    this.vent = createSpatialFoleyLoop(mixer, 'duct', 6510);
    this.seep = createSpatialFoleyLoop(mixer, 'seep', 9840, 0, 0.39);
    this.fire = createSpatialFoleyLoop(mixer, 'barrelFire', 9200, 1.27);
    this.flare = createSpatialFoleyLoop(mixer, 'flareHiss', 8670, 0.681);
    this.hum = createSpatialFoleyLoop(mixer, 'transformer', 2790);
    this.pressure = startSilentFoleyLoop(
      context,
      createConnectedFilter(context, ambientBus, 'lowpass', 122),
      mixer.foley,
      'duct',
      2.137,
    );
    this.signals = [];
    this.setMarks([]);
    this.reset();
  }

  setBed(bedBuffer?: AudioBuffer | null): void {
    if (this.bed || !bedBuffer) return;
    const mixer = this.mixer;
    this.bed = startSilentFoleyLoop(mixer.context, mixer.route('environment', 'ambient'), bedBuffer);
    this.nextUpdate = 0;
  }

  setMarks(marks: any[]): void {
    const pointsOfKind = (kind: string) =>
      marks
        .filter((mark: any) => mark.kind === kind)
        .map((mark: any) => {
          const [x, y, z] = mark.p;
          return { x: x, y: y, z: z, scale: mark.data?.[0] || 1 };
        });
    this.fires = pointsOfKind('fire').map((firePoint) => ({
      ...firePoint,
      y: firePoint.y + firePoint.scale * 0.31,
    }));
    this.flares = pointsOfKind('flare');
    this.leaks = [...pointsOfKind('mist'), ...DEFAULT_LEAK_SOUND_POINTS];
    this.vents = pointsOfKind('rain');
    if (!this.vents.length) this.vents = CEILING_VENT_SOUND_POINTS;
    this.markedArcs = marks.some((mark: any) => mark.kind === 'sparks');
  }

  spark(position: AmbiencePoint): void {
    const mixer = this.mixer;
    const game = mixer.game;
    if (!game?.camera || !['play', 'title'].includes(mixer.mode)) return;
    const now = mixer.context.currentTime;
    if (now < this.nextSpark) return;
    const cue = spatialiseSoundSource(game, position);
    if (cue.distance > 26 || (cue.distance > 15 && cue.hidden)) return;
    this.nextSpark = now + 0.127;
    mixer.play('arc', 0.146, {
      channel: 'environment',
      bus: 'detail',
      pos: { ...position },
      at: now + cue.distance / 343,
      speed: 0.87 + this.random() * 0.46,
    });
  }

  reset(): void {
    this.random = createSimRandom(11023);
    const now = this.mixer.context.currentTime;
    this.nextDrop = now + 0.47;
    this.nextArc = now + 3.6;
    this.nextMetal = now + 6.1;
    this.nextSpark = now;
    this.nextEmber = now + 0.21;
    this.nextUpdate = 0;
    this.trackSignals(null, now);
  }

  /** Keeps one hiss loop per thrown signal flare, and scatters ember crackles from it. */
  trackSignals(game: any, time: number): void {
    const mixer = this.mixer;
    const random = this.random;
    const thrownFlares = game?.flares;
    for (const signal of this.signals) {
      if (signal.id && !thrownFlares?.some((thrown: any) => thrown.id === signal.id)) {
        signal.hiss({ volume: 0, pan: 0, cutoff: 8600 }, 0, time);
        signal.id = 0;
      }
    }
    if (thrownFlares?.length)
      for (const thrown of thrownFlares) {
        let signal =
          this.signals.find((candidate: any) => candidate.id === thrown.id) ||
          this.signals.find((candidate: any) => !candidate.id);
        if (!signal) {
          const loopOffset = this.signals.length ? 1.078 : 0.233;
          signal = { hiss: createSpatialFoleyLoop(mixer, 'flareHiss', 9200, loopOffset, 0.041, 'detail') };
          this.signals.push(signal);
        }
        if (!signal.id) {
          signal.id = thrown.id;
          signal.spark = time + 0.092;
        }
        const tipPosition = addScaledPoint3(thrown, thrown.axis, 0.1175);
        const cue = spatialiseSoundSource(game, tipPosition);
        signal.hiss(cue, thrown.brightness * 0.147, time);
        if (signal.spark <= time && thrown.brightness > 0.05) {
          mixer.play('embers', thrown.brightness * (0.089 + random() * 0.053), {
            channel: 'environment',
            bus: 'detail',
            pos: tipPosition,
            speed: 1.17 + random() * 0.81,
            at: time + cue.distance / 343,
          });
          signal.spark = time + 0.19 + random() * 0.36;
        }
      }
  }

  update(game: any, time: number, mode: string): void {
    if (mode !== 'play' && this.signals.length) this.trackSignals(null, time);
    if (this.nextUpdate > time) return;
    this.nextUpdate = time + 0.055;
    const mixer = this.mixer;
    const camera = game?.camera;
    const playing = mode === 'play';
    const paused = mode === 'pause';
    const enclosed =
      camera && (Math.abs(camera.x) > 9.5 || game.nav?.material?.(camera.x, camera.z) === 'metal');
    if (this.bed) glideAudioParam(this.bed, enclosed ? 0.072 : 0.118, time, 0.31);
    if (!camera) return;
    if (playing && (game.flares?.length || this.signals.length)) this.trackSignals(game, time);
    const ventCue = spatialiseSoundSource(game, nearestSoundPoint(camera, this.vents));
    this.vent(ventCue, enclosed ? 0.044 : 0.083, time);
    glideAudioParam(this.pressure, playing ? 0.028 + 0.05 * ventCue.volume : 0, time, 0.27);
    this.seep(spatialiseSoundSource(game, nearestSoundPoint(camera, this.leaks)), paused ? 0.048 : 0.134, time);
    const blackoutWave = game.hud?.phase === 'wave' && isArcadeBlackoutWave(game, game.hud.wave);
    this.hum(
      spatialiseSoundSource(game, nearestSoundPoint(camera, GENERATOR_SOUND_POINTS)),
      blackoutWave ? 0.006 : 0.051 * (1 - 0.89 * getArcadeWaveIntensity(game)),
      time,
    );
    const nearestFire = nearestSoundPoint(camera, this.fires);
    const nearestFlare = nearestSoundPoint(camera, this.flares);
    this.fire(
      spatialiseSoundSource(game, nearestFire || camera),
      nearestFire ? 0.139 * Math.sqrt(nearestFire.scale) : 0,
      time,
    );
    this.flare(spatialiseSoundSource(game, nearestFlare || camera), nearestFlare ? 0.072 : 0, time);
    if (paused || mode === 'dead') return;
    const random = this.random;
    if (nearestFire && time >= this.nextEmber) {
      mixer.play('embers', 0.097 * Math.sqrt(nearestFire.scale), {
        channel: 'environment',
        bus: 'detail',
        pos: nearestFire,
        speed: 0.72 + random() * 0.64,
      });
      this.nextEmber = time + (0.32 + random() * 1.11) / Math.sqrt(nearestFire.scale);
    }
    if (time >= this.nextDrop) {
      const leak =
        random() > 0.36
          ? nearestSoundPoint(camera, this.leaks)
          : this.leaks[Math.floor(random() * this.leaks.length)];
      const dropPosition = {
        x: leak.x + (random() - 0.5) * 4.1,
        y: Math.min(leak.y, 0.46),
        z: leak.z + (random() - 0.5) * 5,
      };
      mixer.play('drop', 0.052 + random() * 0.049, {
        channel: 'environment',
        bus: 'detail',
        pos: dropPosition,
        speed: 0.79 + random() * 0.51,
      });
      if (random() < 0.28)
        mixer.play('drop', 0.036, {
          channel: 'environment',
          bus: 'detail',
          pos: dropPosition,
          at: time + 0.115 + random() * 0.24,
        });
      this.nextDrop = time + 0.32 + random() * 2.1;
    }
    if (!this.markedArcs && time >= this.nextArc) {
      mixer.play('arc', 0.084, {
        channel: 'environment',
        bus: 'detail',
        pos: nearestSoundPoint(camera, GENERATOR_SOUND_POINTS),
        speed: 0.84 + random() * 0.34,
      });
      this.nextArc = time + 4.6 + random() * 11.6;
    }
    if (time >= this.nextMetal) {
      mixer.play('groan', 0.139, {
        channel: 'environment',
        bus: 'detail',
        pos: nearestSoundPoint(camera, METAL_GROAN_SOUND_POINTS),
        speed: 0.83 + random() * 0.34,
      });
      this.nextMetal = time + 7.7 + random() * 14;
    }
  }
}
