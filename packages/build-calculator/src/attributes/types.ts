/** Combat attributes: configured stats, their resolved form, and the static per-weapon-set view stat queries start from. */

export interface Gw2Stats {
  readonly power?: number;
  readonly precision?: number;
  readonly toughness?: number;
  readonly vitality?: number;
  readonly ferocity?: number;
  readonly conditionDamage?: number;
  readonly expertise?: number;
  readonly concentration?: number;
  readonly healingPower?: number;
  readonly boonDurationBonus?: number;
  /** Flat percentage points added after applying the normal boon-duration cap. */
  readonly uncappedBoonDurationBonus?: number;
  readonly boonDurationBonuses?: Readonly<Record<string, number>>;
  readonly conditionDurationBonus?: number;
  readonly conditionDurationBonuses?: Readonly<Record<string, number>>;
  readonly criticalChanceBonus?: number;
  readonly professionCriticalChanceBonus?: number;
}

/** A mutable working copy of combat attributes, as profession modifier rules build them. */
export type Gw2MutableStats = { -readonly [Key in keyof Gw2Stats]: Gw2Stats[Key] };

/** Keys whose resolved values support numeric attribute adjustments. */
export type Gw2NumericStatKey = {
  [Key in keyof Gw2ResolvedStats]-?: Gw2ResolvedStats[Key] extends number ? Key : never;
}[keyof Gw2ResolvedStats];

export interface Gw2ResolvedStats {
  readonly uncappedBoonDurationBonus?: number;
  readonly criticalChanceBonus?: number;
  readonly professionCriticalChanceBonus?: number;
  readonly power: number;
  readonly precision: number;
  readonly toughness: number;
  readonly vitality: number;
  readonly ferocity: number;
  readonly conditionDamage: number;
  readonly expertise: number;
  readonly concentration: number;
  readonly healingPower: number;
  readonly boonDurationBonus: number;
  readonly boonDurationBonuses: Readonly<Record<string, number>>;
  readonly conditionDurationBonus: number;
  readonly conditionDurationBonuses: Readonly<Record<string, number>>;
}

/** Attribute seeds, contributions, breakdowns, and calculation contracts shared by builds, previews, and the runtime. */

export type Gw2NumericAttributes = Record<string, number>;

type Gw2AttributeEffectRounding = 'none' | 'round' | 'floor';

/** Equipment conversions travel with their immutable source pool, never as a second utility selection. */
export interface Gw2SeedAttributeConversion {
  readonly source: 'food' | 'utility' | 'reinforcedArmor';
  readonly from: string;
  readonly to: string;
  readonly multiplier: number;
  readonly rounding: Gw2AttributeEffectRounding;
}

export interface Gw2AttributeConversionInputs {
  readonly conversionPool: Readonly<Gw2NumericAttributes>;
  readonly conversions: readonly Gw2SeedAttributeConversion[];
}

/** Unprocessed, serializable equipment sources; profession effects never enter these immutable seeds. */
export interface Gw2AttributeSeed extends Gw2AttributeConversionInputs {
  readonly commonTotals: Readonly<Gw2Stats>;
  readonly sources: Readonly<Gw2AttributeMap>;
}

export interface Gw2AttributeInputs {
  readonly weaponSets: readonly [Gw2AttributeSeed, Gw2AttributeSeed];
}

/** Controls whether an effect contributes to build totals and eligible conversion inputs. */
interface Gw2AttributeEffectBase {
  readonly enabled?: boolean;
}

interface Gw2FlatAttributeEffect extends Gw2AttributeEffectBase {
  readonly kind: 'flat';
  /** Identifies the equipped skill so contribution analysis can discover attribute-granting skills. */
  readonly passiveSkillId?: string | number;
  readonly to: string;
  readonly amount: number;
  /**
   * Include this flat bonus in the source pool for conversions with `input: 'eligible'`.
   * 'all' also feeds utility consumables and Reinforced Armor; 'profession-only' preserves explicit trait conversions
   * such as Furious Demise into Target the Weak without admitting that bonus to utilities.
   * 'none' contributes to final attributes only.
   */
  readonly feedsConversions: 'all' | 'profession-only' | 'none';
}

interface Gw2ConversionAttributeEffect extends Gw2AttributeEffectBase {
  readonly kind: 'conversion';
  readonly from: string;
  readonly to: string;
  readonly multiplier: number;
  /**
   * Conversions with the same source, destination, and rounding policy combine before rounding.
   * `none` retains fractions, `floor` rounds down, and `round` uses the nearest integer
   * (Math.round, with ties toward positive infinity). For 15.75, results are 15.75, 15, and 16.
   */
  readonly rounding: Gw2AttributeEffectRounding;
  /**
   * Choose the source attribute pool: `common` uses the shared pool before profession and
   * trait attribute effects; `eligible` also includes flat bonuses with `feedsConversions: 'all'`
   * or `feedsConversions: 'profession-only'`.
   * Neither pool includes conversion results, so conversions cannot feed one another.
   */
  readonly input: 'common' | 'eligible';
}

export type Gw2AttributeEffect = Gw2FlatAttributeEffect | Gw2ConversionAttributeEffect;

export interface Gw2AttributeBreakdown {
  /** Fractal potion bonuses stay separate from equipment and do not feed further attribute conversions. */
  fractalPotions?: number;
  /** Permanent armor reinforcement is applied after conversions, separately from equipment and trait grants. */
  reinforcedArmor?: number;
  final: number;
  base: number;
  gear: number;
  runes: number;
  food: number;
  utility: number;
  jadeBotCore: number;
  traits: number;
  sigils: number;
  infusions: number;
}

export type Gw2AttributeMap = Record<string, Gw2AttributeBreakdown>;

interface Gw2AttributeCommonContext {
  conversionPool: Gw2NumericAttributes;
  conversions: readonly Gw2SeedAttributeConversion[];
  runeDurations: Gw2NumericAttributes;
  foodDurations: Gw2NumericAttributes;
  sigilDurations: Gw2NumericAttributes;
  sigilCriticalChance: number;
}

export interface Gw2CommonAttributeResult {
  attributes: Gw2AttributeMap;
  commonContext: Gw2AttributeCommonContext;
}

export interface Gw2FinalizedAttributeResult {
  readonly attributeSeed: Gw2AttributeSeed;
  attributes: Gw2AttributeMap;
  activeTraits: unknown;
}

export type Gw2PrimaryAttribute =
  | 'power'
  | 'precision'
  | 'toughness'
  | 'vitality'
  | 'ferocity'
  | 'conditionDamage'
  | 'expertise'
  | 'concentration'
  | 'healingPower';

// Ordered policies describe operands; the shared evaluator owns their application boundary.
export type Gw2AttributeTransform =
  | {
      readonly kind: 'convert-current';
      readonly from: Gw2PrimaryAttribute;
      readonly to: Gw2PrimaryAttribute;
      readonly multiplier: number;
    }
  | { readonly kind: 'project'; readonly attributes: Gw2Stats; readonly replace: boolean };

export interface Gw2FinalConditionAttribute {
  readonly condition: string;
  readonly powerMultiplier: number;
}

export interface Gw2AttributeContributions {
  /** Might adjustments run with baseline Might, outside equipment and conversion pools. */
  readonly mightPerStack?: { readonly power?: number; readonly conditionDamage?: number };
  readonly uncappedBoonDuration?: number;
  readonly transforms?: readonly Gw2AttributeTransform[];
  readonly finalCondition?: Gw2FinalConditionAttribute;
  readonly attributeEffects?: readonly Gw2AttributeEffect[];
  readonly traitDurations?: Readonly<Gw2NumericAttributes>;
  readonly traitCriticalChance?: number;
}
