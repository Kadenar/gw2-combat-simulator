import { readRotationConditionTickOffset } from '#gw2/app/import-export/rotation-condition-clock.js';
import { readRotationTransitionDelays } from '#gw2/app/import-export/rotation-transition-delays.js';
import type { ComparisonRequest, ComparisonSource } from '#gw2/app/page/benchmarks/comparison/model.js';
import { loadBuildContext } from '#gw2/build-context/load.js';
import { deterministicSimulationConfig } from '#gw2/build-context/simulation-config.js';
import type { BuildContextModule } from '#gw2/build-context/types.js';
import { fetchJsonAsset, getRotationItems } from '#gw2/integrations/assets.js';
import { normalizeTransitionDelays, type TransitionDelays } from '#gw2/platform/execution/transition-lockouts.js';

/** Use the same canonical build codec and attribute/configuration pipeline as the workspace and preset checks. */
export function prepareComparisonRequest(
  adapter: BuildContextModule,
  buildData: unknown,
  rotationItems: unknown,
  conditionTickOffsetMs = 0,
  transitionDelays: TransitionDelays = normalizeTransitionDelays(undefined)
): ComparisonRequest {
  if (!buildData || typeof buildData !== 'object' || Array.isArray(buildData)) throw new Error('Invalid saved build.');

  if (!Array.isArray(rotationItems) || !rotationItems.length) throw new Error('A saved rotation is required.');

  const build = adapter.toApplicationBuild({ ...buildData, rotation: rotationItems });
  const context = adapter.createBuildContext({
    build,
    patch: adapter.profession.resolvePatch(),
    transitionDelays,
    conditionTickOffsetMs
  });
  return {
    gameId: 'gw2',
    contentId: adapter.profession.id,
    rotation: build.rotation,
    config: deterministicSimulationConfig(context.simulationConfig())
  };
}

/** Imports carry their commands and timing together. Manifest rows fetch their separate rotation asset. */
export async function loadComparisonRequest(row: ComparisonSource, buildData: unknown): Promise<ComparisonRequest> {
  if (!('importId' in row) && !row.rotation) throw new Error('This preset has no saved rotation.');

  const [adapter, rotationData] = await Promise.all([
    loadBuildContext(row.profession),
    'importId' in row ? buildData : fetchJsonAsset(row.rotation!, { optional: true })
  ]);

  if (!adapter) throw new Error(`Unknown profession: ${row.profession}`);

  const items = getRotationItems(rotationData);
  const request = prepareComparisonRequest(
    adapter,
    buildData,
    items,
    readRotationConditionTickOffset(rotationData) ?? 0,
    'importId' in row ? (readRotationTransitionDelays(rotationData) ?? undefined) : undefined
  );

  // Imported commands that the codec skips would produce a misleading DPS curve.
  if ('importId' in row && request.rotation.length !== items?.length)
    throw new Error('The build contains unreadable rotation commands.');

  return request;
}
