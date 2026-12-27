import { REPLAY_FRAME_BYTES, createReplayReaderFromBuffer, isValidReplayBuffer } from './daily-challenge-replay-codec';

export const STRIDE_DEMO_EXPLORE_START = { x: -5.72, z: 21.5, yaw: 0, pitch: -0.08 };
export const DEMO_TAPE_CATALOG: Record<string, any> = {
  train: { file: 'last-train', name: 'Last Train', frames: 4500 },
  handling: { file: 'handling', name: 'Hip fire', frames: 852 },
  stride: { file: 'stride', name: 'Movement', frames: 1080, exploreStart: STRIDE_DEMO_EXPLORE_START },
  arrival: { file: 'first-service', name: 'First Service', frames: 1368 },
  blackout: { file: 'blackout', name: 'Blackout', frames: 4500 },
};

/** Fetches a recorded input tape (gzip or raw), and validates its size, checksum and 60 Hz frame rate. */
export async function loadDemoTapeBuffer({
  file: file,
  name: name,
  frames: frames,
}: {
  file: string;
  name: string;
  frames: number;
}): Promise<ArrayBuffer> {
  const url = './demo/' + file + '.bin.gz';
  const response = await fetch(url, { mode: 'same-origin' });
  if (!response.ok) throw Error('The ' + name + ' demo could not be loaded.');
  let buffer = await response.arrayBuffer();
  if (new Uint8Array(buffer)[0] === 31) {
    const inflated = (new Blob([buffer]).stream() as any).pipeThrough(new DecompressionStream('gzip'));
    buffer = await new Response(inflated).arrayBuffer();
  }
  if (buffer.byteLength !== frames * REPLAY_FRAME_BYTES || !isValidReplayBuffer(buffer)) throw Error('Invalid ' + name + ' demo.');
  const values = new Float64Array(buffer);
  for (let offset = 0; offset < values.length; offset += REPLAY_FRAME_BYTES / values.BYTES_PER_ELEMENT)
    if (values[offset] !== 1 / 60) throw Error('Invalid ' + name + ' frame rate.');
  return buffer;
}

/** Loads (once) the tape of an attract-mode demo and returns a reader that plays it into a simulation. */
export async function createDemoTapeReader(sim: any, onFrame: any, demo: string = 'train'): Promise<any> {
  const entry = DEMO_TAPE_CATALOG[demo];
  entry.tape ??= loadDemoTapeBuffer(entry).catch((error: unknown) => {
    entry.tape = null;
    throw error;
  });
  const playback = createReplayReaderFromBuffer(await entry.tape, sim, onFrame);
  const joinLimit = demo === 'train' || demo === 'blackout' ? 70 : playback.duration;
  return {
    exploreStart: entry.exploreStart,
    duration: playback.duration,
    advance: playback.advance,
    get elapsed() {
      return playback.elapsed;
    },
    get done() {
      return playback.done;
    },
    get canJoin() {
      return !playback.done && playback.elapsed < joinLimit - 1e-6;
    },
  };
}
