/** Shared necromancer attribute rules. Combat supplies live facts and the active patch. */
import { attributeRule, constantRule, duration, effects, flat, grants } from '../attributes/rules.js';

export const necromancerAttributes = {
  LAST_RITES: constantRule(1931, { attributeBonuses: { healingPower: 150 } }, [
    { kind: 'flat', to: 'Healing Power', feedsConversions: 'all' }
  ]),
  BARBED_PRECISION: attributeRule(802, { conditionDurationMultiplier: 1.2 }, (p) =>
    duration('Bleeding', p.conditionDurationMultiplier * 100 - 100)
  ),
  FURIOUS_DEMISE: constantRule(803, { attributeBonuses: { precision: 180 } }, [
    // Target the Weak explicitly converts this Precision; utility consumables do not.
    { kind: 'flat', to: 'Precision', feedsConversions: 'profession-only' }
  ]),
  TARGET_THE_WEAK: constantRule(810, { attributeConversion: 0.13 }, [
    {
      kind: 'conversion',
      from: 'Precision',
      to: 'Condition Damage',
      field: 'attributeConversion',
      rounding: 'floor',
      input: 'eligible'
    }
  ]),
  LINGERING_CURSE: constantRule(801, { attributeBonuses: { conditionDamage: 200 } }, [
    { kind: 'flat', to: 'Condition Damage', feedsConversions: 'none' }
  ]),
  VITAL_PERSISTENCE: constantRule(861, { attributeBonuses: { vitality: 180 } }, [
    // Native Necromancer conversions include this bonus, but utility consumables exclude it.
    { kind: 'flat', to: 'Vitality', feedsConversions: 'profession-only' }
  ]),
  DEATH_PERCEPTION: attributeRule(893, { criticalChance: 0.15 }, (p) => ({
    traitCriticalChance: p.criticalChance * 100
  })),
  AWAKEN_THE_PAIN: attributeRule(915, { attributePerStack: 10 }, (p, f) =>
    effects(flat('Power', (f.might ?? 0) * p.attributePerStack))
  ),
  SPITEFUL_FORTITUDE: constantRule(829, { attributeConversion: 0.1 }, [
    {
      kind: 'conversion',
      from: 'Power',
      to: 'Vitality',
      field: 'attributeConversion',
      rounding: 'none',
      input: 'common'
    }
  ]),
  IMPLACABLE_FOE: constantRule(2192, { attributeConversion: 0.13 }, [
    {
      kind: 'conversion',
      from: 'Vitality',
      to: 'Ferocity',
      field: 'attributeConversion',
      rounding: 'none',
      input: 'eligible'
    }
  ]),
  ALCHEMIC_VIGOR: constantRule(2186, { attributeBonuses: { vitality: 240 } }, [
    { kind: 'flat', to: 'Vitality', feedsConversions: 'all' }
  ]),
  TWISTED_MEDICINE: constantRule(2220, { attributeConversion: 0.13 }, [
    {
      kind: 'conversion',
      from: 'Vitality',
      to: 'Concentration',
      field: 'attributeConversion',
      rounding: 'none',
      input: 'eligible'
    }
  ]),
  DARK_GUNSLINGER: constantRule(2209, { attributeConversion: 0.1 }, [
    {
      kind: 'conversion',
      from: 'Vitality',
      to: 'Expertise',
      field: 'attributeConversion',
      rounding: 'round',
      input: 'eligible'
    }
  ]),
  REAPERS_ONSLAUGHT: attributeRule(2021, { attributeBonuses: { ferocity: 300 } }, (p, f) =>
    grants(p.attributeBonuses, 'none', !!f.shroud)
  ),
  BOON_OF_CREATION: constantRule(2371, { attributeBonuses: { concentration: 180 } }, [
    { kind: 'flat', to: 'Concentration', feedsConversions: 'none' }
  ]),
  FELL_BEACON: constantRule(2074, { attributeConversion: 0.07 }, [
    {
      kind: 'conversion',
      from: 'Condition Damage',
      to: 'Expertise',
      field: 'attributeConversion',
      rounding: 'none',
      input: 'eligible'
    }
  ]),
  SAND_SAGE: attributeRule(2121, { attributeBonuses: { concentration: 225, expertise: 225 } }, (p, f) =>
    grants(p.attributeBonuses, 'all', !!f.shadeActive)
  )
};
