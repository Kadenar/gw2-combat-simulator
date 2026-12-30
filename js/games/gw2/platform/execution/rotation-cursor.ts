import type { CastCommand, ChargeReleaseIntent, RotationCommand } from '#gw2/platform/builds/rotation.js';
import { gw2Time } from '#gw2/platform/combat/clock.js';
import type { Skill } from '#gw2/platform/skills/types.js';

/** Owns authored progression and lanes only; combat outcomes never live in a predicted cursor state. */
export class RotationCursor {
  index = 0;
  // Null marks the absence of a player cast; time zero remains a valid authored origin.
  private previousCastStart: number | null = null;
  private serialReadyAt = 0;
  private instantReadyAt = 0;
  private independentReadyAt = 0;
  private blockingEnd = 0;
  // Overlappable companion commands run beside the player, so they extend the rotation without holding a Wait.
  private overlappingEnd = 0;
  private waitUntil = 0;
  private deferredUntil = -Infinity;
  private requestedAt: number | null = null;
  selfStunUntil = 0;

  constructor(readonly commands: readonly RotationCommand[]) {}

  get command(): RotationCommand | undefined {
    return this.commands[this.index];
  }

  /** Interpret only the current command's extra hold; mechanics never receive the cursor or the authored command. */
  pendingChargeRelease(): ChargeReleaseIntent | undefined {
    const command = this.command;

    if (command?.type !== 'cast' || !(Number(command.releaseDelayMs) > 0)) return undefined;

    return Object.freeze({ skillId: command.skillId, charges: command.releaseAtCharges });
  }

  /** The player can plan the next skill while any companion action continues. */
  playerEndTime(): number {
    return Math.max(this.serialReadyAt, this.blockingEnd, this.waitUntil);
  }

  /** A Wait also joins companion commands that cannot overlap each other. */
  private waitStartTime(): number {
    return Math.max(this.playerEndTime(), this.independentReadyAt);
  }

  /** Combat reporting still includes the companion's final action. */
  endTime(): number {
    return Math.max(this.waitStartTime(), this.overlappingEnd);
  }

  /** A forced encounter pause defers commands and their overlaps without inserting a user-authored wait. */
  deferUntil(at: number): void {
    this.deferredUntil = Math.max(this.deferredUntil, at);
  }

  /** Compute an authored request once, then let actual readiness delay it without backdating an overlap. */
  requestAt(now: number, skill?: Skill): number {
    if (now < this.waitUntil) return this.waitUntil;

    if (this.requestedAt != null) return Math.max(now, this.requestedAt, this.waitUntil, this.deferredUntil);

    const command = this.command;
    let at = Math.max(now, this.waitUntil);

    if (command?.type === 'cast' && skill) {
      const independent = skill.independentCast === true;
      const instant = Number(skill.castTimeMs) === 0;
      const dodge = skill.inputControl === 'dodge';

      if (command.concurrentOffsetMs != null) {
        at = (this.previousCastStart ?? 0) + command.concurrentOffsetMs / 1000;

        if (instant || independent) at = Math.max(at, now);
      } else if (!independent) {
        // Dodge can follow an animation cut without waiting for recovery, but it cannot escape a stun.
        if (instant || dodge) at = Math.max(at, this.instantReadyAt, dodge ? this.selfStunUntil : 0);
        else at = Math.max(at, this.serialReadyAt, this.blockingEnd, skill.stunbreak ? 0 : this.selfStunUntil);
      }

      // Independent commands share their own lane even when an authored offset requests overlap.
      if (independent && !skill.independentCastCanOverlap) at = Math.max(at, this.independentReadyAt);
    } else if (
      command?.type === 'combat-start' &&
      command.concurrentOffsetMs != null &&
      this.previousCastStart != null
    ) {
      at = Math.max(at, this.previousCastStart + command.concurrentOffsetMs / 1000);
    } else if (command?.type === 'wait') {
      at = Math.max(at, this.waitStartTime());
    } else at = Math.max(at, this.endTime());

    this.requestedAt = gw2Time(Math.max(at, this.deferredUntil));
    return this.requestedAt;
  }

  /** Accepted independent casts occupy only their own lane; authored waits join every cast that cannot overlap. */
  acceptCast(skill: Skill, command: CastCommand, start: number, effectiveEnd: number, laneEnd: number): void {
    if (skill.independentCast && skill.independentCastCanOverlap)
      this.overlappingEnd = Math.max(this.overlappingEnd, laneEnd);

    if (skill.independentCast) {
      if (!skill.independentCastCanOverlap) this.independentReadyAt = Math.max(this.independentReadyAt, laneEnd);
    } else {
      this.previousCastStart = start;
      this.instantReadyAt = Math.max(this.instantReadyAt, effectiveEnd);
      this.blockingEnd = Math.max(this.blockingEnd, laneEnd);

      if (command.concurrentOffsetMs == null) this.serialReadyAt = laneEnd;

      if (skill.stunbreak) this.selfStunUntil = start;
    }

    this.consume();
  }

  acceptWait(end: number): void {
    this.waitUntil = end;
    this.serialReadyAt = end;
    this.consume();
  }

  consume(): void {
    this.index++;
    this.requestedAt = null;
  }
}
