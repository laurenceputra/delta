import test from 'node:test';
import assert from 'node:assert/strict';
import { editRouteGantry, observedDriveTimeline } from './erp-timeline.js';
import { ERP_SNAPSHOT } from './erp-snapshot.js';

const start=Date.parse('2026-12-21T17:49:00+08:00');
test('historical timeline keeps estimate source, segment distances in time and verified totals separate',()=>{
  const drive={vehicle:'car',startedAt:start,departureSource:'legacy',events:[
    {id:51,time:start+60_000,entry:{source:'estimated-boundary',time:start+20_000}},
    {id:46,time:start+6*60_000},
  ]};
  const observed=observedDriveTimeline(drive,ERP_SNAPSHOT.gantries,ERP_SNAPSHOT);
  assert.equal(observed.observedDeparture,false);
  assert.equal(observed.entry.source,'estimated-boundary');
  assert.equal(observed.durationSeconds,300);
  assert.equal(observed.crossings[1].segmentSeconds,300);
  assert.equal(observed.total,450);
  const unavailable=observedDriveTimeline({...drive,events:[...drive.events,{id:999,time:start+360_000}]},ERP_SNAPSHOT.gantries,ERP_SNAPSHOT);
  assert.equal(unavailable.total,null);
});

test('recorded crossing times preserve November prices and apply the January revision',()=>{
  const at=(day,time)=>Date.parse(day+'T'+time+'+08:00');
  const drive=(day,time)=>observedDriveTimeline({vehicle:'car',events:[
    {id:51,time:at(day,time)},{id:46,time:at(day,'18:01:00')},
  ]},ERP_SNAPSHOT.gantries,ERP_SNAPSHOT);
  assert.equal(drive('2026-12-21','17:55:00').total,350);
  assert.equal(drive('2027-01-04','17:55:00').total,500);
  const unknown=drive('2027-01-04','17:30:00');
  assert.equal(unknown.total,null);
  assert.deepEqual(unknown.crossings.map(crossing=>crossing.charge),[null,400]);
});

test('editing a checkpoint preserves unrelated intervals and requires new adjacent timing when the gantry changes',()=>{
  const route={mode:'departure',gantries:[51,46,36],firstSeconds:60,intervals:[120,150]};
  assert.equal(editRouteGantry(route,1,51,90),null);
  const edited=editRouteGantry(route,1,35,90);
  assert.deepEqual(edited.gantries,[51,35,36]);
  assert.deepEqual(edited.intervals,[90,null]);
  assert.deepEqual(route.intervals,[120,150]);
  const same=editRouteGantry(route,1,46,90);
  assert.deepEqual(same.intervals,[90,150]);
});

test('bracketed ramp crossings, estimated boundaries and observed entries stay chronological',()=>{
  const drive={vehicle:'car',events:[
    {id:52,time:start+20_000},
    {id:51,time:start+80_000,entry:{source:'confirmed-mainline',time:start+50_000,estimatedBoundaryAt:start+40_000}},
    {id:46,time:start+180_000,entry:{source:'confirmed-mainline',time:start+50_000,estimatedBoundaryAt:start+40_000}},
  ]};
  const {ordered}=observedDriveTimeline(drive,ERP_SNAPSHOT.gantries,ERP_SNAPSHOT);
  assert.deepEqual(ordered.map(event=>event.id ?? event.source),[52,'estimated-boundary','confirmed-mainline',51,46]);
});

test('a replacement on a mapped chain cannot reverse its order or direction',()=>{
  const chain=[{id:1,ref:'CTE',travelDirection:'N',chainId:'north',routeMetres:100},
    {id:2,ref:'CTE',travelDirection:'N',chainId:'north',routeMetres:200},
    {id:3,ref:'CTE',travelDirection:'N',chainId:'north',routeMetres:300},
    {id:4,ref:'CTE',travelDirection:'S',chainId:'south',routeMetres:100}];
  const route={mode:'departure',gantries:[1,2],firstSeconds:30,intervals:[60]};
  assert.equal(editRouteGantry(route,0,3,null,chain),null);
  assert.equal(editRouteGantry(route,0,4,null,chain),null);
  assert.deepEqual(editRouteGantry(route,1,3,null,chain).intervals,[null]);
});

test('whole journey duration stays distinct from time to ERP and gaps never supply arrival',()=>{
  const drive={startedAt:1000,departureSource:'observed',vehicle:'car',events:[{id:99,time:5000}],
    endedAt:20_000,endReason:'manual',arrivalAt:10_000};
  const observed=observedDriveTimeline(drive,[],{});
  assert.equal(observed.durationSeconds,4);
  assert.equal(observed.journeySeconds,9);
  assert.equal(observed.endpointSource,'observed-stop');
  const gap=observedDriveTimeline({...drive,endReason:'gps-gap'},[],{});
  assert.equal(gap.arrival,null);
  assert.equal(gap.journeySeconds,null);
  assert.equal(gap.toLastFixSeconds,19);
  assert.equal(gap.endpointSource,'last-gps-fix');
  assert.equal(observedDriveTimeline({...drive,arrivalAt:4500},[],{}).journeySeconds,null);
});
