import { EightSleepClient } from "./EightSleepClient";
import {
  HotFlashStatus,
  Level,
  NextAlarmInfo,
  RoutinesResponse,
  Side,
  TemperatureStatus,
} from "./types";

interface EightSleepPodOpts {
  client: EightSleepClient;
  userId: string;
  deviceId: string;
  side: Side;
}

export default class EightSleepPod {
  private readonly client: EightSleepClient;
  private readonly userId: string;
  private readonly deviceId: string;
  private readonly side: Side;

  // Temperature status cache (short TTL to absorb HomeKit burst reads)
  private statusCache: TemperatureStatus | null = null;
  private statusCacheExpiry: number = 0;
  private static readonly STATUS_CACHE_TTL = 2500; // 2.5 seconds

  // Routine cache (5-minute TTL)
  private routinesCache: RoutinesResponse | null = null;
  private routinesCacheExpiry: number = 0;
  private static readonly CACHE_TTL = 5 * 60 * 1000; // 5 minutes

  constructor(opts: EightSleepPodOpts) {
    this.client = opts.client;
    this.userId = opts.userId;
    this.deviceId = opts.deviceId;
    this.side = opts.side;
  }

  private async getTemperatureStatus(forceRefresh = false): Promise<TemperatureStatus> {
    if (!forceRefresh && this.statusCache && Date.now() < this.statusCacheExpiry) {
      return this.statusCache;
    }
    const status = await this.client.getTemperatureStatus(this.userId);
    this.statusCache = status;
    this.statusCacheExpiry = Date.now() + EightSleepPod.STATUS_CACHE_TTL;
    return status;
  }

  private invalidateStatusCache(): void {
    this.statusCache = null;
    this.statusCacheExpiry = 0;
  }

  async isOn(): Promise<boolean> {
    const status = await this.getTemperatureStatus();
    return status.currentState.type !== "off";
  }

  async turnOn(): Promise<void> {
    await this.client.turnOn(this.userId);
    this.invalidateStatusCache();
  }

  async turnOff(): Promise<void> {
    await this.client.turnOff(this.userId);
    this.invalidateStatusCache();
  }

  async getStatus(): Promise<TemperatureStatus> {
    return this.getTemperatureStatus();
  }

  async getLevel(): Promise<Level> {
    const status = await this.getTemperatureStatus();
    return status.currentLevel as Level;
  }

  async getDeviceHeatingLevel(): Promise<number | null> {
    try {
      const levels = await this.client.getDeviceHeatingLevels(this.deviceId);
      if (this.side === Side.Right) return levels.right;
      return levels.left;
    } catch {
      return null;
    }
  }

  async setLevel(level: Level): Promise<void> {
    await this.client.setLevel(this.userId, level);
    this.invalidateStatusCache();
  }

  // Ambient temperature (returns null if endpoint unavailable)
  async getRoomTemperature(): Promise<number | null> {
    try {
      return await this.client.getAmbientTemperature(this.deviceId);
    } catch {
      return null;
    }
  }

  // Hot flash mode
  async getHotFlashStatus(): Promise<HotFlashStatus> {
    return this.client.getHotFlashStatus(this.userId);
  }

  async activateHotFlash(): Promise<void> {
    await this.client.activateHotFlash(this.userId);
    this.invalidateStatusCache();
  }

  async deactivateHotFlash(): Promise<void> {
    await this.client.deactivateHotFlash(this.userId);
    this.invalidateStatusCache();
  }

  // --- Routines & Alarms ---

  private async getRoutinesData(): Promise<RoutinesResponse> {
    if (this.routinesCache && Date.now() < this.routinesCacheExpiry) {
      return this.routinesCache;
    }
    const data = await this.client.getRoutines(this.userId);
    this.routinesCache = data;
    this.routinesCacheExpiry = Date.now() + EightSleepPod.CACHE_TTL;
    return data;
  }

  private invalidateRoutinesCache(): void {
    this.routinesCache = null;
    this.routinesCacheExpiry = 0;
  }

  async getNextAlarm(): Promise<NextAlarmInfo | null> {
    const data = await this.getRoutinesData();
    const nextAlarm = data.state.nextAlarm;

    if (!nextAlarm?.alarmId) {
      // No active next alarm — check for upcoming routine with disabled alarm
      const upcomingId = data.state.upcomingRoutineId;
      if (!upcomingId) return null;

      const routine = data.settings.routines.find((r) => r.id === upcomingId);
      if (!routine || !routine.alarms.length) return null;

      const alarm = routine.alarms[0];
      const time = routine.override?.alarms[0]?.time ?? alarm.timeWithOffset.time;
      return {
        alarmId: alarm.alarmId,
        routineId: routine.id,
        enabled: false,
        time,
      };
    }

    // Find the alarm in routines
    for (const routine of data.settings.routines) {
      if (routine.override) {
        for (const alarm of routine.override.alarms) {
          if (alarm.alarmId === nextAlarm.alarmId) {
            return {
              alarmId: nextAlarm.alarmId,
              routineId: routine.id,
              enabled: alarm.enabled,
              time: alarm.time,
            };
          }
        }
      }
      for (const alarm of routine.alarms) {
        if (alarm.alarmId === nextAlarm.alarmId) {
          return {
            alarmId: nextAlarm.alarmId,
            routineId: routine.id,
            enabled: alarm.enabled,
            time: alarm.timeWithOffset.time,
          };
        }
      }
    }

    return null;
  }

  async setNextAlarmEnabled(enabled: boolean): Promise<void> {
    const info = await this.getNextAlarm();
    if (!info) return;

    // Re-fetch fresh data for mutation
    this.invalidateRoutinesCache();
    const data = await this.getRoutinesData();
    const routine = data.settings.routines.find((r) => r.id === info.routineId);
    if (!routine) return;

    if (routine.override) {
      for (const alarm of routine.override.alarms) {
        if (alarm.alarmId === info.alarmId) {
          alarm.enabled = enabled;
          alarm.disabledIndividually = !enabled;
          await this.client.updateRoutine(this.userId, routine.id, routine);
          this.invalidateRoutinesCache();
          return;
        }
      }
    }

    for (const alarm of routine.alarms) {
      if (alarm.alarmId === info.alarmId) {
        alarm.enabled = enabled;
        alarm.disabledIndividually = !enabled;
        await this.client.updateRoutine(this.userId, routine.id, routine);
        this.invalidateRoutinesCache();
        return;
      }
    }
  }

  async setNextAlarmTime(timeHHMMSS: string): Promise<void> {
    const info = await this.getNextAlarm();
    if (!info) return;

    // Re-fetch fresh data for mutation
    this.invalidateRoutinesCache();
    const data = await this.getRoutinesData();
    const routine = data.settings.routines.find((r) => r.id === info.routineId);
    if (!routine) return;

    if (routine.override) {
      for (const alarm of routine.override.alarms) {
        if (alarm.alarmId === info.alarmId) {
          alarm.time = timeHHMMSS;
          await this.client.updateRoutine(this.userId, routine.id, routine);
          this.invalidateRoutinesCache();
          return;
        }
      }
    }

    for (const alarm of routine.alarms) {
      if (alarm.alarmId === info.alarmId) {
        alarm.timeWithOffset.time = timeHHMMSS;
        alarm.enabledSince = new Date().toISOString();
        await this.client.updateRoutine(this.userId, routine.id, routine);
        this.invalidateRoutinesCache();
        return;
      }
    }
  }
}
