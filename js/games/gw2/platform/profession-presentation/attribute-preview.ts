import type { Gw2CanonicalBuild } from '#gw2/platform/builds/types.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';
import type { CanonicalCatalog, SkillId } from '#gw2/platform/skills/types.js';

export type AttributePreviewValues = Record<string, number | string>;

/** The isolated panels a preview control can drive; each panel keeps its own values. */
export type PreviewControlScope = 'attributes' | 'damage';

/** Controls describe isolated preview inputs; private runtime fields are prepared by their profession owner. */
export interface PreviewControl {
  key: string;
  label: string;
  group: string;
  description: string;
  kind: 'boon' | 'buff' | 'condition' | 'conditionCount' | 'queryTrait' | 'passive' | 'special';
  field?: string;
  /** Canonical identity for isolated passive toggles; labels remain display text. */
  skillId?: SkillId;
  /** Lowest accepted value; numeric controls default to 0. */
  min?: number;
  max?: number;
  options?: readonly string[];
  /** Optional labels keep serialized choice identities separate from display text. */
  optionLabels?: Readonly<Record<string, string>>;
  initial?: number | string;
  /**
   * Panels this control appears in. Omitted means both, except `special` controls, which default to the Attribute
   * Preview because only their owner knows how to apply them to a simulation.
   */
  scope?: readonly PreviewControlScope[];
}

/** Resolves a control's panels, so both previews apply the same default rule. */
export function previewControlScopes(control: Pick<PreviewControl, 'kind' | 'scope'>): readonly PreviewControlScope[] {
  return control.scope ?? (control.kind === 'special' ? ['attributes'] : ['attributes', 'damage']);
}

export interface ProfessionAttributePreviewContext {
  readonly build: Readonly<Gw2CanonicalBuild>;
  readonly specialization: string;
  readonly catalog: Readonly<CanonicalCatalog>;
  readonly activeTraits: readonly { readonly id: SkillId; readonly name: string }[];
  readonly weapons: readonly string[];
}

export interface ProfessionAttributePreviewInput extends ProfessionAttributePreviewContext {
  readonly values: Readonly<AttributePreviewValues>;
}

/** Adjust detached starting state for a sustained attribute shared by the panel and gear requirements. */
export interface ProfessionAttributeSamplePreparation {
  readonly config: Gw2Config;
  readonly professionState: unknown;
  readonly addBuff: (kind: string, stacks: number, name: string) => void;
}

/** Only the attribute panel applies control values to its detached sample. */
export interface ProfessionAttributePreviewPreparation
  extends ProfessionAttributePreviewInput, ProfessionAttributeSamplePreparation {
  readonly time: number;
  readonly events: SimulationEvent[];
  /** Suppress a selected skill's ready-state passive without removing it from the detached loadout. */
  readonly setSkillOnCooldown: (skillId: SkillId) => void;
  readonly targetConditions: Record<string, number>;
  readonly queryOptions: { conditionDurations: boolean; skillWeapon?: string };
}
