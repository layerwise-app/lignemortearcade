import { createGamepadInput } from './gamepad-input-controller';
import { createTouchInput } from './touch-controls-overlay';
import { type KeyAction, SYSTEM_KEY_ACTIONS, bindingCode, keyActionFor, keySlotsOf, learnKeyLabel } from './key-bindings';

/** Radians of look per pixel of mouse movement at sensitivity 1. */
export const MOUSE_LOOK_RADIANS_PER_PIXEL = 0.00181;

/** `MouseEvent.buttons` bit of each mouse button code. */
const MOUSE_BUTTON_BITS: [code: string, bit: number][] = [
  ["Mouse0", 1],
  ["Mouse1", 4],
  ["Mouse2", 2],
  ["Mouse3", 8],
  ["Mouse4", 16],
];

/** Browsers go back and forward in history on these mouse buttons unless the press is cancelled. */
const FIRST_NAVIGATION_BUTTON = 3;

export const KEY_LOOK_DEAD_TIME = 1 / 30;

export const KEY_LOOK_RAMP_TIME = 0.18 - KEY_LOOK_DEAD_TIME;

/** Integral of the arrow-key look ramp: no turn for the first 1/30 s, then easing up to full speed at 0.18 s. */
export function keyLookRampIntegral(heldTime: number): number {
  const rampTime = Math.max(0, heldTime - KEY_LOOK_DEAD_TIME);
  return rampTime < KEY_LOOK_RAMP_TIME ? (rampTime * rampTime) / (2 * KEY_LOOK_RAMP_TIME) : rampTime - KEY_LOOK_RAMP_TIME / 2;
}

/** Look delta for this frame from an arrow key; while aiming the turn starts slow and ramps up. */
export function keyLookDelta(direction: number, heldTime: number, speed: number, aiming: any, dt: number): number {
  if (!aiming || !direction) return direction * dt * speed;
  const aimSpeed = Math.min(1.45, speed);
  const held = Math.abs(heldTime);
  return direction * (held >= 0.18 ? dt * aimSpeed : dt * 0.39 + (aimSpeed - 0.39) * (keyLookRampIntegral(held + dt) - keyLookRampIntegral(held)));
}

/** A pointer-lock request that has not been answered yet. */
interface PointerLockRequest {
  promise: boolean;
  retry: boolean;
}

/**
 * The game's input hub: keyboard, mouse and pointer lock, plus hand-off to the gamepad and
 * touch handlers. `read()` returns the combined input for one frame.
 */
export function createGameInput(canvas: HTMLCanvasElement, hooks: any, settings: any) {
  // Keys and mouse buttons, by binding code.
  const heldKeys = new Set<string>();
  const tappedKeys = new Set<string>();
  const padMaps = hooks.maps;
  let touch: any;
  const pad = createGamepadInput(
    {
      ...hooks,
      device(deviceName: string) {
        if (deviceName) touch?.leave();
        hooks.device?.(deviceName);
      },
    },
    settings,
    padMaps?.devices,
  );
  let padRevision = -1;
  let mouseDX = 0;
  let mouseDY = 0;
  // Direction of a pending mouse wheel step (-1 or 1), or false when there is none.
  let wheelStep: any = false;
  let keyLookXTime = 0;
  let keyLookYTime = 0;
  let locked = false;
  // True when pointer lock was refused and the game falls back to button-drag looking.
  let unlockedLook = false;
  let lockRequest: PointerLockRequest | null = null;
  let lastWheelTime = -Infinity;

  function clear(): void {
    pad.clear();
    touch?.clear();
    heldKeys.clear();
    tappedKeys.clear();
    mouseDX = mouseDY = 0;
    wheelStep = false;
    lastWheelTime = -Infinity;
    keyLookXTime = keyLookYTime = 0;
  }

  if (hooks.touch)
    touch = createTouchInput(hooks, settings, () => {
      lockRequest = null;
      unlockedLook = false;
      clear();
      pad.keyboard();
    });

  function useKeyboard(): void {
    if (touch?.enabled) {
      touch.leave();
      hooks.device?.("");
    }
    pad.keyboard();
  }

  // Returns `any` because the result is also used as 0/1 in arithmetic.
  const isDown = (action: KeyAction): any => {
    const [main, alternative] = keySlotsOf(action);
    return heldKeys.has(main) || tappedKeys.has(main) || heldKeys.has(alternative) || tappedKeys.has(alternative);
  };

  function isHeld(action: KeyAction): boolean {
    const [main, alternative] = keySlotsOf(action);
    return heldKeys.has(main) || heldKeys.has(alternative);
  }

  function press(code: string): void {
    heldKeys.add(code);
    tappedKeys.add(code);
  }

  /** Lets go of a key or button and restarts the look ramps that depended on it. */
  function letGo(code: string): void {
    if (!heldKeys.delete(code)) return;
    const action = keyActionFor(code);
    if (action === "lookLeft" || action === "lookRight") keyLookXTime = 0;
    if (action === "lookUp" || action === "lookDown") keyLookYTime = 0;
    if (action === "aim" && !isHeld("aim")) keyLookXTime = keyLookYTime = 0;
  }

  /** Runs an action that acts once per press; returns false when the key has none. */
  function runSystemAction(action: KeyAction | undefined, repeated: boolean): boolean {
    if (!SYSTEM_KEY_ACTIONS.has(action)) return false;
    if (repeated) return true;
    if (action === "pause") hooks.pause();
    else if (action === "hud") hooks.hud?.();
    else if (action === "full") hooks.full?.();
    else if (!locked) lock(true);
    return true;
  }

  function lockFailed(request: PointerLockRequest | null): void {
    if (!request || lockRequest !== request || !hooks.active() || document.pointerLockElement === canvas) return;
    lockRequest = null;
    unlockedLook = true;
    mouseDX = mouseDY = 0;
    hooks.lock?.(false, request.retry);
  }

  async function lock(retry = false): Promise<void> {
    if (touch?.enabled) {
      touch.show();
      return;
    }
    if (!hooks.active() || lockRequest || document.pointerLockElement === canvas || (pad.active && !retry)) return;
    unlockedLook = false;
    releaseMouseButtons();
    mouseDX = mouseDY = 0;
    const request: PointerLockRequest = (lockRequest = { promise: false, retry: retry });
    try {
      if (!canvas.requestPointerLock) return lockFailed(request);
      const pending: any = canvas.requestPointerLock();
      request.promise = !!pending?.then;
      await pending;
    } catch {
      lockFailed(request);
    }
  }

  function release(): void {
    lockRequest = null;
    locked = unlockedLook = false;
    clear();
    touch?.hide();
    if (document.pointerLockElement === canvas) document.exitPointerLock();
  }

  document.addEventListener("pointerlockchange", () => {
    const nowLocked = document.pointerLockElement === canvas;
    if (nowLocked !== locked) {
      locked = nowLocked;
      if (locked) {
        lockRequest = null;
        if (touch?.enabled) {
          locked = false;
          document.exitPointerLock();
          return;
        }
        if (!hooks.active()) {
          release();
          return;
        }
        unlockedLook = false;
        mouseDX = mouseDY = 0;
        hooks.lock?.(true);
      } else onFocusLost();
    }
  });
  document.addEventListener("pointerlockerror", () => {
    if (!lockRequest?.promise) lockFailed(lockRequest);
  });

  const onFocusLost = () => {
    padMaps?.suspend();
    pad.suspend();
    clear();
    if (hooks.active()) hooks.pause();
  };

  window.addEventListener("gamepaddisconnected", (event) => {
    padMaps?.disconnect(event.gamepad.index);
    pad.disconnect(event.gamepad.index);
  });
  window.addEventListener("blur", onFocusLost);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) onFocusLost();
  });
  window.addEventListener(
    "keydown",
    (event) => {
      if ((event.target as any)?.id === "tag" && !event.repeat && !event.isComposing) pad.keyboard();
    },
    true,
  );
  window.addEventListener("keydown", (event) => {
    if (padMaps?.active) return;
    learnKeyLabel(event);
    const code = bindingCode(event.code);
    const action = keyActionFor(code);
    if (event.code === "Enter" && pad.active && hooks.soundGesture?.(event)) {
      event.preventDefault();
      return;
    }
    if (event.metaKey) {
      if (hooks.active()) clear();
      return;
    }
    // Ctrl combinations belong to the browser, except game keys pressed while Ctrl is held as a game key.
    if (
      event.altKey ||
      event.isComposing ||
      (event.ctrlKey &&
        code !== "Control" &&
        (!hooks.active() || !action || SYSTEM_KEY_ACTIONS.has(action) || !heldKeys.has("Control")))
    )
      return;
    if (!event.repeat) useKeyboard();
    if (event.code === "F3") {
      event.preventDefault();
      if (!event.repeat) hooks.debug?.();
      return;
    }
    if (!hooks.active()) {
      if (!event.repeat) hooks.menuKey?.(event);
      return;
    }
    if (event.code === "Escape") {
      event.preventDefault();
      if (!event.repeat) hooks.pause();
      return;
    }
    if (!action) return;
    event.preventDefault();
    if (!runSystemAction(action, event.repeat) && !event.repeat) press(code);
  });
  window.addEventListener("keyup", (event) => {
    const code = bindingCode(event.code);
    // The other Shift or Ctrl key is still down.
    if ((code === "Shift" && event.shiftKey) || (code === "Control" && event.ctrlKey)) return;
    letGo(code);
  });
  canvas.oncontextmenu = (event) => {
    if (hooks.active()) event.preventDefault();
  };
  window.addEventListener("mousedown", (event) => {
    if (padMaps?.active || touch?.syntheticMouse || (event as any).sourceCapabilities?.firesTouchEvents) return;
    if (pad.active && event.target === canvas && event.button === 0 && hooks.soundGesture?.(event)) {
      event.preventDefault();
      return;
    }
    pad.keyboard();
    if (!hooks.active()) return;
    if (!locked && !unlockedLook) {
      if (!lockRequest) lock();
      event.preventDefault();
      return;
    }
    const code = "Mouse" + event.button;
    if (!runSystemAction(keyActionFor(code), false)) press(code);
    event.preventDefault();
  });

  function releaseMouseButtons(): void {
    for (const [code] of MOUSE_BUTTON_BITS) {
      letGo(code);
      tappedKeys.delete(code);
    }
  }

  window.addEventListener("mouseup", (event) => {
    if (event.button >= FIRST_NAVIGATION_BUTTON && hooks.active()) event.preventDefault();
    letGo("Mouse" + event.button);
  });
  window.addEventListener("pointercancel", releaseMouseButtons);
  window.addEventListener("mouseout", (event) => {
    if (unlockedLook && !event.relatedTarget) releaseMouseButtons();
  });
  window.addEventListener("mousemove", (event) => {
    if (padMaps?.active) return;
    if (
      pad.active &&
      (locked || unlockedLook || !hooks.active()) &&
      Math.abs(event.movementX) + Math.abs(event.movementY) > 3
    )
      pad.keyboard();
    if (hooks.active()) {
      if (unlockedLook) {
        for (const [code, bit] of MOUSE_BUTTON_BITS) if (!(event.buttons & bit)) letGo(code);
      }
      if (locked || (unlockedLook && !lockRequest && (heldKeys.has("Mouse0") || heldKeys.has("Mouse2") || event.buttons & 4))) {
        mouseDX += event.movementX;
        mouseDY += event.movementY;
      }
    }
  });
  window.addEventListener(
    "wheel",
    (event) => {
      if (!hooks.active() || !event.deltaY || event.ctrlKey || event.metaKey) return;
      useKeyboard();
      if (event.timeStamp - lastWheelTime > 160) wheelStep = Math.sign(event.deltaY);
      lastWheelTime = event.timeStamp;
      event.preventDefault();
    },
    { passive: false },
  );

  /** Builds this frame's input from keyboard and mouse, then lets touch or the gamepad add theirs. */
  function read(dt: number, aimAmount = 0, loadout: any = null, padContext: any = null): any {
    const mouseScale = MOUSE_LOOK_RADIANS_PER_PIXEL * settings.sensitivity * (1 - aimAmount * 0.325);
    const keyLookX = +isDown("lookRight") - isDown("lookLeft");
    const keyLookY = +isDown("lookUp") - isDown("lookDown");
    const aiming = isDown("aim");
    if (!aiming || Math.sign(keyLookXTime) !== keyLookX) keyLookXTime = 0;
    if (!aiming || Math.sign(keyLookYTime) !== keyLookY) keyLookYTime = 0;
    const input = {
      forward: +isDown("forward") - isDown("back"),
      right: +isDown("right") - isDown("left"),
      lookX: mouseDX * mouseScale + keyLookDelta(keyLookX, keyLookXTime, 1.83, aiming, dt),
      lookY: mouseDY * mouseScale * (settings.invert ? 1 : -1) + keyLookDelta(keyLookY, keyLookYTime, 1.3, aiming, dt),
      fire: isDown("fire"),
      aim: aiming,
      sprint: isDown("sprint"),
      crouch: isDown("crouch"),
      jump: isDown("jump"),
      reload: isDown("reload"),
      swap: (!loadout && !!wheelStep) || isDown("swap"),
      select: isDown("weapon1")
        ? 1
        : isDown("weapon2")
          ? 2
          : isDown("weapon3")
            ? 3
            : isDown("weapon4")
              ? 4
              : wheelStep && loadout
                ? 1 + (((loadout.swap?.slot ?? loadout.current) + wheelStep + loadout.slots.length) % loadout.slots.length)
                : 0,
      bank: isDown("bank"),
      overdrive: isDown("overdrive"),
      roulette: isDown("roulette"),
      melee: isDown("melee"),
      use: isDown("use"),
      light: isDown("light"),
      flare: isDown("flare"),
    };
    if (aiming) {
      keyLookXTime += keyLookX * dt;
      keyLookYTime += keyLookY * dt;
    }
    mouseDX = mouseDY = 0;
    wheelStep = false;
    tappedKeys.clear();
    return touch?.enabled ? touch.mix(input, dt, aimAmount, loadout) : pad.mix(input, dt, aimAmount, loadout, padContext);
  }

  /** Per-frame device polling: drives the pad remapping screen or the gamepad handler. */
  function poll(now: number): void {
    if (document.hidden || !document.hasFocus()) return;
    if (padMaps?.active) {
      hooks.padSetup(padMaps.step(now));
      return;
    }
    pad.poll(now);
    if (padMaps && padRevision !== padMaps.revision) {
      padRevision = padMaps.revision;
      hooks.padList?.();
    }
  }

  return {
    lock: lock,
    clear: clear,
    read: read,
    release: release,
    poll: poll,
    cancelTouches: () => touch?.clear(),
    updateTouch: () => touch?.update(),
    rearm: pad.suspend,
    testRumble: pad.testRumble,
    feedback: pad.feedback,
    get gamepad() {
      return pad.active;
    },
  };
}
