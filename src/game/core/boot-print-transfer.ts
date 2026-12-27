import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  DataTexture,
  Mesh,
  MeshStandardMaterial,
  SRGBColorSpace,
  Texture,
  Vector3,
} from 'three';
import { SKELETON_JOINT_NAMES } from './skeleton-rest-train-wake-kick';

export const { min: bootMin, max: bootMax, sin: bootSin, cos: bootCos, abs: bootAbs, floor: bootFloor, ceil: bootCeil } = Math;
export const bootClampUnit = (value: number): number => bootMin(1, bootMax(0, value));
export const BOOT_PRINT_RAY_DOWN = new Vector3(0, -1, 0);
/** Width and length of a boot print in metres, and where its heel starts along the foot. */
export const BOOT_PRINT_WIDTH = 0.14;
export const BOOT_PRINT_LENGTH = 0.28;
export const BOOT_PRINT_HEEL_START = -0.2;
/** Tread mask resolution (columns across the sole, rows along it). */
export const BOOT_TREAD_COLUMNS = 80;
export const BOOT_TREAD_ROWS = 160;
/** The print atlas holds 8 wear levels across and 4 variants (2 patterns x water/blood) down. */
export const BOOT_PRINT_WEAR_LEVELS = 8;
export const BOOT_PRINT_ATLAS_VARIANTS = 4;
export const BOOT_PRINT_MAX_LIVE = 32;
export const FOOT_JOINT_INDICES = [SKELETON_JOINT_NAMES.indexOf('footL'), SKELETON_JOINT_NAMES.indexOf('footR')];

/** True when the point stands inside the puddle of a pipe leak that has been shot open. */
export function isInFiredLeakPuddle(world: any, point: { x: number; y: number; z: number }): boolean {
  const leaks = world.line?.damage?.leaks;
  if (!leaks) return false;
  for (const leak of leaks)
    if (
      !(!leak.fired || leak.radius < 0.11 || point.y - leak.floor < -0.059 || point.y - leak.floor > 0.095) &&
      (point.x - leak.dx) ** 2 + (point.z - leak.dz) ** 2 < (leak.radius - 0.11) ** 2
    )
      return true;
  return false;
}

/** Rasterises the downward-facing sole triangles of the boot model into an 80x160 mask. */
export function rasterizeBootSoleMask(geometry: BufferGeometry): Uint8Array {
  const { position, normal } = geometry.attributes;
  const indices = geometry.index!.array;
  const mask = new Uint8Array(BOOT_TREAD_COLUMNS * BOOT_TREAD_ROWS);
  const column = (vertex: number): number => BOOT_TREAD_COLUMNS * (0.5 + position.getX(vertex) / BOOT_PRINT_WIDTH) - 0.5;
  const row = (vertex: number): number => (BOOT_TREAD_ROWS * (position.getZ(vertex) - BOOT_PRINT_HEEL_START)) / BOOT_PRINT_LENGTH - 0.5;
  const isSole = (vertex: number): boolean => position.getY(vertex) < 0.006 && normal.getY(vertex) < -0.91;
  for (let offset = 0; offset < indices.length; offset += 3) {
    const vertexA = indices[offset];
    const vertexB = indices[offset + 1];
    const vertexC = indices[offset + 2];
    if (!isSole(vertexA) || !isSole(vertexB) || !isSole(vertexC)) continue;
    const columnA = column(vertexA);
    const columnB = column(vertexB);
    const columnC = column(vertexC);
    const rowA = row(vertexA);
    const rowB = row(vertexB);
    const rowC = row(vertexC);
    const edgeBColumn = columnB - columnA;
    const edgeBRow = rowB - rowA;
    const edgeCColumn = columnC - columnA;
    const edgeCRow = rowC - rowA;
    const area = edgeBColumn * edgeCRow - edgeBRow * edgeCColumn;
    if (bootAbs(area) < 1e-6) continue;
    const lastColumn = bootMin(BOOT_TREAD_COLUMNS - 1, bootMax(columnA, columnB, columnC));
    const lastRow = bootMin(BOOT_TREAD_ROWS - 1, bootMax(rowA, rowB, rowC));
    for (let y = bootMax(0, bootCeil(bootMin(rowA, rowB, rowC))); y <= lastRow; y++)
      for (let x = bootMax(0, bootCeil(bootMin(columnA, columnB, columnC))); x <= lastColumn; x++) {
        const weightB = ((x - columnA) * edgeCRow - (y - rowA) * edgeCColumn) / area;
        const weightC = (edgeBColumn * (y - rowA) - edgeBRow * (x - columnA)) / area;
        if (weightB >= 0 && weightC >= 0 && weightB + weightC <= 1) {
          mask[y * BOOT_TREAD_COLUMNS + x] = 1;
        }
      }
  }
  return mask;
}

/** Wraps RGBA atlas pixels in a texture (canvas-backed where available). */
export function createBootPrintTexture(label: string, pixels: Uint8ClampedArray, isColor: boolean = false): Texture {
  const width = BOOT_TREAD_COLUMNS * BOOT_PRINT_WEAR_LEVELS;
  const height = BOOT_TREAD_ROWS * BOOT_PRINT_ATLAS_VARIANTS;
  let texture: Texture;
  if (typeof OffscreenCanvas < 'u') {
    const canvas = new OffscreenCanvas(width, height);
    (canvas.getContext('2d') as OffscreenCanvasRenderingContext2D).putImageData(new ImageData(pixels as any, width, height), 0, 0);
    texture = new CanvasTexture(canvas);
  } else texture = new DataTexture(new Uint8Array(pixels.buffer), width, height);
  texture.name = 'Boot print / ' + label;
  texture.flipY = false;
  texture.anisotropy = 4;
  if (isColor) {
    texture.colorSpace = SRGBColorSpace;
  }
  texture.needsUpdate = true;
  return texture;
}

/**
 * Builds the material for transferred boot prints: a procedurally worn atlas
 * (colour, normal, roughness) generated from the boot sole tread mask.
 */
export function createBootPrintTransferMaterial(bootGeometry: BufferGeometry): MeshStandardMaterial {
  const mask = rasterizeBootSoleMask(bootGeometry);
  const byteCount = BOOT_TREAD_COLUMNS * BOOT_PRINT_WEAR_LEVELS * BOOT_TREAD_ROWS * BOOT_PRINT_ATLAS_VARIANTS * 4;
  const colorPixels = new Uint8ClampedArray(byteCount);
  const normalPixels = new Uint8ClampedArray(byteCount);
  const roughnessPixels = new Uint8ClampedArray(byteCount);
  let randomState = 41783;
  const random = (): number => ((randomState = Math.imul(randomState, 1664525) + 1013904223) >>> 0) / 4294967296;
  const density = new Float32Array(BOOT_TREAD_COLUMNS * BOOT_TREAD_ROWS);
  const grain = new Float32Array(BOOT_TREAD_COLUMNS * BOOT_TREAD_ROWS);
  for (let pattern = 0; pattern < 2; pattern++) {
    const noise = Float32Array.from({ length: BOOT_TREAD_COLUMNS * BOOT_TREAD_ROWS }, random);
    for (let y = 3; y < BOOT_TREAD_ROWS - 3; y++)
      for (let x = 3; x < BOOT_TREAD_COLUMNS - 3; x++) {
        const cell = y * BOOT_TREAD_COLUMNS + x;
        const smeared = cell + bootFloor(random() * 1.54 - 0.77 + 0.5) + BOOT_TREAD_COLUMNS * bootFloor(random() * 1.68 - 0.65 + 0.5);
        const neighbours = (mask[smeared - 1] + mask[smeared + 1] + mask[smeared - BOOT_TREAD_COLUMNS] + mask[smeared + BOOT_TREAD_COLUMNS]) * 0.25;
        const fleck: any = (mask[smeared - 2 * BOOT_TREAD_COLUMNS] || mask[cell + 3 * BOOT_TREAD_COLUMNS] || mask[cell + (x < BOOT_TREAD_COLUMNS / 2 ? 3 : -3)]) && random() < 0.17;
        const coverage = 0.41 * mask[cell] + 0.26 * mask[smeared] + 0.33 * neighbours;
        const blotch = noise[(y >> 2) * BOOT_TREAD_COLUMNS + (x >> 2)] * 0.4 + noise[(y >> 3) * BOOT_TREAD_COLUMNS + (x >> 3)] * 0.28;
        const archFade = 1 - 0.33 * Math.exp(-(((x - 23) / 23) ** 2 + ((y - 85) / 18) ** 2));
        const endFade = bootClampUnit(bootMin(y, BOOT_TREAD_ROWS - y) / 21);
        grain[cell] = random() - 0.5;
        density[cell] = (coverage + (fleck ? 0.6 : 0)) * (0.104 + 0.21 * endFade + blotch + 0.56 * grain[cell]) * archFade;
      }
    for (let blood = 0; blood < 2; blood++)
      for (let wearStep = 0; wearStep < BOOT_PRINT_WEAR_LEVELS; wearStep++) {
        const strength = (wearStep + 1) / BOOT_PRINT_WEAR_LEVELS;
        const threshold = 0.96 - 0.72 * Math.pow(strength, 0.78);
        const tileOrigin = BOOT_TREAD_COLUMNS * wearStep + BOOT_TREAD_ROWS * (pattern + 2 * blood) * BOOT_TREAD_COLUMNS * BOOT_PRINT_WEAR_LEVELS;
        for (let cell = 0; cell < BOOT_TREAD_COLUMNS * BOOT_TREAD_ROWS; cell++) {
          const y = bootFloor(cell / BOOT_TREAD_COLUMNS);
          const x = cell - y * BOOT_TREAD_COLUMNS;
          const pixel = 4 * (tileOrigin + y * BOOT_TREAD_COLUMNS * BOOT_PRINT_WEAR_LEVELS + x);
          const cellGrain = grain[cell];
          const cellDensity = density[cell];
          const soak = strength * 0.78 + cellDensity * 0.22;
          const shade = 1 + cellGrain * 0.26 + cellDensity * 0.086;
          colorPixels[pixel] = (blood ? 32 + 20 * soak : 35 - 18 * soak) * shade;
          colorPixels[pixel + 1] = (blood ? 19 - 8 * soak : 33 - 16 * soak) * shade;
          colorPixels[pixel + 2] = (blood ? 15 - 6 * soak : 32 - 15 * soak) * shade;
          colorPixels[pixel + 3] = cellDensity > threshold ? 255 : 12;
          const relief = 5 + 8 * soak;
          normalPixels[pixel] = 128 + ((density[cell - 1] || 0) - (density[cell + 1] || 0)) * relief;
          normalPixels[pixel + 1] = 128 + ((density[cell + BOOT_TREAD_COLUMNS] || 0) - (density[cell - BOOT_TREAD_COLUMNS] || 0)) * relief;
          normalPixels[pixel + 2] = normalPixels[pixel + 3] = 255;
          roughnessPixels[pixel] = 188 + 24 * cellGrain;
          roughnessPixels[pixel + 1] = bootMax(23, (blood ? 115 : 88) - 68 * soak + cellGrain * 19);
          roughnessPixels[pixel + 3] = 255;
        }
      }
  }
  return new MeshStandardMaterial({
    name: 'Water and blood transfer',
    alphaTest: 0.35,
    roughness: 1,
    metalness: 0,
    map: createBootPrintTexture('pigment', colorPixels, true),
    normalMap: createBootPrintTexture('surface', normalPixels),
    roughnessMap: createBootPrintTexture('finish', roughnessPixels),
  });
}

/** Each print is a strip of 2 x 6 quads; these are the lengthwise positions of its 7 rows. */
export const BOOT_PRINT_QUADS_ACROSS = 2;
export const BOOT_PRINT_QUADS_ALONG = 6;
export const BOOT_PRINT_ROW_STOPS = [0, 0.16, 0.316, 0.47, 0.621, 0.81, 1];

/** Creates the single dynamic mesh that holds the quads of all live boot prints. */
export function createBootPrintMesh(material: MeshStandardMaterial): Mesh {
  const vertexCount = BOOT_PRINT_MAX_LIVE * BOOT_PRINT_QUADS_ACROSS * BOOT_PRINT_QUADS_ALONG * 4;
  const geometry = new BufferGeometry();
  for (const attribute of ['position', 'normal', 'uv']) {
    const itemSize = attribute === 'uv' ? 2 : 3;
    geometry.setAttribute(attribute, new BufferAttribute(new Float32Array(itemSize * vertexCount), itemSize));
  }
  const indices: number[] = [];
  for (let vertex = 0; vertex < vertexCount; vertex += 4) indices.push(vertex, vertex + 1, vertex + 2, vertex, vertex + 2, vertex + 3);
  geometry.setIndex(indices);
  geometry.userData = { dynamic: true, dynamicUV: true, dynamicCount: 0 };
  geometry.setDrawRange(0, 0);
  const mesh = new Mesh(geometry, material);
  mesh.name = 'Transferred boot tread';
  mesh.visible = mesh.castShadow = mesh.frustumCulled = false;
  mesh.userData.noShadow = true;
  return mesh;
}

/**
 * World position of the point (across, along) of a footstep's print. With a
 * ray cast function it is dropped onto the surface below, or null when there
 * is no near, walkable surface; otherwise it lies on the tilted sole plane.
 */
export function projectBootPrintPoint(step: any, across: number, along: number, castRay?: any): any {
  const { sole, yaw, tilt } = step;
  const sideOffset = (across - 0.5) * BOOT_PRINT_WIDTH;
  const forwardOffset = BOOT_PRINT_HEEL_START + BOOT_PRINT_LENGTH * along;
  const x = sole.x + bootCos(yaw) * sideOffset + bootSin(yaw) * bootCos(tilt) * forwardOffset;
  const z = sole.z - bootSin(yaw) * sideOffset + bootCos(yaw) * bootCos(tilt) * forwardOffset;
  const y = sole.y - 0.001 - bootSin(tilt) * forwardOffset;
  const point: any = { x: x, y: y, z: z };
  if (castRay) {
    point.y += 0.052;
    const hit = castRay(point, BOOT_PRINT_RAY_DOWN, 0.07);
    if (!hit || hit.normal.y < 0.68 || bootAbs(hit.distance - 0.052) > 0.018) return null;
    point.offset = 0.052 - hit.distance;
    point.y = y + point.offset;
    point.normal = hit.normal;
    point.water = hit.material === 'water';
  } else point.normal = { x: bootSin(yaw) * bootSin(tilt), y: bootCos(tilt), z: bootCos(yaw) * bootSin(tilt) };
  return point;
}
