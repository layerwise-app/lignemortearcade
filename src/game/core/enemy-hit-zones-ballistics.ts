import { Vector3 } from 'three';
import { ENEMY_JOINT_REST_POSITIONS } from './skeleton-rest-train-wake-kick';
import { createZombieRig, isZombiePartSevered } from './zombie-rig-limb-ik';
import { poseZombieRig } from './zombie-rig-body-pose';
import { addScaledPoint3, clampSim, clonePoint3, raisePoint3, viewDirectionFromAngles } from './sim-math-box-colliders';

interface PlainVec3 {
  x: number;
  y: number;
  z: number;
}

/** A capsule (segment a-b with a radius) that stands for one body zone of an enemy. */
interface HitCapsule {
  zone: string;
  a: PlainVec3;
  b: PlainVec3;
  radius: number;
  side?: string;
}

export const enemyPoseRigsByType: Record<string, any> = Object.fromEntries(
  Object.keys(ENEMY_JOINT_REST_POSITIONS).map((enemyType) => [enemyType, createZombieRig(enemyType)]),
);
export const hitCapsuleScratchVector = new Vector3();

/** Poses the enemy's skeleton at `time` and returns its hit capsules in world space. */
export function buildEnemyHitCapsules(enemy: any, time: number = enemy.time || 0, nav: any = null): HitCapsule[] {
  const {
    p: jointPositions,
    q: jointRotations,
    scale: scale,
    brute: brute,
    sides: sides,
  } = poseZombieRig(enemyPoseRigsByType[enemy.type], enemy, time, nav, false);
  const cosYaw = Math.cos(enemy.yaw || 0);
  const sinYaw = Math.sin(enemy.yaw || 0);
  const jointPoint = (joint: string, localX: number = 0, localY: number = 0, localZ: number = 0): PlainVec3 => {
    hitCapsuleScratchVector
      .set(localX, localY, localZ)
      .multiplyScalar(scale)
      .applyQuaternion(jointRotations[joint])
      .add(jointPositions[joint]);
    return {
      x: enemy.x + hitCapsuleScratchVector.x * cosYaw + hitCapsuleScratchVector.z * sinYaw,
      y: (enemy.y || 0) + hitCapsuleScratchVector.y,
      z: enemy.z + hitCapsuleScratchVector.z * cosYaw - hitCapsuleScratchVector.x * sinYaw,
    };
  };
  const capsule = (zone: string, a: PlainVec3, b: PlainVec3, radius: number): HitCapsule => ({
    zone: zone,
    a: a,
    b: b,
    radius: radius * scale,
  });
  const headArmored = enemy.armor?.head > 0;
  const chestArmored = enemy.armor?.chest > 0;
  const capsules: HitCapsule[] = [
    capsule(
      'head',
      jointPoint('head', 0, 0.007, 0.036),
      jointPoint('head', 0, 0.049, 0.023),
      (brute ? 0.124 : 0.111) + (headArmored ? 0.044 : 0),
    ),
    capsule(
      'chest',
      jointPoint('chest', 0, -0.03, 0.066),
      jointPoint('chest', 0, 0.096, 0.073),
      (brute ? 0.201 : 0.172) + (chestArmored ? 0.052 : 0),
    ),
    capsule(
      'gut',
      jointPoint('hips', 0, -0.009, 0.008),
      jointPoint('lumbar', 0, 0.035, 0.038),
      brute ? 0.186 : 0.156,
    ),
  ];
  if (isZombiePartSevered(enemy, 'head')) capsules.shift();
  for (const { leg: leg, arm: arm, side: side } of sides) {
    const elbow = jointPoint(arm.joint);
    const wrist = jointPoint(arm.end);
    const knee = jointPoint(leg.joint);
    const sidedCapsule = (...args: [string, PlainVec3, PlainVec3, number]): HitCapsule => ({
      ...capsule(...args),
      side: side,
    });
    capsules.push(sidedCapsule('arm', jointPoint(arm.name), elbow, brute ? 0.105 : 0.079));
    if (!isZombiePartSevered(enemy, 'arm' + side))
      capsules.push(
        sidedCapsule('arm', elbow, wrist, brute ? 0.081 : 0.059),
        sidedCapsule('arm', wrist, jointPoint('d32' + side), brute ? 0.069 : 0.055),
      );
    capsules.push(sidedCapsule('leg', jointPoint(leg.name), knee, brute ? 0.115 : 0.098));
    if (!isZombiePartSevered(enemy, 'leg' + side))
      capsules.push(sidedCapsule('leg', knee, jointPoint(leg.end), brute ? 0.089 : 0.076));
  }
  return capsules;
}

/** Cheap pre-test: can a ray from `origin` along `dir` (widened by `spread`) come near this enemy at all? */
export function enemyNearAimRay(enemy: any, origin: PlainVec3, dir: PlainVec3, spread: number = 0): boolean {
  const size = enemy.type === 'brute' ? 1.22 : 1;
  const centerHeight = enemy.tilt ? 0 : size * (1 - 0.74 * (enemy.crawl || 0)) * 0.898;
  const dx = enemy.x - origin.x;
  const dy = enemy.y + centerHeight - origin.y;
  const dz = enemy.z - origin.z;
  const along = dx * dir.x + dy * dir.y + dz * dir.z;
  const boundRadius = 1.664 * size;
  if (along < -boundRadius || along > 130 + boundRadius) return false;
  const forward = Math.max(0, along);
  const allowed = boundRadius + (forward + boundRadius) * spread * 1.28;
  return dx * dx + dy * dy + dz * dz - forward * forward <= allowed * allowed;
}

/** Which side ('L' or 'R') of the given limb zone lies closest to `point`. */
export function nearestLimbSideToPoint(enemy: any, zone: string, point: PlainVec3, nav: any): any {
  let nearest = Infinity;
  let side: any = 'L';
  for (const shape of buildEnemyHitCapsules(enemy, enemy.time, nav)) {
    if (shape.zone !== zone) continue;
    const { a: a, b: b } = shape;
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abz = b.z - a.z;
    const apx = point.x - a.x;
    const apy = point.y - a.y;
    const apz = point.z - a.z;
    const t = clampSim((apx * abx + apy * aby + apz * abz) / Math.max(1e-7, abx * abx + aby * aby + abz * abz), 0, 1);
    const gap = Math.hypot(apx - t * abx, apy - t * aby, apz - t * abz) - shape.radius;
    if (gap < nearest) {
      nearest = gap;
      side = shape.side;
    }
  }
  return side;
}

export const WEAPON_TRAUMA_SCALE: Record<string, number> = {
  marksman: 1.32,
  shotgun: 1.22,
  smg: 0.72,
  explosion: 1.5,
  flare: 1.12,
  train: 2.4,
};
export const ARMOR_BLEED_THROUGH_BY_WEAPON: Record<string, number> = {
  marksman: 0.29,
  shotgun: 0.092,
  smg: 0.041,
  explosion: 0.49,
  flare: 0.4,
  melee: 0.19,
};

/** Decides whether this hit tears off the head or a limb; returns 'head', 'armL', 'legR'... or null. */
export function resolveDismemberment(
  enemy: any,
  weapon: string,
  zone: string,
  damage: number,
  hitPos: PlainVec3,
  nav: any,
): string | null {
  if (weapon === 'fire' || weapon === 'arc' || weapon === 'melee' || enemy.surge || (enemy.sever && zone !== 'head'))
    return null;
  const lethal = enemy.health <= Math.round(damage);
  const trauma = damage * (WEAPON_TRAUMA_SCALE[weapon] || 1);
  const toughness = enemy.type === 'brute' ? 1.45 : 1;
  if (zone === 'head') return lethal && trauma > 163 * toughness ? 'head' : null;
  if (zone === 'arm' || zone === 'leg') {
    const limb = zone + nearestLimbSideToPoint(enemy, zone, hitPos, nav);
    const traumaByLimb = (enemy.trauma ??= Object.create(null));
    const previous = traumaByLimb[limb] || 0;
    traumaByLimb[limb] = previous + trauma;
    return trauma < (lethal ? 38 : 79) * toughness && traumaByLimb[limb] < (lethal ? 67 : 108) * toughness
      ? null
      : limb;
  }
  return lethal && (weapon === 'train' || ((weapon === 'explosion' || weapon === 'flare') && trauma > 168 * toughness))
    ? (enemy.seed & 4 ? 'arm' : 'leg') + (enemy.seed & 2 ? 'R' : 'L')
    : null;
}

/** Runs a hit through armor plates and dismemberment; returns the damage that gets through and what happened. */
export function applyArmorAndDismemberment(
  game: any,
  enemy: any,
  weapon: string,
  zone: string,
  hitPos: PlainVec3,
  hitDir: PlainVec3,
  amount: number,
) {
  if (weapon === 'arc') enemy.shockAt = game.time;
  if (weapon === 'fire') enemy.burnAt = game.time;
  let armorResult: string | null = null;
  const plate = enemy.armor?.[zone];
  if (plate > 0 && weapon !== 'train' && weapon !== 'fire' && weapon !== 'arc') {
    const bleedThrough = ARMOR_BLEED_THROUGH_BY_WEAPON[weapon] ?? 0.065;
    const plateWear = weapon === 'marksman' ? 1.28 : weapon === 'melee' ? 0.84 : 1;
    const plateDamage = Math.min(plate, Math.max(1, Math.round(plateWear * amount)));
    const broken = (enemy.armor[zone] = plate - plateDamage) === 0;
    const armorEvent = {
      id: enemy.id,
      pos: clonePoint3(hitPos),
      dir: clonePoint3(hitDir),
      zone: zone,
      damage: plateDamage,
      weapon: weapon,
      broken: broken,
    };
    game.emit('armor', armorEvent);
    if (broken) {
      enemy.brokenArmor++;
      enemy.breaks[zone] = { ...armorEvent, time: game.time };
      enemy.stun = Math.max(enemy.stun, enemy.role === 'boss' ? 0.31 : 0.48);
      if (enemy.charge) enemy.charge.broken = true;
    }
    armorResult = broken ? 'broken' : 'blocked';
    amount = Math.max(1, amount - (1 - bleedThrough) * Math.min(plate / plateWear, amount));
  }
  const severed = resolveDismemberment(enemy, weapon, zone, amount, hitPos, game.nav);
  if (severed) {
    enemy.sever = severed;
    enemy.tear = {
      sever: severed,
      weapon: weapon,
      time: game.time,
      dir: clonePoint3(hitDir),
      pos: clonePoint3(hitPos),
      force: amount,
      prior: enemy.tear ?? null,
    };
    if (severed.startsWith('leg')) {
      enemy.maxSpeed = Math.min(enemy.maxSpeed * 0.58, enemy.role === 'boss' ? 1.68 : 1.41);
      enemy.stun = Math.max(enemy.stun, 0.38);
      if (enemy.charge) enemy.charge.broken = true;
    }
  }
  return { amount: amount, armor: armorResult, sever: severed };
}

/** Distance along a ray to a sphere; 0 when the origin is inside, Infinity on a miss. */
export function raySphereDistance(origin: PlainVec3, dir: PlainVec3, center: PlainVec3, radius: number): number {
  const dx = origin.x - center.x;
  const dy = origin.y - center.y;
  const dz = origin.z - center.z;
  const b = dx * dir.x + dy * dir.y + dz * dir.z;
  const c = dx * dx + dy * dy + dz * dz - radius * radius;
  if (c <= 0) return 0;
  if (b >= 0 || b * b < c) return Infinity;
  return -b - Math.sqrt(b * b - c);
}

/** Distance along a ray to a capsule; 0 when the origin is inside, Infinity on a miss. */
export function rayCapsuleDistance(
  origin: PlainVec3,
  dir: PlainVec3,
  { a: a, b: b, radius: radius }: { a: PlainVec3; b: PlainVec3; radius: number },
): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const aox = origin.x - a.x;
  const aoy = origin.y - a.y;
  const aoz = origin.z - a.z;
  const axisLengthSq = abx * abx + aby * aby + abz * abz;
  if (axisLengthSq < 1e-10) return raySphereDistance(origin, dir, a, radius);
  const axisDotDir = abx * dir.x + aby * dir.y + abz * dir.z;
  const axisDotOrigin = abx * aox + aby * aoy + abz * aoz;
  const quadA = axisLengthSq - axisDotDir * axisDotDir;
  const quadB = axisLengthSq * (dir.x * aox + dir.y * aoy + dir.z * aoz) - axisDotOrigin * axisDotDir;
  const quadC = axisLengthSq * (aox * aox + aoy * aoy + aoz * aoz - radius * radius) - axisDotOrigin * axisDotOrigin;
  if (quadC <= 0 && axisDotOrigin >= 0 && axisDotOrigin <= axisLengthSq) return 0;
  const discriminant = quadB * quadB - quadA * quadC;
  if (quadA > 1e-10 && discriminant >= 0) {
    const distance = (-quadB - Math.sqrt(discriminant)) / quadA;
    const axisAtHit = axisDotOrigin + distance * axisDotDir;
    if (distance >= 0 && axisAtHit >= 0 && axisAtHit <= axisLengthSq) return distance;
  }
  return Math.min(raySphereDistance(origin, dir, a, radius), raySphereDistance(origin, dir, b, radius));
}

/** Tilts the aim direction by `radius` (tangent of the cone angle) towards `angle` around the view axis. */
export function spreadAimDirection(camera: any, aim: PlainVec3, angle: number, radius: number): PlainVec3 {
  const right = Math.cos(angle) * radius;
  const up = Math.sin(angle) * radius;
  const sinYaw = Math.sin(camera.yaw);
  const cosYaw = Math.cos(camera.yaw);
  const normalise = 1 / Math.sqrt(1 + radius * radius);
  return {
    x: (aim.x + right * cosYaw + up * sinYaw * aim.y) * normalise,
    y: (aim.y + up * Math.cos(camera.pitch)) * normalise,
    z: (aim.z - right * sinYaw + up * cosYaw * aim.y) * normalise,
  };
}

export const ZONE_DAMAGE_MULTIPLIER: Record<string, number> = { head: 3.9, chest: 1.05, gut: 1, arm: 0.79, leg: 0.78 };
export const SHOTGUN_ZONE_DAMAGE_MULTIPLIER: Record<string, number> = { head: 2.2, chest: 1, gut: 1, arm: 0.86, leg: 0.86 };

/** Applies one hit to an enemy: armor, health, knockback, stagger, events and kill bookkeeping. Returns the armor result. */
export function damageEnemy(
  game: any,
  enemy: any,
  weapon: string,
  zone: string,
  hitPos: PlainVec3,
  hitDir: PlainVec3,
  amount: number,
  extra: any = {},
) {
  if (enemy.death >= 0 || enemy.health <= 0 || enemy.surge) return;
  if (!extra.environment && weapon !== 'flare')
    amount *= (1 + 0.15 * (game.arcade?.perks?.power || 0)) * (game.arcade?.overdrive > 0 ? 1.35 : 1);
  const {
    amount: reducedAmount,
    armor: armorResult,
    sever: severed,
  } = applyArmorAndDismemberment(game, enemy, weapon, zone, hitPos, hitDir, amount);
  amount = reducedAmount;
  const midAttack = enemy.attack > 0 && enemy.attack < 0.56;
  const lured = !!enemy.lure;
  const headshot = zone === 'head';
  const melee = weapon === 'melee';
  const heavy =
    melee || weapon === 'shotgun' || weapon === 'flare' || weapon === 'marksman' || !!extra.environment;
  const damage = Math.min(enemy.health, Math.max(1, Math.round(amount)));
  const combo =
    enemy.lastImpact && game.time - enemy.lastImpact.time < 0.66 ? enemy.lastImpact.count + 1 : 1;
  enemy.lastImpact = {
    time: game.time,
    zone: zone,
    pos: clonePoint3(hitPos),
    dir: clonePoint3(hitDir),
    damage: damage,
    weapon: weapon,
    count: combo,
    armor: armorResult,
    sever: severed,
    x: enemy.x,
    y: enemy.y,
    z: enemy.z,
    yaw: enemy.yaw,
    prev: combo > 1 ? { ...enemy.lastImpact, prev: null } : null,
  };
  enemy.health -= damage;
  enemy.alertUntil = game.time + 3.2;
  enemy.hit = 1;
  const cosYaw = Math.cos(enemy.yaw);
  const sinYaw = Math.sin(enemy.yaw);
  const lateral = (hitPos.x - enemy.x) * cosYaw - (hitPos.z - enemy.z) * sinYaw;
  enemy.hitSide = lateral + (hitDir.x * cosYaw - hitDir.z * sinYaw) * 0.1 > 0 ? 1 : -1;
  enemy.hitHead = headshot;
  const killed = enemy.health <= 0;
  const brute = enemy.type === 'brute';
  const limb = zone === 'arm' || zone === 'leg';
  const comboBoost = Math.min(1, (combo - 1) * 0.42);
  const push =
    (brute ? 0.51 : 1) *
    (melee
      ? 6.5
      : heavy
        ? 2.35 + Math.min(3.2, amount / 48)
        : killed
          ? headshot
            ? 3.6
            : 3.15
          : (limb ? 1.36 : 1.97) + comboBoost * 0.57);
  const twist = clampSim(lateral * 2.7, -1, 1) * push * (limb ? 0.41 : 0.23);
  enemy.pushX = hitDir.x * push + cosYaw * twist + enemy.pushX * 0.31;
  enemy.pushZ = hitDir.z * push - sinYaw * twist + enemy.pushZ * 0.31;
  if (killed) enemy.lure = 0;
  const interrupt =
    melee ||
    (brute
      ? (headshot || (heavy && amount >= 92)) && game.time >= enemy.braceUntil
      : (heavy && amount >= 35) || (enemy.attack > 0 && enemy.attack < 0.46 && (combo >= 2 || limb)));
  if (interrupt) {
    enemy.attack = 0;
    enemy.recover = Math.max(enemy.recover, brute && !melee ? 0.34 : 0.56);
    enemy.braceUntil = game.time + 0.91;
  }
  const stun = brute
    ? interrupt
      ? melee
        ? 0.39
        : 0.2
      : 0.027 + comboBoost * 0.021
    : interrupt
      ? 0.39
      : (zone === 'leg' ? 0.17 : 0.104) + comboBoost * 0.12;
  enemy.stun = Math.max(enemy.stun, stun);
  if (zone === 'leg') enemy.limp = 1.63;
  game.emit('hit', {
    id: enemy.id,
    pos: hitPos,
    dir: hitDir,
    zone: zone,
    weapon: weapon,
    damage: damage,
    kill: killed,
    head: headshot,
    count: combo,
    interrupt: interrupt,
    armor: armorResult,
    sever: severed,
    ...extra,
  });
  if (killed) {
    game.stats.kills++;
    if (headshot) game.stats.headshots++;
    enemy.death = 0;
    enemy.attack = 0;
    enemy.speed = 0;
    game.emit('kill', { id: enemy.id, kind: enemy.type, pos: clonePoint3(enemy), weapon: weapon, ...extra });
    game.arcade?.kill(game, enemy, weapon, zone, hitPos, midAttack, lured, extra);
  } else {
    game.arcade?.contact();
  }
  if (game.hit < 0.7 || killed || !game.hitKill) {
    game.hitKill = killed;
    game.hitHead = headshot;
  }
  game.hit = 1;
  return armorResult;
}

/** Finds a burning signal flare that the shot ray strikes before `maxDistance`, with nothing in the way. */
export function findFlareStruckByShot(game: any, origin: PlainVec3, dir: PlainVec3, targets: any[], maxDistance: number): any {
  let struck: any;
  for (const flare of game.flares) {
    if (flare.age < 0.32 || flare.age >= flare.life) continue;
    const heightGap = flare.y - clampSim(flare.y, game.player.y, origin.y);
    if (Math.hypot(flare.x - origin.x, heightGap, flare.z - origin.z) < 1.15) continue;
    const tip = addScaledPoint3(flare, flare.axis, 0.116);
    const plumeBase = raisePoint3(tip, Math.max(flare.y - tip.y, 0));
    for (const point of [
      flare,
      tip,
      addScaledPoint3(flare, flare.axis, -0.116),
      raisePoint3(plumeBase, 0.083),
      raisePoint3(plumeBase, 0.17),
    ]) {
      const hitDistance = raySphereDistance(origin, dir, point, point.y > plumeBase.y ? 0.148 : 0.127);
      if (hitDistance >= maxDistance) continue;
      const dx = point.x - origin.x;
      const dy = point.y - origin.y;
      const dz = point.z - origin.z;
      const distance = Math.hypot(dx, dy, dz);
      const toPoint = { x: dx / distance, y: dy / distance, z: dz / distance };
      if (!game.trace(origin, toPoint, distance - 0.003)) {
        if (point !== flare) {
          const fx = point.x - flare.x;
          const fy = point.y - flare.y;
          const fz = point.z - flare.z;
          const fromFlare = Math.hypot(fx, fy, fz);
          if (game.trace(flare, { x: fx / fromFlare, y: fy / fromFlare, z: fz / fromFlare }, fromFlare - 0.002))
            continue;
        }
        if (
          !targets.some(({ shapes: shapes }: any) =>
            shapes.some((shape: any) => rayCapsuleDistance(origin, toPoint, shape) < distance - 0.015),
          )
        ) {
          struck = flare;
          maxDistance = hitDistance;
        }
      }
    }
  }
  return struck;
}

export const WEAPON_BALLISTICS: Record<string, any> = {
  carbine: { damage: 36, hip: 0.002, aimed: 35e-5, metal: 0.076, wood: 0.145, body: 0.5, targets: 2 },
  shotgun: { damage: 25, hip: 0.064, aimed: 0.043, metal: 0, wood: 0.041, body: 0, targets: 1 },
  marksman: { damage: 123, hip: 0.0034, aimed: 12e-5, metal: 0.177, wood: 0.308, body: 0.74, targets: 5 },
  smg: { damage: 33, hip: 0.0036, aimed: 7e-4, metal: 0.028, wood: 0.085, body: 0.38, targets: 2 },
};
export const negatePlainVec3 = (v: PlainVec3): PlainVec3 => ({ x: -v.x, y: -v.y, z: -v.z });

/** Looks for the far side of the surface a bullet just struck; returns the exit hit when it can punch through `depth`. */
export function traceSurfacePenetrationExit(game: any, entry: any, dir: PlainVec3, depth: number): any {
  if (depth < 0.003 || entry.hazard || entry.movingTrain) return null;
  const inside = game.trace(addScaledPoint3(entry.pos, dir, 0.001), dir, depth - 0.001);
  if (game.raycast && inside) {
    if (inside.material !== entry.material || inside.hazard || inside.movingTrain) return null;
    return { ...inside, distance: 0.001 + inside.distance, normal: negatePlainVec3(inside.normal) };
  }
  const probeDepth = inside ? 0.001 + inside.distance - 1e-4 : depth;
  const backHit = game.trace(addScaledPoint3(entry.pos, dir, probeDepth), negatePlainVec3(dir), probeDepth);
  if (
    !backHit ||
    backHit.material !== entry.material ||
    backHit.hazard ||
    backHit.movingTrain ||
    probeDepth - backHit.distance < 0.001
  )
    return null;
  return { ...backHit, distance: probeDepth - backHit.distance };
}

/** Base damage of a weapon on a body zone after range falloff. */
export function weaponDamageAtRange(weapon: string, zone: string, range: number): number {
  const stats = WEAPON_BALLISTICS[weapon];
  if (weapon === 'shotgun') return stats.damage * SHOTGUN_ZONE_DAMAGE_MULTIPLIER[zone] * (1 - 0.74 * clampSim((range - 7) / 21, 0, 1));
  const falloff =
    weapon === 'smg'
      ? 0.44 * clampSim((range - 9) / 21, 0, 1)
      : weapon === 'marksman'
        ? 0.16 * clampSim((range - 43) / 55, 0, 1)
        : 0.24 * clampSim((range - 20) / 54, 0, 1);
  return stats.damage * ZONE_DAMAGE_MULTIPLIER[zone] * (1 - falloff);
}

/** Follows one bullet or pellet through bodies and penetrable surfaces, dealing damage and emitting impacts. */
export function resolveBulletPath(
  game: any,
  origin: PlainVec3,
  dir: PlainVec3,
  weapon: string,
  pellet: number,
  surfaceHit: any,
  bodyHits: any[],
  damaged: Map<any, any>,
): void {
  const stats = WEAPON_BALLISTICS[weapon];
  const isShotgun = weapon === 'shotgun';
  let power = 1;
  let bodiesHit = 0;
  let surfacesPierced = 0;
  let travelled = 0;
  while (power > 0.135 && travelled < 130) {
    const bodyHit = bodyHits[bodiesHit];
    const surfaceDistance = surfaceHit ? travelled + surfaceHit.distance : 130;
    const penetration = surfacesPierced + bodiesHit;
    if (bodyHit && bodyHit.range < surfaceDistance) {
      const { e: enemy, zone: zone, range: range } = bodyHit;
      const amount = weaponDamageAtRange(weapon, zone, range) * power;
      const hitPos = addScaledPoint3(origin, dir, range);
      if (isShotgun) {
        const pending = damaged.get(enemy);
        if (pending) {
          pending.amount += amount;
          if (zone === 'head' && pending.zone !== zone)
            Object.assign(pending, { zone: zone, pos: hitPos, dir: dir, penetration: penetration });
        } else damaged.set(enemy, { amount: amount, zone: zone, pos: hitPos, dir: dir, penetration: penetration });
        break;
      }
      const armorResult = damageEnemy(game, enemy, weapon, zone, hitPos, dir, amount, { penetration: penetration });
      damaged.set(enemy, true);
      if (++bodiesHit >= stats.targets || armorResult === 'blocked') break;
      power *= stats.body * (enemy.type === 'brute' ? 0.59 : 1) * (armorResult === 'broken' ? 0.68 : 1);
      continue;
    }
    if (!surfaceHit) break;
    const material = surfaceHit.material;
    const pierceDepth = (material === 'metal' ? stats.metal : material === 'wood' ? stats.wood : 0) * power;
    const openWindow = surfaceHit.window && !surfaceHit.movingTrain && !surfaceHit.hazard;
    const exit = openWindow || surfacesPierced >= 4 ? null : traceSurfacePenetrationExit(game, surfaceHit, dir, pierceDepth);
    game.emit('impact', {
      ...surfaceHit,
      distance: surfaceDistance,
      dir: dir,
      weapon: weapon,
      pellet: pellet,
      penetration: penetration,
      through: !!exit || !!openWindow,
    });
    if (surfacesPierced >= 4 || (!exit && !openWindow)) break;
    travelled = surfaceDistance + 0.002;
    if (exit) {
      travelled += exit.distance;
      power *= (material === 'metal' ? 0.88 : 0.93) - (0.41 * exit.distance) / pierceDepth;
      game.emit('impact', {
        ...exit,
        distance: surfaceDistance + exit.distance,
        dir: dir,
        weapon: weapon,
        pellet: pellet,
        penetration: penetration,
        exit: true,
      });
    } else {
      power *= 0.93;
    }
    surfacesPierced++;
    surfaceHit = game.trace(addScaledPoint3(origin, dir, travelled), dir, 130 - travelled, true);
  }
}

/** Current spread radius of a weapon given aim, movement, stance and recoil heat. */
export function weaponSpreadRadius(weapon: string, player: any, heat: number, steadiness: number = 1): number {
  const stats = WEAPON_BALLISTICS[weapon];
  const base = stats.hip + player.ads * (stats.aimed - stats.hip);
  if (weapon === 'shotgun') return steadiness * (base + player.run * 0.012);
  const runPenalty = player.run * (weapon === 'marksman' ? 0.0045 : weapon === 'smg' ? 0.0021 : 0.0027);
  const heatPenalty = heat * (0.013 - player.ads * 0.009) * (weapon === 'smg' ? 0.71 : 1);
  return steadiness * (base + runPenalty + player.jump * 0.024 + heatPenalty) * (1 - 0.26 * player.crouch);
}

/** Fires the player's weapon once: picks the spread, traces every pellet, damages what it meets. */
export function fireWeaponShot(game: any, weapon: string, ammo: number, heat: number, random: () => number): void {
  const player = game.player;
  const camera = game.camera;
  const origin = clonePoint3(camera);
  const aim = viewDirectionFromAngles(camera);
  const isShotgun = weapon === 'shotgun';
  const steadiness = Math.pow(0.8, game.arcade?.perks?.steady || 0);
  const spread = weaponSpreadRadius(weapon, player, heat, steadiness);
  const spreadAngle = random() * Math.PI * 2;
  const shotDir = spreadAimDirection(camera, aim, spreadAngle, Math.sqrt(random()) * spread * (isShotgun ? 0.14 : 1));
  game.emit('shot', { weapon: weapon, origin: origin, dir: shotDir, ammo: ammo });
  game.stats.shots++;
  const targets: any[] = [];
  for (const enemy of game.enemies)
    if (enemy.death < 0 && !enemy.surge) {
      if (!game.flares.length && !enemyNearAimRay(enemy, origin, aim, spread)) continue;
      targets.push({ e: enemy, shapes: buildEnemyHitCapsules(enemy, enemy.time, game.nav) });
    }
  const damaged = new Map<any, any>();
  const flareHits: Map<any, any> | null = game.arcade && game.flares.length ? new Map() : null;
  for (let pellet = 0; pellet < (isShotgun ? 9 : 1); pellet++) {
    const dir =
      pellet === 0
        ? shotDir
        : spreadAimDirection(
            camera,
            aim,
            spreadAngle + pellet * 2.39996 + random() * 0.42,
            Math.sqrt((pellet + random()) / 9) * spread,
          );
    const surfaceHit = game.trace(origin, dir, 130, true);
    const bodyHits: any[] = [];
    for (const { e: enemy, shapes: shapes } of targets) {
      let nearest = 130;
      let zone: any;
      for (const shape of shapes) {
        const distance = rayCapsuleDistance(origin, dir, shape);
        if (distance < nearest) {
          nearest = distance;
          zone = shape.zone;
        }
      }
      if (zone) bodyHits.push({ e: enemy, zone: zone, range: nearest });
    }
    bodyHits.sort((first, second) => first.range - second.range);
    const firstHitDistance = Math.min(bodyHits[0]?.range ?? 130, surfaceHit?.distance ?? 130);
    if (flareHits) {
      const flare = findFlareStruckByShot(game, origin, dir, targets, firstHitDistance);
      if (flare) {
        if (!flareHits.has(flare)) flareHits.set(flare, dir);
        continue;
      }
    }
    game.line?.debris?.bullet(game, origin, dir, firstHitDistance);
    if (!pellet && game.flares.length)
      for (const { e: enemy, shapes: shapes } of targets) {
        if (enemy === bodyHits[0]?.e || !enemy.lure) continue;
        const { a: a, b: b } = shapes.find((shape: any) => shape.zone === 'chest');
        const dx = (a.x + b.x) / 2 - origin.x;
        const dy = (a.y + b.y) / 2 - origin.y;
        const dz = (a.z + b.z) / 2 - origin.z;
        const along = dx * dir.x + dy * dir.y + dz * dir.z;
        if (along > 0 && along < firstHitDistance && dx * dx + dy * dy + dz * dz - along * along < 0.75)
          enemy.alertUntil = game.time + 1.65;
      }
    resolveBulletPath(game, origin, dir, weapon, pellet, surfaceHit, bodyHits, damaged);
  }
  if (isShotgun)
    for (const [enemy, pending] of damaged)
      damageEnemy(game, enemy, weapon, pending.zone, pending.pos, pending.dir, pending.amount, {
        penetration: pending.penetration,
      });
  let hitCount = damaged.size;
  if (flareHits)
    for (const [flare, dir] of flareHits) {
      const burstHits = game.signals.burst(game, flare, targets, weapon, dir);
      hitCount += burstHits.length;
      for (const burstHit of burstHits)
        damageEnemy(game, burstHit.e, 'flare', burstHit.zone, burstHit.pos, burstHit.dir, burstHit.amount);
    }
  if (hitCount) game.stats.hits++;
  player.recoil(weapon, heat, (random() - 0.47) * 2, steadiness);
}

/** Melee strike: hits the enemy whose chest is best lined up within reach and in clear sight. */
export function performMeleeStrike(game: any): void {
  const aim = viewDirectionFromAngles(game.camera);
  const origin = raisePoint3(game.player, 1.18 - game.player.crouch * 0.32);
  let bestScore = Infinity;
  let best: any = null;
  for (const enemy of game.enemies) {
    if (enemy.death >= 0 || enemy.surge || Math.hypot(enemy.x - origin.x, enemy.z - origin.z) > 1.89) continue;
    const chest = buildEnemyHitCapsules(enemy, enemy.time, game.nav).find((shape) => shape.zone === 'chest') as HitCapsule;
    const dx = (chest.a.x + chest.b.x) / 2 - origin.x;
    const dy = (chest.a.y + chest.b.y) / 2 - origin.y;
    const dz = (chest.a.z + chest.b.z) / 2 - origin.z;
    const distance = Math.hypot(dx, dy, dz);
    if (distance < 1e-6) continue;
    const alignment = (aim.x * dx + aim.y * dy + aim.z * dz) / distance;
    if (alignment < 0.4) continue;
    const toChest = { x: dx / distance, y: dy / distance, z: dz / distance };
    const reach = rayCapsuleDistance(origin, toChest, chest);
    const score = reach - alignment;
    if (score >= bestScore || reach > 1.78 || game.trace(origin, toChest, reach)) continue;
    bestScore = score;
    best = { e: enemy, pos: addScaledPoint3(origin, toChest, reach), push: toChest };
  }
  if (best) damageEnemy(game, best.e, 'melee', 'chest', best.pos, best.push, 56);
}
