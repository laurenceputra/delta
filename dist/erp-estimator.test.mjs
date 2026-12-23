import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateDriveTimings, weightedValue } from './erp-estimator.js';
import { sgtTime } from './erp-journeys.js';

const at=(time,date='2026-12-22')=>sgtTime(date,time);
const asOf=at('12:00');
function drive(id,time,seconds,date='2026-12-21') {
  const anchorAt=at(time,date);
  return {driveId:String(id),anchorAt,completedAt:anchorAt+(seconds+120)*1000,offsetsSeconds:[seconds,seconds+60]};
}
function estimate(samples,time,date,settings={}) {
  return estimateDriveTimings(samples,{asOf,targetAt:at(time,date),...settings});
}

test('target changes arithmetic estimates while retaining one aligned weight vector',()=>{
  const samples=[drive(1,'07:30',720),drive(2,'07:30',840),drive(3,'07:30',780),
    drive(4,'08:30',1560),drive(5,'08:30',1440),drive(6,'08:30',1500)];
  const early=estimate(samples,'07:30');
  const late=estimate(samples,'08:30');
  assert.equal(early.estimates[0],Math.round(samples.reduce((sum,drive,index)=>
    sum+drive.offsetsSeconds[0]*early.weights[index],0)));
  assert.ok(late.estimates[0]-early.estimates[0]>240);
  assert.equal(early.estimates[1]-early.estimates[0],60);
  assert.ok(early.weights.every(weight=>weight<=0.5+1e-12));
  assert.ok([0,50,100,200,350,450].includes(weightedValue([0,50,100,200,350,450],early.weights)));
  assert.equal(weightedValue([0,50,null,200,350,450],early.weights),null);
});

test('an isolated extreme drive has limited influence but remains in the raw range',()=>{
  const samples=[drive(1,'07:30',720),drive(2,'07:30',840),drive(3,'07:30',780),drive(4,'07:30',720),
    drive(5,'08:30',1560),drive(6,'08:30',1440),drive(7,'08:30',1500)];
  const before=estimate(samples,'07:30');
  const after=estimate([...samples,drive(8,'07:30',4800)],'07:30');
  assert.ok(after.estimates[0]-before.estimates[0]<60,JSON.stringify(after.estimates));
  assert.equal(Math.max(...after.samples.map(sample=>sample.offsetsSeconds[0])),4800);
});

test('recency, midnight, deduplication, and expiration are independent of the proposed date',()=>{
  const samples=[drive(1,'23:56',60,'2026-12-21'),drive(2,'23:56',60,'2026-11-24'),drive(3,'00:06',60),
    drive(4,'00:05',60,'2026-11-19'),drive(5,'00:05',60,'2026-12-23')];
  const result=estimate([...samples,samples[0]],'00:02','2026-12-28');
  assert.deepEqual(result.samples.map(sample=>sample.driveId),['1','2','3']);
  assert.ok(result.weights[0]>result.weights[1]);
  assert.ok(result.weights[0]/result.weights[2]>.9);
  assert.equal(estimate(samples.slice(0,2),'00:02').weights,null);
});

test('holiday group is preferred and sparse cross-group evidence must be near the target',()=>{
  const data=[drive(1,'09:00',100,'2026-12-19'),drive(2,'09:00',100,'2026-12-20'),drive(3,'09:00',100),
    drive(4,'16:00',200),drive(5,'16:00',200)];
  const monday=estimate(data,'09:00','2026-12-28');
  assert.equal(monday.sameDay,true);
  assert.deepEqual(monday.samples.map(sample=>sample.driveId),['3','4','5']);
  const holiday={holidays:['2026-12-25']};
  const result=estimate(data,'09:00','2026-12-25',holiday);
  assert.equal(result.sameDay,false);
  assert.ok(result.weights[0]>result.weights[2]);
  assert.equal(estimate(data,'21:00','2026-12-25',holiday).weights,null);
});
