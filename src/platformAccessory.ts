import {
  CharacteristicGetCallback,
  CharacteristicSetCallback,
  CharacteristicValue,
  PlatformAccessory,
  Service,
} from "homebridge";

import { EightSleepClient } from "./EightSleepClient";
import EightSleepPod from "./EightSleepPod";
import { EightSleepPodPlatformPlugin } from "./platform";
import { Device, Side } from "./types";

const INACTIVE = 0;
const IDLE = 1;
const HEATING = 2;
const COOLING = 3;
const AUTO = 0;
const HEAT = 1;
const COOL = 2;
const DEFAULT_ROOM_TEMP_C = 20;

// Eight Sleep level-to-celsius lookup table (from the Eight Sleep app)
// The app does not use an algebraic formula — this is the official mapping.
export const RAW_TO_CELSIUS: [number, number][] = [
  [-100, 13],
  [-97, 14],
  [-94, 15],
  [-91, 16],
  [-83, 17],
  [-75, 18],
  [-67, 19],
  [-58, 20],
  [-50, 21],
  [-42, 22],
  [-33, 23],
  [-25, 24],
  [-17, 25],
  [-8, 26],
  [0, 27],
  [6, 28],
  [11, 29],
  [17, 30],
  [22, 31],
  [28, 32],
  [33, 33],
  [39, 34],
  [44, 35],
  [50, 36],
  [56, 37],
  [61, 38],
  [67, 39],
  [72, 40],
  [78, 41],
  [83, 42],
  [89, 43],
  [100, 44],
];

const MIN_TEMP_C = 13;
const NEUTRAL_TEMP_C = 27;
const MAX_TEMP_C = 44;

const COOLING_MIN_TEMP_C = MIN_TEMP_C;
const COOLING_MAX_TEMP_C = NEUTRAL_TEMP_C;
const HEATING_MIN_TEMP_C = NEUTRAL_TEMP_C;
const HEATING_MAX_TEMP_C = MAX_TEMP_C;

export function levelToTemp(level: number): number {
  let closestTemp = 27;
  let minDiff = 200;
  for (const [key, temp] of RAW_TO_CELSIUS) {
    const diff = Math.abs(key - level);
    if (diff < minDiff) {
      minDiff = diff;
      closestTemp = temp;
    }
  }
  return closestTemp;
}

export function tempToLevel(temp: number): number {
  let closestKey = 0;
  let minDiff = 200;
  for (const [key, value] of RAW_TO_CELSIUS) {
    const diff = Math.abs(value - temp);
    if (diff < minDiff) {
      minDiff = diff;
      closestKey = key;
    }
  }
  return closestKey;
}

export function clampTemp(temp: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, temp));
}

export class EightsleepPodPlatformAccessory {
  private heaterCoolerService: Service;
  private eightSleepPod: EightSleepPod;
  private targetHeatCool: 1 | 2 = HEAT;

  constructor(
    private readonly platform: EightSleepPodPlatformPlugin,
    private readonly accessory: PlatformAccessory,
  ) {
    const device: Device = this.accessory.context.device;
    const client = new EightSleepClient(this.accessory.context.clientJSON);
    const userId: string = this.accessory.context.userId;

    const side: Side = this.accessory.context.side ?? Side.Solo;
    this.eightSleepPod = new EightSleepPod({ client, userId, deviceId: device.deviceId, side });

    // Accessory information
    this.accessory
      .getService(this.platform.Service.AccessoryInformation)!
      .setCharacteristic(this.platform.Characteristic.Manufacturer, "Eight Sleep")
      .setCharacteristic(
        this.platform.Characteristic.Model,
        device.modelString || device.sensorInfo?.skuName || "Pod",
      )
      .setCharacteristic(
        this.platform.Characteristic.SerialNumber,
        device.sensorInfo?.serialNumber || "unknown",
      )
      .setCharacteristic(
        this.platform.Characteristic.FirmwareRevision,
        device.firmwareVersion || "unknown",
      )
      .setCharacteristic(
        this.platform.Characteristic.HardwareRevision,
        device.sensorInfo?.hwRevision || "unknown",
      );

    // Remove stale services from cache (hot flash, room temp, alarm time)
    const staleSubtypes = ["hot-flash", "room-temp", "alarm-time", "alarm-switch"];
    for (const subtype of staleSubtypes) {
      for (const ServiceType of [
        this.platform.Service.Switch,
        this.platform.Service.TemperatureSensor,
        this.platform.Service.Lightbulb,
      ]) {
        const stale = this.accessory.getServiceById(ServiceType, subtype);
        if (stale) {
          this.platform.log.info("Removing stale service:", subtype);
          this.accessory.removeService(stale);
        }
      }
    }

    // --- HeaterCooler Service (temperature control) ---
    this.heaterCoolerService =
      this.accessory.getService(this.platform.Service.HeaterCooler) ||
      this.accessory.addService(this.platform.Service.HeaterCooler);

    this.heaterCoolerService.setPrimaryService(true);
    this.heaterCoolerService.setCharacteristic(
      this.platform.Characteristic.Name,
      accessory.context.displayName,
    );

    this.heaterCoolerService
      .getCharacteristic(this.platform.Characteristic.Active)
      .on("get", this.getActiveState)
      .on("set", this.setActiveState);

    this.heaterCoolerService
      .getCharacteristic(this.platform.Characteristic.CurrentHeaterCoolerState)
      .on("get", this.getCurrentHeaterCoolerState);

    this.heaterCoolerService
      .getCharacteristic(this.platform.Characteristic.TargetHeaterCoolerState)
      .on("get", this.getTargetHeaterCoolerState)
      .on("set", this.setTargetHeaterCoolerState);

    this.heaterCoolerService
      .getCharacteristic(this.platform.Characteristic.CurrentTemperature)
      .setProps({ minValue: 0, maxValue: 50 })
      .updateValue(DEFAULT_ROOM_TEMP_C)
      .on("get", this.getCurrentTemperature);

    // Cooling threshold (displayed as "Cooling to X°" in HomeKit)
    // Default to neutral so mode can be chosen explicitly.
    this.heaterCoolerService
      .getCharacteristic(this.platform.Characteristic.CoolingThresholdTemperature)
      .setProps({ minValue: COOLING_MIN_TEMP_C, maxValue: COOLING_MAX_TEMP_C, minStep: 1 })
      .updateValue(NEUTRAL_TEMP_C)
      .on("get", this.getCoolingThreshold)
      .on("set", this.setCoolingThreshold);

    // Heating threshold (displayed as "Heating to X°" in HomeKit)
    this.heaterCoolerService
      .getCharacteristic(this.platform.Characteristic.HeatingThresholdTemperature)
      .setProps({ minValue: HEATING_MIN_TEMP_C, maxValue: HEATING_MAX_TEMP_C, minStep: 1 })
      .updateValue(NEUTRAL_TEMP_C)
      .on("get", this.getHeatingThreshold)
      .on("set", this.setHeatingThreshold);
  }

  // --- Active (on/off) ---

  /** Push all temperature-related characteristics to HomeKit based on current level. */
  private async pushTempsToHomeKit(level: number): Promise<void> {
    // CurrentTemperature = actual bed surface temp from device sensor (what the bed IS now)
    const deviceLevel = await this.eightSleepPod.getDeviceHeatingLevel();
    if (deviceLevel != null) {
      this.heaterCoolerService
        .getCharacteristic(this.platform.Characteristic.CurrentTemperature)
        .updateValue(levelToTemp(deviceLevel));
    } else {
      // Fallback to room ambient if device level unavailable
      const roomTemp = await this.eightSleepPod.getRoomTemperature();
      this.heaterCoolerService
        .getCharacteristic(this.platform.Characteristic.CurrentTemperature)
        .updateValue(roomTemp ?? DEFAULT_ROOM_TEMP_C);
    }

    // Thresholds = target from Eight Sleep level (what the pod is AIMING for)
    const targetTemp = levelToTemp(level);
    this.heaterCoolerService
      .getCharacteristic(this.platform.Characteristic.CoolingThresholdTemperature)
      .updateValue(clampTemp(targetTemp, COOLING_MIN_TEMP_C, COOLING_MAX_TEMP_C));
    this.heaterCoolerService
      .getCharacteristic(this.platform.Characteristic.HeatingThresholdTemperature)
      .updateValue(clampTemp(targetTemp, HEATING_MIN_TEMP_C, HEATING_MAX_TEMP_C));
    if (level > 0) {
      this.targetHeatCool = HEAT;
    } else if (level < 0) {
      this.targetHeatCool = COOL;
    }
  }

  private async refreshTempsForActiveState(active: boolean): Promise<void> {
    if (active) {
      const level = await this.eightSleepPod.getLevel();
      await this.pushTempsToHomeKit(level);
      return;
    }

    const roomTemp = await this.eightSleepPod.getRoomTemperature();
    this.heaterCoolerService
      .getCharacteristic(this.platform.Characteristic.CurrentTemperature)
      .updateValue(roomTemp ?? DEFAULT_ROOM_TEMP_C);
  }

  getActiveState = async (cb: CharacteristicGetCallback): Promise<void> => {
    let on: boolean;
    try {
      this.platform.log.debug("Get Active");
      on = await this.eightSleepPod.isOn();
      this.platform.log.debug("Get Active ->", on);
      cb(null, on ? 1 : 0);
    } catch (err) {
      this.platform.log.error("Get Active Error ->", err);
      cb(err as Error);
      return;
    }
    // Proactively push current temperatures to avoid stale values after state changes
    try {
      await this.refreshTempsForActiveState(on);
    } catch (err) {
      this.platform.log.debug("Failed to update temp after getActive:", err);
    }
  };

  setActiveState = async (active: CharacteristicValue, cb: CharacteristicSetCallback) => {
    try {
      this.platform.log.debug("Set Active", active);
      if (active) {
        await this.eightSleepPod.turnOn();
        cb(null, 1);
      } else {
        await this.eightSleepPod.turnOff();
        cb(null, 0);
      }
    } catch (err) {
      this.platform.log.error("Set Active Error ->", err);
      cb(err as Error);
      return;
    }
    // Proactively push temperatures so HomeKit doesn't show stale values
    try {
      await this.refreshTempsForActiveState(Boolean(active));
    } catch (err) {
      this.platform.log.debug("Failed to update temp after setActive:", err);
    }
  };

  // --- Heater/Cooler State ---

  getCurrentHeaterCoolerState = async (cb: CharacteristicGetCallback): Promise<void> => {
    try {
      this.platform.log.debug("Get CurrentHeaterCoolerState");
      const status = await this.eightSleepPod.getStatus();
      if (status.currentState.type === "off") {
        this.platform.log.debug("Get CurrentHeaterCoolerState ->", INACTIVE);
        cb(null, INACTIVE);
        return;
      }
      if (status.currentLevel === 0) {
        cb(null, IDLE);
      } else if (status.currentLevel > 0) {
        cb(null, HEATING);
      } else {
        cb(null, COOLING);
      }
    } catch (err) {
      this.platform.log.error("Get CurrentHeaterCoolerState Error ->", err);
      cb(err as Error);
    }
  };

  getTargetHeaterCoolerState = async (cb: CharacteristicGetCallback): Promise<void> => {
    try {
      this.platform.log.debug("Get TargetHeaterCoolerState");
      const status = await this.eightSleepPod.getStatus();
      if (status.currentState.type === "off") {
        cb(null, AUTO);
        return;
      }
      if (status.currentLevel > 0) {
        this.targetHeatCool = HEAT;
      } else if (status.currentLevel < 0) {
        this.targetHeatCool = COOL;
      }
      cb(null, this.targetHeatCool);
    } catch (err) {
      this.platform.log.error("Get TargetHeaterCoolerState Error ->", err);
      cb(err as Error);
    }
  };

  setTargetHeaterCoolerState = async (
    state: CharacteristicValue,
    cb: CharacteristicSetCallback,
  ) => {
    try {
      this.platform.log.debug("Set TargetHeaterCoolerState", state);
      const level = await this.eightSleepPod.getLevel();
      if (state === AUTO) {
        cb(null, this.targetHeatCool);
        return;
      }
      const targetHeatCool = state as 1 | 2;
      if (level === 0) {
        this.targetHeatCool = targetHeatCool;
        cb(null, targetHeatCool);
        return;
      }
      const factor = targetHeatCool === HEAT ? 1 : -1;
      const nextLevel = Math.abs(level) * factor;
      if (level !== nextLevel) {
        await this.eightSleepPod.setLevel(nextLevel);
      }
      this.targetHeatCool = targetHeatCool;
      cb(null, targetHeatCool);
    } catch (err) {
      this.platform.log.error("Set TargetHeaterCoolerState Error ->", err);
      cb(err as Error);
    }
  };

  // --- Threshold Temperatures (level mapped to celsius for HomeKit display) ---

  getCoolingThreshold = async (cb: CharacteristicGetCallback): Promise<void> => {
    try {
      this.platform.log.debug("Get CoolingThresholdTemperature");
      const level = await this.eightSleepPod.getLevel();
      const temp = clampTemp(levelToTemp(level), COOLING_MIN_TEMP_C, COOLING_MAX_TEMP_C);
      this.platform.log.debug("Get CoolingThresholdTemperature ->", temp, "(level:", level, ")");
      cb(null, temp);
    } catch (err) {
      this.platform.log.error("Get CoolingThresholdTemperature Error ->", err);
      cb(err as Error);
    }
  };

  setCoolingThreshold = async (value: CharacteristicValue, cb: CharacteristicSetCallback) => {
    try {
      const temp = clampTemp(value as number, COOLING_MIN_TEMP_C, COOLING_MAX_TEMP_C);
      this.platform.log.debug("Set CoolingThresholdTemperature", temp);
      const level = Math.min(0, tempToLevel(temp));
      this.platform.log.debug("Set CoolingThresholdTemperature -> level", level);
      await this.eightSleepPod.setLevel(level);
      this.targetHeatCool = COOL;
      cb(null, temp);
    } catch (err) {
      this.platform.log.error("Set CoolingThresholdTemperature Error ->", err);
      cb(err as Error);
    }
  };

  getHeatingThreshold = async (cb: CharacteristicGetCallback): Promise<void> => {
    try {
      this.platform.log.debug("Get HeatingThresholdTemperature");
      const level = await this.eightSleepPod.getLevel();
      const temp = clampTemp(levelToTemp(level), HEATING_MIN_TEMP_C, HEATING_MAX_TEMP_C);
      this.platform.log.debug("Get HeatingThresholdTemperature ->", temp, "(level:", level, ")");
      cb(null, temp);
    } catch (err) {
      this.platform.log.error("Get HeatingThresholdTemperature Error ->", err);
      cb(err as Error);
    }
  };

  setHeatingThreshold = async (value: CharacteristicValue, cb: CharacteristicSetCallback) => {
    try {
      const temp = clampTemp(value as number, HEATING_MIN_TEMP_C, HEATING_MAX_TEMP_C);
      this.platform.log.debug("Set HeatingThresholdTemperature", temp);
      const level = Math.max(0, tempToLevel(temp));
      this.platform.log.debug("Set HeatingThresholdTemperature -> level", level);
      await this.eightSleepPod.setLevel(level);
      this.targetHeatCool = HEAT;
      cb(null, temp);
    } catch (err) {
      this.platform.log.error("Set HeatingThresholdTemperature Error ->", err);
      cb(err as Error);
    }
  };

  // --- Current Temperature ---
  // When ON: show actual bed surface temp from device sensor (currentDeviceLevel)
  // When OFF: show room ambient temp

  getCurrentTemperature = async (cb: CharacteristicGetCallback): Promise<void> => {
    try {
      this.platform.log.debug("Get CurrentTemperature");
      const isOn = await this.eightSleepPod.isOn();
      if (isOn) {
        const deviceLevel = await this.eightSleepPod.getDeviceHeatingLevel();
        if (deviceLevel != null) {
          const temp = levelToTemp(deviceLevel);
          this.platform.log.debug(
            "Get CurrentTemperature (bed surface) ->",
            temp,
            "(deviceLevel:",
            deviceLevel,
            ")",
          );
          cb(null, temp);
        } else {
          // Fallback to room ambient if device level unavailable
          const temp = await this.eightSleepPod.getRoomTemperature();
          this.platform.log.debug("Get CurrentTemperature (room ambient fallback) ->", temp);
          cb(null, temp ?? 20);
        }
      } else {
        const temp = await this.eightSleepPod.getRoomTemperature();
        this.platform.log.debug("Get CurrentTemperature (room ambient) ->", temp);
        cb(null, temp ?? 20);
      }
    } catch (err) {
      this.platform.log.error("Get CurrentTemperature Error ->", err);
      cb(null, DEFAULT_ROOM_TEMP_C);
    }
  };
}
