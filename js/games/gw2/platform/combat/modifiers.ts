/**
 * Validates declarative modifiers independently of compilation. Selected rules compile into complete profession
 * evaluators; predicates and numeric callbacks read live state only when those evaluators run. Scalar operations
 * apply in order, while damage additions share one outgoing bucket before independent multipliers.
 */
import type { Gw2Stats } from '#gw2/platform/attributes/stats.js';
import { hasTrait } from '#gw2/platform/builds/selected-traits.js';
import type {
  Gw2CombatQuery,
  Gw2ConditionSample,
  Gw2QueryRuntime
} from '#gw2/platform/combat-calculation/combat-query.js';
import type { Gw2TimelineIndex } from '#gw2/platform/combat-calculation/timeline-index.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';
import type { Gw2CriticalChanceContributor } from '#gw2/platform/events/resolver-event.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';
import type { CanonicalCatalog, SkillId } from '#gw2/platform/skills/types.js';

interface NormalizeResolverOptions {
  readonly positive?: boolean;
  readonly allowZero?: boolean;
}

interface CreateModifierHooksOptions {
  readonly rules?: readonly Gw2ModifierRule[];
  readonly damageBuckets?: Gw2DamageBucketPolicies;
}

/**
 * Maps combat rule targets to their calculation hooks. Attribute targets use the `modifyAttributes` hook
 * returned by `createModifierHooks`. That hook resolves attributes first. The runtime then derives critical chance
 * from precision and critical damage from ferocity before applying their direct adjustments.
 *
 * - `criticalChance` uses `modifyCriticalChance`.
 * - `criticalDamage` uses `modifyCriticalDamage`.
 * - `strikeDamage` uses `modifyStrikeDamage`.
 * - `conditionDamage` uses `modifyConditionDamage`.
 * - `conditionDuration` uses `modifyConditionDuration`.
 * - `attribute*` uses the corresponding resolved-stat field through `modifyAttributes`.
 */
export const MODIFIER_TARGET = Object.freeze({
  CRITICAL_CHANCE: 'criticalChance',
  CRITICAL_DAMAGE: 'criticalDamage',
  STRIKE_DAMAGE: 'strikeDamage',
  CONDITION_DAMAGE: 'conditionDamage',
  CONDITION_DURATION: 'conditionDuration',
  CONDITION_BASE_DURATION: 'conditionBaseDuration',
  ATTRIBUTE_POWER: 'attributePower',
  ATTRIBUTE_PRECISION: 'attributePrecision',
  ATTRIBUTE_FEROCITY: 'attributeFerocity',
  ATTRIBUTE_CONDITION_DAMAGE: 'attributeConditionDamage',
  ATTRIBUTE_HEALING_POWER: 'attributeHealingPower',
  ATTRIBUTE_VITALITY: 'attributeVitality'
});

const TARGETS: ReadonlySet<Gw2ModifierTarget> = new Set(Object.values(MODIFIER_TARGET));
const DAMAGE_TARGETS: ReadonlySet<Gw2DamageModifierTarget> = new Set([
  MODIFIER_TARGET.STRIKE_DAMAGE,
  MODIFIER_TARGET.CONDITION_DAMAGE
]);
const ATTRIBUTE_KEY_BY_TARGET = Object.freeze({
  [MODIFIER_TARGET.ATTRIBUTE_POWER]: 'power',
  [MODIFIER_TARGET.ATTRIBUTE_PRECISION]: 'precision',
  [MODIFIER_TARGET.ATTRIBUTE_FEROCITY]: 'ferocity',
  [MODIFIER_TARGET.ATTRIBUTE_CONDITION_DAMAGE]: 'conditionDamage',
  [MODIFIER_TARGET.ATTRIBUTE_HEALING_POWER]: 'healingPower',
  [MODIFIER_TARGET.ATTRIBUTE_VITALITY]: 'vitality'
} as const);
const ATTRIBUTE_TARGETS: ReadonlySet<Gw2ModifierTarget> = new Set(
  Object.keys(ATTRIBUTE_KEY_BY_TARGET) as Gw2ModifierTarget[]
);
const OPERATIONS: ReadonlySet<Gw2ModifierOperation> = new Set(['add', 'damage-additive', 'multiply']);
const EMPTY_MODIFIER_PARAMETERS: Readonly<Record<string, number>> = Object.freeze({});

/** Unauthored targets preserve their read-only input without allocating per-selection evaluators or attribute copies. */
const unchangedValue = Object.freeze(<T>(_context: Gw2ModifierContext, value: T): T => value);

interface TraitModifierGate {
  readonly traitId: SkillId;
  readonly innerWhen: ((context: Gw2ModifierContext) => boolean) | null;
}

// Track trait-selection gates privately so per-build specialization can prune unselected rules without changing rule shapes.
const traitModifierGates = new WeakMap<object, TraitModifierGate>();

/** Records a trait-gated modifier's required trait and inner predicate for per-selection specialization. */
export function tagTraitModifierRule<TRule extends Gw2ModifierRule>(
  rule: TRule,
  traitId: SkillId,
  innerWhen: ((context: Gw2ModifierContext) => boolean) | null
): TRule {
  traitModifierGates.set(rule, { traitId, innerWhen });
  return rule;
}

/**
 * Creates an error tied to a declaration's stable id so invalid profession
 * data identifies the responsible rule.
 */
function ruleError(id: string, message: string): TypeError {
  return new TypeError(`Modifier rule "${id}": ${message}`);
}

/**
 * Validates a static numeric value or retains a dynamic value resolver.
 * Dynamic results are validated by `resolveNumeric` when the hook runs.
 * Positive factors reject zero unless base-duration suppression explicitly admits it.
 */
function normalizeResolver(
  rule: Gw2ModifierRule,
  field: 'amount' | 'factor',
  { positive = false, allowZero = false }: NormalizeResolverOptions = {}
): number | Gw2ModifierNumericResolver {
  if (!(field in rule)) {
    throw ruleError(rule.id, `${field} is required.`);
  }

  const resolver = rule[field];

  // Numeric callbacks are retained and validated again when invoked because
  // their result can depend on timestamp-specific combat context.
  if (typeof resolver === 'function') return resolver;

  if (
    typeof resolver !== 'number' ||
    !Number.isFinite(resolver) ||
    (positive && !(resolver > 0 || (allowZero && resolver === 0)))
  ) {
    throw ruleError(
      rule.id,
      `${field} must be ${positive ? (allowZero ? 'a non-negative ' : 'a positive ') : 'a '}finite number or function.`
    );
  }

  return resolver;
}

function normalizeParameters(rule: Gw2ModifierRule): Readonly<Record<string, number>> {
  if (!rule.parameters) return EMPTY_MODIFIER_PARAMETERS;

  const parameters: Record<string, number> = {};
  for (const [name, value] of Object.entries(rule.parameters)) {
    if (!name.trim()) {
      throw ruleError(rule.id, 'parameter names must not be empty.');
    }

    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw ruleError(rule.id, `parameter ${name} must be a finite number.`);
    }

    parameters[name] = value;
  }

  return Object.freeze(parameters);
}

/**
 * Converts a scalar or array target declaration into a validated, deduplicated
 * frozen array. Original target order is preserved.
 */
function normalizeTargets(rule: Gw2ModifierRule): readonly Gw2ModifierTarget[] {
  const declared = Array.isArray(rule.target) ? rule.target : [rule.target];

  if (!declared.length) {
    throw ruleError(rule.id, 'target must not be an empty array.');
  }

  const targets: Gw2ModifierTarget[] = [];
  for (const target of declared) {
    if (!TARGETS.has(target)) {
      throw ruleError(rule.id, `unknown target "${String(target)}".`);
    }

    if (!targets.includes(target)) targets.push(target);
  }

  return Object.freeze(targets);
}

/**
 * Validates and freezes one rule declaration.
 *
 * `add` is restricted to scalar targets. `damage-additive` is restricted to
 * strike and condition damage so those bonuses cannot bypass GW2's shared
 * additive damage bucket. `multiply` is valid for every target.
 * Declaration order is the final sort tie-breaker.
 */
function normalizeRule(rule: Gw2ModifierRule, declarationIndex: number): Readonly<Gw2NormalizedModifierRule> {
  const id = rule.id.trim();

  if (!id) {
    throw ruleError(`<missing at index ${declarationIndex}>`, 'id is required.');
  }

  const label = rule.label?.trim() ?? '';

  if (rule.label != null && !label) {
    throw ruleError(id, 'label must be a non-empty string.');
  }

  const operation = rule.operation;

  if (typeof operation !== 'string' || !OPERATIONS.has(operation)) {
    throw ruleError(id, `unknown operation "${String(operation || '')}".`);
  }

  const targets = normalizeTargets({ ...rule, id });

  if (rule.conditionSampleInvariant && !targets.includes(MODIFIER_TARGET.CONDITION_DAMAGE)) {
    throw ruleError(id, 'conditionSampleInvariant requires a condition-damage target.');
  }

  const order = rule.order ?? 0;

  if (!Number.isFinite(order)) {
    throw ruleError(id, 'order must be a finite number.');
  }

  for (const target of targets) {
    const damageTarget = target === MODIFIER_TARGET.STRIKE_DAMAGE || target === MODIFIER_TARGET.CONDITION_DAMAGE;

    // Damage additions use GW2's shared additive bucket. Plain scalar addition
    // is reserved for chance, multiplier, and duration values.
    if (operation === 'add' && damageTarget) {
      throw ruleError(id, `add is not supported for ${target}.`);
    }

    if (operation === 'damage-additive' && !damageTarget) {
      throw ruleError(id, `damage-additive is not supported for ${target}.`);
    }
  }

  const allowZero = targets.every(
    (target) => target === MODIFIER_TARGET.CONDITION_BASE_DURATION || target === MODIFIER_TARGET.STRIKE_DAMAGE
  );
  const field: 'amount' | 'factor' = operation === 'multiply' ? 'factor' : 'amount';
  const gate = traitModifierGates.get(rule);
  const normalized = {
    id,
    label: label || null,
    targets,
    operation,
    field,
    allowZero,
    parameters: normalizeParameters({ ...rule, id }),
    when: rule.when || null,
    requiredTraitId: gate?.traitId,
    innerWhen: gate ? gate.innerWhen : rule.when || null,
    order,
    declarationIndex,
    conditionSampleInvariant: rule.conditionSampleInvariant === true
  };
  // Zero suppresses strike damage or a base-duration application; other scalar multipliers stay positive.
  const resolver = normalizeResolver(
    { ...rule, id },
    field,
    field === 'factor'
      ? {
          positive: true,
          allowZero
        }
      : undefined
  );

  if (Object.keys(normalized.parameters).length && typeof resolver !== 'function') {
    throw ruleError(id, 'parameters require a resolver-backed numeric value.');
  }

  return Object.freeze({
    ...normalized,
    [field]: resolver
  });
}

/** Validate and detach rule data without compiling evaluators or invoking live predicates and numeric resolvers. */
export function normalizeModifierRules(
  rules: readonly Gw2ModifierRule[]
): readonly Readonly<Gw2NormalizedModifierRule>[] {
  const ids = new Set<string>();
  const normalized = rules.map((rule, index) => {
    const result = normalizeRule(rule, index);

    if (ids.has(result.id)) {
      throw ruleError(result.id, 'id must be unique.');
    }

    ids.add(result.id);
    return result;
  });
  return Object.freeze(normalized);
}

/**
 * Normalizes per-damage-target sigil participation policies.
 *
 * Both damage targets include the active sigil in the additive bucket by
 * default. A boolean disables it permanently; a callback can decide from the
 * current hook context, such as excluding player sigils from summon damage.
 */
function normalizeBucketPolicies(
  damageBuckets: Gw2DamageBucketPolicies
): Readonly<Record<Gw2DamageModifierTarget, Gw2DamageBucketPolicy>> {
  const policies: Partial<Record<Gw2DamageModifierTarget, Gw2DamageBucketPolicy>> = {};
  for (const target of DAMAGE_TARGETS) {
    if (!Object.hasOwn(damageBuckets, target)) {
      // Sigil bonuses participate in the common bucket unless a profession
      // explicitly opts out for that damage type.
      policies[target] = Object.freeze({ includeSigil: true });
      continue;
    }

    const includeSigil = damageBuckets[target]!.includeSigil ?? true;
    policies[target] = Object.freeze({ includeSigil });
  }

  for (const target of Object.keys(damageBuckets)) {
    if (!DAMAGE_TARGETS.has(target as Gw2DamageModifierTarget)) {
      throw new TypeError(`Modifier bucket policy has an unsupported target "${target}".`);
    }
  }

  return Object.freeze(policies) as Readonly<Record<Gw2DamageModifierTarget, Gw2DamageBucketPolicy>>;
}

/**
 * Resolves and validates an amount or factor at hook-execution time.
 * Functional values receive both the current context and active rule target.
 */
function resolveNumeric(
  rule: Readonly<Gw2NormalizedModifierRule>,
  field: 'amount' | 'factor',
  context: Gw2ModifierContext,
  target: Gw2ModifierTarget
): number {
  const declared = rule[field];

  // Static operands were validated during normalization, so avoid repeating numeric checks on every combat tick.
  if (typeof declared === 'number') return declared;

  const value = declared!(context, target, rule.parameters);

  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    (field === 'factor' && !(value > 0 || (rule.allowZero && value === 0)))
  ) {
    throw ruleError(
      rule.id,
      `${field} must resolve to ${field === 'factor' ? (rule.allowZero ? 'a non-negative ' : 'a positive ') : 'a '}finite number.`
    );
  }

  return value;
}

/** Names a traced damage or duration rule by its label, or by its id's final segment without a target suffix. */
export function modifierRuleLabel(rule: { readonly id: string; readonly label?: string | null }): string {
  if (rule.label) return rule.label;

  return rule.id
    .split('.')
    .at(-1)!
    .replace(/-(strike-damage|condition-damage|critical-damage|condition-duration|damage|duration)$/, '')
    .split('-')
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Builds an ordered hook for chance, critical multiplier, or duration values.
 * Operations run sequentially, so order matters: add-then-multiply can differ
 * from multiply-then-add. This layer does not clamp the final value.
 */
function createScalarHook(
  rules: readonly Readonly<Gw2NormalizedModifierRule>[],
  target: Gw2ModifierTarget
): Gw2ModifierHook {
  if (!rules.length) return unchangedValue;

  return Object.freeze((context: Gw2ModifierContext, initialValue: number): number => {
    let result = initialValue;
    // Scalar operations are sequential, so explicit rule order can make
    // add-then-multiply differ from multiply-then-add.
    for (const rule of rules) {
      if (rule.when && !rule.when(context)) continue;

      const previous = result;

      if (rule.operation === 'add') {
        result += resolveNumeric(rule, 'amount', context, target);
      } else {
        result *= resolveNumeric(rule, 'factor', context, target);
      }

      const contribution = result - previous;

      // Previews and damage diagnostics explain the final value; tracing never changes the sequential result.
      const valueContributors =
        target === MODIFIER_TARGET.CONDITION_DURATION
          ? context.durationContributors
          : target === MODIFIER_TARGET.CRITICAL_DAMAGE
            ? context.criticalDamageContributors
            : undefined;

      if (valueContributors && contribution) {
        valueContributors.push({
          id: rule.id,
          label: modifierRuleLabel(rule),
          bucket: rule.operation === 'add' ? 'additive' : 'multiplier',
          value: rule.operation === 'add' ? contribution : previous ? result / previous : 1
        });
      }

      if (
        target === MODIFIER_TARGET.CRITICAL_CHANCE &&
        context.criticalChanceContributors &&
        Math.abs(contribution) > Number.EPSILON
      ) {
        const fallbackLabel = rule.id
          .split('.')
          .at(-1)!
          .replace(/-critical-chance$/, '')
          .split('-')
          .filter(Boolean)
          .map((part) => part[0].toUpperCase() + part.slice(1))
          .join(' ');
        context.criticalChanceContributors.push({
          id: rule.id,
          label: rule.label || fallbackLabel,
          amount: contribution
        });
      }
    }

    return result;
  });
}

function createAttributeHook(
  rulesByTarget: Readonly<Record<Gw2ModifierTarget, readonly Readonly<Gw2NormalizedModifierRule>[]>>
): Gw2AttributeModifierHook {
  // Compile only authored targets once; resolved numeric stats on other targets need no repeated work.
  // Constant operands were validated during normalization. Dynamic operands still resolve for every event.
  const targets = [...ATTRIBUTE_TARGETS]
    .filter((target) => rulesByTarget[target].length)
    .map((target) => ({
      key: ATTRIBUTE_KEY_BY_TARGET[target as keyof typeof ATTRIBUTE_KEY_BY_TARGET],
      rules: rulesByTarget[target].map((rule) => {
        const field = rule.operation === 'add' ? 'amount' : 'factor';
        const declared = rule[field];
        return {
          when: rule.when,
          add: rule.operation === 'add',
          value:
            typeof declared === 'number'
              ? () => declared
              : (context: Gw2ModifierContext) => resolveNumeric(rule, field, context, target)
        };
      })
    }));

  if (!targets.length) return unchangedValue;

  // Attribute phases accept sparse direct-query inputs as well as fully resolved combat stats.
  return Object.freeze((context: Gw2ModifierContext, initialValue: Gw2Stats): Gw2Stats => {
    const result = { ...initialValue };
    for (const { key, rules } of targets) {
      let value = result[key] || 0;
      for (const rule of rules) {
        if (rule.when && !rule.when(context)) continue;

        value = rule.add ? value + rule.value(context) : value * rule.value(context);
        result[key] = value;
      }
    }

    return result;
  });
}

/**
 * Builds a strike- or condition-damage hook.
 *
 * Every active `damage-additive` amount is summed into one outgoing-damage
 * bucket. Every active `multiply` factor is multiplied separately and applied
 * after the shared bucket, regardless of rule order. Equipment inputs are already phase-selected.
 */
function createDamageHook(
  rules: readonly Readonly<Gw2NormalizedModifierRule>[],
  target: Gw2DamageModifierTarget,
  policy: Gw2DamageBucketPolicy
): Gw2ModifierHook {
  const hook = (context: Gw2ModifierContext, initialValue: number): number => {
    let additiveBonus = 0;
    let multiplicativeFactor = 1;
    // All damage-additive rules share one GW2 bucket; true multipliers are
    // combined separately and applied after that bucket.
    const sampledValues = target === MODIFIER_TARGET.CONDITION_DAMAGE ? context.conditionSample?.modifierValues : null;
    for (const rule of rules) {
      // Only explicitly application-independent rules may share a result, including an inactive predicate.
      let value = rule.conditionSampleInvariant ? sampledValues?.get(rule) : undefined;

      if (value === undefined) {
        value =
          rule.when && !rule.when(context)
            ? null
            : resolveNumeric(rule, rule.operation === 'damage-additive' ? 'amount' : 'factor', context, target);

        if (rule.conditionSampleInvariant) sampledValues?.set(rule, value);
      }

      if (value === null) continue;

      if (rule.operation === 'damage-additive') {
        additiveBonus += value;
      } else {
        multiplicativeFactor *= value;
      }

      // Previews list each rule that changed damage beside its GW2 bucket; ordinary runs supply no sink.
      const neutral = rule.operation === 'damage-additive' ? value === 0 : value === 1;

      if (!neutral)
        context.damageContributors?.push({
          id: rule.id,
          label: modifierRuleLabel(rule),
          bucket: rule.operation === 'damage-additive' ? 'additive' : 'multiplier',
          value
        });
    }

    const includeSigil = typeof policy.includeSigil === 'function' ? policy.includeSigil(context) : policy.includeSigil;

    // Dynamic policies support weapon-set or event-specific sigil inclusion.
    if (typeof includeSigil !== 'boolean') {
      throw new TypeError(`Modifier bucket policy "${target}" includeSigil must resolve to a boolean.`);
    }

    const inputs = context.damageInputs;
    const sigilBonus =
      target === MODIFIER_TARGET.CONDITION_DAMAGE ? inputs?.conditionSigilBonus : inputs?.strikeSigilBonus;
    const eligibleSigilBonus = includeSigil ? Number(sigilBonus || 0) : 0;
    const equipmentBonus = Number(inputs?.equipmentBonus || 0);

    if (context.damageContributors) {
      // Equipment shares the additive bucket, so it is traced beside the rules it is summed with.
      if (eligibleSigilBonus)
        context.damageContributors.push({
          id: 'equipment.sigils',
          label: 'Sigils',
          bucket: 'additive',
          value: eligibleSigilBonus
        });

      if (equipmentBonus)
        context.damageContributors.push({
          id: 'equipment.relic',
          label: 'Relic',
          bucket: 'additive',
          value: equipmentBonus
        });
    }

    // Combine eligible additions once; never undo a multiplier assembled by the query.
    const outgoing = 1 + eligibleSigilBonus + equipmentBonus + additiveBonus;
    return initialValue * outgoing * multiplicativeFactor;
  };

  return Object.freeze(hook);
}

/** Keeps the sorted rules and bucket policies of one compiled hook set so a trait selection can rebuild pruned hooks. */
interface CompiledModifierSpec {
  readonly rulesByTarget: Readonly<Record<Gw2ModifierTarget, readonly Readonly<Gw2NormalizedModifierRule>[]>>;
  readonly policies: Readonly<Record<Gw2DamageModifierTarget, Gw2DamageBucketPolicy>>;
  readonly specializedByTraitKey: Map<string, Readonly<Gw2SpecializedModifierHooks>>;
}

/**
 * Attribute rules stay on the compiled hook set. The profession's attribute phases wrap that evaluator, so a
 * specialized copy would never run.
 */
type Gw2SpecializedModifierHooks = Omit<Gw2ModifierHooks, 'modifyAttributes'>;

const MAX_SPECIALIZED_CACHE_ENTRIES = 64;
const compiledModifierSpecs = new WeakMap<object, CompiledModifierSpec>();

/** Share compiled rule metadata with wrapper objects (e.g. compiled profession calculations) for per-build specialization. */
export function linkModifierHooks(target: object, source: Readonly<Gw2ModifierHooks>): void {
  const spec = compiledModifierSpecs.get(source);

  if (spec) compiledModifierSpecs.set(target, spec);
}

/**
 * Specializes compiled modifier hooks for a fixed trait selection, pruning unselected trait rules and removing
 * redundant per-hit trait-membership checks while preserving rule ordering and equipment bucket policies.
 */
export function specializeModifierHooks(
  source: object,
  traits: ReadonlySet<string | number>
): Readonly<Gw2SpecializedModifierHooks> | null {
  const spec = compiledModifierSpecs.get(source);

  if (!spec) return null;

  const key = [...traits].map(String).sort().join(',');
  const cached = spec.specializedByTraitKey.get(key);

  if (cached) return cached;

  const filterTarget = (target: Gw2ModifierTarget): readonly Readonly<Gw2NormalizedModifierRule>[] => {
    const original = spec.rulesByTarget[target];

    if (!original.length) return original;

    const filtered: Readonly<Gw2NormalizedModifierRule>[] = [];
    for (let index = 0; index < original.length; index += 1) {
      const rule = original[index]!;

      if (rule.requiredTraitId !== undefined && !hasTrait(traits, rule.requiredTraitId)) continue;

      filtered.push(rule.requiredTraitId !== undefined ? Object.freeze({ ...rule, when: rule.innerWhen }) : rule);
    }

    return Object.freeze(filtered);
  };

  const filteredByTarget = {
    criticalChance: filterTarget('criticalChance'),
    criticalDamage: filterTarget('criticalDamage'),
    strikeDamage: filterTarget('strikeDamage'),
    conditionDamage: filterTarget('conditionDamage'),
    conditionDuration: filterTarget('conditionDuration'),
    conditionBaseDuration: filterTarget('conditionBaseDuration')
  };
  const specialized = Object.freeze({
    modifyCriticalChance: createScalarHook(filteredByTarget.criticalChance, 'criticalChance'),
    modifyCriticalDamage: createScalarHook(filteredByTarget.criticalDamage, 'criticalDamage'),
    modifyConditionBaseDuration: createScalarHook(filteredByTarget.conditionBaseDuration, 'conditionBaseDuration'),
    modifyConditionDuration: createScalarHook(filteredByTarget.conditionDuration, 'conditionDuration'),
    modifyStrikeDamage: createDamageHook(filteredByTarget.strikeDamage, 'strikeDamage', spec.policies.strikeDamage),
    modifyConditionDamage: createDamageHook(
      filteredByTarget.conditionDamage,
      'conditionDamage',
      spec.policies.conditionDamage
    )
  });

  if (spec.specializedByTraitKey.size >= MAX_SPECIALIZED_CACHE_ENTRIES) spec.specializedByTraitKey.clear();

  spec.specializedByTraitKey.set(key, specialized);
  return specialized;
}

/**
 * Compiles one complete evaluator object: unused scalar/attribute targets are identities,
 * while damage targets always evaluate equipment participation, even without authored rules.
 *
 * Rules declare a unique id, one or more targets, an operation, and either an
 * amount or factor. Optional `when(context)` gates a rule; `order` controls
 * deterministic execution before declaration order breaks ties.
 *
 * Rule schema:
 * - `id`: required unique, non-empty string.
 * - `target`: one `MODIFIER_TARGET` value or an array of values.
 * - `operation`: `add`, `damage-additive`, or `multiply`.
 * - `amount`: finite number or `(context, target) => number` for additive rules.
 * - `factor`: positive finite number or resolver for multiplicative rules; strike damage and base duration also permit zero.
 * - `parameters`: optional finite named inputs passed to a resolver as its third
 *   argument so preview overlays can patch dynamic formulas safely.
 * - `when`: optional `(context) => boolean` predicate.
 * - `conditionSampleInvariant`: condition-damage predicate/value are independent of application and condition type.
 * - `order`: optional finite number; defaults to zero.
 *
 * `damageBuckets` accepts `strikeDamage` and `conditionDamage` entries. Their
 * `includeSigil` value may be a boolean or `(context) => boolean` and defaults
 * to true.
 *
 * @throws {TypeError} If declarations are malformed or a dynamic value resolves
 * to an unsupported value.
 */
export function createModifierHooks({
  rules = [],
  damageBuckets = {}
}: CreateModifierHooksOptions = {}): Readonly<Gw2ModifierHooks> {
  const normalizedRules = normalizeModifierRules(rules);
  const policies = normalizeBucketPolicies(damageBuckets);
  const rulesByTarget = Object.fromEntries([...TARGETS].map((target) => [target, []])) as unknown as Record<
    Gw2ModifierTarget,
    Gw2NormalizedModifierRule[]
  >;
  for (const rule of normalizedRules) {
    for (const target of rule.targets) rulesByTarget[target].push(rule);
  }

  for (const target of TARGETS) {
    // Stable declaration order is the final tie-breaker for equal rule order.
    rulesByTarget[target].sort(
      (left, right) => left.order - right.order || left.declarationIndex - right.declarationIndex
    );
    Object.freeze(rulesByTarget[target]);
  }

  Object.freeze(rulesByTarget);

  const hooks = Object.freeze({
    modifyAttributes: createAttributeHook(rulesByTarget),
    modifyCriticalChance: createScalarHook(rulesByTarget.criticalChance, 'criticalChance'),
    modifyCriticalDamage: createScalarHook(rulesByTarget.criticalDamage, 'criticalDamage'),
    modifyConditionBaseDuration: createScalarHook(rulesByTarget.conditionBaseDuration, 'conditionBaseDuration'),
    modifyConditionDuration: createScalarHook(rulesByTarget.conditionDuration, 'conditionDuration'),
    modifyStrikeDamage: createDamageHook(rulesByTarget.strikeDamage, 'strikeDamage', policies.strikeDamage),
    modifyConditionDamage: createDamageHook(rulesByTarget.conditionDamage, 'conditionDamage', policies.conditionDamage)
  });
  compiledModifierSpecs.set(hooks, {
    rulesByTarget,
    policies,
    specializedByTraitKey: new Map()
  });
  return hooks;
}

type Gw2ModifierTarget =
  | 'criticalChance'
  | 'criticalDamage'
  | 'strikeDamage'
  | 'conditionDamage'
  | 'conditionDuration'
  | 'conditionBaseDuration'
  | 'attributePower'
  | 'attributePrecision'
  | 'attributeFerocity'
  | 'attributeConditionDamage'
  | 'attributeHealingPower'
  | 'attributeVitality';

type Gw2DamageModifierTarget = 'strikeDamage' | 'conditionDamage';

type Gw2ModifierOperation = 'add' | 'damage-additive' | 'multiply';

/** Modifier state observations expose profession data and boon applications without scheduler or mutation services. */
export interface Gw2ModifierState {
  readonly profession?: object;
}

/** Combat observations support state queries without requiring balance declarations. */
export interface Gw2CombatObservationContext {
  /** Supplied only by the isolated attribute preview, outside persisted builds and simulation configuration. */
  readonly attributePreviewPlayerHealthFraction?: number;
  readonly skillId?: SkillId | null;
  readonly sourceId?: SkillId | null;
  readonly actorType?: SimulationEvent['actorType'] | null;
  readonly state?: Gw2ModifierState;

  readonly config?: Gw2Config;
  readonly time: number;
  readonly event?: SimulationEvent | null;
  readonly condition?: string | null;
  readonly traits?: ReadonlySet<string | number> | null;
  readonly query?: Readonly<Gw2CombatQuery> | null;
  readonly timeline?: Readonly<Gw2TimelineIndex>;
  readonly events?: readonly SimulationEvent[];
  readonly runtime?: Gw2QueryRuntime | null;
}

/** Gameplay modifiers add one explicitly selected catalog to the observed combat facts. */
export interface Gw2ModifierContext extends Gw2CombatObservationContext {
  /** One query samples declarations once; no result survives a separate read at the same timestamp. */
  readonly attributeContributions?: readonly import('#gw2/platform/attributes/types.js').Gw2AttributeContributions[];
  /** Explicit selected catalog for detached queries and profile overrides. */
  readonly catalog: Readonly<CanonicalCatalog>;
  readonly damageInputs?: Gw2DamageInputs;
  readonly criticalChanceContributors?: Gw2CriticalChanceContributor[];
  /** Optional preview/diagnostic sink for strike or condition damage factors; never read by rules. */
  readonly damageContributors?: Gw2ModifierContribution[];
  /** Optional preview/diagnostic sink for condition-duration factors; never read by rules. */
  readonly durationContributors?: Gw2ModifierContribution[];
  /** Optional diagnostic sink for critical-hit multiplier steps; never read by rules. */
  readonly criticalDamageContributors?: Gw2ModifierContribution[];
  readonly conditionSample?: Gw2ConditionSample;
}

/** One traced modifier factor, recorded only when a caller supplies a contributor sink. */
export interface Gw2ModifierContribution {
  readonly id: string;
  readonly label: string;
  /** Additive entries share GW2's outgoing-damage bucket; multipliers apply separately after it. */
  readonly bucket: 'additive' | 'multiplier';
  /** A fraction such as 0.05 for additive entries, or a factor such as 1.25 for multipliers. */
  readonly value: number;
}

type Gw2ModifierNumericResolver = (
  context: Gw2ModifierContext,
  target: Gw2ModifierTarget,
  parameters: Readonly<Record<string, number>>
) => number;

export interface Gw2ModifierRule {
  readonly id: string;
  readonly label?: string;
  /** Identifies the skill supplying this modifier so reference views can use its canonical icon. */
  readonly sourceSkillId?: SkillId;
  readonly target: Gw2ModifierTarget | readonly Gw2ModifierTarget[];
  readonly operation: Gw2ModifierOperation;
  readonly amount?: number | Gw2ModifierNumericResolver;
  readonly factor?: number | Gw2ModifierNumericResolver;
  /** Named patchable inputs for resolver-backed amounts or factors. */
  readonly parameters?: Readonly<Record<string, number>>;
  readonly when?: (context: Gw2ModifierContext) => boolean;
  /** Condition-damage predicate/value depend only on shared runtime state, never the application or condition type. */
  readonly conditionSampleInvariant?: boolean;
  readonly order?: number;
}

interface Gw2NormalizedModifierRule {
  readonly id: string;
  readonly label: string | null;
  readonly targets: readonly Gw2ModifierTarget[];
  readonly operation: Gw2ModifierOperation;
  readonly field: 'amount' | 'factor';
  readonly allowZero: boolean;
  readonly amount?: number | Gw2ModifierNumericResolver;
  readonly factor?: number | Gw2ModifierNumericResolver;
  readonly parameters: Readonly<Record<string, number>>;
  readonly when: ((context: Gw2ModifierContext) => boolean) | null;
  readonly requiredTraitId?: SkillId;
  readonly innerWhen: ((context: Gw2ModifierContext) => boolean) | null;
  readonly order: number;
  readonly declarationIndex: number;
  readonly conditionSampleInvariant: boolean;
}

type Gw2IncludeSigilPolicy = boolean | ((context: Gw2ModifierContext) => boolean);

interface Gw2DamageBucketPolicy {
  readonly includeSigil: Gw2IncludeSigilPolicy;
}

export type Gw2DamageBucketPolicies = Partial<
  Record<Gw2DamageModifierTarget, { readonly includeSigil?: Gw2IncludeSigilPolicy }>
>;

/** Equipment is selected by the query before pure modifier evaluation. */
export interface Gw2DamageInputs {
  readonly strikeSigilBonus?: number;
  readonly conditionSigilBonus?: number;
  readonly equipmentBonus?: number;
}

export type Gw2ModifierHook = (context: Gw2ModifierContext, initialValue: number) => number;

type Gw2AttributeModifierHook = (context: Gw2ModifierContext, initialValue: Gw2Stats) => Gw2Stats;

export interface Gw2ModifierHooks {
  readonly modifyAttributes: Gw2AttributeModifierHook;
  readonly modifyCriticalChance: Gw2ModifierHook;
  readonly modifyCriticalDamage: Gw2ModifierHook;
  readonly modifyStrikeDamage: Gw2ModifierHook;
  readonly modifyConditionDamage: Gw2ModifierHook;
  readonly modifyConditionDuration: Gw2ModifierHook;
  readonly modifyConditionBaseDuration: Gw2ModifierHook;
}
