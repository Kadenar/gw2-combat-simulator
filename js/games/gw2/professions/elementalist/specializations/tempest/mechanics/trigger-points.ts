import { defineTriggerPoint } from '#gw2/platform/profession-definition/trigger-points.js';
import type {
  ElementalistAttunementSwap,
  ElementalistTransitionDelivery
} from '#gw2/professions/elementalist/core/mechanics/attunement-transition.js';
import type { ElementalistCastCompleted } from '#gw2/professions/elementalist/core/mechanics/trigger-points.js';
import { ELEMENTALIST_TRAIT_IDS as TRAIT } from '#gw2/professions/elementalist/data/ids.js';

export type TempestTransition = ElementalistTransitionDelivery<ElementalistAttunementSwap>;

/** Core entry rewards settle before overload traits schedule their accepted cast's timed buffs. */
export const tempestCastStarted = defineTriggerPoint<ElementalistCastCompleted>('elementalist.tempest-cast-started', [
  TRAIT.TRANSCENDENT_TEMPEST,
  TRAIT.LUCID_SINGULARITY
]);

/** Heal rewards precede the completing overload aura, which must settle before the Core Fire-exit reward. */
export const tempestCastCompleting = defineTriggerPoint<ElementalistCastCompleted>(
  'elementalist.tempest-cast-completing',
  [TRAIT.GALE_SONG, TRAIT.UNSTABLE_CONDUIT]
);

/** Shout rewards observe completed overload-specific work. */
export const tempestCastCompleted = defineTriggerPoint<ElementalistCastCompleted>(
  'elementalist.tempest-cast-completed',
  [TRAIT.TEMPESTUOUS_ARIA]
);

/** Normalized attunement transitions grant Water's trait reward after elite mechanic handling. */
export const tempestTransitionObserved = defineTriggerPoint<TempestTransition>(
  'elementalist.tempest-transition-observed',
  [TRAIT.LATENT_STAMINA]
);
