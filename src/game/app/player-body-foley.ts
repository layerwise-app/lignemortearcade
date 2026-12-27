import { resolveFootstepSurface } from '../core/train-glass-station-fire';
import { OPEN_PARKED_RAIL_CAR, ensureWearerFoleyState, playPlayerGearSound } from './casing-drop-audio-wearer-state';
import { clampSim } from '../core/sim-math-box-colliders';

// Sounds made by the player's own body: footsteps, gear rustle, breathing,
// exertion and the heartbeat heard at low health or stamina.

/** Picks the footstep sound for the surface under a step and tracks how long each boot stays wet. */
export function resolveFootstepSurfaceSound(mixer: any, wearer: any, event: any, time: number, running: any = false): string {
  const surface = resolveFootstepSurface(mixer.game, event);
  const { pos, side } = event;
  if (surface === 'water') {
    if (side !== 1) wearer.wetLeft = time + 1.7;
    if (side !== -1) wearer.wetRight = time + 1.7;
    return event.material === 'water' && Math.abs(pos?.y) < 0.09 ? 'stepdamp' : 'stepwet';
  }
  const bootStillWet = time < (side === -1 ? wearer.wetLeft : wearer.wetRight);
  if (side !== 1) wearer.wetLeft = 0;
  if (side !== -1) wearer.wetRight = 0;
  if (surface === 'gravel') return 'stepgrit';
  if (surface === 'metal') {
    return pos && Math.abs(pos.x - OPEN_PARKED_RAIL_CAR.x) < OPEN_PARKED_RAIL_CAR.w / 2 - 0.25 && Math.abs(pos.z - OPEN_PARKED_RAIL_CAR.z) < OPEN_PARKED_RAIL_CAR.d / 2
      ? 'stepcoach'
      : 'stepdeck';
  }
  if (bootStillWet) return 'stepdamp';
  if (surface === 'tile') return 'steptile';
  return running ? 'steprun' : 'stepdry';
}

/** Plays a breath, grunt or pain sound from the player, cutting off the one still sounding. */
export function playWearerVoice(mixer: any, wearer: any, name: string, level: number, time: number, speed: number): void {
  if (wearer.voice?.ends > time) mixer.stop(wearer.voice, 0.026);
  wearer.voice = playPlayerGearSound(mixer, name, level, time, -0.049, speed, 'body');
  wearer.voiceUntil = wearer.voice?.ends ?? time + 0.55;
  if (name === 'injury' || name === 'exert') wearer.nextEffort = time + 0.83;
}

/** Plays a boot scuff on dry hard floors, rate limited. */
export function playBootScuff(mixer: any, wearer: any, time: number, level: number): void {
  if (
    time < wearer.scuffUntil ||
    !wearer.floor ||
    wearer.floor === 'stepwet' ||
    wearer.floor === 'stepdamp' ||
    wearer.floor === 'stepgrit'
  ) {
    return;
  }
  playPlayerGearSound(mixer, 'scuff', level, time, 0.183 * wearer.side, 1 + 0.079 * wearer.side, 'body');
  wearer.scuffUntil = time + 0.374;
}

/** Handles the player's step, jump, mantle, land and hurt events. */
export function playPlayerBodyEvent(mixer: any, event: any, time: number): void {
  const wearer = ensureWearerFoleyState(mixer, mixer.game?.player);
  const strength = event.strength ?? 1;
  switch (event.type) {
    case 'step': {
      wearer.side = event.side || -wearer.side;
      const sinceContact = time - wearer.lastContact;
      if (sinceContact < 0.066) return;
      wearer.lastContact = time;
      const running = event.speed == null ? event.sprint : event.speed > 2.64;
      const floorSound = resolveFootstepSurfaceSound(mixer, wearer, event, time, running);
      const pitch = 0.93 + 0.07 * mixer.random() + (running ? 0.057 : 0);
      const firstStepAfterPause = sinceContact > 0.67 && strength > 0.52;
      playPlayerGearSound(
        mixer,
        floorSound,
        (running ? 0.304 : 0.261) * strength * (firstStepAfterPause ? 1.18 : 1),
        time,
        0.19 * wearer.side,
        pitch,
      );
      if (floorSound === 'stepcoach' && wearer.floor && wearer.floor !== floorSound) {
        playPlayerGearSound(mixer, 'deckFlex', 0.184 * strength, time + 0.014, 0.12 * wearer.side, 0.94, 'body');
      }
      wearer.floor = floorSound;
      if (strength > 0.53) {
        playPlayerGearSound(
          mixer,
          'stepdry',
          0.177 * strength * strength,
          time + 0.012,
          0.043 * wearer.side,
          0.66 + 0.064 * mixer.random(),
          'transmitted',
        );
      }
      if (time >= wearer.gearUntil && (running || (strength > 0.4 && mixer.random() < 0.61))) {
        playPlayerGearSound(
          mixer,
          'cloth',
          (running ? 0.082 : 0.048) * strength,
          time + 0.022,
          -0.16 * wearer.side,
          0.95 + 0.14 * mixer.random(),
          'body',
        );
        wearer.gearUntil = time + 0.11;
      }
      break;
    }
    case 'jump':
    case 'mantle': {
      const isMantle = event.type === 'mantle';
      if (time - wearer.lastContact > 0.192) {
        playPlayerGearSound(mixer, resolveFootstepSurfaceSound(mixer, wearer, event, time), 0.127 * strength, time, wearer.side * 0.15, 1.08);
      } else if (time - wearer.lastContact > 0.055) {
        playBootScuff(mixer, wearer, time, 0.074 * strength);
      }
      playPlayerGearSound(mixer, 'swing', isMantle ? 0.139 : 0.112, time, -0.13, isMantle ? 0.92 : 1.12, 'body');
      if (time >= wearer.nextEffort) {
        playWearerVoice(mixer, wearer, 'exert', isMantle ? 0.144 : 0.138, time + 0.008, 0.96 + 0.08 * mixer.random());
      }
      wearer.gearUntil = time + 0.32;
      break;
    }
    case 'land': {
      const player = mixer.game?.player;
      const moving = player && Math.hypot(player.vx, player.vz) > 0.16;
      wearer.side = player?.gait?.stepSide || wearer.side;
      const floorSound = resolveFootstepSurfaceSound(mixer, wearer, event, time);
      wearer.floor = floorSound;
      wearer.landing = time;
      const hardness = clampSim((strength - 0.31) / 0.5, 0, 1);
      playPlayerGearSound(mixer, floorSound, (0.275 + 0.124 * hardness) * strength, time, 0.16 * wearer.side, 0.863);
      if (!moving) playPlayerGearSound(mixer, floorSound, 0.142 * strength, time + 0.041, -0.17 * wearer.side, 0.944);
      playPlayerGearSound(mixer, 'plant', 0.24 * strength, time + 0.045, 0, 0.75, 'transmitted');
      playPlayerGearSound(mixer, 'cloth', 0.115 * strength, time + 0.012, -0.08, 0.914, 'body');
      if (moving && hardness > 0.42) playBootScuff(mixer, wearer, time + 0.051, 0.098 * strength);
      wearer.lastContact = time;
      wearer.gearUntil = time + 0.22;
      break;
    }
    case 'hurt':
      playPlayerGearSound(mixer, 'vest', 0.569, time, 0.088 * Math.sin(event.angle || 0), 0.913, 'body');
      playPlayerGearSound(mixer, 'flesh', 0.265, time + 0.006, Math.sin(event.angle || 0) * 0.59, 0.764, 'body');
      playWearerVoice(mixer, wearer, 'injury', 0.344, time + 0.042, 0.975 + 0.05 * mixer.random());
      mixer.pressure = 1;
      break;
  }
}

/** Sling and cloth rustle when the player changes stance (aiming, bracing, sprinting, leaning, sharp turns). */
export function updatePlayerGearRustle(mixer: any, game: any, wearer: any, time: number): void {
  const player = game.player;
  const gait = player.gait;
  const weapon = game.weapon;
  const aiming = player.ads > (wearer.aiming ? 0.09 : 0.18);
  const braced = player.shoulder?.value > (wearer.braced ? 0.14 : 0.33);
  const running = player.sprint > (wearer.running ? 0.28 : 0.38);
  const bending = Math.abs(player.bendSpeed) > (wearer.bending ? 0.22 : 0.64);
  const inertia = (player.inertiaX?.value || 0) * 0.17;
  const shifting =
    Math.max(Math.abs(gait.accelX), Math.abs(gait.accelZ), Math.abs(inertia)) > (wearer.shifting ? 0.19 : 0.48);
  const previousSpeed = Math.hypot(wearer.vx, wearer.vz);
  if (
    player.grounded &&
    previousSpeed > 1.4 &&
    time > wearer.lastUpdate &&
    time - wearer.landing > 0.28 &&
    time - wearer.lastContact < 0.59 &&
    previousSpeed - (player.vx * wearer.vx + player.vz * wearer.vz) / previousSpeed > (time - wearer.lastUpdate) * 14
  ) {
    playBootScuff(mixer, wearer, time + 0.012, 0.038 + previousSpeed * 0.014);
  }
  wearer.vx = player.grounded ? player.vx : 0;
  wearer.vz = player.grounded ? player.vz : 0;
  wearer.lastUpdate = time;
  if (!game.arsenal?.busy && !weapon?.throw && !player.mantle) {
    if (
      (aiming !== wearer.aiming || (braced && !wearer.braced && !aiming) || (wearer.running && !running)) &&
      time >= wearer.slingUntil
    ) {
      const weaponPitch = weapon?.weapon === 'marksman' ? 0.86 : weapon?.weapon === 'smg' ? 1.18 : 1;
      const raising = aiming || braced || (wearer.running && !running);
      playPlayerGearSound(
        mixer,
        raising ? 'sling' : 'cloth',
        raising ? 0.126 : 0.104,
        time,
        0.15,
        weaponPitch * (1 + 0.049 * wearer.side),
        'body',
      );
      wearer.gearUntil = wearer.slingUntil = time + 0.145;
    } else if (
      time >= wearer.gearUntil &&
      player.grounded &&
      ((bending && !wearer.bending) || (shifting && !wearer.shifting) || (running && !wearer.running))
    ) {
      const pan = -0.16 * clampSim(gait.accelX + inertia, -1, 1);
      playPlayerGearSound(mixer, 'cloth', bending || running ? 0.088 : 0.062, time, pan, bending ? 0.85 : 1.04, 'body');
      wearer.gearUntil = time + 0.176;
    }
  }
  wearer.aiming = aiming;
  wearer.braced = braced;
  wearer.running = running;
  wearer.bending = bending;
  wearer.shifting = shifting;
}

/** Per-frame player body sounds: gear rustle, breathing in time with the gait, and the heartbeat. */
export function updatePlayerBreathAndHeartbeat(mixer: any, game: any, time: number, mode: string): void {
  const player = game?.player;
  if (mode !== 'play' || !player?.gait || player.health <= 0) {
    mixer.wearer = null;
    return;
  }
  const wearer = ensureWearerFoleyState(mixer, player);
  updatePlayerGearRustle(mixer, game, wearer, time);
  const injury = clampSim((58 - player.health) / 54, 0, 1);
  const fatigue = clampSim(1 - player.stamina / 0.31, 0, 1);
  const effort = Math.max(player.gait.effort, 0.78 * injury);
  const exhalePhase = player.gait.exhale;
  const wrapped = exhalePhase < wearer.phase;
  const crossedExhale = wearer.phase < 0.4 && exhalePhase >= 0.4;
  wearer.phase = exhalePhase;
  if ((wrapped || crossedExhale) && time >= wearer.voiceUntil) {
    const breathName = wrapped ? 'inhale' : effort > 0.46 ? 'winded' : 'breath';
    const level = (0.018 + effort * 0.161 + injury * 0.041) * (1 - 0.63 * player.ads);
    const speed = 0.9 + 0.112 * effort + 0.05 * mixer.random();
    playWearerVoice(mixer, wearer, breathName, level * (wrapped ? 0.76 : 1), time, speed);
  }
  const heartStress = Math.max(injury, 0.61 * fatigue);
  if (heartStress > 0 && time >= wearer.nextBeat) {
    playPlayerGearSound(mixer, 'heart', 0.046 + 0.127 * heartStress, time, -0.066, 0.94 + 0.128 * effort, 'body');
    wearer.nextBeat = time + 0.701 - 0.25 * effort;
  }
}
