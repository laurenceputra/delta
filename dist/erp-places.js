import { approximateOrigin, departurePlaces, materiallyMovedPlace, originZone, savedPlaceOverlaps } from './erp-origins.js';
import { sgtParts } from './erp-journeys.js';

const svgNamespace='http://www.w3.org/2000/svg';
const START={latitude:1.32,longitude:103.82,accuracy:1};
const SINGAPORE={south:1.15,north:1.5,west:103.55,east:104.12};

function element(tag,text,className) {
  const item=document.createElement(tag);
  if (text) item.textContent=text;
  if (className) item.className=className;
  return item;
}

function action(text,run) {
  const item=element('button',text,'lookup-action');
  item.type='button';
  item.addEventListener('click',run);
  return item;
}

function labelled(label,control) {
  const group=element('label',null,'place-field');
  group.append(element('span',label),control);
  return group;
}

function mapPoint(latitude,longitude) {
  return approximateOrigin({latitude:Math.max(SINGAPORE.south,Math.min(latitude,SINGAPORE.north)),
    longitude:Math.max(SINGAPORE.west,Math.min(longitude,SINGAPORE.east)),accuracy:1});
}

const CELL = .005;
const MAX_ROAD_DISTANCE = 150;
const cell = coordinate => Math.floor(coordinate/CELL);

export function createPlaceRoads(getRoads) {
  let source, indexed=[], streets=new Map();
  function bounds() {
    const data=getRoads();
    if (source===data) return indexed;
    source=data;
    streets=new Map();
    const mainlines=new Set(data?.roads ?? []);
    indexed=[...mainlines,...(data?.localRoads ?? [])].flatMap(road=>{
      if (!road.coordinates?.length) return [];
      let west=Infinity,east=-Infinity,south=Infinity,north=-Infinity;
      for (const [lon,lat] of road.coordinates) {
        west=Math.min(west,lon);east=Math.max(east,lon);south=Math.min(south,lat);north=Math.max(north,lat);
      }
      const entry={road,west,east,south,north};
      if (!mainlines.has(road) && road.name?.trim() && !/^unnamed\b/i.test(road.name) && !road.expressway &&
          !/^(motorway|trunk)$|_link$/.test(road.highway ?? '') && road.coordinates.length>1) {
        for (let x=cell(west);x<=cell(east);x++) for (let y=cell(south);y<=cell(north);y++) {
          const key=x+','+y;
          if (!streets.has(key)) streets.set(key,[]);
          streets.get(key).push(entry);
        }
      }
      return [entry];
    });
    return indexed;
  }
  function label(point) {
    if (!point) return null;
    bounds();
    const {latitude,longitude,accuracy}=point;
    const reach=Math.min(MAX_ROAD_DISTANCE,Math.max(60,accuracy+40));
    const margin=reach/110000;
    const candidates=new Set();
    for (let x=cell(longitude-margin);x<=cell(longitude+margin);x++)
      for (let y=cell(latitude-margin);y<=cell(latitude+margin);y++)
        for (const entry of streets.get(x+','+y) ?? []) candidates.add(entry);
    let best=reach, name=null;
    const lonScale=111200*Math.cos(latitude*Math.PI/180);
    for (const {road,west,east,south,north} of candidates) {
      if (east<longitude-margin || west>longitude+margin || north<latitude-margin || south>latitude+margin) continue;
      for (let i=1;i<road.coordinates.length;i++) {
        const [lon,lat]=road.coordinates[i-1], [nextLon,nextLat]=road.coordinates[i];
        const x=(lon-longitude)*lonScale, y=(lat-latitude)*111200;
        const dx=(nextLon-lon)*lonScale, dy=(nextLat-lat)*111200;
        const t=Math.max(0,Math.min(1,-(x*dx+y*dy)/(dx*dx+dy*dy || 1)));
        const distance=Math.hypot(x+t*dx,y+t*dy);
        if (distance<best || distance===best && name && road.name<name) {
          best=distance;
          name=road.name;
        }
      }
    }
    return name ? 'Near '+name : null;
  }
  return {bounds,label};
}

export function createSavedPlaces(root, recent, roadIndex) {
  let place=null, viewport=null, span=1800, draftToken=0, listNotice='';
  const roads=roadIndex.bounds;
  const cancel=()=>{draftToken++;place=null;};
  const eraseTransient=()=>{cancel();listNotice='';viewport=null;span=1800;};
  function begin(zone,recorded) {
    cancel();
    listNotice='';
    place=zone ? {...zone,center:zone,source:'Saved place'} : {name:'',radius:250,center:null};
    if (recorded && !zone) Object.assign(place,{center:recorded.center,
      name:roadIndex.label(recorded.center)?.slice(0,48) ?? '',radius:Math.max(250,Math.ceil(recorded.center.accuracy*2/50)*50),source:recorded.endpoint==='destination' ? 'Approximate recorded ending area' : 'Approximate recorded starting area'});
    if (recorded) place.recorded=recorded;
    viewport=place.center || START;
    span=1800;
    draw();
    root.querySelector('#placeName')?.focus({preventScroll:true});
    root.scrollTop=0;
  }
  function drawList() {
    const settings=recent.settings();
    if (listNotice) {
      const notice=element('p',listNotice);notice.setAttribute('role','status');root.append(notice);
    }
    root.append(element('p','Saved places identify where journeys start or end. Approximate coordinates stay on this device.'));
    if (!settings.origins) {
      root.append(element('p','Starting location collection is off. Saved places are kept.'),
        action(settings.originsConfigured?'Resume starting location collection':'Allow approximate starting locations',
          ()=>{if(!recent.configure({origins:true}))listNotice='Could not save this preference.';draw();root.querySelector('#placeLearningChoice')?.focus();}));
    } else {
      const choice=element('select');
      choice.id='placeLearningChoice';
      for (const [value,label] of [['none','No origin zone'],['auto','Automatic starting areas'],...settings.zones.map(zone=>[zone.id,zone.name])])
        choice.append(new Option(label,value));
      choice.value=settings.selected;
      choice.addEventListener('change',()=>{
        listNotice=recent.configure({selected:choice.value})?'':'Could not save this starting area.';
        draw();root.querySelector('#placeLearningChoice')?.focus();
      });
      root.append(labelled('Starting area for future drives',choice));
    }
    if (settings.origins || settings.destinations) root.append(action('Add saved place',()=>begin()));
    for (const zone of settings.zones) {
      const card=element('article',null,'journey-card saved-place');
      card.append(element('strong',zone.name),element('small',zone.radius+' m radius'));
      card.append(action('Edit '+zone.name,()=>begin(zone)));
      root.append(card);
    }
    if (!settings.zones.length) root.append(element('p','No saved places yet.'));
  }
  function drawMap(container, radius, choose) {
    const svg=document.createElementNS(svgNamespace,'svg');
    svg.setAttribute('viewBox','0 0 320 200');
    svg.setAttribute('role','img');
    svg.setAttribute('aria-label','Local street map with the selected place and radius');
    svg.classList.add('place-map');
    const size=span/320;
    const pixels=(lat,lon)=>[160+(lon-viewport.longitude)*111200/size,100-(lat-viewport.latitude)*111200/size];
    const node=(tag,attributes,text)=>{
      const child=document.createElementNS(svgNamespace,tag);
      for (const [key,value] of Object.entries(attributes)) child.setAttribute(key,value);
      if (text) child.textContent=text;
      svg.append(child);
      return child;
    };
    const labels=new Set(), rectangles=[], streetLabels=[];
    const latSpan=100*size/111200, lonSpan=160*size/111200;
    for (const {road,west,east,south,north} of roads()) {
      if (east<viewport.longitude-lonSpan || west>viewport.longitude+lonSpan ||
          north<viewport.latitude-latSpan || south>viewport.latitude+latSpan) continue;
      const points=road.coordinates.map(([lon,lat])=>pixels(lat,lon));
      if (points.every(([x])=>x<0) || points.every(([x])=>x>320) ||
          points.every(([,y])=>y<0) || points.every(([,y])=>y>200)) continue;
      node('polyline',{points:points.map(point=>point.join(',')).join(' '),class:road.ref?'place-expressway':'place-street'});
      if (road.name && !labels.has(road.name) && streetLabels.length<10) {
        const width=Math.ceil(road.name.length*6.4);
        const candidates=points.flatMap(([x,y])=>[[x,y-5],[x,y+13]]);
        const fit=candidates.find(([x,y])=>x>=6 && x+width<=314 && y>=14 && y<=192 &&
          rectangles.every(rect=>x>=rect.right+5 || x+width+5<=rect.left ||
            y-11>=rect.bottom+3 || y+5<=rect.top));
        if (fit) {
          const [x,y]=fit;
          labels.add(road.name);
          rectangles.push({left:x,right:x+width,top:y-11,bottom:y+2});
          streetLabels.push({x,y,text:road.name});
        }
      }
    }
    if (place.center) {
      const [cx,cy]=pixels(place.center.latitude,place.center.longitude);
      node('circle',{cx,cy,r:radius/size,class:'place-zone-area'});
      node('circle',{cx,cy,r:5,class:'place-pin'});
    }
    for (const {x,y,text} of streetLabels) node('text',{x,y,class:'place-map-label'},text);
    svg.addEventListener('click',event=>{
      const rect=svg.getBoundingClientRect();
      const x=(event.clientX-rect.left)*320/rect.width, y=(event.clientY-rect.top)*200/rect.height;
      choose(mapPoint(viewport.latitude+(100-y)*size/111200,viewport.longitude+(x-160)*size/111200),'Map pin',false);
    });
    container.replaceChildren(svg);
  }
  function drawForm() {
    const name=element('input'), radius=element('input'), search=element('input');
    name.id='placeName';name.maxLength=48;name.value=place.name;
    radius.id='placeRadius';radius.type='number';radius.min=100;radius.max=2000;radius.step=1;radius.value=place.radius;
    search.type='search';
    const gpsStatus=element('p',null,'place-error');
    const status=element('p',null,'place-error');
    gpsStatus.id='placeStatus';gpsStatus.setAttribute('role','status');
    status.setAttribute('role','status');
    const nameError=element('p',null,'place-error'),radiusError=element('p',null,'place-error');
    nameError.id='placeNameError';radiusError.id='placeRadiusError';
    name.setAttribute('aria-describedby',nameError.id);radius.setAttribute('aria-describedby',radiusError.id);
    const warning=element('p',null,'place-warning');warning.setAttribute('role','status');
    const map=element('div');
    const info=element('p',null,'place-preview-caption');
    info.setAttribute('aria-live','polite');
    const update=()=>{
      const meters=radius.valueAsNumber;
      const overlap=place.center && Number.isFinite(meters) ?
        savedPlaceOverlaps(recent.settings().zones,place.center,meters,place.id) : [];
      const previous=place.id && recent.settings().zones.find(zone=>zone.id===place.id);
      const moving=previous && place.center && materiallyMovedPlace(previous,place.center);
      warning.textContent=[
        overlap.length ? 'Overlaps '+overlap.map(zone=>zone.name).join(', ')+
          '. Starts and ends in overlapping areas may remain unassigned.' : '',
        moving ? 'Moving this place will unlink earlier starts and ends from it. Crossing history is kept.' : '',
      ].filter(Boolean).join(' ');
      info.textContent=place.center ? place.source+' · '+(Number.isFinite(meters)?meters+' m radius':'Set a radius') :
        'Choose the pin location to preview its area.';
      drawMap(map,Number.isFinite(meters)?meters:0,choose);
      return overlap;
    };
    const choose=(center,source,recenter=true)=>{
      if (gps.disabled) {draftToken++;gps.disabled=false;}
      place.center=center;place.source=source;place.overlapConfirmed=false;
      if(recenter) {viewport=center;span=Math.max(span,radius.valueAsNumber*3.5 || 0);}
      status.textContent='';gpsStatus.textContent='';
      update();
    };
    const gps=action('Use current GPS',()=>{
      const token=++draftToken;
      if(!navigator.geolocation) {gpsStatus.textContent='Current GPS is unavailable. Choose a map pin instead.';return;}
      gps.disabled=true;
      gpsStatus.textContent='Finding current GPS…';
      navigator.geolocation.getCurrentPosition(({coords})=>{
        if(token!==draftToken || !root.contains(gps)) return;
        gps.disabled=false;
        const center=approximateOrigin(coords);
        if (!center) {gpsStatus.textContent='GPS is too uncertain. Move into the open or choose a map pin.';return;}
        const suggested=Math.max(150,Math.ceil(center.accuracy*2/50)*50);
        radius.value=place.radius=suggested;
        choose(center,'GPS ±'+Math.ceil(coords.accuracy)+' m · suggested radius '+suggested+' m');
      },()=>{
        if(token!==draftToken || !root.contains(gps)) return;
        gps.disabled=false;
        gpsStatus.textContent='Current GPS is unavailable. You can place the pin on the map.';
      },{enableHighAccuracy:true,maximumAge:0,timeout:12_000});
    });
    const choices=element('div',null,'place-options');
    search.addEventListener('input',()=>{
      choices.replaceChildren();
      const query=search.value.trim().toLowerCase();
      if(query.length<2) return;
      const matching=new Map();
      for(const {road} of roads()) {
        if(matching.size>=6) break;
        if(road.name?.toLowerCase().includes(query) && road.coordinates?.length && !matching.has(road.name))
          matching.set(road.name,road);
      }
      for(const [label,road] of matching) choices.append(action(label,()=>{
        const [lon,lat]=road.coordinates[Math.floor(road.coordinates.length/2)];
        choose(mapPoint(lat,lon),'Map pin near '+label);choices.replaceChildren();
      }));
      if(!matching.size) choices.append(element('p','No matching street in the local map.'));
    });
    const move=(dx,dy)=>choose(mapPoint((place.center ?? viewport).latitude+dy*span/4/111200,
      (place.center ?? viewport).longitude+dx*span/4/111200),'Map pin');
    const mapTools=element('div',null,'place-map-tools');
    for (const [label,x,y] of [['Move pin north',0,1],['Move pin south',0,-1],['Move pin west',-1,0],['Move pin east',1,0]])
      mapTools.append(action(label,()=>move(x,y)));
    for (const [label,factor] of [['Zoom in',.5],['Zoom out',2]])
      mapTools.append(action(label,()=>{span=Math.max(250,Math.min(14400,span*factor));update();}));
    const prior=departurePlaces(recent.planningHistory());
    const source=element('div',null,'place-options');
    source.append(gps,gpsStatus);
    if (prior.length) {
      const history=element('select');history.append(new Option('Choose a prior departure',''));
      for (const group of prior) history.append(new Option((roadIndex.label(group.center) ?? 'Approximate starting area')+' · '+sgtParts(group.at).date+' · '+group.samples.length+
        (group.samples.length===1?' departure':' nearby departures'),group.id));
      history.addEventListener('change',()=>{
        const group=prior.find(item=>item.id===history.value);
        if(group) choose(group.center,'Approximate prior departure');
      });
      source.append(labelled('Use a recorded starting area',history));
    } else source.append(element('small','No eligible approximate departures yet.'));
    const presets=element('div',null,'place-options');
    for(const value of [150,250,500]) presets.append(action(value+' m',()=>{radius.value=value;
      radius.dispatchEvent(new Event('input'));}));
    radius.addEventListener('input',()=>{place.radius=radius.valueAsNumber;place.overlapConfirmed=false;
      radiusError.textContent='';radius.removeAttribute('aria-invalid');
      if (Number.isFinite(place.radius)) span=Math.max(span,Math.min(7000,place.radius*3.5));
      update();});
    name.addEventListener('input',()=>{place.name=name.value;nameError.textContent='';name.removeAttribute('aria-invalid');});
    const save=action('Save place',()=>{
      status.textContent='';
      if (!name.value.trim()) {nameError.textContent='Enter a place name.';name.setAttribute('aria-invalid','true');name.focus();return;}
      if (!Number.isInteger(radius.valueAsNumber) || radius.valueAsNumber<100 || radius.valueAsNumber>2000) {
        radiusError.textContent='Enter a whole number from 100 to 2,000 m.';radius.setAttribute('aria-invalid','true');radius.focus();return;
      }
      if (!place.center) {status.textContent='Choose a starting location before saving.';return;}
      update();
      if (place.recorded?.center) {
        const id=place.id ?? 'new';
        const zones=[...recent.settings().zones.filter(zone=>zone.id!==id),
          {...place.center,id,radius:radius.valueAsNumber}];
        if (originZone(zones,place.recorded.center)!==id || place.id && materiallyMovedPlace(place,place.center)) {
          status.textContent='Adjust the pin or radius so the recorded area fits inside this place alone.';
          return;
        }
      }
      if (warning.textContent && !place.overlapConfirmed) {place.overlapConfirmed=true;
        status.textContent='Review the notice above. Select Save again to keep this place.';return;}
      if (!recent.saveZone({id:place.id,name:name.value,radius:radius.valueAsNumber,center:place.center,recorded:place.recorded})) {
        status.textContent='This place could not be saved.';return;
      }
      listNotice='Place saved.';cancel();draw();root.scrollTop=0;
    });
    const footer=element('div',null,'place-options');
    save.classList.add('place-save');footer.append(save,action('Cancel',()=>{cancel();draw();root.scrollTop=0;}));
    const form=element('section',null,'place-form');
    form.append(element('h2',place.id?'Edit saved place':'Add saved place'),labelled('Place name',name),nameError,
      source,labelled('Find a street',search),choices,map,info,mapTools,labelled('Radius (m)',radius),radiusError,
      presets,warning,footer,status);
    if (place.recorded) footer.before(element('p',place.recorded.endpoint==='origin' ?
      'Saving links this start and compatible nearby recorded starts to this place.' :
      'Saving links this ending area and compatible nearby recorded endings to this place.','place-preview-caption'));
    if (place.id) {
      const remove=action('Delete saved place',()=>{
        if(!window.confirm('Delete this saved place and remove its links from past drives? Saved journeys and travel times remain. You can choose another starting place for an affected journey.')) return;
        if (!recent.deleteZone(place.id)) {status.textContent='Could not delete this place on this device.';return;}
        listNotice='Saved place deleted.';cancel();draw();root.scrollTop=0;
      });
      remove.classList.add('place-delete');form.append(remove);
    }
    root.append(form);
    update();
  }
  function draw() {
    root.replaceChildren();
    if (place) drawForm();
    else drawList();
  }
  function openRecorded(drive,endpoint) {
    const settings=recent.settings();
    const center=drive[endpoint];
    const linked=settings.zones.find(zone=>zone.id===drive[endpoint==='origin'?'zoneId':'destinationZoneId']);
    if (linked) begin(linked);
    else if (center) begin(settings.zones.find(zone=>zone.id===originZone(settings.zones,center)),
      {id:drive.id,endpoint,center});
  }
  return {draw,cancel,eraseTransient,openRecorded};
}
