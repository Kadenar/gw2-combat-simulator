// Families select compiled runtimes; executable calculation capabilities belong only to those selections.
import assert from 'node:assert/strict';

import { getNativeCatalogAssembly } from '#gw2/platform/profession-definition/assemble-module-catalog.js';
import { GW2_RESOLVER_STAGES } from '#gw2/platform/resolver/reaction-registry.js';
import { simulateGw2 } from '#gw2/platform/simulation/simulate.js';

const EXECUTABLE_FAMILY_KEYS = Object.freeze([
  'calculations',
  'createState',
  'taskHandlers',
  'eventHandlers',
  'eventReactions',
  'initialize',
  'availability'
]);

const UI_LIST_CALLBACKS = Object.freeze(['paletteGroups', 'resourceViews', 'skillBarGroups']);

const CANONICAL_REACTION_STAGES = new Set(GW2_RESOLVER_STAGES);

function sortedIds(entries) {
  return entries.map((entry) => String(entry.id)).sort();
}

function registryKeys(hooks, key) {
  return hooks.flatMap((contribution) => Object.keys(contribution[key] || {})).sort();
}

// Site views share the compiled catalog without becoming dependencies of combat modules.
function presentationFor(module, family) {
  const { catalog, nativeDefinition } = family;
  const presentation = nativeDefinition.modulePresentations[module.id];

  return typeof presentation === 'function' ? presentation(catalog) : presentation || {};
}

function reactionKeys(hooks) {
  // Declarative resolver triggers register the same stages as imperative reactions.
  return [
    ...new Set(
      hooks.flatMap((contribution) => [
        ...Object.keys(contribution.reactions || {}),
        ...(contribution.traitTriggers ?? [])
          .map((rule) => rule.on)
          .filter((stage) => CANONICAL_REACTION_STAGES.has(stage))
      ])
    )
  ].sort();
}

function modifierRules(module) {
  const modifiers = module?.modifiers;

  return modifiers.modifierRules || [];
}

function assertUniqueOwners(modules, select, label) {
  const owners = new Map();

  for (const module of modules) {
    for (const id of select(module)) {
      assert.equal(owners.has(id), false, `${label} ${id} is owned by both ${owners.get(id)} and ${module.id}`);
      owners.set(id, module.id);
    }
  }
}

export function assertProfessionFamilyConformance({ family, core, specializations }) {
  assert.equal(typeof family.resolveProfession, 'function');
  const modules = [core, ...Object.values(specializations)];
  const skillOwners = new Map(
    [...getNativeCatalogAssembly(modules, undefined).fragments].flatMap(([owner, fragment]) =>
      fragment.skills.map((skill) => [skill.id, owner])
    )
  );

  assertUniqueOwners(
    modules,
    (module) => modifierRules(module).map((rule) => String(rule.id)),
    `${family.id} modifier`
  );
  assertUniqueOwners(modules, (module) => Object.keys(module.hooks?.tasks || {}), `${family.id} task handler`);
  assertUniqueOwners(modules, (module) => Object.keys(module.hooks?.eventHandlers || {}), `${family.id} event handler`);
  for (const key of EXECUTABLE_FAMILY_KEYS) {
    assert.equal(Object.hasOwn(family, key), false, `${family.id}.${key}`);
  }

  for (const [name, specialization] of [['Core', null], ...Object.entries(specializations)]) {
    const config = { specialization: name };
    const runtime = family.runtimeFor(config);
    // Family-bound mechanics participate in the same selected registry contract as module-owned callbacks.
    const selectedHooks = [
      family.nativeDefinition.runtimeHooks?.(name) ?? {},
      core.hooks ?? {},
      specialization?.hooks ?? {}
    ];

    assert.equal(family.runtimeFor(config), runtime, `${family.id}/${name}`);
    assert.equal(runtime.id, family.id);
    const state = runtime.createState(config);
    const expectedCoreState = core.state.create(config, {
      attributes: { vitality: 1050 }, // Shared Reinforced Armor is included before resource state is constructed.
      balanceContext: { catalog: family.catalog, modifierRulesById: new Map() }
    });
    const expectedSpecializationState = specialization
      ? specialization.state.create(config, {
          attributes: { vitality: 1050 },
          balanceContext: { catalog: family.catalog, modifierRulesById: new Map() }
        })
      : {};

    // Resource capacities are initialized by the runtime after the raw state factory.
    assert.deepEqual(Object.keys(state).sort(), ['core', 'specialization']);
    assert.deepEqual(state.core, expectedCoreState, `${family.id}/${name} core state`);
    assert.equal(state.specialization.kind, name);
    assert.deepEqual(
      state.specialization.state,
      expectedSpecializationState,
      `${family.id}/${name} specialization state`
    );
    assert.deepEqual(
      sortedIds(runtime.catalog.skills),
      sortedIds(
        family.catalog.skills.filter((skill) => {
          const owner = skillOwners.get(skill.id);

          return owner === 'Core' || owner === name;
        })
      ),
      `${family.id}/${name} skills`
    );
    assert.deepEqual(
      sortedIds(runtime.catalog.traits),
      sortedIds([...(core.data.traits || []), ...(specialization?.data.traits || [])]),
      `${family.id}/${name} traits`
    );
    assert.deepEqual(
      sortedIds(runtime.catalog.specializations),
      sortedIds([...(core.data.traitLines || []), ...(specialization?.data.traitLines || [])]),
      `${family.id}/${name} specializations`
    );
    assert.deepEqual(
      Object.keys(runtime.tasks ?? {}).sort(),
      registryKeys(selectedHooks, 'tasks'),
      `${family.id}/${name} task handlers`
    );
    assert.deepEqual(
      Object.keys(runtime.eventHandlers ?? {}).sort(),
      registryKeys(selectedHooks, 'eventHandlers'),
      `${family.id}/${name} event handlers`
    );
    assert.deepEqual(
      Object.keys(runtime.reactions ?? {}).sort(),
      reactionKeys(selectedHooks),
      `${family.id}/${name} event reactions`
    );
    assert.equal(
      Object.keys(runtime.reactions ?? {}).every((stage) => CANONICAL_REACTION_STAGES.has(stage)),
      true,
      `${family.id}/${name} canonical resolver stages`
    );

    // Capacity previews read the hook-owned endurance policy, as the family presentation does.
    const previewEndurance = family.runtimeFor(config).endurance;
    const context = {
      catalog: family.catalog,
      resources: previewEndurance
        ? { endurance: { maximum: previewEndurance.maximum({ helpers: family.catalog, config }) } }
        : {},
      config,
      build: family.createBuildDefaults(),
      // Conformance callbacks receive the actual public schema, not flattened runtime fields.
      professionState: runtime.projectPlanningState({
        profession: state,
        config,
        catalog: runtime.catalog,
        time: 0,
        activeWeaponSet: 1
      }),
      time: 0
    };
    const activePresentations = [
      presentationFor(core, family),
      ...(specialization ? [presentationFor(specialization, family)] : [])
    ];

    assert.equal(Object.hasOwn(runtime, 'ui'), false, 'runtime does not carry presentation');
    for (const control of activePresentations.flatMap((ui) => ui.assumptionControls || [])) {
      assert.ok(family.ui.assumptionControls.some((candidate) => candidate.id === control.id));
    }

    for (const callback of UI_LIST_CALLBACKS) {
      const expected = activePresentations.flatMap((ui) =>
        typeof ui[callback] === 'function' ? ui[callback](context) : []
      );

      const actual = family.ui[callback](context);

      if (callback === 'paletteGroups') {
        // The application sorts and combines anchored groups; every surviving group still needs an active owner.
        assert.ok(
          actual.every((group) => expected.some((candidate) => candidate.id === group.id)),
          `${family.id}/${name} palette owners`
        );
      } else {
        const byIdentity = (left, right) => String(left?.id ?? left).localeCompare(String(right?.id ?? right));
        assert.deepEqual(
          [...actual].sort(byIdentity),
          [...expected].sort(byIdentity),
          `${family.id}/${name} ui.${callback}`
        );
      }
    }

    // A projection must reflect its registered hook initializer, including native resource policies.
    const projected = simulateGw2({ profession: family, rotation: [], config }).planningState.profession;

    assert.ok(projected && typeof projected === 'object');
    assert.equal(Object.hasOwn(projected, 'core'), false);
    assert.equal(Object.hasOwn(projected, 'specialization'), false);
    assert.doesNotThrow(() => JSON.stringify(projected));
  }

  assert.throws(
    () => family.resolveProfession({ specialization: '__missing__' }),
    /Unknown .* elite specialization "__missing__"/
  );
}
