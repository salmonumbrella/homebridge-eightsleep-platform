import assert from "node:assert/strict";
import test from "node:test";

import { EightsleepPodPlatformAccessory, levelToTemp } from "./platformAccessory";
import { Side } from "./types";

type SetCallback = (err?: Error | null, value?: unknown) => void;
type GetCallback = (err?: Error | null, value?: unknown) => void;

class FakeCharacteristic {
  public value: unknown;

  setProps(): this {
    return this;
  }

  updateValue(value: unknown): this {
    this.value = value;
    return this;
  }

  on(): this {
    return this;
  }
}

class FakeService {
  private readonly characteristics = new Map<unknown, FakeCharacteristic>();

  setPrimaryService(): this {
    return this;
  }

  setCharacteristic(): this {
    return this;
  }

  getCharacteristic(characteristic: unknown): FakeCharacteristic {
    let value = this.characteristics.get(characteristic);
    if (!value) {
      value = new FakeCharacteristic();
      this.characteristics.set(characteristic, value);
    }
    return value;
  }
}

class FakeAccessory {
  public readonly displayName: string;
  public readonly context: Record<string, unknown>;
  private readonly services = new Map<unknown, FakeService>();

  constructor(context: Record<string, unknown>, accessoryInformation: unknown) {
    this.context = context;
    this.displayName = String(context.displayName);
    this.services.set(accessoryInformation, new FakeService());
  }

  getService(type: unknown): FakeService | null {
    return this.services.get(type) ?? null;
  }

  addService(type: unknown): FakeService {
    const service = new FakeService();
    this.services.set(type, service);
    return service;
  }

  getServiceById(): FakeService | null {
    return null;
  }

  removeService(): void {}
}

function createFixture() {
  const Service = {
    AccessoryInformation: "AccessoryInformation",
    HeaterCooler: "HeaterCooler",
    Switch: "Switch",
    TemperatureSensor: "TemperatureSensor",
    Lightbulb: "Lightbulb",
  } as const;

  const Characteristic = {
    Manufacturer: "Manufacturer",
    Model: "Model",
    SerialNumber: "SerialNumber",
    FirmwareRevision: "FirmwareRevision",
    HardwareRevision: "HardwareRevision",
    Name: "Name",
    Active: "Active",
    CurrentHeaterCoolerState: "CurrentHeaterCoolerState",
    TargetHeaterCoolerState: "TargetHeaterCoolerState",
    CurrentTemperature: "CurrentTemperature",
    CoolingThresholdTemperature: "CoolingThresholdTemperature",
    HeatingThresholdTemperature: "HeatingThresholdTemperature",
  } as const;

  const platform = {
    Service,
    Characteristic,
    log: {
      debug: () => {},
      info: () => {},
      error: () => {},
    },
  };

  const accessory = new FakeAccessory(
    {
      clientJSON: { email: "user@example.com", password: "pw" },
      userId: "user-1",
      side: Side.Left,
      displayName: "Eight Sleep Left",
      device: {
        deviceId: "device-1",
        leftUserId: "user-1",
        rightUserId: "user-2",
        modelString: "Pod 4",
        firmwareVersion: "1.0.0",
        sensorInfo: {
          serialNumber: "serial-1",
          hwRevision: "A",
          skuName: "Pod",
        },
      },
    },
    Service.AccessoryInformation,
  );

  const handler = new EightsleepPodPlatformAccessory(
    platform as unknown as never,
    accessory as unknown as never,
  );
  const heaterCooler = accessory.getService(Service.HeaterCooler);
  assert.ok(heaterCooler);

  return {
    Characteristic,
    handler,
    heaterCooler,
  };
}

async function callSet(
  fn: (value: unknown, cb: SetCallback) => Promise<void>,
  value: unknown,
): Promise<{ err: Error | null; result: unknown }> {
  let err: Error | null = null;
  let result: unknown;
  await fn(value, (callbackErr, callbackValue) => {
    err = callbackErr ?? null;
    result = callbackValue;
  });
  return { err, result };
}

async function callGet(
  fn: (cb: GetCallback) => Promise<void>,
): Promise<{ err: Error | null; result: unknown }> {
  let err: Error | null = null;
  let result: unknown;
  await fn((callbackErr, callbackValue) => {
    err = callbackErr ?? null;
    result = callbackValue;
  });
  return { err, result };
}

test("setCoolingThreshold clamps high temperatures and maps to non-positive level", async () => {
  const { handler } = createFixture();
  let nextLevel: number | null = null;
  (handler as unknown as { eightSleepPod: Record<string, unknown> }).eightSleepPod = {
    setLevel: async (level: number) => {
      nextLevel = level;
    },
  };

  const { err, result } = await callSet(handler.setCoolingThreshold, 80);

  assert.equal(err, null);
  assert.equal(result, 27);
  assert.equal(nextLevel, 0);
});

test("setHeatingThreshold clamps low temperatures and maps to non-negative level", async () => {
  const { handler } = createFixture();
  let nextLevel: number | null = null;
  (handler as unknown as { eightSleepPod: Record<string, unknown> }).eightSleepPod = {
    setLevel: async (level: number) => {
      nextLevel = level;
    },
  };

  const { err, result } = await callSet(handler.setHeatingThreshold, 10);

  assert.equal(err, null);
  assert.equal(result, 27);
  assert.equal(nextLevel, 0);
});

test("setActiveState refreshes HomeKit temperatures after turning on", async () => {
  const { Characteristic, handler, heaterCooler } = createFixture();
  let turnOnCalls = 0;
  (handler as unknown as { eightSleepPod: Record<string, unknown> }).eightSleepPod = {
    turnOn: async () => {
      turnOnCalls += 1;
    },
    getLevel: async () => 33,
    getDeviceHeatingLevel: async () => 50,
    getRoomTemperature: async () => 19,
  };

  const { err, result } = await callSet(handler.setActiveState, 1);

  assert.equal(err, null);
  assert.equal(result, 1);
  assert.equal(turnOnCalls, 1);
  assert.equal(
    heaterCooler.getCharacteristic(Characteristic.CurrentTemperature).value,
    levelToTemp(50),
  );
  assert.equal(
    heaterCooler.getCharacteristic(Characteristic.CoolingThresholdTemperature).value,
    27,
  );
  assert.equal(
    heaterCooler.getCharacteristic(Characteristic.HeatingThresholdTemperature).value,
    33,
  );
});

test("getCurrentTemperature falls back to room ambient when bed level is unavailable", async () => {
  const { handler } = createFixture();
  (handler as unknown as { eightSleepPod: Record<string, unknown> }).eightSleepPod = {
    isOn: async () => true,
    getDeviceHeatingLevel: async () => null,
    getRoomTemperature: async () => 21.5,
  };

  const { err, result } = await callGet(handler.getCurrentTemperature);

  assert.equal(err, null);
  assert.equal(result, 21.5);
});
