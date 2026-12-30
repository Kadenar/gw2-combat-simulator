/** Only equipped items affect the attribute calculation. The editor owns the saved loadout. */
export interface Equipment {
  gear?: Record<string, string>;
  alternateWeaponPrefixes?: string[];
  weapons?: string[];
  alternateWeapons?: string[];
  rune?: string;
  weaponSigils?: string[][];
  relic?: string;
  food?: string;
  utility?: string;
  jadeBotCore?: boolean;
  infusions?: Array<{ stat?: string; count?: number }>;
  /** Controls bonuses independently of the saved infusion allocation. */
  includeInfusions?: boolean;
}
