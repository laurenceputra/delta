import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ERP_SNAPSHOT } from './erp-snapshot.js';
import { describeGantries, estimateInterval, journeyAlternatives, journeyOffsets, observedJourneyTiming, quoteJourney,
  routeJourney, journeySchedule, rankJourneys, upcomingJourney, sgtParts, sgtTime } from './erp-journeys.js';

const data=JSON.parse(readFileSync(new URL('./data/roads.json',import.meta.url)));
const catalog=describeGantries(ERP_SNAPSHOT.gantries,data);
const gantry=id=>catalog.find(g=>g.id===id);
const journey={gantries:[51,46],vehicle:'car',mode:'departure',firstSeconds:900,intervals:[60]};
const at=time=>sgtTime('2026-12-17',time);
test('CTE lookup margins shift at either individual crossing, and unknown cannot form a total',()=>{
  const lookup=time=>quoteJourney(ERP_SNAPSHOT,catalog,journey,at(time));
  assert.deepEqual(['17:35','17:39','17:40','17:44','17:45'].map(time=>lookup(time).total),[500,450,400,350,null]);
  assert.deepEqual(lookup('17:35').crossings.map(c=>sgtParts(c.time).time),['17:50:00','17:51:00']);
  assert.equal(quoteJourney(ERP_SNAPSHOT,catalog,journey,sgtTime('2028-01-03','17:35')).total,null);
  const options=journeyAlternatives(ERP_SNAPSHOT,catalog,journey,at('17:35'));
  assert.deepEqual(options.filter(o=>o.time>=at('17:35') && o.time<=at('17:45')).map(o=>[o.time,o.total,o.saving]),
    [[at('17:35'),500,0],[at('17:39'),450,50],[at('17:40'),400,100],
      [at('17:44'),350,150],[at('17:45'),null,null]]);
  assert.deepEqual(journeyOffsets({...journey,mode:'first',intervals:[63]}),[0,63]);
});
test('overnight journey estimates use each crossing’s own Singapore date',()=>{
  const quote=quoteJourney(ERP_SNAPSHOT,catalog,{...journey,gantries:[51,32]},
    sgtTime('2027-01-03','23:55'),[60,8*3600+45*60]);
  assert.deepEqual(quote.crossings.map(({time,cents})=>[sgtParts(time).date,cents]),
    [['2027-01-03',0],['2027-01-04',500]]);
  assert.equal(quote.total,500);
});
test('directed mainlines sort by traversal rather than cardinal road heading or gantry ID',()=>{
  assert.equal(gantry(51).travelDirection,'N');
  assert.equal(gantry(32).travelDirection,'W');
  const route=routeJourney([gantry(46),gantry(51)]);
  assert.equal(route.automatic,true);
  assert.deepEqual(route.gantries.map(g=>g.id),[51,46]);
  assert.ok(estimateInterval(gantry(51),gantry(46))>0);
  assert.equal(routeJourney([gantry(51),gantry(31)]).incompatible,true);
  assert.equal(estimateInterval(gantry(51),gantry(32)),null);
  assert.equal(sgtTime('2026-02-31','17:35'),NaN);
});

test('automatic offsets can mix per-input manual and learned timing without changing manual settings',()=>{
  const saved={...journey,firstSeconds:60,intervals:[120]};
  const stats=[{}, {interval:{median:45,count:3}}];
  assert.deepEqual(observedJourneyTiming(saved,stats),{offsets:[60,105],source:'Weighted and saved timing'});
  assert.deepEqual(journeyOffsets(saved),[60,180]);
  assert.deepEqual(observedJourneyTiming(saved,[{departure:{median:70}},{departure:{median:135},interval:{median:45}}]),
    {offsets:[70,135],source:'Weighted timing'});
});

test('SGT journey recurrence rolls over without inheriting the gantry lookup date',()=>{
  const weekdays=[1,2,3,4,5];
  assert.deepEqual(journeySchedule('17:55',weekdays,sgtTime('2026-12-18','17:56')),
    {date:'2026-12-21',time:'17:55:00',scheduled:true});
  assert.equal(journeySchedule('00:01',[1],sgtTime('2026-12-20','23:59')).date,'2026-12-21');
  const holiday=journeySchedule('17:55',weekdays,sgtTime('2026-12-24','20:00'));
  assert.equal(holiday.date,'2026-12-25');
  assert.equal(quoteJourney(ERP_SNAPSHOT,catalog,{gantries:[46],vehicle:'car'},sgtTime(holiday.date,holiday.time),[0]).total,0);
  assert.equal(journeySchedule('17:55',[],sgtTime('2026-12-18','20:00')).date,'2026-12-18');
});

test('journey relevance orders saved context without changing any profile',()=>{
  const journeys=[
    {name:'Other place',originZone:'work',vehicle:'car',time:'09:00',days:[1]},
    {name:'Home motorcycle',originZone:'home',vehicle:'motorcycle',time:'09:00',days:[1]},
    {name:'Home Tuesday',timingOrigin:'home',vehicle:'car',time:'08:00',days:[2]},
    {name:'Home Monday',originZone:'home',vehicle:'car',time:'10:00',days:[1]},
  ];
  const original=structuredClone(journeys);
  const ranked=rankJourneys(journeys,{origin:'home',vehicle:'car',now:sgtTime('2026-12-20','23:00')});
  assert.deepEqual(ranked.map(item=>item.journey.name),['Home Monday','Home Tuesday','Home motorcycle','Other place']);
  assert.deepEqual(journeys,original);
});

test('featured journey needs a private-context match, a near recurrence, and no near tie',()=>{
  const now=sgtTime('2026-12-21','17:00');
  const home={id:'home',originZone:'home',vehicle:'car',time:'18:00',days:[1]};
  const rank=journeys=>rankJourneys(journeys,{origin:'home',vehicle:'car',now});
  assert.equal(upcomingJourney(rank([home,{...home,id:'later',time:'19:00'}]),now,'home'),'home');
  assert.equal(upcomingJourney(rank([home,{...home,id:'tie',time:'18:03'}]),now,'home'),null);
  assert.equal(upcomingJourney(rank([{...home,time:'19:01'}]),now,'home'),null);
  assert.equal(upcomingJourney(rank([{...home,days:[]}]),now,'home'),null);
  assert.equal(upcomingJourney(rank([{...home,originZone:'work'}]),now,'home'),null);
  assert.equal(upcomingJourney(rank([{...home,vehicle:'motorcycle'}]),now,'home'),null);
});
