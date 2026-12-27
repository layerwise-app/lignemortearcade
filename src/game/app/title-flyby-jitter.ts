import { setTrainBrakingState } from '../core/train-glass-station-fire';

/** One shot of the title-screen camera tour: a straight move between two poses. */
interface TitleShot {
  name: string;
  seconds: number;
  /** Line preview time at the start of the shot (only shots that show the train). */
  start?: number;
  /** Line preview time covered over the shot. */
  span?: number;
  /** x, y, z, yaw, pitch, roll, fov */
  from: number[];
  to: number[];
}

export const TITLE_TOUR_SHOTS: TitleShot[] = [
    {
      name: "platform",
      seconds: 10,
      from: [-5.15, 1.146, 14.863, -0.303, 0.069, 0.021, 54],
      to: [-5.64, 1.244, 14.09, -0.367, 0.068, 0.011, 51],
    },
    {
      name: "headlights",
      seconds: 4,
      start: 0.49,
      span: 3.63,
      from: [2.29, 0.19, 19.76, 0.21, 0.072, -0.023, 54],
      to: [2.53, 0.31, 20.68, 0.286, 0.024, -0.021, 56],
    },
    {
      name: "crowd",
      seconds: 4,
      start: 4.12,
      span: 1.31,
      from: [5.042, 1.265, 3.108, 1.899, 0.027, 0.017, 54],
      to: [5.191, 1.59, 2.437, 1.941, -0.023, 0.013, 51],
    },
    {
      name: "tunnel",
      seconds: 6,
      from: [-0.69, -0.745, -31.2, 0.117, -0.098, 0.009, 57],
      to: [-0.52, -0.665, -33.5, 0.098, -0.034, -0.006, 54],
    },
    {
      name: "coach",
      seconds: 7,
      from: [-1.95, 1.02, 9.12, 0.104, 0.018, 0.016, 61],
      to: [-1.77, 1.37, 7.16, 0.058, -0.043, 0.002, 58],
    },
    {
      name: "vault",
      seconds: 6,
      from: [-5.42, 1.66, 13.63, -0.273, 0.295, 0.042, 63],
      to: [-5.66, 1.93, 12.41, -0.328, 0.531, 0.013, 61],
    },
    {
      name: "wreck",
      seconds: 7,
      from: [-5.69, 1.02, -13.02, -0.622, -0.046, 0.028, 61],
      to: [-5.48, 1.32, -14.38, -0.742, -0.029, 0.008, 58],
    },
    {
      name: "watcher",
      seconds: 6,
      from: [-5.21, 1.41, 12.32, -0.305, -0.063, 0.017, 47],
      to: [-4.94, 1.53, 11.86, -0.354, -0.046, -0.016, 43],
    },
  ];
export const TITLE_TOUR_SECONDS = TITLE_TOUR_SHOTS.reduce((total, shot) => total + shot.seconds, 0);
/** Clamped smoothstep. */
export const smoothstepUnitTitleFlyby = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Camera pose (and optional scripted line preview) of the title tour at a given time. */
export function sampleTitleTourView(time: number) {
  let local = time % TITLE_TOUR_SECONDS;
  let index = 0;
  while (index < TITLE_TOUR_SHOTS.length - 1 && local >= TITLE_TOUR_SHOTS[index].seconds) local -= TITLE_TOUR_SHOTS[index++].seconds;
  const { seconds, from, to } = TITLE_TOUR_SHOTS[index];
  const progress = local / seconds;
  const eased = 0.66 * progress + 0.34 * smoothstepUnitTitleFlyby(progress);
  const [x, y, z, yaw, pitch, roll, fov] = from.map((value, i) => value + eased * (to[i] - value));
  const visibility = Math.min(time < 0.3 ? 1 : smoothstepUnitTitleFlyby(local / 0.32), smoothstepUnitTitleFlyby((seconds - local) / 0.32));
  const view = {
    x: x,
    y: y,
    z: z,
    yaw: yaw,
    pitch: pitch,
    roll: roll,
    fov: fov,
    index: index,
    fade: 1 - visibility,
    preview: null as any,
  };
  if (TITLE_TOUR_SHOTS[index].start !== undefined) {
    const elapsed = (TITLE_TOUR_SHOTS[index].start as number) + (TITLE_TOUR_SHOTS[index].span as number) * progress;
    const preview = (view.preview = {
      elapsed: elapsed,
      remaining: 6 - elapsed,
      phase: 'arrival',
      last: true,
      active: true,
      enabled: true,
      running: true,
      start: Math.floor(time / TITLE_TOUR_SECONDS),
      alarm: 0,
      open: 0,
      assault: false,
      shake: 0,
      surge: 0,
      rush: 0,
      rumble: 0,
      wet: 0,
      shots: [],
    });
    setTrainBrakingState(preview as any, preview.remaining);
  }
  return view;
}

/** Halton radical inverse of `n` in the given base. */
export function haltonRadicalInverse(n: number, base: number): number {
  let result = 0;
  let fraction = 1;
  while (n > 0) {
    fraction /= base;
    result += fraction * (n % base);
    n = Math.floor(n / base);
  }
  return result;
}
export const TEMPORAL_JITTER_COUNT = 16;

/** Zero-mean Halton sequence of JITTER length for one base. */
export function centeredHaltonSequence(base: number): number[] {
  const samples = Array.from({ length: TEMPORAL_JITTER_COUNT }, (_unused, i) => haltonRadicalInverse(i + 1, base));
  const mean = samples.reduce((sum, value) => sum + value) / TEMPORAL_JITTER_COUNT;
  return samples.map((value) => value - mean);
}
export const JITTER_HALTON_BASE2 = centeredHaltonSequence(2);
export const JITTER_HALTON_BASE3 = centeredHaltonSequence(3);
export const TEMPORAL_JITTER_OFFSETS = JITTER_HALTON_BASE2.map((x, i) => [x, JITTER_HALTON_BASE3[i]]);

/** Sub-pixel jitter offset for a frame index. */
export function temporalJitterOffset(frameIndex: number, _unused?: unknown): number[] {
  return TEMPORAL_JITTER_OFFSETS[frameIndex % TEMPORAL_JITTER_COUNT];
}

/** Internal resolution after upscaling towards the output size (pixel budget capped). */
export function upscaledRenderSize({
  width,
  height,
  outWidth,
  outHeight,
}: {
  width: number;
  height: number;
  outWidth: number;
  outHeight: number;
}): number[] {
  const scale = Math.max(1, Math.min(1.46, Math.sqrt(525e4 / (width * height))));
  return [
    Math.max(width, Math.min(outWidth, Math.round(width * scale))),
    Math.max(height, Math.min(outHeight, Math.round(height * scale))),
  ];
}
