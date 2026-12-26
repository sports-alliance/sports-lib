import type { SuuntoJSONRecord } from './suunto-source-values';
import { EventImporterSuuntoJSON } from './importer.suunto.json';
import { EventImporterSuuntoSML } from './importer.suunto.sml';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import type { ActivityInterface } from '../../../../activities/activity.interface';
import { activeRecordingSegments } from '../../../../activities/active-recording-timeline';
import { Activity } from '../../../../activities/activity';
import { ActivityTypes } from '../../../../activities/activity.types';
import { cloneActivity } from '../../../../activities/activity-lifecycle';
import { Creator } from '../../../../creators/creator';
import { EventImporterJSON } from '../json/importer.json';
import { measurementSupport } from '../../../utilities/native-measurement-support';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataHeartRateAvg } from '../../../../data/data.heart-rate-avg';
import { DataHeartRateMax } from '../../../../data/data.heart-rate-max';
import { DataIBI } from '../../../../data/data.ibi';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { DataPower } from '../../../../data/data.power';
import { DataStopEvent } from '../../../../data/data.stop-event';
import { DataStartEvent } from '../../../../data/data.start-event';
import { ActivityUtilities } from '../../../utilities/activity.utilities';
import { analyzeActivityRR } from '../../../utilities/activity-rr';
import { hasNativeRecording, isInternalStream } from '../../../../streams/stream-views';

const start = '2026-01-01T10:00:00.000125Z';
const time = (seconds: string) => `2026-01-01T10:00:${seconds}Z`;
const xmlSample = (clock: string, value: string) => `<Sample>${clock}${value}</Sample>`;

const xmlFixture = (samples: string[], rr = '', duration = 10) => `<sml><DeviceLog><Device><Name>Synthetic</Name><Info><HW>1</HW><SW>1</SW></Info></Device>
  <Header><DateTime>${start}</DateTime><Duration>${duration}</Duration><ActivityType>3</ActivityType></Header>${rr}
  <Samples>${samples.join('')}</Samples></DeviceLog></sml>`;

const options = (includeTypes?: string[]) => new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes, smooth: { altitudeSmooth: false } } });

function native(activity: ActivityInterface, type: string) {
  const stream = activity.getStream(type);

  if (!isInternalStream(stream) || !hasNativeRecording(stream)) throw new Error('Expected native SML recording');

  return stream;
}

it('normalizes intended capitalized pause states and retains independent UTC and elapsed clocks', async () => {
  const xml = xmlFixture([
    xmlSample(`<UTC>${start}</UTC>`, '<Power>200</Power><Latitude>0</Latitude><Longitude>0</Longitude>'),
    xmlSample('<Time>0.125125</Time>', '<Power>197</Power>'),
    xmlSample('<Time>0.125125</Time>', '<HR>2</HR>'),
    xmlSample('<Time>0.125125</Time>', '<Power>0</Power>'),
    xmlSample('<Time>1.0001</Time>', '<Events><Pause><State>True</State></Pause></Events>'),
    xmlSample('<Time>1.0006</Time>', '<Events><Pause><State>False</State></Pause></Events>'),
    xmlSample('<Time>2.000</Time>', '<Power>205</Power><Events><Pause><State>True</State></Pause></Events>'),
    xmlSample('<Time>3</Time>', '<Power>206</Power><Events><Pause><State>False</State></Pause></Events>'),
    xmlSample(`<UTC>${time('05.000125')}</UTC>`, '<Power>210</Power>')
  ], '<R-R><Data>500 3500</Data></R-R>', 5);

  const full=(await EventImporterSuuntoSML.getFromXML(xml, options())).getFirstActivity(), narrow=(await EventImporterSuuntoSML.getFromXML(xml,options([DataPower.type,DataIBI.type]))).getFirstActivity();
  const power=native(full,DataPower.type);
  expect(power.getSamples().map(s=>[s.time,s.value])).toEqual([[0.125,200],[125.25,197],[125.25,0],[2000.125,205],[3000.125,206],[5000.125,210]]);
  expect(power.getSamples()[0].evidence?.sourceClockTimeMs).toBe(0.125);
  expect(power.getSamples().map(s=>s.evidence?.sourceRecordId)).toEqual([0,1,3,6,7,8]);
  expect(power.getSamples().map(s=>s.evidence?.precisionMs)).toEqual([0.001,0.001,0.001,1,1000,0.001]);
  expect(native(narrow,DataPower.type).getSamples()).toEqual(power.getSamples());
  const events=full.getAllEvents().map(event=>[event.timestamp,event.getType()]);
  expect(events).toEqual([[1.000225,DataStopEvent.type],[1.000725,DataStartEvent.type],[2.000125,DataStopEvent.type],[3.000125,DataStartEvent.type]]);
  expect(narrow.getAllEvents().map(event=>[event.timestamp,event.getType()])).toEqual(events);
  const ibi=native(full,DataIBI.type);
  expect(ibi.getSamples().map(s=>[s.time,s.value])).toEqual([[500.125,500],[4000.125,3500]]);
  expect(native(narrow,DataIBI.type).getSamples()).toEqual(ibi.getSamples());
  expect(ibi.getSampledData({resolution:1000,fill:'previous'})).toEqual([500,null,null,null,3500]);
  expect(ibi.getSampledData({resolution:1000,fill:'linear'})).toEqual([500,null,null,null,3500]);
  expect(native(full,DataLatitudeDegrees.type).getSamples()[0].value).toBe(0);
  expect(native(full,DataLongitudeDegrees.type).getSamples()[0].value).toBe(0);
});

it.each(['TRUE','1','invalid'])('keeps unsupported XML pause representation invalid (%s)', async state=>{
  const xml=xmlFixture([xmlSample(`<UTC>${start}</UTC>`,'<Power>200</Power>'),xmlSample('<Time>1</Time>',`<Events><Pause><State>${state}</State></Pause></Events>`),
    xmlSample('<Time>2</Time>','<Events><Pause><State>False</State></Pause></Events>'),xmlSample('<Time>5</Time>','<Power>200</Power>')],'<R-R><Data>500 3500</Data></R-R>',6);

  for(const selection of [undefined,[DataIBI.type]]){
    const activity=(await EventImporterSuuntoSML.getFromXML(xml,options(selection))).getFirstActivity();
    expect(activity.getTimer()).toBeUndefined();
    expect(native(activity,DataIBI.type).getNativeTimingEvidence()?.discontinuities).toBeUndefined();
  }
});

it('preserves string and object Attributes, original timed batches and independent malformed records', async()=>{
  const sample=(timestamp:string,fields:SuuntoJSONRecord,stringify=false)=>({TimeISO8601:timestamp,Attributes:stringify?JSON.stringify({'suunto/sml':{Sample:fields}}):{'suunto/sml':{Sample:fields}}});
  const rr=(timestamp:string,values:(number|null|string)[],stringify=false)=>({UTC:timestamp, Attributes:stringify?JSON.stringify({'suunto/sml':{'R-R':{IBI:values}}}):{'suunto/sml':{'R-R':{IBI:values}}}});

  const data={Samples:[sample(start,{Events:[{Activity:{ActivityType:3}}],HR:1},true),rr(start,[500,null,500],true),
    {TimeISO8601:time('01.000125'),Attributes:'{invalid'}, sample(time('01.125125'),{Power:0}),
    rr(time('02.000375'),[500,500]),sample(time('03.000125'),{Events:[{Activity:{ActivityType:2}}],HR:2},true),
    sample(time('03.250125'),{Power:200,Events:[{Pause:{State:'True'}}]}),sample(time('04.000125'),{Events:[{Pause:{State:'False'}}]},true),
    rr(time('04.000375'),[500,500],true),sample(time('05.000125'),{Events:[{Lap:{Type:'Stop'}}]})]};

  const full=(await EventImporterSuuntoSML.getFromJSONString(JSON.stringify(data),options())).getActivities(), narrow=(await EventImporterSuuntoSML.getFromJSONString(JSON.stringify(data),options([DataIBI.type,DataPower.type,DataHeartRate.type]))).getActivities();
  expect(full).toHaveLength(2);
  expect(native(full[0],DataIBI.type).getSamples().map(s=>[s.time,s.value,s.validity])).toEqual([[500.125,500,'valid'],[500.125,null,'invalid'],[1000.125,500,'valid'],[2500.375,500,'valid'],[3000.375,500,'valid']]);
  expect(native(full[1],DataIBI.type).getSamples().map(s=>[s.time,s.value])).toEqual([[0.375,500],[1500.375,500],[2000.375,500]]);
  expect(native(full[1],DataPower.type).getSamples().map(s=>[s.time,s.value])).toEqual([[250.125,200]]);
  expect(native(full[0],DataPower.type).getSamples()[0].evidence?.sourceRecordId).toBe(3);
  expect(native(full[1],DataPower.type).getSamples()[0].evidence?.sourceRecordId).toBe(6);
  expect(native(full[1],DataIBI.type).getNativeTimingEvidence()?.discontinuities).toEqual([{start:250.125,end:1000.125}]);

  for(let i=0;i<2;i++){
    for(const type of [DataIBI.type,DataPower.type,DataHeartRate.type]){
      expect(native(narrow[i],type).getSamples()).toEqual(native(full[i],type).getSamples());
      expect(native(narrow[i],type).getNativeTimingEvidence()).toEqual(native(full[i],type).getNativeTimingEvidence());
    }
  }

  expect(analyzeActivityRR(full[0])?.summary.invalidIntervalCount).toBe(1);
  expect(analyzeActivityRR(full[1])?.summary.invalidIntervalCount).toBe(0);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(narrow[1]);
  expect(native(narrow[1],DataPower.type).getSamples()).toEqual(native(full[1],DataPower.type).getSamples());
});


it.each([false,true])('retains the qualifying IBI override threshold with fractional XML anchors (crossing=%s)', async crossing=>{
  const stop= crossing ? time('08.481000') : time('08.481125');

  const xml=xmlFixture([xmlSample(`<UTC>${start}</UTC>`,'<HR>1</HR>'),xmlSample(`<UTC>${stop}</UTC>`,'<HR>1.5</HR>')],
    `<R-R><Data>${Array(11).fill(771).join(' ')}</Data></R-R>`,8.481);

  const full=(await EventImporterSuuntoSML.getFromXML(xml,options())).getFirstActivity(), narrow=(await EventImporterSuuntoSML.getFromXML(xml,options([DataHeartRate.type]))).getFirstActivity();
  const hr=native(full,DataHeartRate.type);
  expect(hr.getSamples()).toEqual(native(narrow,DataHeartRate.type).getSamples());
  expect(hr.getSamples().every(sample=>sample.origin===(crossing?'recorded':'ibi-derived'))).toBe(true);
  expect(hr.getSamples()).toHaveLength(crossing?2:11);
  expect(native(full,DataIBI.type).getSamples().slice(-1)[0].time).toBe(8481.125);

  if(!crossing)expect(ActivityUtilities.getImportedSourceEvidence(full,DataHeartRate.type)?.samples.length).toBe(2);
});

it('keeps repeated XML pause observations idempotent and marks contradictory states at the same instant', async()=>{
  for(const conflicting of [false,true]){
    const xml=xmlFixture([xmlSample(`<UTC>${start}</UTC>`,'<Power>200</Power>'),
      xmlSample('<Time>1.000</Time>',`<Events><Pause><State>True</State></Pause><Pause><State>${conflicting?'False':'True'}</State></Pause></Events>`),
      xmlSample('<Time>3</Time>','<Events><Pause><State>False</State></Pause></Events>'),xmlSample('<Time>5</Time>','<Power>200</Power>')],'<R-R><Data>500 3500</Data></R-R>',6);

    const activity=(await EventImporterSuuntoSML.getFromXML(xml,options())).getFirstActivity();
    expect(native(activity,DataIBI.type).getNativeTimingEvidence()?.discontinuities).toEqual(conflicting?undefined:[{start:1000.125,end:3000.125}]);

    if(conflicting)expect(activity.getTimer()).toBeUndefined();
    else expect(activity.getTimer()?.getValue()).toBeCloseTo(3);
  }
});


it('imports a single explicitly timed XML measurement without extending its source timeline', async()=>{
  const xml=xmlFixture([xmlSample(`<UTC>${start}</UTC>`,'<Power>0</Power>')],'<R-R><Data>500</Data></R-R>',10);
  const activity=(await EventImporterSuuntoSML.getFromXML(xml,options([DataPower.type]))).getFirstActivity();
  expect(+activity.endDate).toBe(+activity.startDate);
  expect(native(activity,DataPower.type).getSamples().map(sample=>[sample.time,sample.value,sample.evidence?.sourceRecordId])).toEqual([[0.125,0,0]]);
});

it('uses an inner SML UTC clock when the outer envelope has no timestamp and rejects missing sensor rows', async()=>{
  const source=(value:SuuntoJSONRecord)=>({Attributes:{'suunto/sml':{Sample:value}}});

  const data={Samples:[source({UTC:start,Events:[{Activity:{ActivityType:3}}],HR:2}),source({UTC:time('01.250125'),Power:0}),
    source({UTC:time('02.000125'),Events:[{Lap:{Type:'Stop'}}]})]};

  const activity=(await EventImporterSuuntoSML.getFromJSONString(JSON.stringify(data),options([DataPower.type,DataHeartRate.type]))).getFirstActivity();
  expect(native(activity,DataPower.type).getSamples()[0]).toMatchObject({time:1250.125,value:0,evidence:{sourceRecordId:1,sourceClockTimeMs:1250.125}});
  await expect(EventImporterSuuntoSML.getFromJSONString(JSON.stringify({Samples:[{Attributes:'{invalid'}]}))).rejects.toThrow('Missing Suunto SML source measurements');
});

it.each([false,true])('does not manufacture a raw IBI stream when an SML source has no supplied intervals (empty=%s)', async empty=>{
  const xml=xmlFixture([xmlSample(`<UTC>${start}</UTC>`,'<Power>200</Power>'),xmlSample('<Time>5</Time>','<Power>200</Power>')],empty?'<R-R><Data></Data></R-R>':'',5);

  const samples=[{TimeISO8601:start,Attributes:{'suunto/sml':{Sample:{Events:[{Activity:{ActivityType:3}}],Power:200}}}},
    {TimeISO8601:time('05.000125'),Attributes:{'suunto/sml':{Sample:{Events:[{Lap:{Type:'Stop'}}]}}}}];

  const data={Samples:empty?[...samples,{TimeISO8601:start,Attributes:{'suunto/sml':{'R-R':{IBI:[]}}}}]:samples};

  for(const include of [undefined,[DataIBI.type]]){
    const events=await Promise.all([EventImporterSuuntoSML.getFromXML(xml,options(include)),EventImporterSuuntoSML.getFromJSONString(JSON.stringify(data),options(include))]);

    for(const event of events){
      const activity=event.getFirstActivity();
      expect(activity.hasStreamData(DataIBI.type)).toBe(false);
      expect(analyzeActivityRR(activity)).toBeNull();
    }
  }
});

it.each([false,true])('rejects ambiguous pause evidence consistently in both SML adapters (reversed=%s)', async reversed=>{
  const states=reversed?['False','True']:['True','False'];
  const rows=Array.from({length:6},(_,index)=>({TimeISO8601:time(`0${index}.000125`),Power:200}));
  const input=(sample:SuuntoJSONRecord)=>({TimeISO8601:sample.TimeISO8601,Attributes:{'suunto/sml':{Sample:sample}}});
  const pauseRows=states.map(State=>input({TimeISO8601:time('01.000125'),Events:[{Pause:{State}}]}));
  const wrapper={Samples:[input({...rows[0],Events:[{Activity:{ActivityType:3}}]}),...pauseRows,...rows.slice(1).map(input)]};

  const xml=xmlFixture([xmlSample(`<UTC>${start}</UTC>`,'<Power>200</Power>'),...states.map(state=>xmlSample('<Time>1</Time>',`<Events><Pause><State>${state}</State></Pause></Events>`)),
    ...rows.slice(1).map((_,index)=>xmlSample(`<Time>${index+1}</Time>`,'<Power>200</Power>'))],'',6);

  for(const selection of [undefined,[DataPower.type]]){
    const parsed=await Promise.all([EventImporterSuuntoSML.getFromXML(xml,options(selection)),EventImporterSuuntoSML.getFromJSONString(JSON.stringify(wrapper),options(selection))]);

    for(const event of parsed){
      const activity=event.getFirstActivity();
      expect(activity.getAllEvents()).toEqual([]);
      expect(activity.getTimer()).toBeUndefined();
      expect(activity.getDuration()).toBeUndefined();
      expect(native(activity,DataPower.type).getNativeTimingEvidence()?.discontinuities).toBeUndefined();
      // Legacy per-bin work is still observable from genuine power readings,
      // without manufacturing a validated file timer or choosing a conflicting state.
      expect(ActivityUtilities.getPowerCoverage(activity).observedWorkKilojoules).toBeCloseTo(1);
    }
  }
});

it.each(['','False','0'])('retains a malformed scalar XML or wrapper Pause as unresolved evidence (%s)',async value=>{
  const scalar=value==='False'?false:value==='0'?0:'';

  const wrapper={Samples:[{TimeISO8601:start,Attributes:{'suunto/sml':{Sample:{Events:[{Activity:{ActivityType:3}}],Power:200}}}},
    {TimeISO8601:time('01.000125'),Attributes:{'suunto/sml':{Sample:{Events:[{Pause:scalar}]}}}},
    {TimeISO8601:time('02.000125'),Attributes:{'suunto/sml':{Sample:{Events:[{Pause:{State:'True'}}]}}}},
    {TimeISO8601:time('03.000125'),Attributes:{'suunto/sml':{Sample:{Power:200}}}}]};

  const xml=xmlFixture([xmlSample(`<UTC>${start}</UTC>`,'<Power>200</Power>'),xmlSample('<Time>1</Time>',`<Events><Pause>${value}</Pause></Events>`),
    xmlSample('<Time>2</Time>','<Events><Pause><State>True</State></Pause></Events>'),xmlSample('<Time>3</Time>','<Power>200</Power>')],'',4);

  for(const include of [undefined,[DataPower.type]]){
    const events=await Promise.all([EventImporterSuuntoSML.getFromXML(xml,options(include)),EventImporterSuuntoSML.getFromJSONString(JSON.stringify(wrapper),options(include))]);

    for(const event of events){
      const activity=event.getFirstActivity();
      expect(activity.getAllEvents().map(event=>[event.timestamp,event.getType()])).toEqual([[2.000125,DataStopEvent.type]]);
      expect(native(activity,DataPower.type).getNativeTimingEvidence()?.discontinuities).toBeUndefined();
      expect(activity.getTimer()).toBeUndefined();
    }
  }
});

it.each([false,true])('uses the latest valid chronological SML point unless explicitly stopped (stop=%s)',async stopped=>{
  const rows=[{UTC:start,Events:[{Activity:{ActivityType:3}}],Power:100},{TimeISO8601:null,Power:110},{TimeISO8601:' ',Power:130},{Power:120},{Power:999}];
  const clocks=[start,time('01.000125'),time('03.000625'),time('02.000125'),undefined];
  const wrapped=rows.map((Sample,index)=>({TimeISO8601:clocks[index],Attributes:{'suunto/sml':{Sample}}}));
  const stop={TimeISO8601:time('02.000125'),Attributes:{'suunto/sml':{Sample:{Events:[{Lap:{Type:'Stop'}}]}}}};

  const xmlRows=[xmlSample(`<UTC>${start}</UTC>`,'<Power>100</Power>'),xmlSample('<Time>1</Time>','<Power>110</Power>'),
    xmlSample('<Time>3.0005</Time>','<Power>130</Power>'),xmlSample('<Time>2</Time>','<Power>120</Power>'),xmlSample('','<Power>999</Power>')];

  if(stopped)xmlRows.push(xmlSample('<Time>2</Time>','<Events><Lap><Type>Stop</Type></Lap></Events>'));
  const xml=xmlFixture(xmlRows,'',4);

  for(const selection of [undefined,[DataPower.type]]){
    const events=await Promise.all([EventImporterSuuntoSML.getFromXML(xml,options(selection)),EventImporterSuuntoSML.getFromJSONString(JSON.stringify({Samples:stopped?[...wrapped,stop]:wrapped}),options(selection))]);

    for(const event of events){
      const activity=event.getFirstActivity();
      expect(+activity.endDate-+activity.startDate).toBe(stopped?2000:3000);
      expect(native(activity,DataPower.type).getSamples().map(sample=>[sample.time,sample.value,sample.evidence?.sourceRecordId])).toEqual(stopped?[[0.125,100,0],[1000.125,110,1],[2000.125,120,3]]:[[0.125,100,0],[1000.125,110,1],[2000.125,120,3],[3000.625,130,2]]);
    }
  }
});

it.each([false,true])('orders independently anchored non-overlapping RR batches before HR qualification (reverse=%s)',async reverse=>{
  const wrap=(timestamp:string,fields:SuuntoJSONRecord)=>({TimeISO8601:timestamp,Attributes:{'suunto/sml':fields}});
  const batches=[wrap(start,{'R-R':{IBI:Array(6).fill(771)}}),wrap(time('05.000125'),{'R-R':{IBI:Array(5).fill(771)}})];
  const rows=[wrap(start,{Sample:{HR:2,Events:[{Activity:{ActivityType:3}}]}}),...(reverse?batches.reverse():batches),wrap(time('09.000125'),{Sample:{HR:2,Events:[{Lap:{Type:'Stop'}}]}})];

  for(const selection of [undefined,[DataHeartRate.type],[DataHeartRate.type,DataIBI.type]]){
    const activity=(await EventImporterSuuntoSML.getFromJSONString(JSON.stringify({Samples:rows}),options(selection))).getFirstActivity();
    const hr=native(activity,DataHeartRate.type).getSamples();
    const expected=[771.125,1542.125,2313.125,3084.125,3855.125,4626.125,5771.125,6542.125,7313.125,8084.125,8855.125];
    expect(hr.map(sample=>sample.time)).toEqual(expected);
    expect(hr.every(sample=>sample.origin==='ibi-derived')).toBe(true);

    if(activity.hasStreamData(DataIBI.type))expect(native(activity,DataIBI.type).getSamples().map(sample=>sample.time)).toEqual(expected);
  }
});

it.each([false,true])('keeps independently located pauses when contradictory states are after Stop (reverse=%s)',async reverse=>{
  const states=reverse?[false,true]:[true,false];

  const samples=[{TimeISO8601:start,Events:[{Activity:{ActivityType:3}}],Power:200},
    ...Array.from({length:6},(_,index)=>({TimeISO8601:time(`0${index+1}.000125`),Power:200})),
    {TimeISO8601:time('01.000125'),Events:[{Pause:{State:true}}]}, {TimeISO8601:time('03.000125'),Events:[{Pause:{State:false}}]},
    {TimeISO8601:time('06.000125'),Events:[{Lap:{Type:'Stop'}}]},...states.map(State=>({TimeISO8601:time('07.000125'),Events:[{Pause:{State}}]}))];

  const wrapped={Samples:samples.map(Sample=>({Attributes:{'suunto/sml':{Sample}}}))};

  const xml=xmlFixture([xmlSample(`<UTC>${start}</UTC>`,'<Power>200</Power>'),...Array.from({length:6},(_,index)=>xmlSample(`<Time>${index+1}</Time>`,'<Power>200</Power>')),
    xmlSample('<Time>1</Time>','<Events><Pause><State>True</State></Pause></Events>'),xmlSample('<Time>3</Time>','<Events><Pause><State>False</State></Pause></Events>'),
    xmlSample('<Time>6</Time>','<Events><Lap><Type>Stop</Type></Lap></Events>'),...states.map(state=>xmlSample('<Time>7</Time>',`<Events><Pause><State>${state?'True':'False'}</State></Pause></Events>`))],'',6).replace('</Duration>','</Duration><PauseDuration>2</PauseDuration>');

  const direct={DeviceLog:{Device:{Name:'Synthetic',Info:{HW:1,SW:1}},Header:{DateTime:start,Duration:7},Windows:[],Samples:samples}};

  for(const selection of [undefined,[DataPower.type]]){
    const events=await Promise.all([EventImporterSuuntoSML.getFromXML(xml,options(selection)),EventImporterSuuntoSML.getFromJSONString(JSON.stringify(wrapped),options(selection)),EventImporterSuuntoJSON.getFromJSONString(JSON.stringify(direct),options(selection))]);

    for(const event of events){
      const activity=event.getFirstActivity();
      expect(activity.getAllEvents().map(value=>[value.timestamp,value.getType()])).toEqual([[1.000125,DataStopEvent.type],[3.000125,DataStartEvent.type]]);
      expect(native(activity,DataPower.type).getNativeTimingEvidence()?.discontinuities).toEqual([{start:1000.125,end:3000.125}]);
      expect(activity.getTimer()?.getValue()).toBeCloseTo(4);
      expect(ActivityUtilities.getPowerCoverage(activity)).toMatchObject({ coveredDurationSeconds: 3, observedWorkKilojoules: 0.6 });
    }
  }
});

it.each([false, true])('retains exact fractional inherited pauses independently of selection and unresolved summary timing (malformed=%s)', async malformed => {
  const rows = [
    { TimeISO8601: start, Events: [{ Activity: { ActivityType: 3 } }], Power: 200, HR: 2 },
    { TimeISO8601: time('01.000125'), Events: [{ Pause: { State: true } }] },
    { TimeISO8601: time('03.000125'), Events: [{ Activity: { ActivityType: 2 } }], Power: 200, HR: 3.2 },
    { TimeISO8601: time('05.000125'), Power: 200, HR: 3.1 },
    { TimeISO8601: time('07.000175'), Events: [{ Pause: { State: false } }], Power: 200, HR: 2 },
    ...(malformed ? [{ TimeISO8601: time('08.000125'), Events: [{ Pause: false }] }] : []),
    { TimeISO8601: time('09.000125'), Events: [{ Lap: { Type: 'Stop' } }], Power: 200, HR: 2 }
  ];

  const data = { Samples: rows.map(Sample => ({ Attributes: { 'suunto/sml': { Sample } } })) };
  const reopen = (activity: ActivityInterface) => EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity.toJSON())));

  for (const selection of [undefined, [DataPower.type], [DataHeartRate.type]]) {
    const [first, second] = (await EventImporterSuuntoSML.getFromJSONString(JSON.stringify(data), options(selection))).getActivities();
    const segments = activeRecordingSegments(second);

    expect(activeRecordingSegments(first)).toEqual([{ start: 0.125, end: 1000.125 }]);
    expect(segments).toEqual([{ start: 4000.175, end: 6000.125 }]);
    expect(second.getAllEvents().map(event => event.timestamp)).toEqual([0, 4000.175 / 1000]);
    expect(second.toJSON({ format: 'legacy' }).events).toEqual([{ [DataStopEvent.type]: 0 }, { [DataStartEvent.type]: 4000.175 / 1000 }]);
    expect(second.toJSON().events).toEqual([{ [DataStopEvent.type]: { index: 0, recordingTimeMs: 0.125 } },
      { [DataStartEvent.type]: { index: 4000.175 / 1000, recordingTimeMs: 4000.175 } }]);
    expect(activeRecordingSegments(reopen(second))).toEqual(segments);
    expect(activeRecordingSegments(cloneActivity(second))).toEqual(segments);

    const edited = cloneActivity(second);
    edited.getAllEvents()[1].setValue(4.5);
    expect(activeRecordingSegments(edited)).toEqual([{ start: 4500, end: 6000.125 }]);
    expect(edited.toJSON().events[1]).toEqual({ [DataStartEvent.type]: 4.5 });
    const corrupted = second.toJSON();
    corrupted.events[1] = { [DataStartEvent.type]: { index: 4, recordingTimeMs: 4000.175 } };
    expect(() => EventImporterJSON.getActivityFromJSON(corrupted)).toThrow('Invalid native timer offset');

    if (malformed) expect(second.getTimer()).toBeUndefined();

    if (second.hasStreamData(DataHeartRate.type)) {
      const partial = new Activity(new Date(0), new Date(7000), ActivityTypes.Cycling, new Creator('Synthetic'), options([DataHeartRate.type]));

      partial.transferStreamsFrom(second, { alignment: 'relative' });
      expect(native(partial, DataHeartRate.type).getNativeTimingEvidence()?.discontinuities).toEqual([
        { start: 0, end: 4000.05, originalBounds: { start: null, end: 4000.05 }, ...(malformed && { inheritedTimerPause: true }) }, { start: 6000, end: 7000 }
      ]);

      const cropped = cloneActivity(partial).cropPrecise({ start: 0, end: 6000 });

      for (const candidate of [second, partial, reopen(partial), cropped, reopen(cropped)]) {
        expect(candidate.getStat(DataHeartRateAvg.type)?.getValue()).toBe(120);
        expect(candidate.getStat(DataHeartRateMax.type)?.getValue()).toBe(120);
      }
    }

    if (!second.hasStreamData(DataPower.type)) continue;

    const power = native(second, DataPower.type).getSamples();

    expect(power.map(sample => measurementSupport(sample, segments, 5000.175))).toEqual([[], [], [{ start: 4000.175, end: 5000.175 }], []]);
    const target = new Activity(new Date(0), new Date(6000), ActivityTypes.Cycling, new Creator('Synthetic'), options([DataPower.type]));
    const cropped = cloneActivity(second).cropPrecise({ start: 0, end: 6000 });
    const transferred = target.transferStreamsFrom(second, { alignment: 'relative' });

    for (const retained of [cropped, transferred, reopen(cropped), reopen(transferred)]) {
      const active = activeRecordingSegments(retained);
      const readings = native(retained, DataPower.type).getSamples();

      expect(active).toEqual([{ start: 4000.05, end: 6000 }]);
      expect(readings.map(sample => measurementSupport(sample, active, 5000.05))).toEqual([[], [], [{ start: 4000.05, end: 5000.05 }], []]);
    }

    const partial = new Activity(new Date(0), new Date(7000), ActivityTypes.Cycling, new Creator('Synthetic'), options([DataPower.type]));
    partial.transferStreamsFrom(second, { alignment: 'relative' });
    expect(native(second, DataPower.type).getNativeTimingEvidence()?.discontinuities).toEqual(malformed ? undefined : [
      { start: 0.125, end: 4000.175, originalBounds: { start: null, end: 4000.175 } }
    ]);
    expect(native(partial, DataPower.type).getNativeTimingEvidence()?.discontinuities).toEqual([
      { start: 0, end: 4000.05, originalBounds: { start: null, end: 4000.05 }, ...(malformed && { inheritedTimerPause: true }) }, { start: 6000, end: 7000 }
    ]);
    expect(native(reopen(partial), DataPower.type).getNativeTimingEvidence()?.discontinuities).toEqual(native(partial, DataPower.type).getNativeTimingEvidence()?.discontinuities);
  }
});

it.each([false, true])('preserves genuinely observed fractional timer endpoints through alignment (terminal=%s)', async terminal => {
  const rows = terminal ? [
    { TimeISO8601: start, Events: [{ Activity: { ActivityType: 3 } }], HR: 2 },
    { TimeISO8601: time('01.000125'), Events: [{ Pause: { State: true } }], HR: 2 },
    { TimeISO8601: time('03.000125'), Events: [{ Pause: { State: false } }, { Lap: { Type: 'Stop' } }], HR: 3.2 }
  ] : [
    { TimeISO8601: start, Events: [{ Activity: { ActivityType: 3 } }], HR: 2 },
    { TimeISO8601: time('03.000125'), Events: [{ Activity: { ActivityType: 2 } }, { Pause: { State: true } }], HR: 3.2 },
    { TimeISO8601: time('05.000125'), Events: [{ Pause: { State: false } }], HR: 2 },
    { TimeISO8601: time('07.000125'), Events: [{ Lap: { Type: 'Stop' } }], HR: 2 }
  ];

  const data = { Samples: rows.map(Sample => ({ Attributes: { 'suunto/sml': { Sample } } })) };
  const activities = (await EventImporterSuuntoSML.getFromJSONString(JSON.stringify(data), options([DataHeartRate.type]))).getActivities();
  const source = activities[activities.length - 1];
  const duration = terminal ? 3000 : 4000;
  const target = new Activity(new Date(0), new Date(duration + 1000), ActivityTypes.Cycling, new Creator('Synthetic'), options([DataHeartRate.type]));

  expect(source.toJSON().events).toEqual(expect.arrayContaining([
    { [terminal ? DataStartEvent.type : DataStopEvent.type]: expect.objectContaining({ observedBoundary: true }) }
  ]));
  target.transferStreamsFrom(source, { alignment: 'relative' });
  expect(native(target, DataHeartRate.type).getNativeTimingEvidence()?.discontinuities).toEqual([
    terminal ? { start: 1000, end: 3000 } : { start: 0, end: 2000 }, { start: duration, end: duration + 1000 }
  ]);
  const cropped = cloneActivity(target).cropPrecise({ start: 0, end: duration });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(cropped.toJSON())));

  for (const candidate of [source, target, cropped, reopened]) {
    expect(candidate.getStat(DataHeartRateMax.type)?.getValue()).toBe(192);
    expect(candidate.getStat(DataHeartRateAvg.type)?.getValue()).toBe(120);
  }
});

it('retains an initially paused fractional leg even when all sensor streams are excluded', async () => {
  const rows = [
    { TimeISO8601: time('00.000030'), Events: [{ Activity: { ActivityType: 3 } }, { Pause: { State: true } }], Power: 200 },
    { TimeISO8601: time('01.000030'), Power: 200 },
    { TimeISO8601: time('03.000030'), Events: [{ Pause: { State: false } }], Power: 200 },
    { TimeISO8601: time('05.000030'), Events: [{ Lap: { Type: 'Stop' } }], Power: 200 }
  ];

  const data = { Samples: rows.map(Sample => ({ Attributes: { 'suunto/sml': { Sample } } })) };

  for (const selected of [[DataPower.type], [DataHeartRate.type]]) {
    const leg = (await EventImporterSuuntoSML.getFromJSONString(JSON.stringify(data), options(selected))).getFirstActivity();
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(leg.toJSON())));

    expect(activeRecordingSegments(leg)).toEqual([{ start: 3000.03, end: 5000.03 }]);
    expect(activeRecordingSegments(reopened)).toEqual(activeRecordingSegments(leg));
  }
});

it.each([false,true])('keeps known pause intervals before and after a conflicting later-leg state (reverse=%s)',async reverse=>{
  const states=reverse?[false,true]:[true,false];

  const rows=[{TimeISO8601:start,Events:[{Activity:{ActivityType:3}}],Power:200},
    ...Array.from({length:9},(_,i)=>({TimeISO8601:time(`0${i+1}.000125`),Power:200})),
    {TimeISO8601:time('01.000125'),Events:[{Pause:{State:true}}]},
    {TimeISO8601:time('03.000125'),Events:[{Activity:{ActivityType:2}}]},
    ...states.map(State=>({TimeISO8601:time('04.000125'),Events:[{Pause:{State}}]})),
    {TimeISO8601:time('05.000125'),Events:[{Pause:{State:true}}]}, {TimeISO8601:time('06.000125'),Events:[{Pause:{State:false}}]},
    {TimeISO8601:time('07.000125'),Events:[{Activity:{ActivityType:3}}]}, {TimeISO8601:time('09.000125'),Events:[{Lap:{Type:'Stop'}}]}];

  const data={Samples:rows.map(Sample=>({Attributes:{'suunto/sml':{Sample}}}))};

  for(const selection of [undefined,[DataPower.type]]){
    const activities=(await EventImporterSuuntoSML.getFromJSONString(JSON.stringify(data),options(selection))).getActivities();
    expect(activities).toHaveLength(3);
    expect(activities.map(activity=>activity.getTimer()?.getValue())).toEqual([1,undefined,2]);
    expect(activities.map(activity=>native(activity,DataPower.type).getNativeTimingEvidence()?.discontinuities)).toEqual([
      [{ start: 1000.125, end: 3000.125, originalBounds: { start: 1000.125, end: null } }],
      [{ start: 0.125, end: 1000.125, originalBounds: { start: null, end: 1000.125 } }, { start: 2000.125, end: 3000.125 }], undefined
    ]);
    expect(activities[0].getAllEvents().map(value=>[value.timestamp,value.getType()])).toEqual([[1.000125,DataStopEvent.type]]);
    expect(activities[1].getAllEvents().map(value=>[value.timestamp,value.getType()])).toEqual([[0,DataStopEvent.type],[1.000125,DataStartEvent.type],[2.000125,DataStopEvent.type],[3.000125,DataStartEvent.type]]);
    expect(activities[2].getAllEvents()).toEqual([]);
  }
});

it.each(['2026-01-01T09:59:59.000125Z',time('00.000100')])('ignores a pause before the first actual fractional activity (%s)',async preStart=>{
  const rows=[{TimeISO8601:start,Events:[{Activity:{ActivityType:3}}],Power:200},
    {TimeISO8601:preStart,Events:[{Pause:{State:true}}]},...Array.from({length:6},(_,index)=>({TimeISO8601:time(`0${index+1}.000125`),Power:200})),
    {TimeISO8601:time('02.000125'),Events:[{Pause:{State:true}}]}, {TimeISO8601:time('03.000125'),Events:[{Pause:{State:false}}]},
    {TimeISO8601:time('06.000125'),Events:[{Lap:{Type:'Stop'}}]}];

  const wrapper={Samples:rows.map(Sample=>({Attributes:{'suunto/sml':{Sample}}}))};
  const direct={DeviceLog:{Device:{Name:'Synthetic',Info:{HW:1,SW:1}},Header:{DateTime:start,Duration:7},Windows:[],Samples:rows}};

  const xml=xmlFixture([xmlSample(`<UTC>${start}</UTC>`,'<Power>200</Power>'),xmlSample(`<UTC>${preStart}</UTC>`,'<Events><Pause><State>True</State></Pause></Events>'),
    ...Array.from({length:6},(_,index)=>xmlSample(`<Time>${index+1}</Time>`,'<Power>200</Power>')),
    xmlSample('<Time>2</Time>','<Events><Pause><State>True</State></Pause></Events>'),xmlSample('<Time>3</Time>','<Events><Pause><State>False</State></Pause></Events>'),
    xmlSample('<Time>6</Time>','<Events><Lap><Type>Stop</Type></Lap></Events>')],'',7);

  for(const selection of [undefined,[DataPower.type]]){
    const events=await Promise.all([EventImporterSuuntoSML.getFromXML(xml,options(selection)),EventImporterSuuntoSML.getFromJSONString(JSON.stringify(wrapper),options(selection)),EventImporterSuuntoJSON.getFromJSONString(JSON.stringify(direct),options(selection))]);

    for(const event of events){
      const activity=event.getFirstActivity();
      expect(activity.getTimer()?.getValue()).toBe(5);
      expect(activity.getAllEvents().map(value=>[value.timestamp,value.getType()])).toEqual([[2.000125,DataStopEvent.type],[3.000125,DataStartEvent.type]]);
      expect(native(activity,DataPower.type).getNativeTimingEvidence()?.discontinuities).toEqual([{start:2000.125,end:3000.125}]);
      expect(ActivityUtilities.getPowerCoverage(activity).observedWorkKilojoules).toBeCloseTo(1);
    }
  }
});

it('ignores a confidently timestamped malformed pause after an explicit Stop',async()=>{
  const rows=[{TimeISO8601:start,Events:[{Activity:{ActivityType:3}}],Power:200}, {TimeISO8601:time('01.000125'),Events:[{Pause:{State:true}}]},
    {TimeISO8601:time('02.000125'),Events:[{Pause:{State:false}}]}, {TimeISO8601:time('03.000125'),Events:[{Lap:{Type:'Stop'}}]},
    {TimeISO8601:time('04.000125'),Events:[{Pause:false}]}];

  const wrapper={Samples:rows.map(Sample=>({Attributes:{'suunto/sml':{Sample}}}))};

  for(const selection of [undefined,[DataPower.type]]){
    const activity=(await EventImporterSuuntoSML.getFromJSONString(JSON.stringify(wrapper),options(selection))).getFirstActivity();
    expect(activity.getTimer()?.getValue()).toBe(2);
    expect(native(activity,DataPower.type).getNativeTimingEvidence()?.discontinuities).toEqual([{start:1000.125,end:2000.125}]);
  }
});

it.each([['01.000008','02.542008'],['02.345125','03.887125'],['00.000003','01.542003']])('qualifies touching RR batches at distinct fractional offsets (%s, %s)',async (first,second)=>{
  const wrap=(timestamp:string,fields:SuuntoJSONRecord)=>({TimeISO8601:timestamp,Attributes:{'suunto/sml':fields}});
  const earlier=wrap(time(first),{'R-R':{IBI:[771,771]}}), later=wrap(time(second),{'R-R':{IBI:Array(9).fill(771)}});

  const reads=(reverse:boolean)=>({Samples:[wrap(time('00.000000'),{Sample:{HR:2,Events:[{Activity:{ActivityType:3}}]}}),...(reverse?[later,earlier]:[earlier,later]),
    wrap(time('12.000125'),{Sample:{Events:[{Lap:{Type:'Stop'}}]}})]});

  for(const selection of [undefined,[DataHeartRate.type]]){
    const [forward,reversed]=await Promise.all([false,true].map(reverse=>EventImporterSuuntoSML.getFromJSONString(JSON.stringify(reads(reverse)),options(selection))));
    const hr=native(forward.getFirstActivity(),DataHeartRate.type).getSamples();
    expect(hr).toHaveLength(11);
    expect(hr.every(sample=>sample.origin==='ibi-derived')).toBe(true);
    expect(native(reversed.getFirstActivity(),DataHeartRate.type).getSamples()).toEqual(hr);
  }
});
