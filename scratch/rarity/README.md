# Star Citizen mineral rarity and quality: DataForge extraction

- **Build:** LIVE `4.10.201.48085` (branch `sc-alpha-4.10.0`, P4 change 13220821, built 18 Nov 2026), from `LIVE\build_manifest.id`
- **Source:** `C:\Program Files\Roberts Space Industries\StarCitizen\LIVE\Data.p4k`, entry `Data/Game2.dcb` (DataForge v8, 63,440 records). Read only.
- **Display names:** the cached LIVE localization `~/Documents/Smart Citizen/LIVE/cache/base.ini` (same build, read only).
- **Extracted:** 27 Nov 2026

## How it was made

1. `tool/` is a throwaway .NET 10 console app. It references the `unforge.dll` / `ICSharpCode.SharpZipLib.dll` that the existing `odw-fast-unp4k/src/sc.gamedata` Release build already produced. The DLLs are copied into `tool/lib`; nothing in odw-fast-unp4k was changed or rebuilt. It opens Data.p4k the same way sc.gamedata does (the AES key and the first `.dcb` entry). It reads the private definition tables by reflection and dumps:
   - `raw/all_struct_names.txt`: every DataForge struct type (with its parent)
   - `raw/structs_matched.json`: the fields of every struct whose name matches mining/harvest/resource/quality/rarity/composition/etc.
   - `raw/enums_matched.json`: the matching enums and their values
   - `raw/all_records.tsv`: every record as `guid, type, name, path`, used to resolve references
   - `raw/record_type_counts.json`
   - `raw/records/<Type>.xml`: every record whose type or path matches the mining/resource/quality keywords (5,689 records, 81 types). References are left as GUIDs (`MaxReferenceDepth = 0`).
   - Re-run: `tool\bin\out\rarity.exe "<Data.p4k>" raw [dcb-cache-path]`
2. `analyse.py` (`python -I analyse.py`) turns `raw/records` into the JSON files below.

## Record types found, and how they link

```
HarvestableProviderPreset (per location; 49)          providerpresets/system/<system>/<area>/...
  └ harvestableGroups[] HarvestableElementGroup  {groupName, groupProbability}       (weights between groups)
      └ harvestables[] HarvestableElement        {harvestable→HarvestablePreset | harvestableEntityClass,
                                                  relativeProbability, clustering→HarvestableClusterPreset, harvestableSetup}
HarvestablePreset (572)  {entityClass, respawnInSlotTime, transformParams, subConfig: SubHarvestableSlot[] {relativeProbability}}
EntityClassDefinition (rock entity)  MineableParams {composition→MineableComposition, globalParams→MiningGlobalParams}
MineableComposition (249)  {depositName, minimumDistinctElements,
                            compositionArray[] MineableCompositionPart {mineableElement, minPercentage, maxPercentage,
                                                                        probability, curveExponent, qualityScale}}
MineableElement (46)  {resourceType, elementInstability, elementResistance, elementOptimalWindowMidpoint,
                       elementOptimalWindowMidpointRandomness, elementOptimalWindowThinness,
                       elementExplosionMultiplier, elementClusterFactor}
ResourceType (207)  properties[] ResourceTypeCraftingData {qualityDistribution, qualityLocationOverride, qualityQuantization}
  ├ CraftingQualityDistributionRecord (10)      CraftingQualityDistributionNormal {min, max, mean, stddev}  (a Uniform {min,max} type exists, unused)
  ├ CraftingQualityLocationOverrideRecord (12)  entries[] {location→StarMapObject, qualityDistribution}
  └ CraftingQualityQuantizationRecord (63)      bands[] {start, end, mappedValue}
HarvestableClusterPreset (28)  {probabilityOfClustering, clusterParamsArray[] {relativeProbability, minSize, maxSize, min/maxProximity}}
CraftingGlobalParams  {refiningQualityUnitMultiplier=2, defaultCompositionQuality=500}
```

Also present but not used for rarity: `HarvestableSetup`, `SubHarvestableConfigRecord` / `SubHarvestableMultiConfigRecord` (salvage and loot slots), `AsteroidFieldComposition` (visual asteroid meshes only), `MiningGlobalParams`, `RefiningProcess`, `ResourceTypeGroup`, `LocationResourceSlot` (mission data, not mining). **No struct, record or enum named `*Rarity*` exists.** The rarity tier only shows up in record *names*: the quality distributions are named Common/Uncommon/Rare/Epic/Legendary ShipMineable.

## Files

| File | Contents |
|---|---|
| `elements.json` | The 46 MineableElements: resource, display name, instability, resistance, optimal-window fields, explosion multiplier, cluster factor, and the name of the quality distribution |
| `compositions.json` | The 249 rock compositions: deposit name, minimumDistinctElements, and per part: element, min/max %, probability, curveExponent, qualityScale |
| `spawns.json` | The 49 provider presets. Per group: groupProbability and its share. Per item: relativeProbability, share in group, clustering, and what it spawns (entity → composition, weighted for sub-slots) |
| `quality.json` | All quality distributions (with the probability of each 100-wide band), the location overrides, the quantization bands, and which ResourceType uses which |
| `resources.json` | Every ResourceType: display name, refined version, density, quality links |
| `rarity.json` | The computed rarity per mining kind (ship / fps / ground_vehicle) |

## Field meanings (best understanding)

- `MineableCompositionPart.probability`: the chance that this element appears in a rock of this composition. `min/maxPercentage`: its share of the rock when it does. `minimumDistinctElements`: how many elements a rock must have at least. `curveExponent` is almost always 1, so it is probably the skew of the roll between min and max.
- `qualityScale` (1, 0.789 or 0.49): only in the 4.x `*ShipMineables*` compositions, and always 1 for the primary element. Secondary elements get 0.789 or 0.49. It looks like secondary minerals in a rock come out at a fraction of the rock's quality. This is inferred from the pattern and not verified.
- `groupProbability`: a relative weight between the groups in one provider (the values sum to well over 1). `relativeProbability`: a weight within a group.
- **Quality distributions** are truncated normals over 1..1000:

| Distribution | min | max | mean | sd | P(≥700) | P(≥900) |
|---|---|---|---|---|---|---|
| CommonShipMineable | 501 | 1000 | 500 | 143 | 16.2% | 0.47% |
| UncommonShipMineable | 501 | 1000 | 500 | 150 | 18.3% | 0.68% |
| RareShipMineable | 501 | 1000 | 500 | 163 | 21.9% | 1.21% |
| EpicShipMineable | 501 | 1000 | 500 | 190 | 28.8% | 2.71% |
| LegendaryShipMineable | 501 | 1000 | 500 | 203 | 31.6% | 3.56% |
| FPSMineable (incl. ROC/ground gems) | 201 | 1000 | 201 | 298 | 8.7% | 1.18% |
| FPSMineable_Carinite | 501 | 1000 | 203 | 270 | 23.4% | 2.51% |
| GroundMineable | 1 | 1000 | 297 | 256 | 6.3% | 0.71% |  (no ResourceType uses it)
| Gatherable / Creature | 1 | 1000 | 269 | 254 | 5.0% | 0.53% |

  Ship-mineable ore therefore never rolls below 501. It is a half-normal from 500 upward, and the rarer tiers have a wider tail. In each case 500-599 is the most likely band (38-51%).
- **Location overrides:** every tier has a Pyro (`PyroSolarSystem`) override with a wider sd (Common 149, Uncommon 159, Rare 173, Epic 207, Legendary 225). `LegendaryShipMineable_QualityOverride_RCD` (Savrilium) and `UncommonShipMineable_QualityOverride_Torite` also raise **min to 651** at the 60 Nyx `AsteroidClusterBase_Nyx_Rockcracker*` locations.
- **Quantization** (63 records, one per resource): fixed bands `0-399, 400-599, 600-699, 700-799, 800-899, 900-949, 950-998, 999-1000`, each with a `mappedValue` (e.g. Iron: 400-599→521, 600-699→664, 700-799→710). One plausible reading is that a rolled quality is snapped to that band's mapped value, so each resource exists at only about 8 distinct quality values. **This is unverified.** Compare with qualities seen in game (for example, does Iron ore show up at 664 often?) before relying on it.

## Rarity measure (`rarity.json`)

For each provider preset I took every spawn that resolves to a rock with a composition, weighted by `group_share × share_in_group × sub-slot weight`. I renormalised these weights over that provider's mineable spawns of one kind (ship, fps or ground_vehicle, classified by composition/preset name). For each composition, a mineral's expected fraction is `probability × mean(min%, max%)`, renormalised to sum to 1 per rock.
- `abundance` = the mean, over providers that have that kind of mining, of the expected share of mined rock that is this mineral. **This is the ranking measure.**
- `appearance_prob` = the same, but the chance the mineral is present in a random rock.
- `providers` = how many location presets spawn it at all.

Caveats: every provider is weighted equally (there is no data on how many players or rocks each location has). Rock size and mass are ignored. Providers are known only by path (for example `system/stanton/asteroidfield/...`), because nothing in DataForge links a provider to a StarMapObject (planets reference them from outside DataForge). Elements that no provider spawns are excluded: Diamond, Carinite, Jaclium, Sadaryx, Saldynium, Flowstone and the templates. They may be spawned by mission or cave content outside these presets.

### Ship mining (45 providers)

| # | Mineral | CIG quality tier | abundance | in rock | providers | P(Q≥700) | P(Q≥900) |
|---|---|---|---|---|---|---|---|
| 1 | Savrilium (Ore) | Legendary | 0.08% | 0.2% | 2/45 | 31.6% | 3.56% |
| 2 | Stileron (Ore) | Legendary | 0.28% | 0.6% | 7/45 | 31.6% | 3.56% |
| 3 | Lindinium (Ore) | Epic | 0.40% | 0.9% | 2/45 | 28.8% | 2.71% |
| 4 | Quantainium (Raw) | Legendary | 0.67% | 1.5% | 17/45 | 31.6% | 3.56% |
| 5 | Ouratite (Raw) | Epic | 0.80% | 1.8% | 4/45 | 28.8% | 2.71% |
| 6 | Riccite (Ore) | Epic | 1.39% | 3.1% | 7/45 | 28.8% | 2.71% |
| 7 | Beryl (Raw) | Rare | 2.08% | 4.8% | 20/45 | 21.9% | 1.21% |
| 8 | Borase (Ore) | Rare | 2.21% | 9.0% | 17/45 | 21.9% | 1.21% |
| 9 | Gold (Ore) | Rare | 2.22% | 9.1% | 17/45 | 21.9% | 1.21% |
| 10 | Bexalite (Raw) | Common | 2.38% | 9.2% | 17/45 | 16.2% | 0.47% |
| 11 | Taranite (Raw) | Rare | 2.43% | 5.1% | 13/45 | 21.9% | 1.21% |
| 12 | Tungsten (Ore) | Uncommon | 2.58% | 8.0% | 10/45 | 18.3% | 0.68% |
| 13 | Laranite (Raw) | Uncommon | 2.70% | 9.2% | 14/45 | 18.3% | 0.68% |
| 14 | Quartz (Raw) | Common | 2.96% | 11.2% | 14/45 | 16.2% | 0.47% |
| 15 | Torite (Ore) | Uncommon | 3.17% | 6.3% | 5/45 | 18.3% | 0.68% |
| 16 | Corundum (Raw) | Rare | 3.21% | 12.5% | 13/45 | 21.9% | 1.21% |
| 17 | Titanium (Ore) | Uncommon | 3.55% | 15.5% | 19/45 | 18.3% | 0.68% |
| 18 | Aslarite (Raw) | Uncommon | 3.58% | 15.5% | 19/45 | 18.3% | 0.68% |
| 19 | Agricium (Ore) | Uncommon | 4.98% | 18.0% | 21/45 | 18.3% | 0.68% |
| 20 | Tin (Ore) | Common | 5.37% | 19.6% | 25/45 | 16.2% | 0.47% |
| 21 | Hephaestanite (Raw) | Common | 5.52% | 26.8% | 23/45 | 16.2% | 0.47% |
| 22 | Silicon (Raw) | Common | 6.45% | 21.7% | 23/45 | 16.2% | 0.47% |
| 23 | Aluminum (Ore) | Common | 6.49% | 16.6% | 13/45 | 16.2% | 0.47% |
| 24 | Copper (Ore) | Common | 9.38% | 24.7% | 25/45 | 16.2% | 0.47% |
| 25 | Ice (Raw) | Common | 9.67% | 19.3% | 19/45 | 16.2% | 0.47% |
| 26 | Iron (Ore) | Common | 15.45% | 30.9% | 27/45 | 16.2% | 0.47% |

The tail probabilities use the default (Stanton) distribution. The Pyro overrides are wider.

### FPS (hand) mining (25 providers): Janalite 0.7%, Hadanite 3.8%, Dolivine 35.9%, Aphorite 59.5%
### Ground vehicle (ROC) mining (25 providers): Feynmaline 26.9%, Beradom 29.8%, Glacosite 43.3%

All of these use FPSMineable quality (201-1000, mean 201, sd 298), and Carinite has its own (501-1000).

## Missing or uncertain

- Spawn weights come from presets only. How often each location spawns rocks, how big the rocks are, and how many locations each provider covers are not in DataForge.
- unforge raised an `IndexOutOfRange` reading a strong-pointer array in the `properties` of ResourceType `Ammonia` and `Tritium`, and in 4 HarvestablePresets (storage and weapon crates). None of these is a mineral, so the mineral data is complete.
- The meanings of `qualityScale` and `mappedValue` (quantization) are inferred, not confirmed.
