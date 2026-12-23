import { rateAt } from './erp.js';

const MINUTE = 60_000;
const SGT_OFFSET = 8 * 60 * MINUTE;
const STORAGE = 'delta-erp-journeys';

export function sgtParts(timestamp) {
  if (!Number.isFinite(timestamp)) return { date:'', time:'' };
  const iso = new Date(timestamp + SGT_OFFSET).toISOString();
  return { date:iso.slice(0,10), time:iso.slice(11,19) };
}
export function sgtTime(date, time) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !/^\d\d:\d\d(?::\d\d)?$/.test(time)) return NaN;
  const timestamp = Date.parse(date + 'T' + (time.length===5?time+':00':time) + '+08:00');
  return sgtParts(timestamp).date===date && sgtParts(timestamp).time.startsWith(time) ? timestamp : NaN;
}
export function journeySchedule(time, days, now) {
  const {date}=sgtParts(now);
  const today=sgtTime(date,time);
  if (!Number.isFinite(today) || !days?.length) return {date,time,scheduled:false};
  for (let offset=0;offset<=7;offset++) {
    const at=today+offset*1440*MINUTE;
    if (at>=now && days.includes(new Date(at+SGT_OFFSET).getUTCDay()))
      return {...sgtParts(at),scheduled:true};
  }
  return {date,time,scheduled:false};
}

export function rankJourneys(journeys,{now,origin,vehicle}) {
  return journeys.map(journey=>{
    const schedule=journeySchedule(journey.time,journey.days,now);
    const at=sgtTime(schedule.date,schedule.time);
    return {journey,schedule,placeMatch:Boolean(origin && (journey.originZone || journey.timingOrigin)===origin),
      vehicleMatch:journey.vehicle===vehicle,upcoming:at>=now?at:Infinity};
  }).sort((a,b)=>Number(b.placeMatch)-Number(a.placeMatch) ||
    Number(b.vehicleMatch)-Number(a.vehicleMatch) || a.upcoming-b.upcoming);
}

export function upcomingJourney(ranked, now, origin) {
  const candidates=ranked.filter(item=>item.schedule.scheduled && item.vehicleMatch &&
    (!origin || item.placeMatch) && item.upcoming>=now && item.upcoming-now<=120*MINUTE);
  const [first,next]=candidates;
  return first && (!next || next.upcoming-first.upcoming>=5*MINUTE) ? first.journey.id : null;
}

export function describeGantries(gantries, data) {
  const roads = new Map((data?.roads ?? []).map(road => [road.id,road]));
  const chains = new Map((data?.chains ?? []).map(chain => [chain.id,chain]));
  const positions = new Map();
  for (const chain of chains.values()) {
    let id = chain.firstRoadId, distance = 0;
    while (id && !positions.has(id)) {
      const road = roads.get(id);
      if (!road || road.chainId!==chain.id || !Number.isFinite(road.lengthM)) break;
      positions.set(id,distance);
      distance += road.lengthM;
      const next = (road.nextRoadIds ?? []).filter(nextId=>roads.get(nextId)?.chainId===chain.id);
      id = next.length===1 ? next[0] : null;
    }
  }
  return gantries.map(gantry => {
    const road=roads.get(gantry.roadId), chain=chains.get(road?.chainId);
    return {...gantry, ref:gantry.ref || road?.ref || '',
      travelDirection:chain?.travelDirection || road?.travelDirection || '',
      chainId:chain?.id ?? null, routeMetres:positions.has(road?.id) ? positions.get(road.id)+gantry.atM : null};
  });
}
export function routeJourney(gantries) {
  if (gantries.length===0) return {gantries,automatic:false,incompatible:false};
  const directions=new Map();
  let incompatible=false;
  for (const gantry of gantries) {
    if (gantry.ramp || !gantry.ref || !gantry.travelDirection) continue;
    if (directions.has(gantry.ref) && directions.get(gantry.ref)!==gantry.travelDirection) incompatible=true;
    directions.set(gantry.ref,gantry.travelDirection);
  }
  const automatic=!!gantries[0].chainId && gantries.every(g=>!g.ramp && g.chainId===gantries[0].chainId &&
    Number.isFinite(g.routeMetres));
  const ordered=automatic ? [...gantries].sort((a,b)=>a.routeMetres-b.routeMetres) : gantries;
  return {gantries:ordered,automatic,incompatible};
}
export function estimateInterval(from,to) {
  if (from?.chainId == null || from.chainId!==to?.chainId || !Number.isFinite(from.routeMetres) ||
      !Number.isFinite(to.routeMetres) || to.routeMetres<=from.routeMetres) return null;
  // A planning estimate based on mapped distance. Users can set their own timing.
  return Math.max(15,Math.ceil((to.routeMetres-from.routeMetres)/20/15)*15);
}
export function observedJourneyTiming(journey, stats) {
  let usedObserved=false, usedManual=false, broader=false;
  const duration = stat => stat && ('estimate' in stat ? stat.estimate : stat.median);
  const offsets=[];
  for (const [index] of journey.gantries.entries()) {
    const row=stats[index];
    const previous=index ? offsets.at(-1) : 0;
    const anchored=journey.mode==='first' ? null : duration(row?.[journey.mode]);
    const segment=duration(row?.interval);
    const interval=index && segment>0 ? previous+segment : null;
    if (!index && journey.mode==='first') {
      offsets.push(0);
    } else if (Number.isFinite(anchored) && (index ? anchored>previous : anchored>=0)) {
      offsets.push(anchored);
      broader ||= !!row[journey.mode].broader;
      usedObserved=true;
    } else if (interval!=null) {
      offsets.push(interval);
      broader ||= !!row.interval.broader;
      usedObserved=true;
    } else {
      const seconds=index ? journey.intervals[index-1] : journey.firstSeconds;
      if (!Number.isFinite(seconds) || (index ? seconds<=0 : seconds<0))
        return {offsets:[],source:'Timing unavailable'};
      offsets.push(previous+seconds);
      usedManual=true;
    }
  }
  return {offsets,source:usedObserved ? usedManual ? 'Observed median + manual timing' : 'Observed median' : 'Manual fallback',...(broader?{broader}:{})};
}

export function journeyOffsets(journey) {
  if (!journey.gantries.length) return [];
  let seconds=journey.mode==='first' ? 0 : journey.firstSeconds;
  if (!Number.isFinite(seconds) || seconds<0) return [];
  const offsets=[seconds];
  for (const interval of journey.intervals) {
    if (!Number.isFinite(interval) || interval<=0) return [];
    seconds+=interval;
    offsets.push(seconds);
  }
  return offsets.length===journey.gantries.length ? offsets : [];
}
export function quoteJourney(snapshot,catalog,journey,start,offsets=journeyOffsets(journey)) {
  const byId = new Map(catalog.map(gantry=>[gantry.id,gantry]));
  if (!Number.isFinite(start) || !offsets.length || offsets.length!==journey.gantries.length ||
      offsets.some((offset,index)=>!Number.isFinite(offset) || offset<0 || index>0 && offset<=offsets[index-1]))
    return {crossings:[],total:null};
  const crossings=journey.gantries.map((id,index) => {
    const gantry=byId.get(id);
    const time=start+offsets[index]*1000;
    const cents=gantry ? rateAt(snapshot,gantry.rateKey,journey.vehicle,time) : null;
    return {id,gantry,time,cents};
  });
  const total=crossings.some(crossing=>crossing.cents==null) ? null : crossings.reduce((sum,crossing)=>sum+crossing.cents,0);
  return {crossings,total};
}
export function journeyAlternatives(snapshot,catalog,journey,start,offsets=journeyOffsets(journey)) {
  const selected=quoteJourney(snapshot,catalog,journey,start,offsets);
  if (!selected.crossings.length || selected.crossings.some(crossing=>!crossing.gantry)) return [];
  const horizon=60*MINUTE;
  const changes=new Set([start]);
  for (const [index,crossing] of selected.crossings.entries()) {
    const offset=offsets[index]*1000;
    const key=crossing.gantry.rateKey;
    const first=Math.ceil((start-horizon+offset)/MINUTE)*MINUTE;
    for (let time=first;time<=start+horizon+offset;time+=MINUTE) {
      if (rateAt(snapshot,key,journey.vehicle,time-1)!==rateAt(snapshot,key,journey.vehicle,time))
        changes.add(time-offset);
    }
  }
  return [...changes].sort((a,b)=>a-b).map(time=>{
    const {total}=quoteJourney(snapshot,catalog,journey,time,offsets);
    return {time,total,saving:total!=null && selected.total!=null ? selected.total-total : null};
  });
}
export function journeySignature(ids) { return ids.join(','); }
export function loadJourneys(storage=localStorage) {
  try {
    const value=JSON.parse(storage.getItem(STORAGE));
    return Array.isArray(value) ? value.filter(journey=>journey && typeof journey.id==='string' &&
      typeof journey.name==='string' && Array.isArray(journey.gantries) && Array.isArray(journey.intervals))
      .map(journey=>({...journey,routeId:journey.routeId ?? journey.id+':primary'})) : [];
  } catch { return []; }
}
export function storeJourneys(journeys,storage=localStorage) {
  try { storage.setItem(STORAGE,JSON.stringify(journeys)); return true; } catch { return false; }
}
