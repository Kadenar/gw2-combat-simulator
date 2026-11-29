import type {
  Gw2Build,
  Gw2BuildSpecialization,
  Gw2CanonicalBuild,
  ProfessionBuildAssumptions
} from '#gw2/platform/builds/types.js';
import type { Gw2WeaponMatcherContext } from '#gw2/platform/equipment/weapons/types.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import type { MechanicCombatContext } from '#gw2/platform/profession-definition/mechanic-context.js';
import type { ProfessionUiCallbackContext } from '#gw2/platform/profession-presentation/types.js';
import type { Gw2SharedProfessionPlanningState } from '#gw2/platform/results/types.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';
import type { NumericSkillFields } from '#gw2/platform/skills/field-specs.js';
import type { CanonicalCatalog, Skill, SkillId } from '#gw2/platform/skills/types.js';
import type { THIEF_CORE_SKILL_FIELDS } from '#gw2/professions/thief/core/catalog-fields.js';
import type { ThiefRuntime } from '#gw2/professions/thief/core/events.js';
import type { ThiefCoreState } from '#gw2/professions/thief/core/state.js';
import { ANTIQUARY_SKILL_FIELDS } from '#gw2/professions/thief/specializations/antiquary/catalog-fields.js';
import type { AntiquaryState } from '#gw2/professions/thief/specializations/antiquary/state.js';
import type { DaredevilState } from '#gw2/professions/thief/specializations/daredevil/state.js';
import { DEADEYE_SKILL_FIELDS } from '#gw2/professions/thief/specializations/deadeye/catalog-fields.js';
import type { DeadeyeState } from '#gw2/professions/thief/specializations/deadeye/state.js';
import { SPECTER_SKILL_FIELDS } from '#gw2/professions/thief/specializations/specter/catalog-fields.js';
import type { SpecterState } from '#gw2/professions/thief/specializations/specter/state.js';

// Module state is declared beside each state factory; re-export it for existing family type importers.
export type ThiefDodge = 'Dodge' | 'Lotus Training' | 'Bounding Dodger' | 'Unhindered Combatant';

export interface ThiefBuild extends Gw2Build {
  specializations?: Gw2BuildSpecialization[];
  selectedSkillIds?: Record<string, SkillId | null>;
  selectedDodge?: ThiefDodge;
}

export interface ThiefCanonicalBuild extends Gw2CanonicalBuild {
  selectedDodge: ThiefDodge;
  initialInitiative: number;
  initialSpinningAxes: number;
  initialPreSteal: number;
  initialShadowForce: number;
}

export interface ThiefConfig extends Gw2Config {
  readonly professionAssumptions?: ProfessionBuildAssumptions;
  readonly selectedDodge?: ThiefDodge;
  readonly initialInitiative?: number;
  readonly initialSpinningAxes?: number;
  readonly initialPreSteal?: number;
  readonly initialShadowForce?: number;
}

export type ThiefArtifactKind = 'offensive' | 'defensive' | 'unstable';

export type ThiefDoubleEdgeOutcome = 'success' | 'backfire';

/** Public consumers receive only the ID/value pairs published by active owners. */
export type ThiefPlanningState = Gw2SharedProfessionPlanningState &
  ReturnType<typeof import('#gw2/professions/thief/core/state.js').projectThiefCorePlanningState> &
  ReturnType<typeof import('#gw2/professions/thief/specializations/antiquary/state.js').projectAntiquaryPlanningState> &
  ReturnType<typeof import('#gw2/professions/thief/specializations/daredevil/state.js').projectDaredevilPlanningState> &
  ReturnType<typeof import('#gw2/professions/thief/specializations/deadeye/state.js').projectDeadeyePlanningState> &
  ReturnType<typeof import('#gw2/professions/thief/specializations/specter/state.js').projectSpecterPlanningState>;

export interface ThiefRuntimeState {
  core: ThiefCoreState;
  specialization:
    | { kind: 'Core'; state: Record<string, never> }
    | { kind: 'Daredevil'; state: DaredevilState }
    | { kind: 'Deadeye'; state: DeadeyeState }
    | { kind: 'Specter'; state: SpecterState }
    | { kind: 'Antiquary'; state: AntiquaryState };
}

/** Actor scheduling references canonical attacks without embedding their payload or recharge. */
export interface ThiefGuildAttackStream {
  readonly skillId: SkillId;
  readonly initialDelay: number;
}

export interface ThiefSummonDefinition {
  readonly name: string;
  readonly displayName?: string;
  readonly variant?: string;
  readonly weapon: string;
  readonly weaponStrengthProfileId: string;
  /** Every actor declares its streams; an empty list explicitly disables its attacks. */
  readonly attacks: readonly ThiefGuildAttackStream[];
}

interface ThiefSummonAttack {
  readonly basePower: number;
  readonly criticalChance: number;
  readonly criticalDamage: number;
  readonly summons: readonly ThiefSummonDefinition[];
}

/** Numeric tuning fields are typed from the modules' skill-field declarations, which also validate and patch them. */
export interface ThiefSkill
  extends
    Skill,
    NumericSkillFields<typeof DEADEYE_SKILL_FIELDS>,
    NumericSkillFields<typeof SPECTER_SKILL_FIELDS>,
    NumericSkillFields<typeof ANTIQUARY_SKILL_FIELDS>,
    NumericSkillFields<typeof THIEF_CORE_SKILL_FIELDS> {
  /** Artifact this skill stocks or spends. */
  readonly artifactKind?: ThiefArtifactKind;
  /** Initiative this skill rolls at acceptance and pays at commitment. */
  readonly doubleEdgeInitiative?: (runtime: ThiefRuntime, outcome: ThiefDoubleEdgeOutcome) => number;
  /** Has a backfire outcome selected in the rotation. */
  readonly backfire?: boolean;
  /** Uses the off-hand weapon's dual-wield opener. */
  readonly dualWieldOpener?: boolean;
  /** Marks attacks eligible for dual-attack traits, including the supported empty-offhand variants. */
  readonly dualWieldAttack?: boolean;
  /** Available only while kneeling. */
  readonly kneelSkill?: boolean;
  /** The skill owns its spend timing and any reward that must see the marked hit's original balance. */
  readonly malicious?:
    | { readonly spend: 'channel-end' }
    | {
        readonly spend: 'impact';
        readonly onMarkedImpact?: (runtime: ThiefRuntime, activationId: string, malice: number) => void;
      };
  readonly movementSkill?: boolean;
  readonly shadowShroudSkill?: boolean;
  /** Marks the two Shadow Shroud bar transitions so replay and live owners can order and select them. */
  readonly shadowShroudTransition?: 'enter' | 'exit';
  /** Spear stealth attack replacing the autoattack. */
  readonly spearStealthAttack?: boolean;
  readonly stealthAttack?: boolean;
  /** Marks a Venomous Volley cast that interrupted the pending axe follow-up. */
  readonly thiefPreservesAxeFollowup?: true;
  /** Steal variant selected by a trait. */
  readonly stealTraitSkill?: boolean;
  /** How Specter Steal variants share their recharge. */
  readonly stealRechargeMode?: 'multiplicative' | 'additive';
  /** Attack performed by the summoned thieves. */
  readonly summonAttack?: ThiefSummonAttack;
}

export type ThiefSimulationEvent = SimulationEvent & {
  readonly deadeyeMaliceSnapshot?: number;
};

export type ThiefResolverEvent = Gw2ResolverEvent & {
  readonly application?: ThiefResolverEvent;
  readonly deadeyeMaliceSnapshot?: number;
};

export type ThiefResolverContext = MechanicCombatContext & {
  config: ThiefConfig;
  profession: ThiefRuntimeState;
  readonly state?: { readonly profession: ThiefRuntimeState };
};

export interface ThiefUiContext extends Omit<ProfessionUiCallbackContext<Partial<ThiefPlanningState>>, 'build'> {
  readonly config?: ThiefConfig;
  readonly build?: ThiefBuild | null;
  readonly initialInitiative?: number;
  readonly initialShadowForce?: number;
}

export interface ThiefWeaponMatcherContext extends Gw2WeaponMatcherContext {
  readonly catalog?: CanonicalCatalog<ThiefSkill> | null;
  readonly config?: ThiefConfig;
}
