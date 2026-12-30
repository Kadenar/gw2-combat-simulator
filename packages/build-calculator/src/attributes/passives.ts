/** Attribute grants never feed conversions. Readiness belongs to the caller's sampled state. */
import { ATTRIBUTE_NAMES } from './inputs.js';
import type { Gw2AttributeEffect } from './types.js';

export interface BonusSource {
  readonly attributeBonuses?: Readonly<Partial<Record<keyof typeof ATTRIBUTE_NAMES, number>>>;
}
type FlatAttributeEffect = Extract<Gw2AttributeEffect, { readonly kind: 'flat' }>;

/**
 * Turns a skill or profile's own `attributeBonuses` into flat final-attribute grants. The caller owns eligibility (a held
 * conjure, a ready signet), while the amounts come from the selected owner so patches edit a single owner.
 */
export function ownerAttributeEffects(skill: BonusSource): FlatAttributeEffect[] {
  return Object.entries(skill.attributeBonuses ?? {}).map(([attribute, amount]) => ({
    kind: 'flat',
    to: ATTRIBUTE_NAMES[attribute as keyof typeof ATTRIBUTE_NAMES],
    amount,
    feedsConversions: 'none'
  }));
}

export function passiveEffects(
  skill: BonusSource,
  skillId: string | number,
  enabled: boolean,
  multiplier = 1
): FlatAttributeEffect[] {
  const effects: FlatAttributeEffect[] = [];

  // Construct final grants directly to avoid intermediate copies while readiness remains live for each query.
  for (const [attribute, amount] of Object.entries(skill.attributeBonuses ?? {})) {
    effects.push({
      kind: 'flat',
      to: ATTRIBUTE_NAMES[attribute as keyof typeof ATTRIBUTE_NAMES],
      amount: amount * multiplier,
      feedsConversions: 'none',
      passiveSkillId: skillId,
      enabled
    });
  }

  return effects;
}
