import { clonePoint3, createSimRandom, horizontalDistance } from './sim-math-box-colliders';
import { dailyChallengeBonusForDay } from './daily-challenge-replay-codec';
import { formatNumber, t, tx } from '../i18n';

interface ArcadePerkInfo {
  name: string;
  icon: string;
  group: string;
  cap?: number;
  desc: string;
}

interface ScoreExtra {
  label: string;
  points: number;
}

export const ARCADE_PERKS: Record<string, ArcadePerkInfo> = {
  power: {
    name: t("Stopping power"),
    icon: "rounds",
    group: t("Weapons"),
    cap: 3,
    desc: t("+15% damage with guns and melee attacks."),
  },
  steady: {
    name: t("Steady grip"),
    icon: "grip",
    group: t("Weapons"),
    cap: 3,
    desc: t("Reduce spread and recoil by 20%."),
  },
  fast: {
    name: t("Quick hands"),
    icon: "speed",
    group: t("Weapons"),
    cap: 3,
    desc: t("Reload every weapon 18% faster."),
  },
  time: {
    name: t("Extra stop"),
    icon: "clock",
    group: t("Combo"),
    cap: 3,
    desc: t("Add half a second to every combo window."),
  },
  wager: {
    name: t("High stakes"),
    icon: "bank",
    group: t("Score"),
    cap: 3,
    desc: t("Add 10% of each chained kill to the amount you can bank."),
  },
  storm: {
    name: t("Long fuse"),
    icon: "bolt",
    group: t("Overdrive"),
    cap: 3,
    desc: t("Keep unlimited ammo and bonus damage for 2 more seconds."),
  },
  mend: {
    name: t("Second wind"),
    icon: "cross",
    group: t("Recovery"),
    cap: 2,
    desc: t("Restore 2 health for each headshot kill and 5 for melee."),
  },
  flares: {
    name: t("Signal case"),
    icon: "flare",
    group: t("Equipment"),
    cap: 1,
    desc: t("Refill both flares now. Gain one more after every wave."),
  },
  jackpot: {
    name: t("Double down"),
    icon: "die",
    group: t("Roulette"),
    cap: 1,
    desc: t("Double the bonus for every successful weapon challenge."),
  },
  kit: {
    name: t("Trauma kit"),
    icon: "cross",
    group: tx('upgrade category', "Instant"),
    desc: t("Return to 100 health before the next wave."),
  },
  ammo: { name: t("Armoury"), icon: "rounds", group: tx('upgrade category', "Instant"), desc: t("Fill reserve ammo and both flares.") },
  charge: {
    name: t("Full charge"),
    icon: "bolt",
    group: tx('upgrade category', "Instant"),
    desc: t("Store a full Overdrive charge. Press {key} to use it.", { key: 'T' }),
  },
  boost: {
    name: t("Rush hour"),
    icon: "speed",
    group: tx('upgrade category', "Instant"),
    desc: t("Extra 5 seconds of Overdrive at the next wave start."),
  },
  credit: {
    name: t("Express fare"),
    icon: "bank",
    group: tx('upgrade category', "Instant"),
    desc: t("Secure {points} points per wave cleared.", { points: formatNumber(1e3) }),
  },
  zone: {
    name: t("Long stay"),
    icon: "target",
    group: t("Bonus zones"),
    desc: t("The next double-score zone lasts an extra 20 seconds."),
  },
};
export const WEAPON_PERK_IDS = ['power', 'steady', 'fast'];
export const SCORING_PERK_IDS = ['time', 'wager', 'storm', 'jackpot'];
export const RECOVERY_PERK_IDS = ['mend', 'flares'];
export const BONUS_ZONE_SPOTS = [
  [-6.4, 25],
  [-6.25, 14.25],
  [-6.4, 3.8],
  [-6.55, -5.9],
  [-6.45, -15.6],
  [-6.1, -25.9],
  [6.25, 24],
  [6.35, 15.8],
  [6.35, 3],
  [6.45, -7.65],
  [6.2, -17.5],
  [6.3, -26.1],
  [-17.3, 9.7],
  [-17.35, -11.1],
  [12, 4.75],
];
export const stationAreaLabel = (x: number) => (x < -10 ? t('Concourse') : x > 10 ? t('Ticket hall') : x < 0 ? t('West platform') : t('East platform'));

/** Arcade mode rules that sit beside the combo: perks, Overdrive, weapon roulette, bonus zones, banking. */
export class ArcadeRules {
  perks: Record<string, number> = {};
  overdrive = 0;
  charge = 0;
  cooldown = 0;
  roulette: any = null;
  hotspot: any = null;
  nextStop = 6;
  zoneExtra = 0;
  draft: { wave: number; hand: string[] } | null = null;
  banked = 0;
  busted = 0;
  trainKills = 0;
  trainScore = 0;
  declare deal: () => number;
  declare spin: () => number;
  declare route: () => number;
  declare score: any;
  declare window: number;
  declare extension: number;

  constructor(options: any) {
    this.deal = createSimRandom(options.seed ^ 912089);
    this.spin = createSimRandom(options.seed ^ 34625);
    this.route = createSimRandom(options.seed ^ 1065);
  }

  /** Overdrive length in seconds. */
  get duration(): number {
    return 7 + 2 * (this.perks.storm || 0);
  }

  /** Deals the three-perk hand offered during the break after a wave. */
  choosePerks(game: any): void {
    const belowCap = (perk: string) => (this.perks[perk] || 0) < (ARCADE_PERKS[perk].cap as number);
    const upgrades = [...WEAPON_PERK_IDS, ...SCORING_PERK_IDS, ...RECOVERY_PERK_IDS].filter(belowCap);
    const instants = ['credit', 'zone', 'boost'];
    if (game.player.health < 100) instants.push('kit');
    if (game.arsenal.canRefill() || game.signals.charges < 2) instants.push('ammo');
    if (this.charge < 100) instants.push('charge');
    const hand: string[] = [];
    const dealFrom = (pool: string[]) => {
      if (pool.length) hand.push(pool[Math.floor(this.deal() * pool.length)]);
    };
    dealFrom(WEAPON_PERK_IDS.filter(belowCap));
    dealFrom(SCORING_PERK_IDS.filter(belowCap));
    while (hand.length < 3) {
      const recovery = RECOVERY_PERK_IDS.filter(belowCap);
      const remaining = [...upgrades, ...instants].filter((perk) => !hand.includes(perk));
      if (hand.length === 2 && game.player.health <= 40 && !hand.includes('kit')) hand.push('kit');
      else if (hand.length === 2 && recovery.length && !recovery.some((perk: string) => hand.includes(perk)) && this.deal() < 0.57) dealFrom(recovery);
      else dealFrom(remaining);
    }
    this.draft = { wave: game.director.wave, hand: hand };
    game.emit('draft', { wave: game.director.wave });
  }

  selectPerk(game: any, choice: number): void {
    if (game.director.phase !== 'break' || !this.draft || ![1, 2, 3].includes(choice)) return;
    const perk = this.draft.hand[choice - 1];
    this.draft = null;
    if (ARCADE_PERKS[perk].cap) this.perks[perk] = (this.perks[perk] || 0) + 1;
    if (perk === 'kit') game.player.health = 100;
    if (perk === 'flares' || perk === 'ammo') game.signals.charges = 2;
    if (perk === 'ammo') {
      for (let round = 0; round < 4; round++) game.arsenal.resupply();
    }
    if (perk === 'charge') this.charge = 100;
    if (perk === 'boost') this.overdrive += 5;
    if (perk === 'zone') this.zoneExtra += 20;
    if (perk === 'credit') this.pay(game, 1e3 * game.director.wave, 'EXPRESS FARE');
    if (perk === 'time' && this.score.combo) {
      this.score.remaining += 0.5;
      this.score.duration += 0.5;
    }
    game.emit('upgrade', { perk: perk, rank: this.perks[perk] || 1 });
  }

  /** Adds points straight to the total, outside the combo. */
  pay(game: any, points: number, label: string): void {
    const score = this.score;
    score.total += points;
    game.emit('score', {
      location: 'bank',
      label: label,
      base: points,
      multiplier: 1,
      points: points,
      total: score.total,
      extras: [],
      combo: score.combo,
      wave: game.director.wave,
      enemyId: null,
      pos: clonePoint3(game.player),
    });
  }

  /** Cashes in the pot built by the current chain and ends the chain. */
  bank(game: any): void {
    const score = this.score;
    if (score.pot) {
      this.banked += score.pot;
      game.emit('bank', { points: score.pot, combo: score.combo });
      this.pay(game, score.pot, 'BANKED');
      this.resetChain();
    }
  }

  resetChain(): void {
    const score = this.score;
    score.combo = score.comboFloor = score.remaining = score.pot = 0;
    score.multiplier = 1;
    score.duration = this.window;
    score.nextCombo = 2;
    this.extension = 0;
  }

  survived(game: any): void {
    this.pay(game, 1e3 * game.director.wave, 'LAST TRAIN SURVIVED');
    if (game.options.train) this.bank(game);
  }

  /** Starts a weapon challenge: three kills with a randomly drawn other weapon within ten seconds. */
  startRoulette(game: any): void {
    if (this.cooldown || this.roulette) return;
    const slots = game.arsenal.slots;
    const candidates = slots.filter(
      (slot: any) => slot !== game.arsenal.gun && (game.line.assault || this.overdrive || slot.ammo + slot.reserve > 0),
    );
    if (!candidates.length) return;
    const drawn = candidates[Math.floor(this.spin() * candidates.length)];
    const weapon = drawn.name;
    const points = (3e3 + game.director.wave * 250) * (this.perks.jackpot ? 2 : 1);
    this.roulette = { weapon: weapon, slot: slots.indexOf(drawn) + 1, points: points, remaining: 10, kills: 0 };
    game.emit('roulette', { weapon: weapon, duration: 10 });
  }

  activate(game: any, input: any): void {
    if (input.overdrive && this.charge === 100 && this.overdrive <= 0) {
      this.overdrive = this.duration;
      this.charge = 0;
      game.emit('overdrive', { duration: this.duration });
    }
    if (input.roulette) this.startRoulette(game);
  }

  /** Moves the double-score zone to a reachable spot away from the player and the previous zone. */
  placeZone(game: any): void {
    const { nav, player } = game;
    let bestScore = Infinity;
    let spot: any;
    for (const [x, z] of BONUS_ZONE_SPOTS) {
      if (!Number.isFinite(nav.ground(x, z))) continue;
      const cell = nav.nearest({ x: x, z: z }, true);
      if (cell < 0) continue;
      const walk = nav.cost[cell] * 0.25;
      const candidate = { x: nav.x(cell), y: nav.heights[cell], z: nav.z(cell) };
      if (walk > 21 || horizontalDistance(player, candidate) < 6 || (this.hotspot && horizontalDistance(this.hotspot, candidate) < 6)) continue;
      const candidateScore = Math.abs(walk - 12) + this.route() * 7;
      if (candidateScore >= bestScore) continue;
      bestScore = candidateScore;
      spot = candidate;
    }
    this.hotspot = null;
    if (!spot) {
      this.nextStop = 2;
      return;
    }
    const duration = 16 + this.zoneExtra;
    this.zoneExtra = 0;
    this.hotspot = {
      ...spot,
      label: stationAreaLabel(spot.x),
      remaining: duration,
      duration: duration,
      radius: 2.85,
      active: false,
      chime: 0,
    };
    game.emit('hotspot', { pos: spot, radius: this.hotspot.radius, duration: duration });
  }

  /** Per-tick arcade rules. Returns false while play is paused (break, or waiting for the last train). */
  updateRules(game: any, dt: number, input: any): boolean {
    const director = game.director;
    if (input.pick) this.selectPerk(game, input.pick);
    if (input.bank) {
      if (this.score.pot) this.bank(game);
      else game.emit('unavailable', { action: 'bank' });
    }
    if (director.phase === 'break' || (game.line.last && !game.line.assault)) return false;
    this.overdrive = Math.max(0, this.overdrive - dt);
    this.cooldown = Math.max(0, this.cooldown - dt);
    if (this.roulette && (this.roulette.remaining -= dt) <= 0) {
      this.roulette = null;
      this.cooldown = 10;
      game.emit('missed', {});
    }
    if (input.overdrive && this.charge < 100 && !this.overdrive) {
      game.emit('unavailable', { action: 'overdrive', needed: (100 - this.charge) / 25 });
    }
    if (input.overdrive || input.roulette) this.activate(game, input);
    if (game.line.assault) return true;
    const zone = this.hotspot;
    if (zone) {
      zone.remaining -= dt;
      if (zone.remaining <= 0) this.placeZone(game);
      else {
        const inside = horizontalDistance(game.player, zone) <= zone.radius && Math.abs(game.player.y - zone.y) < 1.2;
        if (inside && !zone.active && game.time >= zone.chime) {
          game.emit('inside', { pos: clonePoint3(zone) });
          zone.chime = game.time + 2.5;
        }
        zone.active = inside;
      }
    } else if ((this.nextStop -= dt) <= 0) this.placeZone(game);
    return true;
  }

  onKill(game: any, weapon: string, location: string, points: number): void {
    const score = this.score;
    if (score.combo >= 2) {
      const percent = 10 + score.multiplier * 3 + (this.perks.wager || 0) * 10;
      score.pot += Math.round((points * percent) / 100);
    }
    if (score.multiplier === 8 && this.overdrive <= 0 && this.charge < 100) {
      this.charge += 25;
      if (this.charge === 100) game.emit('charged', { duration: this.duration });
    }
    if (game.line.assault) {
      this.trainKills++;
      this.trainScore += points;
    }
    if (this.perks.mend && (location === 'head' || weapon === 'melee') && game.player.health > 0) {
      const heal = this.perks.mend * (weapon === 'melee' ? 5 : 2);
      game.player.health = Math.min(100, game.player.health + heal);
    }
  }
}

/** Base points and label per kill location or cause. */
export const KILL_SCORE_TABLE: Record<string, [number, string]> = {
  head: [260, "HEADSHOT"],
  chest: [140, "CHEST"],
  gut: [120, "GUT SHOT"],
  arm: [80, "ARM SHOT"],
  leg: [60, "LEG SHOT"],
  melee: [300, "MELEE"],
  flare: [180, "FLARE KILL"],
  train: [325, "RUN OVER"],
  fire: [195, "IGNITED"],
  explosion: [225, "BLAST KILL"],
  environment: [195, "HAZARD"],
};
/**
 * What the HUD shows for each score label. The labels themselves stay as they are:
 * the HUD and the sound cues compare them.
 */
const SCORE_LABEL_TEXT: Record<string, string> = {
  HEADSHOT: t('HEADSHOT'),
  CHEST: tx('score callout, kill by a chest hit', 'CHEST'),
  'GUT SHOT': t('GUT SHOT'),
  'ARM SHOT': t('ARM SHOT'),
  'LEG SHOT': t('LEG SHOT'),
  MELEE: t('MELEE'),
  'FLARE KILL': t('FLARE KILL'),
  'RUN OVER': t('RUN OVER'),
  IGNITED: t('IGNITED'),
  'BLAST KILL': t('BLAST KILL'),
  HAZARD: tx('score callout, kill by the surroundings', 'HAZARD'),
  'EXPRESS FARE': t('EXPRESS FARE'),
  BANKED: t('BANKED'),
  'LAST TRAIN SURVIVED': t('LAST TRAIN SURVIVED'),
  BRUTE: t('BRUTE'),
  RUNNER: t('RUNNER'),
  'POINT BLANK': t('POINT BLANK'),
  'LONG SHOT': t('LONG SHOT'),
  'LAST ROUND': t('LAST ROUND'),
  PIERCING: tx('score callout, shot through cover or another enemy', 'PIERCING'),
  'JUMP SHOT': t('JUMP SHOT'),
  DAILY: tx('score callout, daily challenge bonus', 'DAILY'),
  COUNTER: tx('score callout, kill of an attacking enemy', 'COUNTER'),
  AMBUSH: t('AMBUSH'),
  'MULTI KILL': t('MULTI KILL'),
  'DOUBLE KILL': t('DOUBLE KILL'),
  BLITZ: tx('score callout, three fast kills', 'BLITZ'),
  'RAPID KILL': t('RAPID KILL'),
  CLUTCH: tx('score callout, kill at low health', 'CLUTCH'),
  OVERDRIVE: t('OVERDRIVE'),
  SUPERCHARGED: t('SUPERCHARGED'),
  GUARD: tx('score callout, enemy type', 'GUARD'),
  INSPECTOR: tx('score callout, enemy type', 'INSPECTOR'),
  CRAWLER: tx('score callout, enemy type', 'CRAWLER'),
  CLIMBER: tx('score callout, enemy type', 'CLIMBER'),
  'AIR INTERCEPT': t('AIR INTERCEPT'),
  'ARMOUR BREAK': t('ARMOUR BREAK'),
  ROULETTE: t('ROULETTE'),
  'ZONE ×2': t('ZONE ×2'),
  UNTOUCHED: t('UNTOUCHED'),
  'TIME BONUS': t('TIME BONUS'),
  'PERFECT WAVE': t('PERFECT WAVE'),
  'WAVE CLEAR': t('WAVE CLEAR'),
};
const TRAIN_BONUS_LABEL_PREFIX = 'TRAIN ×';

/** The text to show for the `label` of a score event or of one of its extras. */
export const scoreLabelText = (label: string): string =>
  SCORE_LABEL_TEXT[label] ??
  (label.startsWith(TRAIN_BONUS_LABEL_PREFIX)
    ? t('TRAIN ×{multiplier}', { multiplier: label.slice(TRAIN_BONUS_LABEL_PREFIX.length) })
    : label);
/** Combo count at which each multiplier level is reached. */
export const COMBO_MULTIPLIER_STEPS = [1, 2, 3, 5, 7, 10, 14, 18];

export function createScoreState() {
  return {
    pot: 0,
    total: 0,
    combo: 0,
    bestCombo: 0,
    multiplier: 1,
    remaining: 0,
    duration: 0,
    kills: 0,
    headshots: 0,
    perfectWaves: 0,
    nextCombo: 2,
    comboFloor: 0,
  };
}

/** Arcade mode: wave composition, combo chain, kill scoring and wave-clear rewards. */
export class ArcadeScoring extends ArcadeRules {
  lastKill = -Infinity;
  rapid = 0;
  simultaneous = 0;
  extension = 0;
  declare offer: any;
  declare hard: boolean;
  declare rng: () => number;
  declare untouched: boolean;
  declare started: number;
  declare count: number;

  constructor(options: any, score: any) {
    super(options);
    this.score = score;
    this.offer = options.day ? dailyChallengeBonusForDay(options.day) : null;
    this.hard = options.difficulty === 'hard';
    this.rng = createSimRandom(options.seed ^ 551883);
    this.window = this.hard ? 4.8 : 5.2;
    score.duration = this.window;
  }

  /**
   * Starts a wave and returns its spawn script, one letter per enemy
   * (s, r, b and the specials c, g, l, i).
   */
  begin(wave: number, time: number): string {
    this.draft = null;
    this.trainKills = this.trainScore = 0;
    if (wave % 5 === 1) this.nextStop = 6;
    this.untouched = true;
    this.started = time;
    const count = (this.count = Math.min(72, 8 + 4 * wave + (this.hard ? 4 : 0)));
    if (wave === 1) return this.hard ? 'srrssrrsrsbrsrsr' : 'ssrsrssrrssr';
    const rushWave = wave % 3 === 0;
    const runnerChance = Math.min(0.61, 0.32 + wave * 0.022 + (this.hard ? 0.07 : 0)) + (rushWave ? 0.14 : 0);
    const bruteChance = Math.min(0.24, 0.08 + wave * 0.018) * (rushWave ? 0.52 : 1);
    let script = rushWave ? 'rrsr' : 'rsbs';
    while (script.length < count) {
      const roll = this.rng();
      if (script.length === count - 1) script += 'r';
      else if (roll < bruteChance && !script.endsWith('b')) script += 'b';
      else if (roll < bruteChance + runnerChance && !script.endsWith('rrr')) script += 'r';
      else script += 's';
    }
    const letters = [...script];
    let needC = wave >= 2;
    let needG = wave >= 3;
    let needL = wave >= 3;
    let needI = wave % 4 === 0 || wave % 5 === 1;
    for (let index = 5; index < count - 1; index++) {
      const letter = letters[index];
      if (letter === 'b') continue;
      if (needI && index >= Math.floor(count * 0.42)) {
        needI = false;
        letters[index] = 'i';
        continue;
      }
      if (needC && index >= 6) {
        letters[index] = 'c';
        needC = false;
        continue;
      }
      if (needG && index >= 9) {
        letters[index] = 'g';
        needG = false;
        continue;
      }
      if (needL && index >= 13) {
        letters[index] = 'l';
        needL = false;
        continue;
      }
      if (wave >= 4 && letter === 's' && this.rng() < Math.min(0.44, wave * 0.04)) letters[index] = this.rng() < 0.36 ? 'c' : 'g';
      if (wave >= 6 && letter === 'r' && this.rng() < 0.15) letters[index] = 'l';
    }
    return letters.join('');
  }

  tick(game: any, dt: number, input: any = {}): void {
    const score = this.score;
    if (!this.updateRules(game, dt, input) || !score.combo) return;
    score.remaining -= dt;
    if (score.remaining <= 1e-8) {
      game.emit('chainEnd', { combo: score.combo, multiplier: score.multiplier, lost: score.pot });
      this.busted += score.pot;
      this.resetChain();
    }
  }

  wound(): void {
    this.untouched = false;
  }

  /** A hit that does not kill gives back a little combo time, up to the allowance set by the last kill. */
  contact(): void {
    const score = this.score;
    if (!score.combo || this.extension <= 0) return;
    const gain = Math.min(0.23, this.extension, score.duration - score.remaining);
    score.remaining += gain;
    this.extension -= gain;
  }

  award(game: any, entry: any): void {
    let points = entry.base;
    for (const extra of entry.extras) points += extra.points;
    points *= entry.multiplier;
    const score = this.score;
    score.total += points;
    if (entry.enemyId != null) this.onKill(game, entry.weapon, entry.location, points);
    game.emit('score', { ...entry, points: points, total: score.total, combo: score.combo, wave: game.director.wave });
  }

  kill(game: any, enemy: any, weapon: string, zone: string, pos: any, counter: any, ambush: any, details: any = {}): void {
    const location = (details.environment ? (KILL_SCORE_TABLE[details.environment] ? details.environment : 'environment') : null) || (KILL_SCORE_TABLE[weapon] ? weapon : zone);
    const score = this.score;
    const [basePoints, label] = KILL_SCORE_TABLE[location];
    const base = this.hard ? Math.round(basePoints * 1.25) : basePoints;
    const extras: ScoreExtra[] = [];
    const addExtra = (extraLabel: string, extraPoints: number) => extras.push({ label: extraLabel, points: extraPoints });
    const sinceLastKill = game.time - this.lastKill;
    this.simultaneous = sinceLastKill === 0 ? this.simultaneous + 1 : 1;
    this.rapid = sinceLastKill <= 0.8 + 1e-8 ? this.rapid + 1 : 1;
    this.lastKill = game.time;
    this.extension = 0.85;
    score.combo++;
    score.kills++;
    if (location === 'head') score.headshots++;
    score.bestCombo = Math.max(score.bestCombo, score.combo);
    const levelUp = score.combo === score.nextCombo;
    if (levelUp) score.multiplier++;
    score.nextCombo = COMBO_MULTIPLIER_STEPS[score.multiplier] || 0;
    score.comboFloor = COMBO_MULTIPLIER_STEPS[score.multiplier - 1];
    score.remaining = score.duration =
      Math.max(this.hard ? 3.25 : 3.5, this.window - (score.combo - 1) * 0.11) + 0.5 * (this.perks.time || 0);
    if (enemy.type === 'brute') addExtra('BRUTE', 250);
    if (enemy.type === 'runner') addExtra('RUNNER', 50);
    const distance = horizontalDistance(game.player, pos);
    if (['carbine', 'shotgun', 'marksman', 'smg'].includes(weapon)) {
      if (distance <= 2.5) addExtra('POINT BLANK', 100);
      else if (location === 'head' && distance >= 14) addExtra('LONG SHOT', 100);
      if (!game.arsenal.gun.ammo && !this.overdrive && !game.line.assault) addExtra('LAST ROUND', 100);
      if (details.penetration) addExtra('PIERCING', 200 * Math.min(3, Number(details.penetration)));
      if (!game.player.grounded && !game.player.mantle && game.player.jump > 0.05) addExtra('JUMP SHOT', 175);
    }
    const offer = this.offer;
    if (
      offer &&
      (offer.id === weapon ||
        offer.id === location ||
        (offer.id === 'close' && distance <= 4) ||
        (offer.id === 'flare' && ambush) ||
        (offer.id === 'rapid' && this.rapid > 1))
    ) {
      addExtra('DAILY', offer.points);
    }
    if (counter) addExtra('COUNTER', 125);
    if (ambush) addExtra('AMBUSH', 75);
    if (this.simultaneous >= 3) addExtra('MULTI KILL', 450);
    else if (this.simultaneous === 2) addExtra('DOUBLE KILL', 250);
    else if (this.rapid >= 3) addExtra('BLITZ', 150);
    else if (this.rapid === 2) addExtra('RAPID KILL', 75);
    if (game.player.health <= 25) addExtra('CLUTCH', 100);
    if (score.combo % 10 === 0) addExtra('OVERDRIVE', 250);
    if (this.overdrive > 0) addExtra('SUPERCHARGED', 75);
    if (enemy.role === 'guard') addExtra('GUARD', 200);
    if (enemy.role === 'boss') addExtra('INSPECTOR', 1e3);
    if (enemy.role === 'crawler') addExtra('CRAWLER', 75);
    if (enemy.role === 'climber') addExtra(enemy.airborne ? 'AIR INTERCEPT' : 'CLIMBER', enemy.airborne ? 275 : 125);
    if (enemy.brokenArmor) addExtra('ARMOUR BREAK', 100 * enemy.brokenArmor);
    if (this.roulette?.weapon === weapon && ++this.roulette.kills === 3) {
      const jackpot = this.roulette.points;
      this.roulette = null;
      this.cooldown = 10;
      game.emit('jackpot', { weapon: weapon, points: jackpot });
      addExtra('ROULETTE', jackpot);
    }
    const bonus = game.line.assault ? game.line.bonus : this.hotspot?.active ? 2 : 1;
    if (bonus > 1) {
      const subtotal = extras.reduce((sum, extra) => sum + extra.points, base);
      addExtra(game.line.assault ? 'TRAIN ×' + bonus : 'ZONE ×2', subtotal * (bonus - 1));
    }
    this.award(game, {
      weapon: weapon,
      base: base,
      label: label,
      extras: extras,
      location: location,
      pos: clonePoint3(pos),
      multiplier: score.multiplier,
      levelUp: levelUp,
      enemyId: enemy.id,
    });
  }

  /** Scores a cleared wave, restocks ammo and flares, then deals the perk hand. */
  clear(game: any, wave: number): void {
    const extras: ScoreExtra[] = [];
    if (this.untouched) {
      this.score.perfectWaves++;
      extras.push({ label: 'UNTOUCHED', points: 500 * wave });
    }
    const secondsLeft = Math.floor(4 + this.count * 2.2 - (game.time - this.started));
    if (!game.director.train && secondsLeft > 0) extras.push({ label: 'TIME BONUS', points: 50 * secondsLeft });
    const [carbine, shotgun] = game.arsenal.slots;
    const refill = {
      carbine: Math.min(150 - carbine.reserve, this.hard ? 18 : 24),
      shotgun: Math.min(35 - shotgun.reserve, this.hard ? 3 : 4),
      flares: Math.min(2 - game.signals.charges, +(wave % 3 === 0) + (this.perks.flares || 0)),
    };
    carbine.reserve += refill.carbine;
    shotgun.reserve += refill.shotgun;
    for (let flare = 0; flare < refill.flares; flare++) game.signals.refill();
    const additional: Record<string, number> = {};
    for (const slot of game.arsenal.slots) {
      const amount = slot.name === 'marksman' ? 6 : slot.name === 'smg' ? 24 : 0;
      if (!amount) continue;
      const room = (slot.max ?? 5 * slot.capacity) - slot.reserve;
      additional[slot.name] = Math.min(room, amount);
      slot.reserve += additional[slot.name];
    }
    this.award(game, {
      location: 'wave',
      base: 250 * wave,
      multiplier: 1,
      pos: clonePoint3(game.player),
      enemyId: null,
      label: this.untouched ? 'PERFECT WAVE' : 'WAVE CLEAR',
      extras: extras,
      refill: refill,
      additional: additional,
      levelUp: false,
    });
    this.choosePerks(game);
  }
}
