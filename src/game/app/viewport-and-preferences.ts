import { createDefaultKeyBindings, sanitizeKeyBindings } from './key-bindings';
import { LANGUAGE_CHOICES, LANGUAGE_NAMES, detectBrowserLocale, locale, t, tx } from '../i18n';

/** Usable viewport size in CSS pixels, kept current by the viewport tracker. */
interface ViewportSize {
  width: number;
  height: number;
}

/**
 * One row of a settings tab: `[key, label]` for a toggle, `[key, label, choices, labels]`
 * for a select, or `[key, label, min, max, step, unit?]` for a slider.
 */
type SettingRow = any[];

/**
 * Tracks the visible viewport, publishes it as the `--view-*` CSS variables, and calls
 * `onResize` whenever the size changes after the first measurement. Also blocks browser
 * gestures (scroll, pinch, context menu) outside the menu and the replay bar.
 */
export function trackViewportSize(onResize: () => void, win: any = window): ViewportSize {
  const doc = win.document;
  const rootStyle = doc.documentElement.style;
  const visualViewport = win.visualViewport;
  const size: ViewportSize = { width: 0, height: 0 };
  let viewX: number | undefined;
  let viewY: number | undefined;
  let measureQueued = false;
  function measure(): void {
    measureQueued = false;
    const pinchZoomed = visualViewport?.scale > 1.01 || visualViewport?.scale < 0.99;
    if (pinchZoomed && size.width) return;
    const useVisualViewport = !pinchZoomed && visualViewport?.width > 0 && visualViewport.height > 0;
    const width = useVisualViewport ? visualViewport.width : win.innerWidth;
    const height = useVisualViewport ? visualViewport.height : win.innerHeight;
    if (!(width > 0 && height > 0)) return;
    const offsetX = useVisualViewport ? Math.max(0, visualViewport.offsetLeft || 0) : 0;
    const offsetY = useVisualViewport ? Math.max(0, visualViewport.offsetTop || 0) : 0;
    if (viewX !== offsetX) {
      viewX = offsetX;
      rootStyle.setProperty('--view-x', viewX + 'px');
    }
    if (viewY !== offsetY) {
      viewY = offsetY;
      rootStyle.setProperty('--view-y', viewY + 'px');
    }
    if (width === size.width && height === size.height) return;
    const firstMeasure = !size.width;
    size.width = width;
    size.height = height;
    rootStyle.setProperty('--view-w', width + 'px');
    rootStyle.setProperty('--view-h', height + 'px');
    if (!firstMeasure) onResize();
  }
  function queueMeasure(): void {
    if (!measureQueued) {
      measureQueued = true;
      win.requestAnimationFrame(measure);
    }
  }
  measure();
  for (const type of ['resize', 'orientationchange', 'pageshow']) win.addEventListener(type, queueMeasure);
  visualViewport?.addEventListener('resize', queueMeasure);
  visualViewport?.addEventListener('scroll', queueMeasure);
  function blockBrowserGesture(event: any): void {
    if (event.cancelable && !event.target.closest?.('#deck, #replayBar')) event.preventDefault();
  }
  for (const type of ['touchmove', 'gesturestart', 'gesturechange'])
    doc.addEventListener(type, blockBrowserGesture, { passive: false, capture: true });
  // The browser's right-click menu never opens over the game, menus included.
  doc.addEventListener('contextmenu', (event: Event) => event.preventDefault(), { capture: true });
  return size;
}

/** localStorage key of the saved preferences. */
export const PREFERENCES_STORAGE_KEY = 'ligne-morte.preferences.1';

/** Default value of every saved preference. */
export const DEFAULT_PREFERENCES: Record<string, any> = {
  volume: 0.62,
  weapons: 0.9,
  environment: 0.9,
  enemies: 0.9,
  player: 0.9,
  arcade: 0.8,
  headphones: false,
  sensitivity: 1,
  motion: 1,
  fov: 74,
  autoReload: true,
  invert: false,
  difficulty: "normal",
  resolution: "auto",
  lighting: "auto",
  temporal: false,
  display: "auto",
  sharpness: 0.53,
  grain: 0.419,
  aberration: 0.241,
  bloom: 0.65,
  fog: 0.53,
  distortion: 0.81,
  readout: 0.65,
  rain: true,
  exposure: 0.93,
  reflections: 1,
  rays: 1,
  relief: 1,
  ao: 1,
  debug: 0,
  hud: "full",
  markers: true,
  stick: 1,
  padInvert: false,
  deadzone: 0.15,
  rumble: false,
  padADS: 0.45,
  padLayout: "auto",
  padSprint: "toggle",
  padSlow: 0.32,
  touchFire: "target",
  touchLook: 1,
  touchADS: 0.52,
  touchInvert: false,
  touchSprint: true,
  touchOpacity: 0.8,
  language: 'auto',
  keyBindings: createDefaultKeyBindings(),
};

/** Fresh preferences: the defaults, with camera motion off when the system asks for reduced motion. */
export function createDefaultPreferences(): Record<string, any> {
  return {
    ...DEFAULT_PREFERENCES,
    keyBindings: createDefaultKeyBindings(),
    motion: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 0 : DEFAULT_PREFERENCES.motion,
  };
}

/** Loads the saved preferences, falling back to the default for any missing or invalid value. */
export function loadStoredPreferences(): Record<string, any> {
  const preferences = createDefaultPreferences();
  try {
    const stored = JSON.parse(localStorage.getItem(PREFERENCES_STORAGE_KEY) as string);
    for (const key in DEFAULT_PREFERENCES) {
      if (typeof stored?.[key] == typeof DEFAULT_PREFERENCES[key]) preferences[key] = stored[key];
    }
    for (const [key, , minOrChoices, max] of [...GAMEPAD_SETTING_ROWS, ...TOUCH_SETTING_ROWS]) {
      if (
        Array.isArray(minOrChoices)
          ? !minOrChoices.includes(preferences[key])
          : typeof minOrChoices == 'number' &&
            (!Number.isFinite(preferences[key]) || preferences[key] < minOrChoices || preferences[key] > max)
      )
        preferences[key] = DEFAULT_PREFERENCES[key];
    }
    preferences.keyBindings = sanitizeKeyBindings(preferences.keyBindings);
    if (!LANGUAGE_CHOICES.includes(preferences.language)) preferences.language = DEFAULT_PREFERENCES.language;
  } catch {}
  return preferences;
}

export function saveStoredPreferences(preferences: Record<string, any>): void {
  const saved: Record<string, any> = {};
  for (const key in DEFAULT_PREFERENCES) saved[key] = preferences[key];
  try {
    localStorage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(saved));
  } catch {}
}

/**
 * Picks the canvas size and internal render scale for a viewport.
 * Returns `[canvasWidth, canvasHeight, renderScale, fullQuality]`.
 */
export function chooseCanvasResolution(
  preferences: Record<string, any>,
  width: number,
  height: number,
  pixelRatio: number,
  mobile: boolean = false,
): [number, number, number, boolean] {
  const pixelCount = width * height;
  if (mobile && ['auto', 'adaptive', 'fast'].includes(preferences.resolution)) {
    const fast = preferences.resolution === 'fast';
    const canvasScale = Math.min(pixelRatio || 1, Math.sqrt((fast ? 108e4 : 144e4) / pixelCount));
    return [Math.round(width * canvasScale), Math.round(height * canvasScale), fast ? 0.8 : 1, !fast];
  }
  const canvasScale = Math.min(pixelRatio || 1, Math.sqrt(1e7 / pixelCount));
  const canvasPixels = pixelCount * canvasScale * canvasScale;
  const lensOverscan = 1 / (1 - 0.173 * Math.min(1, Math.max(0, preferences.distortion ?? 1)));
  const maxRenderScale = Math.min(1.75, Math.sqrt(1125e4 / canvasPixels));
  let renderScale =
    preferences.resolution === 'auto' || preferences.resolution === 'adaptive'
      ? Math.min(maxRenderScale, Math.max(lensOverscan, Math.sqrt(351e4 / canvasPixels)))
      : preferences.resolution === 'film'
        ? Math.min(1.75, Math.max(1, Math.sqrt(132e5 / canvasPixels)))
        : preferences.resolution === 'fast'
          ? 0.755
          : 1;
  if (preferences.resolution === 'fast') renderScale = Math.min(renderScale, Math.sqrt(361e4 / canvasPixels));
  return [
    Math.round(width * canvasScale),
    Math.round(height * canvasScale),
    renderScale,
    preferences.resolution !== 'fast',
  ];
}

/** Applies the HDR preference to the render target and records whether HDR is active. */
export function applyHdrDisplayPreference(preferences: Record<string, any>, renderTarget: any): void {
  const wantsHdr =
    preferences.display === 'extended' ||
    (preferences.display === 'auto' && matchMedia('(dynamic-range: high)').matches);
  preferences.hdr = renderTarget.display(wantsHdr);
}

/** Option label of a language choice: each language is named in itself and only "Auto" is translated. */
const languageChoiceLabel = (choice: (typeof LANGUAGE_CHOICES)[number]): string =>
  choice === 'auto' ? t('Auto') : LANGUAGE_NAMES[choice];

/** True when the saved language choice asks for another language than the one this page was loaded in. */
export const languageChangePending = (preferences: Record<string, any>): boolean =>
  (preferences.language === 'auto' ? detectBrowserLocale() : preferences.language) !== locale;

/** Settings tab "Game". */
export const GAME_SETTING_ROWS: SettingRow[] = [
  ["volume", t('Volume'), 0, 1, 0.01],
  ["sensitivity", t('Look sensitivity'), 0.15, 3, 0.05],
  ["invert", t('Invert vertical look')],
  ["fov", t('Vertical field of view'), 60, 90, 1, "°"],
  ["motion", t('Camera motion'), 0, 1, 0.05],
  ["autoReload", t('Auto reload')],
  ["hud", t('HUD'), ["full", "minimal", "off"], [t('Standard'), t('Minimal'), t('Hidden')]],
  ["markers", t('Hit markers')],
  ["language", t('Language'), [...LANGUAGE_CHOICES], LANGUAGE_CHOICES.map(languageChoiceLabel)],
];

/** Settings tab "Audio". */
export const AUDIO_SETTING_ROWS: SettingRow[] = [
  ["volume", t('Master volume'), 0, 1, 0.01],
  ["weapons", t('Weapons'), 0, 1, 0.01],
  ["environment", t('Environment'), 0, 1, 0.01],
  ["enemies", t('Enemies'), 0, 1, 0.01],
  ["player", t('Player'), 0, 1, 0.01],
  ["arcade", t('Arcade feedback'), 0, 1, 0.01],
  ["headphones", t('Listening mode'), [false, true], [t('Stereo'), t('Headphones')]],
];

/** Settings tab "Gamepad". */
export const GAMEPAD_SETTING_ROWS: SettingRow[] = [
  ["stick", t('Stick sensitivity'), 0.35, 2.2, 0.05, "×"],
  ["padInvert", t('Invert stick Y')],
  ["deadzone", t('Stick dead zone'), 0.04, 0.35, 0.01],
  ["rumble", t('Vibration'), [true, false], [t('On'), t('Off')]],
  ["padADS", t('Aim sensitivity'), 0.2, 1, 0.05],
  [
    "padSlow",
    t('Aim slowdown'),
    [0, 0.18, 0.32, 0.46],
    [t('Off'), tx('aim slowdown strength', 'Light'), t('Standard'), tx('aim slowdown strength', 'Strong')],
  ],
  [
    "padSprint",
    tx('gamepad setting', 'Sprint'),
    ["toggle", "hold", "auto"],
    [tx('sprint button mode', 'Toggle'), tx('sprint button mode', 'Hold'), t('Auto')],
  ],
  [
    "padLayout",
    t('Button prompts'),
    ["auto", "xbox", "ps", "switch"],
    [t('Auto'), "Xbox", "PlayStation", "Switch"],
  ],
];

/** Settings tab "Touch". */
export const TOUCH_SETTING_ROWS: SettingRow[] = [
  ["touchFire", t('Auto-fire'), ["target", "ads", "off"], [t('On target'), t('Sights only'), t('Off')]],
  ["touchLook", t('Look sensitivity'), 0.35, 2.2, 0.05, "×"],
  ["touchADS", t('Aim sensitivity'), 0.2, 1, 0.02],
  ["touchInvert", t('Invert look Y')],
  ["touchSprint", t('Auto sprint')],
  ["touchOpacity", t('Button opacity'), 0.35, 1, 0.05],
];

/** Settings tab "Display". */
export const DISPLAY_SETTING_ROWS: SettingRow[] = [
  [
    "resolution",
    t('Resolution'),
    ["auto", "native", "film", "fast", "adaptive"],
    [t('Auto'), t('Native'), t('Supersampled'), tx('resolution option', 'Performance'), t('Adaptive 60')],
  ],
  ["display", t('HDR'), ["auto", "off", "extended"], [t('Auto'), t('Off'), tx('HDR option', 'Extended')]],
  ["exposure", t('Exposure'), 0.45, 1.8, 0.01, "×"],
  ["sharpness", t('Sharpness'), 0, 1, 0.01],
  ["temporal", t('Temporal reconstruction')],
  [
    "lighting",
    t('Lighting'),
    ["auto", "cinematic", "balanced", "low"],
    [t('Auto'), tx('lighting quality', 'Cinematic'), tx('lighting quality', 'Balanced'), tx('lighting quality', 'Low')],
  ],
  ["relief", t('Surface depth'), [0, 1], [t('Off'), t('On')]],
  ["reflections", t('Reflections'), [0, 1], [t('Off'), t('On')]],
  ["rays", t('Ray tracing'), [0, 1], [t('Off'), t('On')]],
  ["ao", t('Ambient occlusion'), [0, 1], [t('Off'), t('On')]],
];

/** Settings tab "Bodycam" (lens effects). */
export const BODYCAM_SETTING_ROWS: SettingRow[] = [
  ["distortion", t('Wide-angle lens'), 0, 1, 0.01],
  ["readout", t('Rolling shutter'), 0, 1, 0.05],
  ["rain", t('Rain on lens')],
  ["grain", t('Sensor grain'), 0, 1.5, 0.01],
  ["aberration", t('Chromatic aberration'), 0, 1, 0.01],
  ["bloom", t('Bloom'), 0, 1.2, 0.01],
  ["fog", t('Volumetric haze'), 0, 1.2, 0.01],
];
