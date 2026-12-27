import { COLLIDER_GRID_CELL, COLLISION_EPSILON, DEFAULT_BODY_RADIUS, WALKABLE_MAX_STEP, WALK_GRID_CELL, addScaledPoint3, boxContainsPointXZ, floorHeightAt, prepareBoxCollider, pushCylinderOutOfBox, raycastBoxCollider } from './sim-math-box-colliders';
import { MOVING_TRAIN_TRACK_X, TRAIN_COACH_HALF_WIDTH, TRAIN_COACH_INNER_HALF_WIDTH, TRAIN_DOOR_LEAF_TRAVEL, TRAIN_FLOOR_Y, TRAIN_STOP_Z } from './train-glass-station-fire';
import { STATION_PLATFORM_EDGE_X } from './station-layout-collision';
import { t } from '../i18n';

interface NavPoint {
  x: number;
  z: number;
}

interface NavVector {
  x: number;
  y: number;
  z: number;
}

interface NavBin {
  floors: any[];
  boxes: any[];
}

/** Breadth-first flow field state: per-cell cost, next cell toward the goal and the open queue. */
export class NavFlowSearch {
  cost: Int32Array;
  next: Int32Array;
  queue: Int32Array;
  count: number;
  head: number;

  constructor(cellCount: number) {
    this.cost = new Int32Array(cellCount).fill(-1);
    this.next = new Int32Array(cellCount).fill(-1);
    this.queue = new Int32Array(cellCount);
    this.count = this.head = 0;
  }
}

/**
 * Station collision and navigation: floors and boxes binned on a coarse grid for
 * ground / collision / ray queries, plus a fine walkability grid with a lazily
 * expanded flow field toward the current destination.
 */
export class StationNavGrid {
  declare floors: any[];
  declare boxes: any[];
  declare minX: number;
  declare minZ: number;
  declare cols: number;
  declare rows: number;
  declare bins: NavBin[];
  declare stamp: number;
  declare train: any;
  declare goal: number;
  declare width: number;
  declare heights: Float32Array;
  declare masks: Uint8Array;
  declare search: NavFlowSearch;
  declare deltas: number[];
  declare floods: any;
  declare destination: any;
  declare railKey: number | null;

  constructor(layout: any) {
    this.floors = layout.floors.map(prepareBoxCollider);
    this.boxes = (layout.boxes || []).map(prepareBoxCollider);
    if (!this.floors.length) throw Error(t('Station needs at least one walkable floor'));
    const shapes = this.floors.concat(this.boxes);
    this.minX = Math.floor(Math.min(...shapes.map((shape: any) => shape.x - shape.ex))) - 1;
    this.minZ = Math.floor(Math.min(...shapes.map((shape: any) => shape.z - shape.ez))) - 1;
    this.cols = Math.ceil((Math.max(...shapes.map((shape: any) => shape.x + shape.ex)) - this.minX + 1) / COLLIDER_GRID_CELL);
    this.rows = Math.ceil((Math.max(...shapes.map((shape: any) => shape.z + shape.ez)) - this.minZ + 1) / COLLIDER_GRID_CELL);
    this.bins = Array.from({ length: this.cols * this.rows }, () => ({ floors: [], boxes: [] }));
    this.stamp = 0;
    for (const floor of this.floors) this.add(floor, 'floors', COLLISION_EPSILON);
    for (const box of this.boxes) this.add(box, 'boxes', 0.47);
    this.buildGraph();
  }

  /** Registers a shape in every bin its padded bounds touch. */
  add(shape: any, list: 'floors' | 'boxes', padding: number): void {
    const minCol = Math.floor((shape.x - shape.ex - padding - this.minX) / COLLIDER_GRID_CELL),
      minRow = Math.floor((shape.z - shape.ez - padding - this.minZ) / COLLIDER_GRID_CELL),
      maxCol = Math.floor((shape.x + shape.ex + padding - this.minX) / COLLIDER_GRID_CELL),
      maxRow = Math.floor((shape.z + shape.ez + padding - this.minZ) / COLLIDER_GRID_CELL);
    for (let row = minRow; row <= maxRow; row++)
      for (let col = minCol; col <= maxCol; col++) this.bins[col + row * this.cols][list].push(shape);
  }

  /** Installs the train box along its track (once) and parks it; returns the train box. */
  rail(trainBox: any): any {
    if (!this.train) {
      this.train = trainBox;
      for (let col = 0; col < this.cols; col++) {
        const colX = this.minX + (col + 0.5) * COLLIDER_GRID_CELL;
        if (!(Math.abs(colX - trainBox.x) > trainBox.w2 + COLLIDER_GRID_CELL / 2 + 0.5))
          for (let row = 0; row < this.rows; row++) this.bins[col + row * this.cols].boxes.push(trainBox);
      }
    }
    this.goal = -1;
    this.train.move = false;
    this.train.z = -180;
    return this.train;
  }

  bin(x: number, z: number): NavBin | null {
    const col = Math.floor((x - this.minX) / COLLIDER_GRID_CELL),
      row = Math.floor((z - this.minZ) / COLLIDER_GRID_CELL);
    return col >= 0 && row >= 0 && col < this.cols && row < this.rows ? this.bins[col + row * this.cols] : null;
  }

  /** Height of the highest floor under the point, or -Infinity when there is none. */
  ground(x: number, z: number): number {
    const bin = this.bin(x, z);
    if (!bin) return -Infinity;
    let height = -Infinity;
    for (const floor of bin.floors) {
      if (boxContainsPointXZ(floor, x, z)) height = Math.max(height, floorHeightAt(floor, x, z));
    }
    return height;
  }

  material(x: number, z: number): any {
    const bin = this.bin(x, z);
    let height = -Infinity,
      material = 'concrete';
    if (bin)
      for (const floor of bin.floors) {
        if (boxContainsPointXZ(floor, x, z) && floorHeightAt(floor, x, z) >= height) {
          height = floorHeightAt(floor, x, z);
          material = floor.material;
        }
      }
    if (this.floods && Math.abs(height) < 0.09) {
      for (const flood of this.floods)
        if (flood.fired && (flood.dx - x) ** 2 + (flood.dz - z) ** 2 < (flood.radius * 0.956) ** 2) return 'water';
    }
    return material;
  }

  /** True when a capsule standing at the point does not overlap any box. */
  free(x: number, z: number, y: number, radius: number = DEFAULT_BODY_RADIUS, height: number = 1.75): boolean {
    const bin = this.bin(x, z);
    if (!bin || !Number.isFinite(y)) return false;
    for (const box of bin.boxes) if (pushCylinderOutOfBox(box, x, z, y, radius, height)) return false;
    return true;
  }

  /** Raises the floor height to the top of a low box the body can stand on. */
  support(x: number, z: number, y: number, floorY: number, radius: number): number {
    let supportY = floorY;
    for (const box of this.bin(x, z)!.boxes) {
      if (box.move === false || box.maxY <= supportY || box.maxY > y + 0.17) continue;
      const offsetX = x - box.x,
        offsetZ = z - box.z,
        gapX = Math.max(0, Math.abs(offsetX * box.c - offsetZ * box.s) - box.w2),
        gapZ = Math.max(0, Math.abs(offsetX * box.s + offsetZ * box.c) - box.d2);
      if (gapX * gapX + gapZ * gapZ < radius * radius) supportY = box.maxY;
    }
    return supportY;
  }

  /**
   * Moves a body by (moveX, moveZ) with wall sliding: tries the full move, then
   * each axis alone. Writes the new x/z into the body and returns the ground height.
   */
  slide(
    body: any,
    moveX: number,
    moveZ: number,
    radius: number,
    height: number,
    stepUp: number = 0.24,
    baseY: number = body.y,
  ): number {
    for (let attempt = 0; attempt < 3; attempt++) {
      let x = body.x + (attempt === 2 ? 0 : moveX),
        z = body.z + (attempt === 1 ? 0 : moveZ);
      if ((attempt === 1 && !moveX) || (attempt === 2 && !moveZ)) continue;
      let groundY = this.ground(x, z);
      if (groundY > baseY + stepUp || groundY === -Infinity) continue;
      const standY = Math.max(groundY, baseY);
      for (let pass = 0; pass < 3; pass++) {
        const bin = this.bin(x, z);
        if (!bin) break;
        let pushed = false;
        for (const box of bin.boxes) {
          const push = pushCylinderOutOfBox(box, x, z, standY, radius, height);
          if (push) {
            x += push.x;
            z += push.z;
            pushed = true;
          }
        }
        if (!pushed) {
          if (pass === 0 && Number.isFinite(standY)) {
            body.x = x;
            body.z = z;
            return groundY;
          }
          break;
        }
      }
      groundY = this.ground(x, z);
      if (
        !(
          groundY > baseY + stepUp ||
          !this.free(x, z, Math.max(baseY, groundY), radius - COLLISION_EPSILON, height) ||
          groundY === -Infinity
        )
      ) {
        body.x = x;
        body.z = z;
        return groundY;
      }
    }
    return this.ground(body.x, body.z);
  }

  /** Ray cast against floors and shootable boxes; returns the nearest hit or null. */
  trace(origin: NavVector, dir: NavVector, maxDistance: number = 130): any {
    let hit: any = null;
    for (const floor of this.floors) {
      const approach = dir.y - (dir.x * floor.s + dir.z * floor.c) * floor.slope;
      if (Math.abs(approach) < 1e-7) continue;
      const distance = (floorHeightAt(floor, origin.x, origin.z) - origin.y) / approach;
      if (
        distance <= COLLISION_EPSILON ||
        distance >= maxDistance ||
        !boxContainsPointXZ(floor, origin.x + dir.x * distance, origin.z + dir.z * distance)
      )
        continue;
      const normalY = -Math.sign(approach) / Math.sqrt(1 + floor.slope * floor.slope);
      hit = {
        distance: distance,
        normal: { x: -normalY * floor.s * floor.slope, y: normalY, z: -normalY * floor.c * floor.slope },
        material: floor.material,
      };
      maxDistance = distance;
    }
    const stamp = ++this.stamp,
      stepCol = Math.sign(dir.x),
      stepRow = Math.sign(dir.z),
      gridX = (origin.x - this.minX) / COLLIDER_GRID_CELL,
      gridZ = (origin.z - this.minZ) / COLLIDER_GRID_CELL;
    let col = Math.floor(gridX),
      row = Math.floor(gridZ);
    const colSpan = COLLIDER_GRID_CELL / Math.abs(dir.x),
      rowSpan = COLLIDER_GRID_CELL / Math.abs(dir.z);
    let nextColAt = stepCol ? (stepCol > 0 ? col + 1 - gridX : gridX - col) * colSpan : Infinity,
      nextRowAt = stepRow ? (stepRow > 0 ? row + 1 - gridZ : gridZ - row) * rowSpan : Infinity;
    for (; col >= 0 && row >= 0 && col < this.cols && row < this.rows;) {
      for (const box of this.bins[col + row * this.cols].boxes) {
        if (box.shot === false || box.stamp === stamp) continue;
        box.stamp = stamp;
        const boxHit = raycastBoxCollider(box, origin, dir, maxDistance);
        if (boxHit) {
          hit = boxHit;
          maxDistance = hit.distance;
        }
      }
      if (Math.min(nextColAt, nextRowAt) >= maxDistance) break;
      if (nextColAt <= nextRowAt) {
        col += stepCol;
        nextColAt += colSpan;
      } else {
        row += stepRow;
        nextRowAt += rowSpan;
      }
    }
    if (hit) hit.pos = addScaledPoint3(origin, dir, hit.distance);
    return hit;
  }

  /** Line of sight between two points (the moving train blocks it too). */
  clear(from: NavVector, to: NavVector, margin: number = 0.015): boolean {
    const deltaX = to.x - from.x,
      deltaY = to.y - from.y,
      deltaZ = to.z - from.z,
      length = Math.hypot(deltaX, deltaY, deltaZ);
    if (length <= margin) return true;
    const dir = { x: deltaX / length, y: deltaY / length, z: deltaZ / length };
    return !(this.train?.move && raycastBoxCollider(this.train, from, dir, length - margin)) && !this.trace(from, dir, length - margin);
  }

  /** Samples the fine walkability grid and the 8-neighbour link mask of every cell. */
  buildGraph(): void {
    const width = (this.width = (this.cols * COLLIDER_GRID_CELL) / WALK_GRID_CELL),
      cellCount = (width * this.rows * COLLIDER_GRID_CELL) / WALK_GRID_CELL,
      heights = (this.heights = new Float32Array(cellCount).fill(-Infinity)),
      masks = (this.masks = new Uint8Array(cellCount));
    this.search = new NavFlowSearch(cellCount);
    this.goal = -1;
    this.deltas = [1, width, -1, -width, 1 + width, width - 1, -1 - width, 1 - width];
    for (let cell = 0; cell < cellCount; cell++) {
      const x = this.x(cell),
        z = this.z(cell),
        groundY = this.ground(x, z);
      if (this.free(x, z, groundY, DEFAULT_BODY_RADIUS + 0.015)) heights[cell] = groundY;
    }
    for (let cell = 0; cell < cellCount; cell++)
      if (Number.isFinite(heights[cell]))
        for (let link = 0; link < 8; link++) {
          const neighbour = cell + this.deltas[link];
          if (
            Math.abs(heights[cell] - heights[neighbour]) > WALKABLE_MAX_STEP ||
            (link >= 4 && (!(masks[cell] & (1 << (link - 4))) || !(masks[cell] & (1 << ((link - 3) % 4)))))
          )
            continue;
          masks[cell] |= 1 << link;
        }
  }

  x(cell: number): number {
    return this.minX + ((cell % this.width) + 0.5) * WALK_GRID_CELL;
  }

  z(cell: number): number {
    return this.minZ + (Math.floor(cell / this.width) + 0.5) * WALK_GRID_CELL;
  }

  /** A view sharing the grid but with its own flow field, for a second destination. */
  fork(): any {
    const cellCount = this.masks.length;
    return Object.assign(Object.create(this), {
      search: new NavFlowSearch(cellCount),
      goal: -1,
      trace: this.trace.bind(this),
    });
  }

  get cost(): Int32Array {
    this.expand();
    return this.search.cost;
  }

  get next(): Int32Array {
    this.expand();
    return this.search.next;
  }

  get queue(): Int32Array {
    this.expand();
    return this.search.queue;
  }

  get reachableCount(): number {
    this.expand();
    return this.search.count;
  }

  /** Nearest walkable cell to a point (optionally one the flow field reaches), or -1. */
  nearest(point: NavPoint, reachable: boolean = false): number {
    const col = Math.floor((point.x - this.minX) / WALK_GRID_CELL),
      row = Math.floor((point.z - this.minZ) / WALK_GRID_CELL),
      cell = col + row * this.width;
    if (this.masks[cell] && (!reachable || (this.expand(cell), this.search.cost[cell] >= 0))) return cell;
    const groundY = this.ground(point.x, point.z);
    let best = -1,
      bestScore = Infinity;
    for (let rowOffset = -5; rowOffset <= 5; rowOffset++)
      for (let colOffset = -5; colOffset <= 5; colOffset++) {
        const candidate = cell + rowOffset * this.width + colOffset;
        if (!this.masks[candidate] || (reachable && (this.expand(candidate), this.search.cost[candidate] < 0)))
          continue;
        const score =
          (this.x(candidate) - point.x) ** 2 +
          (this.z(candidate) - point.z) ** 2 +
          (Number.isFinite(groundY) ? (this.heights[candidate] - groundY) ** 2 : 0);
        if (score < bestScore) {
          best = candidate;
          bestScore = score;
        }
      }
    return best;
  }

  /** Points the flow field at a destination; restarts the search when the goal or train moved. */
  guide(destination: NavPoint): void {
    this.destination = destination;
    const goalCell = this.nearest(destination),
      railKey = this.train?.move ? Math.floor(this.train.z * 2) : null;
    if (goalCell < 0 || (goalCell === this.goal && this.railKey === railKey)) return;
    this.railKey = railKey;
    this.goal = goalCell;
    const { cost: cost, next: next, queue: queue } = this.search,
      width = this.width;
    cost.fill(-1);
    if (railKey != null) {
      const train = this.train,
        minCol = Math.floor((train.x - train.w2 - DEFAULT_BODY_RADIUS - this.minX) / WALK_GRID_CELL),
        maxCol = Math.ceil((train.x + train.w2 + DEFAULT_BODY_RADIUS - this.minX) / WALK_GRID_CELL),
        minRow = Math.floor((train.z - train.d2 - DEFAULT_BODY_RADIUS - this.minZ) / WALK_GRID_CELL),
        maxRow = Math.ceil((train.z + train.d2 + DEFAULT_BODY_RADIUS - this.minZ) / WALK_GRID_CELL);
      for (let row = Math.max(0, minRow); row < Math.min(cost.length / width, maxRow); row++)
        cost.fill(-2, row * width + minCol, row * width + maxCol);
    }
    cost[goalCell] = 0;
    queue[0] = next[goalCell] = goalCell;
    this.search.count = 1;
    this.search.head = 0;
  }

  /** Advances the breadth-first search, stopping early once `target` has been reached. */
  expand(target: number = -1): void {
    const search = this.search;
    if (search.head >= search.count || (target >= 0 && search.cost[target] !== -1)) return;
    const { cost: cost, next: next, queue: queue } = search,
      { masks: masks, width: width } = this;
    let { count: count, head: head } = search;
    for (; head < count && !(target >= 0 && !(head & 31) && cost[target] !== -1); head++) {
      const cell = queue[head],
        mask = masks[cell],
        nextCost = cost[cell] + 1;
      let neighbour = cell + 1;
      if (mask & 1 && cost[neighbour] === -1) {
        cost[neighbour] = nextCost;
        next[neighbour] = cell;
        queue[count++] = neighbour;
      }
      neighbour = cell + width;
      if (mask & 2 && cost[neighbour] === -1) {
        cost[neighbour] = nextCost;
        next[neighbour] = cell;
        queue[count++] = neighbour;
      }
      neighbour = cell - 1;
      if (mask & 4 && cost[neighbour] === -1) {
        cost[neighbour] = nextCost;
        next[neighbour] = cell;
        queue[count++] = neighbour;
      }
      neighbour = cell - width;
      if (mask & 8 && cost[neighbour] === -1) {
        cost[neighbour] = nextCost;
        next[neighbour] = cell;
        queue[count++] = neighbour;
      }
      neighbour = cell + width + 1;
      if (mask & 16 && cost[neighbour] === -1) {
        cost[neighbour] = nextCost;
        next[neighbour] = cell;
        queue[count++] = neighbour;
      }
      neighbour = cell + width - 1;
      if (mask & 32 && cost[neighbour] === -1) {
        cost[neighbour] = nextCost;
        next[neighbour] = cell;
        queue[count++] = neighbour;
      }
      neighbour = cell - width - 1;
      if (mask & 64 && cost[neighbour] === -1) {
        cost[neighbour] = nextCost;
        next[neighbour] = cell;
        queue[count++] = neighbour;
      }
      neighbour = cell - width + 1;
      if (mask & 128 && cost[neighbour] === -1) {
        cost[neighbour] = nextCost;
        next[neighbour] = cell;
        queue[count++] = neighbour;
      }
    }
    search.head = head;
    search.count = count;
  }

  /** True when a straight walk between two points stays on connected, unobstructed ground. */
  walkable(from: NavPoint, to: NavPoint, maxStep: number = WALKABLE_MAX_STEP, radius: number = DEFAULT_BODY_RADIUS): boolean {
    const deltaX = to.x - from.x,
      deltaZ = to.z - from.z,
      steps = Math.max(1, Math.ceil(Math.hypot(deltaX, deltaZ) / 0.15));
    let previousY = this.ground(from.x, from.z);
    for (let step = 1; step <= steps; step++) {
      const x = from.x + (deltaX * step) / steps,
        z = from.z + (deltaZ * step) / steps,
        groundY = this.ground(x, z);
      if (Math.abs(groundY - previousY) > maxStep || !this.free(x, z, groundY, radius)) return false;
      previousY = groundY;
    }
    return true;
  }

  /** Next point to walk toward on the way to `destination`, following the flow field. */
  waypoint(from: NavPoint, destination: NavPoint): NavPoint {
    if ((from.x - destination.x) ** 2 + (from.z - destination.z) ** 2 < 64 && this.walkable(from, destination))
      return destination;
    const startCell = this.nearest(from, true);
    if (startCell < 0) return from;
    if (startCell === this.goal) return destination;
    let cell = this.search.next[startCell];
    for (let hop = 0; hop < 11 && cell !== this.goal; hop++) {
      const ahead = this.search.next[cell];
      if (!this.walkable(from, { x: this.x(ahead), z: this.z(ahead) })) break;
      cell = ahead;
    }
    return { x: this.x(cell), z: this.z(cell) };
  }
}

/** Door the actor enters the train through: its z along the car and which side it is on. */
export function resolveTrainEntryDoor(route: any): { z: number; side: number } | null {
  const entry = route?.entry;
  return entry?.kind !== 'door' || !entry.to || !(entry.door || entry.start)
    ? null
    : { z: (entry.door ?? entry.start).z - TRAIN_STOP_Z, side: entry.to.x > MOVING_TRAIN_TRACK_X ? 1 : -1 };
}

/** Floor height at x relative to the train: car floor inside, platform beside it, none elsewhere. */
export function trainFloorHeightAt(train: any, x: number): number {
  return Math.abs(x - train.x) <= TRAIN_COACH_HALF_WIDTH ? TRAIN_FLOOR_Y : x > train.x + TRAIN_COACH_HALF_WIDTH && x < STATION_PLATFORM_EDGE_X ? 0 : -Infinity;
}

/** Sideways push that keeps a body of the given radius out of the train wall, except through the open door. */
export function trainWallPushOut(train: any, door: any, x: number, z: number, radius: number): number {
  const wallSide = x < train.x ? -1 : 1,
    wallDepth = Math.abs(x - train.x) - TRAIN_COACH_INNER_HALF_WIDTH;
  if (door.inside != null && wallSide === door.side) {
    const inward = door.inside ? -1 : 1,
      maxPush = train.open < 0.04 ? 0.042 : 0.022;
    return wallSide * inward * Math.min(maxPush, Math.max(0, 0.07 + radius - inward * wallDepth));
  }
  if (Math.abs(wallDepth) >= 0.07 + radius) return 0;
  const doorGap =
    wallSide === door.side ? Math.min(0.663, TRAIN_DOOR_LEAF_TRAVEL * (train.open ?? 0)) - Math.abs(z - train.z - door.z) : 0;
  if (doorGap >= radius) return 0;
  const overlap =
    0.07 + (doorGap > 0 ? Math.sqrt(radius * radius - doorGap * doorGap) : radius) - Math.abs(wallDepth);
  return wallSide * (wallDepth < 0 ? -1 : 1) * Math.max(0, overlap);
}

/** True when the moving train has just swept over a sphere at (x, y, z). */
export function isSweptByMovingTrain(
  train: any,
  previousTrainZ: number | null | undefined,
  x: number,
  y: number,
  z: number,
  radius: number,
): boolean {
  return !train?.move ||
    previousTrainZ === train.z ||
    Math.abs(x - train.x) >= train.w2 + radius ||
    y - radius >= train.maxY ||
    y + radius <= train.minY ||
    Math.abs(z - train.z) >= train.d2 + radius
    ? false
    : previousTrainZ == null || z + radius >= previousTrainZ + train.d2;
}

/** Ray test against the moving train (detailed trace when the actor is using a door). */
export function traceMovingTrain(nav: any, ray: any, maxDistance: number, detailed: any): any {
  const train = nav?.train;
  return train?.move
    ? detailed && train.trace
      ? train.trace(ray.origin, ray.dir, maxDistance)
      : raycastBoxCollider(train, ray.origin, ray.dir, maxDistance)
    : false;
}
