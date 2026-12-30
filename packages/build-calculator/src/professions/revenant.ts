/** Shared revenant attribute rules. Combat supplies live facts and the active patch. */
import { attributeRule, constantRule, duration, grants } from '../attributes/rules.js';

function conditionDurations(bonus: number) {
  return {
    traitDurations: Object.fromEntries(
      ['Bleeding', 'Burning', 'Confusion', 'Poison', 'Torment'].map((name) => [name + ' Duration', 100 * bonus])
    )
  };
}

export const revenantAttributes = {
  PACT_OF_PAIN: attributeRule(1714, { conditionDurationBonus: 0.15 }, (p) =>
    duration('Condition', p.conditionDurationBonus * 100)
  ),
  SEETHING_MALICE: constantRule(1801, { attributeBonuses: { conditionDamage: 120 } }, [
    { kind: 'flat', to: 'Condition Damage', feedsConversions: 'none' }
  ]),
  YEARNING_EMPOWERMENT: attributeRule(1744, { conditionDurationBonus: 0.1 }, (p) =>
    conditionDurations(p.conditionDurationBonus)
  ),
  NOTORIETY: attributeRule(1765, { attributePerStack: 10 }, (p) => ({
    mightPerStack: { power: p.attributePerStack, conditionDamage: -p.attributePerStack }
  })),
  VERSED_IN_STONE: constantRule(1770, { attributeConversion: 0.13 }, [
    {
      kind: 'conversion',
      from: 'Toughness',
      to: 'Power',
      field: 'attributeConversion',
      rounding: 'round',
      input: 'common'
    }
  ]),
  LIFE_ATTUNEMENT: constantRule(1821, { attributeConversion: 0.07, attributeBonuses: { healingPower: 120 } }, [
    { kind: 'flat', to: 'Healing Power', feedsConversions: 'all' },
    {
      kind: 'conversion',
      from: 'Healing Power',
      to: 'Concentration',
      field: 'attributeConversion',
      rounding: 'round',
      input: 'eligible'
    }
  ]),
  BOLSTERED_BONDS: attributeRule(
    2331,
    {
      assassinAttributeBonuses: { power: 75, ferocity: 75 },
      centaurAttributeBonuses: { healingPower: 150, concentration: 150 },
      demonAttributeBonuses: { conditionDamage: 75, expertise: 75 },
      dwarfAttributeBonuses: { toughness: 150, vitality: 150 },
      entityAttributeBonuses: {
        power: 75,
        precision: 75,
        toughness: 75,
        vitality: 75,
        ferocity: 75,
        conditionDamage: 75,
        expertise: 75,
        concentration: 75,
        healingPower: 75
      },
      attributeMultiplier: 2
    },
    (p, f) => {
      const groups: Record<string, Record<string, number>> = {
        LegendaryAssassin: p.assassinAttributeBonuses,
        LegendaryCentaur: p.centaurAttributeBonuses,
        LegendaryDemon: p.demonAttributeBonuses,
        LegendaryDwarf: p.dwarfAttributeBonuses,
        LegendaryEntity: p.entityAttributeBonuses
      };
      const totals: Record<string, number> = {};
      for (const legend of f.selectedLegends ?? []) {
        const source = groups[legend];

        if (!source) continue;

        for (const [key, value] of Object.entries(source))
          totals[key] = (totals[key] ?? 0) + value * (f.enhancedBonds ? p.attributeMultiplier : 1);
      }

      return grants(totals);
    }
  ),
  NUMINOUS_GIFT: attributeRule(2440, { conditionDurationBonus: 0.05 }, (p, f) =>
    f.yearningEmpowerment ? conditionDurations(p.conditionDurationBonus) : {}
  ),
  ELEVATED_COMPASSION: constantRule(1746, { attributeConversion: 0.13 }, [
    {
      kind: 'conversion',
      from: 'Power',
      to: 'Concentration',
      field: 'attributeConversion',
      rounding: 'round',
      input: 'common'
    }
  ]),
  REINFORCED_POTENCY: constantRule(1788, { attributeBonuses: { concentration: 240 } }, [
    // This intrinsic Concentration is conversion-eligible, unlike the separate boon-dependent damage bonus.
    { kind: 'flat', to: 'Concentration', feedsConversions: 'all' }
  ]),
  BRUTAL_MOMENTUM: attributeRule(2142, { criticalChance: 0.1 }, (p) => ({
    traitCriticalChance: p.criticalChance * 100
  }))
};
