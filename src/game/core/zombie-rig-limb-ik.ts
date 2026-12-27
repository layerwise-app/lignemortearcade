import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { ENEMY_CLIP_CHANNELS, ENEMY_CLIP_FRAMES, ENEMY_LIMP_CLIP, ENEMY_RUN_CLIP_A, ENEMY_RUN_CLIP_B, ENEMY_WALK_CLIP_A, ENEMY_WALK_CLIP_B, createHitResponse } from './enemy-hit-reaction-gait-clips';
import { ENEMY_JOINT_REST_POSITIONS, SKELETON_JOINT_NAMES } from './skeleton-rest-train-wake-kick';

/** Two-bone chain (arm or leg) with its bind-pose correction rotations. */
interface LimbChain {
  name: string;
  joint: string;
  end: string;
  lengths: [number, number];
  upper: Quaternion;
  lower: Quaternion;
}

interface FingerJoint {
  key: string;
  parent: string;
  axis: Vector3;
  d: number;
  n: number;
  gain: number;
}

interface RigSide {
  palm: Quaternion;
  side: string;
  sign: number;
  fingers: FingerJoint[];
  arm: LimbChain;
  leg: LimbChain;
  shoulder: string;
  phase: number;
  goal: Vector3;
  pole: Vector3;
  foot: Quaternion;
}

/** Blends one frame of a baked gait table (millimetre units, looped) into `motion`. */
export function blendGaitMotionFrame(motion: Float32Array, table: ArrayLike<number>, phase: number, weight: number = 1): void {
  const framePosition = phase * ENEMY_CLIP_FRAMES;
  const frame = Math.floor(framePosition);
  const frameOffset = frame * ENEMY_CLIP_CHANNELS;
  const nextOffset = ((frame + 1) % ENEMY_CLIP_FRAMES) * ENEMY_CLIP_CHANNELS;
  const frameFraction = framePosition - frame;
  for (let channel = 0; channel < ENEMY_CLIP_CHANNELS; channel++) {
    const sample = 0.001 * (table[frameOffset + channel] + frameFraction * (table[nextOffset + channel] - table[frameOffset + channel]));
    motion[channel] += weight * (sample - motion[channel]);
  }
}

/** Picks the baked gait for this zombie, samples it at `phase` and stores it on the rig. */
export function sampleZombieGaitMotion(rig: any, pose: any, phase: number, performance: number, drive: number): Float32Array {
  const table = rig.runner || drive > 0.01 ? (rig.brute || pose.seed & 4 ? ENEMY_RUN_CLIP_B : ENEMY_RUN_CLIP_A) : rig.brute || pose.seed & 1 ? ENEMY_WALK_CLIP_B : ENEMY_WALK_CLIP_A;
  const motion: Float32Array = rig.motion ?? new Float32Array(ENEMY_CLIP_CHANNELS);
  blendGaitMotionFrame(motion, table, phase);
  if (pose.limp > 0 && drive === 0) {
    blendGaitMotionFrame(motion, ENEMY_LIMP_CLIP, phase, Math.min(0.68, pose.limp * 1.54));
  }
  rig.motion = motion;
  rig.performance = performance;
  return motion;
}

export function isZombiePartSevered(pose: any, part: string): boolean {
  return pose.sever === part || pose.tear?.prior?.sever === part;
}

export const { sin: rigSin, cos: rigCos, sqrt: rigSqrt, min: rigMin, max: rigMax, PI: RIG_PI } = Math;
export const RIG_TAU = RIG_PI * 2;
/** Per zombie type, three variants of [jaw pitch, jaw yaw, head tilt] picked by seed. */
export const ZOMBIE_PORTRAIT_OFFSETS: Record<string, number[][]> = {
  shambler: [
    [0.014, 0.011, -0.038],
    [-0.028, -0.021, 0.047],
    [0.048, -0.033, 0.026],
  ],
  runner: [
    [0.049, -0.017, 0.041],
    [0.007, 0.028, -0.02],
    [0.065, -0.022, -0.032],
  ],
  brute: [
    [-0.025, 0.01, -0.026],
    [0.036, -0.018, 0.037],
    [0.012, 0.024, 0.021],
  ],
};
export const RIG_AXIS_X = new Vector3(1, 0, 0);
export const RIG_AXIS_Z = new Vector3(0, 0, 1);
export const fractionalPart = (value: number): number => value - Math.floor(value);
export const lerpScalar = (from: number, to: number, amount: number): number => from + amount * (to - from);
export const clampUnitZombieRig = (value: number): number => Math.max(0, Math.min(1, value));

/** Smoothstep of `value` between `edge0` and `edge1` (edges may be reversed). */
export function smoothstepBetween(edge0: number, edge1: number, value: number): number {
  const t = clampUnitZombieRig((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export const createRigQuaternion = (): Quaternion => new Quaternion();
export const createRigVector = (): Vector3 => new Vector3();
export const rigScratchEuler = new Euler(0, 0, 0, 'YXZ');
export const rigScratchMatrix = new Matrix4();
export const rigScratchVectorA = createRigVector();
export const rigScratchVectorB = createRigVector();
export const rigScratchVectorC = createRigVector();
export const rigScratchQuaternion = createRigQuaternion();

/** Sets `out` to the rotation whose X axis runs from `from` to `to`, bent toward `pole`. */
export function aimBoneRotation(out: Quaternion, from: Vector3, to: Vector3, pole: Vector3): Quaternion {
  rigScratchVectorA.subVectors(to, from).normalize();
  rigScratchVectorC.crossVectors(rigScratchVectorA, pole);
  if (rigScratchVectorC.lengthSq() < 1e-8) {
    rigScratchVectorC.crossVectors(rigScratchVectorA, Math.abs(rigScratchVectorA.z) < 0.7 ? RIG_AXIS_Z : RIG_AXIS_X);
  }
  rigScratchVectorC.normalize();
  rigScratchVectorB.crossVectors(rigScratchVectorC, rigScratchVectorA);
  return out.setFromRotationMatrix(rigScratchMatrix.makeBasis(rigScratchVectorA, rigScratchVectorB, rigScratchVectorC));
}

export function createLimbChain(bind: Record<string, Vector3>, name: string, joint: string, end: string): LimbChain {
  const root = bind[name];
  const middle = bind[joint];
  const tip = bind[end];
  const bend = createRigVector().subVectors(middle, root);
  const axis = createRigVector().subVectors(tip, root).normalize();
  bend.addScaledVector(axis, -bend.dot(axis)).normalize();
  return {
    name: name,
    joint: joint,
    end: end,
    lengths: [root.distanceTo(middle), middle.distanceTo(tip)],
    upper: aimBoneRotation(createRigQuaternion(), root, middle, bend).invert(),
    lower: aimBoneRotation(createRigQuaternion(), middle, tip, bend).invert(),
  };
}

/** Builds the 15 finger joints of one hand with their curl axes. */
export function createFingerJoints(bind: Record<string, Vector3>, side: string, sign: number): FingerJoint[] {
  const wrist = bind['wrist' + side];
  const middleKnuckle = bind['d31' + side];
  const acrossKnuckles = createRigVector().subVectors(bind['d21' + side], bind['d51' + side]);
  const palmNormal = createRigVector().crossVectors(createRigVector().subVectors(middleKnuckle, wrist), acrossKnuckles).normalize().multiplyScalar(sign);
  const joints: FingerJoint[] = [];
  for (let digit = 1; digit <= 5; digit++)
    for (let segment = 1; segment <= 3; segment++) {
      const key = 'd' + digit + segment + side;
      const parent = segment === 1 ? 'wrist' + side : 'd' + digit + (segment - 1) + side;
      const along = segment < 3 ? createRigVector().subVectors(bind['d' + digit + (segment + 1) + side], bind[key]) : createRigVector().subVectors(bind[key], bind[parent]);
      const reference = digit === 1 ? createRigVector().subVectors(middleKnuckle, bind[key]).normalize() : palmNormal;
      const axis = createRigVector().crossVectors(along, reference).normalize();
      joints.push({
        key: key,
        parent: parent,
        axis: axis,
        d: digit,
        n: segment,
        gain: digit === 1 ? 0.23 : segment === 1 ? 0.38 : segment === 2 ? 0.95 : 0.49,
      });
    }
  return joints;
}

export function createRigSide(bind: Record<string, Vector3>, side: string, sign: number): RigSide {
  const across = rigScratchVectorA
    .subVectors(bind['d51' + side], bind['d21' + side])
    .normalize()
    .multiplyScalar(sign);
  const forward = rigScratchVectorC.subVectors(bind['d31' + side], bind['wrist' + side]);
  const normal = rigScratchVectorB.crossVectors(forward, across).normalize();
  forward.crossVectors(across, normal);
  return {
    palm: createRigQuaternion()
      .setFromRotationMatrix(rigScratchMatrix.makeBasis(across, normal, forward))
      .invert(),
    side: side,
    sign: sign,
    fingers: createFingerJoints(bind, side, sign),
    arm: createLimbChain(bind, 'arm' + side, 'elbow' + side, 'wrist' + side),
    leg: createLimbChain(bind, 'thigh' + side, 'knee' + side, 'foot' + side),
    shoulder: 'shoulder' + side,
    phase: 0,
    goal: createRigVector(),
    pole: createRigVector(),
    foot: createRigQuaternion(),
  };
}

export const limbIkDirection = createRigVector();
export const limbIkBendDirection = createRigVector();

/**
 * Two-bone IK: places the middle and end joints of `limb` so the end reaches
 * `goal`, bending toward `pole`. With `floorY` the middle joint is kept above it.
 */
export function solveTwoBoneLimb(rig: any, limb: LimbChain, goal: Vector3, pole: Vector3, floorY?: number): void {
  const { p: positions, q: rotations } = rig;
  const {
    name: rootName,
    joint: jointName,
    end: endName,
    lengths: [upperLength, lowerLength],
  } = limb;
  const root: Vector3 = positions[rootName];
  const middle: Vector3 = positions[jointName];
  const tip: Vector3 = positions[endName];
  limbIkDirection.subVectors(goal, root);
  const distance = rigMax(0.001, limbIkDirection.length());
  limbIkDirection.multiplyScalar(1 / distance);
  const maxReach = upperLength + lowerLength - 0.0015;
  const overshoot = distance - maxReach;
  const softReach = limb.name.startsWith('arm') ? maxReach + 0.5 * (overshoot - rigSqrt(overshoot * overshoot + 39e-5)) : rigMin(distance, maxReach);
  const reach = rigMax(Math.abs(upperLength - lowerLength) + 0.002, softReach);
  const along = (upperLength * upperLength - lowerLength * lowerLength + reach * reach) / (2 * reach);
  limbIkBendDirection.copy(pole).addScaledVector(limbIkDirection, -limbIkDirection.dot(pole));
  if (limbIkBendDirection.lengthSq() < 1e-8) {
    limbIkBendDirection.crossVectors(limbIkDirection, Math.abs(limbIkDirection.z) < 0.7 ? RIG_AXIS_Z : RIG_AXIS_X);
  }
  limbIkBendDirection.normalize();
  const bendHeight = rigSqrt(rigMax(0, upperLength * upperLength - along * along));
  middle.copy(root).addScaledVector(limbIkDirection, along);
  if (floorY !== undefined && middle.y + limbIkBendDirection.y * bendHeight < floorY) {
    const upAcross = rigScratchVectorB.set(0, 1, 0).addScaledVector(limbIkDirection, -limbIkDirection.y).normalize();
    const sideways = rigScratchVectorA.crossVectors(upAcross, limbIkDirection);
    const upAmount = clampUnitZombieRig(((floorY - middle.y) / (bendHeight * upAcross.y || 1e-6)) * 0.5 + 0.5) * 2 - 1;
    const sideAmount = (sideways.dot(limbIkBendDirection) < 0 ? -1 : 1) * rigSqrt(rigMax(0, 1 - upAmount * upAmount));
    limbIkBendDirection.copy(upAcross).multiplyScalar(upAmount).addScaledVector(sideways, sideAmount);
  }
  middle.addScaledVector(limbIkBendDirection, bendHeight);
  tip.copy(root).addScaledVector(limbIkDirection, reach);
  aimBoneRotation(rotations[rootName], root, middle, limbIkBendDirection).multiply(limb.upper);
  aimBoneRotation(rotations[jointName], middle, tip, limbIkBendDirection).multiply(limb.lower);
}

/** Positions `joint` from its bind offset to `parent`, rotated by the parent's rotation. */
export function placeJointFromParent(rig: any, joint: string, parent: string): void {
  const { p: positions, bind, q: rotations } = rig;
  positions[joint].subVectors(bind[joint], bind[parent]).applyQuaternion(rotations[parent]).add(positions[parent]);
}

/** Lifts a foot goal onto uneven ground and returns the foot pitch adjusted to the slope. */
export function adaptFootToGroundSlope(rig: any, side: RigSide, pose: any, world: any, footPitch: number): number {
  const { goal, leg } = side;
  const { scale } = rig;
  const yaw = pose.yaw || 0;
  const cosYaw = rigCos(yaw);
  const sinYaw = rigSin(yaw);
  const worldX = pose.x + cosYaw * goal.x + sinYaw * goal.z;
  const worldZ = pose.z + cosYaw * goal.z - sinYaw * goal.x;
  const baseY = pose.y || 0;
  const groundOffset = world.ground(worldX, worldZ) - baseY;
  if (!(Math.abs(groundOffset) < 0.33 * scale)) return footPitch;
  const heelDistance = 0.066 * scale;
  const toeDistance = 0.166 * scale;
  const heelOffset = world.ground(worldX - sinYaw * heelDistance, worldZ - cosYaw * heelDistance) - baseY;
  const toeOffset = world.ground(worldX + sinYaw * toeDistance, worldZ + cosYaw * toeDistance) - baseY;
  const slope = Math.abs(toeOffset - groundOffset) < 0.129 && Math.abs(heelOffset - groundOffset) < 0.129 ? Math.atan2(toeOffset - heelOffset, toeDistance + heelDistance) : 0;
  const clampedSlope = rigMin(0.43, rigMax(-0.43, slope));
  const weight = smoothstepBetween(0.33 * scale, 0.188 * scale, Math.abs(groundOffset));
  const adjustedPitch = footPitch - weight * clampedSlope;
  goal.y += groundOffset * weight + rig.bind[leg.end].y * (rigCos(adjustedPitch) - rigCos(footPitch));
  return adjustedPitch;
}

/** Computes the walking foot goal and foot rotation of one side for the current gait phase. */
export function computeWalkFootGoal(
  rig: any,
  side: RigSide,
  cyclePhase: number,
  stride: number,
  move: number,
  limp: number,
  attack: number,
  lead: number,
  pose: any,
  world: any,
): void {
  const { leg, goal, foot, sign } = side;
  const { runner, brute, scale, bind } = rig;
  const phase = (side.phase = fractionalPart(cyclePhase + (sign > 0 ? 0 : 0.5)));
  const leadLimp = sign === lead ? limp : 0;
  const hurry = runner ? 1 : pose.drive || 0;
  stride *= 1 + (pose.drive || 0) * 0.91;
  const stanceShare = lerpScalar(brute ? 0.58 : 0.606, 0.342, hurry) + 0.066 * leadLimp;
  const halfStance = 0.5 * stanceShare * stride;
  let forward = halfStance - phase * stride;
  let lift = 0;
  const heelPitch = lerpScalar(0.21, 0.09, hurry);
  const toePitch = lerpScalar(0.49, 0.89, hurry);
  let footPitch = toePitch * smoothstepBetween(stanceShare * 0.56, stanceShare, phase) - heelPitch * smoothstepBetween(stanceShare * 0.32, 0, phase);
  if (phase > stanceShare) {
    const swing = (phase - stanceShare) / (1 - stanceShare);
    const swingEase = swing * swing * (3 - 2 * swing);
    forward = lerpScalar(-halfStance, halfStance, swingEase) - (1 - stanceShare) * stride * swing * (2 * swing - 1) * (swing - 1);
    footPitch = lerpScalar(toePitch, -heelPitch, smoothstepBetween(0.13, 0.88, swing)) + 0.28 * rigSin(swing * RIG_TAU) * rigSin(RIG_PI * swing);
    lift = lerpScalar(0.096, 0.231, hurry) * rigSin(RIG_PI * swing) ** 2;
    lift += 0.121 * hurry * smoothstepBetween(0, 0.27, swing) * smoothstepBetween(0.58, 0.27, swing);
    const motion = rig.motion;
    const footChannel = sign > 0 ? 14 : 23;
    const bakedWeight = rig.performance * rigSin(RIG_PI * swing);
    lift = lerpScalar(lift, rigMax(0, motion[footChannel + 1] - 0.089), bakedWeight * 0.56);
    footPitch = lerpScalar(footPitch, rigMax(-0.38, rigMin(1.41, motion[footChannel + 2] - 0.241)), bakedWeight * 0.37);
  }
  const response = rig.response[side.arm.name];
  footPitch *= move * (1 - 0.66 * leadLimp) * (1 - response.support);
  lift *= 1 - response.support;
  const pitchRise = rigMax(0.177 * rigSin(footPitch), -0.063 * rigSin(footPitch));
  const goalY = bind[leg.end].y * rigCos(footPitch) + scale * (pitchRise + move * lift * (1 - 0.76 * leadLimp));
  const stanceWidth = (brute ? 0.174 : 0.111) + 0.036 * (1 - move) + 0.029 * attack;
  const idleForward = (sign === lead ? -1 : 1) * (0.081 + 0.119 * attack);
  goal.set(scale * sign * (stanceWidth + 0.015 * rigSin(phase * RIG_TAU)), goalY, lerpScalar(idleForward * scale, forward, move));
  const bakedFootX = rig.motion[sign > 0 ? 14 : 23];
  goal.x = lerpScalar(goal.x, sign * scale * rigMax(0.091, rigMin(0.275, bakedFootX * sign)), rig.performance * 0.56);
  goal.y += scale * response.lift;
  goal.z += scale * response.step;
  goal.x += sign * scale * 0.41 * response.lift;
  footPitch += 0.3 * response.knee;
  if (world) {
    footPitch = adaptFootToGroundSlope(rig, side, pose, world, footPitch);
  }
  foot.setFromEuler(rigScratchEuler.set(footPitch, sign * (0.095 + leadLimp * 0.13), 0.04 * leadLimp * sign));
}

/** Drops the hips so both feet can reach their goals, then solves both legs. */
export function solveWalkingLegs(
  rig: any,
  cyclePhase: number,
  stride: number,
  move: number,
  limp: number,
  attack: number,
  lead: number,
  pose: any,
  world: any,
): void {
  const { p: positions, q: rotations } = rig;
  for (const side of rig.sides) {
    computeWalkFootGoal(rig, side, cyclePhase, stride, move, limp, attack, lead, pose, world);
    const { leg, goal } = side;
    placeJointFromParent(rig, leg.name, 'hips');
    const hip = positions[leg.name];
    const legLength = leg.lengths[0] + leg.lengths[1] - 0.004;
    const reachHeight = rigSqrt(rigMax(0.05, legLength * legLength - (hip.x - goal.x) ** 2 - (hip.z - goal.z) ** 2));
    const excess = hip.y - goal.y - reachHeight;
    positions.hips.y -= 0.5 * (excess + rigSqrt(excess * excess + 9e-5));
  }
  for (const side of rig.sides) {
    const { leg, goal, pole, sign, foot } = side;
    placeJointFromParent(rig, leg.name, 'hips');
    pole.set(sign * (0.173 + 0.135 * attack + 0.63 * rig.response[side.arm.name].knee), 0.03, 1);
    solveTwoBoneLimb(rig, leg, goal, pole);
    rotations[leg.end].copy(foot);
  }
}

/** Curls all finger joints of one hand. */
export function curlHandFingers(rig: any, side: RigSide, time: number, curl: number, twitch: number): void {
  for (const { key, parent, axis, d: digit, gain } of side.fingers) {
    placeJointFromParent(rig, key, parent);
    const angle = curl * (0.83 + 0.056 * digit) + 0.13 * rigSin(digit * 1.77 + time * 5.2) + twitch * 0.16;
    rig.q[key].copy(rig.q[parent]).multiply(rigScratchQuaternion.setFromAxisAngle(axis, gain * angle));
  }
}

/** The viewer's eye in the zombie's local space, valid while `state.close` is set. */
export const viewerEyeInRigSpace = createRigVector();

/** Pushes a hand goal back so the hand does not pass through the nearby viewer's eye. */
export function keepHandGoalOffViewerEye(rig: any, side: RigSide, handGoal: Vector3): void {
  const { p: positions, scale } = rig;
  const { arm } = side;
  const shoulder = positions[arm.name];
  const deltaX = viewerEyeInRigSpace.x - shoulder.x;
  const deltaZ = viewerEyeInRigSpace.z - shoulder.z;
  const distance = rigSqrt(deltaX * deltaX + deltaZ * deltaZ);
  if (distance < 0.08 || distance > 1.18 * scale) return;
  const dirX = deltaX / distance;
  const dirZ = deltaZ / distance;
  const vertical = handGoal.y - viewerEyeInRigSpace.y;
  const lateral = (viewerEyeInRigSpace.x - handGoal.x) * dirZ - (viewerEyeInRigSpace.z - handGoal.z) * dirX;
  const nearness = smoothstepBetween(0.446, 0.11, rigSqrt(vertical * vertical + lateral * lateral));
  const margin = 0.313 * scale * nearness;
  const depth = (handGoal.x - viewerEyeInRigSpace.x) * dirX + (handGoal.z - viewerEyeInRigSpace.z) * dirZ + margin;
  const pushBack = rigMax(0, depth + 0.046) * smoothstepBetween(-0.046, 0.048, depth) * nearness;
  if (pushBack > 0) {
    handGoal.x -= dirX * pushBack;
    handGoal.z -= dirZ * pushBack;
  }
}

/** Poses shoulder, arm, wrist and fingers of one side of an upright zombie. */
export function poseUprightArm(rig: any, side: RigSide, state: any): void {
  const { p: positions, q: rotations, brute, runner } = rig;
  const {
    time,
    lead,
    move,
    flail,
    twitch,
    hit,
    wind,
    reach,
    sweep,
    hitSide,
    attack,
  } = state;
  const { arm, shoulder, goal, pole, sign } = side;
  const isLead = lead === sign;
  const attacks = isLead || brute;
  const phaseAngle = side.phase * RIG_TAU;
  const swing = -rigCos(phaseAngle - 0.17);
  const moveSwing = move * swing;
  const jitter = 0.018 * twitch + 0.012 * rigSin(6.7 * time + sign);
  placeJointFromParent(rig, shoulder, 'chest');
  const response = rig.response[arm.name];
  const hitTowardSide = hit * hitSide * sign;
  const shoulderSwing = attacks ? 0.45 * reach - 0.27 * wind : 0.15 * wind - 0.32 * reach;
  rotations[shoulder]
    .copy(rotations.chest)
    .multiply(
      rigScratchQuaternion.setFromEuler(
        rigScratchEuler.set(
          -0.12 - 0.13 * moveSwing,
          -sign * (0.13 + shoulderSwing + response.shoulder),
          sign * (0.1 + 0.19 * wind - 0.11 * hitTowardSide + 0.21 * response.snap),
        ),
      ),
    );
  placeJointFromParent(rig, arm.name, shoulder);
  const armRoot = positions[arm.name];
  const armLength = arm.lengths[0] + arm.lengths[1];
  let handOut;
  let handUp;
  let handFront;
  if (runner) {
    handOut = 0.032 + 0.045 * move + 0.05 * flail;
    handUp = -0.293 + 0.126 * moveSwing + 0.098 * move + 0.038 * flail;
    handFront = 0.277 + 0.23 * moveSwing - 0.04 * move;
  } else if (brute) {
    handOut = 0.133 + 0.065 * flail;
    handUp = -0.394 + 0.083 * moveSwing + 0.056 * flail;
    handFront = 0.313 + 0.15 * moveSwing;
  } else if (isLead) {
    handOut = 0.027 + 0.04 * flail;
    handUp = -0.188 + 0.129 * moveSwing + 0.081 * flail;
    handFront = 0.387 + 0.088 * moveSwing;
  } else {
    handOut = 0.083 - 0.021 * flail;
    handUp = -0.473 + 0.06 * moveSwing + 0.041 * flail;
    handFront = 0.088 + 0.128 * moveSwing;
  }
  if (attacks) {
    handOut = lerpScalar(handOut, 0.272, wind);
    handUp = lerpScalar(handUp, isLead ? 0.322 : 0.142, wind);
    handFront = lerpScalar(handFront, isLead ? 0.053 : 0.253, wind);
    handOut = lerpScalar(handOut, -0.103, reach);
    handUp = lerpScalar(handUp, isLead ? 0.151 : 0.045, reach);
    handFront = lerpScalar(handFront, 0.61, reach);
    handOut = lerpScalar(handOut, brute ? -0.17 : -0.39, sweep);
    handUp = lerpScalar(handUp, -0.217, sweep);
    handFront = lerpScalar(handFront, 0.265, sweep);
  } else {
    handUp += 0.132 * wind - 0.037 * reach;
    handFront += 0.209 * wind - 0.17 * reach;
    handOut += 0.099 * reach;
  }
  const motion = rig.motion;
  const handChannel = sign > 0 ? 8 : 17;
  const bakedWeight = rig.performance * (brute ? 0.56 : runner ? 0.62 : 0.71);
  handOut = lerpScalar(handOut, motion[handChannel] * sign, bakedWeight);
  handUp = lerpScalar(handUp, motion[handChannel + 1], bakedWeight);
  handFront = lerpScalar(handFront, motion[handChannel + 2], bakedWeight);
  const { intent, hunt, cry, approach } = state;
  if (!runner && !brute && approach > 0) {
    if (intent === 0 && !isLead) {
      handOut = lerpScalar(handOut, -0.228, 0.81 * approach);
      handUp = lerpScalar(handUp, -0.236 + 0.02 * moveSwing, 0.77 * approach);
      handFront = lerpScalar(handFront, 0.147, 0.84 * approach);
    } else if (intent === 1 && isLead) {
      handOut = lerpScalar(handOut, -0.167 + 0.09 * flail, 0.66 * approach);
      handUp = lerpScalar(handUp, -0.034 + 0.124 * moveSwing, 0.69 * approach);
      handFront = lerpScalar(handFront, 0.445, 0.66 * approach);
    } else if (intent === 2) {
      handUp -= approach * (isLead ? 0.106 : 0.055);
      handFront += approach * (isLead ? 0.092 : 0.019);
    } else if (intent === 3) {
      handOut += approach * 0.058;
      handUp += approach * (0.161 + 0.105 * flail);
      handFront += approach * (isLead ? 0.042 : 0.146);
    }
  }
  if (hunt > 0) {
    handOut = lerpScalar(handOut, isLead ? -0.044 : 0.062, hunt * 0.53);
    handUp = lerpScalar(handUp, (isLead ? 0.028 : -0.06) + 0.048 * flail, hunt * (isLead ? 0.67 : 0.39));
    handFront = lerpScalar(handFront, isLead ? 0.491 : 0.396, hunt * 0.73);
  }
  handUp += cry * (isLead ? 0.08 : -0.061);
  const strain = state.load + 0.65 * state.drive;
  if (strain) {
    handOut = lerpScalar(handOut, isLead ? 0.052 : -0.03, strain);
    handUp = lerpScalar(handUp, isLead ? 0.11 : -0.08, strain);
    handFront = lerpScalar(handFront, 0.335, strain);
  }
  if (state.shock) {
    handOut += 0.093 * state.shock * sign;
    handUp += 0.19 * state.shock;
  }
  goal
    .set((handOut + response.out) * sign + jitter, handUp + jitter + 0.111 * hit + response.up, handFront - 0.055 * hit + response.front)
    .multiplyScalar(armLength / 0.51)
    .add(armRoot);
  pole.set(
    sign * (0.46 + 0.91 * wind + 0.27 * attack),
    -0.64 - 0.25 * reach + 0.38 * response.snap,
    -0.72 + 0.23 * moveSwing - 0.23 * response.snap,
  );
  pole.lerp(rigScratchVectorA.fromArray(motion, handChannel + 3), bakedWeight * 0.63);
  if (state.close) {
    keepHandGoalOffViewerEye(rig, side, goal);
  }
  solveTwoBoneLimb(rig, arm, goal, pole);
  const wristDroop = (!attacks && !runner ? 0.22 : 0) + 0.35 * +(intent === 2) * approach - 0.159 * hunt;
  rotations[arm.end]
    .copy(rotations[arm.joint])
    .multiply(
      rigScratchQuaternion.setFromEuler(
        rigScratchEuler.set(
          0.165 + wristDroop + 0.131 * flail - 0.25 * reach + 0.13 * hit - 0.34 * response.snap,
          sign * (-0.16 + 0.1 * flail - 0.076 * sweep),
          sign * (0.16 + 0.21 * reach - 0.11 * hit + 0.21 * response.snap),
        ),
      ),
    );
  curlHandFingers(rig, side, time, 0.63 + 0.14 * flail - 0.34 * reach + 0.32 * sweep + response.curl - 0.19 * hunt + 0.21 * cry, twitch);
}

/** Creates the pose rig (bind pose, joint positions and rotations) for a zombie type. */
export function createZombieRig(type: string): any {
  const bind: Record<string, Vector3> = {};
  const positions: Record<string, Vector3> = {};
  const rotations: Record<string, Quaternion> = {};
  for (const joint of SKELETON_JOINT_NAMES) {
    bind[joint] = createRigVector().fromArray(ENEMY_JOINT_REST_POSITIONS[type][joint]);
    positions[joint] = bind[joint].clone();
    rotations[joint] = createRigQuaternion();
  }
  return {
    bind: bind,
    p: positions,
    q: rotations,
    type: type,
    scale: bind.hips.y / 0.956596,
    runner: type === 'runner',
    brute: type === 'brute',
    sides: [createRigSide(bind, 'L', 1), createRigSide(bind, 'R', -1)],
    state: {},
    response: createHitResponse(),
  };
}

export const handTwistRotation = createRigQuaternion();
export const fingerChainRotation = createRigQuaternion();
export const fingerScratchRotation = createRigQuaternion();

/** Twists the forearm and wrist and gives each finger its own spread and curl. */
export function applyHandDetailPose(rig: any, side: RigSide, twist: number, spread: number, curl: number, wavePhase: number): void {
  const { p: positions, q: rotations } = rig;
  const { arm, side: sideName, sign } = side;
  const wrist = arm.end;
  const middleFingerKey = 'd32' + sideName;
  const handAxis = rigScratchVectorA.subVectors(positions[middleFingerKey], positions[wrist]).normalize();
  handTwistRotation.setFromAxisAngle(handAxis, twist);
  rotations[wrist].premultiply(handTwistRotation);
  const spreadAxis = rigScratchVectorB.subVectors(positions['d21' + sideName], positions['d51' + sideName])
    .cross(handAxis)
    .normalize()
    .applyQuaternion(handTwistRotation);
  let fingerCurl = 0;
  for (const finger of side.fingers) {
    const { d: digit, n: segment, key, parent, gain } = finger;
    if (segment === 1) {
      fingerChainRotation.copy(handTwistRotation);
      fingerCurl =
        curl * (0.4 + 0.166 * digit) +
        0.18 * rigSin(wavePhase + digit * 1.63) * spread +
        Math.max(0, digit - 3) * spread * 0.209 +
        (digit === 1 ? 0.15 : digit === 2 ? -0.122 : digit === 4 ? 0.114 : 0.015) * (0.35 + 0.68 * spread);
      if (digit !== 3) {
        const spreadAngle = digit === 1 ? -0.216 : (digit - 3) * 0.079;
        fingerChainRotation.premultiply(fingerScratchRotation.setFromAxisAngle(spreadAxis, spreadAngle * spread));
      }
    }
    if (key !== middleFingerKey) {
      placeJointFromParent(rig, key, parent);
    }
    if (digit !== 3 || segment !== 1) {
      const curlAxis = rigScratchVectorC.copy(finger.axis).applyQuaternion(rotations[key]);
      fingerChainRotation.multiply(fingerScratchRotation.setFromAxisAngle(curlAxis, fingerCurl * gain + (segment === 3 ? 0.123 : 0)));
    }
    rotations[key].premultiply(fingerChainRotation);
  }
  handAxis.subVectors(positions[wrist], positions[arm.joint]).normalize();
  rotations[arm.joint].premultiply(fingerScratchRotation.setFromAxisAngle(handAxis, twist * (rig.runner ? 0.81 : 0.61)));
  handAxis.subVectors(positions[arm.joint], positions[arm.name]).normalize();
  rotations[arm.name].premultiply(fingerScratchRotation.setFromAxisAngle(handAxis, twist * 0.19 * sign));
}

/** Per-individual detail: jaw set, hand twist and finger spread, toe turn-out. */
export function applyZombieIndividualDetail(rig: any, pose: any, portrait: number): void {
  const { q: rotations, state, response } = rig;
  const { time, lead, move, wind, reach, sweep, twitch, cry, hunt } = state;
  const variation = (((pose.seed || 0) >>> 3) & 7) / 7;
  const upright = 1 - clampUnitZombieRig(pose.crawl || 0);
  const slowWave = rigSin(time * (3.46 + 0.47 * variation) + variation * 4.31);
  const shock = response.shock;
  const fastWave = rigSin(time * 8.13 + variation * 7.7);
  const duct = pose.duct || 0;
  const jawPitch =
    (portrait === 0 ? -0.028 : portrait === 1 ? 0.018 : -0.045) +
    0.032 * slowWave +
    0.013 * fastWave -
    0.047 * sweep +
    0.049 * shock +
    (0.028 + 0.017 * variation) * (cry + wind) -
    0.022 * reach;
  const jawYaw = lead * (0.019 * slowWave + 0.038 * shock - 0.014 * twitch);
  rotations.jaw.multiply(rigScratchQuaternion.setFromEuler(rigScratchEuler.set(jawPitch, jawYaw, 0.51 * jawYaw)));
  if (!!upright)
    for (const side of rig.sides) {
      const { arm, leg, sign } = side;
      const isLead = sign === lead;
      const phaseAngle = side.phase * RIG_TAU;
      const attackShare = isLead ? 1 : rig.brute ? 0.69 : 0.29;
      const attackTwist = attackShare * (0.17 * wind - 0.26 * reach + 0.19 * sweep);
      const walkTwist = 0.082 * move * rigSin(phaseAngle - 0.31);
      const snap = response[arm.name].snap;
      const ductTwist = duct * (isLead ? -0.31 : 0.24);
      const twist =
        sign *
        upright *
        ((variation - 0.5) * 0.49 + (isLead ? -0.064 : 0.207) + attackTwist + walkTwist + 0.091 * slowWave - 0.11 * hunt * attackShare + 0.196 * snap + ductTwist);
      const spread = upright * (0.31 + 0.17 * fastWave + 0.52 * reach * attackShare + 0.23 * hunt + 0.18 * shock);
      const curl =
        upright *
        ((isLead ? -0.059 : 0.105) +
          0.13 * slowWave +
          0.12 * variation +
          attackShare * (0.18 * wind - 0.19 * reach + 0.23 * sweep) -
          0.17 * snap +
          0.68 * ductTwist);
      applyHandDetailPose(rig, side, twist, spread, curl, time * 3.3 + sign);
      const swingWindow = smoothstepBetween(rig.runner ? 0.36 : 0.58, 0.81, side.phase) * smoothstepBetween(1, 0.86, side.phase);
      const footTurn = sign * (variation - 0.36) * 0.095 + 0.37 * (pose.focusYaw || 0) * move * swingWindow;
      rotations[leg.end].premultiply(rigScratchQuaternion.setFromAxisAngle(rigScratchVectorA.set(0, 1, 0), footTurn * upright));
    }
}
