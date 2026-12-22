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

export function sameApproximateOrigin(a,b) {
  return !!(a && b && separation(a,b) + a.accuracy + b.accuracy <= 250);
}
