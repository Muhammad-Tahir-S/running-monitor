// Activity groups for every Apple Health workout type (HKWorkoutActivityType, without the prefix).
// Sessions are classified within their group, so a lifter's hard session is judged against lifting,
// not against running.

export type ActivityGroup =
  | 'run'
  | 'walk' // walking, hiking: counted as training only when hard or long
  | 'cycle'
  | 'swim'
  | 'cardio' // rowing, elliptical, stairs, skiing, paddling, skating …
  | 'strength'
  | 'intervals' // HIIT, cross training, combat sports, climbing …
  | 'sport' // team and racket sports, dance …
  | 'recovery' // yoga, pilates, stretching, cool-downs: never counted as training load
  | 'other';

export const GROUPS: ActivityGroup[] = ['run', 'walk', 'cycle', 'swim', 'cardio', 'strength', 'intervals', 'sport', 'recovery', 'other'];

const MAP: Record<string, ActivityGroup> = {
  Running: 'run',
  Walking: 'walk', Hiking: 'walk', WheelchairWalkPace: 'walk',
  Cycling: 'cycle', HandCycling: 'cycle',
  Swimming: 'swim', WaterFitness: 'swim', SwimBikeRun: 'cardio', Transition: 'other',
  Rowing: 'cardio', Elliptical: 'cardio', StairClimbing: 'cardio', Stairs: 'cardio', StepTraining: 'cardio',
  CrossCountrySkiing: 'cardio', DownhillSkiing: 'cardio', Snowboarding: 'cardio', SnowSports: 'cardio',
  Paddling: 'cardio', PaddleSports: 'cardio', Sailing: 'cardio', Surfing: 'cardio', SurfingSports: 'cardio',
  SkatingSports: 'cardio', Skating: 'cardio', WaterSports: 'cardio', MixedCardio: 'cardio', JumpRope: 'intervals',
  WheelchairRunPace: 'run', Fitness: 'cardio',
  TraditionalStrengthTraining: 'strength', FunctionalStrengthTraining: 'strength', CoreTraining: 'strength',
  HighIntensityIntervalTraining: 'intervals', CrossTraining: 'intervals', MixedMetabolicCardioTraining: 'intervals',
  Boxing: 'intervals', Kickboxing: 'intervals', MartialArts: 'intervals', Wrestling: 'intervals', Climbing: 'intervals',
  Fencing: 'intervals',
  Soccer: 'sport', Basketball: 'sport', Tennis: 'sport', Badminton: 'sport', Squash: 'sport', Racquetball: 'sport',
  TableTennis: 'sport', Pickleball: 'sport', Volleyball: 'sport', AmericanFootball: 'sport', AustralianFootball: 'sport',
  Rugby: 'sport', Hockey: 'sport', Lacrosse: 'sport', Handball: 'sport', Cricket: 'sport', Baseball: 'sport',
  Softball: 'sport', Golf: 'sport', DiscSports: 'sport', Bowling: 'sport', Archery: 'sport', Curling: 'sport',
  Equestrian: 'sport', Hunting: 'sport', Fishing: 'sport', Play: 'sport', TrackAndField: 'run',
  Dance: 'sport', CardioDance: 'sport', SocialDance: 'sport', DanceInspiredTraining: 'sport', Barre: 'recovery',
  Yoga: 'recovery', Pilates: 'recovery', MindAndBody: 'recovery', Flexibility: 'recovery', TaiChi: 'recovery',
  Cooldown: 'recovery', PreparationAndRecovery: 'recovery',
  Other: 'other',
};

export function groupOf(type: string): ActivityGroup {
  return MAP[type] ?? 'other';
}

/** Groups whose sessions carry training load (walks count only when hard or long). */
export const isTraining = (g: ActivityGroup) => g !== 'recovery' && g !== 'walk';

/** Groups where distance is meaningful for "long". */
export const hasDistance = (g: ActivityGroup) => g === 'run' || g === 'walk' || g === 'cycle' || g === 'swim' || g === 'cardio';
