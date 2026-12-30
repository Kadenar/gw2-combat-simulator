# GW2 build calculator

Run `npm ci` and `npm run build:calculator` at the repository root. To test the package in another project, run
`npm pack --workspace @kadenar/gw2-build-calculator` and install the resulting tarball there.

```js
import { calculateAttributes } from '@kadenar/gw2-build-calculator';

const result = calculateAttributes({
  profession: 'guardian',
  equipment: {
    gear: { Helm: "Berserker's", Weapon1: "Berserker's" },
    weapons: ['Greatsword'],
    weaponSigils: [['Force', 'Accuracy']]
  },
  specializations: [{ name: 'Radiance', traits: '2-1-2' }],
  selectedSkillIds: { Utility1: 9093 }
});

console.log(result.attributes.power, result.unmodeledSkillIds);
```

`calculateAttributes` returns build panel totals and a source breakdown. Boon assumptions activate conditional traits.
Combat applies temporary buffs separately. `unmodeledSkillIds` lists selections without a passive stat rule, including
valid skills that grant no stats. The editor handles skill availability.

Use `specializationLines(profession)` for trait choices and `decodeGw2BuildTemplate(code)` for chat links.

The [repository license](https://github.com/Kadenar/gw2-combat-simulator/blob/main/LICENSE.md) applies.
