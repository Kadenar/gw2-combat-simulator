/**
 * Canonical rotation commands shared by saved builds, the application, and the runtime driver, plus the boundary
 * validation and normalization that turn downloaded legacy and shorthand rotation inputs into those commands.
 */
import {
  PRECAST_EFFECTS,
  ROTATION_BUFFS,
  type PrecastRelic,
  type RotationBuff
} from '#gw2/platform/equipment/rotation-effects.js';
import { canonicalGw2SkillId } from '#gw2/platform/skills/external-skill-ids.js';
import type { CatalogEntity, CatalogLookup, SkillId } from '#gw2/platform/skills/types.js';

export interface CastCommand {
  readonly type: 'cast';
  readonly skillId: SkillId;
  /** Casts normally but prevents this activation's hostile packets from reaching the target. */
  readonly offTarget?: boolean;
  /** Casts normally but lands this activation's hostile packets later, as when a precast travels from range. */
  readonly impactDelayMs?: number;
  readonly concurrentOffsetMs?: number;
  readonly interruptAfterMs?: number;
  /** Restart the skill's designated autoattack chain when the cast commits. Omission preserves it. */
  readonly resetAutoattackChain?: boolean;
  readonly releaseAtCharges?: number;
  /** Extra hold after the selected Dragon Charge threshold; holding spends no additional Flow. */
  readonly releaseDelayMs?: number;
  readonly doubleEdgeOutcome?: 'success' | 'backfire';
}

/** Detached release intent contains only the facts a charging mechanic needs to decide whether to hold. */
export interface ChargeReleaseIntent {
  readonly skillId: SkillId;
  readonly charges?: number;
}

export interface WaitCommand {
  readonly type: 'wait';
  readonly durationMs: number;
}

interface CombatStartCommand {
  readonly type: 'combat-start';
  readonly concurrentOffsetMs?: number;
}

export interface CooldownResetCommand {
  readonly type: 'cooldown-reset';
}

/** Explicit grants are authored at the cursor; duration is remaining time, not a replacement equipment loadout. */
export type RotationEffectCommand =
  | { readonly type: 'precast'; readonly relic: PrecastRelic; readonly durationMs?: number; readonly charges?: number }
  | { readonly type: 'buff'; readonly buff: RotationBuff; readonly durationMs?: number };

export type RotationCommand =
  CastCommand | WaitCommand | CombatStartCommand | CooldownResetCommand | RotationEffectCommand;

const MILLISECOND_FIELDS = Object.entries({
  concurrentOffsetMs: 'Concurrent offset',
  interruptAfterMs: 'Interrupt duration',
  impactDelayMs: 'Impact delay',
  releaseDelayMs: 'Release delay'
});
/** Warrior declares Dragon Slash; command validation only asks whether a cast may carry a held release. */
type HeldReleaseSkill = CatalogEntity & { readonly dragonSlash?: boolean };

const CAST_FIELDS = [
  'interruptAfterMs',
  'releaseAtCharges',
  'doubleEdgeOutcome',
  'impactDelayMs',
  'offTarget',
  'resetAutoattackChain'
];

/** Validate decoded command intent before normalization discards zero values or irrelevant payloads. */
export function validateRotationCommand(
  command: unknown,
  catalog: CatalogLookup | null = null,
  { requireKnownSkill = false }: { readonly requireKnownSkill?: boolean } = {}
): string[] {
  if (!command || typeof command !== 'object' || Array.isArray(command))
    return ['rotation contains an invalid canonical command.'];

  const candidate = command as Record<string, unknown>;

  if (
    typeof candidate.type !== 'string' ||
    !['cast', 'wait', 'combat-start', 'cooldown-reset', 'precast', 'buff'].includes(candidate.type)
  )
    return ['rotation contains an invalid canonical command.'];

  const errors: string[] = [];

  if (candidate.type === 'precast' || candidate.type === 'buff') {
    const table = candidate.type === 'precast' ? PRECAST_EFFECTS : ROTATION_BUFFS;
    const key = candidate.type === 'precast' ? candidate.relic : candidate.buff;
    const definition =
      typeof key === 'string' && Object.hasOwn(table, key)
        ? (table as Readonly<Record<string, { duration: number }>>)[key]
        : undefined;

    if (!definition) errors.push('Rotation effect is not supported.');

    if (
      candidate.durationMs != null &&
      (!Number.isFinite(candidate.durationMs) ||
        Number(candidate.durationMs) <= 0 ||
        Number(candidate.durationMs) > (definition?.duration ?? 0) * 1000)
    )
      errors.push('Effect duration must be positive and cannot exceed its full duration.');

    if (candidate.concurrentOffsetMs != null) errors.push('Rotation effects cannot contain concurrentOffsetMs.');

    if (
      candidate.charges != null &&
      (candidate.type !== 'precast' ||
        candidate.relic !== 'Vass' ||
        !Number.isInteger(candidate.charges) ||
        Number(candidate.charges) < 1 ||
        Number(candidate.charges) > 25)
    )
      errors.push('Only Vass supports charges, from 1 to 25.');
  }

  for (const [field, label] of MILLISECOND_FIELDS) {
    if (candidate[field] == null) continue;

    const value = Number(candidate[field]);
    const signed = field === 'concurrentOffsetMs' && candidate.type === 'combat-start';

    if (!Number.isFinite(value) || (!signed && value < 0))
      errors.push(`${label} must be ${signed ? 'a finite' : 'a non-negative'} number.`);
  }

  if (
    candidate.releaseAtCharges != null &&
    (!Number.isInteger(Number(candidate.releaseAtCharges)) || Number(candidate.releaseAtCharges) < 1)
  )
    errors.push('releaseAtCharges must be a positive whole number.');

  if (
    candidate.doubleEdgeOutcome != null &&
    candidate.doubleEdgeOutcome !== 'success' &&
    candidate.doubleEdgeOutcome !== 'backfire'
  )
    errors.push('Double Edge outcome must be either success or backfire.');

  if (candidate.offTarget != null && typeof candidate.offTarget !== 'boolean')
    errors.push('Off-target cast must be a boolean.');

  if (candidate.type === 'cast' && candidate.resetAutoattackChain != null) {
    if (typeof candidate.resetAutoattackChain !== 'boolean') errors.push('Autoattack chain reset must be a boolean.');
    else if (catalog && catalog.skillsById?.get(candidate.skillId as SkillId)?.resettableChainRoot == null)
      errors.push('This skill cannot reset an autoattack chain.');
  }

  if (candidate.type !== 'cast') {
    for (const field of CAST_FIELDS)
      if (candidate[field] != null) errors.push(`only cast commands may contain ${field}.`);
  }

  // Even a zero hold must belong to Dragon Slash before normalization can omit it.
  const heldSkill: HeldReleaseSkill | undefined = catalog?.skillsById?.get(candidate.skillId as SkillId);

  if (candidate.releaseDelayMs != null && (candidate.type !== 'cast' || !heldSkill?.dragonSlash))
    errors.push('only Dragon Slash casts may contain releaseDelayMs.');

  if (candidate.offTarget === true && Number(candidate.impactDelayMs) > 0)
    errors.push('off-target casts cannot contain impactDelayMs.');

  if (candidate.type === 'wait') {
    if (
      candidate.durationMs == null ||
      !Number.isFinite(Number(candidate.durationMs)) ||
      Number(candidate.durationMs) < 0
    )
      errors.push('wait commands require a non-negative durationMs.');

    if (candidate.concurrentOffsetMs != null) errors.push('wait commands cannot contain concurrentOffsetMs.');
  }

  if (candidate.type === 'cast') {
    const id = candidate.skillId;

    if (id == null || id === '') errors.push('Cast command requires skillId.');
    else if (typeof id !== 'number' && typeof id !== 'string')
      errors.push('Cast command skillId must be a string or number.');
    // Saved builds require catalog membership; live execution resolves transformed skills at each command boundary.
    else if (requireKnownSkill && !catalog?.skillsById?.has(id)) errors.push(`rotation contains unknown skill ${id}.`);
  }

  return errors;
}

/** A shared name is unambiguous when all matching casts come from the same rotation input. */
function rotationNameResolver(catalog: CatalogLookup | null): (name: string) => SkillId | undefined {
  let names: Map<string, SkillId | null> | undefined;

  return (name) => {
    if (!names) {
      names = new Map();
      for (const skill of catalog?.skillsById?.values() ?? []) {
        const inputId = skill.rotationInputId ?? skill.id;
        const existing = names.get(skill.name);
        names.set(skill.name, existing === undefined || existing === inputId ? inputId : null);
      }
    }

    const id = names.get(name);

    if (id === null) throw new TypeError(`Ambiguous skill name "${name}"; supply skillId.`);

    return id;
  };
}

/** Decode existing shorthand without dropping fields that the canonical validator must inspect. */
function decodeRotationCommand(entry: unknown, namedSkillId: (name: string) => SkillId | undefined): unknown {
  if (typeof entry === 'number') return { type: 'cast', skillId: canonicalGw2SkillId(entry) };

  if (typeof entry === 'string') return decodeRotationCommand({ name: entry }, namedSkillId);

  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;

  const candidate = entry as Record<string, unknown>;
  const type =
    candidate.type ??
    (candidate.name === '__cooldown_reset'
      ? 'cooldown-reset'
      : candidate.name === '__combat_start'
        ? 'combat-start'
        : candidate.name === '__wait'
          ? 'wait'
          : 'cast');
  const skillId =
    candidate.skillId ??
    candidate.id ??
    (typeof candidate.name === 'string' ? namedSkillId(candidate.name) : undefined) ??
    candidate.name;
  return {
    ...candidate,
    type,
    ...(type === 'cast' ? { skillId: typeof skillId === 'number' ? canonicalGw2SkillId(skillId) : skillId } : {}),
    concurrentOffsetMs: candidate.concurrentOffsetMs ?? candidate.offset,
    interruptAfterMs: candidate.interruptAfterMs ?? candidate.interruptMs,
    ...(type === 'wait'
      ? { durationMs: candidate.durationMs ?? candidate.waitMs ?? (candidate.type == null ? 0 : undefined) }
      : {})
  };
}

/** Shared validation precedes numeric conversion and removal of redundant optional fields. */
function normalizeRotationCommand(
  entry: unknown,
  catalog: CatalogLookup | null,
  namedSkillId: (name: string) => SkillId | undefined
): RotationCommand {
  const decoded = decodeRotationCommand(entry, namedSkillId);
  const errors = validateRotationCommand(decoded, catalog);

  if (errors.length) throw new TypeError(errors[0]);

  const candidate = decoded as Record<string, unknown>;

  if (candidate.type === 'precast')
    return {
      type: 'precast',
      relic: candidate.relic as PrecastRelic,
      ...(candidate.durationMs == null ? {} : { durationMs: Number(candidate.durationMs) }),
      ...(candidate.charges == null ? {} : { charges: Number(candidate.charges) })
    };

  if (candidate.type === 'buff')
    return {
      type: 'buff',
      buff: candidate.buff as RotationBuff,
      ...(candidate.durationMs == null ? {} : { durationMs: Number(candidate.durationMs) })
    };

  if (candidate.type === 'cooldown-reset') return { type: 'cooldown-reset' };

  if (candidate.type === 'combat-start')
    return {
      type: 'combat-start',
      ...(candidate.concurrentOffsetMs == null ? {} : { concurrentOffsetMs: Number(candidate.concurrentOffsetMs) })
    };

  if (candidate.type === 'wait') return { type: 'wait', durationMs: Number(candidate.durationMs) };

  // An explicit cast ID can request a particular chain step; only named inputs need catalog resolution.
  return {
    type: 'cast',
    skillId: candidate.skillId as SkillId,
    ...(candidate.offTarget === true ? { offTarget: true } : {}),
    ...(candidate.resetAutoattackChain === true ? { resetAutoattackChain: true } : {}),
    ...(Number(candidate.impactDelayMs) > 0 ? { impactDelayMs: Number(candidate.impactDelayMs) } : {}),
    ...(candidate.concurrentOffsetMs == null ? {} : { concurrentOffsetMs: Number(candidate.concurrentOffsetMs) }),
    ...(candidate.interruptAfterMs == null ? {} : { interruptAfterMs: Number(candidate.interruptAfterMs) }),
    ...(candidate.releaseAtCharges == null ? {} : { releaseAtCharges: Number(candidate.releaseAtCharges) }),
    ...(candidate.doubleEdgeOutcome == null
      ? {}
      : { doubleEdgeOutcome: candidate.doubleEdgeOutcome as 'success' | 'backfire' }),
    ...(Number(candidate.releaseDelayMs) > 0 ? { releaseDelayMs: Number(candidate.releaseDelayMs) } : {})
  };
}

/** Normalize rotations, dropping malformed entries only during best-effort migration. */
export function normalizeRotation(
  rotation: unknown,
  catalog: CatalogLookup | null = null,
  { strict = false }: { readonly strict?: boolean } = {}
): RotationCommand[] {
  if (!Array.isArray(rotation)) {
    if (strict) throw new TypeError('Rotation must be an array.');

    return [];
  }

  const commands: RotationCommand[] = [];
  const namedSkillId = rotationNameResolver(catalog);
  for (const entry of rotation) {
    try {
      commands.push(normalizeRotationCommand(entry, catalog, namedSkillId));
    } catch (error) {
      if (strict) throw error;
    }
  }

  return commands;
}
