/** A release clipped at combat entry can recover the charge and a separately observed Resolve precast. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { reconstructEvtcRotation } from '#gw2/integrations/logs/evtc/rotation/index.js';
import { guardianCatalog } from '#gw2/professions/guardian/profession.js';
import { event, log, EVTC_FIXTURE_PLAYER as PLAYER } from '#tests/helpers/evtc-fixture.js';
import { runGuardian } from '#tests/helpers/guardian-simulation.js';

function opener(hitSource, snapshotSource, elite = 65) {
  return log({
    agents: [{ ...log().agents[0], profession: 1, elite }],
    skills: [{ id: 71818, name: 'Jurisdiction' }],
    events: [
      event({ time: 2000, stateChange: 1 }),
      event({ time: 2000, stateChange: 18, skillId: 62632, value: 5360, source: snapshotSource, target: PLAYER }),
      event({ time: 2000, skillId: 71818, value: 123, source: hitSource, target: 0x2000n }),
      event({ time: 2160, stateChange: 68, skillId: 71818, value: 320, activation: 3 })
    ]
  });
}

test('owned opening damage restores Jurisdiction, and only a self Resolve snapshot restores the precast', () => {
  const other = 0x3000n;
  for (const source of [PLAYER, other]) {
    const imported = reconstructEvtcRotation(opener(PLAYER, source), guardianCatalog);
    assert.equal(
      imported.rotation.some((a) => a.skillId === 62603),
      source === PLAYER
    );
    const result = runGuardian(imported.rotation, {
      specialization: 'Willbender',
      primaryWeapon: 'Pistol',
      secondaryWeapon: 'Pistol'
    });
    assert.deepEqual(result.warnings, []);
    const strike = result.resolvedEvents.find((e) => e.type === 'damage' && e.skillName === 'Jurisdiction');
    assert.equal(strike.at, result.combatStartTime);
  }

  const imported = reconstructEvtcRotation(opener(other, PLAYER), guardianCatalog);
  assert.equal(
    imported.rotation.some((a) => a.skillId === 71817),
    false
  );
});

test('Firebrand replays a clipped Jurisdiction opener without a Willbender precast', () => {
  const { rotation } = reconstructEvtcRotation(opener(PLAYER, PLAYER, 62), guardianCatalog);
  assert.equal(
    rotation.some((action) => action.skillId === 62603),
    false
  );
  const result = runGuardian(rotation, {
    specialization: 'Firebrand',
    primaryWeapon: 'Pistol',
    secondaryWeapon: 'Pistol'
  });
  assert.deepEqual(result.warnings, []);
  const hit = result.resolvedEvents.find((e) => e.type === 'damage' && e.skillName === 'Jurisdiction');
  assert.equal(hit.at, result.combatStartTime);
});
