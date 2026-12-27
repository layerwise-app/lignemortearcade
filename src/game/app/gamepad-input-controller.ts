import { t, tx } from '../i18n';

/** Button captions per controller family, keyed by the standard-mapping button name. */
export const PAD_BUTTON_LABELS: Record<string, Record<string, string>> = {
  xbox: {
    a: "A",
    b: "B",
    x: "X",
    y: "Y",
    lb: "LB",
    rb: "RB",
    lt: "LT",
    rt: "RT",
    ls: "LS",
    rs: "RS",
    start: "Menu",
    view: "View",
  },
  ps: {
    a: "×",
    b: "○",
    x: "□",
    y: "△",
    lb: "L1",
    rb: "R1",
    lt: "L2",
    rt: "R2",
    ls: "L3",
    rs: "R3",
    start: "Options",
    view: "Share",
  },
  switch: {
    a: "B",
    b: "A",
    x: "Y",
    y: "X",
    lb: "L",
    rb: "R",
    lt: "ZL",
    rt: "ZR",
    ls: "LS",
    rs: "RS",
    start: "+",
    view: "−",
  },
};

/** Picks the controller family from the user's setting, else from the gamepad id string. */
export function detectPadLayout(gamepadId: string, preferredLayout?: string): string {
  if (preferredLayout === 'ps' || preferredLayout === 'switch' || preferredLayout === 'xbox') return preferredLayout;
  if (/dual[ -]?(shock|sense)|play[ -]?station|sony|054c/i.test(gamepadId)) return 'ps';
  if (/nintendo|switch|joy.?con|057e|^pro controller$/i.test(gamepadId)) return 'switch';
  return 'xbox';
}

export const clampRange = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
export const sanitizePadAxis = (axis: number): number => (Number.isFinite(axis) ? clampRange(axis, -1, 1) : 0);
/** Analogue value of a gamepad button in 0..1 (falls back to its pressed flag). */
export const readPadButtonValue = (button: any): number =>
  Number.isFinite(button?.value) ? clampRange(button.value, 0, 1) : +!!button?.pressed;
export const padButtonBit = (buttonIndex: number): number => 1 << buttonIndex;
export const PAD_BIT_A = padButtonBit(0);
export const PAD_BIT_B = padButtonBit(1);
export const PAD_BIT_X = padButtonBit(2);
export const PAD_BIT_Y = padButtonBit(3);
export const PAD_BIT_LB = padButtonBit(4);
export const PAD_BIT_RB = padButtonBit(5);
export const PAD_BIT_LT = padButtonBit(6);
export const PAD_BIT_RT = padButtonBit(7);
export const PAD_BIT_VIEW = padButtonBit(8);
export const PAD_BIT_START = padButtonBit(9);
export const PAD_BIT_LS = padButtonBit(10);
export const PAD_BIT_RS = padButtonBit(11);
export const PAD_BIT_DPAD_UP = padButtonBit(12);
export const PAD_BIT_DPAD_DOWN = padButtonBit(13);
export const PAD_BIT_DPAD_LEFT = padButtonBit(14);
export const PAD_BIT_DPAD_RIGHT = padButtonBit(15);

/** Bitmask of pressed buttons; the triggers use hysteresis against the previous mask. */
export function readPadButtonMask(buttons: any, previousMask: number): number {
  let mask = 0;
  for (let index = 0; index < 16; index++) {
    const button = buttons[index];
    if (button) {
      if (index === 6 || index === 7) {
        const value = readPadButtonValue(button);
        const threshold = previousMask & padButtonBit(index) ? 0.13 : index === 6 ? 0.32 : 0.26;
        if (value >= threshold) mask |= padButtonBit(index);
      } else if (button.pressed || button.value > 0.55) mask |= padButtonBit(index);
    }
  }
  return mask;
}

/** Scale that turns a raw stick axis into its response-curved output (0 inside the deadzone). */
export function stickResponseScale(magnitude: number, deadzone: number, lookCurve: boolean): number {
  if (magnitude <= deadzone) return 0;
  const travel = Math.min(1, (magnitude - deadzone) / (0.965 - deadzone));
  return (travel * (lookCurve ? 0.195 + 0.805 * travel * travel : 0.59 + 0.41 * travel)) / magnitude;
}

/** Menu direction from the D-pad, else from the left stick (sticky towards the current direction). */
export function padMenuDirection(pad: any, heldMask: number): string {
  if (heldMask & PAD_BIT_DPAD_UP) return 'up';
  if (heldMask & PAD_BIT_DPAD_DOWN) return 'down';
  if (heldMask & PAD_BIT_DPAD_LEFT) return 'left';
  if (heldMask & PAD_BIT_DPAD_RIGHT) return 'right';
  const { x: stickX, y: stickY, direction: direction } = pad;
  const absX = Math.abs(stickX);
  const absY = Math.abs(stickY);
  return Math.max(absX, absY) < (direction ? 0.36 : 0.59)
    ? ''
    : Math.abs(absX - absY) < 0.14 &&
        direction &&
        ((direction === 'left' && stickX < 0) ||
          (direction === 'right' && stickX > 0) ||
          (direction === 'up' && stickY < 0) ||
          (direction === 'down' && stickY > 0))
      ? direction
      : absX > absY
        ? stickX < 0
          ? 'left'
          : 'right'
        : stickY < 0
          ? 'up'
          : 'down';
}

/** The pad's usable rumble actuator, or null. */
export function findRumbleActuator(pad: any): any {
  try {
    const source = pad?.source;
    const actuator = source?.vibrationActuator;
    if (
      (actuator?.playEffect && (!actuator.effects || actuator.effects.includes('dual-rumble'))) ||
      (!actuator?.playEffect && actuator?.pulse)
    )
      return actuator;
    const haptic = source?.hapticActuators?.[0];
    if (haptic?.pulse) return haptic;
  } catch {}
  return null;
}

export function playRumbleEffect(actuator: any, duration: number, weakMagnitude: number, strongMagnitude: number): any {
  return actuator.playEffect
    ? actuator.playEffect('dual-rumble', {
        startDelay: 0,
        duration: duration,
        weakMagnitude: weakMagnitude,
        strongMagnitude: strongMagnitude,
      })
    : actuator.pulse(Math.max(weakMagnitude, strongMagnitude), duration);
}

/** Per-weapon shot rumble: [duration ms, weak magnitude, strong magnitude]. */
export const WEAPON_SHOT_RUMBLE: Record<string, number[]> = {
  smg: [19, 0.155, 0.022],
  carbine: [30, 0.23, 0.04],
  marksman: [47, 0.275, 0.138],
  shotgun: [63, 0.185, 0.244],
};

/** Chooses one rumble for a frame's events: [priority, duration ms, weak, strong], or undefined. */
export function chooseRumbleForEvents(events: any): number[] | undefined {
  let passbyStrength = 0;
  let landStrength = 0;
  let shotProfile: number[] | null = null;
  let killed = false;
  let meleeHit = false;
  let headshotKill = false;
  let banked = false;
  let overdrive = false;
  for (const gameEvent of events)
    switch (gameEvent.type) {
      case 'hurt':
        return [5, 86, 0.15, 0.36];
      case 'shot':
        shotProfile = WEAPON_SHOT_RUMBLE[gameEvent.weapon] || WEAPON_SHOT_RUMBLE.carbine;
        break;
      case 'hit':
        if (gameEvent.weapon === 'melee') meleeHit = true;
        if (gameEvent.head && gameEvent.kill) headshotKill = true;
        break;
      case 'kill':
        killed = true;
        break;
      case 'overdrive':
        overdrive = true;
        break;
      case 'bank':
        banked = true;
        break;
      case 'land':
        landStrength = Math.max(landStrength, clampRange(gameEvent.strength, 0, 1));
        break;
      case 'passby':
        passbyStrength = Math.max(passbyStrength, clampRange(gameEvent.strength, 0, 1));
        break;
      case 'rail':
        if (gameEvent.phase === 'unload' || gameEvent.phase === 'assault' || gameEvent.phase === 'depart') {
          const proximity = clampRange(1 - gameEvent.platformGap / 8, 0, 1);
          passbyStrength = Math.max(passbyStrength, proximity * (gameEvent.phase === 'depart' ? 0.37 : 0.64));
        }
        break;
    }
  if (meleeHit) return [4, 56, 0.11, killed ? 0.29 : 0.22];
  if (shotProfile) {
    const [duration, weak, strong] = shotProfile as number[];
    return killed
      ? [4, duration + 13, weak + (headshotKill ? 0.07 : 0.03), strong + 0.084]
      : [3, duration, weak, strong];
  }
  if (killed) return [4, 53, 0.15, 0.19];
  if (overdrive) return [2, 82, 0.156, 0.11];
  if (banked) return [2, 41, 0.113, 0.032];
  if (landStrength > 0.32) return [1, Math.round(33 + 38 * landStrength), 0.035 * landStrength, 0.185 * landStrength];
  if (passbyStrength > 0.055)
    return [1, Math.round(76 + 136 * passbyStrength), 0.046 * passbyStrength, 0.329 * passbyStrength];
}

export function silenceRumbleActuator(actuator: any): void {
  try {
    (actuator.reset ? actuator.reset() : actuator.pulse?.(0, 1))?.catch?.(() => {});
  } catch {}
}

/**
 * Gamepad polling, menu navigation keys, in-game input mixing and rumble.
 * `host` supplies callbacks (active, pause, hud, padKey, padStatus, padSample, device, aimGain).
 */
export function createGamepadInput(
  host: any,
  settings: any,
  getGamepads: () => any = () => (globalThis.navigator as any)?.getGamepads?.(),
) {
  const pads = new Map<number, any>();
  let activePad: any = null;
  let now = 0;
  let pollId = 0;
  let pendingEdges = 0;
  let sprinting = false;
  let sprintLatchUntil = -Infinity;
  let rumbleActuator: any = null;
  let rumbleAt = -Infinity;
  let rumblePriority = 0;
  let padUsedInGame = false;
  let lastActivePad: any = null;
  let lastStatus: any = null;
  let reportedLayout = '';
  let availability = 'idle';
  let blockedUntil = -Infinity;
  const sample: any = {};

  function stopRumble(): void {
    if (rumbleActuator) silenceRumbleActuator(rumbleActuator);
    rumbleActuator = null;
    rumbleAt = -Infinity;
  }

  /** Drops all held input; buttons and sticks must be released before they register again. */
  function clear(): void {
    stopRumble();
    padUsedInGame = sprinting = false;
    sprintLatchUntil = -Infinity;
    pendingEdges = 0;
    for (const pad of pads.values()) {
      pad.blocked = pad.raw;
      pad.blockLeft = pad.left > pad.inner;
      pad.blockRight = pad.right > pad.inner;
      pad.held = pad.x = pad.y = pad.rx = pad.ry = 0;
      pad.direction = '';
    }
  }

  function reportDevice(): void {
    const layout = activePad ? detectPadLayout(activePad.id, settings.padLayout) : '';
    if (reportedLayout !== layout) {
      reportedLayout = layout;
      host.device?.(layout);
    }
  }

  function currentPad(): any {
    return activePad || lastActivePad || pads.values().next().value;
  }

  function reportStatus(): void {
    reportDevice();
    if (!host.padStatus) return;
    const pad = currentPad();
    const index = pad?.index ?? -1;
    const count = pads.size;
    const state = activePad ? 'active' : pad ? 'ready' : availability;
    const layout = pad ? detectPadLayout(pad.id, settings.padLayout) : '';
    const rumble = !!findRumbleActuator(pad);
    if (
      !(
        lastStatus?.state === state &&
        lastStatus.layout === layout &&
        lastStatus.index === index &&
        lastStatus.count === count &&
        lastStatus.rumble === rumble
      )
    ) {
      lastStatus = { state: state, layout: layout, count: count, rumble: rumble, index: index };
      host.padStatus(lastStatus);
    }
  }

  /** Called when keyboard or mouse input takes over from the pad. */
  function keyboard(): void {
    if (activePad) {
      clear();
      activePad = null;
      reportStatus();
    }
  }

  function removePad(index: number): void {
    const pad = pads.get(index);
    if (pad) {
      pads.delete(index);
      if (pad === lastActivePad) lastActivePad = null;
      if (activePad === pad) {
        activePad = null;
        clear();
        reportDevice();
        if (host.active()) host.pause();
      } else if (rumbleActuator && rumbleActuator === findRumbleActuator(pad)) stopRumble();
    }
  }

  function disconnect(index: number): void {
    removePad(index);
    reportStatus();
  }

  function suspend(): void {
    blockedUntil = -Infinity;
    clear();
    for (const pad of pads.values()) pad.first = true;
  }

  /** Reads one browser Gamepad snapshot into the tracked pad state. */
  function readPad(pad: any, source: any): void {
    pad.pollId = pollId;
    pad.source = source;
    const leftX = sanitizePadAxis(source.axes[0]);
    const leftY = sanitizePadAxis(source.axes[1]);
    const rightX = sanitizePadAxis(source.axes[2]);
    const rightY = sanitizePadAxis(source.axes[3]);
    const leftMagnitude = (pad.left = Math.hypot(leftX, leftY));
    const rightMagnitude = (pad.right = Math.hypot(rightX, rightY));
    const deadzone = (pad.inner = clampRange(settings.deadzone || 0.15, 0.04, 0.35));
    const previousRaw = pad.raw;
    const raw = (pad.raw = readPadButtonMask(source.buttons, previousRaw));
    pad.revealed = pad.first && !!raw;
    if (pad.first) {
      pad.blocked = raw;
      pad.blockLeft = leftMagnitude > deadzone;
      pad.blockRight = rightMagnitude > deadzone;
      pad.first = false;
    }
    pad.blocked &= raw;
    if (leftMagnitude <= deadzone) pad.blockLeft = false;
    if (rightMagnitude <= deadzone) pad.blockRight = false;
    pad.held = raw & ~pad.blocked;
    pad.x = pad.blockLeft ? 0 : leftX;
    pad.y = pad.blockLeft ? 0 : leftY;
    pad.rx = pad.blockRight ? 0 : rightX;
    pad.ry = pad.blockRight ? 0 : rightY;
    pad.edge = pad.held & ~previousRaw;
    pad.moved =
      Math.max(pad.blockLeft ? 0 : leftMagnitude, pad.blockRight ? 0 : rightMagnitude) > Math.max(0.25, deadzone + 0.08);
  }

  /** Sprint state for the three modes: hold, auto (full tilt) and toggle. */
  function updateSprint(pad: any): void {
    const { edge: edge, held: held, y: stickY } = pad;
    if (held & (PAD_BIT_LT | PAD_BIT_RT | PAD_BIT_B)) {
      sprinting = false;
      sprintLatchUntil = -Infinity;
    } else if (settings.padSprint === 'hold') sprinting = !!(held & PAD_BIT_LS) && stickY < -0.25;
    else if (settings.padSprint === 'auto')
      sprinting = stickY < (sprinting ? -0.51 : -0.58) && pad.left > (sprinting ? 0.77 : 0.89);
    else if (edge & PAD_BIT_LS) {
      sprintLatchUntil = sprinting ? -Infinity : now + 200;
      sprinting = !sprinting && stickY < -0.25;
      if (sprinting) sprintLatchUntil = -Infinity;
    } else if (stickY >= -0.25) sprinting = false;
    else if (now <= sprintLatchUntil) {
      sprinting = true;
      sprintLatchUntil = -Infinity;
    }
  }

  /** In game: pause, HUD toggle and edge collection. In menus: navigation keys with auto-repeat. */
  function handleActivePad(pad: any): void {
    const { edge: edge, held: held } = pad;
    if (host.active()) {
      if (edge & PAD_BIT_START) {
        host.pause();
        return;
      }
      if (edge & PAD_BIT_VIEW) host.hud?.();
      pendingEdges |= edge;
      updateSprint(pad);
    } else {
      const direction = padMenuDirection(pad, held);
      const directionChanged = direction !== pad.direction;
      pad.direction = direction;
      const menuKey =
        edge & PAD_BIT_START
          ? 'start'
          : edge & PAD_BIT_B
            ? 'back'
            : edge & PAD_BIT_A
              ? 'confirm'
              : edge & PAD_BIT_LB
                ? 'previous'
                : edge & PAD_BIT_RB
                  ? 'next'
                  : edge & PAD_BIT_VIEW
                    ? 'guide'
                    : '';
      if (menuKey) {
        pad.repeatAt = Infinity;
        host.padKey?.(menuKey, 0);
      } else if (direction && (directionChanged || now >= pad.repeatAt)) {
        pad.repeat = directionChanged ? 0 : pad.repeat + 1;
        pad.repeatAt = now + (directionChanged ? 380 : 135);
        host.padKey?.(direction, pad.repeat);
      }
    }
  }

  function poll(time: number): void {
    now = time;
    pollId++;
    if (rumbleActuator && !settings.rumble) stopRumble();
    let gamepads: any;
    if (now < blockedUntil) return;
    try {
      gamepads = getGamepads();
      availability = gamepads ? 'idle' : 'unavailable';
    } catch (error: any) {
      if (error?.name === 'SecurityError') blockedUntil = now + 1e3;
      availability = 'blocked';
    }
    const activeBefore = activePad;
    let firstUsedPad: any = null;
    let firstPressedPad: any = null;
    for (let slot = 0; slot < gamepads?.length; slot++) {
      const gamepad = gamepads[slot];
      if (!gamepad || gamepad.connected === false) continue;
      if (gamepad.mapping !== 'standard' || !(gamepad.axes?.length >= 4 && gamepad.buttons?.length >= 16)) {
        availability = 'unsupported';
        continue;
      }
      const index = Number.isInteger(gamepad.index) ? gamepad.index : slot;
      let pad = pads.get(index);
      if (pad && pad.id !== gamepad.id) {
        removePad(index);
        pad = null;
      }
      if (!pad) {
        pad = { index: index, id: gamepad.id, first: true, raw: 0, blocked: 0, held: 0, direction: '' };
        pads.set(index, pad);
      }
      readPad(pad, gamepad);
      if (pad.edge && !firstPressedPad) firstPressedPad = pad;
      if ((pad.revealed || pad.moved) && !firstUsedPad) firstUsedPad = pad;
    }
    for (const [index, pad] of pads) if (pad.pollId !== pollId) removePad(index);
    if (activeBefore) {
      if (
        activePad &&
        firstPressedPad &&
        firstPressedPad !== activePad &&
        !host.active() &&
        !activePad.held &&
        !activePad.moved
      ) {
        stopRumble();
        activePad.direction = '';
        activePad = firstPressedPad;
      }
    } else activePad = firstPressedPad || firstUsedPad;
    if (activePad) lastActivePad = activePad;
    reportDevice();
    if (activePad) handleActivePad(activePad);
    reportStatus();
    const pad = currentPad();
    if (pad && host.padSample) {
      const { axes: axes, buttons: buttons } = pad.source;
      sample.x = sanitizePadAxis(axes[0]);
      sample.y = sanitizePadAxis(axes[1]);
      sample.rx = sanitizePadAxis(axes[2]);
      sample.ry = sanitizePadAxis(axes[3]);
      sample.lt = readPadButtonValue(buttons[6]);
      sample.rt = readPadButtonValue(buttons[7]);
      sample.buttons = pad.raw;
      host.padSample(sample);
    }
  }

  /** Merges the active pad into the frame's input command. */
  function mix(input: any, lookScale: number, ads: number, weapons: any, prompt: any): any {
    if (!activePad) return input;
    const pad = activePad;
    const buttons = pad.held | pendingEdges;
    const moveScale = pad.blockLeft ? 0 : stickResponseScale(pad.left, pad.inner, false);
    const lookStickScale = pad.blockRight ? 0 : stickResponseScale(pad.right, pad.inner, true);
    if (moveScale || lookStickScale || buttons) padUsedInGame = true;
    if (!input.right) input.right = pad.x * moveScale || 0;
    if (!input.forward) input.forward = -pad.y * moveScale || 0;
    const adsSensitivity = clampRange(settings.padADS || 0.45, 0.2, 1);
    let lookGain =
      lookStickScale * clampRange(settings.stick || 1, 0.35, 2.2) * (1 - (1 - adsSensitivity) * ads) * lookScale;
    if (lookGain && settings.padSlow && host.aimGain)
      lookGain *= host.aimGain(settings.padSlow, pad.right * lookStickScale, ads);
    input.lookX += pad.rx * lookGain * 3.96;
    input.lookY += pad.ry * lookGain * (settings.padInvert ? 2.69 : -2.69);
    input.fire ||= !!(buttons & PAD_BIT_RT);
    input.aim ||= !!(buttons & PAD_BIT_LT);
    input.crouch ||= !!(buttons & PAD_BIT_B);
    input.sprint ||= sprinting;
    input.jump ||= !!(buttons & PAD_BIT_A);
    input.melee ||= !!(buttons & PAD_BIT_RS);
    input.swap ||= !!(buttons & PAD_BIT_Y);
    input.light ||= !!(buttons & PAD_BIT_DPAD_LEFT);
    input.bank ||= !!(buttons & PAD_BIT_RB);
    input.flare ||= !!(buttons & PAD_BIT_LB);
    input.overdrive ||= !!(buttons & PAD_BIT_DPAD_UP);
    input.roulette ||= !!(buttons & PAD_BIT_DPAD_DOWN);
    if (pendingEdges & PAD_BIT_X) {
      if (prompt === 'ammo' || prompt === 'extract' || prompt === 'health') input.use = true;
      else input.reload = true;
    }
    if (pendingEdges & PAD_BIT_DPAD_RIGHT && weapons && !input.select)
      input.select = 1 + (((weapons.swap?.slot ?? weapons.current) + 1) % weapons.slots.length);
    pendingEdges = 0;
    return input;
  }

  /** Plays rumble for the frame's game events, throttled by priority. */
  function feedback(events: any): void {
    if (!settings.rumble || !activePad || !padUsedInGame || !host.active() || !events.length) return;
    const actuator = findRumbleActuator(activePad);
    if (!actuator) return;
    const rumble = chooseRumbleForEvents(events);
    if (!rumble) return;
    const [priority, duration, weak, strong] = rumble;
    if (!(priority <= rumblePriority && now - rumbleAt < (priority === rumblePriority && priority === 3 ? 32 : 55))) {
      rumbleActuator = actuator;
      rumbleAt = now;
      rumblePriority = priority;
      try {
        playRumbleEffect(actuator, duration, weak, strong)?.catch?.(() => {});
      } catch {}
    }
  }

  async function testRumble(): Promise<boolean> {
    const actuator = findRumbleActuator(currentPad());
    if (!settings.rumble || host.active() || !actuator) return false;
    rumbleActuator = actuator;
    try {
      const result = await playRumbleEffect(actuator, 170, 0.24, 0.29);
      return result === 'complete' || result === true;
    } catch {
      return false;
    }
  }

  return {
    poll: poll,
    clear: clear,
    keyboard: keyboard,
    disconnect: disconnect,
    suspend: suspend,
    mix: mix,
    feedback: feedback,
    testRumble: testRumble,
    get active() {
      return !!activePad;
    },
  };
}

/** Fills every `[data-binding]` element with the caption for the current input device. */
export function applyBindingCaptions(root: any, padLabels: any = PAD_BUTTON_LABELS[document.body.dataset.pad as any]): void {
  const captions: Record<string, string> =
    document.body?.dataset?.input === 'touch'
      ? {
          G: tx('touch button', 'Flare'),
          E: tx('touch button', 'Supply'),
          R: tx('touch button', 'Reload'),
          B: tx('touch button', 'Bank'),
          T: tx('touch button', 'Overdrive'),
          Y: tx('touch button', 'Roulette'),
        }
      : padLabels
        ? { G: padLabels.lb, E: padLabels.x, R: padLabels.x, B: padLabels.rb, T: t('D-pad ↑'), Y: t('D-pad ↓') }
        : {};
  for (const element of root.querySelectorAll('[data-binding]')) {
    const binding = element.dataset.binding;
    element.textContent = captions[binding] || binding;
  }
}

/** The controls reference shown in the menu: sections of [caption, action] rows. */
export function buildPadControlsReference(layout: any, settings: any = {}): any[] {
  const labels = PAD_BUTTON_LABELS[layout] || PAD_BUTTON_LABELS[settings.padLayout] || PAD_BUTTON_LABELS.xbox;
  const sprintRow =
    settings.padSprint === 'auto'
      ? [t('Full tilt'), t('Sprint forward')]
      : settings.padSprint === 'hold'
        ? [t('Hold {button}', { button: labels.ls }), t('Sprint')]
        : [t('Press {button}', { button: labels.ls }), t('Toggle sprint')];
  return [
    [
      t('Movement'),
      [
        [t('Left stick'), tx('player movement', 'Move')],
        [t('Right stick'), tx('player movement', 'Look')],
        sprintRow,
        [labels.b, t('Hold to crouch')],
        [labels.a, t('Jump or climb')],
        [t('D-pad ←'), t('Flashlight')],
        [labels.view, t('Toggle HUD')],
      ],
    ],
    [
      t('Weapons'),
      [
        [labels.rt, tx('weapon action', 'Fire')],
        [labels.lt, t('Aim down sights')],
        [labels.x, t('Reload or use')],
        [labels.y, t('Previous weapon')],
        [t('D-pad →'), t('Cycle four weapons')],
        [t('Press {button}', { button: labels.rs }), t('Melee')],
        [labels.lb, t('Throw flare')],
      ],
    ],
    [
      t('Arcade & menus'),
      [
        [labels.rb, t('Bank combo bonus')],
        [t('D-pad ↑'), t('Overdrive')],
        [t('D-pad ↓'), t('Weapon roulette')],
        [t('Stick / D-pad'), t('Navigate')],
        [labels.a + ' / ' + labels.b, t('Choose / back')],
        [labels.lb + ' / ' + labels.rb, t('Switch tabs')],
        [labels.start, t('Pause or resume')],
      ],
    ],
  ];
}
