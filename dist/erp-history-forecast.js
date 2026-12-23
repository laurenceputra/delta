import { estimateDriveTimings } from './erp-estimator.js';
import { nextGantry, repriceErp } from './erp.js';
import { sgtParts } from './erp-journeys.js';
import { finishedDrive, journeyRoutes, resolveJourneyRoute, routeCandidates } from './erp-routes.js';

const HORIZON_MS=900_000;
const finite=Number.isFinite;

function historicalRoute(journeys, active, preEntry) {
  const evidence=active.routeEvidence;
  if (evidence.conflict) return null;
  const entrance=evidence.entrance ?? active.pendingEntrance;
  const snapshot={...active,routeEvidence:{...evidence,entrance}};
  const candidates=journeys.filter(journey=>!journey.learningDisabled).flatMap(journey=>routeCandidates(journeyRoutes(journey),snapshot)
    .map(({route})=>({journey,route})));
  if (preEntry) return !entrance && active.zoneId && candidates.length===1 &&
    candidates[0].route.originZone===active.zoneId && candidates[0].route.entrance ? candidates[0] : null;
  const specific=candidates.filter(({route})=>route.entrance || route.originZone || route.checkpoints.length);
  const compatible=specific.filter(({route})=>{
    const expected=route.checkpoints ?? [];
    const observed=evidence.checkpoints;
    return observed.every((checkpoint,index)=>index>=expected.length || checkpoint===expected[index]);
  });
  const match=compatible.length===1 ? compatible[0] : null;
  if (!match || (match.route.originZone && match.route.originZone!==active.zoneId)) return null;
  if (entrance) return match.route.entrance===entrance ? match : null;
  const checkpoints=match.route.checkpoints ?? [];
  return active.events.length && checkpoints.length && checkpoints.every((checkpoint,index)=>
    evidence.checkpoints[index]===checkpoint) ? match : null;
}

function durations(drives, journeys, active, route, gantry, anchor, learnedAfter) {
  const values=[], seen=new Set();
  for (const drive of drives) {
    if (!finishedDrive(drive) || !drive.id || drive.id===active.id || seen.has(drive.id) || drive.excluded || drive.vehicle!==active.vehicle ||
        drive.events.at(-1)?.time<learnedAfter || drive.events[0]?.time>=active.openedAt || route.entrance && drive.routeEvidence?.entrance!==route.entrance ||
        active.zoneId && drive.zoneId!==active.zoneId || anchor.kind==='departure' && (!active.zoneId || drive.originRemoved) ||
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
      values.push({driveId:drive.id,anchorAt:base,completedAt:drive.endedAt ?? drive.events.at(-1)?.time,
        offsetsSeconds:[elapsed/1000]});
    }
  }
  return values;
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
  if (!(remaining>0 && remaining<=HORIZON_MS)) return quote;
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
    history:{count:durations.length,broader:!estimate.sameDay,source:anchor.kind,only:historyOnly}, guidance:null,peek:null},now,vehicle);
  const drop=historical.nextChange;
  const baselineDrop=quote.nextChange;
  if (!historyOnly && !quote.joining && quote.guidance?.kind==='slower' && drop &&
      drop.time===baselineDrop?.time && drop.after===baselineDrop.after && drop.before===baselineDrop.before &&
      historical.arrivalWindow.earliest<drop.time) historical.guidance=quote.guidance;
  return historical;
}

export function historicalErp({snapshot,tracker,journeys,evidence,quote,now,vehicle,speedKmh,preEntry=false}) {
  const {active,drives,retentionDays}=evidence ?? {};
  if (!active || active.vehicle!==vehicle || active.events.length>24 || quote?.gantry.ramp) return quote;
  const match=historicalRoute(journeys,active,preEntry);
  if (!match) return quote;
  const route=match.route;
  const id=route.gantries[active.events.length];
  if (id==null || quote && quote.gantry.id!==id) return quote;
  let basis=quote;
  if (preEntry) {
    const {date}=sgtParts(now);
    if (date<snapshot.from || date>snapshot.through) return quote;
    if (!finite(active.startedAt) || active.events.length) return quote;
    const road=tracker.byId.get(route.entrance.split('|')[0]);
    if (!road) return quote;
    const mapped=nextGantry(tracker,{status:'tracking',confidence:'high',gpsStatus:'fresh',
      acceptedFix:true,alongM:0,road},snapshot.gantries,5,now);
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
  for (const anchor of anchors) {
    const samples=durations(drives,journeys,active,route,id,anchor,match.journey.learnedAfter ?? 0);
    const shaped=shapedHistory(snapshot,basis,now,vehicle,samples,anchor,preEntry,retentionDays);
    if (shaped!==basis) {
      if (preEntry && shaped.price?.max===0 &&
          !(shaped.nextChange?.before===0 && shaped.nextChange.after>0 &&
            shaped.nextChange.time>shaped.arrivalWindow.latest)) return null;
      return shaped;
    }
  }
  return quote;
}
