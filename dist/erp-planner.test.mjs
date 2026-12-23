import test from 'node:test';
import assert from 'node:assert/strict';
import { planErp, plannerOrigins, validScenarioOffset } from './erp-planner.js';
import { sgtTime } from './erp-journeys.js';
import { ERP_SNAPSHOT as snapshot } from './erp-snapshot.js';

const at=(time,date='2026-12-21')=>sgtTime(date,time);
const catalog=snapshot.gantries;
const journey={id:'cte',vehicle:'car',originZone:'home',entrance:'upper',gantries:[51,46],
  mode:'departure',firstSeconds:60,intervals:[60],alternatives:[
    {routeId:'other',routeName:'Other entrance',originZone:'home',entrance:'other',gantries:[51,46],
      vehicle:'car',mode:'departure',firstSeconds:60,intervals:[120]},
  ]};
const drive=(id,first,second,overrides={})=>{
  const base=at('17:45','2026-12-17')+id*1000;
  return {id:'drive'+id,vehicle:'car',zoneId:'home',departureSource:'observed',startedAt:base,
    routeEvidence:{entrance:'upper',checkpoints:['CTE N']},
    events:[{id:51,time:base+first*1000},{id:46,time:base+second*1000}],...overrides};
};
const drives=[drive(1,90,130),drive(2,130,240),drive(3,210,260)];
const request=(options={})=>planErp({snapshot,catalog,journey,journeys:[journey],drives,
  vehicle:'car',origin:'home',start:at('17:51'),asOf:at('00:00','2026-12-21'),...options});

test('correlated per-drive tariff totals, nearby times and first majority cheaper time',()=>{
  const [primary,alternate]=request();
  assert.equal(primary.count,3);
  assert.equal(alternate.count,0);
  assert.deepEqual(primary.baseline.totals,[500,450,450]);
  assert.equal(primary.baseline.price.median,450);
  assert.equal(primary.manual.total,500);
  assert.equal(primary.gantryTimes[0].median,130);
  assert.equal(primary.gantryTimes[1].median,240);
  assert.equal(primary.firstCheaper.time,at('17:52:50'));
  assert.equal(primary.firstCheaper.cheaper,3);
  assert.equal(primary.firstCheaper.savings.median,50);
});

test('separates routes and vehicle, excludes missing anchors and duplicated or excluded drives',()=>{
  const other=[drive(4,90,150,{routeEvidence:{entrance:'other'}}),
    drive(5,150,200,{routeEvidence:{entrance:'other'}}),drive(6,200,240,{routeEvidence:{entrance:'other'}})];
  const [primary,alternate]=request({drives:[...drives,...other,drives[0],
    drive(7,10,20,{excluded:true}),drive(8,30,55,{departureSource:'legacy'}),
    drive(9,40,70,{zoneId:'office'}),drive(10,40,70,{vehicle:'motorcycle'})]});
  assert.equal(primary.count,3);
  assert.equal(alternate.count,3);
  assert.notDeepEqual(primary.baseline.totals,alternate.baseline.totals);
  assert.equal(request({origin:''})[0].count,0);
  assert.equal(request({vehicle:'motorcycle'})[0].count,0);
  const conflicting={...journey,id:'duplicate',alternatives:[]};
  assert.equal(request({journeys:[journey,conflicting]})[0].count,0);
});

test('weekend zero rates and unverified proposed schedules never imply savings',()=>{
  const [holiday]=request({start:at('17:51','2026-12-25')});
  assert.deepEqual(holiday.baseline.totals,[0,0,0]);
  assert.equal(holiday.firstCheaper,null);
  assert.match(holiday.cohort,/limited evidence/);
  for (const start of [at('17:59'),at('23:59'),at('17:51','2027-01-04')]) {
    const [plan]=request({start});
    assert.ok(plan.baseline.verified<3);
    assert.equal(plan.firstCheaper,null);
  }
});

test('first-crossing plans use the shared observed gantry independently of missing departure',()=>{
  const [primary]=request({mode:'first',drives:drives.map(item=>({...item,departureSource:'legacy'}))});
  assert.equal(primary.count,3);
  assert.equal(primary.gantryTimes[0].median,0);
  assert.ok(primary.manual);
  assert.equal(primary.manual.crossings[0].time,at('17:51'));
});

test('approximate starting areas use historical trips for the selected vehicle',()=>{
  const generic={...journey,originZone:'',alternatives:[]};
  const motorcycles=drives.map(item=>({...item,vehicle:'motorcycle',zoneId:null,
    origin:{latitude:1.3,longitude:103.8,accuracy:15}}));
  const [area]=plannerOrigins(generic,[generic],motorcycles,'motorcycle');
  assert.equal(area.drives.length,3);
  assert.equal(request({journey:generic,journeys:[generic],drives:motorcycles,
    origin:area.id,vehicle:'motorcycle'})[0].count,3);
});

test('historic subsecond rate boundaries round up and manual-only plans retain nearby options',()=>{
  const fractions=drives.map(drive=>({...drive,events:drive.events.map(event=>({...event,time:event.time+200}))}));
  const [primary]=request({drives:fractions});
  assert.equal(primary.firstCheaper.time,at('17:52:50'));
  const unrestricted={...journey,originZone:'',alternatives:[]};
  const [manual]=request({journey:unrestricted,journeys:[unrestricted],origin:''});
  assert.equal(manual.count,0);
  assert.equal(manual.manualOptions.length,4);
  assert.ok(manual.manualCheaper.saving>0);
});

test('temporary scenario offsets change schedule totals without changing observed drive totals or saved offsets',()=>{
  const [before]=request();
  const temporaryOffsets=new Map([['cte:primary',[20,420]]]);
  const [after]=request({temporaryOffsets});
  assert.deepEqual(after.baseline.totals,before.baseline.totals);
  assert.notEqual(after.manual.total,before.manual.total);
  assert.equal(journey.firstSeconds,60);
  assert.deepEqual(journey.intervals,[60]);
  assert.equal(validScenarioOffset([20,420],0,0,'first'),false);
  assert.equal(validScenarioOffset([20,420],1,19,'departure'),false);
  assert.equal(validScenarioOffset([20,420],1,420,'departure'),true);
});

test('unique confirmed entry can support timing without a saved origin',()=>{
  const single={...journey,mode:'entry',originZone:'',alternatives:[]};
  const anchored=drives.map(item=>({...item,zoneId:null,events:item.events.map(event=>({...event,
    entry:{source:'confirmed-mainline',time:item.startedAt}}))}));
  const [primary]=request({journey:single,journeys:[single],mode:'entry',origin:'',drives:anchored});
  assert.equal(primary.count,3);
  assert.equal(primary.comparableOrigin,true);
  assert.ok(primary.firstCheaper);
  assert.ok(primary.largestSaving.savings.median>=primary.firstCheaper.savings.median);
});

test('CTE saved first-crossing estimate distinguishes a cheaper cutoff and a partly unknown slot',()=>{
  const route={id:'cte-first',vehicle:'car',gantries:[51,46],mode:'first',intervals:[65]};
  const [plan]=request({journey:route,journeys:[route],mode:'first',origin:'',drives:[],start:at('17:58:41')});
  assert.equal(plan.manual.total,400);
  assert.equal(plan.manualCheaper.time,at('17:58:55'));
  assert.equal(plan.manualCheaper.total,350);
  const later=plan.manualOptions.find(option=>option.time===at('18:03:41'));
  assert.equal(later.total,null);
  assert.deepEqual(later.crossings.map(crossing=>crossing.cents),[null,300]);
});

test('destination duration requires three completed compatible ends and ignores expired conflicting ends',()=>{
  const full=drives.map(item=>{
    const arrivalAt=item.events.at(-1).time+120_000;
    return {...item,arrivalAt,endedAt:arrivalAt+10_000,destinationZoneId:'office'};
  });
  const expired={...full[0],id:'older',destinationZoneId:'other',startedAt:full[0].startedAt-60*86400_000,
    arrivalAt:full[0].arrivalAt-60*86400_000,endedAt:full[0].endedAt-60*86400_000,
    events:full[0].events.map(event=>({...event,time:event.time-60*86400_000}))};
  assert.equal(request({drives:[...full,expired]})[0].destinationTiming.count,3);
  assert.equal(request({drives:[full[0],full[1],{...full[2],destinationZoneId:'other'}]})[0].destinationTiming,null);
  assert.equal(request({drives:[full[0],full[1],{...full[2],arrivalAt:undefined}]})[0].destinationTiming,null);
});
