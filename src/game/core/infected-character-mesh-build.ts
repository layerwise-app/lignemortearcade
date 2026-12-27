import {
  Bone,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  SRGBColorSpace,
  Skeleton,
  SkinnedMesh,
  Sphere,
  Vector2,
  Vector3,
} from 'three';
import type { Color, Object3D, Texture } from 'three';
import { MeshoptDecoder } from 'meshoptimizer';
import { ENEMY_JOINT_REST_POSITIONS, SKELETON_JOINT_NAMES } from './skeleton-rest-train-wake-kick';
import { loadPackedTexture } from './packed-texture-loader-weapon-geometry';
import { buildWoundTriangleBatches } from './infected-wound-patches';
import { InfectedGazeRig, createLongHairRig, getLooseFibreGeometry } from './infected-gaze-hair-rig';
import { createSeveredHeadBody } from './enemy-headgear-severed-skin';
import { t } from '../i18n';

/** The colour, normal and ORM textures of one material, in the shape MeshStandardMaterial takes. */
interface InfectedTextureSet {
  map: Texture;
  normalMap: Texture;
  metalnessMap: Texture;
  roughnessMap: Texture;
}

/** The infected types, in the order of the skeleton table. */
export const INFECTED_TYPES: string[] = Object.keys(ENEMY_JOINT_REST_POSITIONS);
/** Section names of a character mesh file: one shared skin, then four sections for each of three variants. */
export const CHARACTER_MESH_SECTIONS: string[] = ['skin', ...Array(3).fill(['cloth', 'anatomy', 'face', 'gear']).flat()];

/** Parses a character `.bin` file into its three variants, each a list of five geometries (skin, cloth, anatomy, face, gear). */
export function parseCharacterMeshFile(buffer: ArrayBuffer): BufferGeometry[][] {
  const view = new DataView(buffer);
  if (view.getUint32(0) !== 1280127026) throw Error(t('Unsupported character mesh'));
  const sectionCount = view.getUint32(4, true);
  if (sectionCount !== CHARACTER_MESH_SECTIONS.length) throw Error(t('Missing character mesh sections'));
  let offset = 8;
  const sections: BufferGeometry[] = [];
  for (let section = 0; section < sectionCount; section++) {
    const vertexCount = view.getUint32(offset, true);
    const indexCount = view.getUint32(offset + 4, true);
    offset += 8;
    const positions = new Float32Array(3 * vertexCount);
    const normals = new Float32Array(3 * vertexCount);
    const uvs = new Float32Array(2 * vertexCount);
    const skinIndices = new Uint16Array(4 * vertexCount);
    const skinWeights = new Float32Array(4 * vertexCount);
    for (let vertex = 0; vertex < vertexCount; vertex++, offset += 24) {
      for (let axis = 0; axis < 3; axis++) {
        positions[3 * vertex + axis] = view.getInt16(offset + axis * 2, true) / 8192;
        normals[3 * vertex + axis] = view.getInt16(offset + 6 + axis * 2, true) / 32767;
      }
      for (let axis = 0; axis < 2; axis++) uvs[2 * vertex + axis] = view.getUint16(offset + 12 + axis * 2, true) / 65535;
      for (let slot = 0; slot < 4; slot++) {
        skinIndices[4 * vertex + slot] = view.getUint8(offset + 16 + slot);
        skinWeights[4 * vertex + slot] = view.getUint8(offset + 20 + slot) / 255;
      }
    }
    const geometry = new BufferGeometry();
    geometry.name = CHARACTER_MESH_SECTIONS[section];
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
    geometry.setAttribute('skinIndex', new BufferAttribute(skinIndices, 4));
    geometry.setAttribute('skinWeight', new BufferAttribute(skinWeights, 4));
    geometry.setIndex(new BufferAttribute(new Uint16Array(buffer, offset, indexCount).slice(), 1));
    offset += indexCount * 2;
    sections.push(geometry);
  }
  if (view.getUint32(offset) !== 1380401713) throw Error(t('Unknown character color stream'));
  offset += 4;
  for (const geometry of sections.slice(1)) {
    const colors = new Float32Array(geometry.attributes.position.count * 3);
    for (let n = 0; n < colors.length; n++) colors[n] = view.getUint8(offset++) / 255;
    geometry.setAttribute('color', new BufferAttribute(colors, 3));
  }
  const variants = [0, 1, 2].map((variant) => [sections[0], ...sections.slice(1 + variant * 4, 5 + variant * 4)]);
  if (offset !== buffer.byteLength) throw Error(t('Incomplete character mesh'));
  return variants;
}

/** Reads `far.mesh`: a reduced index buffer for every character geometry, stored as `userData.farIndex`. */
export function applyDistantCharacterIndices(characters: any[], buffer: ArrayBuffer): void {
  const view = new DataView(buffer);
  let offset = 0;
  for (const character of characters)
    for (const geometry of new Set<BufferGeometry>(character.variants.flat())) {
      const vertexCount = view.getUint16(offset, true);
      const usedVertexCount = view.getUint16(offset + 2, true);
      const indexCount = view.getUint32(offset + 4, true);
      const encodedSize = view.getUint32(offset + 8, true);
      if (
        vertexCount !== geometry.attributes.position.count ||
        usedVertexCount > vertexCount ||
        indexCount % 3 ||
        indexCount > (geometry.index as BufferAttribute).count
      )
        throw Error(t('Mismatched distant character mesh'));
      const vertexRemap = new Uint16Array(buffer, offset + 12, usedVertexCount);
      offset += 12 + 2 * usedVertexCount;
      const farIndex = new Uint16Array(indexCount);
      MeshoptDecoder.decodeIndexBuffer(new Uint8Array(farIndex.buffer), indexCount, 2, new Uint8Array(buffer, offset, encodedSize));
      for (let n = 0; n < indexCount; n++) farIndex[n] = vertexRemap[farIndex[n]];
      geometry.userData.farIndex = farIndex;
      offset += encodedSize + (encodedSize % 2);
    }
  if (offset !== buffer.byteLength) throw Error(t('Incomplete distant character mesh'));
}

export async function fetchDistantCharacterMesh(baseUrl: string): Promise<ArrayBuffer> {
  const [response] = await Promise.all([fetch(baseUrl + 'far.mesh'), MeshoptDecoder.ready]);
  if (!response.ok) throw Error(t('Failed to load distant characters'));
  return response.arrayBuffer();
}

/** Loads `<url>.webp`, `<url>-n.webp` and `<url>-orm.webp` as one material's textures. */
export async function loadInfectedTextureSet(
  url: string,
  onTexture?: (texture: Texture, isColor: boolean) => void,
): Promise<InfectedTextureSet> {
  const [map, normalMap, ormMap] = await Promise.all(
    ['', '-n', '-orm'].map(async (suffix) => {
      const texture = await loadPackedTexture(url + suffix + '.webp');
      texture.name = url + suffix;
      texture.flipY = false;
      texture.anisotropy = 4;
      if (!suffix) {
        texture.colorSpace = SRGBColorSpace;
      }
      onTexture?.(texture, !suffix);
      return texture;
    }),
  );
  return { map, normalMap, metalnessMap: ormMap, roughnessMap: ormMap };
}

/** Loads the meshes and the skin and cloth textures of one infected type. */
export async function loadInfectedType(
  type: string,
  baseUrl: string,
  onTexture?: (texture: Texture, isColor: boolean) => void,
): Promise<any> {
  const url = baseUrl + type;
  const [variants, skin, cloth] = await Promise.all([
    fetch(url + '.bin').then(async (response) => {
      if (!response.ok) throw Error(t('Failed to load infected {type}', { type }));
      return parseCharacterMeshFile(await response.arrayBuffer());
    }),
    loadInfectedTextureSet(url + '-skin', onTexture),
    loadInfectedTextureSet(url + '-cloth', onTexture),
  ]);
  return { type, variants, skin, cloth };
}

/** Clothing variant that goes with a look index 0..8, so that the nine looks pair every body with every outfit. */
export const clothVariantOfLook = (look: number): number => ((look % 3) + Math.floor(look / 3)) % 3;

/** Builds the scene graph of one infected: skeleton, eye and hair rigs, equipment, materials and skinned meshes. */
export function buildInfectedModel(
  character: any,
  seed: number,
  look: number = (seed >>> 0) % 9,
  swatch: number = (seed >>> 0) % 8,
): any {
  const { type, variants, skin, cloth, faces, gear, anatomy } = character;
  const bodyVariant = look % 3;
  const clothVariant = clothVariantOfLook(look);
  const clothGeometries = variants[clothVariant];
  const bodyGeometries = variants[bodyVariant];
  const geometries: BufferGeometry[] = [
    bodyGeometries[0],
    clothGeometries[1],
    bodyGeometries[2],
    bodyGeometries[3],
    clothGeometries[4],
  ];
  const root = new Group();
  root.name = type;
  const bones: Bone[] = SKELETON_JOINT_NAMES.map((name: string) => {
    const bone = new Bone();
    bone.name = name;
    bone.position.fromArray(ENEMY_JOINT_REST_POSITIONS[type][name]);
    root.add(bone);
    return bone;
  });
  buildWoundTriangleBatches(geometries[3]);
  const gaze = new InfectedGazeRig(geometries[2], geometries[3], type, seed);
  bones.push(...gaze.eyes, ...gaze.lids);
  root.add(...gaze.eyes, ...gaze.lids);
  const hair = createLongHairRig(geometries[2], type, bodyVariant, bones.length + 1);
  const equipment = createSeveredHeadBody(geometries[4], type, bones.length, bodyVariant);
  if (equipment) {
    bones.push(equipment.bone);
    root.add(equipment.bone);
  }
  if (hair) {
    if (!equipment) {
      bones.push(bones[SKELETON_JOINT_NAMES.indexOf('head')]);
    }
    bones.push(...hair.bones);
    root.add(...hair.bones);
  }
  root.updateMatrixWorld(true);
  const skeleton = new Skeleton(bones);
  const skinMaterial = new MeshStandardMaterial({
    ...skin,
    side: DoubleSide,
    vertexColors: true,
    roughness: 1.07,
    metalness: 1,
    normalScale: new Vector2(0.76, 0.76),
  });
  const clothMaterial = new MeshStandardMaterial({
    ...cloth,
    vertexColors: true,
    side: DoubleSide,
    roughness: 1.04,
    metalness: 1,
    normalScale: new Vector2(0.85, 0.85),
  });
  const anatomyMaterial = new MeshStandardMaterial({
    ...anatomy,
    side: DoubleSide,
    vertexColors: true,
    roughness: 1,
    metalness: 0,
    alphaTest: 0.38,
    normalScale: new Vector2(0.76, 0.76),
  });
  const clothSwatches: Record<string, number[]> = {
    shambler: [14868952, 8429985, 13410941, 6322841, 8225383, 13678509, 6719605, 11176063],
    runner: [16777215, 16105896, 12643301, 14938265, 11974847, 14861180, 16357507, 13292465],
    brute: [16777215, 12236446, 8621208, 12108712, 13747093, 8557460, 13881285, 10528180],
  };
  clothMaterial.color.setHex(clothSwatches[type][swatch]);
  const faceMaterial = new MeshStandardMaterial({
    ...(bodyVariant ? faces : skin),
    vertexColors: true,
    side: DoubleSide,
    roughness: 1.07,
    metalness: 1,
    normalScale: new Vector2(0.76, 0.76),
  });
  const skinTones = [16774636, 15460579, 16116698, 15134446, 13812665, 14209477, 14208204, 15193278];
  skinMaterial.color.setHex(skinTones[(seed >>> 8) & 7]);
  faceMaterial.color.copy(skinMaterial.color);
  const gearMaterial = new MeshStandardMaterial({
    ...gear,
    vertexColors: true,
    side: DoubleSide,
    roughness: 1,
    metalness: 1,
    alphaTest: 0.39,
    normalScale: new Vector2(0.78, 0.78),
  });
  const materials = [skinMaterial, clothMaterial, anatomyMaterial, faceMaterial, gearMaterial];
  const meshes = geometries.map((geometry, index) => {
    buildWoundTriangleBatches(geometry);
    const mesh = new SkinnedMesh(geometry, materials[index]);
    mesh.name = type + '/' + geometry.name;
    mesh.userData.noShadow = geometry.name === 'anatomy';
    mesh.castShadow = !mesh.userData.noShadow;
    mesh.receiveShadow = true;
    mesh.boundingSphere = new Sphere(new Vector3(0, 0.74, 0), 2.45);
    mesh.bind(skeleton, new Matrix4());
    root.add(mesh);
    return mesh;
  });
  return { root, bones, skeleton, materials, equipment, gaze, hair, meshes };
}

export const fibreWorldRotationScratch = new Quaternion();
export const fibreWorldRotationInverseScratch = new Quaternion();
export const fibreSwingScratch = new Quaternion();
export const fibreRootWorldScratch = new Vector3();
export const fibreRestWorldScratch = new Vector3();
export const fibreDirectionScratch = new Vector3();
export const fibreSpringScratch = new Vector3();
export const fibreRestTipScratch = new Vector3();

/** Builds the loose hair and frayed-cloth geometry of every variant ahead of time. */
export function prebuildLooseFibreGeometry(character: any): void {
  for (let variant = 0; variant < character.variants.length; variant++) {
    getLooseFibreGeometry(character.type, variant, character.variants[variant][3], true);
    getLooseFibreGeometry(character.type, variant, character.variants[variant][1], false);
  }
}

/** One loose-fibre mesh (hair strands or cloth fray): guide bones that follow the body, with spring-driven free ends. */
export class LooseFibreMesh {
  declare guide: any[];
  declare hair: boolean;
  declare mesh: SkinnedMesh<BufferGeometry, MeshStandardMaterial>;
  declare bones: Bone[];
  declare moves: ({ tip: Vector3; velocity: Vector3; last: Vector3 } | null)[];
  declare time: any;

  constructor(parent: Object3D, character: any, variantIndex: number, isHair: boolean, clothColor: Color) {
    const sourceGeometry = character.variants[variantIndex][isHair ? 3 : 1];
    const { geometry, guides } = getLooseFibreGeometry(character.type, variantIndex, sourceGeometry, isHair);
    this.guide = guides;
    this.hair = isHair;
    const bones: Bone[] = guides.map((guide: any, index: number) => {
      const bone = new Bone();
      bone.position.copy(guide.bind);
      bone.name = (isHair ? 'lock' : 'panel') + (guide.key || index);
      parent.add(bone);
      return bone;
    });
    const material = new MeshStandardMaterial({
      ...character.fibres,
      side: DoubleSide,
      roughness: isHair ? 1.46 : 1,
      metalness: isHair ? 0 : 1,
      vertexColors: true,
      alphaTest: isHair ? 0.33 : 0.43,
      normalScale: isHair ? new Vector2(0.52, 0.52) : new Vector2(0.77, 0.77),
    });
    if (!isHair) {
      material.color.copy(clothColor).lerp({ r: 1, g: 1, b: 1 } as any, 0.28);
    }
    const mesh = new SkinnedMesh(geometry as BufferGeometry, material);
    mesh.name = character.type + (isHair ? '/strands' : '/fray');
    mesh.userData.noShadow = true;
    mesh.receiveShadow = true;
    mesh.boundingSphere = new Sphere(new Vector3(0, 0.74, 0), 2.45);
    const inverses: Matrix4[] = guides.map((guide: any) =>
      new Matrix4().makeTranslation(-guide.bind.x, -guide.bind.y, -guide.bind.z),
    );
    mesh.bind(new Skeleton(bones, inverses), new Matrix4());
    parent.add(mesh);
    this.mesh = mesh;
    this.bones = bones;
    this.moves = guides.map((guide: any) =>
      guide.key ? null : { tip: new Vector3(), velocity: new Vector3(), last: new Vector3() },
    );
  }

  update(pose: any, root: Object3D, time: number, floorY: number): void {
    const elapsed = time - this.time;
    this.time = time;
    const reset = !(elapsed >= 0 && elapsed < 0.12);
    const steps = reset ? 0 : Math.ceil(elapsed * 120);
    const stepTime = steps ? elapsed / steps : 0;
    for (let index = 0; index < this.bones.length; index++) {
      const bone = this.bones[index];
      const guide = this.guide[index];
      if (guide.key) {
        bone.scale.setScalar(guide.key === pose.retiredKnee ? 1e-5 : 1);
        if (guide.pin) {
          bone.position.set(0, 0, 0);
          let totalWeight = 0;
          for (const { name, weight } of guide.pin) {
            fibreRootWorldScratch.subVectors(guide.bind, pose.bind[name]).applyQuaternion(pose.q[name]).add(pose.p[name]);
            bone.position.addScaledVector(fibreRootWorldScratch, weight);
            totalWeight += weight;
            bone.quaternion.slerp(pose.q[name], weight / totalWeight);
          }
        } else {
          bone.position.copy(pose.p[guide.key]);
          bone.quaternion.copy(pose.q[guide.key]);
        }
        continue;
      }
      const parentBone = this.bones[guide.parent];
      bone.scale.copy(parentBone.scale);
      if (parentBone.scale.x < 0.001) {
        bone.position.copy(parentBone.position);
        continue;
      }
      bone.position
        .subVectors(guide.bind, this.guide[guide.parent].bind)
        .applyQuaternion(parentBone.quaternion)
        .add(parentBone.position);
      fibreWorldRotationScratch.copy(root.quaternion).multiply(parentBone.quaternion);
      fibreRootWorldScratch.copy(bone.position).applyQuaternion(root.quaternion).add(root.position);
      fibreRestWorldScratch.copy(guide.rest).applyQuaternion(fibreWorldRotationScratch);
      fibreRestTipScratch.copy(fibreRootWorldScratch).addScaledVector(fibreRestWorldScratch, guide.length);
      const { tip, velocity, last } = this.moves[index] as { tip: Vector3; velocity: Vector3; last: Vector3 };
      if (reset || last.distanceToSquared(fibreRestTipScratch) > (steps ? 0.32 : 1e-8)) {
        tip.copy(fibreRestTipScratch);
        velocity.set(0, 0, 0);
      } else {
        for (let step = 0; step < steps; step++) {
          fibreSpringScratch.lerpVectors(last, fibreRestTipScratch, (step + 1) / steps).sub(tip);
          velocity.addScaledVector(fibreSpringScratch, guide.stiff * stepTime);
          velocity.y -= 9.81 * stepTime;
          velocity.multiplyScalar(1 - stepTime * guide.damp);
          tip.addScaledVector(velocity, stepTime);
        }
      }
      last.copy(fibreRestTipScratch);
      tip.y = Math.max(tip.y, floorY);
      fibreWorldRotationInverseScratch.copy(fibreWorldRotationScratch).invert();
      fibreDirectionScratch.subVectors(tip, fibreRootWorldScratch).applyQuaternion(fibreWorldRotationInverseScratch);
      const along = fibreDirectionScratch.dot(guide.rest);
      if (along < guide.length * 0.51) {
        fibreDirectionScratch.addScaledVector(guide.rest, guide.length * 0.51 - along);
      }
      if (guide.normal) {
        const inside = (guide.normal.dot(guide.rest) - 0.24) * guide.length - fibreDirectionScratch.dot(guide.normal);
        if (inside > 0) {
          fibreDirectionScratch.addScaledVector(guide.normal, inside);
        }
      }
      fibreDirectionScratch.normalize();
      fibreSwingScratch.setFromUnitVectors(guide.rest, fibreDirectionScratch);
      bone.quaternion.copy(parentBone.quaternion).multiply(fibreSwingScratch);
      fibreDirectionScratch.applyQuaternion(fibreWorldRotationScratch);
      tip.copy(fibreRootWorldScratch).addScaledVector(fibreDirectionScratch, guide.length);
      velocity.addScaledVector(fibreDirectionScratch, -velocity.dot(fibreDirectionScratch));
    }
  }

  dispose(): void {
    this.mesh.material.dispose();
    this.mesh.skeleton.dispose();
  }
}

/** The loose hair strands and cloth fray of one infected, shown only on the detailed (near) model. */
export class InfectedLooseFibres {
  declare group: Group;
  declare hair: LooseFibreMesh;
  declare cloth: LooseFibreMesh;

  constructor(parent: Object3D, character: any, look: number, clothColor: Color) {
    this.group = new Group();
    this.group.name = 'loose fibres';
    this.group.visible = false;
    this.hair = new LooseFibreMesh(this.group, character, look % 3, true, clothColor);
    this.cloth = new LooseFibreMesh(this.group, character, clothVariantOfLook(look), false, clothColor);
    parent.add(this.group);
  }

  update(pose: any, root: Object3D, state: any, hairHidden: any, floorHeight: number, visible: any): void {
    if (!visible) {
      this.group.visible = false;
      this.hair.time = this.cloth.time = undefined;
      return;
    }
    this.group.visible = true;
    this.hair.mesh.visible = !hairHidden;
    if (!hairHidden) {
      this.hair.update(pose, root, state.time, Number.isFinite(floorHeight) ? floorHeight + root.position.y + 0.01 : -Infinity);
    }
    this.cloth.update(pose, root, state.time, state.death >= 0 ? root.position.y + 0.012 : -Infinity);
  }

  dispose(): void {
    this.cloth.dispose();
    this.hair.dispose();
    this.group.removeFromParent();
  }
}
