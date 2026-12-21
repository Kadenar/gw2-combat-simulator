// Minimal application histories protect generated supply independently of benchmark rotations.
import assert from 'node:assert/strict';
import test from 'node:test';

import { baseAttributeInputs } from '#gw2/platform/attributes/inputs.js';
import { buffApplicationStacks, timedBuffApplicationsAt } from '#gw2/platform/combat/boons.js';
import {
  buildBoonGeneration,
  generatedBoonCoverage,
  projectedPartyEffects
} from '#gw2/platform/results/boon-generation.js';
import { observedRuntime, observeGw2Runtime } from '#tests/helpers/observed-runtime.js';
import { defineTestProfession } from '#tests/helpers/profession.js';

const grant = (at, duration, options = {}) => ({
  type: 'buff',
  kind: 'quickness',
  at,
  duration,
  stacks: 1,
  audience: { recipients: 'party', maximumRecipients: 1 },
  ...options
});
const extension = (at, duration, options = {}) => ({
  type: 'boon_extension',
  at,
  duration,
  extensionAudience: 'all',
  ...options
});

test('generation preserves capped extension eligibility, preparation, and causal order', () => {
  const events = [
    grant(0, 30),
    grant(1, 30),
    grant(2, 100, { audience: { recipients: 'self' } }),
    extension(30, 2),
    extension(34, 2),
    grant(35, 1, { causalOrder: 1 }),
    extension(35, 3, { causalOrder: 2 }),
    grant(36, 10, { cancelled: true }),
    grant(36, 10, { actorType: 'environment' }),
    grant(37, 20, { kind: 'fury' }),
    grant(40, 100)
  ];
  const result = buildBoonGeneration(events, 3, 40);
  assert.equal(result.boons.get('quickness').ally.generatedStackSeconds, 6);
  assert.deepEqual(generatedBoonCoverage(result.boons, 0).quickness, { selfPercent: 0, allyPercent: 0 });
});

const profession = defineTestProfession({ id: 'generation-window', name: 'Generation window' });

// A deadline stays live through its timestamp, so even cleanup-time extensions there extend the same boon.
test('extensions at the exact deadline receive credit in live state and replay', () => {
  for (const kind of ['quickness', 'might']) {
    const config = {};
    const native = profession.runtimeFor(config);
    const packet = (event) => ({ source: 'Fixture', sourceId: 'fixture', actorType: 'player', ...event });
    const detailed = observeGw2Runtime({
      profession: {
        ...native,
        tasks: {
          ...native.tasks,
          'fixture.cleanup-extension'(runtime) {
            runtime.effects.emit({ kind: 'packet', event: packet(extension(3, 2, { kind })) });
          }
        }
      },
      config,
      rotation: ['__combat_start', { type: 'wait', durationMs: 4000 }],
      engineInitialize(runtime) {
        for (const event of [grant(0, 1, { kind }), grant(1, 1, { kind: 'alacrity' }), extension(1, 2, { kind })])
          runtime.effects.emit({ kind: 'packet', event: packet(event) });
        runtime.mechanics.scheduleExpiry('fixture.cleanup-extension', 3);
      }
    });
    const replay = buildBoonGeneration(detailed.resolvedEvents, 0, 4);
    assert.equal(replay.boons.get(kind).self.generatedStackSeconds, 5);
    assert.equal(replay.boons.get(kind).ally.generatedStackSeconds, 5);
    const applications = timedBuffApplicationsAt(detailed.resolvedEvents, kind, 4, 0, true);
    const live = observedRuntime(detailed).liveEffects.queries;
    for (const at of [2, 3.5]) {
      assert.equal(buffApplicationStacks(applications, kind, at, 25), 1);
      assert.equal(live.stacks(kind, at, 25), 1);
    }

    assert.deepEqual(detailed.warnings, []);
  }
});

// Named grants belong to ally 1 only; other allies cannot add supply or keep its pool alive for extensions.
for (const audienceField of ['audience', 'resolvedAudience']) {
  test(`named-ally generation uses one representative with ${audienceField}`, () => {
    const namedGrant = (ally, at, duration) =>
      grant(at, duration, {
        audience: undefined,
        [audienceField]:
          audienceField === 'audience'
            ? { recipients: 'party', affectsSelf: false, maximumRecipients: 1, alliedPlayerIndex: ally }
            : {
                includesSelf: false,
                includesSummons: false,
                alliedPlayerCount: 1,
                alliedPlayerIndex: ally,
                companionIds: [],
                recipientCount: 1
              }
      });
    const events = [
      ...[1, 2, 3, 4].map((ally) => namedGrant(ally, 0, 2)),
      extension(1, 1),
      namedGrant(2, 4, 10),
      extension(5, 2)
    ];
    assert.deepEqual(buildBoonGeneration(events, 0, 10).boons.get('quickness'), {
      intensityStacking: false,
      self: { generatedStackSeconds: 0 },
      ally: { generatedStackSeconds: 3 }
    });
  });
}

// Distinct combat, damage, and observation clocks expose accidental credit for preparation or the end boundary.
for (const explicit of [false, true]) {
  for (const targetDeath of [false, true]) {
    test(`generation window follows ${explicit ? 'explicit' : 'implicit'} entry and ${targetDeath ? 'target death' : 'observation end'}`, () => {
      const detailed = observeGw2Runtime({
        profession: profession.runtimeFor({}),
        config: {
          attributeInputs: baseAttributeInputs({ concentration: 1500 }),
          ...(targetDeath ? { target: { health: 1 } } : {})
        },
        rotation: [
          { type: 'wait', durationMs: 2000 },
          ...(explicit ? [{ type: 'combat-start' }] : []),
          { type: 'wait', durationMs: 6000 }
        ],
        engineInitialize(runtime) {
          for (const event of [
            grant(0, 5),
            extension(2, 2),
            grant(3, 2),
            grant(4, 3),
            { type: 'damage', at: 4, coefficient: 1, weaponStrengthProfileId: 'weapon.axe' },
            extension(6, 2),
            grant(8, 100)
          ])
            runtime.effects.emit({
              kind: 'packet',
              event: { source: 'Fixture', sourceId: 'fixture', actorType: 'player', ...event }
            });
        }
      });
      const start = detailed.combatStartTime ?? detailed.dpsStartTime;
      const replay = buildBoonGeneration(detailed.resolvedEvents, start, detailed.combatEndTime);
      assert.deepEqual(detailed.boonGeneration.boons, Object.fromEntries(replay.boons));
      assert.deepEqual(
        detailed.effectReport.tracks.filter((track) => track.origin === 'party-projection'),
        projectedPartyEffects(replay, detailed.combatEndTime).tracks
      );
      assert.equal(detailed.dpsStartTime, 4);
      assert.equal(detailed.combatStartTime, explicit ? 2 : 4);
      assert.equal(detailed.combatEndTime, targetDeath ? 4 : 8);

      if (!targetDeath)
        assert.equal(
          generatedBoonCoverage(replay.boons, detailed.dpsWindow).quickness.allyPercent,
          explicit ? 350 : 200
        );
    });
  }
}
