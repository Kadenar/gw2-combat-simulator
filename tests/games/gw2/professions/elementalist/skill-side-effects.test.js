import assert from 'node:assert/strict';
import test from 'node:test';

import { gw2Time } from '#gw2/platform/combat/clock.js';
import { ELEMENTALIST_SKILL_IDS as ID } from '#gw2/professions/elementalist/data/ids.js';
import { elementalistProfession } from '#gw2/professions/elementalist/profession.js';
import { withSkill } from '#tests/helpers/catalog-overrides.js';
import { runElementalist } from '#tests/helpers/elementalist-simulation.js';
import { observedRuntime } from '#tests/helpers/observed-runtime.js';

// Live skill fields remain the one amount source; eligibility is commitment, and the shared pool still caps rewards.
test('Elementalist endurance declarations retain patched amounts and committed-cast eligibility', () => {
  const skillId = ID.HARES_AGILITY;
  for (const [mode, amount, initial] of [
    ['full', 23, 0],
    ['committed', 23, 0],
    ['cancelled', 23, 0],
    ['full', 23, 95],
    ['full', 0, 0]
  ]) {
    const profession = {
      ...elementalistProfession,
      runtimeFor(config) {
        const native = elementalistProfession.runtimeFor(config);
        // A synthetic interruptible reward isolates the commit contract without asserting production animation values.
        return {
          ...native,
          catalog: withSkill(native.catalog, skillId, {
            castTimeMs: 1000,
            interruptCommitMs: 200,
            resourceGain: amount
          })
        };
      }
    };
    const result = runElementalist(
      [{ type: 'cast', skillId, ...(mode === 'full' ? {} : { interruptAfterMs: mode === 'committed' ? 400 : 100 }) }],
      {
        specialization: 'Evoker',
        primaryWeapon: 'Dagger',
        selectedTraitIds: [],
        initialEndurance: initial,
        selectedSkillIds: [skillId]
      },
      { profession }
    );
    assert.deepEqual(result.warnings, []);
    const runtime = observedRuntime(result);
    assert.equal(
      runtime.profession.core.endurance.value,
      Math.min(100, initial + runtime.time * 5 + (mode === 'cancelled' ? 0 : amount))
    );
  }
});

// Build a minimal meditation with selected live tuning, keeping all registered familiar and completion owners.
function fox({ might = 0, element = 'Fire', command = {}, skill = {}, timeline = [] } = {}) {
  const profession = {
    ...elementalistProfession,
    runtimeFor(config) {
      const native = elementalistProfession.runtimeFor(config);
      return {
        ...native,
        catalog: withSkill(native.catalog, ID.FOXS_FURY, skill)
      };
    }
  };
  return runElementalist(
    [
      { type: 'cast', skillId: ID.FOXS_FURY, ...command },
      { type: 'wait', durationMs: 2000 }
    ],
    {
      specialization: 'Evoker',
      evokerElement: element,
      selectedTraitIds: [],
      selectedSkillIds: [76711],
      boons: { might }
    },
    { profession, timeline }
  );
}

const foxPackets = (result) =>
  result.resolvedEvents.filter(
    (event) => event.skillId === ID.FOXS_FURY && ['damage', 'condition'].includes(event.type)
  );

test("Fox's Fury selects one live Might tier and does not resample it at impact", () => {
  // Synthetic amounts distinguish tier selection without pinning the skill's balance values.
  const skill = {
    mightTierThreshold: 7,
    effects: [11, 22, 33].map((coefficient, index) => ({
      type: 'strike',
      name: `Fire Tier ${index + 1}`,
      coefficient,
      atMs: 560,
      timingAnchor: 'castStart',
      timingScale: 'cast'
    }))
  };
  for (const [might, coefficient] of [
    [6, 11],
    [7, 22],
    [13, 22],
    [14, 33]
  ]) {
    const result = fox({ might, skill });
    assert.deepEqual(result.warnings, []);
    assert.equal(foxPackets(result).find((event) => event.type === 'damage').coefficient, coefficient);
  }

  const snapshot = fox({
    skill,
    timeline: [
      {
        at: 0.1,
        run(runtime) {
          runtime.effects.emit({
            kind: 'packet',
            event: {
              type: 'buff',
              at: runtime.time,
              source: 'test',
              sourceId: 'test',
              actorType: 'player',
              kind: 'might',
              stacks: 25,
              duration: 10,
              audience: { recipients: 'self' }
            }
          });
        }
      }
    ]
  });
  assert.equal(foxPackets(snapshot).find((event) => event.type === 'damage').coefficient, 11);
});

test("Fox's Fury selects the familiar's strike variant independently of Burning", () => {
  // Distinct synthetic coefficients catch missing or duplicated strikes without fixing live balance values.
  const skill = {
    effects: [
      { type: 'strike', name: 'Tier 3', coefficient: 7 },
      { type: 'strike', name: 'Fire Tier 3', coefficient: 4 },
      { type: 'condition', name: 'Tier 3', condition: 'Burning', stacks: 2.5, duration: 7 }
    ]
  };
  const fire = fox({ might: 25, skill });
  const air = fox({ might: 25, element: 'Air', skill });
  assert.deepEqual(fire.warnings, []);
  assert.deepEqual(air.warnings, []);
  const strikes = (result) => foxPackets(result).filter((event) => event.type === 'damage');
  assert.deepEqual(
    strikes(fire).map((event) => event.coefficient),
    [4]
  );
  assert.deepEqual(
    strikes(air).map((event) => event.coefficient),
    [7]
  );
  assert.ok([...strikes(fire), ...strikes(air)].every((event) => event.damage > 0));
  const burning = (result) =>
    foxPackets(result)
      .filter((event) => event.type === 'condition')
      .map(({ stacks, duration }) => ({ stacks, duration }));
  assert.ok(burning(fire).length > 0);
  assert.deepEqual(burning(air), burning(fire));
});

test("Fox's Fury retains fractional Burning and independent component removal", () => {
  for (const removed of [null, 'strike', 'condition']) {
    const effects = [
      { type: 'strike', name: 'Fire Tier 3', coefficient: 4 },
      { type: 'condition', name: 'Tier 3', condition: 'Burning', stacks: 2.5, duration: 7 }
    ].filter((effect) => effect.type !== removed);
    // Replacing ordinary damage tiers leaves independently committed boon actions intact.
    const result = fox({
      might: 25,
      skill: {
        effects: effects.map((effect) => ({ ...effect, atMs: 560, timingAnchor: 'castStart', timingScale: 'cast' }))
      }
    });
    assert.deepEqual(result.warnings, []);
    const packets = foxPackets(result);
    const hit = packets.find((event) => event.type === 'damage');
    assert.equal(Boolean(hit), removed !== 'strike');

    if (hit) {
      assert.equal(hit.coefficient, 4);
      assert.equal(hit.weaponStrengthProfileId, 'nonweapon.unequipped');
      assert.equal(hit.activationId, result.steps[0].activationId);
    }

    const burning = packets.filter((event) => event.type === 'condition');
    assert.deepEqual(
      burning.map((event) => event.stacks),
      removed === 'condition' ? [] : [1, 1, 0.5]
    );
    assert.ok(burning.every((event) => event.duration === 7 && event.actorType === 'player'));
  }
});

test("Fox's Fury applies command delay and targeting to its selected packets", () => {
  const baseline = fox();
  const delayed = fox({ command: { impactDelayMs: 250 } });
  assert.deepEqual(delayed.warnings, []);
  const original = foxPackets(baseline),
    shifted = foxPackets(delayed);
  assert.equal(shifted.length, original.length);
  for (let index = 0; index < shifted.length; index++)
    assert.ok(shifted[index].at === gw2Time(original[index].at + 0.25));
  const completionBoons = (result) =>
    result.resolvedEvents
      .filter(
        (event) => event.type === 'buff' && event.skillId === ID.FOXS_FURY && event.at === result.steps[0].end / 1000
      )
      .map((event) => [event.kind, event.at, event.stacks]);
  assert.deepEqual(completionBoons(delayed), completionBoons(baseline));
  const missed = fox({ command: { offTarget: true } });
  assert.deepEqual(missed.warnings, []);
  assert.ok(foxPackets(missed).every((event) => event.offTarget === true && !(event.damage > 0)));
  assert.deepEqual(completionBoons(missed), completionBoons(baseline));
});
