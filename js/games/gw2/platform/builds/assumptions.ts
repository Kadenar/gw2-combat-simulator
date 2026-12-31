import { DEFAULT_FRACTAL_BUFFS, validateFractalBuffs } from '@kadenar/gw2-build-calculator/attributes';

import { normalizeProcRateOverrides } from '#gw2/platform/builds/proc-rates.js';
import type {
  ProfessionAssumptionControl,
  ProfessionAssumptionControlInput,
  ProfessionAssumptionOption
} from '#gw2/platform/builds/types.js';
import { conditionStackLimit } from '#gw2/platform/combat/state/targets.js';
import { boundedNumber, clamp } from '#kernel/core/numeric.js';
import { isRecord } from '#kernel/core/objects.js';

const COMMON_BOOLEAN_ASSUMPTION_DEFAULTS: Readonly<Record<string, boolean>> = Object.freeze({
  fury: false,
  quickness: false,
  alacrity: false,
  protection: false,
  resolution: false,
  regeneration: false,
  swiftness: false,
  vigor: false,
  aegis: false,
  sharePlayerBoonsWithSummons: true,
  targetDefiant: true,
  targetMoving: false
});

/** Largest value the settings panel offers for each shared number. Every one starts at zero. */
const COMMON_NUMBER_ASSUMPTION_MAXIMUMS: Readonly<Record<string, number>> = Object.freeze({
  might: 25,
  alliedPlayerCount: 4,
  targetSkillActivationsPerSecond: 10
});

/** Damaging conditions have no stack limit. Other conditions stop where combat stops counting them. */
function targetConditionMaximum(name: string): number {
  return conditionStackLimit(name) ?? Infinity;
}

/**
 * Standard target assumptions; player health is always 100% and is not configurable.
 */
export const STANDARD_POSITION_ASSUMPTION_CONTROLS: ReadonlyArray<ProfessionAssumptionControl> = Object.freeze([
  Object.freeze({ key: 'targetDefiant', label: 'Defiant target', type: 'boolean', defaultValue: true })
]);

/** Standard target-size choice for professions whose packet counts depend on the target hitbox. */
export const STANDARD_HITBOX_SIZE_ASSUMPTION_CONTROL = Object.freeze({
  key: 'hitboxSize',
  label: 'Target hitbox',
  type: 'select',
  defaultValue: 'small',
  options: [
    { value: 'large', label: 'Large' },
    { value: 'small', label: 'Small' }
  ],
  section: 'target'
});

function normalizedSpecializations(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;

  return Object.freeze([...new Set(value.map(String))]);
}

function normalizedControl(control: ProfessionAssumptionControlInput): ProfessionAssumptionControl {
  const type = control?.type === 'select' ? 'select' : control?.type === 'number' ? 'number' : 'boolean';
  const key = String(control?.key || '').trim();

  if (!/^[a-z][a-zA-Z0-9]*$/.test(key)) {
    throw new TypeError('Assumption controls require stable camelCase keys.');
  }

  const common = {
    key,
    label: String(control.label || key),
    defaultValue: control.defaultValue,
    ...(control.section ? { section: String(control.section) } : {}),
    ...(normalizedSpecializations(control.specializations)
      ? { specializations: normalizedSpecializations(control.specializations) }
      : {})
  };

  if (type === 'number') {
    return Object.freeze({
      ...common,
      type,
      minimum: Number.isFinite(Number(control.minimum)) ? Number(control.minimum) : Number.NEGATIVE_INFINITY,
      maximum: Number.isFinite(Number(control.maximum)) ? Number(control.maximum) : Number.POSITIVE_INFINITY,
      step: Number(control.step || 1)
    });
  }

  if (type === 'select') {
    const sourceOptions: unknown[] = Array.isArray(control.options) ? control.options : [];
    const options: ProfessionAssumptionOption[] = sourceOptions.map((option) => {
      if (!option || typeof option !== 'object' || Array.isArray(option)) {
        return { value: String(option), label: String(option) };
      }

      const source = option as Record<string, unknown>;
      return {
        value: String(source.value),
        label: String(source.label || source.value),
        ...(Number.isFinite(Number(source.skillId)) ? { skillId: Number(source.skillId) } : {}),
        ...(source.icon ? { icon: String(source.icon) } : {})
      };
    });

    if (!options.length) {
      throw new TypeError(`Assumption control ${key} needs select options.`);
    }

    return Object.freeze({ ...common, type, options });
  }

  return Object.freeze({ ...common, type });
}

/**
 * Creates an immutable, validated set of profession assumption controls.
 */
export function createProfessionAssumptionControls(
  controls: ReadonlyArray<ProfessionAssumptionControlInput> = []
): ReadonlyArray<ProfessionAssumptionControl> {
  const normalized = controls.map(normalizedControl);

  if (new Set(normalized.map((control) => control.key)).size !== normalized.length) {
    throw new TypeError('Assumption control keys must be unique.');
  }

  return Object.freeze(normalized);
}

export function assumptionControlsForSpecialization(
  controls: ReadonlyArray<ProfessionAssumptionControl> = [],
  specialization = 'Core'
): ProfessionAssumptionControl[] {
  return controls.filter(
    (control) => !control.specializations?.length || control.specializations.includes(String(specialization))
  );
}

/** Repairs malformed shared settings so truthiness or NaN cannot change a loaded build's combat inputs. */
export function normalizeCommonAssumptions(
  assumptions: Record<string, unknown> = {},
  defaults: Record<string, unknown> = {}
): Record<string, unknown> {
  const result = { ...assumptions };
  // Each loaded build owns its fractal settings; omitted settings use the disabled default.
  const fractal = Object.hasOwn(assumptions, 'fractal') ? assumptions.fractal : defaults.fractal;
  validateFractalBuffs(fractal);
  result.fractal = { ...(fractal ?? DEFAULT_FRACTAL_BUFFS) };

  // Clone saved overrides so independently loaded builds never share mutable proc settings.
  if (Object.hasOwn(assumptions, 'procRateOverrides')) {
    result.procRateOverrides = normalizeProcRateOverrides(assumptions.procRateOverrides);
  }

  for (const [key, fallback] of Object.entries(COMMON_BOOLEAN_ASSUMPTION_DEFAULTS)) {
    const hasSavedValue = Object.hasOwn(assumptions, key);

    if (!hasSavedValue && !Object.hasOwn(defaults, key)) continue;

    const value = hasSavedValue ? assumptions[key] : defaults[key];
    result[key] = typeof value === 'boolean' ? value : typeof defaults[key] === 'boolean' ? defaults[key] : fallback;
  }

  for (const [key, maximum] of Object.entries(COMMON_NUMBER_ASSUMPTION_MAXIMUMS)) {
    if (Object.hasOwn(assumptions, key))
      result[key] = boundedNumber(assumptions[key], Number(defaults[key] ?? 0), 0, maximum);
  }

  if (isRecord(assumptions.targetConditions)) {
    result.targetConditions = Object.fromEntries(
      Object.entries(assumptions.targetConditions).map(([name, value]) => [
        name,
        typeof value === 'boolean' ? value : boundedNumber(value, 0, 0, targetConditionMaximum(name))
      ])
    );
  }

  if (Object.hasOwn(assumptions, 'timeOfDay')) result.timeOfDay = assumptions.timeOfDay === 'night' ? 'night' : 'day';

  return result;
}

/** Reports shared settings that runtime configuration would replace or clamp. */
export function validateCommonAssumptions(assumptions: unknown): string[] {
  if (!assumptions || typeof assumptions !== 'object' || Array.isArray(assumptions)) {
    return ['assumptions must be an object.'];
  }

  const errors: string[] = [];

  try {
    validateFractalBuffs((assumptions as Record<string, unknown>).fractal);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }

  try {
    normalizeProcRateOverrides((assumptions as Record<string, unknown>).procRateOverrides);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }

  for (const key of Object.keys(COMMON_BOOLEAN_ASSUMPTION_DEFAULTS)) {
    if (Object.hasOwn(assumptions, key) && typeof (assumptions as Record<string, unknown>)[key] !== 'boolean') {
      errors.push(`assumptions.${key} must be boolean.`);
    }
  }

  const saved = assumptions as Record<string, unknown>;
  const inRange = (value: unknown, maximum: number) => typeof value === 'number' && value >= 0 && value <= maximum;
  for (const [key, maximum] of Object.entries(COMMON_NUMBER_ASSUMPTION_MAXIMUMS)) {
    if (Object.hasOwn(saved, key) && !inRange(saved[key], maximum))
      errors.push(`assumptions.${key} must be a number between 0 and ${maximum}.`);
  }

  if (Object.hasOwn(saved, 'targetConditions') && !isRecord(saved.targetConditions))
    errors.push('assumptions.targetConditions must be an object.');

  for (const [name, value] of Object.entries(isRecord(saved.targetConditions) ? saved.targetConditions : {})) {
    if (typeof value !== 'boolean' && !inRange(value, targetConditionMaximum(name)))
      errors.push(`assumptions.targetConditions.${name} must be boolean or a supported stack count.`);
  }

  if (Object.hasOwn(saved, 'timeOfDay') && saved.timeOfDay !== 'day' && saved.timeOfDay !== 'night')
    errors.push('assumptions.timeOfDay must be day or night.');

  return errors;
}

export function normalizeProfessionAssumptions(
  assumptions: Record<string, unknown> = {},
  controls: ReadonlyArray<ProfessionAssumptionControl> = []
): Record<string, unknown> {
  const result = { ...assumptions };
  // Drop legacy health inputs so saved builds cannot imply support for low-health scenarios.
  delete result.playerHealthPercent;
  delete result.playerHealthFraction;
  // Targets are always nearby; discard obsolete range settings instead of preserving a nonfunctional control.
  delete result.targetDistance;
  for (const control of controls) {
    const value = assumptions[control.key] ?? control.defaultValue;

    if (control.type === 'boolean') {
      result[control.key] =
        typeof assumptions[control.key] === 'boolean'
          ? assumptions[control.key]
          : typeof control.defaultValue === 'boolean'
            ? control.defaultValue
            : false;
    } else if (control.type === 'number') {
      const number = Number(value);
      const finite = Number.isFinite(number) ? number : Number(control.defaultValue || 0);
      result[control.key] = clamp(finite, control.minimum, control.maximum);
    } else {
      const candidate = String(value);
      result[control.key] = control.options.some((option) => option.value === candidate)
        ? candidate
        : String(control.defaultValue ?? control.options[0].value);
    }
  }

  return result;
}

export function validateProfessionAssumptions(
  assumptions: Record<string, unknown> | null | undefined,
  controls: ReadonlyArray<ProfessionAssumptionControl> = []
): string[] {
  const errors: string[] = [];
  for (const control of controls) {
    const value = assumptions?.[control.key];

    if (control.type === 'boolean' && typeof value !== 'boolean') {
      errors.push(`assumptions.${control.key} must be boolean.`);
    } else if (
      control.type === 'number' &&
      (!Number.isFinite(Number(value)) || Number(value) < control.minimum || Number(value) > control.maximum)
    ) {
      errors.push(`assumptions.${control.key} must be between ${control.minimum} and ${control.maximum}.`);
    } else if (control.type === 'select' && !control.options.some((option) => option.value === String(value))) {
      errors.push(`assumptions.${control.key} must be a legal choice.`);
    }
  }

  return errors;
}
