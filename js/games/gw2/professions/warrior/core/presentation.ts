import { BOON, CONDITION, WEAPON } from '#gw2/platform/constants.js';
import { gw2PrimaryWeapon } from '#gw2/platform/equipment/weapons/loadout.js';
import type {
  ProfessionAttributePreviewContext,
  ProfessionAttributePreviewPreparation
} from '#gw2/platform/profession-presentation/attribute-preview.js';
import { uiSpecialization } from '#gw2/platform/profession-presentation/compose.js';
import type { SkillDamagePreviewPreparation } from '#gw2/platform/profession-presentation/skill-damage.js';
import type {
  PaletteOverride,
  ProfessionEffectPresentation,
  ProfessionPaletteGroup,
  ProfessionResourceView,
  ProfessionStateSnapshotContext,
  RotationStateSnapshotItem
} from '#gw2/platform/profession-presentation/types.js';
import { planningBuffAt, planningBuffStacks } from '#gw2/platform/results/result-queries.js';
import { balanceNumber, balanceProfileNumber, requireBalanceProfile } from '#gw2/platform/skills/balance-profiles.js';
import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';
import { createPreviewControls } from '#gw2/professions/shared/attribute-preview.js';
import { buildAssumptionControls } from '#gw2/professions/shared/build-assumptions.js';
import { selectedTraits } from '#gw2/professions/shared/trait-data.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { WARRIOR_MAXIMUM_ADRENALINE } from '#gw2/professions/warrior/core/mechanics/adrenaline.js';
import { WARRIOR_SKILL_IDS as ID, WARRIOR_TRAIT_IDS as TRAIT } from '#gw2/professions/warrior/data/ids.js';
import type {
  WarriorPlanningState,
  WarriorSkill,
  WarriorUiContext,
  WarriorUiSlice
} from '#gw2/professions/warrior/types.js';

export function warriorUiState(context: Pick<WarriorUiContext, 'professionState'>): Partial<WarriorPlanningState> {
  // Presentation callers supply the flat projection for the inspected rotation point.
  return context.professionState ?? {};
}

/** Simulation time (seconds) of the rotation point being inspected. */
export function warriorSnapshotAt(context: Pick<WarriorUiContext, 'atSeconds'>): number {
  return Math.max(0, context.atSeconds || 0);
}

/** Formats a remaining duration for the active-state bar (e.g. `4.2s`). */
export function formatSecondsRemaining(seconds: number): string {
  return `${Math.max(0, seconds).toFixed(1)}s`;
}

// Resolve a valid primary weapon for either UI set from build and projected
// runtime state, falling back safely when a saved selection is empty.
function selectedPrimaryWeapon(context: WarriorUiContext, weaponSet: 1 | 2): string {
  if (context.build) {
    return weaponSet === 1 ? context.build.weapons?.[0] || '' : context.build.alternateWeapons?.[0] || '';
  }

  return gw2PrimaryWeapon(context.config, weaponSet) || '';
}

/** Select the weapon's F1 for the inspected mode; Bladesworn supplies separate profession actions. */
function weaponSetBurstSkillId(context: WarriorUiContext, weaponSet: 1 | 2): number | undefined {
  const specialization = uiSpecialization(context);

  if (specialization === 'Bladesworn') return undefined;

  // Read weapon ownership from the selected catalog and mode from the inspected rotation point.
  const weapon = selectedPrimaryWeapon(context, weaponSet);
  const primal = specialization === 'Berserker' && warriorUiState(context)[STATE.BERSERK_UNTIL] != null;
  const skill = context.catalog.skills.find(
    (skill: WarriorSkill) =>
      skill.burst &&
      skill.skillWeapon === weapon &&
      (primal ? skill.primalBurst : !skill.specialization && !skill.primalBurst)
  );
  return skill == null ? undefined : Number(skill.id);
}

function warriorProfessionSkillIds(context: WarriorUiContext, professionSkillIds: readonly number[]): number[] {
  const weaponBursts = ([1, 2] as const)
    .map((weaponSet) => weaponSetBurstSkillId(context, weaponSet))
    .filter((skillId): skillId is number => Number.isFinite(skillId));
  return [...new Set([...weaponBursts, ...professionSkillIds])];
}

export function warriorPaletteGroups(
  context: WarriorUiContext,
  professionSkillIds: readonly number[] = []
): ProfessionPaletteGroup[] {
  const skillIds = warriorProfessionSkillIds(context, professionSkillIds);
  return [
    {
      id: 'profession',
      label: 'F',
      skillIds,
      color: '#d79b55',
      // Keep the shared adrenaline meter above the burst skills across Warrior specializations.
      className: 'compact-resource-palette warrior-f-skills',
      resourceAnchor: true
    },
    {
      id: 'warrior-actions',
      label: 'Act',
      skillIds: [SHARED_SKILL_IDS.DODGE, SHARED_SKILL_IDS.SWAP_WEAPONS],
      color: '#e0ad70'
    }
  ];
}

/** Presents projected adrenaline with the slice's starting cap until a runtime cap is available. */
export function warriorAdrenalineResourceViews(
  context: WarriorUiContext,
  startingMaximum = 30
): ProfessionResourceView[] {
  const state = warriorUiState(context);
  const maximum = state[STATE.ADRENALINE]?.maximum ?? startingMaximum;
  return [
    {
      id: 'adrenaline',
      singular: 'adrenaline',
      plural: 'adrenaline',
      maximum,
      value: Number(state[STATE.ADRENALINE]?.value ?? context.initialResource ?? 0),
      startMaximum: maximum,
      canStart: true,
      buildKey: 'initialResource',
      step: 1,
      displayMode: 'bar',
      barSegments: Math.max(1, maximum / 10),
      pipStyle: 'compact-profession-resource-warrior-adrenaline',
      shortLabel: 'Adr',
      statusLabel: 'Current'
    }
  ];
}

/** Resolve trait-gated state displays against the inspected build and patch. */
function hasWarriorTrait(context: ProfessionStateSnapshotContext, traitId: number): boolean {
  return selectedTraits(context.balanceContext.catalog, context.build?.specializations || []).some(
    (trait) => Number(trait.id) === traitId
  );
}

/**
 * Core Warrior buffs active at the inspection point. Read from the same buff
 * timeline as their modifiers so the bar never drifts from the simulation.
 */
function warriorCoreStateSnapshot(
  context: ProfessionStateSnapshotContext<WarriorUiContext['professionState']>
): RotationStateSnapshotItem[] {
  const items: RotationStateSnapshotItem[] = [];
  const balance = context.balanceContext;
  const peakPerformance = planningBuffAt(context.planningState, 'peak-performance');

  if (peakPerformance) {
    // Show the active window here; the trait tooltip owns damage bonus details.
    items.push({
      id: 'peak-performance',
      label: 'Peak Performance',
      value: formatSecondsRemaining(peakPerformance.remaining),
      title: 'Peak Performance active'
    });
  }

  // Martial Cadence builds show the player's actual Stability window at the cursor.
  if (hasWarriorTrait(context, TRAIT.MARTIAL_CADENCE)) {
    const stability = planningBuffAt(context.planningState, BOON.STABILITY);

    if (stability && stability.remaining > 0) {
      items.push({
        id: 'warrior-stability',
        label: 'Stability',
        value: formatSecondsRemaining(stability.remaining),
        title: 'Stability time remaining'
      });
    }
  }

  if (hasWarriorTrait(context, TRAIT.SIGNET_MASTERY)) {
    const profile = requireBalanceProfile(balance.catalog, TRAIT.SIGNET_MASTERY);
    const maximum = balanceProfileNumber(profile, 'maximumStacks');
    const bonus = balanceProfileNumber(profile, 'attributePerStack');
    const stacks = planningBuffStacks(context.planningState, 'signet-mastery');

    if (stacks > 0) {
      items.push({
        id: 'signet-mastery',
        label: 'Signet Mastery',
        value: `${stacks}/${maximum}`,
        title: `Signet Mastery: +${stacks * bonus} ferocity (+${bonus} per stack)`
      });
    }
  }

  // These independent stacking trait buffs are useful across every Warrior
  // specialization, regardless of whether Signet Mastery is selected.
  for (const [id, label, kind, maximum] of [
    ['furious-surge', 'Furious Surge', 'furious-surge', balanceNumber(balance.catalog, TRAIT.FURIOUS, 'maximumStacks')],
    [
      'berserkers-power',
      "Berserker's Power",
      'berserkers-power',
      balanceNumber(balance.catalog, TRAIT.BERSERKERS_POWER, 'maximumStacks')
    ]
  ] as const) {
    const stacks = planningBuffStacks(context.planningState, kind);

    if (stacks > 0) items.push({ id, label, value: `${stacks}/${maximum}`, title: `${label} active stacks` });
  }

  return items;
}

/** Stack displays read the same profile cap as the damage formula. */
function warriorCoreEffectPresentations(): ProfessionEffectPresentation[] {
  return [
    {
      id: 'warrior-berserkers-power',
      kind: 'berserkers-power',
      name: "Berserker's Power"
    }
  ];
}

export const warriorCoreUi: WarriorUiSlice = Object.freeze({
  /** Declare this module's conditional inputs without adding simulation settings. */
  previewControls(context: ProfessionAttributePreviewContext) {
    const preview = createPreviewControls(context);
    // Throw Axe belongs to main-hand Axe; an off-hand Axe must not expose an ineffective health input.
    preview.damageTargetHealth(
      preview.hasId(TRAIT.WARRIORS_CUNNING) ||
        context.weapons[0] === WEAPON.AXE ||
        (context.weapons.includes(WEAPON.GREATSWORD) &&
          !['Berserker', 'Bladesworn'].includes(context.specialization)) ||
        (context.weapons.includes(WEAPON.RIFLE) && !['Berserker', 'Bladesworn'].includes(context.specialization))
    );
    // Expose held combat bonuses to isolated damage calculations.
    preview.boon(BOON.SWIFTNESS, "Warrior's Sprint");
    preview.boon(BOON.STABILITY, 'Stalwart Strength');
    preview.condition(CONDITION.WEAKNESS, 'Cull the Weak');
    preview.condition(CONDITION.CRIPPLED, 'Leg Specialist');

    // Starting adrenaline selects the real burst tier; Bladesworn's charge ladder owns its separate Flow setup.
    if (!['Bladesworn', 'Spellbreaker'].includes(context.specialization))
      preview.add({
        key: 'adrenaline',
        label: 'Starting adrenaline',
        group: 'Mechanic',
        kind: 'special',
        scope: ['damage'],
        max: WARRIOR_MAXIMUM_ADRENALINE,
        initial: Number(context.build.initialResource) || 0,
        description: 'Adrenaline before setup; bursts spend it normally'
      });

    preview.trait('Peak Performance', {
      key: 'peakPerformance',
      kind: 'buff',
      field: 'peak-performance',
      scope: ['damage'],
      description: 'Physical skill bonus active'
    });

    preview.buff('Signet Mastery', 'signetMastery', 'signet-mastery', 'Ferocity', true);
    preview.buff('Furious', 'furious', 'furious-surge', 'Condition Damage', true);
    preview.buff('Burst Precision', 'burstPrecision', 'burst-precision', 'Critical Chance / Ferocity');

    // The existing timed-buff path exposes the selected damage stack without duplicating its multiplier or cap.
    if (preview.has("Berserker's Power"))
      preview.trait("Berserker's Power", {
        key: 'berserkersPower',
        kind: 'buff',
        field: 'berserkers-power',
        scope: ['damage'],
        description: 'Burst-earned strike damage',
        max: preview.maximumStacks("Berserker's Power")
      });

    if (preview.has('Unsuspecting Foe'))
      preview.add({
        key: 'defiant',
        label: 'Defiant target',
        group: 'Trait conditionals',
        kind: 'special',
        initial: 1,
        description: 'Defiant-target critical bonuses'
      });

    preview.condition(CONDITION.BLEEDING, 'Deep Strikes');
    preview.passives(ID.SIGNET_OF_MIGHT);

    // The active Precision/Ferocity window replaces the ready-state Precision passive.
    if (preview.skills.has(ID.SIGNET_OF_FURY))
      preview.add({
        key: 'signetOfFury',
        label: 'Signet of Fury',
        group: 'Other buffs',
        kind: 'special',
        scope: ['attributes', 'damage'],
        options: ['off', 'passive', 'active'],
        optionLabels: { off: 'Off', passive: 'Passive', active: 'Active' },
        initial: 'passive',
        description: 'Passive Precision, active Precision and Ferocity, or neither'
      });

    return preview.controls;
  },

  /** Seed the native adrenaline owner without editing the build. */
  prepareSkillDamagePreview: ({ values }: SkillDamagePreviewPreparation) =>
    values.adrenaline == null ? {} : { initialResource: Number(values.adrenaline) },
  /** Reconcile the equipped passive with the selected signet state in the isolated attribute query. */
  prepareAttributePreview(context: ProfessionAttributePreviewPreparation) {
    if ('signetOfFury' in context.values && context.values.signetOfFury !== 'passive')
      context.setSkillOnCooldown(ID.SIGNET_OF_FURY);

    if (context.values.signetOfFury === 'active') context.addBuff('signet-of-fury-active', 1, 'Signet of Fury');
  },

  // Burst tiles are authored for a specific weapon set; inactive-set insertion needs an explicit swap.
  paletteOverride: (context, skill) => {
    if ((context.specialization || 'Core') === 'Core') return warriorBurstPaletteOverride(context, skill);
  },
  assumptionControls: buildAssumptionControls(),
  effectPresentations: warriorCoreEffectPresentations,
  rotationStateSnapshot: warriorCoreStateSnapshot,
  paletteGroups: (context) => (uiSpecialization(context) === 'Core' ? warriorPaletteGroups(context) : []),
  resourceViews: (context) => (uiSpecialization(context) === 'Core' ? warriorAdrenalineResourceViews(context) : [])
});

/** Restricts a weapon burst to the weapon set that supplied it. */
export function warriorBurstPaletteOverride(context: WarriorUiContext, skill: WarriorSkill): PaletteOverride {
  const activeWeaponSet = Number(context.activeWeaponSet) === 2 ? 2 : 1;
  const activeBurstSkillId = weaponSetBurstSkillId(context, activeWeaponSet);
  const weaponSetBurstIds = ([1, 2] as const).map((weaponSet) => weaponSetBurstSkillId(context, weaponSet));

  if (weaponSetBurstIds.includes(Number(skill.id)) && activeBurstSkillId !== Number(skill.id)) {
    const requiredWeaponSet = weaponSetBurstIds.indexOf(Number(skill.id)) + 1;
    return {
      available: false,
      message: `Switch to weapon set ${requiredWeaponSet}`
    };
  }

  return {};
}
