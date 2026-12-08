import assert from 'node:assert/strict';
import test from 'node:test';

import { reconstructDpsReportRotation } from '#gw2/integrations/logs/dps-report/rotation/index.js';
import { reconstructEvtcRotation } from '#gw2/integrations/logs/evtc/rotation/index.js';
import { selectRotationPlayer } from '#gw2/integrations/logs/shared/rotation/selection.js';
import { buildReplayTimeline } from '#gw2/integrations/logs/shared/rotation/timeline.js';
import { SHARED_STATE_IDS as STATE } from '#gw2/platform/results/state-ids.js';
import { runGw2Runtime } from '#gw2/platform/simulation/runtime.js';
import { elementalistCatalog, elementalistProfession } from '#gw2/professions/elementalist/profession.js';
import { necromancerCatalog } from '#gw2/professions/necromancer/profession.js';
import { revenantCatalog } from '#gw2/professions/revenant/profession.js';
import { thiefCatalog } from '#gw2/professions/thief/profession.js';
import { warriorCatalog, warriorProfession } from '#gw2/professions/warrior/profession.js';
import { runElementalist } from '#tests/helpers/elementalist-simulation.js';
import { event as evtcEvent, log, EVTC_FIXTURE_PLAYER as PLAYER } from '#tests/helpers/evtc-fixture.js';
import { defaultSimulationConfig } from '#tests/helpers/fixture-harness-core.js';
import { runRevenant } from '#tests/helpers/revenant-simulation.js';
import { rotationCatalog } from '#tests/helpers/rotation-catalog.js';
import { runThief } from '#tests/helpers/thief-simulation.js';

const fixtureSkill = {
  id: 1_000,
  name: 'Mind Stab',
  type: 'Weapon',
  slot: 'Weapon_2',

  castTimeMs: 400,
  effects: []
};
const catalog = rotationCatalog([fixtureSkill]);

test('both importers preserve burst variants as executable canonical inputs', () => {
  // Log IDs identify tiers and Spellbreaker variants; the runtime owns resource and weapon admission.
  for (const [rawId, canonicalId, weapon, specialization] of [
    [71922, 71932, 'Staff', 'Core'],
    [71950, 71932, 'Staff', 'Core'],
    [73006, 73024, 'Spear', 'Core'],
    [73042, 73024, 'Spear', 'Core'],
    [40601, 14387, 'Hammer', 'Spellbreaker'],
    [41110, 14414, 'Mace', 'Spellbreaker'],
    [42707, 14375, 'Greatsword', 'Spellbreaker'],
    [42803, 14506, 'Longbow', 'Spellbreaker'],
    [43566, 14353, 'Axe', 'Spellbreaker'],
    [72089, 71932, 'Staff', 'Spellbreaker'],
    [73014, 73024, 'Spear', 'Spellbreaker'],
    [14353, 14353, 'Axe', 'Berserker']
  ]) {
    const source = log({
      agents: [
        {
          ...log().agents[0],
          profession: 2,
          elite: specialization === 'Spellbreaker' ? 61 : specialization === 'Berserker' ? 18 : 0
        }
      ],
      skills: [{ id: rawId, name: 'Localized burst' }],
      events: [
        evtcEvent({ time: 1000, stateChange: 67, skillId: rawId }),
        evtcEvent({ time: 2200, stateChange: 68, skillId: rawId, value: 1200, activation: 3 })
      ]
    });
    const report = {
      players: [
        {
          name: 'Fixture',
          profession: specialization === 'Core' ? 'Warrior' : specialization,
          rotation: [{ id: rawId, skills: [{ castTime: 1000, duration: 1200 }] }]
        }
      ],
      phases: [{ start: 1000, end: 3000, name: 'Full Fight' }],
      skillMap: { [`s${rawId}`]: { name: 'Localized burst' } }
    };
    for (const imported of [
      reconstructEvtcRotation(source, warriorCatalog),
      reconstructDpsReportRotation(report, warriorCatalog)
    ]) {
      assert.deepEqual(
        imported.actions.map((action) => action.skillId),
        [canonicalId],
        String(rawId)
      );
      const config = { specialization, primaryWeapon: weapon, initialResource: 30 };
      const replay = runGw2Runtime({
        profession: warriorProfession.runtimeFor(config),
        config,
        rotation: imported.rotation
      });
      assert.deepEqual(replay.warnings, [], String(rawId));
      assert.ok(
        replay.steps.some((step) => step.skillId === canonicalId && !step.invalid),
        String(rawId)
      );
    }
  }
});

test('both importers exclude Proc records even when report metadata does not mark them automatic', () => {
  const skills = [
    { ...fixtureSkill, id: 999001 },
    { ...fixtureSkill, id: 999002, type: 'Proc' }
  ];
  const catalog = rotationCatalog(skills);
  const source = log({
    skills: skills.map(({ id, name }) => ({ id, name })),
    events: skills.flatMap(({ id }, index) => [
      evtcEvent({ time: 1000 + index * 1000, stateChange: 67, skillId: id }),
      evtcEvent({ time: 1400 + index * 1000, stateChange: 68, skillId: id, value: 400, activation: 3 })
    ])
  });
  const report = {
    players: [
      {
        name: 'Fixture',
        profession: 'Mesmer',
        rotation: skills.map(({ id }, index) => ({
          id,
          skills: [{ castTime: 1000 + index * 1000, duration: 400 }]
        }))
      }
    ],
    phases: [{ start: 1000, end: 3000, name: 'Full Fight' }],
    skillMap: Object.fromEntries(skills.map(({ id, name }) => [`s${id}`, { name }]))
  };
  for (const imported of [reconstructEvtcRotation(source, catalog), reconstructDpsReportRotation(report, catalog)])
    assert.deepEqual(
      imported.actions.map((action) => action.skillId),
      [999001]
    );
});

// External Energy Meld IDs must resolve by ID in either format, including localized logs.
test('both log importers map Energy Meld variants to one executable skill', () => {
  for (const rawId of [62757, 72058]) {
    const source = log({
      agents: [{ ...log().agents[0], profession: 9, elite: 69 }],
      skills: [{ id: rawId, name: 'Localized skill' }],
      events: [
        evtcEvent({ time: 1000, stateChange: 67, skillId: rawId }),
        evtcEvent({ time: 1440, stateChange: 68, skillId: rawId, value: 440, activation: 3 })
      ]
    });
    const report = {
      players: [
        {
          name: 'Fixture',
          profession: 'Vindicator',
          rotation: [{ id: rawId, skills: [{ castTime: 1000, duration: 440 }] }]
        }
      ],
      phases: [{ start: 1000, end: 3000, name: 'Full Fight' }],
      skillMap: { [`s${rawId}`]: { name: 'Localized skill' } }
    };
    for (const imported of [
      reconstructEvtcRotation(source, revenantCatalog),
      reconstructDpsReportRotation(report, revenantCatalog)
    ]) {
      assert.deepEqual(
        imported.actions.map((action) => action.skillId),
        [62757]
      );
      const replay = runRevenant(imported.rotation, { specialization: 'Vindicator' });
      assert.deepEqual(replay.warnings, []);
      assert.ok(replay.steps.some((step) => step.skillId === 62757 && !step.invalid));
    }
  }
});

// Recovering takeoff before a preceding animation ends must not shift the recorded combat-entry boundary.
test('Vindicator overlap reconstruction preserves combat entry in both log formats', () => {
  const source = log({
    agents: [{ ...log().agents[0], profession: 9, elite: 69 }],
    skills: [
      { id: 62692, name: 'Mist Unleashed' },
      { id: 62730, name: 'Death Drop' }
    ],
    events: [
      evtcEvent({ time: 1000, stateChange: 67, skillId: 62692, value: 520 }),
      evtcEvent({ time: 1520, stateChange: 68, skillId: 62692, value: 520, activation: 3 }),
      evtcEvent({ time: 1520, stateChange: 1 }),
      evtcEvent({ time: 2080, stateChange: 67, skillId: 62730, value: 200 }),
      evtcEvent({ time: 2280, stateChange: 68, skillId: 62730, value: 200, activation: 3 })
    ]
  });
  const report = {
    players: [
      {
        name: 'Fixture',
        profession: 'Vindicator',
        rotation: [
          { id: 62692, skills: [{ castTime: 1000, duration: 520 }] },
          { id: 62730, skills: [{ castTime: 2080, duration: 200 }] }
        ]
      }
    ],
    phases: [{ start: 1520, end: 3000, name: 'Full Fight' }],
    skillMap: { s62692: { name: 'Mist Unleashed' }, s62730: { name: 'Death Drop' } }
  };
  for (const imported of [
    reconstructEvtcRotation(source, revenantCatalog),
    reconstructDpsReportRotation(report, revenantCatalog)
  ]) {
    const replay = runRevenant(imported.rotation, { specialization: 'Vindicator', primaryWeapon: 'Greatsword' });
    assert.deepEqual(replay.warnings, []);
    assert.equal(replay.combatStartTime * 1000, imported.combatStartTimestampMs);
    assert.ok(replay.steps.find((step) => step.skillId === -5).start < replay.combatStartTime * 1000);
  }
});

// Split animation records must replay one accepted opener and leave its charges available to the follow-up.
test('Shadow Strike composite import does not spend initiative or grant charges twice', () => {
  const source = log({
    agents: [{ ...log().agents[0], profession: 5, elite: 7 }],
    skills: [
      { id: 13010, name: 'Shadow Strike' },
      { id: 13051, name: 'Shadow Strike' }
    ],
    events: [
      evtcEvent({ time: 1000, stateChange: 67, skillId: 13010 }),
      evtcEvent({ time: 1160, stateChange: 68, skillId: 13010, value: 160, activation: 3 }),
      evtcEvent({ time: 1160, stateChange: 67, skillId: 13051 }),
      evtcEvent({ time: 1600, stateChange: 68, skillId: 13051, value: 440, activation: 3 })
    ]
  });
  // dps.report groups the melee and shot under separate IDs even though both display as Shadow Strike.
  const report = {
    players: [
      {
        name: 'Fixture',
        profession: 'Daredevil',
        rotation: [
          { id: 13010, skills: [{ castTime: 1000, duration: 160 }] },
          { id: 13051, skills: [{ castTime: 1160, duration: 440 }] }
        ]
      }
    ],
    phases: [{ start: 1000, end: 3000, name: 'Full Fight' }],
    skillMap: { s13010: { name: 'Shadow Strike' }, s13051: { name: 'Shadow Strike' } }
  };
  for (const imported of [
    reconstructEvtcRotation(source, thiefCatalog),
    reconstructDpsReportRotation(report, thiefCatalog)
  ]) {
    const replay = runThief(imported.rotation, { primaryWeapon: 'Pistol', secondaryWeapon: 'Dagger' });
    assert.deepEqual(replay.warnings, []);
    assert.equal(replay.planningState.profession[STATE.AVAILABLE_FLIPS][59526].remainingUses, 3);
    const followed = runThief([...imported.rotation, { type: 'cast', skillId: 59526 }], {
      primaryWeapon: 'Pistol',
      secondaryWeapon: 'Dagger'
    });
    assert.deepEqual(followed.warnings, []);
    assert.equal(followed.planningState.profession[STATE.AVAILABLE_FLIPS][59526].remainingUses, 2);
  }
});

test('the shared timeline keeps tied shroud attacks between entry and exit for every shroud', () => {
  // Reverse source ordering and nearby timestamps distinguish a true tie from a separate transition.
  const shrouds = necromancerCatalog.skills
    .filter((skill) => skill.shroudEntry)
    .map((entry) => [
      entry,
      necromancerCatalog.skills.find((skill) => skill.shroud === entry.shroudEntry && skill.shroudSlot === 1),
      necromancerCatalog.skills.find((skill) => skill.shroudExit === entry.shroudEntry)
    ]);
  shrouds.push([63155, 63362, 63251].map((id) => thiefCatalog.skillsById.get(id)));
  for (const [entry, attack, exit] of shrouds) {
    for (const transition of [entry, exit]) {
      for (const offset of [-1, 0, 1]) {
        for (const reverse of [false, true]) {
          const actions = [
            { start: 1000 + offset, end: 1000 + offset, skill: transition },
            { start: 1000, end: 1400, skill: attack }
          ];

          if (reverse) actions.reverse();

          // The unrelated instant input retains its slot even when the two shroud inputs exchange places.
          actions.splice(1, 0, { start: 1000, end: 1000, skill: fixtureSkill });
          const rotation = buildReplayTimeline(
            actions.map((action, eventIndex) => ({
              ...action,
              eventIndex,
              name: action.skill.name,
              skillId: action.skill.id
            })),
            1000 + Math.min(0, offset),
            null,
            { commandFor: ({ skillId }) => ({ type: 'cast', skillId }) }
          );
          const ids = rotation.filter((command) => command.skillId != null).map((command) => command.skillId);
          assert.equal(
            ids.indexOf(transition.id) < ids.indexOf(attack.id),
            offset < 0 || (offset === 0 && transition === entry)
          );

          if (offset === 0) assert.equal(ids[1], fixtureSkill.id);
        }
      }
    }
  }
});

test('the shared timeline orders simultaneous instant stunbreaks before blocked casts', () => {
  // Only tied inputs are reordered; a later stunbreak must retain its recorded overlap.
  const stunbreak = { ...fixtureSkill, id: 2000, name: 'Stunbreak', castTimeMs: 0, stunbreak: true };
  for (const offset of [0, 1]) {
    for (const reverse of [false, true]) {
      const actions = [
        { start: 0, end: 400, skill: fixtureSkill },
        { start: offset, end: offset, skill: stunbreak }
      ];

      if (reverse) actions.reverse();

      const rotation = buildReplayTimeline(
        actions.map((action, eventIndex) => ({
          ...action,
          eventIndex,
          name: action.skill.name,
          skillId: action.skill.id
        })),
        0,
        null,
        { commandFor: ({ skillId }) => ({ type: 'cast', skillId }) }
      );
      assert.deepEqual(
        rotation.map(({ skillId }) => skillId),
        offset === 0 ? [2000, 1000] : [1000, 2000]
      );
      assert.equal(rotation.find(({ skillId }) => skillId === 2000).concurrentOffsetMs, offset || undefined);
    }
  }
});

test('both importers place tied weapon casts on the correct side of an attunement transition', () => {
  // Source order cannot put a Fire cast in Earth, but a distinct earlier swap must retain that invalid input.
  for (const skillId of [5508, 5695]) {
    for (const swapOffset of [0, -1]) {
      for (const reverse of [false, true]) {
        const skill = elementalistCatalog.skillsById.get(skillId);
        const starts = [
          evtcEvent({ time: 1000 + swapOffset, stateChange: 69, target: PLAYER, skillId: 5580, buff: 1, value: 1000 }),
          evtcEvent({ time: 1000, stateChange: 67, skillId, value: 760 })
        ];
        const rotation = [
          { id: 5495, skills: [{ castTime: 1000 + swapOffset, duration: 0 }] },
          { id: skillId, skills: [{ castTime: 1000, duration: 760 }] }
        ];

        if (reverse) {
          starts.reverse();
          rotation.reverse();
        }

        const results = [
          reconstructEvtcRotation(
            log({
              agents: [{ ...log().agents[0], profession: 6, elite: 0 }],
              skills: [{ id: skillId, name: skill.name }],
              events: [...starts, evtcEvent({ time: 1760, stateChange: 68, skillId, value: 760, activation: 3 })]
            }),
            elementalistCatalog
          ),
          reconstructDpsReportRotation(
            {
              players: [{ name: 'Fixture', profession: 'Elementalist', rotation }],
              phases: [{ start: 999, end: 2000, name: 'Full Fight' }],
              skillMap: { s5495: { name: 'Earth Attunement', isSwap: true }, [`s${skillId}`]: { name: skill.name } }
            },
            elementalistCatalog
          )
        ];
        for (const imported of results) {
          const castIndex = imported.rotation.findIndex((command) => command.skillId === skillId);
          const swapIndex = imported.rotation.findIndex((command) => command.skillId === 5495);
          const outgoingTie = skillId === 5508 && swapOffset === 0;
          assert.equal(castIndex < swapIndex, outgoingTie);

          if (outgoingTie) assert.equal(imported.rotation[swapIndex].concurrentOffsetMs, 0);

          const result = runElementalist(
            imported.rotation,
            defaultSimulationConfig({
              specialization: 'Core',
              primaryWeapon: 'Scepter',
              startAttunement: 'Fire'
            }),
            { profession: elementalistProfession }
          );
          assert.equal(
            Boolean(result.steps.find((step) => step.skillId === skillId)?.invalid),
            skillId === 5508 && swapOffset < 0
          );
        }
      }
    }
  }
});

test('dps.report omits the synthetic Dual attunement tied to Unravel', () => {
  // A distinct Dual attunement remains a real recorded input even when EI grouped it with the generated transition.
  const result = reconstructDpsReportRotation(
    {
      players: [
        {
          name: 'Fixture',
          profession: 'Weaver',
          rotation: [
            {
              id: 41166,
              skills: [
                { castTime: 1000, duration: 0 },
                { castTime: 1001, duration: 0 }
              ]
            },
            { id: 80231, skills: [{ castTime: 1000, duration: 0 }] }
          ]
        }
      ],
      phases: [{ start: 1000, end: 2000, name: 'Full Fight' }],
      skillMap: {
        s41166: { name: 'Dual Water Attunement', isSwap: true },
        s80231: { name: 'Unravel' }
      }
    },
    elementalistCatalog
  );

  assert.deepEqual(
    result.actions.map(({ timestampMs, name }) => ({ timestampMs, name })),
    [
      { timestampMs: 0, name: 'Unravel' },
      { timestampMs: 1, name: 'Water Attunement' }
    ]
  );
});

test('dps.report omits the Unravel Dual attunement recorded a millisecond before the cast', () => {
  // EI can log Unravel's generated transition just ahead of the Unravel cast; it is not a separate attunement input.
  const result = reconstructDpsReportRotation(
    {
      players: [
        {
          name: 'Fixture',
          profession: 'Weaver',
          rotation: [
            { id: 41166, skills: [{ castTime: 999, duration: 0 }] },
            { id: 80231, skills: [{ castTime: 1000, duration: 0 }] }
          ]
        }
      ],
      phases: [{ start: 999, end: 2000, name: 'Full Fight' }],
      skillMap: {
        s41166: { name: 'Dual Water Attunement', isSwap: true },
        s80231: { name: 'Unravel' }
      }
    },
    elementalistCatalog
  );

  assert.deepEqual(
    result.actions.map(({ name }) => name),
    ['Unravel']
  );
});

test('both importers order tied legend swaps before weapon swaps without reversing distinct timestamps', () => {
  // Report skill-group order and EVTC record order cannot decide which weapon owns a tied legend-swap proc.
  for (const legendOffset of [0, 1]) {
    for (const reverseSourceOrder of [false, true]) {
      const events = [
        evtcEvent({ time: 1000, stateChange: 11, target: 5n }),
        evtcEvent({ time: 1000 + legendOffset, stateChange: 69, target: PLAYER, skillId: 27890, buff: 1, value: 1000 })
      ];
      const rotation = [
        { id: 65001, skills: [{ castTime: 1000, duration: 0 }] },
        { id: 28134, skills: [{ castTime: 1000 + legendOffset, duration: 0 }] }
      ];

      if (reverseSourceOrder) {
        events.reverse();
        rotation.reverse();
      }

      const evtc = reconstructEvtcRotation(
        log({
          agents: [{ ...log().agents[0], profession: 9, elite: 63 }],
          // EVTC can name only the stance buff, with no record for the inferred cast's skill ID.
          skills: [{ id: 27890, name: 'Legendary Assassin Stance' }],
          events
        }),
        revenantCatalog
      );
      const report = reconstructDpsReportRotation(
        {
          players: [{ name: 'Fixture', profession: 'Renegade', rotation }],
          phases: [{ start: 1000, end: 2000, name: 'Full Fight' }],
          skillMap: {
            s65001: { name: 'Weapon Swap', isSwap: true },
            s28134: { name: 'Legendary Assassin Stance' }
          }
        },
        revenantCatalog
      );
      for (const result of [evtc, report]) {
        const legendIndex = result.rotation.findIndex((command) => command.skillId === -4);
        const weaponIndex = result.rotation.findIndex((command) => command.skillId === -3);
        assert.ok(legendIndex >= 0 && weaponIndex >= 0);
        assert.equal(legendIndex < weaponIndex, legendOffset === 0);
      }
    }
  }
});

test('EVTC and dps.report produce the same replay timing for equivalent cast evidence', () => {
  const evtc = reconstructEvtcRotation(
    {
      header: {
        magic: 'EVTC',
        arcdpsBuild: '20260815',
        revision: 1,
        encounterId: 16_199,
        agentCount: 1,
        skillCount: 1,
        eventCount: 5
      },
      agents: [
        {
          address: PLAYER,
          profession: 7,
          elite: 40,
          condition: 0,
          character: 'Fixture Chronomancer',
          account: ':Fixture.1234',
          subgroup: '1'
        }
      ],
      skills: [{ id: 1_000, name: 'Mind Stab' }],
      events: [
        evtcEvent({ stateChange: 1 }),
        evtcEvent({ time: 1_200, stateChange: 67, skillId: 1_000, value: 600 }),
        evtcEvent({ time: 1_840, stateChange: 68, skillId: 1_000, value: 640, activation: 5 }),
        evtcEvent({ time: 1_840, stateChange: 67, skillId: 1_000, value: 600 }),
        evtcEvent({ time: 2_480, stateChange: 68, skillId: 1_000, value: 640, activation: 5 })
      ]
    },
    catalog,
    {}
  );
  const report = reconstructDpsReportRotation(
    {
      players: [
        {
          name: 'Fixture Chronomancer',
          account: 'Fixture.1234',
          profession: 'Chronomancer',
          rotation: [
            {
              id: 1_000,
              skills: [
                { castTime: 1_200, duration: 640, timeGained: 0 },
                { castTime: 1_840, duration: 640, timeGained: 0 }
              ]
            }
          ]
        }
      ],
      phases: [{ start: 1_000, end: 3_000, name: 'Full Fight' }],
      skillMap: { s1000: { name: 'Mind Stab' } }
    },
    catalog
  );

  assert.equal(evtc.combatStartTimestampMs, report.combatStartTimestampMs);
  assert.deepEqual(evtc.rotation, report.rotation);
});

test('the shared timeline preserves unsupported durations, idle gaps, and concurrent offsets', () => {
  // Waits subtract simulator occupancy even when the source records an earlier cast end.
  const longerRuntimeSkill = { ...fixtureSkill, castTimeMs: 600 };
  const instant = { ...fixtureSkill, id: 2_000, name: 'Instant', castTimeMs: 0 };
  const actions = [
    { start: 0, end: 400, eventIndex: 0, skill: longerRuntimeSkill, name: 'Mind Stab', skillId: 1_000 },
    { start: 200, end: 200, eventIndex: 1, skill: instant, name: 'Instant', skillId: 2_000 },
    { start: 800, end: 900, eventIndex: 2, skill: null, name: 'Unknown', skillId: 9_000 }
  ];

  assert.deepEqual(buildReplayTimeline(actions, 0, 100, { commandFor: ({ skillId }) => ({ type: 'cast', skillId }) }), [
    { type: 'cast', skillId: 1_000 },
    { type: 'combat-start', concurrentOffsetMs: 120 },
    { type: 'cast', skillId: 2_000, concurrentOffsetMs: 200 },
    { type: 'wait', durationMs: 200 },
    { type: 'wait', durationMs: 100 }
  ]);
});

test('the importer adds a dodge offset only when takeoff overlaps the preceding replayed cast', () => {
  const cast = { id: 1, name: 'Channel', castTimeMs: 400 };
  const dodge = { id: -5, name: 'Dodge', inputControl: 'dodge', castTimeMs: 800 };
  for (const [takeoff, expectedOffset] of [
    [160, 160],
    [320, undefined]
  ]) {
    const rotation = buildReplayTimeline(
      [
        { start: 0, end: 400, eventIndex: 0, skill: cast, name: cast.name, skillId: cast.id },
        { start: takeoff, end: takeoff + 800, eventIndex: 1, skill: dodge, name: dodge.name, skillId: dodge.id }
      ],
      0,
      null,
      {
        commandFor: ({ skillId }) =>
          skillId === cast.id ? { type: 'cast', skillId, interruptAfterMs: 320 } : { type: 'cast', skillId }
      }
    );
    assert.equal(rotation.length, 2);
    assert.equal(rotation[1].skillId, dodge.id);
    assert.equal(rotation[1].concurrentOffsetMs, expectedOffset);
  }
});

test('weapon swaps retain their observed overlap with dodge through an intervening instant', () => {
  const instant = { id: 2_000, name: 'Instant', castTimeMs: 0 };
  const swap = { id: -3, name: 'Swap Weapons', castTimeMs: 0 };
  // A non-dodge cast still serializes swaps; dodge keeps the swap cooldown anchored to its actual input.
  for (const name of ['Dodge', 'Channel']) {
    const skill = { id: -5, name, castTimeMs: 800 };
    const actions = [
      { start: 0, end: 800, skill },
      { start: 100, end: 100, skill: instant },
      { start: 200, end: 200, skill: swap }
    ].map((action, eventIndex) => ({ ...action, eventIndex, name: action.skill.name, skillId: action.skill.id }));
    const rotation = buildReplayTimeline(actions, 0, null, {
      commandFor: ({ skillId }) => ({ type: 'cast', skillId })
    });
    assert.equal(
      rotation.find((command) => command.skillId === -3).concurrentOffsetMs,
      name === 'Dodge' ? 100 : undefined
    );
  }
});

test('the shared timeline rounds combat offsets relative to the skill, including the cast-end jitter window', () => {
  // A non-tick-aligned cast start proves we round elapsed time, not the absolute combat timestamp.
  const start = 137;
  for (const [elapsed, expected] of [
    [355, 360],
    [365, 360],
    [360, 360],
    [380, 400],
    [564, 560]
  ]) {
    const rotation = buildReplayTimeline(
      [
        {
          start,
          end: start + Math.max(400, elapsed),
          eventIndex: 0,
          skill: fixtureSkill,
          name: fixtureSkill.name,
          skillId: fixtureSkill.id
        }
      ],
      start,
      start + elapsed,
      {
        replayEnd: (action) => action.start + fixtureSkill.castTimeMs,
        commandFor: ({ skillId }) => ({ type: 'cast', skillId })
      }
    );
    assert.deepEqual(
      rotation.find((command) => command.type === 'combat-start'),
      { type: 'combat-start', concurrentOffsetMs: expected }
    );
    assert.ok(!rotation.some((command) => command.type === 'wait'));
  }
});

test('runtime alignment preserves mechanic-owned occupied intervals without adding waits', () => {
  // A source interval supplied by setup inference or a charge mechanic is already accounted for outside cast runtime.
  const rotation = buildReplayTimeline(
    [
      { start: 0, end: 1_200, eventIndex: 0, skill: fixtureSkill, name: 'Mind Stab', skillId: 1_000 },
      { start: 1_200, end: 1_600, eventIndex: 1, skill: fixtureSkill, name: 'Mind Stab', skillId: 1_000 }
    ],
    0,
    null,
    {
      hasObservedCastTime: ({ eventIndex }) => eventIndex !== 0,
      commandFor: ({ skillId }) => ({ type: 'cast', skillId })
    }
  );

  assert.deepEqual(rotation, [
    { type: 'cast', skillId: 1_000 },
    { type: 'cast', skillId: 1_000 }
  ]);
});

test('the shared player selector applies explicit matching and evidence ties consistently', () => {
  const players = [
    { id: 'a', recordedActionCount: 3 },
    { id: 'b', recordedActionCount: 3 }
  ];

  assert.equal(selectRotationPlayer(players).status, 'selection-required');
  assert.deepEqual(
    selectRotationPlayer(players, (player) => player.id === 'b'),
    {
      status: 'selected',
      player: players[1]
    }
  );
  assert.equal(selectRotationPlayer(players, (player) => player.id === 'missing').status, 'player-not-found');
});
