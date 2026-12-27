import { STATION_EAST_WALL_OPENINGS, STATION_FLOOR_ELLIPSE_ZONES, STATION_HALL_HALF_WIDTH, STATION_STAIR_Z_POSITIONS, STATION_TRACK_BED_Y, STATION_VAULT_CROWN_Y, STATION_VAULT_SPRING_Y } from './station-layout-collision';
import { clampSim, clonePoint3, horizontalDistance, raisePoint3, smoothstepUnit, wrapAngleSim } from './sim-math-box-colliders';
import { TRAIN_ARRIVAL_DOOR_STANDOFF } from './train-glass-station-fire';

// Scripted ways an enemy gets into the station: climbing the tunnel vault and
// dropping, crawling over the platform sill or through the kiosk glass, and
// stepping out of a train door.

export const GLASS_BREACH_Z_SLOTS = [-5.42, -1.57, 0.33, 5.98, 9.82];
export const SILL_CRAWL_Z_SLOTS = [-4.15, -0.27, 2.61, 5.25, 9.79];
export const WALL_CLIMB_Z_SLOTS = [
  -28.74, -25.3, -22.9, -18.67, -15.33, -11.22, -9.17, -4.77, -2.63, 2.07, 4.54, 9.56, 11.74, 15.24, 18.52,
  22.47, 24.72, 28.59,
];
export const ENTRY_PI = Math.PI;
export const ENTRY_HALF_PI = ENTRY_PI * 0.5;
export const VAULT_ARCH_RISE = STATION_VAULT_CROWN_Y - STATION_VAULT_SPRING_Y;
export const lerpEntryValue = (from: number, to: number, amount: number): number => from + (to - from) * amount;
export const smoothstepUnitEnemyEntry = (value: number): number => smoothstepUnit(clampSim(value, 0, 1));
export const bearingFromDelta = (dx: number, dz: number): number => Math.atan2(dx, dz);
export const vaultSurfaceNormalAngle = (angle: number): number =>
  Math.atan2(STATION_HALL_HALF_WIDTH * Math.sin(angle), VAULT_ARCH_RISE * Math.cos(angle));
export const VAULT_ARC_LENGTH_TABLE = new Float32Array(97);
for (let index = 1; index < VAULT_ARC_LENGTH_TABLE.length; index++) {
  const step = ENTRY_HALF_PI / (VAULT_ARC_LENGTH_TABLE.length - 1);
  const midAngle = (index - 0.5) * step;
  VAULT_ARC_LENGTH_TABLE[index] =
    VAULT_ARC_LENGTH_TABLE[index - 1] + step * Math.hypot(STATION_HALL_HALF_WIDTH * Math.sin(midAngle), VAULT_ARCH_RISE * Math.cos(midAngle));
}

/** Inverse of the vault arc-length table: arc length along the ellipse -> ellipse angle. */
export function vaultAngleAtArcLength(arcLength: number): number {
  let index = 1;
  while (index < VAULT_ARC_LENGTH_TABLE.length - 1 && VAULT_ARC_LENGTH_TABLE[index] < arcLength) index++;
  const fraction = clampSim((arcLength - VAULT_ARC_LENGTH_TABLE[index - 1]) / (VAULT_ARC_LENGTH_TABLE[index] - VAULT_ARC_LENGTH_TABLE[index - 1]), 0, 1);
  return ((index - 1 + fraction) * ENTRY_HALF_PI) / (VAULT_ARC_LENGTH_TABLE.length - 1);
}

export const CLIMB_WALL_STRAIGHT_LENGTH = STATION_VAULT_SPRING_Y - 1.02;

/** Places a climbing enemy on the wall/vault surface at the given distance along its climb path. */
export function placeClimberOnVault(enemy: any, entry: any, length: number): void {
  const side = entry.side;
  if (length < CLIMB_WALL_STRAIGHT_LENGTH) {
    const inset = 0.05 * smoothstepUnitEnemyEntry((length - CLIMB_WALL_STRAIGHT_LENGTH + 0.63) / 0.63);
    enemy.x = side * (STATION_HALL_HALF_WIDTH - 0.016 - inset);
    enemy.y = 1.02 + length;
    enemy.tilt = -ENTRY_HALF_PI;
  } else {
    const angle = vaultAngleAtArcLength(length - CLIMB_WALL_STRAIGHT_LENGTH);
    const normalAngle = vaultSurfaceNormalAngle(angle);
    const inset = 0.016 + 0.05 * smoothstepUnitEnemyEntry(1 - angle / 0.28);
    enemy.x = side * (STATION_HALL_HALF_WIDTH * Math.cos(angle) - inset * Math.cos(normalAngle));
    enemy.y = STATION_VAULT_SPRING_Y + VAULT_ARCH_RISE * Math.sin(angle) - inset * Math.sin(normalAngle);
    enemy.tilt = -ENTRY_HALF_PI - normalAngle;
  }
  enemy.z = entry.z;
  enemy.yaw = ENTRY_HALF_PI * side;
  const lean = -enemy.tilt - ENTRY_HALF_PI;
  const surface = (entry.surface ??= { a: STATION_HALL_HALF_WIDTH, b: VAULT_ARCH_RISE });
  surface.x = Math.abs(enemy.x);
  surface.y = enemy.y - STATION_VAULT_SPRING_Y;
  surface.cos = Math.cos(lean);
  surface.sin = Math.sin(lean);
}

/** True when an enemy may land/emerge at (x, z): free floor, away from the player and other enemies, on the nav grid. */
export function isEntryLandingFree(sim: any, x: number, z: number, minPlayerDistance: number = 3.8): boolean {
  const nav = sim.nav;
  const point = { x: x, z: z };
  const ground = nav.ground(x, z);
  if (
    !nav.free(x, z, ground, 0.34) ||
    horizontalDistance(point, sim.player) < minPlayerDistance ||
    sim.enemies.some((other: any) => other.death < 0 && horizontalDistance(other, point) < 1.74)
  )
    return false;
  const cell = nav.nearest(point, true);
  return cell >= 0 && Math.hypot(nav.x(cell) - x, nav.z(cell) - z) < 0.41;
}

/** How far in front of the player's view a point is (1 = dead ahead, -1 = behind). */
export function playerViewAlignment(sim: any, x: number, z: number): number {
  const player = sim.player;
  const dx = x - player.x;
  const dz = z - player.z;
  return -(dx * Math.sin(player.yaw) + dz * Math.cos(player.yaw)) / Math.max(0.1, Math.hypot(dx, dz));
}

/** Picks the best z slot for a crawler entry at the given x, preferring the wanted distance and spots out of view. */
export function pickCrawlerEntrySlot(
  sim: any,
  enemy: any,
  slots: number[],
  x: number,
  wantedDistance: number,
): number | undefined {
  let best: number | undefined;
  let bestScore = Infinity;
  for (const z of slots) {
    const distance = horizontalDistance({ x: x, z: z }, sim.player);
    if (distance > 21.5) continue;
    const score =
      Math.abs(distance - wantedDistance) + 0.87 * Math.sin(z + enemy.seed) - 3.14 * playerViewAlignment(sim, x, z);
    if (score < bestScore && isEntryLandingFree(sim, x, z)) {
      best = z;
      bestScore = score;
    }
  }
  return best;
}

export function hasStationEntryRoutes(sim: any): boolean {
  return !!sim.world?.eastLine;
}

/** Starts a wall-climb entry on the player's side of the station; false when no climb slot is usable. */
export function beginWallClimbEntry(sim: any, enemy: any): boolean {
  const side = sim.player.x > 0 ? 1 : -1;
  let entry: any = null;
  let bestScore = Infinity;
  for (const z of WALL_CLIMB_Z_SLOTS) {
    if (
      side < 0
        ? STATION_STAIR_Z_POSITIONS.some((blockedZ: number) => Math.abs(z - blockedZ) < 2.51)
        : STATION_EAST_WALL_OPENINGS.some(([blockedZ, width]: number[]) => Math.abs(z - blockedZ) < width * 0.5 + 0.59)
    )
      continue;
    let landingX = 6.52 + (enemy.seed % 7) * 0.097;
    for (const obstacle of STATION_FLOOR_ELLIPSE_ZONES) {
      if (Math.abs(z - obstacle.z) < obstacle.rz + 0.64)
        landingX = Math.max(landingX, side * obstacle.x + obstacle.rx + 1.02);
    }
    const x = landingX * side;
    const distance = horizontalDistance(sim.player, { x: x, z: z });
    if (
      distance > 15.5 ||
      !isEntryLandingFree(sim, x, z, 2.5) ||
      sim.enemies.some((other: any) => other.entry?.kind === 'climb' && other.entry.z === z)
    )
      continue;
    const score =
      Math.abs(distance - 5.72) + 1.21 * Math.sin(enemy.seed + z) - 2.43 * playerViewAlignment(sim, side * STATION_HALL_HALF_WIDTH, z);
    if (score >= bestScore) continue;
    const angle = Math.acos(landingX / STATION_HALL_HALF_WIDTH);
    const tablePos = clampSim((angle * (VAULT_ARC_LENGTH_TABLE.length - 1)) / ENTRY_HALF_PI, 0, VAULT_ARC_LENGTH_TABLE.length - 1);
    const tableIndex = Math.floor(tablePos);
    entry = {
      kind: 'climb',
      side: side,
      z: z,
      path: CLIMB_WALL_STRAIGHT_LENGTH + lerpEntryValue(VAULT_ARC_LENGTH_TABLE[tableIndex], VAULT_ARC_LENGTH_TABLE[tableIndex + 1], tablePos - tableIndex),
      length: 0,
    };
    bestScore = score;
  }
  if (!entry) return false;
  enemy.entry = entry;
  enemy.crawl = 1;
  enemy.airborne = true;
  enemy.speed = 3.18;
  placeClimberOnVault(enemy, entry, 0);
  return true;
}

/** Starts a crawler entry over the platform sill or through the kiosk glass; false when neither has a free slot. */
export function beginCrawlerEntry(sim: any, enemy: any): boolean {
  const preferSill = sim.player.x > -0.25 || ((enemy.seed >>> 2) & 3) === 0;
  for (const sill of [preferSill, !preferSill]) {
    if (sill && sim.line?.last) continue;
    const toX = sill ? 0.016 : -4.69;
    const z = pickCrawlerEntrySlot(sim, enemy, sill ? SILL_CRAWL_Z_SLOTS : GLASS_BREACH_Z_SLOTS, toX, 8);
    if (z !== undefined) {
      enemy.yaw = sill ? ENTRY_HALF_PI : -ENTRY_HALF_PI;
      enemy.x = sill ? -0.95 : -2.48;
      enemy.y = sill ? STATION_TRACK_BED_Y : 1.004;
      enemy.z = z;
      enemy.airborne = !sill;
      enemy.crawl = 1;
      enemy.slink = 1;
      enemy.speed = 1.78;
      enemy.entry = {
        kind: sill ? 'sill' : 'glass',
        elapsed: 0,
        duration: sill ? 0.65 : 1.26,
        start: enemy.x,
        to: toX,
      };
      return true;
    }
  }
  return false;
}

/** Sets up the entry maneuver for a freshly spawned enemy from its spawn point and role. */
export function assignEnemyEntry(sim: any, enemy: any, role: string | undefined, spawnPoint: any): void {
  if (spawnPoint.train) {
    enemy.passenger = true;
    if (!spawnPoint.door) return;
    const { door: door } = spawnPoint;
    const landing = clonePoint3(enemy);
    const side = door.x < 1 ? -1 : 1;
    enemy.x = door.x - side * (spawnPoint.arrival ? TRAIN_ARRIVAL_DOOR_STANDOFF : 0.38);
    enemy.y = door.y;
    enemy.z = door.z;
    enemy.yaw = ENTRY_HALF_PI * side;
    enemy.speed = Math.max(1.15, enemy.maxSpeed);
    enemy.airborne = side < 0;
    const duration = clampSim(horizontalDistance(enemy, landing) / enemy.speed, side < 0 ? 0.67 : 0.33, 0.93);
    enemy.entry = { kind: 'door', elapsed: 0, duration: duration, start: clonePoint3(enemy), to: landing };
    if (spawnPoint.arrival) {
      enemy.entry.arrival = true;
      enemy.entry.door = door;
      const holdUntil = [0.432, enemy.type === 'runner' ? 0.705 : 0.531, 0.866][spawnPoint.order] || 0;
      enemy.entry.hold = Math.max(0, holdUntil - sim.line.elapsed);
      if (!holdUntil) {
        const turn = sim.player.z > door.z ? -1 : 1;
        enemy.x = door.x - 1.315;
        enemy.z = door.z + turn * 0.819;
        enemy.yaw = turn > 0 ? ENTRY_PI : 0;
        enemy.entry.start = clonePoint3(enemy);
        enemy.entry.turn = turn;
      }
      enemy.entry.duration =
        (holdUntil ? 0 : 0.335) + (enemy.type === 'runner' ? 0.59 : 0.842) + (0.093 * (enemy.seed % 13)) / 13;
      enemy.speed = 0;
    }
  } else if (hasStationEntryRoutes(sim)) {
    if (role === 'climber') beginWallClimbEntry(sim, enemy);
    if (role === 'crawler') beginCrawlerEntry(sim, enemy);
  }
}

/** Moves a scripted enemy by a displacement and derives its velocity and travelled distance from it. */
export function moveScriptedEnemy(enemy: any, dt: number, dx: number, dz: number, dy: number = 0): void {
  const moved = Math.hypot(dx, dz, dy);
  enemy.distance += moved;
  enemy.speed = clampSim(moved / dt, 0, 6.45);
  enemy.vx = dx / dt;
  enemy.vz = dz / dt;
  enemy.vy = dy / dt;
  enemy.x += dx;
  enemy.y += dy;
  enemy.z += dz;
}

/** Ends an entry maneuver and hands the enemy back to normal steering after a short recovery. */
export function finishEnemyEntry(enemy: any, recover: number): void {
  enemy.entry = null;
  enemy.vy = 0;
  enemy.airborne = false;
  enemy.slink = enemy.tilt = enemy.leap = enemy.cling = 0;
  enemy.target = null;
  enemy.guideIn = enemy.pushX = enemy.pushZ = 0;
  enemy.recover = Math.max(recover, enemy.recover);
  enemy.vx = clampSim(enemy.vx, -2.4, 2.4);
  enemy.vz = clampSim(enemy.vz, -2.4, 2.4);
}

/** Finds where a climber pounces to: toward the player's predicted position, pulled back until the landing is clear. */
export function findPounceLanding(sim: any, enemy: any, side: number): { x: number; y: number; z: number } {
  const player = sim.player;
  const nav = sim.nav;
  let dx = clampSim(player.x * side + 0.29 * (player.vx || 0) * side, 4.25, 8.23) * side - enemy.x;
  let dz = clampSim(player.z + 0.29 * (player.vz || 0) - enemy.z, -6.76, 6.76);
  const shorten = Math.max(0, 1 - 1.035 / Math.max(0.001, Math.hypot(dx, dz)));
  dx *= shorten;
  dz *= shorten;
  for (let attempt = 0; attempt < 10; attempt++) {
    const fraction = 1 - attempt / 10;
    const x = enemy.x + dx * fraction;
    const z = clampSim(enemy.z + dz * fraction, -28.75, 28.75);
    const ground = nav.ground(x, z);
    if (
      !(Math.abs(ground) > 0.12 || !nav.free(x, z, ground, 0.365)) &&
      nav.clear({ x: x, y: ground + 1, z: z }, { x: enemy.x, y: enemy.y - 0.9, z: enemy.z })
    )
      return { x: x, y: ground, z: z };
  }
  return { x: enemy.x, y: nav.ground(enemy.x, enemy.z), z: enemy.z };
}

/** Switches a climber from clinging to dropping (a pounce, or a straight fall when aborted). */
export function beginClimberDrop(sim: any, enemy: any, climb: any, abort: boolean = false): void {
  const start = clonePoint3(enemy);
  const landing = abort
    ? { x: enemy.x, y: sim.nav.ground(enemy.x, enemy.z), z: enemy.z }
    : findPounceLanding(sim, enemy, climb.side);
  const landingYaw = horizontalDistance(start, landing) < 0.03 ? enemy.yaw : bearingFromDelta(landing.x - enemy.x, landing.z - enemy.z);
  const duration = Math.sqrt((Math.max(0.001, start.y - landing.y) * 2) / 11.86);
  enemy.entry = {
    kind: 'drop',
    start: start,
    to: landing,
    abort: abort,
    tilt: enemy.tilt,
    yaw: enemy.yaw,
    turn: wrapAngleSim(landingYaw - enemy.yaw),
    elapsed: 0,
    duration: duration,
  };
  sim.emit('pounce', { id: enemy.id, pos: start, kind: enemy.type, to: landing });
}

/** Climb entry: scale the wall, cling briefly at the top, then drop; a stunned climber falls off. */
export function tickClimbEntry(sim: any, enemy: any, climb: any, dt: number): void {
  const before = clonePoint3(enemy);
  if (climb.length < climb.path) {
    climb.length = Math.min(climb.path, climb.length + dt * 3.47);
    placeClimberOnVault(enemy, climb, climb.length);
    enemy.speed = 3.47;
    enemy.vx = (enemy.x - before.x) / dt;
    enemy.vy = (enemy.y - before.y) / dt;
    enemy.distance += Math.hypot(before.x - enemy.x, before.y - enemy.y);
    if (climb.length >= climb.path) {
      climb.wait = 0.445;
      sim.emit('attack', { id: enemy.id, kind: enemy.type, pos: clonePoint3(enemy) });
    }
  } else {
    enemy.vx = enemy.vy = 0;
    enemy.cling = smoothstepUnitEnemyEntry(1 - climb.wait / 0.445);
    enemy.speed *= Math.exp(-14 * dt);
    climb.wait -= dt;
    if (climb.wait <= 0) beginClimberDrop(sim, enemy, climb);
  }
  if (enemy.entry === climb && enemy.stun > 0.13) {
    const ground = sim.nav.ground(enemy.x, enemy.z);
    if (Math.abs(enemy.x) < 8.49 && sim.nav.free(enemy.x, enemy.z, ground, 0.32)) beginClimberDrop(sim, enemy, climb, true);
  }
}

/** Drop entry: arc from the wall to the landing spot and hit the player if the pounce connects. */
export function tickDropEntry(sim: any, enemy: any, drop: any, progress: number, dt: number): void {
  const { start: start, to: landing } = drop;
  if (enemy.stun > 0.08) drop.abort = true;
  const xProgress = Math.abs(landing.x) < 5.78 ? progress * progress * progress : progress;
  moveScriptedEnemy(
    enemy,
    dt,
    lerpEntryValue(start.x, landing.x, xProgress) - enemy.x,
    lerpEntryValue(start.z, landing.z, progress) - enemy.z,
    lerpEntryValue(start.y, landing.y, progress * progress) - enemy.y,
  );
  enemy.tilt = lerpEntryValue(drop.tilt, -2 * ENTRY_PI, smoothstepUnitEnemyEntry(progress * 1.12));
  enemy.yaw = wrapAngleSim(drop.yaw + drop.turn * smoothstepUnitEnemyEntry(progress * 1.27));
  enemy.leap = Math.sin(ENTRY_PI * progress);
  enemy.cling *= Math.exp(-10 * dt);
  if (progress < 1) return;
  const player = sim.player;
  if (
    !drop.abort &&
    enemy.stun <= 0 &&
    horizontalDistance(player, enemy) < 1.34 &&
    Math.abs(player.y - enemy.y) < 1.12 &&
    sim.nav.clear(raisePoint3(enemy, 0.62), raisePoint3(player, 0.94))
  )
    player.hurt(sim, enemy, 22);
  enemy.supine = 0.31;
  finishEnemyEntry(enemy, drop.abort ? 0.92 : 0.72);
}

/** Opening-train door entry: step out of the arriving coach, slowing and ducking when the player blocks the doorway. */
export function tickArrivalDoorEntry(sim: any, enemy: any, entry: any, dt: number): void {
  const player = sim.player;
  const toPlayerX = player.x - enemy.x;
  const toPlayerZ = player.z - enemy.z;
  const playerDistSq = toPlayerX * toPlayerX + toPlayerZ * toPlayerZ;
  if (
    entry.check === undefined &&
    toPlayerX > 0 &&
    playerDistSq < 1.17 &&
    enemy.x < entry.door.x + 0.28 &&
    Math.abs(enemy.y - player.y) < 1.45
  ) {
    entry.check = 0;
    const stopX = Math.max(player.x - 0.731, entry.door.x + 0.313);
    entry.short = clampSim(entry.to.x - stopX, 0, (entry.to.x - enemy.x) * 0.5);
  }
  let hesitation = 0;
  if (entry.check !== undefined) {
    entry.check += dt;
    hesitation = smoothstepUnitEnemyEntry(entry.check / 0.067) * (1 - smoothstepUnitEnemyEntry((entry.check - 0.156) / 0.196));
  }
  const progress = clampSim(((entry.elapsed += dt * (1 - 0.892 * hesitation)) - entry.hold) / entry.duration, 0, 1);
  const turnIn = entry.turn ? smoothstepUnitEnemyEntry(progress / 0.502) : 1;
  const stride = entry.turn ? clampSim((progress - 0.176) / 0.824, 0, 1) : progress;
  const eased = stride * stride * (1.85 - 0.85 * stride);
  const settle = smoothstepUnitEnemyEntry((eased - 0.42) / 0.58);
  const arc = Math.sin(ENTRY_PI * eased);
  const faceOffset = wrapAngleSim(
    bearingFromDelta(
      entry.check === undefined ? player.x - entry.to.x : toPlayerX,
      entry.check === undefined ? player.z - entry.to.z : toPlayerZ,
    ) - ENTRY_HALF_PI,
  );
  const stepDown = smoothstepUnitEnemyEntry((eased - 0.44) / 0.29);
  const shortening = entry.short
    ? Math.max(0, 1 - ((1 - eased) * (entry.to.x - entry.start.x)) / (2 * entry.short))
    : 0;
  const x = lerpEntryValue(entry.start.x, entry.to.x, eased) - (entry.short || 0) * shortening * shortening;
  moveScriptedEnemy(
    enemy,
    dt,
    x - enemy.x,
    lerpEntryValue(lerpEntryValue(entry.start.z, entry.door.z, turnIn), entry.to.z, settle * (1 - 0.73 * shortening)) - enemy.z,
    lerpEntryValue(entry.start.y, entry.to.y, stepDown) - enemy.y,
  );
  enemy.yaw = ENTRY_HALF_PI + (entry.turn || 0) * ENTRY_HALF_PI * (1 - turnIn) + clampSim(faceOffset, -1.03, 1.03) * settle;
  const checkEase = entry.check === undefined ? 0 : smoothstepUnitEnemyEntry((entry.check - 0.05) / 0.12);
  const standUp = 0.83 * (1 - 0.97 * smoothstepUnitEnemyEntry(player.crouch));
  enemy.duct = arc * (enemy.type === 'runner' ? 0.825 : 1.04) * (1 - standUp * Math.max(hesitation, checkEase));
  enemy.focusYaw = clampSim(faceOffset, -0.56, 0.56) * smoothstepUnitEnemyEntry(progress * 2.7) * (1 - 0.66 * settle);
  enemy.menace = arc * 0.23 + 0.57 * hesitation;
  if (!entry.crossed && enemy.x >= entry.door.x) {
    sim.emit('threshold', { id: enemy.id, kind: enemy.type, pos: clonePoint3(entry.door) });
    entry.crossed = true;
  }
  if (progress === 1) {
    if (entry.check !== undefined) enemy.leftSill = sim.time;
    finishEnemyEntry(enemy, 0.098);
  }
}

/** Advances whichever entry maneuver the enemy is in by one tick. */
export function tickEnemyEntry(sim: any, enemy: any, dt: number): void {
  const entry = enemy.entry;
  enemy.stun -= dt;
  if (entry.kind === 'climb') return tickClimbEntry(sim, enemy, entry, dt);
  if (entry.arrival) return tickArrivalDoorEntry(sim, enemy, entry, dt);
  const progress = clampSim((entry.elapsed += dt) / entry.duration, 0, 1);
  if (entry.kind === 'drop') return tickDropEntry(sim, enemy, entry, progress, dt);
  if (entry.kind === 'door') {
    const spanX = entry.to.x - entry.start.x;
    const spanZ = entry.to.z - entry.start.z;
    const fall = enemy.airborne
      ? smoothstepUnitEnemyEntry((progress - 0.35) / 0.65) * clampSim((progress - 0.35) / 0.65, 0, 1)
      : progress;
    moveScriptedEnemy(
      enemy,
      dt,
      entry.start.x + spanX * progress - enemy.x,
      entry.start.z + spanZ * progress * progress - enemy.z,
      lerpEntryValue(entry.start.y, entry.to.y, fall) - enemy.y,
    );
    enemy.yaw = bearingFromDelta(spanX, spanZ * 2 * progress);
    enemy.duct = Math.sin(ENTRY_PI * progress);
  } else {
    const glass = entry.kind === 'glass';
    const bob = glass ? 0.003 * Math.sin(progress * ENTRY_PI) : 0;
    const y = glass ? (1.004 + bob) * (1 - smoothstepUnitEnemyEntry((progress - 0.67) / 0.33)) : STATION_TRACK_BED_Y;
    moveScriptedEnemy(enemy, dt, lerpEntryValue(entry.start, entry.to, progress) - enemy.x, 0, y - enemy.y);
    enemy.slink = 1 - smoothstepUnitEnemyEntry((progress - (glass ? 0.67 : 0.48)) / (glass ? 0.33 : 0.52));
    if (!entry.crossed && progress > 0.066) {
      const breachPos = { x: glass ? -3.486 : -0.47, y: glass ? 1.33 : STATION_TRACK_BED_Y + 0.39, z: enemy.z };
      if (glass) sim.raycast?.breakPane?.(breachPos, 'breach');
      sim.emit('breach', { kind: enemy.type, id: enemy.id, pos: breachPos, glass: glass });
      entry.crossed = true;
    }
  }
  if (progress === 1) finishEnemyEntry(enemy, entry.kind === 'door' ? 0.13 : 0.24);
}
