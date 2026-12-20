import { EventInterface } from '../../event.interface';
import { EventExporter } from './exporter.interface';
import { gpxRecordingSegments, gpxRecordingTimestamp, type GPXTiming } from './gpx-export-recording';
import { useGPXTrackPointV2 } from '../gpx-speed';

// @ts-ignore
import { buildGPX as _buildGPX, GarminBuilder as _GarminBuilder } from 'gpx-builder';
const buildGPX = _buildGPX as any;
const GarminBuilder = _GarminBuilder as any;
const { Metadata, Copyright, Link, Track, Segment } = GarminBuilder.MODELS;

/** Native event GPX export timing. The default retains sensor readings within the same elapsed second. */
export interface EventGPXOptions { timing?: GPXTiming }

export type { GPXTiming } from './gpx-export-recording';

interface GPXPointObject {
  attributes: { lat: number; lon: number };
  ele?: number;
  time?: string;
  extensions?: Record<string, number | Record<string, number>>;
}

export class EventExporterGPX implements EventExporter {
  fileType = 'application/gpx+xml';
  fileExtension = 'gpx';
  private readonly timing: GPXTiming;

  constructor(options: EventGPXOptions = {}) {
    this.timing = options.timing === undefined ? 'second' : options.timing;

    if (this.timing !== 'second' && this.timing !== 'exact') throw new RangeError('Unsupported GPX export timing');
  }

  /** Export original eligible position/sensor observations without preparing or changing display streams. */
  async getAsString(event: EventInterface): Promise<string> {
    const tracks: typeof Track = [];

    for (const activity of event.getActivities()) {
      const recording = gpxRecordingSegments(activity, this.timing);

      if (!recording) continue;
      const { clock, segments } = recording;

      const encoded = segments.map(points => new Segment(points.map(point => {
        const fields: Record<string, number> = {}, extensions: Record<string, number | Record<string, number>> = {};
        const elevation = point.readings.get('ele')?.value;

        for (const field of ['power', 'distance']) {
          const reading = point.readings.get(field);

          if (reading) extensions[field] = reading.value;
        }

        // The Garmin Point constructor skips zero-valued options. Use its public
        // model-to-object shape directly, retaining the XSD extension sequence.
        for (const field of ['atemp', 'hr', 'cad', 'speed']) {
          const reading = point.readings.get(field);

          if (reading) fields[`gpxtpx:${field}`] = reading.value;
        }

        if (Object.keys(fields).length) extensions['gpxtpx:TrackPointExtension'] = fields;
        const xmlPoint: GPXPointObject = { attributes: { lat: point.latitude, lon: point.longitude } };

        if (elevation !== undefined) xmlPoint.ele = elevation;
        xmlPoint.time = gpxRecordingTimestamp(activity, clock, point);

        if (Object.keys(extensions).length) xmlPoint.extensions = extensions;

        return { toObject: () => xmlPoint };
      })));

      tracks.push(new Track(encoded, { name: activity.type, type: activity.type }));
    }

    const builder = new GarminBuilder();
    useGPXTrackPointV2(builder);
    builder.setTracks(tracks);
    builder.setMetadata(new Metadata({
      name: event.name,
      desc: event.description,
      copyright: new Copyright('Quantified-Self.IO ', new Date().getFullYear().toString()),
      link: new Link('https://quantified-self.io/', { text: 'Quantified Self IO', type: 'Application' }),
      time: new Date()
    }));
    builder.data.attributes.creator = event.getFirstActivity().creator.name;

    return buildGPX(builder.toObject());
  }
}
