import { RIG_AXIS_X, RIG_PI, RIG_TAU, ZOMBIE_PORTRAIT_OFFSETS, applyZombieIndividualDetail, clampUnitZombieRig, createRigQuaternion, createRigVector, curlHandFingers, fractionalPart, isZombiePartSevered, lerpScalar, placeJointFromParent, poseUprightArm, rigCos, rigMax, rigMin, rigScratchEuler, rigScratchQuaternion, rigScratchVectorA, rigScratchVectorB, rigScratchVectorC, rigSin, rigSqrt, sampleZombieGaitMotion, smoothstepBetween, solveTwoBoneLimb, solveWalkingLegs, viewerEyeInRigSpace } from './zombie-rig-limb-ik';
import { ENEMY_JOINT_REST_POSITIONS, SKELETON_JOINT_NAMES } from './skeleton-rest-train-wake-kick';
import { updateEnemyHitResponse } from './enemy-hit-reaction-gait-clips';

export const zombieWalkStrideLength = (type: string, scale: number, variation: number): number =>
  scale * (type === 'runner' ? 2.54 : type === 'brute' ? 1.46 : 1.324) * (0.96 + 0.085 * variation);
export const seedToUnitVariation = (seed: number): number => fractionalPart(seed * 0.61803398875);
export const zombieGaitCyclePosition = (pose: any, stride: number, variation: number): number => (pose.distance || 0) / stride + variation;

/** Number of half gait cycles this zombie has travelled; changes at every footfall. */
export function zombieFootfallIndex(pose: any): number {
  const variation = seedToUnitVariation(pose.seed || 0);
  const scale = ENEMY_JOINT_REST_POSITIONS[pose.type].hips[1] / 0.956596;
  const stride = pose.crawl > 0.5 ? zombieCrawlStrideLength(scale, variation) : zombieWalkStrideLength(pose.type, scale, variation);
  return Math.floor(zombieGaitCyclePosition(pose, stride, variation) * 2);
}

/**
 * Poses the whole rig from a zombie's simulation state: gait, attack phases,
 * hit reactions, head tracking, then arms, crawl blend and per-individual detail.
 */
export function poseZombieRig(rig: any, pose: any, time: number = pose.time || 0, world: any = null, withDetail: boolean = true): any {
  const { p: positions, q: rotations, scale, runner, brute, bind } = rig;
  const seed = pose.seed || 0;
  const lead = pose.sever === 'armL' ? -1 : pose.sever === 'armR' ? 1 : seed & 2 ? -1 : 1;
  const [jawBase, jawYaw, headTilt] = ZOMBIE_PORTRAIT_OFFSETS[rig.type][(seed >>> 0) % 3];
  const variation = seedToUnitVariation(seed);
  const localTime = time + variation * 6;
  const attackProgress = clampUnitZombieRig(pose.attack || 0);
  const move = smoothstepBetween(0.03, runner ? 2.98 : 0.98, pose.speed || 0);
  const limp = rigMax(smoothstepBetween(0.01, 0.45, pose.limp || 0), runner ? 0.02 : 0.12 + 0.15 * variation);
  const stride = zombieWalkStrideLength(rig.type, scale, variation);
  const cyclePhase = fractionalPart(zombieGaitCyclePosition(pose, stride, variation));
  const cycleAngle = cyclePhase * RIG_TAU;
  const stepSwing = rigCos(cycleAngle - 0.34) * move;
  const bounce = rigCos((cycleAngle - (runner ? 0.92 : 0.22)) * 2);
  const sway = rigSin(4.19 * localTime) + 0.27 * rigSin(7.71 * localTime);
  const flail = rigSin(3.34 * localTime + 0.51 * lead);
  const twitch = smoothstepBetween(0.69, 1, rigSin(localTime * 3.4 + rigSin(localTime * 2.7))) * rigSin(26.9 * localTime);
  const wind = smoothstepBetween(0, 0.28, attackProgress) * smoothstepBetween(0.515, 0.29, attackProgress);
  const reach = smoothstepBetween(0.337, 0.557, attackProgress) * smoothstepBetween(0.787, 0.564, attackProgress);
  const sweep = smoothstepBetween(0.554, 0.704, attackProgress) * smoothstepBetween(0.993, 0.704, attackProgress);
  const attack = smoothstepBetween(0, 0.36, attackProgress) * smoothstepBetween(1, 0.65, attackProgress);
  const response = updateEnemyHitResponse(rig, pose, time);
  const hitAmount = response.active ? 0 : clampUnitZombieRig(pose.hit || 0);
  const hitSide = pose.hitSide || 1;
  const hit = hitAmount * (brute ? 0.68 : 1);
  const headHit = pose.hitHead ? hit : 0.45 * hit;
  if (pose.crawl >= 1) {
    Object.assign(rig.state, {
      time: localTime,
      lead: lead,
      move: move,
      flail: flail,
      twitch: twitch,
      hit: hit,
      wind: wind,
      reach: reach,
      sweep: sweep,
      hitSide: hitSide,
      attack: attack,
      cry: 0,
      hunt: 0,
    });
    return poseCrawlingZombieRig(rig, pose, variation, world);
  }
  const yaw = pose.yaw || 0;
  const pushSide =
    (hit * clampUnitZombieRig(Math.hypot(pose.pushX || 0, pose.pushZ || 0)) * ((pose.pushX || 0) * rigCos(yaw) - (pose.pushZ || 0) * rigSin(yaw))) /
    rigMax(0.001, Math.hypot(pose.pushX || 0, pose.pushZ || 0));
  const load = pose.load || 0;
  const drive = pose.drive || 0;
  const performance = move * (1 - 0.91 * attack) * (1 - 0.81 * load);
  const motion = sampleZombieGaitMotion(rig, pose, cyclePhase, performance, drive);
  const falter = rigSin(RIG_PI * clampUnitZombieRig((pose.falter || 0) / 0.75));
  const sinceSlam = time - (pose.slamAt ?? -5);
  const slam = sinceSlam >= 0 && sinceSlam < 0.67 ? rigSin(sinceSlam * 20) * Math.exp(-sinceSlam * 6.7) : 0;
  const sinceChecked = time - (pose.checkedAt ?? -5);
  const checked = sinceChecked >= 0 && sinceChecked < 0.61 ? rigSin(sinceChecked * 17) * Math.exp(-sinceChecked * 5.92) * (pose.hitSide || 1) : 0;
  const duct = pose.duct || 0;
  const sinceShock = time - (pose.shockAt ?? -5);
  const shock = pose.surge
    ? rigSin((time - pose.surge.time) * 88)
    : sinceShock >= 0 && sinceShock < 0.41
      ? rigSin(sinceShock * 93) * Math.exp(-5.14 * sinceShock)
      : 0;
  const intent = pose.intent;
  const approach = intent === undefined ? 0 : (1 - attack) * (1 - load) * (1 - drive) * (1 - clampUnitZombieRig(response.hit));
  const hunt = (pose.menace || 0) * approach;
  const sinceCry = time - (pose.cryAt ?? -10);
  const sinceBurn = time - (pose.burnAt ?? -5);
  const cry =
    rigMax(smoothstepBetween(0, 0.12, sinceCry) * smoothstepBetween(0.73, 0.31, sinceCry), smoothstepBetween(0, 0.11, sinceBurn) * smoothstepBetween(0.55, 0.29, sinceBurn)) * (1 - attack);
  const focusYaw = (pose.focusYaw || 0) * (1 - 0.59 * attack);
  const focusPitch = (pose.focusPitch || 0) * 0.76;
  const intentLean = approach * (intent === 2 ? 0.17 : intent === 0 ? 0.082 : intent === 3 ? -0.071 : 0);
  const intentRoll = approach * (intent === 0 ? 0.083 : intent === 2 ? -0.131 : 0) * lead;
  const lean =
    -0.48 * slam +
    intentLean -
    0.069 * cry +
    performance * 0.7 * motion[6] +
    0.41 * load +
    0.34 * drive +
    0.32 * falter +
    0.24 * duct -
    0.17 * shock +
    (runner ? 0.417 : brute ? 0.204 : 0.253) +
    0.081 * move -
    0.2 * wind +
    0.282 * reach +
    0.23 * sweep -
    0.21 * hit +
    response.lean;
  const hipYaw = lerpScalar(-0.135 * stepSwing, motion[2], 0.69 * performance) + lead * (0.15 * wind - 0.165 * reach - 0.132 * sweep) + response.pelvis;
  const roll =
    0.41 * checked +
    0.37 * intentRoll +
    0.48 * performance * motion[5] +
    lead * (0.039 + 0.014 * sway + 0.06 * limp) +
    0.041 * rigSin(cycleAngle + 0.029) * move -
    0.149 * pushSide +
    response.roll;
  const hipDrop = (runner ? 0.072 : brute ? 0.052 : 0.047) + move * ((runner ? 0.051 : 0.029) + (runner ? 0.034 : 0.029) * bounce);
  const hipShift = lerpScalar(0.029 * move * rigSin(cycleAngle - 0.07), motion[0], 0.68 * performance) + 0.013 * flail;
  positions.hips.set(
    scale * (hipShift + response.hipX),
    bind.hips.y -
      scale *
        (hipDrop -
          0.51 * performance * motion[1] +
          0.064 * attack +
          0.03 * hit +
          response.drop +
          0.147 * load +
          0.065 * drive +
          0.116 * duct +
          0.096 * falter),
    scale * (0.088 * reach - 0.062 * wind - 0.023 * hit + response.hipZ),
  );
  rotations.hips.setFromEuler(rigScratchEuler.set(0.041 * sway + 0.085 * lean, hipYaw, roll * 0.43 + 0.52 * performance * motion[3]));
  solveWalkingLegs(rig, cyclePhase, stride, move, limp, attack, lead, pose, world);
  placeJointFromParent(rig, 'lumbar', 'hips');
  rotations.lumbar.setFromEuler(rigScratchEuler.set(0.63 * lean, 0.25 * hipYaw + hitSide * 0.12 * hit + 0.43 * response.twist, roll));
  placeJointFromParent(rig, 'chest', 'lumbar');
  const chestYaw =
    -0.42 * checked +
    lead * (0.339 * wind - 0.433 * reach - 0.405 * sweep) +
    lerpScalar(0.153 * stepSwing, motion[4], 0.56 * performance) +
    hitSide * 0.24 * hit +
    response.twist;
  rotations.chest.setFromEuler(rigScratchEuler.set(lean + 0.016 * sway, chestYaw, roll * 0.86 + lead * (0.135 * wind - 0.137 * reach) - 0.092 * hitSide * hit));
  placeJointFromParent(rig, 'neck', 'chest');
  rotations.neck.setFromEuler(
    rigScratchEuler.set(
      lean + 0.253 + 0.31 * focusPitch - 0.181 * headHit + response.neckPitch,
      0.48 * chestYaw + 0.36 * response.headYaw + 0.39 * focusYaw,
      roll + 0.053 * flail + 0.32 * response.headRoll + 0.42 * intentRoll,
    ),
  );
  placeJointFromParent(rig, 'head', 'neck');
  const headPitch =
    focusPitch -
    0.56 * slam -
    0.155 * cry +
    0.33 * intentLean +
    0.44 * performance * motion[7] +
    0.35 * load +
    0.19 * drive +
    0.38 * falter +
    0.158 * duct -
    0.27 * shock +
    (runner ? -0.088 : 0.027) +
    headTilt +
    0.045 * sway +
    0.068 * twitch -
    0.163 * wind +
    0.13 * sweep -
    0.43 * headHit +
    response.headPitch +
    0.19 * response.lean;
  rotations.head.setFromEuler(
    rigScratchEuler.set(
      headPitch,
      focusYaw + 0.096 * flail - 0.078 * twitch - 0.62 * hitSide * headHit + response.headYaw + 0.39 * response.twist,
      intentRoll - lead * (0.114 + 0.044 * sway) + 0.107 * twitch - 0.21 * hitSide * headHit + 0.098 * stepSwing + headTilt + response.headRoll + 0.37 * response.roll,
    ),
  );
  placeJointFromParent(rig, 'jaw', 'head');
  const jawOpen =
    jawBase +
    0.089 * hunt +
    cry * (0.192 + 0.046 * rigSin(sinceCry * 41)) +
    0.123 * load +
    0.098 * drive +
    0.057 * shock +
    0.04 * sway +
    0.056 * twitch +
    0.091 * reach +
    0.141 * wind -
    0.087 * sweep +
    0.152 * headHit +
    0.157 * response.shock;
  rotations.jaw
    .copy(rotations.head)
    .multiply(
      rigScratchQuaternion.setFromEuler(
        rigScratchEuler.set(rigMax(-0.064, rigMin(0.253, jawOpen)), jawYaw + 0.013 * flail + 0.023 * cry * rigSin(sinceCry * 37), lead * 0.022 + jawYaw * 0.5),
      ),
    );
  Object.assign(rig.state, {
    time: localTime,
    lead: lead,
    move: move,
    flail: flail,
    twitch: twitch,
    hit: hit,
    wind: wind,
    reach: reach,
    sweep: sweep,
    hitSide: hitSide,
    attack: attack,
    load: load,
    drive: drive,
    shock: shock,
    intent: intent,
    approach: approach,
    hunt: hunt,
    cry: cry,
  });
  const eye = world?.eye;
  rig.state.close = false;
  if (eye && pose.death < 0) {
    const deltaX = eye.x - pose.x;
    const deltaZ = eye.z - pose.z;
    if (deltaX * deltaX + deltaZ * deltaZ < 2.61) {
      const cosYaw = rigCos(yaw);
      const sinYaw = rigSin(yaw);
      viewerEyeInRigSpace.set(deltaX * cosYaw - deltaZ * sinYaw, eye.y - pose.y, deltaX * sinYaw + deltaZ * cosYaw);
      rig.state.close = true;
    }
  }
  for (const side of rig.sides) poseUprightArm(rig, side, rig.state);
  if (pose.crawl > 0) {
    blendUprightPoseIntoCrawl(rig, pose, variation, world);
  }
  if (withDetail) {
    applyZombieIndividualDetail(rig, pose, rig.portrait ?? (seed >>> 0) % 3);
  }
  return rig;
}

export const zombieCrawlStrideLength = (scale: number, variation: number): number => scale * (1.14 + 0.072 * variation);

/** Forward offset of a crawling limb over its cycle: planted for `plantShare`, then swung ahead. */
export function crawlLimbReachOffset(phase: number, plantShare: number): number {
  if (phase < plantShare) return 0.5 * plantShare - phase;
  const swing = (phase - plantShare) / (1 - plantShare);
  return plantShare * (swing * swing * (3 - 2 * swing) - 0.5) - (1 - plantShare) * swing * (2 * swing - 1) * (swing - 1);
}

/**
 * Height correction for a crawling limb contact at local (side, forward):
 * the curved entry surface when climbing in, otherwise the ground under it.
 */
export function crawlContactHeightOffset(pose: any, world: any, localX: number, localZ: number): number {
  const surface = pose.entry?.surface;
  if (surface) {
    const { a: radiusX, b: radiusY, sin: sinTilt, cos: cosTilt } = surface;
    const startX = (surface.x - localZ * sinTilt) / radiusX;
    const startY = (surface.y + localZ * cosTilt) / radiusY;
    const dirX = cosTilt / radiusX;
    const dirY = sinTilt / radiusY;
    const dirLengthSq = dirX * dirX + dirY * dirY;
    const startDotDir = startX * dirX + startY * dirY;
    const outside = startX * startX + startY * startY - 1;
    const travel = outside / (startDotDir + rigSqrt(rigMax(0, startDotDir * startDotDir - dirLengthSq * outside)));
    return startY - dirY * travel < 0 ? (startX - 1) / dirX : travel;
  }
  if (!world || pose.airborne || pose.slink) return 0;
  const cosYaw = rigCos(pose.yaw || 0);
  const sinYaw = rigSin(pose.yaw || 0);
  const offset = world.ground(pose.x + localX * cosYaw + localZ * sinYaw, pose.z + localZ * cosYaw - localX * sinYaw) - (pose.y || 0);
  return Math.abs(offset) < 0.21 ? offset : 0;
}

/** Poses the rig as a crawler (also used for slinking, clinging and leaping). */
export function poseCrawlingZombieRig(rig: any, pose: any, variation: number, world: any): any {
  const { p: positions, q: rotations, state, scale, response } = rig;
  const { time, lead, reach, sweep, wind, twitch, attack } = state;
  const stride = zombieCrawlStrideLength(scale, variation);
  const cyclePhase = fractionalPart(zombieGaitCyclePosition(pose, stride, variation));
  const move = smoothstepBetween(0.07, 1.92, pose.speed || 0);
  const slink = pose.slink || 0;
  const cling = pose.cling || 0;
  const leap = pose.leap || 0;
  const supine = rigSin(RIG_PI * clampUnitZombieRig((pose.supine || 0) / 0.31));
  const crawlAmount = move * (1 - leap) * (1 - 0.58 * attack);
  const cycleSin = rigSin(cyclePhase * RIG_TAU) * crawlAmount;
  const cycleCos = rigCos(cyclePhase * RIG_TAU) * crawlAmount;
  const doubleBeat = rigSin(cyclePhase * RIG_TAU * 2 - 0.12) * crawlAmount;
  const breath = rigSin(time * 5.6);
  const chestYaw = -0.16 * cycleCos + lead * (0.21 * wind - 0.29 * reach) + 0.73 * response.twist;
  const flatten = 0.093 * slink + 0.11 * cling + 0.077 * supine;
  const legSevered = pose.sever === 'legL' || pose.sever === 'legR';
  positions.hips.set(
    scale * (0.047 * cycleSin + 0.013 * breath + 0.31 * response.hipX),
    scale * (0.339 - 0.028 * doubleBeat - 0.074 * Number(legSevered) - flatten + 0.013 * breath + 0.066 * wind - 0.26 * response.drop),
    scale * (-0.173 + 0.14 * reach - 0.071 * wind + 0.5 * response.hipZ),
  );
  rotations.hips.setFromEuler(rigScratchEuler.set(1.17 + 0.067 * doubleBeat + 0.24 * leap, 0.18 * cycleCos, 0.114 * cycleSin));
  placeJointFromParent(rig, 'lumbar', 'hips');
  rotations.lumbar.setFromEuler(rigScratchEuler.set(1.511 + 0.23 * flatten - 0.24 * wind + 0.06 * doubleBeat, 0.31 * chestYaw, 0.109 * cycleSin));
  placeJointFromParent(rig, 'chest', 'lumbar');
  rotations.chest.setFromEuler(
    rigScratchEuler.set(1.343 + 0.09 * slink - 0.51 * wind - 0.291 * reach + 0.13 * doubleBeat + 0.34 * response.lean, chestYaw, 0.119 * cycleSin + 0.4 * response.roll),
  );
  placeJointFromParent(rig, 'neck', 'chest');
  rotations.neck.setFromEuler(
    rigScratchEuler.set(0.89 + 0.376 * slink - 0.32 * wind + 0.127 * leap + 0.52 * response.neckPitch, 0.48 * chestYaw, -0.13 * cycleSin),
  );
  placeJointFromParent(rig, 'head', 'neck');
  rotations.head.setFromEuler(
    rigScratchEuler.set(
      -0.132 -
        0.83 * (pose.huntPitch ?? 0.21) +
        0.082 * doubleBeat +
        0.046 * twitch +
        0.119 * slink +
        0.174 * leap -
        0.163 * reach +
        0.66 * response.headPitch,
      0.04 * breath - 0.078 * cycleCos + 0.69 * response.headYaw,
      0.14 * cycleSin + 0.064 * twitch + 0.71 * response.headRoll - 0.133 * lead,
    ),
  );
  placeJointFromParent(rig, 'jaw', 'head');
  rotations.jaw
    .copy(rotations.head)
    .multiply(
      rigScratchQuaternion.setFromEuler(rigScratchEuler.set(0.115 + 0.051 * breath + 0.094 * attack + 0.067 * leap + 0.027 * doubleBeat, 0.043 * cycleCos, 0.018 * lead)),
    );
  for (const side of rig.sides) {
    const { side: sideName, sign, arm, shoulder, leg, goal, pole, palm } = side;
    const armPhase = (side.phase = fractionalPart(cyclePhase + (sign > 0 ? 0 : 0.5)));
    const armSwing = clampUnitZombieRig((armPhase - 0.487) / 0.513);
    const armLift = rigSin(RIG_PI * armSwing) ** 2 * crawlAmount;
    const armResponse = response[arm.name];
    const isLead = lead === sign;
    const sideReach = isLead ? reach : 0;
    const sideWind = isLead ? wind : 0;
    const sideSweep = isLead ? sweep : 0;
    placeJointFromParent(rig, shoulder, 'chest');
    rotations[shoulder].copy(rotations.chest).multiply(rigScratchQuaternion.setFromEuler(rigScratchEuler.set(-0.069, -sign * (0.07 + 0.33 * sideReach), sign * 0.066)));
    placeJointFromParent(rig, arm.name, shoulder);
    goal.set(
      sign * scale * (0.268 + 0.046 * armLift + 0.14 * leap + 0.134 * sideWind - 0.29 * sideSweep + 0.32 * armResponse.out),
      scale * (0.047 + 0.113 * armLift + 0.231 * leap + 0.297 * sideWind + 0.414 * sideReach + 0.188 * sideSweep + 0.26 * armResponse.up),
      scale * (0.256 + 0.425 * leap + 0.561 * sideReach + 0.159 * sideSweep - 0.105 * sideWind + 0.26 * armResponse.front) + stride * crawlLimbReachOffset(armPhase, 0.487) * crawlAmount,
    );
    pole.set(sign * (1 - 0.61 * sideReach), -0.19 - 0.66 * sideReach, -0.72);
    goal.y += crawlContactHeightOffset(pose, world, goal.x, goal.z + 0.092 * scale);
    solveTwoBoneLimb(rig, arm, goal, pole, 0.066 * scale + crawlContactHeightOffset(pose, world, goal.x, 0.12 * scale));
    rotations[arm.end]
      .setFromEuler(
        rigScratchEuler.set(
          0.032 + 0.233 * armLift - 0.35 * sideReach - 0.32 * leap,
          sign * (0.083 - 0.19 * armLift - 0.62 * sideSweep),
          sign * (-0.16 + 0.52 * sideReach + 0.27 * leap),
        ),
      )
      .multiply(palm);
    curlHandFingers(rig, side, time, 0.042 + 0.34 * armLift + 0.21 * leap + 0.35 * sideSweep, twitch);
    placeJointFromParent(rig, leg.name, 'hips');
    const legPhase = fractionalPart(armPhase + 0.481);
    const legLift = rigSin(RIG_PI * clampUnitZombieRig((legPhase - 0.534) / 0.466)) ** 2 * crawlAmount;
    const thisLegSevered = pose.sever === 'leg' + sideName;
    const footPitch = 1.34 + 0.23 * legLift + 0.49 * leap + 0.44 * Number(thisLegSevered);
    goal.set(
      sign * scale * (0.188 + 0.09 * legLift + 0.069 * leap),
      scale * (0.191 + 0.133 * legLift + 0.113 * leap - 0.101 * Number(thisLegSevered)),
      scale * (-0.696 + 0.061 * legLift + 0.121 * leap) + stride * crawlLimbReachOffset(legPhase, 0.534) * crawlAmount * (thisLegSevered ? 0.28 : 1),
    );
    pole.set(sign * (0.59 + 0.22 * legLift), -1, 0.48);
    goal.y += crawlContactHeightOffset(pose, world, goal.x, goal.z - 0.021 * scale);
    solveTwoBoneLimb(rig, leg, goal, pole, 0.089 * scale + crawlContactHeightOffset(pose, world, goal.x, -0.38 * scale));
    rotations[leg.end].setFromEuler(rigScratchEuler.set(footPitch, sign * (0.14 + 0.081 * legLift), -0.25 * sign));
  }
  if (pose.tilt) {
    rigScratchQuaternion.setFromAxisAngle(RIG_AXIS_X, pose.tilt);
    for (const joint of SKELETON_JOINT_NAMES) {
      positions[joint].applyQuaternion(rigScratchQuaternion);
      rotations[joint].premultiply(rigScratchQuaternion);
    }
  }
  return rig;
}

/** Blends the already computed upright pose toward the crawl pose by `pose.crawl`. */
export function blendUprightPoseIntoCrawl(rig: any, pose: any, variation: number, world: any): any {
  const { p: positions, q: rotations } = rig;
  rig.blend ??= { hips: createRigVector(), q: SKELETON_JOINT_NAMES.map(createRigQuaternion) };
  const upright = rig.blend;
  upright.hips.copy(positions.hips);
  for (let index = 0; index < SKELETON_JOINT_NAMES.length; index++) upright.q[index].copy(rotations[SKELETON_JOINT_NAMES[index]]);
  poseCrawlingZombieRig(rig, pose, variation, world);
  const uprightWeight = smoothstepBetween(1, 0, pose.crawl);
  positions.hips.lerp(upright.hips, uprightWeight);
  for (let index = 0; index < SKELETON_JOINT_NAMES.length; index++) rotations[SKELETON_JOINT_NAMES[index]].slerp(upright.q[index], uprightWeight);
  placeJointFromParent(rig, 'lumbar', 'hips');
  placeJointFromParent(rig, 'chest', 'lumbar');
  placeJointFromParent(rig, 'neck', 'chest');
  placeJointFromParent(rig, 'head', 'neck');
  placeJointFromParent(rig, 'jaw', 'head');
  for (const { leg, arm, shoulder, fingers } of rig.sides) {
    placeJointFromParent(rig, shoulder, 'chest');
    placeJointFromParent(rig, arm.name, shoulder);
    placeJointFromParent(rig, arm.joint, arm.name);
    placeJointFromParent(rig, arm.end, arm.joint);
    placeJointFromParent(rig, leg.name, 'hips');
    placeJointFromParent(rig, leg.joint, leg.name);
    placeJointFromParent(rig, leg.end, leg.joint);
    for (const { key, parent } of fingers) placeJointFromParent(rig, key, parent);
  }
  return rig;
}

/** Forward offsets (in rig scale) of the sole points tested against corpses. */
export const FOOT_SOLE_PROBE_OFFSETS = [-0.026, 0.073, 0.158];
/** Leg segments of a fallen body as [from joint, to joint, radius]. */
export const CORPSE_LEG_SEGMENTS: [string, string, number][] = [
  ['thighL', 'kneeL', 0.093],
  ['thighR', 'kneeR', 0.093],
  ['kneeL', 'footL', 0.068],
  ['kneeR', 'footR', 0.068],
];
export const stepOverFootGoal = createRigVector();
export const stepOverKneePole = createRigVector();

/**
 * While a zombie turns in through a doorway, lifts its feet over the legs of
 * bodies lying in the same doorway and re-solves the leg into `bones`.
 */
export function stepFeetOverDoorwayCorpses(rig: any, pose: any, others: any[], bones: any[]): void {
  const door = pose.entry?.door;
  if (!door || !pose.entry.turn || pose.sever || pose.crawl) return;
  const doorWeight = smoothstepBetween(0.49, 0.18, Math.abs(pose.z - door.z)) * smoothstepBetween(door.x + 0.18, door.x - 0.09, pose.x);
  if (!doorWeight) return;
  const sinYaw = rigSin(pose.yaw);
  const cosYaw = rigCos(pose.yaw);
  const { p: positions, q: rotations } = rig;
  for (const { leg, sign, phase } of rig.sides) {
    let overlap = 0;
    for (const { rig: corpseRig, pose: corpse } of others) {
      if (!corpse || corpse.death < 0.46 || corpse.death > 4.44 || corpse.entry?.door?.z !== door.z) continue;
      const corpseCos = rigCos(corpse.yaw);
      const corpseSin = rigSin(corpse.yaw);
      const settled = smoothstepBetween(0.46, 0.75, corpse.death) * smoothstepBetween(4.44, 4.2, corpse.death);
      for (const soleOffset of FOOT_SOLE_PROBE_OFFSETS) {
        rigScratchVectorA.set(0, -rig.bind[leg.end].y, soleOffset * rig.scale)
          .applyQuaternion(rotations[leg.end])
          .add(positions[leg.end]);
        const worldX = pose.x - corpse.x + cosYaw * rigScratchVectorA.x + sinYaw * rigScratchVectorA.z;
        const worldZ = pose.z - corpse.z + cosYaw * rigScratchVectorA.z - sinYaw * rigScratchVectorA.x;
        rigScratchVectorB.set(corpseCos * worldX - corpseSin * worldZ, pose.y - corpse.y + rigScratchVectorA.y, corpseSin * worldX + corpseCos * worldZ);
        for (const [fromJoint, toJoint, radius] of CORPSE_LEG_SEGMENTS) {
          if (isZombiePartSevered(corpse, 'leg' + toJoint.at(-1))) continue;
          const segmentStart = corpseRig.p[fromJoint];
          rigScratchVectorC.subVectors(corpseRig.p[toJoint], segmentStart);
          const deltaX = rigScratchVectorB.x - segmentStart.x;
          const deltaZ = rigScratchVectorB.z - segmentStart.z;
          const along = clampUnitZombieRig((deltaX * rigScratchVectorC.x + deltaZ * rigScratchVectorC.z) / (rigScratchVectorC.x * rigScratchVectorC.x + rigScratchVectorC.z * rigScratchVectorC.z || 1));
          const distance = Math.hypot(deltaX - along * rigScratchVectorC.x, deltaZ - along * rigScratchVectorC.z);
          const topY = segmentStart.y + along * rigScratchVectorC.y + radius * corpseRig.scale;
          overlap = rigMax(overlap, (topY - rigScratchVectorB.y) * smoothstepBetween(0.32, 0.086, distance) * settled);
        }
      }
    }
    if (overlap <= 0) continue;
    const footGoal = stepOverFootGoal.copy(positions[leg.end]);
    const swingWindow = smoothstepBetween(0.47, 0.68, phase) * smoothstepBetween(1, 0.84, phase);
    const pastDoor = smoothstepBetween(door.x - 1.17, door.x - 0.89, pose.x + cosYaw * footGoal.x + sinYaw * footGoal.z);
    const amount = doorWeight * smoothstepBetween(0, 0.117, overlap);
    if (amount < 0.001) continue;
    footGoal.y += amount * 0.07 * swingWindow;
    footGoal.z += amount * 0.075 * (1 - swingWindow) * pastDoor;
    const hip = positions[leg.name];
    const legLength = leg.lengths[0] + leg.lengths[1] - 0.004 - 0.012 * amount;
    footGoal.y = rigMax(footGoal.y, hip.y - rigSqrt(rigMax(0.05, legLength * legLength - (hip.x - footGoal.x) ** 2 - (hip.z - footGoal.z) ** 2)));
    const step = (rig.step ??= { p: {}, q: {} });
    for (const joint of [leg.name, leg.joint, leg.end]) {
      const bone = bones[SKELETON_JOINT_NAMES.indexOf(joint)];
      step.p[joint] = bone.position;
      step.q[joint] = bone.quaternion;
    }
    stepOverKneePole.set(sign * 0.173, 0.03, 1);
    const maxShift = 0.075 * rig.scale;
    for (let attempt = 0; attempt < 4; attempt++) {
      solveTwoBoneLimb(step, leg, footGoal, stepOverKneePole);
      const shift = rigMax(step.p[leg.joint].distanceTo(positions[leg.joint]), step.p[leg.end].distanceTo(positions[leg.end]));
      if (shift <= maxShift + 1e-8) {
        const toePitch = amount * 0.27 * smoothstepBetween(0.57, 0.73, phase) * smoothstepBetween(0.92, 0.77, phase);
        step.q[leg.end].multiply(rigScratchQuaternion.setFromAxisAngle(RIG_AXIS_X, -toePitch));
        break;
      }
      if (attempt < 3) footGoal.lerp(positions[leg.end], 1 - (0.94 * maxShift) / shift);
      else
        for (const joint of [leg.name, leg.joint, leg.end]) {
          step.p[joint].copy(positions[joint]);
          step.q[joint].copy(rotations[joint]);
        }
    }
  }
}
