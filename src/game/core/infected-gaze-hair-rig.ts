import { Bone, Euler, Quaternion, Vector3 } from 'three';
import type { BufferGeometry, Object3D } from 'three';
import { EnemyFibreStripBuilder, addEnemyTornClothStrips, enemyFibreMeshCache, growEnemyHairAndBeardStrands } from './enemy-fibre-strip-builder';
import { ENEMY_JOINT_REST_POSITIONS, SKELETON_JOINT_NAMES } from './skeleton-rest-train-wake-kick';

/** One spring-driven hair bone: a pendulum hanging from `bone` whose free end is `tip`. */
interface HairStrandSegment {
  bone: Bone;
  bind: Vector3;
  sign: number;
  length: number;
  stiffness: number;
  drag: number;
  tip: Vector3;
  velocity: Vector3;
  previous: Vector3;
}

/** Returns the cached loose-fibre geometry (hair strands or frayed cloth) of one body variant, building it on first use. */
export function getLooseFibreGeometry(type: string, variantIndex: number, sourceGeometry: BufferGeometry, isHair: boolean): any {
  if (!enemyFibreMeshCache.has(sourceGeometry)) {
    const builder = new EnemyFibreStripBuilder(type, variantIndex, sourceGeometry);
    if (isHair) {
      growEnemyHairAndBeardStrands(builder);
    } else {
      addEnemyTornClothStrips(builder);
    }
    enemyFibreMeshCache.set(sourceGeometry, builder.finish());
  }
  return enemyFibreMeshCache.get(sourceGeometry);
}

export const eyeCentersByEyeGeometry = new WeakMap<BufferGeometry, Vector3[]>();
export const GAZE_HEAD_BONE_INDEX: number = SKELETON_JOINT_NAMES.indexOf('head');
export const EYELID_HINGE_AXIS = new Vector3(1, 0, 0);
export const gazeTargetScratch = new Vector3();
export const gazeEyeToTargetScratch = new Vector3();
export const gazeQuaternionScratch = new Quaternion();
export const gazeEulerScratch = new Euler();
export const {
  atan2: gazeAtan2,
  sin: gazeSin,
  hypot: gazeHypot,
  max: gazeMax,
  min: gazeMin,
  exp: gazeExp,
  floor: gazeFloor,
} = Math;
/** Clamps `value` to -limit..limit. */
export const clampSymmetricInfectedGaze = (value: number, limit: number): number => gazeMax(-limit, gazeMin(value, limit));
/** Clamped smoothstep over 0..1. */
export const gazeSmoothstep = (value: number): number =>
  value <= 0 ? 0 : value >= 1 ? 1 : value * value * (3 - 2 * value);

/**
 * Weights the skin around each eye to the eyelid bones. For the face mesh (`isEyeMesh` false) it works
 * on copies of the skin attributes; for the eye mesh it only touches the eyelid part of the texture atlas.
 */
export function skinEyelidVertices(
  geometry: BufferGeometry,
  eyeCenters: Vector3[],
  eyeSpans: number[][],
  isEyeMesh: boolean,
): void {
  const { position, uv, skinIndex, skinWeight } = geometry.attributes as any;
  const lidIndex = isEyeMesh ? skinIndex : skinIndex.clone();
  const lidWeight = isEyeMesh ? skinWeight : skinWeight.clone();
  for (let vertex = 0; vertex < position.count; vertex++) {
    if (isEyeMesh && (uv.getX(vertex) < 0.875 || uv.getY(vertex) < 0.75 || uv.getY(vertex) > 0.875)) continue;
    const x = position.getX(vertex);
    const side = x > 0 ? 0 : 1;
    const eyeRadius = (eyeSpans[side][1] - eyeSpans[side][0]) * 0.5;
    if (eyeRadius <= 0) continue;
    const center = eyeCenters[side];
    const across = Math.abs(x - center.x) / eyeRadius;
    const up = (position.getY(vertex) - center.y) / eyeRadius;
    const forward = (position.getZ(vertex) - center.z) / eyeRadius;
    const lidAmount =
      gazeSmoothstep((1.17 - across) / 0.87) * gazeSmoothstep((1.24 - Math.abs(up)) / 0.78) * gazeSmoothstep((forward + 0.18) * 1.6);
    if (lidAmount < 0.002) {
      if (isEyeMesh || skinIndex.getX(vertex) !== GAZE_HEAD_BONE_INDEX || skinWeight.getX(vertex) < 0.996) continue;
      const upperGap = Math.abs(position.getY(vertex) - center.y - 0.023);
      const lowerGap = Math.abs(position.getY(vertex) - center.y + 0.029);
      const acrossFade = gazeSmoothstep((0.032 - Math.abs(Math.abs(x) - Math.abs(center.x))) / 0.021);
      const depthFade = gazeSmoothstep((position.getZ(vertex) - center.z + 0.017) / 0.019);
      const isLower = lowerGap < upperGap;
      const rimAmount =
        acrossFade * depthFade * gazeSmoothstep((0.023 - Math.min(upperGap, lowerGap)) / 0.021) * (isLower ? 0.73 : 0.67);
      if (rimAmount > 0.002) {
        const rimLidBone = SKELETON_JOINT_NAMES.length + 2 + side + (isLower ? 2 : 0);
        lidIndex.setXYZW(vertex, GAZE_HEAD_BONE_INDEX, rimLidBone, 0, 0);
        lidWeight.setXYZW(vertex, 1 - rimAmount, rimAmount, 0, 0);
      }
      continue;
    }
    const lidBone = SKELETON_JOINT_NAMES.length + 2 + side + (up < -0.088 ? 2 : 0);
    lidIndex.setXYZW(vertex, GAZE_HEAD_BONE_INDEX, lidBone, 0, 0);
    lidWeight.setXYZW(vertex, 1 - lidAmount, lidAmount, 0, 0);
  }
  geometry.setAttribute('skinIndex', lidIndex);
  geometry.setAttribute('skinWeight', lidWeight);
}

/** Binds the eyeballs of the eye mesh to the two eye bones, skins the lids, and returns the two eye centres. */
export function bindEyeGeometryToEyeBones(eyeGeometry: BufferGeometry, faceGeometry: BufferGeometry, type: string): Vector3[] {
  const { position, uv, skinIndex } = eyeGeometry.attributes as any;
  const eyeSpans = [
    [Infinity, -Infinity],
    [Infinity, -Infinity],
  ];
  for (let vertex = 0; vertex < position.count; vertex++) {
    if (uv.getX(vertex) < 0.25 || uv.getX(vertex) > 0.875 || uv.getY(vertex) < 0.75 || uv.getY(vertex) > 0.875)
      continue;
    const x = position.getX(vertex);
    const side = x > 0 ? 0 : 1;
    eyeSpans[side][0] = gazeMin(eyeSpans[side][0], x);
    eyeSpans[side][1] = gazeMax(eyeSpans[side][1], x);
    skinIndex.setX(vertex, SKELETON_JOINT_NAMES.length + side);
  }
  const eyeCenters = eyeSpans.map(([minX, maxX], side) => {
    const center = new Vector3().fromArray(ENEMY_JOINT_REST_POSITIONS[type].eye);
    center.x = minX > maxX ? center.x * (side ? -1 : 1) : (minX + maxX) * 0.5;
    return center;
  });
  skinEyelidVertices(faceGeometry, eyeCenters, eyeSpans, false);
  skinEyelidVertices(eyeGeometry, eyeCenters, eyeSpans, true);
  return eyeCenters;
}

/** Eye and eyelid bones of one infected: gaze tracking, saccades, blinks, flinches and the dead stare. */
export class InfectedGazeRig {
  declare bind: Vector3[];
  declare phase: number;
  declare lids: Bone[];
  declare eyes: Bone[];
  declare time: number | undefined;

  constructor(eyeGeometry: BufferGeometry, faceGeometry: BufferGeometry, type: string, seed: number) {
    if (!eyeCentersByEyeGeometry.has(eyeGeometry)) {
      eyeCentersByEyeGeometry.set(eyeGeometry, bindEyeGeometryToEyeBones(eyeGeometry, faceGeometry, type));
    }
    this.bind = eyeCentersByEyeGeometry.get(eyeGeometry) as Vector3[];
    this.phase = (seed % 181) * 0.1561;
    this.lids = ['upperL', 'upperR', 'lowerL', 'lowerR'].map((name, index) => {
      const lid = new Bone();
      lid.name = name;
      lid.position.copy(this.bind[index % 2]);
      return lid;
    });
    this.eyes = this.bind.map((center, index) => {
      const eye = new Bone();
      eye.name = index ? 'eyeR' : 'eyeL';
      eye.position.copy(center);
      return eye;
    });
  }

  update(pose: any, root: Object3D, state: any, lookTarget?: Vector3 | null, deltaTime?: number): void {
    const time = state.time || 0;
    const elapsed = this.time === undefined ? 1 : gazeMin(0.12, gazeMax(0, time - this.time));
    this.time = time;
    const impact = state.lastImpact;
    const impactAge = impact ? time - impact.time : 1;
    const flinch =
      impactAge >= 0 && impactAge < 0.4
        ? gazeSin(impactAge * 43) * gazeExp(-impactAge * 9) * (impact.zone === 'head' ? 1 : 0.47)
        : 0;
    const dead = gazeSmoothstep(((state.death ?? -1) - 0.02) / 0.23);
    const saccadeClock = time * 1.63 + this.phase + 0.21 * gazeSin(time * 3.1 + this.phase);
    const saccadeStep = gazeFloor(saccadeClock);
    const saccadeBlend = gazeSmoothstep((saccadeClock - saccadeStep) * 11);
    const saccadeNoise = (step: number, frequency: number): number => gazeSin(step * frequency + this.phase * 1.7);
    const saccade = (frequency: number): number =>
      saccadeNoise(saccadeStep, frequency) * (1 - saccadeBlend) + saccadeNoise(saccadeStep + 1, frequency) * saccadeBlend;
    const saccadeSize = (state.attack > 0 ? 0.022 : 0.061) * (1 - dead);
    if (lookTarget) {
      gazeTargetScratch.copy(lookTarget).sub(root.position).applyQuaternion(gazeQuaternionScratch.copy(root.quaternion).invert());
    } else {
      gazeTargetScratch.set(0, pose.p.head.y, 3);
    }
    const headRotation = pose.q.head;
    const follow = elapsed === 1 ? 1 : 1 - gazeExp(-gazeMin(elapsed, deltaTime || elapsed) * 39);
    const blinkPeriod = 5.51 + 0.91 * gazeSin(this.phase);
    const blinkTime = (time + this.phase * 0.729) % blinkPeriod;
    const blink = gazeSmoothstep(blinkTime / 0.049) * gazeSmoothstep((0.188 - blinkTime) / 0.125);
    const impactBlink = gazeSmoothstep((impactAge - 0.006) / 0.029) * gazeSmoothstep((0.18 - impactAge) / 0.122);
    const attackSquint = gazeSmoothstep((state.attack || 0) * 4) * gazeSmoothstep((0.53 - (state.attack || 0)) * 6);
    const strain = (state.load || 0) * 0.31 + (state.cling || 0) * 0.19 + (state.drive || 0) * 0.14;
    const lidClose =
      (0.121 * (pose.state.cry || 0) +
        0.09 * (pose.state.hunt || 0) +
        0.38 * blink +
        0.31 * attackSquint +
        strain +
        0.059 * gazeSin(time * 4.6 + this.phase)) *
      (1 - dead);
    const ductSquint = (state.duct || 0) * (1 - dead);
    const focusSide = clampSymmetricInfectedGaze((state.focusYaw || 0) * 2, 1);
    const impactClose = impactBlink * (impact?.zone === 'head' ? 0.92 : 0.54);
    for (let side = 0; side < 2; side++) {
      const eye = this.eyes[side];
      const sign = side ? -1 : 1;
      eye.position.copy(this.bind[side]).sub(pose.bind.head).applyQuaternion(headRotation).add(pose.p.head);
      gazeEyeToTargetScratch.copy(gazeTargetScratch).sub(eye.position).applyQuaternion(gazeQuaternionScratch.copy(headRotation).invert());
      const targetYaw = clampSymmetricInfectedGaze(gazeAtan2(gazeEyeToTargetScratch.x, gazeMax(0.04, gazeEyeToTargetScratch.z)), 0.27);
      const pitch =
        clampSymmetricInfectedGaze(-gazeAtan2(gazeEyeToTargetScratch.y, gazeHypot(gazeEyeToTargetScratch.x, gazeEyeToTargetScratch.z)), 0.24) * (1 - dead) -
        0.38 * dead +
        0.14 * flinch +
        saccadeSize * 0.61 * saccade(5.2);
      const yaw =
        (targetYaw - sign * 0.057) * (1 - dead) + sign * 0.13 * dead + saccadeSize * saccade(7.81) + 0.11 * flinch * sign;
      gazeQuaternionScratch.setFromEuler(gazeEulerScratch.set(pitch, yaw, 0, 'YXZ'));
      const relative: Quaternion = (eye.userData.relative ??= new Quaternion());
      relative.slerp(gazeQuaternionScratch, follow);
      eye.quaternion.copy(headRotation).multiply(relative);
      const ductClose =
        ductSquint * (0.152 + 0.09 * sign * focusSide + 0.078 * gazeSin(time * 7.6 + this.phase + sign));
      const lidAngle = clampSymmetricInfectedGaze(
        (lidClose + impactClose) * (0.94 + 0.11 * sign * gazeSin(this.phase)) + 0.33 * dead + ductClose,
        0.94,
      );
      for (let lower = 0; lower < 2; lower++) {
        const lid = this.lids[side + lower * 2];
        lid.position.copy(eye.position);
        gazeQuaternionScratch.setFromAxisAngle(EYELID_HINGE_AXIS, lidAngle * (lower ? -0.113 : 0.246));
        lid.quaternion.copy(headRotation).multiply(gazeQuaternionScratch);
      }
    }
  }
}

export const hairSkinnedGeometries = new WeakSet<BufferGeometry>();
export const HAIR_HEAD_BONE_INDEX: number = SKELETON_JOINT_NAMES.indexOf('head');
export const HAIR_HANG_AXIS = new Vector3(0, -1, 0);
export const hairLocalTipScratch = new Vector3();
export const hairRestTipScratch = new Vector3();
export const hairSpringScratch = new Vector3();
export const hairRootWorldScratch = new Vector3();
export const hairWorldRotationScratch = new Quaternion();
export const hairWorldRotationInverseScratch = new Quaternion();
export const hairSwingScratch = new Quaternion();
/** Clamped smoothstep over 0..1. */
export const hairSmoothstep = (value: number): number =>
  value <= 0 ? 0 : value >= 1 ? 1 : value * value * (3 - 2 * value);
export const clampHairOffset = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** Re-skins the hanging hair of the head mesh to the hair bones that start at `firstHairBone`. */
export function skinLongHairVertices(geometry: BufferGeometry, type: string, firstHairBone: number): void {
  const { position, uv, skinIndex, skinWeight } = geometry.attributes as any;
  const [, eyeY, eyeZ] = ENEMY_JOINT_REST_POSITIONS[type].eye;
  for (let vertex = 0; vertex < position.count; vertex++) {
    if (uv.getY(vertex) > 0.5 || skinIndex.getX(vertex) !== HAIR_HEAD_BONE_INDEX) continue;
    const x = position.getX(vertex);
    const y = position.getY(vertex);
    const z = position.getZ(vertex);
    const fringeAmount =
      0.32 * hairSmoothstep((uv.getY(vertex) - 0.39) / 0.107) * hairSmoothstep((eyeY + 0.045 - y) / 0.032) * hairSmoothstep((z - eyeZ) / 0.026);
    const hairAmount = Math.max(hairSmoothstep((eyeY + 0.033 - y) / 0.077), fringeAmount);
    if (!hairAmount) continue;
    const sideBone = firstHairBone + (x < 0 ? 1 : 0);
    const backBone = firstHairBone + 2;
    const backAmount = Math.max(
      hairSmoothstep((eyeZ - 0.103 - z) / 0.067) * hairSmoothstep((0.083 - Math.abs(x)) / 0.06),
      hairSmoothstep(1 - Math.abs(x) / 0.048),
    );
    const tipAmount = hairSmoothstep((eyeY - 0.044 - y) / 0.073);
    if (tipAmount === 0) {
      skinIndex.setXYZW(vertex, HAIR_HEAD_BONE_INDEX, sideBone, backBone, 0);
      skinWeight.setXYZW(vertex, 1 - hairAmount, hairAmount * (1 - backAmount), hairAmount * backAmount, 0);
    } else {
      skinIndex.setXYZW(vertex, sideBone, backBone, sideBone + 3, backBone + 3);
      skinWeight.setXYZW(
        vertex,
        (1 - tipAmount) * (1 - backAmount),
        (1 - tipAmount) * backAmount,
        tipAmount * (1 - backAmount),
        tipAmount * backAmount,
      );
    }
  }
  hairSkinnedGeometries.add(geometry);
}

export function createHairStrandSegment(
  name: string,
  bind: Vector3,
  sign: number,
  length: number,
  stiffness: number,
  drag: number,
): HairStrandSegment {
  const bone = new Bone();
  bone.name = name;
  bone.position.copy(bind);
  return {
    bone,
    bind,
    sign,
    length,
    stiffness,
    drag,
    tip: new Vector3(),
    velocity: new Vector3(),
    previous: new Vector3(),
  };
}

/** Advances one hair segment's spring pendulum and aims its bone at the tip, flattening it near the floor. */
export function stepHairStrandSegment(
  segment: HairStrandSegment,
  parentRotation: Quaternion,
  root: Object3D,
  steps: number,
  stepTime: number,
  reset: boolean,
  floorY: number,
  isTip: boolean,
): void {
  const { bone, sign, length, stiffness, drag, tip, velocity, previous } = segment;
  hairWorldRotationScratch.copy(root.quaternion).multiply(parentRotation);
  hairWorldRotationInverseScratch.copy(hairWorldRotationScratch).invert();
  hairRootWorldScratch.copy(bone.position).applyQuaternion(root.quaternion).add(root.position);
  hairRestTipScratch.copy(HAIR_HANG_AXIS).multiplyScalar(length).applyQuaternion(hairWorldRotationScratch).add(hairRootWorldScratch);
  if (reset || hairRestTipScratch.distanceToSquared(previous) > (steps ? 0.36 : 1e-8)) {
    tip.copy(hairRestTipScratch);
    velocity.set(0, 0, 0);
  } else {
    for (let step = 1; step <= steps; step++) {
      hairSpringScratch.lerpVectors(previous, hairRestTipScratch, step / steps).sub(tip);
      velocity.addScaledVector(hairSpringScratch, stepTime * stiffness);
      velocity.y -= stepTime * 9.81;
      velocity.multiplyScalar(1 - drag * stepTime);
      tip.addScaledVector(velocity, stepTime);
      if (tip.y < floorY) {
        tip.y = floorY;
        velocity.y = Math.max(0, velocity.y);
        velocity.x *= 0.75;
        velocity.z *= 0.75;
      }
    }
  }
  previous.copy(hairRestTipScratch);
  hairLocalTipScratch.subVectors(tip, hairRootWorldScratch).applyQuaternion(hairWorldRotationInverseScratch);
  hairLocalTipScratch.y = Math.min(isTip ? -0.051 : -0.074, hairLocalTipScratch.y);
  const spread = isTip ? 0.066 : 0.03;
  hairLocalTipScratch.x = sign
    ? sign * clampHairOffset(sign * hairLocalTipScratch.x, isTip ? -0.018 : -0.009, spread)
    : clampHairOffset(hairLocalTipScratch.x, -spread, spread);
  hairLocalTipScratch.z = clampHairOffset(hairLocalTipScratch.z, -spread, sign ? spread : isTip ? 0.02 : 0.008);
  hairSwingScratch.setFromUnitVectors(HAIR_HANG_AXIS, hairLocalTipScratch.normalize());
  bone.quaternion.copy(parentRotation).multiply(hairSwingScratch);
  const floorGap = hairRootWorldScratch.y - floorY;
  const flattenHeight = sign || isTip ? 0.123 : 0.225;
  bone.matrixAutoUpdate = floorGap >= flattenHeight;
  if (!bone.matrixAutoUpdate) {
    const squash = 0.24 + 0.76 * hairSmoothstep(floorGap / flattenHeight);
    bone.updateMatrix();
    const elements = bone.matrix.elements;
    elements[1] *= squash;
    elements[5] *= squash;
    elements[9] *= squash;
    elements[13] += Math.max(0, 0.01 - floorGap);
  }
}

/** Long-hair rig (left, right and back locks, two segments each) for the body variants that have long hair. */
export function createLongHairRig(geometry: BufferGeometry, type: string, variantIndex: number, firstHairBone: number): any {
  if (!((type === 'shambler' && variantIndex === 1) || (type === 'runner' && variantIndex === 2))) return null;
  if (!hairSkinnedGeometries.has(geometry)) {
    skinLongHairVertices(geometry, type, firstHairBone);
  }
  const [, eyeY, eyeZ] = ENEMY_JOINT_REST_POSITIONS[type].eye;
  const locks = [1, -1, 0].map((sign, index) => {
    const rootBind = new Vector3(sign * 0.079, eyeY + 0.024, eyeZ - (sign ? 0.058 : 0.167));
    const upper = createHairStrandSegment(['hairL', 'hairR', 'hairBack'][index], rootBind, sign, 0.082, [681, 548, 821][index], 21);
    const end = createHairStrandSegment(
      upper.bone.name + 'Tip',
      rootBind.clone().addScaledVector(HAIR_HANG_AXIS, 0.082),
      sign,
      0.071,
      [287, 236, 362][index],
      16,
    );
    return { upper, end };
  });
  let lastTime: any;
  return {
    bones: [...locks.map((lock) => lock.upper.bone), ...locks.map((lock) => lock.end.bone)],
    update(pose: any, root: Object3D, state: any, floorHeight: number): void {
      const time = state.time || 0;
      const elapsed = time - lastTime;
      lastTime = time;
      const reset = !(elapsed >= 0 && elapsed < 0.15);
      const steps = reset ? 0 : Math.ceil(elapsed * 120);
      const stepTime = steps ? elapsed / steps : 0;
      const floorY = Number.isFinite(floorHeight) ? floorHeight + root.position.y + 0.012 : -Infinity;
      for (const { upper, end } of locks) {
        const upperBone = upper.bone;
        upperBone.position.copy(upper.bind).sub(pose.bind.head).applyQuaternion(pose.q.head).add(pose.p.head);
        stepHairStrandSegment(upper, pose.q.head, root, steps, stepTime, reset, floorY, false);
        end.bone.position
          .copy(HAIR_HANG_AXIS)
          .multiplyScalar(upper.length)
          .applyQuaternion(upperBone.quaternion)
          .add(upperBone.position);
        stepHairStrandSegment(end, upperBone.quaternion, root, steps, stepTime, reset, floorY, true);
      }
    },
  };
}
