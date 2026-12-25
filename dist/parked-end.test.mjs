import test from 'node:test';
import assert from 'node:assert/strict';
import { ArrivalEvidence, ParkedEnd } from './parked-end.js';

const minute=60_000;
const fix=(at,speed=0,longitude=103.8)=>({at,speed,latitude:1.3,longitude,accuracy:5});
const drive=state=>{
  for (const time of [1000,4000,7000]) state.observe(fix(time,30),false);
};
const hold=(state,from,until,parkable=true)=>{
  for (let at=from;at<=until;at+=3000) state.observe(fix(at),parkable);
};

test('stationary fixes only trigger a countdown after real driving and end on a fresh fix',()=>{
  const state=new ParkedEnd();
  hold(state,1000,20*minute);
  assert.equal(state.tick(20*minute),null);
  state.reset();
  drive(state);
  hold(state,10_000,910_000,false);
  assert.equal(state.tick(910_000),null);
  hold(state,913_000,1_813_000);
  assert.deepEqual(state.tick(1_813_000),{seconds:60});
  hold(state,1_816_000,1_870_000);
  assert.deepEqual(state.tick(1_873_000),{seconds:1});
  assert.equal(state.observe(fix(1_873_000),true),true);
  assert.equal(state.stationary.at,913_000);
});

test('weak fixes, missing fixes, displacement and Keep driving invalidate countdown evidence',()=>{
  for (const interruption of ['weak','gap','displacement','cancel']) {
    const state=new ParkedEnd();
    drive(state);
    hold(state,10_000,967_000);
    assert.ok(state.tick(967_000));
    if(interruption==='weak') state.interrupt();
    if(interruption==='gap') assert.equal(state.tick(973_000),null);
    if(interruption==='displacement') state.observe(fix(970_000,0,103.8003),true);
    if(interruption==='cancel') state.cancel();
    assert.equal(state.observe(fix(973_000),true),false);
    assert.equal(state.tick(973_000),null);
  }
});

test('a long interruption discards stationary evidence without a return prompt',()=>{
  const state=new ParkedEnd();
  drive(state);
  state.interrupt();
  const returning=31*minute;
  assert.equal(state.observe(fix(returning),true),false);
  assert.equal(state.tick(returning),null);
  assert.equal(state.observe(fix(returning+3000),true),false);
  assert.equal(state.tick(returning+3000),null);
});

test('two high-speed samples do not arm automatic end',()=>{
  const state=new ParkedEnd();
  state.observe(fix(1000,30),false);
  state.observe(fix(6000,30),false);
  hold(state,9000,20*minute);
  assert.equal(state.drivingSince,null);
  assert.equal(state.tick(20*minute),null);
});

test('a covered warning restarts in full and fresh stationary evidence sets a new cutoff after a gap',()=>{
  const state=new ParkedEnd();
  drive(state);
  hold(state,10_000,910_000);
  assert.deepEqual(state.tick(910_000),{seconds:60});
  for (let at=913_000;at<=973_000;at+=3000) assert.equal(state.observe(fix(at),true,false),false);
  assert.equal(state.tick(973_000),null);
  assert.equal(state.observe(fix(976_000),true),false);
  assert.deepEqual(state.tick(976_000),{seconds:60});
  assert.equal(state.tick(982_000),null);
  assert.equal(state.observe(fix(982_000),true),false);
  assert.equal(state.stationary.at,982_000);
  assert.equal(state.parkedDurationMs,9000);
});

test('uncertain road context clears the stopped-duration snapshot',()=>{
  const state=new ParkedEnd();
  drive(state);
  state.observe(fix(10_000),true);
  assert.equal(state.parkedDurationMs,9000);
  for (const at of [13_000,16_000,19_000,22_000,25_000,28_000]) state.observe(fix(at,.8),false);
  assert.equal(state.parkedDurationMs,null);
  state.observe(fix(31_000),true);
  assert.equal(state.stationary.at,31_000);
  assert.equal(state.parkedDurationMs,27_000);
});

test('arrival is the first reliable sample of the final sustained local stop',()=>{
  const state=new ArrivalEvidence();
  for (const at of [10_000,13_000,16_000]) state.observe({...fix(at),recordable:true},true);
  state.observe({...fix(19_000,22),recordable:true},true);
  for (const at of [22_000,25_000,28_000,31_000]) state.observe({...fix(at),recordable:true},true);
  const boundary=state.boundary('automatic',32_000);
  assert.equal(boundary.at,32_000);
  assert.equal(boundary.arrivalAt,22_000);
  assert.equal(boundary.point.at,22_000);
  assert.equal(state.boundary('page-exit',32_000).arrivalAt,null);
  assert.equal(state.boundary('mode-change',32_000).arrivalAt,null);
  state.interrupt();
  assert.equal(state.boundary('manual',32_000).arrivalAt,null);
  const gap=state.boundary('gps-gap',31_000);
  assert.equal(gap.arrivalAt,undefined);
  assert.equal(gap.point,undefined);
});

test('arrival works without location consent and gaps retain only the last fix time',()=>{
  const state=new ArrivalEvidence();
  state.observe({...fix(1000),recordable:false},true);
  state.observe({...fix(4000),recordable:true},true);
  state.observe({...fix(7000),recordable:true},true);
  assert.equal(state.boundary('manual',8000).arrivalAt,1000);
  assert.equal(state.boundary('manual',8000).point,null,'enabling later must not save the pre-consent stop fix');
  state.eraseLocations();
  assert.equal(state.boundary('gps-gap',7000).point,undefined);
  state.observe({...fix(9000),recordable:true},false);
  assert.equal(state.boundary('gps-gap',9000).point,undefined);
  assert.equal(state.boundary('manual',10_000).arrivalAt,null);
});
