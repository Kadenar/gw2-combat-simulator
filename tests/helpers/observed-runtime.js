import { createAutoattackChainController } from '#gw2/platform/execution/autoattack-chains.js';
import { planningState } from '#gw2/platform/results/planning-state.js';
import { createCombatExecution } from '#gw2/platform/simulation/combat-execution.js';
import { runGw2Runtime, runRuntime } from '#gw2/platform/simulation/runtime.js';
import { prepareSimulationConfig } from '#tests/helpers/simulation-config.js';

const observed = new WeakMap();

/** Captures real planning verdicts after a minimal, explicitly initialized Core/elite state. */
export function planningFixture(family, config = {}, initialize = () => {}) {
  const profession = family.runtimeFor(config);
  return runGw2Runtime({
    profession: {
      ...profession,
      initialize(runtime) {
        profession.initialize?.(runtime);
        initialize(runtime);
      }
    },
    config,
    rotation: []
  }).planningState;
}

/** Runs family cases through the composed runtime hooks and records the observed runtime owner. */
export function createObservedProfessionSimulator(profession, baseConfig) {
  return (specialization = baseConfig.specialization ?? 'Core', rotation, overrides = {}, observation) => {
    const config = { ...prepareSimulationConfig(baseConfig, overrides), specialization };
    return observeGw2Runtime({ profession: profession.runtimeFor(config), config, rotation, observation });
  };
}

/** Engine contracts inspect the actual owner through initialization, without exposing internal fields in public results. */
export function observeGw2Runtime(options) {
  let runtime;
  const execution = createCombatExecution(options.profession, options.rotation ?? []);
  const result = runRuntime({
    ...options,
    execution: {
      ...execution,
      initialize(context) {
        runtime = context;
        execution.initialize?.(context);
        // Fixture setup observes the engine owner explicitly; native hooks still receive author capabilities.
        options.engineInitialize?.(context);

        if (options.config?.initialEndurance != null && options.profession.endurance) {
          const maximum = options.profession.endurance.maximum(context.mechanics);
          // Native starting controls may already have initialized the pool; fixtures apply only the remaining delta.
          const current = options.profession.endurance.state(context.mechanics).value;
          const desired = Math.min(maximum, Math.max(0, options.config.initialEndurance));

          if (current > desired) context.endurance.spend(current - desired);
          else if (current < desired) context.endurance.grant(desired - current);
        }
      }
    }
  });
  observed.set(result, runtime);
  return result;
}

/** Returns the owner captured for this exact run; score and detailed calls never share observations. */
export function observedRuntime(result) {
  const runtime = observed.get(result);

  if (!runtime) throw new Error('No runtime observed for this result.');

  return runtime;
}

/** Observe selected public fields through the production detachment boundary, without running combat. */
export function projectObservedPlanningState(family, input) {
  const config = { ...input.config, specialization: input.profession.specialization.kind };
  const runtime = family.runtimeFor(config);
  return planningState(
    {
      time: input.time ?? 0,
      activeWeaponSet: input.activeWeaponSet ?? 1,
      catalog: input.catalog ?? runtime.catalog,
      profession: input.profession,
      flips: input.flips ?? {},
      // Isolated projection fixtures start with fresh execution state unless they supply an observed controller.
      autoattackController:
        input.autoattackController ?? createAutoattackChainController(input.catalog ?? runtime.catalog),
      combatActive: false,
      // Profession-only observations never read the caller's unrelated engine collaborators.
      cooldownController: {
        cooldownSkillIds: () => [],
        ammoSkillIds: () => [],
        readyAt: () => undefined,
        readAmmo: () => undefined
      },
      config
    },
    runtime.projectPlanningState,
    () => ({ ready: true }),
    []
  );
}

/** Inspect only the profession projection when shared execution observations are irrelevant. */
export function projectObservedState(family, input) {
  return projectObservedPlanningState(family, input).profession;
}
