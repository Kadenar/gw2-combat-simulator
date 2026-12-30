/** Shared engineer attribute rules. Combat supplies live facts and the active patch. */
import { attributeRule, constantRule, duration, effects, flat, grants } from '../attributes/rules.js';

export const engineerAttributes = {
  APPLIED_FORCE: attributeRule(1849, { maximumStacks: 25, attributePerStack: 30 }, (p, f) =>
    effects(flat('Power', Math.min(p.maximumStacks, f.might ?? 0) * p.attributePerStack))
  ),
  KINETIC_ACCELERATORS: constantRule(2052, { attributeConversion: 0.13 }, [
    {
      kind: 'conversion',
      from: 'Power',
      to: 'Concentration',
      field: 'attributeConversion',
      rounding: 'round',
      input: 'eligible'
    }
  ]),
  COMPOUNDING_CHEMICALS: constantRule(413, { attributeBonuses: { concentration: 240 } }, [
    { kind: 'flat', to: 'Concentration', feedsConversions: 'none' }
  ]),
  BLAST_SHIELD: constantRule(1944, { attributeConversion: 0.1 }, [
    {
      kind: 'conversion',
      from: 'Power',
      to: 'Vitality',
      field: 'attributeConversion',
      rounding: 'none',
      input: 'eligible'
    }
  ]),
  SERRATED_STEEL: attributeRule(515, { durationMultiplier: 0.33 }, (p) =>
    duration('Bleeding', p.durationMultiplier * 100)
  ),
  NO_SCOPE: attributeRule(1923, { attributeBonuses: { ferocity: 150 } }, (p, f) =>
    grants(p.attributeBonuses, 'none', f.fury !== false)
  ),
  INCENDIARY_POWDER: attributeRule(433, { durationMultiplier: 0.33 }, (p) =>
    duration('Burning', p.durationMultiplier * 100)
  ),
  THERMAL_VISION: constantRule(2006, { attributeBonuses: { expertise: 150 } }, [
    { kind: 'flat', to: 'Expertise', feedsConversions: 'all' }
  ]),
  CHEMICAL_ROUNDS: constantRule(1878, { attributeBonuses: { conditionDamage: 120 } }, [
    { kind: 'flat', to: 'Condition Damage', feedsConversions: 'all' }
  ]),
  ENERGY_AMPLIFIER: attributeRule(519, { attributeBonuses: { power: 250, healingPower: 250 } }, (p, f) =>
    grants(p.attributeBonuses, 'none', f.regeneration !== false)
  ),
  CARBOLIC_COMPOSITION: attributeRule(2383, { conditionDurationBonus: 0.33 }, (p) =>
    duration('Poison', p.conditionDurationBonus * 100)
  ),
  HYBRID_VIGOR: constantRule(2389, { attributeBonuses: { vitality: 240 } }, [
    { kind: 'flat', to: 'Vitality', feedsConversions: 'none' }
  ])
};
