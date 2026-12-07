import type { RotationCommand } from '#gw2/platform/builds/rotation.js';
import { criticalFoodProc } from '#gw2/platform/equipment/consumables/food-procs.js';
import { NOURISHMENT_ICON } from '#gw2/platform/equipment/consumables/food.js';
import { RELIC_DATA } from '#gw2/platform/equipment/relics/data.js';
import { RELIC_RULES } from '#gw2/platform/equipment/relics/rules/index.js';
import { SIGIL_DATA, SIGIL_PROCS } from '#gw2/platform/equipment/sigils/data.js';
import type { RuntimeProfession } from '#gw2/platform/profession-definition/runtime-contract.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';
import type { SkillDamageOccurrence } from '#gw2/platform/skill-damage/types.js';

/** Enumerate standalone mechanic and equipment payloads; traits are collected from actual skill executions. */
export function damageOccurrences(
  profession: RuntimeProfession<object>,
  config: Gw2Config,
  rotation: readonly RotationCommand[] = []
): SkillDamageOccurrence[] {
  const result: SkillDamageOccurrence[] = [];
  for (const declared of profession.damageEffects ?? []) {
    result.push({
      id: `profession:${declared.id}`,
      effect: { kind: 'profession', id: declared.id },
      name: declared.name,
      icon: declared.icon ?? profession.catalog.skillsById.get(declared.sourceIds[0])?.icon ?? '',
      source: declared.source,
      unit: declared.unit,
      inputs: declared.inputs,
      assumptions: declared.assumptions
    });
  }

  // Enumeration and runtime creation must agree on which precast relics the build actually supports.
  for (const name of new Set(
    [config.relic, ...rotation.filter((entry) => entry.type === 'precast').map((entry) => entry.relic)].filter(Boolean)
  )) {
    const relic = (RELIC_DATA as Readonly<Record<string, { id: number; icon: string }>>)[name!];

    if (relic && RELIC_RULES[relic.id]?.damagePayload)
      result.push({
        id: `relic:${relic.id}`,
        effect: { kind: 'relic', id: relic.id },
        name: `Relic of ${name}`,
        source: 'Relic',
        icon: relic.icon,
        unit: 'occurrence'
      });
  }

  const sigils = (config.sigilSets ?? []).map((set) => set.names ?? []);
  for (const name of new Set(sigils.flat().filter(Boolean))) {
    const sigil = SIGIL_DATA[name];
    const proc = sigil && SIGIL_PROCS[sigil.id];

    if (!proc || !['strike', 'condition', 'strike-condition', 'next-hit-condition'].includes(proc.effect)) continue;

    result.push({
      id: `sigil:${sigil.id}`,
      effect: { kind: 'sigil', id: sigil.id },
      name: `Sigil of ${name}`,
      source: 'Sigil',
      icon: sigil.icon,
      unit: proc.effect === 'next-hit-condition' ? 'charge' : 'occurrence'
    });
  }

  const food = criticalFoodProc(config.food);

  if (food)
    result.push({
      id: `food:${food.foodId}`,
      effect: { kind: 'food', id: food.foodId },
      name: food.name,
      icon: NOURISHMENT_ICON,
      source: 'Food',
      unit: 'occurrence'
    });

  return result;
}
