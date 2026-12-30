import { t, tx } from '../i18n';
import type { PadBinding } from './gamepad-remap-capture';
import { announceControlLabels } from './key-bindings';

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

/** A connected pad as far as its button names matter. */
interface MappedPad {
  /** The browser knows this pad, so its button numbers have standard names. */
  standard: boolean;
  /** Control assigned to each of the 20 logical slots; null when the pad has no custom layout. */
  bindings: (PadBinding | null)[] | null;
}

/** Label key of the standard buttons 0-15, which are the logical slots 4-19. */
const BUTTON_LABEL_KEYS = ['a', 'b', 'x', 'y', 'lb', 'rb', 'lt', 'rt', 'view', 'start', 'ls', 'rs', 'up', 'down', 'left', 'right'];

const FIRST_BUTTON_SLOT = 4;

const ARROWS: Record<string, string> = { up: '↑', down: '↓', left: '←', right: '→' };

const DPAD_LABELS: Record<string, string> = {
  up: t('D-pad ↑'),
  down: t('D-pad ↓'),
  left: t('D-pad ←'),
  right: t('D-pad →'),
};

const STICK_LABELS = [t('Left stick'), t('Right stick')];

/** Names the physical control behind a binding. */
function describeBinding(binding: PadBinding, family: Record<string, string>, standard: boolean): string {
  const { kind, index } = binding;
  if (kind === 'button') {
    const key = standard ? BUTTON_LABEL_KEYS[index] : undefined;
    // Pads without standard names count their buttons from 1, as system control panels do.
    return key ? (DPAD_LABELS[key] ?? family[key]) : t('Button {number}', { number: index + 1 });
  }
  if (kind === 'hat') return DPAD_LABELS[['up', 'right', 'down', 'left'][Math.round((binding.position as number) / 2) % 4]];
  if (standard && index < 4) {
    const positive = binding.sign === 1;
    return STICK_LABELS[index >> 1] + ' ' + (index % 2 ? (positive ? '↓' : '↑') : positive ? '→' : '←');
  }
  return tx('gamepad axis', 'Axis {number}', { number: index + 1 }) + (binding.sign === 1 ? ' +' : ' −');
}

/**
 * Button names of a pad family with a custom layout applied: each logical button is called
 * by the control the player assigned to it, or "" where the player skipped it.
 */
export function resolvePadButtonLabels(family: string, pad: MappedPad | null): Record<string, string> {
  const names = PAD_BUTTON_LABELS[family];
  const labels: Record<string, string> = { ...names, ...DPAD_LABELS, move: STICK_LABELS[0], look: STICK_LABELS[1] };
  if (!pad?.bindings) return labels;
  BUTTON_LABEL_KEYS.forEach((key, button) => {
    const binding = pad.bindings![button + FIRST_BUTTON_SLOT];
    if (binding !== undefined) labels[key] = binding ? describeBinding(binding, names, pad.standard) : '';
  });
  // Only a standard pad says which physical stick an axis belongs to.
  if (pad.standard)
    ['move', 'look'].forEach((key, side) => {
      const [across, along] = [pad.bindings![side * 2], pad.bindings![side * 2 + 1]];
      if (across && along && across.index < 4 && across.index >> 1 === along.index >> 1)
        labels[key] = STICK_LABELS[across.index >> 1];
    });
  return labels;
}

let currentPad: MappedPad | null = null;
const resolved = new Map<string, Record<string, string>>();

/** Tells the prompts which pad is in use. */
export function setPromptPad(pad: MappedPad | null): void {
  const mapped = pad?.bindings ? pad : null;
  if (mapped?.bindings === currentPad?.bindings) return;
  currentPad = mapped;
  resolved.clear();
  announceControlLabels();
}

/** Button names for prompts on the pad in use, or undefined when `device` is not a pad. */
export function padButtonLabels(device: string | undefined): Record<string, string> | undefined {
  if (!device || !PAD_BUTTON_LABELS[device]) return undefined;
  let labels = resolved.get(device);
  if (!labels) resolved.set(device, (labels = resolvePadButtonLabels(device, currentPad)));
  return labels;
}

/** Short form for the HUD, where a D-pad direction is only its arrow. */
export const shortPadLabel = (labels: Record<string, string>, key: string): string =>
  labels[key] === DPAD_LABELS[key] ? ARROWS[key] : labels[key];

/** True when the four D-pad actions are still on the D-pad. */
export const usesStandardDpad = (labels: Record<string, string>): boolean =>
  Object.keys(DPAD_LABELS).every((key) => labels[key] === DPAD_LABELS[key]);
