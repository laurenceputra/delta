import { roadLengthM } from './engine.js';

export const VEHICLE_CLASSES = {
  car: { label: 'Passenger car / taxi / light goods vehicle', factor: 1 },
  motorcycle: { label: 'Motorcycle', factor: 0.5 },
  heavy: { label: 'Heavy goods vehicle / small bus', factor: 1.5 },
  veryHeavy: { label: 'Very heavy goods vehicle / big bus', factor: 2 },
};

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SGT_OFFSET = 8 * 60 * MINUTE;
const HORIZON_SECONDS = 15 * 60;
const HORIZON_M = 10_000;
const JUNCTION_HORIZON_M = 2_000;
const CLOSE_SECONDS = 120;
const MATCHED_ENDPOINT_TOLERANCE_M = 0.05;
export const GPS_HOLD_MS = 5000;
const BUFFER_MS = 10_000;

function singaporeDay(time) {
  const day = Math.floor((time + SGT_OFFSET) / DAY) * DAY;
  const local = new Date(day);
  return { start: day - SGT_OFFSET, date: local.toISOString().slice(0, 10), weekday: local.getUTCDay() };
}

function weekdayForDate(snapshot, date) {
  return snapshot.weekdayRevisions?.findLast(revision => date >= revision.from)?.weekday ?? snapshot.weekday;
}

export function hasErpCoverage(snapshot, time) {
  if (!Number.isFinite(time)) return false;
  const {date} = singaporeDay(time);
  return date >= snapshot.from && date <= snapshot.through;
}

export function erpNeedsReview(snapshot, time) {
  return !!snapshot.reviewFrom && hasErpCoverage(snapshot, time) && singaporeDay(time).date >= snapshot.reviewFrom;
}

export const ERP_REVIEW_MESSAGE = 'Check current LTA rates';

// For forecasts, distinguish a specifically unconfirmed tariff from a blank cell.
function windowRateAt(snapshot, key, vehicle, time) {
  const factor = Object.hasOwn(VEHICLE_CLASSES, vehicle) ? VEHICLE_CLASSES[vehicle].factor : null;
  if (!Number.isFinite(time) || !factor) return undefined;
  const { start, date, weekday } = singaporeDay(time);
  if (date < snapshot.from || date > snapshot.through) return undefined;
  const bands = weekdayForDate(snapshot, date);
  if (!Object.hasOwn(bands, key)) return undefined;
  const minute = (time - start) / MINUTE;
  if (weekday === 0 || weekday === 6 || snapshot.holidays.includes(date) ||
      (snapshot.shortEves.includes(date) && minute >= 780)) return 0;
  const cents = bands[key].find(([from, to]) => minute >= from && minute < to)?.[2];
  if (cents===null) return null;
  return Number.isInteger(cents) && cents >= 0 ? Math.round(cents * factor) : undefined;
}

export function rateAt(snapshot, key, vehicle, time) {
  return windowRateAt(snapshot,key,vehicle,time) ?? null;
}

function inspectWindow(snapshot, key, vehicle, earliest, latest, maxWindowMs=HORIZON_SECONDS*1000) {
  if (!Number.isFinite(earliest) || !Number.isFinite(latest) || latest < earliest ||
      latest - earliest > maxWindowMs) return null;
  const first = windowRateAt(snapshot, key, vehicle, earliest);
  const values = [first ?? null];
  let hasUnconfirmedRate = first === null;
  const changes = [];
  for (let time = (Math.floor(earliest / MINUTE) + 1) * MINUTE; time <= latest; time += MINUTE) {
    const rate = windowRateAt(snapshot, key, vehicle, time);
    const cents = rate ?? null;
    hasUnconfirmedRate ||= rate === null;
    if (cents !== values.at(-1)) {
      changes.push({ time, before: values.at(-1), after: cents });
      values.push(cents);
    }
  }
  const hasVerifiedRate = values.some(value => value !== null);
  const price = values.includes(null) ? null :
    { min: Math.min(...values), max: Math.max(...values), changes };
  return { hasVerifiedRate, hasUnconfirmedRate, price, changes };
}

export function quoteWindow(snapshot, key, vehicle, earliest, latest, maxWindowMs) {
  return inspectWindow(snapshot, key, vehicle, earliest, latest, maxWindowMs)?.price ?? null;
}

export function repriceErp(snapshot, quote, now, vehicle) {
  const {earliest,latest}=quote.arrivalWindow;
  const key=quote.gantry.rateKey;
  const price=quoteWindow(snapshot,key,vehicle,earliest,latest,quote.history?.only ? 7200_000 : undefined);
  const center=now+quote.etaSeconds*1000;
  const near=price && inspectWindow(snapshot,key,vehicle,Math.max(now,center-120_000),center+120_000);
  const nextChange=price?.changes[0] ?? near?.changes.filter(change=>change.time>now &&
    change.before!=null && change.after!=null &&
    quoteWindow(snapshot,key,vehicle,Math.min(earliest,change.time-1),Math.max(latest,change.time)))
    .sort((a,b)=>Math.abs(a.time-center)-Math.abs(b.time-center))[0];
  return {...quote,price,nextChange,close:quote.etaSeconds<=CLOSE_SECONDS};
}

export function projectErp(snapshot, quote, now, vehicle) {
  const elapsed = Math.max(0, now - quote.observedAt);
  const etaSeconds = Math.max(0, quote.etaSeconds - elapsed / 1000);
  // Inflate the source-time window as speed and progress become less certain.
  const earliest = quote.arrivalWindow.earliest - elapsed * .5;
  const latest = quote.arrivalWindow.latest + elapsed * .5;
  const window = earliest > now ? quoteWindow(snapshot, quote.gantry.rateKey, vehicle, earliest, latest,
    quote.history?.only ? 7200_000 : undefined) : null;
  const scheduledCents = window ? null : rateAt(snapshot, quote.gantry.rateKey, vehicle, now);
  let nextChange = window?.changes.find(change =>
    change.time > now && change.before != null && change.after != null);
  const cachedCutoff = quote.nextChange?.time;
  if (!nextChange && window && cachedCutoff > Math.max(now,earliest) &&
      quoteWindow(snapshot,quote.gantry.rateKey,vehicle,earliest,cachedCutoff,quote.history?.only ? 7200_000 : undefined)) {
    const before = rateAt(snapshot, quote.gantry.rateKey, vehicle, cachedCutoff - 1);
    const after = rateAt(snapshot, quote.gantry.rateKey, vehicle, cachedCutoff);
    if (before != null && after != null && before !== after) nextChange = {time:cachedCutoff, before, after};
  }
  return { ...quote, etaSeconds, close: etaSeconds <= CLOSE_SECONDS,
    price: window || null, scheduledCents, nextChange,
    arrivalWindow: { earliest, latest }, guidance:null, peek:null, projected:true };
}

function joiningApproach(tracker, ramp, transition) {
  if (transition.classification !== 'joining' || !transition.boundary || !transition.toRoadId ||
      transition.candidatePaths.some(path => path.kind !== 'joining' || path.toRoadId !== transition.toRoadId)) return null;
  const routes = transition.candidatePaths.map(path => {
    const index = path.linkIds.indexOf(ramp.road.id);
    return index >= 0 ? path.linkIds.slice(index) : [];
  });
  const links = routes[0];
  if (!links?.length || routes.some(route =>
    route.length !== links.length || route.some((id, i) => id !== links[i]))) return null;
  const road = tracker.byId.get(transition.toRoadId);
  const path = [...links.map(id => tracker.routeById.get(id)), road];
  if (!road || !tracker.isMainline(road) || path.some(link => !link)) return null;
  const entry = tracker.rampEntryAt(road, transition.boundary.coordinate);
  if (!Number.isFinite(entry)) return null;
  const distance = tracker.pathTravel(path, ramp.match.alongM, entry);
  if (!Number.isFinite(distance) || distance < 0) return null;
  return { road, entry, distance, links };
}

// Follow a unique directed mainline, optionally from a confirmed joining link.
function* gantriesAhead(tracker, state, gantries, accuracyM, now, allowUncertainCrossing = false, horizonM=HORIZON_M, onSearched, coverageM=horizonM) {
  const ramp = tracker.lastRampFix;
  let joining;
  if (state?.acceptedFix && state.gpsStatus === 'fresh' && !state.candidateRoad &&
      tracker.rampTransition?.confidence === 'confirmed' && ramp &&
      ramp.time === now && accuracyM > 0 && accuracyM <= 12 &&
      ramp.match.distanceM <= 8 && !ramp.road.tunnel && tracker.rampLinks?.has(ramp.road.id)) {
    const candidates = gantries.filter(g => g.ramp && g.roadId === ramp.road.id)
      .sort((a,b) => a.atM-b.atM);
    for (const gantry of candidates) {
      const distanceM = gantry.atM-ramp.match.alongM;
      if (Math.abs(distanceM) <= accuracyM) return null;
      if (distanceM > accuracyM && distanceM <= horizonM)
        yield { gantry, distanceM, exitFirst:false, path:[], ref:gantry.ref };
    }
    joining = joiningApproach(tracker, ramp, tracker.rampTransition);
    if (!joining) return null;
  }
  if (!joining && (state?.status !== 'tracking' || state.confidence !== 'high' ||
      state.gpsStatus !== 'fresh' || state.inTunnel || state.provisional ||
      state.acceptedFix !== true || !Number.isFinite(state.alongM) ||
      !Number.isFinite(accuracyM) || accuracyM <= 0 || accuracyM > 20)) return null;
  yield* mainlineGantries(tracker, gantries, joining?.road ?? tracker.byId.get(state.road?.id),
    joining?.entry ?? state.alongM, joining?.distance ?? 0, accuracyM, allowUncertainCrossing,
    horizonM, joining, onSearched, coverageM);
}

function* mainlineGantries(tracker, gantries, road, alongM, base, accuracyM,
  allowUncertainCrossing, horizonM, joining, onSearched, coverageM=horizonM) {
  const ref = road?.ref;
  if (!ref) return null;
  const matchedLength = road.lengthM || roadLengthM(road);
  if (!Number.isFinite(matchedLength) || alongM < 0 ||
      alongM > matchedLength + MATCHED_ENDPOINT_TOLERANCE_M) return null;
  const matchedEntry = Math.min(alongM, matchedLength);
  let entry = matchedEntry;
  const seen = new Set(), path = [];
  let firstExit = Infinity;
  while (ref && road?.ref === ref && tracker.isMainline(road) && !seen.has(road.id) && base <= horizonM) {
    const length = road.lengthM || roadLengthM(road);
    if (!Number.isFinite(entry) || entry < 0 || entry > length) return null;
    path.push({ road, entry, end: length });
    seen.add(road.id);
    for (const exit of road.exits || []) {
      const offset = exit.atM ?? exit.offsetM ?? exit.distanceM ?? exit.positionM;
      const distance = base + offset - entry;
      if (distance > 0) firstExit = Math.min(firstExit, distance);
    }
    const candidates = gantries.filter(g => !g.ramp && g.roadId === road.id && g.direction === road.direction &&
      g.atM >= 0 && g.atM <= length).sort((a, b) => a.atM - b.atM);
    for (const gantry of candidates) {
      const distanceM = base + gantry.atM - entry;
      // A gantry inside position uncertainty might already have been crossed.
      if (Math.abs(distanceM) <= accuracyM) {
        const overlaps = candidates.filter(candidate => Math.abs(base + candidate.atM - entry) <= accuracyM);
        if (!allowUncertainCrossing) return null;
        yield { gantry, distanceM, uncertainCrossing:true, uniqueCrossing:overlaps.length === 1 };
        if (overlaps.length !== 1) return null;
        continue;
      }
      if (distanceM < 0) continue;
      if (distanceM > coverageM) onSearched?.();
      if (distanceM > horizonM) return null;
      if (candidates.some(g => g !== gantry && g.atM === gantry.atM)) return null;
      yield { gantry, distanceM, exitFirst: firstExit < distanceM,
        path:[...path.slice(0,-1), {...path.at(-1),end:gantry.atM}], ref, joining:joining?.links, rampRemainingM:joining?.distance };
    }
    base += length - entry;
    const next = tracker.successors(road).filter(r => r.ref === ref && tracker.isMainline(r));
    if (base>=coverageM) onSearched?.();
    if (base>=horizonM) return null;
    if (next.length !== 1) return null;
    const pathRoads = [...path.map(p => p.road), next[0]];
    entry = tracker.pathEntryAt(pathRoads, pathRoads.length - 1, matchedEntry);
    if (!Number.isFinite(entry)) return null;
    road = next[0];
  }
  return null;
}

// Only a fully verified free arrival window can support a named closure.
export function erpClosure(snapshot, {earliest,latest}) {
  const {date,start} = singaporeDay(earliest);
  if (!hasErpCoverage(snapshot,earliest) || !snapshot.shortEves.includes(date) ||
      earliest < start+780*MINUTE || latest>=start+DAY) return null;
  const name = date.endsWith('-12-31') ? 'New Year’s Eve' :
    date.endsWith('-12-24') ? 'Christmas Eve' : 'Scheduled closure';
  return {reason:name+' after 13:00 SGT', until:start+DAY};
}

export function displayErpCountdown(previous, quote, sourceTime) {
  const raw = quote.etaSeconds;
  const cents = quote.price?.min;
  const smooth = cents != null && quote.price.min===quote.price.max && !quote.nextChange &&
    !quote.projected && quote.latestEtaSeconds==null && raw>0;
  if (!smooth || !previous || previous.cents!==cents || sourceTime<previous.sourceTime)
    return {seconds:raw,sourceTime,cents:smooth?cents:null};
  if (sourceTime===previous.sourceTime) return previous;
  const elapsed = (sourceTime-previous.sourceTime)/1000;
  if (elapsed>=2) return {seconds:raw,sourceTime,cents};
  const expected = Math.max(0,previous.seconds-elapsed);
  const delta = expected-raw;
  const seconds = raw+Math.max(-4,Math.min(4,delta*Math.exp(-elapsed/2)));
  return {seconds,sourceTime,cents};
}

export function nextGantry(tracker, state, gantries, accuracyM, now, horizonM) {
  return gantriesAhead(tracker, state, gantries, accuracyM, now,false,horizonM).next().value ?? null;
}

// Deliberately conservative with mapped speed zones: all approach segments need
// an explicit identical limit, and roads with zone overrides are ineligible.
export function approachLimit(path) {
  const limits = new Set();
  for (const { road } of path) {
    if (road.speedLimits?.length || road.tunnel || road.speedLimitSource !== 'OSM maxspeed tag' ||
        !Number.isFinite(road.speedLimit) || road.speedLimit <= 0 || road.speedLimit > 90) return null;
    limits.add(road.speedLimit);
  }
  return limits.size === 1 ? [...limits][0] : null;
}

export function lowerAverage({ now, distanceM, accuracyM, speedKmh, smoothedSpeedKmh = speedKmh, limitKmh, cutoff, rateWindow }) {
  if (![now, distanceM, accuracyM, speedKmh, smoothedSpeedKmh, limitKmh].every(Number.isFinite) ||
      accuracyM <= 0 || distanceM <= accuracyM || speedKmh <= 0 || cutoff?.after == null ||
      cutoff?.before == null || cutoff.after >= cutoff.before || cutoff.time <= now) return null;
  const arrivalBound = (distanceM - accuracyM) * 3600 / (cutoff.time + BUFFER_MS - now);
  // Avoid asking for a reduction if either reading already clears the cutoff buffer.
  if (arrivalBound >= Math.min(speedKmh, smoothedSpeedKmh)) return null;
  const average = Math.floor(Math.min(arrivalBound, limitKmh));
  if (average <= 0 || average < Math.min(smoothedSpeedKmh - 10, 60)) return null;
  const early = now + (distanceM - accuracyM) * 3600 / average;
  const late = now + (distanceM + accuracyM) * 3600 / average;
  const quote = rateWindow(early, late);
  if (early < cutoff.time + BUFFER_MS || quote?.min !== cutoff.after || quote?.max !== cutoff.after) return null;
  return average;
}

export function cutoffGuidance({now,distanceM,accuracyM,speedKmh,smoothedSpeedKmh,limitKmh,cutoff,rateWindow}) {
  if (!cutoff || !Number.isFinite(limitKmh) || cutoff.time <= now ||
      distanceM <= accuracyM) return null;
  if (cutoff.after < cutoff.before) {
    const average = lowerAverage({now,distanceM,accuracyM,speedKmh,smoothedSpeedKmh,limitKmh,cutoff,rateWindow});
    return average===null ? null : { kind:'slower', average, lane:average<70 };
  }
  if (cutoff.before >= cutoff.after || distanceM*3.6/speedKmh > CLOSE_SECONDS) return null;
  const duration = cutoff.time-now;
  // Crossing exactly at the cutoff incurs the new tariff.
  const optimistic = (distanceM-accuracyM)*3600/duration;
  const average = Math.floor(optimistic)+1;
  if (optimistic >= limitKmh) return {kind:'unreachable',average,limitKmh};
  const conservative = Math.floor((distanceM+accuracyM)*3600/duration)+1;
  return conservative <= limitKmh ? {kind:'earlier',average:conservative} : null;
}

function canSkipUncertainCrossing(snapshot, {gantry,distanceM}, vehicle, accuracyM, now, speedKmh) {
  const key = gantry.rateKey;
  if (snapshot.reviewStatus !== 'approved' || !Object.hasOwn(VEHICLE_CLASSES,vehicle) ||
      typeof key !== 'string' || !key ||
      !/^\d{4}-\d{2}-\d{2}$/.test(snapshot.from) || !/^\d{4}-\d{2}-\d{2}$/.test(snapshot.through) ||
      !Array.isArray(snapshot.holidays) || !Array.isArray(snapshot.shortEves)) return false;
  const center = now + distanceM * 3600 / speedKmh;
  const uncertainty = Math.max(5000,(Math.abs(distanceM)*.15 + accuracyM) * 3600 / speedKmh);
  const earliest = center - uncertainty;
  const latest = center + uncertainty;
  if (!hasErpCoverage(snapshot,earliest) || !hasErpCoverage(snapshot,latest)) return false;
  const first = singaporeDay(earliest);
  const last = singaporeDay(latest);
  if (first.date!==last.date) return false;
  const bands = weekdayForDate(snapshot,last.date)[key];
  if (!Array.isArray(bands) || !bands.length) return false;
  let previousEnd = 0;
  let hasPricedBand = false;
  for (const band of bands) {
    if (!Array.isArray(band) || band.length !== 3) return false;
    const [from,to,cents] = band;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < previousEnd || to <= from || to > 1440 ||
        (cents !== null && (!Number.isInteger(cents) || cents < 0))) return false;
    previousEnd = to;
    hasPricedBand ||= cents !== null;
  }
  const window = hasPricedBand && inspectWindow(snapshot,key,vehicle,earliest,latest);
  return window?.hasVerifiedRate === false && !window.hasUnconfirmedRate;
}

export function forecastErp(options) {
  const { tracker, state, snapshot, accuracyM, now, speedKmh } = options;
  if (!Number.isFinite(speedKmh) || speedKmh<10) return null;
  let searched = false;
  const horizon = Math.min(HORIZON_M,speedKmh/3.6*HORIZON_SECONDS);
  const ahead = gantriesAhead(tracker,state,snapshot.gantries,accuracyM,now,true,HORIZON_M,()=>{ searched=true; },horizon);
  return priceForecast({...options,onNoGantry:()=>{if (searched) options.onNoGantry?.();}},ahead);
}

function priceForecast({ snapshot, accuracyM, now, speedKmh, smoothedSpeedKmh, vehicle,
  onUncertainCrossing, onFreeExhaustion, onNoGantry }, ahead, branch = false) {
  if (!Number.isFinite(now) || !Number.isFinite(speedKmh) || speedKmh < 10) return null;
  if (!hasErpCoverage(snapshot,now) && !hasErpCoverage(snapshot,now+HORIZON_SECONDS*1000)) return null;
  const skippedGantries = [];
  let fallback = null;
  let lastFreeDistance = -Infinity;
  const freeClosures = [];
  let skippedUncertainCrossing = false;
  const etaFor = candidate => candidate.distanceM * 3.6 / speedKmh;
  function arrival(candidate) {
    const eta = etaFor(candidate);
    const arrive = now + eta * 1000;
    // A current-speed estimate, not a prediction of congestion.
    const uncertainty = Math.max(5000, (eta * .15 + accuracyM * 3.6 / speedKmh) * 1000);
    return { earliest: Math.max(now, arrive - uncertainty), latest: arrive + uncertainty };
  }
  function rates(candidate, { earliest, latest }) {
    return inspectWindow(snapshot, candidate.gantry.rateKey, vehicle, earliest, latest);
  }
  const closePair = (first, second) => !!second &&
    second.distanceM - first.distanceM <= 1500 &&
    etaFor(second) - etaFor(first) <= CLOSE_SECONDS &&
    etaFor(second) <= HORIZON_SECONDS;
  for (const next of ahead) {
    if (next.uncertainCrossing) {
      const center = now+next.distanceM*3600/speedKmh;
      const margin = Math.max(5000,(Math.abs(next.distanceM)*.15+accuracyM)*3600/speedKmh);
      const crossingWindow = {earliest:center-margin,latest:center+margin};
      const closure = next.uniqueCrossing && erpClosure(snapshot,crossingWindow);
      if (closure && rates(next,crossingWindow)?.price?.max===0) {
        lastFreeDistance=next.distanceM;
        freeClosures.push(closure);
        continue;
      }
      if (!next.uniqueCrossing || skippedUncertainCrossing ||
          !canSkipUncertainCrossing(snapshot,next,vehicle,accuracyM,now,speedKmh)) {
        onUncertainCrossing?.();
        return null;
      }
      skippedUncertainCrossing = true;
      skippedGantries.push(next.gantry);
      continue;
    }
    const etaSeconds = next.distanceM * 3.6 / speedKmh;
    if (etaSeconds > HORIZON_SECONDS) break;
    const close = etaSeconds <= CLOSE_SECONDS;
    const arrive = now + etaSeconds * 1000;
    const arrivalWindow = arrival(next);
    const window = rates(next, arrivalWindow);
    const price = window?.price ?? null;
    const rateWindow = (earliest,latest) => quoteWindow(snapshot,next.gantry.rateKey,vehicle,earliest,latest);
    const near = price && inspectWindow(snapshot,next.gantry.rateKey,vehicle,
      Math.max(now,arrive-120_000),arrive+120_000);
    const nearbyChanges = near?.changes
      .filter(change=>change.before!==null && change.after!==null && change.time>now &&
        rateWindow(Math.min(arrivalWindow.earliest,change.time-1),Math.max(arrivalWindow.latest,change.time)))
      .sort((a,b)=>Math.abs(a.time-arrive)-Math.abs(b.time-arrive));
    const freeRise = price?.max === 0 && nearbyChanges?.find(change=>
      change.time > arrivalWindow.latest && change.before === 0 && change.after > 0);
    if (price?.max === 0 && !freeRise) {
      lastFreeDistance = next.distanceM;
      freeClosures.push(erpClosure(snapshot,arrivalWindow));
      continue;
    }
    const cutoff = price && (freeRise || window.changes[0] || nearbyChanges?.[0]);
    const nextChange = cutoff || undefined;
    const guidance = !branch && cutoff && cutoff.time>now && !next.gantry.ramp && !next.joining && !skippedGantries.length &&
      !(price.min===price.max && ((cutoff.after<cutoff.before && arrive>=cutoff.time) ||
      (cutoff.before<cutoff.after && arrive<cutoff.time))) ?
      cutoffGuidance({now,distanceM:next.distanceM,accuracyM,speedKmh,smoothedSpeedKmh,
        limitKmh:approachLimit(next.path),cutoff,rateWindow}) : null;
    const result = { ...next, etaSeconds, close, price, nextChange, guidance, arrivalWindow, observedAt:now,
      skippedGantries:[...skippedGantries] };
    if (price) {
      if (branch) return result;
      if (skippedGantries.length) {
        if (!skippedUncertainCrossing && skippedGantries.length === 1 &&
            fallback.distanceM > lastFreeDistance && closePair(fallback, next))
          result.peek = { kind:'before', gantry:fallback.gantry };
      } else {
        const following = ahead.next().value;
        if (following && !following.uncertainCrossing && closePair(next, following)) {
          const secondPrice = rates(following, arrival(following))?.price;
          if (secondPrice?.max > 0) result.peek = { kind:'then', gantry:following.gantry,
            price:secondPrice, exitFirst:following.exitFirst,
            gapSeconds:etaFor(following)-etaSeconds };
        }
      }
      return result;
    }
    fallback ??= result;
    // An explicit uncertainty can conceal a charge, even when no part is verified.
    if (!window || window.hasVerifiedRate || window.hasUnconfirmedRate) return skippedUncertainCrossing ? null : result;
    skippedGantries.push(next.gantry);
  }
  if (!skippedUncertainCrossing && !fallback) {
    if (freeClosures.length) {
      const first = freeClosures[0];
      onFreeExhaustion?.(first && freeClosures.every(item=>item?.reason===first.reason && item.until===first.until) ? first : null);
    } else onNoGantry?.();
  }
  return skippedUncertainCrossing ? null : fallback;
}


function* branchGantries(tracker, gantries, route, linkIds, alongM, approachM, accuracyM) {
  const links = linkIds.map(id => tracker.routeById.get(id));
  if (!links.length || links.some(link => !link || !tracker.rampLinks.has(link.id))) return;
  for (const [index, link] of links.entries()) {
    const candidates = gantries.filter(g => g.ramp && g.roadId === link.id).sort((a,b) => a.atM-b.atM);
    for (const gantry of candidates) {
      // pathTravel rejects a target behind the start; tolerate passed gantries on the current link.
      const distance = approachM + (index===0 ? gantry.atM-alongM :
        tracker.pathTravel(links.slice(0,index+1),alongM,gantry.atM));
      if (!Number.isFinite(distance) || distance > HORIZON_M) return;
      if (Math.abs(distance)<=accuracyM) return;
      if (distance>accuracyM) yield {gantry,distanceM:distance,ref:gantry.ref,path:[],
        branchPath:linkIds.slice(0,index+1).join(',')};
    }
  }
  const road = tracker.byId.get(route.toRoadId);
  if (!tracker.isMainline(road)) return;
  const entry = tracker.rampEntryAt(road,route.endCoordinate);
  if (!Number.isFinite(entry)) return;
  const path = [...links,road];
  const mappedEntry = tracker.pathEntryAt(path,links.length,alongM);
  if (!Number.isFinite(mappedEntry) || !tracker.edges.get(links.at(-1).id)?.has(road.id)) return;
  // Older joining edges have no stored entry offset. Count only the links in that case.
  const remaining = mappedEntry===0 && entry>0 ?
    tracker.pathTravel(links,alongM,links.at(-1).lengthM || roadLengthM(links.at(-1))) :
    tracker.pathTravel(path,alongM,entry);
  const distance = approachM + remaining;
  if (!Number.isFinite(distance) || distance>HORIZON_M) return;
  for (const candidate of mainlineGantries(tracker,gantries,road,entry,distance,accuracyM,false,HORIZON_M))
    yield {...candidate,branchPath:[...linkIds,road.id,entry].join(',')};
}

function branchDestination(tracker, route, gantry) {
  const target = tracker.routeById.get(route.toRoadId);
  const direction = {N:'northbound',S:'southbound',E:'eastbound',W:'westbound'};
  if (tracker.isMainline(target) && target.ref)
    return [target.ref,direction[target.travelDirection || target.direction]].filter(Boolean).join(' ');
  return target?.name || tracker.routeById.get(gantry.roadId)?.destination?.split(';')[0] || gantry.location;
}

function sharedBranchDestination(tracker, route, gantry) {
  const slip = gantry.location?.match(/\bslip to (.+)$/i)?.[1];
  if (slip) return slip+' slip';
  const sign = tracker.routeById.get(gantry.roadId)?.destination?.replaceAll(';',' / ');
  if (sign) return sign+' slip';
  return branchExitName(tracker,route);
}

function branchExitName(tracker, route) {
  const firstLink = tracker.routeById.get(route.linkIds[0]);
  const exit = tracker.routeById.get(route.fromRoadId)?.exits?.find(exit=>exit.id===firstLink.id);
  const exitName = firstLink.destination?.split(';')[0] || exit?.name || exit?.ref || firstLink.name;
  return exitName ? exitName+' exit' : 'this ramp';
}

function mergeBranchOptions(options, snapshot, vehicle) {
  options.sort((a,b)=>a.etaSeconds-b.etaSeconds);
  const first = options[0];
  if (options.length===1) return first;
  const earliest = Math.min(...options.map(option=>option.arrivalWindow.earliest));
  const latest = Math.max(...options.map(option=>option.arrivalWindow.latest));
  const latestEtaSeconds = options.at(-1).etaSeconds;
  return {...first,latestEtaSeconds,close:latestEtaSeconds<=CLOSE_SECONDS,nextChange:undefined,
    arrivalWindow:{earliest,latest},price:quoteWindow(snapshot,first.gantry.rateKey,vehicle,earliest,latest)};
}

/** Price the next mapped fork from reliable directed evidence. Each option is its own route. */
export function forecastBranchErp({snapshot,tracker,state,accuracyM,now,speedKmh,vehicle,primaryQuote}) {
  const request = {snapshot,accuracyM,now,speedKmh,vehicle};
  if (state?.acceptedFix !== true || state.gpsStatus!=='fresh' || state.candidateRoad || state.provisional ||
      state.inTunnel || state.confidence==='low' || state.recovery || !Number.isFinite(speedKmh) || speedKmh<10 ||
      !Number.isFinite(accuracyM) || accuracyM<=0 || accuracyM>20) return [];
  const matched = tracker.routeById.get(state.road?.id);
  if (!matched || state.visualRoad?.id!==matched.id) return [];
  const forks = new Map();
  const addRoute = (route, linkIds, alongM, approachM) => {
    const key = route.fromRoadId+':'+route.linkIds[0];
    if (!forks.has(key)) forks.set(key,{approachM, routes:[]});
    forks.get(key).routes.push({route,linkIds,alongM});
  };
  const ramp = tracker.lastRampFix;
  const transition = tracker.rampTransition;
  const onRamp = tracker.rampLinks.has(matched.id);
  if (onRamp) {
    if (ramp?.time!==now || ramp.road.id!==matched.id || ramp.match.distanceM>8 || accuracyM>12 ||
        matched.tunnel || !transition?.candidatePaths.length) return [];
    for (const route of transition.candidatePaths) {
      const index = route.linkIds.indexOf(matched.id);
      if (index>=0) addRoute(route,route.linkIds.slice(index),ramp.match.alongM,0);
    }
  } else {
    const mainline = tracker.isMainline(matched);
    if (mainline ? state.status!=='tracking' || state.confidence!=='high' :
        state.status!=='local' || !state.matchDirection || !(state.matchedDistanceM<=10)) return [];
    const horizon = Math.min(JUNCTION_HORIZON_M,speedKmh/3.6*HORIZON_SECONDS);
    const seen = new Set();
    let road=matched, alongM=state.alongM, distance=0;
    while (road && Number.isFinite(alongM) && distance<horizon && !seen.has(road.id)) {
      seen.add(road.id);
      for (const route of tracker.rampPathsBySource.get(road.id) || []) {
        if (mainline ? route.kind==='joining' : route.kind!=='joining') continue;
        const start = tracker.rampEntryAt(road,route.startCoordinate);
        if (!Number.isFinite(start) || !route.linkIds.length) continue;
        const direction = mainline ? 1 : state.matchDirection;
        const toFork = direction*(start-alongM);
        const approachM = distance+toFork;
        if (toFork>=0 && approachM>accuracyM && approachM<horizon) addRoute(route,route.linkIds,0,approachM);
      }
      if (!mainline) break;
      const successors = tracker.successors(road).filter(next => next.ref===road.ref &&
        next.direction===road.direction && tracker.isMainline(next));
      if (successors.length!==1) break;
      distance += (road.lengthM || roadLengthM(road))-alongM;
      alongM = tracker.pathEntryAt([road,successors[0]],1,0);
      road = successors[0];
    }
  }
  const ordered = [...forks.values()].sort((a,b) => a.approachM-b.approachM);
  const relevantForks = onRamp ? [{approachM:0,routes:ordered.flatMap(fork=>fork.routes)}] : ordered;
  for (const {approachM,routes} of relevantForks) {
    const byCrossing = new Map();
    for (const {route,linkIds,alongM} of routes) {
      const candidates = branchGantries(tracker,snapshot.gantries,route,linkIds,alongM,approachM,accuracyM);
      const quote = priceForecast(request,candidates,true);
      if (!quote || onRamp && quote.gantry.id===primaryQuote?.gantry.id) continue;
      const destination = branchDestination(tracker,route,quote.gantry);
      const crossing = quote.gantry.id+':'+quote.branchPath;
      const existing = byCrossing.get(crossing);
      if (existing) {
        existing.destinations.add(destination);
      } else {
        byCrossing.set(crossing,{quote,route,destinations:new Set([destination])});
      }
    }
    if (byCrossing.size) {
      const byLabel = new Map();
      for (const {quote,route,destinations} of byCrossing.values()) {
        const label = quote.gantry.id===primaryQuote?.gantry.id ? branchExitName(tracker,route) :
          destinations.size===1 ? [...destinations][0] : sharedBranchDestination(tracker,route,quote.gantry);
        if (!byLabel.has(label)) byLabel.set(label,[]);
        byLabel.get(label).push({...quote,approachM,onRamp,branchDestination:label});
      }
      const options = [];
      for (const sameLabel of byLabel.values()) {
        if (sameLabel.some(option=>option.gantry.id!==sameLabel[0].gantry.id)) continue;
        const option = mergeBranchOptions(sameLabel,snapshot,vehicle);
        if (option.gantry.id!==primaryQuote?.gantry.id || option.price?.min!==primaryQuote.price?.min ||
            option.price?.max!==primaryQuote.price?.max) options.push(option);
      }
      if (options.length) return options.sort((a,b)=>a.etaSeconds-b.etaSeconds).slice(0,2);
      if ([...byLabel.values()].some(group=>group.some(option=>option.gantry.id!==group[0].gantry.id))) return [];
    }
  }
  return [];
}
