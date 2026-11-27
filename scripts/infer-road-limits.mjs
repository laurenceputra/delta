// Derive pace references from the imported tags without changing those tags.
import { readFileSync, writeFileSync } from 'node:fs';
import { sampleAt } from '../dist/engine.js';

const file = new URL('../dist/data/roads.json', import.meta.url);
const data = JSON.parse(readFileSync(file));
const roads = data.roads;
const tagged = road => Number.isFinite(road?.speedLimit) && road.speedLimit > 0 && road.speedLimit <= 90;
const mainline = road => road.ref && road.chainId && road.highway !== 'motorway_link';
const byId = new Map(roads.map(road => [road.id, road]));
const predecessors = new Map();
const successors = road => [...new Set([
  ...(road.nextRoadIds || []),
  ...(road.routeNextRoadIds || []).map(link => typeof link === 'string' ? link : link.roadId)
])];
for (const road of roads) {
  delete road.inferredSpeedLimit;
  delete road.inferredSpeedLimitMethod;
  for (const id of successors(road)) {
    if (!predecessors.has(id)) predecessors.set(id, []);
    predecessors.get(id).push(road);
  }
}

function neighbour(road, forward) {
  const seen = new Set([road.id]);
  let cursor = road;
  for (;;) {
    const candidates = forward ? successors(cursor).map(id => byId.get(id)) : predecessors.get(cursor.id) || [];
    if (candidates.length !== 1) return null;
    const next = candidates[0];
    if (!next || next.chainId !== road.chainId || next.ref !== road.ref || seen.has(next.id)) return null;
    if (tagged(next) && !next.speedLimits?.length) return next.speedLimit;
    if (next.speedLimits?.length) return null;
    seen.add(next.id);
    cursor = next;
  }
}

const opposite = {N:'S', S:'N', E:'W', W:'E'};
const angleDifference = (a,b) => Math.abs(((a-b+540)%360)-180);
const samples = road => Array.from({length:Math.ceil(road.lengthM/20)+1}, (_,i) =>
  sampleAt(road, Math.min(i*20, road.lengthM)));
const groups = new Map();
for (const road of roads.filter(mainline)) {
  const key = [road.ref, road.travelDirection, !!road.tunnel].join(':');
  if (!groups.has(key)) groups.set(key, []);
  for (const point of samples(road)) {
    groups.get(key).push({point, limit: tagged(road) && !road.speedLimits?.length ? road.speedLimit : null});
  }
}

function across(road) {
  const candidates = groups.get([road.ref, opposite[road.travelDirection], !!road.tunnel].join(':')) || [];
  const limits = new Set();
  for (const point of samples(road)) {
    const near = candidates.filter(({point: other}) =>
      Math.hypot(point.latitude-other.latitude, point.longitude-other.longitude) <= 0.00038 &&
      angleDifference(point.heading, other.heading) >= 145);
    if (!near.length || near.some(item => item.limit == null)) return null;
    for (const item of near) limits.add(item.limit);
    if (limits.size !== 1) return null;
  }
  return [...limits][0] ?? null;
}
for (const road of roads.filter(mainline)) {
  if (tagged(road) || road.speedLimits?.length) continue;
  const mirrored = across(road);
  const before = neighbour(road, false);
  const after = neighbour(road, true);
  const limit = mirrored ?? (before != null && after != null ? Math.min(before,after) : null);
  if (limit != null) {
    road.inferredSpeedLimit = limit;
    road.inferredSpeedLimitMethod = mirrored != null ? 'opposite-carriageway' : 'adjacent-tags';
  }
}
writeFileSync(file, JSON.stringify(data) + '\n');
