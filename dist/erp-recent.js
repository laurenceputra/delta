import { journeySignature, sgtParts } from './erp-journeys.js';
import { roadLengthM } from './engine.js';
import { VEHICLE_CLASSES } from './erp.js';

const KEY='delta-erp-recent';
const ENABLED='delta-erp-recent-enabled';
const DISMISSED='delta-erp-recent-dismissed';
const RETENTION=30*86400_000;
const SPLIT=30*60_000;
const GPS_GAP=2500;
const ACCURACY=12;

function read(storage,key,fallback) {
  try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function write(storage,key,value) {
  try { storage.setItem(key,JSON.stringify(value)); } catch {}
}
function median(values) {
  const sorted=[...values].sort((a,b)=>a-b);
  const middle=Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[middle] : Math.round((sorted[middle-1]+sorted[middle])/2);
}
function finite(value) { return Number.isFinite(value); }
export function recentSuggestions(drives, journeys, dismissed=[]) {
  const saved=new Set(journeys.map(journey=>journeySignature(journey.gantries)));
  const groups=new Map();
  for (const drive of drives) {
    if (!drive.events.length) continue;
    const ids=drive.events.map(event=>event.id), signature=journeySignature(ids);
    const time=sgtParts(drive.events[0].time).time;
    const band=time<'12:00'?'Morning':'Evening';
    const key=band+':'+signature+':'+(drive.vehicle ?? 'car');
    if (saved.has(signature) || dismissed.includes(key)) continue;
    if (!groups.has(key)) groups.set(key,{key,ids,band,drives:[]});
    groups.get(key).drives.push(drive);
  }
  return [...groups.values()].map(group=>{
    const samples=group.drives.sort((a,b)=>b.events[0].time-a.events[0].time);
    const estimates=samples.length>=3?samples:[samples[0]];
    const intervals=group.ids.slice(1).map((_,index)=>median(estimates.map(({events})=>
      Math.max(1,Math.round((events[index+1].time-events[index].time)/1000)))));
    const starts=estimates.filter(sample=>finite(sample.startedAt) && sample.startedAt<=sample.events[0].time);
    const reliable=starts.length>=(samples.length>=3?3:1);
    const durations=starts.map(sample=>Math.round((sample.events[0].time-sample.startedAt)/1000));
    const base=reliable ? (starts[0]?.startedAt ?? samples[0].events[0].time) : samples[0].events[0].time;
    return { key:group.key,ids:group.ids,band:group.band,count:samples.length,latest:samples[0].events[0].time,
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
  let enabled=read(storage,ENABLED,true)!==false;
  let drives=read(storage,KEY,[]);
  drives=Array.isArray(drives) ? drives.filter(drive=>Array.isArray(drive?.events)).map(drive=>({
    openedAt:finite(drive.openedAt)?drive.openedAt:null,
    startedAt:finite(drive.startedAt)?drive.startedAt:null,
    vehicle:Object.hasOwn(VEHICLE_CLASSES,drive.vehicle)?drive.vehicle:'car',
    events:drive.events.filter(event=>Number.isInteger(event?.id) && finite(event.time))
      .map(({id,time})=>({id,time})),
  })) : [];
  let dismissed=read(storage,DISMISSED,[]);
  if (!Array.isArray(dismissed)) dismissed=[];
  let active=null, prior=null, lastMovementAt=null, stationary=null;
  const pending=new Map();

  function save() { write(storage,KEY,drives); }
  function prune(now=Date.now()) {
    const valid=drives.filter(drive=>Array.isArray(drive?.events) && drive.events.length &&
      now-drive.events.at(-1).time<=RETENTION);
    if (valid.length!==drives.length) {drives=valid;save();}
  }
  function gap() { prior=null;pending.clear();stationary=null; }
  function start(at=Date.now(),vehicle='car') {
    gap();
    active={openedAt:at,startedAt:null,vehicle:Object.hasOwn(VEHICLE_CLASSES,vehicle)?vehicle:'car',events:[]};
    lastMovementAt=null;
  }
  function observe(tracker,state,fix,now=Date.now(),vehicle='car') {
    if (!enabled) return;
    const time=fix.timestamp, rawSpeed=finite(fix.speed)?fix.speed*3.6:null;
    if (!finite(time) || !state?.acceptedFix || state.gpsStatus!=='fresh' || !finite(fix.accuracy) || fix.accuracy<=0 ||
        fix.accuracy>ACCURACY || now-time>GPS_GAP || time-now>250) {gap();return;}
    if (!active) start(time,vehicle);
    const moving=(rawSpeed ?? state.speedKmh ?? 0)>3;
    if (moving && time-(lastMovementAt ?? active.openedAt)>SPLIT) start(time,vehicle);
    if (moving) lastMovementAt=time;
    if (time-active.openedAt<=60_000 && !active.events.length && active.startedAt==null) {
      if (rawSpeed!=null && rawSpeed<=1) stationary=time;
      else if (rawSpeed!=null && rawSpeed>3 && stationary!=null && time-stationary<=GPS_GAP)
        active.startedAt=Math.round((time+stationary)/2);
    }
    const ramp=tracker.lastRampFix;
    const matchedRamp=tracker.rampTransition?.confidence==='confirmed' && ramp?.time===time;
    const road=matchedRamp ? ramp.road : tracker.byId.get(state.road?.id);
    const distance=matchedRamp ? ramp.match.alongM : state.alongM;
    const reliable=matchedRamp ? fix.accuracy<=8 && ramp.match.distanceM<=8 :
      state.status==='tracking' && state.confidence==='high' && !state.provisional && !state.candidateRoad &&
      !state.inTunnel && road?.chainId && (!state.visualRoad || state.visualRoad.id===road.id ||
        tracker.byId.get(state.visualRoad.id)?.chainId===road.chainId);
    const length=road?.lengthM ?? (matchedRamp && road ? roadLengthM(road) : NaN);
    if (!reliable || !road || !finite(length) || !finite(distance) || distance<0 || distance>length+.05) {
      prior=null;pending.clear();return;
    }
    const sample={road,length,distance:Math.min(distance,length),time,accuracy:fix.accuracy,
      speed:rawSpeed ?? state.speedKmh ?? 0,ramp:!!matchedRamp};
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
      active.events.push({id:gantry.id,time:crossing});
      changed=true;
    }
    if (changed) {
      active.events.sort((a,b)=>a.time-b.time);
      if (!drives.includes(active)) drives.push(active);
      prune(now);save();notify();
    }
  }
  return {
    start,
    gap,
    end(){gap();active=null;},
    observe,
    prune,
    suggestions(journeys,now=Date.now()){prune(now);return recentSuggestions(drives,journeys,dismissed);},
    enabled:()=>enabled,
    setEnabled(value){enabled=!!value;write(storage,ENABLED,enabled);if (!enabled) this.end();notify();},
    clear(){drives=[];dismissed=[];this.end();save();write(storage,DISMISSED,dismissed);notify();},
    dismiss(key){if (!dismissed.includes(key)) {dismissed.push(key);write(storage,DISMISSED,dismissed);notify();}},
  };
}
