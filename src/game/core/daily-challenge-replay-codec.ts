import { t } from '../i18n';

/** UTC calendar day (`YYYY-MM-DD`) of a timestamp. */
export const formatUtcDay = (timestamp: number = Date.now()): string => new Date(timestamp).toISOString().slice(0, 10);

export function isValidUtcDay(day: unknown): boolean {
  if (typeof day != 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const parsed = Date.parse(day);
  return Number.isFinite(parsed) && formatUtcDay(parsed) === day;
}

/**
 * `id` is what the scoring rules match on. `reward` is the whole reward phrase
 * ("+125 per headshot kill"), one text so each language can order it its own way.
 */
export const DAILY_CHALLENGE_BONUSES = [
  { id: 'head', title: t('Head hunter'), points: 125, reward: t('+{points} per headshot kill', { points: 125 }) },
  { id: 'close', title: t('Close quarters'), points: 175, reward: t('+{points} per kill within four metres', { points: 175 }) },
  { id: 'flare', title: t('Signal fire'), points: 250, reward: t('+{points} per flare kill or ambush', { points: 250 }) },
  { id: 'rapid', title: t('Fast track'), points: 100, reward: t('+{points} per kill within 0.8s of another', { points: 100 }) },
  { id: 'smg', title: t('Three round burst'), points: 125, reward: t('+{points} per R3 burst SMG kill', { points: 125 }) },
  { id: 'marksman', title: t('Dead centre'), points: 150, reward: t('+{points} per V9 marksman kill', { points: 150 }) },
  { id: 'shotgun', title: t('Buckshot'), points: 150, reward: t('+{points} per F12 shotgun kill', { points: 150 }) },
];

/** The bonus objective of a challenge day; the list rotates daily. */
export function dailyChallengeBonusForDay(day: string) {
  const dayNumber = Math.floor(Date.parse(day) / 864e5);
  return DAILY_CHALLENGE_BONUSES[((dayNumber % DAILY_CHALLENGE_BONUSES.length) + DAILY_CHALLENGE_BONUSES.length) % DAILY_CHALLENGE_BONUSES.length];
}

/** Run settings of the daily challenge, with a seed derived from the day. */
export function dailyChallengeRunConfig(day: string) {
  if (!isValidUtcDay(day)) throw new RangeError('Invalid UTC challenge date');
  const dayNumber = Math.floor(Date.parse(day) / 864e5);
  return {
    mode: 'arcade',
    train: false,
    day: day,
    seed: Math.imul(dayNumber ^ 38659, 2654435761) >>> 0,
    difficulty: 'normal',
  };
}

// Replay format: one frame is seven float64 values:
// dt, forward, right, lookX, lookY, packed flags, motion.
export const REPLAY_BUTTON_NAMES = ['aim', 'sprint', 'crouch', 'fire', 'jump', 'reload', 'swap', 'light', 'use', 'melee', 'flare'];
export const REPLAY_FRAME_FIELD_COUNT = 7;
export const REPLAY_ARCADE_CHOICE_NAMES = ['bank', 'overdrive', 'roulette'];
export const REPLAY_SELECT_LOW_SHIFT = REPLAY_BUTTON_NAMES.length;
export const REPLAY_SELECT_HIGH_SHIFT = 16;
export const REPLAY_ARCADE_CHOICE_SHIFT = 18;
export const REPLAY_PICK_SHIFT = 21;
export const REPLAY_RESERVED_FLAG_BITS = 40960;
/** Reads the weapon selection (0 to 5) out of a frame's packed flags. */
export const decodeReplayWeaponSelect = (flags: number): number =>
  (flags >> REPLAY_SELECT_LOW_SHIFT) & 3 || ((flags >> REPLAY_SELECT_HIGH_SHIFT) & 3 ? 2 + ((flags >> REPLAY_SELECT_HIGH_SHIFT) & 3) : 0);
export const REPLAY_FRAME_BYTES = REPLAY_FRAME_FIELD_COUNT * Float64Array.BYTES_PER_ELEMENT;
export const REPLAY_MAX_BYTES = 24 * 1024 * 1024;

interface ReplayViewChange {
  at: number;
  fov: number;
  motion: any;
}

/** Records the input of every simulation step so that a run can be replayed. */
export function createReplayRecorder() {
  const blocks: Float64Array<ArrayBuffer>[] = [];
  const viewChanges: ReplayViewChange[] = [];
  let blockOffset = 0;
  let byteLength = 0;
  let block: Float64Array<ArrayBuffer> | null = null;
  let duration = 0;
  return {
    add(dt: number, input: any, options: any) {
      if (byteLength > REPLAY_MAX_BYTES) return;
      if (byteLength + REPLAY_FRAME_BYTES > REPLAY_MAX_BYTES) {
        byteLength = REPLAY_MAX_BYTES + 1;
        blocks.length = viewChanges.length = 0;
        block = null;
        return;
      }
      if (!block || blockOffset === block.length) {
        block = new Float64Array(2048 * REPLAY_FRAME_FIELD_COUNT);
        blocks.push(block);
        blockOffset = 0;
      }
      const lastChange = viewChanges.at(-1);
      if (Number.isFinite(options.fov) && (lastChange?.fov !== options.fov || lastChange?.motion !== input.viewMotion)) {
        viewChanges.push({ at: byteLength, fov: options.fov, motion: input.viewMotion });
      }
      duration += dt;
      const select = input.select || 0;
      let flags = select > 2 ? (select - 2) << REPLAY_SELECT_HIGH_SHIFT : select << REPLAY_SELECT_LOW_SHIFT;
      for (let index = 0; index < REPLAY_ARCADE_CHOICE_NAMES.length; index++) {
        if (input[REPLAY_ARCADE_CHOICE_NAMES[index]]) flags |= 1 << (REPLAY_ARCADE_CHOICE_SHIFT + index);
      }
      flags |= (input.pick || 0) << REPLAY_PICK_SHIFT;
      for (let index = 0; index < REPLAY_BUTTON_NAMES.length; index++) {
        if (input[REPLAY_BUTTON_NAMES[index]]) flags |= 1 << index;
      }
      if (options.autoReload) flags |= 16384;
      block[blockOffset++] = dt;
      block[blockOffset++] = input.forward || 0;
      block[blockOffset++] = input.right || 0;
      block[blockOffset++] = input.lookX || 0;
      block[blockOffset++] = input.lookY || 0;
      block[blockOffset++] = flags;
      block[blockOffset++] = options.motion === 0 ? 0 : options.motion;
      byteLength += REPLAY_FRAME_BYTES;
    },
    get complete() {
      return byteLength > 0 && byteLength <= REPLAY_MAX_BYTES;
    },
    get overlong() {
      return byteLength > REPLAY_MAX_BYTES;
    },
    reader() {
      return this.complete ? createReplayReader(blocks, viewChanges, byteLength, duration) : null;
    },
    encode() {
      return this.complete
        ? new Blob([...blocks.slice(0, -1), block!.subarray(0, blockOffset)], { type: 'application/octet-stream' })
        : null;
    },
  };
}

/** Steps the simulation with the frame stored at `offset` of `frames`. */
export function stepSimulationFromReplayFrame(sim: any, frames: Float64Array, offset: number, record?: any, viewMotion?: any): void {
  const dt = frames[offset];
  const flags = frames[offset + 5];
  const input: any = {
    forward: frames[offset + 1],
    right: frames[offset + 2],
    lookX: frames[offset + 3],
    lookY: frames[offset + 4],
    select: decodeReplayWeaponSelect(flags),
    pick: (flags >> REPLAY_PICK_SHIFT) & 3,
  };
  for (let index = 0; index < REPLAY_BUTTON_NAMES.length; index++) input[REPLAY_BUTTON_NAMES[index]] = !!(flags & (1 << index));
  for (let index = 0; index < REPLAY_ARCADE_CHOICE_NAMES.length; index++) input[REPLAY_ARCADE_CHOICE_NAMES[index]] = !!(flags & (1 << (REPLAY_ARCADE_CHOICE_SHIFT + index)));
  sim.options.autoReload = !!(flags & 16384);
  sim.options.motion = frames[offset + 6];
  if (record) {
    if (viewMotion !== sim.options.motion) input.viewMotion = viewMotion;
    record(dt, input, sim.options);
  }
  sim.step(dt, input);
  if (viewMotion !== undefined && viewMotion !== sim.options.motion) {
    sim.options.motion = viewMotion;
    const raise = sim.player.raise;
    sim.player.compose(sim);
    sim.player.raise = raise;
    sim.weapon.motion = viewMotion;
    sim.weapon.fov = sim.camera.fov;
  }
}

/** Reader over a replay that was saved or downloaded as one buffer. */
export function createReplayReaderFromBuffer(buffer: ArrayBuffer, record?: any, motion?: any) {
  const frames = new Float64Array(buffer);
  let duration = 0;
  for (let offset = 0; offset < frames.length; offset += REPLAY_FRAME_FIELD_COUNT) duration += frames[offset];
  return createReplayReader([frames], [], buffer.byteLength, duration, { record: record, motion: motion });
}

/** Plays recorded frames back into a simulation as playback time advances. */
export function createReplayReader(
  blocks: Float64Array<ArrayBuffer>[],
  viewChanges: ReplayViewChange[],
  byteLength: number,
  duration: number,
  rerecord?: { record: any; motion: any },
) {
  let blockIndex = 0;
  let blockOffset = 0;
  let viewChangeIndex = 0;
  let bytesRead = 0;
  let pendingTime = 0;
  let elapsed = 0;
  let viewMotion: any;
  return {
    duration: duration,
    get done() {
      return bytesRead === byteLength;
    },
    get elapsed() {
      return elapsed;
    },
    advance(sim: any, dt: number) {
      if (!(dt > 0) || !Number.isFinite(dt)) return 0;
      pendingTime += dt;
      let events: any;
      let advanced = 0;
      for (; bytesRead < byteLength;) {
        const block = blocks[blockIndex];
        const frameDt = block[blockOffset];
        if (frameDt > pendingTime + 1e-10) break;
        if (viewChanges[viewChangeIndex]?.at === bytesRead) {
          sim.options.fov = viewChanges[viewChangeIndex].fov;
          viewMotion = viewChanges[viewChangeIndex++].motion;
        }
        if (rerecord) {
          const { autoReload: savedAutoReload, motion: savedMotion } = sim.options;
          try {
            stepSimulationFromReplayFrame(sim, block, blockOffset, rerecord.record, rerecord.motion ?? savedMotion);
          } finally {
            sim.options.autoReload = savedAutoReload;
            sim.options.motion = savedMotion;
          }
        } else stepSimulationFromReplayFrame(sim, block, blockOffset, null, viewMotion);
        if (events) {
          if (sim.events.length) events.push(...sim.events);
        } else {
          events = sim.events;
        }
        pendingTime -= frameDt;
        elapsed += frameDt;
        advanced += frameDt;
        bytesRead += REPLAY_FRAME_BYTES;
        blockOffset += REPLAY_FRAME_FIELD_COUNT;
        if (blockOffset === block.length) {
          blockIndex++;
          blockOffset = 0;
        }
      }
      if (events) sim.events = events;
      return advanced;
    },
  };
}

/** Checks that a replay buffer holds only well-formed frames. */
export function isValidReplayBuffer(buffer: ArrayBuffer): boolean {
  if (!buffer.byteLength || buffer.byteLength > REPLAY_MAX_BYTES || buffer.byteLength % REPLAY_FRAME_BYTES) return false;
  const frames = new Float64Array(buffer);
  for (let offset = 0; offset < frames.length; offset += REPLAY_FRAME_FIELD_COUNT) {
    const dt = frames[offset];
    const forward = frames[offset + 1];
    const right = frames[offset + 2];
    const lookX = frames[offset + 3];
    const lookY = frames[offset + 4];
    const flags = frames[offset + 5];
    const motion = frames[offset + 6];
    if (!(
      dt >= 0.001 &&
      dt <= 0.075 &&
      Math.abs(forward) <= 1 &&
      Math.abs(right) <= 1 &&
      Math.abs(lookX) <= 100 &&
      Math.abs(lookY) <= 100 &&
      flags >= 0 &&
      flags < 2 ** 23 &&
      Number.isInteger(flags) &&
      motion >= 0 &&
      motion <= 1
    ))
      return false;
    const selectLow = (flags >> REPLAY_SELECT_LOW_SHIFT) & 3;
    const selectHigh = (flags >> REPLAY_SELECT_HIGH_SHIFT) & 3;
    if (flags & REPLAY_RESERVED_FLAG_BITS || selectLow === 3 || selectHigh === 3 || (selectLow && selectHigh)) return false;
    for (let field = offset + 1; field < offset + REPLAY_FRAME_FIELD_COUNT; field++) if (Object.is(frames[field], -0)) return false;
  }
  return true;
}
