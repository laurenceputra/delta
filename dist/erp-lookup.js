import { driveHistoryAt } from './erp-recent.js';
import { originZone } from './erp-origins.js';
import { editRouteGantry, observedDriveTimeline } from './erp-timeline.js';
import { createPlaceRoads, createSavedPlaces } from './erp-places.js';
import { ERP_REVIEW_MESSAGE, erpNeedsReview, rateAt, VEHICLE_CLASSES } from './erp.js';
import { departureOptions, leaveNowSelection, planErp, plannerOrigins, plannerPriceStatus, PLANNER_MINUTES, validScenarioOffset } from './erp-planner.js';
import { canAssignJourneyRoute, conflictingJourneyIds, journeyRoutes, protectJourneyLearning, resolveJourneyRoute, routeCandidates, finishedDrive, driveCompletion } from './erp-routes.js';
import { ERP_SNAPSHOT } from './erp-snapshot.js';
import { describeGantries, estimateInterval, journeyAlternatives, journeyOffsets, loadJourneys, observedJourneyTiming, quoteJourney,
  routeJourney, journeySchedule, rankJourneys, upcomingJourney, sgtParts, sgtTime, storeJourneys } from './erp-journeys.js';

const MINUTE = 60_000;
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const DIRECTIONS = { N:'northbound', S:'southbound', E:'eastbound', W:'westbound' };
const VEHICLES = { car:'Passenger car', motorcycle:'Motorcycle', heavy:'Heavy vehicle', veryHeavy:'Very heavy vehicle' };
const amount = cents => cents == null ? 'Unavailable' : '$' + (cents / 100).toFixed(2);
const pad = number => String(number).padStart(2,'0');
const baseTimeLabel = mode => mode==='entry' ? 'Mainline entry time' : mode==='departure' ? 'Departure time' : 'First crossing time';
const briefTime = (time='') => time.endsWith(':00') && time.length===8 ? time.slice(0,5) : time;
const clock = minute => pad(Math.floor(minute / 60)) + ':' + pad(minute % 60);
const timeAt = (date,time) => /^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d{2}:\d{2}$/.test(time) ?
  Date.parse(date + 'T' + time + ':00+08:00') : NaN;
function sgt(now) {
  const iso = new Date(now + 8 * 60 * MINUTE).toISOString();
  return { date:iso.slice(0,10), time:iso.slice(11,16) };
}
function dateLabel(date) {
  const [,month,day] = date.split('-');
  return month && day ? Number(day) + ' ' + MONTHS[Number(month)-1] : 'Select date';
}
function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(text, action, className, focusKey) {
  const node = el('button',text,className);
  node.type = 'button';
  if (focusKey) node.dataset.erpFocus=focusKey;
  node.addEventListener('click',action);
  return node;
}
function field(label, input) {
  const wrapper = el('label',null,'lookup-field');
  wrapper.append(el('span',label),input);
  return wrapper;
}
function input(type, value, change, label) {
  const node = el('input');
  node.type = type;
  node.value = value;
  if (label) node.setAttribute('aria-label',label);
  node.addEventListener('change',() => change(node.value));
  return node;
}
function ratesForDay(gantry, vehicle, date) {
  const start = timeAt(date,'00:00');
  if (!Number.isFinite(start)) return [];
  const bands = [];
  for (let from=0; from<1440; from++) {
    const cents = rateAt(ERP_SNAPSHOT,gantry.rateKey,vehicle,start+from*MINUTE);
    const last = bands.at(-1);
    if (last?.cents === cents) last.to++;
    else bands.push({from,to:from+1,cents});
  }
  return bands;
}
function verifiedTransition(gantry,vehicle,time,band,date,bands) {
  if (!band) return null;
  if (band.cents == null) {
    const next=bands.find(candidate => candidate.from>=band.to && candidate.cents!=null);
    return next ? { time:clock(next.from),date,cents:next.cents } : null;
  }
  const boundary = timeAt(date,'00:00') + band.to * MINUTE;
  if (boundary <= time) return null;
  const after = bands.find(candidate => candidate.from === band.to)?.cents ??
    rateAt(ERP_SNAPSHOT,gantry.rateKey,vehicle,boundary);
  if (after == null || after === band.cents) return null;
  return { time:sgt(boundary).time,date:sgt(boundary).date,cents:after };
}

export function createErpLookup(root, getRoads, recentErp, getRouteData=getRoads, getVehicle=()=>'car', onDestination=()=>{}) {
  let saved = new Set();
  try {
    const stored = JSON.parse(localStorage.getItem('delta-erp-saved'));
    if (Array.isArray(stored)) saved = new Set(stored.filter(Number.isInteger));
  } catch {}
  let screen='list', selected=null, query='', savedOnly=false, nowMode=true, vehicle='car', selection=sgt(Date.now());
  let crossings=new Map(), excluded=new Set(), scheduleKey='';
  let dateInput, timeInput, quoteCard, schedule, compareBody, updateResults, refreshDeparture;
  let catalogSource, catalog=[];
  let listTab='journeys', journeys=loadJourneys(), draft, draftAnchors, draftFromDrive, editorStep, editorSavedOnly=false, editorQuery='';
  const expanded=new Set(), editorExpanded=new Set();
  const returnFocus=new Map();
  const expandedJourneySettings=new Set();
  let timelineParent='routes';
  let recentExpanded=false, routeJourneyId=null, editingRoute=null, planning=null, detailId=null, historyJourneyId=null, quickReview=false, returnFromEditor=null, activeTimelineId=null, activeDriveId=null;

  function entranceOptions() {
    const data=getRouteData();
    const byId=new Map([...(data?.roads ?? []),...(data?.localRoads ?? [])].map(road=>[road.id,road]));
    const entries=new Map();
    for (const path of data?.rampGraph?.paths ?? []) {
      const finalLink=path.linkIds?.at(-1);
      if (path.kind!=='joining' || !finalLink) continue;
      const id=path.toRoadId+'|'+finalLink;
      const road=byId.get(path.toRoadId);
      const label=[road?.ref,DIRECTIONS[road?.travelDirection ?? road?.direction]].filter(Boolean).join(' ');
      if (!entries.has(id)) entries.set(id,{label:label || 'Expressway entrance',sources:new Set()});
      const source=byId.get(path.fromRoadId)?.name || byId.get(finalLink)?.name;
      if (source && source!=='Unnamed road') entries.get(id).sources.add(source);
    }
    const options=[...entries].map(([id,{label,sources}])=>[id,
      sources.size ? [...sources].sort().slice(0,2).join(' / ')+' → '+label : label+' entrance']);
    const duplicates=Map.groupBy(options,([,label])=>label);
    return options.map(([id,label])=>[id,duplicates.get(label).length>1 ?
      label+' · '+id.split('|').at(-1).split('-').at(-1).slice(-6) : label])
      .sort((a,b)=>a[1].localeCompare(b[1]));
  }

  const placesRoot=el('div',null,'saved-places');
  placesRoot.id='savedPlaces';
  const placeRoads=createPlaceRoads(getRouteData);
  const savedPlaces=createSavedPlaces(placesRoot,recentErp,placeRoads);
  let placesParent='list';

  function nameRecordedPlace(drive,endpoint) {
    placesParent=screen;
    open('places');
    savedPlaces.openRecorded(drive,endpoint);
  }
  function recordedPlaceLabel(point,id,zones=recentErp.settings().zones) {
    return zones.find(zone=>zone.id===id)?.name ?? placeRoads.label(point);
  }
  function firstFixPlaceLabel(drive,data) {
    if (data.observedDeparture || drive.origin || drive.zoneId) return null;
    return recordedPlaceLabel(drive.firstFixOrigin,drive.firstFixZoneId) ??
      (drive.firstFixOrigin ? 'Approximate starting area' : null);
  }
  function recordedPlaceButton(drive,endpoint) {
    const center=drive[endpoint];
    const id=drive[endpoint==='origin'?'zoneId':'destinationZoneId'];
    const zones=recentErp.settings().zones;
    const existing=zones.find(zone=>zone.id===id);
    const nearby=zones.find(zone=>zone.id===originZone(zones,center));
    const label=existing ? 'Rename '+existing.name : nearby ?
      'Link '+(endpoint==='origin'?'start':'end')+' to '+nearby.name :
      'Name '+(endpoint==='origin'?'starting place':'ending place');
    return button(label,
      ()=>nameRecordedPlace(drive,endpoint),'lookup-action','name:'+endpoint+':'+drive.id);
  }

  function gantries() {
    const data = getRoads();
    if (data === catalogSource && catalog.length) return catalog;
    catalogSource = data;
    catalog = ERP_SNAPSHOT.reviewStatus==='approved' ? describeGantries(ERP_SNAPSHOT.gantries,data).map(gantry=>{
      const subtitle=[gantry.ref,DIRECTIONS[gantry.travelDirection] || (gantry.ramp?'ramp':'')].filter(Boolean).join(' ');
      return {...gantry,subtitle};
    }) : [];
    return catalog;
  }
  function applyTime(date,time) {
    selection={date,time};
    nowMode=false;
    if (dateInput) dateInput.value=date;
    if (timeInput) timeInput.value=time;
    refresh();
  }
  function timingControls(includeTime) {
    const controls=el('div',null,'lookup-controls');
    dateInput=input('date',selection.date,date => applyTime(date,selection.time));
    const category=el('select');
    for (const id of Object.keys(VEHICLE_CLASSES)) {
      const option=el('option',VEHICLES[id]);
      option.value=id;
      category.append(option);
    }
    category.value=vehicle;
    category.addEventListener('change',() => { vehicle=category.value; refresh(); });
    controls.append(field('Date · SGT',dateInput),field('Vehicle',category));
    if (includeTime) {
      timeInput=input('time',selection.time,time => applyTime(selection.date,time));
      controls.append(field('Crossing time · SGT',timeInput),button('Now',() => {
        nowMode=true;
        refresh();
      },'lookup-now'));
    }
    return controls;
  }
  function filtered() {
    const terms=query.toLowerCase().trim().split(/\s+/);
    return gantries().filter(gantry => (!savedOnly || saved.has(gantry.id)) && terms.every(term =>
      (gantry.location + ' ' + gantry.subtitle).toLowerCase().includes(term)));
  }
  function focusScreen() {
    render();
    root.scrollTop=0;
    root.querySelector('h1')?.focus({preventScroll:true});
  }

  function open(next, gantry=null, returning=false) {
    const opener=document.activeElement;
    if (!returning && next!==screen && root.contains(opener) && opener.dataset.erpFocus)
      returnFocus.set(next,opener.dataset.erpFocus);
    if (next==='timeline' && (screen==='profile' || screen==='routes')) timelineParent=screen;
    if (screen==='places' && next!=='places') savedPlaces.cancel();
    screen=next;
    const destinationScreen=screen==='places'?placesParent:screen;
    onDestination(['history','drive-detail'].includes(destinationScreen)?'history':'erp');
    selected=gantry;
    focusScreen();
  }

  function topLevelScreen() {
    return screen==='list' || (screen==='history' && !historyJourneyId);
  }

  function parentScreen() {
    if (screen==='editor') return returnFromEditor ?? 'list';
    if (screen==='planner') return planning.parent ?? 'list';
    if (screen==='places') return placesParent;
    if (screen==='timeline') return timelineParent;
    if (screen==='drive-detail') return 'history';
    if (screen==='routes' || screen==='history') return 'profile';
    return 'list';
  }

  function editorPreviousStep() {
    return screen==='editor' && (editorStep>(quickReview?2:1) || quickReview && editorStep===1);
  }

  function returnToParent() {
    const key=returnFocus.get(screen);
    returnFocus.delete(screen);
    open(parentScreen(),null,true);
    if (key) [...root.querySelectorAll('[data-erp-focus]')].find(control=>control.dataset.erpFocus===key)?.focus();
  }

  function goBack() {
    if (topLevelScreen()) return false;
    if (editorPreviousStep()) {
      editorStep=quickReview && editorStep===1 ? 3 : editorStep-1;
      focusScreen();
      return true;
    }
    returnToParent();
    return true;
  }

  function drawGroupedGantries(list,gantries,query,expanded,row) {
    const results=[...gantries].sort((a,b)=>a.ref.localeCompare(b.ref) ||
      Number(!!a.ramp)-Number(!!b.ramp) || a.travelDirection.localeCompare(b.travelDirection) ||
      (a.routeMetres??Infinity)-(b.routeMetres??Infinity) || a.location.localeCompare(b.location));
    const sections=[];
    for (const [ref,entries] of Map.groupBy(results,gantry=>gantry.ref || 'Other roads')) {
      const section=el('details');
      section.open=expanded.has(ref) || !!query.trim();
      section.addEventListener('toggle',()=>{
        if (query.trim()) return;
        if (section.open) expanded.add(ref); else expanded.delete(ref);
      });
      section.append(el('summary',ref));
      for (const [direction,group] of Map.groupBy(entries,g=>g.ramp?'Ramps':DIRECTIONS[g.travelDirection] || 'Other approaches')) {
        section.append(el('h3',direction),...group.map(row));
      }
      sections.push(section);
    }
    list.replaceChildren(...sections);
    if (!results.length) list.append(el('p','No gantries match your search.','lookup-empty'));
  }

  function drawList() {
    const list=el('div',null,'lookup-list');
    const search=el('input');
    search.type='search';
    search.value=query;
    search.placeholder='Search gantry, expressway or direction';
    updateResults=()=>drawGroupedGantries(list,filtered(),query,expanded,describedRow);
    search.addEventListener('input',() => {query=search.value;updateResults();});
    const actions=el('div',null,'lookup-actions');
    root.append(timingControls(true),field('Search gantries',search),actions);
    const rebuildActions=()=>{
      actions.replaceChildren();
      if(!saved.size) {savedOnly=false;return;}
      const toggle=button('Saved only',()=>{
        savedOnly=!savedOnly;toggle.setAttribute('aria-pressed',String(savedOnly));updateResults();
      },'lookup-action');
      toggle.setAttribute('aria-pressed',String(savedOnly));
      actions.append(toggle,button('Compare saved gantries',()=>open('compare'),'lookup-action','compare-gantries'));
      const favourites=gantries().filter(gantry=>saved.has(gantry.id) && !gantry.ramp && gantry.chainId &&
        Number.isFinite(gantry.routeMetres));
      for (const entries of Map.groupBy(favourites,gantry=>gantry.chainId).values()) if (entries.length>=2)
        actions.append(button('Create journey from saved gantries · '+entries[0].subtitle,
          ()=>startEditor(null,routeJourney(entries).gantries.map(gantry=>gantry.id),null,null,true),'lookup-action'));
    };
    const redraw=updateResults;
    updateResults=()=>{rebuildActions();redraw();};
    root.append(list);
    updateResults();
  }
  function changeSavedGantry(id) {
    const next=new Set(saved);
    if (next.has(id)) next.delete(id); else next.add(id);
    try {localStorage.setItem('delta-erp-saved',JSON.stringify([...next]));}
    catch {showStorageFailure('Could not save gantry changes on this device.');return false;}
    saved=next;
    return true;
  }

  function showStorageFailure(message) {
    let status=root.querySelector('.lookup-storage-status');
    if (!status) {
      status=el('p',null,'lookup-storage-status journey-timing-help');
      status.setAttribute('role','status');
      root.querySelector('h1').after(status);
    }
    status.textContent=message;
  }

  function drawDetail() {
    const heading=el('div',null,'lookup-subheading');
    heading.append(el('p',selected.subtitle));
    const save=button('',() => {
      if (changeSavedGantry(selected.id)) updateSave();
    },'lookup-star');
    const updateSave=() => {
      save.textContent=saved.has(selected.id)?'★ Saved':'☆ Save';
      save.setAttribute('aria-pressed',String(saved.has(selected.id)));
    };
    updateSave();
    heading.append(save);
    quoteCard=el('section',null,'lookup-quote');
    schedule=el('div',null,'lookup-list lookup-schedule');
    scheduleKey='';
    root.append(heading,timingControls(true),quoteCard,el('h2','Rate schedule'),schedule);
  }
  function updateDetail() {
    const bands=ratesForDay(selected,vehicle,selection.date);
    const time=timeAt(selection.date,selection.time);
    const minute=selection.time.split(':').reduce((a,b)=>Number(a)*60+Number(b),0);
    const band=Number.isFinite(time) && bands.find(item=>item.from<=minute && minute<item.to);
    const price=rateAt(ERP_SNAPSHOT,selected.rateKey,vehicle,time);
    const next=verifiedTransition(selected,vehicle,time,band,selection.date,bands);
    quoteCard.replaceChildren(el('strong',amount(price),'lookup-price'));
    if (band && price != null) quoteCard.append(el('span',clock(band.from)+'–'+clock(band.to)+' SGT'));
    if (erpNeedsReview(ERP_SNAPSHOT,time)) quoteCard.append(el('small',ERP_REVIEW_MESSAGE));
    if (price == null) quoteCard.append(el('span','No verified rate for this crossing time.'));
    if (next) quoteCard.append(el('p',amount(next.cents)+' from '+
      (next.date===selection.date?'':dateLabel(next.date)+' · ')+next.time+' SGT'));
    const key=selection.date+'|'+vehicle;
    if (scheduleKey!==key) {
      scheduleKey=key;
      schedule.replaceChildren(...bands.map(item => {
        const row=button(null,() => applyTime(selection.date,clock(item.from)),'lookup-rate');
        row.dataset.minute=item.from;
        row.append(el('span',clock(item.from)+'–'+clock(item.to)),el('strong',amount(item.cents)));
        return row;
      }));
      if (!bands.length) schedule.append(el('p','Select a date to view rates.','lookup-empty'));
    }
    for (const row of schedule.querySelectorAll('button'))
      row.setAttribute('aria-pressed',String(Boolean(band && Number(row.dataset.minute)===band.from)));
  }
  function drawCompare() {
    compareBody=el('div',null,'lookup-compare');
    root.append(timingControls(false),compareBody);
  }
  function updateCompare() {
    const rows=el('div',null,'lookup-list');
    let total=0, available=true;
    const quotes=[];
    const current=gantries().filter(gantry => saved.has(gantry.id));
    if (!current.length) {
      compareBody.replaceChildren(el('p','Save a gantry to compare rates.'));
      return;
    }
    for (const gantry of current) {
      const time=crossings.get(gantry.id) ?? selection.time;
      if (!crossings.has(gantry.id)) crossings.set(gantry.id,time);
      const timestamp=timeAt(selection.date,time);
      const cents=rateAt(ERP_SNAPSHOT,gantry.rateKey,vehicle,timestamp);
      const included=!excluded.has(gantry.id);
      if (included) {
        quotes.push({gantry,timestamp});
        if (cents == null) available=false;
        else total+=cents;
      }
      const row=el('div',null,'lookup-comparison-row');
      const checkbox=el('input');
      checkbox.type='checkbox';
      checkbox.checked=included;
      checkbox.setAttribute('aria-label','Include '+gantry.location);
      checkbox.addEventListener('change',() => {
        if (checkbox.checked) excluded.delete(gantry.id); else excluded.add(gantry.id);
        refresh();
      });
      const label=el('label',null,'lookup-inclusion');
      label.append(checkbox,el('strong',gantry.location));
      const crossing=input('time',time,value => {crossings.set(gantry.id,value);refresh();},
        'Crossing time for '+gantry.location);
      crossing.disabled=!included;
      const cost=el('strong',included ? amount(cents) : '—');
      row.append(label,crossing,cost);
      rows.append(row);
    }
    const summary=el('div',null,'lookup-total');
    summary.setAttribute('aria-live','polite');
    summary.append(el('strong','Estimated total'),el('strong',amount(available && quotes.length ? total : null),'lookup-total-amount'));
    const focusLabel=document.activeElement?.getAttribute('aria-label');
    compareBody.replaceChildren(rows,summary);
    if (quotes.some(({timestamp})=>erpNeedsReview(ERP_SNAPSHOT,timestamp)))
      compareBody.append(el('small',ERP_REVIEW_MESSAGE));
    const alternatives=otherCrossingTimes(quotes);
    if (alternatives.childElementCount) {
      compareBody.append(el('h2','Other crossing times'),alternatives);
    }
    if (focusLabel) [...rows.querySelectorAll('input')].find(node=>node.getAttribute('aria-label')===focusLabel)?.focus();
  }
  function otherCrossingTimes(quotes) {
    const list=el('div',null,'lookup-list');
    if (quotes.length < 2 || quotes.some(quote=>!Number.isFinite(quote.timestamp))) return list;
    const shifts=new Set();
    for (const {gantry,timestamp} of quotes) {
      const bands=ratesForDay(gantry,vehicle,selection.date);
      const minute=(timestamp-timeAt(selection.date,'00:00'))/MINUTE;
      const band=bands.find(item=>item.from<=minute && minute<item.to);
      const next=verifiedTransition(gantry,vehicle,timestamp,band,selection.date,bands);
      if (next?.date===selection.date) shifts.add(timeAt(next.date,next.time)-timestamp);
    }
    for (const shift of [...shifts].sort((a,b)=>a-b)) {
      const alternative=quotes.map(({gantry,timestamp}) => {
        const {date,time}=sgt(timestamp+shift);
        return {gantry,time,cents:date===selection.date ?
          rateAt(ERP_SNAPSHOT,gantry.rateKey,vehicle,timestamp+shift) : null};
      });
      if (alternative.some(quote=>quote.cents==null)) continue;
      const row=button(null,() => {
        for (const {gantry,time} of alternative) crossings.set(gantry.id,time);
        refresh();
        compareBody.querySelector('input')?.focus();
      },'lookup-result');
      const times=el('span');
      times.append(el('strong',alternative.map(quote=>quote.time).join(' + ')),
        el('small',alternative.map(quote=>amount(quote.cents)).join(' + ')));
      row.append(times,el('strong',amount(alternative.reduce((sum,quote)=>sum+quote.cents,0))));
      list.append(row);
      if (list.childElementCount===2) break;
    }
    return list;
  }
  function selectControl(options,value,onChange) {
    const select=el('select');
    for (const [id,title] of options) {
      const option=el('option',title);
      option.value=id;
      select.append(option);
    }
    select.value=value;
    select.addEventListener('change',()=>onChange(select.value));
    return select;
  }
  function saveStar(gantry) {
    const star=button('',()=>{
      if (!changeSavedGantry(gantry.id)) return;
      if (screen==='list') {
        const wasFocused=document.activeElement===star;
        refresh();
        if (wasFocused) (root.querySelector('[data-star-id="'+gantry.id+'"]') ??
          root.querySelector('input[type="search"]'))?.focus({preventScroll:true});
      } else update();
    },'lookup-star');
    star.dataset.starId=gantry.id;
    const update=()=>{
      const active=saved.has(gantry.id);
      star.textContent=active?'★':'☆';
      star.setAttribute('aria-label',(active?'Unsave gantry ':'Save gantry ')+gantry.location);
      star.setAttribute('aria-pressed',String(active));
    };
    update();
    return star;
  }
  function describedRow(gantry,includeRate=false) {
    const row=el('div',null,'gantry-row');
    const name=el('span');
    name.append(el('strong',gantry.location),el('small',gantry.subtitle));
    const detail=button(null,()=>open('detail',gantry),'lookup-result','gantry:'+gantry.id);
    detail.append(name);
    if (includeRate) {
      const rates=ratesForDay(gantry,vehicle,selection.date);
      const timestamp=timeAt(selection.date,selection.time);
      const minute=(timestamp-timeAt(selection.date,'00:00'))/60_000;
      const band=rates.find(rate=>rate.from<=minute && minute<rate.to);
      const rate=el('span',null,'gantry-row-price');
      rate.append(el('strong',amount(rateAt(ERP_SNAPSHOT,gantry.rateKey,vehicle,timestamp))));
      const next=verifiedTransition(gantry,vehicle,timestamp,band,selection.date,rates);
      if (next) rate.append(el('small',amount(next.cents)+' from '+next.time));
      detail.append(rate);
    }
    row.append(detail,saveStar(gantry));
    return row;
  }
  function routeTimingEvidence(journey, profiles=journeys, targetAt=sgtTime(journeySchedule(journey.time,journey.days,Date.now()).date,journey.time), nearby=[],validation=false) {
    const saved=profiles.find(item=>item.id===journey.id);
    const context=saved && journey.routeId ? {journeys:profiles,routeId:journey.routeId,mode:journey.mode,learnedAfter:saved.learnedAfter,
      timingOptions:{targetAt,nearby,validation,holidays:ERP_SNAPSHOT.holidays}} : null;
    return recentErp.timingEvidence(journey.gantries,journey.vehicle,journey.timingOrigin,Date.now(),context);
  }

  function journeyTiming(journey, profiles=journeys, targetAt) {
    return journey.timingSource==='observed' ? observedJourneyTiming(journey,routeTimingEvidence(journey,profiles,targetAt).stats) :
      {offsets:journeyOffsets(journey),source:'Manual timing'};
  }

  function previewDraftTiming() {
    const original=journeys.find(item=>item.id===draft.id);
    const edit={...draft,id:draft.id ?? 'draft',routeId:draft.routeId ?? (draft.id ?? 'draft')+':primary'};
    const profile=editingRoute?.alternative ? {...original,alternatives:[
      ...(original.alternatives ?? []).filter(item=>item.routeId!==edit.routeId),edit
    ]} : edit;
    const guarded=protectJourneyLearning(profile,journeys);
    const canLearn=recentErp.enabled() && !guarded.learningDisabled;
    const prior=editingRoute?.alternative ? original?.alternatives?.find(route=>route.routeId===edit.routeId) : original;
    const legacy=!!prior && prior.timingSource==null;
    const timingSource=edit.timingSource ?? (legacy?'legacy':
      !original && canLearn && (draftFromDrive && needsTravelTime(edit) || !journeyOffsets(edit).length)?'observed':'manual');
    const evidence=routeTimingEvidence(edit,[...journeys.filter(item=>item.id!==guarded.id),guarded]);
    const timing=canLearn && timingSource==='observed' ? observedJourneyTiming(edit,evidence.stats) :
      {offsets:journeyOffsets(edit),source:'Manual timing'};
    return {timing,timingSource,canLearn,evidence,legacy};
  }

  function needsTravelTime(route) {
    return route.mode!=='first' || route.gantries.length>1;
  }

  const estimatedMinutes=seconds=>seconds>0 && seconds<30 ? '<1 min' : Math.round(seconds/60)+' min';

  function routeDuration(route,seconds) {
    if (!needsTravelTime(route)) return 'One ERP crossing';
    return Number.isFinite(seconds) ? estimatedMinutes(seconds)+' to last ERP' : 'Travel time needed';
  }

  const weightedTiming=timing=>timing.source==='Weighted timing' || timing.source==='Weighted and saved timing';

  function timingSourceLabel(route,timing) {
    if (!needsTravelTime(route)) return 'Price uses the first crossing time directly.';
    if (!timing.offsets.length) return 'Travel time needed';
    const source={
      'Weighted timing':'Typical travel times from drives',
      'Weighted and saved timing':'Typical and saved travel times',
    }[timing.source] ?? 'Saved travel times';
    return timing.broader ? source+' · broader days' : source;
  }

  function drawLearning(route,evidence,validate=null) {
    const details=el('details',null,'journey-learning');
    const {matched,partial,eligible,originFiltered,split,stats,sinceReset}=evidence;
    details.append(el('summary','Learning progress · '+matched+' matched '+(matched===1?'drive':'drives')+(sinceReset?' since reset':'')));
    if (route.timingSource==='manual')
      details.append(el('p','This route uses saved times. You can choose Learn from drives in its timing settings.'));
    details.append(el('p','Each travel time needs three usable observations. A matched drive may be missing a timing point.'));
    if (partial) details.append(el('p','Incomplete drives can contribute only verified intervals between gantries on this route.'));
    if (split) details.append(el('p',eligible ?
      'Drives from different starting places or times are kept separate.' :
      'No single group can be used. Choose a starting place if drives from different places matched.'));
    if (originFiltered) details.append(el('p','Some matches lack the selected starting place. Select that place before future drives.'));
    const list=el('ul',null,'journey-learning-list');
    const basis=route.mode==='entry'?'confirmed mainline entry':'observed departure';
    const sampleLine=(label,reading)=>{
      const count=reading?.usable ?? reading?.count ?? 0;
      const progress=count<3 ? count+' of 3 usable drives' : count+' usable drives · ready';
      return el('small',label+' · '+progress);
    };
    route.gantries.forEach((id,index)=>{
      if (!index && route.mode==='first') return;
      const item=el('li');
      item.append(el('strong',findJourneyGantry(id).location));
      if (route.mode!=='first') item.append(sampleLine('From '+basis,stats[index]?.[route.mode]));
      if (index) item.append(sampleLine('From previous gantry',stats[index]?.interval));
      list.append(item);
    });
    details.append(list);
    if (route.mode==='departure' && (stats[0]?.departure?.usable ?? stats[0]?.departure?.count ?? 0)<3)
      details.append(el('p','Start Live before leaving so departure can be observed. A first crossing time only needs observations between gantries.'));
    if (route.mode==='entry' && (stats[0]?.entry?.usable ?? stats[0]?.entry?.count ?? 0)<3)
      details.append(el('p','A mapped entrance estimate does not count as an observed mainline entry.'));
    if (validate && route.timingSource!=='manual') details.addEventListener('toggle',()=>{
      if (!details.open) return;
      const result=validate();
      if (!result) return;
      const anchor=route.mode==='departure'?'departure':route.mode==='entry'?'mainline entry':'first crossing';
      const typical=result.typicalError<30 ? 'under 1 min' : estimatedMinutes(result.typicalError);
      details.append(el('p','Past timing check · '+result.count+' completed drives · typically '+typical+
        ' off from '+anchor+' to last ERP.','journey-validation'));
    },{once:true});
    return details;
  }

  const plannerRate=cents=>cents===0?'Free':amount(cents);
  const minuteAt=at=>Math.round(at/MINUTE)*MINUTE;
  const priceReasons={outside:'Outside bundled dates',unconfirmed:'Rate not confirmed',
    timing:'Travel time needed',incompatible:'Different starting point'};

  function plannerSelection(journey,route,schedule=journeySchedule(route.time || journey.time,route.days ?? journey.days,Date.now())) {
    return {...schedule,origin:route.originZone || route.timingOrigin || '',vehicle:route.vehicle,mode:route.mode ?? 'departure',
      routeId:route.routeId,anchorRouteId:route.routeId};
  }

  function departureSelection(journey,now=Date.now(),overrides={}) {
    const settings=recentErp.settings();
    const selected=settings.selected==='auto' ? recentErp.activeRouteEvidence()?.zoneId : settings.selected;
    const place=settings.origins && settings.zones.some(zone=>zone.id===selected) ? selected : '';
    return {...sgtParts(now),...leaveNowSelection({journey,journeys,
      drives:recentErp.planningHistory(now),vehicle:overrides.vehicle ?? getVehicle(),chosenOrigin:overrides.origin,
      place,zones:settings.zones,
      now,retentionDays:settings.retention,holidays:ERP_SNAPSHOT.holidays}),rolling:true};
  }

  function timingConfidence(plan) {
    const {scope,confidence}=plan.baseline;
    const basis=scope==='broad' ? 'Broad reference from different times' :
      scope==='mixed' ? 'Similar times across day types' :
      scope==='nearby' ? 'Within 2 hours on similar days' : 'Weighted toward similar times and days';
    return plan.count+' drives · '+basis+' · '+(confidence==='high'?'High':confidence==='moderate'?'Moderate':'Low')+' confidence';
  }

  const priceRange=price=>price.min===price.max ? plannerRate(price.min) :
    plannerRate(price.min)+'–'+plannerRate(price.max);

  function journeyDateLabel(choices) {
    const at=sgtTime(choices.date,choices.time);
    if (!Number.isFinite(at)) return dateLabel(choices.date);
    const day=weekdays[new Date(at+8*60*MINUTE).getUTCDay()];
    return day+' '+dateLabel(choices.date)+', '+choices.date.slice(0,4);
  }

  function journeyBasis(choices) {
    const basis=choices.mode==='departure'?'departure':choices.mode==='entry'?'mainline entry':'first crossing';
    return (choices.scheduled?'Next ':'Saved ')+basis+' · '+journeyDateLabel(choices)+' · '+briefTime(choices.time)+' SGT';
  }

  function destinationLabel(estimate,start,zones,lastErpSeconds,includeCount=true,compact=false) {
    if (!estimate || Number.isFinite(lastErpSeconds) && estimate.estimate<lastErpSeconds) return null;
    const destination=recordedPlaceLabel(estimate.destination,estimate.destinationZoneId,zones);
    const arrival=sgtParts(minuteAt(start+estimate.estimate*1000));
    const date=arrival.date===sgtParts(start).date?'':dateLabel(arrival.date)+' · ';
    const label=destination ? /^Near /i.test(destination) ? 'arrival near '+destination.slice(5) : 'arrival at '+destination :
      'arrival at same approximate destination';
    return 'Est. '+label+' · '+date+arrival.time.slice(0,5)+' SGT · '+estimatedMinutes(estimate.estimate)+(compact?'':' from departure')+
      (includeCount?' · '+estimate.count+' drives':'')+(estimate.sameDay?'':' · broader days');
  }

  function evaluatePlan(journey,choices,start,summaryRouteId=null) {
    const settings=recentErp.settings();
    const learned=new Map(), nearbyLearned=new Map(), routesWithPartialEvidence=new Set();
    const nearby=summaryRouteId ? [] : PLANNER_MINUTES.filter(minutes=>minutes).map(minutes=>start+minutes*MINUTE);
    for (const route of journeyRoutes(journey)) {
      if (choices.rolling || summaryRouteId && route.routeId!==summaryRouteId || route.timingSource!=='observed' ||
          route.vehicle!==choices.vehicle || route.mode!==choices.mode || choices.temporaryOffsets?.has(route.routeId) ||
          (route.originZone || route.timingOrigin || '')!==choices.origin) continue;
      const evidence=routeTimingEvidence(route,journeys,start,nearby);
      if (evidence.matched || evidence.partial) routesWithPartialEvidence.add(route.routeId);
      const reading=observedJourneyTiming(route,evidence.stats);
      if (reading.offsets.length && weightedTiming(reading)) learned.set(route.routeId,reading);
      const readings=new Map();
      for (const [time,stats] of evidence.nearby ?? []) {
        const result=observedJourneyTiming(route,stats);
        if (result.offsets.length && weightedTiming(result)) readings.set(time,result);
      }
      if (readings.size) nearbyLearned.set(route.routeId,readings);
    }

    const plans=planErp({snapshot:ERP_SNAPSHOT,catalog:gantries(),journey,journeys,
      drives:recentErp.planningHistory(),...choices,start,summaryRouteId,asOf:Date.now(),retentionDays:settings.retention,
      learnedOffsets:new Map([...learned].map(([id,reading])=>[id,reading.offsets])),
      nearbyLearned,routesWithPartialEvidence});
    return {plans,learned,nearbyLearned};
  }

  function planPrice(plan,choices,start,reading,observed=plan.baseline,schedule=plan.manual) {
    const temporary=choices.temporaryOffsets?.has(plan.route.routeId);
    const direct=!needsTravelTime({...plan.route,mode:choices.mode});
    const learned=reading && schedule ? timingSourceLabel(plan.route,reading) : null;
    const typical=plan.route.timingSource!=='manual' && !temporary && !direct && observed?.count>=3;
    const total=typical ? observed.price?.estimate : schedule?.total;
    const crossings=typical ? observed.incompleteCrossings : schedule?.crossings ?? [];
    const status=plannerPriceStatus(ERP_SNAPSHOT,crossings,start,typical || crossings.length?'ready':plan.timingStatus);
    const lastSeconds=typical ? plan.gantryTimes.at(-1)?.max : null;
    const lastCrossing=typical ? start+(lastSeconds ?? 0)*1000 : schedule?.crossings.at(-1)?.time ?? start;
    return {temporary,direct,typical,total,crossings,status,learned,
      needsRateReview:total!=null && erpNeedsReview(ERP_SNAPSHOT,lastCrossing),
      text:total==null?priceReasons[status]:plannerRate(total),
      source:temporary?'Temporary crossing times':direct?'Rate at first crossing':
        typical?'Typical travel times':learned ?? 'Saved travel times'};

  }

  function journeySummary(journey,schedule) {
    const primary=journeyRoutes(journey)[0];
    const choices=plannerSelection(journey,primary,schedule);
    const start=sgtTime(choices.date,choices.time);
    const {plans,learned}=evaluatePlan(journey,choices,start,primary.routeId);
    const plan=plans[0];
    const price=plan?planPrice(plan,choices,start,learned.get(primary.routeId)):{text:'Choose a valid Singapore time'};
    const seconds=price.typical ? plan.gantryTimes.at(-1)?.estimate : plan?.offsets.at(-1);
    const count=plan?.count ?? 0;
    const routeMatches=count ? 0 : routeTimingEvidence(primary,journeys,start).matched;
    const zones=recentErp.settings().zones;
    const distinctCount=plan?.count!==plan?.destinationTiming?.count;
    return {primary,price,count,routeMatches,seconds,choices,
      destination:destinationLabel(plan?.destinationTiming,start,zones,seconds,distinctCount)};
  }

  function departureLearning(count=0) {
    const settings=recentErp.settings();
    if (!recentErp.enabled()) return null;
    const block=el('div',null,'journey-departure-learning');
    if (!settings.origins || settings.selected==='none') {
      block.append(el('small','Learn departure times from starts within 1 km of each other, allowing for GPS uncertainty. Locations stay on this device.'),
        button(settings.origins?'Use automatic starting areas':settings.originsConfigured?
          'Resume starting area collection':'Allow approximate starting areas',()=>{
          const changes=settings.origins?{selected:'auto'}:{origins:true};
          if (!recentErp.configure(changes)) showStorageFailure('Could not save this preference.');
          else {
            const heading=root.querySelector('h1');
            const status=el('p','Starting area collection is on.','journey-timing-help');
            status.setAttribute('role','status');
            heading?.after(status);
            heading?.focus();
          }
        },'lookup-action'));
    } else if (count>0 && count<3) {
      block.append(el('small',count+'/3 usable drives for personalised departure estimates'),
        el('small','Start a live drive while parked before leaving from the same starting area.'));
    }
    return block.childElementCount ? block : null;
  }

  function drawLeaveNow(journey,now,showOptIn) {
    const choices=departureSelection(journey,now);
    const start=sgtTime(choices.date,choices.time);
    const route=choices.needsOrigin ? null : journeyRoutes(journey).find(item=>item.routeId===choices.routeId);
    const plan=route && evaluatePlan(journey,choices,start,route.routeId).plans[0];
    const current=plan && planPrice(plan,choices,start);
    const seconds=current?.typical ? plan.gantryTimes.at(-1)?.estimate : plan?.offsets.at(-1);
    const canChoose=!choices.needsOrigin && !route && journeyRoutes(journey).some(candidate=>{
      const alternative=evaluatePlan(journey,choices,start,candidate.routeId).plans[0];
      return alternative?.offsets.length || alternative?.count>=3 && candidate.timingSource!=='manual';
    });
    const learning=journeyRoutes(journey).some(item=>item.timingSource!=='manual') &&
      (choices.progress>0 || showOptIn) && choices.progress<3 ? departureLearning(choices.progress) : null;
    if (!Number.isFinite(seconds) && !canChoose && !choices.needsOrigin) return learning;
    const block=el('section',null,'journey-now');
    const heading=el('div',null,'journey-title-row');
    heading.append(button('Leave now',()=>openPlanner(journey,route,departureSelection(journey)),
      'lookup-action journey-plan-action','leave-now:'+journey.id));
    if (Number.isFinite(seconds)) {
      const total=el('strong',current.text,'journey-now-price');
      total.toggleAttribute('data-known',current.total!=null);
      heading.append(total);
    }
    block.append(heading);
    if (!Number.isFinite(seconds)) {
      block.append(el('small',choices.needsOrigin ? 'Choose a starting area to see departure estimates.' :
        'Choose a route to see departure estimates.'));
      if (learning) block.append(learning);
      return block;
    }
    const settings=recentErp.settings();
    const group=choices.origin.startsWith('approx:') && plannerOrigins(journey,journeys,recentErp.planningHistory(),choices.vehicle)
      .find(item=>item.id===choices.origin);
    const place=recordedPlaceLabel(group?.drives?.[0]?.origin,choices.origin,settings.zones) ??
      (group ? 'Approximate starting area' : '');
    const firstSeconds=current.typical ? plan.gantryTimes[0]?.estimate : plan.offsets[0];
    const clockAt=duration=>{
      const local=sgtParts(minuteAt(start+duration*1000));
      return (local.date===choices.date?'':dateLabel(local.date)+' · ')+briefTime(local.time)+' SGT';
    };
    const arrival=destinationLabel(plan.destinationTiming,start,settings.zones,seconds,false,true);
    if (arrival) block.append(el('small',arrival,'journey-destination'));
    if (Number.isFinite(firstSeconds)) block.append(el('small','First ERP · '+clockAt(firstSeconds)),
      el('small',findJourneyGantry(route.gantries[0]).location));
    if (!arrival && seconds!==firstSeconds) block.append(el('small','Last ERP · '+clockAt(seconds)));
    if (choices.predicted) block.append(el('small','Likely route · '+route.routeName));
    if (current.typical && plan.baseline.scope==='broad') block.append(el('small','Broad timing reference'));
    else if (current.typical && plan.baseline.confidence==='low') block.append(el('small','Low confidence'));
    const saving=(current.typical || route.timingSource==='manual') && departureOptions(plan,current.typical).at(-1);
    if (saving) block.append(el('small','Est. '+amount(saving.savings?.estimate ?? saving.saving)+
      ' less at '+briefTime(sgtParts(saving.time).time)+' SGT'));
    if (current.needsRateReview) block.append(el('small',ERP_REVIEW_MESSAGE));
    if (place) block.append(el('small',place));
    if (learning) block.append(learning);
    return block;
  }

  function drawMyJourneys() {
    const home=el('div',null,'journeys-home');
    const actions=el('div',null,'lookup-actions journey-home-actions');
    actions.append(button('Create journey',()=>startEditor(null,[],null,null,true),'lookup-action','create-journey'),
      button('Saved places',()=>{placesParent='list';open('places');},'lookup-action','saved-places'));
    root.append(home);
    updateResults=()=>{
      home.replaceChildren();
      const suggestions=recentErp.suggestions(journeys);
      if (!journeys.length && suggestions.length) drawRecent(home,suggestions);
      const settings=recentErp.settings();
      const placeId=settings.selected==='auto' ? recentErp.activeRouteEvidence()?.zoneId : settings.selected;
      const place=settings.origins ? settings.zones.find(zone=>zone.id===placeId) : null;
      const rankingVehicle=getVehicle();
      const now=Date.now();
      const ranked=rankJourneys(journeys,{now,origin:place?.id,vehicle:rankingVehicle});
      const featured=upcomingJourney(ranked,now,place?.id);
      if (place && journeys.length>1) home.append(el('small',place.name+' · '+VEHICLES[rankingVehicle],'journey-rate-date'));
      if (!journeys.length) {
        home.append(actions);
        const firstRun=el('section',null,'journey-card journey-first-run');
        firstRun.append(el('h2','Check ERP rates'),
          el('p','Look up a gantry by road, date and time. No GPS needed.'),
          button('Look up gantry rates',()=>{listTab='gantries';open('list');},'primary-button journey-primary'),
          el('p',recentErp.enabled()
            ? 'After a live drive records a gantry crossing, come back here or open History to save the route as a journey.'
            : 'Turn on local ERP crossing history in Settings to save journeys from future live drives.'));
        if (!suggestions.length) {
          const optIn=departureLearning();
          if (optIn) firstRun.append(optIn);
        }
        home.append(firstRun);
      }
      const ordered=featured ? [...ranked.filter(item=>item.journey.id===featured),...ranked.filter(item=>item.journey.id!==featured)] : ranked;
      const optInJourney=!suggestions.length && ordered.find(({journey})=>
        journeyRoutes(journey).some(route=>route.timingSource!=='manual'))?.journey.id;
      for (const [index,{journey,schedule}] of ordered.entries()) {
        const highlighted=journey.id===featured;
        if (index===1 && featured) home.append(el('h2','Other saved journeys','journey-section-heading'));
        const {primary,price,choices}=journeySummary(journey,schedule);
        const card=el('article',null,'journey-card journey-summary-card');
        card.toggleAttribute('data-upcoming',highlighted);
        if (highlighted) card.append(el('small','Upcoming journey','journey-upcoming'));
        const detail=button(null,()=>{detailId=journey.id;open('profile');},'journey-detail-link','journey:'+journey.id);
        detail.append(el('strong',journey.name),el('span','›','journey-chevron'));
        card.append(detail);
        const departure=drawLeaveNow(journey,now,journey.id===optInJourney);
        if (departure) card.append(departure);
        const scheduleBlock=el('section',null,'journey-saved-schedule');
        const plan=button('Saved schedule',()=>openPlanner(journey,primary,choices),
          'lookup-action journey-plan-action','plan:'+journey.id);
        const amountLabel=el('strong',price.text,'journey-price');
        amountLabel.toggleAttribute('data-known',price.total!=null);
        const scheduleRow=el('div',null,'journey-title-row');
        scheduleRow.append(plan,amountLabel);
        scheduleBlock.append(scheduleRow,el('small',journeyBasis(choices),'journey-when'));
        if (price.needsRateReview) scheduleBlock.append(el('small',ERP_REVIEW_MESSAGE));
        card.append(scheduleBlock);
        home.append(card);
        if (!index) home.append(actions);
      }
      if (journeys.length && suggestions.length) drawRecent(home,suggestions);
    };
  }

  function updateProfile(journey, changes) {
    const next=journeys.map(item=>item.id===journey.id?protectJourneyLearning({...item,...changes},journeys):item);
    if (!storeJourneys(next)) return false;
    journeys=next;return true;
  }

  function canEnableJourneyLearning(journey) {
    if (!journey.learningDisabled) return true;
    return conflictingJourneyIds(journey,journeys).length===0;
  }

  function drawProfile() {
    const journey=journeys.find(item=>item.id===detailId);
    if (!journey) return;
    const {primary,price,count,routeMatches,seconds,choices,destination}=journeySummary(journey);
    const lead=el('section',null,'journey-profile-lead');
    const buttons=el('div',null,'lookup-actions journey-manage');
    buttons.append(button('Edit',()=>startEditor(journey),'lookup-action','edit-journey'),
      button('Manage routes',()=>{routeJourneyId=journey.id;open('routes');},'lookup-action','manage-routes'),
      button('Journey history',()=>{historyJourneyId=journey.id;open('history');},'lookup-action','journey-history'));
    lead.append(el('strong',price.text),el('small',journeyBasis(choices),'journey-when'));
    if (price.needsRateReview) lead.append(el('small',ERP_REVIEW_MESSAGE));
    if (price.total!=null && !price.direct) lead.append(el('small',price.source,'journey-price-source'));
    if (destination) lead.append(el('small',destination,'journey-destination'));
    const routes=journeyRoutes(journey);
    lead.append(el('small',[routeDuration(primary,seconds),routes.length>1?routes.length+' routes':'',
      count?count+' matching '+(count===1?'drive':'drives'):routeMatches ? routeMatches+' route '+(routeMatches===1?'match':'matches'):'']
      .filter(Boolean).join(' · ')),button('Plan',()=>openPlanner(journey,primary),'lookup-action journey-plan-action','plan:'+journey.id));
    root.append(lead,buttons);
    if (recentErp.enabled() && !journey.learningDisabled && needsTravelTime(primary))
      root.append(drawLearning(primary,routeTimingEvidence(primary),
        ()=>routeTimingEvidence(primary,journeys,undefined,[],true).validation));
    const zones=recentErp.settings().zones;
    const origins=[['','No starting place'],...zones.map(zone=>[zone.id,zone.name])];
    const startingPlace=journey.originZone || journey.timingOrigin || '';
    const needsRelink=!!startingPlace && !origins.some(([id])=>id===startingPlace);
    if (needsRelink) origins.push([startingPlace,'Starting place removed']);
    const preferences=el('details',null,'journey-profile-settings');
    preferences.open=needsRelink || expandedJourneySettings.has(journey.id);
    const rememberPreferences=()=>{
      if (preferences.open) expandedJourneySettings.add(journey.id);
      else expandedJourneySettings.delete(journey.id);
    };
    preferences.addEventListener('toggle',()=>{
      if (preferences.isConnected) rememberPreferences();
    });
    preferences.append(el('summary','Journey settings'));
    const fields=el('div',null,'journey-profile-fields');
    preferences.append(fields);
    const status=el('p');status.setAttribute('role','status');
    const update=(values,errorTarget=status)=>{
      if(updateProfile(journey,values)) {
        const current=[...fields.querySelectorAll('button, input, select')].indexOf(document.activeElement);
        rememberPreferences();
        render();
        if (errorTarget!==status) {
          const disclosure=root.querySelector('.journey-overflow');
          disclosure.open=true;
          disclosure.querySelector('summary').focus();
        } else root.querySelectorAll('.journey-profile-fields :is(button, input, select)')[current]?.focus();
      }
      else errorTarget.textContent='This device could not save the journey.';
    };
    const time=input('time',journey.time,value=>{if(value) update({time:value});});
    time.step=1;
    const placeControl=selectControl(origins,startingPlace,originZone=>update({originZone,timingOrigin:originZone}));
    fields.append(field('Starting place',placeControl));
    if (needsRelink) fields.append(el('p','This journey kept its travel times. Choose another starting place to match future drives.','journey-timing-help'));
    fields.append(field(baseTimeLabel(journey.mode),time),
      field('Vehicle',selectControl(Object.entries(VEHICLES),journey.vehicle,vehicle=>update({vehicle}))));
    if (needsTravelTime(primary)) fields.append(field('Comparison timing',selectControl([
        ['manual','Saved travel times'],['observed','Learn from drives'],
        ...(!journey.timingSource?[['legacy','Use matching drives when available']]:[])
      ],journey.timingSource ?? 'legacy',timingSource=>{
          if (timingSource==='legacy') return;
          if(timingSource==='observed' && !canEnableJourneyLearning(journey)) {
            fields.querySelectorAll('select')[2].value='manual';
            status.textContent='Use a distinct route before enabling automatic timing.';
          } else update({timingSource,learningDisabled:timingSource==='observed'?false:journey.learningDisabled});
        })));
    const days=el('div',null,'journey-days');
    weekdays.forEach((label,day)=>{
      const selectedDays=journey.days ?? [];
      const item=button(label,()=>update({days:selectedDays.includes(day)?selectedDays.filter(value=>value!==day):
        [...selectedDays,day].sort()}),'lookup-action');
      item.setAttribute('aria-pressed',String(selectedDays.includes(day)));
      days.append(item);
    });
    fields.append(el('h3','Repeat days'),days,status);
    const routeLinks=el('section',null,'journey-route-links');
    routeLinks.append(el('h2','Route timelines'));
    for(const route of routes) {
      routeLinks.append(button('View '+route.routeName+' timeline',()=>{
        routeJourneyId=journey.id;activeTimelineId=route.routeId;open('timeline');
      },'lookup-action','timeline:'+route.routeId));
    }
    root.append(routeLinks,preferences);
    const more=el('details',null,'journey-overflow');
    more.append(el('summary','More journey actions'));
    const actionStatus=el('p');actionStatus.setAttribute('role','status');
    const name=input('text',journey.name,()=>{});name.maxLength=64;
    more.append(field('Journey name',name),button('Rename journey',()=>{
      if (!name.value.trim()) {name.focus();return;}
      update({name:name.value.trim()},actionStatus);
    },'lookup-action'),button('Duplicate journey',()=>{
      const id=crypto.randomUUID();
      const copy={...structuredClone(journey),id,routeId:id+':primary',name:journey.name.slice(0,59)+' copy',
        timingSource:'manual',learningDisabled:true,
        alternatives:journey.alternatives?.map(route=>({...structuredClone(route),routeId:crypto.randomUUID(),timingSource:'manual'}))};
      const next=[...journeys,copy];
      if (storeJourneys(next)) {journeys=next;detailId=id;open('profile');}
      else actionStatus.textContent='Could not duplicate this journey on this device.';
    },'lookup-action'),button('Reset learned timings',()=>{
      if(window.confirm('Reset learned timing for this journey? Manual timings and drive history will be kept.'))
        update({learnedAfter:Date.now()},actionStatus);
    },'lookup-action'),button('Delete journey',()=>{
      if (!window.confirm('Delete this journey and its routes? Drive history will be kept.')) return;
      const next=journeys.filter(item=>item.id!==journey.id);
      if(storeJourneys(next)) {journeys=next;open('list');}
      else actionStatus.textContent='Could not delete this journey on this device.';
    },'lookup-action journey-delete'),actionStatus);
    root.append(more);
  }

  const weekdays=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  function startEditor(journey=null, ids=[], timing=null, route=null, quick=false) {
    quickReview=quick;
    draftFromDrive=!!timing;
    returnFromEditor=screen;
    editingRoute=route;
    draft=journey ? structuredClone(journey) : {
      id:null,name:'',vehicle,mode:'departure',time:selection.time,days:[],
      gantries:[],firstSeconds:null,intervals:[],
    };
    if (route?.alternative) draft={...draft,...structuredClone(route.value),alternatives:undefined};
    draft.days ??= [];
    editorStep=quick ? ids.length ? 3 : 2 : 1;
    editorSavedOnly=false;
    editorExpanded.clear();
    editorQuery='';
    if (!journey) setDraftGantries(ids,!timing);
    if (timing) Object.assign(draft,timing);
    draftAnchors={[draft.mode]:{time:draft.time,seconds:draft.firstSeconds}};
    if (timing?.mode==='departure' && Number.isFinite(timing.firstSeconds)) {
      const first=sgtTime(selection.date,timing.time)+timing.firstSeconds*1000;
      if (Number.isFinite(first)) draftAnchors.first={time:sgtParts(first).time,seconds:null};
    }
    open('editor');
  }
  function findJourneyGantry(id) {
    return gantries().find(gantry=>gantry.id===id) ?? {
      id,location:'Unavailable gantry '+id,subtitle:'',missing:true,
    };
  }
  function setDraftGantries(ids, reorder=true) {
    const entries=ids.map(findJourneyGantry);
    const oldIntervals=new Map(draft.gantries.slice(1).map((id,index)=>
      [draft.gantries[index]+':'+id,draft.intervals[index]]));
    const sorted=reorder ? routeJourney(entries).gantries : entries;
    const previousFirst=draft.gantries[0];
    draft.gantries=sorted.map(g=>g.id);
    if (previousFirst!=null && previousFirst!==draft.gantries[0]) {
      draft.firstSeconds=null;
      draftAnchors={[draft.mode]:{time:draft.time,seconds:null}};
    }
    draft.intervals=sorted.slice(1).map((g,index)=>
      oldIntervals.get(sorted[index].id+':'+g.id) ?? estimateInterval(sorted[index],g));
  }
  function editorProgress(title) {
    if (quickReview) return;
    root.append(el('p','Step '+editorStep+' of 3','journey-step'));
    const progress=el('progress');
    progress.max=3;
    progress.value=editorStep;
    progress.setAttribute('aria-label','Journey editor progress');
    root.append(progress,el('h2',title));
  }
  function changeDraftAnchor(mode) {
    draftAnchors[draft.mode]={time:draft.time,seconds:draft.firstSeconds};
    draft.mode=mode;
    draft.time=draftAnchors[mode]?.time ?? draft.time;
    draft.firstSeconds=draftAnchors[mode]?.seconds ?? null;
  }

  function drawEditor() {
    if (editorStep===1) {
      editorProgress('Journey details');
      const name=input('text',editingRoute ? draft.routeName : draft.name,value=>{if(editingRoute) draft.routeName=value.trim();else draft.name=value.trim();});
      name.maxLength=64;
      const controls=el('div',null,'journey-fields');
      controls.append(field(editingRoute?'Route name':'Journey name',name),field('Vehicle',selectControl(Object.entries(VEHICLES),draft.vehicle,value=>{draft.vehicle=value;})),
        field('Time is based on',selectControl([['departure','Departure'],['entry','Confirmed mainline entry'],['first','First gantry crossing']],draft.mode,changeDraftAnchor)));
      if (editingRoute) {
        const settings=recentErp.settings();
        const zones=[['','Any starting zone'],...settings.zones.map(zone=>[zone.id,zone.name])];
        if (draft.originZone && !settings.zones.some(zone=>zone.id===draft.originZone)) zones.push([draft.originZone,'Deleted starting zone']);
        const entrances=entranceOptions();
        if (draft.entrance && !entrances.some(([id])=>id===draft.entrance)) entrances.push([draft.entrance,'Unavailable entrance']);
        const latest=recentErp.planningHistory().filter(drive=>drive.routeEvidence?.checkpoints?.length || drive.routeEvidence?.entrance);
        controls.append(
          field('Starting zone',selectControl(zones,draft.originZone ?? '',value=>{draft.originZone=value;})),
          field('Confirmed entrance',selectControl([['','Any entrance'],...entrances],draft.entrance ?? '',value=>{draft.entrance=value;})),
          field('Road checkpoints in order',input('text',(draft.checkpoints ?? []).join(', '),value=>{
            draft.checkpoints=value.split(',').map(item=>item.trim().toUpperCase()).filter(Boolean).slice(0,24);
          })),
          el('small','Use a road reference and direction such as CTE N. Separate checkpoints with commas.'));
        if (latest.length) controls.append(field('Copy route evidence from a drive',selectControl([
          ['','Choose a drive'],...latest.map(drive=>[drive.id,sgtParts(drive.events[0].time).date+' '+sgtParts(drive.events[0].time).time])
        ],'',value=>{
          const observed=latest.find(drive=>drive.id===value);
          if (!observed) return;
          draft.originZone=observed.zoneId ?? '';
          draft.entrance=observed.routeEvidence.entrance ?? '';
          draft.checkpoints=[...observed.routeEvidence.checkpoints];
          render();
        })));
      }
      const repeat=el('div',null,'journey-days');
      weekdays.forEach((day,index)=>{
        const choice=button(day,()=>{
          draft.days=draft.days.includes(index)?draft.days.filter(value=>value!==index):[...draft.days,index].sort();
          choice.setAttribute('aria-pressed',String(draft.days.includes(index)));
        },'lookup-action');
        choice.setAttribute('aria-pressed',String(draft.days.includes(index)));
        repeat.append(choice);
      });
      const message=el('p');
      message.setAttribute('role','status');
      root.append(controls,el('h3','Repeat days'),repeat,message,button('Continue',()=>{
        if (editingRoute) draft.routeName=name.value.trim(); else draft.name=name.value.trim();
        if (!(editingRoute ? draft.routeName : draft.name)) { message.textContent='Enter a journey name.';name.focus();return; }
        editorStep=quickReview && draft.gantries.length?3:2;focusScreen();
      },'primary-button journey-primary'));
      if (draft.id && !editingRoute) root.append(button('Delete journey',()=>{
        if (!window.confirm('Delete this saved journey?')) return;
        if (storeJourneys(journeys.filter(journey=>journey.id!==draft.id))) {
          journeys=journeys.filter(journey=>journey.id!==draft.id);
          open('list');
        } else message.textContent='This device could not delete the journey.';
      },'lookup-action'));
      return;
    }
    if (editorStep===2) {
      editorProgress('Choose gantries');
      const search=el('input');
      search.type='search';
      search.value=editorQuery;
      const selectedList=el('div',null,'journey-fields');
      const choices=el('div',null,'lookup-list');
      const message=el('p');
      message.setAttribute('role','status');
      const next=button('Continue',()=>{editorStep=3;focusScreen();},'primary-button journey-primary');
      const refill=()=>{
        const selectedGantries=draft.gantries.map(findJourneyGantry);
        const route=routeJourney(selectedGantries);
        const hasMissing=selectedGantries.some(gantry=>gantry.missing);
        message.textContent=hasMissing?'Remove or replace unavailable gantries.':
          route.incompatible?'Opposite directions on the same expressway are incompatible.':
          selectedGantries.length>1 && !route.automatic?'Check the order of the selected gantries.':'';
        next.disabled=!selectedGantries.length || route.incompatible || hasMissing;
        selectedList.replaceChildren(...selectedGantries.map((gantry,index)=>{
          const row=el('div',null,'journey-order-row');
          row.append(el('strong',(index+1)+'. '+gantry.location));
          if (gantry.missing) row.append(button('Remove',()=>{
            setDraftGantries(draft.gantries.filter(id=>id!==gantry.id));refill();
          },'lookup-action'));
          if (!route.automatic && index>0) {
            const up=button('↑',()=>{
              const ids=[...draft.gantries];
              [ids[index-1],ids[index]]=[ids[index],ids[index-1]];
              setDraftGantries(ids,false);refill();
            },'lookup-action');
            up.setAttribute('aria-label','Move '+gantry.location+' earlier');
            row.append(up);
          }
          return row;
        }));
        const terms=editorQuery.toLowerCase().trim().split(/\s+/);
        const matches=gantries().filter(g=>(!editorSavedOnly || saved.has(g.id)) &&
          terms.every(term=>(g.location+' '+g.subtitle).toLowerCase().includes(term)));
        drawGroupedGantries(choices,matches,editorQuery,editorExpanded,gantry=>{
          const label=el('label',null,'journey-choice');
          const checkbox=el('input');
          checkbox.type='checkbox';
          checkbox.checked=draft.gantries.includes(gantry.id);
          checkbox.addEventListener('change',()=>{
            editorExpanded.add(gantry.ref || 'Other roads');
            setDraftGantries(checkbox.checked?[...draft.gantries,gantry.id]:draft.gantries.filter(id=>id!==gantry.id));
            refill();
            choices.querySelector('[data-gantry="'+gantry.id+'"]')?.focus();
          });
          checkbox.dataset.gantry=gantry.id;
          label.append(checkbox,el('span',gantry.location+' · '+gantry.subtitle));
          return label;
        });
      };
      search.addEventListener('input',()=>{editorQuery=search.value;refill();});
      const toggle=button('Saved only',()=>{
        editorSavedOnly=!editorSavedOnly;
        toggle.setAttribute('aria-pressed',String(editorSavedOnly));refill();
      },'lookup-action');
      toggle.setAttribute('aria-pressed',String(editorSavedOnly));
      root.append(selectedList,message,field('Find gantries',search),toggle,choices,next);
      updateResults=refill;
      refill();
      return;
    }
    editorProgress(quickReview?'Review journey':'Set timing');
    if (quickReview) {
      if (!draft.name) draft.name=draft.gantries.map(id=>findJourneyGantry(id).location).join(' → ').slice(0,64);
      const title=input('text',draft.name,value=>{draft.name=value.trim();});title.maxLength=64;
      root.append(field('Journey name',title),
        button('Edit journey settings',()=>{editorStep=1;focusScreen();},'lookup-action'),
        button('Cancel',returnToParent,'lookup-action'));
    }
    const message=el('p');
    message.setAttribute('role','status');
    const baseLabel=baseTimeLabel(draft.mode);
    const timing=el('div',null,'lookup-controls journey-review-timing');
    const repeat=draft.days.length===0?'none':draft.days.length===7?'daily':
      draft.days.join(',')==='1,2,3,4,5'?'weekdays':'custom';
    const options=[['none','Once'],['weekdays','Weekdays'],['daily','Every day']];
    if (repeat==='custom') options.push(['custom',draft.days.map(day=>weekdays[day]).join(', ')]);
    const editStart=button(draft.time,()=>timingSheet(baseLabel,null),'lookup-action');
    editStart.setAttribute('aria-label',baseLabel+' · '+draft.time);
    const anchors=[['departure','Departure'],['first','First gantry crossing']];
    if (draft.mode==='entry' || 'entry' in draftAnchors) anchors.push(['entry','Confirmed mainline entry']);
    timing.append(field('Time is based on',selectControl(anchors,draft.mode,value=>{
      changeDraftAnchor(value);render();
      root.querySelector('.journey-review-timing select')?.focus();
    })),field(baseLabel,editStart),
      field('Repeat',selectControl(options,repeat,value=>{
        if (value==='daily') draft.days=[0,1,2,3,4,5,6];
        else if (value==='weekdays') draft.days=[1,2,3,4,5];
        else if (value==='none') draft.days=[];
      })));
    const zones=recentErp.settings().zones;
    const preview=previewDraftTiming();
    if (needsTravelTime(draft)) timing.append(field('Comparison timing',selectControl([
      ['manual','Saved travel times'],['observed','Learn from drives'],
      ...(preview.legacy?[['legacy','Use matching drives when available']]:[])
    ],preview.timingSource,value=>{draft.timingSource=value==='legacy'?undefined:value;render();})));
    if(needsTravelTime(draft) && preview.timingSource==='observed' && preview.canLearn) {
      const origins=[['','Automatic matching'],...zones.map(zone=>[zone.id,zone.name])];
      if(draft.timingOrigin && !zones.some(zone=>zone.id===draft.timingOrigin)) origins.push([draft.timingOrigin,'Deleted starting zone']);
      timing.append(field('Timing origin',selectControl(origins,draft.timingOrigin ?? '',value=>{draft.timingOrigin=value;render();})));
      timing.append(el('small',timingSourceLabel(draft,preview.timing)));
    }
    root.append(timing);
    if (preview.timingSource==='observed' && preview.canLearn && needsTravelTime(draft))
      root.append(drawLearning({...draft,timingSource:'observed'},preview.evidence));
    root.append(el('h3',preview.timingSource==='observed' && needsTravelTime(draft)?'Saved travel times':'Journey timeline'));
    const start=sgtTime(selection.date,draft.time);
    let elapsed=draft.mode==='first' ? 0 : draft.firstSeconds;
    const timeline=el('div',null,'lookup-list');
    draft.gantries.forEach((id,index)=>{
      const gantry=findJourneyGantry(id);
      const row=el('div',null,'journey-timeline-row');
      const part=el('div');
      part.append(el('strong',gantry.location),el('small',elapsed==null?'Set travel time':
        sgtParts(start+elapsed*1000).time+' SGT'));
      if (index===0 && draft.mode!=='first' || index>0) {
        const seconds=index===0?draft.firstSeconds:draft.intervals[index-1];
        row.append(button(seconds==null?'Set interval':duration(seconds,index>0),()=>timingSheet(
          index===0?'Time to first gantry':'Time between gantries',index),'lookup-action'));
      }
      row.append(part);
      timeline.append(row);
      const next=draft.intervals[index];
      elapsed=elapsed==null || next==null ? null : elapsed+next;
    });
    root.append(timeline);
    if (!preview.timing.offsets.length) {
      const help=preview.timingSource==='manual' ? 'Add travel times now or save this route and add them later.' :
        !recentErp.enabled() ? 'Save now and add travel times later, or enable drive history in Settings to learn them.' :
        !preview.canLearn ? 'Add travel times now or save this route and add them later. Learning needs a uniquely matching route.' :
        'You can save now. Delta can learn these times from three reliable drives that match this route.';
      root.append(el('p','Travel time needed for a price estimate. '+help,'journey-timing-help'));
    }
    root.append(message,button('Save journey',()=>{
      if (!draft.name?.trim()) {message.textContent='Enter a journey name.';return;}
      if (!draft.time) {message.textContent='Choose a Singapore time.';return;}
      if (!draft.id && journeys.some(item=>item.name.toLowerCase()===draft.name.toLowerCase() &&
        item.vehicle===draft.vehicle && item.gantries.join(',')===draft.gantries.join(',') &&
        item.time===draft.time && (item.originZone ?? '')===(draft.originZone ?? '') &&
        (item.entrance ?? '')===(draft.entrance ?? '') &&
        (item.checkpoints ?? []).join(',')===(draft.checkpoints ?? []).join(','))) {
        message.textContent='This journey is already saved. Give it a different name to save a separate plan.';
        return;
      }
      const id=draft.id ?? crypto.randomUUID();
      const stored={...draft,timingSource:preview.timingSource==='legacy'?undefined:preview.timingSource};
      let final={...stored,id,routeId:draft.routeId ?? id+':primary'};
      if (editingRoute?.alternative) {
        const original=journeys.find(item=>item.id===draft.id);
        const {id,name,alternatives,...value}=stored;
        final={...original,alternatives:[...(original.alternatives ?? []).filter(item=>item.routeId!==value.routeId),value]};
      }
      final=protectJourneyLearning(final,journeys);
      const next=journeys.some(j=>j.id===final.id) ? journeys.map(j=>j.id===final.id?final:j) : [...journeys,final];
      if (!storeJourneys(next)) {message.textContent='This device could not save the journey.';return;}
      journeys=next;detailId=final.id;open(editingRoute?'routes':'profile');
    },'primary-button journey-primary'));
  }
  function compactDuration(seconds) {
    const value=Math.round(seconds);
    return value>=60 ? Math.floor(value/60)+' min'+(value%60?' '+value%60+' s':'') : value+' s';
  }
  function duration(seconds, asClock=false) {
    return !asClock && seconds%60===0 ? Math.floor(seconds/60)+' min' :
      pad(Math.floor(seconds/60))+':'+pad(seconds%60);
  }
  function timingSheet(title,index) {
    const sheet=el('dialog',null,'delta-sheet journey-sheet');
    const close=()=>{sheet.close();sheet.remove();};
    sheet.addEventListener('close',()=>sheet.remove());
    const heading=el('h2',title);
    heading.id='timingSheetTitle';
    sheet.setAttribute('aria-labelledby',heading.id);
    sheet.append(heading,el('p','Singapore time'));
    let apply;
    if (index==null) {
      const value=input('time',draft.time,()=>{});
      value.step=1;
      sheet.append(field(title,value));
      apply=()=>{if (!value.value) return false;draft.time=value.value;return true;};
    } else {
      let value=(index===0?draft.firstSeconds:draft.intervals[index-1]) ?? (index===0?0:15);
      const step=index===0?60:15, minimum=index===0?0:1;
      const count=el('strong',duration(value,index>0));
      const format=()=>{count.textContent=duration(value,index>0);};
      const bar=el('div',null,'journey-stepper');
      const minus=button('−',()=>{value=Math.max(minimum,value-step);format();},'lookup-action');
      const plus=button('+',()=>{value=Math.min(86_400,value+step);format();},'lookup-action');
      minus.setAttribute('aria-label','Decrease interval');
      plus.setAttribute('aria-label','Increase interval');
      bar.append(minus,count,plus);
      const endpoint=findJourneyGantry(draft.gantries[index]);
      const origin=gantries().find(g=>g.id===draft.gantries[index-1]);
      sheet.append(el('strong',(origin?.location ?? (draft.mode==='entry'?'Mainline entry':'Departure'))+' → '+endpoint.location),bar);
      apply=()=>{
        if (index===0) draft.firstSeconds=value;
        else draft.intervals[index-1]=value;
        return true;
      };
    }
    sheet.append(button(index==null?'Set time':'Apply interval',()=>{
      if (apply()){close();render();}
    },'primary-button journey-primary'),button('Cancel',close,'secondary-button'));
    root.append(sheet);sheet.showModal();
  }
  function openPlanner(journey, route=journeyRoutes(journey)[0], choices=plannerSelection(journey,route)) {
    planning={journeyId:journey.id,...choices,advanced:choices.needsOrigin,anchorRouteId:choices.anchorRouteId ?? choices.routeId,temporaryOffsets:new Map(),
      parent:['routes','timeline','profile'].includes(screen)?screen:null};
    open('planner');
  }

  function drawPlanner() {
    const showRate=plannerRate;
    const journey=journeys.find(item=>item.id===planning.journeyId);
    if(!journey) {root.append(el('p','This journey is no longer saved.'));return;}
    const results=el('div',null,'planner-results');
    const controls=el('div',null,'lookup-controls planner-controls');
    const freeze=()=>{planning.rolling=false;planning.predicted=null;planning.decisionAnchor=null;};
    const update=(key,value)=>{freeze();planning[key]=value;showResults();};
    const date=input('date',planning.date,value=>update('date',value));
    const time=input('time',planning.time,value=>update('time',value));
    date.addEventListener('input',freeze);
    time.addEventListener('input',freeze);
    time.step=1;
    const anchorLabel=el('span',baseTimeLabel(planning.mode)+' · SGT');
    const timeField=el('label',null,'lookup-field');
    timeField.append(anchorLabel,time);
    const zones=recentErp.settings().zones;
    const offers=[['','No saved origin'],...zones.map(zone=>[zone.id,zone.name]),
      ...plannerOrigins(journey,journeys,recentErp.planningHistory(),planning.vehicle).map(group=>[group.id,
        (recordedPlaceLabel(group.drives[0].origin,null,zones) ?? 'Approximate starting area')+' · '+dateLabel(sgtParts(group.drives[0].startedAt ?? group.drives[0].events[0].time).date)+
        ' · '+group.drives.length+' drives'])];
    if (!offers.some(([id])=>id===planning.origin)) offers.push([planning.origin,'Saved starting place unavailable']);
    const shift=(timestamp,routeId)=>{
      if(!Number.isFinite(timestamp)) return;
      freeze();Object.assign(planning,sgtParts(timestamp));
      if(routeId) planning.routeId=routeId;
      date.value=planning.date;time.value=planning.time;showResults();
    };
    const chips=el('div',null,'planner-chips');
    for(const minutes of PLANNER_MINUTES) chips.append(button(minutes===0?'Now':(minutes<0?'−':'+')+Math.abs(minutes)+' min',()=>{
      const selected=sgtTime(planning.date,planning.time);
      shift(minutes===0 ? Date.now() : selected+minutes*MINUTE);
    },'lookup-action'));
    controls.append(field('Date · SGT',date),timeField);
    const useDeparture=button('Leave now',()=>{
      recomputeDeparture(Date.now());
      if (planning.needsOrigin) planning.advanced=true;
      planning.decisionAnchor=null;
      planning.temporaryOffsets.clear();
      render();
    },'lookup-action','planner-leave-now');
    const useSchedule=button('Saved schedule',()=>{
      const route=journeyRoutes(journey).find(route=>route.routeId===planning.routeId) ?? journeyRoutes(journey)[0];
      Object.assign(planning,plannerSelection(journey,route),{rolling:false,predicted:null,explicitOrigin:false,explicitVehicle:false,explicitRoute:false});
      planning.decisionAnchor=null;
      planning.temporaryOffsets.clear();
      render();
    },'lookup-action','planner-saved-schedule');
    const scenarios=el('div',null,'planner-scenarios');
    scenarios.append(useDeparture,useSchedule);
    const advanced=el('details',null,'planner-options planner-advanced');
    advanced.open=!!planning.advanced;
    advanced.addEventListener('toggle',()=>{planning.advanced=advanced.open;});
    const recomputeDeparture=now=>{
      const choices=departureSelection(journey,now,{
        vehicle:planning.explicitVehicle ? planning.vehicle : undefined,
        origin:planning.explicitOrigin ? planning.origin : undefined
      });
      if (planning.explicitRoute) {
        choices.routeId=planning.routeId;
        choices.predicted=null;
      }
      Object.assign(planning,choices);
    };
    const modes=[['departure','Departure'],['first','First gantry crossing']];
    if (journeyRoutes(journey).some(route=>route.mode==='entry')) modes.push(['entry','Mainline entry']);
    const startingZone=selectControl(offers,planning.origin,value=>{
      planning.decisionAnchor=null;
      planning.origin=value;
      if (planning.rolling) {
        planning.explicitOrigin=true;
        recomputeDeparture(Date.now());
        date.value=planning.date;time.value=planning.time;
      }
      showResults();
    });
    advanced.append(el('summary','Origin, vehicle and timing basis'),
      field('Timing starts at',selectControl(modes,planning.mode,value=>{
        planning.temporaryOffsets.clear();
        anchorLabel.textContent=baseTimeLabel(value)+' · SGT';update('mode',value);
      })),
      field('Starting zone',startingZone),
      field('Vehicle',selectControl(Object.entries(VEHICLES),planning.vehicle,value=>{
        planning.decisionAnchor=null;
        planning.vehicle=value;
        if (planning.rolling) {
          planning.explicitVehicle=true;
          recomputeDeparture(Date.now());
        }
        render();
      })));
    const timeOptions=el('details',null,'planner-options planner-time-options');
    timeOptions.open=!!planning.timeOptions;
    timeOptions.addEventListener('toggle',()=>{planning.timeOptions=timeOptions.open;});
    timeOptions.append(el('summary','Adjust date and time'),controls,chips);
    root.append(el('h2',journey.name),scenarios,results,timeOptions,advanced);
    const routes=journeyRoutes(journey);
    function chooseRoute(routeId) {
      planning.routeId=routeId;
      planning.explicitRoute=true;
      planning.predicted=null;
      showResults();
    }
    refreshDeparture=()=>{
      if (!planning.rolling) return;
      const now=Date.now();
      const current=sgtParts(now);
      if (planning.date===current.date && planning.time.slice(0,5)===current.time.slice(0,5)) return;
      const focused=document.activeElement;
      if (focused?.matches('.planner-crossings input') || focused===date || focused===time) return;
      const focusKey=focused?.dataset.erpFocus;
      if (focused?.closest('.planner-results') && !focusKey) return;
      for (const [selector,key] of [
        ['.planner-breakdown','breakdown'],
        ['.planner-comparisons','comparisons'],
        ['.planner-crossings','crossingsOpen']
      ]) {
        const disclosure=results.querySelector(selector);
        if (disclosure) planning[key]=disclosure.open;
      }
      recomputeDeparture(now);
      if (!offers.some(([id])=>id===planning.origin)) {
        const label=planning.origin.startsWith('approx:') ? 'Approximate starting area' : 'Saved starting place unavailable';
        offers.push([planning.origin,label]);
        startingZone.add(new Option(label,planning.origin));
      }
      startingZone.value=planning.origin;
      date.value=planning.date;time.value=planning.time;
      showResults();
      if (focusKey) [...results.querySelectorAll('[data-erp-focus]')]
        .find(control=>control.dataset.erpFocus===focusKey)?.focus({preventScroll:true});
    };

    function showResults() {
      results.replaceChildren();
      useDeparture.textContent=planning.rolling?'Live departure':planning.decisionAnchor!=null?'Refresh leave now':'Leave now';
      useDeparture.setAttribute('aria-pressed',String(!!planning.rolling));
      if ((planning.rolling || planning.decisionAnchor!=null) && routes.length>1) {
        const select=selectControl([['','Choose a route'],...routes.map(route=>[route.routeId,route.routeName])],
          planning.routeId ?? '',value=>{
            chooseRoute(value || null);
            results.querySelector('select')?.focus({preventScroll:true});
          });
        select.dataset.erpFocus='departure-route';
        results.append(field('Route',select));
      }
      if (planning.rolling && planning.needsOrigin && !planning.origin) {
        results.append(el('p','Choose a starting area for this departure.'));
        return;
      }
      if (planning.rolling && !planning.routeId) {
        results.append(el('p','Choose a route for this departure.'));
        return;
      }
      const start=sgtTime(planning.date,planning.time);
      if (!Number.isFinite(start)) {results.append(el('p','Choose a valid Singapore date and time.'));return;}
      const catalog=gantries();
      const {plans,learned,nearbyLearned}=evaluatePlan(journey,planning,start);
      const active=plans.find(plan=>plan.route.routeId===planning.routeId) ?? plans[0];
      const when=(at,compact=false)=>{
        const local=sgtParts(at);
        return (local.date===planning.date?'':dateLabel(local.date)+' · ')+(compact?local.time.slice(0,5):local.time)+' SGT';
      };
      const current=planPrice(active,planning,start,learned.get(active.route.routeId));
      const {temporary,direct:directCrossing,typical:observed}=current;
      const hasTotal=current.total!=null;
      const editOffsets=active.offsets.length ? active.offsets : observed ? active.gantryTimes.map(timing=>timing.estimate) : [];
      const editCrossings=active.manual?.crossings ?? quoteJourney(ERP_SNAPSHOT,catalog,
        {...active.route,vehicle:planning.vehicle},start,editOffsets).crossings;
      const headline=el('section',null,'planner-answer');
      headline.append(el('small',journeyDateLabel(planning)),el('small',(planning.rolling?'Leave now':baseTimeLabel(planning.mode))+' · '+when(start)),
        el('strong',current.text,'lookup-total-amount'));
      if(current.needsRateReview) headline.append(el('small',ERP_REVIEW_MESSAGE));
      if(plans.length>1) headline.append(el('h3',active.route.routeName));
      if(planning.rolling && planning.predicted) headline.append(el('small','Likely route · '+planning.predicted.count+' of '+
        planning.predicted.total+' matching departures'));
      if(hasTotal || temporary || active.offsets.length || Number.isFinite(active.gantryTimes.at(-1)?.estimate)) headline.append(el('small',current.source));
      if (observed) headline.append(el('small',timingConfidence(active)));
      if (planning.rolling) {
        const origin=offers.find(([id])=>id===planning.origin)?.[1];
        if (planning.origin && origin) headline.append(el('small',origin));
      }
      const lastErpSeconds=observed ? active.gantryTimes.at(-1)?.estimate : active.offsets.at(-1);
      const arrival=temporary ? null : destinationLabel(active.destinationTiming,start,zones,lastErpSeconds);
      if (Number.isFinite(lastErpSeconds)) headline.append(el('small',routeDuration({...active.route,mode:planning.mode},lastErpSeconds)));
      if (arrival) headline.append(el('small',arrival,'journey-destination'));
      if (observed && hasTotal && active.baseline.price.min!==active.baseline.price.max)
        headline.append(el('small','Range across '+active.count+' drives · '+priceRange(active.baseline.price)));
      if(hasTotal && !temporary && !directCrossing && active.route.timingSource!=='manual' && active.count>0 && active.count<3)
        headline.append(el('small',active.count+' matching '+(active.count===1?'drive':'drives')+' so far. Typical estimates need 3.'));
      const optionStart=planning.decisionAnchor ?? start;
      const optionChoices=planning.decisionAnchor==null ? planning : {...planning,rolling:planning.decisionRolling};
      const optionResult=optionStart===start && optionChoices.rolling===planning.rolling ? {plan:active,price:current} : (()=>{
        const {plans,learned}=evaluatePlan(journey,optionChoices,optionStart,active.route.routeId);
        return {plan:plans[0],price:planPrice(plans[0],optionChoices,optionStart,learned.get(active.route.routeId))};
      })();
      const {plan:optionPlan,price:optionPrice}=optionResult;
      const optionLast=optionPrice.typical ? optionPlan.gantryTimes.at(-1)?.estimate : optionPlan.offsets.at(-1);
      const optionArrival=optionPrice.temporary ? null : optionPlan.destinationTiming;
      const decision=el('div',null,'planner-decisions');
      decision.setAttribute('role','group');
      decision.setAttribute('aria-label','Compare start times');
      const options=optionChoices.rolling && !optionPrice.typical && optionPlan.route.timingSource!=='manual' ? [] :
        departureOptions(optionPlan,optionPrice.typical);
      const addDecision=(key,title,at,price,seconds,arrival,saving=null)=>{
        const control=button(null,()=>{
          if (at!==start) {
            if (planning.decisionAnchor==null) {
              planning.decisionAnchor=optionStart;
              planning.decisionRolling=planning.rolling;
            }
            planning.rolling=false;
            planning.predicted=null;
            Object.assign(planning,sgtParts(at));
            date.value=planning.date;time.value=planning.time;
            showResults();
            results.querySelector('[data-erp-focus="decision:'+key+'"]')?.focus({preventScroll:true});
          }
        },'lookup-action planner-decision','decision:'+key);
        control.setAttribute('aria-pressed',String(at===start));
        const primary=el('span',null,'planner-decision-time');
        primary.append(el('strong',title+' · '+when(at,true)));
        const useArrival=arrival && (!Number.isFinite(seconds) || arrival.estimate>=seconds);
        const elapsed=useArrival ? arrival.estimate : seconds;
        if (Number.isFinite(elapsed)) primary.append(el('small',(useArrival?'Arrive ':'Last ERP ')+when(minuteAt(at+elapsed*1000),true)));
        const amount=el('span',null,'planner-decision-price');
        amount.append(el('strong',price));
        if (saving!=null) amount.append(el('small','Est. '+showRate(saving)+' less'));
        control.append(primary,amount);
        decision.append(control);
      };
      if (options.length) {
        addDecision('base',planning.rolling ? 'Leave now' : planning.decisionAnchor!=null ? 'Original time' :
          'Selected start',optionStart,optionPrice.text,optionLast,optionArrival);
        for (const prospect of options) {
          addDecision(prospect.key,prospect.key==='earliest'?'Earliest cheaper':'Largest saving',prospect.time,
            showRate(prospect.price?.estimate ?? prospect.total),prospect.lastErpSeconds,prospect.destinationTiming,
            prospect.savings?.estimate ?? prospect.saving);
        }
        results.append(decision);
      } else if (hasTotal && (observed ? active.searchedObserved : !planning.rolling && active.searchedSchedule)) {
        headline.append(el('small','No verified cheaper time found in the next hour.'));
      }
      if(!hasTotal) {
        const affected=current.crossings.find(crossing=>crossing.cents==null);
        if(affected) headline.append(el('small',(affected.gantry?.location ?? 'Gantry')+' · '+when(affected.time)));
        headline.append(button('See rate details',()=>{
          planning.breakdown=true;showResults();
          results.querySelector('.planner-breakdown summary')?.focus();
        },'lookup-action','planner-rate-details'));
      }
      if (editCrossings.length && !directCrossing) {
        headline.append(button('Edit crossing times',()=>{
          freeze();planning.breakdown=true;
          planning.crossingsOpen=true;
          showResults();
          results.querySelector('.planner-crossings input[type="time"]:enabled')?.focus();
        },'lookup-action','planner-edit-crossings'));
      }
      results.append(headline);
      if (observed || active.manual?.crossings.length) {
        const list=el('ol',null,'planner-projected-crossings');
        for (const [index,id] of active.route.gantries.entries()) {
          const timing=active.gantryTimes[index];
          const scheduled=active.manual?.crossings[index];
          const seconds=observed ? timing.estimate : active.offsets[index];
          if (!Number.isFinite(seconds)) continue;
          const row=el('li');
          const cost=observed ? (timing.price ? priceRange(timing.price) : 'Rate not confirmed') :
            (scheduled.cents==null ? 'Rate not confirmed' : showRate(scheduled.cents));
          row.append(el('strong',findJourneyGantry(id).location),
            el('small',when(start+seconds*1000,planning.rolling)+' · '+estimatedMinutes(seconds)+' · '+cost));
          if (observed && timing.min!==timing.max) {
            const earliest=start+timing.min*1000, latest=start+timing.max*1000;
            const rangeStart=when(earliest,planning.rolling), rangeEnd=when(latest,planning.rolling);
            if (rangeStart!==rangeEnd || timing.price?.min!==timing.price?.max)
              row.append(el('small','Observed crossing range · '+(rangeStart===rangeEnd ?
                when(earliest)+'–'+when(latest) : rangeStart+'–'+rangeEnd)));
          }
          list.append(row);
        }
        if (list.childElementCount) headline.append(list);
      }
      const scroller=el('div',null,'planner-table-scroll');
      const table=el('table',null,'planner-table');
      table.append(el('caption',plans.length===1?'Nearby '+(planning.mode==='first'?'first crossing':'start')+' times':'ERP by start time and route'));
      const head=el('thead'), headings=el('tr');
      headings.append(el('th','Start · SGT'));
      for(const plan of plans) {
        const th=el('th');th.scope='col';
        if(plans.length===1) th.textContent='Estimated ERP';
        else {
          const select=button(plan.route.routeName,()=>{
            chooseRoute(plan.route.routeId);
            results.querySelector('th button[aria-pressed="true"]')?.focus({preventScroll:true});
          },'lookup-action','planner-route:'+plan.route.routeId);
          select.setAttribute('aria-pressed',String(plan===active));
          th.append(select);
        }
        headings.append(th);
      }
      head.append(headings);table.append(head);
      const body=el('tbody'), cellSources=[];
      for(const minutes of PLANNER_MINUTES) {
        const at=start+minutes*MINUTE;
        const row=el('tr');const th=el('th',when(at));th.scope='row';row.append(th);
        for(const plan of plans) {
          const cell=el('td');
          const observed=minutes===0 ? plan.baseline : plan.options.find(option=>option.time===at);
          const manual=minutes===0 ? plan.manual : plan.manualOptions.find(option=>option.time===at);
          const reading=minutes===0 ? learned.get(plan.route.routeId) : nearbyLearned.get(plan.route.routeId)?.get(at);
          const price=planPrice(plan,planning,at,reading,observed,manual);
          const known=price.total!=null;
          const content=price.typical && known ? priceRange(observed.price) : price.text;
          const item=button(content,()=>{shift(at,plan.route.routeId);
            if(!known) {
              planning.breakdown=true;showResults();results.querySelector('.planner-breakdown summary')?.focus();
            } else results.querySelector('.planner-cell[aria-pressed="true"]')?.focus({preventScroll:true});
          },'planner-cell','planner-time:'+plan.route.routeId+':'+minutes);
          const source=known ? price.temporary?'Temporary':price.direct?'Crossing rate':price.typical?'Typical':
            price.learned?'Learned estimate':'Saved times' : null;
          if(source) cellSources.push({cell,source});
          item.setAttribute('aria-label',plan.route.routeName+' at '+when(at)+' · '+content+(source?' · '+source:''));
          item.setAttribute('aria-pressed',String(minutes===0 && plan===active));
          cell.append(item);
          if (price.needsRateReview && !current.needsRateReview) cell.append(el('small',ERP_REVIEW_MESSAGE));
          if (price.typical && observed?.cheaper!=null && minutes!==0) cell.append(el('small',observed.cheaper+'/'+observed.count+' cheaper'));
          row.append(cell);
        }
        body.append(row);
      }
      if(new Set(cellSources.map(item=>item.source)).size>1)
        for(const {cell,source} of cellSources) cell.append(el('small',source,'planner-cell-source'));
      table.append(body);scroller.append(table);
      const comparisons=el('details',null,'planner-options planner-comparisons');
      comparisons.open=!!planning.comparisons;
      comparisons.addEventListener('toggle',()=>{
        if (comparisons.isConnected) planning.comparisons=comparisons.open;
      });
      comparisons.append(el('summary','Compare nearby times and routes'),scroller);
      results.append(comparisons);
      const breakdown=el('details',null,'planner-options planner-breakdown');
      breakdown.open=!!planning.breakdown;
      breakdown.addEventListener('toggle',()=>{
        if (breakdown.isConnected) planning.breakdown=breakdown.open;
      });
      const breakdownSummary=el('summary','How this was calculated');
      breakdownSummary.dataset.erpFocus='planner-breakdown';
      breakdown.append(breakdownSummary);
      if (!directCrossing && !temporary && active.manual?.crossings.length) breakdown.append(el('p',observed ?
        'The projection uses completed drives. The editor starts with saved crossing times when available.' :
        current.learned ? 'Each crossing uses the learned times available for this route.' :
        'Saved travel times can come from one past drive or times entered for this journey.'));
      if(!directCrossing && !temporary && active.count>=3) breakdown.append(el('p',active.route.timingSource==='manual' ?
        active.count+' matching drives available. This plan uses saved travel times.' :
        'Matching drives · '+active.count+' · '+active.cohort));
      if(!directCrossing && !active.comparableOrigin) breakdown.append(el('p','Observed drives need the same starting place and timing point.'));
      if (planning.rolling && !editCrossings.length) breakdown.append(el('p',
        'Leave now needs saved travel times from departure or three matching drives with an observed departure.'));
      if(!directCrossing && planning.mode==='departure' && !planning.origin)
        breakdown.append(el('p','Choose a starting place for estimates based on past departures.'));
      if(!directCrossing && !temporary && active.route.timingSource!=='manual' && active.count>=3 && active.baseline.verified>0 && active.baseline.verified<active.count)
        breakdown.append(el('p',active.baseline.verified+' of '+active.count+' observed totals confirmed.'));
      if(!hasTotal) {
        if(current.status==='outside') breakdown.append(el('p','Bundled ERP dates run from '+dateLabel(ERP_SNAPSHOT.from)+' '+ERP_SNAPSHOT.from.slice(0,4)+
          ' through '+dateLabel(ERP_SNAPSHOT.through)+' '+ERP_SNAPSHOT.through.slice(0,4)+'.'));
        else if(current.status==='timing') breakdown.append(el('p','Set the travel times in the route timeline to estimate a price.'));
        else if(current.status==='incompatible') breakdown.append(el('p','Choose the starting place and timing point saved for this route.'));
        else breakdown.append(el('p','A total needs a confirmed rate at every crossing.'));
        const rates=el('div',null,'planner-rate-parts');
        for(const crossing of current.crossings) {
          const row=el('div');
          row.append(el('strong',crossing.gantry?.location ?? 'Gantry'),
            el('small',when(crossing.time)+' · '+(crossing.cents==null ? 'Rate not confirmed' : showRate(crossing.cents))));
          rates.append(row);
        }
        if(current.crossings.length) breakdown.append(rates);
      }
      const quoteRoute={...active.route,vehicle:planning.vehicle,mode:planning.mode};
      const offsets=active.offsets;
      const crossingEditor=el('details',null,'planner-options planner-crossings');
      crossingEditor.open=!!planning.crossingsOpen;
      crossingEditor.addEventListener('toggle',()=>{
        if (crossingEditor.isConnected) planning.crossingsOpen=crossingEditor.open;
      });
      const crossingSummary=el('summary','Crossing times and temporary edits');
      crossingSummary.dataset.erpFocus='planner-crossing-detail';
      crossingEditor.append(crossingSummary);
      breakdown.append(crossingEditor);
      for (const [index,id] of active.route.gantries.entries()) {
        const crossing=editCrossings[index];
        const history=directCrossing?null:active.gantryTimes[index];
        const row=el('div',null,'planner-crossing');
        const gate=findJourneyGantry(id);
        row.append(el('strong',gate.location));
        if (history?.count) {
          const range=history.centralLow==null?[history.min,history.max]:[history.centralLow,history.centralHigh];
          row.append(el('small',history.count+' observed · '+when(start+range[0]*1000)+'–'+when(start+range[1]*1000)));
        }
        if(crossing) {
          const local=sgtParts(crossing.time);
          const crossingDate=input('date',local.date,()=>{freeze();applyDate.hidden=false;});
          crossingDate.setAttribute('aria-label','Crossing date for '+gate.location);
          const apply=value=>{
            const at=sgtTime(crossingDate.value,value), seconds=(at-start)/1000;
            if(!validScenarioOffset(editOffsets,index,seconds,planning.mode)) {
              crossingTime.value=local.time;crossingTime.setCustomValidity('Keep crossing times in journey order.');
              crossingTime.reportValidity();return;
            }
            const moves=[...editOffsets];moves[index]=seconds;
            if (seconds===editOffsets[index]) return;
            freeze();planning.temporaryOffsets.set(active.route.routeId,moves);
            planning.crossingsOpen=true;
            planning.breakdown=true;showResults();
          };
          const crossingTime=input('time',local.time,apply,'Crossing time for '+gate.location);
          crossingTime.step=1;
          crossingTime.addEventListener('input',()=>{freeze();crossingTime.setCustomValidity('');});
          const applyDate=button('Apply crossing date',()=>apply(crossingTime.value),'lookup-action');
          applyDate.hidden=true;
          crossingTime.disabled=crossingDate.disabled=index===0 && planning.mode==='first';
          if(local.date!==planning.date) row.append(el('small',dateLabel(local.date)));
          row.append(el('strong',(temporary?'Temporary rate · ':'Schedule rate · ')+(crossing.cents==null?'Rate not confirmed':showRate(crossing.cents))),
            field('Crossing date · SGT',crossingDate),
            field('Crossing time · SGT',crossingTime),applyDate);
        } else row.append(el('small','Crossing time not set'));
        crossingEditor.append(row);
      }
      if (temporary) crossingEditor.append(button('Reset temporary crossing times',()=>{
        planning.temporaryOffsets.delete(active.route.routeId);showResults();
      },'lookup-action'));
      if(offsets.length) {
        breakdown.append(el('h4','Schedule change times'));
        const interactive=temporary || directCrossing || active.route.timingSource==='manual';
        if (!interactive) breakdown.append(el('p','These rates use the travel times shown above. Use the planner time controls to get a new estimate.'));
        for(const option of journeyAlternatives(ERP_SNAPSHOT,catalog,quoteRoute,start,offsets)
          .sort((a,b)=>Number(b.time>=start)-Number(a.time>=start) || (a.time>=start?a.time-b.time:b.time-a.time))) {
          const item=interactive ? button(null,()=>shift(option.time),'lookup-result') : el('div',null,'lookup-result');
          const local=sgtParts(option.time);
          item.append(el('span',(local.date!==planning.date?dateLabel(local.date)+' · ':'')+briefTime(local.time)+' SGT'),
            el('strong',option.total==null?'Rate not confirmed':showRate(option.total)));
          breakdown.append(item);
        }
      }
      results.append(breakdown);
    }
    showResults();
  }

  function addAlternativeRoute(journey) {
    const {alternatives,...base}=journeyRoutes(journey)[0];
    startEditor(journey,[],null,{alternative:true,value:{...base,routeId:crypto.randomUUID(),
      routeName:'',originZone:'',entrance:'',checkpoints:[]}});
  }

  function drawRoutes() {
    const journey=journeys.find(item=>item.id===routeJourneyId);
    if (!journey) return;
    root.append(el('h2',journey.name),button('Add alternative route',()=>addAlternativeRoute(journey),'lookup-action'));
    for (const route of journeyRoutes(journey)) {
      const card=el('article',null,'journey-card');
      const count=recentErp.planningHistory().filter(drive=>resolveJourneyRoute(journeys,drive).route?.routeId===route.routeId).length;
      card.append(el('strong',route.routeName),el('small',count+' matched '+(count===1?'drive':'drives')),
        el('small',route.gantries.map(id=>findJourneyGantry(id).location).join(' → ')),
        button('View '+route.routeName+' timeline',()=>{activeTimelineId=route.routeId;open('timeline');},'lookup-action','timeline:'+route.routeId),
        button('Plan',()=>openPlanner(journey,route),'lookup-action journey-plan-action','plan:'+route.routeId));
      root.append(card);
    }
  }

  function saveTimelineRoute(journey,route,changes){
    const primary=journeyRoutes(journey)[0];
    const update=route.routeId===primary.routeId ? changes : {
      alternatives:journey.alternatives.map(item=>item.routeId===route.routeId?{...item,...changes}:item),
    };
    if (!updateProfile(journey,update)) return false;
    render();return true;
  }

  function checkpointSheet(title,contents,onSave,action='Save checkpoint') {
    const sheet=el('dialog',null,'delta-sheet journey-sheet');
    const heading=el('h2',title);heading.id='checkpointSheetTitle';
    sheet.setAttribute('aria-labelledby',heading.id);
    const error=el('p',null,'checkpoint-error');error.setAttribute('role','status');
    sheet.append(heading,...contents,error,button(action,()=>{
      if (!onSave(error)) {if (!error.textContent) error.textContent='Could not save changes on this device.';return;}
      sheet.close();sheet.remove();
    },'primary-button'),button('Cancel',()=>sheet.close(),'secondary-button'));
    sheet.addEventListener('close',()=>sheet.remove());
    root.append(sheet);sheet.showModal();
  }

  function drawTimeline(){
    const journey=journeys.find(item=>item.id===routeJourneyId);
    const route=journey && journeyRoutes(journey).find(item=>item.routeId===activeTimelineId);
    if(!route) return;
    const origin=recentErp.settings().zones;
    const entrances=entranceOptions();
    const choices=plannerSelection(journey,route);
    const start=sgtTime(choices.date,choices.time);
    const timing=journeyTiming(route,journeys,start);
    const evidence=routeTimingEvidence(route,journeys,start);
    const statistics=evidence.stats;
    const quote=quoteJourney(ERP_SNAPSHOT,gantries(),route,start,timing.offsets);
    const routeName=el('p',route.routeName+' · '+journeyBasis(choices));
    root.append(routeName,el('p',timingSourceLabel(route,timing)),
      button('Plan',()=>openPlanner(journey,route),'lookup-action journey-plan-action','plan:'+route.routeId));
    if (recentErp.enabled() && !journey.learningDisabled && needsTravelTime(route)) root.append(drawLearning(route,evidence,
      ()=>routeTimingEvidence(route,journeys,start,[],true).validation));
    const timeline=el('ol',null,'route-timeline');
    const step=(title,details,edit)=>{
      const row=el('li',null,'route-checkpoint');
      const body=el('div');
      body.append(el('strong',title),...details.map(value=>el('small',value)));
      row.append(body,edit);timeline.append(row);
    };
    const startingPlace=route.originZone || route.timingOrigin || '';
    const place=origin.find(zone=>zone.id===startingPlace);
    const needsRelink=!!startingPlace && !place;
    const originDetails=[route.mode==='departure'?'Planned departure · '+route.time+' SGT':
      place?'Saved place · departure time not set':'Starting place unrecorded'];
    if (needsRelink) originDetails.push('Starting place removed. Choose another place to match future drives.');
    step(place?.name ?? 'Starting place',originDetails,
    button(needsRelink?'Relink starting place':'Edit origin',()=>{
      const options=[['','No starting place'],...origin.map(zone=>[zone.id,zone.name])];
      if (needsRelink) options.push([startingPlace,'Starting place removed']);
      const select=selectControl(options,startingPlace,()=>{});
      checkpointSheet('Starting place',[field('Saved place',select)],()=>saveTimelineRoute(journey,route,{originZone:select.value,timingOrigin:select.value}));
    },'lookup-action'));
    const entrance=entrances.find(([id])=>route.entrance===id);
    step('Expressway entry',[entrance?.[1] ?? (route.entrance?'Saved entrance unavailable':'Entrance unrecorded'),
      route.mode==='entry'?'Planned entry timing anchor · '+route.time+' SGT':'No planned entry time'],
    button('Edit entry',()=>{
      const select=selectControl([['','Any entrance'],...entrances,
        ...(route.entrance && !entrance ? [[route.entrance,'Saved entrance unavailable']] : [])],route.entrance ?? '',()=>{});
      checkpointSheet('Expressway entry',[field('Confirmed entrance',select)],()=>saveTimelineRoute(journey,route,{entrance:select.value}));
    },'lookup-action'));
    for (const [index,id] of route.gantries.entries()) {
      const gantry=findJourneyGantry(id);
      const crossing=quote.crossings[index];
      const offset=timing.offsets[index];
      const previous=index ? timing.offsets[index-1] : 0;
      const stats=index ? statistics[index]?.interval : route.mode==='entry' ? statistics[index]?.entry : statistics[index]?.departure;
      const local=crossing && sgtParts(crossing.time);
      const details=[local ? (local.date!==choices.date?dateLabel(local.date)+' · ':'')+local.time+' SGT · '+
        amount(crossing.cents) : 'Arrival estimate unavailable'];
      if (Number.isFinite(offset) && Number.isFinite(previous)) details.push(index ?
        compactDuration(offset-previous)+' from previous gantry' : route.mode==='first' ? 'First crossing timing anchor' :
          compactDuration(offset)+' from '+(route.mode==='entry'?'entry':'departure'));
      if (stats) details.push(stats.count+' observed · '+(stats.median==null?'':compactDuration(stats.median)+' unweighted median · ')+
        compactDuration(stats.min)+'–'+compactDuration(stats.max));
      step(gantry.location,details,button('Edit gantry '+(index+1),()=>{
        const select=selectControl(gantries().filter(option=>option.id===id || !route.gantries.includes(option.id))
          .map(option=>[String(option.id),option.location]),String(id),()=>{value.value='';});
        if(gantry.missing) select.append(new Option(gantry.location,String(id),true,true));
        const firstCrossing=!index && route.mode==='first';
        const value=input('number',String((index ? route.intervals[index-1] : route.firstSeconds) ?? ''),()=>{});
        value.min=index?1:0;value.step=1;
        checkpointSheet('Gantry '+(index+1),[field('Gantry',select),...(firstCrossing?[]:[field('Manual interval (seconds)',value)])],error=>{
          const seconds=value.value==='' ? null : value.valueAsNumber;
          if(!firstCrossing && seconds!==null && (!Number.isInteger(seconds) || seconds<Number(value.min) || seconds>86400)) {
            error.textContent='Enter a valid whole number of seconds.';return false;
          }
          const edited=editRouteGantry(route,index,Number(select.value),seconds,gantries());
          if(!edited) {error.textContent='Choose an unused gantry in route order and direction.';return false;}
          return saveTimelineRoute(journey,route,{gantries:edited.gantries,firstSeconds:edited.firstSeconds,intervals:edited.intervals});
        });
      },'lookup-action'));
    }
    root.append(timeline);
    const observations=el('details',null,'journey-overflow');
    observations.append(el('summary','Timing observations'));
    if (!statistics.some(row=>row.departure || row.entry || row.interval))
      observations.append(el('p','No comparable timing observations.'));
    for (const id of route.gantries) {
      const row=statistics.find(item=>item.id===id) ?? {id};
      observations.append(el('strong',findJourneyGantry(id).location));
      for (const [key,label] of [['departure','Departure'],['entry','Confirmed entry'],['interval','Previous gantry']]) {
        const stat=row[key];
        if (key==='interval' && id===route.gantries[0]) continue;
        observations.append(el('small',label+' · '+(stat?stat.count+' observed · '+
          (stat.median==null?'':compactDuration(stat.median)+' unweighted median · ')+
          compactDuration(stat.min)+'–'+compactDuration(stat.max):'Unobserved')));
      }
    }
    root.append(observations);
    const advanced=el('details',null,'journey-overflow');
    advanced.append(el('summary','Advanced route settings'),
      button('Edit route',()=>startEditor(route.routeId===journeyRoutes(journey)[0].routeId?
        {...journey,routeId:route.routeId,routeName:route.routeName}:journey,
        [],null,{alternative:route.routeId!==journeyRoutes(journey)[0].routeId,value:route}),'lookup-action'));
    if(route.routeId!==journeyRoutes(journey)[0].routeId) advanced.append(button('Remove route',()=>{
      if(window.confirm('Remove this alternative route?') &&
        updateProfile(journey,{alternatives:journey.alternatives.filter(item=>item.routeId!==route.routeId)})) open('routes');
    },'lookup-action journey-delete'));
    root.append(advanced);
  }

  function driveLearning(drive) {
    const completion=driveCompletion(drive);
    if (!finishedDrive(drive)) return {result:{},title:completion==='open'?'Drive in progress':'Incomplete drive',
      help:completion==='partial'?'Recorded crossing times can help a matching saved route. No complete journey was observed.':
      'Recorded crossings remain visible. This drive does not contribute to learned journey times.'};
    const result=resolveJourneyRoute(journeys,drive);
    if (drive.excluded) return {result,title:'Excluded from route timing',
      help:'If this drive should count, use Correct route assignment to restore automatic matching or choose its route.'};
    if (result.route) return {result,title:result.journey.name+' · '+result.route.routeName+' · '+result.source};
    const routes=journeys.flatMap(journeyRoutes);
    const exact=routes.filter(route=>canAssignJourneyRoute(route,drive));
    if (exact.length) return {result,title:result.status==='ambiguous'?'Route ambiguous':'Route unmatched',
      help:exact.some(route=>route.originZone) && !drive.zoneId
        ? 'Starting place unrecorded. If you know the route, choose it in Correct route assignment.'
        : 'If you know the route, choose it in Correct route assignment.'};
    if (routeCandidates(routes,drive).some(({route})=>route.gantries.length>drive.events.length))
      return {result,title:'Route incomplete',help:'Some route crossings were not recorded. This drive cannot supply a complete route match.'};
    return {result,title:'Route unmatched'};
  }

  function driveEnding(drive,data) {
    const title=recordedPlaceLabel(drive.destination,drive.destinationZoneId) ?? (drive.destination?'Approximate ending area':'');
    const duration=data.journeySeconds!=null ? 'Journey duration '+compactDuration(data.journeySeconds) :
      data.toLastFixSeconds!=null ? compactDuration(data.toLastFixSeconds)+' from departure to last GPS fix' : null;
    const source=data.endpointSource==='observed-stop'?'Observed final stop':
      data.endpointSource==='last-gps-fix'?'Last GPS fix · arrival unknown':'Arrival not observed';
    return {title,duration,source};
  }

  function movementLabel(activity) {
    if (!activity) return '';
    return (activity.metres/1000).toFixed(1)+' km observed · '+compactDuration(activity.seconds)+' moving'+
      (activity.gaps?' · GPS gaps excluded':'');
  }

  function drawHistoryInsights(drives) {
    const completed=drives.filter(drive=>finishedDrive(drive) && !drive.excluded);
    if (!completed.length) return;
    const day=86_400_000;
    const today=sgt(Date.now()).date;
    const midnight=Date.parse(today+'T00:00:00+08:00');
    const weekday=(new Date(today).getUTCDay()+6)%7;
    const week=midnight-weekday*day;
    const month=Date.parse(today.slice(0,8)+'01T00:00:00+08:00');
    const summarize=(from,to)=>completed.filter(drive=>{
      const at=drive.startedAt ?? drive.events[0]?.time ?? driveHistoryAt(drive);
      return at>=from && at<to;
    });
    const insight=el('section',null,'history-insights');
    insight.append(el('h3','Drive totals'),el('small','Completed recorded drives · Singapore time'));
    for (const [label,from] of [['Today',midnight],['This week',week],['This month',month]]) {
      const group=summarize(from,Infinity);
      const movements=group.map(drive=>drive.activity).filter(Boolean);
      const crossings=group.filter(drive=>drive.events.length);
      const prices=crossings.map(drive=>observedDriveTimeline(drive,gantries(),ERP_SNAPSHOT).total);
      const total=prices.every(Number.isFinite) ? prices.reduce((sum,cents)=>sum+cents,0) : null;
      const movement=movements.length ? movementLabel(movements.reduce((sum,value)=>({
        metres:sum.metres+value.metres,seconds:sum.seconds+value.seconds,gaps:sum.gaps || value.gaps
      }),{metres:0,seconds:0,gaps:false})) : '';
      const count=group.length+' '+(group.length===1?'drive':'drives');
      const amountLabel=crossings.length ? total==null?'ERP total unverified':'Est. ERP '+plannerRate(total) : 'No recorded ERP';
      insight.append(el('strong',label),el('small',[count,movement,amountLabel].filter(Boolean).join(' · ')));
      if (movement && movements.length<group.length) insight.append(el('small','Movement available for '+movements.length+' of '+group.length+' drives.'));
    }
    const previous=summarize(week-7*day,week-7*day+Date.now()-week).length;
    const current=summarize(week,Infinity).length;
    if (previous) insight.append(el('small',current+' drives this week · '+previous+' by this time last week'));
    const routeSamples=new Map();
    for (const drive of completed) {
      const match=resolveJourneyRoute(journeys,drive);
      if (!match.route) continue;
      const name=match.journey.name+(match.route.routeName==='Primary route'?'':' · '+match.route.routeName);
      const samples=routeSamples.get(match.route.routeId) ?? {name,count:0,durations:[]};
      samples.count++;
      const time=observedDriveTimeline(drive,gantries(),ERP_SNAPSHOT).journeySeconds;
      if (time>0) samples.durations.push(time);
      routeSamples.set(match.route.routeId,samples);
    }
    const ranked=[...routeSamples.values()].sort((a,b)=>b.count-a.count);
    const usual=ranked[0];
    if (usual?.count>=3 && usual.count>(ranked[1]?.count ?? 0)) {
      insight.append(el('strong','Usual route'),el('small',usual.name+' · '+usual.count+' drives in retention'));
      if (usual.durations.length>=3) {
        const sorted=usual.durations.sort((a,b)=>a-b);
        const middle=(sorted.length-1)/2;
        insight.append(el('small','Typical journey '+compactDuration((sorted[Math.floor(middle)]+sorted[Math.ceil(middle)])/2)+
          ' · '+sorted.length+' observed arrivals'));
      }
    }
    root.append(insight);
  }

  function drawHistory() {
    const drives=recentErp.history().filter(drive=>!historyJourneyId ||
      resolveJourneyRoute(journeys,drive).journey?.id===historyJourneyId);
    if (!historyJourneyId) drawHistoryInsights(drives);
    if (!drives.length) {
      root.append(el('p',historyJourneyId?'No matching drives yet.':'No recorded ERP crossings yet.'),
        el('p',recentErp.enabled()
          ? 'After a live drive records a crossing, open the drive here to save it as a journey.'
          : 'Turn on local ERP crossing history in Settings to save journeys from future live drives.'));
    }
    for(const drive of drives){
      const learning=driveLearning(drive);
      const data=observedDriveTimeline(drive,gantries(),ERP_SNAPSHOT);
      const place=recordedPlaceLabel(drive.origin,drive.zoneId);
      const ending=driveEnding(drive,data);
      const roads=[...new Set(data.crossings.map(({id})=>findJourneyGantry(id))
        .map(gantry=>gantry.subtitle || gantry.location))];
      const route=learning.result.route;
      const title=route ? [learning.result.journey.name,route.routeName==='Primary route'?'':route.routeName]
        .filter(Boolean).join(' · ') : roads.join(' → ') || 'Drive without recorded ERP';
      const anchor=sgtParts(data.observedDeparture?data.departure:data.first ?? drive.openedAt ?? data.endedAt);
      const finish=ending.duration ?? (data.endedAt!=null ? ending.source : null);
      const card=el('article',null,'journey-card drive-summary');
      card.append(el('strong',title),el('small',dateLabel(anchor.date)+' · '+
        (data.observedDeparture?'Departed ':data.first!=null?'First ERP ':'Drive opened ')+briefTime(anchor.time)+' SGT'),
        el('small',!drive.events.length?'No ERP crossings recorded':data.total==null?'Estimated ERP unavailable':'Estimated ERP · '+plannerRate(data.total)));
      if (data.total!=null && erpNeedsReview(ERP_SNAPSHOT,data.last)) card.append(el('small',ERP_REVIEW_MESSAGE));
      if (place || ending.title) card.append(el('small',[place,ending.title].filter(Boolean).join(place && ending.title?' → ':'')));
      const firstFixPlace=firstFixPlaceLabel(drive,data);
      if (firstFixPlace) card.append(el('small','First reliable GPS location · '+firstFixPlace));
      if (drive.activity) card.append(el('small',movementLabel(drive.activity)));
      if (finish) card.append(el('small',finish));
      if (!finishedDrive(drive) || drive.excluded) card.append(el('small',learning.title));
      card.append(button('View drive',()=>{
        activeDriveId=drive.id;open('drive-detail');
      },'lookup-action','drive:'+drive.id));
      if (drive.events.length && finishedDrive(drive) && !drive.excluded && !learning.result.route)
        card.append(button('Create journey from drive',()=>startFromDrive(drive),'lookup-action','create:'+drive.id));
      root.append(card);
    }
  }

  function drawDriveDetail() {
    const drive=recentErp.history().find(item=>item.id===activeDriveId);
    if (!drive) {root.append(el('p','This drive is no longer stored.'));return;}
    const learning=driveLearning(drive);
    const data=observedDriveTimeline(drive,gantries(),ERP_SNAPSHOT);
    const first=sgtParts(data.first ?? drive.openedAt ?? data.endedAt);
    const place=recordedPlaceLabel(drive.origin,drive.zoneId);
    root.append(el('p',dateLabel(first.date)+' · '+VEHICLES[drive.vehicle]),el('p',learning.title),
      el('p',!drive.events.length?'No ERP crossings recorded':data.total==null?'Historical charge unavailable':'Estimated historical charge · '+amount(data.total)));
    if (data.total!=null && erpNeedsReview(ERP_SNAPSHOT,data.last)) root.append(el('small',ERP_REVIEW_MESSAGE));
    if (drive.activity) root.append(el('p',movementLabel(drive.activity)));
    if(data.durationSeconds!=null) root.append(el('small',compactDuration(data.durationSeconds)+
      (data.observedDeparture?' from departure to last ERP':' between first and last ERP')));
    if (learning.help) root.append(el('p',learning.help,'journey-timing-help'));
    if (finishedDrive(drive) && !drive.excluded) {
      const progress=learning.result.journey ? departureSelection(learning.result.journey).progress : 0;
      const optIn=departureLearning(progress);
      if (optIn) root.append(optIn);
    }
    if (drive.originRemoved && data.observedDeparture)
      root.append(el('p','The departure time stays in History. It no longer contributes to learned departure timing.'));
    if (!data.observedDeparture && drive.events.length) root.append(el('p',data.crossings.length>1 ?
      'This drive can supply observed crossing intervals, but departure was not observed.' :
      'Departure was not observed. Only the crossing time is available.'));
    const timeline=el('ol',null,'route-timeline');
    const stamp=time=>{const local=sgtParts(time);return (local.date!==first.date?dateLabel(local.date)+' · ':'')+local.time+' SGT';};
    const step=(title,detail)=>{
      const row=el('li',null,'route-checkpoint');
      row.append(el('strong',title),el('small',detail));timeline.append(row);
    };
    step(place ?? (drive.originRemoved?'Starting place removed':drive.origin?'Approximate starting area':'Starting place'),data.departure==null?'Departure unobserved':
      (data.observedDeparture?'Observed departure · ':'Earlier departure estimate · ')+stamp(data.departure));
    const firstFixPlace=firstFixPlaceLabel(drive,data);
    if (firstFixPlace) step('First reliable GPS location',firstFixPlace);
    if (!data.entry) step('Expressway entry','Entrance timing unobserved');
    for (const item of data.ordered) {
      if (item.kind==='entry') step('Expressway entry',
        (item.source==='confirmed-mainline'?'Observed mainline entry · ':'Mapped boundary estimate · ')+stamp(item.time));
      else step(item.gantry?.location ?? findJourneyGantry(item.id).location,
        stamp(item.time)+' · GPS-bracketed · '+amount(item.charge)+(item.segmentSeconds==null?'':' · '+
        compactDuration(item.segmentSeconds)+' from previous gantry'));
    }
    if (data.endedAt!=null) {
      const ending=driveEnding(drive,data);
      step(ending.title || 'Journey end',ending.source+(data.endpointAt==null?'':' · '+stamp(data.endpointAt)));
      if (ending.duration) root.append(el('p',ending.duration,'drive-journey-duration'));
      if (data.endpointAt!==data.endedAt)
        root.append(el('small','Drive ended · '+stamp(data.endedAt)));
    }
    root.append(timeline);
    if (drive.events.length && finishedDrive(drive) && !drive.excluded && !learning.result.route)
      root.append(button('Create journey from drive',()=>startFromDrive(drive),'lookup-action','create:'+drive.id));
    const actions=el('div',null,'lookup-actions drive-detail-actions');
    if (finishedDrive(drive) && (drive.origin || drive.zoneId)) actions.append(recordedPlaceButton(drive,'origin'));
    if (finishedDrive(drive) && (drive.destination || drive.destinationZoneId)) actions.append(recordedPlaceButton(drive,'destination'));
    if (finishedDrive(drive)) actions.append(button(drive.events.length?'Correct route assignment':'Change insights inclusion',()=>{
      const selected=drive.excluded?'exclude':drive.routeAssignment ?
        JSON.stringify([drive.routeAssignment.journeyId,drive.routeAssignment.routeId]) : 'auto';
      const options=[['auto',drive.events.length?'Automatic match':'Include in insights'],['exclude','Exclude from learning and insights'],...journeys.flatMap(journey=>
        journeyRoutes(journey).filter(route=>canAssignJourneyRoute(route,drive))
          .map(route=>[JSON.stringify([journey.id,route.routeId]),journey.name+' · '+route.routeName]))];
      if (!options.some(([value])=>value===selected)) options.push([selected,'Previously assigned route unavailable']);
      const control=selectControl(options,selected,()=>{});
      checkpointSheet('Correct route assignment',[
        el('p',drive.events.length?'Select a route with the same vehicle and recorded gantries in order.':'Exclude this drive from totals while keeping it in History.'),
        field('Route assignment',control)
      ],()=>{
        const value=control.value;
        const [journeyId,routeId]=value==='auto'||value==='exclude' ? [] : JSON.parse(value);
        return recentErp.assignRoute(drive.id,journeyId ? {journeyId,routeId} : null,value==='exclude');
      },'Save assignment');
    },'lookup-action'));
    actions.append(button('Delete drive',()=>{
      if (!window.confirm('Delete this observed drive?')) return;
      if (recentErp.deleteDrive(drive.id)) open('history');
      else showStorageFailure('Could not delete this drive on this device.');
    },'lookup-action journey-delete'));
    root.append(actions);
  }

  function startFromDrive(drive) {
    const ids=drive.events.map(event=>event.id);
    const first=drive.events[0].time;
    const hasDeparture=drive.departureSource==='observed' && Number.isFinite(drive.startedAt) && drive.startedAt<=first;
    const evidence=drive.routeEvidence;
    startEditor(null,ids,{name:ids.map(id=>findJourneyGantry(id).location).join(' → ').slice(0,64),
      mode:hasDeparture?'departure':'first',time:sgtParts(hasDeparture?drive.startedAt:first).time,
      firstSeconds:hasDeparture?Math.round((first-drive.startedAt)/1000):null,vehicle:drive.vehicle,
      originZone:drive.zoneId ?? '',timingOrigin:drive.zoneId ?? '',
      entrance:evidence?.conflict?'':evidence?.entrance ?? '',checkpoints:evidence?.conflict?[]:evidence?.checkpoints ?? [],
      intervals:drive.events.slice(1).map((event,index)=>Math.max(1,Math.round((event.time-drive.events[index].time)/1000)))},null,true);
  }

  function drawRecent(home,suggestions) {
    home.append(el('h2','Save a recent journey'));
    const entrances=new Map(entranceOptions());
    for (const [index,suggestion] of suggestions.slice(0,recentExpanded?suggestions.length:2).entries()) {
      const title=suggestion.ids.map(id=>findJourneyGantry(id).location).join(' → ');
      const card=el('article',null,'journey-card');
      card.append(el('strong',title),el('small',
        (suggestion.recurring?'Recurring '+suggestion.band.toLowerCase():suggestion.band)+' · '+suggestion.count+
        (suggestion.count===1?' recent drive':' recent drives')+' · '+(recordedPlaceLabel(suggestion.origin,suggestion.zoneId) ?? suggestion.originLabel)));
      const learning=!index || suggestion.usableDepartures ? departureLearning(suggestion.usableDepartures) : null;
      if (learning) card.append(learning);
      if (suggestion.destination || suggestion.destinationZoneId) card.append(el('small','Latest drive ended · '+
        (recordedPlaceLabel(suggestion.destination,suggestion.destinationZoneId) ?? 'Approximate ending area')));
      const evidence=suggestion.routeEvidence;
      if (evidence?.entrance && entrances.has(evidence.entrance)) card.append(el('small',entrances.get(evidence.entrance)));
      const timing=suggestion.timing;
      const summary=(timing.mode==='departure'?'Leave ':'First crossing ')+briefTime(timing.time)+' SGT';
      card.append(el('small',summary));
      const actions=el('div',null,'lookup-actions');
      actions.append(button('Review journey',()=>startEditor(null,suggestion.ids,{...suggestion.timing,timingOrigin:suggestion.zoneId ?? '',originZone:suggestion.zoneId ?? '',
          entrance:evidence?.entrance ?? '',checkpoints:evidence?.checkpoints ?? [],name:title.slice(0,64)},null,true),'lookup-action'),
        button('Dismiss',()=>{if(!recentErp.dismiss(suggestion.key))showStorageFailure('Could not save this dismissal.');},'lookup-action'));
      card.append(actions);
      home.append(card);
    }
    if (suggestions.length>2) home.append(button(recentExpanded?'Show fewer':'View more',()=>{
      recentExpanded=!recentExpanded;refresh();
    },'lookup-action'));
  }
  function refresh() {
    if (nowMode) selection=sgt(Date.now());
    if (dateInput && dateInput.value!==selection.date) dateInput.value=selection.date;
    if (timeInput && timeInput.value!==selection.time) timeInput.value=selection.time;
    if (screen==='detail' && selected) {
      updateDetail();
      root.querySelector('.lookup-now').setAttribute('aria-pressed',String(nowMode));
    }
    if (screen==='compare') updateCompare();
    if (screen==='list') updateResults?.();
  }
  function render() {
    root.replaceChildren();
    dateInput=timeInput=null;
    updateResults=null;
    const profile=journeys.find(item=>item.id===detailId);
    const title=screen==='detail'?selected.location:screen==='compare'?'Compare gantries':
      screen==='profile'?(profile?.name ?? 'Journey'):screen==='places'?'Saved places':
      screen==='planner'?'ERP planner':screen==='history'?'Drive history':screen==='routes'?'Journey routes':
      screen==='timeline'?'Route timeline':screen==='drive-detail'?'Drive details':
      screen==='editor'?(quickReview ? ['','Journey settings','Choose gantries','Review journey'][editorStep] : draft.name || 'Create journey'):'ERP pricing';
    const heading=el('h1',title);
    heading.tabIndex=-1;
    const topLevel=topLevelScreen();
    const parent=parentScreen();
    const backLabel=parent==='routes'?'‹  Journey routes':parent==='history'?'‹  Drive history':
      parent==='timeline'?'‹  Route timeline':parent==='profile'?'‹  Journey details':
      parent==='drive-detail'?'‹  Drive details':'‹  ERP pricing';
    root.append(heading);
    if (!topLevel) root.append(button(editorPreviousStep()?'‹  Previous step':backLabel,goBack,'lookup-back'));
    if (screen==='list') {
      const tabs=el('div',null,'journey-tabs');
      for (const [id,name] of [['journeys','Saved'],['gantries','Gantries']]) {
        const tab=button(name,()=>{
          listTab=id;open('list');
        },'lookup-action');
        tab.setAttribute('aria-pressed',String(screen==='list' && listTab===id));
        tabs.append(tab);
      }
      root.append(tabs);
    }
    if (screen==='list') {
      if (listTab==='journeys') drawMyJourneys(); else drawList();
    } else if (screen==='detail') drawDetail();
    else if (screen==='editor') drawEditor();
    else if (screen==='profile') drawProfile();
    else if (screen==='history') drawHistory();
    else if (screen==='planner') drawPlanner();
    else if (screen==='places') {root.append(placesRoot);savedPlaces.draw();}
    else if (screen==='routes') drawRoutes();
    else if (screen==='timeline') drawTimeline();
    else if (screen==='drive-detail') drawDriveDetail();
    else drawCompare();
    refresh();
  }
  let journeyClockMinute;
  setInterval(() => {
    if (root.hidden) return;
    const now=Date.now();
    const current=sgt(now);
    if (screen==='list' && listTab==='journeys') {
      const minute=Math.floor(now/MINUTE);
      const focused=document.activeElement;
      const key=focused?.dataset.erpFocus;
      if (minute!==journeyClockMinute && (key || !focused?.closest('.journeys-home'))) {
        journeyClockMinute=minute;
        refresh();
        if (key) [...root.querySelectorAll('[data-erp-focus]')].find(control=>control.dataset.erpFocus===key)?.focus();
      }
    } else if (screen==='planner') refreshDeparture?.();
    else if (nowMode && screen==='detail' &&
        (current.date!==selection.date || current.time!==selection.time)) refresh();
  },1000);
  return {
    journeyProfiles:()=>journeys,
    goBack,
    showSavedPlaces() { placesParent='list';open('places'); },
    placeLabel:recordedPlaceLabel,
    clearPlaceDraft() {
      savedPlaces.eraseTransient();
      if (screen==='places') savedPlaces.draw();
      if (screen==='editor') render();
    },
    showDrive(id) { activeDriveId=id;historyJourneyId=null;open('drive-detail'); },
    showFamiliarPlanner({journey,route,origin},vehicle,start) {
      openPlanner(journey,route,{...sgtParts(start),mode:'departure',origin,vehicle,routeId:route.routeId,anchorRouteId:route.routeId});
    },
    showHistory(resume=false) {
      if (resume && !historyJourneyId && (screen==='history' || screen==='drive-detail')) this.show();
      else {historyJourneyId=null;open('history');}
    },
    showJourneysDestination() {
      if (screen==='history' || screen==='drive-detail' || screen==='list' && listTab==='gantries') {listTab='journeys';open('list');}
      else this.show();
    },
    showJourneys() { listTab='journeys';open('list'); },
    refreshRecent(){
      if (root.hidden) return;
      if (screen==='list' && listTab==='journeys') refresh();
      if (['history','planner','profile','drive-detail','timeline','routes'].includes(screen)) render();
    },
    show() {
      if (!root.firstElementChild) render();
      else if (screen==='list' || screen==='detail') refresh();
      else if (['history','planner','profile','drive-detail','timeline','routes'].includes(screen)) render();
      else if (screen==='places') savedPlaces.draw();
      root.querySelector('h1')?.focus();
    },
    refreshRoads() {
      if (!root.firstElementChild) return;
      if (screen==='list' || screen==='editor') updateResults?.();
      else if (screen==='places') savedPlaces.draw();
      else if (['history','planner','profile','drive-detail'].includes(screen)) render();
      else if (selected) {
        selected=gantries().find(gantry=>gantry.id===selected.id) ?? selected;
        render();
      }
    },
  };
}
