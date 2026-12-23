import { erpDayType, estimateDriveTimings, weightedValue } from './erp-estimator.js';
import { journeyAlternatives, journeyOffsets, quoteJourney, sgtParts } from './erp-journeys.js';
import { sameApproximateOrigin } from './erp-origins.js';
import { finishedDrive, journeyRoutes, resolveJourneyRoute } from './erp-routes.js';

const MINUTE=60_000;
const MIN_SAMPLES=3;
export const PLANNER_MINUTES=[-15,-5,0,5,15];
const NEARBY=PLANNER_MINUTES.filter(minutes=>minutes!==0);

function stats(values) {
  if (!values.length) return null;
  const sorted=[...values].sort((a,b)=>a-b);
  const mid=(sorted.length-1)/2;
  const percentile=position=>{
    const index=(sorted.length-1)*position;
    const low=Math.floor(index);
    return sorted[low]+(sorted[Math.ceil(index)]-sorted[low])*(index-low);
  };
  return {count:sorted.length,min:sorted[0],max:sorted.at(-1),
    median:sorted.length>=MIN_SAMPLES ? Math.round((sorted[Math.floor(mid)]+sorted[Math.ceil(mid)])/2) : null,
    ...(sorted.length>=6 ? {centralLow:percentile(.2),centralHigh:percentile(.8)} : {})};
}

function offsetsForDrive(drive, mode) {
  const first=drive.events[0];
  const base=mode==='first' ? first?.time :
    mode==='entry' ? first?.entry?.source==='confirmed-mainline' ? first.entry.time : null :
    !drive.originRemoved && drive.departureSource==='observed' ? drive.startedAt : null;
  if (!Number.isFinite(base)) return null;
  const offsets=drive.events.map(event=>(event.time-base)/1000);
  if (offsets.some((offset,index)=>!Number.isFinite(offset) || offset<0 || index && offset<=offsets[index-1]))
    return null;
  const completedAt=drive.endedAt ?? drive.events.at(-1)?.time;
  const journeySeconds=mode==='departure' && Number.isFinite(drive.arrivalAt) &&
    drive.arrivalAt>=drive.events.at(-1).time && drive.arrivalAt<=completedAt ?
    (drive.arrivalAt-base)/1000 : null;
  return {driveId:drive.id,anchorAt:base,completedAt,offsetsSeconds:offsets,
    journeySeconds,destination:drive.destination,destinationZoneId:drive.destinationZoneId};
}

function totalsAt(snapshot,catalog,route,samples,time,weights) {
  const quotes=samples.map(sample=>quoteJourney(snapshot,catalog,route,time,sample.offsetsSeconds));
  const totals=quotes.map(quote=>quote.total);
  const incomplete=quotes.find(quote=>quote.total==null && quote.crossings.length);
  const price=stats(totals.filter(Number.isFinite));
  if (price) price.estimate=weightedValue(totals,weights);
  return {totals,verified:totals.filter(Number.isFinite).length,price,
    incompleteCrossings:incomplete?.crossings ?? []};
}

export function plannerPriceStatus(snapshot, crossings, referenceTime, timingStatus='ready') {
  const times=crossings.length ? crossings.map(crossing=>crossing.time) : [referenceTime];
  if (times.some(time=>{const {date}=sgtParts(time);return date<snapshot.from || date>snapshot.through;}))
    return 'outside';
  if (timingStatus!=='ready') return timingStatus;
  return crossings.length && crossings.every(crossing=>crossing.cents!=null) ? 'ready' : 'unconfirmed';
}

function plannerProfiles(journey, journeys, vehicle) {
  return journeys.map(profile=>profile.id===journey.id ? {...profile,vehicle,
    alternatives:profile.alternatives?.map(route=>({...route,vehicle}))} : profile);
}

export function plannerOrigins(journey, journeys, drives, vehicle) {
  const groups=[], seen=new Set();
  const profiles=plannerProfiles(journey,journeys,vehicle);
  for (const drive of drives) {
    if (!finishedDrive(drive) || drive.events.at(-1)?.time<(journey.learnedAfter ?? 0) || !drive.id || seen.has(drive.id) || drive.excluded || drive.vehicle!==vehicle || !drive.origin || drive.zoneId ||
        resolveJourneyRoute(profiles,drive).journey?.id!==journey.id) continue;
    seen.add(drive.id);
    const possible=groups.filter(group=>group.drives.every(prior=>sameApproximateOrigin(prior.origin,drive.origin)));
    if (possible.length===1) possible[0].drives.push(drive);
    else if (!possible.length) groups.push({id:'approx:'+drive.id,drives:[drive]});
  }
  return groups.filter(group=>group.drives.length>=MIN_SAMPLES);
}

function compared(snapshot,catalog,route,start,cohort) {
  const {samples,weights}=cohort;
  const baseline=totalsAt(snapshot,catalog,route,samples,start,weights);
  const eligible=cohort.sameDay && weights && baseline.verified===samples.length;
  const evaluation=time=>{
    const result=totalsAt(snapshot,catalog,route,samples,time,weights);
    if (!eligible || result.verified!==samples.length ||
        erpDayType(time,snapshot.holidays)!==cohort.day) return {time,...result};
    const differences=result.totals.map((total,index)=>baseline.totals[index]-total);
    const cheaper=differences.filter(saving=>saving>0).length;
    return {time,...result,cheaper,savings:{...stats(differences),estimate:weightedValue(differences,weights)}};
  };
  let earlier=null, largestSaving=null;
  if (eligible) {
    const shifts=new Set();
    for (const sample of samples)
      for (const option of journeyAlternatives(snapshot,catalog,route,start,sample.offsetsSeconds))
        if (option.time>start) shifts.add(Math.ceil(option.time/1000)*1000);
    for (const time of [...shifts].sort((a,b)=>a-b)) {
      const prospect=evaluation(time);
      if (!(prospect.cheaper>samples.length/2 && prospect.savings.estimate>0)) continue;
      earlier ??= prospect;
      if (!largestSaving || prospect.savings.estimate>largestSaving.savings.estimate) largestSaving=prospect;
    }
  }
  return {baseline,options:NEARBY.map(minutes=>evaluation(start+minutes*MINUTE)),firstCheaper:earlier,largestSaving};
}

function destinationTiming(samples,options) {
  const cohort=estimateDriveTimings(samples.filter(sample=>sample.journeySeconds!=null &&
    (sample.destinationZoneId || sample.destination))
    .map(sample=>({...sample,offsetsSeconds:[sample.journeySeconds]})),options);
  const full=cohort.samples;
  if (full.length<MIN_SAMPLES) return null;
  const first=full[0];
  const sameDestination=full.every(sample=>first.destinationZoneId ?
    sample.destinationZoneId===first.destinationZoneId : !sample.destinationZoneId &&
      full.every(other=>sample===other || sameApproximateOrigin(sample.destination,other.destination)));
  if (!sameDestination) return null;
  if (!cohort.weights) return null;
  return {...stats(cohort.samples.map(sample=>sample.offsetsSeconds[0])),estimate:cohort.estimates[0],
    sameDay:cohort.sameDay,destinationZoneId:first.destinationZoneId ?? null};
}

export function planErp({snapshot,catalog,journey,journeys,drives,vehicle,origin,start,mode='departure',temporaryOffsets=new Map(), learnedOffsets=new Map(), anchorRouteId=null, summaryRouteId=null, asOf=Date.now(), retentionDays=30}) {
  if (!Number.isFinite(start)) return [];
  const routes=journeyRoutes(journey);
  const anchor=routes.find(route=>route.routeId===anchorRouteId) ?? routes[0];
  const profiles=plannerProfiles(journey,journeys,vehicle);
  const regions=origin?.startsWith('approx:') ? plannerOrigins(journey,profiles,drives,vehicle) : [];
  const region=regions.find(candidate=>candidate.id===origin);
  const byRoute=new Map();
  const seen=new Set();
  for (const drive of drives) {
    if (!finishedDrive(drive) || drive.events.at(-1)?.time<(journey.learnedAfter ?? 0) || !drive.id || seen.has(drive.id) || drive.excluded || drive.vehicle!==vehicle ||
        (region ? !region.drives.some(item=>item.id===drive.id) : origin ? drive.zoneId!==origin : drive.zoneId || drive.origin) || mode==='departure' && !origin) continue;
    const result=resolveJourneyRoute(profiles,drive);
    if (result.journey?.id!==journey.id || !result.route) continue;
    const sample=offsetsForDrive(drive,mode);
    if (!sample) continue;
    seen.add(drive.id);
    if (!byRoute.has(result.route.routeId)) byRoute.set(result.route.routeId,[]);
    byRoute.get(result.route.routeId).push(sample);
  }
  return routes.filter(route=>!summaryRouteId || route.routeId===summaryRouteId).map(route=>{
    const quote={...route,vehicle};
    const sameFirst=mode!=='first' || route.gantries[0]===anchor.gantries[0];
    const sameEntry=mode!=='entry' || Boolean(route.entrance && route.entrance===anchor.entrance);
    const comparableOrigin=sameFirst && sameEntry && (origin ? !route.originZone || route.originZone===origin :
      (mode==='first' || mode==='entry' && sameEntry) && !route.originZone);
    const samples=comparableOrigin ? byRoute.get(route.routeId) ?? [] : [];
    const options={targetAt:start,asOf,holidays:snapshot.holidays,retentionDays};
    const cohort=estimateDriveTimings(samples,options);
    const observed=compared(snapshot,catalog,quote,start,cohort);
    const canPrice=(mode==='first' || route.mode===mode) && sameFirst &&
      (mode!=='entry' || route.routeId===anchor.routeId || sameEntry) && (!route.originZone || route.originZone===origin);
    const offsets=canPrice ? temporaryOffsets.get(route.routeId) ?? learnedOffsets.get(route.routeId) ?? journeyOffsets({...quote,mode}) : [];
    const manual=offsets.length ? quoteJourney(snapshot,catalog,quote,start,offsets) : null;
    const manualOptions=manual ? NEARBY.map(minutes=>{
      const time=start+minutes*MINUTE;
      return {time,...quoteJourney(snapshot,catalog,quote,time,offsets)};
    }) : [];
    let manualCheaper=null;
    if (manual?.total!=null) {
      for (const option of journeyAlternatives(snapshot,catalog,quote,start,offsets)) {
        if (option.time<=start || !(option.saving>0)) continue;
        const time=Math.ceil(option.time/1000)*1000;
        const {total}=quoteJourney(snapshot,catalog,quote,time,offsets);
        if (total!=null && total<manual.total) {manualCheaper={time,total,saving:manual.total-total};break;}
      }
    }
    return {route,comparableOrigin,timingStatus:canPrice ? offsets.length ? 'ready' : 'timing' : 'incompatible',cohort:cohort.sameDay?cohort.day+' · weighted by time and recency':
        'Broader days · limited evidence for '+cohort.day,cohortKey:cohort.sameDay?cohort.day:null,count:cohort.samples.length,
      gantryTimes:route.gantries.map((id,index)=>({id,...stats(cohort.samples.map(sample=>sample.offsetsSeconds[index])),
        estimate:cohort.estimates[index]})),
      destinationTiming:destinationTiming(samples,options),
      ...observed,manual,manualOptions,manualCheaper,offsets};

  });
}

export function validScenarioOffset(offsets,index,seconds,mode) {
  return Number.isFinite(seconds) && seconds>=0 && !(index===0 && mode==='first') &&
    (!index || seconds>offsets[index-1]) &&
    (index===offsets.length-1 || seconds<offsets[index+1]);
}
