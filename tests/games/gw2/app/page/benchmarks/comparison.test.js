import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { getBuildWithRotationExportPayload } from '#gw2/app/import-export/files.js';
import {
  comparisonConfig,
  comparisonCurve,
  comparisonDamageAt,
  comparisonDpsAt,
  comparisonKey,
  comparisonResult,
  readComparisonImport,
  savedComparisonAlliedPlayerCount
} from '#gw2/app/page/benchmarks/comparison/model.js';
import { loadComparisonRequest, prepareComparisonRequest } from '#gw2/app/page/benchmarks/comparison/request.js';
import { ComparisonRunner } from '#gw2/app/page/benchmarks/comparison/runner.js';
import { simulateGw2 } from '#gw2/platform/simulation/simulate.js';
import { loadProfessionAppAdapter } from '#tests/helpers/profession-app-adapter.js';

// A minimal observation window protects packet ownership, tied boundaries, and rolling-DPS semantics.
const result = () =>
  comparisonResult({
    dpsStartTime: 10,
    combatEndTime: 16,
    deathTime: null,
    totalDamage: 180,
    dps: 30,
    warnings: [{ message: 'Example warning' }],
    resolvedEvents: [
      { type: 'damage', at: 9, damage: 999 },
      { type: 'damage', at: 10, damage: 30 },
      { type: 'damage', at: 11, damage: 20 },
      {
        type: 'condition',
        at: 10,
        damage: 999,
        damageTicks: [
          { at: 11, damage: 40 },
          { at: 15, damage: 50 },
          { at: 17, damage: 999 }
        ]
      },
      { type: 'damage', at: 16, damage: 40 },
      { type: 'action', at: 12, damage: 999 }
    ]
  });

test('comparison uses exact damage at boundaries and omits events outside the observation window', () => {
  const output = result();
  assert.equal(comparisonDamageAt(output.damage, -1), 0);
  assert.equal(comparisonDamageAt(output.damage, 0), 30);
  assert.equal(comparisonDamageAt(output.damage, 999), 30);
  assert.equal(comparisonDamageAt(output.damage, 1000), 90);
  assert.equal(comparisonDamageAt(output.damage, 6000), 180);
  assert.equal(comparisonDamageAt(output.damage, 9000), 180);
  assert.deepEqual(output.warnings, [{ message: 'Example warning' }]);
  assert.equal(output.targetDied, false);
});

test('average and rolling DPS use partial windows and return no value after a run ends', () => {
  const output = result();
  assert.equal(comparisonDpsAt(output, 0, 'average'), 0);
  assert.equal(comparisonDpsAt(output, 500, '1'), 60);
  assert.equal(comparisonDpsAt(output, 1000, '1'), 90);
  assert.equal(comparisonDpsAt(output, 2000, '1'), 0);
  assert.equal(comparisonDpsAt(output, 6000, '5'), 18);
  assert.equal(comparisonDpsAt(output, 6000, 'average'), 30);
  assert.equal(comparisonDpsAt(output, 6001, 'average'), null);
  assert.equal(comparisonCurve(output, 'average').at(-1).v, 30);
});

const row = (id) => ({ profession: 'mesmer', build: `${id}.json`, rotation: `${id}-rotation.json`, label: id });
const deferred = () => Promise.withResolvers();

// Party overrides belong to one run and must never leak into the prepared preset or another selected build.
test('comparison party defaults read saved assumptions and overrides preserve the prepared config', () => {
  assert.equal(savedComparisonAlliedPlayerCount({ assumptions: { alliedPlayerCount: 2 } }), 2);
  assert.equal(savedComparisonAlliedPlayerCount({ assumptions: { alliedPlayerCount: 0 } }), 0);
  assert.equal(savedComparisonAlliedPlayerCount({}), 0);
  const config = Object.freeze({ allies: Object.freeze({ count: 2, strikesPerSecond: 1 }), target: { health: 1000 } });
  assert.equal(comparisonConfig(config, null), config);
  assert.deepEqual(comparisonConfig(config, 0).allies, { count: 0, strikesPerSecond: 1 });
  assert.deepEqual(comparisonConfig(config, 4).allies, { count: 4, strikesPerSecond: 1 });
  assert.equal(comparisonConfig(config, 4).target, config.target);
  assert.equal(config.allies.count, 2);
});

test('changing allies invalidates only that simulation and restores its saved default independently', async () => {
  const jobs = [];
  const runner = new ComparisonRunner(
    async (preset, _signal, count) => {
      jobs.push({ preset, count });
      return result();
    },
    () => {}
  );
  const rows = [row('solo'), row('party')];
  await runner.run(rows);
  const retained = runner.entries.get(comparisonKey(rows[1])).result;
  assert.deepEqual(
    jobs.map(({ count }) => count),
    [null, null]
  );
  runner.setAlliedPlayerCount(rows[0], 4);
  assert.equal(runner.entries.has(comparisonKey(rows[0])), false);
  assert.equal(runner.entries.get(comparisonKey(rows[1])).result, retained);
  await runner.run(rows);
  assert.equal(jobs.length, 3);
  assert.equal(jobs[2].count, 4);
  runner.setAlliedPlayerCount(rows[0], 4);
  await runner.run(rows);
  assert.equal(jobs.length, 3);
  runner.setAlliedPlayerCount(rows[1], 0);
  await runner.run(rows);
  assert.equal(jobs[3].count, 0);
  assert.equal(runner.alliedPlayerCount(rows[0]), 4);
  runner.setAlliedPlayerCount(rows[0], null);
  await runner.run(rows);
  assert.equal(jobs[4].count, null);
  assert.equal(runner.alliedPlayerCount(rows[1]), 0);
  for (const count of [-1, 5, 1.5, NaN]) assert.throws(() => runner.setAlliedPlayerCount(rows[0], count), RangeError);
});

test('comparison runner bounds concurrency, retains successful caches, and isolates failures', async () => {
  const jobs = [];
  const runner = new ComparisonRunner(
    (preset, signal) => {
      const pending = deferred();
      jobs.push({ preset, signal, ...pending });
      return pending.promise;
    },
    () => {}
  );
  const rows = [row('a'), row('b'), row('c')];
  const done = runner.run(rows);
  assert.equal(jobs.length, 2);
  jobs[0].resolve(result());
  await Promise.resolve();
  assert.equal(jobs.length, 3);
  jobs[1].reject(new Error('Missing rotation'));
  jobs[2].resolve(result());
  await done;
  assert.equal(runner.running, false);
  assert.equal(runner.entries.get(comparisonKey(rows[1])).error, 'Missing rotation');
  const retry = runner.run(rows);
  assert.equal(jobs.length, 4);
  assert.equal(jobs[3].preset.build, rows[1].build);
  jobs[3].resolve(result());
  await retry;
  await runner.run(rows);
  assert.equal(jobs.length, 4);
});

test('cancellation aborts active work and stale completions cannot overwrite restarted results', async () => {
  const jobs = [];
  const runner = new ComparisonRunner(
    (_preset, signal) => {
      const pending = deferred();
      jobs.push({ signal, ...pending });
      return pending.promise;
    },
    () => {}
  );
  const selected = row('same');
  const first = runner.run([selected]);
  runner.cancel();
  assert.equal(jobs[0].signal.aborted, true);
  assert.equal(runner.entries.size, 0);
  const second = runner.run([selected]);
  jobs[0].resolve(result());
  await first;
  assert.equal(runner.running, true);
  assert.equal(runner.entries.get(comparisonKey(selected)).status, 'running');
  const latest = { ...result(), warnings: [] };
  jobs[1].resolve(latest);
  await second;
  assert.equal(runner.entries.get(comparisonKey(selected)).result, latest);
});

test('cache identity includes profession and rotation, not the display label', () => {
  assert.equal(comparisonKey(row('a')), comparisonKey({ ...row('a'), label: 'Renamed' }));
  assert.notEqual(comparisonKey(row('a')), comparisonKey({ ...row('a'), rotation: 'variant.json' }));
  assert.notEqual(comparisonKey(row('a')), comparisonKey({ ...row('a'), profession: 'guardian' }));
});

// The benchmarks page reads a preset's saved clock offset through the import validator, defaulting to zero.
test('comparison requests carry a saved condition offset and reject unsupported values', async (t) => {
  const adapter = await loadProfessionAppAdapter('guardian');
  const build = adapter.profession.createBuildDefaults();
  const row = { profession: 'guardian', rotation: '/rotation.json' };
  let saved;
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(saved)));
  const rotation = [{ type: 'wait', durationMs: 100 }];
  saved = { rotation, conditionTickOffsetMs: 320 };
  assert.equal((await loadComparisonRequest(row, build)).config.conditionTickOffsetMs, 320);
  saved = { rotation };
  assert.equal((await loadComparisonRequest(row, build)).config.conditionTickOffsetMs, 0);
  saved = { rotation, conditionTickOffsetMs: 330 };
  await assert.rejects(loadComparisonRequest(row, build), /40 ms steps/);
});

// Each combined export owns its inputs even when another file has the same name.
test('imported comparisons use the exported build, commands and timing without fetching preset assets', async (t) => {
  const adapter = await loadProfessionAppAdapter('guardian');
  const build = adapter.profession.createBuildDefaults();
  build.rotation = [{ type: 'wait', durationMs: 1000 }];
  build.assumptions.alliedPlayerCount = 2;
  const saved = getBuildWithRotationExportPayload(build, { weaponSwapMs: 300 }, 320);
  const row = readComparisonImport(saved, 'example', 0);
  t.mock.method(globalThis, 'fetch', () => assert.fail('Attempted to fetch an imported asset'));
  const request = await loadComparisonRequest(row, row.buildData);
  assert.equal(request.contentId, build.profession);
  assert.deepEqual(request.rotation, build.rotation);
  assert.equal(request.config.allies.count, 2);
  assert.equal(request.config.transitionDelays.weaponSwapMs, 300);
  assert.equal(request.config.conditionTickOffsetMs, 320);
  assert.notEqual(comparisonKey(row), comparisonKey(readComparisonImport(saved, 'example', 1)));
  await assert.rejects(loadComparisonRequest(row, { ...saved, rotation: [null] }), /unreadable rotation commands/);
});

test('comparison imports require a known profession and a non-empty rotation', () => {
  const rotation = [{ type: 'wait', durationMs: 500 }];
  assert.throws(() => readComparisonImport({ rotation }, 'rotation', 0), /includes the profession/);
  assert.throws(() => readComparisonImport({ profession: 'unknown', rotation }, 'unknown', 1), /Unknown profession/);
  assert.throws(() => readComparisonImport({ profession: 'guardian', rotation: [] }, 'build', 2), /non-empty rotation/);
});

// These smoke tests exercise canonical preset preparation and compare only total DPS to manifest values.
for (const profession of ['guardian']) {
  test(`comparison prepares and simulates a saved ${profession} preset through the canonical pipeline`, async () => {
    const load = async (path) =>
      JSON.parse(await readFile(new URL(`../../../../../../${path}`, import.meta.url), 'utf8'));
    const manifest = await load(`data/gw2/builds/${profession}/manifest.json`);
    const preset = manifest
      .flatMap((section) => section.presets)
      .find((preset) => preset.rotation && preset.upToDate !== false);
    const adapter = await loadProfessionAppAdapter(profession);
    const build = await load(preset.build);
    const rotation = await load(preset.rotation);
    assert.throws(() => prepareComparisonRequest(adapter, build, []), /saved rotation/);
    const request = prepareComparisonRequest(adapter, build, rotation.rotation ?? rotation);
    const output = simulateGw2({
      profession: adapter.profession,
      rotation: request.rotation,
      config: request.config,
      collectChartData: false
    });
    assert.ok(Math.abs(output.dps / preset.benchmarkDps - 1) <= 0.01);
    assert.deepEqual(output.warnings, [], `${profession}: ${preset.label}`);
  });
}
