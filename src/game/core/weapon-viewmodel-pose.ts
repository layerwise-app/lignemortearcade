import { Euler, Quaternion, Vector3 } from 'three';
import type { Object3D } from 'three';
import { HAND_PALM_ANCHOR, MAGAZINE_GRIP_POSE, SHELL_GRIP_POSE, placeHandAtPalm } from './viewmodel-loader-glove-morph';

/**
 * Per-frame inputs of the first-person weapon animation. Every field is optional; the 0..1 fields are
 * progress or blend values produced by the player simulation.
 */
export interface ViewmodelPoseState {
  time?: number;
  weapon?: string;
  motion?: number;
  ads?: number;
  sight?: number;
  sprint?: number;
  carry?: number;
  leanForward?: number;
  crouch?: number;
  brace?: number;
  raise?: number;
  close?: number;
  swap?: number;
  recover?: number;
  throw?: number;
  melee?: number;
  reload?: number;
  reloadAge?: number;
  reloadLead?: number;
  reloadTail?: number;
  reloadLast?: boolean;
  reloadEmpty?: boolean;
  ammo?: number | null;
  shotAge?: number;
  recoil?: number;
  recoilSide?: number;
  swayX?: number;
  swayY?: number;
  inertiaX?: number;
  inertiaY?: number;
  gaitX?: number;
  gaitY?: number | null;
  accelX?: number;
  accelZ?: number;
  strafe?: number;
  stride?: number;
  jump?: number;
  vy?: number;
  descent?: number;
  landing?: number;
  breath?: number;
}

/** Soft limiter: close to `value` near zero, levelling off towards `limit`. */
export const softLimitSway = (value: number, limit: number): number => value / Math.hypot(1, value / limit);
/** Clamped smoothstep over 0..1. */
export const smoothstepClamped01 = (value: number): number =>
  value <= 0 ? 0 : value >= 1 ? 1 : value * value * (3 - 2 * value);
/** 1 in the middle of a 0..1 action, easing to 0 over the first and last eighth. */
export const actionMidWindow = (progress: number): number => smoothstepClamped01(progress * 8) * smoothstepClamped01((1 - progress) * 8);

/** Body sway that the arms inherit from looking around, walking and accelerating. */
export class ViewmodelBodySway {
  declare yaw: number;
  declare pitch: number;
  declare roll: number;
  declare viewRoll: number;
  declare free: number;

  update(state: ViewmodelPoseState, motion: number = state.motion ?? 1): this {
    const swayX = state.swayX ?? 0;
    const swayY = state.swayY ?? 0;
    const inertiaX = state.inertiaX ?? swayX;
    const inertiaY = state.inertiaY ?? swayY;
    const gaitX = state.gaitX ?? 0;
    const gaitY = state.gaitY ?? 0;
    const hipBlend = 1 - smoothstepClamped01(state.ads ?? 0);
    const sprint = state.sprint ?? 0;
    const throwProgress = state.throw ?? 0;
    const throwSettle = 1 - smoothstepClamped01(throwProgress / 0.25) + smoothstepClamped01((throwProgress - 0.57) / 0.43);
    const scale = motion * hipBlend;
    this.yaw = scale * softLimitSway(0.013 * swayX + 0.025 * inertiaX - 0.19 * gaitX, 0.158);
    this.pitch = scale * softLimitSway(-0.009 * swayY - 0.013 * inertiaY - 0.53 * gaitY - 0.016 * (state.accelZ ?? 0), 0.115);
    this.roll = scale * softLimitSway(-0.36 * gaitX - 0.012 * (state.accelX ?? 0) - 0.004 * inertiaX, 0.047);
    this.viewRoll =
      throwSettle *
      scale *
      softLimitSway(0.0028 * (inertiaX - swayX) - (0.16 + 0.064 * sprint) * gaitX - 0.0026 * (state.accelX ?? 0), 0.012);
    return this;
  }

  /** How much of the sway reaches the arms: none while aiming, raised, swapping, reloading, throwing or striking. */
  carry(state: ViewmodelPoseState, raise: number): this {
    this.free =
      (1 - smoothstepClamped01(state.ads ?? 0)) *
      (1 - smoothstepClamped01(raise)) *
      (1 - (state.swap ?? 0)) *
      (1 - actionMidWindow(state.reload ?? 0)) *
      (1 - actionMidWindow(state.throw ?? 0)) *
      (1 - actionMidWindow(state.melee ?? 0));
    return this;
  }

  /** Shifts a shoulder position by the sway; `side` is 1 or -1. */
  clavicle(position: Vector3, side: number): void {
    position.x -= 0.042 * this.yaw * this.free;
    position.y += (0.027 * this.pitch + side * 0.141 * this.roll) * this.free;
    position.z -= side * 0.113 * this.yaw * this.free;
  }
}

export const { sin: mathSinWeaponViewmodel, cos: mathCosWeaponViewmodel, PI: MATH_PI, exp: mathExpWeaponViewmodel } = Math;
export const clampUnitWeaponViewmodel = (value: number): number => Math.max(0, Math.min(1, value));
export const lerpScalarWeaponViewmodel = (from: number, to: number, amount: number): number => from + (to - from) * amount;
export const smoothstepUnitWeaponViewmodel = (value: number): number => value * value * (3 - 2 * value);
/** Smoothstep of `value` between `start` and `end`. */
export const smoothstepRange = (value: number, start: number = 0, end: number = 1): number =>
  smoothstepUnitWeaponViewmodel(clampUnitWeaponViewmodel((value - start) / (end - start)));

/** Shotgun reload progress with the lead-in and tail-out time folded in, in units of one shell cycle. */
export function getShellReloadCycle(state: ViewmodelPoseState): number {
  const lead = state.reloadLead ?? 0;
  const tail = state.reloadTail ?? 0;
  return ((state.reload ?? 0) * (0.58 + lead + tail) - lead) / 0.58;
}

/** Window that eases in between `inStart..inEnd` and back out between `outStart..outEnd`. */
export const easeWindow = (value: number, inStart: number, inEnd: number, outStart: number, outEnd: number): number =>
  smoothstepRange(value, inStart, inEnd) * (1 - smoothstepRange(value, outStart, outEnd));
export const squareValue = (value: number): number => value * value;
/** Gaussian bump centred on `center`. */
export const gaussianPulse = (value: number, center: number, width: number): number =>
  mathExpWeaponViewmodel(-squareValue((value - center) / width));

/** Travel of the shotgun pump, by time since the shot. */
export function getShotgunPumpTravel(shotAge: number): number {
  return 0.092 * easeWindow(shotAge, 0.14, 0.307, 0.378, 0.595);
}

/** Travel of the rifle bolt, by time since the shot; it stays back on an empty magazine. */
export function getRifleBoltTravel(shotAge: number, ammo: number | null | undefined, reload: number, reloadEmpty: boolean): number {
  const lockedBack = ammo === 0 || (reloadEmpty && reload > 0 && reload < 0.84);
  const release = reloadEmpty && reload > 0.8 ? 1 - smoothstepRange(reload, 0.806, 0.84) : 1;
  return 0.048 * smoothstepRange(shotAge, 0, 0.022) * (lockedBack ? release : 1 - smoothstepRange(shotAge, 0.031, 0.072));
}

/** Sets position and YXZ rotation of an object in one call. */
export function setPositionAndYxzRotation(
  object: Object3D,
  x: number,
  y: number,
  z: number,
  pitch: number = 0,
  yaw: number = 0,
  roll: number = 0,
): void {
  object.position.set(x, y, z);
  object.rotation.set(pitch, yaw, roll, 'YXZ');
}

export const viewmodelScratchA = new Vector3();
export const viewmodelScratchB = new Vector3();
export const defaultViewmodelBodySway = new ViewmodelBodySway();
export const viewmodelScratchEuler = new Euler(0, 0, 0, 'YXZ');

/** Viewmodel camera field of view in degrees; it narrows while aiming. */
export function getViewmodelFieldOfView(state: ViewmodelPoseState): number {
  return 62 - (state.weapon === 'marksman' ? 19 : 7) * (state.ads ?? 0);
}

/**
 * Poses the weapon rig for one frame: hip, aimed, sprinting, lowered and raised stances, plus walk bob,
 * sway, recoil, weapon swap, melee, grenade throw and reload motion.
 */
export function poseWeaponViewmodel(
  rig: Object3D,
  state: ViewmodelPoseState,
  isShotgun: boolean,
  close: number = state.close ?? 0,
  bodySway: any = defaultViewmodelBodySway,
): void {
  const time = state.time ?? 0;
  const isMarksman = state.weapon === 'marksman';
  const isSmg = state.weapon === 'smg';
  const aim = Math.max(state.ads ?? 0, state.sight ?? 0);
  const aimBlend = lerpScalarWeaponViewmodel(smoothstepRange(aim), smoothstepRange(aim, 0, 0.87), 0.86);
  const hipBlend = 1 - aimBlend;
  const motion = state.motion ?? 1;
  const swap = state.swap ?? 0;
  const shotAge = state.shotAge ?? 99;
  const pumpTravel = isShotgun ? getShotgunPumpTravel(shotAge) / 0.092 : 0;
  const recoil = (state.recoil ?? 0) * (1 - (state.crouch ?? 0) * 0.11);
  const shotSettle = isShotgun
    ? gaussianPulse(shotAge, 0.146, 0.069)
    : isMarksman
      ? gaussianPulse(shotAge, 0.112, 0.055)
      : isSmg
        ? 0.61 * gaussianPulse(shotAge, 0.058, 0.028)
        : gaussianPulse(shotAge, 0.078, 0.041);
  const weaponWeight = isMarksman ? 1.18 : isShotgun ? 1.11 : isSmg ? 0.74 : 1;
  const melee = state.melee ?? 0;
  const reload = state.reload ?? 0;
  const meleeWindup = easeWindow(melee, 0, 0.18, 0.18, 0.4);
  const meleeStrike = easeWindow(melee, 0.19, 0.416, 0.421, 0.92);
  const meleeRebound = easeWindow(melee, 0.408, 0.473, 0.496, 0.69);
  const throwPose = easeWindow(state.throw ?? 0, 0, 0.245, 0.561, 1);
  const brace = clampUnitWeaponViewmodel(state.brace ?? 0);
  const closeBlend = clampUnitWeaponViewmodel(close) * hipBlend;
  const raise = Math.max((state.raise ?? 0) * hipBlend, closeBlend);
  const carry = state.carry ?? state.sprint ?? 0;
  const leanForward = state.leanForward ?? carry;
  const sprintAmount = Math.min(lerpScalarWeaponViewmodel(carry, Math.min(carry, leanForward), 0.15), 1 - 0.94 * aim);
  const sprintThreshold = 0.24 + 0.08 * hipBlend * (1 - smoothstepRange(leanForward, 0.54, 0.79));
  const sprintRamp = sprintAmount > sprintThreshold ? clampUnitWeaponViewmodel(1 - Math.log(sprintAmount) / Math.log(sprintThreshold)) : 0;
  const leanAhead = smoothstepRange(leanForward - carry, 0, 0.18) * (1 - brace);
  const leanAheadHip = leanAhead * (1 - smoothstepRange(aim, 0, 0.12));
  const sprintPose = smoothstepUnitWeaponViewmodel(
    sprintRamp + (0.18 + (isMarksman ? 0.076 : 0.209) * leanAheadHip) * (sprintRamp - smoothstepUnitWeaponViewmodel(sprintRamp)),
  );
  const shellCycle = isShotgun ? getShellReloadCycle(state) : 0;
  const reloadPose = isShotgun
    ? smoothstepRange(state.reloadAge ?? 0, 0, 0.251) *
      (state.reloadLast ? 1 - smoothstepRange(shellCycle, 0.799, 1 + (state.reloadTail ?? 0) / 0.58) : 1)
    : easeWindow(reload, 0, 0.209, state.reloadEmpty ? 0.86 : 0.791, 1);
  const busy = Math.max(
    reloadPose,
    smoothstepRange(state.recover ?? 0, isShotgun ? 0.105 : 0, 0.65),
    throwPose,
    smoothstepRange(swap, 0, 0.8),
    easeWindow(melee, 0, 0.18, 0.56, 0.95),
  );
  const lowered = (1 - smoothstepRange(state.raise ?? 0, 0, 0.72) * (1 - brace)) * (1 - busy) * (1 - sprintPose);
  const readyBlend = Math.max(smoothstepRange(raise) * (1 - lowered), busy);
  const sightHeight = isShotgun ? 0.047 : isMarksman ? 0.075 : isSmg ? 0.061 : 0.069;
  const restX = (isShotgun ? 0.094 : isMarksman ? 0.086 : isSmg ? 0.095 : 0.092) - 0.018 * brace;
  const restY = (isShotgun ? -0.143 : isMarksman ? -0.151 : isSmg ? -0.142 : -0.147) + 0.017 * brace;
  const restZ = (isShotgun ? -0.317 : isMarksman ? -0.327 : isSmg ? -0.306 : -0.315) + 0.006 * brace;
  const leanPose =
    motion *
    leanAhead *
    smoothstepRange(leanForward, 0.065, 0.804) *
    (1 - sprintPose) *
    (1 - busy) *
    (1 - smoothstepRange(raise)) *
    smoothstepRange(1 - carry, 0.38, 0.725) *
    (1 - smoothstepRange(aim, 0, 0.68));
  let posX = hipBlend * lerpScalarWeaponViewmodel(restX, isShotgun ? 0.112 : isMarksman ? 0.129 : isSmg ? 0.111 : 0.117, readyBlend);
  let posY = lerpScalarWeaponViewmodel(
    lerpScalarWeaponViewmodel(restY, isShotgun ? -0.136 : isMarksman ? -0.166 : isSmg ? -0.128 : -0.144, readyBlend),
    -sightHeight,
    aimBlend,
  );
  let posZ = lerpScalarWeaponViewmodel(
    lerpScalarWeaponViewmodel(restZ, isShotgun ? -0.316 : isMarksman ? -0.335 : isSmg ? -0.289 : -0.303, readyBlend),
    isShotgun ? -0.221 : isMarksman ? -0.194 : isSmg ? -0.163 : -0.194,
    aimBlend,
  );
  const leanWeight = isMarksman ? 0.7 : isSmg ? 0.54 : 1;
  posX -= (0.028 + 0.022 * smoothstepRange(carry, 0.23, 0.49)) * leanPose;
  posY -= (0.017 - 0.009 * leanWeight) * weaponWeight * leanPose;
  posZ += (isMarksman ? 0.014 : 0.014 - 0.012 * leanWeight) * leanPose;
  const convergeDistance = 20 / 3 + posZ;
  const convergePitch = Math.atan2(-posY - sightHeight * aimBlend, Math.hypot(posX, convergeDistance));
  let pitch = lerpScalarWeaponViewmodel(convergePitch, hipBlend * (isShotgun ? 0.077 : isMarksman ? 0.098 : isSmg ? 0.087 : 0.082), readyBlend);
  let yaw = lerpScalarWeaponViewmodel(
    Math.atan2(posX, convergeDistance),
    hipBlend * (isShotgun ? 0.153 : isMarksman ? 0.167 : isSmg ? 0.18 : 0.17),
    readyBlend,
  );
  let roll = hipBlend * lerpScalarWeaponViewmodel(0.036 - 0.025 * brace, isShotgun ? 0.069 : isMarksman ? 0.081 : isSmg ? 0.115 : 0.097, readyBlend);
  const pivotZ = isShotgun ? 0.276 : isMarksman ? 0.285 : isSmg ? 0.215 : 0.26;
  viewmodelScratchA.set(0, -0.021, pivotZ).applyEuler(viewmodelScratchEuler.set(pitch, yaw, roll));
  posX = lerpScalarWeaponViewmodel(posX + viewmodelScratchA.x, isShotgun ? 0.209 : isMarksman ? 0.202 : isSmg ? 0.191 : 0.211, sprintPose);
  posY = lerpScalarWeaponViewmodel(posY + viewmodelScratchA.y, isShotgun ? -0.037 : isMarksman ? -0.057 : isSmg ? -0.052 : -0.049, sprintPose);
  posZ = lerpScalarWeaponViewmodel(posZ + viewmodelScratchA.z, isShotgun ? -0.119 : isMarksman || isSmg ? -0.132 : -0.139, sprintPose);
  yaw = lerpScalarWeaponViewmodel(yaw, isShotgun ? 0.695 : isMarksman ? 0.671 : isSmg ? 0.702 : 0.727, sprintPose);
  pitch = lerpScalarWeaponViewmodel(pitch, isShotgun ? -0.368 : isMarksman ? -0.426 : isSmg ? -0.35 : -0.375, sprintPose);
  roll = lerpScalarWeaponViewmodel(roll, isShotgun ? -0.17 : isMarksman ? -0.206 : isSmg ? -0.138 : -0.143, sprintPose);
  const sprintTransit = sprintPose * (1 - sprintPose) * 4 * hipBlend;
  const sprintExit = motion * smoothstepRange(carry - leanForward, 0, 0.4) * (1 - sprintPose) * hipBlend * (1 - brace);
  const aimWhileLeaning = leanAhead * smoothstepRange(1 - carry, 0.211, 0.71) * (1 - smoothstepRange(aim, 0.091, 0.683));
  const aimTransit = aim * (0.5 + 2 * aim + 1.81 * aimWhileLeaning) * hipBlend * lerpScalarWeaponViewmodel(sprintPose, leanForward, 0.67);
  const transitShiftX = (isMarksman ? 0.116 : 0.066) * aimTransit + 0.008 * sprintExit;
  const transitShiftY = (isMarksman ? 0.101 : 0.059) * aimTransit - 0.011 * weaponWeight * sprintExit;
  posX += 0.012 * sprintTransit - transitShiftX;
  posY += transitShiftY - 0.014 * weaponWeight * sprintTransit;
  posZ += 0.019 * sprintTransit + 0.009 * sprintExit;
  yaw -= 0.043 * weaponWeight * sprintTransit + transitShiftX / convergeDistance;
  pitch -= transitShiftY / convergeDistance;
  roll += 0.054 * sprintTransit - 0.032 * sprintExit - (isMarksman ? 0.118 : 0.14) * leanPose;
  const stride = clampUnitWeaponViewmodel(state.stride ?? 0);
  const strideArc = state.gaitY == null ? 4 * stride * (1 - stride) : 0;
  const gaitX = state.gaitX ?? 0;
  const gaitY = state.gaitY ?? -0.004 * strideArc;
  const accelZ = state.accelZ ?? 0;
  const accelX = state.accelX ?? 0;
  const strafe = state.strafe ?? 0;
  const jump = smoothstepRange(state.jump ?? 0);
  const jumpRise = jump * smoothstepRange(state.vy ?? 0, 0, 3.95);
  const descent = clampUnitWeaponViewmodel(state.descent ?? 0) * (1 - brace) * (1 - busy);
  const landing = state.landing ?? 0;
  const landingDip = landing * (0.5 + 0.5 * landing);
  const breath = state.breath ?? 0;
  const hipMotion = motion * hipBlend * (1 - 0.59 * brace);
  const swayX = lerpScalarWeaponViewmodel(state.swayX ?? 0, state.inertiaX ?? state.swayX ?? 0, 0.14);
  const swayY = lerpScalarWeaponViewmodel(state.swayY ?? 0, state.inertiaY ?? state.swayY ?? 0, 0.16);
  const bobX = hipMotion * ((0.39 + 0.42 * sprintPose) * gaitX - 0.0011 * swayX - 0.004 * strafe - 0.004 * accelX);
  const bobY =
    hipMotion *
    ((0.41 + 0.34 * sprintPose) * gaitY -
      0.001 * swayY +
      0.53 * breath -
      0.012 * landingDip -
      0.006 * jump -
      0.019 * jumpRise +
      0.0048 * descent);
  posX += bobX;
  posY += bobY;
  posZ +=
    hipMotion *
    (0.009 * jump +
      0.006 * landingDip +
      0.004 * jumpRise +
      0.0036 * descent +
      0.004 * (state.crouch ?? 0) +
      0.009 * accelZ -
      0.37 * gaitY +
      0.005 * strideArc);
  bodySway.update(state).carry(state, raise);
  const swayScale = motion * bodySway.free * weaponWeight * (1 - 0.18 * brace);
  yaw += (swayScale * 0.0021 * swayX) / Math.hypot(1, swayX / 5);
  pitch -= (swayScale * 0.002 * swayY) / Math.hypot(1, swayY / 5);
  yaw += bobX / convergeDistance + hipMotion * (0.003 * strafe + 0.002 * accelX - 0.95 * sprintPose * gaitX);
  const verticalTilt = (0.42 + 0.58 * sprintPose) * (1 - 0.66 * brace);
  pitch +=
    -bobY / convergeDistance +
    hipMotion *
      (verticalTilt * (-0.03 * landingDip + 0.01 * jump - 0.036 * jumpRise + 0.005 * descent) -
        0.003 * accelZ +
        0.82 * sprintPose * gaitY);
  roll +=
    hipMotion *
    (0.005 * swayX +
      0.027 * strafe +
      0.015 * accelX -
      0.024 * landingDip -
      0.012 * jump +
      0.016 * jumpRise -
      0.005 * descent +
      0.9 * breath -
      (0.95 + 0.65 * sprintPose) * gaitX);
  roll += 0.024 * mathSinWeaponViewmodel(aimBlend * MATH_PI) - bodySway.viewRoll * bodySway.free;
  viewmodelScratchB.set(0, -0.021, pivotZ).applyEuler(viewmodelScratchEuler.set(pitch, yaw, roll));
  viewmodelScratchA.set(posX, posY, posZ);
  bodySway.clavicle(viewmodelScratchA, 1);
  posX = viewmodelScratchA.x - viewmodelScratchB.x;
  posY = viewmodelScratchA.y - viewmodelScratchB.y;
  posZ = viewmodelScratchA.z - viewmodelScratchB.z;
  const aimedMotion = motion * smoothstepRange(aim, 0.92, 1) * (1 - busy);
  const aimedCant = aimedMotion * (1.09 * gaitX - 0.42 * breath);
  roll += aimedCant;
  posX += sightHeight * mathSinWeaponViewmodel(aimedCant);
  posY += sightHeight * (1 - mathCosWeaponViewmodel(aimedCant));
  posZ += aimedMotion * (0.25 * gaitY + 0.33 * breath);
  const recoilSide = state.recoilSide ?? mathSinWeaponViewmodel((time - shotAge) * 229.97 + 0.39);
  const recoilPush = recoil * (0.83 + 0.58 * (1 - mathExpWeaponViewmodel(-shotAge * 173)));
  const recoilClimb = recoil * (0.56 + 1.19 * (1 - mathExpWeaponViewmodel(-shotAge * (isShotgun ? 86 : 151))));
  const pumpBackPulse = isShotgun ? gaussianPulse(shotAge, 0.316, 0.033) : 0;
  const actionPulse = isShotgun
    ? gaussianPulse(shotAge, 0.586, 0.038)
    : isMarksman
      ? 1.38 * gaussianPulse(shotAge, 0.099, 0.014)
      : isSmg
        ? 0.68 * gaussianPulse(shotAge, 0.044, 0.008)
        : gaussianPulse(shotAge, 0.064, 0.013);
  const actionKick = isShotgun ? actionPulse : 0.43 * actionPulse;
  posZ +=
    (isShotgun ? 0.054 : 0.025) * recoilPush * (1 - 0.36 * aimBlend) -
    shotSettle * 0.0048 -
    0.0041 * actionKick +
    0.009 * pumpTravel +
    0.0038 * pumpBackPulse;
  posY +=
    (isShotgun ? 0.019 : 0.0081) * recoilClimb * (1 - 0.74 * aimBlend) - shotSettle * 0.002 - pumpTravel * 0.007 * hipBlend;
  pitch += (isShotgun ? 0.141 : 0.046) * recoilClimb * (1 - 0.7 * aimBlend) - shotSettle * (isShotgun ? 0.032 : 0.011);
  pitch += 0.011 * actionKick - 0.009 * pumpBackPulse - 0.028 * pumpTravel;
  yaw += recoilSide * (isShotgun ? 0.024 : 0.011) * recoilClimb * (1 - 0.54 * aimBlend);
  roll +=
    (isShotgun ? -0.076 : -0.036) * recoilPush * (1 + recoilSide * 0.37) -
    0.072 * pumpTravel +
    0.012 * actionKick -
    0.014 * pumpBackPulse;
  const swapDrop = swap * (0.34 + 0.66 * swap);
  yaw += 0.287 * swap;
  pitch -= (isShotgun ? 0.553 : isMarksman ? 0.652 : isSmg ? 0.406 : 0.475) * swapDrop;
  roll -= 0.455 * swap;
  posX += 0.046 * swapDrop;
  posY -= 0.133 * swapDrop + (isMarksman ? 0.034 : isShotgun || isSmg ? 0 : 0.012) * smoothstepRange(swap, 0.74, 1);
  posZ += 0.018 * swap;
  posX += 0.061 * meleeWindup - 0.129 * meleeStrike + 0.015 * meleeRebound;
  posY += 0.022 * meleeWindup + 0.094 * meleeStrike - 0.024 * meleeRebound;
  posZ += 0.053 * meleeWindup - 0.215 * meleeStrike + 0.031 * meleeRebound;
  pitch += 0.16 * meleeWindup - 0.049 * meleeStrike - 0.087 * meleeRebound;
  yaw += 0.093 * meleeWindup - 0.037 * meleeStrike + 0.053 * meleeRebound;
  roll += 0.47 * meleeWindup - 0.73 * meleeStrike + 0.14 * meleeRebound;
  posX += 0.061 * throwPose;
  posY -= 0.061 * throwPose;
  pitch -= 0.222 * throwPose;
  roll -= 0.309 * throwPose;
  yaw += 0.048 * throwPose;
  if (isShotgun) {
    const shellSeat = (gaussianPulse(shellCycle, 0.74, 0.052) - 0.46 * gaussianPulse(shellCycle, 0.815, 0.064)) * reloadPose;
    posX -= 0.037 * reloadPose;
    posY += 0.082 * reloadPose + 0.0046 * shellSeat;
    posZ -= 0.046 * reloadPose + 0.006 * shellSeat;
    pitch += 0.117 * reloadPose - 0.019 * shellSeat;
    yaw += 0.307 * reloadPose;
    roll -= 0.694 * reloadPose - 0.027 * shellSeat;
  } else {
    const magSeat = gaussianPulse(reload, 0.687, 0.027) - 0.38 * gaussianPulse(reload, 0.731, 0.035);
    const magPull = gaussianPulse(reload, 0.279, 0.082);
    const boltRelease = state.reloadEmpty ? gaussianPulse(reload, 0.814, 0.023) : 0;
    const magSwapSag = easeWindow(reload, 0.197, 0.438, 0.505, 0.661) * weaponWeight;
    posX -= 0.046 * reloadPose - 0.006 * magSeat - 0.009 * boltRelease;
    posY += 0.091 * reloadPose - 0.009 * magPull + 0.006 * magSeat - 0.006 * magSwapSag;
    posZ -= 0.052 * reloadPose - 0.008 * magPull + 0.003 * magSeat;
    pitch +=
      (isMarksman ? 0.104 : isSmg ? 0.135 : 0.121) * reloadPose - 0.032 * magPull + 0.031 * magSeat - 0.038 * magSwapSag;
    yaw +=
      (isMarksman ? 0.222 : isSmg ? 0.284 : 0.259) * reloadPose - 0.037 * magPull + 0.027 * magSeat - 0.022 * boltRelease;
    roll -=
      (isMarksman ? 0.524 : isSmg ? 0.625 : 0.563) * reloadPose +
      0.064 * magPull -
      0.045 * magSeat -
      0.053 * boltRelease -
      0.037 * magSwapSag;
  }
  const throwClearance = 1 - 0.94 * easeWindow(state.throw ?? 0, 0.049, 0.364, 0.721, 0.998);
  const raisedPose = raise * (1 - 0.96 * reloadPose) * (1 - sprintPose) * (1 - swap) * throwClearance;
  const retention =
    closeBlend *
    (1 - swap) *
    (1 - 0.9 * reloadPose) *
    throwClearance *
    (1 - 0.85 * meleeStrike) *
    (1 - 0.64 * sprintPose);
  const notLowered = 1 - lowered;
  posX += (0.011 * raisedPose - 0.017 * retention) * notLowered;
  posY += (-0.023 * raisedPose + 0.016 * retention) * notLowered;
  posZ += (0.034 * raisedPose + 0.051 * retention) * notLowered;
  pitch += (-0.199 * raisedPose + 0.037 * retention) * notLowered;
  yaw += (0.481 * raisedPose + (isShotgun || isMarksman ? 0.419 : 0.364) * retention) * notLowered;
  roll += (0.081 * raisedPose - 0.132 * retention) * notLowered;
  const loweredRaise = lowered * raisedPose;
  posX += 0.035 * loweredRaise;
  posY -= 0.152 * loweredRaise;
  posZ += 0.203 * loweredRaise;
  yaw += (isMarksman ? 0.121 : isShotgun ? 0.133 : isSmg ? 0.174 : 0.153) * loweredRaise;
  pitch += (isMarksman ? 0.314 : isShotgun ? 0.321 : isSmg ? 0.408 : 0.375) * loweredRaise;
  roll += 0.233 * loweredRaise;
  rig.userData.loading = Math.max(reloadPose, 0.92 * (raisedPose + swap));
  rig.userData.retention = retention;
  setPositionAndYxzRotation(rig, posX, posY, posZ, pitch, yaw, roll);
}

/** Poses a rifle magazine along its drop-and-reinsert path for a reload progress value. */
export function poseRifleMagazine(magazine: Object3D, reload: number): void {
  const drop = easeWindow(reload, 0.204, 0.35, 0.535, 0.69);
  const away = easeWindow(reload, 0.279, 0.412, 0.448, 0.602);
  const tilt = easeWindow(reload, 0.286, 0.405, 0.46, 0.644);
  const seatBump = gaussianPulse(reload, 0.691, 0.017);
  const exchange = easeWindow(reload, 0.438, 0.514, 0.522, 0.596);
  setPositionAndYxzRotation(
    magazine,
    0.102 * away - 0.033 * tilt - 0.021 * exchange,
    -0.105 * drop - 0.221 * away + 0.002 * seatBump,
    0.01 * drop + 0.136 * away - 0.013 * exchange,
    -0.221 * tilt - 0.294 * away - 0.067 * exchange,
    0.094 * tilt - 0.131 * exchange,
    0.087 * tilt - 0.281 * away + 0.081 * exchange,
  );
}

export const supportHandTargetScratch = new Vector3();
export const supportHandRestScratch = new Vector3();
export const supportHandRotationScratch = new Quaternion();
export const gripRotationScratch = new Quaternion();
export const SUPPORT_HAND_REST_ROTATION = new Quaternion();
export const shellPouchPositionScratch = new Vector3();
export const weaponInverseRotationScratch = new Quaternion();
export const MAGAZINE_DROP_RELOAD_PROGRESS = 0.292;

/**
 * Tracks, per weapon, whether its empty magazine has been dropped during an empty reload. The returned
 * function hides the fitted magazine while it is out and reports whether the weapon has no magazine fitted.
 */
export function createDroppedMagazineTracker(
  fittedMagazine: Object3D,
  droppedMagazine: Object3D,
): (state: ViewmodelPoseState, skip?: boolean) => boolean {
  poseRifleMagazine(droppedMagazine, MAGAZINE_DROP_RELOAD_PROGRESS);
  droppedMagazine.userData.serial = 0;
  const droppedWeapons = new Set<string>();
  const interruptedWeapons = new Set<string>();
  let lastTime = 0;
  return (state: ViewmodelPoseState, skip?: boolean) => {
    const time = state.time ?? 0;
    if (time < lastTime) {
      droppedWeapons.clear();
      interruptedWeapons.clear();
      droppedMagazine.userData.serial = 0;
    }
    lastTime = time;
    if (skip) return false;
    const reload = state.reload ?? 0;
    const weapon = state.weapon ?? 'carbine';
    if ((state.ammo as number) > 0 || (state.ammo == null && !state.reloadEmpty)) droppedWeapons.delete(weapon);
    if (!reload) {
      if (droppedWeapons.has(weapon)) interruptedWeapons.add(weapon);
      else interruptedWeapons.delete(weapon);
    }
    if (!droppedWeapons.has(weapon) && state.reloadEmpty && reload >= MAGAZINE_DROP_RELOAD_PROGRESS && reload < 0.69) {
      droppedWeapons.add(weapon);
      droppedMagazine.userData.serial++;
      droppedMagazine.userData.weapon = weapon;
    }
    fittedMagazine.visible = !droppedWeapons.has(weapon) || reload >= 0.43;
    return interruptedWeapons.has(weapon) && droppedWeapons.has(weapon) && reload < 0.43;
  };
}

/** Animates the rifle's moving parts and the support hand's magazine change. */
export function animateRifleReloadParts(rig: any, state: ViewmodelPoseState, magazineMissing: boolean): void {
  const { support, rMag, rBolt, rTrigger, rCharge } = rig;
  const reload = state.reload ?? 0;
  const shotAge = state.shotAge ?? 99;
  const reloadEmpty = state.reloadEmpty ?? false;
  const isMarksman = state.weapon === 'marksman';
  const isSmg = state.weapon === 'smg';
  const cycleAge = shotAge * (isMarksman ? 0.68 : isSmg ? 1.52 : 1);
  rBolt.position.z = getRifleBoltTravel(cycleAge, state.ammo, reload, reloadEmpty) * (isMarksman ? 1.3 : isSmg ? 0.78 : 1);
  rTrigger.position.z = 0.0045 * (1 - smoothstepRange(cycleAge, 0.043, 0.15));
  rCharge.position.z = 0.0016 * (state.recoil ?? 0);
  poseRifleMagazine(rMag, magazineMissing && reload > 0 ? 0.43 : reload);
  setPositionAndYxzRotation(support, 0, 0, isMarksman ? -0.269 : isSmg ? -0.211 : -0.253);
  if (reload <= 0) return;
  const reachIn = smoothstepRange(reload, 0.028, 0.182);
  const reachOut = reloadEmpty ? smoothstepRange(reload, 0.856, 0.996) : smoothstepRange(reload, 0.722, 0.957);
  const grasp = reachIn * (1 - reachOut);
  const travelArc = mathSinWeaponViewmodel(MATH_PI * reachIn) + mathSinWeaponViewmodel(MATH_PI * reachOut);
  const magSwapOpen = reloadEmpty ? easeWindow(reload, 0.276, 0.327, 0.396, 0.466) : easeWindow(reload, 0.365, 0.414, 0.43, 0.474);
  const chargePull = reloadEmpty ? easeWindow(reload, 0.722, 0.807, 0.843, 0.947) : 0;
  const spread = Math.max(easeWindow(reload, 0.025, 0.088, 0.131, 0.198), magSwapOpen, smoothstepRange(reload, 0.697, 0.765));
  const opposition = Math.max(
    easeWindow(reload, 0.027, 0.093, 0.149, 0.196),
    magSwapOpen,
    smoothstepRange(reload, 0.713, 0.794) * (1 - chargePull),
  );
  support.userData.grasp = grasp;
  support.userData.spread = spread;
  support.userData.opposition = opposition - 0.117 * chargePull;
  supportHandRestScratch.copy(HAND_PALM_ANCHOR).add(support.position);
  supportHandTargetScratch.copy(MAGAZINE_GRIP_POSE.position).applyQuaternion(rMag.quaternion).add(rMag.position);
  supportHandTargetScratch.x -= (isMarksman || isSmg ? 0.02184 : 0.021) * chargePull;
  if (reloadEmpty) supportHandTargetScratch.x -= 0.0028 * easeWindow(reload, 0.722, 0.747, 0.759, 0.791);
  supportHandTargetScratch.y += 0.082 * chargePull;
  supportHandTargetScratch.z -= 0.007 * chargePull;
  supportHandTargetScratch.lerp(supportHandRestScratch, 1 - grasp);
  supportHandTargetScratch.x -= 0.061 * travelArc;
  supportHandTargetScratch.y -= 0.05 * travelArc;
  gripRotationScratch.multiplyQuaternions(rMag.quaternion, MAGAZINE_GRIP_POSE.rotation);
  supportHandRotationScratch.copy(SUPPORT_HAND_REST_ROTATION).slerp(gripRotationScratch, grasp);
  placeHandAtPalm(support, supportHandTargetScratch, supportHandRotationScratch);
}

/** Animates the shotgun's moving parts and the hand that feeds shells during a reload. */
export function animateShotgunReloadParts(rig: any, state: ViewmodelPoseState, weaponRoot: Object3D): void {
  const { support, loader, sPump, sBolt, sShell, sGate, sTrigger } = rig;
  const shellCycle = getShellReloadCycle(state);
  const shotAge = state.shotAge ?? 99;
  const pumpTravel = getShotgunPumpTravel(shotAge);
  sPump.position.z = pumpTravel;
  sBolt.position.z = pumpTravel * 0.87;
  sTrigger.position.z = 0.0048 * (1 - smoothstepRange(shotAge, 0.064, 0.192));
  sGate.rotation.x = 0.426 * easeWindow(shellCycle, 0.427, 0.635, 0.779, 0.894);
  const gateCos = mathCosWeaponViewmodel(sGate.rotation.x);
  const gateSin = mathSinWeaponViewmodel(sGate.rotation.x);
  sGate.position.y = -0.04083 * (1 - gateCos) - 0.04421 * gateSin;
  sGate.position.z = -0.04421 * (1 - gateCos) + 0.04083 * gateSin;
  setPositionAndYxzRotation(support, 0, -0.031, -0.289 + pumpTravel);
  sShell.visible = false;
  sShell.userData.loose = false;
  const reloadAge = state.reloadAge ?? 0;
  if (!reloadAge) return;
  const isFirstShell = (state.reloadLead ?? 0) > 0 || reloadAge < 0.58;
  const isLastShell = state.reloadLast ?? false;
  const cycleEnd = 1 + (state.reloadTail ?? 0) / 0.58;
  const handReturn = isLastShell ? smoothstepRange(shellCycle, 0.786, cycleEnd) : 0;
  const handArrive = isFirstShell ? smoothstepRange(reloadAge, 0.013, 0.202) : 1;
  const grasp = handArrive * (1 - handReturn);
  const shellApproach = smoothstepRange(shellCycle, 0.113, 0.532);
  const shellAlign = smoothstepRange(shellCycle, 0.477, 0.631);
  const shellPush = smoothstepRange(shellCycle, 0.611, 0.754);
  const fetchNext = isLastShell ? 0 : smoothstepRange(shellCycle, 0.766, 0.998);
  const atPort = shellApproach * (1 - fetchNext);
  const releaseSpread = 0.82 * easeWindow(shellCycle, 0.53, 0.632, 0.794, 0.994);
  const spread = Math.max(releaseSpread, isFirstShell ? 1 - handArrive : 0, handReturn * 0.89);
  support.userData.grasp = grasp;
  support.userData.spread = spread;
  support.userData.opposition = isFirstShell ? 1 - handArrive : 0;
  weaponInverseRotationScratch.copy(weaponRoot.quaternion).invert();
  shellPouchPositionScratch.set(-0.164, -0.397, -0.245).sub(weaponRoot.position).applyQuaternion(weaponInverseRotationScratch);
  const shellPitch = (0.113 + 0.177 * shellAlign) * (1 - shellPush);
  setPositionAndYxzRotation(
    sShell,
    -0.007 * (1 - shellAlign),
    -0.086 + 0.0463 * shellAlign + 0.0087 * shellPush + 0.0026 * mathSinWeaponViewmodel(MATH_PI * shellPush),
    -0.079 - 0.011 * shellAlign - 0.057 * shellPush,
    shellPitch,
    0.063 * (1 - shellAlign),
  );
  supportHandTargetScratch.copy(SHELL_GRIP_POSE.position).applyQuaternion(sShell.quaternion).add(sShell.position);
  supportHandTargetScratch.lerp(shellPouchPositionScratch, 1 - atPort);
  supportHandTargetScratch.x -= 0.042 * mathSinWeaponViewmodel(MATH_PI * atPort);
  supportHandTargetScratch.y -= 0.018 * mathSinWeaponViewmodel(MATH_PI * atPort);
  gripRotationScratch.multiplyQuaternions(sShell.quaternion, SHELL_GRIP_POSE.rotation);
  supportHandRotationScratch.copy(SUPPORT_HAND_REST_ROTATION).slerp(gripRotationScratch, grasp);
  sShell.visible = shellCycle > 0.135 && shellCycle < 0.768;
  sShell.userData.loose = sShell.visible && shellCycle < 0.74;
  sShell.position.copy(SHELL_GRIP_POSE.position).applyQuaternion(sShell.quaternion).negate().add(supportHandTargetScratch);
  const shellSeat = smoothstepRange(shellCycle, 0.72, 0.765);
  sShell.position.z -= 0.015 * shellSeat;
  supportHandRestScratch.copy(HAND_PALM_ANCHOR).add(support.position);
  supportHandTargetScratch.lerp(supportHandRestScratch, 1 - grasp);
  const travelArc = mathSinWeaponViewmodel(MATH_PI * handArrive) + mathSinWeaponViewmodel(MATH_PI * handReturn);
  supportHandTargetScratch.y -= 0.022 * easeWindow(shellCycle, 0.754, 0.833, 0.862, 0.956);
  supportHandTargetScratch.x -= 0.052 * travelArc;
  supportHandTargetScratch.y -= 0.057 * travelArc;
  placeHandAtPalm(support, supportHandTargetScratch, supportHandRotationScratch);
  loader.visible = grasp > 0.5;
  loader.position.copy(support.position);
  loader.quaternion.copy(support.quaternion);
  support.visible = !loader.visible;
}
