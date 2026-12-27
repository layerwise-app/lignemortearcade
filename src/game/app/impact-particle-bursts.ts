interface Point3 {
  x: number;
  y: number;
  z: number;
}

type Rgb = number[];

export const { sqrt: mathSqrt, sin: mathSin, cos: mathCos, min: mathMin, max: mathMax, abs: mathAbs, exp: mathExp } = Math;

/** Clamps to 0..1. */
export const clampUnit = (value: number): number => mathMin(1, mathMax(0, value));

/** Squared distance between two points. */
export const distanceSquared3 = (a: Point3, b: Point3): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;

// Particle colours (linear RGB, values above 1 glow).
export const PARTICLE_COLOR_COOL_GREY = [0.16, 0.207, 0.238];
/** Masonry dust. */
export const MASONRY_DUST_COLOR = [0.096, 0.081, 0.069];
/** Dark dust off metal. */
export const METAL_DUST_COLOR = [0.04, 0.032, 0.028];
/** Masonry chips. */
export const MASONRY_CHIP_COLOR = [0.225, 0.197, 0.137];
/** Pale blue-white: arc branches, armour flash, glass. */
export const ARC_BRANCH_COLOR = [0.782, 1.163, 1.631];
/** Electric blue: arc core. */
export const ARC_CORE_COLOR = [0.431, 1.189, 3.38];
export const PARTICLE_COLOR_HOT_ORANGE = [4.24, 0.54, 0.061];
export const PARTICLE_COLOR_BRIGHT_FLAME = [7.3, 1.524, 0.26];
export const PARTICLE_COLOR_EMBER = [1.43, 0.162, 0.027];
/** Grey fragments: armour plate, water main. */
export const GREY_FRAGMENT_COLOR = [0.411, 0.416, 0.371];
/** Dark red spray of a crush. */
export const CRUSH_SPRAY_COLOR = [0.078, 0.0017, 0.0011];
/** Metal chips. */
export const METAL_CHIP_COLOR = [0.05, 0.04, 0.037];
/** Glass shards. */
export const GLASS_SHARD_COLOR = [0.36, 0.445, 0.516];
export const TWO_PI_PARTICLES = Math.PI * 2;

/** Draws a jagged electric arc between two points as 9 line segments with side branches. */
export function emitElectricArc(particles: any, from: Point3, to: Point3, intensity: number): void {
  const along = particles.along;
  let previousX = from.x;
  let previousY = from.y;
  let previousZ = from.z;
  for (let segment = 1; segment <= 9; segment++) {
    const t = segment / 9;
    const sway = mathSin(t * Math.PI);
    const x = from.x + (to.x - from.x) * t + (particles.rand() - 0.5) * 0.24 * sway;
    const y = from.y + (to.y - from.y) * t + (particles.rand() - 0.5) * 0.18 * sway;
    const z = from.z + (to.z - from.z) * t + (particles.rand() - 0.5) * 0.178 * sway;
    const middle = { x: (previousX + x) * 0.5, y: (previousY + y) * 0.5, z: (previousZ + z) * 0.5 };
    along.set(x - previousX, y - previousY, z - previousZ);
    particles.line(middle, along, 0.012 + 0.019 * particles.rand(), 0.727, ARC_CORE_COLOR, intensity);
    if (segment > 2 && segment < 8 && particles.rand() < 0.31) {
      along.set((particles.rand() - 0.5) * 0.314, (particles.rand() - 0.5) * 0.33, (particles.rand() - 0.5) * 0.14);
      particles.line(middle, along, 0.011, 0.51, ARC_BRANCH_COLOR, intensity * 0.54);
    }
    previousX = x;
    previousY = y;
    previousZ = z;
  }
}

/** Electrical discharge: two arcs downward, a flash and a spray of sparks. */
export function emitElectricDischarge(particles: any, origin: Point3, reach: number, intensity: number): void {
  const rand = (): number => particles.rand();
  for (let i = 0; i < 2; i++) {
    const end = { x: origin.x + (rand() - 0.5) * reach, y: origin.y - rand() * reach, z: origin.z + (rand() - 0.5) * reach };
    emitElectricArc(particles, origin, end, intensity);
  }
  particles.emit(origin, 6, ARC_CORE_COLOR, intensity, 0.38, 0.089, 0, 0, 0);
  for (let i = 0; i < 8; i++)
    particles.emit(
      origin,
      1,
      i % 3 ? ARC_CORE_COLOR : ARC_BRANCH_COLOR,
      rand() * intensity,
      0.007 + rand() * 0.01,
      0.08 + 0.15 * rand(),
      (rand() - 0.5) * 7,
      rand() * 3,
      (rand() - 0.5) * 7,
      9.81,
      0.46,
    );
}

/** Ring of flying chips, with a dust puff for every fourth chip. */
export function emitChipBurst(
  particles: any,
  origin: Point3,
  color: Rgb,
  count: number,
  scale: number,
  lift = 1,
  metallic = false,
): void {
  const rand = (): number => particles.rand();
  for (let i = 0; i < count; i++) {
    const angle = TWO_PI_PARTICLES * rand();
    const speed = (1 + rand() * 5) * scale;
    const size = (0.005 + rand() ** 2 * 0.057) * scale;
    particles.emit(
      origin,
      2,
      i % 4 ? color : metallic ? METAL_CHIP_COLOR : MASONRY_CHIP_COLOR,
      1,
      size,
      0.37 + rand() * 0.82,
      mathCos(angle) * speed,
      0.71 + rand() * 4.11 * lift,
      mathSin(angle) * speed,
      9.81,
      1.2,
    );
    if (i % 4 === 0)
      particles.emit(
        origin,
        0,
        metallic ? METAL_DUST_COLOR : MASONRY_DUST_COLOR,
        0.22 + rand() * 0.25,
        rand() * 0.481 + 0.157,
        0.161 + rand() * 2.18,
        mathCos(angle) * speed * 1.37,
        0.541 + rand() * 2.16,
        mathSin(angle) * speed * 1.37,
        0.093,
        2.181,
      );
  }
}

/** Emits the particles for one simulation event (breakage, slams, armour hits, hazards). */
export function emitEventParticles(particles: any, event: any): void {
  const pos = event.pos;
  if (event.type === 'clatter' && event.broken) {
    const isGlass = event.kind === 'glass';
    for (let i = 0; i < 14; i++) {
      const angle = i * 2.41 + particles.rand();
      const speed = 0.29 + particles.rand() * 2.73;
      const glint = isGlass && i % 3 === 1;
      particles.emit(
        pos,
        glint ? 1 : 2,
        isGlass ? GLASS_SHARD_COLOR : MASONRY_CHIP_COLOR,
        glint ? 0.39 : 0.74,
        0.003 + particles.rand() * 0.008,
        0.097 + particles.rand() * 0.278,
        mathSin(angle) * speed,
        0.67 + particles.rand() * 2.26,
        mathCos(angle) * speed,
        9.81,
        0.68,
      );
    }
  } else if (event.type === 'wallSlam') {
    const normal = event.normal;
    const force = 0.52 + event.strength * 0.626;
    const rand = (): number => particles.rand();
    const surface = { x: pos.x + normal.x * 0.072, y: pos.y + normal.y * 0.072, z: pos.z + normal.z * 0.072 };
    const metallic = event.material === 'metal' || event.material === 'steel';
    emitChipBurst(particles, surface, metallic ? METAL_CHIP_COLOR : MASONRY_CHIP_COLOR, Math.ceil(15 * force), force, 0.74, metallic);
    for (let i = 0; i < 7; i++) {
      const push = (0.62 + rand() * 1.53) * force;
      particles.emit(
        surface,
        0,
        metallic ? METAL_DUST_COLOR : MASONRY_DUST_COLOR,
        0.31 * force,
        0.24 + 0.42 * rand(),
        0.53 + 1.22 * rand(),
        normal.x * push + (rand() - 0.5) * 1.4,
        normal.y * push + 0.361 + rand() * 0.93,
        normal.z * push + (rand() - 0.5) * 1.4,
        0.176,
        1.421,
      );
    }
    if (metallic) particles.shower(surface, 6, 0.69, false);
  }
  if (event.type === 'armor') {
    const force = event.broken ? 1.3 : 0.68;
    particles.emit(pos, 6, ARC_BRANCH_COLOR, 1.6 * force, 0.291 * force, 0.067, 0, 0, 0);
    particles.shower(pos, event.broken ? 34 : 17, 3.71 * force, true);
    emitChipBurst(particles, pos, GREY_FRAGMENT_COLOR, event.broken ? 21 : 9, 0.713 * force, 1, true);
  } else if (event.type === 'charge' || event.type === 'pounce') {
    if (pos) emitChipBurst(particles, pos, MASONRY_CHIP_COLOR, 14, 0.631);
  } else if (event.type === 'breach')
    emitChipBurst(particles, pos, event.glass ? ARC_BRANCH_COLOR : MASONRY_CHIP_COLOR, event.glass ? 34 : 13, 0.483);
  else if (event.type === 'crush') {
    particles.shower(pos, 42, 6.2, true);
    for (let i = 0; i < 12; i++)
      particles.emit(
        pos,
        7,
        CRUSH_SPRAY_COLOR,
        0.941,
        0.38 + particles.rand() * 0.41,
        0.39 + particles.rand() * 0.373,
        (particles.rand() - 0.4) * 5,
        0.183 + particles.rand() * 6,
        6 + particles.rand() * 13,
        5.381,
        3.23,
      );
  } else if (event.type === 'shock') {
    if (pos && distanceSquared3(particles.eye, pos) < 299) emitElectricDischarge(particles, pos, 1.239, 2.8);
  } else if (event.type === 'rupture') {
    if (event.kind === 'panel') {
      emitChipBurst(particles, pos, MASONRY_CHIP_COLOR, 17, 0.632, 0.16);
      particles.shower(pos, 16, 2.74, true);
    }
    if (event.kind === 'fuel') particles.shower(pos, 10, 2.257, true);
  } else if (event.type === 'failure') {
    if (event.kind === 'fuel') {
      particles.detonate(event);
      particles.emit(pos, 6, [3.78, 1.117, 0.294], 2.8, 2.61, 0.223, 0, 0.391, 0);
      emitChipBurst(particles, pos, METAL_CHIP_COLOR, 46, 1.38, 1.51, true);
    }
    if (event.kind === 'panel') {
      particles.shower(pos, 23, 4.32);
      emitChipBurst(particles, pos, MASONRY_CHIP_COLOR, 53, 1.388);
      for (let i = 0; i < 12; i++)
        particles.emit(
          pos,
          0,
          MASONRY_DUST_COLOR,
          0.672,
          0.674 + particles.rand() * 0.581,
          1.46 + particles.rand() * 2.119,
          (particles.rand() - 0.5) * 12,
          1.16 + particles.rand() * 3.47,
          (particles.rand() - 0.5) * 12,
          0.119,
          2.82,
        );
    }
    if (event.kind === 'arc') emitElectricDischarge(particles, pos, 1.91, 2.47);
    if (event.kind === 'water') emitChipBurst(particles, pos, GREY_FRAGMENT_COLOR, 11, 0.361);
  }
}
