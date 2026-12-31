# @kadenar/gw2-simulator

Run a **Build + rotation** JSON export against the golem with the package's current balance rules. The ESM entry loads
the selected profession on demand. All nine professions run offline.

From the repository root, run `npm run build:modules`. Save this example as `score.mjs` in the root and run
`node score.mjs export.json`.

```js
import { readFile } from 'node:fs/promises';
import { simulate } from '@kadenar/gw2-simulator';

const saved = JSON.parse(await readFile(process.argv[2], 'utf8'));
const score = await simulate(saved);
console.log(score.dps, score.warnings);
```

For a timeline and damage table, call `await simulate(saved, { output: 'report' })`. A report includes the score. The
simulator migrates supported saves before validation. Invalid choices such as unknown prefixes, missing gear slots or
unknown specializations reject with a `SimulationInputError`. Check its `code` and optional zero-based `rotationIndex`.
Check `warnings` for omitted equipment, repaired sigil or infusion allocations, forced timing boons and unavailable
actions.

For local use in another project, run `npm pack --workspaces` at the repository root. Install the calculator and
simulator tarballs together with `npm install` in that project.

Combat runs synchronously after loading. For bot attachments, limit file size and run jobs in a worker with a timeout.
In a browser, use a Web Worker.
