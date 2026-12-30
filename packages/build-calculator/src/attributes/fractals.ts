/** Apply potion bonuses after trait and utility conversions. */
import type { Gw2AttributeMap, Gw2AttributeSeed, Gw2FinalizedAttributeResult } from './types.js';

/** Total AR already includes account augmentations, infusions, and temporary bonuses. */
export interface FractalBuffs {
  enabled: boolean;
  agonyResistance: number;
  augmentation: 'none' | 'savant' | 'prodigy' | 'champion' | 'god';
}

// https://wiki.guildwars2.com/wiki/Fractal_Potion and the linked account augmentation effects.
export const FRACTAL_AUGMENTATIONS = {
  none: { label: 'None', damage: 0 },
  savant: { label: 'Fractal Savant (+1% damage)', damage: 0.01 },
  prodigy: { label: 'Fractal Prodigy (+2% damage)', damage: 0.02 },
  champion: { label: 'Fractal Champion (+4% damage)', damage: 0.04 },
  god: { label: 'Fractal God (+7% damage)', damage: 0.07 }
} as const;

export const DEFAULT_FRACTAL_BUFFS: Readonly<FractalBuffs> = Object.freeze({
  enabled: false,
  agonyResistance: 150,
  augmentation: 'none'
});

/** Reject malformed saved assumptions before previews or workers evaluate them. */
export function validateFractalBuffs(value: unknown): asserts value is FractalBuffs | undefined {
  if (value === undefined) return;

  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid fractal buffs.');

  const buffs = value as FractalBuffs;

  if (
    Object.keys(buffs).some((key) => !Object.hasOwn(DEFAULT_FRACTAL_BUFFS, key)) ||
    typeof buffs.enabled !== 'boolean' ||
    !Number.isSafeInteger(buffs.agonyResistance) ||
    buffs.agonyResistance < 0 ||
    !Object.hasOwn(FRACTAL_AUGMENTATIONS, buffs.augmentation)
  )
    throw new TypeError('Invalid fractal buffs: use nonnegative integer AR and a known account augmentation.');
}

/** Full potion stacks at maximum mastery grant this much Vitality, Toughness, and Concentration per AR. */
const FRACTAL_POTION_STATS_PER_AR = 1.5;

/** Five offensive potion stacks multiply player damage before account augmentation. */
export const FRACTAL_POTION_DAMAGE_MULTIPLIER = 1.15;

/** Full potion stacks with maximum mastery add final stats without feeding other conversions. */
export function fractalPotionBonus(buffs?: FractalBuffs): number {
  return buffs?.enabled ? buffs.agonyResistance * FRACTAL_POTION_STATS_PER_AR : 0;
}

/** Converted potion stats bypass conversion pools; concentration also contributes its derived boon duration. */
function potionAttributes(attributes: Gw2AttributeMap, bonus: number): Gw2AttributeMap {
  return Object.fromEntries(
    Object.entries(attributes).map(([name, attribute]) => {
      const amount = ['Vitality', 'Toughness', 'Concentration'].includes(name)
        ? bonus
        : name === 'Boon Duration'
          ? bonus / 15
          : 0;
      return [
        name,
        amount
          ? { ...attribute, final: attribute.final + amount, fractalPotions: (attribute.fractalPotions ?? 0) + amount }
          : attribute
      ];
    })
  );
}

/** Add potion stats to final totals while preserving trait and utility conversion sources. */
export function fractalAttributeSeed(seed: Gw2AttributeSeed, buffs?: FractalBuffs): Gw2AttributeSeed {
  if (!buffs?.enabled) return seed;

  const bonus = fractalPotionBonus(buffs);
  return {
    ...seed,
    commonTotals: {
      ...seed.commonTotals,
      vitality: (seed.commonTotals.vitality ?? 0) + bonus,
      toughness: (seed.commonTotals.toughness ?? 0) + bonus,
      concentration: (seed.commonTotals.concentration ?? 0) + bonus
    },
    sources: potionAttributes(seed.sources, bonus)
  };
}

/** Finalized previews include the same potion contribution as runtime seeds. */
export function applyFractalAttributes<T extends Gw2FinalizedAttributeResult>(base: T, buffs?: FractalBuffs): T {
  if (!buffs?.enabled) return base;

  return {
    ...base,
    attributes: potionAttributes(base.attributes, fractalPotionBonus(buffs)),
    attributeSeed: fractalAttributeSeed(base.attributeSeed, buffs)
  };
}
