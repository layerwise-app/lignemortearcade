import { DoubleSide, Matrix4, MeshStandardMaterial, Quaternion, SkinnedMesh, Vector2, Vector3 } from 'three';
import { TumblingHullBody, buildExtremePointHull } from './platform-small-props-tumbling-body';
import { buildSeverSectionGeometry, describeSeverRegion, getSeveredSkinPart } from './enemy-headgear-severed-skin';
import { SKELETON_JOINT_NAMES } from './skeleton-rest-train-wake-kick';
import { rayCapsuleDistance } from './enemy-hit-zones-ballistics';
import { traceMovingTrain, trainFloorHeightAt } from './station-nav-grid';
import { queueCorpseHit } from './ragdoll-verlet-solver';

/** Enemy body -> its current skeleton pose solver (registered by the solver itself). */
export const enemyPoseSolverByBody = new WeakMap<object, any>();

/** Writes the world position of an enemy's head or sternum into `out`; false when the enemy has no pose yet. */
export function getEnemyHeadOrSternumPosition(enemy: any, useHead: any, out: Vector3): boolean {
  const solver = enemyPoseSolverByBody.get(enemy);
  if (!solver) return false;
  const local = useHead ? solver.current.head.p : solver.current.sternum.p;
  const cosYaw = Math.cos(enemy.yaw);
  const sinYaw = Math.sin(enemy.yaw);
  out.set(enemy.x + cosYaw * local.x + sinYaw * local.z, enemy.y + local.y, enemy.z - sinYaw * local.x + cosYaw * local.z);
  return true;
}

export const newFragmentVector = (): Vector3 => new Vector3();
/** Inspector material source -> shared material for cut cross-sections. */
export const cutSectionMaterialCache = new WeakMap<object, MeshStandardMaterial>();
export const fragmentRootInverseScratch = new Quaternion();
export const fragmentLocalRotationScratch = new Quaternion();
export const fragmentScratchVectorA = newFragmentVector();
export const fragmentScratchVectorB = newFragmentVector();
export const FRAGMENT_WORLD_UP = newFragmentVector().set(0, 1, 0);
/** Enemy body -> { region: anchor } for every limb currently severed from it. */
export const severedAnchorsByEnemy = new WeakMap<object, any>();
export const fragmentCapsuleScratch = { a: newFragmentVector(), b: newFragmentVector(), radius: 0 };

/**
 * Writes the world position of a severed region's stump into `out`: on the flying
 * fragment when `onFragment` is set, otherwise on the body it was cut from.
 */
export function getSeveredStumpPosition(enemy: any, region: string, onFragment: any, out: Vector3): boolean {
  const fragment = severedAnchorsByEnemy.get(enemy)?.[region]?.current;
  if (!fragment || fragment.retired) return false;
  if (onFragment) {
    out.copy(fragment.stump).applyQuaternion(fragment.body.q).add(fragment.body.center);
  } else {
    out.fromArray(fragment.socket.userData.stump);
  }
  return true;
}

/** Builds the collision hull (cloud of points around the limb's joints) for a severed region. */
export function buildSeveredLimbHull(pose: any, group: any): any {
  const { p: positions, q: orientations, scale } = pose;
  const { head: isHead, side, leg: isLeg, pivot } = group;
  const points: Vector3[] = [];
  const addBlob = (joint: string, radius: number, offsetX = 0, offsetY = 0, offsetZ = 0): void => {
    const blobCenter = newFragmentVector()
      .set(offsetX, offsetY, offsetZ)
      .multiplyScalar(scale)
      .applyQuaternion(orientations[joint])
      .add(positions[joint]);
    for (let cell = 0; cell < 27; cell++) {
      if (cell === 13) continue;
      const direction = newFragmentVector()
        .set((cell % 3) - 1, (Math.floor(cell / 3) % 3) - 1, Math.floor(cell / 9) - 1)
        .normalize();
      points.push(blobCenter.clone().addScaledVector(direction, scale * radius));
    }
  };
  let center: Vector3;
  if (isHead) {
    center = newFragmentVector().set(0, 0.039, 0.031).multiplyScalar(scale).applyQuaternion(orientations.head).add(positions.head);
    addBlob('head', 0.106, 0, 0.059, -0.006);
    addBlob('head', 0.078, 0, 0.031, 0.072);
    addBlob('jaw', 0.063, 0, -0.044, 0.063);
  } else if (isLeg) {
    center = positions[pivot].clone().lerp(positions['foot' + side], 0.61);
    addBlob(pivot, 0.082);
    addBlob('foot' + side, 0.085, 0, -0.012);
    addBlob('foot' + side, 0.051, 0, -0.041, 0.152);
  } else {
    center = positions[pivot].clone().lerp(positions['wrist' + side], 0.68);
    addBlob(pivot, 0.073);
    addBlob('wrist' + side, 0.053);
    addBlob('d32' + side, 0.038);
    addBlob('d23' + side, 0.021);
  }
  return { center, ...buildExtremePointHull(points, center) };
}

/** Shared flesh material for the cross-section caps of a model's cuts. */
export function getCutSectionMaterial(model: any): MeshStandardMaterial {
  const key = model.inspector ?? model;
  if (!cutSectionMaterialCache.has(key)) {
    cutSectionMaterialCache.set(
      key,
      new MeshStandardMaterial({
        ...model.inspector,
        side: DoubleSide,
        vertexColors: true,
        roughness: 1.04,
        metalness: 0,
        normalScale: new Vector2(0.71, 0.71),
      }),
    );
  }
  return cutSectionMaterialCache.get(key) as MeshStandardMaterial;
}

/** Precomputes the head-cut geometries of a model so the first decapitation does not stall. */
export function prepareHeadCutMeshes(model: any, meshes: any[]): any[] {
  const group = describeSeverRegion('head', model.type);
  const cuts = meshes.map((mesh: any) => getSeveredSkinPart(mesh.geometry, group));
  const prepared: any[] = [];
  for (let index = 0; index < meshes.length; index++) {
    const { geometry } = cuts[index];
    if (geometry === meshes[index].geometry) continue;
    const { name, material } = meshes[index];
    prepared.push({ name, material, geometry, userData: {} });
  }
  const section = buildSeverSectionGeometry(model.type, group, cuts);
  if (section) prepared.push({ name: model.type + '/section', material: getCutSectionMaterial(model), geometry: section, userData: {} });
  return prepared;
}

/**
 * A head, arm or leg cut off an enemy: swaps in the cut geometry, caps the wound,
 * and drives the detached bones from a free rigid body.
 */
export class SeveredLimbFragment {
  declare root: any;
  declare source: any[];
  declare meshes: any[];
  declare anchor: { current: any };
  declare group: any;
  declare cap: SkinnedMesh | null;
  declare socket: any;
  declare body: any;
  declare time: number;
  declare stump: Vector3;
  declare tip: Vector3;
  declare radius: number;
  declare track: any[];
  declare fading: boolean;
  declare retired: boolean;
  declare pose: any;

  constructor(model: any, root: any, pose: any, _unused: any, meshes: any[], bones: any[], skeleton: any, hit: any) {
    this.root = root;
    this.source = meshes.map((mesh: any) => mesh.geometry);
    this.meshes = meshes;
    this.anchor = { current: this };
    this.group = describeSeverRegion(hit.sever, pose.type);
    const { distal, pivot } = this.group;
    const cuts = meshes.map((mesh: any) => getSeveredSkinPart(mesh.geometry, this.group));
    for (let index = 0; index < meshes.length; index++) {
      const cutGeometry = cuts[index].geometry;
      if (cutGeometry !== this.source[index]) meshes[index].geometry = cutGeometry;
    }
    this.cap = null;
    const section = buildSeverSectionGeometry(pose.type, this.group, cuts);
    if (section) {
      const cap = (this.cap = new SkinnedMesh(section, getCutSectionMaterial(model)));
      cap.name = pose.type + '/section';
      cap.frustumCulled = false;
      cap.bind(skeleton, new Matrix4());
      root.add(cap);
    }
    this.socket = bones[SKELETON_JOINT_NAMES.indexOf(pivot)];
    this.socket.userData.stump = new Float32Array(3);
    const shape = buildSeveredLimbHull(pose, this.group);
    const body = (this.body = new TumblingHullBody({ hull: shape.hull, radius: shape.radius, inertia: shape.inertia }));
    body.center.copy(shape.center).applyQuaternion(root.quaternion).add(root.position);
    body.q.copy(root.quaternion);
    this.time = hit.time;
    this.stump = pose.p[pivot].clone().sub(shape.center);
    const tipJoint = this.group.head ? 'jaw' : (this.group.leg ? 'foot' : 'wrist') + this.group.side;
    this.tip = pose.p[tipJoint].clone().sub(shape.center);
    this.radius = pose.scale * (this.group.head ? 0.109 : this.group.leg ? 0.084 : 0.066);
    const sideSign = this.group.side === 'R' ? -1 : 1;
    const forceScale = Math.min(1.88, 0.87 + hit.force / 478);
    const direction = fragmentScratchVectorA.copy(hit.dir).normalize();
    fragmentScratchVectorB.crossVectors(direction, FRAGMENT_WORLD_UP);
    if (fragmentScratchVectorB.lengthSq() < 0.001) fragmentScratchVectorB.set(1, 0, 0);
    fragmentScratchVectorB.normalize();
    body.velocity
      .copy(direction)
      .multiplyScalar(this.group.head ? 3.26 : 2.76)
      .addScaledVector(fragmentScratchVectorB, 0.93 * sideSign)
      .addScaledVector(FRAGMENT_WORLD_UP, this.group.head ? 2.02 : 1.71)
      .multiplyScalar(forceScale);
    body.spin
      .crossVectors(newFragmentVector().subVectors(hit.pos, body.center), direction)
      .multiplyScalar(21)
      .addScaledVector(direction, 5.36 * sideSign)
      .addScaledVector(fragmentScratchVectorB, -6.46)
      .addScaledVector(FRAGMENT_WORLD_UP, 3.25 * sideSign)
      .clampLength(0, 15.3);
    this.track = [];
    for (let index = 0; index < SKELETON_JOINT_NAMES.length; index++) {
      if (distal[index]) {
        const key = SKELETON_JOINT_NAMES[index];
        this.track.push({
          key,
          bone: bones[index],
          offset: pose.p[key].clone().sub(shape.center),
          orientation: pose.q[key].clone(),
          base: newFragmentVector(),
          rotation: new Quaternion(),
        });
      }
    }
  }

  /** A later shot hitting the loose fragment: kicks it and reports a fragment hit. */
  strike(enemy: any, shot: any, events: any[], isBlocked: any, world: any): void {
    if (this.fading || shot.time <= this.time || enemy.death > 4.21) return;
    const { time, origin, dir, weapon } = shot;
    const { body, group } = this;
    if (body.center.distanceToSquared(origin) > 676) return;
    fragmentCapsuleScratch.a.copy(this.stump).applyQuaternion(body.q).add(body.center);
    fragmentCapsuleScratch.b.copy(this.tip).applyQuaternion(body.q).add(body.center);
    fragmentCapsuleScratch.radius = this.radius;
    const distance = rayCapsuleDistance(origin, dir, fragmentCapsuleScratch);
    if (distance > 26 || traceMovingTrain(world, shot, distance, body.door) || isBlocked?.(origin, dir, distance)) return;
    for (const event of events) {
      if (event.type === 'hit' && event.time === time && fragmentScratchVectorA.copy(origin).distanceToSquared(event.pos) < distance * distance) return;
    }
    const hitPoint = newFragmentVector().copy(origin).addScaledVector(dir, distance);
    const impulse = weapon === 'shotgun' ? 4.88 : weapon === 'marksman' ? 4.35 : 2.67;
    body.velocity.addScaledVector(dir, impulse).addScaledVector(FRAGMENT_WORLD_UP, 0.56);
    fragmentScratchVectorB.subVectors(hitPoint, body.center).cross(dir);
    body.spin.addScaledVector(fragmentScratchVectorB, impulse * 13).clampLength(0, 18);
    const elapsed = shot.time - this.time;
    if (body.quiet >= 11 || elapsed > (body.until ?? 3.2)) body.tick = Math.floor(elapsed * 90);
    body.quiet = 0;
    body.until = Math.max(body.until ?? 3.2, elapsed + 1.45);
    const zone = group.head ? 'head' : group.leg ? 'leg' : 'arm';
    queueCorpseHit(shot, {
      type: 'hit',
      id: enemy.id,
      time,
      zone,
      weapon,
      pos: hitPoint,
      dir,
      head: group.head,
      count: 2,
      fragment: true,
    });
  }

  /**
   * Advances the fragment to the enemy's time and overwrites the detached joints
   * of `pose` with the rigid body's placement. Returns the floor height under the
   * fragment relative to the enemy.
   */
  apply(pose: any, enemy: any, world: any, collide: any): number {
    const { body, root, group } = this;
    if (this.pose !== enemy) {
      this.pose = enemy;
      if (!severedAnchorsByEnemy.has(enemy)) severedAnchorsByEnemy.set(enemy, {});
      severedAnchorsByEnemy.get(enemy)[group.region] = this.anchor;
    }
    const elapsed = Math.max(0, enemy.time - this.time);
    body.advance(elapsed, world, collide, enemy);
    const rootLift = root.position.y - enemy.y;
    if (!group.head && enemy.death < 0 && elapsed > 4.44) this.fading = true;
    const fade = this.fading ? Math.min(1, Math.max(0, (elapsed - 4.44) / 0.56)) : 0;
    if (fade === 1 && !this.retired) {
      this.retired = true;
      for (const { bone } of this.track) {
        bone.userData.retired = true;
        bone.scale.setScalar(1e-5);
      }
      if (group.leg) pose.retiredKnee = group.pivot;
    }
    fragmentScratchVectorB.copy(pose.p[group.pivot]).applyQuaternion(root.quaternion).add(root.position).toArray(this.socket.userData.stump);
    fragmentRootInverseScratch.copy(root.quaternion).invert();
    fragmentLocalRotationScratch.copy(fragmentRootInverseScratch).multiply(body.q);
    fragmentScratchVectorA.copy(body.center).sub(root.position);
    fragmentScratchVectorA.y += rootLift - 0.59 * fade * fade;
    fragmentScratchVectorA.applyQuaternion(fragmentRootInverseScratch);
    for (const entry of this.track) {
      const { key } = entry;
      entry.base.copy(pose.p[key]);
      entry.rotation.copy(pose.q[key]);
      if (this.retired) {
        pose.p[key].set(0, -0.53, 0);
      } else {
        pose.p[key].copy(entry.offset).applyQuaternion(fragmentLocalRotationScratch).add(fragmentScratchVectorA);
      }
      pose.q[key].copy(fragmentLocalRotationScratch).multiply(entry.orientation);
    }
    const carFloor = body.door && world?.train?.move ? trainFloorHeightAt(world.train, body.center.x) : -Infinity;
    return (Number.isFinite(carFloor) ? carFloor : (world?.ground(body.center.x, body.center.z) ?? 0)) - enemy.y;
  }

  /** Puts back the pose joints that `apply` overwrote. */
  restore(pose: any): void {
    for (const entry of this.track) {
      pose.p[entry.key].copy(entry.base);
      pose.q[entry.key].copy(entry.rotation);
    }
  }

  dispose(): void {
    this.anchor.current = null;
    if (this.retired) {
      for (const { bone } of this.track) {
        delete bone.userData.retired;
        bone.scale.setScalar(1);
      }
    }
    for (let index = 0; index < this.meshes.length; index++) this.meshes[index].geometry = this.source[index];
    if (this.cap) this.root.remove(this.cap);
    delete this.socket.userData.stump;
    this.pose = null;
  }
}
