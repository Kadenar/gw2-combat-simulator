import assert from 'node:assert/strict';
import test from 'node:test';

import { rotationImageModel, wrapRotationImageLine } from '#gw2/app/import-export/rotation-image.js';
import { withoutTraitSkillVariants } from '#tests/helpers/patch-selection.js';
import { professionUiFixture } from '#tests/helpers/presentation.js';

// The image follows the timeline: a confirmed swap starts the next weapon group, times use the
// Combat Start clock, and a command that did not run keeps its icon without a time.
test('rotation image groups follow confirmed weapon swaps and omit times for invalid commands', () => {
  const skill = { id: 1, name: 'Example Skill', icon: 'example.png' };
  const app = withoutTraitSkillVariants({
    activeCatalog: { skills: [skill], skillsById: new Map([[1, skill]]) },
    adapter: { name: 'Example', eliteSpecialization: () => 'Core' },
    profession: { ui: professionUiFixture({ timelineWeaponLineTransition: () => null }) }
  });
  const build = {
    rotation: [1, 1, 1, 1].map((skillId) => ({ type: 'cast', skillId })),
    startingWeaponSet: 1,
    weapons: ['Sword', 'Focus'],
    alternateWeapons: ['Greatsword']
  };
  const steps = [{}, { weaponSwapTo: 2 }, { invalid: true }, {}].map((state, rotationCommandIndex) => ({
    ...state,
    rotationCommandIndex,
    skillId: skill.id,
    start: 1000 + rotationCommandIndex * 500,
    end: 1500 + rotationCommandIndex * 500
  }));
  const results = { steps, events: [{ type: 'combat_start', at: 1 }], dps: 1234.4 };

  const model = rotationImageModel(app, build, results, 'Example build');

  assert.deepEqual(
    model.groups.map(({ label, weapons }) => [label, weapons]),
    [
      ['W1', 'Sword/Focus'],
      ['W2', 'Greatsword']
    ]
  );
  const entries = model.groups.flatMap((group) => group.lines.flat());
  assert.deepEqual(
    entries.map(({ time, invalid }) => [time, invalid]),
    [
      ['0.00s', false],
      ['0.50s', false],
      ['', true],
      ['1.50s', false]
    ]
  );
  assert.ok(entries.every(({ icon }) => icon === skill.icon));
  assert.equal(
    rotationImageModel(app, build, null, 'Example build').groups.flatMap((group) => group.lines.flat())[0].time,
    ''
  );
});

test('long rotation lines wrap without dropping or reordering icons', () => {
  const entries = Array.from({ length: 45 }, (_, index) => index);
  const rows = wrapRotationImageLine(entries, 20);

  assert.deepEqual(
    rows.map((row) => row.length),
    [20, 20, 5]
  );
  assert.deepEqual(rows.flat(), entries);
});
