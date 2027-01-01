import {
  fromModifier,
  fromProfile,
  modifierFact,
  outsideScopeTooltip,
  simulationEffectFacts,
  skillTooltip,
  tooltipDecimal,
  tooltipFactorChange,
  tooltipNumber,
  tooltipPercent,
  tooltipProfile,
  tooltipSeconds,
  traitTooltip,
  type DescribeSimulationTooltip,
  type ProfessionTooltips
} from '#gw2/app/shared/simulation-tooltip.js';
import type { ProfessionBalanceContext } from '#gw2/platform/profession-definition/balance-context.js';
import { requireEffect, requireSkill } from '#gw2/platform/skills/balance-profiles.js';
import type { SkillId } from '#gw2/platform/skills/types.js';
import { GUARDIAN_SKILL_IDS as ID, GUARDIAN_TRAIT_IDS as TRAIT } from '#gw2/professions/guardian/data/ids.js';
import type { GuardianSkill } from '#gw2/professions/guardian/types.js';

const glaringBurstTooltip: DescribeSimulationTooltip = (balanceContext) => ({
  description:
    'Glaring Burst uses your last equipped radiant weapon, including one equipped during an earlier Radiant Forge entry. Equipping another radiant weapon changes the burst. Before you equip any radiant weapon, the burst applies only vulnerability. Hammer and sword strike. Staff and shield grant their listed party boons. Every variant applies vulnerability after impact. The sword alternates its attack cadence.',
  facts: [
    ...[
      ['hammer', 'hammer'],
      ['staff', 'staff'],
      ['blade', 'sword'],
      ['bulwark', 'shield']
    ].flatMap(
      ([weapon, label]) =>
        simulationEffectFacts(
          requireSkill(balanceContext.catalog, ID.GLARING_BURST).effects?.filter(
            (effect) => effect.metadata?.radiantWeapon === weapon
          ),
          `with ${label}; alternative`
        ).facts
    ),
    modifierFact(
      balanceContext,
      'guardian.glaring-burst-hammer',
      'factor',
      'Additional hammer strike multiplier',
      tooltipFactorChange
    ),
    ...simulationEffectFacts(
      requireSkill(balanceContext.catalog, ID.GLARING_BURST).effects?.filter(
        (effect) => !effect.metadata?.radiantWeapon
      ),
      'all variants, after the impact'
    ).facts
  ]
});

const radiantForgeTooltip: DescribeSimulationTooltip = (balanceContext, entity) =>
  entity.id === ID.ENTER_RADIANT_FORGE
    ? {
        description:
          'Enter Radiant Forge and replace your weapon bar. Equipping radiant weapons changes Glaring Burst and unlocks follow-ups. Recharge starts on exit and is reduced when at most one distinct radiant weapon was used.',
        facts: [
          ...simulationEffectFacts(requireSkill(balanceContext.catalog, ID.ENTER_RADIANT_FORGE).effects).facts,
          {
            name: 'Base recharge reduction with at most one weapon',
            detail: tooltipSeconds(
              tooltipNumber(requireSkill(balanceContext.catalog, ID.ENTER_RADIANT_FORGE), 'rechargeReduction')
            )
          }
        ]
      }
    : {
        description:
          'Exit Radiant Forge, restore your weapon bar, and begin its recharge. The recharge is reduced when at most one distinct radiant weapon was used.',
        facts: []
      };

const radiantWeaponTooltip: DescribeSimulationTooltip = (balanceContext, entity: GuardianSkill) =>
  skillTooltip(
    entity.flipParentId == null
      ? "Equip this radiant weapon and apply its effects. Its follow-up replaces the prior radiant weapon's follow-up, and Glaring Burst changes to match the equipped weapon. Triggers eligible weapon-equip effects."
      : "Use the equipped radiant weapon's follow-up and apply its listed effects."
  )(balanceContext, entity);

/** Skill-owned conditional payloads retain their qualifiers instead of appearing as unconditional grants. */
function radiantWeaponFacts(context: ProfessionBalanceContext, id: SkillId) {
  const effects = requireSkill(context.catalog, id).effects ?? [];
  return [
    ...simulationEffectFacts(effects.filter((effect) => !effect.metadata?.trigger)).facts,
    ...simulationEffectFacts(
      effects.filter((effect) => effect.metadata?.trigger === 'hammer-combo'),
      'after a successful blast combo'
    ).facts,
    ...[
      ['radiant-justice', 'Radiant Justice'],
      ['radiant-courage', 'Radiant Courage'],
      ['radiant-resolve', 'Radiant Resolve']
    ].flatMap(
      ([trigger, label]) =>
        simulationEffectFacts(
          effects.filter((effect) => effect.metadata?.trigger === trigger),
          `additional when ${label} is armed`
        ).facts
    )
  ];
}

/** Describe luminary tooltips from the selected balance data. */
export const luminaryTooltips = {
  skills: {
    [ID.RESOLUTE_STANCE]: skillTooltip('Heal as you cleanse conditions, then heal and cleanse nearby allies.'),
    [ID.GLARING_BURST]: glaringBurstTooltip,
    ...Object.fromEntries([ID.ENTER_RADIANT_FORGE, ID.EXIT_RADIANT_FORGE].map((id) => [id, radiantForgeTooltip])),
    ...Object.fromEntries(
      [ID.BRILLIANT_SLAM, ID.LUCENT_THRUST, ID.RADIANT_BULWARK, ID.RESTORATIVE_GLOW].map((id) => [
        id,
        radiantWeaponTooltip
      ])
    ),
    [ID.DAZZLING_HAMMER]: (context, entity) => ({
      description:
        'Equip the radiant hammer, strike and daze your target, and grant party might and Fury. Radiant Justice empowers the next committed hammer hit with an additional delayed strike and vulnerability.',
      facts: radiantWeaponFacts(context, entity.id)
    }),
    [ID.SHINING_SPIN]: skillTooltip(
      "Use the radiant hammer's follow-up strike. Damage increases against an eligible disabled target.",
      [fromModifier('guardian.shining-spin', 'factor', 'Strike damage against disabled targets', tooltipFactorChange)]
    ),
    [ID.GLEAMING_BLADE]: (context, entity) => ({
      description:
        "Equip the radiant sword and strike your target. Consume an armed Radiant Courage sword bonus to increase this impact's damage.",
      facts: [
        ...radiantWeaponFacts(context, entity.id),
        modifierFact(
          context,
          'guardian.gleaming-blade',
          'factor',
          'Strike damage with Radiant Courage',
          tooltipFactorChange
        )
      ]
    }),
    [ID.LUMINOUS_STAFF]: (context, entity) => ({
      description:
        'Equip the radiant staff, grant party protection, and create a damaging symbol. An armed Radiant Resolve also grants party regeneration once.',
      facts: radiantWeaponFacts(context, entity.id)
    }),
    [ID.RADIANT_JUSTICE]: skillTooltip(
      'Activate Justice and arm an additional delayed strike and vulnerability for the next Dazzling Hammer impact.'
    ),
    [ID.RADIANT_RESOLVE]: skillTooltip(
      'Activate Resolve and empower the next Luminous Staff with an additional party regeneration grant. Healing is outside combat simulation scope.'
    ),
    [ID.RADIANT_COURAGE]: skillTooltip(
      "Activate Courage, grant party aegis and resistance, and arm its sword and shield enhancements. The sword enhancement increases Gleaming Blade's impact damage."
    ),
    [ID.PIERCING_STANCE]: skillTooltip(
      'Enter Piercing Stance to increase strike damage. Repeated applications add to its remaining duration.',
      [fromModifier('guardian.piercing-stance', 'amount', 'Strike damage while active')]
    ),
    [ID.DARING_ADVANCE]: skillTooltip(
      'Apply these effects and gain a temporary strike-damage bonus. Its own impact benefits only when an earlier application was already active.',
      [fromModifier('guardian.daring-advance', 'factor', 'Strike damage while active', tooltipFactorChange)]
    ),
    [ID.EFFULGENT_STANCE]: (context, entity) => {
      const skill = requireSkill(context.catalog, entity.id);
      return {
        description:
          "Gain a light aura. Your damaging strikes, including Guardian-triggered attacks, build stacks that increase the final explosion's damage. At maximum stacks, the explosion also dazes. Summon attacks and equipment-triggered damage do not build stacks.",
        facts: [
          ...simulationEffectFacts(skill.effects?.filter((effect) => effect.type === 'aura')).facts,
          ...simulationEffectFacts(
            skill.effects?.filter((effect) => effect.type === 'strike'),
            'base detonation'
          ).facts,
          ...simulationEffectFacts(
            skill.effects?.filter((effect) => effect.type === 'control'),
            'at maximum counted hits'
          ).facts,
          { name: 'Stance duration', detail: tooltipSeconds(tooltipNumber(skill, 'duration')) },
          {
            name: 'Additional coefficient per counted hit',
            detail: tooltipDecimal(tooltipNumber(skill, 'damageIncreasePerStack'))
          },
          { name: 'Maximum counted hits', detail: tooltipDecimal(tooltipNumber(skill, 'maximumStacks')) }
        ]
      };
    }
  },
  traits: {
    [TRAIT.LUMINARY]: traitTooltip('Unlock Radiant Forge, radiant weapons, and radiant virtues.'),
    [TRAIT.LIGHTS_GIFT]: traitTooltip('Gain vitality.', [['attributeBonuses.vitality', 'Vitality']]),
    [TRAIT.RADIANT_ARMAMENTS]: (context, trait) => {
      const profile = tooltipProfile(context, trait.id);
      const buff = requireEffect(profile, 'buff', 'radiant-armaments');

      if (!buff) return outsideScopeTooltip(context, trait);

      // The hammer starts a timed bonus to all strikes, including those made after leaving the forge.
      return {
        description:
          'Dazzling Hammer increases all strike damage. The bonus persists after you leave Radiant Forge and ends early if you draw a different radiant weapon.',
        facts: [
          { name: 'Strike damage', detail: tooltipPercent(tooltipNumber(profile, 'damageIncrease')) },
          { name: 'Duration', detail: tooltipSeconds(tooltipNumber(buff, 'duration')) }
        ]
      };
    },
    [TRAIT.SHIMMERING_STANCES]: traitTooltip(
      'Defensive stances grant protection to the party on activation. Offensive stances blind the target when they deal damage. Effulgent Stance and Daring Advance can do both.'
    ),
    [TRAIT.RESOLUTE_BLESSING]: outsideScopeTooltip,
    [TRAIT.PERSISTENT_BLESSING]: outsideScopeTooltip,
    [TRAIT.RESPLENDENT_WEAPONRY]: traitTooltip(
      'Successfully equipping a radiant weapon grants alacrity, might, and fury to the party.'
    ),
    [TRAIT.PURGING_LIGHT]: outsideScopeTooltip,
    [TRAIT.EMPOWERED_ARMAMENTS]: traitTooltip(
      'Equipping radiant weapons grants or extends a strike-damage bonus, up to its remaining-duration cap.',
      [
        fromProfile(TRAIT.EMPOWERED_ARMAMENTS, 'damageIncrease', 'Strike damage', tooltipPercent),
        ['resourceGain', 'Duration added per equip', tooltipSeconds],
        ['maximumStacks', 'Maximum remaining duration', tooltipSeconds]
      ]
    ),
    [TRAIT.ILLUMINATING_INSPIRATION]: traitTooltip('Equipping radiant weapons reduces radiant virtue cooldowns.', [
      ['rechargeReduction', 'Virtue recharge reduction', tooltipSeconds]
    ]),
    [TRAIT.SOVEREIGN_OF_LIGHT]: traitTooltip(
      'Entering Radiant Forge grants a light aura. Eligible Luminary skills detonate an active light aura, dealing a strike. Glaring Burst is excluded.'
    ),
    [TRAIT.MASTER_AT_ARMS]: traitTooltip(
      'Activating a radiant virtue resets the recharge of its corresponding radiant weapon skills: Justice resets hammer, Resolve resets staff, and Courage resets sword and shield.'
    )
  }
} satisfies ProfessionTooltips;
