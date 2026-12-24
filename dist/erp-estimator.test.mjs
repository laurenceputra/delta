import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateDriveTimings, prepareDriveTimings, validateDriveTimings, weightedValue } from './erp-estimator.js';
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

test('nearby other-day drives precede a broad reference from different times',()=>{
  const data=[drive(1,'09:00',100,'2026-12-19'),drive(2,'09:00',100,'2026-12-20'),drive(3,'09:00',100),
    drive(4,'16:00',200),drive(5,'16:00',200)];
  const monday=estimate(data,'09:00','2026-12-28');
  assert.equal(monday.scope,'mixed');
  assert.deepEqual(monday.samples.map(sample=>sample.driveId),['1','2','3']);
  assert.ok(monday.weights[2]>monday.weights[0]);
  const holiday={holidays:['2026-12-25']};
  const result=estimate(data,'09:00','2026-12-25',holiday);
  assert.equal(result.sameDay,false);
  assert.ok(result.weights[0]>result.weights[2]);
  const broad=estimate(data,'21:00','2026-12-25',holiday);
  assert.equal(broad.scope,'broad');
  assert.equal(broad.confidence,'low');
  assert.equal(broad.samples.length,5);
  assert.ok(Number.isFinite(broad.estimates[0]));
});

test('nearby half-hour anchors separate repeatable traffic patterns without a discontinuity',()=>{
  const readings=[720,780,840,780].map((seconds,index)=>drive(index,'07:30',seconds))
    .concat([1440,1500,1500,1560].map((seconds,index)=>drive(index+4,'08:30',seconds)));
  const get=prepareDriveTimings(readings,{asOf});
  const early=get(at('07:30')).estimates[0];
  const middle=get(at('08:00')).estimates[0];
  const late=get(at('08:30')).estimates[0];
  assert.ok(Math.abs(early-780)<=60,{early});
  assert.ok(Math.abs(late-1500)<=60,{late});
  assert.ok(middle>early && middle<late);
  let previous=early;
  for (let minute=1;minute<=60;minute++) {
    const value=get(at('07:30')+minute*60_000).estimates[0];
    assert.ok(Math.abs(value-previous)<80,`${minute}: ${previous} -> ${value}`);
    previous=value;
  }
});

test('flat timings are stable over midnight and discard a lone delay without losing its range',()=>{
  const readings=[drive(0,'23:50',720),drive(1,'23:55',720),drive(2,'00:00',720),drive(3,'00:05',720),
    drive(4,'00:05',4800),drive(5,'00:10',720)];
  const get=prepareDriveTimings(readings,{asOf});
  for (let minute=-15;minute<=15;minute++) {
    const result=get(at('00:00')+minute*60_000);
    assert.ok(result.estimates[0]-720<30);
    assert.equal(Math.max(...result.samples.map(sample=>sample.offsetsSeconds[0])),4800);
  }
});

test('bounded chronological validation improves on the median for recurring peak traffic',()=>{
  const day=86_400_000;
  const readings=Array.from({length:90},(_,index)=>{
    const time=at('07:30')-(90-index)*day;
    const date=new Date(time+8*3600_000);
    const weekend=[0,6].includes(date.getUTCDay());
    const late=!weekend && index%2===1;
    const anchorAt=time+(late?3600_000:0);
    const seconds=(late?1500:780)+(index%5-2)*12;
    return {driveId:String(index),anchorAt,completedAt:anchorAt+seconds*1000,offsetsSeconds:[seconds]};
  });
  const result=validateDriveTimings(readings,{asOf,retentionDays:90});
  assert.equal(result.count,20);
  assert.ok(result.meanError<result.baselineMeanError*.55,JSON.stringify(result));
  assert.ok(result.typicalError<90,JSON.stringify(result));
});

test('held-out timing cannot train from future, overlapping or duplicate drives',()=>{
  const prior=[drive(1,'07:30',120,'2026-12-16'),drive(2,'07:30',120,'2026-12-17'),
    drive(3,'07:30',120,'2026-12-18')];
  const delayed=drive(4,'07:30',3600,'2026-12-21');
  const held=drive(5,'07:35',120,'2026-12-21');
  const future=drive(6,'07:30',600,'2026-12-23');
  const result=validateDriveTimings([...prior,prior[2],delayed,held,future],
    {asOf:held.completedAt});
  assert.equal(result.count,1);
  assert.equal(result.meanError,0);
  assert.equal(result.typicalError,null);
  assert.equal(validateDriveTimings([...prior,held],{learnedAfter:prior[1].anchorAt}).count,0);
});
