import {
  API,
  Characteristic,
  DynamicPlatformPlugin,
  Logger,
  PlatformAccessory,
  PlatformConfig,
  Service,
} from "homebridge";
import { EightsleepPodPlatformAccessory } from "./platformAccessory";
import { PLATFORM_NAME, PLUGIN_NAME } from "./settings";
import { EightSleepClient } from "./EightSleepClient";
import { Device, Side } from "./types";

export interface EightSleepPodPlatformPluginConfig extends PlatformConfig {
  email: string;
  password: string;
}

export class EightSleepPodPlatformPlugin implements DynamicPlatformPlugin {
  public readonly Service!: typeof Service;
  public readonly Characteristic!: typeof Characteristic;

  public readonly accessories: PlatformAccessory[] = [];
  private client!: EightSleepClient;

  constructor(
    public readonly log: Logger,
    public readonly config: EightSleepPodPlatformPluginConfig,
    public readonly api: API,
  ) {
    this.Service = this.api.hap.Service;
    this.Characteristic = this.api.hap.Characteristic;

    this.log.debug("Initializing platform:", this.config.name);

    // Homebridge calls configureAccessory() before constructor completes,
    // so this.accessories may already be populated with cached accessories.
    let cached;
    if (this.accessories.length) {
      const ctx = this.accessories[0].context.clientJSON;
      if (ctx && ctx.email === this.config.email && ctx.password === this.config.password) {
        cached = ctx;
      }
    }
    this.client = new EightSleepClient(
      cached ?? {
        email: this.config.email,
        password: this.config.password,
      },
    );

    this.api.on("didFinishLaunching", async () => {
      this.log.debug("Executed didFinishLaunching callback");
      await this.discoverDevices();
    });
  }

  configureAccessory(accessory: PlatformAccessory) {
    this.log.info("Loading accessory from cache:", accessory.displayName);
    this.accessories.push(accessory);
  }

  async discoverDevices() {
    try {
      await this.client.login();
    } catch (err) {
      this.log.error("Eight Sleep login failed:", err);
      return;
    }

    let me;
    try {
      me = await this.client.getMe();
    } catch (err) {
      this.log.error("Eight Sleep getMe failed:", err);
      return;
    }

    let devices: Device[];
    try {
      devices = await Promise.all(me.devices.map((id) => this.client.getDevice(id)));
    } catch (err) {
      this.log.error("Eight Sleep getDevice failed:", err);
      return;
    }

    const userAccessCache = new Map<string, boolean>();
    const canAccessUserTemperature = async (userId: string): Promise<boolean> => {
      const cached = userAccessCache.get(userId);
      if (cached !== undefined) {
        return cached;
      }
      try {
        await this.client.getTemperatureStatus(userId);
        userAccessCache.set(userId, true);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const unauthorized = /Eight Sleep API error \((401|403)\b/.test(message);
        if (unauthorized) {
          this.log.warn(
            `Skipping side for user ${userId}: authenticated account cannot access this user's temperature endpoint`,
          );
          userAccessCache.set(userId, false);
          return false;
        }

        this.log.warn(
          `Temperature access check failed for user ${userId}; keeping side enabled and deferring retry to runtime`,
        );
        userAccessCache.set(userId, true);
        return true;
      }
    };

    const allAccessoryIds = new Set<string>();

    for (const device of devices) {
      const isSplitBed = device.leftUserId !== device.rightUserId;

      // Build side configs: each side gets its own userId for API calls
      const sideConfigs: Array<{
        bedId: string;
        side: Side;
        displayName: string;
        userId: string;
      }> = isSplitBed
        ? [
            {
              bedId: `${device.deviceId}:left`,
              side: Side.Left,
              displayName: "Eight Sleep Left",
              userId: device.leftUserId,
            },
            {
              bedId: `${device.deviceId}:right`,
              side: Side.Right,
              displayName: "Eight Sleep Right",
              userId: device.rightUserId,
            },
          ]
        : [
            {
              bedId: `${device.deviceId}:both`,
              side: Side.Solo,
              displayName: "Eight Sleep",
              userId: device.leftUserId,
            },
          ];

      const sideConfigsWithAccess = await Promise.all(
        sideConfigs.map(async (config) => ({
          ...config,
          canAccess: await canAccessUserTemperature(config.userId),
        })),
      );
      const accessibleSideConfigs = sideConfigsWithAccess.filter((config) => config.canAccess);

      if (!accessibleSideConfigs.length) {
        this.log.warn(
          "Skipping device; no accessible user sides for this account:",
          device.deviceId,
        );
        continue;
      }

      for (const { bedId, side, displayName, userId } of accessibleSideConfigs) {
        const accessoryId = this.api.hap.uuid.generate(bedId);
        allAccessoryIds.add(accessoryId);

        const existingAccessory = this.accessories.find((a) => a.UUID === accessoryId);

        if (existingAccessory) {
          this.log.info("Restoring existing accessory from cache:", displayName);
          existingAccessory.displayName = displayName;
          existingAccessory.context.clientJSON = this.client.toJSON();
          existingAccessory.context.device = device;
          existingAccessory.context.displayName = displayName;
          existingAccessory.context.side = side;
          existingAccessory.context.userId = userId;
          this.api.updatePlatformAccessories([existingAccessory]);
          new EightsleepPodPlatformAccessory(this, existingAccessory);
          continue;
        }

        this.log.info("Adding new accessory:", displayName);
        const accessory = new this.api.platformAccessory(displayName, accessoryId);
        accessory.context.clientJSON = this.client.toJSON();
        accessory.context.device = device;
        accessory.context.displayName = displayName;
        accessory.context.side = side;
        accessory.context.userId = userId;
        new EightsleepPodPlatformAccessory(this, accessory);
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      }
    }

    const removedAccessories = this.accessories.filter(({ UUID }) => !allAccessoryIds.has(UUID));
    if (removedAccessories.length) {
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, removedAccessories);
    }
  }
}
