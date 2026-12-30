import { guardianAttributes } from '@kadenar/gw2-build-calculator/professions/guardian';

import { WEAPON } from '#gw2/platform/constants.js';
import { bindAttributeRule, defineTrait, weaponFacts } from '#gw2/platform/profession-definition/traits.js';
import { GUARDIAN_TRAIT_IDS as TRAIT } from '#gw2/professions/guardian/data/ids.js';

/** Owns Focus Mastery's live tuning and trait behavior. */
export const focusMastery = defineTrait({
  id: TRAIT.FOCUS_MASTERY,
  balance: { rechargeMultiplier: 0.8 },
  rechargeRules: [
    {
      when: (_runtime, skill) => skill.weapon === WEAPON.FOCUS,
      multiplier: { profile: TRAIT.FOCUS_MASTERY, field: 'rechargeMultiplier' }
    }
  ]
});

/** Owns Stalwart Defender's live tuning and trait behavior. */
export const stalwartDefender = defineTrait({
  id: TRAIT.STALWART_DEFENDER,
  balance: guardianAttributes.STALWART_DEFENDER.balance,
  attributes: bindAttributeRule(guardianAttributes.STALWART_DEFENDER, weaponFacts)
});
