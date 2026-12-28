import test from 'node:test';
import assert from 'node:assert/strict';
import { ERP_SNAPSHOT as snapshot } from './erp-snapshot.js';
import { familiarJourneys, familiarQuote, historicalErp } from './erp-history-forecast.js';
import { projectErp } from './erp.js';

const now=Date.parse('2026-12-21T17:53:00+08:00');
const gantry=snapshot.gantries.find(g=>g.id===46);
const road={id:gantry.roadId,ref:'CTE',direction:gantry.direction,lengthM:gantry.atM+100};
const tracker={byId:new Map([[road.id,road]]),isMainline:()=>true,successors:()=>[]};
const entrance=road.id+'|joining';
const primary={id:'cte',vehicle:'car',gantries:[46],originZone:'home',entrance,checkpoints:['CTE N']};
const alternative={...primary,entrance:'',originZone:'',checkpoints:[],alternatives:[{
  routeId:'entry',vehicle:'car',gantries:[46],originZone:'home',entrance,checkpoints:['CTE N'],
}]};
const active={id:'active',vehicle:'car',openedAt:now-100_000,startedAt:now-90_000,entryAt:now-60_000,
  zoneId:'home',events:[],routeEvidence:{entrance,checkpoints:['CTE N']}};
const drives=[165,180,195].map((seconds,index)=>{
  const at=now-(index+1)*86400_000;
  return {id:'drive-'+index,vehicle:'car',zoneId:'home',routeEvidence:{entrance,checkpoints:['CTE N']},
    departureSource:'observed',startedAt:at-30_000,events:[{id:46,time:at+seconds*1000,
      entry:{time:at,source:'confirmed-mainline'}}]};
});
const live={gantry,ref:'CTE',path:[{road}],etaSeconds:115,arrivalWindow:{earliest:now+97_000,latest:now+133_000},
  skippedGantries:[],observedAt:now};
const run=(changes={})=>historicalErp({snapshot,tracker,journeys:[primary],evidence:{active,drives},
  quote:live,now,vehicle:'car',speedKmh:70,...changes});

test('three independent prior drives blend from matched confirmed entry and widen on GPS loss',()=>{
  const quote=run();
  assert.equal(quote.history.count,3);
  assert.equal(quote.history.source,'entry');
  assert.ok(quote.etaSeconds>115 && quote.etaSeconds<120);
  assert.deepEqual([quote.price.min,quote.price.max],[350,400]);
  const widened=projectErp(snapshot,quote,now+5000,'car');
  assert.equal(widened.history.count,3);
  assert.equal(widened.etaSeconds,quote.etaSeconds-5);
  assert.ok(widened.arrivalWindow.latest-widened.arrivalWindow.earliest>
    quote.arrivalWindow.latest-quote.arrivalWindow.earliest);
  assert.equal(widened.gantry.id,46);
  assert.equal(widened.guidance,null);
  assert.equal(run({journeys:[alternative]}).history.count,3);
});

test('confirmed directed ramp uses entry-to-gantry history and remaining ramp travel',()=>{
  const pending={...active,pendingEntrance:entrance,entryAt:null,routeEvidence:{checkpoints:[]}};
  const quote={...live,etaSeconds:190,joining:['joining'],rampRemainingM:100};
  const learned=run({quote,evidence:{active:pending,drives}});
  assert.equal(learned.history.source,'entry');
  assert.ok(learned.etaSeconds>185 && learned.etaSeconds<190);
  assert.equal(learned.guidance,null);
});

test('history-only pre-entrance projection requires observed departure and a unique named origin',()=>{
  const early={...active,entryAt:null,routeEvidence:{checkpoints:[]}};
  const quote=run({preEntry:true,quote:null,evidence:{active:early,drives}});
  assert.equal(quote.history.only,true);
  assert.equal(quote.history.source,'departure');
  assert.equal(quote.etaSeconds,124);
  assert.equal(quote.guidance,null);
  assert.equal(run({preEntry:true,quote:null,evidence:{active:{...early,zoneId:null},drives}}),null);
  assert.equal(run({preEntry:true,quote:null,journeys:[primary,{...primary,id:'other'}],evidence:{active:early,drives}}),null);
});

test('wrong route, divergent checkpoints, sparse and non-independent history leave GPS unchanged',()=>{
  assert.equal(run({evidence:{active:{...active,routeEvidence:{entrance:'wrong',checkpoints:[]}},drives}}),live);
  assert.equal(run({evidence:{active:{...active,routeEvidence:{entrance,checkpoints:['CTE S']}},drives}}),live);
  assert.equal(run({evidence:{active,drives:[drives[0],drives[1],{...drives[1]}]}}),live);
  assert.equal(run({evidence:{active,drives:[drives[0],drives[1],{...drives[2],id:active.id}]}}),live);
  assert.equal(run({evidence:{active,drives:[drives[0],drives[1],{...drives[2],excluded:true}]}}),live);
  const changedTraffic={...live,etaSeconds:35};
  assert.equal(run({quote:changedTraffic}),changedTraffic);
});

test('historical total durations above 15 minutes can inform an in-horizon remaining ETA',()=>{
  const long=drives.map((drive,index)=>{
    const entry=drive.events[0].entry.time;
    return {...drive,events:[{...drive.events[0],time:entry+(780+index*100)*1000}]};
  });
  const late={...active,openedAt:now-820_000,entryAt:now-760_000};
  const quote=run({evidence:{active:late,drives:long}});
  assert.equal(quote.history.count,3);
  assert.ok(quote.etaSeconds>115 && quote.etaSeconds<120);
});

test('fresh GPS tariff endpoints survive blending across the 17:55 cutoff',()=>{
  const gps={...live,etaSeconds:101,arrivalWindow:{earliest:now+95_000,latest:now+122_000}};
  const learned=run({quote:gps});
  assert.ok(learned.arrivalWindow.latest>=gps.arrivalWindow.latest);
  assert.ok(learned.arrivalWindow.earliest<=gps.arrivalWindow.earliest);
  assert.deepEqual([learned.price.min,learned.price.max],[350,400]);
});

test('missing origins stay ambiguous and verified checkpoints plus a prior crossing can replace missing entrance',()=>{
  const unrestricted={...primary,originZone:'',alternatives:[{...primary,routeId:'home'}]};
  assert.equal(run({journeys:[unrestricted],evidence:{active:{...active,zoneId:null},drives}}),live);
  const route={...primary,gantries:[51,46]};
  const later={...active,routeEvidence:{checkpoints:['CTE N']},events:[{id:51,time:now-30_000}]};
  const linked=drives.map(drive=>({...drive,events:[{id:51,time:drive.events[0].time-145_000},...drive.events]}));
  assert.equal(run({journeys:[route],evidence:{active:later,drives:linked}}).history.source,'gantry');
});

test('historical-only entry preview hides free-only pricing and retains ETA when rates expire',()=>{
  const early={...active,entryAt:null,routeEvidence:{checkpoints:[]}};
  const weekend=Date.parse('2026-12-26T17:53:00+08:00');
  const holiday=Date.parse('2027-01-01T17:53:00+08:00');
  const january=Date.parse('2027-01-04T17:53:00+08:00');
  const expired=Date.parse('2028-01-03T17:53:00+08:00');
  for (const at of [weekend,holiday,january,expired]) {
    const shifted={...early,startedAt:at-90_000,openedAt:at-100_000};
    const shift=at-now;
    const recent=drives.map(drive=>({...drive,startedAt:drive.startedAt+shift,events:drive.events.map(event=>
      ({...event,time:event.time+shift,entry:{...event.entry,time:event.entry.time+shift}}))}));
    const quote=run({now:at,preEntry:true,quote:null,evidence:{active:shifted,drives:recent}});
    if (at===weekend || at===holiday) assert.equal(quote,null);
    else {
      assert.equal(quote.price?.min ?? null,at===expired ? null : 400);
      assert.ok(quote.etaSeconds>=120 && quote.etaSeconds<=124);
    }
  }
});

test('live timing uses the selected retention without changing the GPS-only fallback',()=>{
  const older=drives.map(drive=>{
    const shift=45*86400_000;
    return {...drive,startedAt:drive.startedAt-shift,events:drive.events.map(event=>
      ({...event,time:event.time-shift,entry:{...event.entry,time:event.entry.time-shift}}))};
  });
  assert.equal(run({evidence:{active,drives:older,retentionDays:30}}),live);
  assert.equal(run({evidence:{active,drives:older,retentionDays:90}}).history.count,3);
});

test('a recorded departure anchors a long conditional forecast through a GPS pause',()=>{
  const origin={latitude:1.3,longitude:103.8,accuracy:10};
  const starting={...active,entryAt:null,zoneId:null,origin,routeEvidence:{checkpoints:[]}};
  const learned=drives.map((drive,index)=>({...drive,zoneId:null,
    origin:{...origin,latitude:origin.latitude+index*.004},
    events:[{...drive.events[0],time:drive.startedAt+(2100+index*30)*1000}]}));
  const request={preEntry:true,quote:null,journeys:[{...primary,originZone:''}],evidence:{active:starting,drives:learned}};
  const early=run(request);
  assert.equal(early.history.source,'departure');
  assert.ok(early.etaSeconds>1800);
  assert.ok(run({...request,now:now+60_000}).etaSeconds<early.etaSeconds-55);
  assert.equal(projectErp(snapshot,early,now+60_000,'car').etaSeconds,early.etaSeconds-60);
  assert.equal(run({...request,evidence:{...request.evidence,active:{...starting,startedAt:null}}}),null);
  assert.equal(run({...request,evidence:{...request.evidence,drives:[...learned.slice(0,2),
    {...learned[2],origin:{...origin,latitude:1.35}}]}}),null);
  assert.equal(run({...request,evidence:{active:{...starting,origin:{...origin,latitude:1.304}},
    drives:[...learned.slice(0,2),{...learned[2],origin:{...origin,latitude:1.309}}]}}),null,
  'points individually close to the live start cannot bridge a larger historical area');
});

test('multiple approaches may agree on a next gantry, with divergence resolved by a real entry',()=>{
  const secondEntrance=road.id+'|other';
  const first={...primary,id:'split',routeId:'main'};
  const second={...primary,routeId:'secondary',entrance:secondEntrance};
  const lessons=drives.concat(drives.map(drive=>({...drive,id:'other-'+drive.id,
    routeEvidence:{...drive.routeEvidence,entrance:secondEntrance}})));
  const early={...active,entryAt:null,routeEvidence:{checkpoints:[]}};
  const evidence={active:early,drives:lessons};
  const split={...first,alternatives:[second]};
  assert.equal(run({preEntry:true,quote:null,journeys:[split],evidence}).history.count,6);
  const competing={...first,alternatives:[{...second,gantries:[51]}]};
  assert.equal(run({preEntry:true,quote:null,journeys:[competing],evidence}),null);
  assert.equal(run({journeys:[competing],evidence:{active,drives:lessons}}).history.source,'entry');
});

test('familiar journey predicts from a stationary opt-in fix before any departure is observed',()=>{
  const journey={...primary,name:'Evening CTE'};
  const profiles=[journey];
  const fix={latitude:1.3,longitude:103.8,accuracy:5,timestamp:now,speed:0};
  const zone={id:'home',latitude:1.3,longitude:103.8,accuracy:5,radius:100};
  const settings={origins:true,predict:true,selected:'auto',zones:[zone]};
  const starting={...active,openedAt:now,startedAt:null,entryAt:null,zoneId:null,routeEvidence:{checkpoints:[]}};
  const evidence={active:starting,drives,retentionDays:30};
  const input={snapshot,tracker,profiles,evidence,settings,fix,vehicle:'car'};
  const [candidate]=familiarJourneys(input);
  assert.equal(candidate.journey.id,journey.id);
  const quote=familiarQuote({...input,candidate,start:now,now});
  assert.equal(quote.quote.gantry.id,46);
  assert.equal(quote.quote.history.source,'prediction');
  assert.ok(quote.quote.etaSeconds>180);
  assert.equal(quote.total,350);
  assert.equal(evidence.active.startedAt,null);
  assert.deepEqual(evidence.active.events,[]);
  assert.deepEqual(familiarJourneys({...input,settings:{...settings,predict:false}}),[]);
  assert.deepEqual(familiarJourneys({...input,settings:{...settings,zones:[zone,{...zone,id:'overlap'}]}}),[]);
  assert.deepEqual(familiarJourneys({...input,evidence:{...evidence,drives:drives.slice(0,2)}}),[]);
  assert.equal(familiarQuote({...input,candidate,start:now,now,evidence:{...evidence,
    active:{...starting,pendingEntrance:'other'}}}),null);
});
