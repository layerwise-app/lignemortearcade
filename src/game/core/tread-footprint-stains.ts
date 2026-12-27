import { Vector3 } from 'three';
import type { Mesh } from 'three';
import { BOOT_PRINT_ATLAS_VARIANTS, BOOT_PRINT_MAX_LIVE, BOOT_PRINT_QUADS_ACROSS, BOOT_PRINT_QUADS_ALONG, BOOT_PRINT_RAY_DOWN, BOOT_PRINT_ROW_STOPS, BOOT_PRINT_WEAR_LEVELS, FOOT_JOINT_INDICES, bootAbs, bootCeil, bootClampUnit, bootFloor, bootMax, createBootPrintMesh, createBootPrintTransferMaterial, isInFiredLeakPuddle, projectBootPrintPoint } from './boot-print-transfer';
import { zombieFootfallIndex } from './zombie-rig-body-pose';
import { resolveFootstepSurface } from './train-glass-station-fire';

/** Wetness and blood carried by one third (heel, arch, toe) of a sole. */
interface SoleSection {
  wet: number;
  blood: number;
  point: any;
}

/** What one foot remembers between steps: the last plant and what its sole carries. */
interface FootStainState {
  serial: number;
  next: number;
  last: Vector3;
  sections: SoleSection[];
  yaw?: number;
  lastTime?: number;
}

/**
 * Builds one footprint: samples the ground under a planted sole on a grid and keeps the quads whose
 * section carries a stain. `sectionStains` has one entry (or a hole) per sole section.
 */
export function buildFootprintStainPrint(contact: any, raycast: any, sectionStains: any[], time: number) {
  const grid: any[] = [];
  for (let row = 0; row <= BOOT_PRINT_QUADS_ALONG; row++)
    for (let column = 0; column <= BOOT_PRINT_QUADS_ACROSS; column++) {
      const hit = projectBootPrintPoint(contact, column / BOOT_PRINT_QUADS_ACROSS, BOOT_PRINT_ROW_STOPS[row], raycast);
      grid.push(hit && !hit.water ? hit : null);
    }
  const quads: any[] = [];
  if (
    sectionStains[0] === sectionStains[1] &&
    sectionStains[0] === sectionStains[2] &&
    grid.every((point) => point && bootAbs(point.offset ?? 0) < 8e-4)
  ) {
    const lastIndex = grid.length - 1;
    quads.push({ zone: sectionStains[0], corners: [0, lastIndex - BOOT_PRINT_QUADS_ACROSS, lastIndex, BOOT_PRINT_QUADS_ACROSS] });
  } else
    for (let row = 0; row < BOOT_PRINT_QUADS_ALONG; row++)
      for (let column = 0; column < BOOT_PRINT_QUADS_ACROSS; column++) {
        const corner = row * (BOOT_PRINT_QUADS_ACROSS + 1) + column;
        const stain = sectionStains[row >> 1];
        const corners = [corner, corner + BOOT_PRINT_QUADS_ACROSS + 1, corner + BOOT_PRINT_QUADS_ACROSS + 2, corner + 1];
        if (stain && corners.every((index) => grid[index])) quads.push({ zone: stain, corners: corners });
      }
  const stains = new Set(quads.map((quad) => quad.zone));
  return { time: time, side: contact.side, variant: contact.serial & 1, grid: grid, quads: quads, stains: stains };
}

/** Rewrites the dynamic footprint mesh from the list of live prints. */
export function writeFootprintStainMesh(mesh: Mesh, prints: any[]) {
  const geometry = mesh.geometry;
  const { position: position, normal: normal, uv: uv } = geometry.attributes as any;
  let vertex = 0;
  for (const { side: side, variant: variant, grid: grid, quads: quads } of prints)
    for (const { zone: stain, corners: corners } of quads) {
      if (!stain.level) continue;
      const atlasRow = variant + (stain.blood ? 2 : 0);
      for (const corner of corners) {
        const point = grid[corner];
        const pointNormal = point.normal;
        position.setXYZ(vertex, point.x, point.y + 0.0017, point.z);
        normal.setXYZ(vertex, pointNormal.x, pointNormal.y, pointNormal.z);
        const across = (corner % (BOOT_PRINT_QUADS_ACROSS + 1)) / BOOT_PRINT_QUADS_ACROSS;
        const along = BOOT_PRINT_ROW_STOPS[bootFloor(corner / (BOOT_PRINT_QUADS_ACROSS + 1))];
        uv.setXY(
          vertex,
          (stain.level - 1 + (side < 0 ? 1 - across : across)) / BOOT_PRINT_WEAR_LEVELS,
          (atlasRow + along) / BOOT_PRINT_ATLAS_VARIANTS,
        );
        vertex++;
      }
    }
  geometry.userData.dynamicCount = vertex;
  geometry.setDrawRange(0, (vertex / 4) * 6);
  position.needsUpdate = normal.needsUpdate = uv.needsUpdate = true;
  mesh.visible = vertex > 0;
}

export function createFootStainState(): FootStainState {
  return {
    serial: -1,
    next: 0,
    last: new Vector3(0, Infinity, 0),
    sections: Array.from({ length: 3 }, () => ({ wet: 0, blood: 0, point: null })),
  };
}

/** Maps a 0..1 stain amount to its atlas intensity level (0 = nothing to draw). */
export function footprintStainLevel(amount: number) {
  return bootCeil(bootClampUnit((amount - 0.102) / 0.898) * BOOT_PRINT_WEAR_LEVELS);
}

/**
 * Advances one foot for a planted contact: picks up water and blood from the ground and, on a new
 * step, leaves a print (returned, or handed to `printer` when one is given).
 */
export function advanceFootStainContact(foot: any, contact: any, state: any, raycast: any, damage: any, printer?: any) {
  const isNewStep = foot.serial !== contact.serial;
  if (!isNewStep && state.time < foot.next) return;
  const leavesPrint = isNewStep && !contact.initial && foot.last.distanceToSquared(contact.sole) > 0.0025;
  const resample = isNewStep || bootAbs(contact.yaw - foot.yaw) > 0.06;
  if (resample) foot.yaw = contact.yaw;
  foot.serial = contact.serial;
  foot.next = state.time + 0.26;
  if (isNewStep) foot.last.copy(contact.sole);
  const sectionStains: any[] = [];
  for (let index = 0; index < 3; index++) {
    const section = foot.sections[index];
    if (resample) section.point = projectBootPrintPoint(contact, 0.5, BOOT_PRINT_ROW_STOPS[index * 2 + 1], raycast);
    const point = section.point;
    if (!point) continue;
    if (point.water || isInFiredLeakPuddle(state, point) || (!raycast && state.nav.material(point.x, point.z) === 'water')) {
      section.wet = 1;
      section.blood = 0;
      continue;
    }
    const groundBlood = damage?.bloodAt?.(point.x, point.y, point.z) ?? 0;
    if (leavesPrint && groundBlood < 0.35) {
      const isBlood = section.blood > 0.102;
      const amount = isBlood ? section.blood : section.wet;
      const level = footprintStainLevel(amount);
      if (level) {
        const sameAsFirst = sectionStains[0]?.amount === amount && sectionStains[0].blood === isBlood;
        sectionStains[index] = sameAsFirst ? sectionStains[0] : { blood: isBlood, amount: amount, level: level };
      }
      section.wet *= 0.733;
      section.blood *= 0.734;
    }
    section.blood = bootMax(section.blood, groundBlood);
  }
  if (sectionStains.length) {
    if (printer && raycast?.visit) printer.print(raycast, contact, sectionStains, BOOT_PRINT_ROW_STOPS, state.time);
    else return buildFootprintStainPrint(contact, raycast, sectionStains, state.time);
  }
}

/** Leaves prints under the feet of walking enemies near the camera (at most 8 steps per call). */
export function printEnemyFootprintStains(
  state: any,
  view: any,
  raycast: any,
  damage: any,
  models: Map<any, any>,
  enemySteps: WeakMap<object, any>,
  printer: any,
) {
  const eye = view?.camera?.position || state.camera;
  const rangeSquared = view?.values?.[183] < 1 ? 64 : 169;
  let budget = 8;
  for (const enemy of state.enemies) {
    if (
      enemy.death >= 0 ||
      enemy.entry ||
      enemy.tilt ||
      enemy.airborne ||
      enemy.speed < 0.26 ||
      enemy.crawl > 0.5 ||
      (enemy.x - eye.x) ** 2 + (enemy.z - eye.z) ** 2 > rangeSquared
    )
      continue;
    const bones = models.get(enemy.id)?.bones;
    if (!bones) continue;
    const step = zombieFootfallIndex(enemy);
    const footIndex = step & 1;
    let tracked = enemySteps.get(enemy);
    if (!tracked) {
      tracked = { step: step, feet: [createFootStainState(), createFootStainState()] };
      enemySteps.set(enemy, tracked);
      continue;
    }
    if (tracked.step === step) continue;
    tracked.step = step;
    const footBone = bones[FOOT_JOINT_INDICES[footIndex]];
    if (!footBone || footBone.userData?.retired) continue;
    const boneMatrix = footBone.matrixWorld.elements;
    const sole = new Vector3(boneMatrix[12], boneMatrix[13] + 0.055, boneMatrix[14]);
    const ground = raycast(sole, BOOT_PRINT_RAY_DOWN, 0.245);
    if (!ground || ground.normal.y < 0.85) continue;
    sole.y += 0.001 - ground.distance;
    const yaw = Math.atan2(-boneMatrix[8], -boneMatrix[10]);
    const contact = { side: footIndex ? -1 : 1, serial: step, yaw: yaw, sole: sole, tilt: 0 };
    const foot = tracked.feet[footIndex];
    const elapsed = state.time - (foot.lastTime ?? state.time);
    foot.lastTime = state.time;
    const impact = enemy.lastImpact;
    const bleedingLeg =
      impact?.zone === 'leg' &&
      state.time - impact.time < 2.8 &&
      (footIndex === 0 ? 1 : -1) === enemy.hitSide &&
      impact.armor !== 'blocked';
    for (const section of foot.sections) {
      section.blood *= Math.exp(-elapsed * 0.076);
      section.wet *= Math.exp(-elapsed * 0.16);
    }
    if (bleedingLeg) {
      const fresh = 0.34 + 0.61 * bootClampUnit(1 - (state.time - impact.time) / 2.8);
      foot.sections[1].blood = bootMax(foot.sections[1].blood, fresh * 0.66);
      foot.sections[2].blood = bootMax(foot.sections[2].blood, fresh);
    }
    advanceFootStainContact(foot, contact, state, raycast, damage, printer);
    if (--budget <= 0) break;
  }
}

/**
 * Footprint system: tracks what the player's (and nearby enemies') soles carry and draws the wet
 * and bloody prints they leave, fading them over time.
 */
export function createTreadFootprintStains(rig: any, damage: any, printer: any, models: any) {
  const root = createBootPrintMesh(createBootPrintTransferMaterial(rig.tread));
  const prints: any[] = [];
  let lastGait: any;
  let lastTime: any;
  let feet: any[];
  let nextFadeTime: number;
  let enemySteps: WeakMap<object, any>;
  function reset() {
    lastGait = lastTime = undefined;
    enemySteps = new WeakMap();
    feet = rig.contacts.map(createFootStainState);
    prints.length = 0;
    nextFadeTime = 0;
    root.visible = false;
    root.geometry.userData.dynamicCount = 0;
    root.geometry.setDrawRange(0, 0);
  }
  function update(state: any, frameDelta: number, view: any, raycast: any) {
    const gait = state.player.gait;
    if (gait !== lastGait || state.time < lastTime) reset();
    if (state.time === lastTime) return;
    const dt = lastTime === undefined ? frameDelta : state.time - lastTime;
    lastTime = state.time;
    lastGait = gait;
    let dirty = false;
    if (prints.length && lastTime >= nextFadeTime) {
      nextFadeTime = lastTime + 0.12;
      for (let index = prints.length - 1; index >= 0; index--) {
        const print = prints[index];
        const age = lastTime - print.time;
        let visible = false;
        for (const stain of print.stains) {
          const fade = bootClampUnit((age / (stain.blood ? 67 : 23) - 0.14) / 0.86);
          const level = footprintStainLevel(stain.amount * (1 - fade));
          if (level !== stain.level) {
            stain.level = level;
            dirty = true;
          }
          if (level) visible = true;
        }
        if (!visible) prints.splice(index, 1);
      }
    }
    const exposed = view?.cover?.exposed;
    const wetKeep = Math.exp(-dt * (exposed ? 2.34 : 0.066));
    const bloodKeep = Math.exp(-dt * (exposed ? 0.52 : 0.019));
    for (let index = 0; index < feet.length; index++) {
      const foot = feet[index];
      const contact = rig.contacts[index];
      let inWater = false;
      for (const event of state.events)
        if (
          (event.type === 'land' || (event.type === 'step' && event.side === contact.side)) &&
          resolveFootstepSurface(state, event) === 'water'
        )
          inWater = true;
      for (const section of foot.sections) {
        section.wet = inWater ? 1 : exposed ? 1 - (1 - section.wet) * wetKeep : section.wet * wetKeep;
        section.blood *= inWater ? 0.12 : bloodKeep;
      }
      if (!state.player.grounded || !contact.planted) continue;
      const print = advanceFootStainContact(foot, contact, state, raycast, damage, printer);
      if (print?.quads.length) {
        if (prints.length === BOOT_PRINT_MAX_LIVE) prints.shift();
        prints.push(print);
        dirty = true;
      }
    }
    if (dirty) writeFootprintStainMesh(root, prints);
    if (models && printer && raycast?.visit) printEnemyFootprintStains(state, view, raycast, damage, models, enemySteps, printer);
  }
  reset();
  return { root: root, update: update, reset: reset };
}
