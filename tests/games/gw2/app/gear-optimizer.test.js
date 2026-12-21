import assert from 'node:assert/strict';
import { test } from 'node:test';

import { calculateAttributePreview } from '#gw2/app/build/attribute-preview-calculation.js';
import {
  createOptimizerResultGroups,
  optimizerEquipmentIdentity,
  retainOptimizerGroup
} from '#gw2/app/optimizer/gear/candidate-results.js';
import { loadOptimizerContext } from '#gw2/app/optimizer/gear/context.js';
import { createFastOptimizer } from '#gw2/app/optimizer/gear/fast-search.js';
import { GearOptimizerRunner } from '#gw2/app/optimizer/gear/runner.js';
import {
  createGroupedOptimizer,
  groupedEquipmentAt,
  groupOptimizerSpace,
  optimizerEquivalenceKey
} from '#gw2/app/optimizer/gear/search-space.js';
import {
  applyOptimizerCandidate,
  captureGearOptimizerRequest,
  compareOptimizerCandidates,
  createOptimizerEvaluator,
  createOptimizerSpace,
  isFastOptimizerSearch,
  isOptimizerRequestCurrent,
  meetsOptimizerOvercapRequirements,
  optimizerCardinality,
  optimizerEquipment,
  optimizerScore,
  optimizerSlots,
  optimizerWeaponSets,
  ordinaryEquipmentAt,
  retainOptimizerCandidate,
  verifyOptimizerScore
} from '#gw2/app/optimizer/gear/search.js';
import { RUNE_DATA, RUNE_NAMES } from '#gw2/platform/equipment/gear/runes.js';
import { SIGIL_NAMES } from '#gw2/platform/equipment/sigils/catalog.js';
import { normalizeTransitionDelays } from '#gw2/platform/execution/transition-lockouts.js';
import { GUARDIAN_SKILL_IDS } from '#gw2/professions/guardian/data/ids.js';
import { NECROMANCER_SKILL_IDS } from '#gw2/professions/necromancer/data/ids.js';
import { runOrdinaryOptimizer } from '#tests/helpers/gear-optimizer.js';
import { withTestPreviewAdapter } from '#tests/helpers/patch-preview.js';
import { loadProfessionAppAdapter } from '#tests/helpers/profession-app-adapter.js';

const adapter = withTestPreviewAdapter(await loadProfessionAppAdapter('warrior'));

// A scenario cannot launch Golem searches or apply cached results from another workspace.
test('boss workspaces reject gear optimization and cached equipment application', () => {
  const app = { workspace: { scenario: { encounterId: '020102' } } };
  assert.throws(() => captureGearOptimizerRequest(app, {}), /only in Golem/);
  assert.equal(isOptimizerRequestCurrent(app, {}), false);
  assert.throws(() => applyOptimizerCandidate(app, {}, {}), /stale/);
});

test('equipped identity ignores entry ordering, while display groups retain different gear with equal DPS', () => {
  const initial = request();
  const captured = request({
    prefixes: ["Berserker's", "Assassin's"],
    locks: optimizerSlots(initial.build, adapter).filter((slot) => slot !== 'Helm')
  });
  const job = createGroupedOptimizer(captured, adapter);
  const result = job.evaluateRange(0n, job.space.count);
  assert.equal(result.winners.length, 2);
  assert.equal(result.winners[0].score.dps, result.winners[1].score.dps);
  assert.equal(result.groups.all.length, 1);
  assert.notEqual(
    optimizerEquipmentIdentity(result.groups.all[0].equipment),
    optimizerEquipmentIdentity(captured.build)
  );
  const reordered = structuredClone(captured.build);
  reordered.gear = Object.fromEntries(Object.entries(reordered.gear).reverse());
  reordered.infusions = [
    { stat: 'Power', count: 8 },
    { stat: 'Precision', count: 0 },
    { stat: 'Power', count: 10 }
  ];
  assert.equal(
    optimizerEquipmentIdentity(reordered),
    optimizerEquipmentIdentity({ ...captured.build, infusions: [{ stat: 'Power', count: 18 }] })
  );
});

test('display groups retain weaker options outside the overall top twenty and cap distinct groups', () => {
  const base = runOrdinaryOptimizer(request(), adapter)[0];
  const winners = [];
  const groups = createOptimizerResultGroups();
  for (let index = 0; index < 25; index++) {
    const candidate = {
      ...base,
      key: `strong-${index}`,
      score: { ...base.score, dps: 100 - index, rankingDps: 100 - index }
    };
    retainOptimizerCandidate(winners, candidate);
    retainOptimizerGroup(groups.food, candidate, 'food', [0]);
  }

  const weaker = {
    ...base,
    key: 'weaker',
    equipment: { ...base.equipment, food: '' },
    score: { ...base.score, dps: 1, rankingDps: 1 }
  };
  retainOptimizerCandidate(winners, weaker);
  retainOptimizerGroup(groups.food, weaker, 'food', [0]);
  assert.equal(winners.length, 20);
  assert.ok(!winners.includes(weaker));
  assert.deepEqual(
    groups.food.map(({ score }) => score.dps),
    [100, 1]
  );
  retainOptimizerGroup(groups.food, { ...weaker, score: { ...weaker.score, dps: 101, rankingDps: 101 } }, 'food', [0]);
  assert.equal(groups.food[0].score.dps, 101);
  for (let index = 0; index < 101; index++)
    retainOptimizerGroup(
      groups.food,
      {
        ...base,
        equipment: { ...base.equipment, food: `option-${index}` },
        score: { ...base.score, dps: index, rankingDps: index }
      },
      'food',
      [0]
    );
  assert.equal(groups.food.length, 100);
  assert.equal(groups.food.at(-1).score.dps, 3);
  const tied = [
    { ...base, equipment: { ...base.equipment, food: 'a' } },
    { ...base, equipment: { ...base.equipment, food: 'b' } }
  ];
  const ordered = [],
    reversed = [];
  for (const candidate of tied) retainOptimizerGroup(ordered, candidate, 'food', [0]);
  for (const candidate of [...tied].reverse()) retainOptimizerGroup(reversed, candidate, 'food', [0]);
  assert.deepEqual(reversed, ordered);
});

test('sigil display groups preserve permutations and usable sets; all combinations include other upgrades', () => {
  const base = runOrdinaryOptimizer(request(), adapter)[0];
  const swap = structuredClone(base);
  swap.equipment.weaponSigils[0].reverse();
  const alternate = structuredClone(base);
  alternate.equipment.weaponSigils[1].reverse();
  const food = { ...base, equipment: { ...base.equipment, food: '' } };
  const groups = createOptimizerResultGroups();
  for (const candidate of [base, swap, alternate, food]) {
    retainOptimizerGroup(groups.sigils, candidate, 'sigils', [0, 1]);
    retainOptimizerGroup(groups.all, candidate, 'all', [0, 1]);
  }

  assert.equal(groups.sigils.length, 3);
  assert.equal(groups.all.length, 4);
  const activeOnly = [];
  for (const candidate of [base, alternate]) retainOptimizerGroup(activeOnly, candidate, 'sigils', [0]);
  assert.equal(activeOnly.length, 1);
});

test('equal integer vectors merge before evaluation without losing coverage or representatives', () => {
  const initial = request();
  const captured = request(
    {
      prefixes: ["Berserker's", "Assassin's"],
      locks: optimizerSlots(initial.build, adapter).filter((slot) => !['Shoulders', 'Leggins', 'Chest'].includes(slot))
    },
    { rotation: adapter.toApplicationBuild({ rotation: ['Chop'] }).rotation, weapons: ['Axe', 'Axe'] }
  );
  const full = createGroupedOptimizer(captured, adapter);
  const cached = full.evaluateRange(0n, full.space.count);
  assert.equal(full.space.count, 7n);
  assert.equal(full.space.ordinary.rawCount, 8n);
  assert.equal(cached.representedCombinationCount, '8');
  assert.equal(cached.simulations, '7');
  const ordinary = runOrdinaryOptimizer({ ...captured, limit: 20 }, adapter);
  const distinct = [];
  for (const candidate of ordinary)
    retainOptimizerCandidate(distinct, {
      ...candidate,
      key: optimizerEquivalenceKey(candidate.equipment, full.space.ordinary, adapter)
    });
  assert.deepEqual(cached.winners, distinct.sort(compareOptimizerCandidates));
});

test('preparation fails at its memory budget instead of returning a truncated exact search', () => {
  const initial = request();
  const captured = request({
    prefixes: ["Berserker's", "Assassin's"],
    locks: optimizerSlots(initial.build, adapter).filter((slot) => slot !== 'Helm')
  });
  const ordinary = createOptimizerSpace(captured, adapter);
  assert.equal(groupOptimizerSpace(ordinary, adapter, 2).count, 2n);
  assert.throws(() => groupOptimizerSpace(ordinary, adapter, 1), /preparation memory limit/);
  assert.throws(() => groupOptimizerSpace(ordinary, adapter, 0), /Invalid optimizer preparation limit/);
});

test('local top twenty merging deduplicates before truncation and uses unrounded score ties', () => {
  const base = runOrdinaryOptimizer(request(), adapter)[0];
  const candidates = Array.from({ length: 25 }, (_, index) => ({
    ...base,
    key: String(index).padStart(2, '0'),
    score: { ...base.score, dps: index / 1000, rankingDps: index / 1000 },
    representedCombinationCount: '1'
  }));
  const left = [],
    right = [],
    merged = [];
  for (const candidate of [...candidates, ...candidates].reverse())
    retainOptimizerCandidate(left, structuredClone(candidate));
  for (const candidate of candidates) retainOptimizerCandidate(right, structuredClone(candidate));
  for (const candidate of [...right, ...left]) retainOptimizerCandidate(merged, structuredClone(candidate));
  assert.deepEqual(
    merged.map(({ key }) => key),
    candidates
      .slice(5)
      .reverse()
      .map(({ key }) => key)
  );
});

test('a worker crash and stale messages cannot publish a complete exhaustive result', () => {
  const captured = request();
  const worker = new OptimizerTestWorker();
  const runner = new GearOptimizerRunner(
    {
      analysis: {
        state: {
          results: null,
          resultRevision: 0,
          simulationStatus: 'idle',
          simulationError: '',
          patchComparison: null,
          buildRevision: captured.revision
        }
      }
    },
    () => {},
    () => worker
  );
  runner.run(captured);
  worker.listeners.get('message')({ data: { kind: 'verified', requestId: -1 } });
  assert.equal(runner.state.status, 'preparing');
  worker.listeners.get('error')({ message: 'Worker crashed' });
  assert.equal(runner.state.status, 'failed');
  assert.match(runner.state.error, /crashed/);
  assert.equal(worker.terminated, true);
});

// Bootstrap failure must stop the search before additional workers or candidate ranges are admitted.
test('baseline validation gates worker pool expansion', () => {
  const captured = request();
  for (const response of [{ error: 'Equipped baseline is invalid.' }, { kind: 'ready', count: '4', rawCount: '4' }]) {
    const messages = [];
    const workers = [];
    const runner = new GearOptimizerRunner(
      {
        analysis: {
          state: {
            results: null,
            resultRevision: 0,
            simulationStatus: 'idle',
            simulationError: '',
            patchComparison: null,
            buildRevision: captured.revision
          }
        }
      },
      () => {},
      () => {
        const worker = new OptimizerTestWorker();
        worker.postMessage = (message) => messages.push(message);
        workers.push(worker);
        return worker;
      },
      4
    );
    runner.run(captured);
    const init = messages[0];
    assert.equal(init.bootstrap, true);
    workers[0].listeners.get('message')({ data: { requestId: init.requestId, ...response } });
    assert.equal(runner.state.status, 'failed');
    assert.match(runner.state.error, /baseline/i);
    assert.equal(workers.length, 1);
    assert.equal(messages.length, 1);
    assert.equal(workers[0].terminated, true);
  }
});

// Required collections must not silently become empty results; numeric and causal guards still apply to typed replies.
test('invalid chunk results and progress fail the job and reject late verification', () => {
  const captured = request();
  const baseline = optimizerScore(
    createOptimizerEvaluator(createOptimizerSpace(captured, adapter), adapter).evaluate(captured.build)
  );
  for (const invalid of ['winners', 'groups', 'warnings', 'progress']) {
    const messages = [];
    const worker = new OptimizerTestWorker();
    worker.postMessage = (message) => messages.push(message);
    const runner = new GearOptimizerRunner(
      {
        analysis: {
          state: {
            results: null,
            resultRevision: 0,
            simulationStatus: 'idle',
            simulationError: '',
            patchComparison: null,
            buildRevision: captured.revision
          }
        }
      },
      () => {},
      () => worker,
      1
    );
    runner.run(captured);
    const requestId = messages[0].requestId;
    const respond = (message) => worker.listeners.get('message')({ data: { requestId, ...message } });
    respond({ kind: 'ready', count: '1', rawCount: '1', baseline });
    const chunkId = messages.at(-1).chunkId;
    const response = {
      kind: 'chunk',
      chunkId,
      completed: '1',
      representedCombinationCount: '1',
      simulations: '1',
      winners: [],
      groups: createOptimizerResultGroups(),
      warnings: [],
      elapsedMs: 150
    };

    if (invalid === 'progress') {
      respond({ kind: 'progress', chunkId, completed: '2', representedCombinationCount: '2', simulations: '2' });
    } else {
      delete response[invalid];
      respond(response);
    }

    assert.equal(runner.state.status, 'failed', invalid);
    assert.equal(worker.terminated, true);
    assert.equal(runner.isRunning, false);
    const error = runner.state.error;

    if (invalid === 'progress') assert.match(error, /progress counts/);

    respond({ kind: 'verified' });
    respond({ error: 'Late worker failure' });
    assert.equal(runner.state.status, 'failed');
    assert.equal(runner.state.error, error);
  }
});

// A small transport fake isolates partitioning and message ownership while running production enumeration and evaluation.
class OptimizerTestWorker {
  listeners = new Map();
  terminated = false;
  job = null;
  baselineEvaluations = 0;
  verified = [];
  constructor(searchedKeys = new Set()) {
    this.searchedKeys = searchedKeys;
  }
  addEventListener(kind, listener) {
    this.listeners.set(kind, listener);
  }
  terminate() {
    this.terminated = true;
  }
  postMessage(message) {
    message = structuredClone(message);
    setImmediate(() => {
      if (this.terminated) return;

      let result;

      if (message.kind === 'init') {
        this.job = isFastOptimizerSearch(message.request.search)
          ? createFastOptimizer(message.request, adapter)
          : createGroupedOptimizer(message.request, adapter);
        const score = this.job.evaluator.score;
        this.job.evaluator.score = (equipment) => {
          const key = optimizerEquivalenceKey(equipment, this.job.space.ordinary, adapter);
          assert.ok(
            !this.searchedKeys.has(key),
            'a unique combination must never be simulated by two ranges or workers'
          );
          this.searchedKeys.add(key);
          return score(equipment);
        };

        // Model the bootstrap contract separately from each worker's local search initialization.
        let baseline;

        if (message.bootstrap) {
          this.baselineEvaluations++;
          baseline = optimizerScore(this.job.evaluator.evaluate(optimizerEquipment(message.request.build)));
        }

        result = {
          kind: 'ready',
          count: this.job.space.count.toString(),
          rawCount: this.job.space.ordinary.rawCount.toString(),
          ...(baseline ? { baseline } : {})
        };
      } else if (message.kind === 'refine') {
        if (this.firstPassKeys) {
          assert.ok(
            message.candidates.every(({ key }) => !this.firstPassKeys.has(key)),
            'each pass refines its own winners'
          );
        }

        const startedSecondPass = this.job.refine(message.candidates);

        if (startedSecondPass) this.firstPassKeys = new Set(this.searchedKeys);

        result = {
          kind: 'ready',
          startedSecondPass,
          count: this.job.space.count.toString(),
          rawCount: this.job.space.ordinary.rawCount.toString()
        };
      } else if (message.kind === 'chunk') {
        result = {
          kind: 'chunk',
          chunkId: message.chunkId,
          ...this.job.evaluateRange(BigInt(message.start), BigInt(message.end)),
          elapsedMs: 150
        };
      } else {
        assert.ok(message.candidates.length <= 20, 'verification messages must stay bounded');
        for (const candidate of message.candidates) {
          verifyOptimizerScore(candidate.score, optimizerScore(this.job.evaluator.evaluate(candidate.equipment)));
          this.verified.push(JSON.stringify(candidate.equipment));
        }

        result = { kind: 'verified' };
      }

      this.listeners.get('message')({ data: { ...result, requestId: message.requestId } });
    });
  }
}

test('completion verifies group winners beyond the overall top twenty using bounded batches', async () => {
  const captured = request({ rune: RUNE_NAMES, food: ['', request().build.food] });
  const workers = [];
  const searched = new Set();
  const state = await new Promise((resolve, reject) => {
    const runner = new GearOptimizerRunner(
      {
        analysis: {
          state: {
            results: null,
            resultRevision: 0,
            simulationStatus: 'idle',
            simulationError: '',
            patchComparison: null,
            buildRevision: captured.revision
          }
        }
      },
      () => {
        if (runner.state.status === 'failed') reject(new Error(runner.state.error));

        if (runner.state.status === 'complete') resolve(runner.state);
      },
      () => {
        const worker = new OptimizerTestWorker(searched);
        workers.push(worker);
        return worker;
      },
      2
    );
    runner.run(captured);
  });
  const expected = new Set(
    [...state.winners, ...Object.values(state.groups).flat()].map((candidate) => JSON.stringify(candidate.equipment))
  );
  const verified = workers.flatMap((worker) => worker.verified);
  assert.ok(expected.size > 20);
  assert.equal(verified.length, expected.size);
  assert.deepEqual(new Set(verified), expected);
});

test('selectable worker pools evaluate each unique candidate once and retain identical winners', async () => {
  const initial = request();
  const captured = request({
    prefixes: ["Berserker's", "Assassin's"],
    food: ['', initial.build.food],
    utility: ['', initial.build.utility],
    locks: optimizerSlots(initial.build, adapter).filter((slot) => !['Shoulders', 'Leggins', 'Chest'].includes(slot))
  });
  const run = (count) =>
    new Promise((resolve, reject) => {
      const searchedKeys = new Set();
      const workers = [];
      const runner = new GearOptimizerRunner(
        {
          analysis: {
            state: {
              results: null,
              resultRevision: 0,
              simulationStatus: 'idle',
              simulationError: '',
              patchComparison: null,
              buildRevision: captured.revision
            }
          }
        },
        () => {
          if (runner.state.status === 'complete') {
            assert.equal(BigInt(searchedKeys.size), runner.state.count);
            assert.equal(workers.length, Math.min(count, Number(runner.state.count)));
            assert.deepEqual(
              workers.map((worker) => worker.baselineEvaluations),
              [1, ...workers.slice(1).map(() => 0)]
            );
            resolve(runner.state);
          }

          if (runner.state.status === 'failed') reject(new Error(runner.state.error));
        },
        () => {
          const worker = new OptimizerTestWorker(searchedKeys);
          workers.push(worker);
          return worker;
        },
        2
      );
      runner.run(captured, count);
    });
  const single = await run(1);
  for (const count of [2, 4]) {
    const multiple = await run(count);
    assert.deepEqual(multiple.baseline, single.baseline);
    assert.deepEqual(single.winners, multiple.winners);
    assert.equal(multiple.representedCombinationCount, 32n);
    assert.equal(multiple.count, 28n);
    assert.equal(multiple.simulations, 28n);
    assert.equal(multiple.completed, multiple.count);
  }
});

test('bounded refinement stays deterministic across worker counts without rescoring equivalents', async () => {
  const captured = {
    ...request(
      { prefixes: ["Berserker's", "Assassin's", "Viper's"] },
      { rotation: adapter.toApplicationBuild({ rotation: ['Chop'] }).rotation, weapons: ['Axe', 'Axe'] }
    ),
    search: 'fast'
  };
  const run = (count, search) =>
    new Promise((resolve, reject) => {
      const searchedKeys = new Set();
      const runner = new GearOptimizerRunner(
        {
          analysis: {
            state: {
              results: null,
              resultRevision: 0,
              simulationStatus: 'idle',
              simulationError: '',
              patchComparison: null,
              buildRevision: captured.revision
            }
          }
        },
        () => {
          if (runner.state.status === 'failed') reject(new Error(runner.state.error));

          if (runner.state.status === 'complete') {
            assert.equal(BigInt(searchedKeys.size), runner.state.simulations);
            assert.ok(runner.state.simulations > 256n, 'refinement must add new candidates after sampling');
            assert.ok(runner.state.simulations <= (search === 'fast' ? 2048n : 4096n));
            assert.ok(
              runner.state.representedCombinationCount < runner.state.rawCount,
              'bounded completion must not imply exhaustive coverage'
            );
            resolve(runner.state);
          }
        },
        () => new OptimizerTestWorker(searchedKeys),
        count
      );
      runner.run({ ...captured, search });
    });
  const fast = await run(1, 'fast');
  const single = await run(1, 'two-pass');
  const multiple = await run(4, 'two-pass');
  assert.ok(single.simulations > fast.simulations);
  assert.ok(single.winners[0].score.rankingDps >= fast.winners[0].score.rankingDps);
  assert.deepEqual(multiple.winners, single.winners);
  assert.deepEqual(multiple.groups, single.groups);
  assert.equal(multiple.simulations, single.simulations);
});

test('bounded search covers a small space and preserves the equipped candidate when allowed', () => {
  const captured = request({ food: ['', request().build.food] });
  const fast = createFastOptimizer({ ...captured, search: 'two-pass' }, adapter);
  const exact = createGroupedOptimizer(captured, adapter);
  const scores = (result) => result.winners.map(({ key, score }) => ({ key, score }));
  const result = fast.evaluateRange(0n, fast.space.count);
  assert.deepEqual(scores(result), scores(exact.evaluateRange(0n, exact.space.count)));
  assert.equal(fast.refine(result.winners), false);
  assert.equal(fast.space.count, 0n);
});

test('two-pass search samples again when the first pass has no qualifying winners', () => {
  const captured = request({ prefixes: ["Berserker's", "Assassin's", "Viper's"] });
  const job = createFastOptimizer({ ...captured, search: 'two-pass' }, adapter);
  assert.equal(job.refine([]), true);
  assert.equal(job.space.count, 256n);
  assert.equal(job.refine([]), false);
  assert.equal(job.space.count, 0n);
});

test('two passes each start with 256 fresh setups and respect separate budgets', () => {
  const captured = request({
    prefixes: ["Berserker's", "Assassin's", "Viper's"],
    rune: RUNE_NAMES,
    sigils: [[SIGIL_NAMES, SIGIL_NAMES]]
  });
  const job = createFastOptimizer({ ...captured, search: 'two-pass' }, adapter);
  assert.equal(job.space.count, 256n);
  let winners;
  let checked = 0;
  while (job.space.count) {
    const result = job.evaluateRange(0n, job.space.count);
    checked += Number(result.completed);
    assert.ok(checked <= 4096);
    // Fresh winners keep supplying neighbors until the search spends its budget.
    winners = result.winners;

    if (job.refine(winners)) {
      assert.equal(checked, 2048);
      assert.equal(job.space.count, 256n);
    }
  }

  assert.equal(checked, 4096);
  job.refine(winners);
  assert.equal(job.space.count, 0n);
});

test('invalid worker counts cannot replace an active optimizer job', () => {
  const captured = request();
  const worker = new OptimizerTestWorker();
  const runner = new GearOptimizerRunner(
    {
      analysis: {
        state: {
          results: null,
          resultRevision: 0,
          simulationStatus: 'idle',
          simulationError: '',
          patchComparison: null,
          buildRevision: captured.revision
        }
      }
    },
    () => {},
    () => worker
  );
  runner.run(captured, 1);
  for (const count of [0, -1, 1.5, NaN, 5]) assert.throws(() => runner.run(captured, count), /workers/);
  assert.equal(worker.terminated, false);
  assert.equal(runner.state.status, 'preparing');
  runner.cancel();
});

test('cancel, stale revisions, constructor and postMessage failures never report complete', async () => {
  const captured = request();
  const app = {
    analysis: {
      state: {
        results: null,
        resultRevision: 0,
        simulationStatus: 'idle',
        simulationError: '',
        patchComparison: null,
        buildRevision: captured.revision
      }
    }
  };
  const worker = new OptimizerTestWorker();
  const runner = new GearOptimizerRunner(
    app,
    () => {},
    () => worker
  );
  runner.run(captured);
  runner.cancel();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(worker.terminated, true);
  assert.equal(runner.state.status, 'canceled');
  for (const factory of [
    () => {
      throw new Error('Constructor failed');
    },
    () => ({
      addEventListener() {},
      terminate() {},
      postMessage() {
        throw new Error('Post failed');
      }
    })
  ]) {
    const failed = new GearOptimizerRunner(app, () => {}, factory);
    failed.run(captured);
    assert.equal(failed.state.status, 'failed');
  }

  app.analysis.state.buildRevision++;
  runner.run(captured);
  assert.equal(runner.state.status, 'failed');
  assert.match(runner.state.error, /stale/);
});

test('successive result applies remain valid while unrelated edits still fail the revision guard', () => {
  const captured = request({ food: ['', request().build.food] });
  const [winner, another] = runOrdinaryOptimizer(captured, adapter);
  assert.throws(
    () => verifyOptimizerScore(winner.score, { ...winner.score, dps: winner.score.dps + 1 }),
    /correctness failure/
  );
  let changes = 0;
  const app = {
    build: structuredClone(captured.build),
    contentId: captured.contentId,
    patch: adapter.profession.resolvePatch(captured.patch),
    analysis: {
      state: {
        results: null,
        resultRevision: 0,
        simulationStatus: 'idle',
        simulationError: '',
        patchComparison: null,
        buildRevision: captured.revision
      }
    },
    changed() {
      changes++;
      this.analysis.state.buildRevision++;
    }
  };
  const rotation = app.build.rotation;
  applyOptimizerCandidate(app, captured, winner);
  assert.equal(app.build.rotation, rotation);
  assert.equal(changes, 1);
  applyOptimizerCandidate(app, captured, another);
  assert.equal(app.build.food, another.equipment.food);
  assert.equal(app.build.rotation, rotation);
  assert.equal(changes, 2);
  assert.equal(captured.revision, app.analysis.state.buildRevision - 2);
  app.changed();
  assert.throws(() => applyOptimizerCandidate(app, captured, winner), /stale/);
});

test('explicit None upgrades validate and survive normal build persistence', () => {
  const captured = request({ rune: [''], relic: [''], food: [''], utility: [''] });
  const equipment = ordinaryEquipmentAt(createOptimizerSpace(captured, adapter), 0n);
  const build = { ...captured.build, ...equipment };
  assert.equal(adapter.profession.validateBuild(build).valid, true);
  const restored = adapter.toApplicationBuild(adapter.profession.migrateBuild(build));
  for (const key of ['rune', 'relic', 'food', 'utility']) assert.equal(restored[key], '');
});

test('unique totals preserve every ordinary vector and multiplicity with unequal slots', () => {
  const initial = request();
  const captured = request({
    prefixes: ["Berserker's", "Assassin's"],
    locks: optimizerSlots(initial.build, adapter).filter((slot) => !['Shoulders', 'Gloves', 'Helm'].includes(slot))
  });
  const ordinary = createOptimizerSpace(captured, adapter);
  const grouped = groupOptimizerSpace(ordinary, adapter);
  assert.equal(ordinary.rawCount, 8n);
  assert.equal(grouped.count, 6n);
  const collect = (count, at) => {
    const vectors = new Map();
    for (let i = 0n; i < count; i++) {
      const { equipment, representedCombinationCount } = at(i);
      const key = optimizerEquivalenceKey(equipment, ordinary, adapter);
      vectors.set(key, (vectors.get(key) || 0n) + representedCombinationCount);
    }

    return vectors;
  };

  assert.deepEqual(
    collect(grouped.count, (i) => groupedEquipmentAt(grouped, i)),
    collect(ordinary.rawCount, (i) => ({
      equipment: ordinaryEquipmentAt(ordinary, i),
      representedCombinationCount: 1n
    }))
  );
  const evaluator = createOptimizerEvaluator(ordinary, adapter);
  const bruteScores = new Map();
  for (let i = 0n; i < ordinary.rawCount; i++) {
    const equipment = ordinaryEquipmentAt(ordinary, i);
    bruteScores.set(
      optimizerEquivalenceKey(equipment, ordinary, adapter),
      optimizerScore(evaluator.evaluate(equipment))
    );
  }

  for (let i = 0n; i < grouped.count; i++) {
    const { equipment } = groupedEquipmentAt(grouped, i);
    assert.deepEqual(
      optimizerScore(evaluator.evaluate(equipment)),
      bruteScores.get(optimizerEquivalenceKey(equipment, ordinary, adapter))
    );
  }
});

// Small builds isolate enumeration contracts without saved-rotation regressions.
function request(selections = {}, overrides = {}) {
  const build = adapter.toApplicationBuild(adapter.profession.createBuildDefaults());
  Object.assign(build, overrides);
  const app = {
    contentId: adapter.id,
    adapter,
    profession: adapter.profession,
    build,
    analysis: {
      state: {
        results: null,
        resultRevision: 0,
        simulationStatus: 'idle',
        simulationError: '',
        patchComparison: null,
        buildRevision: 7
      }
    },
    patch: adapter.profession.resolvePatch({ id: 'current' })
  };
  return captureGearOptimizerRequest(app, selections);
}

// Both search modes retain final scores and threshold data for later inspection.
test('exact and fast searches rank final effective DPS and preserve health checkpoints', () => {
  const captured = request(
    { food: ['', 'Fishy Rice Bowl'] },
    {
      weapons: ['Axe', 'Axe'],
      targetHealth: 12000,
      rotation: adapter.toApplicationBuild({
        rotation: ['Chop', { type: 'wait', durationMs: 2000 }, 'Chop', { type: 'wait', durationMs: 2000 }, 'Chop']
      }).rotation
    }
  );
  const reference = runOrdinaryOptimizer(captured, adapter);
  for (const create of [createGroupedOptimizer, createFastOptimizer]) {
    const job = create(captured, adapter);
    const { winners } = job.evaluateRange(0n, job.space.count);
    assert.deepEqual(
      winners.map(({ score }) => score),
      reference.map(({ score }) => score)
    );
    for (const candidate of winners) {
      const detailed = job.evaluator.evaluate(candidate.equipment);
      verifyOptimizerScore(candidate.score, optimizerScore(detailed));
      assert.equal(candidate.score.rankingDps, detailed.effectiveDamage / detailed.dpsWindow);
      assert.ok(candidate.score.healthCheckpoints.length > 0);
      assert.deepEqual(candidate.score.healthCheckpoints, detailed.healthCheckpoints);
    }
  }
});

test('snapshot is immutable; empty prefix selections retain current prefixes', () => {
  const captured = request();
  const space = createOptimizerSpace(captured, adapter);
  assert.equal(space.rawCount, 1n);
  assert.ok(Object.isFrozen(captured.build.gear));
  assert.equal(ordinaryEquipmentAt(space, 0n).gear.Helm, captured.build.gear.Helm);
  assert.throws(() => ordinaryEquipmentAt(space, 1n), /outside search/);
});

// Prepared inputs belong to the captured job, even when another job changes patch, preferences, or constraints.
for (const createJob of [createGroupedOptimizer, createFastOptimizer]) {
  // Today's rune vectors are distinct; temporarily equalize two to exercise alias recovery after deduplication.
  test(`${createJob.name} retains every equal-stat rune name in display groups`, (t) => {
    const original = RUNE_DATA.Scholar;
    t.after(() => {
      RUNE_DATA.Scholar = original;
    });
    RUNE_DATA.Scholar = structuredClone(RUNE_DATA.Dragonhunter);
    const captured = request({ rune: ['Scholar', 'Dragonhunter', 'Eagle'] }, { rune: '' });
    const job = createJob(captured, adapter);
    assert.equal(job.space.ordinary.rawCount, 3n);
    assert.equal(job.space.count, 2n, 'equal-stat names share a combat candidate');
    const names = [];
    for (let ordinal = 0n; ordinal < job.space.count; ordinal++) {
      const chunk = job.evaluateRange(ordinal, ordinal + 1n);
      assert.equal(chunk.simulations, '1');
      const representative = chunk.winners[0];
      const expected = representative.equipment.rune === 'Eagle' ? ['Eagle'] : ['Dragonhunter', 'Scholar'];
      for (const filter of ['rune', 'all']) {
        assert.deepEqual(chunk.groups[filter].map(({ equipment }) => equipment.rune).sort(), expected);
        for (const candidate of chunk.groups[filter]) {
          assert.equal(candidate.key, representative.key);
          assert.deepEqual(candidate.score, representative.score);
        }
      }

      names.push(...chunk.groups.rune.map(({ equipment }) => equipment.rune));
    }

    assert.deepEqual(names.sort(), ['Dragonhunter', 'Eagle', 'Scholar']);
  });

  // Interleave jobs with the same choices but different pinned equipment to expose accidental shared identity state.
  test(`${createJob.name} excludes only its own equipped identity from display groups`, () => {
    const selections = { rune: ['Scholar', 'Dragonhunter'], locks: ['infusions'] };
    const first = createJob(request(selections, { rune: 'Scholar' }), adapter);
    const firstResult = first.evaluateRange(0n, first.space.count);
    const second = createJob(request(selections, { rune: 'Dragonhunter' }), adapter);
    const secondResult = second.evaluateRange(0n, second.space.count);
    assert.deepEqual(
      firstResult.groups.rune.map(({ equipment }) => equipment.rune),
      ['Dragonhunter']
    );
    assert.deepEqual(
      secondResult.groups.rune.map(({ equipment }) => equipment.rune),
      ['Scholar']
    );
    assert.deepEqual(first.evaluateRange(0n, first.space.count), firstResult);
  });

  test(`${createJob.name} isolates prepared requests and chunk results`, () => {
    const initial = request();
    const app = {
      contentId: adapter.id,
      adapter,
      profession: adapter.profession,
      build: structuredClone(initial.build),
      analysis: {
        state: {
          results: null,
          resultRevision: 0,
          simulationStatus: 'idle',
          simulationError: '',
          patchComparison: null,
          buildRevision: 1
        }
      },
      patch: adapter.profession.resolvePatch({ id: 'current' }),
      simulationSettings: { transitionDelays: { weaponSwapMs: 100 } }
    };
    const firstRequest = captureGearOptimizerRequest(app, { rune: ['Scholar', 'Dragonhunter'] });
    const first = createJob(firstRequest, adapter);
    const equipment = optimizerEquipment(firstRequest.build);
    const original = first.evaluator.prepare(equipment);
    app.patch = adapter.profession.resolvePatch({ id: adapter.profession.preview.id });
    app.simulationSettings.transitionDelays.weaponSwapMs = 200;
    const secondRequest = captureGearOptimizerRequest(app, { minToughness: 99999 });
    const second = createJob(secondRequest, adapter);
    const next = second.evaluator.prepare(optimizerEquipment(secondRequest.build));
    assert.equal(original.patchId, 'current');
    assert.equal(next.patchId, app.patch.id);
    assert.equal(original.transitionDelays.weaponSwapMs, 100);
    assert.equal(next.transitionDelays.weaponSwapMs, 200);
    assert.equal(second.evaluator.prepare(equipment, true), null);
    assert.ok(first.evaluator.prepare(equipment, true));
    assert.deepEqual(first.evaluator.prepare(equipment), original);

    const chunk = first.evaluateRange(0n, 1n);
    const saved = structuredClone(chunk);
    const repeated = first.evaluateRange(0n, 1n);
    assert.deepEqual(repeated, saved);
    repeated.winners.length = 0;
    repeated.groups.rune.length = 0;
    assert.deepEqual(chunk, saved);
    assert.deepEqual(first.evaluateRange(0n, 1n), saved);
    assert.equal(second.evaluateRange(0n, 1n).simulations, '0');
  });
}

// Candidate equipment changes retain the workspace's captured Thorns opening stacks.
test('optimizer relic candidates inherit the captured workspace Thorns stacks', () => {
  const captured = request({ relic: ['Thorns', 'Fractal'] }, { relic: 'Thorns', initialThornsStacks: 7 });
  const evaluator = createOptimizerEvaluator(createOptimizerSpace(captured, adapter), adapter);
  for (const relic of ['Thorns', 'Fractal']) {
    const config = evaluator.prepare({ ...optimizerEquipment(captured.build), relic });
    assert.equal(config.relic, relic);
    assert.equal(config.initialThornsStacks, 7);
  }
});

test('optimizer requirements validate numeric bounds and reject inverted toughness ranges', () => {
  for (const key of [
    'minToughness',
    'maxToughness',
    'minVitality',
    'minCritChancePercent',
    'minBoonDurationPercent',
    'minQuicknessDurationPercent',
    'minQuicknessOvercapPercent',
    'minAlacrityOvercapPercent'
  ]) {
    for (const value of [null, '', '10', NaN, Infinity, -1]) assert.throws(() => request({ [key]: value }), /Invalid/);
    assert.doesNotThrow(() => request({ [key]: 0 }));
  }

  for (const key of ['minBoonDurationPercent', 'minQuicknessDurationPercent', 'minCritChancePercent']) {
    assert.throws(() => request({ [key]: 100.1 }), /Invalid/);
    assert.doesNotThrow(() => request({ [key]: 100 }));
  }

  assert.throws(() => request({ minToughness: 1200, maxToughness: 1100 }), /must not exceed/);
});

// Supply constraints run after combat; blank and zero have deliberately different meanings.
test('overcap requirements use inclusive sustained ally coverage and require a complete estimate', () => {
  for (const key of ['minQuicknessOvercapPercent', 'minAlacrityOvercapPercent'])
    assert.doesNotThrow(() => request({ [key]: 250 }));
  const score = { sustainedAllyCoverage: { quickness: 120, alacrity: 100 } };
  assert.equal(meetsOptimizerOvercapRequirements({}, {}), true);
  assert.equal(meetsOptimizerOvercapRequirements({}, { minQuicknessOvercapPercent: 0 }), false);
  const incomplete = { sustainedAllyCoverage: { quickness: null, alacrity: 100 } };
  assert.equal(meetsOptimizerOvercapRequirements(incomplete, { minQuicknessOvercapPercent: 0 }), false);
  assert.equal(meetsOptimizerOvercapRequirements(incomplete, { minAlacrityOvercapPercent: 0 }), true);
  assert.equal(
    meetsOptimizerOvercapRequirements(score, { minQuicknessOvercapPercent: 20, minAlacrityOvercapPercent: 0 }),
    true
  );
  assert.equal(meetsOptimizerOvercapRequirements(score, { minQuicknessOvercapPercent: 20.01 }), false);
  assert.equal(meetsOptimizerOvercapRequirements(score, { minAlacrityOvercapPercent: 0.01 }), false);
  assert.throws(
    () =>
      verifyOptimizerScore(score, {
        ...score,
        sustainedAllyCoverage: { ...score.sustainedAllyCoverage, quickness: 119 }
      }),
    /sustainedAllyCoverage/
  );
});

// A higher-DPS candidate that misses coverage cannot displace a qualifying candidate at the result limit.
test('overcap filters before winner cutoffs and detailed finalist verification', async () => {
  const guardian = await loadProfessionAppAdapter('guardian');
  const defaults = guardian.profession.createBuildDefaults();
  // Strength adds Power to a strike rotation. Firebrand trades that Power for Quickness Duration.
  const build = guardian.toApplicationBuild({
    ...defaults,
    weapons: ['Greatsword', ''],
    rune: 'Strength',
    specializations: [
      { name: 'Zeal', traits: '1-1-1' },
      { name: 'Radiance', traits: '1-1-1' },
      { name: 'Firebrand', traits: '1-1-1' }
    ],
    selectedSkillIds: { ...defaults.selectedSkillIds, Utility1: GUARDIAN_SKILL_IDS.MANTRA_OF_POTENCE },
    // Two casts complete one repeat interval, so both runes produce a sustained estimate.
    rotation: [{ type: 'combat-start' }, 'Potent Haste', 'Potent Haste', 'Strike', { type: 'wait', durationMs: 500 }]
  });
  const app = {
    build,
    adapter: guardian,
    contentId: guardian.id,
    analysis: { state: { buildRevision: 0 } },
    patch: guardian.profession.resolvePatch({ id: 'current' })
  };
  const rune = ['Firebrand', 'Strength'];
  const probe = createOptimizerEvaluator(
    createOptimizerSpace(captureGearOptimizerRequest(app, { rune }), guardian),
    guardian
  );
  const [support, baseline] = rune.map((name) =>
    optimizerScore(probe.evaluate({ ...optimizerEquipment(build), rune: name }))
  );
  const rate = (score) => score.sustainedAllyCoverage.quickness;
  assert.ok(baseline.dps > support.dps);
  assert.ok(rate(support) > rate(baseline));
  // A minimum between the measured rates keeps the test independent of skill and rune tuning.
  const captured = captureGearOptimizerRequest(app, {
    rune,
    minQuicknessOvercapPercent: (rate(support) + rate(baseline)) / 2 - 100
  });
  assert.equal(meetsOptimizerOvercapRequirements(baseline, captured.selections), false);
  for (const create of [createGroupedOptimizer, createFastOptimizer]) {
    const job = create({ ...captured, limit: 1 }, guardian);
    const result = job.evaluateRange(0n, job.space.count);
    assert.equal(result.winners.length, 1);
    const winner = result.winners[0];
    assert.equal(winner.equipment.rune, 'Firebrand');
    assert.ok(
      Object.values(result.groups)
        .flat()
        .every((candidate) => candidate.equipment.rune === 'Firebrand')
    );
    verifyOptimizerScore(winner.score, optimizerScore(job.evaluator.evaluate(winner.equipment)));
    assert.equal(runOrdinaryOptimizer({ ...captured, limit: 1 }, guardian)[0].equipment.rune, winner.equipment.rune);
  }
});

// Rejected combat runs still report progress and warnings, but cannot consume winner or group slots.
for (const create of [createGroupedOptimizer, createFastOptimizer]) {
  test(`${create.name} excludes failed coverage from results while retaining completed simulations`, () => {
    const captured = request(
      { rune: ['Firebrand', 'Fireworks'], minQuicknessOvercapPercent: 0 },
      { rotation: adapter.toApplicationBuild({ rotation: ['Chop', 'Chop'] }).rotation, weapons: ['Greatsword', ''] }
    );
    const job = create(captured, adapter);
    const progress = [];
    const result = job.evaluateRange(0n, job.space.count, (...counts) => progress.push(counts));
    assert.equal(result.simulations, job.space.count.toString());
    assert.equal(progress.at(-1)[2], job.space.count);
    assert.ok(result.warnings.length > 0);
    assert.deepEqual(result.winners, []);
    assert.ok(Object.values(result.groups).every((group) => group.length === 0));
    const baseline = optimizerScore(job.evaluator.evaluate(captured.build));
    assert.equal(meetsOptimizerOvercapRequirements(baseline, captured.selections), false);
    verifyOptimizerScore(optimizerScore(job.evaluator.score(captured.build)), baseline);
  });
}

test('requirements use inclusive finalized stats and reject before simulation config preparation', () => {
  const overrides = {
    alternateWeapons: ['', ''],
    rune: 'Firebrand',
    food: '',
    utility: '',
    infusions: [],
    weaponSigils: [
      ['Force', 'Accuracy'],
      ['Force', 'Accuracy']
    ]
  };
  const captured = request({}, overrides);
  const app = {
    patch: adapter.profession.resolvePatch(captured.patch),
    build: captured.build,
    attributeWeaponSet: captured.build.startingWeaponSet
  };
  app.attributeData = adapter
    .createBuildContext({
      build: app.build,
      transitionDelays: normalizeTransitionDelays(app.simulationSettings?.transitionDelays),
      patch: adapter.profession.resolvePatch({ id: app.patch.id ?? 'current' })
    })
    .attributes(app.attributeWeaponSet === 2 ? 2 : 1);
  const toughness = app.attributeData.attributes.Toughness.final;
  const vitality = app.attributeData.attributes.Vitality.final;
  const boon = app.attributeData.attributes['Boon Duration'].final;
  const quickness = boon + 30;
  const inclusive = request(
    {
      minToughness: toughness,
      maxToughness: toughness,
      minVitality: vitality,
      minBoonDurationPercent: boon,
      minQuicknessDurationPercent: quickness
    },
    overrides
  );
  assert.notEqual(
    createOptimizerEvaluator(createOptimizerSpace(inclusive, adapter), adapter).score(inclusive.build),
    null
  );
  assert.notEqual(
    createOptimizerEvaluator(createOptimizerSpace(captured, adapter), adapter).score(captured.build),
    null
  );
  const mustNotPrepareCombat = {
    ...adapter,
    simulationConfig() {
      assert.fail('Rejected gear must not prepare combat');
    }
  };
  for (const limits of [
    { minToughness: toughness + 1 },
    { maxToughness: toughness - 1 },
    { minVitality: vitality + 1 },
    { minBoonDurationPercent: boon + 0.01 },
    { minQuicknessDurationPercent: quickness + 0.01 }
  ]) {
    const rejected = request(limits, overrides);
    assert.equal(
      createOptimizerEvaluator(createOptimizerSpace(rejected, mustNotPrepareCombat), mustNotPrepareCombat).score(
        rejected.build
      ),
      null
    );
  }
});

// Opening Strike is spent on one hit. A build's minimum should match its sustained player attribute on both sets.
test('crit minimum includes equality and excludes opening hits, missing boons and weaker alternate sigils', async () => {
  const ranger = await loadOptimizerContext('ranger');
  const build = ranger.toApplicationBuild(ranger.profession.createBuildDefaults());
  build.specializations = [
    { name: 'Marksmanship', traits: '3-1-1' },
    { name: 'Wilderness Survival', traits: '1-1-1' },
    { name: 'Soulbeast', traits: '2-2-3' }
  ];
  build.weapons = ['Longbow', ''];
  build.alternateWeapons = ['Axe', 'Axe'];
  build.gear = Object.fromEntries(Object.keys(build.gear).map((slot) => [slot, 'Valkyrie']));
  build.alternateWeaponPrefixes = [build.gear.Weapon1, build.gear.Weapon2];
  build.weaponSigils = [
    ['Force', 'Accuracy'],
    ['Force', 'Accuracy']
  ];
  build.relic = 'Mistburn';
  const patch = ranger.profession.resolvePatch({ id: 'current' });
  const context = ranger.createBuildContext({
    build,
    patch,
    transitionDelays: normalizeTransitionDelays(),
    conditionTickOffsetMs: 0
  });
  const app = { build, patch, adapter: ranger, profession: ranger.profession, activeCatalog: patch.catalog };
  const chance = Math.min(
    ...[1, 2].map(
      (set) =>
        calculateAttributePreview(
          { ...app, attributeWeaponSet: set, attributeData: context.attributes(set) },
          { ...build.assumptions, beastmode: 1 }
        ).attributes['Critical Chance'].final
    )
  );
  assert.ok(chance > 0 && chance < 100);
  const captured = captureGearOptimizerRequest(
    { ...app, contentId: ranger.id, analysis: { state: { buildRevision: 0 } } },
    { minCritChancePercent: chance }
  );
  // Gear checks use only the saved build, even when the panel defines extra controls or preparation.
  const optimizer = {
    ...ranger,
    profession: {
      ...ranger.profession,
      ui: {
        ...ranger.profession.ui,
        previewControls: () => assert.fail('Gear checks must not read panel defaults'),
        prepareAttributePreview: () => assert.fail('Gear checks must not apply panel overrides')
      }
    }
  };
  function qualifies(candidate = captured.build, minimum = chance) {
    const space = createOptimizerSpace(
      { ...captured, build: candidate, selections: { minCritChancePercent: minimum } },
      optimizer
    );
    return createOptimizerEvaluator(space, optimizer).prepare(candidate, true) !== null;
  }

  assert.ok(qualifies());
  assert.equal(qualifies(captured.build, chance + 0.001), false);
  assert.equal(qualifies({ ...captured.build, assumptions: { ...build.assumptions, fury: false } }), false);
  assert.equal(qualifies({ ...captured.build, relic: '' }), false);
  assert.equal(
    qualifies({
      ...captured.build,
      weaponSigils: [
        ['Force', 'Accuracy'],
        ['Force', 'Impact']
      ]
    }),
    false
  );
});

// Every search must discard low-crit gear before retaining winners or display groups.
test('minimum crit chance filters ordinary, exact, and fast search results', () => {
  const initial = request(
    { sigils: [[['Force'], ['Accuracy', 'Impact']]] },
    {
      weapons: ['Axe', 'Axe'],
      alternateWeapons: ['', ''],
      assumptions: { ...request().build.assumptions, fury: false },
      relic: '',
      weaponSigils: [
        ['Force', 'Accuracy'],
        ['Force', 'Accuracy']
      ]
    }
  );
  const context = adapter.createBuildContext({
    build: initial.build,
    patch: adapter.profession.resolvePatch(initial.patch),
    transitionDelays: normalizeTransitionDelays()
  });
  const captured = {
    ...initial,
    selections: {
      ...initial.selections,
      minCritChancePercent: context.attributes(1).attributes['Critical Chance'].final
    }
  };
  for (const create of [createGroupedOptimizer, createFastOptimizer]) {
    const job = create(captured, adapter);
    const result = job.evaluateRange(0n, job.space.count);
    assert.equal(result.simulations, '1');
    assert.equal(result.winners.length, 1);
    assert.equal(result.winners[0].equipment.weaponSigils[0][1], 'Accuracy');
    for (const candidates of Object.values(result.groups))
      assert.ok(candidates.every(({ equipment }) => equipment.weaponSigils[0][1] === 'Accuracy'));
  }

  const ordinary = runOrdinaryOptimizer(captured, adapter);
  assert.equal(ordinary.length, 1);
  assert.equal(ordinary[0].equipment.weaponSigils[0][1], 'Accuracy');
});

test('requirements check alternate weapon stats even when the starting set qualifies', () => {
  const base = request().build;
  const captured = request(
    { maxToughness: 1000 },
    {
      gear: Object.fromEntries(Object.keys(base.gear).map((slot) => [slot, "Berserker's"])),
      rune: '',
      food: '',
      utility: '',
      infusions: [],
      weapons: ['Axe', 'Axe'],
      alternateWeapons: ['Axe', 'Axe'],
      alternateWeaponPrefixes: ['Celestial', 'Celestial'],
      startingWeaponSet: 1
    }
  );
  assert.equal(createOptimizerEvaluator(createOptimizerSpace(captured, adapter), adapter).score(captured.build), null);
  const allowed = {
    ...captured,
    build: { ...captured.build, alternateWeaponPrefixes: ["Berserker's", "Berserker's"] }
  };
  assert.notEqual(createOptimizerEvaluator(createOptimizerSpace(allowed, adapter), adapter).score(allowed.build), null);
});

test('exact and fast searches discard failing runes while retaining coverage and display groups', () => {
  const captured = request(
    { rune: ['Firebrand', 'Fireworks'], minQuicknessDurationPercent: 40 },
    {
      food: '',
      utility: '',
      infusions: [],
      weaponSigils: [
        ['Force', 'Accuracy'],
        ['Force', 'Accuracy']
      ]
    }
  );
  for (const create of [createGroupedOptimizer, createFastOptimizer]) {
    const job = create(captured, adapter);
    const result = job.evaluateRange(0n, job.space.count);
    assert.equal(result.representedCombinationCount, '2');
    assert.equal(result.simulations, '1');
    assert.deepEqual(
      result.winners.map(({ equipment }) => equipment.rune),
      ['Firebrand']
    );
    for (const candidates of Object.values(result.groups))
      assert.ok(candidates.every(({ equipment }) => equipment.rune === 'Firebrand'));
  }

  assert.deepEqual(
    runOrdinaryOptimizer(captured, adapter).map(({ equipment }) => equipment.rune),
    ['Firebrand']
  );
});

// A vitality floor must hold after swapping weapons, even if the starting set already meets it.
test('minimum vitality checks every usable weapon set', () => {
  const base = request().build;
  const initial = request(
    {},
    {
      gear: Object.fromEntries(
        Object.keys(base.gear).map((slot) => [slot, slot.includes('Weapon') ? 'Celestial' : "Berserker's"])
      ),
      weapons: ['Axe', 'Axe'],
      alternateWeapons: ['Axe', 'Axe'],
      alternateWeaponPrefixes: ["Berserker's", "Berserker's"],
      startingWeaponSet: 1,
      rune: '',
      food: '',
      utility: '',
      infusions: []
    }
  );
  const app = { patch: adapter.profession.resolvePatch(initial.patch), build: initial.build, attributeWeaponSet: 2 };
  app.attributeData = adapter
    .createBuildContext({
      build: app.build,
      transitionDelays: normalizeTransitionDelays(app.simulationSettings?.transitionDelays),
      patch: adapter.profession.resolvePatch({ id: app.patch.id ?? 'current' })
    })
    .attributes(app.attributeWeaponSet === 2 ? 2 : 1);
  const minVitality = app.attributeData.attributes.Vitality.final + 1;
  app.attributeWeaponSet = 1;
  app.attributeData = adapter
    .createBuildContext({
      build: app.build,
      transitionDelays: normalizeTransitionDelays(app.simulationSettings?.transitionDelays),
      patch: adapter.profession.resolvePatch({ id: app.patch.id ?? 'current' })
    })
    .attributes(app.attributeWeaponSet === 2 ? 2 : 1);
  assert.ok(app.attributeData.attributes.Vitality.final >= minVitality);
  const captured = { ...initial, selections: { minVitality } };
  assert.equal(createOptimizerEvaluator(createOptimizerSpace(captured, adapter), adapter).score(captured.build), null);
  const allowed = { ...captured, build: { ...captured.build, alternateWeaponPrefixes: ['Celestial', 'Celestial'] } };
  assert.notEqual(createOptimizerEvaluator(createOptimizerSpace(allowed, adapter), adapter).score(allowed.build), null);
});

// Forced prefixes can be outside the shared pool and must survive grouping and fast-search refinement.
test('forced slots constrain ordinary, exact, and fast candidates including alternate weapons', () => {
  const overrides = { weapons: ['Axe', 'Axe'], alternateWeapons: ['Axe', 'Axe'] };
  const captured = request(
    {
      prefixes: ["Berserker's", "Assassin's"],
      forcedSlots: { Helm: 'Celestial', Weapon1: "Viper's", AlternateWeapon1: 'Celestial' },
      locks: optimizerSlots(request({}, overrides).build, adapter).filter(
        (slot) => !['Helm', 'Weapon1', 'AlternateWeapon1', 'Shoulders'].includes(slot)
      )
    },
    overrides
  );
  const ordinary = createOptimizerSpace(captured, adapter);
  assert.equal(ordinary.rawCount, 2n);
  assert.ok(Object.isFrozen(captured.selections.forcedSlots));
  const check = (equipment) => {
    assert.equal(equipment.gear.Helm, 'Celestial');
    assert.equal(equipment.gear.Weapon1, "Viper's");
    assert.equal(equipment.alternateWeaponPrefixes[0], 'Celestial');
    assert.ok(captured.selections.prefixes.includes(equipment.gear.Shoulders));
  };

  for (let ordinal = 0n; ordinal < ordinary.rawCount; ordinal++) check(ordinaryEquipmentAt(ordinary, ordinal));
  for (const create of [createGroupedOptimizer, createFastOptimizer]) {
    const job = create(
      create === createFastOptimizer ? { ...captured, selections: { ...captured.selections, locks: [] } } : captured,
      adapter
    );
    const result = job.evaluateRange(0n, job.space.count);
    assert.ok(result.winners.length);
    for (const candidate of [...result.winners, ...Object.values(result.groups).flat()]) check(candidate.equipment);

    if (job.refine) {
      job.refine(result.winners);
      assert.ok(job.space.count > 0n);
      for (const candidate of job.evaluateRange(0n, job.space.count).winners) check(candidate.equipment);
    }
  }
});

test('forced slots reject malformed values, unavailable slots, and conflicting locks', () => {
  for (const forcedSlots of [
    null,
    [],
    'Helm',
    { Unknown: 'Celestial' },
    { Helm: '' },
    { Helm: ['Celestial'] },
    { Helm: 'Unknown' }
  ])
    assert.throws(() => request({ forcedSlots }), /Invalid forced slot/);
  assert.throws(
    () => request({ forcedSlots: { Weapon2: 'Celestial' } }, { weapons: ['Greatsword', ''] }),
    /Invalid forced slot/
  );
  assert.throws(
    () => request({ forcedSlots: { AlternateWeapon1: 'Celestial' } }, { alternateWeapons: ['', ''] }),
    /Invalid forced slot/
  );
  const current = request().build.gear.Helm;
  assert.doesNotThrow(() => request({ locks: ['Helm'], forcedSlots: { Helm: current } }));
  assert.throws(
    () => request({ locks: ['Helm'], forcedSlots: { Helm: current === 'Celestial' ? "Berserker's" : 'Celestial' } }),
    /conflicts/
  );
});

test('workers finish exact and fast searches when every candidate fails requirements', { timeout: 10000 }, async () => {
  for (const search of ['exact', 'fast']) {
    const captured = { ...request({ maxToughness: 0 }), search };
    const state = await new Promise((resolve, reject) => {
      const runner = new GearOptimizerRunner(
        {
          analysis: {
            state: {
              results: null,
              resultRevision: 0,
              simulationStatus: 'idle',
              simulationError: '',
              patchComparison: null,
              buildRevision: captured.revision
            }
          }
        },
        () => {
          if (runner.state.status === 'failed') reject(new Error(runner.state.error));

          if (runner.state.status === 'complete') resolve(runner.state);
        },
        () => new OptimizerTestWorker()
      );
      runner.run(captured);
    });
    assert.equal(state.simulations, 0n);
    assert.equal(state.completed, state.count);
    assert.equal(state.representedCombinationCount, 1n);
    assert.deepEqual(state.winners, []);
  }
});

// Stacking choices are alternatives; cross-set conflicts may reject candidates without failing the worker batch.
test(
  'workers compare stacking sigils and complete when some or all combinations conflict',
  { timeout: 10000 },
  async () => {
    const choices = ['Bursting', 'Bloodlust', 'Corruption', 'Cruelty'];
    for (const search of ['exact', 'fast']) {
      for (const scenario of [
        { first: choices, second: ['Force'], expected: 4n },
        { first: choices, second: ['Force', 'Bloodlust'], expected: 5n },
        { first: choices, second: ['Bloodlust'], expected: 1n },
        { first: choices.slice(1), second: ['Bloodlust'], expected: 0n }
      ]) {
        const captured = {
          ...request(
            {
              sigils: [
                [scenario.first, ['Agony']],
                [scenario.second, ['Accuracy']]
              ]
            },
            {
              weapons: ['Axe', 'Axe'],
              alternateWeapons: ['Axe', 'Axe'],
              rotation: adapter.toApplicationBuild({ rotation: ['Chop'] }).rotation
            }
          ),
          search
        };
        const state = await new Promise((resolve, reject) => {
          const runner = new GearOptimizerRunner(
            {
              analysis: {
                state: {
                  results: null,
                  resultRevision: 0,
                  simulationStatus: 'idle',
                  simulationError: '',
                  patchComparison: null,
                  buildRevision: captured.revision
                }
              }
            },
            () => {
              if (runner.state.status === 'failed') reject(new Error(runner.state.error));

              if (runner.state.status === 'complete') resolve(runner.state);
            },
            () => new OptimizerTestWorker(),
            2
          );
          runner.run(captured);
        });
        assert.equal(state.simulations, scenario.expected);
        assert.equal(state.completed, state.count);
        assert.equal(state.representedCombinationCount, state.rawCount);
        assert.deepEqual(
          state.winners.map(({ equipment, score }) => ({ equipment, score })),
          runOrdinaryOptimizer(captured, adapter).map(({ equipment, score }) => ({ equipment, score }))
        );
      }
    }
  }
);

test('mixed prefixes, locks outside candidates, independent sigils, and infusion endpoints', () => {
  const initial = request();
  const locks = optimizerSlots(initial.build, adapter).filter((slot) => !['Helm', 'Shoulders'].includes(slot));
  const captured = request({
    prefixes: ["Assassin's", "Berserker's", "Assassin's"],
    locks,
    infusionStats: ['Power', 'Precision'],
    infusionCount: 2,
    sigils: [
      [
        ['Force', 'Accuracy'],
        ['Accuracy', 'Force']
      ]
    ]
  });
  const space = createOptimizerSpace(captured, adapter);
  assert.equal(space.rawCount, 24n);
  const assignments = Array.from({ length: 24 }, (_, index) => ordinaryEquipmentAt(space, BigInt(index)));
  assert.equal(new Set(assignments.map((equipment) => JSON.stringify(equipment))).size, 24);
  assert.ok(assignments.some((equipment) => equipment.gear.Helm !== equipment.gear.Shoulders));
  assert.ok(
    assignments.every((equipment) => equipment.infusions.reduce((sum, infusion) => sum + infusion.count, 0) === 2)
  );
  assert.ok(
    assignments.some((equipment) => equipment.infusions.length === 1 && equipment.infusions[0].stat === 'Precision')
  );
  const locked = request({ prefixes: ["Viper's"], locks: optimizerSlots(initial.build, adapter) });
  assert.equal(ordinaryEquipmentAt(createOptimizerSpace(locked, adapter), 0n).gear.Helm, initial.build.gear.Helm);
});

test('two-handed and alternate-set prefixes use actual slots and explicit fallback values', () => {
  const captured = request(
    {},
    { weapons: ['Greatsword', ''], alternateWeapons: ['Axe', 'Axe'], alternateWeaponPrefixes: undefined }
  );
  const slots = optimizerSlots(captured.build, adapter);
  assert.ok(!slots.includes('Weapon2'));
  assert.ok(slots.includes('AlternateWeapon2'));
  assert.deepEqual(captured.build.alternateWeaponPrefixes, [captured.build.gear.Weapon1, captured.build.gear.Weapon2]);
});

// Exhaustive combinations of small input sets check that stat merging preserves both weapon sets, upgrade identities, and exact ties.
test('unique ordinals preserve independent weapon budgets, upgrades, and canonical representatives', () => {
  const initial = request({}, { weapons: ['Greatsword', ''], alternateWeapons: ['Axe', 'Axe'] });
  const captured = request(
    {
      prefixes: ["Berserker's", "Assassin's", "Viper's"],
      locks: optimizerSlots(initial.build, adapter).filter(
        (slot) => !['Helm', 'Weapon1', 'AlternateWeapon1', 'AlternateWeapon2'].includes(slot)
      ),
      food: ['', initial.build.food],
      sigils: [
        [
          ['Force', 'Accuracy'],
          ['Accuracy', 'Force']
        ]
      ],
      infusionStats: ['Power', 'Precision'],
      infusionCount: 2
    },
    initial.build
  );
  const ordinary = createOptimizerSpace(captured, adapter);
  const grouped = groupOptimizerSpace(ordinary, adapter);
  const expected = new Map();
  for (let i = 0n; i < ordinary.rawCount; i++) {
    const equipment = ordinaryEquipmentAt(ordinary, i);
    const key = optimizerEquivalenceKey(equipment, ordinary, adapter);
    const encoded = JSON.stringify(equipment);
    const previous = expected.get(key);
    expected.set(key, {
      representedCombinationCount: (previous?.representedCombinationCount || 0n) + 1n,
      encoded: previous && previous.encoded < encoded ? previous.encoded : encoded
    });
  }

  assert.equal(grouped.count, BigInt(expected.size));
  const actual = new Map();
  for (let i = 0n; i < grouped.count; i++) {
    const { equipment, representedCombinationCount } = groupedEquipmentAt(grouped, i);
    const key = optimizerEquivalenceKey(equipment, ordinary, adapter);
    assert.ok(!actual.has(key), 'every dispatched ordinal must have a distinct combat key');
    actual.set(key, { representedCombinationCount, encoded: JSON.stringify(equipment) });
  }

  assert.deepEqual(actual, expected);
});

test('only usable weapon sets contribute search dimensions and equivalence', async () => {
  const both = request({}, { weapons: ['Axe', 'Axe'], alternateWeapons: ['Greatsword', ''], startingWeaponSet: 2 });
  assert.deepEqual(optimizerWeaponSets(both.build, adapter), [0, 1]);
  assert.deepEqual(createOptimizerSpace(both, adapter).weaponSets, [0, 1]);
  assert.ok(optimizerSlots(both.build, adapter).includes('AlternateWeapon1'));
  const empty = request({}, { alternateWeapons: ['', ''] });
  assert.deepEqual(optimizerWeaponSets(empty.build, adapter), [0]);
  const single = createOptimizerSpace(empty, adapter);
  assert.deepEqual(single.weaponSets, [0]);
  const equipment = ordinaryEquipmentAt(single, 0n);
  const hidden = structuredClone(equipment);
  hidden.alternateWeaponPrefixes = ["Viper's", "Viper's"];
  hidden.weaponSigils[1] = ['Force', 'Impact'];
  assert.equal(optimizerEquivalenceKey(equipment, single, adapter), optimizerEquivalenceKey(hidden, single, adapter));

  const engineer = await loadProfessionAppAdapter('engineer');
  const build = engineer.toApplicationBuild(engineer.profession.createBuildDefaults());
  assert.ok(build.alternateWeapons[0]);
  assert.deepEqual(optimizerWeaponSets(build, engineer), [0]);
  assert.ok(!optimizerSlots(build, engineer).includes('AlternateWeapon1'));
  // A build starting on set 2 must keep its actual active equipment even when combat swapping is unavailable.
  build.startingWeaponSet = 2;
  assert.deepEqual(optimizerWeaponSets(build, engineer), [1]);
  assert.ok(optimizerSlots(build, engineer).includes('AlternateWeapon1'));
  assert.ok(!optimizerSlots(build, engineer).includes('Weapon1'));
  // Preparation can use either set even though subsequent combat swaps are restricted.
  build.rotation = [{ type: 'cast', skillId: -3 }, { type: 'combat-start' }];
  assert.deepEqual(optimizerWeaponSets(build, engineer), [0, 1]);
  build.rotation = [{ type: 'combat-start' }, { type: 'cast', skillId: -3 }];
  assert.deepEqual(optimizerWeaponSets(build, engineer), [1]);
  const bladesworn = request(
    {},
    {
      specializations: [...both.build.specializations.slice(0, 2), { name: 'Bladesworn', traits: '1-1-1' }],
      selectedSkillIds: { Heal: 14389, Utility1: 14404, Utility2: 14410, Utility3: 14354, Elite: 14355 },
      startingWeaponSet: 2
    }
  );
  assert.deepEqual(optimizerWeaponSets(bladesworn.build, adapter), [1]);
  assert.deepEqual(createOptimizerSpace(bladesworn, adapter).weaponSets, [1]);
});

test('a rotation swapping to a valid second set retains its independent equipment and damage', () => {
  const initial = request({}, { weapons: ['Axe', 'Axe'], alternateWeapons: ['Axe', 'Axe'] });
  const captured = request(
    {
      prefixes: ["Berserker's", "Viper's"],
      locks: optimizerSlots(initial.build, adapter).filter((slot) => slot !== 'AlternateWeapon1')
    },
    { ...initial.build, rotation: adapter.toApplicationBuild({ rotation: ['Chop', 'Swap Weapons', 'Chop'] }).rotation }
  );
  const job = createGroupedOptimizer(captured, adapter);
  const result = job.evaluateRange(0n, job.space.count);
  assert.equal(result.winners.length, 2);
  assert.notEqual(result.winners[0].score.dps, result.winners[1].score.dps);
  for (const candidate of result.winners) {
    assert.equal(candidate.equipment.gear.Weapon1, captured.build.gear.Weapon1);
    const detailed = job.evaluator.evaluate(candidate.equipment);
    assert.equal(detailed.planningState.activeWeaponSet, 2);
    assert.deepEqual(candidate.score, optimizerScore(detailed));
  }
});

// Compare every assignment in the small input set, including duplicates, against the merged result's detailed score.
test('gear, rune and infusion totals merge with exact score and representative parity', () => {
  const initial = request();
  for (const selections of [
    { rune: ['Berserker', 'Elementalist'], infusionStats: ['Power', 'Condition Damage'], infusionCount: 15 },
    {
      prefixes: ["Berserker's", "Assassin's"],
      locks: optimizerSlots(initial.build, adapter).filter((slot) => slot !== 'Chest'),
      infusionStats: ['Power', 'Precision'],
      infusionCount: 8
    }
  ]) {
    const captured = request(selections, {
      rotation: adapter.toApplicationBuild({ rotation: ['Chop'] }).rotation,
      weapons: ['Axe', 'Axe'],
      utility: 'Superior Sharpening Stone'
    });
    const job = createGroupedOptimizer(captured, adapter);
    const expected = new Map();
    for (let i = 0n; i < job.space.ordinary.rawCount; i++) {
      const equipment = ordinaryEquipmentAt(job.space.ordinary, i);
      const key = optimizerEquivalenceKey(equipment, job.space.ordinary, adapter);
      const score = optimizerScore(job.evaluator.evaluate(equipment));
      const prior = expected.get(key);

      if (prior) assert.deepEqual(score, prior.score);

      expected.set(key, {
        key,
        score,
        equipment: prior && JSON.stringify(prior.equipment) < JSON.stringify(equipment) ? prior.equipment : equipment,
        representedCombinationCount: String(BigInt(prior?.representedCombinationCount || '0') + 1n)
      });
    }

    assert.equal(job.space.count, job.space.ordinary.rawCount - 1n);
    const result = job.evaluateRange(0n, job.space.count);
    assert.equal(result.representedCombinationCount, job.space.ordinary.rawCount.toString());
    assert.deepEqual(result.winners, [...expected.values()].sort(compareOptimizerCandidates).slice(0, captured.limit));
  }
});

test('equal rune primaries do not erase differing duration bonuses', () => {
  const captured = request({ rune: ['Fire', 'Strength'] });
  const job = createGroupedOptimizer(captured, adapter);
  assert.equal(job.space.count, 2n);
  const first = groupedEquipmentAt(job.space, 0n).equipment;
  const second = groupedEquipmentAt(job.space, 1n).equipment;
  assert.notEqual(
    optimizerEquivalenceKey(first, job.space.ordinary, adapter),
    optimizerEquivalenceKey(second, job.space.ordinary, adapter)
  );
});

test('reject invalid inputs without reducing search; preserve count precision and zero infusions', () => {
  assert.throws(() => request({ prefixes: ['Unknown'] }), /Unknown/);
  assert.throws(() => request({ food: ['Unknown'], locks: ['food'] }), /Unknown/);
  assert.throws(() => request({ infusionCount: 1.5 }), /integer/);
  assert.throws(() => request({ sigils: [[['Force'], ['Force']]] }), /legal pair/);
  assert.throws(() => request({ sigils: [[], [['Force']]] }, { alternateWeapons: ['', ''] }), /not available/);
  assert.equal(optimizerCardinality([3n ** 40n, 19n]), 230995643722081647219n);
  const space = createOptimizerSpace(request({ infusionCount: 0, infusionStats: ['Power', 'Precision'] }), adapter);
  assert.equal(space.rawCount, 1n);
  assert.deepEqual(ordinaryEquipmentAt(space, 0n).infusions, []);
  assert.throws(() => optimizerScore({ dps: NaN }), /non-finite/);
});

// Detailed baseline and verification must preserve skipped-cast warnings just like candidate scoring.
test('optimizer scores skipped rotation skills without suppressing warnings', () => {
  const captured = request(
    {},
    { rotation: adapter.toApplicationBuild({ rotation: ['Chop', 'Chop'] }).rotation, weapons: ['Greatsword', ''] }
  );
  const result = createOptimizerEvaluator(createOptimizerSpace(captured, adapter), adapter).evaluate(captured.build);
  assert.ok(result.steps.some((step) => step.invalid));
  assert.ok(result.warnings.length > 0);
  assert.deepEqual(optimizerScore(result).warnings, result.warnings);
  assert.deepEqual(
    optimizerScore(result),
    optimizerScore(createOptimizerEvaluator(createOptimizerSpace(captured, adapter), adapter).score(captured.build))
  );
  const valid = request({}, { rotation: [], weapons: ['Greatsword', ''] });
  const detailed = createOptimizerEvaluator(createOptimizerSpace(valid, adapter), adapter).evaluate(valid.build);
  const warnings = [{ message: 'A non-blocking simulation warning.', at: 1 }];
  assert.deepEqual(optimizerScore({ ...detailed, warnings }).warnings, warnings);
});

// Resource failures and their dependent shroud casts must not prevent either search from reaching verification.
test('life-force warnings survive optimizer baseline, search, and detailed verification', async () => {
  const necromancer = await loadProfessionAppAdapter('necromancer');
  const { DEATH_SHROUD, LIFE_BLAST, END_DEATH_SHROUD, GRASPING_DEAD, DESERT_SHROUD } = NECROMANCER_SKILL_IDS;
  for (const [specialization, rotation] of [
    ['Death Magic', [DEATH_SHROUD, LIFE_BLAST, END_DEATH_SHROUD, GRASPING_DEAD]],
    ['Scourge', [DESERT_SHROUD, GRASPING_DEAD]]
  ]) {
    const build = necromancer.toApplicationBuild({
      ...necromancer.profession.createBuildDefaults(),
      initialResource: 0,
      specializations: [
        { name: 'Curses', traits: '1-1-1' },
        { name: 'Spite', traits: '1-1-1' },
        { name: specialization, traits: '1-1-1' }
      ],
      rotation: rotation.map((skillId) => ({ type: 'cast', skillId }))
    });
    const captured = captureGearOptimizerRequest(
      {
        contentId: necromancer.id,
        adapter: necromancer,
        build,
        analysis: {
          state: {
            results: null,
            resultRevision: 0,
            simulationStatus: 'idle',
            simulationError: '',
            patchComparison: null,
            buildRevision: 0
          }
        },
        patch: necromancer.profession.resolvePatch({ id: 'current' })
      },
      { food: ['', build.food] }
    );
    for (const createOptimizer of [createGroupedOptimizer, createFastOptimizer]) {
      const job = createOptimizer(captured, necromancer);
      const baseline = optimizerScore(job.evaluator.evaluate(build));
      assert.ok(baseline.warnings.some(({ message }) => /life.?force/i.test(message)));
      assert.ok(baseline.totalDamage > 0);
      const result = job.evaluateRange(0n, job.space.count);
      assert.ok(result.winners.length > 0);
      assert.ok(result.warnings.length > 0);
      // Every range owns warning counts, including repeated ranges and the next dispatched candidate.
      assert.ok(job.space.count >= 2n);
      const firstChunk = job.evaluateRange(0n, 1n);
      assert.ok(firstChunk.warnings.length > 0);
      assert.deepEqual(job.evaluateRange(0n, 1n).warnings, firstChunk.warnings);
      const secondChunk = job.evaluateRange(1n, 2n);
      assert.deepEqual(secondChunk.warnings, firstChunk.warnings);
      const totals = new Map();
      for (const [warning, count] of [...firstChunk.warnings, ...secondChunk.warnings])
        totals.set(warning, (totals.get(warning) || 0) + count);
      assert.deepEqual(new Map(result.warnings), totals);
      for (const candidate of result.winners) {
        const detailed = optimizerScore(job.evaluator.evaluate(candidate.equipment));
        verifyOptimizerScore(candidate.score, detailed);
        assert.deepEqual(candidate.score.warnings, detailed.warnings);
        assert.ok(detailed.warnings.some(({ message }) => /life.?force/i.test(message)));
      }
    }
  }
});

test('ordinary evaluator preserves deterministic configuration and isolates consecutive builds', () => {
  const captured = request(
    {},
    { rotation: adapter.toApplicationBuild({ rotation: ['Chop'] }).rotation, weapons: ['Axe', 'Axe'] }
  );
  const space = createOptimizerSpace(captured, adapter);
  const evaluator = createOptimizerEvaluator(space, adapter);
  const equipment = ordinaryEquipmentAt(space, 0n);
  const original = optimizerScore(evaluator.evaluate(equipment));
  const other = structuredClone(equipment);
  other.gear.Helm = "Viper's";
  evaluator.evaluate(other);
  assert.deepEqual(optimizerScore(evaluator.evaluate(equipment)), original);
  assert.equal(runOrdinaryOptimizer(captured, adapter)[0].score.dps, original.dps);
  assert.ok(original.totalDamage > 0);
});
