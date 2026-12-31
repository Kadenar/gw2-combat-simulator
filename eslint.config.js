import js from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import globals from 'globals';
import tseslint from 'typescript-eslint';

import { simulationImplementationPattern as simulationImplementationRegex } from './scripts/lib/architecture-boundaries.mjs';

const packageAliasPattern = {
  regex: '^\\.',
  message: 'Use the package alias so TypeScript, Vite, and Node resolve the same module.'
};
// The npm entry can load combat definitions, never the site or its preview and presentation bindings.
const simulatorBoundary = {
  regex: String.raw`^#(?:browser|ui)/|(?:^|/)(?:app|browser|ui|profession-presentation|patches/authoring)(?:/|$)|/professions/(?![^/]+/combat\.js$)`,
  message: 'Use headless combat modules in the simulator package.'
};
const sharedPlatformBoundaryPattern = {
  regex: '^@kadenar/gw2-simulator(?:/|$)|(^|/)professions(/|$)|(^|/)(app|integrations|build-context)(/|$)',
  message: 'Shared platform modules must receive profession contributions rather than import concrete implementations.'
};
const simulationImplementationPattern = {
  regex: simulationImplementationRegex,
  message:
    'Domain owners receive runtime services through contracts; only composition may import simulation implementations.'
};
const aggregateRuntimePattern = {
  regex: '^#gw2/platform/simulation/runtime-state\\.js$',
  message: 'Declarations use domain capabilities rather than the aggregate simulation runtime.'
};
const combatRuntimePattern = {
  regex: '^#gw2/platform/(?:simulation|resolver)/runtime-state\\.js$',
  message: 'Combat primitives declare the capabilities they need rather than depend on aggregate runtime state.'
};
const inputTracePattern = {
  regex: '^#gw2/platform/results/input-trace\\.js$',
  message: 'Skills and execution own input resolution and accepted facts; results only project input traces.'
};
const neutralUiPattern = {
  regex: '^#(?:browser|gw2)/|(?:^|/)games/|platform/gw2',
  message: 'Neutral UI modules must not depend on applications or games.'
};
const sharedShellPattern = {
  regex: '^#gw2/|(?:^|/)games/|platform/gw2',
  message: 'The shared application shell must not depend on GW2 modules.'
};
const professionBoundaryPattern = {
  // Profession owners receive scheduling capabilities; only run composition may construct their implementation.
  regex: `(^|/)(app|integrations)(/|$)|${simulationImplementationPattern.regex}`,
  message: 'Headless profession content must not depend on application, integration, or run construction code.'
};

// Code outside a profession folder may import only its public entry points (docs/architecture/MODULES.md). The
// shared professions/shared/ helpers are not a profession and stay importable.
// Planning identity registries are public data-only entry points, independent of runtime state implementations.
const professionPublicEntryPattern = {
  regex:
    '^#gw2/professions/(?!shared/)[^/]+/(?!(?:(?:core|specializations/[^/]+)/profiles|state-ids)\\.js$)(?:core/|specializations/|family-|energy-cost\\.js$|catalog[./]|state|presentation|modules|definition)',
  message:
    'Import professions through combat.js, profession.js, app/app-definition.js, build/, types.js, data/, state-ids.js, or profiles.js.'
};
const moduleCompositionPattern = {
  regex: '^#gw2/professions/[^/]+/(?:combat|profession|modules|definition)\\.js$|^#gw2/professions/.+/module\\.js$',
  message: 'Module manifests must not import the profession composition root or another module manifest.'
};
const conceptCompositionPattern = {
  regex: 'professions/[^/]+/(?:core|specializations/[^/]+)/module\\.js$',
  message: 'Concept modules must contribute to module.ts without importing the composition root.'
};
const coreSpecializationPattern = {
  regex: '(^|/)specializations(/|$)',
  message: 'Core profession modules must not depend on elite specialization content.'
};

// Flat config replaces overlapping rule arrays, so every boundary includes the shared alias restriction.
function restrictedImports(...patterns) {
  return ['error', { patterns: [packageAliasPattern, ...patterns] }];
}

export default [
  // ESLint owns source syntax coverage and already skips node_modules and .git; exclude generated artifacts and local
  // analysis/tool state.
  { ignores: ['**/dist/**', '.scratch/**', '.tmp/**', '**/.claude/**', '**/.lavish/**'] },

  // JavaScript and TypeScript share statement spacing.
  {
    files: ['**/*.{js,mjs,cjs,ts}'],
    plugins: { '@stylistic': stylistic },
    rules: {
      '@stylistic/padding-line-between-statements': [
        'error',
        // Separate completed blocks, import groups, and documented exports for readability.
        { blankLine: 'always', prev: 'block-like', next: '*' },
        // Separate conditional guards from surrounding statements, including unbraced guards.
        { blankLine: 'always', prev: '*', next: 'if' },
        { blankLine: 'always', prev: 'if', next: '*' },
        { blankLine: 'always', prev: 'import', next: '*' },
        { blankLine: 'any', prev: 'import', next: 'import' },
        { blankLine: 'always', prev: '*', next: 'export' }
      ]
    }
  },

  // Parse all owned JavaScript (including root config, scripts, and tests); TypeScript remains compiler-checked.
  { files: ['**/*.{js,mjs,cjs}'], rules: js.configs.recommended.rules },

  // Declare only the globals provided by each JavaScript file's runtime so no-undef remains useful.
  {
    files: ['playwright.config.js', 'vite.config.js', 'scripts/**/*.{js,mjs,cjs}', 'tests/**/*.{js,mjs,cjs}'],
    languageOptions: { globals: globals.nodeBuiltin }
  },
  {
    files: ['js/browser/page/github-pages-redirect.js', 'tests/browser/**/*.{js,mjs,cjs}'],
    languageOptions: { globals: globals.browser }
  },

  // TypeScript
  {
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    rules: {
      // Reject redundant control flow left behind by removed branches.
      'no-lone-blocks': 'error',
      'no-useless-return': 'error'
    }
  },

  // Typed internals should use their declared values directly; runtime input normalization is reviewed separately.
  {
    files: [
      'js/kernel/**/*.ts',
      'js/games/gw2/platform/**/*.ts',
      'js/games/gw2/professions/**/*.ts',
      'packages/build-calculator/src/**/*.ts',
      'packages/simulator/src/**/*.ts'
    ],
    languageOptions: {
      // Missing dictionary/array entries are possible at runtime; lint must not remove their guards.
      parserOptions: { project: './tsconfig.lint.json', tsconfigRootDir: import.meta.dirname }
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/no-unnecessary-type-conversion': 'error',
      '@typescript-eslint/no-unnecessary-condition': ['error', { allowConstantLoopConditions: true }],
      '@typescript-eslint/no-unnecessary-type-parameters': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      // Retain non-null assertions for owner/catalog invariants; reject only assertions that add no type information.
      '@typescript-eslint/no-unnecessary-type-assertion': 'error',
      '@typescript-eslint/no-unnecessary-type-arguments': 'error',
      '@typescript-eslint/no-redundant-type-constituents': 'error',
      '@typescript-eslint/no-empty-object-type': 'error',
      '@typescript-eslint/no-unnecessary-boolean-literal-compare': 'error',
      '@typescript-eslint/no-unnecessary-template-expression': 'error',
      '@typescript-eslint/no-useless-default-assignment': 'error'
    }
  },

  // Only metadata declaration interfaces need an empty extension for module augmentation.
  {
    files: ['js/games/gw2/**/metadata.ts', 'js/games/gw2/platform/events/events.ts'],
    rules: { '@typescript-eslint/no-empty-object-type': ['error', { allowInterfaces: 'with-single-extends' }] }
  },

  // Validation and normalization must still reject malformed JavaScript/JSON inputs, regardless of their TS types.
  {
    files: [
      'js/kernel/core/simulation-random.ts',
      'js/kernel/execution/observation.ts',
      'js/games/gw2/platform/builds/{codec,assumptions}.ts',
      'packages/build-calculator/src/attributes/calculation.ts',
      'js/games/gw2/platform/combat/modifiers.ts',
      'js/games/gw2/platform/combos/definitions.ts',
      'js/games/gw2/platform/profession-definition/compile-contract.ts',
      'js/games/gw2/platform/skills/{catalog,validation}.ts',
      'js/games/gw2/platform/effects/{validation,action-validation}.ts',
      'js/games/gw2/platform/profession-definition/profession.ts',
      'js/games/gw2/platform/execution/autoattack-chains.ts',
      'js/games/gw2/professions/elementalist/build/build.ts'
    ],
    rules: { '@typescript-eslint/no-unnecessary-condition': 'off' }
  },
  // These entry points normalize untrusted or authored inputs whose runtime values can violate declared types.
  {
    files: [
      'js/kernel/core/simulation-random.ts',
      'js/kernel/events/queue.ts',
      'js/kernel/execution/observation.ts',
      'js/games/gw2/platform/builds/codec.ts',
      'js/games/gw2/platform/builds/assumptions.ts',
      'js/games/gw2/platform/skills/catalog.ts',
      'js/games/gw2/platform/skills/validation.ts',
      'js/games/gw2/platform/effects/validation.ts',
      'js/games/gw2/platform/combat/modifiers.ts'
    ],
    rules: { '@typescript-eslint/no-unnecessary-type-conversion': 'off' }
  },

  // Application and game packages use aliases for consistent TypeScript, Vite, and Node resolution and reach professions
  // only through their public entry points. Kernel and UI packages get both through their stricter boundaries below.
  {
    files: ['js/browser/**/*.{js,mjs,cjs,ts}', 'js/games/gw2/**/*.{js,mjs,cjs,ts}'],
    ignores: ['js/games/gw2/professions/**'],
    rules: { 'no-restricted-imports': restrictedImports(professionPublicEntryPattern) }
  },
  { files: ['js/games/gw2/professions/**/*.{js,mjs,cjs,ts}'], rules: { 'no-restricted-imports': restrictedImports() } },

  // Check literal lazy imports as well as static imports. The package has its own npm scope and uses relative paths.
  {
    files: ['packages/simulator/src/**/*.{ts,js,mjs,cjs}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [simulatorBoundary] }],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression[source.value=/' + simulatorBoundary.regex.replaceAll('/', '\\/') + '/]',
          message: simulatorBoundary.message
        }
      ]
    }
  },

  // Neutral packages cannot acquire application or game dependencies.
  {
    files: ['js/kernel/**/*.{js,mjs,cjs,ts}'],
    rules: {
      'no-restricted-imports': restrictedImports({
        regex: '^@kadenar/gw2-simulator(?:/|$)|^#(?:browser|gw2|ui)/|(?:^|/)(?:browser|app)/|(?:^|/)games/|(?:^|/)ui/',
        message: 'Kernel modules must remain independent of UI, applications, and games.'
      })
    }
  },
  { files: ['js/ui/**/*.{js,mjs,cjs,ts}'], rules: { 'no-restricted-imports': restrictedImports(neutralUiPattern) } },
  {
    files: ['js/ui/rotation/**/*.{js,mjs,cjs,ts}'],
    rules: {
      'no-restricted-imports': restrictedImports(neutralUiPattern, {
        regex: '^#ui/results/',
        message: 'Neutral rotation UI must not depend on result views.'
      })
    }
  },
  {
    files: ['js/browser/shell/**/*.{js,mjs,cjs,ts}', 'js/browser/entry.ts', 'js/browser/bootstrap.ts'],
    rules: { 'no-restricted-imports': restrictedImports(sharedShellPattern) }
  },
  {
    files: ['js/browser/page/**/*.{js,mjs,cjs,ts}'],
    rules: {
      'no-restricted-imports': restrictedImports(sharedShellPattern, {
        regex: '^#ui/|^#browser/(?:game|shell)/',
        message: 'Page integration modules must remain leaves without UI, game-boundary, or shell dependencies.'
      })
    }
  },
  {
    files: ['js/browser/game/contracts.ts'],
    rules: {
      'no-restricted-imports': restrictedImports({
        regex: '^#gw2/|platform/gw2',
        message: 'Shared application declarations must not depend on GW2 modules.'
      })
    }
  },

  // Simulation composes run implementations but, like every shared domain, cannot import concrete professions.
  {
    files: ['js/games/gw2/platform/simulation/**/*.ts'],
    rules: { 'no-restricted-imports': restrictedImports(sharedPlatformBoundaryPattern) }
  },

  // Domain implementations receive services; simulation and isolated measurement are the two run composition owners.
  {
    files: ['js/games/gw2/platform/**/*.ts'],
    ignores: ['js/games/gw2/platform/simulation/**', 'js/games/gw2/platform/skill-damage/**'],
    rules: {
      'no-restricted-imports': restrictedImports(sharedPlatformBoundaryPattern, simulationImplementationPattern)
    }
  },

  // Authoring schemas and profession declarations never acquire the mutable whole-run object, including through types.
  {
    files: ['js/games/gw2/platform/{skills,effects,events,profession-definition}/**/*.ts'],
    rules: {
      'no-restricted-imports': restrictedImports(
        sharedPlatformBoundaryPattern,
        simulationImplementationPattern,
        aggregateRuntimePattern,
        inputTracePattern
      )
    }
  },
  {
    files: ['js/games/gw2/platform/skill-damage/**/*.ts'],
    rules: {
      'no-restricted-imports': restrictedImports(sharedPlatformBoundaryPattern, {
        regex: '^#gw2/platform/profession-presentation/',
        message: 'Damage measurement owns its inputs; presentation consumes calculation contracts.'
      })
    }
  },
  // Combat helpers retain explicit capabilities even when their caller supplies a full runtime.
  {
    files: ['js/games/gw2/platform/combat/**/*.ts'],
    rules: {
      'no-restricted-imports': restrictedImports(
        sharedPlatformBoundaryPattern,
        simulationImplementationPattern,
        combatRuntimePattern
      )
    }
  },
  // History is authoritative gameplay state and cannot require an optional report or output projection.
  {
    files: ['js/games/gw2/platform/combat/history/**/*.ts'],
    rules: {
      'no-restricted-imports': restrictedImports(
        sharedPlatformBoundaryPattern,
        simulationImplementationPattern,
        combatRuntimePattern,
        {
          regex: '^#gw2/platform/results/',
          message: 'Executed gameplay facts must be independent of result collection.'
        }
      )
    }
  },

  // The runtime engine is phase-oriented. Keep implementation details from
  // crossing between execution/scheduling and resolution.
  {
    files: ['js/games/gw2/platform/execution/**/*.ts'],
    rules: {
      'no-restricted-imports': restrictedImports(
        sharedPlatformBoundaryPattern,
        simulationImplementationPattern,
        inputTracePattern,
        {
          regex: '(^|/)(resolution|resolver)(/|$)',
          message: 'Execution modules must communicate with resolution through shared contracts and events.'
        }
      )
    }
  },
  {
    files: ['js/games/gw2/platform/resolver/**/*.ts'],
    rules: {
      'no-restricted-imports': restrictedImports(sharedPlatformBoundaryPattern, simulationImplementationPattern, {
        regex: '(^|/)(execution|scheduler)(/|$)',
        message: 'Resolution modules must consume scheduled events without importing execution internals.'
      })
    }
  },

  // Headless profession content must not load its browser application adapter.
  {
    files: ['js/games/gw2/professions/**/*.ts'],
    ignores: ['js/games/gw2/professions/**/app/**/*.ts'],
    rules: { 'no-restricted-imports': restrictedImports(professionBoundaryPattern) }
  },

  // Core contributes upward and never depends on elite specialization content.
  {
    files: ['js/games/gw2/professions/**/core/**/*.ts'],
    rules: { 'no-restricted-imports': restrictedImports(professionBoundaryPattern, coreSpecializationPattern) }
  },

  // Generated/static profession data contributes upward and cannot reach into behavior owners.
  {
    files: ['js/games/gw2/professions/**/data/**/*.ts'],
    rules: {
      'no-restricted-imports': restrictedImports(
        simulationImplementationPattern,
        {
          regex:
            '^(?!#gw2/professions/[^/]+/(?:core|specializations/[^/]+)/catalog-fields\\.js$).*(?:(?:^|/)(app|core|integrations|specializations)(?:/|$)|/presentation\\.js$)',
          message: 'Profession data must not import behavior, presentation, application, or integration modules.'
        },
        {
          // Erased registry imports derive numeric field types without loading module behavior into generated data.
          regex: '^#gw2/professions/[^/]+/(?:core|specializations/[^/]+)/catalog-fields\\.js$',
          allowTypeImports: true,
          message: 'Profession data may import skill-field registries only as types.'
        }
      )
    }
  },

  // Build-context bindings compose the active preview; native profession content keeps the stricter rule above.
  {
    files: ['js/games/gw2/professions/*/build/context.ts'],
    rules: {
      'no-restricted-imports': restrictedImports(simulationImplementationPattern, {
        regex: '(^|/)app(/|$)|^#gw2/integrations/(?!patches/active-profession\\.js$)',
        message: 'Build-context bindings may compose the active preview, but must not load application code.'
      })
    }
  },

  // Concept-owned simulation behavior may expose presentation data, but it
  // must not depend on browser integration or its composition root.
  {
    files: [
      'js/games/gw2/professions/**/{mechanics,skills,traits,state}.ts',
      'js/games/gw2/professions/**/{mechanics,skills,traits,state}/**/*.ts'
    ],
    rules: { 'no-restricted-imports': restrictedImports(professionBoundaryPattern, conceptCompositionPattern) }
  },

  // Core concept modules retain both ownership restrictions when the broader concept rule overlaps.
  {
    files: [
      'js/games/gw2/professions/**/core/{mechanics,skills,traits,state}.ts',
      'js/games/gw2/professions/**/core/{mechanics,skills,traits,state}/**/*.ts'
    ],
    rules: {
      'no-restricted-imports': restrictedImports(
        professionBoundaryPattern,
        coreSpecializationPattern,
        conceptCompositionPattern
      )
    }
  },

  // module.ts files are manifests: they compose owner files and never import composition roots. The profession
  // layout conformance test enforces that they declare nothing besides the module.
  {
    files: ['js/games/gw2/professions/*/specializations/*/module.ts'],
    rules: { 'no-restricted-imports': restrictedImports(professionBoundaryPattern, moduleCompositionPattern) }
  },
  {
    files: ['js/games/gw2/professions/*/core/module.ts'],
    rules: {
      'no-restricted-imports': restrictedImports(
        professionBoundaryPattern,
        coreSpecializationPattern,
        moduleCompositionPattern
      )
    }
  }
];
