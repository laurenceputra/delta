import { distanceM } from './engine.js';
import { ERP_SNAPSHOT } from './erp-snapshot.js';

const MINUTE = 60_000;
const DAY = 1440;
const OFFSET = 480;
export const PARKING_RADIUS_M = 600;
export const PARKING_REFRESH_MS = 30_000;

function singaporeDay(day) {
  const local = new Date(day * DAY * MINUTE);
  return { date:local.toISOString().slice(0,10), weekday:(local.getUTCDay()+6)%7 };
}

function dayIndexes(day, calendar) {
  const {date,weekday} = singaporeDay(day);
  if (date < calendar.from || date > calendar.through) return [0,1,2,3,4,5,6];
  return [calendar.holidays.includes(date) ? 6 : weekday];
}

function validAccess(rules, from, to, arriving) {
  if (rules == null) return true;
  if (rules.some(rule => rule.closed && from < rule.to && to > rule.from)) return false;
  const open = rules.filter(rule => !rule.closed);
  if (rules.length && !open.length) return true;
  return open.some(rule => from >= rule.from && to <= rule.to &&
    (!arriving || rule.lastEntry == null || from < rule.lastEntry));
}

function schedules(listing, indexes) {
  return indexes.map(index => listing.schedule?.[listing.schedule.length===1 ? 0 : index] ?? []);
}

function effectiveBand(bands, minute) {
  const matches = bands.flatMap(band => {
    const shift = minute < band.from ? DAY : 0;
    return minute+shift >= band.from && minute+shift < band.to ?
      [{ ...band, from:band.from-shift, to:band.to-shift }] : [];
  });
  return matches.length === 1 ? matches[0] : null;
}

function sameBand(a,b) {
  return a?.from === b?.from && a?.to === b?.to && JSON.stringify(a?.rule) === JSON.stringify(b?.rule);
}

function parkingTime(now, calendar) {
  const absolute = now+OFFSET*MINUTE;
  const day = Math.floor(absolute/(MINUTE*DAY));
  const start = (absolute-day*DAY*MINUTE)/MINUTE;
  return { day,start,end:start+60,indexes:dayIndexes(day,calendar),calendar };
}

function hasAccess(listing, {day,start,indexes,calendar}, through) {
  if (listing.excluded || listing.closesOn && singaporeDay(day + Math.max(0,Math.ceil(through/DAY)-1)).date >= listing.closesOn)
    return false;
  const accessIndex = index => index < 5 ? 0 : index-4;
  // Check each local calendar day occupied by the stay, not just arrival.
  for (let offset=0;offset*DAY<through;offset++) {
    const from = offset===0 ? start : 0;
    const to = Math.min(through-offset*DAY,DAY);
    const days = offset===0 ? indexes : dayIndexes(day+offset,calendar);
    const previous = dayIndexes(day+offset-1,calendar);
    if (days.some(index => !validAccess(listing.access?.[accessIndex(index)],from,to,offset===0)) ||
        schedules(listing,days).some(bands => bands.some(band=>band.closed &&
          (from < band.to && to > band.from || from < band.to-DAY && to > band.from-DAY))) ||
        schedules(listing,previous).some(bands => bands.some(band=>band.closed &&
          from < band.to-DAY && to > band.from-DAY))) return false;
  }
  return true;
}

// Access is time-sensitive even while the presentation of rates is held.
export function parkingAccessAt(now, calendar = ERP_SNAPSHOT) {
  const time = parkingTime(now,calendar);
  return listing => hasAccess(listing,time,time.end);
}

// An initial quote is for the entire next 60 elapsed minutes, not a rate
// selected just at the entry instant. Absent billing instructions, never
// stitch different bands together (not even two adjacent per-entry bands).
export function parkingQuote(listing, now, calendar = ERP_SNAPSHOT) {
  const time = parkingTime(now,calendar);
  const {day,start,end,indexes} = time;
  const next = end > DAY ? dayIndexes(day+1,calendar) : [];
  const unknown = { eligible:true, cents:null, after:null };
  if (!hasAccess(listing,time,end)) return { eligible:false,cents:null,after:null };
  const options = schedules(listing,indexes);
  const nextOptions = schedules(listing,next);
  if (listing.ratesUntil && singaporeDay(day + (end > DAY ? 1 : 0)).date >= listing.ratesUntil) return unknown;
  const band = effectiveBand(options[0],start);
  if (!band?.rule || end > band.to || !options.every(bands => sameBand(band,effectiveBand(bands,start)))) return unknown;
  // The current-day and prior-day interpretations of an overnight source
  // must agree. Cross-midnight stays must also agree with the next day.
  const previous = schedules(listing,dayIndexes(day-1,calendar));
  if (band.from < 0 && previous.some(bands => !sameBand(band,effectiveBand(bands,start))) ||
      nextOptions.some(bands => !sameBand(band,effectiveBand(bands,start)))) return unknown;
  // Check intervening distinct/overlapping bands, even when the arrival is
  // uniquely priced. The window could enter a contradictory source band.
  const overlapsAnother = (bands, through, shift) => bands.some(other =>
    [shift,shift-DAY].some(offset => {
      const candidate = { from:other.from+offset,to:other.to+offset,rule:other.rule };
      return candidate.from < through && candidate.to > start && !sameBand(band,candidate);
    }));
  const conflictThrough = through => options.some(bands => overlapsAnother(bands,through,0)) ||
    previous.some(bands => overlapsAnother(bands,through,-DAY)) ||
    through > DAY && schedules(listing,dayIndexes(day+1,calendar))
      .some(bands => bands.some(other => other.from < through-DAY && other.to > 0));
  if (conflictThrough(end)) return unknown;

  const rule = band.rule;
  // An overnight tariff does not establish how a cap resets at midnight.
  if (rule.cap!=null && end>DAY) return unknown;
  const repeated = (length, rate) => rule.prorated ? length*rate.amount/rate.minutes :
    Math.ceil(length/rate.minutes)*rate.amount;
  const minor = rule.kind==='free' ? 0 : rule.kind==='entry' ? rule.amount :
    rule.kind==='repeat' ? repeated(60,rule) : rule.minutes >= 60 ? rule.amount :
    rule.next ? rule.amount + repeated(60-rule.minutes, rule.next) : null;
  const payable = minor===null ? null : Math.min(minor,rule.cap ?? Infinity);
  if (payable===null || !Number.isSafeInteger(payable/100)) return unknown;
  const quote = { eligible:true,cents:payable/100,after:null };

  // First-hour certainty does not imply certainty about any later charge.
  const supportedAfter = through => through <= band.to &&
    (rule.cap==null || through<=DAY) &&
    !conflictThrough(through) &&
    (through <= DAY || schedules(listing,dayIndexes(day+1,calendar))
      .every(bands => sameBand(band,effectiveBand(bands,start)))) &&
    hasAccess(listing,time,through) &&
    (!listing.ratesUntil || singaporeDay(day + (through > DAY ? 1 : 0)).date < listing.ratesUntil);
  const unit = rule.kind==='repeat' ? rule : rule.minutes===60 && rule.secondHour!=null ?
    { amount:rule.secondHour,minutes:60 } : rule.next;
  const money = cents => '$'+(cents/100).toFixed(2);
  const unitLabel = (unit,capped) => `${capped?'up to ':''}${money(unit.amount/100)} / ${durationLabel(unit.minutes)}`;
  const capLabel = rule.cap==null ? '' : ` · cap ${money(rule.cap/100)}`;
  if (rule.kind==='entry') quote.after = 'Per entry in this band · Later charges unknown';
  else if (rule.kind==='free' && supportedAfter(end+1)) quote.after = 'Free in this band · Later charges unknown';
  else if (rule.minutes > 60 && (rule.kind==='initial' || rule.kind==='repeat' && !rule.prorated)) {
    if (!supportedAfter(start+rule.minutes)) return quote;
    quote.after = `First ${durationLabel(rule.minutes)} included`;
    const afterInitial = start+rule.minutes+(unit?.minutes ?? 0);
    if (unit && Number.isSafeInteger(unit.amount/100) && supportedAfter(afterInitial))
      quote.after += `; then ${unitLabel(unit,rule.cap!=null)}${capLabel}`;
    else quote.after += '; then check rates';
  } else if (rule.kind==='initial' && rule.minutes===60 && rule.secondHour!=null) {
    if (!Number.isSafeInteger(rule.secondHour/100) || !supportedAfter(end+60)) return quote;
    quote.after = `Second hour: ${rule.cap==null ? '' : 'up to '}${money(rule.secondHour/100)}`;
    if (rule.next && Number.isSafeInteger(rule.next.amount/100) && supportedAfter(end+60+rule.next.minutes))
      quote.after += `; then ${unitLabel(rule.next,rule.cap!=null)}${capLabel}`;
    else quote.after += '; then check rates';
  } else if (unit && Number.isSafeInteger(unit.amount/100) && supportedAfter(end+unit.minutes)) {
    quote.after = `Then ${unitLabel(unit,rule.cap!=null)}${rule.prorated ? ' (prorated)' : ''}`;
    if (rule.cap!=null) quote.after += ` · cap ${money(rule.cap/100)}`;
  }
  return quote;
}

function durationLabel(minutes) {
  return minutes % 60 === 0 ? `${minutes/60} hr` : `${minutes} min`;
}

const byId = (a,b) => a.id<b.id ? -1 : a.id>b.id ? 1 : 0;
const byDistance = (a,b) => a.distance-b.distance || byId(a,b);

export function nearbyParkingCandidates(listings, point, isEligible) {
  const candidates=[];
  for (const listing of listings) {
    const distance = distanceM(point,[listing.lat,listing.lng]);
    if (distance <= PARKING_RADIUS_M && isEligible(listing)) candidates.push({ ...listing,distance });
  }
  return candidates;
}

export function rankNearbyParking(listings, getQuote) {
  const candidates=listings.map(listing=>({...listing,...getQuote(listing)})).filter(item=>item.eligible);
  const nearest = candidates.sort(byDistance)[0];
  if (!nearest) return null;
  const cheapest = candidates.filter(item => item.cents !== null).sort((a,b) => a.cents-b.cents || byDistance(a,b))[0];
  const cheapestLabel = candidates.some(item => item.cents===null) ? 'Lowest known 1-hour rate' : 'Cheapest for 1 hour';
  return {
    rows:nearest.id===cheapest?.id ? [{ ...nearest, nearest:true, cheapest:true }] :
      [{ ...nearest,nearest:true }, ...(cheapest ? [{ ...cheapest,cheapest:true }] : [])],
    cheapestLabel,
    comparable:!!cheapest,
  };
}

export function parkingRowLabel(row, cheapestLabel) {
  return [row.nearest?'Nearest':null,row.cheapest?cheapestLabel:null].filter(Boolean).join(' · ');
}

export function readParkingData(data) {
  const inRange = (value,maximum) => Number.isInteger(value) && value>=0 && value<=maximum;
  const validAmount = amount => inRange(amount,10_000_000);
  const validUnit = unit => validAmount(unit?.amount) && inRange(unit?.minutes,1440) && unit.minutes>0;
  const validRule = rule => rule===null || rule?.kind==='free' ||
    (rule?.cap==null || validAmount(rule.cap)) && (
      rule?.kind==='entry' && validAmount(rule.amount) ||
      ['initial','repeat'].includes(rule?.kind) && validUnit(rule) &&
        (rule.next==null || validUnit(rule.next)) && (rule.secondHour==null || validAmount(rule.secondHour)));
  const validBand = band => inRange(band?.from,1440) && inRange(band?.to,2880) &&
    band.from < band.to;
  const validSchedule = row => Array.isArray(row.schedule) && [0,1,7].includes(row.schedule.length) &&
    row.schedule.every(bands => Array.isArray(bands) &&
      bands.every(band => validBand(band) && (band.closed===true || validRule(band.rule))));
  const validAccessRules = rules => rules==null || Array.isArray(rules) && rules.length===3 &&
    rules.every(slot=>slot==null || Array.isArray(slot) && slot.every(validBand));
  const validDate = date => date==null || typeof date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(date);
  if (data?.schemaVersion !== 1 || !Array.isArray(data.tunnelWayIds) ||
      !data.tunnelWayIds.every(id=>Number.isSafeInteger(id) && id>0) ||
      !Array.isArray(data.listings) || !data.listings.length ||
      new Set(data.listings.map(row=>row?.id)).size!==data.listings.length ||
      !data.listings.every(row => typeof row?.id==='string' && typeof row.name==='string' &&
        ['parking','representative','property'].includes(row.kind) &&
        row.lat>=1.15 && row.lat<=1.48 && Number.isFinite(row.lat) &&
        row.lng>=103.6 && row.lng<=104.1 && Number.isFinite(row.lng) &&
        (row.excluded || validSchedule(row) && validAccessRules(row.access) && validDate(row.closesOn) && validDate(row.ratesUntil))))
    throw new Error('Invalid nearby parking data');
  return { listings:data.listings.filter(row => !row.excluded),
    tunnelRoads:new Set(data.tunnelWayIds.map(id=>`osm-way-${id}`)) };
}
