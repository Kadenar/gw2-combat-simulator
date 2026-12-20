import {
  fromProfile,
  maximumBonusFact,
  outsideScopeTooltip,
  profileCooldown,
  profileFact,
  simulationComboFacts,
  simulationEffectFacts,
  skillFact,
  skillTooltip,
  tooltipDecimal,
  tooltipFactorChange,
  tooltipPercent,
  tooltipSeconds,
  traitTooltip,
  type DescribeSimulationTooltip,
  type ProfessionTooltips
} from '#gw2/app/shared/simulation-tooltip.js';
import { MAX_MIGHT_STACKS } from '#gw2/platform/combat/boons.js';
import { RECIPIENT } from '#gw2/platform/constants.js';
import { requireSkillAction } from '#gw2/platform/effects/actions.js';
import type { SkillEffect } from '#gw2/platform/effects/types.js';
import { requireEffect, requireSkill, skillNumber } from '#gw2/platform/skills/balance-profiles.js';
import type { Skill } from '#gw2/platform/skills/types.js';
import {
  ELEMENTALIST_SKILL_IDS as ID,
  ELEMENTALIST_TRAIT_IDS as TRAIT
} from '#gw2/professions/elementalist/data/ids.js';
import { electricEnchantment } from '#gw2/professions/elementalist/specializations/evoker/mechanics/electric-enchantment.js';
import {
  elementalProcessionEffects,
  IGNITE_TIERS,
  igniteTierEffect,
  projectIgniteEffects
} from '#gw2/professions/elementalist/specializations/evoker/mechanics/familiar-projection.js';
import { EVOKER_FAMILIAR_SKILL_MECHANICS } from '#gw2/professions/elementalist/specializations/evoker/skills/familiar-skills.js';
import { familiarBlessingEffects } from '#gw2/professions/elementalist/specializations/evoker/traits/familiar-blessing.js';

/** Read the familiar form from the selected catalog so its charge requirements match combat. */
const familiarTooltip: DescribeSimulationTooltip = (context, entity) => {
  const skill = requireSkill(context.catalog, entity.id);
  const basic = skill.flipSkillId != null;
  return skillTooltip(
    basic
      ? 'Release the matching familiar, spend the full charge bar, and add an empowered stack. Reaching the stack threshold unlocks empowered familiars. Using this basic familiar too soon after its empowered version cancels the remaining empowered effects.'
      : 'Release the empowered familiar and spend your empowered stacks. Its effects and eligible familiar traits apply while its sequence runs.',
    [
      fromProfile(
        TRAIT.EVOCATION,
        basic ? 'maximumStacks' : 'minimumStacks',
        basic ? 'Familiar charges required' : 'Empowered stacks required'
      )
    ]
  )(context, skill);
};

/** Both uses of Lightning Blitz earn the same charge when the hare hits a target. */
function blitzEnchantmentFacts(skill: Skill) {
  const action = requireSkillAction(skill, 'electric-enchantment');
  const enchantment = requireEffect(skill, 'buff', 'Lightning Blitz Enchantment', action);
  return enchantment
    ? simulationEffectFacts(
        [{ ...enchantment, name: electricEnchantment.name, icon: electricEnchantment.icon }],
        `${skill.name} on hit`
      ).facts
    : [];
}

/** Describe evoker tooltips from the selected balance data. */
export const evokerTooltips = {
  skills: {
    ...Object.fromEntries(Object.keys(EVOKER_FAMILIAR_SKILL_MECHANICS).map((id) => [id, familiarTooltip])),
    [ID.REJUVENATE]: skillTooltip('Refill the familiar charge bar. Healing is outside combat simulation scope.', [
      fromProfile(TRAIT.EVOCATION, 'maximumStacks', 'Base charges after use')
    ]),
    [ID.FOXS_FURY]: (balanceContext, entity, _specialization, build) => {
      const skill = requireSkill(balanceContext.catalog, entity.id);
      const fire = build?.evokerElement === 'Fire';
      const threshold = skillNumber(skill, 'mightTierThreshold');
      // Show only the equipped familiar's strikes, with shared Burning in each Might tier.
      const tiers = [1, 2, 3].map((tier) => ({
        label: tier === 3 ? `${threshold * 2}+ Might` : `${threshold * (tier - 1)} to ${threshold * tier - 1} Might`,
        model: simulationEffectFacts(
          skill.effects
            ?.filter((effect) => effect.name === `${effect.type === 'strike' && fire ? 'Fire ' : ''}Tier ${tier}`)
            .map((effect) => ({ ...effect, name: undefined }))
        )
      }));
      const action = requireSkillAction(skill, 'boons');
      const might = requireEffect(skill, 'boon', 'Fox Might', action);
      const bonus = fire ? requireEffect(skill, 'boon', 'Fox Fire Bonus', action) : undefined;
      const fury = requireEffect(skill, 'boon', 'Fox Fury', action);
      // Combine matching Might grants as combat does; preserve separately patched durations.
      const combined =
        might && bonus && might.boon === bonus.boon && might.duration === bonus.duration
          ? { ...might, stacks: Number(might.stacks) + Number(bonus.stacks) }
          : undefined;
      const boons = simulationEffectFacts(
        [...(combined ? [combined] : [might, bonus]), fury].flatMap((effect): SkillEffect[] =>
          effect
            ? [{ ...effect, name: undefined, audience: { recipients: RECIPIENT.PARTY, maximumRecipients: 5 } }]
            : []
        )
      );
      return {
        description:
          'Strike and burn enemies based on your Might when casting. Grant Might and Fury to nearby allies. The Fire familiar changes the strike and grants extra Might. Altruistic Aspect can grant additional Might.',
        facts: boons.facts,
        factTabs: tiers.map(({ label, model }) => ({ label, facts: model.facts })),
        incomplete: boons.incomplete || tiers.some(({ model }) => model.incomplete)
      };
    },
    [ID.HARES_AGILITY]: skillTooltip(
      'Gain Electric Enchantment charges that add strikes to familiar attacks. Trigger Altruistic Aspect when selected.',
      // The buff's stack count and duration describe the same charge batch granted in combat.
      (_balanceContext, skill) =>
        simulationEffectFacts(requireSkillAction(skill, 'electric-enchantment').effects, 'Electric Enchantment charges')
          .facts
    ),
    [ID.TOADS_FORTITUDE]: skillTooltip(
      "Apply the meditation's effects. While attuned to Earth, additionally grant party resistance. Trigger Altruistic Aspect when selected.",
      // Runtime and tooltip share the selected Earth-gated action, including explicit payload removal.
      (_balanceContext, skill) =>
        simulationEffectFacts(requireSkillAction(skill, 'earth-resistance').effects, 'only in Earth').facts
    ),
    [ID.ELEMENTAL_PROCESSION]: skillTooltip(
      'Summon all four empowered familiars. The toad blasts before the otter creates a water field. Trigger Altruistic Aspect when selected.',
      // Read combo facts from the same familiar effects that Procession releases.
      (balanceContext) =>
        elementalProcessionEffects(balanceContext.catalog.skillsById).flatMap(({ familiar, effects }) => {
          const payload = simulationEffectFacts(effects, familiar.name);
          return [
            ...payload.facts,
            ...simulationComboFacts({ ...familiar, effects }, payload),
            ...(familiar.id === ID.LIGHTNING_BLITZ && effects.some((effect) => effect.type === 'strike')
              ? blitzEnchantmentFacts(familiar)
              : [])
          ];
        })
    ),
    [ID.IGNITE]: (balanceContext, entity) => {
      const familiar = balanceContext.catalog.skillsById.get(entity.id);

      if (!familiar) throw new Error(`Missing familiar tooltip skill: ${entity.id}`);

      // Each alternative projects the surviving native packets, exactly as an accepted consecutive-use tier does.
      const tiers = IGNITE_TIERS.map((label, tier) => ({
        label,
        model: simulationEffectFacts(
          projectIgniteEffects(familiar.effects ?? [], igniteTierEffect(balanceContext.catalog, tier))
        )
      }));
      return {
        description:
          "Spend the full familiar charge bar and add an empowered stack. Ignite's Burning duration advances through consecutive-use tiers and resets after inactivity. The last tier repeats until reset. Each listed duration replaces the native Burning duration.",
        facts: [
          skillFact(balanceContext, ID.IGNITE, 'tierResetDuration', 'Inactivity before tier reset', tooltipSeconds),
          profileFact(balanceContext, TRAIT.EVOCATION, 'maximumStacks', 'Familiar charges required')
        ],
        factTabs: tiers.map(({ label, model }) => ({ label, facts: model.facts })),
        incomplete: tiers.some(({ model }) => model.incomplete)
      };
    },
    [ID.CALCIFY]: skillTooltip(
      'While the Earth familiar is selected, disabling an enemy grants Protection to yourself. The active familiar blast can trigger this passive.',
      (balanceContext, skill) => [
        ...simulationEffectFacts(requireSkillAction(skill, 'protection').effects, 'on disabling an enemy').facts,
        skillFact(balanceContext, ID.CALCIFY, 'internalCooldown', 'Protection interval', tooltipSeconds)
      ]
    ),
    [ID.ZAP]: skillTooltip(
      'Spend the full familiar charge bar, add an empowered stack, and strike with your familiar. Gain the Zap buff for eligible follow-up effects.',
      (_balanceContext, skill) => simulationEffectFacts(requireSkillAction(skill, 'zap-window').effects).facts
    ),
    [ID.LIGHTNING_BLITZ]: skillTooltip(
      'Spend your empowered stacks to summon the hare. If it hits, gain Electric Enchantment when the attack ends.',
      (_balanceContext, skill) => blitzEnchantmentFacts(skill)
    )
  },
  traits: {
    [TRAIT.EVOCATION]: traitTooltip(
      "Unlock Evoker, familiars, meditations, and familiar charges. With the Fire familiar, burning applications grant might. Sunspot, Pyromancer's Puissance, Earthen Blast, and Rock Solid share the attunement-entry cooldown.",
      [
        // Entry traits share Evocation's cooldown policy, separate from fire-familiar might.
        ['internalCooldown', 'Attunement entry', tooltipSeconds],
        profileCooldown('Fire-familiar might cooldown', 'pulseInterval')
      ]
    ),
    [TRAIT.ENHANCED_POTENCY]: traitTooltip(
      'With Air selected, fury grants ferocity and additional critical chance. With Fire selected, might grants additional condition damage.',
      [
        ['attributeBonuses.ferocity', 'Air ferocity with fury'],
        ['criticalChance', 'Air additional critical chance with fury', tooltipPercent],
        ['attributePerStack', 'Fire condition damage per might'],
        maximumBonusFact('attributePerStack', MAX_MIGHT_STACKS, 'Maximum Fire Condition Damage bonus', tooltipDecimal)
      ]
    ),
    [TRAIT.FAMILIARS_PROWESS]: traitTooltip(
      'Completing a familiar skill starts or extends a damage-bonus window. Air selection increases strike damage; Fire selection increases condition damage.',
      [
        ['damageIncrease', 'Air strike damage', tooltipPercent],
        ['conditionDamageIncrease', 'Fire condition damage', tooltipPercent],
        ['baseDuration', 'Initial duration', tooltipSeconds],
        ['durationPerTier', 'Duration added while active', tooltipSeconds],
        ['maximumStacks', 'Maximum remaining duration', tooltipSeconds]
      ]
    ),
    [TRAIT.FIERY_MIGHT]: traitTooltip('Deal increased strike damage against burning targets.', [
      fromProfile(TRAIT.FIERY_MIGHT, 'damageMultiplier', 'Strike damage', tooltipFactorChange)
    ]),
    [TRAIT.ALTRUISTIC_ASPECT]: traitTooltip('Completing an eligible meditation grants its corresponding boon.'),
    [TRAIT.SPIRITS_SUCCOR]: outsideScopeTooltip,
    [TRAIT.FAMILIARS_FOCUS]: traitTooltip(
      "Improve Familiar's Prowess, using the stronger bonus for the selected element.",
      [
        ['damageIncrease', 'Air strike damage', tooltipPercent],
        ['conditionDamageIncrease', 'Fire condition damage', tooltipPercent]
      ]
    ),
    [TRAIT.FAMILIARS_BLESSING]: (balanceContext) => ({
      description:
        'Completing a Fire or Air familiar grants quickness. Water or Earth familiars grant alacrity instead.',
      facts: familiarBlessingEffects(balanceContext.catalog).flatMap(
        ({ elements, effect }) => simulationEffectFacts([effect], `${elements.join(' / ')} familiar`).facts
      )
    }),
    [TRAIT.ELEMENTAL_DYNAMO]: traitTooltip('Entering your selected familiar element grants familiar charges.', [
      ['resourceGain', 'Charges gained']
    ]),
    [TRAIT.GALVANIC_ENCHANTMENT]: traitTooltip(
      'A familiar finishing its action grants Electric Enchantment charges. Qualifying player strikes consume the newest charges to trigger an additional strike and burning, subject to the shared interval.',
      [
        ['playerStacks', 'Charges granted'],
        ['duration', 'Charge duration', tooltipSeconds],
        ['internalCooldown', 'Trigger interval', tooltipSeconds]
      ],
      'per charge consumed'
    ),
    [TRAIT.ELEMENTAL_BALANCE]: traitTooltip(
      'Entering your selected familiar element enough times opens a brief window. The next non-autoattack weapon skill in that window has reduced recharge.',
      [
        ['threshold', 'Entries required'],
        ['duration', 'Skill-use window', tooltipSeconds],
        ['rechargeMultiplier', 'Next eligible skill recharge', tooltipFactorChange]
      ]
    ),
    [TRAIT.SPECIALIZED_ELEMENTS]: traitTooltip(
      'Lock attunement to the selected familiar element and generate more charges from matching eligible weapon skills. Familiar casts reduce active weapon cooldowns; empowered familiars also trigger elemental entry traits.',
      [
        ['maximumStacks', 'Maximum familiar charges'],
        ['playerStacks', 'Charges per matching weapon skill'],
        fromProfile(
          TRAIT.SPECIALIZED_ELEMENTS,
          'rechargeMultiplier',
          'Base weapon recharge removed by basic familiar',
          (value) => tooltipPercent(1 - value)
        ),
        fromProfile(
          TRAIT.SPECIALIZED_ELEMENTS,
          'empoweredRechargeMultiplier',
          'Base weapon recharge removed by empowered familiar',
          (value) => tooltipPercent(1 - value)
        )
      ]
    )
  }
} satisfies ProfessionTooltips;
