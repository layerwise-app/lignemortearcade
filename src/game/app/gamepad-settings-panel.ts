import { isRemappablePadShape } from './gamepad-remap-capture';
import { PAD_BUTTON_LABELS, detectPadLayout } from './gamepad-input-controller';

export const padSetupElementById = (id: string): any => document.getElementById(id);

/**
 * The 20 controller setup steps, in capture order: `[control, glyph key or motion, action]`.
 * The second entry is looked up in the button glyphs of the layout and shown as is when absent.
 */
export const PAD_SETUP_STEPS: string[][] = [
  ["Left stick", "Push right", "Move sideways"],
  ["Left stick", "Push down", "Move forward and back"],
  ["Right stick", "Push right", "Turn"],
  ["Right stick", "Push down", "Look up and down"],
  ["Lower face button", "a", "Jump  /  Confirm"],
  ["Right face button", "b", "Crouch  /  Back"],
  ["Left face button", "x", "Reload  /  Use"],
  ["Upper face button", "y", "Previous weapon"],
  ["Left shoulder", "lb", "Throw flare  /  Previous tab"],
  ["Right shoulder", "rb", "Bank bonus  /  Next tab"],
  ["Left trigger", "lt", "Aim down sights"],
  ["Right trigger", "rt", "Fire"],
  ["Left menu button", "view", "Toggle HUD  /  Controls"],
  ["Right menu button", "start", "Pause  /  Resume"],
  ["Click left stick", "ls", "Sprint"],
  ["Click right stick", "rs", "Melee"],
  ["D-pad", "Up", "Overdrive"],
  ["D-pad", "Down", "Weapon roulette"],
  ["D-pad", "Left", "Flashlight"],
  ["D-pad", "Right", "Next weapon"],
];

/**
 * Builds the controller setup dialog (the 20-step remap wizard) and wires the
 * "Set up" / "Reset layout" buttons and the device picker of the gamepad panel.
 */
export function createPadSetupDialog(preferences: any, host: any, previewTemplate: any, applyGlyphs: any) {
  const maps = host.maps;
  const deviceSelect = padSetupElementById('mapDevice');
  const mapButton = padSetupElementById('mapPad');
  const resetButton = padSetupElementById('resetPad');
  const dialog = document.createElement('dialog');
  dialog.id = 'padSetup';
  dialog.setAttribute('aria-labelledby', 'padTarget');
  dialog.setAttribute('aria-describedby', 'padInstruction');
  dialog.innerHTML = `
    <header><b>Controller setup</b><span id="padStep"></span></header>
    <progress value="0" max="20" aria-label="Controls assigned"></progress>
    <div class="map-body">
      <div class="map-copy" aria-live="polite">
        <h3 id="padTarget"></h3><strong id="padAction"></strong>
        <p id="padInstruction"></p>
      </div>
      <div class="map-example" aria-hidden="true"></div>
    </div>
    <div class="map-actions">
      <button id="cancelPad">Cancel</button>
      <button id="undoPad">Back one</button>
      <button id="skipPad">Skip</button>
      <button id="savePad">Save layout</button>
    </div>
    <p id="padExit"></p>`;
  padSetupElementById('deck').appendChild(dialog);
  const progressBar: any = dialog.querySelector('progress');
  const demoPreview = previewTemplate.cloneNode(true);
  for (const element of demoPreview.querySelectorAll('[id]')) element.id = 'demo' + element.id;
  (dialog.querySelector('.map-example') as any).append(demoPreview);
  const saveButton = padSetupElementById('savePad');
  const undoButton = padSetupElementById('undoPad');
  const skipButton = padSetupElementById('skipPad');
  const cancelButton = padSetupElementById('cancelPad');
  let selectedPad: any;
  let availablePads: any[] = [];
  let seenRevision = -1;
  let userPicked = false;
  let lastActiveIndex = -1;
  let glyphs: any;
  let shownStepKey = '';
  let message = '';
  /** Refreshes the device picker and buttons; returns the help message to show, if any. */
  function sync(activeIndex: number, connected: boolean): string {
    if (!maps) return '';
    if (seenRevision !== maps.revision) {
      const previousIndex = selectedPad?.index;
      seenRevision = maps.revision;
      availablePads = maps.available();
      deviceSelect.replaceChildren(
        ...availablePads.map((pad: any) => {
          const option = document.createElement('option');
          option.value = String(pad.index);
          option.textContent = 'P' + (pad.index + 1) + ' · ' + (pad.id || 'Gamepad').slice(0, 46);
          return option;
        }),
      );
      deviceSelect.hidden = availablePads.length < 2;
      if (userPicked && previousIndex != null) deviceSelect.value = String(previousIndex);
      if (selectedPad && !availablePads.some((pad: any) => pad.index === previousIndex && pad.id === selectedPad.id)) {
        message = '';
        userPicked = false;
      }
    }
    if (activeIndex !== lastActiveIndex) {
      lastActiveIndex = activeIndex;
      userPicked = false;
    }
    selectedPad =
      (userPicked && availablePads.find((pad: any) => pad.index === Number(deviceSelect.value))) ||
      availablePads.find((pad: any) => pad.index === activeIndex) ||
      availablePads[0];
    if (selectedPad) deviceSelect.value = String(selectedPad.index);
    mapButton.disabled = !selectedPad || !isRemappablePadShape(selectedPad);
    mapButton.textContent = selectedPad?.mapped ? 'Remap' : 'Set up';
    resetButton.hidden = !selectedPad?.mapped;
    return selectedPad
      ? mapButton.disabled
        ? 'This game needs a controller with two analog sticks, face buttons, shoulders, triggers and a D-pad.'
        : message ||
          (connected && selectedPad.index !== activeIndex
            ? 'Set up the selected gamepad. The diagram shows the active controller.'
            : connected && selectedPad.mapped
              ? 'Custom layout in use. Test inputs to check each assignment or restore the browser layout.'
              : '')
      : '';
  }
  deviceSelect.onchange = () => {
    userPicked = true;
    message = '';
    host.redrawPad();
  };
  /** Draws one step of the setup wizard. */
  function drawStep(step: any): void {
    const { index: stepIndex, phase, optional } = step;
    const stepKey = phase + stepIndex;
    if (shownStepKey === stepKey) return;
    shownStepKey = stepKey;
    dialog.dataset.phase = phase;
    dialog.dataset.step = stepIndex;
    const done = phase === 'done';
    const lost = phase === 'lost';
    const stepInfo = PAD_SETUP_STEPS[stepIndex];
    const highlightCode = done || lost ? -1 : stepIndex < 4 ? 10 + (stepIndex >> 1) : stepIndex - 4;
    for (const element of demoPreview.querySelectorAll('[data-code]')) {
      const highlighted = Number(element.dataset.code) === highlightCode;
      element.classList.toggle('pressed', highlighted);
      if (element.tagName === 'DIV') element.querySelector('i').style.width = highlighted ? '100%' : '0';
    }
    for (const side of ['Left', 'Right']) {
      const offset =
        (side === 'Left' ? 10 : 11) === highlightCode && stepIndex < 4 ? (stepIndex % 2 ? '0 29' : '29 0') : '0 0';
      padSetupElementById('demopad' + side).setAttribute('transform', 'translate(' + offset + ')');
    }
    progressBar.value = stepIndex;
    padSetupElementById('demopadLT').textContent = highlightCode === 6 ? '100%' : '0%';
    padSetupElementById('demopadRT').textContent = highlightCode === 7 ? '100%' : '0%';
    padSetupElementById('padStep').textContent = done
      ? 'Complete'
      : lost
        ? 'Interrupted'
        : String(stepIndex + 1).padStart(2, '0') + ' / 20';
    padSetupElementById('padTarget').textContent = lost ? 'Connection lost' : done ? 'Ready to play' : stepInfo[0];
    const actionText = done
      ? glyphs.a + '  Save    /    ' + glyphs.b + '  Cancel'
      : lost
        ? 'Setup stopped'
        : (glyphs[stepInfo[1]] || stepInfo[1]) + '   ·   ' + stepInfo[2];
    padSetupElementById('padAction').textContent = actionText;
    const instructions: Record<string, string> = {
      neutral: 'Let go of both sticks, triggers and buttons.',
      ready:
        stepIndex < 4
          ? 'Move this stick all the way in the direction shown.'
          : stepIndex === 10 || stepIndex === 11
            ? 'Pull the trigger all the way in.'
            : 'Press the highlighted control or your preferred button for this action.',
      release: 'Got it. Release to continue.',
      duplicate: 'Already assigned. Release and try another control, or go back one step.',
      done: step.skipped?.includes(14)
        ? 'Save this layout, then choose Auto sprint to run without a stick click.'
        : 'Save this layout for matching controllers in this browser.',
      lost: 'Reconnect and start again. Your previous layout is unchanged.',
    };
    padSetupElementById('padInstruction').textContent =
      instructions[phase] + (optional && phase === 'ready' ? ' Press ' + glyphs.b + ' to skip.' : '');
    saveButton.hidden = !done;
    cancelButton.textContent = lost ? 'Close' : 'Cancel';
    undoButton.hidden = lost;
    undoButton.disabled = !stepIndex && phase !== 'release';
    skipButton.hidden = !optional || lost;
    skipButton.disabled = phase !== 'ready';
    padSetupElementById('padExit').textContent = lost
      ? ''
      : selectedPad?.standard || selectedPad?.mapped
        ? 'Hold ' + glyphs.start + ' to cancel, or press Esc.'
        : 'Press Esc to cancel.';
    if (done) saveButton.focus({ preventScroll: true });
    else if (lost) cancelButton.focus({ preventScroll: true });
    else if ((document.activeElement as any)?.hidden || (document.activeElement as any)?.disabled)
      dialog.focus({ preventScroll: true });
  }
  /** Closes the dialog, saving the captured layout when `save` is set. */
  function finish(save: boolean = false): void {
    if (dialog.open) {
      if (save) {
        const saved = maps.save();
        if (!saved) return;
        message =
          saved === 'session'
            ? 'Layout active for this session. Browser storage is unavailable.'
            : 'Layout saved. Choose Test inputs to check your controls.';
      } else maps.cancel();
      dialog.close();
      host.rearm();
      host.redrawPad();
      if (mapButton.disabled) padSetupElementById('back').focus();
      else mapButton.focus();
    }
  }
  mapButton.onclick = () => {
    if (!selectedPad || !maps?.start(selectedPad.index)) return;
    host.rearm();
    message = '';
    shownStepKey = '';
    const layout = detectPadLayout(selectedPad.id, preferences.padLayout);
    glyphs = PAD_BUTTON_LABELS[layout];
    applyGlyphs(demoPreview, layout, 'demo');
    dialog.showModal();
    drawStep({ index: 0, phase: 'neutral' });
    padSetupElementById('padTarget').tabIndex = -1;
    padSetupElementById('padTarget').focus({ preventScroll: true });
  };
  dialog.oncancel = (event: Event) => {
    event.preventDefault();
    finish();
  };
  undoButton.onclick = () => maps.undo();
  skipButton.onclick = () => maps.skip();
  cancelButton.onclick = () => finish();
  saveButton.onclick = () => finish(true);
  resetButton.onclick = () => {
    if (!selectedPad?.mapped) return;
    const result = maps.reset(selectedPad.index);
    if (result) {
      host.rearm();
      message = result === 'session' ? 'Layout reset for this session.' : 'Custom layout removed.';
      host.redrawPad();
      mapButton.focus();
    }
  };
  /** Feeds one capture progress report from the remapper into the dialog. */
  function step(progress: any): void {
    if (!(!progress || !dialog.open)) {
      if (progress.quit || progress.back) return finish();
      if (progress.confirm) return finish(true);
      drawStep(progress);
    }
  }
  return {
    sync: sync,
    step: step,
    close() {
      finish();
      message = '';
      userPicked = false;
    },
    clearMessage() {
      message = '';
    },
  };
}

/** Display names of the button prompt layouts. */
export const PAD_LAYOUT_NAMES: Record<string, string> = { xbox: 'Xbox', ps: 'PlayStation', switch: 'Switch' };

/** Glyph key of each standard button code 0-11. */
export const PAD_BUTTON_GLYPH_KEYS = ['a', 'b', 'x', 'y', 'lb', 'rb', 'lt', 'rt', 'view', 'start', 'ls', 'rs'];

/** Input sample of a controller at rest. */
export const PAD_REST_SAMPLE = { x: 0, y: 0, rx: 0, ry: 0, lt: 0, rt: 0, buttons: 0 };

export const padMonitorElementById = (id: string): any => document.getElementById(id);

export const setTextIfChangedGamepadSettings = (element: any, text: string): void => {
  if (element.textContent !== text) element.textContent = text;
};

/** SVG group tagged with the standard button code it lights up for. */
export const padDiagramCodeGroup = (code: number, inner: string): string => '<g data-code="' + code + '">' + inner + '</g>';

/** SVG of one analog stick well; `side` is "Left" or "Right". */
export const padDiagramStickWell = (code: number, side: string): string => `
  <g id="well${side}">
    <circle r="42" class="well"/>
    <path d="M0-42v8M0 42v-8M-42 0h8M42 0h-8" class="tick"/>
    <circle r="31" fill="none" class="orbit"/>
    <circle class="quiet" r="4.65"/>
    <g id="pad${side}" transform="translate(0 0)">
      ${padDiagramCodeGroup(code, '<circle r="12"/><circle class="nub" r="2"/>')}
    </g>
    <text y="55" data-glyph="${code}" class="stick-label"/>
  </g>`;

/** SVG of one round face button at the given position. */
export const padDiagramFaceButton = (code: number, x: number, y: number): string =>
  padDiagramCodeGroup(code, '<g transform="translate(' + x + ' ' + y + ')"><circle r="15"/><text data-glyph="' + code + '"/></g>');

/** SVG of the four D-pad arms (button codes 12-15). */
export const PAD_DIAGRAM_DPAD_SVG = [0, 180, -90, 90]
  .map((angle, index) =>
    padDiagramCodeGroup(index + 12, '<path transform="rotate(' + angle + ')" d="M-11 -33H11V-13L0 -4L-11 -13Z"/>'),
  )
  .join('');

/** Markup of one analog trigger meter; `side` is "LT" or "RT". */
export const padDiagramTriggerMeter = (code: number, side: string): string =>
  `<div data-code="${code}"><b data-glyph="${code}"></b><span><i></i></span><strong id="pad${side}">0%</strong></div>`;

/** Markup of the live controller diagram. */
export const PAD_DIAGRAM_HTML = `
  <div class="pad-analog">${padDiagramTriggerMeter(6, "LT")}${padDiagramTriggerMeter(7, "RT")}</div>
  <svg viewBox="0 0 500 284" aria-hidden="true" class="pad-drawing">
    <path class="shell" d="M107 32Q69 37 55 83C39 137 22 202 30 245Q37 277 62 270C88 263 116 225 141 210Q151 205 174 205H326Q349 205 359 210C384 225 412 263 438 270Q463 277 470 245C478 202 461 137 445 83Q431 37 393 32L356 34Q342 39 318 39H182Q158 39 144 34Z"/>
    <path class="seams" d="M44 226Q60 180 99 148M456 226Q440 180 401 148M187 54H313M221 188H279"/>
    ${[0, 1].map((right) => padDiagramCodeGroup(4 + right, '<g transform="translate(' + (right ? 389 : 111) + ' 14)"><rect x="-41" y="-10" width="82" height="20" rx="5"/><text data-glyph="' + (4 + right) + '"/></g>')).join("")}
    ${[0, 1].map((right) => padDiagramCodeGroup(8 + right, '<g transform="translate(' + (right ? 291 : 209) + ' 94)"><rect x="-28" y="-11" width="56" height="22" rx="10"/><text data-glyph="' + (8 + right) + '"/></g>')).join("")}
    <g id="padCross">${PAD_DIAGRAM_DPAD_SVG}</g>
    ${padDiagramStickWell(10, "Left")}${padDiagramStickWell(11, "Right")}
    ${padDiagramFaceButton(0, 386, 138)}${padDiagramFaceButton(1, 419, 105)}${padDiagramFaceButton(2, 353, 105)}${padDiagramFaceButton(3, 386, 72)}
  </svg>`;

/**
 * Builds the gamepad section of the settings drawer: connection status, the live
 * controller diagram, input and vibration tests, and the setup dialog.
 */
export function createGamepadSettingsPanel(preferences: any, host: any) {
  const connectButton = padMonitorElementById('padConnect');
  const monitor = document.createElement('section');
  monitor.id = 'padMonitor';
  monitor.setAttribute('aria-labelledby', 'padStatus');
  monitor.hidden = true;
  monitor.innerHTML = `
    <div class="pad-heading"><h3 id="padStatus" role="status"></h3><span id="padProfile"></span></div>
    <div class="pad-preview">${PAD_DIAGRAM_HTML}</div>
    <p id="padHelp" role="status"></p>
    <select id="mapDevice" aria-label="Controller to set up" hidden></select>
    <div class="pad-tools">
      <button id="testPad">Test inputs</button><button id="testRumble">Test vibration</button>
      <button id="mapPad">Set up</button><button id="resetPad" hidden>Reset layout</button>
    </div>`;
  padMonitorElementById('list').after(monitor);
  const codeElements: any[] = [...monitor.querySelectorAll('[data-code]')];
  const setup = createPadSetupDialog(
    preferences,
    { maps: host.maps, rearm: host.rearm, redrawPad: redraw },
    monitor.querySelector('.pad-preview'),
    applyGlyphs,
  );
  const deadzoneRings = [...monitor.querySelectorAll('.quiet')];
  const triggerReadouts = [padMonitorElementById('padLT'), padMonitorElementById('padRT')];
  const stickNubs = [padMonitorElementById('padLeft'), padMonitorElementById('padRight')];
  const connectLabel = connectButton.querySelector('span');
  const connectHint = connectButton.querySelector('small');
  let status: any = { state: 'idle', index: -1, count: 0 };
  let visible = false;
  let drawnLayout = '';
  let drawnButtons = -1;
  let rumbleTestRunning = false;
  let generation = 0;
  let testing = false;
  let disconnected = false;
  const isConnected = () => status.state === 'active' || status.state === 'ready';
  const currentLayout = () =>
    preferences.padLayout !== 'auto' && PAD_BUTTON_LABELS[preferences.padLayout] ? preferences.padLayout : status.layout || 'xbox';
  function moveStick(nub: any, x: number, y: number): void {
    const scale = 31 / Math.max(1, Math.hypot(x, y));
    const transform =
      'translate(' + Math.round(x * scale * 10) / 10 + ' ' + Math.round(y * scale * 10) / 10 + ')';
    if (nub.getAttribute('transform') !== transform) nub.setAttribute('transform', transform);
  }
  function drawTrigger(triggerIndex: number, value: number): void {
    const percent = Math.round(value * 100) + '%';
    const readout = triggerReadouts[triggerIndex];
    if (readout.textContent !== percent) {
      readout.textContent = percent;
      readout.previousElementSibling.firstElementChild.style.width = percent;
    }
  }
  /** Shows one live input sample on the diagram. */
  function sample(input: any): void {
    if (visible) {
      if (drawnButtons !== input.buttons) {
        drawnButtons = input.buttons;
        for (const element of codeElements)
          element.classList.toggle('pressed', !!(drawnButtons & (1 << element.dataset.code)));
      }
      moveStick(stickNubs[0], input.x, input.y);
      moveStick(stickNubs[1], input.rx, input.ry);
      drawTrigger(0, input.lt);
      drawTrigger(1, input.rt);
    }
  }
  /** Labels a controller diagram with the glyphs of a layout and arranges its sticks. */
  function applyGlyphs(root: any, layout: string, idPrefix: string = ''): void {
    const layoutGlyphs = PAD_BUTTON_LABELS[layout];
    for (const element of root.querySelectorAll('[data-glyph]'))
      setTextIfChangedGamepadSettings(element, layoutGlyphs[PAD_BUTTON_GLYPH_KEYS[element.dataset.glyph]]);
    const symmetricSticks = layout === 'ps';
    padMonitorElementById(idPrefix + 'wellLeft').setAttribute(
      'transform',
      symmetricSticks ? 'translate(187 169)' : 'translate(111 98)',
    );
    padMonitorElementById(idPrefix + 'wellRight').setAttribute('transform', 'translate(313 169)');
    padMonitorElementById(idPrefix + 'padCross').setAttribute(
      'transform',
      symmetricSticks ? 'translate(111 98)' : 'translate(187 169)',
    );
  }
  function redraw(): void {
    const { state, count } = status;
    const layout = currentLayout();
    const layoutName = PAD_LAYOUT_NAMES[layout];
    const connected = isConnected();
    const connectHints: Record<string, string> = {
      idle: "Press a controller button",
      ready: "Press a button to play",
      active: "Controller settings",
      blocked: "Open the game in a browser tab",
      unavailable: "Gamepad API unavailable",
      unsupported: "Set up your controller",
    };
    connectButton.dataset.state = state;
    setTextIfChangedGamepadSettings(
      connectLabel,
      connected
        ? layoutName + ' · ' + (state === 'active' ? 'Active' : 'Connected')
        : disconnected
          ? 'Controller disconnected'
          : 'Gamepad',
    );
    setTextIfChangedGamepadSettings(connectHint, connectHints[state]);
    if (!visible) return;
    monitor.dataset.state = state;
    if (drawnLayout !== layout) {
      applyGlyphs(monitor, layout);
      drawnLayout = layout;
    }
    for (const ring of deadzoneRings) ring.setAttribute('r', String(31 * preferences.deadzone));
    const headings: Record<string, string> = {
      idle: disconnected ? "Controller disconnected" : "Connect a controller",
      ready: "Controller connected",
      active: "Controller active",
      blocked: "Controller access blocked",
      unavailable: "Controller unavailable",
      unsupported: "Setup required",
    };
    setTextIfChangedGamepadSettings(padMonitorElementById('padStatus'), headings[state]);
    setTextIfChangedGamepadSettings(
      padMonitorElementById('padProfile'),
      connected ? (count > 1 ? 'P' + (status.index + 1) + ' · ' : '') + layoutName : '',
    );
    const helpTexts: Record<string, string> = {
      idle: "Connect via USB or Bluetooth. Focus this window, then press and release a controller button.",
      ready:
        "Press a button to switch to the controller. The rings show how much stick movement is ignored.",
      active:
        "The inner rings show the dead zone. Use Test inputs to check the controls without moving through menus.",
      unsupported:
        "Your browser did not map this controller. Choose Set up to assign the sticks and buttons.",
      blocked:
        "Open the game directly in a browser tab and allow gamepad access. You can still play with the keyboard.",
      unavailable:
        "Open the game in a recent desktop browser using HTTPS or localhost. Keyboard and mouse are still available.",
    };
    const rumbleButton = padMonitorElementById('testRumble');
    rumbleButton.disabled = !connected || !status.rumble || !preferences.rumble;
    rumbleButton.title = connected
      ? status.rumble
        ? preferences.rumble
          ? 'Send one short pulse'
          : 'Enable vibration first'
        : 'Vibration unavailable on this device'
      : 'Connect a controller';
    padMonitorElementById('testPad').disabled = !connected;
    padMonitorElementById('mapPad').disabled = !connected && state !== 'unsupported';
    const setupMessage = setup.sync(status.index, connected);
    setTextIfChangedGamepadSettings(
      padMonitorElementById('padHelp'),
      testing
        ? 'Press ' + PAD_BUTTON_LABELS[layout].start + ' or Escape to return.'
        : connected && preferences.rumble && !status.rumble
          ? 'Vibration is unavailable on this device. Use Test inputs to check the sticks and buttons.'
          : setupMessage || helpTexts[state],
    );
    if (!connected) sample(PAD_REST_SAMPLE);
  }
  function show(shown: boolean): void {
    visible = shown;
    monitor.hidden = !shown;
    if (shown) redraw();
    else {
      ++generation;
      setTesting(false);
      setup.close();
    }
  }
  /** Takes a new connection status from the gamepad reader. */
  function report(nextStatus: any): void {
    disconnected = nextStatus.state === 'idle' && (disconnected || isConnected());
    if (status.index !== nextStatus.index || status.layout !== nextStatus.layout) {
      ++generation;
      if (testing) setTesting(false);
    }
    status = nextStatus;
    redraw();
  }
  function setTesting(on: boolean): void {
    if (testing !== on) {
      testing = on;
      if (on) setup.clearMessage();
      padMonitorElementById('testPad').setAttribute('aria-pressed', String(on));
      padMonitorElementById('testPad').textContent = on ? 'End test' : 'Test inputs';
      redraw();
    }
  }
  padMonitorElementById('testPad').onclick = () => setTesting(!testing);
  padMonitorElementById('testPad').onblur = () => setTesting(false);
  padMonitorElementById('testRumble').onclick = async () => {
    if (rumbleTestRunning || testing) return;
    const testGeneration = ++generation;
    rumbleTestRunning = true;
    const sent = await host.testRumble();
    rumbleTestRunning = false;
    if (testGeneration === generation && visible)
      setTextIfChangedGamepadSettings(
        padMonitorElementById('padHelp'),
        sent ? 'Vibration test sent.' : 'The browser could not vibrate this controller.',
      );
  };
  redraw();
  return {
    report: report,
    sample: sample,
    show: show,
    refresh: redraw,
    step: setup.step,
    get layout() {
      return status.layout;
    },
    get disconnected() {
      return disconnected;
    },
    /** While testing inputs, swallows menu keys; Start or Escape ends the test. */
    intercept(key: string): boolean {
      if (testing) {
        if (key === 'start' || key === 'escape') setTesting(false);
        return true;
      }
      return false;
    },
  };
}
