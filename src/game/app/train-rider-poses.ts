import { clampSim, createSimRandom, smoothstepUnit } from '../core/sim-math-box-colliders';
import { MOVING_TRAIN_TRACK_X, TRAIN_COACH_Z_OFFSETS, TRAIN_DOOR_LEAF_TRAVEL, TRAIN_DOOR_OFFSETS_IN_COACH, TRAIN_DOOR_Z_OFFSETS, getTrainDoorRattleOffset } from '../core/train-glass-station-fire';

/** A passenger standing inside one carriage (static seed data). */
interface TrainRider {
  x: number;
  z: number;
  lane: number;
  front: boolean;
  angle: number;
  id: number;
  height: number;
  phase: number;
  leaves: number;
}

/** Animated offset of a rider relative to its carriage. */
interface RiderPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  impact?: number;
  cover?: number;
}

interface RiderPulse {
  time: number;
  strength: number;
  offset: number;
}

interface RiderReaction {
  since: number;
  pulses: RiderPulse[];
}

export const clampRiderUnit = (value: number): number => clampSim(value, 0, 1);
export const RIDER_QUARTER_TURN = Math.PI * 0.5;
export const CARRIAGE_SIDES = [-1, 1];

/** Seeded passenger placements for each of the three carriages. */
export const TRAIN_RIDERS_BY_CAR: TrainRider[][] = Array.from({ length: 3 }, (_unused, car) => {
  const random = createSimRandom(9385 + car);
  const riders: TrainRider[] = [];
  const profileOrder = [0, 5, 7, 1, 3, 8, 2, 4, 6];
  const windowSpots = [0.387, 1.294, 1.808, 2.248, 2.983, 3.45, 3.93, 4.833, 5.604, 6.508, 6.989];
  const frontSpots = [...windowSpots.map((spot) => -spot).reverse(), ...windowSpots];
  for (const side of CARRIAGE_SIDES)
    for (let row = 0; row < 2; row++) {
      const profileBase = (side < 0 ? 2 : 0) + row * 5 + 4 * car + 7;
      const rowCount = row ? 16 : frontSpots.length;
      for (let spot = 0; spot < rowCount; spot++) {
        const z = (row ? (spot - 7.5) * 0.853 : frontSpots[spot]) + (random() - 0.5) * (row ? 0.185 : 0.058);
        const door = TRAIN_DOOR_OFFSETS_IN_COACH.find((doorZ: number) => Math.abs(z - doorZ) < 0.85);
        const lane =
          door === undefined ? 0 : door + Math.sign(z - door) * (0.766 + 0.037 * Math.cos(spot * 3.1 + car)) - z;
        const profileIndex = profileBase + (row ? Math.round((spot * (frontSpots.length - 1)) / (rowCount - 1)) : spot);
        let profile = profileOrder[profileIndex % 9];
        if (car === 1 && side > 0 && row && z > 2.65 && z < 3.42) profile = 8;
        if (car === 1 && side < 0 && !row) {
          if (spot === 18) profile = 0;
          if (spot === 14) profile = 3;
        }
        const heightScale = profile >= 6 ? 0.875 : profile >= 3 ? 1.032 : 0.974;
        const turnRange = row ? 1.076 : profile === 2 || profile === 4 || profile === 6 ? 0.793 : 0.294;
        const rider: TrainRider = {
          x: side * ((row ? 0.194 : lane ? 0.689 : 0.593) + (row ? 0.015 : 0.024) * (random() - 0.5)),
          z: z,
          lane: lane,
          front: !row,
          angle: side * (RIDER_QUARTER_TURN + (random() - 0.5) * turnRange),
          id: profile,
          height: heightScale * (0.944 + random() * 0.115),
          phase: random() * 30,
          leaves: 0.345 + random() * 0.768,
        };
        if (
          !(
            row &&
            (TRAIN_DOOR_OFFSETS_IN_COACH.some((doorZ: number) => Math.abs(z - doorZ) < 1.336) || Math.abs(Math.abs(z) - 2.608) < 0.285)
          )
        )
          riders.push(rider);
      }
    }
  return riders;
});

/** Base animated pose of a rider for the given train state (sway, stepping to the door, braking lean). */
export function computeRiderBasePose(
  rider: TrainRider,
  line: any,
  time: number,
  remain: number,
  leaving: boolean,
  out: any,
): RiderPose {
  const phase = rider.phase;
  const side = Math.sign(rider.x);
  const speed = Math.min(1, line.speed / 28);
  const open = (leaving ? 1 : line.open) - 0.084 * (phase % 1);
  const turn = rider.lane ? smoothstepUnit(clampRiderUnit(open / 0.45)) : 0;
  const step = rider.lane ? smoothstepUnit(clampRiderUnit(open / 0.734)) : 0;
  const lookOut = smoothstepUnit(clampRiderUnit((rider.leaves - remain - 0.126) * 6.8));
  const sway = Math.sin(time * 2.39 + phase);
  const turnSigned = Math.sign(rider.lane) * side * turn;
  const stepArc = Math.sin(Math.PI * step);
  const brakeTime = 0.71 + 0.46 * (phase % 1);
  const settleRate = 2.71 + 2.42 * ((phase * 7) % 1);
  const lurch =
    line.phase === 'arrival'
      ? smoothstepUnit(clampRiderUnit(1 - line.remaining / brakeTime))
      : line.assault || line.phase === 'unload'
        ? Math.exp(-settleRate * line.elapsed)
        : 0;
  const nod = 0.047 * speed * Math.sin(time * 11 + phase) + 0.052 * lookOut + 0.061 * turn;
  out.x = rider.x - side * (rider.lane ? 0.191 * step + 0.103 * stepArc : rider.front ? 0.016 * lookOut : 0.005 * lookOut);
  out.z = rider.z + rider.lane * step + 0.012 * speed * sway;
  out.y = 0.038 + 0.019 * stepArc;
  out.yaw =
    rider.angle - 0.913 * turnSigned + (0.26 + 0.07 * sway) * Math.sign(Math.cos(phase)) * lookOut + 0.052 * turn * sway;
  out.pitch = nod + 0.018 * sway;
  out.roll = side * lurch * (0.07 + 0.043 * Math.sin(phase)) + 0.115 * turnSigned * (1 - step);
  return out;
}

/** Enemy list for drawing, with the enemies still waiting aboard the arriving train added at their doors. */
export function withEnemiesWaitingAboard(view: any): any[] {
  const { line, enemies, director, time, camera } = view;
  if (!director?.aboard?.length || !line.opening || (line.phase !== 'arrival' && line.phase !== 'unload'))
    return enemies;
  const arriving = smoothstepUnit(clampRiderUnit(line.remaining / 1.26));
  let cast: any[] | undefined;
  for (const enemy of director.aboard) {
    const exit = enemy.exit;
    if (!exit) continue;
    const doorZ = line.z + TRAIN_DOOR_Z_OFFSETS[exit.slot];
    if (Math.abs(doorZ - camera.z) > 21) continue;
    const carOffset = getTrainDoorRattleOffset(time, line.speed, Math.floor(exit.slot / TRAIN_DOOR_OFFSETS_IN_COACH.length));
    const restless = line.phase === 'arrival' ? arriving : 0;
    const wobble = time * 3.1 + (enemy.seed % 7);
    const x = enemy.x + carOffset.x;
    const bearing = Math.atan2(camera.z - doorZ, Math.abs(camera.x - x));
    const waiting = {
      ...enemy,
      x: x,
      y: enemy.y + carOffset.y - 0.008,
      z: doorZ,
      time: time,
      yaw: RIDER_QUARTER_TURN + restless * 0.052 * Math.sin(wobble),
      focusYaw: -restless * clampSim(bearing, -0.51, 0.51),
      menace: restless * (0.27 + 0.11 * Math.cos(wobble)),
    };
    cast ??= enemies.slice();
    cast!.push(waiting);
  }
  return cast || enemies;
}

/**
 * Rebases each mesh part's indices to its own vertex base and builds a second index list for
 * shadow casting in which vertices sharing a position are welded.
 */
export function buildPartIndexBuffers(
  parts: any[],
  vertexFloats: Float32Array,
  indices: Uint32Array,
): { camera: Uint16Array | Uint32Array; shadow: Uint16Array | Uint32Array; format: string } {
  let maxSpan = 0;
  for (const part of parts) {
    let lowest = Infinity;
    let highest = -1;
    for (let i = part.start, end = i + part.count; i < end; i++) {
      lowest = Math.min(lowest, indices[i]);
      highest = Math.max(highest, indices[i]);
    }
    part.vertexBase = part.count ? lowest : 0;
    maxSpan = Math.max(maxSpan, highest - part.vertexBase + 1);
  }
  const IndexArray: any = maxSpan <= 65536 ? Uint16Array : Uint32Array;
  const cameraIndices = new IndexArray(indices.length);
  const shadowIndices = new IndexArray(indices.length);
  const vertexWords = new Uint32Array(vertexFloats.buffer, vertexFloats.byteOffset, vertexFloats.length);
  const hashTable = new Uint32Array(2 ** Math.ceil(Math.log2(Math.max(2, maxSpan * 2))));
  const welded = new Uint32Array(maxSpan);
  const halfFloor = (word: number): number => Math.floor(vertexFloats[word] * 0.5);
  for (const part of parts) {
    const vertexBase = part.vertexBase;
    if (part.shadow) {
      hashTable.fill(0);
      welded.fill(0);
    }
    for (let i = part.start, end = i + part.count; i < end; i++) {
      const vertex = indices[i];
      const local = vertex - vertexBase;
      cameraIndices[i] = local;
      if (part.shadow) {
        if (!welded[local]) {
          const word = 7 * vertex;
          const px = vertexWords[word];
          const py = vertexWords[word + 1];
          const pz = vertexWords[word + 2];
          const hash = Math.imul(px, 73856093) ^ Math.imul(py, 19349663) ^ Math.imul(pz, 83492791);
          const hashMask = hashTable.length - 1;
          let bucket = (hash ^ (hash >>> 16)) & hashMask;
          while (hashTable[bucket]) {
            const other = 7 * (vertexBase + hashTable[bucket] - 1);
            if (
              vertexWords[other] === px &&
              vertexWords[other + 1] === py &&
              vertexWords[other + 2] === pz &&
              (!part.rider ||
                (halfFloor(word + 4) === halfFloor(other + 4) && halfFloor(word + 5) === halfFloor(other + 5)))
            )
              break;
            bucket = (bucket + 1) & hashMask;
          }
          if (!hashTable[bucket]) hashTable[bucket] = local + 1;
          welded[local] = hashTable[bucket];
        }
        shadowIndices[i] = welded[local] - 1;
      }
    }
  }
  return { camera: cameraIndices, shadow: shadowIndices, format: IndexArray === Uint16Array ? 'uint16' : 'uint32' };
}

export const clampReactionUnit = (value: number): number => clampSim(value, 0, 1);
/** A shot passing closer than this to a rider counts as a direct hit. */
export const RIDER_DIRECT_HIT_MARGIN = 0.035;
/** Head offset (x, y, z) of each of the nine passenger profiles. */
export const RIDER_HEAD_OFFSETS = [
    [-0.041, 1.509, 0.156],
    [-0.016, 1.52, 0.157],
    [0.038, 1.435, 0.252],
    [0.029, 1.406, 0.161],
    [0, 1.356, 0.131],
    [-0.006, 1.394, 0.2],
    [0.031, 1.72, 0.029],
    [0.041, 1.759, 0.12],
    [-0.036, 1.734, 0.059],
];
export const isTrainLeaving = (line: any): boolean => line.phase === 'depart' || line.phase === 'passed';

/** Fraction of riders still looking out, by train phase. */
export function riderWatchFraction(line: any): number {
  if (line.assault) return 0.33 + (0.67 * line.remaining) / 60;
  if (line.phase === 'unload') return 1 - 0.38 * clampReactionUnit(line.elapsed / 6.1);
  if (isTrainLeaving(line)) return line.opening ? 0.62 : 0.33;
  return 1;
}

/** How far a rider has ducked since it was first shot at. */
export const riderCoverAmount = (rider: TrainRider, time: number, since: number): number =>
  smoothstepUnit(clampReactionUnit((time - since - 0.023) / (0.298 + 0.071 * (rider.phase % 1))));
export const riderFlinchDistance = (rider: TrainRider): number => (rider.lane ? 0.107 : rider.front ? 0.018 : 0.009);

/** Pulls a doorway rider back into cover. */
export function applyRiderCover(rider: TrainRider, pose: any, cover: number): void {
  if (!cover || !rider.lane) return;
  const side = Math.sign(rider.x);
  const laneSide = Math.sign(rider.lane);
  pose.x += (side * 0.206 - pose.x) * cover * (2 - cover);
  pose.z += laneSide * 0.07 * cover;
  pose.yaw -= 0.58 * side * laneSide * cover;
}

/** Distance from a sphere to the segment a shot travelled (negative when it passes through). */
export function shotMissDistanceToSphere(shot: any, x: number, y: number, z: number, radius: number): number {
  const { dir, pos } = shot;
  const dx = x - pos.x;
  const dy = y - pos.y;
  const dz = z - pos.z;
  const back = clampSim(-dx * dir.x - dy * dir.y - dz * dir.z, 0, shot.distance);
  return Math.hypot(dx + back * dir.x, dy + back * dir.y, dz + back * dir.z) - radius;
}

/** Finds the rider a shot on the carriage side came closest to. */
export function findRiderNearShot(
  line: any,
  shot: any,
  reactions?: Map<TrainRider, RiderReaction>,
): { v: TrainRider; offset: number; miss: number } | undefined {
  const normalX = shot.normal?.x;
  if (!normalX || Math.abs(normalX) < 0.5) return;
  const aperture = shot.aperture;
  if (aperture && !shot.dir) return;
  const hitZ = shot.pos.z + (shot.leaf || 0) * TRAIN_DOOR_LEAF_TRAVEL * shot.open;
  const lag = Math.max(0, line.clock - shot.time);
  const lineAtShot = {
    phase: line.phase,
    open: shot.open,
    elapsed: Math.max(0, line.elapsed - lag),
    remaining: line.remaining + lag,
    speed: line.speed,
    assault: line.assault,
    opening: line.opening,
  };
  const leaving = isTrainLeaving(lineAtShot);
  const remain = riderWatchFraction(lineAtShot);
  const reach = 1.41 + (aperture ? Math.abs(shot.dir.z) * shot.distance : 0);
  const pose: any = {};
  let nearest = 0.146;
  let deepest = -Infinity;
  let found: { v: TrainRider; offset: number; miss: number } | undefined;
  for (let car = 0; car < TRAIN_COACH_Z_OFFSETS.length; car++)
    for (const rider of TRAIN_RIDERS_BY_CAR[car]) {
      if (normalX * rider.x <= 0 || (!aperture && !rider.front) || Math.abs(TRAIN_COACH_Z_OFFSETS[car] + rider.z - hitZ) > reach)
        continue;
      computeRiderBasePose(rider, lineAtShot, shot.time, remain, leaving, pose);
      const cover = riderCoverAmount(rider, shot.time, reactions?.get(rider)?.since ?? Infinity);
      applyRiderCover(rider, pose, cover);
      const riderZ = TRAIN_COACH_Z_OFFSETS[car] + pose.z;
      const [headX, headY, headZ] = RIDER_HEAD_OFFSETS[rider.id];
      const height = rider.height;
      const headHeight = (headY - 0.514 * cover) * height;
      let miss: number;
      let offset: number;
      if (aperture) {
        const riderX = MOVING_TRAIN_TRACK_X + pose.x;
        const yaw = pose.yaw;
        const lean = headZ * height + pose.pitch * headHeight - 0.066;
        const headOffsetX = lean * Math.sin(yaw) + headX * height * Math.cos(yaw);
        const headOffsetZ = lean * Math.cos(yaw) - headX * height * Math.sin(yaw);
        const headWorldY = pose.y + 0.008 + headHeight;
        const broad = rider.id >= 6;
        const headMiss = shotMissDistanceToSphere(shot, riderX + headOffsetX, headWorldY, riderZ + headOffsetZ, 0.152 * height);
        const chestMiss = shotMissDistanceToSphere(
          shot,
          riderX + headOffsetX * 0.51,
          headWorldY - 0.221 * height,
          riderZ + headOffsetZ * 0.51,
          (broad ? 0.305 : 0.241) * height,
        );
        const bellyMiss = shotMissDistanceToSphere(shot, riderX, headHeight * 0.62, riderZ, (broad ? 0.276 : 0.219) * height);
        miss = Math.min(headMiss, chestMiss, bellyMiss);
        if (miss < RIDER_DIRECT_HIT_MARGIN) {
          const depth = (shot.pos.x - riderX) * shot.dir.x + (shot.pos.z - riderZ) * shot.dir.z;
          if (depth <= deepest) continue;
          deepest = depth;
        } else if (miss >= nearest) continue;
        offset = (riderZ - hitZ) * Math.abs(shot.dir.x) + (riderX - shot.pos.x) * shot.dir.z * normalX;
      } else {
        offset = riderZ - hitZ;
        miss = Math.hypot(offset, Math.max(0, shot.pos.y - headHeight, 0.83 - shot.pos.y)) - 0.295;
        if (miss >= nearest) continue;
      }
      nearest = miss;
      found = { v: rider, offset: clampSim(offset, -0.32, 0.32), miss: miss };
    }
  return found;
}

/** Makes train passengers flinch and duck when shots hit their carriage. */
export class TrainRiderReactions {
  reactions = new Map<TrainRider, RiderReaction>();
  direct = new WeakSet<object>();
  declare line: any;
  declare start: any;
  declare latest: any;
  declare time: number;
  declare leaving: boolean;
  declare remain: number;

  update(line: any, time: number): void {
    if (this.line !== line || this.start !== line.start || time < this.time) {
      this.line = line;
      this.start = line.start;
      this.latest = null;
      this.reactions.clear();
    }
    this.time = time;
    this.leaving = isTrainLeaving(line);
    this.remain = riderWatchFraction(line);
    const shots = line.shots;
    if (!shots.length || shots.at(-1) === this.latest) return;
    const firstNew = this.latest ? shots.lastIndexOf(this.latest) + 1 : 0;
    this.latest = shots.at(-1);
    for (let index = firstNew; index < shots.length; index++) {
      const shot = shots[index];
      const near = findRiderNearShot(line, shot, this.reactions);
      if (!near) continue;
      const { v: rider, miss, offset } = near;
      let reaction = this.reactions.get(rider);
      if (!reaction) {
        reaction = { since: Infinity, pulses: [] };
        this.reactions.set(rider, reaction);
      }
      const direct = shot.aperture && miss < RIDER_DIRECT_HIT_MARGIN;
      const strength =
        (direct ? 1 : shot.aperture ? 0.58 : shot.material === 'glass' ? 0.72 : 0.205) *
        (1 - smoothstepUnit(clampReactionUnit((miss + 0.018) / 0.164))) *
        (shot.penetration ? 0.78 : 1);
      if (direct) {
        this.direct.add(shot.dir);
        reaction.since = Math.min(reaction.since, shot.time);
      }
      const lastPulse = reaction.pulses.at(-1);
      if (lastPulse?.time === shot.time) {
        if (lastPulse!.strength >= strength) continue;
        reaction.pulses.pop();
      }
      reaction.pulses = reaction.pulses.filter((pulse) => shot.time - pulse.time < 0.9);
      reaction.pulses.push({ time: shot.time, strength: strength, offset: offset });
    }
  }

  pose(rider: TrainRider, out: any): RiderPose {
    computeRiderBasePose(rider, this.line, this.time, this.remain, this.leaving, out);
    out.impact = out.cover = 0;
    const reaction = this.reactions.get(rider);
    if (!reaction) return out;
    const cover = (out.cover = riderCoverAmount(rider, this.time, reaction.since));
    let impulse = 0;
    let push = 0;
    for (const pulse of reaction.pulses) {
      const age = this.time - pulse.time;
      if (age < 0 || age > 0.9) continue;
      const kick = Math.sin(Math.min(1, age * 12) * Math.PI * 0.5) * Math.exp(-5.2 * age) * pulse.strength;
      impulse += kick;
      push += kick * pulse.offset;
    }
    const impact = (out.impact = clampReactionUnit(impulse) * (1 - 0.75 * cover));
    push *= 1 - 0.75 * cover;
    applyRiderCover(rider, out, cover);
    const side = Math.sign(rider.x);
    out.x -= side * riderFlinchDistance(rider) * impact;
    out.yaw -= 0.82 * push;
    out.pitch -= 0.113 * impact;
    out.roll += 0.22 * push - 0.048 * Math.sign(rider.lane) * side * impact;
    return out;
  }
}
