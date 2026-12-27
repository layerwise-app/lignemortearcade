import { addScaledPoint3, clampSim, clonePoint3, dampToward, horizontalDistance, raisePoint3, wrapAngleSim } from './sim-math-box-colliders';
import { assignEnemyEntry, tickEnemyEntry } from './enemy-entry-maneuvers';

// Per-tick enemy behaviour once on the floor: pursuit steering, melee swipes,
// separation, the boss charge, and the train surge that kills passengers.

export const ENEMY_STATS: Record<
  string,
  { health: number; speed: number; reach: number; swipe: number; damage: number; chest: number }
> = {
  shambler: { health: 102, speed: 1.27, reach: 1.62, swipe: 1.1, damage: 23, chest: 1.24 },
  runner: { health: 79, speed: 3.24, reach: 1.56, swipe: 0.81, damage: 18, chest: 1.11 },
  crawler: { health: 74, speed: 2.33, reach: 1.48, swipe: 0.86, damage: 16, chest: 0.42 },
  boss: { health: 610, speed: 1.79, reach: 2.03, swipe: 1.25, damage: 42, chest: 1.48 },
  brute: { health: 294, speed: 1.62, reach: 1.95, swipe: 1.4, damage: 39, chest: 1.46 },
};
export const ENEMY_COLLISION_RADIUS = 0.255;
export const SWIPE_CONTACT_PHASE = 0.56;

/** Builds a new enemy record of the given type at a spawn point, facing the target. */
export function createEnemyRecord(
  id: number,
  type: string,
  spawnPoint: any,
  facing: any,
  random: () => number,
  wave: number,
): any {
  const stats = ENEMY_STATS[type];
  const yaw = Math.atan2(facing.x - spawnPoint.x, facing.z - spawnPoint.z);
  const maxSpeed = stats.speed * (0.89 + random() * 0.22) * (1 + Math.min(0.25, 0.038 * (wave - 1)));
  return {
    id: id,
    type: type,
    variant: Math.floor(random() * 3),
    seed: Math.floor(random() * 65536),
    x: spawnPoint.x,
    y: spawnPoint.y,
    z: spawnPoint.z,
    yaw: yaw,
    time: 0,
    speed: 0,
    distance: 0,
    attack: 0,
    hit: 0,
    hitSide: 1,
    hitHead: false,
    death: -1,
    maxSpeed: maxSpeed,
    health: stats.health,
    vx: 0,
    vz: 0,
    pushX: 0,
    pushZ: 0,
    target: null,
    guideIn: 0,
    snarlIn: 0.8 + random() * 1.9,
    recover: 0,
    stun: 0,
    limp: 0,
    stuck: 0,
    lure: 0,
    alertUntil: 0,
    braceUntil: 0,
    lastImpact: null,
  };
}

export function emitEnemyEvent(sim: any, eventName: string, enemy: any): void {
  sim.emit(eventName, { id: enemy.id, kind: enemy.type, pos: clonePoint3(enemy) });
}

/** True when the enemy is level with the player and has a clear line from its chest to the player's torso. */
export function enemyCanReachPlayer(sim: any, enemy: any, stats: any): boolean {
  const player = sim.player;
  return (
    Math.abs(enemy.y - player.y) < 1.24 &&
    sim.nav.clear(raisePoint3(enemy, stats.chest), raisePoint3(player, 1.08 - 0.32 * player.crouch))
  );
}

/** Advances a melee swipe; damage lands when the swing passes its contact point with the player still in reach. */
export function tickEnemySwipe(
  sim: any,
  enemy: any,
  stats: any,
  dt: number,
  playerDistance: number,
  playerBearing: number,
): void {
  const previous = enemy.attack;
  enemy.attack += dt / stats.swipe;
  if (
    previous < SWIPE_CONTACT_PHASE &&
    enemy.attack >= SWIPE_CONTACT_PHASE &&
    playerDistance < stats.reach &&
    Math.abs(wrapAngleSim(playerBearing - enemy.yaw)) < 1.08 &&
    enemyCanReachPlayer(sim, enemy, stats)
  )
    sim.player.hurt(sim, enemy, stats.damage);
  if (enemy.attack >= 1) {
    enemy.attack = 0;
    enemy.recover = 0.38 + stats.swipe * 0.19;
  }
}

/** Opening rush: bends a fast runner's heading around slower passengers ahead of it. */
export function weaveAroundSlowerPassengers(sim: any, enemy: any, heading: number, room: number): number {
  const sin = Math.sin(heading);
  const cos = Math.cos(heading);
  const roomScale = clampSim(room * 0.65, 0, 1);
  let offset = 0;
  for (const other of sim.enemies) {
    if (
      other === enemy ||
      !other.passenger ||
      other.death >= 0 ||
      other.entry ||
      other.maxSpeed > enemy.maxSpeed - 0.58 ||
      Math.abs(other.y - enemy.y) > 0.48
    )
      continue;
    const dx = other.x - enemy.x;
    const dz = other.z - enemy.z;
    const ahead = dx * sin + dz * cos;
    const lateral = dx * cos - dz * sin;
    if (ahead < -0.78 || ahead > 2.65 || Math.abs(lateral) > 1.52) continue;
    const passSide = lateral > 0 ? -1 : 1;
    const closingSpeed = enemy.maxSpeed - (other.vx * sin + other.vz * cos);
    const lateralDrift =
      clampSim(ahead / Math.max(0.5, closingSpeed), 0.06, 0.53) * (other.vx * cos - other.vz * sin);
    const overlap = clampSim(1.09 + passSide * (lateral + lateralDrift), 0, 0.92);
    const aheadWindow = clampSim(2.65 - ahead, 0, 1) * clampSim((ahead + 0.78) * 1.61, 0, 1);
    const swerve = overlap * 0.82 * aheadWindow * roomScale;
    if (swerve <= Math.abs(offset)) continue;
    const swervedHeading = heading + passSide * swerve;
    const probe = { x: enemy.x + Math.sin(swervedHeading) * 0.87, z: enemy.z + Math.cos(swervedHeading) * 0.87 };
    if (sim.nav.walkable(enemy, probe, 0.33, 0.287)) offset = passSide * swerve;
  }
  return heading + offset;
}

/** Pursuit tick: picks a waypoint, turns, attacks, and sets the wanted velocity. Returns the wanted speed. */
export function steerEnemyPursuit(sim: any, enemy: any, stats: any, dt: number): number {
  const { player: player } = sim;
  const toPlayerX = player.x - enemy.x;
  const toPlayerZ = player.z - enemy.z;
  const playerDistance = Math.hypot(toPlayerX, toPlayerZ);
  const playerBearing = Math.atan2(toPlayerX, toPlayerZ);
  const lure = sim.signals.attention(sim, enemy, playerDistance);
  const flow = lure ? lure.flow : sim.nav;
  const goal = lure ? lure.goal : player;
  if ((lure?.id || 0) !== enemy.lure) {
    enemy.guideIn = 0;
    enemy.target = null;
    enemy.lure = lure?.id || 0;
  }
  enemy.guideIn -= dt;
  enemy.recover -= dt;
  enemy.stun -= dt;
  enemy.limp -= dt;
  enemy.snarlIn -= dt;
  if (enemy.snarlIn <= 0 && playerDistance < 23 && !enemy.attack) {
    emitEnemyEvent(sim, 'snarl', enemy);
    enemy.cryAt = sim.time;
    enemy.snarlIn = 4.5 + sim.calls() * 7;
  }
  if (enemy.attack > 0) {
    tickEnemySwipe(sim, enemy, stats, dt, playerDistance, playerBearing);
  } else if (
    enemy.stun <= 0 &&
    enemy.recover <= 0 &&
    playerDistance < stats.reach - 0.28 &&
    Math.abs(wrapAngleSim(playerBearing - enemy.yaw)) < 1.15 &&
    enemyCanReachPlayer(sim, enemy, stats)
  ) {
    enemy.attack = 1e-4;
    sim.emit('attack', {
      id: enemy.id,
      kind: enemy.type,
      pos: clonePoint3(enemy),
      contact: stats.swipe * SWIPE_CONTACT_PHASE,
    });
  }
  if (!enemy.target || enemy.guideIn <= 0 || horizontalDistance(enemy, enemy.target) < 0.13) {
    enemy.guideIn = 0.12 + (enemy.seed % 7) * 0.007;
    enemy.target = flow.waypoint(enemy, goal);
    if (sim.director.hard && enemy.target === player && playerDistance > 2.08 && player.grounded) {
      const lead = enemy.type === 'runner' ? 0.28 : 0.17;
      const predicted = { x: player.x + player.vx * lead, z: player.z + player.vz * lead };
      if (flow.walkable(enemy, predicted)) enemy.target = predicted;
    }
    if (enemy.stuck > 0.45 && playerDistance > stats.reach) {
      const cell = flow.nearest(enemy, true);
      if (cell >= 0) {
        const targetCell = enemy.stuck < 0.72 ? cell : flow.next[cell];
        enemy.target = { x: flow.x(targetCell), z: flow.z(targetCell) };
      }
      if (enemy.stuck > 1.25) enemy.stuck = 0;
    }
  }
  const toTargetX = enemy.target.x - enemy.x;
  const toTargetZ = enemy.target.z - enemy.z;
  let heading = enemy.attack || playerDistance < 1.1 ? playerBearing : Math.atan2(toTargetX, toTargetZ);
  if (
    sim.line?.opening &&
    enemy.passenger &&
    enemy.type === 'runner' &&
    playerDistance > stats.reach &&
    !lure &&
    !enemy.attack &&
    enemy.stun <= 0 &&
    enemy.stuck < 0.21
  ) {
    const weaved = weaveAroundSlowerPassengers(sim, enemy, heading, playerDistance - stats.reach);
    const turnLimit = clampSim(wrapAngleSim(weaved - enemy.yaw), -0.46, 0.46);
    heading = dampToward(weaved - turnLimit, weaved, 19, dt);
  }
  if (enemy.attack < 0.31) {
    const maxTurn = (enemy.type === 'brute' ? 5.2 : 8.8) * dt;
    enemy.yaw = wrapAngleSim(enemy.yaw + clampSim(wrapAngleSim(heading - enemy.yaw), -maxTurn, maxTurn));
  }
  const lookBearing = lure ? Math.atan2(goal.x - enemy.x, goal.z - enemy.z) : playerBearing;
  const lookYaw = clampSim(wrapAngleSim(lookBearing - enemy.yaw), -0.68, 0.68);
  const lookPitch = Math.atan2(
    enemy.y + stats.chest + 0.35 - (lure ? flow.ground(goal.x, goal.z) + 0.23 : player.y + 1.55 - 0.34 * player.crouch),
    Math.max(0.92, playerDistance),
  );
  enemy.focusYaw = dampToward(enemy.focusYaw || 0, lookYaw, 12, dt);
  enemy.focusPitch = dampToward(enemy.focusPitch || 0, clampSim(lookPitch, -0.44, 0.57), 9, dt);
  enemy.intent = (enemy.seed >>> 6) & 3;
  enemy.menace = dampToward(enemy.menace || 0, lure ? 0.08 : clampSim((4.2 - playerDistance) * 0.42, 0, 1), 6, dt);
  let wantedSpeed = enemy.maxSpeed * (enemy.limp > 0 ? 0.56 : 1);
  if (enemy.rage) wantedSpeed *= 1.31;
  if (enemy.stun > 0) {
    wantedSpeed = 0;
  } else if (enemy.attack) {
    wantedSpeed = enemy.attack > 0.15 && enemy.attack < 0.54 ? Math.min(1.45, wantedSpeed * 0.58) : 0;
  } else if (playerDistance < 0.86) {
    wantedSpeed = 0;
  } else if (enemy.recover > 0) {
    wantedSpeed *= 0.65;
  } else if (sim.director.remaining <= 2 && playerDistance > 9) {
    wantedSpeed *= 1.22;
  }
  if (enemy.leftSill && sim.time - enemy.leftSill < 1.48) wantedSpeed *= clampSim((playerDistance - 0.77) * 3, 0, 1);
  if (lure) {
    const goalDistance = horizontalDistance(enemy, goal);
    const standOff = 0.63 + (enemy.seed % 6) * 0.064;
    wantedSpeed *=
      clampSim((goalDistance - standOff) * 1.27, 0, 1) * clampSim(Math.cos(heading - enemy.yaw), 0.16, 1);
  }
  const moveHeading = enemy.attack ? enemy.yaw : heading;
  let wantedVx = Math.sin(moveHeading) * wantedSpeed;
  let wantedVz = Math.cos(moveHeading) * wantedSpeed;
  for (const other of sim.enemies) {
    if (other === enemy || other.death >= 0 || Math.abs(enemy.y - other.y) > 1) continue;
    const awayX = enemy.x - other.x;
    const awayZ = enemy.z - other.z;
    const distSq = awayX * awayX + awayZ * awayZ;
    if (distSq > 1.38 || distSq < 1e-8) continue;
    const dist = Math.sqrt(distSq);
    const repel = Math.max(0, 0.96 - dist) * (enemy.attack ? 1.88 : 4.75) + Math.max(0, 0.56 - dist) * 23;
    wantedVx += (awayX * repel) / dist;
    wantedVz += (awayZ * repel) / dist;
  }
  if (playerDistance < 0.67 && playerDistance > 1e-6) {
    const backOff = ((0.67 - playerDistance) * 29) / playerDistance;
    wantedVx -= toPlayerX * backOff;
    wantedVz -= toPlayerZ * backOff;
  }
  enemy.vx = dampToward(enemy.vx, wantedVx, 17, dt);
  enemy.vz = dampToward(enemy.vz, wantedVz, 17, dt);
  return wantedSpeed;
}

/** Moves an enemy through the nav collision, follows the floor height and tracks stride distance and stuck time. */
export function moveEnemyOnNav(sim: any, enemy: any, dt: number, wantedSpeed: number): void {
  const startX = enemy.x;
  const startZ = enemy.z;
  const nav = sim.nav;
  const ground = nav.ground(enemy.x, enemy.z);
  const floorY = nav.slide(
    enemy,
    dt * (enemy.vx + enemy.pushX),
    dt * (enemy.vz + enemy.pushZ),
    ENEMY_COLLISION_RADIUS,
    1.75,
    1.18,
    ground,
  );
  enemy.pushX *= Math.exp(-7 * dt);
  enemy.pushZ *= Math.exp(-7 * dt);
  const rise = floorY - enemy.y;
  enemy.y += clampSim(rise, -5.3 * dt, 3.95 * dt);
  if (enemy.death >= 0) return;
  const moved = Math.hypot(enemy.x - startX, enemy.z - startZ);
  enemy.distance += moved / (1 + 0.91 * (enemy.drive || 0));
  enemy.speed = dampToward(enemy.speed, Math.min(6.6, moved / dt), 17, dt);
  enemy.stuck = moved < 0.16 * dt && wantedSpeed > 0.6 ? enemy.stuck + dt : 0;
}

/** Ticks every enemy: corpses, surge deaths, entry maneuvers, the boss charge and normal pursuit. Keeps at most 4 corpses. */
export function tickEnemies(sim: any, dt: number): void {
  const enemies = sim.enemies;
  let corpseCount = 0;
  let oldestCorpse: any = null;
  for (let index = enemies.length - 1; index >= 0; index--) {
    const enemy = enemies[index];
    enemy.time = sim.time;
    enemy.hit = Math.max(0, enemy.hit - dt * 3.7);
    if (enemy.death >= 0) {
      enemy.death += dt;
      if (enemy.death > 5) {
        enemies.splice(index, 1);
        continue;
      }
      corpseCount++;
      if (!oldestCorpse || enemy.death > oldestCorpse.death) oldestCorpse = enemy;
      const train = sim.nav.train;
      if (enemy.entry?.kind === 'door' && train?.move) {
        enemy.vx = enemy.vz = 0;
        if (Math.abs(enemy.x - train.x) < train.w2) {
          enemy.coachZ ??= enemy.z - train.z;
          enemy.z = train.z + enemy.coachZ;
        }
        continue;
      }
      if (enemy.death < 0.4 && !enemy.airborne) {
        enemy.vx = enemy.vz = 0;
        moveEnemyOnNav(sim, enemy, dt, 0);
      }
      continue;
    }
    if (enemy.surge) {
      tickSurgeDeath(enemy);
      continue;
    }
    if (enemy.crawl > 0 || enemy.role === 'crawler') {
      const pitch = enemy.airborne
        ? 0.55
        : enemy.slink
          ? 0.04
          : clampSim(Math.atan2(sim.player.y + 1.16 - enemy.y, horizontalDistance(sim.player, enemy)), 0.095, 0.86);
      enemy.huntPitch = dampToward(enemy.huntPitch ?? pitch, pitch, 11, dt);
    }
    if (enemy.entry) {
      tickEnemyEntry(sim, enemy, dt);
      continue;
    }
    if (enemy.supine > 0) enemy.supine = Math.max(0, enemy.supine - dt);
    if (enemy.sever === 'legL' || enemy.sever === 'legR') {
      enemy.crawl = Math.min(1, (enemy.crawl || 0) + dt * 2.9);
    } else if (enemy.role === 'climber' && enemy.crawl > 0 && !(enemy.supine > 0)) {
      enemy.crawl = Math.max(0, enemy.crawl - dt * 2.8);
    }
    if (enemy.role === 'boss' && tickBossCharge(sim, enemy, dt)) continue;
    const stats = enemy.crawl > 0.55 ? ENEMY_STATS.crawler : enemy.role === 'boss' ? ENEMY_STATS.boss : ENEMY_STATS[enemy.type];
    const wantedSpeed = steerEnemyPursuit(sim, enemy, stats, dt);
    moveEnemyOnNav(sim, enemy, dt, wantedSpeed);
  }
  while (corpseCount > 4) {
    enemies.splice(enemies.indexOf(oldestCorpse), 1);
    corpseCount--;
    oldestCorpse = null;
    for (const enemy of enemies) {
      if (enemy.death >= 0 && (!oldestCorpse || enemy.death > oldestCorpse.death)) oldestCorpse = enemy;
    }
  }
}

/** Applies a special role (guard, boss, crawler, climber) to a new enemy and starts its entry maneuver. */
export function applyEnemyRole(sim: any, enemy: any, role: string | undefined, spawnPoint: any): any {
  enemy.role = role;
  enemy.intent = (enemy.seed >>> 6) & 3;
  if (role === 'guard' || role === 'boss') {
    const isBoss = role === 'boss';
    enemy.health = isBoss ? ENEMY_STATS.boss.health : 131;
    enemy.armor = isBoss ? { head: 215, chest: 185 } : { head: 112, chest: 94 };
    enemy.breaks = {};
    enemy.brokenArmor = 0;
    if (isBoss) {
      enemy.cooldown = sim.time + 1.31;
      enemy.maxSpeed = clampSim(enemy.maxSpeed, 0.64, 2.26);
    }
  }
  if (role === 'crawler') {
    enemy.health = ENEMY_STATS.crawler.health;
    enemy.maxSpeed = clampSim(0.65 * enemy.maxSpeed, 1.97, 2.89);
    enemy.crawl = 1;
  }
  enemy.maxHealth = enemy.health;
  assignEnemyEntry(sim, enemy, role, spawnPoint);
  return enemy;
}

/** Train departure surge: marks every living passenger to be electrocuted after a short staggered delay. */
export function startPassengerSurge(sim: any): void {
  for (const enemy of sim.enemies) {
    if (enemy.passenger && enemy.death < 0 && !enemy.surge) {
      enemy.surge = { time: sim.time, until: sim.time + 0.055 + (0.286 * (enemy.seed % 29)) / 28 };
      enemy.stun = Math.max(enemy.stun, 0.4);
      enemy.attack = 0;
      enemy.recover = 1;
      enemy.lure = 0;
      enemy.vx = enemy.vz = enemy.pushX = enemy.pushZ = 0;
      sim.emit('shock', { id: enemy.id, pos: raisePoint3(enemy, 1.21) });
    }
  }
}

/** Kills a surging enemy once its delay has run out. */
export function tickSurgeDeath(enemy: any): void {
  if (enemy.time < enemy.surge.until) return;
  const side = enemy.x > 1.992 ? 1 : -1;
  enemy.health = 0;
  enemy.death = enemy.attack = enemy.speed = 0;
  enemy.lastImpact = {
    x: enemy.x,
    y: enemy.y,
    z: enemy.z,
    yaw: enemy.yaw,
    time: enemy.time,
    zone: 'chest',
    weapon: 'surge',
    count: 1,
    damage: 0,
    pos: raisePoint3(enemy, 1.25),
    dir: { x: 0.8 * side, y: 0.24, z: enemy.seed % 2 ? 0.55 : -0.55 },
  };
  enemy.pushX = 3.1 * side;
}

/** Charging boss shoves aside the other enemies in its path. */
export function shoveEnemiesInChargePath(sim: any, boss: any, charge: any, chargeSpeed: number): void {
  if (!(boss.drive < 0.32))
    for (const other of sim.enemies) {
      if (
        other === boss ||
        other.death >= 0 ||
        other.entry ||
        other.airborne ||
        other.surge ||
        other.role === 'boss' ||
        Math.abs(other.y - boss.y) > 0.94 ||
        sim.time - (other.checkedAt ?? -5) < 0.79
      )
        continue;
      const dx = other.x - boss.x;
      const dz = other.z - boss.z;
      const ahead = dx * charge.x + dz * charge.z;
      const lateral = dx * charge.z - dz * charge.x;
      if (
        ahead < -0.27 ||
        ahead > 0.65 ||
        Math.abs(lateral) > 0.73 ||
        dx * dx + dz * dz > 0.724 ||
        !sim.nav.clear(raisePoint3(boss, 0.79), raisePoint3(other, 0.81))
      )
        continue;
      const shoveSide = Math.abs(lateral) < 0.044 ? (other.seed & 1 ? 1 : -1) : Math.sign(lateral);
      const shove = chargeSpeed * (other.type === 'brute' ? 0.61 : 1.1);
      other.pushX += shove * (0.34 * charge.x + 0.93 * shoveSide * charge.z);
      other.pushZ += shove * (0.34 * charge.z - 0.93 * shoveSide * charge.x);
      other.stun = Math.max(other.stun, other.type === 'brute' ? 0.24 : 0.46);
      other.recover = Math.max(other.recover, 0.35);
      other.attack = 0;
      other.checkedAt = sim.time;
      other.hitSide = shoveSide;
      other.hit = 0.93;
      other.guideIn = 0;
    }
}

/** Boss charge blocked by geometry: finds the wall it ran into, emits the slam and bounces the boss off. */
export function resolveChargeWallSlam(
  sim: any,
  boss: any,
  charge: any,
  chargeSpeed: number,
  startX: number,
  startZ: number,
  dt: number,
): boolean {
  const blockedX = boss.x - startX - charge.x * chargeSpeed * dt;
  const blockedZ = boss.z - startZ - charge.z * chargeSpeed * dt;
  const blockedLength = Math.hypot(blockedX, blockedZ);
  if (blockedLength < 1e-5) return false;
  const intoWall = { x: -blockedX / blockedLength, y: 0, z: -blockedZ / blockedLength };
  let hit: any;
  for (const height of [1.37, 0.89, 0.47]) {
    hit = sim.trace(raisePoint3(boss, height), intoWall, 0.63);
    if (hit) break;
  }
  if (!hit) return false;
  const normal = hit.normal ?? { x: -intoWall.x, y: 0, z: -intoWall.z };
  const impactPos = hit.pos ?? addScaledPoint3(raisePoint3(boss, 1.37), intoWall, hit.distance);
  const strength = clampSim((chargeSpeed * (charge.x * intoWall.x + charge.z * intoWall.z)) / 8.43, 0.23, 1);
  sim.emit('wallSlam', {
    id: boss.id,
    pos: impactPos,
    normal: normal,
    material: hit.material || 'concrete',
    strength: strength,
  });
  const listener = sim.camera || sim.player;
  const listenerDistance = Math.hypot(impactPos.x - listener.x, impactPos.y - listener.y, impactPos.z - listener.z);
  if (sim.line)
    sim.line.shake = Math.max(sim.line.shake, 0.47 * strength * clampSim(1 - listenerDistance / 14, 0, 1) ** 1.41);
  boss.pushX = normal.x * strength * 4.1;
  boss.pushZ = normal.z * strength * 4.1;
  boss.slamAt = sim.time;
  return true;
}

/** Boss charge state machine (wind-up, drive, impact). Returns true while it owns the boss's movement this tick. */
export function tickBossCharge(sim: any, boss: any, dt: number): boolean {
  if (!boss.rage && boss.health < 0.49 * boss.maxHealth) {
    boss.rage = true;
    boss.cooldown = Math.min(boss.cooldown, sim.time + 0.59);
    emitEnemyEvent(sim, 'snarl', boss);
  }
  if (boss.falter > 0) boss.falter = Math.max(0, boss.falter - dt);
  const player = sim.player;
  const playerDistance = horizontalDistance(boss, player);
  if (!boss.charge) {
    if (
      boss.crawl ||
      boss.stun > 0 ||
      boss.attack ||
      boss.lure ||
      boss.recover > 0 ||
      sim.time < boss.cooldown ||
      playerDistance < 3.45 ||
      playerDistance > 12.48 ||
      Math.abs(player.y - boss.y) > 0.5 ||
      !sim.nav.walkable(boss, player)
    )
      return false;
    const dirX = (player.x - boss.x) / playerDistance;
    const dirZ = (player.z - boss.z) / playerDistance;
    boss.charge = { x: dirX, z: dirZ, wait: boss.rage ? 0.49 : 0.72, age: 0, travel: playerDistance + 1.81 };
    boss.yaw = Math.atan2(dirX, dirZ);
    boss.target = null;
    boss.vx = boss.vz = boss.pushX = boss.pushZ = 0;
    boss.cryAt = sim.time;
    emitEnemyEvent(sim, 'charge', boss);
  }
  const charge = boss.charge;
  charge.age += dt;
  boss.stun -= dt;
  if (!charge.broken && charge.age < charge.wait) {
    boss.load = clampSim(charge.age / (charge.wait * 0.74), 0, 1);
    boss.speed *= Math.exp(-12 * dt);
    return true;
  }
  let hitPlayer = false;
  let hitWall = false;
  if (!charge.broken) {
    boss.drive = clampSim((charge.age - charge.wait) / 0.16, 0, 1);
    boss.load = 1 - boss.drive;
    const chargeSpeed = (boss.rage ? 8.43 : 7.08) * (0.38 + 0.62 * boss.drive);
    const startX = boss.x;
    const startZ = boss.z;
    boss.vx = chargeSpeed * charge.x;
    boss.vz = chargeSpeed * charge.z;
    moveEnemyOnNav(sim, boss, dt, chargeSpeed);
    shoveEnemiesInChargePath(sim, boss, charge, chargeSpeed);
    const advanced = (boss.x - startX) * charge.x + (boss.z - startZ) * charge.z;
    charge.travel -= advanced;
    if (horizontalDistance(player, boss) < 1.18 && Math.abs(player.y - boss.y) < 1 && enemyCanReachPlayer(sim, boss, ENEMY_STATS.boss)) {
      player.hurt(sim, boss, 37);
      hitPlayer = true;
    }
    if (!hitPlayer && charge.travel > 0 && advanced > 0.38 * dt * chargeSpeed && charge.age < 3.85) return true;
    if (!hitPlayer && advanced <= 0.38 * dt * chargeSpeed && boss.drive > 0.4)
      hitWall = resolveChargeWallSlam(sim, boss, charge, chargeSpeed, startX, startZ, dt);
  }
  boss.falter = hitPlayer ? 0.36 : 0.75;
  boss.stun = hitWall ? 1.32 : hitPlayer ? 0.24 : 0.76;
  boss.recover = hitWall ? 1.43 : hitPlayer ? 0.9 : 0.81;
  boss.cooldown = sim.time + (boss.rage ? 3.82 : 5.18);
  boss.charge = null;
  boss.vx = boss.vz = boss.drive = boss.load = 0;
  boss.target = null;
  return true;
}
