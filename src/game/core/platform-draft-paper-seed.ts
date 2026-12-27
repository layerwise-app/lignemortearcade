import { Euler, Quaternion, Vector3 } from 'three';

export const DRAFT_PAPER_PI = Math.PI;
export const DRAFT_PAPER_TAU = 2 * DRAFT_PAPER_PI;
/** Vertices across one loose sheet of paper. */
export const DRAFT_PAPER_COLUMNS = 3;
/** Vertex rows along one loose sheet of paper. */
export const DRAFT_PAPER_ROWS = 5;
export const DRAFT_PAPER_VERTEX_COUNT = DRAFT_PAPER_ROWS * DRAFT_PAPER_COLUMNS;
export const DRAFT_PAPER_AXIS_DOWN = new Vector3(0, -1, 0);
export const draftPaperScratchA = new Vector3();
export const draftPaperScratchB = new Vector3();
export const draftPaperScratchRotation = new Quaternion();
export const draftPaperScratchEuler = new Euler(0, 0, 0, 'YXZ');
export const draftPaperScratchC = new Vector3();
export const draftPaperScratchD = new Vector3();
export const draftPaperScratchE = new Vector3();
export const draftPaperScratchF = new Vector3();
export const draftPaperScratchG = new Vector3();
export const draftPaperScratchH = new Vector3();
export const clampDraftPaperValue = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
/** Seeded linear congruential generator returning values in [0, 1). */
export const createDraftPaperRandom = (seed: number) => () =>
  (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;

/**
 * Where the loose papers ("Platform drafts") start out: a list of [x, z, tile] with a few fixed
 * spots followed by seeded scatter along the platforms, never closer than about half a metre.
 */
export function seedDraftPaperSpots() {
  const random = createDraftPaperRandom(5647);
  const spots = [
    [-5.39, 17.68, 0],
    [-6.25, 18.98, 5],
    [-6.18, 14.66, 3],
    [-2.27, 7.16, 1],
    [-1.76, 4.14, 5],
    [-2.11, -3.72, 4],
  ];
  function scatter(centerX: number, spreadX: number, fromZ: number, toZ: number, count: number) {
    for (let index = 0; index < count; index++) {
      const x = centerX + (random() - 0.5) * spreadX;
      const z = fromZ + ((toZ - fromZ) * (index + random())) / count;
      if (!spots.some((spot) => (x - spot[0]) ** 2 + (z - spot[1]) ** 2 < 0.24))
        spots.push([x, z, random() < 0.36 ? 5 : Math.floor(random() * 5)]);
    }
  }
  for (const side of [-1, 1]) scatter(side * 6.18, 4.25, -29.45, 29.45, 49);
  scatter(-1.99, 1.44, -6.21, 10.36, 16);
  scatter(-17.16, 4.08, -18.3, 18.3, 21);
  scatter(12.16, 3.19, -9.45, 8.18, 9);
  return spots;
}
