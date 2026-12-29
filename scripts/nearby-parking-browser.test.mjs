import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { sampleAt } from '../dist/engine.js';

const require=createRequire(import.meta.url);
let chromium;
try { ({ chromium }=require('playwright')); }
catch { ({ chromium }=require('/opt/codex/runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }
const load = path => readFile(new URL(`../dist/${path}`,import.meta.url));
const local = JSON.parse(await load('data/local-roads.json')).roads;
const {roads} = JSON.parse(await load('data/roads.json'));
const orchard = local.find(road=>road.id==='osm-way-9585771');
const far = local.find(road=>road.id==='osm-way-21669603');
const ramp = local.find(road=>road.id==='osm-way-44776075');
const tunnel = local.find(road=>road.id==='osm-way-22694132');
const {tunnelWayIds,listings:sourceListings} = JSON.parse(await load('data/nearby-parking.json'));
const cte = roads.find(road=>road.id==='osm-way-583979026');
const midnight = Date.parse('2026-12-08T00:00:00+08:00');
const minute = 60_000;
const price = (amount, end=1440) => [[{from:0,to:end,rule:{kind:'repeat',amount,minutes:60,cap:null}}]];
const unavailable = [];
const listing = (id,name,road,along,schedule) => {
  const fix=sampleAt(road,along);
  return {id,name,kind:'property',lat:fix.latitude,lng:fix.longitude,schedule};
};
const near=listing('near','Nearest Orchard Parking',orchard,35,price(10000,14*60));
const farther=listing('other','Cheaper Orchard Parking',orchard,150,price(20000));
const mainline=listing('cte','Car Park Close To The CTE',cte,60,price(10000));
async function fixture(t,rows,{width=360,height=640,at=midnight+780*minute-10_000,failures=0}={}) {
  let requests=0;
  const server=createServer(async (request,response)=>{
    const path=new URL(request.url,'http://localhost').pathname;
    if (path==='/data/nearby-parking.json') {
      response.writeHead(++requests<=failures?503:200,{'Content-Type':'application/json'});
      response.end(JSON.stringify({schemaVersion:1,tunnelWayIds,listings:rows}));
      return;
    }
    if (path.includes('/../') || !/^\/[a-z0-9._/-]*$/i.test(path)) {response.writeHead(404).end();return;}
    const types={js:'text/javascript',css:'text/css',json:'application/json',html:'text/html'};
    try {
      const file=path==='/'?'index.html':path.slice(1);
      response.setHeader('Content-Type',types[file.split('.').at(-1)]||'application/octet-stream');
      response.end(await load(file));
    } catch {response.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width,height},serviceWorkers:'block'});
  const page=await context.newPage();
  await page.route('https://**/*', route=>route.abort());
  await page.clock.install({time:at-60_000});
  await page.clock.pauseAt(at);
  await page.addInitScript(()=>{
    window.watchCount=0;
    window.visibility='visible';
    Object.defineProperty(document,'visibilityState',{get:()=>window.visibility});
    Object.defineProperty(document,'hidden',{get:()=>window.visibility==='hidden'});
    navigator.geolocation.watchPosition=(ok,error)=>{window.fix=ok;window.gpsError=error;return ++window.watchCount;};
    navigator.geolocation.clearWatch=()=>{};
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(()=>document.querySelector('#signalText').textContent.includes('Ready'));
  const firstResponse=page.waitForResponse(response=>response.url().endsWith('/data/nearby-parking.json'));
  await page.locator('#parkedButton').click();
  await page.waitForFunction(()=>window.fix);
  const emit=async (road,along=35,accuracy=5,speed=10,delay=1000)=>{
    if(delay) await page.clock.runFor(delay);
    await page.evaluate(({fix,accuracy,speed})=>window.fix({coords:{...fix,accuracy,speed},timestamp:Date.now()}),
      {fix:sampleAt(road,along),accuracy,speed});
  };
  await (await firstResponse).finished();
  return {page,emit,card:page.locator('#parkingCard'),requests:()=>requests};
}

test('shows first eligible fix and preserves both views and independent settings', async t=>{
  const {page,emit,card}=await fixture(t,[near,farther,mainline],{at:midnight+10*60*minute});
  assert.equal(await card.isVisible(),false);
  await emit(orchard,35,5,10,0);
  await card.waitFor({state:'visible'});
  assert.match(await card.innerText(),/Nearest · Cheapest for 1 hour/);
  assert.match(await card.innerText(),/First hour: \$1.00/);
  assert.match(await card.innerText(),/Then \$1.00 \/ 1 hr/);
  assert.equal(await card.locator('li').count(),1);
  assert.equal(await page.locator('#exitsCard').isVisible(),false);
  assert.equal(await page.locator('#speedValue').innerText(),'36');
  await page.locator('#paceViewButton').click();
  assert.equal(await card.locator('li').count(),1);
  assert.match(await card.innerText(),/First hour: \$1.00/);
  assert.equal(await page.locator('#speedValue').innerText(),'36');
  assert.equal(await page.locator('#deltaValue').isVisible(),true);

  await page.locator('#settingsButton').click();
  await page.locator('#showExitsToggle').uncheck();
  assert.equal(await card.isVisible(),true);
  await page.locator('#showParkingToggle').uncheck();
  assert.equal(await card.isVisible(),false);
  assert.equal(await page.locator('#exitsCard').isVisible(),false);
  await page.locator('#showErpToggle').uncheck();
  await page.locator('#showParkingToggle').check();
  assert.equal(await card.isVisible(),true);
  assert.deepEqual(await page.evaluate(()=>['erp','exits','parking'].map(k=>localStorage.getItem(`delta-show-${k}`))),
    ['off','off','on']);
  assert.equal(await page.evaluate(()=>window.watchCount),1);
  await page.locator('#showParkingToggle').uncheck();
  await page.reload();
  assert.equal(await page.locator('#showParkingToggle').isChecked(),false);
});

test('drops Alexandra Retail Centre’s free quote on the first fix whose stay crosses its tariff cutoff',async t=>{
  const alexandra=sourceListings.find(row=>row.id==='west-alexandra-retail-centre');
  const {emit,card}=await fixture(t,[{...alexandra,lat:near.lat,lng:near.lng},farther],
    {at:Date.parse('2026-12-08T20:59:59.500+08:00')});
  await emit(orchard,35,5,10,0);
  await card.waitFor({state:'visible'});
  assert.match(await card.innerText(),/Nearest · Cheapest for 1 hour[\s\S]*Alexandra Retail Centre[\s\S]*First hour: Free/);
  await emit(orchard);
  assert.match(await card.locator('li').first().innerText(),/Alexandra Retail Centre[\s\S]*Check published rates/);
  assert.match(await card.locator('li').last().innerText(),/Lowest known 1-hour rate[\s\S]*First hour: \$2.00/);
  assert.doesNotMatch(await card.innerText(),/First hour: Free|Cheapest for 1 hour/);
});

test('applies a newly supported tariff immediately even when a different listing already has a quote',async t=>{
  const alexandra=sourceListings.find(row=>row.id==='west-alexandra-retail-centre');
  const {emit,card}=await fixture(t,[{...alexandra,lat:near.lat,lng:near.lng},{...farther,schedule:price(30000)}],
    {at:Date.parse('2026-12-08T21:59:59.500+08:00')});
  await emit(orchard,35,5,10,0);
  await card.waitFor({state:'visible'});
  assert.equal(await card.locator('li').count(),2);
  assert.match(await card.locator('li').last().innerText(),/Lowest known 1-hour rate[\s\S]*First hour: \$3.00/);
  await emit(orchard);
  assert.equal(await card.locator('li').count(),1);
  assert.match(await card.innerText(),/Nearest · Cheapest for 1 hour[\s\S]*Alexandra Retail Centre[\s\S]*First hour: \$2.70/);
});

test('degrades held later-charge terms without refreshing a still-valid row’s distance',async t=>{
  const expo=sourceListings.find(row=>row.id==='east-singapore-expo');
  const {emit,card}=await fixture(t,[{...expo,lat:near.lat,lng:near.lng}],
    {at:Date.parse('2026-12-08T21:29:59.500+08:00')});
  await emit(orchard,35,5,10,0);
  await card.waitFor({state:'visible'});
  assert.match(await card.innerText(),/Second hour: \$1.80; then \$1.50 \/ 30 min/);
  const distance=await card.locator('.parking-distance').innerText();
  await emit(orchard,50);
  assert.match(await card.innerText(),/Nearest · Cheapest for 1 hour[\s\S]*First hour: \$1.80/);
  assert.match(await card.innerText(),/Second hour: \$1.80; then check rates/);
  assert.equal(await card.locator('.parking-distance').innerText(),distance);
});

test('shows the first comparable listing as soon as it enters the 600 m radius',async t=>{
  const entrant={...near,id:'priced',name:'Priced newcomer',lng:near.lng-0.00555,schedule:price(10000)};
  const {emit,card}=await fixture(t,[{...near,schedule:unavailable},entrant],{at:midnight+10*60*minute});
  await emit(orchard,35,5,10,0);
  await card.waitFor({state:'visible'});
  assert.equal(await card.locator('li').count(),1);
  assert.match(await card.innerText(),/No comparable 1-hour rate/);
  await emit(orchard,100);
  assert.equal(await card.locator('li').count(),2);
  assert.match(await card.locator('li').last().innerText(),/Lowest known 1-hour rate[\s\S]*Priced newcomer[\s\S]*First hour: \$1.00/);
  assert.doesNotMatch(await card.innerText(),/No comparable 1-hour rate/);
});

test('keeps parking at fresh local stops but clears on GPS loss, hidden Drive, range, ramps, tunnels and ERP',async t=>{
  const at=midnight+8*60*minute+3*minute;
  const {page,emit,card}=await fixture(t,[near,mainline,listing('ramp','Parking near ramp',ramp,35,price(10000)),
    listing('underpass','Parking near underpass',tunnel,35,price(10000))],{at});
  const shown=async value=>assert.equal(await card.isVisible(),value);
  await emit(orchard);
  await card.waitFor({state:'visible'});
  await page.clock.runFor(1999);
  await shown(true);
  await page.clock.runFor(1);
  await shown(false);
  assert.equal(await page.locator('#speedStatus').innerText(),'LAST KNOWN');
  await emit(orchard);await shown(true);
  await emit(orchard,36,25);await shown(false);
  await emit(orchard,37);await shown(true);
  await page.evaluate(()=>window.gpsError({code:2}));await shown(false);
  await emit(orchard,38);await shown(true);
  await emit(orchard,39,5,0);await shown(true);
  assert.equal(await page.locator('#speedValue').innerText(),'0');
  await emit(orchard,40);await shown(true);
  await page.evaluate(()=>{window.visibility='hidden';document.dispatchEvent(new Event('visibilitychange'));});
  await shown(false);
  await page.evaluate(()=>{window.visibility='visible';document.dispatchEvent(new Event('visibilitychange'));});
  await shown(false);
  await emit(orchard,41);await shown(true);
  await page.locator('#erpDestination').click();await shown(false);
  await emit(orchard,41);
  await page.locator('#driveDestination').click();await shown(false);
  await emit(orchard,42);await shown(true);
  await emit(far);await shown(false);
  await emit(orchard,36,5,10,3000);
  await emit(orchard,39);await shown(true);
  await emit(ramp,35);await shown(false);
  await emit(tunnel,35);await shown(false);
  await emit(tunnel,45);await shown(false);
  await emit(tunnel,55);await shown(false);
  assert.match(await page.locator('#roadRef').innerText(),/Farrer Underpass/);
  await emit(orchard,40,5,10,3000);
  await emit(orchard,42);await shown(true);
  for(const along of [60,82,104,126,148,170,192,214,236]) {
    await emit(cte,along,5,80/3.6);
    await shown(false);
  }
  assert.match(await page.locator('#erpStrip').innerText(),/If you stay on CTE/);
  assert.equal(await page.locator('#exitsCard').isVisible(),true);
  assert.equal(await page.evaluate(()=>window.watchCount),1);
});

test('holds distance and ranking until refresh but downgrades an incomplete comparison immediately',async t=>{
  const unknown={...near,id:'new',name:'Unpriced newcomer',lng:near.lng-0.0055,schedule:unavailable};
  const {page,emit,card}=await fixture(t,[near,farther,unknown],{at:midnight+10*60*minute});
  await emit(orchard,35,5,0,0);
  await card.waitFor({state:'visible'});
  assert.match(await card.innerText(),/Nearest · Cheapest for 1 hour/);
  const heldDistance=await card.locator('.parking-distance').innerText();
  await emit(orchard,100);
  assert.match(await card.innerText(),/Nearest Orchard Parking/);
  assert.match(await card.innerText(),/Nearest · Lowest known 1-hour rate/);
  assert.equal(await card.locator('.parking-distance').innerText(),heldDistance);
  for(let second=2;second<=29;second++) await emit(orchard,100);
  assert.equal(await card.locator('li').count(),1);
  await emit(orchard,100);
  assert.equal(await card.locator('li').count(),2);
  assert.match(await card.locator('li').first().innerText(),/Cheaper Orchard Parking/);
  assert.notEqual(await card.locator('.parking-distance').first().innerText(),heldDistance);
  assert.equal(await page.evaluate(()=>window.watchCount),1);
});

test('drops the Bangkok Bank option at its Saturday last-entry cutoff without waiting for reranking',async t=>{
  const bank=sourceListings.find(row=>row.id==='south-cbd-bangkok-bank-building');
  const localBank={...bank,lat:near.lat,lng:near.lng};
  const {emit,card}=await fixture(t,[localBank,farther],{at:Date.parse('2027-01-09T14:59:50+08:00')});
  await emit(orchard,35,5,10,0);
  await card.waitFor({state:'visible'});
  assert.match(await card.innerText(),/Bangkok Bank/);
  for(let second=1;second<=9;second++) await emit(orchard);
  assert.match(await card.innerText(),/Bangkok Bank/);
  await emit(orchard);
  assert.doesNotMatch(await card.innerText(),/Bangkok Bank/);
  assert.match(await card.innerText(),/Nearest · Cheapest for 1 hour/);
});

test('parking fits the Drive scroll area without covering instruments or bottom navigation',async t=>{
  const {page,emit,card}=await fixture(t,[{...near,schedule:unavailable},farther]);
  await emit(orchard);
  await card.waitFor({state:'visible'});
  for(const [width,height] of [[360,640],[568,320]]) {
    await page.setViewportSize({width,height});
    for(const button of ['everydayViewButton','paceViewButton']) {
      await page.locator(`#${button}`).click();
      await card.locator('li').last().scrollIntoViewIfNeeded();
      const bounds=await page.evaluate(()=>{
        const rect=selector=>document.querySelector(selector).getBoundingClientRect().toJSON();
        return {card:rect('#parkingCard'),instrument:rect('#instrumentGrid'),last:rect('#parkingRows li:last-child'),
          nav:rect('.destination-bar'),speed:rect('#speedValue'),limit:rect('#limitValue')};
      });
      assert.ok(bounds.instrument.bottom<=bounds.card.top+1 || bounds.instrument.right<=bounds.card.left+1,
        JSON.stringify({width,button,bounds}));
      assert.ok(bounds.last.bottom<=bounds.nav.top+1,JSON.stringify({width,button,bounds}));
      assert.ok(bounds.speed.bottom<=bounds.limit.top+1,JSON.stringify({width,button,bounds}));
    }
  }
});

test('unsupported nearest-only case, explicit end and bounded optional data retry leave Drive operative',async t=>{
  const good=await fixture(t,[{...near,schedule:unavailable}]);
  await good.emit(orchard);
  await good.card.waitFor({state:'visible'});
  assert.match(await good.card.innerText(),/No comparable 1-hour rate/);
  assert.equal(await good.card.locator('li').count(),1);
  await good.emit(orchard,36,5,0);
  await good.page.locator('#sessionAction').click();
  await good.page.locator('#endDriveButton').click();
  assert.equal(await good.card.isVisible(),false);
  assert.match(await good.page.locator('#sessionEnded').innerText(),/Drive ended/);
  const failed=await fixture(t,[near],{failures:1});
  await failed.emit(orchard);
  assert.equal(await failed.card.isVisible(),false);
  assert.equal(await failed.page.locator('#exitsCard').isVisible(),true);
  assert.equal(await failed.page.locator('#speedValue').innerText(),'36');
  await failed.emit(orchard,35,5,10,20_000);
  assert.equal(failed.requests(),1);
  await failed.emit(orchard,35,5,10,11_000);
  await failed.card.waitFor({state:'visible'});
  assert.equal(failed.requests(),2);
});

test('persistent optional data failure stops retrying after three attempts in one drive',async t=>{
  const {page,emit,card,requests}=await fixture(t,[near],{failures:Infinity});
  for (let attempt=2;attempt<=3;attempt++) {
    const response=page.waitForResponse(response=>response.url().endsWith('/data/nearby-parking.json'));
    await emit(orchard,35,5,10,31_000);
    assert.equal((await response).status(),503);
    await (await response).finished();
    assert.equal(requests(),attempt);
  }
  await emit(orchard,35,5,10,31_000);
  assert.equal(requests(),3);
  assert.equal(await card.isVisible(),false);
  assert.equal(await page.locator('#speedValue').innerText(),'36');
});
