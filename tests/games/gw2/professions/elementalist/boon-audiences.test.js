import assert from 'node:assert/strict';
import test from 'node:test';

import { baseAttributeInputs } from '#gw2/platform/attributes/inputs.js';
import { buildBoonGeneration } from '#gw2/platform/results/boon-generation.js';
import { effectStateAt } from '#gw2/platform/results/effect-report.js';
import {
  ELEMENTALIST_SKILL_IDS as ID,
  ELEMENTALIST_TRAIT_IDS as TRAIT
} from '#gw2/professions/elementalist/data/ids.js';
import { elementalistCatalog } from '#gw2/professions/elementalist/profession.js';
import { withProfile } from '#tests/helpers/catalog-overrides.js';
import { cast, wait } from '#tests/helpers/commands.js';
import { runElementalist } from '#tests/helpers/elementalist-simulation.js';
import { observedRuntime } from '#tests/helpers/observed-runtime.js';

// Minimal casts exercise authored audiences through real emission and reporting, including solo projections.
const cases = [
  { name: 'Healing Rain', skill: ID.HEALING_RAIN, boons: ['regeneration'], weapons: ['Staff'], element: 'Water' },
  { name: 'Windborne Speed', skill: ID.WINDBORNE_SPEED, boons: ['swiftness'], weapons: ['Staff'], element: 'Air' },
  {
    name: 'Aqua Siphon',
    skill: ID.AQUA_SIPHON,
    boons: ['regeneration'],
    weapons: ['Sword', 'Dagger'],
    element: 'Water'
  },
  {
    name: 'Transmute Frost',
    skill: ID.TRANSMUTE_FROST,
    setup: [ID.FROST_AURA],
    boons: ['regeneration'],
    weapons: ['Dagger', 'Dagger'],
    element: 'Water'
  },
  {
    name: 'Transmute Fire',
    skill: ID.TRANSMUTE_FIRE,
    setup: [ID.FIRE_SHIELD],
    boons: ['might'],
    weapons: ['Scepter', 'Focus']
  },
  { name: 'Cyclone', skill: ID.CYCLONE, boons: ['swiftness'], weapons: ['Scepter', 'Warhorn'], element: 'Air', cap: 3 },
  {
    name: 'Sand Squall',
    skill: ID.SAND_SQUALL,
    boons: ['protection'],
    weapons: ['Scepter', 'Warhorn'],
    element: 'Earth'
  },
  {
    name: 'Dust Storm',
    skill: ID.DUST_STORM,
    boons: ['resistance'],
    weapons: ['Scepter', 'Warhorn'],
    element: 'Earth'
  },
  { name: 'Aftershock', skill: ID.AFTERSHOCK, boons: ['protection', 'aegis'], config: { specialization: 'Tempest' } },
  {
    name: 'Splash',
    skill: ID.SPLASH,
    boons: ['regeneration'],
    config: { specialization: 'Evoker', evokerElement: 'Water', initialEvokerCharges: 6 }
  },
  {
    name: 'Toad resistance',
    skill: ID.TOADS_FORTITUDE,
    boons: ['resistance'],
    config: { specialization: 'Evoker', evokerElement: 'Earth' }
  },
  { name: 'Raging Storm', skill: ID.FLAMESTRIKE, trait: TRAIT.RAGING_STORM, boons: ['fury'] },
  { name: 'Rock Solid', skill: ID.EARTH_ATTUNEMENT, trait: TRAIT.ROCK_SOLID, boons: ['stability'] },
  ...[
    ['Fire', ID.FIRE_ATTUNEMENT, 'might'],
    ['Water', ID.WATER_ATTUNEMENT, 'regeneration'],
    ['Air', ID.AIR_ATTUNEMENT, 'swiftness'],
    ['Earth', ID.EARTH_ATTUNEMENT, 'protection']
  ].map(([element, skill, boon]) => ({
    name: `Elemental Attunement ${element}`,
    skill,
    trait: TRAIT.ELEMENTAL_ATTUNEMENT,
    boons: [boon],
    sourceName: 'Elemental Attunement',
    element: element === 'Fire' ? 'Water' : 'Fire'
  })),
  {
    name: 'Gale Song',
    skill: ID.GLYPH_OF_ELEMENTAL_HARMONY,
    trait: TRAIT.GALE_SONG,
    boons: ['protection'],
    config: { specialization: 'Tempest' }
  },
  {
    name: 'Latent Stamina',
    skill: ID.WATER_ATTUNEMENT,
    trait: TRAIT.LATENT_STAMINA,
    boons: ['vigor'],
    config: { specialization: 'Tempest' }
  },
  {
    name: 'Hardy Conduit',
    skill: ID.OVERLOAD_FIRE,
    trait: TRAIT.HARDY_CONDUIT,
    boons: ['protection'],
    wait: 6000,
    config: { specialization: 'Tempest' }
  },
  {
    name: 'Lucid Singularity',
    skill: ID.OVERLOAD_FIRE,
    trait: TRAIT.LUCID_SINGULARITY,
    boons: ['alacrity'],
    wait: 6000,
    config: { specialization: 'Tempest' }
  }
];

for (const scenario of cases) {
  test(`${scenario.name} preserves its capped allied boon audience in combat and reporting`, () => {
    const skill = elementalistCatalog.skillsById.get(scenario.skill);
    for (const count of [0, 4]) {
      const result = runElementalist(
        [
          { type: 'combat-start' },
          { type: 'wait', durationMs: scenario.wait ?? 0 },
          ...(scenario.setup ?? []).map((skillId) => ({ type: 'cast', skillId })),
          { type: 'cast', skillId: scenario.skill },
          { type: 'wait', durationMs: 6000 }
        ],
        {
          specialization: 'Core',
          startAttunement: scenario.element ?? 'Fire',
          primaryWeapon: scenario.weapons?.[0] ?? 'Scepter',
          secondaryWeapon: scenario.weapons ? scenario.weapons[1] : 'Focus',
          selectedTraitIds: scenario.trait ? [scenario.trait] : [],
          selectedSkillIds: ['Heal', 'Utility', 'Elite'].includes(skill.type) ? [scenario.skill] : [],
          attributeInputs: baseAttributeInputs({ precision: 4000 }),
          allies: { count },
          ...scenario.config
        }
      );
      assert.deepEqual(result.warnings, []);
      const cap = scenario.cap ?? 5;
      const grants = result.resolvedEvents.filter(
        (event) =>
          event.type === 'buff' &&
          (scenario.trait
            ? event.skillName === (scenario.sourceName ?? scenario.name)
            : event.sourceId === scenario.skill)
      );
      for (const kind of scenario.boons) {
        const boons = grants.filter((event) => event.kind === kind);
        assert.ok(boons.length > 0, `${scenario.name}: missing ${kind}`);
        for (const boon of boons) {
          assert.equal(boon.audience.recipients, 'party');
          assert.equal(boon.audience.maximumRecipients, cap);
          assert.equal(boon.resolvedAudience.includesSelf, true);
          assert.equal(boon.resolvedAudience.alliedPlayerCount, Math.min(count, cap - 1));
          assert.deepEqual(boon.resolvedAudience.companionIds, []);
          assert.equal(boon.resolvedAudience.recipientCount, 1 + Math.min(count, cap - 1));
        }

        const generated = buildBoonGeneration(boons, 0, result.rotationEndTime).boons.get(kind);
        assert.ok(generated.self.generatedStackSeconds > 0);
        assert.equal(generated.ally.generatedStackSeconds, generated.self.generatedStackSeconds);
      }
    }
  });
}

// The same aura drives live party applications and the hypothetical ally in solo boon reports.
test('Powerful Aura shares Frost Aura and its trait boons once per recipient', () => {
  for (const count of [0, 4]) {
    for (const shared of [false, true]) {
      const result = runElementalist([{ type: 'combat-start' }, cast(ID.FROST_AURA), wait(6000)], {
        specialization: 'Tempest',
        startAttunement: 'Water',
        primaryWeapon: 'Dagger',
        secondaryWeapon: 'Dagger',
        allies: { count },
        selectedTraitIds: [
          TRAIT.ELEMENTAL_BASTION,
          TRAIT.INVIGORATING_TORRENTS,
          TRAIT.ZEPHYRS_BOON,
          ...(shared ? [TRAIT.POWERFUL_AURA] : [])
        ]
      });
      assert.deepEqual(result.warnings, []);
      const auras = result.resolvedEvents.filter((event) => event.type === 'aura');
      assert.equal(auras.length, 1);
      const [aura] = auras;
      assert.equal(aura.resolvedAudience.includesSelf, true);
      assert.equal(aura.resolvedAudience.alliedPlayerCount, shared ? count : 0);
      for (const kind of ['alacrity', 'regeneration', 'vigor', 'fury', 'swiftness']) {
        const boons = result.resolvedEvents.filter((event) => event.type === 'buff' && event.kind === kind);
        assert.equal(boons.length, 1, kind);
        assert.deepEqual(boons[0].resolvedAudience, aura.resolvedAudience);
        const { self, ally } = result.boonGeneration.boons[kind];
        assert.ok(self.generatedStackSeconds > 0);
        assert.equal(ally.generatedStackSeconds, shared ? self.generatedStackSeconds : 0, kind);
      }
    }
  }
});

// The caster and allied players take priority over the elemental for both the aura and its boons.
test('Powerful Aura shares Fire Aura and alacrity with a summoned elemental only when a slot is free', () => {
  for (const count of [3, 4]) {
    const result = runElementalist(
      [{ type: 'combat-start' }, cast(ID.GLYPH_OF_ELEMENTALS), cast(ID.FIRE_SHIELD), wait(1500)],
      {
        specialization: 'Tempest',
        startAttunement: 'Fire',
        primaryWeapon: 'Scepter',
        secondaryWeapon: 'Focus',
        allies: { count },
        selectedSkillIds: [ID.GLYPH_OF_ELEMENTALS],
        selectedTraitIds: [TRAIT.POWERFUL_AURA, TRAIT.ELEMENTAL_BASTION]
      }
    );
    assert.deepEqual(result.warnings, []);
    const aura = result.resolvedEvents.find((event) => event.type === 'aura');
    const alacrity = result.resolvedEvents.find((event) => event.kind === 'alacrity');
    assert.equal(aura.resolvedAudience.includesSelf, true);
    assert.equal(aura.resolvedAudience.alliedPlayerCount, count);
    assert.equal(aura.resolvedAudience.includesSummons, count === 3);
    assert.deepEqual(alacrity.resolvedAudience, aura.resolvedAudience);
  }
});

// Transmuting the personal aura must leave the ally's separate duration intact.
test('Powerful Aura keeps the allied copy until its own expiry without granting alacrity by itself', () => {
  const result = runElementalist(
    [{ type: 'combat-start' }, cast(ID.FROST_AURA), cast(ID.TRANSMUTE_FROST), wait(4000)],
    {
      specialization: 'Tempest',
      startAttunement: 'Water',
      primaryWeapon: 'Dagger',
      secondaryWeapon: 'Dagger',
      allies: { count: 1 },
      selectedTraitIds: [TRAIT.POWERFUL_AURA]
    },
    { catalog: (catalog) => withProfile(catalog, TRAIT.POWERFUL_AURA, { duration: 2 }) }
  );
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(observedRuntime(result).profession.core.activeAuras, []);
  const report = result.effectReport;
  const copy = report.tracks.find((track) => track.recipient === 'ally:1' && track.kind === 'frost aura');
  assert.ok(copy);
  assert.equal(effectStateAt(report, copy, 1).count, 1);
  assert.equal(effectStateAt(report, copy, 3).count, 0);
  assert.equal(result.boonGeneration.boons.alacrity, undefined);
});

// A heal can grant a personal boon and an aura in the same trait activation. Share only the aura's rewards.
test('Powerful Aura shares Soothing Ice aura rewards and leaves its direct regeneration personal', () => {
  const result = runElementalist([{ type: 'combat-start' }, cast(ID.GLYPH_OF_ELEMENTAL_HARMONY), wait(2000)], {
    specialization: 'Tempest',
    allies: { count: 2 },
    selectedSkillIds: [ID.GLYPH_OF_ELEMENTAL_HARMONY],
    selectedTraitIds: [TRAIT.POWERFUL_AURA, TRAIT.SOOTHING_ICE, TRAIT.ELEMENTAL_SHIELDING, TRAIT.ELEMENTAL_BASTION]
  });
  assert.deepEqual(result.warnings, []);
  const allies = (kind) =>
    result.resolvedEvents.find((event) => event.kind === kind).resolvedAudience.alliedPlayerCount;
  assert.equal(allies('alacrity'), 2);
  assert.equal(allies('protection'), 2);
  assert.equal(allies('regeneration'), 0);
});

// Ice blasts grant area auras directly, while leaps depend on Powerful Aura to reach allies.
test('combo alacrity follows the finisher and Powerful Aura selection', () => {
  for (const [skill, shared, allies] of [
    [ID.FLAME_UPRISING, false, 0],
    [ID.FLAME_UPRISING, true, 2],
    [ID.ARCANE_WAVE, false, 2]
  ]) {
    const result = runElementalist([{ type: 'combat-start' }, cast(skill), wait(2000)], {
      specialization: 'Tempest',
      primaryWeapon: 'Sword',
      secondaryWeapon: 'Dagger',
      startAttunement: 'Fire',
      allies: { count: 2 },
      selectedSkillIds: [ID.ARCANE_WAVE],
      professionAssumptions: { permanentComboField: 'Ice' },
      selectedTraitIds: [TRAIT.ELEMENTAL_BASTION, ...(shared ? [TRAIT.POWERFUL_AURA] : [])]
    });
    assert.deepEqual(result.warnings, []);
    const alacrity = result.resolvedEvents.find((event) => event.kind === 'alacrity');
    assert.equal(alacrity.resolvedAudience.alliedPlayerCount, allies);
  }
});

// A shout already shares its aura, so Powerful Aura must leave the original grant intact.
test('Aftershock grants party alacrity once with or without Powerful Aura', () => {
  for (const shared of [false, true]) {
    const result = runElementalist([{ type: 'combat-start' }, cast(ID.AFTERSHOCK), wait(2000)], {
      specialization: 'Tempest',
      allies: { count: 4 },
      selectedSkillIds: [ID.AFTERSHOCK],
      selectedTraitIds: [TRAIT.ELEMENTAL_BASTION, ...(shared ? [TRAIT.POWERFUL_AURA] : [])]
    });
    assert.deepEqual(result.warnings, []);
    const alacrity = result.resolvedEvents.filter((event) => event.kind === 'alacrity');
    assert.equal(alacrity.length, 1);
    assert.equal(alacrity[0].resolvedAudience.alliedPlayerCount, 4);
    assert.equal(alacrity[0].resolvedAudience.includesSelf, true);
  }
});

// Nearby-ally fixes must not broaden personal skill boons or bypass the Earth-specialized meditation gate.
test('personal boons remain personal and Toad resistance still requires specialized Earth', () => {
  for (const [name, config, kind] of [
    ['Riptide', { primaryWeapon: 'Sword', secondaryWeapon: 'Dagger', startAttunement: 'Water' }, 'regeneration'],
    ['Glyph of Elemental Harmony', { specialization: 'Tempest', selectedTraitIds: [TRAIT.GALE_SONG] }, 'might'],
    ["Toad's Fortitude", { specialization: 'Evoker', evokerElement: 'Fire' }, 'resistance']
  ]) {
    const skill = elementalistCatalog.skills.find((candidate) => candidate.name === name);
    const result = runElementalist(
      [{ type: 'combat-start' }, { type: 'cast', skillId: skill.id }, { type: 'wait', durationMs: 6000 }],
      { selectedTraitIds: [], selectedSkillIds: [skill.id], startAttunement: 'Fire', allies: { count: 4 }, ...config }
    );
    assert.deepEqual(result.warnings, []);
    const grants = result.resolvedEvents.filter((event) => event.type === 'buff' && event.kind === kind);

    if (kind === 'resistance') {
      assert.deepEqual(grants, []);
      continue;
    }

    assert.ok(grants.length > 0);
    for (const grant of grants) {
      assert.equal(grant.resolvedAudience.includesSelf, true);
      assert.equal(grant.resolvedAudience.alliedPlayerCount, 0);
    }
  }
});
