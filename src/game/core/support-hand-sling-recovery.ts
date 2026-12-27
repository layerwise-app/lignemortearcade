import { Bone, BufferAttribute, CatmullRomCurve3, Matrix4, Quaternion, SkinnedMesh, Skeleton, Vector3 } from 'three';
import { smoothstepRange } from './weapon-viewmodel-pose';
import { createFingerCurlMorph, createPivotRotator, createTriggerFingerBlend } from './signal-flare-finger-morphs';
import { HAND_PALM_ANCHOR, MAGAZINE_GRIP_POSE, createGloveGripMorph, placeHandAtPalm } from './viewmodel-loader-glove-morph';

/** Window pulse: rises over [riseStart, riseEnd], falls again over [fallStart, fallEnd]. */
export const smoothWindowPulse = (value: number, riseStart: number, riseEnd: number, fallStart: number, fallEnd: number): number =>
  smoothstepRange(value, riseStart, riseEnd) * (1 - smoothstepRange(value, fallStart, fallEnd));
export const FINGER_STRAIGHTEN_AMOUNTS = [1.11, 0.989, 0.706, 0.512];
export const FINGER_STRAIGHTEN_CURL_X = [0.171, 0.249, 0.142, -0.107];
export const FINGER_STRAIGHTEN_CURL_Z = [0.287, 0.077, -0.091, -0.333];

/** Collects the palm, thumb and four digits of one support hand (rifle grip or shotgun pump) and builds their posers. */
export function createSupportHandFingerRig(models: any, pump: boolean) {
  const palm = pump ? models.pumpPalm : models.support.children[0];
  const thumb = pump ? models.pumpThumb : models.thumb;
  const curl: any[] = [];
  const straightenFingers: any[] = [];
  const parts: any[] = [palm, thumb];
  for (let finger = 0; finger < 4; finger++) {
    const digit = models[(pump ? 'pumpDigit' : 'digit') + finger];
    const knuckleZ = [-0.03225, -0.01065, 0.01043, 0.03023][finger];
    parts.push(digit);
    curl.push(createPivotRotator(digit, -0.021, pump ? -0.035 : -0.027, knuckleZ));
    straightenFingers.push(createFingerCurlMorph(digit, pump));
  }
  models.support.add(...parts);
  const openThumb = createPivotRotator(thumb, -0.055, -0.027, pump ? 0.062 : 0.061);
  return {
    curl,
    straightenFingers,
    openThumb,
    contact: createGloveGripMorph(models, parts, pump),
    show(visible: boolean) {
      for (const part of parts) part.visible = visible;
    },
  };
}

/** Builds the per-frame animator for the support hand fingers, trigger finger, bolt catch and magazine tape. */
export function createSupportHandFingerAnimator(models: any) {
  const { index: triggerFinger, rCatch: boltCatch, rMag: magazine, rTop: topRound } = models;
  const gripHand = createSupportHandFingerRig(models, false);
  const pumpHand = createSupportHandFingerRig(models, true);
  const restTriggerFinger = createTriggerFingerBlend(triggerFinger, models.indexRest);
  const pressTriggerFinger = createPivotRotator(triggerFinger, 0.031, -0.04, 0.005);
  const turnBoltCatch = createPivotRotator(boltCatch, -0.02152, -0.0145, -0.033);
  const magazineTapes = [models.rTape0, models.rTape1, models.rTape2, models.rTape3];
  magazine.add(topRound, ...magazineTapes);
  let tapeIndex = 0;
  let previousReload = 0;
  let previousTime = 0;
  return (state: any, pump: boolean) => {
    gripHand.show(!pump);
    pumpHand.show(pump);
    const { curl, straightenFingers, openThumb, contact } = pump ? pumpHand : gripHand;
    const supportData = models.support.userData;
    const { grasp = 0, spread = 0, opposition = 0, restore } = supportData;
    const storeBlended = (key: string, value: number) =>
      (supportData[key] = restore ? value + (restore[key] - value) * restore.weight : value);
    const reload = state.reload ?? 0;
    const shotAge = state.shotAge ?? 99;
    const time = state.time ?? 0;
    const releasePulse = pump
      ? smoothWindowPulse(state.reloadAge ?? 0, 0, 0.053, 0.092, 0.146)
      : smoothWindowPulse(reload, 0.019, 0.053, 0.127, 0.188);
    const seatPulse = pump
      ? state.reloadLast
        ? smoothWindowPulse(reload, 0.83, 0.88, 0.94, 0.998)
        : 0
      : state.reloadEmpty
        ? smoothWindowPulse(reload, 0.718, 0.766, 0.968, 0.996)
        : smoothWindowPulse(reload, 0.718, 0.766, 0.921, 0.965);
    const catchPress = !pump && state.reloadEmpty ? smoothWindowPulse(reload, 0.762, 0.802, 0.859, 0.928) : 0;
    const throwProgress = state.throw ?? 0;
    const throwPinch = smoothWindowPulse(throwProgress, 0.127, 0.211, 0.32, 0.373);
    const throwOpen = smoothWindowPulse(throwProgress, 0, 0.041, 0.092, 0.168) + smoothWindowPulse(throwProgress, 0.319, 0.446, 0.842, 0.998);
    const throwStraighten = smoothWindowPulse(throwProgress, 0.327, 0.489, 0.644, 0.855);
    const emptyTug = !pump && state.reloadEmpty ? smoothWindowPulse(reload, 0.268, 0.309, 0.364, 0.416) : 0;
    const restoreArc = restore ? Math.sqrt(4 * restore.weight * (1 - restore.weight)) : 0;
    const open = Math.max(
      storeBlended('open', Math.max(releasePulse, seatPulse, 1.34 * throwOpen, emptyTug) * (1 - grasp)),
      Math.min(1.26, 2.46 * restoreArc) * (1 - grasp),
    );
    const throwSettle = pump ? 0 : smoothWindowPulse(throwProgress, 0.905, 0.958, 0.975, 0.999);
    const smgThumbShift = state.weapon === 'smg' ? 0.025 * throwSettle : 0;
    for (let finger = 0; finger < curl.length; finger++) {
      const fingerOpen = open + (1.5 - finger) * 0.19 * open * Math.max(0, 1 - open);
      const fan = fingerOpen * (finger - 1.5);
      const straighten = throwStraighten + (1.5 - finger) * 0.37 * throwStraighten * (1 - throwStraighten);
      straightenFingers[finger](straighten * FINGER_STRAIGHTEN_AMOUNTS[finger]);
      curl[finger](
        -(0.64 - 0.061 * finger) * fingerOpen + 0.115 * throwPinch + FINGER_STRAIGHTEN_CURL_X[finger] * straighten - 0.078 * throwSettle,
        -0.072 * fan,
        FINGER_STRAIGHTEN_CURL_Z[finger] * straighten + 0.011 * fan,
      );
    }
    const reach = storeBlended('reach', (releasePulse + seatPulse * (1 - catchPress) + throwOpen + 0.81 * emptyTug) * (1 - grasp));
    openThumb(
      0.147 * reach - 0.17 * throwPinch,
      0.073 * reach + 0.171 * throwPinch - 0.184 * throwStraighten,
      0.195 * reach - 0.207 * throwPinch - 0.115 * throwStraighten + smgThumbShift,
    );
    contact(grasp, spread, opposition);
    const triggerPull =
      1 - smoothstepRange(shotAge * (state.weapon === 'marksman' ? 0.68 : state.weapon === 'smg' ? 1.52 : 1), 0.038, 0.113);
    const offTrigger = Math.max(
      smoothWindowPulse(throwProgress, 0, 0.14, 0.76, 1),
      state.sprint ?? 0,
      state.swap ?? 0,
      Math.sin(Math.PI * (state.melee ?? 0)),
      pump
        ? smoothstepRange(state.reloadAge ?? 0, 0, 0.114) * (state.reloadLast ? 1 - smoothstepRange(reload, 0.765, 1) : 1)
        : smoothWindowPulse(reload, 0, 0.09, 0.83, 1),
    );
    const safe = storeBlended('safe', offTrigger);
    restTriggerFinger(safe);
    const press = triggerPull * (1 - smoothstepRange(safe, 0, 0.48));
    pressTriggerFinger(0, 0, 0.071 * press, 0.0026 * press);
    if (time < previousTime) tapeIndex = 0;
    previousTime = time;
    if (pump) {
      previousReload = 0;
      return;
    }
    const catchLocked =
      state.ammo === 0 || (state.reloadEmpty && reload > 0 && reload < 0.84) ? 1 - smoothstepRange(reload, 0.806, 0.84) : 0;
    turnBoltCatch(0.161 * catchLocked - 0.092 * catchPress);
    if (previousReload < 0.43 && reload >= 0.43) tapeIndex = (tapeIndex + 1) % magazineTapes.length;
    previousReload = reload;
    for (let tape = 0; tape < magazineTapes.length; tape++) magazineTapes[tape].visible = tape === tapeIndex;
    topRound.visible = state.ammo !== 0 || reload >= 0.43 || magazine.userData.carried;
  };
}

/** Rest shape of the carbine sling, in millimetres. */
export function createCarbineSlingRestCurve() {
  const controlPoints = [
    [8.8, -46.4, -154.1],
    [11, -57, -155],
    [16, -76, -157],
    [20, -104, -161],
    [22, -136, -165],
    [24, -175, -163],
    [14, -224, -153],
    [1, -264, -118],
    [-15, -291, -68],
    [-29, -303, -7],
    [-47, -287, 61],
    [-52, -247, 106],
    [-52, -181, 135],
    [-39, -132, 142],
    [-32, -80, 141],
    [-32, -37, 138],
  ];
  return new CatmullRomCurve3(controlPoints.map((point) => new Vector3(...point)));
}
export const SLING_SEGMENT_COUNT = 20;
export const SLING_LAST_SEGMENT_INDEX = SLING_SEGMENT_COUNT - 1;
export const clampSlingParameter = (value: number, low: number, high: number): number => Math.max(low, Math.min(value, high));

interface SlingNode {
  rest: Vector3;
  pos: Vector3;
  previous: Vector3;
  bone: Bone;
  span: number;
  tangent: Vector3;
}

/** Replaces the static sling mesh with a skinned one driven by a verlet rope; returns the per-frame stepper. */
export function createSlingRopeSimulation(slingGroup: any) {
  const staticMesh = slingGroup.children[0];
  const geometry = staticMesh.geometry;
  const positions = geometry.attributes.position;
  const skinnedMesh = new SkinnedMesh(geometry, staticMesh.material);
  skinnedMesh.name = staticMesh.name;
  skinnedMesh.castShadow = staticMesh.castShadow;
  skinnedMesh.receiveShadow = staticMesh.receiveShadow;
  skinnedMesh.frustumCulled = false;
  slingGroup.remove(staticMesh).add(skinnedMesh);
  const nodes = createCarbineSlingRestCurve()
    .getSpacedPoints(SLING_SEGMENT_COUNT)
    .map((point: Vector3) => {
      point.multiplyScalar(0.001);
      const bone = new Bone();
      bone.matrixAutoUpdate = false;
      skinnedMesh.add(bone);
      return { rest: point, pos: point.clone(), previous: point.clone(), bone, span: 0 } as SlingNode;
    });
  for (let index = 0; index < SLING_SEGMENT_COUNT; index++) {
    nodes[index].span = nodes[index].rest.distanceTo(nodes[index + 1].rest);
    if (index) {
      nodes[index].tangent = nodes[index + 1].rest
        .clone()
        .sub(nodes[index - 1].rest)
        .normalize();
    }
  }
  const skinIndex = new BufferAttribute(new Uint16Array(positions.count * 4), 4);
  const skinWeight = new BufferAttribute(new Float32Array(positions.count * 4), 4);
  const vertex = new Vector3();
  const scratchA = new Vector3();
  const scratchB = new Vector3();
  for (let vertexIndex = 0; vertexIndex < positions.count; vertexIndex++) {
    let nearest = Infinity;
    vertex.fromBufferAttribute(positions, vertexIndex);
    for (let segment = 0; segment < SLING_SEGMENT_COUNT; segment++) {
      const segmentStart = nodes[segment].rest;
      scratchB.subVectors(nodes[segment + 1].rest, segmentStart);
      const along = clampSlingParameter(scratchA.subVectors(vertex, segmentStart).dot(scratchB) / scratchB.lengthSq(), 0, 1);
      const distanceSq = scratchA.addScaledVector(scratchB, -along).lengthSq();
      if (distanceSq < nearest) {
        nearest = distanceSq;
        skinIndex.setXY(vertexIndex, segment, segment + 1);
        skinWeight.setXY(vertexIndex, 1 - along, along);
      }
    }
  }
  geometry.setAttribute('skinIndex', skinIndex);
  geometry.setAttribute('skinWeight', skinWeight);
  const skeleton = new Skeleton(
    nodes.map((node) => node.bone),
    nodes.map(() => new Matrix4()),
  );
  skinnedMesh.bind(skeleton, new Matrix4());
  const inverseGunRotation = new Quaternion();
  const boneRotation = new Quaternion();
  const localGravity = new Vector3();
  const previousVelocity = new Vector3();
  const velocity = new Vector3();
  const inertia = new Vector3();
  const previousGunPosition = new Vector3();
  let needsReset = true;
  let previousStep = 0;
  function simulate(step: number) {
    const damping = Math.exp(-3.85 * step) * (previousStep ? step / previousStep : 1);
    previousStep = step;
    for (let index = 2; index < SLING_LAST_SEGMENT_INDEX; index++) {
      const { pos, previous, rest } = nodes[index];
      const delta = scratchB.subVectors(pos, previous).multiplyScalar(damping);
      previous.copy(pos);
      pos
        .add(delta)
        .addScaledVector(localGravity, step * step)
        .addScaledVector(inertia, step * step);
      pos.lerp(rest, 9 * step * step);
    }
    for (let pass = 0; pass < 6; pass++) {
      for (let link = 1; link < SLING_LAST_SEGMENT_INDEX; link++) {
        const index = pass % 2 === 0 ? link : SLING_SEGMENT_COUNT - link - 1;
        const node = nodes[index];
        const next = nodes[index + 1];
        scratchB.subVectors(next.pos, node.pos);
        const stretch = 1 - node.span / Math.max(1e-5, scratchB.length());
        if (index > 1) node.pos.addScaledVector(scratchB, stretch * (index + 1 === SLING_LAST_SEGMENT_INDEX ? 1 : 0.5));
        if (index + 1 < SLING_LAST_SEGMENT_INDEX) next.pos.addScaledVector(scratchB, -stretch * (index === 1 ? 1 : 0.5));
      }
      for (let index = 2; index < SLING_LAST_SEGMENT_INDEX; index++) {
        const pos = nodes[index].pos;
        if (index < SLING_SEGMENT_COUNT / 2) {
          const slack = 0.56 * Math.max(0, -0.21 - pos.y) + 1.06 * Math.max(0, -0.245 - pos.y);
          pos.z = Math.min(pos.z, -0.169 + slack + 1.16 * Math.max(0, pos.x - 0.025));
        }
        if (index > SLING_SEGMENT_COUNT / 2 && pos.y > -0.145 && Math.abs(pos.x) < 0.067) pos.z = Math.max(pos.z, 0.111);
      }
    }
  }
  function poseBones() {
    for (let index = 1; index < SLING_SEGMENT_COUNT; index++) {
      const node = nodes[index];
      const before = nodes[index - 1];
      const after = nodes[index + 1];
      scratchA.subVectors(after.pos, before.pos).normalize();
      boneRotation.setFromUnitVectors(node.tangent, scratchA);
      scratchB.copy(node.rest).applyQuaternion(boneRotation).negate().add(node.pos);
      node.bone.matrix.makeRotationFromQuaternion(boneRotation).setPosition(scratchB);
    }
  }
  return (gun: any, dt: number) => {
    inverseGunRotation.copy(gun.quaternion).invert();
    localGravity.set(0, -9.81, 0).applyQuaternion(inverseGunRotation);
    if (needsReset || !dt || dt > 0.1 || previousGunPosition.distanceToSquared(gun.position) > 0.076) {
      needsReset = false;
      previousStep = 0;
      for (const node of nodes) {
        node.pos.copy(node.rest);
        node.previous.copy(node.rest);
      }
      previousVelocity.set(0, 0, 0);
    } else {
      velocity.subVectors(gun.position, previousGunPosition).multiplyScalar(1 / dt);
      inertia
        .subVectors(previousVelocity, velocity)
        .multiplyScalar(0.62 / dt)
        .applyQuaternion(inverseGunRotation)
        .clampLength(0, 25);
      previousVelocity.copy(velocity);
      const substeps = Math.min(9, Math.ceil(dt * 120));
      for (let substep = 0; substep < substeps; substep++) simulate(dt / substeps);
    }
    previousGunPosition.copy(gun.position);
    poseBones();
  };
}

/** Remembers an object's position and rotation so it can later be blended back towards them. */
export function createObjectPoseSnapshot(object: any) {
  const savedPosition = new Vector3();
  const savedQuaternion = new Quaternion();
  return {
    save() {
      savedPosition.copy(object.position);
      savedQuaternion.copy(object.quaternion);
    },
    blend(amount: number) {
      object.position.lerp(savedPosition, amount);
      object.quaternion.slerp(savedQuaternion, amount);
    },
  };
}

/**
 * When a reload is interrupted (swap, melee, throw, recover), carries the support hand, and whatever
 * it was holding, from its interrupted pose back to the weapon.
 */
export function createInterruptedReloadHandRecovery(gun: any, models: any) {
  const { support: hand, loader: loaderHand, sShell: shell, sGate: loadingGate, rMag: magazine } = models;
  const gunPose = createObjectPoseSnapshot(gun);
  const magazinePose = createObjectPoseSnapshot(magazine);
  const gatePose = createObjectPoseSnapshot(loadingGate);
  const handData = hand.userData;
  const startPosition = new Vector3();
  const startRotation = new Quaternion();
  const carriedOffset = new Vector3();
  const carriedRotation = new Quaternion();
  const palmPosition = new Vector3();
  const palmRotation = new Quaternion();
  const inverseRotation = new Quaternion();
  const savedHand: any = {};
  let wasReloading = false;
  let progress = 0;
  let savedWeapon: any;
  let carried: any;
  let savedLoading: any;
  let savedRetention: any;
  let shellLift: any;
  let duration: any;
  let magazineReachEnd: any;
  let magazineSwing: any;
  function computePalmWorld() {
    palmRotation.multiplyQuaternions(gun.quaternion, hand.quaternion);
    palmPosition.copy(HAND_PALM_ANCHOR).applyQuaternion(hand.quaternion).add(hand.position);
    const localZ = palmPosition.z;
    palmPosition.applyQuaternion(gun.quaternion).add(gun.position);
    return localZ;
  }
  function before(state: any, dt?: number) {
    const reloading = state.reloadAge > 0;
    const interrupting = state.swap > 0 || state.melee > 0 || state.throw > 0;
    if (wasReloading && !reloading && (interrupting || state.recover > 0)) {
      savedWeapon = state.weapon;
      savedLoading = gun.userData.loading;
      savedRetention = gun.userData.retention;
      gunPose.save();
      magazinePose.save();
      gatePose.save();
      computePalmWorld();
      startPosition.copy(palmPosition);
      startRotation.copy(palmRotation);
      for (const key of ['grasp', 'spread', 'opposition', 'open', 'reach', 'safe']) savedHand[key] = handData[key];
      const holdingMagazine = magazine.visible && models.rTop.visible && state.ammo === 0 && handData.grasp > 0.99;
      carried = savedWeapon === 'shotgun' ? (shell.userData.loose ? shell : null) : holdingMagazine ? magazine : null;
      const magazineOffset =
        savedWeapon !== 'shotgun' && !carried && handData.grasp > 0.99 && (magazine.visible || state.ammo > 0)
          ? magazine.position.length()
          : 0;
      magazineReachEnd = magazineOffset > 0.002 ? Math.max(0.51, 0.84 - magazineOffset) : 0;
      magazineSwing =
        magazineReachEnd && (state.throw > 0 || state.recover > 0) ? Math.min(1, magazineOffset / 0.28) : 0;
      if (state.throw > 0) {
        duration = carried === magazine || magazineReachEnd ? 0.096 : 0.083;
      } else {
        duration = magazineReachEnd ? 0.166 : carried ? 0.14 : 0.108;
      }
      shellLift = carried === shell ? smoothstepRange(startPosition.y, -0.383, -0.136) * (state.throw > 0 ? 0.39 : 1) : 0;
      if (carried) {
        inverseRotation.copy(hand.quaternion).invert();
        carriedOffset.copy(carried.position).sub(hand.position).applyQuaternion(inverseRotation).sub(HAND_PALM_ANCHOR);
        carriedRotation.multiplyQuaternions(inverseRotation, carried.quaternion);
      }
      progress = 1;
    }
    wasReloading = reloading;
    if (reloading || savedWeapon !== state.weapon) progress = 0;
    if (progress > 0) {
      progress = state.recover > 0 ? state.recover : interrupting ? Math.max(0, progress - (dt || 0) / duration) : 0;
    }
    handData.restore = undefined;
    magazine.userData.carried = false;
  }
  function after() {
    if (!progress) return;
    const eased = smoothstepRange(progress);
    const handBlend = magazineReachEnd ? smoothstepRange(progress, 0, magazineReachEnd) : eased;
    const arc = 4 * handBlend * (1 - handBlend);
    const restLocalZ = computePalmWorld();
    gunPose.blend(savedWeapon === 'shotgun' && !magazineReachEnd ? smoothstepRange(progress, 0.113, 1) : eased);
    magazinePose.blend(magazineReachEnd ? smoothstepRange(progress, magazineReachEnd, 1) : eased);
    gatePose.blend(eased);
    gun.userData.loading += (savedLoading - gun.userData.loading) * eased;
    gun.userData.retention += (savedRetention - gun.userData.retention) * eased;
    if (magazineSwing) {
      const swing = 4 * eased * (1 - eased) * magazineSwing;
      gun.position.x -= 0.082 * swing;
      gun.position.y -= 0.061 * swing;
      gun.position.z += 0.044 * swing;
    }
    if (magazineReachEnd) {
      startPosition
        .copy(MAGAZINE_GRIP_POSE.position)
        .applyQuaternion(magazine.quaternion)
        .add(magazine.position)
        .applyQuaternion(gun.quaternion)
        .add(gun.position);
      startRotation.multiplyQuaternions(gun.quaternion, magazine.quaternion).multiply(MAGAZINE_GRIP_POSE.rotation);
    }
    palmPosition.lerp(startPosition, handBlend);
    palmRotation.slerp(startRotation, handBlend);
    palmPosition.x -= 0.036 * arc;
    if (carried === magazine) {
      const progressArc = 4 * progress * (1 - progress);
      const dip = Math.max(0, palmPosition.y - 0.601 * palmPosition.z + 0.279) * (0.72 * arc + 0.28 * progressArc);
      palmPosition.y -= 0.733 * dip;
      palmPosition.z += 0.446 * dip;
    } else {
      palmPosition.y -= (0.049 + 0.138 * shellLift) * arc;
      palmPosition.z += (0.021 + 0.075 * shellLift) * arc;
    }
    inverseRotation.copy(gun.quaternion).invert();
    palmPosition.sub(gun.position).applyQuaternion(inverseRotation);
    palmRotation.premultiply(inverseRotation);
    if (savedWeapon === 'smg' && !carried) {
      palmPosition.x -= 0.038 * arc * savedHand.grasp;
      palmPosition.y += 0.014 * arc * savedHand.grasp;
    }
    palmPosition.y -= 0.042 * (1 - shellLift) * arc * (1 - handBlend);
    if (!magazineReachEnd && savedWeapon !== 'shotgun') {
      const pullBack = 0.032 * arc * (1 - handBlend) + 0.063 * Math.sqrt(handBlend) * (1 - handBlend) ** 7;
      palmPosition.z -= Math.min(pullBack, Math.max(0, palmPosition.z - restLocalZ));
    }
    placeHandAtPalm(hand, palmPosition, palmRotation);
    const gripBlend = carried ? smoothstepRange(progress, 0.22, 0.42) : handBlend;
    if (carried && progress > 0.42) {
      carried.visible = true;
      carried.position.copy(carriedOffset).applyQuaternion(palmRotation).add(palmPosition);
      carried.quaternion.multiplyQuaternions(palmRotation, carriedRotation);
      magazine.userData.carried = carried === magazine;
    }
    const splayFade = magazineReachEnd ? smoothstepRange(progress, 0.77, 1) : 1;
    handData.grasp = savedHand.grasp * gripBlend;
    handData.spread = savedHand.spread * gripBlend * splayFade + (1 - gripBlend) * arc;
    handData.opposition = savedHand.opposition * gripBlend * splayFade + (1 - gripBlend) * arc * 0.6;
    if (!carried && savedWeapon !== 'shotgun') {
      const openHand = magazineReachEnd
        ? 1 - smoothstepRange(progress, 0.94 * magazineReachEnd, magazineReachEnd + 0.012)
        : smoothstepRange(1 - handBlend, 0, 0.063);
      handData.spread = Math.max(handData.spread, openHand);
      handData.opposition = Math.max(handData.opposition, openHand);
    }
    handData.restore = savedHand;
    savedHand.weight = handBlend;
    if (savedWeapon === 'shotgun') {
      loaderHand.visible = handData.grasp > 0.5;
      loaderHand.position.copy(hand.position);
      loaderHand.quaternion.copy(hand.quaternion);
      hand.visible = !loaderHand.visible;
    }
  }
  return { before, after };
}
