const MINUTE=60_000;
const DAY=1440*MINUTE;
const SGT=480*MINUTE;
const MIN_DRIVES=3;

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

export function estimateDriveTimings(readings,{targetAt,asOf,holidays=[],retentionDays=30}={}) {
  if (!Number.isFinite(targetAt) || !Number.isFinite(asOf)) return {samples:[],weights:null,day:null,sameDay:false,estimates:[]};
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
  const day=erpDayType(targetAt,holidays);
  const comparable=eligible.filter(sample=>erpDayType(sample.anchorAt,holidays)===day);
  const sameDay=comparable.length>=MIN_DRIVES;
  const targetMinute=sgtMinute(targetAt);
  const minutesFromTarget=sample=>{
    const minutes=Math.abs(sgtMinute(sample.anchorAt)-targetMinute);
    return Math.min(minutes,1440-minutes);
  };
  const samples=sameDay?comparable:eligible.filter(sample=>
    erpDayType(sample.anchorAt,holidays)===day || minutesFromTarget(sample)<=120);
  if (samples.length<MIN_DRIVES) return {samples,weights:null,day,sameDay,estimates:[]};

  const columns=samples[0].offsetsSeconds.map((_,index)=>samples.map(sample=>sample.offsetsSeconds[index]));
  const centres=columns.map(median);
  const thresholds=columns.map((values,index)=>{
    const centre=centres[index];
    const mad=median(values.map(value=>Math.abs(value-centre)));
    return Math.max(15,centre*.15,3*1.4826*mad);
  });
  const raw=samples.map(sample=>{
    const nearby=minutesFromTarget(sample);
    const dayWeight=erpDayType(sample.anchorAt,holidays)===day ? 1 : .25;
    const ageDays=(asOf-sample.completedAt)/DAY;
    const deviation=Math.max(1,...sample.offsetsSeconds.map((value,index)=>
      Math.abs(value-centres[index])/thresholds[index]));
    return dayWeight*2**(-ageDays/30-nearby/30)/(deviation**2);
  });
  const sum=raw.reduce((total,value)=>total+value,0);
  const capped=raw.map(value=>Math.min(value,sum-value));
  const normalizer=capped.reduce((total,value)=>total+value,0);
  const weights=capped.map(value=>value/normalizer);
  return {samples,weights,day,sameDay,estimates:columns.map(values=>Math.round(values.reduce((total,value,index)=>total+value*weights[index],0)))};
}
