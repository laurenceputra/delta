import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildNearbyParking } from './build-nearby-parking.mjs';
import { compileSchedule } from './parking-compiler.mjs';
import { nearbyParkingCandidates, parkingAccessAt, parkingQuote, parkingRowLabel, rankNearbyParking,
  readParkingData } from '../dist/nearby-parking.js';
import { distanceM } from '../dist/engine.js';

const load = path => JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'));
const data = load('../dist/data/nearby-parking.json');
const listings = new Map(data.listings.map(row => [row.id,row]));
const at = (clock, day='2027-01-04') => Date.parse(`${day}T${clock}+08:00`);
const lookup = (id, clock, day) => parkingQuote(listings.get(id),at(clock,day));
const rates = (weekday,evening=weekday,saturday='Same as weekdays',holiday='Same as Saturday') => ({
  weekdaysBefore5Or6pm:weekday,weekdaysAfter5Or6pm:evening,saturdays:saturday,sundaysPublicHolidays:holiday,
});
const quote = (tariffs,clock,day) => parkingQuote({schedule:compileSchedule(tariffs)},at(clock,day));

test('strict tariff grammar computes first hours, blocks, free and subsequent charges', () => {
  assert.deepEqual(quote(rates('7am-6pm: $1.50 for 1st hr; $0.80 for sub. 30min'), '10:00'),
    {eligible:true,cents:150,after:'Then $0.80 / 30 min'});
  assert.equal(quote(rates('$0.02 per min'), '10:00').cents,120);
  assert.equal(quote(rates('$0.0375 per min'), '10:00').cents,225);
  assert.equal(quote(rates('$0.036 per min'), '10:00').cents,216);
  assert.equal(quote(rates('$0.45 per 40min'), '10:00').cents,90);
  assert.equal(quote(rates('$0.45 per 40min (Per min Charging)'), '10:00').cents,null);
  assert.equal(quote(rates('$3 for 1st 2hr; $1 every sub. 30min'), '10:00').after,
    'First 2 hr included; then $1.00 / 30 min');
  assert.equal(quote(rates('$3 for 1st hr'), '10:00').after,null);
  assert.equal(quote(rates('$3 for 1st 30min'), '10:00').cents,null);
  assert.equal(quote(rates('$3 per entry'), '10:00').after,'Per entry in this band · Later charges unknown');
  assert.equal(quote(rates('Free daily','-','-',''), '10:00').cents,0);
  for (const text of ['','-','$3.27.00 for 1st hr','Only $1.00 per hour','$1.00 per hour + GST',
    '$2 for 1st hr; $3 for exit','$1 per entry; evening surcharge $3','Free parking*'])
    assert.equal(quote(rates(text), '10:00').cents,null,text);
});

test('subsequent copy distinguishes an included block from separate second-hour and later rates', () => {
  assert.deepEqual(lookup('south-cbd-ntuc-income-centre','10:00','2027-01-10'),
    {eligible:true,cents:300,after:'First 4 hr included; then $3.00 / 4 hr'});
  assert.equal(lookup('south-cbd-ntuc-income-centre','18:00','2027-01-10').after,'First 4 hr included; then check rates');
  assert.equal(lookup('south-cbd-ntuc-income-centre','21:00','2027-01-10').after,null);
  assert.deepEqual(lookup('east-singapore-expo','10:00'),
    {eligible:true,cents:180,after:'Second hour: $1.80; then $1.50 / 30 min'});
  const short = rates('7am-12pm: $1.80 for 1st hr, $1.80 for 2nd hr; $1.50 for sub. 30 min','-');
  assert.equal(quote(short,'09:30').after,'Second hour: $1.80; then $1.50 / 30 min');
  assert.equal(quote(short,'10:00').after,'Second hour: $1.80; then check rates');
  assert.equal(quote(short,'11:00').after,null);
});

test('no blended prices across cutoffs; an exact end can leave the subsequent price unknown', () => {
  const tariff = rates('7am-4.59pm: $3 per hr','5pm-6.59am: $4 per entry');
  assert.deepEqual(quote(tariff,'16:00:00.000'),{eligible:true,cents:300,after:null});
  assert.equal(quote(tariff,'16:00:00.001').cents,null);
  assert.equal(quote(tariff,'17:00').cents,400);
  assert.equal(quote(tariff,'23:31').cents,400);
  assert.equal(quote(tariff,'05:59').cents,400);
  assert.equal(quote(tariff,'06:00:01').cents,null);
  const unlike = rates('7am-6.59am: $4 per entry','7am-6.59am: $4 per entry',
    '7am-6.59am: $6 per entry');
  assert.equal(quote(unlike,'23:31','2027-01-08').cents,null);
  assert.equal(quote(unlike,'03:00','2027-01-09').cents,null);
  assert.equal(quote(rates('7am-7am: $1 per hr capped at $0.50 per day'),'23:31').cents,null);
});

test('Singapore holidays apply only in the dated calendar, not on ERP short eves', () => {
  const tariff = rates('$1 per hour','$1 per hour','$2 per hour','$3 per hour');
  assert.equal(quote(tariff,'14:00','2026-12-24').cents,100);
  assert.equal(quote(tariff,'14:00','2026-12-25').cents,300);
  assert.equal(quote(tariff,'14:00','2026-12-26').cents,200);
  assert.equal(quote(tariff,'14:00','2027-02-08').cents,300);
  for (const day of ['2026-11-22','2028-01-01']) {
    assert.equal(quote(tariff,'14:00',day).cents,null);
    assert.equal(quote(rates('$2 per hour'),'14:00',day).cents,200);
  }
  assert.equal(lookup('orchard-313-somerset','10:00').cents,305);
  assert.equal(lookup('orchard-313-somerset','10:00','2027-01-08').cents,null);
  assert.equal(lookup('orchard-ion-orchard','10:00','2027-01-08').cents,262);
  assert.equal(lookup('south-cbd-resorts-world-sentosa-rws','10:00','2027-01-01').cents,970);
  assert.equal(lookup('central-north-north-east-lentor-modern-mall','10:00','2026-12-31').cents,120);
  assert.equal(lookup('central-north-north-east-lentor-modern-mall','10:00','2027-01-01').cents,null);
});

test('closures and entry restrictions apply without requiring comparable rates', () => {
  for (const [id,time,day] of [
    ['central-north-north-east-singapore-turf-club-stc-carpark-will-close-on-1-sep-2026','10:00','2026-09-01'],
    ['singapore-attractions-national-museum-of-singapore','10:00'],
    ['singapore-attractions-the-arts-house-park-at-new-parliament-house','10:00'],
    ['south-cbd-singapore-general-hospital-carpark-g','17:45'],
    ['south-cbd-singapore-general-hospital-carpark-g','06:30'],
    ['south-cbd-china-square-central','23:30'],
    ['south-cbd-china-square-central','01:00'],
    ['south-cbd-bangkok-bank-building','19:00'],
    ['south-cbd-bangkok-bank-building','15:00','2027-01-09'],
    ['south-cbd-bangkok-bank-building','10:00','2027-01-01'],
    ['south-cbd-far-eastern-bank-building','10:00','2027-01-10'],
    ['south-cbd-keck-seng-tower','10:00','2027-01-10'],
    ['south-cbd-manulife-tower','19:01','2027-01-09'],
    ['south-cbd-ntuc-income-centre','23:01'],
    ['south-cbd-parklane-shopping-mall','10:00','2027-01-10'],
    ['south-cbd-marina-square','10:00','2027-03-31'],
    ['west-devan-nair-institute-for-employment-and-employability','23:01'],
  ]) assert.equal(lookup(id,time,day).eligible,false,`${id} at ${time} on ${day}`);
  assert.equal(lookup('south-cbd-bangkok-bank-building','18:59').eligible,true);
  assert.equal(lookup('south-cbd-china-square-central','23:00').cents,320);
  assert.equal(lookup('south-cbd-singapore-general-hospital-carpark-g','23:00').cents,216);
});

test('fresh access validation independently checks last entry, future denied time, and dated closures', () => {
  const eligible = (id,clock,day)=>parkingAccessAt(at(clock,day))(listings.get(id));
  assert.equal(eligible('south-cbd-bangkok-bank-building','14:59:59','2027-01-09'),true);
  assert.equal(eligible('south-cbd-bangkok-bank-building','15:00','2027-01-09'),false);
  assert.equal(eligible('south-cbd-china-square-central','23:00'),true);
  assert.equal(eligible('south-cbd-china-square-central','23:00:01'),false);
  assert.equal(eligible('south-cbd-singapore-general-hospital-carpark-g','06:00'),true);
  assert.equal(eligible('south-cbd-singapore-general-hospital-carpark-g','06:00:01'),false);
  assert.equal(eligible('south-cbd-marina-square','23:00','2027-03-30'),true);
  assert.equal(eligible('south-cbd-marina-square','23:00:01','2027-03-30'),false);
});

test('inclusive 600 m, unpriced nearest, no comparable quote, and deterministic ties', () => {
  const latitude = metres => metres / 6371008.8 * 180 / Math.PI;
  const row = (id, metres, cents, eligible=true) => ({id,lat:latitude(metres),lng:0,cents,eligible});
  const select = rows => {
    const result=rankNearbyParking(nearbyParkingCandidates(rows,[0,0],row=>row.eligible),
      r=>({eligible:r.eligible,cents:r.cents,after:null}));
    return result && {...result,rows:result.rows.map(row=>({...row,label:parkingRowLabel(row,result.cheapestLabel)}))};
  };
  assert.equal(distanceM([0,0],[latitude(600),0]),600);
  assert.equal(select([row('edge',600,300)]).rows[0].label,'Nearest · Cheapest for 1 hour');
  assert.equal(select([row('out',600.001,0),row('closed',5,0,false)]),null);
  assert.deepEqual(select([row('nearest',1,null),row('b',30,50),row('a',30,50),row('farther',45,50)]).rows
    .map(({id,label})=>[id,label]),[['nearest','Nearest'],['a','Lowest known 1-hour rate']]);
  assert.equal(select([row('nearest',1,null)]).comparable,false);
  assert.equal(select([row('nearest',1,100),row('cheapest',30,50)]).rows[1].label,'Cheapest for 1 hour');
});

test('generated classification covers every listing and retains original evidence', () => {
  assert.equal(JSON.stringify(data),JSON.stringify(buildNearbyParking()));
  assert.equal(data.listings.length,358);
  assert.equal(data.accounts.length,360);
  const read = readParkingData(data);
  assert.equal(read.listings.length,339);
  assert.equal(read.tunnelRoads.size,284);
  assert.ok(read.tunnelRoads.has('osm-way-22694132')); // Farrer Underpass
  assert.throws(()=>readParkingData({...data,listings:[{...data.listings[0],schedule:[[null]]}]}),/Invalid/);
  assert.deepEqual(data.accounts.filter(row=>row.duplicateOf).map(row=>row.duplicateOf).sort(),[
    'central-north-north-east-singapore-turf-club-stc-carpark-will-close-on-1-sep-2026',
    'south-cbd-resorts-world-sentosa-rws',
  ]);
  const totals = parkingCoverage(data);
  console.log('Parking region coverage (priced, distance-only, excluded or closed):',JSON.stringify(totals));
  assert.deepEqual(Object.values(totals.regions),[[58,7,1],[42,1,1],[32,6,1],[112,21,9],[38,7,0],[12,3,9]]);
  assert.deepEqual(totals.unique,[293,45,20]);
});

function parkingCoverage(data) {
  const dates = Array.from({length:7},(_,index)=>at('00:00')+index*86_400_000);
  dates.push(at('00:00','2027-01-01'),at('00:00','2026-12-31'));
  const regions = Object.fromEntries(load('../dist/data/parking-rates.json').categories.map(({id})=>[id,[0,0,0]]));
  const unique = [0,0,0], reasons = {};
  for (const listing of data.listings) {
    const excluded = listing.excluded || listing.closesOn && listing.closesOn <= '2026-12-29';
    const priced = !excluded && dates.some(date=>Array.from({length:96},(_,slot)=>date+slot*900_000)
      .some(time=>parkingQuote(listing,time).cents!==null));
    const column = excluded ? 2 : priced ? 0 : 1;
    if (column===1) {
      const reason = listing.schedule.length===0 ? 'unsupported weekday/holiday qualifiers' :
        listing.schedule.flat().some(band=>band.rule) ? 'no supported full-hour stay (overlap or unsupported billing)' :
          'unrecognized, missing or ambiguous tariff wording';
      reasons[reason]=(reasons[reason] || 0)+1;
    }
    unique[column]++;
    for (const region of listing.regions) regions[region][column]++;
  }
  return {regions,unique,reasons};
}
