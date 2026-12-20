import type { SuuntoJSONRecord } from './suunto-source-values';
import { EventImporterSuuntoSML } from './importer.suunto.sml';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import type { ActivityInterface } from '../../../../activities/activity.interface';
import { DataHeartRate } from '../../../../data/data.heart-rate';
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
