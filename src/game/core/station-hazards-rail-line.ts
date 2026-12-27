import { addScaledPoint3, clampSim, clonePoint3, createSimRandom, prepareBoxCollider, raisePoint3, raycastBoxCollider, smoothstepUnit } from './sim-math-box-colliders';
import { damageEnemy } from './enemy-hit-zones-ballistics';
import { MOVING_TRAIN_HULL_HALF_LENGTH, MOVING_TRAIN_TRACK_X, STATION_PANEL_POSITIONS, STATION_SIDE_Z_PAIRS_B3, STATION_WALL_LEAK_X, STATION_WALL_WATER_LEAKS, TRAIN_ARRIVAL_DURATION, TRAIN_AWAY_Z, TRAIN_BRAKING_DECELERATION, TRAIN_COACH_HALF_WIDTH, TRAIN_DOOR_LEAF_TRAVEL, TRAIN_DOOR_OPEN_DELAY, TRAIN_DOOR_OPEN_DURATION, TRAIN_DOOR_Z_OFFSETS, TRAIN_FLOOR_Y, TRAIN_OPENING_UNLOAD_COUNTS, TRAIN_STOP_Z, TRAIN_UNLOAD_DURATION, addTrainGlassHole, getTrainDoorRattleOffset, setTrainBrakingState } from './train-glass-station-fire';
import { STATION_LOOSE_PROPS } from './station-layout-collision';
import { StationDebrisField } from './station-debris-physics';
import { refineTrainHullHit } from './train-hull-window-trace';

export const isCeilingPanelFalling = (source: any): boolean => source.fall > 0 && source.fall < 1;

export const clampHazardUnit = (value: number): number => clampSim(value, 0, 1);

/** Delay in seconds between a hazard being armed and it going off, by kind. */
export const HAZARD_ARM_DELAYS: Record<string, number> = { fuel: 0.185, panel: 0.95, water: 0, arc: 0 };

export const planarDistanceSquared = (a: any, b: any): number => (a.x - b.x) ** 2 + (a.z - b.z) ** 2;

export const hurtPlayerFromHazard = (sim: any, source: any, damage: number): void => {
  if (sim.options.mode !== 'explore') sim.player.hurt(sim, { ...source, id: 0 }, damage);
};

/** Damages and pushes every enemy, and the player, within `radius` of an exploding hazard. */
export function applyHazardBlast(sim: any, source: any, radius: number, enemyDamage: number, playerDamage: number): void {
  const center = source.kind === 'panel' ? { x: source.x, y: 0.36, z: source.z } : clonePoint3(source);
  const blast = (body: any, isPlayer: boolean): void => {
    const target = raisePoint3(body, body.crawl > 0.5 ? 0.33 : 0.85);
    const dx = target.x - center.x;
    const dy = target.y - center.y;
    const dz = target.z - center.z;
    const distance = Math.hypot(dx, dy, dz);
    if (distance >= radius) return;
    const inverse = 1 / Math.max(0.001, distance);
    const dir = { x: dx * inverse, y: dy * inverse, z: dz * inverse };
    if (distance > 1 && !sim.nav.clear(addScaledPoint3(center, dir, 0.84), target)) return;
    const falloff = 1 - (distance / radius) ** 2;
    if (isPlayer) {
      hurtPlayerFromHazard(sim, center, Math.max(1, Math.round(playerDamage * falloff)));
      sim.line.shake = Math.max(sim.line.shake, falloff * 0.75);
      return;
    }
    damageEnemy(sim, body, 'explosion', 'gut', target, dir, enemyDamage * falloff, { environment: 'explosion' });
    body.pushX += dir.x * falloff * 4.8;
    body.pushZ += dir.z * falloff * 4.8;
  };
  for (const enemy of sim.enemies) if (enemy.death < 0 && !enemy.surge) blast(enemy, false);
  blast(sim.player, true);
}

/** Environmental hazards of the station: water leaks, electrical arcs, fuel fires, falling ceiling panels. */
export class StationHazards {
  sources: any[] = [];
  lowest = Infinity;
  panels: any[] = [];
  leaks: any[] = [];
  arcs: any[] = [];
  fuel: any[] = [];
  active: any[] = [];
  next = Infinity;
  interval = 0;
  shake = 0;
  revision = 0;
  outage = 0;
  overloadUntil = 0;
  declare random: () => number;
  declare pending: any;
  declare collapse: any;

  constructor(sim: any) {
    this.random = createSimRandom(sim.options.seed ^ 15010);
    if (!sim.world.eastLine) return;
    const addSource = (
      kind: string,
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      d: number,
      floor = 0,
      yaw = 0,
    ): any => {
      const id = this.sources.length;
      const bounds = prepareBoxCollider({ x: x, z: z, w: w, d: d, yaw: yaw, minY: y - h / 2, maxY: y + h / 2, material: 'metal' });
      const source = {
        x: x,
        y: y,
        z: z,
        id: id,
        key: kind + id,
        kind: kind,
        floor: floor,
        bounds: bounds,
        yaw: yaw,
        w: w,
        h: h,
        d: d,
        begin: Infinity,
        age: -Infinity,
        fired: false,
        radius: 0,
        power: 0,
        fall: 0,
        dx: x,
        dz: z,
        seed: this.random(),
        live: false,
      };
      if (kind !== 'fuel') this.lowest = Math.min(this.lowest, (bounds as any).minY);
      this.sources.push(source);
      return source;
    };
    for (const [side, z] of STATION_WALL_WATER_LEAKS) {
      const leak = addSource('water', side * STATION_WALL_LEAK_X, 2.36, z, 0.503, 0.53, 0.54);
      leak.dx -= side * 1.97;
      leak.dz += 0.58;
      this.leaks.push(leak);
    }
    for (const [side, z] of STATION_SIDE_Z_PAIRS_B3) {
      const arc = addSource('arc', side * 9.161, 2.42, z, 0.352, 0.69, 0.53);
      arc.dx -= side * 1.64;
      this.arcs.push(arc);
    }
    for (const [propKind, x, z, w, d, h, yaw, floor] of STATION_LOOSE_PROPS)
      if (propKind === 'drums' || propKind === 'generator')
        this.fuel.push(addSource('fuel', x, floor + h * 0.51, z, w, h, d, floor, yaw));
    for (const [x, y, z] of STATION_PANEL_POSITIONS) this.panels.push(addSource('panel', x, y, z, 2.22, 0.255, 2.99));
  }

  /** Picks the not-yet-live source nearest the player, at least `minDistance` away. */
  choose(sim: any, pool: any[], minDistance = 0): any {
    let chosen;
    let best = Infinity;
    for (const source of pool) {
      if (source.live) continue;
      const distSq = planarDistanceSquared(source, sim.player);
      if (distSq >= minDistance * minDistance && distSq < best) {
        chosen = source;
        best = distSq;
      }
    }
    return chosen;
  }

  wave(sim: any, wave: number, isTrainWave: boolean): void {
    if (isTrainWave) this.overloadUntil = sim.time + 11;
    if (wave < 2) return;
    const pool = isTrainWave || wave % 5 === 1 ? this.leaks : wave % 5 === 3 ? this.arcs : null;
    if (pool) {
      this.pending = this.choose(sim, pool);
      this.next = sim.time + (isTrainWave ? 7.34 : 3 + this.random() * 3);
    }
    if (wave % 5 === 4 || wave % 5 === 2 || isTrainWave) this.collapse = this.choose(sim, this.panels, 2.5);
  }

  /** Called while the train front sweeps from `fromZ` to `toZ`: drops the queued panel, shakes the player. */
  wake(sim: any, fromZ: number, toZ: number, speedFactor: number): void {
    if (!this.collapse && sim.options.mode === 'explore' && fromZ <= -35 && toZ > -35) {
      this.collapse = this.choose(sim, this.panels, 2.5);
      this.scheduleExplore(sim);
    }
    const panel = this.collapse;
    if (panel && panel.z > fromZ && panel.z <= toZ) {
      this.arm(sim, panel, false);
      this.collapse = null;
    }
    if (fromZ < sim.player.z && toZ >= sim.player.z) {
      const closeness = clampHazardUnit(1 - Math.abs(sim.player.x - 2) / 15);
      sim.line.shake = Math.max(sim.line.shake, closeness * speedFactor * 0.71);
    }
  }

  scheduleExplore(sim: any): void {
    this.pending = this.choose(sim, this.leaks) || this.choose(sim, this.arcs);
    this.next = sim.time + 1.7;
  }

  surge(sim: any): void {
    this.overloadUntil = sim.time + 6.38;
    this.arm(sim, this.choose(sim, this.arcs), false);
    this.arm(sim, this.choose(sim, this.fuel, 6.75), false);
    this.arm(sim, this.choose(sim, this.panels, 3.8), false);
  }

  arm(sim: any, source: any, manual: boolean): void {
    if (!source || source.live) return;
    source.live = true;
    source.begin = sim.time + (manual && source.kind === 'panel' ? 0.26 : HAZARD_ARM_DELAYS[source.kind]);
    source.age = sim.time - source.begin;
    this.active.push(source);
    this.revision++;
    sim.emit('rupture', { source: source.id, kind: source.kind, pos: clonePoint3(source), manual: manual });
  }

  trigger(sim: any, source: any): void {
    const kind = source.kind;
    source.fired = true;
    const pos = clonePoint3(source);
    if (kind === 'panel') {
      pos.y = 0.187;
      applyHazardBlast(sim, source, 2.04, 420, 33);
      const shake = 0.66 / (1 + planarDistanceSquared(pos, sim.player) * 0.027);
      sim.line.shake = Math.max(sim.line.shake, shake);
    }
    if (kind === 'fuel') {
      applyHazardBlast(sim, source, 4.35, 410, 58);
      const shake = 1 / (1 + planarDistanceSquared(pos, sim.player) * 0.019);
      sim.line.shake = Math.max(sim.line.shake, shake);
    }
    if (kind === 'arc') this.overloadUntil = Math.max(this.overloadUntil, sim.time + 2.2);
    sim.emit('failure', { source: source.id, kind: kind, pos: pos });
    this.revision++;
  }

  tick(sim: any, dt: number): void {
    if (sim.time >= this.next) {
      this.arm(sim, this.pending, false);
      this.next = Infinity;
    }
    this.outage =
      this.overloadUntil > sim.time
        ? 1
        : Math.min(
            0.23,
            this.arcs.reduce((sum: number, arc: any) => sum + (arc.fired ? 0.06 : 0), 0),
          );
    for (const source of this.active) {
      const age = (source.age = sim.time - source.begin);
      if (
        !(
          age < 0 ||
          (source.kind === 'panel' && (source.fall = clampHazardUnit(age / Math.sqrt((source.y - 0.14) / 4.905))) < 1)
        )
      ) {
        if (!source.fired) this.trigger(sim, source);
        if (source.kind === 'water') {
          source.radius = Math.min(6.15, Math.sqrt(age * 1.74));
          source.power = 0.17 + 0.83 * Math.exp(-age * 0.039);
          if ((source.dx - sim.player.x) ** 2 + (source.dz - sim.player.z) ** 2 < 2.91)
            sim.line.wet = Math.max(sim.line.wet, source.power);
        } else if (source.kind === 'fuel') {
          source.radius = 1.18 + 2.58 * smoothstepUnit(clampHazardUnit(age / 15));
          source.power = (1 - smoothstepUnit(clampHazardUnit((age - 20) / 27))) * (0.92 + 0.08 * Math.cos(12 * age));
          source.dx = source.x - Math.sign(source.x) * (source.radius - 1.18) * 0.31;
          source.dz = source.z + (source.radius - 1.18) * (source.seed > 0.5 ? 0.69 : -0.69);
        } else if (source.kind === 'arc') {
          source.radius = 1.32;
          source.power =
            Math.max(0, 1 - age / 13) * clampHazardUnit(1.9 * Math.sin(age * 11.5 + 0.4) + Math.cos(age * 7.2));
          if (age < 9)
            for (const leak of this.leaks)
              if (leak.fired && (source.dx - leak.dx) ** 2 + (source.dz - leak.dz) ** 2 < leak.radius ** 2) {
                leak.charged = Math.max(0, 1 - age / 9);
                leak.sparkUntil = source.begin + 9;
              }
        }
        if (source.sparkUntil < sim.time) source.charged = 0;
      }
    }
    this.interval -= dt;
  }

  /** Periodic contact damage: flares igniting fuel, then fire, arcs and electrified water hurting bodies. */
  resolve(sim: any): void {
    if (!(this.interval > 0)) {
      this.interval = 0.261;
      for (const flare of sim.flares)
        if (flare.brightness > 0.38)
          for (const fuel of this.fuel)
            if (!fuel.live && Math.abs(flare.y - fuel.y) < 1.36 && planarDistanceSquared(fuel, flare) < 1.59)
              this.arm(sim, fuel, true);
      for (const source of this.active) {
        const electric = source.charged > 0 || (source.kind === 'arc' && source.power > 0.35);
        const burning = source.kind === 'fuel' && source.power > 0.12 && source.age > 0.26;
        if (!electric && !burning) continue;
        const touch = (body: any, isPlayer: boolean): void => {
          const dx = body.x - source.dx;
          const dz = body.z - source.dz;
          if (
            !(
              Math.abs(body.y - source.floor) > 0.59 ||
              dx * dx + dz * dz > source.radius ** 2 * (burning ? 0.76 * source.power : 0.86)
            )
          ) {
            if (isPlayer) hurtPlayerFromHazard(sim, source, burning ? 6 : 8);
            else {
              const pos = raisePoint3(body, body.crawl > 0.5 ? 0.29 : 0.66);
              const dir = { x: dx / source.radius, y: 0.21, z: dz / source.radius };
              damageEnemy(sim, body, burning ? 'fire' : 'arc', 'gut', pos, dir, burning ? 43 : 67, {
                environment: burning ? 'fire' : 'environment',
              });
              if (electric) sim.emit('shock', { id: body.id, pos: pos });
            }
          }
        };
        for (const enemy of sim.enemies) if (enemy.death < 0 && !enemy.surge) touch(enemy, false);
        touch(sim.player, true);
      }
    }
  }

  /** Ray test against the solid hazard fixtures (not fuel props, not fallen panels). */
  trace(origin: any, dir: any, maxDistance: number): any {
    if (origin.y + Math.max(0, dir.y) * maxDistance < this.lowest - 1e-6 && !this.panels.some(isCeilingPanelFalling)) return null;
    let nearest = null;
    for (const source of this.sources) {
      if (source.kind === 'fuel' || (source.kind === 'panel' && source.fall >= 1)) continue;
      const bounds = source.bounds;
      if (source.kind === 'panel' && source.fall > 0) {
        bounds.minY = source.y * (1 - source.fall ** 2) - source.h / 2;
        bounds.maxY = bounds.minY + source.h;
      }
      const hit = raycastBoxCollider(bounds, origin, dir, maxDistance);
      if (hit) {
        maxDistance = hit.distance;
        nearest = { ...hit, pos: addScaledPoint3(origin, dir, maxDistance), hazard: source.key };
      }
    }
    return nearest;
  }

  /** A bullet hit something: arm the hazard it struck, or a fuel prop at the hit position. */
  impact(sim: any, hit: any): void {
    if (hit.hazard) {
      this.arm(
        sim,
        this.sources.find((source: any) => source.key === hit.hazard),
        true,
      );
      return;
    }
    if (!hit.pos) return;
    const { x: hitX, y: hitY, z: hitZ } = hit.pos;
    for (const fuel of this.fuel) {
      const bounds = fuel.bounds;
      if (fuel.live || hitY < bounds.minY - 0.04 || hitY > bounds.maxY + 0.04) continue;
      const dx = hitX - bounds.x;
      const dz = hitZ - bounds.z;
      if (
        Math.abs(dx * bounds.c - dz * bounds.s) < bounds.w2 + 0.04 &&
        Math.abs(dx * bounds.s + dz * bounds.c) < bounds.d2 + 0.047
      ) {
        this.arm(sim, fuel, true);
        return;
      }
    }
  }
}

/** Maximum number of bullet marks remembered on the moving train. */
export const MAX_TRAIN_SHOT_MARKS = 64;

export const clampRailUnit = (value: number): number => clampSim(value, 0, 1);

/** Phase timeline (name, seconds) of the train that brings the assault every fifth wave. */
export const ASSAULT_TRAIN_PHASES: [string, number][] = [
  ['warning', 4],
  ['arrival', 6],
  ['assault', 60],
  ['depart', 5],
];

/** Phase timeline of the opening train that unloads the first wave. */
export const OPENING_TRAIN_PHASES: [string, number][] = [
  ['arrival', TRAIN_ARRIVAL_DURATION],
  ['unload', TRAIN_UNLOAD_DURATION],
  ['depart', 5],
];

/** Phase timeline of a train that passes through without stopping. */
export const EXPRESS_TRAIN_PHASES: [string, number][] = [
  ['warning', 5],
  ['express', 7],
];

export const smoothRailRamp = (value: number): number => smoothstepUnit(clampRailUnit(value));

/** Speed of a through train, in metres per second. */
export const EXPRESS_TRAIN_SPEED = 30.4;

export const ASSAULT_TRAIN_APPROACH_SPEED_FACTOR = 6;

/** Preferred train door for each disembarking enemy, by spawn order. */
export const DISEMBARK_DOOR_ORDER: number[] = [...TRAIN_OPENING_UNLOAD_COUNTS, 5, 4, 3, 5, 6, 3, 4, 5, 3, 1, 4, 6, 5];

/** X coordinate of the train side that faces the platform. */
export const TRAIN_PLATFORM_SIDE_X = MOVING_TRAIN_TRACK_X + TRAIN_COACH_HALF_WIDTH;

export const trainSpeedFactor = (speed: number): number => Math.min(1, speed / 24);

/** The east rail line: train schedule and motion, door spawns, crushing, bullet marks and hazards. */
export class RailLine {
  phase = 'idle';
  last = false;
  opening = false;
  assault = false;
  remaining = 0;
  bonus = 1;
  open = 0;
  z = TRAIN_AWAY_Z;
  speed = 0;
  shake = 0;
  rumble = 0;
  rush = 0;
  surge = 0;
  alarm = 0;
  wet = 0;
  active = false;
  start = Infinity;
  schedule = Infinity;
  elapsed = 0;
  running = false;
  shots: any[] = [];
  cuts: any[] = [];
  declare enabled: boolean;
  declare damage: StationHazards;
  declare rng: () => number;
  declare debris: any;
  declare hull: any;
  declare inside: any;
  declare ready: Float64Array;
  declare clock: number;
  declare crossed: boolean;

  constructor(sim: any) {
    this.enabled = !!sim.world.eastLine;
    this.damage = new StationHazards(sim);
    this.rng = createSimRandom(sim.options.seed ^ 10536);
    if (this.enabled) {
      this.debris = new StationDebrisField(sim.nav);
      sim.nav.floods = this.damage.leaks;
      if (sim.options.mode === 'explore') this.schedule = 10;
      this.hull = sim.nav.rail(
        prepareBoxCollider({ x: MOVING_TRAIN_TRACK_X, z: TRAIN_AWAY_Z, w: TRAIN_COACH_HALF_WIDTH * 2, d: MOVING_TRAIN_HULL_HALF_LENGTH * 2, material: 'metal', minY: -0.883, maxY: 2.52, shot: false }),
      );
      this.inside = prepareBoxCollider({ ...this.hull, w: 0.25 });
      this.hull.trace = (origin: any, dir: any, maxDistance: number) => this.trace(origin, dir, maxDistance);
      this.ready = new Float64Array(TRAIN_DOOR_Z_OFFSETS.length * 2);
    }
  }

  /** Starts a wave; returns true when it is a train assault wave. */
  begin(sim: any, wave: number): boolean {
    const isAssaultWave = !!(sim.arcade && wave > 0 && wave % 5 === 0);
    this.last = isAssaultWave;
    const isOpeningWave = this.enabled && !!sim.arcade && wave === 1;
    if (isAssaultWave || isOpeningWave) {
      this.schedule = Infinity;
      this.run(sim, isAssaultWave, isOpeningWave);
    } else if (this.enabled && [2, 4].includes(wave % 5)) {
      this.schedule = sim.time + 2.4 + this.rng() * 4.7;
    }
    if (this.enabled) this.damage.wave(sim, wave, isAssaultWave);
    return isAssaultWave;
  }

  run(sim: any, isAssault: boolean, isOpening = false): void {
    this.opening = isOpening;
    this.start = sim.time;
    this.last = isAssault;
    this.running = true;
    this.phase = 'idle';
    this.crossed = false;
    this.shots.length = 0;
    this.cuts.length = 0;
    this.ready?.fill(0);
    this.tick(sim, 0);
  }

  tick(sim: any, dt: number): void {
    const now = sim.time;
    this.clock = now;
    this.shake *= Math.exp(-6 * dt);
    if (this.enabled) {
      this.damage.tick(sim, dt);
      if (!this.running && now >= this.schedule) {
        this.schedule = sim.options.mode === 'explore' ? now + 49 + this.rng() * 20 : Infinity;
        this.run(sim, false);
        return;
      }
      this.wet *= Math.exp(-0.29 * dt);
    }
    if (!this.running) return;
    let phaseTime = now - this.start;
    const previousPhase = this.phase;
    this.phase = 'passed';
    this.remaining = 0;
    for (const [phaseName, phaseDuration] of this.last ? ASSAULT_TRAIN_PHASES : this.opening ? OPENING_TRAIN_PHASES : EXPRESS_TRAIN_PHASES) {
      if (phaseTime < phaseDuration - 1e-8) {
        this.phase = phaseName;
        this.remaining = phaseDuration - phaseTime;
        break;
      }
      phaseTime -= phaseDuration;
    }
    this.elapsed = Math.max(0, phaseTime);
    const phase = this.phase;
    this.assault = phase === 'assault';
    this.bonus = this.assault ? 1 + Math.min(3, Math.floor((this.elapsed + 1e-8) / 15)) : 1;
    if (phase !== previousPhase) {
      const platformGap = Math.abs(sim.player.x - MOVING_TRAIN_TRACK_X) - TRAIN_COACH_HALF_WIDTH;
      sim.emit('rail', { phase: phase, last: this.last, opening: this.opening, platformGap: platformGap });
      if (phase === 'depart' && this.enabled) {
        this.shake = this.opening ? 0.215 : 0.77;
        if (this.last) this.damage.surge(sim);
      }
      if (this.assault || phase === 'unload') this.shake = 0.315;
    }
    if (!this.enabled) return;
    const previousZ = this.z;
    const sinceStart = now - this.start;
    this.open = 0;
    this.alarm = 0;
    this.surge = 0;
    if (phase === 'warning') {
      this.speed = this.last ? TRAIN_BRAKING_DECELERATION * ASSAULT_TRAIN_APPROACH_SPEED_FACTOR : EXPRESS_TRAIN_SPEED;
      this.z = (this.last ? -87 : -106) - this.remaining * this.speed;
      this.alarm = 1;
    } else if (phase === 'express') {
      this.z = -106 + this.elapsed * EXPRESS_TRAIN_SPEED;
      this.speed = EXPRESS_TRAIN_SPEED;
      this.alarm = smoothRailRamp((2.85 - this.elapsed) * 1.6);
    } else if (phase === 'arrival') {
      setTrainBrakingState(this, this.remaining);
      this.alarm = smoothRailRamp(this.remaining * 0.8);
      if (this.last) this.open = smoothRailRamp((0.58 - this.remaining) * 1.35);
    } else if (phase === 'unload') {
      this.z = TRAIN_STOP_Z;
      this.speed = 0;
      this.open = smoothRailRamp((this.elapsed - TRAIN_DOOR_OPEN_DELAY) / TRAIN_DOOR_OPEN_DURATION);
      this.alarm = smoothRailRamp((1.66 - this.remaining) * 1.6);
    } else if (this.assault) {
      this.z = TRAIN_STOP_Z;
      this.speed = 0;
      this.open = smoothRailRamp((this.elapsed + 0.58) * 1.35);
      this.alarm = smoothRailRamp(4 - this.remaining);
    } else if ((this.last || this.opening) && sinceStart < (this.last ? 70 : TRAIN_ARRIVAL_DURATION + TRAIN_UNLOAD_DURATION) + 7.5) {
      const departTime = sinceStart - (this.last ? 70 : TRAIN_ARRIVAL_DURATION + TRAIN_UNLOAD_DURATION);
      this.open = 1 - smoothRailRamp(departTime * 1.8);
      if (this.last) this.surge = Math.exp(-Math.max(0, departTime) * 1.65);
      const rollTime = Math.max(0, departTime - 0.56);
      this.speed = 6.1 * rollTime;
      this.z = TRAIN_STOP_Z + 0.5 * rollTime * this.speed;
    } else {
      this.z = TRAIN_AWAY_Z;
      this.opening = false;
      this.running = false;
      this.speed = 0;
    }
    const hull = this.hull;
    this.active = this.running && Math.abs(this.z) < 108;
    const wasBlocking = hull.move;
    hull.move = this.active && Math.abs(this.z) < 78;
    hull.z = this.inside.z = this.z;
    hull.open = this.open;
    hull.closing = phase === 'depart';
    const player = sim.player;
    const gapZ = Math.max(0, Math.abs(player.z - this.z) - MOVING_TRAIN_HULL_HALF_LENGTH);
    const distance = Math.hypot(player.x - MOVING_TRAIN_TRACK_X, gapZ);
    const speedFactor = trainSpeedFactor(this.speed);
    this.rumble = (Math.min(1, speedFactor * 1.25) * 9) / (9 + distance);
    this.rush =
      speedFactor * clampRailUnit((10 - Math.abs(player.x - MOVING_TRAIN_TRACK_X)) * 0.12) * clampRailUnit((11 - gapZ) * 0.16);
    if (this.speed > 0 && this.active && dt > 0) {
      if (
        (phase === 'arrival' || phase === 'express') &&
        !this.crossed &&
        previousZ + MOVING_TRAIN_HULL_HALF_LENGTH < player.z &&
        this.z + MOVING_TRAIN_HULL_HALF_LENGTH >= player.z &&
        dt <= 0.25
      ) {
        this.crossed = true;
        sim.emit('passby', { strength: this.rush });
      }
      this.debris.slipstream(sim, previousZ + MOVING_TRAIN_HULL_HALF_LENGTH, this.z + MOVING_TRAIN_HULL_HALF_LENGTH, speedFactor);
      this.damage.wake(sim, previousZ + MOVING_TRAIN_HULL_HALF_LENGTH, this.z + MOVING_TRAIN_HULL_HALF_LENGTH, speedFactor);
      if (hull.move) this.sweep(sim, previousZ + MOVING_TRAIN_HULL_HALF_LENGTH, this.z + MOVING_TRAIN_HULL_HALF_LENGTH);
    }
    if (
      this.phase !== previousPhase ||
      wasBlocking !== hull.move ||
      (hull.move && this.speed === 0 && sim.nav.railKey !== Math.floor(this.z * 2))
    )
      sim.nav.guide(sim.nav.destination ?? player);
  }

  /** Runs over everything on the track between the train front's previous and current position. */
  sweep(sim: any, fromZ: number, toZ: number): void {
    const onTrack = (body: any, radius: number): boolean =>
      body.y < 2.46 && Math.abs(body.x - MOVING_TRAIN_TRACK_X) < TRAIN_COACH_HALF_WIDTH + radius && body.z + radius >= fromZ - 0.075 && body.z - radius <= toZ;
    for (const enemy of sim.enemies) {
      if (enemy.death >= 0 || !onTrack(enemy, 0.254) || enemy.surge) continue;
      const pos = raisePoint3(enemy, enemy.crawl > 0.5 ? 0.34 : 0.85);
      const dir = { x: (enemy.x - MOVING_TRAIN_TRACK_X) * 0.28, y: 0.179, z: 0.925 };
      enemy.entry = null;
      damageEnemy(sim, enemy, 'train', 'gut', pos, dir, 4096, { environment: 'train' });
      enemy.pushZ = Math.max(enemy.pushZ, this.speed * 0.78);
      sim.emit('crush', { id: enemy.id, pos: pos, dir: dir });
    }
    const player = sim.player;
    if (onTrack(player, 0.285)) this.rescue(sim);
  }

  /** The train hit the player: deal damage and throw them to the nearest free spot beside the track. */
  rescue(sim: any): void {
    const { player, nav } = sim;
    const hitPos = clonePoint3(player);
    if (sim.options.mode !== 'explore')
      player.hurt(
        sim,
        { id: 0, x: MOVING_TRAIN_TRACK_X, z: player.z - 1.6, y: player.y },
        Math.abs(player.x - MOVING_TRAIN_TRACK_X) < 1.12 ? 84 : 34,
      );
    const side = player.x >= MOVING_TRAIN_TRACK_X ? 1 : -1;
    let best = Infinity;
    let spot: { x: number; z: number } | undefined;
    for (const trySide of [side, -side])
      for (let step = 0; step <= 20; step++) {
        const x = MOVING_TRAIN_TRACK_X + trySide * (TRAIN_COACH_HALF_WIDTH + 0.35 + step * 0.28);
        for (let offset = -7; offset <= 7; offset++) {
          const z = player.z + offset * 0.27;
          const ground = nav.ground(x, z);
          const score = (x - player.x) ** 2 + (z - player.z - 0.5) ** 2 + (ground - player.y) ** 2;
          if (score < best && nav.free(x, z, ground, 0.3, 1.89)) {
            best = score;
            spot = { x: x, z: z };
          }
        }
      }
    player.teleport(nav, { ...(spot || { x: 6.47, z: 10.22 }), yaw: player.yaw, pitch: player.pitch });
    player.jolt.velocity = -2.6;
    player.kickRoll.velocity = 2 * side;
    player.vz = 2.8;
    this.shake = 1;
    sim.emit('crush', { id: 0, pos: hitPos, dir: { x: side * 0.65, y: 0.3, z: 0.69 } });
  }

  resolve(sim: any, dt: number): void {
    if (!this.enabled) return;
    const player = sim.player;
    if (
      this.hull.move &&
      player.y < 2.4 &&
      Math.abs(player.x - MOVING_TRAIN_TRACK_X) < TRAIN_COACH_HALF_WIDTH + 0.03 &&
      Math.abs(player.z - this.z) < MOVING_TRAIN_HULL_HALF_LENGTH
    )
      this.rescue(sim);
    this.damage.resolve(sim);
    if (dt > 0) this.debris.tick(sim, dt);
  }

  /** Records a bullet mark on the moving train (in train-local space), or forwards the hit to the hazards. */
  impact(sim: any, hit: any): void {
    if (!(!this.enabled || hit.exit)) {
      if (hit.movingTrain) {
        if (this.shots.length >= MAX_TRAIN_SHOT_MARKS) this.shots.shift();
        const localZ = hit.pos.z - this.z;
        const leafSlide = (hit.leaf || 0) * this.open * TRAIN_DOOR_LEAF_TRAVEL;
        const localPos = { ...hit.pos, z: localZ - leafSlide };
        if (hit.coach != null) {
          const sway = getTrainDoorRattleOffset(this.clock, this.speed, hit.coach);
          localPos.x -= sway.x;
          localPos.y -= sway.y;
        }
        const isGlass = hit.material === 'glass';
        const isHeavy = hit.weapon === 'marksman' || hit.weapon === 'shotgun';
        const nearbyCut =
          isGlass &&
          this.cuts.findLast(
            (cut: any) =>
              cut.material === 'glass' &&
              cut.leaf === hit.leaf &&
              (cut.pos.z - localPos.z) ** 2 + (cut.pos.y - localPos.y) ** 2 + (cut.pos.x - localPos.x) ** 2 < 0.133,
          );
        const previousGap = (isGlass && nearbyCut?.gap) || 0;
        const mark = {
          ...hit,
          pos: localPos,
          time: sim.time,
          open: this.open,
          gap: isGlass ? Math.min(0.51, (isHeavy ? 0.307 : 0.175) + previousGap * 0.62) : 0,
        };
        if (isGlass && !mark.aperture) addTrainGlassHole(this.cuts, mark);
        this.shots.push(mark);
      } else this.damage.impact(sim, hit);
    }
  }

  trace(origin: any, dir: any, maxDistance: number, checkCuts = false): any {
    if (!this.enabled) return null;
    const hull = this.hull;
    const hazardHit = this.damage.trace(origin, dir, maxDistance);
    if (!this.active) return hazardHit;
    if (hazardHit) maxDistance = hazardHit.distance;
    let boxHit = raycastBoxCollider(hull, origin, dir, maxDistance);
    if (!boxHit) return hazardHit;
    let trainHit = refineTrainHullHit(this, origin, dir, maxDistance, boxHit, checkCuts && this.cuts.length);
    if (trainHit?.aperture && !trainHit.pos) {
      boxHit = raycastBoxCollider(this.inside, origin, dir, maxDistance);
      if (!boxHit) return hazardHit;
      trainHit = { ...boxHit, pos: addScaledPoint3(origin, dir, boxHit.distance), leaf: 0, aperture: true };
    }
    return trainHit ? { ...trainHit, movingTrain: true } : hazardHit;
  }

  /** Reserves a platform-side door exit for an enemy leaving the opening train. */
  disembark(sim: any, order: number): any {
    if (!this.opening || this.phase !== 'unload' || this.remaining < 1.18) return null;
    const exit = this.exitFor(sim, order);
    if (exit) this.ready[exit.slot] = sim.time + 1.1 + (order % 3) * 0.068;
    return exit;
  }

  exitFor(sim: any, order: number, excludedSlots = 0): any {
    const { nav, player, time, enemies } = sim;
    const x = TRAIN_PLATFORM_SIDE_X + 0.822;
    const preferredSlot = DISEMBARK_DOOR_ORDER[order];
    let best = Infinity;
    let exit;
    for (let slot = 0; slot < TRAIN_DOOR_Z_OFFSETS.length; ++slot) {
      if (excludedSlots & (1 << slot) || this.ready[slot] > time || (order < 6 && slot > 5 && player.z < 12.2)) continue;
      const doorZ = TRAIN_STOP_Z + TRAIN_DOOR_Z_OFFSETS[slot];
      const offsetZ = clampSim((player.z - doorZ) * 0.087, -0.32, 0.32) + 0.11 * Math.sin(order * 1.94 + slot);
      const z = doorZ + offsetZ;
      const ground = nav.ground(x, z);
      if (
        Math.hypot(x - player.x, z - player.z) < 2.65 ||
        Math.abs(ground) > 0.21 ||
        !nav.free(x, z, ground, 0.343) ||
        !nav.free(TRAIN_PLATFORM_SIDE_X + 0.47, doorZ, 0, 0.315) ||
        enemies.some((enemy: any) => enemy.death < 0 && enemy.x < x + 0.93 && Math.abs(enemy.z - z) < 1.04)
      )
        continue;
      const navIndex = nav.nearest({ x: x, y: ground, z: z }, true);
      if (navIndex < 0 || nav.cost[navIndex] < 0) continue;
      const pathLength = nav.cost[navIndex] * 0.25;
      const score =
        Math.abs(pathLength - 7) +
        Math.max(0, pathLength - 15) * 2 +
        (doorZ > player.z && order < 6 ? 9 : 0) -
        (slot === preferredSlot ? 11 : 0);
      if (!(score >= best)) {
        best = score;
        exit = {
          x: x,
          y: ground,
          z: z,
          index: navIndex,
          slot: slot,
          train: true,
          arrival: true,
          order: order,
          door: { x: TRAIN_PLATFORM_SIDE_X, y: TRAIN_FLOOR_Y, z: doorZ },
        };
      }
    }
    return exit;
  }

  /** Picks a train door (either side) for an enemy joining the fight during the assault phase. */
  entry(sim: any, order: number): any {
    if (!this.enabled || !this.assault) return null;
    const { player, nav, time, enemies } = sim;
    let best = Infinity;
    let chosen;
    for (let slot = 0; slot < TRAIN_DOOR_Z_OFFSETS.length * 2; slot++) {
      if (this.ready[slot] > time) continue;
      const platformSide = slot < TRAIN_DOOR_Z_OFFSETS.length;
      const doorZ = TRAIN_STOP_Z + TRAIN_DOOR_Z_OFFSETS[slot % TRAIN_DOOR_Z_OFFSETS.length];
      const x = platformSide ? TRAIN_PLATFORM_SIDE_X + 0.74 : MOVING_TRAIN_TRACK_X - TRAIN_COACH_HALF_WIDTH - 0.532;
      const jitterZ = (this.rng() - 0.5) * 0.645;
      const ground = nav.ground(x, doorZ + jitterZ);
      if (
        !nav.free(x, doorZ + jitterZ, ground, 0.301) ||
        enemies.some((enemy: any) => enemy.death < 0 && (enemy.x - x) ** 2 + (enemy.z - doorZ) ** 2 < 0.88)
      )
        continue;
      const pos = { x: x, y: ground, z: doorZ + jitterZ };
      const navIndex = nav.nearest(pos, true);
      if (navIndex < 0 || Math.hypot(player.x - x, player.z - doorZ) < 2.8) continue;
      const flanker = order % 6 === 5;
      const pathLength = nav.cost[navIndex] * 0.25;
      const score =
        Math.abs(pathLength - (flanker ? 13 : 7.7)) +
        this.rng() * (flanker ? 10 : 5) +
        (platformSide !== player.x > MOVING_TRAIN_TRACK_X ? 2.5 : 0) +
        (player.z < doorZ == (order % 3 !== 0) ? 4 : 0);
      if (!(score >= best)) {
        best = score;
        chosen = {
          ...pos,
          index: navIndex,
          train: true,
          slot: slot,
          door: { x: platformSide ? TRAIN_PLATFORM_SIDE_X : MOVING_TRAIN_TRACK_X - TRAIN_COACH_HALF_WIDTH, y: 0.035, z: doorZ },
        };
      }
    }
    if (chosen) this.ready[chosen.slot] = time + 0.57 + this.rng() * 0.45;
    return chosen;
  }
}
