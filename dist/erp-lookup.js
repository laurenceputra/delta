import { rateAt, VEHICLE_CLASSES } from './erp.js';
import { ERP_SNAPSHOT } from './erp-snapshot.js';

const MINUTE = 60_000;
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const DIRECTIONS = { N:'northbound', S:'southbound', E:'eastbound', W:'westbound' };
const VEHICLES = { car:'Passenger car', motorcycle:'Motorcycle', heavy:'Heavy vehicle', veryHeavy:'Very heavy vehicle' };
const amount = cents => cents == null ? 'Unavailable' : '$' + (cents / 100).toFixed(2);
const pad = number => String(number).padStart(2,'0');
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

export function createErpLookup(root, getRoads, canUse, canConfirmParked, confirmParked, activeDrive, returnToDrive, endDrive) {
  let saved = new Set();
  try {
    const stored = JSON.parse(localStorage.getItem('delta-erp-saved'));
    if (Array.isArray(stored)) saved = new Set(stored.filter(Number.isInteger));
  } catch {}
  let screen='list', selected=null, query='', savedOnly=false, nowMode=true, vehicle='car', selection=sgt(Date.now());
  let access=false, canConfirm=false, crossings=new Map(), excluded=new Set(), scheduleKey='';
  let dateInput, timeInput, quoteCard, schedule, compareBody, updateResults;
  let catalogSource, catalog=[];

  function gantries() {
    const data = getRoads();
    if (data === catalogSource && catalog.length) return catalog;
    catalogSource = data;
    const byRoad = new Map((data?.roads ?? []).map(road => [road.id,road]));
    const byChain = new Map((data?.chains ?? []).map(chain => [chain.id,chain]));
    catalog = ERP_SNAPSHOT.reviewStatus === 'approved' ? ERP_SNAPSHOT.gantries.map(gantry => {
      const road = byRoad.get(gantry.roadId);
      const ref = gantry.ref || road?.ref || '';
      const direction = DIRECTIONS[byChain.get(road?.chainId)?.travelDirection || road?.travelDirection] || '';
      const subtitle = [ref,direction || (gantry.ramp ? 'ramp' : '')].filter(Boolean).join(' ');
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
      const results=filtered();
      list.replaceChildren(...results.map(gantry => {
        const row=button(null,() => open('detail',gantry),'lookup-result');
        const name=el('span');
        name.append(el('strong',gantry.location),el('small',gantry.subtitle));
        row.append(name,el('span',saved.has(gantry.id)?'★':'›','lookup-symbol'));
        return row;
      }));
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
  function refresh() {
    if (nowMode) selection=sgt(Date.now());
    if (dateInput && dateInput.value!==selection.date) dateInput.value=selection.date;
    if (timeInput && timeInput.value!==selection.time) timeInput.value=selection.time;
    if (screen==='detail' && selected) {
      updateDetail();
      root.querySelector('.lookup-now').setAttribute('aria-pressed',String(nowMode));
    }
    if (screen==='compare') updateCompare();
  }
  function render() {
    root.replaceChildren();
    dateInput=timeInput=null;
    const heading=el('h1',screen==='detail'?selected.location:screen==='compare'?'Compare gantries':'ERP pricing');
    heading.tabIndex=-1;
    if (!access) {
      heading.textContent='ERP pricing';
      const confirmation=canConfirmParked();
      root.append(heading,el('p',confirmation ? 'ERP lookup is available while parked.' :
        'ERP lookup is available while parked. Wait for a reliable stationary GPS reading.','lookup-lock'));
      if (confirmation) root.append(button('I’m parked — browse ERP',() => {
        confirmParked();
        sync();
      },'lookup-action'));
      if (activeDrive()) {
        const note=el('p');
        note.setAttribute('role','status');
        root.append(button('Return to Drive',returnToDrive,'lookup-action'),button('I’m parked — end drive',() => {
          if (!endDrive()) note.textContent='Wait until parked to end the drive.';
        },'lookup-action'),note);
      }
      return;
    }
    if (screen!=='list') root.append(button('‹  ERP pricing',() => open('list'),'lookup-back'));
    root.append(heading);
    if (screen==='list') drawList();
    else if (screen==='detail') drawDetail();
    else drawCompare();
    refresh();
  }
  function sync() {
    if (root.hidden) return;
    const allowed=canUse();
    const confirmation=canConfirmParked();
    if (access===allowed && canConfirm===confirmation) return;
    const lookupHadFocus=root.contains(document.activeElement);
    access=allowed;
    canConfirm=confirmation;
    render();
    if (lookupHadFocus) root.querySelector('h1')?.focus();
  }
  setInterval(() => {
    if (root.hidden) return;
    sync();
    const current=sgt(Date.now());
    if (access && nowMode && screen==='detail' &&
        (current.date!==selection.date || current.time!==selection.time)) refresh();
  },1000);
  return {
    show() { access=canUse(); canConfirm=canConfirmParked(); render(); root.querySelector('h1')?.focus(); },
    refreshRoads() {
      if (root.hidden || !access) return;
      if (screen==='list') updateResults?.();
      else if (selected) {
        selected=gantries().find(gantry=>gantry.id===selected.id) ?? selected;
        render();
      }
    },
    sync,
  };
}
