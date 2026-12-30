/** Shared thief attribute rules. Combat supplies live facts and the active patch. */
import { attributeRule, conversion, duration, effects, flat, grants } from '../attributes/rules.js';

export const thiefAttributes = {
  SWINDLERS_EQUILIBRIUM: attributeRule(
    1192,
    { attributeBonuses: { power: 120 }, conditionalAttributeBonuses: { power: 240 } },
    (p, f) => grants(f.weapons?.includes('Sword') ? p.conditionalAttributeBonuses : p.attributeBonuses, 'all')
  ),
  NO_QUARTER: attributeRule(1904, { attributeBonuses: { ferocity: 250 } }, (p, f) =>
    grants(p.attributeBonuses, 'none', !!f.fury)
  ),
  PRACTICED_TOLERANCE: attributeRule(1272, { attributeConversion: 0.1 }, (p) =>
    effects(conversion('Precision', 'Ferocity', p.attributeConversion))
  ),
  DAGGER_TRAINING: attributeRule(
    1245,
    { attributeBonuses: { power: 80 }, conditionalAttributeBonuses: { power: 160 } },
    (p, f) => grants(f.weapons?.includes('Dagger') ? p.conditionalAttributeBonuses : p.attributeBonuses, 'all')
  ),
  DEADLY_AMBITION: attributeRule(1164, { attributeBonuses: { conditionDamage: 180 } }, (p) =>
    grants(p.attributeBonuses, 'all')
  ),
  POTENT_POISON: attributeRule(1291, { conditionDurationBonus: 0.33 }, (p) =>
    duration('Poison', p.conditionDurationBonus * 100)
  ),
  REVEALED_TRAINING: attributeRule(
    1704,
    { attributeBonuses: { power: 80 }, conditionalAttributeBonuses: { power: 120 } },
    (p, f) =>
      effects(
        flat('Power', p.attributeBonuses.power),
        flat('Power', p.conditionalAttributeBonuses.power, 'none', !!f.revealed)
      )
  ),
  PREPAREDNESS: attributeRule(1232, { attributeBonuses: { expertise: 150 } }, (p) => grants(p.attributeBonuses, 'all')),
  MARAUDERS_RESILIENCE: attributeRule(1933, { attributeConversion: 0.07 }, (p) =>
    effects(conversion('Power', 'Vitality', p.attributeConversion))
  ),
  STAFF_MASTER: attributeRule(
    1884,
    { attributeBonuses: { power: 120 }, conditionalAttributeBonuses: { power: 240 } },
    (p, f) => grants(f.weapons?.includes('Staff') ? p.conditionalAttributeBonuses : p.attributeBonuses, 'all')
  ),
  BE_QUICK_OR_BE_KILLED: attributeRule(2093, { attributeBonuses: { power: 200, precision: 200 } }, (p, f) =>
    grants(p.attributeBonuses, 'none', !!f.quickness)
  ),
  PREMEDITATION: attributeRule(2160, { attributeBonuses: { concentration: 180 } }, (p) =>
    grants(p.attributeBonuses, 'none')
  ),
  SILENT_SCOPE: attributeRule(2118, { attributeBonuses: { precision: 120 } }, (p) => grants(p.attributeBonuses, 'all')),
  SECOND_OPINION: attributeRule(
    2284,
    {
      attributeBonuses: { conditionDamage: 90 },
      conditionalAttributeBonuses: { conditionDamage: 90 },
      attributeConversion: 0.07
    },
    (p, f) =>
      effects(
        flat(
          'Condition Damage',
          p.attributeBonuses.conditionDamage +
            (f.weapons?.includes('Scepter') ? p.conditionalAttributeBonuses.conditionDamage : 0),
          'all'
        ),
        conversion('Condition Damage', 'Healing Power', p.attributeConversion)
      )
  ),
  STRENGTH_OF_SHADOWS: attributeRule(2264, { attributeConversion: 0.13 }, (p) =>
    effects(conversion('Vitality', 'Expertise', p.attributeConversion))
  )
};
