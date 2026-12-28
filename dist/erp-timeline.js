import { rateAt } from './erp.js';
import { routeJourney } from './erp-journeys.js';

export function observedDriveTimeline(drive, catalog, snapshot) {
  const byId=new Map(catalog.map(gantry=>[gantry.id,gantry]));
  const first=drive.events[0]?.time;
  const last=drive.events.at(-1)?.time;
  const departure=Number.isFinite(drive.startedAt) && drive.startedAt<=(first ?? drive.endedAt) ? drive.startedAt : null;
  const observedDeparture=departure!=null && drive.departureSource==='observed';
  const endedAt=Number.isFinite(drive.endedAt) && drive.endedAt>=(last ?? drive.openedAt) ? drive.endedAt : null;
  const arrival=Number.isFinite(drive.arrivalAt) && drive.arrivalAt>=(last ?? departure ?? drive.openedAt) && endedAt!=null &&
    drive.arrivalAt<=endedAt && drive.endReason!=='gps-gap' ? drive.arrivalAt : null;
  const lastFix=Number.isFinite(drive.lastFixAt) && drive.lastFixAt>=(last ?? drive.openedAt) && drive.lastFixAt<=endedAt ? drive.lastFixAt : null;
  const endpointAt=arrival ?? (drive.endReason==='gps-gap'?endedAt:lastFix);
  const endpointSource=arrival!=null?'observed-stop':endpointAt!=null?'last-gps-fix':null;
  const crossings=drive.events.map((event,index)=>{
    const gantry=byId.get(event.id);
    const prior=drive.events[index-1];
    return {...event,gantry,charge:gantry ? rateAt(snapshot,gantry.rateKey,drive.vehicle,event.time) : null,
      segmentSeconds:prior && event.time>prior.time ? (event.time-prior.time)/1000 : null};
  });
  const verified=crossings.length>0 && crossings.every(crossing=>crossing.charge!=null);
  const anchors=new Map();
  for (const {entry} of drive.events) if (entry) {
    if (Number.isFinite(entry.time)) anchors.set(entry.source+':'+entry.time,{time:entry.time,source:entry.source});
    if (Number.isFinite(entry.estimatedBoundaryAt)) anchors.set('estimated-boundary:'+entry.estimatedBoundaryAt,
      {time:entry.estimatedBoundaryAt,source:'estimated-boundary'});
  }
  const entry=drive.events.find(event=>event.entry)?.entry;
  const ordered=[...[...anchors.values()].map(anchor=>({...anchor,kind:'entry'})),...crossings.map(event=>({...event,kind:'gantry'}))]
    .sort((a,b)=>a.time-b.time);
  return {first,last,departure,observedDeparture,entry,crossings,ordered,arrival,endedAt,endpointAt,endpointSource,
    journeySeconds:observedDeparture && arrival!=null ? (arrival-departure)/1000 : null,
    toLastFixSeconds:observedDeparture && endpointSource==='last-gps-fix' ? (endpointAt-departure)/1000 : null,
    total:verified ? crossings.reduce((amount,crossing)=>amount+crossing.charge,0) : null,
    durationSeconds:observedDeparture && last!=null ? (last-departure)/1000 : crossings.length>1 ? (last-first)/1000 : null};
}

export function editRouteGantry(route,index,id,seconds,catalog=null) {
  if (!Number.isInteger(index) || index<0 || index>=route.gantries.length ||
      route.gantries.some((value,i)=>i!==index && value===id)) return null;
  const updated={...route,gantries:[...route.gantries],intervals:[...route.intervals]};
  const changed=id!==updated.gantries[index];
  updated.gantries[index]=id;
  if (changed && catalog) {
    const byId=new Map(catalog.map(gantry=>[gantry.id,gantry]));
    const points=updated.gantries.map(value=>byId.get(value));
    if (points.some(point=>!point)) return null;
    const mapped=routeJourney(points);
    if (mapped.incompatible || mapped.gantries.some((point,i)=>point.id!==updated.gantries[i])) return null;
  }
  if (changed && index<updated.intervals.length) updated.intervals[index]=null;
  if (index) updated.intervals[index-1]=seconds;
  else if (route.mode!=='first') updated.firstSeconds=seconds;
  return updated;
}
