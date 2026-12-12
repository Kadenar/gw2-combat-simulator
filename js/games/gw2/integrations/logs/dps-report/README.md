# dps.report import

Imports public dps.report links, report IDs and downloaded Elite Insights JSON. URL imports use the public `getJson`
endpoint; JSON and URL imports share validation and reconstruction.

The selected player's exported rotation is authoritative, including EI-inferred rows marked `isNotAccurate`. The
importer filters casts by intersection with the selected phase. A negative or pre-phase start is retained when the cast
crosses the phase start; an instant before the phase or a cast ending before it is outside the window. Equal timestamps
retain JSON traversal order. EI groups rows by skill, so original cross-skill tie order is unavailable.

`sourceActions` retains cast timestamps, durations, status and accuracy before replay normalization. Normalized
`actions` resolve catalog identities and represented composites. Shared profession rules handle aliases, chained
attacks, split animations and generated bar swaps. Trait/gear/unconditional procs and simulator-generated packets do not
become independent inputs. Supplied Luminary Forge entries remain inputs; missing opening entries stay missing.

Mesmer's supplied `Blink or Phase Retreat` rows (`-27`) resolve to Phase Retreat for any Mesmer specialization when
Staff is evidenced by recorded weapon casts or the active build, and an explicitly supplied skill loadout excludes
Blink. The importer preserves the original row, timestamp, and accuracy flags and reports the build-based resolution for
review. With missing build selections, Blink equipped, or no Staff evidence, the marker remains unresolved and receives
the ordinary unsupported-action warning.

Mirage imports replay explicit mirror shatters as pickups. A coincident cloak gain adds no extra dodge to a pickup,
shatter or cloak-granting Deception. The [Mirage importer](rotation/professions/mirage.ts) infers other dodges when the
player's report distinguishes pickups and the selected build rules out competing cloak sources. Ambiguous gains remain
unmatched. Raw EVTC provides additional buff, teleport and mirror damage evidence.

Core Ranger, Druid, Untamed, and Galeshot use supported commandable skills from the selected player's owned pet
rotations, including F2, subject to the specialization's command eligibility. When pet animations exist for a skill,
they replace its player-side markers, preserving pet timestamps on the independent pet lane. Otherwise the player
rotation remains the source. Basic attacks remain automatic; pet records cannot distinguish manual commands from
autocasts. Soulbeast retains the player rotation, including merged Beast skills.

No additional cast is inferred from initial buffs, minion presence, aggregate damage, later repetitions, resources or
dependent skills. Users supply missing setup in the rotation editor.

Commands use catalog mechanics. Shorter observed durations are encoded as quantized interruptions where applicable;
longer occupancy can become waits. A clipped opening Conduit Haze expands to the represented main activation while
keeping its recorded end and combat instant. These replay conversions do not rewrite source evidence or grant missing
state. Consequently an imported rotation can need editing or produce availability warnings before it simulates
successfully.

Each successful import returns this notice once, alongside independent unsupported-action and interruption warnings:

> The log may omit opening casts or pre-combat setup. Review and complete the opener before simulating.

`parser.ts` validates players, phases, metadata and casts; `url.ts` validates and retrieves public reports.
`rotation/reconstruct.ts` owns selection, phase filtering and commands. Profession normalization lives in
`../shared/rotation/professions/`; there is no separate report recovery layer.

Reports produced by different EI versions or with different windows can contain different casts. Compare with EVTC only
after matching parser version, player, origin and window. The raw adapter's supported finder coverage is documented in
its [README](../evtc/README.md). Neither adapter reconstructs an unrecorded opener.
