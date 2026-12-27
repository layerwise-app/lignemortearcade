import { ARC_BRANCH_COLOR, GLASS_SHARD_COLOR, MASONRY_CHIP_COLOR, MASONRY_DUST_COLOR, METAL_DUST_COLOR, PARTICLE_COLOR_BRIGHT_FLAME, PARTICLE_COLOR_COOL_GREY, PARTICLE_COLOR_EMBER, PARTICLE_COLOR_HOT_ORANGE, TWO_PI_PARTICLES, clampUnit, distanceSquared3, emitElectricArc, emitElectricDischarge, mathAbs, mathCos, mathExp, mathSin, mathSqrt } from './impact-particle-bursts';
import { MOVING_TRAIN_HULL_HALF_LENGTH, MOVING_TRAIN_TRACK_X, TRAIN_COACH_Z_OFFSETS, TRAIN_DOOR_Z_OFFSETS } from '../core/train-glass-station-fire';

interface EffectPoint {
  x: number;
  y: number;
  z: number;
}

/** Burst water main: three ribbon jets arcing off the wall, spray droplets and floor splash. */
export function emitWaterLeakJets(effects: any, leak: any, time: number, dt: number, eyeDistanceSq: number): void {
  const power: number = leak.power;
  const side = -Math.sign(leak.x);
  const origin: EffectPoint = { x: leak.x + side * 0.07, y: leak.y, z: leak.z };
  const jetSpeed = 1.781 + power * 1.002;
  const reach = jetSpeed * 0.75;
  const reachX = side * reach;
  const driftZ = 0.417 + 0.19 * power + 0.062 * mathSin(time * 2);
  const landing: EffectPoint = { x: origin.x + reachX, y: 0.035, z: origin.z + driftZ };
  const rand = (): number => effects.rand();
  if (eyeDistanceSq < 507)
    for (let jet = 0; jet < 3; jet++) {
      const segments = jet === 0 ? 24 : 16;
      let prevX = origin.x;
      let prevY = origin.y;
      let prevZ = origin.z;
      for (let segment = 1; segment <= segments; segment++) {
        const along = segment / segments;
        const phase = leak.seed + jet * 5.317 + (time - along * 0.75) * 13.2;
        const alongSq = along * along;
        const wobble = mathSin(phase) * 0.57 + 0.43 * mathSin(phase * 2.381 + 0.43);
        const halfWidth =
          (jet === 0 ? 0.024 : 0.012) * (0.34 + power * 0.66) * (1 - 0.413 * along + 0.413 * alongSq) * (1 + 0.37 * wobble);
        const nextX =
          origin.x + reachX * along + (jet - 1) * alongSq * 0.086 + (0.013 * along + 0.032 * alongSq) * mathSin(phase * 1.821);
        const nextY = origin.y * (1 - along * along) + along * (1 - along) * (0.62 + 0.14 * mathSin(phase));
        const nextZ =
          origin.z + driftZ * along + (0.021 * along + 0.114 * alongSq) * mathSin(phase * 0.782) + (jet - 1) * 0.082 * alongSq;
        const middle: EffectPoint = { x: (prevX + nextX) * 0.5, y: (prevY + nextY) * 0.5, z: (prevZ + nextZ) * 0.5 };
        const span = effects.along.set(nextX - prevX, nextY - prevY, nextZ - prevZ);
        const across = effects.lateral.subVectors(effects.eye, middle).cross(span).normalize().multiplyScalar(halfWidth);
        const intensity = (jet === 0 ? 0.723 : 0.573) * (1 - alongSq * (0.46 + 0.47 * wobble));
        effects.push(
          middle,
          12,
          across.x,
          across.y,
          across.z,
          span.x * 0.55,
          span.y * 0.55,
          span.z * 0.55,
          GLASS_SHARD_COLOR,
          intensity,
          (segment - 0.5) / segments,
          jet,
        );
        prevX = nextX;
        prevY = nextY;
        prevZ = nextZ;
      }
    }
  const dropletBudget = dt * (eyeDistanceSq < 165 ? 124 : 27) * power;
  for (let droplet = 0; droplet < dropletBudget - rand() + 0.5; droplet++) {
    const along = rand();
    if (rand() < 0.784) {
      const x = origin.x + reachX * along;
      const y = origin.y * (1 - along * along) + 0.62 * along * (1 - along);
      const z = origin.z + driftZ * along;
      const spread = 0.664 + 1.23 * along;
      effects.emit(
        { x: x, y: y, z: z },
        15,
        GLASS_SHARD_COLOR,
        0.61,
        0.0027 + 0.0054 * rand(),
        0.14 + 0.45 * rand(),
        side * jetSpeed + (rand() - 0.5) * spread,
        0.43 - 6.33 * along + rand() * 0.83,
        0.63 + (rand() - 0.5) * spread,
        9.81,
        0.21,
      );
    }
    effects.emit(
      origin,
      15,
      GLASS_SHARD_COLOR,
      0.596,
      0.0028 + 0.006 * rand(),
      0.52 + rand() * 0.32,
      side * jetSpeed * (0.71 + rand() * 0.61),
      0.18 + (along - 0.51) * 1.53,
      0.76 + (rand() - 0.5) * 1.21,
      9.81,
      0.152,
    );
    effects.emit(
      landing,
      15,
      ARC_BRANCH_COLOR,
      0.64,
      rand() * 0.0077 + 0.0026,
      0.127 + rand() * 0.33,
      (rand() - 0.41) * 1.9,
      0.41 + rand() * 2.86,
      (rand() - 0.46) * 1.41,
      9.81,
      0.2,
    );
  }
  if (rand() < dt * 18 * power)
    effects.emit(
      landing,
      0,
      PARTICLE_COLOR_COOL_GREY,
      0.277,
      0.214 + rand() * 0.411,
      0.526 + rand() * 0.722,
      reachX * 0.469,
      0.347 + rand() * 0.55,
      (rand() - 0.44) * 0.71,
      -0.28,
      1.14,
    );
  if (leak.charged && rand() < dt * 36) {
    const angle = rand() * TWO_PI_PARTICLES;
    emitElectricArc(
      effects,
      landing,
      { x: leak.dx + mathSin(angle) * leak.radius * 0.64, y: 0.036, z: leak.dz + mathCos(angle) * leak.radius * 0.64 },
      leak.charged * 1.689,
    );
  }
}

/** Burning fuel spill: a ring of flame billboards over the pool with embers and soot. */
export function emitFuelSpillFlames(effects: any, spill: any, time: number, dt: number, eyeDistanceSq: number): void {
  const power: number = spill.power;
  const ignition = mathExp(-5 * spill.age);
  const coreSize = (1.36 + 1.5 * ignition) * power;
  const core: EffectPoint = { x: spill.dx, y: spill.floor + 0.3 + coreSize * 0.39, z: spill.dz };
  if (eyeDistanceSq < 354 && effects.frame.values[183] > 0.75 && power > 0.15)
    effects.billboard(core, 11, coreSize, coreSize, PARTICLE_COLOR_HOT_ORANGE, 1, coreSize);
  for (let tongue = 0; tongue < 17; tongue++) {
    const angle = tongue * 2.41 + spill.seed * 31;
    const ring = spill.radius * mathSqrt((tongue + 0.38) / 17) * 0.872;
    const x = spill.dx + mathSin(angle) * ring;
    const z = spill.dz + mathCos(angle) * ring;
    const height =
      (0.337 +
        Math.max(0.12, 1 - clampUnit(ring / spill.radius) * 0.9) *
          (0.617 + 0.321 * mathSin(time * 2.14 + angle * 3.13) + 0.16 * mathSin(time * 5.13 - tongue)) *
          1.418) *
        power +
      ignition * 1.18;
    const flame: EffectPoint = { x: x, y: spill.floor + height * 0.487, z: z };
    if (!((mathAbs(x) < 3.49 && spill.floor === 0) || (mathAbs(x) > 9.35 && Math.abs(spill.dx) < 9.42))) {
      effects.billboard(flame, 4, height * 0.452, height * 0.579, PARTICLE_COLOR_HOT_ORANGE, 0.673 * power, time + angle * 0.439, angle);
      if (tongue % 3 === 0 && effects.rand() < dt * 6 * power)
        effects.emit(
          flame,
          1,
          PARTICLE_COLOR_EMBER,
          0.841 + effects.rand(),
          0.009 + effects.rand() * 0.012,
          0.614 + effects.rand() * 0.724,
          0.16 + effects.rand() * 0.92,
          1.565 + effects.rand() * 2.12,
          effects.rand() - 0.5,
          0.34,
          0.4,
        );
      if (tongue % 4 === 0 && effects.rand() < dt * 6 * power)
        effects.emit(
          flame,
          0,
          METAL_DUST_COLOR,
          0.671,
          0.497 + effects.rand() * 0.549,
          1.151 + effects.rand() * 1.771,
          effects.rand() - 0.372,
          1.94 + effects.rand() * 0.581,
          (effects.rand() - 0.5) * 0.91,
          -0.28,
          0.8,
        );
    }
  }
}

/** Per-frame effects tied to the rail line: hazard damage, hotspot ring, train headlamps, wheel sparks, door steam. */
export function emitRailLineEffects(effects: any, state: any, dt: number): void {
  const { time, line } = state;
  if (!line?.enabled) return;
  const rand = (): number => effects.rand();
  for (const hazard of line.damage.active) {
    const eyeDistanceSq: number = distanceSquared3(effects.eye, hazard);
    if (eyeDistanceSq > 1225) continue;
    if (!hazard.fired) {
      if (hazard.kind === 'panel' && rand() < dt * 17) {
        const debris: EffectPoint = {
          x: hazard.x + (rand() - 0.5) * 2,
          y: hazard.y * (1 - hazard.fall ** 2) - 0.16,
          z: hazard.z + (rand() - 0.5) * 3,
        };
        effects.emit(
          debris,
          0,
          MASONRY_DUST_COLOR,
          0.49,
          0.26 + 0.45 * rand(),
          0.75 + rand() * 0.481,
          rand() - 0.5,
          -0.83,
          rand() - 0.5,
          2.15,
          0.82,
        );
        effects.emit(
          debris,
          2,
          MASONRY_CHIP_COLOR,
          1,
          0.062 * rand(),
          0.91,
          (rand() - 0.5) * 2.46,
          -1.573,
          (rand() - 0.5) * 1.82,
          9.81,
          1.71,
        );
      }
      continue;
    }
    if (hazard.kind === 'water') emitWaterLeakJets(effects, hazard, time, dt, eyeDistanceSq);
    if (hazard.kind === 'arc' && hazard.power > 0.07 && rand() < dt * 39) {
      const arcOrigin: EffectPoint = { x: hazard.x - Math.sign(hazard.x) * 0.177, y: hazard.y, z: hazard.z };
      emitElectricDischarge(effects, arcOrigin, 1.57, hazard.power * 2);
      if (rand() < 0.313) effects.shower(arcOrigin, 13, 2.63, true);
    }
    if (hazard.kind === 'fuel' && hazard.power > 0.043) emitFuelSpillFlames(effects, hazard, time, dt, eyeDistanceSq);
  }
  const hotspot = state.arcade?.hotspot;
  if (hotspot?.radius > 0 && distanceSquared3(effects.eye, hotspot) < 598) {
    const ringColor = hotspot.active ? [0.097, 1.37, 0.85] : [2.13, 0.545, 0.071];
    for (let mote = 0; mote < 20; mote++) {
      const angle = (TWO_PI_PARTICLES * mote) / 20;
      const rise = (mote * 0.61803 + time * 0.635) % 1;
      const point: EffectPoint = {
        x: hotspot.x + mathCos(angle) * hotspot.radius,
        y: hotspot.y + 0.084 + rise * 0.513,
        z: hotspot.z + mathSin(angle) * hotspot.radius,
      };
      effects.billboard(point, 3, 0.019, 0.044, ringColor, 1.2 * mathSin(Math.PI * rise));
      if (mote % 5 === 0 && !hotspot.active) {
        point.y = hotspot.y + 0.18;
        effects.billboard(point, 6, 0.265, 0.61, ringColor, 0.211);
      }
    }
  }
  if (!line.active) return;
  const aheadOfTrain = effects.eye.z - (line.z + MOVING_TRAIN_HULL_HALF_LENGTH);
  if (aheadOfTrain > 0 && aheadOfTrain < 43)
    for (const side of [-1, 1]) {
      const headlamp: EffectPoint = { x: MOVING_TRAIN_TRACK_X + side * 0.938, y: 0.464, z: line.z + MOVING_TRAIN_HULL_HALF_LENGTH + 0.182 };
      const facing = clampUnit(aheadOfTrain / mathSqrt(distanceSquared3(headlamp, effects.eye))) * (line.assault ? 0.24 : 1);
      effects.billboard(headlamp, 13, 2.621, 0.374, [1.281, 1.163, 0.924], 0.561 * facing);
      effects.billboard(headlamp, 14, 1.183, 1.183, [1.83, 1.5, 1.16], 0.32 * facing);
    }
  if (line.speed > 1.5) {
    const speedFactor = clampUnit(line.speed / 16);
    for (const carOffset of TRAIN_COACH_Z_OFFSETS)
      for (const side of [-1, 1])
        for (const bogieOffset of [-5.15, 5.15]) {
          const wheel: EffectPoint = { x: MOVING_TRAIN_TRACK_X + side * 1.25, y: -0.71, z: line.z + carOffset + bogieOffset };
          if (mathAbs(wheel.z) > 48 || distanceSquared3(wheel, effects.eye) > 1089) continue;
          if (rand() < dt * 17 * speedFactor)
            effects.emit(
              wheel,
              0,
              MASONRY_DUST_COLOR,
              0.42,
              0.49 + rand() * 0.467,
              1.44 + rand() * 0.752,
              (0.31 + rand() * 1.86) * side,
              0.26 + rand() * 1.04,
              2 + rand() * 5,
              -0.26,
              2.36,
            );
          if (rand() < dt * (line.phase === 'arrival' ? 9.13 : 3.13)) {
            effects.emit(wheel, 6, PARTICLE_COLOR_BRIGHT_FLAME, 0.426, 0.326, 0.065, 0, 0.16, -0.31);
            for (let spark = 0; spark < 7; spark++)
              effects.emit(
                wheel,
                1,
                PARTICLE_COLOR_BRIGHT_FLAME,
                1.17 + rand(),
                0.012 + rand() * 0.019,
                0.17 + 0.34 * rand(),
                rand() * 2.94 * side,
                0.354 + rand() * 2.33,
                -2.53 - rand() * line.speed * 0.66,
                8.4,
                0.72,
              );
          }
        }
  }
  if (
    (line.last || line.opening) &&
    ((line.phase === 'arrival' && line.remaining < 1.6) ||
      ((line.assault || line.phase === 'unload') && line.elapsed < 1.6) ||
      line.surge > 0.18)
  )
    for (const doorOffset of TRAIN_DOOR_Z_OFFSETS) {
      const door: EffectPoint = { x: 3.327, y: 0.052, z: line.z + doorOffset + 0.43 };
      if (distanceSquared3(door, effects.eye) > 268) continue;
      const steam: number =
        line.phase === 'unload'
          ? mathExp(-2.87 * line.elapsed)
          : line.phase === 'arrival'
            ? 1 - clampUnit(line.remaining / 1.26)
            : 0.35;
      if (rand() < dt * (5 + 39 * steam))
        effects.emit(
          door,
          0,
          PARTICLE_COLOR_COOL_GREY,
          0.134 + 0.19 * steam,
          0.12 + rand() * 0.428,
          0.48 + rand() * 0.78,
          1.63 + rand() * 2.91,
          0.179 + rand() * 0.92,
          (rand() - 0.5) * 2.12,
          -0.182,
          2.91,
        );
      if (line.surge > 0.16 && rand() < dt * 21)
        emitElectricDischarge(effects, { x: door.x, y: 2.12, z: door.z }, 2.4, line.surge * 1.6);
    }
}
