import { Vector3 } from 'three';
import { localizeEnemyImpact } from './enemy-hit-reaction-gait-clips';

export const { min: impulseMin, sin: impulseSin, cos: impulseCos, exp: impulseExp } = Math;
export const impulseScratchVector = new Vector3();
export const MOTION_TRACKED_JOINTS = [
  'hips',
  'lumbar',
  'chest',
  'neck',
  'head',
  'armL',
  'armR',
  'elbowL',
  'elbowR',
  'wristL',
  'wristR',
  'thighL',
  'thighR',
  'kneeL',
  'kneeR',
  'footL',
  'footR',
];

/** Tracks how fast each joint of a living enemy moves, so that its ragdoll can inherit the motion. */
export class JointMotionTracker {
  declare time: number;
  declare velocity: Record<string, Vector3>;
  declare last: Record<string, Vector3>;
  declare travel: Vector3;
  declare sill: any;

  constructor() {
    this.time = -1;
    this.velocity = {};
    this.last = {};
    for (const joint of MOTION_TRACKED_JOINTS) {
      this.velocity[joint] = new Vector3();
      this.last[joint] = new Vector3();
    }
    this.travel = new Vector3();
  }

  record(rig: any, pose: any): void {
    const time = pose.time || 0;
    const elapsed = time - this.time;
    if (elapsed === 0) return;
    const continuous = this.time >= 0 && elapsed > 0 && elapsed < 0.136;
    const cosYaw = impulseCos(pose.yaw || 0);
    const sinYaw = impulseSin(pose.yaw || 0);
    const worldVx = pose.vx ?? sinYaw * (pose.speed || 0);
    const worldVz = pose.vz ?? cosYaw * (pose.speed || 0);
    this.travel
      .set(cosYaw * worldVx - sinYaw * worldVz, pose.vy || 0, sinYaw * worldVx + cosYaw * worldVz)
      .clampLength(0, pose.airborne ? 8.4 : 5.6);
    for (const joint of MOTION_TRACKED_JOINTS) {
      const position = rig.p[joint];
      const velocity = this.velocity[joint];
      if (continuous) {
        impulseScratchVector.subVectors(position, this.last[joint]).multiplyScalar(1 / elapsed);
        impulseScratchVector.clampLength(0, joint.startsWith('wrist') ? 6.5 : 4.2);
        velocity.lerp(impulseScratchVector, 1 - impulseExp(-42 * elapsed));
      } else {
        velocity.set(0, 0, 0);
      }
      this.last[joint].copy(position);
    }
    if (pose.entry?.kind === 'door') this.sill = pose.entry;
    else if (this.sill && !(pose.recover > 0)) this.sill = null;
    this.time = time;
  }
}

/** Makes up a plausible killing impact for a death that has no recorded one. */
export function synthesizeDeathImpact(rig: any, pose: any) {
  const x = pose.x || 0;
  const y = pose.y || 0;
  const z = pose.z || 0;
  const yaw = pose.yaw || 0;
  const pushX = pose.pushX || 0;
  const pushZ = pose.pushZ || 0;
  const pushLength = Math.hypot(pushX, pushZ);
  const cosYaw = impulseCos(yaw);
  const sinYaw = impulseSin(yaw);
  const zone = pose.hitHead ? 'head' : 'chest';
  const joint = rig.p[zone];
  const localX = joint.x + 0.037 * (pose.hitSide || 1);
  const localZ = joint.z + 0.087 * rig.scale;
  const dir =
    pushLength > 0.001
      ? { x: pushX / pushLength, y: 0, z: pushZ / pushLength }
      : { x: -sinYaw, y: 0, z: -cosYaw };
  const pos = {
    x: x + localX * cosYaw + localZ * sinYaw,
    y: y + joint.y,
    z: z + localZ * cosYaw - localX * sinYaw,
  };
  return {
    x: x,
    y: y,
    z: z,
    yaw: yaw,
    zone: zone,
    pos: pos,
    dir: dir,
    weapon: pushLength > 4 ? 'shotgun' : 'carbine',
  };
}

/** Turns the killing hit (bullet, shock or explosion) into a starting velocity for each ragdoll node. */
export class RagdollDeathImpulse {
  declare hit: any;
  declare charged: boolean;
  declare motion: any;
  declare pos: Vector3;
  declare dir: Vector3;
  declare hips: Vector3;
  declare scale: number;
  declare mass: number;
  declare runner: any;
  declare heavy: boolean;
  declare burst: Vector3;
  declare power: number;
  declare torque: Vector3;

  constructor(rig: any, pose: any, motion: any, blastOrigin: any) {
    const impact = pose.lastImpact || synthesizeDeathImpact(rig, pose);
    const hit = localizeEnemyImpact(pose, impact, rig.scale, {});
    this.hit = hit;
    this.charged = impact.weapon === 'arc' || impact.weapon === 'surge';
    this.motion = motion;
    this.pos = new Vector3(hit.x, hit.y, hit.z);
    this.dir = new Vector3(hit.dx, hit.dy, hit.dz).normalize();
    this.hips = rig.p.hips;
    this.scale = rig.scale;
    this.mass = rig.brute ? 0.73 : rig.runner ? 1.08 : 1;
    this.runner = rig.runner;
    this.heavy =
      impact.weapon === 'shotgun' ||
      impact.weapon === 'melee' ||
      impact.weapon === 'marksman' ||
      impact.weapon === 'train';
    if (blastOrigin) {
      const yaw = impact.yaw ?? pose.yaw ?? 0;
      const cosYaw = impulseCos(yaw);
      const sinYaw = impulseSin(yaw);
      const dx = blastOrigin.x - (impact.x ?? pose.x);
      const dz = blastOrigin.z - (impact.z ?? pose.z);
      this.burst = new Vector3(
        cosYaw * dx - sinYaw * dz,
        blastOrigin.y - (impact.y ?? pose.y),
        sinYaw * dx + cosYaw * dz,
      );
      this.mass *= 1 + 0.17 * hit.bias;
      return;
    }
    this.power = this.mass * hit.power * (1 + impulseMin(0.21, (hit.count - 1) * 0.056));
    const lever = impulseScratchVector.subVectors(this.pos, this.hips).multiplyScalar(1 / this.scale);
    this.torque = new Vector3().crossVectors(lever, this.dir);
    this.torque.y += 0.127 * hit.side;
    this.torque.clampLength(0, 0.84);
  }

  /** Writes the initial velocity of node `name` at `point` (rig space) into `out`. */
  apply(name: string, point: Vector3, out: Vector3): Vector3 {
    const { hit: hit, motion: motion, scale: scale, power: power, dir: dir } = this;
    const { zone: zone, side: hitSide, bias: bias } = hit;
    const nodeSide = name.endsWith('L') ? 1 : name.endsWith('R') ? -1 : 0;
    const isHead = name === 'head' || name === 'crown' || name === 'nose';
    const isFoot = name.startsWith('foot') || name.startsWith('toe');
    const isKnee = name.startsWith('knee');
    const isHand = name.startsWith('wrist') || name.startsWith('palm');
    const isElbow = name.startsWith('elbow');
    const isShoulder = name.startsWith('arm');
    const isPelvis = name === 'hips' || name.startsWith('thigh');
    const isExtremity = isHand || isElbow || isKnee || isFoot;
    const onHitSide = hitSide === nodeSide;
    const headshot = zone === 'head';
    out.set(0, 0, 0);
    if (motion) {
      const inherit = this.runner ? 0.51 : 0.35;
      out.addScaledVector(motion.travel, inherit * (isFoot ? 0.21 : 1) * (headshot ? 0.65 : 1));
      const jointVelocity = motion.velocity[name] || (isHead ? motion.velocity.head : null);
      if (jointVelocity) out.addScaledVector(jointVelocity, isExtremity ? 0.56 : 0.41);
    }
    if (this.charged) {
      out.x += nodeSide * (isHand ? 2.91 : isElbow ? 1.72 : 0.35);
      out.y += isHand ? 3.12 : isFoot ? 0.47 : isPelvis ? 1.31 : isHead ? 1.77 : 1.19;
      out.z += isHand ? 1.27 : isFoot ? 0.68 : isHead ? -2.07 : -0.59;
      out.addScaledVector(dir, 0.94);
      return out.clampLength(0, 6.2);
    }
    if (this.burst) {
      const distance = impulseScratchVector.subVectors(point, this.burst).length();
      const force = this.mass * (0.53 + 3.16 / (0.38 + distance * distance));
      const gain = isHand ? 1.51 : isElbow ? 1.31 : isHead ? 0.72 : isPelvis ? 1.26 : isFoot ? 0.87 : 1;
      out.addScaledVector(impulseScratchVector, (force * gain) / Math.max(0.14, distance));
      return out.clampLength(0, 8.35);
    }
    const legShot = zone === 'leg';
    const inHitZone = headshot
      ? isHead
      : legShot
        ? (isFoot || isKnee) && onHitSide
        : zone === 'arm'
          ? (isShoulder || isElbow || isHand) && onHitSide
          : zone === 'gut'
            ? name === 'lumbar' || isPelvis
            : name === 'sternum' || name === 'chest';
    const distanceSq = this.pos.distanceToSquared(point) / (scale * scale);
    const proximity = impulseExp(-distanceSq / (headshot ? 0.035 : 0.079));
    const local = inHitZone ? 1.29 + 3.46 * proximity : 1.51 * proximity;
    const follow = isFoot ? 0.11 : isKnee ? 0.38 : isHand ? 0.21 : isElbow ? 0.44 : isPelvis ? 0.81 : 1.15;
    const frontal = dir.z < -0.47 ? 1 : 0.73;
    const weight = this.heavy ? 1.31 : 0.96;
    const zoneGain = legShot ? 0.34 : zone === 'arm' ? 0.61 : headshot ? 0.82 : 1;
    out.addScaledVector(dir, power * (local + follow * weight * zoneGain));
    if (legShot && !isFoot && !isKnee) out.y -= isPelvis ? 0.85 : isHead ? 0.37 : 0.54;
    impulseScratchVector.subVectors(point, this.hips).multiplyScalar(1 / scale);
    impulseScratchVector.crossVectors(this.torque, impulseScratchVector);
    out.addScaledVector(impulseScratchVector, power * (isExtremity ? 0.46 : 1.13));
    if (isHand || isElbow) {
      out.x += nodeSide * (0.51 + 0.65 * bias + 0.64 * power * Number(onHitSide));
      out.y += power * (isElbow ? 0.35 : 0.23) + (onHitSide ? 0.37 : -0.23);
      out.z += 0.91 * frontal * +!onHitSide + bias * 0.57 * nodeSide;
    } else if (isFoot || isKnee) {
      const struckLeg = legShot && onHitSide;
      out.x += nodeSide * (struckLeg ? 0.88 : 0.21 + 0.27 * bias);
      out.y += struckLeg ? (isFoot ? 0.81 : 0.26) : isFoot ? 0.21 : 0;
      out.z += struckLeg ? -0.34 : this.runner ? -0.61 : (0.81 + 0.34 * bias) * frontal;
    } else {
      out.x += hitSide * (isHead ? 0.46 : 0.23) + bias * 0.34;
      out.y += isHead ? 0.49 : this.heavy ? 0.32 : 0.09;
    }
    if (headshot && isHead) {
      out.y += name === 'nose' ? 1.91 * power : name === 'crown' ? -0.43 : 0.23;
      out.x += name === 'nose' ? -0.86 * hitSide * power : name === 'crown' ? 0.74 * hitSide * power : 0;
    }
    return out.clampLength(0, 8.35);
  }

  /** How long (seconds) the foot of the given side stays planted after the hit. */
  support(side: string): number {
    if (this.burst || this.charged) return 0;
    const onHitSide = (side === 'L' ? 1 : -1) === this.hit.side;
    return onHitSide && this.hit.zone === 'leg'
      ? 0
      : (this.heavy ? 0.059 : this.runner ? 0.071 : 0.127) * (onHitSide ? 0.59 : 1.34);
  }
}
