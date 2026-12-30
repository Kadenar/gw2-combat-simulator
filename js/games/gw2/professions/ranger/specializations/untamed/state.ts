import {
  defineProfessionSpecializationState,
  type SpecializationRuntimeState
} from '#gw2/platform/profession-definition/state.js';
import type { Gw2PlanningStateInput } from '#gw2/platform/results/types.js';
import type { RangerConfig } from '#gw2/professions/ranger/types.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import type { ActivationClaims } from '#kernel/execution/activation-claims.js';
import type { Batch } from '#kernel/resources/batch.js';

export type RangerInitialUntamedState = 'Pet' | 'Ranger';

export interface UntamedState {
  rangerUnleashed: boolean;
  ambushReadyUntil: number;
  ambushCastId: string | null;

  ferociousSymbiosisPlayer: Batch;

  biorhythmArmed: boolean;

  untamedActivationClaims: ActivationClaims;
}

function createUntamedState(config: RangerConfig = {}): UntamedState {
  return {
    // Default is Pet unleashed; "Ranger" must be explicitly requested.
    rangerUnleashed: config.initialUntamedState === 'Ranger',
    // Zero means no grant; an armed ambush is available only before its deadline while Ranger is unleashed.
    ambushReadyUntil: 0,
    // A Let Loose reset can supersede the cast before it finishes.
    ambushCastId: null,
    // Player and pet track separate stacks because each cross-triggers the other's buff.
    ferociousSymbiosisPlayer: { count: 0, expiresAt: 0 },
    // Stack expiry never revokes an earned Vow; a new unleash consumes it and replaces the stack cycle.
    biorhythmArmed: false,
    // Keyed by activationId so multi-hit ambush skills only grant Let Loose buffs once per cast.
    untamedActivationClaims: {}
  };
}

export const untamedState = defineProfessionSpecializationState('Untamed', createUntamedState);

/** Hide expired ambush observations without changing live state or reading private activation claims. */
export function projectUntamedPlanningState(input: Gw2PlanningStateInput<SpecializationRuntimeState>) {
  const state = untamedState.from(input.profession);

  return {
    [STATE.RANGER_UNLEASHED]: state.rangerUnleashed,
    [STATE.AMBUSH_READY_UNTIL]: state.ambushReadyUntil > input.time ? state.ambushReadyUntil : 0,
    [STATE.FEROCIOUS_SYMBIOSIS_PLAYER]: state.ferociousSymbiosisPlayer
  };
}
