import {
  fromProfile,
  maximumBonusFact,
  outsideScopeTooltip,
  profileCooldown,
  tooltipDecimal,
  tooltipFactorChange,
  tooltipNumber,
  tooltipPercent,
  tooltipProfile,
  tooltipSeconds,
  traitTooltip,
  type ProfessionTooltips
} from '#gw2/app/shared/simulation-tooltip.js';
import { MAX_MIGHT_STACKS } from '#gw2/platform/combat/boons.js';
import { MAX_VULNERABILITY_STACKS } from '#gw2/platform/combat/state/targets.js';
import { REVENANT_TRAIT_IDS as TRAIT } from '#gw2/professions/revenant/data/ids.js';

/** Describe devastation tooltips from the selected balance data. */
export const revenantDevastationTooltips = {
  [TRAIT.EXPOSE_DEFENSES]: traitTooltip('Your first qualifying strike after combat begins inflicts vulnerability.'),
  [TRAIT.DESTRUCTIVE_IMPULSES]: traitTooltip(
    'Your strikes and conditions deal more damage. An off-hand weapon increases this bonus.',
    (context, id) => {
      const profile = tooltipProfile(context, id);
      // The off-hand fields hold totals. Subtract each base rate to show how much the weapon adds.
      const strike = tooltipNumber(profile, 'damageIncrease');
      const condition = tooltipNumber(profile, 'conditionDamageIncrease');
      const bonus = (strikeRate: number, conditionRate: number) => {
        const strikeBonus = tooltipPercent(strikeRate);
        const conditionBonus = tooltipPercent(conditionRate);
        return strikeBonus === conditionBonus ? strikeBonus : `${strikeBonus} strike, ${conditionBonus} condition`;
      };

      return [
        { name: 'Damage increase', detail: bonus(strike, condition) },
        {
          name: 'Bonus damage from off-hand',
          detail: bonus(
            tooltipNumber(profile, 'offhandDamageIncrease') - strike,
            tooltipNumber(profile, 'offhandConditionDamageIncrease') - condition
          )
        }
      ];
    }
  ),
  [TRAIT.TARGETED_DESTRUCTION]: traitTooltip(
    'Player-owned strikes deal increased damage for each vulnerability stack on the target.',
    [
      ['damageIncreasePerStack', 'Strike damage per vulnerability stack', tooltipPercent],
      maximumBonusFact('damageIncreasePerStack', MAX_VULNERABILITY_STACKS, 'Maximum strike damage bonus')
    ]
  ),
  [TRAIT.AGGRESSIVE_ARRIVAL]: outsideScopeTooltip,
  [TRAIT.UNSUSPECTING_STRIKES]: traitTooltip(
    'Player-owned strikes deal increased damage while the target remains above its high-health threshold.',
    [fromProfile(TRAIT.UNSUSPECTING_STRIKES, 'damageMultiplier', 'Strike damage', tooltipFactorChange)]
  ),
  [TRAIT.BATTLE_SCARRED]: traitTooltip(
    'Completing a healing skill grants Battle Scars. Qualifying player strikes consume a scar to deal life-siphon damage.'
  ),
  [TRAIT.ASSASSINS_PRESENCE]: traitTooltip('Periodically grant fury to the party during combat.', [
    ['cooldown', 'Fury interval', tooltipSeconds]
  ]),
  [TRAIT.NOTORIETY]: traitTooltip(
    'Legendary stance skills grant might. Your might grants more power and less condition damage.',
    [
      ['attributePerStack', 'Additional power and reduced condition damage per might stack'],
      maximumBonusFact(
        'attributePerStack',
        MAX_MIGHT_STACKS,
        'Maximum Power gained and Condition Damage lost',
        tooltipDecimal
      )
    ]
  ),
  [TRAIT.THRILL_OF_COMBAT]: traitTooltip(
    'Periodically gain Battle Scars during combat. Qualifying player strikes consume a scar to deal life-siphon damage.',
    [['cooldown', 'Battle Scars interval', tooltipSeconds]]
  ),
  [TRAIT.BRUTALITY]: traitTooltip('Completing a weapon swap grants quickness.', [profileCooldown('Internal cooldown')]),
  [TRAIT.SWIFT_TERMINATION]: traitTooltip(
    'Player-owned strikes deal increased damage while the target is below half health.',
    [fromProfile(TRAIT.SWIFT_TERMINATION, 'damageMultiplier', 'Strike damage', tooltipFactorChange)]
  ),
  [TRAIT.DANCE_OF_DEATH]: traitTooltip(
    'Applying vulnerability grants Battle Scars according to the stacks applied. Qualifying player strikes consume a scar to deal life-siphon damage.'
  )
} satisfies NonNullable<ProfessionTooltips['traits']>;
