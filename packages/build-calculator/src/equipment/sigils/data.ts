/** Canonical exotic item IDs verified against the public GW2 items API. */
export const SIGIL_IDS = Object.freeze({
  BLOODLUST: 24575,
  CORRUPTION: 24578,
  CRUELTY: 67341,
  STARS: 86170,
  ACCURACY: 24618,
  FORCE: 24615,
  BURSTING: 44944,
  MALICE: 44950,
  AGONY: 24612,
  SMOLDERING: 24624,
  VENOM: 24632,
  DEMONS: 24583,
  IMPACT: 24868,
  NIGHT: 36053,
  // Undead Slaying supplies the item identity for the generic matching-enemy build option.
  SLAYING: 24642,
  AIR: 24554,
  BLIGHT: 67913,
  EARTH: 24560,
  STRENGTH: 24562,
  FRAILTY: 24567,
  TORMENT: 48911,
  DOOM: 24609,
  ENERGY: 24607,
  GEOMANCY: 24605,
  HYDROMANCY: 24597,
  MISCHIEF: 68436,
  ICE: 24555,
  SEVERANCE: 84505,
  FRENZY: 82876,
  CONCENTRATION: 72339
});

export interface SigilStats {
  readonly id: number;
  readonly stackingStats?: Readonly<Record<string, number>>;
  readonly criticalChance?: number;
  readonly strikeDamageA?: number;
  readonly strikeDamageM?: number;
  readonly nightStrikeDamageM?: number;
  readonly conditionDamageA?: number;
  readonly conditionDuration?: number;
  readonly bleedingDuration?: number;
  readonly burningDuration?: number;
  readonly poisonDuration?: number;
  readonly tormentDuration?: number;
  readonly boonDuration?: number;
  readonly procPrecision?: number;
  readonly procFerocity?: number;

  readonly [field: string]: unknown;
}

export const SIGIL_STATS: Readonly<Record<string, SigilStats>> = {
  // Stacking sigils assume 25 prebuilt stacks, retained while either equipped set carries the sigil.
  Bloodlust: { id: SIGIL_IDS.BLOODLUST, stackingStats: { Power: 250 } },
  Corruption: { id: SIGIL_IDS.CORRUPTION, stackingStats: { 'Condition Damage': 250 } },
  Cruelty: { id: SIGIL_IDS.CRUELTY, stackingStats: { Ferocity: 250 } },
  Stars: {
    id: SIGIL_IDS.STARS,
    stackingStats: {
      Power: 50,
      Precision: 50,
      Toughness: 50,
      Vitality: 50,
      Ferocity: 50,
      'Condition Damage': 50,
      Expertise: 50,
      Concentration: 50,
      'Healing Power': 50
    }
  },
  Accuracy: { id: SIGIL_IDS.ACCURACY, criticalChance: 7 },
  Force: { id: SIGIL_IDS.FORCE, strikeDamageA: 5 },
  Bursting: { id: SIGIL_IDS.BURSTING, conditionDamageA: 5 },
  Malice: { id: SIGIL_IDS.MALICE, conditionDuration: 10 },
  Agony: { id: SIGIL_IDS.AGONY, bleedingDuration: 20 },
  Smoldering: { id: SIGIL_IDS.SMOLDERING, burningDuration: 20 },
  Venom: { id: SIGIL_IDS.VENOM, poisonDuration: 20 },
  Demons: { id: SIGIL_IDS.DEMONS, tormentDuration: 20 },
  Impact: { id: SIGIL_IDS.IMPACT, strikeDamageA: 3 },
  Night: { id: SIGIL_IDS.NIGHT, strikeDamageA: 3, nightStrikeDamageM: 7 },
  // One generic slaying sigil assumes a matching enemy, so both bonuses are always active.
  Slaying: { id: SIGIL_IDS.SLAYING, strikeDamageA: 3, strikeDamageM: 7 },
  Air: { id: SIGIL_IDS.AIR },
  Blight: { id: SIGIL_IDS.BLIGHT },
  Earth: { id: SIGIL_IDS.EARTH },
  Strength: { id: SIGIL_IDS.STRENGTH },
  Frailty: { id: SIGIL_IDS.FRAILTY },
  Torment: { id: SIGIL_IDS.TORMENT },
  Doom: { id: SIGIL_IDS.DOOM },
  Energy: { id: SIGIL_IDS.ENERGY },
  Geomancy: { id: SIGIL_IDS.GEOMANCY },
  Hydromancy: { id: SIGIL_IDS.HYDROMANCY },
  Mischief: { id: SIGIL_IDS.MISCHIEF },
  Ice: { id: SIGIL_IDS.ICE },
  Severance: { id: SIGIL_IDS.SEVERANCE, procPrecision: 250, procFerocity: 250 },
  Frenzy: { id: SIGIL_IDS.FRENZY },
  Concentration: { id: SIGIL_IDS.CONCENTRATION, boonDuration: 10 }
};

export const SIGIL_NAMES: readonly string[] = Object.keys(SIGIL_STATS).sort((left, right) => left.localeCompare(right));

const CONDITION_SIGILS = new Set([
  'Agony',
  'Blight',
  'Bursting',
  'Corruption',
  'Demons',
  'Doom',
  'Earth',
  // Frailty belongs with condition-applying sigils even though Vulnerability amplifies all damage.
  'Frailty',
  'Geomancy',
  'Ice',
  'Malice',
  'Smoldering',
  'Torment',
  'Venom'
]);

export const SIGIL_GROUPS = [
  { label: 'Power', items: SIGIL_NAMES.filter((name) => !CONDITION_SIGILS.has(name)) },
  { label: 'Condition', items: SIGIL_NAMES.filter((name) => CONDITION_SIGILS.has(name)) }
];
