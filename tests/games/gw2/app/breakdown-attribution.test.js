import assert from 'node:assert/strict';
import test from 'node:test';

import { buildChartSeries } from '#gw2/app/results/charts/time-series-model.js';
import {
  baseBreakdownName,
  ownerConditionBreakdown,
  skillBreakdownRows,
  skillDamageIdentityKey,
  skillDamageKeyByIdentity
} from '#gw2/app/results/skill-breakdown.js';
import { resultSkillIcon } from '#gw2/app/results/skill-icons.js';
import { ENGINEER_SKILL_IDS as SKILL, ENGINEER_TRAIT_IDS as TRAIT } from '#gw2/professions/engineer/data/ids.js';
import { RANGER_SKILL_IDS as RANGER_SKILL } from '#gw2/professions/ranger/data/ids.js';
import { runEngineer } from '#tests/helpers/engineer-simulation.js';
import { runRanger } from '#tests/helpers/ranger-simulation.js';

// Attribution strips effect suffixes without truncating hyphenated canonical skill names.
test('breakdown name attribution preserves skill-name hyphens', () => {
  assert.equal(baseBreakdownName('Dragon Slash-Force'), 'Dragon Slash-Force');
  assert.equal(baseBreakdownName('Dragon Slash-Force - Burning'), 'Dragon Slash-Force');
  assert.equal(baseBreakdownName('Mech Arms: Single-Edge Cutters - Bleeding'), 'Mech Arms: Single-Edge Cutters');
});

// Targeting filters apply before every cast lookup, including renamed damage contributions.
test('breakdown cast attribution excludes actions aimed away from the target', () => {
  for (const attribution of [
    { sourceSkill: 'Attack' },
    { sourceSkill: 'Renamed attack', skillId: 1 },
    { sourceSkill: 'Renamed attack', name: 'Attack action' }
  ]) {
    const action = {
      type: 'action',
      actorType: 'player',
      skillId: 1,
      skillName: 'Attack',
      name: 'Attack action',
      at: 0,
      endsAt: 1
    };
    const result = {
      resolvedEvents: [],
      events: [action, { ...action, offTarget: false }, { ...action, offTarget: true }],
      breakdown: [{ name: 'Attack', actorType: 'player', strikeDamage: 120, ...attribution }],
      dpsWindow: 3
    };
    const [row] = skillBreakdownRows(result);
    assert.equal(row.casts, 2);
    assert.equal(row.average, 60);

    const [offTargetRow] = skillBreakdownRows({ ...result, events: [{ ...action, offTarget: true }] });
    assert.equal(offTargetRow.casts, 0);
    assert.equal(offTargetRow.average, null);
  }
});

// A shared skill ID must not give the player's cast time or count to independently attacking clones.
test('clone rows combine strikes and conditions and count one cast per landed attack', () => {
  const player = { name: 'Echo', sourceSkill: 'Echo', actorType: 'player', skillId: 1 };
  const clone = {
    name: 'Clone: Echo',
    sourceSkill: 'Clone: Echo',
    actorType: 'summon',
    summonKind: 'clone',
    skillId: 1
  };
  const condition = { ...clone, name: 'Clone: Echo - Malady' };
  const rows = skillBreakdownRows({
    events: [{ ...player, skillName: player.name, type: 'action', at: 0, endsAt: 1 }],
    resolvedEvents: [
      ...['a', 'b'].flatMap((summonOwner) =>
        [1, 2].map((hitIndex) => ({ ...clone, type: 'damage', summonOwner, hitIndex }))
      ),
      { ...condition, type: 'condition', hitIndex: 1 },
      { ...clone, type: 'damage', hitIndex: 1, offTarget: true }
    ],
    breakdown: [
      { ...player, strikeDamage: 30, hits: 1 },
      { ...clone, strikeDamage: 40, hits: 4 },
      { ...condition, conditionDamage: 60 }
    ],
    dpsWindow: 3
  });
  assert.equal(rows.length, 2);
  assert.equal(rows.find((row) => row.group === 'Player').casts, 1);
  const entity = rows.find((row) => row.group === 'Entities');
  assert.equal(entity.casts, 2);
  assert.equal(entity.hits, 4);
  assert.equal(entity.average, 50);
  assert.equal(entity.dct, null);
});

// The condition composition uses resolved payouts, isolates owners, and shares the report's observation window.
test('condition contributions combine skills within player and named entity ownership', () => {
  const condition = (entityName, name, damage, extra = {}) => ({
    type: 'condition',
    actorType: 'summon',
    entityName,
    condition: name,
    damage,
    ...extra
  });
  const rows = ownerConditionBreakdown({
    dpsWindow: 2,
    rotationEndTime: 100,
    resolvedEvents: [
      condition('Pet A', 'Bleeding', 20, { skillName: 'Attack' }),
      condition('Pet A', 'Bleeding', 40, { skillName: 'Trait' }),
      condition('Pet A', 'Poisoned', 20),
      condition('Pet B', 'Bleeding', 10),
      condition('Pet A', 'Burning', 30, { actorType: 'player' }),
      condition('', 'Burning', 10, { actorType: 'effect' }),
      condition('', 'Bleeding', 10, { actorType: 'player' }),
      condition('Player', 'Poisoned', 5),
      condition('Pet A', 'Burning', 999, { actorType: 'environment' }),
      condition('', 'Burning', 999),
      condition('Pet A', 'Torment', 0),
      condition('Pet A', 'Burning', 999, { type: 'damage' })
    ]
  });
  assert.deepEqual(rows, [
    { ownerKey: 'Entities|Pet A', ownerName: 'Pet A', name: 'Bleeding', damage: 60, dps: 30, share: 75 },
    { ownerKey: 'Entities|Pet A', ownerName: 'Pet A', name: 'Poisoned', damage: 20, dps: 10, share: 25 },
    { ownerKey: 'Entities|Pet B', ownerName: 'Pet B', name: 'Bleeding', damage: 10, dps: 5, share: 100 },
    { ownerKey: 'Player', ownerName: 'Player', name: 'Burning', damage: 40, dps: 20, share: 80 },
    { ownerKey: 'Player', ownerName: 'Player', name: 'Bleeding', damage: 10, dps: 5, share: 20 },
    { ownerKey: 'Entities|Player', ownerName: 'Player', name: 'Poisoned', damage: 5, dps: 2.5, share: 100 }
  ]);
  assert.deepEqual(ownerConditionBreakdown({ resolvedEvents: [], dpsWindow: 0 }), []);
});

// Pet swaps retain separate ownership through resolution, table grouping, and chart lookup.
test('pet swaps keep attacks attributed to each named pet', () => {
  const pets = ['Carrion Devourer', 'Jacaranda'];
  const result = runRanger(
    [
      { type: 'combat-start' },
      { type: 'wait', durationMs: 4000 },
      RANGER_SKILL.PET_SWAP,
      { type: 'wait', durationMs: 4000 }
    ],
    { selectedPet: pets[0], selectedPet2: pets[1] }
  );
  assert.deepEqual(result.warnings, []);
  const rows = skillBreakdownRows(result).filter((row) => row.group === 'Entities');
  assert.deepEqual(new Set(rows.map((row) => row.entityName)), new Set(pets));
  const keys = skillDamageKeyByIdentity(result);
  const chart = buildChartSeries(result);
  for (const row of rows) {
    assert.ok(chart.skillDamage[row.key]?.length);
    const events = result.resolvedEvents.filter(
      (event) => keys.get(skillDamageIdentityKey({ ...event, parentSkill: event.parentSkillName })) === row.key
    );
    assert.ok(events.length);
    assert.ok(events.every((event) => event.entityName === row.entityName));
  }
});

// One trait can apply the same condition from different triggers; a trigger without a skill ID must stay independent.
test('same-named trait applications do not lend a skill ID or icon to another trigger', () => {
  const triggers = [{ skillName: 'Fire Bomb', skillId: SKILL.FIRE_BOMB }, { skillName: 'Photonic Blasting Module' }];
  for (const ordered of [triggers, [...triggers].reverse()]) {
    const result = runEngineer(
      [{ type: 'combat-start' }, { type: 'wait', durationMs: 4000 }],
      {},
      {
        timeline: ordered.map((trigger, at) => ({
          at,
          run(runtime) {
            runtime.effects.emit({
              kind: 'packet',
              event: {
                type: 'condition',
                at,
                name: 'Solar Focusing Lens - Burning',
                sourceId: TRAIT.SOLAR_FOCUSING_LENS,
                source: 'Trait',
                actorType: 'player',
                condition: 'Burning',
                stacks: 1,
                duration: 2,
                ...trigger
              }
            });
          }
        }))
      }
    );
    assert.deepEqual(result.warnings, []);
    const rows = skillBreakdownRows(result);
    const fire = rows.find((row) => row.name === 'Fire Bomb');
    const blast = rows.find((row) => row.name === 'Photonic Blasting Module');
    assert.equal(fire.skillId, SKILL.FIRE_BOMB);
    assert.equal(blast.skillId, null);
    assert.equal(blast.sourceId, TRAIT.SOLAR_FOCUSING_LENS);
    const rawBlast = result.breakdown.find((entry) => entry.sourceSkill === blast.name);
    assert.equal(rawBlast.skillId, null);

    const icons = {
      analysis: {
        needsPatchComparison: () => false,
        state: {
          buildRevision: 0,
          resultRevision: 0,
          simulationStatus: 'idle',
          simulationError: '',
          patchComparison: null,
          results: result
        }
      },

      activeCatalog: { skills: [], skillsById: new Map([[SKILL.FIRE_BOMB, { icon: 'fire-bomb.png' }]]) },
      attributeData: { activeTraits: [{ name: 'Photonic Blasting Module', icon: 'photonic-blasting-module.png' }] }
    };
    assert.equal(resultSkillIcon(icons, fire), 'fire-bomb.png');
    assert.equal(resultSkillIcon(icons, blast), 'photonic-blasting-module.png');
    const keys = skillDamageKeyByIdentity(result);
    for (const application of result.resolvedEvents.filter((event) => event.type === 'condition')) {
      assert.equal(
        keys.get(skillDamageIdentityKey({ ...application, parentSkill: application.parentSkillName })),
        `Player|${application.skillName}`
      );
    }
  }
});

// Display grouping may combine contributions, but chart attribution must retain each actor, summon subtype, and parent.
test('same-named contributions retain their own parent, actor, display label, and explicit icon', () => {
  const identities = [
    { actorType: 'player', parentSkill: '', damageBreakdownName: 'Player effect', icon: '' },
    { actorType: 'effect', parentSkill: '', damageBreakdownName: 'Periodic effect', icon: '' },
    {
      actorType: 'summon',
      summonKind: 'clone',
      parentSkill: 'Summon A',
      damageBreakdownName: 'Clone effect',
      icon: 'clone.png'
    },
    {
      actorType: 'summon',
      summonKind: 'phantasm',
      parentSkill: 'Summon A',
      damageBreakdownName: 'Phantasm effect',
      icon: 'phantasm.png'
    },
    {
      actorType: 'summon',
      summonKind: 'phantasm',
      parentSkill: 'Summon B',
      damageBreakdownName: 'Other parent',
      icon: 'other.png'
    },
    { actorType: 'environment', parentSkill: '', damageBreakdownName: 'Environment effect', icon: '' }
  ];
  const breakdown = identities.map((identity) => ({
    name: 'Shared effect',
    sourceSkill: 'Shared effect',
    skillId: 1,
    sourceId: 1,
    damage: 10,
    strikeDamage: 10,
    conditionDamage: 0,
    hits: 1,
    ...identity
  }));
  const result = {
    breakdown,
    events: [],
    // A same-named observation must not fill a deliberate empty parent or icon in any contribution.
    resolvedEvents: [
      {
        type: 'damage',
        name: 'Shared effect',
        skillId: 1,
        actorType: 'summon',
        parentSkillName: 'Unrelated',
        icon: 'unrelated.png'
      }
    ],
    dpsWindow: 1
  };
  const rows = skillBreakdownRows(result);
  const keys = skillDamageKeyByIdentity(result);
  assert.equal(keys.size, identities.length);
  for (const entry of breakdown) {
    const row = rows.find((candidate) => candidate.name === entry.damageBreakdownName);
    assert.equal(row.parentSkill, entry.parentSkill);
    assert.equal(row.actorType, entry.actorType);
    assert.equal(row.icon, entry.icon);
    assert.equal(
      row.group,
      entry.actorType === 'summon' ? 'Entities' : entry.actorType === 'environment' ? 'Environment' : 'Player'
    );
    assert.equal(keys.get(skillDamageIdentityKey(entry)), row.key);

    if (entry.icon) assert.equal(resultSkillIcon({}, row), entry.icon);
  }
});

// Unequal payouts must aggregate by their trigger, never by multiplying a proc count by an average.
test('proc damage summaries use actual payouts and the observation denominator', () => {
  const result = {
    events: [],
    dpsWindow: 8.5,
    breakdown: [{ name: 'Strength of Stone', conditionDamage: 425, actorType: 'effect' }],
    resolvedEvents: [
      ...[
        {
          at: 2,
          triggeredBy: 'Earthen Rush',
          damage: 120,
          damageTicks: [
            { at: 3, damage: 50 },
            { at: 4, damage: 70 }
          ]
        },
        { at: 5.5, triggeredBy: 'Signet <of Earth>', damage: 255, damageTicks: [{ at: 6.5, damage: 255 }] },
        { at: 9, triggeredBy: 'Earthen Rush', damage: 50, damageTicks: [{ at: 10, damage: 50 }] }
      ].map((event) => ({ type: 'condition', name: 'Strength of Stone', actorType: 'effect', ...event })),
      {
        type: 'condition',
        name: 'Relic of the Fractal',
        actorType: 'effect',
        at: 2,
        triggeredBy: 'Strength of Stone',
        damage: 999
      }
    ]
  };
  assert.deepEqual(skillBreakdownRows(result)[0].procDamage, [
    { sourceSkill: 'Earthen Rush', total: 170, dps: 20 },
    { sourceSkill: 'Signet <of Earth>', total: 255, dps: 30 }
  ]);
});
