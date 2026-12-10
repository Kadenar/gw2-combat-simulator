/** Stores equipped and precast relic state and dispatches rule hooks in the order callers invoke them. */
import { isStandardBoon } from '#gw2/platform/combat/boons.js';
import { relicIdForName } from '#gw2/platform/equipment/relics/catalog.js';
import { RELIC_IDS } from '#gw2/platform/equipment/relics/data.js';
import { createAristocracyPreviewState } from '#gw2/platform/equipment/relics/rules/aristocracy.js';
import { prepareCerus } from '#gw2/platform/equipment/relics/rules/cerus.js';
import { RELIC_RULES } from '#gw2/platform/equipment/relics/rules/index.js';
import { recordTimedBuffProc } from '#gw2/platform/equipment/relics/rules/shared.js';
import { prepareVass } from '#gw2/platform/equipment/relics/rules/vass.js';
import type {
  Gw2RelicQueryOwner,
  Gw2RelicRule,
  Gw2RelicRuntime,
  Gw2RelicState
} from '#gw2/platform/equipment/relics/types.js';
import { PRECAST_EFFECTS, type PrecastRelic } from '#gw2/platform/equipment/rotation-effects.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';

const STATELESS_RELIC: Readonly<Gw2RelicRule> = Object.freeze({});

interface RelicInstance {
  readonly id: number | null;
  readonly rules: Readonly<Gw2RelicRule>;
  readonly state: Gw2RelicState;
}

function createInstance(name: unknown): RelicInstance {
  const id = relicIdForName(name);
  const rules = (id == null ? undefined : RELIC_RULES[id]) || STATELESS_RELIC;
  return { id, rules, state: rules.createState?.() || {} };
}

/** Queries receive only consumed observations; stateful rules share equipped state and strike multipliers include precasts. */
function queryOwner(equipped: RelicInstance, precasts: readonly RelicInstance[] = []): Gw2RelicQueryOwner {
  const { rules, state } = equipped;
  return Object.freeze({
    id: equipped.id,
    queries: Object.freeze({
      strikeMultiplier: (context, event) =>
        precasts.reduce(
          (multiplier, relic) => multiplier * (relic.rules.strikeMultiplier?.(context, relic.state, event) ?? 1),
          rules.strikeMultiplier?.(context, state, event) ?? 1
        ),
      outgoingDamageBonus: (context, at) => rules.outgoingDamageBonus?.(context, state, at) ?? 0,
      criticalChanceBonus: (event, mightStacks) => rules.criticalChanceBonus?.(event, mightStacks) ?? 0,
      conditionDurationBonus: (context, at) => rules.conditionDurationBonus?.(context, state, at) ?? 0,
      conditionDamageBonus: (context, at) => rules.conditionDamageBonus?.(context, at) ?? 0,
      concentrationBonus: (at) => rules.concentrationBonus?.(state, at) ?? 0
    } satisfies Gw2RelicQueryOwner['queries'])
  });
}

/** A relic selected for both roles contributes once in combat and detached queries. */
function precastInstances(equipped: RelicInstance, names: readonly PrecastRelic[]) {
  return [...new Set(names)].map(createInstance).filter((relic) => relic.id !== equipped.id);
}

/** A relic selected for equipment and precasting shares one state, including cooldowns started before combat. */
export function createRelicRuntime(name: unknown, prepared: readonly PrecastRelic[] = []): Readonly<Gw2RelicRuntime> {
  const equipped = createInstance(name);
  const precasts = precastInstances(equipped, prepared);
  const instances = [equipped, ...precasts];
  const { rules, state } = equipped;
  const { emitActionEffects, action, precombatStrike, control, condition } = rules;
  // Prepared charges must observe combat strikes even after their relic is unequipped.
  const hitInstances = instances.filter(
    (relic) => relic.rules.afterHit && (relic === equipped || relic.id === RELIC_IDS.VASS)
  );
  return Object.freeze({
    ...queryOwner(equipped, precasts),
    observeEffects: (at) => instances.flatMap((instance) => instance.rules.observeEffects?.(instance.state, at) ?? []),
    prepare(context, command, event) {
      const definition = PRECAST_EFFECTS[command.relic];
      const instance = instances.find((relic) => relic.id === definition.id)!;
      const duration = command.durationMs == null ? definition.duration : command.durationMs / 1000;

      if (command.relic === 'Vass') prepareVass(context, instance.state, event, duration, command.charges ?? 3);
      else if (command.relic === 'Cerus') prepareCerus(context, event, definition.duration - duration);
      else {
        const buff = PRECAST_EFFECTS[command.relic];
        recordTimedBuffProc(context, event, { relicId: buff.id, kind: buff.kind, duration, name: buff.name });
      }

      // Preparation shares the equipped relic's cooldown when it remains equipped for combat.
      if (definition.cooldown > 0) instance.state.readyAt = event.at + definition.cooldown;
    },
    prepareDamagePreview(inputs) {
      const preview = rules.damagePreview;
      const stacks = Math.trunc(Number(inputs[`relic:${equipped.id}`]));

      if (preview && stacks > 0) preview.prepare(state, Math.min(stacks, preview.maximumStacks ?? 1));
    },
    buffPolicies: Object.freeze(instances.flatMap((relic) => relic.rules.buffPolicies ?? [])),
    setCombatMarker(event) {
      for (const relic of instances) relic.state.combatMarker = event;
    },
    completed(context, event) {
      rules.completed?.(context, state, event);
    },
    // Omit unused hooks so callers using optional calls skip calculating their arguments.
    action:
      emitActionEffects || action
        ? (context, event, skill) => {
            if (!event.cancelled) emitActionEffects?.(context, state, event, skill);

            action?.(context, state, event);
          }
        : undefined,
    afterHit: hitInstances.length
      ? (context, event, skill) => {
          for (const relic of hitInstances) relic.rules.afterHit!(context, relic.state, event, skill);
        }
      : undefined,
    precombatStrike: precombatStrike && ((context, event, skill) => precombatStrike(context, state, event, skill)),
    control: control && ((context, event, helpers) => control(context, state, event, helpers)),
    condition: condition && ((context, event, helpers) => condition(context, state, event, helpers)),
    emitConditionEffects: (context, event) => {
      rules.emitConditionEffects?.(context, state, event);
    },
    activate(context, event) {
      // Resolve delayed activations by source ID so precast relics can still activate after combat starts.
      const relic = instances.find((entry) => entry.id === event.sourceId);

      if (relic) relic.rules.activate?.(context, event);
    },
    passiveTimeline: (context, end) => {
      rules.passiveTimeline?.(context, state, end);
    },
    boon(context, event) {
      if (!isStandardBoon(event.kind || event.boon)) return;

      rules.boon?.(context, state, event);
    },
    combo: (context, event) => {
      rules.combo?.(context, state, event);
    },
    damageResolved: (context, event) => {
      rules.damageResolved?.(context, event);
    },
    damagePayload(context, event, inputs) {
      // Isolated payloads do not need live trigger state, including a supported unequipped precast relic.
      const rules =
        instances.find((entry) => entry.id === event.sourceId)?.rules ??
        (Object.values(PRECAST_EFFECTS).some((effect) => effect.id === event.sourceId)
          ? RELIC_RULES[Number(event.sourceId)]
          : undefined);

      if (!rules?.damagePayload) return false;

      rules.damagePayload(context, event, inputs);
      return true;
    }
  } satisfies Gw2RelicRuntime);
}

/** Preview grants select their participating relic rules before repeated queries begin. */
export function precastRelicsForBuffs(buffs: readonly { readonly kind?: string }[]): PrecastRelic[] {
  const kinds = new Set(buffs.map((buff) => buff.kind));
  // Relics without a buff kind, such as Cerus, cannot match an unkinded preview grant.
  return (Object.keys(PRECAST_EFFECTS) as PrecastRelic[]).filter((name) => {
    const effect = PRECAST_EFFECTS[name];
    return 'kind' in effect && kinds.has(effect.kind);
  });
}

/** Detached strike rules can read recorded grants. Private stacks start empty. */
export function createRelicTimelineQueries(name: unknown, events: readonly SimulationEvent[]): Gw2RelicQueryOwner {
  const relic = createInstance(name);
  relic.state.timelineEvents = events;
  // Detached histories may receive later grants; live execution instead selects rules from its known commands.
  return queryOwner(relic, precastInstances(relic, Object.keys(PRECAST_EFFECTS) as PrecastRelic[]));
}

/** Attribute controls may assume an Aristocracy window without accessing a live simulation's mutable state. */
export function createAristocracyPreviewQueries(stacks: number): Gw2RelicQueryOwner {
  // The Aristocracy rule creates the assumed stack window. Expose it through the same queries as live state.
  const { id, rules } = createInstance('Aristocracy');
  return queryOwner({ id, rules, state: createAristocracyPreviewState(stacks) });
}
