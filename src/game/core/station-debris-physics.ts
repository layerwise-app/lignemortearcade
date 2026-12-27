import { SMALL_PROP_KINDS, scatterPlatformSmallProps } from './platform-small-props-tumbling-body';
import { clampSim, clonePoint3, createSimRandom } from './sim-math-box-colliders';
import { rayCapsuleDistance } from './enemy-hit-zones-ballistics';
import { MOVING_TRAIN_HULL_HALF_LENGTH, MOVING_TRAIN_TRACK_X, TRAIN_COACH_HALF_WIDTH } from './train-glass-station-fire';

export const debrisHypot = Math.hypot;

/** Maximum number of shatter fragments kept alive at once. */
export const MAX_DEBRIS_CHIPS = 48;

/** One loose object on the station floor (bottle, cup, spall, shard...). */
export class DebrisItem {
  declare name: string;
  declare kind: string;
  declare scale: number;
  declare tiny: boolean;
  declare fragile: boolean;
  declare radius: number;
  declare l: number;
  declare bounce: number;
  declare drag: number;
  declare x: number;
  declare y: number;
  declare z: number;
  declare vx: number;
  declare vy: number;
  declare vz: number;
  declare yaw: number;
  declare roll: number;
  declare pitch: number;
  declare tumble: number;
  declare turn: number;
  declare ready: number;
  declare sleep: number;
  declare moving: boolean;
  declare broken: boolean;
  declare wake: number;
  declare sounded: number;

  constructor(typeIndex: number, x: number, z: number, scale: number, yaw: number) {
    const [name, kind, radius, halfLength, bounce, drag] = SMALL_PROP_KINDS[typeIndex];
    this.name = name;
    this.kind = kind;
    this.scale = scale;
    this.tiny = typeIndex >= 6;
    this.fragile = !this.tiny && (kind === 'glass' || kind === 'ceramic');
    this.radius = radius * scale;
    this.l = halfLength * scale;
    this.bounce = bounce;
    this.drag = drag;
    this.x = x;
    this.z = z;
    this.y = this.radius + 0.002;
    this.vx = this.vy = this.vz = 0;
    this.yaw = yaw;
    this.roll = 3 * yaw;
    this.pitch = this.tumble = this.turn = 0;
    this.ready = this.sleep = 0;
    this.moving = this.broken = false;
    this.wake = -1;
  }

  kick(impulseX: number, impulseY: number, impulseZ: number, spin: number): void {
    this.moving = true;
    this.sleep = 0;
    this.vx = clampSim(this.vx + impulseX, -11, 11);
    this.vz = clampSim(this.vz + impulseZ, -11, 11);
    this.vy = clampSim(this.vy + impulseY, -4, 7);
    this.tumble = spin * 5;
    this.turn = spin * 2;
  }
}

/** Emits a rate-limited "clatter" sound event for a debris impact near the player. */
export function emitDebrisClatter(sim: any, item: DebrisItem, energy: number): void {
  if (item.tiny || energy < 0.6 || (!item.broken && item.sounded > sim.time)) return;
  item.sounded = sim.time + 0.097;
  if (!((item.x - sim.player.x) ** 2 + (item.z - sim.player.z) ** 2 > 196))
    sim.emit('clatter', {
      pos: clonePoint3(item),
      kind: item.kind,
      broken: item.broken,
      energy: Math.min(1, energy * 0.186),
    });
}

/** All loose debris in the station and the fragments produced when it breaks. */
export class StationDebrisField {
  items: DebrisItem[] = [];
  chips: DebrisItem[] = [];
  rng: () => number = createSimRandom(19103);
  sample = 0;

  constructor(nav: any) {
    scatterPlatformSmallProps(nav, createSimRandom(1893), (...args: [number, number, number, number, number]) =>
      this.items.push(new DebrisItem(...args)),
    );
  }

  shatter(sim: any, item: DebrisItem): void {
    if (item.broken) return;
    item.broken = true;
    item.moving = false;
    emitDebrisClatter(sim, item, 5.7);
    const rng = this.rng;
    for (let index = 0; index < 9; index++) {
      const angle = (index + rng()) * 0.698;
      const speed = rng() * 3.36 + 0.29;
      const chip = new DebrisItem(item.kind === 'glass' ? 6 : 7, item.x, item.z, 0.61 + rng() * 1.41, angle);
      chip.y = item.y + 0.025 + rng() * 0.056;
      chip.roll = 0;
      chip.kick(
        Math.sin(angle) * speed + item.vx * 0.22,
        1.02 + rng() * 2.37,
        Math.cos(angle) * speed + item.vz * 0.22,
        rng() * 5 - 2.5,
      );
      if (this.chips.length === MAX_DEBRIS_CHIPS) this.chips.shift();
      this.chips.push(chip);
    }
  }

  /** Knocks (or breaks) every item the bullet ray passes through. */
  bullet(sim: any, origin: any, dir: any, maxDistance: number): void {
    for (const item of this.items) {
      if (item.broken) continue;
      const dx = item.x - origin.x;
      const dy = item.y - origin.y;
      const dz = item.z - origin.z;
      const along = dx * dir.x + dy * dir.y + dz * dir.z;
      if (
        along < 0 ||
        along > maxDistance + 0.166 ||
        dx * dx + dy * dy + dz * dz - along * along > (item.radius + item.l + 0.008) ** 2
      )
        continue;
      const axisX = Math.sin(item.yaw) * Math.cos(item.pitch) * item.l;
      const axisY = -Math.sin(item.pitch) * item.l;
      const axisZ = Math.cos(item.yaw) * Math.cos(item.pitch) * item.l;
      if (
        rayCapsuleDistance(origin, dir, {
          a: { x: item.x - axisX, y: item.y - axisY, z: item.z - axisZ },
          b: { x: item.x + axisX, y: item.y + axisY, z: item.z + axisZ },
          radius: item.radius + 0.005,
        }) > maxDistance
      )
        continue;
      const force = item.kind === 'spall' ? 3.1 : 7.7;
      item.kick(dir.x * force, 3.17 + Math.max(0, dir.y) * 4, dir.z * force, this.rng() * 7 - 3.5);
      if (item.fragile) this.shatter(sim, item);
      else emitDebrisClatter(sim, item, 4.33);
    }
  }

  /** Throws items away from an explosion centre. */
  burst(sim: any, center: any, radius: number, power: number): void {
    for (const item of this.items) {
      if (item.broken) continue;
      const dx = item.x - center.x;
      const dy = item.y - center.y;
      const dz = item.z - center.z;
      const distance = debrisHypot(dx, dy, dz);
      if (distance > radius || Math.abs(dy) > 2.6) continue;
      const strength = power * (1 - distance / radius);
      const scale = strength / Math.max(0.17, distance);
      item.kick(dx * scale, 0.57 * strength, dz * scale, (this.rng() - 0.5) * strength);
      if (item.fragile && strength > 4.71) this.shatter(sim, item);
    }
  }

  /** Lets a walking body (player or enemy) kick items it steps into. */
  feet(sim: any, body: any): void {
    const speedSq = body.vx * body.vx + body.vz * body.vz;
    if (!(speedSq < 0.14 || !Number.isFinite(speedSq)))
      for (const item of this.items) {
        if (item.broken || sim.time < item.ready || Math.abs(body.y - item.y) > 0.254) continue;
        const dx = item.x - body.x;
        const dz = item.z - body.z;
        const distSq = dx * dx + dz * dz;
        if (distSq > (0.264 + item.radius) ** 2 || body.vx * dx + body.vz * dz <= 0) continue;
        const strength = Math.min(5.1, Math.sqrt(speedSq)) * (item.kind === 'spall' ? 0.41 : 0.93);
        const push = (strength * 0.66) / Math.sqrt(distSq);
        item.kick(
          body.vx * 0.34 + dx * push,
          0.34 * strength,
          body.vz * 0.34 + dz * push,
          (this.rng() - 0.5) * strength,
        );
        item.ready = sim.time + 0.26;
        emitDebrisClatter(sim, item, strength * 0.93);
      }
  }

  /** Drags items along the track as the train passes between `fromZ` and `toZ`. */
  slipstream(sim: any, fromZ: number, toZ: number, speedFactor: number): void {
    for (const item of this.items) {
      if (item.broken || item.wake === sim.line.start || item.z > toZ + 1.5 || item.z < fromZ - 0.2) continue;
      const offsetX = item.x - MOVING_TRAIN_TRACK_X;
      const strength = speedFactor * Math.max(0, 4.89 - Math.abs(offsetX));
      if (!(strength <= 0)) {
        item.wake = sim.line.start;
        item.kick(Math.sign(offsetX) * strength * 0.34, strength * 0.27, strength * 0.83, (this.rng() - 0.5) * strength);
      }
    }
  }

  tick(sim: any, dt: number): void {
    if ((this.sample++ & 3) === 0) {
      this.feet(sim, sim.player);
      for (const enemy of sim.enemies) if (enemy.death < 0 && !enemy.entry) this.feet(sim, enemy);
    }
    for (const item of this.items) if (item.moving && !item.broken) this.move(sim, item, dt);
    for (const chip of this.chips) if (chip.moving) this.move(sim, chip, dt);
  }

  move(sim: any, item: DebrisItem, dt: number): void {
    const { nav, line } = sim;
    const radius = item.radius;
    const nextX = item.x + item.vx * dt;
    const nextZ = item.z + item.vz * dt;
    const bottom = item.y - radius;
    const hull = line.hull;
    if (hull?.move && Math.abs(item.x - MOVING_TRAIN_TRACK_X) < TRAIN_COACH_HALF_WIDTH + radius && Math.abs(item.z - hull.z) < MOVING_TRAIN_HULL_HALF_LENGTH + radius) {
      if (item.fragile) {
        this.shatter(sim, item);
      } else {
        item.broken = true;
        item.moving = false;
      }
      return;
    }
    let impactSpeed = 0;
    const canOccupy = (x: number, z: number): any => {
      const ground = nav.ground(x, z);
      return ground <= bottom + 0.027 && ground > -2 && nav.free(x, z, Math.max(ground, bottom), radius, radius * 2);
    };
    if (canOccupy(nextX, nextZ)) {
      item.x = nextX;
      item.z = nextZ;
    } else {
      if (canOccupy(item.x, nextZ)) {
        item.z = nextZ;
      } else {
        impactSpeed = Math.abs(item.vz);
        item.vz *= -item.bounce;
      }
      if (canOccupy(nextX, item.z)) {
        item.x = nextX;
      } else {
        impactSpeed = Math.max(impactSpeed, Math.abs(item.vx));
        item.vx *= -item.bounce;
      }
    }
    item.yaw += dt * item.turn;
    item.pitch += dt * item.tumble;
    item.vy -= 9.81 * dt;
    item.y += item.vy * dt;
    const ground = nav.ground(item.x, item.z);
    const restY = (ground < -0.8 ? ground + 0.092 : ground) + radius + (item.tiny ? 0.003 : 0.002);
    const tiltRise = item.l * Math.sin(item.pitch);
    if (item.y <= restY + Math.abs(tiltRise)) {
      impactSpeed = Math.max(impactSpeed, -item.vy);
      item.y = restY + Math.abs(tiltRise);
      item.vy = item.vy < -0.54 ? -item.vy * item.bounce : Math.max(0, item.vy);
      item.pitch = Math.asin(Math.sin(item.pitch)) * 0.713;
      item.tumble *= 0.43;
      item.turn *= 0.87;
      const speed = debrisHypot(item.vx, item.vz);
      const drag = item.drag * (nav.material(item.x, item.z) === 'water' ? 1.95 : 1);
      const damping = Math.max(0, 1 - dt * (0.86 + drag / Math.max(speed, 0.012)));
      item.vx *= damping;
      item.vz *= damping;
      if (speed < 0.13 && Math.abs(item.vy) < 0.13 && Math.abs(item.pitch) < 0.05) item.sleep += dt;
      else item.sleep = 0;
      if (item.sleep > 0.071) {
        item.moving = false;
        item.pitch = item.vx = item.vy = item.vz = item.turn = item.tumble = 0;
        item.y = restY;
        if (item.tiny) item.roll = 0;
      }
    }
    const forwardSpeed = item.vx * Math.cos(item.yaw) - item.vz * Math.sin(item.yaw);
    item.roll -= (dt * forwardSpeed) / Math.max(0.027, radius);
    if (impactSpeed > 3.94 && item.fragile) this.shatter(sim, item);
    else if (impactSpeed > 0.69) emitDebrisClatter(sim, item, impactSpeed * 0.83);
  }
}
