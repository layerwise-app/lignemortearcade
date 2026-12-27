import { addScaledPoint3, clampSim, clonePoint3, horizontalDistance, smoothstepUnit, viewDirectionFromAngles } from './sim-math-box-colliders';
import { FLARE_BLAST_RADIUS, FLARE_GRAVITY, FLARE_LIFETIME, FLARE_RELEASE_TIME, FLARE_SURFACE_SKIN, FLARE_THROW_COOLDOWN, FLARE_THROW_DURATION, WORLD_DOWN_DIRECTION, WORLD_UP_DIRECTION } from './wave-director';

interface FlareVec3 {
  x: number;
  y: number;
  z: number;
}

/** True when a point has no floor under it or has sunk below the walkable ground. */
export function isFlarePointBelowFloor(sim: any, x: number, y: number, z: number): boolean {
  const ground = sim.nav.ground(x, z);
  return !Number.isFinite(ground) || y < ground - 0.21;
}

/** Creates a flare leaving the player's hand, pulled back out of any wall, and emits "throw". */
export function spawnThrownSignalFlare(sim: any, id: number): any {
  const camera = sim.camera;
  const player = sim.player;
  const forward = viewDirectionFromAngles(camera);
  const sinYaw = Math.sin(camera.yaw);
  const cosYaw = Math.cos(camera.yaw);
  const sinRoll = Math.sin(camera.roll);
  const cosRoll = Math.cos(camera.roll);
  const up = {
    x: sinYaw * forward.y * cosRoll - cosYaw * sinRoll,
    y: Math.cos(camera.pitch) * cosRoll,
    z: cosYaw * forward.y * cosRoll + sinYaw * sinRoll,
  };
  const offsetX = 0.28 * forward.x - 0.16 * (cosYaw * cosRoll + sinYaw * forward.y * sinRoll) - 0.19 * up.x;
  const offsetY = 0.28 * forward.y - 0.16 * Math.cos(camera.pitch) * sinRoll - 0.19 * up.y;
  const offsetZ = 0.28 * forward.z - 0.16 * (-sinYaw * cosRoll + cosYaw * forward.y * sinRoll) - 0.19 * up.z;
  const offsetLength = Math.hypot(offsetX, offsetY, offsetZ);
  const offsetDir = { x: offsetX / offsetLength, y: offsetY / offsetLength, z: offsetZ / offsetLength };
  const blocker = sim.trace(camera, offsetDir, offsetLength + FLARE_SURFACE_SKIN);
  let reach = blocker ? Math.max(0, blocker.distance - FLARE_SURFACE_SKIN) : offsetLength;
  let origin = addScaledPoint3(camera, offsetDir, reach);
  while (reach > 0 && isFlarePointBelowFloor(sim, origin.x, origin.y, origin.z)) {
    reach = Math.max(0, reach - FLARE_SURFACE_SKIN);
    origin = addScaledPoint3(camera, offsetDir, reach);
  }
  const flare = {
    ...origin,
    id: id,
    life: FLARE_LIFETIME,
    age: 0,
    brightness: 0.52,
    resting: false,
    vx: 10.7 * forward.x + 0.47 * player.vx,
    vy: 10.7 * forward.y + 2.15 + 0.28 * player.vy,
    vz: 10.7 * forward.z + 0.47 * player.vz,
    axis: up,
  };
  const speed = Math.hypot(flare.vx, flare.vy, flare.vz);
  sim.emit('throw', {
    id: id,
    pos: origin,
    dir: { x: flare.vx / speed, y: flare.vy / speed, z: flare.vz / speed },
  });
  return flare;
}

/** Reflects a flare's velocity off a surface, decides whether it starts rolling, and emits "bounce". */
export function bounceSignalFlareOffSurface(sim: any, flare: any, path: any, normal: FlareVec3, material: string): void {
  path.contact = true;
  const impactSpeed = Math.max(0, -flare.vx * normal.x - flare.vy * normal.y - flare.vz * normal.z);
  const soft = material === 'water' || material === 'gravel';
  const floorLike = normal.y > 0.55;
  const rebound = impactSpeed * (soft ? 0.14 : floorLike ? 0.29 : 0.42);
  const keep = soft ? 0.42 : floorLike ? 0.63 : 0.77;
  flare.vx = (flare.vx + impactSpeed * normal.x) * keep + rebound * normal.x;
  flare.vy = (flare.vy + impactSpeed * normal.y) * keep + rebound * normal.y;
  flare.vz = (flare.vz + impactSpeed * normal.z) * keep + rebound * normal.z;
  path.rolling = floorLike && rebound < 0.59;
  if (path.rolling) {
    path.support = normal;
    path.drag = soft ? 8.6 : 4.85;
    flare.vy = 0;
  }
  if (impactSpeed > 0.74 && flare.age >= path.nextBounce) {
    path.nextBounce = flare.age + 0.06;
    sim.emit('bounce', {
      id: flare.id,
      pos: clonePoint3(flare),
      normal: clonePoint3(normal),
      material: material,
      strength: clampSim(impactSpeed / 6, 0.1, 1),
    });
  }
}

/** Advances a flare's tumble (or its roll along the supporting surface) and recomputes its long axis. */
export function updateSignalFlareSpinAxis(flare: any, path: any, dt: number, speed: number): void {
  if (path.settled) return;
  if (path.rolling) {
    const support = path.support;
    path.yaw += dt * speed * 1.17;
    const spinError =
      Math.atan2(support.y, support.x * Math.sin(path.yaw) + support.z * Math.cos(path.yaw)) - path.spin;
    const wrappedError = spinError - Math.PI * Math.round(spinError / Math.PI);
    path.spin += clampSim(wrappedError, -dt * 14, dt * 14);
    if (flare.resting && Math.abs(wrappedError) <= dt * 14) path.settled = true;
  } else path.spin += dt * 13.6;
  const sinSpin = Math.sin(path.spin);
  const cosSpin = Math.cos(path.spin);
  const sinYaw = Math.sin(path.yaw);
  const cosYaw = Math.cos(path.yaw);
  const roll = path.roll * Math.max(0, 1 - flare.age * 4);
  const sinRoll = Math.sin(roll);
  const cosRoll = Math.cos(roll);
  flare.axis = {
    x: -sinSpin * sinYaw - cosSpin * cosYaw * sinRoll,
    y: cosSpin * cosRoll,
    z: -sinSpin * cosYaw + cosSpin * sinYaw * sinRoll,
  };
}

/** One fixed step of flare flight: gravity or rolling drag, swept collision, bouncing and coming to rest. */
export function stepSignalFlarePhysics(sim: any, flare: any, path: any, dt: number): void {
  if (flare.resting) return updateSignalFlareSpinAxis(flare, path, dt, 0);
  path.contact = false;
  if (path.rolling) {
    const groundSpeed = Math.hypot(flare.vx, flare.vz);
    const damping = Math.max(0, 1 - (dt * path.drag) / Math.max(0.001, groundSpeed));
    flare.vx *= damping;
    flare.vz *= damping;
  } else flare.vy -= FLARE_GRAVITY * dt;
  const speed = Math.hypot(flare.vx, flare.vy, flare.vz);
  if (speed > 1e-5) {
    const dir = { x: flare.vx / speed, y: flare.vy / speed, z: flare.vz / speed };
    const travel = speed * dt;
    let hit: any = sim.trace(flare, dir, travel + FLARE_SURFACE_SKIN * 3);
    if (!hit && dir.y < 0 && sim.raycast) {
      const height = flare.y - sim.nav.ground(flare.x, flare.z);
      if (height > 0 && height <= FLARE_SURFACE_SKIN - travel * dir.y && !sim.trace(flare, WORLD_DOWN_DIRECTION, height + 0.22))
        hit = { distance: -height / dir.y, normal: WORLD_UP_DIRECTION, material: sim.nav.material(flare.x, flare.z) };
    }
    const normal = hit?.normal;
    const approach = normal ? -(dir.x * normal.x + dir.y * normal.y + dir.z * normal.z) : 0;
    const contactDistance = approach > 0 ? hit.distance - FLARE_SURFACE_SKIN / Math.max(1 / 3, approach) : Infinity;
    const next = addScaledPoint3(flare, dir, clampSim(contactDistance, 0, travel));
    if (isFlarePointBelowFloor(sim, next.x, next.y, next.z))
      if (isFlarePointBelowFloor(sim, flare.x, next.y, flare.z)) bounceSignalFlareOffSurface(sim, flare, path, WORLD_UP_DIRECTION, 'gravel');
      else {
        const wallNormal = isFlarePointBelowFloor(sim, next.x, next.y, flare.z)
          ? { x: -Math.sign(dir.x), y: 0, z: 0 }
          : { x: 0, y: 0, z: -Math.sign(dir.z) };
        bounceSignalFlareOffSurface(sim, flare, path, wallNormal, 'concrete');
      }
    else {
      flare.x = next.x;
      flare.y = next.y;
      flare.z = next.z;
      if (contactDistance <= travel) {
        const pushOut = Math.max(0, FLARE_SURFACE_SKIN - hit.distance * approach) + 5e-4;
        const pushedX = flare.x + normal.x * pushOut;
        const pushedY = flare.y + normal.y * pushOut;
        const pushedZ = flare.z + normal.z * pushOut;
        if (!isFlarePointBelowFloor(sim, pushedX, pushedY, pushedZ) && !sim.trace(flare, normal, pushOut)) {
          flare.x = pushedX;
          flare.y = pushedY;
          flare.z = pushedZ;
        }
        bounceSignalFlareOffSurface(sim, flare, path, normal, hit.material);
      }
    }
  }
  if (path.rolling) {
    const floor = sim.trace(flare, WORLD_DOWN_DIRECTION, 0.062);
    if (floor && floor.normal.y > 0.55) {
      path.support = floor.normal;
      const lift = clampSim(FLARE_SURFACE_SKIN / floor.normal.y - floor.distance, -0.024, 0.024);
      if (!isFlarePointBelowFloor(sim, flare.x, flare.y + lift, flare.z) && (lift < 0 || !sim.trace(flare, WORLD_UP_DIRECTION, lift)))
        flare.y += lift;
      if (Math.hypot(flare.vx, flare.vz) < 0.11) {
        flare.vx = flare.vz = 0;
        flare.resting = true;
      }
    } else path.rolling = false;
  }
  if (!flare.resting) {
    path.confined =
      speed < 0.2 && (path.contact || sim.trace(flare, WORLD_DOWN_DIRECTION, 0.06)) ? path.confined + dt : 0;
    if (path.confined >= 0.085 || (flare.y < sim.nav.ground(flare.x, flare.z) - 0.19 && speed < 0.15)) {
      path.rolling = flare.resting = true;
      path.support ||= WORLD_UP_DIRECTION;
      flare.vx = flare.vy = flare.vz = 0;
    }
  }
  updateSignalFlareSpinAxis(flare, path, dt, speed);
}

/** Blast damage of a detonating flare on one enemy, from its exposed body shapes; null when out of range or shielded. */
export function computeFlareBlastHit(sim: any, pos: FlareVec3, enemy: any, shapes: Iterable<any>): any {
  const nearestY = clampSim(pos.y, enemy.y, enemy.y + 1.45);
  const distance = Math.hypot(pos.x - enemy.x, pos.y - nearestY, pos.z - enemy.z);
  if (distance >= FLARE_BLAST_RADIUS) return null;
  let exposure = 0;
  let best: any;
  for (const shape of shapes) {
    const { a: start, b: end, zone: zone, radius: radius } = shape;
    if (zone === 'arm') continue;
    const toX = (start.x + end.x) * 0.5 - pos.x;
    const toY = (start.y + end.y) * 0.5 - pos.y;
    const toZ = (start.z + end.z) * 0.5 - pos.z;
    const toLength = Math.max(0.001, Math.hypot(toX, toY, toZ));
    const dir = { x: toX / toLength, y: toY / toLength, z: toZ / toLength };
    if (sim.trace(pos, dir, toLength)) continue;
    const weight = zone === 'gut' ? 0.3 : zone === 'chest' ? 0.28 : zone === 'head' ? 0.1 : 0.08;
    exposure += weight;
    if (!best || best.weight < weight)
      best = {
        e: enemy,
        weight: weight,
        zone: zone === 'head' ? 'chest' : zone,
        dir: dir,
        pos: addScaledPoint3(pos, dir, Math.max(0, toLength - radius)),
      };
  }
  if (!best) return null;
  const falloff = 1 - smoothstepUnit(clampSim((distance - 0.84) / (FLARE_BLAST_RADIUS - 0.84), 0, 1));
  best.amount = Math.round(230 * falloff * Math.min(1, exposure));
  return best.amount ? best : null;
}

/** The player's throwable signal flares: charges, the throw animation, live flares and how they lure enemies. */
export class SignalFlareSystem {
  active: any[] = [];
  paths = new Map<number, any>();
  charges = 2;
  cooldown = 0;
  serial = 0;
  elapsed = 0;
  get progress(): number {
    return this.elapsed / FLARE_THROW_DURATION;
  }
  ready(sim: any): boolean {
    const arsenal = sim.arsenal;
    return (
      this.charges > 0 &&
      !this.cooldown &&
      !sim.player.mantle &&
      !arsenal.swing &&
      !arsenal.swap &&
      sim.player.health > 0
    );
  }
  refill(): void {
    this.charges = Math.min(2, this.charges + 1);
  }
  /** Detonates a live flare that was shot (arcade only) and returns the enemies it damages. */
  burst(sim: any, flare: any, targets: Iterable<any>, weapon: any, dir: any): any[] {
    const index = this.active.indexOf(flare);
    if (!sim.arcade || index < 0) return [];
    this.active.splice(index, 1);
    this.paths.delete(flare.id);
    const ceiling = sim.trace(flare, WORLD_UP_DIRECTION, 0.1);
    const center = addScaledPoint3(flare, WORLD_UP_DIRECTION, ceiling ? Math.max(0, ceiling.distance - 0.005) : 0.1);
    const hits: any[] = [];
    let kills = 0;
    for (const { e: enemy, shapes: shapes } of targets) {
      if (enemy.death >= 0) continue;
      const blast = computeFlareBlastHit(sim, center, enemy, shapes);
      if (blast) {
        hits.push(blast);
        if (blast.amount >= enemy.health) kills++;
      }
    }
    sim.emit('detonate', {
      id: flare.id,
      pos: clonePoint3(flare),
      radius: FLARE_BLAST_RADIUS,
      weapon: weapon,
      dir: dir,
      hits: hits.length,
      kills: kills,
    });
    return hits;
  }
  tick(sim: any, throwPressed: any, dt: number): void {
    if (!this.cooldown && !this.active.length && !throwPressed) return;
    let justThrown: any;
    this.cooldown = Math.max(0, this.cooldown - dt);
    if (this.cooldown < 1e-8) this.cooldown = 0;
    if (this.elapsed || (throwPressed && this.ready(sim))) {
      if (!this.elapsed) {
        this.cooldown = FLARE_THROW_COOLDOWN;
        this.charges--;
        sim.arsenal.interrupt();
      }
      const previousElapsed = this.elapsed;
      this.elapsed += dt;
      if (previousElapsed + 1e-8 < FLARE_RELEASE_TIME && this.elapsed + 1e-8 >= FLARE_RELEASE_TIME) {
        const flare = spawnThrownSignalFlare(sim, ++this.serial);
        justThrown = flare;
        this.active.push(flare);
        this.paths.set(flare.id, {
          id: flare.id,
          flow: sim.nav.fork(),
          goal: null,
          nextGuide: 0.18,
          nextBounce: 0,
          spin: -sim.camera.pitch,
          yaw: sim.camera.yaw,
          roll: sim.camera.roll,
          rolling: false,
          drag: 0,
          confined: 0,
        });
      }
      if (this.elapsed >= FLARE_THROW_DURATION) this.elapsed = 0;
    }
    for (let index = this.active.length - 1; index >= 0; index--) {
      const flare = this.active[index];
      const path = this.paths.get(flare.id);
      if (flare === justThrown) continue;
      flare.age += dt;
      if (flare.age + 1e-8 >= flare.life) {
        this.active.splice(index, 1);
        this.paths.delete(flare.id);
        sim.emit('burnout', { id: flare.id, pos: clonePoint3(flare) });
        continue;
      }
      stepSignalFlarePhysics(sim, flare, path, dt);
      const ignite = 0.52 + 0.48 * smoothstepUnit(Math.min(1, flare.age / 0.092));
      const fade = smoothstepUnit(Math.min(1, (flare.life - flare.age) / 1.08));
      const flicker = 0.92 + 0.05 * Math.sin(29 * flare.age + flare.id) + 0.03 * Math.sin(48 * flare.age);
      flare.brightness = ignite * fade * flicker;
      if (flare.age >= path.nextGuide) {
        path.nextGuide = flare.resting && !sim.nav.train ? Infinity : flare.age + 0.13;
        const cell = path.flow.nearest(flare);
        if (cell >= 0) {
          path.goal = { x: path.flow.x(cell), z: path.flow.z(cell) };
          path.flow.guide(path.goal);
        }
      }
    }
  }
  /** Picks the flare path an enemy should be drawn to, or null when it ignores them. */
  attention(sim: any, enemy: any, playerDistance: number): any {
    if (!this.active.length || enemy.attack || playerDistance < 2.32 || sim.time < enemy.alertUntil) return null;
    if (
      enemy.lure &&
      enemy.guideIn > 0 &&
      this.active.some((flare: any) => flare.id === enemy.lure && flare.brightness > 0.29)
    )
      return this.paths.get(enemy.lure);
    const range =
      (enemy.type === 'brute' ? 12 : enemy.type === 'runner' ? 16 : 18) * (sim.director.hard ? 0.89 : 1);
    let chosen: any = null;
    let bestScore = Infinity;
    for (const flare of this.active) {
      const path = this.paths.get(flare.id);
      const noticeDelay = 0.24 + (enemy.seed % 13) * 0.019 + (enemy.type === 'brute' ? 0.28 : 0);
      if (!path.goal || flare.age < noticeDelay || flare.brightness < 0.29) continue;
      const distance = horizontalDistance(enemy, flare);
      if (distance > range * 1.25) continue;
      const cell = path.flow.nearest(enemy, true);
      if (cell < 0) continue;
      const effectiveDistance = Math.max(distance, path.flow.cost[cell] * 0.25);
      const score = effectiveDistance - (flare.id === enemy.lure ? 3.4 : 0) + flare.age * 0.34;
      if (effectiveDistance <= range + (flare.id === enemy.lure ? 2 : 0) && score < bestScore) {
        chosen = path;
        bestScore = score;
      }
    }
    return chosen;
  }
}
