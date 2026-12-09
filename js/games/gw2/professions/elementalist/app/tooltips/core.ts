/** Describe orb bonuses from the selected creation declaration so patches and dual attacks agree with runtime. */
import {
  fromSkill,
  modifierFact,
  simulationEffectFacts,
  skillFact,
  skillTooltip,
  tooltipDecimal,
  tooltipFactorChange,
  tooltipHasTrait,
  tooltipNumber,
  tooltipProfile,
  tooltipSeconds,
  type DescribeSimulationTooltip,
  type ProfessionTooltips
} from '#gw2/app/shared/simulation-tooltip.js';
import { ENDURANCE } from '#gw2/platform/combat/resources/endurance-rules.js';
import { ACTOR, BOON, CONDITION, RECIPIENT } from '#gw2/platform/constants.js';
import { skillActionEffects } from '#gw2/platform/effects/actions.js';
import { attributeBonusNumber } from '#gw2/platform/skills/balance-profiles.js';
import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';
import { elementalistAirTooltips } from '#gw2/professions/elementalist/app/tooltips/air.js';
import { elementalistArcaneTooltips } from '#gw2/professions/elementalist/app/tooltips/arcane.js';
import { elementalistEarthTooltips } from '#gw2/professions/elementalist/app/tooltips/earth.js';
import { elementalistFireTooltips } from '#gw2/professions/elementalist/app/tooltips/fire.js';
import { pistolSkillTooltip } from '#gw2/professions/elementalist/app/tooltips/pistol.js';
import { elementalistWaterTooltips } from '#gw2/professions/elementalist/app/tooltips/water.js';
import { ARCANE_ECHO_REPLACEMENT_RECHARGE_SECONDS } from '#gw2/professions/elementalist/core/mechanics/arcane-echo.js';
import { conjureSkill } from '#gw2/professions/elementalist/core/mechanics/conjures.js';
import {
  EARTH_ELEMENTAL_EVTC_PROFILE as EARTH_ELEMENTAL,
  FIRE_ELEMENTAL_EVTC_PROFILE as FIRE_ELEMENTAL
} from '#gw2/professions/elementalist/core/mechanics/elementals/profiles.js';
import { hammerOrbElements } from '#gw2/professions/elementalist/core/mechanics/hammer-orbs.js';
import { ELEMENTALIST_ETCHING_CHARGES, etchingRoot } from '#gw2/professions/elementalist/core/mechanics/spear.js';
import { ELEMENTALIST_CORE_SKILLS } from '#gw2/professions/elementalist/core/skills/index.js';
import {
  ELEMENTALIST_ATTUNEMENT_SKILL_IDS,
  ELEMENTALIST_SKILL_IDS as ID,
  ELEMENTALIST_TRAIT_IDS as TRAIT
} from '#gw2/professions/elementalist/data/ids.js';
import type { ElementalistSkill } from '#gw2/professions/elementalist/types.js';

/** Explain the relationship declared by the selected skill, including patched bundle names and etching stages. */
const mechanicSkillTooltip: DescribeSimulationTooltip<ElementalistSkill, ElementalistSkill> = (context, skill) => {
  if (skill.conjureWeapon)
    return skillTooltip(
      `Conjure and equip ${skill.conjureWeapon}, replacing your weapon bar. Leave a second weapon available for a later pickup. Dropping the bundle restores your normal skills.`,
      [fromSkill(skill.id, 'duration', 'Ground pickup lifetime', tooltipSeconds)]
    )(context, skill);

  if (skill.type === 'Action' && skill.conjureSourceId != null)
    return skillTooltip(
      `Pick up the available ${conjureSkill(context.catalog, skill)!.conjureWeapon} and replace your weapon bar with its skills.`
    )(context, skill);

  if (skill.transmuteAura)
    return skillTooltip(
      `Consume an active ${skill.transmuteAura} and apply the transmutation effects. Triggers applicable aura-transmutation traits.`
    )(context, skill);

  if (skill.etchingReleases)
    return skillTooltip(
      'Create an etching and unlock its lesser release while the field lasts. Completing other actions, including attunement swaps, upgrades it to the full release. Releasing either version consumes the etching.',
      // The mechanic owns this fixed requirement; it is not selected balance tuning.
      () => [{ name: 'Completed actions to fully charge', detail: String(ELEMENTALIST_ETCHING_CHARGES) }]
    )(context, skill);

  return skillTooltip(
    skill.id === etchingRoot(context.catalog, skill)!.etchingReleases!.lesser
      ? 'Release the partially charged etching and consume it. This release is available only while that etching remains active.'
      : 'Release the fully charged etching and consume it. This release is available only after the required charging actions.'
  )(context, skill);
};

/** Compose core skills and trait-line tooltips from the selected balance data. */
export const elementalistCoreTooltips = {
  skillFacts: (balanceContext, entity, build) => {
    const conjure = entity.type === 'Weapon' ? undefined : conjureSkill(balanceContext.catalog, entity);
    const orbs = hammerOrbElements(entity);

    const arcane =
      entity.skillFamily === 'Arcane' && tooltipHasTrait(balanceContext, build, TRAIT.ARCANE_LIGHTNING)
        ? tooltipProfile(balanceContext, TRAIT.ARCANE_LIGHTNING)
        : undefined;
    const ferocity = arcane?.effects?.find((effect) => effect.type === 'buff' && effect.name === 'Arcane Lightning');

    return [
      // Each signet grants its own aura and each arcane cast grants its matching trait effect.
      ...(entity.skillFamily === 'Signet' && tooltipHasTrait(balanceContext, build, TRAIT.WRITTEN_IN_STONE)
        ? simulationEffectFacts(
            tooltipProfile(balanceContext, TRAIT.WRITTEN_IN_STONE).effects?.filter(
              (effect) => effect.sourceId === entity.id
            ),
            'Written in Stone'
          ).facts
        : []),
      ...(arcane && ferocity
        ? [
            {
              name: 'Ferocity from Arcane Lightning',
              detail:
                '+' +
                tooltipDecimal(attributeBonusNumber(balanceContext.catalog, TRAIT.ARCANE_LIGHTNING, 'ferocity')) +
                ' for ' +
                tooltipSeconds(tooltipNumber(ferocity, 'duration'))
            }
          ]
        : []),
      ...simulationEffectFacts(
        arcane?.effects
          ?.filter((effect) => effect.name === entity.name)
          .map((effect) => ({ ...effect, name: undefined })),
        'Arcane Lightning'
      ).facts,
      ...(orbs ? [skillFact(balanceContext, entity.id, 'orbDuration', 'Refreshed orb duration', tooltipSeconds)] : []),
      ...(entity.resourceGain == null
        ? []
        : [{ name: 'Endurance gained', detail: tooltipDecimal(tooltipNumber(entity, 'resourceGain')) }]),
      // Orb and conjure bonuses belong to their equipped state, including when created by a dual attack or pickup.
      ...(orbs?.includes('Fire')
        ? [
            modifierFact(
              balanceContext,
              'elementalist.hammer-fire-orb-strike',
              'amount',
              'Strike damage while Fire orb is active'
            ),
            modifierFact(
              balanceContext,
              'elementalist.hammer-fire-orb-condition',
              'amount',
              'Condition damage while Fire orb is active'
            )
          ]
        : []),
      ...(orbs?.includes('Air')
        ? [
            modifierFact(
              balanceContext,
              'elementalist.hammer-air-orb',
              'amount',
              'Critical chance while Air orb is active'
            )
          ]
        : []),
      ...(conjure?.conjureWeapon === 'Fiery Greatsword'
        ? [
            skillFact(balanceContext, conjure.id, 'attributeBonuses.power', 'Power while wielded'),
            skillFact(balanceContext, conjure.id, 'attributeBonuses.conditionDamage', 'Condition damage while wielded')
          ]
        : []),
      ...(conjure?.conjureWeapon === 'Lightning Hammer'
        ? [
            skillFact(balanceContext, conjure.id, 'attributeBonuses.precision', 'Precision while wielded'),
            skillFact(balanceContext, conjure.id, 'attributeBonuses.ferocity', 'Ferocity while wielded')
          ]
        : []),
      ...(conjure?.conjureWeapon === 'Frost Bow'
        ? [
            modifierFact(
              balanceContext,
              'elementalist.frost-bow-condition-duration',
              'factor',
              'Condition duration while wielded',
              tooltipFactorChange
            )
          ]
        : [])
    ];
  },
  skills: {
    [SHARED_SKILL_IDS.SWAP_WEAPONS]: skillTooltip(
      'If you are holding a conjured weapon, drop it to return to your equipped weapon skills, even in combat. Otherwise, switch weapon sets outside combat.'
    ),
    [ID.OBSIDIAN_FLESH]: skillTooltip('Cover yourself in stone to prevent incoming damage.'),
    [ID.SWIRLING_WINDS]: skillTooltip('Surround yourself with wind that blocks incoming projectiles.'),
    [ID.CLEANSING_WAVE]: skillTooltip('Send out a wave that heals allies and cleanses conditions.'),
    [ID.GEYSER]: skillTooltip('Create a healing water field at the target location.'),
    [ID.CLEANSING_WAVE_TRAIT]: skillTooltip(
      'Heal nearby allies and cleanse a condition when Evasive Arcana triggers in water.'
    ),
    [ID.WATER_GLOBE]: skillTooltip('Send a healing water field forward.'),
    [ID.GLYPH_OF_ELEMENTAL_POWER_EARTH]: skillTooltip(
      'Grant barrier to nearby allies. All attunements share this recharge.'
    ),
    [ID.GLYPH_OF_ELEMENTAL_POWER_WATER]: skillTooltip(
      'Cleanse conditions from nearby allies. All attunements share this recharge.'
    ),
    [ID.IMMUTABLE_STONE]: skillTooltip(
      'Block the next attack. The barrier and attunement aura require an incoming hit.'
    ),
    // Equipment selects the glyph; the accepted cast owns its elemental payload and recharge.
    [ID.GLYPH_OF_STORMS]: skillTooltip(
      'Create the storm for your primary attunement when the cast begins. Its elemental effects remain fixed for that activation, and all elements share the resulting recharge.'
    ),
    [ID.GLYPH_OF_ELEMENTAL_POWER]: skillTooltip(
      'Cast the Glyph of Elemental Power variant for your primary attunement. Changing attunement changes the next available variant, while all variants share recharge.'
    ),
    [ID.GRAND_FINALE]: skillTooltip(
      "Consume all active hammer orbs and fire one projectile per orb. Each projectile applies its element's effects. Consuming the orbs cancels their pending attacks.",
      () => [{ name: 'Combo finisher', detail: 'Projectile, per consumed orb' }]
    ),
    ...Object.fromEntries(
      [ID.MAGNETIC_AURA, ID.FROST_AURA, ID.SHOCKING_AURA, ID.FIRE_SHIELD].map((id) => [
        id,
        skillTooltip(
          'Gain the listed aura and trigger applicable aura traits. The corresponding transmutation can consume the active aura.'
        )
      ])
    ),
    ...Object.fromEntries(
      Object.values(ELEMENTALIST_ATTUNEMENT_SKILL_IDS).map((id) => [
        id,
        skillTooltip('Change attunement and your available weapon skills, triggering applicable attunement effects.')
      ])
    ),
    ...Object.fromEntries(
      [ID.FLAME_WHEEL, ID.ICY_COIL, ID.CRESCENT_WIND, ID.ROCKY_LOOP].map((id) => [
        id,
        skillTooltip(
          "Create this attunement's hammer orb and refresh all active orb durations. Grand Finale consumes the active orbs and replaces their pending attacks with elemental projectiles."
        )
      ])
    ),
    // Authored relationships select descriptions; the callback reads the selected catalog's metadata and tuning.
    ...Object.fromEntries(
      ELEMENTALIST_CORE_SKILLS.filter(
        (skill) =>
          skill.conjureWeapon ||
          (skill.type === 'Action' && skill.conjureSourceId != null) ||
          skill.transmuteAura ||
          skill.etchingReleases ||
          skill.etchingRootId != null
      ).map((skill) => [skill.id, mechanicSkillTooltip])
    ),
    [SHARED_SKILL_IDS.DODGE]: skillTooltip(
      'Spend endurance to dodge and trigger Evasive Arcana when selected. Incoming attacks are outside combat simulation scope.',
      () => [{ name: 'Endurance spent', detail: String(ENDURANCE.dodgeCost) }]
    ),
    [ID.DROP_BUNDLE]: skillTooltip('Drop the conjured weapon and restore your normal weapon skills.'),
    [ID.ROCK_BARRIER]: skillTooltip(
      'Arm Hurl for the barrier window. Rock Barrier begins recharging when Hurl consumes it or the window expires.',
      [fromSkill(ID.ROCK_BARRIER, 'flipDuration', 'Hurl window', tooltipSeconds)]
    ),
    [ID.HURL]: skillTooltip(
      "Release the stored Rock Barrier as projectiles, consume the follow-up, and begin Rock Barrier's recharge."
    ),
    [ID.SIGNET_OF_RESTORATION]: skillTooltip(
      'Activate your healing signet. Written in Stone grants Frost Aura when the cast completes.'
    ),
    [ID.SIGNET_OF_FIRE]: skillTooltip(
      'Passively gain precision while the signet is ready. Activate to burn your target; the passive is disabled during recharge unless Written in Stone is selected.',
      [fromSkill(ID.SIGNET_OF_FIRE, 'attributeBonuses.precision', 'Passive precision')]
    ),
    [ID.ARCANE_ECHO]: skillTooltip(
      `Arm a window for the next completed weapon skill with a recharge. If its cast begins within the window, reduce its recharge to ${ARCANE_ECHO_REPLACEMENT_RECHARGE_SECONDS} second and add its original recharge to Arcane Echo's base 15-second recharge, before Alacrity. Autoattacks and follow-up skills do not consume the effect; ammunition charges are not replenished.`,
      [fromSkill(ID.ARCANE_ECHO, 'duration', 'Window', tooltipSeconds)]
    ),
    [ID.RIDE_THE_LIGHTNING]: skillTooltip(
      "Strike your target. The simulator applies this skill's hit recharge reduction.",
      [fromSkill(ID.RIDE_THE_LIGHTNING, 'rechargeMultiplier', 'Recharge on hit', tooltipFactorChange)]
    ),
    [ID.FULGOR]: (context, skill) => {
      // Separate direct hits, sustained damage, and empowerment so each rule stays beside its facts.
      const strikes = simulationEffectFacts(skill.effects);
      const debuff = simulationEffectFacts(skillActionEffects(skill).map((effect) => ({ ...effect, name: undefined })));
      return {
        description: 'Strike repeatedly, inflicting Vulnerability and extending a damaging debuff.',
        facts: [],
        factSections: [
          { label: 'Direct hits', facts: strikes.facts },
          {
            label: 'Damage over time',
            description:
              'Each hit adds duration. Recasts extend the debuff without increasing its damage rate or restarting its ticks. Each tick uses your current Power.',
            facts: debuff.facts.map((fact) => ({ ...fact, name: 'Damage per second' }))
          },
          {
            label: 'With Seethe',
            description:
              'Increases debuff damage until the bonus expires or the first hit of your next Fulgor. Direct hits receive no bonus.',
            facts: [skillFact(context, ID.SEETHE, 'nextSkillDamageMultiplier', 'Debuff damage', tooltipFactorChange)]
          }
        ],
        incomplete: strikes.incomplete || debuff.incomplete
      };
    },
    [ID.SEETHE]: skillTooltip(
      "Empower the next non-autoattack spear skill's strike damage, or Fulgor's debuff payouts.",
      [fromSkill(ID.SEETHE, 'nextSkillDamageMultiplier', "Next eligible skill's strike damage", tooltipFactorChange)]
    ),
    [ID.RIPPLE]: skillTooltip('Reduce the recharge of the next eligible non-autoattack spear skill.', [
      fromSkill(ID.RIPPLE, 'nextSkillRechargeMultiplier', "Next eligible skill's recharge", tooltipFactorChange)
    ]),
    [ID.ENERGIZE]: skillTooltip("Make the next non-autoattack spear skill's strikes critically hit."),
    [ID.HARDEN]: skillTooltip('Add a control effect to the first strike of the next non-autoattack spear skill.'),
    [ID.ELEMENTAL_EXPLOSION]: skillTooltip(
      'Consume all stocked elemental bullets and apply the explosion effects. Gain the aura matching your primary attunement.',
      (_balanceContext, skill) =>
        simulationEffectFacts(skillActionEffects(skill), 'primary attunement alternative').facts
    ),
    [ID.RAGING_RICOCHET]: pistolSkillTooltip(
      'Fire a bouncing shot that burns enemies and grants Might. Consume a Fire bullet for extra Might, or create one if none is loaded.',
      (_context, skill) => [{ element: 'Fire', effects: skillActionEffects(skill) }]
    ),
    [ID.SEARING_SALVO]: pistolSkillTooltip(
      'Fire an explosive shot followed by a burning salvo. Consume a Fire bullet to gain Fire Aura, or create one if none is loaded.',
      (_context, skill) => [{ element: 'Fire', effects: skillActionEffects(skill) }]
    ),
    [ID.FROZEN_FUSILLADE]: pistolSkillTooltip(
      'Fire a chilling shot. Consume a Water bullet to add a delayed explosion, or create one if none is loaded.',
      (context, skill) => [
        {
          element: 'Water',
          effects: skillActionEffects(skill),
          facts: [skillFact(context, skill.id, 'detonationDelay', 'Explosion delay', tooltipSeconds)]
        }
      ]
    ),
    [ID.FRIGID_FLURRY]: pistolSkillTooltip(
      'Fire a volley that inflicts Bleeding. Consume a Water bullet to heal yourself, or create one if none is loaded.',
      () => [{ element: 'Water', description: 'Healing is not simulated.' }]
    ),
    [ID.DAZING_DISCHARGE]: pistolSkillTooltip(
      "Daze your target and inflict Vulnerability. Consume an Air bullet to shorten your next pistol skill's recharge, or create one if none is loaded.",
      (context, skill) => [
        {
          element: 'Air',
          facts: [
            skillFact(context, skill.id, 'duration', 'Bonus duration', tooltipSeconds),
            skillFact(context, skill.id, 'nextSkillRechargeMultiplier', 'Next pistol recharge', tooltipFactorChange)
          ]
        }
      ]
    ),
    [ID.SHATTERING_STONE]: pistolSkillTooltip(
      'Fire a shattering shot that inflicts Bleeding. Consume an Earth bullet to make your next attacks inflict extra Bleeding, or create one if none is loaded.',
      (context, skill) => [
        {
          element: 'Earth',
          description: 'Each qualifying hit consumes one charge and applies the Bleeding below.',
          effects: skillActionEffects(skill),
          facts: [
            // Present the charge window as the named buff, with its duration and remaining attacks together.
            {
              ...skillFact(context, skill.id, 'duration', skill.name, tooltipSeconds),
              stacks: tooltipNumber(skill, 'maximumStacks'),
              icon: skill.icon
            }
          ]
        }
      ]
    ),
    [ID.BOULDER_BLAST]: pistolSkillTooltip(
      'Fire a boulder that inflicts Bleeding and immobilizes your target. Consume an Earth bullet to gain barrier, or create one if none is loaded.',
      () => [{ element: 'Earth', description: 'Gain barrier. Barrier is not simulated.' }]
    ),
    [ID.AERIAL_AGILITY]: skillTooltip(
      'Stock an Air bullet without consuming an existing one and unlock the follow-up chain.'
    ),
    [ID.AERIAL_AGILITY_CHAIN]: skillTooltip(
      'Use the Air pistol follow-up. This chain link neither stocks nor consumes a bullet.'
    ),
    [ID.AERIAL_AGILITY_DASH]: skillTooltip(
      'Use the Air pistol dash follow-up. This chain link neither stocks nor consumes a bullet.'
    ),
    [ID.GLYPH_OF_ELEMENTALS]: skillTooltip(
      'Summon a Fire Elemental with its own attributes and autonomous Fireball and Flame Burst attacks. Flame Barrage commands it to interrupt its current attack. The glyph recharges after the elemental expires.',
      [
        fromSkill(ID.GLYPH_OF_ELEMENTALS, 'duration', 'Elemental lifetime', tooltipSeconds),
        fromSkill(ID.GLYPH_OF_ELEMENTALS, 'rechargeAfterExpiry', 'Recharge after expiry', tooltipSeconds)
      ]
    ),
    [ID.GLYPH_OF_ELEMENTALS_EARTH]: skillTooltip(
      'Summon an Earth Elemental with its own attributes and autonomous Punch and Enervating Punch attacks. Stomp commands it to interrupt its current attack. The glyph recharges after the elemental expires.',
      [
        fromSkill(ID.GLYPH_OF_ELEMENTALS_EARTH, 'duration', 'Elemental lifetime', tooltipSeconds),
        fromSkill(ID.GLYPH_OF_ELEMENTALS_EARTH, 'rechargeAfterExpiry', 'Recharge after expiry', tooltipSeconds)
      ]
    ),
    [ID.FLAME_BARRAGE_ELEMENTAL_COMMAND]: skillTooltip(
      "Command the active Fire Elemental to stop its autonomous attack and fire projectiles followed by an explosion. Projectiles inflict Burning. Damage uses the elemental's own attributes.",
      () =>
        simulationEffectFacts([
          {
            type: 'strike',
            coefficient: FIRE_ELEMENTAL.flameBarrage.projectileCoefficient,
            applications: FIRE_ELEMENTAL.flameBarrage.projectileImpacts.length,
            actorType: ACTOR.SUMMON
          },
          { type: 'strike', coefficient: FIRE_ELEMENTAL.flameBarrage.explosionCoefficient, actorType: ACTOR.SUMMON },
          {
            type: 'condition',
            condition: CONDITION.BURNING,
            stacks: FIRE_ELEMENTAL.flameBarrage.burningStacks,
            duration: FIRE_ELEMENTAL.flameBarrage.burningDuration,
            applications: FIRE_ELEMENTAL.flameBarrage.projectileImpacts.length,
            actorType: ACTOR.PLAYER
          }
        ]).facts
    ),
    [ID.STOMP_ELEMENTAL_COMMAND]: skillTooltip(
      'Command the active Earth Elemental to stop its autonomous attack and stomp. It strikes, cripples and immobilizes the target, and grants party protection.',
      () =>
        simulationEffectFacts([
          { type: 'strike', flatDamage: EARTH_ELEMENTAL.stomp.baseDamage, actorType: ACTOR.SUMMON },
          {
            type: 'condition',
            condition: CONDITION.CRIPPLED,
            duration: EARTH_ELEMENTAL.stomp.crippleDuration,
            actorType: ACTOR.PLAYER
          },
          {
            type: 'condition',
            condition: CONDITION.IMMOBILIZED,
            duration: EARTH_ELEMENTAL.stomp.immobilizeDuration,
            actorType: ACTOR.PLAYER
          },
          {
            type: 'boon',
            boon: BOON.PROTECTION,
            duration: EARTH_ELEMENTAL.stomp.protectionDuration,
            actorType: ACTOR.PLAYER,
            audience: { recipients: RECIPIENT.PARTY, maximumRecipients: 5 }
          }
        ]).facts
    )
  },
  traits: {
    ...elementalistWaterTooltips,
    ...elementalistEarthTooltips,
    ...elementalistFireTooltips,
    ...elementalistArcaneTooltips,
    ...elementalistAirTooltips
  }
} satisfies ProfessionTooltips<ElementalistSkill>;
