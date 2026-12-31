import { t } from '../i18n';
import { PLAYER_NAME_MAX_LENGTH } from '../player-name';

export const elementById = (id: string): any => document.getElementById(id);
/** True when the element exists, is enabled and is laid out. */
export const isFocusableControl = (element: any): boolean => element && !element.disabled && element.offsetWidth > 0;
/** The item `step` places from `current`; wraps around unless `noWrap` is set. */
export const pickAdjacentItem = (items: any[], current: any, step: number, noWrap: number = 0): any => {
  const index = items.indexOf(current);
  return index < 0 ? items[0] : (items[index + step] ?? (noWrap ? current : items[step > 0 ? 0 : items.length - 1]));
};
/** Shown for an unused place while a gamepad edits the name; the name leaves it out. */
const TAG_BLANK = '·';
export const TAG_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' + TAG_BLANK;

/** The nearest item straight above, below, left or right of `current` on screen, if there is one. */
export function pickItemInDirection(items: any[], current: any, horizontal: boolean, step: number): any {
  const from = current.getBoundingClientRect();
  let nearest: any = null;
  let nearestDistance = Infinity;
  for (const item of items) {
    const to = item.getBoundingClientRect();
    const aligned = horizontal ? to.top < from.bottom && to.bottom > from.top : to.left < from.right && to.right > from.left;
    const distance = (horizontal ? to.left - from.left : to.top - from.top) * step;
    if (aligned && distance > 1 && distance < nearestDistance) {
      nearest = item;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/** Drives the menu with gamepad keys: focus movement, tabs, sliders and the name editor. */
export function createMenuPadNavigation(menu: any, ui: any) {
  let tagEdit: any = null;

  function focusElement(element: any): void {
    if (!isFocusableControl(element)) return;
    element.focus({ preventScroll: true });
    (element.closest('label') || element).scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function cancelEditOnBlur(): void {
    finishEdit(false);
  }

  function finishEdit(commit: boolean = false): void {
    if (!tagEdit) return;
    const { tag: tag, original: original, status: status, standing: standing } = tagEdit;
    tagEdit = null;
    tag.removeEventListener('blur', cancelEditOnBlur);
    tag.classList.remove('editing');
    status.textContent = standing;
    if (commit) tag.dispatchEvent(new Event('input'));
    else tag.value = original;
    if (document.activeElement === tag) tag.select();
  }

  /** Starts the tag editor, or applies one key to it. */
  function editTag(key: string, step: number): void {
    const tag = tagEdit?.tag || elementById('tag');
    if (tagEdit) {
      if (key === 'confirm' || key === 'back' || key === 'start') {
        finishEdit(key === 'confirm');
        return;
      } else if (key === 'up' || key === 'down') {
        const index = tagEdit.index;
        const letter = TAG_ALPHABET[(TAG_ALPHABET.indexOf(tag.value[index]) - step + TAG_ALPHABET.length) % TAG_ALPHABET.length];
        tag.value = tag.value.slice(0, index) + letter + tag.value.slice(index + 1);
      } else if (key === 'left' || key === 'right') tagEdit.index = (tagEdit.index + step + PLAYER_NAME_MAX_LENGTH) % PLAYER_NAME_MAX_LENGTH;
    } else {
      const status = elementById('standing');
      tagEdit = { tag: tag, original: tag.value, index: 0, status: status, standing: status.textContent };
      tag.addEventListener('blur', cancelEditOnBlur);
      tag.value = tag.value.padEnd(PLAYER_NAME_MAX_LENGTH, TAG_BLANK);
      tag.classList.add('editing');
      status.textContent = t('↑↓ Letter   ←→ Move');
    }
    tag.setSelectionRange(tagEdit.index, tagEdit.index + 1);
  }

  /** Steps a select or range input; returns false when the control is neither. */
  function adjustControl(control: any, step: number, repeat: number): boolean {
    if (control.tagName === 'SELECT') {
      if (repeat) return true;
      const optionCount = control.options.length;
      control.selectedIndex = (control.selectedIndex + step + optionCount) % optionCount;
      control.dispatchEvent(new Event('change'));
    } else if (control.type === 'range') {
      const valueBefore = control.value;
      const stepCount = (control.max - control.min) / control.step;
      const increment = Math.min(Math.ceil(stepCount / 20), repeat < 3 ? 1 : repeat < 7 ? 2 : 5);
      if (step === 1) control.stepUp(increment);
      else control.stepDown(increment);
      if (control.value === valueBefore) return true;
      control.dispatchEvent(new Event('input'));
      control.dispatchEvent(new Event('change'));
    } else return false;
    if (!control.isConnected) focusElement(elementById(control.id));
    return true;
  }

  /** Clicks an element and, if that changed the open panel, moves focus into it. */
  function activate(element: any): void {
    const { panel: panelBefore } = ui;
    element.click();
    if (panelBefore !== ui.panel && !menu.hidden) {
      if (ui.panel) menu.scrollTop = 0;
      focusElement(document.activeElement);
    }
  }

  function padKey(key: string, repeat: number = 0): void {
    const { state: state, panel: panel } = ui;
    if (state === 'loading' || state === 'failed') return;
    if (!elementById('replayBar').hidden) {
      if (key === 'back' || key === 'start') ui.back();
      else if (key === 'confirm' && isFocusableControl(elementById('joinDemo'))) elementById('joinDemo').click();
      return;
    }
    if (menu.hidden) return;
    const focused: any = document.activeElement;
    const horizontal = key === 'left' || key === 'right';
    const vertical = key === 'up' || key === 'down';
    const step = key === 'up' || key === 'left' || key === 'previous' ? -1 : 1;
    if (state === 'upgrade') {
      const tickets: any[] = [...menu.querySelectorAll('[data-ticket]')].filter(isFocusableControl);
      const currentTicket = tickets.includes(focused)
        ? focused
        : tickets.find((ticket: any) => ticket.classList.contains('selected')) || tickets[0];
      if (key === 'confirm') currentTicket?.click();
      else if (horizontal || vertical) focusElement(pickAdjacentItem(tickets, currentTicket, step, repeat));
      return;
    }
    if (tagEdit) {
      editTag(key, step);
      return;
    }
    if (key === 'back' || key === 'start') {
      if (
        key === 'start' &&
        state === 'title' &&
        focused?.matches('#specials button,#journeys button') &&
        isFocusableControl(focused)
      )
        focused.click();
      else if (panel) {
        ui.close();
        focusElement(document.activeElement);
      } else {
        if (state === 'title' && ui.cancelDemo()) return;
        if (state === 'pause' || key === 'start') elementById('go').click();
        else if (state !== 'title') elementById('homeButton').click();
      }
      return;
    }
    if (key === 'guide' && !panel) {
      activate(elementById('controls'));
      return;
    }
    const tabsSelector = panel === 'settings' ? '#tabs' : panel === 'scores' ? '.score-tabs' : '';
    const activeTab = tabsSelector && menu.querySelector(tabsSelector + ' [aria-pressed=true]');
    const focusOnTab = tabsSelector && focused?.matches(tabsSelector + ' button');
    if (key === 'previous' || key === 'next' || (horizontal && focusOnTab)) {
      if (tabsSelector) {
        const tabs: any[] = [...menu.querySelectorAll(tabsSelector + ' button')].filter(isFocusableControl);
        const nextTab = pickAdjacentItem(tabs, horizontal ? focused : activeTab, step, repeat);
        if (nextTab && nextTab !== activeTab) nextTab.click();
        focusElement(menu.querySelector(tabsSelector + ' [aria-pressed=true]'));
      } else if (panel === 'controls') {
        elementById('scheme').click();
        menu.scrollTop = 0;
      }
      return;
    }
    const focusables: any[] = panel
      ? [...elementById('drawer').querySelectorAll('button,select,input')].filter(
          (control: any) => isFocusableControl(control) && (!(control.dataset.tab || control.dataset.book) || control === activeTab),
        )
      : [
          ...menu.querySelectorAll('#choices button, #difficulty, footer button, #poweredBy'),
          elementById('tag'),
          elementById('submitScore'),
          elementById('padConnect'),
          elementById('mute'),
        ].filter(isFocusableControl);
    if (!focusables.length) return;
    if (key === 'confirm') {
      if (focusOnTab && focused !== activeTab) activate(focused);
      else if (focusables.includes(focused)) {
        if (focused === activeTab) focusElement(pickAdjacentItem(focusables, focused, 1));
        else if (focused.id === 'tag') editTag(key, step);
        else if (!adjustControl(focused, 1, 0)) activate(focused);
      } else focusElement(focusables[0]);
      return;
    }
    if (
      (!horizontal && !vertical) ||
      (horizontal && panel === 'settings' && focusables.includes(focused) && adjustControl(focused, step, repeat))
    )
      return;
    // The key list is a grid, so it moves by position instead of in order.
    if (focused?.matches('.key')) {
      const keys = focusables.filter((control: any) => control.matches('.key'));
      const nextKey = pickItemInDirection(keys, focused, horizontal, step);
      if (nextKey) focusElement(nextKey);
      else if (vertical) focusElement(step < 0 ? activeTab : elementById('defaults'));
      return;
    }
    if (horizontal && focused.id === 'difficulty') {
      if (!repeat) focused.click();
      return;
    }
    const scrollScores = panel === 'scores' && (step < 0 || focused === focusables.at(-1));
    if (
      vertical &&
      (panel === 'controls' || panel === 'scoring' || scrollScores) &&
      menu.scrollHeight > menu.clientHeight
    ) {
      const scrollBefore = menu.scrollTop;
      menu.scrollBy(0, step * menu.clientHeight * 0.42);
      if (scrollBefore !== menu.scrollTop || repeat) return;
    }
    focusElement(pickAdjacentItem(focusables, focusOnTab ? activeTab : focused, step, repeat));
  }

  return { padKey: padKey, finishEdit: finishEdit };
}
