import { DampedSpring, GAIT_RUN_SPEED, GAIT_WALK_SPEED, PlayerGaitCycle } from './player-gait-cycle';
import { clampSim, clonePoint3, dampToward, smoothstepUnit, viewDirectionFromAngles, wrapAngleSim } from './sim-math-box-colliders';
import { t } from '../i18n';

export const PLAYER_COLLISION_RADIUS = 0.286;
export const PLAYER_EYE_HEIGHT = 1.6;
export const PLAYER_CROUCH_DROP = 0.455;
export const CROUCH_STAND_UP_ACCEL = 9;
export const CROUCH_DUCK_ACCEL = 14;
export const PLAYER_GRAVITY = 16.8;
export const PLAYER_MAX_PITCH = Math.PI / 2 - 0.05;

/** The first-person player: movement, crouch, jump and mantle, stamina, health, recoil and the composed camera. */
export class PlayerController {
  health = 100;
  stamina = 1;
  exhausted = false;
  breathDelay = 0;
  wounded = 99;
  damage = 0;
  damageAngle = 0;
  camera: any = {};
  ads = 0;
  sight = 0;
  releaseAge = 1;
  descent: any = new DampedSpring();
  sprint = 0;
  run = 0;
  strafe = 0;
  crouch = 0;
  bendSpeed = 0;
  jump = 0;
  land = 0;
  swayX = 0;
  swayY = 0;
  mantle: any = null;
  lip: any = null;
  coyote = 0;
  jumpBuffer = 0;
  kickPitch: any = new DampedSpring();
  kickYaw: any = new DampedSpring();
  kickRoll: any = new DampedSpring();
  inertiaX: any = new DampedSpring();
  inertiaY: any = new DampedSpring();
  recoilSide = 0;
  shoulder: any = new DampedSpring();
  leanForward: any = new DampedSpring();
  suspension: any = new DampedSpring();
  touchdown: any = new DampedSpring();
  declare x: number;
  declare y: number;
  declare z: number;
  declare vx: number;
  declare vy: number;
  declare vz: number;
  declare grounded: boolean;
  declare yaw: number;
  declare pitch: number;
  declare wallCarry: any;
  declare gait: any;
  declare raise: number;
  get landing(): number {
    return clampSim(this.touchdown.value, 0, 1);
  }
  get carry(): number {
    return this.sprint;
  }
  jolt: any = new DampedSpring();
  constructor(nav: any, spot: any) {
    this.teleport(nav, spot);
  }
  teleport(
    nav: any,
    { x: x, z: z, yaw: yaw = 0, pitch: pitch = 0 }: { x: number; z: number; yaw?: number; pitch?: number },
  ): void {
    const floor = nav.ground(x, z);
    if (!Number.isFinite(floor)) throw new RangeError(t('No floor at ({x}, {z})', { x, z }));
    this.x = x;
    this.y = floor;
    this.z = z;
    this.vx = this.vy = this.vz = this.bendSpeed = 0;
    this.grounded = true;
    this.yaw = yaw;
    this.pitch = clampSim(pitch, -PLAYER_MAX_PITCH, PLAYER_MAX_PITCH);
    this.mantle = this.lip = null;
    this.wallCarry = null;
    this.swayX = this.swayY = this.run = this.sprint = this.strafe = this.jump = this.land = 0;
    this.sight = this.ads;
    this.releaseAge = 1;
    this.descent.value = this.descent.velocity = 0;
    this.gait = new PlayerGaitCycle();
    for (const spring of [
      this.kickPitch,
      this.kickYaw,
      this.kickRoll,
      this.shoulder,
      this.leanForward,
      this.suspension,
      this.touchdown,
      this.jolt,
      this.inertiaX,
      this.inertiaY,
    ])
      spring.value = spring.velocity = 0;
  }
  look(deltaYaw: number, deltaPitch: number, dt: number): void {
    this.yaw = wrapAngleSim(this.yaw - deltaYaw);
    this.pitch = clampSim(this.pitch + deltaPitch, -PLAYER_MAX_PITCH, PLAYER_MAX_PITCH);
    if (dt > 0) {
      this.swayX = dampToward(this.swayX, clampSim(deltaYaw / dt, -8, 8), 28, dt);
      this.swayY = dampToward(this.swayY, clampSim(deltaPitch / dt, -8, 8), 28, dt);
    }
  }
  spend(amount: number): void {
    this.stamina = Math.max(0, this.stamina - amount);
    this.breathDelay = 0.62;
    if (this.stamina === 0) this.exhausted = true;
  }
  /** Looks ahead along a direction for a ledge the player could mantle onto; returns the landing spot or null. */
  findLip(nav: any, dirX: number, dirZ: number): any {
    if (!this.grounded || this.mantle) return null;
    let previousGround = this.y;
    for (let reach = 0.16; reach <= 1.05; reach += 0.1) {
      const probeX = this.x + dirX * reach;
      const probeZ = this.z + dirZ * reach;
      const ground = nav.ground(probeX, probeZ);
      const rise = ground - previousGround;
      previousGround = ground;
      if (!(rise < 0.24 || ground - this.y < 0.31)) {
        if (ground - this.y > 1.18) break;
        for (const side of [0, -0.08, 0.08, -0.16, 0.16, -0.245, 0.245, -0.33, 0.33]) {
          const landing: any = { x: probeX + dirX * 0.33 + dirZ * side, z: probeZ + dirZ * 0.33 - dirX * side };
          landing.y = nav.ground(landing.x, landing.z);
          if (Math.abs(landing.y - ground) > 0.2 || !nav.free(landing.x, landing.z, landing.y, PLAYER_COLLISION_RADIUS, 1.76))
            continue;
          let clear = true;
          const samples = Math.ceil(Math.hypot(landing.x - this.x, landing.z - this.z) / 0.08);
          for (let sample = 1; sample < samples; sample++) {
            const sampleX = this.x + ((landing.x - this.x) * sample) / samples;
            const sampleZ = this.z + ((landing.z - this.z) * sample) / samples;
            if (!nav.free(sampleX, sampleZ, ground, PLAYER_COLLISION_RADIUS, 1.76)) {
              clear = false;
              break;
            }
          }
          if (clear) return landing;
        }
        return null;
      }
    }
    return null;
  }
  move(sim: any, input: any, dt: number): void {
    const nav = sim.nav;
    const arsenal = sim.arsenal;
    const sinYaw = Math.sin(this.yaw);
    const cosYaw = Math.cos(this.yaw);
    const inputLength = Math.hypot(input.forward, input.right);
    const inputScale = 1 / Math.max(1, inputLength);
    const wishX = (cosYaw * input.right - sinYaw * input.forward) * inputScale;
    const wishZ = (-sinYaw * input.right - cosYaw * input.forward) * inputScale;
    const crouching = input.crouch || !nav.free(this.x, this.z, this.y, PLAYER_COLLISION_RADIUS, 1.77);
    const canAct = !this.mantle && !arsenal.busy && !sim.signals.elapsed;
    const isMarksman = arsenal.gun.name === 'marksman';
    const isSmg = arsenal.gun.name === 'smg';
    const aimRate = isMarksman ? 10.8 : isSmg ? 18.5 : 14;
    this.ads = dampToward(this.ads, input.aim && canAct ? 1 : 0, input.aim ? aimRate : 16, dt);
    if (input.aim && canAct) {
      this.sight = dampToward(this.sight, 1, aimRate, dt);
      this.releaseAge = 0;
    } else {
      this.releaseAge += dt;
      const hold =
        this.releaseAge < 0.044 ? clampSim(3 * (1 - this.sight), 0, 1) * (1 - this.releaseAge / 0.044) : 0;
      this.sight = Math.max(this.ads, dampToward(this.sight, 0, (isMarksman ? 9.2 : 10.3) * (1 - hold), dt));
    }
    const shouldering =
      (arsenal.recover > 0 && arsenal.fireBuffer && !this.mantle && !sim.signals.elapsed) ||
      (canAct &&
        (input.fire || input.edge.fire || arsenal.fireBuffer || arsenal.burst || arsenal.gun.age < 0.18));
    const shoulder = this.shoulder.step(dt, shouldering ? 40 : 17, shouldering ? 1 : 0);
    const weaponWeight = isMarksman ? 1.37 : isSmg ? 0.74 : arsenal.gun.name === 'shotgun' ? 1.19 : 1;
    const swayScale = (1 - 0.88 * this.ads) * weaponWeight * (1 - 0.36 * shoulder);
    this.inertiaX.step(dt, 35 / weaponWeight, this.swayX * swayScale);
    this.inertiaY.step(dt, 37 / weaponWeight, this.swayY * swayScale);
    const bendRemaining = (Number(crouching && !this.mantle) - this.crouch) * PLAYER_CROUCH_DROP;
    if (bendRemaining || this.bendSpeed) {
      const brake = bendRemaining > 0 ? CROUCH_DUCK_ACCEL : CROUCH_STAND_UP_ACCEL;
      const halfStep = brake * dt * 0.5;
      const stopSpeed = Math.sqrt(halfStep * halfStep + 2 * brake * Math.abs(bendRemaining)) - halfStep;
      this.bendSpeed = clampSim(
        Math.sign(bendRemaining) * stopSpeed,
        this.bendSpeed - CROUCH_DUCK_ACCEL * dt,
        this.bendSpeed + CROUCH_STAND_UP_ACCEL * dt,
      );
      this.crouch = clampSim(this.crouch + (this.bendSpeed * dt) / PLAYER_CROUCH_DROP, 0, 1);
      if (this.crouch === 0 || this.crouch === 1) this.bendSpeed = 0;
    }
    const sprinting =
      input.sprint &&
      input.forward > 0.47 &&
      !input.aim &&
      !input.fire &&
      !input.edge.fire &&
      !crouching &&
      !this.exhausted &&
      canAct &&
      !arsenal.fireBuffer &&
      !arsenal.burst &&
      arsenal.gun.age > 0.23;
    const sideInput = input.right * inputScale;
    const backInput = Math.max(0, -input.forward * inputScale);
    const fatigue = 1 - 0.065 * smoothstepUnit(clampSim(1 - this.stamina / 0.31, 0, 1));
    const standSpeed = GAIT_WALK_SPEED + (1.2 - GAIT_WALK_SPEED) * this.ads;
    const walkSpeed = standSpeed + this.crouch * (0.98 - 0.16 * this.ads - standSpeed);
    const targetSpeed = sprinting
      ? GAIT_RUN_SPEED * fatigue * (1 - 0.19 * sideInput * sideInput)
      : walkSpeed * (1 - 0.105 * sideInput * sideInput - 0.17 * backInput);
    const previousVx = this.vx;
    const previousVz = this.vz;
    const deltaVx = wishX * targetSpeed - previousVx;
    const deltaVz = wishZ * targetSpeed - previousVz;
    const braking = previousVx * deltaVx + previousVz * deltaVz < -0.02;
    const maxAccel = this.grounded ? (braking ? 21 : sprinting ? 10.85 : 12.6) : 3.35;
    const response = this.grounded ? (braking ? 19 : sprinting ? 8.3 : 12.6) : 1.78;
    const blend = Math.min(
      1 - Math.exp(-response * dt),
      (maxAccel * dt) / Math.max(0.001, Math.hypot(deltaVx, deltaVz)),
    );
    this.vx += deltaVx * blend;
    this.vz += deltaVz * blend;
    this.coyote = this.grounded ? 0.09 : Math.max(0, this.coyote - dt);
    this.jumpBuffer = input.edge.jump ? 0.12 : Math.max(0, this.jumpBuffer - dt);
    const wishLength = Math.hypot(wishX, wishZ);
    this.lip = this.findLip(
      nav,
      wishLength > 0.1 ? wishX / wishLength : -sinYaw,
      wishLength > 0.1 ? wishZ / wishLength : -cosYaw,
    );
    if (this.jumpBuffer > 0 && this.coyote > 0 && !this.mantle && !sim.signals.elapsed) {
      this.coyote = this.jumpBuffer = 0;
      if (this.lip) {
        this.mantle = { from: clonePoint3(this), to: this.lip, t: 0 };
        this.lip = null;
        this.spend(0.1);
        sim.emit('mantle', { pos: clonePoint3(this), material: nav.material(this.x, this.z), strength: 1 });
      } else if (!crouching && nav.free(this.x, this.z, this.y, PLAYER_COLLISION_RADIUS, 2.25)) {
        this.vy = this.exhausted ? 3.7 : 4.95;
        this.spend(0.16);
        this.grounded = false;
        sim.emit('jump', { pos: clonePoint3(this), material: nav.material(this.x, this.z), strength: 0.83 });
      }
    }
    const startX = this.x;
    const startY = this.y;
    const startZ = this.z;
    if (this.mantle) {
      const mantle = this.mantle;
      mantle.t = Math.min(1, mantle.t + dt / 0.41);
      const forwardEase = smoothstepUnit(mantle.t);
      const climbEase = smoothstepUnit(Math.min(1, mantle.t * 1.46));
      this.x = mantle.from.x + (mantle.to.x - mantle.from.x) * forwardEase;
      this.z = mantle.from.z + (mantle.to.z - mantle.from.z) * forwardEase;
      this.y = mantle.from.y + (mantle.to.y - mantle.from.y) * climbEase + Math.sin(mantle.t * Math.PI) * 0.12;
      this.vx = this.vy = this.vz = 0;
      this.grounded = mantle.t >= 1;
      if (this.grounded) {
        this.mantle = null;
        this.landOn(sim, 0.55);
      }
    } else {
      const riseSpeed = Math.max(0, -this.bendSpeed);
      const riseSteps = Math.floor(riseSpeed / (CROUCH_STAND_UP_ACCEL * dt));
      const riseAhead = riseSteps * dt * (riseSpeed - 0.5 * CROUCH_STAND_UP_ACCEL * dt * (riseSteps + 1));
      const bodyHeight = 1.77 - Math.max(0, PLAYER_CROUCH_DROP * this.crouch - riseAhead);
      let slideResult = nav.slide(this, this.vx * dt, this.vz * dt, PLAYER_COLLISION_RADIUS, bodyHeight);
      const movedVx = (this.x - startX) / dt;
      const movedVz = (this.z - startZ) / dt;
      if (movedVx * movedVx + movedVz * movedVz < 0.93 * (this.vx * this.vx + this.vz * this.vz)) {
        this.vx = movedVx;
        this.vz = movedVz;
      }
      for (const enemy of sim.enemies) {
        if (enemy.death >= 0 || Math.abs(enemy.y - this.y) > 1.1) continue;
        const awayX = this.x - enemy.x;
        const awayZ = this.z - enemy.z;
        if (awayX * awayX + awayZ * awayZ > 1) continue;
        const inDoorway = enemy.entry?.arrival && enemy.x > enemy.entry.door.x - 1.05;
        const extraPush = inDoorway
          ? smoothstepUnit(clampSim((awayX + 0.026) / 0.628, 0, 1))
          : enemy.leftSill
            ? smoothstepUnit(clampSim(1 - (sim.time - enemy.leftSill) / 1.14, 0, 1))
            : 0;
        const crouchPush = Math.max(0, this.crouch - 0.18) * (enemy.crawl > 0.5 ? 0 : 0.223);
        const minDistance = (enemy.type === 'brute' ? 0.66 : 0.57) + Math.max(0.221 * extraPush, crouchPush);
        const distanceSq = awayX * awayX + awayZ * awayZ;
        if (distanceSq >= minDistance * minDistance || distanceSq < 1e-10) continue;
        const distance = Math.sqrt(distanceSq);
        const pushScale = Math.min(extraPush || crouchPush ? 2.2 * dt : 0.1, minDistance - distance) / distance;
        slideResult = nav.slide(this, awayX * pushScale, awayZ * pushScale, PLAYER_COLLISION_RADIUS, bodyHeight);
        if (
          inDoorway &&
          enemy.entry.check !== undefined &&
          !enemy.entry.contact &&
          this.grounded &&
          extraPush > 0.6
        ) {
          enemy.entry.contact = true;
          this.suspension.velocity -= 0.58;
          this.jolt.velocity += 0.39;
          this.inertiaY.velocity += 4.7;
          sim.emit('step', {
            pos: clonePoint3(this),
            material: nav.material(this.x, this.z),
            strength: 0.74,
            side: awayZ >= 0 ? 1 : -1,
            sprint: false,
          });
        }
        if (extraPush > 0 || crouchPush > 0.02) {
          const inward = Math.min(0, awayX * this.vx + awayZ * this.vz) / distanceSq;
          this.vx -= awayX * inward;
          this.vz -= awayZ * inward;
        }
      }
      const supportY = nav.support(this.x, this.z, this.y, slideResult, PLAYER_COLLISION_RADIUS);
      if (this.grounded && supportY >= this.y - 0.13) {
        if (Math.abs(supportY - this.y) > 0.04) this.suspension.value -= clampSim(supportY - this.y, -0.1, 0.14);
        this.y = supportY;
      } else {
        this.grounded = false;
        this.vy -= PLAYER_GRAVITY * dt;
        if (this.vy > 0 && !nav.free(this.x, this.z, this.y, PLAYER_COLLISION_RADIUS - 0.001, bodyHeight + this.vy * dt))
          this.vy = 0;
        this.y += this.vy * dt;
        if (this.y <= supportY && this.vy <= 0) {
          this.y = supportY;
          this.grounded = true;
          if (this.vy < -1.6) this.landOn(sim, clampSim(-this.vy / 6, 0.2, 1));
          this.vy = 0;
        }
      }
    }
    const travelled = Math.min(
      Math.hypot(this.x - startX, this.z - startZ),
      Math.hypot(this.vx, this.vz) * dt,
    );
    const groundSpeed = this.grounded ? travelled / dt : 0;
    const runAmount = Math.min(1, groundSpeed / GAIT_WALK_SPEED);
    this.run = dampToward(this.run, runAmount, 11, dt);
    const strafeAmount = ((this.x - startX) * cosYaw - (this.z - startZ) * sinYaw) / (dt * GAIT_WALK_SPEED);
    this.strafe = dampToward(this.strafe, clampSim(strafeAmount, -runAmount, runAmount), 10, dt);
    this.jump = dampToward(this.jump, this.grounded ? 0 : 1, 12, dt);
    this.descent.step(dt, 33, this.grounded ? 0 : smoothstepUnit(clampSim((-this.vy - 1.1) / 3.35, 0, 1)));
    const forwardSpeed = this.grounded
      ? groundSpeed
      : Math.min(travelled / dt, Math.max(0, -sinYaw * this.vx - cosYaw * this.vz));
    const sprintTarget = sprinting
      ? smoothstepUnit(clampSim((forwardSpeed - GAIT_WALK_SPEED * 0.75) / (GAIT_RUN_SPEED * 0.87 - GAIT_WALK_SPEED * 0.75), 0, 1))
      : 0;
    this.sprint = dampToward(this.sprint, sprintTarget, sprintTarget > this.sprint ? 10.8 : 13.6, dt);
    this.leanForward.step(dt, 23, this.sprint);
    if (sprinting && runAmount > 0.5) this.spend(0.166 * dt);
    this.breathDelay -= dt;
    if (this.breathDelay <= 0) this.stamina = Math.min(1, this.stamina + 0.228 * dt);
    if (this.stamina >= 0.28) this.exhausted = false;
    this.gait.update(sim, this, dt, travelled, this.y - startY, this.vx - previousVx, this.vz - previousVz);
  }
  landOn(sim: any, strength: number): void {
    this.land = strength;
    this.touchdown.velocity += strength * 16 * Math.E;
    this.suspension.velocity -= strength * 4.4;
    sim.emit('land', { pos: clonePoint3(this), material: sim.nav.material(this.x, this.z), strength: strength });
  }
  tick(sim: any, input: any, dt: number): void {
    this.kickPitch.step(dt, 26);
    this.kickYaw.step(dt, 24);
    this.kickRoll.step(dt, 23);
    this.suspension.step(dt, 16);
    this.touchdown.step(dt, 16);
    this.jolt.step(dt, 14);
    this.land = Math.max(0, this.land - dt * 3.6);
    this.wounded += dt;
    this.damage = Math.max(0, this.damage - dt * 1.4);
    const hard = sim.director.hard;
    const regenCap = hard ? 50 : 70;
    if (this.health > 0 && this.health < regenCap && this.wounded > (hard ? 9 : 7))
      this.health = Math.min(regenCap, this.health + dt * (hard ? 4 : 6));
    this.move(sim, input, dt);
    this.compose(sim);
    const gunAge = sim.arsenal.gun.age;
    const drawn = 0.31 + 0.69 * smoothstepUnit(clampSim((gunAge - 0.117) / 0.218, 0, 1));
    const carryTarget = this.raise * drawn;
    this.wallCarry = dampToward(this.wallCarry, carryTarget, carryTarget > this.wallCarry ? 23 : 16, dt);
    if (Math.abs(this.wallCarry - carryTarget) < 1e-4) this.wallCarry = carryTarget;
  }
  /** Builds the camera (position, angles, fov) from the body state, and measures how much a wall raises the gun. */
  compose(sim: any): void {
    const camera = this.camera;
    const gait = this.gait;
    const motion = clampSim(sim.options.motion, 0, 1);
    const bobScale = motion * (1 - 0.78 * smoothstepUnit(this.ads));
    const sideShift = (gait.weight.value + gait.lean.value * 0.52) * bobScale;
    camera.x = this.x + Math.cos(this.yaw) * sideShift;
    camera.z = this.z - Math.sin(this.yaw) * sideShift;
    camera.y =
      this.y +
      PLAYER_EYE_HEIGHT -
      PLAYER_CROUCH_DROP * this.crouch +
      motion * (this.suspension.value - this.leanForward.value * 0.039) +
      bobScale * (gait.height.value + gait.breath);
    camera.yaw = this.yaw + this.kickYaw.value + bobScale * (0.145 * gait.weight.value + 0.06 * gait.lean.value);
    camera.pitch = clampSim(
      this.pitch +
        this.kickPitch.value +
        motion * (this.jolt.value + this.suspension.value * 0.19) +
        bobScale * (-(gait.height.value + gait.breath) / 6.8 - gait.tilt.value * 0.37),
      -PLAYER_MAX_PITCH,
      PLAYER_MAX_PITCH,
    );
    camera.roll =
      motion * this.kickRoll.value +
      bobScale * (0.45 * gait.weight.value - 0.67 * gait.lean.value - 0.6 * gait.swivel.value);
    const gunName = sim.arsenal.gun.name;
    const zoom = gunName === 'marksman' ? 36 : gunName === 'smg' ? 16 : gunName === 'carbine' ? 21 : 15;
    camera.fov = sim.options.fov - zoom * smoothstepUnit(this.ads) + motion * this.leanForward.value * 1.55;
    const gunLength = gunName === 'marksman' ? 0.84 : gunName === 'smg' ? 0.595 : 0.68;
    const forward = viewDirectionFromAngles(camera);
    const wallHit = sim.nav.trace(camera, forward, gunLength);
    const clearance =
      (sim.line?.active ? sim.line.trace(camera, forward, wallHit?.distance ?? gunLength) : null)?.distance ??
      wallHit?.distance ??
      gunLength;
    this.raise = smoothstepUnit(clampSim((gunLength - clearance) / 0.42, 0, 1));
    this.wallCarry ??= this.raise;
  }
  recoil(weapon: string, heat: number, side: number, scale: number = 1): void {
    const isShotgun = weapon === 'shotgun';
    const isMarksman = weapon === 'marksman';
    const isSmg = weapon === 'smg';
    const kick = (1 - this.ads * 0.38) * (1 - this.crouch * 0.11) * (1 + heat * 0.24) * scale;
    this.recoilSide = side;
    this.kickPitch.value += kick * (isShotgun ? 0.043 : isMarksman ? 0.026 : isSmg ? 0.0038 : 0.0065);
    this.kickPitch.velocity += kick * (isShotgun ? 3.25 : isMarksman ? 2.08 : isSmg ? 0.29 : 0.57);
    this.kickYaw.value += side * kick * (isShotgun ? 0.011 : isMarksman ? 0.007 : isSmg ? 0.0012 : 0.0021);
    this.kickYaw.velocity += side * kick * (isShotgun ? 0.49 : isMarksman ? 0.27 : isSmg ? 0.054 : 0.086);
    this.kickRoll.value -= kick * (isShotgun ? 0.022 : isMarksman ? 0.014 : isSmg ? 0.0025 : 0.0046);
    this.kickRoll.velocity += side * kick * (isShotgun ? 0.76 : isMarksman ? 0.56 : isSmg ? 0.14 : 0.23);
    const inertiaKick = (isShotgun ? 1.62 : isMarksman ? 1.31 : isSmg ? 0.61 : 1) * kick;
    this.inertiaY.velocity += 16 * inertiaKick;
    this.inertiaX.velocity += 11 * side * inertiaKick;
  }
  hurt(sim: any, attacker: any, amount: number): void {
    if (this.wounded < 0.32 || this.health <= 0 || (sim.options.train && sim.director.discharged)) return;
    sim.arcade?.wound();
    this.health = Math.max(0, this.health - amount);
    this.damageAngle = wrapAngleSim(Math.atan2(attacker.x - this.x, this.z - attacker.z) + this.yaw);
    this.damage = clampSim(0.58 + amount / 90, 0, 1);
    this.wounded = 0;
    this.jolt.velocity -= 2.2 * this.damage;
    this.kickRoll.velocity += (Math.sin(this.damageAngle) >= 0 ? -1 : 1) * 3.4 * this.damage;
    sim.emit('hurt', { id: attacker.id, pos: clonePoint3(attacker), damage: amount, angle: this.damageAngle });
  }
}
