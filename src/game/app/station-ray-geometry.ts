import { getHitImpactSurface, getStationPropImpactOverride } from '../core/train-glass-station-fire';

export * from './station-geometry-decode';

/** Finer surface finish of some props, by material name. */
export const PROP_SURFACE_FINISHES = new Map<string, string>([
  ['trashbag_0', 'film'],
  ['old_tyre_0', 'rubber'],
  ['rubber_boots_1', 'rubber'],
  ['vintage_suitcase_0', 'hide'],
  ['cardboard_box_01_0', 'card'],
  ['plastic_crate_01_0', 'plastic'],
  ['cement_bag_0', 'sacking'],
]);

interface Point3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Builds the CPU ray caster over the station mesh. The returned function casts
 * a ray and reports distance, normal and material; it also carries `reset`,
 * `breakPane` (punches a hole in window glass), `finish` (surface finish at a
 * hit), `visit` (triangles overlapping a box) and `holes`.
 * `nodes` holds 8 numbers per tree node: min xyz, max xyz, skip/start, count.
 */
export function createStationRayCaster(layout: any, bytes: Uint8Array, indices: any, nodes: any): any {
  const floats = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const wordsPerVertex = layout.stride / 4;
  const materialByte = layout.stride === 16 ? 15 : 27;
  const rayCells = layout.cells.filter((cell: any) => cell.kind !== 2);
  const responses = layout.materials.map(getStationPropImpactOverride);
  const holes = new Float32Array(516);
  let revision = 0;
  (castRay as any).reset = () => {
    holes[0] = 0;
    (castRay as any).revision = ++revision;
  };
  (castRay as any).breakPane = (point: Point3, weapon: string) => {
    const count = Math.min(128, holes[0] + 1);
    if (holes[0] === 128) holes.copyWithin(4, 8);
    holes[0] = count;
    holes.set(
      [
        point.x,
        point.y,
        point.z,
        weapon === 'breach' ? 0.375 : weapon === 'shotgun' ? 0.092 : weapon === 'marksman' ? 0.086 : 0.056,
      ],
      count * 4,
    );
    (castRay as any).revision = ++revision;
  };
  const solidCells = rayCells.filter((cell: any) => cell.kind <= 1).sort((first: any, second: any) => first.kind - second.kind);
  const finishes = layout.materials.map((material: any) => (material.style === 16 ? PROP_SURFACE_FINISHES.get(material.name) : undefined));
  const finishCache = new WeakMap<object, any>();
  (castRay as any).finish = (hit: any) => {
    const kind = getHitImpactSurface(hit);
    if (kind !== 'soft' && kind !== 'wood' && kind !== 'concrete') return kind;
    if (finishCache.has(hit)) return finishCache.get(hit);
    const position = hit.pos;
    const normal = hit.normal;
    if (!position || !normal || hit.window || hit.hazard || hit.movingTrain) return kind;
    const origin = { x: position.x + 0.008 * normal.x, y: position.y + 0.008 * normal.y, z: position.z + 0.008 * normal.z };
    const finish = traceRay(origin, { x: -normal.x, y: -normal.y, z: -normal.z }, 0.013, true) || kind;
    finishCache.set(hit, finish);
    return finish;
  };
  (castRay as any).visit = (boxMin: Point3, boxMax: Point3, visitor: any) => {
    for (const cell of solidCells) {
      let node = cell.root;
      for (; node < cell.end;) {
        const offset = node * 8;
        const start = nodes[offset + 6];
        const count = nodes[offset + 7];
        if (
          nodes[offset] > boxMax.x ||
          nodes[offset + 3] < boxMin.x ||
          nodes[offset + 1] > boxMax.y ||
          nodes[offset + 4] < boxMin.y ||
          nodes[offset + 2] > boxMax.z ||
          nodes[offset + 5] < boxMin.z
        ) {
          node = count ? node + 1 : start;
          continue;
        }
        node++;
        for (let index = start; index < start + count; index += 3) {
          const firstVertex = indices[index] * wordsPerVertex;
          const material = bytes[firstVertex * 4 + materialByte];
          if (
            visitor(
              floats,
              firstVertex,
              indices[index + 1] * wordsPerVertex,
              indices[index + 2] * wordsPerVertex,
              finishes[material] || responses[material] || layout.materials[material].kind,
              cell.kind,
            ) === false
          )
            return;
        }
      }
    }
  };
  (castRay as any).holes = holes;
  (castRay as any).reset();
  return castRay;
  /** True when a point falls inside one of the holes shot through the glass. */
  function insideHole(x: number, y: number, z: number): boolean {
    for (let hole = 4; hole <= holes[0] * 4; hole += 4) {
      const deltaX = x - holes[hole];
      const deltaY = y - holes[hole + 1];
      const deltaZ = z - holes[hole + 2];
      if (deltaX * deltaX + deltaY * deltaY + deltaZ * deltaZ < holes[hole + 3] * holes[hole + 3]) return true;
    }
    return false;
  }
  function castRay(origin: Point3, direction: Point3, maxDistance: number = 150): any {
    return traceRay(origin, direction, maxDistance, false);
  }
  /** Nearest triangle along a ray; with `finishOnly` returns just the prop finish of what was hit. */
  function traceRay(origin: Point3, direction: Point3, maxDistance: number, finishOnly: boolean): any {
    let nearest = maxDistance;
    let hitNormal: Point3 | null = null;
    let hitMaterial: any;
    let hitWindow = false;
    const inverseX = 1 / (direction.x || 1e-14);
    const inverseY = 1 / (direction.y || 1e-14);
    const inverseZ = 1 / (direction.z || 1e-14);
    const nearX = inverseX < 0 ? 3 : 0;
    const nearY = inverseY < 0 ? 3 : 0;
    const nearZ = inverseZ < 0 ? 3 : 0;
    for (const cell of rayCells) {
      let node = cell.root;
      for (; node < cell.end;) {
        const offset = node * 8;
        const start = nodes[offset + 6];
        const count = nodes[offset + 7];
        let enter = Math.max(0, (nodes[offset + nearX] - origin.x) * inverseX);
        let exit = Math.min(nearest, (nodes[offset + 3 - nearX] - origin.x) * inverseX);
        if (exit >= enter) {
          enter = Math.max(enter, (nodes[offset + nearY + 1] - origin.y) * inverseY, (nodes[offset + nearZ + 2] - origin.z) * inverseZ);
          exit = Math.min(exit, (nodes[offset + 4 - nearY] - origin.y) * inverseY, (nodes[offset + 5 - nearZ] - origin.z) * inverseZ);
        }
        if (exit < enter) {
          node = count ? node + 1 : start;
          continue;
        }
        node++;
        if (!count) continue;
        for (let index = start; index < start + count; index += 3) {
          const vertexA = indices[index] * wordsPerVertex;
          const vertexB = indices[index + 1] * wordsPerVertex;
          const vertexC = indices[index + 2] * wordsPerVertex;
          const ax = floats[vertexA];
          const ay = floats[vertexA + 1];
          const az = floats[vertexA + 2];
          const edge1X = floats[vertexB] - ax;
          const edge1Y = floats[vertexB + 1] - ay;
          const edge1Z = floats[vertexB + 2] - az;
          const edge2X = floats[vertexC] - ax;
          const edge2Y = floats[vertexC + 1] - ay;
          const edge2Z = floats[vertexC + 2] - az;
          const pX = direction.y * edge2Z - direction.z * edge2Y;
          const pY = direction.z * edge2X - direction.x * edge2Z;
          const pZ = direction.x * edge2Y - direction.y * edge2X;
          const determinant = edge1X * pX + edge1Y * pY + edge1Z * pZ;
          if (Math.abs(determinant) < 1e-9) continue;
          const toOriginX = origin.x - ax;
          const toOriginY = origin.y - ay;
          const toOriginZ = origin.z - az;
          const baryU = (toOriginX * pX + toOriginY * pY + toOriginZ * pZ) / determinant;
          if (baryU < 0 || baryU > 1) continue;
          const qX = toOriginY * edge1Z - toOriginZ * edge1Y;
          const qY = toOriginZ * edge1X - toOriginX * edge1Z;
          const qZ = toOriginX * edge1Y - toOriginY * edge1X;
          const baryV = (direction.x * qX + direction.y * qY + direction.z * qZ) / determinant;
          if (baryV < 0 || baryU + baryV > 1) continue;
          const distance = (edge2X * qX + edge2Y * qY + edge2Z * qZ) / determinant;
          if (
            distance < 0.001 ||
            distance >= nearest ||
            (cell.kind === 3 &&
              insideHole(origin.x + distance * direction.x, origin.y + distance * direction.y, origin.z + distance * direction.z))
          )
            continue;
          hitWindow = cell.kind === 3;
          const normalX = edge1Y * edge2Z - edge1Z * edge2Y;
          const normalY = edge1Z * edge2X - edge1X * edge2Z;
          const normalZ = edge1X * edge2Y - edge1Y * edge2X;
          const normalScale = Math.sign(determinant) / Math.hypot(normalX, normalY, normalZ);
          nearest = distance;
          hitNormal = { x: normalX * normalScale, y: normalY * normalScale, z: normalZ * normalScale };
          hitMaterial = bytes[vertexA * 4 + materialByte];
        }
      }
    }
    if (!hitNormal) return null;
    if (finishOnly) return finishes[hitMaterial];
    const hit: any = { distance: nearest, normal: hitNormal, material: layout.materials[hitMaterial].kind };
    if (hitWindow) hit.window = true;
    else if (responses[hitMaterial]) hit.response = responses[hitMaterial];
    return hit;
  }
}
