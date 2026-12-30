/** Shared mesmer attribute rules. Combat supplies live facts and the active patch. */
import { attributeRule, conversion, duration, grants } from '../attributes/rules.js';

export const mesmerAttributes = {
  CHAOTIC_PERSISTENCE: attributeRule(1865, { attributeBonuses: { expertise: 100, concentration: 250 } }, (p, f) =>
    grants(p.attributeBonuses, 'all', f.regeneration !== false)
  ),
  MALICIOUS_SORCERY: attributeRule(753, { durationMultiplier: 0.25 }, (p) =>
    duration('Confusion', p.durationMultiplier * 100)
  ),
  FLOW_OF_TIME: attributeRule(1927, { criticalChance: 0.15 }, (p, f) => ({
    traitCriticalChance: f.alacrity !== false && !f.excludedActor ? 100 * p.criticalChance : 0
  })),
  QUIET_INTENSITY: attributeRule(2193, { criticalChance: 0.15, vitalityConversion: 0.1 }, (p, f) => ({
    attributeEffects: [conversion('Vitality', 'Ferocity', p.vitalityConversion, 'common')],
    traitCriticalChance: !f.illusion && f.fury !== false ? 100 * p.criticalChance : 0
  })),
  SHARPENING_SORROW: attributeRule(2207, { attributeBonuses: { expertise: 150 } }, (p, f) =>
    grants(p.attributeBonuses, 'none', f.fury !== false)
  )
};
