import { Matrix4, Quaternion, Vector3 } from 'three';
import { TRAIN_COACH_INNER_HALF_WIDTH, TRAIN_FLOOR_Y } from './train-glass-station-fire';
import { isSweptByMovingTrain, resolveTrainEntryDoor, traceMovingTrain, trainFloorHeightAt, trainWallPushOut } from './station-nav-grid';
import { isZombiePartSevered, smoothstepBetween } from './zombie-rig-limb-ik';
import { poseZombieRig } from './zombie-rig-body-pose';
import { RagdollDeathImpulse } from './ragdoll-death-impulse';
import { rayCapsuleDistance } from './enemy-hit-zones-ballistics';
import { enemyPoseSolverByBody } from './severed-limb-fragment';

/** One particle of the ragdoll. Positions are in rig space (relative to the corpse origin, yaw removed). */
interface RagdollNode {
  p: Vector3;
  old: Vector3;
  mobility: number;
  r: number;
  lastFloor: number;
  probeTick: number;
  bounce: number;
  drag: number;
  sole?: boolean;
  vertical: number;
  wx: number;
  wz: number;
  base: number;
  surface: number;
}

/** Distance constraint keeping two nodes between `lo` and `hi` apart with stiffness `k`. */
interface RagdollLink {
  a: RagdollNode;
  b: RagdollNode;
  k: number;
  lo: number;
  hi: number;
}

/** Capsule of a living enemy near the corpse, in the corpse's rig space. */
interface RagdollContact {
  origin: Vector3;
  line: Vector3;
  inv: number;
  radius: number;
}

interface RagdollKnee {
  hip: Vector3;
  knee: Vector3;
  foot: Vector3;
  toe: Vector3;
  side: number;
}

type OrientationPoints = [Vector3, Vector3, Vector3, Vector3];

/** Extra hits scored on corpses, queued per shot. */
export const corpseHitsByShot = new WeakMap<object, any[]>();
export const getCorpseHits = (shot: object): any[] | undefined => corpseHitsByShot.get(shot);
export function queueCorpseHit(shot: object, hit: any): void {
  if (!corpseHitsByShot.has(shot)) corpseHitsByShot.set(shot, []);
  corpseHitsByShot.get(shot)!.push(hit);
}
/** Hit capsules of a corpse: [zone, node A, node B, radius]. */
export const CORPSE_HIT_CAPSULES: [string, string, string, number][] = [
  ['head', 'head', 'crown', 0.095],
  ['head', 'head', 'nose', 0.077],
  ['chest', 'chest', 'sternum', 0.143],
  ['chest', 'armL', 'armR', 0.11],
  ['gut', 'hips', 'lumbar', 0.133],
  ['gut', 'lumbar', 'chest', 0.125],
];
for (const side of ['L', 'R'])
  CORPSE_HIT_CAPSULES.push(
    ['arm', 'arm' + side, 'elbow' + side, 0.077],
    ['arm', 'elbow' + side, 'wrist' + side, 0.058],
    ['leg', 'thigh' + side, 'knee' + side, 0.092],
    ['leg', 'knee' + side, 'foot' + side, 0.073],
  );
export const RAGDOLL_TICK_RATE = 90;
export const RAGDOLL_CROWD_PUSH_SECONDS = 1.4;
export const RAGDOLL_TICK_SECONDS = 1 / RAGDOLL_TICK_RATE;
export const RAGDOLL_GRAVITY_PER_TICK = 9.81 * RAGDOLL_TICK_SECONDS * RAGDOLL_TICK_SECONDS;
export const ragdollScratchA = new Vector3();
export const ragdollScratchB = new Vector3();
export const ragdollScratchC = new Vector3();
export const ragdollScratchAcross = new Vector3();
export const ragdollScratchForward = new Vector3();
export const ragdollScratchAxis = new Vector3();
export const ragdollScratchQuaternion = new Quaternion();
export const RAGDOLL_DOWN_AXIS = new Vector3(0, -1, 0);
export const RAGDOLL_JAW_AXIS = new Vector3(1, 0, 0);
export const ragdollScratchMatrix = new Matrix4();
export const clampRagdollValue = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** Orientation whose X axis runs from `from` to `to` and whose Y axis leans towards `upFrom`->`upTo`. */
export function quaternionFromRagdollFrame(out: Quaternion, from: Vector3, to: Vector3, upFrom: Vector3, upTo: Vector3): Quaternion {
  ragdollScratchA.subVectors(to, from).normalize();
  ragdollScratchB.subVectors(upTo, upFrom);
  ragdollScratchC.crossVectors(ragdollScratchA, ragdollScratchB).normalize();
  ragdollScratchB.crossVectors(ragdollScratchC, ragdollScratchA).normalize();
  return out.setFromRotationMatrix(ragdollScratchMatrix.makeBasis(ragdollScratchA, ragdollScratchB, ragdollScratchC));
}

/** Relaxes one distance constraint. */
export function relaxRagdollLink(link: RagdollLink): void {
  const { a: a, b: b, lo: lo, hi: hi, k: stiffness } = link;
  const length = ragdollScratchA.subVectors(b.p, a.p).length();
  if (length < 1e-6 || (length >= lo && length <= hi)) return;
  const correction = (stiffness * (length - clampRagdollValue(length, lo, hi))) / (length * (a.mobility + b.mobility));
  a.p.addScaledVector(ragdollScratchA, correction * a.mobility);
  b.p.addScaledVector(ragdollScratchA, -correction * b.mobility);
}

/** Keeps the segment base->tip within a cone around `axis` (cosine at least `minDot`). */
export function limitRagdollCone(base: Vector3, tip: Vector3, axis: Vector3, minDot: number): void {
  const length = ragdollScratchA.subVectors(tip, base).length();
  if (length < 1e-5) return;
  const dot = ragdollScratchA.divideScalar(length).dot(axis);
  if (dot >= minDot) return;
  const push = Math.min(0.012, (minDot - dot) * length * 0.68);
  ragdollScratchB.copy(axis).addScaledVector(ragdollScratchA, -dot).normalize();
  tip.addScaledVector(ragdollScratchB, push);
  base.addScaledVector(ragdollScratchB, -push * 0.36);
}

/** Neck and skull angle limits. */
export function limitRagdollHead(ragdoll: EnemyRagdoll): void {
  const { head: head, neck: neck, crown: crown, nose: nose, chest: chest, armL: armL, armR: armR } = ragdoll.current;
  ragdollScratchAcross.subVectors(armL.p, armR.p);
  ragdollScratchAxis.subVectors(neck.p, chest.p).normalize();
  ragdollScratchForward.crossVectors(ragdollScratchAcross, ragdollScratchAxis).normalize();
  limitRagdollCone(neck.p, head.p, ragdollScratchAxis, 0.77);
  if (!ragdoll.headless) {
    ragdollScratchC.copy(ragdollScratchAxis).addScaledVector(ragdollScratchForward, -0.127).normalize();
    limitRagdollCone(head.p, crown.p, ragdollScratchC, 0.695);
    ragdollScratchC.copy(ragdollScratchForward).addScaledVector(ragdollScratchAxis, 0.38).normalize();
    limitRagdollCone(head.p, nose.p, ragdollScratchC, 0.325);
  }
}

/** Anatomical limits: sternum stays in front of the chest, knees bend forwards, toes point away from the knee. */
export function limitRagdollTorsoAndKnees(ragdoll: EnemyRagdoll): void {
  const {
    thighL: thighL,
    thighR: thighR,
    hips: hips,
    lumbar: lumbar,
    chest: chest,
    armL: armL,
    armR: armR,
    sternum: sternum,
    neck: neck,
  } = ragdoll.current;
  ragdollScratchForward.crossVectors(ragdollScratchB.subVectors(armL.p, armR.p), ragdollScratchA.subVectors(neck.p, chest.p)).normalize();
  const sternumDepth = ragdollScratchB.subVectors(sternum.p, chest.p).dot(ragdollScratchForward);
  const sternumDeficit = 0.058 * ragdoll.rig.scale - sternumDepth;
  if (sternumDeficit > 0) {
    sternum.p.addScaledVector(ragdollScratchForward, 0.55 * sternumDeficit);
    chest.p.addScaledVector(ragdollScratchForward, -0.45 * sternumDeficit);
  }
  ragdollScratchAcross.subVectors(thighL.p, thighR.p).normalize();
  ragdollScratchForward.crossVectors(ragdollScratchAcross, ragdollScratchA.subVectors(lumbar.p, hips.p)).normalize();
  for (const { hip: hip, knee: knee, foot: foot, toe: toe, side: side } of ragdoll.knees) {
    const kneeForward = ragdollScratchB.subVectors(knee, hip).dot(ragdollScratchForward);
    if (kneeForward < -0.154) {
      const push = Math.min(0.032, (-0.154 - kneeForward) * 0.33);
      knee.addScaledVector(ragdollScratchForward, push);
      hip.addScaledVector(ragdollScratchForward, -0.44 * push);
    }
    ragdollScratchA.subVectors(foot, hip).normalize();
    ragdollScratchAxis.copy(ragdollScratchForward).addScaledVector(ragdollScratchAcross, 0.035 * side);
    ragdollScratchAxis.addScaledVector(ragdollScratchA, -ragdollScratchAxis.dot(ragdollScratchA));
    if (ragdollScratchAxis.lengthSq() < 0.001) continue;
    ragdollScratchAxis.normalize();
    const kneeBend = ragdollScratchB.subVectors(knee, hip).dot(ragdollScratchAxis);
    if (kneeBend < 0.015) {
      const push = Math.min(0.043, (0.015 - kneeBend) * 0.53);
      knee.addScaledVector(ragdollScratchAxis, push);
      hip.addScaledVector(ragdollScratchAxis, -0.28 * push);
      foot.addScaledVector(ragdollScratchAxis, -0.72 * push);
    }
    ragdollScratchA.subVectors(knee, foot).normalize();
    ragdollScratchB.subVectors(knee, hip);
    ragdollScratchB.addScaledVector(ragdollScratchA, -ragdollScratchB.dot(ragdollScratchA));
    const thighSpread = ragdollScratchB.length();
    if (thighSpread > 0.07) {
      ragdollScratchAxis.copy(ragdollScratchB).multiplyScalar(1 / thighSpread);
    } else {
      ragdollScratchAxis.copy(ragdollScratchForward).addScaledVector(ragdollScratchAcross, 0.42 * side);
      ragdollScratchAxis.addScaledVector(ragdollScratchA, -ragdollScratchAxis.dot(ragdollScratchA)).normalize();
      if (thighSpread > 0.032) {
        ragdollScratchAxis.multiplyScalar(0.07 - thighSpread)
          .addScaledVector(ragdollScratchB, (thighSpread - 0.032) / thighSpread)
          .normalize();
      }
    }
    ragdollScratchC.subVectors(toe, foot);
    ragdollScratchC.addScaledVector(ragdollScratchA, -ragdollScratchC.dot(ragdollScratchA));
    const toeLength = ragdollScratchC.length();
    if (ragdollScratchC.dot(ragdollScratchAxis) < 0.71 * toeLength) {
      ragdollScratchC.addScaledVector(ragdollScratchAxis, -toeLength).multiplyScalar(-0.16);
      toe.add(ragdollScratchC);
      foot.addScaledVector(ragdollScratchC, -0.5);
      knee.addScaledVector(ragdollScratchC, -0.18);
    }
  }
}

/** Floor height under a node, refined by a downward ray so that corpses rest on low props. The ray is cached. */
export function probeRagdollFloor(ragdoll: EnemyRagdoll, node: RagdollNode, worldX: number, worldZ: number, floor: number): number {
  const { trace: trace, tick: tick, y: originY } = ragdoll;
  const { p: position, old: previous, r: radius } = node;
  if (!trace || position.y - radius > floor + 0.37) return floor;
  if (
    node.probeTick !== tick &&
    (node.probeTick < 0 ||
      (worldX - node.wx) ** 2 + (worldZ - node.wz) ** 2 > 0.039 ** 2 ||
      Math.abs(node.base - floor) > 0.022)
  ) {
    const probeHeight = Math.min(floor + 0.41, Math.max(floor + 0.081, previous.y + radius + 0.084));
    const hit = trace(ragdollScratchA.set(worldX, originY + probeHeight, worldZ), RAGDOLL_DOWN_AXIS, probeHeight - floor + 0.055);
    node.wx = worldX;
    node.wz = worldZ;
    node.probeTick = tick;
    node.base = floor;
    node.surface = hit && hit.normal.y > 0.42 ? probeHeight - hit.distance : floor;
  }
  return Math.max(floor, Math.min(node.surface, node.lastFloor + 0.038));
}

/** Collides one node with the ground, the train, other corpses' resting nodes and world boxes. */
export function collideRagdollNode(ragdoll: EnemyRagdoll, node: RagdollNode, world: any): void {
  const { p: position, old: previous, r: radius } = node;
  if (!world) {
    position.y = Math.max(position.y, radius);
    return;
  }
  const { x: originX, y: originY, z: originZ, s: sinYaw, c: cosYaw } = ragdoll;
  let worldX = originX + cosYaw * position.x + sinYaw * position.z;
  let worldZ = originZ - sinYaw * position.x + cosYaw * position.z;
  const inDoorway = ragdoll.door && world.train?.move;
  if (inDoorway) {
    const train = world.train;
    const push =
      worldX < train.x - train.w2 + radius && Math.min(position.y, previous.y) + originY < TRAIN_FLOOR_Y - 0.01
        ? Math.min(0, train.x - train.w2 - radius - worldX)
        : trainWallPushOut(train, ragdoll.door, worldX, worldZ, radius);
    if (push) {
      worldX += push;
      previous.x += cosYaw * push;
      previous.z += sinYaw * push;
    }
    const trainFloor = trainFloorHeightAt(train, worldX - (node.sole ? 0.075 : 0));
    if (Number.isFinite(trainFloor)) {
      position.x = cosYaw * (worldX - originX) - sinYaw * (worldZ - originZ);
      position.z = sinYaw * (worldX - originX) + cosYaw * (worldZ - originZ);
      node.lastFloor = trainFloor - originY;
      position.y = Math.max(position.y, node.lastFloor + radius);
      return;
    }
  }
  let floor = world.ground(worldX, worldZ) - originY;
  const blockedByStep = inDoorway
    ? floor > previous.y - radius + 0.09 && floor > node.lastFloor + 0.06
    : floor > previous.y + radius + 0.14;
  if (!Number.isFinite(floor) || blockedByStep) {
    position.x = previous.x;
    position.z = previous.z;
    position.y = Math.max(position.y, node.lastFloor + radius);
    return;
  }
  floor = probeRagdollFloor(ragdoll, node, worldX, worldZ, floor);
  if (ragdoll.bed?.length && position.y < floor + radius + 0.51) {
    let raised = floor;
    for (const other of ragdoll.bed) {
      const otherY = other.y - originY;
      if (otherY < floor - 0.04 || otherY > floor + 0.34 || previous.y < otherY - 0.026) continue;
      const distanceSq = (worldX - other.x) ** 2 + (worldZ - other.z) ** 2;
      const reach = radius + other.r;
      if (!(distanceSq >= reach * reach)) {
        raised = Math.max(raised, otherY + Math.sqrt(reach * reach - distanceSq) - radius - 0.012);
      }
    }
    floor = Math.max(floor, Math.min(raised, floor + 0.399, node.lastFloor + 0.016));
  }
  node.lastFloor = floor;
  position.y = Math.max(position.y, floor + radius);
  const cell = world.bin?.(worldX, worldZ);
  if (cell) {
    for (const box of cell.boxes) {
      if (
        box.move === false ||
        (inDoorway && box === world.train) ||
        position.y + originY - radius >= box.maxY ||
        position.y + originY + radius <= box.minY
      )
        continue;
      const dx = worldX - box.x;
      const dz = worldZ - box.z;
      const localX = dx * box.c - dz * box.s;
      const localZ = dx * box.s + dz * box.c;
      const overlapX = box.w2 + radius - Math.abs(localX);
      const overlapZ = box.d2 + radius - Math.abs(localZ);
      if (overlapX <= 0 || overlapZ <= 0) continue;
      const overlapTop = box.maxY + radius - originY - position.y;
      const overlapBottom = position.y + originY + radius - box.minY;
      if (overlapTop < Math.min(overlapX, overlapZ, overlapBottom)) {
        position.y += overlapTop;
        node.lastFloor = position.y - radius;
        continue;
      }
      if (
        box !== world.train &&
        overlapBottom < Math.min(overlapX, overlapZ, overlapTop) &&
        box.minY - originY - floor > 2 * radius
      ) {
        position.y -= overlapBottom;
        continue;
      }
      const maxPush = box === world.train ? Infinity : 0.055;
      const pushX = overlapX < overlapZ ? (localX < 0 ? -1 : 1) * Math.min(maxPush, overlapX) : 0;
      const pushZ = overlapX < overlapZ ? 0 : (localZ < 0 ? -1 : 1) * Math.min(maxPush, overlapZ);
      worldX += pushX * box.c + pushZ * box.s;
      worldZ += pushZ * box.c - pushX * box.s;
    }
    position.x = cosYaw * (worldX - originX) - sinYaw * (worldZ - originZ);
    position.z = sinYaw * (worldX - originX) + cosYaw * (worldZ - originZ);
  }
}
/** Body capsules of living enemies that push a falling corpse: [joint A, joint B, radius, severable region]. */
export const CROWD_PUSH_CAPSULES: [string, string, number, string?][] = [
  ['head', 'head', 0.135, 'head'],
  ['armL', 'armR', 0.116],
  ['chest', 'chest', 0.207],
  ['lumbar', 'hips', 0.176],
];
for (const side of ['L', 'R'])
  CROWD_PUSH_CAPSULES.push(
    ['arm' + side, 'elbow' + side, 0.081],
    ['elbow' + side, 'wrist' + side, 0.062, 'arm' + side],
    ['wrist' + side, 'd32' + side, 0.061, 'arm' + side],
    ['thigh' + side, 'knee' + side, 0.119],
    ['knee' + side, 'foot' + side, 0.102, 'leg' + side],
  );

/** Fills `ragdoll.contacts` with the capsules of nearby living enemies; returns how many are in use. */
export function gatherRagdollCrowdContacts(ragdoll: EnemyRagdoll, enemies: any): number {
  let count = 0;
  const { x: originX, y: originY, z: originZ, s: sinYaw, c: cosYaw, contacts: contacts } = ragdoll;
  for (const { pose: pose, rig: rig } of enemies) {
    if (!pose || pose.death >= 0 || rig === ragdoll.rig) continue;
    const dx = pose.x - originX;
    const dy = pose.y - originY;
    const dz = pose.z - originZ;
    if (dx * dx + dz * dz > 2.89 || Math.abs(dy) > 1.81) continue;
    const localX = cosYaw * dx - sinYaw * dz;
    const localZ = sinYaw * dx + cosYaw * dz;
    const otherCos = Math.cos(pose.yaw);
    const otherSin = Math.sin(pose.yaw);
    const relCos = cosYaw * otherCos + sinYaw * otherSin;
    const relSin = cosYaw * otherSin - sinYaw * otherCos;
    for (const [jointA, jointB, radius, region] of CROWD_PUSH_CAPSULES) {
      if (region && isZombiePartSevered(pose, region)) continue;
      const contact = (contacts[count++] ??= { origin: new Vector3(), line: new Vector3() } as RagdollContact);
      const start = rig.p[jointA];
      const end = rig.p[jointB];
      contact.origin.set(
        localX + relCos * start.x + relSin * start.z,
        dy + start.y,
        localZ + relCos * start.z - relSin * start.x,
      );
      if (jointA === jointB) {
        const isHead = jointA === 'head';
        ragdollScratchA.set(0, 0.028, isHead ? 0.029 : 0.067)
          .multiplyScalar(rig.scale)
          .applyQuaternion(rig.q[jointA]);
        contact.origin.x += relCos * ragdollScratchA.x + relSin * ragdollScratchA.z;
        contact.origin.y += ragdollScratchA.y;
        contact.origin.z += relCos * ragdollScratchA.z - relSin * ragdollScratchA.x;
      }
      contact.line.set(
        relCos * (end.x - start.x) + relSin * (end.z - start.z),
        end.y - start.y,
        relCos * (end.z - start.z) - relSin * (end.x - start.x),
      );
      contact.inv = 1 / (contact.line.lengthSq() || 1);
      contact.radius = radius * rig.scale;
    }
  }
  return count;
}

/** Pushes ragdoll nodes out of the capsules of living enemies; fades out with time since death. */
export function pushRagdollFromCrowd(ragdoll: EnemyRagdoll, time: number): void {
  const fade = smoothstepBetween(RAGDOLL_CROWD_PUSH_SECONDS, 1.04, time);
  for (const { p: position, old: previous, r: radius, lastFloor: lastFloor } of ragdoll.nodes) {
    const lift = clampRagdollValue((position.y - lastFloor - radius) / 0.11, 0, 1);
    const strength = fade * (0.67 + 0.33 * lift);
    let depth = 0;
    for (let i = 0; i < ragdoll.count; i++) {
      const { origin: origin, line: line, inv: inverseLengthSq, radius: contactRadius } = ragdoll.contacts[i];
      const reach = radius + contactRadius - depth;
      if (reach <= 0) continue;
      ragdollScratchA.subVectors(position, origin);
      const along = clampRagdollValue(ragdollScratchA.dot(line) * inverseLengthSq, 0, 1);
      ragdollScratchA.addScaledVector(line, -along);
      const distanceSq = ragdollScratchA.lengthSq();
      if (distanceSq >= reach * reach || distanceSq < 1e-10) continue;
      const distance = Math.sqrt(distanceSq);
      depth = radius + contactRadius - distance;
      ragdollScratchB.copy(ragdollScratchA).multiplyScalar(1 / distance);
    }
    if (!depth) continue;
    const push = strength * Math.min(0.019, 0.71 * depth);
    position.addScaledVector(ragdollScratchB, push);
    previous.addScaledVector(ragdollScratchB, push * (1 - 0.67 * lift));
  }
}

/**
 * Extra sliding velocity (rig space) for a passenger killed in a train doorway while corpses already lie
 * on one side of it, so that the body does not pile up on the door sill. Undefined when it does not apply.
 */
export function doorwaySkidVelocity(sill: any, pose: any, enemies: any, impulse: any): Vector3 | undefined {
  const impact = pose.lastImpact;
  if (
    !sill ||
    !enemies ||
    !impact ||
    !pose.passenger ||
    pose.entry ||
    pose.airborne ||
    !(pose.recover > 0) ||
    impulse.heavy ||
    impulse.charged ||
    impulse.burst ||
    sill.to.x <= sill.start.x
  )
    return;
  const doorZ = (sill.door ?? sill.start).z;
  if (Math.hypot(impact.x - sill.to.x, impact.z - doorZ) > 0.24) return;
  let corpseSide = 0;
  for (const { pose: other, rig: rig } of enemies) {
    if (!other || other === pose || other.death < 0 || other.death > 4.44) continue;
    const hips = rig.p.hips;
    const otherCos = Math.cos(other.yaw);
    const otherSin = Math.sin(other.yaw);
    const dx = other.x + otherCos * hips.x + otherSin * hips.z - impact.x;
    const dz = other.z + otherCos * hips.z - otherSin * hips.x - doorZ;
    if (Math.abs(other.y + hips.y - impact.y) > 0.68 || dx * dx + dz * dz > 0.85 * 0.85) continue;
    const side = Math.sign(dz);
    if (corpseSide && corpseSide !== side) return;
    corpseSide = side;
  }
  if (impact.dir.z * corpseSide > -0.5) return;
  const entrySpeed = (sill.to.x - sill.start.x) / sill.duration;
  const slide = clampRagdollValue(impact.dir.z * entrySpeed, -1.75, 1.75);
  const yaw = impact.yaw ?? pose.yaw ?? 0;
  const cosYaw = Math.cos(yaw);
  const sinYaw = Math.sin(yaw);
  return new Vector3(0.1 * cosYaw - sinYaw * slide, 0, 0.1 * sinYaw + cosYaw * slide);
}

/**
 * Verlet ragdoll of a dead enemy, stepped at a fixed 90 Hz from the time of death so that it is
 * deterministic. Drives the rig's joint positions and orientations (`rig.p`, `rig.q`).
 */
export class EnemyRagdoll {
  declare x: number;
  declare y: number;
  declare z: number;
  declare s: number;
  declare c: number;
  declare tick: number;
  declare crushed: boolean;
  declare door: any;
  declare until: number;
  declare sleepAfter: number;
  declare sleeping: boolean;
  declare rig: any;
  declare nodes: RagdollNode[];
  declare contacts: RagdollContact[];
  declare count: number;
  declare links: RagdollLink[];
  declare knees: RagdollKnee[];
  declare targets: { name: string; target: Vector3; dir: Vector3 }[];
  declare orient: { name: string; points: OrientationPoints; local: Quaternion }[];
  declare carry: { name: string; parent: string; finger: any; local: Quaternion; off: Vector3 }[];
  declare planted: { p: Vector3; duration: number; wx: number; wz: number }[];
  declare current: Record<string, RagdollNode>;
  declare skid: boolean;
  declare headless: boolean;
  declare detached: any;
  declare swept: number;
  declare trace: any;
  declare railZ: number | null;
  declare bed: any[];

  constructor(rig: any, pose: any, motion: any = null, blastOrigin: any = null, enemies: any = null) {
    if (rig.state.time === undefined) poseZombieRig(rig, pose);
    this.x = pose.lastImpact?.x ?? pose.x;
    this.y = pose.lastImpact?.y ?? pose.y;
    this.z = pose.lastImpact?.z ?? pose.z;
    this.tick = 0;
    this.crushed = pose.lastImpact?.weapon === 'train';
    this.door = resolveTrainEntryDoor(pose);
    this.until = pose.airborne ? 3.45 : 2.6;
    this.sleepAfter = pose.airborne ? 2.61 : 1.56;
    this.sleeping = false;
    this.rig = rig;
    this.nodes = [];
    this.contacts = [];
    this.count = 0;
    this.links = [];
    this.knees = [];
    this.targets = [];
    this.orient = [];
    this.carry = [];
    this.planted = [];
    this.current = {};
    const { p: jointPositions, q: jointRotations, scale: scale, brute: brute } = rig;
    const impulse = new RagdollDeathImpulse(rig, pose, motion, blastOrigin);
    const skidVelocity = doorwaySkidVelocity(motion?.sill, pose, enemies, impulse);
    if (skidVelocity) this.door = resolveTrainEntryDoor({ entry: motion.sill });
    this.skid = !!skidVelocity;
    const cosYaw = Math.cos(pose.yaw || 0);
    const sinYaw = Math.sin(pose.yaw || 0);
    // A node sits on a joint, or at `offset` from the joint `anchor` when one is given.
    const addNode = (name: string, mass: number, radius: number, anchor?: string, offset?: Vector3): void => {
      const point: Vector3 = anchor
        ? offset!.multiplyScalar(scale).applyQuaternion(jointRotations[anchor]).add(jointPositions[anchor])
        : jointPositions[name];
      impulse.apply(name, point, ragdollScratchA);
      if (skidVelocity) {
        const share =
          name.startsWith('foot') || name.startsWith('toe')
            ? 0.8
            : name.startsWith('knee')
              ? 0.88
              : name === 'hips' || name.startsWith('thigh')
                ? 0.96
                : 1;
        ragdollScratchA.addScaledVector(skidVelocity, share).clampLength(0, 8.35);
      }
      const previous = point.clone().addScaledVector(ragdollScratchA, -RAGDOLL_TICK_SECONDS);
      const node = {
        p: point,
        old: previous,
        mobility: 1 / mass,
        r: radius * scale,
        lastFloor: 0,
        probeTick: -1,
        bounce: mass < 2.1 ? 0.168 : 0.078,
        drag: name.startsWith('palm') || name.startsWith('wrist') ? 0.22 : 1,
      } as RagdollNode;
      if (!pose.airborne && (name.startsWith('foot') || name.startsWith('toe')) && point.y - node.r < 0.132) {
        node.sole = this.skid;
        const duration = impulse.support(name.slice(-1)) * (skidVelocity ? 0.1 : 1);
        if (duration > 0) {
          this.planted.push({
            p: point,
            duration: duration,
            wx: pose.x + cosYaw * point.x + sinYaw * point.z,
            wz: pose.z - sinYaw * point.x + cosYaw * point.z,
          });
        }
      }
      this.nodes.push(node);
      this.current[name] = node;
    };
    const pointOf = (name: string): Vector3 => this.current[name].p;
    // Link whose limits are fractions of the current distance.
    const linkRest = (nameA: string, nameB: string, stiffness = 1, loFactor = 1, hiFactor = loFactor): void => {
      const a = this.current[nameA];
      const b = this.current[nameB];
      const rest = a.p.distanceTo(b.p);
      this.links.push({ a: a, b: b, k: stiffness, lo: loFactor * rest, hi: hiFactor * rest });
    };
    // Link whose limits are absolute lengths (for a rig of scale 1).
    const linkRange = (nameA: string, nameB: string, lo: number, hi: number, stiffness = 1): void => {
      this.links.push({ a: this.current[nameA], b: this.current[nameB], lo: scale * lo, hi: scale * hi, k: stiffness });
    };
    const linkAll = (names: string[], stiffness = 1): void => {
      for (let i = 0; i < names.length; i++) {
        for (let j = i + 1; j < names.length; j++) linkRest(names[i], names[j], stiffness);
      }
    };
    const followFrame = (bone: string, from: string, to: string, upFrom: string, upTo: string): void => {
      const points: OrientationPoints = [pointOf(from), pointOf(to), pointOf(upFrom), pointOf(upTo)];
      const local = quaternionFromRagdollFrame(new Quaternion(), ...points)
        .invert()
        .multiply(jointRotations[bone]);
      this.orient.push({ name: bone, points: points, local: local });
    };
    const aimAt = (bone: string, targetName: string): void => {
      const dir = pointOf(targetName)
        .clone()
        .sub(jointPositions[bone])
        .normalize()
        .applyQuaternion(ragdollScratchQuaternion.copy(jointRotations[bone]).invert());
      this.targets.push({ name: bone, target: pointOf(targetName), dir: dir });
    };
    const carryBone = (name: string, parent: string, finger: any = null): void => {
      const parentInverse = jointRotations[parent].clone().invert();
      this.carry.push({
        name: name,
        parent: parent,
        finger: finger,
        local: jointRotations[name].clone().premultiply(parentInverse),
        off: jointPositions[name].clone().sub(jointPositions[parent]).applyQuaternion(parentInverse),
      });
    };
    addNode('hips', 5, brute ? 0.172 : 0.141);
    addNode('lumbar', 5, brute ? 0.168 : 0.126);
    addNode('chest', 6, brute ? 0.137 : 0.122);
    addNode('sternum', 4, brute ? 0.158 : 0.12, 'chest', new Vector3(0, 0.042, brute ? 0.108 : 0.09));
    addNode('neck', 2, 0.072);
    addNode('head', 2, 0.097);
    addNode('crown', 2, 0.105, 'head', new Vector3(0, 0.059, 0.011));
    addNode('nose', 1, 0.061, 'head', new Vector3(0, 0.005, 0.084));
    for (const { arm: arm, leg: leg, sign: sign, side: side } of rig.sides) {
      addNode(leg.name, 2.4, brute ? 0.14 : 0.118);
      addNode(leg.joint, 2, brute ? 0.095 : 0.087);
      addNode(leg.end, 1.3, brute ? 0.099 : 0.085);
      addNode('toe' + side, 0.9, brute ? 0.068 : 0.061, leg.end, new Vector3(0, -0.023, 0.144));
      addNode(arm.name, 2.3, brute ? 0.123 : 0.092);
      addNode(arm.joint, 1.5, brute ? 0.084 : 0.072);
      addNode(arm.end, 1, brute ? 0.054 : 0.047);
      addNode('palm' + side, 0.66, brute ? 0.076 : 0.065, arm.end, new Vector3(sign * 0.047, -0.067, 0.105));
    }
    linkAll(['hips', 'thighL', 'thighR', 'lumbar']);
    linkAll(['chest', 'sternum', 'neck', 'armL', 'armR']);
    linkAll(['head', 'nose', 'crown']);
    linkRest('chest', 'lumbar');
    linkRest('chest', 'hips', 0.53, 0.91, 1.03);
    linkRest('neck', 'lumbar', 0.5, 0.87, 1.04);
    linkRest('head', 'neck', 0.99);
    linkRest('crown', 'neck', 0.79, 0.93, 1.08);
    linkRest('nose', 'neck', 0.57, 0.81, 1.15);
    linkRest('nose', 'sternum', 0.59, 0.78, 1.16);
    for (const { arm: arm, leg: leg, side: side, sign: sign, shoulder: shoulder, fingers: fingers } of rig.sides) {
      linkRest(leg.name, arm.name, 0.41, 0.83, 1.07);
      linkRest(leg.name, 'chest', 0.46, 0.86, 1.07);
      linkRest('lumbar', arm.name, 0.54, 0.87, 1.05);
      linkRest('lumbar', leg.joint, 0.54, 0.64, 1.03);
      linkRest(leg.name, leg.joint);
      linkRest(leg.joint, leg.end);
      linkRange(leg.name, leg.end, 0.445, 0.9, 0.53);
      linkRange('head', leg.end, 0.83, 1.87, 0.42);
      linkRange('head', leg.joint, 0.52, 1.31, 0.47);
      linkRange('chest', leg.end, 0.68, 1.43, 0.26);
      const toe = pointOf('toe' + side);
      const foot = pointOf(leg.end);
      const knee = pointOf(leg.joint);
      this.knees.push({ hip: pointOf(leg.name), knee: knee, foot: foot, toe: toe, side: sign });
      linkRest(leg.end, 'toe' + side);
      const shinLength = foot.distanceTo(knee);
      const footLength = foot.distanceTo(toe);
      // Knee-to-toe distance for a given cosine of the ankle angle.
      const kneeToToe = (ankleCos: number): number =>
        Math.sqrt(shinLength * shinLength + footLength * footLength - 2 * shinLength * footLength * ankleCos) / scale;
      linkRange(leg.joint, 'toe' + side, kneeToToe(0.45), kneeToToe(-0.74), 0.81);
      linkRest('head', arm.name, 0.36, 0.83, 1.14);
      linkRest('nose', arm.name, 0.35, 0.82, 1.23);
      linkRest(arm.name, arm.joint);
      linkRest(arm.joint, arm.end);
      linkRange(arm.name, arm.end, 0.155, 0.78, 0.7);
      linkRest(arm.end, 'palm' + side);
      linkRest(arm.joint, 'palm' + side, 0.52, 0.86, 1.09);
      linkRange(arm.joint, 'sternum', 0.248, 0.57, 0.72);
      linkRange(arm.end, 'sternum', 0.266, 0.88, 0.68);
      linkRange(arm.end, 'hips', 0.247, 1.16, 0.65);
      linkRange('palm' + side, 'hips', 0.227, 1.34, 0.62);
      linkRange('palm' + side, 'sternum', 0.27, 1.09, 0.6);
      aimAt(leg.name, leg.joint);
      followFrame(leg.joint, leg.joint, leg.end, leg.end, 'toe' + side);
      followFrame(leg.end, leg.end, 'toe' + side, leg.end, leg.joint);
      aimAt(arm.name, arm.joint);
      aimAt(arm.joint, arm.end);
      aimAt(arm.end, 'palm' + side);
      carryBone(shoulder, 'chest');
      for (const finger of fingers) carryBone(finger.key, finger.parent, finger);
    }
    const stance = clampRagdollValue(pointOf('footL').distanceTo(pointOf('footR')) / scale, 0.68, 0.94);
    linkRange('wristL', 'wristR', 0.108, 1.96, 0.57);
    linkRange('palmL', 'palmR', 0.135, 2.19, 0.61);
    linkRange('kneeL', 'kneeR', 0.18, 0.56, 0.45);
    linkRange('footL', 'footR', 0.126, stance, 0.53);
    linkRange('toeL', 'toeR', 0.141, stance + 0.11, 0.41);
    linkRange('neck', 'hips', 0.493, 0.625, 0.74);
    linkRange('head', 'hips', 0.556, 0.78, 0.7);
    linkRange('crown', 'sternum', 0.21, 0.36, 0.83);
    linkRange('crown', 'chest', 0.285, 0.414, 0.79);
    linkRange('armL', 'thighR', 0.464, 0.676, 0.62);
    linkRange('armR', 'thighL', 0.464, 0.676, 0.62);
    followFrame('hips', 'hips', 'lumbar', 'thighR', 'thighL');
    followFrame('chest', 'chest', 'neck', 'armR', 'armL');
    followFrame('head', 'head', 'crown', 'head', 'nose');
    aimAt('lumbar', 'chest');
    aimAt('neck', 'head');
    carryBone('jaw', 'head');
    if (pose.tear?.prior) this.releasePart(pose.tear.prior.sever);
    if (pose.sever) this.releasePart(pose.sever);
  }

  /** Removes the nodes and constraints of a severed head, forearm or lower leg. */
  releasePart(region: string): void {
    const side = region.slice(-1);
    const isHead = region === 'head';
    const isLeg = region.startsWith('leg');
    if (isHead) this.headless = true;
    const stump = this.current[isHead ? 'head' : (isLeg ? 'knee' : 'elbow') + side];
    stump.r *= isHead ? 0.56 : 0.86;
    stump.mobility *= isHead ? 3.1 : 1.24;
    const removedNames = isHead ? ['crown', 'nose'] : isLeg ? ['foot' + side, 'toe' + side] : ['wrist' + side, 'palm' + side];
    const [removedA, removedB] = removedNames.map((name) => this.current[name]);
    const keepsNode = (node: RagdollNode): boolean => node !== removedA && node !== removedB;
    const keepsPoint = (point: Vector3): boolean => point !== removedA.p && point !== removedB.p;
    this.nodes = this.nodes.filter(keepsNode);
    if (isLeg) this.knees = this.knees.filter((knee) => keepsPoint(knee.foot));
    this.links = this.links.filter((link) =>
      !keepsNode(link.a) || !keepsNode(link.b)
        ? false
        : isHead && (link.a === stump || link.b === stump)
          ? link.a === this.current.neck || link.b === this.current.neck
          : true,
    );
    this.planted = this.planted.filter((plant) => keepsPoint(plant.p));
    this.targets = this.targets.filter((aim) => keepsPoint(aim.target));
    this.orient = this.orient.filter((frame) => frame.points.every(keepsPoint));
    this.sleeping = false;
  }

  /** Tests a shot against the corpse; on a hit queues a `hit` event, may sever a part, and kicks the nodes. */
  strike(pose: any, shot: any, events: any, isBlocked: any, world: any): any {
    if (pose.death < 0 || pose.death > 4.35 || shot.time <= pose.lastImpact?.time) return null;
    const { x: originX, y: originY, z: originZ, s: sinYaw, c: cosYaw, current: current, rig: rig } = this;
    const { origin: origin, dir: dir, weapon: weapon, time: time } = shot;
    ragdollScratchA.set(
      cosYaw * (origin.x - originX) - sinYaw * (origin.z - originZ),
      origin.y - originY,
      sinYaw * (origin.x - originX) + cosYaw * (origin.z - originZ),
    );
    ragdollScratchB.set(cosYaw * dir.x - sinYaw * dir.z, dir.y, sinYaw * dir.x + cosYaw * dir.z);
    let distance = 26;
    let hitZone: string | null = null;
    let hitRegion: string | null = null;
    for (const [zone, nodeA, nodeB, baseRadius] of CORPSE_HIT_CAPSULES) {
      const region =
        zone === 'head'
          ? 'head'
          : zone === 'arm' && nodeA.startsWith('elbow')
            ? 'arm' + nodeA.slice(-1)
            : zone === 'leg' && nodeA.startsWith('knee')
              ? 'leg' + nodeA.slice(-1)
              : null;
      if (region && (region === this.detached || isZombiePartSevered(pose, region))) continue;
      const armorPadding = pose.armor?.[zone] > 0 ? (zone === 'head' ? 0.044 : 0.052) : 0;
      const radius = (baseRadius * (rig.brute ? 1.09 : 1) + armorPadding) * rig.scale;
      const hitDistance = rayCapsuleDistance(ragdollScratchA, ragdollScratchB, { a: current[nodeA].p, b: current[nodeB].p, radius: radius });
      if (hitDistance < distance) {
        distance = hitDistance;
        hitZone = zone;
        hitRegion = region;
      }
    }
    if (!hitZone || traceMovingTrain(world, shot, distance, this.door) || isBlocked?.(origin, dir, distance)) return null;
    for (const event of events)
      if (
        event.type === 'hit' &&
        event.time === time &&
        (event.id === pose.id || ragdollScratchC.copy(origin).distanceToSquared(event.pos) <= distance ** 2)
      )
        return null;
    const hitPoint = new Vector3().copy(origin).addScaledVector(dir, distance);
    const hit: any = {
      type: 'hit',
      id: pose.id,
      time: time,
      zone: hitZone,
      weapon: weapon,
      pos: hitPoint,
      dir: dir,
      head: hitZone === 'head',
      count: 2,
    };
    const powerful = weapon === 'marksman' || (weapon === 'shotgun' && distance < 7);
    if (pose.armor?.[hitZone] > 0) {
      hit.armor = 'blocked';
      hit.damage = powerful ? 87 : 31;
    } else if (powerful && hitRegion && !this.detached && (!pose.sever || hitRegion === 'head')) {
      hit.sever = this.detached = hitRegion;
      this.releasePart(hitRegion);
      hit.force = weapon === 'shotgun' ? 167 : 207;
    }
    queueCorpseHit(shot, hit);
    ragdollScratchA.addScaledVector(ragdollScratchB, distance);
    const kick = (weapon === 'shotgun' ? 5.84 : 3.19) * (rig.brute ? 0.76 : 1);
    for (const { p: position, old: previous, mobility: mobility } of this.nodes) {
      const falloff = Math.exp(-position.distanceToSquared(ragdollScratchA) / (0.083 * rig.scale ** 2));
      const speed = kick * falloff * (0.58 + Math.min(0.73, mobility));
      previous.addScaledVector(ragdollScratchB, -RAGDOLL_TICK_SECONDS * speed);
    }
    if (this.sleeping || this.tick >= Math.round(this.until * RAGDOLL_TICK_RATE)) {
      this.tick = Math.max(this.tick, Math.floor(pose.death * RAGDOLL_TICK_RATE) - 1);
    }
    this.sleeping = false;
    this.sleepAfter = pose.death + 0.64;
    this.until = Math.max(this.until, pose.death + 0.81);
    return hit;
  }

  /** Lets the front of the moving train push the corpse along the track. */
  sweep(train: any, advance: number, remainingTicks: number): void {
    const { x: originX, y: originY, z: originZ, s: sinYaw, c: cosYaw } = this;
    let overlap = 0;
    for (const { p: position, r: radius } of this.nodes) {
      if (
        Math.abs(originX + cosYaw * position.x + sinYaw * position.z - train.x) >= train.w2 + radius ||
        originY + position.y + radius <= train.minY ||
        originY + position.y - radius >= train.maxY
      )
        continue;
      const depth = train.z + train.d2 + radius - (originZ - sinYaw * position.x + cosYaw * position.z);
      if (depth > overlap && depth < 1.1 + advance) overlap = depth;
    }
    if (overlap <= 0) return;
    const hips = this.current.hips.p;
    const throwSide =
      this.swept ||
      (originY + hips.y < train.minY + 0.32 || originX + cosYaw * hips.x + sinYaw * hips.z < train.x ? -1 : 1);
    const nudge = Math.min(0.057, (advance * 0.19) / Math.max(1, remainingTicks));
    ragdollScratchA.set(-sinYaw * overlap, 0, cosYaw * overlap);
    for (const { p: position, old: previous } of this.nodes) {
      position.add(ragdollScratchA);
      previous.add(ragdollScratchA);
      const sideSpeed = throwSide * (cosYaw * (position.x - previous.x) + sinYaw * (position.z - previous.z));
      const boost = throwSide * Math.max(0, nudge - sideSpeed);
      previous.x -= cosYaw * boost;
      previous.z -= sinYaw * boost;
      if (!this.swept) previous.y -= nudge * 0.34;
    }
    if (!remainingTicks) for (const { name: name } of this.carry) this.rig.p[name].add(ragdollScratchA);
    this.swept = throwSide;
  }

  /** One fixed 1/90 s simulation tick. */
  step(world: any): void {
    const time = this.tick * RAGDOLL_TICK_SECONDS;
    const { brute: brute, scale: scale } = this.rig;
    if (this.door?.inside != null && world?.train?.move) {
      const doorSide = this.door.side;
      const keepSign = doorSide * (this.door.inside ? -1 : 1);
      const wallX = world.train.x + doorSide * TRAIN_COACH_INNER_HALF_WIDTH;
      let overlap = 0;
      for (const { p: position, r: radius } of this.nodes) {
        const worldX = this.x + this.c * position.x + this.s * position.z;
        overlap = Math.max(overlap, radius + 0.07 - keepSign * (worldX - wallX));
      }
      if (overlap > 0) {
        const push = keepSign * Math.min(0.015, overlap * 0.32);
        ragdollScratchA.set(this.c * push, 0, this.s * push);
        for (const { p: position, old: previous } of this.nodes) {
          position.add(ragdollScratchA);
          previous.add(ragdollScratchA);
        }
      }
    }
    const lumbarRotation = this.rig.q.lumbar;
    const bend = Math.max(0, 2 * (lumbarRotation.w * lumbarRotation.x - lumbarRotation.y * lumbarRotation.z));
    this.current.lumbar.r = scale * (brute ? 0.168 + 0.061 * bend : 0.126 + 0.038 * bend);
    this.current.hips.r = scale * (brute ? 0.172 + 0.03 * bend : 0.141 + 0.009 * bend);
    for (const node of this.nodes) {
      const { p: position, old: previous } = node;
      ragdollScratchA.subVectors(position, previous).multiplyScalar(0.993);
      ragdollScratchA.y -= RAGDOLL_GRAVITY_PER_TICK;
      node.vertical = ragdollScratchA.y;
      previous.copy(position);
      position.add(ragdollScratchA);
    }
    for (const { p: position, duration: duration, wx: worldX, wz: worldZ } of this.planted) {
      if (this.swept || time >= duration) continue;
      const hold = smoothstepBetween(duration, 0.18 * duration, time);
      position.x += hold * (this.c * (worldX - this.x) - this.s * (worldZ - this.z) - position.x);
      position.z += hold * (this.s * (worldX - this.x) + this.c * (worldZ - this.z) - position.z);
    }
    for (let pass = 0; pass < 7; pass++) {
      for (const link of this.links) relaxRagdollLink(link);
      if (pass !== 6) limitRagdollTorsoAndKnees(this);
      if (this.count && (pass === 0 || pass === 3 || pass === 5)) pushRagdollFromCrowd(this, time);
      if (pass === 2 || pass === 5) limitRagdollHead(this);
      if (pass === 2 || pass === 6) for (const node of this.nodes) collideRagdollNode(this, node, world);
    }
    let motionSq = 0;
    let grounded = 0;
    for (const {
      p: position,
      old: previous,
      r: radius,
      lastFloor: lastFloor,
      vertical: vertical,
      bounce: bounce,
      drag: drag,
    } of this.nodes) {
      if (position.y - lastFloor <= radius + 5e-4) {
        grounded++;
        const friction = this.tick < RAGDOLL_TICK_RATE * 0.55 ? 0.088 : 0.25 * drag;
        previous.y = position.y + (vertical < -0.012 ? vertical * bounce : 0);
        previous.x += (position.x - previous.x) * friction;
        previous.z += (position.z - previous.z) * friction;
        if (this.skid && time < 0.23) {
          const restore =
            ((this.c * (position.z - previous.z) - this.s * (position.x - previous.x)) * 0.6799999999999999 * friction) /
            (1 - friction);
          previous.x += this.s * restore;
          previous.z -= this.c * restore;
        }
      }
      ragdollScratchA.subVectors(position, previous);
      motionSq += ragdollScratchA.lengthSq();
      if (ragdollScratchA.lengthSq() > 0.0049) previous.copy(position).addScaledVector(ragdollScratchA.normalize(), -0.07);
    }
    if (time > this.sleepAfter && grounded >= 4 && motionSq < this.nodes.length * 1e-6) this.sleeping = true;
    const { q: rotations, p: positions } = this.rig;
    for (const { name: name, points: points, local: local } of this.orient) {
      quaternionFromRagdollFrame(rotations[name], ...points).multiply(local);
    }
    rotations.lumbar.copy(rotations.hips).slerp(rotations.chest, 0.52);
    rotations.neck.copy(rotations.chest).slerp(rotations.head, 0.44);
    for (const { name: name, target: target, dir: dir } of this.targets) {
      ragdollScratchA.copy(dir).applyQuaternion(rotations[name]);
      ragdollScratchB.subVectors(target, positions[name]).normalize();
      rotations[name].premultiply(ragdollScratchQuaternion.setFromUnitVectors(ragdollScratchA, ragdollScratchB)).normalize();
    }
    const fingerCurl = 0.33 * Math.sin(16 * time) * Math.exp(-5 * time) - 0.19 * smoothstepBetween(0.16, 0.88, time);
    const jawDrop = 0.107 * smoothstepBetween(0.061, 0.48, time) + 0.082 * Math.sin(32 * time) * Math.exp(-5 * time);
    for (const { name: name, parent: parent, off: offset, local: local, finger: finger } of this.carry) {
      positions[name].copy(offset).applyQuaternion(rotations[parent]).add(positions[parent]);
      rotations[name].copy(rotations[parent]).multiply(local);
      if (finger) rotations[name].multiply(ragdollScratchQuaternion.setFromAxisAngle(finger.axis, fingerCurl * finger.gain));
      else if (name === 'jaw') rotations[name].multiply(ragdollScratchQuaternion.setFromAxisAngle(RAGDOLL_JAW_AXIS, jawDrop));
    }
    this.tick++;
  }

  get atRest(): boolean {
    return this.sleeping || this.tick >= Math.round(this.until * RAGDOLL_TICK_RATE);
  }

  /**
   * Follows the corpse origin, reacts to the train, then steps the simulation up to the time since death.
   * Returns how far the mesh should sink into the floor once the corpse fades out.
   */
  update(pose: any, world: any, trace: any, enemies: any, bed: any): number {
    this.trace = trace;
    enemyPoseSolverByBody.set(pose, this);
    this.s = Math.sin(pose.yaw);
    this.c = Math.cos(pose.yaw);
    const train = world?.train;
    let railShift = 0;
    if (this.door && train?.move) {
      if (this.door.inside == null && (train.closing || (this.railZ != null && this.railZ !== train.z))) {
        const hips = this.current.hips.p;
        const onTrack =
          this.door.side < 0 && this.nodes.some(({ p: position }) => position.y + this.y < TRAIN_FLOOR_Y - 0.01);
        this.door.inside = !onTrack && Math.abs(this.x + this.c * hips.x + this.s * hips.z - train.x) < train.w2;
        if (
          this.nodes.some(({ p: position, r: radius }) =>
            trainWallPushOut(
              train,
              this.door,
              this.x + this.c * position.x + this.s * position.z,
              this.z - this.s * position.x + this.c * position.z,
              radius,
            ),
          )
        ) {
          if (this.sleeping || this.tick >= Math.round(this.until * RAGDOLL_TICK_RATE)) {
            this.tick = Math.max(this.tick, Math.floor(pose.death * RAGDOLL_TICK_RATE) - 1);
          }
          this.sleeping = false;
          this.sleepAfter = Math.max(this.sleepAfter, pose.death + 0.72);
          this.until = Math.max(this.until, pose.death + 1.18);
        }
      }
      if (this.door.inside && this.railZ != null) {
        railShift = train.z - this.railZ;
        for (const plant of this.planted) plant.wz += railShift;
      }
    }
    const dx = this.x - pose.x;
    const dy = this.y - pose.y;
    const dz = this.z - pose.z + railShift;
    if (dx || dy || dz) {
      ragdollScratchA.set(this.c * dx - this.s * dz, dy, this.s * dx + this.c * dz);
      for (const node of this.nodes) {
        node.p.add(ragdollScratchA);
        node.old.add(ragdollScratchA);
        node.lastFloor += dy;
        if (node.probeTick >= 0) {
          node.base += dy;
          node.surface += dy;
        }
      }
      for (const { name: name } of this.carry) this.rig.p[name].add(ragdollScratchA);
    }
    this.x = pose.x;
    this.y = pose.y;
    this.z = pose.z;
    if (!this.door && train?.move && (this.sleeping || this.tick >= Math.round(this.until * RAGDOLL_TICK_RATE))) {
      const hips = this.current.hips.p;
      const hipsX = this.x + this.c * hips.x + this.s * hips.z;
      const hipsZ = this.z - this.s * hips.x + this.c * hips.z;
      if (isSweptByMovingTrain(train, this.railZ, hipsX, this.y + hips.y, hipsZ, 1.28)) {
        this.tick = Math.max(this.tick, Math.round(pose.death * RAGDOLL_TICK_RATE) - 1);
        this.until = Math.max(this.until, pose.death + 1.46);
        this.sleepAfter = pose.death + 0.84;
        this.sleeping = false;
      }
    }
    const targetTick = Math.round(Math.min(this.until, pose.death) * RAGDOLL_TICK_RATE);
    if (!this.door && train?.move && !this.sleeping) {
      const trainAdvance = this.railZ == null ? (this.crushed ? 0.32 : 0) : train.z - this.railZ;
      if (trainAdvance > 0) this.sweep(train, trainAdvance, Math.max(0, targetTick - this.tick));
    }
    this.count =
      enemies && !this.sleeping && !this.swept && !this.crushed && pose.death < RAGDOLL_CROWD_PUSH_SECONDS && this.tick < targetTick
        ? gatherRagdollCrowdContacts(this, enemies)
        : 0;
    if (!this.sleeping && this.tick < targetTick && bed) {
      const nearby = (this.bed ??= []);
      nearby.length = 0;
      const hips = this.current.hips.p;
      const hipsX = this.x + this.c * hips.x + this.s * hips.z;
      const hipsZ = this.z - this.s * hips.x + this.c * hips.z;
      for (const other of bed) {
        if ((hipsX - other.x) ** 2 + (hipsZ - other.z) ** 2 < 2.35 ** 2) nearby.push(other);
      }
    }
    while (!this.sleeping && this.tick < targetTick) this.step(world);
    this.railZ = train?.move ? train.z : null;
    return bed ? 0 : smoothstepBetween(4.44, 5, pose.death) * 0.57 * this.rig.scale;
  }
}
