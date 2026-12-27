import { Euler, Object3D, Vector3 } from 'three';
import { getViewmodelFieldOfView, poseWeaponViewmodel } from '../core/weapon-viewmodel-pose';
import { scoreLabelText } from '../core/arcade-perks-combo-scoring';
import { formatNumber, t, tn, tx } from '../i18n';

/** True for practice runs (training or first-service), which do not count towards bests. */
export const isPracticeRun = (run: any): boolean => !!(run.options?.train || run.options?.firstService);
export const padTwoDigits = (value: number | string): string => String(value).padStart(2, '0');
export const clampUnitArcadeScore = (value: number, min: number = 0, max: number = 1): number =>
  Math.min(max, Math.max(min, value));
/** Sets an element's text only when it actually changed. */
export const setTextIfChanged = (node: any, text: any): void => {
  if (node.textContent !== String(text)) node.textContent = text;
};
export const formatScoreNumber = (value: number): string => formatNumber(value);
export const setStyleProperty = (node: HTMLElement, property: string, value: any): void =>
  node.style.setProperty(property, value);
export const buildIconSvg = (pathData: string): string =>
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="' +
  pathData +
  '"/></svg>';
export const TROPHY_ICON_SVG = buildIconSvg(
  'M5 2h14v2h4v3c0 3-2.8 6.1-6.1 6.3a7 7 0 0 1-3.4 2.5V19H17v1h2v2H5v-2h2v-1h3.5v-3.2a7 7 0 0 1-3.4-2.5C3.9 13.1 1 10 1 7V4h4zm0 4H3v1q.3 2.9 3 3.9Q5 8 5 6zm14 0q0 2-1 4.9 2.8-1 3-3.9V6z',
);
export const SKULL_ICON_SVG = buildIconSvg(
  'M9 2h6l6 4v9l-4 2v5h-2v-3h-2v3h-2v-3H9v3H7v-5l-4-2V6zm-3 7 5 1v3H7l-1-1zm12 0-5 1v3h4l1-1zm-6 4-2 4h4z',
);
export const SPARK_ICON_SVG = buildIconSvg('M12 0l2 9 10 3-10 2-2 10-2-10-10-2 10-3z');
export const hudProjectionScratch = new Vector3();
export const hudCameraEulerScratch = new Euler();
/** Seconds a score payout stays on screen. */
export const PAYOUT_LIFETIME_SECONDS = 0.94;

/** Projects a world position to a screen offset from the centre, including lens distortion. */
export function projectWorldToHudOffset(
  worldPosition: any,
  camera: any,
  distortion: number | undefined,
  ads: number | undefined,
  width: number,
  height: number,
): number[] {
  if (!worldPosition || !(width > 0 && height > 0)) return [0, 0];
  hudProjectionScratch
    .copy(worldPosition)
    .sub(camera)
    .applyEuler(hudCameraEulerScratch.set(-camera.pitch, -camera.yaw, -(camera.roll || 0), 'ZXY'));
  const scale = (0.5 * height) / Math.max(0.031, -hudProjectionScratch.z) / Math.tan((camera.fov * Math.PI) / 360);
  const screenX = hudProjectionScratch.x * scale;
  const screenY = -hudProjectionScratch.y * scale;
  return !Number.isFinite(screenX) || !Number.isFinite(screenY)
    ? [0, 0]
    : applyLensDistortionToHudOffset(screenX, screenY, distortion, ads, width, height);
}

/** Horizontal screen offset of a view-space slope, including lens distortion. */
export function projectSlopeToHudOffsetX(
  slope: number,
  fov: number,
  distortion: number | undefined,
  ads: number | undefined,
  width: number,
  height: number,
): number {
  const screenX = (slope * 0.5 * height) / Math.tan((fov * Math.PI) / 360);
  return applyLensDistortionToHudOffset(screenX, 0, distortion, ads, width, height)[0];
}

/** Applies the renderer's lens distortion to a screen offset (Newton solve for the radial scale). */
export function applyLensDistortionToHudOffset(
  screenX: number,
  screenY: number,
  distortion: number | undefined,
  ads: number | undefined,
  width: number,
  height: number,
): number[] {
  const edgeRatio = Math.max((2 * Math.abs(screenX)) / width, (2 * Math.abs(screenY)) / height);
  if (edgeRatio >= 1) return [screenX / edgeRatio, screenY / edgeRatio];
  const radiusSquared =
    ((2 * 1.14735) ** 2 * (screenX * screenX + screenY * screenY)) / (width * width + height * height);
  const strength = clampUnitArcadeScore(distortion ?? 1) * (1 - 0.4 * clampUnitArcadeScore(ads ?? 0));
  let radialScale = 1;
  for (let iteration = 0; iteration < 4; iteration++) {
    const scaledRadius = radiusSquared * radialScale * radialScale;
    const factor = 1 + strength * (0.099 * scaledRadius + 0.023 * scaledRadius * scaledRadius - 0.173);
    const derivative = factor + strength * (0.198 * scaledRadius + 0.092 * scaledRadius * scaledRadius);
    radialScale -= (radialScale * factor - 1) / derivative;
  }
  radialScale /= Math.max(1, edgeRatio * radialScale);
  return [screenX * radialScale, screenY * radialScale];
}

export const viewmodelPoseScratch = new Object3D();
export const scopePointScratch = new Vector3();

/** Horizontal space [left, right] around the screen centre that the held weapon (and its scope) covers. */
export function measureWeaponScreenClearance(weapon: any, distortion: number | undefined, width: number, height: number): number[] {
  const ads = clampUnitArcadeScore(weapon.ads ?? 0);
  const baseClearance = height * (0.163 + ads * 0.078);
  if (weapon.weapon !== 'marksman' || ads < 0.35) return [baseClearance, baseClearance];
  poseWeaponViewmodel(viewmodelPoseScratch, weapon, false);
  const focal = (height * 0.5) / Math.tan((getViewmodelFieldOfView(weapon) * Math.PI) / 360);
  const projectScopePoint = (localX: number, localZ: number): number => {
    scopePointScratch.set(localX, 0.075, localZ).applyQuaternion(viewmodelPoseScratch.quaternion).add(viewmodelPoseScratch.position);
    const scale = focal / Math.max(0.055, -scopePointScratch.z);
    return applyLensDistortionToHudOffset(scopePointScratch.x * scale, -scopePointScratch.y * scale, distortion, ads, width, height)[0];
  };
  const margin = height * 0.031;
  const blend = clampUnitArcadeScore((ads - 0.35) / 0.42);
  const easeToScope = (extent: number): number =>
    baseClearance + (Math.max(baseClearance, extent + margin) - baseClearance) * blend * blend * (3 - 2 * blend);
  return [
    easeToScope(Math.max(-projectScopePoint(-0.0333, 0.0812), -projectScopePoint(-0.0445, 0.065))),
    easeToScope(projectScopePoint(0.0333, 0.0812)),
  ];
}

/** Builds the floating "+points" payout element for one score event. */
export function createPayoutElement(scoreEvent: any, side: number, fontSize: number): HTMLDivElement {
  const payout = document.createElement('div');
  const isHeadshot = scoreEvent.location === 'head';
  const isDetonation = ['flare', 'explosion', 'fire', 'train', 'environment'].includes(scoreEvent.location);
  payout.className =
    'payout ' +
    (isHeadshot ? 'critical ' : scoreEvent.location === 'melee' ? 'melee ' : isDetonation ? 'detonated ' : '') +
    (side > 0 ? 'toRight' : 'toLeft');
  const extras = scoreEvent.extras.slice().sort((first: any, second: any) => second.points - first.points);
  payout.innerHTML =
    '<div class="rays"></div><div class="number">' +
    (isHeadshot || scoreEvent.location === 'melee' ? SKULL_ICON_SVG : isDetonation ? SPARK_ICON_SVG : '') +
    '<b>+' +
    formatScoreNumber(scoreEvent.points) +
    '</b>' +
    (scoreEvent.multiplier > 1 ? '<i>×' + scoreEvent.multiplier + '</i>' : '') +
    '</div><strong>' +
    scoreLabelText(scoreEvent.label) +
    '</strong>' +
    (extras.length
      ? '<div class="perks">' +
        extras
          .slice(0, 2)
          .map((extra: any) => (extra.label === 'OVERDRIVE' ? t('{combo} streak', { combo: scoreEvent.combo }) : scoreLabelText(extra.label)))
          .join(' · ') +
        '</div>'
      : '');
  payout.style.fontSize = fontSize + 'px';
  return payout;
}

/** One payout currently floating beside the crosshair. */
interface ArcadePayoutEntry {
  t: number;
  node: HTMLDivElement;
  side: number;
  slot: number;
  key: string;
  count: number;
  combo: number;
  x: number;
  y: number;
  height: number;
}

/** Creates the arcade scoring HUD (score tally, combo meter, payouts, banners) inside `root`. */
export function createArcadeScoreHud(root: HTMLElement, scores: any, viewport: any) {
  const hud = document.createElement('div');
  hud.id = 'arcade';
  hud.hidden = true;
  hud.innerHTML = `
    <div id="bank">
      <div id="hi">${TROPHY_ICON_SVG} <span>${tx('best score so far', 'Best')}</span> <b></b></div>
      <div id="tally"><span></span><b>0</b></div>
      <div id="combo">
        <b id="boost"><small>×</small><span>1</span></b>
        <div id="chain">
          <div class="counter"><b id="count"></b> ${tx('combo counter, after the number of kills', 'combo')} <i id="until"></i></div>
          <div id="fuse"><i></i></div>
          <div id="stations">${"<i></i>".repeat(8)}</div>
        </div>
      </div>
      <div id="pot"><kbd>B</kbd> ${tx('action, secure the bonus', 'Bank')} <b></b></div>
      <div id="banked"></div>
    </div>
    <div id="burst"></div>
    <div id="record">${TROPHY_ICON_SVG} ${t('New high score')}</div>
    <div id="clear"><span></span><b></b><small></small></div>
    <div id="callout"></div>`;
  root.appendChild(hud);
  const elements: Record<string, any> = Object.fromEntries(
    [...hud.querySelectorAll('[id]')].map((element) => [element.id, element]),
  );
  const tallyDigits = elements.tally.lastElementChild;
  const tallyPadding = elements.tally.firstElementChild;
  const payouts: ArcadePayoutEntry[] = [];
  let countStartTime = 0;
  let countFrom = 0;
  let targetTotal = 0;
  let shownTotal = 0;
  let previousBest = 0;
  let shownBest = 0;
  let chainLostAt = -1e6;
  let bannerAt = -1e6;
  let waveClearAt = -1e6;
  let calloutAt = -1e6;
  let recordAt = -1e6;
  let countDuration = 0;
  let shownMultiplier = 0;
  let activeScore: any = null;
  const stationPips: any[] = [...elements.stations.children];
  const potValue = elements.pot.lastElementChild;
  let lastComboAt = -1e6;
  let pulseAllPips = false;
  let pulseWasActive = false;
  let bannerIsPaid = false;
  // Texts of the combo counter, prepared once: it is refreshed every frame.
  const holdLabel = tx('combo timer is paused', 'HOLD');
  const [secondsPrefix, secondsSuffix] = t('{seconds} s', { seconds: '\n' }).split('\n');
  let shownUntilNextKey = -1;
  let untilNext = '';
  const readBest = (): number => scores?.runBest?.() ?? scores?.best?.() ?? scores?.personalBest?.() ?? 0;

  function reset(): void {
    countStartTime = 0;
    countFrom = targetTotal = shownTotal = 0;
    shownMultiplier = -1;
    chainLostAt = bannerAt = recordAt = calloutAt = waveClearAt = -1e6;
    shownBest = previousBest = readBest();
    lastComboAt = -1e6;
    bannerIsPaid = pulseAllPips = false;
    payouts.length = 0;
    elements.burst.replaceChildren();
    elements.banked.textContent = '';
    activeScore = null;
  }

  function handleScoreEvent(scoreEvent: any, state: any, time: number, minimalHud: boolean, settings: any): void {
    const totalBefore = targetTotal;
    countFrom = shownTotal;
    targetTotal = scoreEvent.total;
    countStartTime = time;
    countDuration = 0.19 + Math.min(0.135, scoreEvent.points * 65e-6);
    if (targetTotal > shownBest) {
      shownBest = targetTotal;
      if (previousBest > 0 && totalBefore <= previousBest) recordAt = time;
    }
    if (scoreEvent.location === 'bank') {
      bannerIsPaid = true;
      bannerAt = time;
      setTextIfChanged(elements.banked, scoreLabelText(scoreEvent.label) + '  +' + formatScoreNumber(scoreEvent.points));
      return;
    }
    if (scoreEvent.location === 'wave') {
      waveClearAt = time;
      setTextIfChanged(elements.clear.firstElementChild, t('Wave {wave}', { wave: padTwoDigits(scoreEvent.wave) }));
      setTextIfChanged(elements.clear.children[1], scoreLabelText(scoreEvent.label) + '   +' + formatScoreNumber(scoreEvent.points));
      const supplies = { ...scoreEvent.refill, ...scoreEvent.additional };
      const supplyLines: string[] = [];
      for (const [supplyKey, supplyLabel] of [
        ['carbine', 'M7C'],
        ['shotgun', 'F12'],
        ['marksman', 'V9'],
        ['smg', 'R3'],
        ['flares', ''],
      ]) {
        if (supplies[supplyKey])
          supplyLines.push(
            supplyKey === 'flares'
              ? tn('+{count} flare', '+{count} flares', supplies[supplyKey])
              : '+' + supplies[supplyKey] + ' ' + supplyLabel,
          );
      }
      setTextIfChanged(elements.clear.lastElementChild, supplyLines.join('   /   '));
      return;
    }
    lastComboAt = time;
    pulseAllPips = scoreEvent.levelUp || scoreEvent.combo % 10 === 0;
    if (scoreEvent.levelUp || scoreEvent.combo === 10 || scoreEvent.combo % 20 === 0) {
      bannerIsPaid = false;
      bannerAt = time;
      setTextIfChanged(
        elements.banked,
        (
          {
            2: tx('combo multiplier reached', 'Double'),
            3: tx('combo multiplier reached', 'Triple'),
            4: tx('combo multiplier reached', 'Rampage'),
            5: tx('combo multiplier reached', 'Relentless'),
            6: tx('combo multiplier reached', 'On fire'),
            7: tx('combo multiplier reached', 'Unstoppable'),
            8: tx('combo multiplier reached', 'Maximum boost'),
          } as Record<number, string>
        )[scoreEvent.multiplier],
      );
    }
    if (minimalHud) return;
    const mergeKey = [
      scoreEvent.weapon,
      scoreEvent.location,
      scoreEvent.points,
      scoreEvent.multiplier,
      ...scoreEvent.extras.map((extra: any) => extra.label),
    ].join('|');
    const latest = payouts.at(-1);
    if (latest && time - latest.t <= 0.39 && latest.key === mergeKey && latest.combo + 1 === scoreEvent.combo) {
      latest.t = time;
      latest.count++;
      latest.combo = scoreEvent.combo;
      latest.node.dataset.count = latest.count as any;
      setTextIfChanged(latest.node.querySelector('b'), '+' + formatScoreNumber(scoreEvent.points * latest.count));
      setTextIfChanged(
        latest.node.querySelector('strong'),
        scoreEvent.label === 'HEADSHOT'
          ? tn('{count} HEADSHOT', '{count} HEADSHOTS', latest.count)
          : tn('{label} · {count} KILL', '{label} · {count} KILLS', latest.count, { label: scoreLabelText(scoreEvent.label) }),
      );
      return;
    }
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    const [screenX, screenY] = projectWorldToHudOffset(
      scoreEvent.pos,
      state.camera,
      settings.distortion,
      state.weapon.ads,
      width,
      height,
    );
    const fontSize = Math.min(width * 0.021, clampUnitArcadeScore(height * 0.019, 10, 32));
    let side = screenX > width * 0.22 ? -1 : 1;
    let slot = 0;
    while (payouts.some((entry) => entry.side === side && entry.slot === slot && time - entry.t < PAYOUT_LIFETIME_SECONDS)) {
      side *= -1;
      if (side === (screenX > width * 0.22 ? -1 : 1)) slot++;
      if (slot >= 2) {
        payouts.shift()!.node.remove();
        slot = 0;
      }
    }
    const node = createPayoutElement(scoreEvent, side, fontSize);
    const entry: ArcadePayoutEntry = {
      t: time,
      node: node,
      side: side,
      slot: slot,
      key: mergeKey,
      count: 1,
      combo: scoreEvent.combo,
      x: screenX / width,
      y: screenY / height,
      height: fontSize,
    };
    elements.burst.appendChild(node);
    payouts.push(entry);
  }

  /** Animates the floating payouts, keeping them clear of the held weapon. */
  function layoutPayouts(time: number, motion: number, weapon: any, distortion: number | undefined): void {
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    const weaponClearance = measureWeaponScreenClearance(weapon, distortion, width, height);
    const baseFontSize = Math.min(width * 0.021, clampUnitArcadeScore(height * 0.019, 10, 32));
    const freeWidth = width * 0.5 - Math.max(...weaponClearance);
    const fontSize = width < height ? baseFontSize : clampUnitArcadeScore(freeWidth / 16.5, baseFontSize * 0.68, baseFontSize);
    const maxOffset = width * 0.5 - fontSize * 16.5;
    for (let index = payouts.length - 1; index >= 0; index--) {
      const entry = payouts[index];
      const { t: startTime, node: node, side: side, slot: slot } = entry;
      if (entry.height !== fontSize) node.style.fontSize = (entry.height = fontSize) + 'px';
      const minOffset = Math.min(maxOffset, Math.max(fontSize * 6.92, weaponClearance[side > 0 ? 1 : 0]));
      const baseX = side * clampUnitArcadeScore(side * entry.x * width * 0.66 + minOffset, minOffset, maxOffset);
      const baseY = (slot ? 4 : -4.55) * fontSize + clampUnitArcadeScore(entry.y * height, -fontSize, fontSize) * 0.55;
      const age = time - startTime;
      if (age >= PAYOUT_LIFETIME_SECONDS) {
        node.remove();
        payouts.splice(index, 1);
        continue;
      }
      const scale =
        1 + motion * (0.34 * Math.exp(-age * 19) * Math.sin(39 * age) - 0.16 * clampUnitArcadeScore((age - 0.69) * 4));
      const translateY =
        baseY + (slot ? 0.55 : -1) * (0.4 + motion * 0.6) * fontSize * (1.39 * Math.sqrt(age) + 0.94 * age);
      const translateX = baseX + side * fontSize * (motion * 0.95 * Math.sqrt(age));
      const anchor = side > 0 ? '' : 'translateX(-100%) ';
      node.style.transform =
        'translate3d(' + translateX + 'px,' + translateY + 'px,0) ' + anchor + 'rotate(-5deg) scale(' + scale + ')';
      node.style.opacity = clampUnitArcadeScore((PAYOUT_LIFETIME_SECONDS - age) * 4.4) as any;
      (node.firstElementChild as HTMLElement).style.opacity = clampUnitArcadeScore(1 - age * 4.25) as any;
      (node.firstElementChild as HTMLElement).style.transform = 'scale(' + (0.53 + Math.min(age * 6, 1)) + ')';
    }
  }

  /** Ripples the multiplier pips and the pot value right after a combo kill. */
  function pulseComboMeter(time: number, comboVisible: boolean, motion: number): void {
    const sinceCombo = time - lastComboAt;
    const pulsing = motion > 0 && comboVisible && sinceCombo < 0.44;
    if (!pulsing && !pulseWasActive) return;
    const pulseAt = (elapsed: number): number =>
      elapsed < 0 || elapsed > 0.212 ? 0 : Math.sin((Math.PI * elapsed) / 0.212) ** 2 * motion;
    for (let index = 0; index < stationPips.length; index++) {
      const delay = (shownMultiplier - index - 1) * 0.032;
      const pulse =
        pulsing && index < shownMultiplier && (pulseAllPips || index === shownMultiplier - 1)
          ? pulseAt(sinceCombo - delay - 0.008)
          : 0;
      stationPips[index].style.transform = pulse ? 'scale(' + (1 + pulse * 0.83) + ')' : '';
    }
    potValue.style.transform = pulsing ? 'scale(' + (1 + pulseAt(sinceCombo - 0.008) * 0.14) + ')' : '';
    pulseWasActive = pulsing;
  }

  function update(state: any, settings: any): void {
    if (!(state.hud.mode === 'arcade' && state.score != null)) {
      if (!hud.hidden) {
        hud.hidden = true;
        root.classList.remove('scoring');
      }
      return;
    }
    const minimalHud = settings.hud === 'minimal';
    const practice = isPracticeRun(state);
    if (activeScore !== state.score) {
      reset();
      activeScore = state.score;
      hud.hidden = false;
      if (practice) previousBest = shownBest = 0;
      setTextIfChanged(
        elements.hi.querySelector('span'),
        practice ? tx('unranked practice run', 'Practice') : state.options.day ? t('Daily best') : tx('best score so far', 'Best'),
      );
      elements.hi.lastElementChild.hidden = practice;
      root.classList.add('scoring');
    }
    const score = state.score;
    const time = state.time;
    if (!practice) {
      const best = readBest();
      if (best > previousBest) {
        previousBest = best;
        shownBest = Math.max(shownBest, previousBest);
      }
    }
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : Math.min(1, settings.motion);
    for (const gameEvent of state.events) {
      if (gameEvent.type === 'score') handleScoreEvent(gameEvent, state, time, minimalHud, settings);
      if (gameEvent.type === 'chainEnd' && gameEvent.combo > 1) {
        chainLostAt = time;
        bannerIsPaid = false;
        setTextIfChanged(
          elements.banked,
          gameEvent.lost
            ? t('Bonus lost') + '  ·  ' + formatScoreNumber(gameEvent.lost)
            : t('{combo} combo lost', { combo: gameEvent.combo }),
        );
      }
      if (gameEvent.type === 'wave' && gameEvent.wave > 1 && !state.line.last) {
        calloutAt = time;
        waveClearAt = -1e6;
        const isRush = gameEvent.wave % 3 === 0;
        setTextIfChanged(
          elements.callout,
          isRush
            ? t('Rush {wave}', { wave: padTwoDigits(gameEvent.wave) })
            : t('Wave {wave}', { wave: padTwoDigits(gameEvent.wave) }),
        );
        elements.callout.classList.toggle('rush', isRush);
      }
    }
    const multiKill = state.events.find((gameEvent: any) => gameEvent.type === 'detonate' && gameEvent.kills > 1);
    if (multiKill) {
      bannerAt = time;
      bannerIsPaid = false;
      setTextIfChanged(elements.banked, t('{count}× flare kill', { count: multiKill.kills }));
    }
    if (targetTotal !== score.total) {
      countFrom = targetTotal = score.total;
      shownBest = Math.max(shownBest, targetTotal);
    }
    const countProgress = countDuration ? clampUnitArcadeScore((time - countStartTime) / countDuration) : 1;
    shownTotal = Math.round(countFrom + (targetTotal - countFrom) * (1 - (1 - countProgress) ** 3));
    setTextIfChanged(tallyPadding, '0'.repeat(Math.max(0, 7 - String(shownTotal).length)));
    setTextIfChanged(tallyDigits, shownTotal);
    setTextIfChanged(elements.hi.lastElementChild, formatScoreNumber(shownBest));
    const tallyKick = motion * (Math.sin(countProgress * 4.3) * Math.exp(-countProgress * 3.4) * 0.24);
    elements.tally.style.transform = 'skewX(-7deg) scale(' + (1 + tallyKick) + ')';
    elements.tally.classList.toggle('winning', countProgress < 0.83 && targetTotal > 0);
    const comboActive = score.combo > 0;
    elements.pot.hidden = !score.pot;
    if (score.pot) setTextIfChanged(potValue, '+' + formatScoreNumber(score.pot));
    elements.combo.hidden = !comboActive;
    if (comboActive) {
      const fuse = clampUnitArcadeScore(score.remaining / score.duration);
      hud.dataset.tier = score.multiplier >= 7 ? 'hot' : score.multiplier >= 4 ? 'burn' : 'start';
      const onHold = state.hud.phase === 'break' || (state.line.last && !state.line.assault);
      const critical = !onHold && score.remaining < 1.12;
      elements.combo.classList.toggle('critical', critical);
      setTextIfChanged(elements.boost.lastElementChild, score.multiplier);
      setTextIfChanged(elements.count, padTwoDigits(score.combo));
      const untilNextKey = score.nextCombo ? (score.nextCombo - score.combo) * 16 + score.multiplier : 0;
      if (untilNextKey !== shownUntilNextKey) {
        shownUntilNextKey = untilNextKey;
        untilNext = score.nextCombo
          ? t('{count} TO ×{multiplier}', { count: score.nextCombo - score.combo, multiplier: score.multiplier + 1 })
          : tx('highest combo multiplier reached', 'MAX');
      }
      setTextIfChanged(
        elements.until,
        onHold
          ? holdLabel
          : critical && score.pot
            ? secondsPrefix + (Math.ceil(score.remaining * 10) / 10).toFixed(1) + secondsSuffix
            : untilNext,
      );
      elements.fuse.firstElementChild.style.transform = 'scaleX(' + fuse + ')';
      if (shownMultiplier !== score.multiplier) {
        shownMultiplier = score.multiplier;
        for (let index = 0; index < 8; index++) stationPips[index].classList.toggle('on', index < shownMultiplier);
      }
      const boostPop = clampUnitArcadeScore((time - bannerAt) * 3.9);
      elements.boost.style.transform =
        'skewX(-8deg) scale(' + (1 + motion * Math.sin(boostPop * Math.PI) * 0.21) + ')';
    }
    pulseComboMeter(time, comboActive && !minimalHud, motion);
    const bannerAge = time - Math.max(bannerAt, chainLostAt);
    elements.banked.hidden = bannerAge > 1.14 || (!bannerIsPaid && time - recordAt < 1.35) || minimalHud;
    if (!elements.banked.hidden) {
      elements.banked.style.opacity = clampUnitArcadeScore((1.14 - bannerAge) * 3.4);
      elements.banked.classList.toggle('lost', chainLostAt > bannerAt);
      elements.banked.classList.toggle('paid', bannerIsPaid);
    }
    for (const [banner, age, lifetime] of [
      [elements.record, time - recordAt, 1.97],
      [elements.clear, time - waveClearAt, 2.34],
      [elements.callout, time - calloutAt, 1.06],
    ] as [any, number, number][]) {
      banner.hidden = age > lifetime || minimalHud;
      if (!banner.hidden) {
        banner.style.opacity = clampUnitArcadeScore((lifetime - age) * 3.9);
        setStyleProperty(banner, '--kick', 1 + motion * (0.15 * Math.sin(age * 26) * Math.exp(-age * 10)));
      }
    }
    root.classList.toggle('banner', !elements.clear.hidden || !elements.callout.hidden);
    if (payouts.length) layoutPayouts(time, motion, state.weapon, settings.distortion);
  }

  return { update: update, reset: reset };
}
