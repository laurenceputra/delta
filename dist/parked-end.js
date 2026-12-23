const SAMPLE_GAP_MS = 5000;
const PARKED_MS = 15 * 60_000;
const COUNTDOWN_MS = 60_000;
const RETURN_MS = 30 * 60_000;

function moved(a,b) {
  const metres = 111_200 * Math.hypot(
    b.latitude-a.latitude,
    (b.longitude-a.longitude)*Math.cos(a.latitude*Math.PI/180)
  );
  return metres > Math.max(12,a.accuracy+b.accuracy);
}

export class ParkedEnd {
  constructor() { this.reset(); }

  reset() {
    this.drivingSince=this.lastAt=this.movingSince=null;
    this.stationary=this.countdown=null;
    this.movingSamples=0;
    this.observedMs=0;
    this.parkedDurationMs=null;
    this.continuous=false;
    this.returnPending=this.returnPrompt=this.dismissed=false;
  }

  interrupt(breakContinuity=true) {
    this.stationary=this.countdown=this.movingSince=null;
    this.movingSamples=0;
    this.returnPrompt=false;
    this.parkedDurationMs=null;
    if (breakContinuity) this.continuous=false;
  }

  deferWarning() {
    this.countdown=null;
    this.returnPrompt=false;
  }

  cancel() {
    this.interrupt();
    this.returnPending=false;
    this.dismissed=true;
  }

  tick(now) {
    if (this.lastAt!=null && now-this.lastAt>SAMPLE_GAP_MS) this.interrupt();
    if (this.returnPrompt) return {returning:true};
    if (this.countdown!=null) return {seconds:Math.max(1,Math.ceil((this.countdown-now)/1000))};
    return null;
  }

  observe(fix, parkable, mayWarn=true) {
    const {at,speed}=fix;
    const gap=at-(this.lastAt ?? at);
    if (this.lastAt!=null && gap<=0) return false;
    if (gap>SAMPLE_GAP_MS) this.interrupt();
    if (gap>=RETURN_MS && this.drivingSince!=null) {
      this.returnPending=true;
      this.dismissed=false;
    }
    this.lastAt=at;
    if (this.drivingSince!=null && this.continuous && !this.stationary) this.observedMs+=gap;
    this.continuous=true;

    if (speed>1 || this.stationary && moved(this.stationary,fix)) {
      const movingSince=this.movingSince, movingSamples=this.movingSamples;
      this.interrupt(false);
      this.returnPending=this.dismissed=false;
      if (speed>=10) {
        this.movingSince=movingSince ?? at;
        this.movingSamples=movingSamples+1;
        if (this.drivingSince==null && this.movingSamples>=3 && at-this.movingSince>=5000) {
          this.drivingSince=this.movingSince;
          this.observedMs=at-this.drivingSince;
        }
      }
      return false;
    }
    if (this.drivingSince==null || this.dismissed || !parkable) {
      this.interrupt(false);
      return false;
    }

    this.movingSince=null;
    this.movingSamples=0;
    this.stationary ??= fix;
    this.parkedDurationMs ??= this.observedMs;
    const stoppedFor=at-this.stationary.at;
    if (!mayWarn) {this.deferWarning();return false;}
    if (this.returnPending) {
      if (stoppedFor>=3000) this.returnPrompt=true;
      return false;
    }
    if (stoppedFor>=PARKED_MS) this.countdown ??= at+COUNTDOWN_MS;
    return this.countdown!=null && at>=this.countdown;
  }
}
