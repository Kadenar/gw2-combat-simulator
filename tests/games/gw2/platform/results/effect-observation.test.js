import assert from 'node:assert/strict';
import test from 'node:test';

import {
  effectStateValue,
  observeBuffState,
  reviseEffectState,
  timedEffectState
} from '#gw2/platform/combat/effect-state.js';
import { sigilBuffPolicies } from '#gw2/platform/equipment/sigils/runtime.js';
import { EffectRecorder, effectStateAt } from '#gw2/platform/results/effect-report.js';
import { captureRuntimeEffects, observeRuntimeEffects } from '#gw2/platform/results/observe-effects.js';
import { chronomancerBuffPolicies } from '#gw2/professions/mesmer/specializations/chronomancer/effect-state.js';
import { createTestLiveEffects } from '#tests/helpers/live-effects.js';

const audience = {
  includesSelf: true,
  includesSummons: true,
  alliedPlayerCount: 1,
  companionIds: ['clone:1'],
  recipientCount: 3
};
const runtime = () => ({
  liveEffects: createTestLiveEffects(),
  config: {},
  conditionState: new Map(),
  time: 0,
  relic: { observeEffects: () => [] },
  equipmentBuffPolicies: []
});
const grant = (state, kind, at, stacks, duration) =>
  state.liveEffects.grant({
    type: 'buff',
    kind,
    at,
    stacks,
    duration,
    resolvedAudience: audience
  });
const value = (state, kind, recipient = 'self', profession = {}) => {
  const effect = observeRuntimeEffects(state, profession).find(
    (entry) => entry.kind === kind && entry.recipient === recipient
  );
  return effect && effectStateValue(effect, state.time);
};

// Diagnostics and reports share observations without dropping recipients or freezing live owner state.
test('player-buff observations preserve full report scopes across grants, policy changes, and expiry', () => {
  const state = runtime();
  state.config = { boons: { might: 25 }, target: { conditions: { Bleeding: 1 } } };
  state.conditionState.set('Bleeding', { stacks: [{ at: 0, naturalExpiresAt: 10, stacks: 2 }] });
  state.liveEffects.retireCompanion('clone:1', 2);
  let maximumStacks = 2;
  const profession = { buffPolicies: () => [{ kind: 'charges', maximumStacks }] };
  grant(state, 'charges', 0, 5, 4);
  grant(state, 'might', 0, 3, 10);
  const read = () => observeRuntimeEffects(state, profession, 'player-buffs');
  const compare = () => {
    const scoped = read();
    const complete = observeRuntimeEffects(state, profession);
    assert.deepEqual(
      scoped,
      complete.filter((effect) => effect.category === 'buff' && effect.recipient === 'self')
    );
    assert.deepEqual(read(), scoped);
    assert.ok(complete.some((effect) => effect.category === 'condition'));
    assert.ok(complete.some((effect) => effect.origin === 'assumption'));
    const companion = complete.find((effect) => effect.kind === 'charges' && effect.recipient === 'companion:clone:1');
    assert.equal(effectStateValue(companion, 2.000001).count, 0);
    return effectStateValue(scoped[0], state.time).count;
  };

  assert.equal(compare(), 2);
  maximumStacks = 3;
  assert.equal(compare(), 3);
  state.time = 4.000001;
  assert.equal(compare(), 0);
  grant(state, 'charges', 4, 1, 3);
  assert.equal(compare(), 1);
  grant(state, 'charges', 4, 1, 3);
  assert.equal(compare(), 2);
  state.liveEffects.reviseBuffExpiry(
    'charges',
    () => true,
    () => 4
  );
  assert.equal(compare(), 0);
});

test('player-buff scope retains native recipient precedence and empty profession ownership', () => {
  const state = runtime();
  for (const kind of ['charges', 'ally-owned', 'empty', 'native-category']) grant(state, kind, 0, 5, 10);
  let charges = 2;
  const profession = {
    buffPolicies: () => [
      { kind: 'charges', maximumStacks: 3 },
      { kind: 'ally-owned', maximumStacks: 1 },
      { kind: 'empty', owner: 'profession' },
      { kind: 'native-category', maximumStacks: 1 }
    ],
    observeEffects: () => [
      timedEffectState('charges', [{ stacks: charges, expiresAt: 10 }], 3),
      timedEffectState('ally-owned', [{ stacks: 4, expiresAt: 10 }], 4, { recipient: 'ally:1' }),
      timedEffectState('native-category', [{ stacks: 1, expiresAt: 10 }], 1, { category: 'boon' })
    ]
  };
  const read = () => {
    const scoped = observeRuntimeEffects(state, profession, 'player-buffs');
    assert.deepEqual(
      scoped,
      observeRuntimeEffects(state, profession).filter(
        (effect) => effect.category === 'buff' && effect.recipient === 'self'
      )
    );
    return Object.fromEntries(scoped.map((effect) => [effect.kind, effectStateValue(effect, state.time).count]));
  };

  assert.deepEqual(read(), { 'ally-owned': 1, charges: 2 });
  charges = 0;
  assert.deepEqual(read(), { 'ally-owned': 1, charges: 0 });
  state.equipmentBuffPolicies = [{ kind: 'charges', maximumStacks: 1 }];
  assert.throws(() => read(), /Duplicate equipment buff policy/);
});

// Policies follow their contributing owner even when planning has no chart recorder.
test('profession effects require their owner contribution', () => {
  const state = runtime();
  grant(state, 'time-bomb', 0, 1, 5);
  assert.throws(() => observeRuntimeEffects(state, {}), /policy/i);
  assert.equal(value(state, 'time-bomb', 'self', { buffPolicies: chronomancerBuffPolicies }).count, 1);
  assert.equal(state.effectRecorder, undefined);
});

test('equipment policies cover both configured sets and surviving effects after a swap', () => {
  const state = runtime();
  state.config = { sigilSets: [{ names: ['Force'] }, { names: ['Severance'] }] };
  state.equipmentBuffPolicies = sigilBuffPolicies(state.config);
  assert.deepEqual(sigilBuffPolicies({}), []);
  assert.equal(sigilBuffPolicies({ sigilSets: [{ names: ['Severance'] }, { names: ['Severance'] }] }).length, 1);
  state.activeWeaponSet = 2;
  grant(state, 'sigil-severance', 0, 1, 5);
  assert.equal(value(state, 'sigil-severance').count, 1);
  state.activeWeaponSet = 1;
  state.time = 1;
  assert.equal(value(state, 'sigil-severance').count, 1);
  state.time = 5.000001;
  assert.equal(value(state, 'sigil-severance').count, 0);
});

test('policy composition rejects duplicate owners and replacement of shared boons', () => {
  const state = runtime();
  state.equipmentBuffPolicies = [{ kind: 'charges', maximumStacks: 1 }];
  assert.throws(
    () => observeRuntimeEffects(state, { buffPolicies: () => [{ kind: 'charges', maximumStacks: 2 }] }),
    /Duplicate equipment buff policy: charges.*profession/
  );
  for (const owner of ['profession', 'equipment']) {
    const policies = [{ kind: 'might', maximumStacks: 1 }];
    state.equipmentBuffPolicies = owner === 'equipment' ? policies : [];
    assert.throws(
      () => observeRuntimeEffects(state, { buffPolicies: () => (owner === 'profession' ? policies : []) }),
      /Duplicate.*might.*shared/
    );
  }
});

// Native attribution follows accepted history without replacing an owner's explicit source or exposing its state object.
test('native observations attribute the latest accepted source while retaining explicit ownership', () => {
  const state = runtime();
  grant(state, 'charges', 0, 1, 5);
  grant(state, 'charges', 2, 1, 5);
  const native = timedEffectState('charges', [{ stacks: 1, expiresAt: 8 }]);
  const profession = {
    buffPolicies: () => [{ kind: 'charges', owner: 'profession' }],
    observeEffects: () => [native]
  };
  const read = () => observeRuntimeEffects(state, profession)[0];
  state.time = 2;
  assert.equal(read().source.at, 2);
  state.time = 1;
  assert.equal(read().source.at, 0);
  const explicit = { type: 'buff', kind: 'charges', at: 1 };
  native.source = explicit;
  assert.equal(read().source, explicit);
  read().name = 'Edited observation';
  assert.equal(native.name, undefined);
  assert.equal(state.liveEffects.queries.buffApplications('charges')[1].event.at, 2);
});

// Duration pools can retain a grant's source after its own window ends. Intensity tracks need a live grant.
test('chart attribution finds the latest eligible source for the recipient and stacking rule', () => {
  const grant = (at, expiresAt) => ({
    at,
    expiresAt,
    duration: expiresAt - at,
    stacks: 1,
    resolvedAudience: audience,
    event: { type: 'buff', at }
  });
  const live = grant(0, 10);
  const expired = grant(1, 2);
  const history = [
    live,
    expired,
    { ...grant(2, 8), event: undefined },
    { ...grant(3, 8), resolvedAudience: { ...audience, includesSelf: false } },
    grant(5, 9)
  ];
  assert.equal(observeBuffState('might', history, 4, { kind: 'might' }).source, live.event);
  assert.equal(observeBuffState('fury', history, 4, { kind: 'fury' }).source, expired.event);
});

// Observation reuse follows accepted grants and explicit consumption without exposing mutable histories.
test('generic observation follows grants, expiry revisions, and historical reads for each recipient', () => {
  const state = runtime();
  const profession = { buffPolicies: () => [{ kind: 'charges', maximumStacks: 25 }] };
  const read = (recipient = 'self') => value(state, 'charges', recipient, profession);
  grant(state, 'charges', 0, 2, 4);
  assert.equal(read().count, 2);
  grant(state, 'charges', 0, 3, 8);
  for (const recipient of ['self', 'ally:1', 'companion:clone:1']) assert.equal(read(recipient).count, 5);
  state.time = 4.000001;
  assert.equal(read().count, 3);
  state.liveEffects.reviseBuffExpiry(
    'charges',
    () => true,
    (expiry) => Math.min(expiry, 5)
  );
  assert.equal(read().expiresAt, 5);
  state.time = 5.000001;
  assert.equal(read().count, 0);
  grant(state, 'charges', 5, 7, 2);
  assert.equal(read().count, 7);
  state.time = 1;
  assert.equal(read().count, 5);
});

test('duration observation retains pooled deadlines and audience-specific extensions', () => {
  const state = runtime();
  grant(state, 'fury', 0, 1, 2);
  grant(state, 'fury', 1, 1, 3);
  assert.equal(value(state, 'fury').expiresAt, 2);
  state.time = 1;
  assert.equal(value(state, 'fury').expiresAt, 5);
  state.time = 2;
  assert.equal(value(state, 'fury').expiresAt, 5);
  state.liveEffects.extend({ type: 'boon_extension', kind: 'fury', at: 2, duration: 2 });
  assert.equal(value(state, 'fury').expiresAt, 7);
  for (const recipient of ['ally:1', 'companion:clone:1']) assert.equal(value(state, 'fury', recipient).expiresAt, 5);
  state.time = 5.000001;
  assert.equal(value(state, 'fury', 'companion:clone:1').count, 0);
  assert.equal(value(state, 'fury').count, 1);
  state.time = 7.000001;
  assert.equal(value(state, 'fury').count, 0);
  // A historical query must not reuse a later expired observation.
  state.time = 0;
  assert.equal(value(state, 'fury').expiresAt, 2);
});

test('duration observations expire on the canonical deadline without another capture', () => {
  const state = runtime();
  state.time = 65.04;
  grant(state, 'fury', state.time, 1, 3.2);
  const recorder = new EffectRecorder();
  recorder.capture(state.time, observeRuntimeEffects(state, {}));
  const report = recorder.finish(68.24);
  const fury = report.tracks.find((track) => track.kind === 'fury' && track.recipient === 'self');
  assert.equal(effectStateAt(report, fury, 68.239).count, 1);
  assert.equal(effectStateAt(report, fury, 68.24).count, 0);
});

test('intensity extension replaces accepted windows without extending other audiences', () => {
  const state = runtime();
  grant(state, 'might', 0, 2, 3);
  assert.equal(value(state, 'might').expiresAt, 3);
  state.time = 1;
  state.liveEffects.extend({ type: 'boon_extension', kind: 'might', at: 1, duration: 2 });
  assert.equal(value(state, 'might').expiresAt, 5);
  state.time = 3.000001;
  assert.equal(value(state, 'might').count, 2);
  assert.equal(value(state, 'might', 'ally:1').count, 0);
  assert.equal(value(state, 'might', 'companion:clone:1').count, 0);
});

test('policy changes and native consumption remain visible with unchanged generic grants', () => {
  const state = runtime();
  grant(state, 'charges', 0, 5, 10);
  let maximumStacks = 3;
  let native = false;
  let charges = 2;
  const profession = {
    buffPolicies: () => [{ kind: 'charges', maximumStacks }],
    observeEffects: () => (native ? [timedEffectState('charges', [{ stacks: charges, expiresAt: 10 }], 3)] : [])
  };
  assert.equal(value(state, 'charges', 'self', profession).count, 3);
  maximumStacks = 1;
  assert.equal(value(state, 'charges', 'self', profession).count, 1);
  native = true;
  assert.equal(value(state, 'charges', 'self', profession).count, 2);
  charges = 0;
  assert.equal(value(state, 'charges', 'self', profession).count, 0);
  assert.equal(value(state, 'charges', 'companion:clone:1', profession).count, 1);
});

// Scalar windows and the retained label metadata stay detached from live sources and finished report consumers.
test('recorded windows and source events stay detached from their owner and report consumers', () => {
  const recorder = new EffectRecorder();
  const source = {
    type: 'buff',
    at: 0,
    metadata: { radiantWeapon: 'original', guardianRadiantCourage: false, triggeredByAlly: 0 }
  };
  const windows = [{ stacks: 2, expiresAt: 5, source }];
  recorder.capture(0, [timedEffectState('charges', windows, 3, { source })]);
  source.metadata.radiantWeapon = 'changed';
  source.metadata.guardianRadiantCourage = true;
  source.metadata.triggeredByAlly = 1;
  windows[0].stacks = 1;
  const report = recorder.finish(2);
  const observed = effectStateAt(report, report.tracks[0], 1);
  assert.equal(observed.count, 2);
  assert.deepEqual(observed.source.metadata, {
    radiantWeapon: 'original',
    guardianRadiantCourage: false,
    triggeredByAlly: 0
  });
  observed.source.metadata.radiantWeapon = 'consumer edit';
  assert.equal(recorder.finish(3).tracks[0].terminal.source.metadata.radiantWeapon, 'original');
});

// Identity indexing must distinguish every scope while removals remain local to the capturing owner.
test('recorder keeps identity scopes distinct and clears only the owner that omitted a track', () => {
  const recorder = new EffectRecorder();
  const state = (stacks, options = {}) => timedEffectState('shared', [{ stacks, expiresAt: 10 }], null, options);
  recorder.capture(0, [
    state(1),
    state(2, { origin: 'assumption' }),
    state(3, { recipient: 'companion:1' }),
    state(4, { category: 'boon' })
  ]);
  recorder.capture(0, [timedEffectState('relic:shared', [{ stacks: 1, expiresAt: 10 }])], 'relic');
  recorder.capture(1, [state(5)]);
  // The last accepted transaction at the same timestamp owns the visible count.
  recorder.capture(1, [state(6)]);
  const report = recorder.finish(2);
  assert.deepEqual(
    new Map(report.tracks.map((track) => [track.id, effectStateAt(report, track, 0).count])),
    new Map([
      ['simulated:self:buff:shared', 1],
      ['assumption:self:buff:shared', 2],
      ['simulated:companion:1:buff:shared', 3],
      ['simulated:self:boon:shared', 4],
      ['simulated:self:buff:relic:shared', 1]
    ])
  );
  assert.deepEqual(
    new Map(report.tracks.map((track) => [track.id, effectStateAt(report, track, 1).count])),
    new Map([
      ['simulated:self:buff:shared', 6],
      ['assumption:self:buff:shared', 0],
      ['simulated:companion:1:buff:shared', 0],
      ['simulated:self:boon:shared', 0],
      ['simulated:self:buff:relic:shared', 1]
    ])
  );
});

test('recorder rejects duplicate identities within each observation batch', () => {
  const recorder = new EffectRecorder();
  const state = timedEffectState('charges', [{ stacks: 1, expiresAt: 5 }]);
  recorder.capture(0, [state]);
  assert.throws(() => recorder.capture(1, [state, state]), /Duplicate effect state owner/);
});

// Fixed assumptions must coexist with the actual self, ally, and companion grants across skipped captures.
test('scoped recording preserves generated boons alongside permanent assumptions', () => {
  const state = runtime();
  state.config = { boons: { might: 25, fury: true } };
  state.effectRecorder = new EffectRecorder();
  captureRuntimeEffects(state, {});
  state.time = 1;
  grant(state, 'might', 1, 3, 2);
  grant(state, 'fury', 1, 1, 2);
  captureRuntimeEffects(state, {});
  state.time = 2;
  captureRuntimeEffects(state, {});
  state.liveEffects.extend({ type: 'boon_extension', kind: 'fury', at: 2, duration: 2 });
  captureRuntimeEffects(state, {});
  state.time = 3;
  // The accepted grant expires without deleting its earlier reporting history.
  captureRuntimeEffects(state, {});
  const report = state.effectRecorder.finish(6);
  const find = (kind, origin, recipient = 'self') =>
    report.tracks.find((track) => track.kind === kind && track.origin === origin && track.recipient === recipient);
  for (const at of [0, 1, 3, 6]) {
    assert.equal(effectStateAt(report, find('might', 'assumption'), at).count, 25);
    assert.equal(effectStateAt(report, find('fury', 'assumption'), at).count, 1);
  }

  for (const recipient of ['self', 'ally:1', 'companion:clone:1']) {
    const might = find('might', 'simulated', recipient);
    assert.equal(effectStateAt(report, might, 0).count, 0);
    assert.equal(effectStateAt(report, might, 2).count, 3);
    assert.equal(effectStateAt(report, might, 3).count, 0);
  }

  assert.equal(effectStateAt(report, find('fury', 'simulated'), 4).count, 1);
  assert.equal(effectStateAt(report, find('fury', 'simulated'), 5).count, 0);
  assert.equal(effectStateAt(report, find('fury', 'simulated', 'ally:1'), 3).count, 0);
});

// A native recipient can consume independently while the same kind's other recipients remain generic.
test('scoped recording retains native consumption, source changes, and recipient ownership', () => {
  const state = runtime();
  state.effectRecorder = new EffectRecorder();
  grant(state, 'charges', 0, 5, 10);
  let charges = 2;
  let native = true;
  let source = { type: 'buff', at: 0, eventOrder: 1 };
  const profession = {
    buffPolicies: () => [{ kind: 'charges', maximumStacks: 5 }],
    observeEffects: () =>
      native ? [timedEffectState('charges', [{ stacks: charges, expiresAt: 10 }], 5, { source })] : []
  };
  captureRuntimeEffects(state, profession);
  state.time = 1;
  source = { ...source, at: 1, eventOrder: 2 };
  captureRuntimeEffects(state, profession);
  state.time = 2;
  charges = 0;
  captureRuntimeEffects(state, profession);
  state.time = 3;
  native = false;
  captureRuntimeEffects(state, profession);
  const report = state.effectRecorder.finish(4);
  const self = report.tracks.find((track) => track.recipient === 'self');
  const ally = report.tracks.find((track) => track.recipient === 'ally:1');
  assert.deepEqual(
    [0, 1, 2, 3].map((at) => effectStateAt(report, self, at).count),
    [2, 2, 0, 5]
  );
  assert.equal(effectStateAt(report, self, 0).source.eventOrder, 1);
  assert.equal(effectStateAt(report, self, 1).source.eventOrder, 2);
  assert.equal(effectStateAt(report, ally, 2).count, 5);
});

test('an empty profession-owned scope never revives its generic grant receipts', () => {
  const state = runtime();
  state.effectRecorder = new EffectRecorder();
  grant(state, 'charges', 0, 5, 10);
  let active = true;
  const profession = {
    buffPolicies: () => [{ kind: 'charges', owner: 'profession' }],
    observeEffects: () => (active ? [timedEffectState('charges', [{ stacks: 1, expiresAt: 10 }])] : [])
  };
  captureRuntimeEffects(state, profession);
  state.time = 1;
  active = false;
  captureRuntimeEffects(state, profession);
  state.time = 2;
  captureRuntimeEffects(state, profession);
  const report = state.effectRecorder.finish(3);
  assert.equal(report.tracks.length, 1);
  assert.equal(effectStateAt(report, report.tracks[0], 0).count, 1);
  assert.equal(effectStateAt(report, report.tracks[0], 1).count, 0);
});

// Revisions cover removal; live windows use natural expiry even when presentation fields are clipped.
test('condition observations retain exact windows across revisions and time boundaries', () => {
  const state = runtime();
  const condition = {
    stacks: [
      { at: 0, naturalExpiresAt: 8, expiresAt: 1, stacks: 2 },
      { at: 4, naturalExpiresAt: 10, stacks: 3 }
    ]
  };
  state.conditionState.set('Bleeding', condition);
  const read = () => observeRuntimeEffects(state, {}).find((effect) => effect.kind === 'Bleeding');
  assert.equal(effectStateValue(read(), 0).count, 2);
  state.time = 1;
  assert.equal(effectStateValue(read(), 1).count, 2);
  condition.stacks[0].removedAt = 3;
  reviseEffectState(condition);
  assert.equal(effectStateValue(read(), 1).expiresAt, 3);
  state.time = 3;
  assert.equal(effectStateValue(read(), 3).count, 0);
  state.time = 4;
  assert.equal(effectStateValue(read(), 4).count, 3);
  state.time = 0;
  assert.equal(effectStateValue(read(), 0).count, 2);
});

test('distinct recorder owners cannot silently take over the same effect identity', () => {
  const recorder = new EffectRecorder();
  const state = timedEffectState('charges', [{ stacks: 1, expiresAt: 5 }]);
  recorder.capture(0, [state], 'first');
  assert.throws(() => recorder.capture(1, [state], 'second'), /already belongs to first/);
});
