// Side identifiers for Eight Sleep Pod beds
export enum Side {
  Solo = "solo",
  Left = "left",
  Right = "right",
}

// Temperature levels: -100 to +100
// Negative = cooling, Positive = heating, 0 = neutral
// The API accepts fine-grained values (e.g., -57), not just multiples of 10.
export type Level = number;

// OAuth2 token response from auth-api.8slp.net
export interface TokenResponse {
  access_token: string;
  expires_in: number;
  token_type: string;
  userId: string;
}

// Eight Sleep user profile from GET /users/me
export interface UserProfile {
  userId: string;
  devices: string[];
  currentDevice: {
    id: string;
    side: string; // "left" or "right"
  };
  email: string;
}

// Eight Sleep device from GET /devices/:id
export interface Device {
  deviceId: string;
  leftUserId: string;
  rightUserId: string;
  modelString?: string;
  firmwareVersion?: string;
  sensorInfo?: {
    skuName?: string;
    serialNumber?: string;
    hwRevision?: string;
  };
}

// Temperature status from GET /users/:userId/temperature
export interface TemperatureStatus {
  // Typed as number (not Level) because the API returns fine-grained values like -57
  // that don't align with the Level union type's multiples of 10.
  currentLevel: number;
  currentState: {
    type: "off" | "smart" | "bedtime" | "initial" | string;
  };
}

// Hot flash mode status from GET /users/:userId/temperature/hot-flash-mode
export interface HotFlashStatus {
  isActive: boolean;
}

// Serializable client state for Homebridge accessory context persistence
export interface EightSleepClientJSON {
  email: string;
  password: string;
  accessToken?: string;
  tokenExpiry?: number;
}

// Ambient metrics from GET /devices/:deviceId/metrics/ambient
export interface AmbientMetrics {
  metrics?: {
    roomTemperature?: {
      timeseries?: Array<{ value: number }>;
    };
  };
}

// Alarm settings within a routine
export interface AlarmSettings {
  vibration: {
    enabled: boolean;
    powerLevel: number;
    pattern: string;
  };
  thermal: {
    enabled: boolean;
    level: number;
  };
}

// An alarm entry within a routine
export interface Alarm {
  alarmId: string;
  enabled: boolean;
  disabledIndividually: boolean;
  enabledSince?: string;
  timeWithOffset: {
    time: string; // "HH:MM:SS"
  };
  settings: AlarmSettings;
  dismissUntil?: string;
  snoozeUntil?: string;
}

// Override alarm (slightly different structure — "time" instead of "timeWithOffset")
export interface OverrideAlarm {
  alarmId?: string;
  enabled: boolean;
  disabledIndividually: boolean;
  time: string; // "HH:MM:SS"
  settings: AlarmSettings;
  dismissUntil?: string;
  snoozeUntil?: string;
}

// Routine override for next-alarm exceptions
export interface RoutineOverride {
  routineEnabled: boolean;
  alarms: OverrideAlarm[];
}

// A routine from GET /v2/users/{userId}/routines
export interface Routine {
  id: string;
  days: string[];
  bedtime?: {
    time: string;
    dayOffset: string;
  };
  alarms: Alarm[];
  override?: RoutineOverride;
}

// Response from GET app-api.8slp.net/v2/users/{userId}/routines
export interface RoutinesResponse {
  settings: {
    routines: Routine[];
  };
  state: {
    nextAlarm?: {
      nextTimestamp: string;
      alarmId: string;
    };
    upcomingRoutineId?: string;
  };
}

// Parsed next-alarm info for HomeKit consumption
export interface NextAlarmInfo {
  alarmId: string;
  routineId: string;
  enabled: boolean;
  time: string; // "HH:MM:SS"
}
