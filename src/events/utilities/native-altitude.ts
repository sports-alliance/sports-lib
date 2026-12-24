import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingSegments } from '../../activities/active-recording-timeline';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataAltitude } from '../../data/data.altitude';
import { DataAltitudeSmooth } from '../../data/data.altitude-smooth';
import { DataDistance } from '../../data/data.distance';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { hasNativeRecording } from '../../streams/stream-views';
import type { RecordingWindow } from '../../streams/recording-transform';
import { smoothTerrainAltitude } from './distance-intervals';
import { eligibleSummaryObservation, nativeMeasurementTiming } from './native-measurement-timing';
import { elapsedSecondPosition, firstObservationAtOrAfter, firstOverlappingSegment, ordinaryDurationOwners } from './native-measurement-support';
import { cumulativeSteps, type NativeDistanceRecording } from './native-movement-intervals';
import { measurementSource } from './native-terrain-overlap';

interface HeightObservation {
  time: number;
  value: number;
}

export type AltitudeSummarySource = NonNullable<NativeDistanceRecording['pathSource']> | 'supplied-smooth';

export function altitudeSummarySourceInputs(source: AltitudeSummarySource): readonly string[] {
  if (source === 'supplied-smooth') return [DataAltitudeSmooth.type];

  return source === 'counter' ? [DataDistance.type] : [DataLatitudeDegrees.type, DataLongitudeDegrees.type];
}

export function missingAltitudeSummarySource(source: AltitudeSummarySource | undefined, attached: ReadonlySet<string>): string | undefined {
  return source && altitudeSummarySourceInputs(source).find(type => !attached.has(type));
}

export interface NativeAltitudeProfile {
  summarySource?: AltitudeSummarySource;
  type: string;
  sections: HeightObservation[][];
  observations: HeightObservation[];
}

/** A supplied smooth stream owns its heights. A generated clone retains the
 * original observations even when the raw altitude is subsequently omitted. */
export function nativeAltitudeProfile(activity: ActivityInterface, generatedSmooth: boolean,
  distance: NativeDistanceRecording | null, active: readonly RecordingWindow[] = activeRecordingSegments(activity)): NativeAltitudeProfile | undefined {
  const streams = activity.getAllStreams();
  const smooth = streams.find(stream => stream.type === DataAltitudeSmooth.type);
  const raw = streams.find(stream => stream.type === DataAltitude.type);
  const source = smooth && !generatedSmooth ? smooth : raw ?? smooth;

  if (!source) return undefined;
  const bounds = recordingTimeline(activity);
  const timing = nativeMeasurementTiming(activity, measurementSource(source, !generatedSmooth), active, undefined, 'observations');
  const points = generatedSmooth ? ordinaryDurationOwners(timing.observations, point => point.sample.validity) : timing.observations;
  const legacyDistance = generatedSmooth && !distance ? streams.find(stream => stream.type === DataDistance.type && !hasNativeRecording(stream)) : undefined;

  const legacyPath = legacyDistance ? cumulativeSteps(measurementSource(legacyDistance), active, { captureSectionStarts: true }) : undefined;
  const steps = generatedSmooth ? distance?.steps ?? [] : [];

  const breaks = generatedSmooth ? distance?.sectionStarts ?? legacyPath?.sectionStarts ??
    steps.flatMap((step, index) => index > 0 && (step.breakBefore || steps[index - 1].end !== step.start) ? [step.start] : []) : [];

  const sections: HeightObservation[][] = [];
  let section: HeightObservation[] = [], previousIndex = -1, previousBreak = 0, breakIndex = 0;
  let previousSource: string | number | undefined;
  let nearest: ReturnType<typeof elapsedSecondPosition> | undefined;

  const flush = () => {
    if (!section.length) return;

    if (generatedSmooth) {
      const heights = smoothTerrainAltitude(section.map(point => point.value));

      section.forEach((point, index) => point.value = heights[index]);
    }

    sections.push(section);
    section = [];
    nearest = undefined;
  };

  for (const point of points) {
    const { sample, time } = point;

    if (sample.validity === 'missing' && !sample.evidence?.discontinuityBefore) continue;

    if (!eligibleSummaryObservation(timing, point, bounds)) {
      flush();
      continue;
    }

    let index = firstOverlappingSegment(timing.supportSegments, time);
    const previous = timing.supportSegments[index - 1], current = timing.supportSegments[index];

    if (previous?.end === time && (!current || current.start > time)) index--;

    while (breakIndex < breaks.length && breaks[breakIndex] <= time) breakIndex++;
    const sourceId = sample.evidence?.segmentId;

    if (index !== previousIndex || breakIndex !== previousBreak || sourceId !== previousSource || sample.evidence?.discontinuityBefore) flush();
    previousIndex = index;
    previousBreak = breakIndex;
    previousSource = sourceId;
    const value = sample.value!;

    if (generatedSmooth) {
      const candidate = elapsedSecondPosition(time, bounds.start);

      if (nearest?.tick === candidate.tick) {
        if (candidate.deviation < nearest.deviation) {
          section[section.length - 1] = { time, value };
          nearest = candidate;
        }

        continue;
      }

      nearest = candidate;
    }

    section.push({ time, value });
  }

  flush();

  return { type: smooth?.type ?? source.type, sections, observations: sections.flat(),
    summarySource: generatedSmooth ? distance?.pathSource ?? (legacyDistance ? 'counter' : undefined) : smooth ? 'supplied-smooth' : undefined };
}

/** Clip selected height observations on the original clock. */
export function altitudeSummaryWithin(profile: NativeAltitudeProfile, bounds: RecordingWindow, range = bounds) {
  const observations = profile.observations;
  let count = 0, sum = 0, minimum = Infinity, maximum = -Infinity;

  for (let index = firstObservationAtOrAfter(observations, range.start); index < observations.length; index++) {
    const { time, value } = observations[index];

    if (time > range.end || time === range.end && range.end !== bounds.end) break;
    sum += value;
    count++;
    minimum = Math.min(minimum, value);
    maximum = Math.max(maximum, value);
  }

  return { average: count ? sum / count : null, roundedAverage: undefined, extrema: count ? [minimum, maximum] : [] };
}
