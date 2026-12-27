import { createGamepadInput } from './gamepad-input-controller';
import { createTouchInput } from './touch-controls-overlay';

/** Radians of look per pixel of mouse movement at sensitivity 1. */
export const MOUSE_LOOK_RADIANS_PER_PIXEL = 0.00181;

/** Keys the game consumes while playing (their default browser action is prevented). */
export const GAMEPLAY_KEY_CODES = new Set([
  "KeyW",
  "KeyS",
  "KeyA",
  "KeyD",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "ShiftLeft",
  "ShiftRight",
  "ControlLeft",
  "ControlRight",
  "Space",
  "KeyC",
  "KeyJ",
  "KeyX",
  "KeyR",
  "KeyQ",
  "Digit1",
  "Digit2",
  "Digit3",
  "Digit4",
  "KeyV",
  "KeyE",
  "KeyF",
  "KeyG",
  "KeyB",
  "KeyT",
  "KeyY",
]);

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
  let fireHeld = false;
  let aimHeld = false;
  let fireTapped = false;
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
    fireHeld = aimHeld = fireTapped = wheelStep = false;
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
  const isDown = (...codes: string[]): any => codes.some((code) => heldKeys.has(code) || tappedKeys.has(code));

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
    if (event.code === "Enter" && pad.active && hooks.soundGesture?.(event)) {
      event.preventDefault();
      return;
    }
    if (event.metaKey) {
      if (hooks.active()) clear();
      return;
    }
    // Ctrl combinations belong to the browser, except game keys pressed while Ctrl is held as crouch.
    if (
      event.altKey ||
      event.isComposing ||
      (event.ctrlKey &&
        event.code !== "ControlLeft" &&
        event.code !== "ControlRight" &&
        (!hooks.active() || !GAMEPLAY_KEY_CODES.has(event.code) || (!heldKeys.has("ControlLeft") && !heldKeys.has("ControlRight"))))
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
    if (event.code === "Escape" || event.code === "KeyP") {
      event.preventDefault();
      if (!event.repeat) hooks.pause();
      return;
    }
    if (event.code === "KeyM") {
      event.preventDefault();
      if (!event.repeat && !locked) lock(true);
      return;
    }
    if (event.code === "KeyH") {
      if (!event.repeat) hooks.hud?.();
      return;
    }
    if (event.code === "KeyN") {
      if (!event.repeat) hooks.full?.();
      return;
    }
    if (GAMEPLAY_KEY_CODES.has(event.code)) {
      event.preventDefault();
      if (!event.repeat) {
        heldKeys.add(event.code);
        tappedKeys.add(event.code);
      }
    }
  });
  window.addEventListener("keyup", (event) => {
    heldKeys.delete(event.code);
    if (event.code === "ArrowLeft" || event.code === "ArrowRight") keyLookXTime = 0;
    if (event.code === "ArrowUp" || event.code === "ArrowDown") keyLookYTime = 0;
    if (event.code === "KeyX" && !aimHeld) keyLookXTime = keyLookYTime = 0;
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
    if (event.button === 0) fireHeld = fireTapped = true;
    if (event.button === 2) aimHeld = true;
    event.preventDefault();
  });

  function releaseAim(): void {
    aimHeld = false;
    if (!heldKeys.has("KeyX")) keyLookXTime = keyLookYTime = 0;
  }

  function releaseMouseButtons(): void {
    fireHeld = fireTapped = false;
    releaseAim();
  }

  window.addEventListener("mouseup", (event) => {
    if (event.button === 0) fireHeld = false;
    if (event.button === 2) releaseAim();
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
        if (!(event.buttons & 1)) fireHeld = false;
        if (aimHeld && !(event.buttons & 2)) releaseAim();
      }
      if (locked || (unlockedLook && !lockRequest && (fireHeld || aimHeld || event.buttons & 4))) {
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
    const keyLookX = +isDown("ArrowRight") - isDown("ArrowLeft");
    const keyLookY = +isDown("ArrowUp") - isDown("ArrowDown");
    const aiming = aimHeld || isDown("KeyX");
    if (!aiming || Math.sign(keyLookXTime) !== keyLookX) keyLookXTime = 0;
    if (!aiming || Math.sign(keyLookYTime) !== keyLookY) keyLookYTime = 0;
    const input = {
      forward: +isDown("KeyW") - isDown("KeyS"),
      right: +isDown("KeyD") - isDown("KeyA"),
      lookX: mouseDX * mouseScale + keyLookDelta(keyLookX, keyLookXTime, 1.83, aiming, dt),
      lookY: mouseDY * mouseScale * (settings.invert ? 1 : -1) + keyLookDelta(keyLookY, keyLookYTime, 1.3, aiming, dt),
      fire: fireHeld || fireTapped || isDown("KeyJ"),
      aim: aiming,
      sprint: isDown("ShiftLeft", "ShiftRight"),
      crouch: isDown("KeyC", "ControlLeft", "ControlRight"),
      jump: isDown("Space"),
      reload: isDown("KeyR"),
      swap: (!loadout && !!wheelStep) || isDown("KeyQ"),
      select: isDown("Digit1")
        ? 1
        : isDown("Digit2")
          ? 2
          : isDown("Digit3")
            ? 3
            : isDown("Digit4")
              ? 4
              : wheelStep && loadout
                ? 1 + (((loadout.swap?.slot ?? loadout.current) + wheelStep + loadout.slots.length) % loadout.slots.length)
                : 0,
      bank: isDown("KeyB"),
      overdrive: isDown("KeyT"),
      roulette: isDown("KeyY"),
      melee: isDown("KeyV"),
      use: isDown("KeyE"),
      light: isDown("KeyF"),
      flare: isDown("KeyG"),
    };
    if (aiming) {
      keyLookXTime += keyLookX * dt;
      keyLookYTime += keyLookY * dt;
    }
    mouseDX = mouseDY = 0;
    wheelStep = fireTapped = false;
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
