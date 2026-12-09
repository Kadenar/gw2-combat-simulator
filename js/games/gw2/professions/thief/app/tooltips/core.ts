import {
  fromModifier,
  fromSkill,
  modifierFact,
  ordinarySkillDescription,
  profileFact,
  simulationEffectFacts,
  skillFact,
  skillTooltip,
  tooltipDecimal,
  tooltipFactorChange,
  tooltipHasTrait,
  tooltipNumber,
  tooltipPercent,
  tooltipProfile,
  tooltipSeconds,
  type DescribeSimulationTooltip,
  type ProfessionTooltips
} from '#gw2/app/shared/simulation-tooltip.js';
import { equippedEliteSpecialization } from '#gw2/platform/builds/elite-specialization.js';
import { ENDURANCE } from '#gw2/platform/combat/resources/endurance-rules.js';
import { requireSkillAction } from '#gw2/platform/effects/actions.js';
import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';
import { thiefAcrobaticsTooltips } from '#gw2/professions/thief/app/tooltips/acrobatics.js';
import { thiefCriticalStrikesTooltips } from '#gw2/professions/thief/app/tooltips/critical-strikes.js';
import { thiefDeadlyArtsTooltips } from '#gw2/professions/thief/app/tooltips/deadly-arts.js';
import { thiefShadowArtsTooltips } from '#gw2/professions/thief/app/tooltips/shadow-arts.js';
import { stealthAttack } from '#gw2/professions/thief/app/tooltips/shared.js';
import { thiefTrickeryTooltips } from '#gw2/professions/thief/app/tooltips/trickery.js';
import { thiefInitiativeCost } from '#gw2/professions/thief/core/mechanics/resources.js';
import { findThiefStealthGrant } from '#gw2/professions/thief/core/skills/stealth-grant.js';
import { THIEF_SKILL_IDS as ID, THIEF_TRAIT_IDS as TRAIT } from '#gw2/professions/thief/data/ids.js';
import { spearChainStageForSkill } from '#gw2/professions/thief/data/spear-chain-stages.js';
import { thievesGuildRoster } from '#gw2/professions/thief/family-state.js';
import type { ThiefSkill } from '#gw2/professions/thief/types.js';

const weaponSwapTooltip: DescribeSimulationTooltip = skillTooltip(
  'Switch weapon sets, leave Kneel, and trigger applicable swap effects. Quick Pockets restores initiative only when swapping in combat.'
);

const dodgeTooltip: DescribeSimulationTooltip = skillTooltip(
  'Spend endurance to dodge and trigger supported dodge traits. Daredevil applies only the selected dodge package.',
  (balanceContext, _skill, build) => [
    { name: 'Endurance cost', detail: String(ENDURANCE.dodgeCost) },
    // Only a selected Silent Scope grants a stealth-attack charge on dodge.
    ...(tooltipHasTrait(balanceContext, build, TRAIT.SILENT_SCOPE)
      ? [
          profileFact(
            balanceContext,
            TRAIT.SILENT_SCOPE,
            'threshold',
            'Silent Scope grants a stealth attack above this malice'
          )
        ]
      : []),
    ...[TRAIT.BOUNDING_DODGER, TRAIT.LOTUS_TRAINING, TRAIT.UNHINDERED_COMBATANT].flatMap((id) => {
      const profile = tooltipProfile(balanceContext, id);
      return simulationEffectFacts(profile.effects, `alternative: ${profile.name}`).facts;
    })
  ]
);

const stealTooltip: DescribeSimulationTooltip = skillTooltip(
  'Trigger stealing traits and obtain a stolen-skill choice. Using a choice consumes the held use; Improvisation allows a second use of the same chosen skill.'
);

const stolenSkillTooltip: DescribeSimulationTooltip = skillTooltip(
  'Use the held stolen skill and consume a use. When Improvisation permits another use, it must be the same chosen skill.'
);

// Read the same grant as the simulation so charge counts and expiry cannot drift from the selected skill.
const shadowStrikeTooltip: DescribeSimulationTooltip = skillTooltip(
  'Stab your foe, then shadowstep away and shoot them. Grants Repeater charges. Each Repeater activation consumes one charge; unused charges expire together. Shadow Strike returns when all charges are consumed or expire.',
  (_context, skill) => {
    const grant = skill.sideEffects?.map(({ do: action }) => action).find((action) => action.type === 'flipArm');
    return [
      { name: 'Repeater charges', detail: tooltipDecimal(tooltipNumber(grant, 'uses')) },
      { name: 'Repeater duration', detail: tooltipSeconds(tooltipNumber(grant, 'durationSec')) }
    ];
  }
);

const prepareTrapTooltip: DescribeSimulationTooltip = skillTooltip(
  'Place a preparation. After its recharge-scaled arming delay, its trigger remains available until used. Placement starts the parent recharge independently.',
  (_c, selected) => [{ name: 'Base arming delay', detail: tooltipSeconds(tooltipNumber(selected, 'duration')) }]
);

const activateTrapTooltip: DescribeSimulationTooltip = skillTooltip(
  'Activate and consume the armed preparation. Its trigger recharge also delays the next placement if that would otherwise be ready sooner.'
);

// The ordinary venom grant and its named trigger component share one selected skill owner.
const venomTooltip: DescribeSimulationTooltip = (balanceContext, entity) => {
  const skill = balanceContext.catalog.skillsById.get(entity.id)!;
  return {
    description:
      'Grant independently expiring venom charges to yourself and configured allies. Each eligible strike consumes one charge from each active venom.',
    facts: [
      ...simulationEffectFacts(skill.effects, 'charge grant').facts,
      ...simulationEffectFacts(requireSkillAction(skill, 'venom').effects, 'per consumed charge').facts
    ]
  };
};

const assassinsSignetTooltip: DescribeSimulationTooltip = skillTooltip(
  'Passively grants power while ready. Activation temporarily replaces the passive bonus with the larger active bonus; the passive returns when recharge ends.',
  (_context, skill: ThiefSkill) => [
    { name: 'Passive power', detail: String(skill.attributeBonuses!.power) },
    { name: 'Active power', detail: String(skill.activeAttributeBonuses!.power) },
    { name: 'Active duration', detail: tooltipSeconds(tooltipNumber(skill, 'duration')) }
  ]
);

const thievesGuildTooltip: DescribeSimulationTooltip = (balanceContext, entity, _spec, build) => {
  const guild = balanceContext.catalog.skillsById.get(entity.id) as ThiefSkill;
  const profile = guild.summonAttack!;
  const roster = thievesGuildRoster(equippedEliteSpecialization(balanceContext.catalog, build), guild);
  return {
    description:
      'Summon three thieves. Their lifetime starts when you begin casting, and they attack once combat starts. Their strikes use the attributes below. Their conditions use yours. Recasting replaces the guild.',
    facts: [
      skillFact(balanceContext, entity.id, 'duration', 'Lifetime', tooltipSeconds),
      { name: 'Companion power', detail: tooltipDecimal(profile.basePower) },
      { name: 'Companion critical chance', detail: tooltipPercent(profile.criticalChance) },
      { name: 'Companion critical damage', detail: `${tooltipDecimal(profile.criticalDamage * 100)}%` }
    ],
    factSections: roster.map((summon) => ({
      label: summon.displayName === 'Thief' ? summon.weapon + ' Thief' : summon.displayName || summon.name,
      description:
        summon.variant === 'Specter'
          ? 'Each Well of Sorrow pulse applies one condition. It checks for missing poison, then bleeding, then torment. If the target has all three, it applies the fallback torment.'
          : undefined,
      // List each attack once even when the summon uses it several times in its rotation.
      facts: [...new Set(summon.attacks.map((attack) => attack.skillId))].flatMap((skillId) => {
        const skill = balanceContext.catalog.skillsById.get(skillId)!;
        return simulationEffectFacts(skill.effects, skill.displayName || skill.name).facts;
      })
    }))
  };
};

const kneelTooltip: DescribeSimulationTooltip = skillTooltip(
  'Kneel to replace rifle skills with their kneeling variants and increase initiative regeneration. Free Action or swapping weapons ends Kneel.',
  [fromSkill(ID.KNEEL, 'kneelingInitiativeRegenerationBonus', 'Additional initiative per second')]
);

const freeActionTooltip: DescribeSimulationTooltip = skillTooltip(
  'Stand up, ending Kneel and restoring the standing rifle skills and initiative regeneration.'
);

// Keep the throw's effects separate from the damage bonus earned after a spear finisher.
const distractingThrowTooltip: DescribeSimulationTooltip = (context, entity) => {
  const skill = context.catalog.skillsById.get(entity.id)!;
  const attack = simulationEffectFacts(skill.effects, '', { strikeName: skill.name });
  return {
    description:
      'Throw a spear to damage, cripple, and daze your target. At the start of a spear chain or after a finisher, counts as a lead attack and unlocks follow-up attacks.',
    facts: [],
    factSections: [
      { label: 'Attack effects', facts: attack.facts },
      {
        label: 'After a spear finisher',
        description: 'Grants a bonus to subsequent damage from all your skills.',
        facts: [
          skillFact(context, skill.id, 'duration', 'Bonus duration', tooltipSeconds),
          modifierFact(context, 'thief.distracting-throw-finisher-strike', 'amount', 'Strike damage'),
          modifierFact(context, 'thief.distracting-throw-finisher-condition', 'amount', 'Condition damage')
        ]
      }
    ],
    incomplete: attack.incomplete
  };
};

const spearChainTooltip: DescribeSimulationTooltip = (balanceContext, entity) => {
  const selected = balanceContext.catalog.skillsById.get(entity.id)!;
  const stage = spearChainStageForSkill(selected);
  let description =
    stage === 0
      ? 'Lead attack: advances the spear chain to follow-up attacks.'
      : stage === 1
        ? 'Requires a lead attack; advances the spear chain to finishers.'
        : stage === 2
          ? 'Requires a follow-up attack; completes the spear chain and restores lead attacks.'
          : ordinarySkillDescription(selected);
  const facts = [...simulationEffectFacts(selected.effects).facts];

  if (entity.id === ID.FALLING_SPIDER) {
    description +=
      ' Deals more strike damage and applies extra bleeding and poison if the target is immobilized, feared, or taunted when hit.';
    facts.push(
      skillFact(
        balanceContext,
        ID.FALLING_SPIDER,
        'empoweredDamageMultiplier',
        'Strike damage against a controlled target',
        tooltipFactorChange
      ),
      skillFact(balanceContext, ID.FALLING_SPIDER, 'empoweredConditionStacks', 'Additional bleeding and poison stacks')
    );
  } else if (entity.id === ID.UNSUSPECTING_STRIKE)
    description += ' Applies additional bleeding against a target above the supported high-health threshold.';

  return { description, facts };
};

/** Compose core skills and trait-line tooltips from the selected balance data. */
export const thiefCoreTooltips = {
  skillFacts: (_c, entity) => {
    // Stolen skills describe their malice requirement separately. Show the duration for unconditional grants here.
    const stealth = findThiefStealthGrant(entity);
    return [
      ...(stealth && !stealth.commit?.when ? simulationEffectFacts(stealth.effects).facts : []),
      ...(thiefInitiativeCost(entity) > 0
        ? [{ name: 'Initiative cost', detail: tooltipDecimal(thiefInitiativeCost(entity)) }]
        : []),
      ...(typeof entity.resourceGain === 'number' && entity.resourceGain > 0
        ? [{ name: 'Endurance restored', detail: tooltipDecimal(tooltipNumber(entity, 'resourceGain')) }]
        : []),
      ...(entity.flipDuration == null
        ? []
        : [{ name: 'Follow-up window', detail: tooltipSeconds(tooltipNumber(entity, 'flipDuration')) }])
    ];
  },
  skills: {
    [ID.WITHDRAW]: skillTooltip('Roll backward, evade attacks, cleanse conditions, and heal yourself.'),
    [ID.SIGNET_OF_MALICE]: skillTooltip(
      'Your attacks heal you while the signet is ready. Activate it to heal yourself.'
    ),
    [ID.INFILTRATORS_RETURN]: skillTooltip(
      "Return to the starting point of Infiltrator's Strike and consume the follow-up."
    ),
    [ID.SKELK_VENOM]: skillTooltip('Heal yourself and coat your next attacks with a venom that heals on hit.'),
    [ID.DEATHS_ADVANCE]: skillTooltip(
      "Shadowstep forward and gain stealth. This consumes the follow-up from Sniper's Cover."
    ),
    [ID.SNIPERS_COVER]: skillTooltip("Block incoming projectiles and unlock Death's Advance while kneeling."),
    [ID.SHADOW_VEIL]: skillTooltip(
      'Block incoming attacks. Following a spear finisher lets you block additional attacks.'
    ),
    // Read execute tiers from their owning modifiers, including balance patches.
    [ID.HEARTSEEKER]: skillTooltip('Leap at your target, dealing increased damage at low target health.', [
      fromModifier(
        'thief.heartseeker-target-health',
        'belowQuarter',
        'Strike damage below 25% target health; lowest matching tier applies',
        tooltipFactorChange
      ),
      fromModifier(
        'thief.heartseeker-target-health',
        'belowHalf',
        'Strike damage below 50% target health; lowest matching tier applies',
        tooltipFactorChange
      )
    ]),
    [ID.LARCENOUS_STRIKE]: skillTooltip('Strike your target with increased damage.', [
      fromModifier('thief.larcenous-strike', 'factor', 'Strike damage', tooltipFactorChange)
    ]),
    [SHARED_SKILL_IDS.SWAP_WEAPONS]: weaponSwapTooltip,
    [SHARED_SKILL_IDS.DODGE]: dodgeTooltip,
    [ID.STEAL]: stealTooltip,
    [ID.SHADOW_STRIKE]: shadowStrikeTooltip,
    [ID.REPEATER_ID_59526]: skillTooltip(
      'Fire a volley using one Repeater charge granted by Shadow Strike. The charge is consumed on activation, even if the volley is interrupted. Remaining charges retain their original expiry.'
    ),
    ...Object.fromEntries(
      [ID.SOUL_STONE_VENOM, ID.DETONATE_PLASMA, ID.THROW_MAGNETIC_BOMB].map((id) => [id, stolenSkillTooltip])
    ),
    ...Object.fromEntries(
      [
        ID.SNEAK_ATTACK,
        ID.SURPRISE_SHOT,
        ID.HOOK_STRIKE,
        ID.SHADOWSQUALL,
        ID.DEATHS_JUDGMENT,
        ID.BACKSTAB,
        ID.TACTICAL_STRIKE,
        ID.CUNNING_SALVO
      ].map((id) => [id, stealthAttack])
    ),
    [ID.ASHEN_ASSAULT]: stealthAttack,
    ...Object.fromEntries([ID.PREPARE_THOUSAND_NEEDLES, ID.PREPARE_PITFALL].map((id) => [id, prepareTrapTooltip])),
    ...Object.fromEntries([ID.PITFALL, ID.THOUSAND_NEEDLES].map((id) => [id, activateTrapTooltip])),
    ...Object.fromEntries([ID.SPIDER_VENOM, ID.SKALE_VENOM, ID.DEVOURER_VENOM].map((id) => [id, venomTooltip])),
    [ID.ASSASSINS_SIGNET]: assassinsSignetTooltip,
    [ID.THIEVES_GUILD]: thievesGuildTooltip,
    [ID.KNEEL]: kneelTooltip,
    [ID.FREE_ACTION]: freeActionTooltip,
    [ID.DISTRACTING_THROW]: distractingThrowTooltip,
    ...Object.fromEntries(
      [
        ID.ENTANGLING_ASP,
        ID.UNSUSPECTING_STRIKE,
        ID.MANTIS_STING,
        ID.VAMPIRIC_SLASH,
        ID.BARBED_SPEAR,
        ID.SHATTERING_ASSAULT,
        ID.FALLING_SPIDER
      ].map((id) => [id, spearChainTooltip])
    ),
    [ID.UNLOAD]: skillTooltip(
      'Fire the volley. Restore initiative only if the final bullet is reached and the attack is not cancelled.',
      [fromSkill(ID.UNLOAD, 'initiativeRefund', 'Initiative restored after the volley')]
    ),
    [ID.INFILTRATORS_SIGNET]: skillTooltip(
      'Passively regenerates additional initiative while ready. Activation shadowsteps and pauses the passive until recharge completes.'
    ),
    [ID.SIGNET_OF_AGILITY]: skillTooltip(
      "Passively grants precision while ready. Activation restores endurance, capped by the specialization's endurance pool.",
      (context, skill) => [
        { name: 'Passive precision', detail: String(skill.attributeBonuses!.precision) },
        skillFact(context, skill.id, 'enduranceGain', 'Endurance restored on activation')
      ]
    ),
    [ID.HARROWING_STORM]: skillTooltip(
      'Shadowstep and recall live axes, repeating their damage and conditions with two seconds of Torment per axe. Five returning hits immobilize once for 1.5 seconds.'
    ),
    [ID.ORCHESTRATED_ASSAULT]: skillTooltip(
      "Recall live axes with 33% increased strike damage and one second of Weakness per axe. Reapply each axe's conditions. Five returning hits immobilize once for 1.5 seconds."
    ),
    [ID.RECALL_AXES]: skillTooltip(
      "Recall live axes with 33% increased strike damage and one second of Weakness per axe. Reapply each axe's conditions. Five returning hits immobilize once for 1.5 seconds."
    ),
    [ID.SPINNING_AXE]: skillTooltip(
      'Throw an axe. Landed axes remain in the shared ground-axe pool until recalled or expired.'
    ),
    [ID.SPINNING_AXE_ID_71967]: skillTooltip(
      'Throw an axe. Landed axes remain in the shared ground-axe pool until recalled or expired.'
    ),
    [ID.VENOMOUS_VOLLEY]: skillTooltip(
      'Throw a volley of axes. Each landed axe enters the shared ground-axe pool until recalled or expired.'
    )
  },
  traits: {
    ...thiefShadowArtsTooltips,
    ...thiefDeadlyArtsTooltips,
    ...thiefCriticalStrikesTooltips,
    ...thiefTrickeryTooltips,
    ...thiefAcrobaticsTooltips
  }
} satisfies ProfessionTooltips;
