import { planErp, plannerOrigins } from './erp-planner.js';
import { erpDayType, estimateDriveTimings } from './erp-estimator.js';
import { nextGantry, repriceErp } from './erp.js';
import { approximateOrigin, originZone, overlapsOriginZone, sameApproximateOrigin, sameNearbyPoint } from './erp-origins.js';
import { finishedDrive, journeyRoutes, resolveJourneyRoute, routeCandidates } from './erp-routes.js';

const HORIZON_MS=900_000;
const DEPARTURE_HORIZON_MS=3600_000;
const MAPPED_APPROACH_M=50_000;
const finite=Number.isFinite;

function historicalRoute(journeys, active, preEntry) {
  const evidence=active.routeEvidence;
  if (evidence.conflict) return [];
  const entrance=evidence.entrance ?? active.pendingEntrance;
  const snapshot={...active,routeEvidence:{...evidence,entrance}};
  const candidates=journeys.filter(journey=>!journey.learningDisabled).flatMap(journey=>routeCandidates(journeyRoutes(journey),snapshot)
    .map(({route})=>({journey,route})));
  if (preEntry) return !entrance && (active.zoneId || active.origin) ?
    candidates.filter(({route})=>!route.originZone || route.originZone===active.zoneId) : [];
  return candidates.filter(({route})=>{
    if (route.originZone && route.originZone!==active.zoneId) return false;
    const expected=route.checkpoints ?? [];
    if (!evidence.checkpoints.every((checkpoint,index)=>index>=expected.length || checkpoint===expected[index])) return false;
    if (entrance) return route.entrance===entrance;
    return active.events.length && expected.length && expected.every((checkpoint,index)=>evidence.checkpoints[index]===checkpoint);
  });
}

function sameStart(active,drive) {
  if (active.zoneId) return active.zoneId===drive.zoneId;
  if (active.origin) return !drive.zoneId && sameApproximateOrigin(active.origin,drive.origin);
  return !drive.zoneId && !drive.origin;
}

function mappedApproach(tracker,entrance,gantries,now) {
  const [roadId,linkId]=entrance.split('|');
  const road=tracker.byId.get(roadId);
  if (!road) return null;
  const entries=tracker.rampGraph?.paths?.filter(path=>path.kind==='joining' && path.toRoadId===roadId &&
    path.linkIds?.at(-1)===linkId).map(path=>tracker.rampEntryAt(road,path.endCoordinate)) ?? [0];
  if (!entries.length || entries.some(entry=>!finite(entry) || Math.abs(entry-entries[0])>2)) return null;
  return nextGantry(tracker,{status:'tracking',confidence:'high',gpsStatus:'fresh',
    acceptedFix:true,alongM:entries[0],road},gantries,5,now,MAPPED_APPROACH_M);
}

function durations(drives, journeys, active, route, gantry, anchor, learnedAfter) {
  const values=[], seen=new Set(), origins=[];
  for (const drive of drives) {
    if (!finishedDrive(drive) || !drive.id || drive.id===active.id || seen.has(drive.id) || drive.excluded || drive.vehicle!==active.vehicle ||
        drive.events.at(-1)?.time<learnedAfter || drive.events[0]?.time>=active.openedAt || route.entrance && drive.routeEvidence?.entrance!==route.entrance ||
        !sameStart(active,drive) || anchor.kind==='departure' && ((!active.zoneId && !active.origin) || drive.originRemoved) ||
        active.routeEvidence.checkpoints.some((checkpoint,index)=>drive.routeEvidence.checkpoints?.[index]!==checkpoint)) continue;
    const match=resolveJourneyRoute(journeys,{...drive,routeAssignment:null});
    if (match.route?.routeId!==route.routeId ||
        (drive.routeAssignment && drive.routeAssignment.routeId!==route.routeId)) continue;
    const event=drive.events.find(item=>item.id===gantry);
    if (!event) continue;
    const base=anchor.kind==='gantry' ? drive.events.find(item=>item.id===anchor.id)?.time :
      anchor.kind==='departure' ? drive.departureSource==='observed' && drive.startedAt :
      event.entry?.source==='confirmed-mainline' && event.entry.time;
    const elapsed=event.time-base;
    if (finite(base) && elapsed>0) {
      seen.add(drive.id);
      if (active.origin) origins.push(drive.origin);
      values.push({driveId:drive.id,anchorAt:base,completedAt:drive.endedAt ?? drive.events.at(-1)?.time,
        offsetsSeconds:[elapsed/1000]});
    }
  }
  const compatible=active.zoneId ? sameNearbyPoint : sameApproximateOrigin;
  return origins.some((origin,index)=>origins.slice(index+1).some(other=>!compatible(origin,other))) ? [] : values;
}

function shapedHistory(snapshot, quote, now, vehicle, samples, anchor, historyOnly, retentionDays) {
  const estimate=estimateDriveTimings(samples,{targetAt:anchor.time+(anchor.rampMs ?? 0),
    asOf:now,holidays:snapshot.holidays,retentionDays});
  if (!estimate.weights) return quote;
  const typical=estimate.estimates[0]*1000;
  const durations=estimate.samples.map(sample=>sample.offsetsSeconds[0]*1000);
  const offset=anchor.rampMs ?? 0;
  const center=anchor.time+typical+offset;
  const remaining=center-now;
  if (!(remaining>0 && remaining<=(historyOnly ? DEPARTURE_HORIZON_MS : HORIZON_MS))) return quote;
  const gpsMs=quote.etaSeconds*1000;
  const ratio=remaining/gpsMs;
  if (!historyOnly && (ratio<.5 || ratio>2)) return quote;
  const weight=historyOnly ? 1 : ratio>=.75 && ratio<=1.25 ? .35 : .12;
  const etaMs=historyOnly ? remaining : gpsMs*(1-weight)+remaining*weight;
  const lower=anchor.time+Math.min(...durations)+offset;
  const upper=anchor.time+Math.max(...durations)+offset;
  const guard=Math.max(10_000,typical*.15);
  const earliest=historyOnly ? lower-guard : Math.min(quote.arrivalWindow.earliest,lower-guard);
  const latest=historyOnly ? upper+guard : Math.max(quote.arrivalWindow.latest,upper+guard);
  const historical=repriceErp(snapshot,{...quote,etaSeconds:etaMs/1000,observedAt:now,
    arrivalWindow:{earliest:Math.max(now,earliest),latest},
    history:{count:durations.length,broader:!estimate.sameDay,scope:estimate.scope,confidence:estimate.confidence,source:anchor.kind,only:historyOnly}, guidance:null,peek:null},now,vehicle);
  const drop=historical.nextChange;
  const baselineDrop=quote.nextChange;
  if (!historyOnly && estimate.confidence!=='low' && !quote.joining && quote.guidance?.kind==='slower' && drop &&
      drop.time===baselineDrop?.time && drop.after===baselineDrop.after && drop.before===baselineDrop.before &&
      historical.arrivalWindow.earliest<drop.time) historical.guidance=quote.guidance;
  return historical;
}

export function historicalErp({snapshot,tracker,journeys,evidence,quote,now,vehicle,speedKmh,preEntry=false}) {
  const {active,drives,retentionDays}=evidence ?? {};
  if (!active || active.vehicle!==vehicle || active.events.length>24 || quote?.gantry.ramp) return quote;
  const matches=historicalRoute(journeys,active,preEntry);
  if (!matches.length) return quote;
  const nextIds=new Set(matches.map(({route})=>route.gantries[active.events.length]));
  if (nextIds.size!==1) return quote;
  const [id]=nextIds;
  if (id==null || quote && quote.gantry.id!==id) return quote;
  if (preEntry && (!finite(active.startedAt) || active.events.length)) return quote;
  const forecasts=[];
  for (const match of matches) {
    const {route}=match;
    let basis=quote;
    if (preEntry) {
      const mapped=route.entrance && mappedApproach(tracker,route.entrance,snapshot.gantries,now);
      if (mapped?.gantry.id!==id) return quote;
      basis={...mapped,skippedGantries:[],etaSeconds:0,exitFirst:true,arrivalWindow:{earliest:now,latest:now}};
    }
    if (!basis) return quote;
    const last=active.events.at(-1);
    const anchors=[
      {kind:'gantry',id:last?.id,time:last?.time},
      basis.joining && active.pendingEntrance===route.entrance && finite(speedKmh) && speedKmh>=10 ?
        {kind:'entry',time:now,rampMs:basis.rampRemainingM*3600/speedKmh} : {kind:'entry',time:active.entryAt},
      {kind:'departure',time:active.startedAt},
    ].filter(anchor=>finite(anchor.time) && anchor.time<=now).sort((a,b)=>b.time-a.time);
    let forecast=null;
    for (const anchor of anchors) {
      const samples=durations(drives,journeys,active,route,id,anchor,match.journey.learnedAfter ?? 0);
      const shaped=shapedHistory(snapshot,basis,now,vehicle,samples,anchor,preEntry,retentionDays);
      if (shaped===basis) continue;
      forecast=shaped;
      break;
    }
    if (!forecast) return quote;
    forecasts.push(forecast);
  }
  const best=forecasts.reduce((first,item)=>item.history.count>first.history.count ? item : first);
  const result=forecasts.length===1 ? best : repriceErp(snapshot,{...best,guidance:null,
    approachIds:[...new Set(forecasts.flatMap(item=>item.path.map(({road})=>road.id)))],
    arrivalWindow:{earliest:Math.min(...forecasts.map(item=>item.arrivalWindow.earliest)),
      latest:Math.max(...forecasts.map(item=>item.arrivalWindow.latest))},
    history:{...best.history,confidence:'low',count:forecasts.reduce((sum,item)=>sum+item.history.count,0)}},now,vehicle);
  if (preEntry && result.price?.max===0 &&
      !(result.nextChange?.before===0 && result.nextChange.after>0 &&
        result.nextChange.time>result.arrivalWindow.latest)) return null;
  return result;
}

// Use a transient first-fix area. No prediction creates a departure or crossing.
export function familiarJourneys({snapshot,tracker,profiles,evidence,settings,fix,vehicle}) {
  if (!settings.origins || !settings.predict || settings.selected==='none' || !evidence) return [];
  const origin=approximateOrigin(fix);
  if (!origin) return [];
  const zone=originZone(settings.zones,origin,settings.selected==='auto'?null:settings.selected);
  if (!zone && (settings.selected!=='auto' || settings.zones.some(place=>overlapsOriginZone(place,origin)))) return [];
  const found=[];
  const localTime=at=>((at/60_000+480)%1440+1440)%1440;
  const now=fix.timestamp;
  const day=erpDayType(now,snapshot.holidays);
  for (const journey of profiles) {
    if (journey.learningDisabled) continue;
    const origins=zone ? [{id:zone}] : plannerOrigins(journey,profiles,evidence.drives,vehicle)
      .filter(group=>group.drives.every(drive=>sameApproximateOrigin(origin,drive.origin)));
    if (origins.length!==1) continue;
    const [place]=origins;
    for (const route of journeyRoutes(journey)) {
      if (route.vehicle!==vehicle || route.timingSource==='manual' ||
          (route.originZone || route.timingOrigin) && (route.originZone || route.timingOrigin)!==place.id) continue;
      const samples=[...new Map(evidence.drives.filter(drive=>drive.id && drive.departureSource==='observed' &&
        finite(drive.startedAt) && drive.events[0]?.time>drive.startedAt && !drive.originRemoved && !drive.excluded &&
        drive.vehicle===vehicle && (drive.endedAt ?? drive.events.at(-1).time)<=now &&
        drive.events.at(-1).time>=(journey.learnedAfter ?? 0) &&
        (zone ? drive.zoneId===zone : place.drives.includes(drive)) &&
        resolveJourneyRoute(profiles,drive).route?.routeId===route.routeId).map(drive=>[drive.id,drive])).values()];
      if (samples.length<3) continue;
      const observedEntrances=new Set(samples.map(drive=>drive.routeEvidence?.entrance));
      const entrance=route.entrance || (observedEntrances.size===1 ? [...observedEntrances][0] : null);
      const mapped=entrance && mappedApproach(tracker,entrance,snapshot.gantries,now);
      if (mapped?.gantry.id!==route.gantries[0]) continue;
      const score=samples.reduce((sum,drive)=>{
        const difference=Math.abs(localTime(drive.startedAt)-localTime(now));
        const minutes=Math.min(difference,1440-difference);
        const sameDay=erpDayType(drive.startedAt,snapshot.holidays)===day;
        return sum+(sameDay?1:.35)*2**(-minutes/45-(now-drive.startedAt)/2_592_000_000);
      },0);
      found.push({journey,route,entrance,origin:place.id,area:zone?{zoneId:zone}:{origin},score});
    }
  }
  return found.sort((a,b)=>b.score-a.score || a.journey.name.localeCompare(b.journey.name));
}

export function familiarQuote({snapshot,tracker,candidate,profiles,evidence,start,now,vehicle}) {
  if (!evidence || evidence.active.events.length || evidence.active.routeEvidence.conflict ||
      evidence.active.pendingEntrance || evidence.active.routeEvidence.entrance) return null;
  const {active,drives,retentionDays}=evidence;
  if (active.zoneId && active.zoneId!==candidate.area.zoneId ||
      active.origin && !sameApproximateOrigin(active.origin,candidate.area.origin)) return null;
  const plan=planErp({snapshot,catalog:snapshot.gantries,journey:candidate.journey,journeys:profiles,drives,vehicle,
    origin:candidate.origin,start,asOf:now,retentionDays,summaryRouteId:candidate.route.routeId})[0];
  const seconds=plan?.gantryTimes[0]?.estimate;
  const eta=(start-now)/1000+seconds;
  if (!(eta>0 && eta<=3600)) return null;
  const mapped=mappedApproach(tracker,candidate.entrance,snapshot.gantries,now);
  if (mapped?.gantry.id!==candidate.route.gantries[0]) return null;
  const timing=plan.gantryTimes[0];
  const guard=Math.max(10_000,seconds*150);
  const quote=repriceErp(snapshot,{...mapped,skippedGantries:[],etaSeconds:eta,observedAt:now,exitFirst:true,
    arrivalWindow:{earliest:Math.max(now,start+timing.min*1000-guard),latest:start+timing.max*1000+guard},
    history:{count:plan.count,scope:plan.baseline.scope,confidence:plan.baseline.confidence,
      broader:!plan.baseline.sameDay,source:'prediction',only:true}},now,vehicle);
  const arrival=plan.destinationTiming?.estimate>=plan.gantryTimes.at(-1)?.estimate ? plan.destinationTiming.estimate : null;
  return {quote,total:plan.baseline.verified===plan.count?plan.baseline.price?.estimate:null,cheaper:plan.firstCheaper,arrival};
}
