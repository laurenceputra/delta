import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileSchedule, compileMonThuFriSun } from './parking-compiler.mjs';

const load = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const output = new URL('../dist/data/nearby-parking.json', import.meta.url);
const tunnelEvidence = new URL('./parking-tunnels.json', import.meta.url);
const source = load('../dist/data/parking-rates.json');
const locations = new Map(load('./parking-locations.json').map(location => [location.name, location]));
const localRoads = load('../dist/data/local-roads.json');
const localRoadIds = new Set(localRoads.roads.map(road=>road.id));
const excluded = {
  'east-tanjong-katong-complex':'closed for redevelopment (SLA; Parking Places (Revocation) Order 2026)',
  'orchard-yotel-singapore-shared-carpark-with-international-building':'same facility as International Building per source',
  'south-cbd-central-mall':'former Central Mall demolished for Union Square (CDL)',
  'south-cbd-conrad-centennial-hotel':'source directs to separately listed Millenia Singapore Basement',
  'south-cbd-great-eastern-centre':'source directs to China Square Central, but the pin is Great Eastern Centre and tariffs conflict',
  'south-cbd-mandarin-oriental-hotel':'source directs to separately listed Marina Square',
  'south-cbd-marina-mandarin-hotel':'source directs to separately listed Marina Square',
  'south-cbd-novotel-clarke-quay':'former hotel demolished for Canninghill Piers (CNA)',
  'south-cbd-pan-pacific-hotel':'source directs to separately listed Marina Square',
  'south-cbd-robertson-walk':'ceased operations on 31 May 2025 for redevelopment (Frasers Property)',
  'south-cbd-the-ritz-carlton-millenia-singapore':'source directs to separately listed Millenia Singapore Basement',
  'singapore-attractions-children-s-museum-singapore-formerly-singapore-philatelic-museum':'pin is the museum; source lists alternatives',
  'singapore-attractions-chinatown-heritage-centre':'pin is the attraction; source lists street/alternate parking',
  'singapore-attractions-haw-par-villa':'mapped lot is at Haw Par Villa; source directs to ORTO',
  'singapore-attractions-hay-dairies-goat-farm':'source directs to the same Sungei Buloh car park already listed',
  'singapore-attractions-national-museum-of-singapore':'closed according to the source',
  'singapore-attractions-singapore-art-museum':'pin is the former museum; source directs to Tanjong Pagar Distripark',
  'singapore-attractions-singapore-mint-coin-gallery':'pin is the attraction; source lists alternatives',
  'singapore-attractions-the-arts-house-park-at-new-parliament-house':'no public parking at the attraction per source',
};
// Block access independent of whether its price parses. An open-hours window
// must contain the whole stay. Last entry limits only the arrival.
const daily = (...rules) => [rules,rules,rules];
const closed = (from,to) => ({ from,to,closed:true });
const open = (from,to,lastEntry) => lastEntry==null ? { from,to } : { from,to,lastEntry };
const access = {
  'south-cbd-bangkok-bank-building': [[open(420,1380,1140)],[open(420,1380,900)],[]],
  'south-cbd-china-square-central': daily(open(360,1440)),
  'south-cbd-far-eastern-bank-building': [null,null,[]],
  'south-cbd-keck-seng-tower': [[open(480,1320)],[open(480,1320)],[]],
  'south-cbd-manulife-tower': [null,[open(360,1200)],[open(360,1200)]],
  'south-cbd-ntuc-income-centre': [[open(390,1380)],[open(390,1380)],null],
  'south-cbd-parklane-shopping-mall': [null,null,[]],
  'south-cbd-sgx-centre': daily(open(420,1320)),
  'south-cbd-singapore-general-hospital-carpark-g': [[closed(420,1080)],null,null],
  'south-cbd-st-joseph-s-church-victoria-street': [[open(450,1320)],[open(1170,1320)],[open(1170,1320)]],
  'west-devan-nair-institute-for-employment-and-employability': daily(open(360,1440)),
  'singapore-attractions-singapore-botanic-gardens': daily(open(420,1350)),
  'singapore-attractions-sungei-buloh-wetland-reserve': daily(open(420,1140)),
  'east-ikea-tampines': daily(open(420,1380)),
  'central-north-north-east-singapore-turf-club-stc-carpark-will-close-on-1-sep-2026': daily(open(540,1380)),
};
const rateOverrides = {
  // Keep source wording untouched. These narrowly scoped equivalents remove
  // verified access/descriptive qualifiers (applied separately above).
  'south-cbd-china-square-central': (s,i) => s.replace(/ \(12 midnight-6(?:\.00)?am: Closed\)/,'')
    .replace(i===1 ? '6.00pm-8.00am next day' : i===2 ? '6.00am-8.00am next day' : '8.00am-6.00am next day',
      i===1 ? '6.00pm-12.00am' : i===2 ? '6.00am-12.00am' : '8.00am-12.00am'),
  'south-cbd-bangkok-bank-building': s => s.replace(/ \(Last entry (?:7\.00|3\.00)pm\)/gi,''),
  'south-cbd-manulife-tower': s => s.replace(' car park closed at 8.00pm',''),
  'south-cbd-ntuc-income-centre': s => s.replace('. After 11.00pm - closed',''),
  'south-cbd-sgx-centre': s => s.replace(' (Car Park closes at 10.00pm daily)',''),
  'south-cbd-chinatown-point': s => s.replaceAll(' (with 9% GST)','').replace('for every','per'),
  'east-changi-airport-hub-and-spoke-car-park-open-air-car-park-between-t2-and-jetquay': s =>
    s.replace(' (Limited parking spaces and on a first-come, first-served basis)',''),
  'central-north-north-east-lentor-modern-mall': s => s.replace(' (Promotional Rate till 31 December 2026)',''),
  'west-devan-nair-institute-for-employment-and-employability': s =>
    s.replace('12 midnight','12.00am').replace('. No parking after 12 midnight.',''),
  'singapore-attractions-reflections-at-bukit-chandu': (s,i) => i===0 ? 'Free daily' : s,
  'singapore-attractions-singapore-city-gallery-ura-centre': s => s.replace(
    '; Public parking is also available at the Erskine Road Off-Street Carpark next to Maxwell Road Food Centre.',''),
  'singapore-attractions-changi-chapel-and-museum': s => s.replace(
    ' (or part thereof, capped at $12 per day)',' or part thereof; capped at $12 per day'),
  'singapore-attractions-sentosa-beach-and-imbiah-car-park': s => s.replace(
    '$2.20 per hr based on per-15 minute charging or part thereof. *Fees will be capped at $10.00 per day',
    '$0.55 per 15 min or part thereof; capped at $10.00 per day'),
  'singapore-attractions-sentosa-tanjong-and-palawan-car-park': s => s.replace(
    '$2.20 per hr based on per-15 minute charging or part thereof. *Fees will be capped at $10.00 per day',
    '$0.55 per 15 min or part thereof; capped at $10.00 per day'),
};
const explicitDays = new Set(['orchard-313-somerset','orchard-ion-orchard','south-cbd-resorts-world-sentosa-rws']);
const closures = {
  'central-north-north-east-singapore-turf-club-stc-carpark-will-close-on-1-sep-2026':'2026-09-01',
  'south-cbd-marina-square':'2027-03-31', // Mall redevelopment closure announced by SingLand.
};

export function buildNearbyParking() {
  const { sourceCommit, wayIds:tunnelWayIds } = JSON.parse(readFileSync(tunnelEvidence,'utf8'));
  assert.equal(sourceCommit,localRoads.metadata.sourceCommit,'Refresh parking tunnel evidence with the corresponding source extract');
  assert.ok(tunnelWayIds.length>0 && new Set(tunnelWayIds).size===tunnelWayIds.length &&
    tunnelWayIds.every(id=>localRoadIds.has(`osm-way-${id}`)));
  const listings = new Map();
  const accounts = [];
  for (const { id,name,category,lat,lng,rates } of source.carparks) {
    const existing = listings.get(name);
    if (existing) {
      assert.deepEqual([lat,lng,rates],existing.source);
      existing.regions.push(category);
      accounts.push({id,category,duplicateOf:existing.id});
      continue;
    }
    const location = locations.get(name);
    assert.deepEqual([lat,lng],[location.lat,location.lng]);
    assert.ok(['parking','representative','property'].includes(location.kind));
    const item = { id,name,lat,lng,kind:location.kind,regions:[category],source:[lat,lng,rates] };
    const restriction = access[id];
    if (excluded[id]) item.excluded = excluded[id];
    else {
      const normalized = Object.fromEntries(Object.entries(rates).map(([key,value],i) => [key,rateOverrides[id]?.(value,i) ?? value]));
      item.schedule = explicitDays.has(id) ? compileMonThuFriSun(normalized) : compileSchedule(normalized);
      if (restriction) item.access = restriction;
      if (closures[id]) item.closesOn = closures[id];
      if (id==='central-north-north-east-lentor-modern-mall') item.ratesUntil = '2027-01-01';
    }
    listings.set(name,item);
    accounts.push({id,category});
  }
  for (const id of [...Object.keys(excluded),...Object.keys(access),...Object.keys(rateOverrides),...Object.keys(closures),...explicitDays])
    assert.ok(accounts.some(row => row.id===id),`Unused parking review rule: ${id}`);
  assert.equal(listings.size,358);
  assert.equal(accounts.filter(row => row.duplicateOf).length,2);
  return { schemaVersion:1, tunnelWayIds, listings:[...listings.values()].map(({source:_,...item}) => item), accounts };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2]==='--extract-tunnels') {
    // Local road assets do not include the underlying OSM tunnel tags. Keep
    // these tags as parking evidence without changing the road-data version.
    const {elements}=JSON.parse(readFileSync(process.argv[3],'utf8'));
    const wayIds=elements.filter(way=>localRoadIds.has(`osm-way-${way.id}`) && way.tags.tunnel && way.tags.tunnel!=='no')
      .map(way=>way.id).sort((a,b)=>a-b);
    assert.ok(wayIds.length);
    writeFileSync(tunnelEvidence,`{\n  "sourceCommit":"${localRoads.metadata.sourceCommit}",\n  "wayIds":${JSON.stringify(wayIds)}\n}\n`);
  }
  const data = buildNearbyParking();
  const serialized = `{\n"schemaVersion":1,\n"tunnelWayIds":${JSON.stringify(data.tunnelWayIds)},\n` +
    `"listings":[\n${data.listings.map(row=>JSON.stringify(row)).join(',\n')}\n],\n` +
    `"accounts":[\n${data.accounts.map(row=>JSON.stringify(row)).join(',\n')}\n]\n}\n`;
  if (process.argv.includes('--check'))
    assert.equal(serialized,readFileSync(output,'utf8'),'Run node scripts/build-nearby-parking.mjs to regenerate parking data');
  else writeFileSync(output,serialized);
}
