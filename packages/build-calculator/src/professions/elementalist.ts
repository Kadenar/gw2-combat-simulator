/** Shared elementalist attribute rules. Combat supplies live facts and the active patch. */
import { attributeRule, constantRule, duration, effects, flat, grants } from '../attributes/rules.js';

export const elementalistAttributes = {
  ZEPHYRS_SPEED: attributeRule(221, { criticalChance: 0.05 }, (p, f) => ({
    traitCriticalChance: f.excludedActor ? 0 : 100 * p.criticalChance
  })),
  FEROCIOUS_WINDS: constantRule(232, { attributeConversion: 0.07 }, [
    {
      kind: 'conversion',
      from: 'Precision',
      to: 'Ferocity',
      field: 'attributeConversion',
      rounding: 'round',
      input: 'common'
    }
  ]),
  RAGING_STORM: attributeRule(214, { attributeBonuses: { ferocity: 180 } }, (p, f) =>
    grants(p.attributeBonuses, 'none', !!f.fury)
  ),
  AEROMANCERS_TRAINING: attributeRule(223, { attributeBonuses: { ferocity: 150 } }, (p, f) =>
    effects(
      flat('Ferocity', p.attributeBonuses.ferocity),
      flat('Ferocity', p.attributeBonuses.ferocity, 'none', f.attunement === 'Air')
    )
  ),
  ELEMENTAL_ENCHANTMENT: constantRule(2004, { attributeBonuses: { concentration: 180 } }, [
    { kind: 'flat', to: 'Concentration', feedsConversions: 'none' }
  ]),
  SERRATED_STONES: attributeRule(1507, { durationMultiplier: 20 }, (p) => duration('Bleeding', p.durationMultiplier)),
  STRENGTH_OF_STONE: constantRule(275, { attributeConversion: 0.1 }, [
    {
      kind: 'conversion',
      from: 'Toughness',
      to: 'Condition Damage',
      field: 'attributeConversion',
      rounding: 'round',
      input: 'common'
    }
  ]),
  EMPOWERING_FLAME: attributeRule(320, { attributeBonuses: { power: 150 } }, (p, f) =>
    grants(p.attributeBonuses, 'none', f.attunement === 'Fire')
  ),
  BURNING_PRECISION: attributeRule(296, { durationMultiplier: 20 }, (p) => duration('Burning', p.durationMultiplier)),
  BURNING_RAGE: constantRule(325, { attributeBonuses: { conditionDamage: 180 } }, [
    { kind: 'flat', to: 'Condition Damage', feedsConversions: 'none' }
  ]),
  POWER_OVERWHELMING: attributeRule(
    334,
    { minimumStacks: 10, attributeBonuses: { power: 150 }, conditionalAttributeBonuses: { power: 300 } },
    (p, f) =>
      grants(
        f.attunement === 'Fire' ? p.conditionalAttributeBonuses : p.attributeBonuses,
        'none',
        (f.might ?? 0) >= p.minimumStacks
      )
  ),
  SOOTHING_POWER: constantRule(2028, { attributeBonuses: { vitality: 300 } }, [
    { kind: 'flat', to: 'Vitality', feedsConversions: 'none' }
  ]),
  ENHANCED_POTENCY: attributeRule(2382, { attributeBonuses: { ferocity: 75 }, attributePerStack: 5 }, (p, f) =>
    effects(
      flat('Ferocity', p.attributeBonuses.ferocity, 'none', f.evokerElement === 'Air' && !!f.fury),
      flat('Condition Damage', (f.might ?? 0) * p.attributePerStack, 'none', f.evokerElement === 'Fire')
    )
  ),
  GATHERED_FOCUS: constantRule(1938, { attributeBonuses: { concentration: 240 } }, [
    { kind: 'flat', to: 'Concentration', feedsConversions: 'none' }
  ]),
  ELEMENTAL_REFRESHMENT: constantRule(2077, { attributeBonuses: { vitality: 180 } }, [
    // Intrinsic Vitality feeds both consumables and Reinforced Armor before converted bonuses are applied.
    { kind: 'flat', to: 'Vitality', feedsConversions: 'all' }
  ]),
  ELEMENTAL_POLYPHONY: attributeRule(
    2081,
    { attributeBonuses: { power: 200, ferocity: 200, healingPower: 200, conditionDamage: 200 } },
    (p, f) => {
      const active = [f.attunement, f.secondaryAttunement];
      return effects(
        flat('Power', p.attributeBonuses.power, 'none', active.includes('Fire') && !f.fulgor),
        flat('Ferocity', p.attributeBonuses.ferocity, 'none', active.includes('Air')),
        flat('Healing Power', p.attributeBonuses.healingPower, 'none', active.includes('Water')),
        flat('Condition Damage', p.attributeBonuses.conditionDamage, 'none', active.includes('Earth'))
      );
    }
  )
};
