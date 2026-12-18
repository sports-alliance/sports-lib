import {
  EventMetaDataInterface,
  GoogleHealthAPIEventMetaData,
  GoogleHealthAPIEventMetaDataJsonInterface,
  ServiceNames
} from '..';

describe('Google Health import metadata', () => {
  it('preserves opaque identifiers through JSON and keeps the transport separate from the recorder', () => {
    const source = new GoogleHealthAPIEventMetaData('9273372036854775808', '000123', new Date(123456));
    const serialized: GoogleHealthAPIEventMetaDataJsonInterface = source.toJSON();
    const metadata: EventMetaDataInterface = source;

    expect(metadata.serviceName).toBe(ServiceNames.GoogleHealthAPI);
    expect(serialized).toEqual({
      serviceName: 'Google Health API',
      serviceWorkoutID: '9273372036854775808',
      serviceUserID: '000123',
      date: 123456
    });
    expect(JSON.parse(JSON.stringify(source))).toEqual(serialized);
  });
});
