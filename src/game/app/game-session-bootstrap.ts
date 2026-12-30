import { GpuSubmitBacklog, RenderScaleGovernor, isCoarseTouchDevice, selectQualityTierIndex } from './render-quality-governor';
import { applyHdrDisplayPreference, chooseCanvasResolution, loadStoredPreferences, saveStoredPreferences, trackViewportSize } from './viewport-and-preferences';
import { createStationAudioController } from './station-audio-controller';
import { createGameSimulation } from '../core/game-simulation-step';
import { buildStationLayout } from '../core/station-layout-collision';
import { createArcadeScoreKeeper } from './arcade-score-board';
import { createCombatHudOverlay } from './combat-hud-overlay';
import { createGamepadRemapper } from './gamepad-remap-capture';
import { createMainMenuDeck } from './main-menu-deck';
import { createGameInput } from './keyboard-mouse-input';
import { LOOK_KEY_ACTIONS, NO_KEY_LABEL, actionKeyLabel, applyKeyBindings, keyGroupLabel, loadKeyboardLayout } from './key-bindings';
import { computeAimSlowdownGain } from './touch-controls-overlay';
import { formatUtcDay } from '../core/daily-challenge-replay-codec';
import { createDemoTapeReader } from '../core/demo-tape-reader';
import { createStationFrameRenderer } from './station-frame-renderer';
import { t } from '../i18n';

// Top-level start-up of the game client: creates the simulation, audio, HUD, menus and input,
// defines the state machine (loading / title / play / replay / pause / upgrade / ending / failed),
// runs the frame loop and finally boots the renderer.

export const gpuFrameQueue = new GpuSubmitBacklog();
export const resolutionGovernor = new RenderScaleGovernor();
export const viewCanvas = document.getElementById('view');
export const gameSettings = loadStoredPreferences();
applyKeyBindings(gameSettings.keyBindings);
void loadKeyboardLayout();
export const launchParams = new URLSearchParams(location.search);
export const resolutionOverride = launchParams.has('fast') ? 'fast' : launchParams.has('adaptive') ? 'adaptive' : null;
// The saved resolution setting, kept aside while a ?fast / ?adaptive URL override is active.
export let savedResolutionSetting: any = resolutionOverride ? gameSettings.resolution : null;
if (resolutionOverride) {
  gameSettings.resolution = resolutionOverride;
}
export const stationAudio = createStationAudioController();
export let sessionState: string = 'loading';
export let stationRenderer: any;
export let lastFrameTime: number = 0;
export let lastIdleRenderTime: number = 0;
export let appliedPixelRatio: any;
export let idleRenderPending: boolean = false;
export let endingScreenAt: number = 0;
export let idleRenderMode: string = '';
export let resizePending: boolean = false;
export let displayReconfigurePending: boolean = false;
export const gameViewport = trackViewportSize(() => {
  resizePending = true;
  playerInput.cancelTouches();
});
export const isMobileDevice = isCoarseTouchDevice();
export const liveGame = createGameSimulation(buildStationLayout(), { seed: 973 });
// The title screen's audio listens from the renderer's title camera instead of the player's.
export const titleAudioGame = Object.create(liveGame, {
  camera: { get: () => stationRenderer?.frame?.titleView || liveGame.camera },
});
stationAudio.volume(gameSettings.volume);
stationAudio.levels(gameSettings);
export const runRecordBooks = createArcadeScoreKeeper();
export const combatHud = createCombatHudOverlay(runRecordBooks, gameViewport);
export const isSessionPlaying = (): boolean => sessionState === 'play';

/**
 * In fullscreen the browser takes Esc to leave it. Where the browser allows it (Chrome and Edge),
 * the game keeps the key so that Esc pauses; holding Esc still leaves fullscreen.
 */
async function keepEscapeInFullscreen(): Promise<void> {
  const { keyboard } = navigator as any;
  try {
    if (document.fullscreenElement) await keyboard?.lock?.(['Escape']);
    else keyboard?.unlock?.();
  } catch {
    // Refused, as in some embedded frames: Esc leaves fullscreen and the lost mouse lock pauses the game.
  }
}
document.addEventListener('fullscreenchange', keepEscapeInFullscreen);

export async function toggleFullscreen(): Promise<void> {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else if (document.fullscreenEnabled) {
      await document.documentElement.requestFullscreen();
    }
  } catch {
    menuScreens.fullError();
  }
}

export let pendingUpgradePick: number = 0;
export let activePlayback: any = null;
export let pendingDemoRequest: any = null;
export let demoExploreStart: any = null;

/** Picks card 1..n of the upgrade draft and resumes play. */
export function pickUpgradeCard(cardNumber: number): void {
  if (sessionState !== 'upgrade' || !liveGame.arcade?.draft?.hand[cardNumber - 1]) return;
  pendingUpgradePick = cardNumber;
  startOrResumePlay();
}

export const gamepadMaps = createGamepadRemapper();
export const menuScreens = createMainMenuDeck(gameSettings, {
  maps: gamepadMaps,
  rearm: () => playerInput.rearm(),
  play: startOrResumePlay,
  pick: pickUpgradeCard,
  watch: watchLastRunReplay,
  demo: startTitleDemo,
  join: joinRunningDemo,
  cancelDemo: cancelPendingDemo,
  back: leavePlayback,
  home: () => showMenuScreen('title'),
  full: toggleFullscreen,
  change: applySettingChange,
  quality: describeRenderQuality,
  books: runRecordBooks,
  testRumble: () => playerInput.testRumble(),
});
runRecordBooks.remote().then(() => menuScreens.update());
/** The mouse lock help as last shown; its key names follow the player's bindings. */
let mouseLockHelpNotice = '';

/** Explains how to look and aim while the browser refuses to lock the mouse. */
function describeMouseLockHelp(): string {
  const hints: [string, string][] = [
    [keyGroupLabel(LOOK_KEY_ACTIONS), t('Look')],
    [actionKeyLabel('aim'), t('Aim down sights')],
    [actionKeyLabel('lock'), t('Retry mouse lock')],
  ];
  return hints
    .filter(([key]) => key !== NO_KEY_LABEL)
    .map(([key, action]) => key + '   ' + action)
    .join('    /    ');
}
export let mouseLockHelpShown: boolean = false;
export let soundGesturePending: boolean = false;
export const SOUND_GESTURE_NOTICE = t('Click or press {key} for sound', { key: 'Enter' });

/** Uses a trusted input event to unlock audio after the "press for sound" notice was shown. */
export function handleSoundGesture(event: any): boolean {
  if (
    !soundGesturePending ||
    (!isSessionPlaying() && !activePlayback) ||
    !event.isTrusted ||
    (navigator as any).userActivation?.isActive === false ||
    event.repeat
  ) {
    return false;
  }
  soundGesturePending = false;
  combatHud.dismiss(SOUND_GESTURE_NOTICE);
  stationAudio.unlock();
  return true;
}

/** Tries to unlock audio; a gamepad-only start cannot, so the player is asked for a click or key. */
export function unlockAudioOrPrompt(): void {
  const unlocking = stationAudio.unlock();
  if (
    soundGesturePending ||
    !playerInput.gamepad ||
    !gameSettings.volume ||
    (navigator as any).userActivation?.hasBeenActive !== false
  ) {
    return;
  }
  soundGesturePending = true;
  combatHud.tell(SOUND_GESTURE_NOTICE, liveGame.time, 5);
  unlocking.then((unlocked: any) => {
    if (unlocked) {
      soundGesturePending = false;
      combatHud.dismiss(SOUND_GESTURE_NOTICE);
    }
  });
}

export const playerInput = createGameInput(
  viewCanvas as HTMLCanvasElement,
  {
    touch: { game: liveGame, viewport: gameViewport, mobile: isMobileDevice, preview: launchParams.has('touch') },
    maps: gamepadMaps,
    padSetup: menuScreens.padSetup,
    padList: menuScreens.padList,
    padStatus: menuScreens.padStatus,
    padSample: menuScreens.padSample,
    soundGesture: handleSoundGesture,
    active: isSessionPlaying,
    pause: () => showMenuScreen('pause'),
    menuKey: menuScreens.key,
    debug: combatHud.debug,
    hud: combatHud.toggle,
    full: toggleFullscreen,
    padKey: menuScreens.padKey,
    aimGain: (deltaX: any, deltaY: any, device: any) =>
      computeAimSlowdownGain(liveGame, stationRenderer?.objects.models, deltaX, deltaY, device),
    device(device: any) {
      menuScreens.device(device);
      combatHud.device(device);
      if (device) {
        combatHud.dismiss(mouseLockHelpNotice);
      } else {
        soundGesturePending = false;
        combatHud.dismiss(SOUND_GESTURE_NOTICE);
      }
    },
    lock(locked: any, userRequested: any) {
      if (locked) {
        combatHud.dismiss(mouseLockHelpNotice);
        mouseLockHelpShown = false;
      } else if (userRequested || !mouseLockHelpShown) {
        mouseLockHelpNotice = describeMouseLockHelp();
        combatHud.tell(mouseLockHelpNotice, liveGame.time, 3.8);
        mouseLockHelpShown = true;
      }
    },
  },
  gameSettings,
);

/** Fatal error: stops everything and shows the failure screen. */
export function failSession(error: any): void {
  if (sessionState === 'failed') return;
  cancelPendingDemo();
  console.error(error);
  activePlayback = null;
  sessionState = 'failed';
  playerInput.release();
  combatHud.hide();
  stationAudio.reset();
  menuScreens.show('failed', liveGame, String(error?.message || error));
}

/** The lighting tier as it reads in the render quality line, in the order of RENDER_QUALITY_TIERS. */
const LIGHTING_TIER_LABELS = [t('Performance lighting'), t('Low lighting'), t('Balanced lighting'), t('Cinematic lighting')];

/** One-line description of the current render quality for the settings menu. */
export function describeRenderQuality(): string {
  if (!stationRenderer?.size) return t('Starting WebGPU…');
  const { width, height, outWidth, outHeight } = stationRenderer.size;
  return (
    t('{width} × {height} rendered', { width, height }) +
    '   /   ' +
    t('{width} × {height} output', { width: outWidth, height: outHeight }) +
    '   /   ' +
    LIGHTING_TIER_LABELS[stationRenderer.size.lighting] +
    '   /   ' +
    (gameSettings.hdr ? t('HDR active') : gameSettings.display === 'extended' ? t('SDR fallback') : 'SDR')
  );
}

/** Applies the resolution governor's current scale and lighting tier to the renderer. */
export function applyGovernedResolution(): void {
  const { width, height, scale, pressure } = resolutionGovernor;
  const lightingTier = selectQualityTierIndex(
    resolutionGovernor.mode,
    gameSettings.lighting,
    scale,
    isMobileDevice && resolutionGovernor.mode === 'adaptive' ? Math.max(1, pressure) : pressure,
  );
  stationRenderer.resize(width, height, scale, gameSettings.detail, lightingTier);
}

/** Recomputes the render size from the viewport, device pixel ratio and settings. */
export function reconfigureRenderSize(): void {
  if (!stationRenderer) return;
  if (displayReconfigurePending) {
    applyHdrDisplayPreference(gameSettings, stationRenderer.target);
  }
  displayReconfigurePending = resizePending = false;
  appliedPixelRatio = devicePixelRatio;
  const [renderWidth, renderHeight, renderScale, detail] = chooseCanvasResolution(
    gameSettings,
    gameViewport.width,
    gameViewport.height,
    appliedPixelRatio,
    isMobileDevice,
  );
  const resolutionMode = isMobileDevice && gameSettings.resolution === 'auto' ? 'adaptive' : gameSettings.resolution;
  resolutionGovernor.configure(resolutionMode, renderWidth, renderHeight, renderScale, isMobileDevice);
  gameSettings.detail = detail;
  applyGovernedResolution();
  idleRenderPending = true;
}

/** Reacts to a changed setting (or 'all'); `save` persists the settings first. */
export function applySettingChange(setting: string, save: boolean = true): void {
  if (save) {
    if (setting === 'resolution' || gameSettings.resolution !== resolutionOverride) {
      savedResolutionSetting = null;
    }
    saveStoredPreferences(savedResolutionSetting === null ? gameSettings : { ...gameSettings, resolution: savedResolutionSetting });
  }
  stationAudio.volume(gameSettings.volume);
  stationAudio.levels(gameSettings);
  const { motion, fov, autoReload } = gameSettings;
  Object.assign(liveGame.options, { motion: motion, autoReload: autoReload, fov: fov });
  if (!stationRenderer) return;
  if (setting === 'display' || setting === 'all') {
    displayReconfigurePending = true;
  }
  const dynamicResolution = gameSettings.resolution === 'auto' || gameSettings.resolution === 'adaptive';
  if (setting === 'resolution' || setting === 'lighting' || displayReconfigurePending || (setting === 'lens' && dynamicResolution)) {
    resizePending = true;
  }
  if (setting === 'all') {
    reconfigureRenderSize();
  }
  if (setting === 'temporal') {
    stationRenderer.frame.history = false;
  }
  if (sessionState !== 'play') {
    idleRenderPending = true;
  }
}

/** Leaves play for a menu screen ('title', 'pause', 'upgrade', 'dead', 'won'). */
export function showMenuScreen(screen: string): void {
  cancelPendingDemo();
  sessionState = screen;
  playerInput.release();
  combatHud.hide();
  if (sessionState === 'title') {
    demoExploreStart = null;
    liveGame.reset({ mode: 'story' });
    runRecordBooks.begin(liveGame);
    stationAudio.reset();
    stationRenderer.reset();
    lastIdleRenderTime = 0;
    idleRenderMode = 'title';
  }
  menuScreens.show(screen, liveGame);
  stationAudio.update(0, liveGame, sessionState);
}

/** Starts a new run of the given mode (or 'retry'), or resumes the current one when no mode is given. */
export function startOrResumePlay(mode?: any): void {
  if (sessionState === 'loading' || sessionState === 'failed') return;
  cancelPendingDemo();
  if (mode) {
    const { motion, autoReload, fov, difficulty } = gameSettings;
    pendingUpgradePick = 0;
    if (mode === 'retry') {
      mode = liveGame.options.blackout
        ? 'blackout'
        : liveGame.options.train
          ? 'train'
          : liveGame.options.firstService
            ? 'opening'
            : liveGame.options.day
              ? 'daily'
              : liveGame.options.mode;
    }
    const blackout = mode === 'blackout';
    const train = mode === 'train' || blackout;
    const opening = mode === 'opening';
    const day = mode === 'daily' ? formatUtcDay() : null;
    const simulationMode = train || opening || day ? 'arcade' : mode;
    liveGame.reset({
      mode: simulationMode,
      train: train,
      blackout: blackout,
      firstService: opening,
      day: day,
      seed: 973,
      difficulty: opening ? 'normal' : difficulty,
      motion: motion,
      autoReload: autoReload,
      fov: fov,
    });
    if (simulationMode === 'explore' && demoExploreStart) {
      liveGame.teleport(demoExploreStart);
    }
    runRecordBooks.begin(liveGame);
    stationRenderer.reset();
    stationAudio.reset();
    combatHud.init();
  } else {
    stationRenderer.frame.history = false;
    liveGame.events = [];
  }
  sessionState = 'play';
  idleRenderMode = 'play';
  menuScreens.show('play', liveGame);
  playerInput.clear();
  playerInput.lock();
  unlockAudioOrPrompt();
  combatHud.update(liveGame, gameSettings);
  lastFrameTime = performance.now();
  lastIdleRenderTime = lastFrameTime;
  endingScreenAt = 0;
}

/** Watches the replay of the run that just ended. */
export function watchLastRunReplay(): void {
  if (sessionState !== 'dead' && sessionState !== 'won') return;
  const recording = runRecordBooks.playback();
  if (recording) {
    beginPlayback(createGameSimulation(liveGame.world, recording.options, stationRenderer.objects.trace), recording.reader, false);
  }
}

/** Cancels a title-screen demo that is still loading. */
export function cancelPendingDemo(): void {
  if (pendingDemoRequest) {
    pendingDemoRequest = null;
    menuScreens.demoStatus('clear');
  }
}

/** Loads and plays one of the recorded demos from the title screen. */
export async function startTitleDemo(demoName: string): Promise<void> {
  if (sessionState !== 'title' || pendingDemoRequest) return;
  const request = (pendingDemoRequest = {});
  const { motion, autoReload, fov } = gameSettings;
  stationAudio.unlock();
  menuScreens.demoStatus('loading', demoName);
  let reader: any;
  try {
    const demoReader = createDemoTapeReader;
    if (pendingDemoRequest !== request) return;
    reader = await demoReader(runRecordBooks.add, motion, demoName);
  } catch (error) {
    if (pendingDemoRequest === request) {
      pendingDemoRequest = null;
      menuScreens.demoStatus('failed', demoName);
      console.warn('Could not load ' + demoName + ' playback', error);
    }
    return;
  }
  if (pendingDemoRequest !== request || sessionState !== 'title') return;
  cancelPendingDemo();
  pendingUpgradePick = 0;
  const firstService = demoName === 'arrival' || demoName === 'handling';
  demoExploreStart = reader.exploreStart;
  liveGame.reset({
    mode: demoExploreStart ? 'explore' : 'arcade',
    train: !demoExploreStart && !firstService,
    blackout: demoName === 'blackout',
    firstService: firstService,
    seed: 973,
    difficulty: 'normal',
    motion: motion,
    fov: fov,
    autoReload: autoReload,
  });
  if (demoExploreStart) {
    liveGame.teleport(demoExploreStart);
  }
  runRecordBooks.begin(liveGame);
  beginPlayback(liveGame, reader, true);
}

/** Takes over from a running demo and starts playing from its current state. */
export function joinRunningDemo(): void {
  if (!activePlayback?.demo || !activePlayback.reader.canJoin) return;
  activePlayback = null;
  menuScreens.playback(false);
  startOrResumePlay();
}

/** Starts playing back a recording on the given simulation instance. */
export function beginPlayback(game: any, reader: any, isDemo: boolean): void {
  playerInput.release();
  stationRenderer.reset();
  activePlayback = { game: game, reader: reader, demo: isDemo, returnAt: Infinity };
  sessionState = 'replay';
  menuScreens.playback(true, isDemo);
  menuScreens.position(reader);
  stationAudio.reset();
  combatHud.init();
  unlockAudioOrPrompt();
  combatHud.update(game, gameSettings);
  lastFrameTime = performance.now();
}

/** Leaves playback: demos return to the title, replays to the end-of-run screen. */
export function leavePlayback(): void {
  if (sessionState === 'replay') {
    if (activePlayback.demo) {
      activePlayback = null;
      showMenuScreen('title');
      return;
    }
    sessionState = liveGame.hud.phase;
    activePlayback = null;
    stationRenderer.reset();
    idleRenderPending = true;
    stationAudio.reset(sessionState);
    combatHud.hide();
    menuScreens.playback(false);
  }
}

/** The frame loop. */
export function runSessionFrame(now: number): void {
  try {
    if (sessionState === 'failed') return;
    playerInput.poll(now);
    if ((isSessionPlaying() || activePlayback) && gpuFrameQueue.full) {
      requestAnimationFrame(runSessionFrame);
      return;
    }
    const frameSeconds = Math.max(0.001, Math.min(0.075, (now - lastFrameTime) / 1e3));
    lastFrameTime = now;
    if (!gpuFrameQueue.full && (resizePending || appliedPixelRatio !== devicePixelRatio)) {
      reconfigureRenderSize();
      menuScreens.update();
    }
    if (activePlayback?.reader.done) {
      if (now >= activePlayback.returnAt) {
        leavePlayback();
      }
    } else if (isSessionPlaying() || activePlayback) {
      const game = activePlayback?.game || liveGame;
      const stepSeconds = activePlayback ? activePlayback.reader.advance(game, frameSeconds) : frameSeconds;
      if (!stepSeconds) {
        requestAnimationFrame(runSessionFrame);
        return;
      }
      const gpuTimer = stationRenderer.gpu.timer;
      if (resolutionGovernor.sample(now, gpuTimer.enabled ? gpuTimer.result : gpuFrameQueue.fallback)) {
        applyGovernedResolution();
      }
      gpuTimer.period = resolutionGovernor.interval(now, stepSeconds);
      if (activePlayback) {
        menuScreens.position(activePlayback.reader);
      } else {
        const input = playerInput.read(frameSeconds, liveGame.weapon.ads, liveGame.arsenal, liveGame.hud.prompt);
        if (pendingUpgradePick) {
          input.pick = pendingUpgradePick;
          pendingUpgradePick = 0;
        }
        runRecordBooks.add(frameSeconds, input, liveGame.options);
        liveGame.step(frameSeconds, input);
        playerInput.updateTouch();
        playerInput.feedback(liveGame.events);
      }
      combatHud.update(game, gameSettings);
      stationAudio.update(stepSeconds, game, 'play');
      stationRenderer.render(game, stepSeconds, gameSettings, 'play');
      gpuFrameQueue.submit(stationRenderer.gpu.q, failSession, resolutionGovernor.active && !gpuTimer.enabled, gpuTimer.period);
      const phase = game.hud.phase;
      if (activePlayback) {
        if (activePlayback.reader.done) {
          activePlayback.returnAt = now + (phase === 'dead' ? 475 : 335);
          stationAudio.update(0, game, phase === 'wave' || phase === 'explore' ? 'pause' : phase);
        }
      } else if (phase === 'break' && liveGame.arcade?.draft && !liveGame.edge.pick) {
        showMenuScreen('upgrade');
      } else if (phase === 'dead' || phase === 'won') {
        runRecordBooks.finish(liveGame);
        sessionState = 'ending';
        playerInput.release();
        combatHud.hide();
        stationAudio.update(0, liveGame, phase);
        endingScreenAt = now + (phase === 'dead' ? 475 : 335);
      }
    } else if (sessionState === 'ending') {
      if (now >= endingScreenAt) {
        showMenuScreen(liveGame.hud.phase);
      }
    } else {
      const sinceLastRender = now - lastIdleRenderTime;
      if (
        !gpuFrameQueue.full &&
        (idleRenderPending || (sessionState === 'title' && !document.hidden && document.hasFocus() && sinceLastRender >= 30))
      ) {
        const titleSeconds = sessionState === 'title' ? Math.min(0.057, sinceLastRender * 0.001) : 0;
        if (sessionState !== 'title') {
          liveGame.events = [];
        }
        const gpuTimer = stationRenderer.gpu.timer;
        const probing = sessionState === 'title' && resolutionGovernor.active && resolutionGovernor.scale === resolutionGovernor.ceiling;
        if (probing && resolutionGovernor.sample(now, gpuTimer.enabled ? gpuTimer.result : gpuFrameQueue.fallback)) {
          applyGovernedResolution();
          menuScreens.update();
        }
        gpuTimer.period = probing && resolutionGovernor.samples.length < 5 ? 3 : 13;
        stationRenderer.render(liveGame, titleSeconds, gameSettings, idleRenderMode);
        gpuFrameQueue.submit(stationRenderer.gpu.q, failSession, probing && !gpuTimer.enabled, gpuTimer.period);
        lastIdleRenderTime = now;
        idleRenderPending = false;
      }
      stationAudio.update(frameSeconds, sessionState === 'title' ? titleAudioGame : liveGame, sessionState);
    }
    combatHud.measure(now, stationRenderer.stats);
    requestAnimationFrame(runSessionFrame);
  } catch (error) {
    failSession(error);
  }
}

menuScreens.show('loading', liveGame);
try {
  stationRenderer = await createStationFrameRenderer(viewCanvas, menuScreens.progress, failSession, gameSettings.resolution);
  if (sessionState !== 'failed') {
    stationAudio.setMarks(stationRenderer.scene.marks);
    stationRenderer.effects.spark = stationAudio.spark;
    stationRenderer.effects.fixture = stationAudio.fixture;
    liveGame.setRaycast(stationRenderer.objects.trace);
    applySettingChange('all', false);
    menuScreens.progress(1);
    stationRenderer.render(liveGame, 0.016, gameSettings, 'title');
    await stationRenderer.gpu.q.onSubmittedWorkDone();
    if (sessionState !== 'failed') {
      document.body.classList.remove('boot');
      showMenuScreen('title');
      lastFrameTime = performance.now();
      requestAnimationFrame(runSessionFrame);
    }
  }
} catch (error) {
  failSession(error);
}
