import { type DisplacedKey, type KeyAction, type KeyBindings, NO_KEY_LABEL, applyKeyBindings, assignKey, bindingCode, isBindableKey, keyLabel, learnKeyLabel, onControlLabelsChange } from './key-bindings';
import { t, tx } from '../i18n';

/** Names of the bindable actions, as listed in the settings. */
const KEY_ACTION_NAMES: Record<KeyAction, string> = {
  forward: t('Move forward'),
  back: t('Move back'),
  left: t('Move left'),
  right: t('Move right'),
  sprint: t('Sprint'),
  crouch: t('Crouch'),
  jump: t('Jump or climb'),
  lookUp: t('Look up'),
  lookDown: t('Look down'),
  lookLeft: t('Look left'),
  lookRight: t('Look right'),
  fire: tx('weapon action', 'Fire'),
  aim: t('Aim down sights'),
  reload: tx('weapon action', 'Reload'),
  melee: t('Melee'),
  flare: t('Throw flare'),
  weapon1: t('Carbine'),
  weapon2: t('Shotgun'),
  weapon3: t('Marksman rifle'),
  weapon4: t('Burst SMG'),
  swap: t('Previous weapon'),
  use: t('Resupply or extract'),
  light: t('Flashlight'),
  bank: t('Bank combo bonus'),
  overdrive: t('Activate Overdrive'),
  roulette: t('Weapon roulette'),
  pause: tx('control action', 'Pause'),
  hud: t('Toggle HUD'),
  full: t('Full screen'),
  lock: t('Retry mouse lock'),
};

const KEY_SECTIONS: [title: string, actions: KeyAction[]][] = [
  [t('Movement'), ['forward', 'back', 'left', 'right', 'sprint', 'crouch', 'jump', 'lookUp', 'lookDown', 'lookLeft', 'lookRight']],
  [t('Weapons'), ['fire', 'aim', 'reload', 'melee', 'flare', 'weapon1', 'weapon2', 'weapon3', 'weapon4', 'swap']],
  [t('Arcade & system'), ['use', 'light', 'bank', 'overdrive', 'roulette', 'pause', 'hud', 'full', 'lock']],
];

interface KeyBindingsPanelHost {
  bindings: () => KeyBindings;
  /** Saves the changed bindings. */
  save: () => void;
  /** Button names of the pad in use, if the menu is driven by one. */
  padLabels: () => Record<string, string> | undefined;
}

/**
 * The "Keys" settings tab: every action with its main and alternative key. Choosing a key
 * listens for the next key or mouse button and puts it there.
 */
export function createKeyBindingsPanel(host: KeyBindingsPanelHost) {
  let root: HTMLElement | null = null;
  let note: HTMLElement;
  let keyButtons: HTMLButtonElement[] = [];
  let listening: HTMLButtonElement | null = null;
  /** Result of the last change; replaces the instructions until the next one. */
  let message = '';
  /** Key or button whose release (and click) still belongs to the press that was just captured. */
  let capturedCode = '';

  const actionOf = (button: HTMLElement) => button.dataset.action as KeyAction;
  const slotOf = (button: HTMLElement) => Number(button.dataset.slot);

  function instructions(): string {
    const back = host.padLabels()?.b ?? 'Esc';
    return listening
      ? t('{action}: press a key or mouse button. Backspace clears it, {back} cancels.', {
          action: KEY_ACTION_NAMES[actionOf(listening)],
          back,
        })
      : message || t('Select a key to change it. The second column is an alternative.');
  }

  function refresh(): void {
    if (!root) return;
    const bindings = host.bindings();
    for (const button of keyButtons) {
      const action = actionOf(button);
      const slot = slotOf(button);
      const label = keyLabel(bindings[action][slot]);
      const unbound = !bindings[action][0] && !bindings[action][1];
      button.classList.toggle('listening', button === listening);
      button.classList.toggle('empty', !label);
      button.classList.toggle('missing', unbound && slot === 0);
      button.textContent = button === listening ? '…' : label || (unbound && slot === 0 ? t('Not set') : NO_KEY_LABEL);
      button.setAttribute(
        'aria-label',
        (slot
          ? t('{action}, alternative key: {key}', { action: KEY_ACTION_NAMES[action], key: label || t('Not set') })
          : t('{action}, main key: {key}', { action: KEY_ACTION_NAMES[action], key: label || t('Not set') })),
      );
    }
    const text = instructions();
    if (note.textContent !== text) note.textContent = text;
  }

  function cancel(): void {
    if (!listening) return;
    listening = null;
    refresh();
  }

  function describeChange(action: KeyAction, code: string, displaced: DisplacedKey | null): string {
    const names = { key: keyLabel(code), action: KEY_ACTION_NAMES[action] };
    if (!code) return t('{action}: key cleared.', { action: names.action });
    if (!displaced) return t('{key} is now {action}.', names);
    const other = KEY_ACTION_NAMES[displaced.action];
    return displaced.received
      ? t('{key} is now {action}. {other} moved to {otherKey}.', { ...names, other, otherKey: keyLabel(displaced.received) })
      : host.bindings()[displaced.action].some(Boolean)
        ? t('{key} is now {action} and no longer {other}.', { ...names, other })
        : t('{key} is now {action}. {other} has no key.', { ...names, other });
  }

  function bind(code: string): void {
    if (!listening) return;
    const bindings = host.bindings();
    const action = actionOf(listening);
    const displaced = assignKey(bindings, action, slotOf(listening), code);
    listening = null;
    message = describeChange(action, code, displaced);
    for (const button of keyButtons) button.classList.toggle('displaced', actionOf(button) === displaced?.action);
    host.save();
    applyKeyBindings(bindings);
    refresh();
  }

  // Capture listeners on the window run before the game's own input and the menu's shortcuts.
  const claim = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener(
    'keydown',
    (event) => {
      if (!event.repeat) capturedCode = '';
      if (!listening) {
        if (event.repeat && bindingCode(event.code) === capturedCode) claim(event);
        return;
      }
      claim(event);
      if (event.repeat || event.isComposing) return;
      learnKeyLabel(event);
      const code = bindingCode(event.code);
      capturedCode = code;
      if (code === 'Escape') cancel();
      else if (code === 'Backspace' || code === 'Delete') bind('');
      else if (isBindableKey(code)) bind(code);
      else note.textContent = t('That key is reserved. Press another one.');
    },
    true,
  );
  window.addEventListener(
    'keyup',
    (event) => {
      // Browsers click the focused button when Space is released.
      if (capturedCode && bindingCode(event.code) === capturedCode) {
        capturedCode = '';
        claim(event);
      }
    },
    true,
  );
  window.addEventListener(
    'mousedown',
    (event) => {
      capturedCode = '';
      if (!listening) return;
      claim(event);
      capturedCode = 'Mouse' + event.button;
      if (isBindableKey(capturedCode)) bind(capturedCode);
    },
    true,
  );
  for (const type of ['mouseup', 'click', 'auxclick'] as const)
    window.addEventListener(
      type,
      (event) => {
        // `detail` is 0 for clicks made by the keyboard or a gamepad.
        if (capturedCode === 'Mouse' + event.button && (type === 'mouseup' || event.detail)) claim(event);
      },
      true,
    );
  window.addEventListener('blur', cancel);
  onControlLabelsChange(refresh);

  return {
    refresh,
    /** Builds the tab inside `list`. */
    show(list: HTMLElement): void {
      root = list;
      listening = null;
      message = '';
      list.innerHTML =
        '<p id="keyNote" role="status"></p>' +
        KEY_SECTIONS.map(
          ([title, actions]) =>
            '<section><h3>' +
            title +
            '</h3>' +
            actions
              .map(
                (action) =>
                  '<div><span>' +
                  KEY_ACTION_NAMES[action] +
                  '</span>' +
                  [0, 1].map((slot) => '<button class="key" data-action="' + action + '" data-slot="' + slot + '"></button>').join('') +
                  '</div>',
              )
              .join('') +
            '</section>',
        ).join('');
      note = list.querySelector('#keyNote') as HTMLElement;
      keyButtons = [...list.querySelectorAll<HTMLButtonElement>('.key')];
      for (const button of keyButtons)
        button.onclick = () => {
          for (const other of keyButtons) other.classList.remove('displaced');
          message = '';
          listening = button;
          button.focus({ preventScroll: true });
          refresh();
        };
      refresh();
    },
    /** Leaves the tab. */
    hide(): void {
      root = null;
      listening = null;
      keyButtons = [];
    },
    /** While waiting for a key, swallows gamepad menu input; Back cancels. */
    intercept(padKey: string): boolean {
      if (!listening) return false;
      if (padKey === 'back') cancel();
      return true;
    },
  };
}
