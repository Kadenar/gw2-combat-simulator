/** Owns infusion constants shared by build calculation and the gear controls. */
export const INFUSION_BONUS = 5;

/** Exclude bonuses without discarding the saved allocation used when infusions are re-enabled. */
export function includedInfusions<T>(build: { includeInfusions?: boolean; infusions?: readonly T[] }): readonly T[] {
  return build.includeInfusions === false ? [] : build.infusions || [];
}

export const INFUSION_STATS = [
  'Power',
  'Precision',
  'Condition Damage',
  'Expertise',
  'Concentration',
  'Healing Power',
  'Vitality',
  'Toughness'
];
