import assert from 'node:assert/strict';
import test from 'node:test';

import { elementalistAppAdapter } from '#gw2/professions/elementalist/app/app-definition.js';
import { elementalistCatalog, elementalistProfession } from '#gw2/professions/elementalist/profession.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { planningFixture } from '#tests/helpers/observed-runtime.js';
import { renderPaletteMarkup } from '#tests/helpers/palette.js';

// Observe the supplied orb state at combat start to exercise palette availability.
function createHammerApp(hammerOrbs) {
  const build = elementalistAppAdapter.toApplicationBuild({
    ...elementalistProfession.createBuildDefaults(),
    weapons: ['Hammer', ''],
    specializations: [
      { name: 'Fire', traits: '1-1-1' },
      { name: 'Air', traits: '1-1-1' },
      { name: 'Catalyst', traits: '1-1-1' }
    ]
  });

  return {
    analysis: {
      needsPatchComparison: () => false,
      state: {
        results: {
          planningState: {
            effects: [],
            availability: {},
            activeWeaponSet: 1,
            atSeconds: 0,
            cooldownsBySkillId: {},
            // Orb state changes independently of the canonical ammo projection.
            ammoBySkillId: {},
            profession: {
              [STATE.PRIMARY_ATTUNEMENT]: 'Fire',
              [STATE.AUTOATTACK_CHAINS]: {},
              [STATE.HAMMER_ORBS]: hammerOrbs
            }
          }
        }
      }
    },
    patch: elementalistAppAdapter.profession.resolvePatch(),
    build,
    adapter: elementalistAppAdapter,
    profession: elementalistProfession,
    activeCatalog: elementalistProfession.catalog,
    weaponData: elementalistAppAdapter.weaponData
  };
}

test('hammer orb generators remain visible while an orb is active', () => {
  const html = renderPaletteMarkup(createHammerApp({ Fire: 15, Water: null, Air: null, Earth: null }));

  assert.match(html, /data-skill="Grand Finale"/);
  for (const orbSkill of ['Flame Wheel', 'Icy Coil', 'Crescent Wind', 'Rocky Loop']) {
    assert.match(html, new RegExp(`data-skill="${orbSkill}"`));
  }
});

test('Flame Wheel is disabled for the shared active-orb window', () => {
  for (const [element, name] of [
    ['Fire', 'Flame Wheel'],
    ['Water', 'Icy Coil']
  ]) {
    for (const expiry of [-1, 15]) {
      const state = planningFixture(
        elementalistProfession,
        { specialization: 'Core', startAttunement: element },
        (runtime) => {
          runtime.profession.core.hammerOrbs[element] = expiry;
        }
      );
      const verdict = state.availability[elementalistCatalog.skills.find((candidate) => candidate.name === name).id];
      assert.equal(verdict.ready, expiry < 0);

      if (!verdict.ready) assert.equal(verdict.code, 'elementalist.hammer-orb-active');
    }
  }
});

test('Grand Finale requires at least one active hammer orb', () => {
  for (const expiry of [null, -1, 15]) {
    const state = planningFixture(
      elementalistProfession,
      { specialization: 'Core', startAttunement: 'Fire' },
      (runtime) => {
        runtime.profession.core.hammerOrbs.Fire = expiry;
      }
    );
    assert.equal(state.availability[elementalistCatalog.skillsById.get(62876).id].ready, expiry === 15);
  }
});
