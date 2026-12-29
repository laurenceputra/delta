import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecentErp, recentSuggestions, observedTimings } from './erp-recent.js';
import { readFileSync } from 'node:fs';
import { ERP_SNAPSHOT } from './erp-snapshot.js';
import { roadLengthM } from './engine.js';
import { approximateOrigin, originZone, overlapsOriginZone, savedPlaceOverlaps, departurePlaces, sameApproximateOrigin, sameNearbyPoint } from './erp-origins.js';
import { createPlaceRoads } from './erp-places.js';
import { sgtTime } from './erp-journeys.js';

const KEY='delta-erp-recent';
const clock=sgtTime('2026-12-17','17:00');
function storage() {
  const rows=new Map();
  return {getItem:key=>rows.get(key) ?? null,setItem:(key,value)=>rows.set(key,value)};
}
function fixture() {
  const memory=storage();
  const observer=createRecentErp([{id:7,roadId:'same',atM:50}],memory);
  const road={id:'same',chainId:'north',lengthM:120};
  const tracker={byId:new Map([[road.id,road]])};
  const send=(seconds,along,accuracy=5,extra={},speed=10,coords={})=>{
    const time=clock+seconds*1000;
    observer.observe(tracker,{acceptedFix:true,gpsStatus:'fresh',status:'tracking',
      confidence:'high',road,alongM:along,...extra},{timestamp:time,accuracy,speed,...coords},time);
  };
  return {memory,observer,send};
}

test('a tracked gantry is persisted immediately from a bracketing pair across brief overlap',()=>{
  const {memory,observer,send}=fixture();
  observer.start(clock,'motorcycle');
  send(0,30);send(1,42);send(2,50);send(3,62);send(4,61);send(5,64);
  const [drive]=JSON.parse(memory.getItem(KEY));
  assert.equal(typeof drive.id,'string');
  const {id,...payload}=drive;
  assert.deepEqual(payload,{openedAt:clock,startedAt:null,vehicle:'motorcycle',completion:'open',routeEvidence:{checkpoints:[]},events:[{id:7,time:clock+1800}]});
  assert.deepEqual(observer.suggestions([],clock+5000),[]);
  const interrupted=createRecentErp([],memory);
  assert.equal(interrupted.history(clock+5000)[0].completion,'incomplete');
  assert.deepEqual(interrupted.suggestions([],clock+5000),[]);
  observer.end({at:clock+5000,reason:'manual'});
  const [suggestion]=observer.suggestions([],clock+5000);
  assert.equal(suggestion.timing.mode,'first');
  assert.equal(suggestion.timing.vehicle,'motorcycle');
  assert.equal(suggestion.timing.time,'17:00:01');
  assert.deepEqual(observer.suggestions([{vehicle:'motorcycle',gantries:[7]}],clock+5000),[]);
  observer.dismiss(suggestion.key);
  assert.deepEqual(observer.suggestions([],clock+5000),[]);
  observer.clear();
  assert.deepEqual(JSON.parse(memory.getItem(KEY)),[]);
});
test('weak, ambiguous, missing or implausible evidence fails closed',()=>{
  for (const replay of [
    send=>{send(0,38);send(1,51,21);send(2,65);},
    send=>{send(0,38);send(1,51,5,{candidateRoad:{id:'other'}});send(2,65);},
    send=>{send(0,38);send(3,65);},
    send=>{send(0,15);send(.2,95);},
    send=>{send(0,44,5,{},0);send(1,56,5,{},0);},
  ]) {
    const {memory,send}=fixture();
    replay(send);
    assert.equal(memory.getItem(KEY),null);
  }
  const {memory,observer,send}=fixture();
  send(0,38); observer.clear(); send(1,65);
  assert.equal(JSON.parse(memory.getItem(KEY)).length,0,'clear breaks the in-progress approach');
  observer.setEnabled(false);
  send(2,38);send(3,65);
  assert.equal(JSON.parse(memory.getItem(KEY)).length,0);
});
test('recurring day-part journeys use median intervals and prune old history',()=>{
  const drives=[59,61,76].map((seconds,index)=>{
    const time=clock+index*86400_000;
    return {startedAt:time-900_000,departureSource:'observed',vehicle:'car',events:[{id:51,time},{id:46,time:time+seconds*1000}]};
  });
  const [suggestion]=recentSuggestions(drives,[]);
  assert.equal(suggestion.recurring,true);
  assert.deepEqual(suggestion.timing.intervals,[61]);
  assert.equal(suggestion.timing.firstSeconds,900);
  const memory=storage();
  memory.setItem(KEY,JSON.stringify(drives));
  const observer=createRecentErp([],memory);
  assert.deepEqual(observer.suggestions([],clock+33*86400_000),[]);
  assert.deepEqual(JSON.parse(memory.getItem(KEY)),[]);
});

test('an invalid observed departure falls back to first crossing',()=>{
  const [suggestion]=recentSuggestions([{startedAt:clock+1000,events:[{id:51,time:clock}]}],[]);
  assert.equal(suggestion.timing.mode,'first');
  assert.equal(suggestion.timing.firstSeconds,null);
  assert.equal(suggestion.timing.time,'17:00:00');
});

test('a confirmed mapped ramp can bracket using geometry when lengthM is absent',()=>{
  const local=JSON.parse(readFileSync(new URL('./data/local-roads.json',import.meta.url)));
  const gantry=ERP_SNAPSHOT.gantries.find(gantry=>gantry.id===52);
  const ramp=local.roads.find(road=>road.id===gantry.roadId);
  assert.ok(!ramp.lengthM && roadLengthM(ramp)>gantry.atM+10);
  const memory=storage(),observer=createRecentErp([gantry],memory);
  const tracker={byId:new Map(),rampTransition:{confidence:'confirmed'}};
  for (const [index,distance] of [-10,0,10].entries()) {
    const time=clock+index*1000;
    tracker.lastRampFix={time,road:ramp,match:{alongM:gantry.atM+distance,distanceM:1}};
    observer.observe(tracker,{acceptedFix:true,gpsStatus:'fresh'}, {timestamp:time,accuracy:5,speed:10},time);
  }
  assert.equal(JSON.parse(memory.getItem(KEY))[0].events[0].id,52);
});

test('a sustained observed departure survives reload independently of the observed entry',()=>{
  const {observer,memory,send}=fixture();
  observer.start(clock);
  send(0,0,5,{},0);send(1,0,5,{},0);send(2,9);send(3,20);
  const anchor=clock+4000;
  for (const [at,along] of [[4,30],[5,42],[6,54],[7,66]]) send(at,along,5,
    {sessionId:'s',mainlineEntryTime:anchor,entrySource:'mapped-entry-fix'});
  observer.end({at:clock+7000,reason:'manual'});
  const reloaded=createRecentErp([],memory);
  const [drive]=reloaded.history(clock+7000);
  assert.equal(drive.startedAt,clock+1500);
  assert.deepEqual(drive.events[0].entry,{time:anchor,source:'confirmed-mainline'});
  assert.equal(observedTimings([drive],[7])[0].entry.count,1);
  reloaded.deleteDrive(drive.id);
  assert.deepEqual(reloaded.history(clock+7000),[]);
});

test('late entry timestamps, noisy departures and estimated boundaries are excluded from typical timing',()=>{
  const {observer,memory,send}=fixture();
  observer.start(clock);
  send(0,0,5,{},0);send(1,1);send(2,1,5,{},0);send(3,13);send(4,24);
  const old=clock+1000;
  for (const [at,along] of [[60,38],[61,50],[62,62]]) send(at,along,5,
    {sessionId:'s',mainlineEntryTime:old,entrySource:'mapped-ramp-boundary-estimate'});
  const [drive]=JSON.parse(memory.getItem(KEY));
  assert.equal(drive.startedAt,null);
  assert.equal(drive.events[0].entry.source,'estimated-boundary');
  assert.equal(observedTimings([drive],[7])[0].entry,null);
});

test('origin zones store approximate centers only after opt-in and treat overlaps as ambiguous',()=>{
  const {observer,memory,send}=fixture();
  const fix={latitude:1.30123,longitude:103.80123,accuracy:5};
  assert.equal(observer.saveZone({name:'Home',radius:300,fix}),false);
  observer.configure({origins:true});
  assert.equal(observer.saveZone({name:'Home',radius:300,fix}),true);
  assert.equal(observer.saveZone({name:'Nearby',radius:300,fix}),true);
  observer.configure({selected:'auto'});
  observer.start(clock);
  send(0,0,5,{},0,fix);send(1,0,5,{},0,fix);send(2,9,5,{},10,fix);send(3,20,5,{},10,fix);
  send(4,34);send(5,47);send(6,61);
  const [drive]=JSON.parse(memory.getItem(KEY));
  assert.equal(drive.zoneId,null);
  assert.equal(drive.origin,undefined);
  observer.configure({origins:false});
  assert.equal(observer.settings().zones.length,2);
  observer.eraseOrigins();
  assert.deepEqual(observer.settings().zones,[]);
});

test('an uncertainty margin touching another named zone prevents either automatic or selected assignment',()=>{
  const origin=approximateOrigin({latitude:1.3,longitude:103.8,accuracy:10});
  const zones=[{...origin,id:'home',radius:130},
    {...origin,id:'other',latitude:1.301, radius:100}];
  assert.equal(overlapsOriginZone(zones[1],origin),true);
  assert.equal(originZone([zones[0]],origin,'home'),'home');
  assert.equal(originZone(zones,origin,'home'),null);
  assert.equal(originZone(zones,origin),null);
});

test('a sole qualifying cohort wins over a singleton without mixing timing inputs',()=>{
  const memory=storage();
  const drives=[45,45,45,120].map((duration,index)=>{
    const time=clock+index*60_000;
    return {vehicle:'car',zoneId:index<3?'a':'b',events:[{id:7,time},{id:8,time:time+duration*1000}]};
  });
  memory.setItem(KEY,JSON.stringify(drives));
  const observer=createRecentErp([],memory);
  assert.deepEqual(observer.timings([7,8],'car',null,clock+360_000)[1].interval,
    {count:3,median:45,min:45,max:45});
});

test('legacy departure estimates remain visible but cannot train automatic departure offsets',()=>{
  const memory=storage();
  memory.setItem(KEY,JSON.stringify([1,2,3].map(index=>({vehicle:'car',startedAt:clock-60_000,
    events:[{id:7,time:clock+index*1000}]}))));
  const observer=createRecentErp([],memory);
  assert.equal(observer.history(clock+4000)[0].departureSource,'legacy');
  assert.equal(observer.timings([7],'car',null,clock+4000)[0].departure,null);
  assert.equal(observer.suggestions([],clock+4000)[0].timing.mode,'first');
});

test('route corrections survive reload and move one observation without copying it',()=>{
  const {observer,memory,send}=fixture();
  send(0,38);send(1,50);send(2,62);
  observer.end({at:clock+3000,reason:'manual'});
  const [drive]=observer.history(clock+3000);
  const journey={id:'journey',gantries:[7],alternatives:[{routeId:'other',gantries:[7],entrance:'different|ramp'}]};
  assert.equal(observer.assignRoute(drive.id,{journeyId:'journey',routeId:'other'}),true);
  const reloaded=createRecentErp([],memory);
  assert.equal(reloaded.history(clock+3000).length,1);
  assert.equal(reloaded.history(clock+3000)[0].routeAssignment.routeId,'other');
  assert.deepEqual(reloaded.timings([7],'car',null,clock+3000,{journey,routeId:'journey:primary'}),[]);
  assert.equal(reloaded.timings([7],'car',null,clock+3000,{journey,routeId:'other'}).length,1);
  reloaded.assignRoute(drive.id,null,true);
  assert.equal(reloaded.history(clock+3000)[0].excluded,true);
  assert.deepEqual(reloaded.timings([7],'car',null,clock+3000,{journey,routeId:'other'}),[]);
});

test('Saved Places preserve the ID when the pin and radius change',()=>{
  const memory=storage(), observer=createRecentErp([],memory);
  observer.configure({origins:true});
  const center={latitude:1.31,longitude:103.8,accuracy:30};
  assert.equal(observer.saveZone({name:'Home',radius:250,center}),true);
  const [place]=observer.settings().zones;
  assert.equal(observer.saveZone({id:place.id,name:'Home revised',radius:500,
    center:{...center,latitude:1.311}}),true);
  const [revised]=createRecentErp([],memory).settings().zones;
  assert.deepEqual(revised,{...place,name:'Home revised',radius:500,latitude:1.311});
  observer.configure({origins:false});
  assert.equal(observer.saveZone({name:'Office',radius:250,center}),false);
  assert.deepEqual(observer.settings().zones,[revised]);
});

test('place overlap checks include both radii and historical areas keep nearby departures separate',()=>{
  const here={latitude:1.31,longitude:103.8,accuracy:25};
  const zones=[{...here,id:'own',radius:200},{...here,id:'other',radius:200,latitude:1.312}];
  assert.deepEqual(savedPlaceOverlaps(zones,here,150,'own').map(zone=>zone.id),['other']);
  const drives=[0,1,2].map(index=>({id:String(index),departureSource:'observed',startedAt:clock+index,
    origin:{...here,latitude:index===2?1.32:1.31}}));
  assert.deepEqual(departurePlaces(drives).map(group=>group.samples.length),[1,2]);
});

test('editing another place keeps the selected origin and a material move unlinks prior drives',()=>{
  const memory=storage();
  const a={id:'a',name:'A',latitude:1.31,longitude:103.80,accuracy:20,radius:250};
  const b={...a,id:'b',name:'B',latitude:1.32};
  memory.setItem('delta-erp-history-settings',JSON.stringify({origins:true,selected:'a',zones:[a,b]}));
  memory.setItem(KEY,JSON.stringify([{id:'prior',vehicle:'car',zoneId:'b',events:[{id:7,time:clock}]}]));
  const observer=createRecentErp([],memory);
  observer.saveZone({id:b.id,name:'B minor',radius:250,center:{...b,latitude:1.3201}});
  assert.equal(observer.settings().selected,'a');
  assert.equal(observer.history(clock)[0].zoneId,'b');
  observer.saveZone({id:b.id,name:'B moved',radius:250,center:{...b,latitude:1.33}});
  assert.equal(observer.settings().selected,'a');
  assert.equal(observer.history(clock)[0].zoneId,undefined);
  assert.deepEqual(observer.history(clock)[0].events,[{id:7,time:clock}]);
});

test('departure and entry progress choose cohorts with observations for the requested timing basis',()=>{
  const memory=storage();
  const journey={id:'route',vehicle:'car',gantries:[7],learnedAfter:clock-4*86_400_000};
  const dates=['2026-12-14','2026-12-15','2026-12-16'];
  memory.setItem(KEY,JSON.stringify(dates.flatMap(date=>{
    const morning=sgtTime(date,'08:00'), evening=sgtTime(date,'17:00');
    return [
      {id:date+'-am',vehicle:'car',startedAt:morning-60_000,departureSource:'observed',events:[{id:7,time:morning}]},
      {id:date+'-pm',vehicle:'car',events:[{id:7,time:evening,entry:{time:evening-30_000,source:'confirmed-mainline'}}]},
    ];
  })));
  const observer=createRecentErp([],memory);
  const context={journeys:[journey],routeId:'route:primary',learnedAfter:journey.learnedAfter};
  const departure=observer.timingEvidence([7],'car',null,clock,{...context,mode:'departure'});
  assert.equal(departure.matched,6);
  assert.equal(departure.eligible,3);
  assert.equal(departure.sinceReset,true);
  assert.equal(departure.stats[0].departure.median,60);
  assert.equal(departure.stats[0].entry,null);
  const entry=observer.timingEvidence([7],'car',null,clock,{...context,mode:'entry'});
  assert.equal(entry.stats[0].entry.median,30);
  assert.equal(entry.stats[0].departure,null);
});

test('erasing or deleting origins retains drives without pooling removed departure samples',()=>{
  const memory=storage();
  const settingsKey='delta-erp-history-settings';
  memory.setItem(settingsKey,JSON.stringify({origins:true,selected:'a',zones:[
    {id:'a',name:'Home',latitude:1.3,longitude:103.8,radius:200,accuracy:15},
    {id:'b',name:'Work',latitude:1.32,longitude:103.82,radius:200,accuracy:15},
  ]}));
  const original=[40,50,400,500].map((duration,index)=>{
    const time=clock+index*60_000;
    return {id:'drive-'+index,vehicle:'car',zoneId:index<2?'a':'b',
      origin:{latitude:1.3,longitude:103.8,accuracy:15},departureSource:'observed',startedAt:time-duration*1000,
      routeEvidence:{checkpoints:['CTE N']},events:[{id:7,time},{id:8,time:time+45_000}]};
  });
  memory.setItem(KEY,JSON.stringify(original));
  const observer=createRecentErp([],memory);
  observer.deleteZone('a');
  const afterDelete=JSON.parse(memory.getItem(KEY));
  assert.equal(afterDelete[0].originRemoved,true);
  assert.equal(afterDelete[0].zoneId,undefined);
  assert.equal(afterDelete[2].zoneId,'b');
  observer.eraseOrigins();
  const persisted=JSON.parse(memory.getItem(KEY));
  assert.ok(persisted.every(drive=>drive.originRemoved && !('zoneId' in drive) && !('origin' in drive)));
  assert.deepEqual(persisted.map(drive=>drive.events),original.map(drive=>drive.events));
  assert.deepEqual(persisted.map(drive=>drive.startedAt),original.map(drive=>drive.startedAt));
  const reloaded=createRecentErp([],memory);
  const rows=reloaded.timings([7,8],'car',null,clock+360_000);
  assert.equal(rows[0].departure,null);
  assert.deepEqual(rows[1].interval,{count:4,median:45,min:45,max:45});
  assert.equal(reloaded.suggestions([],clock+360_000)[0].timing.mode,'first');
});

test('pausing keeps recorded origins but drops an unpersisted active origin before a crossing',()=>{
  const {memory,observer,send}=fixture();
  const fix={latitude:1.30123,longitude:103.80123,accuracy:5};
  observer.configure({origins:true});
  assert.equal(observer.settings().selected,'auto');
  observer.start(clock);
  send(0,0,5,{},0,fix);send(1,0,5,{},0,fix);send(2,9,5,{},10,fix);send(3,20,5,{},10,fix);
  observer.configure({origins:false});
  send(4,34);send(5,47);send(6,61);
  const [first]=JSON.parse(memory.getItem(KEY));
  assert.equal(first.originRemoved,true);
  assert.equal(first.origin,undefined);
  assert.equal(first.departureSource,'observed');
  observer.configure({selected:'none',origins:true});
  observer.configure({origins:false});
  const reloaded=createRecentErp([],memory);
  reloaded.configure({origins:true});
  assert.equal(reloaded.settings().selected,'none');
});

test('erasing a recorded active drive clears its origin and keeps the crossing available',()=>{
  const {memory,observer,send}=fixture();
  const fix={latitude:1.30123,longitude:103.80123,accuracy:5};
  observer.configure({origins:true});
  observer.saveZone({name:'Home',radius:250,fix});
  const [{id}]=observer.settings().zones;
  observer.start(clock);
  send(0,0,5,{},0,fix);send(1,0,5,{},0,fix);send(2,9,5,{},10,fix);send(3,20,5,{},10,fix);
  send(4,34);send(5,47);send(6,61);
  assert.equal(observer.activeRouteEvidence(clock+6000).zoneId,id);
  observer.configure({origins:false});
  assert.equal(JSON.parse(memory.getItem(KEY))[0].zoneId,id);
  observer.eraseOrigins();
  assert.equal(observer.activeRouteEvidence(clock+6000).zoneId,undefined);
  assert.equal(observer.history(clock+6000)[0].events.length,1);
  const [stored]=JSON.parse(memory.getItem(KEY));
  assert.equal(stored.originRemoved,true);
  assert.equal(stored.zoneId,undefined);
  assert.equal(stored.events.length,1);
});

test('a long initial wait still permits a departure, while starting in motion or resuming cannot add one',()=>{
  for (const setup of ['waited','already moving','resumed']) {
    const {observer,send}=fixture();
    observer.start(clock,'car',setup==='resumed'?'returning':'initial');
    if (setup==='already moving') send(0,2,5,{},8);
    send(75,0,5,{},0);send(76,0,5,{},0);send(77,10);send(78,20);
    send(79,40);send(80,50);send(81,62);
    const [drive]=observer.history(clock+81_000);
    assert.equal(drive.startedAt,setup==='waited'?clock+76_500:null,setup);
  }
});

test('the explicit GPS gap closes history once and prevents crossing anchors from bridging it',()=>{
  const {observer,memory,send}=fixture();
  observer.start(clock);
  send(0,38);send(1,50);send(2,62);
  const [prior]=observer.history(clock+2000);
  observer.end({at:clock+2000,reason:'gps-gap'});
  observer.end({at:clock+3000,reason:'gps-gap'});
  observer.start(clock+1_802_000,'car','returning');
  send(1802,63);send(1803,76);
  let [drive]=createRecentErp([],memory).history(clock+1_803_000);
  assert.equal(drive.id,prior.id);
  assert.equal(drive.endedAt,clock+2000);
  assert.equal(drive.endReason,'gps-gap');
  assert.deepEqual(drive.events,prior.events);
  observer.start(clock+1_810_000,'car','returning');
  send(1810,38);send(1811,50);send(1812,62);
  const history=observer.history(clock+1_812_000);
  assert.equal(history.length,2);
  assert.notEqual(history[0].id,prior.id);
  assert.equal(history[0].startedAt,null);
});

test('a stationary return on a confirmed local road can establish a new departure',()=>{
  const {observer,send}=fixture();
  observer.start(clock,'car','returning');
  const local={id:'local',kind:'local'};
  for (let at=0;at<=3;at++) send(at,0,5,{status:'local',road:local,visualRoad:local},0);
  send(4,10);send(5,20);send(6,38);send(7,50);send(8,62);
  const [drive]=observer.history(clock+8000);
  assert.equal(drive.startedAt,clock+3500);
  assert.equal(drive.departureSource,'observed');
});

test('a weak or missing confirmation seals the departure before a later traffic stop',()=>{
  for (const interruption of ['weak','missing','derived speed','unknown','creeping','stopped']) {
    const {observer,send}=fixture();
    observer.start(clock);
    send(0,0,5,{},0);send(1,0,5,{},0);
    if (interruption==='derived speed') send(2,10,5,{visualSpeedKmh:14},null);
    else send(2,10);
    if (interruption==='weak') send(3,20,25);
    if (interruption==='unknown') send(3,20,5,{},null);
    if (interruption==='creeping') send(3,20,5,{},.6);
    if (interruption==='stopped') send(3,20,5,{},0);
    send(15,15,5,{},0);send(16,15,5,{},0);
    send(17,28);send(18,47);send(19,61);
    const [drive]=observer.history(clock+19_000);
    assert.equal(drive.startedAt,null,interruption);
  }
});

test('a known moving drive or a stop on the expressway cannot later gain a departure',()=>{
  for (const start of ['usable moving fix','expressway stop']) {
    const {observer,send}=fixture();
    observer.start(clock);
    if (start==='usable moving fix') send(0,8,18,{},10);
    else send(0,8,5,{visualRoad:{id:'same',kind:'expressway'}},0);
    send(10,10,5,{},0);send(11,10,5,{},0);
    send(12,22);send(13,38);send(14,50);send(15,62);
    const [drive]=observer.history(clock+15_000);
    assert.equal(drive.startedAt,null,start);
  }
});

test('ending locations are separately opt-in, rounded, conservatively named and erasable',()=>{
  const {observer,memory,send}=fixture();
  const point={latitude:1.30123,longitude:103.80123,accuracy:5};
  const crossing=at=>{observer.start(clock+at*1000);send(at,38);send(at+1,50);send(at+2,62);};
  crossing(0);
  observer.end({at:clock+15_000,reason:'manual',arrivalAt:clock+7_000,point});
  let [drive]=observer.history(clock+15_000);
  assert.equal(drive.arrivalAt,clock+7_000);
  assert.equal(drive.destination,undefined);
  assert.equal(observer.settings().destinations,false);
  observer.configure({origins:true,destinations:true});
  observer.saveZone({name:'Home',radius:250,fix:point});
  crossing(20);
  observer.end({at:clock+30_000,reason:'automatic',arrivalAt:clock+24_000,point});
  const reloaded=createRecentErp([],memory);
  [drive]=reloaded.history(clock+30_000);
  assert.equal(drive.destination.latitude,1.301);
  assert.equal(drive.destinationZoneId,reloaded.settings().zones[0].id);
  assert.equal(drive.endReason,'automatic');
  assert.equal(drive.arrivalAt,clock+24_000);
  reloaded.deleteZone(drive.destinationZoneId);
  assert.equal(reloaded.history(clock+30_000)[0].destinationZoneId,undefined);
  reloaded.eraseDestinations();
  assert.equal(reloaded.history(clock+30_000)[0].destination,undefined);
  assert.equal(reloaded.history(clock+30_000)[0].arrivalAt,clock+24_000);
  assert.equal(reloaded.history(clock+30_000)[0].events.length,1);
  observer.configure({origins:false});
  crossing(40);
  observer.end({at:clock+50_000,reason:'gps-gap',point});
  assert.equal(observer.history(clock+50_000)[0].arrivalAt,undefined);
  assert.equal(observer.history(clock+50_000)[0].destination,undefined);
  observer.configure({destinations:false});
  const paused=createRecentErp([],memory);
  const [,recorded]=paused.history(clock+50_000);
  assert.equal(recorded.destination.latitude,1.301);
  const home=paused.settings().zones[0];
  assert.equal(paused.saveZone({id:home.id,name:'Depot',radius:250,
    recorded:{id:recorded.id,endpoint:'destination'}}),true);
  assert.equal(paused.settings().zones[0].name,'Depot');
  assert.equal(paused.history(clock+50_000)[1].destinationZoneId,home.id);
  paused.eraseDestinations();
  assert.equal(paused.saveZone({name:'Erased draft',radius:250,center:recorded.destination,
    recorded:{id:recorded.id,endpoint:'destination'}}),false);
  observer.start(clock+51_000);
  observer.end({at:clock+60_000,reason:'manual',arrivalAt:clock+51_000,point});
  assert.equal(observer.history(clock+60_000).length,3,'drives with no crossings stay outside ERP history');
});


test('open and interrupted records stay out of samples and legacy boundaries only train supported intervals',()=>{
  const memory=storage();
  const route={id:'cte',vehicle:'car',gantries:[7,8]};
  const row=(index,fields={})=>{
    const time=clock+index*60_000;
    return {id:'history-'+index,vehicle:'car',startedAt:time-30_000,departureSource:'observed',
      events:[{id:7,time,entry:{time:time-10_000,source:'confirmed-mainline'}},{id:8,time:time+60_000}],...fields};
  };
  memory.setItem(KEY,JSON.stringify([row(0),row(1),row(2,{completion:'open'})]));
  const observer=createRecentErp([],memory);
  assert.equal(observer.history(clock+500_000)[0].completion,'incomplete');
  assert.equal(observer.planningHistory(clock+500_000).length,2);
  assert.equal(observer.timings([7,8],'car',null,clock+500_000)[1].interval.median,null);
  memory.setItem(KEY,JSON.stringify([
    row(0,{endReason:'gps-gap'}),row(1,{endReason:'gps-gap'}),row(2,{endReason:'gps-gap'}),
    row(3,{endReason:'page-exit'}),row(4,{endReason:'mode-change'}),
  ]));
  const partial=createRecentErp([],memory);
  assert.deepEqual(partial.suggestions([],clock+500_000),[]);
  assert.deepEqual(partial.planningHistory(clock+500_000),[]);
  const evidence=partial.timingEvidence([7,8],'car',null,clock+500_000,{journeys:[route],routeId:'cte:primary'});
  assert.equal(evidence.stats[0].departure,null);
  assert.equal(evidence.stats[0].entry,null);
  assert.equal(evidence.stats[1].interval.median,60);
});

test('suggestion coverage considers alternative route, vehicle, and named starting place',()=>{
  const drive={id:'ctp',vehicle:'car',events:[{id:51,time:clock},{id:46,time:clock+1000}],
    routeEvidence:{checkpoints:['CTE N']}};
  const generic={id:'saved',vehicle:'car',gantries:[51,46]};
  assert.deepEqual(recentSuggestions([drive],[generic]),[]);
  const alternative={routeId:'variant',vehicle:'car',gantries:[51,46],entrance:'known',originZone:'home'};
  const profile={...generic,alternatives:[alternative]};
  const variant={...drive,zoneId:'home',routeEvidence:{entrance:'known',checkpoints:['CTE N']}};
  assert.deepEqual(recentSuggestions([variant],[profile]),[]);
  assert.equal(recentSuggestions([{...variant,vehicle:'motorcycle'}],[profile]).length,1);
  assert.equal(recentSuggestions([{...variant,zoneId:'office'}],[profile]).length,1);
  assert.equal(recentSuggestions([{...variant,routeEvidence:{entrance:'another'}}],[profile]).length,1);
  const automatic={...generic,entrance:'known'};
  const approximate={...drive,origin:{latitude:1.31,longitude:103.8,accuracy:60},routeEvidence:variant.routeEvidence};
  assert.deepEqual(recentSuggestions([approximate,variant],[automatic]),[]);
  assert.equal(recentSuggestions([{...approximate,routeEvidence:{entrance:'another'}}],[automatic]).length,1);
  assert.equal(recentSuggestions([{...approximate,routeEvidence:{entrance:'known',checkpoints:['PIE E','CTE N']}}],[automatic]).length,1);
});

test('device storage denial preserves an existing place and honors history opt-out in memory',()=>{
  const memory=storage();
  let denied=false;
  const blocked={...memory,setItem:(key,value)=>{
    if (denied) throw new Error('storage denied');
    memory.setItem(key,value);
  }};
  const observer=createRecentErp([],blocked);
  observer.configure({origins:true});
  assert.equal(observer.saveZone({name:'Home',radius:200,fix:{latitude:1.31,longitude:103.8,accuracy:5}}),true);
  const [place]=observer.settings().zones;
  denied=true;
  assert.equal(observer.saveZone({id:place.id,name:'Changed',radius:200}),false);
  assert.equal(observer.deleteZone(place.id),false);
  assert.deepEqual(observer.settings().zones,[place]);
  assert.equal(observer.setEnabled(false),false);
  assert.equal(observer.enabled(),false);
});

test('route validation replays only completed origin, vehicle and route matches without writing history',()=>{
  const memory=storage();
  const route={id:'home-cte',vehicle:'car',gantries:[7,8],mode:'departure',originZone:'home',timingOrigin:'home'};
  const dates=['2026-12-07','2026-12-08','2026-12-09','2026-12-10','2026-12-11','2026-12-14'];
  const rows=dates.map((date,index)=>{
    const anchor=sgtTime(date,'17:30');
    return {id:'replay-'+index,vehicle:'car',zoneId:'home',departureSource:'observed',startedAt:anchor,
      endedAt:anchor+300_000,endReason:'manual',completion:'finished',
      events:[{id:7,time:anchor+90_000},{id:8,time:anchor+180_000}]};
  });
  memory.setItem(KEY,JSON.stringify([...rows,
    {...rows[0],id:'partial',completion:'partial'},
    {...rows[1],id:'excluded',excluded:true},
    {...rows[2],id:'elsewhere',zoneId:'office'},
    {...rows[3],id:'other-vehicle',vehicle:'motorcycle'},
    {...rows[4],id:'malformed',endedAt:rows[4].startedAt+120_000}]));
  const observer=createRecentErp([],memory);
  const stored=memory.getItem(KEY);
  const context={journeys:[route],routeId:'home-cte:primary',mode:'departure',
    timingOptions:{targetAt:clock,validation:true}};
  const stats=observer.timingEvidence([7,8],'car','home',clock,context);
  assert.equal(stats.validation?.count,3);
  assert.equal(stats.validation?.typicalError,0);
  assert.equal(memory.getItem(KEY),stored);
  const reset=rows[2].startedAt+45_000;
  assert.equal(observer.timingEvidence([7,8],'car','home',clock,
    {...context,learnedAfter:reset,journeys:[{...route,learnedAfter:reset}]}).validation,null);
  const ambiguous=observer.timingEvidence([7,8],'car','home',clock,
    {...context,journeys:[route,{...route,id:'same-route'}]});
  assert.ok(!ambiguous.validation);
});

test('approximate area names refresh with the local street map and use segment distance',()=>{
  const point={latitude:1.3,longitude:103.8,accuracy:30};
  let data;
  const streets=createPlaceRoads(()=>data);
  assert.equal(streets.label(point),null);
  const street=(name,highway,coordinates,extras={})=>({name,highway,coordinates,...extras});
  data={localRoads:[
    street('Roundabout bounds','residential',[[103.799,1.299],[103.799,1.301],[103.801,1.301]]),
    street('Ramp','primary_link',[[103.8,1.299],[103.8,1.301]]),
    street('Expressway','motorway',[[103.8,1.299],[103.8,1.301]],{expressway:true}),
    street('Unnamed road','residential',[[103.8,1.299],[103.8,1.301]]),
    street('Example Street','residential',[[103.799,1.3002],[103.801,1.3002]])
  ]};
  assert.equal(streets.label(point),'Near Example Street');
  data={roads:[street('Pan-Island Expressway',null,[[103.8,1.299],[103.8,1.301]],{ref:'PIE'})]};
  assert.equal(streets.label(point),null);
  assert.equal(streets.label({...point,latitude:1.32}),null);
});

test('direct naming links compatible stored points safely while rename preserves existing assignments',()=>{
  const memory=storage();
  const point={latitude:1.301,longitude:103.801,accuracy:90};
  const rows=[0,1,2].map(index=>({id:'departure-'+index,startedAt:clock+index*60_000,
    departureSource:'observed',origin:point,arrivalAt:clock+index*60_000+45_000,
    endedAt:clock+index*60_000+50_000,endReason:'manual',events:[{id:7,time:clock+index*60_000+30_000}]}));
  const farther={...rows[0],id:'farther',origin:{...point,latitude:point.latitude+.0045}};
  memory.setItem(KEY,JSON.stringify([...rows,farther]));
  const observer=createRecentErp([],memory);
  const recorded={id:rows[0].id,endpoint:'origin'};
  assert.equal(observer.saveZone({name:'Depot',radius:150,center:point,recorded}),false);
  assert.equal(observer.settings().zones.length,0);
  assert.equal(observer.saveZone({name:'Depot',radius:1000,center:point,recorded}),true);
  const [place]=observer.settings().zones;
  const linked=observer.planningHistory(clock+180_000);
  assert.ok(linked.filter(drive=>drive.id!=='farther').every(drive=>drive.zoneId===place.id));
  assert.equal(linked.find(drive=>drive.id==='farther').zoneId,null,'a wider saved radius does not broaden automatic linking');
  const fourth={...rows[0],id:'unlinked',zoneId:null};
  const history=JSON.parse(memory.getItem(KEY));
  memory.setItem(KEY,JSON.stringify([...history,fourth]));
  const reloaded=createRecentErp([],memory);
  assert.equal(reloaded.saveZone({id:place.id,name:'Depot renamed',radius:1000}),true);
  assert.equal(reloaded.history(clock+180_000).find(drive=>drive.id==='unlinked').zoneId,null);
  assert.equal(reloaded.saveZone({id:place.id,name:'Depot renamed',radius:1000,
    recorded:{id:'unlinked',endpoint:'origin'}}),true);
  assert.equal(reloaded.history(clock+180_000).find(drive=>drive.id==='unlinked').zoneId,place.id);
});

test('automatic departure groups include uncertainty in a 1 km span without chaining',()=>{
  const point=latitude=>({latitude,longitude:103.8,accuracy:10});
  const [a,b,c]=[1.3,1.3045,1.3089].map(point);
  assert.equal(sameApproximateOrigin(a,point(1.3085)),true);
  assert.equal(sameApproximateOrigin(a,c),false);
  assert.equal(sameApproximateOrigin(a,b),true);
  assert.equal(sameApproximateOrigin(b,c),true);
  assert.equal(sameNearbyPoint(a,b),false);

  const rows=[a,b,c].map((origin,index)=>({id:'span-'+index,vehicle:'car',origin,
    startedAt:clock-index*60_000-30_000,departureSource:'observed',events:[{id:7,time:clock-index*60_000}]}));
  assert.deepEqual(recentSuggestions(rows,[]).map(group=>group.count),[2,1]);
  assert.equal(departurePlaces(rows).length,3,'the saved pin picker retains local point grouping');
  const memory=storage();
  memory.setItem(KEY,JSON.stringify(rows));
  const recent=createRecentErp([],memory);
  assert.equal(recent.timingEvidence([7],'car',null,clock).split,true);
  const narrow=rows.map((drive,index)=>index===2?{...drive,origin:point(1.3085)}:drive);
  memory.setItem(KEY,JSON.stringify(narrow));
  const ready=createRecentErp([],memory).timingEvidence([7],'car',null,clock);
  assert.equal(ready.eligible,3);
  assert.equal(ready.stats[0].departure.median,30);
});

test('movement only stores aggregate values and opted-in non-ERP drives survive reload',()=>{
  for (const allDrives of [false,true]) {
    const {observer,memory,send}=fixture();
    observer.configure({allDrives});
    observer.start(clock);
    for (let second=0;second<=13;second++)
      send(second,10,5,{},10,{latitude:1.3,longitude:103.8+second*.00009});
    observer.gap();
    for (let second=20;second<=23;second++)
      send(second,10,5,{},10,{latitude:1.3,longitude:103.8+second*.00009});
    const record=observer.end({at:clock+30_000,reason:'manual',lastFixAt:clock+23_000});
    const history=createRecentErp([],memory).history(clock+40_000);
    if (!allDrives) {
      assert.equal(record,null);
      assert.deepEqual(history,[]);
      continue;
    }
    assert.equal(history.length,1);
    assert.deepEqual(history[0].events,[]);
    assert.deepEqual(history[0].activity,{metres:160,seconds:16,gaps:true});
    assert.doesNotMatch(memory.getItem(KEY),/"(?:latitude|longitude|point)"/);
    assert.deepEqual(createRecentErp([],memory).planningHistory(clock+40_000),[]);
    assert.deepEqual(createRecentErp([],memory).history(clock+31*86400_000),[]);
  }
});

test('non-ERP saving needs continuous consent from the initial drive start',()=>{
  for (const original of ['disabled','late-all-drives','interrupted-history','interrupted-all-drives','continuous']) {
    const {observer,memory}=fixture();
    observer.configure({allDrives:original!=='late-all-drives'});
    observer.setEnabled(original!=='disabled');
    observer.start(clock);
    const road={id:'no-toll',ref:'CTE',direction:'N',chainId:'north',lengthM:800};
    const tracker={byId:new Map([[road.id,road]])};
    const sample=second=>{
      const time=clock+second*1000;
      observer.observe(tracker,{acceptedFix:true,gpsStatus:'fresh',status:'tracking',confidence:'high',road,alongM:10},
        {timestamp:time,accuracy:5,speed:10,latitude:1.3,longitude:103.8+second*.00009},time);
    };
    for (let second=0;second<=12;second++) sample(second);
    if (original==='late-all-drives') observer.configure({allDrives:true});
    if (original==='disabled') observer.setEnabled(true);
    if (original==='interrupted-history') {observer.setEnabled(false);observer.setEnabled(true);}
    if (original==='interrupted-all-drives') {observer.configure({allDrives:false});observer.configure({allDrives:true});}
    for (let second=13;second<=27;second++) sample(second);
    if (original==='continuous') assert.deepEqual(observer.activeRouteEvidence().routeEvidence,{checkpoints:['CTE N']});
    const result=observer.end({at:clock+28_000,reason:'manual'});
    if (original==='continuous') assert.deepEqual(result.routeEvidence,{checkpoints:[]});
    else assert.equal(result,null,original);
    observer.start(clock+28_000,'car','returning');
    for (let second=29;second<=42;second++) sample(second);
    const continuation=observer.end({at:clock+43_000,reason:'manual'});
    assert.equal(!!continuation,original==='continuous',original+' across GPS gaps');
    if (original!=='continuous') assert.deepEqual(JSON.parse(memory.getItem(KEY) ?? '[]'),[]);
  }
});

test('a moving drive retains its first eligible approximate fix outside departure and route evidence',()=>{
  const {memory,observer,send}=fixture();
  const point={latitude:1.31149,longitude:103.81234};
  const later={...point,latitude:1.31151};
  observer.configure({origins:true});
  observer.start(clock);
  send(-1,15,5,{},10,{latitude:1.4,longitude:103.9});
  send(0,20,5,{acceptedFix:false},10,{latitude:1.4,longitude:103.9});
  send(1,25,13,{},10,{latitude:1.4,longitude:103.9});
  send(2,30,12,{},10,point);
  send(3,42,5,{},10,later);
  send(4,55,5,{},10,later);
  send(5,66,5,{},10,later);
  observer.end({at:clock+5000,reason:'manual'});

  const legacy={id:'legacy-start-unknown',endedAt:clock,endReason:'manual',events:[],
    destination:approximateOrigin({...point,accuracy:5})};
  memory.setItem(KEY,JSON.stringify([legacy,...JSON.parse(memory.getItem(KEY))]));
  const reloaded=createRecentErp([],memory);
  const [drive,older]=reloaded.history(clock+5000);
  assert.deepEqual(drive.firstFixOrigin,approximateOrigin({...point,accuracy:12}));
  assert.equal(drive.startedAt,null);
  assert.equal(drive.departureSource,null);
  assert.equal(drive.origin,null);
  assert.equal(drive.zoneId,null);
  assert.equal(older.firstFixOrigin,undefined);
  assert.equal(reloaded.suggestions([],clock+5000)[0].timing.mode,'first');
  assert.deepEqual(departurePlaces([drive]),[]);
  assert.equal(observedTimings([drive],[7])[0].departure,null);
});

test('first-fix location consent is decided at live start and reset separately from drive segments',()=>{
  for (const initial of [
    {origins:false},
    {origins:true,selected:'none'},
    {origins:true,disabled:true},
    {origins:true,withdrawn:true},
  ]) {
    const {observer,send}=fixture();
    const point={latitude:1.31123,longitude:103.81234};
    observer.configure({origins:initial.origins,selected:initial.selected ?? 'auto'});
    if (initial.disabled) observer.setEnabled(false);
    observer.start(clock);
    if (initial.withdrawn) {
      send(0,20,5,{},10,point);
      observer.configure({origins:false});
    }
    observer.configure({origins:true,selected:'auto'});
    observer.setEnabled(true);
    send(1,35,5,{},10,point);
    send(2,46,5,{},10,point);
    send(3,57,5,{},10,point);
    const drive=observer.end({at:clock+3000,reason:'manual'});
    assert.ok(drive.events.length);
    assert.equal(drive.firstFixOrigin,undefined);
  }

  const {observer,send}=fixture();
  const first={latitude:1.31123,longitude:103.81234};
  const next={latitude:1.32123,longitude:103.82234};
  observer.configure({origins:true});
  observer.start(clock);
  send(0,35,5,{},10,first);send(1,46,5,{},10,first);send(2,57,5,{},10,first);
  const before=observer.end({at:clock+2000,reason:'gps-gap'});
  observer.start(clock+1800_050,'car','returning');
  send(1800,35,5,{},10,next);send(1801,46,5,{},10,next);send(1802,57,5,{},10,next);
  const after=observer.end({at:clock+1802_000,reason:'manual'});
  assert.deepEqual(before.firstFixOrigin,approximateOrigin({...first,accuracy:5}));
  assert.deepEqual(after.firstFixOrigin,approximateOrigin({...next,accuracy:5}));
  assert.equal(after.startedAt,null);
});

test('named first fixes respect selection, overlaps and erasure without changing real departures',()=>{
  const {observer,send}=fixture();
  const point={latitude:1.31123,longitude:103.81234};
  const outside={latitude:1.32,longitude:103.82};
  observer.configure({origins:true});
  observer.saveZone({name:'Home',radius:300,fix:{...point,accuracy:5}});
  const [zone]=observer.settings().zones;
  observer.configure({selected:zone.id});
  observer.start(clock);
  send(0,0,5,{},0,point);send(1,0,5,{},0,point);send(2,9,5,{},10,point);
  send(3,20,5,{},10,point);send(4,35,5,{},10,point);send(5,46,5,{},10,point);send(6,57,5,{},10,point);
  const departure=observer.end({at:clock+6000,reason:'manual'});
  assert.equal(departure.firstFixZoneId,undefined);
  assert.equal(departure.zoneId,zone.id);
  assert.equal(departure.departureSource,'observed');

  observer.start(clock+10000);
  send(10,35,5,{},10,outside);send(11,46,5,{},10,point);send(12,57,5,{},10,point);
  const unmatched=observer.end({at:clock+12000,reason:'manual'});
  assert.equal(unmatched.firstFixOrigin,undefined);
  assert.equal(unmatched.firstFixZoneId,undefined);

  observer.configure({selected:'auto'});
  observer.saveZone({name:'Overlap',radius:300,fix:{...point,accuracy:5}});
  observer.start(clock+20000);
  send(20,35,5,{},10,point);send(21,46,5,{},10,outside);send(22,57,5,{},10,outside);
  const overlap=observer.end({at:clock+22000,reason:'manual'});
  assert.equal(overlap.firstFixZoneId,undefined);
  assert.equal(overlap.firstFixOrigin,undefined);

  observer.deleteZone(zone.id);
  const deleted=observer.history(clock+22000).find(drive=>drive.id===departure.id);
  assert.equal(deleted.firstFixZoneId,undefined);
  assert.equal(deleted.departureSource,'observed');
  assert.equal(deleted.startedAt,departure.startedAt);

  observer.start(clock+30000);
  send(30,35,5,{},10,outside);send(31,46,5,{},10,outside);send(32,57,5,{},10,outside);
  const recorded=observer.end({at:clock+32000,reason:'manual'});
  assert.ok(recorded.firstFixOrigin);
  observer.eraseOrigins();
  const erased=observer.history(clock+32000).find(drive=>drive.id===recorded.id);
  assert.equal(erased.firstFixOrigin,undefined);
  assert.deepEqual(erased.events,recorded.events);
});

test('moving a saved place clears its fallback and deleting the selected place ends capture eligibility',()=>{
  const {observer,send}=fixture();
  const point={latitude:1.31123,longitude:103.81234};
  observer.configure({origins:true});
  observer.saveZone({name:'Home',radius:300,fix:{...point,accuracy:5}});
  const [zone]=observer.settings().zones;
  observer.configure({selected:zone.id});
  observer.start(clock);
  send(0,35,5,{},10,point);send(1,46,5,{},10,point);send(2,57,5,{},10,point);
  const drive=observer.end({at:clock+2000,reason:'manual'});
  assert.equal(drive.firstFixZoneId,zone.id);
  assert.ok(observer.saveZone({id:zone.id,name:'Home',radius:300,
    center:{latitude:1.32,longitude:103.82,accuracy:5}}));
  const moved=observer.history(clock+2000)[0];
  assert.equal(moved.firstFixZoneId,undefined);
  assert.deepEqual(moved.events,drive.events);

  observer.start(clock+10000);
  assert.ok(observer.deleteZone(zone.id));
  observer.configure({selected:'auto'});
  send(10,35,5,{},10,point);send(11,46,5,{},10,point);send(12,57,5,{},10,point);
  const subsequent=observer.end({at:clock+12000,reason:'manual'});
  assert.equal(subsequent.firstFixOrigin,undefined);
});
