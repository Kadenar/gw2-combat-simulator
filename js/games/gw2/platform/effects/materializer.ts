/** Expands authored effects while preserving scalar overrides and emission-boundary ownership. */
import type { SimulationActorType } from '#gw2/platform/constants.js';
import { effectApplicationCount, validateConditionExpansion } from '#gw2/platform/effects/expansion-budget.js';
import { copyStrikePayload } from '#gw2/platform/effects/strike-payload.js';
import {
  effectTicks,
  type SkillEffect,
  type StrikeEffect,
  type StrikePacketFields,
  type StrikeTick
} from '#gw2/platform/effects/types.js';
import { requireBalanceNumber } from '#gw2/platform/effects/validation.js';
import type { EffectMetadata, MutablePacket, SimulationEventBase } from '#gw2/platform/events/events.js';
import type { Skill, SkillId } from '#gw2/platform/skills/types.js';

/**
 * Effect materialization. Expands one canonical skill effect (strike,
 * condition, control, boon/buff, or custom) into its ordered timed event
 * applications, resolving per-tick timing against the cast start or end. Cast
 * interruption and actual event emission remain scheduler concerns.
 */

export interface EffectEventBase {
  readonly metadata?: EffectMetadata;
  readonly triggeredBy?: string;
  readonly source: string;
  readonly sourceId: SkillId;
  /** Materialized packets inherit the producer's declared actor. */
  readonly actorType: SimulationActorType;
  readonly ownerActorType?: SimulationActorType;
  readonly summonKind?: string;
  /** Identifies the acting companion when sampling its boons. */
  readonly summonOwner?: string;
  readonly skillId?: SkillId | null;
  readonly skillName?: string;
  readonly activationId?: string;
}

interface MaterializedEffectApplication {
  readonly at: number;
  readonly event: SimulationEventBase;
}

/** Producer identity plus the effect-level labels that every packet of one materialized effect shares. */
type EffectPacketBase = MutablePacket<EffectEventBase> & {
  parentSkillName?: string;
  damageBreakdownName?: string;
  icon?: string;
};

interface MaterializeSkillEffectOptions {
  readonly reactionGroup?: number;
  readonly skill: Skill;
  readonly effect: SkillEffect;
  readonly start: number;
  readonly fullEnd: number;
  readonly baseEvent: EffectEventBase;
  readonly skillWeaponFallback?: string;
}

/** Writes formula and presentation overrides into the final packet without intermediate field objects. */
function applyStrikeEventFields(
  source: StrikeEffect | StrikeTick,
  target: { -readonly [K in keyof StrikePacketFields]: StrikePacketFields[K] }
): void {
  copyStrikePayload(source, target);

  if (source.name != null) target.name = source.name;

  // Explicit packet labels separate effects while retaining their casting skill.
  if (source.damageBreakdownName != null) target.damageBreakdownName = source.damageBreakdownName;

  if (source.damageKind != null) target.damageKind = source.damageKind;

  if (source.projectile != null) target.projectile = source.projectile;
}

/** Resolves the first timestamp at which an effect should fire. */
export function effectFirstAt(start: number, fullEnd: number, effect: SkillEffect): number {
  const origin = effect.timingAnchor === 'castStart' ? start : fullEnd;

  const ticks = effectTicks(effect);

  if (ticks?.length) return origin + ticks[0].atMs / 1000;

  if (effect.atMs != null) return origin + effect.atMs / 1000;

  return fullEnd;
}

const validatedFrozenEffects = new WeakMap<
  SkillEffect,
  { readonly count: number; readonly modifierIds: readonly string[] | undefined }
>();

/** Catalog effects are deeply frozen once at build time; cache their validated count and modifier IDs across casts. */
function isDeeplyFrozenEffect(effect: SkillEffect): boolean {
  if (!Object.isFrozen(effect)) return false;

  const ticks = effectTicks(effect);

  if (ticks) {
    if (!Object.isFrozen(ticks)) return false;

    for (let index = 0; index < ticks.length; index += 1) {
      if (!Object.isFrozen(ticks[index])) return false;
    }
  }

  return true;
}

/** Expands one canonical skill effect into its ordered event applications. Cast interruption and actual event emission remain scheduler concerns. */
export function materializeSkillEffectApplications({
  skill,
  effect,
  start,
  fullEnd,
  baseEvent,
  skillWeaponFallback = '',
  reactionGroup
}: MaterializeSkillEffectOptions): readonly MaterializedEffectApplication[] {
  let cached = validatedFrozenEffects.get(effect);

  if (!cached) {
    const label = `${skill.name} (${skill.id}) effect=${effect.type}/${effect.name ?? '<unnamed>'}`;
    // Reject oversized batches before inspecting their packets; procedural callers obey the catalog's numeric contract.
    const count = effectApplicationCount(effect, label);

    if (effect.type === 'strike' || effect.type === 'condition') {
      if (effect.ticks) {
        for (const tick of effect.ticks) requireBalanceNumber(tick.atMs, `${label} tick offset`);
      }

      if (effect.type === 'strike') {
        if (effect.ticks) {
          for (const tick of effect.ticks) requireBalanceNumber(tick.coefficient, `${label} tick coefficient`);
        } else requireBalanceNumber(effect.coefficient ?? 0, `${label} coefficient`);
      } else {
        for (const packet of effect.ticks ?? [effect]) {
          requireBalanceNumber(packet.stacks, `${label} stacks`);
          requireBalanceNumber(packet.duration, `${label} duration`);
        }
      }
    }

    validateConditionExpansion(effect, label);
    const modifiers = effect.type === 'strike' || effect.type === 'condition' ? effect.modifiers : undefined;
    const modifierIds = modifiers?.length ? Object.freeze(modifiers.map((rule) => rule.id)) : undefined;
    cached = { count, modifierIds };

    if (isDeeplyFrozenEffect(effect)) validatedFrozenEffects.set(effect, cached);
  }

  const { count, modifierIds } = cached;
  const firstAt = effectFirstAt(start, fullEnd, effect);
  const origin = effect.timingAnchor === 'castStart' ? start : fullEnd;
  const interval = Math.max(0, effect.intervalMs || 0) / 1000;
  // An explicit tick owns its offset from the anchor; untimed repetitions step from the first packet by the interval.
  const packetAt = (index: number, tick?: { readonly atMs: number }) =>
    tick ? origin + tick.atMs / 1000 : firstAt + (index - 1) * interval;
  const applications: MaterializedEffectApplication[] = [];
  // Summon subtype follows every packet so ownership and clone/phantasm identity remain separate.
  const effectBaseEvent: EffectPacketBase = { ...baseEvent };

  if (effect.summonKind != null) effectBaseEvent.summonKind = effect.summonKind;

  if (effect.summonOwner != null) effectBaseEvent.summonOwner = effect.summonOwner;

  if (effect.skillName != null) effectBaseEvent.skillName = effect.skillName;

  if (effect.parentSkillName != null) effectBaseEvent.parentSkillName = effect.parentSkillName;

  // Conditions and strikes share the authored row label without changing their source skill.
  if (effect.damageBreakdownName != null) effectBaseEvent.damageBreakdownName = effect.damageBreakdownName;

  if (effect.icon != null) effectBaseEvent.icon = effect.icon;

  const hasBaseMetadata = baseEvent.metadata != null;
  const hasEffectMetadata = effect.metadata != null;
  const hasComboFinishers = effect.comboFinishers != null;
  const hasComboFields = effect.comboFields != null;

  if (effect.type === 'strike') {
    const ticks = Array.isArray(effect.ticks) ? effect.ticks : null;
    const hits = count;
    // Simultaneous hits share the coefficient; repeated applications each carry it, one hit per interval.
    const equalCoefficient = (effect.coefficient || 0) / Math.max(1, Math.trunc(effect.hits || 1));
    const strikeName = effect.name || skill.name;
    const skillWeapon = effect.weapon || skill.weapon || skill.skillWeapon || skillWeaponFallback;
    const canCrit = effect.canCrit !== false;
    for (let hitIndex = 1; hitIndex <= hits; hitIndex += 1) {
      const tick = ticks?.[hitIndex - 1];
      const at = packetAt(hitIndex, tick);
      const event: MutablePacket<SimulationEventBase> = {
        ...effectBaseEvent,
        type: 'damage',
        at,
        name: strikeName,
        coefficient: tick ? Number(tick.coefficient) : equalCoefficient,
        hits: 1,
        hitIndex,
        totalHits: hits,
        skillWeapon,
        weaponStrength: effect.weaponStrength,
        weaponStrengthProfileId: effect.weaponStrengthProfileId,
        weaponStrengthSource: effect.weaponStrengthSource,
        canCrit,
        // Preserve effect ownership across ticks without granting these bonuses to sibling packets.
        effectModifierIds: modifierIds
      };

      if (hasBaseMetadata || hasEffectMetadata || tick?.metadata)
        event.metadata = { ...baseEvent.metadata, ...effect.metadata, ...tick?.metadata };

      if (tick?.comboFinishers) event.comboFinishers = tick.comboFinishers;
      else if (hasComboFinishers) event.comboFinishers = effect.comboFinishers;

      if (hasComboFields) event.comboFields = effect.comboFields;

      applyStrikeEventFields(effect, event);

      if (tick) applyStrikeEventFields(tick, event);

      // Stamp after payload overrides so the reaction reference stays the packet's last field, as in other branches.
      if (reactionGroup !== undefined) event.effectReaction = { group: reactionGroup, packet: hitIndex };

      applications.push({ at, event });
    }
  } else if (effect.type === 'condition') {
    // Both authoring forms share packet construction; untimed repetitions still begin at cast completion.
    const ticks = Array.isArray(effect.ticks) ? effect.ticks : null;
    for (let applicationIndex = 1; applicationIndex <= count; applicationIndex += 1) {
      const tick = ticks?.[applicationIndex - 1];
      const packet = tick ?? effect;
      const at = packetAt(applicationIndex, tick);
      const event: MutablePacket<SimulationEventBase> = {
        ...effectBaseEvent,
        at,
        type: 'condition',
        name: effect.name || `${skill.name} - ${packet.condition}`,
        condition: packet.condition,
        stacks: Number(packet.stacks),
        duration: Number(packet.duration),
        applicationIndex,
        totalApplications: count,
        // A condition carries only its own rules, clearing any identities inherited from the source event.
        effectModifierIds: modifierIds
      };

      if (tick?.damageKind != null) event.damageKind = tick.damageKind;
      else if (effect.damageKind != null) event.damageKind = effect.damageKind;

      if (tick?.projectile != null) event.projectile = tick.projectile;
      else if (effect.projectile != null) event.projectile = effect.projectile;

      if (effect.target != null) event.target = effect.target;

      if (hasBaseMetadata || hasEffectMetadata || tick?.metadata)
        event.metadata = { ...baseEvent.metadata, ...effect.metadata, ...tick?.metadata };

      if (tick?.comboFinishers) event.comboFinishers = tick.comboFinishers;
      else if (hasComboFinishers) event.comboFinishers = effect.comboFinishers;

      if (hasComboFields) event.comboFields = effect.comboFields;

      if (reactionGroup !== undefined) event.effectReaction = { group: reactionGroup, packet: applicationIndex };

      applications.push({ at, event });
    }
  } else if (effect.type === 'control') {
    for (let applicationIndex = 1; applicationIndex <= count; applicationIndex += 1) {
      const at = packetAt(applicationIndex);
      const event: MutablePacket<SimulationEventBase> = {
        ...effectBaseEvent,
        at,
        type: effect.type,
        applicationIndex,
        totalApplications: count
      };

      if (effect.controlKind != null) event.controlKind = effect.controlKind;

      if (hasBaseMetadata || hasEffectMetadata) event.metadata = { ...baseEvent.metadata, ...effect.metadata };

      if (hasComboFinishers) event.comboFinishers = effect.comboFinishers;

      if (hasComboFields) event.comboFields = effect.comboFields;

      if (reactionGroup !== undefined) event.effectReaction = { group: reactionGroup, packet: applicationIndex };

      applications.push({ at, event });
    }
  } else if (effect.type === 'boon' || effect.type === 'buff') {
    const kind = effect.type === 'boon' ? effect.boon : (effect.kind || effect.name || '').toLowerCase();
    const stacks = Math.max(1, effect.stacks || 1);
    const duration = Math.max(0, effect.duration);
    for (let applicationIndex = 1; applicationIndex <= count; applicationIndex += 1) {
      const at = packetAt(applicationIndex);
      const event: MutablePacket<SimulationEventBase> = {
        ...effectBaseEvent,
        at,
        // Boons and generic positive statuses share the timed-buff runtime
        // event; the authored type still controls GW2 boon-duration scaling.
        type: 'buff',
        kind,
        stacks,
        duration
      };

      if (effect.maximumDuration != null) event.maximumDuration = effect.maximumDuration;

      if (count > 1) {
        event.applicationIndex = applicationIndex;
        event.totalApplications = count;
      }

      if (effect.audience) event.audience = effect.audience;

      if (hasBaseMetadata || hasEffectMetadata) event.metadata = { ...baseEvent.metadata, ...effect.metadata };

      if (hasComboFinishers) event.comboFinishers = effect.comboFinishers;

      if (hasComboFields) event.comboFields = effect.comboFields;

      if (reactionGroup !== undefined) event.effectReaction = { group: reactionGroup, packet: applicationIndex };

      applications.push({ at, event });
    }
    // Aura declarations share packet scheduling with custom effects while retaining their typed payload.
    // Only aura and custom remain here, but the explicit check keeps a future effect type from falling into this branch.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  } else if (effect.type === 'aura' || effect.type === 'custom') {
    for (let applicationIndex = 1; applicationIndex <= count; applicationIndex += 1) {
      const at = packetAt(applicationIndex);
      const event: MutablePacket<SimulationEventBase> = {
        ...effectBaseEvent,
        at,
        ...(effect.type === 'aura' ? { aura: effect.aura, duration: effect.duration } : effect.event),
        type: effect.type === 'aura' ? 'aura' : effect.eventType,
        applicationIndex,
        totalApplications: count
      };

      // Preserve native party grants so aura sharing cannot widen them a second time.
      if (effect.type === 'aura' && effect.audience) event.audience = effect.audience;

      if (hasBaseMetadata || hasEffectMetadata) event.metadata = { ...baseEvent.metadata, ...effect.metadata };

      if (hasComboFinishers) event.comboFinishers = effect.comboFinishers;

      if (hasComboFields) event.comboFields = effect.comboFields;

      if (reactionGroup !== undefined) event.effectReaction = { group: reactionGroup, packet: applicationIndex };

      applications.push({ at, event });
    }
  }

  return applications;
}
