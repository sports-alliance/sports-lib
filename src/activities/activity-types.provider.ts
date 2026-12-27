import type { ActivityTypes } from './activity.types';

/** Provider context for activity/profile aliases with different meanings across sources. */
export type ActivityTypeSource = 'garmin' | 'polar' | 'strava';

interface ProviderActivityTypeMapping {
  source: ActivityTypeSource;
  names: readonly string[];
  type: ActivityTypes;
  fitSport?: string;
  fitSubSport?: string;
  additionalFitContexts?: readonly { sport: string; subSport: string }[];
}

const normalize = (value: string): string => value.toLowerCase().replace(/[\s_-]/g, '');

// These broad names require their provider's explicit profile or API identifier.
const sourceSpecificNames = new Set(
  [
    'Ski',
    'Skiing',
    'Agility',
    'Aquatics',
    'Core',
    'Esports',
    'Jazz',
    'Latin',
    'Modern',
    'Show',
    'Street',
    'Enduro',
    'Road racing',
    'Riding',
    'Gravel',
    'Ultimate',
    'Roller skating'
  ].map(normalize)
);

function providerMapping(source: ActivityTypeSource, type: `${ActivityTypes}`, names: readonly string[] = [type], fitSport?: string, fitSubSport?: string): ProviderActivityTypeMapping {
  // SAFETY: the template-literal parameter accepts only declared ActivityTypes string-enum values.
  const mapping: ProviderActivityTypeMapping = { source, names, type: type as ActivityTypes };

  if (fitSport !== undefined) mapping.fitSport = fitSport;

  if (fitSubSport !== undefined) mapping.fitSubSport = fitSubSport;

  return mapping;
}

// Polar FIT parents follow its AccessLink appendix. An unlisted profile exports GENERIC.
// Other providers list compatible broad parents, not assumed device export codes.
// Omitted FIT parent/subsport fields mean the existing generic context, shared once below.
// Keep this independent of FIT numeric enums: decoding remains owned by fit-file-parser.
const mappings: readonly ProviderActivityTypeMapping[] = [
  providerMapping('garmin', 'Trail Running', ['Trail Run'], 'running', 'trail'),
  providerMapping('garmin', 'Multisport', ['Mixed Session'], 'multisport'),
  providerMapping('garmin', 'Expedition'),
  providerMapping('garmin', 'Backcountry Snowboarding', ['Backcountry Snowboard'], 'snowboarding', 'backcountry'),
  providerMapping('garmin', 'Alpine Skiing', ['Ski'], 'alpine_skiing'),
  providerMapping('garmin', 'Snowmobiling', ['Snowmobile'], 'snowmobiling'),
  providerMapping('garmin', 'Sailing', ['Sail'], 'sailing'),
  providerMapping('garmin', 'Snorkeling', ['Snorkel'], 'diving'),
  providerMapping('garmin', 'Stand Up Paddling', ['SUP'], 'stand_up_paddleboarding'),
  providerMapping('garmin', 'Soccer', ['Soccer/Football'], 'soccer'),
  providerMapping('garmin', 'Motorcycling', ['Motorcycle'], 'motorcycling'),
  {
    source: 'garmin',
    names: ['Breathwork', 'Ex. respiration'],
    type: 'Breathwork' as ActivityTypes,
    fitSubSport: 'breathing',
    additionalFitContexts: [{ sport: 'training', subSport: 'breathing' }]
  },
  providerMapping('garmin', 'Generic', ['Track Me']),
  providerMapping('polar', 'Australian Football', ['Australian football']),
  providerMapping('polar', 'Korfball'),
  providerMapping('polar', 'Netball'),
  providerMapping('polar', 'Dog Agility', ['AGILITY', 'Dog agility']),
  providerMapping('polar', 'Aqua Fitness', ['AQUATICS', 'Aqua fitness']),
  providerMapping('polar', 'Ballet Dancing', ['BALLET_DANCING', 'Ballet']),
  providerMapping('polar', 'Ballroom Dancing', ['BALLROOM_DANCING', 'Ballroom']),
  providerMapping('polar', 'Beach Tennis', ['BEACH_TENNIS', 'Beach tennis'], 'tennis'),
  providerMapping('polar', 'Beach Volleyball', ['BEACH_VOLLEYBALL', 'Beach volley']),
  providerMapping('polar', 'Biathlon', ['BIATHLON', 'Biathlon']),
  providerMapping('polar', 'Mind-Body Training', ['BODY_AND_MIND', 'Body&Mind']),
  providerMapping('polar', 'Bootcamp', ['BOOTCAMP', 'Bootcamp']),
  providerMapping('polar', 'Calisthenics', ['CALISTHENICS', 'Calisthenics']),
  providerMapping('polar', 'Core Training', ['CORE', 'Core'], 'training'),
  providerMapping(
    'polar',
    'Crosscountry Running',
    ['CROSS_COUNTRY_RUNNING', 'Cross-country running'],
    'running',
    'backcountry'
  ),
  providerMapping('polar', 'Crosscountry Skiing', ['CROSS-COUNTRY_SKIING', 'Skiing'], 'cross_country_skiing'),
  providerMapping('polar', 'Crosstrainer', ['CROSS_TRAINER', 'Cross-trainer'], 'training', 'indoor_running'),
  {
    source: 'polar',
    names: ['STRETCHING', 'Stretching'],
    type: 'Stretching' as ActivityTypes,
    fitSubSport: 'flexibility_training'
  },
  providerMapping('polar', 'Curling', ['CURLING', 'Curling']),
  providerMapping('polar', 'Cycling', ['DUATHLON_CYCLING', 'Cycling', '(Duathlon) Cycling'], 'cycling'),
  providerMapping('polar', 'Running', ['DUATHLON_RUNNING', 'Running', '(Duathlon) Running'], 'running'),
  providerMapping('polar', 'E-Biking', ['E_BIKE', 'Electric biking'], 'e_biking'),
  providerMapping('polar', 'Video Gaming', ['ESPORTS', 'Esports']),
  providerMapping('polar', 'Finnish Baseball', ['FINNISH_BASEBALL', 'Finnish baseball']),
  providerMapping('polar', 'Fitness Boxing', ['FITNESS_BOXING', 'Fitness boxing'], 'boxing'),
  providerMapping('polar', 'Fitness Dancing', ['FITNESS_DANCING', 'Fitness dancing']),
  providerMapping('polar', 'Fitness Martial Arts', ['FITNESS_MARTIAL_ARTS', 'Fitness martial arts']),
  providerMapping('polar', 'Fitness Racing', ['FITNESS_RACING', 'Fitness Racing']),
  providerMapping('polar', 'Step Training', ['FITNESS_STEP', 'Step workout']),
  providerMapping('polar', 'Multisport', ['FREE_MULTISPORT', 'Multisport']),
  providerMapping('polar', 'Functional Training', ['FUNCTIONAL_TRAINING', 'Functional training'], 'training'),
  providerMapping('polar', 'Futsal', ['FUTSAL', 'Futsal']),
  providerMapping('polar', 'Gravel Cycling', ['GRAVEL', 'Gravel cycling'], 'cycling', 'gravel_cycling'),
  providerMapping('polar', 'Indoor Training', ['GROUP_EXERCISE', 'Group exercise'], 'training'),
  providerMapping('polar', 'Gymnastics', ['GYMNASTICK', 'Gymnastics']),
  providerMapping('polar', 'HIIT', ['HIIT', 'High-intensity interval training'], 'training'),
  providerMapping('polar', 'Jazz Dancing', ['JAZZ_DANCING', 'Jazz']),
  providerMapping('polar', 'Running', ['JOGGING', 'Jogging'], 'running'),
  providerMapping('polar', 'Judo', ['JUDO_MARTIAL_ARTS', 'Judo']),
  providerMapping('polar', 'Jump Rope', ['JUMP_ROPE', 'Rope skipping'], 'jump_rope'),
  providerMapping('polar', 'Kickbiking', ['KICKBIKE', 'Kickbiking'], 'cycling'),
  providerMapping('polar', 'Kickboxing', ['KICKBOXING_MARTIAL_ARTS', 'Kickboxing']),
  providerMapping('polar', 'Latin Dancing', ['LATIN_DANCING', 'Latin']),
  providerMapping('polar', 'LES MILLS BARRE', ['LES_MILLS_BARRE', 'LES MILLS BARRE']),
  providerMapping('polar', 'LES MILLS BODYATTACK', ['LES_MILLS_BODYATTACK', 'LES MILLS BODYATTACK']),
  providerMapping('polar', 'LES MILLS BODYBALANCE', ['LES_MILLS_BODYBALANCE', 'LES MILLS BODYBALANCE']),
  providerMapping('polar', 'LES MILLS BODYCOMBAT', ['LES_MILLS_BODYCOMBAT', 'LES MILLS BODYCOMBAT']),
  providerMapping('polar', 'LES MILLS BODYJAM', ['LES_MILLS_BODYJAM', 'LES MILLS BODYJAM']),
  providerMapping('polar', 'LES MILLS BODYPUMP', ['LES_MILLS_BODYPUMP', 'LES MILLS BODYPUMP']),
  providerMapping('polar', 'LES MILLS BODYSTEP', ['LES_MILLS_BODYSTEP', 'LES MILLS BODYSTEP']),
  providerMapping('polar', 'LES MILLS CORE', ['LES_MILLS_CXWORKS', 'LES MILLS CXWORX', 'LES MILLS CORE']),
  providerMapping('polar', 'LES MILLS GRIT Athletic', ['LES_MILLS_GRIT_ATHLETIC', 'LES MILLS GRIT Athletic']),
  providerMapping('polar', 'LES MILLS GRIT Cardio', ['LES_MILLS_GRIT_CARDIO', 'LES MILLS GRIT Cardio']),
  providerMapping('polar', 'LES MILLS GRIT Strength', ['LES_MILLS_GRIT_STRENGTH', 'LES MILLS GRIT Strength']),
  providerMapping('polar', 'LES MILLS RPM', ['LES_MILLS_RPM', 'LES MILLS RPM']),
  providerMapping('polar', "LES MILLS SH'BAM", ['LES_MILLS_SHBAM', "LES MILLS SH'BAM"]),
  providerMapping('polar', 'LES MILLS SPRINT', ['LES_MILLS_SPRINT', 'LES MILLS SPRINT']),
  providerMapping('polar', 'LES MILLS TONE', ['LES_MILLS_TONE', 'LES MILLS TONE']),
  providerMapping('polar', 'LES MILLS THE TRIP', ['LES_MILLS_TRIP', 'LES MILLS TRIP', 'LES MILLS THE TRIP']),
  {
    source: 'polar',
    names: ['MOBILITY_DYNAMIC', 'Mobility (dynamic)'],
    type: 'Dynamic Mobility' as ActivityTypes,
    fitSubSport: 'flexibility_training'
  },
  {
    source: 'polar',
    names: ['MOBILITY_STATIC', 'Mobility (static)'],
    type: 'Static Mobility' as ActivityTypes,
    fitSubSport: 'flexibility_training'
  },
  providerMapping('polar', 'Modern Dancing', ['MODERN_DANCING', 'Modern']),
  providerMapping('polar', 'Car Racing', ['MOTORSPORTS_CAR_RACING', 'Car racing'], 'driving'),
  providerMapping('polar', 'Motorcycle Enduro', ['MOTORSPORTS_ENDURO', 'Enduro'], 'motorcycling'),
  providerMapping('polar', 'Hard Enduro', ['MOTORSPORTS_HARD_ENDURO', 'Hard Enduro'], 'motorcycling'),
  providerMapping('polar', 'Motocross', ['MOTORSPORTS_MOTOCROSS', 'Motocorss'], 'motorcycling'),
  providerMapping('polar', 'Car Racing', ['MOTORSPORTS_ROADRACING', 'Road racing'], 'driving'),
  providerMapping('polar', 'Snocross', ['MOTORSPORTS_SNOCROSS', 'Snocross']),
  providerMapping(
    'polar',
    'Obstacle Racing',
    ['OBSTACLE_COURSE_RACING', 'Obstacle course racing'],
    'running',
    'obstacle'
  ),
  providerMapping('polar', 'Offroad Duathlon', ['OFFROADDUATHLON', 'Off-road duathlon']),
  providerMapping(
    'polar',
    'Mountain Biking',
    ['OFFROADDUATHLON_CYCLING', 'Mountain biking', '(Off-road duathlon) Mountain biking'],
    'cycling',
    'backcountry'
  ),
  providerMapping(
    'polar',
    'Trail Running',
    ['OFFROADDUATHLON_RUNNING', 'Trail running', '(Off-road duathlon) Trail running'],
    'running',
    'backcountry'
  ),
  providerMapping('polar', 'Offroad Triathlon', ['OFFROADTRIATHLON', 'Off-road triathlon']),
  providerMapping(
    'polar',
    'Mountain Biking',
    ['OFFROADTRIATHLON_CYCLING', 'Mountain biking', '(Off-road triathlon) Mountain biking'],
    'cycling',
    'backcountry'
  ),
  providerMapping(
    'polar',
    'Trail Running',
    ['OFFROADTRIATHLON_RUNNING', 'Trail running', '(Off-road triathlon) Trail running'],
    'running',
    'backcountry'
  ),
  providerMapping(
    'polar',
    'Open Water Swimming',
    ['OFFROADTRIATHLON_SWIMMING', 'Open water swimming', '(Off-road triathlon) Open water swimming'],
    'swimming',
    'backcountry'
  ),
  providerMapping(
    'polar',
    'Mountain Bike Orienteering',
    ['ORIENTEERING_MTB', 'Mountain bike orienteering'],
    'cycling',
    'backcountry'
  ),
  providerMapping(
    'polar',
    'Ski Orienteering',
    ['ORIENTEERING_SKI', 'Ski orienteering'],
    'cross_country_skiing',
    'backcountry'
  ),
  providerMapping('polar', 'Indoor Training', ['OTHER_INDOOR', 'Other indoor']),
  providerMapping('polar', 'Other', ['OTHER_OUTDOOR', 'Other outdoor']),
  providerMapping('polar', 'Padel', ['PADEL', 'Padel racing'], 'racket', 'padel'),
  providerMapping('polar', 'Hand Cycle', ['PARASPORTS_HAND_CYCLING', 'Handcycling'], 'cycling', 'hand_cycling'),
  providerMapping('polar', 'Sled Hockey', ['PARASPORTS_SLED_HOCKEY', 'Sled hockey'], 'hockey'),
  providerMapping(
    'polar',
    'Adaptive Water Skiing',
    ['PARASPORTS_WATER_SKIING', 'Adaptive water skiing'],
    'water_skiing'
  ),
  providerMapping('polar', 'Wheelchair Racing', ['PARASPORTS_WHEELCHAIR', 'Wheelchair racing']),
  providerMapping(
    'polar',
    'Wheelchair Basketball',
    ['PARASPORTS_WHEELCHAIR_BASKETBALL', 'Wheelchair basketball'],
    'basketball'
  ),
  providerMapping('polar', 'Wheelchair Tennis', ['PARASPORTS_WHEELCHAIR_TENNIS', 'Wheelchair tennis'], 'tennis'),
  providerMapping('polar', 'Swimming', ['POOL_SWIMMING', 'Pool swimming'], 'swimming'),
  providerMapping('polar', 'Horseback Riding', ['RIDING', 'Riding'], 'horseback_riding'),
  providerMapping('polar', 'Ringette', ['RINGETTE', 'Ringette'], 'ice_skating'),
  providerMapping('polar', 'Road Cycling', ['ROAD_BIKING', 'Road cycling'], 'cycling', 'road'),
  providerMapping('polar', 'Road Running', ['ROAD_RUNNING', 'Road running'], 'running', 'street'),
  providerMapping('polar', 'Inline Skating', ['ROLLER_BLADING', 'Roller skating']),
  providerMapping('polar', 'Classic Roller Skiing', ['ROLLER_SKIING_CLASSIC', 'Classic roller skiing']),
  providerMapping('polar', 'Skate Roller Skiing', ['ROLLER_SKIING_FREESTYLE', 'Freestyle roller skiing']),
  providerMapping('polar', 'Show Dancing', ['SHOW_DANCING', 'Show']),
  providerMapping(
    'polar',
    'Indoor Shooting',
    ['SHOOTING_SPORT_INDOOR', 'Shooting (indoor)', 'Shooting sport (indoor)']
  ),
  providerMapping('polar', 'Shooting', ['SHOOTING_SPORT_OUTDOOR', 'Shooting (outdoor)', 'Shooting sport (outdoor)']),
  providerMapping('polar', 'Skateboarding', ['SKATEBOARDING', 'Skateboarding']),
  providerMapping('polar', 'Indoor Skiing', ['SKIERG', 'Ski machine']),
  providerMapping('polar', 'Snowshoeing', ['SNOWSHOE_TREKKING', 'Snowshoe trekking'], 'snowshoeing'),
  {
    source: 'polar',
    names: ['SPINNING', 'Spinning'],
    type: 'Indoor Cycling' as ActivityTypes,
    fitSubSport: 'indoor_cycling'
  },
  providerMapping('polar', 'Stand Up Paddling', ['SUP'], 'stand_up_paddleboarding'),
  providerMapping('polar', 'Floor Climbing', ['STAIR_WORKOUT', 'Stair workout']),
  providerMapping('polar', 'Street Dancing', ['STREET_DANCING', 'Street']),
  providerMapping('polar', 'Taekwondo', ['TAEKWONDO_MARTIAL_ARTS', 'Taekwondo']),
  providerMapping('polar', 'Track Running', ['TRACK_AND_FIELD_RUNNING', 'Track&field running'], 'running', 'track'),
  providerMapping('polar', 'Treadmill', ['TREADMILL_RUNNING', 'Treadmill running'], 'running', 'treadmill'),
  providerMapping('polar', 'Cycling', ['TRIATHLON_CYCLING', 'Cycling', '(Triathlon) Cycling'], 'cycling'),
  providerMapping('polar', 'Running', ['TRIATHLON_RUNNING', 'Running', '(Triathlon) Running'], 'running'),
  providerMapping(
    'polar',
    'Open Water Swimming',
    ['TRIATHLON_SWIMMING', 'Open water swimming', '(Triathlon) Open water swimming'],
    'swimming'
  ),
  providerMapping('polar', 'Trotting', ['TROTTING', 'Trotting']),
  providerMapping('polar', 'Ultimate Disc', ['ULTIMATE', 'Ultimate']),
  providerMapping('polar', 'Ultra Running', ['ULTRARUNNING_RUNNING', 'Ultra running'], 'running'),
  providerMapping('polar', 'Indoor Climbing', ['VERTICALSPORTS_WALLCLIMBING', 'Climbing (indoor)']),
  providerMapping('polar', 'Rock Climbing', ['VERTICALSPORTS_OUTCLIMBING', 'Climbing (outdoor)'], 'rock_climbing'),
  providerMapping('polar', 'Water Sport', ['WATER_EXERCISE', 'Water sports']),
  providerMapping('polar', 'Water Running', ['WATER_RUNNING', 'Water running']),
  providerMapping('polar', 'Canoeing', ['WATERSPORTS_CANOEING', 'Canoeing'], 'kayaking'),
  providerMapping('polar', 'Kayaking', ['WATERSPORTS_KAYAKING', 'Kayaking'], 'kayaking'),
  providerMapping('polar', 'Kitesurfing', ['WATERSPORTS_KITESURFING', 'Kitesurfing'], 'kitesurfing'),
  providerMapping('polar', 'Sailing', ['WATERSPORTS_SAILING', 'Sailing'], 'sailing'),
  providerMapping('polar', 'Surfing', ['WATERSPORTS_SURFING', 'Surfing'], 'surfing'),
  providerMapping('polar', 'Wakeboarding', ['WATERSPORTS_WAKEBOARDING', 'Wakeboarding'], 'wakeboarding'),
  providerMapping('polar', 'Water Skiing', ['WATERSPORTS_WATERSKI', 'Water skiing'], 'water_skiing'),
  providerMapping('polar', 'Windsurfing', ['WATERSPORTS_WINDSURFING', 'Windsurfing'], 'windsurfing'),
  providerMapping(
    'polar',
    'Classic Crosscountry Skiing',
    ['XC_SKIING_CLASSIC', 'Classic XC skiing'],
    'cross_country_skiing'
  ),
  providerMapping('polar', 'Skate Skiing', ['XC_SKIING_FREESTYLE', 'Freestyle XC skiing'], 'cross_country_skiing'),
  providerMapping('strava', 'HIIT', ['HighIntensityIntervalTraining']),
  providerMapping('strava', 'Mountain Biking', ['MountainBikeRide']),
  providerMapping('strava', 'Physical Therapy', ['PhysicalTherapy']),
  providerMapping('strava', 'Sailing', ['Sail'], 'sailing'),
  providerMapping('strava', 'Skateboarding', ['Skateboard']),
  providerMapping('strava', 'Trail Running', ['TrailRun']),
  providerMapping('strava', 'Virtual Rowing', ['VirtualRow']),
];

const bySource = new Map<ActivityTypeSource, Map<string, ProviderActivityTypeMapping[]>>();
const commonAliases = new Map<string, ActivityTypes>();
for (const mapping of mappings) {
  const sourceMap = bySource.get(mapping.source) ?? new Map<string, ProviderActivityTypeMapping[]>();
  bySource.set(mapping.source, sourceMap);
  for (const name of mapping.names) {
    const key = normalize(name);
    const nameMappings = sourceMap.get(key) ?? [];
    nameMappings.push(mapping);
    sourceMap.set(key, nameMappings);
    if (!sourceSpecificNames.has(key)) commonAliases.set(key, mapping.type);
  }
}

/** Uses recorded manufacturer identity, rather than a device name or activity title. */
export function getActivityTypeSourceFromManufacturer(value: unknown): ActivityTypeSource | undefined {
  if (typeof value !== 'string') return undefined;
  switch (normalize(value.trim())) {
    case 'garmin':
    case 'garminfr405antfs':
      return 'garmin';
    case 'polar':
    case 'polarelectro':
      return 'polar';
    case 'strava':
      return 'strava';
    default:
      return undefined;
  }
}

export function resolveProviderActivityType(value: string, source?: ActivityTypeSource): ActivityTypes | null {
  return source ? (bySource.get(source)?.get(normalize(value))?.[0]?.type ?? null) : null;
}

export function resolveCommonActivityTypeAlias(value: string): ActivityTypes | null {
  return commonAliases.get(normalize(value)) ?? null;
}

/** Checks whether a recognized provider profile can refine this broad FIT parent. */
export function isCompatibleProviderFITParent(
  value: string,
  source: ActivityTypeSource | undefined,
  sport: string | null
): boolean {
  if (!source) return false;
  const parent = normalize(sport ?? '');
  return !!bySource
    .get(source)
    ?.get(normalize(value))
    ?.some(
      mapping =>
        parent === normalize(mapping.fitSport ?? 'generic') ||
        mapping.additionalFitContexts?.some(context => parent === normalize(context.sport))
    );
}

/** Refines a recognized profile only for compatible FIT context or an unspecified generic pair. */
export function resolveProviderFITProfile(
  value: unknown,
  source: ActivityTypeSource | undefined,
  sport: string | null,
  subSport: string | null
): ActivityTypes | null {
  if (typeof value !== 'string' || !source) return null;
  const nameMappings = bySource.get(source)?.get(normalize(value.trim()));
  if (!nameMappings) return null;
  const parent = normalize(sport ?? '');
  const child = normalize(subSport ?? 'generic');
  const mapping = nameMappings.find(
    candidate =>
      (parent === 'generic' && child === 'generic') ||
      (parent === normalize(candidate.fitSport ?? 'generic') &&
        child === normalize(candidate.fitSubSport ?? 'generic')) ||
      candidate.additionalFitContexts?.some(
        context => parent === normalize(context.sport) && child === normalize(context.subSport)
      )
  );
  return mapping?.type ?? null;
}
