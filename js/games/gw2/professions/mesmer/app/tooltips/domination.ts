import {
  fromProfile,
  maximumBonusFact,
  outsideScopeTooltip,
  profileFact,
  tooltipDecimal,
  tooltipFactorChange,
  tooltipPercent,
  tooltipPercentValue,
  tooltipProfile,
  traitTooltip,
  type ProfessionTooltips
} from '#gw2/app/shared/simulation-tooltip.js';
import { MAX_VULNERABILITY_STACKS } from '#gw2/platform/combat/state/targets.js';
import { RECIPIENT } from '#gw2/platform/constants.js';
import { requireSkill } from '#gw2/platform/skills/balance-profiles.js';
import { MESMER_SKILL_IDS as ID, MESMER_TRAIT_IDS as TRAIT } from '#gw2/professions/mesmer/data/ids.js';

/** Describe domination tooltips from the selected balance data. */
export const mesmerDominationTooltips = {
  [TRAIT.ILLUSION_OF_VULNERABILITY]: outsideScopeTooltip,
  [TRAIT.DAZZLING]: traitTooltip('Landed control effects from you or your summons inflict vulnerability.'),
  [TRAIT.FRAGILITY]: traitTooltip('Your strikes deal increased damage for each vulnerability stack on the target.', [
    fromProfile(TRAIT.FRAGILITY, 'damageIncreasePerStack', 'Strike damage per vulnerability stack', tooltipPercent),
    maximumBonusFact('damageIncreasePerStack', MAX_VULNERABILITY_STACKS, 'Maximum strike damage bonus')
  ]),
  // Identify each bonus with its skill icon without exposing internal bounce damage packets.
  [TRAIT.BOUNTIFUL_BLADES]: (context, { id }) => ({
    description:
      'Mirror Blade bounces additional times. Phantasmal Berserker summons additional berserkers, each dealing reduced damage.',
    facts: [
      {
        name: 'Additional Mirror Blade bounces',
        icon: requireSkill(context.catalog, ID.MIRROR_BLADE).icon,
        detail: tooltipDecimal(
          (tooltipProfile(context, id).effects ?? []).reduce(
            (count, effect) => count + (effect.type === 'strike' ? (effect.ticks?.length ?? effect.hits ?? 1) : 0),
            0
          )
        )
      },
      {
        ...profileFact(context, id, RECIPIENT.SUMMONS, 'Additional berserkers', (value) => tooltipDecimal(value - 1)),
        icon: requireSkill(context.catalog, ID.PHANTASMAL_BERSERKER).icon
      },
      {
        ...profileFact(context, id, 'damageMultiplier', 'Berserker damage reduction', (value) =>
          tooltipPercentValue(1 - value)
        ),
        icon: requireSkill(context.catalog, ID.PHANTASMAL_BERSERKER).icon
      }
    ]
  }),
  [TRAIT.EMPOWERED_ILLUSIONS]: traitTooltip('Clones and phantasms deal increased strike damage.', [
    fromProfile(TRAIT.EMPOWERED_ILLUSIONS, 'damageMultiplier', 'Illusion strike damage', tooltipFactorChange)
  ]),
  [TRAIT.RENDING_SHATTER]: traitTooltip(
    'Shatter hits inflict vulnerability for each illusion or blade. Instrument hits also inflict vulnerability.'
  ),
  [TRAIT.SHATTERED_CONCENTRATION]: outsideScopeTooltip,
  [TRAIT.EGOTISM]: traitTooltip(
    'Your strikes deal increased damage after the target has lost health. Your own health remains full in combat.',
    [fromProfile(TRAIT.EGOTISM, 'damageMultiplier', 'Strike damage', tooltipFactorChange)]
  ),
  [TRAIT.FURIOUS_INTERRUPTION]: outsideScopeTooltip,
  [TRAIT.VICIOUS_EXPRESSION]: traitTooltip(
    'Deal increased strike damage against the boonless simulated target, including illusion strikes.',
    [fromProfile(TRAIT.VICIOUS_EXPRESSION, 'damageMultiplier', 'Strike damage', tooltipFactorChange)]
  ),
  // Clone shatters exclude repeat strikes; Virtuoso applies the bonus to each bladesong strike.
  [TRAIT.MENTAL_ANGUISH]: (context, entity, specialization) =>
    traitTooltip(
      (specialization === 'Virtuoso'
        ? 'Bladesong strikes deal increased damage.'
        : specialization === 'Troubadour'
          ? 'This trait does not increase instrument or Crescendo damage.'
          : 'The first strike from you and each shattered clone deals increased damage. Repeat strikes from the same shatter do not receive this bonus.') +
        (specialization === 'Troubadour' ? '' : ' The bonus is larger while the target is not activating skills.'),
      specialization === 'Troubadour'
        ? []
        : [
            fromProfile(
              TRAIT.MENTAL_ANGUISH,
              'activatingFactor',
              'Damage while target activates skills',
              tooltipFactorChange
            ),
            fromProfile(TRAIT.MENTAL_ANGUISH, 'idleFactor', 'Damage while target is idle', tooltipFactorChange)
          ]
    )(context, entity),
  [TRAIT.POWER_BLOCK]: outsideScopeTooltip
} satisfies NonNullable<ProfessionTooltips['traits']>;
