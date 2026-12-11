import { buildContextInput } from '#gw2/app/build/isolated-preview.js';
import { createDefaultBuild } from '#gw2/app/build/state/persistence.js';
import { bindBuildFileImportDialog } from '#gw2/app/import-export/build-file-import-dialog.js';
import {
  exportFile,
  getBuildExportPayload,
  getBuildWithRotationExportPayload,
  getRotationExportPayload,
  jsonExportChoice
} from '#gw2/app/import-export/files.js';
import { renderRotationImage, rotationImageModel } from '#gw2/app/import-export/rotation-image.js';
import { bindRotationImportDialog } from '#gw2/app/import-export/rotation-import-dialog.js';
import { commitBuildReplacement, commitRotationEdit } from '#gw2/app/rotation/editing/commit.js';
import { currentTimelineResults } from '#gw2/app/rotation/timeline/model.js';
import type { ProfessionAppState } from '#gw2/app/types.js';
import { requiredElement, requiredInput, requiredSelect } from '#ui/shared/dom.js';

/** Coordinates build transfers, reset, and rotation history for the active application session. */
export function bindSessionControls(app: ProfessionAppState): void {
  const attributeWeaponSet = requiredSelect('attribute-weapon-set');
  attributeWeaponSet.addEventListener('change', () => {
    app.attributeWeaponSet = Number(attributeWeaponSet.value) === 2 ? 2 : 1;
    app.attributeData = app.adapter
      .createBuildContext(buildContextInput(app))
      .attributes(app.attributeWeaponSet === 2 ? 2 : 1);
    app.renderAttributes();
  });
  document.addEventListener('click', (event) => {
    const target = event.target;

    if (target instanceof Element && !target.closest('.skill-bar-slot, .skill-bar-inspection-slot')) {
      document.querySelectorAll('.sbar-dropdown.open').forEach((drop) => {
        drop.classList.remove('open');
        drop.parentElement?.querySelector('.sbar-icon')?.setAttribute('aria-expanded', 'false');
      });
    }
  });
  requiredElement('btn-sim-clear').addEventListener('click', () => {
    commitRotationEdit(app, { type: 'clear' });
  });
  document.getElementById('btn-sim-undo')?.addEventListener('click', () => commitRotationEdit(app, { type: 'undo' }));
  document.getElementById('btn-sim-redo')?.addEventListener('click', () => commitRotationEdit(app, { type: 'redo' }));
  document.addEventListener('keydown', (event) => {
    // Creating an encounter has no active rotation; leave the parked golem history untouched.
    if (document.body.dataset.simulatorView === 'bosses' && document.body.dataset.bossEditorReady === 'false') return;

    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;

    const target = event.target;

    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      (target instanceof HTMLElement && target.isContentEditable)
    ) {
      return;
    }

    const key = event.key.toLowerCase();

    if (key === 'z' && !event.shiftKey) {
      event.preventDefault();
      commitRotationEdit(app, { type: 'undo' });
    } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
      event.preventDefault();
      commitRotationEdit(app, { type: 'redo' });
    }
  });
  // One header pair transfers the active document, including encounter inputs in Bosses.
  requiredElement('btn-export-build').addEventListener('click', () => {
    if (app.workspace?.fileActions) {
      app.workspace.fileActions.export();
      return;
    }

    exportFile([
      jsonExportChoice('Build only', app.adapter.filenames.build, getBuildExportPayload(app.build)),
      jsonExportChoice(
        'Build + rotation',
        app.adapter.filenames.build.replace(/-build\.json$/i, '-build-rotation.json'),
        getBuildWithRotationExportPayload(
          app.build,
          app.simulationSettings?.transitionDelays,
          app.simulationSettings?.conditionTickOffsetMs
        )
      )
    ]);
  });
  const openBuildImport = bindBuildFileImportDialog(app, requiredInput('import-file-input'));
  const importButton = requiredElement('btn-import-build');
  importButton.setAttribute('aria-haspopup', 'dialog');
  importButton.addEventListener('click', () => {
    if (app.workspace?.fileActions) app.workspace.fileActions.import();
    else openBuildImport();
  });
  app.adapter.buildEditor.bindControls?.(app);
  // The image reads the build and result at submit time, so a simulation finishing while the dialog is open is included.
  requiredElement('btn-export-rotation').addEventListener('click', () =>
    exportFile([
      jsonExportChoice(
        'Rotation file (JSON)',
        app.adapter.filenames.rotation,
        getRotationExportPayload(
          app.build.rotation,
          app.simulationSettings?.transitionDelays,
          app.simulationSettings?.conditionTickOffsetMs
        )
      ),
      {
        label: 'Image (PNG)',
        filename: app.adapter.filenames.rotation.replace(/\.json$/i, '.png'),
        contents: () => {
          const tabName = app.workspace?.tabs.find(({ id }) => id === app.workspace?.activeTabId)?.name;
          const model = rotationImageModel(
            app,
            app.build,
            currentTimelineResults(app),
            tabName || `${app.adapter.name} rotation`
          );
          const accent = getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#ad83df';
          return renderRotationImage(model, accent);
        }
      }
    ])
  );
  const rotationFileInput = requiredInput('rotation-file-input');
  bindRotationImportDialog(app, requiredElement('btn-import-rotation'), rotationFileInput);
  requiredElement('btn-reset-build').addEventListener('click', () => {
    const templateBuild = app.workspace?.tabs.find(({ id }) => id === app.workspace?.activeTabId)?.templateBuild;
    const prompt = templateBuild
      ? 'Reset this build, skills, and rotation to its loaded template?'
      : app.adapter.resetPrompt;

    if (!confirm(prompt)) return;

    // Clone the tab's loaded template so later edits cannot change its reset target.
    commitBuildReplacement(app, templateBuild ? structuredClone(templateBuild) : createDefaultBuild(app.adapter));
  });
}
