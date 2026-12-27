import { Quaternion, Vector3 } from 'three';
import { INFECTED_TYPES, InfectedLooseFibres, applyDistantCharacterIndices, buildInfectedModel, clothVariantOfLook, fetchDistantCharacterMesh, loadInfectedTextureSet, loadInfectedType, prebuildLooseFibreGeometry } from './infected-character-mesh-build';
import { InfectedCuirass, prewarmCuirassForms } from './infected-cuirass-armor';
import { createZombieRig } from './zombie-rig-limb-ik';
import { JointMotionTracker } from './ragdoll-death-impulse';
import { SeveredLimbFragment, prepareHeadCutMeshes } from './severed-limb-fragment';
import { poseZombieRig, stepFeetOverDoorwayCorpses } from './zombie-rig-body-pose';
import { InfectedWoundPatches } from './infected-wound-patches';
import { EnemyRagdoll } from './ragdoll-verlet-solver';
import { SKELETON_JOINT_NAMES } from './skeleton-rest-train-wake-kick';
import { t } from '../i18n';

export const flinchBoneScratch = new Vector3();
export const flinchVelocityScratch = new Vector3();
export const flinchSwingScratch = new Quaternion();
export const flinchUpperArmScratch = new Quaternion();
export const flinchHandDeltaScratch = new Quaternion();
export const flinchForearmScratch = new Quaternion();
export const flinchWristScratch = new Quaternion();
export const { exp: flinchExp, min: flinchMin, max: flinchMax } = Math;

/** out = inverse(parent) * child, i.e. the child's rotation relative to its parent. */
export function relativeJointRotation(out: Quaternion, parent: Quaternion, child: Quaternion): Quaternion {
  return out.copy(parent).invert().multiply(child);
}

/** Re-derives a joint position from its parent's pose and the bind offsets. */
export function placeJointFromParentInfectedFlinch(rig: any, joint: string, parent: string): void {
  const { p: positions, q: rotations, bind } = rig;
  positions[joint].subVectors(bind[joint], bind[parent]).applyQuaternion(rotations[parent]).add(positions[parent]);
}

export function smoothstepUnitInfectedFlinch(value: number): number {
  value = flinchMin(1, flinchMax(0, value));
  return value * value * (3 - 2 * value);
}

interface FlinchArm {
  limb: any;
  speed: number;
  axis: Vector3;
  duration: number;
  shoulder: Quaternion;
  upper: Quaternion;
  forearm: Quaternion;
  hand: Quaternion;
}

/** Blends an interrupted attack out of the pose it was caught in, carrying the arms' momentum. */
export class AttackInterruptFlinch {
  declare start: number;
  declare spine: [string, Quaternion][];
  declare arms: FlinchArm[];

  constructor(rig: any, motion: any, weapon: string) {
    this.start = motion.time;
    const { q: rotations, p: positions } = rig;
    this.spine = ['lumbar', 'chest', 'neck'].map((joint): [string, Quaternion] => [joint, rotations[joint].clone()]);
    this.arms = rig.sides.map((limb: any) => {
      const {
        arm: { name: upperName, joint: elbowName, end: handName },
        shoulder: shoulderName,
      } = limb;
      const { velocity } = motion;
      flinchBoneScratch.subVectors(positions[elbowName], positions[upperName]);
      flinchVelocityScratch.subVectors(velocity[elbowName], velocity[upperName]);
      const swing = new Vector3().crossVectors(flinchBoneScratch, flinchVelocityScratch).multiplyScalar(1 / flinchBoneScratch.lengthSq());
      const speed = flinchMin(8.6, swing.length());
      const raise = flinchMax(0, (positions[handName].y - positions[upperName].y) / rig.scale);
      const reach = positions[handName].distanceTo(positions[upperName]) / rig.scale;
      return {
        limb: limb,
        speed: speed,
        axis: swing.normalize(),
        duration: weapon === 'carbine' ? 0.083 : 0.108 + 0.082 * raise + 0.041 * reach + (rig.brute ? 0.024 : 0),
        shoulder: rotations[shoulderName].clone(),
        upper: rotations[upperName].clone(),
        forearm: relativeJointRotation(new Quaternion(), rotations[upperName], rotations[elbowName]),
        hand: relativeJointRotation(new Quaternion(), rotations[elbowName], rotations[handName]),
      };
    });
  }

  /** Returns false once the flinch has fully blended out. */
  apply(rig: any, time: number): boolean {
    const elapsed = time - this.start;
    if (elapsed < 0) return false;
    const { q: rotations } = rig;
    if (elapsed < 0.063) {
      const weight = 1 - smoothstepUnitInfectedFlinch(elapsed / 0.063);
      for (const [joint, rotation] of this.spine) rotations[joint].slerp(rotation, weight);
      placeJointFromParentInfectedFlinch(rig, 'chest', 'lumbar');
      placeJointFromParentInfectedFlinch(rig, 'neck', 'chest');
      placeJointFromParentInfectedFlinch(rig, 'head', 'neck');
      placeJointFromParentInfectedFlinch(rig, 'jaw', 'head');
      for (const { shoulder } of rig.sides) placeJointFromParentInfectedFlinch(rig, shoulder, 'chest');
    }
    let active = false;
    for (const arm of this.arms) {
      const progress = elapsed / arm.duration;
      if (progress >= 1) continue;
      active = true;
      const {
        arm: { name: upperName, joint: elbowName, end: handName },
        shoulder: shoulderName,
        fingers,
      } = arm.limb;
      relativeJointRotation(flinchForearmScratch, rotations[upperName], rotations[elbowName]);
      relativeJointRotation(flinchWristScratch, rotations[elbowName], rotations[handName]);
      flinchHandDeltaScratch.copy(rotations[handName]).invert();
      flinchSwingScratch.setFromAxisAngle(arm.axis, arm.speed * 0.036 * (1 - flinchExp(-elapsed / 0.036)));
      flinchUpperArmScratch.multiplyQuaternions(flinchSwingScratch, arm.upper);
      rotations[shoulderName].slerp(arm.shoulder, 1 - smoothstepUnitInfectedFlinch(progress * 1.52));
      rotations[upperName].slerp(flinchUpperArmScratch, 1 - smoothstepUnitInfectedFlinch(progress));
      rotations[elbowName].multiplyQuaternions(rotations[upperName], flinchForearmScratch.slerp(arm.forearm, 1 - smoothstepUnitInfectedFlinch(progress)));
      rotations[handName].multiplyQuaternions(rotations[elbowName], flinchWristScratch.slerp(arm.hand, 1 - smoothstepUnitInfectedFlinch(progress)));
      placeJointFromParentInfectedFlinch(rig, upperName, shoulderName);
      placeJointFromParentInfectedFlinch(rig, elbowName, upperName);
      placeJointFromParentInfectedFlinch(rig, handName, elbowName);
      flinchHandDeltaScratch.premultiply(rotations[handName]);
      for (const { key, parent } of fingers) {
        rotations[key].premultiply(flinchHandDeltaScratch);
        placeJointFromParentInfectedFlinch(rig, key, parent);
      }
    }
    return active;
  }
}

/** Loads every infected model with its shared texture sets and returns the actor library. */
export async function loadInfectedActorLibrary(baseUrl: string = '/infected/', streamMap?: any): Promise<any> {
  const [faces, gear, anatomy, inspector, fibres, shared, ...models] = await Promise.all([
    ...['faces', 'gear', 'anatomy', 'inspector', 'fibres'].map((name) => loadInfectedTextureSet(baseUrl + name, streamMap)),
    fetchDistantCharacterMesh(baseUrl),
    ...INFECTED_TYPES.map((type: any) => loadInfectedType(type, baseUrl, streamMap)),
  ]);
  applyDistantCharacterIndices(models, shared);
  for (const model of models) {
    Object.assign(model, { faces: faces, gear: gear, anatomy: anatomy, inspector: inspector, fibres: fibres });
    prebuildLooseFibreGeometry(model);
  }
  prewarmCuirassForms();
  return createInfectedActorLibrary(models);
}

/** Picks the least-worn look (head and kit) and tint for a new actor, so a crowd stays varied. */
export function reserveInfectedLook(model: any, seed: number): { look: number; swatch: number; release(): void } {
  const { wearing, heads, kits, tints } = model;
  const fewestWearing = Math.min(...wearing);
  const start = (seed >>> 0) + 4 * (seed >>> 8);
  let look: any;
  let bestCrowding = Infinity;
  for (let step = 0; step < 9; step++) {
    const candidate = (start + 4 * step) % 9;
    if (wearing[candidate] !== fewestWearing) continue;
    const crowding = heads[candidate % 3] + kits[clothVariantOfLook(candidate)];
    if (crowding < bestCrowding) {
      look = candidate;
      bestCrowding = crowding;
    }
  }
  const kit = clothVariantOfLook(look);
  const kitTints = tints[kit];
  const fewestTinted = Math.min(...kitTints);
  let swatch = (seed >>> 0) % 8;
  while (kitTints[swatch] !== fewestTinted) swatch = (swatch + 3) % 8;
  wearing[look]++;
  heads[look % 3]++;
  kits[kit]++;
  kitTints[swatch]++;
  return {
    look: look,
    swatch: swatch,
    release() {
      wearing[look]--;
      heads[look % 3]--;
      kits[kit]--;
      kitTints[swatch]--;
    },
  };
}

/** Creates the factory that turns a simulated enemy into a posed, dressed, damageable actor. */
export function createInfectedActorLibrary(models: any[]) {
  const crowd = new Set<any>();
  for (const model of models) {
    Object.assign(model, {
      wearing: new Uint8Array(9),
      heads: new Uint8Array(3),
      kits: new Uint8Array(3),
      tints: Array.from({ length: 3 }, () => new Uint8Array(8)),
    });
  }
  return {
    create(type: string, seed: number = 0) {
      const model = models.find((candidate) => candidate.type === type);
      if (!model) throw Error(t('Unknown infected type {type}', { type }));
      const outfit = reserveInfectedLook(model, seed);
      let disposed = false;
      let retired = false;
      const {
        root,
        bones,
        skeleton,
        materials,
        equipment,
        gaze,
        hair,
        meshes,
      } = buildInfectedModel(model, seed, outfit.look, outfit.swatch);
      let isDistant = false;
      const fibres = model.fibres ? new InfectedLooseFibres(root, model, outfit.look, materials[1].color) : null;
      const wearsHeadgear = type !== 'shambler' && clothVariantOfLook(outfit.look) === 0;
      const rig = createZombieRig(type);
      rig.portrait = outfit.look % 3;
      const member: { rig: any; pose: any } = { rig: rig, pose: null };
      crowd.add(member);
      const motion = new JointMotionTracker();
      const handled = new WeakSet<any>();
      let gearWounds: any = null;
      let burnWounds: any = null;
      let fall: any = null;
      let flinch: any = null;
      let armor: any = null;
      const cuts: any[] = [];
      const clearCuts = () => {
        while (cuts.length) cuts.pop().dispose();
        rig.retiredKnee = null;
      };
      const addCut = (tear: any, pose: any) => {
        if (!tear || cuts.some((cut) => cut.group.region === tear.sever)) return;
        cuts.push(new SeveredLimbFragment(model, root, rig, pose, meshes, bones, skeleton, tear));
        gearWounds?.discard(tear.sever);
        burnWounds?.discard(tear.sever);
      };
      const retire = () => {
        if (!retired) {
          retired = true;
          crowd.delete(member);
          outfit.release();
        }
      };
      return {
        root: root,
        bones: bones,
        retire: retire,
        get fall() {
          return fall;
        },
        prepareCuts: () => prepareHeadCutMeshes(model, meshes),
        update(pose: any, gazeContext: any, nav: any, events: any[] | undefined, trace: any, viewerPosition: Vector3 | undefined, supports: any, lodDistance: number = 13) {
          member.pose = pose;
          let severingHit: any = null;
          if (cuts.length && (pose.time < cuts.at(-1).time || (!pose.tear && (!fall?.detached || pose.death < 0)))) clearCuts();
          if (pose.death < 0 && fall) {
            gearWounds?.dispose();
            gearWounds = null;
            burnWounds?.dispose();
            burnWounds = null;
            if (equipment) equipment.loose = false;
          }
          if (events) {
            for (const event of events) {
              if (handled.has(event)) continue;
              if (event.type === 'armor' && event.id === pose.id && pose.armor) {
                handled.add(event);
                if (rig.state.time === undefined) {
                  poseZombieRig(rig, pose, pose.time, nav);
                  root.position.set(pose.x, pose.y, pose.z);
                  root.rotation.y = pose.yaw;
                }
                armor ??= new InfectedCuirass(root, model, pose.role === 'boss');
                armor.hit(rig, root, event);
                continue;
              }
              let hit = event;
              if (event.type === 'shot' && (fall || cuts.length)) {
                handled.add(event);
                for (const cut of cuts) cut.strike(pose, event, events, trace, nav);
                hit = fall?.strike(pose, event, events, trace, nav);
                if (hit?.sever) severingHit = hit;
                if (!hit) continue;
                if (hit.armor === 'blocked') {
                  armor?.hit(rig, root, hit);
                  continue;
                }
              } else {
                if (event.type !== 'hit' || event.id !== pose.id) continue;
                handled.add(event);
                if (event.interrupt && !event.kill && rig.state.attack > 0 && pose.death < 0) flinch = new AttackInterruptFlinch(rig, motion, event.weapon);
                if (event.weapon === 'melee' || event.armor === 'blocked') continue;
              }
              if (rig.state.time === undefined) {
                poseZombieRig(rig, pose, pose.time, nav);
                root.position.set(pose.x, pose.y, pose.z);
                root.rotation.y = pose.yaw;
              }
              if (hit.weapon === 'fire' || hit.weapon === 'arc') {
                if (model.fibres) {
                  burnWounds ??= new InfectedWoundPatches(root, model.fibres, true);
                  burnWounds.strike(rig, hit);
                }
                continue;
              }
              if (!pose.armor) equipment?.knock(rig, root, hit);
              if (!hit.sever) {
                gearWounds ??= new InfectedWoundPatches(root, model.gear);
                gearWounds.strike(rig, hit);
              }
            }
          }
          root.position.set(pose.x, pose.y, pose.z);
          root.rotation.y = pose.yaw;
          if (pose.tear) {
            if (rig.state.time === undefined) poseZombieRig(rig, pose, pose.time, nav);
            addCut(pose.tear.prior, pose);
            addCut(pose.tear, pose);
          }
          addCut(severingHit, pose);
          if (pose.death >= 0) {
            flinch = null;
            if (!fall) {
              const lastImpact = pose.lastImpact;
              const blastOrigin =
                lastImpact?.weapon === 'flare'
                  ? events?.find((event) => event.type === 'detonate' && event.time === lastImpact.time)?.pos
                  : null;
              fall = new EnemyRagdoll(rig, pose, motion, blastOrigin, crowd);
            }
            root.position.y -= fall.update(pose, nav, trace, crowd, supports);
          } else {
            fall = null;
            poseZombieRig(rig, pose, pose.time, nav);
            if (flinch && !flinch.apply(rig, pose.time)) flinch = null;
            motion.record(rig, pose);
          }
          const viewerDistanceSq = viewerPosition ? root.position.distanceToSquared(viewerPosition) : 0;
          const distant = viewerDistanceSq > (isDistant ? lodDistance * (11 / 13) : lodDistance) ** 2;
          if (distant !== isDistant) {
            isDistant = distant;
            for (const mesh of meshes) mesh.userData.distant = distant;
          }
          let headFloor = fall?.current.head.lastFloor;
          for (const cut of cuts) {
            if (cut.cap) cut.cap.userData.distant = distant;
            const floor = cut.apply(rig, pose, nav, trace);
            if (cut.group.head) headFloor = floor;
          }
          gaze.update(rig, root, pose, viewerPosition, gazeContext);
          hair?.update(rig, root, pose, headFloor);
          if (pose.armor) {
            armor ??= new InfectedCuirass(root, model, pose.role === 'boss');
            armor.update(rig, root, pose, nav, trace, viewerDistanceSq < 100);
            if (equipment) {
              equipment.bone.position.copy(rig.p.head);
              equipment.bone.scale.setScalar(1e-4);
            }
          } else equipment?.update(rig, root, pose, nav, trace);
          if (fibres) {
            const near = viewerDistanceSq < (fibres.group.visible ? 68 : 49);
            const covered = pose.armor ? pose.armor.head > 0 : wearsHeadgear && equipment && !equipment.loose;
            fibres.update(rig, root, pose, covered, headFloor, near);
          }
          if (burnWounds) {
            burnWounds.follow(rig, cuts.length ? undefined : fall?.tick);
            const burnMaterial = burnWounds.mesh.material;
            const sinceBurn = Math.max(0, pose.time - (pose.burnAt ?? -10));
            burnMaterial.emissive.setRGB(0.124, 0.012, 0.001);
            burnMaterial.emissiveIntensity = Math.exp(-sinceBurn * 3.73) * (0.81 + 0.19 * Math.sin(sinceBurn * 44));
          }
          gearWounds?.follow(rig, cuts.length ? undefined : fall?.tick);
          for (let index = 0; index < SKELETON_JOINT_NAMES.length; index++) {
            bones[index].position.copy(rig.p[SKELETON_JOINT_NAMES[index]]);
            bones[index].quaternion.copy(rig.q[SKELETON_JOINT_NAMES[index]]);
          }
          if (pose.entry?.turn && !fall) stepFeetOverDoorwayCorpses(rig, pose, crowd as any, bones);
          for (const cut of cuts) cut.restore(rig);
        },
        dispose() {
          if (!disposed) {
            retire();
            disposed = true;
            gearWounds?.dispose();
            burnWounds?.dispose();
            fibres?.dispose();
            armor?.dispose();
            clearCuts();
            skeleton.dispose();
            for (const material of materials) material.dispose();
          }
        },
      };
    },
  };
}
