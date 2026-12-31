# Plan for `@kadenar/gw2-simulator`

Let a Discord bot score a **Build + rotation** attachment and an alternate interface draw a timeline from the same file.
Start with all nine professions, the current balance rules and the golem. Keep one combat engine for the site, workers
and npm consumers.

## Proposed first release

The caller passes the parsed [combined JSON export](../../js/games/gw2/app/import-export/files.ts) as `saved`. The
package loads only the selected profession and runs locally without fetching game data. A build template chat code alone
lacks equipment and rotation commands.

```js
import { simulate } from '@kadenar/gw2-simulator';

// A bot can return the score and flag any commands the player should review.
const score = await simulate(saved);
console.log(score.dps, score.totalDamage, score.warnings);

// A dashboard can request the same totals plus data for a timeline and damage table.
const report = await simulate(saved, { output: 'report' });
console.log(report.steps, report.breakdown, report.rotationApm);
```

Use the engine's [score mode](../../js/games/gw2/platform/simulation/simulate.ts) by default. For a report, run detailed
mode once with chart histories off. Return selected [result data](../../js/games/gw2/platform/results/types.ts) as plain
JSON. Keep command indexes, identify time units in field names and omit artwork, internal events and runtime state.
Consumers can render warnings without parsing their text. Include the package version and effective seed so users can
reproduce a run.

Loading is asynchronous. Combat runs synchronously. A bot should cap attachment size and use a bounded worker pool with
a job timeout. A browser can use a Web Worker. Keep Discord, file access and worker management in the caller.

## Implementation order

1. **Prove one round trip.** Start with an Engineer export and a Node caller. Extract the input preparation shared with
   [benchmark comparison](../../js/games/gw2/app/page/benchmarks/comparison/request.ts). Require a known profession, a
   supported build schema and a nonempty rotation. Share the import validators for transition delays and the condition
   tick offset. Preserve explicit zeros and reject invalid settings. Use the existing
   [build codec](../../js/games/gw2/platform/builds/codec.ts), then validate the canonical build. Use
   [strict rotation decoding](../../js/games/gw2/platform/builds/rotation.ts) to catch commands the editor would skip.
   Reject invalid input with a `SimulationInputError` carrying a stable code and command index where known. Preserve
   runtime warnings on successful runs.
2. **Separate combat from presentation.** Split the [registry](../../js/games/gw2/profession-registry.ts) into lazy
   engine loaders and browser registration. Move presentation factories out of the
   [profession compiler](../../js/games/gw2/platform/profession-definition/profession.ts) and profession modules.
   Resolve local icons in the site. Keep catalog identity and validation intact. Separate current balance resolution
   from [patch authoring](../../js/games/gw2/integrations/patches/authoring/profession.ts). Repeat the Engineer path for
   the other eight professions.
3. **Move the shared implementation once.** Make `packages/simulator` an ESM workspace. Move the kernel, combat
   platform, headless profession code and [build context](../../js/games/gw2/build-context/) there. Depend on the
   [build calculator](../../packages/build-calculator/package.json) for equipment and attribute calculations. Use the
   site's [deterministic baseline](../../js/games/gw2/app/simulation/analysis-request-snapshot.ts), saved seed and
   rotation observation window. Export only the public entry point. Use workspace imports for the site's advanced
   controls. Switch benchmark comparison to the shared input preparation first, keeping its ally overrides and damage
   curve. Update the remaining workers, scripts, import rules, architecture checks and build order.
4. **Test the installed package.** Generate declarations for the explicitly typed public entry point. Keep repository
   aliases out of public types and resolve internal imports inside the package. Pin the calculator version so a
   reinstall uses the same balance data. Install both `npm pack` tarballs in a clean project outside the workspace. Run
   a Node example, type-check a TypeScript consumer and bundle a browser worker. Verify a single profession loads
   without the site, artwork or other profession implementations.

## Release checks

- Use small synthetic runs to check deterministic replay, input isolation, invalid input errors, warning locations,
  score and report agreement, and JSON round trips. Verify saved timing settings survive import.
- Run the [preset checks](../../tests/games/gw2/app/benchmarks/preset-benchmark.js) across all professions. Keep the 1%
  total DPS tolerance and existing warning checks. Run the site's build, type checks and relevant worker and loading
  tests after switching consumers.
- Decide what third parties may host and redistribute before publishing either package. Review the
  [repository license](../../LICENSE.md) and calculator's `UNLICENSED` setting. Keep publication separate from
  extraction.

## After the first release

For a rotation editor, add read-only profession and skill discovery, then a query for available actions, cooldowns and
resources at a cursor position. Reuse the [planning state](ROTATION_STATE_SNAPSHOT.md). Defer boss scenarios, log
imports, patch editing and optimization until a consumer needs them.
