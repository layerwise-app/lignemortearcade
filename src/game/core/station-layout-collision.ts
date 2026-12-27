/** A parked coach standing on the track; the one flagged `open` can be walked through. */
export interface StationParkedCoach {
  x: number;
  z: number;
  w: number;
  d: number;
  yaw: number;
  roll: number;
  pitch: number;
  y: number;
  number: number;
  open?: boolean;
}

/** `[kind, x, z, width, depth, height, yaw, floorY]` */
export type StationPropRow = [string, number, number, number, number, number, number, number];

/** `[x, z, width, depth, y, material, yaw?, rise?]` */
export type StationFloorRow = [number, number, number, number, number, string, number?, number?];

/** Axis-aligned (before `yaw`) collision box of the station. */
export interface StationCollisionBox {
  x: number;
  z: number;
  w: number;
  d: number;
  minY: number;
  maxY: number;
  yaw: number;
  material: string;
  /** `false`: does not block movement. */
  move?: boolean;
  /** `false`: does not block shots. */
  shot?: boolean;
}

export const STATION_PI = Math.PI;
export const STATION_PLATFORM_EDGE_X = 3.55;
export const STATION_HALL_HALF_WIDTH = 9.4;
export const STATION_TRACK_BED_Y = -1.04;
export const STATION_VAULT_SPRING_Y = 2.78;
export const STATION_VAULT_CROWN_Y = 7.68;
export const STATION_STAIR_Z_POSITIONS = [-17, 17];
export const STATION_PARKED_COACHES: StationParkedCoach[] = [
  { x: -1.99, z: 2.2, w: 3.04, d: 18, yaw: 0, roll: 0, pitch: 0, y: 0, number: 6271, open: true },
  {
    x: -1.83,
    z: -17.43,
    w: 3.04,
    d: 17.65,
    yaw: -0.039,
    roll: 0.146,
    pitch: -0.023,
    y: 0.04,
    number: 6272,
  },
  { x: -1.91, z: 23.65, w: 3.04, d: 17.35, yaw: 0.011, roll: -0.086, pitch: 0.017, y: 0.04, number: 6274 },
  { x: -1.95, z: 42.87, w: 3.04, d: 17.8, yaw: -0.033, roll: -0.123, pitch: 0.022, y: 0.17, number: 6275 },
];
export const PARKED_COACH_DOOR_OFFSETS = [-5.64, 0, 5.64];
/** Low metal fixtures along the platform walls (collision 0.77 x 2.92, 0.84 high): `[side, z]`. */
export const STATION_WALL_FIXTURE_PLACEMENTS = [
  [-1, -23.65],
  [-1, -10.9],
  [-1, 1.1],
  [-1, 22.55],
  [1, -23.2],
  [1, -12.1],
  [1, 2.4],
  [1, 14.7],
  [1, 25.9],
];
export const STATION_COLUMN_Z_POSITIONS = [-27, -20.4, -13.6, -6.8, 0, 6.8, 13.6, 20.4, 27];
export const STATION_FLOOR_ELLIPSE_ZONES = [
  { x: -3.3, z: 6.4, rx: 3.55, rz: 4.65 },
  { x: 3.7, z: -19.7, rx: 2.55, rz: 3.56 },
  { x: 1.1, z: 25.85, rx: 1.55, rz: 2.25 },
];
/** Static clutter: `[x, z, width, depth, height, floorY]`; the taller ones get a collision box. */
export const STATION_CLUTTER_FOOTPRINTS = [
  [-7.98, 7.8, 1.54, 3.54, 1.08, 0],
  [-4.11, 4.2, 1.02, 1.85, 0.58, 0],
  [-8.77, 14.3, 1, 1.14, 0.47, 0],
  [-8.26, -6.8, 1.3, 2.04, 0.81, 0],
  [-8.34, -27.8, 1.4, 2, 1.05, 0],
  [-4.14, -15.58, 0.82, 1.55, 0.61, 0],
  [-4.08, 26.8, 1.2, 2.2, 0.58, 0],
  [4.699, -18.95, 0.741, 3.17, 0.95, 0],
  [7.95, -18.84, 1.67, 2.22, 1.23, 0],
  [8.44, -2.36, 1.24, 2.5, 0.92, 0],
  [4.642, 12.8, 0.625, 2.4, 0.48, 0],
  [8, 20.4, 1.57, 2.35, 0.86, 0],
  [8.46, 28.64, 1.37, 1.82, 0.86, 0],
  [-0.23, -23.99, 0.734, 1.82, 1.15, STATION_TRACK_BED_Y],
  [-0.011, 7.3, 0.354, 1.42, 0.46, STATION_TRACK_BED_Y],
  [-2.35, 33.15, 1.78, 2.53, 1.6, STATION_TRACK_BED_Y],
  [-2.35, 49.57, 1.58, 3.4, 3.4, STATION_TRACK_BED_Y],
  [-2.96, -38.43, 0.76, 1.81, 0.73, STATION_TRACK_BED_Y],
  [-2.98, -45, 1.22, 2.57, 0.96, STATION_TRACK_BED_Y],
  [-18.83, 6.32, 1.1, 2.31, 0.86, 2],
  [-15.8, -9.6, 1.4, 2.35, 0.95, 2],
  [13.74, 2.04, 1.12, 2.2, 0.53, 0],
];
/** Loose props standing on the platforms and the track bed. */
export const STATION_LOOSE_PROPS: StationPropRow[] = [
  ["barrier", -4.85, -10.35, 2.03, 0.56, 0.88, -0.43, 0],
  ["barrier", -6.86, -22.67, 2.08, 0.56, 0.88, 0.53, 0],
  ["trolley", -7.82, 11.93, 1.48, 0.86, 0.89, -0.82, 0],
  ["generator", -4.15, 15.77, 1.53, 0.81, 0.9, 1.38, 0],
  ["trunk", -7.95, 19.5, 1.2, 0.71, 0.58, -0.34, 0],
  ["cart", -6.44, 26.6, 1.5, 0.83, 1.17, 0.42, 0],
  ["drums", -8.64, -3.3, 1.61, 0.71, 0.95, 1.68, 0],
  ["barrier", 5.38, 6.06, 2.1, 0.56, 0.88, 0.32, 0],
  ["drums", 6.64, -13.54, 1.59, 0.69, 0.97, -0.24, 0],
  ["generator", 4.49, -7.95, 1.53, 0.81, 0.9, -1.16, 0],
  ["trunk", 5.11, 22.42, 1.16, 0.71, 0.55, 0.68, 0],
  ["wheelchair", 7.4, 9.3, 0.75, 1, 1.03, -1.88, 0],
  ["barrier", 5.01, 17.32, 2.13, 0.56, 0.88, -0.64, 0],
  ["drums", -15.56, 13.27, 1.57, 0.7, 0.95, 1.78, 2],
  ["trolley", -18.58, -13.29, 1.45, 0.84, 0.83, -0.44, 2],
  ["cart", 13.28, -7.05, 1.6, 0.85, 1.15, 0.42, 0],
  ["drums", -2.85, -33.5, 1.57, 0.72, 0.95, 1.8, STATION_TRACK_BED_Y],
  ["barrier", -1.85, -43, 2.15, 0.56, 0.88, -0.53, STATION_TRACK_BED_Y],
  ["trunk", -2.85, 34.52, 1.22, 0.74, 0.66, -0.32, STATION_TRACK_BED_Y],
];
export const STATION_SUPPLY_PICKUPS = [
  { kind: "ammo", x: -8.34, z: 24.51, y: 0.65 },
  { kind: "health", x: -8.5, z: -12.61, y: 0.65 },
  { kind: "ammo", x: 8.25, z: -25.93, y: 0.65 },
  { kind: "health", x: 8.44, z: 13, y: 0.65 },
  { kind: "ammo", x: -18.64, z: 1.35, y: 2.65 },
  { kind: "health", x: 12.3, z: -2.7, y: 0.65 },
  { kind: "ammo", x: -2.87, z: -40.38, y: STATION_TRACK_BED_Y + 0.65 },
];
export const STATION_EXIT_POINT = { x: -1.4, z: -51.5, y: STATION_TRACK_BED_Y + 1.25 };
export const STATION_FLOOR_ROWS: StationFloorRow[] = [
  [-6.475, 0, 5.85, 60, 0, "concrete"],
  [6.475, 0, 5.85, 60, 0, "concrete"],
  [0, 0, 7.1, 60, STATION_TRACK_BED_Y, "gravel"],
  [0, -41.5, 8, 23, STATION_TRACK_BED_Y, "water"],
  [0, 39.5, 8, 19, STATION_TRACK_BED_Y, "gravel"],
  [-17.2, 0, 5.6, 37.8, 2, "tile"],
  ...STATION_STAIR_Z_POSITIONS.map((stairZ): StationFloorRow => [-11.9, stairZ, 3.68, 5, 1, "tile", -STATION_PI / 2, 2]),
  [12.1, -0.8, 5.4, 18.6, 0, "concrete"],
  [-1.99, 2.2, 3.12, 18, 0, "metal"],
];
export const STATION_EAST_WALL_OPENINGS = [
  [-8.45, 3.1],
  [6.68, 3.12],
];

/** Builds the gameplay description of the station: collision boxes, floors, pickups, exit and spawn points. */
export function buildStationLayout() {
  const boxes: StationCollisionBox[] = [];
  const addBox = (
    x: number,
    z: number,
    w: number,
    d: number,
    minY: number,
    maxY: number,
    yaw: number = 0,
    material: string = 'concrete',
    flags: { move?: boolean; shot?: boolean } = {},
  ) => boxes.push({ x: x, z: z, w: w, d: d, minY: minY, maxY: maxY, yaw: yaw, material: material, ...flags });
  for (const side of [-1, 1]) {
    const openings = side < 0 ? STATION_STAIR_Z_POSITIONS.map((doorZ) => [doorZ, 3.68]) : STATION_EAST_WALL_OPENINGS;
    let wallStart = -30;
    for (const [openingZ, openingWidth] of [...openings, [30, 0]]) {
      const wallEnd = openingZ - openingWidth / 2;
      addBox(side * (STATION_HALL_HALF_WIDTH + 0.2), (wallEnd + wallStart) / 2, 0.4, wallEnd - wallStart, 0, 5, 0, 'tile');
      wallStart = openingZ + openingWidth / 2;
    }
    for (const columnZ of STATION_COLUMN_Z_POSITIONS) addBox(side * 9.225, columnZ, 0.36, 0.78, 0, 3.6, 0, 'tile');
    addBox(6.475 * side, 0, 5.85, 60, STATION_TRACK_BED_Y, 0, 0, 'concrete', { move: false });
    for (const end of [-1, 1]) {
      addBox(side * 6.82, 30.23 * end, 5.64, 0.46, STATION_TRACK_BED_Y, 6.6, 0, 'tile');
      addBox(side * 4.25, 41.5 * end, 0.5, 23, STATION_TRACK_BED_Y, 4.4, 0, 'concrete');
    }
  }
  for (const stairZ of STATION_STAIR_Z_POSITIONS) for (const wallSide of [-1, 1]) addBox(-11.9, stairZ + wallSide * 2.04, 5, 0.4, 0, 5, 0, 'tile');
  for (const end of [-1, 1]) addBox(-17.2, 19.1 * end, 5.65, 0.4, 2, 6, 0, 'tile');
  addBox(-20.2, 0, 0.4, 38, 2, 6, 0, 'tile');
  addBox(-14.2, 0, 0.4, 30.32, 2, 6, 0, 'tile');
  addBox(-15.53, 0, 2.32, 5.38, 2, 5.6, 0, 'metal');
  for (const turnstileX of [-18.76, -17.2, -15.6]) addBox(turnstileX, -5.24, 0.32, 1.82, 2, 3.05, 0, 'metal');
  addBox(15, -0.8, 0.4, 18.66, 0, 4);
  for (const wallZ of [-10.3, 8.7]) addBox(12.1, wallZ, 5.6, 0.4, 0, 4);
  addBox(10.21, 0.43, 1.62, 3.21, 0, 2.06, 0, 'metal');
  addBox(13.45, -4.55, 2.7, 0.58, 0, 1.05, 0, 'metal');
  addBox(0, -53.24, 8, 0.48, STATION_TRACK_BED_Y, 4, 0, 'metal');
  addBox(0, 49.24, 8, 0.48, STATION_TRACK_BED_Y, 4);
  for (const coach of STATION_PARKED_COACHES) {
    if (!coach.open) {
      addBox(coach.x, coach.z, coach.w + 0.06, coach.d, STATION_TRACK_BED_Y, coach.y + 3.1, coach.yaw, 'metal');
      continue;
    }
    for (const side of [-1, 1]) {
      addBox(coach.x, coach.z + 8.94 * side, coach.w, 0.12, STATION_TRACK_BED_Y, 2.86, 0, 'metal');
      let panelStart = -9;
      for (const panelEnd of [...PARKED_COACH_DOOR_OFFSETS.map((doorZ) => doorZ - 0.785), 9]) {
        const wallX = coach.x + side * 1.471;
        const panelZ = coach.z + (panelStart + panelEnd) / 2;
        addBox(wallX, panelZ, 0.098, panelEnd - panelStart, 0, 0.93, 0, 'metal');
        addBox(wallX, panelZ, 0.098, panelEnd - panelStart, 2.01, 2.84, 0, 'metal', { move: false });
        addBox(wallX - side * 0.22, panelZ, 0.44, panelEnd - panelStart - 0.48, 0, 0.52, 0, 'metal');
        for (const pillarZ of [panelStart + 0.108, panelEnd - 0.108])
          addBox(wallX, coach.z + pillarZ, 0.1, 0.216, 0.93, 2.01, 0, 'metal');
        panelStart = panelEnd + 1.57;
      }
    }
    addBox(coach.x, coach.z, coach.w, coach.d, STATION_TRACK_BED_Y, 0, 0, 'metal', { move: false });
    addBox(coach.x, coach.z, coach.w, coach.d, 2.48, 2.85, 0, 'metal', { move: false });
  }
  for (const [side, benchZ] of STATION_WALL_FIXTURE_PLACEMENTS) addBox(8.76 * side, benchZ, 0.77, 2.92, 0, 0.84, 0, 'metal');
  for (const [kind, x, z, w, d, height, yaw, floorY] of STATION_LOOSE_PROPS)
    addBox(x, z, w, d, floorY, floorY + height, yaw, kind === 'barrier' ? 'concrete' : 'metal');
  for (const [x, z, w, d, height, floorY] of STATION_CLUTTER_FOOTPRINTS)
    if (height > 0.53) addBox(x, z, w * 1.23, d * 1.26, floorY, floorY + height * 0.81);
  for (const { x, z, y } of STATION_SUPPLY_PICKUPS) addBox(x, z, 0.74, 0.57, y - 0.65, y + 0.01, 0, 'metal');
  const addMoveOnlyBox = (x: number, z: number, w: number, d: number, minY: number, maxY: number, yaw: number = 0) =>
    addBox(x, z, w, d, minY, maxY, yaw, 'metal', { shot: false });
  addMoveOnlyBox(STATION_PARKED_COACHES[0].x, STATION_PARKED_COACHES[0].z, 0.064, 0.046, 0, 2.49);
  addMoveOnlyBox(-1.935, -0.9, 0.038, 0.82, 1.498, 2.48, -0.464);
  addMoveOnlyBox(-1.9, 32.55, 0.55, 0.69, -0.78, 0.45, 0.011);
  addMoveOnlyBox(9.344, 8.071, 0.082, 0.39, 0, 2.573);
  for (const side of [-1, 1])
    for (const end of [-1, 1]) {
      addMoveOnlyBox(3.82 * side, 41.5 * end, 0.26, 23, STATION_TRACK_BED_Y, 1.35);
      addMoveOnlyBox(3.59 * side, 29.52 * end, 0.48, 0.52, STATION_TRACK_BED_Y, 2.38);
    }
  addMoveOnlyBox(-1.6, -52.795, 3.94, 0.53, STATION_TRACK_BED_Y, 3);
  addMoveOnlyBox(-3.62, -18.53, 0.12, 0.38, 0.44, 2.29, -0.039);
  addMoveOnlyBox(3.573, 13.03, 0.084, 0.18, STATION_TRACK_BED_Y, 0.664);
  addMoveOnlyBox(-1.998, -8.092, 0.158, 0.193, -0.96, 0.44);
  addMoveOnlyBox(-3.655, -10.65, 0.18, 5.31, 0, 2.38, -0.085);
  for (const stairZ of STATION_STAIR_Z_POSITIONS) for (const railSide of [-1, 1]) addMoveOnlyBox(-11.9, stairZ + railSide * 1.651, 5.1, 0.105, 0, 3.05);
  addMoveOnlyBox(-16.834, 0, 0.298, 5.41, 2, 3.15);
  addMoveOnlyBox(14.286, 1.58, 0.57, 0.79, 0.01, 1.89);
  addMoveOnlyBox(14.15, 4.81, 0.69, 1.38, 0.01, 1.89);
  addMoveOnlyBox(-3.235, 26.45, 0.89, 3.8, STATION_TRACK_BED_Y, 0.59);
  addMoveOnlyBox(3.68, -18.95, 0.36, 5.63, STATION_TRACK_BED_Y, 0.4);
  for (const side of [-1, 1]) addMoveOnlyBox(-19.819, 1.37 * side, 0.25, 0.13, 2, 4.78);
  addMoveOnlyBox(-2.506, -0.086, 0.1, 0.36, 1.29, 2.38, 0.242);
  addMoveOnlyBox(-1.99, -7.3, 0.32, 0.38, -0.31, 0.26);
  addMoveOnlyBox(-3.21, -15.58, 0.11, 1.31, STATION_TRACK_BED_Y, 0.38, -0.085);
  addMoveOnlyBox(-8.8, 4.24, 0.39, 0.45, 0, 1.28);
  addMoveOnlyBox(-3.42, 28.59, 0.18, 0.39, STATION_TRACK_BED_Y, 0.28);
  addMoveOnlyBox(-1.95, -45.72, 0.21, 0.23, STATION_TRACK_BED_Y, 0.38);
  addMoveOnlyBox(-0.87, 33.05, 0.17, 0.29, STATION_TRACK_BED_Y, 0.35);
  addMoveOnlyBox(-2.87, 48.64, 0.32, 0.6, STATION_TRACK_BED_Y, 0.32);
  addMoveOnlyBox(-2.76, 35.04, 0.61, 0.32, STATION_TRACK_BED_Y, 0.29);
  addMoveOnlyBox(-3.31, -14.53, 0.26, 0.54, STATION_TRACK_BED_Y, 0.15, -0.085);
  addMoveOnlyBox(7.11, -20.4, 0.34, 0.29, 0, 1.23);
  return {
    eastLine: true,
    start: { x: -5.84, z: 20.08, yaw: -0.099, pitch: -0.032 },
    boxes: boxes,
    supplies: STATION_SUPPLY_PICKUPS,
    exit: STATION_EXIT_POINT,
    floors: STATION_FLOOR_ROWS.map(([x, z, w, d, y, material, yaw = 0, rise = 0]) => ({
      x: x,
      z: z,
      w: w,
      d: d,
      y: y,
      material: material,
      yaw: yaw,
      rise: rise,
    })),
    spawns: [
        [-5.47, 5.51],
        [-7.43, -1.84],
        [-6.34, -16.3],
        [-5.77, -28.65],
        [-5.63, 28.81],
        [-1.88, -1.59],
        [-1.95, 9.57],
        [-16.36, 16.9],
        [-16.3, -16.87],
        [-18.4, 8.52],
        [5.71, -24.93],
        [5.74, -11.3],
        [6.18, 1.18],
        [6.73, 15],
        [6.6, 28.32],
        [12.68, -8.56],
        [12.16, 6.26],
        [1.72, 26.31],
        [-1.8, 13.91],
        [1.74, -4.67],
        [0, -30.45],
        [-0.73, -40.3],
        [-0.67, -49],
    ].map(([x, z]) => ({ x: x, z: z })),
  };
}
