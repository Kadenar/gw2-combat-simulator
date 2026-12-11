/** Chooses rotation effects in the existing floating overlay and applies edits directly. */
import type { RotationEffectCommand } from '#gw2/platform/builds/rotation.js';
import {
  PRECAST_EFFECTS,
  ROTATION_BUFFS,
  type PrecastRelic,
  type RotationBuff
} from '#gw2/platform/equipment/rotation-effects.js';
import { mountFloatingEditor, type FloatingEditorHandle } from '#ui/rotation/editing/floating-editor.js';

export function openEffectEditor(options: {
  anchor: HTMLElement;
  type: 'precast' | 'buff';
  command?: RotationEffectCommand;
  /** Buffs that need equipment offer only where the build carries it; the current selection always stays listed. */
  buffAvailable?(buff: RotationBuff): boolean;
  onChange(command: RotationEffectCommand): void;
}): FloatingEditorHandle {
  const editor = document.createElement('div');
  editor.className = 'rotation-activation-editor rotation-effect-editor';
  editor.setAttribute('role', 'dialog');
  editor.setAttribute('aria-label', options.type === 'precast' ? 'Precast relics' : 'Buffs');
  editor.tabIndex = -1;
  const heading = document.createElement('div');
  heading.className = 'activation-editor-heading';
  heading.textContent = options.type === 'precast' ? 'Precast relics' : 'Buffs';
  const choices = document.createElement('div');
  choices.className = 'rotation-effect-choices';
  const definitions = options.type === 'precast' ? PRECAST_EFFECTS : ROTATION_BUFFS;
  let command = options.command;
  let applied = false;
  // Closing saves field edits together, so rerendering cannot interrupt the next field.
  editor.addEventListener('toggle', (event) => {
    if ((event as ToggleEvent).newState !== 'closed' || applied || !command || command === options.command) return;

    applied = true;
    options.onChange(command);
  });
  const selected = () => (command?.type === 'precast' ? command.relic : command?.buff);
  for (const [id, effect] of Object.entries(definitions)) {
    if (options.type === 'buff' && selected() !== id && options.buffAvailable?.(id as RotationBuff) === false) continue;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'rotation-effect-choice';
    button.setAttribute('aria-pressed', String(selected() === id));
    const icon = document.createElement('img');
    icon.src = effect.icon;
    icon.alt = '';
    button.append(icon, effect.name);
    button.addEventListener('click', () => {
      // Preserve edited values on reselection; another effect retains the lifetime up to its own cap, without Vass charges.
      // Instant effects have no lifetime to retain.
      const duration =
        command?.durationMs == null || effect.duration <= 0
          ? {}
          : { durationMs: Math.min(command.durationMs, effect.duration * 1000) };
      const next: RotationEffectCommand =
        command && selected() === id
          ? command
          : options.type === 'precast'
            ? { type: 'precast', relic: id as PrecastRelic, ...duration }
            : { type: 'buff', buff: id as RotationBuff, ...duration };
      applied = true;
      handle.close();
      options.onChange(next);
    });
    choices.append(button);
  }

  editor.append(heading, choices);

  const effect = command && (definitions as Readonly<Record<string, { duration: number }>>)[selected()!];

  // Existing entries expose remaining lifetime and Vass charges without an extra apply action; instant ones have neither.
  if (command && effect && effect.duration > 0) {
    const durationLabel = document.createElement('label');
    durationLabel.className = 'activation-editor-label';
    durationLabel.textContent = 'Remaining duration, seconds';
    const duration = document.createElement('input');
    duration.className = 'activation-editor-input';
    duration.type = 'number';
    duration.min = '0.001';
    duration.max = String(effect.duration);
    duration.step = 'any';
    duration.value = String(command.durationMs == null ? effect.duration : command.durationMs / 1000);
    duration.setAttribute('aria-label', 'Remaining duration, seconds');
    duration.addEventListener('change', () => {
      if (!duration.reportValidity() || !command) return;

      command = { ...command, durationMs: Number(duration.value) * 1000 };
    });
    durationLabel.append(duration);
    editor.append(durationLabel);

    if (command.type === 'precast' && command.relic === 'Vass') {
      const label = document.createElement('label');
      label.className = 'activation-editor-label';
      label.textContent = 'Charges';
      const charges = document.createElement('input');
      charges.className = 'activation-editor-input';
      charges.type = 'number';
      charges.min = '1';
      charges.max = '25';
      charges.step = '1';
      charges.value = String(command.charges ?? 3);
      charges.setAttribute('aria-label', 'Charges');
      charges.addEventListener('change', () => {
        if (!charges.reportValidity() || command?.type !== 'precast') return;

        command = { ...command, charges: Number(charges.value) };
      });
      label.append(charges);
      editor.append(label);
    }
  }

  const handle = mountFloatingEditor(editor, options.anchor);
  choices.querySelector('button')?.focus();
  return handle;
}
