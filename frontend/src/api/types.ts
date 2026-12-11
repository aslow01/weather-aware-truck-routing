export type RiskLevel = "low" | "moderate" | "high" | "severe" | "no_travel";
export type RiskScore = 0 | 1 | 2 | 3 | 4;
export type RouteId = "A" | "B" | "C";
export type DataMode = "live" | "fixture";
export type Scenario = "live" | "demo";
export type WeatherSource = "open-meteo" | "synthetic";

export interface ExampleTrip { label: string; origin: string; destination: string; tz: string; scenario: Scenario }

export interface ConfigResponse {
  now_utc: string;
  mode: DataMode;
  intervals_mi: number[];
  default_interval_mi: number;
  departure_window_utc: { min: string; max: string };
  weight_lb: { min: number; max: number; default: number };
  heatmap_max_hour: number; // 48
  examples: ExampleTrip[];
  attribution: string;
}

export interface Place { query: string; label: string; lat: number; lon: number }

export interface PlanRequestEcho {
  origin: Place;
  destination: Place;
  departure_local: string;
  tz: string;
  departure_utc: string;
  weight_lb: number;
  interval_mi: number;
  scenario: Scenario;
}

export interface CheckpointWeather {
  forecast_time_utc: string; // slot start
  wind_mph: number;
  gust_mph: number | null;
  rain_in_hr: number;
  snow_in_hr: number;
  filled: boolean;
}

export type LoadRule = "none" | "severe_wind_35_44_over_40000_lb" | "no_travel_wind_45_54_over_30000_lb";

// Why a checkpoint has its level: the variable that decided and the threshold it crossed (v1.4).
export type DeciderVariable = "wind" | "rain" | "snow";
export interface Decider {
  variable: DeciderVariable;
  value: number;                 // as displayed
  unit: "mph" | "in/hr";
  level: RiskLevel;              // the checkpoint level (after the load rule)
  threshold: number;             // lower edge of the band the value is in
  strict: boolean;               // true: the value is over the threshold (>), not at it (>=)
  band: { level: RiskLevel; min: number; max: number | null }; // level the value alone reaches, and its edges
  load_rule: LoadRule;
  load: { weight_lb: number; over_lb: number } | null;
}

// A text of the API as data: the front end writes the sentence in the chosen language (v1.4).
export type CheckpointReasonCode =
  | "all_clear" | "wind_band" | "wind_load_rule" | "wind_no_travel_any_load" | "precip_band" | "precip_no_travel";
export type CheckpointReason =
  | { code: "all_clear"; params: Record<string, never> }
  | { code: "wind_band"; params: { value: number; from: number; to: number; level: RiskLevel } }
  | { code: "wind_load_rule"; params: { value: number; from: number; to: number; weight_lb: number; over_lb: number; level: RiskLevel } }
  | { code: "wind_no_travel_any_load"; params: { value: number } }
  | { code: "precip_band"; params: { variable: "rain" | "snow"; value: number; from: number; to: number; level: RiskLevel } }
  | { code: "precip_no_travel"; params: { variable: "rain" | "snow"; value: number; over: number } };

export interface Checkpoint {
  index: number;
  lat: number;
  lon: number;
  mile: number;
  represented_mi: number;
  eta_utc: string;
  weather: CheckpointWeather;
  levels: { wind_table: RiskLevel; wind: RiskLevel; rain: RiskLevel; snow: RiskLevel };
  load_rule: LoadRule;
  level: RiskLevel;
  score: RiskScore;
  reasons: string[];
  reasons_data: CheckpointReason[]; // same length and order as `reasons`
  decider: Decider | null;          // null at Low
}

export type MilesByLevel = Record<RiskLevel, number>;

export interface RouteSummary {
  miles_by_level: MilesByLevel;
  avg_risk: number;
  max_level: RiskLevel;
  checkpoint_count: number;
}

export interface Stop {
  kind: "break_30min" | "rest_10h";
  mile: number;
  start_utc: string;
  duration_s: number;
  lat: number; // where the truck is when the stop starts: the point to give GET /api/stops
  lon: number;
}

// "Why this score?": miles x weight = points per level; the average is the number the recommendation compares (v1.4).
export interface ScoreRow { level: RiskLevel; weight: RiskScore; miles: number; points: number }
export interface ScoreBreakdown {
  levels: ScoreRow[];   // low, moderate, high, severe, no_travel
  points_total: number; // sum of the rows
  distance_mi: number;
  avg_risk: number;     // computed from unrounded miles: points_total / distance_mi can differ by <= 0.01
}

export interface RouteOption {
  id: RouteId;
  name: string;
  source: "osrm_primary" | "osrm_alternative" | "via_waypoint";
  distance_mi: number;
  driving_s: number;
  duration_s: number;      // driving + stops
  osrm_duration_s: number;
  departure_utc: string;
  arrival_utc: string;
  stops: Stop[];
  geometry: string;
  rank: number;
  recommended: boolean;
  summary: RouteSummary;
  score_breakdown: ScoreBreakdown;
  checkpoints: Checkpoint[];
}

export type ReasonCode =
  | "only_route" | "fewest_no_travel_miles" | "fewest_severe_miles" | "fewest_high_miles"
  | "lowest_avg_risk" | "shortest_time" | "shortest_distance" | "tie";

export type RecommendationMetric =
  "no_travel_mi" | "severe_mi" | "high_mi" | "avg_risk" | "duration" | "distance_mi";
export interface RecommendationReason {
  code: ReasonCode; // equals Recommendation.reason_code
  params: {
    winner: RouteId;
    metric: RecommendationMetric | null;  // null for only_route and tie
    unit: "mi" | "score" | "min" | null;
    equal_on: RecommendationMetric[];     // what the compared routes had in common before the deciding metric
    winner_value: number | null;
    others: { route_id: RouteId; value: number }[]; // best first
    avoids_no_travel: boolean;
    slower_min: number | null;            // "N min slower than Route A, the fastest route"
    tie_routes: RouteId[];
  };
}

export interface Recommendation {
  route_id: RouteId;
  reason_code: ReasonCode;
  reason: string;
  reason_data: RecommendationReason;
  avoids_no_travel: boolean;
  ranking: RouteId[];
}

export interface ApiWarning {
  code: "fewer_than_three_routes" | "no_safe_route" | "severe_on_recommended" | "weather_gap_filled";
  message: string;
  params: { count?: 1 | 2; severe_mi?: number }; // fewer_than_three_routes: count; severe_on_recommended: severe_mi
}

export interface PlanMeta {
  mode: DataMode;
  weather_source: WeatherSource;
  generated_at: string;
  sources: { routing: string; geocoding: string; weather: string };
  timings_ms: Record<string, number>;
}

export interface PlanResponse {
  request: PlanRequestEcho;
  routes: RouteOption[];
  recommendation: Recommendation;
  warnings: ApiWarning[];
  heatmap_query: string;
  meta: PlanMeta;
}

export interface HeatmapResponse {
  start_utc: string;
  hours: number;   // 49
  step_s: number;  // 3600
  tz: string;
  weight_lb: number;
  cell: { dlat: number; dlon: number; spacing_mi: number; half_width_mi: number };
  count: number;
  lat: number[];
  lon: number[];
  risk: number[];              // -1..4, index p * hours + h
  wind_mph: number[];
  rain_in_hr_x1000: number[];
  snow_in_hr_x1000: number[];
  meta: { mode: DataMode; weather_source: WeatherSource; generated_at: string; timings_ms: Record<string, number> };
}

// GET /api/stops (3.4a)
export type StopKind = "truck_stop" | "service_area" | "rest_area" | "fuel" | "parking";
export type StopNeed = "any" | "rest" | "fuel";

export interface StopPlace {
  id: string;                // "node/123", "way/456", "relation/789"
  kind: StopKind;
  name: string | null;       // plain text, render as text only
  brand: string | null;
  lat: number;
  lon: number;
  distance_mi: number;       // straight line from the requested point
  hgv: "yes" | "designated" | "no" | "unknown";
  hgv_diesel: boolean | null;
  hgv_spaces: number | null; // truck parking spaces, when mapped
  toilets: boolean | null;
  shower: boolean | null;
  open_24_7: boolean | null;
  osm_url: string;
}

export interface StopsResponse {
  request: { lat: number; lon: number; radius_mi: number; limit: number; need: StopNeed };
  stops: StopPlace[];        // nearest first; stops[0] is the "Suggested stop"
  total: number;             // matches inside the radius before `limit`
  meta: { mode: DataMode; source: "openstreetmap"; attribution: string; generated_at: string; timings_ms: Record<string, number> };
}

// The same message as data, per field (v1.4). `params` depend on `code` (table in 3.5).
export interface FieldData { code: string; params: Record<string, unknown> }

export type ErrorCode =
  | "validation_error" | "not_found" | "method_not_allowed" | "location_not_found" | "same_location"
  | "route_not_found" | "route_too_long" | "too_many_checkpoints" | "beyond_forecast" | "upstream_error"
  | "fixture_missing" | "upstream_timeout" | "internal_error";

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    fields?: Record<string, string>;
    fields_data?: Record<string, FieldData>; // present whenever `fields` is
    service?: "geocoding" | "routing" | "weather" | "stops";
  };
}
