import { ARCADE_PERKS } from '../core/arcade-perks-combo-scoring';
import { MOVING_TRAIN_TRACK_X, TRAIN_COACH_HALF_WIDTH } from '../core/train-glass-station-fire';

export const formatKillCount = (count: number): string => count + (count === 1 ? ' kill' : ' kills');

export const WEAPON_HUD_TITLES: Record<string, string> = {
  carbine: 'M7C   /   AUTO',
  shotgun: 'F12   /   PUMP',
  marksman: 'V9   /   SEMI',
  smg: 'R3   /   BURST',
};

export const WEAPON_SHORT_CODES: Record<string, string> = { carbine: 'M7C', shotgun: 'F12', marksman: 'V9', smg: 'R3' };

export const padSignalTwoDigits = (value: number): string => String(value).padStart(2, '0');

/** Whole seconds left on a countdown, tolerant of float noise just above an integer. */
export const ceilCountdownSeconds = (seconds: number): number => Math.max(0, Math.ceil(seconds - 1e-8));

/** Writes text into an element only when it differs from what is shown. */
export const setSignalText = (element: any, text: any): void => {
  if (element.textContent !== String(text)) {
    element.textContent = text;
  }
};

/** Shows or hides an element through its `hidden` attribute, touching the DOM only on change. */
export const setSignalVisible = (element: any, visible: any): void => {
  if (element.hasAttribute('hidden') === !!visible) {
    element.toggleAttribute('hidden', !visible);
  }
};

export const toggleSignalClass = (element: any, className: string, enabled: any): boolean =>
  element.classList.toggle(className, !!enabled);

/** Sets a meter's fill as a horizontal scale clamped to 0..1. */
export const setMeterScaleX = (element: any, fraction: number): void => {
  element.style.transform = 'scaleX(' + Math.max(0, Math.min(1, fraction)) + ')';
};

export const DIRECTION_ARROW_SVG =
  '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 1 22 22 12 17 2 22Z" fill="currentColor"/></svg>';

export const ARMOR_PLATE_SVG =
  '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 2 21 5V12L12 22 3 12V5Z" fill="none" stroke="currentColor" stroke-width="2"/></svg>';

export const EAST_PLATFORM_WAYPOINT = { x: 6.47, z: 10.22 };

/** Rotates an arrow element to point from the camera to a target; returns the distance in whole metres. */
export function pointArrowAtTarget(arrow: any, camera: any, target: any): number {
  const deltaX = target.x - camera.x;
  const deltaZ = target.z - camera.z;
  const distance = Math.hypot(deltaX, deltaZ);
  arrow.style.transform = 'rotate(' + (Math.atan2(deltaX, -deltaZ) + camera.yaw) + 'rad)';
  return Math.ceil(distance);
}

/**
 * Builds the arcade "signals" layer of the HUD: hotspot route, train service panel,
 * boss inspector, Overdrive / Roulette commands, flank alarms and short stamped messages.
 */
export function createStationSignalsHud(hudRoot: any) {
  const signals = document.createElement('div');
  signals.id = 'signals';
  signals.innerHTML = `
    <div id="route" hidden><b>×2</b><span>${DIRECTION_ARROW_SVG}<i></i></span><em></em><small></small></div>
    <div id="service" hidden><div><b></b><span></span></div><small>${DIRECTION_ARROW_SVG}<i></i></small>
      <aside id="announcement" lang="fr" hidden>
        <svg aria-hidden="true" viewBox="0 0 23 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><rect x="4" y="1.55" width="15" height="14.3" rx="3.1"/><path d="M4.6 9h13.8m-7 0V2M7 12.35h.7m7.6 0h.7M8 16l-2.6 2.8M15 16l2.6 2.8"/></svg>
        <em>Station</em><i></i>
      </aside>
      <s><i></i></s></div>
    <div id="inspector" hidden><span>Le Contrôleur</span><b></b><s><i></i></s><s><i></i></s></div>
    <div id="commands" hidden>
      <div id="drive"><kbd>T</kbd><span>Overdrive</span><b></b><s><i></i></s></div>
      <div id="chance"><kbd>Y</kbd><span>Roulette</span><b></b><s><i></i></s></div>
    </div>
    <div id="alarms" hidden>
      <svg viewBox="0 0 68 26" aria-hidden="true"><path d="M2 14 34 2 66 14 34 9Z M15 22 34 14 53 22 34 20Z"/></svg>
      <svg viewBox="0 0 68 26" aria-hidden="true"><path d="M2 14 34 2 66 14 34 9Z M15 22 34 14 53 22 34 20Z"/></svg>
    </div>
    <div id="stamped" hidden></div>
    <div id="plated" hidden>${ARMOR_PLATE_SVG}<span></span></div>`;
  hudRoot.append(signals);
  const byId: Record<string, any> = Object.fromEntries(
    [...signals.querySelectorAll('[id]')].map((element) => [element.id, element]),
  );
  const route = byId.route;
  const service = byId.service;
  const inspector = byId.inspector;
  const chance = byId.chance;
  const drive = byId.drive;
  const routeArrow: SVGElement = route.querySelector('svg');
  const routeDistance: HTMLElement = route.querySelector('i');
  const serviceArrow: SVGElement = service.querySelector('svg');
  const serviceHint: HTMLElement = service.querySelector('small i');
  const serviceTitle: HTMLElement = service.querySelector('b');
  const serviceValue: HTMLElement = service.querySelector('span');
  const bossHealthFill: HTMLElement = inspector.children[2].firstElementChild;
  const bossArmorFill: HTMLElement = inspector.children[3].firstElementChild;
  const chanceFill: HTMLElement = chance.lastElementChild.firstElementChild;
  const driveFill: HTMLElement = drive.lastElementChild.firstElementChild;
  let stampUntil = 0;
  let plateUntil = 0;
  let lastArmorBreakTime = -10;
  let shownCharge = -1;
  let seenArcade: any = null;
  let usingGamepad = false;
  let usingTouch = false;
  const overdriveHint = (): string =>
    usingTouch ? 'Tap Overdrive' : usingGamepad ? 'D-pad ↑ for Overdrive' : 'Press T for Overdrive';

  function setDevice(padLabels: any, touch: boolean = false): void {
    const showingOverdriveHint = byId.stamped.textContent === overdriveHint();
    usingGamepad = !!padLabels;
    usingTouch = touch;
    setSignalText(drive.firstElementChild, usingGamepad ? '↑' : 'T');
    if (showingOverdriveHint) {
      setSignalText(byId.stamped, overdriveHint());
    }
  }

  function reset(): void {
    stampUntil = plateUntil = 0;
    lastArmorBreakTime = -10;
    shownCharge = -1;
    seenArcade = null;
  }

  function stamp(time: number, text: string, duration: number = 1.44): void {
    stampUntil = time + duration;
    setSignalText(byId.stamped, text);
  }

  function handleEvents(game: any, time: number): void {
    for (const event of game.events) {
      if (event.type === 'unavailable') {
        if (event.action === 'bank') {
          stamp(time, 'Chain 2 kills to bank a bonus');
        } else {
          stamp(
            time,
            event.needed + (event.needed === 1 ? ' more kill' : ' kills') + ' at ×8 to charge Overdrive',
            1.8,
          );
        }
      }
      if (event.type === 'upgrade') {
        stamp(
          time,
          ARCADE_PERKS[event.perk].name + '   /   ' + (ARCADE_PERKS[event.perk].cap ? 'Rank ' + event.rank : 'Applied'),
        );
      }
      if (event.type === 'roulette') {
        stamp(time, 'Get 3 kills with the ' + WEAPON_SHORT_CODES[event.weapon] + ' in 10s', 2.4);
      }
      if (event.type === 'jackpot') {
        stamp(time, 'Roulette  /  Jackpot!');
      }
      if (event.type === 'missed') {
        stamp(time, 'Roulette expired', 1.1);
      }
      if (event.type === 'overdrive') {
        stamp(time, 'Overdrive  /  +35% damage');
      }
      if (event.type === 'charged') {
        stamp(time, overdriveHint(), 2.4);
      }
      if (event.type === 'armor' && (event.broken || time - lastArmorBreakTime > 0.52)) {
        if (event.broken) {
          lastArmorBreakTime = time;
        }
        plateUntil = time + (event.broken ? 0.65 : 0.24);
        toggleSignalClass(byId.plated, 'broken', event.broken);
        setSignalText(byId.plated.lastElementChild, event.broken ? 'Armour broken' : 'Armour');
      }
    }
  }

  /** Train service panel: express warning, last-train arrival, assault timer, departure summary. */
  function updateService(game: any, express: boolean): void {
    const { line, camera } = game;
    const phase = line.phase;
    const approaching = phase === 'arrival' || phase === 'warning';
    const arrow = serviceArrow;
    const remaining = line.remaining;
    const assault = phase === 'assault';
    const departing = phase === 'depart';
    const elapsed = line.elapsed;
    const announcing = phase === 'warning' && elapsed >= 0.54 && elapsed < 3.5;
    setSignalVisible(byId.announcement, announcing);
    if (announcing) {
      setSignalText(
        byId.announcement.lastElementChild,
        express ? 'Attention au passage du train.' : 'Dernier métro, voie 2.',
      );
      byId.announcement.style.opacity = Math.min(1, (elapsed - 0.54) / 0.14, (3.5 - elapsed) / 0.22);
    }
    if (service.dataset.phase !== phase) {
      service.dataset.phase = phase;
    }
    toggleSignalClass(service, 'last', !express);
    const onTrack = Math.abs(camera.x - MOVING_TRAIN_TRACK_X) < TRAIN_COACH_HALF_WIDTH + 0.46;
    toggleSignalClass(service, 'urgent', (assault && remaining <= 10) || (onTrack && approaching));
    setSignalVisible(arrow, approaching && !express);
    setSignalVisible(service.lastElementChild, assault);
    if (express) {
      setSignalText(serviceTitle, 'Express');
      setSignalText(serviceValue, ceilCountdownSeconds(remaining) + 's');
      setSignalText(serviceHint, 'Clear the east track');
    } else if (approaching) {
      const metres = pointArrowAtTarget(arrow, camera, EAST_PLATFORM_WAYPOINT);
      setSignalText(serviceTitle, 'Incoming');
      setSignalText(serviceValue, ceilCountdownSeconds(remaining + (phase === 'warning' ? 6 : 0)) + 's');
      const near = metres < 4;
      const behindTrain = camera.x < MOVING_TRAIN_TRACK_X - TRAIN_COACH_HALF_WIDTH - 0.46 && phase === 'arrival';
      setSignalVisible(arrow, !near && !behindTrain);
      setSignalText(
        serviceHint,
        onTrack
          ? 'Get off the track'
          : behindTrain
            ? 'Keep clear of the train'
            : near
              ? 'East platform  /  Stay mobile'
              : 'East platform   ' + metres + ' m',
      );
    } else if (assault) {
      const seconds = ceilCountdownSeconds(remaining);
      setSignalText(serviceTitle, padSignalTwoDigits(Math.floor(seconds / 60)) + ':' + padSignalTwoDigits(seconds % 60));
      setSignalText(serviceValue, '×' + line.bonus + ' pts');
      setSignalText(serviceHint, 'Survive   /   Unlimited ammo');
      setMeterScaleX(service.lastElementChild.firstElementChild, remaining / 60);
    } else if (departing) {
      setSignalText(serviceTitle, 'Survived');
      setSignalText(serviceValue, '+' + (game.hud.wave * 1e3).toLocaleString('en-US'));
      setSignalText(
        serviceHint,
        formatKillCount(game.arcade.trainKills) + ' for ' + game.arcade.trainScore.toLocaleString('en-US') + ' pts',
      );
    }
  }

  /** Left / right chevrons for enemies attacking or charging from outside the view cone. */
  function updateAlarms(game: any): void {
    const camera = game.camera;
    let leftTurn: number | null = null;
    let rightTurn: number | null = null;
    for (const enemy of game.enemies) {
      if (enemy.death >= 0 || (!(enemy.attack > 0 && enemy.attack < 0.54) && !enemy.charge)) continue;
      const bearing = Math.atan2(enemy.x - camera.x, camera.z - enemy.z) + camera.yaw;
      if (Math.cos(bearing) > 0.48) continue;
      if (Math.sin(bearing) >= 0) {
        rightTurn = bearing;
      } else {
        leftTurn = bearing;
      }
    }
    setSignalVisible(byId.alarms, leftTurn !== null || rightTurn !== null);
    if (leftTurn === null && rightTurn === null) return;
    const chevrons = byId.alarms.children;
    setSignalVisible(chevrons[0], leftTurn !== null);
    setSignalVisible(chevrons[1], rightTurn !== null);
    if (leftTurn !== null) {
      chevrons[0].style.setProperty('--turn', leftTurn + 'rad');
    }
    if (rightTurn !== null) {
      chevrons[1].style.setProperty('--turn', rightTurn + 'rad');
    }
  }

  /** Arcade-only widgets: hotspot route, boss inspector, Overdrive and Roulette commands. */
  function updateArcade(game: any, arcade: any, minimal: boolean): void {
    const { camera, line, hud } = game;
    const quiet = hud.phase === 'break' || (line.last && !line.assault);
    const hotspot = arcade.hotspot;
    setSignalVisible(route, hotspot && !line.last && !quiet && (!minimal || hotspot.active));
    if (!route.hidden) {
      const metres = pointArrowAtTarget(routeArrow, camera, hotspot);
      toggleSignalClass(route, 'inside', hotspot.active);
      setSignalVisible(routeArrow, !hotspot.active);
      setSignalText(routeDistance, hotspot.active ? 'Zone active' : metres + ' m');
      setSignalText(route.children[2], ceilCountdownSeconds(hotspot.remaining) + 's');
      setSignalText(route.lastElementChild, hotspot.label);
    }
    const boss = game.enemies.find((enemy: any) => enemy.role === 'boss' && enemy.death < 0);
    setSignalVisible(inspector, boss);
    toggleSignalClass(hudRoot, 'duel', boss);
    if (boss) {
      const armorTotal = Math.max(0, boss.armor?.head || 0) + Math.max(0, boss.armor?.chest || 0);
      toggleSignalClass(inspector, 'warn', boss.charge);
      const status = boss.charge
        ? 'Sidestep'
        : boss.falter > 0
          ? 'Stunned'
          : armorTotal
            ? boss.armor.head
              ? boss.armor.chest
                ? 'Armoured'
                : 'Chest exposed'
              : 'Visor broken'
            : 'Exposed';
      setSignalText(inspector.children[1], status);
      setMeterScaleX(bossHealthFill, boss.health / boss.maxHealth);
      setMeterScaleX(bossArmorFill, armorTotal / 400);
    }
    const { roulette, cooldown, charge, overdrive } = arcade;
    const overdriveActive = overdrive > 0;
    const overdriveReady = charge >= 100;
    toggleSignalClass(hudRoot, 'charged', overdriveActive && !quiet);
    setSignalVisible(byId.commands, !quiet);
    setSignalVisible(drive, !minimal || overdriveActive || overdriveReady);
    setSignalVisible(chance, !minimal || roulette);
    if (!quiet && !drive.hidden) {
      toggleSignalClass(drive, 'ready', overdriveReady);
      toggleSignalClass(drive, 'current', overdriveActive);
      setSignalText(
        drive.children[2],
        overdriveActive ? ceilCountdownSeconds(overdrive) + 's' : overdriveReady ? 'Ready' : charge ? charge + '%' : '×8',
      );
      if (overdriveActive || charge !== shownCharge) {
        setMeterScaleX(driveFill, overdriveActive ? overdrive / arcade.duration : charge / 100);
        shownCharge = overdriveActive ? -1 : charge;
      }
    }
    if (!quiet && !chance.hidden) {
      toggleSignalClass(chance, 'spinning', roulette);
      toggleSignalClass(chance, 'cooldown', cooldown);
      if (roulette) {
        setSignalText(
          chance.firstElementChild,
          usingGamepad ? (game.weapon.weapon === roulette.weapon ? '✓' : '→') : roulette.slot,
        );
        setSignalText(chance.children[1], WEAPON_SHORT_CODES[roulette.weapon] + '   ' + roulette.kills + '/3');
        setSignalText(chance.children[2], ceilCountdownSeconds(roulette.remaining) + 's');
        setMeterScaleX(chanceFill, roulette.remaining / 10);
      } else {
        setSignalText(chance.firstElementChild, usingGamepad ? '↓' : 'Y');
        setSignalText(chance.children[1], 'Roulette');
        setSignalText(chance.children[2], cooldown ? ceilCountdownSeconds(cooldown) + 's' : '');
        setMeterScaleX(chanceFill, cooldown ? 1 - cooldown / 10 : 0);
      }
    }
  }

  function update(game: any, settings: any): void {
    const { line, arcade, time } = game;
    const expressWarning = line.phase === 'warning' && !line.last;
    const lastTrain = line.last && line.phase !== 'idle' && line.phase !== 'passed';
    const minimal = settings.hud === 'minimal';
    toggleSignalClass(hudRoot, 'approaching', expressWarning || lastTrain);
    toggleSignalClass(hudRoot, 'special', lastTrain);
    setSignalVisible(service, expressWarning || lastTrain);
    if (expressWarning || lastTrain) {
      updateService(game, expressWarning);
    }
    if (arcade && !minimal && settings.markers) {
      updateAlarms(game);
    } else {
      setSignalVisible(byId.alarms, false);
    }
    if (arcade && seenArcade !== arcade) {
      seenArcade = arcade;
      if (arcade.offer && time < 2) {
        stamp(time, 'Daily  /  +' + arcade.offer.points + ' ' + arcade.offer.text, 3.8);
      }
    }
    if (arcade) {
      updateArcade(game, arcade, minimal);
    } else {
      setSignalVisible(byId.commands, false);
      setSignalVisible(route, false);
      setSignalVisible(inspector, false);
      hudRoot.classList.remove('duel', 'charged');
    }
    handleEvents(game, time);
    setSignalVisible(byId.stamped, !minimal && time < stampUntil);
    setSignalVisible(byId.plated, !minimal && settings.markers && time < plateUntil);
  }

  return { update: update, reset: reset, device: setDevice };
}
