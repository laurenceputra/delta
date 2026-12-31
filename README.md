# Delta SG

Delta SG 2.0.1 is a foreground driving companion for Singapore. Everyday shows GPS speed, mapped limits and upcoming expressway exits. Pace adds expressway reference timing. Browse ERP to check reviewed tariffs, save journeys and compare departure times. The app needs no paid map APIs or navigation destination.

## Run

Requires Node 24+ for the SQLite-backed backend tests. The driving interface remains plain JavaScript; Wrangler provides a local Worker with D1, R2 and static assets.

```sh
npm ci
npm run build
npm run db:migrate:local
npm test
npm run check
npm run dev
```

Open http://localhost:4173. Live device location requires HTTPS (localhost is an exception). A phone needs the deployed HTTPS address; another machine's localhost is not a phone preview. Allow precise location before driving, keep the PWA foregrounded, and use the screen wake lock where supported. Demo controls simulate movement over the same road geometry as live mode.

The Sites deployment remains public; the upload API and analysis tools have separate server-side authorization. `wrangler.jsonc` uses placeholder identifiers for local development, not direct production deployment. Publish the generated Worker and assets through the existing Sites project. See [diagnostics operations](docs/diagnostics-operations.md) for hosted configuration, retention and backup.

## Product behaviour

Before planning a change to ERP or Drive, read the [ERP decision record](docs/erp-decisions.md) for shipped rules and open proposals, and the [dashboard UX standard](docs/dashboard-ux.md) for display states and reference captures. The [Delta workflow](.agents/skills/delta-workflow/SKILL.md) explains how to carry decision IDs through review.

- Identify mapped public motor roads and ramps using a spatial index, heading and recent fixes. Display GPS speed everywhere; change the visible road after two seconds of reliable evidence while independently retaining timing for recovery.
- From the parked welcome, choose **Start live drive**, **Try demo**, or **Browse ERP**. Of these options, only **Start live drive** requests device sensors. Use **Session** from Drive, Journeys or History to resume or end the drive while parked. If location access is denied, Drive offers permission help and a parked retry.
- **End drive when parked** is on by default in **Settings → Drive & demo**. After driving, 15 minutes of reliable stationary GPS off the expressway and ramps brings up a one-minute warning in the active view. Choose **Keep driving** or **End now**. After 30 minutes without a reliable foreground fix, Delta closes the previous recorded portion and resets the dashboard when you return. The live location watch can continue, and any open ERP draft is kept.
- **Everyday** is the default when no supported view has been saved. Switch between **Everyday** and **Pace** on Drive without restarting the tracker. Delta preserves your saved view and the independent ERP and exits preferences.
- Light, Dark and System themes follow a saved device preference. **Screen awake** is on by default anywhere in the visible app, including while parked or browsing ERP. Turn it off in **Settings → Drive & demo** to save the preference on this device. Delta releases the lock in the background and requests it again on return.
- Follow the current mainline, show up to three mapped exits ahead, update as exits pass.
- Compare actual elapsed time with reference travel time over matched distance. Negative delta means ahead/faster; positive means behind/slower. A positive delta is not permission to exceed the posted speed limit.
- Preserve early entrance evidence through GPS loss. Retain a separate latest reliable pre-entry timing anchor, upgrading it to an observed boundary fix or a bracketed crossing when supported. Unobserved crossing times stay estimated. Shared ramps carry candidate destinations rather than an originating expressway's inherited identity; confirmed new local-road entries cannot reuse an unrelated old delta.
- During a GPS pause, speed and current-session Pace can show neutral last-known readings for up to five seconds after the last reliable fix. Live exit forecasts pause immediately. An established ERP estimate can continue as a labelled projection, with speed guidance suppressed until GPS recovers. Retained road and limit are clearly labelled. Supported directed routes can restore estimated full-session timing with piecewise limits. After ten seconds of reliable unresolved recovery evidence, archive the incomplete earlier journey and start a distinct session since GPS recovery. Weak or missing intervals do not consume that recovery budget.
- Missing or implausible speed tags use a visibly marked assumed 50 km/h reference. The current limit and cumulative use of assumed reference segments are shown separately. Missing exits produce no invented destinations.
- Exit projections assume the current GPS speed continues to each exit; reference time still follows every mapped or assumed speed-limit segment. Projections disappear when stopped or GPS is stale. They are estimates, not a recommended speed.
- GPS gaps, tunnels, parallel roads and flyovers can prevent dependable tracking. This is advisory software, not a calibrated speedometer or enforcement-compliance assessment.

## Smooth Driving

Smooth Driving is off by default. Use **Enable Smooth Driving motion feedback** in **Settings → Drive & demo** to opt in on this device. Motion access may require permission during parked setup. The border stays neutral while the phone learns its mounted orientation or checks sensor stability.

The colour estimates how close water in a nearly full reference cup would get to spilling. Yellow starts at 0.15 g for 300 ms, amber at about 0.267 g for 400 ms, and red at about 0.333 g for 150 ms. Vertical bumps are counted separately. Diagnostics are opt-in and include motion samples when Smooth Driving is active.

## Diagnostics

Use **Settings → Diagnostics** to start or stop a local recording. Recordings expire after seven days and stop at two hours or the per-recording limits. All recordings share a 50 MiB local budget. A parked upload is optional and requires explicit confirmation. Verified uploads remove the local recording, retain a small receipt, and expire on the server after 30 days.

Uploads pack the small, crash-safe local chunks into groups capped at **1 MiB compressed and 8 MiB expanded**, with two concurrent requests, bounded timeouts/retries, verified-byte progress and checksum-based resume. Original local chunks remain until completed server verification. Packing metadata is retained without storing a second payload copy; the upload key is never saved. Analyst reads page events and compressed bytes to keep responses bounded.

## Data and enforcement

See `dist/data/` for source provenance, coverage and the audit. OSM data is subject to ODbL and OpenStreetMap contributor attribution. Data age and gaps matter: road signs and current restrictions remain authoritative. No API key is required at runtime.

EASE (Expressway Average Speed Enforcement) is distinct from journey timing. No official BKE or island-wide EASE boundary is inferred from ordinary entrance/exit ramps. Until official paired boundaries, measured distances and rules are verified, the app provides no EASE compliance result.

Research sources:
- https://www.mha.gov.sg/media-room/newsroom/stepping-up-enforcement-efforts-to-reduce-accidents-involving-cyclists/
- https://www.channelnewsasia.com/singapore/traffic-accidents-injuries-deaths-2026-police-6342626
- https://datamall.lta.gov.sg/content/datamall/en/static-data.html

## Before relying on live results

Replay tests validate calculations and data wiring. They do not replace passenger-operated field validation on all expressways, in both directions, during Android Auto operation and through tunnels. Browser position updates have no guaranteed cadence. Never interact with controls while driving.

## Validation completed

Engine and integration replay tests cover directed route continuity, local-road transitions, GPS gaps, tunnel reconstruction and ambiguous paths. Chromium checks cover theme persistence, compact live and demo layouts, three visible exits on small screens, and offline assets. These tests use simulated positions, not road measurements.

## Updating an installed copy

Open the existing Delta app while parked and online. A downloaded update can apply automatically at the parked welcome before the first drive. If Settings shows **Update ready**, select **I’m parked — update**. If another Delta window is open, close the other window and retry. Active drives do not reload automatically. Settings displays the installed version and build ID.

Update in the same browser profile on the same site to retain saved gantries, journeys, places, preferences and locally stored drive history. Normal retention still applies. Clearing site data removes local records and settings. If offline or an update fails, the installed build remains available.

The service worker precaches the compressed local-road bundle and caches the plain JSON fallback after use. For a release, use `npm version <release> --no-git-tag-version` to update the package and lockfile, then run `npm run build` to generate the version metadata, service worker and site bundle. The build ID changes when runtime assets change. `npm run check` verifies the generated files.

## ERP rates and journeys

Delta selects the bundled Singapore ERP tariff by each crossing’s Singapore date and time. The bundle covers reviewed gantries from **23 November 2026 through 31 December 2027 SGT**. It retains the November holiday schedule for history and the demo, then uses OneMotoring’s detailed rate table from **4 January 2027**. Unverified rates remain unavailable. Estimates from **1 March 2027** prompt you to check current LTA rates. [Rate sources and audit](docs/erp-pilot.md#january-2027-rates)

### Find rates and save journeys

Choose **Browse ERP** on the parked screen, then open **Gantries** or choose **Look up gantry rates** if you have no saved journeys. The bottom navigation provides **Drive**, **Journeys** and **History**. Drive reads **Start live drive** when it starts GPS. Settings opens from the header. You can search by road or gantry and check the tariff by date, time and vehicle without location permission. After ending a live drive with a recorded gantry crossing, choose **Review journey** under **Save a recent journey** or create one from a drive in **History**.

In journey review, choose whether your Singapore time is when you leave or when you cross the first gantry. Manual creation groups gantries by road and direction. You can save a route from a single drive or with missing travel times. Add those times later or let Delta learn them when it has three reliable matching drives with the relevant timing. A price requires enough travel-time information to estimate the crossings.

Open **Learning progress** in journey details or the route timeline to see which durations have three usable observations. A matched drive can still lack a reliable departure or mainline entry. Start Live before you leave, even if you will wait before moving, and use the same starting place for plans based on departure. In **History**, open a drive and choose **Correct route assignment** to resolve an ambiguous match or restore a drive you excluded. A correction cannot add unrecorded timing points. New journeys saved from drives prefer learned times when available and retain the saved times as a fallback.

Starting and ending location collection are separate opt-ins. When local ERP history and starting location collection are enabled at drive start, History can show the first reliable GPS location if departure was unobserved. It uses the same approximate area or saved place rules and supplies no departure timing or route learning. In **Journeys**, allow approximate starting areas to learn departure times. Progress counts the first and second usable completed drives toward the three required for personalised estimates. Automatic starting areas group starts within a 1 km span, including the uncertainty at both points. Named places keep their own radius. Delta uses the built-in street map to label approximate areas near named streets. From a recorded drive, name a starting or ending place, link it to an existing place, or rename a linked place. Saving a link requires a single place that safely contains the area.

In **Settings → Journeys & privacy**, each switch pauses future collection. **Remove local ERP data** has separate erasure actions. Drive records expire after 30 days by default, or 90 days if selected. Journeys keep their timings when a place is erased and can be linked to a different starting place.

History rows show the journey or road, departure when observed, an available duration, and the verified estimated ERP total. Delta can estimate recorded movement distance and time across reliable fixes, excluding gaps. Opt into **Include drives without recorded ERP crossings** before starting a drive to keep these aggregates in History when there are no recorded crossings. Local history and that option must stay on throughout the drive. These records retain no directed route evidence or raw track. History shows daily, weekly and monthly totals and supported usual route and duration insights. Open **View drive** for exact timestamps. A recorded ERP drive can show the first fix of its final confirmed local stop as its arrival. **Journey duration** runs from observed departure to observed arrival. Time to the last ERP gantry is listed separately. A GPS gap supplies a last-fix time. In-progress and interrupted drives remain visible in History. Manual and parked-assisted endings report recorded crossings, an estimated ERP total when verified, and access to any recorded drive.

### Familiar journey previews

Opt in under **Settings → Journeys & privacy** and allow starting area use. At a familiar starting area, a reliable stationary GPS fix can preview a saved journey supported by at least three compatible drives and a reviewed approach. The preview shows the first gantry’s current and expected rates, a Singapore crossing time, a verified journey total when available, and any supported cheaper departure or typical arrival. Choose another supported journey while stationary or open **Compare departures**. The estimate can continue conditionally on the local approach. GPS acquisition and live road evidence determine when the preview is replaced or expires.

### Plan ERP costs

Open **Leave now** to see a current departure estimate with the first crossing and, when supported, arrival. **Saved schedule** uses the next applicable repeat day and its saved timing basis. For example, a Mon–Fri journey opens its Monday plan once Friday’s scheduled time has passed. The planner uses that date independently of the Gantries lookup. Select **Earliest cheaper** or **Largest saving** when available. The original time stays available while you inspect the options, with estimated arrival or the last ERP crossing shown in each row. Use **Adjust date and time** for custom starts and **Compare nearby times and routes** for the comparison table. Journey details and route timelines also offer **Plan**. Use **Edit crossing times** to try temporary changes and **How this was calculated** to see rates and schedule change times.

The planner uses verified tariffs and reprices recorded trips one by one. It requires at least three matching drives before showing a typical cost or an observed savings claim. Travel times give more weight to recent drives and drives near your selected Singapore time. The planner labels broader estimates when the same day type has too little history. In journey details, open **Learning progress** to check how closely past estimates matched completed drives. Each drive is checked using only comparable history already complete at its start. The check runs locally when opened and stores no new records. Each nearby time uses its own weights and verified tariff. A later departure is recommended only when its displayed estimate is lower and the same matched drives support the saving. The comparison shows each departure time and its estimated arrival or last ERP crossing. Without a saved starting area, you can still use saved travel times or plan from a first gantry shared by the routes.
