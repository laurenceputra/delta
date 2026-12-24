const MINUTE=60_000;
const DAY=1440*MINUTE;
const SGT=480*MINUTE;
const MIN_DRIVES=3;
const HALF_HOUR=30;
const CLOCK_MINUTES=1440;
const MAX_HOLDOUTS=20;

const median=values=>{
  const ordered=[...values].sort((a,b)=>a-b);
  const middle=(ordered.length-1)/2;
  return ordered[Math.floor(middle)];
};

function sgtMinute(at) {
  return ((at+SGT)%DAY+DAY)%DAY/MINUTE;
}

export function erpDayType(at,holidays=[]) {
  const date=new Date(at+SGT);
  const day=date.getUTCDay();
  return day===0 || day===6 || holidays.includes(date.toISOString().slice(0,10)) ? 'weekend or holiday' : 'weekday';
}

// Retain a single aligned weight vector. A tie selects an actual value, conservatively higher.
export function weightedValue(values,weights) {
  if (!weights || values.length!==weights.length || values.some(value=>!Number.isFinite(value))) return null;
  const sorted=values.map((value,index)=>({value,weight:weights[index]})).sort((a,b)=>a.value-b.value);
  let running=0;
  for (const {value,weight} of sorted) {
    running+=weight;
    if (running>0.5+1e-12) return value;
  }
  return sorted.at(-1)?.value ?? null;
}

export function estimateDriveTimings(readings,{targetAt,...options}={}) {
  return prepareDriveTimings(readings,options)(targetAt);
}

export function prepareDriveTimings(readings,{asOf,holidays=[],retentionDays=30}={}) {
  const seen=new Set();
  let dimensions;
  const eligible=readings.filter(sample=>{
    if (!sample.driveId || seen.has(sample.driveId) || !Number.isFinite(sample.anchorAt) ||
        !Number.isFinite(sample.completedAt) || sample.anchorAt>sample.completedAt ||
        sample.completedAt>asOf || asOf-sample.completedAt>retentionDays*DAY ||
        !Array.isArray(sample.offsetsSeconds) || !sample.offsetsSeconds.length ||
        sample.offsetsSeconds.some(value=>!Number.isFinite(value) || value<0) ||
        (dimensions!=null && sample.offsetsSeconds.length!==dimensions)) return false;
    seen.add(sample.driveId);
    dimensions=sample.offsetsSeconds.length;
    return true;
  });
  const dayTypes=new Map(eligible.map(sample=>[sample,erpDayType(sample.anchorAt,holidays)]));
  const cohorts=new Map();
  for (const sample of eligible) {
    const day=dayTypes.get(sample);
    if (!cohorts.has(day)) cohorts.set(day,[]);
    cohorts.get(day).push(sample);
  }
  const minuteOf=new Map(eligible.map(sample=>[sample,sgtMinute(sample.anchorAt)]));
  const ageWeight=new Map(eligible.map(sample=>[sample,2**(-(asOf-sample.completedAt)/DAY/30)]));
  const preparedByCohort=new Map();
  const minuteDistance=(a,b)=>Math.min(Math.abs(a-b),CLOCK_MINUTES-Math.abs(a-b));

  function prepareRobustSamples(samples,comparable) {
    if (preparedByCohort.has(samples)) return preparedByCohort.get(samples);

    const columns=samples[0].offsetsSeconds.map((_,index)=>samples.map(sample=>sample.offsetsSeconds[index]));
    const points=new Map();
    function influence(reference) {
      const centres=columns.map((_,index)=>median(reference.map(sample=>sample.offsetsSeconds[index])));
      const thresholds=centres.map((centre,index)=>{
        const mad=median(reference.map(sample=>Math.abs(sample.offsetsSeconds[index]-centre)));
        return Math.max(15,centre*.15,3*1.4826*mad);
      });
      return samples.map(sample=>{
        const deviation=Math.max(1,...sample.offsetsSeconds.map((value,index)=>
          Math.abs(value-centres[index])/thresholds[index]));
        return 1/(deviation**2);
      });
    }
    let global;
    const factorsAt=minute=>{
      if (!points.has(minute)) {
        const nearby=comparable.filter(sample=>minuteDistance(minuteOf.get(sample),minute)<=HALF_HOUR);
        if (nearby.length>=MIN_DRIVES) points.set(minute,influence(nearby));
        else {
          global ??= influence(samples);
          points.set(minute,global);
        }
      }
      return points.get(minute);
    };
    const prepared={columns,factorsAt};
    if (samples===comparable) preparedByCohort.set(samples,prepared);
    return prepared;
  }

  return targetAt=>{
    if (!Number.isFinite(targetAt) || !Number.isFinite(asOf))
      return {samples:[],weights:null,day:null,sameDay:false,estimates:[]};
    const day=erpDayType(targetAt,holidays);
    const comparable=cohorts.get(day) ?? [];
    const targetMinute=sgtMinute(targetAt);
    const minutesFromTarget=sample=>minuteDistance(minuteOf.get(sample),targetMinute);
    const near=comparable.filter(sample=>minutesFromTarget(sample)<=HALF_HOUR);
    const nearby=comparable.filter(sample=>minutesFromTarget(sample)<=120);
    const mixed=eligible.filter(sample=>minutesFromTarget(sample)<=120);
    const [scope,samples]=[[near.length>=MIN_DRIVES?'near':'nearby',nearby],['mixed',mixed],['broad',eligible]]
      .find(([,group])=>group.length>=MIN_DRIVES) ?? ['insufficient',eligible];
    const sameDay=samples.every(sample=>dayTypes.get(sample)===day);
    if (samples.length<MIN_DRIVES) return {samples,weights:null,day,sameDay,scope,estimates:[]};

    const {columns,factorsAt}=prepareRobustSamples(samples,samples);
    const left=Math.floor(targetMinute/HALF_HOUR)*HALF_HOUR;
    const blend=(targetMinute-left)/HALF_HOUR;
    const lower=factorsAt(left), upper=factorsAt((left+HALF_HOUR)%CLOCK_MINUTES);
    const raw=samples.map((sample,index)=>{
      const dayWeight=dayTypes.get(sample)===day ? 1 : .25;
      const robust=lower[index]*(1-blend)+upper[index]*blend;
      return robust*ageWeight.get(sample)*dayWeight*2**(-minutesFromTarget(sample)/HALF_HOUR);
    });
    const sum=raw.reduce((total,value)=>total+value,0);
    const capped=raw.map(value=>Math.min(value,sum-value));
    const normalizer=capped.reduce((total,value)=>total+value,0);
    const weights=capped.map(value=>value/normalizer);
    const estimates=columns.map(values=>Math.round(values.reduce((total,value,index)=>total+value*weights[index],0)));
    const consistent=columns.every((values,index)=>Math.max(...values)-Math.min(...values)<=Math.max(150,estimates[index]*.35));
    const confidence=(scope==='near' || scope==='nearby') && consistent ?
      scope==='near' && near.length>=5 ? 'high' : 'moderate' : 'low';
    return {samples,weights,day,sameDay,scope,confidence,estimates};
  };
}

// Replay starts at each held-out anchor. The estimator's asOf gate excludes drives still in progress then.
export function validateDriveTimings(readings,{asOf=Infinity,retentionDays=30,holidays,learnedAfter=0}={}) {
  const seen=new Set();
  const ordered=readings.filter(sample=>sample.driveId && Number.isFinite(sample.anchorAt) &&
      Number.isFinite(sample.completedAt) && sample.anchorAt<sample.completedAt && sample.completedAt<=asOf &&
      (!Number.isFinite(asOf) || asOf-sample.completedAt<=retentionDays*DAY) &&
      Array.isArray(sample.offsetsSeconds) && sample.offsetsSeconds.at(-1)>0 &&
      sample.anchorAt+sample.offsetsSeconds.at(-1)*1000<=sample.completedAt &&
      sample.offsetsSeconds.every((seconds,index)=>Number.isFinite(seconds) && seconds>=0 &&
        (!index || seconds>sample.offsetsSeconds[index-1])) && sample.anchorAt>=learnedAfter)
    .sort((a,b)=>a.anchorAt-b.anchorAt)
    .filter(sample=>{
      if (seen.has(sample.driveId)) return false;
      seen.add(sample.driveId);
      return true;
    });
  const middleValue=values=>{
    const ordered=[...values].sort((a,b)=>a-b);
    const mid=(ordered.length-1)/2;
    return (ordered[Math.floor(mid)]+ordered[Math.ceil(mid)])/2;
  };
  const mean=values=>values.length ? values.reduce((sum,value)=>sum+value,0)/values.length : null;
  const errors=[], baselineErrors=[];
  for (const sample of ordered.slice(-MAX_HOLDOUTS)) {
    const estimate=estimateDriveTimings(ordered.filter(prior=>prior.anchorAt<sample.anchorAt &&
      prior.offsetsSeconds.length===sample.offsetsSeconds.length),
    {targetAt:sample.anchorAt,asOf:sample.anchorAt,retentionDays,holidays});
    if (!estimate.weights) continue;
    const actual=sample.offsetsSeconds.at(-1);
    errors.push(Math.abs(estimate.estimates.at(-1)-actual));
    baselineErrors.push(Math.abs(middleValue(estimate.samples.map(prior=>prior.offsetsSeconds.at(-1)))-actual));
  }
  return {count:errors.length,typicalError:errors.length>=MIN_DRIVES ? middleValue(errors) : null,
    meanError:mean(errors),baselineMeanError:mean(baselineErrors)};
}
