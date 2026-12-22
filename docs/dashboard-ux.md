# Dashboard UX standard

This standard covers Delta’s Everyday and Pace dashboards, ERP lookup and journey comparisons.

## Everyday and Pace

- **Everyday** is the speed-first portrait view. Give ground speed and the current limit the strongest emphasis, with upcoming exits below. Keep pace timing and projected delta in Pace.
- **Pace** uses a single surface with thin dividers. Ground speed and the current limit stay on the left, with session delta on the right. Use a shared left inset for the road heading, ERP, speed and exit list. Align the speed and delta numerals on one baseline. Align the next-exit rows in columns for exit name, distance and projected delta. Projected delta is an estimate at current speed and is shown only when the inputs support it.
- Keep the session strip above ERP when ERP is shown, and place ERP above the main instruments. In compact portrait Pace layouts with reserved ERP space, keep the instruments in place when a visible quote changes to a GPS pause. The CTE browser test verifies this at 412 × 915. Startup and changes to panel visibility can change the layout.
- Show up to three upcoming mapped exits on a confirmed expressway, with three visible rows when all three are available and the exits preference is on. Keep GPS and overspeed warnings visible in both views. Posted limits remain authoritative.
- Save **Show ERP ahead** and **Show upcoming expressway exits** independently on the device. Each setting controls its own panel.
- Pause the live readings immediately on a weak fix or GPS error, or after two seconds without a fresh reliable fix. Show neutral **Last known** speed in both views and any current-session delta in Pace until five seconds after the last reliable source fix. Then replace those numbers with dashes. Suppress live exit projections when paused. Label any retained road, limit and exits as last known. Pace hides retained exit distances during the pause, while Everyday marks visible retained distances as stale.
- Keep dashboard content focused on the current drive. Keep Drive details off the dashboard.

## Navigation and ERP pricing

Drive, ERP and Settings stay available in the bottom navigation above the device safe area. Each destination has a labelled icon and a touch target of at least 44 px. Returning to Drive keeps the selected Everyday or Pace view and the existing location watch and session. Keep the next three exits clear of the navigation.

The initial Park First warning offers two choices. Continue opens Live Drive directly, while browsing ERP opens pricing without requesting location. Tap Drive to start live tracking when idle. Tap the selected Drive destination during a session to resume or explicitly end it. Ending returns to ERP and releases the live watch and screen wake lock. Fresh motion blocks the parked end action. ERP search, schedules and journey comparisons stay available across GPS states without interrupting Drive. Settings contains the demo and return-to-live actions, plus its existing update notice and Escape behavior.

Search by gantry, expressway or direction and save gantries by ID on the device. **Saved only** filters the list to those gantries. The detail view shows the verified rate, its dated Singapore-time band and the next verified change when one is available. **Now** follows Singapore time. A custom date or time and a selected tariff row set the crossing time. Compare saved gantries using an editable crossing time for each included gantry. Deselect a gantry to leave it out of the total while keeping it saved. The total uses the selected vehicle and is unavailable if any rate is unverified. Comparison alternatives are tariff times for those gantries. They do not infer a route or advise how to drive.

**My journeys** is the default ERP view. Use **All gantries** to expand expressways alphabetically and find gantries by direction and travel order. Ramps are grouped separately. Star a gantry directly in the list. Connected favourites can start a journey.

A journey stores its vehicle, selected gantries, repeat days and either a departure time or first crossing time. The timing sheet uses one-minute steps to the first gantry and 15-second steps between gantries. Observed intervals can retain seconds. Linked gantries on the same directed route follow map order. Review other connections and set travel times manually where the map gives no estimate. The comparison uses Singapore time and shows the selected start plus nearby rate changes across all crossings. Temporary dates, offsets or edits do not change a saved journey.

Delta records ERP history on this device from reliable live GPS fixes that bracket reviewed gantries. An observed departure needs a stationary period followed by sustained movement. A later start can leave departure unknown. A confirmed mainline entry and a mapped boundary estimate have separate labels. Estimated boundaries never contribute to confirmed-entry timing. Older departure estimates remain visible and are excluded from automatic timing. Drive History shows source and individual timing from departure, confirmed mainline and preceding gantry when each is available.

My journeys shows sample counts and ranges and uses a typical median only after three observations for a duration. Choose manual or automatic comparison timing separately for each saved journey. Where automatic timing lacks three observations for an input, the saved manual timing for that input is used if available. You can change these preferences without rewriting the saved gantry order or manual intervals.

A saved journey has a primary route and can have named alternatives, including approaches to the same ordered gantries. Manage routes can use a saved origin zone, a confirmed joining link and directed mainline, and an ordered list of expressway and direction checkpoints. Live history keeps only sparse changes of directed expressway and an observed entrance identifier alongside its existing crossing evidence. A shared or incomplete route remains ambiguous when the observations do not separate the alternatives. Route matches use distinct timing samples. Drive History shows the matched route and its source and lets you correct, reassign, or exclude the original observation without creating another drive.

Settings can stop collecting crossings, delete history, or select 30-day or 90-day retention. Origin storage is off by default. After opting in, select a named starting zone with an editable radius, use automatic starting areas, or use no zone. A named zone uses a current reliable GPS location rounded to an approximate center. Uncertain starts that overlap zones stay unassigned, and automatic areas group repeat starts only when their accuracy supports it. Disabling origin storage erases starting locations and zone names. Journey history stores no GPS tracks and is never uploaded. An explicit parked end remains available during weak or stale GPS, and recent evidence of motion blocks it until that evidence expires or a reliable stationary fix replaces it.

## ERP states

| State | Everyday | Pace |
| --- | --- | --- |
| Fresh quote with an exit before the gantry | Lead with “If you stay on [expressway]” so the quote is conditional. | Show the gantry name with “if you stay on [expressway]” and show the relevant cutoff when supported. |
| Weak or missing GPS with an established forecast | Keep the gantry and show “Projected · GPS paused” with the remaining ETA and tariff or schedule fallback. | Keep the same projection in reserved ERP space. Suppress speed guidance. |
| Confirmed joining ramp with a unique directed path | Show the conditional entry projection using the remaining ramp and mainline distance. | Show the same entry projection. Pace timing still follows the normal mainline confirmation rules. |
| Startup before a confirmed joining ramp, mainline or quote | Keep the ERP strip hidden. | Keep the ERP strip hidden. |
| Initial confirmation on a reviewed mainline while the first eligible estimate is pending | Show a compact “Checking ERP ahead” row. | Show a compact “Checking ERP ahead” row. |
| Position uncertainty overlaps a gantry and blocks the quote | Show “Checking ERP ahead” in the space occupied by the previous quote. Clear the prior price, ETA and cutoff. | Keep the same ERP space and instrument positions. Show “Checking ERP ahead” and clear the prior quote. |
| Fresh tracking on a confirmed mainline with ERP enabled and no quote | Show “No ERP estimate available”. | Show “No ERP estimate available”. |
| The forecast finds only verified free gantries within range, with no nearby forecast rise to a charge | Hide the ERP strip. | Hide the ERP strip. |

Keep the exit-first wording in both views even when the exits panel is hidden. Live prices use a verified, dated Singapore tariff. Dates outside its coverage produce no quote, though the unavailable panel can remain visible on a confirmed mainline.

Everyday uses an approximate minute ETA farther out and shows minute-and-second ETA within two minutes. Keep the farther quote compact, with a separate cutoff time when there is a relevant change. The close quote can add supporting detail beneath the price and ETA. Everyday shows a price range when the verified arrival window spans different rates. Pace uses minute-and-second ETA and can show the prices in chronological order with an arrow and the SGT cutoff when a single verified transition applies. When the entire estimated arrival window precedes a relevant price rise, both views show the time between the latest estimated arrival and the cutoff. Show it as soon as the rise is forecast, including beyond two minutes. If the window spans the rise, show the range in Everyday or ordered prices in Pace, with the SGT cutoff. Give the cutoff priority over the second gantry preview. If a lower price starts later, show when it starts. A slower average can be shown beyond two minutes. Use the highest whole-number target that stays below the latest reliable and smoothed speeds and at or below the reliably mapped limit, with a floor of the lesser of 60 km/h and the smoothed current speed minus 10 km/h. Omit the target if either speed already clears the cutoff buffer. Verify the lower tariff over the full target arrival window with the ten-second cutoff buffer. Omit speed guidance on entry projections and GPS pauses.

Skip gantries whose entire arrival window is verified free unless a rise to a charge is forecast near the ETA. Continue within the existing forecast distance and time limits. Omit free-only gantry previews. Use “Free” in a price range, transition or estimate with a cutoff buffer. An unknown rate still follows the usual unverified-rate rules.

An established forecast stays conditional on the confirmed route through weak or missing GPS. Count down the remaining ETA from the last reliable estimate and widen the arrival window with elapsed time. Show a verified amount or range while the window supports it. Show a labelled scheduled rate if the arrival rate cannot be verified and the current tariff is known. Show the verified SGT cutoff, countdown and potential savings when supported. When the projected arrival time passes, show “ETA uncertain” and keep the same gantry. Changing vehicle class reprices the same projection and preserves the GPS recovery check. A projection never records a crossing or advances to another gantry.

Resume fresh quoting after two distinct consecutive reliable fixes at 18 m accuracy or better on the same directed approach. Weaker or interrupted fixes reset the count. Confirmed route divergence and ending Drive clear the projection. The usual 20 m mainline limit applies before a pause. When no projection is available and a confirmed mainline remains, use the GPS pause or unavailable row. Keep independent ERP and exit preferences and the posted-limit warning.

## CTE demo references

The images show both views at the same simulated southbound CTE price transition, with ERP and exits enabled.

| Everyday | Pace |
| --- | --- |
| ![Everyday CTE demo with an ERP quote, large ground speed and three exits](dashboard-ux/cte-everyday.png) | ![Pace CTE demo with the ERP cutoff, side-by-side speed and delta, and three aligned exit rows](dashboard-ux/cte-pace.png) |

To reproduce, use the CTE browser test’s local `dist` preview and demo sequence. Use Chromium with a 412 × 915 viewport, light mode, DPR 1 and service workers blocked. Set the Playwright clock to 8 December 2026, 08:03 SGT as in the test. Choose **Explore demo** in Settings. Reopen Settings, select **CTE**, then close the panel. Leave the car vehicle and both panel preferences enabled. Advance the demo clock by 8 seconds and then 20 seconds. Pause the Playwright clock for both captures so the simulated position stays the same. Capture each view after selecting it and waiting for fonts, with the **DEMO · SIMULATED** label visible. [CTE browser test](../scripts/everyday-browser.test.mjs)
