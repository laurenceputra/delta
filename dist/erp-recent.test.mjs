import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecentErp, recentSuggestions } from './erp-recent.js';
import { readFileSync } from 'node:fs';
import { ERP_SNAPSHOT } from './erp-snapshot.js';
import { roadLengthM } from './engine.js';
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
  const send=(seconds,along,accuracy=5,extra={},speed=10)=>{
    const time=clock+seconds*1000;
    observer.observe(tracker,{acceptedFix:true,gpsStatus:'fresh',status:'tracking',
      confidence:'high',road,alongM:along,...extra},{timestamp:time,accuracy,speed},time);
  };
  return {memory,observer,send};
}

test('a tracked gantry is persisted immediately from a bracketing pair across brief overlap',()=>{
  const {memory,observer,send}=fixture();
  observer.start(clock,'motorcycle');
  send(0,30);send(1,42);send(2,50);send(3,62);send(4,61);send(5,64);
  const [drive]=JSON.parse(memory.getItem(KEY));
  assert.deepEqual(drive,{openedAt:clock,startedAt:null,vehicle:'motorcycle',events:[{id:7,time:clock+1800}]});
  const [suggestion]=observer.suggestions([],clock+5000);
  assert.equal(suggestion.timing.mode,'first');
  assert.equal(suggestion.timing.vehicle,'motorcycle');
  assert.equal(suggestion.timing.time,'17:00:01');
  assert.deepEqual(observer.suggestions([{gantries:[7]}],clock+5000),[]);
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
    return {startedAt:time-900_000,vehicle:'car',events:[{id:51,time},{id:46,time:time+seconds*1000}]};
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
