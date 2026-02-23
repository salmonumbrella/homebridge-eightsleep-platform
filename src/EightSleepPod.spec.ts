import assert from "node:assert/strict";
import test from "node:test";

import { EightSleepClient } from "./EightSleepClient";
import EightSleepPod from "./EightSleepPod";
import { AlarmSettings, RoutinesResponse, Side, TemperatureStatus } from "./types";

const defaultAlarmSettings: AlarmSettings = {
  vibration: {
    enabled: true,
    powerLevel: 10,
    pattern: "normal",
  },
  thermal: {
    enabled: false,
    level: 0,
  },
};

function createRoutinesResponse(): RoutinesResponse {
  return {
    state: {
      nextAlarm: {
        nextTimestamp: "2026-02-24T13:00:00.000Z",
        alarmId: "alarm-1",
      },
      upcomingRoutineId: "routine-1",
    },
    settings: {
      routines: [
        {
          id: "routine-1",
          days: ["mon"],
          alarms: [
            {
              alarmId: "alarm-1",
              enabled: true,
              disabledIndividually: false,
              timeWithOffset: { time: "07:00:00" },
              settings: defaultAlarmSettings,
            },
          ],
          override: {
            routineEnabled: true,
            alarms: [
              {
                alarmId: "alarm-1",
                enabled: true,
                disabledIndividually: false,
                time: "06:30:00",
                settings: defaultAlarmSettings,
              },
            ],
          },
        },
      ],
    },
  };
}

test("setNextAlarmTime updates override alarm when next alarm is an override", async () => {
  let updateRoutineCalls = 0;
  let updatedRoutine: RoutinesResponse["settings"]["routines"][number] | null = null;

  const client = {
    getTemperatureStatus: async (): Promise<TemperatureStatus> => ({
      currentState: { type: "smart" },
      currentLevel: 0,
    }),
    turnOn: async () => {},
    turnOff: async () => {},
    setLevel: async () => {},
    getAmbientTemperature: async () => null,
    getDeviceHeatingLevels: async () => ({ left: 0, right: 0 }),
    getHotFlashStatus: async () => ({ isActive: false }),
    activateHotFlash: async () => {},
    deactivateHotFlash: async () => {},
    getRoutines: async () => structuredClone(createRoutinesResponse()),
    updateRoutine: async (
      _userId: string,
      _routineId: string,
      routine: RoutinesResponse["settings"]["routines"][number],
    ) => {
      updateRoutineCalls += 1;
      updatedRoutine = structuredClone(routine);
    },
  } as unknown as EightSleepClient;

  const pod = new EightSleepPod({
    client,
    userId: "user-1",
    deviceId: "device-1",
    side: Side.Left,
  });
  await pod.setNextAlarmTime("06:45:00");

  assert.equal(updateRoutineCalls, 1);
  assert.ok(updatedRoutine);
  assert.equal(updatedRoutine.override?.alarms[0].time, "06:45:00");
  assert.equal(updatedRoutine.alarms[0].timeWithOffset.time, "07:00:00");
});

test("temperature status cache is reused and invalidated after writes", async () => {
  let getStatusCalls = 0;
  let setLevelCalls = 0;
  let currentLevel = 20;

  const client = {
    getTemperatureStatus: async (): Promise<TemperatureStatus> => {
      getStatusCalls += 1;
      return {
        currentState: { type: "smart" },
        currentLevel,
      };
    },
    turnOn: async () => {},
    turnOff: async () => {},
    setLevel: async (_userId: string, level: number) => {
      setLevelCalls += 1;
      currentLevel = level;
    },
    getAmbientTemperature: async () => null,
    getDeviceHeatingLevels: async () => ({ left: 0, right: 0 }),
    getHotFlashStatus: async () => ({ isActive: false }),
    activateHotFlash: async () => {},
    deactivateHotFlash: async () => {},
    getRoutines: async () => structuredClone(createRoutinesResponse()),
    updateRoutine: async () => {},
  } as unknown as EightSleepClient;

  const pod = new EightSleepPod({
    client,
    userId: "user-1",
    deviceId: "device-1",
    side: Side.Left,
  });

  const on = await pod.isOn();
  const levelBefore = await pod.getLevel();
  const statusBefore = await pod.getStatus();

  assert.equal(on, true);
  assert.equal(levelBefore, 20);
  assert.equal(statusBefore.currentLevel, 20);
  assert.equal(getStatusCalls, 1);

  await pod.setLevel(30);
  assert.equal(setLevelCalls, 1);

  const levelAfter = await pod.getLevel();
  assert.equal(levelAfter, 30);
  assert.equal(getStatusCalls, 2);
});

test("status cache is invalidated by turnOn/turnOff and hot-flash mutators", async () => {
  let getStatusCalls = 0;
  let turnOnCalls = 0;
  let turnOffCalls = 0;
  let activateHotFlashCalls = 0;
  let deactivateHotFlashCalls = 0;

  const client = {
    getTemperatureStatus: async (): Promise<TemperatureStatus> => {
      getStatusCalls += 1;
      return {
        currentState: { type: "smart" },
        currentLevel: 10,
      };
    },
    turnOn: async () => {
      turnOnCalls += 1;
    },
    turnOff: async () => {
      turnOffCalls += 1;
    },
    setLevel: async () => {},
    getAmbientTemperature: async () => null,
    getDeviceHeatingLevels: async () => ({ left: 0, right: 0 }),
    getHotFlashStatus: async () => ({ isActive: false }),
    activateHotFlash: async () => {
      activateHotFlashCalls += 1;
    },
    deactivateHotFlash: async () => {
      deactivateHotFlashCalls += 1;
    },
    getRoutines: async () => structuredClone(createRoutinesResponse()),
    updateRoutine: async () => {},
  } as unknown as EightSleepClient;

  const pod = new EightSleepPod({
    client,
    userId: "user-1",
    deviceId: "device-1",
    side: Side.Left,
  });

  await pod.getStatus();
  assert.equal(getStatusCalls, 1);

  await pod.turnOff();
  await pod.getStatus();
  assert.equal(turnOffCalls, 1);
  assert.equal(getStatusCalls, 2);

  await pod.turnOn();
  await pod.getStatus();
  assert.equal(turnOnCalls, 1);
  assert.equal(getStatusCalls, 3);

  await pod.activateHotFlash();
  await pod.getStatus();
  assert.equal(activateHotFlashCalls, 1);
  assert.equal(getStatusCalls, 4);

  await pod.deactivateHotFlash();
  await pod.getStatus();
  assert.equal(deactivateHotFlashCalls, 1);
  assert.equal(getStatusCalls, 5);
});
