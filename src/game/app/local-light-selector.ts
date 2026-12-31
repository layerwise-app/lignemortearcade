interface RankedLight {
  l: any;
  i: number;
  energy: number;
  value: number;
  /** Set when the light enters the local set. */
  fade: number;
}

export const LOCAL_LIGHT_SLOTS = 8;
export const LOCAL_LIGHT_BLOCK_FLOATS = 4 + LOCAL_LIGHT_SLOTS * 8;
export const lightLuminance = (rgb: ArrayLike<number>): number => 0.29 * rgb[0] + 0.59 * rgb[1] + 0.12 * rgb[2];
export const squareOf = (value: number): number => value * value;

/**
 * Picks the few station lights that matter most to the camera each frame and writes
 * them, after the four fixed dynamic lights, into a block of the frame uniforms.
 */
export class LocalLightSelector {
  declare list: RankedLight[];
  declare local: RankedLight[];
  declare sorted: RankedLight[];
  declare count: number;

  constructor(scene: any) {
    this.list = scene.lights.map((light: any, index: number) => ({ l: light, i: index, energy: lightLuminance(light.rgb), value: 0 }));
    this.local = [];
    this.sorted = [];
  }

  reset(): void {
    this.local.length = 0;
  }

  update(frame: any, offset: number, quality: number, state: any, forceShadows: any, dt: number): void {
    const values = frame.values;
    const budget = quality > 1 ? 4 : quality > 0 ? 2 : 0;
    if (!quality) {
      this.reset();
      values.fill(0, offset, offset + LOCAL_LIGHT_BLOCK_FLOATS);
      this.count = 0;
      return;
    }
    const castShadows = forceShadows || !!state.enemies?.length || !!state.director?.aboard?.length;
    const eyeX: number = values[128];
    const eyeY: number = values[129];
    const eyeZ: number = values[130];
    this.sorted.length = 0;
    for (const entry of this.list) {
      const { l: light, i: index } = entry;
      entry.value = 0;
      if (!budget || frame.fixtures.down[index] || !frame.flames.gain[index]) continue;
      const dx = light.p[0] - eyeX;
      const dy = light.p[1] - eyeY;
      const dz = light.p[2] - eyeZ;
      const distanceSq = dx * dx + dy * dy + dz * dz;
      if (distanceSq > squareOf(light.radius + 13) || dx * values[132] + dy * values[133] + dz * values[134] < -light.radius)
        continue;
      const relay = frame.relays[index];
      const relayGain = 1 + (relay - 1) * (relay > 1 ? values[251] : values[250]);
      const reach = light.radius / (light.radius + 3);
      const importance = (entry.energy * relayGain * reach * squareOf(reach)) / (4 + distanceSq);
      if (!(importance < 0.003)) {
        entry.value = importance * (this.local.includes(entry) ? 1.35 : 1);
        this.sorted.push(entry);
      }
    }
    this.sorted.sort((a, b) => b.value - a.value);
    for (const entry of this.local) {
      const rank = this.sorted.indexOf(entry);
      const selected = rank >= 0 && rank < budget;
      entry.fade = selected ? Math.min(1, entry.fade + dt * 6.7) : Math.max(0, entry.fade - dt * 9);
    }
    this.local = this.local.filter((entry) => entry.fade > 0 && entry.value > 0);
    if (this.local.length > budget) this.local.length = budget;
    for (const entry of this.sorted) {
      if (this.local.length === budget) break;
      if (!this.local.includes(entry)) {
        entry.fade = frame.history ? Math.min(1, dt * 6.7) : 1;
        this.local.push(entry);
      }
    }
    values.fill(0, offset, offset + LOCAL_LIGHT_BLOCK_FLOATS);
    let shadowMask = 0;
    const base = offset + 4;
    for (let slot = 0; slot < 4; slot++) {
      const source = [188, 192, 268, 152][slot];
      const target = base + slot * 8;
      const strength = values[source + 3];
      if (!(slot === 2 ? strength < 0 || strength > 0.91 : strength < 0.001)) {
        values[target] = values[source];
        values[target + 1] = values[source + 1];
        values[target + 2] = values[source + 2];
        values[target + 3] = 11;
        if (castShadows) shadowMask |= 1 << slot;
      }
    }
    for (let slot = 0; slot < this.local.length; slot++) {
      const { l: light, i: index, fade } = this.local[slot];
      const target = base + (4 + slot) * 8;
      const relay = frame.relays[index];
      const gain = (1 + (relay - 1) * (relay > 1 ? values[251] : values[250])) * frame.flames.gain[index] * fade;
      values.set(light.p, target);
      values[target + 3] = light.radius;
      values[target + 4] = light.rgb[0] * gain;
      values[target + 5] = light.rgb[1] * gain;
      values[target + 6] = light.rgb[2] * gain;
      values[target + 7] = index;
      if (castShadows) shadowMask |= 1 << (4 + slot);
    }
    values[offset] = shadowMask;
    values[offset + 1] = this.local.length;
    values[offset + 2] = quality;
    this.count = shadowMask ? 32 - Math.clz32(shadowMask) : 0;
  }
}
