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
}

export type MilesByLevel = Record<RiskLevel, number>;

export interface RouteSummary {
  miles_by_level: MilesByLevel;
  avg_risk: number;
  max_level: RiskLevel;
  checkpoint_count: number;
}

export interface Stop { kind: "break_30min" | "rest_10h"; mile: number; start_utc: string; duration_s: number }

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
  checkpoints: Checkpoint[];
}

export type ReasonCode =
  | "only_route" | "fewest_no_travel_miles" | "fewest_severe_miles" | "fewest_high_miles"
  | "lowest_avg_risk" | "shortest_time" | "shortest_distance" | "tie";

export interface Recommendation {
  route_id: RouteId;
  reason_code: ReasonCode;
  reason: string;
  avoids_no_travel: boolean;
  ranking: RouteId[];
}

export interface ApiWarning {
  code: "fewer_than_three_routes" | "no_safe_route" | "severe_on_recommended" | "weather_gap_filled";
  message: string;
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

export type ErrorCode =
  | "validation_error" | "not_found" | "method_not_allowed" | "location_not_found" | "same_location"
  | "route_not_found" | "route_too_long" | "too_many_checkpoints" | "beyond_forecast" | "upstream_error"
  | "fixture_missing" | "upstream_timeout" | "internal_error";

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    fields?: Record<string, string>;
    service?: "geocoding" | "routing" | "weather";
  };
}
