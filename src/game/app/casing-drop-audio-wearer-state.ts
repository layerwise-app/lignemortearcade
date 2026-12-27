import { addScaledPoint3, createSimRandom } from '../core/sim-math-box-colliders';
import { STATION_PARKED_COACHES } from '../core/station-layout-collision';

/** Ejected casing per weapon: [sideways speed, upward speed, forward speed, playback pitch]. */
export const CASING_EJECTION_PROFILES: Record<string, number[]> = {
    carbine: [2.37, 1.65, -0.04, 0.83],
    marksman: [2.88, 1.87, 0, 0.73],
    smg: [2.35, 1.67, 0.62, 0.96],
    shotgun: [1.96, 1.27, -0.09, 1.02],
};
export const CASING_GRAVITY = 9.81;

/** Predicts where and when an ejected casing lands, and on what surface. */
export function predictCasingLanding(game: any, weaponName: string, random: () => number): any {
  const { camera: camera, player: player, nav: nav } = game;
  const yaw = camera.yaw || 0;
  const pitch = camera.pitch || 0;
  const roll = camera.roll || 0;
  const sinYaw = Math.sin(yaw);
  const cosYaw = Math.cos(yaw);
  const sinPitch = Math.sin(pitch);
  const cosPitch = Math.cos(pitch);
  const sinRoll = Math.sin(roll);
  const cosRoll = Math.cos(roll);
  function viewToWorld(right: number, up: number, forward: number): { x: number; y: number; z: number } {
    const rolledRight = right * cosRoll - up * sinRoll;
    const rolledUp = up * cosRoll + right * sinRoll;
    const pitchedForward = forward * cosPitch + rolledUp * sinPitch;
    return {
      x: rolledRight * cosYaw + pitchedForward * sinYaw,
      y: rolledUp * cosPitch - forward * sinPitch,
      z: pitchedForward * cosYaw - rolledRight * sinYaw,
    };
  }
  const aim = player?.ads ?? game.weapon?.ads ?? 0;
  const portOffset = viewToWorld(0.105 - 0.083 * aim, -0.128 + 0.066 * aim, -0.27 + 0.04 * aim);
  const origin = addScaledPoint3(camera, portOffset, 1);
  const [sideSpeed, upSpeed, forwardSpeed] = CASING_EJECTION_PROFILES[weaponName];
  const velocity = viewToWorld(
    sideSpeed + (random() - 0.5) * 0.46,
    upSpeed + (random() - 0.5) * 0.41,
    forwardSpeed + (random() - 0.5) * 0.32,
  );
  velocity.x += 0.57 * (player?.vx || 0);
  velocity.y += 0.45 * (player?.vy || 0);
  velocity.z += 0.57 * (player?.vz || 0);
  const casingRadius = weaponName === 'shotgun' ? 0.022 : 0.013;
  function groundHeight(point: any): number {
    const ground = nav?.ground?.(point.x, point.z);
    return Number.isFinite(ground) ? ground : player?.grounded ? (player.y ?? 0) : 0;
  }
  function timeToHeight(floorY: number): number {
    const drop = Math.max(0, origin.y - floorY - casingRadius);
    return (velocity.y + Math.sqrt(velocity.y * velocity.y + 2 * CASING_GRAVITY * drop)) / CASING_GRAVITY;
  }
  function positionAt(flightTime: number): any {
    const point = addScaledPoint3(origin, velocity, flightTime);
    point.y -= 0.5 * CASING_GRAVITY * flightTime * flightTime;
    return point;
  }
  const firstLanding = positionAt(timeToHeight(groundHeight(origin)));
  const landingTime = timeToHeight(groundHeight(firstLanding));
  let segmentStart = origin;
  let segmentStartTime = 0;
  for (const segmentEndTime of [landingTime * 0.46, landingTime + 0.04]) {
    const segmentEnd = positionAt(segmentEndTime);
    const deltaX = segmentEnd.x - segmentStart.x;
    const deltaY = segmentEnd.y - segmentStart.y;
    const deltaZ = segmentEnd.z - segmentStart.z;
    const segmentLength = Math.hypot(deltaX, deltaY, deltaZ);
    if (!segmentLength) continue;
    const direction = { x: deltaX / segmentLength, y: deltaY / segmentLength, z: deltaZ / segmentLength };
    const hit = game.trace
      ? game.trace(segmentStart, direction, segmentLength)
      : game.raycast
        ? game.raycast(segmentStart, direction, segmentLength)
        : nav?.trace?.(segmentStart, direction, segmentLength);
    const hitDistance: any =
      hit?.distance ??
      (hit?.pos && Math.hypot(hit.pos.x - segmentStart.x, hit.pos.y - segmentStart.y, hit.pos.z - segmentStart.z));
    if (hitDistance >= 0 && hitDistance <= segmentLength) {
      const hitTime = segmentStartTime + ((segmentEndTime - segmentStartTime) * hitDistance) / segmentLength;
      const hitY = hit.pos?.y ?? segmentStart.y + direction.y * hitDistance;
      const hitsFloor = (hit.normal?.y ?? 1) > 0.55 && direction.y < 0;
      const flight = hitsFloor ? timeToHeight(hitY) : hitTime;
      const restPosition = positionAt(flight);
      const navMaterial = nav?.material?.(restPosition.x, restPosition.z);
      const inPuddle = hitsFloor && navMaterial === 'water' && Math.abs(hitY) < 0.09;
      return {
        pos: restPosition,
        flight: flight,
        material: inPuddle ? navMaterial : hit.response || hit.material || navMaterial,
      };
    }
    segmentStart = segmentEnd;
    segmentStartTime = segmentEndTime;
  }
  const restPosition = positionAt(landingTime);
  return { pos: restPosition, flight: landingTime, material: nav?.material?.(restPosition.x, restPosition.z) };
}

/** Schedules the sound of a spent casing (or shotgun hull) hitting the floor after a shot. */
export function scheduleCasingDropSound(mixer: any, shot: any, time: number): void {
  const weaponName = CASING_EJECTION_PROFILES[shot.weapon] ? shot.weapon : 'carbine';
  const random = createSimRandom(32392 ^ Math.round((shot.time || 0) * 120));
  const { pos: landingPosition, flight: flight, material: material } = predictCasingLanding(mixer.game, weaponName, random);
  const isShotgun = weaponName === 'shotgun';
  const softSurface = material === 'water' || material === 'gravel' || material === 'rubble' || material === 'soft';
  const landingTime = time + flight;
  const fullCasing = !isShotgun && !softSurface && landingTime >= (mixer.nextCasing || 0);
  if (fullCasing) mixer.nextCasing = landingTime + 0.4;
  const surfaceGain = material === 'water' ? 0.28 : softSurface ? 0.5 : material === 'wood' ? 0.75 : 1;
  const ringTime = material === 'metal' || material === 'tile' ? 0.5 : 0.36;
  mixer.defer(
    isShotgun ? 'hull' : fullCasing ? 'casing' : 'brass',
    (isShotgun ? 0.165 : fullCasing ? 0.15 : 0.064) * surfaceGain,
    {
      at: landingTime,
      pos: landingPosition,
      sight: false,
      channel: 'weapons',
      speed: CASING_EJECTION_PROFILES[weaponName][3] + 0.1 * (random() - 0.5),
      slice: !isShotgun && !fullCasing ? [0, 4] : undefined,
      shape: softSurface
        ? [1, 0.028, 0.102, 0]
        : fullCasing || isShotgun
          ? [1, 0.103, ringTime, 0]
          : [1, 0.046, 0.176, 0],
    },
  );
}

/** The parked rail car whose doors are open (walkable interior, used for footstep sounds). */
export const OPEN_PARKED_RAIL_CAR: any = STATION_PARKED_COACHES.find((car: any) => car.open);

/** Plays a player-channel gear sound. */
export function playPlayerGearSound(
  mixer: any,
  soundName: string,
  level: number,
  time: number,
  pan: number,
  speed: number,
  bus: string = 'gear',
): any {
  return mixer.play(soundName, level, { at: time, pan: pan, speed: speed, bus: bus, channel: 'player' });
}

/** Returns the per-player foley state (breath, footsteps, gear), rebuilding it when the gait object changes. */
export function ensureWearerFoleyState(mixer: any, player: any): any {
  const gait = player?.gait;
  if (!mixer.wearer || mixer.wearer.gait !== gait)
    mixer.wearer = {
      gait: gait,
      phase: gait?.exhale,
      side: gait?.stepSide || 1,
      aiming: player?.ads > 0.18,
      braced: player?.shoulder?.value > 0.33,
      running: player?.sprint > 0.38,
      bending: false,
      shifting: false,
      lastContact: -Infinity,
      wetLeft: 0,
      wetRight: 0,
      floor: null,
      scuffUntil: 0,
      vx: 0,
      vz: 0,
      landing: -Infinity,
      gearUntil: 0,
      slingUntil: 0,
      voiceUntil: 0,
      nextEffort: 0,
      nextBeat: 0,
    };
  return mixer.wearer;
}
