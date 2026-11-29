import assert from 'node:assert/strict';
import test from 'node:test';

import { targetHealthBreakpointSnapshots } from '#gw2/app/results/summary-metrics.js';
import { baseAttributeInputs } from '#gw2/platform/attributes/inputs.js';
import { createGw2CombatQuery } from '#gw2/platform/combat-calculation/combat-query.js';
import { targetConditionActive, targetConditionCount } from '#gw2/platform/combat/query/runtime-query.js';
import { remainingTargetHealthFraction } from '#gw2/platform/combat/state/target-health.js';
import {
  CANONICAL_TARGET_CONDITIONS,
  canonicalTargetConditionName,
  conditionStackLimit,
  isDamagingCondition
} from '#gw2/platform/combat/state/targets.js';
import { combineMetadataFields } from '#gw2/platform/events/metadata.js';
import { GW2_RESOLVER_PHASE } from '#gw2/platform/resolver/event-phase.js';
import { createCanonicalCatalog } from '#gw2/platform/skills/catalog.js';
import { resolveTestGw2Events } from '#tests/helpers/gw2-resolver.js';
import { defineTestProfession } from '#tests/helpers/profession.js';

// Expansion preserves declared annotations independently of the condition's duration controls.
const conditionProfession = defineTestProfession({
  id: 'condition-expansion-fixture',
  name: 'Condition expansion fixture',
  catalog: createCanonicalCatalog({
    metadataFields: combineMetadataFields([{ owner: 'Fixture', fields: { fixtureFlag: 'boolean' } }])
  })
});

// Derive paid lifetime from reported payouts so tests protect accounting without a runtime-only accumulator.
const paidStackSeconds = (application) =>
  application.damageTicks.reduce((total, tick) => total + tick.fraction * application.stacks, 0);

// Resolver queries must follow executed state changes, including cache invalidation within one timestamp.
test('samples and strikes see cooldown resets, checkpoint restoration, and swaps only after execution', () => {
  for (const output of ['detailed', 'score']) {
    for (const reset of [{ type: 'fixture.reset' }, { type: 'fixture.rewind' }]) {
      const seen = [];
      let checkpoint;
      const profession = defineTestProfession({
        id: 'timeline-resolution',
        name: 'Timeline resolution',
        hooks: {
          initialize(ctx) {
            // Capture the ready state before spending so rewinds exercise the same controller path as Chronomancer.
            checkpoint = ctx.cooldownController.checkpoint(ctx.time, new Set(), 1);
            ctx.cooldownController.setReadyAt(1, 10);
          },
          eventHandlers: {
            'fixture.reset'(ctx) {
              ctx.cooldownController.clear(1);
            },
            'fixture.rewind'(ctx) {
              ctx.cooldownController.restoreCheckpoint(checkpoint, ctx.time, new Set(), []);
            }
          }
        },
        // A declaration samples live readiness once for each attribute query, including same-time resets.
        attributeContributions(context) {
          const cooldown = context.timeline.skillOnCooldownAt(1, context.time);
          const weaponSet = context.timeline.activeWeaponSetAt(context.time);

          if ([1, 2].includes(context.time)) {
            seen.push([context.time, context.event.type, cooldown, weaponSet]);
          }

          return [{ transforms: [{ kind: 'project', attributes: { conditionDamage: cooldown ? 0 : 180 } }] }];
        }
      });
      const owner = { source: 'Player', sourceId: 'probe', actorType: 'player' };
      resolveTestGw2Events({
        output,
        profession,
        config: { sigilSets: [{ names: [] }] },
        ...{
          events: [
            { ...owner, type: 'damage', at: 0, flatDamage: 1 },
            condition(0, { duration: 2 }),
            { ...owner, type: 'damage', at: 1, flatDamage: 1, priority: -10 },
            { ...owner, ...reset, at: 1 },
            { ...owner, type: 'weapon_set', at: 1, weaponSet: 2 },
            { ...owner, type: 'damage', at: 1, flatDamage: 1, priority: 10 }
          ],
          endTime: 2
        }
      });
      assert.deepEqual(seen, [
        [1, 'condition', true, 1],
        [1, 'damage', true, 1],
        [1, 'damage', false, 2],
        [2, 'condition', false, 2]
      ]);
    }
  }
});

// Synthetic applications expose timer, packet, and ownership contracts without depending on saved rotations.
function condition(at = 0, extra = {}) {
  return {
    type: 'condition',
    at,
    actorType: 'player',
    source: 'Player',
    sourceId: 'bleed',
    name: 'Bleed',
    condition: 'Bleeding',
    duration: 1,
    stacks: 1,
    ...extra
  };
}

function resolve(
  events,
  {
    end = 2,
    combatStartTime,
    rotation,
    output = 'detailed',
    target = {},
    query = {},
    reactions = {},
    conditionTickOffsetMs = 0
  } = {}
) {
  return resolveTestGw2Events({
    output,
    profession: conditionProfession,
    rotation,
    ...{ events, ...(combatStartTime == null ? {} : { combatStartTime }), endTime: end },
    config: { target, sigilSets: [{ names: [] }], conditionTickOffsetMs },
    traits: new Set(),
    engineReactions: reactions,
    query: {
      statsAt: () => ({ power: 1000, conditionDamage: 125 }),
      conditionDurationMultiplier: () => 1,
      conditionMultiplier: () => 1,
      vulnerabilityStacksAt: () => 0,
      critical: () => ({ chance: 0, damage: 1.5 }),
      strikeMultiplier: () => 1,
      ...query
    },
    helpers: { conditionName: canonicalTargetConditionName, skills: [] }
  });
}

// Sibling stacks share attribute inputs only within one observation; distinct sources, owners and weights stay separate.
test('condition attribute samples share a packet batch and refresh with each observation', () => {
  for (const output of ['score', 'detailed']) {
    const samples = [];
    resolve(
      [
        condition(0, { sourceId: 'first', stacks: 2.5, duration: 2 }),
        condition(0, { sourceId: 'second', stacks: 2, duration: 2 }),
        condition(0, {
          sourceId: 'pet',
          stacks: 2,
          duration: 2,
          actorType: 'summon',
          independentConditionOwner: true,
          summonOwner: 'pet'
        })
      ],
      {
        output,
        end: 2,
        query: {
          statsAt: (at, event) => {
            if (at > 0) samples.push({ at, source: event.sourceId, weight: event.stacks });

            return { power: 1000, conditionDamage: at * 100 + (event.sourceId === 'pet' ? 500 : 0) };
          }
        }
      }
    );
    for (const at of [1, 2]) {
      assert.deepEqual(
        samples.filter((sample) => sample.at === at).map(({ source, weight }) => [source, weight]),
        [
          ['first', 1],
          ['first', 0.5],
          ['second', 1],
          ['pet', 1]
        ]
      );
    }

    assert.equal(samples.length, 8);
  }
});

function applications(result) {
  return result.resolvedEvents.filter(({ type }) => type === 'condition');
}

// Every condition expands before reactions; fractional weight, damage ownership, and presence caps survive expansion.
for (const name of CANONICAL_TARGET_CONDITIONS) {
  test(`${name} expansion preserves damage, metadata, and ordered live stack observations`, () => {
    for (const output of ['detailed', 'score']) {
      const packet = Object.freeze(
        condition(0, {
          condition: name,
          stacks: 2.5,
          duration: 1.5,
          activationId: 'fixture.cast',
          metadata: { fixtureFlag: true }
        })
      );
      const observed = [];
      const bundled = resolve([packet], {
        output,
        reactions: {
          'condition.applied'(ctx, application, details) {
            observed.push([
              application.stacks,
              details.activeConditionStackCount(ctx, name, 0),
              details.conditionStackIndex
            ]);
            assert.equal(application.activationId, packet.activationId);
            assert.equal(application.sourceId, packet.sourceId);
            assert.deepEqual(application.metadata, packet.metadata);
            assert.equal(application.at, 0);
            assert.equal(application.effectiveDuration, 1.5);
          }
        }
      });
      const explicit = resolve(
        [1, 1, 0.5].map((stacks) => ({ ...packet, stacks })),
        { output }
      );
      assert.equal(bundled.conditionDamage, explicit.conditionDamage);

      if (isDamagingCondition(name)) assert.ok(bundled.conditionDamage > 0);

      const limit = conditionStackLimit(name) ?? Infinity;
      assert.deepEqual(observed, [
        [1, Math.min(1, limit), 1],
        [1, Math.min(2, limit), 2],
        [0.5, Math.min(2.5, limit), 3]
      ]);
      assert.equal(packet.stacks, 2.5);
    }
  });
}

// Aggregate Bleeding contributions at each tick to check shared condition settlement.
function bleedingPacketDamage(result) {
  const packets = new Map();
  for (const application of applications(result).filter(({ condition }) => condition === 'Bleeding')) {
    for (const { at, damage } of application.damageTicks) packets.set(at, (packets.get(at) || 0) + damage);
  }

  return [...packets.values()];
}

test('new conditions advance the queued sampler only for an earlier expiry', () => {
  // Earlier expiries replace pending samples; later grants preserve them, and obsolete queue entries cannot sample twice.
  for (const output of ['detailed', 'score']) {
    const samples = [];
    const result = resolve(
      [
        condition(0, { sourceId: 'original', duration: 0.8 }),
        condition(0.1, { sourceId: 'earlier', duration: 0.15 }),
        condition(0.15, { sourceId: 'middle', duration: 0.5 }),
        condition(0.3, { sourceId: 'later', duration: 2 })
      ],
      {
        output,
        end: 1,
        query: {
          conditionMultiplier: (_name, at, application) => {
            samples.push([application.sourceId, at]);
            return 1;
          }
        }
      }
    );
    assert.deepEqual(samples, [
      ['earlier', 0.28],
      ['middle', 0.68],
      ['original', 0.8],
      ['later', 1]
    ]);
    assert.equal(result.conditionDamage, 64);
  }
});

test('condition sampling restarts after an idle gap and preserves an unpaid horizon remainder', () => {
  // An expired application can await payout without active sampling; a new grant must restart its own expiry sample.
  for (const output of ['detailed', 'score']) {
    const samples = [];
    const result = resolve(
      [condition(0, { duration: 0.2 }), condition(0.4, { duration: 0.1 }), condition(1.28, { duration: 0.24 })],
      {
        output,
        end: 1.5,
        query: {
          conditionMultiplier: (_name, at) => {
            samples.push(at);
            return 1;
          }
        }
      }
    );
    assert.deepEqual(samples, [0.2, 0.52, 1.52]);
    assert.equal(result.conditionDamage, 9);
    assert.equal(result.lastHitTime, 1);
  }
});

// Expiry samples are found by instant, so one pass must reach every owner and condition ending there.
test('one expiry instant samples every owner ending there and skips removed applications', () => {
  for (const output of ['detailed', 'score']) {
    const samples = [];
    let removed;
    resolve(
      [
        condition(0, { sourceId: 'bleed', duration: 0.4 }),
        condition(0, { sourceId: 'burn', name: 'Burn', condition: 'Burning', duration: 0.4 }),
        condition(0, {
          sourceId: 'removed',
          duration: 0.6,
          actorType: 'summon',
          independentConditionOwner: true,
          summonOwner: 'removed-pet'
        }),
        condition(0, { sourceId: 'long', duration: 0.7 }),
        condition(0.12, {
          sourceId: 'pet',
          duration: 0.28,
          actorType: 'summon',
          independentConditionOwner: true,
          summonOwner: 'pet'
        }),
        {
          type: 'buff',
          at: 0.2,
          source: 'Player',
          sourceId: 'remove',
          actorType: 'player',
          kind: 'might',
          duration: 1,
          stacks: 1
        }
      ],
      {
        output,
        end: 1,
        query: {
          conditionMultiplier: (_name, at, application) => {
            samples.push([at, application.sourceId]);
            return 1;
          }
        },
        reactions: {
          'condition.applied': (_ctx, event) => {
            if (event.sourceId === 'removed') removed = event;
          },
          'buff.applied': (runtime) => {
            runtime.combat.retireCompanion(removed.summonOwner, 0.2);
          }
        }
      }
    );
    // Order inside one pass is not a contract; its membership and the sequence of instants are.
    assert.deepEqual(
      samples
        .filter(([at]) => at === 0.4)
        .map(([, source]) => source)
        .sort(),
      ['bleed', 'burn', 'pet']
    );
    assert.deepEqual(
      samples.filter(([at]) => at !== 0.4),
      [[0.72, 'long']]
    );
  }
});

// Traits may add a damage formula while ordinary and ambient Fear remain harmless.
test('a trait damage formula makes Fear damaging in detailed and score output', () => {
  for (const output of ['detailed', 'score']) {
    const control = {
      type: 'condition',
      at: 0,
      condition: 'Fear',
      stacks: 1,
      duration: 1,
      source: 'Player',
      sourceId: 'fear-control',
      actorType: 'player'
    };
    const options = { output, target: { conditions: { Fear: true } } };
    assert.equal(resolve([control], options).conditionDamage, 0);
    const result = resolve(
      [condition(0, { condition: 'Fear', sourceId: 'terror', conditionDamageFormula: { base: 444, scaling: 0.4 } })],
      options
    );
    assert.equal(result.conditionDamage, 444 + 0.4 * 125);
  }
});

// Zero-damage applications retain duration snapshots and live target effects, but never rebuild damage attributes.
test('non-damaging conditions preserve other skills modifiers, expiry, and reporting without damage sampling', () => {
  const statuses = ['Vulnerability', 'Chilled', 'Weakness', 'Crippled', 'Blindness', 'Fear'];
  for (const output of ['detailed', 'score']) {
    const durationQueries = [];
    const strikes = [];
    const bleeding = new Map();
    const applied = [];
    const profession = defineTestProfession({
      id: 'condition-state-probe',
      name: 'Condition state probe',
      modifiers: {
        // Both damage types read accepted target conditions at evaluation time.
        modifierRules: [
          {
            id: 'target-strike',
            target: 'strikeDamage',
            operation: 'multiply',
            factor: (context) =>
              (1 + targetConditionCount(context)) * (targetConditionActive(context, 'Chilled') ? 2 : 1)
          },
          {
            id: 'target-condition',
            target: 'conditionDamage',
            operation: 'multiply',
            factor: (context) =>
              (targetConditionActive(context, 'Weakness') ? 2 : 1) *
              (targetConditionActive(context, 'Crippled') ? 2 : 1)
          }
        ]
      }
    });
    const combat = createGw2CombatQuery({
      profession,
      config: {
        target: { conditions: {} },
        attributeInputs: baseAttributeInputs({ power: 1000, conditionDamage: 0, expertise: 1500 })
      }
    });
    const result = resolve(
      [
        { type: 'damage', at: 0, source: 'Player', sourceId: 'opener', actorType: 'player', flatDamage: 1 },
        condition(0, { duration: 1, fixedDuration: true }),
        ...statuses.map((name) =>
          condition(0.04, { sourceId: name, condition: name, duration: 0.12, stacks: name === 'Vulnerability' ? 5 : 1 })
        ),
        ...[0, 0.12, 0.28].map((at) => ({
          type: 'damage',
          at,
          source: 'Player',
          sourceId: 'probe',
          actorType: 'player',
          coefficient: 1,
          weaponStrength: 1000,
          canCrit: false
        }))
      ],
      {
        output,
        query: {
          ...combat,
          statsAt: (at, event, runtime) => {
            if (statuses.includes(event?.condition)) {
              assert.equal(at, event.at, 'Non-damaging conditions only need application-time duration attributes');
              durationQueries.push(event.condition);
            }

            return combat.statsAt(at, event, runtime);
          },
          strikeMultiplier: (event, at, runtime) => {
            const multiplier = combat.strikeMultiplier(event, at, runtime);
            strikes.push(multiplier);
            return multiplier;
          },
          conditionMultiplier: (name, at, event, runtime, sample) => {
            assert.equal(name, 'Bleeding', 'Only damaging conditions may calculate a damage multiplier');
            const multiplier = combat.conditionMultiplier(name, at, event, runtime, sample);
            bleeding.set(Math.round(at * 1000), multiplier);
            return multiplier;
          }
        },
        reactions: { 'condition.applied': (_runtime, event) => applied.push(event.condition) }
      }
    );
    assert.deepEqual(durationQueries, statuses);
    assert.deepEqual(applied, ['Bleeding', ...Array(5).fill('Vulnerability'), ...statuses.slice(1)]);
    assert.deepEqual(strikes, [2, 1.05 * (statuses.length + 2) * 2, 2]);
    // Transient conditions affect intervening strikes, but have expired before Bleeding samples at 1s.
    assert.deepEqual([...bleeding], [[1000, 1]]);
    assert.ok(result.conditionDamage > 0);

    if (output === 'detailed') {
      for (const name of statuses) {
        const application = applications(result).find((event) => event.condition === name);
        assert.equal(application.effectiveDuration, 0.24);
        assert.equal(application.damage, 0);
        assert.equal(result.conditionBreakdown.find((entry) => entry.name === name).averageStacks > 0, true);
      }

      const probeHits = result.resolvedEvents.filter((event) => event.sourceId === 'probe');
      assert.equal(probeHits[0].damage, probeHits[2].damage);
      assert.ok(probeHits[1].damage > probeHits[0].damage);
    }
  }
});

// Proc consumers see each accepted application after insertion; missed and precombat packets do not react.
test('Blindness and Fear dispatch their reactions once per accepted condition stack', () => {
  for (const output of ['detailed', 'score']) {
    for (const name of ['Blindness', 'Fear']) {
      const seen = [];
      const observe = (ctx, event) => {
        assert.equal(event.type, 'condition');
        assert.equal(event.condition, name);
        assert.equal(event.sourceId, 'source-skill');
        assert.equal(event.effectiveDuration, 2);
        assert.equal(ctx.conditionState.get(name).stacks.at(-1).eventOrder, event.eventOrder);
        assert.equal(event.controlKind, undefined);
        seen.push(name);
      };

      const packet = condition(2, { condition: name, sourceId: 'source-skill', duration: 1, stacks: 2 });
      const result = resolve([{ ...packet, at: 0 }, { ...packet, at: 1, offTarget: true }, packet], {
        output,
        combatStartTime: 1,
        end: 4,
        query: { conditionDurationMultiplier: () => 2 },
        reactions: {
          'condition.applied'(ctx, event) {
            seen.push('condition.applied');
            observe(ctx, event);
          },
          'control.resolved'() {
            assert.fail('Conditions must not dispatch a second control reaction.');
          }
        }
      });
      assert.deepEqual(seen, ['condition.applied', name, 'condition.applied', name]);
      assert.equal(result.conditionDamage, 0);
    }
  }
});

// One target query serves all owners/conditions at that instant, but a subsequent pass gets a fresh snapshot.
test('condition buffering shares Vulnerability once per pass and refreshes it on the next pass', () => {
  const reads = new Map();
  const samples = new Map();
  resolve([condition(0, { duration: 1.08 }), condition(0, { duration: 1.08, condition: 'Burning' })], {
    end: 1.12,
    target: { conditions: { Bleeding: 1 } },
    query: {
      vulnerabilityStacksAt: (at) => {
        reads.set(at, (reads.get(at) || 0) + 1);
        return at < 1.08 ? 5 : 10;
      },
      conditionMultiplier: (_name, at, _application, _runtime, sample) => {
        if (samples.has(at)) assert.equal(samples.get(at), sample);

        samples.set(at, sample);
        return 1 + sample.vulnerabilityStacks / 100;
      }
    }
  });
  assert.ok(samples.size >= 2);
  for (const count of reads.values()) assert.equal(count, 1);
  const first = samples.get(1);
  const second = samples.get(1.08);
  assert.equal(first.vulnerabilityStacks, 5);
  assert.equal(second.vulnerabilityStacks, 10);
  assert.notEqual(first.modifierValues, second.modifierValues);
});

// All owners and environment packets follow first damage, and empty target windows preserve that origin.
test('first damage anchors combat across empty condition windows', () => {
  for (const output of ['detailed', 'score']) {
    const result = resolve(
      [
        { type: 'damage', at: 0.375, source: 'Player', sourceId: 'opener', actorType: 'player', flatDamage: 1 },
        condition(0.375, { duration: 1.01 }),
        condition(3.375, { duration: 1, actorType: 'summon', independentConditionOwner: true, summonOwner: 'pet' })
      ],
      {
        output,
        end: 5,
        target: { conditions: { Bleeding: 1 } }
      }
    );
    assert.equal(result.firstHitTime, 0.4);
    assert.ok(result.conditionDamage > 0);
    assert.ok(result.environmentDamage > 0);
  }
});

// Misses, zero damage and explicit combat markers do not shift the condition clock.
test('first damage replaces existing condition wakes while preserving precombat gating', () => {
  const damage = (at, extra = {}) => ({
    type: 'damage',
    at,
    source: 'Player',
    sourceId: 'opener',
    actorType: 'player',
    flatDamage: 1,
    ...extra
  });
  const result = resolve(
    [
      condition(0.2, { duration: 2.8 }),
      condition(0.2, { condition: 'Torment', duration: 0.04 }),
      damage(0.1),
      damage(0.25, { offTarget: true }),
      damage(0.3, { flatDamage: 0 }),
      // A direct hit can count as condition damage and still establish the strike clock.
      damage(0.375, { damageKind: 'condition' }),
      damage(0.6)
    ],
    { combatStartTime: 0.2, end: 3.375 }
  );
  assert.equal(result.firstHitTime, 0.4);
  assert.equal(result.strikeDamage, 1);
  assert.equal(paidStackSeconds(applications(result)[0]), 2.6);
  assert.equal(result.conditionDamage, applications(result)[0].damage + 1);
  assert.equal(applications(result)[1].damage, 0);
});

// The first surviving hit sets both the packet phase and chart origin after explicit Combat Start.
test('delayed first damage establishes the combat and DPS origins in both output modes', () => {
  for (const output of ['detailed', 'score']) {
    const result = resolve(
      [
        { type: 'damage', at: 8.72, source: 'Player', sourceId: 'opener', actorType: 'player', flatDamage: 1 },
        condition(8.72, { duration: 2.2 }),
        condition(9.22, { condition: 'Burning', duration: 0.2 })
      ],
      {
        output,
        combatStartTime: 7.88,
        end: 11.72
      }
    );
    assert.equal(result.firstHitTime, 8.72);
    assert.equal(result.dpsStartTime, 8.72);
    assert.ok(result.conditionDamage > 0);
  }
});

test('an eligible condition payout establishes first damage before the same-time opening strike', () => {
  const result = resolve([
    condition(0.96),
    { type: 'damage', at: 1, source: 'Player', sourceId: 'opener', actorType: 'player', flatDamage: 1 }
  ]);
  assert.equal(result.firstHitTime, 1);
  assert.equal(result.conditionDamage, 29);
});

test('same-owner conditions sum across skills before one half-even rounding in both output modes', () => {
  for (const output of ['detailed', 'score']) {
    assert.equal(resolve([condition()], { output }).conditionDamage, 30);
    const result = resolve(
      [condition(), condition(0, { sourceId: 'other-skill', name: 'Other', condition: 'Bleeding' })],
      { output }
    );
    assert.equal(result.conditionDamage, 59);

    if (output === 'detailed') {
      assert.deepEqual(
        applications(result).map(({ damage }) => damage),
        [30, 29]
      );
      assert.equal(
        result.breakdown.reduce((sum, row) => sum + row.conditionDamage, 0),
        59
      );
      assert.equal(result.conditionBreakdown[0].damage, 59);
      assert.deepEqual(bleedingPacketDamage(result), [59]);
    }

    assert.equal(
      resolve([condition(), condition(0, { actorType: 'effect', ownerActorType: 'player' })], { output })
        .conditionDamage,
      59
    );
    const tiny = resolve(
      Array.from({ length: 10 }, () => condition(0, { stacks: 0.01 })),
      { output }
    );
    assert.equal(tiny.conditionDamage, 3);
    assert.equal(resolve([condition(0, { stacks: 2 })], { output }).conditionDamage, 59);

    if (output === 'detailed')
      assert.deepEqual(
        applications(tiny).map(({ damage }) => damage),
        [1, 1, 1, 0, 0, 0, 0, 0, 0, 0]
      );
  }
});

// Expired applications keep their unrounded tails until all contributions join the shared pulse.
test('different expiry remainders join one half-even rounding at payout', () => {
  for (const output of ['detailed', 'score']) {
    const events = [condition(0, { duration: 0.35 }), condition(0, { duration: 0.4, sourceId: 'other-skill' })];
    const options = { output, query: { conditionMultiplier: () => 1 / 29.5 } };
    assert.equal(resolve(events, { ...options, end: 0.9 }).conditionDamage, 0);
    const result = resolve(events, { ...options, end: 1 });
    // 0.35 + 0.4 rounds to 1; rounding either expired application separately would produce zero.
    assert.equal(result.conditionDamage, 1);

    if (output === 'detailed')
      assert.deepEqual(
        applications(result).map(({ damage }) => damage),
        [0, 1]
      );
  }
});

// Sampling decimal rates must preserve half-even packet totals, attribution, and lethal boundaries in both modes.
test('buffered decimal rates preserve half-even rounding across shared applications', () => {
  for (const output of ['detailed', 'score']) {
    for (const stacks of [[10], [5, 5]]) {
      for (const [conditionDamage, damage, health, deathTime] of [
        [25, 258, 259, null],
        [75, 292, 292, 1]
      ]) {
        const result = resolve(
          stacks.map((count) => condition(0, { stacks: count })),
          {
            output,
            end: 1,
            target: { health, conditions: {} },
            query: {
              statsAt: () => ({ conditionDamage }),
              conditionMultiplier: () => 1.1
            }
          }
        );
        assert.equal(result.conditionDamage, damage);
        assert.equal(result.deathTime, deathTime);

        if (output === 'detailed') {
          assert.equal(
            applications(result).reduce((sum, application) => sum + application.damage, 0),
            damage
          );
          assert.equal(
            result.breakdown.reduce((sum, row) => sum + row.conditionDamage, 0),
            damage
          );
        }
      }
    }
  }
});

test('distinct owners and unclassified actors do not share player rounding', () => {
  const player = condition(0, { duration: 2 });
  for (const actor of [
    { actorType: 'summon', independentConditionOwner: true, summonOwner: 'pet:1', ownerActorType: 'player' },
    { actorType: 'summon', independentConditionOwner: true },
    { actorType: 'summon', independentConditionOwner: true, summonOwner: 'engineer.mech' },
    { actorType: 'unknown', ownerActorType: 'player' }
  ]) {
    const result = resolve([player, condition(0, actor)], { end: 1.1 });
    assert.equal(result.conditionDamage, 60);
  }

  const samePet = resolve([
    condition(0, { actorType: 'summon', independentConditionOwner: true, summonOwner: 'pet:1' }),
    condition(0, { actorType: 'summon', independentConditionOwner: true, summonOwner: 'pet:1' })
  ]);
  assert.equal(samePet.conditionDamage, 59);
});

test('condition accounting preserves complete lifetimes across empty target windows', () => {
  const result = resolve(
    [
      condition(0.1, { duration: 6 }),
      condition(2.7, { duration: 6 }),
      condition(2.7, { condition: 'Poisoned', duration: 3 }),
      condition(11.6, { duration: 6 }),
      condition(11.6, { condition: 'Poisoned', duration: 3 })
    ],
    { end: 12.6 }
  );
  for (const application of applications(result).slice(0, 3)) {
    assert.ok(Math.abs(paidStackSeconds(application) - application.effectiveDuration) < 1e-9);
  }
});

test('short lifetimes settle once on the shared pulse without rounding both split intervals upward', () => {
  const result = resolve([
    condition(0, { duration: 2 }),
    condition(0.73, { duration: 0.5 }),
    condition(0.8, { duration: 0.04 })
  ]);
  const [, split, short] = applications(result);
  assert.equal(paidStackSeconds(split), 0.52);
  assert.equal(paidStackSeconds(short), 0.04);
  assert.equal(resolve([condition(0, { duration: 0.52 })], { end: 0.8 }).conditionDamage, 0);
  assert.equal(resolve([condition(0, { duration: 0.52 })], { end: 1 }).conditionDamage, 15);
});

test('permanent conditions keep environment totals separate', () => {
  for (const conditions of [{ Vulnerability: 1 }, { Bleeding: 1 }]) {
    const result = resolve([condition(0.6), condition(3.6)], { end: 5, target: { conditions } });
    assert.equal(result.conditionDamage, 60);
    assert.equal(result.environmentDamage, conditions.Bleeding ? 110 : 0);
  }
});

test('buffered source modifiers preserve atomic packet commits and reaction totals', () => {
  const observed = [];
  const result = resolve([condition(0, { duration: 2 }), condition(0, { duration: 2, sourceId: 'boosted' })], {
    query: {
      statsAt: (at) => ({ conditionDamage: at <= 1 ? 125 : 0 }),
      conditionMultiplier: (_name, _at, application, ctx) =>
        (application.sourceId === 'boosted' ? 2 : 1) * (ctx.totals.condition < 50 ? 1 : 2)
    },
    reactions: {
      'condition-tick.resolved': (ctx, event, { resolved }) => {
        observed.push([event.at, resolved.damage, ctx.totals.condition]);
        assert.equal(
          resolved.contributions.reduce((sum, contribution) => sum + contribution.damage, 0),
          resolved.damage
        );
      }
    }
  });
  assert.deepEqual(observed, [
    [1, 88, 88],
    [2, 132, 220]
  ]);
  assert.equal(result.conditionDamage, 220);
});

test('rejected precombat conditions create no ticks or catch-up damage', () => {
  for (const combatStartTime of [2, 2.2]) {
    const observed = [];
    const result = resolve([condition(0, { duration: 4 })], {
      end: 4,
      combatStartTime,
      reactions: { 'condition-tick.resolved': (_ctx, event) => observed.push(event.at) }
    });
    assert.deepEqual(observed, []);
    assert.equal(result.conditionDamage, 0);
    assert.deepEqual(applications(result), []);
  }
});

test('ordinary state changes follow shared samples and boundary applications owe no preceding interval', () => {
  const result = resolve(
    [
      condition(0, { duration: 2, eventOrder: 0 }),
      {
        type: 'buff',
        at: 1,
        source: 'Player',
        sourceId: 'boost',
        actorType: 'player',
        kind: 'might',
        duration: 3,
        stacks: 1,
        eventOrder: 1
      },
      condition(1, { eventOrder: 2 })
    ],
    {
      query: {
        conditionMultiplier: (_name, _at, _application, ctx) =>
          ctx.liveEffects.queries.boonApplications('might').length > 0 ? 2 : 1
      }
    }
  );
  // The sample ending at 1s uses prior state; the new multiplier affects subsequent intervals.
  assert.deepEqual(bleedingPacketDamage(result), [30, 118]);
});

test('ordinary priorities cannot outrank condition settlement', () => {
  for (const priority of [-1, 0, 1]) {
    const order = [];
    resolve(
      [
        condition(0),
        {
          type: 'buff',
          at: 1,
          source: 'Player',
          sourceId: 'state',
          actorType: 'player',
          kind: 'might',
          duration: 1,
          stacks: 1,
          priority
        }
      ],
      {
        reactions: { 'buff.applied': () => order.push('buff'), 'condition-tick.resolved': () => order.push('tick') }
      }
    );
    assert.deepEqual(order, ['tick', 'buff']);
  }
});

// Settlement commits health and derived state before every ordinary attack, including condition-kind direct procs.
test('settlement reactions inherit their phase while future buffs use the buff phase', () => {
  const observed = [];
  resolve(
    [
      condition(),
      {
        type: 'damage',
        at: 1,
        source: 'Player',
        actorType: 'player',
        sourceId: 'strike',
        flatDamage: 1,
        priority: -999
      }
    ],
    {
      target: { health: 1000 },
      reactions: {
        'condition-tick.resolved': (ctx) => {
          ctx.effects.emit({
            kind: 'packet',
            event: {
              type: 'buff',
              at: 1,
              sourceId: 'settled',
              source: 'Fixture',
              actorType: 'player',
              kind: 'might',
              duration: 2,
              stacks: 1
            }
          });
          ctx.effects.emit({
            kind: 'packet',
            event: {
              type: 'damage',
              at: 1,
              sourceId: 'proc',
              source: 'Fixture',
              actorType: 'player',
              flatDamage: 1,
              damageKind: 'condition'
            }
          });
          ctx.effects.emit({
            kind: 'packet',
            event: {
              type: 'buff',
              at: 2,
              sourceId: 'future',
              source: 'Fixture',
              actorType: 'player',
              kind: 'might',
              duration: 1,
              stacks: 1
            }
          });
          assert.throws(
            () =>
              ctx.effects.emit({
                kind: 'packet',
                event: { type: 'condition_buffer', at: 1, sourceId: 'rewind', source: 'Fixture', actorType: 'player' }
              }),
            /rewind/
          );
          assert.throws(
            () => ctx.effects.emit({ kind: 'packet', settlement: 'reaction', event: condition(0.96) }),
            /live clock/
          );
        },
        'buff.applied': (ctx, event) => observed.push([event.sourceId, ctx.queue.currentPhase]),
        'damage.resolved': (ctx, event) => observed.push([event.sourceId, ctx.queue.currentPhase])
      }
    }
  );
  assert.deepEqual(observed, [
    ['settled', GW2_RESOLVER_PHASE.Settle],
    ['strike', GW2_RESOLVER_PHASE.Ordinary],
    ['proc', GW2_RESOLVER_PHASE.Ordinary],
    ['future', GW2_RESOLVER_PHASE.Buffs]
  ]);
});

test('same-time strikes query health after payout with strict below-threshold equality', () => {
  for (const startingHealthFraction of [0.529, 0.53]) {
    const health = [];
    const result = resolve(
      [
        condition(),
        {
          type: 'damage',
          at: 1,
          source: 'Player',
          actorType: 'player',
          sourceId: 'threshold',
          flatDamage: 10,
          flatStrikeHealthThreshold: 0.5,
          flatStrikeThresholdMultiplier: 2,
          priority: -999
        }
      ],
      {
        end: 1,
        target: { health: 1000, startingHealthFraction },
        query: {
          statsAt: (_at, event, ctx) => {
            if (event.type === 'damage') health.push(remainingTargetHealthFraction(ctx.config, ctx));

            return { power: 1000, conditionDamage: 125 };
          }
        }
      }
    );
    assert.equal(result.conditionDamage, 30);
    assert.equal(result.strikeDamage, startingHealthFraction < 0.53 ? 20 : 10);
    assert.ok(Math.abs(health[0] - (startingHealthFraction - 0.03)) < 1e-12);
  }
});

test('lethal packets finish atomically with simultaneous owner packets but reject a later independent attack', () => {
  for (const output of ['detailed', 'score']) {
    const result = resolve(
      [
        condition(),
        condition(),
        condition(0, { actorType: 'summon', independentConditionOwner: true, summonOwner: 'pet' }),
        {
          type: 'damage',
          at: 1,
          source: 'Player',
          sourceId: 'later',
          actorType: 'player',
          flatDamage: 100,
          priority: -999
        }
      ],
      { output, target: { health: 40 } }
    );
    assert.equal(result.deathTime, 1);
    assert.equal(result.conditionDamage, 89);
    assert.equal(result.strikeDamage, 0);
  }
});

test('companion retirement discards unsettled condition damage', () => {
  for (const output of ['detailed', 'score']) {
    let original;
    const result = resolve(
      [
        condition(0, {
          duration: 5,
          actorType: 'summon',
          independentConditionOwner: true,
          summonOwner: 'retiring-pet'
        }),
        {
          type: 'buff',
          at: 0.4,
          source: 'Player',
          sourceId: 'remove',
          actorType: 'player',
          kind: 'might',
          duration: 1,
          stacks: 1
        },
        condition(0.5)
      ],
      {
        output,
        reactions: {
          'condition.applied': (_ctx, event) => {
            if (event.at === 0) original = event;
          },
          'buff.applied': (runtime) => {
            runtime.combat.retireCompanion('retiring-pet', 0.4);
          }
        }
      }
    );
    assert.equal(original.damage, 0);
    // Replacement samples 0.52 and 0.48 seconds, rounding to 15 and 14.
    assert.equal(result.conditionDamage, 29);
  }
});

// Configured permanent conditions retain their clock; rejected player setup conditions never join it.
test('non-damaging timed and permanent conditions synchronize later damage across combat start', () => {
  const timed = resolve([condition(0.1, { condition: 'Vulnerability', duration: 2 }), condition(0.7)], { end: 2.1 });
  assert.ok(timed.conditionDamage > 0);
  const permanent = resolve([condition(0.2, { duration: 4 })], {
    end: 4,
    combatStartTime: 2.2,
    target: { conditions: { Bleeding: 1 } }
  });
  assert.deepEqual(applications(permanent), []);
  assert.equal(permanent.conditionDamage, 0);
  assert.ok(permanent.environmentDamage > 0);
});

test('health milestones consume the committed shared-packet timeline', () => {
  const result = resolve([condition(0, { duration: 2 }), condition(0, { duration: 2 })], {
    target: { health: 200, conditions: { Bleeding: 1 } }
  });
  const [milestone] = targetHealthBreakpointSnapshots(result, 200, [50]);
  assert.equal(milestone.at, 2);
  assert.equal(milestone.damage, 118);
});

// The first application joins the zero-anchored clock, including after a completely empty target window.
test('a delayed burn preserves full lifetime damage including fractional intervals', () => {
  for (const output of ['detailed', 'score']) {
    const result = resolve([condition(0.96, { condition: 'Burning', duration: 2 })], {
      output,
      end: 3,
      query: { statsAt: () => ({ conditionDamage: 0 }), conditionMultiplier: () => 100 / 131 }
    });
    assert.equal(result.conditionDamage, 200);

    if (output === 'detailed') {
      const [burn] = applications(result);
      assert.equal(burn.naturalExpiresAt, 2.96);
    }
  }
});

test('summons share player packet rounding while retaining source-specific damage queries', () => {
  for (const summonKind of ['clone', 'phantasm', 'minion', 'spirit', 'elemental', 'thieves-guild', undefined]) {
    for (const output of ['detailed', 'score']) {
      const result = resolve(
        [
          condition(),
          condition(0, { actorType: 'summon', summonKind, ...(summonKind ? { summonOwner: `${summonKind}:1` } : {}) })
        ],
        { output }
      );
      assert.equal(result.conditionDamage, 59);

      if (output === 'detailed')
        assert.deepEqual(
          applications(result).map(({ damage }) => damage),
          [30, 29]
        );
    }
  }

  const sources = [];
  resolve([condition(), condition(0, { actorType: 'summon', summonKind: 'clone', summonOwner: 'illusion:1' })], {
    query: {
      conditionMultiplier: (_name, at, application) => {
        sources.push([at, application.actorType]);
        return 1;
      }
    }
  });
  assert.deepEqual(sources, [
    [1, 'player'],
    [1, 'summon']
  ]);
});

// Mutable state changes distinguish chronological sampling from replaying old timestamps at payout.
test('expiry samples current stats and retains the partial damage until the whole-second payout', () => {
  for (const output of ['detailed', 'score']) {
    let conditionDamage = 0;
    let multiplier = 1;
    const samples = [];
    const result = resolve(
      [
        condition(0, { condition: 'Burning', duration: 0.52, eventOrder: 0 }),
        ...[0.2, 0.36, 0.8].map((at, index) => ({
          type: 'buff',
          at,
          source: 'Player',
          sourceId: `change-${index}`,
          actorType: 'player',
          kind: 'might',
          stacks: 1,
          duration: 1,
          eventOrder: index + 1
        }))
      ],
      {
        output,
        end: 1,
        query: {
          statsAt: () => ({ conditionDamage }),
          conditionMultiplier: (_condition, at, _application, ctx) => {
            samples.push([at, ctx.totals.condition]);
            return multiplier;
          }
        },
        reactions: {
          'buff.applied': (_ctx, event) => {
            if (event.at === 0.2) conditionDamage = 1000;
            else if (event.at === 0.36) multiplier = 2;
            else {
              conditionDamage = 9999;
              multiplier = 99;
            }
          }
        }
      }
    );
    // Expiry at 0.52s samples 572 damage/s for the full 0.52s; changes at 0.8s cannot alter it.
    assert.equal(result.conditionDamage, 297);
    assert.deepEqual(samples, [[0.52, 0]]);
  }
});

test('all owners sample a whole-second boundary before any condition packet changes target health', () => {
  const sampledTotals = [];
  const payouts = [];
  resolve(
    [
      condition(0, { duration: 2 }),
      condition(0, { duration: 2, actorType: 'summon', independentConditionOwner: true, summonOwner: 'pet' })
    ],
    {
      query: {
        conditionMultiplier: (_condition, at, _application, ctx) => {
          if (at === 1) sampledTotals.push(ctx.totals.condition);

          return ctx.totals.condition === 0 ? 1 : 2;
        }
      },
      reactions: { 'condition-tick.resolved': (_ctx, _event, { resolved }) => payouts.push(resolved.damage) }
    }
  );
  assert.deepEqual(sampledTotals, [0, 0]);
  assert.deepEqual(payouts, [30, 30, 59, 59]);
});

test('environment conditions sample target modifiers at the whole-second pulse', () => {
  let vulnerability = 0;
  const result = resolve(
    [0.2, 0.52].map((at, index) => ({
      type: 'buff',
      at,
      source: 'Player',
      sourceId: 'vulnerability-change',
      actorType: 'player',
      kind: 'might',
      stacks: 1,
      duration: 1,
      eventOrder: index
    })),
    {
      end: 1,
      target: { conditions: { Bleeding: 1 } },
      query: { vulnerabilityStacksAt: () => vulnerability },
      reactions: {
        'buff.applied': (_ctx, event) => {
          vulnerability = event.at === 0.2 ? 25 : 0;
        }
      }
    }
  );
  // Vulnerability ended before the sample at 1s, so the pulse uses the unmodified rate.
  assert.equal(result.environmentDamage, 22);
  assert.equal(result.conditionDamage, 0);
});

// Retirement uses queue order at a payout timestamp, including calls made inside another owner's settlement reaction.
test('same-time companion retirement preserves completed payouts and cancels later owner payouts', () => {
  for (const output of ['score', 'detailed']) {
    for (const mode of ['ordinary', 'player-first', 'pet-first']) {
      const paid = [];
      let pet;
      const playerCondition = condition(0, { sourceId: 'player', duration: 1 });
      const petCondition = condition(0, {
        sourceId: 'pet',
        actorType: 'summon',
        independentConditionOwner: true,
        summonOwner: 'retiring-pet',
        duration: 3
      });
      const retire = (runtime, at) => {
        paid.push('retire');
        runtime.combat.retireCompanion('retiring-pet', at);
        assert.equal(runtime.combat.targetConditionStacks('Bleeding', at), 0);
      };

      resolve(
        [
          ...(mode === 'pet-first' ? [petCondition, playerCondition] : [playerCondition, petCondition]),
          ...(mode === 'ordinary'
            ? [
                {
                  type: 'buff',
                  at: 1,
                  priority: -1000,
                  source: 'Player',
                  sourceId: 'retire',
                  actorType: 'player',
                  kind: 'might',
                  stacks: 1,
                  duration: 1
                }
              ]
            : [])
        ],
        {
          output,
          end: 3,
          reactions: {
            'condition.applied': (_runtime, event) => {
              if (event.sourceId === 'pet') pet = event;
            },
            'condition-tick.resolved': (runtime, event, { resolved }) => {
              for (const { application } of resolved.contributions) paid.push(application.sourceId);

              if (
                mode !== 'ordinary' &&
                resolved.contributions.some(({ application }) => application.sourceId === 'player')
              ) {
                retire(runtime, event.at);
              }
            },
            'buff.applied': (runtime, event) => {
              if (event.sourceId === 'retire') retire(runtime, event.at);
            }
          }
        }
      );
      assert.deepEqual(
        paid,
        mode === 'ordinary'
          ? ['player', 'pet', 'retire']
          : mode === 'pet-first'
            ? ['pet', 'player', 'retire']
            : ['player', 'retire']
      );
      assert.equal(pet.removedAt, 1);
      assert.equal(pet.damage > 0, mode !== 'player-first');
    }
  }
});

// Offset payouts preserve expiry remainders, first-damage reporting, and one shared player/environment phase.
test('condition offsets pay expired exposure once at the shared observation boundary', () => {
  for (const firstHit of [0, 0.28, 0.68, 1]) {
    const events = [
      { type: 'damage', at: firstHit, actorType: 'player', source: 'Player', sourceId: 'opening', flatDamage: 1 },
      condition(firstHit + 0.2, { duration: 0.2 })
    ];
    const boundary = firstHit + 0.68;
    const settings = { conditionTickOffsetMs: 320, target: { conditions: { Bleeding: 1 } } };
    const before = resolve(events, { ...settings, end: boundary - 0.04 });
    const paid = resolve(events, { ...settings, end: boundary });
    const after = resolve(events, { ...settings, end: boundary + 1 });
    assert.equal(before.conditionDamage, 0, 'expired exposure waits for payout');
    assert.ok(paid.conditionDamage > 0);
    assert.equal(paid.conditionDamage, after.conditionDamage, 'expired exposure pays only once');
    assert.equal(paid.dpsStartTime, firstHit, 'offset does not move DPS start');
    assert.ok(paid.environmentDamage > before.environmentDamage, 'ambient conditions share the payout boundary');
    assert.ok(Math.abs(paidStackSeconds(applications(paid)[0]) - 0.2) < 1e-9);
  }
});

// Moving the pull preserves player and ambient payouts at the same elapsed fight time.
test('preparation time cannot shift the condition clock past a combat marker', () => {
  for (const offset of [0, 320]) {
    const replay = (start) =>
      resolve([condition(start, { duration: 1.4 })], {
        combatStartTime: start,
        conditionTickOffsetMs: offset,
        end: start + 2,
        target: { conditions: { Bleeding: 1 } }
      });
    const baseline = replay(0);
    const delayed = replay(2.84);
    assert.equal(Math.round((delayed.firstHitTime - 2.84) * 1000), 1000 - offset);
    assert.equal(delayed.conditionDamage, baseline.conditionDamage);
    assert.ok(baseline.environmentDamage > 0);
    assert.equal(delayed.environmentDamage, baseline.environmentDamage);
    const authored = resolve([condition(2.84, { duration: 1.4 })], {
      rotation: [{ type: 'wait', durationMs: 2840 }, { type: 'combat-start' }, { type: 'wait', durationMs: 2000 }],
      end: 4.84,
      conditionTickOffsetMs: offset,
      target: { conditions: { Bleeding: 1 } }
    });
    assert.equal(authored.firstHitTime, delayed.firstHitTime);
    assert.equal(authored.conditionDamage, delayed.conditionDamage);
    assert.equal(authored.environmentDamage, delayed.environmentDamage);
  }
});

// A condition-only opener already owns a running pulse batch; starting DPS must retain every owner's accrual.
test('offset condition-only combat entry preserves simultaneous owners and expiry remainders', () => {
  const events = [
    condition(0.2, { duration: 1.4, sourceId: 'player' }),
    condition(0.2, {
      duration: 1.4,
      sourceId: 'pet',
      actorType: 'summon',
      independentConditionOwner: true,
      summonOwner: 'pet'
    })
  ];
  const result = resolve(events, { conditionTickOffsetMs: 320, end: 2.68 });
  for (const application of applications(result)) {
    assert.ok(Math.abs(paidStackSeconds(application) - 1.4) < 1e-9, application.sourceId);
  }

  assert.equal(result.dpsStartTime, 0.68);
  assert.equal(result.warnings.length, 0);
});

// Exposure before the opening strike never funds a later payout, including a strike on the provisional phase.
test('offset strike openers discard earlier exposure on matching and shifted phases', () => {
  for (const firstHit of [0.96, 1, 1.04]) {
    const result = resolve(
      [
        condition(0.7, { duration: 3 }),
        { type: 'damage', at: firstHit, actorType: 'player', source: 'Player', sourceId: 'opening', flatDamage: 1 }
      ],
      { conditionTickOffsetMs: 320, end: 6 }
    );
    assert.equal(result.dpsStartTime, firstHit);
    assert.ok(Math.abs(paidStackSeconds(applications(result)[0]) - (3.72 - firstHit)) < 1e-9, String(firstHit));
  }
});
