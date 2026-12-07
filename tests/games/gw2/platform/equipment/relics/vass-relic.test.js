// Minimal casts isolate charge preparation, consumption, expiry, and ownership across the combat marker.
import assert from 'node:assert/strict';
import test from 'node:test';

import { RELIC_IDS } from '#gw2/platform/equipment/relics/data.js';
import { createRelicRuntime } from '#gw2/platform/equipment/relics/runtime.js';
import { simulateGw2 } from '#gw2/platform/simulation/simulate.js';
import { createCanonicalCatalog } from '#gw2/platform/skills/catalog.js';
import { migrateGuardianBuild, validateGuardianBuild } from '#gw2/professions/guardian/build/build.js';
import { captureEffectEmissions } from '#tests/helpers/effect-emission.js';
import { observedRuntime, observeGw2Runtime } from '#tests/helpers/observed-runtime.js';
import { defineTestProfession } from '#tests/helpers/profession.js';

const profession = defineTestProfession({
  id: 'vass-fixture',
  name: 'Vass fixture',
  catalog: createCanonicalCatalog({
    skills: [
      { id: 950001, name: 'Heal', type: 'Heal', castTimeMs: 0, effects: [] },
      { id: 950002, name: 'Elixir', type: 'Utility', skillFamily: 'Elixir', castTimeMs: 0, effects: [] },
      { id: 950003, name: 'Healing elixir', type: 'Heal', skillFamily: 'Elixir', castTimeMs: 0, effects: [] },
      { id: 950004, name: 'Utility', type: 'Utility', castTimeMs: 0, effects: [] },
      {
        id: 950005,
        name: 'Strike',
        type: 'Weapon',
        weapon: 'Sword',
        castTimeMs: 0,
        effects: [{ type: 'strike', coefficient: 1 }]
      }
    ]
  })
});

const run = (rotation, config = { relic: 'Thief' }) => simulateGw2({ profession, rotation, config });
const poison = (result) =>
  result.resolvedEvents.filter((event) => event.type === 'condition' && event.sourceId === 'relic.' + RELIC_IDS.VASS);
const strikes = (count) => Array.from({ length: count }, () => 'Strike');
const precast = { type: 'precast', relic: 'Vass' };

// Interleaved runtimes must consume their own pools and distinguish unused effects from exhausted ones.
test('Vass charge pools are isolated between relic instances', () => {
  const first = createRelicRuntime('Thief', ['Vass']);
  const second = createRelicRuntime('Thief', ['Vass']);
  const unused = createRelicRuntime('Thief', ['Vass']);
  const emissions = captureEffectEmissions();
  const context = { effects: emissions.effects };
  const hit = { type: 'damage', at: 1, actorType: 'player' };

  first.prepare(context, { ...precast, charges: 1 }, { at: 0 });
  second.prepare(context, { ...precast, charges: 2 }, { at: 0 });
  first.afterHit(context, hit);
  unused.afterHit(context, hit);

  assert.equal(emissions.events.filter((event) => event.type === 'condition').length, 1);
  assert.equal(first.observeEffects(1)[0].windows.length, 0);
  assert.equal(second.observeEffects(1)[0].windows.length, 2);
  assert.deepEqual(unused.observeEffects(1), []);

  second.afterHit(context, hit);
  assert.equal(second.observeEffects(1)[0].windows.length, 1);
  assert.equal(first.observeEffects(1)[0].windows.length, 0);
});

test('Vass charges persist in rotation commands and survive unequipping', () => {
  const rotation = [{ ...precast, charges: 5, durationMs: 8000 }, { type: 'combat-start' }];
  const build = migrateGuardianBuild({ relic: 'Thief', rotation });
  assert.equal(validateGuardianBuild(build).valid, true);
  assert.deepEqual(migrateGuardianBuild(JSON.parse(JSON.stringify(build))).rotation, rotation);
  const result = run([...rotation, ...strikes(6), 'Heal', 'Elixir', 'Strike']);
  assert.deepEqual(result.warnings, []);
  assert.equal(poison(result).length, 5);
  assert.ok(poison(result).every((event) => event.ownerActorType === 'player'));
});

test('Vass preserves independent expiry and consumes charges once', () => {
  const result = run([
    precast,
    { type: 'wait', durationMs: 6000 },
    precast,
    { type: 'wait', durationMs: 5000 },
    '__combat_start',
    ...strikes(4)
  ]);
  assert.equal(poison(result).length, 3);
  assert.equal(poison(run([precast, { type: 'wait', durationMs: 11000 }, '__combat_start', 'Strike'])).length, 0);
});

test('equipped Vass shares healing recharge while elixirs bypass it', () => {
  const result = run([precast, '__combat_start', 'Heal', 'Elixir', 'Healing elixir', ...strikes(10)], {
    relic: 'Vass'
  });
  assert.equal(poison(result).length, 9);
  const recharged = run([precast, '__combat_start', { type: 'wait', durationMs: 11000 }, 'Heal', ...strikes(4)], {
    relic: 'Vass'
  });
  assert.equal(poison(recharged).length, 3);
});

test('Vass caps stored charges and excludes summon or off-target strikes', () => {
  const capped = run([{ ...precast, charges: 25 }, precast, '__combat_start', ...strikes(26)]);
  assert.equal(poison(capped).length, 25);
  const config = { relic: 'Thief' };
  const result = observeGw2Runtime({
    profession: profession.runtimeFor(config),
    config,
    rotation: [precast, '__combat_start']
  });
  const runtime = observedRuntime(result);
  const emissions = captureEffectEmissions();
  runtime.effects = emissions.effects;
  for (const actorType of ['summon', 'effect'])
    runtime.relic.afterHit(runtime, { type: 'damage', at: 1, actorType, ownerActorType: 'player' });
  runtime.relic.afterHit(runtime, { type: 'damage', at: 1, actorType: 'player', offTarget: true });
  assert.equal(emissions.events.length, 0);
  for (let index = 0; index < 4; index++)
    runtime.relic.afterHit(runtime, { type: 'damage', at: 1, actorType: 'player' });
  assert.equal(emissions.events.length, 3);
  assert.equal(runtime.relic.observeEffects(1)[0].windows.length, 0);
});
