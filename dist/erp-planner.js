import { rateAt } from './erp.js';
import { estimateDriveTimings, prepareDriveTimings, weightedValue } from './erp-estimator.js';
import { journeyOffsets, quoteJourney, sgtParts } from './erp-journeys.js';
import { sameApproximateOrigin, sameNearbyPoint } from './erp-origins.js';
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

function drivePrice(snapshot,catalog,route) {
  const lookup=new Map(catalog.map(gantry=>[gantry.id,gantry.rateKey]));
  const rates=route.gantries.map(id=>({key:lookup.get(id),byMinute:new Map()}));
  return (sample,time)=>{
    let total=0;
    for (const [index,{key,byMinute}] of rates.entries()) {
      const at=time+sample.offsetsSeconds[index]*1000;
      const minute=Math.floor(at/MINUTE);
      if (!byMinute.has(minute)) byMinute.set(minute,rateAt(snapshot,key,route.vehicle,at));
      const cents=byMinute.get(minute);
      if (cents==null) return null;
      total+=cents;
    }
    return total;
  };
}

function totalsAt(snapshot,catalog,route,samples,time,weights,priceSample,includeDetails) {
  const totals=samples.map(sample=>priceSample(sample,time));
  const firstUnknown=includeDetails ? totals.indexOf(null) : -1;
  const price=stats(totals.filter(Number.isFinite));
  if (price) price.estimate=weightedValue(totals,weights);
  return {totals,verified:price?.count ?? 0,price,
    incompleteCrossings:firstUnknown>=0 ? quoteJourney(snapshot,catalog,route,time,samples[firstUnknown].offsetsSeconds).crossings : []};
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

export function plannerOrigins(journey, journeys, drives, vehicle, minimum=MIN_SAMPLES) {
  const groups=[], seen=new Set();
  const profiles=plannerProfiles(journey,journeys,vehicle);
  for (const drive of drives) {
    if (!finishedDrive(drive) || drive.events.at(-1)?.time<(journey.learnedAfter ?? 0) || !drive.id || seen.has(drive.id) || drive.excluded || drive.vehicle!==vehicle || drive.originRemoved || !drive.origin || drive.zoneId ||
        resolveJourneyRoute(profiles,drive).journey?.id!==journey.id) continue;
    seen.add(drive.id);
    const possible=groups.filter(group=>group.drives.every(prior=>sameApproximateOrigin(prior.origin,drive.origin)));
    if (possible.length===1) possible[0].drives.push(drive);
    else if (!possible.length) groups.push({id:'approx:'+drive.id,drives:[drive]});
  }
  return groups.filter(group=>group.drives.length>=minimum);
}

export function leaveNowSelection({journey,journeys,drives,vehicle,place,zones,now,retentionDays,holidays,chosenOrigin}) {
  const routes=journeyRoutes(journey);
  const valid=drives.filter(drive=>{
    const ended=drive.endedAt ?? drive.events.at(-1)?.time;
    return finishedDrive(drive) && Number.isFinite(ended) && ended<=now && now-ended<=retentionDays*1440*MINUTE &&
      drive.events.at(-1)?.time>=(journey.learnedAfter ?? 0) && !drive.excluded &&
      !drive.originRemoved && drive.vehicle===vehicle;
  });
  const profiles=plannerProfiles(journey,journeys,vehicle);
  const saved=new Set(routes.map(route=>route.originZone || route.timingOrigin).filter(Boolean));
  let origin=chosenOrigin ?? (place || (saved.size===1 ? [...saved][0] : ''));
  const regions=origin.startsWith('approx:') || chosenOrigin==null && !origin && saved.size===0 ?
    plannerOrigins(journey,journeys,valid,vehicle)
    .filter(group=>group.drives.filter(drive=>offsetsForDrive(drive,'departure')).length>=MIN_SAMPLES) : [];
  const named=new Set(chosenOrigin==null && !origin && saved.size===0 ? valid.filter(drive=>drive.zoneId &&
    zones.some(zone=>zone.id===drive.zoneId) && offsetsForDrive(drive,'departure') &&
    resolveJourneyRoute(profiles,drive).journey?.id===journey.id).map(drive=>drive.zoneId) : []);
  if (named.size===1 && !regions.length) [origin]=named;
  const region=origin.startsWith('approx:') ? regions.find(region=>region.id===origin) :
    chosenOrigin==null && named.size===0 && regions.length===1 ? regions[0] : null;
  if (region) origin=region.id;
  const progressByGroup=new Map();
  const progressRegions=origin ? regions : plannerOrigins(journey,journeys,valid,vehicle,1);
  const counted=new Set();
  for (const drive of valid) {
    if (!drive.id || counted.has(drive.id) || !offsetsForDrive(drive,'departure')) continue;
    const result=resolveJourneyRoute(profiles,drive);
    if (result.journey?.id!==journey.id || !result.route || result.route.timingSource==='manual') continue;
    const group=drive.zoneId && zones.some(zone=>zone.id===drive.zoneId) ? drive.zoneId :
      progressRegions.find(item=>item.drives.includes(drive))?.id;
    const requirement=result.route.originZone || result.route.timingOrigin;
    if (!group || origin && origin!==group || requirement && requirement!==group) continue;
    counted.add(drive.id);
    const key=JSON.stringify([group,result.route.routeId]);
    progressByGroup.set(key,(progressByGroup.get(key) ?? 0)+1);
  }
  const progress=Math.max(0,...progressByGroup.values());
  const readings=[];
  const seen=new Set();
  for (const drive of valid) {
    const matchesOrigin=origin.startsWith('approx:') ? region?.drives.includes(drive) : origin && drive.zoneId===origin;
    const timing=matchesOrigin && offsetsForDrive(drive,'departure');
    if (!timing || seen.has(drive.id) || !drive.id) continue;
    seen.add(drive.id);
    const result=resolveJourneyRoute(profiles,drive);
    if (result.journey?.id===journey.id) readings.push({...timing,offsetsSeconds:[1],routeId:result.route?.routeId});
  }
  const compatible=routes.filter(route=>{
    const requirement=route.originZone || route.timingOrigin;
    return !requirement || requirement===origin && zones.some(zone=>zone.id===requirement);
  });
  const cohort=estimateDriveTimings(readings,{targetAt:now,asOf:now,retentionDays,holidays});
  const observed=new Map();
  const weight=new Map();
  for (const [index,{routeId}] of cohort.samples.entries()) {
    observed.set(routeId,(observed.get(routeId) ?? 0)+1);
    weight.set(routeId,(weight.get(routeId) ?? 0)+(cohort.weights?.[index] ?? 0));
  }
  const total=cohort.samples.length;
  const likely=cohort.scope!=='broad' && compatible.find(({routeId})=>{
    const count=observed.get(routeId) ?? 0;
    return count>=3 && count*3>=total*2 && weight.get(routeId)>=.6;
  });
  const only=compatible.length===1 ? compatible[0] : null;
  const needsOrigin=chosenOrigin==null && !origin && (saved.size>1 || named.size+regions.length>1);
  return {mode:'departure',origin,vehicle,needsOrigin,progress,routeId:(only ?? likely)?.routeId ?? null,
    predicted:!only && likely ? {count:observed.get(likely.routeId),total} : null};
}

function* laterMinutes(start) {
  for (let time=(Math.floor(start/MINUTE)+1)*MINUTE;time<=start+60*MINUTE;time+=MINUTE) {
    if (sgtParts(time).date!==sgtParts(start).date) break;
    yield time;
  }
}

function compared(snapshot,catalog,route,start,samples,options,weightedAt,cohort,allowRecommendations) {
  const {weights}=cohort;
  const priceSample=drivePrice(snapshot,catalog,route);
  const baseline={...totalsAt(snapshot,catalog,route,cohort.samples,start,weights,priceSample,true),count:cohort.samples.length,
    sameDay:cohort.sameDay,scope:cohort.scope,confidence:cohort.confidence};
  const eligible=allowRecommendations && cohort.confidence!=='low' && cohort.sameDay && weights && baseline.price?.estimate>0;
  const baseById=new Map(cohort.samples.map((sample,index)=>[sample.driveId,
    {total:baseline.totals[index],weight:weights?.[index]}]));
  const evaluation=(time,includeDetails=false)=>{
    const weighted=weightedAt(time);
    const result={time,...totalsAt(snapshot,catalog,route,weighted.samples,time,weighted.weights,priceSample,includeDetails),
      count:weighted.samples.length,sameDay:weighted.sameDay,lastErpSeconds:weighted.estimates.at(-1)};
    if (!eligible || weighted.confidence==='low' || !weighted.sameDay || sgtParts(time).date!==sgtParts(start).date ||
        result.price?.estimate==null || result.count!==baseById.size ||
        !weighted.samples.every(sample=>baseById.has(sample.driveId))) return result;
    let cheaper=0, baseWeight=0, optionWeight=0;
    const differences=weighted.samples.map((sample,index)=>{
      const prior=baseById.get(sample.driveId);
      const saving=prior.total-result.totals[index];
      if (saving>0) {
        cheaper++;
        baseWeight+=prior.weight;
        optionWeight+=weighted.weights[index];
      }
      return saving;
    });
    const representative=baseline.price.estimate-result.price.estimate;
    const pairedSaving=weightedValue(differences,weighted.weights);
    if (!(cheaper>result.count/2 && baseWeight>.5+1e-12 && optionWeight>.5+1e-12 &&
        representative>0 && pairedSaving>0)) return result;
    return {...result,cheaper,savings:{...stats(differences),estimate:Math.min(pairedSaving,representative)}};
  };
  let earlier=null, largest=null, searchedObserved=false;
  if (eligible) {
    for (const time of laterMinutes(start)) {
      searchedObserved=true;
      const prospect=evaluation(time);
      if (!prospect.savings) continue;
      earlier ??= prospect;
      if (!largest || prospect.savings.estimate>largest.savings.estimate) largest=prospect;
    }
  }
  for (const prospect of new Set([earlier,largest].filter(Boolean)))
    prospect.destinationTiming=destinationTiming(samples,{...options,targetAt:prospect.time});
  return {baseline,options:NEARBY.map(minutes=>evaluation(start+minutes*MINUTE,true)),firstCheaper:earlier,largestSaving:largest,searchedObserved};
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
      full.every(other=>sample===other || sameNearbyPoint(sample.destination,other.destination)));
  if (!sameDestination) return null;
  if (!cohort.weights) return null;
  return {...stats(cohort.samples.map(sample=>sample.offsetsSeconds[0])),estimate:cohort.estimates[0],
    sameDay:cohort.sameDay,driveIds:full.map(sample=>sample.driveId),destinationZoneId:first.destinationZoneId ?? null,destination:first.destination};
}

export function planErp({snapshot,catalog,journey,journeys,drives,vehicle,origin,start,mode='departure',temporaryOffsets=new Map(), learnedOffsets=new Map(), nearbyLearned=new Map(), routesWithPartialEvidence=new Set(), anchorRouteId=null, summaryRouteId=null, asOf=Date.now(), retentionDays=30}) {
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
    const requiredOrigin=route.originZone || (mode==='departure' ? route.timingOrigin : '');
    const comparableOrigin=sameFirst && sameEntry && (origin ? !requiredOrigin || requiredOrigin===origin :
      (mode==='first' || mode==='entry' && sameEntry) && !requiredOrigin);
    const samples=comparableOrigin ? byRoute.get(route.routeId) ?? [] : [];
    const options={targetAt:start,asOf,holidays:snapshot.holidays,retentionDays};
    const weightedAt=prepareDriveTimings(samples,options);
    const cohort=weightedAt(start);
    const temporary=temporaryOffsets.has(route.routeId);
    const learned=learnedOffsets.has(route.routeId);
    const recorded=route.timingSource!=='manual' && !temporary && (mode!=='first' || route.gantries.length>1);
    const observed=compared(snapshot,catalog,quote,start,samples,options,weightedAt,cohort,recorded);
    const canPrice=(temporary || mode==='first' || route.mode===mode) && sameFirst &&
      (mode!=='entry' || route.routeId===anchor.routeId || sameEntry) && (!requiredOrigin || requiredOrigin===origin);
    const savedOffsets=canPrice && (mode==='first' || route.mode===mode) ? journeyOffsets({...quote,mode}) : [];
    const offsets=canPrice ? temporaryOffsets.get(route.routeId) ?? learnedOffsets.get(route.routeId) ?? savedOffsets : [];
    const manual=offsets.length ? quoteJourney(snapshot,catalog,quote,start,offsets) : null;
    const manualOptions=canPrice ? NEARBY.map(minutes=>{
      const time=start+minutes*MINUTE;
      const nearby=temporaryOffsets.get(route.routeId) ?? nearbyLearned.get(route.routeId)?.get(time)?.offsets ?? savedOffsets;
      return {time,...quoteJourney(snapshot,catalog,quote,time,nearby)};
    }) : [];
    let manualCheaper=null, manualLargest=null, searchedSchedule=false;
    if (manual?.total>0 && (!learned || temporary) && (!recorded || samples.length<MIN_SAMPLES && !routesWithPartialEvidence.has(route.routeId))) {
      for (const time of laterMinutes(start)) {
        searchedSchedule=true;
        const {total}=quoteJourney(snapshot,catalog,quote,time,offsets);
        if (total!=null && total<manual.total) {
          const option={time,total,saving:manual.total-total,lastErpSeconds:offsets.at(-1)};
          manualCheaper ??= option;
          if (!manualLargest || option.saving>manualLargest.saving) manualLargest=option;
        }
      }
    }
    if (!temporary) for (const option of new Set([manualCheaper,manualLargest].filter(Boolean)))
      option.destinationTiming=destinationTiming(samples,{...options,targetAt:option.time});
    return {route,comparableOrigin,timingStatus:canPrice ? offsets.length ? 'ready' : 'timing' : 'incompatible',cohort:cohort.scope==='broad'?'Broad timing reference · drives at different times':
        cohort.sameDay?cohort.day+' · weighted by time and recency':'Broader days · limited evidence for '+cohort.day,cohortKey:cohort.sameDay?cohort.day:null,count:cohort.samples.length,
      gantryTimes:route.gantries.map((id,index)=>{
        const offsets=cohort.samples.map(sample=>sample.offsetsSeconds[index]);
        const key=catalog.find(gantry=>gantry.id===id)?.rateKey;
        const prices=offsets.map(seconds=>rateAt(snapshot,key,vehicle,start+seconds*1000));
        return {id,...stats(offsets),estimate:cohort.estimates[index],
          price:prices.every(Number.isFinite) ? stats(prices) : null,
          verified:prices.filter(Number.isFinite).length};
      }),
      destinationTiming:destinationTiming(samples,options),
      ...observed,manual,manualOptions,manualCheaper,manualLargest,searchedSchedule,offsets};

  });
}

export function validScenarioOffset(offsets,index,seconds,mode) {
  return Number.isFinite(seconds) && seconds>=0 && !(index===0 && mode==='first') &&
    (!index || seconds>offsets[index-1]) &&
    (index===offsets.length-1 || seconds<offsets[index+1]);
}

export function departureOptions(plan, typical) {
  const earliest=typical ? plan.firstCheaper : plan.manualCheaper;
  const largest=typical ? plan.largestSaving : plan.manualLargest;
  return [...new Set([earliest?.time,largest?.time].filter(Number.isFinite))]
    .map(time=>time===earliest.time ? {key:'earliest',...earliest} : {key:'largest',...largest});
}
