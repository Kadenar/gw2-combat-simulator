/** Build an isolated baseline for saved inputs in both the site comparison worker and the npm package. */
import { deterministicSimulationConfig } from '#gw2/build-context/simulation-config.js';
import type { BuildContextFactory } from '#gw2/build-context/types.js';
import type { ResolvedPatch } from '#gw2/integrations/patches/selection.js';
import type { Gw2CanonicalBuild } from '#gw2/platform/builds/types.js';
import type { TransitionDelays } from '#gw2/platform/execution/transition-lockouts.js';

export function prepareSavedSimulation(
  createBuildContext: BuildContextFactory,
  build: Gw2CanonicalBuild,
  patch: ResolvedPatch,
  transitionDelays: TransitionDelays,
  conditionTickOffsetMs: number
) {
  const context = createBuildContext({ build, patch, transitionDelays, conditionTickOffsetMs });
  return { rotation: build.rotation, config: deterministicSimulationConfig(context.simulationConfig()) };
}
