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
import { MESMER_TRAIT_IDS as TRAIT } from '#gw2/professions/mesmer/data/ids.js';
import { MESMER_MIRAGE_AMBUSH_SKILLS } from '#gw2/professions/mesmer/specializations/mirage/skills/index.js';
import type { MesmerAmbushAttack, MesmerRuntime } from '#gw2/professions/mesmer/types.js';

// Logged dagger, axe, and staff clones share these delays between a cloak and their ambush. The remaining weapons reuse them.
const CLONE_RESPONSE_MS = { idle: 160, attacking: 560, ambushing: 1080 } as const;
const CLONE_AMBUSH_RECOVERY_MS = 80;

// The clone releases these projectiles before they land. Other ambushes strike as they release.
const CLONE_AMBUSH_TRAVEL_MS: Readonly<Record<string, number>> = {
  [WEAPON.AXE]: 40,
  [WEAPON.DAGGER]: 40,
  [WEAPON.STAFF]: 80
};

export interface CloneAmbushRelease {
  readonly skillId: number;
  readonly cloneId: number;
  readonly delivery: EffectDelivery;
  readonly start: number;
  readonly until: number;
}

/** Cloak cancels an autoattack or another ambush. A clone finishing Symmetry keeps one pending command. */
export function queueCloneAmbush(
  runtime: MesmerRuntime,
  clone: MesmerClone,
  at: number,
  delivery: EffectDelivery
): void {
  // Weapons without an ambush keep autoattacking.
  if (!MESMER_MIRAGE_AMBUSH_SKILLS[clone.weapon]) return;

  const actions = clone.actions;
  const queued = actions.queuedAmbush;
  const expires = gw2Time(at + balanceNumber(runtime.helpers, TRAIT.MIRAGE_CLOAK, 'durationPerTier'));
  actions.queuedAmbush = { expires, delivery };

  if (queued) return;

  // Interrupting a swing takes longer than responding from idle. Replacing an ambush also delays the next launch.
  const idleMs = clone.weapon === WEAPON.AXE ? axeCloneTiming.responseMs : CLONE_RESPONSE_MS.idle;
  const responseMs =
    at < actions.ambushUntil
      ? CLONE_RESPONSE_MS.ambushing
      : at >= actions.nextActionAt
        ? CLONE_RESPONSE_MS.attacking
        : idleMs;
  actions.ambushUntil = 0;
  actions.nextActionAt = gw2Time(Math.max(at, actions.symmetryUntil) + responseMs / 1000);
  runtime.schedule('mesmer.mirage.start-clone-ambush', actions.nextActionAt, clone.id, {
    id: mesmerCloneOwnerId(clone.id),
    generation: 0
  });
}

/** A later Symmetry command can delay a queued ambush. Only the owner can start its ambush. */
export function startCloneAmbush(runtime: MesmerRuntime, cloneId: number): void {
  const clone = runtime.profession.core.clones.find((candidate) => candidate.id === cloneId);

  if (!clone) return;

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

  const skillId = MESMER_MIRAGE_AMBUSH_SKILLS[clone.weapon].id;
  const { castTimeMs, damageAtMs } = (requireSkill(runtime.helpers, skillId) as MesmerAmbushAttack).clone;
  const until = gw2Time(start + castTimeMs! / 1000);
  const recoveryMs = clone.weapon === WEAPON.AXE ? axeCloneTiming.responseMs : CLONE_AMBUSH_RECOVERY_MS;
  actions.ambushUntil = until;
  actions.nextActionAt = gw2Time(until + recoveryMs / 1000);
  const release: CloneAmbushRelease = { cloneId, skillId, delivery, start, until };
  const releaseMs = (damageAtMs ?? castTimeMs!) - (CLONE_AMBUSH_TRAVEL_MS[clone.weapon] ?? 0);
  runtime.schedule('mesmer.mirage.release-clone-ambush', gw2Time(start + releaseMs / 1000), release, owner);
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
