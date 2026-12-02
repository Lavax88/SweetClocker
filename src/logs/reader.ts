import type { LogData } from './types';
import { getDeviceGateway, type DeviceGateway } from '../gateway';

export { parseLineToEntry } from './parser';

/**
 * Fetch logs via DeviceGateway.
 */
export async function getLogs(
  tailLines = 250,
  gateway: DeviceGateway = getDeviceGateway()
): Promise<LogData> {
  try {
    return await gateway.readLogs(tailLines);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      entries: [
        {
          raw: `[Error] Failed to read log file: ${msg}`,
          level: 'error',
          highlightedHtml: `[Error] Failed to read log file: ${msg}`
        }
      ],
      rawText: '',
      size: 0
    };
  }
}

/**
 * Clear log file via DeviceGateway.
 */
export async function clearLogs(gateway: DeviceGateway = getDeviceGateway()): Promise<boolean> {
  try {
    return await gateway.clearLogs();
  } catch (err) {
    console.error('Failed to clear logs:', err);
    return false;
  }
}

/**
 * Copy logs to clipboard.
 */
export async function copyLogs(
  textToCopy?: string,
  gateway: DeviceGateway = getDeviceGateway()
): Promise<boolean> {
  try {
    let text = textToCopy;
    if (!text) {
      const data = await getLogs(500, gateway);
      text = data.rawText;
    }

    if (!text) {
      return false;
    }

    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }

    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    textarea.remove();
    return true;
  } catch (err) {
    console.error('Failed to copy logs:', err);
    return false;
  }
}
