import { matchBlackoutScheduleToFixtures } from './train-glass-station-fire';
import { t } from '../i18n';

interface Point3 {
  x: number;
  y: number;
  z: number;
}

interface BrokenLightRecord {
  fixture: any;
  event?: any;
  time: number;
  pos: Point3;
  cold?: boolean;
}

export const MAX_BROKEN_LIGHTS = 48;
export const BROKEN_LIGHT_UNIFORM_FLOATS = 4 + MAX_BROKEN_LIGHTS * 12;

/** True when a point lies within a light fixture's capsule (optionally padded). */
export function pointInLightFixture(fixture: any, point: Point3, padding: number = 0): boolean {
  const [axisX, axisY, axisZ] = fixture.axis;
  const dx = point.x - fixture.p[0];
  const dy = point.y - fixture.p[1];
  const dz = point.z - fixture.p[2];
  const along = Math.max(-1, Math.min(1, (dx * axisX + dy * axisY + dz * axisZ) / (axisX * axisX + axisY * axisY + axisZ * axisZ || 1)));
  return (dx - axisX * along) ** 2 + (dy - axisY * along) ** 2 + (dz - axisZ * along) ** 2 <= (fixture.r + padding) ** 2;
}

/** Tracks which station lights were shot out or tripped, and packs them for the lighting shader. */
export class BrokenStationLights {
  declare list: any[];
  declare down: Uint8Array;
  declare tubes: any[];
  declare breakers: any[];
  declare tripped: BrokenLightRecord[];
  declare broken: BrokenLightRecord[];
  declare fresh: BrokenLightRecord[];
  declare revision: number;
  declare written: number;

  constructor(station: any) {
    this.list = station.fixtures || [];
    if (this.list.length > MAX_BROKEN_LIGHTS) throw Error(t('Increase the broken-light uniform capacity'));
    this.down = new Uint8Array(station.lights.length);
    this.tubes = this.list.filter((fixture) => fixture.kind === 'tube');
    this.breakers = matchBlackoutScheduleToFixtures(this.tubes);
    this.tripped = [];
    this.broken = [];
    this.fresh = [];
    this.revision = 0;
    this.written = -1;
  }

  clear(): void {
    this.down.fill(0);
    this.tripped.length = 0;
    this.broken.length = 0;
    this.fresh.length = 0;
    this.revision++;
  }

  /** Cuts power to a tube (electrical failure rather than a bullet). */
  trip(fixture: any, time: number, now: number): void {
    if (!fixture || this.down[fixture.source]) return;
    const tube = fixture;
    const endOffset = tube.source % 2 ? -0.88 : 0.88;
    const pos = { x: tube.p[0] + endOffset * tube.axis[0], y: tube.p[1] + endOffset * tube.axis[1], z: tube.p[2] + endOffset * tube.axis[2] };
    this.down[tube.source] = 2;
    const record = { fixture: fixture, time: time, pos: pos };
    this.broken.push(record);
    if (now - time < 0.15) this.tripped.push(record);
    this.revision++;
  }

  advance(game: any): void {
    this.tripped.length = 0;
    if (!game) return;
    const { time, line, hud } = game;
    for (const arc of line?.damage?.arcs || []) {
      if (!arc.fired || time < arc.begin + 0.122) continue;
      let nearestTube: any;
      let nearestDistanceSq = Infinity;
      for (const tube of this.tubes) {
        const distanceSq = (tube.p[0] - arc.x) ** 2 + (tube.p[2] - arc.z) ** 2;
        if (distanceSq < nearestDistanceSq) {
          nearestDistanceSq = distanceSq;
          nearestTube = tube;
        }
      }
      this.trip(nearestTube, arc.begin + 0.122, time);
    }
    if (hud.mode === 'arcade') {
      for (const { wave, delay, fixture } of this.breakers) {
        if (wave > hud.wave) break;
        const tripTime = wave < hud.wave ? time - 10 : (game.arcade?.started ?? time) + delay;
        if (time >= tripTime) this.trip(fixture, tripTime, time);
      }
    }
  }

  /** Breaks the first intact fixture each glass impact landed on. */
  hit(events: any[], time: number): void {
    this.fresh.length = 0;
    for (const event of events) {
      if (event.type !== 'impact' || event.material !== 'glass' || event.window || event.exit || event.movingTrain || !event.pos) continue;
      for (const fixture of this.list) {
        if (this.down[fixture.source] === 1 || !pointInLightFixture(fixture, event.pos)) continue;
        const wasTripped = this.down[fixture.source] === 2;
        this.down[fixture.source] = 1;
        const normal = event.normal || { x: 0, y: 0, z: 0 };
        const impactPos = event.pos;
        const pos = { x: impactPos.x + 0.018 * normal.x, y: impactPos.y + 0.018 * normal.y, z: impactPos.z + 0.018 * normal.z };
        const record = { fixture: fixture, event: event, time: time, pos: pos, cold: wasTripped };
        this.fresh.push(record);
        if (wasTripped) this.broken[this.broken.findIndex((entry) => entry.fixture === fixture)] = record;
        else this.broken.push(record);
        this.revision++;
        break;
      }
    }
  }

  /** Writes the broken-light block (count, then 12 floats per light) into the uniform array. */
  write(target: Float32Array, offset: number): void {
    if (this.written === this.revision) return;
    this.written = this.revision;
    target[offset] = this.broken.length;
    let cursor = offset + 4;
    for (const { fixture, event, time, pos, cold } of this.broken) {
      const [axisX, axisY, axisZ] = fixture.axis;
      const origin = event?.pos || pos;
      const stamp = event ? (cold ? -0.5 : time) : -1 - Math.max(0, time);
      target.set([...fixture.p, fixture.r, axisX, axisY, axisZ, 1 / (axisX * axisX + axisY * axisY + axisZ * axisZ || 1), origin.x, origin.y, origin.z, stamp], cursor);
      cursor += 12;
    }
  }

  disconnected(point: Point3, padding: number = 0.05): boolean {
    return this.broken.some((entry) => pointInLightFixture(entry.fixture, point, padding));
  }
}
