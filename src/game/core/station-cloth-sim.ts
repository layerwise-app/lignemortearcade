import { BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, MeshStandardMaterial, SRGBColorSpace, Vector3 } from 'three';
import { loadPackedTexture } from './packed-texture-loader-weapon-geometry';

/** Authoring data of one cloth patch: where it hangs (or lies), its grid, its pins, and its tears. */
interface ClothPatchSpec {
  id: string;
  x: number;
  y: number;
  z: number;
  yaw?: number;
  w: number;
  h: number;
  nx: number;
  ny: number;
  surface: number;
  pins: number[];
  phase: number;
  air: number;
  travel: number;
  fold: number;
  /** Per column: how far down the cloth reaches, 0..1 (a ragged bottom edge). */
  edge: number[];
  /** Vertical tears: [column, start as a share of the height]. */
  cuts: number[][];
}

/** One cloth particle. `mass` 0 means pinned. */
interface ClothPoint {
  x: number;
  y: number;
  z: number;
  u: number;
  v: number;
  fold: number;
  mass: number;
  edge: boolean;
  pin: number;
  reach2: number;
  back?: any;
}

/** A cloth patch being simulated: spec, particles, links, and its slices of the shared vertex buffer. */
interface ClothPatch extends ClothPatchSpec {
  first: number;
  n: Vector3;
  floor: boolean;
  points: ClothPoint[];
  rows: number[][];
  links: number[];
  center: Vector3;
  p: Float32Array;
  rest: Float32Array;
  last: Float32Array;
  constraints: Float32Array;
}

/** Ray query against the station: returns the nearest hit within `maxDistance`, if any. */
type ClothRaycast = (origin: any, direction: Vector3, maxDistance: number) => any;

/** Pixel rectangles (x, y, width, height) of each patch in the 1024 px rags atlas. */
export const CLOTH_ATLAS_RECTS: Record<string, number[]> = {
    ribbon: [6, 6, 268, 1012],
    cover: [292, 6, 724, 636],
    warning: [292, 652, 724, 290],
    tape: [292, 952, 724, 66],
};
export const CLOTH_PATCH_SPECS: ClothPatchSpec[] = [
    {
      id: "ribbon",
      x: -8.605,
      y: 3.864,
      z: 13.6,
      w: 0.335,
      h: 1.335,
      nx: 8,
      ny: 27,
      surface: 0.0355,
      pins: [1, 7],
      phase: 4.12,
      air: 1,
      travel: 0.38,
      fold: 0.013,
      edge: [0.98, 1, 0.94, 0.96, 0.69, 0.73, 0.79, 0.81, 0.75],
      cuts: [
        [3, 0.53],
        [6, 0.65],
      ],
    },
    {
      id: "tape",
      x: -9.617,
      y: 1.107,
      z: 15.369,
      w: 0.072,
      h: 0.739,
      nx: 3,
      ny: 19,
      surface: 0.042,
      pins: [0, 1, 2, 3],
      phase: 2.98,
      air: 1.42,
      travel: 0.165,
      fold: 0.004,
      edge: [0.93, 1, 0.72, 0.76],
      cuts: [[1, 0.55]],
    },
    {
      id: "warning",
      x: -4.85,
      y: 0.756,
      z: -10.35,
      yaw: -0.43,
      w: 1.064,
      h: 0.434,
      nx: 18,
      ny: 9,
      surface: 0.175,
      pins: [1, 17],
      phase: 0.37,
      air: 0.86,
      travel: 0.147,
      fold: 0.018,
      edge: [
        0.99, 0.98, 1, 0.97, 0.99, 1, 0.97, 1, 1, 0.98, 1, 0.97, 0.99, 0.96, 0.97, 0.87, 0.89, 0.71, 0.69,
      ],
      cuts: [
        [2, 0.79],
        [15, 0.61],
      ],
    },
    {
      id: "cover",
      x: -7.499,
      y: 0,
      z: 9.379,
      w: 1.063,
      h: 0.868,
      nx: 16,
      ny: 17,
      surface: 0.752,
      pins: [1, 3, 11],
      phase: 1.38,
      air: 1,
      travel: 0.162,
      fold: 0.021,
      edge: [0.58, 0.67, 0.73, 0.78, 0.85, 0.82, 0.9, 0.97, 0.94, 1, 0.95, 0.9, 0.98, 0.95, 0.91, 0.84, 0.82],
      cuts: [
        [5, 0.63],
        [11, 0.75],
      ],
    },
];
/** Fixed cloth simulation step. */
export const CLOTH_FIXED_STEP = 1 / 60;
export const clampClothValue = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));
export const squareClothValue = (value: number): number => value * value;
export const clothRayDirectionScratch = new Vector3();
export const clothProbeScratch = new Vector3();
export const clothOffsetScratch = new Vector3();

export function createClothMaterial(): MeshStandardMaterial {
  const material = new MeshStandardMaterial({
    roughness: 1,
    metalness: 0.66,
    side: DoubleSide,
    vertexColors: true,
    alphaTest: 0.45,
  });
  material.normalScale.setScalar(0.56);
  return material;
}

/** Loads the rags textures and shows the mesh once they have settled (falling back to a flat colour). */
export function loadClothTextures(mesh: Mesh): void {
  if (typeof document > 'u') return;
  const material = mesh.material as MeshStandardMaterial;
  const prefix = './materials/rags-';
  mesh.visible = false;
  Promise.all(
    ['color', 'normal', 'orm'].map((kind) =>
      loadPackedTexture(prefix + kind + '.webp')
        .then((texture: any) => {
          texture.name = 'Station cloth ' + kind;
          texture.flipY = false;
          return texture;
        })
        .catch(() => null),
    ),
  ).then(([colorMap, normalMap, ormMap]) => {
    if (colorMap) {
      colorMap.colorSpace = SRGBColorSpace;
      material.map = colorMap;
    } else material.color.setHex(8877921);
    material.normalMap = normalMap;
    if (ormMap) material.roughnessMap = ormMap;
    else material.metalness = 0;
    mesh.visible = true;
  });
}

/** Lays out one patch: particles, stretch/shear/bend links and triangles, appended to the shared arrays. */
export function buildClothPatch(
  spec: ClothPatchSpec,
  positions: number[],
  indices: number[],
  uvs: number[],
  colors: number[],
) {
  const { id, nx, ny, w: width, h: height, phase, edge, cuts, pins } = spec;
  const onFloor = id === 'cover';
  const yawCos = Math.cos(spec.yaw || 0);
  const yawSin = Math.sin(spec.yaw || 0);
  const normal = new Vector3(yawSin, +onFloor, onFloor ? 0 : yawCos);
  const [atlasX, atlasY, atlasWidth, atlasHeight] = CLOTH_ATLAS_RECTS[id];
  const firstVertex = positions.length / 3;
  const points: ClothPoint[] = [];
  const links: number[] = [];
  const rows: number[][] = [];
  function link(a: number | null | undefined, b: number | null | undefined, stiffness: number): void {
    if (a == null || b == null) return;
    const totalMass = points[a].mass + points[b].mass;
    if (totalMass) links.push(a, b, (stiffness * points[a].mass) / totalMass, (stiffness * points[b].mass) / totalMass);
  }
  for (let row = 0; row <= ny; row++) {
    const rowPoints: number[] = (rows[row] = []);
    // Whether a tear runs between this column and the next one on this row.
    const isCut = (column: number): any => cuts.some(([cutColumn, cutStart]) => cutColumn === column && row >= cutStart * ny);
    for (let column = 0; column <= nx; column++) {
      const lastRow = Math.round(edge[column] * ny);
      if (
        row > lastRow ||
        (row &&
          (!column || isCut(column - 1) || rows[row - 1][column - 1] == null) &&
          (column === nx || isCut(column) || rows[row - 1][column + 1] == null))
      )
        continue;
      const u = (column + 0.36 * (isCut(column) - isCut(column - 1))) / nx;
      const v = (row + Math.max(0, 1 - (lastRow - row) / 2) * (edge[column] * ny - lastRow)) / ny;
      const across = (u - 0.5) * width;
      const down = v * height;
      const pinned = row === 0 && pins.includes(column);
      const x = spec.x + yawCos * across;
      const y = spec.y - (onFloor ? 0 : down) - (id === 'tape' ? 0.4 * across : 0);
      const z = spec.z - yawSin * across + (onFloor ? down : 0);
      const curl = (u - 0.45) * Math.sin(phase + 2.3 * v) * v;
      const fold =
        spec.fold *
        (Math.sin(u * 17 + 3 * v + phase) +
          Math.cos(u * 33 - v * 3.5) * 0.53 +
          Math.sin(v * 11 + 12 * u) * 0.45 +
          5.2 * curl);
      const pointIndex = (rowPoints[column] = points.length);
      points.push({
        x: x,
        y: y,
        z: z,
        u: u,
        v: v,
        fold: fold,
        mass: pinned ? 0 : 0.62 + 0.38 * v,
        edge: row === lastRow,
        pin: -1,
        reach2: Infinity,
      });
      positions.push(x, y, z);
      uvs.push(
        (atlasX + 1 + (id === 'tape' ? v : u) * (atlasWidth - 2)) / 1024,
        (atlasY + 1 + (id === 'tape' ? u : v) * (atlasHeight - 2)) / 1024,
      );
      const shade = (0.86 + 0.1 * Math.sin(u * 13 + phase + v * 4)) * (pinned ? 0.68 : 1) * (onFloor ? 0.65 : 1);
      colors.push(shade, shade, shade * 0.98);
      if (row) {
        link(pointIndex, rows[row - 1][column], 0.99);
        if (row > 1) link(pointIndex, rows[row - 2][column], 0.29);
      }
      if (!(!column || isCut(column - 1))) {
        link(pointIndex, rowPoints[column - 1], 0.97);
        if (column > 1 && rowPoints[column - 1] != null && !isCut(column - 2))
          link(pointIndex, rowPoints[column - 2], 0.26);
      }
    }
    if (row)
      for (let column = 1; column <= nx; column++) {
        if (isCut(column - 1)) continue;
        const upperLeft = rows[row - 1][column - 1];
        const upperRight = rows[row - 1][column];
        const lowerLeft = rowPoints[column - 1];
        const lowerRight = rowPoints[column];
        const triangle = (a: number, b: number, c: number) =>
          indices.push(firstVertex + a, firstVertex + b, firstVertex + c);
        if (!(upperLeft == null || upperRight == null)) {
          if (lowerRight != null) link(upperLeft, lowerRight, 0.52);
          if (lowerLeft != null) link(upperRight, lowerLeft, 0.52);
          if (lowerLeft != null && lowerRight != null && (column + row) % 2) {
            triangle(upperLeft, lowerLeft, lowerRight);
            triangle(upperLeft, lowerRight, upperRight);
          } else {
            if (lowerLeft != null) triangle(upperLeft, lowerLeft, upperRight);
            if (lowerRight != null) triangle(lowerLeft ?? upperLeft, lowerRight, upperRight);
          }
        }
      }
  }
  const center = new Vector3(spec.x, spec.y, spec.z).addScaledVector(normal, spec.surface);
  if (onFloor) center.z += height * 0.5;
  else center.y -= height * 0.5;
  return {
    ...spec,
    first: firstVertex,
    n: normal,
    floor: onFloor,
    points: points,
    rows: rows,
    links: links,
    center: center,
  };
}

/** Settles a patch onto the scenery behind/under it and derives its rest pose, pin tethers and constraints. */
export function settleClothPatch(patch: ClothPatch, raycast?: ClothRaycast): void {
  const { n: normal, points, rows, p: current, rest, floor: onFloor, surface, id } = patch;
  const offsets = new Float32Array(points.length);
  clothRayDirectionScratch.copy(normal).negate();
  /** Distance the cloth can stay off its base plane at a point, found by probing the scenery. */
  function probeOffset(point: ClothPoint, shiftX: number, shiftZ: number): number {
    const probeHeight = surface + (onFloor ? 0.19 : 0.21);
    clothProbeScratch.set(point.x + shiftX, point.y, point.z + shiftZ).addScaledVector(normal, probeHeight);
    let hit = raycast?.(clothProbeScratch, clothRayDirectionScratch, onFloor ? 1.05 : 0.47);
    if (onFloor && hit?.material === 'metal') {
      clothProbeScratch.y -= hit.distance + 0.078;
      hit = (raycast as ClothRaycast)(clothProbeScratch, clothRayDirectionScratch, 0.93);
      if (hit) return clothProbeScratch.y - hit.distance;
    }
    return hit
      ? probeHeight - hit.distance
      : surface + (onFloor ? -point.v * 0.38 : id === 'warning' ? point.v * 0.064 : 0);
  }
  for (const [index, point] of points.entries()) {
    let offset = surface;
    if (onFloor || point.v < 0.07 || id === 'warning') offset = probeOffset(point, 0, 0);
    offsets[index] = offset;
  }
  if (onFloor)
    for (let row = 1; row < rows.length; row++)
      for (let column = 1; column <= patch.nx; column++) {
        const corners = [rows[row - 1][column - 1], rows[row - 1][column], rows[row][column - 1], rows[row][column]];
        const firstCorner = points[corners[0]];
        if (!firstCorner) continue;
        const cellOffset = probeOffset(firstCorner, (patch.w / patch.nx) * 0.5, (patch.h / patch.ny) * 0.5);
        for (const corner of corners)
          if (corner != null && points[corner].mass) offsets[corner] = Math.max(offsets[corner], cellOffset);
      }
  const probedOffsets = offsets.slice();
  if (onFloor)
    for (let pass = 0; pass < 3; pass++)
      for (const [row, rowPoints] of rows.entries())
        for (const [column, index] of rowPoints.entries()) {
          if (index == null || !points[index].mass) continue;
          const neighbours: any[] = [
            rowPoints[column - 1],
            rowPoints[column + 1],
            rows[row - 1]?.[column],
            rows[row + 1]?.[column],
          ];
          let sum = 0;
          for (const neighbour of neighbours) sum += offsets[neighbour] ?? offsets[index];
          offsets[index] = Math.max(offsets[index], sum * 0.25);
        }
  for (const [index, point] of points.entries()) {
    const hanging = !onFloor && id !== 'warning' && point.v >= 0.07;
    point.back = (hanging ? surface - patch.travel * 0.74 : probedOffsets[index]) + 0.007;
    const lift = point.mass ? (hanging ? point.fold : Math.max(0.008, point.fold + 0.014)) : 0.0026;
    const offset = offsets[index] + lift;
    rest[index * 3] = point.x + normal.x * offset;
    rest[index * 3 + 1] = point.y + normal.y * offset;
    rest[index * 3 + 2] = point.z + normal.z * offset;
  }
  if (!onFloor)
    for (const [index, point] of points.entries()) {
      if (!point.mass) continue;
      const base = index * 3;
      point.reach2 = Infinity;
      for (const pinColumn of patch.pins) {
        const pinBase = rows[0][pinColumn] * 3;
        const reach =
          0.011 +
          0.019 * point.v +
          Math.hypot(rest[base] - rest[pinBase], rest[base + 1] - rest[pinBase + 1], rest[base + 2] - rest[pinBase + 2]);
        if (reach * reach < point.reach2) {
          point.pin = pinBase;
          point.reach2 = reach * reach;
        }
      }
    }
  const constraints: number[] = [];
  for (let link = 0; link < patch.links.length; link += 4) {
    const links = patch.links;
    const baseA = 3 * links[link];
    const baseB = 3 * links[link + 1];
    const restLength = Math.hypot(rest[baseA] - rest[baseB], rest[baseA + 1] - rest[baseB + 1], rest[baseA + 2] - rest[baseB + 2]);
    constraints.push(baseA, baseB, restLength, links[link + 2], links[link + 3]);
  }
  patch.constraints = new Float32Array(constraints);
  current.set(rest);
  patch.last.set(rest);
}

/** Advances one patch by one fixed step: Verlet integration with wind, then four constraint passes. */
export function stepClothPatch(patch: ClothPatch, time: number): void {
  const { p: current, rest, last, constraints, n: normal, floor: onFloor, phase, points } = patch;
  const gust = Math.max(0, Math.sin(time * 0.95 + phase) + 0.46 * Math.cos(time * 2.67 - phase));
  const breeze = patch.air * (1.34 * Math.sin(time * 2.49 + phase) + 3.75 * gust);
  const damping = onFloor ? 0.904 : 0.964;
  const restPull = onFloor ? 0.028 : patch.id === 'warning' ? 0.012 : 0.0028;
  for (let index = 0, base = 0; index < points.length; index++, base += 3) {
    const point = points[index];
    if (!point.mass) continue;
    const x = current[base];
    const y = current[base + 1];
    const z = current[base + 2];
    const ripple = Math.sin(time * 9.2 - 5.7 * point.v + 2.89 * point.u + phase);
    const push = onFloor
      ? gust * gust * (2.1 + 11 * point.v * Math.abs(2 * point.u - 1) + 1.65 * ripple)
      : breeze + ripple * (0.44 + gust * 1.28) + 0.68 * Math.cos(time * 5.26 - 3.4 * point.u);
    const sidePush = onFloor ? 0 : (0.6 + gust) * ripple;
    const lift = onFloor ? 0 : Math.abs(push) * 0.26 * point.v;
    current[base] +=
      (x - last[base]) * damping + (rest[base] - x) * restPull + (normal.x * push + normal.z * sidePush) * CLOTH_FIXED_STEP * CLOTH_FIXED_STEP;
    current[base + 1] +=
      (y - last[base + 1]) * damping + (rest[base + 1] - y) * restPull + (normal.y * push + lift - 9.81) * CLOTH_FIXED_STEP * CLOTH_FIXED_STEP;
    current[base + 2] +=
      (z - last[base + 2]) * damping + (rest[base + 2] - z) * restPull + (normal.z * push - normal.x * sidePush) * CLOTH_FIXED_STEP * CLOTH_FIXED_STEP;
    last[base] = x;
    last[base + 1] = y;
    last[base + 2] = z;
  }
  for (let pass = 0; pass < 4; pass++) {
    for (let link = 0; link < constraints.length; link += 5) {
      const baseA = constraints[link];
      const baseB = constraints[link + 1];
      const dx = current[baseB] - current[baseA];
      const dy = current[baseB + 1] - current[baseA + 1];
      const dz = current[baseB + 2] - current[baseA + 2];
      const stretch = 1 - constraints[link + 2] / Math.sqrt(dx * dx + dy * dy + dz * dz + 1e-14);
      const shareA = stretch * constraints[link + 3];
      const shareB = stretch * constraints[link + 4];
      current[baseA] += dx * shareA;
      current[baseA + 1] += dy * shareA;
      current[baseA + 2] += dz * shareA;
      current[baseB] -= dx * shareB;
      current[baseB + 1] -= dy * shareB;
      current[baseB + 2] -= dz * shareB;
    }
    for (let index = 0, base = 0; index < points.length; index++, base += 3) {
      const point = points[index];
      if (!point.mass) continue;
      if (onFloor) {
        current[base] = clampClothValue(current[base], rest[base] - 0.015, rest[base] + 0.015);
        current[base + 2] = clampClothValue(current[base + 2], rest[base + 2] - 0.015, rest[base + 2] + 0.015);
      } else {
        const pinBase = point.pin;
        const dx = current[base] - current[pinBase];
        const dy = current[base + 1] - current[pinBase + 1];
        const dz = current[base + 2] - current[pinBase + 2];
        const distance2 = dx * dx + dy * dy + dz * dz;
        if (distance2 > point.reach2) {
          const scale = Math.sqrt(point.reach2 / distance2);
          current[base] = current[pinBase] + dx * scale;
          current[base + 1] = current[pinBase + 1] + dy * scale;
          current[base + 2] = current[pinBase + 2] + dz * scale;
        }
      }
      const offset =
        normal.x * (current[base] - point.x) + normal.y * (current[base + 1] - point.y) + normal.z * (current[base + 2] - point.z);
      const maxOffset = patch.surface + patch.travel * (0.28 + 0.72 * point.v);
      const correction = clampClothValue(offset, point.back, onFloor ? rest[base + 1] + patch.travel : maxOffset) - offset;
      current[base] += correction * normal.x;
      current[base + 1] += correction * normal.y;
      current[base + 2] += correction * normal.z;
    }
  }
}

/** Kicks a patch with the blast of a shot, an explosion or a bullet impact, unless scenery is in the way. */
export function applyClothBlast(patch: ClothPatch, event: any, raycast?: ClothRaycast): void {
  const isShot = event.type === 'shot';
  const isDetonation = event.type === 'detonate';
  const source = isShot ? event.origin : event.pos;
  clothOffsetScratch.copy(patch.center).sub(source);
  const distance = clothOffsetScratch.length();
  const radius = isDetonation ? 4.12 : isShot ? 2.96 : 0.96;
  const patchRadius = Math.max(patch.h, patch.w) * 0.73;
  const alongShot = isShot ? clothOffsetScratch.dot(event.dir) : 0;
  if (
    (distance > radius + patchRadius &&
      !(alongShot > 0 && alongShot < 24 && distance * distance - alongShot * alongShot < squareClothValue(patchRadius + 0.34))) ||
    (distance > 0.08 && raycast?.(source, clothRayDirectionScratch.copy(clothOffsetScratch).normalize(), distance - 0.08))
  )
    return;
  const { n: normal, last, p: current, points } = patch;
  const strength = isDetonation ? 5.8 : event.weapon === 'shotgun' ? 3.24 : 2.17;
  for (let index = 0, base = 0; index < points.length; index++, base += 3) {
    if (!points[index].mass) continue;
    const dx = current[base] - source.x;
    const dy = current[base + 1] - source.y;
    const dz = current[base + 2] - source.z;
    const distance2 = dx * dx + dy * dy + dz * dz;
    const along = isShot ? dx * event.dir.x + dy * event.dir.y + dz * event.dir.z : 0;
    const beam = along > 0 ? Math.max(0, 1 - (distance2 - along * along) / 0.128) : 0;
    const blast = Math.max(0, 1 - Math.sqrt(distance2) / radius);
    const impulse = Math.max(beam, blast) * strength * CLOTH_FIXED_STEP;
    if (!impulse) continue;
    const facing = patch.floor || patch.id === 'warning' || normal.x * dx + normal.z * dz > 0 ? 1 : -1;
    last[base] -= impulse * normal.x * facing;
    last[base + 1] -= impulse * (patch.floor ? 1.14 : 0.54);
    last[base + 2] -= impulse * normal.z * facing;
  }
}

/** Adds loose threads below the ragged edges of the hanging patches; returns the function that poses them. */
export function buildClothFringeThreads(patches: ClothPatch[], positions: number[], indices: number[], uvs: number[], colors: number[]) {
  const threads: { a: ClothPatch; k: number; first: number; length: number; pick: number }[] = [];
  for (const patch of patches)
    if (!patch.floor)
      for (const [index, point] of patch.points.entries()) {
        if (!point.edge || (patch.id === 'warning' && index % 3 !== 0)) continue;
        const pick = ((index * 17 + 11) % 31) / 31;
        const firstVertex = positions.length / 3;
        const uvBase = (patch.first + index) * 2;
        const threadLength = (0.016 + pick * 0.073) * (patch.id === 'warning' ? 0.58 : 1);
        for (let ring = 0; ring < 3; ring++)
          for (const side of [-1, 1]) {
            positions.push(0, 0, 0);
            uvs.push(uvs[uvBase] + side * 7e-4, uvs[uvBase + 1] - (ring + 1) * 0.002);
            colors.push(0.68, 0.59, 0.43);
          }
        for (let vertex = firstVertex; vertex < firstVertex + 4; vertex += 2)
          indices.push(vertex, vertex + 2, vertex + 1, vertex + 2, vertex + 3, vertex + 1);
        threads.push({ a: patch, k: index * 3, first: firstVertex * 3, length: threadLength, pick: pick });
      }
  return (time: number, vertices: Float32Array): void => {
    for (const { a: patch, k: pointBase, first, length: threadLength, pick } of threads) {
      const sway =
        Math.sin(time * 11.6 + pick * 23) * 0.33 +
        clampClothValue((patch.last[pointBase + 2] - patch.p[pointBase + 2]) * 25, -0.5, 0.5);
      const halfWidth = 0.0011 + pick * 0.0017;
      for (let ring = 0; ring < 3; ring++) {
        const along = ring / 2;
        const base = first + ring * 6;
        const x = patch.p[pointBase] + threadLength * (along * (pick - 0.5) * 0.62 + (ring === 1 ? 0.07 : 0));
        const taper = halfWidth * (1 - 0.87 * along);
        vertices[base] = x - taper;
        vertices[base + 3] = x + taper;
        vertices[base + 1] = vertices[base + 4] = patch.p[pointBase + 1] - threadLength * along;
        vertices[base + 2] = vertices[base + 5] = patch.p[pointBase + 2] + threadLength * along * sway * along;
      }
    }
  };
}

/** Creates the station's cloth (ribbon, tape, warning banner, floor cover) and its fixed-step simulation. */
export function createStationCloth() {
  const root = new Group();
  root.name = 'Station cloth';
  const positions: number[] = [];
  const indices: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const patches = CLOTH_PATCH_SPECS.map((spec) => buildClothPatch(spec, positions, indices, uvs, colors)) as unknown as ClothPatch[];
  const poseThreads = buildClothFringeThreads(patches, positions, indices, uvs, colors);
  const geometry = new BufferGeometry();
  const positionAttribute = new BufferAttribute(new Float32Array(positions), 3);
  geometry.setAttribute('position', positionAttribute);
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
  geometry.setIndex(indices);
  geometry.userData.dynamic = true;
  geometry.userData.patches = patches.map((patch) => ({
    name: patch.id,
    first: patch.first,
    count: patch.points.length,
    pins: patch.pins.map((pinColumn) => patch.rows[0][pinColumn] + patch.first),
  }));
  const mesh = new Mesh(geometry, createClothMaterial());
  mesh.name = 'Chantier';
  mesh.frustumCulled = false;
  root.add(mesh);
  loadClothTextures(mesh);
  for (const patch of patches) {
    patch.p = (positionAttribute.array as Float32Array).subarray(patch.first * 3, (patch.first + patch.points.length) * 3);
    patch.rest = new Float32Array(patch.p.length);
    patch.last = new Float32Array(patch.p.length);
  }
  let lastTime: number;
  let accumulator: number;
  let handledEvents: WeakSet<object>;
  let settled = false;
  let settledRaycast: ClothRaycast | undefined;
  function reset(): void {
    lastTime = -1;
    accumulator = 0;
    handledEvents = new WeakSet();
    root.visible = false;
  }
  reset();
  function update(world: any, delta: number, _view?: any, raycast?: ClothRaycast): void {
    if (world.time < lastTime) reset();
    if (world.time === lastTime) return;
    const firstFrame = lastTime < 0;
    if (firstFrame) {
      for (const patch of patches) {
        if (!settled || settledRaycast !== raycast) settleClothPatch(patch, raycast);
        else {
          patch.p.set(patch.rest);
          patch.last.set(patch.rest);
        }
        for (let step = -2; step < 0; step++) stepClothPatch(patch, world.time + step * CLOTH_FIXED_STEP);
      }
      settled = root.visible = true;
      settledRaycast = raycast;
    }
    accumulator += clampClothValue(firstFrame ? delta : world.time - lastTime, 0, 0.12);
    lastTime = world.time;
    for (const event of world.events)
      if (
        !(
          !(event.type === 'shot' || event.type === 'detonate' || (event.type === 'impact' && !event.pellet)) ||
          handledEvents.has(event)
        )
      ) {
        handledEvents.add(event);
        for (const patch of patches) applyClothBlast(patch, event, raycast);
      }
    if (!firstFrame && accumulator < CLOTH_FIXED_STEP - 1e-8) return;
    let moved = firstFrame;
    for (; accumulator >= CLOTH_FIXED_STEP - 1e-8; ) {
      accumulator -= CLOTH_FIXED_STEP;
      for (const patch of patches)
        if (!(patch.center.distanceToSquared(world.camera) > 576)) {
          stepClothPatch(patch, world.time - accumulator);
          moved = true;
        }
    }
    if (moved) {
      poseThreads(world.time, positionAttribute.array as Float32Array);
      geometry.computeVertexNormals();
      positionAttribute.needsUpdate = true;
    }
  }
  return { root: root, update: update, reset: reset };
}
