import assert from 'node:assert/strict';
import test from 'node:test';

import { RANGER_SKILL_IDS as ID, RANGER_TRAIT_IDS as TRAIT } from '#gw2/professions/ranger/data/ids.js';
import { withSkill } from '#tests/helpers/catalog-overrides.js';
import { cast, wait } from '#tests/helpers/commands.js';
import { observedRuntime } from '#tests/helpers/observed-runtime.js';
import { runRanger } from '#tests/helpers/ranger-simulation.js';

// Unleash can change while planting or after planting, before the delayed detonation.
test('Exploding Spores selects its boon from the unleash owner at planting', () => {
  for (const [initialUntamedState, transfer, before, after] of [
    ['Ranger', ID.UNLEASH_PET, 'might', 'protection'],
    ['Pet', ID.UNLEASH_RANGER, 'protection', 'might']
  ]) {
    for (const [offset, expected] of [
      [160, after],
      [400, before]
    ]) {
      const result = runRanger([ID.EXPLODING_SPORES, cast(transfer, { concurrentOffsetMs: offset }), wait(2000)], {
        specialization: 'Untamed',
        initialUntamedState
      });
      assert.deepEqual(result.warnings, []);
      const boons = result.resolvedEvents.filter(
        (event) => event.type === 'buff' && event.sourceId === ID.EXPLODING_SPORES
      );
      assert.deepEqual(
        boons.map((event) => event.kind),
        [expected]
      );
    }
  }
});

// Removing the selected boon leaves the hostile effects intact and cannot grant the other boon.
test('Exploding Spores respects boon removal without changing its attacks', () => {
  for (const unleashed of [true, false]) {
    for (const removed of [true, false]) {
      const kind = unleashed ? 'might' : 'protection';
      const result = runRanger(
        [ID.EXPLODING_SPORES, { type: 'wait', durationMs: 2000 }],
        { specialization: 'Untamed' },
        {
          initialize(runtime) {
            runtime.profession.specialization.state.rangerUnleashed = unleashed;
          },
          extend(native) {
            const skill = native.catalog.skillsById.get(ID.EXPLODING_SPORES);
            return {
              catalog: withSkill(native.catalog, ID.EXPLODING_SPORES, {
                effects: skill.effects.flatMap((effect) =>
                  effect.type === 'boon' && effect.boon.toLowerCase() === kind
                    ? removed
                      ? []
                      : [{ ...effect, duration: 7 }]
                    : [effect]
                )
              })
            };
          }
        }
      );
      assert.deepEqual(result.warnings, []);
      const events = result.events.filter((event) => event.skillId === ID.EXPLODING_SPORES);
      const boons = events.filter((event) => event.type === 'buff');
      assert.equal(boons.length, removed ? 0 : 1);

      if (!removed) {
        assert.equal(boons[0].kind, kind);
        assert.equal(boons[0].duration, 7);
      }

      assert.ok(events.some((event) => event.type === 'damage'));
      assert.ok(events.some((event) => event.type === 'condition' && event.condition === 'Poisoned'));
      assert.ok(events.some((event) => event.type === 'control'));
    }
  }
});

// Start rewards read live tuning, cap through the resource owner, and never reward cancelled inputs.
test('Galeshot declared arrow grants preserve cancellation and recovery', () => {
  for (const id of [ID.MISTRAL, ID.PERFECT_STORM, ID.PIERCING_GALES]) {
    for (const [amount, interrupted, expected] of [
      [3, false, 3],
      [20, false, 8],
      [3, true, 0]
    ]) {
      const result = runRanger(
        [
          ...(id === ID.PIERCING_GALES ? [ID.SUMMON_CYCLONE_BOW] : []),
          { type: 'cast', skillId: id, ...(interrupted ? { interruptMs: 1 } : {}) }
        ],
        { specialization: 'Galeshot', initialArrows: 0 },
        { extend: (native) => ({ catalog: withSkill(native.catalog, id, { arrowsRestored: amount }) }) }
      );
      assert.deepEqual(result.warnings, []);
      const arrows = observedRuntime(result).profession.specialization.state.arrows;
      assert.equal(arrows.value, expected);

      if (expected < 8) assert.equal(arrows.nextAt, 5);
    }
  }
});

// Cloudburst resets at effective completion for committed casts, including a shortened projectile launch.
test('Cloudburst declared resets preserve cancelled and committed completion boundaries', () => {
  for (const [id, interruptMs, reset] of [
    [ID.QUARRYS_PERIL, 100, false],
    [ID.QUARRYS_PERIL, 400, true],
    [ID.SUPERSONIC_ARROW, undefined, true]
  ]) {
    const result = runRanger(
      [ID.SUMMON_CYCLONE_BOW, { type: 'cast', skillId: id, ...(interruptMs == null ? {} : { interruptMs }) }],
      { specialization: 'Galeshot', selectedTraitIds: [TRAIT.CLOUDBURST] },
      {
        initialize(runtime) {
          runtime.cooldownController.setReadyAt(ID.BLUSTER, 20);
        }
      }
    );
    assert.deepEqual(result.warnings, []);
    assert.equal((observedRuntime(result).cooldownController.readyAt(ID.BLUSTER) ?? 0) <= 1, reset);
  }
});
