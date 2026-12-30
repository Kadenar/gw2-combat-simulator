import test from 'node:test';

import { runGw2Runtime } from '#gw2/platform/simulation/runtime.js';

import { assertManifestRegressions } from './preset-benchmark.js';

// Every Ranger rotation must run without skipping unavailable skills.
test('Ranger presets load without warnings and stay within 1% DPS', () =>
  assertManifestRegressions('ranger', (adapter, rotation, config) =>
    runGw2Runtime({ profession: adapter.profession.runtimeFor(config), rotation, config })
  ));
