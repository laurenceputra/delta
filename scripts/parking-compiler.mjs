// Restricted grammar for the bundled OneMotoring snapshot. A matched clock
// window with an unsupported tariff remains in the schedule as unknown.
const clock = String.raw`(?:1[0-2]|0?[1-9])(?:[.:][0-5]\d)?\s*(?:am|pm)`;
const dayEnd = String.raw`(?:\s*\(?(?:(?:the )?next day|next morning|the follow(?:i?ng) day)\)?)?`;
const range = String.raw`(${clock})\s*(?:-| to )\s*(${clock})${dayEnd}`;
const after = String.raw`(?:(?:after|aft\.?)\s*(${clock})|(${clock})\s+onwards)`;
const band = String.raw`(?:${range}|${after})`;
const splitBands = new RegExp(String.raw`(?:[;,]|(?<!\d)\.)\s*(?=${band.replace(/\((?!\?)/g,'(?:')}\s*(?:[:\-]|\$))`, 'g');
const bandStart = new RegExp(String.raw`^${band}\s*(?:[-:]?\s*)(?=\S)(.+)$`);
const amount = String.raw`(?:s?\$(\d{1,3})(?:\.(\d{1,4}))?|(\d{1,3})¢)`;
const duration = String.raw`(?:(\d{1,3})\s*-?\s*(min(?:ute)?s?|h(?:r|our)?s?)|(½|half)\s*(?:hr|hour))`;
const part = String.raw`(?:\s*(?:\(?or part thereof\)?|blocks?|period))?`;
const recurring = new RegExp(String.raw`^${amount}\s*(?:/|per\s+(?:every\s+)?|(?:for )?every\s+)${duration}${part}(?:\s*\(per min charging\))?$`);
const byUnit = new RegExp(String.raw`^${amount}\s*(?:/|per\s+)?(min(?:ute)?|hr|hour|half hourly|hourly)${part}$`);
const entry = new RegExp(String.raw`^${amount}\s*(?:/|per\s+)(?:entry|parking session)$`);
const first = new RegExp(String.raw`^${amount}\s*(?:(?:for|per)\s+)?(?:the\s+)?(?:1st|first)\s*(?:${duration}|(hr|hour))${part}$`);
const subsequent = new RegExp(String.raw`^(?:sub\.?\s*)?${amount}\s*(?:(?:for|per)\s+)?(?:every\s+)?(?:next\s+)?(?:sub\.?(?:sequent)?\s*)?(?:(?:/|per\s+|every\s+)\s*)?(?:${duration}|(hr|hour)|(?<minute>min(?:ute)?))${part}$`);
const reverseFirst = new RegExp(String.raw`^1st\s+(hr|hour)\s+at\s+${amount}$`);
const nextFirst = new RegExp(String.raw`^(?:sub\.?\s*)?${amount}\s*(?:for\s+)?2nd\s+(?:hr|hour)$`);
const capEnd = String.raw`(?:\/day| per day|\/entry| per entry| per 24 hours)?`;
const capMatch = new RegExp(String.raw`\s*(?:[.;]\s*)?\(?(?:(?:max(?:imum)? cap\.?(?: of)?|max charge:|capped at|up to a maximum charge of)\s*)\$(\d{1,3})(?:\.(\d{1,2}))?${capEnd}\)?$`);
const closed = /^(?:closed|car\s*park closed|no entry \(staff parking only\))$/;

const clean = text => text.toLowerCase().replace(/[\u200b\ufeff]/g, '').replace(/[–—]/g, '-')
  .replace(/\s+/g, ' ').trim();
const tidy = text => text.replace(/^[\s:.;]+|[\s.;]+$/g, '');
const minor = (whole, fraction, cents) => cents !== undefined ? Number(cents) * 100 :
  Number(whole) * 10_000 + Number((fraction ?? '').padEnd(4, '0'));
function minutes(number, unit, half) {
  return half ? 30 : Number(number) * (/^h/.test(unit) ? 60 : 1);
}
function clockMinute(text) {
  const [, hour, minute, suffix] = text.match(/^(\d+)(?:[.:](\d+))?\s*(am|pm)$/);
  return (+hour % 12 + (suffix === 'pm' ? 12 : 0)) * 60 + +(minute ?? 0);
}
function unitMinutes(unit) {
  return unit.startsWith('min') ? 1 : unit === 'half hourly' ? 30 : 60;
}

function monetaryRule(text) {
  let cap = null;
  const capSuffix = text.match(capMatch);
  if (capSuffix) {
    cap = minor(capSuffix[1], capSuffix[2]);
    text = tidy(text.slice(0, capSuffix.index));
  }
  if (/^free(?: parking)?$/.test(text)) return { kind:'free' };
  let match = text.match(entry);
  if (match) return { kind:'entry', amount:minor(...match.slice(1)), cap };
  match = text.match(recurring);
  if (match) return { kind:'repeat', amount:minor(...match.slice(1,4)),
    minutes:minutes(...match.slice(4,7)), prorated:text.endsWith('(per min charging)'), cap };
  match = text.match(byUnit);
  if (match) return { kind:'repeat', amount:minor(...match.slice(1,4)), minutes:unitMinutes(match[4]), cap };

  const parts = text.split(/\s*(?:[;,]+|\.\s+|\s+and\s+)\s*(?=(?:sub\.?\s*)?(?:s?\$|\d+¢)|(?:next )?sub\b)/).map(tidy);
  const pricedInitialBlocks = parts[0].match(new RegExp(
    String.raw`^${amount}\s+per\s+${duration}\s+for\s+1st\s+(?:hr|hour)$`));
  match = parts[0].match(first);
  const reverse = parts[0].match(reverseFirst);
  if (!match && !reverse && !pricedInitialBlocks) return null;
  const start = match ? { amount:minor(...match.slice(1,4)), minutes:match[7] ? 60 : minutes(...match.slice(4,7)) } :
    reverse ? { amount:minor(...reverse.slice(2)), minutes:60 } :
      { amount:minor(...pricedInitialBlocks.slice(1,4))*Math.ceil(60/minutes(...pricedInitialBlocks.slice(4,7))),minutes:60 };
  if (!start.minutes || parts.length > 3) return null;
  const rule = { kind:'initial', ...start, cap };
  if (parts.length === 1) return rule;
  const secondHour = parts[1].match(nextFirst);
  if (secondHour && start.minutes === 60) {
    rule.secondHour = minor(...secondHour.slice(1));
    if (parts.length === 2) return rule;
  } else if (parts.length !== 2) return null;
  const rest = parts.at(-1).match(subsequent);
  if (!rest) return null; // Could be a surcharge, rather than subsequent pricing.
  rule.next = { amount:minor(...rest.slice(1,4)), minutes:rest[8] ? 1 : rest[7] ? 60 : minutes(...rest.slice(4,7)) };
  return rule.next.minutes ? rule : null;
}

const placeholder = text => !text || /^(?:-+|n\/a)$/.test(text);
export function compileCell(raw, allowBare) {
  let text = tidy(clean(raw));
  if (placeholder(text)) return [];
  const dailyFree = /^(?:free daily|daily free)$/.test(text);
  const timedDailyFree = text.match(new RegExp(String.raw`^daily free:\s*${range}$`));
  if (timedDailyFree) text = `daily ${timedDailyFree[1]}-${timedDailyFree[2]}: free`;
  const daily = dailyFree || /^(?:daily\b|all day\b|whole day\b)|\ball day$/.test(text);
  if (dailyFree) text = 'free';
  else if (daily) text = tidy(text.replace(/^(?:daily|all day|whole day)\b\s*:?\s*|\s+all day$/g, ''));
  // Explicit closure can apply for the whole day, even without a rate.
  if (closed.test(text)) return [{ from:0, to:1440, closed:true, daily }];
  const sections = text.split(splitBands);
  const parsed = sections.map(section => {
    const cell = tidy(section);
    const match = (daily ? cell.replace(new RegExp(String.raw`^\(${range}\)\s*:`),'$1-$2:') : cell).match(bandStart);
    if (!match) return null;
    const [, start, end, aft, onwards, value] = match;
    // An "after" qualifier does not include the named minute; stop at
    // midnight unless a reviewed rule actually supplies the overnight end.
    const from = clockMinute(start ?? aft ?? onwards) + (aft ? 1 : 0);
    let to = end ? clockMinute(end) : 1440;
    if (end && to <= from) to += 1440;
    // A displayed end such as 4.59pm denotes the last minute of the band.
    if (end && [29, 59].includes(to % 60)) to++;
    return { from, to, ...parseValue(tidy(value)), daily };
  });
  if (parsed.every(Boolean)) return parsed;
  if (sections.length === 1 && (allowBare || daily))
    return [{ from:0, to:1440, ...parseValue(text), daily }];
  return null; // unbounded unknown; no other cell can prove it doesn't overlap
}

function parseValue(text) {
  return closed.test(text) ? { closed:true } : { rule:monetaryRule(text) };
}

function dedup(bands) {
  const seen = new Map();
  for (const { daily:_, ...band } of bands) seen.set(JSON.stringify(band), band);
  return [...seen.values()].sort((a,b) => a.from-b.from || a.to-b.to);
}

export function compileSchedule(rates) {
  const [before, after, saturday, holiday] = [
    'weekdaysBefore5Or6pm','weekdaysAfter5Or6pm','saturdays','sundaysPublicHolidays',
  ].map(key => rates[key]);
  const same = raw => clean(raw).replace(/\.$/, '').match(/^same (?:as|s) (weekday[s]?|saturday)$/)?.[1];
  const values = [before,after,saturday,holiday];
  const global = values.filter(raw => !placeholder(clean(raw)) && !same(raw)).map(raw => compileCell(raw,true));
  if (global.length && global.every(bands => bands?.every(b => b.daily) &&
      JSON.stringify(dedup(bands)) === JSON.stringify(dedup(global[0]))))
    return [dedup(global[0])];
  const namedDays = /(?:\b(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b|\bph\b|public holidays?)/;
  // E.g. "Friday to Sunday" in the Saturday column: never apply the
  // weekday rules to Friday just because it resides in another source column.
  if (values.some(raw => !same(raw) && namedDays.test(clean(raw)))) return [];
  const matchingWeek = clean(before) === clean(after);
  const a = compileCell(before, matchingWeek), b = compileCell(after, matchingWeek);
  const weekday = a && b ? dedup([...a,...b]) : [];
  const sat = same(saturday)?.startsWith('weekday') ? weekday : dedup(compileCell(saturday,true) ?? []);
  const ph = same(holiday) === 'saturday' ? sat : same(holiday)?.startsWith('weekday') ?
    weekday : dedup(compileCell(holiday,true) ?? []);
  return [weekday,weekday,weekday,weekday,weekday,sat,ph];
}

// Explicit source-wide day labels take precedence over the table headers.
export function compileMonThuFriSun(rates) {
  const [before, after, weekend] = Object.values(rates).map(clean);
  const monThu = /^monday to thursday(?: \(excluding ph\))?:?\s+/;
  const friSun = /^friday to sunday and public holiday:\s*|^friday to sunday and public holiday\s+/;
  if (!monThu.test(before) || !friSun.test(weekend) || (!placeholder(after) && !monThu.test(after))) return [];
  const am = compileCell(before.replace(monThu,''),false);
  const pm = compileCell(after.replace(monThu,''),false);
  const shortWeek = am && pm ? dedup([...am,...pm]) : [];
  const longWeekend = dedup(compileCell(weekend.replace(friSun,''),true) ?? []);
  return [shortWeek,shortWeek,shortWeek,shortWeek,longWeekend,longWeekend,longWeekend];
}
