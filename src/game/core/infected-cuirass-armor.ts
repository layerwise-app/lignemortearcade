import { BufferGeometry, Material, Mesh, MeshStandardMaterial, Object3D, Vector2, Vector3 } from 'three';
import { ARMOR_PI, AtlasGeometryBuilder, DENT_FACING_AXIS, armorDebrisImpulseScratch, armorFormCache, armorHitNormal, armorHitPoint, armorMaterialByCharacter, armorQuaternionScratch, armorRootInverseScratch, armorSin, armorZoneWorldScratch, buildHeadArmorGeometry, getArmorDentGeometry, newVector3, raycastArmorPlate } from './infected-armor-geometry-builder';
import { TumblingHullBody, buildExtremePointHull } from './platform-small-props-tumbling-body';

/** One half of a cuirass (front or back) once split off for the break-apart effect. */
interface CuirassFragment {
  geometry: BufferGeometry;
  offset: Vector3;
  hull: Vector3[];
  radius: number;
  inertia: number;
}

interface CuirassForm {
  whole: BufferGeometry;
  fragments: CuirassFragment[];
  lights: BufferGeometry | null;
}

interface CuirassPiece {
  mesh: Mesh;
  body: any;
}

/** Builds the chest armour: `backBuilder` and `frontBuilder` become the two break-apart halves. */
export function buildChestCuirassParts(heavy: boolean, backBuilder: any, frontBuilder: any, lampBuilder: any): void {
  const halfWidth = heavy ? 0.232 : 0.196;
  const depth = heavy ? 0.217 : 0.171;
  const centerZ = heavy ? 0.076 : 0.069;
  const frontZ = depth + centerZ;
  const frontTone = heavy ? 2 : 0;
  backBuilder.shell(5, -0.033, 0.328, halfWidth, depth, centerZ, ARMOR_PI, 2 * ARMOR_PI, 0.024, 0.056, 0.015);
  backBuilder.shell(4, -0.124, 0.064, halfWidth + 0.009, depth + 0.009, centerZ, ARMOR_PI, 2 * ARMOR_PI, 0.024, 0.008, 0.002);
  backBuilder.shell(0, -0.004, 0.254, halfWidth + 0.011, depth + 0.013, centerZ, ARMOR_PI, 1.775, 0.008, 0.091, 0.041);
  backBuilder.plate(7, 0, -0.044, centerZ - depth - 0.012, 0.164, 0.041, 0.019, 0.004);
  backBuilder.plate(heavy ? 9 : 8, 0, 0.036, centerZ - depth - 0.012, 0.181, 0.082, 0.02, 0.004, -0.024, ARMOR_PI);
  frontBuilder.shell(4, -0.021, 0.316, halfWidth + 0.006, depth + 0.014, centerZ, 0, 1.936, 0.023, 0.106, 0.05);
  frontBuilder.shell(frontTone, -0.069, 0.221, halfWidth + 0.009, depth + 0.028, centerZ, 0, 1.69, 0.022, 0.073, 0.045);
  frontBuilder.shell(0, 0.076, 0.138, halfWidth + 0.008, depth + 0.03, centerZ, 0, 1.525, 0.022, 0.116, 0.035);
  frontBuilder.plate(heavy ? 9 : 8, 0, 0.074, frontZ + 0.021, heavy ? 0.212 : 0.186, 0.097, 0.027, 0.005, -0.13);
  frontBuilder.shell(heavy ? 7 : 6, 0.018, 0.026, halfWidth + 0.014, depth + 0.035, centerZ, 0, 1.71, 0.011, 0.021, 0.01);
  for (const side of [-1, 1]) {
    const strapX = side * (halfWidth - 0.071);
    backBuilder.cable(4, 0.029, [
      [strapX, -0.061, centerZ - depth],
      [strapX, 0.126, centerZ - depth * 0.76],
      [strapX, 0.185, centerZ - 0.03],
      [strapX, 0.178, centerZ + 0.083],
      [strapX, 0.108, frontZ - 0.031],
      [strapX, 0.023, frontZ],
    ]);
    backBuilder.plate(1, strapX, 0.137, frontZ - 0.059, 0.069, 0.052, 0.025, 0.005, -0.43, side * 0.38);
    backBuilder.plate(4, strapX, 0.136, frontZ - 0.049, 0.044, 0.026, 0.021, 0.003, -0.43, side * 0.38);
    const flankX = halfWidth + 0.002;
    for (let row = 0; row < 3; row++) {
      backBuilder.plate(row === 1 ? 1 : 4, side * flankX, 0.044 - row * 0.049, centerZ, 0.032, 0.037, 0.13, 0.004, 0, side * 0.09);
      backBuilder.plug(3, side * (flankX + 0.018), 0.044 - row * 0.049, centerZ - 0.014, 0.006, 0.007, (side * ARMOR_PI) / 2, 6);
    }
    const pouchX = side * (halfWidth - 0.058);
    for (let row = 0; row < 4; row++) {
      frontBuilder.plug(1, side * (halfWidth - 0.07), 0.086 - 0.064 * row, frontZ - 0.016 + row * 0.001, 0.007, 0.018, side * 0.47, 6);
    }
    frontBuilder.plate(5, pouchX, -0.089, frontZ - 0.011, 0.067, 0.132, 0.058, 0.009, 0, side * 0.49);
    frontBuilder.plate(4, pouchX + side * 0.012, -0.068, frontZ + 0.015, 0.065, 0.044, 0.021, 0.004, 0, side * 0.49);
    frontBuilder.plug(1, pouchX + side * 0.019, -0.077, frontZ + 0.025, 0.009, 0.012, side * 0.49);
    if (heavy) {
      backBuilder.plate(4, side * 0.227, 0.13, 0.08, 0.155, 0.061, 0.245, 0.024, 0, 0, -side * 0.385);
      backBuilder.plate(2, side * 0.231, 0.148, 0.079, 0.154, 0.045, 0.223, 0.021, 0, 0, -side * 0.385);
      backBuilder.plate(7, side * 0.243, 0.141, 0.196, 0.124, 0.03, 0.018, 0.004, 0, 0, -side * 0.385);
      for (let rivet = 0; rivet < 3; rivet++) {
        backBuilder.plug(1, side * (0.21 + rivet * 0.027), 0.124 - rivet * 0.011, 0.206, 0.006, 0.008, 0, 6);
      }
    }
  }
  for (let rib = 0; rib < 4; rib++) frontBuilder.plate(4, 0, -0.036 - rib * 0.036, frontZ + 0.031, 0.174, 0.012, 0.01, 0.002);
  if (heavy) {
    frontBuilder.plate(1, 0, -0.095, frontZ + 0.054, 0.125, 0.131, 0.049, 0.009);
    frontBuilder.plate(11, 0, -0.099, frontZ + 0.083, 0.093, 0.096, 0.014, 0.003);
    for (const side of [-1, 1]) {
      for (let row = 0; row < 3; row++) lampBuilder.plate(2, side * 0.051, -0.058 - row * 0.027, frontZ + 0.084, 0.005, 0.013, 0.007);
    }
    backBuilder.cable(4, 0.013, [
      [0.166, 0.131, 0.214],
      [0.265, 0.031, 0.254],
      [0.287, -0.113, 0.145],
      [0.209, -0.18, -0.019],
      [0.109, -0.114, -0.129],
    ]);
    backBuilder.cable(2, 0.008, [
      [0.153, 0.135, 0.221],
      [0.245, 0.016, 0.271],
      [0.259, -0.151, 0.133],
      [0.199, -0.172, 0.024],
      [0.112, -0.128, -0.14],
    ]);
  } else frontBuilder.plate(10, 0.009, -0.078, frontZ + 0.037, 0.083, 0.091, 0.02, 0.004);
}

/** Returns (and caches) the armour geometry for a zone, whole and as two physics fragments. */
export function getCuirassForm(zone: string, heavy: boolean): CuirassForm {
  const cacheKey = zone + (heavy ? 1 : 0);
  if (armorFormCache.has(cacheKey)) return armorFormCache.get(cacheKey);
  const halves: [any, any] = [new AtlasGeometryBuilder(), new AtlasGeometryBuilder()];
  const lamps = new AtlasGeometryBuilder();
  const whole = new AtlasGeometryBuilder();
  if (zone === 'head') buildHeadArmorGeometry(heavy, ...halves, lamps);
  else buildChestCuirassParts(heavy, ...halves, lamps);
  const fragments = halves.map((half: any) => {
    whole.merge(half);
    const geometry = half.finish();
    const center = geometry.boundingSphere.center.clone();
    const positions = geometry.getAttribute('position');
    const points = [];
    for (let index = 0; index < positions.count; index += 2) points.push(newVector3().fromBufferAttribute(positions, index));
    geometry.translate(-center.x, -center.y, -center.z);
    return { geometry: geometry, offset: center.clone(), ...buildExtremePointHull(points, center) };
  });
  const form = { whole: whole.finish(), fragments: fragments, lights: heavy ? lamps.finish() : null };
  armorFormCache.set(cacheKey, form);
  return form;
}

/** Pre-builds every armour geometry so the first armoured enemy does not hitch. */
export function prewarmCuirassForms(): void {
  getArmorDentGeometry();
  for (const zone of ['head', 'chest']) for (const heavy of [false, true]) getCuirassForm(zone, heavy);
}

export function addNamedShadowMesh(parent: Object3D, geometry: BufferGeometry, material: Material | Material[], name: string): Mesh {
  const mesh = new Mesh(geometry, material);
  mesh.name = name;
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

/** One armour plate (head or chest) of an armoured infected: dents, impact shake and break-apart. */
export class CuirassPlate {
  declare zone: string;
  declare form: CuirassForm;
  declare mesh: Mesh;
  declare pieces: CuirassPiece[];
  declare dents: Mesh[];
  declare stress: number;
  declare impactAt: number;
  declare light?: Mesh<BufferGeometry, MeshStandardMaterial>;

  constructor(parent: Object3D, material: Material, zone: string, heavy: boolean) {
    this.zone = zone;
    this.form = getCuirassForm(zone, heavy);
    this.mesh = addNamedShadowMesh(parent, this.form.whole, material, 'cuirass/' + zone);
    this.pieces = [];
    this.dents = [];
    this.stress = 0;
    this.impactAt = -10;
    if (this.form.lights) {
      const lampMaterial = new MeshStandardMaterial({ color: 10897174, emissive: 16732946 });
      this.light = addNamedShadowMesh(parent, this.form.lights, lampMaterial, 'lamp/' + zone) as Mesh<BufferGeometry, MeshStandardMaterial>;
      this.light.userData.noShadow = true;
    }
  }

  hit(rig: any, root: Object3D, impact: any): void {
    this.impactAt = impact.time;
    this.stress = Math.min(1, this.stress + impact.damage * 0.005);
    if (impact.weapon === 'melee') return;
    const fragmentIndex = raycastArmorPlate(rig, root, this, impact);
    if (fragmentIndex < 0) return;
    const dent = (
      this.dents.length === 4
        ? this.dents.shift()
        : addNamedShadowMesh(this.mesh, getArmorDentGeometry(), this.mesh.material, 'dent/' + this.zone)
    ) as Mesh;
    dent.userData.noShadow = true;
    dent.userData.fragment = fragmentIndex;
    dent.position.copy(armorHitPoint).addScaledVector(armorHitNormal, 61e-5);
    dent.quaternion.setFromUnitVectors(DENT_FACING_AXIS, armorHitNormal);
    dent.rotateZ(impact.time * 87.2 + impact.damage);
    dent.scale.setScalar(Math.min(0.034, 0.0125 + Math.sqrt(impact.damage) * 0.00149));
    this.dents.push(dent);
  }

  /** Hides the whole plate and spawns its two halves as tumbling rigid bodies. */
  break(rig: any, root: Object3D, breakEvent: any): void {
    this.mesh.visible = false;
    if (this.light) this.light.visible = false;
    const scale = rig.scale;
    const worldRotation = armorQuaternionScratch.copy(root.quaternion).multiply(rig.q[this.zone]);
    armorZoneWorldScratch.copy(rig.p[this.zone]).applyQuaternion(root.quaternion).add(root.position);
    for (let index = 0; index < this.form.fragments.length; index++) {
      const fragment = this.form.fragments[index];
      const body = new TumblingHullBody({
        hull: fragment.hull.map((point: Vector3) => point.clone().multiplyScalar(scale)),
        radius: scale * fragment.radius,
        inertia: fragment.inertia / (scale * scale),
      });
      body.q.copy(worldRotation);
      body.center.copy(fragment.offset).multiplyScalar(scale).applyQuaternion(worldRotation).add(armorZoneWorldScratch);
      const side = index ? -1 : 1;
      const isHead = this.zone === 'head';
      body.velocity
        .copy(breakEvent.dir)
        .multiplyScalar(isHead ? 2.72 : 1.78)
        .add(armorDebrisImpulseScratch.set(side * 1.31, isHead ? (index ? 1.31 : 3.09) : 1.57, side * -1.72).applyQuaternion(root.quaternion));
      body.spin.set(-7.3 * side, 4.3 * side, isHead ? 6.31 : -3.82).applyQuaternion(worldRotation);
      const pieceMesh = addNamedShadowMesh(root, fragment.geometry, this.mesh.material, 'plate/' + this.zone + '/' + index);
      pieceMesh.scale.setScalar(scale);
      for (const dent of this.dents) {
        if (dent.userData.fragment === index) {
          pieceMesh.add(dent);
          dent.position.sub(fragment.offset);
        }
      }
      this.pieces.push({ mesh: pieceMesh, body: body });
    }
  }

  update(rig: any, root: Object3D, pose: any, nav: any, trace: any): void {
    if (pose.armor[this.zone] > 0) {
      this.mesh.visible = true;
      this.mesh.scale.setScalar(rig.scale);
      this.mesh.position.copy(rig.p[this.zone]);
      this.mesh.quaternion.copy(rig.q[this.zone]);
      const sinceImpact = pose.time - this.impactAt;
      if (sinceImpact >= 0 && sinceImpact < 0.48) this.mesh.rotateX(-0.087 * Math.exp(-sinceImpact * 10) * armorSin(sinceImpact * 51));
      if (this.light) {
        this.light.visible = true;
        this.light.scale.copy(this.mesh.scale);
        this.light.position.copy(this.mesh.position);
        this.light.quaternion.copy(this.mesh.quaternion);
        const flicker = sinceImpact < 0.37 ? 0.48 + 0.52 * armorSin(sinceImpact * 81) ** 2 : 1 - 0.16 * this.stress;
        this.light.material.emissiveIntensity =
          flicker *
          ((this.zone === 'head' ? 3.41 : 1.7) +
            (pose.load || 0) * 6.7 +
            (pose.rage ? 1.5 : 0) +
            0.31 * armorSin((pose.time || 0) * 28));
      }
      return;
    }
    const breakEvent = pose.breaks?.[this.zone];
    if (!breakEvent) {
      this.mesh.visible = false;
      if (this.light) this.light.visible = false;
      return;
    }
    const sinceBreak = pose.time - breakEvent.time;
    if (this.mesh.visible) this.break(rig, root, breakEvent);
    armorRootInverseScratch.copy(root.quaternion).invert();
    for (const { mesh: pieceMesh, body } of this.pieces) {
      pieceMesh.visible = sinceBreak < 4.25;
      if (pieceMesh.visible) {
        body.advance(sinceBreak, nav, trace, pose);
        pieceMesh.position.copy(body.center).sub(root.position).applyQuaternion(armorRootInverseScratch);
        pieceMesh.position.y -= 0.31 * Math.max(0, sinceBreak - 3.32) ** 2;
        pieceMesh.quaternion.copy(armorRootInverseScratch).multiply(body.q);
      }
    }
  }
}

/** The head and chest armour of one armoured infected. */
export class InfectedCuirass {
  declare plates: CuirassPlate[];

  constructor(parent: Object3D, model: any, heavy: boolean) {
    const materialKey = model.inspector ?? model;
    if (!armorMaterialByCharacter.has(materialKey)) {
      armorMaterialByCharacter.set(
        materialKey,
        new MeshStandardMaterial({ ...model.inspector, metalness: 1, roughness: 1, normalScale: new Vector2(0.78, 0.78) }),
      );
    }
    this.plates = ['head', 'chest'].map((zone) => new CuirassPlate(parent, armorMaterialByCharacter.get(materialKey)!, zone, heavy));
  }

  hit(rig: any, root: Object3D, impact: any): void {
    this.plates.find((plate) => plate.zone === impact.zone)?.hit(rig, root, impact);
  }

  update(rig: any, root: Object3D, pose: any, nav: any, trace: any, showDents: boolean = true): void {
    for (const plate of this.plates) {
      plate.update(rig, root, pose, nav, trace);
      for (const dent of plate.dents) dent.visible = showDents;
    }
  }

  dispose(): void {
    for (const plate of this.plates) plate.light?.material.dispose();
  }
}
