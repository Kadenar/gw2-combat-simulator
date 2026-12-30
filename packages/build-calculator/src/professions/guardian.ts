/** Shared guardian attribute rules. Combat supplies live facts and the active patch. */
import { attributeRule, constantRule, duration, effects, flat, grants } from '../attributes/rules.js';

export const guardianAttributes = {
  FORCE_OF_WILL: constantRule(1682, { attributeBonuses: { vitality: 300 } }, [
    { kind: 'flat', to: 'Vitality', feedsConversions: 'all' }
  ]),
  HONORABLE_STAFF: constantRule(557, { attributeBonuses: { concentration: 120 } }, [
    { kind: 'flat', to: 'Concentration', feedsConversions: 'none' }
  ]),
  RIGHT_HAND_STRENGTH: attributeRule(566, { attributeBonuses: { precision: 80, power: 80 } }, (p, f) => {
    const main = f.weapons?.[0];
    return effects(
      flat('Precision', p.attributeBonuses.precision),
      flat(
        'Power',
        p.attributeBonuses.power,
        'all',
        !!main && !['Greatsword', 'Hammer', 'Longbow', 'Spear', 'Staff'].includes(main)
      )
    );
  }),
  RADIANT_POWER: constantRule(568, { attributeBonuses: { ferocity: 150 } }, [
    { kind: 'flat', to: 'Ferocity', feedsConversions: 'none' }
  ]),
  RADIANT_FIRE: attributeRule(567, { conditionDurationBonus: 0.2 }, (p) =>
    duration('Burning', p.conditionDurationBonus * 100)
  ),
  STALWART_DEFENDER: attributeRule(580, { attributeBonuses: { toughness: 240 } }, (p, f) =>
    grants(p.attributeBonuses, 'none', f.weapons?.[1] === 'Shield')
  ),
  POWER_OF_THE_VIRTUOUS: constantRule(620, { attributeConversion: 0.07 }, [
    {
      kind: 'conversion',
      from: 'Vitality',
      to: 'Condition Damage',
      field: 'attributeConversion',
      rounding: 'round',
      input: 'eligible'
    }
  ]),
  ZEALOUS_BLADE: attributeRule(
    653,
    { conditionalAttributeBonuses: { power: 240 }, attributeBonuses: { power: 120 } },
    (p, f) =>
      effects(
        flat('Power', p.attributeBonuses.power),
        flat(
          'Power',
          p.conditionalAttributeBonuses.power - p.attributeBonuses.power,
          'all',
          f.weapons?.[0] === 'Greatsword'
        )
      )
  ),
  KINDLED_ZEAL: constantRule(1556, { attributeConversion: 0.1 }, [
    {
      kind: 'conversion',
      from: 'Power',
      to: 'Condition Damage',
      field: 'attributeConversion',
      rounding: 'round',
      input: 'eligible'
    }
  ]),
  DEFENDERS_DOGMA: constantRule(1896, { attributeBonuses: { vitality: 180 } }, [
    { kind: 'flat', to: 'Vitality', feedsConversions: 'all' }
  ]),
  UNRELENTING_CRITICISM: attributeRule(2075, { conditionDurationBonus: 0.2 }, (p) =>
    duration('Bleeding', p.conditionDurationBonus * 100)
  ),
  LIGHTS_GIFT: constantRule(2394, { attributeBonuses: { vitality: 180 } }, [
    { kind: 'flat', to: 'Vitality', feedsConversions: 'all' }
  ]),
  POWER_FOR_POWER: constantRule(2190, { attributeBonuses: { power: 120 } }, [
    { kind: 'flat', to: 'Power', feedsConversions: 'all' }
  ]),
  CONCEITED_CURATE: constantRule(2187, { attributeBonuses: { vitality: 180 } }, [
    { kind: 'flat', to: 'Vitality', feedsConversions: 'all' }
  ]),
  SEARING_PACT: constantRule(2191, { attributeBonuses: { conditionDamage: 120 } }, [
    { kind: 'flat', to: 'Condition Damage', feedsConversions: 'all' }
  ])
};
