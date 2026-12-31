/** Exercise the public workspace entry with the same serialized input a bot receives. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { simulate, SimulationInputError } from '@kadenar/gw2-simulator';

import { getBuildWithRotationExportPayload } from '#gw2/app/import-export/files.js';
import { captureAnalysisRequestSnapshot } from '#gw2/app/simulation/analysis-request-snapshot.js';
import { calculateBaselineSimulation } from '#gw2/app/simulation/baseline/baseline-simulation.js';
import { loadBuildContext } from '#gw2/build-context/load.js';
import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';
import { professionOptions } from '#gw2/profession-registry.js';
import { createElementalistBuildDefaults } from '#gw2/professions/elementalist/build/build.js';
import { ELEMENTALIST_SKILL_IDS as ELEMENTALIST } from '#gw2/professions/elementalist/data/ids.js';
import { createEngineerBuildDefaults } from '#gw2/professions/engineer/build/build.js';
import { ENGINEER_SKILL_IDS as ID } from '#gw2/professions/engineer/data/ids.js';

test('every site profession can run its exported build in the standalone package', async () => {
  for (const { id } of professionOptions) {
    const binding = await loadBuildContext(id);
    const build = binding.toApplicationBuild(binding.profession.createBuildDefaults());
    build.rotation = [{ type: 'wait', durationMs: 500 }];
    const score = await simulate(getBuildWithRotationExportPayload(build));
    assert.equal(score.profession, id);
    assert.deepEqual(score.warnings, [], id);
  }
});

function example() {
  const build = createEngineerBuildDefaults();
  build.assumptions.simulationSeed = 19;
  build.rotation = [
    { type: 'cast', skillId: ID.GRENADE_KIT },
    { type: 'cast', skillId: ID.GRENADE },
    { type: 'wait', durationMs: 1500 }
  ];
  return JSON.parse(JSON.stringify(getBuildWithRotationExportPayload(build, undefined, 320)));
}

test('a combined Engineer export reproduces the site baseline without sharing state between runs', async () => {
  const saved = example();
  const original = structuredClone(saved);
  const { transitionDelays, conditionTickOffsetMs, ...build } = saved;
  const binding = await loadBuildContext('engineer');
  const request = captureAnalysisRequestSnapshot(
    { build, patch: { id: 'current' }, simulationSettings: { transitionDelays, conditionTickOffsetMs } },
    binding
  ).baseline({ collectChartData: false, comparePatch: false });
  const { result } = calculateBaselineSimulation(request, binding.profession);
  const [score, report] = await Promise.all([simulate(saved), simulate(saved, { output: 'report' })]);
  assert.equal(score.output, 'score');
  assert.equal(score.seed, build.assumptions.simulationSeed);
  assert.ok(score.dps > 0);
  assert.equal(score.dps, result.dps);
  assert.equal(report.dps, score.dps);
  assert.equal(report.rotationApm, result.rotationApm.apm);
  assert.deepEqual(score.warnings, []);
  assert.equal('steps' in score, false);
  assert.ok(report.steps.some((step) => step.rotationCommandIndex === 1 && step.skillId === ID.GRENADE));
  assert.ok(report.breakdown.some((row) => row.damage > 0));
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
  assert.deepEqual(saved, original);
  report.steps.length = 0;
  assert.ok((await simulate(saved, { output: 'report' })).steps.length > 0);
});

test('a saved swap delay blocks the next input and an explicit zero clears it', async () => {
  const binding = await loadBuildContext('warrior');
  const build = binding.profession.createBuildDefaults();
  build.rotation = [
    { type: 'cast', skillId: SHARED_SKILL_IDS.SWAP_WEAPONS },
    { type: 'cast', skillId: SHARED_SKILL_IDS.DODGE }
  ];
  const saved = getBuildWithRotationExportPayload(build, { weaponSwapMs: 240 });
  const delayed = await simulate(saved, { output: 'report' });
  saved.transitionDelays.weaponSwapMs = 0;
  const immediate = await simulate(saved, { output: 'report' });
  assert.deepEqual(delayed.warnings, []);
  assert.deepEqual(immediate.warnings, []);
  assert.ok(delayed.steps[1].startMs >= immediate.steps[1].startMs + 240);
});

test('a recognized action without its kit returns a located warning', async () => {
  const saved = example();
  saved.rotation.shift();
  const result = await simulate(saved);
  assert.ok(result.warnings.some((warning) => warning.rotationIndex === 0 && Number.isFinite(warning.atSeconds)));
});

// The editor can repair broken equipment, but a bot must tell the caller what happened.
test('scoring rejects invalid submitted choices even when the editor can substitute defaults', async () => {
  const saved = example();
  for (const changes of [
    { gear: Object.fromEntries(Object.keys(saved.gear).map((key) => [key, 'unknown'])) },
    { gear: { Helm: saved.gear.Helm } },
    { gear: { ...saved.gear, Helm: 'constructor' } },
    { rune: 'unknown' },
    {
      specializations: saved.specializations.map((line, index) => (index === 0 ? { ...line, name: 'unknown' } : line))
    },
    { weapons: ['unknown', ''] },
    { initialHeat: -1 },
    ...[
      { might: 'unknown' },
      { might: -1 },
      { timeOfDay: 'unknown' },
      { targetConditions: { Vulnerability: 'unknown' } },
      { targetConditions: { Vulnerability: -1 } }
    ].map((changes) => ({ assumptions: { ...saved.assumptions, ...changes } }))
  ]) {
    const input = { ...saved, ...changes };
    await assert.rejects(simulate(input), { code: 'invalid-build' });
  }
});

test('repaired sigil and infusion allocations warn in both output modes', async () => {
  const saved = example();
  for (const changes of [
    { weaponSigils: [['unknown', 'unknown'], saved.weaponSigils[1]] },
    { infusions: ['Power', 'Precision', 'Condition Damage'].map((stat) => ({ stat, count: 1 })) },
    { infusions: [{ stat: 'Power', count: 19 }] }
  ]) {
    const input = { ...saved, ...changes };
    const score = await simulate(input);
    const report = await simulate(input, { output: 'report' });
    assert.ok(score.warnings.length > 0);
    assert.deepEqual(report.warnings, score.warnings);
  }
});

test('equipment missing from a save is named in one warning', async () => {
  const saved = example();
  delete saved.rune;
  delete saved.relic;
  const { warnings } = await simulate(saved);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].message, /rune, relic/);
});

// Neither an unused weapon set nor an empty infusion row can change the score.
test('repairs without a gameplay effect do not warn', async () => {
  const saved = example();
  saved.alternateWeapons = ['', ''];
  saved.weaponSigils[1] = ['', ''];
  saved.infusions.push({ stat: 'unknown', count: 0 });
  assert.deepEqual((await simulate(saved)).warnings, []);
});

test('saved protocol button IDs resolve before validation', async () => {
  const saved = { ...example(), selectedMorphSkillIds: [77163, 76866, 76954] };
  assert.deepEqual((await simulate(saved)).warnings, []);
  await assert.rejects(simulate({ ...saved, selectedMorphSkillIds: [77163, 77163, 76954] }), { code: 'invalid-build' });
});

test('saved stance identities migrate before validation and keep command indexes', async () => {
  const build = createElementalistBuildDefaults();
  build.schemaVersion = 5;
  build.selectedSkillIds.Utility1 = -1167;
  build.rotation = [{ type: 'cast', skillId: -1167 }];
  const saved = getBuildWithRotationExportPayload(build);
  const report = await simulate(saved, { output: 'report' });
  assert.equal(report.steps[0].skillId, ELEMENTALIST.PRIMORDIAL_STANCE);
  assert.deepEqual(report.warnings, []);
  assert.equal(saved.rotation[0].skillId, -1167);
  for (const command of [null, { type: 'cast', skillId: 'unknown' }]) {
    await assert.rejects(simulate({ ...saved, rotation: [...saved.rotation, command] }), {
      code: 'invalid-rotation',
      rotationIndex: 1
    });
  }
});

test('invalid uploads reject with stable codes and identify unreadable commands', async () => {
  const saved = example();
  await assert.rejects(simulate(saved, { output: 'unknown' }), { code: 'invalid-output' });
  for (const [input, code, index] of [
    [null, 'invalid-build'],
    [{ ...saved, profession: 'constructor' }, 'unsupported-profession'],
    [{ ...saved, schemaVersion: 9999 }, 'invalid-build'],
    [{ ...saved, gear: null }, 'invalid-build'],
    [{ ...saved, gear: {} }, 'invalid-build'],
    [{ ...saved, rotation: [] }, 'invalid-rotation'],
    [{ ...saved, rotation: [...saved.rotation, null] }, 'invalid-rotation', saved.rotation.length],
    [{ ...saved, rotation: [{ type: 'cast', skillId: 'unknown' }] }, 'invalid-rotation', 0],
    [{ ...saved, transitionDelays: {} }, 'invalid-timing'],
    [{ ...saved, conditionTickOffsetMs: 1 }, 'invalid-timing']
  ]) {
    await assert.rejects(
      simulate(input),
      (error) => error instanceof SimulationInputError && error.code === code && error.rotationIndex === index
    );
  }
});
