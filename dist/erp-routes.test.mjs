import test from 'node:test';
import assert from 'node:assert/strict';
import { journeyRoutes, matchJourneyRoute, recordRouteEvidence, resolveJourneyRoute, protectJourneyLearning } from './erp-routes.js';

const route=(routeId,entrance,checkpoints,gantries=[51,46])=>({routeId,entrance,checkpoints,gantries});
const journey={id:'saved',name:'CTE commute',...route('saved:primary','north|upper',['CTE N']),
  alternatives:[route('later','north|other',['CTE N'])]};
const drive=(entrance,checkpoints,ids=[51,46],extra={})=>({
  events:ids.map(id=>({id})),routeEvidence:{entrance,checkpoints,...extra},
});

test('legacy primary is stable and two entrances to the same mainline stay distinct',()=>{
  const legacy={id:'legacy',gantries:[51,46],firstSeconds:90,intervals:[65]};
  assert.equal(journeyRoutes(legacy)[0].routeId,'legacy:primary');
  assert.deepEqual(journeyRoutes(legacy)[0].intervals,[65]);
  assert.equal(matchJourneyRoute(journey,drive('north|other',['CTE N'])).route.routeId,'later');
  assert.equal(matchJourneyRoute(journey,drive('north|upper',['CTE N'])).route.routeId,'saved:primary');
  assert.equal(matchJourneyRoute(journey,drive(null,['CTE N'],[51]),{complete:false}).status,'ambiguous');
  assert.equal(matchJourneyRoute(journey,drive('north|upper',['CTE S'])).status,'ambiguous');
  assert.equal(matchJourneyRoute(journey,drive('north|upper',['CTE N'],[46,51])).status,'unmatched');
  assert.equal(matchJourneyRoute(journey,drive('north|upper',['CTE N'],[51,46],{conflict:true})).status,'ambiguous');
});

test('ordered checkpoints distinguish observed transfers, but a gap or missing evidence does not guess',()=>{
  const branches={id:'branches',...route('main','north|upper',['CTE N','PIE E']),
    alternatives:[route('other','north|upper',['CTE N','KPE N'])]};
  assert.equal(matchJourneyRoute(branches,drive('north|upper',['CTE N'])).status,'ambiguous');
  assert.equal(matchJourneyRoute(branches,drive('north|upper',['CTE N','KPE N'])).route.routeId,'other');
  assert.equal(matchJourneyRoute(branches,drive('north|upper',['KPE N','CTE N'])).status,'ambiguous');
  assert.equal(matchJourneyRoute(branches,drive('north|upper',['CTE N','KPE N'],[51,46],{checkpointGap:true})).status,'ambiguous');
  assert.equal(matchJourneyRoute(branches,{...drive(null,[],[51]),routeAssignment:{journeyId:'branches',routeId:'main'}}).status,'unmatched');
});

test('a confirmed joining ramp distinguishes final link and opposing direction without storing coordinates',()=>{
  const north={id:'osm-way-174552486',ref:'CTE',travelDirection:'N',chainId:'n'};
  const south={id:'south',ref:'CTE',travelDirection:'S',chainId:'s'};
  const tracker={byId:new Map([[north.id,north],[south.id,south]]),lastRampFix:{time:100,match:{distanceM:4}},
    rampTransition:{confidence:'confirmed',classification:'joining',boundary:{},toRoadId:north.id,
      candidatePaths:[{kind:'joining',toRoadId:north.id,linkIds:['last-ramp']}]}};
  const evidence={checkpoints:[]}, progress={};
  assert.equal(recordRouteEvidence(evidence,progress,tracker,{}, {timestamp:100,accuracy:10}),false);
  assert.equal(progress.pendingEntrance.id,north.id+'|last-ramp');
  assert.deepEqual(evidence,{checkpoints:[]});
  const opposing=structuredClone(progress),stale=structuredClone(progress),diverted=structuredClone(progress);
  recordRouteEvidence(evidence,progress,tracker,{status:'tracking',confidence:'high',road:north},{timestamp:70_100,accuracy:10});
  assert.deepEqual(evidence,{entrance:north.id+'|last-ramp',checkpoints:['CTE N']});
  const conflict={checkpoints:[]};
  recordRouteEvidence(conflict,opposing,tracker,{status:'tracking',confidence:'high',road:south},{timestamp:200,accuracy:10});
  assert.deepEqual(conflict,{checkpoints:['CTE S'],conflict:true});
  const expired={checkpoints:[]};
  recordRouteEvidence(expired,stale,tracker,{status:'tracking',confidence:'high',road:north},{timestamp:120_101,accuracy:10});
  assert.equal(expired.entrance,undefined);
  const left={checkpoints:[]};
  recordRouteEvidence(left,diverted,tracker,{status:'local',roadMatchStatus:'identified',road:{kind:'local'}},{timestamp:150,accuracy:10});
  assert.equal(diverted.pendingEntrance,undefined);
  assert.equal(left.conflict,true);

});

test('global resolution keeps one observed drive out of overlapping journey profiles',()=>{
  const first={id:'a',vehicle:'car',gantries:[51,46]};
  const second={id:'b',vehicle:'car',gantries:[51,46],originZone:'home'};
  const observed={...drive(null,[]),vehicle:'car',zoneId:'home'};
  assert.equal(resolveJourneyRoute([first,second],observed).status,'ambiguous');
  assert.equal(resolveJourneyRoute([first,{...second,vehicle:'heavy'}],observed).route.routeId,'a:primary');
  const assigned={...observed,routeAssignment:{journeyId:'b',routeId:'b:primary'}};
  assert.equal(resolveJourneyRoute([first,second],assigned).source,'manual');
});

test('shared checkpoints with missing origin evidence remain ambiguous',()=>{
  const branches={id:'branches',...route('main','','CTE N'.split(',')),
    alternatives:[{...route('home','',['CTE N']),originZone:'home'}]};
  assert.equal(matchJourneyRoute(branches,drive(null,['CTE N'])).status,'ambiguous');
});

test('manual-only duplicates do not make an existing observed route ambiguous',()=>{
  const original={id:'original',vehicle:'car',gantries:[51,46]};
  const duplicate={...original,id:'copy',learningDisabled:true};
  const observed={...drive(null,[]),vehicle:'car'};
  assert.equal(resolveJourneyRoute([original,duplicate],observed).journey.id,'original');
});

test('new or edited overlapping profiles cannot take existing observed matches',()=>{
  const home={id:'original',vehicle:'car',gantries:[51,46],originZone:'home'};
  const work={...home,id:'second',originZone:'work',timingSource:'observed'};
  const independent={...home,id:'new'};
  assert.equal(protectJourneyLearning(independent,[home,work]).learningDisabled,true);
  const rejoined=protectJourneyLearning({...work,originZone:'home'},[home,work]);
  assert.equal(rejoined.learningDisabled,true);
  assert.equal(rejoined.timingSource,'manual');
  const observed={...drive(null,[]),vehicle:'car',zoneId:'home'};
  assert.equal(resolveJourneyRoute([home,rejoined],observed).journey.id,'original');
  const assigned={...observed,routeAssignment:{journeyId:'second',routeId:'second:primary'}};
  assert.equal(resolveJourneyRoute([home,rejoined],assigned).source,'manual');
});
