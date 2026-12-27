import { Vector3 } from 'three';
import framePreludeShader from '../shaders/frame-prelude.wgsl?raw';
import fireVolumeShader from '../shaders/fire-volume.wgsl?raw';
import particlesShader from '../shaders/particles.wgsl?raw';
import { HDR_COLOR_FORMAT } from './webgpu-device-toolkit';
import { describeTrainGlassHit, getHitImpactSurface } from '../core/train-glass-station-fire';
import { emitEventParticles } from './impact-particle-bursts';
import { emitRailLineEffects } from './line-hazard-particle-emitters';
import { emitWaterSplashParticles } from './reflection-probes-water-splashes';

interface StreamPoint {
  x: number;
  y: number;
  z: number;
}

type StreamColor = number[];

interface PooledParticle extends StreamPoint {
  live: boolean;
  vx: number;
  vy: number;
  vz: number;
  kind: number;
  radius: number;
  color: StreamColor;
  energy: number;
  life: number;
  t: number;
  g: number;
  drag: number;
  seed: number;
}

interface RainDrop extends StreamPoint {
  rad: number;
  light: number;
  fast: boolean;
  speed: number;
}

interface SmokePuff {
  o: any;
  x: number;
  z: number;
  s: number;
  air: number;
  time: number;
  n: number;
}

interface ImpactScar {
  p: StreamPoint;
  x: Vector3;
  y: Vector3;
  color: StreamColor;
  seed: number;
}

export const PARTICLE_STREAM_CAPACITY = 6144;
export const { min: streamMin, max: streamMax, sin: streamSin, cos: streamCos, abs: streamAbs, exp: streamExp, sqrt: streamSqrt } = Math;
export const STREAM_TAU = Math.PI * 2;
export const streamClamp01 = (value: number): number => streamMax(0, streamMin(1, value));
export const offsetPointAlong = (origin: StreamPoint, direction: StreamPoint, distance: number): StreamPoint => ({
  x: origin.x + direction.x * distance,
  y: origin.y + direction.y * distance,
  z: origin.z + direction.z * distance,
});
export const tripleToPoint = (triple: ArrayLike<number>): StreamPoint => ({ x: triple[0], y: triple[1], z: triple[2] });
export const streamDistanceSq = (a: StreamPoint, b: StreamPoint): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
export const BLOOD_COLOR = [0.134, 0.0032, 0.0027];
export const FLAME_COLOR = [1, 0.243, 0.021];
export const HOT_SPARK_COLOR = [12, 3, 0.274];
export const SIGNAL_FLARE_COLOR = [5, 0.235, 0.047];
export const MASONRY_DUST_COLOR_IMPACT_ATMOSPHERE = [0.273, 0.246, 0.191];
export const PALE_GLASS_SMOKE_COLOR = [0.382, 0.49, 0.59];
export const WOOD_SPLINTER_DARK_COLOR = [0.116, 0.051, 0.019];
export const WOOD_SPLINTER_LIGHT_COLOR = [0.316, 0.171, 0.066];
export const SOFT_SURFACE_DEBRIS_COLORS: Record<string, StreamColor> = {
  film: [0.024, 0.028, 0.03],
  hide: [0.152, 0.089, 0.056],
  rubber: [0.026, 0.025, 0.023],
  card: [0.298, 0.164, 0.073],
  plastic: [0.104, 0.126, 0.118],
  sacking: [0.443, 0.41, 0.353],
};
export const PARTICLE_PREMULTIPLIED_BLEND = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
};

/**
 * CPU particle system for impacts, blood, muzzle flashes, station fires, rain and
 * smoke. Every frame it fills a storage buffer of 16-float quads drawn in one call.
 */
export class ImpactAtmosphereParticles {
  declare gpu: any;
  declare frame: any;
  declare data: Float32Array;
  declare stream: GPUBuffer;
  declare layout: GPUBindGroupLayout;
  declare field: GPUTexture;
  declare flowSampler: GPUSampler;
  declare marks: any[];
  declare right: Vector3;
  declare up: Vector3;
  declare eye: Vector3;
  declare point: Vector3;
  declare lateral: Vector3;
  declare along: Vector3;
  declare muzzle: Vector3;
  declare front: Vector3;
  declare pool: PooledParticle[];
  declare pipe: GPURenderPipeline;
  declare mist: any;
  declare bind: GPUBindGroup;
  declare seed: number;
  declare clock: number;
  declare index: number;
  declare count: number;
  declare shot: number;
  declare seen: WeakSet<object>;
  declare lastSpray: { p: StreamPoint; time: number } | null;
  declare lastImpact: { time: number; dir: any; pos: StreamPoint; surface: string } | null;
  declare scars: ImpactScar[];
  declare fall: RainDrop[];
  declare smoke: SmokePuff[];
  declare blastSeed: number;
  declare pump: boolean;
  declare power: number;
  declare spark?: (position: any) => void;
  declare fixture?: (position: any, kind: string) => void;

  constructor(gpu: any, frame: any) {
    this.gpu = gpu;
    this.frame = frame;
    this.data = new Float32Array(PARTICLE_STREAM_CAPACITY * 16);
    this.stream = gpu.createBuffer('Impact and atmosphere stream', GPUBufferUsage.STORAGE, this.data);
    this.layout = gpu.layout('storage', 'eyeDepth', 'texture:3d', 'linear', 'texture:3d');
    const noise = new Uint8Array(64 ** 3 * 4);
    let state = 3187;
    for (let i = 0; i < noise.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) | 0;
      noise[i] = state >>> 24;
    }
    this.field = gpu.texture(
      'Combustion field',
      64,
      64,
      'rgba8unorm',
      64,
      1,
      GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
      '3d',
    );
    gpu.q.writeTexture({ texture: this.field }, noise, { bytesPerRow: 256, rowsPerImage: 64 }, [64, 64, 64]);
    this.flowSampler = gpu.device.createSampler({
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      addressModeW: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
    });
    this.marks = frame.scene.marks.map((mark: any) => ({
      kind: mark.kind,
      ...tripleToPoint(mark.p),
      data: mark.data,
      fire: mark.kind === 'fire' ? frame.flames.list.find((flame: any) => flame.mark === mark) : null,
    }));
    this.right = new Vector3();
    this.up = new Vector3();
    this.eye = new Vector3();
    this.point = new Vector3();
    this.lateral = new Vector3();
    this.along = new Vector3();
    this.muzzle = new Vector3();
    this.pool = Array.from({ length: 1968 }, () => ({ live: false }) as PooledParticle);
    this.reset();
  }

  async setup(): Promise<void> {
    const gpu = this.gpu;
    const shaderModule = await gpu.module('Particulates', framePreludeShader + fireVolumeShader + particlesShader);
    this.pipe = await gpu.pipeline(
      'Soot and sparks',
      shaderModule,
      [this.frame.layout, this.layout],
      'particle',
      'particulate',
      [HDR_COLOR_FORMAT],
      { blend: PARTICLE_PREMULTIPLIED_BLEND, writeMask: [7] },
    );
  }

  resize(depthView: any, _unused?: any, mist: any = this.mist): void {
    this.mist = mist;
    this.bind = this.gpu.bind(this.layout, this.stream, depthView, this.field, this.flowSampler, mist);
  }

  reset(): void {
    this.seed = 61836;
    this.clock = this.index = this.count = 0;
    this.shot = 10;
    this.seen = new WeakSet();
    this.lastSpray = null;
    this.lastImpact = null;
    this.scars = [];
    for (const particle of this.pool) particle.live = false;
    const rand = (): number => this.rand();
    this.fall = [];
    this.smoke = [];
    for (const mark of this.marks) {
      mark.spark = 1.5 + this.rand() * 5;
      if (mark.kind === 'sparks' && mark.z > 10 && mark.x < -4) mark.spark = 0.843;
      mark.timer = 0;
      if (mark.kind === 'rain')
        for (let drop = 0; drop < 305; drop++)
          this.fall.push({
            x: mark.x + (rand() - 0.5) * mark.data[0],
            y: 6 * rand(),
            z: mark.z + (rand() - 0.5) * mark.data[1],
            rad: 0.003 + rand() * 0.009,
            light: rand() ** 3,
            fast: drop < 62,
            speed: 0.83 + rand() * 0.43,
          });
      if (mark.kind === 'mist' || mark.kind === 'fire' || mark.kind === 'flare')
        for (let puff = 0; puff < (mark.kind === 'fire' ? 17 : 8); puff++)
          this.smoke.push({
            o: mark,
            x: rand() - 0.5,
            z: rand() - 0.5,
            s: rand(),
            air: rand() * 0.13,
            time: rand(),
            n: rand() * 97,
          });
    }
  }

  /** Deterministic LCG, uniform in [0, 1). */
  rand(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) | 0;
    return (this.seed >>> 0) / 4294967296;
  }

  /** Appends one quad (centre, kind, two half-axes, colour, intensity) to the frame's stream. */
  push(
    position: StreamPoint,
    kind: number,
    axisAx: number,
    axisAy: number,
    axisAz: number,
    axisBx: number,
    axisBy: number,
    axisBz: number,
    color: StreamColor,
    intensity: number,
    phase: number = 0,
    variant: number = 0,
  ): void {
    if (this.count >= PARTICLE_STREAM_CAPACITY || intensity < 5e-4) return;
    const offset = 16 * this.count++;
    const data = this.data;
    data[offset] = position.x;
    data[offset + 1] = position.y;
    data[offset + 2] = position.z;
    data[offset + 3] = kind;
    data[offset + 4] = axisAx;
    data[offset + 5] = axisAy;
    data[offset + 6] = axisAz;
    data[offset + 7] = phase;
    data[offset + 8] = axisBx;
    data[offset + 9] = axisBy;
    data[offset + 10] = axisBz;
    data[offset + 11] = variant;
    data[offset + 12] = color[0];
    data[offset + 13] = color[1];
    data[offset + 14] = color[2];
    data[offset + 15] = intensity;
  }

  /** Camera-facing quad, optionally rolled around the view axis. */
  billboard(
    position: StreamPoint,
    kind: number,
    halfWidth: number,
    halfHeight: number,
    color: StreamColor,
    intensity: number,
    phase: number = 0,
    variant: number = 0,
    roll: number = 0,
  ): void {
    const up = this.up;
    const right = this.right;
    const cosRoll = streamCos(roll);
    const sinRoll = streamSin(roll);
    this.push(
      position,
      kind,
      (cosRoll * right.x + sinRoll * up.x) * halfWidth,
      (cosRoll * right.y + sinRoll * up.y) * halfWidth,
      (cosRoll * right.z + sinRoll * up.z) * halfWidth,
      (cosRoll * up.x - sinRoll * right.x) * halfHeight,
      (cosRoll * up.y - sinRoll * right.y) * halfHeight,
      (cosRoll * up.z - sinRoll * right.z) * halfHeight,
      color,
      intensity,
      phase,
      variant,
    );
  }

  /** Streak quad stretched along `direction` and turned towards the eye. */
  line(
    position: StreamPoint,
    direction: StreamPoint,
    halfWidth: number,
    lengthScale: number,
    color: StreamColor,
    intensity: number,
  ): void {
    const across = this.lateral
      .subVectors(this.eye, position as Vector3)
      .cross(direction as Vector3)
      .normalize()
      .multiplyScalar(halfWidth);
    this.push(
      position,
      1,
      across.x,
      across.y,
      across.z,
      direction.x * lengthScale,
      direction.y * lengthScale,
      direction.z * lengthScale,
      color,
      intensity,
    );
  }

  /** Recycles the next pooled particle and launches it. */
  emit(
    position: StreamPoint,
    kind: number,
    color: StreamColor,
    energy: number,
    radius: number,
    life: number,
    vx: number,
    vy: number,
    vz: number,
    gravity: number = 0,
    drag: number = 0,
  ): PooledParticle {
    const particle = this.pool[this.index++ % this.pool.length];
    particle.x = position.x;
    particle.y = position.y;
    particle.z = position.z;
    particle.vx = vx;
    particle.vy = vy;
    particle.vz = vz;
    particle.kind = kind;
    particle.radius = radius;
    particle.color = color;
    particle.energy = energy;
    particle.life = life;
    particle.live = true;
    particle.t = 0;
    particle.g = gravity;
    particle.drag = drag;
    particle.seed = this.rand() * 57;
    return particle;
  }

  /** Radial burst of hot spark streaks. */
  shower(position: StreamPoint, amount: number, strength: number, flat: boolean = false): void {
    for (let i = 0; i < amount; i++) {
      const angle = this.rand() * STREAM_TAU;
      const speed = strength * (0.2 + this.rand() ** 2 * 1.24);
      this.emit(
        position,
        1,
        HOT_SPARK_COLOR,
        0.7 + this.rand() * 1.42,
        (0.005 + 0.014 * this.rand()) * streamMin(strength, 1),
        flat ? 0.121 + this.rand() * 0.525 : 0.127 + this.rand() * 0.411,
        streamCos(angle) * speed,
        speed * (flat ? 0.514 : 1.75) * this.rand(),
        streamSin(angle) * speed,
        10,
        1.15,
      );
    }
  }

  /** Bullet striking the world: debris by surface type, dust puff, and a lasting scar decal. */
  impact(event: any, muffled: any, trace: any, railLine: any): void {
    if (describeTrainGlassHit(event, railLine).spent) return;
    const surface: string = trace?.finish?.(event) ?? getHitImpactSurface(event);
    const { dir, normal, pos } = event;
    if (surface === 'water' && normal.y > 0.68 && !event.window && !event.movingTrain && !event.hazard) return;
    const isMetal = surface === 'metal';
    const isGlass = surface === 'glass';
    const isTile = surface === 'tile';
    const isShotgun = event.weapon === 'shotgun';
    const origin = offsetPointAlong(pos, normal, 0.004);
    const previous = this.lastImpact;
    const repeated: any =
      previous &&
      event.time === previous.time &&
      previous.surface === surface &&
      streamDistanceSq(pos, previous.pos) < 0.0324 &&
      (event.dir === previous.dir || isShotgun);
    this.lastImpact = { time: event.time, dir: dir, pos: pos, surface: surface };
    const scale = (isShotgun ? 0.76 : 1) * (muffled ? 0.42 : 1) * (repeated ? 0.56 : 1);
    const rand = (): number => this.rand();
    if (surface === 'soft' || SOFT_SURFACE_DEBRIS_COLORS[surface]) {
      const softColor = SOFT_SURFACE_DEBRIS_COLORS[surface] || MASONRY_DUST_COLOR_IMPACT_ATMOSPHERE;
      const bounce = event.exit ? 0 : 0.28 - 1.42 * (dir.x * normal.x + dir.y * normal.y + dir.z * normal.z);
      for (let i = 0; i < Math.ceil(5 * scale); i++)
        this.emit(
          origin,
          2,
          softColor,
          0.62,
          (0.004 + rand() * 0.009) * scale,
          0.11 + rand() * 0.23,
          (dir.x + normal.x * bounce + rand() - 0.5) * scale,
          (dir.y + normal.y * bounce + rand()) * scale,
          (dir.z + normal.z * bounce + rand() - 0.5) * scale,
          9.81,
          1.2,
        );
      if (!repeated)
        this.emit(
          origin,
          0,
          softColor,
          surface === 'sacking' ? 0.73 : 0.24,
          (surface === 'sacking' ? 0.21 : 0.105) * scale,
          surface === 'sacking' ? 0.62 : 0.21,
          normal.x * 0.63,
          normal.y * 0.63,
          normal.z * 0.63,
          -0.156,
          3.8,
        );
      return;
    }
    const leavesScar = !trace?.visit && !event.window && !event.movingTrain && !event.hazard;
    if (leavesScar && this.scars.length === 184) this.scars.shift();
    const scarSize = scale * (0.038 + rand() * 0.013) * (isTile || isGlass ? 1.57 : 1);
    const tangent = this.lateral
      .set(streamAbs(normal.y) > 0.9 ? 1 : 0, streamAbs(normal.y) > 0.9 ? 0 : 1, 0)
      .cross(normal)
      .normalize()
      .applyAxisAngle(normal, rand() * STREAM_TAU)
      .multiplyScalar(scarSize);
    const bitangent = this.along.crossVectors(normal, tangent);
    if (leavesScar)
      this.scars.push({
        p: offsetPointAlong(pos, normal, 0.0013),
        x: tangent.clone(),
        y: bitangent.clone(),
        color: isMetal ? [0.198, 0.161, 0.114] : isGlass ? [0.135, 0.19, 0.207] : [0.121, 0.105, 0.085],
        seed: rand() * 81,
      });
    const debrisCount = Math.floor((isMetal ? 22 : 14) * scale * (repeated ? 0.51 : 1));
    const incidence = event.exit ? 0 : dir.x * normal.x + dir.y * normal.y + dir.z * normal.z;
    for (let i = 0; i < debrisCount; i++) {
      const speed = (0.71 + rand() ** 2 * 8.15) * scale;
      const vx = (dir.x - normal.x * (1.46 * incidence - 0.19) + rand() - 0.5) * speed;
      const vy = (dir.y - normal.y * (1.46 * incidence - 0.19) + rand() - 0.34) * speed;
      const vz = (dir.z - normal.z * (1.46 * incidence - 0.19) + rand() - 0.5) * speed;
      if (isMetal || (i < 2 && surface !== 'wood' && !isGlass))
        this.emit(
          origin,
          1,
          HOT_SPARK_COLOR,
          (0.42 + rand()) * (muffled ? 0.27 : 1),
          (0.005 + rand() * 0.017) * scale,
          (0.065 + rand() * 0.31) * (muffled ? 0.64 : 1),
          vx,
          vy,
          vz,
          9.81,
          1.28,
        );
      else if (surface === 'wood')
        this.emit(
          origin,
          17,
          i % 3 ? WOOD_SPLINTER_DARK_COLOR : WOOD_SPLINTER_LIGHT_COLOR,
          0.97,
          (0.011 + rand() * 0.027) * scale,
          0.14 + rand() * 0.38,
          vx * 0.71,
          vy * 0.67,
          vz * 0.71,
          9.81,
          1.14,
        );
      else
        this.emit(
          origin,
          2,
          isGlass ? PALE_GLASS_SMOKE_COLOR : MASONRY_DUST_COLOR_IMPACT_ATMOSPHERE,
          0.96,
          (0.003 + rand() ** 2 * 0.026) * scale,
          0.11 + rand() * 0.65,
          vx * 0.54,
          vy * 0.62,
          vz * 0.54,
          9.81,
          1.2,
        );
    }
    if (!repeated) {
      if (isGlass) {
        for (let i = 0; i < 2; i++)
          this.emit(
            origin,
            0,
            PALE_GLASS_SMOKE_COLOR,
            0.18,
            (0.052 + rand() * 0.127) * scale,
            0.125 + rand() * 0.18,
            normal.x * 0.82 + rand() - 0.5,
            normal.y * 0.82 + rand() - 0.21,
            normal.z * 0.82 + rand() - 0.5,
            0.82,
            2.1,
          );
        return;
      }
      for (let i = 0; i < (isMetal ? 3 : 4); i++)
        this.emit(
          origin,
          0,
          MASONRY_DUST_COLOR_IMPACT_ATMOSPHERE,
          isMetal ? 0.24 : surface === 'wood' ? 0.38 : 0.62,
          (0.087 + rand() * (isMetal ? 0.195 : 0.241)) * scale,
          0.31 + rand() * 0.65,
          normal.x * 1.21 + rand() - 0.5,
          normal.y * 1.26 + rand(),
          normal.z * 1.21 + rand() - 0.5,
          -0.156,
          3.8,
        );
      if (isMetal) this.emit(origin, 6, FLAME_COLOR, muffled ? 0.14 : 1.23, muffled ? 0.18 : 0.43, 0.062, 0, 0, 0);
    }
  }

  /** Bullet striking a body: blood mist puffs and droplets. */
  hit(event: any): void {
    const { dir, pos, kill, head } = event;
    const weaponScale =
      (event.weapon === 'shotgun'
        ? 1.43
        : event.weapon === 'marksman'
          ? 1.35
          : event.weapon === 'smg'
            ? 0.8
            : event.weapon === 'melee'
              ? 0.68
              : 1) * (kill ? 1.29 : 1);
    const rand = (): number => this.rand();
    const previous = this.lastSpray;
    const overlap = previous && streamDistanceSq(pos, previous.p) < 0.81 ? streamClamp01(1 - (this.clock - previous.time) / 0.205) : 0;
    this.lastSpray = { p: pos, time: this.clock };
    const origin = offsetPointAlong(pos, dir, -0.063);
    const spread = streamSqrt(weaponScale);
    const skew = (rand() - 0.46) * 1.16;
    const vertical = streamAbs(dir.y) > 0.91 ? 1 : 0;
    const sideways = this.lateral
      .set(vertical, 1 - vertical, 0)
      .cross(dir)
      .normalize();
    const upward = this.along.crossVectors(dir, sideways);
    for (let i = 0; i < (kill ? 12 : 7); i++) {
      const isCore = i < 2;
      const sign = i % 2 ? -1 : 1;
      const forward = isCore ? sign * (0.34 + 1.12 * rand()) : rand() * 1.62 - 0.91;
      const lateral = sign * (isCore ? 0.31 : 1.04 + 2.67 * rand()) * spread;
      const lift = lateral * skew + (rand() - 0.5) * (isCore ? 0.52 : 1.26);
      const energy = (isCore ? 0.84 : 0.77) * (1 - 0.49 * overlap);
      const radius = (0.091 + rand() * 0.151) * spread;
      this.emit(
        origin,
        7,
        i % 3 ? BLOOD_COLOR : [0.048, 0.0011, 0.0013],
        energy,
        radius,
        isCore ? 0.087 + rand() * 0.078 : 0.156 + rand() * 0.191,
        dir.x * forward + sideways.x * lateral + upward.x * lift,
        (head ? 0.48 : 0.23) + dir.y * forward + sideways.y * lateral + upward.y * lift,
        dir.z * forward + sideways.z * lateral + upward.z * lift,
        1.63,
        4.7,
      );
    }
    for (let i = 0; i < (kill ? 37 : 16); i++) {
      const forward = (rand() - 0.24) * 4.91;
      const lateral = (i % 2 ? -1 : 1) * (0.72 + rand() ** 2 * 3.14) * spread;
      const lift = lateral * skew + (rand() - 0.37) * (i % 3 ? 1.88 : 4.7);
      this.emit(
        origin,
        15,
        i % 5 ? BLOOD_COLOR : [0.047, 0.002, 0.001],
        0.97,
        (0.0014 + rand() ** 2 * 0.0051) * spread,
        0.093 + rand() * 0.286,
        dir.x * forward + sideways.x * lateral + upward.x * lift,
        dir.y * forward + sideways.y * lateral + upward.y * lift,
        dir.z * forward + sideways.z * lateral + upward.z * lift,
        9.81,
        1.24,
      );
    }
  }

  /** Explosion: spark shower, rolling smoke and flung debris. */
  detonate(event: any): void {
    const origin: StreamPoint = { ...event.pos, y: event.pos.y + 0.093 };
    const rand = (): number => this.rand();
    this.shower(origin, 99, 9.78, true);
    for (let i = 0; i < 41; i++) {
      const angle = STREAM_TAU * rand();
      const speed = 1 + rand() * 7.65;
      const cosAngle = streamCos(angle);
      const sinAngle = streamSin(angle);
      if (i < 19)
        this.emit(
          origin,
          0,
          [0.18, 0.103, 0.08],
          0.4,
          0.28 + rand() * 0.578,
          0.83 + rand() * 1.516,
          speed * cosAngle,
          rand() ** 2 * 3.48,
          speed * sinAngle,
          -0.42,
          3.83,
        );
      this.emit(
        origin,
        2,
        rand() < 0.43 ? [1.98, 0.292, 0.05] : [0.052, 0.044, 0.033],
        1,
        0.008 + rand() * 0.023,
        0.374 + 0.51 * rand(),
        speed * cosAngle,
        1.32 + rand() * 4.18,
        speed * sinAngle,
        10.7,
        1.35,
      );
    }
  }

  /** Player shot: gun smoke, muzzle sparks and a tracer streak towards the first hit. */
  muzzleBlast(state: any, shotEvent: any): void {
    this.shot = 0;
    this.blastSeed = this.rand() * 63;
    this.pump = shotEvent.weapon === 'shotgun';
    const weaponPower = this.pump ? 1.24 : shotEvent.weapon === 'marksman' ? 1.51 : shotEvent.weapon === 'smg' ? 0.66 : 1;
    this.power = weaponPower;
    const muzzle = this.muzzle;
    const dir = shotEvent.dir;
    const rand = (): number => this.rand();
    for (let i = 0; i < 7; i++) {
      const speed = rand() * 1.926 + 0.418;
      this.emit(
        muzzle,
        9,
        PALE_GLASS_SMOKE_COLOR,
        0.048 * weaponPower * (1 - 0.69 * state.weapon.ads),
        (0.065 + rand() * 0.119) * weaponPower,
        0.19 + rand() * 0.53,
        dir.x * speed + (rand() - 0.5) * 1.73 + 0.42,
        dir.y * speed + 0.41 + rand() * 0.926,
        dir.z * speed + (rand() - 0.5) * 1.43,
        -0.11,
        4.25,
      );
    }
    for (let i = 0; i < (this.pump ? 20 : 7); i++) {
      const speed = 3 + rand() * 7;
      this.emit(
        muzzle,
        1,
        FLAME_COLOR,
        0.48 + rand(),
        0.0022 + rand() * 0.008,
        0.028 + 0.078 * rand(),
        dir.x * speed + (rand() - 0.5) * 4.7,
        dir.y * speed + (rand() - 0.5) * 4.3,
        dir.z * speed + (rand() - 0.5) * 4.7,
        10,
        3.96,
      );
    }
    const firstHit = state.events.find((candidate: any) => candidate.type === 'hit' || candidate.type === 'impact');
    if (firstHit && !this.pump) {
      const toHit = this.along.subVectors(firstHit.pos, muzzle);
      const distance = toHit.length();
      if (distance > 2.65) {
        toHit.normalize();
        const tracerCentre = offsetPointAlong(muzzle, toHit, distance * 0.59);
        this.line(tracerCentre, toHit, 0.008, streamMin(0.416 * distance, 4.51), [1.79, 1.02, 0.37], 0.93);
      }
    }
  }

  /** Converts a viewmodel-space point to world space, correcting for the hand camera's field of view. */
  world(point: Vector3): Vector3 {
    const { hand, camera } = this.frame;
    const fovRatio = hand.projectionMatrix.elements[5] / camera.projectionMatrix.elements[5];
    point.x *= fovRatio;
    point.y *= fovRatio;
    return point.applyMatrix4(camera.matrixWorld);
  }

  /** Handles this frame's new combat events and draws the muzzle flash while it lasts. */
  flash(state: any, dt: number, view: any): void {
    if (this.frame.handOn) {
      this.world(this.muzzle.copy(view.muzzle));
      if (view.weapon.tip?.visible) this.signal(this.frame.signalPoint, 0.57 * view.weapon.tip.userData.spill, dt);
      this.shot += dt;
      for (const event of state.events)
        if (!this.seen.has(event)) {
          this.seen.add(event);
          emitEventParticles(this, event);
          if (event.type === 'detonate') this.detonate(event);
          if (event.type === 'impact')
            this.impact(event, event.aperture && view.rolling.riders.direct.has(event.dir), view.trace, state.line);
          if (event.type === 'hit' && event.armor !== 'blocked') {
            if (event.weapon === 'fire' || event.weapon === 'arc') {
              const energy = event.kill ? 0.81 : 0.49;
              if (event.weapon === 'fire')
                for (let i = 0; i < 4; i++)
                  this.emit(
                    event.pos,
                    4,
                    [1, 0.211, 0.06],
                    energy,
                    0.143 + 0.11 * this.rand(),
                    0.27 + 0.21 * this.rand(),
                    this.rand() - 0.5,
                    0.718 + this.rand(),
                    this.rand() - 0.5,
                    -0.47,
                    0.46,
                  );
              else this.emit(event.pos, 6, [0.187, 0.452, 1.29], energy, 0.317, 0.08, 0, 0.147, 0);
            } else this.hit(event);
          }
          if (event.type === 'shot') this.muzzleBlast(state, event);
        }
      if (this.shot < 0.076) {
        const decay = streamExp(-this.shot * 65);
        const growth = this.shot * 15;
        const size = (this.pump ? 1.33 : this.power || 1) * (0.137 + 0.031 * streamSin(this.blastSeed) + growth * 0.112);
        const adsDim = 1 - 0.758 * state.weapon.ads;
        const flashPoint = offsetPointAlong(this.muzzle, this.front, 0.031);
        this.billboard(flashPoint, 5, size, size * 0.94, FLAME_COLOR, decay * adsDim * 5.42, growth, this.blastSeed, this.blastSeed);
        this.billboard(flashPoint, 16, size * 1.47, size * 1.47, FLAME_COLOR, 0.62 * decay * adsDim, growth);
        if (this.pump) this.billboard(flashPoint, 10, 0.63, 0.057, FLAME_COLOR, 0.47 * decay * adsDim);
      }
    }
  }

  /** Burning signal flare: flickering glow, streak, sparks and red smoke. */
  signal(position: StreamPoint, brightness: number, dt: number): void {
    const flicker = brightness * (1 + 0.11 * streamSin(this.clock * 66.4));
    this.billboard(position, 6, 0.413, 0.413, SIGNAL_FLARE_COLOR, flicker);
    this.billboard(position, 6, 0.138, 0.138, [13, 6.31, 1.43], flicker);
    this.billboard(position, 10, 0.989, 0.132, SIGNAL_FLARE_COLOR, 0.378 * flicker);
    if (this.rand() < dt * 65) this.shower(position, 2, 1.21);
    if (this.rand() < dt * 26)
      this.emit(
        position,
        0,
        [0.354, 0.056, 0.028],
        0.49 * flicker,
        0.231 + this.rand() * 0.249,
        1.23,
        0.146 + this.rand() * 0.3,
        0.58 + this.rand() * 0.58,
        (this.rand() - 0.5) * 0.51,
        -0.14,
        0.42,
      );
  }

  /** Ambient station effects from scene marks: headlamps, sparking fixtures, fires, flares, smoke and rain. */
  station(dt: number): void {
    const clock = this.clock;
    for (const mark of this.marks) {
      const eyeDistanceSq = streamDistanceSq(mark, this.eye);
      if (eyeDistanceSq > 2304) continue;
      const size: number = mark.data[0] || 1;
      if (!((mark.kind === 'headlamp' || mark.kind === 'sparks') && this.frame.fixtures.disconnected(mark))) {
        if (mark.kind === 'headlamp' && this.eye.z > mark.z) {
          const facing = (this.eye.z - mark.z) / streamSqrt(eyeDistanceSq);
          this.billboard(mark, 14, 1.31, 1.31, [1, 0.887, 0.523], 0.415 * facing);
          this.billboard(mark, 13, 2.38, 0.282, [1, 0.789, 0.553], 0.35 * facing);
        } else if (mark.kind === 'sparks') {
          if (clock >= mark.spark) {
            mark.spark = clock + 0.106 + this.rand() ** 2 * 8.1;
            this.shower(mark, 13 + this.rand() * 15, 1.4 + this.rand() * 1.43, true);
            this.emit(mark, 6, [2.52, 3.7, 5.46], 1.48, 0.61, 0.087, 0, 0, 0);
            if (eyeDistanceSq < 441) this.spark?.(mark);
          }
        } else if (mark.kind === 'fire') {
          const gain: number = mark.fire?.gain ?? 1;
          const wind: number = mark.fire?.wind ?? 0;
          const volumetric = this.frame.values[183] > 0.75 && eyeDistanceSq < 625;
          if (volumetric) {
            const core: StreamPoint = { x: mark.x, y: mark.y + 0.393 * size, z: mark.z };
            this.billboard(core, 11, size, size, FLAME_COLOR, gain, size, wind);
          }
          for (let tongue = 0; tongue < (volumetric ? 5 : 7); tongue++) {
            const phase = mark.x * 51 + tongue * 21.162;
            const height =
              size *
              Math.sqrt(gain) *
              (0.663 + 0.237 * streamSin(phase * 7.632 + clock * 2.32) + 0.085 * streamCos(phase * 3.71 + clock * 7.941));
            const x = mark.x + streamSin(phase) * size * 0.316;
            const z = mark.z + streamCos(phase) * size * 0.361 + wind * height * 0.23;
            const flame: StreamPoint = { x: x, y: mark.y + height * 0.333, z: z };
            this.billboard(
              flame,
              4,
              height * (volumetric ? 0.277 : 0.364),
              height * 0.573,
              FLAME_COLOR,
              gain * (volumetric ? 0.713 : 0.93),
              clock + tongue * 0.89,
              phase,
            );
          }
          if (this.rand() < dt * 17 * size) {
            const ember: StreamPoint = {
              x: mark.x + (this.rand() - 0.5) * size * 0.52,
              y: mark.y + 0.092,
              z: mark.z + (this.rand() - 0.5) * size * 0.614,
            };
            this.emit(
              ember,
              1,
              HOT_SPARK_COLOR,
              0.31 + this.rand() * 0.73,
              0.003 + this.rand() * 0.009,
              1.16 + this.rand() * 0.56,
              this.rand() - 0.36,
              1 + this.rand() * 1.4,
              this.rand() - 0.48 + wind * 3.1,
              -0.34,
              0.476,
            );
          }
          this.billboard(mark, 6, 1.32 * size, 1.34 * size, FLAME_COLOR, gain * (volumetric ? 0.274 : 0.57));
        } else if (mark.kind === 'flare') {
          this.billboard(mark, 6, 0.619, 0.619, SIGNAL_FLARE_COLOR, 0.47);
          this.billboard(mark, 10, 1.23, 0.235, SIGNAL_FLARE_COLOR, 0.21);
          if (this.rand() < dt * 6) this.shower(mark, 2, 0.75);
        }
      }
    }
    for (const puff of this.smoke) {
      const source = puff.o;
      if (streamDistanceSq(source, this.eye) > 1369) continue;
      const isFire = source.kind === 'fire';
      const isFlare = source.kind === 'flare';
      const age = (puff.time + clock * (0.098 + puff.air)) % 1;
      const size: number = source.data[0];
      const rise = isFire ? 1 : isFlare ? 0.76 : 0.187;
      const position: StreamPoint = {
        x: source.x + puff.x * size + streamSin(age * 5 + puff.n) * 0.376 + age * size * 0.61,
        y: source.y + (isFire ? 0.5 : 0.045) + age * size * rise * 2.047,
        z: source.z + puff.z * size * 1.3 + (source.fire?.wind || 0) * age * size * 1.65,
      };
      const radius = size * (0.481 + puff.s * 0.391 + age * 0.69);
      const color = isFire
        ? [0.014 + 0.103 * (1 - age) ** 6, 0.013 + 0.022 * (1 - age) ** 6, 0.012]
        : isFlare
          ? [0.247, 0.052, 0.045]
          : [0.177, 0.22, 0.239];
      this.billboard(
        position,
        0,
        radius * (isFire ? 1 : 1.72),
        radius * (isFire ? 1.314 : 0.558),
        color,
        streamSin(age * 3.142) * (isFire ? 0.483 : isFlare ? 0.29 : 0.033),
        age,
        puff.n,
      );
    }
    for (const drop of this.fall) {
      if (streamDistanceSq(drop, this.eye) > 841) continue;
      const fallRate = drop.fast ? 5.67 : 0.114;
      const height = 6.362 - ((drop.y + clock * fallRate * drop.speed) % 6.38);
      const position: StreamPoint = {
        x: drop.x + (drop.fast ? 0 : 0.46 * streamSin(drop.speed * clock + drop.z)),
        y: height,
        z: drop.z + 0.13 * streamSin(drop.speed * clock + drop.x),
      };
      const brightness = (0.04 + drop.light) * streamClamp01((height + 0.05) * 1.21);
      if (drop.fast) this.billboard(position, 1, drop.rad * 0.33, 0.079 + drop.rad * 2, PALE_GLASS_SMOKE_COLOR, 0.76 * brightness);
      else
        this.billboard(
          position,
          3,
          drop.rad,
          drop.rad * 0.864,
          PALE_GLASS_SMOKE_COLOR,
          brightness * (1.02 + 0.716 * streamCos(clock * 4 + drop.x * 34)),
        );
    }
  }

  /** Draws and integrates every live pooled particle. */
  simulate(dt: number): void {
    for (const particle of this.pool) {
      if (!particle.live) continue;
      const age = particle.t / particle.life;
      if (age >= 1) {
        particle.live = false;
        continue;
      }
      const remaining = 1 - age;
      const intensity = particle.energy * remaining;
      const radius = particle.radius;
      if (particle.kind === 1) {
        this.along.set(particle.vx, particle.vy, particle.vz);
        this.line(
          particle,
          this.along,
          radius * (0.78 + 0.22 * streamSin(particle.seed)),
          0.009 + 0.004 * streamSin(particle.seed * 3),
          particle.color,
          intensity,
        );
      } else if (particle.kind === 2)
        this.billboard(
          particle,
          2,
          radius,
          radius * 0.619,
          particle.color,
          streamMin(1, intensity * 2.12),
          age,
          particle.seed,
          particle.seed + age * 7,
        );
      else if (particle.kind === 17) {
        const tumble = particle.seed + particle.t * (particle.seed % 2 < 1 ? -1 : 1) * (17 + particle.seed * 0.326);
        this.billboard(
          particle,
          17,
          radius * (0.85 + 0.149 * streamSin(tumble)),
          radius * (0.16 + 0.061 * streamCos(tumble * 1.64)),
          particle.color,
          streamMin(1, intensity * 1.93),
          age,
          particle.seed,
          tumble,
        );
      } else if (particle.kind === 15) {
        const velocity = this.along.set(particle.vx, particle.vy, particle.vz);
        const screenX = velocity.dot(this.right);
        const screenY = velocity.dot(this.up);
        const stretch = streamMin(4.15 * radius, 1.12 * radius + 0.00298 * streamSqrt(screenX * screenX + screenY * screenY));
        this.billboard(
          particle,
          15,
          radius,
          stretch,
          particle.color,
          streamMin(1, intensity * 1.86),
          age,
          particle.seed,
          Math.atan2(-screenX, screenY),
        );
      } else if (particle.kind === 6) this.billboard(particle, 6, radius, radius, particle.color, intensity * remaining);
      else {
        const size = radius * (0.39 + streamSqrt(age) * 1.59);
        this.billboard(
          particle,
          particle.kind,
          size,
          size * 0.92,
          particle.color,
          intensity,
          age,
          particle.seed,
          particle.seed + age * 0.951,
        );
      }
      const damping = streamExp(-particle.drag * dt);
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
      particle.z += particle.vz * dt;
      particle.vx *= damping;
      particle.vz *= damping;
      particle.vy = particle.vy * damping - particle.g * dt;
      particle.t += dt;
      if (particle.y < -1.17) particle.live = false;
    }
  }

  /** Rebuilds the whole quad stream for this frame and uploads it. */
  update(state: any, dt: number, mode: string, view: any): void {
    const { camera } = this.frame;
    this.eye.copy(camera.position);
    this.right.setFromMatrixColumn(camera.matrixWorld, 0);
    this.up.setFromMatrixColumn(camera.matrixWorld, 1);
    this.front = camera.getWorldDirection(this.point);
    this.clock += dt;
    this.count = 0;
    for (const { p: position, x: tangent, y: bitangent, color, seed } of this.scars)
      this.push(position, 8, tangent.x, tangent.y, tangent.z, bitangent.x, bitangent.y, bitangent.z, color, 1, 0, seed);
    this.station(dt);
    if (mode !== 'title') {
      for (const { pos } of this.frame.fixtures.tripped) {
        if (streamDistanceSq(pos, this.eye) > 841) continue;
        this.spark?.(pos);
        this.shower(pos, 17, 1.79, true);
        this.emit(pos, 6, [2.72, 4.52, 6.85], 1.19, 0.37, 0.085, 0, 0, 0);
        this.emit(pos, 0, [0.45, 0.49, 0.51], 0.342, 0.22, 1.34, 0.02, 0.28, 0.05, -0.56, 0.74);
      }
      for (const { pos, fixture, cold } of this.frame.fixtures.fresh) {
        const isTube = fixture.kind === 'tube';
        this.fixture?.(pos, fixture.kind);
        if (!cold) {
          this.shower(pos, isTube ? 31 : 19, isTube ? 2.45 : 1.75, true);
          this.emit(pos, 6, [2.82, 4.2, 6.3], 1.81, isTube ? 0.48 : 0.29, 0.074, 0, 0, 0);
          for (let i = 0; i < (isTube ? 8 : 4); i++)
            this.emit(
              pos,
              0,
              [0.48, 0.57, 0.65],
              0.176 + this.rand() * 0.234,
              0.06 + this.rand() * 0.159,
              0.44 + this.rand() * 0.63,
              this.rand() - 0.5,
              (isTube ? -1 : 0.7) * this.rand(),
              this.rand() - 0.5,
              -0.88,
              2.4,
            );
        }
      }
      for (const flare of state.flares) this.signal(offsetPointAlong(flare, flare.axis, 0.118), flare.brightness, dt);
      this.flash(state, dt, view);
      emitRailLineEffects(this, state, dt);
      emitWaterSplashParticles(this, this.frame.puddles.splashes);
    } else if (this.frame.preview) emitRailLineEffects(this, this.frame.preview, dt);
    this.simulate(dt);
    if (this.count) this.gpu.q.writeBuffer(this.stream, 0, this.data, 0, this.count * 16);
  }

  draw(pass: GPURenderPassEncoder): void {
    if (this.count) {
      pass.setPipeline(this.pipe);
      pass.setBindGroup(0, this.frame.bind);
      pass.setBindGroup(1, this.bind);
      pass.draw(6, this.count);
    }
  }
}
