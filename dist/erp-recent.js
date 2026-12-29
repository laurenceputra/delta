import { estimateDriveTimings, validateDriveTimings } from './erp-estimator.js';
import { journeySignature, sgtParts } from './erp-journeys.js';
import { distanceM, roadLengthM } from './engine.js';
import { VEHICLE_CLASSES } from './erp.js';
import { approximateOrigin, materiallyMovedPlace, originZone, overlapsOriginZone, sameApproximateOrigin, sameNearbyPoint } from './erp-origins.js';

import { PENDING_ENTRANCE_MS, resolveJourneyRoute, recordRouteEvidence, finishedDrive, driveCompletion } from './erp-routes.js';

const KEY='delta-erp-recent';
const ENABLED='delta-erp-recent-enabled';
const DISMISSED='delta-erp-recent-dismissed';
const DAY=86400_000;
const LIMIT=300;
const SETTINGS='delta-erp-history-settings';
const GPS_GAP=2500;
const ACCURACY=12;
export const driveHistoryAt = drive => drive.endedAt ?? drive.events.at(-1)?.time;
const validActivity = activity => activity && finite(activity.metres) && activity.metres>=0 &&
  finite(activity.seconds) && activity.seconds>=0;

function read(storage,key,fallback) {
  try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function write(storage,key,value) {
  try { storage.setItem(key,JSON.stringify(value)); return true; } catch { return false; }
}
function median(values) {
  const sorted=[...values].sort((a,b)=>a-b);
  const middle=Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[middle] : Math.round((sorted[middle-1]+sorted[middle])/2);
}
function finite(value) { return Number.isFinite(value); }
const hasObservedDeparture = drive => drive.departureSource==='observed' && finite(drive.startedAt);
function removeFirstFixOrigin(drive) {
  delete drive.firstFixOrigin;
  delete drive.firstFixZoneId;
}
function removeOrigin(drive) {
  if (drive.origin || drive.zoneId) drive.originRemoved=true;
  delete drive.origin;
  delete drive.zoneId;
}
function distribution(values) {
  return values.length ? {count:values.length,median:values.length >= 3 ? median(values) : null,
    min:Math.min(...values),max:Math.max(...values)} : null;
}

export function observedTimings(drives, ids, timingOptions=null) {
  const rows = drives.filter(drive => journeySignature(drive.events.map(event=>event.id)) === journeySignature(ids));
  const seconds = value => Math.round(value/1000);
  const weight = entries=>timingOptions && estimateDriveTimings(entries,timingOptions);
  const timings = (entries,index,weighted=weight(entries))=>{
    const stat=distribution(entries.map(entry=>entry.offsetsSeconds[index]));
    if (!stat || !weighted) return stat;
    return {...stat,estimate:weighted.estimates[index] ?? null,usable:weighted.samples.length,
      broader:!!weighted.weights && !weighted.sameDay};
  };
  const entriesFor = (anchorFor,indices) => rows.flatMap(drive=>{
    const anchorAt=anchorFor(drive);
    const completedAt=drive.endedAt ?? drive.events.at(-1)?.time;
    if (!finite(anchorAt) || indices.some(index=>drive.events[index].time<anchorAt)) return [];
    return [{driveId:drive.id,anchorAt,completedAt,
      offsetsSeconds:indices.map(index=>seconds(drive.events[index].time-anchorAt))}];
  });
  const departures=entriesFor(drive=>finishedDrive(drive) && !drive.originRemoved && hasObservedDeparture(drive) ?
    drive.startedAt : null,ids.map((_,index)=>index));
  const weightedDepartures=weight(departures);
  const intervals=rows.flatMap(drive=>{
    const {events}=drive;
    const offsetsSeconds=events.slice(1).map((event,index)=>seconds(event.time-events[index].time));
    if (!offsetsSeconds.length || offsetsSeconds.some(value=>!finite(value) || value<=0)) return [];
    const entry=events[0].entry;
    const anchorAt=timingOptions?.mode==='departure' && finishedDrive(drive) && !drive.originRemoved &&
      hasObservedDeparture(drive) && drive.startedAt<=events[0].time ? drive.startedAt :
      timingOptions?.mode==='entry' && entry?.source==='confirmed-mainline' && entry.time<=events[0].time ?
        entry.time : events[0].time;
    return [{driveId:drive.id,anchorAt,completedAt:drive.endedAt ?? events.at(-1).time,offsetsSeconds}];
  });
  const weightedIntervals=weight(intervals);
  return ids.map((id,index)=>({
    id,
    departure:timings(departures,index,weightedDepartures),
    entry:timings(entriesFor(drive=>{
      const entry=drive.events[index].entry;
      return finishedDrive(drive) && entry?.source==='confirmed-mainline' ? entry.time : null;
    },[index]),0),
    interval:index ? timings(intervals,index-1,weightedIntervals) : null,
  }));
}

function validateRouteTimings(drives,options) {
  if (drives.some(drive=>drive.origin && !drive.zoneId)) return null;
  const mode=options.mode;
  const readings=drives.filter(drive=>finishedDrive(drive) && (mode!=='departure' || drive.zoneId && !drive.originRemoved))
    .flatMap(drive=>{
      const first=drive.events[0], last=drive.events.at(-1);
      const anchorAt=mode==='departure' ? hasObservedDeparture(drive) ? drive.startedAt : null :
        mode==='entry' ? first.entry?.source==='confirmed-mainline' ? first.entry.time : null : first.time;
      if (!finite(anchorAt) || first.time<anchorAt || last.time<=anchorAt) return [];
      return [{driveId:drive.id,anchorAt,completedAt:drive.endedAt ?? last.time,
        offsetsSeconds:drive.events.map(event=>(event.time-anchorAt)/1000)}];
    });
  const result=validateDriveTimings(readings,options);
  return result.typicalError!=null ? result : null;
}

export function recentSuggestions(drives, journeys, dismissed=[], zones=[], includeAssigned=false, timingOptions=null) {
  const saved=journeys.map(journey=>({...journey,vehicle:journey.vehicle ?? 'car'}));
  const groups=new Map();
  for (const drive of drives) {
    if (!drive.events.length || !includeAssigned && !finishedDrive(drive)) continue;
    const ids=drive.events.map(event=>event.id), signature=journeySignature(ids);
    const time=sgtParts(drive.events[0].time).time;
    const band=time<'12:00'?'Morning':'Evening';
    const key=(timingOptions?'All times':band)+':'+signature+':'+(drive.vehicle ?? 'car');
    if (dismissed.includes(key)) continue;
    if (drive.excluded || drive.routeAssignment && !includeAssigned) continue;
    const evidence=drive.routeEvidence;
    const covered=saved.length && resolveJourneyRoute(saved,{...drive,vehicle:drive.vehicle ?? 'car'}).route;
    const requiredPlace=covered?.originZone || covered?.timingOrigin;
    if (covered && (!requiredPlace || requiredPlace===drive.zoneId) &&
        (!evidence?.entrance || covered.entrance===evidence.entrance) &&
        ((evidence?.checkpoints?.length ?? 0)<=1 ||
          journeySignature(covered.checkpoints ?? [])===journeySignature(evidence.checkpoints))) continue;
    const path=!includeAssigned && evidence && !evidence.conflict &&
      (evidence.entrance || evidence.checkpoints?.length) ?
      JSON.stringify([evidence.entrance ?? '',evidence.checkpoints ?? []]) : '';
    const base = key + ':' + (drive.zoneId ?? (drive.origin ? 'approximate' : 'unknown')) + (path ? ':'+path : '');
    const matching = [...groups.values()].filter(group => group.base === base &&
      (!drive.origin || drive.zoneId || group.drives.every(item => sameApproximateOrigin(item.origin,drive.origin))));
    const group = matching.length === 1 ? matching[0] : {
      base,routeEvidence:path ? evidence : null,key:groups.has(base) ? base+':'+(drive.id || groups.size) : base,ids,band,drives:[],
      originLabel:zones.find(zone=>zone.id===drive.zoneId)?.name ?? (drive.origin ? 'Approximate origin' : 'Origin unrecorded')
    };
    groups.set(group.key,group);
    group.drives.push(drive);
  }
  return [...groups.values()].filter(group=>!dismissed.includes(group.key)).map(group=>{
    const samples=group.drives.sort((a,b)=>b.events[0].time-a.events[0].time);
    const estimates=samples.length>=3?samples:[samples[0]];
    const intervals=group.ids.slice(1).map((_,index)=>median(estimates.map(({events})=>
      Math.max(1,Math.round((events[index+1].time-events[index].time)/1000)))));
    const starts=estimates.filter(sample=>finishedDrive(sample) && !sample.originRemoved && hasObservedDeparture(sample) && sample.startedAt<=sample.events[0].time);
    const reliable=starts.length>=(samples.length>=3?3:1);
    const durations=starts.map(sample=>Math.round((sample.events[0].time-sample.startedAt)/1000));
    const base=reliable ? (starts[0]?.startedAt ?? samples[0].events[0].time) : samples[0].events[0].time;
    return { key:group.key,ids:group.ids,band:group.band,zoneId:samples[0].zoneId,origin:samples[0].origin,destination:samples[0].destination,destinationZoneId:samples[0].destinationZoneId,routeEvidence:group.routeEvidence,originLabel:group.originLabel,
      usableDepartures:samples.filter(sample=>finishedDrive(sample) && !sample.originRemoved && (sample.origin || sample.zoneId) &&
        hasObservedDeparture(sample) && sample.startedAt<=sample.events[0].time).length,stats:observedTimings(samples,group.ids,timingOptions),count:samples.length,latest:samples[0].events[0].time,
      ...(timingOptions?.validation ? {validationDrives:samples} : {}),
      recurring:samples.length>=3, timing:{
        vehicle:samples[0].vehicle ?? 'car',
        mode:reliable?'departure':'first',
        time:sgtParts(base).time,
        firstSeconds:reliable?median(durations):null,
        intervals,
        days:samples.length>=3 ? [...new Set(samples.map(sample=>
          new Date(sample.events[0].time+8*3600_000).getUTCDay()))].sort() : [],
      } };
  }).sort((a,b)=>Number(b.recurring)-Number(a.recurring) || b.count-a.count || b.latest-a.latest);
}
export function createRecentErp(gantries,storage=localStorage,notify=()=>{}) {
  const targets=new Map();
  for (const gantry of gantries) {
    if (!targets.has(gantry.roadId)) targets.set(gantry.roadId,[]);
    targets.get(gantry.roadId).push(gantry);
  }
  let forecastRevision=0;
  let enabled=read(storage,ENABLED,true)!==false;
  const savedSettings=read(storage,SETTINGS,{});
  const settings={retention:30,origins:false,destinations:false,allDrives:false,predict:false,selected:'auto',zones:[],...savedSettings};
  if (!savedSettings.originsConfigured && !settings.origins && settings.selected==='none' && !settings.zones.length)
    settings.selected='auto';
  const storeSettings=()=>write(storage,SETTINGS,settings);
  let entryAnchor=null, routeProgress={};
  let drives=read(storage,KEY,[]);
  drives=Array.isArray(drives) ? drives.filter(drive=>Array.isArray(drive?.events)).map(drive=>({
    id:drive.id ?? 'legacy-'+drive.openedAt+'-'+drive.events[0]?.time,
    ...(drive.originRemoved===true ? {originRemoved:true} : {zoneId:drive.zoneId ?? null,origin:drive.origin ?? null}),
    ...(Number.isFinite(drive.firstFixOrigin?.latitude) && Math.abs(drive.firstFixOrigin.latitude)<=90 &&
      Number.isFinite(drive.firstFixOrigin.longitude) && Math.abs(drive.firstFixOrigin.longitude)<=180 &&
      Number.isFinite(drive.firstFixOrigin.accuracy) && drive.firstFixOrigin.accuracy>0 && drive.firstFixOrigin.accuracy<=100 ?
      {firstFixOrigin:drive.firstFixOrigin} : {}),
    ...(settings.zones.some(zone=>zone.id===drive.firstFixZoneId) ? {firstFixZoneId:drive.firstFixZoneId} : {}),
    routeEvidence:drive.events.length ? drive.routeEvidence ?? {checkpoints:[]} : {checkpoints:[]}, routeAssignment:drive.routeAssignment ?? null,
    excluded:drive.excluded===true,
    ...(driveCompletion(drive)!=null?{completion:drive.completion==='open'?'incomplete':driveCompletion(drive)}:{}),
    openedAt:finite(drive.openedAt)?drive.openedAt:null,
    ...(finite(drive.endedAt) && ['gps-gap','manual','automatic','page-exit','mode-change'].includes(drive.endReason) ?
      {endedAt:drive.endedAt,endReason:drive.endReason} : {}),
    ...(finite(drive.lastFixAt) ? {lastFixAt:drive.lastFixAt} : {}),
    ...(finite(drive.arrivalAt) ? {arrivalAt:drive.arrivalAt} : {}),
    ...(drive.destination && drive.endReason!=='gps-gap' ? {destination:drive.destination,
      destinationZoneId:drive.destinationZoneId ?? null} : {}),
    startedAt:finite(drive.startedAt)?drive.startedAt:null,
    departureSource:hasObservedDeparture(drive)?'observed':finite(drive.startedAt)?'legacy':null,
    vehicle:Object.hasOwn(VEHICLE_CLASSES,drive.vehicle)?drive.vehicle:'car',
    ...(validActivity(drive.activity) ? {activity:{metres:drive.activity.metres,seconds:drive.activity.seconds,
      gaps:drive.activity.gaps===true}} : {}),
    events:drive.events.filter(event=>Number.isInteger(event?.id) && finite(event.time))
      .map(({id,time,entry})=>({id,time,...(entry ? {entry} : {})})),
  })) : [];
  let dismissed=read(storage,DISMISSED,[]);
  if (!Array.isArray(dismissed)) dismissed=[];
  let active=null, prior=null, departureMode='closed', stationary=null, departureCandidate=null;
  const pending=new Map();
  let historyStored=true, activityFix=null, activity=null, allDriveConsent=false;

  let firstFixConsent=false, firstFixPending=false, firstFixEarliest=-Infinity;

  function save() { return historyStored=write(storage,KEY,drives); }
  function changePlace(mutate,includeHistory) {
    const previous=structuredClone({settings,drives,active});
    mutate();
    if (includeHistory && !save() || !storeSettings()) {
      Object.assign(settings,previous.settings);
      drives=previous.drives;
      active=drives.find(item=>item.id===previous.active?.id) ?? previous.active;
      if (includeHistory) save();
      return false;
    }
    forecastRevision++;
    notify();
    return true;
  }
  function eraseDestinations() {
    for (const drive of drives) {delete drive.destination;delete drive.destinationZoneId;}
    return save();
  }
  function detachDestination(id) {
    for (const drive of drives)
      if (id==null || drive.destinationZoneId===id) delete drive.destinationZoneId;
  }
  function prune(now=Date.now()) {
    const valid=drives.filter(drive=>Array.isArray(drive?.events) && finite(driveHistoryAt(drive)) &&
      now-driveHistoryAt(drive)<=settings.retention*DAY).slice(-LIMIT);
    if (valid.length!==drives.length) {drives=valid;return save();}
    return true;
  }
  function abandonDepartureCandidate() {
    if (departureCandidate) departureMode='closed';
    departureCandidate=null;
  }

  function gap(interrupted=true,activityInterrupted=interrupted) {
    abandonDepartureCandidate();
    prior=null;pending.clear();stationary=null;
    if (activityInterrupted && activityFix && activity?.seconds) activity.gaps=true;
    if (activityInterrupted || !interrupted) activityFix=null;
    if (interrupted && active?.routeEvidence.checkpoints.length && !active.routeEvidence.checkpointGap) {
      active.routeEvidence.checkpointGap=true;
      if (drives.includes(active)) {save();notify();}
    }
  }
  function start(at=Date.now(),vehicle='car',departure='initial') {
    gap(false);
    entryAnchor=null;routeProgress={};
    active={id:crypto.randomUUID(),openedAt:at,startedAt:null,completion:'open',routeEvidence:{checkpoints:[]},vehicle:Object.hasOwn(VEHICLE_CLASSES,vehicle)?vehicle:'car',events:[]};
    departureMode=departure;
    if (departure==='initial') {
      allDriveConsent=enabled && settings.allDrives;
      firstFixConsent=enabled && settings.origins && settings.selected!=='none';
    }
    firstFixPending=departure!=='closed' && firstFixConsent;
    firstFixEarliest=departure==='initial' ? at : -Infinity;
    activity={metres:0,seconds:0,gaps:false};
  }
  function observe(tracker,state,fix,now=Date.now(),vehicle='car') {
    const time=fix.timestamp, rawSpeed=finite(fix.speed)?fix.speed*3.6:null;
    const currentFix=finite(time) && state?.acceptedFix && state.gpsStatus==='fresh' &&
      finite(fix.accuracy) && fix.accuracy>0 && now-time<=GPS_GAP && time-now<=250;
    const speed=rawSpeed ?? state?.visualSpeedKmh ?? state?.speedKmh;
    if (!active) start(time,vehicle,'closed');
    if (currentFix && fix.accuracy<=20 && finite(speed) && finite(fix.latitude) && finite(fix.longitude)) {
      const point=[fix.latitude,fix.longitude];
      if (activityFix) {
        const seconds=(time-activityFix.time)/1000;
        if (seconds>GPS_GAP/1000 && activity.seconds) activity.gaps=true;
        if (seconds>0 && seconds<=GPS_GAP/1000 && speed>3 && activityFix.speed>3) {
          const metres=distanceM(activityFix.point,point);
          if (metres<=Math.max(speed,activityFix.speed)*seconds/3.6+fix.accuracy+activityFix.accuracy+5) {
            activity.metres+=metres;
            activity.seconds+=seconds;
          } else if (activity.seconds) activity.gaps=true;
        }
      }
      activityFix={point,time,speed,accuracy:fix.accuracy};
    } else if (activityFix) {
      if (activity.seconds) activity.gaps=true;
      activityFix=null;
    }
    if (!enabled) return;
    if (!currentFix || fix.accuracy>ACCURACY) {
      if (currentFix && fix.accuracy<=20 && speed>3) departureMode='closed';
      gap(true,false);return;
    }
    if (firstFixPending && time>=firstFixEarliest && settings.origins && settings.selected!=='none') {
      const point=approximateOrigin(fix);
      if (point) {
        firstFixPending=false;
        const zone=originZone(settings.zones,point,settings.selected==='auto' ? null : settings.selected);
        if (zone) active.firstFixZoneId=zone;
        else if (settings.selected==='auto' && !settings.zones.some(zone=>overlapsOriginZone(zone,point)))
          active.firstFixOrigin=point;
      }
    }
    if (departureCandidate && time-departureCandidate.movingAt>GPS_GAP) abandonDepartureCandidate();
    if (departureMode!=='closed' && !active.events.length) {
      const road=state.visualRoad ?? state.road;
      const tunnel=state.inTunnel || tracker.routeById?.get(road?.id)?.tunnel;
      const unsafeStop=tunnel || road?.kind==='expressway' || road?.kind==='ramp';
      const confirmedLocal=state.status==='local' && state.road?.kind==='local' && road?.kind==='local' &&
        !state.candidateRoad && !tunnel;
      if (rawSpeed!=null && rawSpeed<=1 && unsafeStop) departureMode='closed';
      if (rawSpeed!=null && rawSpeed<=1 && !unsafeStop && (departureMode!=='returning' || confirmedLocal)) {
        const since=stationary && time-stationary.time<=GPS_GAP ? stationary.since : time;
        stationary={since,time,origin:settings.origins ? approximateOrigin(fix) : null};
        abandonDepartureCandidate();
      } else if (rawSpeed>3) {
        if (departureCandidate && time>departureCandidate.movingAt && time-departureCandidate.movingAt<=GPS_GAP) {
          active.startedAt=departureCandidate.time;
          active.departureSource='observed';
          firstFixPending=false;
          removeFirstFixOrigin(active);
          departureMode='closed';
          const origin=departureCandidate.origin;
          if (settings.origins && origin && settings.selected!=='none') {
            active.zoneId=originZone(settings.zones,origin,settings.selected==='auto' ? null : settings.selected);
            if (!active.zoneId && settings.selected==='auto' &&
                !settings.zones.some(zone=>overlapsOriginZone(zone,origin))) active.origin=origin;
          }
          departureCandidate=null;
        } else if (stationary && stationary.time-stationary.since>=(departureMode==='returning'?3000:1000) &&
            time>stationary.time && time-stationary.time<=GPS_GAP) {
          departureCandidate={time:Math.round((time+stationary.time)/2),movingAt:time,origin:stationary.origin};
        } else departureMode='closed';
        stationary=null;
      } else {
        stationary=null;
        abandonDepartureCandidate();
        if (rawSpeed==null && speed>3) departureMode='closed';
      }
    }
    if (recordRouteEvidence(active.routeEvidence,routeProgress,tracker,state,fix) && drives.includes(active)) {save();notify();}
    const ramp=tracker.lastRampFix;
    const matchedRamp=tracker.rampTransition?.confidence==='confirmed' && ramp?.time===time;
    const road=matchedRamp ? ramp.road : tracker.byId.get(state.road?.id);
    const distance=matchedRamp ? ramp.match.alongM : state.alongM;
    const reliable=matchedRamp ? fix.accuracy<=8 && ramp.match.distanceM<=8 :
      state.status==='tracking' && state.confidence==='high' && !state.provisional && !state.candidateRoad &&
      !state.inTunnel && road?.chainId && (!state.visualRoad || state.visualRoad.id===road.id ||
        tracker.byId.get(state.visualRoad.id)?.chainId===road.chainId);
    if (reliable && !matchedRamp && state.sessionId && entryAnchor?.sessionId !== state.sessionId) {
      const at = state.mainlineEntryTime;
      const isEstimated = state.entrySource === 'mapped-ramp-boundary-estimate';
      const mappedFix=state.entrySource==='mapped-entry-fix' && finite(at) && at>=active.openedAt &&
        at<=time && time-at<=GPS_GAP;
      const observedEntry = mappedFix || prior?.joiningTo === road.id && time-prior.time <= GPS_GAP;
      const observedAt=mappedFix ? at : time;
      if (observedEntry || isEstimated && finite(at) && at >= active.openedAt) {
        entryAnchor = {sessionId:state.sessionId,time:observedEntry ? observedAt : at,
          source:observedEntry ? 'confirmed-mainline' : 'estimated-boundary',
          ...(isEstimated && finite(at) ? {estimatedBoundaryAt:at} : {})};
      }
    }
    const length=road?.lengthM ?? (matchedRamp && road ? roadLengthM(road) : NaN);
    if (!reliable || !road || !finite(length) || !finite(distance) || distance<0 || distance>length+.05) {
      prior=null;pending.clear();return;
    }
    const sample={road,length,distance:Math.min(distance,length),time,accuracy:fix.accuracy,
      speed:rawSpeed ?? state.speedKmh ?? 0,ramp:!!matchedRamp,
      joiningTo:matchedRamp && tracker.rampTransition.classification==='joining' ? tracker.rampTransition.toRoadId : null};
    const previous=prior;
    prior=sample;
    if (!previous) return;
    const elapsed=time-previous.time;
    let advance=sample.distance-previous.distance, entry=0;
    const switched=road.id!==previous.road.id;
    if (switched) {
      const successors=previous.ramp || sample.ramp ? [] : tracker.successors(previous.road)
        .filter(next=>next.chainId===previous.road.chainId);
      entry=successors.length===1 && successors[0].id===road.id ?
        tracker.pathEntryAt([previous.road,road],1,previous.distance) : NaN;
      advance=previous.length-previous.distance+sample.distance-entry;
    }
    const maxMovement=Math.max(30,previous.speed,sample.speed)/3.6*(elapsed/1000)+previous.accuracy+sample.accuracy+5;
    if (!(elapsed>0 && elapsed<=GPS_GAP && finite(advance) && advance>=-1 && advance<=maxMovement && previous.speed>3 && sample.speed>3)) {
      pending.clear();return;
    }
    const relevant=[...(targets.get(previous.road.id) ?? []),...(switched ? targets.get(road.id) ?? [] : [])].sort((a,b)=>{
      if (a.roadId!==b.roadId) return a.roadId===previous.road.id?-1:1;
      return a.atM-b.atM;
    });
    let changed=false;
    for (const gantry of relevant) {
      if (!!gantry.ramp!==sample.ramp || active.events.some(event=>event.id===gantry.id)) continue;
      const before=gantry.roadId===previous.road.id ? previous.distance-gantry.atM :
        -(previous.length-previous.distance+gantry.atM-entry);
      const after=gantry.roadId===road.id ? sample.distance-gantry.atM :
        previous.length-gantry.atM+sample.distance-entry;
      if (before < -previous.accuracy) pending.set(gantry.id,{time:previous.time,along:before});
      const anchor=pending.get(gantry.id);
      if (!anchor || after<=sample.accuracy) continue;
      pending.delete(gantry.id);
      if (time-anchor.time>6000 || after<=anchor.along) continue;
      const crossing=Math.round(anchor.time+(time-anchor.time)*(-anchor.along)/(after-anchor.along));
      const crossingEntry = entryAnchor?.source && entryAnchor.sessionId === state.sessionId && entryAnchor.time <= crossing ?
        {time:entryAnchor.time,source:entryAnchor.source,...(entryAnchor.estimatedBoundaryAt ? {estimatedBoundaryAt:entryAnchor.estimatedBoundaryAt} : {})} : undefined;
      active.events.push({id:gantry.id,time:crossing,...(crossingEntry ? {entry:crossingEntry} : {})});
      changed=true;
    }
    if (changed) {
      active.events.sort((a,b)=>a.time-b.time);
      if (!drives.includes(active)) drives.push(active);
      prune(now);save();notify();
    }
  }
  return {
    activity:()=>activity?.seconds>0 ? structuredClone(activity) : null,
    start,
    gap,
    end(boundary){
      const completed=active;
      gap(false);active=null;
      if (!boundary && completed && drives.includes(completed)) {
        completed.completion='incomplete';
        forecastRevision++;save();notify();
      }
      const lastCrossing=completed?.events.at(-1)?.time ?? -Infinity;
      const hasActivity=activity?.seconds>=10 && activity.metres>=50;
      const include=completed && (drives.includes(completed) || allDriveConsent && hasActivity);
      if (boundary && include) {
        if (!completed.events.length) completed.routeEvidence={checkpoints:[]};
        completed.endedAt=Math.max(boundary.at,lastCrossing);
        if (activity?.seconds>0) completed.activity={metres:Math.round(activity.metres),
          seconds:Math.round(activity.seconds),gaps:activity.gaps};
        if (!drives.includes(completed)) drives.push(completed);
        completed.endReason=boundary.reason;
        completed.completion=['manual','automatic'].includes(boundary.reason)?'finished':
          boundary.reason==='gps-gap'?'partial':'incomplete';
        forecastRevision++;
        if (finite(boundary.lastFixAt) && boundary.lastFixAt>=lastCrossing && boundary.lastFixAt<=completed.endedAt)
          completed.lastFixAt=boundary.lastFixAt;
        if (['manual','automatic'].includes(boundary.reason) && finite(boundary.arrivalAt) && boundary.arrivalAt>=Math.max(lastCrossing,completed.startedAt ?? completed.openedAt) &&
            boundary.arrivalAt<=completed.endedAt) completed.arrivalAt=boundary.arrivalAt;
        if (settings.destinations && completed.arrivalAt!=null && boundary.reason!=='gps-gap') {
          const destination=approximateOrigin(boundary.point);
          if (destination) {
            completed.destination=destination;
            completed.destinationZoneId=originZone(settings.zones,destination);
          }
        }
        prune(completed.endedAt);save();notify();
        return structuredClone(completed);
      }
      return null;
    },
    observe,
    prune,
    suggestions(journeys,now=Date.now()){prune(now);return recentSuggestions(drives,journeys,dismissed,settings.zones);},
    history(now=Date.now()){prune(now);return structuredClone(drives).reverse();},
    planningHistory(now=Date.now()){prune(now);return structuredClone(drives.filter(drive=>drive.events.length && finishedDrive(drive)));},
    historyStored:()=>historyStored,
    activeRouteEvidence(now=Date.now()){
      if (!active) return null;
      const {routeEvidence,events,zoneId,origin,vehicle}=active;
      return structuredClone({routeEvidence,events,zoneId,origin,vehicle,
        pendingEntrance:now-routeProgress.pendingEntrance?.at<=PENDING_ENTRANCE_MS ? routeProgress.pendingEntrance.id : null});
    },
    forecastRevision:()=>forecastRevision,
    forecastEvidence(now=Date.now()){
      if (!enabled || !active) return null;
      prune(now);
      return {active:{...this.activeRouteEvidence(now),id:active.id,openedAt:active.openedAt,startedAt:active.departureSource==='observed' ? active.startedAt : null,
        entryAt:entryAnchor?.source==='confirmed-mainline' ? entryAnchor.time : null},
        drives:drives.filter(drive=>drive.events.length && finishedDrive(drive)),retentionDays:settings.retention};
    },
    timings(...args){ return this.timingEvidence(...args).stats; },
    timingEvidence(ids,vehicle,origin=null,now=Date.now(),routeContext=null){
      prune(now);
      const matching=drives.filter(drive=>!drive.excluded && drive.vehicle===vehicle &&
        (finishedDrive(drive) || routeContext && driveCompletion(drive)==='partial') &&
        journeySignature(drive.events.map(event=>event.id))===journeySignature(ids) &&
        (!routeContext || (()=> {
          const profile=resolveJourneyRoute(routeContext.journeys ?? [routeContext.journey],drive);
          return profile.route?.routeId===routeContext.routeId &&
            drive.events.at(-1)?.time>=(profile.journey?.learnedAfter ?? 0);
        })()));
      const allowed=matching.filter(drive=>!origin || drive.zoneId===origin ||
        routeContext && drive.routeAssignment?.routeId===routeContext.routeId);
      const timingOptions=routeContext?.timingOptions && {...routeContext.timingOptions,mode:routeContext.mode,asOf:now,retentionDays:settings.retention};
      const supports=stat=>timingOptions ? stat?.estimate!=null : stat?.median!=null;
      const mode=routeContext?.mode;
      const forTarget=options=>{
        const cohorts=recentSuggestions(allowed,[],[],settings.zones,!!routeContext,options);
        const qualified=cohorts.filter(cohort=>cohort.stats.some(row=>mode ?
          (mode!=='first' && supports(row[mode])) || supports(row.interval) :
          [row.departure,row.entry,row.interval].some(supports)));
        const cohort=qualified.length===1 ? qualified[0] : cohorts.length===1 ? cohorts[0] : null;
        return {stats:cohort?.stats ?? [],eligible:cohort?.count ?? 0,split:cohorts.length>1,
          ...(cohort?.validationDrives && {validation:validateRouteTimings(cohort.validationDrives,
            {...options,learnedAfter:routeContext.learnedAfter})})};
      };
      return {...forTarget(timingOptions),matched:matching.filter(finishedDrive).length,
        partial:matching.filter(drive=>driveCompletion(drive)==='partial').length,
        originFiltered:matching.length-allowed.length,sinceReset:!!routeContext?.learnedAfter,
        ...(timingOptions?.nearby?.length ? {nearby:new Map(timingOptions.nearby.map(targetAt=>
          [targetAt,forTarget({...timingOptions,targetAt}).stats]))} : {})};
    },
    assignRoute(id,routeAssignment,excluded=false){
      const drive=drives.find(item=>item.id===id);
      if (!drive) return false;
      const previous={routeAssignment:drive.routeAssignment,excluded:drive.excluded};
      drive.routeAssignment=routeAssignment;
      drive.excluded=excluded;
      if (!save()) {Object.assign(drive,previous);notify();return false;}
      forecastRevision++;
      notify();return true;
    },
    settings:()=>structuredClone(settings),
    destinationsEnabled:()=>settings.destinations,
    configure(values){
      const previous={...settings};
      if ('allDrives' in values) settings.allDrives=!!values.allDrives;
      if (values.allDrives===false) allDriveConsent=false;
      if ('predict' in values) settings.predict=!!values.predict;
      if ('destinations' in values) settings.destinations=!!values.destinations;
      if ('retention' in values) settings.retention=values.retention===90 ? 90 : 30;
      if ('selected' in values) {
        settings.selected=values.selected;
        if (settings.selected==='none') firstFixConsent=firstFixPending=false;
      }
      if ('origins' in values) {
        settings.origins=!!values.origins;
        settings.originsConfigured=true;
        if (!settings.origins) {
          stationary=null;abandonDepartureCandidate();
          firstFixConsent=firstFixPending=false;
          if (active && !drives.includes(active)) {
            removeOrigin(active);
            removeFirstFixOrigin(active);
          }
        }
      }
      const stored=storeSettings();
      if (!stored) Object.assign(settings,previous,
        values.origins===false?{origins:false}:{},values.destinations===false?{destinations:false}:{},
        values.allDrives===false?{allDrives:false}:{},values.predict===false?{predict:false}:{});
      const retained=stored && prune();
      forecastRevision++;
      notify();
      return retained;
    },
    eraseDestinations(){const stored=eraseDestinations();notify();return stored;},
    eraseOrigins(){
      forecastRevision++;
      stationary=null;abandonDepartureCandidate();
      settings.zones=[];
      detachDestination();
      if (settings.selected!=='auto') settings.selected='none';
      firstFixConsent=firstFixPending=false;
      for (const drive of [...drives,active].filter(Boolean)) {
        removeOrigin(drive);
        removeFirstFixOrigin(drive);
      }
      const stored=save(), preferences=storeSettings();
      notify();return stored && preferences;
    },
    saveZone({id,name,radius,fix,center:placement,recorded}){
      const endpoint=recorded?.endpoint;
      const record=recorded && ['origin','destination'].includes(endpoint) &&
        drives.find(drive=>drive.id===recorded.id && finishedDrive(drive) && drive[endpoint]);
      if (recorded && !record || !(settings.origins || settings.destinations || id || record) || !name?.trim() || !Number.isFinite(radius) || radius<100 || radius>2000) return false;
      const zone=settings.zones.find(item=>item.id===id);
      const center=placement && Number.isFinite(placement.accuracy) && placement.accuracy>=1 && placement.accuracy<=200 &&
        Math.abs(placement.latitude)<=90 && Math.abs(placement.longitude)<=180 ?
        {latitude:placement.latitude,longitude:placement.longitude,accuracy:placement.accuracy} : zone || approximateOrigin(fix);
      if (!center || (!zone && settings.zones.length>=20)) return false;
      const updated={...center,id:zone?.id ?? crypto.randomUUID(),name:name.trim().slice(0,48),radius};
      const move=!!zone && materiallyMovedPlace(zone,updated);
      if (record && (move || originZone([...settings.zones.filter(item=>item.id!==updated.id),updated],
        record[endpoint])!==updated.id)) return false;
      return changePlace(()=>{
        settings.zones=settings.zones.filter(item=>item.id!==updated.id).concat(updated);
        if (move) {
          detachDestination(zone.id);
          for (const drive of [...drives,active].filter(Boolean)) {
            if (drive.zoneId===zone.id) removeOrigin(drive);
            if (drive.firstFixZoneId===zone.id) removeFirstFixOrigin(drive);
          }
        }
        if (record && !move) {
          const key=endpoint==='origin'?'zoneId':'destinationZoneId';
          for (const drive of drives) {
            if (finishedDrive(drive) && !drive[key] && (drive===record || sameNearbyPoint(drive[endpoint],record[endpoint])) &&
                originZone(settings.zones,drive[endpoint])===updated.id) drive[key]=updated.id;
          }
        }
      },move || !!record);
    },
    deleteZone(id){
      const selected=settings.selected===id;
      const changed=changePlace(()=>{
        settings.zones=settings.zones.filter(zone=>zone.id!==id);
        detachDestination(id);
        if(selected) settings.selected='none';
        for (const drive of [...drives,active].filter(Boolean)) {
          if (drive.zoneId===id) removeOrigin(drive);
          if (drive.firstFixZoneId===id) removeFirstFixOrigin(drive);
        }
      },true);
      if (changed && selected) firstFixConsent=firstFixPending=false;
      return changed;
    },
    deleteDrive(id){
      const previous=drives;
      drives=drives.filter(drive=>drive.id!==id);
      if (!save()) {drives=previous;notify();return false;}
      forecastRevision++;
      if(active?.id===id) this.end();
      notify();return true;
    },
    enabled:()=>enabled,
    setEnabled(value){
      const stored=write(storage,ENABLED,!!value);
      if (stored || !value) enabled=!!value;
      if (!enabled) {
        allDriveConsent=firstFixConsent=firstFixPending=false;
        if (active && !drives.includes(active)) removeFirstFixOrigin(active);
        this.end();
      }
      forecastRevision++;notify();return stored;
    },
    clear(){
      const previous=drives;
      drives=[];
      if (!save()) {drives=previous;notify();return false;}
      dismissed=[];allDriveConsent=firstFixConsent=firstFixPending=false;this.end();
      forecastRevision++;
      const stored=write(storage,DISMISSED,dismissed);
      notify();return stored;
    },
    dismiss(key){
      if (dismissed.includes(key)) return true;
      const next=[...dismissed,key];
      if (!write(storage,DISMISSED,next)) return false;
      dismissed=next;notify();return true;
    },
  };
}
