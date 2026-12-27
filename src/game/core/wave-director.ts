import { clonePoint3, createSimRandom, horizontalDistance, raisePoint3 } from './sim-math-box-colliders';
import { MOVING_TRAIN_TRACK_X, TRAIN_ARRIVAL_DOOR_STANDOFF, TRAIN_ARRIVAL_DURATION, TRAIN_COACH_HALF_WIDTH, TRAIN_DOOR_OPEN_DELAY, TRAIN_DOOR_Z_OFFSETS, TRAIN_FLOOR_Y, TRAIN_OPENING_UNLOAD_COUNTS } from './train-glass-station-fire';
import { applyEnemyRole, createEnemyRecord, startPassengerSurge } from './enemy-combat-steering';

// Wave rosters and the director that decides when, where and what to spawn.

export const STORY_WAVE_ROSTERS = ['ssssrssr', 'ssrssrsbsrssr', 'srssbrsrsrsbsrsrrs'];
export const HARD_STORY_WAVE_ROSTERS = ['ssrssrrssr', 'srbrssrrsbsrsrsr', 'srbrrssrsbrrssrrsbrsrr'];
export const ROSTER_CODE_ENEMY_TYPE: Record<string, string> = {
  s: 'shambler',
  r: 'runner',
  b: 'brute',
  g: 'shambler',
  c: 'runner',
  l: 'runner',
  i: 'brute',
};
export const ROSTER_CODE_ENEMY_ROLE: Record<string, string> = { g: 'guard', c: 'crawler', l: 'climber', i: 'boss' };
export const isRunnerRosterCode = (rosterCode: string): boolean => ROSTER_CODE_ENEMY_TYPE[rosterCode] === 'runner';

/** Random 288-enemy roster for a train assault wave; runner share grows with the wave and on hard. */
export function buildTrainAssaultRoster(wave: number, hard: boolean, random: () => number): string {
  let roster = 'srssrrss';
  const runnerShare = Math.min(0.56, 0.31 + Number(hard) * 0.1 + (wave - 5) * 0.008);
  while (roster.length < 288) {
    const roll = random();
    roster += roll < 0.04 ? 'b' : roll < 0.11 ? 'g' : roll < runnerShare + 0.11 ? 'r' : 's';
  }
  return roster;
}

/** True when the camera can see a point at the given height above a spawn point (glass does not block). */
export function cameraSeesSpawnPoint(sim: any, point: any, height: number): boolean {
  const camera = sim.camera;
  const dx = point.x - camera.x;
  const dy = point.y + height - camera.y;
  const dz = point.z - camera.z;
  const distance = Math.max(0.01, Math.hypot(dx, dy, dz));
  const hit = sim.trace(camera, { x: dx / distance, y: dy / distance, z: dz / distance }, distance - 0.18);
  return !hit || hit.window || hit.material === 'glass';
}

export class WaveDirector {
  wave = 0;
  countdown = 0;
  remaining = 0;
  roster = '';
  aboard: any[] = [];
  id = 0;
  nextGuide = 0;
  deadline = 0;
  nextSpawn = 0;
  pack = 0;
  declare hard: boolean;
  declare arcade: any;
  declare random: () => number;
  declare waves: number;
  declare phase: string;
  declare points: any[];
  declare train: any;
  declare discharged: boolean;

  constructor(sim: any) {
    const { nav: nav, player: player, options: options } = sim;
    this.hard = options.difficulty === 'hard';
    this.arcade = sim.arcade;
    this.random = createSimRandom(options.seed ^ 34866);
    this.waves = options.mode === 'story' ? STORY_WAVE_ROSTERS.length : 0;
    this.phase = options.mode === 'explore' ? 'explore' : 'wave';
    nav.guide(player);
    this.points = [];
    for (const spawn of sim.world.spawns || []) {
      const cell = nav.nearest(spawn);
      if (cell < 0 || nav.cost[cell] < 0) continue;
      const ground = nav.ground(spawn.x, spawn.z);
      this.points.push(
        nav.free(spawn.x, spawn.z, ground)
          ? { ...spawn, y: ground, index: cell }
          : { x: nav.x(cell), z: nav.z(cell), y: nav.heights[cell], index: cell },
      );
    }
    if (!this.points.length) {
      const stride = Math.max(1, Math.floor(nav.reachableCount / 24));
      for (let order = nav.reachableCount - 1; order >= 0; order -= stride) {
        const cell = nav.queue[order];
        this.points.push({ x: nav.x(cell), y: nav.heights[cell], z: nav.z(cell), index: cell });
      }
    }
    if (this.phase !== 'explore') {
      if (this.arcade && options.train) this.wave = options.blackout ? 19 : 4;
      this.begin(sim);
      if (sim.line.opening) {
        for (const [seat, doorIndex] of TRAIN_OPENING_UNLOAD_COUNTS.entries()) {
          const seatPos = { x: MOVING_TRAIN_TRACK_X + TRAIN_COACH_HALF_WIDTH - TRAIN_ARRIVAL_DOOR_STANDOFF, y: TRAIN_FLOOR_Y, z: TRAIN_DOOR_Z_OFFSETS[doorIndex] };
          const rider = createEnemyRecord(seat + 1, ROSTER_CODE_ENEMY_TYPE[this.roster[seat]], seatPos, player, this.random, this.wave);
          rider.yaw = Math.PI * 0.5;
          rider.intent = (rider.seed >>> 6) & 3;
          this.aboard.push(rider);
        }
        return;
      }
      if (this.train) return;
      if (this.arcade) {
        this.opening(sim);
        this.nextSpawn = this.hard ? 0.53 : 0.82;
      } else {
        this.spawn(sim, true);
        this.spawn(sim, true);
        this.nextSpawn = this.hard ? 2.85 : 3.7;
      }
    }
  }

  /** Starts the next wave and builds its roster. */
  begin(sim: any): void {
    this.phase = 'wave';
    this.wave++;
    this.countdown = 0;
    this.train = sim.line.begin(sim, this.wave);
    this.discharged = false;
    if (this.arcade) {
      const delay = this.wave === 1 && sim.line.opening ? TRAIN_ARRIVAL_DURATION + TRAIN_DOOR_OPEN_DELAY : 0;
      this.roster = this.arcade.begin(this.wave, sim.time + delay);
      if (this.train) {
        this.roster = buildTrainAssaultRoster(this.wave, this.hard, this.random);
        this.arcade.hotspot = null;
      }
    } else {
      this.roster = (this.hard ? HARD_STORY_WAVE_ROSTERS : STORY_WAVE_ROSTERS)[Math.min(this.wave, 3) - 1];
      if (this.wave > 3) this.roster += 'rrsb'.repeat(Math.min(4, this.wave - 3));
    }
    this.remaining = this.train ? 0 : this.roster.length;
    this.nextSpawn = sim.time;
    this.pack = (this.wave === 1 ? 2 : 3) + Number(this.hard);
    sim.emit('wave', { wave: this.wave, train: this.train });
  }

  /** Assigns a train door to each rider still aboard the opening train. */
  reserveExits(sim: any): void {
    let takenSlots = 0;
    for (const rider of this.aboard) {
      const exit = sim.line.exitFor(sim, rider.id - 1, takenSlots);
      if (!exit) break;
      rider.exit = exit;
      takenSlots |= 1 << exit.slot;
    }
  }

  /** Spawns every rider that has a reserved door out of the opening train. */
  releaseRiders(sim: any): void {
    const { line: line } = sim;
    if (!this.aboard[0]?.exit) this.reserveExits(sim);
    while (this.aboard[0]?.exit) {
      const rider = this.aboard[0];
      const exit = rider.exit;
      line.ready[exit.slot] = sim.time + 1.1 + this.id * 0.068;
      this.spawn(sim, false, exit);
      delete rider.exit;
    }
    this.nextSpawn = sim.time + (this.hard ? 0.97 : 1.155);
  }

  /** Arcade start without a train: places the first enemies in a staggered line ahead of the player. */
  opening(sim: any): void {
    const { nav: nav, player: player } = sim;
    const sin = Math.sin(player.yaw);
    const cos = Math.cos(player.yaw);
    for (const [forward, right] of [
      [6.8, -1.78],
      [9.6, 0.64],
      [14.75, -1.28],
      [20.3, -1.72],
      [24.5, -2.95],
    ]) {
      if (!this.hard && this.id === 4) break;
      const cell = nav.nearest({ x: player.x + cos * right - sin * forward, z: player.z - sin * right - cos * forward }, true);
      const point = cell >= 0 ? { x: nav.x(cell), z: nav.z(cell), y: nav.heights[cell], index: cell } : null;
      const usable = point && horizontalDistance(point, player) > 4 && !sim.enemies.some((enemy: any) => horizontalDistance(enemy, point) < 1.5);
      this.spawn(sim, true, usable ? point : null);
    }
  }

  /** Scores every spawn point and returns the best one (null when none is usable). */
  choose(sim: any, initial: boolean): any {
    const { nav: nav, camera: camera, enemies: enemies, player: player } = sim;
    const viewX = -Math.sin(camera.yaw);
    const viewZ = -Math.cos(camera.yaw);
    const nextIsRunner = isRunnerRosterCode(this.roster[0]);
    const wantedPath = this.arcade
      ? (nextIsRunner ? 12 : 9) + this.random() * 4
      : nextIsRunner
        ? 18 + this.random() * 12
        : 10 + this.random() * 9;
    let best: any = null;
    let bestScore = Infinity;
    let bestIndex = Infinity;
    const deferred: any[] | null = this.arcade && !initial ? [] : null;
    for (let index = 0; index < this.points.length; index++) {
      const point = this.points[index];
      const cost = nav.cost[point.index];
      if (cost < 0 || enemies.some((enemy: any) => enemy.death < 0 && horizontalDistance(point, enemy) < 2.45)) continue;
      const distance = horizontalDistance(point, player);
      const facing = ((point.x - player.x) * viewX + (point.z - player.z) * viewZ) / Math.max(distance, 0.01);
      const pathLength = cost * 0.25;
      const tooClose = Math.max(0, 8 - distance);
      const usedRecently = point.last != null && sim.time - point.last < 10;
      let score: any;
      let visibleScore = 0;
      if (deferred) {
        score = Math.abs(pathLength - wantedPath) * 2.3 + this.random() * 8 + tooClose * 28;
        if (score + (usedRecently ? 13 : 0) >= bestScore) continue;
        if (facing > 0.32) visibleScore = score + Math.max(42, 114 - distance);
        if (usedRecently) {
          score += 13;
          if (visibleScore) visibleScore += 13;
        }
        if (facing < -0.5 && distance < 12 && this.wave < 3) score += 7;
      } else {
        const visible = this.arcade
          ? facing > 0.32 && (cameraSeesSpawnPoint(sim, point, 1.5) || cameraSeesSpawnPoint(sim, point, 0.8))
          : facing > 0.41 && nav.clear(camera, raisePoint3(point, 1.44));
        score = initial
          ? Math.abs(distance - (this.id === 0 ? 14 : 22)) + (visible ? 0 : 55) + (1 - facing) * 18
          : Math.abs(pathLength - wantedPath) +
            this.random() * 13 +
            tooClose * 18 +
            (visible ? Math.max(8, 63 - distance) : 0) +
            (usedRecently ? 23 : 0);
        if (!initial && !visible && distance >= 8 && !usedRecently) {
          let flareBonus = 0;
          for (const flare of sim.flares) {
            const flareCost = sim.signals.paths.get(flare.id)?.flow.cost[point.index];
            if (flare.brightness > 0.29 && flareCost >= 0) flareBonus = Math.max(flareBonus, 26 - flareCost * 0.95);
          }
          score -= flareBonus;
        }
      }
      if (!initial && this.hard && distance > 0)
        for (const enemy of enemies) {
          if (enemy.death >= 0) continue;
          const alignment =
            ((point.x - player.x) * (enemy.x - player.x) + (point.z - player.z) * (enemy.z - player.z)) /
            (distance * Math.max(0.1, horizontalDistance(player, enemy)));
          const sameSidePenalty = Math.max(0, alignment - 0.38) * 11;
          score += sameSidePenalty;
          if (visibleScore) visibleScore += sameSidePenalty;
        }
      if (!(score >= bestScore)) {
        if (visibleScore) {
          deferred!.push({ candidate: point, value: score, visibleCost: visibleScore, i: index });
        } else {
          bestScore = score;
          best = point;
          bestIndex = index;
        }
      }
    }
    if (!deferred?.length) return best;
    deferred.sort((first: any, second: any) => first.value - second.value);
    for (const { candidate: candidate, value: value, visibleCost: visibleCost, i: index } of deferred) {
      if (value > bestScore) break;
      if (value === bestScore && index > bestIndex) continue;
      const finalScore = cameraSeesSpawnPoint(sim, candidate, 1.5) || cameraSeesSpawnPoint(sim, candidate, 0.8) ? visibleCost : value;
      if (finalScore < bestScore || (finalScore === bestScore && index < bestIndex)) {
        bestScore = finalScore;
        best = candidate;
        bestIndex = index;
      }
    }
    return best;
  }

  /** Spawns the next roster entry at the given point, or at the best free spawn point. */
  spawn(sim: any, initial: boolean = false, point: any = null): boolean {
    const spawnPoint = point || this.choose(sim, initial);
    if (!spawnPoint) return false;
    const role = ROSTER_CODE_ENEMY_ROLE[this.roster[0]];
    const type = ROSTER_CODE_ENEMY_TYPE[this.roster[0]] || (this.random() < 0.63 ? 'runner' : 'shambler');
    this.roster = this.roster.slice(1);
    spawnPoint.last = sim.time;
    const id = ++this.id;
    const rider = this.aboard.shift();
    const enemy = rider || createEnemyRecord(id, type, spawnPoint, sim.player, this.random, this.wave);
    if (rider) {
      enemy.x = spawnPoint.x;
      enemy.y = spawnPoint.y;
      enemy.z = spawnPoint.z;
      enemy.yaw = Math.atan2(sim.player.x - spawnPoint.x, sim.player.z - spawnPoint.z);
    }
    if (this.arcade) {
      const isRunner = type === 'runner';
      const speedScale = (isRunner ? 1.035 : 1.19) + Math.min(0.19, (this.wave - 1) * 0.026);
      enemy.maxSpeed = Math.min(isRunner ? 4.93 : 2.94, enemy.maxSpeed * speedScale * (this.hard ? 1.095 : 1));
    } else if (this.hard) {
      enemy.maxSpeed *= type === 'runner' ? 1.084 : 1.138;
    }
    enemy.time = sim.time;
    if (spawnPoint.train || role) applyEnemyRole(sim, enemy, role, spawnPoint);
    if (this.train) enemy.passenger = true;
    sim.enemies.push(enemy);
    sim.emit('spawn', { id: enemy.id, kind: enemy.type, pos: clonePoint3(enemy), passenger: !!spawnPoint.train });
    return true;
  }

  transition(sim: any, phase: string): void {
    this.phase = phase;
    sim.emit(phase, { wave: this.wave });
  }

  /** -1 when the player is struggling, 1 when they are dominating, otherwise 0. */
  pressure(sim: any): number {
    const player = sim.player;
    return player.wounded < 1.7 || player.health < 23
      ? -1
      : sim.score.multiplier >= 6 && player.health >= 65 && player.wounded > 3.5
        ? 1
        : 0;
  }

  /** Train wave tick: feeds enemies in while the train is assaulted, then ends the wave when it leaves. */
  board(sim: any, alive: number): void {
    const { line: line, time: time } = sim;
    this.remaining = alive;
    if (line.assault) {
      const bonus = line.bonus;
      const pressure = this.pressure(sim);
      const cap = Math.min(18, 6 + 2 * bonus + 2 * Number(this.hard) + pressure);
      if (alive < cap && time >= this.nextSpawn) {
        const entryPoint = line.entry(sim, this.id);
        const spawned = this.spawn(sim, false, entryPoint);
        if (spawned) this.remaining++;
        const breather = this.id % 5 === 0 ? 0.94 : 0;
        const interval = (0.526 - bonus * 0.049 + breather) * (this.hard ? 0.81 : 1) * (1 - pressure * 0.105);
        this.nextSpawn = time + (spawned ? interval : 0.083);
      }
      return;
    }
    if (!(line.phase !== 'depart' && line.phase !== 'passed')) {
      if (!this.discharged) {
        this.discharged = true;
        this.roster = '';
        sim.emit('surge', { wave: this.wave });
        startPassengerSurge(sim);
        this.arcade.survived(sim);
      }
      if (line.phase === 'passed') {
        if (sim.options.train) return this.transition(sim, 'won');
        this.finish(sim);
      }
    }
  }

  /** Ends the current wave and starts the break countdown. */
  finish(sim: any): void {
    if (this.arcade) this.arcade.clear(sim, this.wave);
    this.countdown = this.arcade ? (this.hard ? 1.85 : 2.45) : this.hard ? 5 : 8;
    this.deadline = sim.time + this.countdown;
    this.transition(sim, 'break');
  }

  tick(sim: any): void {
    const { time: time, player: player, nav: nav, enemies: enemies } = sim;
    if (player.health <= 0) {
      if (this.arcade && sim.score.pot) {
        this.arcade.lost = sim.score.pot;
        this.arcade.busted += sim.score.pot;
        sim.score.pot = 0;
      }
      this.transition(sim, 'dead');
      return;
    }
    if (this.phase === 'explore' || this.phase === 'won') return;
    if (time >= this.nextGuide) {
      nav.guide(player);
      this.nextGuide = time + 0.104;
    }
    let alive = 0;
    for (const enemy of enemies) {
      if (enemy.death < 0) alive++;
    }
    if (this.phase === 'break') {
      this.countdown = Math.max(0, this.deadline - time);
      if (this.countdown > 0) return;
      this.begin(sim);
    }
    if (this.train) return this.board(sim, alive);
    if (this.phase === 'extract') {
      if (alive < (this.hard ? 6 : 4) && time >= this.nextSpawn && this.spawn(sim)) {
        this.nextSpawn = time + (this.hard ? 2.95 : 5.2);
        alive++;
      }
      this.remaining = alive;
      return;
    }
    this.remaining = this.roster.length + alive;
    if (this.remaining === 0) {
      if (this.wave === this.waves) {
        this.nextSpawn = time + (this.hard ? 2.2 : 5.5);
        this.transition(sim, sim.world.exit ? 'extract' : 'won');
      } else {
        this.finish(sim);
      }
      return;
    }
    if (this.arcade) {
      const line = sim.line;
      if (this.wave === 1 && line.opening) {
        if (line.phase === 'arrival') {
          if (!this.aboard[0]?.exit && (line.elapsed >= 1.45 || line.z + 27 >= player.z)) this.reserveExits(sim);
          return;
        }
        if (line.phase === 'unload') {
          if (!this.id && this.aboard.length) this.releaseRiders(sim);
          if (alive < (this.hard ? 8 : 6) && this.roster.length && time >= this.nextSpawn) {
            const exit = line.disembark(sim, this.id);
            if (exit && this.spawn(sim, false, exit)) {
              const interval = [0.119, 0.154, 0.87, 0.31, 0.54, 0.69, 0.28, 0.47][(this.id - 1) % 8];
              this.nextSpawn = time + interval * (this.hard ? 0.84 : 1);
            } else this.nextSpawn = time + 0.092;
          }
          return;
        }
      }
      const pressure = this.wave < 3 ? 0 : this.pressure(sim);
      const bossNext = this.roster[0] === 'i';
      const bossFight = bossNext || enemies.some((enemy: any) => enemy.death < 0 && enemy.role === 'boss');
      const cap = bossFight
        ? this.hard
          ? 6
          : 4
        : Math.min(8, 5 + this.wave + Number(this.hard)) +
          Math.min(4, Math.max(0, this.wave - 3) + (this.wave <= 3 ? Math.min(0, pressure) : pressure));
      if (alive < 2) this.nextSpawn = Math.min(this.nextSpawn, time + 0.21);
      if (alive < cap && this.roster.length && time >= this.nextSpawn && this.spawn(sim)) {
        let interval = 0.26 + 0.21 * this.random();
        if (--this.pack <= 0) {
          this.pack = Math.min(6, 2 + this.wave + Number(this.hard));
          interval += Math.max(0.24, 1.06 - this.wave * 0.12) + this.random() * 0.37;
        }
        if (bossNext) interval += 1.1;
        else if (bossFight) interval += 0.31;
        this.nextSpawn = time + interval * (this.hard ? 0.78 : 1) * (1 - pressure * 0.23);
      }
      return;
    }
    const cap = Math.min(8, 2 + this.wave * 2 + Number(this.hard));
    if (!alive) this.nextSpawn = Math.min(this.nextSpawn, time + (this.hard ? 1.17 : 1.65));
    if (alive < cap && this.roster.length && time >= this.nextSpawn && this.spawn(sim)) {
      if (--this.pack > 0) {
        this.nextSpawn = time + 0.29 + this.random() * 0.38;
      } else {
        this.pack =
          Math.min(5, 1 + this.wave + Number(this.hard)) - (this.wave > 1 && this.random() < 0.5 ? 1 : 0);
        this.nextSpawn = time + Math.max(2.2, (this.hard ? 4.55 : 5.3) - this.wave * 0.31) + this.random();
      }
    }
  }
}

// Thrown-flare physics constants (used by the flare code that follows).
export const FLARE_LIFETIME = 8;
export const FLARE_THROW_COOLDOWN = 4.2;
export const FLARE_SURFACE_SKIN = 0.032;
export const FLARE_GRAVITY = 9.81;
export const FLARE_BLAST_RADIUS = 3.1;
export const FLARE_RELEASE_TIME = 0.15;
export const FLARE_THROW_DURATION = 0.41;
export const WORLD_UP_DIRECTION = { x: 0, y: 1, z: 0 };
export const WORLD_DOWN_DIRECTION = { x: 0, y: -1, z: 0 };
