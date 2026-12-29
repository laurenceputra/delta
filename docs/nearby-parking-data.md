# Nearby parking data

The immutable input for this release is the six-region [April 2026 OneMotoring snapshot](../dist/data/parking-rates.json) and the matching [location evidence](../scripts/parking-locations.json). Regenerate the dashboard data with `node scripts/build-nearby-parking.mjs`, then `npm run build:version`. The output accounts for all source IDs; Resorts World Sentosa and Singapore Turf Club each have one canonical listing and two region memberships. Additional facility aliases and wrong-location or closed records are kept in the account but not recommended. Location kinds refer to published or mapped locations, not surveyed entrances.

Parking uses [tunnel tags](../scripts/parking-tunnels.json) for 284 local roads/links, including covered passages, from the same pinned OpenStreetMap extract as the road bundle (© OpenStreetMap contributors, ODbL). This keeps the existing road bundle and road-data revision unchanged. If the extract changes, regenerate the tag list with `node scripts/build-nearby-parking.mjs --extract-tunnels /path/to/osm.json` using the source commit in the local-road metadata.

| Source region | At least one priced hour | Distance only | Not offered as of 29 Dec 2026 |
| --- | ---: | ---: | ---: |
| Orchard | 58 | 7 | 1 |
| Central, North & North East | 42 | 1 | 1 |
| East | 32 | 6 | 1 |
| South & CBD | 112 | 21 | 9 |
| West | 38 | 7 | 0 |
| Singapore Attractions | 12 | 3 | 9 |
| **Unique listings** | **293** | **45** | **20** |

Regional counts include both memberships of the two cross-listed records. Counts are reproducible with `node --test scripts/nearby-parking.test.mjs`; “priced” means an exact first-hour estimate at one or more quarter-hour arrival times in the test's Monday–Sunday week, public holiday and promotion-end sample. It does not mean a price for every arrival. The distance-only reasons are missing, ambiguous or unsupported tariff text (22), unsupported date qualifiers (21), or no supported full-hour stay due to overlapping bands or billing semantics (2). Explicit closures and admission restrictions still apply independently.

The [compiler](../scripts/parking-compiler.mjs) recognizes full phrases and clock ranges; it does not repair malformed currency, infer missing holiday rules, assume blank/placeholder values mean free, or combine adjacent different tariff bands. A bounded unknown band prevents a conflicting quote. Source-specific [corrections and access decisions](../scripts/build-nearby-parking.mjs) are separate. Closure references include the [Parking Places (Revocation) Order for Tanjong Katong Complex](https://sso.agc.gov.sg/SL-Supp/S237-2026/Published/20260424?DocDate=20260424), [CDL’s Central Mall redevelopment](https://cdl.com.sg/newsroom/cdl-unveils-union-square-an-iconic-mixed-use-landmark-and-first-redevelopment-in-the-singapore-river-planning-area-under-the-ura-sdi-scheme), [CNA’s Novotel Clarke Quay demolition report](https://channelnewsasia.com/singapore/singapore-hotels-have-closed-hotel-miramar-5330341), [Frasers Property’s Robertson Walk announcement](https://frasersproperty.com/sg/press-releases/2024/11-november/frasers-property-and-sekisui-house-to-jointly-redevelop-robertso) and [the Marina Square redevelopment announcement coverage](https://www.straitstimes.com/business/marina-square-mall-to-close-in-march-2027-for-redevelopment-new-luxury-homes-and-hotel-to-be-added).

The dated Singapore public-holiday list is shared with ERP only for 23 November 2026 through 31 December 2027. ERP’s special eves are not parking public holidays. Outside that period, a quote is possible only where the applicable rules agree across all day types. Prices are advisory and OneMotoring warns they may not include GST or reflect unannounced changes. No system confirms current access or availability.
