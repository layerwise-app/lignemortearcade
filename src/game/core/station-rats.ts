import {
  Bone,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  CatmullRomCurve3,
  Color,
  DoubleSide,
  Euler,
  Group,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Skeleton,
  SkinnedMesh,
  Sphere,
  SRGBColorSpace,
  Vector3,
} from 'three';

/** One ear of the rat rig: side (-1 left, 1 right) and its bone index. */
interface RatEarRig {
  s: number;
  id: number;
}

/** One leg of the rat rig in bind pose. `id` is the hip bone; knee and foot bones follow it. */
interface RatLegRig {
  s: number;
  rear: boolean;
  id: number;
  start: Vector3;
  mid: Vector3;
  foot: Vector3;
  upper: Vector3;
  lower: Vector3;
  thigh: number;
  shin: number;
}

/** A rat route: model size, floor height (negative = on the rails), then the x/z waypoints. */
type RatRoute = [number, number, ...[number, number][]];

/** A rat instance with its skeleton, its route and its scripted flight along it. */
interface RatActor {
  group: Group;
  mesh: SkinnedMesh;
  bones: Bone[];
  route: CatmullRomCurve3;
  length: number;
  size: number;
  seed: number;
  rail: boolean;
  delay: number;
  sniff: number;
  speed: number;
  range: number;
  bounds: Sphere;
  start: number;
  distance: number;
  speedNow: number;
}

/** One ring of a leg's skin: centre, half extents, the two bones it is weighted to, and shading. */
interface RatLegRing {
  p: Vector3;
  w: number;
  h: number;
  joint: number;
  second: number;
  weight: number;
  shade: number;
  hide: boolean;
}

export const {
  abs: ratAbs,
  sin: ratSin,
  cos: ratCos,
  min: ratMin,
  max: ratMax,
  sqrt: ratSqrt,
  floor: ratFloor,
  PI: RAT_PI,
  atan2: ratAtan2,
  exp: ratExp,
} = Math;
export const RAT_TAU = RAT_PI * 2;
/** Clamp to 0..1. */
export const ratClamp01 = (value: number): number => ratMin(1, ratMax(0, value));
export const ratLerp = (from: number, to: number, amount: number): number => from + (to - from) * amount;
/** Clamped smoothstep over 0..1. */
export const ratSmoothstep01 = (value: number): number => ratClamp01(value) ** 2 * (3 - 2 * ratClamp01(value));
/** Seeded linear congruential generator returning values in 0..1. */
export const createRatLcgRandom =
  (seed: number) =>
  (): number =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
export const makeRatVector = (x: number = 0, y: number = 0, z: number = 0): Vector3 => new Vector3(x, y, z);
export const RAT_AXIS_X = makeRatVector(1);
export const ratScratchA = makeRatVector();
export const ratScratchB = makeRatVector();
export const ratScratchC = makeRatVector();
export const ratScratchD = makeRatVector();
export const ratScratchQuaternion = new Quaternion();
export const ratScratchEuler = new Euler();

/** Builds the rat material with its procedural fur atlas (body fur on top, skin and tail strips below). */
export function createRatFurMaterial(): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ side: DoubleSide, vertexColors: true, roughness: 1 });
  if (typeof document > 'u') return material;
  const random = createRatLcgRandom(731);
  const width = 320;
  const height = 384;
  const texelCount = width * height;
  const fur = new Float32Array(texelCount);
  for (let stroke = 0; stroke < 19e3; stroke++) {
    const startX = random() * width;
    const startY = random() * 326 - 16;
    const strokeLength = 3 + ratFloor(13 * random());
    const drift = 0.41 * ratSin(startX * 0.047) * ratCos(startY * 0.023) + 0.59 * (random() - 0.5);
    const strength = (random() - 0.55) * 0.76;
    for (let step = 0; step < strokeLength; step++) {
      const row = ratFloor(startY + step);
      if (row < 0 || row >= 315) continue;
      const strokeX = startX + drift * step;
      const fraction = strokeX - ratFloor(strokeX);
      const texel = row * width + ((ratFloor(strokeX) + width) % width);
      const amount = strength * ratSin((RAT_PI * step) / strokeLength);
      fur[texel] += amount * (1 - fraction);
      fur[texel + 1] += amount * fraction;
    }
  }
  function paintLayer(layer: string): CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d') as CanvasRenderingContext2D;
    const image = context.createImageData(width, height);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const texel = y * width + x;
        const inFur = y < 315;
        const inTail = y >= 358;
        const inDark = y >= 337 && y < 358;
        const tailRings = inTail ? 0.5 + 0.5 * ratCos(x * 2.35 + 0.32 * ratSin(y * 0.65)) : 0;
        let red: number;
        let green: number;
        let blue: number;
        if (layer === 'pigment') {
          red = green = blue = inFur ? 188 + 86 * fur[texel] + 20 * random() : inTail ? 222 - tailRings * 40 : 255;
        } else if (layer === 'grain') {
          red =
            128 +
            (inFur ? 44 * (fur[texel] - fur[ratMax(0, texel - 1)]) : inTail ? 28 * ratSin(x * 2.35) : 0);
          green = 128 + (inFur ? 40 * (fur[texel] - fur[ratMax(0, texel - width)]) : 0);
          blue = 255;
        } else {
          red = 255;
          green = inFur ? 214 + 32 * fur[texel] : inTail ? 157 + tailRings * 30 : inDark ? 49 : 142;
          blue = 0;
        }
        image.data[texel * 4] = red;
        image.data[texel * 4 + 1] = green;
        image.data[texel * 4 + 2] = blue;
        image.data[texel * 4 + 3] = 255;
      }
    context.putImageData(image, 0, 0);
    const texture = new CanvasTexture(canvas);
    texture.name = 'Rat ' + layer;
    texture.flipY = false;
    return texture;
  }
  material.map = paintLayer('pigment');
  material.map.colorSpace = SRGBColorSpace;
  material.normalMap = paintLayer('grain');
  material.roughnessMap = paintLayer('wear');
  return material;
}

/** Bind-pose bone positions: hips, chest, head, then ears, legs (hip, knee, foot each) and the tail chain. */
export const RAT_BONE_BIND_POSITIONS: Vector3[] = [makeRatVector(0, 48, -55), makeRatVector(0, 51, 39), makeRatVector(0, 51, 77)];
export const RAT_LEG_RIGS: RatLegRig[] = [];
export const RAT_EAR_RIGS: RatEarRig[] = [];
for (const side of [-1, 1]) {
  RAT_EAR_RIGS.push({ s: side, id: RAT_BONE_BIND_POSITIONS.length });
  RAT_BONE_BIND_POSITIONS.push(makeRatVector(19 * side, 65, 84));
}
for (const rear of [false, true])
  for (const side of [-1, 1]) {
    const start = rear ? makeRatVector(20 * side, 48, -60) : makeRatVector(16 * side, 46, 42);
    const mid = rear ? makeRatVector(27 * side, 26, -32) : makeRatVector(21 * side, 23, 26);
    const foot = rear ? makeRatVector(28 * side, 6, -75) : makeRatVector(22 * side, 5, 50);
    RAT_LEG_RIGS.push({
      s: side,
      rear: rear,
      id: RAT_BONE_BIND_POSITIONS.length,
      start: start,
      mid: mid,
      foot: foot,
      upper: mid.clone().sub(start),
      lower: foot.clone().sub(mid),
      thigh: start.distanceTo(mid),
      shin: mid.distanceTo(foot),
    });
    RAT_BONE_BIND_POSITIONS.push(start, mid, foot);
  }
export const RAT_TAIL_FIRST_BONE = RAT_BONE_BIND_POSITIONS.length;
export const RAT_TAIL_SEGMENTS = 13;
for (let segment = 0; segment <= RAT_TAIL_SEGMENTS; segment++)
  RAT_BONE_BIND_POSITIONS.push(makeRatVector(0, 2.4 + 32 * ratExp(-segment * 0.44), -106 - segment * 16));

/** Builds the skinned rat mesh: body, fur tufts, ears, eyes, nose, whiskers, legs, toes and tail. */
export function buildRatSkinnedGeometry(): BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const skinIndices: number[] = [];
  const skinWeights: number[] = [];
  const indices: number[] = [];
  const random = createRatLcgRandom(48015);
  const scratchColor = new Color();
  function pushVertex(
    position: Vector3,
    bone: number,
    color: number | Color,
    shade: number,
    u: number = 0.5,
    v: number = 0.848,
    secondBone: number = 0,
    secondWeight: number = 0,
  ): void {
    positions.push(position.x, position.y, position.z);
    if (typeof color == 'number') scratchColor.setHex(color);
    else scratchColor.copy(color);
    colors.push(scratchColor.r * shade, scratchColor.g * shade, scratchColor.b * shade);
    uvs.push(u, v);
    skinIndices.push(bone, secondBone, 0, 0);
    skinWeights.push(1 - secondWeight, secondWeight, 0, 0);
  }
  /** Emits a (columns + 1) x (rows + 1) grid of vertices through `emit` and joins them with triangles. */
  function buildGrid(columns: number, rows: number, emit: (u: number, v: number) => void): void {
    for (let row = 0; row <= rows; row++)
      for (let column = 0; column <= columns; column++) {
        const vertex = positions.length / 3;
        const stride = columns + 1;
        emit(column / columns, row / rows);
        if (column && row)
          indices.push(vertex - stride - 1, vertex - 1, vertex, vertex - stride - 1, vertex, vertex - stride);
      }
  }
  function buildEllipsoid(
    bone: number,
    centerX: number,
    centerY: number,
    centerZ: number,
    radiusX: number,
    radiusY: number,
    radiusZ: number,
    color: number,
    atlasV: number = 0.848,
  ): void {
    buildGrid(10, 6, (around, along) => {
      const angle = around * RAT_TAU;
      const latitude = (along - 0.5) * 3.13;
      ratScratchA.set(
        radiusX * ratSin(angle) * ratCos(latitude),
        radiusY * ratCos(angle) * ratCos(latitude),
        radiusZ * ratSin(latitude),
      );
      ratScratchA.x += centerX;
      ratScratchA.y += centerY;
      ratScratchA.z += centerZ;
      pushVertex(
        ratScratchA,
        bone,
        color,
        0.83 + 0.17 * ratCos(angle),
        0.36 + 0.2 * around,
        atlasV + 0.016 * (along - 0.5),
      );
    });
  }
  function buildTube(bone: number, from: Vector3, to: Vector3, radii: number[], color: number): void {
    const axis = to.clone().sub(from).normalize();
    const side = makeRatVector().crossVectors(RAT_AXIS_X, axis).normalize();
    const up = makeRatVector().crossVectors(axis, side);
    buildGrid(8, radii.length - 1, (around, along) => {
      const radius = radii[Math.round(along * (radii.length - 1))];
      ratScratchA.lerpVectors(from, to, along * 1.14 - 0.07)
        .addScaledVector(side, ratSin(around * RAT_TAU) * radius)
        .addScaledVector(up, ratCos(around * RAT_TAU) * radius);
      pushVertex(ratScratchA, bone, color, 0.71 + random() * 0.28, 0.2 + 0.6 * around, 0.848 + (along - 0.5) * 0.02);
    });
  }
  // Body cross-sections from tail root to nose: z, centre height, half width, half height.
  const bodyProfile = [
      [-114, 37, 2, 2],
      [-110, 40, 13, 16],
      [-100, 45, 24, 26],
      [-83, 49, 32, 34],
      [-62, 51, 38, 38],
      [-42, 51, 39, 39],
      [-20, 51, 37, 38],
      [1, 51, 34, 36],
      [23, 50, 31, 34],
      [42, 50, 29, 32],
      [56, 51, 27, 29],
      [69, 53, 24, 25],
      [78, 54, 23, 23],
      [87, 53, 24, 22],
      [96, 50, 23, 21],
      [106, 47, 19.5, 19],
      [115, 42, 16, 15],
      [124, 37, 14, 12],
      [132, 34, 12, 10],
      [141, 32, 7, 6],
      [146, 32, 2, 2],
  ];
  const bellyColor = new Color(5915187);
  const backColor = new Color(10324850);
  const flankColor = new Color(4208174);
  const bodyColor = new Color();
  /** Writes the body surface point at (around, along) into `target` and its fur colour into `bodyColor`. */
  function sampleBody(around: number, along: number, target: Vector3): void {
    const profileAt = ratMin(bodyProfile.length - 1.00001, along * (bodyProfile.length - 1));
    const profileIndex = ratFloor(profileAt);
    const section = bodyProfile[profileIndex];
    const nextSection = bodyProfile[profileIndex + 1];
    const angle = (around - 0.5) * RAT_TAU;
    const z = ratLerp(section[0], nextSection[0], profileAt - profileIndex);
    const centerY = ratLerp(section[1], nextSection[1], profileAt - profileIndex);
    const halfWidth = ratLerp(section[2], nextSection[2], profileAt - profileIndex);
    const halfHeight = ratLerp(section[3], nextSection[3], profileAt - profileIndex);
    target.set(halfWidth * ratSin(angle), centerY + halfHeight * ratCos(angle), z);
    const backBlend = ratSmoothstep01((-ratCos(angle) - 0.05) * 1.6);
    bodyColor
      .copy(bellyColor)
      .lerp(backColor, 0.69 * backBlend)
      .lerp(flankColor, 0.73 * ratSmoothstep01(ratCos(angle) * 1.2 - 0.22));
    const eyeShadow = ratExp(-((ratAbs(target.x) - 19) ** 2 + (target.y - 52) ** 2 + (z - 106) ** 2) * 0.012);
    const mottle =
      0.8 + 0.25 * random() + 0.056 * ratSin(37 * around + z * 0.089) * ratSin(77 * around - z * 0.035);
    bodyColor.multiplyScalar(mottle * (1 - 0.63 * eyeShadow));
  }
  function pushBodyVertex(position: Vector3, u: number, along: number, shade: number): void {
    const front = position.z >= 40;
    const bone = front ? 1 : 0;
    const blend = ratSmoothstep01(front ? (position.z - 52) / 36 : (position.z + 67) / 106);
    pushVertex(position, bone, bodyColor, shade, u, 0.025 + 0.766 * (1 - along), bone + 1, blend);
  }
  buildGrid(24, 40, (around, along) => {
    sampleBody(around, along, ratScratchA);
    pushBodyVertex(ratScratchA, around, along, 0.91 + 0.11 * random());
  });
  for (let tuft = 0; tuft < 1750; tuft++) {
    const around = 0.075 + 0.85 * random();
    const along = 0.084 + 0.828 * random();
    const angle = (around - 0.5) * RAT_TAU;
    sampleBody(around, along, ratScratchA);
    const tuftLength = (2 + 5.4 * random()) * (along > 0.69 ? 0.63 : 1);
    const shade = 0.77 + random() * 0.74;
    const firstVertex = positions.length / 3;
    ratScratchC.set(ratCos(angle), -ratSin(angle), 0).multiplyScalar(0.22 + 0.39 * random());
    ratScratchB.set(ratSin(angle), ratCos(angle), 0).multiplyScalar(0.12);
    ratScratchD.copy(ratScratchA).addScaledVector(ratScratchB, -1).add(ratScratchC);
    pushBodyVertex(ratScratchD, around + 0.002, along, shade);
    ratScratchD.addScaledVector(ratScratchC, -2);
    pushBodyVertex(ratScratchD, around - 0.002, along, shade);
    ratScratchD.copy(ratScratchA)
      .addScaledVector(ratScratchB, tuftLength * 2.9)
      .addScaledVector(ratScratchC, random() * 3 - 1.5);
    ratScratchD.z -= tuftLength;
    pushBodyVertex(ratScratchD, around, along - 0.018, shade * 1.34);
    indices.push(firstVertex + 1, firstVertex, firstVertex + 2);
  }
  for (const { s: side, id: earBone } of RAT_EAR_RIGS) {
    const earRoot = RAT_BONE_BIND_POSITIONS[earBone];
    // Ear rings from rim to base: radius scale, depth, colour.
    const earProfile = [
        [0.018, -3, 6307384],
        [0.36, -1.9, 9330258],
        [0.68, 0.7, 10312009],
        [0.86, 2.2, 11039588],
        [0.97, 2.5, 11237733],
        [1, 0.86, 8871247],
        [0.89, -1.6, 7426633],
        [0.51, -3.3, 7424834],
        [0.012, -4, 6571839],
    ];
    buildGrid(18, earProfile.length - 1, (around, along) => {
      const [radiusScale, depth, color] = earProfile[Math.round(along * (earProfile.length - 1))];
      const angle = RAT_TAU * around;
      const across = ratSin(angle) * radiusScale * (8.7 + 1.6 * ratCos(angle));
      const upward = ratCos(angle) * radiusScale * 11.4;
      ratScratchA.set(
        side * (0.75 * across + 0.66 * depth + 0.27 * upward + 4),
        upward + 8,
        -0.66 * across + 0.75 * depth - 0.26 * upward - 1,
      ).add(earRoot);
      pushVertex(ratScratchA, earBone, color, 0.83 + 0.17 * ratCos(angle));
    });
    buildEllipsoid(2, 17.6 * side, 52, 105, 4.15, 4.7, 5.31, 3942946, 0.32);
    buildEllipsoid(2, 18.3 * side, 52, 106, 4, 3.8, 4.36, 854536, 0.901);
    buildEllipsoid(2, 3 * side, 33.2, 145, 2.35, 1.4, 1.75, 3482662, 0.901);
    for (let whisker = 0; whisker < 8; whisker++) {
      const whiskerRoot = makeRatVector(12 * side, 30 + random() * 7, 126 + random() * 10);
      const whiskerLength = 18 + random() * 31;
      const lift = (random() - 0.24) * 0.67;
      const sweep = random() - 0.66;
      buildGrid(1, 4, (across, along) => {
        const thickness = (0.31 - 0.235 * along) * (across - 0.5);
        ratScratchA.set(
          side * (along * whiskerLength),
          lift * along * whiskerLength - along * along * 2.7 + thickness,
          sweep * along * whiskerLength - 5 * along * along,
        ).add(whiskerRoot);
        pushVertex(ratScratchA, 2, 8218963, 0.55 - 0.33 * along, 0.5, 0.44);
      });
    }
  }
  buildEllipsoid(2, 0, 32.2, 144, 5.55, 3.9, 3.35, 7749685, 0.901);
  buildEllipsoid(2, 0, 25.9, 136, 6.5, 1.6, 5.6, 5124136);
  function buildLeg({ s: side, rear, id: hipBone, start, mid, foot }: RatLegRig): void {
    const rings: RatLegRing[] = [];
    function addRing(
      from: Vector3,
      to: Vector3,
      amount: number,
      halfWidth: number,
      halfHeight: number,
      joint: number,
      second: number,
      weight: number,
      shade: number,
      hide: boolean = false,
    ): void {
      rings.push({
        p: makeRatVector().lerpVectors(from, to, amount),
        w: halfWidth,
        h: halfHeight,
        joint: joint,
        second: second,
        weight: weight,
        shade: shade,
        hide: hide,
      });
    }
    const pawLength = rear ? 28 : 15;
    const toeTip = foot.clone();
    toeTip.z += pawLength;
    toeTip.y -= 2;
    for (const [amount, halfWidth, halfHeight, weight] of rear
      ? [
          [-0.31, 5, 7, 1],
          [-0.13, 11, 15, 0.9],
          [0.16, 16, 22, 0.55],
          [0.41, 17, 22, 0.27],
          [0.68, 15, 19, 0.08],
          [0.86, 12, 15, 0],
        ]
      : [
          [-0.21, 4, 7, 1],
          [0, 9, 13, 0.83],
          [0.32, 11, 14, 0.48],
          [0.6, 10, 12, 0.17],
          [0.8, 8, 10, 0],
        ])
      addRing(start, mid, amount, halfWidth, halfHeight, hipBone, rear ? 0 : 1, weight, 0.99);
    const kneeWidth = rear ? 10 : 7;
    addRing(start, mid, 1, kneeWidth, kneeWidth * 1.22, hipBone, hipBone + 1, 0.52, 0.86);
    for (const [amount, halfWidth, halfHeight, weight] of rear
      ? [
          [0.21, 8.6, 10, 0.88],
          [0.38, 7.6, 8.6, 1],
          [0.62, 6, 6.6, 1],
          [0.8, 4.7, 5.1, 1],
        ]
      : [
          [0.22, 6.4, 8, 0.89],
          [0.49, 5.5, 6.3, 1],
          [0.76, 4.2, 4.5, 1],
        ])
      addRing(mid, foot, amount, halfWidth, halfHeight, hipBone, hipBone + 1, weight, 0.84 + amount * 0.46);
    addRing(mid, foot, 0.94, 3.8, 4.3, hipBone + 1, hipBone + 2, 0.28, 1.28);
    addRing(foot, toeTip, 0.03, 3.6, 4.2, hipBone + 1, hipBone + 2, 0.69, 1.32);
    addRing(foot, toeTip, 0.23, 3.7, 3.8, hipBone + 1, hipBone + 2, 0.95, 0.53, true);
    addRing(foot, toeTip, 0.65, 5, 3.5, hipBone + 1, hipBone + 2, 1, 0.65, true);
    addRing(foot, toeTip, 0.87, 5.2, 2.9, hipBone + 1, hipBone + 2, 1, 0.73, true);
    addRing(foot, toeTip, 1, 1.3, 1, hipBone + 1, hipBone + 2, 1, 0.87, true);
    buildGrid(12, rings.length - 1, (around, along) => {
      const ringIndex = Math.round(along * (rings.length - 1));
      const {
        p: center,
        w: halfWidth,
        h: halfHeight,
        joint,
        second,
        weight,
        shade,
        hide: bareSkin,
      } = rings[ringIndex];
      ratScratchB
        .subVectors(rings[ratMin(rings.length - 1, ringIndex + 1)].p, rings[ratMax(0, ringIndex - 1)].p)
        .normalize();
      const angle = RAT_TAU * around;
      const sine = ratSin(angle);
      const cosine = ratCos(angle);
      ratScratchA.copy(center);
      ratScratchA.x += halfWidth * sine;
      ratScratchA.y += halfHeight * ratScratchB.z * cosine;
      ratScratchA.z -= halfHeight * ratScratchB.y * cosine;
      const furShade = 0.72 + 0.22 * random() + 0.17 * sine * side;
      pushVertex(
        ratScratchA,
        joint,
        bareSkin ? 10118481 : 6179127,
        shade * furShade,
        around * 0.36 + 0.22,
        bareSkin ? 0.848 : 0.28 + 0.35 * along,
        second,
        weight,
      );
    });
    for (let toe = -2; toe <= 2; toe++) {
      const toeBase = makeRatVector(foot.x + toe * 1.58, 3, foot.z + pawLength - 5);
      const toeEnd = makeRatVector(foot.x + toe * 3.1 + side * 1.3, 1.8, toeBase.z + 11 - ratAbs(toe) * 2);
      buildTube(hipBone + 2, toeBase, toeEnd, [1, 1.27, 1.07, 0.23], 10054744);
    }
  }
  for (const leg of RAT_LEG_RIGS) buildLeg(leg);
  for (let segment = 0; segment < RAT_TAIL_SEGMENTS; segment++) {
    const tailBone = RAT_TAIL_FIRST_BONE + segment;
    buildGrid(9, 4, (around, along) => {
      const tailAlong = (segment + along) / RAT_TAIL_SEGMENTS;
      const radius = (0.69 + 5.65 * (1 - tailAlong) ** 0.81) * (1 + 0.051 * ratCos(259 * tailAlong));
      ratScratchA.lerpVectors(RAT_BONE_BIND_POSITIONS[tailBone], RAT_BONE_BIND_POSITIONS[tailBone + 1], along);
      ratScratchA.x -= radius * ratSin(RAT_TAU * around);
      ratScratchA.y += radius * ratCos(RAT_TAU * around);
      pushVertex(
        ratScratchA,
        tailBone,
        11305066,
        0.69 + 0.26 * ratCos(RAT_TAU * around) + 0.13 * random(),
        0.02 + 0.96 * tailAlong,
        0.969 + 0.021 * (around - 0.5),
        tailBone + 1,
        along,
      );
    });
  }
  const geometry = new BufferGeometry();
  const setAttribute = (name: string, values: number[], itemSize: number, ArrayType: any = Float32Array) =>
    geometry.setAttribute(name, new BufferAttribute(new ArrayType(values), itemSize));
  setAttribute('position', positions, 3);
  setAttribute('color', colors, 3);
  setAttribute('uv', uvs, 2);
  setAttribute('skinIndex', skinIndices, 4, Uint16Array);
  setAttribute('skinWeight', skinWeights, 4);
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** The six rat routes of the station. */
export const RAT_ROUTES: RatRoute[] = [
    [
      1.01,
      0,
      [-7.255, 14.12],
      [-6.77, 13.77],
      [-6.54, 13.52],
      [-6.64, 13.06],
      [-6.88, 12.58],
      [-7.04, 12.13],
      [-7.11, 12.08],
      [-7.185, 12.04],
    ],
    [0.86, 0, [-6.94, 14.64], [-7.05, 14.99], [-7.42, 15.36], [-7.63, 15.41], [-7.86, 15.4], [-8.2, 15.38]],
    [
      0.96,
      -0.969,
      [-2.752, 14.56],
      [-2.753, 13.93],
      [-2.75, 13.16],
      [-2.754, 12.12],
      [-2.75, 11.38],
      [-2.752, 10.48],
    ],
    [0.93, 0, [-6.45, -11.39], [-7.02, -11.69], [-7.96, -11.53], [-8.75, -11.36], [-8.91, -11.35]],
    [0.82, 0, [-7.04, -10.16], [-7.36, -10.25], [-7.84, -10.21], [-8.51, -10.47], [-9.15, -10.46]],
    [0.97, 0, [5.53, 13.44], [5.87, 13.69], [6.58, 13.64], [7.42, 14.13], [8.07, 14.09], [8.91, 14.09]],
];
export const ratHipScratch = makeRatVector();
export const ratFootScratch = makeRatVector();
export const ratKneeScratch = makeRatVector();

/** Poses one leg (hip, knee, foot bones) for the gait phase with two-bone inverse kinematics. */
export function poseRatLeg(bones: Bone[], leg: RatLegRig, gaitPhase: number, run: number): void {
  const { s: side, rear, id: hipBone, start, mid, upper, lower, thigh, shin } = leg;
  const bodyBone = bones[rear ? 0 : 1];
  ratHipScratch.subVectors(start, RAT_BONE_BIND_POSITIONS[rear ? 0 : 1])
    .applyQuaternion(bodyBone.quaternion)
    .add(bodyBone.position);
  const legPhase = (gaitPhase + (rear ? 0.49 : 0) + side * (rear ? 0.054 : 0.083) + 1) % 1;
  const stanceShare = rear ? 0.26 : 0.221;
  const swing = ratClamp01((legPhase - stanceShare) / (1 - stanceShare));
  const stride = legPhase < stanceShare ? 0.5 - legPhase / stanceShare : ratSmoothstep01(swing) - 0.5;
  ratFootScratch.copy(leg.foot);
  ratFootScratch.z += run * (stride * stanceShare * 218 + (rear ? 8 : -6));
  ratFootScratch.y += run * ratSin(swing * RAT_PI) * (rear ? 18 : 13);
  const reachZ = ratFootScratch.z - ratHipScratch.z;
  const reachY = ratHipScratch.y - ratFootScratch.y;
  const reach = ratMin(Math.hypot(reachZ, reachY), thigh + shin - 0.4);
  const kneeAlong = (thigh * thigh - shin * shin + reach * reach) / (2 * reach);
  const kneeOffset = (rear ? 1 : -1) * ratSqrt(ratMax(0, thigh * thigh - kneeAlong * kneeAlong));
  const reachAngle = ratAtan2(reachZ, reachY);
  const sine = ratSin(reachAngle);
  const cosine = ratCos(reachAngle);
  ratKneeScratch.set(
    mid.x,
    ratHipScratch.y - kneeAlong * cosine + kneeOffset * sine,
    ratHipScratch.z + kneeAlong * sine + kneeOffset * cosine,
  );
  ratFootScratch.z = ratHipScratch.z + sine * reach;
  bones[hipBone].position.copy(ratHipScratch);
  bones[hipBone].quaternion.setFromAxisAngle(
    RAT_AXIS_X,
    ratAtan2(upper.z, -upper.y) - ratAtan2(ratKneeScratch.z - ratHipScratch.z, ratHipScratch.y - ratKneeScratch.y),
  );
  bones[hipBone + 1].position.copy(ratKneeScratch);
  bones[hipBone + 1].quaternion.setFromAxisAngle(
    RAT_AXIS_X,
    ratAtan2(lower.z, -lower.y) - ratAtan2(ratFootScratch.z - ratKneeScratch.z, ratKneeScratch.y - ratFootScratch.y),
  );
  bones[hipBone + 2].position.copy(ratFootScratch);
  bones[hipBone + 2].rotation.x = ratSin(swing * RAT_TAU) * run * 0.25;
}

/** Poses the whole skeleton: sniffing idle blended with the run cycle, ears, legs and a trailing tail. */
export function poseRatSkeleton(rat: RatActor, time: number, run: number, turn: number): void {
  const { bones, seed, size, distance, rail } = rat;
  const gaitPhase = distance / (0.218 * size);
  const gaitAngle = gaitPhase * RAT_TAU;
  const clock = time + seed;
  const idle = 1 - run;
  const rearUp = ratSmoothstep01(ratSin(clock * 4.15) + 0.25) * idle;
  const gaitSin = ratSin(gaitAngle) * run;
  const gaitCos = ratCos(gaitAngle) * run;
  const breathing = ratSin(clock * 8.9) * idle;
  const earBounce = ratSin(gaitAngle + 1.6) * run;
  const sniffing = idle * (0.061 * ratSin(clock * 34) + 0.031 * ratSin(clock * 26)) * (0.4 + rearUp);
  const lookAround = idle * 0.31 * (ratSin(clock * 3.1) + 0.46 * ratSin(clock * 6.9));
  const hips = bones[0];
  const chest = bones[1];
  const head = bones[2];
  hips.position.set(-1.9 * gaitCos, 48 + breathing - 4 * gaitSin, -55 + 4 * gaitCos);
  hips.rotation.set(0.111 * gaitCos, -0.38 * turn + 0.025 * gaitSin, 0.074 * gaitSin);
  chest.position.set(1.9 * gaitCos, 48 + 1.3 * breathing + 3 * rearUp + 3 * gaitSin, 39 - 4 * gaitCos);
  chest.rotation.set(
    0.062 * gaitSin + 0.08 * idle - 0.15 * rearUp,
    0.45 * turn + 0.16 * lookAround,
    -0.065 * gaitSin,
  );
  head.position.subVectors(RAT_BONE_BIND_POSITIONS[2], RAT_BONE_BIND_POSITIONS[1]).applyQuaternion(chest.quaternion).add(chest.position);
  head.rotation.set(
    0.062 + idle * 0.125 - rearUp * 0.42 + sniffing + 0.045 * gaitSin,
    lookAround + turn * 0.8,
    0.08 * lookAround + 0.043 * gaitSin,
  );
  for (const { s: side, id: earBone } of RAT_EAR_RIGS) {
    const ear = bones[earBone];
    ear.position.subVectors(RAT_BONE_BIND_POSITIONS[earBone], RAT_BONE_BIND_POSITIONS[2]).applyQuaternion(head.quaternion).add(head.position);
    ear.quaternion.copy(head.quaternion);
    const twitch = ratSmoothstep01(7 * ratSin(4 * clock + 2.7 * side) - 6.12) * 0.39 * idle;
    ear.quaternion.multiply(
      ratScratchQuaternion.setFromEuler(
        ratScratchEuler.set(-0.42 * run - twitch - 0.08 * earBounce, 0.12 * side * lookAround, side * twitch),
      ),
    );
  }
  for (const leg of RAT_LEG_RIGS) poseRatLeg(bones, leg, gaitPhase, run);
  const tailRoot = bones[RAT_TAIL_FIRST_BONE];
  tailRoot.position.subVectors(RAT_BONE_BIND_POSITIONS[RAT_TAIL_FIRST_BONE], RAT_BONE_BIND_POSITIONS[0]).applyQuaternion(hips.quaternion).add(hips.position);
  const tailFreedom = rail ? 0.11 : 1;
  const trailDistance = ratMax(0, distance - 0.303 * size);
  const trailPoint = rat.route.getPointAt(trailDistance / rat.length, ratScratchA).sub(rat.group.position);
  const heading = rat.group.rotation.y;
  const trailBend =
    -2.64 * ((trailPoint.x * ratCos(heading) - trailPoint.z * ratSin(heading)) / (0.303 * size));
  for (let segment = 1; segment <= RAT_TAIL_SEGMENTS; segment++) {
    const tailBone = bones[RAT_TAIL_FIRST_BONE + segment];
    const along = segment / RAT_TAIL_SEGMENTS;
    const previous = bones[RAT_TAIL_FIRST_BONE + segment - 1];
    const yaw =
      tailFreedom *
      (along *
        ((0.93 - 0.7 * ratSmoothstep01(distance / 0.29)) * idle * ratSin(seed + along * 2.7) +
          0.149 * ratSin(4 * clock - along * 3)) +
        0.078 * run * ratSin(gaitAngle * 0.5 - along * 6) +
        trailBend * along);
    const height =
      RAT_BONE_BIND_POSITIONS[RAT_TAIL_FIRST_BONE + segment].y +
      ratExp(-segment * 0.38) * (tailRoot.position.y - 34) +
      run * (3 + 3 * ratSin(gaitAngle - segment * 0.25)) * (1 - along);
    const span = ratSqrt(ratMax(0, 256 - (height - previous.position.y) ** 2));
    tailBone.position.set(
      previous.position.x - span * ratSin(yaw),
      height,
      previous.position.z - span * ratCos(yaw),
    );
    tailBone.rotation.y = yaw;
  }
}

/** Creates one rat (skeleton, tinted skinned mesh, route) and adds it, hidden, to `parent`. */
export function createRatActor(
  parent: Group,
  geometry: BufferGeometry,
  baseMaterial: MeshStandardMaterial,
  [size, floorY, ...waypoints]: RatRoute,
  index: number,
): RatActor {
  const group = new Group();
  const bones = RAT_BONE_BIND_POSITIONS.map((bindPosition) => {
    const bone = new Bone();
    bone.position.copy(bindPosition);
    group.add(bone);
    return bone;
  });
  group.updateMatrixWorld(true);
  const material = baseMaterial.clone();
  material.color.setScalar([1.13, 0.77, 0.94, 1.08, 0.88, 0.93][index]);
  const mesh = new SkinnedMesh(geometry, material);
  mesh.name = 'Rattus norvegicus';
  mesh.bind(new Skeleton(bones), new Matrix4());
  group.add(mesh);
  group.scale.setScalar(size * 0.001);
  group.visible = false;
  parent.add(group);
  const route = new CatmullRomCurve3(waypoints.map(([x, z]) => makeRatVector(x, floorY, z)));
  const routeLength = route.getLength();
  const seed = 1.37 + 3.41 * index;
  return {
    group: group,
    mesh: mesh,
    bones: bones,
    route: route,
    length: routeLength,
    size: size,
    seed: seed,
    rail: floorY < 0,
    delay: 0.096 + 0.049 * ratSin(seed),
    sniff: 0.61 + (1 + ratSin(seed)) * 0.83,
    speed: 1.93 + 0.26 * ratCos(seed),
    range: 2.47 + 0.35 * ratSin(seed),
    bounds: new Sphere(group.position, 0.34),
  } as unknown as RatActor;
}

/** True when gunfire, an explosion, an impact, the player or a living enemy is close enough to scare the rat. */
export function isRatDisturbed(world: any, rat: RatActor): boolean {
  const position = rat.group.position;
  for (const event of world.events)
    if (
      (event.type === 'shot' && position.distanceToSquared(event.origin) < 75) ||
      (event.type === 'detonate' && position.distanceToSquared(event.pos) < 136) ||
      (event.type === 'impact' && position.distanceToSquared(event.pos) < 4)
    )
      return true;
  if (position.distanceToSquared(world.player) < rat.range * rat.range) return true;
  for (const enemy of world.enemies) if (enemy.death < 0 && position.distanceToSquared(enemy) < 4) return true;
  return false;
}

/** Moves the rat along its route as a pure function of time: a short sniffing creep, then the dash to the end. */
export function advanceRatAlongRoute(rat: RatActor, time: number): void {
  const creep = ratClamp01((ratMin(time, rat.start) - rat.sniff) / 0.42);
  let distance = 0.208 * ratSmoothstep01(creep);
  let speedNow = (0.208 * 6 * creep * (1 - creep)) / 0.42;
  if (time >= rat.start) {
    const elapsed = time - rat.start;
    const topSpeed = rat.speed;
    const accelTime = 0.126;
    const brakeTime = 0.181;
    const remaining = (rat.length - distance) / topSpeed + 0.5 * (accelTime + brakeTime) - elapsed;
    if (elapsed < accelTime) {
      speedNow = (topSpeed * elapsed) / accelTime;
      distance += 0.5 * speedNow * elapsed;
    } else if (remaining > brakeTime) {
      speedNow = topSpeed;
      distance += topSpeed * (elapsed - 0.5 * accelTime);
    } else {
      speedNow = (topSpeed * ratMax(0, remaining)) / brakeTime;
      distance = rat.length - 0.5 * speedNow * ratMax(0, remaining);
    }
  }
  if (distance !== rat.distance) rat.route.getPointAt(ratClamp01(distance / rat.length), rat.group.position);
  rat.speedNow = speedNow;
  rat.distance = distance;
}

/** Creates the station's rats: they wait hidden near their holes and bolt when disturbed. */
export function createStationRats() {
  const root = new Group();
  root.name = 'Rats';
  const geometry = buildRatSkinnedGeometry();
  const material = createRatFurMaterial();
  const rats = RAT_ROUTES.map((route, index) => createRatActor(root, geometry, material, route, index));
  let lastTime = -1;
  function reset(): void {
    lastTime = -1;
    for (const rat of rats) {
      rat.group.visible = false;
      rat.start = Infinity;
      rat.distance = rat.speedNow = 0;
      rat.group.position.copy(rat.route.points[0]);
    }
  }
  function update(world: any, _delta?: number, view?: any): void {
    const time = world.time;
    if (time < lastTime) reset();
    lastTime = time;
    const cameraPosition = view?.camera?.position ?? world.camera;
    for (const rat of rats) {
      const { group, length: routeLength, route } = rat;
      const position = group.position;
      if (rat.start === Infinity && isRatDisturbed(world, rat)) rat.start = time + rat.delay;
      advanceRatAlongRoute(rat, time);
      group.visible =
        position.distanceToSquared(cameraPosition) < 121 &&
        (!view?.visible || view.visible.intersectsSphere(rat.bounds));
      if (!group.visible) continue;
      const progress = rat.distance / routeLength;
      route.getPointAt(ratMax(0, progress - 0.1 / routeLength), ratScratchA);
      route.getPointAt(ratMin(1, progress + 0.1 / routeLength), ratScratchB);
      ratScratchC.subVectors(ratScratchB, ratScratchA);
      const run = ratSmoothstep01(rat.speedNow / 1.26);
      const turn = ratAtan2(
        (position.z - ratScratchA.z) * (ratScratchB.x - position.x) - (position.x - ratScratchA.x) * (ratScratchB.z - position.z),
        (position.z - ratScratchA.z) * (ratScratchB.z - position.z) +
          (position.x - ratScratchA.x) * (ratScratchB.x - position.x) +
          1e-4,
      );
      group.rotation.y = ratAtan2(ratScratchC.x, ratScratchC.z);
      poseRatSkeleton(rat, time, run, turn);
    }
  }
  function dispose(): void {
    geometry.dispose();
    for (const texture of [material.map, material.normalMap, material.roughnessMap]) texture?.dispose();
    material.dispose();
    for (const rat of rats) {
      (rat.mesh.material as MeshStandardMaterial).dispose();
      rat.mesh.skeleton.dispose();
    }
  }
  reset();
  return { root: root, update: update, reset: reset, dispose: dispose };
}
