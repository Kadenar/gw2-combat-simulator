import assert from 'node:assert/strict';
import test from 'node:test';

import { displayedWeaponSkills } from '#gw2/app/rotation/palette/model.js';
import { baseAttributeInputs } from '#gw2/platform/attributes/inputs.js';
import { GW2_TICK_MS } from '#gw2/platform/combat/clock.js';
import { RELIC_IDS } from '#gw2/platform/equipment/relics/data.js';
import { MESMER_CORE_CLONE_ATTACKS } from '#gw2/professions/mesmer/core/skills/weapons/clone-attacks.js';
import { MESMER_SKILL_IDS as ID, MESMER_TRAIT_IDS as TRAIT } from '#gw2/professions/mesmer/data/ids.js';
import { mesmerCatalog, mesmerProfession } from '#gw2/professions/mesmer/profession.js';
import { MESMER_MIRAGE_AMBUSH_SKILLS } from '#gw2/professions/mesmer/specializations/mirage/skills/index.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { defaultSimulationConfig } from '#tests/helpers/fixture-harness-core.js';
import { createDefaultConfig, runMesmer, simulateMesmer } from '#tests/helpers/mesmer-simulation.js';
import { observedRuntime, planningFixture } from '#tests/helpers/observed-runtime.js';
import { paletteInputFixture } from '#tests/helpers/palette.js';
import { assertFlooredDamageMultiplier, assertRoundedDamageMultiplier } from '#tests/helpers/rounded-damage.js';

// Mirage tests cover endurance, cloak, ambushes, mirrors, and specialization traits.
test('a tied independent hit does not move Phantom Pain ahead of the player shatter', () => {
  const firstHits = [];
  for (const concurrentOffsetMs of [760, 800, 840]) {
    const result = runMesmer(
      [
        { type: 'cast', skillId: ID.MIND_WRACK, concurrentOffsetMs },
        { type: 'wait', durationMs: 1000 }
      ],
      {
        ...createDefaultConfig(),
        specialization: 'Mirage',
        initialResource: 3,
        selectedTraitIds: [TRAIT.PHANTOM_PAIN]
      },
      {
        initialize(runtime) {
          runtime.effects.emit({
            kind: 'packet',
            event: {
              type: 'damage',
              at: 0.8,
              source: 'fixture',
              sourceId: 'independent',
              actorType: 'player',
              flatDamage: 1
            }
          });
        }
      }
    );
    assert.deepEqual(result.warnings, []);
    const hits = result.resolvedEvents.filter((event) => event.type === 'damage' && event.skillId === ID.MIND_WRACK);
    firstHits.push(hits[0].damage);
    assert.ok(
      hits.slice(1).every((event) => event.damage > hits[0].damage),
      'later shatters benefit from Phantom Pain'
    );
  }

  assert.equal(firstHits[1], firstHits[0]);
  assert.equal(firstHits[2], firstHits[0]);
});

test('Mirage dodge spends 50 endurance and waits for continuous regeneration', () => {
  const result = simulateMesmer(
    ['Dodge / Mirage Cloak', 'Dodge / Mirage Cloak', 'Dodge / Mirage Cloak'],
    defaultSimulationConfig({
      specialization: 'Mirage',
      initialResource: 0,
      boons: { ...defaultSimulationConfig().boons, vigor: false }
    })
  );

  assert.deepEqual(
    result.steps.map((step) => step.start),
    [0, 0, 10000]
  );
  assert.ok(result.planningState.profession[STATE.ENDURANCE].value < 0.01);
  assert.equal(result.planningState.profession[STATE.ENDURANCE].maximum, 100);
  assert.equal(result.planningState.ammoBySkillId[ID.DODGE_MIRAGE_CLOAK], undefined);
});

// Endurance grants preserve fractional regeneration and cap the total, independent of skill cooldown modifiers.
test('Mirage endurance preserves partial regeneration through Energy sigil grants and feeds its palette bar', () => {
  const config = {
    specialization: 'Mirage',
    initialResource: 0,
    boons: { vigor: false },
    sigilSets: [{ names: ['Energy'] }, { names: ['Energy'] }]
  };
  for (const [dodges, expected] of [
    [1, 100],
    [2, 55]
  ]) {
    const result = simulateMesmer(
      [
        '__combat_start',
        ...Array(dodges).fill('Dodge / Mirage Cloak'),
        { name: '__wait', waitMs: 1000 },
        'Swap Weapons'
      ],
      config
    );
    assert.ok(Math.abs(result.planningState.profession[STATE.ENDURANCE].value - expected) < 0.01);
    assert.equal(result.planningState.ammoBySkillId[ID.DODGE_MIRAGE_CLOAK], undefined);
    const view = mesmerProfession.ui
      .resourceViews({
        catalog: mesmerCatalog,
        specialization: 'Mirage',
        professionState: result.planningState.profession
      })
      .find((resource) => resource.id === 'endurance');
    assert.equal(view.value, result.planningState.profession[STATE.ENDURANCE].value);
    assert.equal(view.maximum, 100);
    assert.equal(view.displayMode, 'bar');
    assert.equal(view.paletteSkillId, ID.DODGE_MIRAGE_CLOAK);
    assert.deepEqual(result.warnings, []);
  }
});

// Vigor contributes only while active, and continuous regeneration returns to base speed after expiry.
test("Nomad's Endurance accelerates dodge recovery across application and expiry", () => {
  const dodge = { type: 'cast', skillId: ID.DODGE_MIRAGE_CLOAK };
  const wait = (durationMs) => ({ type: 'wait', durationMs });
  for (const [label, rotation, expected, vigor] of [
    ['active at dodge', ['Mind Wrack', wait(100), dodge, dodge, dodge, dodge], [120, 120, 8680, 18680], false],
    ['gained during recovery', [dodge, dodge, wait(1000), 'Mind Wrack', dodge, dodge], [0, 0, 8520, 18520], false],
    [
      'stacked duration',
      [dodge, dodge, 'Mind Wrack', wait(1000), 'Cry of Frustration', dodge, dodge],
      [0, 0, 7000, 17000],
      false
    ],
    ['expired before dodge', ['Mind Wrack', wait(3100), dodge, dodge, dodge], [3120, 3120, 13120], false],
    [
      'long wait across expiry',
      [dodge, dodge, 'Mind Wrack', wait(20000), dodge, dodge, dodge],
      [0, 0, 20000, 20000, 30000],
      false
    ],
    ['permanent vigor', ['Mind Wrack', dodge, dodge, dodge, dodge], [0, 0, 6680, 13360], true]
  ]) {
    const result = simulateMesmer(rotation, {
      specialization: 'Mirage',
      initialResource: 3,
      selectedTraitIds: [TRAIT.NOMADS_ENDURANCE],
      boons: { vigor }
    });
    assert.deepEqual(result.warnings, [], label);
    const starts = result.steps.filter((step) => step.skillId === ID.DODGE_MIRAGE_CLOAK).map((step) => step.start);
    assert.deepEqual(starts, expected.map(Math.round), label);
  }
});

test('Mirage Cloak enables an explicit ambush instead of auto-casting it', () => {
  const config = defaultSimulationConfig({
    specialization: 'Mirage',
    primaryWeapon: 'Axe',
    secondaryWeapon: 'Pistol',
    initialResource: 0
  });
  const cloakOnly = simulateMesmer(['Dodge / Mirage Cloak'], config);

  assert.equal(
    cloakOnly.resolvedEvents.some((event) => event.type === 'damage' && event.skillName === 'Imaginary Axes'),
    false
  );
  assert.equal(cloakOnly.planningState.profession[STATE.AVAILABLE_AMBUSH].name, 'Imaginary Axes');
  assert.equal(cloakOnly.planningState.profession[STATE.AVAILABLE_AMBUSH].source, 'Dodge / Mirage Cloak');
  const axeSkillOne = mesmerCatalog.skills.filter(
    (skill) => skill.type === 'Weapon' && skill.weapon === 'Axe' && skill.slot === 'Weapon_1'
  );
  const paletteInput = paletteInputFixture({
    planning: cloakOnly.planningState,
    build: { weapons: ['Axe', 'Pistol'] },
    catalog: mesmerCatalog,
    ui: mesmerProfession.ui,
    specialization: 'Mirage'
  });

  assert.deepEqual(
    displayedWeaponSkills(paletteInput, axeSkillOne).map((skill) => skill.name),
    ['Imaginary Axes']
  );

  const used = simulateMesmer(['Dodge / Mirage Cloak', 'Imaginary Axes'], config);

  assert.deepEqual(
    used.steps.map((step) => step.skillName),
    ['Dodge / Mirage Cloak', 'Imaginary Axes']
  );
  assert.ok(
    used.resolvedEvents.some(
      (event) => event.type === 'damage' && event.skillName === 'Imaginary Axes' && event.source === 'Player'
    )
  );
  assert.equal(used.planningState.profession[STATE.AVAILABLE_AMBUSH], null);
  paletteInput.planning = used.planningState;
  assert.deepEqual(
    displayedWeaponSkills(paletteInput, axeSkillOne).map((skill) => skill.name),
    ['Lacerating Chop']
  );
});

test('ambush skills cannot be cast without an active ambush window', () => {
  const result = simulateMesmer(
    ['Phantom Razor'],
    defaultSimulationConfig({
      specialization: 'Mirage',
      primaryWeapon: 'Dagger',
      secondaryWeapon: 'Sword',
      initialResource: 0
    })
  );

  assert.equal(result.steps.filter((step) => !step.invalid).length, 0);
  assert.match(result.warnings[0].message, /no active Mirage Cloak ambush window/);
});

test('cancelling an ambush preserves the cloak window across a weapon swap', () => {
  const result = simulateMesmer(
    ['Dodge / Mirage Cloak', { name: 'Chaos Vortex', interruptMs: 40 }, 'Swap Weapons', 'Imaginary Axes'],
    {
      specialization: 'Mirage',
      primaryWeapon: 'Staff',
      secondaryWeapon: '',
      weaponSet2Primary: 'Axe',
      weaponSet2Secondary: 'Torch',
      initialResource: 0
    }
  );
  assert.deepEqual(result.warnings, []);
  assert.ok(result.steps.some((step) => step.skillName === 'Imaginary Axes' && !step.invalid));
  assert.equal(result.planningState.profession[STATE.AVAILABLE_AMBUSH], null);
  assert.equal(
    result.resolvedEvents.some((event) => event.type === 'damage' && event.skillName === 'Chaos Vortex'),
    false
  );
});

test('all terrestrial Mirage weapons execute their correct ambush', () => {
  const pairs = [
    ['Axe', 'Imaginary Axes'],
    ['Dagger', 'Phantom Razor'],
    ['Greatsword', 'Split Surge'],
    ['Rifle', 'Effervescence'],
    ['Scepter', 'Ether Barrage'],
    ['Spear', 'Fractured Glass'],
    ['Staff', 'Chaos Vortex'],
    ['Sword', 'Mirage Thrust']
  ];

  for (const [weapon, ambush] of pairs) {
    const result = simulateMesmer(
      ['Dodge / Mirage Cloak', ambush],
      defaultSimulationConfig({
        specialization: 'Mirage',
        primaryWeapon: weapon,
        secondaryWeapon: '',
        initialResource: 0
      })
    );

    assert.deepEqual(
      result.steps.map((step) => step.skillName),
      ['Dodge / Mirage Cloak', ambush],
      weapon
    );
    assert.ok(
      result.resolvedEvents.some(
        (event) => event.type === 'damage' && event.skillName === ambush && event.source === 'Player'
      ),
      weapon
    );
  }
});

test('a weapon swap after Fractured Glass packets keeps the spear ambush', () => {
  const result = simulateMesmer(
    [
      'Dodge / Mirage Cloak',
      { name: '__wait', waitMs: 200 },
      'Fractured Glass',
      { name: '__wait', waitMs: 171 },
      'Swap Weapons'
    ],
    defaultSimulationConfig({
      specialization: 'Mirage',
      initialResource: 0,
      primaryWeapon: 'Greatsword',
      secondaryWeapon: '',
      weaponSet2Primary: 'Spear',
      weaponSet2Secondary: '',
      startingWeaponSet: 2
    })
  );

  assert.equal(
    result.resolvedEvents.filter((event) => event.type === 'damage' && event.skillName === 'Fractured Glass').length,
    7
  );
});

test('Split Surge resolves its three beam packets with per-hit Might and Vulnerability', () => {
  const result = simulateMesmer(
    ['Dodge / Mirage Cloak', 'Split Surge', { name: 'Signet of Midnight', offset: 700 }],
    defaultSimulationConfig({
      specialization: 'Mirage',
      primaryWeapon: 'Greatsword',
      secondaryWeapon: '',
      selectedSkillIds: [10234],
      initialResource: 0
    })
  );
  const vulnerability = result.events.filter(
    (event) => event.type === 'condition' && event.skillName === 'Split Surge' && event.condition === 'Vulnerability'
  );
  assert.ok(
    vulnerability.every(
      (event) =>
        event.name === 'Split Surge - Vulnerability' &&
        event.sourceId === ID.SPLIT_SURGE &&
        event.skillId === ID.SPLIT_SURGE &&
        event.applicationIndex === 1 &&
        event.totalApplications === 1
    )
  );
  const overlappingAction = result.events.find(
    (event) => event.type === 'action' && event.skillName === 'Signet of Midnight'
  );

  assert.ok(vulnerability.at(-1).at < overlappingAction.at);
  assert.ok(vulnerability.at(-1).eventOrder < overlappingAction.eventOrder);
});

test('Mirage self-Might triggers Relic of Mistburn', () => {
  const result = simulateMesmer(
    ['Dodge / Mirage Cloak', 'Split Surge'],
    defaultSimulationConfig({
      specialization: 'Mirage',
      primaryWeapon: 'Greatsword',
      secondaryWeapon: '',
      initialResource: 0,
      relic: 'Mistburn',
      boons: { ...defaultSimulationConfig().boons, might: 0 }
    })
  );
  // Count the resolver-owned grant, not its scheduling prediction.
  const bonusMight = result.resolvedEvents.filter((event) => event.sourceId === `relic.${RELIC_IDS.MISTBURN}`);

  assert.deepEqual(
    bonusMight.map((event) => ({ duration: event.duration, stacks: event.stacks, triggeredBy: event.triggeredBy })),
    [{ duration: 8, stacks: 1, triggeredBy: 'Split Surge' }]
  );
});

test('Riddle of Sand applies to the first ambush and refreshes on shatter', () => {
  const result = simulateMesmer(
    ['Dodge / Mirage Cloak', 'Imaginary Axes', 'Mind Wrack', 'Sand through Glass', 'Imaginary Axes'],
    defaultSimulationConfig({
      specialization: 'Mirage',
      selectedTraitIds: [TRAIT.RIDDLE_OF_SAND],
      selectedSkillIds: [43064],
      primaryWeapon: 'Axe',
      secondaryWeapon: 'Pistol',
      initialResource: 0
    })
  );
  const riddles = result.resolvedEvents.filter(
    (event) => event.type === 'condition' && event.name.includes('Riddle of Sand')
  );
  // Different ambush skills retain the granting trait's comparison identity.
  assert.ok(riddles.every((event) => event.traitId === TRAIT.RIDDLE_OF_SAND && event.procActivation));

  assert.equal(
    riddles.reduce((sum, event) => sum + event.stacks, 0),
    4
  );
  assert.ok(riddles.every((event) => event.condition === 'Confusion' && event.stacks === 1 && event.duration === 4));
});

test('Infinite Horizon commands active clones to ambush when cloak is gained', () => {
  const result = simulateMesmer(
    ['Dodge / Mirage Cloak', { type: 'wait', durationMs: 2000 }],
    defaultSimulationConfig({
      specialization: 'Mirage',
      selectedTraitIds: [TRAIT.INFINITE_HORIZON],
      primaryWeapon: 'Staff',
      secondaryWeapon: '',
      initialResource: 3
    })
  );
  const cloneHits = result.resolvedEvents.filter(
    (event) => event.type === 'damage' && event.skillId === ID.CHAOS_VORTEX && event.source === 'Clone'
  );

  assert.equal(cloneHits.length, 3);
  assert.equal(
    result.resolvedEvents.some(
      (event) => event.type === 'damage' && event.skillName === 'Chaos Vortex' && event.source === 'Player'
    ),
    false
  );
});

// A dodge during False Oasis can reach the new clone before the heal finishes.
test('False Oasis grants Self-Deception in time for a concurrent cloak', () => {
  const run = (...steps) =>
    simulateMesmer([...steps, { type: 'wait', durationMs: 2000 }], {
      specialization: 'Mirage',
      primaryWeapon: 'Staff',
      initialResource: 1,
      selectedSkillIds: [ID.FALSE_OASIS],
      selectedTraitIds: [TRAIT.INFINITE_HORIZON, TRAIT.SELF_DECEPTION]
    });
  const result = run(ID.FALSE_OASIS, { type: 'cast', skillId: ID.DODGE_MIRAGE_CLOAK, concurrentOffsetMs: 760 });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.planningState.profession[STATE.RESOURCE], 2);
  const gain = result.events.find(
    (event) => event.type === 'resource' && event.reason === 'Self-Deception: False Oasis'
  );
  assert.ok(
    result.resolvedEvents.some(
      (event) =>
        event.type === 'damage' && event.skillId === ID.CHAOS_VORTEX && event.metadata.cloneId === gain.created[0].id
    )
  );

  const interrupted = run({ name: 'False Oasis', interruptMs: 240 });
  assert.deepEqual(interrupted.warnings, []);
  assert.equal(interrupted.planningState.profession[STATE.RESOURCE], 1);
});

// Shattering stops a staff clone's windup. Its released bolt keeps the original clone's conditions.
test('Chaos Vortex survives shatter only after launch', () => {
  const run = (waitMs) =>
    simulateMesmer(
      ['Dodge / Mirage Cloak', { type: 'wait', durationMs: waitMs }, 'Mind Wrack', { type: 'wait', durationMs: 2000 }],
      {
        specialization: 'Mirage',
        primaryWeapon: 'Staff',
        initialResource: 1,
        selectedTraitIds: [TRAIT.INFINITE_HORIZON]
      }
    ).resolvedEvents.filter((event) => event.skillId === ID.CHAOS_VORTEX && event.summonKind === 'clone');
  assert.deepEqual(run(480), []);
  const released = run(1200);
  const hit = released.find((event) => event.type === 'damage');
  assert.ok(hit);
  assert.ok(released.some((event) => event.type === 'condition' && event.summonOwner === hit.summonOwner));
});

// Clone ambush damage must use the clone's own strength through shared effect materialization.
test('Infinite Horizon ambushes retain clone weapon strength in resolved damage', () => {
  for (const [weapon, ambushId, strength] of [
    ['Axe', ID.IMAGINARY_AXES, 28.5],
    ['Spear', ID.FRACTURED_GLASS, 26.3]
  ]) {
    const result = simulateMesmer(['Dodge / Mirage Cloak', { type: 'wait', durationMs: 2000 }], {
      specialization: 'Mirage',
      primaryWeapon: weapon,
      secondaryWeapon: '',
      initialResource: 1,
      selectedTraitIds: [TRAIT.INFINITE_HORIZON],
      attributeInputs: baseAttributeInputs({ power: 1000, precision: 0, ferocity: 0 }),
      boons: { might: 0, fury: false, quickness: false, alacrity: false, regeneration: false, vigor: false },
      target: { armor: 1000, health: 0, conditions: {} }
    });
    assert.deepEqual(result.warnings, []);
    const ambushes = result.resolvedEvents.filter(
      (event) => event.type === 'damage' && event.summonKind === 'clone' && event.skillId === ambushId
    );
    assert.ok(ambushes.length > 0, `${weapon} clone ambush resolves`);
    for (const event of ambushes) {
      assert.equal(event.resolvedWeaponStrength, strength, `${weapon} clone strength`);
      // Equal Power and armor, no critical chance, and no modifiers isolate the weapon-strength formula.
      assert.equal(event.damage, Math.floor(event.coefficient * strength), `${weapon} clone damage`);
    }
  }
});

// A clone owns the torment from each axe it lands. Shattering before the ambush cancels both effects.
test('Infinite Horizon pairs each axe hit with torment from the same clone', () => {
  const ambush = (extra) =>
    simulateMesmer(['Dodge / Mirage Cloak', ...extra, { type: 'wait', durationMs: 2000 }], {
      specialization: 'Mirage',
      primaryWeapon: 'Axe',
      initialResource: 2,
      selectedTraitIds: [TRAIT.INFINITE_HORIZON]
    }).resolvedEvents.filter((event) => event.skillId === ID.IMAGINARY_AXES && event.summonKind === 'clone');
  const landed = ambush([]);
  const ownerAndImpact = (event) => [event.summonOwner, event.at];
  const hits = landed.filter((event) => event.type === 'damage');
  const torment = landed.filter((event) => event.type === 'condition' && event.condition === 'Torment');
  assert.ok(hits.length > 0);
  assert.deepEqual(torment.map(ownerAndImpact), hits.map(ownerAndImpact));
  assert.deepEqual(ambush(['Mind Wrack']), []);

  // Once the axes are airborne, consuming the clone cannot retract its strikes or their torment.
  const inFlight = ambush([{ type: 'wait', durationMs: Math.round(hits[0].at * 1000) - GW2_TICK_MS }, 'Mind Wrack']);
  assert.deepEqual(inFlight.map(ownerAndImpact), landed.map(ownerAndImpact));
});

// A cloak during the opening swing replaces that swing. A surviving clone resumes its autoattacks afterward.
test('Imaginary Axes interrupts a pending clone Chop and releases the clone to attack again', () => {
  const result = simulateMesmer(
    [{ type: 'wait', durationMs: 1400 }, 'Dodge / Mirage Cloak', { type: 'wait', durationMs: 3000 }],
    { specialization: 'Mirage', primaryWeapon: 'Axe', initialResource: 1, selectedTraitIds: [TRAIT.INFINITE_HORIZON] }
  );
  assert.deepEqual(result.warnings, []);
  const cloneEvents = result.resolvedEvents.filter((event) => event.summonKind === 'clone');
  const ambush = cloneEvents.find((event) => event.type === 'damage' && event.skillId === ID.IMAGINARY_AXES);
  const chop = cloneEvents.find((event) => event.skillId === ID.LACERATING_CHOP);
  assert.ok(ambush && chop);
  assert.equal(chop.summonOwner, ambush.summonOwner);
  assert.ok(chop.at > ambush.at);
});

// Every clone has one action at a time, so a cloak takes the place of its unfinished swing or ambush.
test('clones of every ambush weapon cancel the action a cloak interrupts', () => {
  for (const [weapon, { id }] of Object.entries(MESMER_MIRAGE_AMBUSH_SKILLS)) {
    const attack = MESMER_CORE_CLONE_ATTACKS[weapon];
    const cloneStrikes = (waitBefore, extra = []) => {
      const result = simulateMesmer(
        [
          ...(waitBefore ? [{ type: 'wait', durationMs: waitBefore }] : []),
          'Dodge / Mirage Cloak',
          ...extra,
          { type: 'wait', durationMs: 6000 }
        ],
        {
          specialization: 'Mirage',
          primaryWeapon: weapon,
          initialResource: 1,
          selectedTraitIds: [TRAIT.INFINITE_HORIZON]
        }
      );
      assert.deepEqual(result.warnings, []);
      return result.resolvedEvents.filter((event) => event.summonKind === 'clone' && event.type === 'damage');
    };

    // The cloak arrives one tick into the opening swing. That swing never lands, and swings resume after the ambush.
    const swingStart = Math.round(attack.firstAttackDelay * 1000);
    const strikes = cloneStrikes(swingStart + GW2_TICK_MS);
    const lastAmbush = strikes.findLastIndex((event) => event.skillId === id);
    assert.ok(lastAmbush >= 0, `${weapon} clone ambushes`);
    assert.ok(
      strikes.slice(0, lastAmbush).every((event) => event.skillId === id),
      `${weapon} swing is cancelled`
    );
    assert.ok(lastAmbush < strikes.length - 1, `${weapon} clone resumes its autoattack`);

    // A second cloak during the ambush windup restarts the ambush instead of adding another.
    const ambushes = (list) => list.filter((event) => event.skillId === id);
    const single = ambushes(cloneStrikes(0));
    const restarted = ambushes(cloneStrikes(0, [{ type: 'wait', durationMs: 200 }, 'Dodge / Mirage Cloak']));
    assert.equal(restarted.length, single.length, `${weapon} ambush is replaced`);
    assert.ok(restarted[0].at > single[0].at, `${weapon} replacement lands later`);
  }
});

// The new clones can ambush while the original clone recovers from its interrupted Chop.
test('an interrupted axe clone recovers independently of idle clones', () => {
  const result = simulateMesmer(
    [
      { type: 'wait', durationMs: 1400 },
      'Mirror Images',
      { type: 'wait', durationMs: 40 },
      'Dodge / Mirage Cloak',
      { type: 'wait', durationMs: 800 },
      'Mind Wrack',
      { type: 'wait', durationMs: 2000 }
    ],
    { specialization: 'Mirage', primaryWeapon: 'Axe', initialResource: 1, selectedTraitIds: [TRAIT.INFINITE_HORIZON] }
  );
  assert.deepEqual(result.warnings, []);
  const created = result.events.find((event) => event.type === 'resource' && event.reason === 'Mirror Images').created;
  const attacks = result.resolvedEvents.filter(
    (event) => event.summonKind === 'clone' && event.skillId === ID.IMAGINARY_AXES
  );
  assert.ok(attacks.length > 0);
  assert.deepEqual(new Set(attacks.map((event) => event.metadata.cloneId)), new Set(created.map((clone) => clone.id)));
});

// A clone already committed to Symmetry can use its queued ambush only if it survives the shatter.
test('Axes of Symmetry defers an incoming ambush and interrupts a winding-up Chop', () => {
  const run = (shatter) =>
    simulateMesmer(
      [
        { type: 'wait', durationMs: 1400 },
        ID.AXES_OF_SYMMETRY,
        { type: 'cast', skillId: ID.DODGE_MIRAGE_CLOAK, concurrentOffsetMs: 400 },
        { type: 'wait', durationMs: 400 },
        ...(shatter ? ['Mind Wrack'] : []),
        { type: 'wait', durationMs: 2800 }
      ],
      { specialization: 'Mirage', primaryWeapon: 'Axe', initialResource: 1, selectedTraitIds: [TRAIT.INFINITE_HORIZON] }
    );
  for (const shatter of [false, true]) {
    const result = run(shatter);
    assert.deepEqual(result.warnings, []);
    const attacks = result.resolvedEvents.filter((event) => event.summonKind === 'clone' && event.type === 'damage');
    const first = (id) => attacks.find((event) => event.skillId === id);
    const symmetry = first(ID.AXES_OF_SYMMETRY);
    const ambush = first(ID.IMAGINARY_AXES);
    const chop = first(ID.LACERATING_CHOP);
    assert.ok(symmetry);

    if (shatter) {
      assert.equal(ambush, undefined);
      assert.equal(chop, undefined);
    } else {
      assert.ok(symmetry.at < ambush.at && ambush.at < chop.at);
    }
  }
});

// A second cloak replaces the unfinished ambush. Shattering during recovery must suppress both casts.
test('an interrupted clone ambush cannot launch while the replacement is pending', () => {
  const result = simulateMesmer(
    [
      'Dodge / Mirage Cloak',
      { type: 'wait', durationMs: 320 },
      'Dodge / Mirage Cloak',
      { type: 'wait', durationMs: 1200 },
      'Mind Wrack',
      { type: 'wait', durationMs: 2000 }
    ],
    { specialization: 'Mirage', primaryWeapon: 'Axe', initialResource: 1, selectedTraitIds: [TRAIT.INFINITE_HORIZON] }
  );
  assert.deepEqual(result.warnings, []);
  assert.equal(
    result.resolvedEvents.some((event) => event.summonKind === 'clone' && event.skillId === ID.IMAGINARY_AXES),
    false
  );
});

// Two axe clones use the same attacks, so only the clone that received Might should deal more damage.
test('Mirage ambushes and Axes of Symmetry apply Might from the attacking clone', () => {
  const result = runMesmer(
    [ID.ILLUSIONARY_AMBUSH, ID.AXES_OF_SYMMETRY, { type: 'wait', durationMs: 1500 }],
    {
      specialization: 'Mirage',
      primaryWeapon: 'Axe',
      initialResource: 2,
      sharePlayerBoonsWithSummons: true,
      attributeInputs: baseAttributeInputs({ power: 1000, precision: 0, ferocity: 0 }),
      target: { armor: 1000 }
    },
    {
      initialize(runtime) {
        runtime.effects.emit({
          kind: 'packet',
          event: {
            type: 'buff',
            kind: 'might',
            at: 0,
            source: 'fixture',
            sourceId: 'clone-might',
            actorType: 'player',
            duration: 10,
            stacks: 25,
            audience: { recipients: 'summons', affectsSelf: false, eligibleCompanionIds: ['mesmer.clone:1'] }
          }
        });
      }
    }
  );
  assert.deepEqual(result.warnings, []);
  for (const skillId of [ID.IMAGINARY_AXES, ID.AXES_OF_SYMMETRY]) {
    const strikes = result.resolvedEvents.filter(
      (event) => event.type === 'damage' && event.skillId === skillId && event.summonKind === 'clone'
    );
    const buffed = strikes.find((event) => event.summonOwner === 'mesmer.clone:1');
    const unbuffed = strikes.find((event) => event.summonOwner === 'mesmer.clone:2');
    assert.ok(buffed && unbuffed, `Both clones must own their strikes for skill ${skillId}`);
    assert.ok(buffed.damage > unbuffed.damage, `Only the first clone received Might for skill ${skillId}`);
  }
});

test('Chaos Vortex selects clone boon recipients when its boon packet lands', () => {
  const result = simulateMesmer(
    ['Dodge / Mirage Cloak', 'Chaos Vortex', { name: 'Phase Retreat', offset: 120 }],
    defaultSimulationConfig({
      specialization: 'Mirage',
      primaryWeapon: 'Staff',
      secondaryWeapon: '',
      initialResource: 0,
      sharePlayerBoonsWithSummons: true
    })
  );
  const boons = result.events.filter((event) => event.type === 'buff' && event.skillName === 'Chaos Vortex');

  assert.equal(boons.length, 2);
  assert.ok(boons.every((event) => event.at === 0.72));
  assert.ok(boons.every((event) => event.resolvedAudience.companionIds.includes('mesmer.clone:1')));
});

test('Deceptive Evasion clone ambushes with Infinite Horizon', () => {
  const result = simulateMesmer(
    ['Dodge / Mirage Cloak', { type: 'wait', durationMs: 2000 }],
    defaultSimulationConfig({
      specialization: 'Mirage',
      selectedTraitIds: [TRAIT.DECEPTIVE_EVASION, TRAIT.INFINITE_HORIZON],
      primaryWeapon: 'Sword',
      secondaryWeapon: 'Sword',
      initialResource: 0
    })
  );

  assert.equal(result.planningState.profession[STATE.RESOURCE], 1);
  assert.ok(
    result.resolvedEvents.some(
      (event) => event.type === 'damage' && event.skillId === ID.MIRAGE_THRUST && event.source === 'Clone'
    )
  );
});

test('Self-Deception creates a clone only when another clone is active', () => {
  const config = defaultSimulationConfig({
    specialization: 'Mirage',
    selectedTraitIds: [TRAIT.SELF_DECEPTION],
    selectedSkillIds: [41065],
    primaryWeapon: 'Axe',
    secondaryWeapon: 'Pistol'
  });
  const activeClone = simulateMesmer(['Crystal Sands'], { ...config, initialResource: 1 });
  const noClone = simulateMesmer(['Crystal Sands'], { ...config, initialResource: 0 });

  assert.equal(activeClone.planningState.profession[STATE.RESOURCE], 2);
  assert.equal(noClone.planningState.profession[STATE.RESOURCE], 0);
});

test('Desert Distortion and Dune Cloak grant their shatter ambush windows', () => {
  const distortion = simulateMesmer(
    ['Distortion'],
    defaultSimulationConfig({
      specialization: 'Mirage',
      selectedTraitIds: [TRAIT.DESERT_DISTORTION],
      initialResource: 2
    })
  );

  assert.equal(distortion.planningState.profession[STATE.AVAILABLE_AMBUSH].source, 'Desert Distortion');
  assert.equal(observedRuntime(distortion).profession.specialization.state.mirrors.length, 2);
  assert.ok(distortion.procSteps.some((proc) => proc.skill === 'Desert Distortion'));

  const dune = simulateMesmer(
    ['Mind Wrack'],
    defaultSimulationConfig({
      specialization: 'Mirage',
      selectedTraitIds: [TRAIT.DUNE_CLOAK],
      initialResource: 3,
      boons: { ...defaultSimulationConfig().boons, alacrity: false }
    })
  );

  assert.equal(dune.planningState.profession[STATE.AVAILABLE_AMBUSH].source, 'Dune Cloak');

  const twoClones = simulateMesmer(
    ['Mind Wrack'],
    defaultSimulationConfig({ specialization: 'Mirage', selectedTraitIds: [TRAIT.DUNE_CLOAK], initialResource: 2 })
  );

  assert.equal(twoClones.planningState.profession[STATE.AVAILABLE_AMBUSH], null);
});

test('Mirage support and cloak traits emit their current effects', () => {
  const result = simulateMesmer(
    ['Dodge / Mirage Cloak', 'Effervescence'],
    defaultSimulationConfig({
      specialization: 'Mirage',
      selectedTraitIds: [TRAIT.MIRAGE_MANTLE, TRAIT.RENEWING_OASIS, TRAIT.ELUSIVE_MIND],
      primaryWeapon: 'Rifle',
      secondaryWeapon: '',
      initialResource: 0,
      allies: { count: 4, strikesPerSecond: 1 },
      sharePlayerBoonsWithSummons: true
    })
  );

  assert.ok(
    result.events.some((event) => event.type === 'buff' && event.kind === 'regeneration' && event.duration === 4)
  );
  assert.ok(result.events.some((event) => event.type === 'buff' && event.kind === 'alacrity' && event.duration === 4));
  assert.ok(!result.events.some((event) => event.type === 'buff' && event.kind === 'vigor' && event.duration === 3));
  const alacrity = result.events.find((event) => event.type === 'buff' && event.kind === 'alacrity');

  assert.equal(alacrity.audience.recipients, 'party');
  assert.equal(alacrity.resolvedAudience.recipientCount, 5);
  assert.equal(alacrity.resolvedAudience.includesSummons, false);
  assert.equal(
    result.procSteps.some((proc) => proc.skill === 'Elusive Mind'),
    false
  );
});

// Shatter rewards belong between the player's explosion and the explosions contributed by consumed clones.
test('Phantom Pain strengthens clone shatter explosions after the player explosion', () => {
  const run = (selectedTraitIds) =>
    simulateMesmer(['Mind Wrack'], { specialization: 'Mirage', initialResource: 3, selectedTraitIds });
  const baseline = run([]).resolvedEvents.filter((event) => event.type === 'damage' && event.skillId === ID.MIND_WRACK);
  const result = run([TRAIT.PHANTOM_PAIN]);
  const explosions = result.resolvedEvents.filter(
    (event) => event.type === 'damage' && event.skillId === ID.MIND_WRACK
  );
  assert.equal(explosions[0].damage, baseline[0].damage);
  for (const explosion of explosions.slice(1)) {
    assertFlooredDamageMultiplier(explosion.damage, baseline[0].damage, 1.25);
  }

  assert.equal(result.planningState.profession[STATE.RESOURCE], 0);
});

// The utility grants clone ambushes itself; the trait must neither gate them nor duplicate their delivery.
test('Illusionary Ambush commands existing clones without requiring Infinite Horizon', () => {
  const run = (selectedTraitIds) =>
    simulateMesmer(['Illusionary Ambush', { name: '__wait', waitMs: 2000 }], {
      specialization: 'Mirage',
      primaryWeapon: 'Dagger',
      initialResource: 1,
      selectedTraitIds
    });
  const packets = (result) =>
    result.resolvedEvents.filter(
      (event) => event.type === 'damage' && event.skillId === ID.PHANTOM_RAZOR && event.summonKind === 'clone'
    );
  const withoutHorizon = run([]);
  const withHorizon = run([TRAIT.INFINITE_HORIZON]);
  assert.deepEqual(withoutHorizon.warnings, []);
  assert.deepEqual(withHorizon.warnings, []);
  const owners = new Set(packets(withoutHorizon).map((event) => event.metadata.cloneId));
  assert.equal(owners.size, 1);
  assert.deepEqual(
    packets(withoutHorizon).map((event) => event.metadata.cloneId),
    packets(withHorizon).map((event) => event.metadata.cloneId)
  );
});

// IA selects existing owners before Self-Deception; replacement cancels the oldest owner and never transfers its attack.
test('Self-Deception does not add its new clone to Illusionary Ambush', () => {
  for (const initialResource of [0, 1, 2, 3]) {
    const result = simulateMesmer(['Illusionary Ambush', { name: '__wait', waitMs: 2000 }], {
      specialization: 'Mirage',
      primaryWeapon: 'Dagger',
      initialResource,
      selectedTraitIds: [TRAIT.SELF_DECEPTION]
    });
    assert.deepEqual(result.warnings, []);
    const gains = result.events.filter((event) => event.type === 'resource');
    const initialClones = gains.find((event) => event.reason === 'initial')?.created ?? [];
    const newClones = gains
      .filter((event) => event.reason === 'Self-Deception: Illusionary Ambush')
      .flatMap((event) => event.created);
    const owners = new Set(
      result.resolvedEvents
        .filter((event) => event.skillId === ID.PHANTOM_RAZOR && event.summonKind === 'clone')
        .map((event) => event.metadata.cloneId)
    );
    assert.equal(newClones.length, initialResource ? 1 : 0);
    assert.equal(
      result.planningState.profession[STATE.RESOURCE],
      initialResource ? Math.min(3, initialResource + 1) : 0
    );
    assert.deepEqual(owners, new Set(initialClones.slice(initialResource === 3 ? 1 : 0).map((clone) => clone.id)));
    assert.ok(newClones.every((clone) => !owners.has(clone.id)));
  }
});

// Pending clone-owned ambush payloads must disappear when their owner is consumed by a shatter.
test('shattering an ambushing dagger clone cancels its pending strikes and conditions', () => {
  const result = simulateMesmer(['Illusionary Ambush', 'Mind Wrack', { name: '__wait', waitMs: 2000 }], {
    specialization: 'Mirage',
    primaryWeapon: 'Dagger',
    initialResource: 1,
    selectedTraitIds: []
  });
  assert.deepEqual(result.warnings, []);
  assert.equal(
    result.resolvedEvents.some((event) => event.skillId === ID.PHANTOM_RAZOR && event.summonKind === 'clone'),
    false
  );
});

test("Nomad's Endurance and Phantom Pain add together while excluding phantasm strikes", () => {
  const run = (selectedTraitIds) =>
    simulateMesmer(
      ['Mind Wrack', 'Phantasmal Mage', { name: '__wait', waitMs: 4000 }],
      defaultSimulationConfig({
        specialization: 'Mirage',
        selectedTraitIds,
        initialResource: 3,
        primaryWeapon: 'Axe',
        secondaryWeapon: 'Torch',
        relic: '',
        modifiers: { strike: 1, condition: 1 },
        boons: { vigor: true }
      })
    );
  const baseline = run([]);
  const modified = run([TRAIT.NOMADS_ENDURANCE, TRAIT.PHANTOM_PAIN]);
  const damage = (result, source) =>
    result.resolvedEvents
      .filter((event) => event.type === 'damage' && event.skillName === 'Phantasmal Mage' && event.source === source)
      .reduce((sum, event) => sum + event.damage, 0);

  assertFlooredDamageMultiplier(damage(modified, 'Player'), damage(baseline, 'Player'), 1.35);
  assert.equal(damage(modified, 'Phantasm'), damage(baseline, 'Phantasm'));

  const conditionDamage = (result) =>
    result.resolvedEvents
      .find(
        (event) => event.type === 'condition' && event.skillName === 'Phantasmal Mage' && event.source === 'Phantasm'
      )
      .damageTicks.find((tick) => tick.fraction === 1).damage;
  assertRoundedDamageMultiplier(conditionDamage(modified), conditionDamage(baseline), 1.25);
});

// A preceding accepted cast can preserve ambush admission; explicitly waiting afterward lets it expire.
test('Mirage can queue an ambush before its window closes without extending the idle window', () => {
  for (const waitMs of [0, 40]) {
    const result = simulateMesmer(
      [
        'Dodge / Mirage Cloak',
        { name: '__wait', waitMs: 1000 },
        'Mind the Gap',
        ...(waitMs ? [{ name: '__wait', waitMs }] : []),
        'Fractured Glass'
      ],
      defaultSimulationConfig({
        specialization: 'Mirage',
        primaryWeapon: 'Spear',
        secondaryWeapon: '',
        selectedTraitIds: []
      })
    );
    const ambush = result.steps.find((step) => step.skillName === 'Fractured Glass');
    assert.equal(Boolean(ambush.invalid), waitMs > 0);

    if (!waitMs) {
      assert.deepEqual(result.warnings, []);
    } else {
      assert.deepEqual(
        result.warnings.map(({ message, at }) => [message, at.toFixed(3)]),
        [
          [
            'Fractured Glass: Fractured Glass has no active Mirage Cloak ambush window.',
            (ambush.start / 1000).toFixed(3)
          ]
        ]
      );
    }
  }
});

test('Crystal Sands creates a collectible Mirage Mirror with delayed damage', () => {
  const result = simulateMesmer(
    ['Crystal Sands', 'Pick Up Mirage Mirror'],
    defaultSimulationConfig({
      specialization: 'Mirage',
      selectedSkillIds: [41065],
      selectedTraitIds: [TRAIT.DUNE_CLOAK],
      primaryWeapon: 'Axe',
      secondaryWeapon: 'Torch',
      initialResource: 0,
      relic: 'Peitha'
    })
  );
  const crystal = result.events.find((event) => event.type === 'damage' && event.skillName === 'Crystal Sands');
  const mirror = result.events.find((event) => event.type === 'damage' && event.skillName === 'Mirage Mirror');
  const confusion = result.resolvedEvents.find(
    (event) => event.type === 'condition' && event.skillName === 'Crystal Sands' && event.condition === 'Confusion'
  );

  assert.deepEqual(result.warnings, []);
  // Mirror pickup follows its creating impact without pinning either skill's calibrated hit time.
  assert.ok(mirror.at > crystal.at);
  assert.equal(confusion.at, crystal.at);
  assert.equal(
    result.resolvedEvents
      .filter(
        (event) => event.type === 'condition' && event.skillName === 'Crystal Sands' && event.condition === 'Confusion'
      )
      .reduce((sum, event) => sum + event.stacks, 0),
    6
  );
  assert.equal(confusion.duration, 4);
  assert.equal(observedRuntime(result).profession.specialization.state.mirrors.length, 0);
  assert.equal(result.planningState.profession[STATE.AVAILABLE_AMBUSH].source, 'Pick Up Mirage Mirror');
  assert.deepEqual(
    result.procSteps.filter((step) => step.skill === 'Relic of Peitha').map((step) => step.sourceSkill),
    ['Crystal Sands']
  );
});

test('Mirage Mirror palette availability follows active ground mirrors', () => {
  for (const mirrors of [[], [{ availableAt: 0, expiresAt: 10 }]]) {
    const state = planningFixture(mesmerProfession, { specialization: 'Mirage' }, (runtime) => {
      runtime.profession.specialization.state.mirrors = mirrors;
    });
    assert.equal(state.availability[ID.PICK_UP_MIRAGE_MIRROR].ready, mirrors.length > 0);
  }
});

test('Sigil of Energy restores one Mirage dodge charge on weapon swap', () => {
  const result = simulateMesmer(
    ['__combat_start', 'Dodge / Mirage Cloak', 'Dodge / Mirage Cloak', 'Swap Weapons', 'Dodge / Mirage Cloak'],
    defaultSimulationConfig({
      specialization: 'Mirage',
      primaryWeapon: 'Staff',
      secondaryWeapon: '',
      weaponSet2Primary: 'Axe',
      weaponSet2Secondary: 'Torch',
      sigilSets: [{ names: ['Energy'] }, { names: ['Energy'] }],
      initialResource: 0
    })
  );
  const dodges = result.steps.filter((step) => step.skillName === 'Dodge / Mirage Cloak' && !step.invalid);
  const energy = result.procSteps.find((proc) => proc.skill === 'Sigil of Energy');

  assert.deepEqual(result.warnings, []);
  assert.equal(dodges.length, 3);
  assert.ok(energy);
  assert.equal(dodges[2].start, energy.start);
});

test("Nomad's Endurance grants vigor on shatter and uses it for damage", () => {
  const baseConfig = defaultSimulationConfig({
    specialization: 'Mirage',
    primaryWeapon: 'Sword',
    secondaryWeapon: 'Sword',
    initialResource: 0,
    boons: { ...defaultSimulationConfig().boons, vigor: false }
  });
  const without = simulateMesmer(['Mind Wrack', 'Mind Slash'], baseConfig);
  const withTrait = simulateMesmer(['Mind Wrack', 'Mind Slash'], {
    ...baseConfig,
    selectedTraitIds: [TRAIT.NOMADS_ENDURANCE]
  });

  assert.ok(withTrait.strikeDamage > without.strikeDamage);
  assert.ok(withTrait.events.some((event) => event.type === 'buff' && event.kind === 'vigor' && event.duration === 3));
});
