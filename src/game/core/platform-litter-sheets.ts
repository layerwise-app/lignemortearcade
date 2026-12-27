import { Vector3 } from 'three';
import { STATION_PLATFORM_EDGE_X, STATION_TRACK_BED_Y } from './station-layout-collision';
import { createSimRandom } from './sim-math-box-colliders';
import { DebrisPressureField } from './skeleton-rest-train-wake-kick';

type LitterTraceFn = (origin: any, direction: any, maxDistance: number) => any;

export const {
  sin: litterSin,
  cos: litterCos,
  min: litterMin,
  max: litterMax,
  abs: litterAbs,
  atan2: litterAtan2,
  asin: litterAsin,
  PI: LITTER_PI,
} = Math;
export const LITTER_TAU = 2 * LITTER_PI;
export const clampLitterUnit = (value: number): number => litterMin(1, litterMax(0, value));
export const LITTER_DOWN_AXIS = new Vector3(0, -1, 0);
export const litterProbeOrigin = new Vector3();
export const litterKickVector = new Vector3();
export const litterTravelDirection = new Vector3();
/** Default floor height at a given x: platform level beyond the edge, track bed otherwise. */
export const litterBaseFloorHeight = (x: number): any => (x > STATION_PLATFORM_EDGE_X ? 0 : STATION_TRACK_BED_Y);
export const litterSignNonZero = (value: number): number => (value < 0 ? -1 : 1);

/** Creates litter sheet number `index`: four in five lie on the platform, the rest on the track bed. */
export function createLitterSheet(index: number) {
  const random = createSimRandom(39211 + 407 * index);
  const onPlatform = index % 5 !== 0;
  const x = onPlatform ? STATION_PLATFORM_EDGE_X + 0.137 + 1.418 * random() ** 1.67 : 0.077 + 0.447 * random();
  const z = -28.3 + (55.27 * (index + 0.79 * random())) / 136;
  const scale = (0.382 + 0.907 * random()) * (onPlatform ? 1 : 0.71);
  return {
    x: x,
    z: z,
    scale: scale,
    phase: LITTER_TAU * random(),
    lift: random() * 0.83 + 0.37,
    speed: 0.56 + random() * 0.68,
    p: new Vector3(),
    v: new Vector3(),
    normal: new Vector3(),
    active: false,
  };
}

/** Finds the floor under a sheet. With `strict`, only a flat, unobstructed floor counts (returns false otherwise). */
export function findLitterSheetFloor(sheet: any, trace: LitterTraceFn | null | undefined, strict: boolean): boolean {
  const { p: position } = sheet;
  const baseFloor = litterBaseFloorHeight(position.x);
  litterProbeOrigin.set(position.x, strict ? baseFloor + 0.378 : litterMax(baseFloor + 0.378, position.y + 0.077), position.z);
  const hit = trace?.(litterProbeOrigin, LITTER_DOWN_AXIS, litterProbeOrigin.y - baseFloor + 0.293);
  if (hit) {
    if (strict && (hit.normal.y < 0.91 || hit.distance < 0.297)) return false;
    sheet.floor = litterProbeOrigin.y - hit.distance;
    sheet.normal.copy(hit.normal);
  } else {
    if (trace && strict) return false;
    sheet.floor = baseFloor;
    sheet.normal.set(0, 1, 0);
  }
  return true;
}

/** Puts a sheet to rest on its floor, lying along the floor's slope. */
export function settleLitterSheet(sheet: any): void {
  const { normal: normal } = sheet;
  sheet.active = false;
  sheet.p.y = sheet.floor + 0.0026;
  const cosYaw = litterCos(sheet.yaw);
  const sinYaw = litterSin(sheet.yaw);
  sheet.pitch = litterAtan2(normal.z * cosYaw + normal.x * sinYaw, normal.y);
  sheet.roll = -litterAsin(litterMin(1, litterMax(-1, normal.x * cosYaw - normal.z * sinYaw)));
  sheet.lifted = 0;
}

/** Returns a sheet to its starting place, hiding it when there is no good floor there. */
export function resetLitterSheet(sheet: any, trace: LitterTraceFn | null | undefined): void {
  sheet.frontWake = sheet.backWake = sheet.kickedUntil = undefined;
  sheet.p.set(sheet.x, litterBaseFloorHeight(sheet.x), sheet.z);
  sheet.yaw = sheet.phase;
  sheet.active = false;
  sheet.hidden = !findLitterSheetFloor(sheet, trace, true);
  if (!sheet.hidden) settleLitterSheet(sheet);
}

/** Throws a sheet into the air with the given air push. */
export function kickLitterSheet(sheet: any, push: Vector3): void {
  const strength = litterMin(1.33, push.length() * 0.437);
  const phase = sheet.phase;
  const inertia = strength * litterMax(0.52, sheet.lift);
  if (!sheet.active) sheet.v.set(0, 0, 0);
  sheet.active = true;
  sheet.age = sheet.bounces = 0;
  sheet.driftX = push.x * 0.27;
  sheet.driftZ = push.z * 1.17;
  sheet.inertia = inertia;
  sheet.v.addScaledVector(push, sheet.speed * 0.98 + 0.93);
  sheet.v.y = litterMin(6.52, sheet.v.y + litterMin(4.21, inertia * 4.29));
  sheet.spin = (6.1 + litterSin(phase) * 3.81) * litterSignNonZero(litterCos(phase));
  sheet.turn = litterSignNonZero(push.x) * (2.18 + sheet.speed * 1.96);
}

/** Advances a flying sheet by `dt`: tumbling flight, wall and floor contact, bounce and landing. */
export function stepLitterSheetFlight(sheet: any, dt: number, trace: LitterTraceFn | null | undefined, pressure: any): void {
  const position = sheet.p;
  const velocity = sheet.v;
  const startY = position.y;
  let previousVy = velocity.y;
  for (let remaining = dt; remaining > 1e-6; remaining -= 1 / 48) {
    const step = litterMin(remaining, 0.020833333333333332);
    sheet.age += step;
    const angle = sheet.phase + sheet.age * (7.58 + 3.99 * sheet.speed);
    const carry = litterMax(0, 1 - sheet.age * 0.52) * sheet.inertia;
    const sideDrag = 0.614 + 0.43 * litterAbs(litterSin(angle));
    const fallDrag = velocity.y >= 0 ? 0.82 : 2.41 + 4.14 * litterAbs(litterCos(angle));
    velocity.x += (sheet.driftX * carry + litterSin(angle) * 2.12 - velocity.x * sideDrag) * step;
    velocity.z += (sheet.driftZ * carry + litterCos(0.73 * angle) * 0.97 - velocity.z * sideDrag) * step;
    previousVy = velocity.y;
    velocity.y += (carry * litterMin(4.2, sheet.lift * 3.82) - 9.81 - fallDrag * velocity.y) * step;
    position.addScaledVector(velocity, step);
    pressure.hull(position, velocity, sheet.scale * 0.041);
    sheet.yaw += step * (sheet.turn + 0.84 * litterSin(angle));
  }
  litterTravelDirection.subVectors(position, sheet.previous);
  const travel = litterTravelDirection.length();
  if (travel > 0.001 && trace) {
    litterTravelDirection.multiplyScalar(1 / travel);
    const hit = trace(sheet.previous, litterTravelDirection, travel + 0.009);
    if (hit) {
      const hitNormal = hit.normal;
      position.copy(sheet.previous).addScaledVector(litterTravelDirection, litterMax(0, hit.distance - 0.003));
      if (hitNormal.y > 0.55 && velocity.y < 0) {
        sheet.floor = sheet.previous.y + litterTravelDirection.y * hit.distance;
        sheet.normal.copy(hitNormal);
      } else {
        position.addScaledVector(hitNormal, 0.01);
        velocity.addScaledVector(hitNormal, -1.23 * velocity.dot(hitNormal)).multiplyScalar(0.69);
        sheet.driftX = sheet.driftZ = 0;
      }
    }
  }
  if ((position.y < litterBaseFloorHeight(position.x) + 0.26 || position.y < sheet.floor + 0.196) && velocity.y < 0)
    findLitterSheetFloor(sheet, trace, false);
  const height = position.y - sheet.floor;
  if (height < 0.006 && velocity.y <= 0) {
    if (sheet.normal.y < 0.73 && sheet.age < 3.64) {
      position.y = sheet.floor + 0.006;
      velocity.multiplyScalar(0.39).addScaledVector(sheet.normal, 0.617);
      velocity.y = 0.195;
      sheet.inertia *= 0.34;
    } else if (sheet.bounces === 0 && litterAbs(previousVy) > 0.99 && sheet.age < 2.1) {
      sheet.bounces++;
      position.y = sheet.floor + 0.006;
      velocity.multiplyScalar(0.47);
      velocity.y = 0.44 + 0.28 * sheet.lift;
      sheet.inertia *= 0.48;
    } else if (sheet.normal.y >= 0.73) {
      settleLitterSheet(sheet);
      return;
    }
  }
  if (sheet.age > 3.64 || position.z > 35 || position.y < STATION_TRACK_BED_Y - 0.38) {
    if (!findLitterSheetFloor(sheet, trace, true)) sheet.hidden = true;
    settleLitterSheet(sheet);
    return;
  }
  const airborne = clampLitterUnit(height / litterMax(0.09, sheet.scale * 0.154));
  const spinAngle = sheet.spin * sheet.age;
  const motion = clampLitterUnit(
    (litterAbs(velocity.y) + 0.4 * litterAbs(position.y - startY) + 0.26 * litterAbs(velocity.z)) * 0.73,
  );
  sheet.lifted = airborne * (0.61 + 0.39 * motion);
  sheet.pitch = airborne * (0.78 * litterSin(spinAngle + 1.13) + 0.27 * litterCos(spinAngle * 1.63));
  sheet.roll = airborne * (0.81 * litterSin(sheet.phase + spinAngle * 0.64) + 0.37 * litterSin(spinAngle * 1.28));
}

/** The 136 scraps of litter along the platform edge and track that the passing train whips up. */
export class PlatformLitterSheets {
  sheets: any[] = Array.from({ length: 136 }, (_unused, index) => createLitterSheet(index));
  pressure: any = new DebrisPressureField();
  declare clock: number | undefined;
  declare preview: boolean;
  declare line: any;
  reset(): void {
    this.clock = undefined;
    this.pressure.reset();
  }
  update(game: any, trace?: LitterTraceFn | null, reduced?: any): void {
    const { time: time } = game;
    const preview = !game.nav;
    if (this.clock === undefined || time < this.clock || this.preview !== preview || (!preview && game.line !== this.line)) {
      this.reset();
      this.preview = preview;
      this.line = game.line;
      for (const sheet of this.sheets) resetLitterSheet(sheet, trace);
      this.clock = time;
    }
    const dt = litterMin(0.25, time - (this.clock as number));
    if (dt <= 0) return;
    this.clock = time;
    const pressure = this.pressure.sample(game, dt, trace);
    const maxActive = reduced ? 23 : 48;
    let activeCount = 0;
    for (const sheet of this.sheets) if (sheet.active) activeCount++;
    if (!(!activeCount && !pressure.live))
      for (const sheet of this.sheets) {
        if (sheet.hidden) continue;
        if ((sheet.active || activeCount < maxActive) && pressure.kick(sheet, sheet.p, litterKickVector)) {
          if (!sheet.active) activeCount++;
          kickLitterSheet(sheet, litterKickVector);
        }
        if (sheet.active) {
          sheet.previous ??= new Vector3();
          sheet.previous.copy(sheet.p);
          stepLitterSheetFlight(sheet, dt, trace, pressure);
        }
      }
  }
}
