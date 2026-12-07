import assert from 'node:assert/strict';
import test from 'node:test';

import { RELIC_IDS } from '#gw2/platform/equipment/relics/data.js';
import { relicStrikeMultiplier } from '#gw2/platform/equipment/relics/query.js';
import { simulateGw2 } from '#gw2/platform/simulation/simulate.js';
import { createCanonicalCatalog } from '#gw2/platform/skills/catalog.js';
import { migrateGuardianBuild, validateGuardianBuild } from '#gw2/professions/guardian/build/build.js';
import { captureEffectEmissions } from '#tests/helpers/effect-emission.js';
import { observedRuntime, observeGw2Runtime } from '#tests/helpers/observed-runtime.js';
import { defineTestProfession } from '#tests/helpers/profession.js';
import { assertFlooredDamageMultiplier } from '#tests/helpers/rounded-damage.js';

// Minimal slot casts exercise live completion and activation timing without profession mechanics.
const slotProfession = defineTestProfession({
  id: 'slot-relic-fixture',
  name: 'Slot Relic Fixture',
  catalog: createCanonicalCatalog({
    skills: [
      ...['Heal', 'Elite', 'Utility'].flatMap((type, index) => [
        { id: 940000 + index * 2, name: type, type, castTimeMs: 500, effects: [] },
        { id: 940001 + index * 2, name: 'Instant ' + type, type, castTimeMs: 0, effects: [] }
      ]),
      {
        id: 940010,
        name: 'Strike',
        type: 'Weapon',
        weapon: 'Sword',
        castTimeMs: 0,
        effects: [{ type: 'strike', coefficient: 1 }]
      },
      { id: 940011, name: 'Control', type: 'Utility', castTimeMs: 0, effects: [{ type: 'control' }] },
      { id: 940012, name: 'Cantrip', type: 'Utility', skillFamily: 'Cantrip', castTimeMs: 500, effects: [] }
    ]
  })
});

// A profession-neutral fixture verifies that completed cantrips own the buff, including refresh and expiry.
test('Deadeye relic follows player cantrip completions independently of profession', () => {
  const rotation = [
    'Strike',
    { type: 'cast', skillId: 940012, interruptAfterMs: 0 },
    'Strike',
    'Cantrip',
    'Strike',
    { type: 'wait', durationMs: 4000 },
    'Cantrip',
    'Strike',
    { type: 'wait', durationMs: 8000 },
    'Strike'
  ];
  const run = (relic) =>
    observeGw2Runtime({
      profession: slotProfession.runtimeFor({ relic }),
      config: { relic },
      rotation
    });
  const result = run('Deadeye');
  const baseline = run('');
  assert.deepEqual(result.warnings, []);
  const hits = (simulation) => simulation.resolvedEvents.filter((event) => event.type === 'damage');
  const actual = hits(result);
  const expected = hits(baseline);
  for (const [index, multiplier] of [1, 1, 1.1, 1.1, 1.1].entries())
    assertFlooredDamageMultiplier(actual[index].damage, expected[index].damage, multiplier);
  const procs = result.procSteps.filter((step) => step.skill === 'Relic of the Deadeye');
  assert.equal(procs.length, 2);
  for (const proc of procs) {
    assert.equal(proc.expiresAt % 40, 0);
    assert.ok(proc.expiresAt - proc.start >= 8000 && proc.expiresAt - proc.start < 8040);
  }

  const completed = result.events.find(
    (event) => event.type === 'action' && event.skillId === 940012 && !event.cancelled
  );
  assert.equal(procs[0].start, completed.endsAt * 1000);

  const ctx = observedRuntime(result);
  const until = ctx.liveEffects.queries.buffApplications('relic-deadeye').at(-1).expiresAt;
  ctx.relic.completed(ctx, { type: 'action', at: 100, skillId: 940012, actorType: 'summon' });
  assert.equal(ctx.liveEffects.queries.buffApplications('relic-deadeye').at(-1).expiresAt, until);
  assert.equal(relicStrikeMultiplier(ctx, { at: until - 0.001, actorType: 'summon' }), 1);
  assert.equal(relicStrikeMultiplier(ctx, { at: until - 0.001, actorType: 'effect', ownerActorType: 'player' }), 1.1);
  assert.equal(relicStrikeMultiplier(ctx, { at: until + 0.000001, actorType: 'player' }), 1);
});

// Explicit preparation carries independent relic windows without qualifying equipment casts.
test('precast commands persist independently of equipped relics', () => {
  const rotation = [
    { type: 'precast', relic: 'Director', durationMs: 2500 },
    { type: 'precast', relic: 'Claw' }
  ];
  const build = migrateGuardianBuild({ relic: 'Thief', rotation });
  assert.equal(validateGuardianBuild(build).valid, true);
  assert.deepEqual(migrateGuardianBuild(JSON.parse(JSON.stringify(build))).rotation, rotation);
  assert.equal(build.relic, 'Thief');
});

test('prepared relics combine and expire without reactivating from unequipped triggers', () => {
  const config = { relic: 'Thief', target: { conditions: { Vulnerability: 1 } } };
  const rotation = [
    '__combat_start',
    'Strike',
    { type: 'wait', durationMs: 9000 },
    'Heal',
    'Elite',
    'Control',
    'Strike'
  ];
  const prepared = simulateGw2({
    profession: slotProfession,
    config,
    rotation: [
      { type: 'precast', relic: 'Director' },
      { type: 'precast', relic: 'Mount Balrior' },
      { type: 'precast', relic: 'Claw' },
      { type: 'precast', relic: 'Fireworks' },
      ...rotation
    ]
  });
  const baseline = simulateGw2({ profession: slotProfession, config, rotation });
  const hits = (result) =>
    result.resolvedEvents.filter((event) => event.type === 'damage' && event.skillName === 'Strike');
  assert.deepEqual(prepared.warnings, []);
  assert.ok(hits(prepared)[0].damage > hits(baseline)[0].damage);
  assert.equal(hits(prepared)[1].damage, hits(baseline)[1].damage);
  assert.equal(prepared.procSteps.filter((step) => step.type === 'relic_proc').length, 4);
});

test('precast commands respect combat entry order even at the same timestamp', () => {
  const precast = { type: 'precast', relic: 'Brawler' };
  const before = simulateGw2({ profession: slotProfession, rotation: [precast, '__combat_start', 'Strike'] });
  const after = simulateGw2({ profession: slotProfession, rotation: ['__combat_start', precast, 'Strike'] });
  const automatic = simulateGw2({ profession: slotProfession, rotation: ['Strike', precast] });
  assert.deepEqual(before.warnings, []);
  for (const result of [after, automatic]) {
    assert.ok(result.steps.some((step) => step.invalid));
    assert.match(result.warnings.map((warning) => warning.message).join(' '), /before Combat Start/);
    assert.equal(result.procSteps.length, 0);
  }
});

test('remaining precast duration elapses through waits before combat', () => {
  const config = { relic: 'Thief' };
  const result = simulateGw2({
    profession: slotProfession,
    config,
    rotation: [
      { type: 'precast', relic: 'Brawler', durationMs: 1000 },
      { type: 'wait', durationMs: 2000 },
      '__combat_start',
      'Strike'
    ]
  });
  const baseline = simulateGw2({ profession: slotProfession, config, rotation: ['__combat_start', 'Strike'] });
  assert.equal(result.strikeDamage, baseline.strikeDamage);
});

for (const [relic, skillType, cooldown] of [
  ['Director', 'Heal', 15000],
  ['Mount Balrior', 'Elite', 30000]
]) {
  test(relic + ' shares the prepared cooldown with equipped triggers', () => {
    const config = { relic, target: { conditions: { Vulnerability: 1 } } };
    const result = observeGw2Runtime({
      profession: slotProfession.runtimeFor(config),
      config,
      rotation: [
        { type: 'precast', relic },
        '__combat_start',
        'Instant ' + skillType,
        { type: 'wait', durationMs: cooldown + 100 },
        'Instant ' + skillType,
        { type: 'wait', durationMs: 2000 }
      ]
    });
    assert.deepEqual(result.warnings, []);
    assert.equal(result.procSteps.filter((step) => step.type === 'relic_proc').length, 2);
    const runtime = observedRuntime(result);
    const emissions = captureEffectEmissions();
    runtime.effects = emissions.effects;
    runtime.relic.completed(runtime, { type: 'action', at: 100, skillType, actorType: 'summon' });
    assert.deepEqual(emissions.events, []);
  });
}

test('Director preparation grants only the buff, without preloading target conditions', () => {
  const result = simulateGw2({
    profession: slotProfession,
    rotation: [{ type: 'precast', relic: 'Director' }, '__combat_start', 'Strike']
  });
  assert.equal(
    result.resolvedEvents.filter(
      (event) => event.type === 'condition' && event.sourceId === 'relic.' + RELIC_IDS.DIRECTOR
    ).length,
    0
  );
});
