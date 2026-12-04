import {
  fromProfile,
  maximumBonusFact,
  outsideScopeTooltip,
  simulationEffectFacts,
  tooltipDecimal,
  tooltipFactorChange,
  tooltipNumber,
  tooltipPercent,
  tooltipPercentValue,
  tooltipProfile,
  tooltipSeconds,
  traitTooltip,
  type ProfessionTooltips
} from '#gw2/app/shared/simulation-tooltip.js';
import { MAX_MIGHT_STACKS } from '#gw2/platform/combat/boons.js';
import { CONDITION_FORMULAS } from '#gw2/platform/combat/formulas.js';
import { percentagePoints } from '#gw2/professions/elementalist/app/tooltips/shared.js';
import { FLAME_EXPULSION_DELAY_SECONDS } from '#gw2/professions/elementalist/core/traits/fire/attunement-transition.js';
import { ELEMENTALIST_TRAIT_IDS as TRAIT } from '#gw2/professions/elementalist/data/ids.js';

/** Describe fire tooltips from the selected balance data. */
export const elementalistFireTooltips = {
  [TRAIT.EMPOWERING_FLAME]: traitTooltip('Gain power while primarily attuned to Fire.', [
    ['attributeBonuses.power', 'Power in Fire']
  ]),
  [TRAIT.SUNSPOT]: traitTooltip(
    'Entering Fire in combat, or beginning a Fire overload, grants Fire Aura and triggers a strike that cannot critically strike.'
  ),
  [TRAIT.PYROMANCERS_TRAINING]: traitTooltip(
    'Fire-attuned skills recharge faster. Your strikes deal increased damage against burning targets.',
    [
      ['rechargeMultiplier', 'Fire skill recharge', tooltipFactorChange],
      fromProfile(
        TRAIT.PYROMANCERS_TRAINING,
        'damageMultiplier',
        'Strike damage against burning targets',
        tooltipFactorChange
      )
    ]
  ),
  [TRAIT.BURNING_PRECISION]: traitTooltip(
    'Eligible critical hits have a chance to burn the target. Burning lasts longer.',
    [
      ['procChance', 'Chance on critical hit', tooltipPercentValue],
      ['internalCooldown', 'Internal cooldown', tooltipSeconds],
      ['durationMultiplier', 'Burning duration', percentagePoints]
    ]
  ),
  [TRAIT.CONJURER]: traitTooltip('Equipping a conjured weapon grants Fire Aura.'),
  [TRAIT.BURNING_FIRE]: outsideScopeTooltip,
  [TRAIT.BURNING_RAGE]: traitTooltip('Gain condition damage. Sunspot also burns the target.', [
    ['attributeBonuses.conditionDamage', 'Condition damage']
  ]),
  [TRAIT.SMOTHERING_AURAS]: traitTooltip('Auras last longer.', [
    ['durationMultiplier', 'Aura duration', tooltipFactorChange]
  ]),
  [TRAIT.POWER_OVERWHELMING]: traitTooltip(
    'Gain power while you have enough might. Fire attunement uses the larger bonus instead.',
    [
      ['minimumStacks', 'Might stacks required'],
      ['attributeBonuses.power', 'Power outside Fire'],
      ['conditionalAttributeBonuses.power', 'Power in Fire']
    ]
  ),
  [TRAIT.PERSISTING_FLAMES]: traitTooltip(
    'Eligible fire-field hits grant temporary strike-damage stacks. Weapon fire fields last longer and keep pulsing their damage and conditions.',
    [
      fromProfile(TRAIT.PERSISTING_FLAMES, 'damageIncreasePerStack', 'Strike damage per stack', tooltipPercent),
      maximumBonusFact('damageIncreasePerStack', 'maximumStacks', 'Maximum strike damage bonus'),
      ['duration', 'Stack duration', tooltipSeconds],
      ['durationPerTier', 'Additional weapon field duration', tooltipSeconds]
    ]
  ),
  [TRAIT.PYROMANCERS_PUISSANCE]: (context, trait) => {
    const profile = tooltipProfile(context, trait.id);
    const maximumMight = Math.min(MAX_MIGHT_STACKS, tooltipNumber(profile, 'maximumStacks'));
    // Separate base and capped values from per-stack bonuses so each row has one purpose.
    const factsFor = (effects: NonNullable<typeof profile.effects>) =>
      effects.flatMap((effect) =>
        simulationEffectFacts([{ ...effect, name: undefined }]).facts.flatMap((fact) => {
          if (effect.type === 'boon' && effect.name === 'Attunement Might')
            return { ...fact, name: 'Might on Fire skill' };

          if (effect.type === 'boon' && effect.name === 'Flame Expulsion Might')
            return {
              ...fact,
              name: 'Might to other allies',
              detail: `up to ${tooltipDecimal(maximumMight)} stacks · ${fact.detail}`,
              stacks: undefined
            };

          if (effect.name === 'Flame Expulsion' && effect.type === 'strike') {
            const perMight = tooltipNumber(profile, 'damageIncreasePerStack');
            return [
              {
                ...fact,
                detail: `${fact.detail} · maximum ${tooltipDecimal(tooltipNumber(effect, 'coefficient') + perMight * maximumMight)}`
              },
              {
                name: 'Bonus per Might stack',
                detail: `+${tooltipDecimal(perMight)} coefficient`,
                icon: fact.icon
              }
            ];
          }

          if (effect.name === 'Flame Expulsion' && effect.type === 'condition') {
            const perMight = tooltipNumber(profile, 'durationPerTier');
            return [
              {
                ...fact,
                detail: `${fact.detail} · maximum ${tooltipSeconds(tooltipNumber(effect, 'duration') + perMight * maximumMight)}`
              },
              {
                name: 'Duration per Might stack',
                detail: `+${tooltipSeconds(perMight)}`,
                icon: fact.icon
              }
            ];
          }

          return fact;
        })
      );

    return {
      description:
        'Gain Might when using skills in Fire. Leaving Fire or completing Overload Fire triggers Flame Expulsion. Your Might stacks at activation increase its strike damage, burning duration, and Might granted to other allies.',
      facts: factsFor((profile.effects ?? []).filter((effect) => effect.name === 'Attunement Might')),
      factSections: [
        {
          label: 'Flame Expulsion',
          description: `Counts up to ${tooltipDecimal(maximumMight)} Might stacks at activation.`,
          facts: [
            { name: 'Flame Expulsion delay', detail: tooltipSeconds(FLAME_EXPULSION_DELAY_SECONDS) },
            ...factsFor((profile.effects ?? []).filter((effect) => effect.name !== 'Attunement Might'))
          ]
        }
      ]
    };
  },
  [TRAIT.INFERNO]: (context, trait) => {
    const profile = tooltipProfile(context, trait.id);
    const scaling = tooltipNumber(profile, 'coefficientMultiplier') * CONDITION_FORMULAS.Burning.scaling;
    // Show the complete unmodified formula and its units using the shared Burning base damage.
    return {
      description: 'Your burning damage scales with Power instead of Condition Damage. Its base damage stays the same.',
      facts: [],
      factSections: [
        {
          label: 'Burning damage',
          description: 'Per stack, per second, before damage modifiers.',
          facts: [
            {
              name: 'Burning',
              detail: `${tooltipDecimal(CONDITION_FORMULAS.Burning.base)} + ${tooltipDecimal(scaling)} × Power`
            }
          ]
        }
      ]
    };
  }
} satisfies NonNullable<ProfessionTooltips['traits']>;
