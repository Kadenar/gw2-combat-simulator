import type { ATTRIBUTE_KEYS } from '@kadenar/gw2-build-calculator/attributes';

import type { ModifierDescriptions } from '#gw2/app/modifier-reference/presentation.js';
import { MODIFIER_EFFECT_ICONS, tooltipFactIcon } from '#gw2/app/shared/icons.js';
import type { Gw2CanonicalBuild } from '#gw2/platform/builds/types.js';
import { isStandardBoon } from '#gw2/platform/combat/boons.js';
import { gw2BaseRecharge } from '#gw2/platform/combat/recharge.js';
import { ACTOR, BOON, BOON_NAMES, COMBO_FINISHER, RECIPIENT } from '#gw2/platform/constants.js';
import type { SkillEffect } from '#gw2/platform/effects/types.js';
import type { ProfessionBalanceContext } from '#gw2/platform/profession-definition/balance-context.js';
import {
  createSelectedContentContext,
  type SelectedContentContext
} from '#gw2/platform/profession-definition/runtime-context.js';
import {
  attributeBonusNumber,
  balanceNumber,
  requireSkill,
  skillNumber
} from '#gw2/platform/skills/balance-profiles.js';
import { displayedSkill } from '#gw2/platform/skills/selectors.js';
import type { BalanceProfile, CatalogEntity, Skill, SkillId, TooltipFact } from '#gw2/platform/skills/types.js';
import { selectedTraits } from '#gw2/professions/shared/trait-data.js';

/** Skill variants depend on trait choices and the equipped familiar. */
export type TooltipBuild = Pick<Gw2CanonicalBuild, 'specializations' | 'evokerElement'>;

/** Read trait positions from the same patch layout as the build editor. */
export function tooltipSelection(context: ProfessionBalanceContext, build?: TooltipBuild): SelectedContentContext {
  const traits = build?.specializations.length ? selectedTraits(context.catalog, build.specializations) : [];
  return createSelectedContentContext(new Set(traits.map((trait) => trait.id)), context.catalog);
}

export function tooltipHasTrait(
  context: ProfessionBalanceContext,
  build: TooltipBuild | undefined,
  id: SkillId
): boolean {
  return (
    !!build?.specializations.length &&
    selectedTraits(context.catalog, build.specializations).some((trait) => trait.id === id)
  );
}

export interface SimulationTooltip {
  readonly description: string;
  /** Some skills share a display name with a different wiki article. */
  readonly wikiPage?: string;
  readonly facts: readonly TooltipFact[];
  /** Related effects stay visible together, with their activation rule stated once per section. */
  readonly factSections?: readonly {
    readonly label: string;
    readonly description?: string;
    readonly facts: readonly TooltipFact[];
  }[];
  /** Alternative payloads use tabs while shared costs remain visible above them. */
  readonly factTabs?: readonly { readonly label: string; readonly facts: readonly TooltipFact[] }[];
  readonly incomplete?: boolean;
}

/**
 * Describes one catalog entity. Skill describers receive the owning profession's skill type and catalog; trait
 * describers receive base identities.
 */
export type DescribeSimulationTooltip<TSkill extends Skill = Skill, TEntity extends CatalogEntity = CatalogEntity> = (
  context: ProfessionBalanceContext<TSkill>,
  entity: TEntity,
  specialization?: string,
  build?: TooltipBuild
) => SimulationTooltip;

/** Separate entity namespaces retain identity even when a skill and trait share the same numeric API ID. */
export interface ProfessionTooltips<TSkill extends Skill = Skill> {
  /** Modifier descriptions add source-family attribution and conditions beyond a skill's ordinary payload. */
  readonly modifiers?: ModifierDescriptions;
  readonly traits: Readonly<Record<string, DescribeSimulationTooltip<TSkill>>>;
  /** Replacement descriptions selected in manifest order by registered module variants. */
  readonly reworks?: Readonly<Record<string, Pick<ProfessionTooltips<TSkill>, 'traits' | 'skills' | 'modifiers'>>>;
  readonly skills?: Readonly<Record<string, DescribeSimulationTooltip<TSkill, TSkill>>>;
  /** Profession resources supplement both ordinary skills and explicitly described skills. */
  readonly skillFacts?: (
    context: ProfessionBalanceContext<TSkill>,
    skill: TSkill,
    build?: TooltipBuild
  ) => readonly TooltipFact[];
  /** Selected traits can change the charges, recharge work or energy required for the next cast. */
  readonly skillCosts?: (
    context: ProfessionBalanceContext<TSkill>,
    skill: TSkill,
    selection: SelectedContentContext
  ) => { ammo?: number; cooldown?: number; energyCost?: number } | undefined;
  /** Group the completed skill facts when an equipped specialization changes how the skill works. */
  readonly groupSkillFacts?: (model: SimulationTooltip, skill: TSkill, build?: TooltipBuild) => SimulationTooltip;
}

const tooltipSelections = new WeakMap<ProfessionTooltips, WeakMap<object, ProfessionTooltips>>();

/** Resolve reused IDs against the selected reworks once, sharing maps across all tooltip lookup paths. */
export function resolveTooltips(context: ProfessionBalanceContext, tooltips: ProfessionTooltips): ProfessionTooltips {
  let catalogs = tooltipSelections.get(tooltips);

  if (!catalogs) {
    catalogs = new WeakMap();
    tooltipSelections.set(tooltips, catalogs);
  }

  const cached = catalogs.get(context.catalog);

  if (cached) return cached;

  let selected = tooltips;
  for (const id of context.catalog.balanceDataContext?.reworks ?? []) {
    const replacement = tooltips.reworks?.[id];

    if (!replacement) throw new Error(`Missing rework tooltip map: ${id}`);

    selected = {
      ...selected,
      traits: { ...selected.traits, ...replacement.traits },
      skills: { ...selected.skills, ...replacement.skills },
      modifiers: { ...selected.modifiers, ...replacement.modifiers }
    };
  }

  catalogs.set(context.catalog, selected);
  return selected;
}

/** Tuples read the described profile; named sources keep skill, profile, and modifier ownership explicit. */
export type FactSpec =
  | readonly [field: string, name: string, format?: (value: number) => string]
  | ((context: ProfessionBalanceContext, id: SkillId) => TooltipFact)
  | {
      readonly skill: SkillId;
      readonly field: string;
      readonly name: string;
      readonly format?: (value: number) => string;
    }
  | {
      readonly profile: SkillId;
      readonly field: string;
      readonly name: string;
      readonly format?: (value: number) => string;
    }
  | {
      readonly modifier: string;
      readonly field: string;
      readonly name: string;
      readonly format?: (value: number) => string;
    };

/** Computed payloads still need callbacks; scalar declarations can use facts directly. */
type TooltipFacts<T, TSkill extends Skill = Skill> =
  | readonly FactSpec[]
  | ((context: ProfessionBalanceContext<TSkill>, entity: T, build?: TooltipBuild) => readonly TooltipFact[]);

/** Select another profile while reusing the balance context for authored rows. */
export const fromProfile = (
  profile: SkillId,
  field: string,
  name: string,
  format?: (value: number) => string
): FactSpec => ({ profile, field, name, format });

/** Skill-owned tuning can describe the skill itself or another action such as a conjure pickup. */
export const fromSkill = (
  skill: SkillId,
  field: string,
  name: string,
  format?: (value: number) => string
): FactSpec => ({ skill, field, name, format });

/** Modifier facts retain their percentage default and may read named rule parameters. */
export const fromModifier = (
  modifier: string,
  field: string,
  name: string,
  format?: (value: number) => string
): FactSpec => ({ modifier, field, name, format });

/** Resolve at render time so selected patches, numeric validation, and source-specific defaults stay authoritative. */
function resolveFacts(
  context: ProfessionBalanceContext,
  id: SkillId,
  facts: readonly FactSpec[]
): readonly TooltipFact[] {
  return facts.map((fact) => {
    if (typeof fact === 'function') return fact(context, id);

    if ('skill' in fact) return skillFact(context, fact.skill, fact.field, fact.name, fact.format);

    if ('profile' in fact) return profileFact(context, fact.profile, fact.field, fact.name, fact.format);

    if ('modifier' in fact) return modifierFact(context, fact.modifier, fact.field, fact.name, fact.format);

    return profileFact(context, id, ...fact);
  });
}

const effectNames = new Map(
  Object.keys(MODIFIER_EFFECT_ICONS).map((name) => [name.toLowerCase(), isStandardBoon(name) ? BOON_NAMES[name] : name])
);
// Resolve authored buff IDs to display names so their facts receive the matching effect icons.
effectNames.set('kallas-fervor', "Kalla's Fervor");
// Resolve Vindicator's internal buff names to the named CDN icons used in trait tooltips.
effectNames.set('forerunner-of-death', 'Forerunner of Death');
effectNames.set('reavers-curse', "Reaver's Curse");
effectNames.set('friend-of-the-luxons', 'Friend of the Luxons');
effectNames.set('razorclaws-rage', "Razorclaw's Rage");
effectNames.set('battle-scars', 'Battle Scars');
// Resolve the form-window buff to Cosmic Wisdom's display name and skill icon.
effectNames.set('cosmic-wisdom', 'Cosmic Wisdom');
effectNames.set('peak-performance', 'Peak Performance');
effectNames.set('berserkers-power', "Berserker's Power");
// Cartridge buff IDs resolve to their skill-icon entries for both charge tiers.
effectNames.set('overcharged-cartridges', 'Overcharged Cartridges');
effectNames.set('supercharged-cartridges', 'Supercharged Cartridges');
effectNames.set('fresh-air', 'Fresh Air');
// Resolve the Tempest buff kind to its display name so the tooltip uses the buff icon.
effectNames.set('transcendent-tempest', 'Transcendent Tempest');
// Match named buff IDs to their display names so generated facts keep the granting skill or trait icon.
effectNames.set('fierce-as-fire', 'Fierce as Fire');
effectNames.set('signet-mastery', 'Signet Mastery');
effectNames.set('attackers-insight', "Attacker's Insight");
effectNames.set('hunters-tactics', "Hunter's Tactics");
effectNames.set('light-on-your-feet', 'Light on your Feet');
effectNames.set('lesser-sic-em-pet', 'Lesser "Sic \'Em!" (pet)');
effectNames.set('lesser-sic-em', 'Lesser "Sic \'Em!" (merged)');
// Show the strike variant without repeating its owning skill or exposing its patch key.
effectNames.set('lesser spinal shivers - no boons', 'No boons');
effectNames.set('ashes-of-the-just', 'Ashes of the Just');
// Display the trait name and icon for its timed strike-damage bonus.
effectNames.set('guardian-inspiring-virtue', 'Inspiring Virtue');
effectNames.set('lethal-tempo', 'Lethal Tempo');
effectNames.set('enchanted-daggers', 'Enchanted Daggers');
// Resolve weapon-spell charge kinds to their named skill icons.
effectNames.set('nightmare-weapon', 'Nightmare Weapon');
effectNames.set('resilient-weapon', 'Resilient Weapon');
effectNames.set('splinter-weapon', 'Splinter Weapon');
effectNames.set('burst-of-strength', 'Burst of Strength');
effectNames.set('explosive-temper', 'Explosive Temper');
// Resolve the authored buff ID to its display name and matching icon.
effectNames.set('illusionary-membrane', 'Illusionary Membrane');
effectNames.set('twice-as-vicious', 'Twice as Vicious');
effectNames.set('vow-of-the-untamed', 'Vow of the Untamed');
// Resolve Gale Force's buff ID to its display name and trait icon.
effectNames.set('gale-force', 'Gale Force');
effectNames.set('relentless-fire', 'Relentless Fire');
effectNames.set('shattering-ice', 'Shattering Ice');
// All ordinary descriptions use the same locale, so reuse its formatter across skills.
const effectListFormat = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });

/** Numeric source errors stay visible instead of silently replacing a missing bonus with zero or an API fact. */
export function tooltipNumber(source: object | undefined, field: string): number {
  const value = (source as Readonly<Record<string, unknown>> | undefined)?.[field];

  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Invalid tooltip number: ${field}`);

  return value;
}

// Keep small nonzero coefficients visible without displaying floating-point arithmetic noise.
export const tooltipDecimal = (value: number): string => String(Number(value.toPrecision(8)));

/** Share percentage precision and signs while callers retain the meaning of the displayed quantity. */
export const tooltipPercent = (value: number, options: { maximumFractionDigits?: number } = {}): string => {
  const percent =
    options.maximumFractionDigits === undefined
      ? tooltipDecimal(value * 100)
      : String(Number((value * 100).toFixed(options.maximumFractionDigits)));
  return `${Number(percent) > 0 ? '+' : ''}${percent}%`;
};

/** Absolute chances, thresholds, and conversion rates are quantities, not signed bonuses. */
export const tooltipPercentValue = (value: number): string => `${tooltipDecimal(value * 100)}%`;

/** Show the bonus at the stack limit using the rate and cap from the selected patch. */
export function maximumBonusFact(
  rateField: string,
  limit: string | number,
  name: string,
  format: (value: number) => string = tooltipPercent,
  capOwner?: SkillId
) {
  return (context: ProfessionBalanceContext, id: SkillId): TooltipFact => {
    const cap = typeof limit === 'number' ? limit : balanceNumber(context.catalog, capOwner ?? id, limit);
    return { name, detail: format(balanceNumber(context.catalog, id, rateField) * cap) };
  };
}

/** Each converted attribute gets its own row showing the percentage of the source attribute. */
export function attributeConversionFact(
  from: keyof typeof ATTRIBUTE_KEYS,
  to: keyof typeof ATTRIBUTE_KEYS,
  field = 'attributeConversion',
  condition = ''
): FactSpec {
  return [
    field,
    `${to} gained${condition ? ` ${condition}` : ''}`,
    (rate) => `${tooltipPercentValue(rate)} of your ${from}`
  ];
}

// Keep duration units and signed multiplier changes consistent across professions.
export const tooltipSeconds = (value: number): string => `${tooltipDecimal(value)}s`;

/**
 * One signed format for every multiplier, so sibling recharge facts read alike. Two decimals keep repeating
 * fractions such as 2/3 legible without changing the runtime factor.
 */
export const tooltipFactorChange = (factor: number): string => tooltipPercent(factor - 1, { maximumFractionDigits: 2 });

/** Required IDs are checked at the presentation boundary without executing any combat callbacks. */
export function tooltipProfile(context: ProfessionBalanceContext, id: SkillId): BalanceProfile {
  const profile = context.catalog.balanceProfilesById.get(id);

  if (!profile) throw new Error(`Missing tooltip profile: ${id}`);

  return profile;
}

function tooltipRule(context: ProfessionBalanceContext, id: string) {
  const rule = context.modifierRulesById.get(id);

  if (!rule) throw new Error(`Missing tooltip modifier: ${id}`);

  return rule;
}

/** Reuse trait payload formatting while keeping each trait's explanation and scalar labels locally authored. */
export function traitTooltip(
  description: string,
  facts: TooltipFacts<SkillId> = [],
  effectQualifier = ''
): DescribeSimulationTooltip {
  return (context, entity) => {
    const profile = context.catalog.balanceProfilesById.get(entity.id);
    const effects = simulationEffectFacts(profile?.effects, effectQualifier);
    const custom = typeof facts === 'function' ? facts(context, entity.id) : resolveFacts(context, entity.id, facts);
    return { ...effects, description, facts: [...custom, ...effects.facts, ...simulationFinisherFacts(profile)] };
  };
}

/** Show the invoked skill's recharge in the trait heading alongside its effects in the body. */
export function invokedSkillFacts(context: ProfessionBalanceContext, id: SkillId): TooltipFact[] {
  const skill = requireSkill(context.catalog, id);
  return [
    ...simulationEffectFacts(skill.effects, skill.name).facts,
    ...(skill.cooldown != null && skill.cooldown > 0
      ? [internalCooldownFact(`${skill.name} recharge`, skill.cooldown)]
      : [])
  ];
}

/** Trait explanations combine their own bonuses with live payloads from the skills they invoke. */
export function traitSkillTooltip(
  skillIds: readonly SkillId[],
  description: string,
  facts: TooltipFacts<SkillId> = []
): DescribeSimulationTooltip {
  return (context, entity) => {
    const trait = traitTooltip(description, facts)(context, entity);
    return { ...trait, facts: [...trait.facts, ...skillIds.flatMap((id) => invokedSkillFacts(context, id))] };
  };
}

/** State the simulation outcome without guessing why an unmodeled trait was excluded. */
export const outsideScopeTooltip = traitTooltip('This trait has no effect in the simulation.');

/**
 * Skill-specific wording can augment the selected skill's ordinary declarative payload. The selected catalog supplies
 * the skill, so fact callbacks read it as the owning profession's skill type.
 */
export function skillTooltip<TSkill extends Skill = Skill>(
  description: string,
  facts: TooltipFacts<TSkill, TSkill> = []
): DescribeSimulationTooltip<TSkill> {
  return (context, entity, _specialization, build) => {
    const skill = context.catalog.skillsById.get(entity.id);

    if (!skill) throw new Error(`Missing tooltip skill: ${entity.id}`);

    const effects = simulationEffectFacts(skill.effects);
    const custom = typeof facts === 'function' ? facts(context, skill, build) : resolveFacts(context, skill.id, facts);
    return { ...effects, description, facts: [...effects.facts, ...custom] };
  };
}

/** Formats an explicitly named profile input; the caller supplies its domain meaning and units. */
export function profileFact(
  context: ProfessionBalanceContext,
  id: SkillId,
  field: string,
  name: string,
  format: (value: number) => string = tooltipDecimal
): TooltipFact {
  // Dotted paths are presentation metadata; combat readers receive the attribute key directly.
  const dot = field.indexOf('.');
  const value =
    dot < 0
      ? balanceNumber(context.catalog, id, field)
      : attributeBonusNumber(
          context.catalog,
          id,
          field.slice(dot + 1) as import('#gw2/platform/skills/types.js').SkillAttributeKey,
          field.slice(0, dot)
        );
  // This profile field always gates repeated triggers. Other timing fields can also describe pulses or skill recharge.
  return { name, detail: format(value), ...(field === 'internalCooldown' ? { internalCooldownSeconds: value } : {}) };
}

/** Trait cards move this fact into the heading. Trait descriptions drop it when the cooldown is zero. */
export function internalCooldownFact(name: string, seconds: number): TooltipFact {
  return { name, detail: tooltipSeconds(seconds), internalCooldownSeconds: seconds };
}

/** Some profiles store a trigger cooldown under a field also used for skill recharge or pulse timing. */
export function profileCooldown(name: string, field = 'cooldown'): FactSpec {
  return (context, id) => internalCooldownFact(name, balanceNumber(context.catalog, id, field));
}

/** Resolve a skill fact from the same patched owner used by combat and attribute calculations. */
export function skillFact(
  context: ProfessionBalanceContext,
  id: SkillId,
  field: string,
  name: string,
  format: (value: number) => string = tooltipDecimal
): TooltipFact {
  return { name, detail: format(skillNumber(requireSkill(context.catalog, id), field)) };
}

/** Scalar rules and their named parameters remain the sole owners of patchable modifier inputs. */
export function modifierFact(
  context: ProfessionBalanceContext,
  id: string,
  field: string,
  name: string,
  format: (value: number) => string = tooltipPercent
): TooltipFact {
  const rule = tooltipRule(context, id);
  const value =
    field === 'amount' || field === 'factor' ? tooltipNumber(rule, field) : tooltipNumber(rule.parameters, field);
  return { name, detail: format(value) };
}

/** Display names are cosmetic; matching and source selection always use the authored entity IDs. */
function tooltipEffectName(value: string): string {
  return (
    effectNames.get(value.toLowerCase()) || value.replaceAll('-', ' ').replace(/^\w/, (letter) => letter.toUpperCase())
  );
}

/** Preserve recipient and actor differences when grouping repeated payloads into readable facts. */
function effectContext(effect: SkillEffect, factName: string, actorHeading?: { strikeName: string }): string {
  const audience = effect.audience;
  const parts: string[] = [];

  if (effect.type === 'condition' && effect.target === RECIPIENT.SELF) parts.push('on yourself');

  if (audience?.recipients === RECIPIENT.PARTY) {
    parts.push(
      audience.maximumRecipients == null ? RECIPIENT.PARTY : `up to ${audience.maximumRecipients} party members`
    );

    if (audience.affectsSelf === false) parts.push('excluding yourself');
  } else if (audience?.recipients === RECIPIENT.SUMMONS)
    parts.push(
      audience.affectsSelf === false || effect.actorType === ACTOR.SUMMON
        ? 'your companions'
        : 'you and your companions'
    );
  else if (audience?.recipients === RECIPIENT.SELF)
    parts.push(effect.actorType === ACTOR.SUMMON ? 'on the companion' : 'on yourself');

  if (effect.actorType === ACTOR.SUMMON && !actorHeading) parts.push('companion effect');

  // Packet names distinguish variants, but repeating the displayed effect name adds no information.
  // Generic component keys address patches; only meaningful variant names belong in displayed facts.
  if (
    effect.name &&
    effect.name !== 'Strike' &&
    !(effect.type === 'strike' && effect.name === actorHeading?.strikeName) &&
    tooltipEffectName(effect.name).toLowerCase() !== factName.toLowerCase()
  )
    parts.push(effectNames.get(effect.name.toLowerCase()) ?? effect.name);

  if (typeof effect.packetLabel === 'string') parts.push(effect.packetLabel);

  return parts.join(' · ');
}

/** Format declarative payloads only; repeated applications retain their individual stack counts and durations. */
export function simulationEffectFacts(
  effects: readonly SkillEffect[] = [],
  context = '',
  actorHeading?: { strikeName: string }
): SimulationTooltip {
  const facts = new Map<string, TooltipFact>();
  let incomplete = false;
  const add = (effect: SkillEffect, name: string, detail: string, stacks?: number) => {
    const rawName = name;
    name = tooltipEffectName(rawName);
    // Exact ID or display-name icons take precedence over the declaration's generic icon.
    const icon = MODIFIER_EFFECT_ICONS[rawName] || MODIFIER_EFFECT_ICONS[name] || effect.icon;
    const qualifier = [context, effectContext(effect, name, actorHeading)].filter(Boolean).join(' · ');
    const fullDetail = [detail, qualifier].filter(Boolean).join(' - ');
    const key = JSON.stringify([name, fullDetail, stacks, effect.sourceId, effect.actorType, effect.audience]);
    const applications = effect.applications ?? 1;
    const previous = facts.get(key);
    facts.set(key, {
      name,
      detail: fullDetail,
      icon,
      stacks,
      applications: (previous?.applications ?? 0) + applications
    });
  };

  // Flat-damage timelines retain each tick's formula and inherited defaults; identical packets share an application count.
  for (const effect of effects.flatMap<SkillEffect>((effect) =>
    effect.type === 'strike' &&
    effect.ticks &&
    [effect, ...effect.ticks].some(
      (packet) => packet.flatDamage != null || packet.flatStrikeBase != null || packet.flatStrikePowerCoeff != null
    )
      ? effect.ticks.map((tick) => ({ ...effect, ...tick, ticks: undefined, hits: 1 }))
      : [effect]
  )) {
    // Markers carry no direct payload; skill tooltips collect their combo facts separately.
    if (effect.type === 'custom' && effect.eventType === 'marker') continue;

    if (effect.type === 'strike') {
      const coefficient =
        effect.ticks?.reduce((sum, tick) => sum + tooltipNumber(tick, 'coefficient'), 0) ?? effect.coefficient;
      const hits = effect.ticks?.length ?? effect.hits ?? 1;
      const detail = [
        coefficient != null &&
        (coefficient !== 0 ||
          (effect.flatDamage == null && effect.flatStrikeBase == null && effect.flatStrikePowerCoeff == null))
          ? `${tooltipDecimal(coefficient)} coefficient${hits > 1 ? ' total' : ''}`
          : '',
        effect.flatDamage != null ? `${tooltipDecimal(effect.flatDamage)} flat damage` : '',
        effect.flatStrikeBase != null ? `${tooltipDecimal(effect.flatStrikeBase)} base damage` : '',
        effect.flatStrikePowerCoeff != null ? `${tooltipDecimal(effect.flatStrikePowerCoeff)} × power` : '',
        effect.flatStrikeMultiplier != null ? `${tooltipDecimal(effect.flatStrikeMultiplier)}× flat damage` : '',
        hits > 1 ? `${hits} hits` : '',
        effect.canCrit === false ? 'cannot critically strike' : effect.forceCrit ? 'always critically strikes' : ''
      ]
        .filter(Boolean)
        .join(' · ');

      if (detail) add(effect, 'Strike damage', detail);
      else incomplete = true;
    } else if (effect.type === 'condition') {
      for (const condition of effect.ticks || [effect]) {
        if (!condition.condition) {
          incomplete = true;
          continue;
        }

        const stacks = condition.stacks ?? 1;
        const duration = condition.duration;
        add(effect, condition.condition, duration == null ? '' : `${tooltipDecimal(duration)}s`, stacks);

        if (duration == null) incomplete = true;
      }
    } else if (effect.type === 'boon' || effect.type === 'buff') {
      const name = effect.boon || effect.kind || effect.name;

      if (!name) {
        incomplete = true;
        continue;
      }

      const stacks = effect.stacks ?? 1;
      // Only intensity-stacking boons need stack counts; other boons show their duration and recipients.
      const showStacks = !isStandardBoon(name) || [BOON.MIGHT, BOON.STABILITY].some((boon) => boon === name);
      // Attribute buffs store their point bonus in stacks; presenting those points as stack counts is misleading.
      const attribute =
        effect.type === 'buff' &&
        [
          'power',
          'precision',
          'toughness',
          'vitality',
          'ferocity',
          'conditionDamage',
          'healingPower',
          'concentration',
          'expertise'
        ].includes(name);
      add(
        effect,
        name,
        [
          attribute ? `${stacks > 0 ? '+' : ''}${stacks} points` : '',
          showStacks && effect.allyStacks != null && effect.allyStacks !== stacks
            ? `${stacks} on yourself · ${effect.allyStacks} on each ally`
            : '',
          `${tooltipDecimal(tooltipNumber(effect, 'duration'))}s`
        ]
          .filter(Boolean)
          .join(' · '),
        showStacks && !attribute ? stacks : undefined
      );
    } else if (effect.type === 'control') {
      // Name the disable directly while retaining its application count and context.
      add(effect, effect.controlKind || 'Control', '');
    } else if (effect.type === 'aura') {
      // Show the skill's base duration and recipients before traits modify the grant.
      add(effect, effect.aura, `${tooltipDecimal(tooltipNumber(effect, 'duration'))}s`);
    } else if (effect.type === 'custom' && effect.eventType === 'resource') {
      add(
        effect,
        tooltipEffectName(String(effect.event.resource)),
        `${tooltipDecimal(tooltipNumber(effect.event, 'amount'))} gained`
      );
    } else if (effect.type === 'custom' && effect.eventType === 'proc' && effect.event.procType === 'boon-extension') {
      add(effect, 'Boon extension', `${tooltipDecimal(tooltipNumber(effect.event, 'duration'))}s`);
    } else incomplete = true;
  }

  return { description: '', facts: [...facts.values()], incomplete };
}

/** Ordinary descriptions summarize declared effects; skill overrides retain their locally authored explanations. */
export function ordinarySkillDescription(skill: Skill): string {
  const effects = skill.effects || [];
  const sentences: string[] = [];
  const strikes = effects.filter((effect) => effect.type === 'strike');

  if (strikes.length) {
    const hits = strikes.reduce(
      (sum, effect) => sum + (effect.ticks?.length ?? effect.hits ?? 1) * (effect.applications ?? 1),
      0
    );
    const subject = strikes.every((effect) => effect.actorType === ACTOR.SUMMON) ? 'Your companion strikes' : 'Strike';
    sentences.push(`${subject} your target${hits > 1 ? ' repeatedly' : ''}.`);
  }

  for (const self of [false, true]) {
    const names = [
      ...new Set(
        effects
          .filter((effect) => effect.type === 'condition' && (effect.target === RECIPIENT.SELF) === self)
          .flatMap((effect) =>
            effect.type === 'condition'
              ? (effect.ticks || [effect]).flatMap((condition) =>
                  condition.condition ? [tooltipEffectName(condition.condition)] : []
                )
              : []
          )
      )
    ];

    if (names.length) sentences.push(`${self ? 'Apply to yourself' : 'Inflict'} ${effectListFormat.format(names)}.`);
  }

  if (effects.some((effect) => effect.type === 'boon'))
    sentences.push('Grant the listed boons to the recipients shown below.');

  if (effects.some((effect) => effect.type === 'buff')) sentences.push('Apply the listed combat effects.');

  if (effects.some((effect) => effect.type === 'aura'))
    sentences.push('Grant the listed auras to the recipients shown below.');

  // Name each declared disable so the description explains the action rather than its internal event category.
  const controls = [...new Set(effects.flatMap((effect) => (effect.type === 'control' ? [effect.controlKind] : [])))];
  const controlVerbs: Readonly<Record<string, string>> = {
    daze: 'Daze',
    fear: 'Inflict fear on',
    float: 'Float',
    knockback: 'Knock back',
    knockdown: 'Knock down',
    launch: 'Launch',
    pull: 'Pull',
    push: 'Push',
    sink: 'Sink',
    stun: 'Stun',
    taunt: 'Taunt'
  };
  for (const control of controls)
    sentences.push(
      control && controlVerbs[control]
        ? `${controlVerbs[control]} your target.`
        : 'Apply a control effect to your target.'
    );

  if (effects.some((effect) => effect.type === 'custom' && effect.eventType === 'resource'))
    sentences.push('Gain the listed resources.');

  return sentences.join(' ') || 'The simulator lists no direct damage or status effects for this action.';
}

/** Collect skill and packet combo facts, keeping custom field durations when the tooltip supplies them. */
export function simulationComboFacts(skill: Skill, model: SimulationTooltip): TooltipFact[] {
  const facts: TooltipFact[] = [];
  const comboFields = [
    ...(skill.comboFields || []),
    ...(skill.effects || []).flatMap((effect) => effect.comboFields || [])
  ];
  for (const field of new Map(comboFields.map((field) => [JSON.stringify(field), field])).values()) {
    // Custom field facts own their durations so base facts cannot contradict a selected trait or variant.
    if (
      model.facts.some((fact) => fact.name === 'Combo field' && fact.detail.split(' · ')[0] === field.fieldType) ||
      model.factTabs?.some((tab) =>
        tab.facts.some((fact) => fact.name === 'Combo field' && fact.detail.split(' · ')[0] === field.fieldType)
      )
    )
      continue;

    facts.push({
      name: 'Combo field',
      detail: `${String(field.fieldType)}${typeof field.duration === 'number' ? ` · ${tooltipDecimal(field.duration)}s` : ''}`
    });
  }

  return [...facts, ...simulationFinisherFacts(skill)];
}

/** A trait or delayed follow-up can own a finisher on its effect or on one strike within it. */
export function simulationFinisherFacts(payload?: Pick<Skill, 'effects' | 'comboFinishers'>): TooltipFact[] {
  const comboFinishers = [
    ...(payload?.comboFinishers || []),
    ...(payload?.effects || []).flatMap((effect) => [
      ...(effect.comboFinishers || []),
      // Explicit strike packets can own finishers independently of their enclosing effect.
      ...(effect.type === 'strike' || effect.type === 'condition'
        ? (effect.ticks || []).flatMap((tick) => tick.comboFinishers || [])
        : [])
    ])
  ];
  // Group identical displayed finishers so per-tick attempt IDs do not produce repeated tooltip rows.
  const finisherFacts = new Map<string, TooltipFact>();
  for (const finisher of comboFinishers) {
    // Only projectile finishers expose a chance; other finisher types are guaranteed by their type.
    const detail = `${String(finisher.finisherType)}${finisher.finisherType === COMBO_FINISHER.PROJECTILE && typeof finisher.chance === 'number' ? ` · ${tooltipDecimal(finisher.chance * 100)}% chance` : ''}`;
    finisherFacts.set(detail, {
      name: 'Combo finisher',
      detail,
      applications: (finisherFacts.get(detail)?.applications ?? 0) + Number(finisher.attempts ?? 1)
    });
  }

  return [...finisherFacts.values()];
}

/** Generic skills describe only modeled payloads; profession functions supply conditional and skill-specific prose. */
export function describeSimulationSkill(
  context: ProfessionBalanceContext,
  skill: Skill,
  presentation: ProfessionTooltips,
  build?: TooltipBuild
): SimulationTooltip {
  presentation = resolveTooltips(context, presentation);

  // Selector tooltips expose each concrete payload in a labeled tab, including its own recharge and damage.
  if (skill.selector)
    return {
      description: presentation.skills?.[skill.id]?.(context, skill, undefined, build).description ?? skill.name,
      facts: [],
      factTabs: Object.keys(skill.selector).map((label) => ({
        label,
        facts: describeSimulationSkill(context, displayedSkill(context.catalog, skill, label), presentation, build)
          .facts
      }))
    };

  const describe = presentation.skills?.[skill.id];
  // Custom descriptions own their packets; only format generic effects when no override handles the skill.
  let model: SimulationTooltip;

  if (describe) model = describe(context, skill, undefined, build);
  else {
    const effects = simulationEffectFacts(skill.effects);
    model = { ...effects, description: ordinarySkillDescription(skill), incomplete: effects.incomplete };
  }

  const facts: TooltipFact[] = [];
  const costs = build ? presentation.skillCosts?.(context, skill, tooltipSelection(context, build)) : undefined;
  const recharge = costs?.cooldown ?? gw2BaseRecharge(skill);
  const ammunition = costs?.ammo ?? skill.ammo ?? 0;

  if (recharge > 0) {
    const rechargeName = ammunition > 0 ? 'ammunition recharge' : 'recharge';
    const name = costs?.cooldown == null ? 'Base ' + rechargeName : ammunition > 0 ? 'Ammunition recharge' : 'Recharge';
    facts.push({ name, detail: tooltipSeconds(recharge) });
  }

  if (ammunition > 0) facts.push({ name: 'Ammunition', detail: tooltipDecimal(ammunition) });

  facts.push(...simulationComboFacts(skill, model));

  const resourceFacts = presentation.skillFacts?.(context, skill, build) ?? [];
  const tooltip = {
    ...model,
    facts: [...facts, ...model.facts, ...resourceFacts]
      .map((fact) =>
        fact.name === 'Base energy cost' && costs?.energyCost != null
          ? { ...fact, name: 'Energy cost', detail: tooltipDecimal(costs.energyCost) }
          : fact
      )
      .map((fact) => ({ ...fact, icon: fact.icon || tooltipFactIcon(fact.name) }))
  };
  const grouped = presentation.groupSkillFacts?.(tooltip, skill, build) ?? tooltip;
  // Keep strike packets and their conditional bonuses together without crossing section or tab boundaries.
  const strikesFirst = (facts: readonly TooltipFact[]) =>
    [...facts].sort(
      (left, right) => Number(/^Strike damage\b/i.test(right.name)) - Number(/^Strike damage\b/i.test(left.name))
    );

  return {
    ...grouped,
    facts: strikesFirst(grouped.facts),
    factSections: grouped.factSections?.map((section) => ({ ...section, facts: strikesFirst(section.facts) })),
    factTabs: grouped.factTabs?.map((tab) => ({ ...tab, facts: strikesFirst(tab.facts) }))
  };
}

/** Every trait must have a reviewed local declaration, including traits outside simulation scope. */
export function describeSimulationTrait(
  context: ProfessionBalanceContext,
  trait: CatalogEntity,
  presentation: ProfessionTooltips,
  specialization = 'Core',
  build?: TooltipBuild
): SimulationTooltip {
  presentation = resolveTooltips(context, presentation);
  const describe = presentation.traits[trait.id];

  if (!describe) throw new Error(`Missing trait tooltip: ${trait.id} (${trait.name})`);

  const model = describe(context, trait, specialization, build);
  // A zero cooldown imposes no trigger limit on either the build card or the modifier reference.
  const activeFacts = (facts: readonly TooltipFact[]) => facts.filter((fact) => fact.internalCooldownSeconds !== 0);
  return {
    ...model,
    facts: activeFacts(model.facts).map((fact) => ({ ...fact, icon: fact.icon || tooltipFactIcon(fact.name) })),
    factTabs: model.factTabs?.map((tab) => ({ ...tab, facts: activeFacts(tab.facts) })),
    factSections: model.factSections?.map((section) => ({ ...section, facts: activeFacts(section.facts) }))
  };
}
