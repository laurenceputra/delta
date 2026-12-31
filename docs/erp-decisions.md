# ERP decision record

Read this record before planning a change to live ERP, Drive or related road-match and GPS behavior. The [dashboard UX standard](dashboard-ux.md#erp-states) specifies current display behavior. The [ERP pilot audit](erp-pilot.md) records tariff sources and earlier release decisions.

## Shipped in Delta 2.1.0

### ERP-001 — Conditional turns and readable quotes

**Shipped in `432b419`, qualified by ERP-004 in Delta 2.2.0.** On a reliable directed approach, show up to two explicitly conditional ERP options at the next eligible mapped junction. Keep the stay-on quote when available. Use the mapped ramp and actual merge and clear the option if the driver skips it, the route diverges or GPS becomes unreliable. The layout gives the route, price and countdown clear roles in both views. It preserves the space during a GPS pause on a confirmed mainline, keeps the instruments readable and leaves exits reachable.

This lets a driver distinguish the next turn from the current line of travel. At the westbound PIE fork, CTE southbound and the PIE / Serangoon slip are separate options. A shared gantry appears once when indistinguishable paths reach it, using the combined crossing window. A separately signed turn can show a different tariff outcome for that same gantry.

Regression coverage includes both PIE directions, local-road entry, staying on the mainline, confirmed-ramp handoff, distinct prices at the same gantry, a narrow portrait display and short landscape scrolling. [ERP unit tests](../dist/erp.test.mjs) · [Everyday and Pace browser tests](../scripts/everyday-browser.test.mjs) · [Adaptive layout browser tests](../scripts/adaptive-layout.test.mjs)

### ERP-002 — Verified free, unknown rates and forecast timing

**Shipped in `432b419`; ERP-003 replaces free-only hiding in Delta 2.2.0.** Hide the live strip when all eligible forecasts are verified free and there is no nearby forecast rise to a charge. A quote with an unverified tariff can retain its ETA. Where there is no quote and the confirmed mainline keeps the strip visible, show a checking, paused or unavailable status as appropriate. Price the full arrival window using the tariff effective at the estimated Singapore crossing time. The baseline GPS ETA uses current speed. Supported history can refine the estimate. The smoothed speed is an input to cutoff speed guidance.

When GPS becomes weak or stale, an established mainline quote can continue as a labelled projection with a widening arrival window and speed guidance suspended. Live speed and Pace use the documented last-known hold. A projection resumes fresh quoting after two distinct qualifying fixes on the same directed approach. Optional turn quotes clear on unreliable GPS under ERP-001.

Regression coverage includes the BKE verified-free fixture, unverified tariffs, live CTE GPS pause and recovery, and a forecast window spanning a cutoff. [ERP unit tests](../dist/erp.test.mjs) · [Everyday and Pace browser tests](../scripts/everyday-browser.test.mjs) · [Tariff-source audit](erp-pilot.md#source-access-and-checks)

## Shipped in Delta 2.2.0

### ERP-003 — Explain no-charge and unavailable states

**Shipped in Delta 2.2.0.** Distinguish a verified zero-rate band, a named operating-hours closure, an unverified tariff and the absence of a mapped gantry ahead. Replace ERP-002’s free-only hiding after verified free exhaustion. A truncated or ambiguous graph does not prove the absence of a mapped gantry. Keep a visible ETA for a mapped gantry with an unverified tariff. In both views, prioritize the route or status, then price and countdown, then explanatory context. Use muted green for verified free, neutral styling for unknowns, amber for a verified tariff change and high contrast for a priced estimate. State the meaning in text as well.

Use copy that matches the evidence. For a verified zero-rate band, use **No ERP charge ahead**. For a verified named closure, use **ERP not operating · New Year’s Eve after 13:00 SGT**. For an unverified tariff at a mapped gantry, use **Rate not verified** with its ETA. When reliable directed map coverage shows no gantry ahead in the forecast horizon, use **No mapped ERP gantry ahead**.

**Evidence.** On a northbound CTE drive on 31 December 2026, approximately 17:29–17:32 SGT, the bundled schedule verified zero charge for gantries #51 and #46 after the New Year's Eve 13:00 SGT closure. All 194 recorded states had fresh GPS. Road re-identification windows lasted about 4, 2 and 12 seconds. Those windows could affect ERP display stability. The recording contained no screen evidence to verify what the driver actually saw. A 390 × 844 Chromium replay of all 194 fixes showed the named closure for fixes 2–134 in both views. The speed card stayed in place across all three re-identification windows. The 2.1.0 baseline replay shifted it by 68 px during those windows. [Tariff-source audit](erp-pilot.md#source-access-and-checks)

Regression checks exercise all four states in both views. The New Year’s Eve fixture shows the named closure. A verified zero rate displays as free, a blank tariff retains the ETA, and a confirmed directed approach with no mapped gantry displays a coverage status. [ERP unit tests](../dist/erp.test.mjs) · [BKE, SLE and CTE browser tests](../scripts/everyday-browser.test.mjs)

### ERP-004 — Stabilize optional routes and countdowns through ambiguity

**Shipped in Delta 2.2.0.** Hold the instruments steady while road identification is uncertain. Hold qualified optional context for up to five seconds on the same directed approach while the turn remains ahead. Require two distinct reliable matching fixes before switching or restoring options after ambiguity. Hold a verified closure explanation through up to 15 seconds of fresh road re-identification while its scope still applies. Clear held context on confirmed divergence or a passed turn. Smooth only the displayed countdown of a stable verified quote and use the raw arrival window for tariffs. Reset smoothing on changed tariffs, uncertainty, route or gantry changes, and recovery. Use ERP-003's drive observations as a regression scenario, with a browser capture or visible-state assertions to verify the display.

Regression checks distinguish fresh-GPS road re-identification from weak or stale GPS. They verify qualified holds, two distinct fixes on recovery, skipped turns, immediate tariff cutoff changes and reserved instrument placement in Everyday and Pace. [ERP unit tests](../dist/erp.test.mjs) · [CTE and PIE browser tests](../scripts/everyday-browser.test.mjs)

## Maintain this record

Assign the next unused `ERP-NNN` ID when recording a decision. Give it a short title, status, rationale and evidence, and link the affected criteria and tests. Record a decision as soon as it is approved, even if implementation will follow later. Use **Proposed**, **Approved** (indicate pending implementation or release), **Shipped**, **Superseded** or **Rejected**. When a decision ships, record its release or revision and verification. Keep older entries and link both IDs when a new decision supersedes one. Record why a decision changed. Summarize diagnostics evidence and its limits without adding raw recordings to the repository.
