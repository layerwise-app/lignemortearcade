import { MOVING_TRAIN_TRACK_X, TRAIN_COACH_HALF_WIDTH, TRAIN_COACH_INNER_HALF_LENGTH, TRAIN_COACH_INNER_HALF_WIDTH, TRAIN_COACH_LENGTH, TRAIN_COACH_Z_OFFSETS, TRAIN_DOOR_LEAF_TRAVEL, TRAIN_DOOR_OFFSETS_IN_COACH, TRAIN_DOOR_WIDTH, TRAIN_DOOR_WINDOW_SHAPE, TRAIN_SIDE_WINDOW_SHAPE, getTrainDoorRattleOffset, isPointInsideTrainGlassCut } from './train-glass-station-fire';
import { addScaledPoint3 } from './sim-math-box-colliders';

/** Side window spans of one coach, along the coach's local z axis. */
export const TRAIN_SIDE_WINDOW_SPANS: { z: number; w: number }[] = [];

export const TRAIN_DOORWAY_HALF_WIDTH = TRAIN_DOOR_WIDTH / 2;

export let trainWindowSectionStartZ = -TRAIN_COACH_INNER_HALF_LENGTH;

for (const [index, sectionEnd] of [...TRAIN_DOOR_OFFSETS_IN_COACH.map((doorZ: number) => doorZ - TRAIN_DOORWAY_HALF_WIDTH), TRAIN_COACH_INNER_HALF_LENGTH].entries()) {
  const windowCount = index === 0 || index === 3 ? 1 : 2;
  const pitch = (sectionEnd - trainWindowSectionStartZ - 0.22) / windowCount;
  for (let windowIndex = 0; windowIndex < windowCount; windowIndex++)
    TRAIN_SIDE_WINDOW_SPANS.push({
      z: (trainWindowSectionStartZ + sectionEnd) / 2 + pitch * (windowIndex + 0.5 - windowCount / 2),
      w: pitch - 0.166,
    });
  trainWindowSectionStartZ = sectionEnd + TRAIN_DOOR_WIDTH;
}

export const TRAIN_WINDOW_GLASS_DEPTH = TRAIN_COACH_HALF_WIDTH - TRAIN_COACH_INNER_HALF_WIDTH - TRAIN_SIDE_WINDOW_SHAPE.depth;

export const TRAIN_DOOR_GLASS_DEPTH = TRAIN_COACH_HALF_WIDTH - TRAIN_COACH_INNER_HALF_WIDTH - TRAIN_DOOR_WINDOW_SHAPE.depth;

/** True when (x, y) lies inside a centred rounded rectangle of the given size and corner radius. */
export function isInsideRoundedRect(x: number, y: number, width: number, height: number, cornerRadius: number): boolean {
  const outsideX = Math.max(0, Math.abs(x) - width / 2 + cornerRadius);
  const outsideY = Math.max(0, Math.abs(y) - height / 2 + cornerRadius);
  return outsideX * outsideX + outsideY * outsideY < cornerRadius * cornerRadius;
}

/** True when the coach-local point (z, y) on the side wall is window glass rather than frame. */
export function isTrainSideWindowGlass(localZ: number, localY: number): boolean {
  if (localY > 1.652 && localY < 1.707) return false;
  for (const span of TRAIN_SIDE_WINDOW_SPANS) {
    const offsetZ = localZ - span.z;
    if (isInsideRoundedRect(offsetZ, localY - TRAIN_SIDE_WINDOW_SHAPE.y, span.w, TRAIN_SIDE_WINDOW_SHAPE.h, TRAIN_SIDE_WINDOW_SHAPE.r))
      return !(Math.abs(localY - 1.711) < 0.024 && Math.abs(Math.abs(offsetZ) - span.w * 0.303) < 0.058);
  }
  return false;
}

/** Backward rake of the train's end windows, in radians. */
export const TRAIN_END_WINDOW_RAKE = 0.081;

export const TRAIN_END_WINDOW_RAKE_COS = Math.cos(TRAIN_END_WINDOW_RAKE);

export const TRAIN_END_WINDOW_RAKE_SIN = Math.sin(TRAIN_END_WINDOW_RAKE);

/**
 * Tests a ray against the raked end window of the train. Returns the glass hit, a metal hit
 * behind an already shot-out pane, `undefined` when the ray passes through beyond range, or
 * `null` when the window is not hit at all.
 */
export function traceTrainEndWindow(
  train: any,
  origin: any,
  dir: any,
  hit: any,
  maxDistance: number,
  side: number,
  checkCuts: any,
): any {
  const coach = side + 1;
  const sway = getTrainDoorRattleOffset(train.clock, train.speed, coach);
  const normal = { x: 0, y: TRAIN_END_WINDOW_RAKE_SIN, z: side * TRAIN_END_WINDOW_RAKE_COS };
  const facing = dir.y * TRAIN_END_WINDOW_RAKE_SIN + dir.z * normal.z;
  const localY = origin.y - sway.y - 1.427;
  const localZ = (origin.z - train.z) * side - (TRAIN_COACH_LENGTH + TRAIN_COACH_INNER_HALF_LENGTH + 0.269);
  if (facing >= -1e-6) return null;
  const distance = (-0.008 - localY * TRAIN_END_WINDOW_RAKE_SIN - localZ * TRAIN_END_WINDOW_RAKE_COS) / facing;
  if (distance < 0 || distance > maxDistance) return null;
  const pos = addScaledPoint3(origin, dir, distance);
  const paneX = Math.abs(pos.x - MOVING_TRAIN_TRACK_X - sway.x) - 0.532;
  const paneY = (localY + dir.y * distance + 0.008 * TRAIN_END_WINDOW_RAKE_SIN) / TRAIN_END_WINDOW_RAKE_COS;
  if (!isInsideRoundedRect(paneX, paneY, 0.943, 1.011, 0.099)) return null;
  if (checkCuts && isPointInsideTrainGlassCut(train, coach, 0, sway, pos)) {
    const wallDistance = (-0.517 - (origin.z - train.z) * side + TRAIN_COACH_LENGTH + TRAIN_COACH_INNER_HALF_LENGTH) / (dir.z * side);
    return wallDistance > maxDistance
      ? undefined
      : {
          ...hit,
          distance: wallDistance,
          pos: addScaledPoint3(origin, dir, wallDistance),
          coach: coach,
          material: 'metal',
          aperture: true,
        };
  }
  return { ...hit, distance: distance, normal: normal, pos: pos, coach: coach, material: 'glass' };
}

/**
 * Refines a ray hit on the train's bounding box into what was really struck: window glass,
 * door glass, metal, or an opening (`{ aperture: true }`) the shot passes through.
 */
export function refineTrainHullHit(
  train: any,
  origin: any,
  dir: any,
  maxDistance: number,
  hit: any,
  checkCuts: any = false,
): any {
  const hitPos = addScaledPoint3(origin, dir, hit.distance);
  const normalX = hit.normal.x;
  const baseHit = { ...hit, pos: hitPos, leaf: 0 };
  if (Math.abs(hit.normal.z) > 0.9) {
    const endHit = traceTrainEndWindow(train, origin, dir, hit, maxDistance, hit.normal.z, checkCuts);
    return endHit === undefined ? null : endHit ? { ...endHit, leaf: 0 } : baseHit;
  }
  if (Math.abs(normalX) < 0.9) return baseHit;
  const coach = Math.min(2, Math.max(0, 1 + Math.round((hitPos.z - train.z) / TRAIN_COACH_LENGTH)));
  const sway = getTrainDoorRattleOffset(train.clock, train.speed, coach);
  const localZ = hitPos.z - train.z - TRAIN_COACH_Z_OFFSETS[coach];
  const localY = hitPos.y - sway.y;
  const invDirX = 1 / Math.abs(dir.x);
  const depthToDistance = (depth: number): number => (depth - normalX * sway.x) * invDirX;
  const hitAt = (extraDistance: number, material: string, leaf = 0): any => {
    const distance = hit.distance + extraDistance;
    return distance < 0 || distance > maxDistance
      ? null
      : { ...hit, distance: distance, material: material, coach: coach, leaf: leaf, pos: addScaledPoint3(origin, dir, distance) };
  };
  const passesThroughCut = (candidate: any): any =>
    checkCuts && candidate?.material === 'glass' && isPointInsideTrainGlassCut(train, coach, candidate.leaf, sway, candidate.pos);
  const doorHit = (extraDistance: number, doorOffsetZ: number): any => {
    const leafOffset = Math.abs(doorOffsetZ) - TRAIN_DOOR_LEAF_TRAVEL * train.open;
    const isGlass = isInsideRoundedRect(
      leafOffset - TRAIN_DOOR_WIDTH / 4,
      localY + dir.y * extraDistance - TRAIN_DOOR_WINDOW_SHAPE.y,
      TRAIN_DOOR_WINDOW_SHAPE.w,
      TRAIN_DOOR_WINDOW_SHAPE.h,
      TRAIN_DOOR_WINDOW_SHAPE.r,
    );
    return hitAt(extraDistance, isGlass ? 'glass' : 'metal', Math.sign(doorOffsetZ));
  };
  const doorCenter = TRAIN_DOOR_OFFSETS_IN_COACH.find((doorZ: number) => Math.abs(localZ - doorZ) < TRAIN_DOORWAY_HALF_WIDTH);
  if (doorCenter === undefined) {
    const windowDistance = depthToDistance(TRAIN_WINDOW_GLASS_DEPTH);
    if (!isTrainSideWindowGlass(localZ, localY) || !isTrainSideWindowGlass(localZ + dir.z * windowDistance, localY + dir.y * windowDistance))
      return baseHit;
    const windowHit = hitAt(windowDistance, 'glass');
    if (!passesThroughCut(windowHit)) return windowHit;
    const doorPlaneDistance = depthToDistance(TRAIN_DOOR_GLASS_DEPTH);
    for (const doorZ of TRAIN_DOOR_OFFSETS_IN_COACH) {
      const doorOffsetZ = localZ + dir.z * doorPlaneDistance - doorZ;
      const leafOffset = Math.abs(doorOffsetZ) - TRAIN_DOOR_LEAF_TRAVEL * train.open;
      if (leafOffset < 0 || leafOffset > TRAIN_DOORWAY_HALF_WIDTH) continue;
      const leafHit = doorHit(doorPlaneDistance, doorOffsetZ);
      if (!passesThroughCut(leafHit)) return leafHit;
    }
    return { aperture: true };
  }
  const doorOffsetZ = localZ - doorCenter;
  if (Math.abs(doorOffsetZ) > 0.6705 || localY < 0.06 || localY > 2.052) return baseHit;
  const doorPlaneDistance = depthToDistance(TRAIN_DOOR_GLASS_DEPTH);
  const doorPlaneZ = doorOffsetZ + dir.z * doorPlaneDistance;
  const doorPlaneY = localY + dir.y * doorPlaneDistance;
  const leafOffset = Math.abs(doorPlaneZ) - TRAIN_DOOR_LEAF_TRAVEL * train.open;
  if (Math.abs(doorPlaneZ) > 0.664 || doorPlaneY < 0.06 || doorPlaneY > 2.052) return baseHit;
  if (leafOffset >= 0) {
    const leafHit = doorHit(doorPlaneDistance, doorPlaneZ);
    if (!passesThroughCut(leafHit)) return leafHit;
  }
  const innerDistance = depthToDistance(0.14);
  return Math.abs(doorOffsetZ + dir.z * innerDistance) > 0.663 ||
    localY + dir.y * innerDistance < 0.06 ||
    localY + dir.y * innerDistance > 2.052
    ? hitAt(leafOffset < 0 ? doorPlaneDistance : innerDistance, 'metal')
    : { aperture: true };
}
