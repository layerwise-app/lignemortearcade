import { dailyChallengeBonusForDay, formatUtcDay } from '../core/daily-challenge-replay-codec';
import { PAD_BUTTON_LABELS, applyBindingCaptions, buildPadControlsReference } from './gamepad-input-controller';
import { TROPHY_ICON_SVG, formatScoreNumber, isPracticeRun } from './arcade-score-hud';
import { createUpgradeDraftScreen } from './upgrade-draft-screen';
import { createGamepadSettingsPanel } from './gamepad-settings-panel';
import { createMenuPadNavigation } from './menu-pad-navigation';
import { renderTouchHelpHtml, touchIconSvg } from './touch-controls-overlay';
import { AUDIO_SETTING_ROWS, BODYCAM_SETTING_ROWS, DISPLAY_SETTING_ROWS, GAMEPAD_SETTING_ROWS, GAME_SETTING_ROWS, TOUCH_SETTING_ROWS, createDefaultPreferences } from './viewport-and-preferences';
import { SCORING_RULES_CAPTION, SCORING_RULES_HTML } from './arcade-score-board';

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

/** Keyboard and mouse controls, as `[section title, [keys, action][]]`. */
export const KEYBOARD_CONTROL_SECTIONS: any[][] = [
  [
    "Movement",
    [
      ["W A S D", "Move"],
      ["Mouse / ↑↓←→", "Look"],
      ["Shift", "Sprint"],
      ["C / Ctrl", "Crouch"],
      ["Space", "Jump or climb"],
      ["E", "Resupply or extract"],
      ["F", "Flashlight"],
      ["M", "Retry mouse lock"],
    ],
  ],
  [
    "Weapons",
    [
      ["LMB / J", "Fire"],
      ["RMB / X", "Aim down sights"],
      ["R", "Reload"],
      ["V", "Melee"],
      ["G", "Throw flare"],
      ["1 / 2", "Carbine / shotgun"],
      ["3 / 4", "Marksman / burst SMG"],
      ["Q", "Previous weapon"],
      ["Wheel", "Cycle weapons"],
    ],
  ],
  [
    "Arcade & system",
    [
      ["B", "Bank combo bonus"],
      ["T", "Activate Overdrive"],
      ["Y", "Weapon roulette"],
      ["1 / 2 / 3", "Pick upgrade"],
      ["P / Esc", "Pause"],
      ["H", "Toggle HUD"],
      ["N", "Full screen"],
      ["F3", "Performance"],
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
          .map(([keys, action]: string[]) => '<div><kbd>' + keys + '</kbd><span>' + action + '</span></div>')
          .join('') +
        '</section>',
    )
    .join('');

export const KEYBOARD_CONTROLS_HTML = renderControlSections(KEYBOARD_CONTROL_SECTIONS);

/** Gamepad. */
export const GAMEPAD_ICON = menuLineIcon(
  'M8 6h8q4 0 5 5l1 5q0 4-3 3l-4-4H9l-4 4q-3 1-3-3l1-5q1-5 5-5ZM6 11h4M8 9v4M15 12v.1M18 10v.1',
);

/** Hint shown under the title for each main menu entry. */
export const MENU_ENTRY_HINTS: Record<string, string> = {
  go: "Chain kills and bank your bonus. Survive the Last Train every fifth wave.",
  blackout: "Survive the wave 20 train by torchlight. Unlimited ammo. Unranked.",
  train: "Stay mobile for 60 seconds on the east platform. Unlimited ammo. Unranked.",
  get daily() {
    const challenge = dailyChallengeBonusForDay(formatUtcDay());
    return '+' + challenge.points + ' ' + challenge.text + '. Normal mode. Resets at 00:00 UTC.';
  },
  modes: "Escape, play endless waves, explore or jump into a demo.",
  scores: "Check the high scores and learn how to build a combo.",
  endless: "Hold the station for as many waves as you can.",
  explore: "Search the platforms, trains and tunnels without the infected.",
};

/** The recorded demos: menu label ids and titles, the play button label and the hint. */
export const DEMO_MENU_ENTRIES: Record<string, any> = {
  train: {
    id: "demoTitle",
    title: "Last Train demo",
    action: "Watch demo",
    hint: "Watch a 102-kill run on the Last Train. Jump in to practice.",
  },
  handling: {
    action: "Watch hip fire",
    hint: "Sprint to the doors and clear the first wave without the sight. Press Space to take over.",
  },
  stride: {
    action: "Watch movement",
    hint: "Walk, sprint and jump in Explore. Press Space to take over at any time.",
  },
  arrival: {
    id: "arrivalTitle",
    title: "First Service",
    action: "Watch arrival",
    hint: "Watch the first train unload. Take over at any moment to practice.",
  },
  blackout: {
    id: "nightTitle",
    title: "Blackout demo",
    action: "Watch Blackout",
    hint: "Ride out wave 20 with 102 kills. Jump in to take over.",
  },
};

export const menuElementById = (id: string | null): any => document.getElementById(id as string);

export const setMenuText = (id: string, text: any): void => {
  const element = menuElementById(id);
  if (element.textContent !== String(text)) element.textContent = text;
};

/** Label of the main button for a menu state. */
export const mainButtonLabel = (state: string): string =>
  (
    ({
      title: 'Play arcade',
      pause: 'Resume',
      dead: 'Try again',
      won: 'Play again',
      failed: 'Reload',
      loading: 'Loading',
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
    return pendingDemo
      ? DEMO_MENU_ENTRIES[pendingDemo].hint.replace(
          'Press Space',
          device === 'touch' ? 'Tap Jump in' : 'Press ' + (PAD_BUTTON_LABELS[device]?.a || 'Space'),
        )
      : blackoutRequested
        ? MENU_ENTRY_HINTS.blackout
        : device !== 'touch'
          ? MENU_ENTRY_HINTS.go
          : 'Move with your left thumb. Aim with your right. ' +
            (
              {
                target: 'Line up a zombie to fire.',
                ads: 'Auto-fire is on when using sights.',
                off: 'Hold the bullet button to fire.',
              } as Record<string, string>
            )[preferences.touchFire];
  }
  const demoActionLabel = () => DEMO_MENU_ENTRIES[pendingDemo as string].action;
  const deck: any = document.createElement('main');
  deck.id = 'deck';
  deck.innerHTML = `
    <div id="utility"><button id="mute" title="Mute" aria-label="Mute">${SPEAKER_ON_ICON}</button>
      <button id="fullscreen" title="Fullscreen (N)" aria-label="Fullscreen">${FULLSCREEN_ICON}</button></div>
    <section id="home">
      <div id="eyebrow"><span class="line">9</span> Saint-Martin <span class="city">Paris</span></div>
      <div id="wordmark"><h1 id="brand"><span>Ligne</span><span>Morte</span></h1>
        <div class="slash" aria-hidden="true"><img src="/title/arcade.svg" alt=""></div>
      </div>
      <h2 id="status" hidden></h2>
      <div id="runScore" hidden></div>
      <div id="debrief"></div>
      <p id="info">${MENU_ENTRY_HINTS.go}</p>
      <nav id="choices" aria-label="Main menu">
        <button id="go" disabled><span id="action">Loading</span><span id="advance">${ADVANCE_ARROW_ICON}</span><span id="progress">0%</span></button>
        <button id="watchRun" hidden>${WATCH_REPLAY_ICON}Watch run</button>
        <div id="specials">
          <button id="train" title="Last Train · Wave 5 practice" disabled>${LAST_TRAIN_ICON}Last Train</button>
          <button id="daily" title="Daily challenge · Normal difficulty" disabled>${DAILY_CALENDAR_ICON}Daily</button>
        </div>
        <button id="scores"><span>High scores</span><span id="best">${TROPHY_ICON_SVG}<b></b></span></button>
        <button id="modes" disabled>Other modes</button>
        <button id="scoring" hidden>Scoring guide</button>
        <button id="retry" hidden>Restart</button>
        <button id="homeButton" hidden>Main menu</button>
      </nav>
      <button id="difficulty"><span>Difficulty</span><span id="level"></span><span aria-hidden="true">›</span></button>
    </section>
    <footer><button id="controls">${KEYBOARD_ICON} Controls</button><button id="settings">${SETTINGS_ICON} Settings</button></footer>
    <button id="padConnect" title="Gamepad settings and setup">${GAMEPAD_ICON}<span>Gamepad</span><small>Press a controller button</small></button>
    <section id="drawer" hidden>
      <div class="topbar"><button id="back">${BACK_ARROW_ICON} Back</button><button id="scheme" hidden>Gamepad</button></div>
      <h2 id="heading"></h2>
      <nav id="tabs"><button data-tab="play">Game</button><button data-tab="image">Display</button><button data-tab="camera">Bodycam</button><button data-tab="pad">Gamepad</button><button data-tab="audio">Audio</button></nav>
      <div id="journeys" hidden>
        <button id="story"><span>Escape</span><small>Fight through three waves and escape north.</small></button>
        <button id="endless"><span>Endless</span><small>Face wave after wave without chasing a score.</small></button>
        <button id="explore"><span>Explore station</span><small>Explore the tunnels without the infected.</small></button>
        <button id="blackout"><span>Blackout</span><small>Face the wave 20 train by torchlight. Unranked.</small></button>
        <button id="arrival"><span id="arrivalTitle">First Service</span><small>Watch the train arrive or take over.</small></button>
        <button id="demo"><span id="demoTitle">Last Train demo</span><small>Watch a 102-kill run or jump in to practice.</small></button>
        <button id="nightDemo"><span id="nightTitle">Blackout demo</span><small>Watch 102 kills in the dark or take over.</small></button>
      </div>
      <div id="list"></div>
      <p id="caption"></p>
      <button id="defaults">Restore defaults</button>
    </section>`;
  document.body.appendChild(deck);
  const draft = createUpgradeDraftScreen(deck, host);
  const replayBar: any = document.createElement('aside');
  replayBar.id = 'replayBar';
  replayBar.hidden = true;
  replayBar.innerHTML =
    '<span>Replay</span><time></time><button id="joinDemo" hidden><kbd>Space</kbd> Jump in</button><button id="replayBack"><kbd>Esc</kbd> Back</button><i></i>';
  document.body.append(replayBar);
  const replayTime = replayBar.querySelector('time');
  const replayProgress = replayBar.lastElementChild;
  const joinButton = menuElementById('joinDemo');
  let savedScrollTop = 0;
  /** Reflects the loading state of a demo in the menu labels. */
  function demoStatus(status: string, demoId?: string): void {
    loadingDemo = status === 'loading' ? demoId : null;
    const label = status === 'loading' ? 'Loading demo…' : status === 'failed' ? 'Retry demo' : '';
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
    replayBar.firstElementChild.textContent = isDemo ? 'Demo' : 'Replay';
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
        ? 'Controller disconnected. Reconnect or use the keyboard to resume.'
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
      setMenuText('scheme', 'Gamepad');
      setMenuText('heading', 'Touch controls');
      setMenuText(
        'caption',
        'Use the whole left side to move and the right side to look. Settings → Touch lets you adjust auto-fire, sensitivity and button opacity.',
      );
      return;
    }
    menuElementById('list').innerHTML = forPad
      ? renderControlSections(buildPadControlsReference(PAD_BUTTON_LABELS[device] ? device : padMonitor.layout, preferences))
      : KEYBOARD_CONTROLS_HTML;
    setMenuText('scheme', forPad ? (device === 'touch' ? 'Touch' : 'Keyboard') : 'Gamepad');
    setMenuText('heading', forPad ? 'Gamepad' : 'Controls');
    setMenuText(
      'caption',
      forPad
        ? 'Adjust the sticks and optional vibration in Settings. Select your initials to edit them with the D-pad.'
        : 'On AZERTY, ZQSD moves and A swaps weapons. Without mouse lock, use arrows or middle-drag to look. Right-drag aims. Left-drag fires. Amber marks ammo and green marks first aid.',
    );
  }
  menuElementById('scheme').onclick = () => showControls(!showingPadControls);
  /** Switches prompts and hints to another input device. */
  function setDevice(nextDevice: string): void {
    if (device === nextDevice) return;
    menuNavigation.finishEdit();
    device = nextDevice;
    const glyphs = PAD_BUTTON_LABELS[nextDevice];
    if (glyphs) document.body.dataset.pad = device;
    else delete document.body.dataset.pad;
    if (device === 'touch' && !deck.querySelector('[data-tab=touch]')) {
      const touchTab = document.createElement('button');
      touchTab.dataset.tab = 'touch';
      touchTab.textContent = 'Touch';
      touchTab.onclick = () => showTab('touch');
      menuElementById('tabs').prepend(touchTab);
      if (!panel && tab === 'play') tab = 'touch';
    }
    menuElementById('advance').innerHTML = glyphs ? '<kbd>' + glyphs.a + '</kbd>' + ADVANCE_ARROW_ICON : ADVANCE_ARROW_ICON;
    menuElementById('controls').innerHTML =
      (device === 'touch' ? touchIconSvg('touch') : glyphs ? GAMEPAD_ICON : KEYBOARD_ICON) + ' Controls';
    menuElementById('replayBack').querySelector('kbd').textContent = glyphs?.b || 'Esc';
    joinButton.querySelector('kbd').textContent = glyphs?.a || 'Space';
    draft.device(glyphs);
    if (
      state === 'title' &&
      !panel &&
      (!deck.contains(document.activeElement) || document.activeElement === menuElementById('go'))
    )
      setMenuText('info', titleHint());
    if (panel === 'controls') showControls(!!glyphs);
    if (panel === 'scores' || panel === 'scoring') applyBindingCaptions(deck);
    if (panel === 'settings') update();
    if (glyphs && !panel && !deck.hidden && state !== 'upgrade' && !deck.contains(document.activeElement))
      menuElementById('go').focus({ preventScroll: true });
  }
  const settingTabs: Record<string, any[][]> = {
    play: GAME_SETTING_ROWS,
    image: DISPLAY_SETTING_ROWS,
    camera: BODYCAM_SETTING_ROWS,
    pad: GAMEPAD_SETTING_ROWS,
    audio: AUDIO_SETTING_ROWS,
    touch: TOUCH_SETTING_ROWS,
  };
  const panelTitles: Record<string, string> = {
    modes: 'Other modes',
    scores: 'High scores',
    scoring: 'Scoring guide',
    controls: 'Controls',
    settings: 'Settings',
  };
  function closePanel(): void {
    cancelLoadingDemo();
    if (panel === 'scores') update();
    const focusTarget = menuElementById(openedFromPadButton ? 'padConnect' : panel);
    openedFromPadButton = false;
    padMonitor.show(false);
    panel = null;
    menuElementById('drawer').hidden = true;
    menuElementById('home').hidden = false;
    deck.classList.remove('drawer');
    deck.scrollTop = 0;
    if (state === 'title') setMenuText('info', titleHint());
    focusTarget?.focus({ preventScroll: true });
  }
  function openPanel(name: string): void {
    menuNavigation.finishEdit();
    cancelLoadingDemo();
    openedFromPadButton = false;
    padMonitor.show(false);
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
    } else if (isControls) showControls(!!PAD_BUTTON_LABELS[device]);
    else showTab(tab);
    menuElementById('back').focus({ preventScroll: true });
  }
  /** Applies a changed preference (when given) and refreshes everything that mirrors the preferences. */
  function update(changedKey?: string): void {
    if (changedKey) host.change(changedKey);
    menuElementById('best').lastElementChild.textContent = formatScoreNumber(books.best());
    setMenuText('level', preferences.difficulty === 'normal' ? 'Normal' : 'Hard');
    menuElementById('mute').innerHTML = preferences.volume ? SPEAKER_ON_ICON : SPEAKER_MUTED_ICON;
    const muteLabel = preferences.volume ? 'Mute' : 'Unmute';
    menuElementById('mute').title = muteLabel;
    menuElementById('mute').setAttribute('aria-label', muteLabel);
    const fullscreenLabel = !!document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen';
    menuElementById('fullscreen').title = fullscreenLabel + ' (N)';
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
        lightingSelect.title = performanceMode ? 'Performance mode uses a fixed light budget' : '';
        raysSelect.disabled = performanceMode;
        raysSelect.selectedIndex = performanceMode ? 0 : +(preferences.rays === 1);
        raysSelect.title = performanceMode ? 'Performance mode disables ray tracing' : '';
      }
      const glyphs = PAD_BUTTON_LABELS[device];
      const caption =
        tab === 'touch'
          ? 'On target fires at zombies under the crosshair. Sights only waits for you to raise the sights. You can always hold the bullet button to fire.'
          : tab === 'audio'
            ? 'Headphones help place nearby voices. Environment includes the train.'
            : tab === 'image'
              ? host.quality()
              : tab === 'pad'
                ? 'Aim sensitivity applies while looking down sights. Slowdown helps with small corrections near visible enemies.'
                : glyphs
                  ? glyphs.lb + ' / ' + glyphs.rb + ' switch tabs. Use the D-pad to move and adjust values.'
                  : tab === 'camera'
                    ? 'A zero setting removes the corresponding lens effect.'
                    : device === 'touch'
                      ? 'Open Touch to adjust auto-fire and look sensitivity.'
                      : 'Hold X to aim with a trackpad. Use the arrow keys to look around.';
      setMenuText('caption', caption);
      if (tab === 'pad') padMonitor.refresh();
    }
  }
  /** Shows one settings tab and builds its controls. */
  function showTab(name: string): void {
    tab = name;
    padMonitor.show(tab === 'pad');
    const rows = settingTabs[tab];
    for (const tabButton of menuElementById('tabs').children)
      tabButton.setAttribute('aria-pressed', String(tabButton.dataset.tab === tab));
    menuElementById('list').replaceChildren();
    for (const [key, label, minOrChoices = [true, false], maxOrLabels = ['On', 'Off'], stepSize, unit] of rows) {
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
        select.onchange = () => {
          preferences[key] = minOrChoices[select.selectedIndex];
          update(key);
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
    for (const [key] of settingTabs[tab]) preferences[key] = defaults[key];
    update('all');
    showTab(tab);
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
    if (event.code === 'KeyN') {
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
      if ((event.code === 'KeyP' || event.code === 'Escape') && state === 'pause') {
        event.preventDefault();
        menuElementById('go').click();
        return;
      }
      if (event.code === 'Enter' && document.activeElement?.tagName !== 'BUTTON') {
        event.preventDefault();
        menuElementById('go').click();
        return;
      }
      if (event.code === 'ArrowDown' || event.code === 'ArrowUp') {
        event.preventDefault();
        const buttons: any[] = [...deck.querySelectorAll('section#home button,footer button,#padConnect')].filter(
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
        ? 'Play blackout'
        : state === 'title' && pendingDemo
          ? demoActionLabel()
          : runOver
            ? 'Play again'
            : mainButtonLabel(state),
    );
    setMenuText(
      'status',
      (
        {
          pause: 'Paused',
          dead: runOver ? 'Game over' : 'Signal lost',
          won: practiceRun ? 'Survived' : 'Extracted',
          failed: device === 'touch' ? 'Cannot start' : 'Offline',
        } as Record<string, string>
      )[state] || '',
    );
    menuElementById('debrief').hidden = onTitle || failed;
    if (!onTitle && !failed) {
      const stats = [
        ['Time', formatRunClock(game.time)],
        ['Kills', hud.kills],
        ['Headshots', hud.headshots],
        ['Accuracy', (hud.shots ? Math.round((100 * hud.hits) / hud.shots) : 0) + '%'],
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
            ? 'You made it through the north tunnel.'
            : hud.phase === 'break'
              ? 'Next wave starts in ' + Math.ceil(hud.countdown) + ' seconds.'
              : game.line?.last
                ? 'Last Train   /   ' + Math.ceil(game.line.remaining) + ' seconds'
                : hud.mode === 'explore'
                  ? 'Exploring the station'
                  : hud.phase === 'extract'
                    ? 'Reach the north tunnel.'
                    : 'Wave ' +
                      padMenuNumber(hud.wave) +
                      (hud.waves ? ' of ' + padMenuNumber(hud.waves) : '') +
                      '   /   ' +
                      hud.remaining +
                      ' remaining',
    );
    if (state === 'pause') {
      pauseInfo = menuElementById('info').textContent;
      showPauseInfo();
    }
    update();
    if (state === 'title' && openPadSettingsOnTitle) {
      openPadSettingsOnTitle = false;
      menuElementById('padConnect').click();
    } else if (state === 'title' && (directMode || pendingDemo || blackoutRequested))
      menuElementById(directMode || 'go').focus({ preventScroll: true });
    else if (PAD_BUTTON_LABELS[device] && !loading && !failed) menuElementById('go').focus({ preventScroll: true });
  }
  function progress(fraction: number): void {
    const percent = Math.round(fraction * 100) + '%';
    setMenuText('progress', percent);
    menuElementById('go').style.setProperty('--load', percent);
  }
  function fullError(): void {
    if (!panel) setMenuText('info', 'Your browser blocked fullscreen mode.');
  }
  function padStatus(status: any): void {
    const wasDisconnected = padMonitor.disconnected;
    padMonitor.report(status);
    if (panel === 'controls' && showingPadControls && !PAD_BUTTON_LABELS[device]) showControls(true);
    if (state === 'pause' && wasDisconnected !== padMonitor.disconnected) showPauseInfo();
  }
  function padKey(button: string, value: any): void {
    if (!padMonitor.intercept(button)) menuNavigation.padKey(button, value);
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
    padList: padMonitor.refresh,
  };
}
