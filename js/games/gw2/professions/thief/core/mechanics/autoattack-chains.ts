import { gw2Time } from '#gw2/platform/combat/clock.js';
import { effectFirstAt } from '#gw2/platform/effects/materializer.js';
import type { AutoattackChainTransitionResult } from '#gw2/platform/execution/autoattack-chains.js';
import type { RuntimeCast } from '#gw2/platform/execution/cast-contracts.js';
import type { SkillId } from '#gw2/platform/skills/types.js';
import type { ThiefRuntime } from '#gw2/professions/thief/core/events.js';
import { THIEF_SKILL_IDS as ID } from '#gw2/professions/thief/data/ids.js';
import type { ThiefSkill } from '#gw2/professions/thief/types.js';

export const THIEF_CHAIN_EXPIRY = 'thief.autoattack-chain-expire';

// Golem log shows a follow-up at 1.918 s after opener impact and a reset at 2.082 s.
// Use 2 s as the estimated cutoff.
const AXE_RETENTION_SECONDS = 2;
const SCEPTER_RETENTION_SECONDS = 3;

/** Axe follow-up time starts at the opener's projected impact, including projectile travel on delayed throws. */
function axeFollowupDeadline(cast: RuntimeCast<ThiefSkill>): number {
  const strike = cast.skill.effects?.find((effect) => effect.type === 'strike');

  if (!strike) throw new Error('Spinning Axe requires an opening strike.');

  const impact = effectFirstAt(cast.start, cast.fullEnd, strike) + (cast.command.impactDelayMs ?? 0) / 1000;
  return gw2Time(impact + AXE_RETENTION_SECONDS);
}

/** Only a committed chain step starts a new window. Intervening casts cannot extend the deadline. */
export function transitionThiefAutoattackChain(
  runtime: ThiefRuntime,
  cast: RuntimeCast<ThiefSkill>,
  result: AutoattackChainTransitionResult
): void {
  const root = result.castChainRootId;

  if (!result.committed || (root !== ID.SHADOW_BOLT && root !== ID.SPINNING_AXE_ID_71967)) return;

  const deadlines = runtime.profession.core.autoattackChainDeadlines;

  if (runtime.autoattackController.read(root) === root) {
    delete deadlines[root];
    return;
  }

  const at =
    root === ID.SHADOW_BOLT ? gw2Time(cast.effectiveEnd + SCEPTER_RETENTION_SECONDS) : axeFollowupDeadline(cast);
  deadlines[root] = at;
  runtime.schedule(THIEF_CHAIN_EXPIRY, at, { root, at });
}

/** Ignore stale deadlines after a newer step earns another continuation. */
export function expireThiefAutoattackChain(runtime: ThiefRuntime, data: unknown): void {
  const { root, at } = data as { root: SkillId; at: number };
  const deadlines = runtime.profession.core.autoattackChainDeadlines;

  if (deadlines[root] !== at) return;

  delete deadlines[root];
  runtime.autoattackController.reset([root]);
}
