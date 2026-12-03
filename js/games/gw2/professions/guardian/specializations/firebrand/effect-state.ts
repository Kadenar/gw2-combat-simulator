import { timedEffectState, type BuffStatePolicy, type EffectState } from '#gw2/platform/combat/effect-state.js';
import { RECIPIENT } from '#gw2/platform/constants.js';
import type { MechanicQueriesOf } from '#gw2/platform/profession-definition/mechanic-context.js';
import { firebrandState, type AshesPool } from '#gw2/professions/guardian/specializations/firebrand/state.js';
import type { GuardianRuntime } from '#gw2/professions/guardian/types.js';

/** Only the selected elite supplies its effect policies, using the same caps as its mechanics. */
export function firebrandBuffPolicies(): BuffStatePolicy[] {
  return [{ kind: 'toughness' }, { kind: 'ashes-of-the-just' }];
}

/** Report the charges still held by each recipient through each grant's own expiry. */
export function firebrandEffectStates(runtime: MechanicQueriesOf<GuardianRuntime>): EffectState[] {
  const state = firebrandState.from(runtime.profession);
  const observe = (pool: AshesPool, recipient: string) =>
    timedEffectState(
      'ashes-of-the-just',
      pool.grants.map(({ count, expiresAt }) => ({ stacks: count, expiresAt })),
      null,
      { recipient }
    );
  return [
    observe(state.ashes, RECIPIENT.SELF),
    ...Object.entries(state.alliedAshes).map(([index, pool]) => observe(pool, `ally:${index}`))
  ];
}
