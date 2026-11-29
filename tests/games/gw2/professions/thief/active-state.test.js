import assert from 'node:assert/strict';
import test from 'node:test';

import { timedEffectState } from '#gw2/platform/combat/effect-state.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { THIEF_SKILL_IDS as ID, THIEF_TRAIT_IDS as TRAIT } from '#gw2/professions/thief/data/ids.js';
import { thiefProfession } from '#gw2/professions/thief/profession.js';
import { withSkill } from '#tests/helpers/catalog-overrides.js';
import { createObservedProfessionSimulator } from '#tests/helpers/observed-runtime.js';
import { runThief } from '#tests/helpers/thief-simulation.js';

const simulate = createObservedProfessionSimulator(thiefProfession, {
  primaryWeapon: 'Axe',
  secondaryWeapon: 'Dagger',
  selectedSkillIds: [77255, 13027],
  target: { armor: 2597, conditions: {} }
});

// Inspect projected simulation state through the same callback used by the insertion bar.
function activeState(result, specialization = 'Core', config = {}) {
  assert.deepEqual(result.warnings, []);
  return Object.fromEntries(
    thiefProfession.ui
      .rotationStateSnapshot({
        // Presentation reads the same canonical balance source as simulation.
        balanceContext: { catalog: thiefProfession.catalog, modifierRulesById: new Map() },
        specialization,
        professionState: result.planningState.profession,
        planningState: result.planningState,
        atSeconds: result.planningState.atSeconds,
        build: { weapons: ['Axe', 'Dagger'] },
        config
      })
      .map((item) => [item.id, item.value])
  );
}

test('ground axes accumulate per emitted projectile, cap at six, and expire independently', () => {
  const flying = activeState(simulate('Core', ['Venomous Volley']));
  assert.equal(flying['thief-spinning-axes'], '0/6');
  assert.equal(flying['thief-outbound-axes'], '3');
  const landed = activeState(simulate('Core', ['Venomous Volley', { type: 'wait', durationMs: 1000 }]));
  assert.equal(landed['thief-spinning-axes'], '3/6');
  assert.equal(landed['thief-outbound-axes'], undefined);
  assert.equal(
    activeState(
      simulate('Core', [
        'Venomous Volley',
        'Venomous Volley',
        { type: 'cast', skillId: 71967 },
        { type: 'wait', durationMs: 1000 }
      ])
    )['thief-spinning-axes'],
    '6/6'
  );
  const expired = simulate('Core', [
    { type: 'cast', skillId: 71967 },
    { type: 'wait', durationMs: 11000 },
    { type: 'cast', skillId: ID.SPINNING_AXE_ID_71967 },
    { type: 'wait', durationMs: 1000 }
  ]);
  assert.equal(activeState(expired)['thief-spinning-axes'], '1/6');
  assert.equal(
    activeState(
      simulate('Core', [
        { type: 'cast', skillId: 71967 },
        { type: 'wait', durationMs: 11000 }
      ])
    )['thief-spinning-axes'],
    '0/6'
  );
  const interrupted = simulate('Core', [{ name: 'Venomous Volley', interruptMs: 300 }]);
  assert.equal(activeState(interrupted)['thief-spinning-axes'], '0/6');
});

test('all recall variants consume axes and cancelled recalls preserve the pool', () => {
  for (const [secondaryWeapon, recall] of [
    ['Dagger', 'Harrowing Storm'],
    ['Pistol', 'Orchestrated Assault'],
    ['', 'Recall Axes']
  ]) {
    const result = simulate('Core', ['Venomous Volley', recall], { secondaryWeapon });
    assert.equal(activeState(result)['thief-spinning-axes'], '0/6');
    const interrupted = simulate(
      'Core',
      ['Venomous Volley', { name: recall, interruptMs: 100 }, { type: 'wait', durationMs: 1000 }],
      { secondaryWeapon }
    );
    assert.equal(activeState(interrupted)['thief-spinning-axes'], '3/6');
  }

  for (const [specialization, salvo] of [
    ['Core', 'Cunning Salvo'],
    ['Deadeye', 'Malicious Cunning Salvo']
  ]) {
    assert.equal(
      activeState(
        simulate(specialization, ['Hide in Shadows', salvo, { type: 'wait', durationMs: 1000 }]),
        specialization
      )['thief-spinning-axes'],
      '1/6'
    );
  }
});

// The turret can be present before it marks the target. Only the active strike bonus gets a row.
test('Kryptis Turret appears after a landed hit and stays visible through the bonus deadline', () => {
  for (const lands of [true, false]) {
    const turret = ID.SUMMON_KRYPTIS_TURRET;
    const options = {
      catalog(catalog) {
        // Use a synthetic hit time so balance changes cannot shift these observations.
        const strike = catalog.skillsById.get(turret).effects.find((effect) => effect.type === 'strike');
        return withSkill(catalog, turret, {
          castTimeMs: 0,
          duration: 3,
          effects: lands ? [{ ...strike, ticks: [{ atMs: 500, coefficient: 1 }] }] : []
        });
      }
    };
    for (const [waitMs, expected] of [
      [0, undefined],
      [1000, '2.0s'],
      [3000, '0.0s'],
      [3040, undefined]
    ]) {
      const rotation = [{ type: 'cast', skillId: turret }];

      if (waitMs) rotation.push({ type: 'wait', durationMs: waitMs });

      const result = runThief(rotation, { specialization: 'Antiquary', initialPreSteal: 1 }, options);
      assert.equal(activeState(result, 'Antiquary')['antiquary-kryptis-turret'], lands ? expected : undefined);
    }
  }
});

test('Prodigious Pincher projects spending progress and resets on a pilfer', () => {
  const config = { selectedTraitIds: [TRAIT.PRODIGIOUS_PINCHER] };
  const progress = simulate('Antiquary', ['Skritt Swipe', 'Venomous Volley'], config);
  assert.equal(progress.planningState.profession[STATE.INITIATIVE_SPENT_SINCE_PILFER], 3);
  assert.equal(activeState(progress, 'Antiquary', config)['antiquary-prodigious-pincher'], '3/15');
  const pilfer = simulate('Antiquary', Array(5).fill('Venomous Volley'), config);
  assert.equal(pilfer.planningState.profession[STATE.INITIATIVE_SPENT_SINCE_PILFER], 0);
  assert.equal(activeState(pilfer, 'Antiquary', config)['antiquary-prodigious-pincher'], '0/15');
  assert.equal(
    activeState(simulate('Antiquary', ['Venomous Volley']), 'Antiquary')['antiquary-prodigious-pincher'],
    undefined
  );
});

test('Skritt Scuffle advances its next-pilfer countdown and clears it after the final grant', () => {
  const started = simulate('Antiquary', ['Skritt Scuffle']);
  assert.equal(activeState(started, 'Antiquary')['antiquary-skritt-scuffle'], '3.0s');
  const advanced = simulate('Antiquary', ['Skritt Scuffle', { type: 'wait', durationMs: 4000 }]);
  assert.equal(activeState(advanced, 'Antiquary')['antiquary-skritt-scuffle'], '2.0s');
  const ended = simulate('Antiquary', ['Skritt Scuffle', { type: 'wait', durationMs: 15000 }]);
  assert.equal(activeState(ended, 'Antiquary')['antiquary-skritt-scuffle'], undefined);
});

test('Forged Surfer and Ephemera show their bonuses through the final instant', () => {
  for (const [selectedTraitIds, duration] of [
    [[], 10],
    [[TRAIT.METICULOUS_CUSTODIAN], 13]
  ]) {
    const config = { selectedTraitIds: [TRAIT.EXHILARATING_EPHEMERA, ...selectedTraitIds] };
    const rotation = ['Skritt Swipe', 'Forged Surfer Dash'];
    const active = simulate('Antiquary', rotation, config);
    assert.equal(activeState(active, 'Antiquary')['antiquary-forged-surfer-dash'], `${duration.toFixed(1)}s`);
    const deadline = simulate('Antiquary', [...rotation, { type: 'wait', durationMs: duration * 1000 }], config);
    const rows = activeState(deadline, 'Antiquary');
    assert.equal(rows['antiquary-forged-surfer-dash'], '0.0s');
    assert.equal(rows['antiquary-exhilarating-ephemera'], duration === 10 ? '0.0s' : undefined);
    const expired = simulate('Antiquary', [...rotation, { type: 'wait', durationMs: duration * 1000 + 40 }], config);
    assert.equal(activeState(expired, 'Antiquary')['antiquary-forged-surfer-dash'], undefined);
    assert.equal(activeState(expired, 'Antiquary')['antiquary-exhilarating-ephemera'], undefined);
  }
});

test('Distracting Throw stays visible alongside Revealed and disappears at expiry', () => {
  const professionState = {
    [STATE.REVEALED_UNTIL]: 8,
    [STATE.SPINNING_AXES]: [
      { skillId: 71967, expiresAt: 5 },
      { skillId: 71967, expiresAt: 9 }
    ]
  };
  const values = (atSeconds) =>
    Object.fromEntries(
      thiefProfession.ui
        .rotationStateSnapshot({
          balanceContext: { catalog: thiefProfession.catalog },
          specialization: 'Antiquary',
          professionState,
          atSeconds,
          planningState: {
            atSeconds,
            effects: [timedEffectState('distracting-throw', [{ stacks: 1, expiresAt: 10 }], 1)]
          }
        })
        .map((item) => [item.id, item.value])
    );
  assert.equal(values(5)['thief-distracting-throw'], '5.0s');
  assert.equal(values(5)['thief-revealed'], '3.0s');
  assert.equal(values(5)['thief-spinning-axes'], '1/6');
  assert.equal(values(10)['thief-distracting-throw'], undefined);
});

// The display follows projected buff expiry, while Signet recharge continues after its active bonus ends.
test("Lotus Training and Assassin's Signet show only their remaining active durations", () => {
  const config = { selectedDodge: 'Lotus Training', selectedSkillIds: [13046] };
  const rotation = ['Dodge', "Assassin's Signet"];
  const started = activeState(simulate('Daredevil', rotation, config), 'Daredevil');
  assert.equal(started['daredevil-lotus-training'], '6.0s');
  assert.equal(started['thief-assassins-signet'], '5.0s');
  assert.equal(started['daredevil-bounding-dodger'], undefined);
  const elapsed = activeState(
    simulate('Daredevil', [...rotation, { type: 'wait', durationMs: 5000 }], config),
    'Daredevil'
  );
  assert.equal(elapsed['daredevil-lotus-training'], '1.0s');
  assert.equal(elapsed['thief-assassins-signet'], undefined);
  const expired = activeState(
    simulate('Daredevil', [...rotation, { type: 'wait', durationMs: 6000 }], config),
    'Daredevil'
  );
  assert.equal(expired['daredevil-lotus-training'], undefined);
});

test('Lead Attacks displays current stacks as separate initiative-spending grants expire', () => {
  const config = { selectedTraitIds: [TRAIT.LEAD_ATTACKS] };
  const rotation = ['Venomous Volley', { type: 'wait', durationMs: 5000 }, 'Venomous Volley'];
  assert.equal(activeState(simulate('Core', rotation, config))['thief-lead-attacks'], '6 stacks');
  assert.equal(
    activeState(simulate('Core', [...rotation, { type: 'wait', durationMs: 5000 }], config))['thief-lead-attacks'],
    '3 stacks'
  );
  assert.equal(
    activeState(simulate('Core', [...rotation, { type: 'wait', durationMs: 10040 }], config))['thief-lead-attacks'],
    undefined
  );
  assert.equal(activeState(simulate('Core', ['Venomous Volley']))['thief-lead-attacks'], undefined);
});
