import assert from 'node:assert/strict';
import test from 'node:test';

import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';
import { rangerCatalog } from '#gw2/professions/ranger/catalog.js';
import { RANGER_SKILL_IDS as ID, RANGER_TRAIT_IDS as TRAIT } from '#gw2/professions/ranger/data/ids.js';
import { UNTAMED_AMBUSH_SKILL_IDS } from '#gw2/professions/ranger/data/untamed-ambushes.js';
import { untamedCastAvailability } from '#gw2/professions/ranger/specializations/untamed/mechanics/unleash-effects.js';
import { bindUntamedUi } from '#gw2/professions/ranger/specializations/untamed/presentation.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { withProfile } from '#tests/helpers/catalog-overrides.js';
import { cast, wait } from '#tests/helpers/commands.js';
import { observedRuntime } from '#tests/helpers/observed-runtime.js';
import { runRanger } from '#tests/helpers/ranger-simulation.js';

const config = { specialization: 'Untamed', primaryWeapon: 'Hammer', selectedTraitIds: [TRAIT.LET_LOOSE] };
const ui = bindUntamedUi(rangerCatalog);

// Availability and presentation read the same executed deadline; equality closes the occurrence.
test('ambush cast, palette, and display agree at expiry', () => {
  for (const durationMs of [3960, 4000, 4040]) {
    const result = runRanger([ID.UNLEASH_RANGER, wait(durationMs)], config);
    const runtime = observedRuntime(result);
    const context = {
      professionState: result.planningState.profession,
      time: runtime.time,
      atSeconds: runtime.time,
      balanceContext: { catalog: runtime.helpers }
    };
    const skill = rangerCatalog.skillsById.get(ID.RELENTLESS_WHIRL);
    const available = durationMs < 4000;
    assert.deepEqual(result.warnings, []);
    assert.equal(untamedCastAvailability(runtime, skill).ready, available);
    assert.equal(result.planningState.availability[skill.id].ready, available);
    assert.equal(
      ui.rotationStateSnapshot(context).some((item) => item.id === 'untamed-ambush-window'),
      available
    );
    assert.equal(runtime.procs.deadline('ranger.untamed.unleashedPower'), 0);
  }
});

test('Let Loose refresh survives the superseded expiry', () => {
  const result = runRanger(
    [{ type: 'combat-start' }, ID.UNLEASH_RANGER, wait(1000), SHARED_SKILL_IDS.SWAP_WEAPONS, wait(3000)],
    { ...config, weaponSet2Primary: 'Axe' }
  );
  assert.deepEqual(result.warnings, []);
  assert.equal(result.planningState.profession[STATE.AMBUSH_READY_UNTIL], 5);
  assert.equal(observedRuntime(result).procs.deadline('ranger.untamed.unleashedPower'), 0);
});

// A swap during an ambush gives the next weapon a fresh use. The old cast cannot spend that reset.
test('Let Loose can replace an ambush still in progress', () => {
  const result = runRanger(
    [
      '__combat_start',
      ID.UNLEASH_RANGER,
      ID.RELENTLESS_WHIRL,
      cast(SHARED_SKILL_IDS.SWAP_WEAPONS, { concurrentOffsetMs: 400 })
    ],
    { ...config, weaponSet2Primary: 'Axe' }
  );
  assert.deepEqual(result.warnings, []);
  assert.equal(result.planningState.availability[ID.SUNDERING_VOLLEY].ready, true);
  assert.equal(observedRuntime(result).procs.deadline('ranger.untamed.unleashedPower'), 0);
});

// An unused window can expire without spending the next ambush.
test('Unleash Ranger can grant another ambush after an unused window expires', () => {
  const result = runRanger([ID.UNLEASH_RANGER, ID.UNLEASH_PET, wait(4000), ID.UNLEASH_RANGER], config);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.planningState.availability[ID.RELENTLESS_WHIRL].ready, true);
});

// Separate the grant, first strike and end of the animation so only one recharge anchor can pass both checks.
for (const [source, opener, ambush] of [
  ['Unleash Ranger', [ID.UNLEASH_RANGER], ID.RELENTLESS_WHIRL],
  ['Let Loose', [ID.UNLEASH_RANGER, ID.RELENTLESS_WHIRL, SHARED_SKILL_IDS.SWAP_WEAPONS], ID.SUNDERING_VOLLEY]
]) {
  test(`${source} starts Unleashed Power recharge on the first ambush strike`, () => {
    const rotation = ['__combat_start', ...opener, wait(1000), ambush, ID.UNLEASH_PET];
    const run = (...commands) =>
      runRanger(
        [...rotation, ...commands],
        { ...config, weaponSet2Primary: 'Axe' },
        { catalog: (catalog) => withProfile(catalog, TRAIT.UNLEASHED_POWER, { internalCooldown: 6 }) }
      );
    const baseline = run();
    assert.deepEqual(baseline.warnings, []);
    const first = baseline.resolvedEvents.find((event) => event.type === 'damage' && event.skillId === ambush);
    assert.ok(first);
    const remainingMs = Math.round((first.at + 6 - baseline.planningState.atSeconds) * 1000);
    const early = run(wait(remainingMs - 40), ID.UNLEASH_RANGER);
    const ready = run(wait(remainingMs + 40), ID.UNLEASH_RANGER);
    assert.deepEqual(early.warnings, []);
    assert.deepEqual(ready.warnings, []);
    assert.equal(early.planningState.availability[ambush].ready, false);
    assert.equal(ready.planningState.availability[ambush].ready, true);
  });
}

test('an admitted ambush consumes the grant while its delayed effects finish', () => {
  const result = runRanger([ID.UNLEASH_RANGER, wait(3960), ID.RELENTLESS_WHIRL], config, {
    observation: { kind: 'tail', durationMs: 3000 }
  });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.planningState.profession[STATE.AMBUSH_READY_UNTIL], 0);
  assert.ok(
    result.resolvedEvents.some(
      (event) => event.type === 'damage' && event.skillId === ID.RELENTLESS_WHIRL && event.at > 4
    )
  );
  assert.equal(
    result.resolvedEvents.filter(
      (event) => event.type === 'buff' && event.kind === 'quickness' && event.sourceId === TRAIT.LET_LOOSE
    ).length,
    1
  );
});

// Every weapon replacement consumes the shared grant and owns only one Let Loose reward, including delayed hits.
test('all supported weapon ambushes share availability and Let Loose ownership', () => {
  for (const skillId of UNTAMED_AMBUSH_SKILL_IDS) {
    const skill = rangerCatalog.skillsById.get(skillId);
    assert.ok(skill?.unleashedAmbushSkill, String(skillId));
    const result = runRanger(
      [ID.UNLEASH_RANGER, skillId],
      { ...config, primaryWeapon: skill.weapon },
      { observation: { kind: 'tail', durationMs: 5000 } }
    );
    assert.deepEqual(result.warnings, [], skill.name);
    assert.equal(result.planningState.profession[STATE.AMBUSH_READY_UNTIL], 0, skill.name);
    assert.equal(untamedCastAvailability(observedRuntime(result), skill).ready, false, skill.name);
    assert.ok(
      result.resolvedEvents.some((event) => event.type === 'damage' && event.skillId === skillId),
      skill.name
    );
    assert.equal(
      result.resolvedEvents.filter(
        (event) => event.type === 'buff' && event.kind === 'quickness' && event.sourceId === TRAIT.LET_LOOSE
      ).length,
      1,
      skill.name
    );
  }
});

// Poison gained or lost during flight changes the conditional payload; Toxic Shot cannot enable its own torment.
test('Toxic Shot checks existing poison at impact and preserves its condition ownership', () => {
  for (const [label, poisonAt, duration, expected] of [
    ['clean target', null, 0, false],
    ['poison arrives during flight', 0.2, 2, true],
    ['poison expires during flight', 0.2, 0.1, false],
    ['poison arrives after impact', 0.8, 2, false]
  ]) {
    const result = runRanger(
      [ID.UNLEASH_RANGER, ID.TOXIC_SHOT],
      { specialization: 'Untamed', primaryWeapon: 'Shortbow' },
      {
        observation: { kind: 'tail', durationMs: 2000 },
        initialize(runtime) {
          if (poisonAt == null) return;

          runtime.effects.emit({
            kind: 'packet',
            event: {
              type: 'condition',
              at: poisonAt,
              condition: 'Poisoned',
              stacks: 1,
              duration,
              source: 'fixture',
              sourceId: 'fixture',
              actorType: 'player',
              skillName: 'Setup poison'
            }
          });
        }
      }
    );
    assert.deepEqual(result.warnings, [], label);
    const torment = result.events.filter((event) => event.type === 'condition' && event.condition === 'Torment');
    assert.equal(torment.length, expected ? 1 : 0, label);
    for (const event of torment) {
      assert.equal(event.skillId, ID.TOXIC_SHOT);
      assert.equal(event.sourceId, ID.TOXIC_SHOT);
      assert.equal(event.actorType, 'player');
      assert.equal(event.stacks, 4);
    }
  }
});
