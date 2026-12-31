import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Tracker, sampleAt, distanceM, roadLengthM } from './engine.js';
import { approachLimit, cutoffGuidance, displayErpCountdown, erpClosure, erpNeedsReview, forecastBranchErp, forecastErp, lowerAverage, nextGantry, projectErp, quoteWindow, rateAt } from './erp.js';
import { ERP_SNAPSHOT as snapshot, LIVE_ERP_ENABLED } from './erp-snapshot.js';

const sgt = (clock, day='2026-12-08') => Date.parse(day+'T'+clock+'+08:00');
const rate = (key, time, vehicle='car') => rateAt(snapshot, key, vehicle, time);

test('pinned LTA columns, half-open cutoffs, vehicle multipliers, and unavailable rates', () => {
  const cutoff=sgt('08:35:00');
  assert.deepEqual(['31,33,34','68','35'].map(key => [rate(key,cutoff-1),rate(key,cutoff)]),
    [[350,400],[400,500],[300,300]]);
  const evening=sgt('17:55:00');
  assert.deepEqual(['46,67','51'].map(key => [rate(key,evening-1),rate(key,evening)]),[[400,350],[100,50]]);
  assert.deepEqual(['car','motorcycle','heavy','veryHeavy'].map(v => rate('46,67',evening,v)),[350,175,525,700]);
  assert.equal(rate('51',sgt('18:00:00')),null);
  assert.equal(rate('51',sgt('18:00:00','2026-12-25')),0);
  assert.equal(rate('46,67',sgt('18:00:00','2026-12-12')),0);
  assert.equal(rate('46,67',sgt('18:00:00','2026-12-13')),0);
  for (const eve of ['2026-12-24','2026-12-31']) {
    assert.equal(rate('35',sgt('13:00:00',eve)-1),null);
    assert.equal(rate('35',sgt('13:00:00',eve)),0);
  }
  assert.equal(rate('46,67',sgt('18:00:00','2028-01-03')),null);
  assert.equal(rate('46,67',sgt('18:00:00','2026-11-22')),null);
  assert.equal(rate('unknown',sgt('18:00:00','2026-12-25')),null);
  assert.equal(rate('35',cutoff,'toString'),null);
  assert.equal(LIVE_ERP_ENABLED,true);
  assert.equal(snapshot.reviewStatus,'approved');
});

test('January restores September weekday rates with the published transition bands', () => {
  const jan='2027-01-04';
  const at=clock=>sgt(clock,jan);
  for (const day of ['2027-01-01','2027-01-02','2027-01-03','2027-02-08','2027-03-10','2027-05-17'])
    assert.equal(rate('32,45',sgt('08:40:00',day)),0);
  assert.equal(rate('32,45',sgt('08:40:00')),400);
  assert.equal(rate('32,45',at('08:40:00'),'motorcycle'),250);
  assert.deepEqual(['08:29:59','08:30:00','08:35:00','08:55:00','09:00:00'].map(clock=>
    rate('32,45',at(clock))),[200,350,500,350,200]);
  assert.deepEqual(['16:59:59','17:00:00','17:05:00','17:25:00','17:30:00','17:35:00'].map(clock=>
    rate('51',at(clock))),[null,50,100,100,100,100]);
  assert.equal(rate('46,67',at('19:59:59')),50);
  assert.equal(rate('46,67',at('20:00:00')),null);
  assert.equal(rate('92,93',at('18:40:00')),100);
  assert.equal(rate('54',at('08:35:00')),null);
  assert.deepEqual(quoteWindow(snapshot,'32,45','car',at('08:35:00')-1,at('08:36:00')),
    {min:350,max:500,changes:[{time:at('08:35:00'),before:350,after:500}]});
  for (const day of ['2027-02-05','2027-03-09','2027-10-27','2027-12-24','2027-12-31']) {
    assert.equal(rate('51',sgt('13:00:00',day)-1),null);
    assert.equal(rate('51',sgt('13:00:00',day)),0);
    assert.equal(rate('51',sgt('17:30:00',day)),0);
  }
  const midnight=sgt('00:00:00','2027-01-01');
  assert.equal(rate('32,45',midnight-1),0);
  assert.equal(rate('32,45',midnight),0);
  assert.deepEqual(quoteWindow(snapshot,'32,45','car',midnight-1,midnight),{min:0,max:0,changes:[]});
  const nextQuarter=sgt('00:00:00','2027-03-01');
  assert.equal(erpNeedsReview(snapshot,nextQuarter-1),false);
  assert.equal(erpNeedsReview(snapshot,nextQuarter),true);
  assert.equal(rate('32,45',sgt('08:40:00','2027-03-01')),500);
});

test('the arrival window includes an exact cutoff and rejects any unknown band', () => {
  const time=sgt('17:55:00');
  assert.deepEqual(quoteWindow(snapshot,'46,67','car',time-1,time),{
    min:350,max:400,changes:[{time,before:400,after:350}],
  });
  assert.equal(quoteWindow(snapshot,'51','car',sgt('17:59:00'),sgt('18:00:00')),null);
});

const road = (id, lengthM=3000, rest={}) => ({ id, lengthM, ref:'CTE', direction:'N',
  speedLimit:90,speedLimitSource:'OSM maxspeed tag', ...rest });
const state = (id, alongM=0) => ({ status:'tracking', confidence:'high', gpsStatus:'fresh',
  acceptedFix:true, alongM, road:{id} });
function graph(roads, edges={}) {
  const byId=new Map(roads.map(r=>[r.id,r]));
  return { byId, isMainline:r=>!r.ramp, successors:r=>(edges[r.id]||[]).map(id=>byId.get(id)), pathEntryAt:()=>0 };
}

test('next directed mainline gantry, earlier exit, no ambiguous continuation or weak match', () => {
  const a=road('a',100,{exits:[{atM:50}]}), b=road('b'), c=road('c',3000,{ramp:true});
  const gantries=[{roadId:'b', atM:240, direction:'N'}, {roadId:'a', atM:40, direction:'S'}];
  const t=graph([a,b,c],{a:['b','c']});
  assert.equal(nextGantry(t,state('a'),gantries,5).distanceM,340);
  assert.equal(nextGantry(t,state('a'),gantries,5).exitFirst,true);
  assert.equal(nextGantry(t,state('a',60),gantries,5).exitFirst,false);
  assert.equal(nextGantry(t,state('b',244),gantries,5),null);
  assert.equal(nextGantry(t,{...state('a'),gpsStatus:'weak'},gantries,5),null);
  assert.equal(nextGantry(graph([a,b,road('c')],{a:['b','c']}),state('a'),gantries,5),null);
});

test('LTA gantry pins land near the intended directed segments of the real road graph', () => {
  const tracker=new Tracker(JSON.parse(readFileSync(new URL('./data/roads.json',import.meta.url))));
  for (const gantry of snapshot.gantries) {
    if (gantry.ramp) continue;
    const way=tracker.byId.get(gantry.roadId);
    const point=sampleAt(way,gantry.atM);
    assert.ok(distanceM([point.latitude,point.longitude],[gantry.coordinate[1],gantry.coordinate[0]]) < 1);
    assert.ok(distanceM([point.latitude,point.longitude],[gantry.ltaCoordinate[1],gantry.ltaCoordinate[0]]) < 12);
    assert.equal(way.direction,gantry.direction);
    if ([31,35,46,51].includes(gantry.id)) assert.equal(way.travelDirection,[46,51].includes(gantry.id)?'N':'S');
    const ahead=nextGantry(tracker,state(way.id,gantry.atM-15),snapshot.gantries,5);
    if (gantry.atM>=15) assert.equal(ahead?.gantry,gantry);
    assert.notEqual(nextGantry(tracker,state(way.id,gantry.atM+15),snapshot.gantries,5)?.gantry,gantry);
  }
});

test('both horizons apply, including equality, and the two-minute layout cutoff is exact', () => {
  function get(distance,speedKmh,now=sgt('08:15:00')) {
    const tracker=graph([road('a',20000)]);
    return forecastErp({snapshot:{...snapshot, gantries:[{roadId:'a', atM:distance, direction:'N',rateKey:'35'}]},
      tracker,state:state('a'),accuracyM:5,now,speedKmh,vehicle:'car'});
  }
  assert.equal(get(10000,40).etaSeconds,900);
  assert.equal(get(10001,90),null);
  assert.equal(get(10000,39.99),null);
  assert.equal(get(3000,90).close,true);
  assert.equal(get(3001,90).close,false);
  assert.equal(get(3000,90,sgt('08:15:00','2028-01-03')),null);
});

test('60 km/h eligible and 59 rejected on a confirmed 90 approach after rounding', () => {
  const path=[{road:road('a')},{road:road('b')}];
  assert.equal(approachLimit(path),90);
  assert.equal(approachLimit([...path,{road:road('c',100,{speedLimit:80})}]),null);
  assert.equal(approachLimit([{road:road('c',100,{speedLimitSource:'inferred'})}]),null);
  const now=sgt('17:53:20'), time=now+100_000, accuracyM=5;
  const options={now, accuracyM, speedKmh:90, limitKmh:90,
    cutoff:{time,before:400,after:350},
    rateWindow:(early,late)=>early>=time?{min:350,max:350}:null};
  const at = kmh => kmh*110_000/3600+accuracyM;
  assert.equal(lowerAverage({...options,distanceM:at(80.5)}),80);
  assert.equal(lowerAverage({...options,distanceM:at(79.99)}),79);
  assert.equal(lowerAverage({...options,distanceM:at(60.5)}),60);
  assert.equal(lowerAverage({...options,distanceM:at(59.99)}),null);
  assert.equal(lowerAverage({...options,distanceM:at(60.5),limitKmh:59}),null);
  assert.equal(cutoffGuidance({...options,distanceM:at(69.5)}).lane,true);
  assert.equal(cutoffGuidance({...options,distanceM:at(70.5)}).lane,false);
  assert.equal(lowerAverage({...options,distanceM:at(80.5),speedKmh:80}),null);
  assert.equal(lowerAverage({...options,distanceM:at(80.5),rateWindow:()=>null}),null);
});

test('all expressway rate columns are represented without treating blank columns as free', () => {
  const ids=Object.keys(snapshot.weekday).flatMap(key=>key.split(',').map(Number)).sort((a,b)=>a-b);
  assert.equal(Object.keys(snapshot.weekday).length,19);
  assert.equal(ids.length,28);
  assert.deepEqual([...snapshot.gantries.map(g=>g.id),...snapshot.unmatched].sort((a,b)=>a-b),ids);
  assert.equal(rate('36',sgt('08:05:00')-1),50);
  assert.equal(rate('36',sgt('08:05:00')),100);
  assert.equal(rate('54',sgt('08:05:00')),null);
});

test('live forecast follows a directed AYE mainline, with no reverse or cross-corridor quote', () => {
  const way=road('aye',2000,{ref:'AYE',direction:'E'});
  const opposite=road('reverse',2000,{ref:'AYE',direction:'W'});
  const g={roadId:way.id,direction:'E',atM:600,rateKey:'36'};
  const tracker=graph([way,opposite]);
  const options={snapshot:{...snapshot,gantries:[g]},tracker,accuracyM:5,now:sgt('08:00:30'),speedKmh:80,vehicle:'car'};
  const result=forecastErp({...options,state:state(way.id,300)});
  assert.equal(result?.ref,'AYE');
  assert.equal(result?.price?.min,50);
  assert.equal(forecastErp({...options,state:state(opposite.id,300)}),null);
});

test('ramp quotes require a current confirmed fix already on the reviewed directed link', () => {
  const data=JSON.parse(readFileSync(new URL('./data/roads.json',import.meta.url)));
  data.localRoads=JSON.parse(readFileSync(new URL('./data/local-roads.json',import.meta.url))).roads;
  const tracker=new Tracker(data);
  for (const g of snapshot.gantries.filter(g=>g.ramp)) {
    const road=tracker.routeById.get(g.roadId);
    assert.equal(road.highway,'motorway_link');
    assert.equal(data.localRoads.find(r=>r.id===g.roadId)?.oneway,true);
    const {startCoordinate}=tracker.rampLinks.get(road.id);
    assert.ok(distanceM([...startCoordinate].reverse(),[...road.coordinates[0]].reverse())<2);
    assert.ok(tracker.rampGraph.paths.some(p=>p.linkIds.includes(road.id)));
    const at=sampleAt(road,g.atM);
    assert.ok(distanceM([at.latitude,at.longitude],[g.ltaCoordinate[1],g.ltaCoordinate[0]])<16);
  }
  const gantry=snapshot.gantries.find(g=>g.id===52), way=tracker.routeById.get(gantry.roadId);
  for (const [i,along] of [5,15,25,35,45].entries()) {
    const now=sgt('07:18:00')+i*1000;
    const fix=sampleAt(way,along);
    const current=tracker.update({...fix,accuracy:4,speed:50/3.6,timestamp:now});
    const options={snapshot,tracker,state:current,accuracyM:4,now,speedKmh:50,vehicle:'car'};
    const result=forecastErp(options);
    if (!i) assert.equal(result,null,'the first GPS fix does not confirm the ramp');
    if (i===4) {
      assert.equal(result?.gantry?.id,52);
      assert.equal(result?.price?.min,100);
      assert.equal(forecastErp({...options,now:now+1000}),null,'stale ramp evidence cannot quote');
    }
  }
});

test('a confirmed Upper Cross entry includes the remaining ramp in a conditional CTE forecast', () => {
  const data=JSON.parse(readFileSync(new URL('./data/roads.json',import.meta.url)));
  data.localRoads=JSON.parse(readFileSync(new URL('./data/local-roads.json',import.meta.url))).roads;
  const tracker=new Tracker(data);
  const path = data.rampGraph.paths.find(candidate => candidate.kind === 'joining' &&
    candidate.fromRoadId === 'osm-way-996698202' && candidate.toRoadId === 'osm-way-174552486' &&
    candidate.linkIds.includes('osm-way-480919516'));
  const road = tracker.routeById.get('osm-way-480919516');
  const now = sgt('17:53:03','2026-12-21');
  const rampState = {status:'local',acceptedFix:true,gpsStatus:'fresh',road:{id:road.id},alongM:25};
  tracker.lastRampFix = {road,time:now,match:{alongM:25,distanceM:4}};
  const confirmed = {...tracker.rampTransitionForPaths([path]),confidence:'confirmed'};
  tracker.rampTransition = confirmed;
  const request = {snapshot,tracker,state:rampState,accuracyM:10,now,speedKmh:37,vehicle:'car'};
  const ramp = forecastErp(request);
  assert.equal(ramp.gantry.id,46);
  assert.equal(ramp.path[0].road.id,path.toRoadId);
  assert.equal(ramp.guidance,null);
  const mainline = forecastErp({...request,state:state(path.toRoadId),now:now+1});
  const rampDistance = roadLengthM(road) - 25 + roadLengthM(tracker.routeById.get(path.linkIds.at(-1)));
  assert.ok(Math.abs(ramp.distanceM-mainline.distanceM-rampDistance)<0.05);
  assert.equal(forecastErp({...request,state:{...rampState,candidateRoad:{id:'another'}}}),null);
  tracker.rampTransition = {...confirmed,confidence:'provisional'};
  assert.equal(forecastErp(request),null);
  tracker.rampTransition = {...confirmed,classification:'leaving'};
  assert.equal(forecastErp(request),null);
  tracker.rampTransition = {...confirmed,candidatePaths:[path,{...path,linkIds:[road.id]}]};
  assert.equal(forecastErp(request),null);
});

test('missing evening rate at CTE 51 gives way to the verified price at downstream 46', () => {
  const way=road('cte',4000), tracker=graph([way]);
  const gantries=[
    {id:51,roadId:way.id,direction:'N',atM:2470,rateKey:'51'},
    {id:46,roadId:way.id,direction:'N',atM:3394,rateKey:'46,67'},
  ];
  const common={snapshot:{...snapshot,gantries},tracker,accuracyM:5,vehicle:'car'};
  const before=forecastErp({...common,state:state(way.id),now:sgt('18:02:57'),speedKmh:68});
  assert.equal(before.gantry.id,46);
  assert.ok(before.etaSeconds>120);
  assert.equal(before.price.min,300);
  assert.deepEqual(before.skippedGantries.map(g=>g.id),[51]);
  assert.equal(before.peek.kind,"before");
  assert.equal(before.peek.gantry.id,51);
  const noDownstream=forecastErp({...common,snapshot:{...snapshot,gantries:gantries.slice(0,1)},
    state:state(way.id),now:sgt('18:02:57'),speedKmh:68});
  assert.equal(noDownstream.gantry.id,51);
  assert.equal(noDownstream.price,null);
  const straddle=forecastErp({...common,state:state(way.id),now:sgt('17:57:49'),speedKmh:68});
  assert.equal(straddle.gantry.id,51);
  assert.equal(straddle.price,null);
  assert.equal(straddle.skippedGantries.length,0);
  const after=forecastErp({...common,state:state(way.id,2475+1),now:sgt('18:04:59'),speedKmh:87});
  assert.equal(after.gantry.id,46);
  assert.equal(after.price.min,300);
  assert.equal(after.price.max,300);
});

test('January’s priced CTE transition keeps the nearer gantry and its ETA', () => {
  const way=road('cte',4000), tracker=graph([way]);
  const gantries=[
    {id:51,roadId:way.id,direction:'N',atM:1000,rateKey:'51'},
    {id:46,roadId:way.id,direction:'N',atM:1700,rateKey:'46,67'},
  ];
  const request={snapshot:{...snapshot,gantries},tracker,state:state(way.id),accuracyM:5,
    now:sgt('17:30:00','2027-01-04'),speedKmh:72,vehicle:'car'};
  const downstream=forecastErp({...request,snapshot:{...snapshot,gantries:gantries.slice(1)}});
  assert.equal(downstream.price.min,200);
  const quote=forecastErp(request);
  assert.equal(quote.gantry.id,51);
  assert.equal(quote.etaSeconds,50);
  assert.equal(quote.price.min,100);
  assert.equal(quote.price.max,100);
  assert.equal(forecastErp({...request,now:sgt('17:30:00','2027-01-01')}),null);
});

test('peek uses only an adjacent priced gantry within both spacing limits', () => {
  const way=road('cte',6000,{exits:[{atM:900}]}), tracker=graph([way]);
  const g=(id,atM)=>({id,roadId:way.id,direction:'N',atM,rateKey:'46,67'});
  const get=(distance,speedKmh=80)=>forecastErp({snapshot:{...snapshot,
    gantries:[g(1,500),g(2,distance),g(3,distance+200)]},tracker,state:state(way.id),
    now:sgt('18:03:00'),vehicle:'car',accuracyM:5,speedKmh});
  assert.equal(get(2000).peek.gantry.id,2);
  assert.equal(get(2000).peek.exitFirst,true);
  assert.equal(get(2001).peek,undefined);
  assert.equal(get(1900,40).peek,undefined);
  assert.ok(snapshot.gantries.every(g=>g.location?.length));
});

test('verified free gantries yield to payable ones without masking missing rates or adding a peek', () => {
  const way = road('mainline',12000), tracker = graph([way]);
  const gantry = (id,atM,rateKey) => ({id,atM,rateKey,roadId:way.id,direction:'N'});
  const free = gantry(1,500,'free'), paid = gantry(2,950,'35'), unknown = gantry(3,700,'54');
  const freeLater = gantry(4,1200,'free'), paidLater = gantry(5,1400,'35');
  const freeOutcomes = [];
  const forecast = gantries => forecastErp({snapshot:{...snapshot,gantries,
    weekday:{...snapshot.weekday,free:[[0,1440,0]]}},tracker,state:state(way.id),
    now:sgt('08:10:00'),accuracyM:5,speedKmh:80,vehicle:'car',
    onFreeExhaustion:()=>freeOutcomes.push(gantries)});

  const quote = forecast([free,paid,freeLater,paidLater]);
  assert.equal(quote.gantry,paid);
  assert.deepEqual(quote.skippedGantries,[]);
  assert.equal(quote.peek,undefined);
  assert.equal(forecast([free,unknown]).gantry,unknown);
  assert.equal(forecast([unknown,freeLater]).gantry,unknown);
  assert.equal(forecast([free,{...paid,atM:10001}]),null);
  assert.equal(forecast([free]),null);
  assert.equal(freeOutcomes.length,2);
});

test('a verified free approach still quotes a nearby future charge and a window spanning it', () => {
  const way = road('cutoff'), tracker = graph([way]);
  const gantry = {id:1,atM:1000,rateKey:'opening',roadId:way.id,direction:'N'};
  const tariff = {...snapshot,gantries:[gantry],weekday:{...snapshot.weekday,
    opening:[[0,482,100],[482,485,0],[485,1440,200]]}};
  let exhausted = false;
  const forecast = clock => forecastErp({snapshot:tariff,tracker,state:state(way.id),accuracyM:5,
    now:sgt(clock),speedKmh:80,vehicle:'car',onFreeExhaustion:()=>{exhausted=true;}});

  const buffer = forecast('08:02:30');
  assert.deepEqual([buffer.price.min,buffer.price.max],[0,0]);
  assert.deepEqual(buffer.nextChange,{time:sgt('08:05:00'),before:0,after:200});
  assert.ok(buffer.arrivalWindow.latest < buffer.nextChange.time);
  const mixed = forecast('08:04:15');
  assert.deepEqual([mixed.price.min,mixed.price.max],[0,200]);
  assert.equal(mixed.nextChange.time,sgt('08:05:00'));
  assert.equal(exhausted,false);
});

test('earlier cutoff uses the real boundary and permits no false out-of-reach claim', () => {
  const now=sgt('08:04:30'), cutoff={time:now+30_000,before:200,after:300};
  const options={now,cutoff,speedKmh:90,limitKmh:90,accuracyM:10};
  assert.deepEqual(cutoffGuidance({...options,distanceM:760}),{kind:'unreachable',average:91,limitKmh:90});
  assert.equal(cutoffGuidance({...options,distanceM:755}),null);
  assert.deepEqual(cutoffGuidance({...options,distanceM:680}),{kind:'earlier',average:83});
});

test('forecast offers a buffered later-rate threshold when the current ETA straddles the cutoff', () => {
  const way=road('cutoff',4000), tracker=graph([way]);
  const gantry={id:46,roadId:way.id,direction:'N',atM:1390,rateKey:'46,67'};
  const opts={snapshot:{...snapshot,gantries:[gantry]},tracker,state:state(way.id),
    accuracyM:5,now:sgt('17:53:55'),speedKmh:77,vehicle:'car'};
  const result=forecastErp(opts);
  assert.deepEqual([result.price.min,result.price.max],[350,400]);
  assert.deepEqual(result.guidance,{kind:'slower',average:66,lane:true});
  assert.equal(forecastErp({...opts,speedKmh:60}).guidance,null,'current pace already gets cheaper rate');
});

test('a GPS gap widens the window, keeps the same gantry and falls back to the schedule', () => {
  const now = sgt('17:53:00');
  const cutoff = sgt('17:55:00');
  const gantry = { id:46, roadId:'cte', direction:'N', atM:2300, rateKey:'46,67' };
  const tracker = graph([road(gantry.roadId,4000)]);
  const quote = forecastErp({ snapshot:{...snapshot,gantries:[gantry]}, tracker,
    state:state(gantry.roadId), accuracyM:5, now, speedKmh:80, vehicle:'car' });
  assert.equal(quote.price.min,400);
  assert.equal(quote.price.max,400);
  const repriced = projectErp(snapshot,quote,now,'heavy');
  assert.equal(repriced.price.min,600);
  assert.deepEqual(repriced.nextChange,{time:cutoff,before:600,after:525});
  const widened = projectErp(snapshot,quote,now+12_000,'car');
  assert.equal(widened.gantry,gantry);
  assert.equal(widened.etaSeconds,91.5);
  assert.deepEqual(widened.price,{min:350,max:400,changes:[{time:cutoff,before:400,after:350}]});
  assert.equal(widened.guidance,null);
  assert.equal(widened.peek,null);
  const late = projectErp(snapshot,quote,cutoff+1000,'car');
  assert.equal(late.gantry,gantry);
  assert.equal(late.etaSeconds,0);
  assert.equal(late.price,null);
  assert.equal(late.scheduledCents,350);
  const unverified = projectErp(snapshot,quote,sgt('17:55:00','2028-01-03'),'car');
  assert.equal(unverified.price,null);
  assert.equal(unverified.scheduledCents,null);
  assert.equal(unverified.nextChange,undefined);
});

test('lower-rate guidance extends beyond two minutes and follows the current-speed floor', () => {
  const now=sgt('17:52:00'), time=now+170_000, accuracyM=5;
  const options={now,accuracyM,limitKmh:90,cutoff:{time,before:400,after:350},
    rateWindow:early=>early>=time+10_000 ? {min:350,max:350} : null};
  const at = kmh => kmh*180_000/3600+accuracyM;
  assert.deepEqual(cutoffGuidance({...options,speedKmh:92,distanceM:at(69.9)}),
    {kind:'slower',average:69,lane:true});
  assert.deepEqual(cutoffGuidance({...options,speedKmh:92,distanceM:at(70.1)}),
    {kind:'slower',average:70,lane:false});
  assert.equal(lowerAverage({...options,speedKmh:66,distanceM:at(56.1)}),56);
  assert.equal(lowerAverage({...options,speedKmh:66,distanceM:at(55.9)}),null);
  assert.equal(lowerAverage({...options,speedKmh:74,distanceM:at(59.9)}),null);
  assert.equal(lowerAverage({...options,speedKmh:74,smoothedSpeedKmh:66,distanceM:at(56.1)}),56);
  assert.equal(lowerAverage({...options,speedKmh:60,smoothedSpeedKmh:67,distanceM:at(61)}),null);
  assert.equal(lowerAverage({...options,speedKmh:64,smoothedSpeedKmh:80,distanceM:at(67)}),null,
    'current speed already clears the ten-second buffer');
  assert.equal(lowerAverage({...options,speedKmh:80,smoothedSpeedKmh:64,distanceM:at(67)}),null,
    'smoothed speed already clears the ten-second buffer');
  assert.equal(lowerAverage({...options,speedKmh:80,smoothedSpeedKmh:80,distanceM:at(67)}),67);
  assert.equal(lowerAverage({...options,speedKmh:90,limitKmh:75,distanceM:at(80)}),75);
  const tracker=graph([road('cte',6000)]);
  const gantry={id:46,roadId:'cte',direction:'N',atM:at(70.1),rateKey:'46,67'};
  const quote=forecastErp({snapshot:{...snapshot,gantries:[gantry]},tracker,state:state('cte'),
    accuracyM,now:sgt('17:52:10'),speedKmh:92,vehicle:'car'});
  assert.ok(quote.etaSeconds > 120);
  assert.deepEqual(quote.guidance,{kind:'slower',average:70,lane:false});
});

test('real CTE northbound forecast continues across the unpriced positioning window at gantry 51', () => {
  const data = JSON.parse(readFileSync(new URL('./data/roads.json',import.meta.url)));
  data.localRoads = JSON.parse(readFileSync(new URL('./data/local-roads.json',import.meta.url))).roads;
  const tracker = new Tracker(data);
  const approach = tracker.byId.get('osm-way-652553047');
  const quotes = [];
  let crossing;
  for (const [index,along] of [3,20,37,58.41,80].entries()) {
    const now = sgt('18:03:00') + index * 1000;
    const current = tracker.update({...sampleAt(approach,along),accuracy:5,speed:80/3.6,timestamp:now});
    const options = { snapshot, tracker, state:current, accuracyM:5, now, speedKmh:80, vehicle:'car' };
    quotes.push(forecastErp(options));
    if (index === 3) crossing = options;
  }
  for (const quote of quotes.slice(2)) {
    assert.equal(quote?.gantry.id,46);
    assert.equal(quote.price.min,300);
  }
  assert.ok(quotes[2].etaSeconds > quotes[3].etaSeconds && quotes[3].etaSeconds > quotes[4].etaSeconds);
  assert.equal(nextGantry(tracker,crossing.state,snapshot.gantries,5,crossing.now),null);
  assert.deepEqual(quotes[3].skippedGantries.map(gantry=>gantry.id),[51]);
  assert.equal(quotes[3].peek,undefined);
  assert.equal(quotes[3].guidance,null);

  const at = (clock, day) => forecastErp({...crossing,now:sgt(clock,day)});
  assert.equal(at('17:58:00'),null,'fully priced crossing remains ambiguous');
  assert.equal(at('18:00:04'),null,'plausible past crossing includes the prior tariff');
  assert.equal(at('18:03:00','2026-12-12'),null,'a verified zero rate remains a rated crossing');
  assert.equal(at('18:03:00','2028-01-03'),null,'expired snapshot cannot justify crossing');
  assert.equal(at('17:30:30','2027-01-04'),null,'published transition also leaves this uncertain crossing ambiguous');
  assert.equal(at('18:03:00','2027-01-04'),null,'the restored band prices this uncertain crossing');
  assert.equal(forecastErp({...crossing,vehicle:'unknown'}),null);
  assert.equal(forecastErp({...crossing,snapshot:{...snapshot,reviewStatus:'draft'}}),null);
  assert.equal(forecastErp({...crossing,snapshot:{...snapshot,
    weekday:{...snapshot.weekday,'46,67':[]}}}),null,'no fallback when the downstream rate is unverified');

  for (const band of [undefined,[],[[0,1440,null]],[[0,1440,'invalid']]]) {
    assert.equal(forecastErp({...crossing,snapshot:{...snapshot,
      weekday:{...snapshot.weekday,'51':band}}}),null);
  }
});


test('a real CTE southbound quote survives the rounded matched endpoint', () => {
  const data = JSON.parse(readFileSync(new URL('./data/roads.json',import.meta.url)));
  const tracker = new Tracker(data);
  const matched = 'osm-way-167823735';
  const successor = 'osm-way-482107096';
  const gantry = 'osm-way-482108838';
  const at = sgt('07:50:26','2026-12-17');
  const forecast = (id,alongM,onUncertainCrossing) => forecastErp({
    snapshot,tracker,state:state(id,alongM),accuracyM:3.8,now:at,speedKmh:72,vehicle:'car',onUncertainCrossing,
  });

  const sequence = [forecast(matched,0), forecast(matched,20.4074890777), forecast(successor,20)];
  assert.deepEqual(sequence.map(q=>[q.gantry.id,q.price.min,Math.ceil(q.etaSeconds)]),
    [[31,100,23],[31,100,22],[31,100,21]]);
  assert.equal(forecast(matched,20.4).distanceM,sequence[1].distanceM);
  assert.equal(forecast(matched,20.45).distanceM,sequence[1].distanceM);
  for (const bad of [-0.001,NaN,Infinity,20.451])
    assert.equal(forecast(matched,bad,()=>assert.fail('invalid offset is not a crossing')),null);

  let crossings = 0;
  assert.equal(forecast(gantry,17.02,()=>crossings++),null);
  assert.equal(crossings,1,'charged crossing is signaled explicitly');

  const pathEntryAt = tracker.pathEntryAt.bind(tracker);
  tracker.pathEntryAt = (path,index,origin) => {
    assert.equal(origin,20.4,'successor lookup receives the normalized matched origin');
    return pathEntryAt(path,index,origin);
  };
  assert.equal(forecast(matched,20.4074890777).distanceM,sequence[1].distanceM);
  tracker.pathEntryAt = () => 170.61;
  assert.equal(forecast(matched,20.4),null,'successor offsets cannot use matched-endpoint tolerance');
});

test('a historical projection with an unknown arrival rate keeps only the current schedule',()=>{
  const day='2026-12-21';
  const now=sgt('17:53:00',day);
  const quote={gantry:{rateKey:'51'},observedAt:now,etaSeconds:1800,
    history:{only:true,confidence:'high'},
    nextChange:{time:sgt('17:55:00',day),before:100,after:50},
    arrivalWindow:{earliest:sgt('18:16:00',day),latest:sgt('18:29:00',day)}};
  const unknown=projectErp(snapshot,quote,now,'car');
  assert.equal(unknown.price,null);
  assert.equal(unknown.scheduledCents,100);
  assert.equal(unknown.nextChange,undefined);
  assert.equal(unknown.etaSeconds,1800);
  const afterCutoff=projectErp(snapshot,{...quote,etaSeconds:240,
    arrivalWindow:{earliest:sgt('17:56:30',day),latest:sgt('17:57:30',day)}},now,'car');
  assert.deepEqual(afterCutoff.price,{min:50,max:50,changes:[]});
  assert.equal(afterCutoff.nextChange,undefined);
});

test('northbound CTE at 08:44 uses source blanks, dated closures and separate directed geometry', () => {
  const vehicles=['car','motorcycle','heavy','veryHeavy'];
  for (const key of ['51','46,67']) {
    for (const day of ['2026-11-23','2026-12-08','2027-01-04','2027-03-01','2028-01-03'])
      for (const vehicle of vehicles) assert.equal(rate(key,sgt('08:44:00',day),vehicle),null);
    for (const day of ['2026-12-25','2026-12-27','2027-01-01','2027-02-08'])
      for (const vehicle of vehicles) assert.equal(rate(key,sgt('08:44:00',day),vehicle),0);
  }
  const [before,after,ramp]=[51,46,67].map(id=>snapshot.gantries.find(gantry=>gantry.id===id));
  assert.equal(before.roadId,'osm-way-652553047');
  assert.equal(after.roadId,'osm-way-638061573');
  assert.equal(ramp.roadId,'osm-way-479176453');
  assert.equal(ramp.ramp,true);
  assert.equal(after.rateKey,ramp.rateKey);
  assert.equal(before.rateKey,'51');
  const graph=JSON.parse(readFileSync(new URL('./data/roads.json',import.meta.url)));
  const local=JSON.parse(readFileSync(new URL('./data/local-roads.json',import.meta.url)));
  const link=local.roads.find(road=>road.id===ramp.roadId);
  const point=sampleAt(link,ramp.atM);
  assert.ok(distanceM([point.latitude,point.longitude],[...ramp.ltaCoordinate].reverse())<3);
  assert.ok(graph.rampGraph.paths.some(path=>path.kind==='transfer' &&
    path.linkIds.includes(ramp.roadId) && graph.roads.find(road=>road.id===path.fromRoadId)?.ref==='PIE' &&
    graph.roads.find(road=>road.id===path.toRoadId)?.ref==='CTE'));
});


function branchDrive(clock, speedKmh, day='2026-12-30') {
  const graph=JSON.parse(readFileSync(new URL('./data/roads.json',import.meta.url)));
  const {roads:localRoads}=JSON.parse(readFileSync(new URL('./data/local-roads.json',import.meta.url)));
  const tracker=new Tracker({...graph,localRoads});
  let now=sgt(clock,day)-4000;
  return {
    fix(segment, alongM, accuracyM=5, reverse=false) {
      now+=1000;
      const road=tracker.routeById.get('osm-way-'+segment);
      const position=sampleAt(road,alongM);
      if (reverse) position.heading=(position.heading+180)%360;
      const state=tracker.update({...position,speed:speedKmh/3.6,accuracy:accuracyM,timestamp:now});
      const request={snapshot,tracker,state,accuracyM,now,speedKmh:state.speedKmh,vehicle:'car'};
      const primary=forecastErp(request);
      return {state,primary,branches:forecastBranchErp({...request,primaryQuote:primary})};
    }
  };
}

test('PIE westbound offers two distinct branches from the CTE exit and clears them when it stays on PIE', () => {
  const drive=branchDrive('17:49:41',60);
  for(const distance of [150,166,183]) drive.fix('174552510',distance);
  const atFork=drive.fix('174552510',199);
  assert.equal(atFork.primary,null);
  assert.deepEqual(atFork.branches.map(quote=>[quote.gantry.id,quote.branchDestination,quote.price,quote.guidance]),
    [[31,'CTE southbound',null,null],[68,'PIE / Serangoon slip',null,null]]);
  assert.ok(Math.abs(atFork.branches[0].approachM-484)<2);
  assert.equal(atFork.state.exits[0].name,'CTE');
  for(const [segment,positions] of [
    ['174552510',[275,336]],['44818696',[30,80]],['479175248',[9]],['479175247',[40,90,155]],['479175770',[14]]
  ]) for(const position of positions) drive.fix(segment,position);
  assert.deepEqual(drive.fix('540558349',8).branches,[],'the first fix past the junction removes the optional quotes');
  drive.fix('540558349',28);
  const continued=drive.fix('540558349',48);
  assert.equal(continued.state.status,'tracking');
  assert.deepEqual(continued.branches,[]);
});

test('PIE eastbound groups shared ramp gantry 67 and drops speculation on weak GPS', () => {
  const drive=branchDrive('17:50:00',55);
  for(const distance of [70,85,100]) drive.fix('649791834',distance);
  const quote=drive.fix('649791834',115).branches;
  assert.deepEqual(quote.map(option=>[option.gantry.id,option.branchDestination]),
    [[67,'Upper Serangoon Road exit']]);
  assert.ok(quote[0].price.min>0);
  assert.equal(quote[0].onRamp,false);
  const entered=drive.fix('22295563',5);
  assert.deepEqual(entered.branches.map(option=>option.gantry.id),[67]);
  assert.equal(entered.branches[0].onRamp,true);
  assert.ok(entered.branches[0].distanceM<quote[0].distanceM);
  assert.deepEqual(drive.fix('22295563',15,35).branches,[]);
});

test('Tampines Road conditionally prices KPE before the ramp and hands off without a duplicate', () => {
  const drive=branchDrive('08:15:00',40);
  drive.fix('639300352',1,4);
  drive.fix('639300352',4,4);
  const local=drive.fix('639300352',8,4);
  assert.equal(local.state.status,'local');
  assert.deepEqual(local.branches.map(option=>[option.gantry.id,option.branchDestination,option.price.min]),
    [[50,'KPE southbound',400]]);
  for(const distance of [5,15,30,50,70]) drive.fix('32792384',distance,4);
  drive.fix('703030813',5,4);
  const ramp=drive.fix('703030813',15,4);
  assert.equal(ramp.primary.gantry.id,50);
  assert.ok(ramp.primary.joining.includes('osm-way-703030813'));
  assert.deepEqual(ramp.branches,[]);
});

test('a branch forecast leaves the stay-on mainline quote unchanged', () => {
  const drive=branchDrive('08:20:10',65);
  for(const distance of [80,98,116]) drive.fix('174552484',distance);
  const {primary,branches}=drive.fix('174552484',134);
  assert.equal(primary.gantry.id,35);
  assert.ok(primary.price.min>0);
  assert.deepEqual(branches.map(option=>[option.gantry.id,option.branchDestination,option.guidance]),
    [[68,'PIE / Serangoon slip',null]]);
});


test('Mount Pleasant Road uses the directed approach to the mapped PIE entrance on a two-way way', () => {
  const toward=branchDrive('08:20:00',40);
  for(const distance of [105,94,83]) toward.fix('464220062',distance,4,true);
  const approaching=toward.fix('464220062',72,4,true);
  assert.equal(approaching.state.matchDirection,-1);
  assert.deepEqual(approaching.branches.map(option=>[option.gantry.id,option.branchDestination]),
    [[38,'PIE eastbound']]);
  assert.ok(Math.abs(approaching.branches[0].approachM-72)<1);

  const away=branchDrive('08:20:00',40);
  for(const distance of [72,83,94]) away.fix('464220062',distance,4);
  const departing=away.fix('464220062',105,4);
  assert.equal(departing.state.matchDirection,1);
  assert.deepEqual(departing.branches,[]);
});


test('indistinguishable paths to one gantry use one conditional arrival range and its full tariff window', () => {
  const drive=branchDrive('08:20:00',65);
  for(const distance of [13,21,27]) drive.fix('786432829',distance);
  const {branches}=drive.fix('786432829',34);
  assert.deepEqual(branches.map(option=>[option.gantry.id,option.branchDestination]),[[35,'CTE southbound']]);
  const option=branches[0];
  assert.ok(option.latestEtaSeconds>option.etaSeconds);
  assert.deepEqual(option.price,quoteWindow(snapshot,option.gantry.rateKey,'car',
    option.arrivalWindow.earliest,option.arrivalWindow.latest));
  assert.equal(option.nextChange,undefined);
});

test('the same gantry can have a different crossing rate on a separately signed turn', () => {
  const drive=branchDrive('08:02:28',42,'2027-01-05');
  for(const distance of [26,38,50]) drive.fix('477026783',distance);
  const {primary,branches}=drive.fix('477026783',61);
  assert.deepEqual([primary.gantry.id,primary.price.min,primary.price.max],[35,250,250]);
  assert.deepEqual(branches.map(option=>[option.gantry.id,option.branchDestination,option.price.min,option.price.max]),
    [[35,'Ang Mo Kio Avenue 1 exit',250,300]]);
  assert.ok(branches[0].etaSeconds>primary.etaSeconds);
});


test('free exhaustion names a New Year’s Eve closure only over a fully supported window', () => {
  const way=road('a',12000);
  const gantries=[51,46].map((id,index)=>({...snapshot.gantries.find(row=>row.id===id),
    roadId:way.id, direction:'N',atM:1000+500*index}));
  let closure;
  const quote=forecastErp({snapshot:{...snapshot,gantries},tracker:graph([way]),state:state(way.id),accuracyM:5,
    now:sgt('17:29:00','2026-12-31'),speedKmh:80,vehicle:'car',onFreeExhaustion:reason=>{closure=reason;}});
  assert.equal(quote,null);
  assert.deepEqual(closure,{reason:'New Year’s Eve after 13:00 SGT',until:sgt('00:00:00','2027-01-01')});
  assert.equal(erpClosure(snapshot,{earliest:sgt('12:59:59','2026-12-31'),latest:sgt('13:01:00','2026-12-31')}),null);
  assert.equal(erpClosure(snapshot,{earliest:sgt('23:59:59','2026-12-31'),latest:sgt('00:00:00','2027-01-01')}),null);
});

test('no mapped gantry requires a fully searched horizon on reliable directed geometry', () => {
  const full=road('full',12000), short=road('short',100);
  const cases=[
    [graph([full]), state(full.id), true],
    [graph([short]), state(short.id), false],
    [graph([short,road('b'),road('c')],{short:['b','c']}),state(short.id),false],
    [graph([full]),{...state(full.id),confidence:'low'},false]
  ];
  for (const [tracker,match,expected] of cases) {
    let searched=false;
    assert.equal(forecastErp({snapshot:{...snapshot,gantries:[]},tracker,state:match,
      accuracyM:5,now:sgt('08:10:00'),speedKmh:80,vehicle:'car',
      onNoGantry:()=>{searched=true;}}),null);
    assert.equal(searched,expected);
  }
});

test('display smoothing reduces same-quote jitter and resets at a tariff or evidence change', () => {
  const priced={etaSeconds:80,price:{min:300,max:300}};
  const initial=displayErpCountdown(null,priced,10_000);
  const jitter=displayErpCountdown(initial,{...priced,etaSeconds:86},11_000);
  assert.ok(jitter.seconds<86 && jitter.seconds>=82);
  assert.equal(displayErpCountdown(jitter,{...priced,etaSeconds:86},11_000),jitter);
  for (const quote of [{...priced,nextChange:{time:20_000}},{...priced,price:null},
    {...priced,price:{min:400,max:400}},{...priced,projected:true}])
    assert.equal(displayErpCountdown(jitter,quote,12_000).seconds,80);
  assert.equal(displayErpCountdown(jitter,priced,13_000).seconds,80);
});
