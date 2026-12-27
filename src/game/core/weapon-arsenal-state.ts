import { clampSim, createSimRandom, smoothstepUnit } from './sim-math-box-colliders';
import { fireWeaponShot, performMeleeStrike, weaponSpreadRadius } from './enemy-hit-zones-ballistics';

/** Per-weapon tuning: magazine, timings (seconds) and recoil shape. */
export const WEAPON_SLOT_DEFS: any[] = [
    {
      name: "carbine",
      capacity: 30,
      reserve: 90,
      period: 0.08,
      change: 1.9,
      empty: 2.45,
      eject: 0.025,
      lift: 1,
      settle: 22,
      swap: 0.25,
    },
    {
      name: "shotgun",
      capacity: 7,
      reserve: 21,
      period: 0.81,
      eject: 0.265,
      lift: 1,
      settle: 12,
      swap: 0.25,
    },
    {
      name: "marksman",
      capacity: 12,
      reserve: 48,
      max: 84,
      ammoBox: 36,
      period: 0.34,
      change: 2.1,
      empty: 2.62,
      eject: 0.037,
      lift: 1.83,
      settle: 15.5,
      swap: 0.31,
    },
    {
      name: "smg",
      capacity: 36,
      reserve: 108,
      period: 0.055,
      change: 1.58,
      empty: 1.92,
      eject: 0.018,
      lift: 0.64,
      settle: 30,
      swap: 0.205,
    },
];

/** Duration of one shotgun shell insert cycle, in seconds. */
export const SHOTGUN_SHELL_CYCLE_TIME = 0.58;

/** Fraction of the shell insert cycle at which the shell actually enters the tube. */
export const SHOTGUN_SHELL_INSERT_FRACTION = 0.74;

/** The player's weapons: ammo, firing cadence, reloads, swaps and melee. */
export class WeaponArsenal {
  slots: any[] = WEAPON_SLOT_DEFS.map((def: any) => ({ ...def, ammo: def.capacity, age: 99 }));
  current = 0;
  previous = 1;
  burst = 0;
  unlimited = false;
  swap: any = null;
  reload: any = null;
  recover = 0;
  recoverDuration = 0.1;
  swing: any = null;
  heat = 0;
  fireBuffer = 0;
  reloadBuffer = 0;
  cooldown = 0;
  meleeDelay = 0;
  declare random: () => number;
  declare pose: any;

  constructor(config: any) {
    this.random = createSimRandom(config.seed ^ 6050);
    this.pose = { flashlight: config.flashlight, weapon: this.gun.name, shotAge: 99, ammo: this.gun.ammo };
  }

  get gun(): any {
    return this.slots[this.current];
  }

  get busy(): boolean {
    return !!(this.swap || this.reload || this.swing || this.recover > 0);
  }

  resupply(): void {
    for (const slot of this.slots)
      slot.reserve = Math.min(slot.max ?? 5 * slot.capacity, slot.reserve + (slot.ammoBox ?? 2 * slot.capacity));
  }

  canRefill(): boolean {
    return this.slots.some((slot: any) => slot.reserve < (slot.max ?? 5 * slot.capacity));
  }

  interrupt(): void {
    this.reload = null;
    this.recover = this.fireBuffer = this.reloadBuffer = this.burst = 0;
  }

  /** Starts a reload; `age` carries over between chained shotgun shell inserts. */
  beginReload(sim: any, age = 0): void {
    const gun = this.gun;
    const isShotgun = gun.name === 'shotgun';
    const isLastShell = gun.ammo + 1 >= gun.capacity || gun.reserve <= 1;
    const lead = isShotgun && !age ? 0.12 : 0;
    const tail = isShotgun && isLastShell ? 0.14 : 0;
    const duration = isShotgun ? lead + SHOTGUN_SHELL_CYCLE_TIME + tail : gun.ammo ? gun.change : gun.empty;
    const rate = 1 + (sim.arcade?.perks?.fast || 0) * 0.18;
    this.reload = {
      elapsed: 0,
      age: age,
      duration: duration,
      lead: lead,
      tail: tail,
      last: isLastShell,
      empty: !gun.ammo,
      inserted: false,
      rate: rate,
      pump: isShotgun,
      insertAt: isShotgun ? lead + SHOTGUN_SHELL_CYCLE_TIME * SHOTGUN_SHELL_INSERT_FRACTION : duration * 0.69,
    };
    this.reloadBuffer = 0;
    if (!age) sim.emit('reload', { weapon: gun.name, rate: rate, duration: duration / rate });
  }

  cycleReload(sim: any, dt: number): void {
    const reload = this.reload;
    const gun = this.gun;
    reload.elapsed += dt * reload.rate;
    reload.age += dt * reload.rate;
    if (!reload.inserted && reload.elapsed >= reload.insertAt) {
      const rounds = Math.min(reload.pump ? 1 : gun.capacity - gun.ammo, gun.reserve);
      gun.ammo += rounds;
      gun.reserve -= rounds;
      reload.inserted = true;
      sim.emit('insert', { weapon: gun.name, duration: reload.duration / reload.rate, empty: reload.empty });
    }
    if (!(reload.elapsed + (reload.pump ? 1e-8 : 0) < reload.duration)) {
      if (reload.pump && gun.ammo < gun.capacity && gun.reserve) {
        this.beginReload(sim, reload.age);
      } else {
        this.reload = null;
        sim.emit('ready', { weapon: gun.name });
      }
    }
  }

  tick(sim: any, input: any, dt: number): void {
    const player = sim.player;
    const edge = input.edge;
    const gun = this.gun;
    const previousAge = gun.age;
    const isShotgun = gun.name === 'shotgun';
    const isSmg = gun.name === 'smg';
    const isMarksman = gun.name === 'marksman';
    const unlimited = !!sim.line?.assault || sim.arcade?.overdrive > 0;
    if (unlimited && !this.unlimited && this.reload) {
      this.reload = null;
      this.recover = this.recoverDuration = 0.105;
    }
    this.unlimited = unlimited;
    for (const slot of this.slots) slot.age += dt;
    this.meleeDelay -= dt;
    this.recover = Math.max(0, this.recover - dt);
    if (this.recover < 1e-8) this.recover = 0;
    this.cooldown = Math.max(-dt, this.cooldown - dt);
    const fireBufferTime = this.burst ? 0.16 + this.cooldown + (this.burst - 1) * gun.period + 0.03 : 0.19;
    this.fireBuffer = edge.fire ? fireBufferTime : Math.max(0, this.fireBuffer - dt);
    this.reloadBuffer = edge.reload ? 0.75 : Math.max(0, this.reloadBuffer - dt);
    this.heat = Math.max(0, this.heat - dt * (gun.age > 0.16 ? 2 : 0.46));
    const wantsFire = (!isMarksman && input.fire) || this.fireBuffer > 0 || this.burst > 0;
    if (edge.light) {
      this.pose.flashlight = !this.pose.flashlight;
      sim.emit('light', { on: this.pose.flashlight });
    }
    if (isShotgun && previousAge < 0.16 && gun.age >= 0.16) sim.emit('pump', { weapon: gun.name });
    if (previousAge < gun.eject && gun.age >= gun.eject) sim.emit('eject', { weapon: gun.name });
    if (sim.signals.elapsed) {
      this.burst = 0;
      return;
    }
    const swappingAway = this.swap && this.swap.slot !== this.current;
    const targetSlot = edge.swap ? (swappingAway ? this.current : this.previous) : edge.select - 1;
    if (
      Number.isInteger(targetSlot) &&
      targetSlot >= 0 &&
      targetSlot < this.slots.length &&
      targetSlot !== (this.swap?.slot ?? this.current) &&
      !this.swing
    ) {
      const downTime = gun.swap;
      const upTime = this.slots[targetSlot].swap;
      const lowered = this.swap
        ? swappingAway
          ? this.swap.t / this.swap.down
          : 1 - (this.swap.t - this.swap.down) / this.swap.up
        : 0;
      const startTime = targetSlot === this.current ? downTime + (1 - lowered) * upTime : lowered * downTime;
      this.swap = { slot: targetSlot, t: startTime, down: downTime, up: upTime };
      this.burst = 0;
      this.reload = null;
      this.recover = 0;
      this.reloadBuffer = 0;
    }
    if (this.swap) {
      const swap = this.swap;
      swap.t += dt;
      if (swap.t + 1e-8 >= swap.down && this.current !== swap.slot) {
        this.previous = this.current;
        this.current = swap.slot;
        this.heat = 0;
        this.cooldown = Math.max(0, this.gun.period - this.gun.age);
        sim.emit('swap', { weapon: this.gun.name });
      }
      if (swap.t + 1e-8 >= swap.down + swap.up) this.swap = null;
      return;
    }
    if (player.mantle) {
      this.burst = 0;
      return;
    }
    if (edge.melee && this.meleeDelay <= 0 && !this.swing) {
      this.reload = null;
      this.recover = 0;
      this.reloadBuffer = 0;
      this.meleeDelay = 0.76;
      this.burst = 0;
      this.swing = { progress: 0 };
      player.spend(0.06);
      sim.emit('melee');
    }
    if (this.swing) {
      const previousProgress = this.swing.progress;
      this.swing.progress += dt / 0.51;
      if (previousProgress < 0.42 && this.swing.progress >= 0.42) performMeleeStrike(sim);
      if (this.swing.progress >= 1) this.swing = null;
      return;
    }
    if (this.reload) {
      if (isShotgun && wantsFire && gun.ammo > 0) {
        const cyclePhase = (this.reload.elapsed - this.reload.lead) / SHOTGUN_SHELL_CYCLE_TIME;
        this.recoverDuration = cyclePhase > 0.135 && cyclePhase < SHOTGUN_SHELL_INSERT_FRACTION ? 0.14 : 0.1;
        this.reload = null;
        this.recover = this.recoverDuration;
        this.fireBuffer = Math.max(this.recover, this.cooldown) + 0.06;
        sim.emit('ready', { weapon: gun.name, recover: this.recover });
      } else {
        this.cycleReload(sim, dt);
        return;
      }
    }
    if (this.recover) return;
    if (wantsFire && this.cooldown <= 1e-7 && player.sprint < 0.21) {
      if (!this.burst) this.fireBuffer = 0;
      if (gun.ammo || unlimited) {
        if (!unlimited) gun.ammo--;
        if (isSmg) this.burst = !unlimited && !gun.ammo ? 0 : this.burst ? this.burst - 1 : 2;
        const period = isSmg && !this.burst ? 0.16 : gun.period;
        this.cooldown = (this.cooldown <= -dt ? 0 : this.cooldown) + period;
        gun.age = 0;
        gun.steady = Math.pow(0.8, sim.arcade?.perks?.steady || 0);
        fireWeaponShot(sim, gun.name, unlimited ? gun.capacity : gun.ammo, this.heat, this.random);
        this.heat = Math.min(1, this.heat + (isSmg ? 0.14 : isMarksman ? 0.32 : 0.173));
        return;
      }
      this.fireBuffer = this.burst = 0;
      if (edge.fire) sim.emit('dry', { weapon: gun.name });
    }
    if (unlimited) this.reloadBuffer = 0;
    const autoReload = sim.options.autoReload && !gun.ammo && gun.age > (isShotgun ? 0.65 : isMarksman ? 0.27 : 0.18);
    if (
      !unlimited &&
      !this.burst &&
      (this.reloadBuffer > 0 || autoReload) &&
      gun.ammo < gun.capacity &&
      gun.reserve &&
      gun.age >= (isShotgun ? 0.59 : isMarksman ? 0.182 : 0.08)
    )
      this.beginReload(sim);
    if (gun.ammo === gun.capacity || !gun.reserve) this.reloadBuffer = 0;
  }

  /** Writes the values the viewmodel animation reads for this frame into `pose`. */
  snapshot(player: any, time: number, steadyPerks = 0): void {
    const reload = this.reload;
    const gun = this.gun;
    const swap = this.swap;
    const mantleTime = player.mantle?.t;
    const mantleRaise = mantleTime == null ? 0 : smoothstepUnit(Math.min(1, mantleTime / 0.41, (1 - mantleTime) / 0.452));
    Object.assign(this.pose, {
      time: time,
      weapon: gun.name,
      ammo: this.unlimited ? gun.capacity : gun.ammo,
      shotAge: gun.age,
      unlimited: this.unlimited,
      reloadDuration: reload ? reload.duration / reload.rate : 0,
      spread: weaponSpreadRadius(gun.name, player, this.heat, Math.pow(0.8, steadyPerks)),
      brace: player.shoulder.value,
      breath: player.gait.breath,
      carry: player.carry,
      leanForward: player.leanForward.value,
      grounded: player.grounded,
      vy: player.vy,
      suspension: player.suspension.value,
      landing: player.landing,
      ads: player.ads,
      sight: player.sight,
      descent: player.descent.value,
      sprint: player.sprint,
      run: player.run,
      phase: player.gait.phase,
      strafe: player.strafe,
      gaitX: player.gait.gaitX,
      gaitY: player.gait.gaitY,
      accelX: player.gait.accelX,
      accelZ: player.gait.accelZ,
      stride: player.gait.stride,
      stepSide: player.gait.stepSide,
      swayX: player.swayX,
      swayY: player.swayY,
      land: player.land,
      crouch: player.crouch,
      jump: player.jump,
      raise: Math.max(mantleRaise, player.wallCarry ?? player.raise ?? 0),
      recoil: Math.exp(-gun.age * gun.settle) * gun.lift * (gun.steady ?? 1),
      recoilSide: player.recoilSide,
      inertiaX: player.inertiaX.value,
      inertiaY: player.inertiaY.value,
      reload: reload ? clampSim(reload.elapsed / reload.duration, 0, 1) : 0,
      reloadAge: reload?.age || 0,
      reloadLead: reload?.lead || 0,
      reloadTail: reload?.tail || 0,
      recover: this.recover / this.recoverDuration,
      reloadEmpty: reload?.empty || false,
      reloadLast: reload?.last || false,
      swap: swap
        ? smoothstepUnit(clampSim(swap.t < swap.down ? swap.t / swap.down : 1 - (swap.t - swap.down) / swap.up, 0, 1))
        : 0,
      melee: this.swing?.progress || 0,
    });
  }
}
