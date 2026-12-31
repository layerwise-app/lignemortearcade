import { STATION_SUPPLY_PICKUPS } from '../core/station-layout-collision';

interface SupplyCrateLamp {
  /** Index into `STATION_SUPPLY_PICKUPS` and the simulation's `supplies`. */
  supply: number;
  /** Index into the station's `lights`. */
  source: number;
  position: number[];
  level: number;
}

export const SUPPLY_LAMP_UNIFORM_FLOATS = STATION_SUPPLY_PICKUPS.length * 12;

/** The baked light of a crate sits about 0.32 m from its pickup point. */
const CRATE_LIGHT_REACH = 0.5;

// One capsule along the lid encloses the light strip and the backlit label below it, so both dim together.
const CAPSULE_DROP = 0.416;
const CAPSULE_HALF_LENGTH = 0.31;
const CAPSULE_RADIUS = 0.3;

/** Must match SUPPLY_LAMP in frame-prelude.wgsl: tells a dimmed crate from a broken fixture. */
const SUPPLY_LAMP_STAMP = -0.25;

/** Levels per second. The lamp comes on quickly enough to notice and never flashes. */
const LAMP_RISE_RATE = 4;
const LAMP_FALL_RATE = 6;

/**
 * Lights a supply crate only while "use" would take something from it, so its state reads from across the
 * platform. The conditions mirror `interact()` in the simulation, without the distance to the player.
 */
export class SupplyCrateLamps {
  list: SupplyCrateLamp[] = [];
  /** Goes up whenever a level changes. */
  revision = 0;
  written = -1;
  private settled = false;

  constructor(station: { lights: any[] }) {
    for (const [supply, pickup] of STATION_SUPPLY_PICKUPS.entries()) {
      let source = -1;
      let nearest = CRATE_LIGHT_REACH;
      for (const [index, { p }] of station.lights.entries()) {
        const distance = Math.hypot(p[0] - pickup.x, p[1] - pickup.y, p[2] - pickup.z);
        if (distance < nearest) {
          nearest = distance;
          source = index;
        }
      }
      if (source >= 0) this.list.push({ supply, source, position: station.lights[source].p, level: 1 });
    }
  }

  /** The next update jumps to the right state instead of fading, for a new run. */
  reset(): void {
    this.settled = false;
  }

  /** Eases every lamp towards its state and stores its level in `gain`, indexed like the station's lights. */
  update(game: any, dt: number, gain: Float32Array): void {
    const needsHealth = !game || game.player.health < 100;
    const needsAmmo = !game || game.signals.charges !== 2 || game.arsenal.canRefill();
    for (const lamp of this.list) {
      // The title screen has no run to report on and keeps every crate lit.
      const supply = game?.supplies[lamp.supply];
      const target = !supply || (supply.ready && (supply.kind === 'health' ? needsHealth : needsAmmo)) ? 1 : 0;
      if (lamp.level === target) continue;
      if (!this.settled) lamp.level = target;
      else if (target) lamp.level = Math.min(1, lamp.level + dt * LAMP_RISE_RATE);
      else lamp.level = Math.max(0, lamp.level - dt * LAMP_FALL_RATE);
      gain[lamp.source] = lamp.level;
      this.revision++;
    }
    this.settled = !!game;
  }

  /** Appends the dimmed crates to the broken-light block that starts at `offset` and already holds `count` lights. */
  write(target: Float32Array, offset: number, count: number): void {
    this.written = this.revision;
    let cursor = offset + 4 + count * 12;
    for (const { position, level } of this.list) {
      if (level === 1) continue;
      target[cursor] = position[0];
      target[cursor + 1] = position[1] - CAPSULE_DROP;
      target[cursor + 2] = position[2];
      target[cursor + 3] = CAPSULE_RADIUS;
      target[cursor + 4] = 0;
      target[cursor + 5] = 0;
      target[cursor + 6] = CAPSULE_HALF_LENGTH;
      target[cursor + 7] = 1 / CAPSULE_HALF_LENGTH ** 2;
      target[cursor + 8] = level;
      target[cursor + 9] = 0;
      target[cursor + 10] = 0;
      target[cursor + 11] = SUPPLY_LAMP_STAMP;
      cursor += 12;
      count++;
    }
    target[offset] = count;
  }
}
