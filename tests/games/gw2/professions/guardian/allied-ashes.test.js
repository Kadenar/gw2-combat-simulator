import assert from 'node:assert/strict';
import test from 'node:test';

import { skillBreakdownRows } from '#gw2/app/results/skill-breakdown.js';
import { GUARDIAN_SKILL_IDS as ID, GUARDIAN_TRAIT_IDS as TRAIT } from '#gw2/professions/guardian/data/ids.js';
import { guardianProfession } from '#gw2/professions/guardian/profession.js';
import { grantAshes } from '#gw2/professions/guardian/specializations/firebrand/mechanics/ashes.js';
import { ashesBurningSkill } from '#gw2/professions/guardian/specializations/firebrand/skills/tome-skills.js';
import { wait } from '#tests/helpers/commands.js';
import { runGuardian } from '#tests/helpers/guardian-simulation.js';
import { observeGw2Runtime } from '#tests/helpers/observed-runtime.js';

// A Fervid Conviction-sized grant isolates allied charge retention from the player's tome and strike activity.
function run({
  duration = 5,
  charges = 1,
  combatStartTime = 3,
  output,
  secondGrantAt,
  secondSource = 'fervid-conviction',
  secondDuration = duration,
  end = 6
} = {}) {
  const config = { specialization: 'Firebrand', allies: { count: 2, strikesPerSecond: 2 } };
  const native = guardianProfession.runtimeFor(config);
  const grant = (runtime) =>
    grantAshes(runtime, {
      source: runtime.time === secondGrantAt ? secondSource : 'fervid-conviction',
      cause: {
        type: 'buff',
        at: runtime.time,
        source: 'test',
        sourceId: 'test.ashes',
        actorType: 'player',
        activationId: `grant:${runtime.time}`,
        skillName: 'Fervid Conviction'
      },
      charges,
      lifetimeSeconds: runtime.time === secondGrantAt ? secondDuration : duration,
      recipients: { includesSelf: false, maximumAllies: 1 }
    });
  return observeGw2Runtime({
    config,
    combatStartTime,
    output,
    rotation: [{ type: 'wait', durationMs: end * 1000 }],
    profession: {
      ...native,
      initialize(runtime) {
        native.initialize?.(runtime);
        grant(runtime);

        if (secondGrantAt != null) runtime.schedule('test.grant', secondGrantAt);
      },
      tasks: { ...native.tasks, 'test.grant': grant }
    }
  });
}

const burns = (result) =>
  result.resolvedEvents.filter((event) => event.type === 'condition' && event.sourceId === ashesBurningSkill.id);

test('Fervid owns both personal burns and any allied burns from the same activation without an Epilogue cast', () => {
  const rotation = [
    ID.TOME_OF_JUSTICE,
    ID.SEARING_SPELL,
    ID.SEARING_SPELL,
    ID.SEARING_SPELL,
    wait(1000),
    ID.SEARING_SPELL,
    wait(1000),
    ID.SEARING_SPELL,
    wait(6000)
  ];
  for (const count of [0, 2]) {
    const simulate = (selectedTraitIds) =>
      runGuardian(rotation, { specialization: 'Firebrand', selectedTraitIds, allies: { count, strikesPerSecond: 2 } });
    const result = simulate([TRAIT.FERVID_CONVICTION]);
    assert.deepEqual(result.warnings, []);
    const applications = burns(result);
    assert.equal(applications.length, 2 + count);
    assert.ok(applications.every((event) => event.traitId === TRAIT.FERVID_CONVICTION));
    const rows = skillBreakdownRows(result);
    assert.ok(!rows.some((row) => row.name === 'Epilogue: Ashes of the Just'));
    const fervid = rows.find((row) => row.name === 'Fervid Conviction');
    assert.equal(fervid.hits, 1);
    assert.equal(fervid.casts, 0);
    assert.equal(
      fervid.total,
      applications.reduce((total, event) => total + event.damage, 0)
    );
    // Shared Burning ticks round across applications. Compare the two reports at displayed DPS precision.
    assert.equal(Math.round(fervid.dps), Math.round(result.dps - simulate([]).dps));
  }
});

test('allies spending one Fervid grant report one proc while Epilogue keeps its cast', () => {
  const result = runGuardian(
    [ID.TOME_OF_JUSTICE, ID.ASHES_OF_THE_JUST, ID.SEARING_SPELL, ID.SEARING_SPELL, wait(3000)],
    {
      specialization: 'Firebrand',
      selectedTraitIds: [TRAIT.FERVID_CONVICTION],
      allies: { count: 2, strikesPerSecond: 2 }
    }
  );
  assert.deepEqual(result.warnings, []);
  const recipients = new Set(
    burns(result)
      .filter((event) => event.traitId === TRAIT.FERVID_CONVICTION)
      .map((event) => event.metadata.triggeredByAlly)
  );
  assert.equal(recipients.size, 2);
  const rows = skillBreakdownRows(result);
  const fervid = rows.find((row) => row.name === 'Fervid Conviction');
  assert.equal(fervid.hits, 1);
  assert.equal(fervid.casts, 0);
  assert.equal(fervid.dct, null);
  assert.equal(rows.find((row) => row.name === 'Epilogue: Ashes of the Just').casts, 1);
});

test('precast Ashes retains its charge for the first eligible allied strike and keeps recipient attribution', () => {
  const result = run();
  assert.deepEqual(
    burns(result).map(({ at, metadata }) => [at, metadata.triggeredByAlly]),
    [[3.52, 1]]
  );
  assert.deepEqual(result.warnings, []);
  const [burn] = burns(result);
  assert.equal(burn.actorType, 'player');
  assert.equal(burn.skillName, 'Fervid Conviction');
  assert.equal(burn.name, 'Fervid Conviction - Ally 1 Burning');
  assert.equal(burn.procType, undefined);
  assert.equal(burn.icon, undefined);
  assert.match(burn.activationId, /^grant:0:ally:1:/);
  assert.equal(run({ output: 'score' }).totalDamage, result.totalDamage);
  assert.deepEqual(burns(run({ duration: 2 })), []);
});

// A fresh grant cannot restart the cooldown, and unspent charges retain their original attribution.
test('allied Ashes preserve readiness and credit the grant spent on each strike', () => {
  const interval = guardianProfession.catalog.skillsById.get(ashesBurningSkill.id).internalCooldown;
  const options = { combatStartTime: 0, secondGrantAt: 0.8, end: 0.5 + interval + 0.6 };
  const live = burns(run({ ...options, charges: 2, secondSource: 'epilogue', secondDuration: 2 }));
  // The allied strike exactly at the cooldown deadline is blocked; the following strike fires.
  assert.deepEqual(
    live.map(({ at }) => at),
    [0.52, 0.5 + interval + 0.5]
  );
  assert.notEqual(live[1].activationId, live[0].activationId);
  assert.match(live[1].activationId, /^grant:0:ally:/);
  assert.equal(live[1].traitId, TRAIT.FERVID_CONVICTION);
  for (const secondSource of ['epilogue', 'fervid-conviction']) {
    const refilled = burns(run({ ...options, secondSource }));
    assert.deepEqual(
      refilled.map(({ at }) => at),
      live.map(({ at }) => at)
    );
    assert.match(refilled[1].activationId, /^grant:0\.8:ally:/);
  }
});
