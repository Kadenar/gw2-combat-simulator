import assert from 'node:assert/strict';
import test from 'node:test';

import { buildChartSeries } from '#gw2/app/results/charts/time-series-model.js';
import { skillBreakdownRows } from '#gw2/app/results/skill-breakdown.js';
import { baseAttributeInputs } from '#gw2/platform/attributes/inputs.js';
import { createGw2ComboController } from '#gw2/platform/combos/resolution.js';
import { RELIC_IDS } from '#gw2/platform/equipment/relics/data.js';
import { createSimulationRandom } from '#kernel/core/simulation-random.js';
import { resolveTestGw2Events } from '#tests/helpers/gw2-resolver.js';

const query = {
  statsAt: () => ({
    power: 1000,
    precision: 1000,
    toughness: 1000,
    vitality: 1000,
    ferocity: 0,
    conditionDamage: 1000,
    expertise: 0,
    concentration: 0,
    healingPower: 0
  }),
  critical: () => ({ chance: 0.05, damage: 1.5 }),
  strikeMultiplier: () => 1,
  conditionMultiplier: () => 1,
  conditionDurationMultiplier: () => 1,
  activeWeaponSetAt: () => 1
};

const helpers = {
  conditionName: (name) => name,
  skills: [],
  skillsById: new Map(),
  weaponStrength: () => 1000
};

function field(fieldId, fieldType, at = 0, expiresAt = 5) {
  return {
    type: 'combo_field',
    at,
    source: `${fieldType} Field`,
    sourceId: `${fieldType.toLowerCase()}.field`,
    actorType: 'effect',
    fieldId,
    fieldType,
    expiresAt,
    ownerId: 'fixture',
    ownerActorType: 'player'
  };
}

function finisher(attemptId, fieldId, overrides = {}) {
  return {
    type: 'combo_finisher',
    at: 1,
    effectAt: 1,
    source: 'Fixture Finisher',
    sourceId: 'fixture.finisher',
    actorType: 'player',
    skillName: 'Fixture Finisher',
    attemptId,
    finisherType: 'Projectile',
    fieldId,
    chance: 1,
    applications: 1,
    successfulCombos: 1,
    ...overrides
  };
}

function resolve(events, config = {}) {
  return resolveTestGw2Events({
    ...{ events, endTime: 10 },
    config: { target: {}, sigilSets: [{ names: [] }], ...config },
    traits: new Set(),
    query,
    helpers
  });
}

// Shared finishers must retain their named owners through combo materialization and damage aggregation.
test('combo conditions keep same-named attacks separated by entity', () => {
  const pets = ['Carrion Devourer', 'Whiptail Devourer'];
  const result = resolve([
    field('fire:pets', 'Fire'),
    ...pets.map((entityName, index) =>
      finisher(`pet:${index}`, 'fire:pets', {
        actorType: 'summon',
        entityName,
        summonOwner: `pet:${index}`,
        skillName: 'Twin Darts'
      })
    )
  ]);
  const conditions = result.resolvedEvents.filter((event) => event.type === 'condition');
  assert.deepEqual(new Set(conditions.map((event) => event.entityName)), new Set(pets));
  const rows = skillBreakdownRows(result);
  assert.deepEqual(new Set(rows.map((row) => row.entityName)), new Set(pets));
  assert.ok(rows.every((row) => row.name === 'Twin Darts' && row.group === 'Entities'));
  assert.equal(new Set(rows.map((row) => row.key)).size, pets.length);
});

test('combo boon resolution samples changing live concentration instead of configured stats', () => {
  const events = [
    field('fire:duration', 'Fire'),
    {
      type: 'buff',
      at: 0.5,
      source: 'Concentration Fixture',
      sourceId: 'fixture.concentration',
      actorType: 'player',
      kind: 'concentration-fixture',
      duration: 2,
      stacks: 1
    },
    ...[0.25, 1, 3].map((at) =>
      finisher(`duration:${at}`, 'fire:duration', {
        at,
        effectAt: at,
        finisherType: 'Blast'
      })
    )
  ];
  const result = resolveTestGw2Events({
    ...{ events, endTime: 4 },
    buffPolicies: [{ kind: 'concentration-fixture', maximumStacks: 1 }],
    config: { target: {}, attributeInputs: baseAttributeInputs({ concentration: 0 }) },
    traits: new Set(),
    helpers,
    query: {
      ...query,
      // A runtime-only buff changes the sampled stat until expiry; configured concentration stays zero.
      statsAt(at, _event, runtime) {
        const boosted = (runtime.liveEffects.queries.buffApplications('concentration-fixture') || []).some(
          (application) => application.at <= at && application.expiresAt > at
        );
        return { ...query.statsAt(), concentration: boosted ? 750 : 0 };
      }
    }
  });
  assert.deepEqual(
    result.resolvedEvents
      .filter((event) => event.type === 'buff' && event.kind === 'might')
      .map((event) => event.duration),
    [20, 30, 20]
  );
});

test('Dark Aura retaliates in a damaging field and shares its cooldown across overlapping grants', () => {
  const events = [
    field('dark', 'Dark'),
    finisher('blast', 'dark', { finisherType: 'Blast' }),
    finisher('leap', 'dark', { finisherType: 'Leap', at: 1.4, effectAt: 1.4 })
  ];
  const torment = (inDamagingField) =>
    resolve(events, { professionAssumptions: { inDamagingField } }).resolvedEvents.filter(
      (event) => event.type === 'condition' && event.condition === 'Torment'
    );

  assert.deepEqual(torment(false), []);
  const applications = torment(true);
  assert.deepEqual(
    applications.map((event) => event.at),
    [1, 2, 3, 4, 5, 6]
  );
  assert.ok(
    applications.every(
      (event) => event.skillName === 'Dark Aura' && event.stacks === 1 && event.naturalExpiresAt === event.at + 2
    )
  );
});

test('Dark projectile and whirl siphons own their hits without inflating the finisher', () => {
  for (const [finisherType, flatStrikeBase, siphonName] of [
    ['Projectile', 202, 'Life Siphon Damage'],
    ['Whirl', 170, 'Leeching Bolts']
  ]) {
    // One weapon hit plus one combo proc must remain two distinct damage identities.
    const result = resolve([
      field('dark:1', 'Dark'),
      {
        type: 'damage',
        at: 1,
        source: 'Fixture Finisher',
        sourceId: 'fixture.finisher',
        skillName: 'Fixture Finisher',
        name: 'Fixture Finisher',
        actorType: 'player',
        coefficient: 1,
        weaponStrength: 1000
      },
      finisher('dark-finisher', 'dark:1', { finisherType })
    ]);
    const siphon = result.resolvedEvents.find((event) => event.type === 'damage' && event.damageKind === 'life-steal');
    assert.equal(siphon.name, siphonName);
    assert.equal(siphon.skillName, siphonName);
    assert.equal(siphon.parentSkillName, 'Fixture Finisher');
    assert.equal(siphon.flatStrikeBase, flatStrikeBase);
    assert.equal(siphon.canCrit, false);
    const rows = skillBreakdownRows(result);
    assert.equal(rows.find((row) => row.name === 'Fixture Finisher').hits, 1);
    assert.equal(rows.find((row) => row.name === siphonName).hits, 1);
    assert.equal(rows.find((row) => row.name === siphonName).casts, 0);
  }
});

// Whirl burning shares one outcome row while each payout retains its triggering skill and actor.
test('Burning Bolts separates combo damage and preserves trigger attribution', () => {
  for (const actor of [{ actorType: 'player' }, { actorType: 'summon', entityName: 'Fixture Summon' }]) {
    const skills = ['First Whirl', 'Second Whirl'];
    const nativeBurning = {
      ...actor,
      type: 'condition',
      at: 1,
      source: skills[0],
      sourceId: 'whirl:0',
      skillName: skills[0],
      name: skills[0],
      condition: 'Burning',
      stacks: 1,
      duration: 1
    };
    const result = resolve([
      field('fire:whirls', 'Fire', 0, 1.04),
      nativeBurning,
      ...skills.map((skillName, index) =>
        finisher(`whirl:${index}`, 'fire:whirls', {
          ...actor,
          sourceId: `whirl:${index}`,
          skillName,
          damageBreakdownName: 'Finisher Variant',
          applications: index + 1,
          finisherType: 'Whirl'
        })
      )
    ]);
    const bolts = result.resolvedEvents.filter((event) => event.type === 'condition' && event.comboId);
    assert.equal(bolts.length, 3);
    const launches = result.resolvedEvents.filter((event) => event.type === 'combo');
    assert.equal(launches.length, skills.length);
    for (const bolt of bolts) {
      const launch = launches.find((combo) => combo.comboId === bolt.comboId);
      assert.equal(launch.at, 1);
      assert.equal(bolt.at, 1.04);
    }

    assert.deepEqual(new Set(bolts.map((event) => event.triggeredBy)), new Set(skills));
    assert.ok(
      bolts.every(
        (event) =>
          event.skillName === 'Burning Bolts' &&
          event.damageBreakdownName === 'Burning Bolts' &&
          event.parentSkillName === event.triggeredBy &&
          event.actorType === actor.actorType &&
          event.entityName === actor.entityName
      )
    );
    const rows = skillBreakdownRows(result);
    const boltRow = rows.find((row) => row.name === 'Burning Bolts');
    assert.ok(boltRow.condition > 0);
    assert.equal(boltRow.casts, 0);
    assert.equal(boltRow.hits, bolts.length);
    assert.equal(boltRow.strike, 0);
    assert.equal(
      boltRow.icon,
      'https://render.guildwars2.com/file/B47BF5803FED2718D7474EAF9617629AD068EE10/102849.png'
    );
    assert.equal(boltRow.entityName, actor.entityName || '');
    assert.deepEqual(new Set(boltRow.procDamage.map((entry) => entry.sourceSkill)), new Set(skills));
    assert.equal(
      boltRow.procDamage.reduce((sum, entry) => sum + entry.total, 0),
      boltRow.total
    );
    const native = result.resolvedEvents.find((event) => event.type === 'condition' && !event.comboId);
    assert.equal(rows.find((row) => row.name === skills[0]).condition, native.damage);
    const hits = buildChartSeries(result).skillDamage[boltRow.key];
    assert.ok(hits.length > 0);
    assert.deepEqual(new Set(hits.map((hit) => hit.triggeredBy)), new Set(skills));
    assert.equal(
      hits.reduce((sum, hit) => sum + hit.v, 0),
      boltRow.total
    );
  }
});

test('explicit bindings resolve one authoritative combo at effectAt', () => {
  const result = resolve([
    field('fire:1', 'Fire'),
    finisher('projectile:1', 'fire:1', {
      effectAt: 3
    })
  ]);
  const combo = result.resolvedEvents.find((event) => event.type === 'combo');
  const burning = result.resolvedEvents.find((event) => event.type === 'condition' && event.condition === 'Burning');

  assert.equal(combo.at, 3);
  assert.equal(combo.fieldId, 'fire:1');
  assert.equal(combo.fieldSourceId, 'fire.field');
  assert.equal(burning.at, 3);
  assert.ok(burning.damage > 0);
});

test('field interaction is inclusive and remains valid after later expiry', () => {
  const result = resolve([
    field('fire:delayed', 'Fire', 1, 2),
    finisher('delayed-outcome', 'fire:delayed', { at: 1, effectAt: 3 })
  ]);
  const combo = result.resolvedEvents.find((event) => event.type === 'combo');

  assert.equal(combo.at, 3);
  assert.equal(combo.fieldId, 'fire:delayed');
});

test('expired explicit bindings are internal errors while unbound finishers quietly skip combos', () => {
  // Explicit bindings only name fields live at selection, so an expired one is an authoring bug, not a user warning.
  assert.throws(
    () =>
      resolve([
        field('fire:expired', 'Fire', 0, 1),
        finisher('expired', 'fire:expired', { activationId: 'expired-cast' })
      ]),
    /Combo field fire:expired is not active/
  );

  // An explicit absence of binding stays silent even when fields are available.
  const unbound = resolve([
    field('dark:1', 'Dark'),
    field('ice:1', 'Ice'),
    finisher('unbound', null),
    finisher('unbound:second', null)
  ]);

  assert.equal(
    unbound.resolvedEvents.some((event) => event.type === 'combo'),
    false
  );
  assert.deepEqual(unbound.warnings, []);
});

test('explicit field IDs preserve the selected field even when older fields exist', () => {
  const result = resolve([
    field('dark:1', 'Dark', 0, 5),
    field('ice:oldest', 'Ice', 0.25, 5),
    field('ice:newer', 'Ice', 0.5, 5),
    finisher('ice-projectile', 'ice:newer')
  ]);
  const combos = result.resolvedEvents.filter((event) => event.type === 'combo');

  assert.equal(combos.length, 1);
  assert.equal(combos[0].fieldId, 'ice:newer');
  assert.equal(combos[0].fieldType, 'Ice');
});

test('attempt IDs deduplicate successful and failed rolls', () => {
  // A repeated packet must neither reroll a failure nor materialize a second success.
  const state = createGw2ComboController();
  state.register(field('fire:1', 'Fire'));
  const rolls = [];
  const options = {
    roll(chance, stream) {
      rolls.push([chance, stream]);
      return rolls.length === 2;
    }
  };
  for (const [attemptId, count] of [
    ['failed', 0],
    ['succeeded', 1]
  ]) {
    const attempt = finisher(attemptId, 'fire:1', { chance: 0.2 });
    assert.equal(state.resolve(attempt, options).length, count);
    assert.equal(state.resolve(attempt, options).length, 0);
  }

  assert.deepEqual(
    rolls.map(([chance]) => chance),
    [0.2, 0.2]
  );
  assert.equal(rolls[0][1], rolls[1][1], 'Attempt IDs must not select the RNG stream.');
});

test('Whirl applications do not multiply combos and authored double Blasts do', () => {
  const result = resolve([
    field('fire:packets', 'Fire'),
    finisher('whirl:packets', 'fire:packets', { finisherType: 'Whirl', applications: 4 }),
    finisher('blast:double', 'fire:packets', { at: 2, effectAt: 2, finisherType: 'Blast', successfulCombos: 2 })
  ]);
  const combos = result.resolvedEvents.filter((event) => event.type === 'combo');
  const burning = result.resolvedEvents.filter((event) => event.type === 'condition' && event.condition === 'Burning');

  assert.equal(combos.filter((event) => event.finisherType === 'Whirl').length, 1);
  assert.equal(combos.filter((event) => event.finisherType === 'Blast').length, 2);
  assert.equal(burning.length, 4);
});

test('Steamshrieker burns from water blasts and leaps without broadening Bloodstone triggers', () => {
  const comboEvents = [
    field('water:relic', 'Water'),
    finisher('water:blast', 'water:relic', { finisherType: 'Blast' }),
    finisher('water:leap', 'water:relic', { at: 2, effectAt: 2, finisherType: 'Leap' })
  ];
  const steamshrieker = resolve(comboEvents, { relic: 'Steamshrieker' });

  // The relic is equipment-owned, so both supported finisher types work for every profession through the shared resolver.
  assert.equal(
    steamshrieker.resolvedEvents.filter(
      (event) => event.type === 'condition' && event.sourceId === `relic.${RELIC_IDS.STEAMSHRIEKER}`
    ).length,
    2
  );
  assert.equal(steamshrieker.procSteps.filter((step) => step.skill === 'Relic of Steamshrieker').length, 2);

  const bloodstone = resolve(comboEvents.slice(0, 1).concat(comboEvents[2]), { relic: 'Bloodstone' });
  assert.equal(
    bloodstone.procSteps.some((step) => step.skill === 'Bloodstone Volatility' || step.skill === 'Relic of Bloodstone'),
    false
  );
});

// Trait effects retain the player's combo ownership without granting the relic to summons or unowned effects.
test('Steamshrieker accepts player-owned effect finishers and rejects other actors', () => {
  for (const [actorType, ownerActorType, expectedProcs] of [
    ['effect', 'player', 1],
    ['effect', undefined, 0],
    ['summon', 'player', 0],
    ['environment', 'player', 0]
  ]) {
    const result = resolve(
      [
        field('water:ownership', 'Water'),
        finisher('owned-blast', 'water:ownership', { finisherType: 'Blast', actorType, ownerActorType })
      ],
      { relic: 'Steamshrieker' }
    );
    assert.equal(
      result.resolvedEvents.filter(
        (event) => event.type === 'condition' && event.sourceId === `relic.${RELIC_IDS.STEAMSHRIEKER}`
      ).length,
      expectedProcs,
      actorType
    );
  }
});

// Distinct outcomes from a single finisher must remain distinct in both damage and timeline observations.
test('simultaneous Steamshrieker combos retain each relic announcement', () => {
  const result = resolve(
    [
      field('water:double', 'Water'),
      finisher('double-blast', 'water:double', { finisherType: 'Blast', successfulCombos: 2 })
    ],
    { relic: 'Steamshrieker' }
  );
  const combos = result.resolvedEvents.filter((event) => event.type === 'combo');
  const burns = result.resolvedEvents.filter(
    (event) => event.type === 'condition' && event.sourceId === `relic.${RELIC_IDS.STEAMSHRIEKER}`
  );
  const announcements = result.procSteps.filter((step) => step.skill === 'Relic of Steamshrieker');
  assert.equal(new Set(combos.map((event) => event.comboId)).size, 2);
  assert.equal(burns.length, combos.length);
  assert.equal(announcements.length, combos.length);
});

test('target death prevents later authoritative combo outcomes', () => {
  const result = resolve(
    [
      field('fire:death', 'Fire'),
      {
        type: 'damage',
        at: 0.5,
        source: 'Lethal Strike',
        sourceId: 'lethal.strike',
        actorType: 'player',
        skillName: 'Lethal Strike',
        coefficient: 100,
        skillWeapon: 'Unequipped'
      },
      finisher('after-death', 'fire:death')
    ],
    { target: { armor: 2597, health: 1 } }
  );

  assert.equal(result.deathTime, 0.52);
  assert.equal(
    result.resolvedEvents.some((event) => event.type === 'combo'),
    false
  );
});

test('target death rejects distinct same-time combo finishers and reactions', () => {
  const result = resolve(
    [
      field('fire:same-time-death', 'Fire'),
      {
        type: 'damage',
        at: 0.5,
        source: 'Lethal Strike',
        sourceId: 'lethal.strike',
        actorType: 'player',
        activationId: 'lethal:1',
        skillName: 'Lethal Strike',
        coefficient: 100,
        skillWeapon: 'Unequipped'
      },
      ...Array.from({ length: 3 }, (_, index) =>
        finisher(`post-death-blast:${index + 1}`, 'fire:same-time-death', {
          at: 0.5,
          effectAt: 0.5,
          activationId: `post-death:${index + 1}`,
          priority: 1,
          finisherType: 'Blast'
        })
      )
    ],
    {
      relic: 'Bloodstone',
      target: { armor: 2597, health: 1 }
    }
  );

  assert.equal(result.deathTime, 0.52);
  assert.equal(
    result.resolvedEvents.some((event) => event.type === 'combo'),
    false
  );
  assert.equal(
    result.procSteps.some((step) => step.skill === 'Bloodstone Volatility' || step.skill === 'Relic of Bloodstone'),
    false
  );
});

function seededSignature(mode, seed, consumeUnrelated = false) {
  const state = createGw2ComboController();

  state.register(field('fire:stochastic', 'Fire', 0, 10));
  const random = createSimulationRandom({ mode, seed });

  if (consumeUnrelated) random.roll(0.5, 'unrelated-mechanic');

  return Array.from(
    { length: 12 },
    (_, index) =>
      state.resolve(
        finisher(`stochastic:${index}`, 'fire:stochastic', {
          at: 1 + index * 0.1,
          effectAt: 1 + index * 0.1,
          chance: 0.5
        }),
        { roll: random.roll }
      ).length
  ).join('');
}

test('combo streams are seeded and isolated from unrelated rolls in both modes', () => {
  const first = seededSignature('deterministic', 7);
  for (const mode of ['deterministic', 'stochastic']) {
    assert.equal(seededSignature(mode, 7), first);
    assert.equal(seededSignature(mode, 7, true), first);
    assert.notEqual(seededSignature(mode, 8), first);
    // Exercise resolver integration and the shared attempt contract, including guaranteed outcomes.
    const events = [
      field('fire:seeded', 'Fire'),
      ...[0, 0.5, 0.5, 0.5, 1].map((chance, index) => finisher(`seeded:${index}`, 'fire:seeded', { chance }))
    ];
    const result = resolve(events, { randomness: { mode, seed: 7 } });
    const combos = result.resolvedEvents.filter((event) => event.type === 'combo');
    assert.equal(
      combos.some((event) => event.attemptId === 'seeded:0'),
      false
    );
    assert.equal(
      combos.some((event) => event.attemptId === 'seeded:4'),
      true
    );
  }
});
