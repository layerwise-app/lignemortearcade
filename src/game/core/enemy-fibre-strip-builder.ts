import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import { ENEMY_JOINT_REST_POSITIONS, SKELETON_JOINT_NAMES } from './skeleton-rest-train-wake-kick';

export const { abs: fibreAbs, min: fibreMin, max: fibreMax, sin: fibreSin, cos: fibreCos, PI: FIBRE_PI } = Math;
export const fibreClamp01 = (value: number): number => fibreMin(1, fibreMax(0, value));
export const fibreLerp = (from: number, to: number, amount: number): number => from + amount * (to - from);
export const makeFibreVector = (x: number = 0, y: number = 0, z: number = 0): Vector3 => new Vector3(x, y, z);
export const enemyFibreMeshCache = new WeakMap<any, any>();

/**
 * Accumulates ribbon strips (hair, beard, torn cloth) for one enemy type and variant, together with the
 * guides (fixed sockets and springs) the strips are skinned to.
 */
export class EnemyFibreStripBuilder {
  vertices: number[] = [];
  normals: number[] = [];
  color: number[] = [];
  uv: number[] = [];
  weights: number[] = [];
  ids: number[] = [];
  triangles: number[] = [];
  guides: any[] = [];
  sockets: Record<string, number> = {};
  declare type: string;
  declare seed: number;
  declare variant: number;
  declare surface: any;
  declare bind: any;
  declare scale: number;
  constructor(type: string, variant: number, surface: any) {
    this.type = type;
    this.seed = 952119 + variant * 1489 + Object.keys(ENEMY_JOINT_REST_POSITIONS).indexOf(type) * 1731;
    this.variant = variant;
    this.surface = surface;
    this.bind = ENEMY_JOINT_REST_POSITIONS[type];
    this.scale = this.bind.hips[1] / 0.956596;
  }
  /** Seeded linear congruential generator, so every build of a variant is identical. */
  rand(low: number = 0, high: number = 1): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return fibreLerp(low, high, this.seed / 4294967296);
  }
  /** Index of the guide pinned to a skeleton joint, created on first use. */
  fixed(key: string): number {
    return (this.sockets[key] ??= this.guides.push({ key, bind: makeFibreVector().fromArray(this.bind[key]) }) - 1);
  }
  /** Adds a spring guide hanging from `parent`, running from `from` to `to`; returns its index. */
  spring(parent: number, from: Vector3, to: Vector3, stiff: number, damp: number, normal: Vector3 | null = null): number {
    const direction = to.clone().sub(from);
    const length = direction.length();
    return (
      this.guides.push({
        parent,
        bind: from,
        rest: direction.normalize(),
        length,
        stiff,
        damp,
        normal,
      }) - 1
    );
  }
  /** Appends one vertex; `tile` picks a cell of the 4x4 fibre atlas. */
  draw(
    position: Vector3,
    normal: Vector3,
    shade: number,
    u: number,
    v: number,
    tile: number,
    rootGuide: number,
    tipGuide: number,
    tipWeight: number,
  ) {
    this.vertices.push(position.x, position.y, position.z);
    this.normals.push(normal.x, normal.y, normal.z);
    this.color.push(shade, shade, shade);
    this.uv.push(((tile & 3) + 0.014 + 0.972 * u) * 0.25, ((tile >> 2) + 0.014 + 0.972 * v) * 0.25);
    this.ids.push(rootGuide, tipGuide, 0, 0);
    this.weights.push(1 - tipWeight, tipWeight, 0, 0);
  }
  /** Joins the last two vertices to the matching pair of the previous row (rows are `columns + 1` wide). */
  stitch(columns: number) {
    const last = this.vertices.length / 3 - 1;
    const previousRowA = last - columns - 2;
    const previousRowB = previousRowA + 1;
    const beforeLast = last - 1;
    this.triangles.push(previousRowA, beforeLast, previousRowB, beforeLast, last, previousRowB);
  }
  finish() {
    const geometry = new BufferGeometry();
    for (const [name, itemSize, values] of [
      ['position', 3, this.vertices],
      ['color', 3, this.color],
      ['normal', 3, this.normals],
      ['uv', 2, this.uv],
      ['skinWeight', 4, this.weights],
    ] as [string, number, number[]][]) {
      geometry.setAttribute(name, new BufferAttribute(new Float32Array(values), itemSize));
    }
    geometry.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(this.ids), 4));
    geometry.setIndex(this.triangles);
    geometry.name = 'fibre';
    return { geometry, guides: this.guides };
  }
}

/** Grows scalp hair and beard strands on the head surface; all shape tables are indexed by type and variant. */
export function growEnemyHairAndBeardStrands(builder: EnemyFibreStripBuilder) {
  const { surface, variant, bind, scale } = builder;
  const look = Object.keys(ENEMY_JOINT_REST_POSITIONS).indexOf(builder.type) * 3 + variant;
  const headGuide = builder.fixed('head');
  const jawGuide = builder.fixed('jaw');
  const centre = makeFibreVector().fromArray(bind.eye);
  centre.x = 0;
  const strandTiles = [
    [1, 3],
    [0, 1],
    [0, 4],
    [1, 4],
    [2, 1],
    [1, 2],
    [4, 0],
    [4, 5],
    [0, 4],
  ][look];
  const hairLength = [0.044, 0.085, 0.034, 0.029, 0.062, 0.076, 0.027, 0.017, 0.036][look];
  const beardLength = [0.014, 0.004, 0.028, 0.005, 0.012, 0.006, 0.013, 0.025, 0.014][look];
  const fringeSweep = [0.36, -0.61, -0.94, -0.21, 0.67, 0.36, 0.14, 0.27, -0.38][look];
  const hairDrop = [0.064, 0.182, 0.028, 0.05, 0.103, 0.151, 0.05, 0.042, 0.069][look] * scale;
  const hairSprings: number[] = [];
  for (const [x, y, z] of [
    [0.069, 0.038, -0.062],
    [-0.069, 0.038, -0.062],
    [0, 0.026, -0.141],
    [0.043, 0.066, 0.004],
    [-0.043, 0.066, 0.004],
  ]) {
    const anchor = makeFibreVector(x, y, z).multiplyScalar(scale).add(centre);
    const springEnd = anchor.clone().add(makeFibreVector(0.011 * fringeSweep, -hairDrop, z < -0.1 ? -0.014 : 0.013));
    hairSprings.push(builder.spring(headGuide, anchor, springEnd, builder.rand(354, 562), builder.rand(19, 23)));
  }
  const { position, normal } = surface.attributes;
  const scalpVertices: number[] = [];
  const beardVertices: number[] = [];
  for (let index = 0; index < position.count; index++) {
    const local = makeFibreVector().fromBufferAttribute(position, index).sub(centre).divideScalar(scale);
    const { x, y, z } = local;
    const absX = fibreAbs(x);
    let hairline =
      [0.088, 0.051, 0.048, 0.064, 0.046, 0.052, 0.052, 0.131, 0.036][look] +
      0.59 * fibreMin(0, z + 0.022) -
      0.34 * fibreMax(0, absX - 0.027);
    let inBaldPatch = false;
    if (look === 2) {
      hairline += 0.014 * fibreClamp01((x - 0.019) / 0.04) - 0.007 * Math.exp(-(((x + 0.021) / 0.018) ** 2));
      inBaldPatch = ((x - 0.037) / 0.029) ** 2 + ((z + 0.035) / 0.035) ** 2 < 0.95;
    }
    const recedingFront = look === 0 || look === 7;
    const overEar = absX > 0.062 && y < 0.019 && z > -0.117 && z < -0.044;
    if (
      y > fibreMax(-0.046, hairline) &&
      !overEar &&
      !inBaldPatch &&
      !(recedingFront && absX < 0.039 && z > -0.09) &&
      normal.getY(index) > -0.62
    ) {
      scalpVertices.push(index);
    }
    if (y < -0.056 && y > -0.126 && z > -0.049 && (absX > 0.027 || y < -0.108) && normal.getZ(index) > -0.18) {
      beardVertices.push(index);
    }
  }
  function growStrands(candidates: number[], count: number, isBeard: boolean) {
    if (!candidates.length) return;
    const root = makeFibreVector();
    const surfaceNormal = makeFibreVector();
    const side = makeFibreVector();
    const growth = makeFibreVector();
    const point = makeFibreVector();
    const pointNormal = makeFibreVector();
    for (let strand = 0; strand < count; strand++) {
      const vertexIndex = candidates[Math.floor(builder.rand() * candidates.length)];
      root.fromBufferAttribute(position, vertexIndex);
      surfaceNormal.fromBufferAttribute(normal, vertexIndex).normalize();
      const rootX = root.x;
      const rootY = root.y - centre.y;
      const rootZ = root.z - centre.z;
      const isFront = rootZ > -0.033;
      const isBack = rootZ < -0.101;
      const sideSign = rootX > 0 ? 1 : -1;
      const isWisp = strand % 4 === 0;
      const isStray = strand % 21 === 0;
      const isSideLock =
        !isBeard && (look === 1 || look === 5 || look === 4) && rootY > 0.018 && fibreAbs(rootX) > 0.042 && rootY < 0.083;
      const length =
        (isBeard ? beardLength : isSideLock ? hairLength * 1.42 : hairLength) * scale * builder.rand(0.63, isWisp ? 1.59 : 1.19);
      const width = (isBeard ? 0.0027 : isWisp ? 0.0022 : isSideLock ? 0.0067 : 0.0037) * builder.rand(0.71, 1.32);
      const tile = isStray ? 6 : isWisp ? (isBeard && look === 2 ? 5 : 4) : strandTiles[+(builder.rand() > 0.76)];
      const rootGuide = isBeard && rootY < -0.083 ? jawGuide : headGuide;
      const tipGuide = isBeard
        ? rootGuide
        : hairSprings[isFront ? (rootX > 0 ? 3 : 4) : isBack ? 2 : rootX > 0 ? 0 : 1];
      if (isBeard) {
        growth.set(0.21 * sideSign, -1, 0.13);
      } else if (isSideLock) {
        growth.set(-0.18 * sideSign, -1, isFront ? 0.34 : 0.07);
      } else {
        growth.set(
          isFront ? fringeSweep : 0.19 * sideSign,
          -0.98 + 1.06 * fibreClamp01((rootY - 0.015) / 0.062),
          -0.9 + (isBack ? 0.52 : 0),
        );
      }
      growth.addScaledVector(surfaceNormal, -growth.dot(surfaceNormal)).normalize();
      side.crossVectors(surfaceNormal, growth).normalize();
      growth.addScaledVector(side, builder.rand(-0.24, 0.24)).normalize();
      side.crossVectors(surfaceNormal, growth).normalize().applyAxisAngle(growth, builder.rand(-0.82, 0.82));
      const lift = builder.rand(0.071, isWisp ? 0.169 : 0.122) * length;
      const sideBend = builder.rand(-0.144, 0.144) * length;
      const segments = isBeard ? 2 : isSideLock ? 6 : 4;
      const shade = builder.rand(0.53, 0.95);
      const sway = fibreMin(1, length / hairDrop) * (isSideLock ? 1 : 0.56);
      for (let segment = 0; segment <= segments; segment++) {
        const along = segment / segments;
        const bulge = fibreSin(along * FIBRE_PI);
        const droop = isBeard ? 0.018 : isSideLock ? 0.39 : isFront ? 0.11 : 0.26;
        const curlRadius = scale * (isBeard ? 0.26 : isSideLock ? 0.51 : isFront ? 0.099 : 0.104);
        const curlAngle = (length * along) / curlRadius;
        const height = -56e-5 + lift * (bulge + 0.14 * along) + curlRadius * (fibreCos(curlAngle) - 1);
        const taper = isBeard
          ? 0.86 - 0.786 * along * along
          : fibreClamp01(0.05 + 3.91 * along) * (1 - 0.967 * along ** 1.52);
        for (let edge = 0; edge < 2; edge++) {
          point
            .copy(root)
            .addScaledVector(growth, curlRadius * fibreSin(curlAngle) * (1 - droop * 0.36 * along))
            .addScaledVector(surfaceNormal, height);
          point.y -= droop * length * along * along;
          point.addScaledVector(side, (edge - 0.5) * width * taper + sideBend * bulge * along);
          pointNormal
            .copy(surfaceNormal)
            .multiplyScalar(fibreCos(curlAngle))
            .addScaledVector(side, (edge - 0.5) * 0.29)
            .addScaledVector(growth, fibreSin(curlAngle) + 0.19 * (along - 0.38))
            .normalize();
          builder.draw(point, pointNormal, shade * (0.47 + 0.53 * along), edge, along, tile, rootGuide, tipGuide, along * along * sway);
          if (edge && segment) builder.stitch(1);
        }
      }
    }
  }
  growStrands(scalpVertices, [181, 266, 176, 122, 237, 254, 136, 84, 182][look], false);
  growStrands(beardVertices, [92, 28, 183, 45, 71, 46, 105, 171, 72][look], true);
}

/**
 * Finds the body surface vertex nearest to (x, y) on the side `facing` points to, and a guide for it:
 * the joint's fixed socket when the vertex follows that joint alone, otherwise a guide pinned to the
 * vertex's skin weights.
 */
export function anchorClothStripToBodySurface(builder: EnemyFibreStripBuilder, jointKey: string, x: number, y: number, facing: number) {
  const { position, skinWeight, skinIndex } = builder.surface.attributes;
  let best = Infinity;
  let bestIndex = 0;
  for (let index = 0; index < position.count; index++) {
    const dx = x - position.getX(index);
    const dy = y - position.getY(index);
    const score = dx * dx + dy * dy - 0.0026 * position.getZ(index) * facing;
    if (score < best) {
      best = score;
      bestIndex = index;
    }
  }
  const origin = makeFibreVector().fromBufferAttribute(position, bestIndex);
  if (jointKey.startsWith('knee') || (skinWeight.getX(bestIndex) === 1 && SKELETON_JOINT_NAMES[skinIndex.getX(bestIndex)] === jointKey)) {
    return { origin, base: builder.fixed(jointKey) };
  }
  const pin: any[] = [];
  for (let slot = 4 * bestIndex; slot < 4 * bestIndex + 4; slot++) {
    const weight = skinWeight.array[slot];
    if (weight > 0) pin.push({ name: SKELETON_JOINT_NAMES[skinIndex.array[slot]], weight });
  }
  const base = builder.guides.push({ key: jointKey, bind: origin, pin }) - 1;
  return { origin, base };
}

/** Hangs torn cloth strips from the chest, hips, arms and one knee; placement depends on type and variant. */
export function addEnemyTornClothStrips(builder: EnemyFibreStripBuilder) {
  const { type, variant, scale } = builder;
  const isBrute = type === 'brute';
  const isShambler = type === 'shambler';
  function addStrip(
    jointKey: string,
    x: number,
    y: number,
    length: number,
    width: number,
    tile: number,
    drift: number = 0,
    standoff: number = 0.037,
    facing: number = 1,
    twist: number = 0,
  ) {
    const isWide = width > 0.034;
    const { origin, base } = anchorClothStripToBodySurface(builder, jointKey, x * scale, y * scale, facing);
    const outward = makeFibreVector(Math.min(1, Math.max(-1, x * 4)), 0, facing).normalize();
    const across = makeFibreVector(facing, 0, -outward.x).normalize();
    const wobble = builder.rand(-0.083, 0.083);
    const stiffness = builder.rand(0.85, 1.18);
    const rows = 9;
    const columns = isWide ? 5 : 2;
    function centreAt(along: number) {
      const point = origin.clone().addScaledVector(
        outward,
        scale * (standoff * (1.07 - Math.exp(-along * 8) - 0.33 * along * along) + wobble * length * fibreSin(FIBRE_PI * along)),
      );
      point.x += scale * drift * along;
      point.y -= scale * length * along;
      return point;
    }
    const middle = centreAt(0.48);
    const end = centreAt(1);
    const upperSpring = builder.spring(base, origin, middle, 319 * stiffness, 21, outward);
    const lowerSpring = builder.spring(upperSpring, middle, end, 184 * stiffness, 16, outward);
    const ripplePhase = builder.rand(0, 2 * FIBRE_PI);
    const shade = builder.rand(0.68, 0.97);
    const point = makeFibreVector();
    const pointNormal = makeFibreVector();
    const rowAcross = makeFibreVector();
    for (let row = 0; row <= rows; row++) {
      const along = row / rows;
      const rowCentre = centreAt(along);
      const tipWeight = along <= 0.5 ? 2 * along : 2 * (along - 0.5);
      const rootGuide = along <= 0.5 ? base : upperSpring;
      const tipGuide = along <= 0.5 ? upperSpring : lowerSpring;
      const rowWidth = width * scale * (0.76 + fibreSin(FIBRE_PI * along) * 0.17 + 0.18 * along);
      rowAcross.copy(across).applyAxisAngle(makeFibreVector(0, 1, 0), twist * along);
      for (let column = 0; column <= columns; column++) {
        const lateral = column / columns - 0.5;
        const ripple = ripplePhase + lateral * 8.4 + along * 2.48;
        const wrinkle = isWide ? fibreSin(ripple) * 0.008 + fibreCos(ripple * 2.9) * 0.002 : fibreSin(ripple) * 0.003;
        const nearRoot = fibreMax(0, 1 - 6 * along);
        const offset =
          wrinkle * (1 - 0.82 * nearRoot) +
          (0.012 * fibreAbs(lateral) - 0.004) * fibreSin(along * FIBRE_PI) -
          nearRoot * (0.005 + 0.012 * lateral * lateral);
        point.copy(rowCentre).addScaledVector(rowAcross, rowWidth * lateral).addScaledVector(outward, offset);
        point.y += 0.012 * lateral * fibreSin(along * 6.73 + ripplePhase);
        pointNormal
          .copy(outward)
          .addScaledVector(rowAcross, -fibreCos(ripple) * 0.41)
          .normalize();
        builder.draw(
          point,
          pointNormal,
          shade * (0.76 + 0.16 * fibreSin(ripple) + 0.08 * along),
          lateral + 0.5,
          along,
          tile,
          rootGuide,
          tipGuide,
          tipWeight,
        );
        if (column && row) builder.stitch(columns);
      }
    }
  }
  const mirror = variant === 1 ? 1 : -1;
  if (isShambler) {
    if (variant === 0) {
      addStrip('chest', -0.119, 1.397, 0.289, 0.092, 8, -0.059, 0.034, 1, 0.27);
      addStrip('chest', 0.139, 1.415, 0.232, 0.057, 9, 0.012, 0.036);
      addStrip('hips', 0.086, 1.025, 0.247, 0.108, 8, 0.064, 0.043, -1);
    } else if (variant === 1) {
      addStrip('chest', 0.11, 1.353, 0.157, 0.051, 9, 0.029, 0.025);
      addStrip('chest', -0.087, 1.488, 0.253, 0.059, 13, -0.038, 0.054, 1, -0.34);
      addStrip('hips', -0.122, 0.977, 0.174, 0.069, 15, -0.041, 0.061);
    } else {
      addStrip('chest', 0.149, 1.425, 0.166, 0.081, 8, 0.007, 0.045);
      addStrip('chest', -0.099, 1.26, 0.21, 0.023, 12, -0.035, 0.062);
      addStrip('hips', -0.111, 0.992, 0.227, 0.074, 9, -0.045, 0.054);
    }
  } else if (isBrute) {
    addStrip('hips', mirror * 0.167, 1.015, 0.253, 0.067, 12, 0.034 * mirror, 0.097, 1, -0.37);
    addStrip('hips', -0.145 * mirror, 1.011, 0.193, 0.105, 11, 0.027, 0.075);
    addStrip('chest', -0.101, 1.409, 0.282, 0.133, variant === 0 ? 8 : 11, -0.081, 0.062, -1, 0.3);
  } else {
    addStrip('chest', 0.134 * mirror, 1.393, 0.212, 0.071, 10, 0.032 * mirror, 0.037);
    addStrip('hips', -0.092 * mirror, 1.039, 0.224, 0.053, variant === 2 ? 11 : 12, -0.068 * mirror, 0.074, 1, 0.36);
    addStrip('chest', -0.119 * mirror, 1.307, 0.287, 0.093, 8, -0.033 * mirror, 0.027, -1);
  }
  for (const armSign of [-1, 1]) {
    const sideLetter = armSign > 0 ? 'L' : 'R';
    const armBind = builder.bind['arm' + sideLetter];
    const armX = armBind[0] / scale + armSign * 0.064;
    const armY = armBind[1] / scale - 0.04;
    const tile = isShambler ? (variant === 1 ? 9 : 8) : isBrute ? 11 : armSign === mirror ? 10 : 14;
    addStrip(
      'arm' + sideLetter,
      armX,
      armY,
      armSign === mirror ? 0.136 : 0.089,
      isBrute ? 0.071 : 0.041,
      tile,
      armSign * 0.045,
      isBrute ? 0.049 : 0.027,
      1,
      0.34 * armSign,
    );
    if (armSign === mirror) {
      addStrip('arm' + sideLetter, armX + 0.013 * armSign, armY - 0.008, 0.136, 0.017, 14, 0.049 * armSign, 0.029);
    }
  }
  const kneeLetter = mirror > 0 ? 'L' : 'R';
  const kneeBind = builder.bind['knee' + kneeLetter];
  addStrip(
    'knee' + kneeLetter,
    kneeBind[0] / scale,
    kneeBind[1] / scale - 0.024,
    isBrute ? 0.142 : 0.099,
    isBrute ? 0.082 : 0.047,
    isShambler ? 15 : isBrute ? 11 : 10,
    0.022 * mirror,
    0.027,
  );
}
