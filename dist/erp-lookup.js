import { createSavedPlaces } from './erp-places.js';
import { rateAt, VEHICLE_CLASSES } from './erp.js';
import { planErp, plannerOrigins } from './erp-planner.js';
import { canAssignJourneyRoute, journeyRoutes, resolveJourneyRoute } from './erp-routes.js';
import { ERP_SNAPSHOT } from './erp-snapshot.js';
import { describeGantries, estimateInterval, journeyAlternatives, journeyOffsets, loadJourneys, observedJourneyTiming, quoteJourney,
  routeJourney, sgtParts, sgtTime, storeJourneys } from './erp-journeys.js';

const MINUTE = 60_000;
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const DIRECTIONS = { N:'northbound', S:'southbound', E:'eastbound', W:'westbound' };
const VEHICLES = { car:'Passenger car', motorcycle:'Motorcycle', heavy:'Heavy vehicle', veryHeavy:'Very heavy vehicle' };
const amount = cents => cents == null ? 'Unavailable' : '$' + (cents / 100).toFixed(2);
const pad = number => String(number).padStart(2,'0');
const baseTimeLabel = mode => mode==='entry' ? 'Mainline entry time' : mode==='departure' ? 'Departure time' : 'First crossing time';
const briefTime = time => time.endsWith(':00') && time.length===8 ? time.slice(0,5) : time;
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
function button(text, action, className) {
  const node = el('button',text,className);
  node.type = 'button';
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

export function createErpLookup(root, getRoads, recentErp, getRouteData=getRoads) {
  let saved = new Set();
  try {
    const stored = JSON.parse(localStorage.getItem('delta-erp-saved'));
    if (Array.isArray(stored)) saved = new Set(stored.filter(Number.isInteger));
  } catch {}
  let screen='list', selected=null, query='', savedOnly=false, nowMode=true, vehicle='car', selection=sgt(Date.now());
  let crossings=new Map(), excluded=new Set(), scheduleKey='';
  let dateInput, timeInput, quoteCard, schedule, compareBody, updateResults;
  let catalogSource, catalog=[];
  let listTab='journeys', journeys=loadJourneys(), draft, editorStep, editorSavedOnly=false, editorQuery='', comparison;
  const expanded=new Set();
  let recentExpanded=false, routeJourneyId=null, editingRoute=null, planning=null;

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
  const savedPlaces=createSavedPlaces(placesRoot,recentErp,getRouteData);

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
  function open(next, gantry=null) {
    if (screen==='places' && next!=='places') savedPlaces.cancel();
    screen=next;
    selected=gantry;
    render();
    root.scrollTop=0;
    root.querySelector('h1')?.focus();
  }
  function drawList() {
    const list=el('div',null,'lookup-list');
    const search=el('input');
    search.type='search';
    search.value=query;
    search.placeholder='Search gantry, expressway or direction';
    updateResults = () => {
      const results=filtered().sort((a,b)=>a.ref.localeCompare(b.ref) ||
        Number(!!a.ramp)-Number(!!b.ramp) || a.travelDirection.localeCompare(b.travelDirection) ||
        (a.routeMetres??Infinity)-(b.routeMetres??Infinity) || a.location.localeCompare(b.location));
      const expressways=Map.groupBy(results,gantry=>gantry.ref || 'Other roads');
      const sections=[];
      for (const [ref,entries] of expressways) {
        const section=el('details');
        section.open=expanded.has(ref) || !!query.trim();
        section.addEventListener('toggle',()=>{
          if (query.trim()) return;
          if (section.open) expanded.add(ref); else expanded.delete(ref);
        });
        section.append(el('summary',ref));
        for (const [direction,group] of Map.groupBy(entries,g=>g.ramp?'Ramps':DIRECTIONS[g.travelDirection] || 'Other approaches')) {
          section.append(el('h3',direction));
          section.append(...group.map(gantry=>describedRow(gantry)));
        }
        sections.push(section);
      }
      list.replaceChildren(...sections);
      if (!results.length) list.append(el('p','No gantries match your search.','lookup-empty'));
    };
    search.addEventListener('input',() => {query=search.value;updateResults();});
    root.append(field('Search gantries',search));
    if (saved.size) {
      const actions=el('div',null,'lookup-actions');
      const toggle=button('Saved only',() => {
        savedOnly=!savedOnly;
        toggle.setAttribute('aria-pressed',String(savedOnly));
        updateResults();
      },'lookup-action');
      toggle.setAttribute('aria-pressed',String(savedOnly));
      actions.append(toggle,button('Compare saved gantries',() => open('compare'),'lookup-action'));
      root.append(actions);
    } else savedOnly=false;
    root.append(list);
    updateResults();
  }
  function drawDetail() {
    const heading=el('div',null,'lookup-subheading');
    heading.append(el('p',selected.subtitle));
    const save=button('',() => {
      if (saved.has(selected.id)) saved.delete(selected.id); else saved.add(selected.id);
      try { localStorage.setItem('delta-erp-saved',JSON.stringify([...saved])); } catch {}
      updateSave();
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
      if (saved.has(gantry.id)) saved.delete(gantry.id); else saved.add(gantry.id);
      try { localStorage.setItem('delta-erp-saved',JSON.stringify([...saved])); } catch {}
      if (screen==='list') refresh();
      else update();
    },'lookup-star');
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
    const detail=button(null,()=>open('detail',gantry),'lookup-result');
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
  function appendObservedStats(card, rows) {
    for (const row of rows) for (const [label,stats] of [
      ['From departure',row.departure],['From confirmed mainline',row.entry],['From previous gantry',row.interval]]) {
      if (!stats) continue;
      card.append(el('small',findJourneyGantry(row.id).location+' · '+label+' · '+stats.count+' observed · '+
        (stats.median==null?'':duration(stats.median,true)+' typical · ')+
        duration(stats.min,true)+'–'+duration(stats.max,true)));
    }
  }

  function routeStats(journey, profiles=journeys) {
    const saved=profiles.find(item=>item.id===journey.id);
    const context=saved && journey.routeId ? {journeys:profiles,routeId:journey.routeId} : null;
    return recentErp.timings(journey.gantries,journey.vehicle,journey.timingOrigin,Date.now(),context);
  }

  function journeyTiming(journey, profiles=journeys) {
    return journey.timingSource==='observed' ? observedJourneyTiming(journey,routeStats(journey,profiles)) :
      {offsets:journeyOffsets(journey),source:'Manual timing'};
  }

  function previewDraftTiming() {
    const original=journeys.find(item=>item.id===draft.id);
    const edit={...draft,id:draft.id ?? 'draft',routeId:draft.routeId ?? (draft.id ?? 'draft')+':primary'};
    const profile=editingRoute?.alternative ? {...original,alternatives:[
      ...(original.alternatives ?? []).filter(item=>item.routeId!==edit.routeId),edit
    ]} : edit;
    return journeyTiming(edit,[...journeys.filter(item=>item.id!==profile.id),profile]);
  }

  function drawMyJourneys() {
    const home=el('div');
    root.append(el('p','The date applies to saved journeys and gantries. Time and vehicle apply to saved gantry rates.'),
      timingControls(true),button('Create journey',()=>startEditor(),'lookup-action'),
      button('Drive history',()=>open('history'),'lookup-action'),
      button('Saved places',()=>open('places'),'lookup-action'));
    root.append(home);
    updateResults=()=>{
      home.replaceChildren(el('h2','Saved journeys'));
      for (const journey of journeys) {
        const start=sgtTime(selection.date,journey.time);
        const primary=journeyRoutes(journey)[0];
        const timing=journeyTiming(primary);
        const quote=quoteJourney(ERP_SNAPSHOT,gantries(),journey,start,timing.offsets);
        const alternatives=journeyAlternatives(ERP_SNAPSHOT,gantries(),journey,start,timing.offsets);
        const card=el('article',null,'journey-card');
        const detail=el('div');
        detail.append(el('strong',journey.name),el('small',
          VEHICLES[journey.vehicle]+' · '+(journey.mode==='departure'?'Leaves ':journey.mode==='entry'?'Mainline entry ':'First crossing ')+
          briefTime(journey.time)+' SGT'+repeatLabel(journey.days)),el('small',timing.source));
        const summary=el('div');
        summary.append(detail,el('strong',amount(quote.total)));
        card.append(summary);
        appendObservedStats(card,routeStats(journey));
        const next=alternatives.find(option=>option.time>start && option.saving>0);
        if (next && quote.total!=null) card.append(el('small',amount(quote.total-next.total)+
          ' less from '+briefTime(sgtParts(next.time).time)+' SGT'));
        const actions=el('div',null,'lookup-actions');
        actions.append(button('Compare',()=>openJourney(primary),'lookup-action'),
          button('Edit',()=>startEditor(journey),'lookup-action'),
          button('Plan',()=>openPlanner(journey),'lookup-action'),
          button('Manage routes',()=>{routeJourneyId=journey.id;open('routes');},'lookup-action'));
        card.append(actions);
        home.append(card);
      }
      if (!journeys.length) home.append(el('p','Save a journey to check its ERP total.'));
      drawRecent(home);
      home.append(el('h2','Saved gantries'));
      const favourites=gantries().filter(gantry=>saved.has(gantry.id));
      if (!favourites.length) home.append(el('p','Star gantries to see their rates here.'));
      else {
        const list=el('div',null,'lookup-list');
        list.append(...favourites.map(gantry=>describedRow(gantry,true)));
        home.append(list);
        const mainline=favourites.filter(gantry=>!gantry.ramp && gantry.chainId && Number.isFinite(gantry.routeMetres));
        for (const entries of Map.groupBy(mainline,gantry=>gantry.chainId).values()) {
          if (entries.length<2) continue;
          const route=routeJourney(entries);
          home.append(button('Create journey from saved gantries · '+entries[0].subtitle,
            ()=>startEditor(null,route.gantries.map(gantry=>gantry.id)),'lookup-action'));
        }
        home.append(button('Compare saved gantries',()=>open('compare'),'lookup-action'));
      }
    };
  }
  const weekdays=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  function repeatLabel(days) {
    return days?.length ? ' · '+days.map(day=>weekdays[day]).join(', ') : '';
  }
  function startEditor(journey=null, ids=[], timing=null, route=null) {
    editingRoute=route;
    draft=journey ? structuredClone(journey) : {
      id:null,name:'',vehicle,mode:'departure',time:selection.time,days:[],
      gantries:[],firstSeconds:null,intervals:[],
    };
    if (route?.alternative) draft={...draft,...structuredClone(route.value),alternatives:undefined};
    editorStep=1;
    editorSavedOnly=false;
    editorQuery='';
    if (!journey) setDraftGantries(ids,!timing);
    if (timing) Object.assign(draft,timing);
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
    draft.gantries=sorted.map(g=>g.id);
    draft.intervals=sorted.slice(1).map((g,index)=>
      oldIntervals.get(sorted[index].id+':'+g.id) ?? estimateInterval(sorted[index],g));
  }
  function editorProgress(title) {
    root.append(el('p','Step '+editorStep+' of 3','journey-step'));
    const progress=el('progress');
    progress.max=3;
    progress.value=editorStep;
    progress.setAttribute('aria-label','Journey editor progress');
    root.append(progress,el('h2',title));
  }
  function drawEditor() {
    if (editorStep===1) {
      editorProgress('Journey details');
      const name=input('text',editingRoute ? draft.routeName : draft.name,value=>{if(editingRoute) draft.routeName=value.trim();else draft.name=value.trim();});
      name.maxLength=64;
      const controls=el('div',null,'journey-fields');
      controls.append(field(editingRoute?'Route name':'Journey name',name),field('Vehicle',selectControl(Object.entries(VEHICLES),draft.vehicle,value=>{draft.vehicle=value;})),
        field('Time is based on',selectControl([['departure','Departure'],['entry','Confirmed mainline entry'],['first','First gantry crossing']],draft.mode,value=>{draft.mode=value;})));
      if (editingRoute) {
        const settings=recentErp.settings();
        const zones=[['','Any starting zone'],...settings.zones.map(zone=>[zone.id,zone.name])];
        if (draft.originZone && !settings.zones.some(zone=>zone.id===draft.originZone)) zones.push([draft.originZone,'Deleted starting zone']);
        const entrances=entranceOptions();
        if (draft.entrance && !entrances.some(([id])=>id===draft.entrance)) entrances.push([draft.entrance,'Unavailable entrance']);
        const latest=recentErp.history().filter(drive=>drive.routeEvidence?.checkpoints?.length || drive.routeEvidence?.entrance);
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
        editorStep=2;render();root.scrollTop=0;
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
      const next=button('Continue',()=>{editorStep=3;render();root.scrollTop=0;},'primary-button journey-primary');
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
        choices.replaceChildren(...matches.map(gantry=>{
          const label=el('label',null,'journey-choice');
          const checkbox=el('input');
          checkbox.type='checkbox';
          checkbox.checked=draft.gantries.includes(gantry.id);
          checkbox.addEventListener('change',()=>{
            setDraftGantries(checkbox.checked?[...draft.gantries,gantry.id]:draft.gantries.filter(id=>id!==gantry.id));
            refill();
            choices.querySelector('[data-gantry="'+gantry.id+'"]')?.focus();
          });
          checkbox.dataset.gantry=gantry.id;
          label.append(checkbox,el('span',gantry.location+' · '+gantry.subtitle));
          return label;
        }));
        if (!matches.length) choices.append(el('p','No matching gantries.','lookup-empty'));
      };
      search.addEventListener('input',()=>{editorQuery=search.value;refill();});
      const toggle=button('Saved only',()=>{
        editorSavedOnly=!editorSavedOnly;
        toggle.setAttribute('aria-pressed',String(editorSavedOnly));refill();
      },'lookup-action');
      toggle.setAttribute('aria-pressed',String(editorSavedOnly));
      root.append(selectedList,message,field('Find gantries',search),toggle,choices,next);
      refill();
      return;
    }
    editorProgress('Set timing');
    const message=el('p');
    message.setAttribute('role','status');
    const baseLabel=baseTimeLabel(draft.mode);
    const timing=el('div',null,'lookup-controls');
    const repeat=draft.days.length===0?'none':draft.days.length===7?'daily':
      draft.days.join(',')==='1,2,3,4,5'?'weekdays':'custom';
    const options=[['none','Once'],['weekdays','Weekdays'],['daily','Every day']];
    if (repeat==='custom') options.push(['custom',draft.days.map(day=>weekdays[day]).join(', ')]);
    const editStart=button(draft.time,()=>timingSheet(baseLabel,null),'lookup-action');
    editStart.setAttribute('aria-label',baseLabel+' · '+draft.time);
    timing.append(field(baseLabel,editStart),
      field('Repeat',selectControl(options,repeat,value=>{
        if (value==='daily') draft.days=[0,1,2,3,4,5,6];
        else if (value==='weekdays') draft.days=[1,2,3,4,5];
        else if (value==='none') draft.days=[];
      })));
    const zones=recentErp.settings().zones;
    timing.append(field('Comparison timing',selectControl([['manual','Manual'],['observed','Automatic · observed drives']],
      draft.timingSource ?? 'manual',value=>{draft.timingSource=value;render();})));
    if(draft.timingSource==='observed') {
      const origins=[['','Automatic matching'],...zones.map(zone=>[zone.id,zone.name])];
      if(draft.timingOrigin && !zones.some(zone=>zone.id===draft.timingOrigin)) origins.push([draft.timingOrigin,'Deleted starting zone']);
      timing.append(field('Timing origin',selectControl(origins,draft.timingOrigin ?? '',value=>{draft.timingOrigin=value;render();})));
      timing.append(el('small',previewDraftTiming().source+' · Three reliable observations required for each duration.'));
    }
    root.append(timing,el('h3',draft.timingSource==='observed'?'Manual fallback timeline':'Journey timeline'));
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
    root.append(timeline,message,button('Save journey',()=>{
      if (!previewDraftTiming().offsets.length) {message.textContent='Set the missing travel times.';return;}
      if (!draft.time) {message.textContent='Choose a Singapore time.';return;}
      const id=draft.id ?? crypto.randomUUID();
      let final={...draft,id,routeId:draft.routeId ?? id+':primary'};
      if (editingRoute?.alternative) {
        const original=journeys.find(item=>item.id===draft.id);
        const {id,name,alternatives,...value}=draft;
        final={...original,alternatives:[...(original.alternatives ?? []).filter(item=>item.routeId!==value.routeId),value]};
      }
      const next=journeys.some(j=>j.id===final.id) ? journeys.map(j=>j.id===final.id?final:j) : [...journeys,final];
      if (!storeJourneys(next)) {message.textContent='This device could not save the journey.';return;}
      journeys=next;open(editingRoute?'routes':'list');
    },'primary-button journey-primary'));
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
  function openPlanner(journey) {
    planning={journey,date:selection.date,time:journey.time,origin:journey.originZone || journey.timingOrigin || '',
      vehicle:journey.vehicle,mode:journey.mode==='first'?'first':'departure'};
    open('planner');
  }

  function drawPlanner() {
    const {journey}=planning;
    const results=el('div');
    const controls=el('div',null,'lookup-controls');
    const update=(key,value)=>{planning[key]=value;showResults();};
    const time=input('time',planning.time,value=>update('time',value));
    time.step=1;
    const anchorLabel=el('span',baseTimeLabel(planning.mode)+' · SGT');
    const timeField=el('label',null,'lookup-field');
    timeField.append(anchorLabel,time);
    const zones=recentErp.settings().zones;
    const availableOrigins=()=>[['','No saved origin'],...zones.map(zone=>[zone.id,zone.name]),
      ...plannerOrigins(journey,journeys,recentErp.planningHistory(),planning.vehicle).map(group=>[group.id,
        'Approximate starting area · '+dateLabel(sgtParts(group.drives[0].startedAt ?? group.drives[0].events[0].time).date)+
        ' · '+group.drives.length+' drives'])];
    const offers=availableOrigins();
    if (!offers.some(([id])=>id===planning.origin)) planning.origin='';
    controls.append(field('Date · SGT',input('date',planning.date,value=>update('date',value))),timeField,
      field('Timing starts at',selectControl([['departure','Departure'],['first','First gantry crossing']],planning.mode,value=>{
        anchorLabel.textContent=baseTimeLabel(value)+' · SGT';update('mode',value);
      })),
      field('Starting zone',selectControl(offers,planning.origin,value=>update('origin',value))),
      field('Vehicle',selectControl(Object.entries(VEHICLES),planning.vehicle,value=>{planning.vehicle=value;render();})));
    root.append(el('h2',journey.name),controls,results);
    function showResults() {
      results.replaceChildren();
      const start=sgtTime(planning.date,planning.time);
      if (!Number.isFinite(start)) {results.append(el('p','Choose a valid Singapore date and time.'));return;}
      if (planning.mode==='departure' && !planning.origin)
        results.append(el('p','Choose a saved starting zone to use observed departure times.'));
      const plans=planErp({snapshot:ERP_SNAPSHOT,catalog:gantries(),journey,journeys,
        drives:recentErp.planningHistory(),...planning,start});
      const priceRange=price=>price.min===price.max ? amount(price.min) : amount(price.min)+'–'+amount(price.max);
      const timeRange=row=>duration(Math.round(row.min),true)+'–'+duration(Math.round(row.max),true);
      const when=at=>{
        const local=sgtParts(at);
        return (local.date===planning.date?'':dateLabel(local.date)+' · ')+local.time+' SGT';
      };
      for (const result of plans) {
        const card=el('article',null,'journey-card planner-route');
        card.append(el('h3',result.route.routeName),el('small',result.count+' observed drives · '+result.cohort));
        if (!result.comparableOrigin) card.append(el('p','This route does not share the selected timing origin.'));
        const detail=el('details',null,'planner-options');
        detail.append(el('summary','Rates and crossing times'));
        if (result.count) {
          const price=result.baseline.price;
          const last=result.gantryTimes.at(-1);
          card.append(el('p',!price ? 'No verified total at this time.' :
            result.baseline.verified<result.count ? result.baseline.verified+' of '+result.count+' totals verified · '+priceRange(price) :
            (price.median==null?'Estimated ERP ':'Typical ERP '+amount(price.median)+' · ')+priceRange(price)));
          if (last?.median!=null) card.append(el('small',duration(last.median,true)+' typical to last gantry'));
          else if (last?.count) card.append(el('small',timeRange(last)+' to last gantry'));
          const offer=result.firstCheaper;
          if (offer) card.append(el('p','Earliest supported cheaper time · '+when(offer.time)+' · '+
            offer.cheaper+' of '+result.count+' drives cheaper · typical saving '+amount(offer.savings.median)));
          else card.append(el('small','No supported cheaper time in the next hour.'));
          for (const [index,row] of result.gantryTimes.entries()) {
            const lastGantry=index===result.gantryTimes.length-1;
            const band=row.centralLow==null ? '' : ' · middle 60% '+
              duration(Math.round(row.centralLow),true)+'–'+duration(Math.round(row.centralHigh),true);
            detail.append(el('small',findJourneyGantry(row.id).location+(lastGantry?' · last gantry':'')+' · '+
              (row.median==null?'':duration(Math.round(row.median),true)+' typical · ')+timeRange(row)+band+' · '+
              when(start+row.min*1000)+'–'+when(start+row.max*1000)));
          }
          detail.append(el('h4','Nearby observed estimates'));
          for (const option of result.options) {
            const summary=option.price ? (option.verified < result.count ? option.verified+' of '+result.count+' verified · ' : '')+
              priceRange(option.price) : 'Rates unavailable';
            const frequency=option.cheaper==null ? '' : ' · '+option.cheaper+' of '+result.count+' drives cheaper';
            detail.append(el('p',when(option.time)+' · '+summary+frequency));
          }
        } else card.append(el('p','No comparable observed drives.'));
        if(result.manual) {
          card.append(el('small','Manual schedule estimate · '+amount(result.manual.total)));
          detail.append(el('h4','Manual schedule'));
          for (const crossing of result.manual.crossings)
            detail.append(el('small',(crossing.gantry?.location ?? 'Gantry')+' · '+when(crossing.time)));
          for (const option of result.manualOptions) detail.append(el('small',when(option.time)+' · '+amount(option.total)));
          if(result.manualCheaper) detail.append(el('p','First cheaper time in the manual schedule · '+
            when(result.manualCheaper.time)+' · '+amount(result.manualCheaper.total)));
        }
        if (result.count || result.manual) card.append(detail);
        results.append(card);
      }
      const comparable=plans.every(plan=>plan.count>=3 && plan.baseline.verified===plan.count &&
        plan.cohortKey && plan.cohortKey===plans[0].cohortKey);
      if (plans.length>1 && comparable && (planning.origin || planning.mode==='first')) {
        const priced=[...plans].sort((a,b)=>a.baseline.price.median-b.baseline.price.median);
        const [best,next]=priced;
        if (best.baseline.price.max<next.baseline.price.min)
          results.prepend(el('p',best.route.routeName+' had a typical ERP total '+amount(next.baseline.price.median-best.baseline.price.median)+
            ' lower than '+next.route.routeName+' across comparable observed drives.'));
      }
    }
    showResults();
  }

  function openJourney(journey) {
    comparison={journey,date:selection.date,time:journey.time,...journeyTiming(journey)};
    open('journey');
  }
  function drawJourney() {
    const {journey}=comparison;
    const start=sgtTime(comparison.date,comparison.time);
    const quote=quoteJourney(ERP_SNAPSHOT,gantries(),journey,start,comparison.offsets);
    const startControls=el('div',null,'lookup-controls');
    const time=input('time',comparison.time,value=>{comparison.time=value;render();});
    time.step=1;
    startControls.append(field('Date · SGT',input('date',comparison.date,value=>{comparison.date=value;render();})),
      field(baseTimeLabel(journey.mode),time));
    const changes=el('div',null,'lookup-actions');
    const move=delta=>{
      const next=sgtParts(start+delta);
      Object.assign(comparison,next);
      render();
    };
    changes.append(button('−5 min',()=>move(-300_000),'lookup-action'),button('+5 min',()=>move(300_000),'lookup-action'));
    root.append(el('p',VEHICLES[journey.vehicle]+' · '+comparison.source+' · Temporary comparison'),startControls,changes);
    const rows=el('div',null,'lookup-list');
    for (const [index,crossing] of quote.crossings.entries()) {
      const local=sgtParts(crossing.time);
      const gantry=crossing.gantry ?? findJourneyGantry(crossing.id);
      const edit=input('time',local.time,value=>{
        const at=sgtTime(local.date,value), offset=(at-start)/1000;
        const offsets=comparison.offsets;
        if (!Number.isFinite(offset) || offset<0 || index===0 && journey.mode==='first' ||
            index>0 && offset<=offsets[index-1] || index<offsets.length-1 && offset>=offsets[index+1]) {
          edit.value=local.time;
          edit.setCustomValidity('Keep crossing times in journey order.');
          edit.reportValidity();return;
        }
        offsets[index]=offset;render();
      },'Crossing time for '+gantry.location);
      edit.step=1;
      if (index===0 && journey.mode==='first') edit.disabled=true;
      const row=el('div',null,'lookup-comparison-row');
      row.append(el('strong',gantry.location+(local.date!==comparison.date?' · '+dateLabel(local.date):'')),
        edit,el('strong',amount(crossing.cents)));
      rows.append(row);
    }
    const summary=el('div',null,'lookup-total');
    summary.append(el('strong','Estimated total'),el('strong',amount(quote.total),'lookup-total-amount'));
    root.append(rows,summary);
    const alternatives=journeyAlternatives(ERP_SNAPSHOT,gantries(),journey,start,comparison.offsets);
    if (alternatives.length) {
      root.append(el('h2','Start time options'));
      const list=el('div',null,'lookup-list');
      const displayOptions=[...alternatives.filter(option=>option.time>=start),
        ...alternatives.filter(option=>option.time<start).reverse()];
      for (const alternative of displayOptions) {
        const current=alternative.time===start;
        const row=button(null,()=>move(alternative.time-start),'lookup-result');
        const time=el('span');
        time.append(el('strong',briefTime(sgtParts(alternative.time).time)+' SGT'));
        if (current) time.append(el('small','Selected start'));
        else if (alternative.saving>0) time.append(el('small',amount(alternative.saving)+' less'));
        else if (alternative.saving<0) time.append(el('small',amount(-alternative.saving)+' more'));
        row.setAttribute('aria-pressed',String(current));
        row.append(time,el('strong',amount(alternative.total)));
        list.append(row);
      }
      root.append(list);
    }
  }
  function drawRoutes() {
    const journey=journeys.find(item=>item.id===routeJourneyId);
    if (!journey) return;
    const routes=journeyRoutes(journey);
    const entrances=new Map(entranceOptions());
    root.append(el('h2',journey.name),button('Add alternative route',()=>{
      const {alternatives,...base}=routes[0];
      startEditor(journey,[],null,{alternative:true,value:{...base,routeId:crypto.randomUUID(),
        routeName:'',originZone:'',entrance:'',checkpoints:[]}});
    },'lookup-action'));
    for (const [index,route] of routes.entries()) {
      const card=el('article',null,'journey-card');
      const matches=recentErp.history().filter(drive=>resolveJourneyRoute(journeys,drive).route?.routeId===route.routeId);
      card.append(el('strong',route.routeName),el('small',matches.length+' matched drives'),
        el('small',route.gantries.map(id=>findJourneyGantry(id).location).join(' → ')),
        el('small',[route.entrance && (entrances.get(route.entrance) ?? 'Unavailable entrance'),route.checkpoints.join(' → ')].filter(Boolean).join(' · ') || 'No route checkpoints set'));
      appendObservedStats(card,routeStats(route));
      const actions=el('div',null,'lookup-actions');
      actions.append(button('Compare route',()=>openJourney(route),'lookup-action'),
        button('Edit route',()=>startEditor(index ? journey : {...journey,routeId:route.routeId,routeName:route.routeName},
          [],null,{alternative:!!index,value:route}),'lookup-action'));
      if (index) actions.append(button('Remove route',()=>{
        if (!window.confirm('Remove this alternative route?')) return;
        const next=journeys.map(item=>item.id===journey.id ? {...item,alternatives:item.alternatives.filter(option=>option.routeId!==route.routeId)} : item);
        if (storeJourneys(next)) {journeys=next;render();}
      },'lookup-action'));
      card.append(actions);root.append(card);
    }
  }

  function drawHistory() {
    const drives=recentErp.history();
    const zones=recentErp.settings().zones;
    if (!drives.length) root.append(el('p','No observed drives on this device.'));
    for (const drive of drives) {
      const first=sgtParts(drive.events[0].time);
      const card=el('article',null,'journey-card');
      const origin=zones.find(zone=>zone.id===drive.zoneId)?.name ?? (drive.origin?'Approximate origin':'Origin unrecorded');
      card.append(el('strong',dateLabel(first.date)+' · '+first.time+' SGT'),
        el('small',VEHICLES[drive.vehicle]+' · '+origin),
        el('small',drive.startedAt==null?'Departure unobserved':
          (drive.departureSource==='observed'?'Observed departure ':'Earlier departure estimate ')+sgtParts(drive.startedAt).time+' SGT'));
      for (const [index,event] of drive.events.entries()) {
        const detail=[sgtParts(event.time).time+' SGT','GPS-bracketed'];
        if(drive.departureSource==='observed' && event.time>=drive.startedAt) detail.push(duration(Math.round((event.time-drive.startedAt)/1000),true)+' from departure');
        if(event.entry?.source==='confirmed-mainline') detail.push(duration(Math.round((event.time-event.entry.time)/1000),true)+' from confirmed mainline');
        if(event.entry?.source==='estimated-boundary' || event.entry?.estimatedBoundaryAt)
          detail.push('Mapped entry estimate '+sgtParts(event.entry.estimatedBoundaryAt ?? event.entry.time).time+' SGT');
        if(index) detail.push(duration(Math.round((event.time-drive.events[index-1].time)/1000),true)+' from previous gantry');
        card.append(el('strong',findJourneyGantry(event.id).location),el('small',detail.join(' · ')));
      }
      const match=resolveJourneyRoute(journeys,drive);
      const selected=drive.excluded?'exclude':drive.routeAssignment ?
        JSON.stringify([drive.routeAssignment.journeyId,drive.routeAssignment.routeId]) : 'auto';
      const options=[['auto','Automatic match'],['exclude','Exclude from route timing'],...journeys.flatMap(journey=>
        journeyRoutes(journey).filter(route=>canAssignJourneyRoute(route,drive))
          .map(route=>[JSON.stringify([journey.id,route.routeId]),journey.name+' · '+route.routeName]))];
      if (!options.some(([value])=>value===selected)) options.push([selected,'Previously assigned route unavailable']);
      card.append(el('small',drive.excluded?'Excluded from route timing':match.route ?
        match.journey.name+' · '+match.route.routeName+' · '+match.source :
        match.status==='ambiguous'?'Route ambiguous':'Route unmatched'),
        field('Route assignment',selectControl(options,selected,value=>{
          const [journeyId,routeId]=value==='auto'||value==='exclude' ? [] : JSON.parse(value);
          recentErp.assignRoute(drive.id,journeyId ? {journeyId,routeId} : null,value==='exclude');
        })));
      card.append(button('Delete drive',()=>{
        if(window.confirm('Delete this observed drive?')) recentErp.deleteDrive(drive.id);
      },'lookup-action'));
      root.append(card);
    }
  }

  function drawRecent(home) {
    const suggestions=recentErp.suggestions(journeys);
    if (!suggestions.length) return;
    home.append(el('h2','Recent journeys'));
    const entrances=new Map(entranceOptions());
    for (const suggestion of suggestions.slice(0,recentExpanded?suggestions.length:2)) {
      const title=suggestion.ids.map(id=>findJourneyGantry(id).location).join(' → ');
      const card=el('article',null,'journey-card');
      card.append(el('strong',title),el('small',
        (suggestion.recurring?'Recurring '+suggestion.band.toLowerCase():suggestion.band)+' · '+suggestion.count+
        (suggestion.count===1?' recent drive':' recent drives')+' · '+suggestion.originLabel));
      const evidence=suggestion.routeEvidence;
      if (evidence?.entrance && entrances.has(evidence.entrance)) card.append(el('small',entrances.get(evidence.entrance)));
      const timing=suggestion.timing;
      const summary=(timing.mode==='departure'?'Leave ':'First crossing ')+briefTime(timing.time)+' SGT';
      card.append(el('small',summary));
      if (timing.intervals.length) {
        const intervals=timing.intervals.slice(0,3).map(seconds=>duration(seconds,true)).join(' · ');
        card.append(el('small',(suggestion.recurring?'Typical intervals ':'Observed intervals ')+intervals+
          (timing.intervals.length>3?' …':'')));
      }
      appendObservedStats(card,suggestion.stats);
      const actions=el('div',null,'lookup-actions');
      actions.append(button('Create journey',()=>startEditor(null,suggestion.ids,{...suggestion.timing,timingOrigin:suggestion.zoneId ?? '',originZone:suggestion.zoneId ?? '',
          entrance:evidence?.entrance ?? '',checkpoints:evidence?.checkpoints ?? [],name:title.slice(0,64)}),'lookup-action'),
        button('Dismiss',()=>recentErp.dismiss(suggestion.key),'lookup-action'));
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
    const title=screen==='detail'?selected.location:screen==='compare'?'Compare gantries':
      screen==='places'?'Saved places':screen==='planner'?'ERP planner':screen==='history'?'Drive history':screen==='routes'?'Journey routes':screen==='editor'?(draft.name || 'Create journey'):screen==='journey'?comparison.journey.name:'ERP pricing';
    const heading=el('h1',title);
    heading.tabIndex=-1;
    if (screen!=='list') root.append(button(screen==='editor' && editorStep>1?'‹  Previous step':'‹  ERP pricing',()=>{
      if (screen==='editor' && editorStep>1) {editorStep--;render();root.scrollTop=0;}
      else open(screen==='editor' && editingRoute?'routes':'list');
    },'lookup-back'));
    root.append(heading);
    if (screen==='list') {
      const tabs=el('div',null,'journey-tabs');
      for (const [id,name] of [['journeys','My journeys'],['gantries','All gantries']]) {
        const tab=button(name,()=>{listTab=id;open('list');},'lookup-action');
        tab.setAttribute('aria-pressed',String(listTab===id));
        tabs.append(tab);
      }
      root.append(tabs);
      if (listTab==='journeys') drawMyJourneys(); else drawList();
    } else if (screen==='detail') drawDetail();
    else if (screen==='editor') drawEditor();
    else if (screen==='journey') drawJourney();
    else if (screen==='history') drawHistory();
    else if (screen==='planner') drawPlanner();
    else if (screen==='places') {root.append(placesRoot);savedPlaces.draw();}
    else if (screen==='routes') drawRoutes();
    else drawCompare();
    refresh();
  }
  setInterval(() => {
    if (root.hidden) return;
    const current=sgt(Date.now());
    if (nowMode && (screen==='detail' || screen==='list' && listTab==='journeys') &&
        (current.date!==selection.date || current.time!==selection.time)) refresh();
  },1000);
  return {
    journeyProfiles:()=>journeys,
    showSavedPlaces() { open('places'); },
    showJourneys() { listTab='journeys';open('list'); },
    refreshRecent(){
      if (!recentErp.settings().origins) {
        savedPlaces.eraseTransient();
        if (screen==='places') savedPlaces.draw();
      }
      if (root.hidden) return;
      if (screen==='list' && listTab==='journeys') refresh();
      if (screen==='history' || screen==='planner') render();
    },
    show() {
      if (!root.firstElementChild) render();
      else if (screen==='list' || screen==='detail') refresh();
      else if (screen==='planner') render();
      else if (screen==='places') savedPlaces.draw();
      root.querySelector('h1')?.focus();
    },
    refreshRoads() {
      if (!root.firstElementChild) return;
      if (screen==='list') updateResults?.();
      else if (selected) {
        selected=gantries().find(gantry=>gantry.id===selected.id) ?? selected;
        render();
      }
    },
  };
}
