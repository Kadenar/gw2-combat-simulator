import type { RotationCommand } from '#gw2/platform/builds/rotation.js';
import type { SkillId } from '#gw2/platform/skills/types.js';

export interface RotationActionOptions {
  readonly skillId?: SkillId | null;
  readonly offTarget?: boolean | null;
  readonly impactDelayMs?: number | null;
  readonly concurrentOffsetMs?: number | null;
  readonly interruptAfterMs?: number | null;
  readonly resetAutoattackChain?: boolean;
  readonly releaseAtCharges?: number | null;
  readonly releaseDelayMs?: number | null;
  readonly doubleEdgeOutcome?: 'success' | 'backfire' | null;
  readonly durationMs?: number | null;
}

/** Carries a timeline index or palette name so drops can resolve the dragged entry. */
export interface ProfessionRotationDragState {
  readonly source?: string;
  readonly index?: number;
  readonly name?: string;
  readonly skillId?: SkillId;
}

/** History snapshots belong to the editable rotation and never cross build tabs. */
export interface RotationHistory {
  undo: RotationCommand[][];
  redo: RotationCommand[][];
}

export interface RotationEditingSession {
  rotationInsertionIndex?: number | null;
  _rotationHistory?: RotationHistory;
}

export interface RotationEditingState extends RotationEditingSession {
  dragState: ProfessionRotationDragState | null;
}

/** New tabs start at the rotation tail with an empty undo history. */
export function emptyRotationEditingSession(): RotationEditingSession {
  return { rotationInsertionIndex: null, _rotationHistory: { undo: [], redo: [] } };
}
