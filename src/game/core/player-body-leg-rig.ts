import { Group, Quaternion, Vector3 } from 'three';
import { clampSim, dampToward, smoothstepUnit, wrapAngleSim } from './sim-math-box-colliders';
import { GAIT_RUN_SPEED, GAIT_WALK_SPEED, gaitStepLength } from './player-gait-cycle';

/** Ground contact of one boot, read by the footprint / tread effects. */
interface BootContact {
  side: number;
  sole: Vector3;
  yaw: number;
  tilt: number;
  serial: number;
  planted: boolean;
  initial: boolean;
}

/** One procedurally animated leg of the first-person body. */
interface BodyLeg {
  side: number;
  boot: any;
  thigh: any;
  shin: any;
  knee: any;
  hip: Vector3;
  ankle: Vector3;
  sole: Vector3;
  start: Vector3;
  goal: Vector3;
  approach: Vector3;
  contact: BootContact;
  yaw: number;
  pitch: number;
  startYaw: number;
  startPitch: number;
  goalYaw: number;
  tilt: number;
  goalTilt: number;
  startTilt: number;
  mode: string;
  landed: boolean;
  braced: boolean;
  age: number;
  phase: number;
  begin: number;
  stepLength: number;
  probe: number;
  duration: number;
  lift: number;
}

export const makeLegVector = () => new Vector3();
export const LEG_AXIS_DOWN = new Vector3(0, -1, 0);
export const LEG_AXIS_UP = new Vector3(0, 1, 0);
export const LEG_RIG_PI = Math.PI;
export const THIGH_LENGTH = 0.449;
export const SHIN_LENGTH = 0.43;
export const ANKLE_HEIGHT = 0.094;
export const lerpLegValue = (from: number, to: number, amount: number) => from + (to - from) * amount;
export const clampUnitPlayerBody = (value: number) => clampSim(value, 0, 1);
export const smoothUnit = (value: number) => smoothstepUnit(clampUnitPlayerBody(value));

/** Clones a clothing part; the left-side copy is mirrored with its triangle winding flipped. */
export function cloneBodyClothingPart(clothing: any, partName: string, side: number = 0): any {
  const part = clothing['body' + partName].clone();
  part.name = (side < 0 ? 'Left ' : side > 0 ? 'Right ' : '') + partName;
  if (side < 0)
    part.traverse((node: any) => {
      if (!node.isMesh) return;
      node.geometry = node.geometry.clone().scale(-1, 1, 1);
      const indices = node.geometry.index.array;
      for (let index = 0; index < indices.length; index += 3) {
        const second = indices[index + 1];
        indices[index + 1] = indices[index + 2];
        indices[index + 2] = second;
      }
    });
  return part;
}

export function createBodyLeg(root: Group, clothing: any, side: number): BodyLeg {
  const boot = cloneBodyClothingPart(clothing, 'Boot', side),
    thigh = cloneBodyClothingPart(clothing, 'Thigh', side),
    shin = cloneBodyClothingPart(clothing, 'Shin', side),
    knee = cloneBodyClothingPart(clothing, 'Knee', side);
  root.add(boot, thigh, shin, knee);
  return {
    side: side,
    boot: boot,
    thigh: thigh,
    shin: shin,
    knee: knee,
    hip: makeLegVector(),
    ankle: makeLegVector(),
    sole: makeLegVector(),
    start: makeLegVector(),
    goal: makeLegVector(),
    approach: makeLegVector(),
    contact: { side: side, sole: makeLegVector(), yaw: 0, tilt: 0, serial: 0, planted: false, initial: true },
    yaw: 0,
    pitch: 0,
    startYaw: 0,
    startPitch: 0,
    goalYaw: 0,
    tilt: 0,
    goalTilt: 0,
    startTilt: 0,
    mode: 'reset',
    landed: false,
    braced: false,
    age: 0,
    phase: 0,
    begin: 0,
    stepLength: 0.55,
    probe: 0,
  } as BodyLeg;
}

/** Starts a new foot motion from wherever the foot currently is. */
export function beginLegMotion(leg: BodyLeg, mode: string): void {
  leg.mode = mode;
  leg.landed = false;
  leg.age = leg.probe = 0;
  leg.start.copy(leg.sole);
  leg.startYaw = leg.yaw;
  leg.startPitch = leg.pitch;
  leg.startTilt = leg.tilt;
}

/** Plants the foot on its goal and records a new ground contact. */
export function plantLegOnGoal(leg: BodyLeg): void {
  leg.mode = 'floor';
  leg.landed = false;
  leg.sole.copy(leg.goal);
  leg.yaw = leg.goalYaw;
  leg.tilt = leg.goalTilt;
  leg.pitch = 0;
  leg.age = 0;
  leg.contact.sole.copy(leg.sole);
  leg.contact.tilt = leg.tilt;
  leg.contact.initial = false;
  leg.contact.serial++;
}

/**
 * Builds the visible first-person body (pelvis, vest and two legs) and returns
 * its updater, which steps the feet procedurally from the player's gait and
 * solves the knees with two-bone IK.
 */
export function createPlayerBodyRig(models: any) {
  const root = new Group();
  root.name = 'Field uniform';
  const clothing = models.clothing,
    pelvis = cloneBodyClothingPart(clothing, 'Pelvis'),
    vest = cloneBodyClothingPart(clothing, 'Vest');
  root.add(pelvis, vest);
  const legs = [createBodyLeg(root, clothing, -1), createBodyLeg(root, clothing, 1)],
    forward = makeLegVector(),
    right = makeLegVector(),
    moveDir = makeLegVector(),
    pelvisPos = makeLegVector(),
    scratchA = makeLegVector(),
    scratchB = makeLegVector(),
    lastPlayerPos = makeLegVector(),
    probeOrigin = makeLegVector(),
    footForward = makeLegVector(),
    pivotOffset = makeLegVector(),
    boneDir = makeLegVector(),
    kneeDir = makeLegVector(),
    pivotFlat = makeLegVector(),
    twistQuat = new Quaternion();
  let lastGait: any,
    lastTime: any,
    hipDrop = 0,
    airLeadSide = 1,
    brakeTimer = 0,
    speed: number,
    strideLength: number,
    slopeAhead: number,
    forwardMove: number,
    sideMove: number,
    dt: number,
    player: any,
    nav: any,
    traceDown: any,
    bodyYaw: number,
    bodyTwist = 0,
    runBlend: number;

  function reset(): void {
    lastGait = undefined;
    lastTime = undefined;
    hipDrop = bodyTwist = brakeTimer = 0;
    for (const leg of legs) {
      leg.mode = 'reset';
      leg.braced = false;
      leg.contact.planted = false;
    }
  }

  /** Floor height under a point, refined by a ray against the detailed scene when available. */
  function floorHeight(x: number, z: number): number {
    const groundY = nav.ground(x, z);
    if (!Number.isFinite(groundY) || Math.abs(groundY - player.y) > 0.96) return player.y;
    if (!traceDown) return groundY;
    probeOrigin.set(x, groundY + 0.364, z);
    const hit = traceDown(probeOrigin, LEG_AXIS_DOWN, 0.563);
    return hit && hit.normal.y > 0.45 ? probeOrigin.y - hit.distance : groundY;
  }

  /** Chooses where the foot lands near `target`, searching for flat footing, and its tilt. */
  function aimFoot(leg: BodyLeg, target: Vector3, yaw: number): void {
    leg.goal.copy(target);
    leg.goalYaw = yaw;
    footForward.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    let toeY: any, heelY: any, midY: any;
    const tries = traceDown ? 9 : 1;
    for (let attempt = 0; attempt < tries; attempt++) {
      const shift = attempt === 0 ? 0 : (attempt % 2 ? 1 : -1) * Math.ceil(attempt * 0.5) * 0.043;
      scratchA.copy(target).addScaledVector(footForward, shift);
      midY = floorHeight(scratchA.x, scratchA.z);
      toeY = floorHeight(scratchA.x + 0.198 * footForward.x, scratchA.z + 0.198 * footForward.z);
      heelY = floorHeight(scratchA.x - 0.074 * footForward.x, scratchA.z - 0.074 * footForward.z);
      if (Math.max(toeY, heelY, midY) - Math.min(toeY, heelY, midY) < 0.067) {
        leg.goal.copy(scratchA);
        break;
      }
      if (attempt === tries - 1) {
        midY = floorHeight(target.x, target.z);
        toeY = heelY = midY;
      }
    }
    leg.goalTilt = clampSim(Math.atan2(toeY - heelY, 0.272), -0.184, 0.184);
    const sinTilt = Math.sin(leg.goalTilt);
    leg.goal.y = 0.001 + Math.max(midY, toeY - 0.198 * sinTilt, heelY + 0.074 * sinTilt);
    leg.probe = 0.057;
  }

  /** Resting position of a foot while standing (written to the shared scratch vector). */
  function standSpot(leg: BodyLeg): Vector3 {
    const side = leg.side;
    return scratchB
      .copy(player)
      .addScaledVector(right, side * (0.159 + 0.023 * player.crouch))
      .addScaledVector(forward, -0.017 - 0.104 * side - 0.054 * player.crouch);
  }

  /** Predicted landing spot of a swinging foot for the rest of its step. */
  function strideTarget(leg: BodyLeg, phase: number): Vector3 {
    const side = leg.side,
      stance = 0.14 + 0.032 * player.crouch - 0.019 * runBlend + 0.016 * Math.abs(sideMove),
      reach =
        Math.min(0.372 + 0.024 * runBlend, strideLength * 0.466) * (0.98 - 0.2 * slopeAhead - 0.26 * Math.abs(sideMove)),
      width = clampSim(stance + 0.23 * Math.abs(sideMove), stance, 0.278),
      travel = (2 - phase) * strideLength,
      turn = clampSim(((-player.swayX * travel) / Math.max(1, speed)) * 0.82, -0.3, 0.3);
    scratchB
      .copy(right)
      .multiplyScalar(width * side)
      .addScaledVector(forward, -0.147 - 0.097 * player.crouch - 0.045 * sideMove * side)
      .addScaledVector(moveDir, reach + travel)
      .applyAxisAngle(LEG_AXIS_UP, turn)
      .add(player);
    return scratchB;
  }

  /** Signed distance of a point from the body centre line, positive on the leg's own side. */
  function outward(point: Vector3, leg: BodyLeg): number {
    return leg.side * ((point.x - player.x) * right.x + (point.z - player.z) * right.z);
  }

  /** Pushes a point sideways so the feet keep their lane; returns how far off it was. */
  function keepLane(point: Vector3, leg: BodyLeg, amount: number = 1): number {
    const offset = outward(point, leg),
      brakeWiden = (0.108 * smoothUnit(brakeTimer / 0.2) - 0.055) * Math.abs(sideMove),
      wanted = clampSim(offset, 0.138 - 0.017 * runBlend + brakeWiden, 0.52);
    point.addScaledVector(right, leg.side * (wanted - offset) * amount);
    return Math.abs(wanted - offset);
  }

  /** How far the foot is outside the radius the leg can reach from the hip. */
  function reachLimit(leg: BodyLeg): { x: number; z: number; over: number; radius: number } {
    const behind =
        (leg.sole.x - player.x) * forward.x + (leg.sole.z - player.z) * forward.z + 0.176 + 0.091 * player.crouch,
      sideways = outward(leg.sole, leg) - 0.102,
      raised = clampUnitPlayerBody((leg.sole.y - player.y) / 0.268),
      toeDown = 0.121 * clampSim(-leg.pitch * 1.6, 0, 1),
      radius = 0.45 + 0.103 * runBlend + 0.15 * player.crouch + 0.158 * raised + 0.084 * slopeAhead + toeDown;
    return { x: sideways, z: behind, over: Math.hypot(sideways, behind) - radius, radius: radius };
  }

  /** Moves the foot along its arc from start to target at progress 0..1. */
  function swingFoot(
    leg: BodyLeg,
    progress: number,
    lift: number,
    pitch: number,
    toeKick: number = 0,
    target: Vector3 = leg.goal,
  ): void {
    const arc = Math.sin(progress * LEG_RIG_PI),
      eased = smoothstepUnit(progress),
      rise = target.y - leg.start.y,
      stepDelay = 0.188 * smoothUnit(Math.abs(rise) / 0.187) * (1 - 0.523 * runBlend),
      travel = smoothUnit((progress - (rise > 0 ? stepDelay : 0)) / (1 - stepDelay));
    leg.sole.lerpVectors(leg.start, target, travel);
    leg.sole.y = leg.start.y + rise * eased + arc * (lift + Math.min(0.143, Math.abs(rise) * 0.34));
    leg.yaw = leg.startYaw + wrapAngleSim(leg.goalYaw - leg.startYaw) * eased;
    leg.pitch = lerpLegValue(leg.startPitch, pitch, eased) - toeKick * arc;
    leg.tilt = lerpLegValue(leg.startTilt, leg.goalTilt, eased);
  }

  /** Standing still: keeps the foot planted and shuffles it back under the body when it strays. */
  function settleFoot(leg: BodyLeg, snap: boolean): void {
    const restYaw = player.yaw - leg.side * (0.144 + 0.16 * player.crouch) - player.swayX * 0.055,
      restSpot = standSpot(leg),
      drift = Math.hypot(leg.sole.x - restSpot.x, leg.sole.z - restSpot.z),
      yawError = Math.abs(wrapAngleSim(leg.yaw - restYaw));
    if (snap) {
      aimFoot(leg, restSpot, restYaw);
      plantLegOnGoal(leg);
      leg.contact.initial = true;
    } else if (leg.mode === 'recover') {
      if (leg.probe <= 0 && leg.age < leg.duration * 0.5) aimFoot(leg, restSpot, restYaw);
      const progress = clampUnitPlayerBody(leg.age / leg.duration);
      swingFoot(leg, progress, leg.lift, 0);
      keepLane(leg.sole, leg, smoothUnit(leg.age / 0.093));
      if (progress >= 1) {
        if (keepLane(leg.goal, leg) > 0.023) aimFoot(leg, scratchB.copy(leg.goal), restYaw);
        plantLegOnGoal(leg);
      }
    } else if (leg.mode !== 'floor' || drift > 0.072 || yawError > 0.42 || outward(leg.sole, leg) < 0.131) {
      const otherLeg = legs[leg.side < 0 ? 1 : 0];
      if (leg.mode === 'floor') {
        const over = reachLimit(leg).over;
        if (
          (otherLeg.mode !== 'floor' && outward(leg.sole, leg) > 0.073 && over < 0.078) ||
          (otherLeg.mode === 'floor' && reachLimit(otherLeg).over > Math.max(over, -0.07))
        )
          return;
      }
      const grounded = clampUnitPlayerBody(1 - (leg.sole.y - player.y - 0.001) / 0.076);
      beginLegMotion(leg, 'recover');
      leg.duration = clampSim(0.092 + drift * 0.357, 0.135, 0.296);
      leg.lift = grounded * Math.min(0.108, 0.032 + drift * 0.134);
      aimFoot(leg, restSpot, restYaw);
    } else leg.pitch = dampToward(leg.pitch, 0, 24, dt);
  }

  /** Sudden stop with both feet in the air: drops the leading foot quickly to brace. */
  function braceStop(): void {
    const leftLeg = legs[0],
      rightLeg = legs[1];
    if (leftLeg.mode !== 'swing' || rightLeg.mode !== 'swing') return;
    const leg = player.gait.stepSide === leftLeg.side ? leftLeg : rightLeg;
    if (leg.phase >= 1 || (leg.braced && leg.age < 0.064)) return;
    leg.braced = true;
    const spot = standSpot(leg).lerp(leg.sole, 0.64);
    keepLane(spot, leg);
    aimFoot(leg, spot, leg.yaw);
    beginLegMotion(leg, 'brace');
    leg.duration = clampSim(0.023 + leg.sole.distanceTo(leg.goal) * 0.2, 0.036, 0.087);
  }

  /** Walking / running: stance and swing of one foot for its 0..2 phase in the gait cycle. */
  function stepFoot(leg: BodyLeg, phase: number): void {
    const footYaw = bodyYaw - leg.side * 0.089 - clampSim(sideMove * 0.271, -0.271, 0.271),
      heelStrike = 0.174 * forwardMove * clampSim(speed / 1.42, 0.25, 1),
      pushOff = forwardMove * clampSim(speed / 1.54, 0.24, 1);
    if (phase < leg.phase) {
      const laneError = keepLane(leg.goal, leg);
      if (leg.mode !== 'swing' || Math.hypot(leg.goal.x - leg.sole.x, leg.goal.z - leg.sole.z) > 3 * dt)
        aimFoot(leg, leg.sole, leg.yaw);
      else if (laneError > 0.023) aimFoot(leg, scratchB.copy(leg.goal), leg.goalYaw);
      plantLegOnGoal(leg);
      leg.pitch = heelStrike;
      leg.braced = false;
      leg.stepLength = strideLength;
    }
    const liftOff =
      clampSim(0.935 / Math.max(0.32, leg.stepLength), 1.028 - 0.4 * runBlend, 1.19) * (0.995 - 0.15 * slopeAhead);
    if (leg.mode !== 'swing') {
      const slowStance = phase < 1 && speed < GAIT_WALK_SPEED + 0.25,
        offset = outward(leg.sole, leg),
        otherLeg = legs[leg.side < 0 ? 1 : 0],
        crowded = offset < 0.026 && leg.sole.distanceToSquared(otherLeg.sole) < 0.16,
        misplaced = slowStance
          ? crowded || (brakeTimer && offset < 0.075) || offset > 0.55
          : offset < 0.045 || offset > 0.531;
      if (
        (!slowStance && phase >= liftOff && (!leg.landed || leg.age > 0.088)) ||
        misplaced ||
        reachLimit(leg).over > (slowStance ? 0.063 : 0.012) ||
        leg.mode !== 'floor'
      ) {
        beginLegMotion(leg, 'swing');
        leg.begin = phase;
      }
    }
    if (leg.mode === 'swing') {
      const progress = clampUnitPlayerBody((phase - leg.begin) / (2 - leg.begin)),
        target = strideTarget(leg, phase);
      if (leg.begin > 1.78) target.lerp(leg.start, smoothUnit((leg.begin - 1.78) / 0.18));
      if (!leg.age || (leg.probe <= 0 && progress < 0.7)) {
        aimFoot(leg, target, footYaw);
        if (!leg.age) leg.approach.copy(leg.goal);
      }
      leg.approach.lerp(leg.goal, Math.max(1 - Math.exp(-19 * dt), smoothUnit((progress - 0.75) * 4)));
      const baseLift = 0.069 + 0.106 * runBlend + 0.031 * player.crouch - 0.024 * Math.abs(sideMove),
        lateStart = 1 - smoothUnit((leg.begin - 1.39) / 0.61),
        lift = baseLift * clampSim(speed / 1.17, 0.23, 1) + 0.083 * slopeAhead;
      swingFoot(
        leg,
        progress,
        lift * lateStart,
        heelStrike,
        pushOff * lateStart * (0.214 + 0.208 * runBlend),
        leg.approach,
      );
      leg.sole.addScaledVector(right, leg.side * 0.036 * lateStart * Math.sin(LEG_RIG_PI * progress));
      keepLane(leg.sole, leg, smoothUnit(leg.age / 0.093));
      const { x: overX, z: overZ, over: over, radius: radius } = reachLimit(leg);
      if (over > 0) {
        const pull = (over / (radius + over)) * smoothUnit(leg.age / 0.065);
        leg.sole.addScaledVector(right, -leg.side * overX * pull).addScaledVector(forward, -overZ * pull);
      }
    } else {
      const heelRise =
          smoothUnit((phase / liftOff - 0.545) / 0.455) * (leg.landed ? smoothUnit(leg.age / 0.113) : 1),
        toeUp = leg.landed ? 0 : heelStrike * (1 - smoothUnit(phase / 0.179));
      leg.pitch = toeUp - (0.54 + 0.26 * runBlend) * pushOff * heelRise;
    }
    leg.phase = phase;
  }

  /** Where the foot should be when the body touches down after a jump or mantle. */
  function landingSpot(leg: BodyLeg, phase: number): Vector3 {
    const spot = standSpot(leg),
      moving = smoothUnit((speed - 0.16) / 0.68),
      stance = phase < 1,
      lead = 0.18 - 0.262 * (stance ? phase : smoothUnit(2 - phase));
    spot.lerp(
      scratchA
        .copy(player)
        .addScaledVector(right, leg.side * (0.151 + 0.062 * Math.abs(sideMove)))
        .addScaledVector(forward, -0.15)
        .addScaledVector(moveDir, lead),
      moving,
    );
    if (!stance) spot.y += 0.092 * smoothUnit((2 - phase) / 0.48) * smoothUnit((phase - 1) / 0.4) * moving;
    keepLane(spot, leg);
    return spot;
  }

  /** First grounded frame after being airborne. */
  function landFoot(leg: BodyLeg, phase: number): void {
    leg.braced = false;
    const spot = landingSpot(leg, phase),
      footYaw = bodyYaw - leg.side * 0.144;
    leg.sole.copy(spot);
    leg.yaw = footYaw;
    leg.tilt = leg.pitch = 0;
    if (phase < 1 || speed <= 0.16) {
      aimFoot(leg, spot, footYaw);
      plantLegOnGoal(leg);
      leg.stepLength = strideLength;
      leg.landed = true;
    } else stepFoot(leg, phase);
    leg.phase = phase;
  }

  /** Airborne (jump, fall or mantle): tucks the legs, then reaches for the landing. */
  function airFoot(leg: BodyLeg, phase: number): void {
    const leading = airLeadSide === leg.side;
    if (leg.mode !== 'air') {
      beginLegMotion(leg, 'air');
      leg.start.sub(lastPlayerPos);
    }
    const mantleT = player.mantle?.t ?? 0,
      tuck = player.mantle ? Math.sin(LEG_RIG_PI * mantleT) : player.jump,
      raise = (leading ? 0.165 : 0.062) * tuck + (leading ? 0.196 : 0.104) * Math.sin(LEG_RIG_PI * mantleT),
      ahead = leading ? 0.098 : -0.278;
    leg.goal
      .copy(player)
      .addScaledVector(right, 0.153 * leg.side)
      .addScaledVector(forward, ahead);
    leg.goal.y += raise;
    const blend = smoothUnit(leg.age / 0.174);
    leg.sole.copy(leg.start).add(player).lerp(leg.goal, blend);
    leg.yaw = leg.startYaw + wrapAngleSim(player.yaw - leg.side * 0.19 - leg.startYaw) * blend;
    leg.pitch = lerpLegValue(leg.startPitch, (leading ? -0.195 : -0.675) * tuck, blend);
    leg.tilt = leg.startTilt * (1 - blend);
    if (player.vy < 0 || player.mantle) {
      const groundY = nav.ground(player.x, player.z),
        nearGround = Number.isFinite(groundY) ? smoothUnit(1 - (player.y - groundY) / 0.53) : 0,
        reach = player.mantle ? smoothUnit((mantleT - 0.64) / 0.36) : nearGround;
      leg.pitch *= 1 - reach;
      leg.sole.lerp(landingSpot(leg, phase), reach);
      leg.yaw += wrapAngleSim(bodyYaw - leg.side * 0.144 - leg.yaw) * reach;
    }
  }

  /** Places the boot mesh so it pivots on its toe or heel, and derives the ankle position. */
  function placeBoot(leg: BodyLeg): void {
    const pivotZ = leg.pitch > 0 ? 0.054 : -0.18;
    leg.boot.rotation.set(leg.tilt + leg.pitch, leg.yaw, 0, 'YXZ');
    leg.boot.position.copy(leg.sole);
    pivotOffset.set(0, 0, pivotZ).applyQuaternion(leg.boot.quaternion);
    leg.boot.position.sub(pivotOffset);
    pivotFlat.set(0, -pivotZ * Math.sin(leg.tilt), pivotZ * Math.cos(leg.tilt)).applyAxisAngle(LEG_AXIS_UP, leg.yaw);
    leg.boot.position.add(pivotFlat);
    leg.ankle.set(0, ANKLE_HEIGHT, 0).applyQuaternion(leg.boot.quaternion).add(leg.boot.position);
  }

  /** Stretches and orients a limb segment mesh between two joints. */
  function placeSegment(segment: any, from: Vector3, to: Vector3, restLength: number, twist: number): void {
    segment.position.copy(from);
    boneDir.subVectors(to, from);
    segment.scale.y = boneDir.length() / restLength;
    twistQuat.setFromAxisAngle(LEG_AXIS_UP, twist);
    segment.quaternion.setFromUnitVectors(LEG_AXIS_DOWN, boneDir.normalize()).multiply(twistQuat);
  }

  /** Two-bone IK from hip to ankle: positions the knee, thigh and shin. */
  function solveLeg(leg: BodyLeg): void {
    boneDir.subVectors(leg.ankle, leg.hip);
    const legLength = boneDir.length();
    boneDir.normalize();
    kneeDir
      .copy(forward)
      .addScaledVector(
        right,
        leg.side * (0.152 + 0.185 * player.crouch + 0.154 * Math.abs(sideMove) + 0.44 * Math.abs(bodyTwist)),
      );
    kneeDir.addScaledVector(boneDir, -kneeDir.dot(boneDir)).normalize();
    const reach = clampSim(legLength, 0.095, THIGH_LENGTH + SHIN_LENGTH - 24e-5),
      kneeAlong = (THIGH_LENGTH * THIGH_LENGTH - SHIN_LENGTH * SHIN_LENGTH + reach * reach) / (2 * reach),
      kneeOut = Math.sqrt(Math.max(0, THIGH_LENGTH * THIGH_LENGTH - kneeAlong * kneeAlong));
    leg.knee.position
      .copy(leg.hip)
      .addScaledVector(boneDir, (kneeAlong * legLength) / reach)
      .addScaledVector(kneeDir, kneeOut);
    const legYaw = bodyYaw - leg.side * (0.068 + 0.26 * player.crouch);
    placeSegment(leg.thigh, leg.hip, leg.knee.position, THIGH_LENGTH, legYaw);
    placeSegment(leg.shin, leg.knee.position, leg.ankle, SHIN_LENGTH, legYaw + wrapAngleSim(leg.yaw - legYaw) * 0.29);
    leg.knee.quaternion.copy(leg.thigh.quaternion).slerp(leg.shin.quaternion, 0.44);
  }

  function update(world: any, frameDt: number, view: any, sceneTrace: any): void {
    player = world.player;
    const body = player,
      gait = body.gait;
    if (lastGait !== gait || world.time < lastTime || lastPlayerPos.distanceToSquared(body) > 1.44) reset();
    if (lastTime === world.time) return;
    dt = clampSim(lastTime === undefined ? frameDt : world.time - lastTime, 0, 0.1);
    nav = world.nav;
    traceDown = sceneTrace;
    const firstFrame = lastGait === undefined;
    if (firstFrame) lastPlayerPos.copy(body);
    moveDir.set(body.vx, 0, body.vz);
    speed = moveDir.length();
    moveDir.normalize();
    const sinYaw = Math.sin(body.yaw),
      cosYaw = Math.cos(body.yaw),
      strafeDir = moveDir.x * cosYaw - moveDir.z * sinYaw,
      backpedal = smoothUnit((moveDir.x * sinYaw + moveDir.z * cosYaw) / 0.9),
      strafeAngle = clampSim(Math.asin(clampSim(strafeDir, -1, 1)), -1.155, 1.155),
      twistTarget = clampUnitPlayerBody(speed / 1.2) * strafeAngle * (2 * backpedal - 1);
    bodyTwist += clampSim(dampToward(bodyTwist, twistTarget, 13, dt) - bodyTwist, -8.3 * dt, 8.3 * dt);
    bodyYaw = body.yaw + bodyTwist;
    runBlend = smoothUnit((gait.pace - GAIT_WALK_SPEED) / (GAIT_RUN_SPEED - GAIT_WALK_SPEED));
    const sinBody = Math.sin(bodyYaw),
      cosBody = Math.cos(bodyYaw);
    forward.set(-sinBody, 0, -cosBody);
    right.set(cosBody, 0, -sinBody);
    forwardMove = moveDir.dot(forward);
    sideMove = moveDir.dot(right);
    const aheadY = nav.ground(body.x + moveDir.x * 0.34, body.z + moveDir.z * 0.34);
    slopeAhead = Number.isFinite(aheadY) ? clampUnitPlayerBody(Math.abs(aheadY - body.y) / 0.136) : 0;
    strideLength = gaitStepLength(speed, body.crouch, body.strafe, 0.4 * slopeAhead, gait.rhythm);
    const cyclePhase = gait.phase / LEG_RIG_PI;
    brakeTimer =
      speed < GAIT_WALK_SPEED && gait.pace > speed + 0.21 && Math.hypot(gait.accelZ, gait.accelX) > 0.48
        ? 0.55
        : Math.max(0, brakeTimer - dt);
    if (brakeTimer && body.grounded && speed < GAIT_WALK_SPEED) braceStop();
    if (!body.grounded && legs[0].mode !== 'air') airLeadSide = (cyclePhase % 1 < 0.52 ? 1 : -1) * gait.stepSide;
    for (const leg of legs) {
      const previousYaw = leg.yaw,
        previousPitch = leg.pitch,
        legPhase = (cyclePhase + (leg.side < 0 ? 1 : 0)) % 2;
      leg.age += dt;
      leg.probe -= dt;
      if (firstFrame) {
        settleFoot(leg, true);
        leg.phase = legPhase;
        leg.stepLength = strideLength;
      }
      if (!body.grounded) airFoot(leg, legPhase);
      else if (leg.mode === 'air') landFoot(leg, legPhase);
      else if (leg.mode === 'brace' && legPhase >= leg.phase) {
        const progress = clampUnitPlayerBody(leg.age / leg.duration);
        swingFoot(leg, progress, 0, 0);
        if (progress === 1) {
          plantLegOnGoal(leg);
          leg.stepLength = strideLength;
          leg.landed = true;
        }
        leg.phase = legPhase;
      } else if (speed > 0.16 || legPhase < leg.phase) stepFoot(leg, legPhase);
      else {
        settleFoot(leg, false);
        leg.phase = legPhase;
      }
      const splay = wrapAngleSim(leg.yaw - bodyYaw) * leg.side;
      leg.yaw = bodyYaw + clampSim(splay, -0.56, 0.259) * leg.side;
      if (!firstFrame) {
        leg.yaw = previousYaw + clampSim(wrapAngleSim(leg.yaw - previousYaw), -12 * dt, 12 * dt);
        leg.pitch = previousPitch + clampSim(leg.pitch - previousPitch, -13 * dt, 13 * dt);
      }
      leg.contact.yaw = leg.yaw;
      leg.contact.planted = leg.mode === 'floor' && Math.abs(leg.pitch) < 0.1;
      placeBoot(leg);
    }
    const cameraPos = view.camera.position,
      headDip = clampSim(cameraPos.y - body.y - 1.6 + body.crouch * 0.455, -0.136, 0.064),
      headSide = (cameraPos.x - body.x) * cosBody - (cameraPos.z - body.z) * sinBody;
    pelvisPos
      .copy(body)
      .addScaledVector(forward, -0.176 - 0.091 * body.crouch)
      .addScaledVector(right, headSide * 0.69 + gait.weight.value * 0.3 + bodyTwist * 0.049);
    pelvisPos.y += 0.935 - 0.419 * body.crouch - 0.033 * body.sprint - 0.029 * (body.landing ?? 0) + 0.52 * headDip;
    let overstretch = 0;
    for (const leg of legs) {
      leg.hip.copy(pelvisPos).addScaledVector(right, (0.102 + 0.022 * Math.abs(bodyTwist)) * leg.side);
      const flatSq = (leg.hip.x - leg.ankle.x) ** 2 + (leg.hip.z - leg.ankle.z) ** 2,
        maxDrop = Math.sqrt(Math.max(0.32, (THIGH_LENGTH + SHIN_LENGTH - 0.004) ** 2 - flatSq));
      overstretch = Math.max(overstretch, leg.hip.y - leg.ankle.y - maxDrop);
    }
    hipDrop = dampToward(hipDrop, clampSim(overstretch, 0, 0.129), overstretch > hipDrop ? 29 : 12, dt);
    pelvisPos.y -= hipDrop;
    pelvis.position.copy(pelvisPos);
    pelvis.rotation.set(0.028 * body.crouch, bodyYaw + 0.065 * Math.sin(gait.phase) * body.run, 0, 'YXZ');
    vest.position
      .copy(pelvisPos)
      .addScaledVector(forward, -0.084 + 0.044 * body.crouch)
      .addScaledVector(right, headSide * 0.42 + gait.gaitX * 0.12);
    vest.position.y += hipDrop * 0.286 + gait.breath * 0.6;
    const sensorMount = view.sensor?.mount;
    vest.rotation.set(
      -0.043 - 0.108 * body.crouch - 0.061 * body.sprint + (sensorMount?.pitch ?? 0) * 0.33,
      body.yaw + 0.041 * body.run * Math.sin(gait.phase - 0.79) + (sensorMount?.yaw ?? 0),
      -0.033 * body.strafe + gait.gaitX * 0.67 + (sensorMount?.roll ?? 0),
      'YXZ',
    );
    for (const leg of legs) {
      leg.hip.y = pelvisPos.y;
      solveLeg(leg);
    }
    lastGait = gait;
    lastTime = world.time;
    lastPlayerPos.copy(body);
  }

  return {
    root: root,
    update: update,
    reset: reset,
    contacts: legs.map((leg) => leg.contact),
    tread: clothing.bodyBoot.children[0].geometry,
  };
}
