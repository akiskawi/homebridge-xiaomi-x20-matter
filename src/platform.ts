import {
  API,
  Characteristic,
  DynamicPlatformPlugin,
  Logger,
  PlatformAccessory,
  PlatformConfig,
  Service,
  MatterAccessory,
} from 'homebridge';

import { MatterVacuumBridge } from './matterBridge';
import { RoborockClient, RoborockRoom } from './roborockClient';
import {
  PLATFORM_NAME,
  PLUGIN_NAME,
  RoborockDeviceConfig,
  RoborockPlatformConfig,
} from './settings';

interface ActiveDevice {
  client: RoborockClient;
  bridge: MatterVacuumBridge;
  pollTimer: NodeJS.Timeout;
}

export class RoborockMatterPlatform implements DynamicPlatformPlugin {
  public readonly Service: typeof Service;
  public readonly Characteristic: typeof Characteristic;

  private readonly devices: Map<string, ActiveDevice> = new Map();
  private readonly matterAccessories: Map<string, MatterAccessory> = new Map();

  constructor(
    public readonly log: Logger,
    public readonly config: PlatformConfig,
    public readonly api: API,
  ) {
    this.Service = api.hap.Service;
    this.Characteristic = api.hap.Characteristic;

    this.log.info(
      `Xiaomi X20+ Matter platform loaded on Homebridge ${api.serverVersion}`,
    );
    this.log.debug(
      `Matter available=${api.isMatterAvailable()} enabled=${api.isMatterEnabled()}`,
    );

    // Wait for Homebridge to finish launching before we do anything
    this.api.on('didFinishLaunching', () => {
      this.discoverDevices().catch((err) => {
        this.log.error(`Discovery failed: ${err}`);
      });
    });

    this.api.on('shutdown', () => {
      this.teardown().catch((err) => {
        this.log.warn(`Shutdown cleanup failed: ${err}`);
      });
    });
  }

  // Matter devices are cached independently. Remove the short-lived auxiliary
  // maintenance accessory created by an unreleased prototype; Apple Home
  // rendered a standalone FilterMaintenance service as unsupported.
  configureAccessory(accessory: PlatformAccessory) {
    if (accessory.context?.kind === 'main-brush-maintenance') {
      this.log.info(
        `Removing obsolete HomeKit maintenance accessory "${accessory.displayName}"`,
      );
      this.api.unregisterPlatformAccessories(
        PLUGIN_NAME,
        PLATFORM_NAME,
        [accessory],
      );
      return;
    }

    this.log.debug(
      'Ignoring cached accessory (Matter devices are self-managed)',
    );
  }

  configureMatterAccessory(accessory: MatterAccessory) {
    this.log.info(
      `Loaded cached Matter accessory "${accessory.displayName}" (${accessory.UUID})`,
    );
    this.matterAccessories.set(accessory.UUID, accessory);
  }

  private async discoverDevices() {
    this.log.info('Starting Xiaomi X20+ Matter discovery');
    this.log.debug(
      `Matter status: available=${this.api.isMatterAvailable()} enabled=${this.api.isMatterEnabled()} api=${this.api.matter ? 'present' : 'missing'}`,
    );

    if (!this.api.isMatterEnabled() || !this.api.matter) {
      this.log.error(
        'Matter is not enabled for this Homebridge instance. Enable bridge.matter before using this plugin.',
      );
      return;
    }

    const platformConfig = this.config as unknown as RoborockPlatformConfig;

    if (!platformConfig.devices?.length) {
      this.log.warn(
        'No devices configured. Add an X20+ under the XiaomiX20Matter platform.',
      );
      return;
    }

    this.log.info(
      `Configured X20+ devices: ${platformConfig.devices.length}. Cached Matter accessories: ${this.matterAccessories.size}.`,
    );

    for (const deviceConfig of platformConfig.devices) {
      await this.startDevice(deviceConfig);
    }
  }

  private async startDevice(deviceConfig: RoborockDeviceConfig) {
    const { name, ip, token, pollInterval = 10_000 } = deviceConfig;

    if (!name || !ip || !token) {
      this.log.warn('Skipping device with missing name, ip, or token.');
      return;
    }

    if (this.devices.has(ip)) {
      this.log.warn(`Skipping duplicate device config for ${ip}`);
      return;
    }

    if (!/^[0-9a-fA-F]{32}$/.test(token)) {
      this.log.error(`Skipping "${name}": token must be 32 hexadecimal characters.`);
      return;
    }

    this.log.info(
      `Setting up device "${name}" at ${ip} with poll interval ${pollInterval} ms`,
    );
    const client = new RoborockClient(ip, token, this.log);
    const bridge = new MatterVacuumBridge(
      deviceConfig,
      client,
      this.api,
      this.log,
      this.matterAccessories,
    );

    try {
      await client.connect();
      await bridge.updateModel(client.getModel());
      await this.discoverRooms(deviceConfig, client);
      this.log.info(
        `Detected "${name}" miio model before Matter registration: ${client.getModel()}`,
      );
    } catch (err) {
      this.log.error(
        `Could not verify "${name}" over LAN before Matter registration: ${err}`,
      );
      client.destroy();
      return;
    }

    try {
      this.log.info(`Registering "${name}" as a Matter robotic vacuum`);
      await bridge.start();
    } catch (err) {
      this.log.error(`Failed to register Matter device "${name}": ${err}`);
      client.destroy();
      return;
    }

    this.devices.set(ip, {
      client,
      bridge,
      pollTimer: this.createPollTimer(name, client, bridge, pollInterval),
    });
    this.log.info(`Device "${name}" is registered with Matter`);

    // Initial connection and state push. If this fails, the poll loop keeps
    // retrying so the Matter device can still be discovered and commissioned.
    try {
      if (!client.isConnected()) {
        await client.connect();
        await bridge.updateModel(client.getModel());
      }
      await bridge.updateModel(client.getModel());
      const state = await client.getState();
      await bridge.updateState(state);
      this.log.info(
        `Initial state for "${name}" (${client.getModel()}): status=${state.status}, battery=${state.batteryLevel}%, fan=${state.fanSpeed}%, error=${state.errorCode}`,
      );
    } catch (err) {
      this.log.warn(
        `Could not connect to "${name}" or fetch initial state yet: ${err}. Will retry every ${pollInterval} ms.`,
      );
    }
  }

  private async discoverRooms(
    deviceConfig: RoborockDeviceConfig,
    client: RoborockClient,
  ): Promise<void> {
    const configuredRooms = deviceConfig.rooms ?? [];

    try {
      const discoveredRooms = await client.getRoomMapping();
      if (!discoveredRooms.length) {
        if (configuredRooms.length) {
          this.log.info(
            `Using ${configuredRooms.length} manually configured room(s) for "${deviceConfig.name}"`,
          );
        }
        return;
      }

      deviceConfig.rooms = this.mergeRooms(discoveredRooms, configuredRooms);
      this.log.info(
        `Using ${deviceConfig.rooms.length} room ID(s) discovered from LAN schedules for "${deviceConfig.name}"`,
      );
    } catch (err) {
      const fallback = configuredRooms.length
        ? ` Using ${configuredRooms.length} manually configured room(s).`
        : ' Room selection will be unavailable.';
      this.log.warn(
        `Could not discover rooms for "${deviceConfig.name}" over LAN: ${err}.${fallback}`,
      );
    }
  }

  private mergeRooms(
    discoveredRooms: RoborockRoom[],
    configuredRooms: RoborockDeviceConfig['rooms'],
  ): RoborockRoom[] {
    const configuredNames = new Map(
      (configuredRooms ?? [])
        .filter((room) => Number.isInteger(room.segmentId) && room.name?.trim())
        .map((room) => [room.segmentId, room.name.trim()]),
    );
    const merged = discoveredRooms.map((room) => ({
      ...room,
      name: configuredNames.get(room.segmentId) || room.name,
    }));
    const discoveredIds = new Set(merged.map((room) => room.segmentId));

    for (const room of configuredRooms ?? []) {
      if (
        Number.isInteger(room.segmentId)
        && room.name?.trim()
        && !discoveredIds.has(room.segmentId)
      ) {
        merged.push(room);
      }
    }

    return merged;
  }

  private createPollTimer(
    name: string,
    client: RoborockClient,
    bridge: MatterVacuumBridge,
    pollInterval: number,
  ): NodeJS.Timeout {
    let pollInFlight = false;
    return setInterval(async () => {
      if (pollInFlight) {
        this.log.debug(`[X20] Skipping overlapping poll for "${name}"`);
        return;
      }
      pollInFlight = true;
      try {
        if (!client.isConnected()) {
          this.log.info(`[X20] "${name}" is offline, retrying LAN connection`);
          await client.connect();
          await bridge.updateModel(client.getModel());
        }

        const state = await client.getState();
        await bridge.updateState(state);
      } catch (err) {
        this.log.warn(`Poll failed for "${name}": ${err}`);
      } finally {
        pollInFlight = false;
      }
    }, pollInterval);
  }

  private async teardown() {
    this.log.info('Shutting down all Xiaomi X20+ Matter devices...');
    for (const [ip, { client, bridge, pollTimer }] of this.devices) {
      clearInterval(pollTimer);
      await bridge.stop();
      client.destroy();
      this.log.debug(`Stopped device at ${ip}`);
    }
    this.devices.clear();
  }
}
