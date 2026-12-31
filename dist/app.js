import { ArrivalEvidence, ParkedEnd } from './parked-end.js';
import { observedDriveTimeline } from './erp-timeline.js';
import { APP_VERSION, BUILD_ID, ROAD_DATA_VERSION } from './version.js';
import { Tracker, distanceM, sampleAt, roadLengthM } from './engine.js';
import { DiagnosticsRecorder } from './diagnostics.js';
import { formatDelta, speedTone, deltaTone, SpeedWarning } from './readings.js';
import { SmoothDrivingController } from './motion-controller.js';
import { displayErpCountdown, ERP_REVIEW_MESSAGE, erpNeedsReview, forecastBranchErp, forecastErp, GPS_HOLD_MS, projectErp, rateAt, VEHICLE_CLASSES } from './erp.js';
import { sgtParts } from './erp-journeys.js';
import { familiarJourneys, familiarQuote, historicalErp } from './erp-history-forecast.js';
import { createRecentErp, driveHistoryAt } from './erp-recent.js';
import { createErpLookup } from './erp-lookup.js';
import { ERP_SNAPSHOT, LIVE_ERP_ENABLED } from './erp-snapshot.js';
const speedWarningState = new SpeedWarning();
function readingTone(element,tone){for(const name of ['good','caution','danger','neutral'])element.classList.toggle(`reading-${name}`,name===tone);}

const $ = id => document.getElementById(id);
const ui = Object.fromEntries(['collectRecentErp','clearRecentErp','manageErpJourneys','recentErpStatus','driveSessionDialog','driveSessionMessage','resumeDriveButton','endDriveButton','driveView','driveDestination','erpLookup','erpDestination','parkedErpButton','erpStrip','erpSummary','erpLabel','erpMetrics','erpFarCutoff','erpDetail','erpBranches','showErpToggle','showExitsToggle','erpVehicle','exitsCard','motionEnableButton','motionCalibrateButton','motionBorderToggle','motionStatus','motionSummary','motionBorder','unevenMotion','clock','statusIcon','everydayViewButton','paceViewButton','signalSupport','appVersion','updateNotice','updateButton','themeSelect','wakeButton','settingsButton','safetyGate','parkedButton','demoSettings','speedWarning','deltaLabel','infoDrawer','closeInfoButton','drawerBackdrop','modeBadge','signalText','signalDot','liveButton','demoButton','drivePanel','roadHeadingLabel','roadRef','roadDirection','instrumentGrid','speedStatus','speedValue','speedTrackFill','limitValue','limitContext','limitHeading','deltaValue','deltaDescription','exitList','elapsedLabel','elapsedValue','accuracyValue','updatedValue','roadNote','trackingDiagnostics','completedSummary','completedSummaryText','exitsTitle','exitForecastLabel','demoControls','demoRoad','demoDirection','demoSpeed','demoSpeedOutput','demoPlayButton','networkText','coverageText','sourceText','recordDiagnosticsButton','exportDiagnosticsButton','deleteDiagnosticsButton','clearDiagnosticsButton','uploadDiagnosticsButton','diagnosticsList','issueInput','uploadKeyInput','diagnosticsStatus','diagnosticsIndicator'].map(id => [id,$(id)]));
const STALE_MS = 15000;
const GPS_PAUSE_MS = 2000;
const GPS_CLOCK_TOLERANCE_MS = 250;
let displayFix = null, displayTimer = null, displayPaused = false, lastFixWeak = false;
const colorScheme=matchMedia('(prefers-color-scheme: dark)');
function applyTheme(choice){const resolved=choice==='system'?(colorScheme.matches?'dark':'light'):choice;document.documentElement.dataset.theme=resolved;document.querySelector('meta[name="theme-color"]')?.setAttribute('content',resolved==='light'?'#e8efe5':'#101411');ui.themeSelect.value=choice;}
function saveDevicePreference(key,value) {
  try {localStorage.setItem(key,value);return true;}
  catch {
    const status=$('deviceStorageStatus');
    status.textContent='This preference applies for this visit. It could not be saved on this device.';
    status.hidden=false;
    return false;
  }
}

function initTheme(){let choice='system';try{choice=localStorage.getItem('delta-theme')||'system';}catch{}if(!['system','light','dark'].includes(choice))choice='system';applyTheme(choice);ui.themeSelect.addEventListener('change',()=>{saveDevicePreference('delta-theme',ui.themeSelect.value);applyTheme(ui.themeSelect.value);});colorScheme.addEventListener('change',()=>{if(ui.themeSelect.value==='system')applyTheme('system');});}
let parkedConfirmed=false, dataReady=false, pendingDrive=null, roadLoadFailed=false;
let freshMotionAt=null;
let diagnostics=null;
let smoothDriving=null;
const diagnosticSelection=()=>ui.diagnosticsList.value;
function renderDiagnosticControls(data){ui.recordDiagnosticsButton.textContent=data.active?'Stop recording':'Record diagnostics';ui.recordDiagnosticsButton.setAttribute('aria-pressed',String(data.active));ui.diagnosticsIndicator.hidden=!data.active;ui.diagnosticsStatus.textContent=`${data.status} ${data.records.length} local recording${data.records.length===1?'':'s'} · ${(data.bytes/1048576).toFixed(1)} of 50 MiB stored.${data.receipts.length?` Last verified upload: ${data.receipts.sort((a,b)=>b.uploadedAt.localeCompare(a.uploadedAt))[0].id} on ${new Date(data.receipts[0].uploadedAt).toLocaleString('en-SG')}.`:''}`;const selected=diagnosticSelection();ui.diagnosticsList.replaceChildren(...data.records.sort((a,b)=>b.startedAt.localeCompare(a.startedAt)).map(row=>new Option(`${new Date(row.startedAt).toLocaleString('en-SG')} · ${row.status} · ${row.eventCount} events`,row.id)));if(selected&&data.records.some(r=>r.id===selected))ui.diagnosticsList.value=selected;const row=data.records.find(r=>r.id===ui.diagnosticsList.value),has=!!row,hasEvents=!!row?.eventCount;ui.exportDiagnosticsButton.disabled=!hasEvents;ui.deleteDiagnosticsButton.disabled=!has;ui.uploadDiagnosticsButton.disabled=!!data.uploading||!hasEvents;ui.clearDiagnosticsButton.disabled=!data.records.length;}
function recordDiagnostic(type,payload){if(mode==='live')diagnostics?.capture(type,payload);}
function recordDiagnosticsStart(){recordDiagnostic('session',{action:'recording-start',sessionActive:!!tracker?.state?.entryTime,state:{entryTime:tracker?.state?.entryTime??null,approachTime:tracker?.state?.approachTime??null,sessionId:tracker?.state?.sessionId??null,road:tracker?.state?.road??null}});}
async function diagnosticAction(action){try{await action();}catch(error){ui.diagnosticsStatus.textContent=error.message||'Diagnostics action failed; local recordings remain.';}}
async function initDiagnostics(){try{diagnostics=new DiagnosticsRecorder({appVersion:APP_VERSION,buildId:BUILD_ID,roadDataVersion:ROAD_DATA_VERSION,configuration:()=>({smoothDriving:smoothDriving?.configuration(),gps:{enableHighAccuracy:true,maximumAge:0,timeout:12000},staleMs:STALE_MS,engine:{...tracker?.options}}),onChange:renderDiagnosticControls});await diagnostics.init();}catch(error){ui.diagnosticsStatus.textContent=`Local diagnostics unavailable: ${error.message}`;ui.recordDiagnosticsButton.disabled=true;}}
function selectedDiagnostic(){const id=diagnosticSelection();if(!id)throw new Error('Select a saved recording first.');return id;}
function uploadSelected(){if(!parkedConfirmed||!window.confirm('I am parked and choose to upload precise locations for private debugging and ChatGPT analysis, with 30-day server retention. Continue?')){ui.diagnosticsStatus.textContent='Upload cancelled; local recording remains.';return;}const key=ui.uploadKeyInput.value;ui.uploadKeyInput.value='';if(!key){ui.diagnosticsStatus.textContent='Enter the upload key; it is never saved.';return;}void diagnosticAction(async()=>{const id=selectedDiagnostic();ui.uploadDiagnosticsButton.disabled=true;ui.diagnosticsStatus.textContent='Uploading selected recording…';try{await diagnostics.upload(id,key,ui.issueInput.value.trim());}finally{ui.uploadDiagnosticsButton.disabled=!!diagnostics.uploading||!ui.diagnosticsList.value;}});}
let lastKnownEntryTime=null, lastPacePresentation=null;
let roadsData, combinedData, tracker, mode = 'ready', watchId = null, staleTimer = null, demoTimer = null, demoRoad = null, demoChain = [], demoDistance = 0, demoClock = 0, lastDelta = null, demoPaused = false, lastFixTime = 0, lastFocus = null, lastRenderedFix = null;
const roadList = () => roadsData?.roads || [];
const fmtTime = seconds => { const n=Math.max(0,Math.floor(seconds || 0)); return `${String(Math.floor(n/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`; };
const fmtDistance = m => m >= 1000 ? `${(m/1000).toFixed(m < 10000 ? 1 : 0)} km` : `${Math.max(0,Math.round(m/10)*10)} m`;
const fmtSigned = n => `${n < 0 ? '−' : '+'}${Math.abs(n).toFixed(1)}`;

const dashboardModes=['everyday','pace'];
let dashboardView='everyday';

function setDashboardView(view,persist=true) {
  dashboardView=view;
  document.documentElement.dataset.dashboardView=view;
  for (const [button,option] of [[ui.everydayViewButton,'everyday'],[ui.paceViewButton,'pace']])
    button.setAttribute('aria-pressed',String(view===option));
  if (persist) saveDevicePreference('delta-dashboard-view',view);
  if (mode!=='ready') render(tracker?.state,lastRenderedFix);
}

function initDashboardView() {
  let view='everyday';
  try {
    const stored=localStorage.getItem('delta-dashboard-view');
    const legacy=localStorage.getItem('delta-view');
    if (dashboardModes.includes(stored)) view=stored;
    else {
      if (dashboardModes.includes(legacy)) view=legacy;
      localStorage.setItem('delta-dashboard-view',view);
    }
  } catch {}
  setDashboardView(view,false);
  ui.everydayViewButton.addEventListener('click',()=>setDashboardView('everyday'));
  ui.paceViewButton.addEventListener('click',()=>setDashboardView('pace'));
}

function setSignal(message,tone='',support=''){ui.signalText.textContent=message;ui.signalSupport.textContent=support;const alert=mode==='live'&&['warn','caution','danger'].includes(tone);ui.statusIcon.hidden=!alert;ui.statusIcon.className=`status-icon ${tone}`;ui.modeBadge.hidden=alert;ui.signalDot.hidden=alert;ui.signalDot.className=`signal-dot ${tone}`;}
function setMode(next) { if(mode==='live'&&next!=='live'&&diagnostics?.active)void diagnostics.stop();mode=next; if(next!=='live')smoothDriving?.disable(); ui.drivePanel.hidden=false; ui.liveButton.hidden=next==='live'; ui.demoButton.hidden=next==='demo'; ui.demoControls.hidden=next!=='demo';ui.demoSettings.hidden=next!=='demo'; ui.modeBadge.textContent=next==='demo'?'DEMO · SIMULATED':next==='live'?'LIVE LOCATION':'READY'; ui.modeBadge.classList.toggle('demo',next==='demo'); refreshSessionAction(); }
let gpsGeneration=0, gpsBlocked=false, gpsFixSeen=false;
function stopGpsWatch(){
  gpsGeneration++;
  if(watchId!==null) navigator.geolocation?.clearWatch(watchId);
  watchId=null;
}
const parkedEnd=new ParkedEnd();
const arrivalEvidence=new ArrivalEvidence();
const autoEndPreference='delta-auto-end';
let activeDriveStartedAt=null, driveSessionStartedAt=null, lastReliableVisibleAt=null, waitingAfterGap=false;
const DRIVE_GAP_MS=30*60_000;
let priorDriveActivity=[];


function reconcileDriveGap(now=Date.now()) {
  const endedAt=lastReliableVisibleAt ?? activeDriveStartedAt;
  if (mode!=='live' || document.hidden || waitingAfterGap || endedAt==null || now-endedAt<DRIVE_GAP_MS) return;
  lastReliableVisibleAt=null;
  waitingAfterGap=true;
  priorDriveActivity.push(recentErp.activity());
  recentErp.end(arrivalEvidence.boundary('gps-gap',endedAt));
  arrivalEvidence.reset();
  activeDriveStartedAt=now;
  recentErp.start(now,ui.erpVehicle.value,'returning');
  parkedEnd.reset();
  showParkedNotice();
  speedWarningState.reset();
  clearTimeout(displayTimer);
  displayTimer=null;
  displayFix=null;
  displayPaused=lastFixWeak=false;
  freshMotionAt=lastDelta=lastKnownEntryTime=lastRenderedFix=null;
  lastFixTime=0;
  tracker.reset();
  resetDashboard();
  refreshSessionAction();
  if (!gpsBlocked) setSignal('Waiting for GPS','warn');
}


function parkedWarningAccessible() {
  return !document.hidden && ui.infoDrawer.hidden && !document.querySelector('dialog[open]');
}

function showParkedNotice() {
  const notice=$('parkedEndNotice');
  const accessible=parkedWarningAccessible();
  if (!accessible) parkedEnd.deferWarning();
  const state=mode==='live' && accessible && $('autoEndToggle').checked && parkedEnd.tick(Date.now());
  const newlyShown=notice.hidden && !!state;
  notice.hidden=!state;
  if (!state) {
    $('parkedEndAnnouncement').textContent='';
    return;
  }
  $('parkedEndTitle').textContent='Looks like you’ve parked';
  $('parkedEndBody').textContent='Drive ends in '+state.seconds+' s.';
  if (newlyShown) $('parkedEndAnnouncement').textContent='Looks like you’ve parked. Drive ends in one minute unless you keep driving.';
}

function observeParkedEnd(state,fix,now) {
  const speed=Math.max(Number.isFinite(fix.speed)?fix.speed*3.6:-Infinity,
    state.visualSpeedKmh ?? state.speedKmh ?? -Infinity);
  if (!state.acceptedFix || state.gpsStatus!=='fresh' || !(fix.accuracy>0 && fix.accuracy<=20) ||
      now-fix.timestamp>=GPS_PAUSE_MS || !Number.isFinite(fix.latitude) || !Number.isFinite(fix.longitude)) {
    arrivalEvidence.interrupt();
    parkedEnd.interrupt();
    showParkedNotice();
    return;
  }
  const road=state.visualRoad ?? state.road;
  const parkable=road?.kind==='local' && state.road?.kind==='local' &&
    state.roadMatchStatus==='identified' && !state.candidateRoad && !state.inTunnel &&
    !tracker.routeById.get(road.id)?.tunnel && !tracker.routeById.get(state.road.id)?.tunnel;
  const evidence={...fix,at:fix.timestamp,speed,recordable:recentErp.destinationsEnabled()};
  arrivalEvidence.observe(evidence,parkable);
  if (!$('autoEndToggle').checked) return;
  if (fix.accuracy>15 || !Number.isFinite(speed)) {
    parkedEnd.interrupt();
    showParkedNotice();
    return;
  }
  const automatic=parkedEnd.observe(evidence,parkable,parkedWarningAccessible());
  if (automatic && canConfirmParked()) endParkedDrive('automatic');
  else showParkedNotice();
}

function canConfirmParked() {
  const speed=recentSpeed();
  return mode==='live' && parkedWarningAccessible() && $('autoEndToggle').checked &&
    Date.now()-parkedEnd.lastAt<GPS_PAUSE_MS && Number.isFinite(speed) && speed<=1;
}

function initParkedEnd() {
  const toggle=$('autoEndToggle');
  try {toggle.checked=localStorage.getItem(autoEndPreference)!=='false';} catch {}
  toggle.addEventListener('change',()=>{
    saveDevicePreference(autoEndPreference,String(toggle.checked));
    parkedEnd.reset();
    showParkedNotice();
  });
  $('parkedEndKeep').addEventListener('click',()=>{
    parkedEnd.cancel();
    showParkedNotice();
    document.querySelector('.destination[aria-current=page]')?.focus();
  });
  $('parkedEndNow').addEventListener('click',()=>{
    if (mode==='live' && parkedWarningAccessible() && toggle.checked && parkedEnd.tick(Date.now()))
      endParkedDrive('confirmed');
    else showParkedNotice();
  });
  document.addEventListener('focusin',event=>{
    if (event.target.closest('dialog[open]')) showParkedNotice();
  });
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) {parkedEnd.interrupt();arrivalEvidence.interrupt();}
    else reconcileDriveGap();
    showParkedNotice();
  });
}

function clearSession() { speedWarningState.reset();
  priorDriveActivity=[];parkedEnd.reset();arrivalEvidence.reset();activeDriveStartedAt=driveSessionStartedAt=lastReliableVisibleAt=null;waitingAfterGap=false;showParkedNotice();
  stopGpsWatch();
  gpsBlocked=gpsFixSeen=false;
  $('gpsRecovery').hidden=true;
  refreshSessionAction();
  freshMotionAt=null;
  recentErp?.end();
  clearTimeout(displayTimer);
  displayTimer = null;
  displayFix = null;
  displayPaused = lastFixWeak = false; recordDiagnostic('session',{action:'reset',mode});clearInterval(staleTimer);clearInterval(demoTimer);staleTimer=demoTimer=null; lastFixTime=0;lastDelta=null;lastKnownEntryTime=null;lastRenderedFix=null; tracker?.reset(); demoPaused=false; ui.demoPlayButton.textContent='Pause demo'; }
function resetDashboard() { ui.exitsCard.hidden=!ui.showExitsToggle.checked; ui.signalText.closest('.session-strip').classList.remove('pace-road-merged'); erpConfirmedMainline=null; erpGpsRecovery=null; lastConfirmedErp=null; conditionalErp=null; familiar=null; familiarStartChecked=false; $('familiarDrive').hidden=true; erpProjectionActive=false; erpSpeed=null; erpBranchDisplay=null; erpClosureDisplay=null; erpCountdowns.clear(); ui.erpStrip.hidden=true; ui.erpStrip.classList.remove('is-branch-reserved'); ui.erpBranches.hidden=true; ui.trackingDiagnostics.textContent='Waiting for a reliable road match.';ui.completedSummary.hidden=true;ui.roadRef.parentElement.classList.remove('transition-heading');ui.roadHeadingLabel.textContent='CURRENT ROAD';ui.roadRef.textContent='—';ui.roadDirection.textContent='Locating road';ui.speedValue.textContent='—';ui.speedStatus.textContent='—';ui.speedTrackFill.style.transition='none';ui.speedTrackFill.style.width='0%';ui.limitHeading.textContent='CURRENT LIMIT';ui.limitValue.textContent='UNKNOWN';ui.limitContext.textContent='MAP DATA UNAVAILABLE';ui.deltaValue.textContent='—';ui.deltaLabel.textContent='REFERENCE INACTIVE';ui.speedWarning.classList.remove('is-visible');ui.speedWarning.setAttribute('aria-hidden','true');readingTone(ui.speedValue,'neutral');readingTone(ui.deltaValue,'neutral');ui.deltaDescription.textContent='Waiting for a known road limit';ui.exitsTitle.textContent='Next exits';ui.exitList.innerHTML='<li class="empty-exits">Upcoming exits will appear when the road is identified.</li>';ui.elapsedValue.textContent='00:00';ui.accuracyValue.textContent='—';ui.updatedValue.textContent='—';ui.completedSummary.hidden=true;ui.completedSummaryText.textContent='';ui.roadNote.textContent='Road and speed data may be incomplete. Follow signs and road conditions.'; }
function refreshHeldAge(state){
  if(displayPaused || state?.previousDelta)return;
  if(!['held','recovering','unresolved'].includes(state?.deltaStatus)||!Number.isFinite(state?.lastValidDeltaSeconds))return;
  const seconds=Number.isFinite(state.lastValidDeltaAt)?Math.max(0,Math.floor((Date.now()-state.lastValidDeltaAt)/1000)):null;
  const age=seconds===null?'':` · ${seconds}s ago`;
  const restored=state.gpsStatus==='fresh'||state.gpsStatus==='weak';
  ui.deltaLabel.textContent=restored?'LAST KNOWN · CHECKING ROAD':`LAST KNOWN${age}`;
  ui.deltaDescription.textContent=restored?`Checking road · last known${age}`:`GPS unavailable · last known delta${age}`;
}

function formatCompletedSession(session){
  if(session.finalTimingStatus==='incomplete')return `Earlier journey from ${Number.isFinite(session.entryTime)?new Date(session.entryTime).toLocaleTimeString('en-SG',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}):'an unconfirmed entrance'} is incomplete. ${Number.isFinite(session.lastValidDeltaSeconds)?`${formatDelta(session.lastValidDeltaSeconds)} seconds last known; this is not a final journey delta.`:'No verified journey delta was available.'} ${session.reasonCode==='new-proven-entry'?'Journey separation reason':'Recovery reason'}: ${session.reasonCode||'route unresolved'}.`;
  const elapsed=Number.isFinite(session.elapsedSeconds)?fmtTime(session.elapsedSeconds):'—';
  const final=Number.isFinite(session.finalDeltaSeconds)?`${fmtSigned(session.finalDeltaSeconds)} seconds final estimated pace`:
    Number.isFinite(session.lastValidDeltaSeconds)?`${fmtSigned(session.lastValidDeltaSeconds)} seconds last known`:'pace unavailable';
  const boundary=session.finalTimingStatus==='estimated-boundary'&&Number.isFinite(session.exitTime)?
    ` Mapped exit crossing estimated at ${new Date(session.exitTime).toLocaleTimeString('en-SG',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})}; not an official enforcement boundary.`:
    ' Exit crossing time unavailable; session timing is incomplete.';
  const assumed=session.cumulativeReferenceAssumed?' Some reference sections used an assumed 50 km/h limit.':'';
  return `Session ${session.sessionId||'completed'} · ${elapsed} since estimated entry · ${final}.${boundary}${assumed}`;
}
function rampLabel(transition){
  if(!transition)return null;
  const from=transition.originRef||transition.fromRef;
  const to=transition.destinationRef||transition.toRef;
  const pending=transition.confidence!=='confirmed';
  if(transition.classification==='joining')return `Joining ${to||'expressway'}`;
  if(transition.classification==='leaving')return `${pending?'Possible exit from':'Leaving'} ${from||'expressway'}`;
  if(transition.classification==='transfer'){
    if(from&&to&&from===to)return `${from} connector`;
    return `Transferring to ${to||'expressway'}`;
  }
  return 'Ramp detected';
}
function statusCopy(state,road){
  const gps=state?.gpsStatus||(state?.status==='stale'?'unavailable':state?.confidence==='low'?'weak':'fresh');
  const match=state?.roadMatchStatus||(state?.candidateRoad?'checking':road?'identified':'unresolved');
  const timing=state?.timingStatus||state?.deltaStatus;
  const context=road?.ref||state?.routeContext?.ref||state?.routeContext?.name||road?.name||'Road';
  const main=gps==='unavailable'?'GPS unavailable':gps==='weak'?'GPS weak':timing==='recovering'?'Recovering pace':match==='checking'?'Checking road':match==='unresolved'?'Identifying road':'Road identified';
  const contextText=gps==='unavailable'?`${context} · last known road`:match==='checking'?`${context} · checking position`:match==='unresolved'?'Waiting for a reliable road match':`${context} · location live`;
  const support=timing==='held'?`${contextText} · pace held`:timing==='recovering'?`${contextText} · timing being checked`:contextText;
  return {main,support,contextText,gps,match,timing};
}
const erpTime = new Intl.DateTimeFormat('en-SG', { timeZone:'Asia/Singapore', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
const erpDollars = cents => cents === 0 ? 'Free' : '$' + (cents / 100).toFixed(2);
function initForecastSettings() {
  const toggles = [[ui.showErpToggle,'delta-show-erp'],[ui.showExitsToggle,'delta-show-exits']];
  try {
    for (const [input,key] of toggles) input.checked = localStorage.getItem(key) !== 'off';
    const vehicle = localStorage.getItem('delta-erp-vehicle');
    if (Object.hasOwn(VEHICLE_CLASSES,vehicle)) ui.erpVehicle.value=vehicle;
  } catch {}
  const update = () => {
    if (mode!=='ready') render(tracker?.state,lastRenderedFix);
    else ui.exitsCard.hidden=!ui.showExitsToggle.checked;
  };
  for (const [input,key] of toggles) input.addEventListener('change', () => {
    saveDevicePreference(key,input.checked?'on':'off');
    update();
  });
  ui.erpVehicle.addEventListener('change', () => {
    saveDevicePreference('delta-erp-vehicle',ui.erpVehicle.value);
    erpLookup?.refreshRecent();
    update();
  });
  update();
}
let erpConfirmedMainline = null;
let erpGpsRecovery = null;
let lastConfirmedErp = null;
let conditionalErp = null;
let erpProjectionActive = false;
let erpSpeed = null;
let erpBranchDisplay = null;
let erpClosureDisplay = null;
const erpCountdowns = new Map();
const ERP_OPTION_HOLD_MS = 5000;
const ERP_CLOSURE_HOLD_MS = 15000;
let familiar=null, familiarStartChecked=false;

function renderFamiliar(state,fix,newFix,ready,profiles,revision,vehicle) {
  const panel=$('familiarDrive');
  if (!ready || !profiles?.length) {
    familiar=null;panel.hidden=true;
    return null;
  }
  const road=state?.visualRoad ?? state?.road;
  const stationary=newFix && Number.isFinite(fix.speed) && fix.speed*3.6<=1 &&
    (state.visualSpeedKmh ?? state.speedKmh)<=1 && !state.inTunnel &&
    road?.kind!=='expressway' && road?.kind!=='ramp' &&
    (!state.candidateRoad || state.candidateRoad.kind==='local');
  if (familiar && (familiar.revision!==revision || familiar.profiles!==profiles || familiar.vehicle!==vehicle)) familiar=null;
  if (!familiarStartChecked && newFix && (stationary || fix.speed*3.6>1 || road?.kind==='expressway' || road?.kind==='ramp')) {
    familiarStartChecked=true;
    if (stationary) {
      const evidence=recentErp.forecastEvidence(fix.timestamp);
      const options=familiarJourneys({snapshot:ERP_SNAPSHOT,tracker,profiles,evidence,settings:recentErp.settings(),fix,vehicle});
      if (options.length) {
        familiar={options,selected:0,revision,profiles,vehicle,point:[fix.latitude,fix.longitude],start:null,paused:false};
        const choice=$('familiarDriveChoice');
        choice.replaceChildren(...options.map(({journey,route},index)=>new Option(
          journey.name+(route.routeName==='Primary route'?'':' · '+route.routeName),index)));
        choice.hidden=options.length<2;
      }
    }
  }
  if (familiar && newFix) {
    const speed=Math.max(fix.speed*3.6 || 0,state.visualSpeedKmh ?? state.speedKmh ?? 0);
    const progress=speed>1 ? recentErp.activeRouteEvidence(fix.timestamp) : null;
    const approachKnown=progress?.pendingEntrance || progress?.routeEvidence.entrance || progress?.routeEvidence.conflict;
    if (road?.kind==='expressway' || road?.kind==='ramp' || state.inTunnel || approachKnown ||
        distanceM(familiar.point,[fix.latitude,fix.longitude])>1000) familiar=null;
    else if (speed>1) familiar.start ??= fix.timestamp;
  }
  panel.hidden=true;
  if (!familiar) return null;
  if (displayPaused) {
    familiar.paused=true;
    familiar.recovery=0;
  } else if (familiar.paused && newFix) {
    familiar.recovery=fix.accuracy<=18 && !state.candidateRoad ? familiar.recovery+1 : 0;
    if (familiar.recovery>=2) familiar.paused=false;
  }
  const selected=familiar.options[familiar.selected];
  const confident=familiar.options.length===1 || familiar.options[0].score>familiar.options[1].score*1.15;
  const conflictingFirst=familiar.options.some(option=>option.route.gantries[0]!==selected.route.gantries[0]);
  const now=Date.now();
  if (!familiar.paused) {
    const start=familiar.start ?? now;
    const key=[familiar.selected,Math.floor(start/60000),familiar.start!=null].join(':');
    if (key!==familiar.key) {
      const evidence=recentErp.forecastEvidence(now);
      familiar.result=familiarQuote({snapshot:ERP_SNAPSHOT,tracker,candidate:selected,profiles,evidence,start,now,vehicle});
      familiar.comparedAt=start;
      familiar.key=key;
    }
  }
  const result=familiar.result;
  if (!result) return null;
  if (familiar.start!=null || familiar.paused) {
    const quote=result.quote;
    if (now>=quote.arrivalWindow.latest) {familiar=null;return null;}
    if (!familiar.explicit && !confident && conflictingFirst) return null;
    if (quote.price?.max===0 && !(quote.nextChange?.before===0 && quote.nextChange.after>0)) return null;
    return quote;
  }
  if (!isStationary() || document.hidden) return null;
  const {quote,total,cheaper,arrival:journeySeconds}=result;
  const current=rateAt(ERP_SNAPSHOT,quote.gantry.rateKey,vehicle,now);
  const price=cents=>cents==null?'Rate not verified':cents===0?'Free':erpDollars(cents);
  const arrival=quote.price ? quote.price.min===quote.price.max ? price(quote.price.min) :
    price(quote.price.min)+'–'+price(quote.price.max) : 'Rate not verified';
  $('familiarDriveTitle').textContent=(familiar.explicit?'Selected journey':confident?'Likely journey':'Possible journey')+
    ' · '+selected.journey.name+
    (selected.route.routeName==='Primary route'?'':' · '+selected.route.routeName);
  const place=recentErp.settings().zones.find(zone=>zone.id===selected.area.zoneId)?.name;
  $('familiarDriveOrigin').textContent=place?'From '+place:'Familiar starting area';
  $('familiarDrivePrice').textContent=quote.gantry.location+' · Crossing in ~'+Math.ceil(quote.etaSeconds/60)+
    ' min · '+erpTime.format(quote.observedAt+quote.etaSeconds*1000)+' SGT · Now '+price(current)+' · At crossing '+arrival;
  $('familiarDriveTotal').textContent=(total==null?'Journey total unverified':'Estimated journey ERP '+price(total))+
    (cheaper?' · '+price(cheaper.price.estimate)+' leaving at '+erpTime.format(cheaper.time)+' SGT':'')+
    (journeySeconds!=null?' · Typical arrival '+erpTime.format(familiar.comparedAt+journeySeconds*1000)+' SGT':'');
  panel.hidden=false;
  return null;
}

function directedRoadKey(road) {
  return tracker?.byId.get(road?.id)?.chainId ?? road?.id;
}
function branchIdentity(options) {
  return options.map(option=>option.gantry.id+':'+option.branchDestination+':'+option.branchPath).sort().join('|');
}

function stabilizeErpBranches(options,{key,vehicle,at,fix,fresh,ambiguous,observed,sourceFix,enabled}) {
  if (!fresh) {
    const previous=erpBranchDisplay;
    erpBranchDisplay=enabled && previous ? {...previous,options:[],pending:null,checking:true} : null;
    return [];
  }
  if (erpBranchDisplay?.vehicle!==vehicle) erpBranchDisplay=null;
  const previous=erpBranchDisplay;
  if (ambiguous) {
    if (!previous || (key && previous.key!==key)) { erpBranchDisplay=null; return []; }
    previous.pending=null;
    previous.checking=true;
    const elapsed=at-previous.at;
    return elapsed<ERP_OPTION_HOLD_MS ? previous.options.filter(option=>
      // Do not hold a turn that could already have been passed.
      option.approachM>fix.accuracy+elapsed/1000*Math.max(previous.speedMps,fix.speed||0)
    ).map(option=>({...option,checking:true})) : [];
  }

  const identity=branchIdentity(options);
  if (!previous || (!previous.checking && previous.key===key && previous.identity===identity)) {
    if (observed || !previous) erpBranchDisplay={options,key,identity,vehicle,at:fix.timestamp,speedMps:fix.speed||0};
    return options;
  }
  if (!options.length) {
    previous.options=[];
    previous.identity='';
    previous.pending=null;
    previous.key=key;
    previous.checking=false;
    return [];
  }
  const pending=previous.pending;
  if (observed && fix.accuracy<=18) {
    if (pending?.key===key && pending.identity===identity && fix.timestamp>pending.time) {
      erpBranchDisplay={options,key,identity,vehicle,at:fix.timestamp,speedMps:fix.speed||0};
      return options;
    }
    previous.pending={key,identity,time:fix.timestamp};
  } else if (sourceFix && fix?.accuracy>18) previous.pending=null;
  previous.checking=true;
  return [];
}

function displayedErpSeconds(quote,key,vehicle) {
  if (mode!=='live') return quote.etaSeconds;
  const id=vehicle+':'+key+':'+quote.gantry.id+':'+(quote.history?.source || '');
  const reading=displayErpCountdown(erpCountdowns.get(id),quote,quote.observedAt);
  erpCountdowns.set(id,reading);
  return reading.seconds;
}

function renderErpBranches(branches, pace, reserveSpace) {
  const reservedHeight = reserveSpace && !ui.erpStrip.hidden &&
    (!ui.erpBranches.hidden || ui.erpStrip.classList.contains('is-branch-reserved')) ?
    ui.erpStrip.getBoundingClientRect().height : 0;
  ui.erpStrip.classList.toggle('is-branch-reserved',!!reservedHeight);
  ui.erpStrip.style.setProperty('--erp-reserved-size',reservedHeight ? reservedHeight+'px' : '');
  ui.erpBranches.hidden = !branches.length;
  ui.erpBranches.replaceChildren(...branches.map(branch=>{
    const option=document.createElement('div');
    option.className='erp-branch';
    option.dataset.erpTone=branch.checking || !branch.price ? 'unknown' : branch.nextChange ? 'change' : 'priced';
    const label=document.createElement('strong');
    label.className='erp-branch-label';
    label.textContent='If taking '+branch.branchDestination;
    label.title=label.textContent+' · '+branch.gantry.location;

    const metrics=document.createElement('div');
    metrics.className='erp-branch-metrics';
    if (branch.checking) {
      metrics.textContent='Checking route';
      option.append(label,metrics);
      return option;
    }
    const price=document.createElement('strong');
    price.className=branch.price ? 'erp-price' : '';
    const dollars=cents=>cents===0?'Free':erpDollars(cents);
    const rate=branch.price;
    price.textContent=!rate ? 'Rate not verified' : rate.min===rate.max ?
      dollars(rate.min) : dollars(rate.min)+'–'+dollars(rate.max);
    const eta=document.createElement('strong');
    eta.className='erp-countdown';
    const seconds=displayedErpSeconds(branch,branch.branchDestination+':'+branch.branchPath,ui.erpVehicle.value);
    const latestEta = branch.latestEtaSeconds ?? seconds;
    const exact = pace || branch.close;
    const first = Math.ceil(exact ? seconds : seconds/60);
    const last = Math.ceil(exact ? latestEta : latestEta/60);
    eta.textContent=exact ? formatJourneyDuration(first)+(first!==last?'–'+formatJourneyDuration(last):'') :
      '~'+first+(first!==last?'–'+last:'')+' min';
    const crossing=document.createElement('span');
    crossing.append('Crossing in ',eta);
    metrics.append(price,crossing);

    const timing=document.createElement('span');
    timing.className='erp-branch-time';
    const change=branch.nextChange;
    const firstClock=erpTime.format(branch.observedAt+branch.etaSeconds*1000);
    const lastClock=erpTime.format(branch.observedAt+latestEta*1000);
    timing.textContent=change ? 'Rate changes '+erpTime.format(change.time)+' SGT' :
      'Est. '+firstClock+(firstClock!==lastClock?'–'+lastClock:'')+' SGT';
    if (rate && erpNeedsReview(ERP_SNAPSHOT,branch.arrivalWindow.latest))
      timing.append(' · '+ERP_REVIEW_MESSAGE);
    option.append(label,metrics,timing);
    return option;
  }));
}

function renderErp(state,fix,newDisplayFix,sourceFix) {
  const enabled = mode==='demo' || mode==='live' && LIVE_ERP_ENABLED && ERP_SNAPSHOT.reviewStatus==='approved';
  const show = enabled && ui.showErpToggle.checked;
  const pace = dashboardView==='pace';
  const vehicle = ui.erpVehicle.value;
  const road = state?.visualRoad || state?.road;
  const matched = state?.road;
  const chain = directedRoadKey(road);
  const sameMainline = road?.kind==='expressway' && matched?.kind==='expressway' &&
    chain === directedRoadKey(matched);
  const confirmed = sameMainline && state.status === 'tracking' && !state.provisional;
  const fresh = state?.acceptedFix && state.gpsStatus === 'fresh' && !displayPaused;
  const matchedMainline = fresh && confirmed && state.confidence === 'high' && !state.candidateRoad;
  const freshMainline = matchedMainline && !state.inTunnel;
  const speed = state?.visualSpeedKmh ?? state?.speedKmh;
  const tooSlow = fresh && Number.isFinite(speed) && speed < 10;
  const confirmedRamp = fresh && road?.kind === 'ramp' && tracker.lastRampFix?.time === fix?.timestamp &&
    tracker.rampTransition?.confidence === 'confirmed' && !state.candidateRoad;
  const completed = lastConfirmedErp && state?.completedSession &&
    state.completedSession !== lastConfirmedErp.completedSession;
  const newEntry = lastConfirmedErp?.sessionId != null &&
    state?.incompleteJourney?.sessionId === lastConfirmedErp.sessionId &&
    state.incompleteJourney.reasonCode === 'new-proven-entry';
  const sameApproach = lastConfirmedErp && (lastConfirmedErp.pathIds.includes(road?.id) ||
    (matchedMainline && lastConfirmedErp.chain === chain) ||
    (confirmedRamp && lastConfirmedErp.quote.joining?.includes(road.id) &&
      tracker.rampTransition.classification === 'joining' &&
      tracker.rampTransition.toRoadId === lastConfirmedErp.quote.path[0].road.id));
  const divergent = lastConfirmedErp && newDisplayFix && (
    (matchedMainline || confirmedRamp) && !sameApproach ||
    road?.kind === 'local' && state.status === 'local' && !state.candidateRoad &&
      !state.recovery && state.roadMatchStatus === 'identified');
  if (completed || newEntry || divergent) {
    lastConfirmedErp = null;
    erpGpsRecovery = null;
  }

  if (fresh && road && (!sameMainline || erpConfirmedMainline?.chain !== chain)) erpConfirmedMainline = null;
  if (confirmed && (!displayPaused || ERP_SNAPSHOT.gantries.some(gantry =>
    !gantry.ramp && directedRoadKey({id:gantry.roadId}) === chain)))
    erpConfirmedMainline ??= {chain, eligible:false};
  if (!freshMainline) erpSpeed = null;
  else if (newDisplayFix && Number.isFinite(state.speedKmh)) {
    const elapsed = erpSpeed && erpSpeed.chain === chain ? fix.timestamp - erpSpeed.time : Infinity;
    const weight = 1 - Math.exp(-elapsed / 3000);
    const previous = erpSpeed?.kmh ?? state.speedKmh;
    erpSpeed = {kmh:previous + weight * (state.speedKmh - previous), time:fix.timestamp, chain};
  }
  const eligible = freshMainline && Number.isFinite(state.speedKmh) && state.speedKmh >= 10;
  if (eligible) erpConfirmedMainline.eligible = true;

  if (mode === 'live' && lastConfirmedErp && (displayPaused || !freshMainline && !confirmedRamp))
    erpGpsRecovery = {streak:0};
  if (erpGpsRecovery && sourceFix) {
    const precise = sameApproach && newDisplayFix && (freshMainline || confirmedRamp) && fix.accuracy <= 18;
    erpGpsRecovery.streak = precise ? erpGpsRecovery.streak + 1 : 0;
    if (erpGpsRecovery.streak >= 2) erpGpsRecovery = null;
  }
  const recovering = !!erpGpsRecovery;
  const waiting = erpConfirmedMainline && !erpConfirmedMainline.eligible;
  const checking = displayPaused || recovering || !freshMainline;
  let crossing = false;
  let freeExhaustion = false, noGantry = false, closure = null;
  const profiles=mode==='live' ? erpLookup?.journeyProfiles() : null;
  const historyRevision=recentErp?.forecastRevision();
  const familiarApproach=renderFamiliar(state,fix,newDisplayFix,show && mode==='live',profiles,historyRevision,vehicle);
  const historyCurrent=reading=>reading?.historyRevision===historyRevision && reading?.profiles===profiles &&
    reading?.historyVehicle===vehicle;
  if (conditionalErp && !historyCurrent(conditionalErp)) conditionalErp=null;
  if (conditionalErp && displayPaused) conditionalErp.recovery=0;
  if (conditionalErp?.recovery!=null && sourceFix && !displayPaused) {
    const sameRoute = !freshMainline && !confirmedRamp || conditionalErp.approachIds.includes(road?.id) ||
      confirmedRamp && conditionalErp.approachIds.includes(tracker.rampTransition.toRoadId);
    if (newDisplayFix && !sameRoute) conditionalErp=null;
    else {
      const precise=newDisplayFix && !state?.candidateRoad && fix.accuracy<=18;
      conditionalErp.recovery=precise ? conditionalErp.recovery+1 : 0;
      if (conditionalErp.recovery>=2) conditionalErp.recovery=null;
    }
  }
  const recoveringDeparture=conditionalErp?.recovery!=null;
  if (lastConfirmedErp?.quote.history && !historyCurrent(lastConfirmedErp))
    lastConfirmedErp.quote=lastConfirmedErp.baseline;
  const canForecast = enabled && fresh && !tooSlow && fix && tracker && !recovering && !recoveringDeparture && (freshMainline || confirmedRamp);
  const baseline = canForecast ? forecastErp({snapshot:ERP_SNAPSHOT, tracker, state, accuracyM:fix.accuracy, now:fix.timestamp,
    speedKmh:state.speedKmh, smoothedSpeedKmh:erpSpeed?.kmh, vehicle,
    onUncertainCrossing:() => { crossing = sameMainline; },
    onFreeExhaustion:reason => { freeExhaustion = sameMainline; closure = reason; },
    onNoGantry:() => { noGantry = sameMainline; }}) : null;
  const historicalRequest=mode==='live' && enabled && profiles?.length && newDisplayFix ? {
    snapshot:ERP_SNAPSHOT, tracker, journeys:profiles, evidence:recentErp.forecastEvidence(fix.timestamp),
    now:fix.timestamp, vehicle, speedKmh:state.speedKmh
  } : null;
  const sameSource=baseline && lastConfirmedErp?.quote.history &&
    lastConfirmedErp.baseline.observedAt===baseline.observedAt && lastConfirmedErp.baseline.gantry.id===baseline.gantry.id &&
    historyCurrent(lastConfirmedErp);
  const forecast=historicalRequest && baseline ? historicalErp({...historicalRequest,quote:baseline}) :
    sameSource ? lastConfirmedErp.quote : baseline;
  if (newDisplayFix) {
    if (speed<=3 || crossing || divergent || historicalRequest?.evidence?.active.routeEvidence.conflict)
      conditionalErp=null;
    else if (!recoveringDeparture) {
      if (!fresh || state?.candidateRoad || freshMainline || confirmedRamp || forecast) conditionalErp=null;
      else if (historicalRequest && state?.status==='local' && road?.kind==='local') {
        const quote=historicalErp({...historicalRequest,quote:null,preEntry:true});
        conditionalErp=quote ? {quote,historyRevision,profiles,historyVehicle:vehicle,
          approachIds:quote.approachIds ?? quote.path.map(({road})=>road.id)} : null;
      }
    }
  }
  let passed = false;
  if (freshMainline && newDisplayFix && !recovering && lastConfirmedErp) {
    const { gantry, path } = lastConfirmedErp.quote;
    if (matched.id === gantry.roadId) passed = state.alongM - fix.accuracy > gantry.atM;
    else if (sameApproach && !lastConfirmedErp.pathIds.includes(matched.id)) {
      const route = tracker.forwardPath(path.at(-1).road, tracker.byId.get(matched.id));
      passed = !!route?.every(segment => segment.ref === lastConfirmedErp.quote.ref && tracker.isMainline(segment)) &&
        tracker.pathTravel(route, gantry.atM, state.alongM) > fix.accuracy;
    }
  }
  if (crossing || freeExhaustion || passed || forecast?.gantry.ramp) lastConfirmedErp = null;
  if (tooSlow && lastConfirmedErp) lastConfirmedErp.usable=false;
  if (mode === 'live' && newDisplayFix && forecast && !forecast.gantry.ramp) {
    lastConfirmedErp = {
      quote:forecast, baseline, historyRevision, profiles, historyVehicle:vehicle,
      sessionId:state.sessionId, completedSession:state.completedSession,
      chain:directedRoadKey(forecast.path.at(-1).road),
      pathIds:forecast.path.map(({road}) => road.id)
    };
  }
  const projected = lastConfirmedErp && lastConfirmedErp.usable!==false && !forecast && !tooSlow;
  const beforeEntrance=!forecast && !projected && !crossing && !freeExhaustion &&
    (conditionalErp || familiarApproach && {quote:familiarApproach});
  const presentationAt=Date.now();
  const quote = show && (projected || beforeEntrance ?
    projectErp(ERP_SNAPSHOT,(projected ? lastConfirmedErp : beforeEntrance).quote,presentationAt,vehicle) : forecast);
  const ambiguousRoad = !!(fresh && fix?.accuracy<=20 && (state.status==='identifying' ||
    state.candidateRoad || state.roadMatchStatus==='checking'));
  const trustedApproach = show && mode==='live' && fresh && fix?.accuracy<=20 && !tooSlow &&
    (ambiguousRoad || !recovering);
  const rawBranches = trustedApproach && !ambiguousRoad ?
    forecastBranchErp({snapshot:ERP_SNAPSHOT,tracker,state,accuracyM:fix.accuracy,now:fix.timestamp,
      speedKmh:state.speedKmh,vehicle,primaryQuote:quote}) : [];
  const branches = stabilizeErpBranches(rawBranches,{key:chain,vehicle,at:presentationAt,fix,
    fresh:trustedApproach,ambiguous:ambiguousRoad,observed:newDisplayFix,sourceFix,enabled:show && mode==='live'});
  if (show && freeExhaustion && closure) {
    erpClosureDisplay={...closure,chain,vehicle,at:fix.timestamp};
  } else if (!show || !ambiguousRoad || erpClosureDisplay?.chain!==chain || erpClosureDisplay?.vehicle!==vehicle) {
    erpClosureDisplay=null;
  }
  const heldClosure = ambiguousRoad && erpClosureDisplay && presentationAt<erpClosureDisplay.until &&
    presentationAt-erpClosureDisplay.at<ERP_CLOSURE_HOLD_MS ? erpClosureDisplay : null;
  const freeStatus = freeExhaustion || !!heldClosure;
  const recoveringRoute = ambiguousRoad || !!(fresh && erpBranchDisplay?.checking);
  if (!fresh || recoveringRoute || !show) erpCountdowns.clear();
  else for (const [id,reading] of erpCountdowns) {
    if (fix.timestamp-reading.sourceTime>=2000) erpCountdowns.delete(id);
  }
  const keepPanel = show && (freeStatus || noGantry || erpConfirmedMainline && road?.kind==='expressway' &&
    (!branches.length || crossing || waiting) || ambiguousRoad && !branches.length && !ui.erpStrip.hidden);
  renderErpBranches(branches,pace,!!(quote || keepPanel || branches.length) && (displayPaused || recovering || recoveringRoute));
  erpProjectionActive = !!(projected || beforeEntrance || familiar || branches.length || heldClosure);
  ui.erpStrip.hidden = !quote && !keepPanel && !branches.length;
  ui.erpStrip.dataset.erpTone=quote ? !quote.price ? 'unknown' : quote.nextChange ? 'change' : 'priced' :
    freeStatus && !branches.length ? 'free' : branches.some(branch=>branch.nextChange && !branch.checking) ? 'change' :
      branches.some(branch=>branch.price && !branch.checking) ? 'priced' : 'unknown';
  ui.erpStrip.classList.toggle('is-projected', !!quote?.projected);
  ui.erpMetrics.textContent = '';
  ui.erpFarCutoff.textContent = '';
  ui.erpDetail.textContent = '';
  ui.erpDetail.hidden = true;
  if (!quote) {
    ui.erpLabel.textContent = keepPanel ? (tooSlow ? (speed<=1?'ERP estimate resumes when moving':'Too slow for an ERP estimate') :
      crossing || waiting ? 'Checking ERP ahead' :
      freeStatus ? (closure || heldClosure ? 'ERP not operating · '+(closure || heldClosure).reason :
        'No ERP charge ahead') :
      noGantry ? 'No mapped ERP gantry ahead' :
      ambiguousRoad ? 'Checking road · ERP estimate paused' :
      checking ? 'Checking GPS · estimate paused' : 'No ERP estimate available') : '';
    if (branches.length && (freeStatus || noGantry) && road?.ref)
      ui.erpLabel.textContent += ' · if you stay on '+road.ref;
    ui.erpLabel.title = ui.erpLabel.textContent;
    return;
  }
  const {price,nextChange,close,etaSeconds,exitFirst,guidance} = quote;
  const needsRateReview = (price || quote.scheduledCents!=null) && erpNeedsReview(ERP_SNAPSHOT,
    price ? quote.arrivalWindow.latest : presentationAt);
  const money = cents => !close && cents>0 && cents%100===0 ? '$'+cents/100 : erpDollars(cents);
  const centsLabel=cents=>cents===0?'Free':money(cents);
  const cost = price ? price.min===price.max ? centsLabel(price.min) :
    centsLabel(price.min)+'–'+centsLabel(price.max) : quote.scheduledCents != null ?
      (projected && !quote.history ? 'Now ' : 'Scheduled now ')+centsLabel(quote.scheduledCents) : 'Rate not verified';
  const seconds = displayedErpSeconds(quote,chain,vehicle);
  const countdown = pace || close || projected || beforeEntrance && (displayPaused || recoveringDeparture) ?
    formatJourneyDuration(Math.ceil(seconds)) : '~'+Math.ceil(seconds/60)+' min';
  const time = nextChange ? erpTime.format(nextChange.time) : '';
  const skipped = price ? quote.skippedGantries.length : 0;
  const name = quote.gantry.location || quote.ref+' ERP ahead';
  const conditional = quote.joining || exitFirst;
  ui.erpLabel.textContent = beforeEntrance ? name+' · if joining '+quote.ref : projected || quote.joining || pace ? name+(conditional && !projected ? ' · if you stay on '+quote.ref : '') :
    exitFirst?'If you stay on '+quote.ref:name;
  ui.erpLabel.title=ui.erpLabel.textContent;
  const ordered = pace && price?.changes.length===1 && nextChange;
  const priceText = ordered ? erpDollars(nextChange.before)+' → '+erpDollars(nextChange.after) : cost;
  const priceSpan = document.createElement('span');
  priceSpan.className = price ? 'erp-price' : '';
  priceSpan.textContent = priceText;
  const countdownSpan = document.createElement('span');
  countdownSpan.className = 'erp-countdown';
  countdownSpan.textContent = countdown;
  ui.erpMetrics.replaceChildren(priceSpan, ' · ', ...(etaSeconds>0 ?
    ['Crossing in ', countdownSpan] : ['ETA uncertain']));
  const beforeCutoff = price && nextChange && quote.arrivalWindow.latest < nextChange.time;
  const bufferMs = !projected && beforeCutoff && nextChange.after > nextChange.before ?
    nextChange.time - quote.arrivalWindow.latest : 0;
  const buffer = bufferMs > 0 ? (bufferMs < 1000 ? '<1 s' : formatJourneyDuration(Math.floor(bufferMs/1000))) : '';
  const upwardChange = price && nextChange && nextChange.after > nextChange.before;
  const lowerRate = nextChange && nextChange.after < nextChange.before;
  const upcomingDrop = beforeCutoff && lowerRate;
  const cutoffDetail = buffer ? `Est. ${buffer} to spare · rises ${time} SGT` :
    upcomingDrop ? `${erpDollars(nextChange.after)} from ${time} SGT` :
    upwardChange ? `Rises ${time} SGT` : '';
  if (!time && etaSeconds>0) ui.erpFarCutoff.textContent='Est. '+erpTime.format(
    (quote.projected ? presentationAt : quote.observedAt ?? presentationAt)+etaSeconds*1000)+' SGT';
  const details = [];
  const historySource=quote.history && 'History · '+quote.history.count+' drives'+(quote.history.scope==='broad' ?
    ' · broad timing reference' : quote.history.broader?' · broader days':'');
  if (projected || beforeEntrance) {
    ui.erpDetail.hidden = false;
    const detail = beforeEntrance ? [...(displayPaused || recoveringDeparture || familiar?.paused ? ['Projected · GPS paused'] : []),historySource] :
      [(ambiguousRoad ? 'Projected · checking road' : 'Projected · GPS paused') + (conditional ? ' · if you stay on '+quote.ref : '')];
    if (projected && historySource) detail.push(historySource);
    if (price && nextChange && nextChange.time>Date.now() && quote.arrivalWindow.earliest<nextChange.time) {
      const saving=quote.history?.confidence==='low' ? '' : ' · Save up to '+erpDollars(nextChange.before-nextChange.after);
      detail.push(lowerRate ? `${erpDollars(nextChange.after)} at ${time} SGT${saving}` :
        `Rises ${time} SGT`);
    } else if (!price && quote.scheduledCents!=null) detail.push(
      projected && !quote.history ? 'Current schedule' : 'Rate unavailable for your ETA');
    if (needsRateReview) detail.push(ERP_REVIEW_MESSAGE);
    ui.erpDetail.textContent = detail.filter(Boolean).join(' · ');
    ui.erpDetail.title=ui.erpDetail.textContent;
    return;
  }
  const peek = (cutoffDetail || pace && (ordered || guidance)) && quote.peek?.kind==='then' ? null : quote.peek;
  if (!pace && !quote.joining && !cutoffDetail && exitFirst && (!peek || peek.kind==='before') && (close || skipped)) details.push(name);
  if (quote.joining) details.push('Entry projection');
  if (historySource) details.push(historySource);
  if (lowerRate && quote.history?.confidence!=='low' && (upcomingDrop || price.min !== price.max || guidance?.kind==='slower'))
    details.push(erpDollars(nextChange.before-nextChange.after)+' potential savings');
  if (cutoffDetail) {
    details.push(upcomingDrop && guidance?.kind==='slower' ?
      cutoffDetail + ' · ≤'+guidance.average+' km/h avg' : cutoffDetail);
    if (pace && upcomingDrop && guidance?.kind==='slower' && guidance.lane)
      details.push('Consider a slower lane if safe and permitted.');
  } else if (pace && time) {
    const lowerLater = nextChange.after < nextChange.before;
    const cheaper=erpDollars(lowerLater?nextChange.after:nextChange.before);
    const band = ordered ? 'Before → from '+time+' SGT' : cheaper+(lowerLater?' from ':' before ')+time+' SGT';
    if (guidance?.kind==='slower') {
      details.push(band+' · ≤'+guidance.average+' km/h avg');
      if (guidance.lane) details.push('Consider a slower lane if safe and permitted.');
    } else details.push(band);
  }
  else if (guidance?.kind==='slower') details.push(erpDollars(nextChange.after)+' from '+time+' SGT · ≤'+guidance.average+' km/h avg');
  else if (time) details.push('At '+time+' SGT '+erpDollars(nextChange.before)+' → '+erpDollars(nextChange.after));
  if (peek?.kind==='before') details.push('Before that: '+peek.gantry.location+' · rate unverified');
  else if (peek?.kind==='then') {
    const second = peek.price;
    const amount = second.min===second.max?erpDollars(second.min):erpDollars(second.min)+'–'+erpDollars(second.max);
    const when = peek.gapSeconds<60?'<1 min later':'~'+Math.round(peek.gapSeconds/60)+' min later';
    details.push((peek.exitFirst&&!exitFirst?'Then, if you stay on '+quote.ref+': ':'Then: ')+
      peek.gantry.location+' · '+amount+' · '+when);
  } else if (skipped) details.push('Earlier rates unverified');
  if (close && !details.length) details.push(mode==='demo'?'Simulated · archived rate':'Current-speed estimate');
  if (needsRateReview) details.push(ERP_REVIEW_MESSAGE);
  ui.erpDetail.hidden = details.length===0;
  ui.erpDetail.textContent = details.join(' · ');
  ui.erpDetail.title=ui.erpDetail.textContent;

}

function render(state, fix, sourceFix = false) {
  if(fix)lastRenderedFix=fix;
  lastKnownEntryTime=state?.entryTime??null;const road=state?.visualRoad||state?.road||state?.routeContext;const timingRoad=state?.road;
  const sameCarriageway=road?.id===timingRoad?.id||
    (road?.kind==='expressway'&&timingRoad?.kind==='expressway'&&road.ref&&road.ref===timingRoad.ref&&
      road.direction&&road.direction===timingRoad.direction);
  const visualAway=!!state?.visualRoad&&(!road.isExpressway||!sameCarriageway);const connectedTransfer=state?.rampTransition?.classification==='transfer'&&state?.status==='tracking'&&Number.isFinite(state?.deltaSeconds);const freshCurrentDelta=state?.status==='tracking'&&Number.isFinite(state?.deltaSeconds)&&(!visualAway||connectedTransfer);const retained=freshCurrentDelta ? null : state?.previousDelta;const held=['held','recovering','unresolved'].includes(state?.timingStatus||state?.deltaStatus);const heldValue=held&&!visualAway&&Number.isFinite(state?.lastValidDeltaSeconds)&&!retained;
  const transitionText=state?.visualRoad?.kind==='ramp'?rampLabel(state?.rampTransition):null;ui.roadRef.textContent=transitionText||road?.ref||(road?.kind==='ramp'&&road?.name==='Unnamed road'?'Ramp':road?.name)||'Road unidentified';ui.roadRef.title=ui.roadRef.textContent;ui.roadRef.parentElement.classList.toggle('transition-heading',!!transitionText);
  ui.roadRef.parentElement.classList.toggle('local-road',!road?.isExpressway);
  const context=state?.routeContext;const displayRoad=road||context;const status=statusCopy(state,displayRoad);
  const now = mode === 'demo' ? demoClock : Date.now();
  const gpsSpeed = state?.visualSpeedKmh ?? state?.speedKmh;
  const reliable = sourceFix && state?.acceptedFix && status.gps === 'fresh' &&
    fix?.accuracy > 0 && fix.accuracy <= 20 && Number.isFinite(fix.timestamp);
  const sourceAge = now - fix?.timestamp;
  const newDisplayFix = reliable && Number.isFinite(gpsSpeed) &&
    sourceAge >= -GPS_CLOCK_TOLERANCE_MS && sourceAge < GPS_PAUSE_MS &&
    (!displayFix || fix.timestamp > displayFix.sourceTime);
  if (newDisplayFix) lastFixWeak = false;
  else if (sourceFix && (status.gps !== 'fresh' || fix?.accuracy > 20)) lastFixWeak = true;
  const roadKey = directedRoadKey(displayRoad);
  if (displayFix && (displayFix.sessionId !== state?.sessionId ||
      (displayFix.roadKey && roadKey && displayFix.roadKey !== roadKey))) displayFix = null;
  if (newDisplayFix) displayFix = { sourceTime:fix.timestamp,
    speed:gpsSpeed, delta:freshCurrentDelta && state?.sessionId ? state.deltaSeconds : null,
    roadKey, sessionId:state?.sessionId };
  const age = displayFix ? now-displayFix.sourceTime : Infinity;
  displayPaused = mode !== 'ready' && (lastFixWeak || status.gps !== 'fresh' || age >= GPS_PAUSE_MS);
  const heldFix = displayPaused && age < GPS_HOLD_MS ? displayFix : null;
  clearTimeout(displayTimer);
  if (mode === 'live' && age < GPS_HOLD_MS) {
    const nextAge = displayPaused ? GPS_HOLD_MS : GPS_PAUSE_MS;
    displayTimer = setTimeout(() => render(tracker.state,lastRenderedFix),nextAge-age);
  }
  if (age >= GPS_HOLD_MS) {
    displayFix = null;
  }
  if (displayPaused && status.gps !== 'unavailable') {
    status.gps = lastFixWeak && heldFix ? 'weak' : 'unavailable';
    status.main = status.gps === 'weak' ? 'GPS weak' : 'GPS unavailable';
    status.contextText = displayRoad ? (displayRoad.ref || displayRoad.name)+' · last known road' : 'Waiting for a reliable fix';
    status.support = status.contextText;
  }
  ui.roadHeadingLabel.textContent=displayPaused&&displayRoad?'LAST KNOWN ROAD':'CURRENT ROAD';const visualLocal=state?.visualRoad?.kind==='local';ui.roadDirection.textContent=!visualLocal&&state?.approachTime&&!state?.expresswayEntryTime&&!freshCurrentDelta?'Entrance approach recorded · awaiting confirmation':!visualLocal&&state?.provisional?'Provisional · awaiting confirmation':displayRoad ? [displayRoad.ref?displayRoad.name:null,displayRoad.travelDirection||displayRoad.direction,displayRoad.kind==='ramp'?(state?.rampTransition?.confidence==='provisional'?'Connection being checked':'Ramp'):null,displayPaused?(status.gps==='weak'?'Last known · GPS weak':'Last known · GPS unavailable'):status.match==='checking'?'Checking position':null].filter(Boolean).join(' · ') : (status.match==='unresolved'?'Road unconfirmed':'Locating road');
  ui.roadDirection.title=ui.roadDirection.textContent;const paceGpsPaused=dashboardView==='pace' && displayPaused;
  const currentSpeed=displayPaused ? null : gpsSpeed;
  const shownSpeed=heldFix?.speed ?? currentSpeed;
  ui.speedValue.textContent=Number.isFinite(shownSpeed)?Math.round(shownSpeed):'—';
  ui.speedValue.toggleAttribute('data-unavailable',!Number.isFinite(shownSpeed));
  ui.speedStatus.textContent=displayPaused ? (heldFix?'LAST KNOWN':'NO SIGNAL') :
    Number.isFinite(currentSpeed) && currentSpeed<=1 ? 'STOPPED' : '';
  ui.speedTrackFill.style.transition=Number.isFinite(currentSpeed)?'':'none';
  ui.speedTrackFill.style.width=Number.isFinite(currentSpeed)?`${Math.min(100,Math.max(0,currentSpeed/120*100))}%`:'0%';
  const delta=state?.deltaSeconds;
  const displayDelta=displayPaused ? heldFix?.delta :Number.isFinite(retained?.value)?retained.value:freshCurrentDelta?delta:heldValue?state.lastValidDeltaSeconds:null;
  ui.deltaValue.textContent=formatDelta(displayDelta);
  const presentation = displayPaused ? Number.isFinite(displayDelta) ? 'held' : 'hidden' : freshCurrentDelta ? 'live' : retained ? 'previous' : heldValue ? 'held' : 'hidden';
  const paceKey = [presentation, state?.reason, state?.sessionId].join(':');
  if (paceKey !== lastPacePresentation) {
    lastPacePresentation = paceKey;
    recordDiagnostic('session', { action:'pace-presentation', presentation, displayedDeltaSeconds: displayDelta,
      reason: state?.reason, ageMs: heldValue ? Math.max(0, Date.now()-state.lastValidDeltaAt) : null });
  }
  ui.deltaValue.style.setProperty('--delta-scale', String(Math.min(1,4/ui.deltaValue.textContent.length)));
  ui.deltaLabel.textContent=retained?`PREVIOUS ${retained.sourceRef||'ROAD'} DELTA`:heldValue?'LAST KNOWN':state?.provisional?'ENTRY RECORDED':freshCurrentDelta?`${delta<-.05?'AHEAD OF REFERENCE':delta>.05?'BEHIND REFERENCE':'AT REFERENCE'}${state.cumulativeReferenceAssumed?' · ASSUMED':''}`:'REFERENCE INACTIVE';
  ui.deltaLabel.title=state?.cumulativeReferenceAssumed?'Timing includes an assumed 50 km/h reference on a traveled section':'';
  const currentLimit=state?.visualLimitKmh??state?.limitKmh;
  const speedFresh=status.gps==='fresh'&&Number.isFinite(currentSpeed);
  const activeLimitSource = state?.visualLimitKmh != null ? state.visualLimitSource : state?.limitSource;
  const assumedLimit = state?.visualLimitKmh != null ? state.visualLimitAssumed : state?.limitAssumed;
  const inferredLimit = activeLimitSource === 'Inferred reference';
  const limitReliable=!state?.limitUncertain && !assumedLimit && !inferredLimit;
  const rawSpeedTone=speedTone(currentSpeed,currentLimit,speedFresh&&limitReliable);
  const speedColour=speedWarningState.update(rawSpeedTone,fix?.timestamp??Date.now(),currentLimit);
  const overspeed=['caution','danger'].includes(speedColour);
  readingTone(ui.speedValue,speedColour);readingTone(ui.speedWarning,speedColour);
  readingTone(ui.deltaValue,displayPaused?'neutral':deltaTone(displayDelta,speedColour,freshCurrentDelta&&!held&&!retained));
  ui.speedWarning.classList.toggle('is-visible',overspeed);ui.speedWarning.setAttribute('aria-hidden',String(!overspeed));

  const retainedLimit=state?.lastKnownLimitKmh ?? currentLimit;
  const lastKnownLimit=displayPaused&&Number.isFinite(retainedLimit);
  const displayedLimit=lastKnownLimit?retainedLimit:state?.visualRoad?currentLimit:held?(Number.isFinite(state?.lastKnownLimitKmh)?state.lastKnownLimitKmh:null):currentLimit;
  ui.limitHeading.textContent=(lastKnownLimit||held&&!state?.visualRoad)&&Number.isFinite(displayedLimit)?'LAST KNOWN LIMIT':'CURRENT LIMIT';
  ui.limitValue.textContent=Number.isFinite(displayedLimit)?`${Math.round(displayedLimit)} KM/H`:'UNKNOWN';
  ui.limitContext.textContent=Number.isFinite(displayedLimit)?`${(lastKnownLimit||held&&!state?.visualRoad)?'LAST KNOWN · ':''}${(lastKnownLimit?(state?.lastKnownLimitKmh != null ? state.lastKnownLimitAssumed : assumedLimit):state?.visualRoad?state.visualLimitAssumed:held?state.lastKnownLimitAssumed:state.limitAssumed)?'ASSUMED REFERENCE':inferredLimit?'INFERRED REFERENCE':'MAPPED LIMIT'}${!lastKnownLimit&&!held&&!state?.visualRoad&&state.limitUncertain?' · UNCERTAIN':''}`:'MAP DATA UNAVAILABLE';
  ui.speedWarning.textContent='ABOVE LIMIT · CHECK SIGNS';
  ui.deltaDescription.textContent=retained?'Paused · checking return to expressway':heldValue?'GPS unavailable · last valid pace held':freshCurrentDelta?`${delta<-.05?'Ahead of reference':delta>.05?'Behind reference':'At reference'}${state?.timingBasis==='since entrance approach'?' · estimated entry':''}${state.cumulativeReferenceAssumed?' · includes assumed limits':''}`:state?.approachTime&&!state?.expresswayEntryTime?'Entrance approach recorded — awaiting confirmation':state?.provisional?'Entry recorded — awaiting GPS':state?.reconstructionStatus==='pending'?'Checking route · pace paused':state?.reconstructionStatus==='unresolved'?'Full-session pace unavailable':state?.status==='local'||road?.kind==='ramp'?'Expressway only':'Identifying road';
  if(!retained)refreshHeldAge(state);
  ui.elapsedLabel.textContent=state?.timingBasis==='since entrance approach'?'Since approach':state?.timingBasis==='since mainline entry'?'Since mainline':'Elapsed drive';ui.elapsedValue.textContent=fmtTime(state?.elapsedClockSeconds??state?.elapsedSeconds);
  ui.accuracyValue.textContent=Number.isFinite(fix?.accuracy)?`±${Math.round(fix.accuracy)} m`:'—';
  ui.updatedValue.textContent=fix?.timestamp?new Date(fix.timestamp).toLocaleTimeString('en-SG',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}):'—';
  renderErp(state,fix,newDisplayFix,sourceFix);
  if (mode==='live') {
    if (newDisplayFix && isStationary()) {
      freshMotionAt=null;
    } else if (sourceFix && state?.acceptedFix && sourceAge >= -GPS_CLOCK_TOLERANCE_MS &&
        sourceAge < GPS_PAUSE_MS && (newDisplayFix && gpsSpeed > 1 || Number.isFinite(fix.speed) && fix.speed*3.6 > 1)) {
      freshMotionAt=fix.timestamp;
    }
  }
  const exits=(held || displayPaused ? state?.heldExits?.length ? state.heldExits : state?.exits ?? [] : state?.exits ?? []).slice(0,3);
  const exitsPaused=displayPaused || held;
  const lastKnownExits=exits.length>0 && exitsPaused;
  const exitProjections=!exitsPaused && exits.some(exit=>Number.isFinite(exit.projectedDeltaSeconds));
  ui.exitsCard.hidden=!ui.showExitsToggle.checked;
  ui.exitsTitle.textContent=lastKnownExits?'Last known exits':'Next exits';
  ui.exitForecastLabel.textContent=lastKnownExits?'LAST KNOWN MAINLINE':exitProjections?'CURRENT-SPEED PROJECTION':'EXPRESSWAY MAINLINE';
  ui.exitList.replaceChildren();
  if(!exits.length){const li=document.createElement('li');li.className='empty-exits';li.textContent=road?'Exits available on confirmed expressway mainlines.':'Upcoming exits will appear when the road is identified.';ui.exitList.append(li);}
  for(const exit of exits){const li=document.createElement('li');const name=document.createElement('span');name.className='exit-name';name.textContent=dashboardView!=='everyday'?(exit.name||exit.ref||'Exit ahead').replace(/^Unnamed exit$/i,'Exit ahead').replace(/;\s*/g,' / '):exit.name||exit.ref||'Exit';const dist=document.createElement('span');dist.className='exit-distance';dist.textContent=!paceGpsPaused&&Number.isFinite(exit.distanceM)?`${fmtDistance(exit.distanceM)}${held||displayPaused?' · stale':''}`:'—';const deltaEl=document.createElement('span');deltaEl.className='exit-delta';deltaEl.textContent=!exitsPaused&&Number.isFinite(exit.projectedDeltaSeconds)?`${formatDelta(exit.projectedDeltaSeconds)}s${dashboardView!=='everyday'?'':' proj.'}`:!exitsPaused&&exit.routeUncertain?'Route uncertain':'—';readingTone(deltaEl,displayPaused?'neutral':deltaTone(exit.projectedDeltaSeconds,speedColour,!held&&freshCurrentDelta));deltaEl.title=exit.referenceAssumed||exit.referenceInferred?'Projection uses estimated road references':'Projected delta if current GPS speed continues; reference follows mapped limits';li.append(name,dist,deltaEl);
    if(!exitsPaused&&Number.isFinite(exit.projectedDeltaSeconds)&&(exit.referenceAssumed||exit.referenceInferred||state?.cumulativeReferenceAssumed)){
      const source=document.createElement('small');
      source.className='exit-reference';
      source.textContent=exit.referenceAssumed||state?.cumulativeReferenceAssumed?'Assumed reference':'Inferred reference';
      const caption = document.createElement('span');
      caption.className = 'exit-caption';
      caption.textContent = name.textContent;
      name.classList.add('has-reference');
      name.replaceChildren(caption,source);
    }ui.exitList.append(li);}
  const priorJourney=state?.completedSession||state?.incompleteJourney;ui.completedSummary.hidden=!priorJourney;ui.completedSummaryText.textContent=priorJourney?formatCompletedSession(priorJourney):'';
  ui.roadNote.textContent=retained?`Current ${road?.kind==='ramp'?'ramp':'road'} shown · previous ${retained.sourceRef||'expressway'} pace paused while route recovery is checked.`:state?.provisional?'Provisional mainline detection · GPS confirmation pending.':state?.reconstructionStatus==='pending'?'Checking route through GPS gap · pace paused.':state?.reconstructionStatus==='unresolved'?'Route through GPS gap unresolved · full-session pace unavailable.':state?.reconstructionStatus==='reconstructed'?'Mapped route across GPS gap reconstructed · estimated pace.':state?.reason||(state?.status==='tracking'?state.fullSessionAvailable===false?'Session clock from first detection · pace segment since reacquisition.':state.entrySource==='mapped-ramp-boundary-estimate'?'Tracking since estimated mapped ramp entry. Follow current signs.':'Tracking since estimated first mainline fix. Follow current signs.':state?.candidateRoad?'Checking road change · timing paused.':state?.status==='stale'?'Location lost · last known road shown. Pace unavailable; session clock continues.':road?.kind==='ramp'?'Ramp detected · expressway timing inactive.':state?.status==='local'?'Local road · speed only. Expressway timing inactive.':'Identifying road · expressway timing inactive.');ui.trackingDiagnostics.textContent=state?.entryTime?`${state.provisional?'Provisional first mainline detection':state.entrySource==='gps-recovery'?'Reliable GPS recovery':state.entrySource==='mapped-ramp-boundary-estimate'?'Estimated mapped ramp entry':'Estimated first mainline detection'}: ${new Date(state.entryTime).toLocaleTimeString('en-SG',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})}. ${state.entrySource==='mapped-ramp-boundary-estimate'?'Source: mapped ramp boundary bracketed by GPS fixes; not an official enforcement boundary.':'Source: first reliable mainline fix, not a physical ramp crossing.'} ${state?.provisional?'No physical entrance boundary is proven. Elapsed clock is provisional from first credible fix; pace and exits remain unavailable until confirmation.':state?.reconstructionStatus==='pending'?'Reconstructing mapped route across a GPS gap; pace and exits withheld until confirmed.':state?.reconstructionStatus==='unresolved'?'Route across GPS gap unresolved; first entry clock retained but full-session pace unavailable.':state?.reconstructionStatus==='reconstructed'?'Unique mapped route across GPS gap reconstructed; full-session pace remains estimated.':state?.status==='stale'?'GPS signal lost; current speed and pace unavailable while the session clock continues.':state.fullSessionAvailable===false?'Full-session pace comparison unavailable after GPS gap; current pace is since reacquisition.':'Full-session pace comparison continues on a uniquely connected route.'} ${state.cumulativeReferenceAssumed?'Some traveled sections use an assumed 50 km/h timing reference.':''} ${state.entryUncertaintyMs?`Entry uncertainty about ${Math.round(state.entryUncertaintyMs/1000)} seconds.`:''}`:state?.candidateRoad?`Checking ${state.candidateRoad.name||'new road'}; time and exits paused until confirmed.`:state?.status==='stale'?'GPS signal lost. Last known road retained; speed and pace unavailable. Elapsed session time continues from first detection.':'Waiting for a reliable road match.';
  if(state?.rampTransition){const transition=state.rampTransition;const boundary=transition.boundary;const crossing=boundary?.timing==='estimated'&&Number.isFinite(boundary.estimatedTime)?`Mapped crossing estimated at ${new Date(boundary.estimatedTime).toLocaleTimeString('en-SG',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})}${Number.isFinite(boundary.uncertaintyMs)?` (about ±${Math.ceil(boundary.uncertaintyMs/1000)}s)`:''}; this is not an official enforcement boundary.`:'Mapped boundary location is unobserved; no crossing time is inferred.';const details=`${rampLabel(transition)}. Map-derived ramp direction is ${transition.confidence==='confirmed'?'confirmed from observed travel':'provisional until travel confirms it'}. ${crossing}`;ui.trackingDiagnostics.textContent=`${details} ${ui.trackingDiagnostics.textContent}`;}
  if(Number.isFinite(state?.entryTimingAnchorAt)){const source={'latest-reliable-ramp-fix':'latest reliable pre-entry ramp fix','mapped-entry-fix':'GPS fix at mapped entry node','mapped-ramp-boundary-estimate':'GPS-bracketed mapped ramp crossing'}[state.entryTimingSource]||'estimated from GPS evidence';ui.trackingDiagnostics.textContent=`Timing anchor: ${new Date(state.entryTimingAnchorAt).toLocaleTimeString('en-SG',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})} · ${source}${Number.isFinite(state.latestApproachFixAt)?` · latest pre-entry fix ${new Date(state.latestApproachFixAt).toLocaleTimeString('en-SG',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})}`:''}. Not an observed enforcement boundary. ${ui.trackingDiagnostics.textContent}`;}
  if(Number.isFinite(state?.approachTime))ui.trackingDiagnostics.textContent=`Entrance approach detected at ${new Date(state.approachTime).toLocaleTimeString('en-SG',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})}; ${Number.isFinite(state.expresswayEntryTime)?`mainline first detected at ${new Date(state.expresswayEntryTime).toLocaleTimeString('en-SG',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})}`:'mainline entry not confirmed'}. Timing basis: ${state.timingBasis||'pending'}. This is an estimated approach anchor, not an observed physical or enforcement boundary. ${ui.trackingDiagnostics.textContent}`;
  if(state?.timingBasis==='since GPS recovery'){
    ui.elapsedLabel.textContent='Since GPS recovery';
    if(freshCurrentDelta&&!held){
      ui.deltaLabel.textContent='SINCE GPS RECOVERY';
      ui.deltaDescription.textContent=`${delta<-.05?'Ahead of reference':delta>.05?'Behind reference':'At reference'} · since GPS recovery`;
    }
    ui.roadNote.textContent='Earlier section unresolved. Current pace starts from reliable GPS recovery; the incomplete earlier journey is retained in Settings.';
    ui.trackingDiagnostics.textContent=`Earlier section unresolved; this is a separate session since GPS recovery. ${ui.trackingDiagnostics.textContent}`;
  }else if(state?.reconstructionStatus==='reconstructed'&&freshCurrentDelta&&!held){
    ui.deltaLabel.textContent='JOURNEY RECOVERED';
    ui.deltaDescription.textContent=`${delta<-.05?'Ahead of reference':delta>.05?'Behind reference':'At reference'} · estimated${state.timingBasis==='since entrance approach'?' from entrance approach':''}`;
  }else if(Number.isFinite(state?.approachTime)&&!state?.expresswayEntryTime&&!freshCurrentDelta){
    ui.deltaLabel.textContent='ENTRANCE RECORDED';
    ui.deltaDescription.textContent=status.gps==='unavailable'?'Entrance approach recorded · GPS unavailable':'Entrance approach recorded · awaiting mainline confirmation';
  }
  if(state?.recovery){
    const seconds=Math.floor((state.recovery.reliableMs||0)/1000);
    ui.trackingDiagnostics.textContent=`Recovery: ${state.recovery.phase||'pending'} · ${state.recovery.reasonCode||'waiting-for-stable-gps'} · ${seconds}s reliable observations. ${ui.trackingDiagnostics.textContent}`;
  }
  const visibleSupport=dashboardView==='everyday'?status.contextText:status.support;
  if (freshCurrentDelta && inferredLimit) ui.deltaDescription.textContent += ' · inferred reference';
  const combined=dashboardView==='pace' && !!road?.isExpressway;
  ui.signalText.closest('.session-strip').classList.toggle('pace-road-merged',!!combined);
  if (combined) {
    const direction={N:'northbound',S:'southbound',E:'eastbound',W:'westbound'}[road.travelDirection ?? road.direction];
    const label=[road.ref,direction].filter(Boolean).join(' ');
    const live=!paceGpsPaused && status.gps==='fresh' && status.match==='identified';
    setSignal(label,overspeed?speedColour:live?'good':'warn',
      overspeed?'Above limit':!live?(status.gps==='unavailable'?'GPS unavailable · last confirmed':
        paceGpsPaused?'GPS weak · last confirmed':'Checking road'):
        mode==='demo'?'Simulated':'GPS live');
  }
  else if (mode==='live') setSignal(overspeed?'Above limit':status.main,
    overspeed?speedColour:status.gps!=='fresh'||status.match!=='identified'?'warn':'good',
    overspeed?`${status.main} · ${visibleSupport}`:visibleSupport);
  else if (mode==='demo') setSignal('Demo route','good',visibleSupport);
  if (paceGpsPaused) {
    ui.deltaLabel.textContent = Number.isFinite(heldFix?.delta) ? 'LAST KNOWN' : 'PACE PAUSED';
    ui.deltaDescription.textContent = 'Pace paused';
  }
}
function onFix(position){ if(mode!=='live'||document.visibilityState!=='visible')return; const c=position.coords;const fix={latitude:c.latitude,longitude:c.longitude,accuracy:c.accuracy,heading:c.heading,speed:c.speed,timestamp:position.timestamp};try{recordDiagnostic('fix',{fix,phase:'raw-callback'});
  const now=Date.now();
  reconcileDriveGap(now);
  if (fix.timestamp > now + GPS_CLOCK_TOLERANCE_MS ||
      (waitingAfterGap && now-fix.timestamp>=GPS_PAUSE_MS) ||
      (tracker.lastTime != null && fix.timestamp <= tracker.lastTime)) return;
  const state=tracker.update(fix);
  if (state.acceptedFix && state.gpsStatus==='fresh' && fix.accuracy>0 && fix.accuracy<=20 && now-fix.timestamp<GPS_PAUSE_MS) {
    lastReliableVisibleAt=fix.timestamp;
    if (!gpsFixSeen || waitingAfterGap) {
      waitingAfterGap=false;
      gpsFixSeen=true;refreshSessionAction();void smoothDriving.enable();
    }
  }recentErp?.observe(tracker,state,fix,Date.now(),ui.erpVehicle.value);if(state?.acceptedFix)lastFixTime=Date.now();recordDiagnostic('state',{fix,match:tracker?.diagnosticSnapshot?.()??null,state:{status:state.status,reason:state.reason,gpsStatus:state.gpsStatus,roadMatchStatus:state.roadMatchStatus,timingStatus:state.timingStatus,road:state.road,visualRoad:state.visualRoad,candidateRoad:state.candidateRoad,routeContext:state.routeContext,entryTime:state.entryTime,approachTime:state.approachTime,expresswayEntryTime:state.expresswayEntryTime,entryTimingAnchorAt:state.entryTimingAnchorAt,entryTimingSource:state.entryTimingSource,latestApproachFixAt:state.latestApproachFixAt,timingBasis:state.timingBasis,deltaSeconds:state.deltaSeconds,recovery:state.recovery,reconstructionStatus:state.reconstructionStatus,incompleteJourney:state.incompleteJourney,visualSpeedKmh:state.visualSpeedKmh,visualLimitKmh:state.visualLimitKmh,visualLimitSource:state.visualLimitSource,previousDelta:state.previousDelta,localEvidenceMs:tracker?.localEvidenceMs??null}});render(state,fix,true);observeParkedEnd(state,fix,Date.now());}catch(err){recordDiagnostic('error',{message:String(err)});setSignal('Road data unavailable','warn');console.error(err);} }
function invalidateLocation(message){arrivalEvidence.interrupt();parkedEnd.interrupt();showParkedNotice();recentErp?.gap();const state=tracker?.invalidate(message,true);recordDiagnostic('signal',{message,state:state?{status:state.status,road:state.road,routeContext:state.routeContext,gpsStatus:state.gpsStatus,timingStatus:state.timingStatus,recovery:state.recovery,reconstructionStatus:state.reconstructionStatus}:null});if(state)render(state,null);else resetDashboard();const status=state?statusCopy(state,state.visualRoad||state.road||state.routeContext):null;if(!ui.signalText.closest('.session-strip').classList.contains('pace-road-merged'))setSignal(status?.main||message,'warn',dashboardView==='everyday'?status?.contextText||'No road context':status?.support||'No road context');}
function blockGps(message, help) {
  gpsBlocked=true;
  stopGpsWatch();
  smoothDriving.disable();
  invalidateLocation(message);
  $('gpsRecoveryMessage').textContent=help;
  $('gpsRecovery').hidden=false;refreshSessionAction();
  $('retryLiveGps').hidden=!navigator.geolocation;
}
function onLocationError(err){
  if(mode!=='live')return;
  recordDiagnostic('error',{code:err.code,message:err.message||null});
  if(err.code===1) {blockGps('Location permission denied','Allow precise location for Delta, then retry while parked.');return;}
  invalidateLocation(err.code===2?'Location temporarily unavailable':'Location timed out');
}
function beginGpsWatch(){
  if(watchId!==null) return;
  if(!navigator.geolocation) {
    blockGps('Location unavailable in this browser','This browser cannot provide live location. Try the demo or browse ERP.');
    return;
  }
  gpsBlocked=gpsFixSeen=false;
  $('gpsRecovery').hidden=true;refreshSessionAction();
  setSignal('Requesting precise location…','warn');
  const generation=++gpsGeneration;
  try {
    const id=navigator.geolocation.watchPosition(position=>{
      if(generation===gpsGeneration) onFix(position);
    },error=>{if(generation===gpsGeneration) onLocationError(error);},
    {enableHighAccuracy:true,maximumAge:0,timeout:12000});
    if(generation===gpsGeneration) watchId=id;
    else navigator.geolocation.clearWatch(id);
  } catch {
    blockGps('Location unavailable','Check browser location permissions, then retry while parked.');
  }
}
function startLive(){
  sessionStarted=true;clearSession();resetDashboard();setMode('live');
  if(!roadsData||!tracker){setSignal('Road data unavailable · reload to retry','warn');return;}
  activeDriveStartedAt=driveSessionStartedAt=Date.now();
  recentErp?.start(activeDriveStartedAt,ui.erpVehicle.value);
  beginGpsWatch();
  staleTimer=setInterval(()=>{if(mode!=='live')return;reconcileDriveGap();showParkedNotice();const before=tracker?.state?.previousDelta;const state=tracker?.tick(Date.now());if(before!==state?.previousDelta)render(state,lastRenderedFix);else if(erpProjectionActive)renderErp(state,lastRenderedFix,false,false);if(lastKnownEntryTime)ui.elapsedValue.textContent=fmtTime((Date.now()-lastKnownEntryTime)/1000);refreshHeldAge(state);if(lastFixTime&&Date.now()-lastFixTime>STALE_MS){lastFixTime=0;invalidateLocation('Location stale · waiting for signal');}},1000);
}
function roadKey(road){return road.id||`${road.ref}|${road.direction}|${road.name}`;}
function buildDemoChains(ref){const byId=new Map(roadList().map(r=>[r.id,r]));return (roadsData.chains||[]).filter(c=>c.ref===ref).sort((a,b)=>b.lengthM-a.lengthM).slice(0,2).map(meta=>{const chain=[],seen=new Set();let road=byId.get(meta.firstRoadId);while(road&&!seen.has(road.id)&&road.chainId===meta.id){chain.push(road);seen.add(road.id);road=byId.get(road.nextRoadIds?.[0]);}chain.demoDirection=meta.travelDirection;return chain;});}
function populateDemo(){const refs=[...new Set(roadList().map(r=>r.ref).filter(Boolean))].sort();ui.demoRoad.replaceChildren(...refs.map(ref=>new Option(ref,ref)));if(refs.includes('BKE'))ui.demoRoad.value='BKE';updateDemoDirections();}
function updateDemoDirections(){const chains=buildDemoChains(ui.demoRoad.value);ui.demoDirection.replaceChildren(...chains.map((chain,i)=>new Option(`${{N:'Northbound',S:'Southbound',E:'Eastbound',W:'Westbound'}[chain.demoDirection]||'Direction'} · ${Math.round(chain.reduce((n,r)=>n+roadLengthM(r),0)/1000)} km`,String(i))));ui.demoDirection._chains=chains;selectDemoRoad();}
function selectDemoRoad(){demoChain=ui.demoDirection._chains?.[Number(ui.demoDirection.value)]||[];demoRoad=demoChain[0]||null;demoDistance=0;demoClock=Date.now();
  if (ui.demoRoad.value==='CTE') {
    const gantry=ERP_SNAPSHOT.gantries.find(g=>demoChain.some(r=>r.id===g.roadId));
    if (gantry) {
      const index=demoChain.findIndex(r=>r.id===gantry.roadId);
      demoDistance=Math.max(0,demoChain.slice(0,index).reduce((m,r)=>m+roadLengthM(r),gantry.atM)-3000);
      demoClock=Date.parse(demoChain.demoDirection==='S'?'2026-12-08T08:02:45+08:00':'2026-12-08T17:52:45+08:00');
    }
  }
  tracker?.reset();displayFix=null;lastConfirmedErp=null;lastDelta=null;tickDemo(0);}
function tickDemo(seconds=1){if(mode!=='demo'||!demoRoad||demoPaused)return;const speed=Number(ui.demoSpeed.value);ui.demoSpeedOutput.value=`${speed} km/h`;const length=demoChain.reduce((n,r)=>n+roadLengthM(r),0);if(Number.isFinite(length)&&length>0)demoDistance=(demoDistance+speed/3.6*seconds)%length;let remaining=demoDistance,segment=demoChain[0];for(const road of demoChain){const n=roadLengthM(road);if(remaining<=n){segment=road;break;}remaining-=n;}const point=sampleAt(segment,remaining);if(!point)return;if(seconds>0)demoClock+=seconds*1000;const fix={...point,accuracy:5,speed:speed/3.6,timestamp:demoClock};try{render(tracker.update(fix),fix,true);}catch(err){setSignal('Demo road unavailable','warn');console.error(err);}}
function startDemo(){sessionStarted=true;if(mode==='live')recentErp.end(arrivalEvidence.boundary('mode-change',Date.now()));clearSession();resetDashboard();setMode('demo');if(!roadsData||!tracker){setSignal('Road data unavailable · reload to retry','warn');return;}populateDemo();demoTimer=setInterval(()=>tickDemo(1),1000);}
function launchPendingDrive() {
  if (!dataReady || !pendingDrive) return;
  const next=pendingDrive;
  pendingDrive=null;
  if (next===mode) return;
  if (next==='live') startLive();
  else startDemo();
}
function requestDrive(next) {
  if (!parkedConfirmed || startupUpdatePending || updateActivationPending) return;
  if (mode==='live' && next!=='live' && recentSpeed()>1) {
    openDriveSession('Wait until parked to change modes.');return;
  }
  selectDestination('drive');
  if (roadLoadFailed) {setSignal('Road data unavailable · reload to retry','warn');return;}
  if (next===mode || next===pendingDrive) return;
  pendingDrive=next;
  $('sessionEnded').textContent='';$('sessionEnded').hidden=true;refreshSessionAction();
  if (next==='live' && navigator.geolocation) smoothDriving.preparePermission();
  if (dataReady) launchPendingDrive();
  else setSignal('Loading Singapore road names…');
}
function recentSpeed() {
  if (freshMotionAt!=null && Date.now()-freshMotionAt<GPS_PAUSE_MS) return Infinity;
  const age=Date.now()-lastRenderedFix?.timestamp;
  if (age < -GPS_CLOCK_TOLERANCE_MS || age >= GPS_PAUSE_MS || !Number.isFinite(age)) return null;
  const raw=lastRenderedFix?.speed;
  const current=tracker?.state?.visualSpeedKmh ?? tracker?.state?.speedKmh;
  return Number.isFinite(raw) || !displayPaused && Number.isFinite(current) ?
    Math.max(Number.isFinite(raw)?raw*3.6:0,!displayPaused && Number.isFinite(current)?current:0) : null;
}
function refreshSessionAction() {
  const action=$('sessionAction');
  ui.driveDestination.querySelector('span').textContent=mode==='ready' && !pendingDrive?'Start live drive':'Drive';
  const status=pendingDrive ? 'Starting' : mode==='demo' ? 'Demo' : gpsBlocked ? 'GPS blocked' :
    gpsFixSeen && !waitingAfterGap ? 'Live' : 'Waiting for GPS';
  action.hidden=mode==='ready' && !pendingDrive;
  $('sessionActionStatus').textContent=status;
  action.dataset.status=gpsBlocked?'blocked':mode;
  action.setAttribute('aria-label',status+' session');
}
function endParkedDrive(assisted=null) {
  if (mode==='live' && recentSpeed()>1) return false;
  const endedMode=mode;
  const boundary=endedMode==='live' && arrivalEvidence.boundary(assisted==='automatic'?'automatic':'manual',Date.now());
  const activity=endedMode==='live' ? [...priorDriveActivity,recentErp.activity()].filter(Boolean) : [];
  const recorded=boundary && recentErp.end(boundary);
  const drives=endedMode==='live' && driveSessionStartedAt!=null ?
    recentErp.history().filter(drive=>drive.openedAt>=driveSessionStartedAt) : [];
  const timelines=drives.map(drive=>observedDriveTimeline(drive,ERP_SNAPSHOT.gantries,ERP_SNAPSHOT));
  const timeline=recorded && timelines[0];
  const count=timelines.reduce((total,drive)=>total+drive.crossings.length,0);
  const duration=parkedEnd.parkedDurationMs!=null ? Math.floor(parkedEnd.parkedDurationMs/1000) : null;
  if (ui.driveSessionDialog.open) ui.driveSessionDialog.close();
  pendingDrive=null;
  clearSession();
  setMode('ready');
  resetDashboard();
  setSignal('Drive ended');
  selectDestination('erp');
  const notice=$('sessionEnded');
  notice.textContent=(endedMode==='demo'?'Demo ended.':endedMode==='ready'?'Drive start cancelled.':
    assisted==='automatic'?'Drive ended automatically.':'Drive ended.')+
    (endedMode==='live'?' '+count+' ERP '+(count===1?'crossing':'crossings')+
      (count && !recentErp.historyStored()?' detected. Crossings could not be saved on this device.':' recorded this drive.'):'');
  if (activity.length) {
    const metres=activity.reduce((sum,value)=>sum+value.metres,0);
    const seconds=activity.reduce((sum,value)=>sum+value.seconds,0);
    notice.append(' Observed movement '+fmtDistance(metres)+' · '+formatJourneyDuration(seconds)+
      (activity.some(value=>value.gaps)?' · GPS gaps excluded.':'.'));
  }
  if (timeline?.journeySeconds!=null) notice.append(' Journey duration '+formatJourneyDuration(timeline.journeySeconds)+'.');
  else if (duration!=null) notice.append(' Estimated driving time '+formatJourneyDuration(duration)+'.');
  if (boundary && (recorded ? timeline?.arrival : boundary.arrivalAt)==null) {
    const lastFix=boundary.lastFixAt;
    notice.append(Number.isFinite(lastFix) ?
      ' Last reliable GPS fix '+erpTime.format(lastFix)+' SGT. Arrival not observed.' : ' Arrival not observed.');
  }
  if (recorded?.destination) {
    const location=document.createElement('span');
    location.id='sessionEndedDestination';
    location.dataset.driveId=recorded.id;
    notice.append(location);
    refreshEndedDestination();
  }
  if (count) {
    if (timelines.every(drive=>!drive.crossings.length || drive.total!=null)) {
      const cents=timelines.reduce((sum,drive)=>sum+drive.total,0);
      notice.append(' Estimated ERP '+(cents ? erpDollars(cents) : 'Free')+'.');
      if (timelines.some(drive=>erpNeedsReview(ERP_SNAPSHOT,drive.last))) notice.append(' '+ERP_REVIEW_MESSAGE+'.');
    } else notice.append(' Estimated ERP unavailable.');
  }
  if (endedMode==='live') {
    const actions=document.createElement('div');
    actions.className='session-ended-actions';
    if (drives.length) actions.append(sessionSummaryButton('View drive',()=>{selectDestination('history');erpLookup.showDrive(drives[0].id);}));
    actions.append(sessionSummaryButton('Start new drive',()=>requestDrive('live')),
      sessionSummaryButton('Dismiss',()=>{notice.textContent=''; notice.hidden=true; document.querySelector('.destination[aria-current=page]')?.focus();}));
    notice.append(actions);
  }
  notice.hidden=false;
  return true;
}
function refreshEndedDestination() {
  const location=$('sessionEndedDestination');
  if (!location) return;
  const drive=recentErp.history().find(item=>item.id===location.dataset.driveId);
  const place=erpLookup.placeLabel(drive?.destination,drive?.destinationZoneId);
  location.textContent=place?' Destination '+place+'.':drive?.destination?' Approximate destination saved.':'';
}
function formatJourneyDuration(duration) {
  const whole=Math.round(duration), minutes=Math.floor(whole/60), seconds=whole%60;
  return minutes ? minutes+' min'+(seconds?' '+seconds+' s':'') : seconds+' s';
}
function sessionSummaryButton(label,action) {
  const button=document.createElement('button');
  button.type='button';
  button.className='lookup-action';
  button.textContent=label;
  button.addEventListener('click',action);
  return button;
}
function openDriveSession(message='') {
  closeInfoIfOpen();
  $('driveSessionTitle').textContent=mode==='demo'?'Demo in progress':pendingDrive?'Drive starting':gpsBlocked?'Drive · GPS blocked':'Drive in progress';
  ui.driveSessionMessage.textContent=message;
  ui.resumeDriveButton.textContent=mode==='demo'?'Resume demo':'Resume drive';
  ui.endDriveButton.textContent=mode==='demo'?'End demo':pendingDrive?'Cancel drive start':'I’m parked — end drive';
  if(!ui.driveSessionDialog.open) ui.driveSessionDialog.showModal();
  ui.resumeDriveButton.focus();
  showParkedNotice();
}
const screenAwakePreference='delta-screen-awake';
let screenAwake=true, wakePageActive=true, wakeForeground=false;
let wakeLock=null, wakePending=false, wakeGeneration=0, wakeRetried=false;

function updateWakeButton(status) {
  ui.wakeButton.setAttribute('aria-pressed',String(screenAwake));
  ui.wakeButton.textContent='Screen awake: '+(screenAwake ? status : 'off');
}

async function releaseWake(lock) {
  try { await lock?.release(); } catch {}
}

async function requestWake() {
  if (!screenAwake || !wakeForeground || document.visibilityState!=='visible' || wakePending || wakeLock) return;
  if (!navigator.wakeLock?.request) {
    updateWakeButton('unavailable');
    return;
  }
  wakePending=true;
  const generation=wakeGeneration;
  updateWakeButton('requesting');
  try {
    const lock=await navigator.wakeLock.request('screen');
    if (generation!==wakeGeneration || document.visibilityState!=='visible') {
      await releaseWake(lock);
      return;
    }
    if (lock.released) {
      updateWakeButton('unavailable');
      return;
    }
    wakeLock=lock;
    updateWakeButton('on');
    lock.addEventListener('release',()=>{
      if (wakeLock!==lock) return;
      wakeLock=null;
      if (!wakeRetried && screenAwake && wakeForeground && document.visibilityState==='visible') {
        wakeRetried=true;
        void requestWake();
      } else updateWakeButton('unavailable');
    },{once:true});
  } catch {
    if (generation===wakeGeneration) updateWakeButton('unavailable');
  } finally {
    wakePending=false;
    if (generation!==wakeGeneration) void requestWake();
  }
}

function syncWake() {
  const foreground=wakePageActive && document.visibilityState==='visible';
  if (foreground===wakeForeground) return;
  wakeForeground=foreground;
  applyWakePreference();
}

function applyWakePreference() {
  wakeGeneration++;
  wakeRetried=false;
  if (screenAwake && wakeForeground) {
    if (wakePending) updateWakeButton('requesting');
    void requestWake();
    return;
  }
  const lock=wakeLock;
  wakeLock=null;
  void releaseWake(lock);
  updateWakeButton('paused');
}

function initWake() {
  try { screenAwake=localStorage.getItem(screenAwakePreference)!=='off'; } catch {}
  updateWakeButton('paused');
  ui.wakeButton.addEventListener('click',()=>{
    screenAwake=!screenAwake;
    saveDevicePreference(screenAwakePreference,screenAwake?'on':'off');
    applyWakePreference();
  });
  document.addEventListener('visibilitychange',syncWake);
  window.addEventListener('pagehide',()=>{wakePageActive=false;syncWake();});
  window.addEventListener('pageshow',()=>{wakePageActive=true;syncWake();});
  syncWake();
}
let erpLookup,recentErp;
function isStationary() {
  const state=tracker?.state;
  const speed=state?.visualSpeedKmh ?? state?.speedKmh;
  const reportedSpeed=Number.isFinite(lastRenderedFix?.speed) ? lastRenderedFix.speed*3.6 : 0;
  return !!displayFix && !displayPaused && !lastFixWeak &&
    Date.now()-displayFix.sourceTime < GPS_PAUSE_MS && state?.gpsStatus==='fresh' &&
    Number.isFinite(speed) && Math.max(speed,reportedSpeed) <= 1;
}
function setActiveDestination(destination) {
  for (const [button,name] of [[ui.driveDestination,'drive'],[ui.erpDestination,'erp'],[$('historyDestination'),'history']]) {
    if (name===destination) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  }
}
function selectDestination(destination) {
  closeInfoIfOpen();
  const pricing=destination!=='drive';
  const history=destination==='history';
  const resume=!ui.driveView.hidden;
  ui.driveView.hidden=pricing;
  ui.erpLookup.hidden=!pricing;
  $('sessionEnded').hidden=!pricing || !$('sessionEnded').textContent;
  document.body.classList.toggle('view-erp',pricing);
  setActiveDestination(destination);
  if (history) erpLookup.showHistory(resume);
  else if (pricing) erpLookup.showJourneysDestination();
  else {reconcileDriveGap();ui.driveDestination.focus();}
}
function refreshErpHistorySettings() {
  const settings=recentErp.settings();
  $('erpRetention').value=settings.retention;
  $('allDrivesToggle').checked=settings.allDrives;
  $('familiarDriveToggle').checked=settings.predict;
  $('erpOriginsEnabled').checked=settings.origins;
  $('erpDestinationsEnabled').checked=settings.destinations;
}

function initErpHistorySettings() {
  const retention=$('erpRetention'), enabled=$('erpOriginsEnabled');
  refreshErpHistorySettings();
  for (const [id,setting] of [['allDrivesToggle','allDrives'],['familiarDriveToggle','predict']])
    $(id).addEventListener('change',event=>{
      if (!recentErp.configure({[setting]:event.target.checked}))
        ui.recentErpStatus.textContent='Could not save this drive history preference.';
    });
  retention.addEventListener('change',()=>{
    const days=Number(retention.value);
    if (days<recentErp.settings().retention && recentErp.history().some(drive=>
        Date.now()-driveHistoryAt(drive)>days*86_400_000) &&
        !window.confirm('Remove ERP crossing history and recorded starting and ending areas older than 30 days? Saved places and journey travel times will stay.')) {
      refreshErpHistorySettings();
      return;
    }
    if (!recentErp.configure({retention:days}))
      ui.recentErpStatus.textContent='Could not save this retention setting on this device.';
    refreshErpHistorySettings();
  });
  enabled.addEventListener('change',()=>{
    const enable=enabled.checked;
    const stored=recentErp.configure({origins:enable});
    if (!enable) erpLookup.clearPlaceDraft();
    if (!stored) ui.recentErpStatus.textContent=enable?'Could not enable starting location collection.':
      'Starting location collection is off for this visit. The preference could not be saved.';
    else ui.recentErpStatus.textContent=enable?'Starting location collection is on.':
      'Collection paused. Saved places and past starting areas are kept.';
    refreshErpHistorySettings();
  });
  $('erpDestinationsEnabled').addEventListener('change',event=>{
    if (!event.target.checked) arrivalEvidence.eraseLocations();
    const enable=event.target.checked;
    if (!enable) erpLookup.clearPlaceDraft();
    if (!recentErp.configure({destinations:enable}))
      ui.recentErpStatus.textContent=enable?'Could not enable ending location collection.':
        'Ending location collection is off for this visit. The preference could not be saved.';
    else ui.recentErpStatus.textContent=enable?'Ending location collection is on.':'Collection paused. Past ending areas are kept.';
    refreshErpHistorySettings();
  });
  $('eraseErpDestinations').addEventListener('click',()=>{
    if (!window.confirm('Erase recorded ending locations? Drive times and ERP crossings will stay.')) return;
    arrivalEvidence.eraseLocations();
    const stored=recentErp.eraseDestinations();
    erpLookup.clearPlaceDraft();
    ui.recentErpStatus.textContent=stored?'Ending locations erased.':'Could not erase ending locations from device storage.';
  });
  $('eraseErpOrigins').addEventListener('click',()=>{
    if (!window.confirm('Erase saved places and recorded starting areas on this device? ERP crossings and saved journey times will stay. Affected journeys will need a new starting place.')) return;
    const stored=recentErp.eraseOrigins();
    erpLookup.clearPlaceDraft();
    ui.recentErpStatus.textContent=stored?'Starting locations erased. Open an affected journey to choose another starting place.':
      'Could not erase saved places or starting locations from device storage.';
  });
  $('manageSavedPlaces').addEventListener('click',()=>{
    selectDestination('erp');
    erpLookup.showSavedPlaces();
  });
}
function initDestinations() {
  recentErp=createRecentErp(ERP_SNAPSHOT.reviewStatus==='approved'?ERP_SNAPSHOT.gantries:[],
    localStorage,()=>{
      $('erpHistoryWarning').hidden=recentErp.historyStored();
      erpLookup?.refreshRecent();refreshErpHistorySettings();refreshEndedDestination();
      if (mode==='live' && tracker?.state && familiar && familiar.revision!==recentErp.forecastRevision())
        renderErp(tracker.state,lastRenderedFix,false,false);
    });
  recentErp.prune();
  erpLookup=createErpLookup(ui.erpLookup,() => roadsData,recentErp,() => combinedData ?? roadsData, () => ui.erpVehicle.value, destination=>{if (!ui.erpLookup.hidden) setActiveDestination(destination);});
  initErpHistorySettings();
  $('familiarDriveChoice').addEventListener('change',event=>{
    if (!familiar || !isStationary()) return;
    familiar.selected=Number(event.target.value);
    familiar.explicit=true;
    renderErp(tracker.state,lastRenderedFix,false,false);
  });
  $('familiarDrivePlan').addEventListener('click',()=>{
    if (!familiar || !isStationary()) return;
    const {options,selected,vehicle,comparedAt}=familiar;
    selectDestination('erp');
    erpLookup.showFamiliarPlanner(options[selected],vehicle,comparedAt);
  });
  ui.collectRecentErp.checked=recentErp.enabled();
  ui.collectRecentErp.addEventListener('change',()=>{
    if (!recentErp.setEnabled(ui.collectRecentErp.checked))
      ui.recentErpStatus.textContent=ui.collectRecentErp.checked?'Could not enable crossing history.':
        'Crossing history is off for this visit. The preference could not be saved.';
    ui.collectRecentErp.checked=recentErp.enabled();
  });
  ui.clearRecentErp.addEventListener('click',() => {
    if (!window.confirm('Clear drive history, ERP crossings, and recorded starting and ending areas on this device? Saved places and journey travel times will stay.')) return;
    ui.recentErpStatus.textContent=recentErp.clear()?'Local drive history cleared.':
      'Could not clear all recent ERP data from device storage.';
  });
  ui.manageErpJourneys.addEventListener('click',() => {
    selectDestination('erp');
    erpLookup.showJourneys();
  });
  ui.driveDestination.addEventListener('click',() => {
    if (!parkedConfirmed) return;
    if (mode==='ready') requestDrive('live');
    else if (!ui.driveView.hidden && ui.infoDrawer.hidden) openDriveSession();
    else selectDestination('drive');
  });
  $('sessionAction').addEventListener('click',()=>openDriveSession());
  ui.resumeDriveButton.addEventListener('click',() => {ui.driveSessionDialog.close();selectDestination('drive');});
  ui.endDriveButton.addEventListener('click',() => {
    if (!endParkedDrive()) ui.driveSessionMessage.textContent='Wait until parked to end the drive.';
  });
  $('historyDestination').addEventListener('click',()=>{if (parkedConfirmed) selectDestination('history');});
  ui.erpDestination.addEventListener('click',() => {if (parkedConfirmed) selectDestination('erp');});
  const leaveGate=destination=>{
    if(startupUpdatePending||updateActivationPending)return;
    parkedConfirmed=true;ui.safetyGate.hidden=true;
    document.querySelector('.app-shell').inert=false;
    document.querySelector('.destination-bar').inert=false;
    if(destination==='erp') selectDestination('erp');
    else requestDrive(destination);
  };
  for(const [id,destination] of [['parkedButton','live'],['parkedDemoButton','demo'],['parkedErpButton','erp']])
    $(id).addEventListener('click',()=>leaveGate(destination));
  $('gpsDemoButton').addEventListener('click',()=>requestDrive('demo'));
  $('gpsErpButton').addEventListener('click',()=>selectDestination('erp'));
  $('retryLiveGps').addEventListener('click',()=>{
    if(!gpsBlocked || mode!=='live') return;
    if(recentSpeed()>1) {$('gpsRecoveryMessage').textContent='Wait until parked before retrying GPS.';return;}
    smoothDriving.preparePermission();
    beginGpsWatch();
    if(!gpsBlocked) ui.driveDestination.focus();
  });
  document.querySelector('.app-shell').inert=true;
  document.querySelector('.destination-bar').inert=true;
  $('safetyTitle').focus();
}
function openInfo() {
  refreshErpHistorySettings();
  lastFocus=document.activeElement;
  ui.drawerBackdrop.hidden=false;
  ui.infoDrawer.hidden=false;
  ui.infoDrawer.scrollTop=0;
  ui.settingsButton.setAttribute('aria-expanded','true');
  document.querySelector('.app-shell').inert=true;
  document.querySelector('.destination-bar').inert=true;
  ui.closeInfoButton.focus();
  showParkedNotice();
}
function closeInfoIfOpen(){if(!ui.infoDrawer.hidden)closeInfo();}
function closeInfo() {
  ui.drawerBackdrop.hidden=true;
  ui.infoDrawer.hidden=true;
  ui.settingsButton.setAttribute('aria-expanded','false');
  document.querySelector('.app-shell').inert=false;
  document.querySelector('.destination-bar').inert=false;
  if (lastFocus?.isConnected && lastFocus!==document.body) lastFocus.focus();
  else ui.settingsButton.focus();
}
function handlePageKeyboard(event) {
  if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
  if (event.key==='Escape') {
    if (!ui.infoDrawer.hidden) closeInfo();
    else if (!ui.erpLookup.hidden && !erpLookup.goBack() && mode!=='ready') selectDestination('drive');
    return;
  }
  const modal=!ui.safetyGate.hidden ? ui.safetyGate : !ui.infoDrawer.hidden ? ui.infoDrawer : null;
  if (event.key!=='Tab' || !modal) return;
  const controls=[...modal.querySelectorAll('button,a[href],input,select,textarea,summary,[tabindex]')]
    .filter(control=>!control.disabled && control.tabIndex>=0 && control.getClientRects().length);
  if (event.shiftKey && (document.activeElement===controls[0] || !controls.includes(document.activeElement))) {
    event.preventDefault();controls.at(-1)?.focus();
  } else if (!event.shiftKey && document.activeElement===controls.at(-1)) {
    event.preventDefault();controls[0]?.focus();
  }
}
function syncVisibleHeight(){const height=window.visualViewport?.height||window.innerHeight;document.documentElement.style.setProperty('--visible-height',`${Math.round(height)}px`);}
function initEvents(){initDestinations();initParkedEnd();smoothDriving=new SmoothDrivingController({ui,getContext:()=>({mode,parked:parkedConfirmed,speedKmh:tracker?.state?.visualSpeedKmh??tracker?.state?.speedKmh,gpsFresh:tracker?.state?.gpsStatus==='fresh', gpsFix:lastRenderedFix?.timestamp && Date.now()-lastRenderedFix.timestamp<2000 ? lastRenderedFix : null}),getDiagnostics:()=>diagnostics});smoothDriving.init();initTheme();initDashboardView();initForecastSettings();syncVisibleHeight();window.visualViewport?.addEventListener('resize',syncVisibleHeight);window.addEventListener('resize',syncVisibleHeight);initWake();ui.liveButton.addEventListener('click',()=>requestDrive('live'));ui.demoButton.addEventListener('click',()=>requestDrive('demo'));ui.demoRoad.addEventListener('change',updateDemoDirections);ui.demoDirection.addEventListener('change',selectDemoRoad);ui.demoSpeed.addEventListener('input',()=>{ui.demoSpeedOutput.value=`${ui.demoSpeed.value} km/h`;});ui.demoPlayButton.addEventListener('click',()=>{demoPaused=!demoPaused;ui.demoPlayButton.textContent=demoPaused?'Resume demo':'Pause demo';setSignal(demoPaused?'DEMO · paused':'DEMO · simulated location',demoPaused?'warn':'good');});ui.recordDiagnosticsButton.addEventListener('click',()=>diagnosticAction(async()=>{if(!parkedConfirmed)throw new Error('Confirm you are parked before recording.');if(!diagnostics)throw new Error('Local diagnostics unavailable.');if(diagnostics.active)await diagnostics.stop();else {if(mode!=='live')throw new Error('Start a live drive before recording diagnostics.');await diagnostics.start();recordDiagnosticsStart();}}));ui.exportDiagnosticsButton.addEventListener('click',()=>diagnosticAction(()=>diagnostics.export(selectedDiagnostic(),ui.issueInput.value.trim())));ui.deleteDiagnosticsButton.addEventListener('click',()=>diagnosticAction(()=>{if(window.confirm('Delete this local recording?'))return diagnostics.delete(selectedDiagnostic());}));ui.clearDiagnosticsButton.addEventListener('click',()=>diagnosticAction(()=>{if(window.confirm('Clear all local diagnostics recordings?'))return diagnostics.clear();}));ui.uploadDiagnosticsButton.addEventListener('click',uploadSelected);ui.settingsButton.addEventListener('click',openInfo);ui.closeInfoButton.addEventListener('click',closeInfo);ui.drawerBackdrop.addEventListener('click',closeInfo);document.addEventListener('keydown',handlePageKeyboard);document.addEventListener('visibilitychange',()=>{recordDiagnostic('visibility',{visibilityState:document.visibilityState});if(document.visibilityState==='hidden')diagnostics?.checkpoint();});window.addEventListener('pagehide',()=>{
  if (ui.driveSessionDialog.open) ui.driveSessionDialog.close();
  pendingDrive=null;
  if(smoothDriving?.enabled)smoothDriving.disable();
  recordDiagnostic('session',{action:'pagehide'});
  if (mode==='live') recentErp.end(arrivalEvidence.boundary('page-exit',Date.now()));
  void diagnostics?.stop(true);
  clearSession();
});
window.addEventListener('pageshow',event=>{
  if (!event.persisted) return;
  if (ui.driveSessionDialog.open) ui.driveSessionDialog.close();
  if (mode==='ready') return;
  setMode('ready');
  resetDashboard();
  setSignal('Drive ended');
  if (parkedConfirmed) selectDestination('erp');
});window.addEventListener('online',updateNetwork);window.addEventListener('offline',updateNetwork);}
function updateNetwork(){ui.networkText.textContent=navigator.onLine?'LOCAL SESSION':'OFFLINE · LOCAL SESSION';}
function updateClock(){ui.clock.textContent=new Date().toLocaleTimeString('en-SG',{hour:'2-digit',minute:'2-digit',hour12:false});}
let updateRequested=false, updateRegistration=null, lastUpdateCheck=0, updateReloaded=false, controllerUpdateReady=false;
let sessionStarted=false, startupUpdatePending=false, updateActivationPending=false, startupAutoAttempted=false;
function refreshStartupGate(){ui.parkedErpButton.disabled=$('parkedDemoButton').disabled=ui.parkedButton.disabled=startupUpdatePending||updateActivationPending;ui.parkedButton.textContent=updateActivationPending?'Applying downloaded update…':startupUpdatePending?'Checking for updates…':'Start live drive';}
function canAutoUpdate(){return !sessionStarted&&!parkedConfirmed&&!ui.safetyGate.hidden&&document.visibilityState==='visible';}
function showWaitingUpdate(registration){
  if(!navigator.serviceWorker.controller||!registration.waiting)return;
  updateRegistration=registration;
  ui.updateNotice.hidden=false;
  ui.settingsButton.setAttribute('aria-label','Settings and information · update ready');
  ui.settingsButton.classList.add('has-update');
  if(canAutoUpdate()&&!updateActivationPending&&!startupAutoAttempted){startupAutoAttempted=true;void activateAppUpdate(true);}
}
async function checkForAppUpdate(force=false){
  if(!updateRegistration)return;
  showWaitingUpdate(updateRegistration);
  if(!navigator.onLine)return;
  const now=Date.now();if(!force&&now-lastUpdateCheck<15*60*1000)return;
  lastUpdateCheck=now;
  try{await updateRegistration.update();showWaitingUpdate(updateRegistration);}catch{} // Keep the installed version offline.
}
function reloadAfterApprovedUpdate(){
  if(updateRequested&&!updateReloaded && !(mode==='live' && recentSpeed()>1)){updateReloaded=true;location.reload();}
  else if(!updateReloaded){
    updateRequested=false;
    controllerUpdateReady=true;ui.updateNotice.hidden=false;
    ui.updateNotice.querySelector('p').textContent='Update installed. It applies on your next launch, or reload below while parked.';
    ui.updateButton.textContent='I’m parked — reload';
  }
}
async function activateAppUpdate(automatic=false){
  if(!automatic && mode==='live' && recentSpeed()>1) {
    ui.updateNotice.querySelector('p').textContent='Wait until parked before applying the update.';
    return;
  }
  const waiting=updateRegistration?.waiting;
  if(!waiting){if(!automatic&&controllerUpdateReady){updateRequested=true;reloadAfterApprovedUpdate();}return;}
  if(updateActivationPending||automatic&&!canAutoUpdate())return;
  updateActivationPending=true;updateRequested=true;refreshStartupGate();
  ui.updateButton.disabled=true;ui.updateButton.textContent='Updating…';
  let channel, timer, onStateChange;
  try{
    await new Promise((resolve,reject)=>{
      channel=new MessageChannel();
      timer=setTimeout(()=>reject(new Error('Update is still pending. Try again while parked.')),8000);
      channel.port1.onmessage=event=>{
        if(event.data?.type==='UPDATE_BLOCKED')reject(new Error('Close other Delta windows, then update while parked.'));
      };
      onStateChange=()=>{
        if(waiting.state==='activated'){reloadAfterApprovedUpdate();resolve();}
        if(waiting.state==='redundant')reject(new Error('Update unavailable. Try again while parked.'));
      };
      waiting.addEventListener('statechange',onStateChange);
      waiting.postMessage({type:'SKIP_WAITING'},[channel.port2]);
    });
  }catch(error){
    updateRequested=false;
    ui.updateButton.textContent='I’m parked — update';
    ui.updateNotice.querySelector('p').textContent=error.message;
  }finally{
    clearTimeout(timer);channel?.port1.close();
    if(onStateChange)waiting.removeEventListener('statechange',onStateChange);
    updateActivationPending=false;ui.updateButton.disabled=false;refreshStartupGate();
  }
}
function setupServiceWorker(){
  if(!('serviceWorker'in navigator))return;
  startupUpdatePending=true;refreshStartupGate();
  // Do not hold a parked driver indefinitely when registration/network is unavailable.
  const startupDeadline=setTimeout(()=>{startupUpdatePending=false;refreshStartupGate();},2500);
  navigator.serviceWorker.addEventListener('controllerchange',reloadAfterApprovedUpdate);
  ui.updateButton.addEventListener('click',()=>void activateAppUpdate(false));
  navigator.serviceWorker.register('./sw.js').then(registration=>{
    updateRegistration=registration;
    showWaitingUpdate(registration);
    registration.addEventListener('updatefound',()=>{
      const installing=registration.installing;
      installing?.addEventListener('statechange',()=>{
        if(installing.state==='installed')showWaitingUpdate(registration);
      });
    });
    void checkForAppUpdate(true);
  }).catch(()=>{}).finally(()=>{
    clearTimeout(startupDeadline);startupUpdatePending=false;refreshStartupGate();
  });
  document.addEventListener('visibilitychange',()=>{if(!document.hidden && mode==='live'){reconcileDriveGap();render(tracker.state,lastRenderedFix);}if(document.visibilityState==='visible')checkForAppUpdate();});
  window.addEventListener('online',()=>checkForAppUpdate(true));
  setInterval(()=>{if(document.visibilityState==='visible')void checkForAppUpdate();},15*60*1000);
}

async function init(){initEvents();void initDiagnostics();ui.appVersion.textContent=`v${APP_VERSION} · build ${BUILD_ID}`;setupServiceWorker();updateClock();setInterval(updateClock,15000);updateNetwork();try{setSignal('Loading Singapore road names…','warn');const response=await fetch('./data/roads.json');if(!response.ok)throw new Error(`Road data ${response.status}`);roadsData=await response.json();erpLookup.refreshRoads();let localData={roads:[]};try{if('DecompressionStream'in window){const compressed=await fetch('./data/local-roads.json.gz');if(!compressed.ok)throw new Error('Compressed road data unavailable');localData=await new Response(compressed.body.pipeThrough(new DecompressionStream('gzip'))).json();}else{const plain=await fetch('./data/local-roads.json');if(!plain.ok)throw new Error('Local road data unavailable');localData=await plain.json();}}catch(error){const plain=await fetch('./data/local-roads.json');if(!plain.ok)throw new Error('Local road data unavailable');localData=await plain.json();}combinedData={...roadsData,localRoads:localData.roads||[]};tracker=new Tracker(combinedData);erpLookup.refreshRoads();refreshEndedDestination();const meta=roadsData.metadata||{};ui.coverageText.textContent=`Coverage includes ${new Set(roadList().map(r=>r.ref)).size} expressway references and ${(localData.roads||[]).length.toLocaleString()} additional road and ramp segments. Road names and speed are available beyond expressways; delta activates only on confirmed mainlines. Speed limits and exit locations may be missing or outdated. Missing or implausible speed tags use a clearly marked assumed 50 km/h reference. Pace delta starts only after confirmed mainline tracking.`;ui.sourceText.textContent=`Road data: ${meta.sourceAttribution||'© OpenStreetMap contributors'} · ${meta.license||'ODbL-1.0'}. ${meta.note||'Map data may be incomplete.'}`;dataReady=true;if(pendingDrive)launchPendingDrive();else if(!parkedConfirmed)setSignal('Ready · confirm while parked to continue');}catch(err){roadLoadFailed=true;pendingDrive=null;refreshSessionAction();console.error(err);setSignal('Road data unavailable · reload to retry','warn');}}
init();
