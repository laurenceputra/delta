// Route definitions use stable map IDs and ordered road references.
export function driveCompletion(drive) {
  if (drive.completion!=null) return drive.completion;
  if (drive.endReason==='gps-gap') return 'partial';
  if (['page-exit','mode-change'].includes(drive.endReason)) return 'incomplete';
  return null;
}
export const finishedDrive = drive => [null,'finished'].includes(driveCompletion(drive));
export function journeyRoutes(journey) {
  return [
    { ...journey, routeId:journey.routeId ?? journey.id+':primary', routeName:journey.routeName ?? 'Primary route',
      originZone:journey.originZone ?? '', entrance:journey.entrance ?? '', checkpoints:journey.checkpoints ?? [] },
    ...(journey.alternatives ?? []).map(route=>({...route,id:journey.id,name:journey.name,vehicle:route.vehicle ?? journey.vehicle,checkpoints:route.checkpoints ?? []})),
  ];
}

function orderedSubsequence(required, observed) {
  let i=0;
  for (const value of observed) if (value===required[i]) i++;
  return i===required.length;
}

export function routeCandidates(routes, drive, complete=false) {
  const gantries=drive.events.map(event=>event.id);
  const evidence=drive.routeEvidence ?? {};
  return routes.flatMap(route=>{
    if (drive.vehicle && route.vehicle && drive.vehicle!==route.vehicle) return [];
    if (gantries.length>route.gantries.length || gantries.some((id,index)=>id!==route.gantries[index])) return [];
    if (complete && gantries.length!==route.gantries.length) return [];
    const checks=[
      [route.originZone,drive.zoneId],
      [route.entrance,evidence.entrance],
    ];
    if (checks.some(([expected,observed])=>expected && observed && expected!==observed)) return [];
    const checkpoints=route.checkpoints ?? [];
    const observed=evidence.checkpoints ?? [];
    const checkpointsProven=orderedSubsequence(checkpoints,observed);
    const proven=checks.every(([expected,observed])=>!expected || expected===observed) && checkpointsProven;
    return [{route,proven,checkpointsProven}];
  });
}

export function canAssignJourneyRoute(route, drive) {
  return (!drive.vehicle || !route.vehicle || drive.vehicle===route.vehicle) &&
    route.gantries.length===drive.events.length && drive.events.every((event,index)=>event.id===route.gantries[index]);
}

export function resolveJourneyRoute(journeys, drive, options) {
  if (drive.excluded) return {status:'excluded'};
  const matches=journeys.filter(journey=>!journey.learningDisabled ||
    drive.routeAssignment?.journeyId===journey.id).map(journey=>({...matchJourneyRoute(journey,drive,options),journey}));
  const eligible=matches.filter(match=>match.status!=='unmatched');
  if (eligible.length===1) return eligible[0];
  return {status:eligible.length ? 'ambiguous' : 'unmatched'};
}

export function matchJourneyRoute(journey, drive, {complete=true}={}) {
  if (drive.excluded) return {status:'excluded'};
  const routes=journeyRoutes(journey);
  if (drive.routeAssignment) {
    const assignment=drive.routeAssignment;
    const route=assignment.journeyId===journey.id && routes.find(candidate=>candidate.routeId===assignment.routeId &&
      canAssignJourneyRoute(candidate,drive));
    return route ? {status:'matched',route,source:'manual'} : {status:'unmatched'};
  }
  if (drive.routeEvidence?.conflict) return {status:'ambiguous'};
  const candidates=routeCandidates(routes,drive,complete);
  const defaults=candidates.filter(({route})=>route.routeId===routes[0].routeId &&
    !route.originZone && !route.entrance && !route.checkpoints.length);
  const specific=candidates.filter(candidate=>!defaults.includes(candidate));
  let eligible=complete && specific.some(candidate=>candidate.proven) ? specific : candidates;
  if (complete && !drive.routeEvidence?.checkpointGap && eligible.some(candidate=>
    candidate.proven && candidate.route.checkpoints.length)) eligible=eligible.filter(candidate=>candidate.checkpointsProven);
  if (eligible.length===1 && eligible[0].proven)
    return {status:'matched',route:eligible[0].route,source:'observed'};
  return {status:candidates.length ? 'ambiguous' : 'unmatched'};
}

export const PENDING_ENTRANCE_MS=120_000;

export function recordRouteEvidence(evidence, progress, tracker, state, fix) {
  if (fix.timestamp-progress.pendingEntrance?.at>PENDING_ENTRANCE_MS) delete progress.pendingEntrance;
  if (state.candidateRoad) return false;
  const ramp=tracker.lastRampFix, transition=tracker.rampTransition;
  const destination=transition?.toRoadId;
  const finalLink=transition?.candidatePaths?.[0]?.linkIds?.at(-1);
  const unique=transition?.boundary && finalLink &&
    transition.candidatePaths.every(path=>path.kind==='joining' && path.toRoadId===destination &&
      path.linkIds.at(-1)===finalLink);
  let changed=false;
  const confirmedRamp=ramp?.time===fix.timestamp && fix.accuracy<=12 && ramp.match.distanceM<=8 &&
    transition?.confidence==='confirmed';
  const entranceId=destination+'|'+finalLink;
  const confirmedLocal=state.status==='local' && state.roadMatchStatus==='identified' &&
    (state.visualRoad ?? state.road)?.kind==='local';
  if (progress.pendingEntrance && (confirmedLocal || confirmedRamp &&
      (transition.classification!=='joining' || unique && entranceId!==progress.pendingEntrance.id))) {
    delete progress.pendingEntrance;
    if (!evidence.conflict) {evidence.conflict=true;changed=true;}
    return changed;
  }
  if (confirmedRamp && transition.classification==='joining' && unique && destination) {
    progress.pendingEntrance={id:entranceId,destination,at:fix.timestamp};
  }
  if (state.status!=='tracking' || state.provisional || state.confidence!=='high' || state.inTunnel) return changed;
  const road=tracker.byId.get(state.road?.id);
  if (!road?.ref || !road.chainId || state.visualRoad && state.road.id!==state.visualRoad.id &&
      tracker.byId.get(state.visualRoad.id)?.chainId!==road.chainId) return changed;
  const pending=progress.pendingEntrance;
  if (pending) {
    delete progress.pendingEntrance;
    const entrance=tracker.byId.get(pending.destination);
    const directionAgrees=!entrance?.travelDirection || !road.travelDirection ||
      entrance.travelDirection===road.travelDirection;
    const connected=entrance?.ref===road.ref && directionAgrees && (entrance.chainId===road.chainId ||
      tracker.forwardPath?.(entrance,road)?.every(segment=>segment.ref===road.ref && tracker.isMainline(segment)));
    if (connected && !evidence.entrance) {evidence.entrance=pending.id;changed=true;}
    else if ((!connected || evidence.entrance!==pending.id) && !evidence.conflict) {
      evidence.conflict=true;changed=true;
    }
  }
  const checkpoint=road.ref+' '+(road.travelDirection ?? road.direction ?? '');
  if (evidence.checkpoints.at(-1)!==checkpoint && evidence.checkpoints.length<24) {
    evidence.checkpoints.push(checkpoint);changed=true;
  }
  return changed;
}

// A new profile cannot take observations away from a previously saved profile.
export function conflictingJourneyIds(journey, journeys) {
  const routes=journeyRoutes(journey);
  return journeys.filter(other=>other.id!==journey.id && !other.learningDisabled &&
    journeyRoutes(other).some(candidate=>routes.some(route=>
      route.vehicle===candidate.vehicle && route.gantries.join(',')===candidate.gantries.join(',') &&
      (!route.originZone || !candidate.originZone || route.originZone===candidate.originZone) &&
      (!route.entrance || !candidate.entrance || route.entrance===candidate.entrance)
    ))).map(other=>other.id);
}

export function protectJourneyLearning(journey, journeys) {
  const previous=journeys.find(item=>item.id===journey.id);
  const existing=previous ? new Set(conflictingJourneyIds(previous,journeys)) : new Set();
  const conflict=conflictingJourneyIds(journey,journeys).some(id=>!existing.has(id));
  if (conflict) return {...journey,learningDisabled:true,timingSource:'manual'};
  if (journey.learningDisabled && journey.timingSource==='observed') return {...journey,timingSource:'manual'};
  return journey;
}
