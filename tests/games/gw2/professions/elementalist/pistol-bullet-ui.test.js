import assert from 'node:assert/strict';
import test from 'node:test';

import { renderPalette } from '#gw2/app/rotation/palette/view.js';
import { elementalistAppAdapter } from '#gw2/professions/elementalist/app/app-definition.js';
import { elementalistCatalog, elementalistProfession } from '#gw2/professions/elementalist/profession.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { inertContainer } from '#tests/helpers/dom.js';
import { renderPaletteMarkup } from '#tests/helpers/palette.js';

function createPistolApp() {
  const build = elementalistAppAdapter.toApplicationBuild({
    ...elementalistProfession.createBuildDefaults(),
    weapons: ['Pistol', 'Warhorn'],
    pistolBullets: {
      Fire: true,
      Water: false,
      Air: false,
      Earth: false
    },
    specializations: [
      { name: 'Fire', traits: '1-1-1' },
      { name: 'Air', traits: '1-1-1' },
      { name: 'Tempest', traits: '1-1-1' }
    ]
  });
  let changeCount = 0;
  const app = {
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
            // Palette fixtures use the same ID-keyed ammo projection as simulation results.
            ammoBySkillId: {},
            profession: {
              [STATE.PRIMARY_ATTUNEMENT]: 'Air',
              [STATE.AUTOATTACK_CHAINS]: {},
              [STATE.PISTOL_BULLETS]: {
                Fire: false,
                Water: true,
                Air: true,
                Earth: false
              }
            }
          }
        }
      }
    },
    patch: elementalistAppAdapter.profession.resolvePatch(),
    build,
    adapter: elementalistAppAdapter,
    profession: elementalistProfession,
    // Match application initialization so palette availability can resolve catalog-owned skills.
    activeCatalog: elementalistCatalog,
    weaponData: elementalistAppAdapter.weaponData,

    changed() {
      changeCount += 1;
    }
  };

  return { app, changeCount: () => changeCount };
}

test('Elementalist pistol palette distinguishes starting and current bullets', () => {
  const { app } = createPistolApp();
  const html = renderPaletteMarkup(app);

  assert.match(html, /data-palette-group="elementalist-pistol-bullets"/);
  assert.equal((html.match(/class="pal-control pistol-bullet/g) || []).length, 4);
  assert.match(
    html,
    /class="pal-control pistol-bullet pal-control-pressed pal-control-muted"[\s\S]*?data-palette-control-id="elementalist-pistol-bullet:Fire"[\s\S]*?aria-pressed="true"/
  );
  assert.match(
    html,
    /class="pal-control pistol-bullet pal-control-active pal-control-muted"[\s\S]*?data-palette-control-id="elementalist-pistol-bullet:Water"[\s\S]*?aria-pressed="false"/
  );
  assert.match(
    html,
    /class="pal-control pistol-bullet pal-control-active"[\s\S]*?data-palette-control-id="elementalist-pistol-bullet:Air"/
  );
  assert.match(html, /currently stocked; starts not stocked/);
  assert.match(html, /not currently stocked; starts stocked/);
  assert.match(html, /class="pal-control-badge"[^>]*>S<\/span>/);
  assert.match(html, new RegExp(elementalistCatalog.skillsById.get(71929).icon));
});

test('Elementalist pistol palette toggles the selected starting bullet', () => {
  const { app, changeCount } = createPistolApp();
  const bulletButtons = ['Fire', 'Water', 'Air', 'Earth'].map((element) => ({
    dataset: { paletteControlId: `elementalist-pistol-bullet:${element}` },
    onclick: null
  }));
  const palette = {
    ...inertContainer(),
    querySelectorAll(selector) {
      return selector === '.pal-control[data-palette-control-id]' ? bulletButtons : [];
    }
  };
  const previousDocument = globalThis.document;

  globalThis.document = {
    querySelector: () => null,
    getElementById: (id) => (id === 'rotation-palette' ? palette : null)
  };
  try {
    renderPalette(app);
    // Native activation always supplies an event, including keyboard clicks with detail zero.
    bulletButtons[1].onclick({ detail: 0 });
  } finally {
    globalThis.document = previousDocument;
  }

  assert.equal(app.build.pistolBullets.Water, true);
  assert.equal(changeCount(), 1);
});

// Editing sparse preview input must leave a complete saved-build bullet record.
test('Elementalist bullet edits complete missing stock and preserve other elements', () => {
  for (const pistolBullets of [undefined, {}, { Fire: true }]) {
    const build = { pistolBullets };
    const toggle = (element) =>
      elementalistProfession.ui.updatePaletteControl({ build }, `elementalist-pistol-bullet:${element}`);

    assert.equal(toggle('Water'), true);
    assert.deepEqual(build.pistolBullets, {
      Fire: Boolean(pistolBullets?.Fire),
      Water: true,
      Air: false,
      Earth: false
    });
    assert.equal(toggle('Water'), true);
    assert.equal(build.pistolBullets.Water, false);
    const beforeInvalid = structuredClone(build);
    assert.equal(toggle('Void'), false);
    assert.deepEqual(build, beforeInvalid);
  }
});

test('Elemental Explosion replaces the active pistol autoattack at full stock', () => {
  const { app } = createPistolApp();

  const partialStock = renderPaletteMarkup(app);

  assert.doesNotMatch(partialStock, /data-skill="Elemental Explosion"/);
  assert.match(partialStock, /data-skill="Electric Exposure"/);
  assert.doesNotMatch(partialStock, />Special<\/div>/);

  app.analysis.state.results.planningState.profession[STATE.PISTOL_BULLETS] = {
    Fire: true,
    Water: true,
    Air: true,
    Earth: true
  };
  const fullStock = renderPaletteMarkup(app);

  assert.match(fullStock, /data-skill="Elemental Explosion"/);
  assert.doesNotMatch(fullStock, /data-skill="Electric Exposure"/);
  assert.match(fullStock, /data-skill="Scorching Shot"/);
  assert.doesNotMatch(fullStock, />Special<\/div>/);

  const explosion = fullStock.indexOf('data-skill="Elemental Explosion"');
  const bullets = fullStock.indexOf('data-palette-group="elementalist-pistol-bullets"');
  const earthAutoattack = fullStock.indexOf('data-skill="Piercing Pebble"');

  // Starting-stock controls follow the complete attunement bank instead of
  // interrupting the active and Earth weapon rows.
  assert.ok(explosion < earthAutoattack);
  assert.ok(earthAutoattack < bullets);
});

// Starting and live equipment selection must both expose the pistol's controls and loaded autoattack.
test('pistol controls and Elemental Explosion follow the active equipment set', () => {
  const { app } = createPistolApp();
  app.build.alternateWeapons = app.build.weapons;
  app.build.weapons = ['Staff', ''];
  app.build.startingWeaponSet = 2;
  app.build.pistolBullets = { Fire: true, Water: true, Air: true, Earth: true };
  const live = app.analysis.state.results;
  live.planningState.activeWeaponSet = 2;
  live.planningState.profession[STATE.PISTOL_BULLETS] = { ...app.build.pistolBullets };
  for (const results of [null, live]) {
    app.analysis.state.results = results;
    const html = renderPaletteMarkup(app);
    assert.match(html, /data-palette-group="elementalist-pistol-bullets"/);
    assert.match(html, /data-skill="Elemental Explosion"/);
    assert.ok(
      html.indexOf('data-skill="Piercing Pebble"') < html.indexOf('data-palette-group="elementalist-pistol-bullets"')
    );
  }

  // Once combat starts, the inactive equipment bar is no longer reachable.
  live.planningState.combatActive = true;
  live.planningState.activeWeaponSet = 1;
  assert.doesNotMatch(renderPaletteMarkup(app), /data-palette-group="elementalist-pistol-bullets"/);
  assert.doesNotMatch(renderPaletteMarkup(app), /data-skill="Elemental Explosion"/);
});

test('Aerial Agility collapses its chain into one pistol palette tile', () => {
  const { app } = createPistolApp();
  const html = renderPaletteMarkup(app);

  assert.match(html, /data-skill="Aerial Agility"/);
  assert.doesNotMatch(html, /data-skill="Aerial Agility \(chain\)"/);
  assert.doesNotMatch(html, /data-skill="Aerial Agility \(dash\)"/);
});

test('Elementalist bullet controls stay hidden without a pistol', () => {
  const { app } = createPistolApp();

  app.build.weapons = ['Sword', 'Warhorn'];

  assert.doesNotMatch(renderPaletteMarkup(app), /data-palette-group="elementalist-pistol-bullets"/);
});
