import { DataDuration } from './data.duration';

/** Moving duration in seconds. Generated native values may include short gaps corroborated by original speed and distance recordings. */
export class DataMovingTime extends DataDuration {
  static type = 'Moving time';
}
