/**
 * Projects Core Elementalist state into build and rotation views. Supplies the attunement and weapon-resource
 * palette, visible and castable skill variants, event-log rows, and the timeline's attunement lane.
 * Reads simulation state without changing it. `updatePaletteControl` edits the build's starting stock.
 */
import { selectedSkillIdSet } from '#gw2/platform/builds/selected-skills.js';
import { buffDeadlineActive } from '#gw2/platform/combat/buff-expiry.js';
import { AURA, CONDITION, WEAPON } from '#gw2/platform/constants.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';
import { readProfessionCoreState } from '#gw2/platform/profession-definition/state.js';
import type {
  ProfessionAttributePreviewContext,
  ProfessionAttributePreviewPreparation
} from '#gw2/platform/profession-presentation/attribute-preview.js';
import type {
  SkillDamagePreviewPreparation,
  SkillDamageState
} from '#gw2/platform/profession-presentation/skill-damage.js';
import type {
  ProfessionEventLogDescriptor,
  ProfessionPaletteGroup,
  ProfessionStateSnapshotContext,
  RotationStateSnapshotItem
} from '#gw2/platform/profession-presentation/types.js';
import { planningBuffAt } from '#gw2/platform/results/result-queries.js';
import { requireSkill } from '#gw2/platform/skills/balance-profiles.js';
import { displayedSkill, resolveSkillSelector } from '#gw2/platform/skills/selectors.js';
import type { CanonicalCatalog, Skill } from '#gw2/platform/skills/types.js';
import { ELEMENTALIST_ASSUMPTION_CONTROLS } from '#gw2/professions/elementalist/build/assumptions.js';
import { conjureSkill, heldConjure } from '#gw2/professions/elementalist/core/mechanics/conjures.js';
import { elementalistEtchingSkillVisible } from '#gw2/professions/elementalist/core/mechanics/spear.js';
import type { ElementalistCoreState } from '#gw2/professions/elementalist/core/state.js';
import {
  ELEMENTALIST_ATTUNEMENTS,
  isElementalistAttunement,
  type ElementalistAttunement
} from '#gw2/professions/elementalist/core/state.js';
import { elementalistWeaponGroups } from '#gw2/professions/elementalist/core/weapon-groups.js';
import {
  ELEMENTALIST_ATTUNEMENT_SKILL_IDS,
  ELEMENTALIST_SKILL_IDS as ID,
  ELEMENTALIST_TRAIT_IDS as TRAIT
} from '#gw2/professions/elementalist/data/ids.js';
import { elementalistAttunementResourceAnchor } from '#gw2/professions/elementalist/family-presentation.js';
import type {
  ElementalistPistolBullets,
  ElementalistPlanningState,
  ElementalistSkill,
  ElementalistUiContext,
  ElementalistUiSlice
} from '#gw2/professions/elementalist/types.js';
import { createPreviewControls } from '#gw2/professions/shared/attribute-preview.js';
import { buildAssumptionControls } from '#gw2/professions/shared/build-assumptions.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';

const ATTUNEMENT_COLORS: Readonly<Record<ElementalistAttunement, string>> = Object.freeze({
  Fire: '#d94c35',
  Water: '#368bc9',
  Air: '#9b65c7',
  Earth: '#a7783f'
});

const ATTRIBUTE_PREVIEW_CONJURES = new Map([
  ['Fiery Greatsword', ID.CONJURE_FIERY_GREATSWORD],
  ['Lightning Hammer', ID.CONJURE_LIGHTNING_HAMMER],
  ['Frost Bow', ID.CONJURE_FROST_BOW]
]);

const PISTOL_BULLET_CONTROL_PREFIX = 'elementalist-pistol-bullet:';
const PISTOL_BULLETS = Object.freeze([
  { element: 'Fire', label: 'Fire Bullet', skillId: ID.SCORCHING_SHOT },
  { element: 'Water', label: 'Ice Bullet', skillId: ID.SOOTHING_SPLASH },
  { element: 'Air', label: 'Air Bullet', skillId: ID.ELECTRIC_EXPOSURE },
  { element: 'Earth', label: 'Earth Bullet', skillId: ID.PIERCING_PEBBLE }
] as const);

// Palettes read the flat projection for either the insertion point or the completed run.
export function elementalistUiState(
  context: Pick<ElementalistUiContext, 'professionState'>
): Partial<ElementalistPlanningState> {
  return context.professionState ?? {};
}

function pistolBulletRecord(value: unknown): ElementalistPistolBullets | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

// Bullets the build starts with, as opposed to what is stocked right now.
function configuredPistolBullets(context: ElementalistUiContext): ElementalistPistolBullets {
  const build = context.build;
  return pistolBulletRecord(build?.pistolBullets) || {};
}

// Prefer live simulation stock; before a run there is only the build's setting.
function displayedPistolBullets(context: ElementalistUiContext): ElementalistPistolBullets {
  return pistolBulletRecord(elementalistUiState(context)[STATE.PISTOL_BULLETS]) || configuredPistolBullets(context);
}

function elementalistPistolEquipped(context: ElementalistUiContext): boolean {
  const build = context.build;
  // Preview the live equipment set when available, otherwise the build's chosen starting set.
  const weaponSet = context.activeWeaponSet || build?.startingWeaponSet || 1;
  const weapons = weaponSet === 2 ? build?.alternateWeapons : build?.weapons;
  return Array.isArray(weapons) && weapons.includes(WEAPON.PISTOL);
}

// Render the four bullets as toggle controls: `active` shows the current stock,
// `pressed` the starting stock the user can click to change.
function pistolBulletPaletteGroup(
  catalog: Readonly<CanonicalCatalog<ElementalistSkill>>,
  context: ElementalistUiContext
): ProfessionPaletteGroup | null {
  if (!elementalistPistolEquipped(context)) return null;

  const state = elementalistUiState(context);
  const configured = configuredPistolBullets(context);
  const live = pistolBulletRecord(state[STATE.PISTOL_BULLETS]);
  const displayed = live || configured;
  const activeAttunements = new Set([state[STATE.PRIMARY_ATTUNEMENT]].filter(Boolean).map(String));
  return {
    id: 'elementalist-pistol-bullets',
    label: 'Bullet',
    skillIds: [],
    color: '#ddbb88',
    className: 'elementalist-pistol-bullets',
    // Keep the stock controls after the complete attunement bank so they do
    // not split the active weapon's elemental rows.
    placement: 'active-weapon',
    weaponRowLabel: 'Earth',
    controls: PISTOL_BULLETS.map(({ element, label, skillId }) => {
      const currentStocked = Boolean(displayed[element]);
      const startsStocked = Boolean(configured[element]);
      const offAttunement = Boolean(live) && !activeAttunements.has(element);
      return {
        id: `${PISTOL_BULLET_CONTROL_PREFIX}${element}`,
        label,
        icon: catalog.skillsById.get(skillId)?.icon,
        title: `${label}: ${currentStocked ? 'currently stocked' : 'not currently stocked'}; starts ${startsStocked ? 'stocked' : 'not stocked'}. Click to toggle starting stock.`,
        color: ATTUNEMENT_COLORS[element],
        className: 'pistol-bullet',
        active: currentStocked,
        pressed: startsStocked,
        muted: offAttunement,
        badge: startsStocked ? 'S' : ''
      };
    })
  };
}

// Rewrite the weapon rows the palette shows so state-driven slot replacements
// are visible: the live etching stage in spear slot 5, and Elemental Explosion
// standing in for the current attunement's pistol autoattack once all four
// bullets are stocked.
function paletteWeaponSkills(
  catalog: Readonly<CanonicalCatalog<ElementalistSkill>>,
  context: ElementalistUiContext,
  skills: readonly Skill[]
): Skill[] {
  const state = elementalistUiState(context);
  // Each spear etching occupies slot 5 throughout its lesser/full progression;
  // expose only the stage represented by the live etching state.
  const projectedSkills = skills.filter((skill) =>
    elementalistEtchingSkillVisible(catalog, skill, state[STATE.ETCHINGS])
  );

  if (!elementalistPistolEquipped(context)) return projectedSkills;

  const explosion =
    projectedSkills.find((skill) => skill.id === ID.ELEMENTAL_EXPLOSION) ||
    catalog.skillsById.get(ID.ELEMENTAL_EXPLOSION);
  const ordinarySkills = projectedSkills.filter((skill) => skill.id !== ID.ELEMENTAL_EXPLOSION);

  if (!explosion || !ELEMENTALIST_ATTUNEMENTS.every((element) => displayedPistolBullets(context)[element])) {
    return ordinarySkills;
  }

  const primaryAttunement = state[STATE.PRIMARY_ATTUNEMENT] || context.build?.startAttunement || 'Fire';
  let replaced = false;
  return ordinarySkills.map((skill: ElementalistSkill) => {
    const replacesActiveAutoattack =
      !replaced &&
      skill.weapon === WEAPON.PISTOL &&
      skill.slot === 'Weapon_1' &&
      (skill.attunement || '') === primaryAttunement;

    if (!replacesActiveAutoattack) return skill;

    replaced = true;
    return { ...explosion, attunement: skill.attunement };
  });
}

// Handles clicks on the bullet toggles by flipping the build's starting stock.
function updatePaletteControl(context: ElementalistUiContext, controlId: string): boolean {
  if (!controlId.startsWith(PISTOL_BULLET_CONTROL_PREFIX)) return false;

  const element = controlId.slice(PISTOL_BULLET_CONTROL_PREFIX.length) as ElementalistAttunement;

  if (!ELEMENTALIST_ATTUNEMENTS.includes(element)) {
    return false;
  }

  const build = context.build;

  if (!build) return false;

  const configured = configuredPistolBullets(context);
  // Complete sparse preview input before storing an edit so the build keeps all four canonical flags.
  build.pistolBullets = {
    Fire: Boolean(configured.Fire),
    Water: Boolean(configured.Water),
    Air: Boolean(configured.Air),
    Earth: Boolean(configured.Earth),
    [element]: !Boolean(configured[element])
  };
  return true;
}

// Build the shared palette in mechanic order, including only stateful weapon
// groups that are meaningful for the current build and attunement.
function elementalistPaletteGroups(
  catalog: Readonly<CanonicalCatalog<ElementalistSkill>>,
  context: ElementalistUiContext
): ProfessionPaletteGroup[] {
  const state = elementalistUiState(context);
  const groups: ProfessionPaletteGroup[] = [
    {
      id: 'elementalist-attunements',
      label: 'Attune',
      skillIds: [],
      skillEntries: ELEMENTALIST_ATTUNEMENTS.map((attunement) => ({
        skillId: ELEMENTALIST_ATTUNEMENT_SKILL_IDS[attunement],
        variantBadge: attunement[0]
      })),
      color: '#c85142',
      className: 'elementalist-attunement-palette',
      includeActionSkills: true,
      resourceAnchor: elementalistAttunementResourceAnchor(context)
    }
  ];
  const conjureEquipped = state[STATE.CONJURE_EQUIPPED] || '';
  const selectedSkillIds = selectedSkillIdSet(context.build?.selectedSkillIds || context.config?.selectedSkillIds);
  // Selected conjures keep a stable bar below utilities even when their bundle is not currently wielded.
  const conjures = new Set(
    catalog.skills
      .filter((skill) => skill.conjureWeapon && selectedSkillIds.has(skill.id))
      .map((skill) => skill.conjureWeapon!)
  );

  if (conjureEquipped) conjures.add(conjureEquipped);

  for (const weapon of conjures) {
    groups.push({
      id: `elementalist-conjure-weapon-${weapon.toLowerCase().replaceAll(' ', '-')}`,
      label: weapon === 'Lightning Hammer' ? 'LH' : weapon === 'Fiery Greatsword' ? 'FGS' : weapon,
      placement: 'utility',
      skillIds: catalog.skills
        .filter((skill) => skill.type === 'Weapon' && conjureSkill(catalog, skill)?.conjureWeapon === weapon)
        // Conjure bars follow weapon slots, independent of catalog order.
        .sort((left, right) => String(left.slot).localeCompare(String(right.slot)))
        .map((skill) => skill.id),
      // Like Engineer kit stows, each conjure bar ends with its own Drop Bundle tile; the
      // entry's bundle tag lets the palette enable only the copy for the wielded conjure.
      skillEntries: [{ skillId: ID.DROP_BUNDLE, skillWeapon: weapon }],
      includeActionSkills: true,
      color: '#d4a43f'
    });
  }

  const pistolBullets = pistolBulletPaletteGroup(catalog, context);

  if (pistolBullets) groups.push(pistolBullets);

  return groups;
}

// Keep pickups only while their ground copy exists. Drop Bundle normally renders in its conjure
// row, so this gate only keeps it out of the action row when no conjure bar is shown.
function paletteActionSkills(
  catalog: Readonly<CanonicalCatalog<ElementalistSkill>>,
  context: ElementalistUiContext,
  skills: readonly ElementalistSkill[]
): Skill[] {
  const state = elementalistUiState(context);
  const now = context.time || 0;
  return skills.filter((skill) => {
    if (Number(skill.id) === ID.DROP_BUNDLE) return Boolean(state[STATE.CONJURE_EQUIPPED]);

    const pickupWeapon =
      skill.type === 'Action' && skill.conjureSourceId != null
        ? conjureSkill(catalog, skill)!.conjureWeapon
        : undefined;
    return !pickupWeapon || (state[STATE.CONJURE_PICKUPS]?.[pickupWeapon] ?? 0) > now;
  });
}

// Live attunement when a run exists, otherwise the build's configured start.
function currentAttunement(context: ElementalistUiContext): ElementalistAttunement {
  const build = context.build;
  const value = elementalistUiState(context)[STATE.PRIMARY_ATTUNEMENT] || build?.startAttunement || 'Fire';
  return ELEMENTALIST_ATTUNEMENTS.includes(value as ElementalistAttunement)
    ? (value as ElementalistAttunement)
    : 'Fire';
}

// Convert Elementalist-specific state events into compact log rows while letting
// shared events fall through to the default renderer.
function eventLogRow(
  _context: ElementalistUiContext,
  event: SimulationEvent
): ProfessionEventLogDescriptor | null | undefined {
  if (event.type === 'elementalist.conjure') {
    return {
      type: event.type,
      description: event.conjureEquipped ? `Equipped ${String(event.conjureEquipped)}` : 'Dropped conjured weapon',
      className: 'resource',
      order: 20
    };
  }

  if (event.type === 'elementalist.attunement') {
    if (event.fromSecondaryAttunement) return undefined;

    return {
      type: event.type,
      description: `${String(event.from)} → ${String(event.to)}`,
      className: 'resource',
      order: 20
    };
  }

  // Show shared copies on the original grant so the log never suggests a second personal aura.
  if (
    event.type === 'buff' &&
    event.resolvedAudience?.includesSelf === false &&
    Object.values(AURA).some((aura) => aura.toLowerCase() === event.kind)
  )
    return null;

  if (event.type === 'aura') {
    // A summoned elemental can receive a spare slot even in a solo run.
    const players = event.resolvedAudience?.alliedPlayerCount ?? 0;
    const recipients = [];

    if (players) recipients.push(`${players} allied ${players === 1 ? 'player' : 'players'}`);

    if (event.resolvedAudience?.includesSummons) recipients.push('your elemental');

    const source = event.skillName && event.skillName !== event.aura ? ` from ${event.skillName}` : '';
    const shared = recipients.length ? ` shared with ${recipients.join(' and ')}` : '';
    return { type: event.type, description: `${String(event.aura)}${source}${shared}`, className: 'buff', order: 25 };
  }

  if (
    event.type === 'combo_field' ||
    event.type === 'combo' ||
    event.type === 'elementalist.fresh-air' ||
    event.type === 'elementalist.evasive-arcana' ||
    event.type === 'elementalist.attunement-enter'
  ) {
    return null;
  }

  return undefined;
}

// Label the timeline's weapon lane with the attunement it switches into.
function timelineWeaponLineTransition(context: ElementalistUiContext): string | undefined {
  if (context.initial === true) {
    return currentAttunement(context);
  }

  const skill = context.skill;
  const target = skill ? skill.name.replace(/ Attunement$/, '') : '';

  if (skill?.skillFamily !== 'Attunement' || !ELEMENTALIST_ATTUNEMENTS.includes(target as ElementalistAttunement)) {
    return undefined;
  }

  return target;
}

// Show Fresh Air's ferocity window across specializations alongside hammer orb state.
function rotationStateSnapshot(
  context: ProfessionStateSnapshotContext<ElementalistUiContext['professionState']>
): RotationStateSnapshotItem[] {
  const state = elementalistUiState(context);
  const freshAir = planningBuffAt(context.planningState, 'fresh-air');
  const orbs = Object.entries(state[STATE.HAMMER_ORBS] || {})
    .filter(([, expiresAt]) => (expiresAt || 0) > 0)
    .map(([element]) => element)
    .join('/');
  return [
    ...(freshAir ? [{ id: 'fresh-air', label: 'Fresh Air', value: `${freshAir.remaining.toFixed(1)}s` }] : []),
    { id: 'elementalist-hammer-orbs', label: 'Orbs', value: orbs || 'None', active: Boolean(orbs) }
  ];
}

/**
 * Attunement-bound skills are measured from their own attunement: a single-element skill starts in that element in
 * both hands, and a Weaver dual skill ("Fire+Water") starts with its main-hand and off-hand elements.
 */
function elementalistAttunementConfig(skill: Skill): Readonly<Record<string, string>> | null {
  const attunement = String((skill as { readonly attunement?: unknown }).attunement ?? '');
  const [primary, secondary = primary] = attunement.split('+');

  if (!isElementalistAttunement(primary) || !isElementalistAttunement(secondary)) return null;

  return { startAttunement: primary, secondaryAttunement: secondary };
}

/** Open bundles and staged skills through their authored casts; only the final cast is measured. */
function elementalistSkillDamageOccurrence(
  context: SkillDamagePreviewPreparation,
  skill: Skill
): SkillDamageState | null {
  // Direct evaluation supplies damage state without prerequisite actions.
  const config = elementalistAttunementConfig(skill);

  if (skill.id === ID.GRAND_FINALE) {
    const orbs = ELEMENTALIST_ATTUNEMENTS.filter((element) => Boolean(context.values[`finaleOrb:${element}`]));
    return {
      config: config ?? {},
      inputs: Object.fromEntries(ELEMENTALIST_ATTUNEMENTS.map((element) => [`orb:${element}`, orbs.includes(element)])),
      assumptions: [`Grand Finale orbs: ${orbs.join(', ') || 'none'}`]
    };
  }

  return config ? { config } : null;
}

/** Captures this UI's catalog so other profession instances cannot change its projections. */
export function bindElementalistCoreUi(catalog: Readonly<CanonicalCatalog<ElementalistSkill>>): ElementalistUiSlice {
  return Object.freeze({
    // Resolve generic preview selections against detached preview state before measuring a concrete payload.
    skillDamageState(context, skill) {
      const resolved = resolveSkillSelector(context.catalog, skill, String(context.values.damageAttunement));
      const state = elementalistSkillDamageOccurrence(context, resolved);
      return resolved.id === skill.id ? state : { ...state, resolvedSkillId: resolved.id };
    },
    /** Declare this module's conditional inputs without adding simulation settings. */
    previewControls(context: ProfessionAttributePreviewContext) {
      const preview = createPreviewControls(context);
      preview.damageTargetHealth(preview.hasId(TRAIT.BOLT_TO_THE_HEART));
      // Expose held combat bonuses to isolated damage calculations.
      preview.damageBuff('Bountiful Power', 'bountifulPower', 'bountiful-power-active');
      preview.condition(CONDITION.BURNING, "Pyromancer's Training", 'Fiery Might');
      preview.condition(CONDITION.BLEEDING, 'Serrated Stones');

      if (context.weapons.includes(WEAPON.HAMMER))
        preview.add({
          key: 'flameWheel',
          label: 'Flame Wheel',
          group: 'Other buffs',
          kind: 'buff',
          field: 'hammer fire orb',
          scope: ['damage'],
          description: 'Fire orb damage bonus active'
        });

      // Grand Finale's orb inputs only apply when this weapon set can use Hammer skills.
      if (context.weapons.includes(WEAPON.HAMMER))
        for (const element of ELEMENTALIST_ATTUNEMENTS)
          preview.add({
            key: `finaleOrb:${element}`,
            label: `${element} orb`,
            group: 'Grand Finale',
            kind: 'special',
            scope: ['damage'],
            initial: 1,
            description: 'Include this orb in Grand Finale'
          });

      // Slot skills use this start element; weapon rows retain the attunement required by their own skill.
      preview.add({
        key: 'damageAttunement',
        label: 'Active attunement',
        group: 'Attunement',
        kind: 'special',
        scope: ['damage'],
        options: ELEMENTALIST_ATTUNEMENTS,
        initial: (context.build as { startAttunement?: string }).startAttunement ?? 'Fire',
        description: 'Attunement for skills without a fixed elemental requirement'
      });

      if (preview.has('Persisting Flames'))
        preview.trait('Persisting Flames', {
          key: 'persistingFlames',
          kind: 'buff',
          field: 'persisting flames',
          scope: ['damage'],
          max: preview.maximumStacks('Persisting Flames'),
          description: 'Fire-field damage stacks active'
        });

      preview.buff('Fresh Air', 'freshAir', 'fresh-air', 'Ferocity while active');
      preview.buff('Arcane Lightning', 'arcaneLightning', 'arcane-lightning', 'Ferocity while active');
      preview.add({
        key: 'attunement',
        label: 'Attunement',
        group: 'Attunement',
        kind: 'special',
        options: ['None', 'Fire', 'Water', 'Air', 'Earth'],
        description: 'Attunement-dependent traits'
      });

      if (context.weapons.includes(WEAPON.HAMMER))
        preview.add({
          key: 'crescentWind',
          label: 'Crescent Wind',
          group: 'Other buffs',
          kind: 'buff',
          field: 'hammer air orb',
          description: '+15% Critical Chance'
        });

      const conjures = [...ATTRIBUTE_PREVIEW_CONJURES]
        .filter(([, id]) => preview.skills.has(id))
        .map(([weapon]) => weapon);

      if (conjures.length)
        preview.add({
          key: 'conjure',
          label: 'Conjured weapon',
          group: 'Other buffs',
          kind: 'special',
          options: ['None', ...conjures],
          description: 'Attributes while wielded'
        });

      preview.passives(ID.SIGNET_OF_FIRE);
      return preview.controls;
    },
    /** Apply only the damage panel's chosen starting element to the isolated runtime. */
    prepareSkillDamagePreview: ({ values }: SkillDamagePreviewPreparation) => ({
      startAttunement: values.damageAttunement,
      secondaryAttunement: values.damageAttunement
    }),
    /** Seed only the detached attribute query; combat state and saved builds remain untouched. */
    prepareAttributePreview(context: ProfessionAttributePreviewPreparation) {
      // The isolated preview permits no attunement; live combat always has an elemental attunement.
      const core = readProfessionCoreState<
        { primaryAttunement: string } & Pick<ElementalistCoreState, 'conjureEquipped' | 'conjureExpiresAt'>
      >(context.professionState);
      core.primaryAttunement = String(context.values.attunement);

      // The attribute selector assumes a fresh copy at the instant the panel samples the wielder.
      const sourceId = ATTRIBUTE_PREVIEW_CONJURES.get(String(context.values.conjure));

      if (sourceId != null) {
        Object.assign(core, heldConjure(requireSkill(context.catalog, sourceId), context.time));
        context.queryOptions.skillWeapon = String(context.values.conjure);
      }

      context.queryOptions.conditionDurations = context.values.conjure === 'Frost Bow';
    },

    paletteWeaponGroups: (_context, skills) => elementalistWeaponGroups(skills),
    // Selected utilities follow the live primary attunement without mutating the saved loadout.
    paletteSelectedSlotSkills: (context, skills) => {
      const live = elementalistUiState(context)[STATE.PRIMARY_ATTUNEMENT];
      const initial = context.build?.startAttunement;
      const primary = isElementalistAttunement(live) ? live : isElementalistAttunement(initial) ? initial : 'Fire';
      return skills.map((skill) =>
        skill.selector ? { ...displayedSkill(context.catalog, skill, primary), inputSkillId: skill.id } : skill
      );
    },

    // Tile identity follows the active bar even when the visible skill cannot currently be cast.
    paletteOverride: (context, skill) => {
      const state = elementalistUiState(context);

      // A conjure row's Drop Bundle only inserts while that row's bundle is wielded; the
      // equipped row falls through to the runtime verdict.
      if (
        Number(skill.id) === ID.DROP_BUNDLE &&
        skill.skillWeapon &&
        skill.skillWeapon !== state[STATE.CONJURE_EQUIPPED]
      ) {
        return {
          available: false,
          message: `Drop Bundle is unavailable - the ${skill.skillWeapon} bundle is not equipped.`
        };
      }

      const aura =
        skill.transmuteAura ??
        (skill.flipSkillId == null ? undefined : catalog.skillsById.get(skill.flipSkillId)?.transmuteAura);

      if (aura) {
        // Match transmute availability: an aura ending at the inspected instant can still be consumed.
        const active = Boolean(
          state[STATE.ACTIVE_AURAS]?.some(
            (entry) => entry.type === aura && buffDeadlineActive(entry.expiresAt, context.time || 0)
          )
        );
        return { tileActive: Boolean(skill.transmuteAura) === active };
      }
    },
    // Expose the shared seed control alongside Elementalist's own simulation assumptions.
    assumptionControls: buildAssumptionControls(ELEMENTALIST_ASSUMPTION_CONTROLS),
    paletteGroups: (context: ElementalistUiContext) => elementalistPaletteGroups(catalog, context),
    paletteActionSkills: (context, skills) => paletteActionSkills(catalog, context, skills),
    paletteWeaponSkills: (context: ElementalistUiContext, skills: readonly Skill[]) =>
      paletteWeaponSkills(catalog, context, skills),
    updatePaletteControl,
    rotationStateSnapshot,
    timelineWeaponLineTransition,
    eventLogRow
  });
}
