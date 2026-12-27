import { StationNavGrid } from './station-nav-grid';
import { dailyChallengeRunConfig } from './daily-challenge-replay-codec';
import { ArcadeScoring, createScoreState } from './arcade-perks-combo-scoring';
import { addScaledPoint3, clampSim, createSimRandom, horizontalDistance } from './sim-math-box-colliders';
import { PlayerController } from './player-movement-controller';
import { RailLine } from './station-hazards-rail-line';
import { WeaponArsenal } from './weapon-arsenal-state';
import { SignalFlareSystem } from './signal-flare-physics';
import { WaveDirector } from './wave-director';
import { tickEnemies } from './enemy-combat-steering';

export const SIM_TICK_SECONDS_GAME_SIMULATION = 1 / 120;
export const EDGE_TRIGGERED_ACTIONS = [
  'fire',
  'jump',
  'reload',
  'melee',
  'swap',
  'light',
  'use',
  'flare',
  'bank',
  'overdrive',
  'roulette',
];
export const DEFAULT_SIMULATION_OPTIONS: Record<string, any> = {
  train: false,
  blackout: false,
  firstService: false,
  day: null,
  mode: 'story',
  difficulty: 'normal',
  seed: 973,
  motion: 1,
  autoReload: true,
  flashlight: true,
  fov: 74,
};
export const finiteOrZero = (value: any): any => (Number.isFinite(value) ? value : 0);
export function createGameSimulation(world: any, options?: any, raycast: any = null): GameSimulation {
  return new GameSimulation(world, options, raycast);
}

/** The deterministic game simulation: owns the player, arsenal, flares, enemies and director, stepped at 120 Hz. */
export class GameSimulation {
  declare raycast: any;
  declare world: any;
  declare nav: any;
  declare options: any;
  declare time: number;
  declare accumulator: number;
  declare events: any[];
  declare enemies: any[];
  declare edge: any;
  declare held: any;
  declare stats: { kills: number; shots: number; hits: number; headshots: number };
  declare score: any;
  declare arcade: any;
  declare hud: any;
  declare hit: number;
  declare hitKill: boolean;
  declare hitHead: boolean;
  declare prompt: string | null;
  declare calls: any;
  declare player: any;
  declare line: any;
  declare arsenal: any;
  declare signals: any;
  declare flares: any[];
  declare camera: any;
  declare weapon: any;
  declare exit: any;
  declare supplies: any[];
  declare director: any;
  constructor(world: any, options: any, raycast: any) {
    this.raycast = raycast;
    this.world = world;
    this.nav = new StationNavGrid(world);
    this.options = { ...DEFAULT_SIMULATION_OPTIONS, ...options };
    this.reset();
  }
  reset(overrides?: any): this {
    if (overrides?.mode && !overrides.day && this.options.day && overrides.seed == null)
      this.options.seed = DEFAULT_SIMULATION_OPTIONS.seed;
    if (overrides?.mode)
      Object.assign(this.options, { train: false, blackout: false, firstService: false, day: null });
    Object.assign(this.options, overrides);
    if (this.options.day) Object.assign(this.options, dailyChallengeRunConfig(this.options.day));
    this.options.blackout = !!(
      this.options.blackout &&
      this.options.train &&
      this.options.mode === 'arcade' &&
      !this.options.day
    );
    this.raycast?.reset?.();
    this.time = this.accumulator = 0;
    this.events = [];
    this.enemies = [];
    this.edge = {};
    this.held = {};
    this.stats = { kills: 0, shots: 0, hits: 0, headshots: 0 };
    this.score = createScoreState();
    this.arcade = this.options.mode === 'arcade' ? new ArcadeScoring(this.options, this.score) : null;
    this.hud = {};
    this.hit = 0;
    this.hitKill = this.hitHead = false;
    this.prompt = null;
    this.calls = createSimRandom(this.options.seed ^ 8448);
    this.player = new PlayerController(this.nav, this.world.start);
    if (this.arcade && (this.options.train || this.world.eastLine))
      this.player.teleport(
        this.nav,
        this.options.train
          ? { x: 6.47, z: 10.22, yaw: 0.38, pitch: -0.04 }
          : { x: 6.34, z: 11.5, yaw: 0.46, pitch: -0.064 },
      );
    this.line = new RailLine(this);
    this.arsenal = new WeaponArsenal(this.options);
    this.signals = new SignalFlareSystem();
    this.flares = this.signals.active;
    this.camera = this.player.camera;
    this.nav.eye = this.camera;
    this.weapon = this.arsenal.pose;
    this.player.compose(this);
    this.exit = this.world.exit ? this.usePoint(this.world.exit, 1.25) : null;
    this.supplies = (this.world.supplies || []).map((supply: any) => ({
      ...this.usePoint(supply, 0.65),
      ready: true,
      cooldown: 0,
    }));
    this.director = new WaveDirector(this);
    this.events.length = 0;
    this.snapshot();
    return this;
  }
  /** Copies an interaction point, defaulting its height to the floor plus an offset. */
  usePoint(point: any, heightOffset: number): any {
    return { ...point, y: point.y ?? this.nav.ground(point.x, point.z) + heightOffset };
  }
  setRaycast(raycast: any): void {
    this.raycast = raycast || null;
  }
  /** Nearest hit along a ray against the train line, then the render-mesh raycast if present, else the nav mesh. */
  trace(origin: any, dir: any, maxDistance: number = 130, flag: boolean = false): any {
    const lineHit = this.line?.trace(origin, dir, maxDistance, flag);
    if (lineHit) maxDistance = lineHit.distance;
    const meshHit = this.raycast?.(origin, dir, maxDistance);
    return meshHit === undefined
      ? this.nav.trace(origin, dir, maxDistance) || lineHit || null
      : !meshHit || meshHit.distance < 0 || meshHit.distance > maxDistance
        ? lineHit || null
        : { ...meshHit, pos: meshHit.pos || addScaledPoint3(origin, dir, meshHit.distance) };
  }
  teleport(spot: any): void {
    this.player.teleport(this.nav, spot);
    this.player.compose(this);
    this.nav.guide(this.player);
    for (const enemy of this.enemies) enemy.guideIn = 0;
    this.snapshot();
  }
  emit(type: string, data: any): void {
    if (type === 'impact') {
      if (data.window) this.raycast?.breakPane?.(data.pos, data.weapon);
      this.line?.impact(this, data);
    }
    if (type === 'detonate') this.line?.debris?.burst(this, data.pos, data.radius, 8.3);
    if (type === 'failure' && (data.kind === 'panel' || data.kind === 'fuel'))
      this.line?.debris?.burst(this, data.pos, data.kind === 'panel' ? 3.9 : 6.3, 9.1);
    this.events.push({ type: type, time: this.time, ...data });
  }
  /** Updates the on-screen prompt and handles the "use" key: supply pickups and the extraction exit. */
  interact(dt: number, usePressed: any): void {
    const player = this.player;
    const arsenal = this.arsenal;
    const director = this.director;
    this.prompt = player.lip ? 'mantle' : null;
    if (player.health <= 0) return;
    let nearest: any = null;
    let nearestDistance = 1.85;
    for (const supply of this.supplies) {
      supply.cooldown = Math.max(0, supply.cooldown - dt);
      supply.ready = supply.cooldown <= 0;
      if (
        !supply.ready ||
        (supply.kind === 'health' ? player.health >= 100 : !arsenal.canRefill() && this.signals.charges === 2)
      )
        continue;
      const distance = horizontalDistance(player, supply);
      if (
        distance > nearestDistance ||
        Math.abs(supply.y - player.y) > 1.48 ||
        !this.nav.clear(this.camera, supply, 0.12)
      )
        continue;
      nearest = supply;
      nearestDistance = distance;
    }
    if (
      director.phase === 'extract' &&
      this.exit &&
      horizontalDistance(player, this.exit) <= 2.25 &&
      Math.abs(player.y - this.exit.y) < 2 &&
      this.nav.clear(this.camera, this.exit, 0.12)
    ) {
      this.prompt = 'extract';
      if (usePressed) {
        this.prompt = null;
        director.transition(this, 'won');
      }
    } else if (nearest) {
      this.prompt = nearest.kind;
      if (!usePressed) return;
      if (nearest.kind === 'health') player.health = 100;
      else {
        arsenal.resupply();
        this.signals.refill();
      }
      nearest.cooldown = nearest.kind === 'health' ? 45 : 28;
      nearest.ready = false;
      this.prompt = null;
      const { x: x, y: y, z: z, kind: kind } = nearest;
      this.emit('supply', { pos: { x: x, y: y, z: z }, kind: kind });
    }
  }
  /** Refreshes the weapon pose and the HUD state object from the current simulation state. */
  snapshot(): void {
    const player = this.player;
    const arsenal = this.arsenal;
    const director = this.director;
    arsenal.snapshot(player, this.time, this.arcade?.perks?.steady);
    this.weapon.motion = clampSim(this.options.motion, 0, 1);
    this.weapon.fov = this.camera.fov;
    this.weapon.throw = this.signals.progress;
    Object.assign(this.hud, this.stats, {
      mode: this.options.mode,
      difficulty: director.hard ? 'hard' : 'normal',
      phase: director.phase,
      wave: director.wave,
      waves: director.waves,
      remaining: director.remaining,
      countdown: director.countdown,
      health: Math.ceil(player.health),
      stamina: player.stamina,
      weapon: arsenal.gun.name,
      ammo: arsenal.gun.ammo,
      reserve: arsenal.gun.reserve,
      capacity: arsenal.gun.capacity,
      flashlight: this.weapon.flashlight,
      reload: this.weapon.reload,
      flares: this.signals.charges,
      flareCooldown: this.signals.cooldown,
      flareReady: this.signals.ready(this) && director.phase !== 'won',
      prompt: this.prompt,
      target: director.phase === 'extract' ? this.exit : null,
      damage: player.damage,
      damageAngle: player.damageAngle,
      hit: this.hit,
      hitKill: this.hitKill,
      hitHead: this.hitHead,
    });
  }
  /** Advances the simulation by a frame's time, running as many fixed 1/120 s ticks as have accumulated. */
  step(dt: number, input: any = {}): this {
    this.events = [];
    if (this.director.phase === 'dead' || this.director.phase === 'won') return this;
    dt = clampSim(finiteOrZero(dt), 0, 0.25);
    this.player.look(finiteOrZero(input.lookX), finiteOrZero(input.lookY), dt);
    for (const action of EDGE_TRIGGERED_ACTIONS) {
      if (input[action] && !this.held[action]) this.edge[action] = true;
      this.held[action] = !!input[action];
    }
    if (input.select && input.select !== this.held.select) this.edge.select = input.select;
    this.held.select = input.select || 0;
    if (input.pick && input.pick !== this.held.pick) this.edge.pick = input.pick;
    this.held.pick = input.pick || 0;
    const moveInput: any = {
      forward: clampSim(finiteOrZero(input.forward), -1, 1),
      right: clampSim(finiteOrZero(input.right), -1, 1),
      aim: !!input.aim,
      sprint: !!input.sprint,
      crouch: !!input.crouch,
      fire: !!input.fire,
    };
    this.accumulator += dt;
    while (this.accumulator + 1e-10 >= SIM_TICK_SECONDS_GAME_SIMULATION) {
      this.accumulator -= SIM_TICK_SECONDS_GAME_SIMULATION;
      this.time += SIM_TICK_SECONDS_GAME_SIMULATION;
      moveInput.edge = this.edge;
      this.edge = {};
      this.hit = Math.max(0, this.hit - 4.85 * SIM_TICK_SECONDS_GAME_SIMULATION);
      this.arcade?.tick(this, SIM_TICK_SECONDS_GAME_SIMULATION, moveInput.edge);
      this.line.tick(this, SIM_TICK_SECONDS_GAME_SIMULATION);
      this.player.tick(this, moveInput, SIM_TICK_SECONDS_GAME_SIMULATION);
      this.signals.tick(this, moveInput.edge.flare, SIM_TICK_SECONDS_GAME_SIMULATION);
      this.arsenal.tick(this, moveInput, SIM_TICK_SECONDS_GAME_SIMULATION);
      tickEnemies(this, SIM_TICK_SECONDS_GAME_SIMULATION);
      this.line.resolve(this, SIM_TICK_SECONDS_GAME_SIMULATION);
      this.director.tick(this);
      this.interact(SIM_TICK_SECONDS_GAME_SIMULATION, moveInput.edge.use);
      if (this.director.phase === 'dead' || this.director.phase === 'won') break;
    }
    this.player.compose(this);
    this.snapshot();
    return this;
  }
}
