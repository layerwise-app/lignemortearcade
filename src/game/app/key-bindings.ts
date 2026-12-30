import { t, tx } from '../i18n';

/** Something the player can put on a key or mouse button. */
export type KeyAction =
  | 'forward' | 'back' | 'left' | 'right'
  | 'lookUp' | 'lookDown' | 'lookLeft' | 'lookRight'
  | 'sprint' | 'crouch' | 'jump' | 'use' | 'light'
  | 'fire' | 'aim' | 'reload' | 'melee' | 'flare'
  | 'weapon1' | 'weapon2' | 'weapon3' | 'weapon4' | 'swap'
  | 'bank' | 'overdrive' | 'roulette'
  | 'pause' | 'hud' | 'full' | 'lock';

/** The two keys of an action: main and alternative. An empty string is a free slot. */
export type KeySlots = [string, string];
export type KeyBindings = Record<KeyAction, KeySlots>;

/**
 * Keys are stored as `KeyboardEvent.code` values, so they keep their place on every keyboard
 * layout. Left and right Shift and Ctrl count as one key, and mouse buttons are "Mouse0" to "Mouse4".
 */
const DEFAULT_KEY_BINDINGS: Readonly<KeyBindings> = {
  forward: ['KeyW', ''],
  back: ['KeyS', ''],
  left: ['KeyA', ''],
  right: ['KeyD', ''],
  lookUp: ['ArrowUp', ''],
  lookDown: ['ArrowDown', ''],
  lookLeft: ['ArrowLeft', ''],
  lookRight: ['ArrowRight', ''],
  sprint: ['Shift', ''],
  crouch: ['KeyC', 'Control'],
  jump: ['Space', ''],
  use: ['KeyE', ''],
  light: ['KeyF', ''],
  fire: ['Mouse0', 'KeyJ'],
  aim: ['Mouse2', 'KeyX'],
  reload: ['KeyR', ''],
  melee: ['KeyV', ''],
  flare: ['KeyG', ''],
  weapon1: ['Digit1', ''],
  weapon2: ['Digit2', ''],
  weapon3: ['Digit3', ''],
  weapon4: ['Digit4', ''],
  swap: ['KeyQ', ''],
  bank: ['KeyB', ''],
  overdrive: ['KeyT', ''],
  roulette: ['KeyY', ''],
  pause: ['KeyP', ''],
  hud: ['KeyH', ''],
  full: ['KeyN', ''],
  lock: ['KeyM', ''],
};

export const KEY_ACTIONS = Object.keys(DEFAULT_KEY_BINDINGS) as KeyAction[];

/** Actions that fire once per press and never reach the simulation. */
export const SYSTEM_KEY_ACTIONS: ReadonlySet<KeyAction | undefined> = new Set<KeyAction>(['pause', 'hud', 'full', 'lock']);

/**
 * Keys that can be bound. Left out: Esc (always pauses), Backspace and Delete (clear a slot), function
 * keys, Alt and the system key (the browser's), and Caps Lock (macOS reports no matching release).
 */
const BINDABLE_KEY =
  /^(Key[A-Z]|Digit\d|Numpad\w+|Arrow(Up|Down|Left|Right)|Space|Shift|Control|Tab|Enter|Insert|Home|End|PageUp|PageDown|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|IntlBackslash|IntlRo|IntlYen|Mouse[0-4])$/;

export const isBindableKey = (code: unknown): code is string => typeof code == 'string' && BINDABLE_KEY.test(code);

/** The code a key is bound under: both Shift keys are "Shift" and both Ctrl keys "Control". */
export const bindingCode = (eventCode: string): string =>
  eventCode === 'ShiftLeft' || eventCode === 'ShiftRight'
    ? 'Shift'
    : eventCode === 'ControlLeft' || eventCode === 'ControlRight'
      ? 'Control'
      : eventCode;

export function createDefaultKeyBindings(): KeyBindings {
  return Object.fromEntries(KEY_ACTIONS.map((action) => [action, [...DEFAULT_KEY_BINDINGS[action]]])) as KeyBindings;
}

/**
 * Checks saved bindings: unknown keys are dropped, a key used twice stays with the first action,
 * and an action the save does not know gets its defaults where those keys are still free.
 */
export function sanitizeKeyBindings(saved: any): KeyBindings {
  const bindings = createDefaultKeyBindings();
  if (!saved || typeof saved != 'object') return bindings;
  const used = new Set<string>();
  const claim = (code: unknown): string => {
    if (!isBindableKey(code) || used.has(code)) return '';
    used.add(code);
    return code;
  };
  const isSaved = (action: KeyAction) => Array.isArray(saved[action]);
  for (const action of KEY_ACTIONS)
    if (isSaved(action)) bindings[action] = [claim(saved[action][0]), claim(saved[action][1])];
  for (const action of KEY_ACTIONS)
    if (!isSaved(action)) bindings[action] = [claim(bindings[action][0]), claim(bindings[action][1])];
  return bindings;
}

let active: KeyBindings = createDefaultKeyBindings();
const actionByCode = new Map<string, KeyAction>();
const labelListeners = new Set<() => void>();

/** Calls `listener` whenever a key or button prompt may read differently. */
export function onControlLabelsChange(listener: () => void): void {
  labelListeners.add(listener);
}

export function announceControlLabels(): void {
  for (const listener of labelListeners) listener();
}

/** Makes `bindings` the ones the game listens to and shows. */
export function applyKeyBindings(bindings: KeyBindings): void {
  active = bindings;
  actionByCode.clear();
  for (const action of KEY_ACTIONS) for (const code of bindings[action]) if (code) actionByCode.set(code, action);
  announceControlLabels();
}
applyKeyBindings(active);

export const keyActionFor = (code: string): KeyAction | undefined => actionByCode.get(code);

export const keySlotsOf = (action: KeyAction): Readonly<KeySlots> => active[action];

/** Another action that lost or changed a key when it was given away. */
export interface DisplacedKey {
  action: KeyAction;
  /** Key the other action received in exchange, or "" when there was none to give. */
  received: string;
}

/**
 * Puts `code` on a slot. If another action holds it, the two trade keys, so rebinding
 * never silently takes away the only key of something else.
 */
export function assignKey(bindings: KeyBindings, action: KeyAction, slot: number, code: string): DisplacedKey | null {
  const previous = bindings[action][slot];
  if (previous === code) return null;
  let displaced: DisplacedKey | null = null;
  for (const other of KEY_ACTIONS) {
    const otherSlot = code ? bindings[other].indexOf(code) : -1;
    if (otherSlot < 0) continue;
    bindings[other][otherSlot] = previous;
    if (other !== action) displaced = { action: other, received: previous };
  }
  bindings[action][slot] = code;
  return displaced;
}

/** Characters printed on the keys of this keyboard, where they are known. */
const layoutLabels = new Map<string, string>();

/** US names of the keys whose code does not spell out what is printed on them. */
const US_KEY_LABELS: Record<string, string> = {
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  IntlBackslash: '<',
  IntlRo: '\\',
  IntlYen: '¥',
};

const NAMED_KEY_LABELS: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Shift: 'Shift',
  Control: 'Ctrl',
  Tab: 'Tab',
  Enter: 'Enter',
  Insert: 'Ins',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  Space: tx('keyboard key', 'Space'),
  Mouse0: tx('left mouse button, abbreviated', 'LMB'),
  Mouse1: tx('middle mouse button, abbreviated', 'MMB'),
  Mouse2: tx('right mouse button, abbreviated', 'RMB'),
  // Mice number their side buttons 4 and 5; the browser counts from 0.
  Mouse3: t('Mouse {number}', { number: 4 }),
  Mouse4: t('Mouse {number}', { number: 5 }),
};

const NUMPAD_LABELS: Record<string, string> = {
  Add: '+',
  Subtract: '-',
  Multiply: '*',
  Divide: '/',
  Decimal: '.',
  Comma: ',',
  Equal: '=',
};

/** Keys whose label depends on the keyboard layout. Digits do not: AZERTY prints both "&" and "1" there. */
const LAYOUT_KEY = /^(Key[A-Z]|Backquote|Minus|Equal|Bracket(Left|Right)|Backslash|Semicolon|Quote|Comma|Period|Slash|Intl\w+)$/;

/** Records what a key prints; returns whether that changed its label. */
function setLayoutLabel(code: string, character: string): boolean {
  // Latin characters only: a Cyrillic or Chinese input mode still has Latin letters on the keys.
  if (!LAYOUT_KEY.test(code) || !/^[!-~¡-ÿ]$/.test(character)) return false;
  const upper = character.toUpperCase();
  const label = upper.length === 1 ? upper : character;
  if (keyLabel(code) === label) return false;
  layoutLabels.set(code, label);
  return true;
}

/** Learns the layout from a key press, for browsers that cannot report it. */
export function learnKeyLabel(event: KeyboardEvent): void {
  if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
  if (setLayoutLabel(event.code, event.key)) announceControlLabels();
}

/** Asks the browser for the keyboard layout, where it can tell. */
export async function loadKeyboardLayout(): Promise<void> {
  try {
    const layout = await (navigator as any).keyboard?.getLayoutMap?.();
    let changed = false;
    layout?.forEach((character: string, code: string) => {
      if (setLayoutLabel(code, character)) changed = true;
    });
    if (changed) announceControlLabels();
  } catch {
    // Blocked, as in some embedded frames: labels are learned from key presses instead.
  }
}

/** What to call a key on screen, in the player's own keyboard layout. */
export function keyLabel(code: string): string {
  if (!code) return '';
  if (code.startsWith('Numpad')) {
    const name = code.slice(6);
    return 'Num ' + (NUMPAD_LABELS[name] ?? name);
  }
  return (
    NAMED_KEY_LABELS[code] ?? layoutLabels.get(code) ?? US_KEY_LABELS[code] ?? code.replace(/^(Key|Digit)/, '')
  );
}

/** Shown in place of a key when an action has none. */
export const NO_KEY_LABEL = '—';

/** The key to name in a prompt: the main one, or the alternative when that slot is empty. */
export const actionKeyLabel = (action: KeyAction): string => keyLabel(active[action][0] || active[action][1]) || NO_KEY_LABEL;

/** Every key of an action, such as "C / Ctrl". */
export const actionKeysLabel = (action: KeyAction): string =>
  active[action].filter(Boolean).map(keyLabel).join(' / ') || NO_KEY_LABEL;

/** Keys of actions that belong together, such as "W A S D", with any alternatives after a slash. */
export function keyGroupLabel(actions: KeyAction[]): string {
  const sets = [0, 1].map((slot) => actions.map((action) => keyLabel(active[action][slot])).filter(Boolean));
  return (
    sets
      .filter((labels) => labels.length)
      .map((labels) => labels.join(labels.every((label) => /^[↑↓←→]$/.test(label)) ? '' : ' '))
      .join(' / ') || NO_KEY_LABEL
  );
}

/** The look keys, in reading order. */
export const LOOK_KEY_ACTIONS: KeyAction[] = ['lookUp', 'lookDown', 'lookLeft', 'lookRight'];

/** Keys the menus use themselves, which a shortcut bound to the same key must not take over. */
const MENU_KEY = /^(Escape|Enter|NumpadEnter|Space|Tab|Shift|Control|Arrow\w+|Digit[123])$/;

/** The system action a key triggers while a menu is open, if any. */
export function menuShortcutFor(eventCode: string): KeyAction | undefined {
  const code = bindingCode(eventCode);
  const action = MENU_KEY.test(code) ? undefined : keyActionFor(code);
  return SYSTEM_KEY_ACTIONS.has(action) ? action : undefined;
}
