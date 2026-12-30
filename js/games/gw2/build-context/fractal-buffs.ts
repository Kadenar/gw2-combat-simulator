import {
  FRACTAL_AUGMENTATIONS,
  FRACTAL_POTION_DAMAGE_MULTIPLIER,
  type FractalBuffs
} from '@kadenar/gw2-build-calculator/attributes';

/** Fractal damage bonuses affect player strikes and conditions, leaving summon channels unchanged. */
export function fractalDamageModifiers(
  buffs?: FractalBuffs
): { playerStrike: number; playerCondition: number } | undefined {
  if (!buffs?.enabled) return undefined;

  const damage = FRACTAL_POTION_DAMAGE_MULTIPLIER * (1 + FRACTAL_AUGMENTATIONS[buffs.augmentation].damage);
  return { playerStrike: damage, playerCondition: damage };
}
