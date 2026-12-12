import { gw2Time } from '#gw2/platform/combat/clock.js';
import { CONDITION, WEAPON } from '#gw2/platform/constants.js';
import type { EffectDelivery } from '#gw2/platform/effects/emission.js';
import type { BoonEffect, ConditionEffect } from '#gw2/platform/effects/types.js';
import { requireCanonicalSkillEffects } from '#gw2/platform/effects/validation.js';
import type { SkillSource } from '#gw2/platform/skills/balance-profiles.js';
import { balanceNumber, requireEffect, requireSkill } from '#gw2/platform/skills/balance-profiles.js';
import type { SkillId } from '#gw2/platform/skills/types.js';
import { mesmerCloneOwnerId } from '#gw2/professions/mesmer/core/mechanics/illusions/identity.js';
import type { MesmerClone } from '#gw2/professions/mesmer/core/mechanics/illusions/types.js';
import { axeCloneTiming } from '#gw2/professions/mesmer/core/skills/weapons/axe-clone.js';
import { MESMER_SKILL_IDS as ID, MESMER_TRAIT_IDS as TRAIT } from '#gw2/professions/mesmer/data/ids.js';
import type { MesmerAmbushAttack, MesmerRuntime } from '#gw2/professions/mesmer/types.js';

// Delays describe the clone's current action. Projectile travel and animation recovery run independently.
function cloneAmbushTiming(weapon: string) {
  return weapon === WEAPON.STAFF
    ? { skill: ID.CHAOS_VORTEX, responseMs: 160, releaseMs: 1000, recoveryMs: 80 }
    : {
        skill: ID.IMAGINARY_AXES,
        responseMs: axeCloneTiming.responseMs,
        releaseMs: 440,
        recoveryMs: axeCloneTiming.responseMs
      };
}

export interface CloneProjectileAmbushRelease {
  readonly skillId: number;
  readonly cloneId: number;
  readonly delivery: EffectDelivery;
  readonly start: number;
  readonly until: number;
}

/** Cloak cancels an autoattack or another ambush. A clone finishing Symmetry keeps one pending command. */
export function queueCloneProjectileAmbush(
  runtime: MesmerRuntime,
  clone: MesmerClone,
  at: number,
  delivery: EffectDelivery
): void {
  const actions = clone.actions;

  if (!actions) return;

  const queued = actions.queuedAmbush;
  const expires = gw2Time(at + balanceNumber(runtime.helpers, TRAIT.MIRAGE_CLOAK, 'durationPerTier'));
  actions.queuedAmbush = { expires, delivery };

  if (queued) return;

  // Interrupting a swing takes longer than responding from idle. Replacing an ambush also delays the next launch.
  const timing = cloneAmbushTiming(clone.weapon);
  const responseMs = at < actions.ambushUntil ? 1080 : at >= actions.nextActionAt ? 560 : timing.responseMs;
  actions.ambushUntil = 0;
  actions.nextActionAt = gw2Time(Math.max(at, actions.symmetryUntil) + responseMs / 1000);
  runtime.schedule('mesmer.mirage.start-clone-ambush', actions.nextActionAt, clone.id, {
    id: mesmerCloneOwnerId(clone.id),
    generation: 0
  });
}

/** A later Symmetry command can delay a queued ambush. Only the owner can launch its projectile. */
export function startCloneProjectileAmbush(runtime: MesmerRuntime, cloneId: number): void {
  const clone = runtime.profession.core.clones.find((candidate) => candidate.id === cloneId);

  if (!clone?.actions) return;

  const actions = clone.actions;

  if (!actions.queuedAmbush) return;

  const start = runtime.time;
  const owner = { id: mesmerCloneOwnerId(cloneId), generation: 0 };

  if (start < actions.nextActionAt) {
    runtime.schedule('mesmer.mirage.start-clone-ambush', actions.nextActionAt, cloneId, owner);
    return;
  }

  const { expires, delivery } = actions.queuedAmbush;
  delete actions.queuedAmbush;

  if (start >= expires) return;

  const timing = cloneAmbushTiming(clone.weapon);
  const ambush = requireSkill(runtime.helpers, timing.skill) as MesmerAmbushAttack;
  const until = gw2Time(start + ambush.clone.castTimeMs! / 1000);
  actions.ambushUntil = until;
  actions.nextActionAt = gw2Time(until + timing.recoveryMs / 1000);
  const release: CloneProjectileAmbushRelease = { cloneId, skillId: timing.skill, delivery, start, until };
  runtime.schedule('mesmer.mirage.release-clone-ambush', gw2Time(start + timing.releaseMs / 1000), release, owner);
}

// Merge Mirage skill status effects into the base skill while preserving
// explicit skill overrides and packet ordering.
function ambushStatuses<T extends 'condition' | 'boon'>(
  profile: MesmerAmbushAttack,
  type: T,
  source: 'Player' | 'Clone'
): (T extends 'condition' ? ConditionEffect : BoonEffect)[] {
  // Keep selected effects canonical so runtime expansion retains patched payloads and metadata.
  return requireCanonicalSkillEffects(profile).filter(
    (effect) => effect.type === type && effect.source === source
  ) as (T extends 'condition' ? ConditionEffect : BoonEffect)[];
}

/** Applies the active Mirage ambush skill to its runtime attack definition. */
export function mesmerSelectedAmbush(source: SkillSource, id: SkillId): MesmerAmbushAttack {
  const attack = requireSkill(source, id) as MesmerAmbushAttack;
  const profile = attack;
  const playerStrike = requireEffect(profile, 'strike', 'Player attack');
  const cloneStrike = requireEffect(profile, 'strike', 'Clone attack');
  const vulnerability = attack.hasVulnerability
    ? requireEffect(attack, 'condition', CONDITION.VULNERABILITY)
    : undefined;
  return {
    ...attack,
    player: {
      castTimeMs: attack.player.castTimeMs,
      damageAtMs: attack.player.damageAtMs,
      statusAtMs: attack.player.statusAtMs,
      ...playerStrike,
      conditions: ambushStatuses(profile, 'condition', 'Player'),
      boons: ambushStatuses(profile, 'boon', 'Player')
    },
    clone: {
      castTimeMs: attack.clone.castTimeMs,
      damageAtMs: attack.clone.damageAtMs,
      ...cloneStrike,
      conditions: ambushStatuses(profile, 'condition', 'Clone'),
      boons: ambushStatuses(profile, 'boon', 'Clone')
    },
    vulnerability: vulnerability
      ? { duration: Number(vulnerability.duration), stacks: Number(vulnerability.stacks) }
      : undefined
  };
}
