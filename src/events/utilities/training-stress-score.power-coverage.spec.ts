import { FitBaseType, FitEncoder } from 'fit-file-parser/encoder';
import xmldom from '@xmldom/xmldom';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { EventImporterFIT } from '../adapters/importers/fit/fit-importer';
import { EventImporterGPX } from '../adapters/importers/gpx/importer.gpx';
import { EventImporterTCX } from '../adapters/importers/tcx/importer.tcx';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityUtilities } from './activity.utilities';
import { powerIntervals } from './power-intervals';
import { normalizeIntervals } from './normalized-intervals';
import { DataPower } from '../../data/data.power';
import { DataPowerNormalized } from '../../data/data.power-normalized';
import { DataPowerIntensityFactor } from '../../data/data.power-intensity-factor';
import { hasNativeRecording, isInternalStream } from '../../streams/stream-views';

type Format = 'FIT' | 'TCX' | 'GPX';

type Coverage = 'complete' | 'single' | 'short' | 'thirty' | 'gappy' | 'sparse-source' | 'sparse-terminal-omitted' | 'trailing-omissions' | 'one-gap' | 'coasting' | 'zero' | 'duplicate-missing';

const field = (number: number, value: number, baseType = FitBaseType.Uint8) => ({ number, value, baseType,
  size: baseType === FitBaseType.Uint32 ? 4 : baseType === FitBaseType.Uint16 ? 2 : 1 });

async function parse(format: Format, coverage: Coverage, extras: { np?: number; imported?: number; powerOnly?: boolean } = {}) {
  const duration = coverage === 'single' ? 3600 : coverage === 'sparse-terminal-omitted' ? 30 : coverage === 'trailing-omissions' ? 32 : 60;
  const origin = new Date('2026-01-01T10:00:00Z');
  const time = (second: number) => new Date(+origin + second * 1000).toISOString();
  const samples: { second: number; power?: number }[] = Array.from({ length: duration + 1 }, (_, second) => ({ second,
    power: coverage === 'zero' ? 0 : coverage === 'coasting' ? second < 30 ? 250 : 0 :
      coverage === 'complete' || coverage === 'single' && second === 0 || coverage === 'short' && second < 29 ||
      (coverage === 'thirty' || coverage === 'duplicate-missing') && second < 30 ||
      (coverage === 'gappy' || coverage === 'sparse-source') && second % 2 === 0 || (coverage === 'sparse-terminal-omitted' || coverage === 'trailing-omissions') && second < 30 && second % 2 === 0 || coverage === 'one-gap' && second !== 30 ? 250 : undefined }));

  if (coverage === 'duplicate-missing') samples.splice(16, 0, { second: 15 });

  if (coverage === 'sparse-source' || coverage === 'sparse-terminal-omitted' || coverage === 'trailing-omissions') {
    for (let index = samples.length - 2; index > 0; index -= 2) samples.splice(index, 1);
  }

  const options = new ActivityParsingOptions({ generateUnitStreams: false, streams: extras.powerOnly ? { includeTypes: [DataPower.type] } : undefined, tss: format === 'FIT' ? undefined : {
    overrides: { functionalThresholdPower: 250, maxHeartRate: 190, restingHeartRate: 55, lactateThresholdHR: 165 }
  } });
  if (format === 'FIT') {
    const encoder = new FitEncoder(), start = FitEncoder.toFitTimestamp(origin);
    encoder.writeMessage(0, [field(0, 4, FitBaseType.Enum), field(1, 1, FitBaseType.Uint16), field(4, start, FitBaseType.Uint32)]);
    for (const sample of samples) encoder.writeMessage(20, [field(253, start + sample.second, FitBaseType.Uint32),
      field(3, 165), ...(sample.power === undefined ? [] : [field(7, sample.power, FitBaseType.Uint16)])], 1);
    encoder.writeMessage(18, [field(254, 0, FitBaseType.Uint16), field(253, start + duration, FitBaseType.Uint32),
      field(2, start, FitBaseType.Uint32), field(5, 2, FitBaseType.Enum), field(7, duration * 1000, FitBaseType.Uint32),
      field(8, duration * 1000, FitBaseType.Uint32), field(45, 250, FitBaseType.Uint16),
      ...(extras.np === undefined ? [] : [field(34, extras.np, FitBaseType.Uint16)]),
      ...(extras.imported === undefined ? [] : [field(35, extras.imported * 10, FitBaseType.Uint16)])], 2);
    encoder.writeMessage(216, [field(0, 18, FitBaseType.Uint16), field(1, 0, FitBaseType.Uint16),
      field(11, 190), field(12, 55), field(13, 165)], 3);
    const bytes = encoder.close();
    return (await EventImporterFIT.getFromArrayBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, options)).getFirstActivity();
  }
  if (format === 'TCX') {
    const xml = `<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities>
      <Activity Sport="Biking"><Id>${time(0)}</Id><Lap StartTime="${time(0)}"><TotalTimeSeconds>${duration}</TotalTimeSeconds>
      <DistanceMeters>1000</DistanceMeters><Calories>7</Calories><Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod>
      <Track>${samples.map(sample => `<Trackpoint><Time>${time(sample.second)}</Time><HeartRateBpm><Value>165</Value></HeartRateBpm>
      ${sample.power === undefined ? '' : `<Extensions><TPX xmlns="http://www.garmin.com/xmlschemas/ActivityExtension/v2"><Watts>${sample.power}</Watts></TPX></Extensions>`}
      </Trackpoint>`).join('')}</Track></Lap></Activity></Activities></TrainingCenterDatabase>`;

    return (await EventImporterTCX.getFromXML(new xmldom.DOMParser().parseFromString(xml, 'application/xml'), options)).getFirstActivity();
  }
  const xml = `<gpx version="1.1" creator="Synthetic" xmlns="http://www.topografix.com/GPX/1/1"
    xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"><trk><type>cycling</type><trkseg>${samples.map(sample =>
      `<trkpt lat="60" lon="24"><time>${time(sample.second)}</time><extensions>
      ${sample.power === undefined ? '' : `<power>${sample.power}</power>`}<gpxtpx:TrackPointExtension><gpxtpx:hr>165</gpxtpx:hr></gpxtpx:TrackPointExtension>
      </extensions></trkpt>`).join('')}</trkseg></trk></gpx>`;
  return (await EventImporterGPX.getFromString(xml, xmldom.DOMParser, options)).getFirstActivity();
}

const evaluate = ActivityUtilities.getTrainingStressScoreEvaluations.bind(ActivityUtilities);
const clearDerivedPower = (activity: Awaited<ReturnType<typeof parse>>) => {
  activity.removeStat(DataPowerNormalized.type);
  activity.removeStat(DataPowerIntensityFactor.type);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
};

describe.each(['FIT', 'TCX', 'GPX'] as const)('%s recorded positive-power coverage', format => {
  // All three importers retain observations through complementary same-timestamp records.
  it.each(['single', 'short', 'gappy'] satisfies Coverage[])(
    'does not promote missing power fields into complete NP windows: %s', async coverage => {
      const activity = await parse(format, coverage);
      const displayPower = activity.getStreamData(DataPower.type).slice();
      expect(displayPower.some(value => value === null)).toBe(true);
      expect(displayPower.some(value => value === 0)).toBe(false);
      for (let repeat = 0; repeat < 2; repeat++) {
        expect(evaluate(activity).automatic).toMatchObject({ method: 'HR', score: coverage === 'single' ? 100 : 1.7 });
        expect(activity.getStat(DataPowerNormalized.type)).toBeUndefined();
        expect(activity.getStat(DataPowerIntensityFactor.type)).toBeUndefined();
        expect(activity.getStreamData(DataPower.type)).toEqual(displayPower);
        clearDerivedPower(activity);
      }
    });

  it.each(['complete', 'thirty', 'one-gap', 'zero', 'duplicate-missing'] satisfies Coverage[])(
    'calculates NP only from complete recorded windows: %s', async coverage => {
      const activity = await parse(format, coverage);
      for (let repeat = 0; repeat < 2; repeat++) {
        expect(evaluate(activity).automatic).toMatchObject({ method: ['thirty', 'duplicate-missing'].includes(coverage) ? 'HR' : 'POWER', score: coverage === 'zero' ? 0 : 1.7 });
        expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBeCloseTo(coverage === 'zero' ? 0 : 250, 8);

        if (coverage === 'duplicate-missing') {
          const stream = activity.getStream(DataPower.type);
          expect(activity.getStreamData(DataPower.type)[15]).toBe(250);

          if (!isInternalStream(stream) || !hasNativeRecording(stream)) throw new Error('Expected native power recording');
          expect(stream.getSamples({ start: 15000, end: 15001 }).map(sample => [sample.value, sample.validity])).toEqual([[250, 'valid']]);
          expect(stream.getNativeTimingEvidence()?.omittedMeasurements?.[0]?.times).not.toContain(15000);
        }

        clearDerivedPower(activity);
      }
    });

  it.each(['gappy', 'coasting', 'zero'] as Coverage[])(
    'preserves power, time, coverage and summaries across repeated JSON round-trips: %s', async coverage => {
      let activity = await parse(format, coverage, { powerOnly: true });
      const power = activity.getStreamData(DataPower.type).slice();
      const time = activity.generateTimeStream().getData().slice();
      const support = ActivityUtilities.getPowerCoverage(activity);
      const stats = activity.toJSON().stats;
      for (let repeat = 0; repeat < 2; repeat++) {
        activity = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity.toJSON())));
        expect(activity.getStreamData(DataPower.type)).toEqual(power);
        expect(activity.generateTimeStream().getData()).toEqual(time);
        expect(ActivityUtilities.getPowerCoverage(activity)).toEqual(support);
        expect(activity.toJSON().stats).toEqual(stats);
      }
    });


  it.each([false, true])('distinguishes omitted power on 1s source rows from complete 2s source rows (power only=%s)', async powerOnly => {
    const omitted = await parse(format, 'gappy', { powerOnly });
    const sparse = await parse(format, 'sparse-source', { powerOnly });

    for (const [source, expected] of [[omitted, 30], [sparse, 60]] as const) {
      const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(source.toJSON())));

      for (const item of [source, reopened]) {
        const stream = item.getStream(DataPower.type);

        if (!isInternalStream(stream) || !hasNativeRecording(stream)) throw new Error('Expected native power recording');
        expect(stream.getSamples()).toHaveLength(31);
        expect(stream.getNativeTimingEvidence()?.omittedMeasurements).toEqual(expected === 30 ?
          [{ times: Array.from({ length: 30 }, (_, index) => (index * 2 + 1) * 1000) }] : undefined);
        expect(ActivityUtilities.getPowerCoverage(item)).toMatchObject({ coveredDurationSeconds: expected, observedAveragePowerWatts: 250,
          observedWorkKilojoules: expected * 0.25 });
        expect(item.getStat(DataPowerNormalized.type)?.getValue()).toBe(expected === 60 ? 250 : undefined);
      }
    }
  });
  it.each([{ powerOnly: false, kind: 'sparse-terminal-omitted' as const }, { powerOnly: true, kind: 'sparse-terminal-omitted' as const },
    { powerOnly: false, kind: 'trailing-omissions' as const }, { powerOnly: true, kind: 'trailing-omissions' as const }])('keeps the one-second terminal cap at $kind (power only=$powerOnly)', async ({ powerOnly, kind }) => {
    const source = await parse(format, kind, { powerOnly });
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(source.toJSON())));

    for (const item of [source, restored]) {
      expect(ActivityUtilities.getPowerCoverage(item)).toMatchObject({ coveredDurationSeconds: 29, observedWorkKilojoules: 7.25 });
      expect(item.getStat(DataPowerNormalized.type)).toBeUndefined();
      expect(evaluate(item).automatic.method).not.toBe('POWER');
    }
  });

  it('retains real recorded coasting zeros in the rolling workload', async () => {
    const activity = await parse(format, 'coasting');
    const values = [...Array(30).fill(250), ...Array(30).fill(0)];
    const means = values.slice(29).map((_, index) => values.slice(index, index + 30).reduce((sum, value) => sum + value, 0) / 30);
    const expectedNP = (means.reduce((sum, value) => sum + value ** 4, 0) / means.length) ** 0.25;
    expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBeCloseTo(expectedNP, 8);
    expect(evaluate(activity).automatic).toMatchObject({ method: 'POWER', score: Math.round(100 * (60 / 3600) * (expectedNP / 250) ** 2 * 10) / 10 });
  });
});

describe('authoritative FIT power summaries', () => {
  it('retains positive device NP despite sparse source power until explicit regeneration', async () => {
    const activity = await parse('FIT', 'single', { np: 200 });
    expect(evaluate(activity).automatic).toMatchObject({ method: 'POWER', score: 64 });
    expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBe(200);
    clearDerivedPower(activity);
    expect(evaluate(activity).automatic).toMatchObject({ method: 'HR', score: 100 });
  });
  it.each([0, 42.5])('preserves imported TSS %s while recomputing missing NP', async imported => {
    const activity = await parse('FIT', 'single', { imported });
    clearDerivedPower(activity);
    expect(evaluate(activity).automatic).toMatchObject({ method: 'IMPORTED', score: imported });
    expect(activity.getStat(DataPowerNormalized.type)).toBeUndefined();
  });
});


it.each(['GPX', 'TCX'] as const)('does not borrow omitted row clock context across a structural %s break', async format => {
  const origin = Date.UTC(2026, 0, 1);
  const time = (second: number) => new Date(origin + second * 1000).toISOString();
  const rows = [[0, 250], [30, null], [60, null], [90, 100], [120, 100], [150, 100]] as const;
  const options = new ActivityParsingOptions({ generateUnitStreams: false });

  for (const powerOnly of [false, true]) {
    const parseOptions = powerOnly ? new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes: [DataPower.type] } }) : options;
    const groups = [rows.slice(0, 2), rows.slice(2)];
    let source;

    if (format === 'GPX') {
      const segments = groups.map(group => `<trkseg>${group.map(([second, power]) => `<trkpt lat="60" lon="24"><time>${time(second)}</time>${power === null ? '' : `<extensions><power>${power}</power></extensions>`}</trkpt>`).join('')}</trkseg>`).join('');
      source = (await EventImporterGPX.getFromString(`<gpx version="1.1" creator="Synthetic" xmlns="http://www.topografix.com/GPX/1/1"><trk><type>cycling</type>${segments}</trk></gpx>`, xmldom.DOMParser, parseOptions)).getFirstActivity();
    } else {
      const tracks = groups.map(group => `<Track>${group.map(([second, power]) => `<Trackpoint><Time>${time(second)}</Time><HeartRateBpm><Value>120</Value></HeartRateBpm>${power === null ? '' : `<Extensions><TPX xmlns="http://www.garmin.com/xmlschemas/ActivityExtension/v2"><Watts>${power}</Watts></TPX></Extensions>`}</Trackpoint>`).join('')}</Track>`).join('');
      const xml = `<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Biking"><Id>${time(0)}</Id><Lap StartTime="${time(0)}"><TotalTimeSeconds>150</TotalTimeSeconds><DistanceMeters>1000</DistanceMeters><Calories>7</Calories><Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod>${tracks}</Lap></Activity></Activities></TrainingCenterDatabase>`;
      source = (await EventImporterTCX.getFromXML(new xmldom.DOMParser().parseFromString(xml, 'application/xml'), parseOptions)).getFirstActivity();
    }

    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(source.toJSON())));

    for (const item of [source, restored]) {
      expect(ActivityUtilities.getPowerCoverage(item)).toMatchObject({ coveredDurationSeconds: 60, observedWorkKilojoules: 6 });
      expect(item.getStat(DataPowerNormalized.type)?.getValue()).toBe(100);
    }
  }
});


it.each(['GPX', 'TCX'] as const)('does not apply an overlapping HR-only %s track to the original power clock', async format => {
  const origin = Date.UTC(2026, 0, 1);
  const time = (second: number) => new Date(origin + second * 1000).toISOString();
  const powerRows = Array.from({ length: 31 }, (_, index) => index * 2);
  const heartRateRows = Array.from({ length: 15 }, (_, index) => index * 2 + 15);

  for (const powerOnly of [false, true]) {
    const options = new ActivityParsingOptions({ generateUnitStreams: false, streams: powerOnly ? { includeTypes: [DataPower.type] } : undefined });
    let source;

    if (format === 'GPX') {
      const power = powerRows.map(second => `<trkpt lat="60" lon="24"><time>${time(second)}</time><extensions><power>250</power></extensions></trkpt>`).join('');
      const heartRate = heartRateRows.map(second => `<trkpt lat="60" lon="24"><time>${time(second)}</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>120</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions></trkpt>`).join('');
      const xml = `<gpx version="1.1" creator="Synthetic" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"><trk><type>cycling</type><trkseg>${power}</trkseg><trkseg>${heartRate}</trkseg></trk></gpx>`;
      source = (await EventImporterGPX.getFromString(xml, xmldom.DOMParser, options)).getFirstActivity();
    } else {
      const power = powerRows.map(second => `<Trackpoint><Time>${time(second)}</Time><Extensions><TPX xmlns="http://www.garmin.com/xmlschemas/ActivityExtension/v2"><Watts>250</Watts></TPX></Extensions></Trackpoint>`).join('');
      const heartRate = heartRateRows.map(second => `<Trackpoint><Time>${time(second)}</Time><HeartRateBpm><Value>120</Value></HeartRateBpm></Trackpoint>`).join('');
      const xml = `<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Biking"><Id>${time(0)}</Id><Lap StartTime="${time(0)}"><TotalTimeSeconds>60</TotalTimeSeconds><DistanceMeters>1000</DistanceMeters><Calories>7</Calories><Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod><Track>${power}</Track><Track>${heartRate}</Track></Lap></Activity></Activities></TrainingCenterDatabase>`;
      source = (await EventImporterTCX.getFromXML(new xmldom.DOMParser().parseFromString(xml, 'application/xml'), options)).getFirstActivity();
    }

    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(source.toJSON())));

    for (const item of [source, restored]) {
      expect(ActivityUtilities.getPowerCoverage(item)).toMatchObject({ coveredDurationSeconds: 60, observedWorkKilojoules: 15 });
      const power = powerIntervals(item);

      expect(normalizeIntervals(power.timing.intervals, power.timerStops).windowCount).toBe(31);
      expect(item.getStat(DataPowerNormalized.type)?.getValue()).toBe(250);
    }
  }
});
