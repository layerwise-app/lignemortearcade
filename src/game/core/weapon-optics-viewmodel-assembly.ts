import {
  BufferGeometry,
  CircleGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Shape,
  ShapeGeometry,
  Vector3,
} from 'three';
import { ViewmodelBodySway, animateRifleReloadParts, animateShotgunReloadParts, createDroppedMagazineTracker, getViewmodelFieldOfView, poseWeaponViewmodel, smoothstepRange } from './weapon-viewmodel-pose';
import { HAND_PALM_ANCHOR, HAND_REST_FORWARD_AXIS, loadScopeLensCoatingTexture, loadViewmodelModels, loadViewmodelZoneMaterial } from './viewmodel-loader-glove-morph';
import { createInterruptedReloadHandRecovery, createSlingRopeSimulation, createSupportHandFingerAnimator } from './support-hand-sling-recovery';
import { createFlareToss } from './signal-flare-finger-morphs';

/** Per weapon: builds the flat triangle list of its projected reticle for a given minimum line width. */
export const RETICLE_VERTEX_BUILDERS: Record<string, (minWidth: number) => number[]> = {
  carbine: buildCarbineReticleVertices,
  marksman: (minWidth: number) => buildOpticReticleVertices(true, minWidth),
  smg: (minWidth: number) => buildOpticReticleVertices(false, minWidth),
};

export function createReticleGeometry(weapon: string, uvScale: number = 1) {
  const geometry = new BufferGeometry();
  const vertices = RETICLE_VERTEX_BUILDERS[weapon](0);
  const positions = new Float32BufferAttribute(vertices, 3);
  const uvs: number[] = [];
  for (let offset = 0; offset < vertices.length; offset += 3) {
    uvs.push(vertices[offset] * uvScale + 0.5, vertices[offset + 1] * uvScale + 0.5);
  }
  geometry.setAttribute('position', positions);
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(Array.from({ length: positions.count }, (_unused, index) => index));
  geometry.computeVertexNormals();
  geometry.userData.dynamic = true;
  geometry.userData.reticle = weapon;
  return geometry;
}

/** Rebuilds every reticle under `root` so its lines stay at least about a pixel wide at the given viewport height. */
export function updateReticleLineWidths(root: any, viewportHeight: number) {
  for (const { geometry } of root.children) {
    const weapon = geometry?.userData.reticle;
    if (!weapon) continue;
    const viewSpan = 2 * Math.tan((getViewmodelFieldOfView({ weapon, ads: 1 }) * Math.PI) / 360);
    const { position } = geometry.attributes;
    position.array.set(RETICLE_VERTEX_BUILDERS[weapon](viewSpan / Math.max(300, viewportHeight)));
    position.needsUpdate = true;
  }
}

/** Carbine reticle: segmented ring with four ticks and a centre dot. */
export function buildCarbineReticleVertices(minWidth: number) {
  const vertices: number[] = [];
  const polar = (angle: number, radius: number) => [Math.cos(angle) * radius, Math.sin(angle) * radius, 0];
  function addArc(startAngle: number, endAngle: number, innerRadius: number, outerRadius: number, segments: number) {
    for (let segment = 0; segment < segments; segment++) {
      const angleA = startAngle + ((endAngle - startAngle) * segment) / segments;
      const angleB = startAngle + ((endAngle - startAngle) * (segment + 1)) / segments;
      vertices.push(...polar(angleA, innerRadius), ...polar(angleA, outerRadius), ...polar(angleB, outerRadius));
      if (innerRadius) {
        vertices.push(...polar(angleA, innerRadius), ...polar(angleB, outerRadius), ...polar(angleB, innerRadius));
      }
    }
  }
  const tickHalfAngle = Math.max(0.038, (0.53 * minWidth) / 0.0137);
  const ringHalfWidth = Math.max(87e-5, 0.56 * minWidth);
  for (let quadrant = 0; quadrant < 4; quadrant++) {
    const angle = Math.PI * quadrant * 0.5;
    addArc(angle + 0.17, angle + Math.PI * 0.5 - 0.17, 0.01377 - ringHalfWidth, 0.01377 + ringHalfWidth, 14);
    addArc(angle - tickHalfAngle, angle + tickHalfAngle, 0.0137, 0.019, 1);
  }
  addArc(0, Math.PI * 2, 0, Math.max(0.00185, minWidth * 0.84), 16);
  return vertices;
}

export function createCarbineProjectedReticle() {
  const geometry = createReticleGeometry('carbine', 25);
  const reticle = new Mesh(
    geometry,
    new MeshStandardMaterial({ name: 'HV-2 projector', color: 2951938, emissive: 16717573, emissiveIntensity: 5.4 }),
  );
  reticle.name = 'HV-2 projected reticle';
  reticle.userData.noShadow = true;
  return reticle;
}

/** Adds the carbine's holographic sight glass and reticle; returns the per-frame updater taking the gun node. */
export function createCarbineHoloSight(root: any, carbineGroup: any, lensTexture: any = null) {
  const outline = new Shape();
  outline.moveTo(-0.01935, -0.01465);
  outline.lineTo(0.01935, -0.01465);
  outline.lineTo(0.01935, 0.0076);
  outline.lineTo(0.01268, 0.01465);
  outline.lineTo(-0.01268, 0.01465);
  outline.lineTo(-0.01935, 0.0076);
  outline.closePath();
  const glassGeometry = new ShapeGeometry(outline);
  const { position, uv } = glassGeometry.attributes;
  for (let index = 0; index < position.count; index++) {
    uv.setXY(index, 0.5 + position.getX(index) / 0.0387, 0.5 - position.getY(index) / 0.0293);
  }
  const glass = new Mesh(
    glassGeometry,
    new MeshStandardMaterial({
      name: 'HV-2 coated glass',
      color: lensTexture ? 16777215 : 3303524,
      map: lensTexture,
      roughness: 0.125,
      metalness: 0.26,
      transparent: true,
      opacity: lensTexture ? 1 : 0.158,
      depthWrite: false,
    }),
  );
  glass.name = 'HV-2 glass';
  glass.position.set(0, 0.069, -0.002);
  carbineGroup.add(glass);
  const reticle = createCarbineProjectedReticle();
  root.add(reticle);
  const glassView = glass.position.clone();
  const gunForward = glassView.clone();
  return (gun: any) => {
    glassView.set(0, 0.069, 0.009).applyQuaternion(gun.quaternion).add(gun.position);
    reticle.visible =
      carbineGroup.visible && glassView.z < -0.05 && Math.abs(glassView.x) < 0.0155 && Math.abs(glassView.y) < 0.011;
    if (lensTexture) {
      gunForward.set(0, 0, 1).applyQuaternion(gun.quaternion);
      const offAxis = 1 - Math.abs(gunForward.dot(glassView)) / Math.max(0.001, glassView.length());
      glass.material.color.setRGB(1 - 0.24 * offAxis, 1 - 0.13 * offAxis, 1);
      glass.material.opacity = 0.94 + 0.06 * offAxis;
    }
    reticle.position.set(0, 0, glassView.z);
    reticle.scale.setScalar(Math.max(0.001, -glassView.z));
  };
}

/** Shotgun iron sights: amber front bead and two tritium rear inserts. */
export function addShotgunBeadSights(shotgunGroup: any) {
  const bead = new Mesh(
    new CircleGeometry(0.00181, 20),
    new MeshStandardMaterial({ name: 'Amber bead', color: 15623206, emissive: 16733454, emissiveIntensity: 1.75 }),
  );
  bead.name = 'Front bead';
  bead.position.set(0, 0.047, -0.51317);
  const leftInsert = new Mesh(
    new CircleGeometry(61e-5, 12),
    new MeshStandardMaterial({ name: 'Tritium', color: 10398086, emissive: 11394712, emissiveIntensity: 0.6 }),
  );
  const rightInsert = leftInsert.clone();
  leftInsert.name = 'Left insert';
  rightInsert.name = 'Right insert';
  leftInsert.position.set(-0.01049, 0.047, 0.01546);
  rightInsert.position.set(0.01049, 0.047, 0.01546);
  shotgunGroup.add(bead, leftInsert, rightInsert);
}

/** Reticle triangles for the marksman scope (ranging grid) or the SMG optic (dot, wings and three pips). */
export function buildOpticReticleVertices(marksman: boolean, minWidth: number) {
  const vertices: number[] = [];
  const addLine = (x1: number, y1: number, x2: number, y2: number, width: number) => {
    const halfScale = Math.max(width, 1.12 * minWidth) / (2 * Math.hypot(x2 - x1, y2 - y1));
    const offsetX = (y1 - y2) * halfScale;
    const offsetY = (x2 - x1) * halfScale;
    vertices.push(
      x1 - offsetX,
      y1 - offsetY,
      0,
      x2 - offsetX,
      y2 - offsetY,
      0,
      x2 + offsetX,
      y2 + offsetY,
      0,
      x1 - offsetX,
      y1 - offsetY,
      0,
      x2 + offsetX,
      y2 + offsetY,
      0,
      x1 + offsetX,
      y1 + offsetY,
      0,
    );
  };
  const addDot = (centerX: number, centerY: number, radius: number, segments: number = 12) => {
    radius = Math.max(radius, 0.84 * minWidth);
    for (let segment = 0; segment < segments; segment++) {
      const angleA = (segment * 2 * Math.PI) / segments;
      const angleB = ((segment + 1) * 2 * Math.PI) / segments;
      vertices.push(
        centerX,
        centerY,
        0,
        centerX + radius * Math.cos(angleA),
        centerY + radius * Math.sin(angleA),
        0,
        centerX + radius * Math.cos(angleB),
        centerY + radius * Math.sin(angleB),
        0,
      );
    }
  };
  if (marksman) {
    addDot(0, 0, 0.00159, 16);
    for (const side of [-1, 1]) {
      addLine(side * 0.006, 0, side * 0.083, 0, 0.00125);
      addLine(side * 0.083, 0, side * 0.133, 0, 0.00285);
      for (let mark = 1; mark <= 6; mark++) {
        const halfHeight = mark % 2 ? 0.00253 : 0.00394;
        addLine(side * mark * 0.0118, -halfHeight, side * mark * 0.0118, halfHeight, 0.00103);
      }
      addLine(0, side * 0.005, 0, side * 0.081, 0.00129);
      addLine(0, side * 0.081, 0, side * 0.135, 0.00241);
    }
    for (let mark = 1; mark <= 6; mark++) {
      const y = -mark * 0.0118;
      const halfLength = (mark % 2 ? 1 : 3) * 0.00223;
      addLine(-halfLength, y, halfLength, y, 0.00109);
      if (mark % 2 === 0) {
        for (const side of [-1, 1]) for (let dot = 1; dot <= mark / 2; dot++) addDot(side * dot * 0.0118, y, 8e-4, 8);
      }
    }
  } else {
    addDot(0, 0, 0.0017);
    for (const side of [-1, 1]) {
      addLine(side * 0.009, -0.007, side * 0.022, -0.007, 0.00176);
      addLine(side * 0.022, -0.007, side * 0.027, 0.005, 0.00181);
    }
    for (let pip = -1; pip <= 1; pip++) addDot(pip * 0.0051, -0.015, 0.00118);
  }
  return vertices;
}

export function createOpticProjectedReticle(root: any, marksman: boolean) {
  const geometry = createReticleGeometry(marksman ? 'marksman' : 'smg');
  const reticle = new Mesh(
    geometry,
    new MeshStandardMaterial({
      name: marksman ? 'V9 ranging grid' : 'R3 projector',
      color: marksman ? 3216131 : 206638,
      emissive: marksman ? 16729351 : 319193,
      emissiveIntensity: marksman ? 2.1 : 3.43,
    }),
  );
  reticle.name = marksman ? 'V9 projected reticle' : 'R3 projected reticle';
  reticle.userData.noShadow = true;
  reticle.visible = false;
  root.add(reticle);
  return reticle;
}

/**
 * Adds the lens of the marksman scope (round, when the receiver has a scope tube) or of the SMG optic
 * (hexagonal window) plus its reticle; returns the per-frame updater taking the gun node.
 */
export function createOpticLens(root: any, receiverGroup: any, lensTexture: any, scopeTube: any) {
  const isScope = !!scopeTube;
  const lensGeometry = isScope
    ? new CircleGeometry(0.02698, 56)
    : new ShapeGeometry(
        new Shape()
          .moveTo(-0.019, -0.01268)
          .lineTo(0.019, -0.01268)
          .lineTo(0.019, 0.00694)
          .lineTo(0.01331, 0.01304)
          .lineTo(-0.01331, 0.01304)
          .lineTo(-0.019, 0.00694),
      );
  const { position, uv } = lensGeometry.attributes;
  const uvWidth = isScope ? 0.054 : 0.0382;
  const uvHeight = isScope ? 0.054 : 0.026;
  for (let index = 0; index < position.count; index++) {
    uv.setXY(index, 0.5 + position.getX(index) / uvWidth, 0.5 - position.getY(index) / uvHeight);
  }
  const glass = new Mesh(
    lensGeometry,
    new MeshStandardMaterial({
      name: isScope ? 'V9 field lens' : 'R3 flash guard',
      color: lensTexture ? 16777215 : 3431265,
      map: lensTexture ?? null,
      roughness: 0.14,
      metalness: 0.24,
      transparent: true,
      opacity: lensTexture ? 0.91 : 0.157,
      depthWrite: false,
    }),
  );
  glass.name = isScope ? 'V9 glass' : 'R3 glass';
  glass.userData.noShadow = true;
  glass.position.set(0, isScope ? 0.075 : 0.061, isScope ? 0.08118 : -0.011);
  receiverGroup.add(glass);
  if (isScope) {
    const backing = new Mesh(
      lensGeometry,
      new MeshStandardMaterial({
        name: 'Silvered ocular',
        color: 1187102,
        roughness: 0.143,
        metalness: 0.29,
        emissive: 266522,
        emissiveIntensity: 0.18,
      }),
    );
    backing.name = 'V9 ocular backing';
    backing.position.copy(glass.position);
    backing.position.z -= 29e-5;
    backing.userData.noShadow = true;
    receiverGroup.add(backing);
  }
  const reticle = createOpticProjectedReticle(root, isScope);
  const glassView = glass.position.clone();
  return (gun: any) => {
    if (!receiverGroup.visible) {
      reticle.visible = false;
      return;
    }
    glassView.copy(glass.position).applyQuaternion(gun.quaternion).add(gun.position);
    const aligned =
      glassView.z < -0.05 &&
      (isScope
        ? glassView.x ** 2 + glassView.y ** 2 < 0.0126 ** 2
        : Math.abs(glassView.x) < 0.014 && Math.abs(glassView.y) < 0.009);
    if (isScope) {
      const offCentre = Math.hypot(glassView.x, glassView.y);
      const pupil = glassView.z < -0.05 ? Math.max(0, Math.min(1, (0.035 - offCentre) / 0.025)) : 0;
      glass.userData.pupil = pupil * pupil * (3 - 2 * pupil);
    }
    reticle.visible = aligned;
    reticle.position.set(0, 0, glassView.z + 0.0016);
    reticle.scale.setScalar(Math.max(0.001, -reticle.position.z));
    glass.material.opacity = lensTexture ? (aligned ? (isScope ? 0.63 : 0.74) : 0.96) : 0.155;
  };
}

/**
 * Two-bone IK for one arm: places the forearm sleeve at the hand and the upper sleeve between elbow and
 * shoulder. `isSupportArm` selects the left (support hand) arm, otherwise the right (grip) arm.
 */
export function createArmSleeveSolver(root: any, forearm: any, upperArm: any, isSupportArm: boolean) {
  const wristOffset = isSupportArm ? HAND_PALM_ANCHOR : new Vector3(0.059, -0.099, 0.114);
  const palmNormal = isSupportArm ? HAND_REST_FORWARD_AXIS : new Vector3(-0.033, 0.041, -0.083).normalize();
  const forward = new Vector3(0, 0, 1);
  const elbowPole = new Vector3();
  const shoulder = new Vector3();
  const armAxis = new Vector3();
  const handUp = new Vector3();
  const palmFacing = new Vector3();
  const poleSide = new Vector3();
  const forearmLength = 0.293;
  const upperArmLength = 0.331;
  forearm.scale.set(0.887, 0.9, 1);
  root.add(forearm, upperArm);
  return (gun: any, hand: any, state: any, bodyRig: any) => {
    forearm.position
      .copy(wristOffset)
      .applyQuaternion(hand.quaternion)
      .add(hand.position)
      .applyQuaternion(gun.quaternion)
      .add(gun.position);
    const aim = Math.max(state.ads ?? 0, state.sight ?? 0);
    const reachForward = Math.max(0, Math.min(0.162, -forearm.position.z - 0.544));
    if (isSupportArm) {
      shoulder.set(-0.155 - 0.078 * aim, -0.178 + 0.035 * aim, 0.009 + 0.04 * aim - reachForward);
    } else {
      shoulder.set(0.194 - 0.052 * aim, -0.178 + 0.055 * aim, 0.009 + 0.15 * aim - reachForward);
    }
    if (state.weapon === 'smg') shoulder.z += (isSupportArm ? 0.052 : 0.018) * (1 - 0.45 * aim);
    if (isSupportArm && state.weapon === 'smg') shoulder.z -= 0.042 * smoothstepRange(-forearm.position.z, 0.504, 0.629);
    const throwProgress = state.throw ?? 0;
    const throwFade = isSupportArm ? 1 - smoothstepRange(throwProgress, 0, 0.205) + smoothstepRange(throwProgress, 0.56, 1) : 1;
    const sprint = throwFade * (state.sprint ?? 0);
    const aimed = throwFade * aim;
    const retention = throwFade * gun.userData.retention;
    if (isSupportArm) {
      shoulder.x += 0.044 * sprint + (state.weapon === 'smg' ? 0.043 : 0) * aimed + 0.027 * retention;
      shoulder.y += 0.068 * sprint + 0.044 * aimed + 0.057 * retention;
      shoulder.z += (state.weapon === 'marksman' ? 0.054 : 0.081) * sprint + 0.069 * aimed + 0.063 * retention;
    } else {
      shoulder.x -= 0.018 * sprint + 0.024 * aimed;
      shoulder.y += 0.029 * sprint + 0.047 * aimed;
      shoulder.z += 0.033 * sprint + 0.061 * aimed;
    }
    bodyRig.clavicle(shoulder, isSupportArm ? -1 : 1);
    elbowPole.set(isSupportArm ? -0.55 : 0.56, -1, 0.16);
    armAxis.subVectors(shoulder, forearm.position);
    const armReach = Math.min(
      upperArmLength + forearmLength - 0.002,
      Math.max(upperArmLength - forearmLength + 0.002, armAxis.length()),
    );
    armAxis.normalize();
    elbowPole.addScaledVector(armAxis, -elbowPole.dot(armAxis)).normalize();
    if (sprint || aimed) {
      elbowPole.applyAxisAngle(armAxis, isSupportArm ? 0.72 * sprint - 0.14 * aimed : 0.44 * sprint - 0.14 * aimed);
    }
    const followPalm = isSupportArm
      ? Math.max(gun.userData.loading, 0.62 * sprint, 0.88 * retention)
      : gun.userData.loading;
    if (followPalm) {
      palmFacing.copy(palmNormal).applyQuaternion(hand.quaternion).applyQuaternion(gun.quaternion).negate();
      palmFacing.addScaledVector(armAxis, -palmFacing.dot(armAxis));
      poleSide.crossVectors(armAxis, elbowPole);
      const sprintAimBias = isSupportArm && state.weapon !== 'shotgun' ? 0.47 * sprint * aimed : 0;
      const palmTwist = Math.atan2(palmFacing.dot(poleSide), palmFacing.dot(elbowPole) + sprintAimBias);
      const melee = state.melee ?? 0;
      const meleeFlare = isSupportArm ? smoothstepRange(melee, 0.08, 0.31) * (1 - smoothstepRange(melee, 0.69, 0.94)) : 0;
      const twistLimit = 1.18 + (isSupportArm ? 0.29 * retention : 0);
      const clampedTwist = Math.max(-twistLimit, Math.min(twistLimit, palmTwist));
      elbowPole.applyAxisAngle(armAxis, followPalm * (clampedTwist + (twistLimit - clampedTwist) * meleeFlare) * 0.91);
    }
    if (isSupportArm && state.melee) {
      const melee = state.melee;
      const strike = smoothstepRange(melee, 0.29, 0.399) * (1 - smoothstepRange(melee, 0.425, 0.496));
      elbowPole.applyAxisAngle(armAxis, -(0.14 + 0.308 * followPalm) * strike);
    }
    const elbowAlong =
      (armReach * armReach + forearmLength * forearmLength - upperArmLength * upperArmLength) / (2 * armReach);
    const elbowOut = Math.sqrt(Math.max(0, forearmLength * forearmLength - elbowAlong * elbowAlong));
    armAxis.multiplyScalar(elbowAlong).addScaledVector(elbowPole, elbowOut).normalize();
    forearm.quaternion.setFromUnitVectors(forward, armAxis);
    upperArm.position.copy(forearm.position).addScaledVector(armAxis, forearmLength);
    shoulder.sub(upperArm.position);
    upperArm.scale.z = shoulder.length() / upperArmLength;
    upperArm.quaternion.setFromUnitVectors(forward, shoulder.normalize());
    handUp.set(0, 1, 0).applyQuaternion(hand.quaternion).applyQuaternion(gun.quaternion);
    const roll = -handUp.x + (handUp.z * armAxis.x) / Math.max(1e-4, 1 + armAxis.z);
    forearm.rotateZ(Math.max(-0.73, Math.min(0.73, roll * 0.72)));
  };
}

/**
 * Groups an alternate receiver (prefix `v` = V9 marksman, `k` = R3 SMG) whose moving parts mirror the
 * carbine's animated parts; returns the per-frame updater taking whether that weapon is active.
 */
export function createAlternateReceiverGroup(models: any, root: any, gun: any, prefix: string, groupName: string, lensTexture: any) {
  const group = new Group();
  group.name = groupName;
  group.visible = false;
  gun.add(group);
  const mirroredParts = ['Mag', 'Bolt', 'Catch', 'Trigger', 'Charge'].map((partName) => {
    const part = models[prefix + partName];
    group.add(part);
    return [part, models['r' + partName]];
  });
  const scopeTube = models[prefix + 'Tube'];
  const topRound = models[prefix + 'Top'];
  group.add(models[prefix + 'Frame']);
  if (scopeTube) group.add(scopeTube);
  models[prefix + 'Mag'].add(topRound);
  const updateOptic = createOpticLens(root, group, lensTexture, scopeTube);
  return (active: boolean) => {
    group.visible = active;
    if (active) {
      for (const [part, carbinePart] of mirroredParts) {
        part.position.copy(carbinePart.position);
        part.quaternion.copy(carbinePart.quaternion);
        part.visible = carbinePart.visible;
      }
      topRound.visible = models.rTop.visible;
    }
    updateOptic(gun);
  };
}

/** Assembles the first-person viewmodel scene graph from the loaded parts and returns its update function. */
export function assembleWeaponViewmodel(models: any, lensTexture: any) {
  const root = new Group();
  const gun = new Group();
  const carbineGroup = new Group();
  const shotgunGroup = new Group();
  const muzzle = new Object3D();
  const ejection = new Object3D();
  root.name = 'Viewmodel';
  gun.name = 'Breech';
  carbineGroup.name = 'M7C';
  shotgunGroup.name = 'F12';
  muzzle.name = 'Muzzle';
  ejection.name = 'Ejection port';
  root.add(gun);
  gun.add(carbineGroup, shotgunGroup, muzzle, ejection);
  models.loader = new Group();
  models.loader.name = 'loader';
  const clothing: any = {};
  for (const [key, part] of Object.entries<any>(models)) {
    if (!(key.startsWith('shape') || /^[kv][A-Z]/.test(key))) {
      if (key.startsWith('body')) {
        clothing[key] = part;
        continue;
      }
      if (!(key === 'sleeve' || key === 'upperSleeve' || key === 'badge' || key === 'closure' || key === 'indexRest')) {
        if (key.startsWith('r')) {
          carbineGroup.add(part);
        } else if (key.startsWith('s') && key !== 'support') {
          shotgunGroup.add(part);
        } else {
          gun.add(part);
        }
      }
    }
  }
  const bodyRig = new ViewmodelBodySway();
  const solveSupportArm = createArmSleeveSolver(root, models.sleeve, models.upperSleeve, true);
  const gripSleeve = models.sleeve.clone();
  const solveGripArm = createArmSleeveSolver(root, gripSleeve, models.upperSleeve.clone(), false);
  if (models.closure) gripSleeve.add(models.closure);
  models.sleeve.add(models.badge);
  const magazineRelease = new Object3D();
  magazineRelease.name = 'Magazine release';
  gun.add(magazineRelease);
  const animateMagazine = createDroppedMagazineTracker(models.rMag, magazineRelease);
  const animateFingers = createSupportHandFingerAnimator(models);
  const { toss, tip } = createFlareToss(root);
  const updateCarbineSight = createCarbineHoloSight(root, carbineGroup, lensTexture);
  const updateMarksman = models.vFrame && createAlternateReceiverGroup(models, root, gun, 'v', 'V9', lensTexture);
  const updateSmg = models.kFrame && createAlternateReceiverGroup(models, root, gun, 'k', 'R3', lensTexture);
  const stepSling = createSlingRopeSimulation(models.rSling);
  const handRecovery = createInterruptedReloadHandRecovery(gun, models);
  addShotgunBeadSights(shotgunGroup);
  function update(state: any, dt?: any, close: any = state.close ?? 0) {
    handRecovery.before(state, dt);
    const isShotgun = state.weapon === 'shotgun';
    const magazinePose = animateMagazine(state, isShotgun);
    const isMarksman = !!updateMarksman && state.weapon === 'marksman';
    const isSmg = !!updateSmg && state.weapon === 'smg';
    carbineGroup.visible = !isShotgun && !isMarksman && !isSmg;
    shotgunGroup.visible = isShotgun;
    models.loader.visible = false;
    models.support.visible = true;
    models.support.userData.grasp = 0;
    models.support.userData.spread = 0;
    models.support.userData.opposition = 0;
    poseWeaponViewmodel(gun, state, isShotgun, close, bodyRig);
    if (isShotgun) {
      muzzle.position.set(0, 0, -0.55);
      ejection.position.set(0.023, -0.003, -0.04);
      animateShotgunReloadParts(models, state, gun);
    } else {
      muzzle.position.set(0, 0, isMarksman ? -0.59 : isSmg ? -0.365 : -0.415);
      ejection.position.set(0.022, 0.004, isSmg ? -0.039 : isMarksman ? -0.052 : -0.048);
      animateRifleReloadParts(models, state, magazinePose);
    }
    toss(state, gun, models.support);
    handRecovery.after();
    if (carbineGroup.visible) stepSling(gun, dt);
    animateFingers(state, isShotgun);
    solveSupportArm(gun, models.loader.visible ? models.loader : models.support, state, bodyRig);
    solveGripArm(gun, models.grip, state, bodyRig);
    updateCarbineSight(gun);
    updateMarksman?.(isMarksman);
    updateSmg?.(isSmg);
    root.updateMatrixWorld(true);
  }
  update({}, 0);
  return {
    root,
    gun,
    update,
    muzzle,
    ejection,
    tip,
    magazineRelease,
    clothing,
  };
}

/** Loads the viewmodel parts, lens texture and casing material, then assembles the viewmodel. */
export async function loadWeaponViewmodel(assetBase: any) {
  const [models, lensTexture, casingMaterial] = await Promise.all([
    loadViewmodelModels(assetBase),
    loadScopeLensCoatingTexture(assetBase),
    loadViewmodelZoneMaterial('cases', assetBase),
  ]);
  const viewmodel: any = assembleWeaponViewmodel(models, lensTexture);
  casingMaterial.vertexColors = true;
  viewmodel.casings = casingMaterial;
  for (const key of Object.keys(models)) {
    if (key.startsWith('shape')) delete models[key];
  }
  return viewmodel;
}
