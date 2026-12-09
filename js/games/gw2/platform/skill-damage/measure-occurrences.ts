import { CONDITION_FORMULAS } from '#gw2/platform/combat/formulas.js';
import type { Gw2DamageCalculation } from '#gw2/platform/events/events.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import type { Gw2ProfessionSource } from '#gw2/platform/profession-definition/family-contract.js';
import type { Gw2ResolvedConditionApplication } from '#gw2/platform/resolver/condition-resolution.js';
import { DamageCalculationError } from '#gw2/platform/skill-damage/errors.js';
import { executeDamageOccurrence } from '#gw2/platform/skill-damage/run-occurrence.js';
import type {
  SkillDamageConditionRow,
  SkillDamageEvaluation,
  SkillDamageMeasurement,
  SkillDamageOccurrence,
  SkillDamageOccurrenceResult,
  SkillDamageRequest,
  SkillDamageStrikeBreakdown,
  SkillDamageStrikeComponent
} from '#gw2/platform/skill-damage/types.js';
import type { CanonicalCatalog } from '#gw2/platform/skills/types.js';

type ConditionApplication = Gw2ResolvedConditionApplication;

type StrikeHit = Gw2ResolverEvent & {
  readonly damage: number;
  readonly damageCalculation?: Gw2DamageCalculation;
  readonly hits?: number;
  readonly coefficient?: number;
  readonly criticalChance?: number;
  readonly criticalDamage?: number;
  readonly resolvedWeaponStrength?: number;
};

export type SkillDamageCache = Map<string, SkillDamageOccurrenceResult>;

const contentIds = new WeakMap<Gw2ProfessionSource, number>();

let nextContentId = 0;

/** Measure isolated occurrences; included trait procs add to the skill execution that earned them. */
export function evaluateSkillDamage(
  request: SkillDamageRequest,
  profession: Gw2ProfessionSource,
  cache?: SkillDamageCache
): SkillDamageEvaluation {
  let contentId = contentIds.get(profession);

  if (contentId == null) {
    contentId = ++nextContentId;
    contentIds.set(profession, contentId);
  }

  const configKey = `${contentId}|${JSON.stringify(request.config)}|${JSON.stringify(request.inputs)}`;
  return {
    occurrences: request.occurrences.map((occurrence) => {
      const key = `${configKey}|${JSON.stringify(occurrence)}`;
      let result = cache?.get(key);

      if (!result) result = evaluateOccurrence(request, profession, occurrence);

      if (cache) {
        cache.delete(key);
        cache.set(key, result);

        if (cache.size > 256) cache.delete(cache.keys().next().value!);
      }

      return result;
    })
  };
}

/** Variants keep their own calculation failures instead of disappearing or changing the primary silently. */
function evaluateOccurrence(
  request: SkillDamageRequest,
  profession: Gw2ProfessionSource,
  occurrence: SkillDamageOccurrence
): SkillDamageOccurrenceResult {
  const run = (entry: SkillDamageOccurrence) => {
    try {
      const result = executeDamageOccurrence(profession, request.config, entry, request.inputs);
      const measurement = measureResolvedEvents(result.events, result.castSeconds, result.catalog);
      return {
        measurement,
        status: measurement.total > 0 ? ('measured' as const) : ('zero' as const),
        damaging: result.damaging
      };
    } catch (error) {
      return {
        measurement: null,
        status: error instanceof DamageCalculationError ? error.status : ('failed' as const),
        reason: error instanceof Error ? error.message : String(error),
        damaging: true
      };
    }
  };

  const variants = (occurrence.variants ?? []).map((variant) => ({
    id: variant.id,
    label: variant.label,
    ...run({
      ...occurrence,
      inputs: { ...occurrence.inputs, ...variant.inputs },
      cast: { ...occurrence.cast, ...variant.cast }
    })
  }));
  const primary = variants.find((variant) => variant.id === occurrence.primaryVariantId) ?? variants.at(-1);
  return {
    ...(primary ?? run(occurrence)),
    id: occurrence.id,
    variants,
    primaryVariantId: primary?.id,
    unit: occurrence.unit,
    assumptions: occurrence.assumptions ?? []
  };
}

/** Strikes and condition applications from one resolved execution, with conditions attributed to their owners. */
function measureResolvedEvents(
  events: readonly Gw2ResolverEvent[],
  castSeconds: number,
  catalog: CanonicalCatalog
): SkillDamageMeasurement {
  const strikes = events.filter(
    (event): event is StrikeHit =>
      event.type === 'damage' &&
      typeof event.damage === 'number' &&
      (event.damageKind !== 'condition' || event.flatDamage != null)
  );
  const conditions = events.filter(
    (event): event is ConditionApplication =>
      typeof event.condition === 'string' && typeof event.effectiveDuration === 'number'
  );
  return measureEvents(strikes, conditions, castSeconds, catalog);
}

function measureEvents(
  strikes: readonly StrikeHit[],
  applications: readonly ConditionApplication[],
  castSeconds: number,
  catalog: CanonicalCatalog
): SkillDamageMeasurement {
  const strikeHits = strikes.filter((hit) => hit.damageKind !== 'condition');
  const strike = strikeHits.reduce((total, hit) => total + hit.damage, 0);
  const conditions = conditionRows(applications, catalog);
  const conditionDamage =
    conditions.reduce((total, row) => total + row.damage, 0) +
    strikes.filter((hit) => hit.damageKind === 'condition').reduce((total, hit) => total + hit.damage, 0);
  return {
    castSeconds,
    hits: strikeHits.reduce((total, hit) => total + (Number(hit.hits) || 1), 0),
    coefficient: strikeHits.reduce((total, hit) => total + (Number(hit.coefficient) || 0), 0),
    strike,
    conditionDamage,
    total: strike + conditionDamage,
    strikeComponents: strikeComponents(strikeHits),
    conditions
  };
}

/** Group by the damage actor so phantasms never inherit the player's displayed calculation inputs. */
function strikeComponents(strikes: readonly StrikeHit[]): SkillDamageStrikeComponent[] {
  return (['player', 'phantasm'] as const).flatMap((source) => {
    const hits = strikes.filter((hit) => (hit.summonKind === 'phantasm' ? 'phantasm' : 'player') === source);

    if (!hits.length) return [];

    return [
      {
        source,
        hits: hits.reduce((total, hit) => total + (Number(hit.hits) || 1), 0),
        coefficient: hits.reduce((total, hit) => total + (Number(hit.coefficient) || 0), 0),
        damage: hits.reduce((total, hit) => total + hit.damage, 0),
        breakdown: strikeBreakdown(hits)
      }
    ];
  });
}

/** Sums counted hits; the factor list comes from the first hit, and a flag says when later hits differed. */
function strikeBreakdown(strikes: readonly StrikeHit[]): SkillDamageStrikeBreakdown | null {
  const calculated = strikes.filter((hit) => hit.damageCalculation);
  const first = calculated[0];

  if (!first?.damageCalculation) return null;

  const calculation = first.damageCalculation;
  let baseDamage = 0;
  let nonCriticalDamage = 0;
  let criticalDamage = 0;
  for (const hit of calculated) {
    const facts = hit.damageCalculation!;
    baseDamage += facts.baseDamage;
    nonCriticalDamage += facts.baseDamage * facts.outgoingMultiplier;
    criticalDamage += facts.baseDamage * (hit.criticalDamage ?? 1) * facts.outgoingMultiplier;
  }

  return {
    weaponStrength: Number.isFinite(Number(first.resolvedWeaponStrength)) ? Number(first.resolvedWeaponStrength) : null,
    power: calculation.power,
    baseDamage,
    nonCriticalDamage,
    criticalDamage,
    criticalChance: first.criticalChance ?? 0,
    criticalDamageMultiplier: first.criticalDamage ?? 1,
    averagedCriticalMultiplier: calculation.criticalMultiplier,
    outgoingMultiplier: calculation.outgoingMultiplier,
    contributors: calculation.outgoingContributors ?? [],
    // A single formula explains the total only when every hit uses the same inputs and contributor factors.
    variesAcrossHits:
      calculated.length !== strikes.length ||
      calculated.some((hit) => {
        const facts = hit.damageCalculation!;
        return (
          facts.power !== calculation.power ||
          hit.resolvedWeaponStrength !== first.resolvedWeaponStrength ||
          hit.criticalChance !== first.criticalChance ||
          hit.criticalDamage !== first.criticalDamage ||
          facts.criticalMultiplier !== calculation.criticalMultiplier ||
          facts.outgoingMultiplier !== calculation.outgoingMultiplier ||
          JSON.stringify(facts.outgoingContributors) !== JSON.stringify(calculation.outgoingContributors)
        );
      })
  };
}

/** Keep trait ownership explicit; shared skill effects use their emitted attribution before the source profile name. */
function conditionAttribution(application: ConditionApplication, catalog: CanonicalCatalog): string {
  const traitId = application.traitId ?? (application.source === 'Trait' ? application.sourceId : undefined);
  const trait = traitId == null ? undefined : catalog.traits.find((entry) => entry.id === traitId);
  return (
    trait?.name ??
    application.skillName ??
    catalog.skillsById.get(application.sourceId)?.name ??
    String(application.sourceId)
  );
}

/** Keep different owners separate even when their condition damage and duration match. */
function conditionRows(
  applications: readonly ConditionApplication[],
  catalog: CanonicalCatalog
): SkillDamageConditionRow[] {
  const rows = new Map<string, SkillDamageConditionRow>();
  for (const application of applications) {
    // Only conditions with a damage formula belong in a damage table; control conditions deal nothing.
    if (!Object.hasOwn(CONDITION_FORMULAS, application.condition) && !(application.damage > 0)) continue;

    const calculation = application.conditionCalculation;
    const facts = {
      condition: application.condition,
      attribution: conditionAttribution(application, catalog),
      baseDurationSeconds: calculation?.baseDuration ?? application.duration ?? 0,
      effectiveDurationSeconds: application.effectiveDuration,
      durationMultiplier: calculation?.durationMultiplier ?? 1,
      baseDurationMultiplier: calculation?.baseDurationMultiplier ?? 1,
      durationContributors: calculation?.durationContributors ?? [],
      conditionDamageAttribute: calculation?.conditionDamage ?? null,
      damagePerStackSecond: calculation?.rate ?? null,
      multiplier: calculation?.multiplier ?? null,
      damageContributors: calculation?.damageContributors ?? []
    };
    const key = JSON.stringify([application.source, application.sourceId, application.traitId, facts]);
    const previous = rows.get(key);
    rows.set(key, {
      ...facts,
      stacks: (previous?.stacks ?? 0) + application.stacks,
      damage: (previous?.damage ?? 0) + application.damage
    });
  }

  return [...rows.values()];
}
