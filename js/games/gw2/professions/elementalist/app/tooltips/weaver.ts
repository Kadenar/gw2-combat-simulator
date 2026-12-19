import {
  fromModifier,
  fromProfile,
  fromSkill,
  outsideScopeTooltip,
  simulationEffectFacts,
  simulationFinisherFacts,
  skillFact,
  skillTooltip,
  tooltipFactorChange,
  tooltipNumber,
  tooltipPercent,
  tooltipSeconds,
  traitTooltip,
  type DescribeSimulationTooltip,
  type ProfessionTooltips
} from '#gw2/app/shared/simulation-tooltip.js';
import { CONTROL } from '#gw2/platform/constants.js';
import { requireSkillAction, skillActionEffects } from '#gw2/platform/effects/actions.js';
import type { Skill } from '#gw2/platform/skills/types.js';
import { pistolSkillTooltip } from '#gw2/professions/elementalist/app/tooltips/pistol.js';
import {
  ELEMENTALIST_SKILL_IDS as ID,
  ELEMENTALIST_TRAIT_IDS as TRAIT
} from '#gw2/professions/elementalist/data/ids.js';
import { WEAVE_SELF_ATTUNEMENT_RECHARGE_SECONDS } from '#gw2/professions/elementalist/specializations/weaver/mechanics/attunements.js';
import { weaverDualAttunements } from '#gw2/professions/elementalist/specializations/weaver/mechanics/dual-weapon-state.js';
import { primordialStancePayload } from '#gw2/professions/elementalist/specializations/weaver/skills/slot-skills.js';
import { WEAVER_SPEAR_BUFFS } from '#gw2/professions/elementalist/specializations/weaver/skills/weapons/spear.js';

/** Separate immediate benefits from the damage and finishers triggered by the next hit. */
const spearDualTooltip: DescribeSimulationTooltip<Skill, Skill> = (_context, skill) => {
  const action = requireSkillAction(skill, 'additional-strike');
  const grant = action.effects.find((effect) => effect.type === 'buff');
  const immediate = simulationEffectFacts(skill.effects);

  if (!grant) return { ...immediate, description: 'Refresh your primary attunement.' };

  const followUp = simulationEffectFacts(
    action.effects.filter((effect) => effect.type !== 'buff').map((effect) => ({ ...effect, name: undefined }))
  );
  return {
    description: 'Refresh your primary attunement. One hit can trigger several different spear follow-ups.',
    facts: [...immediate.facts, { name: 'Follow-up window', detail: tooltipSeconds(tooltipNumber(grant, 'duration')) }],
    factSections: [{ label: 'On your next strike', facts: [...followUp.facts, ...simulationFinisherFacts(action)] }],
    incomplete: immediate.incomplete || followUp.incomplete
  };
};

/** Describe weaver tooltips from the selected balance data. */
export const weaverTooltips = {
  skills: {
    ...Object.fromEntries(Object.keys(WEAVER_SPEAR_BUFFS).map((id) => [id, spearDualTooltip])),
    [ID.PRIMORDIAL_STANCE]: (balanceContext) => ({
      description:
        'Each pulse deals strike damage and applies a condition from each of your current primary and secondary attunements. Matching attunements apply that condition twice.',
      // Label each alternative by attunement while preserving the selected payload's condition icon and stack count.
      facts: primordialStancePayload(balanceContext.catalog).action.effects.flatMap((effect) =>
        simulationEffectFacts(
          [{ ...effect, name: undefined }],
          effect.type === 'strike' ? 'once per pulse' : ''
        ).facts.map((fact) =>
          effect.type === 'condition' && effect.name
            ? { ...fact, name: effect.name, detail: `${fact.name} · ${fact.detail}` }
            : fact
        )
      )
    }),
    ...Object.fromEntries(
      [
        ID.DUAL_ORBITS_FIRE_AND_WATER,
        ID.DUAL_ORBITS_FIRE_AND_AIR,
        ID.DUAL_ORBITS_FIRE_AND_EARTH,
        ID.DUAL_ORBITS_WATER_AND_AIR,
        ID.DUAL_ORBITS_WATER_AND_EARTH,
        ID.DUAL_ORBITS_AIR_AND_EARTH
      ].map((id) => [
        id,
        skillTooltip(
          'Create hammer orbs for both attunements and refresh all active orb durations. Grand Finale consumes those orbs. An existing matching orb must be consumed before this dual attack can create it again.'
        )
      ])
    ),
    ...Object.fromEntries(
      [
        ID.FROSTFIRE_FLURRY,
        ID.PURBLINDING_PLASMA,
        ID.MOLTEN_METEOR,
        ID.FLOWING_FINESSE,
        ID.ENERVATING_EARTH,
        ID.ECHOING_EROSION
      ].map((id) => [
        id,
        pistolSkillTooltip(
          'Consume stored bullets matching either attunement for their additional effects. If neither is loaded, create a bullet for your primary attunement.',
          (context, skill) =>
            weaverDualAttunements(skill)!.map((element) => {
              const effects = skillActionEffects(skill).filter((effect) => effect.name === element);
              const facts =
                element === 'Air' && id === ID.PURBLINDING_PLASMA
                  ? [skillFact(context, skill.id, 'airBulletRechargeMultiplier', 'Recharge', tooltipFactorChange)]
                  : [];

              if (element === 'Air' && id === ID.ENERVATING_EARTH)
                effects.push({ type: 'control', controlKind: CONTROL.DAZE });

              return {
                element,
                effects,
                facts,
                description: !effects.length && !facts.length ? 'This bullet bonus is not simulated.' : undefined
              };
            })
        )
      ])
    ),
    [ID.WEAVE_SELF]: skillTooltip(
      `Weave Self sets base attunement recharge to ${WEAVE_SELF_ATTUNEMENT_RECHARGE_SECONDS} seconds. Fire boosts condition damage, Air boosts strike damage and Water extends boons. Visit every element to replace these buffs with Perfect Weave and unlock Tailored Victory. Recharge begins when Weave Self activates.`,
      [
        fromSkill(ID.WEAVE_SELF, 'duration', 'Weave Self window', tooltipSeconds),
        fromSkill(ID.WEAVE_SELF, 'flipDuration', 'Perfect Weave window', tooltipSeconds),
        fromModifier('elementalist.weave-self-air', 'amount', 'Air strike damage'),
        fromModifier('elementalist.weave-self-fire', 'amount', 'Fire condition damage'),
        fromSkill(ID.WEAVE_SELF, 'weaverWaterBoonDuration', 'Water boon duration', (value) =>
          tooltipPercent(value / 100)
        )
      ]
    ),
    [ID.TAILORED_VICTORY]: skillTooltip(
      'Apply the control effect and end Perfect Weave and its elemental bonuses when the cast completes. Requires an active Perfect Weave window.'
    ),
    [ID.UNRAVEL]: skillTooltip(
      'Align both hands to your primary attunement and reset all attunement recharges. Gain the matching elemental boon; the hands remain aligned during the window.',
      (balanceContext, skill) => [
        skillFact(balanceContext, ID.UNRAVEL, 'duration', 'Unravel window', tooltipSeconds),
        ...simulationEffectFacts(skillActionEffects(skill), 'primary attunement alternative').facts
      ]
    ),
    [ID.FERVENT_STANCE]: skillTooltip(
      "Apply the stance's immediate effects and arm might grants for completed dual attacks.",
      (balanceContext, skill) => [
        skillFact(balanceContext, ID.FERVENT_STANCE, 'duration', 'Stance window', tooltipSeconds),
        ...simulationEffectFacts(skillActionEffects(skill), 'per completed dual attack').facts
      ]
    )
  },
  traits: {
    [TRAIT.WEAVER]: traitTooltip(
      'Unlock Weaver, sword, stances, and dual attunements. Weapon skills depend on your primary and secondary elements.'
    ),
    [TRAIT.ELEMENTAL_REFRESHMENT]: traitTooltip('Gain vitality.', [['attributeBonuses.vitality', 'Vitality']]),
    [TRAIT.ELEMENTAL_POLYPHONY]: traitTooltip(
      'Gain attributes from each distinct active attunement: Fire grants power, Water healing power, Air ferocity, and Earth condition damage. Matching elements apply once.',
      [
        ['attributeBonuses.power', 'Power in Fire'],
        ['attributeBonuses.ferocity', 'Ferocity in Air'],
        ['attributeBonuses.healingPower', 'Healing power in Water'],
        ['attributeBonuses.conditionDamage', 'Condition damage in Earth']
      ]
    ),
    [TRAIT.SUPERIOR_ELEMENTS]: traitTooltip(
      'Completing an eligible dual attack inflicts weakness. Gain personal critical-strike chance against weakened targets.',
      [
        ['internalCooldown', 'Weakness cooldown', tooltipSeconds],
        ['criticalChance', 'Critical chance against weakened targets', tooltipPercent]
      ]
    ),
    [TRAIT.ELEMENTAL_PURSUIT]: traitTooltip('Player control effects grant swiftness.'),
    [TRAIT.WEAVERS_PROWESS]: traitTooltip('Fully attuning to an element grants resistance.'),
    [TRAIT.MASTERS_FORTITUDE]: outsideScopeTooltip,
    [TRAIT.SWIFT_REVENGE]: traitTooltip(
      'Completing a dual attack grants benefits for its elements: Fire grants might, Air swiftness, and Earth endurance.',
      [['resourceGain', 'Endurance from Earth']]
    ),
    [TRAIT.BOLSTERED_ELEMENTS]: traitTooltip('Completing a stance grants protection.'),
    [TRAIT.ELEMENTS_OF_RAGE]: traitTooltip(
      'Fully attuning to an element grants a temporary strike- and condition-damage bonus.',
      [
        ['duration', 'Bonus duration', tooltipSeconds],
        fromProfile(TRAIT.ELEMENTS_OF_RAGE, 'damageIncrease', 'Strike damage', tooltipPercent),
        fromProfile(TRAIT.ELEMENTS_OF_RAGE, 'conditionDamageIncrease', 'Condition damage', tooltipPercent)
      ]
    ),
    [TRAIT.WOVEN_STRIDE]: outsideScopeTooltip,
    [TRAIT.FLOW_STATE]: traitTooltip(
      'Reduce dual attack recharge. Outside Weave Self, also reduce attunement recharge.',
      [
        ['rechargeReduction', 'Attunement recharge removed', tooltipSeconds],
        ['rechargeMultiplier', 'Dual-attack recharge', tooltipFactorChange]
      ]
    )
  }
} satisfies ProfessionTooltips;
