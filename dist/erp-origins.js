import { distanceM } from './engine.js';

export const validOrigin = origin => Number.isFinite(origin?.latitude) && Math.abs(origin.latitude) <= 90 &&
  Number.isFinite(origin.longitude) && Math.abs(origin.longitude) <= 180 &&
  Number.isFinite(origin.accuracy) && origin.accuracy > 0 && origin.accuracy <= 80;

export function approximateOrigin(fix) {
  if (!validOrigin(fix)) return null;
  const latitude = Math.round(fix.latitude * 1000) / 1000;
  const longitude = Math.round(fix.longitude * 1000) / 1000;
  const accuracy = Math.ceil(fix.accuracy + distanceM([latitude,longitude],[fix.latitude,fix.longitude]));
  return {latitude,longitude,accuracy};
}

function separation(a,b) {
  return distanceM([a.latitude,a.longitude],[b.latitude,b.longitude]);
}

export function overlapsOriginZone(zone, origin) {
  return separation(zone,origin) <= zone.radius + origin.accuracy + zone.accuracy;
}

export function originZone(zones, origin, selected) {
  if (!origin) return null;
  const candidates = zones.filter(zone => overlapsOriginZone(zone,origin));
  const zone=candidates.length === 1 ? candidates[0] : null;
  return zone && (!selected || zone.id===selected) && separation(zone,origin) + origin.accuracy + zone.accuracy <= zone.radius ? zone.id : null;
}

function withinApproximateSpan(a,b,meters) {
  return !!(a && b && separation(a,b) + a.accuracy + b.accuracy <= meters);
}

export function sameApproximateOrigin(a,b) {
  return withinApproximateSpan(a,b,1000);
}

export function sameNearbyPoint(a,b) {
  return withinApproximateSpan(a,b,250);
}

export function savedPlaceOverlaps(zones, center, radius, id) {
  return zones.filter(zone=>zone.id!==id && separation(zone,center)<=
    zone.radius+radius+zone.accuracy+center.accuracy);
}

export function departurePlaces(drives) {
  const groups=[];
  for (const drive of drives) {
    if (drive.excluded || drive.zoneId || drive.departureSource!=='observed' || !drive.origin) continue;
    const matches=groups.filter(group=>group.samples.every(origin=>sameNearbyPoint(origin,drive.origin)));
    if (!matches.length) groups.push({id:drive.id,at:drive.startedAt,samples:[drive.origin]});
    if (matches.length===1) {
      matches[0].samples.push(drive.origin);
      matches[0].at=Math.max(matches[0].at,drive.startedAt);
    }
  }
  return groups.sort((a,b)=>b.at-a.at).slice(0,10).map(group=>({...group,center:group.samples.reduce((a,b)=>a.accuracy<=b.accuracy?a:b)}));
}

export function materiallyMovedPlace(previous, next) {
  return separation(previous,next)>Math.max(100,previous.accuracy+next.accuracy);
}
