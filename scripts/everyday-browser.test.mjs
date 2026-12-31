import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch { ({ chromium } = require('/opt/codex/runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }
const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');

async function preview() {
  const http = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const path = normalize(join(dist, pathname === '/' ? 'index.html' : pathname.slice(1)));
    if (!path.startsWith(`${dist}/`)) { response.writeHead(403).end(); return; }
    try {
      const content = await readFile(path);
      response.setHeader('content-type', path.endsWith('.js') ? 'text/javascript' :
        path.endsWith('.css') ? 'text/css' : path.endsWith('.json') ? 'application/json' : 'text/html');
      response.end(content);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  return { http, url: `http://127.0.0.1:${http.address().port}/` };
}

async function snapshot(page) {
  return page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const speed = rect('.speed-card'), exits = rect('.exits-card'), gear = rect('#settingsButton');
    const everydayButton = rect('#everydayViewButton'), paceButton = rect('#paceViewButton');
    const unitRange = document.createRange();
    unitRange.selectNodeContents(document.querySelector('.speed-unit'));
    const rows = [...document.querySelectorAll('#exitList li:not(.empty-exits)')];
    return { view: document.documentElement.dataset.dashboardView,
      speed: document.querySelector('#speedValue').textContent,
      delta: document.querySelector('#deltaValue').textContent,
      elapsed: document.querySelector('#elapsedValue').textContent,
      road: document.querySelector('#roadRef').textContent,
      roadHeading: document.querySelector('#roadHeadingLabel').textContent,
      headline: document.querySelector('#signalText').textContent,
      support: document.querySelector('#signalSupport').textContent,
      headlineFont: parseFloat(getComputedStyle(document.querySelector('#signalText')).fontSize),
      supportFont: parseFloat(getComputedStyle(document.querySelector('#signalSupport')).fontSize),
      limit: document.querySelector('#limitValue').textContent,
      speedTone: document.querySelector('#speedValue').className,
      deltaVisible: getComputedStyle(document.querySelector('.delta-card')).display !== 'none',
      projectionVisible: getComputedStyle(document.querySelector('.exit-delta')).display !== 'none',
      rows: rows.length, lastRowBottom: rows.at(-1)?.getBoundingClientRect().bottom,
      speedWidth: speed.width, speedRight: speed.right, exitsBottom: exits.bottom,
      unitBottom: unitRange.getBoundingClientRect().bottom, trackTop: rect('.speed-track').top,
      gearWidth: gear.width, gearHeight: gear.height,
      switchHeights: [everydayButton.height, paceButton.height],
      switchWidths: [everydayButton.width, paceButton.width],
      scrollHeight: document.documentElement.scrollHeight, height: innerHeight };
  });
}

test('Everyday defaults for a new driver and view choices persist without resetting live timing', { timeout: 90000 }, async () => {
  const { http, url } = await preview();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  try {
    for (const [width, height] of [[320, 568], [390, 844], [844, 390]]) {
      const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' });
      await context.addInitScript(() => {
        navigator.geolocation.watchPosition = (ok, error) => {
          window.geoOk = ok; window.geoError = error;
          window.watchCount = (window.watchCount ?? 0) + 1;
          return window.watchCount;
        };
        navigator.geolocation.clearWatch = () => {};
      });
      const page = await context.newPage();
      await page.clock.install();
      await page.goto(url);
      await page.waitForFunction(() => document.querySelector('#signalText')?.textContent.includes('Ready'));
      const views = page.getByRole('group', { name: 'Dashboard view', includeHidden: true }).locator('button');
      assert.deepEqual(await views.allTextContents(), ['Everyday', 'Pace']);
      assert.equal(await views.nth(0).getAttribute('aria-pressed'), 'true');
      assert.equal(await views.nth(1).getAttribute('aria-pressed'), 'false');
      assert.equal(await page.evaluate(()=>localStorage.getItem('delta-dashboard-view')),'everyday');
      await page.locator('#parkedButton').click();
      await page.waitForFunction(() => window.geoOk);
      await page.evaluate(async () => {
        const { sampleAt } = await import('./engine.js');
        const roads = await (await fetch('./data/roads.json')).json();
        const road = roads.roads.find(row => row.id === 'osm-way-32877553');
        const base = Date.now() - 2000;
        for (const [distance, ms] of [[20,0],[70,1000],[120,2000]]) {
          const fix = sampleAt(road, distance);
          window.geoOk({ coords: { latitude: fix.latitude, longitude: fix.longitude,
            accuracy: 5, heading: fix.heading, speed: 22 }, timestamp: base + ms });
        }
      });
      const everyday = await snapshot(page);
      assert.equal(everyday.view, 'everyday');
      assert.equal(everyday.road, 'PIE');
      assert.ok(Number(everyday.speed) > 0);
      assert.equal(everyday.deltaVisible, false);
      assert.equal(everyday.projectionVisible, false);
      assert.equal(everyday.rows, 3);
      if (height >= width)
        assert.ok(everyday.speedWidth > width * 0.7, 'Everyday speed gets the full portrait width');
      assert.ok(everyday.scrollHeight <= height + 1);
      assert.ok(everyday.lastRowBottom <= height - 16);
      assert.ok(everyday.exitsBottom <= height - 15);
      assert.ok(everyday.gearWidth >= 44 && everyday.gearHeight >= 44);
      assert.ok(everyday.unitBottom <= everyday.trackTop + 1,
        `live speed unit overlaps track: ${everyday.unitBottom} > ${everyday.trackTop}`);
      assert.ok(everyday.switchHeights.every(value => value >= 44));
      assert.ok(everyday.switchWidths.every(value => value >= 44));
      assert.equal(everyday.switchWidths[0], everyday.switchWidths[1]);
      assert.ok(everyday.headlineFont >= 20 && everyday.supportFont >= 14);
      if (process.env.DELTA_LAYOUT_SCREENSHOTS)
        await page.screenshot({ path: `/tmp/delta-everyday-${width}x${height}.png` });
      await page.locator('#paceViewButton').click();
      const pace = await snapshot(page);
      assert.equal(pace.view, 'pace');
      assert.equal(pace.deltaVisible, true);
      assert.equal(pace.projectionVisible, true);
      assert.equal(pace.road, everyday.road);
      assert.equal(pace.speed, everyday.speed);
      assert.ok(pace.elapsed >= everyday.elapsed, 'view switch must preserve the running session clock');
      assert.equal(pace.delta, everyday.delta, 'view switch must preserve current pace');
      assert.ok(everyday.speedWidth > pace.speedWidth * 1.65,
        'Everyday speed gets the available instrument width');
      assert.equal(pace.rows, 3);
      assert.ok(pace.scrollHeight <= height + 1 && pace.lastRowBottom <= height - 16);
      if (process.env.DELTA_LAYOUT_SCREENSHOTS)
        await page.screenshot({ path: `/tmp/delta-pace-${width}x${height}.png` });
      assert.equal(await page.evaluate(()=>window.watchCount), 1);
      assert.equal(await page.evaluate(()=>localStorage.getItem('delta-dashboard-view')), 'pace');
      if (width < 500) {
        await page.locator('#everydayViewButton').click();
        const fastFix = async (distance, speedKmh, ms) => page.evaluate(async ({ distance, speedKmh, ms }) => {
          const { sampleAt } = await import('./engine.js');
          const roads = await (await fetch('./data/roads.json')).json();
          const road = roads.roads.find(row => row.id === 'osm-way-32877553');
          const point = sampleAt(road, distance);
          window.geoOk({ coords: { latitude: point.latitude, longitude: point.longitude,
            accuracy: 5, heading: point.heading, speed: speedKmh / 3.6 }, timestamp: Date.now() + ms });
        }, { distance, speedKmh, ms });
        await fastFix(150, 84, 0);
        const caution = await snapshot(page);
        assert.equal(caution.headline, 'Above limit');
        assert.match(caution.speedTone, /reading-caution/);
        if (process.env.DELTA_LAYOUT_SCREENSHOTS)
          await page.screenshot({ path: `/tmp/delta-everyday-caution-${width}x${height}.png` });
        await page.clock.runFor(1000);
        await fastFix(180, 100, 0);
        const danger = await snapshot(page);
        assert.equal(danger.headline, 'Above limit');
        assert.match(danger.speedTone, /reading-danger/);
        if (process.env.DELTA_LAYOUT_SCREENSHOTS)
          await page.screenshot({ path: `/tmp/delta-everyday-danger-${width}x${height}.png` });
      }
      await page.evaluate(() => window.geoError({ code: 2, message: 'Signal unavailable' }));
      const unavailable = await snapshot(page);
      if (unavailable.view==='pace') {
        assert.match(unavailable.headline,/^PIE/);
        assert.match(unavailable.support,/GPS unavailable · last confirmed/);
      } else {
        assert.equal(unavailable.headline,'GPS unavailable');
        assert.match(unavailable.support,/PIE · last known/);
      }
      if (width < 500) {
        assert.doesNotMatch(unavailable.support, /pace held/i,
          'Everyday GPS warning should use road context rather than Pace jargon');
        await page.locator('#paceViewButton').click();
        assert.match((await snapshot(page)).support, /last confirmed/i,
          'Pace support text updates immediately on switch');
        await page.locator('#everydayViewButton').click();
        assert.doesNotMatch((await snapshot(page)).support, /pace held/i);
      }
      if (width === 390) assert.equal(unavailable.roadHeading, 'LAST KNOWN ROAD');
      assert.equal(unavailable.road, 'PIE', 'GPS loss retains the last identified road');
      assert.ok(Number(unavailable.speed) > 0, 'GPS loss briefly retains a marked last speed');
      assert.equal(await page.locator('#speedStatus').innerText(),'LAST KNOWN');
      await page.clock.runFor(5000);
      assert.equal((await snapshot(page)).speed,'—','expired speed is removed');
      assert.equal(unavailable.limit, '80 KM/H', 'GPS loss retains the known limit');
      assert.match(unavailable.speedTone, /reading-neutral/);
      assert.ok(unavailable.headlineFont >= 20 && unavailable.supportFont >= 14);
      assert.ok(unavailable.unitBottom <= unavailable.trackTop + 1,
        `unavailable speed unit overlaps track: ${unavailable.unitBottom} > ${unavailable.trackTop}`);
      if (process.env.DELTA_LAYOUT_SCREENSHOTS)
        await page.screenshot({ path: `/tmp/delta-${width < 500 ? 'everyday' : 'pace'}-gps-unavailable-${width}x${height}.png` });
      await page.reload();
      if (width < 500) {
        assert.equal(await page.locator('#everydayViewButton').getAttribute('aria-pressed'), 'true',
          'explicit Everyday selection survives reload');
        await page.locator('#parkedButton').click();
        await page.locator('#paceViewButton').click();
        await page.reload();
      }
      assert.equal(await page.locator('#paceViewButton').getAttribute('aria-pressed'), 'true',
        'Pace preference survives reload');
      await context.close();
    }
  } finally { await browser.close(); await new Promise(resolve => http.close(resolve)); }
});

test('dashboard preference migrates removed Auto and respects supported saved or legacy views', {timeout:90000}, async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    for (const [savedView, legacy, expected] of [
      [null,null,'everyday'],
      ['everyday','pace','everyday'],
      ['pace','everyday','pace'],
      [null,'pace','pace'],
      ['auto','pace','pace'],
      ['auto',null,'everyday'],
      ['unknown','auto','everyday'],
    ]) {
      const context=await browser.newContext({serviceWorkers:'block'});
      await context.addInitScript(({savedView,legacy})=>{
        if (window.caches) window.caches.keys=async()=>['delta-sg-old-cache'];
        if (sessionStorage.getItem('dashboard-preference-seeded')) return;
        sessionStorage.setItem('dashboard-preference-seeded','yes');
        localStorage.setItem('delta-theme','dark');
        if (savedView) localStorage.setItem('delta-dashboard-view',savedView);
        if (legacy) localStorage.setItem('delta-view',legacy);
      },{savedView,legacy});
      const page=await context.newPage();
      await page.goto(url);
      const selected=page.locator('#'+expected+'ViewButton');
      assert.equal(await selected.getAttribute('aria-pressed'),'true');
      assert.equal(await page.evaluate(()=>localStorage.getItem('delta-dashboard-view')),expected);
      await page.evaluate(()=>localStorage.removeItem('delta-view'));
      await page.reload();
      assert.equal(await selected.getAttribute('aria-pressed'),'true');
      assert.equal(await page.evaluate(()=>localStorage.getItem('delta-dashboard-view')),expected);
      await context.close();
    }
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('connected ECP to KPE transfer keeps numeric current-session Pace through mapped ramps', { timeout: 30000 }, async () => {
  const { http, url } = await preview();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: 844, height: 390 }, serviceWorkers: 'block' });
    await page.addInitScript(() => {
      navigator.geolocation.watchPosition = ok => { window.geoOk = ok; return 1; };
      navigator.geolocation.clearWatch = () => {};
    });
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('#signalText')?.textContent.includes('Ready'));
    await page.locator('#parkedButton').click();
    await page.locator('#paceViewButton').click();
    await page.clock.install();
    await page.evaluate(async () => {
      const { sampleAt, roadLengthM } = await import('./engine.js');
      const roads = await (await fetch('./data/roads.json')).json();
      const local = await (await fetch('./data/local-roads.json')).json();
      const byId = new Map([...roads.roads, ...local.roads].map(road => [road.id, road]));
      const route = [
        ['osm-way-670121242', .2], ['osm-way-670121242', .7],
        ['osm-way-32605139', .2], ['osm-way-140562826', .2],
        ['osm-way-528189241', .2], ['osm-way-633601611', .1],
      ];
      window.transferFix = index => {
        const [id, fraction] = route[index];
        const road = byId.get(id), point = sampleAt(road, roadLengthM(road) * fraction);
        window.geoOk({ coords: { latitude: point.latitude, longitude: point.longitude,
          accuracy: 5, heading: point.heading, speed: 15 }, timestamp: Date.now() });
        return { id, road: document.querySelector('#roadRef').textContent,
          delta: document.querySelector('#deltaValue').textContent,
          paceVisible: getComputedStyle(document.querySelector('.delta-card')).display !== 'none',
          label: document.querySelector('#deltaLabel').textContent,
          elapsed: document.querySelector('#elapsedValue').textContent };
      };
    });
    const readings = [];
    for (let index = 0; index < 6; index++) {
      if (index) await page.clock.runFor(2000);
      readings.push(await page.evaluate(index => window.transferFix(index),index));
    }
    assert.match(readings[1].delta, /^[+−-]?\d/, 'confirmed ECP has a numeric pace');
    for (const ramp of readings.slice(2, 5)) {
      assert.equal(ramp.paceVisible,true);
      assert.match(ramp.delta, /^[+−-]?\d/, `${ramp.id} must show current Pace, not blank`);
      assert.doesNotMatch(ramp.label, /PREVIOUS|LAST KNOWN|INACTIVE/);
    }
    assert.match(readings[5].delta, /^[+−-]?\d/, 'KPE continues numeric pace');
    assert.equal(readings[5].road, 'KPE');
    const layout = await snapshot(page);
    assert.equal(layout.rows, 3);
    assert.ok(layout.lastRowBottom <= 374 && layout.scrollHeight <= 391);
    await page.close();
  } finally { await browser.close(); await new Promise(resolve => http.close(resolve)); }
});

test('CTE simulated ERP keeps three exits and both independent preferences in compact views', { timeout: 90000 }, async () => {
  const { http, url } = await preview();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  try {
    for (const [width,height] of [[320,568],[390,844],[412,915],[844,390],[1180,757]]) {
      const page=await browser.newPage({viewport:{width,height},serviceWorkers:'block'});
      page.setDefaultTimeout(6000);
      await page.clock.install({ time:new Date('2026-12-08T08:03:00+08:00') });
      await page.addInitScript(() => {
        navigator.geolocation.watchPosition = (ok,error) => { window.geoOk=ok; window.geoError=error; return 1; };
        navigator.geolocation.clearWatch = () => {};
      });
      await page.goto(url);
      await page.waitForFunction(() => document.querySelector('#signalText')?.textContent.includes('Ready'));
      await page.locator('#parkedButton').click();
      await page.locator('#everydayViewButton').click();
      await page.waitForFunction(() => window.geoOk);
      assert.equal(await page.locator('#erpStrip').isVisible(),false,'no ERP panel at startup');
      await page.evaluate(async () => {
        const { sampleAt }=await import('./engine.js');
        const { roads }=await (await fetch('./data/roads.json')).json();
        const road=roads.find(r=>r.id==='osm-way-583979026');
        const start=Date.now()-3000;
        for (const [i,along] of [60,82,104,126].entries()) {
          const p=sampleAt(road,along);
          window.geoOk({coords:{...p,accuracy:5,speed:80/3.6},timestamp:start+i*1000});
        }
      });
      assert.equal(await page.locator('#roadRef').textContent(),'CTE');
      assert.equal(await page.locator('#erpStrip').isVisible(),true,'matched live CTE road shows ERP');
      assert.match(await page.locator('#erpStrip').innerText(),/\$[23]/,'matched live fix yields a dated price');
      if (width===412) {
        await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()+500)));
        await page.evaluate(() => document.getElementById('paceViewButton').click());
        const instrumentY = (await page.locator('#instrumentGrid').boundingBox()).y;
        await page.evaluate(() => document.getElementById('everydayViewButton').click());
        await page.evaluate(async () => {
          const { sampleAt }=await import('./engine.js');
          const { roads }=await (await fetch('./data/roads.json')).json();
          const road=roads.find(r=>r.id==='osm-way-583979026');
          window.replayCte=(along,accuracy,offset=0)=>{
            const p=sampleAt(road,along);
            window.geoOk({coords:{...p,accuracy,speed:80/3.6},timestamp:Date.now()+offset});
          };
        });
        await page.clock.runFor(1000);
        await page.evaluate(() => window.replayCte(148,24));
        const erp=page.locator('#erpStrip');
        assert.equal(await erp.isVisible(),true);
        assert.match(await erp.innerText(),/Projected · GPS paused/);
        assert.equal(await page.locator('#roadHeadingLabel').innerText(),'LAST KNOWN ROAD');
        assert.equal(await page.locator('#limitHeading').innerText(),'LAST KNOWN LIMIT');
        await page.evaluate(() => document.getElementById('paceViewButton').click());
        assert.match(await erp.innerText(),/CTE before Braddell Rd/);
        assert.match(await erp.innerText(),/Projected · GPS paused/);
        assert.match(await erp.innerText(),/\d+:\d+/);
        assert.doesNotMatch(await erp.innerText(),/km\/h/);
        assert.equal(await page.locator('#speedValue').innerText(),'80');
        assert.equal(await page.locator('#speedStatus').innerText(),'LAST KNOWN');
        assert.match(await page.locator('#deltaValue').innerText(),/[+−-]?\d/);
        assert.equal(await page.locator('#deltaLabel').innerText(),'LAST KNOWN');
        assert.match(await page.locator('#deltaValue').getAttribute('class'),/reading-neutral/);
        for (const projection of await page.locator('.exit-delta').all())
          assert.equal(await projection.innerText(),'—');
        assert.equal((await page.locator('#instrumentGrid').boundingBox()).y,instrumentY,'GPS loss leaves the instruments in place');
        await page.evaluate(() => document.getElementById('everydayViewButton').click());

        await page.clock.runFor(2000);
        await page.evaluate(() => window.replayCte(192,24));
        assert.equal(await page.locator('#speedValue').innerText(),'80','repeated weak GPS does not replace the held speed');
        await page.clock.runFor(5000);
        await page.evaluate(() => window.replayCte(238,24));
        assert.equal(await page.locator('#speedValue').innerText(),'—','repeated weak GPS does not extend the hold');
        assert.match(await erp.innerText(),/Projected · GPS paused/);
        await page.clock.runFor(1000);
        await page.evaluate(() => window.replayCte(260,5));
        await page.clock.runFor(1000);
        await page.evaluate(() => window.replayCte(282,5));
        assert.match(await erp.innerText(),/\$[23]/,'fresh fixes restore the quote');
        await page.clock.resume();
      }
      await page.evaluate(() => window.geoError({code:2,message:'No GPS signal'}));
      assert.equal(await page.locator('#erpStrip').isVisible(),true,'confirmed mainline keeps the panel during GPS loss');
      assert.match(await page.locator('#erpStrip').innerText(),/Projected · GPS paused/);

      await page.locator('#settingsButton').click();
      assert.equal(await page.locator('#showErpToggle').isChecked(),true);
      assert.equal(await page.locator('#showExitsToggle').isChecked(),true);
      assert.equal(await page.locator('#erpVehicle').inputValue(),'car');
      await page.clock.runFor(6_000); // The simulated moving fix must age out before switching modes.
      await page.locator('#demoButton').click();
      await page.locator('#settingsButton').click();
      await page.locator('#demoRoad').selectOption('CTE');
      await page.locator('#closeInfoButton').click();
      await page.clock.runFor(8_000);
      assert.equal(await page.locator('#erpStrip').isVisible(),true);
      assert.match(await page.locator('#erpDetail').innerText(),/rises 08:05 SGT/i);
      await page.clock.runFor(20_000);
      if (width===412 && process.env.DELTA_CTE_REFERENCE_DIR)
        await page.clock.pauseAt(await page.evaluate(() => Date.now()+100));
      const strip = page.locator('#erpStrip');
      assert.match(await strip.innerText(),/If you stay on CTE\s*\$2.00–\$3.00/);
      assert.match(await strip.innerText(),/08:05 SGT/);
      assert.equal(await page.locator('#erpDetail').isVisible(),true,'close panel has two lines');
      for (const view of ['everyday','pace']) {
        await page.locator('#'+view+'ViewButton').click();
        const layout=await snapshot(page);
        assert.equal(layout.rows,3);
        assert.ok(layout.lastRowBottom<=height,JSON.stringify({width,height,view,layout}));
        assert.ok(Number(layout.speed)>0);
        assert.equal(layout.deltaVisible,view==='pace');
        if (view==='pace') {
          assert.match(layout.headline,/CTE southbound/);
          assert.match(await strip.innerText(),/\$2.00 → \$3.00 · Crossing in \d+ min \d+ s/);
          assert.match(await strip.innerText(),/Rises 08:05 SGT/);
          assert.doesNotMatch(await strip.innerText(),/Then:/,'cutoff text takes priority over the peek');
        }
        await page.evaluate(() => document.fonts.ready);
        if (width===412 && process.env.DELTA_CTE_REFERENCE_DIR)
          await page.screenshot({path:join(process.env.DELTA_CTE_REFERENCE_DIR,'cte-'+view+'.png')});
        const placement=await page.evaluate(() => {
          const rect = selector => document.querySelector(selector).getBoundingClientRect();
          const line = document.querySelector('#erpMetrics');
          const detail = document.querySelector('#erpDetail');
          return { below:rect('#erpStrip').top===rect('.session-strip').bottom,
            afterInstruments:rect('#erpStrip').top>=rect('#instrumentGrid').bottom,
            insets:['#signalText','#erpLabel','#speedValue','#exitsTitle'].map(selector => rect(selector).left),
            numeralTops:['#speedValue','#deltaValue'].map(selector => rect(selector).top),
            metricFontSizes:['.erp-price','.erp-countdown'].map(selector =>
              parseFloat(getComputedStyle(line.querySelector(selector)).fontSize)),
            detailFontSize:parseFloat(getComputedStyle(detail).fontSize),
            metricsSize:[line.scrollWidth,line.clientWidth,line.scrollHeight,line.clientHeight],
            detailFits:detail.scrollWidth<=detail.clientWidth,
            visibleRows:[...document.querySelectorAll('#exitList li')].map(el=>el.getBoundingClientRect().height) };
        });
        if (width>height && height<=500) {
          assert.equal(placement.afterInstruments,true,'short landscape prioritizes speed and limits');
          const visible=await page.evaluate(()=>{
            const drive=document.getElementById('driveView');
            drive.scrollTop=drive.scrollHeight;
            const erp=document.getElementById('erpStrip').getBoundingClientRect();
            const nav=document.querySelector('.destination-bar').getBoundingClientRect();
            const reached=erp.top>=drive.getBoundingClientRect().top && erp.bottom<=nav.top;
            drive.scrollTop=0;
            return reached;
          });
          assert.equal(visible,true,'the complete landscape ERP quote is reachable above navigation');
        } else assert.equal(placement.below,true);
        if (width===412 && view==='pace') {
          assert.ok(Math.max(...placement.insets)-Math.min(...placement.insets) <= 1,
            `Pace heading, ERP, speed and exits share a left inset: ${placement.insets}`);
          assert.ok(Math.abs(placement.numeralTops[0]-placement.numeralTops[1]) <= 1,
            `Pace numeral baselines align: ${placement.numeralTops}`);
        }
        assert.ok(placement.metricFontSizes.every(size=>size>placement.detailFontSize));
        const [scrollWidth,clientWidth,scrollHeight,clientHeight]=placement.metricsSize;
        assert.ok(scrollWidth<=clientWidth && scrollHeight<=clientHeight,JSON.stringify({width,height,view,placement}));
        assert.equal(placement.detailFits,true);
        if (width===320 && view==='pace') {
          for (const narrowWidth of [320,365,376]) {
            await page.setViewportSize({width:narrowWidth,height});
            const longTransition=await page.locator('#erpMetrics').evaluate(line=>{
              const price=line.querySelector('.erp-price');
              const countdown=line.querySelector('.erp-countdown');
              const previousPrice=price.textContent;
              const previousCountdown=countdown.textContent;
              price.textContent='$10.00 → $11.00';
              countdown.textContent='12 min 59 s';
              const fit={scrollWidth:line.scrollWidth,clientWidth:line.clientWidth};
              price.textContent=previousPrice;
              countdown.textContent=previousCountdown;
              return fit;
            });
            assert.ok(longTransition.scrollWidth<=longTransition.clientWidth,JSON.stringify({narrowWidth,...longTransition}));
          }
          await page.setViewportSize({width,height});
        }
        assert.ok(placement.visibleRows.every(h=>h>=16),JSON.stringify({width,height,view,placement}));
      }
      await page.locator('#settingsButton').click();
      await page.locator('#showExitsToggle').uncheck();
      assert.equal(await page.locator('#exitsCard').isVisible(),false);
      assert.match(await strip.innerText(),/if you stay on CTE/i,'earlier exit wording survives hidden exits');
      if (width === 1180) {
        await page.locator('#closeInfoButton').click();
        const bounds = await page.evaluate(() => {
          const card=document.querySelector('.drive-details');
          const last=document.querySelector('#updatedValue');
          const rect=el=>el.getBoundingClientRect();
          return {bottom:rect(last).bottom,cardBottom:rect(card).bottom,
            footerTop:rect(document.querySelector('footer')).top,scroll:card.scrollHeight,client:card.clientHeight};
        });
        assert.ok(bounds.bottom<=bounds.cardBottom && bounds.cardBottom<=bounds.footerTop &&
          bounds.scroll<=bounds.client+1, JSON.stringify(bounds));
        await page.locator('#settingsButton').click();
      }
      await page.locator('#showExitsToggle').check();
      await page.locator('#closeInfoButton').click();
      assert.equal(await page.locator('#exitList li').count(),3);
      for (const delta of await page.locator('#exitList .exit-delta').all()) {
        assert.equal(await delta.isVisible(),true,'Pace shows the exit projection after restoring exits');
        assert.match(await delta.innerText(),/s$/);
      }
      await page.locator('#settingsButton').click();
      await page.locator('#erpVehicle').selectOption('motorcycle');
      assert.match(await strip.innerText(),/\$1.00 → \$1.50/);
      await page.locator('#showErpToggle').uncheck();
      await page.locator('#showExitsToggle').check();
      assert.equal(await strip.isVisible(),false);
      assert.equal(await page.locator('#exitsCard').isVisible(),true);
      await page.reload();
      await page.waitForFunction(() => document.getElementById('signalText').textContent.includes('Ready'),
        null,{timeout:15000});
      await page.locator('#parkedButton').click({timeout:15000});
      await page.locator('#settingsButton').click();
      assert.equal(await page.locator('#showErpToggle').isChecked(),false);
      assert.equal(await page.locator('#showExitsToggle').isChecked(),true);
      assert.equal(await page.locator('#erpVehicle').inputValue(),'motorcycle');
      await page.close();
    }
  } finally {
    await browser.close();
    await new Promise(resolve => http.close(resolve));
  }
});


for (const width of [320,412]) test(`a silent CTE gap projects ERP after the five-second speed and pace hold at ${width}px`, async () => {
  const { http, url } = await preview();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport:{width,height:width===320 ? 568 : 915}, serviceWorkers:'block' });
    const lastFixTime = Date.parse('2026-12-08T08:35:00+08:00');
    await page.clock.install({ time:lastFixTime-60_000 });
    await page.addInitScript(() => {
      navigator.geolocation.watchPosition = ok => { window.geoOk = ok; return 1; };
      navigator.geolocation.clearWatch = () => {};
    });
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('#signalText').textContent.includes('Ready'));
    await page.locator('#parkedButton').click();
    await page.locator('#paceViewButton').click();
    await page.waitForFunction(() => window.geoOk);
    await page.clock.pauseAt(lastFixTime);
    await page.evaluate(async () => {
      const { sampleAt } = await import('./engine.js');
      const { roads } = await (await fetch('./data/roads.json')).json();
      const road = roads.find(r => r.id === 'osm-way-37553776');
      window.cteFix = (distance, offset=0) => window.geoOk({
        coords:{ ...sampleAt(road,distance), accuracy:5, speed:80/3.6 }, timestamp:Date.now()+offset
      });
      for (const [index,distance] of [110,132,154,176].entries()) window.cteFix(distance,(index-3)*1000);
      window.cteFix(350,20_000);
      window.cteFix(350,-1000);
    });
    const view = () => page.evaluate(() => ({
      ...Object.fromEntries(['signalSupport','speedValue','speedStatus','deltaValue','deltaLabel',
        'erpLabel','erpMetrics','erpFarCutoff','erpDetail','roadHeadingLabel','limitHeading'].map(id =>
        [id,document.getElementById(id).textContent])),
      projection:document.querySelector('.exit-delta').textContent,
      instrumentY:document.querySelector('#instrumentGrid').getBoundingClientRect().top,
      insets:['#signalText','#erpLabel','#speedValue','#exitsTitle'].map(id =>
        document.querySelector(id).getBoundingClientRect().left),
      warning:document.querySelector('#speedWarning').classList.contains('is-visible'),
    }));
    await page.clock.runFor(1999);
    const live = await view();
    assert.equal(live.signalSupport,'GPS live');
    if (width === 412) assert.ok(Math.max(...live.insets)-Math.min(...live.insets) <= 1,
      `Live Pace heading, ERP, speed and exits share a left inset: ${live.insets}`);
    assert.match(live.erpMetrics,/\$4(?:\.00)? · Crossing in \d+ (?:min|s)/);
    assert.match(live.projection,/s$/);
    await page.clock.runFor(1);
    const paused = await view();
    assert.match(paused.signalSupport,/GPS unavailable/);
    assert.equal(paused.speedValue,live.speedValue);
    assert.equal(paused.speedStatus,'LAST KNOWN');
    assert.equal(paused.deltaValue,live.deltaValue);
    assert.equal(paused.deltaLabel,'LAST KNOWN');
    assert.equal(paused.roadHeadingLabel,'LAST KNOWN ROAD');
    assert.equal(paused.limitHeading,'LAST KNOWN LIMIT');
    assert.equal(paused.projection,'—');
    assert.equal(paused.warning,false);
    assert.equal(paused.instrumentY,live.instrumentY);
    assert.match(paused.erpMetrics,/\$4\.00 · Crossing in \d+ (?:min|s)/);
    assert.match(paused.erpFarCutoff,/Est. 08:35 SGT/);
    assert.match(paused.erpDetail,/Projected · GPS paused/);
    for (const button of ['everydayViewButton','paceViewButton']) {
      await page.evaluate(id => document.getElementById(id).click(),button);
      assert.equal((await view()).erpMetrics,paused.erpMetrics,'both views retain the same price and ETA');
      await page.evaluate(() => document.getElementById('showExitsToggle').click());
      assert.equal(await page.locator('#exitsCard').isVisible(),false);
      assert.match((await view()).erpDetail,/Projected · GPS paused/);
      await page.evaluate(() => document.getElementById('showExitsToggle').click());
      await page.evaluate(() => document.getElementById('showErpToggle').click());
      assert.equal(await page.locator('#erpStrip').isVisible(),false);
      assert.equal((await snapshot(page)).rows,3);
      await page.evaluate(() => document.getElementById('showErpToggle').click());
      assert.match((await view()).erpDetail,/Projected · GPS paused/);
    }
    await page.clock.runFor(2999);
    assert.notEqual((await view()).erpMetrics,paused.erpMetrics,'ETA ticks down through the silent gap');
    await page.clock.runFor(1);
    const expired = await view();
    assert.equal(expired.speedValue,'—');
    assert.equal(expired.deltaValue,'—');
    assert.match(expired.erpMetrics,/\$4\.00 · Crossing in \d+ (?:min|s)/);
    assert.equal(expired.erpLabel.split(' · ')[0],live.erpLabel.split(' · ')[0]);
    const vehicle = value => page.evaluate(value => {
      const input = document.getElementById('erpVehicle');
      input.value = value;
      input.dispatchEvent(new Event('change'));
    },value);
    await vehicle('motorcycle');
    const motorcycle = await view();
    assert.match(motorcycle.erpMetrics,/\$2\.00 · Crossing in \d+ (?:min|s)/);
    assert.equal(motorcycle.erpLabel,expired.erpLabel);
    assert.match(motorcycle.erpDetail,/Projected · GPS paused/);
    await vehicle('car');
    await page.evaluate(() => window.cteFix(286));
    assert.match((await view()).erpDetail,/Projected · GPS paused/,'the first reliable fix is insufficient to resume ERP');
    await page.clock.runFor(1000);
    await page.evaluate(() => window.cteFix(308));
    const recovered = await view();
    assert.equal(recovered.speedValue,'80','valid fixes recover after future and older callbacks');
    assert.match(recovered.erpMetrics,/\$4(?:\.00)? · Crossing in \d+ (?:min|s)/,'Pace restores a fresh price and ETA');
    assert.doesNotMatch(recovered.erpDetail,/Projected/);
    await page.clock.runFor(8*60_000);
    const overdue = await view();
    assert.equal(overdue.erpLabel,recovered.erpLabel.split(' · ')[0]);
    assert.match(overdue.erpMetrics,/^Now \$[\d.]+ · ETA uncertain$/);
    assert.match(overdue.erpDetail,/Current schedule/);
    assert.match(overdue.erpDetail,/Projected · GPS paused/);
    assert.equal(overdue.instrumentY,live.instrumentY);
    assert.equal(await page.evaluate(() => localStorage.getItem('delta-erp-recent')),null);
    await page.close();
  } finally {
    await browser.close();
    await new Promise(resolve => http.close(resolve));
  }
});


test('BKE Dairy Farm and SLE distinguish verified free, unknown, and no mapped gantry in both views', async () => {
  const { http, url } = await preview();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  try {
    for (const [day,unverified,width,height,noGantry] of [
      ['2026-12-12',false,390,844],['2026-12-14',true,320,568],
      ['2026-12-14',true,568,320],['2028-01-03',false,412,915],
      ['2026-12-14',false,320,568,true],['2026-12-14',false,568,320,true]
    ]) {
      const page = await browser.newPage({ viewport:{width,height},serviceWorkers:'block' });
      const at = Date.parse(day+'T08:10:00+08:00');
      await page.clock.install({ time:at-60_000 });
      await page.addInitScript(() => {
        navigator.geolocation.watchPosition = ok => { window.geoOk = ok; return 1; };
        navigator.geolocation.clearWatch = () => {};
      });
      await page.goto(url);
      await page.waitForFunction(() => document.querySelector('#signalText').textContent.includes('Ready'));
      await page.locator('#parkedButton').click();
      await page.waitForFunction(() => window.geoOk);
      await page.clock.pauseAt(at);
      await page.evaluate(async noGantry => {
        const { sampleAt } = await import('./engine.js');
        const { roads } = await (await fetch('./data/roads.json')).json();
        const road = roads.find(row => row.id === (noGantry?'osm-way-21309187':'osm-way-256464657'));
        const distances = noGantry ? [45,50,55,60] : [30,52,74,96];
        for (const [index,along] of distances.entries()) {
          window.geoOk({coords:{...sampleAt(road,along),accuracy:5,speed:(noGantry?18:80)/3.6},timestamp:Date.now()+(index-3)*1000});
        }
      },noGantry);
      assert.equal((await snapshot(page)).road,noGantry?'SLE':'BKE');
      const strip = page.locator('#erpStrip');
      for (const view of ['everydayViewButton','paceViewButton']) {
        await page.evaluate(id => document.getElementById(id).click(),view);
        assert.equal(await strip.isVisible(),true);
        if (noGantry) {
          assert.equal(await page.locator('#erpLabel').innerText(),'No mapped ERP gantry ahead');
          assert.equal(await strip.getAttribute('data-erp-tone'),'unknown');
        }
        if (day==='2026-12-12') {
          assert.equal(await page.locator('#erpLabel').innerText(),'No ERP charge ahead');
          assert.equal(await strip.getAttribute('data-erp-tone'),'free');
        }
        if (unverified) {
          const live=await strip.innerText();
          assert.match(live,/BKE after Dairy Farm Rd[\s\S]*Rate not verified · Crossing in/);
          assert.equal(live.match(/Rate not verified/g).length,1);
          assert.equal(live.match(/Crossing in/g).length,1);
          const geometry=()=>page.evaluate(()=>{
            const strip=document.getElementById('erpStrip');
            const metrics=document.getElementById('erpMetrics');
            return {top:document.getElementById('instrumentGrid').getBoundingClientRect().top,
              height:strip.getBoundingClientRect().height,metricsFit:metrics.scrollWidth<=metrics.clientWidth};
          });
          const initial=await geometry();
          assert.ok(initial.height<=68);
          assert.ok(initial.metricsFit);
          await page.clock.runFor(2200);
          const paused=await geometry();
          assert.equal(paused.top,initial.top);
          assert.equal(paused.height,initial.height);
          assert.match(await strip.innerText(),/GPS paused/);
          for (const along of [118,140]) {
            await page.clock.runFor(1000);
            await page.evaluate(async along=>{
              const {sampleAt}=await import('./engine.js');
              const {roads}=await (await fetch('./data/roads.json')).json();
              const road=roads.find(row=>row.id==='osm-way-256464657');
              window.geoOk({coords:{...sampleAt(road,along),accuracy:5,speed:80/3.6},timestamp:Date.now()});
            },along);
          }
        }
        if (day==='2028-01-03') {
          assert.match(await strip.innerText(),/No ERP estimate available/);
          assert.equal(await page.locator('#erpMetrics').isVisible(),false);
          const status = await page.locator('#erpLabel').evaluate(label => {
            const strip = label.closest('#erpStrip');
            const labelBounds = label.getBoundingClientRect();
            const stripBounds = strip.getBoundingClientRect();
            return {
              centerOffset: labelBounds.top+labelBounds.height/2-stripBounds.top-stripBounds.height/2,
              fontSize:parseFloat(getComputedStyle(label).fontSize),
              fits:label.scrollWidth<=label.clientWidth
            };
          });
          assert.ok(Math.abs(status.centerOffset)<=1,JSON.stringify(status));
          assert.ok(status.fontSize>=17);
          assert.ok(status.fits);
          if (process.env.DELTA_CTE_REFERENCE_DIR)
            await page.screenshot({path:join(process.env.DELTA_CTE_REFERENCE_DIR,'bke-unavailable-'+view.replace('ViewButton','')+'.png')});
        }
      }
      await page.close();
    }
  } finally {
    await browser.close();
    await new Promise(resolve => http.close(resolve));
  }
});

test('live CTE New Year’s Eve closure survives fresh road re-identification in both views', async () => {
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    for (const [view,width,height] of [['everyday',320,568],['pace',568,320]]) {
      const page=await browser.newPage({viewport:{width,height},serviceWorkers:'block'});
      const at=Date.parse('2026-12-31T17:29:30+08:00');
      await page.clock.install({time:at-60_000});
      await page.addInitScript(()=>{
        navigator.geolocation.watchPosition=(ok,error)=>{ window.geoOk=ok; window.geoError=error; return 1; };
        navigator.geolocation.clearWatch=()=>{};
      });
      await page.goto(url);
      await page.waitForFunction(()=>document.querySelector('#signalText').textContent.includes('Ready'));
      await page.locator('#parkedButton').click();
      await page.waitForFunction(()=>window.geoOk);
      await page.clock.pauseAt(at);
      await page.evaluate(async view=>{
        const {sampleAt,Tracker}=await import('./engine.js');
        const data=await (await fetch('./data/roads.json')).json();
        const road=data.roads.find(row=>row.id==='osm-way-652553047');
        const original=Tracker.prototype.update;
        Tracker.prototype.update=function(fix) {
          const state=original.call(this,fix);
          if (!window.reidentify) return state;
          return this.state={...state,status:'identifying',roadMatchStatus:'checking',confidence:'low'};
        };
        window.cteClosureFix=(along,accuracy=5,offset=0)=>window.geoOk({
          coords:{...sampleAt(road,along),accuracy,speed:40/3.6},timestamp:Date.now()+offset});
        document.getElementById(view+'ViewButton').click();
        for(const [index,along] of [5,12,19,26].entries()) window.cteClosureFix(along,5,(index-3)*1000);
      },view);
      const label=page.locator('#erpLabel');
      const instrument=page.locator('#instrumentGrid');
      const expected=/ERP not operating · New Year’s Eve after 13:00 SGT/;
      assert.match(await label.innerText(),expected);
      const top=(await instrument.boundingBox()).y;
      for(const duration of [2,4,12,16]) {
        await page.evaluate(()=>{ window.reidentify=true; });
        for(let second=1;second<=duration;second++) {
          await page.clock.runFor(1000);
          await page.evaluate(()=>window.cteClosureFix(28));
          if (second<=12) assert.match(await label.innerText(),expected);
          assert.equal((await instrument.boundingBox()).y,top);
        }
        if (duration===16) assert.match(await label.innerText(),/Checking road/);
        await page.evaluate(()=>{ window.reidentify=false; });
        await page.clock.runFor(1000);
        await page.evaluate(()=>window.cteClosureFix(29));
        assert.match(await label.innerText(),expected);
      }
      await page.evaluate(()=>window.geoError({code:2,message:'No GPS signal'}));
      assert.doesNotMatch(await label.innerText(),expected);
      await page.close();
    }
  } finally {
    await browser.close();
    await new Promise(resolve=>http.close(resolve));
  }
});

test('live PIE westbound shows readable optional branches before the turn in both dashboard views', async () => {
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    const at=Date.parse('2026-12-30T17:49:41+08:00');
    await page.clock.install({time:at-60_000});
    await page.addInitScript(()=>{
      navigator.geolocation.watchPosition=(ok,error)=>{ window.geoOk=ok; window.geoError=error; return 1; };
      navigator.geolocation.clearWatch=()=>{};
    });
    await page.goto(url);
    await page.waitForFunction(()=>document.querySelector('#signalText').textContent.includes('Ready'));
    await page.locator('#parkedButton').click();
    await page.waitForFunction(()=>window.geoOk);
    await page.clock.pauseAt(at);
    await page.evaluate(async()=>{
      const {sampleAt,Tracker}=await import('./engine.js');
      const {roads}=await (await fetch('./data/roads.json')).json();
      const road=roads.find(row=>row.id==='osm-way-174552510');
      const original=Tracker.prototype.update;
      Tracker.prototype.update=function(fix) {
        const state=original.call(this,fix);
        if (!window.reidentify) return state;
        return this.state={...state,status:'identifying',roadMatchStatus:'checking',confidence:'low'};
      };
      window.pieFix=(along,offset=0)=>window.geoOk({
        coords:{...sampleAt(road,along),accuracy:5,speed:60/3.6},timestamp:Date.now()+offset});
      for(const [index,along] of [150,166,183,199].entries()) window.pieFix(along,(index-3)*1000);
    });
    const branchRows=page.locator('#erpBranches .erp-branch');
    for(const [width,height] of [[320,568],[568,320]]) {
      await page.setViewportSize({width,height});
      for(const view of ['everyday','pace']) {
        await page.evaluate(view=>document.getElementById(view+'ViewButton').click(),view);
        assert.deepEqual(await branchRows.locator('.erp-branch-label').allTextContents(),
          ['If taking CTE southbound','If taking PIE / Serangoon slip']);
        for(const option of await branchRows.all()) {
          assert.match(await option.innerText(),/Rate not verified\s+Crossing in/);
          assert.doesNotMatch(await option.innerText(),/km\/h/);
        }
        assert.equal(await page.locator('#exitList li:not(.empty-exits)').count(),3);
        assert.match(await page.locator('#exitList li').first().innerText(),/CTE/);
        const layout=await page.evaluate(()=>{
          const drive=document.getElementById('driveView');
          const panel=document.getElementById('erpStrip');
          const instruments=document.getElementById('instrumentGrid');
          const nav=document.querySelector('.destination-bar');
          const top=panel.getBoundingClientRect().top;
          const instrumentBottom=instruments.getBoundingClientRect().bottom;
          drive.scrollTop=drive.scrollHeight;
          const fits=[...panel.querySelectorAll('.erp-branch-label,.erp-branch-metrics,.erp-branch-time')]
            .every(row=>row.scrollWidth<=row.clientWidth);
          const navTop=nav.getBoundingClientRect().top;
          const reached=panel.getBoundingClientRect().bottom<=navTop+1;
          const lastExit=document.querySelector('#exitList li:last-child').getBoundingClientRect();
          const exitsReached=lastExit.bottom<=navTop+1 && lastExit.height>=16;
          drive.scrollTop=0;
          return {fits,reached,exitsReached,afterInstruments:top>=instrumentBottom};
        });
        assert.ok(layout.fits,JSON.stringify({width,height,view,layout}));
        assert.ok(layout.reached,JSON.stringify({width,height,view,layout}));
        assert.ok(layout.exitsReached,JSON.stringify({width,height,view,layout}));
        assert.equal(layout.afterInstruments,width>height);
        if(width===320 && process.env.DELTA_CTE_REFERENCE_DIR)
          await page.screenshot({path:join(process.env.DELTA_CTE_REFERENCE_DIR,'pie-optional-'+view+'.png')});
      }
    }
    await page.setViewportSize({width:320,height:568});
    const instrument=page.locator('#instrumentGrid');
    const instrumentTop=(await instrument.boundingBox()).y;
    await page.evaluate(()=>{ window.reidentify=true; });
    for(let second=1;second<=6;second++) {
      await page.clock.runFor(1000);
      await page.evaluate(along=>window.pieFix(along),199+second*16);
      assert.equal((await instrument.boundingBox()).y,instrumentTop);
      if (second<=4) {
        assert.equal(await branchRows.count(),2);
        for(const option of await branchRows.all()) {
          assert.match(await option.innerText(),/Checking route/);
          assert.doesNotMatch(await option.innerText(),/Crossing in/);
        }
      }
    }
    assert.equal(await branchRows.count(),0,'expired optional context clears');
    await page.evaluate(()=>{ window.reidentify=false; });
    await page.clock.runFor(1000);
    await page.evaluate(()=>{ window.pieFix(311); window.pieFix(312); });
    assert.equal(await branchRows.count(),0,'a duplicate timestamp cannot confirm recovery');
    await page.clock.runFor(1000);
    await page.evaluate(()=>window.pieFix(327));
    assert.equal(await branchRows.count(),2,'the second distinct reliable fix restores the options');
    await page.evaluate(()=>window.geoError({code:2,message:'No GPS signal'}));
    assert.equal(await branchRows.count(),0,'a missed GPS fix does not keep a speculative route visible');
    assert.match(await page.locator('#erpLabel').innerText(),/Checking GPS/);
    assert.equal((await instrument.boundingBox()).y,instrumentTop,'the optional-only panel keeps its height during a GPS pause');
    await page.close();
  } finally {
    await browser.close();
    await new Promise(resolve=>http.close(resolve));
  }
});

test('both views show a conservative cutoff buffer at a far CTE quote', async () => {
  const { http, url } = await preview();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport:{width:390,height:844}, serviceWorkers:'block' });
    const at = Date.parse('2026-12-08T08:01:30+08:00');
    await page.clock.install({ time:at-60_000 });
    await page.addInitScript(() => {
      navigator.geolocation.watchPosition = ok => { window.geoOk = ok; return 1; };
      navigator.geolocation.clearWatch = () => {};
    });
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('#signalText').textContent.includes('Ready'));
    await page.locator('#parkedButton').click();
    await page.waitForFunction(() => window.geoOk);
    await page.clock.pauseAt(at);
    await page.evaluate(async () => {
      const { sampleAt } = await import('./engine.js');
      const { roads } = await (await fetch('./data/roads.json')).json();
      const road = roads.find(row => row.id === 'osm-way-583979026');
      window.bufferFix = (along,accuracy,offset=0,speed=80) => window.geoOk({
        coords:{ ...sampleAt(road,along), accuracy,speed:speed/3.6 }, timestamp:Date.now()+offset
      });
      for (const [index,along] of [60,82,104,126].entries()) window.bufferFix(along,5,(index-3)*1000);
    });
    const strip = page.locator('#erpStrip');
    assert.match(await strip.innerText(),/If you stay on CTE/);
    assert.match(await strip.innerText(),/\$2 · Crossing in ~3 min/);
    assert.match(await strip.innerText(),/Est. 36 s to spare · rises 08:05 SGT/);
    await page.evaluate(() => document.getElementById('paceViewButton').click());
    assert.match(await strip.innerText(),/\$2 · Crossing in 2 min 31 s/);
    assert.match(await strip.innerText(),/Est. 36 s to spare · rises 08:05 SGT/);
    assert.doesNotMatch(await strip.innerText(),/Then:|km\/h/);
    assert.equal((await snapshot(page)).rows,3);
    await page.clock.runFor(1000);
    await page.evaluate(() => window.bufferFix(148,24));
    assert.match(await strip.innerText(),/paused/i);
    assert.match(await strip.innerText(),/Rises 08:05 SGT/);
    assert.doesNotMatch(await strip.innerText(),/to spare|km\/h|\(\d+:\d+\)/);
    await page.setViewportSize({width:320,height:568});
    const paceInstrumentTop=(await page.locator('#instrumentGrid').boundingBox()).y;
    await page.clock.runFor(1000);
    await page.evaluate(()=>window.bufferFix(148,5,0,0));
    assert.equal(await page.locator('#speedValue').innerText(),'0');
    assert.equal(await page.locator('#speedStatus').innerText(),'STOPPED');
    assert.equal((await page.locator('#instrumentGrid').boundingBox()).y,paceInstrumentTop);
    assert.doesNotMatch(await strip.innerText(),/GPS paused|\d+:\d+|km\/h/);
    for (const view of ['paceViewButton','everydayViewButton']) {
      await page.evaluate(id=>document.getElementById(id).click(),view);
      assert.match(await strip.innerText(),/ERP estimate resumes when moving/);
      const statusFits=await page.locator('#erpLabel').evaluate(label=>{
        const status=label.getBoundingClientRect();
        const strip=label.closest('#erpStrip').getBoundingClientRect();
        return label.scrollWidth<=label.clientWidth && label.scrollHeight<=label.clientHeight &&
          status.top>=strip.top && status.bottom<=strip.bottom;
      });
      assert.ok(statusFits,`stopped ERP status fits at 320px with ${view}`);
    }
    await page.clock.runFor(1000);
    await page.evaluate(()=>window.bufferFix(170,5));
    assert.equal(await page.locator('#speedValue').innerText(),'80');
    assert.match(await strip.innerText(),/Checking GPS/);
    await page.clock.runFor(1000);
    await page.evaluate(()=>window.bufferFix(192,5));
    assert.match(await strip.innerText(),/\$2/);
    assert.doesNotMatch(await strip.innerText(),/GPS paused|resumes when moving/);

    await page.close();
  } finally {
    await browser.close();
    await new Promise(resolve => http.close(resolve));
  }
});

test('live ERP waits for two precise fixes after a pause and reserves space through a charged crossing', async () => {
  const { http, url } = await preview();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport:{width:412,height:915},serviceWorkers:'block' });
    const at = Date.parse('2026-12-17T07:50:26+08:00');
    await page.clock.install({ time:at-60_000 });
    await page.addInitScript(() => {
      navigator.geolocation.watchPosition = ok => { window.geoOk = ok; return 1; };
      navigator.geolocation.clearWatch = () => {};
    });
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('#signalText').textContent.includes('Ready'));
    await page.locator('#parkedButton').click();
    await page.locator('#paceViewButton').click();
    await page.waitForFunction(() => window.geoOk);
    await page.clock.pauseAt(at);
    await page.evaluate(async () => {
      const { sampleAt } = await import('./engine.js');
      const { roads } = await (await fetch('./data/roads.json')).json();
      const path = ['osm-way-652551699','osm-way-482108838','osm-way-482108839'];
      window.precisionFix = (index,along,accuracy) => {
        const road = roads.find(candidate => candidate.id === path[index]);
        window.geoOk({ coords:{ ...sampleAt(road,along),accuracy,speed:72/3.6 },timestamp:Date.now() });
      };
    });
    const fix = async (along,accuracy,index=0) => {
      await page.clock.runFor(1000);
      await page.evaluate(([index,along,accuracy]) => window.precisionFix(index,along,accuracy),[index,along,accuracy]);
    };
    const strip = page.locator('#erpStrip');
    const metrics = page.locator('#erpMetrics');
    await fix(60,21);
    assert.equal(await strip.isVisible(),false,'an unconfirmed match cannot show the ERP strip');
    await fix(81,21);
    assert.equal(await strip.innerText(),'Checking ERP ahead');
    const compactHeight = (await strip.boundingBox()).height;
    await fix(102,21);
    assert.equal((await strip.boundingBox()).height,compactHeight);
    await fix(123,20);
    assert.match(await metrics.innerText(),/\$1.00 · Crossing in \d+ (?:min|s)/,'normal 20 m fixes work before a pause');
    await fix(144,21);
    await fix(165,18);
    assert.match(await strip.innerText(),/GPS .*paused/);
    await fix(186,19);
    await fix(207,18);
    assert.match(await strip.innerText(),/Projected · GPS paused/);
    await page.evaluate(() => {
      window.precisionFix(0,207,18);
      document.getElementById('everydayViewButton').click();
      document.getElementById('paceViewButton').click();
    });
    assert.match(await strip.innerText(),/Projected · GPS paused/,'duplicate callbacks and rerenders cannot finish recovery');
    await fix(228,18);
    assert.match(await metrics.innerText(),/\$1.00 · Crossing in \d+ (?:min|s)/);
    assert.doesNotMatch(await strip.innerText(),/Projected/);
    const steady = await snapshot(page);
    const instrumentY = (await page.locator('#instrumentGrid').boundingBox()).y;
    await fix(4,18,1);
    assert.equal(await strip.innerText(),'Checking ERP ahead');
    assert.equal((await page.locator('#instrumentGrid').boundingBox()).y,instrumentY);
    const crossing = await snapshot(page);
    assert.equal(crossing.speed,steady.speed);
    assert.match(crossing.delta,/\d/);
    assert.equal(crossing.rows,3);
    await fix(16,18,2);
    assert.doesNotMatch(await strip.innerText(),/Checking ERP ahead|\$1.00/);
    await page.close();
  } finally {
    await browser.close();
    await new Promise(resolve => http.close(resolve));
  }
});

test('parked ERP lookup uses SGT schedules, saves gantries and compares chosen crossing times', async () => {
  const { http, url } = await preview();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({ viewport:{width:412,height:915},serviceWorkers:'block' });
    const page = await context.newPage();
    const at = Date.parse('2026-12-17T17:54:00+08:00');
    await page.clock.install({ time:at-60_000 });
    await page.addInitScript(() => {
      window.watchCount=0;
      navigator.geolocation.watchPosition=()=>++window.watchCount;
    });
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedErpButton').click();
    assert.equal(await page.evaluate(()=>window.watchCount),0,'parked lookup requires no location request');
    await page.clock.pauseAt(at);
    const click = locator => locator.evaluate(node=>node.click());
    await click(page.getByRole('button',{name:'Gantries'}));
    const search = page.getByRole('searchbox');
    await search.fill('pie westbound');
    assert.match(await page.locator('.lookup-result').filter({hasText:'PIE at Woodsville Flyover'}).innerText(),/PIE westbound/);
    await search.fill('cte northbound');
    const before = page.locator('.lookup-result').filter({hasText:'CTE before PIE exit'});
    const after = page.locator('.lookup-result').filter({hasText:'CTE after PIE'});
    assert.match(await before.innerText(),/CTE northbound/);
    await click(after);
    assert.match(await page.locator('.lookup-quote').innerText(),/\$4.00[\s\S]*\$3.50 from 17:55 SGT/);
    await page.clock.runFor(60_000);
    assert.match(await page.locator('.lookup-price').innerText(),/\$3.50/);
    await click(page.getByRole('button',{name:'☆ Save'}));
    await click(page.getByRole('button',{name:/17:35–17:55/}));
    assert.equal(await page.locator('input[type=time]').inputValue(),'17:35');
    assert.equal(await page.locator('.lookup-price').innerText(),'$4.00');
    await click(page.getByRole('button',{name:/ERP pricing/}));
    await click(before);
    await page.locator('input[type=time]').fill('17:25');
    assert.match(await page.locator('.lookup-quote').innerText(),/Unavailable[\s\S]*\$0.50 from 17:30 SGT/);
    await click(page.getByRole('button',{name:'☆ Save'}));
    await page.clock.resume();
    await page.reload();
    await page.waitForFunction(() => document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedErpButton').click();
    await page.getByRole('button',{name:'Gantries'}).click();
    await page.getByRole('button',{name:'Saved only'}).click();
    assert.equal(await page.locator('.lookup-result').count(),2);
    await page.getByRole('button',{name:'Compare saved gantries'}).click();
    const fields = page.locator('.lookup-comparison-row input[type=time]');
    assert.equal(await fields.count(),2);
    await page.locator('#erpLookup input[type=date]').fill('2026-12-17');
    await page.getByLabel('Crossing time for CTE before PIE exit').fill('17:50');
    await page.getByLabel('Crossing time for CTE after PIE').fill('17:55');
    assert.equal(await page.locator('.lookup-total-amount').innerText(),'$4.50');
    await page.getByLabel('Crossing time for CTE before PIE exit').fill('17:55');
    assert.equal(await page.locator('.lookup-total-amount').innerText(),'$4.00');
    await page.getByRole('checkbox',{name:'Include CTE before PIE exit'}).uncheck();
    assert.equal(await page.locator('.lookup-total-amount').innerText(),'$3.50');
    await page.getByRole('checkbox',{name:'Include CTE before PIE exit'}).check();
    await page.getByLabel('Crossing time for CTE before PIE exit').fill('18:00');
    assert.equal(await page.locator('.lookup-total-amount').innerText(),'Unavailable');
    await page.locator('#erpLookup input[type=date]').fill('2026-12-25');
    assert.equal(await page.locator('.lookup-total-amount').innerText(),'$0.00');
    await page.locator('#erpLookup input[type=date]').fill('2027-01-01');
    assert.equal(await page.locator('.lookup-total-amount').innerText(),'$0.00');
    await page.locator('#erpLookup input[type=date]').fill('2027-01-04');
    assert.equal(await page.locator('.lookup-total-amount').innerText(),'$5.00');
    await page.getByLabel('Crossing time for CTE before PIE exit').fill('17:30');
    assert.equal(await page.locator('.lookup-total-amount').innerText(),'$5.00');
    await page.getByLabel('Crossing time for CTE before PIE exit').fill('17:10');
    assert.equal(await page.locator('.lookup-total-amount').innerText(),'$5.00');
    await page.locator('#erpLookup input[type=date]').fill('2027-03-01');
    assert.equal(await page.locator('.lookup-total-amount').innerText(),'$5.00');
    assert.match(await page.locator('.lookup-compare').innerText(),/Check current LTA rates/);
    await page.locator('#erpLookup input[type=date]').fill('2028-01-03');
    assert.equal(await page.locator('.lookup-total-amount').innerText(),'Unavailable');
    assert.equal(await page.evaluate(()=>window.watchCount),0);
    await page.getByRole('button',{name:/ERP pricing/}).click();
    await page.getByRole('button',{name:'Saved only'}).click();
    await page.getByRole('searchbox').fill('pie westbound');
    await page.getByRole('button',{name:'Save gantry PIE at Woodsville Flyover'}).click();
    assert.equal(await page.getByRole('button',{name:/Create journey from saved gantries.*CTE northbound/}).isVisible(),true);
    await context.close();
  } finally {
    await browser.close();
    await new Promise(resolve => http.close(resolve));
  }
});

test('ERP preserves edits and the Drive watch across moving, weak and denied GPS', async () => {
  const { http, url } = await preview();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport:{width:390,height:844},serviceWorkers:'block' });
    const at=Date.parse('2026-12-21T17:36:00+08:00');
    await page.clock.install({time:at-60_000});
    await page.addInitScript(() => {
      window.watchCount=0;
      window.clearCount=0;
      navigator.geolocation.watchPosition = (ok,error) => { window.geoOk=ok; window.geoError=error; return ++window.watchCount; };
      navigator.geolocation.clearWatch = () => { window.clearCount++; };
    });
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedButton').click();
    await page.waitForFunction(() => window.geoOk);
    await page.clock.pauseAt(at);
    await page.locator('#paceViewButton').click();
    await page.evaluate(async () => {
      const { sampleAt } = await import('./engine.js');
      const { roads } = await (await fetch('./data/roads.json')).json();
      const road = roads.find(candidate=>candidate.id==='osm-way-583979026');
      window.driveFix=(along,speed)=>window.geoOk({
        coords:{...sampleAt(road,along),accuracy:5,speed},timestamp:Date.now()
      });
      window.driveFix(110,0);
    });
    await page.clock.runFor(1000);
    await page.evaluate(()=>window.driveFix(110,0));
    await page.locator('#erpDestination').click();
    await page.getByRole('button',{name:'Create journey',exact:true}).click();
    await page.getByRole('searchbox').fill('cte northbound');
    await page.getByRole('checkbox',{name:/CTE before PIE exit/}).check();
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.getByLabel('Journey name').fill('Unfinished journey');
    await page.clock.runFor(500);
    await page.evaluate(()=>window.driveFix(130,20));
    assert.equal(await page.getByLabel('Journey name').inputValue(),'Unfinished journey');
    await page.evaluate(()=>window.geoError({code:1,message:'Denied'}));
    assert.equal(await page.getByLabel('Journey name').inputValue(),'Unfinished journey');
    await page.locator('#settingsButton').click();
    assert.equal(await page.locator('#infoDrawer').isVisible(),true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#settingsButton').evaluate(node=>node===document.activeElement),true);
    await page.getByRole('button',{name:'GPS blocked session'}).click();
    await page.getByRole('button',{name:'Resume drive',exact:true}).click();
    assert.equal(await page.locator('#paceViewButton').getAttribute('aria-pressed'),'true');
    assert.deepEqual(await page.evaluate(()=>[window.watchCount,window.clearCount]),[1,1]);
    await page.locator('#erpDestination').click();
    assert.equal(await page.getByLabel('Journey name').inputValue(),'Unfinished journey');
    await page.locator('#settingsButton').click();
    await page.locator('#demoButton').click();
    assert.match(await page.locator('#driveSessionMessage').innerText(),/Wait until parked to change modes/);
    await page.keyboard.press('Escape');
    await page.clock.runFor(2100);
    await page.locator('#settingsButton').click();
    await page.locator('#demoButton').click();
    assert.equal(await page.locator('#modeBadge').innerText(),'DEMO · SIMULATED');
    assert.deepEqual(await page.evaluate(()=>[window.watchCount,window.clearCount]),[1,1]);
    await page.locator('#settingsButton').click();
    await page.locator('#liveButton').click();
    await page.waitForFunction(() => window.watchCount===2);
    await page.close();
  } finally {
    await browser.close();
    await new Promise(resolve => http.close(resolve));
  }
});

test('parked startup and the journey editor fit small phones and compare without saving changes', async () => {
  const { http,url }=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    const at=Date.parse('2026-12-17T17:35:00+08:00');
    await page.clock.install({time:at-60_000});
    await page.addInitScript(()=>{
      window.locationRequests=0;
      navigator.geolocation.watchPosition=()=>{window.locationRequests++;return 1;};
      navigator.geolocation.getCurrentPosition=()=>{window.locationRequests++;};
    });
    await page.goto(url);
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedErpButton').click();
    await page.clock.pauseAt(at);
    const click=locator=>locator.evaluate(node=>node.click());
    await page.getByRole('button',{name:'Look up gantry rates'}).click();
    assert.ok(await page.getByRole('searchbox').isVisible());
    assert.equal(await page.evaluate(()=>window.locationRequests),0);
    await page.getByRole('button',{name:'History',exact:true}).click();
    assert.match(await page.locator('#erpLookup').innerText(),/open the drive here to save it as a journey/);
    await page.getByRole('button',{name:'Journeys',exact:true}).click();
    assert.equal(await page.locator('#setupPanel').count(),0);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#erpLookup').isVisible(),true,'Escape from idle ERP stays parked');
    await click(page.getByRole('button',{name:'Create journey',exact:true}));
    await page.getByRole('searchbox').fill('cte northbound');
    await click(page.getByRole('checkbox',{name:/CTE after PIE/}));
    await click(page.getByRole('checkbox',{name:/CTE before PIE exit/}));
    assert.match(await page.locator('.journey-order-row').first().innerText(),/before PIE/);
    await click(page.getByRole('button',{name:'Continue'}));
    await page.getByLabel('Journey name').fill('Home to work');
    await page.getByLabel('Time is based on').selectOption('first');
    assert.ok(await page.getByRole('button',{name:/First crossing time/}).isVisible());
    await page.getByLabel('Time is based on').selectOption('departure');
    assert.match(await page.locator('.journey-timing-help').innerText(),/three reliable drives/);
    await click(page.getByRole('button',{name:/Departure time/}));
    await page.locator('dialog input[type=time]').fill('17:35');
    await click(page.getByRole('button',{name:'Set time',exact:true}));
    const setFirstInterval=async()=>{
      await click(page.getByRole('button',{name:'Set interval',exact:true}));
      assert.equal(await page.getByRole('dialog').isVisible(),true);
      for (let minute=0;minute<15;minute++) await click(page.getByRole('button',{name:'Increase interval'}));
      await click(page.getByRole('button',{name:'Apply interval'}));
    };
    await setFirstInterval();
    await page.getByLabel('Time is based on').selectOption('first');
    await click(page.getByRole('button',{name:/Previous step/}));
    await click(page.getByRole('checkbox',{name:/CTE before PIE exit/}));
    await click(page.getByRole('checkbox',{name:/CTE before PIE exit/}));
    await click(page.getByRole('button',{name:'Continue'}));
    await page.getByLabel('Time is based on').selectOption('departure');
    assert.match(await page.locator('.journey-timing-help').innerText(),/Travel time needed/);
    await setFirstInterval();
    await page.setViewportSize({width:412,height:915});
    const between=page.locator('.journey-timeline-row').nth(1).getByRole('button');
    await click(between);
    const estimate=await page.locator('.journey-stepper strong').innerText();
    const [mins,secs]=estimate.includes(':')?estimate.split(':').map(Number):[parseInt(estimate,10),0];
    const steps=(60 - (mins*60+secs))/15;
    for (let count=0;count<Math.abs(steps);count++)
      await click(page.getByRole('button',{name:(steps>0?'Increase':'Decrease')+' interval'}));
    await click(page.getByRole('button',{name:'Apply interval'}));
    await click(page.getByRole('button',{name:'Save journey'}));
    await click(page.getByRole('button',{name:/^(Plan|Saved schedule)$/}));
    assert.equal(await page.locator('.lookup-total-amount').innerText(),'$5.00');
    await click(page.getByText('How this was calculated',{exact:true}));
    for (const [time,total] of [['17:35','$5.00'],['17:39','$4.50'],['17:40','$4.00'],['17:44','$3.50'],['17:45','Rate not confirmed']]) {
      const row=page.locator('.lookup-result').filter({hasText:time+' SGT'});
      assert.equal(await row.locator(':scope > strong').innerText(),total);
    }
    await click(page.getByText('Adjust date and time',{exact:true}));
    await click(page.getByRole('button',{name:'+5 min',exact:true}));
    assert.equal(await page.locator('.lookup-total-amount').innerText(),'$4.00');
    await click(page.getByRole('button',{name:/Journey details/}));
    await click(page.getByRole('button',{name:/^(Plan|Saved schedule)$/}));
    assert.equal(await page.locator('.lookup-total-amount').innerText(),'$5.00');
    await page.close();
  } finally { await browser.close();await new Promise(resolve=>http.close(resolve)); }
});

test('live ERP saves only bracketed local crossings and parked ending handles stale GPS', async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:412,height:915},serviceWorkers:'block'});
    const at=Date.parse('2026-12-17T07:50:26+08:00');
    await page.clock.install({time:at-60_000});
    await page.addInitScript(()=>{
      localStorage.setItem('delta-erp-history-settings',JSON.stringify({origins:true}));
      window.wakeReleases=0;
      Object.defineProperty(navigator,'wakeLock',{value:{request:async()=>{
        const lock=new EventTarget();
        lock.release=async()=>{window.wakeReleases++;};
        return lock;
      }}});
      navigator.geolocation.watchPosition=ok=>{window.geoOk=ok;return 1;};
      navigator.geolocation.clearWatch=()=>{window.cleared=true;};
    });
    await page.goto(url);
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedButton').click();
    await page.waitForFunction(()=>window.geoOk);
    await page.clock.pauseAt(at);
    const click=locator=>locator.evaluate(node=>node.click());
    await page.evaluate(async()=>{
      const {sampleAt}=await import('./engine.js');
      const {roads}=await (await fetch('./data/roads.json')).json();
      const ids=['osm-way-652551699','osm-way-482108838','osm-way-482108839'];
      window.journeyFix=(index,along,accuracy,speed)=>window.geoOk({
        coords:{...sampleAt(roads.find(road=>road.id===ids[index]),along),accuracy,speed},
        timestamp:Date.now(),
      });
    });
    for (const [index,along] of [[0,161],[0,181],[0,201],[0,221],[0,241],[1,17],[2,5]]) {
      await page.clock.runFor(1000);
      await page.evaluate(([index,along])=>window.journeyFix(index,along,5,20),[index,along]);
    }
    const captured=await page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-recent')));
    assert.deepEqual(captured.map(drive=>drive.events.map(event=>event.id)),[[31]]);
    assert.deepEqual(Object.keys(captured[0].events[0]).sort(),['id','time']);
    assert.equal(captured[0].startedAt,null);
    assert.equal(captured[0].origin,undefined);
    assert.equal(typeof captured[0].firstFixOrigin?.latitude,'number');
    await click(page.locator('#driveDestination'));
    assert.equal(await page.getByRole('dialog',{name:'Drive in progress'}).isVisible(),true);
    await click(page.getByRole('button',{name:'Resume drive'}));
    await click(page.locator('#erpDestination'));
    assert.equal(await page.getByRole('button',{name:'Journeys'}).isVisible(),true);
    assert.equal(await page.locator('#erpLookup').getByRole('button',{name:'I’m parked — end drive'}).count(),0);
    await click(page.locator('#sessionAction'));
    await page.clock.runFor(500);
    await page.evaluate(()=>window.journeyFix(2,6,24,0));
    await click(page.getByRole('button',{name:'I’m parked — end drive'}));
    assert.match(await page.locator('#driveSessionDialog').innerText(),/Wait until parked/);
    await page.clock.runFor(1700);
    await click(page.getByRole('button',{name:'I’m parked — end drive'}));
    assert.equal(await page.locator('#erpLookup').isVisible(),true);
    assert.equal(await page.evaluate(()=>window.cleared),true);
    assert.equal(await page.evaluate(()=>window.wakeReleases),0,'ending Drive leaves the visible app awake');
    assert.match(await page.locator('#sessionEnded').innerText(),/Drive ended.*1 ERP crossing recorded this drive/);
    const recent=page.locator('.journey-card').filter({hasText:'recent drive'});
    assert.match(await recent.innerText(),/CTE after Braddell Rd/);
    await click(page.getByRole('button',{name:'History'}));
    await page.getByRole('button',{name:'Dismiss',exact:true}).click();
    assert.equal(await page.locator('#historyDestination').evaluate(node=>document.activeElement===node),true);
    assert.ok(await page.locator('.drive-summary').getByRole('button',{name:'Create journey from drive'}).isVisible());
    assert.match(await page.locator('.drive-summary').innerText(),/First reliable GPS location · .+/);
    await click(page.locator('.drive-summary').getByRole('button',{name:'View drive'}));
    assert.match(await page.locator('.route-timeline').innerText(),/Departure unobserved[\s\S]*First reliable GPS location\s+.+/);
    await click(page.getByRole('button',{name:'Create journey from drive'}));
    assert.equal(await page.locator('#erpDestination').getAttribute('aria-current'),'page');
    await page.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.equal(await page.locator('#historyDestination').getAttribute('aria-current'),'page');
    await click(page.getByRole('button',{name:'Create journey from drive'}));
    assert.match(await page.locator('#erpLookup').innerText(),/Review journey|First crossing time/);
    await click(page.getByRole('button',{name:'Save journey',exact:true}));
    await page.reload();
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await click(page.locator('#parkedErpButton'));
    const saved=page.locator('.journey-card').filter({hasText:'CTE after Braddell Rd'});
    assert.match(await saved.innerText(),/Saved first crossing/);
    await click(saved.locator('.journey-detail-link'));
    await click(page.getByRole('button',{name:/^(Plan|Saved schedule)$/}));
    assert.match(await page.locator('.planner-answer').innerText(),/Rate at first crossing/);
    assert.doesNotMatch(await page.locator('.planner-answer').innerText(),/typical|saved travel times|matching drive/i);
    assert.match(await page.locator('.planner-cell[aria-pressed=true]').getAttribute('aria-label'),/Crossing rate/);
    await click(page.getByRole('button',{name:/Journey details/}));
    await click(page.getByRole('button',{name:'Edit',exact:true}));
    await page.getByLabel('Journey name').fill('Morning CTE');
    await click(page.getByRole('button',{name:'Continue',exact:true}));
    await click(page.getByRole('button',{name:'Continue',exact:true}));
    assert.equal(await page.getByLabel('Comparison timing').count(),0);
    assert.doesNotMatch(await page.locator('#erpLookup').innerText(),/Manual fallback|0 s to last ERP/);
    await click(page.getByRole('button',{name:'Save journey',exact:true}));
    assert.match(await page.locator('#erpLookup').innerText(),/Morning CTE/);
    await click(page.getByRole('button',{name:'Manage routes'}));
    await click(page.getByRole('button',{name:'Add alternative route'}));
    await page.getByLabel('Route name').fill('Via PIE');
    await page.getByLabel('Road checkpoints in order').fill('PIE E');
    await click(page.getByRole('button',{name:'Continue',exact:true}));
    await click(page.getByRole('button',{name:'Continue',exact:true}));
    await click(page.getByRole('button',{name:'Save journey',exact:true}));
    assert.match(await page.locator('#erpLookup').innerText(),/Via PIE/);
    await click(page.getByRole('button',{name:/Journey details/}));
    await click(page.getByRole('button',{name:/ERP pricing/}));
    await click(page.getByRole('button',{name:'History'}));
    await click(page.locator('.drive-summary').getByRole('button',{name:'View drive'}));
    assert.match(await page.locator('#erpLookup').innerText(),/GPS-bracketed/);
    await click(page.getByRole('button',{name:'Correct route assignment'}));
    await page.getByRole('dialog',{name:'Correct route assignment'}).locator('select').selectOption({label:'Morning CTE · Via PIE'});
    await click(page.getByRole('button',{name:'Save assignment'}));
    assert.match(await page.locator('#erpLookup').innerText(),/Via PIE · manual/);
    await page.reload();
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await click(page.locator('#parkedErpButton'));
    await click(page.getByRole('button',{name:'History'}));
    assert.equal(await page.locator('.journey-card').count(),1);
    assert.match(await page.locator('.drive-summary').innerText(),/Morning CTE · Via PIE/);
    await click(page.locator('.drive-summary').getByRole('button',{name:'View drive'}));
    assert.match(await page.locator('#erpLookup').innerText(),/Via PIE · manual/);
    await click(page.getByRole('button',{name:'Correct route assignment'}));
    await page.getByRole('dialog',{name:'Correct route assignment'}).locator('select').selectOption('exclude');
    await click(page.getByRole('button',{name:'Save assignment'}));
    assert.match(await page.locator('#erpLookup').innerText(),/Excluded from route timing/);
    assert.match(await page.locator('#erpLookup').innerText(),/restore automatic matching/);
    await click(page.locator('#settingsButton'));
    await page.evaluate(()=>{window.confirm=()=>true;});
    await click(page.locator('#erpHistorySettings > summary'));
    await click(page.locator('.settings-removal > summary'));
    await click(page.locator('#clearRecentErp'));
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-recent'))),[]);
    assert.equal(await page.locator('#erpOriginsEnabled').isChecked(),true);
    assert.equal(await page.locator('#erpOriginForm').count(),0);
    await click(page.getByRole('button',{name:'Manage saved places'}));
    const places=page.locator('#savedPlaces');
    await click(places.getByRole('button',{name:'Add saved place'}));
    await click(places.getByRole('button',{name:'Save place',exact:true}));
    assert.match(await places.locator('#placeNameError').innerText(),/Enter a place name/);
    await places.getByLabel('Place name').fill('Home');
    await page.evaluate(()=>{navigator.geolocation.getCurrentPosition=(_,error)=>error({code:1});});
    await click(places.getByRole('button',{name:'Use current GPS'}));
    assert.match(await places.locator('#placeStatus').innerText(),/GPS is unavailable/);
    await page.evaluate(()=>{navigator.geolocation.getCurrentPosition=ok=>ok({coords:{latitude:1.30123,longitude:103.80123,accuracy:8}});});
    await click(places.getByRole('button',{name:'Use current GPS'}));
    assert.match(await places.locator('.place-preview-caption').innerText(),/GPS ±8 m/);
    await click(places.getByRole('button',{name:'Save place',exact:true}));
    await click(places.getByRole('button',{name:'Edit Home'}));
    await places.getByLabel('Radius (m)').fill('99');
    await click(places.getByRole('button',{name:'Save place',exact:true}));
    assert.match(await places.locator('#placeRadiusError').innerText(),/100 to 2,000/);
    await places.getByLabel('Radius (m)').fill('350');
    await click(places.getByRole('button',{name:'Save place',exact:true}));
    await click(places.getByRole('button',{name:'Edit Home'}));
    assert.equal(await places.getByLabel('Radius (m)').inputValue(),'350');
    await click(places.getByRole('button',{name:'Cancel'}));
    await click(page.locator('#settingsButton'));
    await click(page.locator('#erpOriginsEnabled'));
    assert.match(await page.locator('#recentErpStatus').innerText(),/Collection paused/);
    await click(page.locator('#eraseErpOrigins'));
    assert.match(await page.locator('#recentErpStatus').innerText(),/Starting locations erased/);
    await page.close();
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('a delayed drive launch keeps ERP focus and starts at most one requested watch', async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  let releaseMap;
  const mapGate=new Promise(resolve=>{releaseMap=resolve;});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
    await page.route('**/data/roads.json',async route=>{await mapGate;await route.continue();});
    await page.addInitScript(()=>{
      window.watches=0;
      window.motionRequests=0;
      window.wakeReleases=0;
      Object.defineProperty(navigator,'wakeLock',{value:{request:async()=>{
        const lock=new EventTarget();
        lock.release=async()=>{
          window.wakeReleases++;
          setTimeout(()=>lock.dispatchEvent(new Event('release')),100);
        };
        return lock;
      }}});
      navigator.geolocation.watchPosition=ok=>{window.geoOk=ok;return ++window.watches;};
      navigator.geolocation.clearWatch=()=>{};
      window.DeviceMotionEvent.requestPermission=()=>{window.motionRequests++;return Promise.resolve('granted');};
    });
    await page.goto(url);
    await page.locator('#parkedErpButton').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#erpLookup').isVisible(),true);
    assert.deepEqual(await page.evaluate(()=>[window.watches,window.motionRequests]),[0,0]);
    await page.locator('#driveDestination').click();
    await page.locator('#driveDestination').click();
    assert.deepEqual(await page.evaluate(()=>[window.watches,window.motionRequests]),[0,0]);
    await page.locator('#erpDestination').click();
    await page.getByRole('button',{name:'Create journey',exact:true}).click();
    const search=page.getByRole('searchbox');
    await search.fill('cte');
    releaseMap();
    await page.waitForFunction(()=>window.watches===1);
    assert.equal(await page.locator('#erpLookup').isVisible(),true);
    assert.equal(await search.inputValue(),'cte');
    assert.equal(await search.evaluate(node=>node===document.activeElement),true);
    await search.fill('cte northbound');
    await page.getByRole('checkbox',{name:/CTE before PIE exit/}).check();
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.getByLabel('Journey name').fill('Map still loading');
    await page.locator('#driveDestination').click();
    assert.deepEqual(await page.evaluate(()=>[window.watches,window.motionRequests]),[1,0]);
    assert.equal(await page.locator('#sessionActionStatus').innerText(),'Waiting for GPS');
    await page.evaluate(()=>window.geoOk({coords:{latitude:1.3,longitude:103.8,accuracy:30,speed:0},timestamp:Date.now()-100}));
    assert.equal(await page.locator('#wakeButton').getAttribute('aria-pressed'),'true');
    await page.evaluate(()=>window.geoOk({coords:{latitude:1.3,longitude:103.8,accuracy:5,speed:0},timestamp:Date.now()}));
    await page.locator('#settingsButton').click();
    await page.waitForFunction(()=>document.getElementById('wakeButton').getAttribute('aria-pressed')==='true');
    assert.equal(await page.locator('#sessionActionStatus').innerText(),'Live');
    await page.locator('#wakeButton').click();
    assert.equal(await page.locator('#wakeButton').getAttribute('aria-pressed'),'false');
    assert.equal(await page.locator('#wakeButton').innerText(),'Screen awake: off');
    assert.equal(await page.evaluate(()=>window.wakeReleases),1);
    await page.keyboard.press('Escape');
    await page.locator('#driveDestination').click();
    assert.equal(await page.locator('#driveSessionDialog').isVisible(),true);
    await page.evaluate(()=>{
      window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
      window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
    });
    assert.equal(await page.locator('#driveSessionDialog').isVisible(),false);
    assert.equal(await page.locator('#erpLookup').isVisible(),true);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(()=>window.watches),1,'a restored idle page cannot restart tracking on Escape');
    await page.locator('#driveDestination').click();
    assert.equal(await page.evaluate(()=>window.watches),2,'an explicit Drive tap starts the new watch');
    await page.close();
  } finally {releaseMap();await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('the initial live confirmation opens Drive and unavailable GPS does not gate ERP', async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    await page.addInitScript(()=>Object.defineProperty(navigator,'geolocation',{value:undefined}));
    await page.goto(url);
    await page.locator('#parkedButton').click();
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('unavailable'));
    assert.equal(await page.locator('#drivePanel').isVisible(),true);
    assert.equal(await page.locator('#setupPanel').count(),0);
    await page.locator('#erpDestination').click();
    assert.equal(await page.getByRole('button',{name:'Journeys'}).isVisible(),true);
    assert.equal(await page.locator('#erpLookup').getByRole('button',{name:'Return to Drive'}).count(),0);
    await page.close();
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('automatic ERP comparisons use observed inputs and preserve saved manual offsets', async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:412,height:915},serviceWorkers:'block'});
    const at=Date.parse('2026-12-17T17:50:00+08:00');
    await page.clock.install({time:at});
    await page.addInitScript(at=>{
      localStorage.setItem('delta-erp-journeys',JSON.stringify([{
        id:'fixed-journey',name:'Evening CTE',mode:'departure',time:'17:49:00',vehicle:'car',
        gantries:[51,46],days:[],firstSeconds:60,intervals:[120],
      },{
        id:'route-validation',name:'Motorcycle CTE',mode:'departure',time:'17:49:00',vehicle:'motorcycle',
        timingSource:'observed',gantries:[51,46],days:[],firstSeconds:null,intervals:[null],
      }]));
      localStorage.setItem('delta-erp-recent',JSON.stringify([40,45,50].map((duration,index)=>{
        const time=at-60_000-index*86400_000;
        const events=[{id:51,time},{id:46,time:time+duration*1000}];
        return [{id:'drive-'+index,vehicle:'car',events},{id:'motorcycle-'+index,vehicle:'motorcycle',
          departureSource:'observed',startedAt:time-60_000,routeEvidence:{checkpoints:['CTE N']},events}];
      }).flat()));
    },at);
    await page.goto(url);
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedErpButton').click();
    const journey=page.locator('.journey-card').filter({hasText:'Evening CTE'});
    await journey.locator('.journey-detail-link').click();
    assert.match(await page.locator('.journey-profile-lead').innerText(),/3 route matches/);
    await page.getByRole('button',{name:'Edit',exact:true}).click();
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.getByLabel('Comparison timing').selectOption('observed');
    assert.match(await page.locator('#erpLookup').innerText(),/Typical and saved travel times/);
    assert.ok(await page.getByRole('heading',{name:'Saved travel times',exact:true}).isVisible());
    await page.getByText('Learning progress · 3 matched drives',{exact:true}).click();
    assert.match(await page.locator('.journey-learning-list').innerText(),/From observed departure · 0 of 3 usable drives/);
    assert.match(await page.locator('.journey-learning-list').innerText(),/From previous gantry · 3 usable drives · ready/);
    await page.getByRole('button',{name:'Save journey',exact:true}).click();
    const profilePrice=await page.locator('.journey-profile-lead > strong').innerText();
    await page.getByRole('button',{name:/^(Plan|Saved schedule)$/}).click();
    assert.equal(await page.locator('.lookup-total-amount').innerText(),profilePrice);
    assert.match(await page.locator('.planner-answer').innerText(),/Typical and saved travel times/);
    await page.getByRole('button',{name:'Edit crossing times'}).click();
    assert.equal(await page.getByLabel('Crossing time for CTE before PIE exit').inputValue(),'17:50:00');
    assert.equal(await page.getByLabel('Crossing time for CTE after PIE').inputValue(),'17:50:45');
    const [stored]=await page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-journeys')));
    assert.equal(stored.id,'fixed-journey');
    assert.deepEqual(stored.gantries,[51,46]);
    assert.equal(stored.firstSeconds,60);
    assert.deepEqual(stored.intervals,[120]);
    await page.getByText('Adjust date and time',{exact:true}).click();
    await page.locator('.planner-controls input[type=time]').fill('23:49:00');
    await page.getByLabel('Crossing date for CTE after PIE').fill('2026-12-18');
    await page.getByLabel('Crossing time for CTE after PIE').fill('00:01:00');
    assert.equal(await page.getByLabel('Crossing date for CTE after PIE').inputValue(),'2026-12-18');
    assert.match(await page.locator('.planner-answer').innerText(),/Temporary crossing times/);
    assert.deepEqual((await page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-journeys'))))[0].intervals,[120]);
    await page.getByRole('button',{name:/Journey details/}).click();
    await page.getByRole('button',{name:'Manage routes'}).click();
    await page.getByRole('button',{name:'Add alternative route'}).click();
    await page.getByLabel('Route name').fill('Via other entrance');
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.getByRole('button',{name:'02:00',exact:true}).click();
    await page.getByRole('button',{name:'Increase interval'}).click();
    await page.getByRole('button',{name:'Apply interval'}).click();
    await page.getByRole('button',{name:'Save journey',exact:true}).click();
    const [withAlternative]=await page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-journeys')));
    assert.deepEqual(withAlternative.intervals,[120]);
    assert.deepEqual(withAlternative.alternatives[0].intervals,[135]);
    assert.deepEqual(withAlternative.alternatives[0].gantries,[51,46]);
    await page.getByRole('button',{name:/Journey details/}).click();
    await page.getByRole('button',{name:/ERP pricing/}).click();
    await page.locator('.journey-detail-link').filter({hasText:'Motorcycle CTE'}).click();
    await page.getByRole('button',{name:'Manage routes'}).click();
    await page.getByRole('button',{name:'View Primary route timeline'}).click();
    await page.getByText('Advanced route settings').click();
    await page.getByRole('button',{name:'Edit route',exact:true}).click();
    await page.getByLabel('Road checkpoints in order').fill('KPE N');
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    assert.match(await page.locator('.journey-timing-help').innerText(),/Travel time needed for a price estimate/);
    await page.getByLabel('Comparison timing').selectOption('manual');
    await page.getByRole('button',{name:'Save journey',exact:true}).click();
    const savedDraft=await page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-journeys'))
      .find(journey=>journey.id==='route-validation'));
    assert.equal(savedDraft.checkpoints.join(','),'KPE N');
    assert.equal(savedDraft.timingSource,'manual');
    assert.equal(savedDraft.firstSeconds,null);
    await page.getByRole('button',{name:/Journey details/}).click();
    await page.getByRole('button',{name:/ERP pricing/}).click();
    assert.match(await page.locator('.journey-summary-card').filter({hasText:'Motorcycle CTE'}).innerText(),/Travel time needed/);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('live CTE uses three prior route drives and carries the historical ETA through GPS recovery', async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:412,height:915},serviceWorkers:'block'});
    const at=Date.parse('2026-12-21T17:47:00+08:00');
    await page.clock.install({time:at-60_000});
    await page.addInitScript(at=>{
      const entrance='osm-way-174552486|osm-way-121882988';
      navigator.geolocation.watchPosition=(ok,error)=>{window.geoOk=ok;window.geoError=error;return 1;};
      navigator.geolocation.clearWatch=()=>{};
      localStorage.setItem('delta-erp-journeys',JSON.stringify([{
        id:'cte-route',routeId:'cte-route:primary',name:'CTE north',mode:'departure',time:'17:47:00',
        vehicle:'car',gantries:[51],days:[],firstSeconds:450,intervals:[],entrance,checkpoints:['CTE N'],
      }]));
      localStorage.setItem('delta-erp-recent',JSON.stringify([420,440,450].map((duration,index)=>{
        const time=at-(index+1)*86400_000;
        return {id:'prior-'+index,vehicle:'car',routeEvidence:{entrance,checkpoints:['CTE N']},
          events:[{id:51,time:time+duration*1000,entry:{time,source:'confirmed-mainline'}}]};
      })));
    },at);
    await page.goto(url);
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedButton').click();
    await page.locator('#everydayViewButton').click();
    await page.waitForFunction(()=>window.geoOk);
    await page.clock.pauseAt(at);
    await page.evaluate(async()=>{
      const {sampleAt}=await import('./engine.js');
      const {roads}=await (await fetch('./data/local-roads.json')).json();
      window.rampFix=(id,along,accuracy)=>window.geoOk({
        coords:{...sampleAt(roads.find(road=>road.id==='osm-way-'+id),along),accuracy,speed:12},timestamp:Date.now(),
      });
    });
    const fix=async(id,along,advance=2000,accuracy=5)=>{
      await page.clock.runFor(advance);
      await page.evaluate(args=>window.rampFix(...args),[id,along,accuracy]);
    };
    const strip=page.locator('#erpStrip');
    await fix('996698202',70);
    await fix('22674815',20);
    await fix('480919517',20,2000,10);
    await fix('480919516',20,2000,10);
    const history=await strip.innerText();
    assert.match(history,/CTE before PIE exit/);
    assert.match(history,/History · 3 drives/);
    assert.doesNotMatch(history,/km\/h/);
    await page.evaluate(()=>document.getElementById('paceViewButton').click());
    assert.match(await strip.innerText(),/History · 3 drives/);
    await page.clock.runFor(5000);
    const paused=await strip.innerText();
    assert.match(paused,/GPS paused/);
    assert.match(paused,/History · 3 drives/);
    const oldEta=await page.locator('#erpMetrics').textContent();
    await page.clock.runFor(1000);
    assert.notEqual(await page.locator('#erpMetrics').textContent(),oldEta);
    await fix('480919516',45,1000,10);
    assert.match(await strip.innerText(),/GPS paused/);
    await fix('480919516',65,1000,10);
    assert.doesNotMatch(await strip.innerText(),/GPS paused/);
    assert.match(await strip.innerText(),/History · 3 drives/);
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-recent')).length),3);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('ERP planner compares correlated route history and manual schedules on a narrow phone', async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    const at=Date.parse('2026-12-21T17:51:00+08:00');
    await page.clock.install({time:at});
    await page.addInitScript(at=>{
      const primary={id:'cte',name:'CTE commute',vehicle:'car',originZone:'home',entrance:'upper',
        gantries:[51,46],mode:'departure',time:'17:51:00',days:[],firstSeconds:60,intervals:[60]};
      localStorage.setItem('delta-erp-journeys',JSON.stringify([{...primary,alternatives:[
        {routeId:'other',routeName:'Other entrance',vehicle:'car',originZone:'home',entrance:'other',
          gantries:[51,46],mode:'departure',firstSeconds:60,intervals:[120]},
      ]}]));
      localStorage.setItem('delta-erp-history-settings',JSON.stringify({origins:true,destinations:true,retention:30,
        zones:[{id:'home',name:'Home',latitude:1.33,longitude:103.83,accuracy:5,radius:200},
          {id:'office',name:'Office',latitude:1.28,longitude:103.85,accuracy:5,radius:200}]}));
      localStorage.setItem('delta-erp-recent',JSON.stringify([[90,130],[130,240],[210,260],[90,150],[150,200],[200,240]]
        .map(([first,last],index)=>{
          const time=at-4*86400_000+index*1000;
          return {id:'past-'+index,vehicle:'car',zoneId:'home',departureSource:'observed',startedAt:time,
            arrivalAt:time+900_000,endedAt:time+940_000,endReason:'manual',
            destination:{latitude:1.28,longitude:103.85,accuracy:5},destinationZoneId:'office',
            routeEvidence:{entrance:index<3?'upper':'other'},events:[{id:51,time:time+first*1000},{id:46,time:time+last*1000}]};
        })));
    },at);
    await page.goto(url);
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedErpButton').click();
    const card=page.locator('.journey-summary-card');
    assert.match(await card.innerText(),/Choose a route to see departure estimates/);
    const homePrice=await card.locator('.journey-price').innerText();
    await page.getByRole('button',{name:/^(Plan|Saved schedule)$/}).click();
    assert.equal(await page.locator('.lookup-total-amount').innerText(),homePrice);
    assert.match(await page.locator('.planner-answer').innerText(),/Typical travel times/);
    assert.equal(await page.getByRole('heading',{name:'ERP planner'}).isVisible(),true);
    await page.getByText('Origin, vehicle and timing basis').click();
    assert.equal(await page.locator('#erpLookup').getByLabel('Starting zone').inputValue(),'home');
    const answer=page.locator('.planner-answer');
    assert.match(await answer.innerText(),/to last ERP[\s\S]*arrival at Office · 18:06 SGT · 15 min/);
    const decisions=page.locator('.planner-decisions');
    const recommendation=decisions.getByRole('button',{name:/Earliest cheaper · 17:53 SGT/});
    assert.match(await recommendation.innerText(),/Arrive 18:08 SGT/);
    const recommendedPrice=await recommendation.locator('strong').nth(1).innerText();
    await recommendation.click();
    assert.equal(await recommendation.getAttribute('aria-pressed'),'true');
    assert.match(await decisions.locator('button').first().innerText(),/Original time[\s\S]*17:51 SGT/);
    assert.equal(await answer.locator('.lookup-total-amount').innerText(),recommendedPrice);
    await page.getByText('Adjust date and time',{exact:true}).click();
    await page.locator('.planner-controls input[type=time]').fill('17:51:00');
    const cell=page.locator('.planner-cell').filter({hasText:'$4.50–$5.00'});
    assert.ok(await cell.count()>0);
    await page.getByRole('button',{name:'+5 min',exact:true}).click();
    assert.equal(await page.locator('.planner-controls input[type=time]').inputValue(),'17:56:00');
    await page.getByRole('button',{name:'−5 min',exact:true}).click();

    assert.equal(await page.locator('#erpLookup').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
    await page.locator('#erpLookup').getByLabel('Date · SGT').fill('2026-12-25');
    assert.match(await answer.innerText(),/Free/);
    assert.equal(await page.locator('.planner-decisions').count(),0);
    await page.locator('#erpLookup').getByLabel('Starting zone').selectOption('');
    assert.match(await answer.innerText(),/Different starting point/);
    await page.getByRole('button',{name:/ERP pricing/}).click();
    await page.locator('.journey-detail-link').filter({hasText:'CTE commute'}).click();
    assert.equal(await page.getByRole('button',{name:/^(Plan|Saved schedule)$/}).count(),1);
    assert.equal(await page.getByRole('button',{name:'Compare',exact:true}).count(),0);
    assert.equal(await page.locator('.journey-profile-lead > strong').innerText(),homePrice);
    await page.getByRole('button',{name:'Edit',exact:true}).click();
    await page.getByLabel('Journey name').fill('CTE commute updated');
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    assert.equal(await page.getByLabel('Comparison timing').inputValue(),'legacy');
    await page.getByRole('button',{name:'Save journey',exact:true}).click();
    const afterEdit=await page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-journeys'))[0]);
    assert.equal(afterEdit.name,'CTE commute updated');
    assert.equal(afterEdit.timingSource,undefined);
    assert.equal(await page.locator('.journey-profile-lead > strong').innerText(),homePrice);
    await page.locator('.journey-profile-settings summary').click();
    await page.getByLabel('Comparison timing').selectOption('manual');
    const savedPrice=await page.locator('.journey-profile-lead > strong').innerText();
    await page.getByRole('button',{name:/^(Plan|Saved schedule)$/}).click();
    assert.equal(await page.locator('.lookup-total-amount').innerText(),savedPrice);
    assert.match(await page.locator('.planner-answer').innerText(),/Saved travel times/);
    assert.doesNotMatch(await page.locator('.planner-answer').innerText(),/drives cheaper|Typical travel times/);
    await page.getByText('Compare nearby times and routes',{exact:true}).click();
    const primaryCell=page.getByRole('button',{name:/Primary route at 17:51:00 SGT/});
    assert.match(await primaryCell.getAttribute('aria-label'),/Saved times/);
    await page.getByRole('button',{name:/Journey details/}).click();
    await page.getByRole('button',{name:'Manage routes'}).click();
    const alternate=page.locator('.journey-card').filter({hasText:'Other entrance'});
    await alternate.getByRole('button',{name:/^(Plan|Saved schedule)$/}).click();
    await page.getByText('Compare nearby times and routes',{exact:true}).click();
    assert.equal(await page.getByRole('button',{name:'Other entrance',exact:true}).getAttribute('aria-pressed'),'true');
    await page.getByRole('button',{name:/Journey routes/}).click();
    assert.ok(await alternate.isVisible());
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('mobile Settings keeps the header and Saved Places link usable while scrolling', async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    await page.goto(url);
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedErpButton').click();
    await page.locator('#settingsButton').click();
    const drawer=page.locator('#infoDrawer');
    const header=drawer.locator('.drawer-head');
    const close=drawer.getByRole('button',{name:'Close settings'});
    assert.equal(await close.evaluate(button=>document.activeElement===button),true);
    await page.keyboard.press('Shift+Tab');
    assert.equal(await drawer.evaluate(node=>node.contains(document.activeElement)),true);
    await page.keyboard.press('Tab');
    assert.equal(await close.evaluate(button=>document.activeElement===button),true);
    await drawer.locator('#updateNotice').evaluate(node=>{node.hidden=false;});
    const updateBox=await drawer.locator('#updateButton').boundingBox();
    assert.ok(updateBox.height>=44);
    assert.equal(await drawer.locator('#updateButton').evaluate(node=>getComputedStyle(node).fontSize),'16px');
    await drawer.locator('#updateNotice').evaluate(node=>{node.hidden=true;});
    const withinDrawer=()=>drawer.evaluate(node=>node.scrollWidth<=node.clientWidth);
    assert.equal(await withinDrawer(),true);
    const highlights=await page.locator('.destination-bar .destination').evaluateAll(nodes=>
      nodes.filter(node=>getComputedStyle(node).backgroundColor!=='rgba(0, 0, 0, 0)').map(node=>node.id));
    assert.deepEqual(highlights,[]);
    assert.equal(await page.locator('.topbar #settingsButton').getAttribute('aria-expanded'),'true');
    assert.equal(await drawer.locator('#erpOriginsEnabled').isVisible(),false);
    await drawer.locator('#erpHistorySettings > summary').click();
    await drawer.locator('label.settings-toggle').filter({hasText:'Store approximate starting locations'}).click();
    await drawer.getByRole('button',{name:'Manage saved places'}).scrollIntoViewIfNeeded();
    const [headerBox,drawerBox]=await Promise.all([header.boundingBox(),drawer.boundingBox()]);
    assert.equal(headerBox.y,drawerBox.y);
    assert.equal(await close.isVisible(),true);
    assert.equal(await withinDrawer(),true);
    await page.keyboard.press('Escape');
    assert.equal(await drawer.isVisible(),false);
    assert.equal(await page.locator('#settingsButton').evaluate(node=>document.activeElement===node),true);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('Saved Places names an approximate departure and saves an adjustable local map pin', async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    const at=Date.parse('2026-12-21T08:00:00+08:00');
    await page.clock.install({time:at});
    await page.addInitScript(at=>{
      window.confirm=()=>window.allowDataChange!==false;
      if (sessionStorage.getItem('saved-places-fixture')) return;
      sessionStorage.setItem('saved-places-fixture','1');
      localStorage.setItem('delta-erp-history-settings',JSON.stringify({origins:true,selected:'auto',zones:[]}));
      localStorage.setItem('delta-erp-recent',JSON.stringify([0,1,2].map(index=>({
        id:'departure-'+index,startedAt:at-(index+1)*86_400_000,departureSource:'observed',vehicle:'car',
        origin:{latitude:1.34,longitude:103.84,accuracy:25},
        events:[{id:46,time:at-(index+1)*86_400_000+300_000}],
      }))));
    },at);
    await page.goto(url);
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedErpButton').click();
    await page.getByRole('button',{name:'Saved places',exact:true}).click();
    const places=page.locator('#savedPlaces');
    await places.getByRole('button',{name:'Add saved place'}).click();
    await places.getByLabel('Place name').fill('Morning start');
    await places.getByLabel('Use a recorded starting area').selectOption('departure-0');
    assert.match(await places.locator('.place-preview-caption').innerText(),/Approximate prior departure/);
    await places.getByRole('button',{name:'Save place',exact:true}).click();
    const choice=places.getByLabel('Starting area for future drives');
    assert.equal(await choice.inputValue(),'auto');
    await choice.selectOption({label:'Morning start'});
    const originalId=await choice.inputValue();
    await places.getByRole('button',{name:'Add saved place'}).click();
    await places.getByLabel('Place name').fill('Nearby place');
    await places.getByLabel('Use a recorded starting area').selectOption('departure-0');
    await places.getByRole('button',{name:'Save place',exact:true}).click();
    assert.match(await places.locator('.place-warning').innerText(),/Overlaps Morning start/);
    assert.equal(await places.getByRole('button',{name:'Edit Nearby place'}).count(),0);
    await places.getByRole('button',{name:'Cancel'}).click();
    await places.getByRole('button',{name:'Add saved place'}).click();
    await places.getByLabel('Place name').fill('Map pick');
    await places.getByLabel('Find a street').fill('Braddell');
    await places.getByRole('button',{name:'Braddell Road',exact:true}).click();
    assert.match(await places.locator('.place-preview-caption').innerText(),/Map pin near Braddell Road/);
    assert.ok(await places.locator('.place-map text').count()>0);
    assert.equal(await places.locator('.place-map text').evaluateAll(labels=>{
      const boxes=labels.map(label=>label.getBBox());
      return boxes.every((box,i)=>box.x>=0 && box.x+box.width<=320 && box.y>=0 && box.y+box.height<=200 &&
        boxes.slice(i+1).every(next=>box.x+box.width<=next.x || next.x+next.width<=box.x ||
          box.y+box.height<=next.y || next.y+next.height<=box.y));
    }),true);
    await places.getByRole('button',{name:'Move pin north'}).click();
    await places.getByRole('button',{name:'Zoom in'}).click();
    assert.ok(await places.locator('.place-zone-area').count()>0);
    assert.equal(await page.locator('#erpLookup').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
    await places.getByRole('button',{name:'Save place',exact:true}).click();
    const save=places.getByRole('button',{name:'Save place',exact:true});
    if(await save.isVisible()) await save.click();
    assert.equal(await choice.inputValue(),originalId);
    await places.getByRole('button',{name:'Edit Map pick'}).click();
    await page.evaluate(()=>window.allowDataChange=false);
    await places.getByRole('button',{name:'Delete saved place'}).click();
    assert.ok(await places.getByLabel('Place name').isVisible());
    await page.evaluate(()=>window.allowDataChange=true);
    await places.getByRole('button',{name:'Delete saved place'}).click();
    assert.equal(await places.getByRole('button',{name:'Edit Map pick'}).count(),0);
    assert.equal(await places.getByRole('button',{name:'Edit Morning start'}).count(),1);
    await places.getByRole('button',{name:'Edit Morning start'}).click();
    await places.getByLabel('Place name').fill('Uncommitted draft');
    await page.locator('#driveDestination').click();
    await page.locator('#settingsButton').click();
    await page.locator('#erpHistorySettings > summary').click();
    await page.locator('#erpOriginsEnabled').uncheck();
    await page.locator('#closeInfoButton').click();
    await page.locator('#erpDestination').click();
    assert.match(await places.innerText(),/Resume starting location collection/);
    assert.match(await places.innerText(),/Morning start/);
    assert.equal(await places.getByLabel('Place name').count(),0);
    assert.doesNotMatch(await places.innerText(),/Uncommitted draft|Place saved/);
    const before=await page.evaluate(id=>{
      const drives=JSON.parse(localStorage.getItem('delta-erp-recent'));
      drives[0].zoneId=id;
      localStorage.setItem('delta-erp-recent',JSON.stringify(drives));
      localStorage.setItem('delta-erp-journeys',JSON.stringify([{id:'journey',name:'Morning CTE',vehicle:'car',
        mode:'departure',time:'08:00',gantries:[46],firstSeconds:300,intervals:[],timingSource:'observed',originZone:id,timingOrigin:id}]));
      return drives;
    },originalId);
    await page.reload();
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedErpButton').click();
    await page.locator('.journey-detail-link').filter({hasText:'Morning CTE'}).click();
    await page.getByRole('button',{name:'Edit',exact:true}).click();
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    assert.match(await page.getByLabel('Timing origin').innerText(),/Morning start/);
    await page.locator('#driveDestination').click();
    await page.locator('#settingsButton').click();
    await page.locator('#erpHistorySettings > summary').click();
    assert.equal(await page.locator('#erpOriginsEnabled').isChecked(),false);
    await page.locator('.settings-removal > summary').click();
    await page.evaluate(()=>window.allowDataChange=false);
    await page.locator('#eraseErpOrigins').click();
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-recent'))),before);
    await page.evaluate(()=>window.allowDataChange=true);
    await page.locator('#eraseErpOrigins').click();
    const after=await page.evaluate(()=>({
      drives:JSON.parse(localStorage.getItem('delta-erp-recent')),
      settings:JSON.parse(localStorage.getItem('delta-erp-history-settings')),
      journey:JSON.parse(localStorage.getItem('delta-erp-journeys'))[0]
    }));
    assert.deepEqual(after.drives.map(drive=>drive.events),before.map(drive=>drive.events));
    assert.ok(after.drives.every(drive=>!('origin' in drive) && !('zoneId' in drive)));
    assert.equal(after.settings.zones.length,0);
    assert.equal(after.journey.firstSeconds,300);
    assert.equal(after.journey.originZone,originalId,'erasure must not broaden the journey match');
    await page.locator('#closeInfoButton').click();
    await page.locator('#erpDestination').click();
    const editorOrigin=page.getByLabel('Timing origin');
    assert.doesNotMatch(await editorOrigin.innerText(),/Morning start/);
    assert.match(await editorOrigin.innerText(),/Deleted starting zone/);
    await page.reload();
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedErpButton').click();
    await page.locator('.journey-detail-link').filter({hasText:'Morning CTE'}).click();
    assert.match(await page.locator('#erpLookup').innerText(),/Starting place removed/);
    const relink=page.getByLabel('Starting place');
    assert.equal(await relink.isVisible(),true);
    assert.equal(await relink.inputValue(),originalId);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('compact journey home supports recurring review, detail changes and protected duplicates', async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    const at=Date.parse('2026-12-21T17:50:00+08:00');
    await page.clock.install({time:at});
    await page.addInitScript(at=>{
      localStorage.setItem('delta-erp-history-settings',JSON.stringify({origins:true,selected:'home',
        zones:[{id:'home',name:'Home'},{id:'work',name:'Work'}]}));
      localStorage.setItem('delta-erp-recent',JSON.stringify([1,2,3].map(index=>{
        const time=at-index*86_400_000;
        return {id:'drive-'+index,vehicle:'car',zoneId:'home',departureSource:'observed',startedAt:time-60_000,
          routeEvidence:{entrance:'test entrance',checkpoints:['CTE N']},events:[{id:46,time}]};
      })));
      window.confirm=()=>true;
    },at);
    await page.goto(url);
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedErpButton').click();
    const positions=await page.locator('.journey-tabs button').evaluateAll(items=>items.map(item=>item.getBoundingClientRect().top));
    assert.equal(new Set(positions).size,1);
    const suggestion=page.locator('.journey-card').filter({hasText:'Recurring'});
    await suggestion.getByRole('button',{name:'Review journey',exact:true}).click();
    assert.equal(await page.getByRole('heading',{name:'Review journey',exact:true}).isVisible(),true);
    assert.equal(await page.getByLabel('Comparison timing').inputValue(),'observed');
    await page.getByLabel('Time is based on').selectOption('first');
    assert.ok(await page.getByRole('button',{name:/First crossing time · 17:50/}).isVisible());
    await page.getByLabel('Time is based on').selectOption('departure');
    assert.ok(await page.getByRole('button',{name:/Departure time · 17:49/}).isVisible());
    await page.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-journeys'))?.length ?? 0),0);
    await suggestion.getByRole('button',{name:'Review journey',exact:true}).click();
    await page.getByLabel('Journey name').fill('ClementiAvenueToOrchardRoadViaTheLongWayAround');
    await page.getByRole('button',{name:'Save journey',exact:true}).click();
    assert.equal(await page.getByRole('heading',{name:/ClementiAvenueToOrchardRoadViaTheLongWayAround/}).isVisible(),true);
    assert.equal(await page.locator('#erpLookup').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
    const journeySettings=page.locator('.journey-profile-settings');
    await journeySettings.evaluate(settings=>{
      settings.open=true;
      const select=settings.querySelector('select');
      select.value='work';
      select.dispatchEvent(new Event('change',{bubbles:true}));
    });
    assert.equal(await journeySettings.evaluate(settings=>settings.open),true);
    const [saved]=await page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-journeys')));
    assert.equal(saved.originZone,'work');
    assert.equal(saved.timingOrigin,'work');
    await page.getByLabel('Starting place').selectOption('home');
    await page.getByText('More journey actions').click();
    await page.getByRole('button',{name:'Duplicate journey',exact:true}).click();
    await page.locator('.journey-profile-settings summary').click();
    await page.getByLabel('Comparison timing').selectOption('observed');
    assert.match(await page.locator('#erpLookup').innerText(),/Use a distinct route before enabling automatic timing/);
    await page.getByLabel('Starting place').selectOption('work');
    await page.getByLabel('Comparison timing').selectOption('observed');
    await page.getByLabel('Starting place').selectOption('home');
    const [,copy]=await page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-journeys')));
    assert.equal(copy.learningDisabled,true);
    assert.equal(copy.timingSource,'manual');
    await page.getByText('More journey actions').click();
    await page.evaluate(()=>{
      const store=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,value) {
        if (key==='delta-erp-journeys' && window.blockJourneySave) throw new Error('Storage blocked');
        return store.call(this,key,value);
      };
      window.blockJourneySave=true;
    });
    await page.getByRole('button',{name:'Rename journey',exact:true}).click();
    assert.match(await page.locator('.journey-overflow [role=status]').innerText(),/could not save/);
    await page.getByRole('button',{name:'Reset learned timings',exact:true}).click();
    assert.match(await page.locator('.journey-overflow [role=status]').innerText(),/could not save/);
    await page.evaluate(()=>{window.blockJourneySave=false;});
    await page.getByRole('button',{name:'Reset learned timings',exact:true}).click();
    assert.equal(await page.locator('.journey-overflow').evaluate(node=>node.open),true);
    await page.getByRole('button',{name:'Delete journey',exact:true}).click();
    assert.equal(await page.locator('.journey-summary-card').count(),1);
    assert.equal(await page.locator('#erpLookup').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('route timeline edits one interval and drive detail orders observed and estimated anchors', async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    const at=Date.parse('2026-12-21T17:49:00+08:00');
    await page.clock.install({time:at+600_000});
    await page.addInitScript(at=>{
      localStorage.setItem('delta-erp-journeys',JSON.stringify([{
        id:'timeline',name:'Timeline CTE',mode:'departure',time:'17:49:00',vehicle:'car',days:[],
        gantries:[51,46],intervals:[300],firstSeconds:60,
      }]));
      localStorage.setItem('delta-erp-recent',JSON.stringify([{id:'history-drive',vehicle:'car',
        startedAt:at,departureSource:'observed',events:[
          {id:51,time:at+60_000,entry:{time:at+45_000,source:'confirmed-mainline',estimatedBoundaryAt:at+40_000}},
          {id:46,time:at+360_000},
        ]}]));
      window.confirm=()=>true;
    },at);
    await page.goto(url);
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedErpButton').click();
    await page.locator('.journey-detail-link').click();
    await page.getByRole('button',{name:'View Primary route timeline'}).click();
    const timeline=page.locator('.route-timeline');
    assert.match(await timeline.innerText(),/Planned departure[\s\S]*Expressway entry[\s\S]*CTE before PIE exit[\s\S]*CTE after PIE/);
    await page.getByText('Timing observations').click();
    assert.match(await page.locator('#erpLookup').innerText(),/Confirmed entry · 1 observed/);
    await page.getByRole('button',{name:'Edit gantry 2'}).click();
    await page.getByLabel('Manual interval (seconds)').fill('180');
    await page.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.match(await timeline.innerText(),/5 min from previous gantry/);
    await page.getByRole('button',{name:'Edit gantry 2'}).click();
    await page.getByLabel('Manual interval (seconds)').fill('180');
    await page.getByRole('button',{name:'Save checkpoint'}).click();
    assert.match(await timeline.innerText(),/3 min from previous gantry/);
    await page.getByRole('button',{name:/Journey details/}).click();
    await page.getByRole('button',{name:/ERP pricing/}).click();
    await page.getByRole('button',{name:'History',exact:true}).click();
    await page.getByRole('button',{name:'View drive'}).click();
    assert.match(await timeline.innerText(),/Mapped boundary estimate[\s\S]*Observed mainline entry[\s\S]*GPS-bracketed/);
    assert.match(await page.locator('#erpLookup').innerText(),/Estimated historical charge · \$4.50/);
    await page.getByRole('button',{name:'Correct route assignment'}).click();
    await page.getByRole('dialog',{name:'Correct route assignment'}).locator('select').selectOption('exclude');
    await page.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.doesNotMatch(await page.locator('#erpLookup').innerText(),/Excluded from route timing/);
    assert.equal(await page.locator('#erpLookup').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
    await page.locator('#driveDestination').click();
    await page.locator('#settingsButton').click();
    await page.locator('#erpHistorySettings > summary').click();
    await page.locator('.settings-removal > summary').click();
    await page.locator('#clearRecentErp').click();
    await page.locator('#closeInfoButton').click();
    await page.locator('#historyDestination').click();
    assert.match(await page.locator('#erpLookup').innerText(),/no longer stored/);
    assert.doesNotMatch(await page.locator('#erpLookup').innerText(),/GPS-bracketed/);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('planner explains the saved CTE cutoff and partial rate after 18:00 SGT', async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    const now=Date.parse('2026-12-21T17:58:41+08:00');
    await page.clock.install({time:now-60_000});
    await page.addInitScript(()=>localStorage.setItem('delta-erp-journeys',JSON.stringify([{
      id:'evening',name:'Home from work',vehicle:'car',gantries:[51,46],mode:'first',time:'17:58:41',intervals:[65],days:[],timingSource:'observed',
    }])));
    await page.goto(url);
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedErpButton').click();
    await page.clock.pauseAt(now);
    await page.getByRole('button',{name:/^(Plan|Saved schedule)$/}).click();
    const answer=page.locator('.planner-answer');
    assert.match(await answer.innerText(),/First crossing time · 17:58:41 SGT/);
    assert.equal(await answer.locator('.lookup-total-amount').innerText(),'$4.00');
    const cheaper=page.locator('.planner-decisions button').filter({hasText:'Earliest cheaper'});
    assert.match(await cheaper.innerText(),/17:59 SGT[\s\S]*\$3.50/);
    await cheaper.click();
    assert.equal(await answer.locator('.lookup-total-amount').innerText(),'$3.50');
    await page.getByText('Adjust date and time',{exact:true}).click();
    await page.getByRole('button',{name:'Now',exact:true}).click();
    await page.getByText('Compare nearby times and routes',{exact:true}).click();
    await page.getByRole('button',{name:/18:03:41 SGT · Rate not confirmed/}).click();
    assert.match(await answer.innerText(),/Rate not confirmed[\s\S]*CTE before PIE exit · 18:03:41 SGT/);
    assert.doesNotMatch(await answer.innerText(),/No verified cheaper/);
    const rows=page.locator('.planner-rate-parts');
    assert.match(await rows.innerText(),/CTE after PIE[\s\S]*18:04:46 SGT · \$3.00/);
    await page.locator('.planner-controls input[type=date]').fill('2028-01-03');
    assert.match(await answer.innerText(),/Outside bundled dates/);
    assert.doesNotMatch(await page.locator('#erpLookup').innerText(),/\bmanual\b/i);
    await page.getByRole('button',{name:/ERP pricing/}).click();
    await page.locator('.journey-detail-link').click();
    await page.getByRole('button',{name:/^(Plan|Saved schedule)$/}).click();
    assert.match(await answer.innerText(),/Saved travel times/);
    assert.doesNotMatch(await answer.innerText(),/Estimated travel times|Temporary crossing times/);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('startup offers three focused paths and denied GPS releases only the location watch', async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    await page.addInitScript(()=>{
      window.sensorCalls={watch:0,clear:0,motion:0,wake:0};
      navigator.geolocation.watchPosition=(_,error)=>{
        const id=++window.sensorCalls.watch;
        setTimeout(()=>error({code:1,message:'Denied'}),0);return id;
      };
      navigator.geolocation.clearWatch=()=>window.sensorCalls.clear++;
      window.DeviceMotionEvent.requestPermission=()=>{window.sensorCalls.motion++;return Promise.resolve('granted');};
      Object.defineProperty(navigator,'wakeLock',{value:{request:async()=>{window.sensorCalls.wake++;return new EventTarget();}}});
    });
    const calls=()=>page.evaluate(()=>window.sensorCalls);
    await page.goto(url);
    const gate=page.locator('#safetyGate');
    assert.equal(await gate.isVisible(),true);
    await page.keyboard.press('Shift+Tab');
    assert.equal(await gate.evaluate(node=>node.contains(document.activeElement)),true);
    assert.equal(await page.locator('#gateMotionToggle').count(),0);
    await page.locator('#parkedDemoButton').click();
    await page.waitForFunction(()=>document.getElementById('modeBadge').textContent.includes('SIMULATED'));
    assert.deepEqual(await calls(),{watch:0,clear:0,motion:0,wake:1});
    assert.equal(await page.locator('#driveDestination').evaluate(node=>node===document.activeElement),true);
    await page.reload();
    await page.locator('#parkedErpButton').click();
    assert.deepEqual(await calls(),{watch:0,clear:0,motion:0,wake:1});
    assert.equal(await page.locator('#driveDestination').innerText(),'Start live drive');
    await page.reload();
    await page.locator('#parkedButton').click();
    await page.locator('#gpsRecovery').waitFor();
    assert.deepEqual(await calls(),{watch:1,clear:1,motion:0,wake:1});
    await page.getByText('Help with location permissions').click();
    assert.match(await page.locator('#gpsRecovery').innerText(),/site settings/);
    await page.locator('#retryLiveGps').click();
    await page.waitForFunction(()=>window.sensorCalls.clear===2);
    assert.equal((await calls()).wake,1);
    await page.locator('#gpsErpButton').click();
    assert.equal(await page.locator('#erpLookup').isVisible(),true);
    assert.equal((await calls()).watch,2);
    let failMap;
    const mapFailure=new Promise(resolve=>{failMap=resolve;});
    await page.route('**/data/roads.json',async route=>{await mapFailure;await route.abort();});
    await page.reload();
    await page.locator('#parkedButton').click();
    assert.equal(await page.locator('#sessionActionStatus').innerText(),'Starting');
    failMap();
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Road data unavailable'));
    assert.equal(await page.locator('#sessionAction').isVisible(),false);
    assert.equal((await calls()).watch,0);
    await page.locator('#erpDestination').click();
    assert.equal(await page.locator('#erpLookup').isVisible(),true);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('keyboard back restores ERP actions and Settings keeps focus within its controls', async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:412,height:915},serviceWorkers:'block'});
    const name='ClementiAvenueToOrchardRoadViaTheLongWayAround';
    await page.addInitScript(name=>localStorage.setItem('delta-erp-journeys',JSON.stringify([{
      id:'keyboard',name,vehicle:'car',mode:'departure',time:'17:35',gantries:[51,46],days:[],firstSeconds:60,intervals:[60],
    }])),name);
    await page.goto(url);
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    const enter=async control=>{await control.focus();await page.keyboard.press('Enter');};
    const focused=control=>control.evaluate(node=>node===document.activeElement);
    await enter(page.locator('#parkedErpButton'));
    const card=page.locator('.journey-detail-link');
    await enter(card);
    assert.equal(await focused(page.getByRole('heading',{name,exact:true})),true);
    await page.keyboard.press('Tab');
    assert.equal(await focused(page.locator('.lookup-back')),true);
    const plan=page.getByRole('button',{name:/^(Plan|Saved schedule)$/});
    await enter(plan);
    assert.equal(await focused(page.getByRole('heading',{name:'ERP planner',exact:true})),true);
    const summaries=page.locator('.planner-options > summary');
    for (const control of await summaries.all()) {
      const box=await control.boundingBox();
      if (box) assert.ok(box.height>=44);
    }
    await page.keyboard.press('Escape');
    assert.equal(await focused(plan),true);
    const timeline=page.getByRole('button',{name:'View Primary route timeline'});
    await enter(timeline);
    assert.equal(await focused(page.getByRole('heading',{name:'Route timeline',exact:true})),true);
    await page.keyboard.press('Escape');
    assert.equal(await focused(timeline),true);
    const manageRoutes=page.getByRole('button',{name:'Manage routes',exact:true});
    await enter(manageRoutes);
    await enter(timeline);
    await plan.focus();
    await page.keyboard.press('Escape');
    assert.equal(await focused(timeline),true);
    await page.keyboard.press('Escape');
    assert.equal(await focused(manageRoutes),true);
    await enter(page.getByRole('button',{name:'Journey history',exact:true}));
    await page.keyboard.press('Escape');
    assert.equal(await focused(page.getByRole('button',{name:'Journey history',exact:true})),true);
    await enter(page.getByRole('button',{name:'Edit',exact:true}));
    await enter(page.getByRole('button',{name:'Continue',exact:true}));
    await enter(page.getByRole('button',{name:'Continue',exact:true}));
    const timing=page.getByLabel('Comparison timing');
    assert.equal(await timing.inputValue(),'legacy');
    assert.ok(await timing.evaluate(node=>node.clientWidth>=300));
    await page.setViewportSize({width:280,height:550});
    assert.equal(await page.locator('#erpLookup').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    assert.equal(await focused(page.getByRole('button',{name:'Edit',exact:true})),true);
    await page.keyboard.press('Escape');
    assert.equal(await focused(card),true);

    const settings=page.locator('#settingsButton');
    await enter(settings);
    const close=page.locator('#closeInfoButton');
    assert.equal(await focused(close),true);
    assert.equal(await page.locator('#erpLookup').evaluate(node=>node.closest('.app-shell').inert),true);
    await page.keyboard.press('Shift+Tab');
    assert.equal(await focused(page.locator('#aboutSettings > summary')),true);
    await page.keyboard.press('Tab');
    assert.equal(await focused(close),true);
    const paceHelp=page.getByText('How to read Pace',{exact:true});
    assert.ok((await paceHelp.boundingBox()).height>=44);
    await enter(paceHelp);
    assert.equal(await paceHelp.evaluate(node=>node.parentElement.open),true);
    await page.keyboard.press('Escape');
    assert.equal(await focused(settings),true);
    assert.equal(await page.locator('#erpLookup').evaluate(node=>node.closest('.app-shell').inert),false);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('parked detection follows a live drive into ERP, checks fresh fixes and cleans up once', {timeout:90_000}, async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
    const at=Date.parse('2026-12-17T07:50:26+08:00');
    await page.clock.install({time:at-60_000});
    await page.addInitScript(()=>{
      window.watchCount=window.clearCount=0;
      navigator.geolocation.watchPosition=(ok,error)=>{window.parkedFix=ok;window.parkedError=error;return ++window.watchCount;};
      navigator.geolocation.clearWatch=()=>window.clearCount++;
    });
    await page.goto(url);
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedButton').click();
    await page.clock.pauseAt(at);
    await page.evaluate(async()=>{
      const {sampleAt}=await import('./engine.js');
      const {roads}=await (await fetch('./data/roads.json')).json();
      const {roads:local}=await (await fetch('./data/local-roads.json')).json();
      const cte=['osm-way-652551699','osm-way-482108838','osm-way-482108839'].map(id=>roads.find(road=>road.id===id));
      const localRoad=local.find(road=>road.id==='osm-way-25992222');
      window.parkingSample=(index,distance,speed=0,accuracy=5)=>{
        const point=sampleAt(index===-1?localRoad:cte[index],distance);
        window.parkedFix({coords:{...point,speed,accuracy},timestamp:Date.now()});
      };
      window.startParkingSamples=()=>{window.parkingTimer=setInterval(()=>window.parkingSample(-1,10),3000);};
      window.stopParkingSamples=()=>clearInterval(window.parkingTimer);
    });
    const banner=page.locator('#parkedEndNotice');
    const sample=async(index,distance,speed,advance=1000)=>{
      await page.clock.runFor(advance);
      await page.evaluate(args=>window.parkingSample(...args),[index,distance,speed]);
    };
    for (const [index,distance] of [[0,161],[0,181],[0,201],[0,221],[0,241],[1,17],[2,5]])
      await sample(index,distance,20);
    const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-recent')));
    assert.equal(stored[0].events.length,1);
    await page.evaluate(()=>window.startParkingSamples());
    await page.clock.runFor(15*60_000+42_000);
    assert.match(await banner.innerText(),/Looks like you’ve parked/);

    // Settings can cover the banner. A full warning must follow dismissal.
    await page.locator('#settingsButton').click();
    await page.clock.runFor(65_000);
    assert.equal(await banner.isVisible(),false);
    assert.equal(await page.evaluate(()=>window.clearCount),0);
    await page.locator('#closeInfoButton').click();
    await page.clock.runFor(3000);
    assert.match(await banner.innerText(),/Drive ends in (?:5[89]|60) s/);

    // A weak fix just before expiry removes the banner, without ending the drive.
    await page.clock.runFor(55_000);
    await page.evaluate(()=>{
      window.stopParkingSamples();
      window.parkedError({code:2,message:'GPS gap'});
    });
    await page.clock.runFor(60_000);
    assert.equal(await banner.isVisible(),false);
    assert.equal(await page.evaluate(()=>window.clearCount),0);

    await page.locator('#erpDestination').click();
    await page.evaluate(()=>window.startParkingSamples());
    await page.clock.runFor(15*60_000+12_000);
    assert.match(await banner.innerText(),/Looks like you’ve parked/);
    await page.clock.runFor(65_000);
    const summary=page.locator('#sessionEnded');
    assert.match(await summary.innerText(),/Drive ended automatically.*1 ERP crossing recorded this drive/);
    assert.match(await summary.innerText(),/Estimated driving time [0-5]?\d s/);
    assert.match(await summary.innerText(),/Estimated ERP \$\d+\.\d\d/);
    assert.equal(await page.evaluate(()=>window.clearCount),1);
    await page.evaluate(()=>window.stopParkingSamples());
    await summary.getByRole('button',{name:'View drive'}).click();
    assert.match(await page.locator('#erpLookup').innerText(),/GPS-bracketed/);
    await page.getByRole('button',{name:/Drive history/}).click();
    await summary.getByRole('button',{name:'Start new drive'}).click();
    assert.equal(await page.evaluate(()=>window.watchCount),2);
    assert.equal(await banner.isVisible(),false);

    // A long background gap closes only the previous recorded portion and clears its dashboard.
    for (const [index,distance] of [[0,161],[0,181],[0,201],[0,221],[0,241],[1,17],[2,5]])
      await sample(index,distance,20);
    const readHistory=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-recent')));
    assert.equal((await readHistory()).length,2);
    await page.locator('#erpDestination').click();
    await page.getByRole('button',{name:'Journeys',exact:true}).click();
    assert.ok(await page.getByRole('button',{name:'Review journey',exact:true}).first().isVisible());
    const createJourney=page.getByRole('button',{name:'Create journey',exact:true});
    assert.equal(await createJourney.count(),1);
    await createJourney.click();
    await page.getByLabel('Find gantries').fill('parking draft');
    await page.evaluate(()=>{
      let background=true;
      Object.defineProperty(document,'hidden',{configurable:true,get:()=>background});
      Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>background?'hidden':'visible'});
      document.dispatchEvent(new Event('visibilitychange'));
      window.returnToDelta=()=>{background=false;document.dispatchEvent(new Event('visibilitychange'));};
    });
    await page.clock.fastForward(31*60_000);
    assert.equal(await page.evaluate(()=>window.clearCount),1);
    await page.evaluate(()=>window.returnToDelta());
    const resumed=await readHistory();
    assert.equal(resumed[1].endReason,'gps-gap');
    assert.equal(resumed[1].events.length,1);
    assert.ok(resumed[1].endedAt>=resumed[1].events[0].time);
    assert.equal(await page.getByLabel('Find gantries').inputValue(),'parking draft');
    assert.equal(await banner.isVisible(),false);
    assert.equal(await page.locator('#erpStrip').isVisible(),false);
    assert.match(await page.locator('#sessionAction').innerText(),/Waiting for GPS/);
    await sample(-1,10,0);
    await sample(-1,10,0,3000);
    assert.equal(await banner.isVisible(),false);
    assert.equal(await page.evaluate(()=>window.watchCount),2);
    assert.equal(await page.evaluate(()=>window.clearCount),1);
    assert.deepEqual(await readHistory(),resumed,'returning stationary fixes must not close or duplicate history again');
    assert.equal(await page.getByLabel('Find gantries').inputValue(),'parking draft');
    const currentFixClock=await page.evaluate(()=>new Intl.DateTimeFormat('en-SG',{
      timeZone:'Asia/Singapore',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
    }).format(Date.now()));
    await page.locator('#sessionAction').click();
    await page.getByRole('button',{name:'I’m parked — end drive'}).click();
    assert.match(await summary.innerText(),/1 ERP crossing recorded this drive/);
    assert.ok((await summary.innerText()).includes('Last reliable GPS fix '+currentFixClock+' SGT.'));
    assert.deepEqual(await readHistory(),resumed,'ending after a gap does not create a drive without a crossing');
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('visible GPS gaps reset the dashboard with parking and crossing history disabled',async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
    const at=Date.parse('2026-12-08T08:03:00+08:00');
    await page.clock.install({time:at-60_000});
    await page.addInitScript(()=>{
      window.watchCount=window.clearCount=0;
      navigator.geolocation.watchPosition=callback=>{window.liveSample=callback;return ++window.watchCount;};
      navigator.geolocation.clearWatch=()=>window.clearCount++;
    });
    await page.goto(url);
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedButton').click();
    await page.clock.pauseAt(at);
    await page.locator('#settingsButton').click();
    await page.locator('#autoEndToggle').uncheck();
    await page.locator('#erpHistorySettings > summary').click();
    await page.locator('#collectRecentErp').uncheck();
    await page.locator('#closeInfoButton').click();
    await page.clock.fastForward(30*60_000);
    assert.match(await page.locator('#sessionAction').innerText(),/Waiting for GPS/);
    await page.evaluate(async()=>{
      const {sampleAt}=await import('./engine.js');
      const {roads}=await (await fetch('./data/roads.json')).json();
      const road=roads.find(item=>item.id==='osm-way-583979026');
      window.sendCteFix=distance=>window.liveSample({coords:{...sampleAt(road,distance),accuracy:5,speed:80/3.6},
        timestamp:Date.now()});
    });
    for(const distance of [60,82,104,126]) {
      await page.clock.runFor(1000);
      await page.evaluate(distance=>window.sendCteFix(distance),distance);
    }
    assert.equal(await page.locator('#speedValue').innerText(),'80');
    assert.equal(await page.locator('#erpStrip').isVisible(),true);
    await page.clock.fastForward(30*60_000);
    assert.match(await page.locator('#sessionAction').innerText(),/Waiting for GPS/);
    assert.equal(await page.locator('#erpStrip').isVisible(),false);
    assert.equal(await page.locator('#speedValue').innerText(),'—');
    await page.clock.runFor(1000);
    await page.evaluate(()=>window.sendCteFix(148));
    assert.equal(await page.locator('#speedValue').innerText(),'80');
    assert.equal(await page.locator('#parkedEndNotice').isVisible(),false);
    assert.equal(await page.evaluate(()=>window.watchCount),1);
    assert.equal(await page.evaluate(()=>window.clearCount),0);
    assert.equal(await page.evaluate(()=>localStorage.getItem('delta-erp-recent')),null);
    await page.evaluate(()=>{
      window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
      window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
    });
    assert.equal(await page.evaluate(()=>window.watchCount),1);
    assert.equal(await page.evaluate(()=>window.clearCount),1);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('observed journey end survives reload and destination erasure updates the ended summary',async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
    const at=Date.parse('2026-12-17T07:50:26+08:00');
    await page.clock.install({time:at-60_000});
    await page.addInitScript(()=>{
      navigator.geolocation.watchPosition=callback=>{window.endSample=callback;return 1;};
      navigator.geolocation.clearWatch=()=>{};
    });
    await page.goto(url);
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.locator('#parkedButton').click();
    await page.clock.pauseAt(at);
    await page.locator('#settingsButton').click();
    await page.locator('#erpHistorySettings > summary').click();
    const destinations=page.locator('#erpDestinationsEnabled');
    assert.equal(await destinations.isChecked(),false);
    await destinations.check();
    await page.locator('#closeInfoButton').click();
    await page.evaluate(async()=>{
      const {sampleAt}=await import('./engine.js');
      const {roads}=await (await fetch('./data/roads.json')).json();
      const {roads:local}=await (await fetch('./data/local-roads.json')).json();
      const cte=['osm-way-652551699','osm-way-482108838','osm-way-482108839'].map(id=>roads.find(road=>road.id===id));
      const localRoad=local.find(road=>road.id==='osm-way-25992222');
      window.arrivalFix=(index,distance,speed)=>window.endSample({coords:{...sampleAt(index<0?localRoad:cte[index],distance),
        speed,accuracy:5},timestamp:Date.now()});
    });
    for (const [index,distance] of [[0,161],[0,181],[0,201],[0,221],[0,241],[1,17],[2,5]]) {
      await page.clock.runFor(1000);
      await page.evaluate(([i,d])=>window.arrivalFix(i,d,20),[index,distance]);
    }
    for(let index=0;index<15;index++) {
      await page.clock.runFor(3000);
      await page.evaluate(()=>window.arrivalFix(-1,10,0));
    }
    await page.locator('#sessionAction').click();
    await page.getByRole('button',{name:'I’m parked — end drive'}).click();
    const stored=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-recent'))[0]);
    const drive=await stored();
    assert.equal(drive.endReason,'manual');
    assert.ok(drive.lastFixAt>=drive.arrivalAt);
    assert.ok(drive.arrivalAt>=drive.events[0].time && drive.endedAt-drive.arrivalAt>=5000);
    assert.equal(drive.destination.latitude,Math.round(drive.destination.latitude*1000)/1000);
    const summary=page.locator('#sessionEnded');
    assert.match(await summary.innerText(),/Approximate destination saved|Destination Near /);
    assert.match(await summary.innerText(),/Estimated ERP/);
    assert.equal(await summary.getByRole('button',{name:'View drive'}).isVisible(),true);
    await page.locator('#settingsButton').click();
    await destinations.uncheck();
    assert.equal(await destinations.isChecked(),false);
    assert.ok((await stored()).destination);
    await page.locator('.settings-removal > summary').click();
    page.once('dialog',dialog=>dialog.accept());
    await page.locator('#eraseErpDestinations').click();
    assert.equal((await stored()).destination,undefined);
    assert.equal((await stored()).arrivalAt,drive.arrivalAt);
    await page.locator('#closeInfoButton').click();
    assert.doesNotMatch(await summary.innerText(),/destination/i);
    await page.reload();
    await page.locator('#parkedErpButton').click();
    await page.getByRole('button',{name:'History',exact:true}).click();
    await page.getByRole('button',{name:'View drive',exact:true}).click();
    const detail=page.locator('#erpLookup');
    assert.match(await detail.innerText(),/Observed final stop/);
    assert.doesNotMatch(await detail.innerText(),/Approximate ending area/);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('unfinished history stays visible, and blocked place saves retain the draft',async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
    const at=Date.parse('2026-12-17T17:45:00+08:00');
    await page.clock.install({time:at});
    await page.addInitScript(at=>{
      localStorage.setItem('delta-erp-recent',JSON.stringify([{id:'unfinished',vehicle:'car',completion:'open',
        events:[{id:51,time:at-60_000}]}]));
      localStorage.setItem('delta-erp-history-settings',JSON.stringify({origins:true}));
      const set=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,value){
        if (window.blockPlaceWrites && key==='delta-erp-history-settings') throw new Error('Storage blocked');
        return set.call(this,key,value);
      };
    },at);
    await page.goto(url);
    await page.locator('#parkedErpButton').click();
    assert.equal(await page.getByText('Save a recent journey',{exact:true}).count(),0);
    await page.getByRole('button',{name:'History',exact:true}).click();
    const drive=page.locator('.drive-summary');
    assert.match(await drive.innerText(),/Incomplete drive/);
    assert.equal(await page.getByRole('button',{name:'Create journey from drive'}).count(),0);
    await drive.getByRole('button',{name:'View drive'}).click();
    assert.match(await page.locator('#erpLookup').innerText(),/does not contribute to learned journey times/);
    await page.getByRole('button',{name:/Drive history/}).click();
    await page.getByRole('button',{name:'Journeys',exact:true}).click();
    await page.getByRole('button',{name:'Saved places',exact:true}).click();
    const places=page.locator('#savedPlaces');
    await places.getByRole('button',{name:'Add saved place'}).click();
    await places.getByLabel('Place name').fill('Unsaved place');
    await page.evaluate(()=>{navigator.geolocation.getCurrentPosition=ok=>ok({
      coords:{latitude:1.30123,longitude:103.80123,accuracy:8}
    });window.blockPlaceWrites=true;});
    await places.getByRole('button',{name:'Use current GPS'}).click();
    await places.getByRole('button',{name:'Save place',exact:true}).click();
    assert.match(await places.innerText(),/This place could not be saved/);
    assert.equal(await places.getByLabel('Place name').inputValue(),'Unsaved place');
    await page.evaluate(()=>{window.blockPlaceWrites=false;});
    await places.getByRole('button',{name:'Save place',exact:true}).click();
    assert.ok(await places.getByRole('button',{name:'Edit Unsaved place'}).isVisible());
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('saved weekday journey keeps its next SGT date after browsing Sunday gantry rates',async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    await page.clock.install({time:Date.parse('2026-12-18T17:57:00+08:00')});
    await page.addInitScript(()=>{
      localStorage.setItem('delta-erp-journeys',JSON.stringify([{
        id:'weekday',name:'Weekday CTE',vehicle:'car',gantries:[51,46],mode:'first',
        time:'17:58:55',intervals:[65],days:[1,2,3,4,5],timingSource:'manual',
      }]));
    });
    await page.goto(url);
    await page.locator('#parkedErpButton').click();
    assert.equal(await page.locator('.journey-summary-card[data-upcoming]').count(),1);
    await page.getByRole('button',{name:'Weekday CTE'}).click();
    assert.match(await page.locator('.journey-profile-lead').innerText(),/Fri 18 Dec, 2026/);
    await page.clock.fastForward(3*60_000);
    await page.getByRole('button',{name:/^(Plan|Saved schedule)$/}).click();
    assert.equal(await page.locator('.planner-controls input[type=date]').inputValue(),'2026-12-21');
    await page.getByRole('button',{name:/Journey details/}).click();
    await page.getByRole('button',{name:/ERP pricing/}).click();
    await page.getByRole('button',{name:'Gantries',exact:true}).click();
    await page.locator('#erpLookup input[type=date]').fill('2026-12-20');
    await page.getByRole('button',{name:'Journeys',exact:true}).click();
    const card=page.locator('.journey-summary-card');
    assert.equal(await page.locator('.journey-summary-card[data-upcoming]').count(),0);
    assert.match(await card.innerText(),/Next first crossing · Mon 21 Dec, 2026/);
    assert.equal(await card.locator('.journey-price').innerText(),'$3.50');
    await card.getByRole('button',{name:/^(Plan|Saved schedule)$/}).click();
    const date=page.locator('.planner-controls input[type=date]');
    assert.equal(await date.inputValue(),'2026-12-21');
    await page.getByText('Adjust date and time',{exact:true}).click();
    await date.fill('2026-12-25');
    assert.equal(await page.locator('.lookup-total-amount').innerText(),'Free');
    await page.getByRole('button',{name:'Now',exact:true}).click();
    assert.equal(await date.inputValue(),'2026-12-18');
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('collapsed Learning progress reports a local held-out timing check without storing it',async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    await page.clock.install({time:Date.parse('2026-12-21T17:30:00+08:00')});
    await page.addInitScript(()=>{
      localStorage.setItem('delta-erp-journeys',JSON.stringify([{
        id:'replay',name:'Office CTE',vehicle:'car',gantries:[46],mode:'departure',time:'17:30:00',
        days:[],originZone:'home',timingOrigin:'home',timingSource:'observed',firstSeconds:180,intervals:[],
      }]));
      localStorage.setItem('delta-erp-history-settings',JSON.stringify({origins:true,retention:30,
        zones:[{id:'home',name:'Home',latitude:1.33,longitude:103.82,accuracy:5,radius:200}]}));
      const dates=['2026-12-07','2026-12-08','2026-12-09','2026-12-10','2026-12-11','2026-12-14'];
      localStorage.setItem('delta-erp-recent',JSON.stringify(dates.map((date,index)=>{
        const startedAt=Date.parse(date+'T17:30:00+08:00');
        return {id:'replay-'+index,vehicle:'car',zoneId:'home',departureSource:'observed',startedAt,
          endedAt:startedAt+300_000,endReason:'manual',events:[{id:46,time:startedAt+180_000}]};
      })));
    });
    await page.goto(url);
    await page.locator('#parkedErpButton').click();
    const history=await page.evaluate(()=>localStorage.getItem('delta-erp-recent'));
    await page.getByRole('button',{name:'Office CTE'}).click();
    assert.equal(await page.locator('.journey-validation').count(),0);
    await page.getByText(/Learning progress · 6 matched drives/).click();
    assert.match(await page.locator('.journey-validation').innerText(),/3 completed drives · typically under 1 min off from departure to last ERP/);
    assert.equal(await page.evaluate(()=>localStorage.getItem('delta-erp-recent')),history);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('parked Leave now rolls the Singapore departure and preserves explicit scenarios',async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    const at=Date.parse('2026-12-21T17:51:32+08:00');
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.clock.install({time:at-60_000});
    await page.addInitScript(at=>{
      window.sensorCalls=0;
      navigator.geolocation.watchPosition=()=>{window.sensorCalls++;return 1;};
      navigator.geolocation.getCurrentPosition=()=>{window.sensorCalls++;};
      window.DeviceMotionEvent.requestPermission=()=>{window.sensorCalls++;return Promise.resolve('granted');};
      localStorage.setItem('delta-erp-history-settings',JSON.stringify({origins:true,retention:30,
        zones:[{id:'home',name:'Home',latitude:1.33,longitude:103.83,accuracy:5,radius:200}]}));
      localStorage.setItem('delta-erp-journeys',JSON.stringify([{id:'cte-now',name:'Evening CTE',
        vehicle:'car',gantries:[51,46],mode:'first',time:'17:30:00',days:[],intervals:[65],timingSource:'observed'}]));
      localStorage.setItem('delta-erp-recent',JSON.stringify([3,4,5,6,7,10].map((age,index)=>{
        const time=at-age*86400_000;
        return {id:'past-'+index,vehicle:'car',zoneId:'home',departureSource:'observed',startedAt:time,
          endedAt:time+240_000,endReason:'manual',events:[{id:51,time:time+(90+index)*1000},
            {id:46,time:time+(130+index)*1000}]};
      })));
    },at);
    await page.goto(url);
    await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
    await page.clock.pauseAt(at);
    await page.locator('#parkedErpButton').click();
    const card=page.locator('.journey-now');
    assert.match(await card.innerText(),/First ERP[\s\S]*Home/);
    await card.getByRole('button',{name:'Leave now',exact:true}).click();
    const answer=page.locator('.planner-answer');
    const time=page.locator('.planner-controls input[type=time]');
    assert.equal(await time.inputValue(),'17:51:32');
    assert.match(await answer.innerText(),/Leave now[\s\S]*6 drives/);
    const crossings=page.locator('.planner-projected-crossings li');
    assert.equal(await crossings.count(),2);
    assert.match(await crossings.first().innerText(),/17:53 SGT/);
    const breakdown=page.locator('.planner-breakdown > summary');
    await breakdown.click();
    await page.clock.fastForward(65_000);
    assert.equal(await time.inputValue(),'17:52:37');
    assert.equal(await breakdown.evaluate(node=>node===document.activeElement && node.parentElement.open),true);
    await page.getByRole('button',{name:'Edit crossing times',exact:true}).click();
    const crossingTime=page.locator('.planner-crossings input[type=time]').first();
    await crossingTime.fill('17:56:00');
    assert.equal(await crossingTime.inputValue(),'17:54:09');
    assert.match(await crossingTime.evaluate(input=>input.validationMessage),/Keep crossing times in journey order/);
    await crossingTime.fill('17:54:30');
    assert.match(await answer.innerText(),/Temporary crossing times/);
    assert.match(await crossings.first().innerText(),/17:54:30 SGT/);
    await page.clock.fastForward(65_000);
    assert.equal(await time.inputValue(),'17:52:37');
    await page.getByRole('button',{name:'Saved schedule',exact:true}).click();
    assert.equal(await time.inputValue(),'17:30:00');
    assert.match(await answer.innerText(),/First crossing time/);
    assert.doesNotMatch(await answer.innerText(),/Temporary crossing times/);
    await page.getByRole('button',{name:'Leave now',exact:true}).click();
    await page.getByText('Adjust date and time',{exact:true}).click();
    await page.locator('.planner-controls input[type=date]').fill('2028-01-03');
    assert.match(await answer.innerText(),/Outside bundled dates/);
    assert.equal(await crossings.count(),2);
    assert.equal(await page.evaluate(()=>window.sensorCalls),0);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('Leave now asks for a starting area when one saved route has drives from two places',async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    const now=Date.parse('2026-12-21T17:51:30+08:00');
    await page.clock.install({time:now});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(now=>{
      localStorage.setItem('delta-erp-history-settings',JSON.stringify({origins:true,selected:'auto',retention:30,
        zones:[{id:'home',name:'Home',latitude:1.33,longitude:103.83,accuracy:5,radius:200},
          {id:'office',name:'Office',latitude:1.28,longitude:103.85,accuracy:5,radius:200}]}));
      localStorage.setItem('delta-erp-journeys',JSON.stringify([{id:'both',name:'Evening CTE',vehicle:'car',
        gantries:[51],mode:'departure',time:'17:40:00',days:[],firstSeconds:120,intervals:[],timingSource:'observed'}]));
      localStorage.setItem('delta-erp-recent',JSON.stringify(['home','office'].flatMap(zoneId=>
        [3,4,5].map(age=>{
          const time=now-age*86400_000;
          return {id:zoneId+'-'+age,vehicle:'car',zoneId,departureSource:'observed',startedAt:time,
            endedAt:time+240_000,endReason:'manual',events:[{id:51,time:time+(zoneId==='home'?90:180)*1000}]};
        }))));
    },now);
    await page.goto(url);
    await page.locator('#parkedErpButton').click();
    const card=page.locator('.journey-now');
    assert.match(await card.innerText(),/Choose a starting area/);
    assert.equal(await card.locator('.journey-now-price').count(),0);
    await card.getByRole('button',{name:'Leave now',exact:true}).click();
    assert.match(await page.locator('.planner-results').innerText(),/Choose a starting area/);
    await page.getByLabel('Starting zone').selectOption('home');
    const answer=await page.locator('.planner-answer').innerText();
    assert.match(answer,/3 drives[\s\S]*Home/);
    assert.doesNotMatch(answer,/6 drives/);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

async function startFamiliarPreview(page,url,at,{alternate=false,durations=[420,440,450]}={}) {
  await page.clock.install({time:at-60_000});
  await page.addInitScript(({at,alternate,durations})=>{
    const entrance='osm-way-174552486|osm-way-121882988';
    const secondEntrance='osm-way-632125499|osm-way-176296746';
    navigator.geolocation.watchPosition=(ok,error)=>{window.geoOk=ok;window.geoError=error;return 1;};
    navigator.geolocation.clearWatch=()=>{};
    const journeys=[{
      id:'home-cte',routeId:'home-cte:primary',name:'Evening CTE',mode:'departure',time:'17:36:00',
      vehicle:'car',gantries:[51],days:[],firstSeconds:450,intervals:[],entrance,originZone:'home',checkpoints:['CTE N'],
    }];
    if (alternate) journeys.push({...journeys[0],id:'alternate',routeId:'alternate:primary',
      name:'Southbound CTE',gantries:[35],entrance:secondEntrance,checkpoints:['CTE S']});
    localStorage.setItem('delta-erp-journeys',JSON.stringify(journeys));
    localStorage.setItem('delta-erp-history-settings',JSON.stringify({origins:true,predict:true,zones:[
      {id:'home',name:'Home',latitude:1.28,longitude:103.82,accuracy:5,radius:160}
    ]}));
    localStorage.setItem('delta-erp-recent',JSON.stringify(journeys.flatMap(journey=>durations.map((duration,index)=>{
      const time=at-(index+1)*7*86400_000;
      return {id:journey.id+'-'+index,vehicle:'car',zoneId:'home',startedAt:time,departureSource:'observed',
        endedAt:time+(duration+600)*1000,arrivalAt:time+(duration+540)*1000,endReason:'manual',
        destinationZoneId:'work',destination:{latitude:1.33,longitude:103.83,accuracy:10},
        routeEvidence:{entrance:journey.entrance,checkpoints:journey.checkpoints},
        events:[{id:journey.gantries[0],time:time+duration*1000}]};
    }))));
  },{at,alternate,durations});
  await page.goto(url);
  await page.waitForFunction(()=>document.getElementById('signalText').textContent.includes('Ready'));
  await page.locator('#parkedButton').click();
  await page.waitForFunction(()=>window.geoOk);
  await page.clock.pauseAt(at);
  await page.evaluate(()=>window.geoOk({coords:{latitude:1.28,longitude:103.82,accuracy:5,speed:0,heading:null},timestamp:Date.now()}));
}

test('stationary familiar journey opens its planner before any live departure or crossing',async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block',colorScheme:'light'});
    const at=Date.parse('2026-12-21T17:36:00+08:00');
    await startFamiliarPreview(page,url,at);
    const preview=page.locator('#familiarDrive');
    assert.match(await preview.innerText(),/Likely journey · Evening CTE/);
    assert.ok(await preview.evaluate(panel=>panel.getBoundingClientRect().bottom<=
      document.getElementById('instrumentGrid').getBoundingClientRect().top));
    assert.match(await preview.innerText(),/CTE before PIE exit · Crossing in ~/);
    assert.match(await preview.innerText(),/At crossing \$1.00/);
    assert.match(await preview.innerText(),/Estimated journey ERP \$1.00/);
    assert.match(await preview.innerText(),/From Home/);
    assert.match(await preview.innerText(),/17:43 SGT/);
    assert.match(await preview.innerText(),/Typical arrival 17:52 SGT/);
    assert.match(await preview.innerText(),/\$0.50 leaving at 17:48 SGT/);
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-recent')).length),3);
    await preview.getByRole('button',{name:'Compare departures'}).click();
    assert.ok(await page.getByRole('heading',{name:'ERP planner'}).isVisible());
    await page.locator('#driveDestination').click();
    await page.clock.runFor(2200);
    assert.equal(await preview.isVisible(),false);
    assert.match(await page.locator('#erpStrip').innerText(),/GPS paused/);
    const stationaryFix=()=>page.evaluate(()=>window.geoOk({coords:{
      latitude:1.28,longitude:103.82,accuracy:5,speed:0,heading:null},timestamp:Date.now()}));
    await page.clock.runFor(500);
    await stationaryFix();
    assert.equal(await preview.isVisible(),false);
    assert.match(await page.locator('#erpStrip').innerText(),/if joining CTE[\s\S]*Projected · GPS paused · History · 3 drives/);
    await page.clock.runFor(500);
    await stationaryFix();
    assert.ok(await preview.isVisible());
    await page.clock.runFor(500);
    await page.evaluate(()=>window.geoOk({coords:{
      latitude:1.3,longitude:103.82,accuracy:5,speed:10,heading:0},timestamp:Date.now()}));
    assert.equal(await preview.isVisible(),false);
    assert.doesNotMatch(await page.locator('#erpStrip').innerText(),/if joining/);
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('delta-erp-recent')).length),3);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('competing familiar routes require a choice and a verified free preview stays parked',async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
    await startFamiliarPreview(page,url,Date.parse('2026-12-21T17:36:00+08:00'),{alternate:true});
    const panel=page.locator('#familiarDrive');
    assert.match(await panel.innerText(),/Possible journey/);
    await panel.getByLabel('Choose a familiar route').selectOption({label:'Southbound CTE'});
    assert.match(await panel.innerText(),/Selected journey · Southbound CTE[\s\S]*CTE before Braddell Rd/);
    await panel.getByRole('button',{name:'Compare departures'}).click();
    assert.match(await page.locator('#erpLookup').innerText(),/Southbound CTE/);
    await page.close();

    const undecided=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    await startFamiliarPreview(undecided,url,Date.parse('2026-12-21T17:36:00+08:00'),{alternate:true});
    await undecided.clock.runFor(1000);
    await undecided.evaluate(()=>window.geoOk({coords:{
      latitude:1.280008,longitude:103.819992,accuracy:5,speed:5,heading:312},timestamp:Date.now()}));
    assert.equal(await undecided.locator('#familiarDrive').isVisible(),false);
    assert.equal(await undecided.locator('#erpStrip').isVisible(),false);
    await undecided.close();

    const sunday=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    await startFamiliarPreview(sunday,url,Date.parse('2026-12-27T17:36:00+08:00'));
    assert.match(await sunday.locator('#familiarDrive').innerText(),/Now Free · At crossing Free[\s\S]*Estimated journey ERP Free/);
    await sunday.clock.runFor(3000);
    assert.equal(await sunday.locator('#erpStrip').isVisible(),false);
    await sunday.close();
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('a familiar approach retires after its credible crossing window without new route evidence',async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const at=Date.parse('2026-12-21T17:36:00+08:00');
    const paused=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    await startFamiliarPreview(paused,url,at);
    await paused.clock.runFor(3000);
    assert.match(await paused.locator('#erpStrip').innerText(),/GPS paused/);
    await paused.clock.fastForward(16*60_000);
    assert.equal(await paused.locator('#erpStrip').isVisible(),false);
    await paused.close();

    const moving=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    await startFamiliarPreview(moving,url,at,{durations:[24,28,30]});
    await moving.evaluate(()=>{
      let step=0;
      window.setInterval(()=>window.geoOk({coords:{latitude:1.28+(++step)*.000008,longitude:103.82-step*.000008,
        accuracy:5,speed:5,heading:312},timestamp:Date.now()}),1000);
    });
    await moving.clock.runFor(2000);
    assert.match(await moving.locator('#erpStrip').innerText(),/if joining/);
    await moving.clock.runFor(27_000);
    assert.match(await moving.locator('#erpStrip').innerText(),/if joining/);
    await moving.clock.runFor(18_000);
    assert.equal(await moving.locator('#erpStrip').isVisible(),false);
    await moving.close();
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('History totals include aggregate non-ERP drives and update after exclusion',async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:'block'});
    const now=Date.parse('2026-12-21T18:00:00+08:00');
    await page.clock.install({time:now});
    await page.addInitScript(now=>{
      localStorage.setItem('delta-erp-recent',JSON.stringify([{
        id:'local',vehicle:'car',openedAt:now-1200_000,endedAt:now-100_000,endReason:'manual',
        completion:'finished',events:[],activity:{metres:3450,seconds:580,gaps:true}
      }]));
    },now);
    await page.goto(url);
    await page.locator('#parkedErpButton').click();
    await page.locator('#historyDestination').click();
    assert.equal(await page.locator('#historyDestination').getAttribute('aria-current'),'page');
    assert.match(await page.locator('.history-insights').innerText(),/Today[\s\S]*1 drive · 3\.5 km observed · 9 min 40 s moving · GPS gaps excluded/);
    const drive=page.locator('.drive-summary');
    assert.match(await drive.innerText(),/No ERP crossings recorded/);
    assert.doesNotMatch(await drive.innerText(),/First reliable GPS location/);
    assert.equal(await drive.getByRole('button',{name:'Create journey from drive'}).count(),0);
    await drive.getByRole('button',{name:'View drive'}).click();
    await page.getByRole('button',{name:'Change insights inclusion'}).click();
    await page.getByRole('dialog',{name:'Correct route assignment'}).locator('select').selectOption('exclude');
    await page.getByRole('button',{name:'Save assignment'}).click();
    await page.getByRole('button',{name:/Drive history/}).click();
    assert.equal(await page.locator('.history-insights').count(),0);
    assert.equal(await page.locator('.drive-summary').count(),1);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});

test('Screen awake keeps a single foreground lock and preserves opt-out across reloads',async()=>{
  const {http,url}=await preview();
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
    await page.addInitScript(()=>{
      window.wakeRequests=[];
      window.releases=0;
      window.watches=0;
      navigator.geolocation.watchPosition=()=>++window.watches;
      Object.defineProperty(document,'visibilityState',{get:()=>window.testVisibility ?? 'visible'});
      Object.defineProperty(navigator,'wakeLock',{value:{request:()=>new Promise((resolve,reject)=>{
        const lock=new EventTarget();
        lock.release=async()=>{
          window.releases++;
          lock.dispatchEvent(new Event('release'));
        };
        window.wakeRequests.push({resolve:()=>resolve(lock),reject,lock});
      })}});
      window.setVisibility=value=>{
        window.testVisibility=value;
        document.dispatchEvent(new Event('visibilitychange'));
      };
    });
    const counts=()=>page.evaluate(()=>[window.wakeRequests.length,window.releases,window.watches]);
    const wake=page.locator('#wakeButton');
    await page.goto(url);
    assert.deepEqual(await counts(),[1,0,0],'the welcome requests wake without invoking geolocation');
    await page.locator('#parkedErpButton').click();
    await page.locator('#settingsButton').click();
    assert.equal(await wake.innerText(),'Screen awake: requesting');
    await wake.click();
    await wake.click();
    assert.deepEqual(await counts(),[1,0,0],'preference changes do not start concurrent requests');
    await page.evaluate(()=>window.wakeRequests[0].resolve());
    await page.waitForFunction(()=>window.wakeRequests.length===2);
    assert.deepEqual(await counts(),[2,1,0],'an obsolete lock is released');
    await page.evaluate(()=>window.wakeRequests[1].resolve());
    assert.equal(await wake.innerText(),'Screen awake: on');
    await page.evaluate(()=>window.wakeRequests[1].lock.dispatchEvent(new Event('release')));
    await page.waitForFunction(()=>window.wakeRequests.length===3);
    await page.evaluate(()=>window.wakeRequests[2].resolve());
    await page.evaluate(()=>window.wakeRequests[2].lock.dispatchEvent(new Event('release')));
    assert.equal(await wake.innerText(),'Screen awake: unavailable');
    assert.deepEqual(await counts(),[3,1,0],'a second external release cannot start a loop');
    await page.evaluate(()=>{
      window.setVisibility('hidden');
      window.setVisibility('visible');
    });
    await page.waitForFunction(()=>window.wakeRequests.length===4);
    await page.evaluate(()=>window.wakeRequests[3].reject(new Error('Unavailable')));
    assert.equal(await wake.innerText(),'Screen awake: unavailable');
    assert.deepEqual(await counts(),[4,1,0],'a rejected request does not retry');
    await page.evaluate(()=>{
      window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
      window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
    });
    await page.waitForFunction(()=>window.wakeRequests.length===5);
    await page.evaluate(()=>window.wakeRequests[4].resolve());
    assert.equal(await wake.innerText(),'Screen awake: on');
    await page.evaluate(()=>window.setVisibility('hidden'));
    assert.deepEqual(await counts(),[5,2,0]);
    await page.evaluate(()=>window.setVisibility('visible'));
    await page.waitForFunction(()=>window.wakeRequests.length===6);
    await wake.click();
    assert.equal(await wake.getAttribute('aria-pressed'),'false');
    await page.evaluate(()=>window.wakeRequests[5].resolve());
    await page.waitForFunction(()=>window.releases===3);
    await page.reload();
    await page.locator('#parkedErpButton').click();
    await page.locator('#settingsButton').click();
    assert.equal(await wake.innerText(),'Screen awake: off');
    assert.deepEqual(await counts(),[0,0,0]);
  } finally {await browser.close();await new Promise(resolve=>http.close(resolve));}
});
