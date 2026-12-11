// File I/O utilities for import/export of builds and rotations.

import { bindDialog, showDialog } from '#browser/page/dialog.js';
import type { RotationCommand } from '#gw2/platform/builds/rotation.js';
import type { Gw2CanonicalBuild } from '#gw2/platform/builds/types.js';
import { normalizeConditionTickOffsetMs } from '#gw2/platform/combat/condition-clock.js';
import { normalizeTransitionDelays, type TransitionDelays } from '#gw2/platform/execution/transition-lockouts.js';

/** One selectable export variant; its filename becomes the default name when chosen. */
export interface FileExportChoice {
  readonly label: string;
  readonly filename: string;
  /** Builds the file only on submit, so a costly format such as an image renders once, for the chosen choice. */
  readonly contents: () => Blob | Promise<Blob>;
}

/** Serializes an already detached payload as indented JSON. */
export function jsonExportChoice(label: string, filename: string, payload: unknown): FileExportChoice {
  return {
    label,
    filename,
    contents: () => new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
  };
}

function fileExtension(filename: string): string {
  return /\.[^./\\]+$/.exec(filename)?.[0] ?? '';
}

/** Normalize the submitted name once so every export keeps its default's extension and falls back to that default. */
export function exportFilename(entered: string, fallback: string): string {
  const name = entered.trim() || fallback;
  const extension = fileExtension(fallback);
  return !extension || name.toLowerCase().endsWith(extension.toLowerCase()) ? name : name + extension;
}

/** Opens the export dialog for a single JSON file. */
export function downloadJson(filename: string, payload: unknown): void {
  exportFile([jsonExportChoice('', filename, payload)]);
}

/**
 * Uses the app's modal controls to name an export, downloading only when the form is submitted.
 *
 * More than one choice lets the user pick which file to export; the first choice is selected by default.
 */
export function exportFile(choices: readonly FileExportChoice[]): void {
  if (!choices.length) throw new Error('No export choices provided.');

  let selected = choices[0]!;

  const dialog = document.createElement('dialog');
  dialog.className = 'file-export-dialog';
  dialog.setAttribute('aria-labelledby', 'file-export-title');
  dialog.innerHTML = `<form>
    <h2 id="file-export-title">Export file</h2>
    ${
      choices.length > 1
        ? `<fieldset class="file-export-choices">
      <legend>Contents</legend>
      ${choices
        .map(
          (_choice, index) => `<label class="file-export-choice">
        <input type="radio" name="file-export-choice" value="${index}"${index === 0 ? ' checked' : ''}>
        <span></span>
      </label>`
        )
        .join('')}
    </fieldset>`
        : ''
    }
    <label for="file-export-name">File name</label>
    <input id="file-export-name" name="filename" type="text" autocomplete="off" spellcheck="false" autofocus>
    <p class="file-export-error" role="alert"></p>
    <div class="file-export-actions app-dialog-actions">
      <button type="button" class="btn btn-io" data-dialog-close>Cancel</button>
      <button type="submit" class="btn btn-io">Export</button>
    </div>
  </form>`;
  const input = dialog.querySelector<HTMLInputElement>('#file-export-name')!;
  const error = dialog.querySelector<HTMLElement>('.file-export-error')!;
  const submit = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  input.value = selected.filename;
  input.placeholder = selected.filename;
  dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]').forEach((radio, index) => {
    // Labels are assigned as text so profession-provided names cannot inject markup.
    radio.nextElementSibling!.textContent = choices[index]!.label;
    radio.addEventListener('change', () => {
      if (!radio.checked) return;

      const previous = selected;
      const previousExtension = fileExtension(previous.filename);
      selected = choices[index]!;
      input.placeholder = selected.filename;

      // Replace a name that is still the previous default; a typed name keeps its stem but takes the new extension.
      if (!input.value.trim() || input.value === previous.filename) input.value = selected.filename;
      else if (previousExtension && input.value.toLowerCase().endsWith(previousExtension.toLowerCase()))
        input.value = input.value.slice(0, -previousExtension.length) + fileExtension(selected.filename);
    });
  });
  dialog.querySelector('form')!.addEventListener('submit', async (event) => {
    event.preventDefault();

    if (submit.disabled) return;

    const choice = selected;
    const exportName = exportFilename(input.value, choice.filename);
    submit.disabled = true;
    error.textContent = '';
    let blob: Blob;
    try {
      blob = await choice.contents();
    } catch (cause) {
      error.textContent = `Export failed: ${cause instanceof Error ? cause.message : String(cause)}`;
      submit.disabled = false;
      return;
    }

    // Cancelling while a file renders abandons that export.
    if (!dialog.open) return;

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = exportName;
    link.click();
    // Some browsers start the download asynchronously and cancel it if the URL is revoked in the same task.
    setTimeout(() => URL.revokeObjectURL(url), 0);
    dialog.close();
  });
  bindDialog(dialog);
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  input.addEventListener('focus', () => input.select(), { once: true });
  showDialog(dialog);
}

/**
 * Reads a browser `File` as text and parses it as JSON.
 *
 * Parsed JSON value.
 * @throws {Error} Rejects when the file cannot be read or contains invalid JSON.
 */
export function readJsonFile(file: File): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        if (typeof reader.result !== 'string') {
          throw new Error('File contents are not text.');
        }

        resolve(JSON.parse(reader.result));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        reject(new Error(`Invalid JSON: ${message}`));
      }
    };

    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

/**
 * Creates an exportable build payload without its rotation.
 *
 * Shallow copy of the
 * build without the `rotation` property.
 */
export function getBuildExportPayload(build: Gw2CanonicalBuild): Omit<Gw2CanonicalBuild, 'rotation'> {
  const { rotation: _rotation, ...payload } = build;
  return payload;
}

/** A rotation carries the complete timing settings used to run it, including explicit zero delays. */
export function getRotationExportPayload(
  rotation: readonly RotationCommand[],
  transitionDelays?: TransitionDelays,
  conditionTickOffsetMs = 0
) {
  return {
    rotation: structuredClone([...rotation]),
    transitionDelays: normalizeTransitionDelays(transitionDelays),
    conditionTickOffsetMs: normalizeConditionTickOffsetMs(conditionTickOffsetMs)
  };
}

/**
 * Creates an exportable build payload that keeps its rotation.
 *
 * The flat shape stays readable by both importers: build import reads the build fields and the rotation
 * import reads the `rotation` array.
 */
export function getBuildWithRotationExportPayload(
  build: Gw2CanonicalBuild,
  transitionDelays?: TransitionDelays,
  conditionTickOffsetMs = 0
): Gw2CanonicalBuild & { transitionDelays: TransitionDelays; conditionTickOffsetMs: number } {
  return {
    ...getBuildExportPayload(build),
    ...getRotationExportPayload(build.rotation, transitionDelays, conditionTickOffsetMs)
  };
}
