import { engineerAttributes } from '@kadenar/gw2-build-calculator/professions/engineer';

import { bindAttributeRule, defineTrait } from '#gw2/platform/profession-definition/traits.js';
import { ENGINEER_TRAIT_IDS as TRAIT } from '#gw2/professions/engineer/data/ids.js';

export const energyAmplifier = defineTrait({
  id: TRAIT.ENERGY_AMPLIFIER,
  balance: engineerAttributes.ENERGY_AMPLIFIER.balance,
  attributes: bindAttributeRule(engineerAttributes.ENERGY_AMPLIFIER, (c) => ({
    regeneration: c.loadout.assumptions.regeneration
  }))
});
