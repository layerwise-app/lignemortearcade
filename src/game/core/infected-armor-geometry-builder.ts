import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  CylinderGeometry,
  Euler,
  Quaternion,
  Ray,
  SphereGeometry,
  TorusGeometry,
  Triangle,
  TubeGeometry,
  Vector3,
} from 'three';
import type { MeshStandardMaterial, Object3D } from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

type Triple = [number, number, number];

export const newVector3 = (): Vector3 => new Vector3();
export const { PI: ARMOR_PI, sin: armorSin, cos: armorCos } = Math;
/** Shared "no offset / no rotation / no scale" default. */
export const ZERO_TRIPLE: Triple = [0, 0, 0];
export const armorRootInverseScratch = new Quaternion();
export const armorDebrisImpulseScratch = newVector3();
export const armorZoneWorldScratch = newVector3();
export const armorQuaternionScratch = new Quaternion();
/** Built armour forms and the dent geometry, by key. */
export const armorFormCache = new Map<string, any>();
/** Armour plate material of each loaded character. */
export const armorMaterialByCharacter = new WeakMap<object, MeshStandardMaterial>();

/** Accumulates primitive shapes into one geometry whose UVs address the cells of a 4 x 4 texture atlas. */
export class AtlasGeometryBuilder {
  positions: number[] = [];
  normals: number[] = [];
  uv: number[] = [];
  index: number[] = [];

  /** Appends a geometry after scaling, rotating (YXZ Euler) and moving it; `cell` is its atlas cell 0..15. */
  add(
    geometry: BufferGeometry,
    cell: number,
    offset: Triple = ZERO_TRIPLE,
    rotation: Triple = ZERO_TRIPLE,
    scale: Triple = ZERO_TRIPLE,
  ): void {
    const { position, normal, uv } = geometry.attributes;
    const firstVertex = this.positions.length / 3;
    if (scale !== ZERO_TRIPLE) {
      geometry.scale(...scale);
    }
    geometry.applyQuaternion(armorQuaternionScratch.setFromEuler(new Euler(...rotation, 'YXZ')));
    geometry.translate(...offset);
    for (let vertex = 0; vertex < position.count; vertex++) {
      this.positions.push(position.getX(vertex), position.getY(vertex), position.getZ(vertex));
      this.normals.push(normal.getX(vertex), normal.getY(vertex), normal.getZ(vertex));
      this.uv.push(
        ((cell & 3) + 0.014 + uv.getX(vertex) * 0.972) * 0.25,
        ((cell >> 2) + 0.986 - uv.getY(vertex) * 0.972) * 0.25,
      );
    }
    if (geometry.index) for (const vertex of geometry.index.array) this.index.push(firstVertex + vertex);
    else for (let vertex = 0; vertex < position.count; vertex++) this.index.push(firstVertex + vertex);
  }

  /** A box, rounded when `bevel` is positive. */
  plate(
    cell: number,
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    bevel: number = 0,
    rotationX: number = 0,
    rotationY: number = 0,
    rotationZ: number = 0,
  ): void {
    const geometry = bevel > 0 ? new RoundedBoxGeometry(width, height, depth, 1, bevel) : new BoxGeometry(width, height, depth);
    this.add(geometry, cell, [x, y, z], [rotationX, rotationY, rotationZ]);
  }

  /** A cylinder whose axis points forward, turned by `yaw`. */
  plug(
    cell: number,
    x: number,
    y: number,
    z: number,
    radius: number,
    length: number,
    yaw: number = 0,
    segments: number = 12,
  ): void {
    this.add(new CylinderGeometry(radius, radius, length, segments), cell, [x, y, z], [ARMOR_PI / 2, yaw, 0]);
  }

  ring(cell: number, x: number, y: number, z: number, radius: number, tube: number, yaw: number = 0): void {
    this.add(new TorusGeometry(radius, tube, 5, 20), cell, [x, y, z], [0, yaw, 0]);
  }

  cable(cell: number, radius: number, points: number[][], segments: number = 10): void {
    const curve = new CatmullRomCurve3(points.map((point) => newVector3().fromArray(point)));
    this.add(new TubeGeometry(curve, segments, radius, 6, false), cell);
  }

  /**
   * A curved band of plating: an arc of an ellipse around (0, `y`, `centerZ`) with thickness, a taper
   * towards its upper edge and chamfered ends.
   */
  shell(
    cell: number,
    y: number,
    height: number,
    radiusX: number,
    radiusZ: number,
    centerZ: number,
    centerAngle: number,
    arc: number,
    thickness: number = 0.017,
    taper: number = 0.09,
    endChamfer: number = 0.028,
  ): void {
    const geometry = new BufferGeometry();
    const positions: number[] = [];
    const indices: number[] = [];
    const uvs: number[] = [];
    const chamfer = (2 * endChamfer) / height;
    for (let inner = 0; inner <= 1; inner++)
      for (let upper = 0; upper <= 1; upper++)
        for (let step = 0; step <= 14; step++) {
          const along = step / 14;
          const angle = centerAngle + arc * (along - 0.5);
          const inset = 1 - (inner * thickness) / radiusX;
          const edge = 1 - chamfer * Math.max(0, 1 - Math.min(step, 14 - step) / 2);
          const radial = inset * (upper ? 1 - taper : 1);
          const vertical = (upper ? 1 : -1) * edge;
          positions.push(
            radiusX * radial * armorSin(angle),
            y + vertical * height * 0.5,
            centerZ + radiusZ * radial * armorCos(angle),
          );
          uvs.push(along, 0.5 + 0.5 * vertical);
        }
    const ringSize = 15;
    const quad = (a: number, b: number, c: number, d: number): number => indices.push(a, b, c, c, d, a);
    for (let step = 0; step < 14; step++) {
      const outerLower = step;
      const outerUpper = step + ringSize;
      const innerLower = outerUpper + ringSize;
      const innerUpper = innerLower + ringSize;
      quad(outerLower, outerLower + 1, outerUpper + 1, outerUpper);
      quad(innerLower, innerUpper, innerUpper + 1, innerLower + 1);
      quad(outerLower, innerLower, innerLower + 1, outerLower + 1);
      quad(outerUpper, outerUpper + 1, innerUpper + 1, innerUpper);
    }
    quad(0, ringSize, 3 * ringSize, 2 * ringSize);
    quad(14, 14 + 2 * ringSize, 14 + 3 * ringSize, 14 + ringSize);
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
    geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    this.add(geometry, cell);
  }

  merge(other: AtlasGeometryBuilder): void {
    const firstVertex = this.positions.length / 3;
    for (const key of ['positions', 'normals', 'uv']) for (const value of (other as any)[key]) (this as any)[key].push(value);
    for (const vertex of other.index) this.index.push(firstVertex + vertex);
  }

  finish(): BufferGeometry {
    const geometry = new BufferGeometry();
    for (const [name, values, itemSize] of [
      ['position', this.positions, 3],
      ['normal', this.normals, 3],
      ['uv', this.uv, 2],
    ] as [string, number[], number][])
      geometry.setAttribute(name, new BufferAttribute(new Float32Array(values), itemSize));
    geometry.setIndex(this.index);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

/** The (cached) bullet dent decal: four jagged concentric rings forming a small crater. */
export function getArmorDentGeometry(): BufferGeometry {
  if (armorFormCache.has('dent')) return armorFormCache.get('dent');
  const builder = new AtlasGeometryBuilder();
  const ringRadius = [1.08, 0.61, 0.44, 0.317, 0];
  const ringDepth = [0.017, 0.078, 0.154, 0.103, 0.046];
  const segments = 18;
  for (let ring = 0; ring < 4; ring++) {
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let segment = 0; segment < segments; segment++)
      for (let edge = 0; edge < 2; edge++) {
        const level = ring + edge;
        const angle = (segment * ARMOR_PI * 2) / segments;
        const jitter = armorSin(segment * 7.1 + level * 3.37);
        const radius = ringRadius[level] * (0.927 + 0.19 * jitter + (level === 0 && segment % 4 === 0 ? 0.48 : 0));
        const x = radius * armorCos(angle);
        const y = radius * armorSin(angle);
        positions.push(x, y, ringDepth[level] * (1 + 0.46 * jitter));
        uvs.push(0.5 + x * 0.29, 0.5 + y * 0.29);
        if (edge === 0) {
          const current = segment * 2;
          const following = ((segment + 1) % segments) * 2;
          indices.push(current, following, current + 1);
          if (ring !== 3) {
            indices.push(current + 1, following, following + 1);
          }
        }
      }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
    geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    builder.add(geometry, [0, 1, 3, 4][ring]);
  }
  const dent = builder.finish();
  armorFormCache.set('dent', dent);
  return dent;
}

export const armorHitRay = new Ray();
export const armorHitTriangle = new Triangle();
export const armorHitPointScratch = newVector3();
export const DENT_FACING_AXIS = newVector3().set(0, 0, 1);
/** Point and outward normal of the last armour hit found by the function below, in plate space. */
export const armorHitPoint = newVector3();
export const armorHitNormal = newVector3();

/**
 * Casts a shot against an armour plate's geometry. Returns the index of the fragment that was hit
 * (0 or 1), or -1 for a miss, leaving the hit point and normal in the two vectors above.
 */
export function raycastArmorPlate(pose: any, root: Object3D, plate: any, hit: any): number {
  const zone = plate.zone;
  armorRootInverseScratch.copy(root.quaternion).invert();
  armorQuaternionScratch.copy(pose.q[zone]).invert();
  armorHitRay.direction.copy(hit.dir).applyQuaternion(armorRootInverseScratch).applyQuaternion(armorQuaternionScratch).normalize();
  armorHitRay.origin
    .copy(hit.pos)
    .sub(root.position)
    .applyQuaternion(armorRootInverseScratch)
    .sub(pose.p[zone])
    .applyQuaternion(armorQuaternionScratch)
    .divideScalar(pose.scale)
    .addScaledVector(armorHitRay.direction, -0.54);
  const {
    index,
    attributes: { position },
  } = plate.form.whole;
  let nearest = Infinity;
  let nearestCorner = -1;
  for (let corner = 0; corner < index.count; corner += 3) {
    armorHitTriangle.a.fromBufferAttribute(position, index.array[corner]);
    armorHitTriangle.b.fromBufferAttribute(position, index.array[corner + 1]);
    armorHitTriangle.c.fromBufferAttribute(position, index.array[corner + 2]);
    if (!armorHitRay.intersectTriangle(armorHitTriangle.a, armorHitTriangle.b, armorHitTriangle.c, false, armorHitPointScratch)) continue;
    const distance = armorHitPointScratch.distanceToSquared(armorHitRay.origin);
    if (distance >= nearest) continue;
    nearestCorner = corner;
    nearest = distance;
    armorHitPoint.copy(armorHitPointScratch);
    armorHitTriangle.getNormal(armorHitNormal);
  }
  if (nearestCorner < 0) return -1;
  if (armorHitRay.direction.dot(armorHitNormal) > 0) {
    armorHitNormal.negate();
  }
  return nearestCorner < plate.form.fragments[0].geometry.index.count ? 0 : 1;
}

/**
 * Models the head armour: a helmet (`crown`) and a face guard (`guard`), which break off separately.
 * The heavy variant adds a head lamp, whose lens goes to `lights`, and side respirator canisters.
 */
export function buildHeadArmorGeometry(heavy: boolean, crown: AtlasGeometryBuilder, guard: AtlasGeometryBuilder, lights: AtlasGeometryBuilder): void {
  const shellCell = heavy ? 2 : 0;
  crown.add(
    new SphereGeometry(1, 26, 13, 0, 2 * ARMOR_PI, ARMOR_PI * 0.024, ARMOR_PI * 0.515),
    shellCell,
    [0, 0.091, 0.008],
    ZERO_TRIPLE,
    [0.129, 0.118, 0.141],
  );
  crown.shell(4, 0.077, 0.031, 0.133, 0.146, 0.008, 0, ARMOR_PI * 2, 0.009, 0, 0.002);
  crown.shell(1, 0.073, 0.011, 0.136, 0.148, 0.008, 0, ARMOR_PI * 2, 0.009, 0, 0.001);
  crown.shell(shellCell, 0.092, 0.027, 0.151, 0.174, 0.009, 0, 2.15, 0.047, 0.12, 0.004);
  crown.shell(1, 0.083, 0.006, 0.154, 0.177, 0.009, 0, 2.1, 0.006, 0.012, 0.001);
  crown.shell(heavy ? 3 : 6, 0.087, 0.018, 0.131, 0.143, 0.008, ARMOR_PI, 3.74, 0.007, 0.01, 0.003);
  crown.plate(1, 0, 0.193, -0.01, 0.032, 0.024, 0.123, 0.007, -0.053);
  crown.plate(4, 0, 0.202, -0.014, 0.019, 0.016, 0.091, 0.003, -0.053);
  for (const side of [-1, 1]) {
    crown.plate(shellCell, side * 0.111, 0.009, -0.019, 0.034, 0.159, 0.088, 0.012, -0.19, side * 0.22, -side * 0.09);
    crown.plate(4, side * 0.126, 0.001, -0.017, 0.018, 0.091, 0.074, 0.008, -0.16, side * 0.23, -side * 0.14);
    crown.plug(1, side * 0.139, 0.027, -0.002, 0.023, 0.026, (side * ARMOR_PI) / 2);
    crown.plug(3, side * 0.155, 0.027, -0.002, 0.009, 0.009, (side * ARMOR_PI) / 2, 6);
    crown.plate(4, side * 0.101, -0.052, 0.063, 0.017, 0.112, 0.024, 0.004, -0.91, side * 0.3, side * 0.04);
    for (let rivet = 0; rivet < 3; rivet++)
      crown.plug(
        4,
        side * (0.073 + rivet * 0.015),
        0.119,
        0.104 - rivet * 0.014,
        0.006,
        0.012,
        side * (0.51 + 0.21 * rivet),
      );
  }
  if (heavy) {
    crown.plug(4, 0, 0.129, 0.141, 0.057, 0.079);
    crown.plug(3, 0, 0.129, 0.18, 0.05, 0.021);
    crown.plug(1, 0, 0.129, 0.193, 0.043, 0.012);
    crown.ring(0, 0, 0.129, 0.201, 0.044, 0.005);
    lights.plug(6, 0, 0.129, 0.201, 0.037, 0.006);
    for (const side of [-1, 1]) crown.plate(4, 0.015 * side, 0.129, 0.209, 0.004, 0.084, 0.005);
    crown.cable(4, 0.006, [
      [0.04, 0.151, 0.158],
      [0.097, 0.174, 0.073],
      [0.15, 0.105, -0.051],
      [0.13, 0.029, -0.048],
    ]);
  } else {
    crown.plate(10, 0, 0.132, 0.136, 0.066, 0.062, 0.018, 0.006, -0.48);
  }
  guard.shell(4, -0.062, 0.102, 0.133, 0.158, 0.019, 0, 2.66, 0.019, -0.032, 0.023);
  guard.shell(shellCell, -0.052, 0.078, 0.136, 0.164, 0.019, 0, 2.5, 0.012, 0.013, 0.016);
  guard.shell(1, -0.011, 0.013, 0.138, 0.165, 0.019, 0, 2.53, 0.014, 0, 0.004);
  for (let slat = -3; slat <= 3; slat++) {
    const angle = slat * 0.122;
    guard.plate(
      slat === -2 ? 12 : 4,
      0.143 * armorSin(angle),
      -0.051,
      0.018 + 0.17 * armorCos(angle),
      0.012,
      0.043 - 0.004 * Math.abs(slat),
      0.008,
      0.002,
      0,
      0.76 * angle,
    );
    if (slat % 2 === 0) {
      guard.plug(3, 0.146 * armorSin(angle), -0.078, 0.019 + 0.16 * armorCos(angle), 0.004, 0.008, angle);
    }
  }
  for (const side of [-1, 1]) {
    guard.plate(1, side * 0.109, 0.026, 0.116, 0.013, 0.084, 0.019, 0.003, 0.03, side * 0.67, side * 0.08);
    guard.cable(
      12,
      0.004,
      [
        [side * 0.087, -0.015, 0.157],
        [side * 0.073, -0.037, 0.168],
        [side * 0.082, -0.062, 0.154],
        [side * 0.097, -0.103, 0.126],
      ],
      6,
    );
    if (heavy) {
      const yaw = side * 0.875;
      guard.plug(4, side * 0.127, -0.043, 0.138, 0.048, 0.062, yaw);
      for (let fin = 0; fin < 4; fin++)
        guard.plug(
          fin === 3 ? 1 : side === 1 ? 7 : 0,
          side * (0.145 + 0.004 * fin),
          -0.043,
          0.153 + 0.0033 * fin,
          0.045,
          0.004,
          yaw,
        );
      guard.plug(4, side * 0.161, -0.043, 0.166, 0.031, 0.005, yaw);
      guard.ring(3, side * 0.166, -0.043, 0.17, 0.021, 0.003, yaw);
    } else {
      guard.plug(1, side * 0.102, -0.029, 0.135, 0.008, 0.021, side * 0.83, 6);
    }
  }
}
