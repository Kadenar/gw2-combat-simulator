import type { SimulationEvent } from '#gw2/platform/events/events.js';
import { defineTriggerPoint } from '#gw2/platform/profession-definition/trigger-points.js';
import type {
  ElementalistEntryTransition,
  ElementalistTransitionDelivery
} from '#gw2/professions/elementalist/core/mechanics/attunement-transition.js';
import type { ElementalistCastCompleted } from '#gw2/professions/elementalist/core/mechanics/trigger-points.js';
import { ELEMENTALIST_TRAIT_IDS as TRAIT } from '#gw2/professions/elementalist/data/ids.js';

export interface EvokerEvent {
  readonly event: SimulationEvent;
}

/** Initialized charges precede the selected fixed-element policy. */
export const evokerInitialized = defineTriggerPoint<Record<string, never>>('elementalist.evoker-initialized', [
  TRAIT.SPECIALIZED_ELEMENTS
]);

/** Burning's passive reward precedes enchantment consumption on accepted impacts. */
export const evokerEventAccepted = defineTriggerPoint<EvokerEvent>('elementalist.evoker-event-accepted', [
  TRAIT.EVOCATION
]);

/** Deferred entry progression arms the recharge reward before Dynamo adds charges. */
export const evokerEntryObserved = defineTriggerPoint<ElementalistTransitionDelivery<ElementalistEntryTransition>>(
  'elementalist.evoker-entry-observed',
  [TRAIT.ELEMENTAL_BALANCE, TRAIT.ELEMENTAL_DYNAMO]
);

/** Command completion grants weapon charges before Prowess and Blessing. */
export const evokerCastCompleted = defineTriggerPoint<ElementalistCastCompleted>('elementalist.evoker-cast-completed', [
  TRAIT.FAMILIARS_PROWESS,
  TRAIT.FAMILIARS_BLESSING
]);

/** The familiar must finish its own action before granting trait enchantments. */
export const familiarAttackCompleted = defineTriggerPoint<ElementalistCastCompleted>(
  'elementalist.familiar-attack-completed',
  [TRAIT.GALVANIC_ENCHANTMENT]
);

/** Familiar resource settlement precedes Specialized Elements' recharge and synthetic entry rewards. */
export const familiarSettled = defineTriggerPoint<ElementalistCastCompleted>('elementalist.familiar-settled', [
  TRAIT.SPECIALIZED_ELEMENTS
]);

/** Meditation boons settle after the cast's familiar completion work. */
export const evokerCastSettled = defineTriggerPoint<ElementalistCastCompleted>('elementalist.evoker-cast-settled', [
  TRAIT.ALTRUISTIC_ASPECT
]);
