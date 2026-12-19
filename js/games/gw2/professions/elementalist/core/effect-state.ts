import { timedEffectState, type EffectState } from '#gw2/platform/combat/effect-state.js';
import type { BuffStatePolicy } from '#gw2/platform/combat/effect-state.js';
import { AURA } from '#gw2/platform/constants.js';
import type { MechanicQueriesOf } from '#gw2/platform/profession-definition/mechanic-context.js';
import type { BalanceProfileSource } from '#gw2/platform/skills/balance-profiles.js';
import {
  balanceProfile,
  balanceProfileNumber,
  requireSkill,
  skillNumber
} from '#gw2/platform/skills/balance-profiles.js';
import {
  ELEMENTALIST_SKILL_IDS as ID,
  ELEMENTALIST_TRAIT_IDS as TRAIT
} from '#gw2/professions/elementalist/data/ids.js';
import type { ElementalistRuntime } from '#gw2/professions/elementalist/types.js';

/** Core owns shared weapon and trait effects; selected elites register their own policies. */
export function elementalistBuffPolicies(source: BalanceProfileSource): BuffStatePolicy[] {
  const policies: BuffStatePolicy[] = [
    { kind: 'arcane-lightning', maximumStacks: 1 },
    { kind: 'bountiful-power-active', maximumStacks: 1 },
    { kind: 'fresh-air', maximumStacks: 1 },
    // Allies can receive any combo aura. Repeated grants of the same aura never stack.
    ...Object.values(AURA).map((aura) => ({ kind: aura.toLowerCase(), maximumStacks: 1 })),

    { kind: 'hammer fire orb', maximumStacks: 1 },
    { kind: 'hammer water orb', maximumStacks: 1 },
    { kind: 'hammer air orb', maximumStacks: 1 },
    { kind: 'hammer earth orb', maximumStacks: 1 },

    { kind: 'shattering stone', owner: 'profession' }
  ];
  for (const [kind, id] of [['persisting flames', TRAIT.PERSISTING_FLAMES]] as const) {
    const profile = balanceProfile(source, id);

    if (profile) policies.push({ kind, maximumStacks: balanceProfileNumber(profile, 'maximumStacks') });
  }

  return policies;
}

/** Observe existing charge and timed-stack owners so replacement, consumption, and refresh need no report replay. */
export function elementalistEffectStates(runtime: MechanicQueriesOf<ElementalistRuntime>): EffectState[] {
  const stone = runtime.profession.core.shatteringStone;
  const effects = [
    timedEffectState(
      'shattering stone',
      [{ stacks: stone.count, expiresAt: stone.expiresAt }],
      skillNumber(requireSkill(runtime.helpers, ID.SHATTERING_STONE), 'maximumStacks')
    )
  ];
  return effects;
}
