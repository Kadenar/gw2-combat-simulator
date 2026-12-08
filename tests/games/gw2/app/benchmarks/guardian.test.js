import test from 'node:test';

import { runGw2Runtime } from '#gw2/platform/simulation/runtime.js';

import { assertManifestRegressions } from './preset-benchmark.js';

// The preserved condition Firebrand rotation has expected mantra warnings after the December 8 page-refund fix.
const pendingWarnings = new Map([
  [
    'data/gw2/builds/guardian/b-condi-firebrand.json',
    new Set([
      'Rejuvenating Respite: Rejuvenating Respite is not the currently prepared charge.',
      'Flame Surge: Flame Surge is not the currently prepared charge.'
    ])
  ]
]);

test('Guardian presets retain scoped pending warnings and stay within 1% DPS', (t) =>
  assertManifestRegressions(
    'guardian',
    (adapter, rotation, config) =>
      runGw2Runtime({ profession: adapter.profession.runtimeFor(config), config, rotation }),
    { pendingWarnings, diagnostic: (message) => t.diagnostic(message) }
  ));
