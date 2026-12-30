/** Shared ranger attribute rules. Combat supplies live facts and the active patch. */
import { attributeRule, constantRule, conversion, effects, flat, grants } from '../attributes/rules.js';

export const rangerAttributes = {
  HONED_AXES: attributeRule(
    970,
    { conditionalAttributeBonuses: { ferocity: 240 }, attributeBonuses: { ferocity: 120 } },
    (p, f) => grants(f.weapons?.includes('Axe') ? p.conditionalAttributeBonuses : p.attributeBonuses, 'none')
  ),
  PACK_ALPHA: attributeRule(
    1900,
    { attributeBonuses: { power: 150, conditionDamage: 150, precision: 150, toughness: 150, vitality: 150 } },
    (p, f) => grants(p.attributeBonuses, 'none', !!f.merged)
  ),
  PETS_PROWESS: attributeRule(1065, { attributeBonuses: { ferocity: 300 } }, (p, f) =>
    grants(p.attributeBonuses, 'none', !!f.merged)
  ),
  WELLSPRING: attributeRule(978, { attributeConversion: 0.07 }, (p) =>
    effects(conversion('Power', 'Healing Power', p.attributeConversion, 'common', 'none'))
  ),
  LINGERING_MAGIC: constantRule(1059, { attributeBonuses: { concentration: 240 } }, [
    { kind: 'flat', to: 'Concentration', feedsConversions: 'none' }
  ]),
  STRIDERS_STRENGTH: attributeRule(
    1700,
    { conditionalAttributeBonuses: { power: 240 }, attributeBonuses: { power: 120 } },
    (p, f) => grants(f.weapons?.includes('Sword') ? p.conditionalAttributeBonuses : p.attributeBonuses, 'all')
  ),
  VICIOUS_QUARRY: attributeRule(1888, { attributeBonuses: { ferocity: 250 } }, (p, f) =>
    grants(p.attributeBonuses, 'none', f.fury !== false)
  ),
  ARACHNOPHOBIA: attributeRule(
    1099,
    { attributeBonuses: { expertise: 150 }, conditionalAttributeBonuses: { expertise: 225 } },
    (p, f) =>
      effects(
        flat(
          'Expertise',
          p.attributeBonuses.expertise +
            (['spider', 'devourer'].includes(f.petFamily ?? '') ? p.conditionalAttributeBonuses.expertise : 0)
        )
      )
  ),
  AMBIDEXTERITY: attributeRule(
    1101,
    { conditionalAttributeBonuses: { conditionDamage: 240 }, attributeBonuses: { conditionDamage: 120 } },
    (p, f) =>
      grants(
        f.weapons?.some((w) => w && ['Dagger', 'Mace', 'Torch'].includes(w))
          ? p.conditionalAttributeBonuses
          : p.attributeBonuses,
        'none'
      )
  ),
  NATURAL_FORTITUDE: constantRule(2286, { attributeBonuses: { vitality: 240 } }, [
    { kind: 'flat', to: 'Vitality', feedsConversions: 'none' }
  ])
};
