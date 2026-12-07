import assert from 'node:assert/strict';
import test from 'node:test';

import { sharedBundleAvailability } from '#gw2/platform/equipment/rotation-grants.js';
import { planningState } from '#gw2/platform/results/planning-state.js';
import { runGw2Runtime } from '#gw2/platform/simulation/runtime.js';
import { loadProfession, professionOptions } from '#gw2/profession-registry.js';
import { ELEMENTALIST_TRAIT_IDS as TRAIT } from '#gw2/professions/elementalist/data/ids.js';
import { observedRuntime, observeGw2Runtime } from '#tests/helpers/observed-runtime.js';

// Deep snapshots retain Core/elite ownership, nested resource clocks and pending work; a shallow projection cannot prove purity.
function snapshot(runtime) {
  return structuredClone({
    profession: runtime.profession,
    flips: runtime.flips,
    cooldowns: [...runtime.cooldownController.cooldownSkillIds()].map((id) => [
      id,
      runtime.cooldownController.readyAt(id),
      runtime.cooldownController.rechargeFor(id)
    ]),
    ammo: [...runtime.cooldownController.ammoSkillIds()].map((id) => [id, runtime.cooldownController.readAmmo(id)]),
    inFlightSkillIds: [...runtime.castController.inFlightSkillIds()],
    history: runtime.history,
    steps: runtime.steps,
    queue: Object.fromEntries(Object.entries(runtime.queue).filter(([, value]) => typeof value !== 'function'))
  });
}

for (const { id } of professionOptions) {
  test(`${id}: every Core/elite availability composition is a pure planning query`, async () => {
    const family = await loadProfession(id);
    for (const module of family.nativeDefinition.modules) {
      const config = { specialization: module.id };
      const profession = family.runtimeFor(config);
      const candidates = profession.catalog.skills.filter((skill) => !skill.rotationInputExcluded);
      const result = observeGw2Runtime({ profession, config, rotation: [] });
      const runtime = observedRuntime(result);
      assert.deepEqual(
        Object.keys(result.planningState.availability).sort(),
        candidates.map((skill) => String(skill.id)).sort()
      );
      const sweep = () => {
        const before = snapshot(runtime);
        for (const skill of candidates) {
          const verdict = profession.availability(runtime.mechanics, skill, { type: 'cast', skillId: skill.id });
          assert.equal(typeof verdict.ready, 'boolean');

          if (!verdict.ready) {
            assert.equal(typeof verdict.code, 'string');
            assert.equal(typeof verdict.reason, 'string');
            assert.ok(verdict.retryAt === null || Number.isFinite(verdict.retryAt));
          }
        }

        assert.deepEqual(snapshot(runtime), before, `${id}/${module.id} at ${runtime.time}`);
      };

      sweep();

      // Follow-up queries cover visible-but-arming, ready, and exact-expiry boundaries without executing the queue.
      if (runtime.flips) {
        for (const skill of candidates) runtime.armFlip(skill.id, { availableAt: 1, expiresAt: 2 });
        for (const at of [0, 1, 2]) {
          runtime.time = at;
          sweep();
        }
      }

      // Actual entry casts exercise mode/resource paths beyond factory state, including Core-only compositions.
      const entries = candidates.filter(
        (skill) => skill.type === 'Profession' || skill.slot?.startsWith('Profession_')
      );
      for (const skill of entries) {
        let calls = 0;
        let owner;
        observeGw2Runtime({
          engineInitialize(runtime) {
            owner = runtime;
          },
          config,
          rotation: [{ type: 'cast', skillId: skill.id }],
          profession: {
            ...profession,
            availability(context, candidate, command) {
              const before = snapshot(owner);
              const verdict = profession.availability(context, candidate, command);
              assert.deepEqual(snapshot(owner), before, `${id}/${module.id}: ${candidate.name}`);
              calls++;
              return verdict;
            }
          }
        });
        assert.ok(
          calls >= candidates.filter((candidate) => sharedBundleAvailability(owner, candidate) === undefined).length
        );
      }
    }
  });
}

// Trait-selected queries must also be pure after actual pending strikes have elapsed.
test('Fresh Air planning capture leaves elapsed strike candidates and runtime stores untouched', async () => {
  const family = await loadProfession('elementalist');
  const config = {
    specialization: 'Core',
    primaryWeapon: 'Staff',
    startAttunement: 'Fire',
    selectedTraitIds: [TRAIT.FRESH_AIR]
  };
  const profession = family.runtimeFor(config);
  let observedElapsedCandidates = false;
  let owner;
  observeGw2Runtime({
    engineInitialize(runtime) {
      owner = runtime;
    },
    profession: {
      ...profession,
      availability(runtime, skill, command) {
        if (
          owner.rotationEndTime != null &&
          runtime.profession.core.freshAirCandidates.some((at) => at <= runtime.time)
        )
          observedElapsedCandidates = true;

        const before = snapshot(owner);
        const verdict = profession.availability(runtime, skill, command);
        assert.deepEqual(snapshot(owner), before, skill.name);
        return verdict;
      }
    },
    config,
    rotation: ['Fireball', { type: 'wait', durationMs: 2000 }]
  });
  assert.equal(observedElapsedCandidates, true);
});

test('planning verdicts and state are detached; score runs never capture candidates', async () => {
  const family = await loadProfession('warrior');
  const config = { specialization: 'Bladesworn' };
  const profession = family.runtimeFor(config);
  const runtime = observedRuntime(observeGw2Runtime({ profession, config, rotation: [] }));
  const verdict = { ready: false, code: 'fixture.denied', reason: 'Wait', retryAt: 2 };
  const observation = planningState(
    { ...runtime, catalog: profession.catalog },
    profession.projectPlanningState,
    () => verdict,
    []
  );
  const before = structuredClone(observation);
  verdict.reason = 'Changed';
  runtime.armFlip(123, { expiresAt: 2 });
  runtime.profession.specialization.state.gunsaberActive = true;
  runtime.cooldownController.setReadyAt(123, 99);
  assert.deepEqual(observation, before);
  let queries = 0;
  runGw2Runtime({
    profession: {
      ...profession,
      availability() {
        queries++;
        return { ready: true };
      }
    },
    config,
    rotation: [],
    output: 'score'
  });
  assert.equal(queries, 0);
});

// A stale cached recharge must not be refreshed by inspecting either identity of Beguiling Haze.
test('Conduit recharge queries leave the committed resource state untouched', async () => {
  const family = await loadProfession('revenant');
  const config = {
    specialization: 'Conduit',
    selectedLegends: ['LegendaryEntity', 'LegendaryAssassin'],
    startingLegend: 'LegendaryEntity',
    initialEnergy: 100
  };
  const profession = family.runtimeFor(config);
  const runtime = observedRuntime(observeGw2Runtime({ profession, config, rotation: [] }));
  Object.assign(runtime.profession.specialization.state, {
    beguilingHazeCharges: 0,
    beguilingHazeReadyAt: 0,
    beguilingHazeRecharge: { workAnchorAt: 0, work: 20 }
  });
  const before = snapshot(runtime);
  for (const skill of profession.catalog.skills.filter((skill) => skill.name === 'Beguiling Haze')) {
    const verdict = profession.availability(runtime.mechanics, skill, { type: 'cast', skillId: skill.id });
    assert.equal(verdict.ready, false);
    assert.equal(verdict.code, 'revenant.beguiling-haze-cooldown');
    assert.ok(verdict.retryAt > 0);
  }

  assert.deepEqual(snapshot(runtime), before);
});
