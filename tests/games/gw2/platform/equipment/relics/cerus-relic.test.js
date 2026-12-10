/** Minimal elite casts cover Cerus eligibility, cooldown ownership, and isolated damage measurement. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { RELIC_DATA, RELIC_IDS } from '#gw2/platform/equipment/relics/data.js';
import { createRelicRuntime } from '#gw2/platform/equipment/relics/runtime.js';
import { simulateGw2 } from '#gw2/platform/simulation/simulate.js';
import { damageOccurrences } from '#gw2/platform/skill-damage/list-occurrences.js';
import { evaluateSkillDamage } from '#gw2/platform/skill-damage/measure-occurrences.js';
import { createCanonicalCatalog } from '#gw2/platform/skills/catalog.js';
import { migrateGuardianBuild, validateGuardianBuild } from '#gw2/professions/guardian/build/build.js';
import { captureEffectEmissions } from '#tests/helpers/effect-emission.js';
import { defineTestProfession } from '#tests/helpers/profession.js';

const profession = defineTestProfession({
  id: 'cerus-fixture',
  name: 'Cerus fixture',
  catalog: createCanonicalCatalog({
    skills: [
      { id: 942000, name: 'Elite', type: 'Elite', castTimeMs: 500, effects: [] },
      { id: 942001, name: 'Utility', type: 'Utility', castTimeMs: 0, effects: [] }
    ]
  })
});
const run = (rotation, config = {}) => simulateGw2({ profession, rotation, config: { relic: 'Cerus', ...config } });
const hits = (result) =>
  result.resolvedEvents.filter((event) => event.type === 'damage' && event.sourceId === `relic.${RELIC_IDS.CERUS}`);

test('Cerus ignores non-player, interrupted, and unrelated completions without consuming cooldown', () => {
  const relic = createRelicRuntime('Cerus');
  const captured = captureEffectEmissions();
  const ctx = { effects: captured.effects };
  const elite = { type: 'action', at: 1, skillType: 'Elite', skillName: 'Elite', actorType: 'player' };
  for (const overrides of [
    { actorType: 'summon' },
    { actorType: 'effect', ownerActorType: 'player' },
    { cancelled: true },
    { skillType: 'Utility' }
  ])
    relic.completed(ctx, { ...elite, ...overrides });
  assert.deepEqual(captured.events, []);
  relic.completed(ctx, elite);
  assert.equal(captured.announcements.length, 1);
  relic.completed(ctx, { ...elite, at: elite.at + RELIC_DATA.Cerus.cooldown - 0.1 });
  assert.equal(captured.announcements.length, 1);
  relic.completed(ctx, { ...elite, at: elite.at + RELIC_DATA.Cerus.cooldown });
  assert.equal(captured.announcements.length, 1);
  relic.completed(ctx, { ...elite, at: elite.at + RELIC_DATA.Cerus.cooldown + 0.001 });
  assert.equal(captured.announcements.length, 2);
});

// Preparation starts the eye and its cooldown while Combat Start still gates target damage.
test('Cerus activates before Combat Start and carries pending hits and cooldown into combat', () => {
  const result = run([
    'Elite',
    { type: 'wait', durationMs: 2000 },
    '__combat_start',
    'Elite',
    { type: 'wait', durationMs: 10000 }
  ]);
  assert.deepEqual(result.warnings, []);
  const procs = result.procSteps.filter((step) => step.type === 'relic_proc');
  assert.equal(procs.length, 1);
  assert.ok(procs[0].start < result.combatStartTime * 1000);
  assert.ok(hits(result).length > 0);
  assert.ok(hits(result).every((event) => event.at >= result.combatStartTime));

  // An eye that finishes during preparation must not restart when combat begins.
  const expired = run([
    'Elite',
    { type: 'wait', durationMs: 10000 },
    '__combat_start',
    'Elite',
    { type: 'wait', durationMs: 10000 }
  ]);
  assert.deepEqual(expired.warnings, []);
  assert.equal(expired.procSteps.filter((step) => step.type === 'relic_proc').length, 1);
  assert.deepEqual(hits(expired), []);
});

// A precast eye keeps striking after the swap to the combat relic; a shorter remaining lifetime drops earlier strikes.
test('precast Cerus strikes in combat while unequipped and shares cooldown when equipped', () => {
  const precast = { type: 'precast', relic: 'Cerus' };
  const rotation = [precast, { type: 'combat-start' }];
  const build = migrateGuardianBuild({ relic: 'Thief', rotation });
  assert.equal(validateGuardianBuild(build).valid, true);
  assert.deepEqual(migrateGuardianBuild(JSON.parse(JSON.stringify(build))).rotation, rotation);

  const wait = { type: 'wait', durationMs: 10000 };
  const full = run([precast, '__combat_start', wait], { relic: 'Thief' });
  assert.deepEqual(full.warnings, []);
  assert.ok(hits(full).length > 0);
  assert.ok(hits(full).every((event) => event.ownerActorType === 'player' && event.damage > 0));

  const partial = run([{ ...precast, durationMs: 3000 }, '__combat_start', wait], { relic: 'Thief' });
  assert.ok(hits(partial).length > 0);
  assert.ok(hits(partial).length < hits(full).length);

  // Preparation consumes the equipped relic's cooldown, so an opening elite cannot summon a second eye.
  const equipped = run([precast, '__combat_start', 'Elite', wait]);
  assert.deepEqual(equipped.warnings, []);
  assert.equal(equipped.procSteps.filter((step) => step.type === 'relic_proc').length, 1);
});

test('Cerus activates after a completed elite and keeps its own player-owned damage attribution', () => {
  const result = run([
    '__combat_start',
    { type: 'cast', skillId: 942000, interruptAfterMs: 0 },
    'Utility',
    'Elite',
    { type: 'wait', durationMs: 10000 }
  ]);
  assert.deepEqual(result.warnings, []);
  const procs = result.procSteps.filter((step) => step.type === 'relic_proc');
  assert.equal(procs.length, 1);
  assert.ok(hits(result).length > 0);
  for (const event of hits(result)) {
    assert.equal(event.actorType, 'effect');
    assert.equal(event.ownerActorType, 'player');
    assert.equal(event.triggeredBy, 'Elite');
    assert.ok(event.at * 1000 >= procs[0].start);
    assert.ok(event.damage > 0);
  }

  assert.deepEqual(hits(run(['__combat_start', 'Elite', { type: 'wait', durationMs: 10000 }], { relic: '' })), []);
  const build = migrateGuardianBuild(JSON.parse(JSON.stringify({ relic: 'Cerus' })));
  assert.equal(build.relic, 'Cerus');
  assert.equal(validateGuardianBuild(build).valid, true);
});

test('Cerus damage preview selects the equipped relic without mutating the saved configuration', () => {
  const config = { relic: 'Cerus', boons: { quickness: 1 } };
  const original = structuredClone(config);
  const occurrences = damageOccurrences(profession.runtimeFor(config), config).filter(
    (entry) => entry.effect.kind === 'relic'
  );
  assert.equal(occurrences.length, 1);
  assert.equal(occurrences[0].effect.id, RELIC_IDS.CERUS);
  const result = evaluateSkillDamage({ config, occurrences }, profession);
  assert.equal(result.occurrences[0].status, 'measured');
  assert.deepEqual(config, original);
  assert.deepEqual(
    damageOccurrences(profession.runtimeFor({}), {}).filter((entry) => entry.effect.kind === 'relic'),
    []
  );
});
