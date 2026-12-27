import { t } from "../i18n";

/** Timing of one GPU frame, in milliseconds. */
interface FrameTiming {
  total: number;
}

/**
 * Dynamic resolution: watches GPU frame times and lowers or raises the render
 * scale between a floor and a ceiling, depending on the resolution mode.
 */
export class RenderScaleGovernor {
  declare mode: string;
  declare pressure: number;
  declare width: number;
  declare height: number;
  declare scale: number;
  declare ceiling: number;
  declare floor: number;
  declare active: boolean;
  declare last: FrameTiming | null;
  declare samples: number[];
  declare quiet: number;
  declare until: number;
  declare riseAfter: number;
  declare calmSince: number;
  declare checkUntil: number;

  constructor() {
    this.configure('native', 1, 1, 1);
  }
  configure(mode: string, width: number, height: number, ceiling: number, touch: boolean = false): void {
    this.mode = mode;
    this.pressure = 0;
    this.width = width;
    this.height = height;
    this.scale = this.ceiling = ceiling;
    const pixels = width * height;
    this.floor = ceiling;
    if (mode === 'auto') this.floor = 1;
    if (mode === 'adaptive') this.floor = Math.min(1, Math.max(0.56, Math.sqrt((touch ? 625e3 : 105e4) / pixels)));
    if (mode === 'fast') this.floor = Math.min(ceiling, Math.max(0.5, Math.sqrt((touch ? 42e4 : 135e4) / pixels)));
    this.active = this.floor < this.ceiling;
    this.last = null;
    this.samples = [];
    this.quiet = 0;
    this.until = 0;
    this.riseAfter = 0;
    this.calmSince = 0;
    this.checkUntil = 0;
  }
  /** How many frames to leave between GPU timing measurements. */
  interval(now: number, frameSeconds: number): number {
    if (this.scale <= this.floor || now < this.until) return 13;
    if (frameSeconds > 0.021) this.checkUntil = now + 500;
    return now < this.checkUntil ? 3 : 13;
  }
  /** Feeds one timing; returns true when the scale or the pressure level changed. */
  sample(now: number, timing: FrameTiming | null | undefined): boolean {
    if (!this.active || !timing || timing === this.last) return false;
    this.last = timing;
    const total = timing.total;
    if (now < this.until || !(total > 0 && total < 1e3)) return false;
    const samples = this.samples;
    samples.push(total);
    if (samples.length < 5) return false;
    if (samples.length > 5) samples.shift();
    const median = samples.slice().sort((first, second) => first - second)[2];
    if (median >= 8.9 || this.quiet === 0) this.calmSince = now;
    this.quiet = median < 8.9 ? this.quiet + 1 : 0;
    const canRise = this.quiet >= 10 && now - this.calmSince >= 1900 && now >= this.riseAfter;
    let nextScale = this.scale;
    const adaptive = this.mode === 'adaptive';
    const slowLimit = adaptive ? 14.1 : 15.45;
    if (median > slowLimit) {
      const target = adaptive ? 11.2 : 12.8;
      nextScale = Math.max(this.floor, this.scale * Math.max(0.765, Math.sqrt(target / median)));
    } else if (canRise) nextScale = Math.min(this.ceiling, this.scale * 1.135);
    const previousPressure = this.pressure;
    if (this.mode === 'auto') {
      if (median > slowLimit && nextScale === 1 && this.scale === 1) this.pressure = 1;
      else if (canRise) this.pressure = 0;
    } else if (this.mode === 'adaptive') this.pressure = nextScale < 0.8 ? 2 : nextScale < 1 ? 1 : 0;
    if (nextScale === this.scale && previousPressure === this.pressure) return false;
    if (nextScale > this.scale && this.ceiling - nextScale < 0.018) nextScale = this.ceiling;
    if (nextScale < this.scale && nextScale - this.floor < 0.018) nextScale = this.floor;
    this.until = now + (nextScale < this.scale || previousPressure < this.pressure ? 1100 : 280);
    this.riseAfter = now + 3250;
    this.scale = nextScale;
    this.samples.length = 0;
    this.quiet = 0;
    return true;
  }
}

/**
 * Counts command buffers the GPU has not finished yet, so the caller can skip
 * frames when two are pending, and measures submit-to-done time as a fallback
 * frame timing.
 */
export class GpuSubmitBacklog {
  pending = 0;
  count = 0;
  fallback: FrameTiming | null = null;
  get full(): boolean {
    return this.pending >= 2;
  }
  submit(queue: GPUQueue, onError: (error: any) => void, measure: boolean = false, every: number = 13): void {
    this.pending++;
    const startedAt = measure && this.count++ % every === 0 ? performance.now() : null;
    queue.onSubmittedWorkDone().then(
      () => {
        this.pending--;
        if (startedAt !== null) this.fallback = { total: performance.now() - startedAt };
      },
      (error: any) => {
        this.pending--;
        onError(error);
      },
    );
  }
}

export const RENDER_QUALITY_TIERS = [
  {
    name: t("Performance"),
    rate: 0.6,
    shadow: 832,
    pitch: 14,
    columns: 216,
    rows: 132,
    slices: 24,
    occlusion: 1 / 3,
    mirror: 0,
    patches: 0,
  },
  {
    name: t("Low"),
    rate: 0.774,
    shadow: 1024,
    pitch: 12,
    columns: 230,
    rows: 138,
    slices: 26,
    occlusion: 1 / 3,
    mirror: 23500,
    patches: 24,
  },
  {
    name: t("Balanced"),
    rate: 0.91,
    shadow: 1280,
    pitch: 9,
    columns: 324,
    rows: 198,
    slices: 31,
    occlusion: 0.4,
    mirror: 48500,
    patches: 40,
  },
  {
    name: t("Cinematic"),
    rate: 1,
    shadow: 1536,
    pitch: 7,
    columns: 416,
    rows: 250,
    slices: 37,
    occlusion: 0.5,
    mirror: 75e3,
    patches: 64,
  },
];

export function stepCountForRenderRate(rate: number): number {
  return rate > 0.95 ? 27 : rate > 0.85 ? 22 : 16;
}

/** Index into the quality tiers for a resolution mode, a quality setting, the render scale and the pressure level. */
export function selectQualityTierIndex(mode: string, quality: string, scale: number, pressure: number = 0): number {
  if (mode === 'fast') return 0;
  if (quality === 'cinematic') return 3;
  if (quality === 'balanced') return 2;
  if (quality === 'low') return 1;
  if (mode === 'adaptive') {
    if (pressure >= 2 || scale < 0.8) return 1;
    if (pressure > 0 || scale < 1) return 2;
  }
  return mode === 'auto' && pressure > 0 ? 2 : 3;
}

export function viewportDetailLimitForTier(height: number, projectionScale: number, tier: number): number {
  if (tier >= 3) return 13;
  const span = height * projectionScale * 0.5 * 0.00325;
  return Math.min(13, Math.max(tier === 2 ? 9 : 5.7, span / (tier === 2 ? 0.247 : 0.32)));
}

/** The settings of one quality tier with the mist and mirror buffer sizes for a viewport. */
export function qualityTierSettingsForViewport(width: number, height: number, tier: number) {
  const settings = RENDER_QUALITY_TIERS[tier];
  const mistPitch = Math.max(settings.pitch, width / settings.columns, height / settings.rows);
  const mirrorPitch = settings.mirror ? Math.max(6, Math.sqrt((width * height) / settings.mirror)) : Math.max(width, height);
  return {
    ...settings,
    mistWidth: Math.ceil(width / mistPitch),
    mistHeight: Math.ceil(height / mistPitch),
    mirrorWidth: Math.ceil(width / mirrorPitch),
    mirrorHeight: Math.ceil(height / mirrorPitch),
  };
}

/**
 * Light bins (24 slots each: a count followed by light indices) with the
 * lights of broken fixtures removed once their break flash is over.
 */
export class BrokenLightBinFilter {
  declare base: any;
  declare bins: any;
  declare off: Uint8Array;
  declare saved: Uint8Array;
  declare until: number;
  declare time: number;
  declare revision: any;

  constructor(base: any, lightCount: number) {
    this.base = base;
    this.bins = base.slice();
    this.off = new Uint8Array(lightCount);
    this.saved = new Uint8Array(lightCount);
    this.until = Infinity;
    this.time = 0;
  }
  /** Returns true when the bins were rebuilt. */
  update(lights: any, now: number): boolean {
    if (lights.revision === this.revision && now >= this.time && now < this.until) return false;
    this.time = now;
    this.until = Infinity;
    this.revision = lights.revision;
    const { base: base, bins: bins, off: off, saved: saved } = this;
    off.fill(0);
    for (const broken of lights.broken) {
      const darkAt = broken.time + 0.11;
      if (!broken.cold && now < darkAt) this.until = Math.min(this.until, darkAt);
      else off[broken.fixture.source] = 1;
    }
    let changed = false;
    for (let index = 0; index < off.length; index++)
      if (off[index] !== saved[index]) {
        changed = true;
        break;
      }
    if (!changed) return false;
    saved.set(off);
    for (let bin = 0; bin < base.length; bin += 24) {
      let kept = 0;
      for (let slot = bin + 1; slot <= bin + base[bin]; slot++) {
        const light = base[slot];
        if (!off[light]) bins[bin + ++kept] = light;
      }
      bins[bin] = kept;
    }
    return true;
  }
}

export function isCoarseTouchDevice(scope: any = globalThis): boolean {
  return scope.navigator?.maxTouchPoints > 0 && scope.matchMedia?.('(pointer: coarse)').matches === true;
}

export function usesTouchResolutionBudget(mode: string, scope: any = globalThis): boolean {
  return (mode === 'auto' || mode === 'adaptive' || mode === 'fast') && isCoarseTouchDevice(scope);
}
