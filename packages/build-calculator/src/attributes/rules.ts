/** Attribute rules read build choices and sampled state. Callers own timing and effect lifetimes. */
import { ATTRIBUTE_KEYS, ATTRIBUTE_NAMES } from './inputs.js';
import type { Gw2AttributeContributions, Gw2AttributeEffect } from './types.js';

export interface AttributeFacts {
  readonly weapons?: readonly (string | undefined)[];
  readonly fury?: boolean;
  readonly quickness?: boolean;
  readonly alacrity?: boolean;
  readonly regeneration?: boolean;
  readonly might?: number;
  readonly attunement?: string;
  readonly secondaryAttunement?: string;
  readonly evokerElement?: string;
  readonly merged?: boolean;
  readonly revealed?: boolean;
  readonly berserk?: boolean;
  readonly shroud?: boolean;
  readonly shadeActive?: boolean;
  readonly selectedLegends?: readonly string[];
  readonly enhancedBonds?: boolean;
  readonly yearningEmpowerment?: boolean;
  readonly illusion?: boolean;
  readonly excludedActor?: boolean;
  readonly fulgor?: boolean;
  readonly petFamily?: string;
  readonly wieldingSword?: boolean;
}

type Flat = Extract<Gw2AttributeEffect, { kind: 'flat' }>;
type Conversion = Extract<Gw2AttributeEffect, { kind: 'conversion' }>;

export type TraitAttributeDeclaration =
  | (Omit<Flat, 'amount' | 'enabled'> & { readonly group?: string })
  | (Omit<Conversion, 'multiplier' | 'enabled'> & { readonly field: string });
type Profile = Readonly<Record<string, unknown>>;

export interface AttributeRule {
  readonly id: number | string;
  readonly balance: Profile;
  readonly declarations?: readonly TraitAttributeDeclaration[];
  readonly calculate: (facts: AttributeFacts, patch?: Profile) => Gw2AttributeContributions;
}

// A patch must supply all the same numeric inputs as the live rule. Validate a profile once per rule.
function validateProfile(base: Profile, patch: Profile, id: number | string, path = '') {
  for (const [key, source] of Object.entries(base)) {
    const value = patch[key];

    if (typeof source === 'object' && source !== null) {
      if (typeof value !== 'object' || value === null || Array.isArray(value))
        throw new TypeError(`Invalid attribute owner=${id} field=${path}${key}`);

      validateProfile(source as Profile, value as Profile, id, path + key + '.');
    } else if (!Number.isFinite(value)) throw new TypeError(`Invalid attribute profile=${id} field=${path}${key}`);
  }
}

export function attributeRule<const Id extends number | string, B extends Profile>(
  id: Id,
  balance: B,
  resolve: (profile: B, facts: AttributeFacts) => Gw2AttributeContributions
) {
  const checked = new WeakSet();
  return {
    id,
    balance,
    calculate(facts: AttributeFacts, patch?: Profile) {
      if (!patch) return resolve(balance, facts);

      if (!checked.has(patch)) {
        validateProfile(balance, patch, id);
        checked.add(patch);
      }

      return resolve(patch as B, facts);
    }
  };
}

export function flat(
  to: string,
  amount: number,
  feedsConversions: Flat['feedsConversions'] = 'none',
  enabled = true
): Flat {
  return { kind: 'flat', to, amount, feedsConversions, enabled };
}

export function conversion(
  from: string,
  to: string,
  multiplier: number,
  input: Conversion['input'] = 'eligible',
  rounding: Conversion['rounding'] = 'round'
): Conversion {
  return { kind: 'conversion', from, to, multiplier, input, rounding };
}

export function effects(...attributeEffects: Gw2AttributeEffect[]): Gw2AttributeContributions {
  return { attributeEffects };
}

export function grants(
  bonuses: Readonly<Record<string, number>>,
  feeds: Flat['feedsConversions'] = 'none',
  enabled = true
): Gw2AttributeContributions {
  return effects(
    ...Object.entries(bonuses).map(([key, value]) =>
      flat(ATTRIBUTE_NAMES[key as keyof typeof ATTRIBUTE_NAMES], value, feeds, enabled)
    )
  );
}

export function duration(name: string, percent: number): Gw2AttributeContributions {
  return { traitDurations: { [name + ' Duration']: percent } };
}

/** Both callers resolve each field against the selected balance profile before applying conversions. */
export function declaredEffects(
  profile: Profile,
  id: number | string,
  declarations: readonly TraitAttributeDeclaration[]
): Gw2AttributeContributions {
  return effects(
    ...declarations.map((declaration) => {
      if (declaration.kind === 'flat') {
        const { group = 'attributeBonuses', ...effect } = declaration;
        const key = ATTRIBUTE_KEYS[effect.to as keyof typeof ATTRIBUTE_KEYS];
        const amount = (profile[group] as Profile | undefined)?.[key];

        if (typeof amount !== 'number' || !Number.isFinite(amount))
          throw new TypeError(`Invalid attribute owner=${id} field=${group}.${key}`);

        return { ...effect, amount };
      }

      const { field, ...effect } = declaration;
      const multiplier = profile[field];

      if (typeof multiplier !== 'number' || !Number.isFinite(multiplier))
        throw new TypeError(`Invalid conversion profile=${id} field=${field}`);

      return { ...effect, multiplier };
    })
  );
}

export function constantRule<const Id extends number | string, B extends Profile>(
  id: Id,
  balance: B,
  declarations: readonly TraitAttributeDeclaration[]
) {
  return { ...attributeRule(id, balance, (profile) => declaredEffects(profile, id, declarations)), declarations };
}
