import { ARCADE_PERKS } from '../core/arcade-perks-combo-scoring';
import { formatScoreNumber } from './arcade-score-hud';
import { applyBindingCaptions } from './gamepad-input-controller';
import { onControlLabelsChange } from './key-bindings';
import { padButtonLabels } from './pad-button-labels';
import { t, tx } from '../i18n';

/** SVG path data of the upgrade ticket icons, by perk icon name. */
export const UPGRADE_ICON_PATHS: Record<string, string> = {
  rounds: "M8 39V19l5-9 5 9v20ZM8 23h10M8 34h10M25 39V14l5-9 5 9v25ZM25 18h10M25 34h10",
  grip: "M11 22V11a3 3 0 0 1 6 0v9M17 18V7a3 3 0 0 1 6 0v13M23 20V9a3 3 0 0 1 6 0v13M29 22V13a3 3 0 0 1 6 0v15l-5 8v5H14v-5L5 26a3 3 0 0 1 4-4l7 4h6l4 5M14 36h16",
  speed: "M22 8a16 16 0 1 1-11 28M22 8l4-4M22 8l5 4M21 24l10-9M4 18h12M7 24h7M3 30h15",
  clock: "M23 9a16 16 0 1 1 0 32 16 16 0 0 1 0-32ZM23 9V4M19 4h8M35 13l3-3M23 16v9l6 4",
  bank: "M4 14 23 4l19 10v3H4ZM9 21v12M18 21v12M28 21v12M37 21v12M6 36h34M3 41h40",
  bolt: "M27 3 8 26h13l-3 16 20-25H25z",
  cross: "M16 5h14v11h11v14H30v11H16V30H5V16h11Z",
  flare: "M15 22l9-4 9 20-9 4ZM18 27l8-4M22 36l8-4M11 18l-7-2M14 12l-6-8M20 12l3-9M26 15l11-6M30 20l11 2",
  die: "M7 6h32v34H7ZM14 13h2v2h-2ZM30 13h2v2h-2ZM22 22h2v2h-2ZM14 31h2v2h-2ZM30 31h2v2h-2Z",
  target:
    "M23 7a16 16 0 1 1 0 32 16 16 0 0 1 0-32ZM23 17a6 6 0 1 1 0 12 6 6 0 0 1 0-12ZM3 23h9M34 23h9M23 3v9M23 34v9",
};

export const upgradeIconSvg = (iconName: string): string =>
  '<svg viewBox="0 0 46 46" aria-hidden="true" stroke="currentColor" stroke-width="3" stroke-linejoin="round" fill="none"><path d="' +
  UPGRADE_ICON_PATHS[iconName] +
  '"/></svg>';

export const padTicketNumber = (value: number | string): string => String(value).padStart(2, '0');

/** Markup of one upgrade ticket; `slot` is its 1-based position in the hand. */
export function renderUpgradeTicket(game: any, perkId: string, slot: number): string {
  const perk = ARCADE_PERKS[perkId];
  const nextRank = (game.arcade.perks[perkId] || 0) + 1;
  const rankLabel = perk.cap
    ? t('Rank {rank} / {cap}', { rank: padTicketNumber(nextRank), cap: padTicketNumber(perk.cap) })
    : t('Single use');
  const wave = game.arcade.draft.wave;
  const description =
    perkId === 'credit'
      ? t('Secure {points} points immediately.', { points: formatScoreNumber(1e3 * wave) })
      : perkId === 'charge'
        ? t('Store a full Overdrive charge. Press {key} to use it.', { key: '<span data-binding="overdrive"></span>' })
        : perk.desc;
  return (
    '<button data-ticket="' +
    slot +
    '"><span class="stub"><b>' +
    slot +
    '</b><span>' +
    perk.group +
    '</span><i aria-hidden="true"></i></span><span class="print">' +
    upgradeIconSvg(perk.icon) +
    '<strong>' +
    perk.name +
    '</strong><span>' +
    description +
    '</span></span><span class="stub tail">' +
    rankLabel +
    '<i>' +
    tx('pick this upgrade', 'Choose') +
    '  ›</i></span></button>'
  );
}

/** Builds the between-waves upgrade draft screen inside `parent`. */
export function createUpgradeDraftScreen(parent: any, actions: any) {
  const section = document.createElement('section');
  section.id = 'draft';
  section.hidden = true;
  section.setAttribute('aria-labelledby', 'draftTitle');
  parent.append(section);
  let padGlyphs: any = null;
  function setDevice(glyphs: any): void {
    padGlyphs = glyphs;
    applyBindingCaptions(section, glyphs);
    const hint = section.querySelector('.hint');
    if (hint)
      hint.textContent =
        document.body.dataset.input === 'touch'
          ? t('Tap a ticket to choose')
          : glyphs
            ? '← →   ' + tx('move between upgrades', 'Select') + '    /    ' + glyphs.a + '   ' + tx('pick this upgrade', 'Choose')
            : t('Choose 1 / 2 / 3 to continue');
  }
  function show(game: any): void {
    const { wave, hand } = game.arcade.draft;
    const nextWave = wave + 1;
    const nextWaveLabel =
      nextWave % 5 === 0
        ? t('Last Train · Survive 60 seconds')
        : nextWave % 4 === 0 || nextWave % 5 === 1
          ? t('The Inspector')
          : nextWave % 3 === 0
            ? t('Runner rush')
            : t('Platform assault');
    const reportTitle = game.arcade.untouched ? t('Perfect wave') : t('Wave clear');
    const score = game.score;
    section.innerHTML =
      '<div class="draft-sheet"><div class="report"><span class="line">9</span>' +
      reportTitle +
      '<s></s><b>' +
      padTicketNumber(wave) +
      '</b>  /  ' +
      t('{points} pts', { points: formatScoreNumber(score.total) }) +
      '</div><h2 id="draftTitle">' +
      t('Choose an upgrade') +
      '</h2><div class="next">' +
      t('Wave {wave}', { wave: padTicketNumber(nextWave) }) +
      '<i></i>' +
      nextWaveLabel +
      '</div><div class="tickets">' +
      hand.map((perkId: string, index: number) => renderUpgradeTicket(game, perkId, index + 1)).join('') +
      '</div><div class="ledger"><span>' +
      t('Health') +
      ' <b>' +
      Math.ceil(game.player.health) +
      '</b></span><span>' +
      tx('combo count', 'Chain') +
      ' <b>' +
      score.combo +
      '</b></span><span>' +
      tx('unbanked bonus points', 'At risk') +
      ' <b>' +
      formatScoreNumber(score.pot) +
      '</b></span><span class="hint">' +
      t('Choose 1 / 2 / 3 to continue') +
      '</span></div></div>';
    setDevice(padGlyphs);
    section.hidden = false;
    const tickets = [...section.querySelectorAll('[data-ticket]')] as HTMLElement[];
    for (const ticket of tickets) {
      ticket.onclick = () => actions.pick(Number(ticket.dataset.ticket));
      ticket.onfocus = () => {
        for (const other of tickets) other.classList.toggle('selected', other === ticket);
      };
      ticket.onpointermove = () => {
        if (ticket !== document.activeElement) ticket.focus({ preventScroll: true });
      };
    }
    tickets[0].focus({ preventScroll: true });
  }
  function key(event: KeyboardEvent): void {
    if (/^Digit[123]$/.test(event.code)) {
      event.preventDefault();
      actions.pick(Number(event.code.slice(-1)));
    } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.code)) {
      event.preventDefault();
      const tickets = [...section.querySelectorAll('[data-ticket]')] as HTMLElement[];
      const focused = tickets.indexOf(document.activeElement as HTMLElement);
      const direction = event.code === 'ArrowLeft' || event.code === 'ArrowUp' ? -1 : 1;
      tickets[(focused + direction + 3) % 3].focus();
    }
  }
  onControlLabelsChange(() => {
    if (!section.hidden) setDevice(padButtonLabels(document.body.dataset.pad));
  });
  return {
    show: show,
    key: key,
    device: setDevice,
    close() {
      section.hidden = true;
    },
  };
}
