import type { ExecResult, ExecOptions, SpawnHandle } from '../bridge/types';

export type { ExecResult, ExecOptions, SpawnHandle };

let callbackCounter = 0;

function getUniqueCallbackName(prefix: string): string {
  return `__sweetclocker_${prefix}_${Date.now()}_${callbackCounter++}`;
}

export function isKsuAvailable(): boolean {
  return typeof window !== 'undefined' && typeof window.ksu !== 'undefined';
}

/**
 * Execute a shell command via KernelSU's root execution API with timeout guard.
 * Pure transport: contains no UI or mock logic.
 */
export function exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
  const timeoutMs = options.timeoutMs ?? 10000;

  return new Promise((resolve, reject) => {
    if (!isKsuAvailable() || !window.ksu) {
      reject(new Error('KernelSU bridge (window.ksu) is not available'));
      return;
    }

    const callbackFuncName = getUniqueCallbackName('exec');
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      if (callbackFuncName in window) {
        delete window[callbackFuncName];
      }
      reject(new Error(`Command timed out after ${timeoutMs}ms: ${command.slice(0, 80)}...`));
    }, timeoutMs);

    window[callbackFuncName] = (errno: number, stdout: string, stderr: string) => {
      if (timedOut) return;
      clearTimeout(timer);
      delete window[callbackFuncName];
      resolve({ errno, stdout: stdout || '', stderr: stderr || '' });
    };

    try {
      window.ksu.exec(command, JSON.stringify(options), callbackFuncName);
    } catch (error) {
      clearTimeout(timer);
      delete window[callbackFuncName];
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/**
 * Spawn a continuous streaming shell process or managed polling loop over window.ksu.
 * Pure transport: contains no UI or mock logic.
 */
export function spawn(
  command: string,
  onLine: (line: string) => void,
  fallbackIntervalMs = 800
): SpawnHandle {
  if (!isKsuAvailable() || !window.ksu) {
    return {
      stop: () => {},
      done: Promise.reject(new Error('KernelSU bridge (window.ksu) is not available'))
    };
  }

  if (typeof window.ksu.spawn === 'function') {
    const callbackFuncName = getUniqueCallbackName('spawn');
    let active = true;
    let buffer = '';

    window[callbackFuncName] = (chunk: string) => {
      if (!active || !chunk) return;
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) onLine(trimmed);
      }
    };

    try {
      const pid = window.ksu.spawn(command, '{}', callbackFuncName);
      return {
        stop: () => {
          active = false;
          delete window[callbackFuncName];
          if (pid > 0) {
            exec(`kill -TERM ${pid} 2>/dev/null || kill -9 ${pid} 2>/dev/null`).catch(() => {});
          }
        },
        done: Promise.resolve(0)
      };
    } catch (err) {
      console.warn('window.ksu.spawn failed, falling back to managed exec loop:', err);
      delete window[callbackFuncName];
    }
  }

  let isRunning = true;
  let pollTimeout: ReturnType<typeof setTimeout> | null = null;

  const runLoop = async () => {
    if (!isRunning) return;
    try {
      const { errno, stdout } = await exec(command, { timeoutMs: 8000 });
      if (isRunning && errno === 0 && stdout) {
        for (const line of stdout.split('\n')) {
          const trimmed = line.trim();
          if (trimmed) onLine(trimmed);
        }
      }
    } catch (err) {
      console.error('Error during ksuTransport poll tick:', err);
    }
    if (isRunning) {
      pollTimeout = setTimeout(runLoop, fallbackIntervalMs);
    }
  };

  runLoop();

  return {
    stop: () => {
      isRunning = false;
      if (pollTimeout) {
        clearTimeout(pollTimeout);
        pollTimeout = null;
      }
    },
    done: Promise.resolve(0)
  };
}
