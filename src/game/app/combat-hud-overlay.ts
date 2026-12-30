import { RENDER_QUALITY_TIERS } from './render-quality-governor';
import { createArcadeScoreHud, projectSlopeToHudOffsetX } from './arcade-score-hud';
import { WEAPON_HUD_TITLES, cacheHudText, createStationSignalsHud, formatKillCount } from './station-signals-hud';
import { type KeyAction, actionKeyLabel, onControlLabelsChange } from './key-bindings';
import { padButtonLabels } from './pad-button-labels';
import { t, tn, tx } from '../i18n';

/** Turns presented frames into a frames-per-second reading roughly every 0.8 s. */
export class FrameRateSampler {
  declare last: any;
  declare count: number;
  declare start: any;
  declare stamp: any;

  reset(): void {
    this.last = null;
    this.count = 0;
    this.start = null;
    this.stamp = null;
  }

  /** Counts a frame when the renderer stats object changed; returns FPS once a window completes. */
  sample(now: number, stats: any): number | undefined {
    if (!stats?.size || this.last === stats) return;
    this.last = stats;
    if (this.start == null || now <= this.stamp || now - this.stamp > 1500) {
      this.start = this.stamp = now;
      this.count = 0;
      return;
    }
    this.stamp = now;
    this.count++;
    if (now - this.start < 800) return;
    const framesPerSecond = Math.round((1e3 * this.count) / (now - this.start));
    this.start = now;
    this.count = 0;
    return framesPerSecond;
  }
}

/** Text of the debug performance read-out (short form on narrow screens). */
export function formatPerformanceReadout(framesPerSecond: number, { size, gpu, format }: any, compact: boolean): string {
  const lightingName = RENDER_QUALITY_TIERS[size.lighting]?.name;
  const renderSize = size.width + '×' + size.height;
  const outputSize = size.outWidth + '×' + size.outHeight;
  const gpuTime = gpu?.total ? gpu.total.toFixed(1) + ' ms' : null;
  const range = format === 'rgba16float' ? 'HDR' : 'SDR';
  return compact
    ? [framesPerSecond + ' FPS', renderSize, lightingName, gpuTime].filter(Boolean).join(' · ')
    : [framesPerSecond + ' FPS', gpuTime && 'GPU ' + gpuTime, renderSize + ' → ' + outputSize, lightingName, range]
        .filter(Boolean)
        .join('  ·  ');
}

export const padHudTwoDigits = (value: number): string => String(value).padStart(2, '0');

export const formatRecordingClock = (seconds: number): string =>
  padHudTwoDigits(Math.floor(seconds / 3600)) +
  ':' +
  padHudTwoDigits(Math.floor(seconds / 60) % 60) +
  ':' +
  padHudTwoDigits(Math.floor(seconds) % 60);

/** Interaction prompts: [key action, pad button, label]. */
export const INTERACTION_PROMPTS: Record<string, [KeyAction, string, string]> = {
  ammo: ['use', 'x', t('Take ammo and a flare')],
  health: ['use', 'x', t('First aid')],
  extract: ['use', 'x', t('Extract')],
  mantle: ['jump', 'a', t('Climb')],
  empty: ['reload', 'x', t('Reload')],
};

/** Texts the HUD shows every frame, translated once per value. */
const formatWaveNumber = cacheHudText((wave) => t('Wave {wave}', { wave: padHudTwoDigits(wave) }));
const formatBreakCountdown = cacheHudText((seconds) => t('{seconds} s', { seconds: padHudTwoDigits(seconds) }));
const formatFlareCooldown = cacheHudText((seconds) => t('{seconds} s', { seconds: seconds }));
const formatEnemiesLeft = cacheHudText((count) => tn('{count} left', '{count} left', count));
const formatTunnelDistance = cacheHudText((metres) => t('North tunnel   {distance} m', { distance: metres }));

export const setHudText = (element: any, text: any): void => {
  if (element.textContent !== String(text)) {
    element.textContent = text;
  }
};

/**
 * Builds the in-game HUD (vitals, weapon, prompts, reticle, hit marker, damage direction,
 * waypoint) plus the FPS read-out, and returns the functions the game loop drives it with.
 */
export function createCombatHudOverlay(books: any, viewport: any) {
  const hud = document.createElement('div');
  hud.id = 'hud';
  hud.hidden = true;
  hud.innerHTML = `
    <div id="rec"><i></i> REC <span id="elapsed"></span></div>
    <div id="wave"><span id="phase"></span><span id="remaining"></span></div>
    <div id="vitals">
      <div id="line"><b id="cross"></b><span id="health"></span><div class="meters"><i id="life"></i><i id="stamina"></i></div></div>
      <div id="equipment"><kbd></kbd><b id="fuses"></b> <span id="flare"></span></div>
    </div>
    <div id="arms"><div id="weapon"></div><div id="magazine"><b id="ammo"></b><span id="reserve"></span></div><i id="rounds"></i></div>
    <div id="prompt"><kbd id="use"></kbd><span id="context"></span></div>
    <div id="notice"></div>
    <div id="aim">
      <svg id="reticle" viewBox="-16 -16 32 32"><path/><circle r="1.32" fill="currentColor" stroke="none"/></svg>
      <svg id="marker" viewBox="-20 -20 40 40"><path d="M-12 -12l7 7M5 5l7 7M12 -12l-7 7M-5 5l-7 7"/><path id="crown" d="M-6 -15L0 -19L6 -15"/></svg>
    </div>
    <div id="wound"><svg viewBox="-40 -40 80 80"><path d="M-17 -31Q0 -41 17 -31Q0 -36 -17 -31" fill="#fd4229"/></svg></div>
    <div id="waypoint"><svg viewBox="0 0 26 26"><path d="M13 1L23 24L13 19L3 24Z" fill="currentColor"/></svg><span></span></div>`;
  const fpsReadout = document.createElement('div');
  fpsReadout.id = 'fps';
  fpsReadout.hidden = true;
  (document.body as any).append(hud, fpsReadout);
  const byId: Record<string, any> = Object.fromEntries(
    [...hud.querySelectorAll('[id]')].map((element) => [element.id, element]),
  );
  const scorePanel = createArcadeScoreHud(hud, books, viewport);
  const signals = createStationSignalsHud(hud);
  let hudStyle: any;
  let visible = true;
  let shownPrompt: string | null = '';
  let lastHit: any = null;
  let noticeText = '';
  let noticeUntil = 0;
  let appliedStyle = '';
  const fpsSampler = new FrameRateSampler();
  let padLabels: any = null;
  let usingTouch = false;
  let reticleGap = 0;
  let shownWave = -1;
  let shownWaves = -1;
  let waveProgress = '';
  const emptyHint = (): string =>
    usingTouch
      ? t('Swap weapons or tap Supply at an amber crate')
      : t('Empty  ·  {switchKey} Switch  ·  {useKey} at amber crate', {
          switchKey: padLabels?.y || actionKeyLabel('swap'),
          useKey: padLabels?.x || actionKeyLabel('use'),
        });

  /** The empty-magazine hint as last shown, to update it when its key names change. */
  let shownEmptyHint = '';
  let currentDevice: any = '';

  function setDevice(device: any): void {
    currentDevice = device;
    padLabels = padButtonLabels(device);
    usingTouch = device === 'touch';
    if (noticeText && noticeText === shownEmptyHint) noticeText = shownEmptyHint = emptyHint();
    shownPrompt = null;
    setHudText(byId.equipment.firstElementChild, padLabels?.lb || actionKeyLabel('flare'));
    setHudText(hud.querySelector('#pot kbd'), padLabels?.rb || actionKeyLabel('bank'));
    signals.device(padLabels, usingTouch);
  }
  setDevice(currentDevice);
  onControlLabelsChange(() => setDevice(currentDevice));

  function init(): void {
    scorePanel.reset();
    signals.reset();
    noticeUntil = 0;
    noticeText = '';
    lastHit = null;
    shownPrompt = '';
    byId.prompt.hidden = true;
    byId.marker.style.display = 'none';
    visible = hudStyle !== 'off';
  }

  function tell(text: string, time: number, duration: number = 2.15): void {
    noticeText = text;
    noticeUntil = time + duration;
  }

  function update(game: any, settings: any): void {
    const state = game.hud;
    const weapon = game.weapon;
    const time = game.time;
    if (hudStyle !== settings.hud) {
      hudStyle = settings.hud;
      visible = hudStyle !== 'off';
    }
    hud.hidden = !visible;
    if (!visible) return;
    const style = hudStyle === 'off' ? 'full' : hudStyle;
    const full = style === 'full';
    scorePanel.update(game, settings);
    signals.update(game, settings);
    if (style !== appliedStyle) {
      appliedStyle = style;
      hud.dataset.style = appliedStyle;
    }
    for (const event of game.events) {
      if (event.type === 'supply') {
        tell(event.kind === 'ammo' ? t('Ammo and flares replenished') : t('Health restored'), time);
      }
      if (event.type === 'throw' && state.mode === 'arcade' && state.wave === 1) {
        tell(t('Lure the pack. Shoot the flare.'), time, 2.41);
      }
      if (event.type === 'extract') {
        tell(t('Reach the north tunnel'), time, 3.8);
      }
      if (event.type === 'wave' && state.mode !== 'arcade') {
        tell(formatWaveNumber(state.wave), time, 1.67);
      }
      if (event.type === 'dry' && state.reserve === 0) {
        shownEmptyHint = emptyHint();
        tell(shownEmptyHint, time, 2.2);
      }
      if (event.type === 'hit') {
        lastHit = event;
      }
    }
    if (full) {
      setHudText(byId.elapsed, formatRecordingClock(time));
      const phase = state.phase;
      const lastTrainWave = phase === 'wave' && game.line.last;
      if (state.waves && (state.wave !== shownWave || state.waves !== shownWaves)) {
        shownWave = state.wave;
        shownWaves = state.waves;
        waveProgress = t('Wave {wave} / {total}', {
          wave: padHudTwoDigits(state.wave),
          total: padHudTwoDigits(state.waves),
        });
      }
      const phaseLabel = lastTrainWave
        ? game.options.blackout
          ? tx('HUD phase', 'Blackout')
          : tx('HUD phase', 'Last Train')
        : phase === 'break'
          ? tx('HUD phase', 'Next wave')
          : phase === 'explore'
            ? tx('HUD phase', 'Explore')
            : phase === 'extract'
              ? tx('HUD phase', 'Extract')
              : state.waves
                ? waveProgress
                : formatWaveNumber(state.wave);
      setHudText(byId.phase, phaseLabel);
      setHudText(
        byId.remaining,
        lastTrainWave
          ? game.line.assault
            ? formatKillCount(game.arcade.trainKills)
            : formatWaveNumber(state.wave)
          : phase === 'break'
            ? formatBreakCountdown(Math.ceil(state.countdown))
            : phase === 'wave'
              ? formatEnemiesLeft(state.remaining)
              : '',
      );
      byId.remaining.hidden = !byId.remaining.textContent;
    }
    setHudText(byId.health, state.health);
    byId.vitals.classList.toggle('low', state.health <= 33);
    byId.life.style.setProperty('--value', state.health + '%');
    byId.stamina.style.setProperty('--value', state.stamina * 100 + '%');
    byId.stamina.style.opacity = state.stamina >= 1 ? 0 : 1;
    byId.equipment.classList.toggle('empty', state.flares === 0);
    byId.fuses.dataset.count = state.flares;
    setHudText(byId.flare, state.flareCooldown > 0 ? formatFlareCooldown(Math.ceil(state.flareCooldown)) : t('FLARE'));
    const unlimitedAmmo = game.arsenal.unlimited;
    setHudText(byId.ammo, unlimitedAmmo ? '∞' : padHudTwoDigits(state.ammo));
    byId.reserve.hidden = unlimitedAmmo;
    setHudText(byId.reserve, padHudTwoDigits(state.reserve));
    setHudText(byId.weapon, WEAPON_HUD_TITLES[weapon.weapon]);
    byId.arms.classList.toggle('unlimited', unlimitedAmmo);
    byId.arms.classList.toggle('low', !unlimitedAmmo && state.ammo <= Math.ceil(state.capacity * 0.18));
    byId.rounds.style.setProperty('--value', unlimitedAmmo ? '100%' : (100 * state.ammo) / state.capacity + '%');
    byId.rounds.style.setProperty('--step', 100 / state.capacity + '%');
    const actionPrompt =
      state.prompt || (!unlimitedAmmo && !state.ammo && state.reserve && !state.reload ? 'empty' : '');
    const promptKey = actionPrompt || (state.reload ? 'reload' : '');
    if (promptKey !== shownPrompt) {
      shownPrompt = promptKey;
      byId.prompt.hidden = !promptKey;
      byId.use.hidden = !actionPrompt;
      const interaction = INTERACTION_PROMPTS[actionPrompt];
      setHudText(byId.use, interaction ? (padLabels ? padLabels[interaction[1]] : actionKeyLabel(interaction[0])) : '');
      setHudText(byId.context, interaction?.[2] || t('Reloading'));
    }
    byId.notice.hidden = time > noticeUntil || !noticeText;
    if (!byId.notice.hidden) {
      setHudText(byId.notice, noticeText);
    }
    const weaponBusy =
      weapon.ads > 0.41 ||
      weapon.sprint > 0.4 ||
      weapon.raise > 0.53 ||
      weapon.melee > 0.05 ||
      weapon.reload > 0 ||
      weapon.swap > 0.11 ||
      weapon.throw > 0.04;
    const hideReticle = weaponBusy || !full;
    byId.reticle.style.display = hideReticle ? 'none' : '';
    if (!weaponBusy && full) {
      const spreadPixels = projectSlopeToHudOffsetX(
        weapon.spread,
        game.camera.fov,
        settings.distortion,
        weapon.ads,
        viewport?.width || innerWidth,
        viewport?.height || innerHeight,
      );
      const gap = Math.max(4.5, Math.round(spreadPixels * 2) * 0.5);
      if (gap !== reticleGap) {
        reticleGap = gap;
        byId.reticle.firstElementChild.setAttribute('d', `M${-gap} 0h-4M${gap} 0h4M0 ${-gap}v-4M0 ${gap}v4`);
      }
    }
    const hitShown = settings.markers && state.hit > 0.002 && lastHit;
    byId.marker.style.display = hitShown ? '' : 'none';
    if (hitShown) {
      byId.marker.style.color = state.hitKill
        ? state.hitHead && state.mode === 'arcade'
          ? '#ffdf4c'
          : '#ff3e24'
        : lastHit.armor === 'broken'
          ? '#ffad4d'
          : lastHit.armor === 'blocked'
            ? '#8cdcfa'
            : '#fff9e6';
      byId.crown.style.display = state.hitHead ? '' : 'none';
      byId.marker.style.setProperty('--factor', (0.76 + state.hit * state.hit * 0.61) * (state.hitKill ? 1.31 : 1));
      byId.marker.style.opacity = Math.min(1, state.hit * 2.7);
      byId.marker.style.strokeWidth = (state.hitKill ? 2.45 : 1.9) + 'px';
    }
    byId.wound.hidden = state.damage < 0.02;
    if (!byId.wound.hidden) {
      byId.wound.style.transform = 'translate(-50%,-50%) rotate(' + state.damageAngle + 'rad)';
      byId.wound.style.opacity = Math.min(1, state.damage * 1.3);
    }
    byId.waypoint.hidden = !state.target;
    if (state.target) {
      const camera = game.camera;
      const deltaX = state.target.x - camera.x;
      const deltaZ = state.target.z - camera.z;
      byId.waypoint.firstElementChild.style.transform =
        'rotate(' + (Math.atan2(deltaX, -deltaZ) + camera.yaw) + 'rad)';
      setHudText(byId.waypoint.lastElementChild, formatTunnelDistance(Math.ceil(Math.hypot(deltaX, deltaZ))));
    }
  }

  function measure(now: number, stats: any): void {
    if (fpsReadout.hidden) return;
    const framesPerSecond = fpsSampler.sample(now, stats);
    if (framesPerSecond !== undefined) {
      setHudText(fpsReadout, formatPerformanceReadout(framesPerSecond, stats, innerWidth < 620));
    }
  }

  function dismiss(text: string): void {
    if (noticeText === text) {
      noticeText = '';
      noticeUntil = 0;
      byId.notice.hidden = true;
    }
  }

  return {
    init: init,
    tell: tell,
    dismiss: dismiss,
    device: setDevice,
    update: update,
    measure: measure,
    hide() {
      hud.hidden = true;
    },
    toggle() {
      visible = !visible;
    },
    debug() {
      fpsReadout.hidden = !fpsReadout.hidden;
      fpsSampler.reset();
      fpsReadout.textContent = t('Measuring…');
    },
  };
}
