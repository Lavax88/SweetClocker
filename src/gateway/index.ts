import type { DeviceGateway } from './types';
import { isKsuAvailable } from './ksuTransport';
import { KsuGateway } from './ksuGateway';
import { InMemoryGateway } from './memoryGateway';

export type {
  DeviceGateway,
  DeviceMetadata,
  IoApplyPayload,
  NetApplyPayload,
  ResetScope,
  StreamHandle,
  StreamOptions,
  ThemeWallpaperColors
} from './types';
export { KsuGateway } from './ksuGateway';
export { InMemoryGateway, type InMemoryGatewayOptions } from './memoryGateway';

let activeGateway: DeviceGateway | null = null;

function isDevOrTestEnvironment(): boolean {
  const metaEnv = (import.meta as unknown as { env?: { DEV?: boolean; MODE?: string } }).env;
  if (metaEnv?.DEV || metaEnv?.MODE === 'test') {
    return true;
  }
  return !isKsuAvailable();
}

export function createDeviceGateway(): DeviceGateway {
  if (isDevOrTestEnvironment()) {
    return new InMemoryGateway();
  }
  return new KsuGateway();
}

export function getDeviceGateway(): DeviceGateway {
  if (!activeGateway) {
    activeGateway = createDeviceGateway();
  }
  return activeGateway;
}

export function setDeviceGateway(gateway: DeviceGateway | null): void {
  activeGateway = gateway;
}
