/**
 * How one of the 20 logical pad slots is read from a raw device.
 * Slots 0-3 are the standard axes (sticks), slots 4-19 are standard buttons 0-15.
 */
export interface PadBinding {
  kind: "button" | "stick" | "axis" | "hat";
  index: number;
  sign?: number;
  rest?: number;
  position?: number;
}

/** Axis and button counts of a device. */
interface PadShape {
  axes: number;
  buttons: number;
}

/** localStorage key prefix for saved custom pad mappings. */
export const PAD_MAP_STORAGE_PREFIX = "ligne-morte.pad-map.1.";

/** Slots that may be skipped while remapping (standard buttons 8, 10 and 11). */
export const isOptionalPadSlot = (slot: number) => slot === 12 || slot === 14 || slot === 15;

export const clampUnitInterval = (value: number) => Math.min(1, Math.max(0, value));

/** Reads a raw axis, treating missing or non-finite values as centred. */
export const readPadAxisOrZero = (pad: any, axisIndex: number): number =>
  Number.isFinite(pad.axes[axisIndex]) ? pad.axes[axisIndex] : 0;

/** Analog value (0..1) of a button given as a GamepadButton or a bare number. */
export function padButtonAnalogValue(button: any): number {
  const value = typeof button == "number" ? button : button?.value;
  return Number.isFinite(value) && value > 0 ? clampUnitInterval(value) : +!!button?.pressed;
}

export const isPadButtonFirmlyPressed = (button: any) => !!button?.pressed || padButtonAnalogValue(button) > 0.55;

/** True when a device has enough axes and buttons to be remapped. */
export function isRemappablePadShape({ axes: axisCount, buttons: buttonCount }: PadShape): boolean {
  const minButtons = axisCount === 4 ? 13 : axisCount === 5 ? 9 : 7;
  return (
    Number.isInteger(axisCount) &&
    axisCount >= 4 &&
    axisCount <= 64 &&
    Number.isInteger(buttonCount) &&
    buttonCount >= minButtons &&
    buttonCount <= 128
  );
}

/** True when a tracked entry still describes the same physical device as `pad`. */
export function padEntryMatchesDevice(entry: any, pad: any, fallbackIndex: number): any {
  return (
    entry &&
    entry.index === (Number.isInteger(pad.index) ? pad.index : fallbackIndex) &&
    entry.id === pad.id &&
    entry.standard === (pad.mapping === "standard") &&
    entry.axes === pad.axes.length &&
    entry.buttons === pad.buttons.length
  );
}

/** True when two bindings use the same physical control and so cannot both be assigned. */
export function padBindingsConflict(first: any, second: any): boolean {
  if (!first || !second || first.index !== second.index) return false;
  if (first.kind === "button" || second.kind === "button") return first.kind === second.kind;
  if (first.kind !== second.kind || first.kind === "stick") return true;
  if (first.kind === "hat") {
    const distance = Math.abs(first.position - second.position);
    return distance < 2 || distance === 7;
  }
  return first.sign === second.sign || first.rest !== second.rest;
}

/** Validates one saved binding for the given slot and device shape. */
export function isValidPadBinding(binding: any, slot: number, shape: PadShape): boolean {
  if (binding === null) return isOptionalPadSlot(slot);
  if (!binding || !Number.isInteger(binding.index) || binding.index < 0) return false;
  const { kind, index, sign, rest, position } = binding;
  if (kind === "button") return slot >= 4 && index < shape.buttons;
  if (index >= shape.axes) return false;
  if (kind === "hat") return slot >= 16 && Number.isInteger(position) && position >= 0 && position <= 7;
  if (sign !== 1 && sign !== -1) return false;
  if (kind === "stick") return slot < 4;
  return kind === "axis" && (slot === 10 || slot === 11 || slot >= 16) && (rest === 0 || rest === -sign);
}

/** Validates a complete saved mapping (20 slots, no control used twice). */
export function isValidPadBindingSet(bindings: any, shape: PadShape): boolean {
  if (!isRemappablePadShape(shape) || !Array.isArray(bindings) || bindings.length !== 20) return false;
  for (let slot = 0; slot < bindings.length; slot++) {
    if (!isValidPadBinding(bindings[slot], slot, shape)) return false;
    for (let earlier = 0; earlier < slot; earlier++) if (padBindingsConflict(bindings[slot], bindings[earlier])) return false;
  }
  return true;
}

/** Converts a hat-switch axis value to one of 8 positions, or -1 when the hat is at rest. */
export function hatAxisToPosition(axisValue: number): number {
  return Math.abs(axisValue) > 1.01 ? -1 : Math.round((axisValue + 1) * 3.5);
}

/** Reads the value of one binding from a raw device. */
export function readPadBindingValue(binding: PadBinding | null | undefined, pad: any): number {
  if (!binding) return 0;
  const { kind, index, sign, rest } = binding as any;
  if (kind === "button") return padButtonAnalogValue(pad.buttons[index]);
  const axisValue = pad.axes[index];
  if (!Number.isFinite(axisValue)) return 0;
  if (kind === "stick") return Math.max(-1, Math.min(1, axisValue * sign));
  if (kind === "axis") return clampUnitInterval((axisValue - rest) / (sign - rest));
  const hatPosition = hatAxisToPosition(axisValue);
  if (hatPosition < 0) return 0;
  const distance = Math.abs(hatPosition - (binding.position as number));
  return distance < 2 || distance === 7 ? 1 : 0;
}

/** Builds (once) and refreshes a standard-layout view of a custom-mapped device. */
export function refreshRemappedPadView(entry: any): any {
  const { raw, bindings } = entry;
  const view = (entry.view ??= {
    id: entry.id,
    index: entry.index,
    connected: true,
    mapping: "standard",
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 16 }, () => ({})),
    get vibrationActuator() {
      return entry.raw.vibrationActuator;
    },
    get hapticActuators() {
      return entry.raw.hapticActuators;
    },
  });
  view.timestamp = raw.timestamp;
  for (let axis = 0; axis < 4; axis++) view.axes[axis] = readPadBindingValue(bindings[axis], raw);
  for (let buttonIndex = 0; buttonIndex < 16; buttonIndex++) {
    const binding = bindings[buttonIndex + 4];
    const button = view.buttons[buttonIndex];
    const rawButton = binding?.kind === "button" ? raw.buttons[binding.index] : null;
    button.value = readPadBindingValue(binding, raw);
    button.pressed = !!rawButton?.pressed || button.value > 0.5;
    button.touched = !!rawButton?.touched || button.value > 0;
  }
  return view;
}

/**
 * Captures the resting value of every axis, or null while the device is not at rest
 * (a button is down, an axis is half way, or fewer than four axes are centred).
 */
export function capturePadRestAxes(pad: any, standard: boolean): number[] | null {
  if (pad.buttons.some((button: any) => button?.pressed || padButtonAnalogValue(button) > 0.18)) return null;
  const restValues: number[] = [];
  let centred = 0;
  for (let axis = 0; axis < pad.axes.length; axis++) {
    const value = readPadAxisOrZero(pad, axis);
    if (Math.abs(value) < 0.26) {
      restValues.push(0);
      centred++;
    } else {
      if ((standard && axis < 4) || Math.abs(value) < 0.84) return null;
      restValues.push(Math.abs(value) > 1.01 ? value : Math.sign(value));
    }
  }
  return centred >= 4 ? restValues : null;
}

/** True when every control is back at the captured resting values. */
export function isPadAtRest(pad: any, restValues: number[]): boolean {
  if (pad.buttons.some((button: any) => button?.pressed || padButtonAnalogValue(button) > 0.18)) return false;
  for (let axis = 0; axis < restValues.length; axis++) {
    const rest = restValues[axis];
    const value = readPadAxisOrZero(pad, axis);
    if (Math.abs(rest) > 1) {
      if (hatAxisToPosition(value) >= 0) return false;
    } else if (Math.abs(value - rest) > 0.27) return false;
  }
  return true;
}

/** Finds the single axis (or hat) that has clearly moved away from rest, for the given slot. */
export function detectMovedPadAxis(pad: any, restValues: number[], slot: number): PadBinding | null {
  let candidate: PadBinding | null = null;
  let strongest = 0;
  let runnerUp = 0;
  for (let axis = 0; axis < pad.axes.length; axis++) {
    const rest = restValues[axis];
    const value = readPadAxisOrZero(pad, axis);
    if (slot >= 16 && Math.abs(rest) > 1) {
      const hatPosition = hatAxisToPosition(value);
      if (hatPosition >= 0) return { kind: "hat", index: axis, position: hatPosition };
    }
    if (Math.abs(rest) > 1 || (slot < 4 && rest)) continue;
    const sign = Math.sign(value - rest);
    if (!sign || sign === rest) continue;
    const travel = clampUnitInterval((value - rest) / (sign - rest));
    if (travel > strongest) {
      runnerUp = strongest;
      strongest = travel;
      candidate =
        slot < 4 ? { kind: "stick", index: axis, sign: sign } : { kind: "axis", index: axis, sign: sign, rest: rest };
    } else {
      runnerUp = Math.max(runnerUp, travel);
    }
  }
  return strongest >= 0.6 && strongest - runnerUp > 0.16 ? candidate : null;
}

/** Detects which control the player is currently operating, for the given slot. */
export function detectOperatedPadControl(pad: any, restValues: number[], slot: number): PadBinding | null {
  if (slot < 4 || slot === 10 || slot === 11 || slot >= 16) {
    const axisBinding = detectMovedPadAxis(pad, restValues, slot);
    if (axisBinding || slot < 4) return axisBinding;
  }
  const pressedIndex = pad.buttons.findIndex(isPadButtonFirmlyPressed);
  return pressedIndex < 0 ? null : { kind: "button", index: pressedIndex };
}

/**
 * Tracks connected gamepads, applies saved custom mappings to them, and runs the
 * interactive "press each control" remapping session.
 */
export function createGamepadRemapper(readPads: () => any = () => globalThis.navigator?.getGamepads?.()) {
  const entries: any[] = [];
  const mappedPads: any[] = [];
  const sessionBindings = new Map<string, any>();
  let capture: any = null;
  let revision = 0;

  function describePad(pad: any, fallbackIndex: number): any {
    const entry: any = {
      id: pad.id,
      index: Number.isInteger(pad.index) ? pad.index : fallbackIndex,
      standard: pad.mapping === "standard",
      axes: pad.axes.length,
      buttons: pad.buttons.length,
    };
    const key = (entry.key = PAD_MAP_STORAGE_PREFIX + JSON.stringify([entry.id, entry.standard, entry.axes, entry.buttons]));
    let saved = sessionBindings.get(key);
    if (!sessionBindings.has(key))
      try {
        saved = JSON.parse(localStorage.getItem(key) as string);
      } catch {}
    entry.bindings = isValidPadBindingSet(saved, entry) ? saved : null;
    return entry;
  }

  /** Reads the browser's pad list and keeps `entries` in step with it. */
  function scan(): any {
    let pads: any;
    try {
      pads = readPads();
    } catch (error) {
      if (entries.length) {
        entries.length = 0;
        revision++;
      }
      throw error;
    }
    const count = pads?.length || 0;
    let changed = count !== entries.length;
    entries.length = count;
    for (let slot = 0; slot < count; slot++) {
      const pad = pads[slot];
      if (!pad || pad.connected === false || !pad.axes || !pad.buttons) {
        if (entries[slot]) {
          entries[slot] = null;
          changed = true;
        }
        continue;
      }
      if (!padEntryMatchesDevice(entries[slot], pad, slot)) {
        entries[slot] = describePad(pad, slot);
        changed = true;
      }
      entries[slot].raw = pad;
    }
    if (changed) revision++;
    return pads;
  }

  /** The pad list, with custom-mapped devices replaced by their standard-layout views. */
  function devices(): any {
    const pads = scan();
    let anyMapped = false;
    for (let slot = 0; slot < entries.length; slot++) {
      const entry = entries[slot];
      if (entry?.bindings) {
        if (!anyMapped) {
          anyMapped = true;
          mappedPads.length = entries.length;
          for (let earlier = 0; earlier < slot; earlier++) mappedPads[earlier] = pads[earlier];
        }
        mappedPads[slot] = refreshRemappedPadView(entry);
      } else if (anyMapped) mappedPads[slot] = pads[slot];
    }
    return anyMapped ? mappedPads : pads;
  }

  function available() {
    const list = [];
    for (const entry of entries)
      if (entry) {
        const { index, id, standard, axes, buttons, bindings } = entry;
        list.push({ index, id, standard, axes, buttons, bindings, mapped: !!bindings });
      }
    return list;
  }

  const findEntry = (padIndex: number) => entries.find((entry) => entry && entry.index === padIndex);

  function disconnect(padIndex: number): void {
    const slot = entries.findIndex((entry) => entry && entry.index === padIndex);
    if (slot < 0) return;
    if (capture?.entry === entries[slot]) capture.phase = "lost";
    entries[slot] = null;
    revision++;
  }

  function start(padIndex: number): boolean {
    const entry = findEntry(padIndex);
    if (capture || !entry || !isRemappablePadShape(entry)) return false;
    capture = { entry: entry, bindings: [], phase: "neutral", base: null, menuSince: null, armQuit: false };
    return true;
  }

  function suspend(): void {
    if (!capture || capture.phase === "lost") return;
    capture.armQuit = false;
    capture.menuSince = null;
    capture.held = true;
    capture.pending = null;
    if (capture.phase !== "done") capture.phase = "neutral";
  }

  /** Advances the remapping session by one frame and reports what the setup screen should show. */
  function step(now: number = performance.now()): any {
    const session = capture;
    if (!session) return null;
    try {
      scan();
    } catch {
      session.phase = "lost";
    }
    const { entry, bindings } = session;
    if (findEntry(entry.index) !== entry) session.phase = "lost";
    const raw = entry.raw;
    if (session.phase === "lost") return { index: bindings.length, phase: "lost", optional: false };
    const status: any = {};
    // Holding Menu for 1.4 s quits, but only after it has been seen released once.
    if (entry.bindings ? readPadBindingValue(entry.bindings[13], raw) > 0.5 : entry.standard && isPadButtonFirmlyPressed(raw.buttons[9])) {
      if (session.armQuit) {
        session.menuSince ??= now;
        if (now - session.menuSince >= 1400) status.quit = true;
      }
    } else {
      session.armQuit = true;
      session.menuSince = null;
    }
    if (session.phase === "neutral") {
      if (session.base) {
        if (isPadAtRest(raw, session.base)) {
          session.phase = "ready";
          session.calibrated = true;
        } else if (!session.calibrated) session.base = null;
      } else session.base = capturePadRestAxes(raw, entry.standard);
    } else if (session.phase === "ready") {
      const detected = detectOperatedPadControl(raw, session.base, bindings.length);
      if (detected) {
        if (isOptionalPadSlot(bindings.length) && padBindingsConflict(detected, bindings[5])) {
          session.pending = null;
          session.phase = "release";
        } else if (bindings.some((existing: any) => padBindingsConflict(existing, detected))) {
          session.phase = "duplicate";
        } else {
          session.pending = detected;
          session.phase = "release";
        }
      }
    } else if ((session.phase === "duplicate" || session.phase === "release") && isPadAtRest(raw, session.base)) {
      if (session.phase === "release") bindings.push(session.pending);
      session.pending = null;
      session.phase = bindings.length === 20 ? "done" : "ready";
    }
    status.index = bindings.length;
    status.optional = isOptionalPadSlot(bindings.length);
    status.phase = session.phase;
    status.bindings = bindings;
    if (session.phase === "done") {
      const confirmHeld = readPadBindingValue(bindings[4], raw) > 0.5;
      const backHeld = readPadBindingValue(bindings[5], raw) > 0.5;
      session.skipped ??= bindings.flatMap((binding: any, slot: number) => (binding ? [] : [slot]));
      status.skipped = session.skipped;
      status.confirm = !!(confirmHeld && !backHeld && !session.held);
      status.back = !!(backHeld && !session.held);
      session.held = confirmHeld || backHeld;
    }
    return status;
  }

  function undo(): boolean {
    const session = capture;
    if (!session || session.phase === "lost") return false;
    if (session.phase !== "release") {
      if (!session.bindings.length) return false;
      session.bindings.pop();
    }
    session.pending = null;
    session.skipped = null;
    session.held = false;
    session.phase = "neutral";
    return true;
  }

  function skip(): boolean {
    const session = capture;
    if (!session || session.phase !== "ready" || !isOptionalPadSlot(session.bindings.length)) return false;
    session.bindings.push(null);
    return true;
  }

  /** Applies a mapping (or clears it with null) and stores it; "session" means storage was unavailable. */
  function persist(entry: any, bindings: any): string {
    sessionBindings.set(entry.key, bindings);
    for (const other of entries) if (other?.key === entry.key) other.bindings = bindings;
    revision++;
    try {
      if (bindings) localStorage.setItem(entry.key, JSON.stringify(bindings));
      else localStorage.removeItem(entry.key);
      return "saved";
    } catch {
      return "session";
    }
  }

  function cancel(): void {
    capture = null;
  }

  function save(): string | false {
    if (capture?.phase !== "done" || findEntry(capture.entry.index) !== capture.entry || !isValidPadBindingSet(capture.bindings, capture.entry))
      return false;
    const result = persist(capture.entry, capture.bindings);
    cancel();
    return result;
  }

  function reset(padIndex: number): string | false {
    const entry = findEntry(padIndex);
    return !capture && !!entry && persist(entry, null);
  }

  return {
    devices: devices,
    available: available,
    start: start,
    step: step,
    undo: undo,
    skip: skip,
    save: save,
    cancel: cancel,
    reset: reset,
    disconnect: disconnect,
    suspend: suspend,
    get active() {
      return !!capture;
    },
    get revision() {
      return revision;
    },
  };
}
