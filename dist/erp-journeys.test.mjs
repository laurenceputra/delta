import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ERP_SNAPSHOT } from './erp-snapshot.js';
import { describeGantries, estimateInterval, journeyAlternatives, journeyOffsets, observedJourneyTiming, quoteJourney,
  routeJourney, sgtParts, sgtTime } from './erp-journeys.js';

const data=JSON.parse(readFileSync(new URL('./data/roads.json',import.meta.url)));
const catalog=describeGantries(ERP_SNAPSHOT.gantries,data);
const gantry=id=>catalog.find(g=>g.id===id);
const journey={gantries:[51,46],vehicle:'car',mode:'departure',firstSeconds:900,intervals:[60]};
const at=time=>sgtTime('2026-12-17',time);
test('CTE lookup margins shift at either individual crossing, and unknown cannot form a total',()=>{
  const lookup=time=>quoteJourney(ERP_SNAPSHOT,catalog,journey,at(time));
  assert.deepEqual(['17:35','17:39','17:40','17:44','17:45'].map(time=>lookup(time).total),[500,450,400,350,null]);
  assert.deepEqual(lookup('17:35').crossings.map(c=>sgtParts(c.time).time),['17:50:00','17:51:00']);
  assert.equal(quoteJourney(ERP_SNAPSHOT,catalog,journey,sgtTime('2027-01-01','17:35')).total,null);
  const options=journeyAlternatives(ERP_SNAPSHOT,catalog,journey,at('17:35'));
  assert.deepEqual(options.filter(o=>o.time>=at('17:35') && o.time<=at('17:45')).map(o=>[o.time,o.total,o.saving]),
    [[at('17:35'),500,0],[at('17:39'),450,50],[at('17:40'),400,100],
      [at('17:44'),350,150],[at('17:45'),null,null]]);
  assert.deepEqual(journeyOffsets({...journey,mode:'first',intervals:[63]}),[0,63]);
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
  assert.deepEqual(observedJourneyTiming(saved,stats),{offsets:[60,105],source:'Observed median + manual timing'});
  assert.deepEqual(journeyOffsets(saved),[60,180]);
  assert.deepEqual(observedJourneyTiming(saved,[{departure:{median:70}},{departure:{median:135},interval:{median:45}}]),
    {offsets:[70,135],source:'Observed median'});
});
