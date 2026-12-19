// Exercise spear ordering through the same Core hooks used by the simulator.
import assert from 'node:assert/strict';
import test from 'node:test';

import { elementalistCoreHooks } from '#gw2/professions/elementalist/core/hooks.js';
import { openElementalistEtching } from '#gw2/professions/elementalist/core/mechanics/spear.js';
import { elementalistCastCompleted } from '#gw2/professions/elementalist/core/mechanics/trigger-points.js';
import { createElementalistCoreState } from '#gw2/professions/elementalist/core/state.js';
import { ELEMENTALIST_SKILL_IDS as ID } from '#gw2/professions/elementalist/data/ids.js';
import { elementalistCatalog } from '#gw2/professions/elementalist/profession.js';
import { withSkill } from '#tests/helpers/catalog-overrides.js';
import { runElementalist } from '#tests/helpers/elementalist-simulation.js';

function spearContext() {
  return {
    time: 0,
    config: {},
    helpers: elementalistCatalog,
    profession: { core: createElementalistCoreState() },
    fireTrigger() {},
    schedule() {}
  };
}

test('Core commit observers see the credited etching and the accepted spear bonus before cleanup', () => {
  const context = spearContext();
  const root = elementalistCatalog.skillsById.get(ID.ETCHING_VOLCANO);
  const cast = { id: 'spear', skill: elementalistCatalog.skillsById.get(ID.BLAZING_BARRAGE) };
  const core = context.profession.core;
  let observed = false;
  openElementalistEtching(context, root);
  core.spearNextDamageBonus = true;
  context.fireTrigger = (trigger, { cast: accepted }) => {
    if (trigger !== elementalistCastCompleted) return;

    assert.equal(core.etchings[root.name].otherCasts, 1);
    assert.equal(core.spearFollowups[accepted.id].damage, true);
    observed = true;
  };

  elementalistCoreHooks.onCastStart(context, cast);
  assert.equal(core.spearNextDamageBonus, false);
  elementalistCoreHooks.onCastCommit(context, cast);
  assert.equal(observed, true);
  assert.deepEqual(core.spearFollowups, {});
});

test('Core hitbox filtering preserves the spear control bonus for the next eligible strike', () => {
  const context = spearContext();
  const emissions = [];
  context.combat = { targetHitboxSize: () => 'small' };
  context.effects = { emit: (request) => emissions.push(request) };
  const core = context.profession.core;
  core.spearNextControlHit = true;
  const cast = { id: 'spear', skill: elementalistCatalog.skillsById.get(ID.BLAZING_BARRAGE) };
  elementalistCoreHooks.onCastStart(context, cast);
  const packet = { type: 'damage', at: 0, coefficient: 1, activationId: cast.id };
  const excluded = elementalistCoreHooks.prepareEvent(context, { ...packet, metadata: { largeHitboxOnly: true } });
  assert.equal(excluded.type, 'marker');
  assert.equal(core.spearFollowups[cast.id].control, true);
  assert.deepEqual(emissions, []);
  elementalistCoreHooks.prepareEvent(context, packet);
  elementalistCoreHooks.prepareEvent(context, packet);
  assert.equal(emissions.length, 1);
  assert.equal(core.spearFollowups[cast.id].control, false);
});

test('cancelled activations preserve armed bonuses and earn etching credit only after activation begins', () => {
  for (const effectiveEnd of [0, 1]) {
    const context = spearContext();
    const core = context.profession.core;
    const root = elementalistCatalog.skillsById.get(ID.ETCHING_VOLCANO);
    openElementalistEtching(context, root);
    core.spearNextDamageBonus = true;
    context.config.selectedSkillIds = [ID.GLYPH_OF_ELEMENTALS];
    const cast = {
      id: 'cancelled',
      skill: elementalistCatalog.skillsById.get(ID.BLAZING_BARRAGE),
      start: 0,
      effectiveEnd,
      cancelledBeforeCommit: true
    };
    elementalistCoreHooks.onCastStart(context, cast);
    elementalistCoreHooks.onCastCancel(context, cast);
    assert.equal(core.summonedElemental.summonGeneration, 0);
    assert.equal(core.spearNextDamageBonus, true);
    assert.equal(core.etchings[root.name].otherCasts, Number(effectiveEnd > cast.start));
    assert.deepEqual(core.spearFollowups, {});
  }
});

// Ripple has no damage packet, so its movement alone must finish the etching's field.
test('Ripple leaps through a water etching without a strike', () => {
  const result = runElementalist([ID.ETCHING_JO_KULHLAUP, ID.RIPPLE], {
    specialization: 'Core',
    primaryWeapon: 'Spear',
    startAttunement: 'Water'
  });
  assert.deepEqual(result.warnings, []);
  const combo = result.resolvedEvents.find((event) => event.type === 'combo' && event.sourceId === ID.RIPPLE);
  assert.equal(combo?.fieldType, 'Water');
  assert.equal(combo.finisherType, 'Leap');
});

const spearRelicConfig = {
  specialization: 'Core',
  primaryWeapon: 'Spear',
  startAttunement: 'Air',
  selectedTraitIds: [],
  relic: 'Fireworks'
};

/** Synthetic release hits isolate relic eligibility and refreshes from native packet schedules. */
function releaseWithFireworks(stage, { offTarget = false, parentCooldown = 30 } = {}) {
  const root = elementalistCatalog.skillsById.get(ID.ETCHING_DERECHO);
  const skillId = root.etchingReleases[stage];
  return runElementalist(
    [
      { type: 'cast', skillId, offTarget },
      { type: 'wait', durationMs: 2000 }
    ],
    spearRelicConfig,
    {
      initialize(runtime) {
        runtime.profession.core.etchings[root.name] = { stage, otherCasts: 3, expiresAt: 20 };
      },
      catalog(catalog) {
        return withSkill(withSkill(catalog, root.id, { cooldown: parentCooldown }), skillId, {
          cooldown: 0,
          castTimeMs: 0,
          effects: [{ type: 'strike', ticks: [0, 800].map((atMs) => ({ atMs, coefficient: 1 })) }]
        });
      }
    }
  );
}

test('etching placement does not activate Fireworks', () => {
  const result = runElementalist(
    [
      { type: 'cast', skillId: ID.ETCHING_DERECHO },
      { type: 'wait', durationMs: 1000 }
    ],
    spearRelicConfig
  );
  assert.deepEqual(result.warnings, []);
  assert.equal(
    result.procSteps.some((proc) => proc.skill === 'Relic of Fireworks'),
    false
  );
});

test('lesser and greater release hits activate and refresh Fireworks through their parent cooldown', () => {
  for (const stage of ['lesser', 'full']) {
    const result = releaseWithFireworks(stage);
    const baseline = releaseWithFireworks(stage, { parentCooldown: 10 });
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(baseline.warnings, []);
    const procs = result.procSteps.filter((proc) => proc.skill === 'Relic of Fireworks');
    assert.deepEqual(
      procs.map((proc) => proc.detail),
      ['activated', 'refreshed']
    );
    assert.ok(procs[1].expiresAt > procs[0].expiresAt);
    assert.equal(
      baseline.procSteps.some((proc) => proc.skill === 'Relic of Fireworks'),
      false
    );
    const hits = (run) => run.resolvedEvents.filter((event) => event.type === 'damage' && event.coefficient > 0);
    assert.equal(hits(result)[0].damage, hits(baseline)[0].damage);
    assert.ok(hits(result)[1].damage > hits(baseline)[1].damage);
    assert.ok(procs.every((proc) => proc.sourceSkill === hits(result)[0].skillName));
  }
});

test('missed etching releases cannot activate Fireworks', () => {
  for (const stage of ['lesser', 'full']) {
    const result = releaseWithFireworks(stage, { offTarget: true });
    assert.deepEqual(result.warnings, []);
    assert.equal(
      result.procSteps.some((proc) => proc.skill === 'Relic of Fireworks'),
      false
    );
  }
});
