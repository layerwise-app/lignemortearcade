import {
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  RepeatWrapping,
  SRGBColorSpace,
  Vector3,
} from 'three';
import type { BufferGeometry, Mesh, Object3D, Texture } from 'three';
import { WEAPON_ASSET_URL, attachWeaponShadowIndices, buildWeaponPartGroups, cloneDynamicWeaponGeometry, loadPackedTexture, parseWeaponGeometryHeader } from './packed-texture-loader-weapon-geometry';
import { t } from '../i18n';

/** Called for every viewmodel texture once it is decoded; the flag is true for colour (sRGB) maps. */
export type ViewmodelTextureCallback = (texture: Texture, isColor: boolean) => void;

/** A hand grip: where the palm sits and how it is turned, in the space of the held part. */
export interface HandGripPose {
  position: Vector3;
  rotation: Quaternion;
}

/** Applies a glove part's grip morph: `blend` 0 restores the open hand, `curl` drives the finger rotation. */
export type GlovePartMorph = (blend: number, curl: number) => void;

/** Loads the rgb/normal/orm texture set of one viewmodel zone as a PBR material. */
export async function loadViewmodelZoneMaterial(zoneName: string, onTexture?: ViewmodelTextureCallback): Promise<MeshStandardMaterial> {
  const [colorMap, normalMap, ormMap] = await Promise.all(
    ['rgb', 'normal', 'orm'].map(async (channel) => {
      const texture = await loadPackedTexture(WEAPON_ASSET_URL + zoneName + '-' + channel + '.webp');
      if (channel === 'rgb') texture.colorSpace = SRGBColorSpace;
      texture.name = zoneName + ' ' + channel;
      texture.flipY = false;
      texture.anisotropy = 8;
      texture.wrapS = texture.wrapT = RepeatWrapping;
      onTexture?.(texture, channel === 'rgb');
      return texture;
    }),
  );
  return new MeshStandardMaterial({
    name: zoneName,
    map: colorMap,
    normalMap: normalMap,
    roughnessMap: ormMap,
    metalnessMap: ormMap,
    metalness: 1,
    roughness: 1,
  });
}

/** Loads one viewmodel geometry file with its zone materials and its optional shadow mesh file. */
export async function loadViewmodelGeometryFile(geometryFile: string, shadowFile: string, onTexture?: ViewmodelTextureCallback): Promise<any> {
  const shadowData = fetch(WEAPON_ASSET_URL + shadowFile)
    .then((response) => (response.ok ? response.arrayBuffer() : null))
    .catch(() => null);
  const geometryResponse = await fetch(WEAPON_ASSET_URL + geometryFile);
  if (!geometryResponse.ok) throw Error(t('Could not load viewmodel geometry'));
  const geometryData = await geometryResponse.arrayBuffer();
  const { meta } = parseWeaponGeometryHeader(geometryData);
  const zoneMaterials: Record<string, MeshStandardMaterial> = {};
  await Promise.all(
    meta.zones.map(async (zoneName: string) => {
      zoneMaterials[zoneName] = await loadViewmodelZoneMaterial(zoneName, onTexture);
    }),
  );
  const models = buildWeaponPartGroups(geometryData, zoneMaterials);
  await attachWeaponShadowIndices(models, geometryData, (await shadowData) as ArrayBuffer | undefined);
  return models;
}

/** Loads every viewmodel part (hands and weapons) into one name -> object table. */
export async function loadViewmodelModels(onTexture?: ViewmodelTextureCallback): Promise<any> {
  const [handModels, arsenalModels] = await Promise.all([
    loadViewmodelGeometryFile('models.bin', 'shadows.mesh', onTexture),
    loadViewmodelGeometryFile('arsenal.bin', 'arsenal.mesh', onTexture),
  ]);
  return Object.assign(handModels, arsenalModels);
}

/** Loads the coating texture of the marksman scope lens. */
export async function loadScopeLensCoatingTexture(onTexture?: ViewmodelTextureCallback): Promise<Texture> {
  const texture = await loadPackedTexture(WEAPON_ASSET_URL + 'lens.webp');
  texture.name = 'HV-2 optical coating';
  texture.flipY = false;
  texture.anisotropy = 4;
  texture.colorSpace = SRGBColorSpace;
  onTexture?.(texture, true);
  return texture;
}

export const HAND_PALM_ANCHOR = new Vector3(-0.068, -0.039, 0.088);
export const HAND_REST_FORWARD_AXIS = new Vector3(0.045, 0.012, -0.088).normalize();

/** Builds a rotation whose X axis is `forward` (normalised in place) and whose Z axis is forward x upHint. */
export function makeBasisFromForwardAndUp(forward: Vector3, upHint: Vector3): Matrix4 {
  const axisX = forward.normalize();
  const axisZ = new Vector3().crossVectors(axisX, upHint).normalize();
  const axisY = new Vector3().crossVectors(axisZ, axisX);
  return new Matrix4().makeBasis(axisX, axisY, axisZ);
}

export const HAND_REST_BASIS_INVERSE = makeBasisFromForwardAndUp(HAND_REST_FORWARD_AXIS, new Vector3(0, 0.009, -0.064)).transpose();

/** Describes a grip from three points measured on the held part: the palm, a point along the hand, and an up hint. */
export function makeHandGripPose(
  palm: [number, number, number],
  along: [number, number, number],
  upHint: [number, number, number],
): HandGripPose {
  const position = new Vector3(...palm);
  const basis = makeBasisFromForwardAndUp(new Vector3(...along).sub(position), new Vector3(...upHint));
  return { position: position, rotation: new Quaternion().setFromRotationMatrix(basis.multiply(HAND_REST_BASIS_INVERSE)) };
}

export const MAGAZINE_GRIP_POSE = makeHandGripPose([-0.071, -0.204, -0.041], [-0.033, -0.129, -0.097], [0, 0.062, -0.009]);
export const SHELL_GRIP_POSE = makeHandGripPose([-0.042, -0.091, 0.045], [-0.026, -0.026, 0], [0.005, 0.014, -0.062]);
export const handPalmOffsetScratch = new Vector3();

/** Places a hand so that its palm anchor lands on `palmPosition` with the given orientation. */
export function placeHandAtPalm(hand: Object3D, palmPosition: Vector3, orientation: Quaternion): void {
  hand.quaternion.copy(orientation);
  handPalmOffsetScratch.copy(HAND_PALM_ANCHOR).applyQuaternion(orientation);
  hand.position.copy(palmPosition).sub(handPalmOffsetScratch);
}

/** Joint pivot and full-curl rotation of one glove part, for the shell-loading grip or the magazine grip. */
export function getGlovePartCurlPivot(isShellGrip: boolean, part: string): { pivot: Vector3; rot: Quaternion } {
  const isThumb = part === 'thumb';
  const digit = Number(part.at(-1));
  const pivot = new Vector3();
  const rot = new Quaternion();
  if (part === 'palm') return { pivot: pivot, rot: rot };
  if (isShellGrip) {
    if (isThumb) {
      pivot.set(-0.04, -0.061, 0.042);
      rot.setFromAxisAngle(new Vector3(0, 0, 1), 0.42);
    } else {
      const knuckleDrop = [0, 0.0018, 0.0044, 0.01191][digit];
      pivot.set(-0.023 - 0.00134 * digit, -0.0215 - knuckleDrop, [-0.0274, -0.00627, 0.01454, 0.03421][digit]);
      rot.setFromAxisAngle(new Vector3(0, 0, 1), -0.71 + 0.062 * digit);
    }
  } else if (isThumb) {
    pivot.set(-0.058, -0.163, -0.051);
    rot.setFromAxisAngle(new Vector3(-0.33, -0.77, 0).normalize(), 0.58);
  } else {
    const knuckleY = [-0.098, -0.1193, -0.1402, -0.1598][digit];
    const knuckleZ = -0.07036 - 1.54 * (knuckleY + 0.069) ** 2;
    pivot.set(-0.0322, knuckleY - 0.0016, knuckleZ - 0.0221);
    rot.setFromAxisAngle(new Vector3(0, 1, 0), 1.25 - 0.09 * digit);
  }
  return { pivot: pivot, rot: rot };
}

/** Everything needed to carry one glove part from the open hand to its grip target. */
export function getGlovePartGripTransform(
  isShellGrip: boolean,
  part: string,
): { origin: Vector3; pivot: Vector3; quaternion: Quaternion; rot: Quaternion; inv: Quaternion; pose: HandGripPose } {
  const { pivot, rot } = getGlovePartCurlPivot(isShellGrip, part);
  const pose: HandGripPose = isShellGrip ? SHELL_GRIP_POSE : MAGAZINE_GRIP_POSE;
  const inversePoseRotation = pose.rotation.clone().invert();
  const origin = new Vector3();
  const quaternion = new Quaternion();
  if (part === 'palm') {
    origin.copy(HAND_PALM_ANCHOR);
    pivot.copy(pose.position);
  } else {
    const isThumb = part === 'thumb';
    const digit = Number(part.at(-1));
    if (isThumb) {
      origin.set(-0.055, -0.027, isShellGrip ? 0.062 : 0.061);
    } else {
      origin.set(-0.021, isShellGrip ? -0.035 : -0.027, [-0.03225, -0.01065, 0.01043, 0.03023][digit]);
    }
    const targetUp = isThumb ? new Vector3(0, 0, -1) : isShellGrip ? new Vector3(0, 0, 1) : new Vector3(0, -1, 0);
    const targetForward = isThumb
      ? isShellGrip
        ? new Vector3(0.42, 0.88, 0.12)
        : new Vector3(0.4, 0.74, 0.38)
      : isShellGrip
        ? new Vector3(1, 0.02, -0.013)
        : new Vector3(0.42, 0.07, -0.83);
    const restBasis = isThumb
      ? makeBasisFromForwardAndUp(new Vector3(0.35, 0.42, -0.75), new Vector3(0, -1, 0))
      : makeBasisFromForwardAndUp(new Vector3(1, -0.28, -0.087), new Vector3(0, 0, 1));
    quaternion
      .setFromRotationMatrix(makeBasisFromForwardAndUp(targetForward, targetUp).multiply(restBasis.transpose()))
      .premultiply(inversePoseRotation);
  }
  return { origin: origin, pivot: pivot, quaternion: quaternion, rot: rot, inv: inversePoseRotation, pose: pose };
}

export const GLOVE_IDENTITY_ROTATION = new Quaternion();

/**
 * Prepares the vertex morph of one glove part between the open hand mesh and its grip target mesh,
 * and returns the function that applies it.
 */
export function createGlovePartMorph(partMesh: Mesh, targetShape: Object3D, isShellGrip: boolean, part: string): GlovePartMorph {
  const baseGeometry = partMesh.geometry;
  const baseAttributes: any = baseGeometry.attributes;
  const targetAttributes: any = (targetShape.children[0] as Mesh).geometry.attributes;
  const { origin, pivot, quaternion, rot, inv, pose } = getGlovePartGripTransform(isShellGrip, part);
  const vertexCount: number = baseAttributes.position.count;
  if (vertexCount !== targetAttributes.position.count) throw Error(t('Glove target mismatch {part}', { part }));
  const morphGeometry: BufferGeometry = cloneDynamicWeaponGeometry(baseGeometry, 0);
  morphGeometry.boundingSphere!.center.sub(origin);
  const scratch = new Vector3();
  const targetPositions = new Float32Array(vertexCount * 3);
  const targetNormals = new Float32Array(vertexCount * 3);
  const toPartSpace = quaternion.clone().invert().multiply(inv);
  const grippedPosition = pivot.clone().sub(pose.position).applyQuaternion(inv).add(HAND_PALM_ANCHOR);
  const curlRotation = inv.clone().multiply(rot).multiply(pose.rotation);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    scratch
      .fromBufferAttribute(targetAttributes.position, vertex)
      .sub(pivot)
      .applyQuaternion(toPartSpace)
      .toArray(targetPositions, 3 * vertex);
    morphGeometry.boundingSphere!.expandByPoint(scratch);
    scratch
      .fromBufferAttribute(targetAttributes.normal, vertex)
      .applyQuaternion(toPartSpace)
      .toArray(targetNormals, 3 * vertex);
  }
  morphGeometry.boundingSphere!.radius += 25e-6;
  const morphPosition: any = morphGeometry.attributes.position;
  const morphNormal: any = morphGeometry.attributes.normal;
  const basePositions = baseAttributes.position.array;
  const baseNormals = baseAttributes.normal.array;
  const blendedRotation = new Quaternion();
  let appliedBlend = -1;
  let appliedCurl = -1;
  let morphed = false;
  return (blend: number, curl: number) => {
    if (!blend) {
      if (morphed) {
        if (partMesh.geometry === morphGeometry) partMesh.geometry = baseGeometry;
        partMesh.position.set(0, 0, 0);
        partMesh.quaternion.identity();
        morphed = false;
      }
      return;
    }
    partMesh.geometry = morphGeometry;
    if (morphed && blend === appliedBlend && curl === appliedCurl) return;
    morphed = true;
    appliedCurl = curl;
    const targetWeight = blend;
    const baseWeight = 1 - blend;
    blendedRotation.identity().slerp(curlRotation, curl).multiply(quaternion).slerp(GLOVE_IDENTITY_ROTATION, baseWeight);
    partMesh.quaternion.copy(blendedRotation);
    partMesh.position.copy(origin).lerp(grippedPosition, targetWeight);
    if (blend !== appliedBlend) {
      appliedBlend = blend;
      for (let offset = 0; offset < vertexCount * 3; offset += 3) {
        morphPosition.array[offset] = (basePositions[offset] - origin.x) * baseWeight + targetPositions[offset] * targetWeight;
        morphPosition.array[offset + 1] =
          (basePositions[offset + 1] - origin.y) * baseWeight + targetPositions[offset + 1] * targetWeight;
        morphPosition.array[offset + 2] =
          (basePositions[offset + 2] - origin.z) * baseWeight + targetPositions[offset + 2] * targetWeight;
        const normalX = baseNormals[offset] * baseWeight + targetNormals[offset] * targetWeight;
        const normalY = baseNormals[offset + 1] * baseWeight + targetNormals[offset + 1] * targetWeight;
        const normalZ = baseNormals[offset + 2] * baseWeight + targetNormals[offset + 2] * targetWeight;
        const inverseLength = 1 / Math.sqrt(Math.max(1e-5, normalX * normalX + normalY * normalY + normalZ * normalZ));
        morphNormal.array[offset] = normalX * inverseLength;
        morphNormal.array[offset + 1] = normalY * inverseLength;
        morphNormal.array[offset + 2] = normalZ * inverseLength;
      }
      morphPosition.needsUpdate = morphNormal.needsUpdate = true;
    }
  };
}

/**
 * Builds the grip morph of a whole glove (palm, thumb, four fingers) for the shell-loading hand or the
 * magazine hand. The returned function re-parents the parts to the active hand and applies the morph.
 */
export function createGloveGripMorph(
  rig: any,
  gloveParts: Object3D[],
  isShellGrip: boolean,
): (blend: number, fingerCurl: number, thumbCurl: number) => void {
  const partNames = ['palm', 'thumb', 'digit0', 'digit1', 'digit2', 'digit3'];
  const partMorphs = gloveParts.map((glovePart: any, index) => {
    const targetShape = rig[(isShellGrip ? 'shapeLoad' : 'shapeMag') + partNames[index]];
    const partMesh = glovePart.isMesh ? glovePart : glovePart.children[0];
    return createGlovePartMorph(partMesh, targetShape, isShellGrip, partNames[index]);
  });
  return (blend: number, fingerCurl: number, thumbCurl: number) => {
    const hand = isShellGrip && rig.loader.visible ? rig.loader : rig.support;
    if (gloveParts[0].parent !== hand) hand.add(...gloveParts);
    const curlSpread = fingerCurl * (1 - fingerCurl);
    for (let index = 0; index < partMorphs.length; index++)
      partMorphs[index](blend, index === 0 ? 0 : index === 1 ? thumbCurl : fingerCurl + (3.5 - index) * 0.208 * curlSpread);
  };
}
