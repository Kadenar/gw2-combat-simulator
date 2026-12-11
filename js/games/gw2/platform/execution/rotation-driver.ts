import { normalizeRotation } from '#gw2/platform/builds/rotation.js';
import { gw2CooldownReadyAt } from '#gw2/platform/combat/action-tick.js';
import { GW2_TICK_MS, gw2Time } from '#gw2/platform/combat/clock.js';
import { ACTOR } from '#gw2/platform/constants.js';
import {
  grantRotationEffect,
  rotationEffectName,
  rotationEffectRejection,
  sharedFieryGreatsword
} from '#gw2/platform/equipment/rotation-grants.js';
import type {
  RuntimeDriver,
  RuntimeDriverContext,
  RuntimeDriverRejection
} from '#gw2/platform/execution/driver-contract.js';
import { RotationCursor } from '#gw2/platform/execution/rotation-cursor.js';
import {
  createSkillSelectionContext,
  type TraitSelectionContext
} from '#gw2/platform/profession-definition/runtime-context.js';
import type { RuntimeProfession } from '#gw2/platform/profession-definition/runtime-contract.js';
import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';

/** Rotation commands enter through equipment, resource, and timing gates at each live boundary. */
export function createRotationDriver<T extends object>(
  profession: RuntimeProfession<T>,
  rotation: readonly unknown[]
): RuntimeDriver<T> {
  const cursor = new RotationCursor(normalizeRotation(rotation, profession.catalog, { strict: true }));
  // One driver belongs to one execution; bind selected trait queries on its first live boundary.
  let selectionContext: TraitSelectionContext | undefined;
  function advance(
    {
      runtime,
      evaluateReadiness,
      skillOnBar,
      resetCooldowns,
      advanceFrontier,
      acceptCast,
      acceptBuffCast,
      reject
    }: RuntimeDriverContext<T>,
    buffsOnly: boolean
  ): number | 'handled' | RuntimeDriverRejection {
    selectionContext ??= createSkillSelectionContext(runtime.traits);
    const command = cursor.command;
    let nextCommandAt = Infinity;

    if (command) {
      const resumeAt = runtime.encounter?.rotationResumeAt;

      // Keep all authored inputs queued while encounter work, cooldowns, and resources advance normally.
      if (resumeAt != null && resumeAt > runtime.time) {
        cursor.deferUntil(resumeAt);
        return resumeAt;
      }

      // Reevaluate transformed actions after every actual boundary, before accepting their reservation.
      let skill =
        command.type === 'cast'
          ? profession.catalog.skillsById.get(
              profession.modifySkillId?.(selectionContext, command.skillId) ?? command.skillId
            )
          : undefined;

      if (
        skill &&
        !(
          skill.id === SHARED_SKILL_IDS.SWAP_WEAPONS && sharedFieryGreatsword(runtime.liveEffects.queries, runtime.time)
        )
      )
        skill = profession.resolveCastSkill?.(runtime.mechanicQueries, skill) ?? skill;

      // Selector inputs must resolve before lane reservation; their empty declarations are never executable.
      if (skill?.selector) throw new Error('Unresolved skill selector: ' + skill.name);

      // Only declared grant-only activations may precede a strike; mixed effects and state transitions keep ordinary ordering.
      if (
        buffsOnly &&
        (command.type !== 'cast' ||
          command.concurrentOffsetMs == null ||
          !skill ||
          Number(skill.castTimeMs) !== 0 ||
          skill.independentCast ||
          // Bar and weapon swaps change damage state even when their declared payload contains only boons.
          skill.inputCategory != null ||
          skill.canCastConcurrently === false ||
          !skill.effects?.length ||
          !skill.effects.every((effect) => effect.type === 'buff' || effect.type === 'boon') ||
          skill.tasks?.length ||
          skill.sideEffects?.length ||
          skill.effectVariants?.length)
      )
        return Infinity;

      // A forbidden overlap is permanently invalid, so it cannot reserve a lane or wait for cooldown readiness.
      if (command.type === 'cast' && command.concurrentOffsetMs != null && skill?.canCastConcurrently === false) {
        advanceFrontier('command rejection');
        reject(`${skill.name} cannot be cast concurrently.`);
        return 'handled';
      }

      const requested = cursor.requestAt(runtime.time, skill);

      if (requested < runtime.time || (command.type === 'cast' && !skill)) {
        if (buffsOnly) return Infinity;

        advanceFrontier('command rejection');
        reject(skill ? 'Concurrent command cannot backdate the clock.' : 'Unknown skill.');
        return 'handled';
      }

      nextCommandAt = Math.max(
        requested,
        command.type === 'cast' ? runtime.inputReadyAt : 0,
        skill && !skill.independentCast && Number(skill.castTimeMs) > 0 && !skill.stunbreak ? cursor.selfStunUntil : 0
      );

      // Every cast enters on an absolute action tick, even after an off-grid wait, overlap, or resource wake.
      if (command.type === 'cast') nextCommandAt = gw2CooldownReadyAt(nextCommandAt);

      if (nextCommandAt <= runtime.time) {
        if (buffsOnly) {
          // A blocked overlap must still observe queued gains before normal readiness can reject or retry it.
          if (command.type !== 'cast' || !skill || !evaluateReadiness(skill, command).ready) return Infinity;

          acceptBuffCast(skill, command);
          return 'handled';
        }

        advanceFrontier('command');

        if (command.type === 'wait') {
          const end = gw2Time(runtime.time + command.durationMs / 1000);

          // Every authored command retains its timeline row, including waits and environment controls.
          if (runtime.output !== 'score')
            runtime.steps.push({
              rotationCommandIndex: cursor.index,
              skillName: 'Wait',
              start: Math.round(runtime.time * 1000),
              end: Math.round(end * 1000)
            });

          cursor.acceptWait(end);
          return 'handled';
        }

        if (command.type === 'combat-start') {
          if (runtime.output !== 'score')
            runtime.steps.push({
              rotationCommandIndex: cursor.index,
              skillName: 'Combat Start',
              start: Math.round(runtime.time * 1000),
              end: Math.round(runtime.time * 1000)
            });

          runtime.engagementController.consumeMarker(runtime.time);
          runtime.effects.emit({
            kind: 'packet',
            event: {
              type: 'combat_start',
              at: runtime.time,
              source: 'Runtime',
              sourceId: 'combat-start',
              actorType: ACTOR.ENVIRONMENT
            }
          });
          cursor.consume();
          return 'handled';
        }

        if (command.type === 'cooldown-reset') {
          if (runtime.output !== 'score')
            runtime.steps.push({
              rotationCommandIndex: cursor.index,
              skillName: 'Cooldown Reset',
              start: Math.round(runtime.time * 1000),
              end: Math.round(runtime.time * 1000)
            });

          resetCooldowns();
          profession.onCooldownReset?.(runtime.mechanics);
          // Publish the accepted reset after its resource and recharge transitions.
          runtime.effects.emit({
            kind: 'packet',
            event: {
              type: 'marker',
              at: runtime.time,
              source: 'platform',
              sourceId: 'cooldown-reset',
              actorType: ACTOR.ENVIRONMENT,
              action: 'cooldown-reset',
              name: 'Cooldown Reset'
            }
          });
          cursor.consume();
          return 'handled';
        }

        if (command.type === 'precast' || command.type === 'buff') {
          if (
            command.type === 'precast' &&
            (runtime.engagement.active ||
              (runtime.engagement.explicit && runtime.engagement.preparationComplete(runtime.time)))
          ) {
            reject('Relic preparation is only available before Combat Start.');
            return 'handled';
          }

          const rejection = rotationEffectRejection(runtime, command);

          if (rejection) {
            reject(rejection);
            return 'handled';
          }

          if (runtime.output !== 'score')
            runtime.steps.push({
              rotationCommandIndex: cursor.index,
              skillName: rotationEffectName(command),
              start: Math.round(runtime.time * 1000),
              end: Math.round(runtime.time * 1000)
            });

          grantRotationEffect(runtime, command, { comboOwnerId: profession.id, skillOnBar });
          cursor.consume();
          return 'handled';
        }

        if (!skill) throw new Error('Cast has no skill.');

        const availability = evaluateReadiness(skill, command);

        if (!availability.ready) {
          // The coordinator rejects only after same-time cleanup, which can unlock this command.
          if (availability.retryAt == null) return { rejection: availability.reason };

          if (!Number.isFinite(availability.retryAt) || availability.retryAt <= runtime.time)
            return { rejection: `${availability.reason} (no future retry boundary).` };

          // GW2 retries wait for an absolute action tick, including deadlines less than a microsecond after a tick.
          const tickAt = gw2CooldownReadyAt(availability.retryAt);
          nextCommandAt = tickAt < availability.retryAt ? gw2Time(tickAt + GW2_TICK_MS / 1000) : tickAt;
        } else {
          acceptCast(skill, command);
          return 'handled';
        }
      }
    }

    return nextCommandAt;
  }

  return {
    cursor,
    advance: (context) => advance(context, false),
    advanceBuff: (context) => advance(context, true) === 'handled'
  };
}
