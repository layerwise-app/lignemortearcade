import { DROPLET_TEXTURE_SIZE, generateDropletTexturePixels } from './spent-cases-spalling-renderers';

/** One projected splash (rain sheet or blood spray) waiting to be stamped onto scene parts. */
interface SurfaceSplash {
  x: number[];
  y: number[];
  span: number;
  power: number;
  phase: number;
  time: number;
}

/** Per-mesh slot in the deposit buffer, with the time each kind of deposit last landed. */
interface DepositSlot {
  index: number;
  water: number;
  blood: number;
}

/** Creates the "Water and spray" noise texture, either in the block atlas or as a mipped 2D texture. */
export function createWaterSprayTexture(gpu: any): any {
  const pixels = generateDropletTexturePixels();
  if (gpu.blocks) {
    const blockTexture = gpu.blocks.texture('Water and spray', DROPLET_TEXTURE_SIZE, 1, false);
    gpu.blocks.upload(blockTexture, 0, new Uint32Array(pixels.buffer));
    return blockTexture;
  }
  const texture = gpu.texture(
    'Water and spray',
    DROPLET_TEXTURE_SIZE,
    DROPLET_TEXTURE_SIZE,
    'rgba8unorm',
    1,
    10,
    GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  );
  gpu.q.writeTexture({ texture: texture }, pixels, { bytesPerRow: DROPLET_TEXTURE_SIZE * 4 }, [DROPLET_TEXTURE_SIZE, DROPLET_TEXTURE_SIZE]);
  gpu.generateMips(texture);
  return texture;
}

export const DEPOSIT_RECORDS_PER_PART = 3;
export const MAX_DEPOSIT_PARTS = 96;
export const DEPOSIT_FLOATS_PER_PART = DEPOSIT_RECORDS_PER_PART * 12;

/** Writes one 12-float projection record: the splash axes expressed in the part's local space. */
export function writeDepositProjection(
  data: Float32Array,
  offset: number,
  matrixElements: ArrayLike<number>,
  axisX: number[],
  axisY: number[],
  splash: SurfaceSplash,
): void {
  const span = splash.span;
  for (let column = 0; column < 4; column++) {
    const base = column * 4;
    data[offset + column] =
      (matrixElements[base] * axisX[0] + matrixElements[base + 1] * axisX[1] + matrixElements[base + 2] * axisX[2]) *
      span;
    data[offset + column + 4] =
      (matrixElements[base] * axisY[0] + matrixElements[base + 1] * axisY[1] + matrixElements[base + 2] * axisY[2]) *
      span;
  }
  data[offset + 3] += splash.phase;
  data[offset + 7] += splash.phase * 0.43;
  data[offset + 8] = splash.time;
  data[offset + 9] = splash.power;
}

/** Tracks rain and blood-spray deposits on the held weapon's parts and packs them for the GPU. */
export class SurfaceDepositTracker {
  declare data: Float32Array;
  declare parts: WeakMap<object, DepositSlot>;
  declare events: WeakSet<object>;
  declare count: number;
  declare contact: number;
  declare rainAt: number;
  declare spray: SurfaceSplash | null;
  declare rain: SurfaceSplash | null;
  declare time: number;
  declare dirty: boolean;

  constructor() {
    this.data = new Float32Array(DEPOSIT_FLOATS_PER_PART * MAX_DEPOSIT_PARTS);
    this.clear();
  }

  clear(): void {
    this.parts = new WeakMap();
    this.data.fill(0);
    this.events = new WeakSet();
    this.count = 0;
    this.contact = 0;
    this.rainAt = -99;
    this.spray = null;
    this.rain = null;
  }

  update(view: any, frame: any): void {
    const now = (this.time = view.time);
    this.dirty = false;
    this.spray = this.rain = null;
    if (!frame.handOn) return;
    if (frame.cover.exposed && now >= this.rainAt + 0.5) {
      this.rain = { x: [1, 0, 0], y: [0, 0, 1], span: 7.91, power: 1, phase: 0, time: now };
      this.rainAt = now;
    }
    const camera = view.camera;
    for (const event of view.events) {
      if ((event.type !== 'hit' && event.type !== 'hurt') || this.events.has(event)) continue;
      this.events.add(event);
      const dx = event.pos.x - camera.x;
      const dy = event.pos.y - camera.y;
      const dz = event.pos.z - camera.z;
      const distance = Math.hypot(dx, dy, dz);
      const power =
        Math.min(1, (3.94 - distance) * 0.49) * (event.type === 'hurt' ? 0.5 : event.kill ? 1 : 0.56);
      if (power < 0.06 || power < (this.spray?.power || 0)) continue;
      const bearing = Math.atan2(dx, -dz) + camera.yaw;
      const swing = Math.sin(bearing) * 0.99 + 0.22 * Math.cos(now * 7);
      const rise = 0.51 + Math.min(0.5, Math.max(-0.42, dy / Math.max(0.4, distance)));
      const swingSin = Math.sin(swing);
      const swingCos = Math.cos(swing);
      this.spray = {
        x: [swingCos, 0, swingSin],
        y: [-0.84 * swingSin * rise, 0.84, 0.84 * swingCos * rise],
        span: 7.36,
        power: power,
        time: now,
        phase: (now * 12.98) % 17,
      };
    }
    if (this.spray) this.contact = 1 - this.contact;
  }

  /** Returns the 1-based deposit slot for a mesh (0 when it carries no live deposit). */
  index(mesh: any): number {
    if (!mesh.name.includes('/') || mesh.material.transparent) return 0;
    let slot = this.parts.get(mesh);
    if (!slot) {
      if (!(this.rain || this.spray) || this.count >= MAX_DEPOSIT_PARTS) return 0;
      slot = { index: this.count++, water: -99, blood: -99 };
      this.parts.set(mesh, slot);
    }
    const offset = slot.index * DEPOSIT_FLOATS_PER_PART;
    const data = this.data;
    if (this.rain) {
      if (this.time - slot.water > 7) {
        writeDepositProjection(data, offset, mesh.matrixWorld.elements, this.rain.x, this.rain.y, this.rain);
      } else {
        data[offset + 8] = this.time;
      }
      slot.water = this.time;
      this.dirty = true;
    }
    if (this.spray) {
      writeDepositProjection(
        data,
        offset + 12 * (this.contact + 1),
        mesh.matrixWorld.elements,
        this.spray.x,
        this.spray.y,
        this.spray,
      );
      slot.blood = this.time;
      this.dirty = true;
    }
    return this.time - slot.water > 7 && this.time - slot.blood > 32 ? 0 : slot.index + 1;
  }

  upload(gpu: any, buffer: GPUBuffer): void {
    if (this.dirty) gpu.q.writeBuffer(buffer, 0, this.data, 0, this.count * DEPOSIT_FLOATS_PER_PART);
  }
}
