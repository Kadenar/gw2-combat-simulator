import { skillForEvent } from '#gw2/platform/combat/query/runtime-query.js';
import { requireOwnedComboDescriptors } from '#gw2/platform/combos/ownership.js';
import type { ComboFieldSelectionAnchor } from '#gw2/platform/combos/types.js';
import {
  normalizeComboFieldSelectionAnchor,
  normalizeComboFieldType,
  normalizeComboFinisherType
} from '#gw2/platform/combos/validation.js';
import type { ComboFieldType, ComboFinisherType, SimulationActorType } from '#gw2/platform/constants.js';
import { effectTicks, type SkillEffect } from '#gw2/platform/effects/types.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';
import type { CanonicalCatalog } from '#gw2/platform/skills/types.js';
import { boundedNumber } from '#kernel/core/numeric.js';
import type { UnvalidatedFields } from '#kernel/core/unvalidated.js';

/** Normalizes canonical combo descriptors without observing combat state or predicting outcomes. */
interface OwnedFieldDescriptor extends UnvalidatedFields {
  readonly ownerId: string;
  readonly fieldType: ComboFieldType;
  readonly startMs: number;
  readonly startAnchor: 'castStart' | 'castEnd' | 'event';
  readonly duration: number;
  readonly inclusiveExpiry?: boolean;
  readonly ownerActorType?: SimulationActorType;
}

interface OwnedFinisherDescriptor extends UnvalidatedFields {
  readonly ownerId: string;
  readonly finisherType: ComboFinisherType;
  readonly fieldSelectionAnchor?: ComboFieldSelectionAnchor;
  readonly chance: number;
  readonly attempts: number;
  readonly applications: number;
  readonly successfulCombos: number;
}

const EMPTY_FIELD_DESCRIPTORS: readonly OwnedFieldDescriptor[] = Object.freeze([]);
const EMPTY_FINISHER_DESCRIPTORS: readonly OwnedFinisherDescriptor[] = Object.freeze([]);
const skillHasEffectFinishers = new WeakMap<readonly SkillEffect[], boolean>();

export function fieldDescriptors(catalog: CanonicalCatalog, event: SimulationEvent): readonly OwnedFieldDescriptor[] {
  // Most packets declare no runtime fields and only actions inherit skill-level fields; avoid skill lookups and allocations.
  if (event.comboFields === undefined && event.type !== 'action') return EMPTY_FIELD_DESCRIPTORS;

  const descriptors = event.comboFields !== undefined ? event.comboFields : skillForEvent(catalog, event)?.comboFields;

  if (descriptors === undefined || (Array.isArray(descriptors) && descriptors.length === 0))
    return EMPTY_FIELD_DESCRIPTORS;

  // Runtime-generated declarations must satisfy the same ownership contract as catalog data.
  return requireOwnedComboDescriptors(
    descriptors,
    `${event.type} skill=${event.skillId ?? event.sourceId} comboFields`
  ).map((raw) => ({
    ...raw,
    ownerId: raw.ownerId,
    fieldType: normalizeComboFieldType(raw.fieldType),
    startMs: Math.max(0, Number(raw.startMs || 0)),
    startAnchor:
      raw.startAnchor === 'castEnd'
        ? 'castEnd'
        : raw.startAnchor === 'castStart'
          ? 'castStart'
          : event.type === 'action'
            ? 'castStart'
            : 'event',
    duration: Number(raw.duration)
  }));
}

function hasEffectFinishers(effects: readonly SkillEffect[] | undefined): boolean {
  if (!effects?.length) return false;

  const cached = skillHasEffectFinishers.get(effects);

  if (cached !== undefined) return cached;

  const found = effects.some(
    (effect) =>
      Array.isArray(effect.comboFinishers) ||
      Boolean(effectTicks(effect)?.some((tick) => Array.isArray(tick.comboFinishers)))
  );
  skillHasEffectFinishers.set(effects, found);
  return found;
}

export function finisherDescriptors(
  catalog: CanonicalCatalog,
  event: SimulationEvent
): readonly OwnedFinisherDescriptor[] {
  // Only actions and damaging hits can inherit skill-level finishers when the event has none of its own.
  if (event.comboFinishers === undefined && event.type !== 'action' && event.type !== 'damage')
    return EMPTY_FINISHER_DESCRIPTORS;

  let descriptors: unknown;

  if (event.comboFinishers !== undefined) {
    descriptors = event.comboFinishers;
  } else {
    const skill = skillForEvent(catalog, event);

    if (!Array.isArray(skill?.comboFinishers) || !skill.comboFinishers.length || hasEffectFinishers(skill.effects))
      return EMPTY_FINISHER_DESCRIPTORS;

    const sourceMatches = event.sourceId === skill.id;
    const actionWithoutStrikes = event.type === 'action' && !skill.effects?.some((effect) => effect.type === 'strike');
    const damagingPacket = event.type === 'damage' && (event.coefficient || 0) > 0;

    if (!sourceMatches || (!actionWithoutStrikes && !damagingPacket)) return EMPTY_FINISHER_DESCRIPTORS;

    descriptors = skill.comboFinishers;
  }

  if (Array.isArray(descriptors) && descriptors.length === 0) return EMPTY_FINISHER_DESCRIPTORS;

  return requireOwnedComboDescriptors(
    descriptors,
    `${event.type} skill=${event.skillId ?? event.sourceId} comboFinishers`
  ).map((raw) => ({
    ...raw,
    ownerId: raw.ownerId,
    finisherType: normalizeComboFinisherType(raw.finisherType),
    fieldSelectionAnchor: normalizeComboFieldSelectionAnchor(raw.fieldSelectionAnchor),
    chance: boundedNumber(raw.chance ?? 1, 1, 0, 1),
    attempts: Math.max(1, Math.trunc(Number(raw.attempts ?? 1))),
    applications: Math.max(1, Math.trunc(Number(raw.applications ?? 1))),
    successfulCombos: Math.max(1, Math.trunc(Number(raw.successfulCombos ?? 1)))
  }));
}

export function fieldAt(event: SimulationEvent, descriptor: OwnedFieldDescriptor) {
  const baseAt = descriptor.startAnchor === 'castEnd' ? Number(event.endsAt ?? event.at) : event.at;
  return baseAt + descriptor.startMs / 1000;
}
