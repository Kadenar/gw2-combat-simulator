import type { ProfessionAppState } from '#gw2/app/types.js';
import { AURA } from '#gw2/platform/constants.js';
import { RELIC_BY_ID, RELIC_DATA } from '#gw2/platform/equipment/relics/data.js';
import { ROTATION_BUFFS } from '#gw2/platform/equipment/rotation-effects.js';
import type { Gw2ProcStep } from '#gw2/platform/results/types.js';
import { DODGE_ICON, WEAPON_SWAP_ICON } from '#gw2/platform/skills/shared-actions.js';
import type { CanonicalCatalog } from '#gw2/platform/skills/types.js';

const REFRESH_ARROW_ICON =
  'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"%3E%3Crect width="64" height="64" rx="6" fill="%23232632"/%3E%3Cpath d="M49 21A20 20 0 1 0 52 39" fill="none" stroke="%23d8c7ff" stroke-width="7" stroke-linecap="round"/%3E%3Cpath d="M49 9v13H36" fill="none" stroke="%23d8c7ff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/%3E%3C/svg%3E';

export const COMBAT_START_ICON = new URL('@images/wiki/call-target.png', import.meta.url).href;

// Mushroom King's Blessing reuses Cap Hop's icon in the training area.
export const COOLDOWN_RESET_ICON = new URL('@images/wiki/cap-hop.png', import.meta.url).href;

export const WAIT_ICON = new URL('@images/wiki/sipcoffee-emote-tome.png', import.meta.url).href;

export const ACTION_ICONS: Readonly<Record<string, string>> = {
  Dodge: DODGE_ICON,
  'Dodge / Mirage Cloak': DODGE_ICON,
  'Pick Up Mirage Mirror': 'https://render.guildwars2.com/file/7F3FA1CD20D930E7EEC75459E7206979DD0AD016/1770518.png',
  'Mirage Mirror': 'https://render.guildwars2.com/file/7F3FA1CD20D930E7EEC75459E7206979DD0AD016/1770518.png',
  'Swap Weapons': WEAPON_SWAP_ICON,
  // The synthetic action shares official skill 30747's CDN artwork.
  'Continuum Shift': 'https://render.guildwars2.com/file/4BD3BEF1DE31476B3E40002708049EA1026F1F0B/1012895.png'
};

export const RESULT_PROC_NAMES: Readonly<Record<string, string>> = {
  'Phantasmal Blade': 'Phantasmal Blades',
  'Cascading Corruption': 'Meltdown'
};

/** Use the game's direct render assets for tooltip facts, build controls, and effect result rows. */
export const MODIFIER_EFFECT_ICONS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(Object.values(ROTATION_BUFFS).map((effect) => [effect.name, effect.icon])),
  // Health-threshold facts use the game's target glyph, matching Heavy Metal's API facts.
  Target: 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  // Barrier facts share the game's shield glyph, including minimum and maximum amounts.
  Barrier: 'https://render.guildwars2.com/file/357922487919E8E84B914EAC13D5796DDDC42D14/1770209.png',
  // Stealth grants share the status icon across skill and trait tooltips.
  Stealth: 'https://render.guildwars2.com/file/3BD4670638470439F3325B444FAF7D5FA620CCE5/62777.png',
  'Strike damage': 'https://render.guildwars2.com/file/61AA4919C4A7990903241B680A69530121E994C7/156657.png',
  Recharge: 'https://render.guildwars2.com/file/D767B963D120F077C3B163A05DC05A7317D7DB70/156651.png',
  // Skill recharge reductions and generic attribute bonuses use their dedicated in-game fact glyphs.
  'Skill recharge': 'https://render.guildwars2.com/file/AAB7C5387A08367C2F023F19FEE70E1556AD4375/1770202.png',
  // Pulse timing uses the game's Interval fact glyph.
  Interval: 'https://render.guildwars2.com/file/B75E91EB22E0DFCC1D08030204055946506D56F6/1770206.png',
  // Flame Expulsion's delayed impact uses the timer clock glyph.
  'Flame Expulsion delay': 'https://render.guildwars2.com/file/B75E91EB22E0DFCC1D08030204055946506D56F6/1770206.png',
  // Weaver's timed windows use the timer clock glyph to identify their active periods.
  'Unravel window': 'https://render.guildwars2.com/file/B75E91EB22E0DFCC1D08030204055946506D56F6/1770206.png',
  'Weave Self window': 'https://render.guildwars2.com/file/B75E91EB22E0DFCC1D08030204055946506D56F6/1770206.png',
  'Perfect Weave window': 'https://render.guildwars2.com/file/B75E91EB22E0DFCC1D08030204055946506D56F6/1770206.png',
  // Call and Response's repeat delay uses the timer glyph to identify its waiting period.
  'Repeat delay': 'https://render.guildwars2.com/file/B75E91EB22E0DFCC1D08030204055946506D56F6/1770206.png',
  // Nature's Vengeance uses its in-game clock glyph for the simulator's repeat-slam delay.
  'Delay after final shake': 'https://render.guildwars2.com/file/B75E91EB22E0DFCC1D08030204055946506D56F6/1770206.png',
  'Attribute increase': 'https://render.guildwars2.com/file/E1E7C4D3A6E62F3D5C9F627CE8175BFB0C614CBE/156652.png',
  // Both Perfect Inscriptions signet rows use the trait's Effectiveness Increased icon.
  'Passive bonus': 'https://render.guildwars2.com/file/B0CD8077991E4FB1622D2930337ED7F9B54211D5/156665.png',
  // Warrior adrenaline facts use the game's Number glyph, shared with attribute increases.
  Adrenaline: 'https://render.guildwars2.com/file/E1E7C4D3A6E62F3D5C9F627CE8175BFB0C614CBE/156652.png',
  // Burst Mastery's resource refund uses the up-arrow glyph for restored resources.
  'Resource refunded': 'https://render.guildwars2.com/file/E1E7C4D3A6E62F3D5C9F627CE8175BFB0C614CBE/156652.png',
  // Bladesworn passive Flow regeneration increases use the same up-arrow glyph.
  'Positive Flow': 'https://render.guildwars2.com/file/E1E7C4D3A6E62F3D5C9F627CE8175BFB0C614CBE/156652.png',
  'Flow per second': 'https://render.guildwars2.com/file/E1E7C4D3A6E62F3D5C9F627CE8175BFB0C614CBE/156652.png',
  // Dragon Trigger's per-opportunity Flow spend and channel limit use the game's Flow Drain and Duration glyphs.
  'Flow cost': 'https://render.guildwars2.com/file/1BA1F3645206FB4BE92C5AD6326054250DC7D0DB/1770205.png',
  'Trigger duration': 'https://render.guildwars2.com/file/7B2193ACCF77E56C13E608191B082D68AA0FAA71/156659.png',
  // Lifetime facts use the game's hourglass glyph to identify how long an effect remains active.
  Lifetime: 'https://render.guildwars2.com/file/7B2193ACCF77E56C13E608191B082D68AA0FAA71/156659.png',
  Malice: 'https://render.guildwars2.com/file/5E50F7555EC3E9D7373B35C5FC73F24E74573459/1983628.png',
  'Energy cost': 'https://assets.gw2dat.com/156647.png',
  'Crushing Abyss': 'https://render.guildwars2.com/file/632F757C2309C12BCFE99FCCE4BB761FA59AECEE/3379187.png',
  'Battle Scars': 'https://render.guildwars2.com/file/12FFBBD82F3BB8C057E95AB7E907AD3EACFDF221/2261517.png',
  // Cosmic Wisdom's effect row uses the same icon as its granting skill.
  'Cosmic Wisdom': 'https://render.guildwars2.com/file/5DA12A719EBDBFA95C7F416BAC7101D035DEBC22/3680202.png',
  // Named profession buffs use their granting skill or trait icons in tooltip line items.
  'Spider Venom': 'https://render.guildwars2.com/file/39320C2D4AED963861F4540F59AEBB5E05AD2E1C/103513.png',
  // Dark Sentry's granted venom uses its effect icon in tooltip facts.
  'Rot Wallow Venom': 'https://render.guildwars2.com/file/0F0B6509C8D5023D949153929E02FD2195AF63FE/2503654.png',
  // Weapon-spell charge grants use the icon of the spell that provides them.
  'Nightmare Weapon': 'https://render.guildwars2.com/file/B3CF370B0E35DA07C023A4BFAA791809C6A67437/3680180.png',
  'Resilient Weapon': 'https://render.guildwars2.com/file/53691A78554BFDCB132CA93F3D3639CC3E4EB2D6/3680169.png',
  'Splinter Weapon': 'https://render.guildwars2.com/file/04294CE6BE3BBB314032BD430A631BC614D1E279/3680182.png',
  Berserk: 'https://render.guildwars2.com/file/1354D8FC07F9F859DC7F0E7B61C0724FD4927C4E/1058638.png',
  'Fierce as Fire': 'https://render.guildwars2.com/file/630362D11956CB69199DE9CE0EEA03232DC9DA38/2491547.png',
  'Signet Mastery': 'https://render.guildwars2.com/file/3D117C0158CD7A55BE740D6B072807A3121C90A1/1012775.png',
  // Insight's buff fact uses the owning trait icon instead of the generic attribute icon.
  "Attacker's Insight": 'https://render.guildwars2.com/file/211512491566A15FDCE3E1B64A010445F1EB39E5/1770023.png',
  'Ashes of the Just': new URL('@images/wiki/epilogue-ashes-of-the-just.png', import.meta.url).href,
  'Inspiring Virtue': 'https://render.guildwars2.com/file/3EC057E1739EF1F22815605956B46142D2669A6D/1466322.png',
  'Lethal Tempo': 'https://render.guildwars2.com/file/08351965141B6F3013600B3B9CC7F880DEFF05D4/2479325.png',
  'Enchanted Daggers': 'https://render.guildwars2.com/file/A01907F923B160E6261174BEF5975D070D4D6511/1012989.png',
  'Burst of Strength': 'https://render.guildwars2.com/file/91F9252B1F3C71C934B75502B8DD070A064115D8/1013008.png',
  'Explosive Temper': 'https://render.guildwars2.com/file/273E26303F072C3EEEF0DA25D5ACC1E59AECACF6/2261504.png',
  // Thermal Vision's temporary effect uses its granting trait's icon.
  'Thermal Vision': 'https://render.guildwars2.com/file/F806ACB6130CED2DACC9DD804E4303327073385A/1012358.png',
  // Illusionary Membrane's buff duration uses its granting trait's artwork.
  'Illusionary Membrane': 'https://render.guildwars2.com/file/0DF6A27A24B01D069DCD7609ADD305C7C557A82A/1012472.png',
  'Twice as Vicious': 'https://render.guildwars2.com/file/42AE5234142F3045D5B665EC60D6E3FF7C564D62/1769986.png',
  'Relentless Fire': 'https://render.guildwars2.com/file/31372EE16EAB80BDB213EB99D1BF4C6C3B67B6AF/2491601.png',
  'Shattering Ice': 'https://render.guildwars2.com/file/A1C20E2CE05D80B5A9DDF47ED0780301FC2C7477/2491603.png',
  // Fervor facts use the effect's icon wherever its stack duration is displayed.
  "Kalla's Fervor": 'https://render.guildwars2.com/file/4DDE151C71EDB6120E3454036C4C3504EADB02D8/1770161.png',
  // Vindicator buff rows use Death Drop and the Reaver's Curse effect icons from the game CDN.
  'Forerunner of Death': 'https://render.guildwars2.com/file/2864D963D3FC9156E6F52FA95DD34C2DE30306BE/2491537.png',
  "Reaver's Curse": 'https://render.guildwars2.com/file/00B56F050D44B6690427AFF77901E3074FF221AD/2491534.png',
  // The Luxon duration fact uses the buff artwork published with the trait.
  'Friend of the Luxons': 'https://render.guildwars2.com/file/5863F212529A39973D0ABB76010DAA11AADF2E5F/2491531.png',
  // Razorclaw's party buff shares its originating skill's icon in both base and enhanced tooltips.
  "Razorclaw's Rage": 'https://render.guildwars2.com/file/2449F064B1D3427FF311D3B4C101009C52250A0C/1770606.png',
  // Match the command's canonical name so both pet and merged effect facts use its icon.
  'Lesser "Sic \'Em!"': 'https://render.guildwars2.com/file/0D6B235E679346723414607E61DE052576097545/104025.png',
  // These temporary Ranger buffs use their granting traits' icons.
  "Hunter's Tactics": 'https://render.guildwars2.com/file/44D4631FB427F09BE5B300BE0F537E6F2126BA0B/1012653.png',
  'Quick Draw': 'https://render.guildwars2.com/file/CBCB2EC86BC85CC02DA7AAB25CBFB226B8956D1E/1012648.png',
  'Light on your Feet': 'https://render.guildwars2.com/file/4D37A694088038DA9266F6107C9604AD9CBC2752/1012649.png',
  // Natural Balance's temporary buff uses its granting trait's icon in tooltip facts.
  'Natural Balance': 'https://render.guildwars2.com/file/5F953BAC2C7EB3340B4EAA9A7D9633320BAB29A6/1128535.png',
  // Gale Force's temporary buff uses its granting trait's icon in tooltip facts.
  'Gale Force': 'https://render.guildwars2.com/file/206A95E4F6F236D824F80CF2495B4E6553ABFF34/3679998.png',
  // Biorhythm's stacks and its granted Vow effect use their matching Untamed trait icons.
  Biorhythm: 'https://render.guildwars2.com/file/44B8970EAEBCFC14E11A910C5B5D0FC512FEEBE5/2503639.png',
  'Vow of the Untamed': 'https://render.guildwars2.com/file/6C71F5D550E3CBACBB067376F52DE40A0148776F/2503643.png',
  // Named Elementalist effects use their own icons in both buff rows and qualified facts.
  'Fresh Air': 'https://render.guildwars2.com/file/FA64C9F2750F986E52E8376F22EDBA3844A8C603/1012277.png',
  'Flame Expulsion': 'https://render.guildwars2.com/file/998095CB1FD2CF0164B8A36BABFDB911DF08DB02/1012313.png',
  // Transcendent Tempest uses its buff artwork; the singularity dwell adjustment uses the duration book glyph.
  'Transcendent Tempest': 'https://render.guildwars2.com/file/0C79A761B446E53CAB6DA4B320D12D656B5E1151/2207773.png',
  'Base attunement dwell': 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  Superspeed: 'https://render.guildwars2.com/file/E04392C3D8ED985125973AEB99D8460C483263F9/103458.png',
  // Temporary Warrior damage buffs use their granting traits' icons in tooltip facts.
  'Peak Performance': 'https://render.guildwars2.com/file/08F60C11F460F3236DE65A445337290B7AAED96F/1012812.png',
  "Berserker's Power": 'https://render.guildwars2.com/file/A795EE78B8DAA836F3C0650CFC037BB71D3517BA/1012816.png',
  // Both cartridge buff tiers use their granting skill's icon in tooltip line items.
  'Overcharged Cartridges': 'https://render.guildwars2.com/file/EF1D6D09A1B403972F721F1A073154E2F01CD0A5/2491652.png',
  'Supercharged Cartridges': 'https://render.guildwars2.com/file/EF1D6D09A1B403972F721F1A073154E2F01CD0A5/2491652.png',
  // Additional poison stacks granted by Potent Poison use the granting trait's icon.
  'Potent Poison': 'https://render.guildwars2.com/file/2678F1C70CB07E090FC7F4ACCCDCA9750AA0040F/1012744.png',
  // Control facts use the game's distinct disable glyphs; unspecified controls use the defiance glyph.
  Daze: 'https://render.guildwars2.com/file/9AE125E930C92FEA0DD99E7EBAEDE4CF5EC556B6/433474.png',
  Stun: 'https://render.guildwars2.com/file/1999B9DB355005D2DD19F66DFFBAA6D466057508/522727.png',
  Knockdown: 'https://render.guildwars2.com/file/7632087376D36B0D100F1B07BE53F154BC337D7C/2440716.png',
  Knockback: 'https://render.guildwars2.com/file/400B7FD39724FBD700B94AB8AB52B5B9167646F4/2440715.png',
  Pull: 'https://assets.gw2dat.com/2440717.png',
  Launch: 'https://assets.gw2dat.com/2440712.png',
  Float: 'https://assets.gw2dat.com/2440713.png',
  Sink: 'https://assets.gw2dat.com/2440714.png',
  Control: 'https://assets.gw2dat.com/1938788.png',
  Defiance: 'https://assets.gw2dat.com/1938788.png',
  Blind: 'https://render.guildwars2.com/file/09770136BB76FD0DBE1CC4267DEED54774CB20F6/102837.png',
  Ammunition: 'https://render.guildwars2.com/file/B4490FB81AA1E7C06F1B22056AE09A0F54CBE2C4/1770201.png',
  // Charge-count facts share the game's stack glyph, including familiar charge limits and grants.
  Charges: 'https://render.guildwars2.com/file/B4490FB81AA1E7C06F1B22056AE09A0F54CBE2C4/1770201.png',
  // Boon-copy limits use the game's stack glyph; added boon duration uses the standard book glyph.
  'Maximum Boon Stacks Copied':
    'https://render.guildwars2.com/file/B4490FB81AA1E7C06F1B22056AE09A0F54CBE2C4/1770201.png',
  'Boon extension': 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  Combo: 'https://render.guildwars2.com/file/A513F3653D33FBA4220D2D307799F8A327A36A3B/156656.png',
  // Resource amounts and stack limits share the book icon; energy costs keep their own glyph.
  // Trigger chances use the book glyph; critical-strike chance bonuses retain the precision icon.
  Chance: 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  Affinity: 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  Energy: 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  Endurance: 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  // Initiative costs and grants use the resource glyph instead of the generic book.
  Initiative: 'https://wiki.guildwars2.com/images/e/ea/Initiative.png',
  Motivation: 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  // Artifact-use grants share the book glyph with other resource amounts.
  'Artifact uses': 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  'Stolen skill uses': 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  'Shadow Force': 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  // Troubadour note gains, requirements, and generation pulses share the standard resource book glyph.
  Notes: 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  'Note-generation pulses': 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  // Tome-page costs, grants, refunds, and limits use the same book glyph as other resources.
  Pages: 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  'Shared page capacity': 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  // Swift Scholar's page-skill requirement shares the book glyph with its page refund.
  'Consecutive page skills required':
    'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  'Maximum stacks': 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  // Cascading Corruption's named cap uses the same stack-limit glyph as generic maximum stacks.
  'Maximum Cascading Corruption stacks':
    'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  'Max stacks': 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  'Life Force': 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  'Condition Threshold': 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  'Conditions Transferred': 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png',
  Blight: 'https://render.guildwars2.com/file/6B797B70EF545937F677BCD463BD23DC749B0801/2479350.png',
  "Death's Carapace": 'https://render.guildwars2.com/file/DC38F4623BFE773E681E37A0EAE11A364D52AACE/1012567.png',
  Meltdown: 'https://render.guildwars2.com/file/03291423C8D1BE039F100726B40BC218F021EFEF/3790487.png',
  Power: 'https://render.guildwars2.com/file/D6CAECEA0FD5FADE04DD6970384ADC5DE309C506/2229322.png',
  Precision: 'https://render.guildwars2.com/file/C2CEA567E0C43C199C782809544721AA12A6DF0A/2229323.png',
  Ferocity: 'https://render.guildwars2.com/file/0658D833944E69E62E08EB18A0B5407F722125BC/2229320.png',
  Toughness: 'https://render.guildwars2.com/file/432C0F04F740C1377E6D5D56640B57083C031216/2229324.png',
  Vitality: 'https://render.guildwars2.com/file/CAE8B4C43FF9D203FA55016700420A0454DFFE02/2229325.png',
  'Healing Power': 'https://render.guildwars2.com/file/9B986DEADC035E58C364A1423975F5F538FC2202/2229321.png',
  'Condition Damage': 'https://render.guildwars2.com/file/0120CB042BFC2EA6A45BC3DB45155FECDDDE1910/2229318.png',
  Expertise: 'https://render.guildwars2.com/file/4977CD5BAF0A7B6412DCC775C3909F7D4EFE4C65/2229319.png',
  Concentration: 'https://render.guildwars2.com/file/6574560606F6BA1B32E9CF0F6C9709D1C1F2D9A6/2207782.png',
  stability: 'https://render.guildwars2.com/file/3D3A1C2D6D791C05179AB871902D28782C65C244/415959.png',
  resistance: 'https://render.guildwars2.com/file/50BAC1B8E10CFAB9E749A5D910D4A9DCF29EBB7C/961398.png',
  Crippled: 'https://render.guildwars2.com/file/070325E519C178D502A8160523766070D30C0C19/102838.png',
  Immobile: 'https://render.guildwars2.com/file/397A613651BFCA2832B6469CE34735580A2C120E/102844.png',
  Immobilized: 'https://render.guildwars2.com/file/397A613651BFCA2832B6469CE34735580A2C120E/102844.png',
  might: 'https://render.guildwars2.com/file/2FA9DF9D6BC17839BBEA14723F1C53D645DDB5E1/102852.png',
  fury: 'https://render.guildwars2.com/file/96D90DF84CAFE008233DD1C2606A12C1A0E68048/102842.png',
  quickness: 'https://render.guildwars2.com/file/D4AB6401A6D6917C3D4F230764452BCCE1035B0D/1012835.png',
  alacrity: 'https://render.guildwars2.com/file/4FDAC2113B500104121753EF7E026E45C141E94D/1938787.png',
  protection: 'https://render.guildwars2.com/file/CD77D1FAB7B270223538A8F8ECDA1CFB044D65F4/102834.png',
  resolution: 'https://render.guildwars2.com/file/D104A6B9344A2E2096424A3C300E46BC2926E4D7/2440718.png',
  regeneration: 'https://render.guildwars2.com/file/F69996772B9E18FD18AD0AABAB25D7E3FC42F261/102835.png',
  swiftness: 'https://render.guildwars2.com/file/20CFC14967E67F7A3FD4A4B8722B4CF5B8565E11/102836.png',
  vigor: 'https://render.guildwars2.com/file/58E92EBAF0DB4DA7C4AC04D9B22BCA5ECF0100DE/102843.png',
  aegis: 'https://render.guildwars2.com/file/DFB4D1B50AE4D6A275B349E15B179261EE3EB0AF/102854.png',
  // Named aura facts share their effect icons across traits and skills, including qualified duration labels.
  [AURA.CHAOS]: 'https://render.guildwars2.com/file/FEF378D8A91D0523A04A380ED0547F0BF944A967/2261518.png',
  [AURA.DARK]: 'https://render.guildwars2.com/file/9471B12401BB04730A0614E277FEFD6AE43C5251/2261519.png',
  [AURA.FIRE]: 'https://render.guildwars2.com/file/2E7050E44690AFE0A396FA0DAD526699392743F3/2261521.png',
  [AURA.FROST]: 'https://render.guildwars2.com/file/719B80E35C276D68EF0AABB79126CF4CD42E3AF6/2261522.png',
  [AURA.LIGHT]: 'https://render.guildwars2.com/file/62405ED2322E80A4A95663BA6C6804DB0962E6B0/867451.png',
  [AURA.MAGNETIC]: 'https://render.guildwars2.com/file/33D27C7FE0017F70749DE84576F56F381DDF0C30/2261524.png',
  [AURA.SHOCKING]: 'https://render.guildwars2.com/file/79F60BF40AB3F306E7367CF3479A4163F76F3944/2261527.png',
  Burning: 'https://render.guildwars2.com/file/B47BF5803FED2718D7474EAF9617629AD068EE10/102849.png',
  Bleeding: 'https://render.guildwars2.com/file/79FF0046A5F9ADA3B4C4EC19ADB4CB124D5F0021/102848.png',
  Torment: 'https://render.guildwars2.com/file/10BABF2708CA3575730AC662A2E72EC292565B08/598887.png',
  Confusion: 'https://render.guildwars2.com/file/289AA0A4644F0E044DED3D3F39CED958E1DDFF53/102880.png',
  Poisoned: 'https://render.guildwars2.com/file/559B0AF9FB5E1243D2649FAAE660CCB338AACC19/102840.png',
  Vulnerability: 'https://render.guildwars2.com/file/3A394C1A0A3257EB27A44842DDEEF0DF000E1241/102850.png',
  Weakness: 'https://render.guildwars2.com/file/6CB0E64AF9AA292E332A38C1770CE577E2CDE0E8/102853.png',
  Blindness: 'https://render.guildwars2.com/file/09770136BB76FD0DBE1CC4267DEED54774CB20F6/102837.png',
  Slow: 'https://render.guildwars2.com/file/F60D1EF5271D7B9319610855676D320CD25F01C6/961397.png',
  Chilled: 'https://render.guildwars2.com/file/28C4EC547A3516AF0242E826772DA43A5EAC3DF3/102839.png',
  Fear: 'https://render.guildwars2.com/file/30307A6E766D74B6EB09EDA12A4A2DE50E4D76F4/102869.png',
  Taunt: 'https://render.guildwars2.com/file/02EED459AD65FAF7DF32A260E479C625070841B9/1228472.png'
};

const tooltipIconNames = Object.keys(MODIFIER_EFFECT_ICONS)
  .sort((a, b) => b.length - a.length)
  // Names ending in punctuation must still match before a qualifier or the end of the fact label.
  .map((name) => ({ icon: MODIFIER_EFFECT_ICONS[name], pattern: new RegExp(`\\b${name.toLowerCase()}(?!\\w)`) }));

/** Qualifiers change a fact's wording, not its icon; conversions use the destination attribute. */
export function tooltipFactIcon(name: string): string | undefined {
  const label = name.toLowerCase().split('converted to ').at(-1)!;

  // Player health thresholds share the target glyph across trait tooltips.
  if (label === 'health threshold') return MODIFIER_EFFECT_ICONS.Target;

  // Malice gains and per-stack bonuses share the resource icon, including damage and duration bonuses.
  if (/\bmalice\b/.test(label)) return MODIFIER_EFFECT_ICONS.Malice;

  if (/\bskills? recharge\b/.test(label)) return MODIFIER_EFFECT_ICONS['Skill recharge'];

  if (/\b(?:recharge|cooldown|icd)\b/.test(label)) return MODIFIER_EFFECT_ICONS.Recharge;

  if (/\bintervals?\b/.test(label)) return MODIFIER_EFFECT_ICONS.Interval;

  if (/\bcritical(?:[- ]hit)? damage\b/.test(label)) return MODIFIER_EFFECT_ICONS.Ferocity;

  if (/\bcritical(?:[- ]strike)? chance\b/.test(label)) return MODIFIER_EFFECT_ICONS.Precision;

  if (/^damage\b|\bstrike(?: and condition)? damage\b/.test(label)) return MODIFIER_EFFECT_ICONS['Strike damage'];

  if (/\bcondition duration\b/.test(label)) return MODIFIER_EFFECT_ICONS.Expertise;

  if (/\bboon duration\b/.test(label)) return MODIFIER_EFFECT_ICONS.Concentration;

  if (/\battributes?\b/.test(label)) return MODIFIER_EFFECT_ICONS['Attribute increase'];

  const match = tooltipIconNames.find(({ pattern }) => pattern.test(label));
  return (
    match?.icon ||
    // Generic durations use the book glyph; named effects keep their own icons.
    (/\bduration\b/.test(label)
      ? 'https://render.guildwars2.com/file/9352ED3244417304995F26CB01AE76BB7E547052/156661.png'
      : undefined) ||
    (/\b(?:damage|strikes?|coefficient)\b/.test(label) ? MODIFIER_EFFECT_ICONS['Strike damage'] : undefined)
  );
}

export function resolveRelicIcon(label: unknown): string {
  const value = String(label || '');
  // Internal sources carry item IDs; display labels still resolve by their readable catalog names.
  const sourceId = value.match(/^relic\.(\d+)$/)?.[1];

  if (sourceId) return RELIC_BY_ID[Number(sourceId)]?.icon || '';

  const relicData = RELIC_DATA;
  for (const [name, relic] of Object.entries(relicData)) {
    if (
      relic.icon &&
      (value === name || value.startsWith(`Relic of ${name}`) || value.startsWith(`Relic of the ${name}`))
    ) {
      return String(relic.icon);
    }
  }

  return '';
}

const catalogIconIndexes = new WeakMap<CanonicalCatalog, ReadonlyMap<string, string>>();

/** Cache display artwork per immutable catalog; duplicate labels retain their first icon without selecting skill IDs. */
export function catalogSkillIcon(catalog: CanonicalCatalog, name: string | undefined): string {
  if (!name) return '';

  let icons = catalogIconIndexes.get(catalog);

  if (!icons) {
    const index = new Map<string, string>();
    for (const skill of catalog.skills) if (!index.has(skill.name)) index.set(skill.name, skill.icon ?? '');
    catalogIconIndexes.set(catalog, index);
    icons = index;
  }

  return icons.get(name) ?? '';
}

/** Prefer explicit and specialized artwork before consulting the catalog's shared presentation index. */
export function resolveProcIcon(app: ProfessionAppState, proc: Gw2ProcStep): string {
  if (Number(proc.cooldownReduction) > 0) return REFRESH_ARROW_ICON;

  if (proc.icon) return String(proc.icon);

  const traits = app.attributeData?.activeTraits || [];
  const traitIcon = proc.type === 'trait_proc' ? traits.find((trait) => trait.name === proc.skill)?.icon : '';

  if (traitIcon) return String(traitIcon);

  const relicIcon = proc.type === 'relic_proc' ? resolveRelicIcon(proc.skill) : '';
  return (
    relicIcon ||
    catalogSkillIcon(app.activeCatalog, proc.skill) ||
    catalogSkillIcon(app.activeCatalog, proc.sourceSkill)
  );
}

// Custom painted relic and potion artwork distinguishes preparation from temporary stat grants.
export const PRECAST_ICON = new URL('@images/custom/precast-relic.png', import.meta.url).href;

export const BUFFS_ICON = new URL('@images/custom/buffs-potion.png', import.meta.url).href;
