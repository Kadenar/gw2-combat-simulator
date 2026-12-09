/** Compare relics with the configured target's health progression on one shared observation window. */
import {
  buildRelicComparisonModel,
  type RelicComparisonModel,
  type RelicKillResult
} from '#gw2/app/optimizer/relic-comparison/relic-comparison.js';
import type { RelicComparisonCalculationRequest } from '#gw2/app/optimizer/relic-comparison/types.js';
import { MAX_RELIC_COMPARISON_ALTERNATIVES } from '#gw2/app/optimizer/relic-comparison/types.js';
import { buildDamageSeries } from '#gw2/app/results/charts/time-series-model.js';
import type { Gw2ProfessionSource } from '#gw2/platform/profession-definition/family-contract.js';
import type { Gw2SimulationObservations, Gw2SimulationResult } from '#gw2/platform/results/types.js';
import { simulateGw2 } from '#gw2/platform/simulation/simulate.js';

export function calculateRelicComparison(
  request: RelicComparisonCalculationRequest,
  profession: Gw2ProfessionSource,
  simulate: typeof simulateGw2 = simulateGw2
): RelicComparisonModel {
  const relics = [
    request.equippedRelic,
    ...new Set(request.comparisonRelics.filter((relic) => relic !== request.equippedRelic))
  ];

  if (relics.length > MAX_RELIC_COMPARISON_ALTERNATIVES + 1)
    throw new RangeError(`Compare at most ${MAX_RELIC_COMPARISON_ALTERNATIVES} alternative relics at once.`);

  const configs = [...relics, ''].map((relic, index) => ({
    ...request.baseConfig,
    relic,
    ...(index > 0 && relic === 'Thorns' ? { initialThornsStacks: request.initialStacks } : null)
  }));
  // Health thresholds and encounter transitions follow each run's damage, just as in the main simulation.
  const results = configs.map((config) =>
    simulate({ profession, rotation: request.rotation, config, output: 'observations' })
  );
  // Stop at the first death or rotation end, including the no-relic run, before any curve would count idle time.
  const end = Math.min(...results.map((result) => Math.min(result.rotationEndTime, result.combatEndTime)));
  // One origin prevents relic-triggered first hits from changing denominators between runs.
  const start = Math.min(...results.map((result) => result.dpsStartTime));
  const series = (result: Gw2SimulationObservations, direct = false) =>
    buildDamageSeries({
      ...result,
      dpsStartTime: start,
      combatEndTime: end,
      resolvedEvents: direct
        ? result.resolvedEvents.filter((event) => event.source === 'Relic' || event.name?.startsWith('Relic of '))
        : result.resolvedEvents
    }).dps;
  const kill = (
    result: Pick<Gw2SimulationResult, 'deathTime' | 'dpsStartTime' | 'combatEndTime'>
  ): RelicKillResult => ({
    killTimeMs: result.deathTime == null ? null : (result.deathTime - result.dpsStartTime) * 1000,
    observedMs: (result.combatEndTime - result.dpsStartTime) * 1000
  });
  return buildRelicComparisonModel({
    runs: relics.map((relic, index) => ({
      relic,
      dps: series(results[index]),
      directDps: series(results[index], true),
      kill: kill(results[index])
    })),
    withoutRelicDps: series(results[results.length - 1])
  });
}
