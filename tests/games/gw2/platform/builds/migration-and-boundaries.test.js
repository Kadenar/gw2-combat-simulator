import assert from 'node:assert/strict';
import test from 'node:test';
import { WEAPON_DATA } from '@kadenar/gw2-build-calculator/equipment';

import { createProfessionWeaponData } from '#gw2/platform/equipment/weapons/data.js';
import { COMMON_EVENT_TYPES } from '#gw2/platform/events/events.js';
import { guardianCatalog } from '#gw2/professions/guardian/profession.js';
import { BUILD_SCHEMA_VERSION, migrateMesmerBuild, validateMesmerBuild } from '#gw2/professions/mesmer/build/build.js';
import { mesmerCatalog, mesmerProfession } from '#gw2/professions/mesmer/profession.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { createDefaultConfig, simulateMesmer } from '#tests/helpers/mesmer-simulation.js';
import { observedRuntime } from '#tests/helpers/observed-runtime.js';

// Version validation must preserve historical inputs without mutating the caller's saved data.
test('build upgrades reject unsupported versions and leave saved data independent', () => {
  const saved = { schemaVersion: 0, rotation: [{ name: '__wait', waitMs: 125 }], assumptions: { might: 7 } };
  const original = structuredClone(saved);
  const migrated = migrateMesmerBuild(saved);
  assert.deepEqual(saved, original);
  assert.equal(migrated.schemaVersion, BUILD_SCHEMA_VERSION);
  assert.deepEqual(migrated.rotation, [{ type: 'wait', durationMs: 125 }]);
  assert.deepEqual(migrateMesmerBuild(migrated), migrated);
  migrated.assumptions.might = 12;
  assert.deepEqual(saved, original);
  for (const schemaVersion of [-1, 0.5, 'invalid', BUILD_SCHEMA_VERSION + 1]) {
    assert.throws(() => migrateMesmerBuild({ schemaVersion }), /Unsupported build schema version/);
  }
});

test('Mesmer build migrations produce validated schema version 3 data', () => {
  const migrated = migrateMesmerBuild({
    weaponSigils: [
      ['Force', 'Impact'],
      ['Force', 'Impact']
    ],
    targetStartingHealthPercent: 40,
    assumptions: { targetConditions: { Vulnerability: 10, Slow: true } },
    rotation: ['Mind Stab', { name: '__wait', waitMs: 125 }]
  });

  assert.equal(migrated.schemaVersion, BUILD_SCHEMA_VERSION);
  assert.equal(migrated.profession, 'mesmer');
  assert.equal(migrated.targetStartingHealthPercent, 40);
  assert.equal(migrated.assumptions.targetConditions.Vulnerability, 10);
  assert.equal(migrated.assumptions.targetConditions.Slow, true);
  assert.deepEqual(migrated.rotation[0], { type: 'cast', skillId: mesmerCatalog.skillsById.get(10218).id });
  assert.equal(validateMesmerBuild(migrated).valid, true);
  assert.equal(migrateMesmerBuild({ targetStartingHealthPercent: 150 }).targetStartingHealthPercent, 100);
  assert.throws(() => migrateMesmerBuild({ profession: 'guardian' }), /Cannot load guardian/);
});

// The editor repairs malformed shared settings. Strict validation must then accept the repaired build.
test('build migration repairs shared settings that validation rejects', () => {
  const build = migrateMesmerBuild({});
  const assumptions = {
    ...build.assumptions,
    might: 'unknown',
    alliedPlayerCount: -1,
    timeOfDay: 'unknown',
    targetConditions: { Vulnerability: 'unknown', Bleeding: -1, Slow: true }
  };
  assert.equal(validateMesmerBuild({ ...build, assumptions }).errors.length, 5);
  const migrated = migrateMesmerBuild({ ...build, assumptions });
  assert.deepEqual(validateMesmerBuild(migrated).errors, []);
  assert.equal(migrated.assumptions.might, build.assumptions.might);
  assert.deepEqual(migrated.assumptions.targetConditions, { Vulnerability: 0, Bleeding: 0, Slow: true });
});

// Saved impact delays belong to casts that land; waits and off-target casts cannot carry one.
test('build validation limits impact delays to landing casts', () => {
  const build = migrateMesmerBuild({ rotation: ['Mind Stab'] });
  const skillId = mesmerCatalog.skillsById.get(10218).id;
  const validate = (command) => validateMesmerBuild({ ...build, rotation: [command] });

  assert.equal(validate({ type: 'cast', skillId, impactDelayMs: 1500 }).valid, true);
  assert.equal(validate({ type: 'cast', skillId, impactDelayMs: -1 }).valid, false);
  assert.ok(
    validate({ type: 'wait', durationMs: 100, impactDelayMs: 1500 }).errors.includes(
      'only cast commands may contain impactDelayMs.'
    )
  );
  assert.ok(
    validate({ type: 'cast', skillId, offTarget: true, impactDelayMs: 1500 }).errors.includes(
      'off-target casts cannot contain impactDelayMs.'
    )
  );
});

test('common weapon data includes Guardian weapon families', () => {
  const guardianWeapons = createProfessionWeaponData(guardianCatalog);
  const mesmerWeapons = createProfessionWeaponData(mesmerCatalog);

  assert.equal(guardianWeapons.Mace.wielding, 'mh');
  assert.equal(guardianWeapons.Sword.wielding, 'mh+oh');
  assert.equal(guardianWeapons.Hammer.wielding, '2h');
  assert.equal(guardianWeapons.Longbow.wielding, '2h');
  assert.equal(mesmerWeapons.Dagger.wielding, 'mh');
  assert.equal(mesmerWeapons.Pistol.wielding, 'oh');
  assert.equal(WEAPON_DATA.Warhorn.wielding, 'oh');
  assert.equal(WEAPON_DATA.Shortbow.wielding, '2h');
});

test('Mesmer state creation and planning projections are profession owned', () => {
  const virtuosoRuntime = mesmerProfession.runtimeFor({ specialization: 'Virtuoso' });
  // The public planning projection reports the active specialization's live resource.
  const result = simulateMesmer([], { specialization: 'Virtuoso', initialResource: 3 });
  const state = observedRuntime(result).profession;
  const projected = result.planningState.profession;

  assert.equal(Object.hasOwn(state.specialization.state, 'nextForgeAt'), false);
  assert.equal(Object.hasOwn(projected, 'nextForgeAt'), false);
  assert.equal(state.specialization.state.blades.value, 3);
  assert.equal(projected[STATE.BLADES].value, 3);
  assert.equal(projected[STATE.BLADES].maximum, 5);
  assert.equal(Object.hasOwn(projected, 'resource'), false);
  assert.equal(mesmerProfession.id, 'mesmer');
  assert.equal(Object.hasOwn(virtuosoRuntime.reactions, 'damage.resolved'), true);
  assert.equal(typeof virtuosoRuntime.reactions['control.resolved'], 'function');
  assert.equal(Object.hasOwn(virtuosoRuntime.eventHandlers, 'damage'), false);
  assert.equal(Object.hasOwn(virtuosoRuntime.eventHandlers, 'control'), false);
  assert.equal(
    Object.keys(virtuosoRuntime.eventHandlers).every((type) => type.startsWith('mesmer.')),
    true
  );
  assert.equal(
    COMMON_EVENT_TYPES.some((type) => Object.hasOwn(virtuosoRuntime.eventHandlers, type)),
    false
  );
});

test('Mesmer conforms to native handler and state contracts', () => {
  assert.equal('skillHandlers' in mesmerCatalog, false);
  assert.ok(mesmerCatalog.skills.every((skill) => skill.handlerId == null));

  // Validate the live palette now that read-only build previews no longer project mechanic IDs.
  const mechanicSkillIds = ['Core', 'Chronomancer', 'Mirage', 'Virtuoso', 'Troubadour'].flatMap((specialization) =>
    mesmerProfession.ui.paletteGroups({ specialization, catalog: mesmerCatalog }).flatMap((group) => group.skillIds)
  );

  assert.ok(mechanicSkillIds.length > 0);
  assert.ok(mechanicSkillIds.every((skillId) => mesmerCatalog.skillsById.has(skillId)));
  assert.ok(
    Object.keys(mesmerProfession.runtimeFor({ specialization: 'Chronomancer' }).tasks).every((type) =>
      type.startsWith('mesmer.')
    )
  );

  const projected = simulateMesmer(['Mind Stab'], createDefaultConfig({ specialization: 'Core' })).planningState
    .profession;

  assert.deepEqual(JSON.parse(JSON.stringify(projected)), projected);
});
