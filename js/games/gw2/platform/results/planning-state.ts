import { gw2CooldownReadyAt } from '#gw2/platform/combat/action-tick.js';
import type { EffectState } from '#gw2/platform/combat/effect-state.js';
import type { AutoattackChainController } from '#gw2/platform/execution/autoattack-chains.js';
import type { AvailabilityResult } from '#gw2/platform/execution/availability.js';
import type { CooldownController } from '#gw2/platform/execution/cooldown-contracts.js';
import { skillFlipVisible, type SkillFlipWindows } from '#gw2/platform/execution/skill-flips.js';
import { composePlanningState } from '#gw2/platform/profession-definition/state.js';
import { SHARED_STATE_IDS as STATE } from '#gw2/platform/results/state-ids.js';
import type { Gw2PlanningStateInput, Gw2SimulationPlanningState } from '#gw2/platform/results/types.js';
import type { Skill, SkillId } from '#gw2/platform/skills/types.js';

/** Projects one observed boundary into detached public fields, using only recharge observations and profession data. */
export function planningState<T extends object>(
  input: Gw2PlanningStateInput<T> & {
    readonly combatActive: boolean;
    readonly flips: Readonly<SkillFlipWindows>;
    readonly autoattackController: Pick<AutoattackChainController, 'snapshot'>;
    readonly cooldownController: Pick<CooldownController, 'cooldownSkillIds' | 'readyAt' | 'ammoSkillIds' | 'readAmmo'>;
    readonly pendingRecharges?: ReadonlyMap<SkillId, number>;
  },
  project: (input: Gw2PlanningStateInput<T>) => unknown,
  availability: (skill: Skill) => AvailabilityResult,
  effects: readonly EffectState[]
): Gw2SimulationPlanningState {
  const endTime = input.time;
  // A running command replaces the finished timer left by its previous use.
  const readyAtBySkillId = new Map([
    ...[...input.cooldownController.cooldownSkillIds()].map(
      (id) => [id, input.cooldownController.readyAt(id)!] as const
    ),
    ...(input.pendingRecharges ?? [])
  ]);
  // Keep distinct skills separate even when their display names match.
  const cooldownsBySkillId = Object.fromEntries(
    [...readyAtBySkillId].map(([id, readyAt]) => {
      return [
        String(id),
        {
          readyAtMs: Math.round(gw2CooldownReadyAt(readyAt) * 1000),
          remainingMs: Math.max(0, Math.round((gw2CooldownReadyAt(readyAt) - endTime) * 1000))
        }
      ];
    })
  );
  // Publish detached display facts; execution keeps recharge work and lockouts, and UI deadlines use the detection tick.
  const ammoEntries = [...input.cooldownController.ammoSkillIds()].map((id) => {
    const value = input.cooldownController.readAmmo(id)!;
    return [
      id,
      {
        charges: value.charges,
        maximum: value.maximum,
        nextRechargeAt: value.nextRechargeAt == null ? null : gw2CooldownReadyAt(value.nextRechargeAt)
      }
    ] as const;
  });
  const ammoBySkillId = Object.fromEntries(ammoEntries);
  const projected = project({
    profession: input.profession,
    time: input.time,
    activeWeaponSet: input.activeWeaponSet,
    config: input.config,
    catalog: input.catalog
  });
  return {
    // Query every castable candidate while the runtime exists, then detach the verdicts with the observation.
    availability: structuredClone(
      Object.fromEntries(
        input.catalog.skills
          .filter((skill) => !skill.rotationInputExcluded)
          .map((skill) => [String(skill.id), availability(skill)])
      )
    ),
    effects: structuredClone(effects),
    atSeconds: endTime,
    combatActive: input.combatActive,
    cooldownsBySkillId,
    ammoBySkillId,
    activeWeaponSet: input.activeWeaponSet,
    // Projectors select public fields without mutation; this boundary alone detaches them from live owners.
    profession: structuredClone(
      composePlanningState([
        // Missing observations contribute no fields; private runtime state is never implicitly published.
        projected ?? {},
        // Shared windows appear under the public state key without returning storage ownership to professions.
        {
          // Every declared root has an expected step, independent of the profession's projection conventions.
          [STATE.AUTOATTACK_CHAINS]: input.autoattackController.snapshot(),
          [STATE.AVAILABLE_FLIPS]: Object.fromEntries(
            Object.entries(input.flips).filter(([, window]) => skillFlipVisible(window, endTime))
          )
        }
      ])
    )
  };
}
