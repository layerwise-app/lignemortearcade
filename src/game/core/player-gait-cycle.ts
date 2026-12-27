import { clampSim, clonePoint3, dampToward, smoothstepUnit } from './sim-math-box-colliders';

/** Critically damped spring that eases `value` toward a target. */
export class DampedSpring {
  value = 0;
  velocity = 0;

  step(dt: number, stiffness: number, target: number = 0): number {
    const decay = Math.exp(-stiffness * dt),
      offset = this.value - target,
      drive = this.velocity + stiffness * offset;
    this.value = target + (offset + drive * dt) * decay;
    this.velocity = (this.velocity - drive * stiffness * dt) * decay;
    return this.value;
  }
}

export const GAIT_WALK_SPEED = 1.92;
export const GAIT_RUN_SPEED = 4.2;

/** Length of one footstep for a ground speed, shortened by crouching, strafing and slopes. */
export function gaitStepLength(speed: number, crouch: number, strafe: number, slope: number, rhythm: number): number {
  const cappedSpeed = Math.min(speed, 4.5);
  return (
    (0.17386 + cappedSpeed * (0.44723 - 0.037846 * cappedSpeed)) *
    (1 - 0.054 * crouch - 0.069 * Math.abs(strafe) - 0.37 * slope) *
    rhythm
  );
}

/** Player walk cycle: footstep phase and events, body bob, lean and breathing. */
export class PlayerGaitCycle {
  phase = 0.39 * Math.PI;
  stepSide = 1;
  stride = 0;
  accelX = 0;
  accelZ = 0;
  gaitX = 0;
  gaitY = 0;
  breath = 0;
  load = 0;
  exhale = 0.28;
  effort = 0;
  rhythm = 1;
  age = 1;
  pace = 0;
  height = new DampedSpring();
  weight = new DampedSpring();
  shoulderX = new DampedSpring();
  shoulderY = new DampedSpring();
  lean = new DampedSpring();
  tilt = new DampedSpring();
  swivel = new DampedSpring();

  update(
    world: any,
    player: any,
    dt: number,
    distance: number,
    climb: number,
    deltaVx: number,
    deltaVz: number,
  ): void {
    const sinYaw = Math.sin(player.yaw),
      cosYaw = Math.cos(player.yaw),
      speed = player.grounded && distance > 0.16 * dt ? distance / dt : 0,
      speedBlend = clampSim((speed + 0.6) / (GAIT_RUN_SPEED + 0.6), 0, 1),
      sideAccel = clampSim((deltaVx * cosYaw - deltaVz * sinYaw) / (dt * 10.5), -1, 1),
      forwardAccel = clampSim((-deltaVx * sinYaw - deltaVz * cosYaw) / (dt * 10.5), -1, 1);
    this.accelX = dampToward(this.accelX, sideAccel, 14, dt);
    this.accelZ = dampToward(this.accelZ, forwardAccel, 14, dt);
    this.lean.step(dt, 14, this.accelX * 0.018 + player.strafe * 0.012);
    this.tilt.step(dt, 14, this.accelZ * 0.013 + 0.006 * player.sprint);
    this.swivel.step(dt, 20, player.swayX * (0.0024 + player.sprint * 0.0017));
    this.age += dt;
    this.stride *= Math.exp(-14 * dt);
    if (speed) {
      const slope = clampSim(Math.abs(climb) / distance, 0, 0.54),
        stepLength = gaitStepLength(speed, player.crouch, player.strafe, slope, this.rhythm),
        previousStep = this.phase / Math.PI;
      this.phase += (Math.PI * distance) / stepLength;
      const currentStep = this.phase / Math.PI,
        stepIndex = Math.floor(currentStep);
      if (stepIndex !== Math.floor(previousStep)) {
        this.stepSide *= -1;
        this.stride = 1;
        this.age = 0;
        const jitter = (Math.imul(stepIndex, 2654435761) >>> 0) / 4294967296 - 0.5;
        this.rhythm = 1 + jitter * 0.032 + 0.007 * this.stepSide;
        const weight = (0.29 + speedBlend * 0.75) * clampSim(speed * 1.37, 0.22, 1);
        this.load = weight * (1 - 0.29 * player.crouch) * (1 - jitter * 0.14 + 0.22 * slope);
        const footPos = clonePoint3(player);
        footPos.x += cosYaw * this.stepSide * 0.105;
        footPos.z -= sinYaw * this.stepSide * 0.105;
        world.emit('step', {
          pos: footPos,
          material: world.nav.material(footPos.x, footPos.z),
          sprint: player.sprint > 0.39,
          strength: this.load,
          side: this.stepSide,
          speed: speed,
        });
      }
    }
    this.pace = dampToward(this.pace, speed, 21, dt);
    const runBlend = smoothstepUnit(clampSim((this.pace - GAIT_WALK_SPEED) / (GAIT_RUN_SPEED * 0.9 - GAIT_WALK_SPEED), 0, 1)),
      walkBlend = clampSim(this.pace / GAIT_WALK_SPEED, 0, 1) * (1 - 0.22 * player.crouch),
      bobPhase = 2 * this.phase + 0.23 - 1.22 * runBlend,
      bobWave = Math.cos(bobPhase) + (0.092 + 0.031 * runBlend) * Math.cos(2 * bobPhase + 0.46),
      swayWave = Math.sin(this.phase + 0.67 + 0.34 * runBlend),
      bobHeight = this.height.step(dt, 33, -walkBlend * (0.017 + 0.012 * runBlend) * bobWave),
      weightShift = this.weight.step(dt, 24, walkBlend * (0.014 + 0.005 * runBlend) * swayWave);
    this.gaitX = this.shoulderX.step(dt, 19, 0.1 * weightShift) - weightShift;
    this.gaitY = 0.74 * (this.shoulderY.step(dt, 23, bobHeight) - bobHeight);
    this.effort = dampToward(this.effort, 0.55 * player.sprint + 0.45 * (1 - player.stamina), 1.6, dt);
    this.exhale = (this.exhale + dt * (0.257 + this.effort * 0.26)) % 1;
    const breathWave =
      this.exhale < 0.4 ? smoothstepUnit(this.exhale / 0.4) : smoothstepUnit((1 - this.exhale) / 0.6);
    this.breath = (breathWave - 0.5) * (0.0068 + this.effort * 0.008);
  }
}
