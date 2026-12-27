import { Sphere, Vector3 } from 'three';
import { isSweptByMovingTrain } from '../core/station-nav-grid';
import { clampSim, dampToward, smoothstepUnit, viewDirectionFromAngles } from '../core/sim-math-box-colliders';
import { buildEnemyHitCapsules, rayCapsuleDistance } from '../core/enemy-hit-zones-ballistics';

/** A dead enemy kept on screen as a ragdoll after its simulation entity is gone. */
interface FallenRemain {
  actor: any;
  pose: any;
  service: any;
  center: Vector3;
  born: number;
  points: SupportPoint[];
  fresh: boolean;
  show: boolean;
  d2?: number;
  visible?: boolean;
  full?: boolean;
}

interface SupportPoint {
  x: number;
  y: number;
  z: number;
  r: number;
}

export const MAX_FALLEN_REMAINS = 16;
export const remainCullSphere = new Sphere(new Vector3(), 1.53);
export const REMAIN_SUPPORT_NODE_NAMES = ['hips', 'lumbar', 'chest', 'sternum', 'head', 'kneeL', 'kneeR', 'armL', 'armR'];

/** Refreshes a remain's centre, squared camera distance and frustum visibility. */
export function refreshRemainVisibility(remain: any, cameraPosition: Vector3, frustum: any): void {
  const center = remain.center;
  center.setFromMatrixPosition(remain.actor.bones[0].matrixWorld);
  remain.d2 = center.distanceToSquared(cameraPosition);
  remainCullSphere.center.copy(center);
  remain.visible = frustum.intersectsSphere(remainCullSphere);
}

/**
 * Decides whether a remain still needs simulating: true = animate, false = settled,
 * null = it rode away inside the train and must be dropped.
 */
export function remainNeedsSimulation(remain: any, state: any): boolean | null {
  const fall = remain.actor.fall;
  if (!fall) return true;
  const train = state.nav.train;
  if (fall.door && (!train?.move || remain.service !== state.line.start)) {
    if (fall.door.inside) return null;
    fall.door = null;
    fall.railZ = null;
    remain.pose.entry = null;
  }
  if (!fall.atRest || remain.pose.death < 3.6) return true;
  if (fall.door) return train.closing || fall.railZ !== train.z;
  const center = remain.center;
  if (isSweptByMovingTrain(train, fall.railZ, center.x, center.y, center.z, 1.28)) return true;
  fall.railZ = train?.move ? train.z : null;
  return false;
}

/** Collects the resting ragdoll nodes that other falling bodies can land on. */
export function collectRemainSupportPoints(remain: any): void {
  const fall = remain.actor.fall;
  const points = remain.points;
  points.length = 0;
  if (!fall?.atRest || fall.door?.inside) return;
  const { x: originX, y: originY, z: originZ, s: sinYaw, c: cosYaw, current: currentNodes } = fall;
  for (const nodeName of REMAIN_SUPPORT_NODE_NAMES) {
    const node = currentNodes[nodeName];
    if (!node || !fall.nodes.includes(node) || node.p.y > node.lastFloor + node.r + 0.17) continue;
    const { p: local, r: radius } = node;
    points.push({
      x: originX + cosYaw * local.x + sinYaw * local.z,
      y: originY + local.y,
      z: originZ - sinYaw * local.x + cosYaw * local.z,
      r: radius * 0.94,
    });
  }
}

/** Keeps, simulates, culls and draws the bodies of killed enemies. */
export class FallenRemainsKeeper {
  list: FallenRemain[] = [];
  near: FallenRemain[] = [];
  contacts: any[] = [];
  supports: SupportPoint[] = [];
  last = -Infinity;
  declare shown: number;
  declare full: number;

  reset(): void {
    for (const remain of this.list) remain.actor.dispose();
    this.shown = this.full = 0;
    this.last = -Infinity;
    this.list.length = this.near.length = this.contacts.length = this.supports.length = 0;
  }

  /** Takes over a dying actor; returns false when it cannot be kept. */
  keep(actor: any): boolean {
    const lastPose = actor.lastPose;
    if (!lastPose || !(lastPose.id > 0 && lastPose.death >= 0) || !actor.bones || !actor.inPlay) return false;
    const pose = { ...lastPose };
    actor.retire();
    this.list.push({
      actor: actor,
      pose: pose,
      service: actor.service,
      center: new Vector3(),
      born: pose.time - pose.death,
      points: [],
      fresh: true,
      show: false,
    });
    return true;
  }

  update(state: any, delta: number, renderer: any): void {
    const { frame, trace } = renderer;
    const cameraPosition = frame.camera.position;
    const frustum = frame.visible;
    const { list, near, contacts, supports } = this;
    if (state.time < this.last) this.reset();
    this.last = state.time;
    near.length = contacts.length = 0;
    supports.length = 0;
    for (let index = 0; index < list.length; index++) {
      const remain: any = list[index];
      const { pose, actor } = remain;
      pose.time = state.time;
      pose.death = Math.max(0, pose.time - remain.born);
      refreshRemainVisibility(remain, cameraPosition, frustum);
      const active = remainNeedsSimulation(remain, state);
      if (active !== null && (active || remain.fresh)) {
        actor.update(pose, delta, state.nav, null, trace, cameraPosition, supports);
        actor.root.updateMatrixWorld(true);
        refreshRemainVisibility(remain, cameraPosition, frustum);
        collectRemainSupportPoints(remain);
        remain.fresh = false;
      }
      if (active === null || Math.abs(remain.center.z) > 61 || remain.center.y < -4) {
        actor.dispose();
        list.splice(index--, 1);
      } else if (remain.points.length) {
        supports.push(...remain.points);
      }
    }
    while (list.length > MAX_FALLEN_REMAINS) {
      let worstIndex = 0;
      let worstScore = -Infinity;
      for (let index = 0; index < list.length; index++) {
        const remain: any = list[index];
        const score =
          Math.min(63, remain.pose.death) +
          Math.min(30, Math.sqrt(remain.d2)) * 1.6 +
          (remain.visible ? 0 : 50) +
          (remain.pose.death < 3 ? -90 : 0) +
          (remain.d2 < 16 ? -28 : 0);
        if (score > worstScore) {
          worstScore = score;
          worstIndex = index;
        }
      }
      list.splice(worstIndex, 1)[0].actor.dispose();
    }
    supports.length = 0;
    const lowDetail = frame.lighting < 2;
    for (const remain of list as any[]) {
      if (remain.points.length) supports.push(...remain.points);
      if (remain.d2 < (remain.show ? 900 : 784) && (remain.visible || remain.d2 < 36)) near.push(remain);
    }
    near.sort((a: any, b: any) => a.d2 + (a.show ? 0 : 2) - (b.d2 + (b.show ? 0 : 2)));
    for (const remain of list) remain.show = false;
    let fullCount = 0;
    let shownCount = 0;
    for (const remain of near as any[]) {
      if (shownCount >= (lowDetail ? 5 : 9) && remain.d2 > 20) continue;
      const { actor, pose } = remain;
      const fullDetail = remain.d2 < (remain.full ? 13 : 10) && fullCount < (lowDetail ? 1 : 2);
      if (fullDetail) fullCount++;
      remain.full = fullDetail;
      remain.show = true;
      shownCount++;
      const castsShadow = remain.d2 < (lowDetail ? 25 : 57);
      if (remain.d2 < 100) contacts.push({ type: pose.type, bones: actor.bones });
      renderer.drawActor(actor, !fullDetail, castsShadow ? 15 : 1, true);
    }
    this.shown = shownCount;
    this.full = fullCount;
  }
}

/** Remembers which instance slot each skinned mesh used last frame, for motion vectors. */
export class SkinnedMotionHistory {
  prior = new WeakMap<object, any>();
  serial = 0;
  declare enabled: boolean;
  declare count: number;

  begin(enabled: boolean): void {
    this.enabled = enabled;
    this.serial++;
    this.count = 0;
  }

  /** Returns last frame's slot + 1 for this mesh (0 when there is no valid history). */
  link(mesh: any, slot: number, shape: any): number {
    if (!this.enabled || shape.stream || mesh.material.transparent || mesh.userData.caseBatch) return 0;
    const prior = this.prior;
    let record = prior.get(mesh);
    const previousSlot =
      record && record.frame === this.serial - 1 && record.shape === shape && record.rig === mesh.skeleton
        ? record.slot
        : 0;
    if (!record) {
      record = {};
      prior.set(mesh, record);
    }
    record.slot = slot + 1;
    record.frame = this.serial;
    record.shape = shape;
    record.rig = mesh.skeleton;
    if (previousSlot) this.count++;
    return previousSlot;
  }
}

export const WEAPON_REACH_BY_NAME: Record<string, number> = { smg: 0.65, carbine: 0.71, shotgun: 0.86, marksman: 0.91 };

/** How far (0..1) the weapon must be pulled back because a wall or enemy is right in front of the muzzle. */
export function measureWeaponObstruction(view: any): number {
  const camera = view.camera;
  const reach = (WEAPON_REACH_BY_NAME[view.weapon.weapon] ?? 0.71) + 0.21;
  const forward = viewDirectionFromAngles(camera);
  const cosYaw = Math.cos(camera.yaw);
  const sinYaw = Math.sin(camera.yaw);
  const drop = -0.107;
  const origin = {
    x: camera.x + cosYaw * 0.087 + drop * forward.y * sinYaw,
    y: camera.y + drop * Math.cos(camera.pitch),
    z: camera.z - sinYaw * 0.087 + drop * forward.y * cosYaw,
  };
  let clearance = view.trace(origin, forward, reach)?.distance ?? reach;
  if (clearance > 0.45) clearance = view.trace(camera, forward, clearance)?.distance ?? clearance;
  for (const enemy of view.enemies) {
    if (enemy.death >= 0) continue;
    const dx = enemy.x - origin.x;
    const dz = enemy.z - origin.z;
    if (!(dx * dx + dz * dz > 6.25 || dx * forward.x + dz * forward.z < -0.48 || Math.abs(dx * cosYaw - dz * sinYaw) > 1.36)) {
      for (const capsule of buildEnemyHitCapsules(enemy, enemy.time, view.nav)) {
        capsule.radius += capsule.zone === 'arm' ? 0.062 : 0.104;
        clearance = Math.min(clearance, rayCapsuleDistance(origin, forward, capsule));
      }
      if (clearance < 0.31) break;
    }
  }
  return smoothstepUnit(clampSim((reach - clearance) / 0.446, 0, 1));
}

/** Smoothed version of the weapon pull-back amount (fast in, slow out). */
export function easeWeaponObstruction(view: any, previous: number | null | undefined, delta: number): number {
  const target = measureWeaponObstruction(view);
  if (previous == null) return target;
  const eased = dampToward(previous, target, target > previous ? 36 : 11, delta);
  return Math.abs(eased - target) < 0.001 ? target : eased;
}
