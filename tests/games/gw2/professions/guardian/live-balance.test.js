// Exercise live trait selection, page ownership, and the health-or-Aegis damage gate.
import assert from 'node:assert/strict';
import test from 'node:test';

import { GUARDIAN_SKILL_IDS as ID, GUARDIAN_TRAIT_IDS as TRAIT } from '#gw2/professions/guardian/data/ids.js';
import { guardianCatalog, guardianProfession } from '#gw2/professions/guardian/profession.js';
import { resolveAshes } from '#gw2/professions/guardian/specializations/firebrand/ashes-tuning.js';
import {
  firebrandControlAccepted,
  swiftScholarPagesGranted
} from '#gw2/professions/guardian/specializations/firebrand/mechanics/trigger-points.js';
import { ashesBurningSkill } from '#gw2/professions/guardian/specializations/firebrand/skills/tome-skills.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { withSkill } from '#tests/helpers/catalog-overrides.js';
import { wait } from '#tests/helpers/commands.js';
import { runGuardian } from '#tests/helpers/guardian-simulation.js';
import { createTestLiveEffects } from '#tests/helpers/live-effects.js';
import { observedRuntime } from '#tests/helpers/observed-runtime.js';

// Final charges share one refund; Revelation adds a separate page only when its trigger is enabled.
test('all final mantra charges refund one page and Revelation adds one independently', () => {
  for (const [root, normal, final] of [
    [ID.MANTRA_OF_SOLACE, ID.RESTORING_REPRIEVE, ID.REJUVENATING_RESPITE],
    [ID.MANTRA_OF_FLAME, ID.FLAME_RUSH, ID.FLAME_SURGE],
    [ID.MANTRA_OF_POTENCE, ID.POTENT_HASTE, ID.OVERWHELMING_CELERITY],
    [ID.MANTRA_OF_TRUTH, ID.ECHO_OF_TRUTH, ID.VOICE_OF_TRUTH],
    [ID.MANTRA_OF_LIBERATION, ID.PORTENT_OF_FREEDOM, ID.UNHINDERED_DELIVERY]
  ])
    for (const selected of [false, true])
      for (const traitTriggers of [false, true])
        for (const spendFinal of [false, true]) {
          const result = runGuardian(
            [normal, normal, ...(spendFinal ? [final] : [])],
            {
              specialization: 'Firebrand',
              initialTomePages: 0,
              selectedSkillIds: [root],
              selectedTraitIds: selected ? [TRAIT.REVELATION] : []
            },
            { profession: { runtimeFor: (config) => guardianProfession.runtimeFor(config, { traitTriggers }) } }
          );
          assert.deepEqual(result.warnings, []);
          const pages = result.planningState.profession[STATE.TOME_PAGES];
          assert.equal(pages.value, spendFinal ? 1 + Number(selected && traitTriggers) : 0);
          assert.ok(!result.resolvedEvents.some((event) => event.condition === 'Slow'));
        }
});

// Health and Aegis each enable the same multiplier without stacking bonuses.
test('Unscathed Contender applies its health-or-Aegis multiplier once', () => {
  const native = guardianProfession.runtimeFor({ specialization: 'Core' });
  for (const [health, aegis, expected] of [
    [1, false, 112],
    [1, true, 112],
    [0.75, false, 100],
    [0.75, true, 112]
  ]) {
    const context = {
      catalog: native.catalog,
      config: { selectedTraitIds: [TRAIT.UNSCATHED_CONTENDER], boons: { aegis } },
      runtime: { liveEffects: createTestLiveEffects() },
      time: 0,
      event: { actorType: 'player' },
      attributePreviewPlayerHealthFraction: health
    };
    assert.ok(Math.abs(native.calculations.modifyStrikeDamage(context, 100) - expected) < 1e-9);
    delete context.attributePreviewPlayerHealthFraction;
    assert.ok(Math.abs(native.calculations.modifyStrikeDamage(context, 100) - 112) < 1e-9);
  }
});

test('Swift Scholar refunds trigger the selected live reward', () => {
  for (const trait of [TRAIT.FERVID_CONVICTION, TRAIT.STALWART_SPEED]) {
    const result = runGuardian([ID.TOME_OF_JUSTICE, ID.SEARING_SPELL, ID.IGNITING_BURST, ID.HEATED_REBUKE], {
      specialization: 'Firebrand',
      selectedTraitIds: [trait]
    });
    assert.deepEqual(result.warnings, []);
    assert.ok(result.procSteps.some((step) => step.skill === 'Swift Scholar'));
    assert.ok(
      trait === TRAIT.FERVID_CONVICTION
        ? result.procSteps.some((step) => step.skill === 'Fervid Conviction')
        : result.events.some(
            (event) => event.traitId === TRAIT.STALWART_SPEED && event.kind === 'quickness' && event.duration === 4.5
          )
    );
  }
});

// Count distinct boons once, regardless of Might stacks, and stop the bonus at five.
test('Inspired Virtue caps its damage bonus at five boon types', () => {
  const native = guardianProfession.runtimeFor({ specialization: 'Core' });
  const kinds = ['might', 'fury', 'quickness', 'alacrity', 'protection', 'regeneration'];
  for (const count of [0, 1, 4, 5, 6]) {
    const context = {
      catalog: native.catalog,
      config: {
        selectedTraitIds: [TRAIT.INSPIRED_VIRTUE],
        boons: Object.fromEntries(kinds.slice(0, count).map((kind) => [kind, kind === 'might' ? 25 : true]))
      },
      runtime: { liveEffects: createTestLiveEffects() },
      time: 0,
      event: { actorType: 'player' }
    };
    assert.ok(Math.abs(native.calculations.modifyStrikeDamage(context, 100) - (100 + Math.min(count, 5) * 1.5)) < 1e-9);
  }
});

// The recipient cap includes the player; eligible allies receive independent pools with the same expiry.
test('Fervid caps allied recipients while preserving self and ally charge ownership', () => {
  const result = runGuardian(
    [wait(100)],
    {
      specialization: 'Firebrand',
      selectedTraitIds: [TRAIT.FERVID_CONVICTION],
      allies: { count: 4, strikesPerSecond: 1 }
    },
    {
      timeline: [
        {
          at: 0.01,
          run(runtime) {
            runtime.fireTrigger(swiftScholarPagesGranted, {
              cast: { id: 'refund', skill: runtime.helpers.skillsById.get(ID.SEARING_SPELL) }
            });
          }
        }
      ]
    }
  );
  assert.deepEqual(result.warnings, []);
  const state = observedRuntime(result).profession.specialization.state;
  const [self] = state.ashes.grants;
  assert.equal(self.count, 2);
  const maximumTargets = guardianCatalog.balanceProfilesById.get(TRAIT.FERVID_CONVICTION).maximumTargets;
  assert.equal(Object.keys(state.alliedAshes).length, maximumTargets - 1);
  assert.ok(self.expiresAt >= 10.01 && self.expiresAt <= 10.05);
  for (const {
    grants: [ally]
  } of Object.values(state.alliedAshes)) {
    assert.equal(ally.count, 1);
    assert.equal(ally.expiresAt, self.expiresAt);
  }
});

test('Righteous Flames multiplies selected base duration without changing Burning stacks', () => {
  for (const duration of [2, 4]) {
    const catalog = withSkill(guardianCatalog, ashesBurningSkill.id, {
      effects: [{ type: 'condition', name: 'Burning', condition: 'Burning', stacks: 2, duration }]
    });
    const resolved = resolveAshes({ catalog, traits: new Set([TRAIT.RIGHTEOUS_FLAMES]) });
    assert.equal(resolved.burning.baseDurationSeconds, duration * 1.5);
    assert.equal(resolved.burning.stacks, 2);
  }
});

// Nearby controls cannot claim another reduction until the quarter-second cooldown has elapsed.
test('Stoic Demeanor reduces recharge by three seconds with a quarter-second internal cooldown', () => {
  const changes = [];
  const result = runGuardian(
    [wait(500)],
    {
      specialization: 'Firebrand',
      selectedTraitIds: [TRAIT.STOIC_DEMEANOR],
      boons: { alacrity: false }
    },
    {
      initialize(runtime) {
        runtime.cooldownController.setReadyAt(ID.UNBROKEN_LINES, 20);
      },
      timeline: [0.04, 0.2, 0.36].map((at) => ({
        at,
        run(runtime) {
          const before = runtime.cooldownController.readyAt(ID.UNBROKEN_LINES);
          runtime.fireTrigger(firebrandControlAccepted, {
            cause: { type: 'control', actorType: 'player', at: runtime.time }
          });
          changes.push(
            (before - runtime.cooldownController.readyAt(ID.UNBROKEN_LINES)) *
              runtime.cooldownController.rate(runtime.helpers.skillsById.get(ID.UNBROKEN_LINES))
          );
        }
      }))
    }
  );
  assert.deepEqual(result.warnings, []);
  for (const [index, expected] of [3, 0, 3].entries()) assert.ok(Math.abs(changes[index] - expected) < 1e-9);
});
