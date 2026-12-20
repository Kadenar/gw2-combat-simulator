/** Prepares isolated damage occurrences and their table descriptions from captured calculation inputs. */
import type { GameContentAddress } from '#browser/game/contracts.js';
import { attributePreviewContext, normalizeAttributePreview } from '#gw2/app/build/attribute-preview-controls.js';
import { buildContextInput } from '#gw2/app/build/isolated-preview.js';
import type { SkillDamageInput } from '#gw2/app/build/skill-damage/input.js';
import { createSkillDamagePreview } from '#gw2/app/build/skill-damage/preview.js';
import { availableSlotSkills } from '#gw2/app/build/state/skill-selection.js';
import {
  paletteView,
  queryPaletteActions,
  queryPaletteContext,
  queryWeaponSkills,
  type PaletteQueryInput
} from '#gw2/app/rotation/palette/model.js';
import { selectedSkillIdSet } from '#gw2/platform/builds/selected-skills.js';
import { GW2_STANDARD_BOONS } from '#gw2/platform/combat/boons.js';
import { BOON, BOON_NAMES, CONDITION } from '#gw2/platform/constants.js';
import { relicIdForName } from '#gw2/platform/equipment/relics/catalog.js';
import { RELIC_RULES } from '#gw2/platform/equipment/relics/rules/index.js';
import { THORNS_MAX_STACKS } from '#gw2/platform/equipment/relics/rules/thorns.js';
import { isGw2WeaponSkillEquipped } from '#gw2/platform/equipment/weapons/skill-matcher.js';
import {
  previewControlScopes,
  type AttributePreviewValues,
  type PreviewControl
} from '#gw2/platform/profession-presentation/attribute-preview.js';
import type { SkillDamageState } from '#gw2/platform/profession-presentation/skill-damage.js';
import { damageOccurrences } from '#gw2/platform/skill-damage/list-occurrences.js';
import type { SkillDamageOccurrence, SkillDamageRequest } from '#gw2/platform/skill-damage/types.js';
import { inputControlForSkillSlot, type InputControlId } from '#gw2/platform/skills/input-controls.js';
import type { Skill, SkillId } from '#gw2/platform/skills/types.js';

export type SkillDamageRowStatus = 'equipped' | 'unslotted';

/** One table row before measurement; the occurrence with the same id produces its numbers. */
export interface SkillDamageRowDefinition {
  readonly id: string;
  readonly skillId: SkillId;
  readonly name: string;
  readonly icon: string;
  readonly badge: string;
  readonly context: string;
  readonly variantComparison?: { readonly title: string };
  readonly status: SkillDamageRowStatus;
}

export interface SkillDamageGroupDefinition {
  readonly id: string;
  readonly title: string;
  readonly rowIds: readonly string[];
}

export interface SkillDamagePlan {
  /** Health can affect a represented payload, even when its bonus is inactive at full health. */
  readonly usesTargetHealth: boolean;
  readonly groups: readonly SkillDamageGroupDefinition[];
  readonly rows: ReadonlyMap<string, SkillDamageRowDefinition>;
  readonly request: SkillDamageRequest & GameContentAddress;
  /** Identifies equivalent requests, so an unchanged build and values never re-run the engine. */
  readonly signature: string;
}

const SLOT_TYPES = Object.freeze(['Heal', 'Utility', 'Elite'] as const);

/** Shared preview inputs; the panel hides health and movement when no represented source needs them. */
function sharedDamageControls(): PreviewControl[] {
  return [
    // Trait activation is an isolated damage-preview choice, never a saved combat assumption.
    {
      key: 'includeTraitProcs',
      label: 'Include trait procs',
      group: 'Trait conditionals',
      kind: 'special',
      scope: ['damage'],
      description: 'Adds trait procs that always trigger; chance and critical-hit procs are excluded'
    },
    {
      key: BOON.MIGHT,
      label: BOON_NAMES[BOON.MIGHT],
      group: 'Boons',
      kind: 'boon',
      max: 25,
      description: 'stacks; +30 Power and Condition Damage each'
    },
    { key: BOON.FURY, label: BOON_NAMES[BOON.FURY], group: 'Boons', kind: 'boon', description: '+25% Critical Chance' },
    // Count-based bonuses need a total, not arbitrary extra boons with their own combat effects.
    {
      key: 'boonCount',
      label: 'Number of boons',
      group: 'Boons',
      kind: 'special',
      scope: ['damage'],
      max: GW2_STANDARD_BOONS.length,
      description: 'Total unique boons for per-boon bonuses; does not grant individual boons'
    },
    {
      key: 'targetHealth',
      label: 'Target health (%)',
      group: 'Target conditions',
      kind: 'special',
      scope: ['damage'],
      max: 100,
      initial: 100,
      description: 'Fixed target health for conditional damage'
    },
    {
      key: 'targetDefiant',
      label: 'Defiant target',
      group: 'Target conditions',
      kind: 'special',
      scope: ['damage'],
      description: 'Counts as flanking or attacking from behind'
    },
    {
      key: 'condition:Vulnerability',
      label: CONDITION.VULNERABILITY,
      group: 'Target conditions',
      kind: 'condition',
      field: CONDITION.VULNERABILITY,
      max: 25,
      description: 'stacks; +1% strike and condition damage each'
    },
    // Movement also affects procedural and equipment Torment, which need not appear in the skill catalog.
    {
      key: 'targetMoving',
      label: 'Target moving',
      group: 'Target conditions',
      kind: 'special',
      scope: ['damage'],
      description: 'Torment uses the moving-target formula'
    }
  ];
}

/** Equipped and selected precast relics can supply independent buffs to the same skill. */
function relicDamageControls(build: SkillDamageInput['build']): PreviewControl[] {
  const controls: PreviewControl[] = [];
  for (const name of new Set([
    build.relic,
    ...build.rotation.filter((entry) => entry.type === 'precast').map((entry) => entry.relic)
  ])) {
    const id = relicIdForName(name);

    if (id == null) continue;

    const rule = RELIC_RULES[id];
    for (const buff of rule?.buffPolicies ?? []) {
      controls.push({
        key: buff.kind,
        label: buff.name ?? name,
        group: 'Relics',
        kind: 'buff',
        scope: ['damage'],
        description: 'Buff active during measurement'
      });
    }

    if (rule?.damagePreview) {
      const max = rule.damagePreview.maximumStacks;
      controls.push({
        key: `relic:${id}`,
        label: max ? `${name} stacks` : name,
        group: 'Relics',
        kind: 'special',
        scope: ['damage'],
        max,
        description: max ? 'Stacks at activation' : 'Buff active during measurement'
      });
    }
  }

  // Reuse the selected relic's opening stack state and cap without changing saved simulation assumptions.
  if (build.relic === 'Thorns')
    controls.push({
      key: 'thornsStacks',
      label: 'Thorns stacks',
      group: 'Relics',
      kind: 'special',
      scope: ['damage'],
      max: THORNS_MAX_STACKS,
      description: 'Starting stacks; subsequent gains follow the relic’s normal rules'
    });

  return controls;
}

/** Shared controls first, then the profession's damage-scoped controls; a profession key never duplicates a shared one. */
export function skillDamageControls(input: SkillDamageInput): PreviewControl[] {
  const shared = [...sharedDamageControls(), ...relicDamageControls(input.build)];
  const keys = new Set(shared.map((control) => control.key));
  // Retain profession boons such as Resolution; only shared keys are already represented.
  // Damage rows cover every equipped set, independently of the Attribute Preview selector.
  const owned = professionDamageControls(input).filter((control) => {
    if (keys.has(control.key)) return false;

    keys.add(control.key);
    return true;
  });
  return [...shared, ...owned];
}

/** Both equipped sets contribute owner-declared dependencies, independently of the attribute-preview selector. */
function professionDamageControls(input: SkillDamageInput): PreviewControl[] {
  const sets = input.build.alternateWeapons?.[0] ? [1, 2] : [1];
  return sets
    .flatMap((set) => input.profession.ui.previewControls(attributePreviewContext(input, set)))
    .filter((control) => previewControlScopes(control).includes('damage'));
}

/** The saved simulation assumptions, expressed as this panel's values; nothing is written back. */
export function simulationConfigValues(
  input: SkillDamageInput,
  controls: readonly PreviewControl[]
): AttributePreviewValues {
  const assumptions = input.build.assumptions as Record<string, unknown> & {
    readonly targetConditions?: Readonly<Record<string, unknown>>;
  };
  // Use the simulator's target defaults even when the build omits a target setting.
  const config = input.adapter.createBuildContext(buildContextInput(input)).simulationConfig();
  const values: Record<string, unknown> = {};
  for (const control of controls) {
    if (control.kind === 'boon') values[control.key] = assumptions[control.key];
    else if (control.key === 'boonCount')
      values[control.key] = GW2_STANDARD_BOONS.filter((kind) => Boolean(assumptions[kind])).length;
    else if (control.kind === 'condition') values[control.key] = assumptions.targetConditions?.[control.field ?? ''];
    else if (control.key === 'targetMoving') values[control.key] = config.target?.moving;
    else if (control.key === 'targetDefiant') values[control.key] = config.target?.defiant;
    else if (control.key === 'thornsStacks') values[control.key] = config.initialThornsStacks ?? 0;
    else if (control.key === 'targetHealth') values[control.key] = (config.target?.startingHealthFraction ?? 1) * 100;
  }

  return normalizeAttributePreview(
    controls,
    Object.fromEntries(
      Object.entries(values).map(([key, value]) => [key, typeof value === 'boolean' ? Number(value) : value])
    )
  );
}

/** Every control at its lowest value: no boons, target conditions, or conditional trait effects. */
export function clearedValues(controls: readonly PreviewControl[]): AttributePreviewValues {
  return normalizeAttributePreview(
    controls,
    Object.fromEntries(
      controls.map((control) => [
        control.key,
        control.key === 'targetHealth' ? 100 : (control.options?.[0] ?? control.min ?? 0)
      ])
    )
  );
}

/** Isolated damage previews inspect either equipped set without borrowing combat swap restrictions. */
function weaponRows(query: PaletteQueryInput): { set: number; weapon: string; skills: Skill[] }[] {
  const sets = query.build.alternateWeapons?.[0] ? [1, 2] : [1];
  const groups: { set: number; weapon: string; skills: Skill[] }[] = [];
  for (const set of sets) {
    for (const skill of queryWeaponSkills(query, set)) {
      const weapon = String(skill.weapon || skill.skillWeapon || 'Weapon');
      let group = groups.find((entry) => entry.set === set && entry.weapon === weapon);

      if (!group) {
        group = { set, weapon, skills: [] };
        groups.push(group);
      }

      group.skills.push(skill);
    }
  }

  return groups;
}

/** Every slot skill the specialization can use; professions with fixed loadouts list their selected skills. */
function slotSkills(input: SkillDamageInput): { skill: Skill; status: SkillDamageRowStatus }[] {
  const specialization = input.adapter.eliteSpecialization(input.build);

  if (input.adapter.slotLoadout) {
    // Follow-up rows must use the same selected relationships as the palette and runtime.
    const context = { build: input.build, specialization, professionState: undefined, catalog: input.activeCatalog };
    const ids = input.adapter.slotLoadout
      .view(context)
      .bars.flatMap((bar) =>
        bar.skillIds.flatMap((id) => [id, ...(input.adapter.slotLoadout!.skillChildren?.(context, id) ?? [])])
      );
    return [...new Set(ids)].flatMap((id) => {
      const skill = input.activeCatalog.skillsById.get(id);
      return skill ? [{ skill, status: 'equipped' as const }] : [];
    });
  }

  const selected = selectedSkillIdSet(input.build.selectedSkillIds);
  const choices = SLOT_TYPES.flatMap((type) =>
    availableSlotSkills(input, type).map((skill) => ({
      skill,
      status: selected.has(skill.id) ? ('equipped' as const) : ('unslotted' as const)
    }))
  );
  // Slot pickers hide armed follow-ups; their authored chains still belong in the damage preview.
  const rows = new Map(choices.map((row) => [row.skill.id, row]));
  for (const row of rows.values()) {
    if (row.skill.flipSkillId == null) continue;

    const child = input.activeCatalog.skillsById.get(Number(row.skill.flipSkillId));

    if (child && !rows.has(child.id)) rows.set(child.id, { skill: child, status: row.status });
  }

  return [...rows.values()];
}

/** Profession mechanic groups; without declared groups, the profession's palette groups supply them. */
function mechanicGroups(
  input: SkillDamageInput,
  palette: ReturnType<typeof paletteView>,
  claimed: ReadonlySet<SkillId>
): { id: string; title: string; skills: Skill[] }[] {
  const declared = input.profession.ui.skillDamageGroups(attributePreviewContext(input, input.build.startingWeaponSet));
  const sorted = [...declared].sort((left, right) => (left.order ?? 0) - (right.order ?? 0));
  const seen = new Set(claimed);
  const groups = [
    ...sorted.map((group) => ({
      id: group.id,
      title: group.title,
      skillIds: group.skillIds,
      includeActionSkills: true
    })),
    ...palette.map((group, index) => ({
      id: `palette-${group.id}`,
      title: index ? group.label : 'Profession skills',
      includeActionSkills: group.includeActionSkills,
      // Palette entries carry real attunement and legend actions as well as plain skill IDs.
      skillIds: [...group.skillIds, ...(group.skillEntries ?? []).map((entry) => entry.skillId)]
    }))
  ];
  return groups
    .map((group) => ({
      id: group.id,
      title: group.title,
      skills: group.skillIds.flatMap((id) => {
        const skill = input.activeCatalog.skillsById.get(id);

        if (!skill || seen.has(skill.id) || (skill.type === 'Action' && !group.includeActionSkills)) return [];

        seen.add(skill.id);
        return [skill];
      })
    }))
    .filter((group) => group.skills.length);
}

/** A skill's authored position in its chain, when the catalog records one. */
function chainStep(skill: Skill): number | null {
  const step = Number(skill.weaponBarChainStep ?? (skill as { readonly chainStep?: unknown }).chainStep);
  return Number.isFinite(step) && step > 0 ? step : null;
}

/** Badges name the skill's control; a loadout control overrides the catalog slot for skills the loadout can move. */
function slotBadge(skill: Skill, loadoutControl?: InputControlId | null): string {
  const key = /^(weapon|profession)-(\d)$/.exec(loadoutControl || inputControlForSkillSlot(skill.slot));

  if (key) return key[1] === 'weapon' ? key[2] : `F${key[2]}`;

  if (skill.type === 'Heal') return 'H';

  if (skill.type === 'Elite') return 'E';

  if (skill.type === 'Utility') return 'U';

  return String(skill.name).charAt(0);
}

/** "chain n of m" for chained skills; followers stop where a looping chain returns to its start. */
/** Read chain positions for labels only; no predecessors are executed. */
function chainPredecessors(input: SkillDamageInput, skill: Skill): Skill[] {
  const positions = input.activeCatalog.autoattackChainPositions;
  const position = positions.get(Number(skill.id));

  if (position)
    return [...positions.entries()]
      .filter(([, candidate]) => candidate.rootSkillId === position.rootSkillId && candidate.index < position.index)
      .sort(([, left], [, right]) => left.index - right.index)
      .map(([id]) => input.activeCatalog.skillsById.get(id)!)
      .filter(Boolean);

  const chain: Skill[] = [];
  let current: Skill | undefined = skill;
  for (let depth = 0; current && depth < 8 && chainStep(current) !== 1; depth += 1) {
    const currentId: SkillId = current.id;
    const parent: Skill | undefined =
      current.flipParentId != null
        ? input.activeCatalog.skillsById.get(Number(current.flipParentId))
        : input.activeCatalog.skills.find(
            (candidate) => candidate.flipSkillId === currentId || candidate.nextChainId === currentId
          );

    if (!parent || chain.includes(parent)) break;

    // A loop without recorded steps has no knowable start; measure the skill as if it began the chain.
    if (parent.id === skill.id) return [];

    const parentStep = chainStep(parent);
    const currentStep = chainStep(current);

    if (parentStep != null && currentStep != null && parentStep >= currentStep) break;

    chain.unshift(parent);
    current = parent;
  }

  return chain;
}

function chainContext(input: SkillDamageInput, skill: Skill): string {
  const before = chainPredecessors(input, skill);

  if (!before.length && skill.flipSkillId == null && skill.nextChainId == null) return '';

  const seen = new Set<SkillId>([...before.map((entry) => entry.id), skill.id]);
  let length = before.length + 1;
  let next = skill.nextChainId ?? skill.flipSkillId;
  for (let depth = 0; next != null && depth < 8; depth += 1) {
    const following = input.activeCatalog.skillsById.get(Number(next));

    if (!following || seen.has(following.id) || chainStep(following) === 1) break;

    seen.add(following.id);
    length += 1;
    next = following.nextChainId ?? following.flipSkillId;
  }

  return length > 1 ? `chain ${before.length + 1} of ${length}` : '';
}

/** Enumerates rows and occurrences, then attaches the preview configuration every occurrence shares. */
export function createSkillDamagePlan(
  input: SkillDamageInput,
  controls: readonly PreviewControl[],
  values: AttributePreviewValues
): SkillDamagePlan {
  const { config, context, inputs } = createSkillDamagePreview(input, controls, values);
  // Inspect declarations and the rows already being collected; never sample extra health states in the engine.
  const usesTargetHealth =
    config.relic === 'Eagle' || professionDamageControls(input).some((control) => control.key === 'targetHealth');
  const groups: SkillDamageGroupDefinition[] = [];
  const rows = new Map<string, SkillDamageRowDefinition>();
  const occurrences: SkillDamageOccurrence[] = [];
  // Build-start enumeration supplies no planning observation, regardless of cursor or prior results.
  const query: PaletteQueryInput = {
    catalog: input.activeCatalog,
    build: input.build,
    specialization: input.adapter.eliteSpecialization(input.build),
    weaponData: input.weaponData,
    isSkillAvailable: input.adapter.isSkillAvailable,
    weaponSkillMatchesSet: input.adapter.weaponSkillMatchesSet,
    projectActions: input.profession.ui?.paletteActionSkills,
    selectedTraitIds: (input.attributeData?.activeTraits || []).map((trait) => trait.id)
  };
  const palette = paletteView(input.profession, queryPaletteContext(query));
  // Movable profession skills take the key the timeline shows for the same build.
  const loadoutControl = (skill: Skill) =>
    input.profession.ui.loadoutInputControl({ build: input.build, specialization: query.specialization }, skill.id);
  const addRow = (
    group: { id: string },
    skill: Skill,
    status: SkillDamageRowStatus,
    base: { context: string; weaponSet?: number }
  ): string => {
    const id = `${group.id}:${skill.id}`;
    const owned: SkillDamageState | null = input.profession.ui.skillDamageState(
      {
        ...context,
        weapons:
          base.weaponSet === 2
            ? input.build.alternateWeapons
            : base.weaponSet === 1
              ? input.build.weapons
              : context.weapons
      },
      skill
    );

    // Selector rows keep stable row identities while measurements and labels use the resolved payload.
    if (owned?.resolvedSkillId != null) {
      const resolved = context.catalog.skillsById.get(owned.resolvedSkillId);

      if (!resolved) throw new Error('Damage preview resolved an unknown skill.');

      skill = resolved;
    }

    occurrences.push({
      id,
      effect: { kind: 'skill', id: skill.id },
      name: skill.name,
      source: 'Skill',
      icon: String(skill.icon ?? ''),
      unit: 'activation',
      inputs: owned?.inputs,
      assumptions: [
        ...(owned?.assumptions ?? []),
        ...(base.weaponSet ? [`Weapon set ${base.weaponSet}`] : []),
        ...(inputs.includeTraitProcs
          ? ['Includes trait procs that always trigger; chance and critical-hit procs are excluded.']
          : [])
      ],
      cast: owned?.cast,
      config: {
        ...(base.weaponSet ? { startingWeaponSet: base.weaponSet } : {}),
        ...(owned?.initialResource != null ? { initialResource: owned.initialResource } : {}),
        ...(owned?.config ? { profession: owned.config } : {})
      },
      variants: owned?.variants,
      primaryVariantId: owned?.primaryVariantId
    });
    // A named comparison adds the primary variant to the slot context, so the collapsed row says which variant it shows.
    const primaryLabel = owned?.variantComparison
      ? owned.variants?.find((variant) => variant.id === owned.primaryVariantId)?.label
      : undefined;
    rows.set(id, {
      id,
      skillId: skill.id,
      name: skill.name,
      icon: String(skill.icon || ''),
      badge: slotBadge(skill, loadoutControl(skill)),
      context: owned?.context ?? [base.context, primaryLabel].filter(Boolean).join(' · '),
      variantComparison: owned?.variantComparison,
      status
    });
    return id;
  };

  const weaponGroups = weaponRows(query);
  const repeated = new Set(
    weaponGroups
      .filter((group, index) => weaponGroups.findIndex((other) => other.weapon === group.weapon) !== index)
      .map((group) => group.weapon)
  );
  for (const weaponGroup of weaponGroups) {
    const group = {
      id: `weapon-${weaponGroup.set}-${weaponGroup.weapon}`,
      title: repeated.has(weaponGroup.weapon) ? `${weaponGroup.weapon} (set ${weaponGroup.set})` : weaponGroup.weapon
    };
    const rowIds = weaponGroup.skills.map((skill) => {
      const slot = slotBadge(skill);
      const chain = chainContext(input, skill);
      return addRow(group, skill, 'equipped', {
        context: [`${weaponGroup.weapon} ${slot}`, chain].filter(Boolean).join(' · '),
        weaponSet: weaponGroup.set
      });
    });
    groups.push({ ...group, rowIds });
  }

  const slots = slotSkills(input);
  const claimed = new Set(
    [...weaponGroups.flatMap((group) => group.skills), ...slots.map(({ skill }) => skill)].map((skill) => skill.id)
  );
  for (const mechanic of mechanicGroups(input, palette, claimed)) {
    const group = { id: `mechanic-${mechanic.id}`, title: mechanic.title };
    const rowIds = mechanic.skills.flatMap((skill) => {
      const weaponSet = (input.build.alternateWeapons?.[0] ? [1, 2] : [1]).find((set) =>
        isGw2WeaponSkillEquipped(
          { config, weaponSet: set, catalog: context.catalog },
          skill,
          input.adapter.weaponSkillMatchesSet
        )
      );

      const chain = chainContext(input, skill);
      const badge = slotBadge(skill, loadoutControl(skill));
      // Numbered mechanic slots read like weapon slots ("Gunsaber 2"); profession slots keep the group title.
      const slot = /^\d$/.test(badge) ? `${mechanic.title} ${badge}` : mechanic.title;
      return addRow(group, skill, 'equipped', { context: [slot, chain].filter(Boolean).join(' · '), weaponSet });
    });
    groups.push({ ...group, rowIds });
  }

  if (slots.length) {
    const group = { id: 'slot', title: 'Heal, utility and elite' };
    const rowIds = slots.map(({ skill, status }) =>
      addRow(group, skill, status, { context: `${skill.type} · ${status === 'equipped' ? 'slotted' : 'not slotted'}` })
    );
    groups.push({ ...group, rowIds });
  }

  // Reuse the profession's action palette, including damage owned by dodge and swap actions.
  const actions = queryPaletteActions(query).filter((skill) => input.activeCatalog.skillsById.has(Number(skill.id)));
  const actionGroup = { id: 'action', title: 'Actions' };
  const actionIds = actions
    .filter((skill) => ![...rows.values()].some((row) => row.skillId === skill.id))
    .map((skill) => addRow(actionGroup, skill, 'equipped', { context: skill.name }));

  if (actionIds.length) groups.push({ ...actionGroup, rowIds: actionIds });

  occurrences.push(...damageOccurrences(input.profession.runtimeFor(config), config, input.build.rotation));
  const request = { gameId: input.gameId, contentId: input.contentId, config, inputs, occurrences };
  return { groups, rows, request, usesTargetHealth, signature: JSON.stringify(request) };
}
