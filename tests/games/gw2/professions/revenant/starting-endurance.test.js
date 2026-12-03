/** Saved endurance controls Vindicator's opening dodge without fixture resource overrides. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { runGw2Runtime } from '#gw2/platform/simulation/runtime.js';
import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';
import {
  createRevenantBuildDefaults,
  migrateRevenantBuild,
  validateRevenantBuild
} from '#gw2/professions/revenant/build/build.js';
import { revenantProfession } from '#gw2/professions/revenant/profession.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { REVENANT_TEST_CONFIG } from '#tests/helpers/revenant-simulation.js';

function opening(initialEndurance, specialization = 'Vindicator', rotation = []) {
  const config = { ...REVENANT_TEST_CONFIG, specialization, initialEndurance };
  return runGw2Runtime({ profession: revenantProfession.runtimeFor(config), config, rotation });
}

test('starting endurance changes opening dodge availability and recovers during a wait', () => {
  const empty = opening(0);
  const full = opening(undefined);
  assert.equal(empty.planningState.profession[STATE.ENDURANCE].value, 0);
  assert.equal(empty.planningState.availability[SHARED_SKILL_IDS.DODGE].ready, false);
  assert.equal(full.planningState.profession[STATE.ENDURANCE].value, 100);
  assert.equal(full.planningState.availability[SHARED_SKILL_IDS.DODGE].ready, true);

  const recovered = opening(0, 'Vindicator', [{ type: 'wait', durationMs: 10000 }]);
  assert.equal(recovered.planningState.availability[SHARED_SKILL_IDS.DODGE].ready, true);
  assert.equal(opening(0, 'Core').planningState.profession[STATE.ENDURANCE].value, 100);
});

test('saved endurance round trips, defaults to full, and bounds invalid input', () => {
  const defaults = createRevenantBuildDefaults();
  const saved = JSON.parse(JSON.stringify({ ...defaults, initialEndurance: 23 }));
  const restored = migrateRevenantBuild(saved);
  assert.equal(restored.initialEndurance, 23);
  assert.equal(validateRevenantBuild(restored).valid, true);
  assert.equal(opening(restored.initialEndurance).planningState.profession[STATE.ENDURANCE].value, 23);
  for (const [initialEndurance, expected] of [
    [undefined, 100],
    [-1, 0],
    [101, 100]
  ]) {
    assert.equal(migrateRevenantBuild({ ...defaults, initialEndurance }).initialEndurance, expected);
    assert.equal(opening(initialEndurance).planningState.profession[STATE.ENDURANCE].value, expected);
  }

  assert.equal(validateRevenantBuild({ ...defaults, initialEndurance: -1 }).valid, false);
});
