import { SKELETON_JOINT_NAMES } from '../core/skeleton-rest-train-wake-kick';
import { clampSim, smoothstepUnit, viewDirectionFromAngles } from '../core/sim-math-box-colliders';
import { buildEnemyHitCapsules, enemyNearAimRay, rayCapsuleDistance } from '../core/enemy-hit-zones-ballistics';
import { formatNumber, t, tx } from '../i18n';
import { formatChargePercent, formatCompactSeconds } from './station-signals-hud';

/** Player settings read by the touch controls. */
interface TouchSettings {
  touchSprint: boolean;
  touchOpacity: any;
  touchLook: number;
  touchADS: number;
  touchInvert: boolean;
  touchFire: string;
  [key: string]: any;
}

/** Movement derived from the virtual thumb stick. */
interface ThumbStickMove {
  forward: number;
  right: number;
  sprint: boolean;
}

/** One finger (or preview mouse button) currently on the screen. */
interface TouchContact {
  x: number;
  y: number;
  button: HTMLElement | null | undefined;
  radius?: number;
}

/** Toggle states the touch HUD shows on its buttons. */
interface TouchToggles {
  aim: boolean;
  crouch: boolean;
  firing: boolean;
}

/** Skeleton bone indices sampled when looking for an enemy under the crosshair. */
export const AIM_SLOWDOWN_BONE_INDICES = ["head", "chest", "lumbar", "hips"].map((boneName) => SKELETON_JOINT_NAMES.indexOf(boneName));

export const smoothUnitStep = (value: number) => smoothstepUnit(clampSim(value, 0, 1));

/**
 * Gamepad aim slowdown: returns a look-speed multiplier (1 = no slowdown) that drops while the
 * crosshair passes over a visible, living enemy.
 */
export function computeAimSlowdownGain(game: any, enemyModels: Map<any, any> | null | undefined, slowStrength: number, lookSpeed: number, aimAmount: number): number {
  if (
    !(slowStrength > 0 && lookSpeed > 0 && lookSpeed < 0.72) ||
    !enemyModels?.size ||
    (game.options.blackout && !game.weapon.flashlight)
  )
    return 1;
  const camera = game.camera;
  const forward = viewDirectionFromAngles(camera);
  let bestWeight = 0;
  let bestX = 0;
  let bestY = 0;
  let bestZ = 0;
  for (const enemy of game.enemies) {
    if (enemy.death >= 0 || enemy.health <= 0) continue;
    const model = enemyModels.get(enemy.id);
    if (!(!model?.inPlay || model.lastPose !== enemy || model.fall))
      for (const boneIndex of AIM_SLOWDOWN_BONE_INDICES) {
        const boneMatrix = model.bones[boneIndex].matrixWorld.elements;
        const dx = boneMatrix[12] - camera.x;
        const dy = boneMatrix[13] - camera.y;
        const dz = boneMatrix[14] - camera.z;
        const depth = dx * forward.x + dy * forward.y + dz * forward.z;
        if (depth <= 0.55 || depth >= 24) continue;
        const radius = Math.min(depth * 0.108, (enemy.type === "brute" ? 0.31 : 0.235) + depth * 0.013);
        const offAxisSq = dx * dx + dy * dy + dz * dz - depth * depth;
        if (offAxisSq >= radius * radius) continue;
        const weight =
          smoothUnitStep(1 - offAxisSq / (radius * radius)) * smoothUnitStep((depth - 0.55) / 1.1) * smoothUnitStep((24 - depth) / 9);
        if (weight > bestWeight) {
          bestWeight = weight;
          bestX = dx;
          bestY = dy;
          bestZ = dz;
        }
      }
  }
  if (!bestWeight) return 1;
  const distance = Math.hypot(bestX, bestY, bestZ);
  return game.trace(camera, { x: bestX / distance, y: bestY / distance, z: bestZ / distance }, distance - 0.01)
    ? 1
    : 1 - clampSim(slowStrength, 0, 0.46) * (0.68 + 0.32 * aimAmount) * bestWeight * smoothUnitStep((0.72 - lookSpeed) / 0.5);
}

/** Length of one simulation tick, in seconds. */
export const SIM_TICK_SECONDS = 1 / 120;

export const AUTOFIRE_PITCH_LIMIT = Math.PI / 2 - 0.05;

/** True when the input asks for anything that should hold back automatic fire. */
export const inputBlocksAutoFire = (input: any) =>
  (input.sprint && !input.aim) ||
  input.use ||
  input.reload ||
  input.swap ||
  input.select ||
  input.melee ||
  input.flare ||
  input.jump ||
  input.pick;

/** True when a shot fired after applying the pending look delta would hit an enemy. */
export function crosshairWouldHitEnemy(game: any, lookX: number, lookY: number): boolean {
  const camera = game.camera;
  const direction = viewDirectionFromAngles({ yaw: camera.yaw - lookX, pitch: clampSim(camera.pitch + lookY, -AUTOFIRE_PITCH_LIMIT, AUTOFIRE_PITCH_LIMIT) });
  let wallDistance = 130;
  for (const enemy of game.enemies)
    if (!(enemy.death >= 0 || enemy.health <= 0 || enemy.surge || !enemyNearAimRay(enemy, camera, direction)))
      for (const shape of buildEnemyHitCapsules(enemy, enemy.time, game.nav)) {
        const hitDistance = rayCapsuleDistance(camera, direction, shape);
        if (!(hitDistance >= wallDistance)) {
          if (wallDistance === 130) {
            const wallHit = game.trace(camera, direction, hitDistance, true);
            if (!wallHit) return true;
            wallDistance = wallHit.distance;
          }
          if (hitDistance < wallDistance) return true;
        }
      }
  return false;
}

/** Touch auto-fire: sets `input.fire` when the crosshair rests on an enemy and the weapon is ready. */
export function createTouchAutoFire() {
  let settleTime = 0;

  function clear(): void {
    settleTime = 0;
  }

  function apply(game: any, input: any, dt: number): void {
    const { arsenal, player, edge, director, line } = game;
    const lookX = input.lookX || 0;
    const lookY = input.lookY || 0;
    if (lookX * lookX + lookY * lookY > (2.4 * Math.max(dt, SIM_TICK_SECONDS)) ** 2) settleTime = 0.03;
    else settleTime = Math.max(0, settleTime - dt);
    if (
      input.fire ||
      settleTime ||
      inputBlocksAutoFire(input) ||
      inputBlocksAutoFire(edge) ||
      edge.fire ||
      player.health <= 0 ||
      player.sprint >= 0.21 ||
      player.mantle ||
      player.jumpBuffer > 0 ||
      game.signals.elapsed ||
      game.arcade?.draft ||
      director.phase === "dead" ||
      director.phase === "won" ||
      (game.options.blackout && !game.weapon.flashlight) ||
      !game.enemies.length
    )
      return;
    const { gun } = arsenal;
    if (
      arsenal.busy ||
      arsenal.burst ||
      arsenal.fireBuffer ||
      arsenal.reloadBuffer ||
      (gun.name === "marksman" && game.held.fire)
    )
      return;
    const readyIn = Math.max(1, Math.ceil((arsenal.cooldown - 1e-7) / SIM_TICK_SECONDS)) * SIM_TICK_SECONDS;
    if (
      game.accumulator + dt + 1e-10 < readyIn ||
      (!gun.ammo && !(line.assault && line.remaining > readyIn + 1e-8) && !(game.arcade?.overdrive > readyIn))
    )
      return;
    if (crosshairWouldHitEnemy(game, lookX, lookY)) input.fire = true;
  }

  return { apply: apply, clear: clear };
}

/** SVG path data for the touch button icons. */
export const TOUCH_ICON_PATHS: Record<string, string> = {
  pause: "M8 5v14M16 5v14",
  fire: "M9.5 20V8L12 3l2.5 5v12zm0-4h5M5 18V9l1-2M19 18V9l-1-2",
  aim: "M12 2v5m0 10v5M2 12h5m10 0h5M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M11.5 12h1",
  swap: "M3 8h17l-4-4M21 16H4l4 4",
  reload: "M19.5 10A7.8 7.8 0 1 0 18 17M20 4v7h-7M10 16v-6l2-3 2 3v6z",
  jump: "M3 16l5-2 3-6 4 3h5M5 6l6 2 5-5M9.5 13l3 2-2 5M15 5a1.65 1.65 0 1 1-3.3 0 1.65 1.65 0 1 1 3.3 0M14 21h7",
  crouch: "M13 5.2a2 2 0 1 1 4 0 2 2 0 1 1-4 0M4 20h5l3-4-5-2 4-6 4 4 5-2M8 13l7 1.5 2 5",
  melee: "M3 19l6-6m-3-2 7 7M9 13l7-8 5-2-2 6-7 7M3 17l3 3",
  light: "M5 19l8-8-1-3 6 6-3-1-8 8ZM14 7l5 5M17.5 5l1.5-2m0 5 3-1M15 3V2",
  flare: "M5 18l7-11 5 3-7 11zm2-3 5 3m-1-9 5 3M15 4l1-2M11 5l-1-3M19 7l3-1",
  use: "M3 8h18v12H3zM9 8V5h6v3M3 12h7m4 0h7m-11 0v3h4v-3",
  roulette: "M4 4h16v16H4zM8 8h.5M16 8h.5M12 12h.5M8 16h.5M16 16h.5",
  overdrive: "M14 2 4 14h7l-1 8 10-13h-7z",
  bank: "M2 9l10-6 10 6H2zm4 3v5m6-5v5m6-5v5M3 20h18",
  sprint: "M5 16l7-5 7 5M5 10l7-5 7 5",
  touch: "M10 12V5a2 2 0 1 1 4 0v5l5 1q2 1 2 3l-2 7H9L3 14q-1-3 2-3l5 4M6 7Q4 4 7 2M18 7q2-3-1-5",
};

/** Inline SVG markup for one touch icon. */
export const touchIconSvg = (iconName: string) =>
  '<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" stroke-width="' +
  (iconName === "pause" ? 3.6 : 1.8) +
  '" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="' +
  TOUCH_ICON_PATHS[iconName] +
  '"/></svg>';

/** HTML for the touch controls help panel. */
export function renderTouchHelpHtml(settings: TouchSettings): string {
  return (
    [
      [
        t("Movement"),
        [
          [t("Left side"), t("Drag to move")],
          [t("Right side"), t("Drag to look")],
          ["sprint", settings.touchSprint ? t("Push far forward to sprint") : t("Sprint off in Settings")],
          ["jump", t("Jump or climb")],
          ["crouch", t("Toggle crouch")],
          ["light", t("Toggle flashlight")],
        ],
      ],
      [
        t("Weapons"),
        [
          ["aim", t("Toggle sights")],
          ["fire", t("Hold and drag to fire")],
          ["reload", t("Tap ammo to reload")],
          ["swap", t("Cycle four weapons")],
          ["melee", t("Melee strike")],
          ["flare", t("Throw a flare")],
        ],
      ],
      [
        t("Survival"),
        [
          ["use", t("Take supplies or extract")],
          ["bank", t("Bank your bonus")],
          ["overdrive", t("Use Overdrive")],
          ["roulette", t("Start roulette")],
          ["pause", t("Pause or change settings")],
        ],
      ],
    ] as [string, [string, string][]][]
  )
    .map(
      ([heading, rows]) =>
        "<section><h3>" +
        heading +
        "</h3>" +
        rows
          .map(
            ([iconOrLabel, description]) =>
              "<div><kbd>" +
              (TOUCH_ICON_PATHS[iconOrLabel] ? touchIconSvg(iconOrLabel) : iconOrLabel) +
              "</kbd><span>" +
              description +
              "</span></div>",
          )
          .join("") +
        "</section>",
    )
    .join("");
}

/** HTML for one touch button. */
export const touchButtonHtml = (action: string, label: string, extraHtml = "") =>
  '<button type="button" tabindex="-1" data-touch="' +
  action +
  '" aria-label="' +
  label +
  '">' +
  touchIconSvg(action) +
  extraHtml +
  "</button>";

/** Sets an element's text only when it changed. */
export const setTextIfChangedTouchControls = (element: any, text: string) => {
  if (element.textContent !== text) element.textContent = text;
};

/** Shows an element when `visible` is truthy, hides it otherwise. */
export const setElementShown = (element: HTMLElement, visible: any) => {
  if (element.hidden === !!visible) element.hidden = !visible;
};

export const setAriaPressed = (element: HTMLElement, pressed: boolean) => {
  if (element.getAttribute("aria-pressed") !== String(pressed)) element.setAttribute("aria-pressed", String(pressed));
};

export const formatCeilSeconds = (seconds: number) => formatCompactSeconds(Math.ceil(seconds));

/** Short weapon labels shown on the touch buttons. */
export const WEAPON_SHORT_LABELS: Record<string, string> = { carbine: "M7C", shotgun: "F12", marksman: "V9", smg: "R3" };

/** Caption of the interact button for each prompt the simulation can raise. */
const TOUCH_USE_CAPTIONS: Record<string, string> = { ammo: tx("touch button", "Supply"), health: t("First aid"), extract: t("Extract") };

/** Builds the on-screen touch controls and returns the functions that keep them up to date. */
export function createTouchOverlay() {
  const root = document.createElement("div");
  root.id = "touch";
  root.hidden = true;
  root.innerHTML = `
    <div class="thumb-stick" aria-hidden="true">${touchIconSvg("sprint")}<i></i><span>${tx("thumb stick", "Move")}</span></div>
    <div class="thumb-guide" aria-hidden="true"><i></i><span>${t("Drag to look")}</span></div>
    ${touchButtonHtml("pause", t("Pause"))}
    <div class="touch-kit">${touchButtonHtml("light", t("Flashlight"))}${touchButtonHtml("flare", t("Throw flare"), "<b></b>")}${touchButtonHtml("melee", t("Melee"))}</div>
    <div class="touch-combat">
      ${touchButtonHtml("aim", t("Aim down sights"))}${touchButtonHtml("fire", tx("weapon action", "Fire"))}${touchButtonHtml("jump", t("Jump or climb"))}${touchButtonHtml("crouch", t("Crouch"))}
    </div>
    <div class="touch-weapon">
      ${touchButtonHtml("swap", t("Next weapon"), "<span></span>")}${touchButtonHtml("reload", t("Reload"), "<b></b><small></small>")}
    </div>
    ${touchButtonHtml("use", t("Interact"), "<span></span>")}
    ${touchButtonHtml("bank", t("Bank combo bonus"), "<span></span>")}
    <div class="touch-bonus">
      ${touchButtonHtml("overdrive", t("Overdrive"), "<span></span>")}${touchButtonHtml("roulette", t("Weapon roulette"), "<span></span>")}
    </div>`;
  // Cast: the Cloudflare worker typings in this project shadow the DOM `append` overloads.
  (document.body as any).append(root);
  const buttons: Record<string, HTMLElement> = Object.fromEntries(
    [...root.querySelectorAll<HTMLElement>("[data-touch]")].map((button) => [button.dataset.touch, button]),
  );
  const stick = root.querySelector(".thumb-stick") as HTMLElement;
  const knob = stick.querySelector("i") as HTMLElement;
  const bonusRow = root.querySelector(".touch-bonus") as HTMLElement;
  const {
    fire: fireButton,
    aim: aimButton,
    crouch: crouchButton,
    swap: swapButton,
    reload: reloadButton,
    light: lightButton,
    flare: flareButton,
    bank: bankButton,
    overdrive: overdriveButton,
    roulette: rouletteButton,
    use: useButton,
  } = buttons;
  const ammoCount = reloadButton.querySelector("b") as HTMLElement;
  let hasMoved = false;
  let hasLooked = false;
  let shownPot = 0;

  /** Positions the thumb stick under the finger; pass null to release it. */
  function move(origin: TouchContact | null, offsetX = 0, offsetY = 0, running = false): void {
    if (!origin) {
      stick.classList.remove("held", "running");
      knob.style.transform = "";
      return;
    }
    if (!hasMoved) {
      root.classList.add("moved");
      hasMoved = true;
    }
    if (!stick.classList.contains("held")) {
      stick.style.setProperty("--sx", origin.x + "px");
      stick.style.setProperty("--sy", origin.y + "px");
      stick.classList.add("held");
    }
    stick.classList.toggle("running", running);
    knob.style.transform = "translate(" + offsetX + "px," + offsetY + "px)";
  }

  function look(): void {
    if (!hasLooked) {
      root.classList.add("looked");
      hasLooked = true;
    }
  }

  function update(game: any, toggles: TouchToggles): void {
    const { hud, arcade, score, weapon } = game;
    const prompt = TOUCH_USE_CAPTIONS[hud.prompt];
    const unlimited = game.arsenal.unlimited;
    setElementShown(useButton, prompt);
    buttons.jump.classList.toggle("ready", hud.prompt === "mantle");
    if (prompt) setTextIfChangedTouchControls(useButton.lastElementChild, prompt);
    setTextIfChangedTouchControls(swapButton.lastElementChild, WEAPON_SHORT_LABELS[weapon.weapon] || tx("weapon button", "Swap"));
    setTextIfChangedTouchControls(ammoCount, unlimited ? "∞" : String(hud.ammo).padStart(2, "0"));
    setTextIfChangedTouchControls(reloadButton.lastElementChild, unlimited ? "" : "/ " + String(hud.reserve).padStart(2, "0"));
    reloadButton.classList.toggle("low", !unlimited && hud.ammo <= Math.ceil(hud.capacity * 0.18));
    reloadButton.classList.toggle("busy", !!hud.reload);
    setTextIfChangedTouchControls(flareButton.lastElementChild, hud.flareCooldown > 0 ? formatCeilSeconds(hud.flareCooldown) : String(hud.flares));
    flareButton.classList.toggle("unavailable", !hud.flareReady);
    setAriaPressed(lightButton, !!hud.flashlight);
    setAriaPressed(aimButton, toggles.aim);
    setAriaPressed(crouchButton, toggles.crouch);
    fireButton.classList.toggle("firing", toggles.firing);
    const showBonus = arcade && hud.phase !== "break" && (!game.line.last || game.line.assault);
    setElementShown(bonusRow, showBonus);
    setElementShown(bankButton, showBonus && score.pot);
    if (!showBonus) return;
    if (score.pot && shownPot !== score.pot) {
      shownPot = score.pot;
      setTextIfChangedTouchControls(bankButton.lastElementChild, t("Bank +{points}", { points: formatNumber(score.pot) }));
    }
    const { overdrive, charge, roulette, cooldown } = arcade;
    overdriveButton.classList.toggle("ready", overdrive > 0 || charge >= 100);
    setTextIfChangedTouchControls(
      overdriveButton.lastElementChild,
      overdrive > 0 ? formatCeilSeconds(overdrive) : charge >= 100 ? tx("Overdrive charge", "Ready") : charge ? formatChargePercent(charge) : "×8",
    );
    rouletteButton.classList.toggle("ready", !!roulette);
    rouletteButton.classList.toggle("unavailable", !roulette && cooldown > 0);
    setTextIfChangedTouchControls(
      rouletteButton.lastElementChild,
      roulette
        ? WEAPON_SHORT_LABELS[roulette.weapon] + " " + roulette.kills + "/3 " + formatCeilSeconds(roulette.remaining)
        : cooldown
          ? formatCeilSeconds(cooldown)
          : tx("roulette button", "Roll"),
    );
  }

  function show(settings: TouchSettings): void {
    root.hidden = false;
    root.style.setProperty("--ink-strength", settings.touchOpacity);
    root.classList.toggle("walk-only", !settings.touchSprint);
  }

  return { root: root, move: move, look: look, update: update, show: show };
}

/** Converts a thumb-stick drag (pixels) into movement, with a dead zone and a sprint threshold. */
export function thumbStickToMovement(dragX: number, dragY: number, radius: number, wasSprinting = false): ThumbStickMove {
  const length = Math.hypot(dragX, dragY);
  if (length < radius * 0.09) return { forward: 0, right: 0, sprint: false };
  const strength = Math.min(1, (length / radius - 0.09) / 0.77);
  const forward = (-dragY / length) * strength;
  const sprint = forward > (wasSprinting ? 0.5 : 0.66) && length > radius * (wasSprinting ? 1 : 1.24);
  return { forward: forward, right: (dragX / length) * strength, sprint: sprint };
}

/** Converts a look drag (pixels) into yaw and pitch deltas. */
export function touchDragToLook(dragX: number, dragY: number, aimAmount: number, settings: TouchSettings): { x: number; y: number } {
  const scale = 0.0078 * settings.touchLook * (1 - aimAmount * (1 - settings.touchADS));
  return { x: dragX * scale, y: dragY * scale * (settings.touchInvert ? 0.78 : -0.78) };
}

/**
 * Touch input: tracks fingers on the overlay and merges them into the frame's input.
 * `onEnable` runs each time touch takes over from another input device.
 */
export function createTouchInput(hooks: any, settings: TouchSettings, onEnable: () => void) {
  const { viewport, game, mobile, preview } = hooks.touch;
  const overlay = createTouchOverlay();
  const autoFire = createTouchAutoFire();
  const contacts = new Map<number, TouchContact>();
  const tapped = new Set<string>();
  const toggles: TouchToggles = { aim: false, crouch: false, firing: false };
  let enabled = false;
  let lookDragX = 0;
  let lookDragY = 0;
  let moveContact: TouchContact | null = null;
  let lookContact: TouchContact | null = null;
  let fireContact: TouchContact | null = null;
  let stickMove = thumbStickToMovement(0, 0, 1);
  let aiming = false;
  let lastPointerWasTouch = false;
  let firingGlow = 0;
  let swallowClick = false;
  const sprinting = () => stickMove.sprint && settings.touchSprint && !toggles.crouch && !toggles.aim;

  function clear(): void {
    autoFire.clear();
    for (const contact of contacts.values()) contact.button?.classList.remove("down");
    contacts.clear();
    tapped.clear();
    lookContact = fireContact = moveContact = null;
    stickMove = thumbStickToMovement(0, 0, 1);
    aiming = toggles.aim = toggles.crouch = toggles.firing = false;
    lookDragX = lookDragY = firingGlow = 0;
    overlay.move(null);
  }

  function update(): void {
    if (enabled && !overlay.root.hidden) overlay.update(game, toggles);
  }

  function show(): void {
    if (!enabled || !hooks.active()) return;
    overlay.show(settings);
    update();
  }

  function hide(): void {
    overlay.root.hidden = true;
  }

  function leave(): void {
    if (enabled) {
      enabled = false;
      clear();
      hide();
      delete document.body.dataset.input;
    }
  }

  function enable(): void {
    if (enabled) return;
    onEnable();
    enabled = true;
    document.body.dataset.input = "touch";
    document.body.classList.add("touch-device");
    hooks.device?.("touch");
    show();
  }

  function onPointerDown(event: PointerEvent): void {
    swallowClick = false;
    const isTouch = event.pointerType === "touch" || event.pointerType === "pen";
    lastPointerWasTouch = isTouch;
    if (!isTouch && (!preview || event.pointerType !== "mouse" || event.button !== 0)) {
      if (event.pointerType === "mouse" && enabled) {
        leave();
        hooks.device?.("");
      }
      return;
    }
    if (hooks.maps?.active || document.pointerLockElement) return;
    enable();
    if (!hooks.active()) return;
    swallowClick = true;
    event.preventDefault();
    const button: HTMLElement | null | undefined = (event.target as any).closest?.("[data-touch]");
    const action = button?.dataset.touch;
    if (action === "pause") {
      hooks.pause();
      return;
    }
    if (contacts.has(event.pointerId) || button?.classList.contains("down")) return;
    const contact: TouchContact = { x: event.clientX, y: event.clientY, button: button };
    if (button) {
      if (action === "fire") {
        fireContact = contact;
        tapped.add(action);
        aiming = true;
      } else if (action === "aim") {
        toggles.aim = !toggles.aim;
        aiming = true;
        if (!lookContact) lookContact = contact;
      } else if (action === "crouch") {
        toggles.crouch = !toggles.crouch;
      } else {
        tapped.add(action as string);
      }
      button.classList.add("down");
    } else if (event.clientX < viewport.width * 0.5 && !moveContact) {
      moveContact = contact;
      contact.radius = Math.min(60, Math.max(35, Math.min(viewport.width, viewport.height) * 0.114));
      overlay.move(contact);
    } else if (!lookContact) {
      lookContact = contact;
      aiming = true;
      overlay.look();
    } else return;
    contacts.set(event.pointerId, contact);
    try {
      (event.target as any).setPointerCapture(event.pointerId);
    } catch {}
  }

  function onPointerMove(event: PointerEvent): void {
    const contact = contacts.get(event.pointerId);
    if (!contact) return;
    if (event.cancelable) event.preventDefault();
    const dragX = event.clientX - contact.x;
    const dragY = event.clientY - contact.y;
    if (contact === moveContact) {
      stickMove = thumbStickToMovement(dragX, dragY, contact.radius as number, stickMove.sprint);
      const clamp = Math.min(1, (contact.radius as number) / Math.max(1, Math.hypot(dragX, dragY)));
      overlay.move(contact, dragX * clamp, dragY * clamp, sprinting());
    } else if (contact === lookContact || contact === fireContact) {
      lookDragX += dragX;
      lookDragY += dragY;
      contact.x = event.clientX;
      contact.y = event.clientY;
      if (dragX || dragY) overlay.look();
    }
  }

  function onPointerEnd(event: Event): void {
    const contact = contacts.get((event as PointerEvent).pointerId);
    if (!contact) return;
    if (event.cancelable) event.preventDefault();
    contacts.delete((event as PointerEvent).pointerId);
    contact.button?.classList.remove("down");
    if (moveContact === contact) {
      moveContact = null;
      stickMove = thumbStickToMovement(0, 0, 1);
      overlay.move(null);
    }
    if (lookContact === contact) lookContact = null;
    if (fireContact === contact) fireContact = null;
    // A cancelled touch (anything but a clean lift) also undoes what the press started.
    if (event.type !== "pointerup") {
      if (contact.button?.dataset.touch === "aim") toggles.aim = false;
      if (contact.button) tapped.delete(contact.button.dataset.touch as string);
      if (!lookContact && !fireContact) {
        lookDragX = lookDragY = 0;
        aiming = false;
        autoFire.clear();
      }
    }
  }

  /** Overrides the frame input with the touch state when touch is the active device. */
  function mix(input: any, dt: number, aimAmount: number, loadout: any): any {
    if (!enabled || overlay.root.hidden) return input;
    input.right = stickMove.right;
    input.forward = stickMove.forward;
    input.aim = toggles.aim;
    input.crouch = toggles.crouch;
    input.sprint = sprinting();
    if (lookDragX || lookDragY) {
      const lookDelta = touchDragToLook(lookDragX, lookDragY, aimAmount, settings);
      input.lookX = lookDelta.x;
      input.lookY = lookDelta.y;
      lookDragX = lookDragY = 0;
    }
    for (const action of tapped) {
      if (action === "swap" && loadout)
        input.select = 1 + (((loadout.swap?.slot ?? loadout.current) + 1) % loadout.slots.length);
      else input[action] = true;
    }
    tapped.clear();
    if (fireContact) input.fire = true;
    if (aiming && (settings.touchFire === "target" || (settings.touchFire === "ads" && input.aim && aimAmount > 0.75)))
      autoFire.apply(game, input, dt);
    firingGlow = input.fire ? 0.068 : Math.max(0, firingGlow - dt);
    toggles.firing = firingGlow > 0;
    return input;
  }

  window.addEventListener(
    "click",
    (event) => {
      if (!swallowClick || !event.detail) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
  window.addEventListener(
    "touchstart",
    (event) => {
      if (swallowClick && event.cancelable) event.preventDefault();
    },
    { passive: false, capture: true },
  );
  window.addEventListener("pointerdown", onPointerDown, { passive: false, capture: true });
  window.addEventListener("pointermove", onPointerMove, { passive: false, capture: true });
  for (const eventName of ["pointerup", "pointercancel", "lostpointercapture"])
    window.addEventListener(eventName, onPointerEnd, true);
  if (mobile || preview) enable();
  return {
    clear: clear,
    hide: hide,
    show: show,
    leave: leave,
    mix: mix,
    update: update,
    get enabled() {
      return enabled;
    },
    get syntheticMouse() {
      return lastPointerWasTouch || (preview && enabled);
    },
  };
}
