import { TROPHY_ICON_SVG, formatScoreNumber, isPracticeRun } from './arcade-score-hud';
import { REPLAY_MAX_BYTES, createReplayRecorder, dailyChallengeBonusForDay, formatUtcDay } from '../core/daily-challenge-replay-codec';
import { applyBindingCaptions } from './gamepad-input-controller';
import type { KeyAction } from './key-bindings';
import { DEFAULT_PLAYER_NAME, PLAYER_NAME_MAX_LENGTH, playerNameOrDefault, sanitizePlayerName } from '../player-name';
import { formatNumber, t, tx } from '../i18n';

/** The letter that marks a Hard mode run in the tables; the caption below them explains it. */
const HARD_MODE_MARK = 'H';

/** One saved run in the personal or station high-score table. */
interface ScoreRecord {
  id?: string;
  total: number;
  combo: number;
  kills: number;
  headshots?: number;
  wave: number;
  seconds?: number;
  name: string;
  difficulty?: string;
}

/** The run that just ended, while it can still be renamed and posted. */
interface PendingScoreEntry {
  row: ScoreRecord;
  old: number;
  rank: number;
  overlong: any;
  saved?: boolean;
  posting?: boolean;
  posted?: boolean;
}

/** Sort order of the tables: highest total, then combo, then wave. */
export const compareScoreRecords = (first: ScoreRecord, second: ScoreRecord): number =>
  second.total - first.total || second.combo - first.combo || second.wave - first.wave;

/** Drops malformed rows and returns the ten best, sorted. */
export const normalizeScoreRecords = (rows: any): ScoreRecord[] =>
  Array.isArray(rows)
    ? rows
        .filter(
          (row: any) =>
            row &&
            Number.isSafeInteger(row.total) &&
            row.total > 0 &&
            [row.combo, row.wave, row.kills].every(Number.isSafeInteger),
        )
        .sort(compareScoreRecords)
        .slice(0, 10)
    : [];

export const padTwoDigitsArcadeScore = (value: any): string => String(value).padStart(2, '0');

export const renderScoreTableHtml = (
  rows: ScoreRecord[],
  highlighted: ScoreRecord | null | undefined,
  personal: boolean,
  day: string | null,
): string => {
  if (!rows.length)
    return (
      '<p class="vacant">' +
      TROPHY_ICON_SVG +
      '<b>' +
      t('First place is open') +
      '</b><span>' +
      (personal
        ? day
          ? t('Finish a Daily challenge to set your first score.')
          : t('Finish an Arcade run to set your first score.')
        : day
          ? t('Post a score after a Daily challenge to claim it.')
          : t('Post a score after an Arcade run to claim it.')) +
      '</span></p>'
    );
  const renderRow = ({ name: name, total: total, combo: combo, wave: wave, difficulty: difficulty }: ScoreRecord, index: number) =>
    '<tr class="' +
    (rows[index] === highlighted ? 'your-score' : '') +
    '"><td>' +
    padTwoDigitsArcadeScore(index + 1) +
    '</td><td>' +
    playerNameOrDefault(name) +
    (difficulty === 'hard' ? '<i>' + HARD_MODE_MARK + '</i>' : '') +
    '</td><td>' +
    padTwoDigitsArcadeScore(wave) +
    '</td><td>' +
    padTwoDigitsArcadeScore(combo) +
    '</td><td>' +
    formatScoreNumber(total) +
    '</td></tr>';
  return (
    '<table class="ranks"><thead><tr><th>#</th><th>' +
    tx('score table column', 'Name') +
    '</th><th>' +
    tx('score table column', 'Wave') +
    '</th><th>' +
    tx('score table column', 'Combo') +
    '</th><th>' +
    tx('score table column', 'Score') +
    '</th></tr></thead><tbody>' +
    rows.map(renderRow).join('') +
    '</tbody></table>'
  );
};

/**
 * Score keeping for the whole session: owns the all-time board and the daily
 * board, records the replay of the current run and routes results to whichever
 * board the run counts for.
 */
export function createArcadeScoreKeeper(storage?: any) {
  const allTimeBoard = createHighScoreBoard(storage);
  let activeBoard: any = allTimeBoard;
  let dailyBoard: any = null;
  let recorder: any = null;
  let runOptions: any = null;
  let finished = false;
  let bestBeforeFinish = 0;
  function boardForDay(day: string): any {
    if (day === activeBoard.day) return activeBoard;
    if (day !== dailyBoard?.day) dailyBoard = createHighScoreBoard(storage, day, allTimeBoard.name);
    return dailyBoard;
  }
  function show(panel: any): void {
    const day = activeBoard.day || formatUtcDay();
    function showBoard(board: any): void {
      board.show(panel, () => {
        const nextBoard = board === allTimeBoard ? boardForDay(day) : allTimeBoard;
        showBoard(nextBoard);
        panel.querySelector('[data-switch-day]')?.focus({ preventScroll: true });
      });
    }
    showBoard(activeBoard);
  }
  function begin(game: any): void {
    const day = game.options?.day;
    const board = day ? boardForDay(day) : allTimeBoard;
    if (activeBoard !== board) activeBoard.abandon();
    activeBoard = board;
    recorder = game.hud.mode === 'arcade' ? createReplayRecorder() : null;
    runOptions = recorder ? { ...game.options } : null;
    finished = false;
    activeBoard.begin(isPracticeRun(game) ? null : recorder);
    if (day) activeBoard.remote();
  }
  function add(first: any, second: any, third: any): void {
    if (!finished) recorder?.add(first, second, third);
  }
  function finish(game: any): void {
    if (!recorder || finished) return;
    bestBeforeFinish = activeBoard.best();
    finished = true;
    activeBoard.finish(game);
  }
  function playback(): any {
    return finished && recorder?.complete ? { options: { ...runOptions }, reader: recorder.reader() } : null;
  }
  function result(panel: any, game: any, final: any): void {
    if (!isPracticeRun(game)) {
      activeBoard.result(panel, game, final);
      return;
    }
    panel.innerHTML =
      '<div class="mark">' +
      t('Practice · Unranked') +
      '</div><div class="final-score">' +
      formatScoreNumber(game.score.total) +
      '</div><div class="final-grade">' +
      (game.options.blackout ? t('Blackout · 20') : game.options.train ? t('Last Train') : t('First Service')) +
      '<span>' +
      t('Best combo') +
      '   ' +
      padTwoDigitsArcadeScore(game.score.bestCombo) +
      '</span></div>';
  }
  return {
    show: show,
    begin: begin,
    result: result,
    best: () => activeBoard.best(),
    personalBest: () => activeBoard.personalBest(),
    stationBest: () => activeBoard.stationBest(),
    remote: () => activeBoard.remote(),
    runBest: () => (finished ? bestBeforeFinish : activeBoard.best()),
    add: add,
    finish: finish,
    playback: playback,
    get watchable() {
      return !!(finished && recorder?.complete);
    },
    get current() {
      return activeBoard.current;
    },
    get local() {
      return activeBoard.local;
    },
    get station() {
      return activeBoard.station;
    },
  };
}

/**
 * One high-score board (all-time, or one UTC day): the personal table kept in
 * storage, the station table fetched from the server, the result panel shown
 * after a run and the posting of a verified replay.
 */
export function createHighScoreBoard(storage?: any, day: string | null = null, defaultName: string = DEFAULT_PLAYER_NAME) {
  const storageKey = 'ligne-morte.arcade.1' + (day ? '.' + day : '');
  const scoresUrl = '/api/scores' + (day ? '?day=' + day : '');
  const dailyOffer = day ? dailyChallengeBonusForDay(day) : null;
  const readStored = (): any => {
    try {
      return JSON.parse((storage ?? localStorage).getItem(storageKey));
    } catch {
      return null;
    }
  };
  const stored = readStored();
  const unsavedRows = new WeakSet<ScoreRecord>();
  let records: ScoreRecord[] = normalizeScoreRecords(stored?.records);
  let playerName: string = playerNameOrDefault(stored?.name || defaultName);
  let stationScores: ScoreRecord[] | null = null;
  let currentEntry: PendingScoreEntry | null = null;
  let replay: any = null;
  let lastRunId: any = null;
  let postedRow: ScoreRecord | null | undefined = null;
  let requestSerial = 0;
  let stationStale = false;
  let refreshList: (() => void) | null = null;
  let refreshResult: (() => void) | null = null;
  const personalBest = (): number => records[0]?.total || 0;
  const stationBest = (): number => stationScores?.[0]?.total || 0;
  const best = (): number => Math.max(personalBest(), stationBest());
  /** Merges with what other tabs stored, optionally places an entry, and saves when an entry is given. */
  function syncRecords(entry?: PendingScoreEntry): void {
    const latest = readStored();
    if (Array.isArray(latest?.records)) {
      const merged = normalizeScoreRecords(latest.records);
      for (const record of records) {
        if (!record.id) continue;
        const index = merged.findIndex((candidate) => candidate.id === record.id);
        if (index < 0) merged.push(record);
        else if (unsavedRows.has(record)) merged[index] = record;
      }
      records = merged;
    }
    if (entry) {
      const index = records.findIndex((candidate) => candidate.id === entry.row.id);
      if (index >= 0) records[index] = entry.row;
      else records.push(entry.row);
    }
    records.sort(compareScoreRecords);
    if (entry) entry.rank = records.indexOf(entry.row) + 1;
    records.splice(10);
    if (!entry) return;
    try {
      (storage ?? localStorage).setItem(storageKey, JSON.stringify({ name: playerName, records: records }));
      for (const record of records) unsavedRows.delete(record);
      entry.saved = entry.rank <= 10;
    } catch {
      entry.saved = false;
      unsavedRows.add(entry.row);
    }
  }
  /** Accepts a station table sent by the server; false when it is not for this board. */
  function acceptStationBoard(payload: any): boolean {
    if (payload?.protocol !== 'ligne-morte-1' || (payload.day || null) !== day || !Array.isArray(payload.scores))
      return false;
    stationScores = normalizeScoreRecords(payload.scores);
    stationStale = false;
    requestSerial++;
    refreshResult?.();
    refreshList?.();
    return true;
  }
  async function fetchStationBoard(): Promise<boolean> {
    const serial = ++requestSerial;
    try {
      const response = await fetch(scoresUrl, {
        cache: 'no-store',
        signal: (globalThis as any).AbortSignal?.timeout?.(3e3),
      });
      if (response.ok && response.headers.get('Content-Type')?.includes('application/json')) {
        const payload = await response.json();
        if (serial === requestSerial && acceptStationBoard(payload)) return true;
      }
    } catch {}
    if (serial === requestSerial) {
      stationStale = true;
      refreshList?.();
    }
    return false;
  }
  function abandon(): void {
    currentEntry = refreshResult = refreshList = replay = null;
    requestSerial++;
  }
  function begin(recorder: any): void {
    currentEntry = refreshResult = refreshList = null;
    replay = recorder;
    if (replay) syncRecords();
  }
  function finish(game: any): void {
    if (!replay || currentEntry || game.hud.mode !== 'arcade') return;
    const { score: score, hud: hud } = game;
    syncRecords();
    const id = (globalThis as any).crypto?.randomUUID?.() || Date.now() + '-' + Math.random();
    const row: ScoreRecord = {
      id: id,
      total: score.total,
      combo: score.bestCombo,
      kills: hud.kills,
      headshots: hud.headshots,
      wave: hud.wave,
      seconds: Math.floor(game.time),
      name: playerName,
      difficulty: hud.difficulty,
    };
    currentEntry = { row: row, old: personalBest(), rank: 0, overlong: replay.overlong };
    if (row.total <= 0 || !replay.complete) replay = null;
    if (!(row.total <= 0)) {
      lastRunId = id;
      syncRecords(currentEntry);
    }
  }
  /** Fills the high-score drawer and keeps it fresh while the station table loads. */
  function show(panel: any, onSwitchDay: any): void {
    syncRecords();
    let book = 'personal';
    const list = panel.querySelector('#list');
    function render(): void {
      const personal = book === 'personal';
      const highlighted = personal
        ? records.find((record) => record.id && record.id === lastRunId)
        : stationScores?.find(
            (record) =>
              record.name === postedRow?.name &&
              record.total === postedRow?.total &&
              record.seconds === postedRow?.seconds &&
              record.kills === postedRow?.kills,
          );
      list.innerHTML =
        '<div class="score-tabs">' +
        ['personal', ...(stationScores ? ['station'] : []), 'rules']
          .map(
            (tab) =>
              '<button aria-pressed="' +
              (book === tab) +
              '" data-book="' +
              tab +
              '">' +
              (
                {
                  personal: tx('score table tab', 'Personal'),
                  station: tx('score table tab', 'Station'),
                  rules: tx('score table tab', 'Scoring'),
                } as any
              )[tab] +
              '</button>',
          )
          .join('') +
        '</div><div class="date-row"><b>' +
        (day ? t('Daily · {day} UTC', { day: day }) : t('Arcade · All time')) +
        '</b><button data-switch-day>' +
        (day ? t('All time') : t('Daily challenge')) +
        '  ›</button></div>' +
        (dailyOffer && book !== 'rules'
          ? '<div class="offer">' + dailyOffer.title + '<span>' + dailyOffer.reward + '</span></div>'
          : '') +
        (book === 'rules' ? SCORING_RULES_HTML : renderScoreTableHtml((personal ? records : stationScores) as ScoreRecord[], highlighted, personal, day));
      if (book === 'rules') {
        applyBindingCaptions(list);
        if (dailyOffer)
          list.querySelector('[data-daily-rule]').textContent =
            t('{title} · {reward}. Resets at midnight UTC.', { title: dailyOffer.title, reward: dailyOffer.reward });
      }
      list.querySelector('[data-switch-day]').onclick = onSwitchDay;
      panel.querySelector('#caption').textContent =
        book === 'rules'
          ? SCORING_RULES_CAPTION
          : (personal
              ? t('Best ten runs on this browser.')
              : stationStale
                ? t('Last known station scores. Reopen to refresh.')
                : t('Top ten verified runs on this game server.')) +
            '   ' +
            (day ? t('Same seed, Normal difficulty.') : t('{mark} marks Hard mode.', { mark: HARD_MODE_MARK }));
      for (const tabButton of list.querySelectorAll('[data-book]'))
        tabButton.onclick = () => {
          book = tabButton.dataset.book;
          render();
          list.querySelector('[data-book="' + book + '"]').focus();
        };
      const renderedTabs = list.firstElementChild;
      refreshList = () => {
        if (renderedTabs !== list.firstElementChild || panel.querySelector('#drawer')?.hidden) return;
        const focused: any = document.activeElement;
        const focusSelector = renderedTabs.contains(focused)
          ? '[data-book="' + focused.dataset.book + '"]'
          : list.contains(focused) && focused.hasAttribute('data-switch-day')
            ? '[data-switch-day]'
            : '';
        render();
        if (focusSelector) list.querySelector(focusSelector)?.focus({ preventScroll: true });
      };
    }
    render();
    fetchStationBoard();
  }
  /** Fills the end-of-run panel: score, comparison with the bests, and the name and post controls. */
  function result(panel: any, game: any, final: any): void {
    const score = game.score;
    const entry: any = currentEntry;
    const previousBest = entry?.old ?? personalBest();
    const isPersonalBest = final && score.total > previousBest;
    const runLabel = day
      ? t('Daily {date}', { date: day.slice(5) })
      : game.hud.difficulty === 'hard'
        ? tx('difficulty', 'Hard')
        : tx('difficulty', 'Normal');
    panel.innerHTML =
      '<div class="mark">' +
      TROPHY_ICON_SVG +
      (isPersonalBest ? t('New personal best') : final ? t('Final score') : t('Score')) +
      '</div><div class="final-score">' +
      formatScoreNumber(score.total) +
      '</div><div class="final-grade">' +
      t('Wave {wave}', { wave: padTwoDigitsArcadeScore(game.hud.wave) }) +
      ' · ' +
      runLabel +
      '<span>' +
      t('Best combo') +
      '   ' +
      padTwoDigitsArcadeScore(score.bestCombo) +
      '</span></div><div class="score-comparison"><span>' +
      (isPersonalBest && previousBest
        ? t('+{points} over personal best', { points: formatScoreNumber(score.total - previousBest) })
        : t('Personal best {points}', { points: formatScoreNumber(personalBest()) })) +
      '</span><span></span></div>';
    if (game.arcade) {
      const { banked: banked, lost: lost } = game.arcade;
      const bonusText = final
        ? (banked ? t('Banked {points}', { points: formatScoreNumber(banked) }) : '') +
          (lost ? (banked ? '   /   ' : '') + t('Unbanked {points}', { points: formatScoreNumber(lost) }) : '')
        : dailyOffer
          ? tx('daily challenge', 'Daily') + '   /   ' + dailyOffer.reward
          : '';
      if (bonusText) {
        const bonusLine = document.createElement('div');
        bonusLine.className = 'bonus-result';
        bonusLine.textContent = bonusText;
        panel.appendChild(bonusLine);
      }
    }
    const stationLabel = panel.querySelector('.score-comparison span:last-child');
    let postButton: any;
    refreshResult = () => {
      stationLabel.textContent = stationBest() ? t('Station best {points}', { points: formatScoreNumber(stationBest()) }) : '';
      if (postButton) postButton.hidden = stationScores === null || (!entry.posted && !replay?.complete);
    };
    refreshResult();
    if (!final || !entry || score.total <= 0) return;
    const nameRow = document.createElement('div');
    nameRow.id = 'playerName';
    nameRow.innerHTML =
      '<label for="tag">' +
      t('Name') +
      '</label><input id="tag" type="text" maxlength="' +
      PLAYER_NAME_MAX_LENGTH +
      '" spellcheck="false" aria-label="' +
      t('Name on the high score table') +
      '" autocomplete="off"><span id="standing" role="status"></span><button id="submitScore" title="' +
      t('Verify this game replay on this server and post your name and score') +
      '">' +
      t('Post score') +
      '</button>';
    const nameInput: any = nameRow.querySelector('input');
    const standing: any = nameRow.querySelector('span');
    postButton = nameRow.querySelector('button');
    const showStanding = (): void => {
      const rankText =
        entry.rank > 10
          ? t('Outside top 10')
          : entry.saved
            ? t('#{rank} personal', { rank: padTwoDigitsArcadeScore(entry.rank) })
            : t('#{rank} session', { rank: padTwoDigitsArcadeScore(entry.rank) });
      standing.textContent = entry.overlong
        ? rankText + ' · ' + t('Over {size} MiB upload limit', { size: REPLAY_MAX_BYTES / 1048576 })
        : rankText;
    };
    showStanding();
    nameInput.value = playerName;
    nameInput.onfocus = () => nameInput.select();
    const readName = (): void => {
      // Rewriting the text moves the caret to the end, so put it back after what was typed.
      const typed = nameInput.value;
      const name = sanitizePlayerName(typed);
      if (name !== typed) {
        const caret = sanitizePlayerName(typed.slice(0, nameInput.selectionStart)).length;
        nameInput.value = name;
        nameInput.setSelectionRange(caret, caret);
      }
      entry.row.name = playerName = playerNameOrDefault(nameInput.value);
      syncRecords(entry);
      showStanding();
    };
    // An input method owns the text until it is done composing.
    nameInput.oninput = (event: InputEvent) => {
      if (!event.isComposing) readName();
    };
    nameInput.addEventListener('compositionend', readName);
    nameInput.onblur = () => {
      nameInput.value = playerName;
    };
    nameInput.onkeydown = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.key === 'Enter' || event.key === 'Escape') event.preventDefault();
    };
    nameInput.onkeyup = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      nameInput.blur();
      if (event.key === 'Enter' && !postButton.hidden) postButton.focus();
    };
    postButton.onclick = async () => {
      if (entry.posting || entry.posted || currentEntry !== entry || !replay?.complete || postButton.hidden) return;
      nameInput.disabled = postButton.disabled = entry.posting = true;
      postButton.textContent = t('Checking…');
      standing.textContent = '';
      let failureText = t('Offline');
      try {
        const response = await fetch(scoresUrl, {
          method: 'POST',
          signal: (globalThis as any).AbortSignal?.timeout?.(5e4),
          headers: {
            'X-Player': playerName,
            'X-Level': entry.row.difficulty,
            'X-Expected': String(entry.row.total),
            // Not in the original protocol: its server replayed the run to get
            // these. This server stores what the game reports.
            'X-Combo': String(entry.row.combo),
            'X-Kills': String(entry.row.kills),
            'X-Headshots': String(entry.row.headshots),
            'X-Wave': String(entry.row.wave),
          },
          body: replay.encode(),
        });
        if (response.status === 410) failureText = t('Day closed');
        if (response.status === 413) failureText = t('Replay too large');
        if (response.status === 429) failureText = t('Station busy');
        if (response.status === 422) failureText = t('Unverified');
        if (!response.ok) throw Error('Replay unavailable');
        const payload: any = await response.json();
        if (currentEntry !== entry) {
          fetchStationBoard();
          return;
        }
        if (!Number.isInteger(payload.rank) || payload.rank < 1 || !acceptStationBoard(payload)) throw Error('Missing board');
        entry.posted = true;
        replay = null;
        postedRow = (stationScores as any)[payload.rank - 1];
        postButton.textContent =
          payload.rank <= 10 ? t('Station #{rank}', { rank: padTwoDigitsArcadeScore(payload.rank) }) : t('Station >10');
        postButton.title = payload.rank <= 10 ? t('Verified station score') : t('Verified outside the station top ten');
        if (postedRow && postedRow.name !== entry.row.name) standing.textContent = t('Posted as {name}', { name: playerNameOrDefault(postedRow.name) });
        else showStanding();
        refreshList?.();
      } catch {
        if (currentEntry !== entry) return;
        standing.textContent = failureText;
        nameInput.disabled = postButton.disabled = false;
        postButton.textContent = t('Retry post');
      } finally {
        entry.posting = false;
      }
    };
    panel.appendChild(nameRow);
    refreshResult();
    if (stationScores === null || stationStale) fetchStationBoard();
  }
  return {
    day: day,
    abandon: abandon,
    best: best,
    personalBest: personalBest,
    stationBest: stationBest,
    begin: begin,
    finish: finish,
    remote: fetchStationBoard,
    result: result,
    show: show,
    get current() {
      return currentEntry;
    },
    get local() {
      return records;
    },
    get station() {
      return stationScores;
    },
    get name() {
      return playerName;
    },
  };
}

/** Placeholder that `applyBindingCaptions` fills with the player's key for an action. */
const bindingKey = (action: KeyAction): string => '<span data-binding="' + action + '"></span>';

export const SCORING_RULES_CAPTION = t('Hard mode adds 25% to base points. The clock stops between waves.');
export const SCORING_RULES_HTML = `<div class="rules"><section>
  <h3>${t('Kill points')}</h3>
  <div class="points"><span>${tx('kill type', 'Melee')} <b>300</b></span><span>${tx('body part hit', 'Head')} <b>260</b></span><span>${tx('body part hit', 'Chest')} <b>140</b></span><span>${tx('body part hit', 'Gut')} <b>120</b></span><span>${tx('body part hit', 'Arm')} <b>80</b></span><span>${tx('body part hit', 'Leg')} <b>60</b></span></div>
  <h3>${t('Keep the combo alive')}</h3>
  <p>${t('Kill before the bar runs out. Reach these kill counts to raise your multiplier. Hits on a heavy buy time.')}</p>
  <div class="stops">${[1, 2, 3, 5, 7, 10, 14, 18].map((kills, index) => "<div><b>×" + (index + 1) + "</b>" + kills + "</div>").join("")}</div>
  <h3>${t('Stack bonuses')}</h3>
  <p>${t('Fight inside a marked zone for double points. Rapid kills, point-blank shots and long headshots pay extra. Throw a flare with {key} to lure a pack. Shoot it for 180 per kill.', { key: bindingKey('flare') })}</p>
  <h3>${t('Find ammo')}</h3>
  <p>${t('Press {use} at an amber crate for all four guns and a flare. Crates recharge in 28s. Each wave clear tops up reserves. Use {reload} to reload.', { use: bindingKey('use'), reload: bindingKey('reload') })}</p>
  </section><section><h3>${t('Bank or risk it')}</h3>
  <p>${t('Your second kill starts a bonus. You lose it if the combo expires or you die. No target in sight? Press {key} to bank it and return to ×1. Your kill points are safe.', { key: bindingKey('bank') })}</p>
  <h3>${t('Overdrive')}</h3>
  <p>${t('Each kill at ×8 adds 25% charge. Banking keeps it. At 100%, press {key} for 7s of unlimited ammo, 35% more gun damage and +75 per kill.', { key: bindingKey('overdrive') })}</p>
  <h3>${t('Roulette')}</h3>
  <p>${t('Press {key} and switch to the gun shown. Get 3 kills in 10s for {points} + 250 per wave, before multipliers. A miss costs nothing.', { key: bindingKey('roulette'), points: formatNumber(3000) })}</p>
  <h3>${t('Last Train')}</h3>
  <p>${t('Every fifth wave gives 60s of unlimited ammo. Kill rewards climb from ×1 to ×4 in 15s steps.')}</p>
  <h3>${t('Daily challenge')}</h3>
  <p data-daily-rule>${t('Same run, same bonus, Normal difficulty. New table at midnight UTC.')}</p>
  </section>
</div>`;
