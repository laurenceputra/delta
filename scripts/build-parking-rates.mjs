import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceUrl = 'https://onemotoring.lta.gov.sg/content/onemotoring/home/owning/ongoing-car-costs/parking.html';
const excludedCarparkId = 'south-cbd-the-corporate-office';
const categories = [
  [1, 'orchard', 'Orchard', 66],
  [2, 'central-north-north-east', 'Central, North & North East', 44],
  [3, 'east', 'East', 39],
  [4, 'south-cbd', 'South & CBD', 143],
  [5, 'west', 'West', 45],
  [8, 'singapore-attractions', 'Singapore Attractions', 24],
];
const headers = ['Car Park', 'Weekdays before 5/6pm', 'Weekdays after 5/6pm', 'Saturdays', 'Sundays/Public Holidays'];
const rateKeys = ['weekdaysBefore5Or6pm', 'weekdaysAfter5Or6pm', 'saturdays', 'sundaysPublicHolidays'];
const months = new Map('January February March April May June July August September October November December'
  .split(' ').map((name, i) => [name, i + 1]));
const entities = {
  nbsp: '\u00a0', amp: '&', copy: '©', lt: '<', gt: '>', quot: '"', apos: "'",
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  frac12: '½', frac14: '¼', frac34: '¾', hellip: '…', reg: '®', trade: '™',
  ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009', middot: '·', bull: '•',
};

function text(html) {
  return html.replace(/<br\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z\d]*);/gi, (entity, name) => {
      if (name.startsWith('#')) {
        const hex = name[1].toLowerCase() === 'x';
        return String.fromCodePoint(Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10));
      }
      assert.ok(Object.hasOwn(entities, name), `Unknown HTML entity: ${entity}`);
      return entities[name];
    })
    .replace(/\s+/g, ' ').trim();
}

function slug(name) {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// The publisher uses regular, explicitly closed tags for these tables.
function elements(html, tag, className) {
  const pattern = new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)<\\/${tag}\\s*>`, 'gi');
  return [...html.matchAll(pattern)]
    .filter(([, attrs]) => !className || attrs.match(/\sclass\s*=\s*(["'])(.*?)\1/i)?.[2].split(/\s+/).includes(className))
    .map(([, , content]) => content);
}

function footerDate(value, url) {
  const date = value.match(/^Last updated (\d{1,2}) ([A-Za-z]+) (\d{4})$/);
  const day = Number(date?.[1]);
  const month = months.get(date?.[2]);
  const year = Number(date?.[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  assert.ok(month && year > 0 && day >= 1 && day <= monthDays[month - 1], `${url}: invalid footer date: ${value}`);
  return `${date[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseCategory(html, { id, name, count, url }) {
  html = html.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  assert.deepEqual(elements(html, 'h2', 'parking_title').map(text), [name], `${url}: unexpected category title`);
  const tables = elements(html, 'table', 'parking_rate');
  assert.equal(tables.length, 1, `${url}: expected one parking_rate table`);
  const [header, ...rows] = elements(tables[0], 'tr');
  assert.ok(header !== undefined, `${url}: missing header row`);
  assert.deepEqual(elements(header, 'th').map(text), headers, `${url}: unexpected header`);
  assert.equal(elements(header, 'td').length, 0, `${url}: unexpected data cells in header`);
  assert.equal(rows.length, count, `${url}: expected ${count} data rows, got ${rows.length}`);

  const dates = elements(html, 'span').filter(value => /^\s*Last updated\b/.test(value)).map(text);
  assert.equal(dates.length, 1, `${url}: expected one Last updated footer`);
  const lastUpdated = footerDate(dates[0], url);

  const carparks = rows.map((row, index) => {
    const cells = elements(row, 'td').map(text);
    const label = `${url}: data row ${index + 1}`;
    assert.equal(cells.length, 5, `${label}: expected five data cells`);
    assert.equal(elements(row, 'th').length, 0, `${label}: unexpected header cells`);
    const [name, ...values] = cells;
    const nameSlug = slug(name);
    assert.ok(nameSlug, `${label}: unusable car park name`);
    return {
      id: `${id}-${nameSlug}`,
      name,
      category: id,
      rates: Object.fromEntries(rateKeys.map((key, i) => [key, values[i]])),
    };
  });
  return { category: { id, name, sourceUrl: url, lastUpdated, count }, carparks };
}

async function fetchCategory([page, id, name, count]) {
  const url = new URL(`parking/parking_rates.${page}.html`, sourceUrl).href;
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  assert.ok(response.ok, `${url}: HTTP ${response.status}`);
  return parseCategory(await response.text(), { id, name, count, url });
}

export function validateCarparks(carparks) {
  assert.equal(carparks.length, 360, 'Expected 360 car park rows');
  assert.equal(new Set(carparks.map(carpark => carpark.id)).size, carparks.length, 'Duplicate car park ids');
  const names = new Map();
  for (const { name, category } of carparks) {
    const regions = names.get(name) ?? [];
    regions.push(category);
    names.set(name, regions);
  }
  assert.equal(names.size, 358, 'Expected 358 unique car park names');
  assert.deepEqual(new Map([...names].filter(([, regions]) => regions.length > 1)), new Map([
    ['Resorts World Sentosa (RWS)', ['south-cbd', 'singapore-attractions']],
    ['Singapore Turf Club (STC) (Carpark will close on 1 Sep 2026)', ['central-north-north-east', 'singapore-attractions']],
  ]), 'Unexpected cross-listed car park names or categories');
}

export function addCoordinates(carparks, locations = JSON.parse(readFileSync(
  new URL('./parking-locations.json', import.meta.url), 'utf8',
))) {
  const byName = new Map();
  for (const { name, lat, lng, kind, source } of locations) {
    assert.ok(typeof name === 'string' && name.trim(), 'Invalid parking location name');
    assert.ok(!byName.has(name), `Duplicate parking location: ${name}`);
    assert.ok(typeof source === 'string' && source.startsWith('https://'), `${name}: missing location source`);
    assert.ok(['parking', 'property', 'representative'].includes(kind), `${name}: invalid location kind`);
    assert.ok(Number.isFinite(lat) && lat >= 1.15 && lat <= 1.48, `${name}: invalid Singapore latitude`);
    assert.ok(Number.isFinite(lng) && lng >= 103.6 && lng <= 104.1, `${name}: invalid Singapore longitude`);
    byName.set(name, { lat, lng });
  }
  const names = new Set(carparks.map(({ name }) => name));
  for (const name of byName.keys()) {
    assert.ok(names.has(name), `Unused parking location: ${name}`);
  }
  const missing = [...names].filter(name => !byName.has(name));
  assert.deepEqual(missing, [], 'Missing parking locations');
  return carparks.map(carpark => ({ ...carpark, ...byName.get(carpark.name) }));
}

async function main() {
  const retrievedAt = new Date().toISOString();
  const sourceResults = await Promise.all(categories.map(fetchCategory));
  const results = sourceResults.map(({ category, carparks }) => {
    const included = carparks.filter(({ id }) => id !== excludedCarparkId);
    return { category: { ...category, count: included.length }, carparks: included };
  });
  const carparks = results.flatMap(result => result.carparks);
  validateCarparks(carparks);
  const data = {
    schemaVersion: 1,
    source: { name: 'OneMotoring (Land Transport Authority)', url: sourceUrl, retrievedAt },
    disclaimer: 'They may not include GST. The information here is only meant as a guide, and car parks may change their rates without advance notice.',
    categories: results.map(result => result.category),
    carparks: addCoordinates(carparks),
  };
  await writeFile(new URL('../dist/data/parking-rates.json', import.meta.url), `${JSON.stringify(data, null, 2)}\n`);
  console.log(`${data.categories.map(({ name, count }) => `${name}: ${count}`).join('; ')}; total: ${carparks.length}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
