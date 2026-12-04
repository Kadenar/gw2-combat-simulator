import assert from 'node:assert/strict';
import test from 'node:test';

import { applyBalanceProfilePatch } from '#gw2/integrations/patches/authoring/patches.js';
import { gw2CooldownReadyAt } from '#gw2/platform/combat/action-tick.js';
import {
  ELEMENTALIST_ATTUNEMENT_SKILL_IDS,
  ELEMENTALIST_OVERLOAD_SKILL_IDS,
  ELEMENTALIST_TRAIT_IDS as TRAIT
} from '#gw2/professions/elementalist/data/ids.js';
import { elementalistProfession } from '#gw2/professions/elementalist/profession.js';
import { tempestHooks } from '#gw2/professions/elementalist/specializations/tempest/hooks.js';
import { runElementalist, runNative } from '#tests/helpers/elementalist-simulation.js';
import { observedRuntime } from '#tests/helpers/observed-runtime.js';

// An isolated overload must generate Burning Bolts from its own field while channeling.
test('Overload Fire supplies its own field for channel finishers', () => {
  const id = ELEMENTALIST_OVERLOAD_SKILL_IDS.Fire;
  const result = runElementalist([{ type: 'cast', skillId: id }], {
    specialization: 'Tempest',
    startAttunement: 'Fire',
    selectedTraitIds: [],
    permanentComboField: 'none'
  });
  const action = result.events.find((event) => event.type === 'action' && event.skillId === id);
  const combos = result.resolvedEvents.filter((event) => event.type === 'combo' && event.skillId === id);

  assert.deepEqual(result.warnings, []);
  assert.ok(combos.length > 0);
  assert.ok(
    combos.every(
      (event) =>
        event.name === 'Burning Bolts' &&
        event.fieldSourceId === id &&
        event.activationId === action.activationId &&
        event.at >= action.at &&
        event.at < action.endsAt
    )
  );
  assert.ok(result.breakdown.some((entry) => entry.name === 'Burning Bolts' && entry.conditionDamage > 0));
});

// Overload and attunement hold the same remaining work as actual Alacrity applications change.
test('Tempest attunement lockouts keep overload recharge unchanged by temporary Alacrity', () => {
  for (const element of ['Fire', 'Water', 'Air', 'Earth']) {
    const overloadId = ELEMENTALIST_OVERLOAD_SKILL_IDS[element],
      attunementId = ELEMENTALIST_ATTUNEMENT_SKILL_IDS[element];
    const other = element === 'Fire' ? 'Water' : 'Fire';
    let first, second;
    const grant = (at, duration) => ({
      at,
      run: (runtime) =>
        runtime.effects.emit({
          kind: 'packet',
          event: {
            type: 'buff',
            kind: 'alacrity',
            at,
            duration,
            stacks: 1,
            source: 'fixture',
            sourceId: 'fixture',
            actorType: 'player'
          }
        })
    });
    const result = runElementalist(
      [
        '__combat_start',
        { type: 'wait', durationMs: 5000 },
        overloadId,
        { type: 'wait', durationMs: 6000 },
        ELEMENTALIST_ATTUNEMENT_SKILL_IDS[other],
        attunementId
      ],
      { specialization: 'Tempest', startAttunement: element, boons: {} },
      {
        timeline: [
          grant(5, 8),
          {
            at: 10,
            run: (r) => {
              first = r.cooldownController.readyAt(overloadId);
              assert.equal(r.cooldownController.readyAt(attunementId), first, element);
            }
          },
          grant(14, 4),
          {
            at: 14.001,
            run: (r) => {
              second = r.cooldownController.readyAt(overloadId);
              assert.equal(r.cooldownController.readyAt(attunementId), second, element);
            }
          }
        ]
      }
    );
    assert.deepEqual(result.warnings, []);
    assert.equal(second, first, element);
    assert.equal(result.events.findLast((e) => e.type === 'action').at, gw2CooldownReadyAt(second));
  }
});

// A completed overload cannot shorten a longer recharge already owned by the attunement.
test('Tempest overload completion preserves a longer attunement lockout', () => {
  const id = ELEMENTALIST_ATTUNEMENT_SKILL_IDS.Fire;
  const result = runElementalist(
    [ELEMENTALIST_OVERLOAD_SKILL_IDS.Fire],
    { specialization: 'Tempest', startAttunement: 'Fire', boons: {} },
    { initialize: (r) => r.cooldownController.startRecharge(r.helpers.skillsById.get(id), 0, 60) }
  );
  assert.deepEqual(result.warnings, []);
  assert.equal(observedRuntime(result).cooldownController.readyAt(id), 48);
  assert.deepEqual(observedRuntime(result).cooldownController.rechargeFor(id), { workAnchorAt: 0, work: 60 });
});

// A two-skill rotation isolates the instant-cast scheduling rule without
// depending on the composition or indices of a saved full rotation.
test('delayed Tempest shouts do not advance the serial rotation lane', () => {
  const result = runElementalist(['Feel the Burn!', 'Scorching Shot'], {
    specialization: 'Tempest',
    primaryWeapon: 'Pistol',
    startAttunement: 'Fire'
  });
  const [shout, followingSerialCast] = result.steps;

  assert.equal(shout.skillName, 'Feel the Burn!');
  assert.equal(followingSerialCast.skillName, 'Scorching Shot');
  assert.equal(followingSerialCast.start, shout.start);
  assert.equal(
    result.warnings.some(({ message: warning }) => warning.includes('Feel the Burn!')),
    false
  );
});

test('overload dwell uses permanent Alacrity and Lucid Singularity follows hit timing', () => {
  const result = runNative({
    lines: [['Fire'], ['Air'], ['Tempest', '1-2-2']],
    rotation: [1000, 'Fire Attunement', 'Overload Fire'],
    startAttunement: 'Air'
  });

  const attunement = result.events.find((event) => event.type === 'elementalist.attunement' && event.to === 'Fire');
  const overload = result.events.find((event) => event.type === 'action' && event.skillName === 'Overload Fire');
  const alacrity = result.events.filter((event) => event.type === 'buff' && event.sourceId === TRAIT.LUCID_SINGULARITY);

  // Permanent Alacrity reduces the six-second dwell; the trait rewards hits and completion.
  assert.ok(Math.abs(overload.at - attunement.at - 4.8) < 0.001);
  const hits = result.events.filter((event) => event.type === 'damage' && event.skillName === 'Overload Fire');
  assert.ok(alacrity.length > 1);
  assert.ok(alacrity.every((buff) => hits.some((hit) => hit.at === buff.at) || buff.at === overload.endsAt));
  assert.ok(alacrity.at(-1).duration > alacrity[0].duration);
});

test('Tempest always starts with its initial overload available', () => {
  const result = runNative({
    lines: [['Fire'], ['Air'], ['Tempest', '3-2-1']],
    rotation: ['Overload Air'],
    startAttunement: 'Air'
  });
  const overload = result.events.find((event) => event.type === 'action' && event.skillName === 'Overload Air');

  assert.equal(overload.at, 0);
});

for (const element of ['Fire', 'Air']) {
  test(`Transcendent Tempest precedes Overload ${element}'s final channel damage`, () => {
    const skillName = `Overload ${element}`;
    const withTrait = runNative({
      lines: [['Fire'], ['Air'], ['Tempest', '3-2-1']],
      rotation: [skillName],
      startAttunement: element
    });
    const withoutTrait = runNative({
      lines: [['Fire'], ['Air'], ['Tempest', '3-2-2']],
      rotation: [skillName],
      startAttunement: element
    });
    const action = withTrait.events.find((event) => event.type === 'action' && event.skillName === skillName);
    const buff = withTrait.events.find((event) => event.type === 'buff' && event.kind === 'transcendent-tempest');
    const damageAtCompletion = (result, name) =>
      result.resolvedEvents
        .filter((event) => event.type === 'damage' && event.skillName === name)
        .sort((left, right) => left.at - right.at)
        .at(-1);
    const channelCompletionHit = (result) =>
      result.resolvedEvents.find(
        (event) => event.type === 'damage' && event.skillName === skillName && event.at === buff.at
      );
    const completionOrder = withTrait.events
      .filter((event) => ['damage', 'buff'].includes(event.type) && event.at === buff.at)
      .map((event) => event.kind || event.skillName);

    assert.deepEqual(withTrait.warnings, []);
    assert.deepEqual(withoutTrait.warnings, []);
    assert.ok(buff.at < action.endsAt);
    assert.equal(
      withTrait.events.filter((event) => event.type === 'buff' && event.kind === 'transcendent-tempest').length,
      1
    );
    assert.ok(channelCompletionHit(withTrait));
    assert.ok(channelCompletionHit(withTrait).damage > channelCompletionHit(withoutTrait).damage);
    assert.ok(completionOrder.indexOf('transcendent-tempest') < completionOrder.indexOf(skillName));

    if (element === 'Air') {
      const joltWithTrait = damageAtCompletion(withTrait, 'Lightning Jolt');
      const joltWithoutTrait = damageAtCompletion(withoutTrait, 'Lightning Jolt');
      assert.ok(buff.at <= joltWithTrait.at);
      assert.ok(joltWithTrait.damage > joltWithoutTrait.damage);
    }
  });
}

// Overloads without an early grant still emit exactly once from their successful completion.
test('Earth and Water retain completion-owned Transcendent Tempest grants', () => {
  for (const element of ['Earth', 'Water']) {
    const skillId = ELEMENTALIST_OVERLOAD_SKILL_IDS[element];
    const result = runElementalist([skillId], {
      specialization: 'Tempest',
      startAttunement: element,
      selectedTraitIds: [TRAIT.TRANSCENDENT_TEMPEST]
    });
    const action = result.events.find((event) => event.type === 'action' && event.skillId === skillId);
    const grants = result.events.filter((event) => event.type === 'buff' && event.kind === 'transcendent-tempest');
    assert.deepEqual(result.warnings, []);
    assert.equal(grants.length, 1);
    assert.equal(grants[0].at, action.endsAt);
    assert.equal(grants[0].activationId, action.activationId);
  }
});

// An attunement's entry boon must not let its stat transition overtake the finishing channel hit.
test('a tied attunement swap observes Overload Air completion damage before changing stats', () => {
  const options = {
    lines: [['Fire'], ['Air'], ['Tempest', '3-2-1']],
    startAttunement: 'Air'
  };
  const baseline = runNative({ ...options, rotation: ['Overload Air'] });
  const completion = baseline.events.find((event) => event.type === 'buff' && event.kind === 'transcendent-tempest');
  const swapped = runNative({
    ...options,
    rotation: [
      'Overload Air',
      { type: 'cast', skillId: ELEMENTALIST_ATTUNEMENT_SKILL_IDS.Fire, concurrentOffsetMs: completion.at * 1000 }
    ]
  });
  const finalHit = (result) =>
    result.resolvedEvents.find(
      (event) => event.type === 'damage' && event.skillName === 'Overload Air' && event.at === completion.at
    );
  const transition = swapped.events.find((event) => event.type === 'elementalist.attunement' && event.to === 'Fire');

  assert.deepEqual(swapped.warnings, []);
  assert.ok(transition);
  assert.equal(finalHit(swapped).damage, finalHit(baseline).damage);
  const hitIndex = swapped.events.findIndex((event) => event.eventOrder === finalHit(swapped).eventOrder);
  assert.ok(hitIndex >= 0 && hitIndex < swapped.events.indexOf(transition));
});

test('Overload Air grants separate non-critical Lightning Jolts to the player and active elemental', () => {
  const result = runNative({
    lines: [['Fire'], ['Air'], ['Tempest', '3-2-1']],
    rotation: ['Glyph of Elementals', 'Overload Air', 10000],
    startAttunement: 'Air',
    targetHealth: 0
  });
  const jolts = result.resolvedEvents.filter(
    (event) => event.type === 'damage' && event.skillName === 'Lightning Jolt'
  );
  const playerJolt = jolts.find((event) => event.actorType === 'effect');
  const elementalJolt = jolts.find((event) => event.actorType === 'summon');
  const triggeringElementalStrike = result.resolvedEvents.find(
    (event) =>
      event.type === 'damage' &&
      event.actorType === 'summon' &&
      event.skillName !== 'Lightning Jolt' &&
      event.at === elementalJolt?.at
  );

  assert.equal(jolts.length, 2);
  assert.equal(playerJolt.weaponStrengthProfileId, 'nonweapon.unequipped');
  assert.equal(playerJolt.criticalChance, 0);
  assert.equal(elementalJolt.weaponStrengthProfileId, playerJolt.weaponStrengthProfileId);
  assert.equal(elementalJolt.criticalChance, 0);
  assert.equal(elementalJolt.independentSummonStrike, true);
  assert.equal(elementalJolt.summonIgnoresBoons, true);
  assert.equal(elementalJolt.summonUsesProfessionModifiers, false);
  assert.ok(elementalJolt.at > playerJolt.at);
  assert.ok(triggeringElementalStrike);
});

// Runtime availability uses the selected profile and the trait-adjusted singularity delay.
test('patched overload dwell controls runtime availability with and without Transcendent Tempest', () => {
  const catalog = applyBalanceProfilePatch(elementalistProfession.catalog, {
    balanceProfiles: { [TRAIT.TRANSCENDENT_TEMPEST]: { fields: { duration: 5 } } }
  });
  const state = { primaryAttunement: 'Fire', attunementEnteredAt: 2 };
  const skill = catalog.skillsById.get(ELEMENTALIST_OVERLOAD_SKILL_IDS.Fire);
  for (const selectedTraitIds of [[], [TRAIT.TRANSCENDENT_TEMPEST]]) {
    const context = {
      helpers: catalog,
      config: { specialization: 'Tempest', selectedTraitIds },
      profession: { core: state },
      time: 3
    };
    const runtime = tempestHooks.availability(context, skill);

    assert.equal(runtime.ready, false);

    assert.equal(runtime.retryAt, selectedTraitIds.length ? 6 : 6.8);
  }
});
