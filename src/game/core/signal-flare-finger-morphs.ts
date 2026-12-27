import { BufferAttribute, Color, Group, LatheGeometry, Mesh, MeshStandardMaterial, Object3D, Quaternion, Vector2, Vector3 } from 'three';
import { smoothstepRange } from './weapon-viewmodel-pose';
import { cloneDynamicWeaponGeometry } from './packed-texture-loader-weapon-geometry';
import { t } from '../i18n';

/** Lathe profile of the flare tube: [height mm, radius mm, colour]. */
export const SIGNAL_FLARE_TUBE_PROFILE: [number, number, number][] = [
  [-117.5, 0, 2169882],
  [-117.5, 15, 4206373],
  [-117.1, 17, 7887171],
  [-116, 17.8, 6570803],
  [-114, 18, 11045482],
  [-112, 17.9, 6901303],
  [-111, 17.7, 4468508],
  [-110, 17.5, 10036756],
  [-106, 17.8, 11742747],
  [-86, 17.8, 12138529],
  [-85.7, 17.8, 7746596],
  [-85.5, 17.8, 14992522],
  [-83, 17.8, 15651736],
  [-82.8, 17.8, 11874842],
  [-10, 17.9, 11216917],
  [36, 17.9, 12464929],
  [50, 17.9, 10823189],
  [51, 17.7, 5776154],
  [52, 17.8, 12008740],
  [54, 18, 12927270],
  [78, 18, 12596252],
  [79.7, 18, 7611671],
  [80, 18, 14334599],
  [85, 18, 16113578],
  [94, 18, 15520928],
  [94.3, 18, 10433820],
  [96, 18, 13518891],
  [97.8, 18, 14305582],
  [98.2, 18, 8266776],
  [99, 18, 16048035],
  [100.8, 18, 14795915],
  [101, 18, 9383192],
  [104, 17.9, 11874076],
  [104.6, 17.6, 5710358],
  [105.2, 18, 11828300],
  [107, 18, 13539674],
  [110, 17.7, 8934961],
  [112, 17, 3416604],
  [112.7, 15.7, 2299665],
  [112.7, 0, 2167307],
];

/** Lathes a profile into a mesh, optionally painting per-vertex colours with a darker seam column. */
export function latheFlareProfile(profile: number[][], segments: number, material: MeshStandardMaterial): Mesh {
  const geometry = new LatheGeometry(
    profile.map(([height, radius]) => new Vector2(radius * 0.001, height * 0.001)),
    segments,
  );
  const vertexCount = geometry.attributes.position.count;
  if (material.vertexColors) {
    const colors = new Float32Array(vertexCount * 3);
    const color = new Color();
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      const profileIndex = vertex % profile.length;
      const column = Math.floor(vertex / profile.length) % segments;
      const shade = column === 5 ? 0.73 : 1 + 0.067 * Math.sin(column * 11 + profileIndex * 0.7);
      color
        .set(profile[profileIndex][2])
        .multiplyScalar(shade)
        .toArray(colors, vertex * 3);
    }
    geometry.setAttribute('color', new BufferAttribute(colors, 3));
  }
  geometry.normalizeNormals();
  return new Mesh(geometry, material);
}

/** Builds the hand-held signal flare model: painted tube plus glowing tip. */
export function createSignalFlareModel(): Group {
  const flare = new Group();
  const tube = latheFlareProfile(SIGNAL_FLARE_TUBE_PROFILE, 24, new MeshStandardMaterial({ vertexColors: true, roughness: 0.61, metalness: 0.08 }));
  const burningTip = latheFlareProfile(
    [
      [111, 14],
      [114, 14],
      [116, 12],
      [117.5, 7],
      [117.5, 0],
    ],
    18,
    new MeshStandardMaterial({ color: 16761484, emissive: 16724240, emissiveIntensity: 14 }),
  );
  tube.name = 'Flare tube';
  burningTip.name = 'Burning tip';
  flare.name = 'Signal flare';
  flare.add(tube, burningTip);
  return flare;
}

/** Throw progress at which the flare leaves the hand. */
export const FLARE_RELEASE_PROGRESS = 0.15 / 0.41;
export const flareHandRotationScratch = new Quaternion();
export const flareHandYawScratch = new Quaternion();
export const flareHandRollScratch = new Quaternion();
export const flareArmInverseScratch = new Quaternion();
export const flareGripPointScratch = new Vector3();
export const { PI: FLARE_PI, tan: flareTan } = Math;

/** Adds the flare to the viewmodel and returns `toss`, which poses flare and support hand through the throw. */
export function createFlareToss(viewmodel: any): { toss: (state: any, arm: any, hand: any) => void; tip: Object3D } {
  const flare = createSignalFlareModel();
  const tip = new Object3D();
  tip.name = 'Ignition point';
  tip.position.y = 0.1175;
  flare.add(tip);
  viewmodel.add(flare);
  function toss(state: any, arm: any, hand: any): void {
    const progress = state.throw ?? 0;
    tip.visible = flare.visible = progress > 0.202 && progress + 1e-7 < FLARE_RELEASE_PROGRESS;
    tip.userData.spill = tip.visible ? smoothstepRange(progress, 0.181, FLARE_RELEASE_PROGRESS) : 0;
    if (!progress) return;
    const grip = smoothstepRange(progress, 0, 0.218) * (1 - smoothstepRange(progress, 0.564, 1));
    const draw = smoothstepRange(progress, 0.215, 0.346);
    const reach = smoothstepRange(progress, 0.217, 0.527);
    const reachAtRelease = smoothstepRange(FLARE_RELEASE_PROGRESS, 0.217, 0.527);
    const release = smoothstepRange(progress, FLARE_RELEASE_PROGRESS, 0.534);
    const settle = smoothstepRange(progress, 0.51, 0.89);
    const undrawn = 1 - draw;
    const reachFromRelease = (reach - reachAtRelease) / (1 - reachAtRelease);
    const x = -0.16 - 0.034 * undrawn + 0.069 * release;
    const y = -0.19 - 0.106 * undrawn + 0.092 * release - 0.055 * settle;
    const viewmodelFov = 62 - (state.weapon === 'marksman' ? 19 : 7) * (state.ads ?? 0);
    const fovRatio = flareTan(((state.fov ?? 74) * FLARE_PI) / 360) / flareTan((viewmodelFov * FLARE_PI) / 360);
    const releaseDepth = 0.28 * fovRatio;
    const throwDepth = Math.min(0.197 * fovRatio, 0.602 - releaseDepth);
    const startDepth = 0.271 + 0.014 * smoothstepRange(fovRatio, 0.93, 1.86);
    const drawDepth = ((releaseDepth - startDepth) * (1 - reachAtRelease)) / reachAtRelease;
    const z = -releaseDepth - (reachFromRelease < 0 ? drawDepth : throwDepth) * reachFromRelease;
    flare.position.set(x, y, z);
    flare.rotation.set(0.044 * undrawn, 0.42 - 0.37 * undrawn + 0.31 * release, -0.21 * undrawn - 0.23 * release, 'YXZ');
    flareGripPointScratch.set(-0.001, -0.012, 0.003).applyQuaternion(flare.quaternion).add(flare.position);
    flareArmInverseScratch.copy(arm.quaternion).invert();
    flareGripPointScratch.sub(arm.position).applyQuaternion(flareArmInverseScratch);
    flareHandRotationScratch.setFromAxisAngle({ x: 1, y: 0, z: 0 }, FLARE_PI * 0.5 - 0.75 * release);
    flareHandYawScratch.setFromAxisAngle({ x: 0, y: 1, z: 0 }, (1.02 + 0.45 * undrawn) * (1 - release) - 0.38 * release);
    flareHandRollScratch.setFromAxisAngle({ x: 0, y: 0, z: 1 }, -0.648 * smoothstepRange(progress, FLARE_RELEASE_PROGRESS, 0.578));
    flareHandRotationScratch.premultiply(flareHandYawScratch).premultiply(flare.quaternion).premultiply(flareHandRollScratch).premultiply(flareArmInverseScratch);
    hand.position.lerp(flareGripPointScratch, grip);
    hand.quaternion.slerp(flareHandRotationScratch, grip);
    const dip = (1 - grip) * (1 - (1 - grip) ** 11);
    hand.position.y -= (progress < FLARE_RELEASE_PROGRESS ? 0.057 : 0.092) * dip;
    hand.position.x -= (progress < FLARE_RELEASE_PROGRESS ? 0.013 : 0.013 + 0.045 * smoothstepRange(grip, 0, 0.24)) * dip;
  }
  return { toss, tip };
}

/**
 * Returns a function that curls a support-hand finger by bending a subdivided
 * copy of its mesh around two knuckle lines.
 */
export function createFingerCurlMorph(digit: any, pump: any): (curl: number) => void {
  const mesh = digit.children[0];
  const restGeometry = mesh.geometry;
  const bentGeometry = cloneDynamicWeaponGeometry(restGeometry, 0.055);
  const position = bentGeometry.attributes.position;
  const normal = bentGeometry.attributes.normal;
  const restPositions = restGeometry.attributes.position.array;
  const restNormals = restGeometry.attributes.normal.array;
  const knuckleWeights = new Float32Array(position.count);
  const tipWeights = new Float32Array(position.count);
  const knuckleX = 0.0185;
  const knuckleY = pump ? -0.0414 : -0.0345;
  const tipJointX = pump ? 0.0356 : 0.032;
  const tipJointY = knuckleY + 0.0192;
  for (let vertex = 0; vertex < position.count; vertex++) {
    const x = position.getX(vertex);
    const y = position.getY(vertex);
    knuckleWeights[vertex] = smoothstepRange(x + 0.296 * (y - knuckleY), 0.007, 0.03);
    tipWeights[vertex] = smoothstepRange(y + 0.161 * (x - tipJointX), tipJointY - 0.009, tipJointY + 0.011) * smoothstepRange(x, 0.009, 0.021);
  }
  let appliedCurl = -1;
  return (curl: number): void => {
    mesh.geometry = curl > 0 ? bentGeometry : restGeometry;
    if (!curl || curl === appliedCurl) return;
    appliedCurl = curl;
    for (let vertex = 0; vertex < position.count; vertex++) {
      if (!knuckleWeights[vertex] && !tipWeights[vertex]) continue;
      const knuckleAngle = -0.69 * knuckleWeights[vertex] * curl;
      const tipAngle = -0.462 * tipWeights[vertex] * curl;
      const knuckleSin = Math.sin(knuckleAngle);
      const knuckleCos = Math.cos(knuckleAngle);
      const tipSin = Math.sin(tipAngle);
      const tipCos = Math.cos(tipAngle);
      const offset = vertex * 3;
      const fromTipX = restPositions[offset] - tipJointX;
      const fromTipY = restPositions[offset + 1] - tipJointY;
      const fromKnuckleX = fromTipX * tipCos - fromTipY * tipSin + tipJointX - knuckleX;
      const fromKnuckleY = fromTipX * tipSin + fromTipY * tipCos + tipJointY - knuckleY;
      position.array[offset] = fromKnuckleX * knuckleCos - fromKnuckleY * knuckleSin + knuckleX;
      position.array[offset + 1] = fromKnuckleX * knuckleSin + fromKnuckleY * knuckleCos + knuckleY;
      const totalSin = knuckleSin * tipCos + tipSin * knuckleCos;
      const totalCos = knuckleCos * tipCos - knuckleSin * tipSin;
      normal.array[offset] = restNormals[offset] * totalCos - restNormals[offset + 1] * totalSin;
      normal.array[offset + 1] = restNormals[offset] * totalSin + restNormals[offset + 1] * totalCos;
    }
    position.needsUpdate = normal.needsUpdate = true;
  };
}

/** Returns a function that rotates `object` about a fixed pivot point (roll, then optional pitch, yaw and z shift). */
export function createPivotRotator(
  object: any,
  pivotX: number,
  pivotY: number,
  pivotZ: number,
): (roll: number, pitch?: number, yaw?: number, shiftZ?: number) => void {
  const pivot = new Vector3(pivotX, pivotY, pivotZ);
  return (roll: number, pitch = 0, yaw = 0, shiftZ = 0): void => {
    object.rotation.set(pitch, yaw, roll, 'YXZ');
    object.position.copy(pivot).applyQuaternion(object.quaternion).negate().add(pivot);
    object.position.z += shiftZ;
  };
}

/** Returns a function that blends the trigger finger's mesh between its squeezed shape and the given rest shape. */
export function createTriggerFingerBlend(finger: any, restFinger: any): (blend: number) => void {
  const geometry = finger.children[0].geometry;
  const position = geometry.attributes.position;
  const normal = geometry.attributes.normal;
  const restAttributes = restFinger.children[0].geometry.attributes;
  const basePositions = position.array.slice();
  const baseNormals = normal.array.slice();
  const restPositions = restAttributes.position.array;
  const restNormals = restAttributes.normal.array;
  if (basePositions.length !== restPositions.length) throw Error(t('Incompatible trigger finger geometry'));
  const bulge = new Float32Array(position.count);
  for (let vertex = 0; vertex < bulge.length; vertex++) {
    const z = basePositions[3 * vertex + 2];
    bulge[vertex] = 0.0198 * smoothstepRange(z, 0.043, -0.012);
  }
  geometry.userData.dynamic = true;
  geometry.boundingSphere.radius += 0.05;
  let appliedBlend = 0;
  return (blend: number): void => {
    if (blend < 1e-7) blend = 0;
    else if (blend > 1 - 1e-7) blend = 1;
    if (blend === appliedBlend) return;
    appliedBlend = blend;
    const keep = 1 - blend;
    const arc = 4 * blend * keep;
    const late = smoothstepRange(blend, 0.336, 0.985);
    for (let offset = 0; offset < basePositions.length; offset += 3) {
      position.array[offset] = basePositions[offset] * keep + restPositions[offset] * blend + bulge[offset / 3] * arc;
      position.array[offset + 1] = basePositions[offset + 1] * (1 - late) + restPositions[offset + 1] * late;
      position.array[offset + 2] = basePositions[offset + 2] * (1 - late) + restPositions[offset + 2] * late;
      const normalX = baseNormals[offset] * keep + restNormals[offset] * blend;
      const normalY = baseNormals[offset + 1] * keep + restNormals[offset + 1] * blend;
      const normalZ = baseNormals[offset + 2] * keep + restNormals[offset + 2] * blend;
      const invLength = 1 / Math.sqrt(Math.max(normalX * normalX + normalY * normalY + normalZ * normalZ, 1e-12));
      normal.array[offset] = Math.fround(normalX) * invLength;
      normal.array[offset + 1] = Math.fround(normalY) * invLength;
      normal.array[offset + 2] = Math.fround(normalZ) * invLength;
    }
    position.needsUpdate = true;
    normal.needsUpdate = true;
  };
}
