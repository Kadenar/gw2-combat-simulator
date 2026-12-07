import { simulationEffectFacts, type DescribeSimulationTooltip } from '#gw2/app/shared/simulation-tooltip.js';
import type { SkillEffect } from '#gw2/platform/effects/types.js';
import type { Skill, TooltipFact } from '#gw2/platform/skills/types.js';

type PistolTooltip = DescribeSimulationTooltip<Skill, Skill>;

interface BulletBonus {
  readonly element: string;
  readonly description?: string;
  readonly effects?: readonly SkillEffect[];
  readonly facts?: readonly TooltipFact[];
}

/** Keep the normal hit visible and group each bullet's additional effects under its consumption rule. */
export function pistolSkillTooltip(
  description: string,
  bonuses: (context: Parameters<PistolTooltip>[0], skill: Skill) => readonly BulletBonus[]
): PistolTooltip {
  return (context, skill) => {
    const base = simulationEffectFacts(skill.effects);
    const sections = bonuses(context, skill).map((bonus) => ({
      ...bonus,
      model: simulationEffectFacts(bonus.effects?.map((effect) => ({ ...effect, name: undefined })))
    }));
    return {
      description,
      facts: base.facts,
      factSections: sections.map(({ element, description, facts = [], model }) => ({
        label: `When consuming ${element === 'Air' || element === 'Earth' ? 'an' : 'a'} ${element} bullet`,
        description,
        facts: [...facts, ...model.facts]
      })),
      incomplete: base.incomplete || sections.some(({ model }) => model.incomplete)
    };
  };
}
