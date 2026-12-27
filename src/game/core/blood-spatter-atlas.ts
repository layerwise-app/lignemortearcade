import { CanvasTexture, DataTexture, SRGBColorSpace } from 'three';

/** Side of one spatter cell, in pixels; the atlas is 4 x 4 cells. */
export const SPATTER_CELL_SIZE = 192;
export const SPATTER_ATLAS_SIZE = SPATTER_CELL_SIZE * 4;
export const SPATTER_CELL_PIXELS = SPATTER_CELL_SIZE * SPATTER_CELL_SIZE;
export const { sin: spatterSin, cos: spatterCos, sqrt: spatterSqrt, min: spatterMin, max: spatterMax, floor: spatterFloor, ceil: spatterCeil, PI: SPATTER_PI } = Math;
export const SPATTER_TWO_PI = SPATTER_PI * 2;
export const spatterClamp01 = (value: number): number => spatterMin(1, spatterMax(0, value));

/** Wraps one RGBA atlas in a texture named "spatter/<name>". */
export function createSpatterAtlasTexture(name: string, pixels: Uint8ClampedArray, srgb = false): any {
  let texture: any;
  if (typeof OffscreenCanvas < 'u') {
    const canvas = new OffscreenCanvas(SPATTER_ATLAS_SIZE, SPATTER_ATLAS_SIZE);
    (canvas.getContext('2d') as any).putImageData(new ImageData(pixels as any, SPATTER_ATLAS_SIZE, SPATTER_ATLAS_SIZE), 0, 0);
    texture = new CanvasTexture(canvas);
  } else texture = new DataTexture(new Uint8Array(pixels.buffer), SPATTER_ATLAS_SIZE, SPATTER_ATLAS_SIZE);
  texture.name = 'spatter/' + name;
  texture.flipY = false;
  texture.anisotropy = 4;
  if (srgb) texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Procedurally paints the 4 x 4 blood spatter atlas (row 0: floor splashes,
 * row 1: wall splashes with runs, row 2: small drops, row 3: pools) and returns
 * its colour, normal and roughness/metalness textures.
 */
export function paintBloodSpatterAtlas(): { map: any; normalMap: any; roughnessMap: any; metalnessMap: any } {
  let seed = 1490857;
  const random = (): number => ((seed = (Math.imul(1664525, seed) + 1013904223) | 0) >>> 0) / 4294967296;
  const color = new Uint8ClampedArray(SPATTER_ATLAS_SIZE * SPATTER_ATLAS_SIZE * 4);
  const normals = new Uint8ClampedArray(SPATTER_ATLAS_SIZE * SPATTER_ATLAS_SIZE * 4);
  const orm = new Uint8ClampedArray(SPATTER_ATLAS_SIZE * SPATTER_ATLAS_SIZE * 4);
  const thickness = new Float32Array(SPATTER_CELL_PIXELS);
  const height = new Float32Array(SPATTER_CELL_PIXELS);
  /** Adds a soft elliptical blob (cell-relative coordinates) to the thickness field. */
  function stamp(centerX: number, centerY: number, radiusX: number, radiusY: number, amount = 1): void {
    centerX *= SPATTER_CELL_SIZE;
    centerY *= SPATTER_CELL_SIZE;
    radiusX = spatterMax(0.81, radiusX * SPATTER_CELL_SIZE);
    radiusY = spatterMax(0.81, radiusY * SPATTER_CELL_SIZE);
    const invRadiusX2 = 1 / (radiusX * radiusX);
    const invRadiusY2 = 1 / (radiusY * radiusY);
    const minX = spatterMax(0, spatterFloor(centerX - radiusX));
    const maxX = spatterMin(SPATTER_CELL_SIZE - 1, spatterCeil(centerX + radiusX));
    const minY = spatterMax(0, spatterFloor(centerY - radiusY));
    const maxY = spatterMin(SPATTER_CELL_SIZE - 1, spatterCeil(centerY + radiusY));
    for (let y = minY; y <= maxY; y++)
      for (let x = minX; x <= maxX; x++) {
        const falloff = 1 - (x - centerX) * (x - centerX) * invRadiusX2 - (y - centerY) * (y - centerY) * invRadiusY2;
        const index = y * SPATTER_CELL_SIZE + x;
        if (falloff > 0) thickness[index] = spatterMin(3, thickness[index] + amount * spatterSqrt(falloff));
      }
  }
  for (let cell = 0; cell < 16; cell++) {
    const row = spatterFloor(cell / 4);
    const isPool = row === 3;
    const isDrop = row === 2;
    const isWall = row === 1;
    thickness.fill(0);
    const flowAngle = isWall ? (cell % 2 ? -0.41 : SPATTER_PI + 0.37) : -SPATTER_PI * 0.5;
    const coreY = isWall ? 0.43 : isPool ? 0.51 : 0.555;
    const coreRadius = isPool ? 0.231 : isDrop ? 0.143 : 0.114;
    const coreX = 0.5 + (random() - 0.5) * 0.067;
    const aspect = isPool ? 0.83 : isDrop ? 1.16 : 0.73;
    stamp(coreX, coreY, coreRadius, coreRadius * aspect, 1.3);
    const lobeCount = isPool ? 15 : isDrop ? 4 : 13;
    for (let lobe = 0; lobe < lobeCount; lobe++) {
      const angle = random() * SPATTER_TWO_PI;
      const distance = coreRadius * (0.48 + random() * (isPool ? 0.73 : 0.59));
      const lobeRadius = coreRadius * (isPool ? 0.23 + 0.37 * random() : 0.16 + 0.42 * random());
      const lobeX = coreX + spatterCos(angle) * distance;
      const lobeY = coreY + spatterSin(angle) * distance * aspect;
      stamp(lobeX, lobeY, lobeRadius, lobeRadius * (0.54 + 0.71 * random()), 0.67 + 0.78 * random());
      if (!isDrop)
        for (let bead = 0; bead < 10; bead++) {
          const beadAngle = random() * SPATTER_TWO_PI;
          const beadDistance = lobeRadius * (0.47 + 0.62 * random());
          const beadRadius = lobeRadius * (0.08 + 0.22 * random());
          stamp(
            lobeX + spatterCos(beadAngle) * beadDistance,
            lobeY + spatterSin(beadAngle) * beadDistance,
            beadRadius,
            beadRadius * (0.63 + 0.67 * random()),
            0.59 + 0.42 * random(),
          );
        }
    }
    const streakCount = isPool ? 5 : isDrop ? 2 : 19;
    for (let streak = 0; streak < streakCount; streak++) {
      const angle = isPool || streak % 4 === 0 ? random() * SPATTER_TWO_PI : flowAngle + (random() - 0.5) * 1.61;
      const length = spatterMin(0.433, coreRadius * (0.85 + 0.68 * random()) + (isDrop ? 0.085 : 0.269) * random());
      const width = (isPool ? 0.021 : isDrop ? 0.009 : 0.007) * (0.42 + 1.39 * random());
      const curve = (random() - 0.5) * 0.087;
      const solidUntil = 0.14 + 0.53 * random();
      const startX = coreX + (random() - 0.5) * coreRadius * 1.23;
      const startY = coreY + (random() - 0.5) * coreRadius * 0.87;
      for (let step = 0; step < 38; step++) {
        const t = step / 37;
        const travelled = length * t;
        const x = startX + travelled * spatterCos(angle) + curve * t * t;
        const y = startY + travelled * spatterSin(angle) + (isWall ? 0.061 : 0.007) * t * t;
        const radius = width * (0.31 + 1.61 * (1 - t)) * (0.59 + 0.71 * random());
        if (t < solidUntil || random() > 0.74) stamp(x, y, radius, radius, 0.82);
        if (step === 37) stamp(x, y, radius * 2.35, radius * 2.71, 1.1);
      }
    }
    if (isWall)
      for (let run = 0; run < 7; run++) {
        const runX = coreX + (random() - 0.5) * 0.231;
        const runLength = run === 0 ? 0.465 : 0.091 + 0.347 * random() ** 1.5;
        const runWidth = 0.002 + 0.006 * random();
        const phase = random() * SPATTER_TWO_PI;
        for (let step = 0; step < 96; step++) {
          const t = step / 95;
          const x = runX + 0.007 * spatterSin(phase + t * 7) + 0.0023 * spatterSin(t * 24 + phase * 4);
          const y = coreY + runLength * t;
          stamp(x, y, runWidth * (1.71 - 0.81 * t + 0.23 * spatterSin(phase + t * 31)), 0.0067, 0.67);
          if (step === 95) stamp(x, y, runWidth * 1.73, runWidth * 2.58, 1.12);
        }
      }
    const speckCount = isPool ? 41 : isDrop ? 19 : 251;
    for (let speck = 0; speck < speckCount; speck++) {
      const angle = speck % 3 === 0 || isPool ? random() * SPATTER_TWO_PI : flowAngle + (random() - 0.5) * 2.77;
      const distance = coreRadius + random() * (0.457 - coreRadius);
      const radius = 0.0014 + 0.012 * random() ** 3;
      stamp(coreX + distance * spatterCos(angle), coreY + distance * spatterSin(angle), radius, radius * (0.86 + 0.84 * random()), 0.49 + random() * 0.61);
    }
    const cellOrigin = (cell % 4) * SPATTER_CELL_SIZE + spatterFloor(cell / 4) * SPATTER_CELL_SIZE * SPATTER_ATLAS_SIZE;
    for (let y = 0; y < SPATTER_CELL_SIZE; y++)
      for (let x = 0; x < SPATTER_CELL_SIZE; x++) {
        const index = y * SPATTER_CELL_SIZE + x;
        const offset = 4 * (cellOrigin + y * SPATTER_ATLAS_SIZE + x);
        const edgeDistance2 = (x / SPATTER_CELL_SIZE - 0.5) ** 2 + (y / SPATTER_CELL_SIZE - 0.5) ** 2;
        const depth = thickness[index];
        const noise = random() - 0.5;
        const alpha = spatterClamp01((depth - 0.08) * 2.3) * spatterClamp01((0.219 - edgeDistance2) * 94);
        const pooling = spatterClamp01(depth * 0.4);
        const brightness = spatterClamp01(0.77 + noise * 0.25 - pooling * 0.25);
        color[offset] = 23 + 69 * brightness;
        color[offset + 1] = 3 + 14 * brightness;
        color[offset + 2] = 5 + 10 * brightness;
        color[offset + 3] = 255 * alpha;
        orm[offset] = 255;
        orm[offset + 1] = 85 + 24 * noise - 26 * pooling;
        orm[offset + 2] = 0;
        orm[offset + 3] = 255;
        height[index] = alpha * (0.59 + 0.22 * pooling + 0.041 * noise);
      }
    for (let y = 0; y < SPATTER_CELL_SIZE; y++)
      for (let x = 0; x < SPATTER_CELL_SIZE; x++) {
        const index = y * SPATTER_CELL_SIZE + x;
        const offset = 4 * (cellOrigin + y * SPATTER_ATLAS_SIZE + x);
        const slopeX = (height[index - 1] || 0) - (height[index + 1] || 0);
        const slopeY = (height[index + SPATTER_CELL_SIZE] || 0) - (height[index - SPATTER_CELL_SIZE] || 0);
        const scale = 127 / spatterSqrt(1 + slopeX * slopeX + slopeY * slopeY);
        normals[offset] = 128 + slopeX * scale;
        normals[offset + 1] = 128 + slopeY * scale;
        normals[offset + 2] = 128 + scale;
        normals[offset + 3] = 255;
      }
  }
  const ormTexture = createSpatterAtlasTexture('orm', orm);
  return { map: createSpatterAtlasTexture('blood', color, true), normalMap: createSpatterAtlasTexture('meniscus', normals), roughnessMap: ormTexture, metalnessMap: ormTexture };
}
