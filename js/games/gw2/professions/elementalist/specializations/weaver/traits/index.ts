// Profile materialization owns ordinary payload fields; local handlers retain admission and delivery context.
import { buffDeadlineActive } from '#gw2/platform/combat/buff-expiry.js';
import { MODIFIER_TARGET } from '#gw2/platform/combat/modifiers.js';
import { activeBuffStacks, targetConditionActive } from '#gw2/platform/combat/query/runtime-query.js';
import { isGw2PlayerModifierOwnedEvent } from '#gw2/platform/combat/state/event-ownership.js';
import { ACTOR, BOON, CONDITION } from '#gw2/platform/constants.js';
import type { RuntimeCast } from '#gw2/platform/execution/cast-contracts.js';
import { readProfessionSpecializationState } from '#gw2/platform/profession-definition/state.js';
import { emitTraitProfile } from '#gw2/platform/profession-definition/trait-emission.js';
import { defineTrait, traitAttributeEffects } from '#gw2/platform/profession-definition/traits.js';
import { onTriggerPoint } from '#gw2/platform/profession-definition/trigger-rules.js';
import {
  balanceNumber,
  ownerAttributeBonusNumber,
  requireBalanceProfile,
  requireEffect
} from '#gw2/platform/skills/balance-profiles.js';
import { type ElementalistConfig } from '#gw2/professions/elementalist/build/types.js';
import { elementalistBuffRequest } from '#gw2/professions/elementalist/core/events.js';
import type {
  ElementalistAttunementSwap,
  ElementalistTransitionDelivery
} from '#gw2/professions/elementalist/core/mechanics/attunement-transition.js';
import { elementalistEventSkill } from '#gw2/professions/elementalist/core/mechanics/effects.js';
import { primaryAttunement } from '#gw2/professions/elementalist/core/mechanics/modifier-queries.js';
import { ELEMENTALIST_TRAIT_IDS as TRAIT } from '#gw2/professions/elementalist/data/ids.js';
import { weaverDualAttunements } from '#gw2/professions/elementalist/specializations/weaver/mechanics/dual-weapon-state.js';
import {
  weaverAttunementCompleted,
  weaverCastCompleted,
  weaverHandsChanged,
  weaverUnraveled,
  type WeaverCastCompleted,
  type WeaverTransition,
  type WeaverUnraveled
} from '#gw2/professions/elementalist/specializations/weaver/mechanics/trigger-points.js';
import { weaverState } from '#gw2/professions/elementalist/specializations/weaver/state.js';
import { elementsOfRageAvailability } from '#gw2/professions/elementalist/specializations/weaver/traits/attunements.js';
import type { ElementalistRuntime, ElementalistSkill } from '#gw2/professions/elementalist/types.js';

const elementalRefreshment = defineTrait({
  id: TRAIT.ELEMENTAL_REFRESHMENT,
  balance: { attributeBonuses: { vitality: 180 } },
  attributes: traitAttributeEffects(TRAIT.ELEMENTAL_REFRESHMENT, [
    // Intrinsic Vitality feeds both consumables and Reinforced Armor before converted bonuses are applied.
    { kind: 'flat', to: 'Vitality', feedsConversions: 'all' }
  ])
});

const elementalPolyphony = defineTrait({
  id: TRAIT.ELEMENTAL_POLYPHONY,
  balance: {
    attributeBonuses: { power: 200, ferocity: 200, healingPower: 200, conditionDamage: 200 }
  },
  // Each distinct active attunement contributes once, including configured hands before runtime exists.
  attributes(context) {
    const config: ElementalistConfig | undefined = context.config;
    const profile = requireBalanceProfile(context.balanceContext.catalog, TRAIT.ELEMENTAL_POLYPHONY);
    const active = new Set([primaryAttunement(context)]);
    const secondary =
      readProfessionSpecializationState<{ secondaryAttunement?: string }>(context.runtime?.profession, 'Weaver')
        ?.secondaryAttunement ?? config?.secondaryAttunement;

    if (typeof secondary === 'string') active.add(secondary);

    return {
      attributeEffects: [
        {
          kind: 'flat',
          to: 'Power',
          amount: ownerAttributeBonusNumber(profile, 'power'),
          feedsConversions: 'none',
          // Fulgor's debuff ignores Polyphony Power; ordinary strikes and previews still receive it.
          enabled: active.has('Fire') && !context.event?.metadata?.elementalistFulgorDamageOverTime
        },
        {
          kind: 'flat',
          to: 'Ferocity',
          amount: ownerAttributeBonusNumber(profile, 'ferocity'),
          feedsConversions: 'none',
          enabled: active.has('Air')
        },
        {
          kind: 'flat',
          to: 'Healing Power',
          amount: ownerAttributeBonusNumber(profile, 'healingPower'),
          feedsConversions: 'none',
          enabled: active.has('Water')
        },
        {
          kind: 'flat',
          to: 'Condition Damage',
          amount: ownerAttributeBonusNumber(profile, 'conditionDamage'),
          feedsConversions: 'none',
          enabled: active.has('Earth')
        }
      ]
    };
  }
});

const superiorElements = defineTrait({
  id: TRAIT.SUPERIOR_ELEMENTS,
  balance: {
    criticalChance: 0.2,
    internalCooldown: 4,
    effects: [
      {
        type: 'condition',
        name: CONDITION.WEAKNESS,
        condition: CONDITION.WEAKNESS,
        stacks: 1,
        duration: 5
      }
    ]
  },
  modifierRules: [
    {
      id: 'elementalist.superior-elements',
      target: MODIFIER_TARGET.CRITICAL_CHANCE,
      operation: 'add',
      amount: (context) => balanceNumber(context.catalog, TRAIT.SUPERIOR_ELEMENTS, 'criticalChance'),
      when: (context) =>
        isGw2PlayerModifierOwnedEvent(context.event) && targetConditionActive(context, CONDITION.WEAKNESS)
    }
  ],
  triggers: [onTriggerPoint(weaverCastCompleted, { run: applySuperiorElements })]
});

const elementalPursuit = defineTrait({
  id: TRAIT.ELEMENTAL_PURSUIT,
  balance: {
    effects: [{ type: 'boon', name: BOON.SWIFTNESS, boon: BOON.SWIFTNESS, stacks: 1, duration: 3 }]
  },
  triggers: [
    {
      emit: TRAIT.ELEMENTAL_PURSUIT,
      on: 'control.resolved',
      when: (_runtime, event) => event.type === 'control' && event.actorType === ACTOR.PLAYER,
      effects: (effect) => effect.type === 'boon' && effect.name === BOON.SWIFTNESS,
      attribution: (runtime, event) => ({
        source: 'Elemental Pursuit',
        sourceId: event.skillId ?? event.sourceId,
        skillId: elementalistEventSkill(runtime, 'Elemental Pursuit', event.skillId ?? event.sourceId).id,
        skillName: 'Elemental Pursuit',
        actorType: ACTOR.PLAYER,
        name: 'Elemental Pursuit',
        priority: 0
      })
    }
  ]
});

const weaversProwess = defineTrait({
  id: TRAIT.WEAVERS_PROWESS,
  balance: {
    effects: [{ type: 'boon', name: BOON.RESISTANCE, boon: BOON.RESISTANCE, stacks: 1, duration: 3 }]
  },
  triggers: [
    onTriggerPoint(weaverAttunementCompleted, {
      run: (runtime: ElementalistRuntime, input: WeaverTransition) => applyWeaversProwess(runtime, input)
    })
  ]
});

const swiftRevenge = defineTrait({
  id: TRAIT.SWIFT_REVENGE,
  balance: {
    resourceGain: 25,
    effects: [
      { type: 'boon', name: 'Fire', boon: BOON.MIGHT, stacks: 3, duration: 5 },
      { type: 'boon', name: 'Air', boon: BOON.SWIFTNESS, stacks: 1, duration: 5 }
    ]
  },
  triggers: [onTriggerPoint(weaverCastCompleted, { run: applySwiftRevenge })]
});

const bolsteredElements = defineTrait({
  id: TRAIT.BOLSTERED_ELEMENTS,
  balance: {
    effects: [{ type: 'boon', name: BOON.PROTECTION, boon: BOON.PROTECTION, stacks: 1, duration: 3 }]
  },
  triggers: [onTriggerPoint(weaverCastCompleted, { run: applyBolsteredElements })]
});

const elementsOfRage = defineTrait({
  id: TRAIT.ELEMENTS_OF_RAGE,
  balance: {
    // Dual attunement grants the live strike and condition bonuses.
    damageIncrease: 0.12,
    conditionDamageIncrease: 0.07,
    duration: 8
  },
  modifierRules: [
    {
      id: 'elementalist.elements-of-rage-strike',
      target: MODIFIER_TARGET.STRIKE_DAMAGE,
      operation: 'damage-additive',
      amount: (context) => balanceNumber(context.catalog, TRAIT.ELEMENTS_OF_RAGE, 'damageIncrease'),
      when: (context) => activeBuffStacks(context, 'elements of rage', 1) > 0
    },
    {
      id: 'elementalist.elements-of-rage-condition',
      target: MODIFIER_TARGET.CONDITION_DAMAGE,
      operation: 'damage-additive',
      amount: (context) => balanceNumber(context.catalog, TRAIT.ELEMENTS_OF_RAGE, 'conditionDamageIncrease'),
      when: (context) => activeBuffStacks(context, 'elements of rage', 1) > 0
    }
  ],
  triggers: [
    onTriggerPoint(weaverHandsChanged, {
      run: (runtime: ElementalistRuntime, input: WeaverTransition) => applyElementsOfRageAttunement(runtime, input)
    }),
    onTriggerPoint(weaverUnraveled, {
      run: (runtime: ElementalistRuntime, { cast, previousPrimary, previousSecondary }: WeaverUnraveled) =>
        applyUnravelElementsOfRage(runtime, cast, previousPrimary, previousSecondary)
    })
  ],
  hooks: { availability: elementsOfRageAvailability }
});

const flowState = defineTrait({
  id: TRAIT.FLOW_STATE,
  balance: {
    rechargeReduction: 1, // flat seconds removed from attunement recharge
    rechargeMultiplier: 0.8 // fraction of dual-skill recharge retained
  },
  rechargeRules: [
    {
      when: (_context, skill) => String(skill.slot) === 'Weapon_3' && Boolean(weaverDualAttunements(skill)),
      multiplier: { profile: TRAIT.FLOW_STATE, field: 'rechargeMultiplier' }
    }
  ]
});

/** Register weaver traits in their existing execution order. */
export const weaverTraits = [
  elementalRefreshment,
  elementalPolyphony,
  superiorElements,
  elementalPursuit,
  weaversProwess,
  swiftRevenge,
  bolsteredElements,
  elementsOfRage,
  flowState
];

/** Fully attuned setup swaps may carry Rage into combat before Weave Self observes the transition. */
function applyElementsOfRageAttunement(
  context: ElementalistRuntime,
  { transition, cause }: ElementalistTransitionDelivery<ElementalistAttunementSwap>
): void {
  const at = transition.at,
    target = transition.to,
    previous = transition.from,
    sourceId = transition.sourceId,
    source = transition.source,
    unravelActive = buffDeadlineActive(weaverState.from(context.profession).unravelUntil, at);

  if (target === previous || unravelActive) {
    context.effects.emit(
      elementalistBuffRequest({
        cause,
        skill: elementalistEventSkill(context, source, sourceId),
        at,
        source,
        sourceId,
        actorType: ACTOR.PLAYER,
        kind: 'elements of rage',
        stacks: 1,
        duration: balanceNumber(context.helpers, TRAIT.ELEMENTS_OF_RAGE, 'duration'),
        skillName: source
      })
    );
  }
}

/** Resistance follows the in-combat transition and precedes Core's Bountiful Power accounting. */
function applyWeaversProwess(
  context: ElementalistRuntime,
  { transition, cause }: ElementalistTransitionDelivery<ElementalistAttunementSwap>
): void {
  const at = transition.at,
    target = transition.to,
    previous = transition.from,
    sourceId = transition.sourceId,
    unravelActive = buffDeadlineActive(weaverState.from(context.profession).unravelUntil, at);

  if (unravelActive || target === previous) {
    const weaversProwessProfile = requireBalanceProfile(context.helpers, TRAIT.WEAVERS_PROWESS);
    const resistance = requireEffect(weaversProwessProfile, 'boon', BOON.RESISTANCE);

    if (resistance) {
      emitTraitProfile(context, TRAIT.WEAVERS_PROWESS, TRAIT.WEAVERS_PROWESS, cause, {
        at: at,
        fullEnd: at,
        effect: { type: 'boon', name: BOON.RESISTANCE },
        attribution: {
          source: "Weaver's Prowess",
          sourceId: sourceId,
          actorType: ACTOR.PLAYER,
          skillName: "Weaver's Prowess",
          skillId: elementalistEventSkill(context, "Weaver's Prowess", sourceId).id,
          name: "Weaver's Prowess"
        }
      });
    }
  }
}

/** Stances grant Protection before dual-skill rewards. */
function applyBolsteredElements(context: ElementalistRuntime, { cast }: WeaverCastCompleted): void {
  const skill = cast.skill,
    at = cast.effectiveEnd;

  if (skill.skillFamily === 'Stance') {
    emitTraitProfile(context, TRAIT.BOLSTERED_ELEMENTS, TRAIT.BOLSTERED_ELEMENTS, undefined, {
      at: at,
      fullEnd: at,
      effect: { type: 'boon', name: BOON.PROTECTION },
      skillId: skill.id,
      skillName: skill.name,
      cast: { activationId: cast.id, skillId: cast.skill.id, offTarget: cast.command.offTarget },
      priority: 0,
      attribution: {
        source: 'Trait',
        sourceId: TRAIT.BOLSTERED_ELEMENTS,
        actorType: ACTOR.PLAYER,
        name: skill.name,
        priority: 0
      }
    });
  }
}

/** Each captured dual element grants its own Swift Revenge benefit. */
function applySwiftRevenge(context: ElementalistRuntime, { cast, dualAttunements }: WeaverCastCompleted): void {
  const skill = cast.skill,
    at = cast.effectiveEnd;

  if (dualAttunements) {
    for (const element of dualAttunements) {
      if (element === 'Fire') {
        emitTraitProfile(context, TRAIT.SWIFT_REVENGE, TRAIT.SWIFT_REVENGE, undefined, {
          at: at,
          fullEnd: at,
          effect: { type: 'boon', name: 'Fire' },
          skillId: skill.id,
          skillName: skill.name,
          cast: { activationId: cast.id, skillId: cast.skill.id, offTarget: cast.command.offTarget },
          priority: 0,
          attribution: {
            source: 'Trait',
            sourceId: TRAIT.SWIFT_REVENGE,
            actorType: ACTOR.PLAYER,
            name: skill.name,
            priority: 0
          }
        });
      } else if (element === 'Air') {
        emitTraitProfile(context, TRAIT.SWIFT_REVENGE, TRAIT.SWIFT_REVENGE, undefined, {
          at: at,
          fullEnd: at,
          effect: { type: 'boon', name: 'Air' },
          skillId: skill.id,
          skillName: skill.name,
          cast: { activationId: cast.id, skillId: cast.skill.id, offTarget: cast.command.offTarget },
          priority: 0,
          attribution: {
            source: 'Trait',
            sourceId: TRAIT.SWIFT_REVENGE,
            actorType: ACTOR.PLAYER,
            name: skill.name,
            priority: 0
          }
        });
      } else if (element === 'Earth') {
        context.endurance.grant(balanceNumber(context.helpers, TRAIT.SWIFT_REVENGE, 'resourceGain'));
      }
    }
  }
}

/** Accepted dual attacks claim Superior Elements before emitting Weakness. */
function applySuperiorElements(context: ElementalistRuntime, { cast, dualAttunements }: WeaverCastCompleted): void {
  const skill = cast.skill,
    at = cast.effectiveEnd;

  if (dualAttunements && context.procs.claim(TRAIT.SUPERIOR_ELEMENTS, 'elementalist.weaver.superiorElements', at)) {
    emitTraitProfile(context, TRAIT.SUPERIOR_ELEMENTS, TRAIT.SUPERIOR_ELEMENTS, undefined, {
      at: at,
      fullEnd: at,
      effect: { type: 'condition', name: CONDITION.WEAKNESS },
      skillId: skill.id,
      skillName: skill.name,
      cast: { activationId: cast.id, skillId: cast.skill.id, offTarget: cast.command.offTarget },
      attribution: { source: skill.name, sourceId: skill.id, actorType: ACTOR.PLAYER, triggeredBy: '' },
      transform: (event) => ({ ...event, name: skill.name + ' - ' + event.condition })
    });
  }
}

/** Unravel rewards the transition from split hands after its boons and recharge resets. */
function applyUnravelElementsOfRage(
  context: ElementalistRuntime,
  cast: RuntimeCast<ElementalistSkill>,
  previousPrimary: string,
  previousSecondary: string | null
): void {
  const skill = cast.skill;

  if (previousPrimary !== previousSecondary) {
    context.effects.emit(
      elementalistBuffRequest(
        {
          skill: skill,
          at: cast.effectiveEnd,
          source: skill.name,
          sourceId: skill.id,
          actorType: ACTOR.PLAYER,
          name: skill.name,
          kind: 'elements of rage',
          duration: balanceNumber(context.helpers, TRAIT.ELEMENTS_OF_RAGE, 'duration'),
          stacks: 1
        },
        { activationId: cast.id, skillId: cast.skill.id, offTarget: cast.command.offTarget }
      )
    );
  }
}
