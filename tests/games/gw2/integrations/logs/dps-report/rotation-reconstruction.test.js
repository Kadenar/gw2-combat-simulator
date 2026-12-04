import assert from 'node:assert/strict';
import test from 'node:test';

import { readDpsReportRotationData } from '#gw2/app/import-export/logs/dps-report-rotation-import.js';
import { applyRotationImportPreview, previewDpsReportUrl } from '#gw2/app/import-export/rotation-import-dialog.js';
import { DpsReportError } from '#gw2/integrations/logs/dps-report/errors.js';
import { isDpsReportData, parseDpsReport } from '#gw2/integrations/logs/dps-report/parser.js';
import { reconstructDpsReportRotation } from '#gw2/integrations/logs/dps-report/rotation/index.js';
import { dpsReportId, dpsReportJsonUrl, fetchDpsReport } from '#gw2/integrations/logs/dps-report/url.js';
import {
  LOG_OPENER_WARNING,
  MUSHROOM_KINGS_BLESSING_NAME,
  MUSHROOM_KINGS_BLESSING_SKILL_ID
} from '#gw2/integrations/logs/shared/rotation/model.js';
import { simulateGw2 } from '#gw2/platform/simulation/simulate.js';
import { engineerCatalog, engineerProfession } from '#gw2/professions/engineer/profession.js';
import { rotationCatalog } from '#tests/helpers/rotation-catalog.js';

const skill = (id, name, extras = {}) => ({ id, name, ...extras });

// The minimal fixture exercises report contracts without
// pinning the supplied benchmark's full rotation or aggregate report shape.
function reportFixture() {
  return {
    eliteInsightsVersion: 'fixture',
    durationMS: 3_000,
    players: [
      {
        name: 'Fixture Amalgam',
        account: 'Fixture.1234',
        profession: 'Amalgam',
        rotation: [
          { id: 5822, skills: [{ castTime: -500, duration: 600, timeGained: 0 }] },
          { id: -37, skills: [{ castTime: 600, duration: 0, timeGained: 0 }] },
          { id: 5812, skills: [{ castTime: 100, duration: 0, timeGained: 0 }] },
          {
            id: -2,
            skills: [
              { castTime: 101, duration: 0, timeGained: 0 },
              { castTime: 700, duration: 0, timeGained: 0 }
            ]
          },
          { id: 5823, skills: [{ castTime: 150, duration: 600, timeGained: 0 }] },
          { id: 77163, skills: [{ castTime: 200, duration: 0, timeGained: 0 }] },
          { id: 76693, skills: [{ castTime: 800, duration: 1_000, timeGained: 0 }] },
          { id: 77013, skills: [{ castTime: 1_800, duration: 560, timeGained: 0 }] },
          {
            id: 6154,
            skills: [
              { castTime: 2_400, duration: 400, timeGained: 0 },
              { castTime: 2_840, duration: 0, timeGained: 0 }
            ]
          },
          { id: 90_000, skills: [{ castTime: 2_850, duration: 100, timeGained: 0 }] },
          { id: 90_001, skills: [{ castTime: 2_900, duration: 100, timeGained: 0 }] }
        ]
      }
    ],
    phases: [{ start: 0, end: 3_000, name: 'Full Fight', phaseType: 'Encounter' }],
    skillMap: {
      s5822: { name: 'Galvanic Bomb' },
      's-37': { name: 'Detonate (Throw Mine / Mine Field)', isInstantCast: true, isNotAccurate: true },
      s5812: { name: 'Bomb Kit', isInstantCast: true, isNotAccurate: true },
      's-2': { name: 'Weapon Swap', isSwap: true },
      s5823: { name: 'Fire Bomb' },
      s77163: { name: 'Defensive Protocol: Thorns', isInstantCast: true },
      s76693: { name: 'Offensive Protocol: Demolish' },
      s77013: { name: 'Offensive Protocol: Demolish' },
      s6154: { name: 'Overcharged Shot', isInstantCast: true, isNotAccurate: true },
      s90000: { name: 'Unknown Channel' },
      s90001: { name: 'Automatic Proc', isTraitProc: true }
    }
  };
}

function catalogFixture() {
  return rotationCatalog([
    skill(5822, 'Galvanic Bomb', { type: 'weapon', castTimeMs: 600, kitId: 5812 }),
    skill(5812, 'Bomb Kit', {
      type: 'utility',
      castTimeMs: 0,
      kitTransition: 'equip'
    }),
    skill(6111, 'Stow Bomb Kit', {
      type: 'utility',
      castTimeMs: 0,
      kitTransition: 'stow',
      kitId: 5812
    }),
    skill(6161, 'Throw Mine', { type: 'utility', castTimeMs: 400 }),
    skill(6162, 'Detonate', { type: 'utility', castTimeMs: 0 }),
    skill(5823, 'Fire Bomb', { type: 'weapon', castTimeMs: 600, kitId: 5812 }),
    skill(76640, 'Defensive Protocol: Thorns', { type: 'profession', castTimeMs: 0 }),
    skill(76693, 'Offensive Protocol: Demolish', { type: 'profession', castTimeMs: 1_560 }),
    skill(77013, 'Offensive Protocol: Demolish', { type: 'profession', castTimeMs: 560 }),
    skill(6154, 'Overcharged Shot', { type: 'weapon', castTimeMs: 400 }),
    skill(-3, 'Swap Weapons', { type: 'action', castTimeMs: 0 })
  ]);
}

function appFixture() {
  return {
    profession: { id: 'engineer', name: 'Engineer' },
    adapter: {
      eliteSpecialization: () => 'Amalgam',
      createBuildContext: () => ({ simulationConfig: () => ({ selectedMorphSkillIds: [76693, 76640] }) })
    },
    build: {
      selectedSkillIds: { Utility1: 5812 },
      selectedMorphSkillIds: [76693, 76640]
    },
    activeCatalog: catalogFixture()
  };
}

test('validates dps.report IDs and builds the public JSON endpoint', () => {
  const id = 'fhZX-20260622-152654_golem';

  assert.equal(dpsReportId(id), id);
  assert.equal(dpsReportId(`https://b.dps.report/${id}?foo=bar`), id);
  assert.equal(dpsReportId(`https://example.com/${id}`), null);
  const endpoint = new URL(dpsReportJsonUrl(`https://dps.report/${id}`));

  assert.equal(endpoint.origin, 'https://dps.report');
  assert.equal(endpoint.pathname, '/getJson');
  assert.equal(endpoint.searchParams.get('permalink'), `https://dps.report/${id}`);
});

test('validates Elite Insights player, phase, skill, and cast contracts', () => {
  const report = parseDpsReport(JSON.stringify(reportFixture()));

  assert.equal(isDpsReportData(report), true);
  assert.equal(report.players[0].rotation[0].skills[0].castTime, -500);
  assert.throws(
    () => parseDpsReport({ players: [], phases: [], skillMap: {} }),
    (error) => error instanceof DpsReportError && error.code === 'NO_PLAYER'
  );
  const invalid = reportFixture();

  invalid.players[0].rotation[0].skills[0].duration = 'bad';
  assert.throws(
    () => parseDpsReport(invalid),
    (error) => error instanceof DpsReportError && error.code === 'INVALID_ROTATION_CAST'
  );
});

test('fetches and validates the raw Elite Insights response', async () => {
  let requested = '';
  const report = await fetchDpsReport('fhZX-20260622-152654_golem', async (input) => {
    requested = String(input);

    return new Response(JSON.stringify(reportFixture()), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  });

  assert.match(requested, /^https:\/\/dps\.report\/getJson\?/);
  assert.equal(report.players[0].profession, 'Amalgam');
});

// Preserve a terminal stow's observed duration without requiring a synthetic skill or a later cast.
test('dps.report weapon stows become waits for Warrior and other professions', () => {
  for (const profession of ['Warrior', 'Chronomancer']) {
    const report = parseDpsReport({
      players: [
        {
          name: 'Fixture',
          profession,
          rotation: [
            { id: 1000, skills: [{ castTime: 0, duration: 400, timeGained: 0 }] },
            { id: 23285, skills: [{ castTime: 400, duration: 80, timeGained: 0 }] }
          ]
        }
      ],
      phases: [{ start: 0, end: 1000, name: 'Full Fight', phaseType: 'Encounter' }],
      skillMap: { s1000: { name: 'Fixture Skill' }, s23285: { name: 'Weapon Stow' } }
    });
    const result = reconstructDpsReportRotation(
      report,
      rotationCatalog([skill(1000, 'Fixture Skill', { type: 'weapon', castTimeMs: 400 })])
    );
    assert.deepEqual(result.rotation, [
      { type: 'combat-start' },
      { type: 'cast', skillId: 1000 },
      { type: 'wait', durationMs: 80 }
    ]);
    assert.deepEqual(result.warnings, [LOG_OPENER_WARNING]);
  }
});

test('an EI cancellation and a completed cast remain distinct when both end in the final replay tick', () => {
  const report = parseDpsReport({
    players: [
      {
        name: 'Fixture',
        profession: 'Chronomancer',
        rotation: [
          {
            id: 1000,
            skills: [
              { castTime: 0, duration: 376, timeGained: 0 },
              { castTime: 1000, duration: 376, timeGained: -24 }
            ]
          }
        ]
      }
    ],
    phases: [{ start: 0, end: 1500, name: 'Full Fight' }],
    skillMap: { s1000: { name: 'Fixture Skill' } }
  });
  const result = reconstructDpsReportRotation(
    report,
    rotationCatalog([skill(1000, 'Fixture Skill', { castTimeMs: 400 })])
  );
  const casts = result.rotation.filter((command) => command.type === 'cast');
  assert.deepEqual(
    casts.map((command) => command.interruptAfterMs != null),
    [false, true]
  );
});

test('snaps reconstructed dps.report waits to the nearest 40 ms action tick', () => {
  const report = parseDpsReport({
    players: [
      {
        name: 'Fixture Chronomancer',
        profession: 'Chronomancer',
        rotation: [
          {
            id: 1_000,
            skills: [
              { castTime: 0, duration: 400, timeGained: 0 },
              { castTime: 501, duration: 400, timeGained: 0 }
            ]
          }
        ]
      }
    ],
    phases: [{ start: 0, end: 1_000, name: 'Full Fight', phaseType: 'Encounter' }],
    skillMap: { s1000: { name: 'Mind Stab' } }
  });
  const result = reconstructDpsReportRotation(
    report,
    rotationCatalog([skill(1_000, 'Mind Stab', { type: 'weapon', castTimeMs: 400 })])
  );

  assert.deepEqual(
    result.rotation.filter((command) => command.type === 'wait').map((command) => command.durationMs),
    [120]
  );
});

// Elite Insights already synthesizes the training reset as a rotation cast; replay maps it to the platform marker.
test("dps.report Mushroom King's Blessing casts become cooldown resets", () => {
  const report = parseDpsReport({
    players: [
      {
        name: 'Fixture Chronomancer',
        profession: 'Chronomancer',
        rotation: [
          {
            id: MUSHROOM_KINGS_BLESSING_SKILL_ID,
            skills: [{ castTime: 500, duration: 0, timeGained: 0 }]
          }
        ]
      }
    ],
    phases: [{ start: 0, end: 1_000, name: 'Full Fight', phaseType: 'Encounter' }],
    skillMap: {
      [`s${MUSHROOM_KINGS_BLESSING_SKILL_ID}`]: {
        name: MUSHROOM_KINGS_BLESSING_NAME,
        isInstantCast: true
      }
    }
  });
  const result = reconstructDpsReportRotation(report, catalogFixture());

  assert.ok(result.rotation.some((command) => command.type === 'cooldown-reset'));
  assert.ok(result.warnings.every((warning) => !warning.includes('could not be matched')));
});

test('restores an EI-omitted Sun Edge only from its complete sword-chain gap', () => {
  const fixture = reportFixture();
  fixture.players[0].profession = 'Mechanist';
  fixture.players[0].rotation = [
    { id: 69565, skills: [{ castTime: 0, duration: 840, timeGained: 0 }] },
    { id: 69906, skills: [{ castTime: 1280, duration: 480, timeGained: 0 }] },
    { id: 70771, skills: [{ castTime: 1760, duration: 720, timeGained: 0 }] }
  ];
  fixture.skillMap = {
    s69565: { name: 'Radiant Arc' },
    s69906: { name: 'Sun Ripper', autoAttack: true },
    s70771: { name: 'Gleam Saber', autoAttack: true }
  };

  const result = reconstructDpsReportRotation(parseDpsReport(fixture), engineerCatalog);
  const replay = simulateGw2({
    profession: engineerProfession,
    config: { specialization: 'Mechanist' },
    rotation: result.rotation
  });

  // EI can omit the root cast while retaining its exact occupied interval and later chain steps.
  assert.equal(result.actions.find((action) => action.name === 'Sun Edge')?.metadataAccurate, false);
  assert.deepEqual(replay.warnings, []);
});

test('only the matching mech animation can interrupt a recorded player command', () => {
  const fixture = reportFixture();
  const player = fixture.players[0];
  player.profession = 'Mechanist';
  player.rotation = [{ id: 63141, skills: [{ castTime: 500, duration: 0 }] }];
  fixture.skillMap = { s63141: { name: 'Barrier Burst' } };
  const baseline = reconstructDpsReportRotation(parseDpsReport(fixture), engineerCatalog);

  // A nearby cast or another skill at the same time belongs to a different activation.
  for (const [skillId, start, matches] of [
    [63141, 500, true],
    [63141, 499, false],
    [63188, 500, false]
  ]) {
    player.minions = [{ name: 'Jade Mech', rotation: [{ id: skillId, skills: [{ castTime: start, duration: 800 }] }] }];
    const result = reconstructDpsReportRotation(parseDpsReport(fixture), engineerCatalog);
    assert.deepEqual(result.sourceActions, baseline.sourceActions);
    const command = result.rotation.find((entry) => entry.type === 'cast' && entry.skillId === 63141);
    assert.ok(command);
    assert.equal(command.interruptAfterMs != null, matches);
  }
});

test('keeps Vent Exhaust trait-proc rows out of Engineer rotations without relying on EI metadata', () => {
  const fixture = reportFixture();
  fixture.players[0].rotation.push({ id: 43630, skills: [{ castTime: 2_750, duration: 0, timeGained: 0 }] });
  fixture.skillMap.s43630 = { name: 'Vent Exhaust', isInstantCast: true };
  const catalog = rotationCatalog([
    ...catalogFixture().skills,
    skill(43630, 'Vent Exhaust', { type: 'profession', castTimeMs: 0 })
  ]);

  const result = reconstructDpsReportRotation(parseDpsReport(fixture), catalog);

  assert.equal(
    result.actions.some((action) => action.name === 'Vent Exhaust'),
    false
  );
  assert.equal(
    result.rotation.some((command) => command.skillId === 43630),
    false
  );
});

test('ties a jittered Engineer kit transition after its outgoing weapon cast', () => {
  const fixture = reportFixture();
  fixture.durationMS = 6000;
  fixture.phases[0].end = 6000;
  fixture.players[0].rotation = [
    { id: 30088, skills: [{ castTime: 1001, duration: 680, timeGained: 0 }] },
    { id: 6020, skills: [{ castTime: 1000, duration: 0, timeGained: 0 }] },
    {
      id: -2,
      skills: [
        { castTime: 1001, duration: 0, timeGained: 0 },
        { castTime: 2361, duration: 0, timeGained: 0 },
        { castTime: 3201, duration: 0, timeGained: 0 },
        { castTime: 4920, duration: 0, timeGained: 0 }
      ]
    },
    { id: 5807, skills: [{ castTime: 1681, duration: 680, timeGained: 0 }] },
    { id: 30665, skills: [{ castTime: 3000, duration: 1920, timeGained: 0 }] },
    { id: 5812, skills: [{ castTime: 3200, duration: 0, timeGained: 0 }] }
  ];
  fixture.skillMap = {
    s30088: { name: 'Electro-whirl' },
    s6020: { name: 'Grenade Kit', isInstantCast: true, isNotAccurate: true },
    's-2': { name: 'Weapon Swap', isSwap: true },
    s5807: { name: 'Shrapnel Grenade' },
    s30665: { name: 'Rocket Charge' },
    s5812: { name: 'Bomb Kit', isInstantCast: true, isNotAccurate: true }
  };

  const [hammer, kit, swap, ...later] = fixture.players[0].rotation;
  // EI groups by skill, so every traversal order must preserve one kit entry after the outgoing weapon input.
  for (const groups of [
    [hammer, kit, swap],
    [hammer, swap, kit],
    [kit, hammer, swap],
    [kit, swap, hammer],
    [swap, hammer, kit],
    [swap, kit, hammer]
  ]) {
    fixture.players[0].rotation = [...groups, ...later];
    const result = reconstructDpsReportRotation(parseDpsReport(fixture), engineerCatalog);
    const names = result.rotation.map((command) => engineerCatalog.skillsById.get(command.skillId)?.name);
    const electroIndex = names.indexOf('Electro-whirl');
    const kitIndex = names.indexOf('Grenade Kit');
    const grenadeIndex = names.indexOf('Shrapnel Grenade');

    assert.ok(electroIndex < kitIndex && kitIndex < grenadeIndex);
    assert.equal(names.includes('Swap Weapons'), false);
    assert.equal(names.slice(kitIndex, grenadeIndex).includes('Stow Grenade Kit'), false);
    assert.equal(
      result.actions.find((action) => action.name === 'Electro-whirl').timestampMs,
      result.actions.find((action) => action.name === 'Grenade Kit').timestampMs
    );
  }
});

test('an opening kit attack identifies its later stow without cancelling a utility or inventing preparation', () => {
  const fixture = reportFixture();
  fixture.players[0].rotation = [
    { id: 5822, skills: [{ castTime: 0, duration: 600 }] },
    { id: 6161, skills: [{ castTime: 600, duration: 360 }] },
    { id: -2, skills: [{ castTime: 720, duration: 0 }] },
    { id: 6162, skills: [{ castTime: 1000, duration: 0 }] }
  ];
  fixture.skillMap = {
    s5822: { name: 'Galvanic Bomb' },
    s6161: { name: 'Throw Mine' },
    's-2': { name: 'Weapon Swap', isSwap: true },
    s6162: { name: 'Detonate' }
  };
  const imported = reconstructDpsReportRotation(parseDpsReport(fixture), engineerCatalog);
  const names = imported.rotation.map((command) => engineerCatalog.skillsById.get(command.skillId)?.name);
  assert.ok(names.includes('Stow Bomb Kit'));
  assert.equal(names.includes('Swap Weapons'), false);
  assert.equal(names.includes('Bomb Kit'), false);

  // Supply the omitted preparation explicitly; the represented stow must allow the mine's follow-up to become ready.
  const result = simulateGw2({
    profession: engineerProfession,
    rotation: [{ type: 'cast', skillId: 5812 }, ...imported.rotation],
    config: { specialization: 'Amalgam', selectedSkillIds: [5812, 6161] }
  });
  assert.deepEqual(result.warnings, []);
  const detonate = result.steps.find((step) => step.skillId === 6162);
  assert.ok(detonate && !detonate.invalid);
});

// A stow can report both the immediate bar change and the outgoing kit cast's completion.
test('Engineer kit stows suppress only the corroborating cast-end swap and retain source evidence', () => {
  for (const offset of [-2, 0, 2, 26]) {
    const fixture = reportFixture();
    fixture.players[0].rotation = [
      { id: -2, skills: [400, 1000 + offset, 2500].map((castTime) => ({ castTime, duration: 0 })) },
      { id: 5823, skills: [{ castTime: 0, duration: 1000 }] }
    ];
    const result = reconstructDpsReportRotation(parseDpsReport(fixture), catalogFixture());
    assert.deepEqual(
      result.actions.filter((action) => action.kind === 'weapon-swap').map((action) => action.timestampMs),
      offset === 26 ? [1026, 2500] : [2500]
    );
    assert.equal(result.actions.filter((action) => action.skillId === 6111).length, 1);
    assert.ok(result.sourceActions.some((action) => action.rawSkillId === -2 && action.startMs === 1000 + offset));
    assert.equal(result.rotation.find((command) => command.skillId === 5823).interruptAfterMs, undefined);
  }
});

// A new kit entry or weapon attack ends the evidence linking a later swap to the previous stow.
test('Engineer kit-stow corroboration does not consume a later bar transition', () => {
  for (const skillId of [5812, 6154]) {
    const fixture = reportFixture();
    fixture.players[0].rotation = [
      { id: 5823, skills: [{ castTime: 0, duration: 1000 }] },
      { id: -2, skills: [400, 1000].map((castTime) => ({ castTime, duration: 0 })) },
      { id: skillId, skills: [{ castTime: 600, duration: skillId === 5812 ? 0 : 100 }] }
    ];
    const result = reconstructDpsReportRotation(parseDpsReport(fixture), catalogFixture());
    const transition = result.actions.find((action) => action.timestampMs === 1000);
    assert.equal(transition.skillId, skillId === 5812 ? 6111 : -3);
  }
});

test('paired Engineer bundle swaps recover an unused kit only for an unambiguous loadout', () => {
  // Entry and exit signals survive even when EI omits the equip pseudo-cast because no kit skill was used.
  const fixture = reportFixture();
  fixture.players[0].profession = 'Mechanist';
  fixture.players[0].rotation = [
    { id: -2, skills: [100, 1100].map((castTime) => ({ castTime, duration: 0 })) },
    { id: 63293, skills: [{ castTime: 500, duration: 0 }] },
    { id: 72944, skills: [{ castTime: 1300, duration: 440 }] }
  ];
  fixture.skillMap = {
    's-2': { name: 'Weapon Swap', isSwap: true },
    s63293: { name: 'Crisis Zone' },
    s72944: { name: 'Puncturing Jab' }
  };
  const report = parseDpsReport(fixture);
  const imported = reconstructDpsReportRotation(report, engineerCatalog, {
    professionConfig: { selectedSkillIds: { Utility1: 5805 } }
  });
  const entry = imported.actions.find((action) => action.name === 'Grenade Kit');
  const exit = imported.actions.find((action) => action.name === 'Stow Grenade Kit');
  assert.ok(entry && exit);
  assert.equal(exit.timestampMs - entry.timestampMs, 1000);
  assert.ok(imported.rotation.some((command) => command.type === 'wait'));
  const result = simulateGw2({
    profession: engineerProfession,
    rotation: imported.rotation,
    config: { specialization: 'Mechanist', selectedSkillIds: [5805], selectedTraitIds: [2276] }
  });
  assert.deepEqual(result.warnings, []);
  for (const selectedSkillIds of [[], [5805, 5812]]) {
    const ambiguous = reconstructDpsReportRotation(report, engineerCatalog, { professionConfig: { selectedSkillIds } });
    assert.equal(
      ambiguous.actions.some((action) => action.name === 'Grenade Kit'),
      false
    );
  }
});

test('Forge replaces an equipped kit without a redundant stow or cancelling overlapping toolbelt casts', () => {
  const fixture = reportFixture();
  fixture.players[0].profession = 'Holosmith';
  // Include kit entry/exit, both Forge exits, an overlapping cast, and an unrelated real swap.
  const entries = [
    [5812, 'Bomb Kit', 100, 0],
    [42938, 'Engage Photon Forge', 700, 0],
    [1000, 'Toolbelt cast', 800, 600],
    [41123, 'Deactivate Photon Forge', 1000, 0],
    [45219, 'Deactivate Photon Forge (Hot)', 2000, 0],
    [5812, 'Bomb Kit', 2200, 0]
  ];
  fixture.players[0].rotation = [
    ...entries.map(([id, , castTime, duration]) => ({ id, skills: [{ castTime, duration }] })),
    { id: -2, skills: [101, 699, 701, 1001, 2001, 2201, 2500, 2800].map((castTime) => ({ castTime, duration: 0 })) }
  ];
  for (const [id, name] of entries) fixture.skillMap[`s${id}`] = { name };
  const catalog = rotationCatalog([
    ...catalogFixture().skills,
    ...entries.slice(1, -1).map(([id, name, , duration]) => skill(id, name, { castTimeMs: duration }))
  ]);
  const result = reconstructDpsReportRotation(parseDpsReport(fixture), catalog);

  assert.deepEqual(
    result.actions.filter((action) => action.name === 'Swap Weapons').map((action) => action.timestampMs),
    [2800]
  );
  assert.deepEqual(
    result.actions.filter((action) => action.name === 'Stow Bomb Kit').map((action) => action.timestampMs),
    [2500]
  );
  for (const id of [42938, 41123, 45219]) assert.ok(result.rotation.some((command) => command.skillId === id));
});

test('imports reported Mechanist commands and Overclock without replaying passive Rocket Punch', async () => {
  const commands = [
    [63334, 'Rolling Smash'],
    [63121, 'Jade Mortar'],
    [63367, 'Discharge Array'],
    [63095, 'Overclock Signet']
  ];
  const entries = [...commands, [63185, 'Rocket Punch']];
  const input = {
    players: [
      {
        name: 'Fixture Mechanist',
        profession: 'Mechanist',
        rotation: entries.map(([id], index) => ({
          id,
          skills: [{ castTime: 1000 + index * 1000, duration: 0 }]
        }))
      }
    ],
    phases: [{ start: 0, end: 6000, name: 'Full Fight' }],
    skillMap: Object.fromEntries(entries.map(([id, name]) => [`s${id}`, { name, isInstantCast: true }]))
  };
  const app = appFixture();
  app.activeCatalog = engineerCatalog;
  app.adapter.eliteSpecialization = () => 'Mechanist';

  const imported = await readDpsReportRotationData(input, app);

  // Command inputs survive the app's strict import boundary; the unlabelled passive proc does not.
  assert.deepEqual(
    imported.rotation.filter((command) => command.skillId > 0).map((command) => command.skillId),
    commands.map(([id]) => id)
  );
  assert.equal(imported.actionCount, commands.length);
  assert.deepEqual(imported.warnings, [
    'The log may omit opening casts or pre-combat setup. Review and complete the opener before simulating.'
  ]);
});

test('keeps simulator-generated Engineer packets out of imported rotations', () => {
  const fixture = reportFixture();
  fixture.players[0].rotation.push({ id: 73064, skills: [{ castTime: 2_750, duration: 0, timeGained: 0 }] });
  fixture.skillMap.s73064 = { name: 'Focused Devastation', isInstantCast: true, isNotAccurate: true };
  const catalog = rotationCatalog([
    ...catalogFixture().skills,
    skill(73064, 'Focused Devastation', { type: 'weapon', castTimeMs: 0, rotationInputExcluded: true })
  ]);

  const result = reconstructDpsReportRotation(parseDpsReport(fixture), catalog);

  // Focused Devastation is generated by Engineer spear mechanics, so importing it as a cast would double the packet.
  assert.equal(
    result.actions.some((action) => action.name === 'Focused Devastation'),
    false
  );
  assert.equal(
    result.rotation.some((command) => command.skillId === 73064),
    false
  );
});

test('the app importer previews fetched dps.report data before applying it', async () => {
  const imported = await readDpsReportRotationData(reportFixture(), appFixture());

  assert.equal(imported.playerLabel, 'Fixture Amalgam (Fixture.1234)');
  assert.equal(imported.phaseLabel, 'Full Fight');
  assert.equal(
    imported.rotation.some((command) => command.type === 'cast' && command.skillId === 6111),
    true
  );

  const app = appFixture();
  const changedCalls = [];
  const originalRotation = [{ type: 'wait', durationMs: 250 }];

  app.build.rotation = originalRotation;
  app.changed = (...args) => changedCalls.push(args);
  const preview = await previewDpsReportUrl(
    'fhZX-20260622-152654_golem',
    app,
    async () => new Response(JSON.stringify(reportFixture()), { status: 200 })
  );

  assert.deepEqual(preview.rotation, imported.rotation);
  assert.strictEqual(app.build.rotation, originalRotation);
  assert.deepEqual(changedCalls, []);

  applyRotationImportPreview(app, preview);

  assert.deepEqual(app.build.rotation, imported.rotation);
  assert.notStrictEqual(app.build.rotation, preview.rotation);
  // Applying a rotation publishes once without rebuilding static or gear views or supplying change options.
  assert.deepEqual(changedCalls, [[false, false, undefined]]);
});
