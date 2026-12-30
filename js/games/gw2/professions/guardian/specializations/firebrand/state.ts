import { createDiscreteResourceClock, type DiscreteResourceClock } from '#gw2/platform/combat/resources/clock.js';
import type { ProcActivation } from '#gw2/platform/effects/emission.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import {
  defineProfessionSpecializationState,
  type SpecializationRuntimeState
} from '#gw2/platform/profession-definition/state.js';
import type { Gw2PlanningStateInput } from '#gw2/platform/results/types.js';
import type { BalanceProfileSource } from '#gw2/platform/skills/balance-profiles.js';
import { firebrandPageTuning } from '#gw2/professions/guardian/specializations/firebrand/traits/page-tuning.js';
import type { GuardianConfig, GuardianVirtue } from '#gw2/professions/guardian/types.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { clamp } from '#kernel/core/numeric.js';
import type { Batch } from '#kernel/resources/batch.js';

/** Each grant retains its expiry. Spending arms the recipient's cooldown across all grants. */
export interface AshesPool<T extends Batch = Batch> {
  grants: T[];
  readyAt: number;
}

export interface AshesGrant extends Batch {
  source: { priority: number; skillName: string; name: string; traitId?: string; proc?: ProcActivation };
}

export interface AlliedAshesGrant extends AshesGrant {
  cause: Gw2ResolverEvent | null;
  activationId?: string;
  triggeredBy?: string;
}

export interface GuardianFirebrandState {
  activeTome: string;
  /** Tome activation suppresses passives independently of the skill cooldown controller. */
  tomeDormantReadyAt: Record<GuardianVirtue, number>;
  tomePages: DiscreteResourceClock;
  ashes: AshesPool<AshesGrant>;
  alliedAshes: Record<number, AshesPool<AlliedAshesGrant>>;
  swiftScholarTome: string;
  swiftScholarCount: number;
}

/** Initializes independent resource storage from the profiles supplied by module composition. */
function createFirebrandState(profileContext: {
  readonly config: GuardianConfig;
  readonly catalog: BalanceProfileSource;
}): GuardianFirebrandState {
  const { maximum, initial, interval } = firebrandPageTuning(profileContext);
  const pages = clamp(initial, 0, maximum);
  return {
    activeTome: '',
    tomeDormantReadyAt: { justice: 0, resolve: 0, courage: 0 },
    tomePages: {
      ...createDiscreteResourceClock(pages),
      maximum,
      interval,
      nextAt: pages < maximum && interval > 0 ? interval : Infinity
    },
    ashes: { grants: [], readyAt: 0 },
    alliedAshes: {},
    swiftScholarTome: '',
    swiftScholarCount: 0
  };
}

export const firebrandState = defineProfessionSpecializationState('Firebrand', createFirebrandState);

/** Select public fields without mutating their owner; the planning observer detaches the result. */
export function projectFirebrandPlanningState(input: Gw2PlanningStateInput<SpecializationRuntimeState>) {
  const state = firebrandState.from(input.profession);
  return {
    [STATE.ACTIVE_TOME]: state.activeTome,
    [STATE.TOME_PAGES]: state.tomePages,
    [STATE.ASHES]: {
      readyAt: state.ashes.readyAt,
      grants: state.ashes.grants.map(({ count, expiresAt }) => ({ count, expiresAt }))
    },
    [STATE.VIRTUE_READY_AT]: state.tomeDormantReadyAt,
    [STATE.SWIFT_SCHOLAR_COUNT]: state.swiftScholarCount
  };
}
