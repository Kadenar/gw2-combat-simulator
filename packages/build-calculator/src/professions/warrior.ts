/** Shared warrior attribute rules. Combat supplies live facts and the active patch. */
import { attributeRule, constantRule, conversion, duration, effects, flat, grants } from '../attributes/rules.js';

export const warriorAttributes = {
  BLOODLUST: attributeRule(1337, { conditionDurationBonus: 0.33 }, (p) =>
    duration('Bleeding', p.conditionDurationBonus * 100)
  ),
  DEEP_STRIKES: attributeRule(1343, { attributeBonuses: { conditionDamage: 180 } }, (p, f) =>
    grants(p.attributeBonuses, 'none', !!f.fury)
  ),
  WOUNDING_PRECISION: attributeRule(1455, { attributeConversion: 0.07 }, (p) =>
    effects(conversion('Precision', 'Expertise', p.attributeConversion, 'eligible', 'none'))
  ),
  BLADEMASTER: attributeRule(1333, { attributeBonuses: { expertise: 120, conditionDamage: 120 } }, (p, f) =>
    effects(
      flat('Expertise', p.attributeBonuses.expertise, 'all'),
      flat(
        'Condition Damage',
        p.attributeBonuses.conditionDamage,
        'all',
        !!(f.wieldingSword ?? f.weapons?.includes('Sword'))
      )
    )
  ),
  AXE_MASTERY: attributeRule(
    1369,
    { attributeBonuses: { ferocity: 120 }, conditionalAttributeBonuses: { ferocity: 240 } },
    (p, f) => grants(f.weapons?.includes('Axe') ? p.conditionalAttributeBonuses : p.attributeBonuses, 'all')
  ),
  PINNACLE_OF_STRENGTH: attributeRule(1453, { attributePerStack: 10 }, (p, f) =>
    effects(flat('Power', (f.might ?? 0) * p.attributePerStack))
  ),
  FORCEFUL_GREATSWORD: attributeRule(
    1338,
    { attributeBonuses: { power: 120 }, conditionalAttributeBonuses: { power: 120 } },
    (p, f) =>
      effects(
        flat('Power', p.attributeBonuses.power, 'all'),
        flat('Power', p.conditionalAttributeBonuses.power, 'all', !!f.weapons?.includes('Greatsword'))
      )
  ),
  GREAT_FORTITUDE: attributeRule(1449, { attributeConversion: 0.1 }, (p) =>
    effects(
      conversion('Power', 'Vitality', p.attributeConversion),
      conversion('Power', 'Ferocity', p.attributeConversion)
    )
  ),
  VIGOROUS_SHOUTS: constantRule(1470, { attributeConversion: 0.13 }, [
    {
      kind: 'conversion',
      from: 'Power',
      to: 'Healing Power',
      field: 'attributeConversion',
      rounding: 'none',
      input: 'eligible'
    }
  ]),
  ROARING_REVEILLE: attributeRule(1471, { attributeBonuses: { concentration: 120 } }, (p) =>
    grants(p.attributeBonuses, 'none')
  ),
  KING_OF_FIRES: attributeRule(2038, { durationMultiplier: 0.33 }, (p) =>
    duration('Burning', p.durationMultiplier * 100)
  ),
  BLOOD_REACTION: attributeRule(2011, { attributeConversion: 0.12, coefficientMultiplier: 0.24 }, (p, f) => {
    const multiplier = f.berserk ? p.coefficientMultiplier : p.attributeConversion;
    return effects(
      conversion('Precision', 'Ferocity', multiplier),
      conversion('Power', 'Condition Damage', multiplier)
    );
  }),
  INSPIRING_IMPLEMENTS: attributeRule(2418, { attributeBonuses: { concentration: 180 } }, (p) =>
    grants(p.attributeBonuses, 'none')
  )
};
