import { dailyChallengeBonusForDay, formatUtcDay } from '../core/daily-challenge-replay-codec';
import { applyBindingCaptions, buildPadControlsReference } from './gamepad-input-controller';
import { LOOK_KEY_ACTIONS, NO_KEY_LABEL, actionKeyLabel, actionKeysLabel, applyKeyBindings, keyGroupLabel, keyLabel, keySlotsOf, menuShortcutFor, onControlLabelsChange } from './key-bindings';
import { createKeyBindingsPanel } from './key-bindings-panel';
import { padButtonLabels, setPromptPad } from './pad-button-labels';
import { TROPHY_ICON_SVG, formatScoreNumber, isPracticeRun } from './arcade-score-hud';
import { createUpgradeDraftScreen } from './upgrade-draft-screen';
import { createGamepadSettingsPanel } from './gamepad-settings-panel';
import { createMenuPadNavigation } from './menu-pad-navigation';
import { renderTouchHelpHtml, touchIconSvg } from './touch-controls-overlay';
import { AUDIO_SETTING_ROWS, BODYCAM_SETTING_ROWS, DISPLAY_SETTING_ROWS, GAMEPAD_SETTING_ROWS, GAME_SETTING_ROWS, PREFERENCES_STORAGE_KEY, TOUCH_SETTING_ROWS, createDefaultPreferences, languageChangePending } from './viewport-and-preferences';
import { SCORING_RULES_CAPTION, SCORING_RULES_HTML } from './arcade-score-board';
import { t, tn, tx } from '../i18n';

/** Inline line icon from SVG path data, 24 units high. */
export const menuLineIcon = (pathData: string, width: number = 24): string =>
  '<svg aria-hidden="true" viewBox="0 0 ' +
  width +
  ' 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="square"><path d="' +
  pathData +
  '"/></svg>';

/** Fullscreen corners. */
export const FULLSCREEN_ICON = menuLineIcon('M3 9V4h5M16 4h5v5M3 15v5h5m8 0h5v-5');
/** Settings sliders. */
export const SETTINGS_ICON = menuLineIcon('M4 5h4m4 0h8M4 12h10m4 0h2M4 19h2m4 0h10M8 3v4h4V3zM14 10v4h4v-4zM6 17v4h4v-4z');
/** Keyboard. */
export const KEYBOARD_ICON = menuLineIcon('M1 4h22v16H1zM5 8h1m3 0h1m3 0h1m3 0h1M5 12h1m3 0h1m3 0h1m3 0h1M8 16h8');
/** Arrow pointing right (advance). */
export const ADVANCE_ARROW_ICON = menuLineIcon('M2 12h24M19 5l7 7-7 7', 28);
/** Arrow pointing left (back). */
export const BACK_ARROW_ICON = menuLineIcon('M20 12H3M10 5l-7 7 7 7');
/** Replay. */
export const WATCH_REPLAY_ICON = menuLineIcon('M4 12a8 8 0 1 1 2.6 5.9M4 6v6h6M11 9l5 3-5 3z');
/** Speaker with sound. */
export const SPEAKER_ON_ICON = menuLineIcon('M2 9h4l5-4v14l-5-4H2zM15 8q4 4 0 8M18 5q6 7 0 14');
/** Muted speaker. */
export const SPEAKER_MUTED_ICON = menuLineIcon('M2 9h4l5-4v14l-5-4H2zM16 9l6 6M22 9l-6 6');
/** Train. */
export const LAST_TRAIN_ICON = menuLineIcon('M4 4Q12 1 20 4v14H4zM4 11h16M12 4v7M8 18l-3 4M16 18l3 4M8 14.5h.5M15.5 14.5h.5');
/** Calendar. */
export const DAILY_CALENDAR_ICON = menuLineIcon('M3 5h18v16H3zM3 10h18M8 3v4M16 3v4M8 15h3v2H8z');

export const padMenuNumber = (value: number | string): string => String(value).padStart(2, '0');

/** Seconds as "mm:ss". */
export const formatRunClock = (seconds: number): string =>
  padMenuNumber(Math.floor(seconds / 60)) + ':' + padMenuNumber(Math.floor(seconds % 60));

/** Keyboard and mouse controls with the player's own keys, as `[section title, [keys, action][]]`. */
export const buildKeyboardControlsReference = (): any[][] => [
  [
    t('Movement'),
    [
      [keyGroupLabel(['forward', 'left', 'back', 'right']), t('Move')],
      [t('Mouse') + ' / ' + keyGroupLabel(LOOK_KEY_ACTIONS), t('Look')],
      [actionKeysLabel('sprint'), t('Sprint')],
      [actionKeysLabel('crouch'), t('Crouch')],
      [actionKeysLabel('jump'), t('Jump or climb')],
      [actionKeysLabel('use'), t('Resupply or extract')],
      [actionKeysLabel('light'), t('Flashlight')],
      [actionKeysLabel('lock'), t('Retry mouse lock')],
    ],
  ],
  [
    t('Weapons'),
    [
      [actionKeysLabel('fire'), tx('weapon action', 'Fire')],
      [actionKeysLabel('aim'), t('Aim down sights')],
      [actionKeysLabel('reload'), tx('weapon action', 'Reload')],
      [actionKeysLabel('melee'), t('Melee')],
      [actionKeysLabel('flare'), t('Throw flare')],
      [actionKeyLabel('weapon1') + ' / ' + actionKeyLabel('weapon2'), t('Carbine / shotgun')],
      [actionKeyLabel('weapon3') + ' / ' + actionKeyLabel('weapon4'), t('Marksman / burst SMG')],
      [actionKeysLabel('swap'), t('Previous weapon')],
      [tx('mouse wheel', 'Wheel'), t('Cycle weapons')],
    ],
  ],
  [
    t('Arcade & system'),
    [
      [actionKeysLabel('bank'), t('Bank combo bonus')],
      [actionKeysLabel('overdrive'), t('Activate Overdrive')],
      [actionKeysLabel('roulette'), t('Weapon roulette')],
      ['1 / 2 / 3', t('Pick upgrade')],
      [keySlotsOf('pause').some(Boolean) ? actionKeysLabel('pause') + ' / Esc' : 'Esc', tx('control action', 'Pause')],
      [actionKeysLabel('hud'), t('Toggle HUD')],
      [actionKeysLabel('full'), t('Full screen')],
      ['F3', tx('performance overlay', 'Performance')],
    ],
  ],
];

/** Markup of a controls list from `[section title, [keys, action][]]` sections. */
export const renderControlSections = (sections: any[][]): string =>
  sections
    .map(
      ([title, bindings]) =>
        '<section><h3>' +
        title +
        '</h3>' +
        bindings
          .map(([keys, action]: string[]) => '<div><kbd>' + escapeText(keys) + '</kbd><span>' + action + '</span></div>')
          .join('') +
        '</section>',
    )
    .join('');

/** Gamepad. */
export const GAMEPAD_ICON = menuLineIcon(
  'M8 6h8q4 0 5 5l1 5q0 4-3 3l-4-4H9l-4 4q-3 1-3-3l1-5q1-5 5-5ZM6 11h4M8 9v4M15 12v.1M18 10v.1',
);

/** The daily challenge hint for each bonus objective (ids of `DAILY_CHALLENGE_BONUSES`). */
const dailyChallengeHint = (bonusId: string, points: number): string =>
  (
    ({
      head: t('+{points} per headshot kill. Normal mode. Resets at 00:00 UTC.', { points }),
      close: t('+{points} per kill within four metres. Normal mode. Resets at 00:00 UTC.', { points }),
      flare: t('+{points} per flare kill or ambush. Normal mode. Resets at 00:00 UTC.', { points }),
      rapid: t('+{points} per kill within 0.8s of another. Normal mode. Resets at 00:00 UTC.', { points }),
      smg: t('+{points} per R3 burst SMG kill. Normal mode. Resets at 00:00 UTC.', { points }),
      marksman: t('+{points} per V9 marksman kill. Normal mode. Resets at 00:00 UTC.', { points }),
      shotgun: t('+{points} per F12 shotgun kill. Normal mode. Resets at 00:00 UTC.', { points }),
    }) as Record<string, string>
  )[bonusId] ?? t('Normal mode. Resets at 00:00 UTC.');

/** Hint shown under the title for each main menu entry. */
export const MENU_ENTRY_HINTS: Record<string, string> = {
  go: t('Chain kills and bank your bonus. Survive the Last Train every fifth wave.'),
  blackout: t('Survive the wave 20 train by torchlight. Unlimited ammo. Unranked.'),
  train: t('Stay mobile for 60 seconds on the east platform. Unlimited ammo. Unranked.'),
  get daily() {
    const challenge = dailyChallengeBonusForDay(formatUtcDay());
    return dailyChallengeHint(challenge.id, challenge.points);
  },
  modes: t('Escape, play endless waves, explore or jump into a demo.'),
  scores: t('Check the high scores and learn how to build a combo.'),
  endless: t('Hold the station for as many waves as you can.'),
  explore: t('Search the platforms, trains and tunnels without the infected.'),
};

/**
 * The recorded demos: menu label ids and titles, the play button label and the hint.
 * A hint that names the take-over control has one text for a key or button and one for touch.
 */
export const DEMO_MENU_ENTRIES: Record<string, any> = {
  train: {
    id: "demoTitle",
    title: t('Last Train demo'),
    action: t('Watch demo'),
    hint: t('Watch a 102-kill run on the Last Train. Jump in to practice.'),
  },
  handling: {
    action: t('Watch hip fire'),
    keyHint: (key: string): string =>
      t('Sprint to the doors and clear the first wave without the sight. Press {key} to take over.', { key }),
    touchHint: t('Sprint to the doors and clear the first wave without the sight. Tap {button} to take over.', {
      button: t('Jump in'),
    }),
  },
  stride: {
    action: t('Watch movement'),
    keyHint: (key: string): string =>
      t('Walk, sprint and jump in Explore. Press {key} to take over at any time.', { key }),
    touchHint: t('Walk, sprint and jump in Explore. Tap {button} to take over at any time.', { button: t('Jump in') }),
  },
  arrival: {
    id: "arrivalTitle",
    title: t('First Service'),
    action: t('Watch arrival'),
    hint: t('Watch the first train unload. Take over at any moment to practice.'),
  },
  blackout: {
    id: "nightTitle",
    title: t('Blackout demo'),
    action: t('Watch Blackout'),
    hint: t('Ride out wave 20 with 102 kills. Jump in to take over.'),
  },
};

/** Escapes a text for use in HTML: some keyboards print "<" or "&" on a key. */
const escapeText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** Escapes a text for use inside a double-quoted HTML attribute. */
const escapeAttribute = (text: string): string => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

export const menuElementById = (id: string | null): any => document.getElementById(id as string);

export const setMenuText = (id: string, text: any): void => {
  const element = menuElementById(id);
  if (element.textContent !== String(text)) element.textContent = text;
};

/** sessionStorage flag: the page is reloading to apply a language chosen in the settings, which reopen afterwards. */
const LANGUAGE_RELOAD_KEY = 'ligne-morte.language-reload';

/** Label of the main button for a menu state. */
export const mainButtonLabel = (state: string): string =>
  (
    ({
      title: t('Play arcade'),
      pause: t('Resume'),
      dead: t('Try again'),
      won: t('Play again'),
      failed: tx('reload the page', 'Reload'),
      loading: t('Loading'),
    }) as Record<string, string>
  )[state];

/**
 * Builds the menu deck (title, pause and run summary screens, the settings / controls /
 * scores / modes drawer, the upgrade draft) and the replay bar, and returns its controller.
 */
export function createMainMenuDeck(preferences: any, host: any) {
  const books = host.books;
  const query = new URLSearchParams(location.search);
  const directMode = query.has('train') ? 'train' : query.has('daily') ? 'daily' : null;
  /** Demo requested by the page URL, played by the main button. */
  let pendingDemo: string | null = directMode
    ? null
    : ['handling', 'stride', 'arrival'].find((name) => query.has(name)) ||
      (query.has('demo') ? (query.has('blackout') ? 'blackout' : 'train') : null);
  let loadingDemo: string | null | undefined = null;
  let blackoutRequested = !directMode && !pendingDemo && query.has('blackout');
  function titleHint(): string {
    if (pendingDemo) {
      const demo = DEMO_MENU_ENTRIES[pendingDemo];
      return (
        demo.hint ??
        (device === 'touch'
          ? demo.touchHint
          : demo.keyHint(padButtonLabels(device)?.a || tx('keyboard key', 'Space')))
      );
    }
    return blackoutRequested
      ? MENU_ENTRY_HINTS.blackout
      : device !== 'touch'
        ? MENU_ENTRY_HINTS.go
        : (
            {
              target: t('Move with your left thumb. Aim with your right. Line up a zombie to fire.'),
              ads: t('Move with your left thumb. Aim with your right. Auto-fire is on when using sights.'),
              off: t('Move with your left thumb. Aim with your right. Hold the bullet button to fire.'),
            } as Record<string, string>
          )[preferences.touchFire];
  }
  const demoActionLabel = () => DEMO_MENU_ENTRIES[pendingDemo as string].action;
  const deck: any = document.createElement('main');
  deck.id = 'deck';
  deck.innerHTML = `
    <div id="utility"><button id="mute" title="${escapeAttribute(t('Mute'))}" aria-label="${escapeAttribute(t('Mute'))}">${SPEAKER_ON_ICON}</button>
      <button id="fullscreen" title="${escapeAttribute(t('Fullscreen'))}" aria-label="${escapeAttribute(t('Fullscreen'))}">${FULLSCREEN_ICON}</button></div>
    <section id="home">
      <div id="eyebrow"><span class="line">9</span> Saint-Martin <span class="city">Paris</span></div>
      <div id="wordmark"><h1 id="brand"><span>Ligne</span><span>Morte</span></h1>
        <div class="slash" aria-hidden="true"><img src="/title/arcade.svg" alt=""></div>
      </div>
      <h2 id="status" hidden></h2>
      <div id="runScore" hidden></div>
      <div id="debrief"></div>
      <p id="info">${MENU_ENTRY_HINTS.go}</p>
      <nav id="choices" aria-label="${escapeAttribute(t('Main menu'))}">
        <button id="go" disabled><span id="action">${t('Loading')}</span><span id="advance">${ADVANCE_ARROW_ICON}</span><span id="progress">0%</span></button>
        <button id="watchRun" hidden>${WATCH_REPLAY_ICON}${t('Watch run')}</button>
        <div id="specials">
          <button id="train" title="${escapeAttribute(t('Last Train · Wave 5 practice'))}" disabled>${LAST_TRAIN_ICON}${t('Last Train')}</button>
          <button id="daily" title="${escapeAttribute(t('Daily challenge · Normal difficulty'))}" disabled>${DAILY_CALENDAR_ICON}${tx('daily challenge', 'Daily')}</button>
        </div>
        <button id="scores"><span>${t('High scores')}</span><span id="best">${TROPHY_ICON_SVG}<b></b></span></button>
        <button id="modes" disabled>${t('Other modes')}</button>
        <button id="scoring" hidden>${t('Scoring guide')}</button>
        <button id="retry" hidden>${t('Restart')}</button>
        <button id="homeButton" hidden>${t('Main menu')}</button>
      </nav>
      <button id="difficulty"><span>${t('Difficulty')}</span><span id="level"></span><span aria-hidden="true">›</span></button>
    </section>
    <footer><button id="controls">${KEYBOARD_ICON} ${t('Controls')}</button><button id="settings">${SETTINGS_ICON} ${t('Settings')}</button><a id="poweredBy" href="https://layerwise.app" target="_blank" rel="noreferrer">${t('Powered by Layerwise')}</a></footer>
    <button id="padConnect" title="${escapeAttribute(t('Gamepad settings and setup'))}">${GAMEPAD_ICON}<span>${t('Gamepad')}</span><small>${t('Press a controller button')}</small></button>
    <section id="drawer" hidden>
      <div class="topbar"><button id="back">${BACK_ARROW_ICON} ${tx('menu button', 'Back')}</button><button id="scheme" hidden>${t('Gamepad')}</button></div>
      <h2 id="heading"></h2>
      <nav id="tabs"><button data-tab="play">${tx('settings tab', 'Game')}</button><button data-tab="image">${tx('settings tab', 'Display')}</button><button data-tab="camera">${t('Bodycam')}</button><button data-tab="keys">${tx('settings tab', 'Keys')}</button><button data-tab="pad">${t('Gamepad')}</button><button data-tab="audio">${t('Audio')}</button></nav>
      <div id="journeys" hidden>
        <button id="story"><span>${tx('game mode', 'Escape')}</span><small>${t('Fight through three waves and escape north.')}</small></button>
        <button id="endless"><span>${tx('game mode', 'Endless')}</span><small>${t('Face wave after wave without chasing a score.')}</small></button>
        <button id="explore"><span>${t('Explore station')}</span><small>${t('Explore the tunnels without the infected.')}</small></button>
        <button id="blackout"><span>${tx('game mode', 'Blackout')}</span><small>${t('Face the wave 20 train by torchlight. Unranked.')}</small></button>
        <button id="arrival"><span id="arrivalTitle">${DEMO_MENU_ENTRIES.arrival.title}</span><small>${t('Watch the train arrive or take over.')}</small></button>
        <button id="demo"><span id="demoTitle">${DEMO_MENU_ENTRIES.train.title}</span><small>${t('Watch a 102-kill run or jump in to practice.')}</small></button>
        <button id="nightDemo"><span id="nightTitle">${DEMO_MENU_ENTRIES.blackout.title}</span><small>${t('Watch 102 kills in the dark or take over.')}</small></button>
      </div>
      <div id="list"></div>
      <p id="caption"></p>
      <button id="defaults">${t('Restore defaults')}</button>
    </section>`;
  document.body.appendChild(deck);
  const draft = createUpgradeDraftScreen(deck, host);
  const replayBar: any = document.createElement('aside');
  replayBar.id = 'replayBar';
  replayBar.hidden = true;
  replayBar.innerHTML =
    '<span>' +
    tx('recorded run playback', 'Replay') +
    '</span><time></time><button id="joinDemo" hidden><kbd>' +
    tx('keyboard key', 'Space') +
    '</kbd> ' +
    t('Jump in') +
    '</button><button id="replayBack"><kbd>Esc</kbd> ' +
    tx('menu button', 'Back') +
    '</button><i></i>';
  document.body.append(replayBar);
  const replayTime = replayBar.querySelector('time');
  const replayProgress = replayBar.lastElementChild;
  const joinButton = menuElementById('joinDemo');
  // The settings caption can carry a second line (the language note).
  menuElementById('caption').style.whiteSpace = 'pre-line';
  /** Language choice this page was loaded with. */
  const languageAtLoad = preferences.language;
  let savedScrollTop = 0;
  /** Reflects the loading state of a demo in the menu labels. */
  function demoStatus(status: string, demoId?: string): void {
    loadingDemo = status === 'loading' ? demoId : null;
    const label = status === 'loading' ? t('Loading demo…') : status === 'failed' ? t('Retry demo') : '';
    for (const [id, demo] of Object.entries(DEMO_MENU_ENTRIES)) {
      if (demo.id) setMenuText(demo.id, (id === demoId && label) || demo.title);
    }
    if (pendingDemo && state === 'title') setMenuText('action', (pendingDemo === demoId && label) || demoActionLabel());
  }
  /** Cancels a demo that is still loading; returns whether there was one. */
  function cancelLoadingDemo(): boolean {
    if (loadingDemo === null) return false;
    host.cancelDemo?.();
    return true;
  }
  /** Switches between the menu and the replay bar. */
  function playback(watching: boolean, isDemo: boolean = false): void {
    if (isDemo) {
      if (panel) closePanel();
      blackoutRequested = false;
      pendingDemo = null;
      if (state === 'title') {
        setMenuText('action', mainButtonLabel(state));
        setMenuText('info', MENU_ENTRY_HINTS.go);
      }
    }
    replayBar.classList.toggle('demo', isDemo);
    replayBar.firstElementChild.textContent = isDemo ? t('Demo') : tx('recorded run playback', 'Replay');
    joinButton.hidden = !isDemo;
    if (watching) savedScrollTop = deck.scrollTop;
    deck.classList.toggle('reviewed', !watching);
    deck.hidden = watching;
    replayBar.hidden = !watching;
    document.body.classList.toggle('watching', watching);
    if (watching) (document.activeElement as any)?.blur();
    else {
      deck.scrollTop = savedScrollTop;
      menuElementById('go').focus({ preventScroll: true });
    }
  }
  function position(progress: any): void {
    if (!joinButton.hidden && !progress.canJoin) joinButton.hidden = true;
    const clock = formatRunClock(progress.elapsed);
    if (replayTime.textContent !== clock) replayTime.textContent = clock;
    replayProgress.style.transform = 'scaleX(' + progress.elapsed / progress.duration + ')';
  }
  /** Open drawer panel: "modes", "scores", "scoring", "controls", "settings" or none. */
  let panel: string | null = null;
  let tab = 'play';
  let state = 'loading';
  let volumeBeforeMute = preferences.volume || 0.62;
  const padMonitor = createGamepadSettingsPanel(preferences, host);
  const keysPanel = createKeyBindingsPanel({
    bindings: () => preferences.keyBindings,
    save: () => host.change('keyBindings'),
    padLabels: () => padButtonLabels(device),
  });
  /** Active input device: a pad layout id, "touch", or "" for keyboard and mouse. */
  let device = '';
  let showingPadControls = false;
  let openedFromPadButton = false;
  let pauseInfo = '';
  let openPadSettingsOnTitle = query.has('controller') && !directMode && !pendingDemo && !blackoutRequested;
  function showPauseInfo(): void {
    setMenuText(
      'info',
      padMonitor.disconnected && device !== 'touch'
        ? t('Controller disconnected. Reconnect or use the keyboard to resume.')
        : pauseInfo,
    );
  }
  menuElementById('padConnect').onclick = () => {
    if (state !== 'title' && state !== 'pause') return;
    tab = 'pad';
    openPanel('settings');
    openedFromPadButton = true;
    deck.querySelector('[data-tab=pad]').focus({ preventScroll: true });
  };
  const menuNavigation = createMenuPadNavigation(deck, {
    get state() {
      return state;
    },
    get panel() {
      return panel;
    },
    close: closePanel,
    cancelDemo: cancelLoadingDemo,
    back: host.back,
  });
  /** Fills the controls panel with the gamepad list, or the keyboard / touch one. */
  function showControls(forPad: boolean): void {
    showingPadControls = forPad;
    if (device === 'touch' && !forPad) {
      menuElementById('list').innerHTML = renderTouchHelpHtml(preferences);
      setMenuText('scheme', t('Gamepad'));
      setMenuText('heading', t('Touch controls'));
      setMenuText(
        'caption',
        t('Use the whole left side to move and the right side to look. Settings → Touch lets you adjust auto-fire, sensitivity and button opacity.'),
      );
      return;
    }
    menuElementById('list').innerHTML = forPad
      ? renderControlSections(buildPadControlsReference(padButtonLabels(device) ? device : padMonitor.layout, preferences))
      : renderControlSections(buildKeyboardControlsReference());
    setMenuText('scheme', forPad ? (device === 'touch' ? t('Touch') : t('Keyboard')) : t('Gamepad'));
    setMenuText('heading', forPad ? t('Gamepad') : t('Controls'));
    setMenuText(
      'caption',
      forPad
        ? t('Adjust the sticks and optional vibration in Settings. Select your initials to edit them with the D-pad.')
        : t('Change any key under Settings → Keys. Without mouse lock, use {keys} or middle-drag to look. Amber marks ammo and green marks first aid.', { keys: keyGroupLabel(LOOK_KEY_ACTIONS) }),
    );
  }
  menuElementById('scheme').onclick = () => showControls(!showingPadControls);
  /** Rewrites every prompt outside the controls list with the current device's keys or buttons. */
  function refreshPrompts(): void {
    const glyphs = padButtonLabels(device);
    menuElementById('advance').innerHTML = glyphs ? '<kbd>' + glyphs.a + '</kbd>' + ADVANCE_ARROW_ICON : ADVANCE_ARROW_ICON;
    menuElementById('controls').innerHTML =
      (device === 'touch' ? touchIconSvg('touch') : glyphs ? GAMEPAD_ICON : KEYBOARD_ICON) + ' ' + t('Controls');
    menuElementById('replayBack').querySelector('kbd').textContent = glyphs?.b || 'Esc';
    joinButton.querySelector('kbd').textContent = glyphs?.a || tx('keyboard key', 'Space');
    draft.device(glyphs);
    if (
      state === 'title' &&
      !panel &&
      (!deck.contains(document.activeElement) || document.activeElement === menuElementById('go'))
    )
      setMenuText('info', titleHint());
    if (panel === 'scores' || panel === 'scoring') applyBindingCaptions(deck);
    if (panel === 'settings') update();
  }
  onControlLabelsChange(() => {
    refreshPrompts();
    if (panel === 'controls') showControls(showingPadControls);
  });
  /** Switches prompts and hints to another input device. */
  function setDevice(nextDevice: string): void {
    if (device === nextDevice) return;
    menuNavigation.finishEdit();
    device = nextDevice;
    // The keys tab needs a keyboard, so it leaves with it.
    deck.querySelector('[data-tab=keys]').hidden = device === 'touch';
    if (device === 'touch' && tab === 'keys') {
      if (panel === 'settings') showTab('play');
      else tab = 'play';
    }
    const glyphs = padButtonLabels(nextDevice);
    if (glyphs) document.body.dataset.pad = device;
    else delete document.body.dataset.pad;
    if (device === 'touch' && !deck.querySelector('[data-tab=touch]')) {
      const touchTab = document.createElement('button');
      touchTab.dataset.tab = 'touch';
      touchTab.textContent = t('Touch');
      touchTab.onclick = () => showTab('touch');
      menuElementById('tabs').prepend(touchTab);
      if (!panel && tab === 'play') tab = 'touch';
    }
    refreshPrompts();
    if (panel === 'controls') showControls(!!glyphs);
    if (glyphs && !panel && !deck.hidden && state !== 'upgrade' && !deck.contains(document.activeElement))
      menuElementById('go').focus({ preventScroll: true });
  }
  const settingTabs: Record<string, any[][]> = {
    play: GAME_SETTING_ROWS,
    image: DISPLAY_SETTING_ROWS,
    camera: BODYCAM_SETTING_ROWS,
    keys: [['keyBindings']],
    pad: GAMEPAD_SETTING_ROWS,
    audio: AUDIO_SETTING_ROWS,
    touch: TOUCH_SETTING_ROWS,
  };
  const panelTitles: Record<string, string> = {
    modes: t('Other modes'),
    scores: t('High scores'),
    scoring: t('Scoring guide'),
    controls: t('Controls'),
    settings: t('Settings'),
  };
  /** True while a run could be lost: the language only changes from the title screen, because it reloads the page. */
  const languageLocked = (): boolean => state !== 'title' && state !== 'loading' && state !== 'failed';
  let languageReloadTimer: any = 0;
  let languageSaveFailed = false;
  let reopenLanguageSetting = false;
  try {
    reopenLanguageSetting = !!sessionStorage.getItem(LANGUAGE_RELOAD_KEY);
    sessionStorage.removeItem(LANGUAGE_RELOAD_KEY);
  } catch {}
  /** Reloads the page in the chosen language, once that choice is saved and no run is in progress. */
  function applyLanguageChange(): void {
    clearTimeout(languageReloadTimer);
    languageReloadTimer = 0;
    if (languageLocked() || !languageChangePending(preferences)) return;
    let saved = false;
    try {
      saved = JSON.parse(localStorage.getItem(PREFERENCES_STORAGE_KEY) as string)?.language === preferences.language;
    } catch {}
    if (!saved) {
      preferences.language = languageAtLoad;
      languageSaveFailed = true;
      if (panel === 'settings' && tab === 'play') showTab(tab);
      return;
    }
    try {
      if (panel === 'settings') sessionStorage.setItem(LANGUAGE_RELOAD_KEY, '1');
    } catch {}
    location.reload();
  }
  /** Waits for the player to settle on a language (stepping through the list passes others) before reloading. */
  function scheduleLanguageChange(): void {
    clearTimeout(languageReloadTimer);
    languageSaveFailed = false;
    languageReloadTimer = setTimeout(applyLanguageChange, 650);
  }
  function closePanel(): void {
    cancelLoadingDemo();
    if (panel === 'scores') update();
    const focusTarget = menuElementById(openedFromPadButton ? 'padConnect' : panel);
    openedFromPadButton = false;
    padMonitor.show(false);
    keysPanel.hide();
    panel = null;
    menuElementById('drawer').hidden = true;
    menuElementById('home').hidden = false;
    deck.classList.remove('drawer');
    deck.scrollTop = 0;
    if (state === 'title') setMenuText('info', titleHint());
    focusTarget?.focus({ preventScroll: true });
    if (languageReloadTimer) applyLanguageChange();
  }
  function openPanel(name: string): void {
    menuNavigation.finishEdit();
    cancelLoadingDemo();
    openedFromPadButton = false;
    padMonitor.show(false);
    keysPanel.hide();
    panel = name;
    deck.scrollTop = 0;
    const isControls = name === 'controls';
    menuElementById('scheme').hidden = !isControls;
    deck.classList.add('drawer');
    menuElementById('drawer').hidden = false;
    menuElementById('home').hidden = true;
    setMenuText('heading', panelTitles[name]);
    menuElementById('defaults').hidden = menuElementById('tabs').hidden = name !== 'settings';
    menuElementById('journeys').hidden = name !== 'modes';
    menuElementById('list').hidden = name === 'modes';
    menuElementById('caption').hidden = name === 'modes';
    menuElementById('list').className = isControls ? 'controls' : 'preferences';
    if (name === 'scores') {
      menuElementById('list').className = 'leaderboard';
      books.show(deck, host);
    } else if (name === 'scoring') {
      menuElementById('list').className = 'leaderboard';
      menuElementById('list').innerHTML = SCORING_RULES_HTML;
      applyBindingCaptions(menuElementById('list'));
      setMenuText('caption', SCORING_RULES_CAPTION);
    } else if (name === 'modes') {
      menuElementById('story').focus();
      return;
    } else if (isControls) showControls(!!padButtonLabels(device));
    else showTab(tab);
    menuElementById('back').focus({ preventScroll: true });
  }
  /** How to aim without a mouse button, naming the player's own keys. */
  function trackpadHint(): string {
    const aimKey = keySlotsOf('aim').find((code) => code && !code.startsWith('Mouse'));
    const lookKeys = keyGroupLabel(LOOK_KEY_ACTIONS);
    return aimKey && lookKeys !== NO_KEY_LABEL
      ? t('Hold {key} to aim with a trackpad. Use {lookKeys} to look around.', { key: keyLabel(aimKey), lookKeys })
      : t('Change any key or mouse button under Keys.');
  }
  /** Applies a changed preference (when given) and refreshes everything that mirrors the preferences. */
  function update(changedKey?: string): void {
    if (changedKey) host.change(changedKey);
    menuElementById('best').lastElementChild.textContent = formatScoreNumber(books.best());
    setMenuText('level', preferences.difficulty === 'normal' ? tx('difficulty', 'Normal') : tx('difficulty', 'Hard'));
    menuElementById('mute').innerHTML = preferences.volume ? SPEAKER_ON_ICON : SPEAKER_MUTED_ICON;
    const muteLabel = preferences.volume ? t('Mute') : t('Unmute');
    menuElementById('mute').title = muteLabel;
    menuElementById('mute').setAttribute('aria-label', muteLabel);
    const fullscreenLabel = !!document.fullscreenElement ? t('Exit fullscreen') : t('Fullscreen');
    const fullscreenKey = actionKeyLabel('full');
    menuElementById('fullscreen').title = fullscreenLabel + (fullscreenKey === NO_KEY_LABEL ? '' : ' (' + fullscreenKey + ')');
    menuElementById('fullscreen').setAttribute('aria-label', fullscreenLabel);
    menuElementById('fullscreen').hidden = !document.fullscreenEnabled;
    if (panel === 'settings') {
      if (tab === 'image' && menuElementById('s-rays')) {
        const raysSelect = menuElementById('s-rays');
        const performanceMode = preferences.resolution === 'fast';
        const lightingSelect = menuElementById('s-lighting');
        lightingSelect.disabled = performanceMode;
        lightingSelect.selectedIndex = performanceMode
          ? 3
          : Math.max(0, ['auto', 'cinematic', 'balanced', 'low'].indexOf(preferences.lighting));
        lightingSelect.title = performanceMode ? t('Performance mode uses a fixed light budget') : '';
        raysSelect.disabled = performanceMode;
        raysSelect.selectedIndex = performanceMode ? 0 : +(preferences.rays === 1);
        raysSelect.title = performanceMode ? t('Performance mode disables ray tracing') : '';
      }
      const glyphs = padButtonLabels(device);
      const caption =
        tab === 'touch'
          ? t('On target fires at zombies under the crosshair. Sights only waits for you to raise the sights. You can always hold the bullet button to fire.')
          : tab === 'audio'
            ? t('Headphones help place nearby voices. Environment includes the train.')
            : tab === 'image'
              ? host.quality()
              : tab === 'keys'
                ? t('The mouse always turns the view, the wheel cycles weapons and Esc pauses.')
              : tab === 'pad'
                ? t('Aim sensitivity applies while looking down sights. Slowdown helps with small corrections near visible enemies.')
                : glyphs
                  ? t('{previous} / {next} switch tabs. Use the D-pad to move and adjust values.', { previous: glyphs.lb, next: glyphs.rb })
                  : tab === 'camera'
                    ? t('A zero setting removes the corresponding lens effect.')
                    : device === 'touch'
                      ? t('Open Touch to adjust auto-fire and look sensitivity.')
                      : trackpadHint();
      const languageNote =
        tab !== 'play'
          ? ''
          : languageSaveFailed
            ? t('The language could not be saved in this browser.')
            : languageLocked()
              ? t('Return to the main menu to change the language.')
              : '';
      setMenuText('caption', languageNote ? caption + '\n' + languageNote : caption);
      if (tab === 'pad') padMonitor.refresh();
    }
  }
  /** Shows one settings tab and builds its controls. */
  function showTab(name: string): void {
    tab = name;
    padMonitor.show(tab === 'pad');
    keysPanel.hide();
    const rows = settingTabs[tab];
    for (const tabButton of menuElementById('tabs').children)
      tabButton.setAttribute('aria-pressed', String(tabButton.dataset.tab === tab));
    menuElementById('list').replaceChildren();
    menuElementById('list').classList.toggle('bindings', tab === 'keys');
    if (tab === 'keys') {
      keysPanel.show(menuElementById('list'));
      update();
      return;
    }
    for (const [key, label, minOrChoices = [true, false], maxOrLabels = [t('On'), t('Off')], stepSize, unit] of rows) {
      const row: any = document.createElement('label');
      row.innerHTML = '<span>' + label + '</span>';
      if (Array.isArray(minOrChoices)) {
        const select = document.createElement('select');
        select.id = 's-' + key;
        select.setAttribute('aria-label', label);
        select.innerHTML = maxOrLabels
          .map((optionLabel: string, optionIndex: number) => '<option value="' + optionIndex + '">' + optionLabel + '</option>')
          .join('');
        select.selectedIndex = minOrChoices.indexOf(preferences[key]);
        if (key === 'language') select.disabled = languageLocked();
        select.onchange = () => {
          preferences[key] = minOrChoices[select.selectedIndex];
          update(key);
          if (key === 'language') scheduleLanguageChange();
        };
        row.appendChild(select);
      } else {
        const drawValue = function (): void {
          const value = preferences[key];
          output.textContent =
            unit === '°'
              ? value + '°'
              : unit === '×' || key === 'sensitivity'
                ? value.toFixed(2) + '×'
                : Math.round(value * 100) + '%';
          slider.style.setProperty('--pos', ((value - minOrChoices) * 100) / (maxOrLabels - minOrChoices) + '%');
        };
        const slider = document.createElement('input');
        const output = document.createElement('output');
        Object.assign(slider, {
          id: 's-' + key,
          type: 'range',
          min: minOrChoices,
          max: maxOrLabels,
          step: stepSize,
          value: preferences[key],
        });
        slider.setAttribute('aria-label', label);
        slider.oninput = () => {
          preferences[key] = +slider.value;
          drawValue();
          update(key);
        };
        if (key === 'distortion') slider.onchange = () => host.change('lens');
        row.append(slider, output);
        drawValue();
      }
      menuElementById('list').append(row);
    }
    update();
  }
  for (const tabButton of menuElementById('tabs').children) tabButton.onclick = () => showTab(tabButton.dataset.tab);
  menuElementById('back').onclick = closePanel;
  menuElementById('controls').onclick = () => openPanel('controls');
  menuElementById('settings').onclick = () => openPanel('settings');
  menuElementById('defaults').onclick = () => {
    const defaults = createDefaultPreferences();
    for (const [key] of settingTabs[tab]) {
      if (key !== 'language' || !languageLocked()) preferences[key] = defaults[key];
    }
    if (tab === 'keys') applyKeyBindings(preferences.keyBindings);
    update(tab === 'keys' ? 'keyBindings' : 'all');
    showTab(tab);
    if (tab === 'play') applyLanguageChange();
  };
  menuElementById('difficulty').onclick = () => {
    preferences.difficulty = preferences.difficulty === 'hard' ? 'normal' : 'hard';
    update('difficulty');
  };
  menuElementById('mute').onclick = () => {
    if (preferences.volume) volumeBeforeMute = preferences.volume;
    preferences.volume = preferences.volume ? 0 : volumeBeforeMute;
    update('volume');
    if (panel === 'settings') showTab(tab);
  };
  menuElementById('fullscreen').onclick = host.full;
  document.addEventListener('fullscreenchange', () => update());
  for (const id of ['go', 'scores', 'modes', 'train', 'daily']) {
    const showHint = () => {
      if (state === 'title') setMenuText('info', id === 'go' ? titleHint() : MENU_ENTRY_HINTS[id]);
    };
    menuElementById(id).onmouseenter = showHint;
    menuElementById(id).onfocus = showHint;
  }
  menuElementById('choices').onmouseleave = () => {
    if (state === 'title') setMenuText('info', titleHint());
  };
  function startDemo(demoId: string): void {
    if (loadingDemo !== demoId) {
      cancelLoadingDemo();
      host.demo(demoId);
    }
  }
  menuElementById('go').onclick = () => {
    if (state === 'failed') return location.reload();
    if (state === 'title' && pendingDemo) return startDemo(pendingDemo);
    host.play(state === 'pause' ? null : state === 'title' ? (blackoutRequested ? 'blackout' : 'arcade') : 'retry');
  };
  menuElementById('arrival').onclick = () => startDemo('arrival');
  menuElementById('demo').onclick = () => startDemo('train');
  menuElementById('nightDemo').onclick = () => startDemo('blackout');
  joinButton.onclick = () => {
    if (!joinButton.hidden) host.join();
  };
  menuElementById('watchRun').onclick = () => host.watch();
  menuElementById('replayBack').onclick = () => host.back();
  menuElementById('train').onclick = () => host.play('train');
  menuElementById('blackout').onclick = () => host.play('blackout');
  menuElementById('daily').onclick = () => host.play('daily');
  menuElementById('scores').onclick = () => openPanel('scores');
  menuElementById('scoring').onclick = () => openPanel('scoring');
  menuElementById('modes').onclick = () => openPanel('modes');
  menuElementById('story').onclick = () => host.play('story');
  menuElementById('endless').onclick = () => host.play('endless');
  menuElementById('explore').onclick = () => host.play('explore');
  menuElementById('retry').onclick = () => host.play('retry');
  menuElementById('homeButton').onclick = host.home;
  /** Keyboard handling for the menu, the drawer and the replay bar. */
  function key(event: KeyboardEvent): void {
    if (event.code === 'Escape' && padMonitor.intercept('escape')) {
      event.preventDefault();
      return;
    }
    const shortcut = menuShortcutFor(event.code);
    if (shortcut === 'full') {
      host.full();
      return;
    }
    if (!replayBar.hidden) {
      if (event.code === 'Escape') {
        event.preventDefault();
        host.back();
      } else if (event.code === 'Space' && !joinButton.hidden) {
        event.preventDefault();
        joinButton.click();
      }
      return;
    }
    if (!deck.hidden) {
      if (state === 'upgrade') return draft.key(event);
      if (event.code === 'Escape' && panel) {
        event.preventDefault();
        closePanel();
        return;
      }
      if (event.code === 'Escape' && cancelLoadingDemo()) {
        event.preventDefault();
        return;
      }
      if (panel) {
        if ((event.code === 'ArrowDown' || event.code === 'ArrowUp') && panel === 'modes') {
          const entries: any[] = [...menuElementById('journeys').children];
          const focused = entries.indexOf(document.activeElement);
          entries[(focused + entries.length + (event.code === 'ArrowDown' ? 1 : -1)) % entries.length].focus();
          event.preventDefault();
        }
        return;
      }
      if ((shortcut === 'pause' || event.code === 'Escape') && state === 'pause') {
        event.preventDefault();
        menuElementById('go').click();
        return;
      }
      if (event.code === 'Enter' && !document.activeElement?.matches('button, a')) {
        event.preventDefault();
        menuElementById('go').click();
        return;
      }
      if (event.code === 'ArrowDown' || event.code === 'ArrowUp') {
        event.preventDefault();
        const buttons: any[] = [...deck.querySelectorAll('section#home button,footer button,#poweredBy,#padConnect')].filter(
          (button: any) => button.offsetWidth && !button.disabled,
        );
        const focused = buttons.indexOf(document.activeElement);
        buttons[
          focused < 0 ? 0 : (focused + (event.code === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
        ]?.focus();
      }
    }
  }
  /** Shows the menu for a game state: "loading", "title", "play", "pause", "upgrade", "dead", "won" or "failed". */
  function show(nextState: string, game: any, failureMessage?: string): void {
    menuNavigation.finishEdit();
    state = nextState;
    if (!replayBar.hidden) playback(false);
    deck.classList.remove('reviewed');
    deck.hidden = state === 'play';
    deck.dataset.state = state;
    if (deck.hidden) {
      blackoutRequested = false;
      if (panel) closePanel();
      (document.activeElement as any)?.blur();
      return;
    }
    draft.close();
    if (state === 'upgrade') {
      deck.classList.remove('run-summary');
      deck.scrollTop = 0;
      draft.show(game);
      return;
    }
    const onTitle = state === 'title' || state === 'loading';
    if (panel && !onTitle) closePanel();
    const loading = state === 'loading';
    const failed = state === 'failed';
    const hud = game.hud;
    for (const id of ['go', 'modes', 'scores', 'train', 'daily']) menuElementById(id).disabled = loading;
    for (const id of ['modes', 'wordmark', 'difficulty', 'specials']) menuElementById(id).hidden = !onTitle;
    const arcadeRun = hud.mode === 'arcade' && !onTitle && !failed;
    const practiceRun = isPracticeRun(game);
    const runOver = arcadeRun && (state === 'dead' || state === 'won');
    deck.classList.toggle('run-summary', arcadeRun);
    menuElementById('watchRun').hidden = !runOver || !books.watchable;
    menuElementById('scores').hidden = !onTitle && (!runOver || practiceRun);
    menuElementById('runScore').hidden = !arcadeRun;
    if (arcadeRun) books.result(menuElementById('runScore'), game, runOver);
    menuElementById('scoring').hidden = !arcadeRun || state !== 'pause';
    menuElementById('retry').hidden = state !== 'pause';
    menuElementById('homeButton').hidden = onTitle || failed;
    menuElementById('difficulty').disabled = loading;
    menuElementById('progress').hidden = !loading;
    menuElementById('advance').hidden = loading;
    menuElementById('status').hidden = onTitle;
    setMenuText(
      'action',
      state === 'title' && blackoutRequested
        ? t('Play blackout')
        : state === 'title' && pendingDemo
          ? demoActionLabel()
          : runOver
            ? t('Play again')
            : mainButtonLabel(state),
    );
    setMenuText(
      'status',
      (
        {
          pause: t('Paused'),
          dead: runOver ? t('Game over') : t('Signal lost'),
          won: practiceRun ? t('Survived') : t('Extracted'),
          failed: device === 'touch' ? t('Cannot start') : t('Offline'),
        } as Record<string, string>
      )[state] || '',
    );
    menuElementById('debrief').hidden = onTitle || failed;
    if (!onTitle && !failed) {
      const stats = [
        [tx('run statistic', 'Time'), formatRunClock(game.time)],
        [tx('run statistic', 'Kills'), hud.kills],
        [tx('run statistic', 'Headshots'), hud.headshots],
        [tx('run statistic', 'Accuracy'), (hud.shots ? Math.round((100 * hud.hits) / hud.shots) : 0) + '%'],
      ];
      menuElementById('debrief').innerHTML = stats
        .map(([label, value]) => '<div><b>' + value + '</b><small>' + label + '</small></div>')
        .join('');
    }
    menuElementById('info').hidden = runOver;
    setMenuText(
      'info',
      onTitle
        ? titleHint()
        : failed
          ? failureMessage
          : state === 'won'
            ? t('You made it through the north tunnel.')
            : hud.phase === 'break'
              ? tn('Next wave starts in {count} second.', 'Next wave starts in {count} seconds.', Math.ceil(hud.countdown))
              : game.line?.last
                ? tn('Last Train   /   {count} second', 'Last Train   /   {count} seconds', Math.ceil(game.line.remaining))
                : hud.mode === 'explore'
                  ? t('Exploring the station')
                  : hud.phase === 'extract'
                    ? t('Reach the north tunnel.')
                    : hud.waves
                      ? tn('Wave {wave} of {waves}   /   {count} remaining', 'Wave {wave} of {waves}   /   {count} remaining', hud.remaining, { wave: padMenuNumber(hud.wave), waves: padMenuNumber(hud.waves) })
                      : tn('Wave {wave}   /   {count} remaining', 'Wave {wave}   /   {count} remaining', hud.remaining, { wave: padMenuNumber(hud.wave) }),
    );
    if (state === 'pause') {
      pauseInfo = menuElementById('info').textContent;
      showPauseInfo();
    }
    update();
    if (onTitle && reopenLanguageSetting) {
      reopenLanguageSetting = false;
      tab = 'play';
      openPanel('settings');
      menuElementById('s-language')?.focus({ preventScroll: true });
    } else if (state === 'title' && openPadSettingsOnTitle) {
      openPadSettingsOnTitle = false;
      menuElementById('padConnect').click();
    } else if (state === 'title' && (directMode || pendingDemo || blackoutRequested))
      menuElementById(directMode || 'go').focus({ preventScroll: true });
    else if (padButtonLabels(device) && !loading && !failed) menuElementById('go').focus({ preventScroll: true });
  }
  function progress(fraction: number): void {
    const percent = Math.round(fraction * 100) + '%';
    setMenuText('progress', percent);
    menuElementById('go').style.setProperty('--load', percent);
  }
  function fullError(): void {
    if (!panel) setMenuText('info', t('Your browser blocked fullscreen mode.'));
  }
  let padIndex = -1;
  /** Points the button prompts at the custom layout, if any, of the pad in use. */
  function syncPromptPad(): void {
    setPromptPad(host.maps?.available().find((pad: any) => pad.index === padIndex) ?? null);
  }
  function padList(): void {
    padMonitor.refresh();
    syncPromptPad();
  }
  function padStatus(status: any): void {
    const wasDisconnected = padMonitor.disconnected;
    padMonitor.report(status);
    padIndex = status.index;
    syncPromptPad();
    if (panel === 'controls' && showingPadControls && !padButtonLabels(device)) showControls(true);
    if (state === 'pause' && wasDisconnected !== padMonitor.disconnected) showPauseInfo();
  }
  function padKey(button: string, value: any): void {
    if (!padMonitor.intercept(button) && !keysPanel.intercept(button)) menuNavigation.padKey(button, value);
  }
  return {
    show: show,
    progress: progress,
    key: key,
    update: update,
    fullError: fullError,
    demoStatus: demoStatus,
    playback: playback,
    position: position,
    device: setDevice,
    padKey: padKey,
    padStatus: padStatus,
    padSample: padMonitor.sample,
    padSetup: padMonitor.step,
    padList: padList,
  };
}
