# CTE ERP pilot

Delta now quotes reviewed expressway gantries using the tariff effective at each Singapore crossing time. See [January 2027 rates](#january-2027-rates) for the current tariff and calendar. The pilot sections before **Live release after LTA map verification** describe the original demo branch.

## Original demo

Local branch only. Live quoting is disabled at the source gate, including on a real CTE drive with good GPS and a valid schedule. The existing demo uses an archived Singapore clock for CTE so reviewers can see a real price transition without location access. Open Settings, choose Change mode, Explore demo, then choose CTE in Settings. At 80 km/h it starts about 3 km upstream, first shows one line, then switches to two lines once ETA reaches two minutes. No parked itinerary or planning flow is added.

## Source access and checks

On 8 December 2026 SGT, this Codex Cloud instance reported the latest published source configuration with unrestricted networking enforced. Both published pages returned HTTP 200, both linked archives downloaded, and both passed `unzip -t`.

- [DataMall static datasets](https://datamall.lta.gov.sg/content/datamall/en/static-data.html)
- [ERP Rates ZIP](https://datamall.lta.gov.sg/content/dam/datamall/datasets/Facts_Figures/Traffic_and_Trips/ERP%20Rates.zip), SHA-256 `e1fdf3428f2f05aeb8b47b781d8376c273b0d0c235330a89500be83e6be67b2d`.
- [ERP Gantry ZIP, September 2026](https://datamall.lta.gov.sg/content/dam/datamall/datasets/Geospatial/ERPGantry_Sep2026.zip), SHA-256 `6c3fd0a705799caf8b246cf5d5b1cb643afc9c1a431818f53c1b42bee8a76351`.
- [OneMotoring ERP rules and rates](https://onemotoring.lta.gov.sg/content/onemotoring/home/driving/ERP/ERP.html) independently dates the current PDF 23 November through 31 December 2026 inclusive. The September PDF is a different period and is not assumed to resume in January.
- [OneMotoring November PDF](https://onemotoring.lta.gov.sg/content/dam/onemotoring/Driving/ERP/ERP_rates_tables/2026.11.21-ERP%20Rates_23%20Nov%20to%2031%20Dec%202026.pdf).

Unzip the Rates archive and run `python3 scripts/audit-erp-rates.py 1PCU_ERP_Rates_Report.pdf official.pdf` with Poppler installed. It accepts only the two audited hashes, checks the page and header positions, reads 78 contiguous half-open time bands across two pages, and compares the five CTE columns cell for cell against the separate OneMotoring PDF. No flattened PDF text is consumed by the app. For example, at exactly 08:35 SGT the 31/33/34 column changes from $3.50 to $4.00, gantry 68 changes from $4.00 to $5.00, and gantry 35 remains $3.00. At 17:55 the 46/67 column changes from $4.00 to $3.50 and gantry 51 from $1.00 to $0.50. Page five lists the base-rate multipliers (0.5 motorcycle, 1 passenger car/taxi/light goods, 1.5 heavy goods/small bus, 2 very heavy goods/big bus). The PCU table does not model exemptions or flat-rate foreign vehicle arrangements.

Blank cells are unknown, as are missing IDs and dates outside this snapshot. Weekend and public holiday closure is explicit. During the covered dates, Christmas is the public holiday and Christmas Eve and New Year's Eve stop at 13:00 SGT. OneMotoring gives inconsistent wording for the Hari Raya eve (Haji in the overview, Puasa in operating hours). Neither eve falls in this snapshot. Confirm with LTA before reusing this rule in a wider calendar.

## Spatial review

GDAL opens the archive shapefile and can reproject it with `ogr2ogr -f GeoJSON -t_srs EPSG:4326 gantry.json ERPGantry_Sep2026/Gantry.shp`. The file has 882 line features with asset/component records, not 882 charge points. CTE road code `CEE00K` has several null/non-matching `GNTRY_NUM` values. Do not equate those IDs or nearest coordinates with the PDF charge IDs.

The snapshot has two provisional review matches. Both use directed CTE mainline geometry, the PDF corridor description and the CTE shapefile, with selected shapefile components intersected against the checked-in graph. Each line intersects just one directed CTE segment. Reproduce with `python3 scripts/audit-erp-geometry.py gantry.json dist/data/roads.json`. They are not certified rate-ID joins.

| Rate column | Pilot candidate | Shapefile record |
| --- | --- | --- |
| 35, between Ang Mo Kio Ave 1 and Braddell Rd | Southbound `osm-way-174552484`, 18.89 m | CEE00K, GDMDM20120716-004, E component near 1.35194° N |
| 46/67, northbound between PIE and Braddell | Northbound mainline candidate `osm-way-406854699`, 87.67 m | CEE00K, GDMDM20141110-003, P feature near 1.33274° N |

Confirm that the mapped assets are the physical charge points, and confirm their rate IDs independently with LTA. Do not assign the 46/67 rate to a PIE ramp or double-count it. Do not show 68 (slip road) or unresolved 31/33/34 and 51. Re-audit geometry when the road graph or gantry release changes. The route lookup stops on ambiguity rather than choosing a branch.

## Sites and refresh

Delta's published Sites project is active, uses a Cloudflare Worker with D1/R2 and MCP, and exposes linked automations. Its existing linked automation is a paused diagnostics cleanup, not an ERP importer. The checked-in Worker has a fetch handler, not an ERP writer or scheduled handler. The hosted runtime has no native Poppler/GDAL/subprocess pipeline. Cloud shell success does not establish that the production Worker can fetch either LTA host. No production probe was deployed and no schedule was created or resumed.

Start with reviewed snapshots. For weekly refresh, have an unattended Linux job fetch the current official links and stage source hashes, PDF cells and geometry for review. Do not auto-approve changed hashes. After review, write a complete versioned snapshot atomically to a narrowly scoped Sites writer backed by D1/R2, or bundle it with a reviewed build. Keep the existing approved version if fetch, parse, review or readback fails, and expire it on schedule. Before enabling a Sites-linked weekly job, verify an unattended run on the intended host (including outbound LTA pulls), authenticated staging write, denied unauthorized write, and readback. Do not accept a schedule record as evidence that the importer works.

Remaining live gates are an authoritative rate/geometry cross-check, a verified authorized writer and importer host if unattended refresh is used, and approval of the reviewed data. Speed guidance additionally needs a fresh and reliable approach traffic signal. Delta has no such feed wired into this pilot. GPS alone does not establish safe traffic conditions, so the UI shows rate/ETA/cutoff without a pace suggestion. The tested eligibility calculation includes a ten-second buffer, checks the displayed integer, and rejects optional averages below 60 km/h. The confirmed approach limit and the minimum supported by current traffic still apply. This is not an ETA speed floor.

## Live release after LTA map verification

The sections above record the original demo review. The [official OneMotoring ERP map](https://onemotoring.lta.gov.sg/content/onemotoring/home/driving/ERP/ERP.html) links an [LTA KML with charge IDs and location pins](https://onemotoring.lta.gov.sg/mapapp/kml/erp-kml/erp-kml-0.kml). The retrieved KML SHA-256 was `43cac5c450b1e12f2a81160b99b40e8588e272311b942210cec0d6d19abd6d39`. It resolves the tariff-to-location join and supersedes the two provisional shapefile locations, which did not coincide with the official pins. The dated prices still come from the two matching PDFs, not the map popups. Both PDFs were downloaded again and passed the coordinate audit.

| Charge ID | Official map label | Directed CTE graph projection | Pin distance |
| --- | --- | --- | --- |
| 35 | CTE before Braddell Road | Southbound `osm-way-477026785`, 121.54 m | 9.1 m |
| 31 | CTE after Braddell Road | Southbound `osm-way-482108838`, 17.02 m | 1.8 m |
| 46 | CTE Northbound after PIE | Northbound `osm-way-638061573`, 108.94 m | 1.1 m |
| 51 | CTE Northbound before exit to PIE | Northbound chain, locally eastbound `osm-way-652553047`, 58.41 m | 3.5 m |

The map explicitly identifies 33, 34, 67 and 68 as approaches or slip roads. Those are not used as live charge locations. The 46/67 and 31/33/34 group rates apply to their mapped mainline members without creating duplicated charge points. This release covers only the listed CTE mainline locations and only through 31 December 2026 SGT. The strip turns off outside the dated schedule. No live traffic advice or automated refresh is enabled.

## Expressway expansion review

The November/December LTA weekday expressway table covers **28 IDs across 19 columns**. The revised bbox audit checks all 19 gantry-number columns on both pages and rejects unassigned expressway prices. Both pinned PDFs produced identical cells for all 78 time bands. An empty column, including BKE/ECP/MCE columns in this period, is unknown rather than an inferred zero. Explicit weekend and holiday closures still apply. The same 31 December expiry remains in force.

The expressway snapshot has 26 directed mappings across AYE, BKE, CTE, ECP, KPE, MCE and PIE (15 mainline, 11 ramp). Mainline lookahead follows only a unique continuation on the same expressway. A ramp quote requires a fresh fix already on that mapped ramp and confirmed ramp-transition evidence. We never pick a future exit for the driver or treat a ramp gantry as a mainline charge. Short ramps or GPS gaps can mean no quote. The CTE demo remains available with the archived clock.

| Gantry excluded | Reason |
| --- | --- |
| 45, PIE slip road to Bendemeer Road | The official pin falls beside the Woodsville Flyover used by gantry 32. The correct directed slip-road alignment still needs independent confirmation. |
| 73, ECP eastbound before exit to KPE | The official rate-column label says before the exit, but its pin lands on the mapped ECP-to-KPE link. Do not infer which carriageway from nearest distance. |

Scope is the expressway group of the dated rate table. Cordon gantries labelled next to expressway exits but listed under the CBD or Orchard tables remain part of the later urban expansion. No automated source refresh or speed suggestions were enabled.

## Pace cutoff guidance

Everyday and Pace show an estimated time buffer when the full arrival window is before a verified price rise. The buffer measures the time from the latest estimated arrival to the cutoff and can appear more than two minutes before the gantry. If the arrival window straddles a rise, Everyday shows the price range and Pace shows the ordered prices, with the SGT cutoff in both views. The rise displays no acceleration prompt. For a cheaper rate that starts later, both views show its start time when the entire arrival window is earlier. Pace can still show an optional slower average when existing eligibility rules are met. The calculation requires fresh GPS, verified tariff coverage, and a single reliable mapped approach limit. It requires an average of at least 60 km/h, strictly below the current speed, and a ten-second buffer into the verified cheaper window. The generic slower-lane cue applies only below 70 km/h and identifies no specific lane or vehicle. A GPS pause suppresses ETA, cutoff buffer, and guidance. The calculation uses no traffic feed.

## January 2027 rates

LTA restored the September schedule from 4 January 2027 with increases at PIE Woodsville (32/45) and northbound CTE before PIE (51). The detailed January table lists base rates of $3.50 for 08:30–08:35 and 08:55–09:00 at 32/45, with $5.00 from 08:35–08:55. At 51 it lists $0.50 for 17:00–17:05 and $1.00 from 17:05 through 17:35 across the published bands. OneMotoring uses ERP 2 charge location and charge group names. The charge location numbers still match, and Delta uses its existing short names and geometry. The November holiday schedule applies through 31 December. [LTA announcement](https://www.lta.gov.sg/content/ltagov/en/newsroom/2026/11/news-releases/revised-erp-rates-from-23-nov-26.html) · [January rate table](https://onemotoring.lta.gov.sg/content/dam/onemotoring/Driving/ERP/ERP_rates_tables/2026.12.29-ERP%20rates%20with%20effect%20from%204%20January%202027%20(Revised%20names).pdf)

Download the September PCU table and run `python3 scripts/audit-erp-rates.py --september september.pdf` with Poppler. For the January table, run `python3 scripts/audit-erp-rates.py --january january.pdf`. The auditor pins the PDF hash and returns all 19 expressway columns in cents. Blank cells remain unverified. [September PCU table](https://onemotoring.lta.gov.sg/content/dam/onemotoring/Driving/ERP/ERP_rates_tables/2026.09.03-20260626-1PCU_ERP_Rates_Report.20260623170433.pdf)

The calendar uses Singapore public holidays and OneMotoring's detailed operating hours. Both the operating-hours section and the ERP rate finder specify the 13:00 cutoff on Hari Raya Puasa eve, while the general overview lists Hari Raya Haji eve. Hari Raya Haji eve is a Sunday in 2027. The date to check current rates again is 1 March 2027. [MOM public holidays](https://www.mom.gov.sg/employment-practices/public-holidays) · [OneMotoring operating hours](https://onemotoring.lta.gov.sg/content/onemotoring/home/driving/ERP/ERP.html#_Operating_Hours) · [ERP rate finder](https://onemotoring.lta.gov.sg/content/onemotoring/home/driving/traffic_information/traffic-smart.html)

## Delta 2.0 northbound CTE audit

The pinned November DataMall and OneMotoring PDFs agree on all 19 expressway columns across the 78 published bands. The pinned September PDF restores the January rates outside the two announced changes. A minute-by-minute comparison of the bundled snapshots against the extracted tariff cells matched all November minutes and all September minutes outside the 55 minutes changed across 51 and 32/45.

Both publications leave the 08:35–08:55 SGT weekday cells blank for 51 and 46/67. At 08:44 SGT, Delta keeps the ETA and shows **Rate not verified** for all four vehicle classes. Bundled weekends and public holidays have an explicit closure, so the same time on 25 December 2026, 1 January 2027 or 8 February 2027 is **Free**. Outside the bundled period the tariff is unavailable. Vehicle class is applied to verified base amounts only.

The official map still identifies 51 as CTE northbound before the PIE exit and 46 as CTE northbound after PIE. The directed segment carrying 51 travels locally eastward within the northbound chain. ID 67 is the separate PIE-to-CTE approach using the 46/67 tariff column. At the mapped crossing offsets, the points are 3.46 m, 1.11 m and 1.85 m from their respective LTA pins. The live mainline forecast quotes the mainline charge points. The ramp quote requires evidence on the directed approach carrying 67. [LTA gantry map KML](https://onemotoring.lta.gov.sg/mapapp/kml/erp-kml/erp-kml-0.kml)

To repeat the audit, run the November and January PDF commands above against the pinned files and compare car rates minute by minute on 8 December 2026 and 4 January 2027. Check the closures, vehicle classes and graph mappings with `node --test dist/erp.test.mjs`. The geometry tests compare the bundled projections to the official pins and directed carriageway, then check each mainline point from both sides of its offset.
