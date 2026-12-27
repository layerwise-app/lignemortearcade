import { t } from '../i18n';

export const MOVING_TRAIN_TRACK_X = 1.992;
export const TRAIN_COACH_LENGTH = 15.36;
export const TRAIN_COACH_HALF_WIDTH = 1.31;
export const MOVING_TRAIN_HALF_LENGTH = TRAIN_COACH_LENGTH * 1.5;
export const TRAIN_STOP_Z = 2.2;
export const TRAIN_ARRIVAL_DURATION = 4.4;
export const TRAIN_UNLOAD_DURATION = 7.85;
export const TRAIN_OPENING_UNLOAD_COUNTS = [5, 4, 3];
export const TRAIN_ARRIVAL_DOOR_STANDOFF = 1.116;
export const TRAIN_FLOOR_Y = 0.035;
export const TRAIN_DOOR_OPEN_DELAY = 0.14;
export const TRAIN_DOOR_OPEN_DURATION = 0.74;
export const TRAIN_BRAKING_DECELERATION = (2 * (TRAIN_STOP_Z + 87)) / 36;

/** Puts the arriving train at the position and speed it has `timeToStop` seconds before it halts. */
export function setTrainBrakingState(train: { speed: number; z: number }, timeToStop: number): void {
  train.speed = TRAIN_BRAKING_DECELERATION * timeToStop;
  train.z = TRAIN_STOP_Z - 0.5 * train.speed * timeToStop;
}

export const TRAIN_DOOR_OFFSETS_IN_COACH = [-5.22, 0, 5.22];
export const TRAIN_COACH_Z_OFFSETS = [-TRAIN_COACH_LENGTH, 0, TRAIN_COACH_LENGTH];
export const TRAIN_DOOR_Z_OFFSETS = TRAIN_COACH_Z_OFFSETS.flatMap((coachZ) => TRAIN_DOOR_OFFSETS_IN_COACH.map((doorZ) => coachZ + doorZ));
export const TRAIN_DOOR_WIDTH = 1.38;
export const TRAIN_DOOR_LEAF_TRAVEL = 0.682;
export const TRAIN_COACH_INNER_HALF_LENGTH = TRAIN_COACH_LENGTH / 2 - 0.294;
export const TRAIN_COACH_INNER_HALF_WIDTH = TRAIN_COACH_HALF_WIDTH - 0.073;
export const TRAIN_SIDE_WINDOW_SHAPE = { y: 1.414, h: 0.994, r: 0.083, depth: 0.042 };
export const TRAIN_DOOR_WINDOW_SHAPE = { y: 1.411, w: 0.461, h: 0.954, r: 0.064, depth: -0.007 };

/** Small rattle offset of a train door, growing with train speed; `seed` separates the doors. */
export function getTrainDoorRattleOffset(time: number, speed: number, seed: number): { x: number; y: number } {
  const amount = Math.min(1, speed / 28);
  return { x: amount * 0.011 * Math.sin(time * 12 + 0.3 * seed), y: 0.008 + amount * 0.009 * Math.cos(46 * time + 2 * seed) };
}

export const MOVING_TRAIN_HULL_HALF_LENGTH = MOVING_TRAIN_HALF_LENGTH - 0.055;
export const TRAIN_AWAY_Z = -190;
export const STATION_Z_MARKERS_E6 = [-27.3, -14.1, -2.65, 9.72, 21.8];
export const STATION_WALL_WATER_LEAKS = [
  [1, 3.68],
  [-1, -7.56],
  [1, -22.46],
  [-1, 19.76],
];
export const STATION_PANEL_POSITIONS = [
  [5.88, 5.11, 9.23],
  [-5.96, 5.06, -19.37],
  [5.9, 5.08, -10.68],
  [-5.57, 5.38, 10.58],
  [6.14, 4.85, 24.14],
  [-5.94, 5.1, -1.82],
];
export const STATION_SIDE_Z_PAIRS_B3 = [
  [-1, 22.4],
  [1, -24.52],
  [1, 1.71],
  [-1, -9.33],
];
export const STATION_WALL_LEAK_X = 8.96;
export const MAX_TRAIN_GLASS_HOLES = 192;

/** Radius of the hole a shot leaves in train door glass, from the shot's `gap` value. */
export function getGlassHoleRadius(gap?: number): number {
  const amount = Math.max(0, Math.min(1, ((gap || 0.175) - 0.15) / 0.36));
  return 0.026 + 0.139 * amount * amount * (3 - 2 * amount);
}

/**
 * Adds a glass hole to a bounded list. A hole nearly on top of an older one in the same door leaf
 * replaces it, keeping the old position and the larger gap unless `exact` is set.
 */
export function addTrainGlassHole(holes: any[], hole: any, exact: boolean = false): void {
  const position = hole.pos;
  const duplicateIndex = holes.findIndex(
    (other) =>
      other.leaf === hole.leaf &&
      (other.pos.z - position.z) ** 2 + (other.pos.x - position.x) ** 2 + (other.pos.y - position.y) ** 2 <
        (exact ? 125e-6 : 39e-5),
  );
  if (duplicateIndex >= 0) {
    const previous = holes.splice(duplicateIndex, 1)[0];
    if (!exact) hole = { ...hole, pos: previous.pos, gap: Math.max(hole.gap || 0, previous.gap || 0) };
  }
  if (holes.length >= MAX_TRAIN_GLASS_HOLES) holes.shift();
  holes.push(hole);
}

/** Latest glass hole of the train: the newest cut, else the newest glass shot that is not an aperture. */
export function getLatestTrainGlassHole(train: any): any {
  return train.cuts?.at(-1) ?? train.shots?.findLast((shot: any) => shot.material === 'glass' && !shot.aperture);
}

/** Whether a point lies inside a hole already cut in the given door leaf of the given coach. */
export function isPointInsideTrainGlassCut(
  train: any,
  coach: number,
  leaf: number,
  coachOrigin: { x: number; y: number },
  point: { x: number; y: number; z: number },
): boolean {
  const localX = point.x - coachOrigin.x;
  const localY = point.y - coachOrigin.y;
  const localZ = point.z - train.z - leaf * train.open * TRAIN_DOOR_LEAF_TRAVEL;
  for (const cut of train.cuts) {
    if (cut.coach !== coach || cut.leaf !== leaf) continue;
    const cutPosition = cut.pos;
    if (Math.abs(cutPosition.z - localZ) > 0.166) continue;
    const holeRadius = getGlassHoleRadius(cut.gap);
    const passRadius = holeRadius - 0.39 * Math.min(holeRadius, 0.135);
    if ((cutPosition.x - localX) ** 2 + (cutPosition.y - localY) ** 2 + (cutPosition.z - localZ) ** 2 < passRadius * passRadius)
      return true;
  }
  return false;
}

export const STATION_PROP_IMPACT_OVERRIDES = new Map([
  ['trashbag_0', 'soft'],
  ['old_tyre_0', 'soft'],
  ['rubber_boots_1', 'soft'],
  ['vintage_suitcase_0', 'soft'],
  ['wooden_ladder_0', 'wood'],
]);
export const footstepSurfaceCache = new WeakMap<object, any>();
export const trainGlassHitDetailCache = new WeakMap<object, any>();
export const FOOTSTEP_PROBE_DIRECTION = { x: 0, y: -1, z: 0 };

/** Impact response override for a few station props that are tagged metal but are soft or wooden. */
export function getStationPropImpactOverride(prop: any): string | undefined {
  return prop.style === 16 && prop.kind === 'metal' ? STATION_PROP_IMPACT_OVERRIDES.get(prop.name) : undefined;
}

/** Surface type used for the impact effect of a hit. */
export function getHitImpactSurface(hit: any): any {
  return hit.response && !hit.window && !hit.hazard && !hit.movingTrain ? hit.response : hit.material;
}

/**
 * For a hit on the moving train's glass, adds how much of the glass around it was already gone
 * (`lip`, `missing`, `spent`). The result is cached per hit.
 */
export function describeTrainGlassHit(hit: any, train: any): any {
  if (!hit.movingTrain || hit.material !== 'glass' || !hit.dir) return hit;
  if (trainGlassHitDetailCache.has(hit)) return trainGlassHitDetailCache.get(hit);
  const shot = train?.shots?.findLast((candidate: any) => candidate.dir === hit.dir && candidate.material === 'glass');
  if (!shot) return hit;
  const holeRadius = getGlassHoleRadius(shot.gap);
  let overlap = 0;
  for (const earlier of train.shots) {
    if (earlier === shot) break;
    if (earlier.material !== 'glass' || earlier.leaf !== shot.leaf) continue;
    const earlierPosition = earlier.pos;
    const shotPosition = shot.pos;
    const distanceSquared =
      (earlierPosition.x - shotPosition.x) ** 2 +
      (earlierPosition.y - shotPosition.y) ** 2 +
      (earlierPosition.z - shotPosition.z) ** 2;
    if (!(distanceSquared > 0.036)) overlap = Math.max(overlap, getGlassHoleRadius(earlier.gap) - Math.sqrt(distanceSquared));
  }
  const detailed = { ...hit, lip: holeRadius, missing: Math.min(0.99, overlap / holeRadius), spent: overlap > 0.82 * holeRadius };
  trainGlassHitDetailCache.set(hit, detailed);
  return detailed;
}

/** Footstep surface: gravel counts as water when a puddle lies just under the foot. Cached per event. */
export function resolveFootstepSurface(world: any, footEvent: any): any {
  if (
    footEvent.material !== 'gravel' ||
    !footEvent.pos ||
    !world?.raycast ||
    (footEvent.type !== 'step' && footEvent.type !== 'land')
  )
    return footEvent.material;
  if (footstepSurfaceCache.has(footEvent)) return footstepSurfaceCache.get(footEvent);
  const { x, y, z } = footEvent.pos;
  const ground = world.raycast({ x: x, y: y + 0.147, z: z }, FOOTSTEP_PROBE_DIRECTION, 0.267);
  const surface = ground?.material === 'water' && ground.normal?.y > 0.68 ? 'water' : footEvent.material;
  footstepSurfaceCache.set(footEvent, surface);
  return surface;
}

/** Arcade-mode intensity, rising from 0 at wave 5 to 1 at wave 21 (each wave fades in over six seconds). */
export function getArcadeWaveIntensity(game: any): number {
  if (game?.hud?.mode !== 'arcade') return 0;
  const elapsed = Math.max(0, game.time - (game.arcade?.started ?? 0));
  const waveProgress = (game.hud.wave || 0) - 1 + Math.min(1, elapsed / 6);
  return Math.min(1, Math.max(0, (waveProgress - 4) / 16));
}

/** `[wave, delay, x, z]`: station lights that go out as the arcade waves advance. */
export const STATION_BLACKOUT_SCHEDULE = [
  [3, 1.21, -5.6, -27.2],
  [4, 2.46, 12.2, 5.2],
  [5, 4.12, -11.8, 17],
  [6, 1.91, -1.5, 4.9],
  [7, 1.84, 5.6, 27.2],
  [8, 3.13, -5.6, 13.6],
  [9, 1.63, -17.4, -12.5],
  [10, 4.07, 5.6, -13.6],
  [10, 4.51, 12.2, -5.7],
  [11, 1.74, -2.3, 17.1],
  [12, 3.16, -5.6, -13.6],
  [13, 1.76, -11.8, -17],
  [14, 2.33, -17.4, 12.5],
  [15, 3.18, 5.6, 13.6],
  [15, 3.54, 5.6, 6.8],
  [16, 2.11, -17.5, -4.8],
  [17, 2.86, -5.6, 20.4],
  [19, 3.46, -5.6, 0],
  [20, 2.75, 5.6, 0],
];

/** Matches the blackout schedule to the station's light fixtures by position. */
export function matchBlackoutScheduleToFixtures(fixtures: any[]): { wave: number; delay: number; fixture: any }[] {
  const schedule = [];
  for (const [wave, delay, x, z] of STATION_BLACKOUT_SCHEDULE) {
    const fixture = fixtures.find((candidate) => Math.abs(candidate.p[0] - x) < 0.18 && Math.abs(candidate.p[2] - z) < 0.18);
    if (fixture) schedule.push({ wave: wave, delay: delay, fixture: fixture });
  }
  return schedule;
}

/** Light attenuation for a 0..1 darkness value, in steps of 1/32 stop. */
export function getDarknessAttenuation(darkness: number): number {
  const eased = darkness * darkness * (3 - 2 * darkness);
  return 2 ** -(Math.round(eased * 4.86 * 32) / 32);
}

/** Source radius of a station light, guessed from its style and colour. */
export function guessStationLightSourceRadius(light: any): number {
  const [red, green, blue] = light.rgb;
  if (light.style === 3 || (green > red * 1.3 && blue < green * 0.85)) return 1;
  if (light.style === 2 && red > green * 4) return 2.92;
  if (blue > red * 0.84) return 0.009;
  if (light.p[1] > 2.5 && red > green * 1.41) return 0.32;
  if (red > green * 1.84) return 1.53;
  return 0.324;
}

/** Pairs every "fire" mark of the station with the fire light (style 3) just above it. */
export function pairStationFiresWithLights({ lights, marks }: { lights: any[]; marks?: any[] }): { source: number; mark: any; light: any; wind?: number; gain?: number }[] {
  const usedLights = new Set<number>();
  const sites = [];
  for (const mark of marks || []) {
    if (mark.kind !== 'fire') continue;
    const [markX, markY, markZ] = mark.p;
    const lightIndex = lights.findIndex(
      ({ style, p: position }) =>
        style === 3 &&
        Math.hypot(position[0] - markX, position[2] - markZ) < 0.32 &&
        position[1] > markY &&
        position[1] < markY + 1.4,
    );
    if (lightIndex < 0 || usedLights.has(lightIndex)) throw Error(t('Unpaired station fire at {position}', { position: String(mark.p) }));
    usedLights.add(lightIndex);
    sites.push({ source: lightIndex, mark: mark, light: lights[lightIndex] });
  }
  return sites;
}

/** Source radius of a named light type. */
export function getNamedLightSourceRadius(light: any): number {
  if (['strip', 'flicker', 'quartz', 'glint'].includes(light.name)) return 0.009;
  if (light.name === 'alarm') return 2.92;
  if (light.name === 'lightbox') return 0.052;
  if (light.name === 'bulb') return 0.324;
  if (light.name === 'worklight') return 0.42;
  return 1;
}

export const MAX_STATION_FIRES = 6;
export const clampFireUnit = (value: number): number => Math.max(0, Math.min(1, value));
export const squareFireValue = (value: number): number => value * value;

/** Draught that the passing train puts on a fire at (x, z): strongest just ahead of its nose and beside it. */
export function getTrainDraughtOnFire(x: number, z: number, train?: any): number {
  if (!train?.active || !(train.speed > 0)) return 0;
  const alongTrain = z - train.z;
  const aheadOfNose = alongTrain - MOVING_TRAIN_HULL_HALF_LENGTH;
  const behindTail = Math.max(0, -alongTrain - MOVING_TRAIN_HULL_HALF_LENGTH);
  const bowWave = Math.exp(-squareFireValue((aheadOfNose - 2.8) / 6.7));
  const slipstream = Math.exp(-squareFireValue(behindTail / 9.3)) * clampFireUnit((6.8 - aheadOfNose) / 6.8);
  return clampFireUnit(train.speed / 24) * Math.exp(-squareFireValue((x - MOVING_TRAIN_TRACK_X) / 5.7)) * (0.74 * bowWave + 0.45 * slipstream);
}

/** Brightness flicker of a fire: three sine layers seeded per light, pushed harder by wind. */
export function getFireFlickerGain(lightIndex: number, time: number, wind: number): number {
  const phase = lightIndex * 1.618034;
  const slow = Math.sin(time * 5.79 + phase + 0.6 * Math.sin(time * 1.82 - lightIndex));
  const medium = Math.sin(time * 13.53 + phase * 3.48);
  const fast = Math.sin(time * 27.3 - phase * 1.41);
  return 0.994 + 0.184 * slow + 0.102 * medium + 0.053 * fast + wind * (0.245 + 0.162 * medium);
}

/** The station's fires: steps their flicker 36 times a second and packs them for the renderer. */
export class StationFireSet {
  list: { source: number; mark: any; light: any; wind?: number; gain?: number }[];
  /** Brightness multiplier per station light, indexed like `lights`. */
  gain: Float32Array;
  tick: number;

  constructor(station: { lights: any[]; marks?: any[] }) {
    this.list = pairStationFiresWithLights(station);
    if (this.list.length > MAX_STATION_FIRES) throw Error(t('Too many combustion sites in station'));
    this.gain = new Float32Array(station.lights.length).fill(1);
    this.tick = -1;
  }

  /**
   * Writes eight floats per fire into `target` from `offset`. Returns false when nothing changed since
   * the last call. With `animate` off the fires hold steady.
   */
  update(time: number, train: any, target: Float32Array, offset: number, animate: boolean = true): boolean {
    const tick = animate ? Math.floor(time * 36) : -2;
    if (tick === this.tick) return false;
    this.tick = tick;
    for (const site of this.list) {
      const { mark, source } = site;
      const [x, y, z] = mark.p;
      const wind = (site.wind = animate ? getTrainDraughtOnFire(x, z, train) : 0);
      const gain = (site.gain = animate ? getFireFlickerGain(source, tick / 36, wind) : 1);
      this.gain[source] = gain;
      target.set([x, y, z, mark.data[0], gain, wind, source, site.light.size], offset);
      offset += 8;
    }
    return true;
  }
}
