import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Tracker, sampleAt, distanceM } from './engine.js';
import { approachLimit, cutoffGuidance, forecastErp, lowerAverage, nextGantry, pausedErp, quoteWindow, rateAt } from './erp.js';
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
  assert.equal(rate('46,67',sgt('18:00:00','2027-01-01')),null);
  assert.equal(rate('46,67',sgt('18:00:00','2026-11-22')),null);
  assert.equal(rate('unknown',sgt('18:00:00','2026-12-25')),null);
  assert.equal(rate('35',cutoff,'toString'),null);
  assert.equal(LIVE_ERP_ENABLED,true);
  assert.equal(snapshot.reviewStatus,'approved');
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
  assert.equal(get(3000,90,sgt('08:15:00','2027-01-01')),null);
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
  assert.equal(pausedErp(tariff,buffer,{accuracy:5},80,'car'),null);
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

test('brief GPS pause retains only an unchanged verified tariff for an unpassed directed gantry', () => {
  const way = road('cte',4000);
  const tracker = graph([way]);
  const gantry = { id:35, roadId:way.id, direction:'N', atM:1000, rateKey:'35', location:'Reviewed gantry' };
  const tariff = { ...snapshot, gantries:[gantry] };
  const fix = { accuracy:5 };
  const forecast = now => forecastErp({ snapshot:tariff, tracker, state:state(way.id),
    accuracyM:fix.accuracy, now, speedKmh:80, vehicle:'car' });
  const quote = forecast(sgt('08:10:00'));
  const hold = (candidate, speedKmh=80) => pausedErp(tariff,candidate,fix,speedKmh,'car');
  assert.deepEqual(hold(quote),{ name:gantry.location, cents:300 });
  assert.deepEqual(hold({ ...quote, exitFirst:true }),{ name:gantry.location, cents:null });
  assert.equal(hold({ ...quote, distanceM:280 }),null,'allow for acceleration above the mapped limit');
  assert.equal(hold({ ...quote, distanceM:340 },210),null,'allow for an already fast approach');
  assert.equal(hold({ ...quote, skippedGantries:[gantry] }),null);
  assert.equal(hold({ ...quote, gantry:{...gantry,ramp:true} }),null);
  assert.equal(hold({ ...quote, path:[{road:{...way,direction:'S'}}] }),null);
  const first = { ...way, chainId:'cte-north', direction:'E' };
  const second = { ...way, chainId:'cte-north' };
  assert.deepEqual(hold({ ...quote, path:[{road:first},{road:second}] }),
    { name:gantry.location, cents:300 },'a validated directed chain can turn through a different compass heading');
  assert.equal(hold({ ...quote, path:[{road:first},{road:{...second,chainId:'cte-south'}}] }),null);


  const cutoff = sgt('08:05:00');
  const transition = { ...quote, price:{ min:200,max:200 },
    arrivalWindow:{ earliest:cutoff-20_000,latest:cutoff-2_000 } };
  assert.equal(quoteWindow(tariff,'35','car',cutoff-20_000,cutoff-2_000).min,200);
  assert.equal(hold(transition).cents,null,'the expanded window crosses a tariff change');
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
  assert.equal(at('18:03:00','2027-01-01'),null,'expired snapshot cannot justify crossing');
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
