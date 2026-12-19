import {
  simulationEffectFacts,
  skillFact,
  skillTooltip,
  tooltipFactorChange,
  tooltipNumber,
  tooltipSeconds,
  type DescribeSimulationTooltip,
  type ProfessionTooltips
} from '#gw2/app/shared/simulation-tooltip.js';
import { ENDURANCE } from '#gw2/platform/combat/resources/endurance-rules.js';
import { CONDITION, CONTROL } from '#gw2/platform/constants.js';
import { requireSkillAction } from '#gw2/platform/effects/actions.js';
import { requireSkill } from '#gw2/platform/skills/balance-profiles.js';
import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';
import type { Skill } from '#gw2/platform/skills/types.js';
import { engineerAlchemyTooltips } from '#gw2/professions/engineer/app/tooltips/alchemy.js';
import { engineerExplosivesTooltips } from '#gw2/professions/engineer/app/tooltips/explosives.js';
import { engineerFirearmsTooltips } from '#gw2/professions/engineer/app/tooltips/firearms.js';
import { engineerInventionsTooltips } from '#gw2/professions/engineer/app/tooltips/inventions.js';
import { armFlipTooltip, gleamSaberTooltip } from '#gw2/professions/engineer/app/tooltips/shared.js';
import { engineerToolsTooltips } from '#gw2/professions/engineer/app/tooltips/tools.js';
import { ENGINEER_SKILL_IDS as ID } from '#gw2/professions/engineer/data/ids.js';

const kitEquipTooltip: DescribeSimulationTooltip = skillTooltip(
  'Equip this kit, replacing the weapon bar. Kit transitions trigger supported swap and kit-equip traits.'
);

const kitStowTooltip: DescribeSimulationTooltip = skillTooltip(
  'Stow the active kit and return to the equipped weapon bar. Supported bar-swap effects apply.'
);

const consumeFlipTooltip: DescribeSimulationTooltip = skillTooltip(
  'Use and consume the follow-up unlocked by its parent skill.'
);

const mineFieldTooltip: DescribeSimulationTooltip = skillTooltip(
  'Place mines that detonate together. When cast before an explicit combat start, detonation waits for combat. Detonation counts as a second tool-belt activation for supported traits.'
);

const dodgeTooltip: DescribeSimulationTooltip = skillTooltip(
  'Spend endurance to dodge and refresh Explosive Entrance. Power Wrench reduces elite-skill cooldowns. Adrenal Implant reduces toolbelt cooldowns. Thermal Release Valve triggers Vent Exhaust while in Photon Forge.',
  (balanceContext) => [
    { name: 'Endurance cost', detail: String(ENDURANCE.dodgeCost) },
    ...simulationEffectFacts(
      balanceContext.catalog.skillsById.get(ID.VENT_EXHAUST)?.effects,
      'requires Thermal Release Valve and active Photon Forge'
    ).facts
  ]
);

// Focused templates are selected at impact, so presentation lists both branches explicitly.
const conduitSurgeTooltip: DescribeSimulationTooltip = (context) => ({
  description:
    'Strike and burn the target. Gain Focused for later spear attacks. Refreshing Focused never shortens its remaining duration.',
  facts: [
    ...simulationEffectFacts(requireSkillAction(requireSkill(context.catalog, ID.CONDUIT_SURGE), 'payload').effects)
      .facts,
    skillFact(context, ID.CONDUIT_SURGE, 'duration', 'Focused duration', tooltipSeconds)
  ]
});

/** Each tab describes one target state. Keep charge scaling beside the condition it changes. */
function spearTargetTabs(skill: Skill) {
  const { effects } = requireSkillAction(skill, 'payload');
  return [false, true].map((focused) => ({
    label: focused ? 'Focused' : 'Unfocused',
    facts: effects
      .filter((effect) => effect.name?.startsWith('Focused ') === focused)
      .flatMap((effect) => {
        const { facts } = simulationEffectFacts([{ ...effect, name: undefined }]);

        if (skill.id !== ID.ELECTRIC_ARTILLERY || effect.type !== 'condition') return facts;

        if (effect.condition === CONDITION.BURNING) {
          const bonus = tooltipNumber(skill, focused ? 'focusedBurningDurationPerCharge' : 'burningDurationPerCharge');
          return facts.map((fact) => ({ ...fact, detail: `${fact.detail} + ${tooltipSeconds(bonus)} per charge` }));
        }

        if (effect.condition === CONDITION.VULNERABILITY) {
          const cost = tooltipNumber(skill, focused ? 'focusedChargesPerVulnerability' : 'chargesPerVulnerability');
          const group = cost === 1 ? 'charge' : `${cost} charges`;
          return facts.map(({ stacks, ...fact }) => ({
            ...fact,
            detail: `${stacks} ${stacks === 1 ? 'stack' : 'stacks'} per ${group} · ${fact.detail} fixed`
          }));
        }

        return facts;
      })
  }));
}

const lightningRodTooltip: DescribeSimulationTooltip = (context) => ({
  wikiPage: 'Lightning Rod (engineer spear skill)',
  description: 'Each pulse strikes nearby foes and applies vulnerability. Each hit charges Electric Artillery.',
  facts: [
    skillFact(context, ID.LIGHTNING_ROD, 'duration', 'Electric Artillery ready after', tooltipSeconds),
    skillFact(context, ID.LIGHTNING_ROD, 'flipDuration', 'Firing window', tooltipSeconds)
  ],
  factTabs: spearTargetTabs(requireSkill(context.catalog, ID.LIGHTNING_ROD))
});

const electricArtilleryTooltip: DescribeSimulationTooltip = (context) => ({
  description:
    'Hurl the rod, spending all charges on release. The shot checks whether the target is Focused on impact.',
  facts: [skillFact(context, ID.ELECTRIC_ARTILLERY, 'maximumStacks', 'Maximum charges')],
  factTabs: spearTargetTabs(requireSkill(context.catalog, ID.ELECTRIC_ARTILLERY))
});

const roilingSkiesTooltip: DescribeSimulationTooltip = skillTooltip(
  'Strike and cripple the target. Also stun it, or launch it instead while Focused.',
  () =>
    simulationEffectFacts([{ type: 'control', controlKind: CONTROL.STUN }], 'replaced by launch while Focused').facts
);

const devastatorTooltip: DescribeSimulationTooltip = skillTooltip(
  'Strike and burn the target. If Focused is still active when the full cast ends, trigger Focused Devastation after a delay.',
  (balanceContext) =>
    simulationEffectFacts(
      balanceContext.catalog.skillsById.get(ID.FOCUSED_DEVASTATION)!.effects,
      'additional follow-up while Focused'
    ).facts
);

/** Compose core skills and trait-line tooltips from the selected balance data. */
export const engineerCoreTooltips = {
  skills: {
    [ID.SUPER_ELIXIR]: skillTooltip('Fire a healing orb that leaves a field of healing vapors.'),
    [ID.SUPER_ELIXIR_CHAIN_SKILL]: skillTooltip('Burst the orb to heal nearby allies and leave healing vapors.'),
    [ID.MAGNETIC_AURA_TRAIT_SKILL]: skillTooltip('Reflect incoming projectiles with a magnetic aura.'),
    [ID.A_E_D]: skillTooltip('Arm a delayed heal. Taking lethal damage would trigger the heal early.'),
    [ID.MED_PACK_DROP]: skillTooltip('Drop med packs for allies to pick up.'),
    [ID.BANDAGE_SELF]: skillTooltip('Bandage your wounds to heal yourself.'),
    [ID.ELIXIR_SHELL]: skillTooltip('Fire a healing shell into the target area.'),
    [ID.OVERCHARGE_SUPPLY_CRATE]: skillTooltip('Overcharge the turrets deployed by Supply Crate.'),
    [ID.MED_BLASTER]: skillTooltip('Pulse healing energy toward allies. Allies with more boons receive more healing.'),
    [ID.CLEANSING_FIELD]: skillTooltip('Create a field that cleanses conditions from allies with each pulse.'),
    [ID.VITAL_BURST]: skillTooltip('Release healing vapors around you.'),
    // Describe the physical swap input, which first leaves an active kit.
    [SHARED_SKILL_IDS.SWAP_WEAPONS]: skillTooltip(
      'Stow an active kit, or swap equipped weapon sets before combat begins.'
    ),
    ...Object.fromEntries(
      [ID.BOMB_KIT, ID.ELITE_MORTAR_KIT, ID.ELIXIR_GUN, ID.FLAMETHROWER, ID.GRENADE_KIT, ID.MED_KIT].map((id) => [
        id,
        kitEquipTooltip
      ])
    ),
    ...Object.fromEntries(
      [
        ID.STOW_BOMB_KIT,
        ID.STOW_ELITE_MORTAR_KIT,
        ID.STOW_ELIXIR_GUN,
        ID.STOW_FLAMETHROWER,
        ID.STOW_GRENADE_KIT,
        ID.STOW_MED_KIT
      ].map((id) => [id, kitStowTooltip])
    ),
    ...Object.fromEntries([ID.THROW_MINE, ID.MAGNETIC_SHIELD, ID.STATIC_SHIELD].map((id) => [id, armFlipTooltip])),
    ...Object.fromEntries([ID.THROW_SHIELD, ID.MAGNETIC_INVERSION].map((id) => [id, consumeFlipTooltip])),
    [ID.MINE_FIELD]: mineFieldTooltip,
    // The modifier reference uses the proc's skill card, so expose its selected critical multiplier here too.
    [ID.STATIC_DISCHARGE_TRAIT_SKILL]: skillTooltip(
      'Completing a toolbelt skill triggers an extra strike. Its critical damage bonus applies separately from strike damage bonuses.',
      (context) => [
        skillFact(
          context,
          ID.STATIC_DISCHARGE_TRAIT_SKILL,
          'criticalDamage',
          'Critical damage amplification',
          tooltipFactorChange
        )
      ]
    ),
    [ID.GLEAM_SABER_NON_HOLOSMITH]: gleamSaberTooltip,
    [SHARED_SKILL_IDS.DODGE]: dodgeTooltip,
    [ID.CONDUIT_SURGE]: conduitSurgeTooltip,
    [ID.LIGHTNING_ROD]: lightningRodTooltip,
    [ID.ELECTRIC_ARTILLERY]: electricArtilleryTooltip,
    [ID.ROILING_SKIES]: roilingSkiesTooltip,
    [ID.DEVASTATOR]: devastatorTooltip,
    [ID.AIR_BLAST]: (balanceContext, entity) => {
      const effects = balanceContext.catalog.skillsById.get(entity.id)!.effects!;
      const burning = effects.find((effect) => effect.type === 'custom')?.event;
      return {
        description: 'Knock back the target. Apply burning only if it is already burning when the blast arrives.',
        facts: [
          ...simulationEffectFacts(effects.filter((effect) => effect.type !== 'custom')).facts,
          ...simulationEffectFacts(
            burning
              ? [
                  {
                    type: 'condition',
                    condition: String(burning.condition),
                    stacks: tooltipNumber(burning, 'stacks'),
                    duration: tooltipNumber(burning, 'duration')
                  }
                ]
              : [],
            'requires burning at impact'
          ).facts
        ]
      };
    },
    [ID.HEALING_TURRET]: skillTooltip(
      "Place the turret and automatically trigger Cleansing Burst after placement. Detonate becomes available after a brief lockout; leaving it unused eventually replaces it with Cleansing Burst. The turret's recharge begins when detonated.",
      (balanceContext) =>
        simulationEffectFacts(
          balanceContext.catalog.skillsById
            .get(ID.CLEANSING_BURST)!
            .effects?.filter((effect) => effect.type === 'boon' || effect.type === 'buff'),
          'automatic Cleansing Burst'
        ).facts
    ),
    [ID.CLEANSING_BURST]: skillTooltip(
      "Trigger the turret's burst and water field. Make Detonate available again and restart the delay until the next Cleansing Burst."
    ),
    [ID.DETONATE_HEALING_TURRET]: skillTooltip(
      "Detonate the turret, end its overcharge cycle, and start Healing Turret's recharge."
    ),
    [ID.DETONATE]: skillTooltip(
      'Detonate and consume the armed mine. Gadgeteer adds another copy of its strike, with a separate combo attempt.',
      (_c, selected) =>
        simulationEffectFacts(
          selected.effects?.filter((effect) => effect.type === 'strike'),
          'additional mine with Gadgeteer'
        ).facts
    )
  },
  traits: {
    ...engineerExplosivesTooltips,
    ...engineerToolsTooltips,
    ...engineerAlchemyTooltips,
    ...engineerFirearmsTooltips,
    ...engineerInventionsTooltips
  }
} satisfies ProfessionTooltips;
