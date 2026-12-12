/** Connects timeline gestures to complete edits while preserving captured-command guards. */
import { cursorPreview, hasPendingAutoattack, professionPlanningState } from '#gw2/app/rotation/context.js';
import { cursorPreviewReady } from '#gw2/app/rotation/cursor-preview.js';
import { resolveEntryDisplaySkill, resolveEntrySkill } from '#gw2/app/rotation/editing/actions.js';
import {
  activationDamageCommitMs,
  openActivationEditor,
  suggestedActivationInterruptMs
} from '#gw2/app/rotation/editing/activation-editor.js';
import { castEditorForSkill, openProfessionCastEditor } from '#gw2/app/rotation/editing/cast-editor.js';
import { commitRotationEdit } from '#gw2/app/rotation/editing/commit.js';
import {
  hasConfigurableDoubleEdgeOutcome,
  openDoubleEdgeEditor
} from '#gw2/app/rotation/editing/double-edge-editor.js';
import { openEffectEditor } from '#gw2/app/rotation/editing/effect-editor.js';
import { updateRotationEntry } from '#gw2/app/rotation/editing/operations.js';
import { capturePaletteInput } from '#gw2/app/rotation/palette/input.js';
import { dispatchPaletteDrop } from '#gw2/app/rotation/palette/interactions.js';
import { paletteActiveSetSigils } from '#gw2/app/rotation/palette/model.js';
import type { RotationSkill } from '#gw2/app/rotation/skill-types.js';
import type { TimelineInteractionOptions } from '#gw2/app/rotation/timeline/interactions.js';
import {
  currentTimelineResults,
  timelineImpactOffsets,
  timelineItem,
  timelineTargetImpactDetails
} from '#gw2/app/rotation/timeline/model.js';
import { COMBAT_START_ICON, WAIT_ICON } from '#gw2/app/shared/icons.js';
import type { ProfessionAppState } from '#gw2/app/types.js';
import { GW2_TICK_MS } from '#gw2/platform/combat/clock.js';
import { rotationBuffEquipped } from '#gw2/platform/equipment/rotation-effects.js';
import type { SimulationStep } from '#gw2/platform/results/types.js';
import type { Skill } from '#gw2/platform/skills/types.js';
import { openDurationEditor } from '#ui/rotation/editing/duration-editor.js';

/** Uses the simulated duration when available so runtime instant-cast conversions get the correct editor mode. */
function timelineFullCastMs(
  step: SimulationStep | null | undefined,
  skill: Pick<Skill, 'castTimeMs'> | undefined
): number {
  const simulatedDuration = Number(step?.fullCastMs);

  if (step?.fullCastMs != null && Number.isFinite(simulatedDuration)) {
    return Math.max(0, Math.round(simulatedDuration));
  }

  return Math.max(0, Math.round(Number(skill?.castTimeMs) || 0));
}

// Wait edits use the GW2 action-tick grid for both typed values and native number stepping.
// Each editor also checks command identity on Apply because an open popover can outlive its captured index.
function editRotationDuration(app: ProfessionAppState, index: number, event?: Event): void {
  const entry = app.build.rotation[index];

  if (entry === undefined) return;

  const item = timelineItem(entry);
  const eventTarget = event?.currentTarget;
  const anchor =
    (eventTarget instanceof HTMLElement ? eventTarget : null) ||
    document.querySelector<HTMLElement>(`#rotation-timeline .rot-wait-badge[data-idx="${index}"]`);

  if (!anchor) return;

  openDurationEditor({
    anchor,
    heading: 'Edit wait',
    name: 'Wait',
    icon: anchor.closest('.rot-skill')?.querySelector<HTMLImageElement>('img')?.src || WAIT_ICON,
    label: 'Duration',
    value: Number(item.durationMs) || GW2_TICK_MS,
    minimumMs: GW2_TICK_MS,
    stepMs: GW2_TICK_MS,
    onApply(durationMs) {
      const currentEntry = app.build.rotation[index];

      if (currentEntry !== entry) return;

      commitRotationEdit(app, { type: 'update', index, changes: { durationMs } });
    }
  });
}

// "Activation" here means either interrupting a cast-bar skill or placing an
// instant skill during the previous cast. The simulated duration selects the
// appropriate editor, including runtime instant-cast conversions. The anchor is
// the whole .rot-skill card so the popover positions correctly.
function editRotationActivation(app: ProfessionAppState, index: number, event?: Event): void {
  const entry = app.build.rotation[index];

  if (entry === undefined) return;

  if (entry.type === 'precast' || entry.type === 'buff') {
    const anchor = event?.currentTarget;

    if (!(anchor instanceof HTMLElement)) return;

    let captured = entry;
    // Offer the buffs whose equipment is on the weapon set active just before this entry.
    const activeSetSigils = paletteActiveSetSigils(capturePaletteInput(app, index));
    openEffectEditor({
      anchor,
      type: entry.type,
      command: entry,
      buffAvailable: (buff) => rotationBuffEquipped(buff, activeSetSigils),
      onChange(command) {
        if (app.build.rotation[index] !== captured) return;

        const changes =
          command.type === 'precast'
            ? { relic: command.relic, durationMs: command.durationMs, charges: command.charges }
            : { buff: command.buff, durationMs: command.durationMs };
        commitRotationEdit(app, { type: 'update', index, changes });
        captured = app.build.rotation[index] as typeof command;
      }
    });
    return;
  }

  const item = timelineItem(entry);
  const results = currentTimelineResults(app);
  const step = results?.steps?.find((candidate) => candidate.rotationCommandIndex === index && !candidate.invalid);
  // Inspect the executed bar face while edits continue to preserve the command's generic input identity.
  const skill: RotationSkill | undefined = resolveEntryDisplaySkill(
    app,
    item.command,
    step?.invalid ? undefined : step?.skillId
  );

  // The displayed skill selects its profession editor; edits retain the authored command's identity.
  const descriptor = castEditorForSkill(app, skill);

  if (skill && descriptor && item.command.type === 'cast' && cursorPreviewReady(app.analysis.state)) {
    const target = event?.currentTarget;
    const anchor =
      (target instanceof HTMLElement ? target : null) ||
      document.querySelector<HTMLElement>(`#rotation-timeline .rot-edit-activation[data-idx="${index}"]`);

    if (!anchor) return;

    openProfessionCastEditor({
      app,
      anchor,
      skill,
      descriptor,
      insertionIndex: index,
      command: item.command,
      onApply(patch) {
        if (app.build.rotation[index] !== entry) return;

        commitRotationEdit(app, { type: 'update', index, changes: patch });
      }
    });
    return;
  }

  const isCombatStart = item.type === 'combat-start';
  // Away-from-target and delayed-impact casts model precasts, so they apply only before the authored combat marker.
  const combatStartIndex = app.build.rotation.findIndex((command) => command.type === 'combat-start');
  const isPrecast = item.type === 'cast' && combatStartIndex > index;

  if (!skill && !isCombatStart) return;

  // Combat Start offsets are relative to the preceding cast, so show that cast's impact beside the offset editor.
  const impactStep = isCombatStart
    ? [...(results?.steps || [])]
        .reverse()
        .find(
          (candidate) =>
            candidate.rotationCommandIndex >= 0 &&
            candidate.rotationCommandIndex < index &&
            !candidate.invalid &&
            candidate.activationId
        )
    : step;
  const targetImpact = impactStep?.activationId
    ? timelineTargetImpactDetails([impactStep], results?.events || []).get(impactStep.activationId)
    : undefined;
  // Skill editors receive every impact time so targeting edits can preview landing and missed hits before Apply.
  const impactOffsetsMs =
    !isCombatStart && step?.activationId
      ? (timelineImpactOffsets([step], results?.events || []).get(step.activationId) ?? null)
      : null;
  // Targeting only moves or suppresses hostile packets, so it is offered only for precasts that schedule some;
  // reading the simulated activation also covers damage emitted by skill handlers rather than declared effects.
  const allowTargeting = isPrecast && Boolean(impactOffsetsMs?.length);
  // Every skill shows its landing relative to combat entry, including casts after the marker.
  const combatStartAfterCastMs =
    item.type === 'cast' && step && results?.combatStartTime != null && Number.isFinite(results.combatStartTime)
      ? Math.round(Number(results.combatStartTime) * 1000 - Number(step.start))
      : null;
  const catalogCastMs = Math.round(Number(skill?.castTimeMs) || 0);
  const fullCastMs = timelineFullCastMs(step, skill);
  // Combat Start has no cast bar, but its optional offset uses the same normal-versus-overlap
  // contract as an instant skill so users can move the marker into the preceding cast.
  const behavior = isCombatStart || item.concurrentOffsetMs != null || fullCastMs === 0 ? 'concurrent' : 'interrupt';
  const eventTarget = event?.currentTarget;
  const eventElement = eventTarget instanceof HTMLElement ? eventTarget : null;
  const anchor =
    eventElement?.closest<HTMLElement>('.rot-skill') ||
    document.querySelector<HTMLElement>(`#rotation-timeline .rot-skill[data-idx="${index}"]`);

  if (!anchor) return;

  // Replay only the prefix before this cast. The selected outcome may have already cleared the chain.
  const chainRoot = skill?.resettableChainRoot;
  const canReset =
    chainRoot != null && hasPendingAutoattack(chainRoot, professionPlanningState(cursorPreview(app).candidate(index)));
  openActivationEditor({
    anchor,
    skillName: isCombatStart ? 'Combat Start' : String(skill?.displayName || skill?.name),
    icon:
      anchor.querySelector<HTMLImageElement>('img')?.getAttribute('src') ||
      (isCombatStart ? COMBAT_START_ICON : skill?.icon || undefined),
    behavior,
    interruptMs: behavior === 'interrupt' && item.interruptAfterMs != null ? Number(item.interruptAfterMs) : null,
    concurrentOffsetMs:
      behavior === 'concurrent' && item.concurrentOffsetMs != null ? Number(item.concurrentOffsetMs) : null,
    minimumConcurrentOffsetMs: isCombatStart ? null : 0,
    fullCastMs,
    suggestedInterruptMs: suggestedActivationInterruptMs(fullCastMs, catalogCastMs),
    damageCommitMs: activationDamageCommitMs(skill),
    targetImpactDetails: targetImpact && isCombatStart ? `${impactStep?.skillName}\n${targetImpact}` : targetImpact,
    impactOffsetsMs,
    combatStartAfterCastMs,
    previewCombatStartAfterCastMs:
      item.type === 'cast' && behavior === 'concurrent'
        ? (timingMs) => {
            if (app.build.rotation[index] !== entry || !cursorPreviewReady(app.analysis.state)) return null;

            if (timingMs === (item.concurrentOffsetMs ?? null)) return combatStartAfterCastMs;

            // Replay through the cast and marker so overlap edits show the landing that Apply will produce.
            const preview = cursorPreview(app).editThrough(index, Math.max(index, combatStartIndex), (captured) =>
              updateRotationEntry(captured, { concurrentOffsetMs: timingMs ?? undefined })
            );

            if (!preview) return null;

            const previewStep = preview.steps.find(
              (candidate) => candidate.rotationCommandIndex === index && !candidate.invalid
            );
            return previewStep && preview.combatStartTime != null
              ? Math.round(preview.combatStartTime * 1000 - previewStep.start)
              : null;
          }
        : undefined,
    allowTargeting,
    offTarget: item.offTarget === true,
    impactDelayMs: item.impactDelayMs ?? null,
    resetAutoattackChain: canReset && entry.type === 'cast' ? entry.resetAutoattackChain === true : undefined,
    onApply(timingMs, targeting, resetAutoattackChain) {
      const currentEntry = app.build.rotation[index];

      if (currentEntry !== entry) return;

      // Apply all visible choices together so Undo restores the previous cast.
      commitRotationEdit(app, {
        type: 'update',
        index,
        changes: {
          ...(resetAutoattackChain == null ? {} : { resetAutoattackChain: resetAutoattackChain || undefined }),
          ...(behavior === 'concurrent'
            ? { concurrentOffsetMs: timingMs ?? undefined }
            : { interruptAfterMs: timingMs ?? undefined }),
          ...(allowTargeting
            ? { offTarget: targeting.offTarget ? true : undefined, impactDelayMs: targeting.impactDelayMs ?? undefined }
            : {})
        }
      });
    }
  });
}

// Antiquary Double Edge skills have a random success/backfire outcome in-game;
// the sim lets users pin the outcome so benchmarks are deterministic. Defaults to
// "success" for any value other than the explicit "backfire" string, including unset.
function editDoubleEdgeOutcome(app: ProfessionAppState, index: number, event?: Event): void {
  const entry = app.build.rotation[index];

  if (entry === undefined) return;

  const item = timelineItem(entry);
  const skill = resolveEntrySkill(app, item.command);

  if (!hasConfigurableDoubleEdgeOutcome(skill)) return;

  const eventTarget = event?.currentTarget;
  const anchor =
    (eventTarget instanceof HTMLElement ? eventTarget : null) ||
    document.querySelector<HTMLElement>(`#rotation-timeline .rot-double-edge-badge[data-idx="${index}"]`);

  if (!anchor) return;

  openDoubleEdgeEditor({
    anchor,
    skillName: String(skill.displayName || skill.name),
    icon: skill.icon || undefined,
    outcome: item.doubleEdgeOutcome === 'backfire' ? 'backfire' : 'success',
    onApply(outcome) {
      const currentEntry = app.build.rotation[index];

      if (currentEntry !== entry) return;

      commitRotationEdit(app, { type: 'update', index, changes: { doubleEdgeOutcome: outcome } });
    }
  });
}

/** Binds edits to the rendered build revision so retained cards cannot mutate shifted command indexes. */
export function timelineInteractionOptions(app: ProfessionAppState): TimelineInteractionOptions {
  const revision = app.analysis.state.buildRevision;
  return {
    rotation: app.build.rotation,
    canInteract: () => app.analysis.state.buildRevision === revision,
    getDragState: () => app.dragState,
    setDragState: (value) => {
      app.dragState = value;
    },
    moveEntry: (fromIndex, toIndex) => commitRotationEdit(app, { type: 'move', from: fromIndex, to: toIndex }),
    onPaletteDrop: (name, drag, insertAt) => dispatchPaletteDrop(app, name, drag, insertAt),
    onRemove: (index) => commitRotationEdit(app, { type: 'remove', index }),
    onTruncate: (index) => commitRotationEdit(app, { type: 'truncate', index }),
    onEditActivation: (index, event) => editRotationActivation(app, index, event),
    onEditDoubleEdgeOutcome: (index, event) => editDoubleEdgeOutcome(app, index, event),
    onEditWait: (index, event) => editRotationDuration(app, index, event)
  };
}
