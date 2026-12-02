import { describe, it, expect } from 'vitest';
import { parseTelemetryOutput, formatGpuFreq, type ProcCpuTimes } from './parse';

const SAMPLE_RAW_TICK_1 = [
  '0|schedutil|307200|2016000|1305600',
  '1|schedutil|307200|2016000|1305600',
  '2|schedutil|499200|3014400|1612800',
  '7|schedutil|614400|3206400|1996800',
  '---',
  'cpu-0-0|38500',
  'cpu-0-1|39000',
  'cpu-1-0|41000',
  'cpu-2-0|45000',
  'gpu-0|42000',
  '---',
  'cpu0 100 0 50 850 0 0 0 0',
  'cpu1 200 0 100 700 0 0 0 0',
  'cpu2 300 0 100 600 0 0 0 0',
  'cpu7 400 0 100 500 0 0 0 0',
  '---',
  '1|0',
  '---',
  '35|443000000|264000000|937000000|Adreno825|msm-adreno-tz|msm-adreno-tz performance|264000000 443000000 937000000',
  '---',
  '0|307200|2016000|schedutil|schedutil performance|307200 1305600 2016000',
  '2|499200|3014400|schedutil|schedutil performance|499200 1612800 3014400',
  '7|614400|3206400|schedutil|schedutil performance|614400 1996800 3206400'
].join('\n');

const SAMPLE_RAW_TICK_2 = SAMPLE_RAW_TICK_1.replace(
  'cpu0 100 0 50 850 0 0 0 0',
  'cpu0 150 0 75 900 0 0 0 0' // +75 active, +125 total => 60% usage
);

describe('parseTelemetryOutput (pure)', () => {
  it('returns null on empty or malformed input', () => {
    expect(parseTelemetryOutput('')).toBeNull();
    expect(parseTelemetryOutput('only|one|section')).toBeNull();
  });

  it('formats GPU frequencies from Hz/kHz/MHz consistently', () => {
    expect(formatGpuFreq(937000000)).toBe(937);
    expect(formatGpuFreq(443000)).toBe(443);
    expect(formatGpuFreq(264)).toBe(264);
    expect(formatGpuFreq(0)).toBe(0);
  });

  it('computes CPU delta usage purely without mutating prevCpuTimes', () => {
    const initialTimes: Record<string, ProcCpuTimes> = {};
    const first = parseTelemetryOutput(SAMPLE_RAW_TICK_1, initialTimes);
    expect(first).not.toBeNull();
    // initialTimes must remain unmutated
    expect(Object.keys(initialTimes)).toHaveLength(0);
    expect(first!.snapshot.cores[0]?.usage).toBe(0);
    expect(first!.snapshot.cores[0]?.temp).toBe(39);
    expect(first!.snapshot.gpu.model).toBe('Adreno 825');
    expect(first!.snapshot.gpu.temp).toBe(42);
    expect(first!.snapshot.serviceRunning).toBe(true);
    expect(first!.snapshot.bypassActive).toBe(false);

    const snapshotOfNextTimes = { ...first!.nextCpuTimes };
    const second = parseTelemetryOutput(SAMPLE_RAW_TICK_2, first!.nextCpuTimes);
    expect(second).not.toBeNull();
    // first.nextCpuTimes must not be mutated by second call
    expect(first!.nextCpuTimes).toEqual(snapshotOfNextTimes);
    expect(second!.snapshot.cores[0]?.usage).toBe(60);
  });
});
