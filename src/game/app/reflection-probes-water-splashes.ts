import { zombieFootfallIndex } from '../core/zombie-rig-body-pose';
import { resolveFootstepSurface } from '../core/train-glass-station-fire';

/** World positions [x, y, z] of the baked reflection probes. */
export const REFLECTION_PROBE_POSITIONS: number[][] = [];

/** Adds a row of probes spaced 6 m apart along z. */
export const addReflectionProbeRow = (x: number, y: number, firstZ: number, count: number): void => {
  for (let i = 0; i < count; i++) REFLECTION_PROBE_POSITIONS.push([x, y, firstZ + 6 * i]);
};
addReflectionProbeRow(-6.07, 1.54, -27, 10);
addReflectionProbeRow(6.07, 1.54, -27, 10);
addReflectionProbeRow(-17.23, 3.46, -15, 6);
addReflectionProbeRow(12.035, 1.42, -6, 3);
REFLECTION_PROBE_POSITIONS.push([-11.58, 2.426, -17], [-11.58, 2.426, 17]);
addReflectionProbeRow(-0.297, 0.483, -49.5, 4);
addReflectionProbeRow(-1.91, 1.228, -4, 3);
addReflectionProbeRow(1.806, 0.721, 14, 3);

/** Edge length in pixels of one probe image. */
export const REFLECTION_PROBE_SIZE = 384;

/** Lighting states each probe was baked in (one folder of images per state). */
export const REFLECTION_PROBE_STATES = ['radiance', 'reserve', 'blackout'];

/** Loads every probe image into one texture array, six downloads at a time. */
export async function loadReflectionProbeArray(gpu: any): Promise<any> {
  const probeCount = REFLECTION_PROBE_POSITIONS.length;
  const size = REFLECTION_PROBE_SIZE;
  const layerCount = probeCount * REFLECTION_PROBE_STATES.length;
  const label = 'Specular radiance and distance';
  const texture = gpu.blocks
    ? gpu.blocks.texture(label, size, layerCount, false)
    : gpu.texture(
        label,
        size,
        size,
        'rgba8unorm',
        layerCount,
        9,
        GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      );
  const pendingLayers = Array.from({ length: layerCount }, (_unused, layer) => layer);
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      while (pendingLayers.length) {
        const layer = pendingLayers.pop() as number;
        const state = REFLECTION_PROBE_STATES[Math.floor(layer / probeCount)];
        const bitmap = await gpu.bitmap('transport/' + state + '/' + (layer % probeCount) + '.webp');
        if (gpu.blocks) gpu.blocks.upload(texture, layer, bitmap);
        else
          gpu.q.copyExternalImageToTexture({ source: bitmap }, { texture: texture, origin: [0, 0, layer] }, [size, size]);
        bitmap.close();
      }
    }),
  );
  if (!gpu.blocks) gpu.generateMips(texture);
  return texture;
}

/** A splash to be turned into particles this frame. */
interface WaterSplash {
  pos: { x: number; y: number; z: number };
  strength: number;
  vx: number;
  vz: number;
}

/**
 * Finds what disturbed standing water this tick (infected footsteps, impacts,
 * landings, blasts, dropped objects) and keeps a short list of recent ripples.
 */
export class WaterSplashTracker {
  tracks = new WeakMap<any, any>();
  splashes: WaterSplash[] = [];
  declare last: any;

  collect(state: any, eye: any, ripples: any[], fullDetail: any, waterShots: any = fullDetail): void {
    const { splashes, tracks } = this;
    splashes.length = 0;
    while (ripples.length && state.time - ripples[0].time > 1.3) ripples.shift();
    if (this.last === state.events) return;
    this.last = state.events;
    if (!fullDetail && !waterShots) return;
    const addRipple = (ripple: any) => {
      if (ripples.length === 8) ripples.shift();
      ripples.push(ripple);
    };
    if (fullDetail)
      for (const enemy of state.enemies) {
        if (
          enemy.death >= 0 ||
          enemy.entry ||
          enemy.tilt ||
          enemy.airborne ||
          enemy.speed < 0.26 ||
          eye.distanceToSquared(enemy) > 144
        )
          continue;
        const stride = zombieFootfallIndex(enemy);
        const previousStride = tracks.get(enemy);
        tracks.set(enemy, stride);
        if (stride === previousStride || previousStride == null) continue;
        const side = stride % 2 ? -0.13 : 0.13;
        const reach = enemy.crawl > 0.5 ? 0.326 : enemy.speed * 0.072;
        const cosYaw = Math.cos(enemy.yaw);
        const sinYaw = Math.sin(enemy.yaw);
        const footX = enemy.x + side * cosYaw + reach * sinYaw;
        const footZ = enemy.z - side * sinYaw + reach * cosYaw;
        if (state.nav.material(footX, footZ) !== 'water') continue;
        const ground = state.nav.ground(footX, footZ);
        if (Math.abs(ground - enemy.y) > 0.2) continue;
        const foot = { x: footX, y: ground, z: footZ };
        addRipple({ time: state.time, pos: foot });
        splashes.push({ pos: foot, strength: Math.min(1, enemy.speed * 0.26 + 0.17), vx: enemy.vx, vz: enemy.vz });
      }
    for (const event of state.events) {
      const { type, normal, pos } = event;
      const floorImpact = type === 'impact' && normal?.y > 0.68;
      const hardClatter = type === 'clatter' && event.energy > 0.33;
      const waterShot =
        floorImpact && event.material === 'water' && !event.window && !event.movingTrain && !event.hazard;
      if (
        (!fullDetail && !waterShot) ||
        !pos ||
        eye.distanceToSquared(pos) > (waterShot ? 784 : 196) ||
        (!floorImpact && !hardClatter && type !== 'step' && type !== 'land' && type !== 'detonate') ||
        ((floorImpact || hardClatter) &&
          ripples.some(
            (ripple) =>
              ripple.time === event.time &&
              ripple.type === type &&
              (pos.x - ripple.pos.x) ** 2 + (pos.z - ripple.pos.z) ** 2 < 0.036,
          ))
      )
        continue;
      const inWater = resolveFootstepSurface(state, event) === 'water' || state.nav.material(pos.x, pos.z) === 'water';
      if (!(hardClatter && !inWater)) {
        if (waterShot || (inWater && Math.abs(pos.y - state.nav.ground(pos.x, pos.z)) < (hardClatter ? 0.18 : 0.34))) {
          const strength = hardClatter
            ? event.energy * 0.54
            : floorImpact
              ? 1.28
              : type === 'detonate'
                ? 2
                : type === 'land'
                  ? 1.62
                  : Math.min(1.24, 0.29 + event.strength);
          const dir = event.dir;
          splashes.push({ pos: pos, strength: strength, vx: dir ? dir.x * 5 : 0, vz: dir ? dir.z * 5 : 0 });
        }
        addRipple(event);
      }
    }
  }
}

/** Colour of splash droplets. */
export const SPLASH_DROPLET_COLOR = [0.358, 0.467, 0.54];
/** Colour of the mist puff of a strong splash. */
export const SPLASH_MIST_COLOR = [0.186, 0.242, 0.274];

/** Emits droplet particles for up to 12 splashes. */
export function emitWaterSplashParticles(particles: any, splashes: WaterSplash[]): void {
  for (let i = 0; i < Math.min(12, splashes.length); i++) {
    const { pos, strength, vx, vz } = splashes[i];
    for (let drop = 0; drop < 4 + 17 * strength; drop++) {
      const angle = 2.4 * drop + particles.rand();
      const cosAngle = Math.cos(angle);
      const sinAngle = Math.sin(angle);
      const radius = particles.rand() * 0.08 + 0.013;
      const origin = { x: pos.x + radius * cosAngle, y: pos.y + 0.027, z: pos.z + radius * sinAngle };
      const outward = (0.37 + particles.rand() * 0.86) * strength;
      particles.emit(
        origin,
        15,
        SPLASH_DROPLET_COLOR,
        0.388 + 0.397 * particles.rand(),
        0.0016 + particles.rand() ** 2 * 0.0062,
        0.142 + 0.168 * strength,
        outward * cosAngle + vx * 0.154,
        (0.73 + particles.rand() * 1.75) * strength,
        sinAngle * outward + vz * 0.154,
        9.81,
        0.87,
      );
    }
    if (strength > 0.75)
      particles.emit(pos, 0, SPLASH_MIST_COLOR, 0.44, 0.13 * strength, 0.227, 0.103 * vx, 1.24 * strength, 0.103 * vz, 3.21, 1.674);
  }
}
