import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { addCoordinates, parseCategory, validateCarparks } from './build-parking-rates.mjs';

const data = JSON.parse(readFileSync(new URL('../dist/data/parking-rates.json', import.meta.url), 'utf8'));
const landingUrl = 'https://onemotoring.lta.gov.sg/content/onemotoring/home/owning/ongoing-car-costs/parking.html';
const categories = [
  ['orchard', 'Orchard', 1, 66],
  ['central-north-north-east', 'Central, North & North East', 2, 44],
  ['east', 'East', 3, 39],
  ['south-cbd', 'South & CBD', 4, 142],
  ['west', 'West', 5, 45],
  ['singapore-attractions', 'Singapore Attractions', 8, 24],
];
const rateKeys = ['weekdaysBefore5Or6pm', 'weekdaysAfter5Or6pm', 'saturdays', 'sundaysPublicHolidays'];

test('parking rates identify the six regional OneMotoring tables', () => {
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.source.name, 'OneMotoring (Land Transport Authority)');
  assert.equal(data.source.url, landingUrl);
  assert.equal(new Date(data.source.retrievedAt).toISOString(), data.source.retrievedAt);
  assert.equal(typeof data.disclaimer, 'string');
  assert.ok(data.disclaimer.trim());
  assert.deepEqual(data.categories, categories.map(([id, name, page, count]) => ({
    id, name, sourceUrl: new URL(`parking/parking_rates.${page}.html`, landingUrl).href,
    lastUpdated: '2026-04-16', count,
  })));
});

test('regional rows have unique ids and keep both cross-region entries', () => {
  assert.equal(data.carparks.length, 360);
  assert.ok(!data.carparks.some(({ id }) => id === 'south-cbd-the-corporate-office'));
  assert.deepEqual(data.carparks.map(({ category }) => category),
    categories.flatMap(([id, , , count]) => Array(count).fill(id)));
  const ids = new Set();
  const names = new Map();
  for (const { id, name, category, rates } of data.carparks) {
    assert.equal(typeof id, 'string');
    assert.equal(typeof name, 'string');
    assert.ok(name.trim());
    assert.ok(id.startsWith(`${category}-`));
    assert.ok(!ids.has(id), `Duplicate id: ${id}`);
    ids.add(id);
    assert.deepEqual(Object.keys(rates).sort(), [...rateKeys].sort());
    for (const key of rateKeys) assert.equal(typeof rates[key], 'string', `${id}: ${key}`);
    const regions = names.get(name) ?? [];
    regions.push(category);
    names.set(name, regions);
  }
  assert.equal(names.size, 358);
  assert.deepEqual(new Map([...names].filter(([, regions]) => regions.length > 1)), new Map([
    ['Resorts World Sentosa (RWS)', ['south-cbd', 'singapore-attractions']],
    ['Singapore Turf Club (STC) (Carpark will close on 1 Sep 2026)', ['central-north-north-east', 'singapore-attractions']],
  ]));
});

test('the bundled coordinates agree with the source lookup for every row', () => {
  const rows = data.carparks.map(({ lat, lng, ...carpark }) => carpark);
  assert.deepEqual(addCoordinates(rows), data.carparks);
});

test('location validation rejects missing, duplicate, unknown and invalid coordinates', () => {
  const rows = [{ name: 'A' }, { name: 'B' }, { name: 'A' }];
  const location = { name: 'A', lat: 1.3, lng: 103.8, kind: 'parking', source: 'https://example.com/parking' };
  const secondLocation = { ...location, name: 'B', lat: 1.4 };
  assert.deepEqual(addCoordinates(rows, [location, secondLocation]), [
    { name: 'A', lat: 1.3, lng: 103.8 },
    { name: 'B', lat: 1.4, lng: 103.8 },
    { name: 'A', lat: 1.3, lng: 103.8 },
  ]);
  assert.throws(() => addCoordinates(rows, [location]), /Missing parking locations/);
  assert.throws(() => addCoordinates(rows, [location, location]), /Duplicate parking location: A/);
  assert.throws(() => addCoordinates(rows, [location, { ...secondLocation, name: 'C' }]), /Unused parking location: C/);
  assert.throws(() => addCoordinates(rows, [{ ...location, lat: 103.8, lng: 1.3 }, secondLocation]), /invalid Singapore latitude/);
  assert.throws(() => addCoordinates(rows, [{ ...location, lng: '103.8' }, secondLocation]), /invalid Singapore longitude/);
  assert.throws(() => addCoordinates(rows, [{ ...location, source: '' }, secondLocation]), /missing location source/);
  assert.throws(() => addCoordinates(rows, [{ ...location, lat: null, lng: null }, secondLocation]), /invalid Singapore latitude/);
});

test('rate values preserve OneMotoring wording, punctuation, and placeholders', () => {
  const ratesFor = (category, name) => {
    const record = data.carparks.find(record => record.category === category && record.name === name);
    assert.ok(record, `Missing ${category} / ${name}`);
    return record.rates;
  };
  assert.deepEqual(ratesFor('orchard', '22 Bideford Road'), {
    weekdaysBefore5Or6pm: '7.00am-4.59pm: $2.20 per hr.',
    weekdaysAfter5Or6pm: '5.00pm-6.59am: $4.50 per entry.',
    saturdays: 'Same as weekdays',
    sundaysPublicHolidays: 'Same as weekdays',
  });
  assert.equal(ratesFor('orchard', 'Plaza Singapura').saturdays,
    '12.00am-2.59am: $0.55/15 min; 3am-5.59pm: $3.25 for 1st 2hr; $0.55 for every sub. 15min. 6.00pm–11.59pm: $3.25 per entry');
  assert.deepEqual(ratesFor('singapore-attractions', 'Labrador Secret Tunnel (Labrador Park)'), {
    weekdaysBefore5Or6pm: 'Free daily',
    weekdaysAfter5Or6pm: '-',
    saturdays: '-',
    sundaysPublicHolidays: '-',
  });
});

test('pre-write validation rejects a lost cross-listing even when row counts are unchanged', () => {
  validateCarparks(data.carparks);
  const mutated = data.carparks.map(carpark =>
    carpark.id === 'singapore-attractions-resorts-world-sentosa-rws'
      ? { ...carpark, id: 'singapore-attractions-renamed', name: 'Renamed car park' }
      : carpark);
  assert.throws(() => validateCarparks(mutated), /Expected 358 unique car park names/);
});

function parseFixture(row, date = '16 April 2026') {
  return parseCategory(`
    <h2 class="parking_title">Orchard</h2>
    <table class="parking_rate">
      <tr><th>Car Park</th><th>Weekdays<br> before 5/6pm</th><th>Weekdays after 5/6pm</th>
        <th>Saturdays</th><th>Sundays/Public Holidays</th></tr>
      ${row}
    </table><span>Last updated ${date}</span>
  `, { id: 'orchard', name: 'Orchard', count: 1, url: 'fixture' });
}

const fixtureRow = '<tr><td>Example &amp; Co</td><td>&#36;2&nbsp;per hour</td><td>-</td><td></td><td>Closed</td></tr>';

test('parser rejects unknown named entities in visible cells', () => {
  assert.throws(() => parseFixture(fixtureRow.replace('&#36;', '&dollar;')), /Unknown HTML entity: &dollar;/);
});

test('parser ignores comment-wrapped rows and cells', () => {
  const visibleRow = fixtureRow.replace('<td>-</td>', '<!-- <td>&dollar;</td> --><td>-</td>');
  const { carparks } = parseFixture(`<!-- ${fixtureRow} -->${visibleRow}`);
  assert.equal(carparks.length, 1);
  assert.equal(carparks[0].name, 'Example & Co');
  assert.equal(carparks[0].rates.weekdaysBefore5Or6pm, '$2 per hour');
  assert.throws(() => parseFixture(`<!-- ${fixtureRow} -->`), /expected 1 data rows, got 0/);
});

test('footer date must exist in the source calendar month', () => {
  assert.throws(() => parseFixture(fixtureRow, '31 April 2026'), /invalid footer date/);
  assert.throws(() => parseFixture(fixtureRow, '29 February 2026'), /invalid footer date/);
  assert.equal(parseFixture(fixtureRow, '29 February 2024').category.lastUpdated, '2024-02-29');
});
