import { ACTOR, RECIPIENT } from '#gw2/platform/constants.js';
import { normalizeEffectAudience } from '#gw2/platform/events/audience-validation.js';
import type { EffectAudience, ResolvedEffectAudience, SimulationEventBase } from '#gw2/platform/events/events.js';
import { boundedInteger, boundedNumber, clamp } from '#kernel/core/numeric.js';

/**
 * Normalized allied party assumptions. Allied strikes only exist as proc
 * triggers; they never contribute their own damage.
 */
interface Gw2AlliedPlayerAssumptions {
  readonly count: number;
  readonly strikesPerSecond: number;
}

interface Gw2AlliedPlayerConfig {
  readonly allies?: {
    readonly count?: number;
    readonly strikesPerSecond?: number;
  };
  /** Whether player boons also reach the player's own summons. */
  readonly sharePlayerBoonsWithSummons?: boolean;
}

interface Gw2BoonRecipientEvent {
  readonly type?: unknown;
  readonly actorType?: unknown;
  readonly summonOwner?: unknown;
  readonly audience?: EffectAudience;
  readonly resolvedAudience?: ResolvedEffectAudience;
}

/**
 * Normalizes the small party model used by effects that are triggered by
 * allied player strikes. The simulator owns the build user's damage; allied
 * strikes exist only as proc triggers and never contribute their own damage.
 */
export function gw2AlliedPlayerAssumptions(config: Gw2AlliedPlayerConfig = {}): Gw2AlliedPlayerAssumptions {
  const allies = config.allies || {};
  return Object.freeze({
    count: boundedInteger(allies.count || 0, 0, 0, 4),
    strikesPerSecond: boundedNumber(allies.strikesPerSecond || 0, 0, 0, 10)
  });
}

/**
 * Supplies concrete active companion candidates before canonical recipient
 * selection, including finishers whose generated Area boons resolve later.
 */
export function prepareGw2BuffCompanionCandidates(
  event: SimulationEventBase,
  companionIds: readonly unknown[]
): SimulationEventBase {
  const candidates = [...new Set(companionIds.map(String).filter(Boolean))];

  if (event.type === 'combo_finisher') return { ...event, companionCandidates: candidates };

  if (event.type !== 'buff' || event.resolvedAudience || !event.audience) return event;

  const audience = normalizeEffectAudience(event.audience)!;

  if (audience.recipients === RECIPIENT.SELF || audience.eligibleCompanionIds) return event;

  return {
    ...event,
    audience: {
      ...audience,
      eligibleCompanionIds: candidates
    }
  };
}

const EMPTY_COMPANIONS: readonly string[] = Object.freeze([]);
const DEFAULT_SELF_AUDIENCE = normalizeEffectAudience({ recipients: RECIPIENT.SELF })!;
const DEFAULT_PARTY_AUDIENCE = normalizeEffectAudience({ recipients: RECIPIENT.PARTY })!;
// Most buffs target only the player; reuse one frozen resolved audience without validating or allocating per grant.
const RESOLVED_SELF_AUDIENCE: ResolvedEffectAudience = Object.freeze({
  includesSelf: true,
  includesSummons: false,
  alliedPlayerCount: 0,
  companionIds: EMPTY_COMPANIONS,
  recipientCount: 1
});

/**
 * Selects recipients for a capped allied effect. The simulated player normally
 * claims the first slot; affectsSelf false leaves that slot available to allies.
 */
function resolveAlliedEffectRecipients(
  config: Gw2AlliedPlayerConfig,
  request: EffectAudience,
  sharePlayerBoonsWithSummons: boolean
): ResolvedEffectAudience {
  const audience = normalizeEffectAudience(request)!;

  if (audience.recipients === RECIPIENT.SELF && audience.affectsSelf !== false) return RESOLVED_SELF_AUDIENCE;

  const partyCount = boundedInteger(config.allies?.count || 0, 0, 0, 4);
  const shared = audience.recipients !== RECIPIENT.SELF;
  const limit = audience.maximumRecipients ?? (shared ? 5 : 1);
  const includesSelf = audience.affectsSelf !== false;
  // A named ally occupies one slot only when that player exists in the configured party.
  const eligiblePlayers =
    audience.alliedPlayerIndex == null ? partyCount : Number(audience.alliedPlayerIndex <= partyCount);
  const alliedPlayerCount =
    audience.recipients === RECIPIENT.PARTY ? clamp(limit - Number(includesSelf), 0, eligiblePlayers) : 0;
  const remaining = limit - Number(includesSelf) - alliedPlayerCount;
  const summonsEligible =
    audience.recipients === RECIPIENT.SUMMONS ||
    (audience.recipients === RECIPIENT.PARTY && sharePlayerBoonsWithSummons);
  const selectedCompanions =
    summonsEligible && remaining > 0 && audience.eligibleCompanionIds?.length
      ? [...new Set(audience.eligibleCompanionIds.map(String).filter(Boolean))].slice(0, remaining)
      : EMPTY_COMPANIONS;
  return Object.freeze({
    includesSelf,
    includesSummons: selectedCompanions.length > 0,
    alliedPlayerCount,
    ...(alliedPlayerCount && audience.alliedPlayerIndex != null
      ? { alliedPlayerIndex: audience.alliedPlayerIndex }
      : {}),
    companionIds: selectedCompanions === EMPTY_COMPANIONS ? EMPTY_COMPANIONS : Object.freeze(selectedCompanions),
    recipientCount: Number(includesSelf) + alliedPlayerCount + selectedCompanions.length
  });
}

/**
 * Selects recipients for a capped allied effect. Summons share it unless the build turns off player boon sharing,
 * and an omitted request targets the party.
 */
export function gw2AlliedEffectRecipients(
  config: Gw2AlliedPlayerConfig,
  request: EffectAudience = DEFAULT_PARTY_AUDIENCE
): ResolvedEffectAudience {
  return resolveAlliedEffectRecipients(config, request, config.sharePlayerBoonsWithSummons !== false);
}

/**
 * Resolves a boon or buff event's audience. The caller decides whether player-origin party grants reach summons, so
 * boons and generic buffs share this selection without copying the config.
 */
function resolveBoonApplicationRecipients(
  config: Gw2AlliedPlayerConfig,
  event: Gw2BoonRecipientEvent,
  sharePlayerBoonsWithSummons: boolean
): ResolvedEffectAudience {
  if (event.resolvedAudience) return event.resolvedAudience;

  // Player self grants without an explicit audience need no normalization or object allocation.
  // A null audience is absent, like an omitted one, so untyped packets keep the personal default.
  if (event.audience == null && event.actorType !== ACTOR.SUMMON) return RESOLVED_SELF_AUDIENCE;

  const audience = event.audience == null ? DEFAULT_SELF_AUDIENCE : normalizeEffectAudience(event.audience)!;

  if (event.actorType !== ACTOR.SUMMON)
    return resolveAlliedEffectRecipients(config, audience, sharePlayerBoonsWithSummons);

  // Allied players have priority over a summon caster; the caster can receive a spare slot.
  // Summon-origin grants are independent of the toggle for sharing player-origin boons.
  if (audience.recipients === RECIPIENT.PARTY)
    return resolveAlliedEffectRecipients(
      config,
      {
        ...audience,
        eligibleCompanionIds: [
          ...(audience.eligibleCompanionIds ?? []),
          ...(event.summonOwner ? [String(event.summonOwner)] : [])
        ]
      },
      true
    );

  // Personal summon grants stay on their caster; summon-only grants can include other companions.
  const shared = audience.recipients !== RECIPIENT.SELF;
  const limit = audience.maximumRecipients ?? (shared ? 5 : 1);
  const casterId = String(event.summonOwner || '');
  const selectedCompanions =
    audience.recipients === RECIPIENT.SUMMONS && audience.eligibleCompanionIds?.length
      ? [...new Set(audience.eligibleCompanionIds.map(String).filter(Boolean))]
          .filter((id) => id !== casterId)
          .slice(0, limit - 1)
      : EMPTY_COMPANIONS;
  return Object.freeze({
    includesSelf: false,
    includesSummons: true,
    alliedPlayerCount: 0,
    companionIds: Object.freeze(casterId ? [casterId, ...selectedCompanions] : selectedCompanions),
    recipientCount: 1 + selectedCompanions.length
  });
}

/**
 * Resolves a boon event's audience. Party players claim capped allied-effect
 * slots before companions, while affectsSelf can exclude the simulated player.
 * Summon-only effects bypass allied-player selection and boon-sharing policy.
 */
export function gw2BoonApplicationRecipients(
  config: Gw2AlliedPlayerConfig,
  event: Gw2BoonRecipientEvent = {}
): ResolvedEffectAudience {
  return resolveBoonApplicationRecipients(config, event, config.sharePlayerBoonsWithSummons !== false);
}

/** Resolves non-boon buffs without applying the player-boon summon-sharing toggle. */
export function gw2BuffApplicationRecipients(
  config: Gw2AlliedPlayerConfig,
  event: Gw2BoonRecipientEvent = {}
): ResolvedEffectAudience {
  return resolveBoonApplicationRecipients(config, event, true);
}
