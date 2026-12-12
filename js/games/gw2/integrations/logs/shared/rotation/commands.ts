import { isMushroomKingsBlessing } from '#gw2/integrations/logs/shared/rotation/model.js';
import type { CastCommand, CooldownResetCommand } from '#gw2/platform/builds/rotation.js';
import type { Skill } from '#gw2/platform/skills/types.js';

/** Encodes the adapter's resolved input and cancellation decision without interpreting source timing or evidence. */
export function replayActionCommand(
  action: Pick<
    CastCommand,
    'skillId' | 'doubleEdgeOutcome' | 'releaseAtCharges' | 'releaseDelayMs' | 'resetAutoattackChain'
  > & { readonly rawSkillId: number; readonly rawName: string; readonly skill: Skill | null },
  interruptMs: number | null
): CastCommand | CooldownResetCommand {
  if (isMushroomKingsBlessing(action)) return { type: 'cooldown-reset' };

  // Keep the observed skill for interrupt timing, then record the button that produced it.
  const command: { -readonly [Key in keyof CastCommand]: CastCommand[Key] } = {
    type: 'cast',
    skillId: action.skill?.rotationInputId ?? action.skillId
  };

  // Zero is an explicit cancellation, while null leaves the scheduler's normal cast duration intact.
  if (interruptMs != null) command.interruptAfterMs = interruptMs;

  if (action.doubleEdgeOutcome != null) command.doubleEdgeOutcome = action.doubleEdgeOutcome;

  // Record the chain outcome on the replacement. The next attack keeps its own interruption.
  if (action.resetAutoattackChain) command.resetAutoattackChain = true;

  if (action.releaseAtCharges != null) command.releaseAtCharges = action.releaseAtCharges;

  if (Number(action.releaseDelayMs) > 0) command.releaseDelayMs = action.releaseDelayMs;

  return command;
}
