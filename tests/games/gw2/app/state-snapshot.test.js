import assert from 'node:assert/strict';
import test from 'node:test';

import { criticalChanceTooltip, rotationStateSnapshot } from '#gw2/app/rotation/state-snapshot/model.js';
import { withPatchPreview } from '#gw2/integrations/patches/authoring/profession.js';
import { baseAttributeInputs } from '#gw2/platform/attributes/inputs.js';
import { ELEMENTALIST_TRAIT_IDS as TRAIT } from '#gw2/professions/elementalist/data/ids.js';
import { elementalistProfession } from '#gw2/professions/elementalist/profession.js';
import { ENGINEER_SKILL_IDS, ENGINEER_TRAIT_IDS } from '#gw2/professions/engineer/data/ids.js';
import { engineerProfession } from '#gw2/professions/engineer/profession.js';
import { MESMER_TRAIT_IDS as MESMER_TRAIT } from '#gw2/professions/mesmer/data/ids.js';
import { mesmerProfession } from '#gw2/professions/mesmer/profession.js';
import { thiefProfession } from '#gw2/professions/thief/profession.js';
import { cursorPreviewCapture } from '#tests/helpers/cursor-preview.js';
import { effectFields, effectPlanningState } from '#tests/helpers/effect-report.js';
import { runEngineer } from '#tests/helpers/engineer-simulation.js';
import { runMesmer } from '#tests/helpers/mesmer-simulation.js';
import { runThief } from '#tests/helpers/thief-simulation.js';

// Template rendering needs the selected catalog both before simulation and when replaying aura stacks.
test('Catalyst snapshots use the active balance catalog before and after simulation', () => {
  const patched = withPatchPreview(elementalistProfession, {
    id: 'snapshot-test',
    label: 'Snapshot test',
    professions: {
      elementalist: {
        balanceProfiles: { [TRAIT.EMPOWERING_AURAS]: { fields: { maximumStacks: 2 } } }
      }
    }
  });
  const app = {
    build: { rotation: [] },
    profession: patched,
    patch: patched.resolvePatch({ id: 'snapshot-test' }),
    activeCatalog: patched.resolveProfession({ specialization: 'Catalyst', patchId: 'snapshot-test' }).catalog,
    adapter: { eliteSpecialization: () => 'Catalyst' },
    analysis: {
      capture: cursorPreviewCapture([
        { type: 'wait', durationMs: 1 },
        { type: 'wait', durationMs: 1 }
      ]),
      state: {
        buildRevision: 0,
        resultRevision: 0,
        simulationStatus: 'idle',
        simulationError: '',
        patchComparison: null,
        results: null
      }
    }
  };
  assert.ok(!rotationStateSnapshot(app).items.some((item) => item.id === 'catalyst-empowering-auras'));
  app.analysis.state.results = {
    planningState: { effects: [], atSeconds: 1 },
    ...effectFields(
      [
        {
          type: 'buff',
          kind: 'empowering auras',
          at: 0,
          duration: 5,
          stacks: 3,
          resolvedAudience: {
            includesSelf: true,
            includesSummons: false,
            companionIds: [],
            alliedPlayerCount: 0,
            recipientCount: 1
          }
        }
      ],
      1,
      { policies: [{ kind: 'empowering auras', maximumStacks: 2 }] }
    )
  };
  app.analysis.state.results.planningState = effectPlanningState(app.analysis.state.results, 1);
  const aura = rotationStateSnapshot(app).items.find((item) => item.id === 'catalyst-empowering-auras');
  assert.equal(aura.value, '2/2 · 4.0s');
});

test('critical chance tooltips list contributors and cap behavior', () => {
  const event = {
    type: 'damage',
    at: 1,
    actorType: 'player',
    criticalChance: 1,
    criticalChanceBeforeCap: 1.0371,
    criticalChanceContributors: [
      { id: 'precision', label: 'Precision', amount: 0.4371 },
      { id: 'fury', label: 'Fury', amount: 0.25 },
      {
        id: 'necromancer.death-perception-critical-chance',
        label: 'Death Perception',
        amount: 0.15
      },
      {
        id: 'necromancer.target-the-weak-critical-chance',
        label: 'Target the Weak',
        amount: 0.2
      }
    ]
  };

  assert.equal(
    criticalChanceTooltip(event, 'Critical strike chance'),
    [
      'Critical strike chance',
      'Precision: 43.71%',
      'Fury: +25%',
      'Death Perception: +15%',
      'Target the Weak: +20%',
      'Before cap: 103.71%',
      'Final: 100%'
    ].join('\n')
  );
});

// Cursor snapshots must use only buffs already granted, including refreshes and elapsed precast windows.
test('active state shows one countdown per active relic and ignores future, expired, and untimed procs', () => {
  const proc = (skill, start, expiresAt, type = 'relic_proc') => ({ skill, start, expiresAt, type });
  const app = {
    patch: withPatchPreview(mesmerProfession, null).resolvePatch(),
    build: { relic: 'Claw', rotation: ['a', 'b'] },
    analysis: {
      capture: cursorPreviewCapture([
        { type: 'wait', durationMs: 1 },
        { type: 'wait', durationMs: 1 }
      ]),
      state: {
        buildRevision: 0,
        resultRevision: 0,
        simulationStatus: 'idle',
        simulationError: '',
        patchComparison: null,
        results: {
          rotationEndTime: 15,
          observationEndTime: 15,
          combatEndTime: 15,
          planningState: { effects: [], atSeconds: 15 },
          procSteps: [
            proc('Relic of the Claw', 8000, 16000),
            proc('Relic of the Claw', 0, 8000),
            proc('Relic of the Claw', 2000, 10000),
            proc('Relic of the Director', -2000, 4000),
            proc('Relic of Akeem', 1000),
            proc('Sigil of Test', 0, 10000, 'sigil_proc')
          ]
        }
      }
    },
    adapter: {
      eliteSpecialization: () => 'Core',
      calculateCursorPreview: () => ({ ...app.analysis.state.results, planningState: { effects: [], atSeconds: 3 } })
    },
    profession: {
      ui: { rotationStateSnapshot: () => [] }
    },
    rotationInsertionIndex: 1
  };
  const snapshot = rotationStateSnapshot(app);
  assert.equal(snapshot.atInsertion, true);
  assert.deepEqual(
    snapshot.items.map(({ label, value }) => [label, value]),
    [
      ['Relic of the Director', '1.0s'],
      ['Relic of the Claw', '7.0s']
    ]
  );
  app.rotationInsertionIndex = null;
  assert.equal(rotationStateSnapshot(app).items[0].value, '1.0s');
  app.analysis.state.results.planningState.atSeconds = 16;
  app.analysis.state.results.rotationEndTime = 16;
  assert.deepEqual(rotationStateSnapshot(app).items, []);
  app.analysis.state.results = null;
  assert.deepEqual(rotationStateSnapshot(app).items, []);
});

// Consumption must supersede prior grants at the cursor, including simultaneous and unordered records.
test('Bloodstone active state clears consumed Volatility during Fervor and starts a fresh pool afterward', () => {
  for (const expiresAt of [undefined, 3000]) {
    const volatility = (start, stacks, deadline) => ({
      type: 'relic_proc',
      skill: 'Bloodstone Volatility',
      start,
      expiresAt: deadline,
      effectState: { stacks, maximumStacks: 4 }
    });
    const app = {
      patch: withPatchPreview(mesmerProfession, null).resolvePatch(),
      build: { rotation: ['a', 'b'] },
      analysis: {
        capture: cursorPreviewCapture([
          { type: 'wait', durationMs: 1 },
          { type: 'wait', durationMs: 1 }
        ]),
        state: {
          buildRevision: 0,
          resultRevision: 0,
          simulationStatus: 'idle',
          simulationError: '',
          patchComparison: null,
          results: {
            planningState: { effects: [], atSeconds: 3 },
            procSteps: [
              volatility(11000, 1, 21000),
              volatility(3000, 3, 13000),
              volatility(3000, 0, expiresAt),
              volatility(1000, 2, 11000),
              { type: 'relic_proc', skill: 'Relic of Bloodstone', start: 3000, expiresAt: 11000 }
            ]
          }
        }
      },
      profession: { ui: { rotationStateSnapshot: () => [] } },
      adapter: {
        eliteSpecialization: () => 'Core',
        calculateCursorPreview: () => ({ ...app.analysis.state.results, planningState: { effects: [], atSeconds: 2 } })
      },
      rotationInsertionIndex: 1
    };
    assert.equal(rotationStateSnapshot(app).items[0].value, '2/4 stacks');
    app.rotationInsertionIndex = null;
    for (const atSeconds of [3, 5, 10.999]) {
      app.analysis.state.results.planningState.atSeconds = atSeconds;
      assert.deepEqual(
        rotationStateSnapshot(app).items.map(({ label }) => label),
        ['Relic of Bloodstone']
      );
    }

    app.analysis.state.results.planningState.atSeconds = 11;
    assert.equal(rotationStateSnapshot(app).items[0].value, '1/4 stacks');
    app.analysis.state.results.planningState.atSeconds = 21;
    assert.deepEqual(rotationStateSnapshot(app).items, []);
  }
});

test('Deadeye cantrip relic windows reach the shared active-state display and expire', () => {
  for (const waitMs of [0, 8000]) {
    const result = runThief(['Shadow Gust', { type: 'wait', durationMs: waitMs }], {
      specialization: 'Deadeye',
      relic: 'Deadeye',
      selectedSkillIds: [46335],
      primaryWeapon: 'Rifle',
      secondaryWeapon: ''
    });
    assert.deepEqual(result.warnings, []);
    const { items } = rotationStateSnapshot({
      patch: withPatchPreview(thiefProfession, null).resolvePatch(),
      build: { relic: 'Deadeye', rotation: ['Shadow Gust', '__wait'] },
      analysis: {
        capture: cursorPreviewCapture([
          { type: 'wait', durationMs: 1 },
          { type: 'wait', durationMs: 1 }
        ]),
        state: {
          buildRevision: 0,
          resultRevision: 0,
          simulationStatus: 'idle',
          simulationError: '',
          patchComparison: null,
          results: result
        }
      },
      profession: withPatchPreview(thiefProfession, null),
      adapter: { eliteSpecialization: () => 'Deadeye' }
    });
    assert.equal(items.find((item) => item.id === 'relic:Relic of the Deadeye')?.value, waitMs ? undefined : '8.0s');
  }
});

// Stack snapshots follow cursor history and reset after expiry, independently of proc array order.
test('Aristocracy shows current stacks with the remaining duration in its tooltip', () => {
  const proc = (start, stacks) => ({
    type: 'relic_proc',
    skill: 'Relic of Aristocracy',
    start,
    expiresAt: start + 8000,
    detail: `${stacks}/5 stacks`,
    effectState: { stacks, maximumStacks: 5 }
  });
  const app = {
    patch: withPatchPreview(mesmerProfession, null).resolvePatch(),
    build: { rotation: ['a', 'b'] },
    analysis: {
      capture: cursorPreviewCapture([
        { type: 'wait', durationMs: 1 },
        { type: 'wait', durationMs: 1 }
      ]),
      state: {
        buildRevision: 0,
        resultRevision: 0,
        simulationStatus: 'idle',
        simulationError: '',
        patchComparison: null,
        results: {
          planningState: { effects: [], atSeconds: 11 },
          procSteps: [proc(2000, 3), proc(11000, 1), proc(0, 1), proc(1000, 2)]
        }
      }
    },
    profession: {
      ui: { rotationStateSnapshot: () => [] }
    },
    adapter: {
      eliteSpecialization: () => 'Core',
      calculateCursorPreview: () => ({ ...app.analysis.state.results, planningState: { effects: [], atSeconds: 1.5 } })
    },
    rotationInsertionIndex: 1
  };
  const item = rotationStateSnapshot(app).items[0];
  assert.equal(item.value, '2/5 stacks');
  assert.equal(item.title, 'Relic of Aristocracy: 2/5 stacks, 7.5s remaining');
  app.rotationInsertionIndex = null;
  app.analysis.state.results.planningState.atSeconds = 2.5;
  assert.equal(rotationStateSnapshot(app).items[0].value, '3/5 stacks');
  app.analysis.state.results.planningState.atSeconds = 10;
  assert.deepEqual(rotationStateSnapshot(app).items, []);
  app.analysis.state.results.planningState.atSeconds = 11;
  assert.equal(rotationStateSnapshot(app).items[0].value, '1/5 stacks');
});

// Conversion countdowns follow the actual scheduled grants, including separate entities, repeats, and cursor history.
test('Chronomancer active state shows only pending conversions from phantasms already summoned', () => {
  const result = runMesmer(
    ['Phantasmal Warlock', { type: 'wait', durationMs: 12000 }],
    {
      specialization: 'Chronomancer',
      selectedTraitIds: [MESMER_TRAIT.CHRONOPHANTASMA],
      primaryWeapon: 'Staff',
      initialResource: 0
    },
    { profession: mesmerProfession }
  );
  const summon = result.events.find((event) => event.type === 'mesmer.phantasm-summoned');
  const conversions = result.events.filter(
    (event) => event.type === 'resource' && event.reason === 'Phantasmal Warlock phantasm conversion'
  );
  assert.deepEqual(
    summon.conversionTimes,
    conversions.map((event) => event.at)
  );
  const snapshot = (at) =>
    rotationStateSnapshot({
      patch: withPatchPreview(mesmerProfession, null).resolvePatch(),
      build: { rotation: ['Phantasmal Warlock', '__wait'] },
      analysis: {
        capture: cursorPreviewCapture([
          { type: 'wait', durationMs: 1 },
          { type: 'wait', durationMs: 1 }
        ]),
        state: {
          buildRevision: 0,
          resultRevision: 0,
          simulationStatus: 'idle',
          simulationError: '',
          patchComparison: null,
          results: result
        }
      },
      profession: withPatchPreview(mesmerProfession, null),
      rotationInsertionIndex: 1,
      adapter: {
        eliteSpecialization: () => 'Chronomancer',
        calculateCursorPreview: () => ({
          ...result,
          planningState: { effects: [], ...effectPlanningState(result, at), profession: {} }
        })
      }
    }).items.filter((item) => item.id.startsWith('chronomancer-phantasm:'));

  assert.deepEqual(snapshot(summon.at - 0.1), []);
  const [pending] = snapshot(summon.at);
  assert.equal(pending.label, 'Phantasmal Warlock → clone');
  assert.equal(pending.value, conversions.map((event) => `${(event.at - summon.at).toFixed(3)}s`).join(', '));
  const between = (conversions[0].at + conversions[1].at) / 2;
  assert.equal(snapshot(between)[0].value, `${(conversions[1].at - between).toFixed(3)}s`);
  assert.deepEqual(snapshot(conversions[1].at + 0.1), []);
});

test('Amalgam shows only strains granted through the selected rotation step', () => {
  const cleanse = ENGINEER_SKILL_IDS.DEFENSIVE_PROTOCOL_CLEANSE;
  const protect = ENGINEER_SKILL_IDS.DEFENSIVE_PROTOCOL_PROTECT;
  const rotation = [{ type: 'wait', durationMs: 1000 }, cleanse, protect];
  const config = {
    specialization: 'Amalgam',
    selectedMorphSkillIds: [cleanse, protect, ENGINEER_SKILL_IDS.OFFENSIVE_PROTOCOL_DEMOLISH],
    selectedTraitIds: [ENGINEER_TRAIT_IDS.SILVER_LINING],
    attributeInputs: baseAttributeInputs({ concentration: 750 })
  };
  const simulate = (commands) =>
    runEngineer(commands, config, {
      initialize(runtime) {
        // Other sources can grant both boons before either protocol grants its strain.
        for (const kind of ['alacrity', 'resistance'])
          runtime.effects.emit({
            kind: 'packet',
            event: {
              type: 'buff',
              kind,
              at: 0,
              duration: 30,
              stacks: 1,
              source: 'test',
              sourceId: 'other-source',
              actorType: 'player'
            }
          });
      }
    });
  const result = simulate(rotation);
  assert.deepEqual(result.warnings, []);
  const app = {
    analysis: {
      state: { results: result },
      capture: cursorPreviewCapture(rotation, config)
    },
    patch: withPatchPreview(engineerProfession).resolvePatch(),
    build: { rotation },
    profession: engineerProfession,
    adapter: { eliteSpecialization: () => 'Amalgam', calculateCursorPreview: ({ rotation }) => simulate(rotation) }
  };
  const at = (index) => {
    app.rotationInsertionIndex = index;
    const { items, timeMs } = rotationStateSnapshot(app);
    return { strains: items.find((item) => item.id === 'amalgam-active-strains')?.value, timeMs };
  };

  const beforeCleanse = at(1);
  const afterCleanse = at(2);
  assert.equal(beforeCleanse.timeMs, afterCleanse.timeMs);
  assert.equal(beforeCleanse.strains, undefined);
  const alacrity = result.events.find((event) => event.sourceId === 'engineer.replicating-strain');
  assert.equal(afterCleanse.strains, `Replicating ${alacrity.duration.toFixed(1)}s`);
  const resistance = result.events.find((event) => event.sourceId === 'engineer.resiliant-strain');
  assert.ok(at(3).strains.includes(`Resiliant ${resistance.duration.toFixed(1)}s`));
});
