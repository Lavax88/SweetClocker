import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KsuGateway } from './ksuGateway';
import * as ksuTransport from './ksuTransport';

vi.mock('./ksuTransport', () => ({
  exec: vi.fn(),
  spawn: vi.fn()
}));

const execMock = vi.mocked(ksuTransport.exec);
const spawnMock = vi.mocked(ksuTransport.spawn);

function lastScctlLine(): string {
  const call = execMock.mock.calls.at(-1);
  if (!call) throw new Error('exec was not called');
  const lines = call[0].split('\n');
  return lines[lines.length - 1] ?? '';
}

function mockExecJson(payload: unknown) {
  execMock.mockResolvedValueOnce({
    errno: 0,
    stdout: JSON.stringify(payload),
    stderr: ''
  });
}

describe('KsuGateway', () => {
  let gw: KsuGateway;

  beforeEach(() => {
    vi.clearAllMocks();
    gw = new KsuGateway();
  });

  it('queryTelemetry invokes scctl telemetry without --json and maps snake_case fields', async () => {
    const sample1 = {
      timestamp_secs: 1700000000,
      cores: [
        { core: 0, governor: 'schedutil', min_freq: 307200, max_freq: 2016000, cur_freq: 1305600 },
        { core: 2, governor: 'schedutil', min_freq: 499200, max_freq: 3014400, cur_freq: 1612800 },
        { core: 7, governor: 'performance', min_freq: 614400, max_freq: 3206400, cur_freq: 2803200 }
      ],
      thermal_zones: [
        { type: 'cpu-0-0', temp: 36000 },
        { type: 'cpu-1-0', temp: 41000 },
        { type: 'cpu-2-0', temp: 45000 },
        { type: 'gpu-0-usr', temp: 39000 }
      ],
      cpu_stat: [
        'cpu0 100 0 50 850 0 0 0 0',
        'cpu2 200 0 50 750 0 0 0 0',
        'cpu7 300 0 100 600 0 0 0 0'
      ],
      service_running: true,
      force_bypass: false,
      gpu: {
        busy_pct: 42,
        cur_freq: 443000000,
        min_freq: 264000000,
        max_freq: 937000000,
        model: 'Adreno825',
        governor: 'msm-adreno-tz',
        available_governors: ['msm-adreno-tz', 'performance'],
        available_frequencies: [264000000, 443000000, 937000000]
      },
      policies: [
        {
          policy_id: 0,
          hw_min: 307200,
          hw_max: 2016000,
          governor: 'schedutil',
          available_governors: ['schedutil', 'performance'],
          available_frequencies: [307200, 1305600, 2016000]
        },
        {
          policy_id: 7,
          hw_min: 614400,
          hw_max: 3206400,
          governor: 'performance',
          available_governors: ['schedutil', 'performance'],
          available_frequencies: [614400, 2803200, 3206400]
        }
      ]
    };

    const sample2 = {
      ...sample1,
      cpu_stat: [
        'cpu0 130 0 70 900 0 0 0 0', // +50 active, +100 total => 50%
        'cpu2 220 0 60 820 0 0 0 0', // +30 active, +100 total => 30%
        'cpu7 350 0 120 630 0 0 0 0' // +70 active, +100 total => 70%
      ]
    };

    mockExecJson(sample1);
    const snap1 = await gw.queryTelemetry();
    expect(lastScctlLine()).toBe('"$SCCTL" telemetry');
    expect(snap1.serviceRunning).toBe(true);
    expect(snap1.bypassActive).toBe(false);
    expect(snap1.cores[0]).toMatchObject({
      id: 0,
      cluster: 'LITTLE',
      minFreq: 307200,
      maxFreq: 2016000,
      curFreq: 1305600,
      temp: 36,
      usage: 0
    });
    expect(snap1.cores[1]?.cluster).toBe('BIG');
    expect(snap1.cores[2]?.cluster).toBe('PRIME');
    expect(snap1.gpu).toMatchObject({
      usage: 42,
      curFreq: 443,
      minFreq: 264,
      maxFreq: 937,
      hwMin: 264,
      hwMax: 937,
      model: 'Adreno 825',
      governor: 'msm-adreno-tz',
      temp: 39
    });
    expect(snap1.clusters['policy0']?.policyId).toBe('0');
    expect(snap1.clusters['policy7']?.governor).toBe('performance');

    mockExecJson(sample2);
    const snap2 = await gw.queryTelemetry();
    expect(snap2.cores[0]?.usage).toBe(50);
    expect(snap2.cores[1]?.usage).toBe(30);
    expect(snap2.cores[2]?.usage).toBe(70);
    expect(snap2.totalLoad).toBe(50);
  });

  it('applyCpu sends snake_case min_freq, max_freq, governor keyed by policy', async () => {
    mockExecJson({ ok: true, applied_policies: 2 });
    await gw.applyCpu({
      policy0: { min: 307200, max: 1804800, gov: 'schedutil' },
      policy7: { max: 2803200 }
    });

    expect(lastScctlLine()).toBe(
      `"$SCCTL" apply cpu --json '${JSON.stringify({
        policy0: { min_freq: 307200, max_freq: 1804800, governor: 'schedutil' },
        policy7: { max_freq: 2803200 }
      })}'`
    );
  });

  it('applyGpu sends snake_case min_freq, max_freq, governor', async () => {
    mockExecJson({ ok: true, gpu_applied: true });
    await gw.applyGpu({ min: 264, max: 738, gov: 'performance' });

    expect(lastScctlLine()).toBe(
      `"$SCCTL" apply gpu --json '${JSON.stringify({
        min_freq: 264,
        max_freq: 738,
        governor: 'performance'
      })}'`
    );
  });

  it('applyIo sends enabled, apply_boot, schedulers', async () => {
    mockExecJson({ ok: true, io_applied: 1 });
    await gw.applyIo({ enabled: true, applyBoot: true, config: { sda: 'kyber' } });

    expect(lastScctlLine()).toBe(
      `"$SCCTL" apply io --json '${JSON.stringify({
        enabled: true,
        apply_boot: true,
        schedulers: { sda: 'kyber' }
      })}'`
    );
  });

  it('applyNet sends enabled, apply_boot, tcp_congestion_control', async () => {
    mockExecJson({ ok: true, net_applied: true });
    await gw.applyNet({ enabled: true, applyBoot: false, algo: 'bbr' });

    expect(lastScctlLine()).toBe(
      `"$SCCTL" apply net --json '${JSON.stringify({
        enabled: true,
        apply_boot: false,
        tcp_congestion_control: 'bbr'
      })}'`
    );
  });

  it('setForceBypass passes --enabled flag instead of --json', async () => {
    mockExecJson({ ok: true, message: 'force_bypass=true' });
    await gw.setForceBypass(true);
    expect(lastScctlLine()).toBe('"$SCCTL" apply bypass --enabled true');

    mockExecJson({ ok: true, message: 'force_bypass=false' });
    await gw.setForceBypass(false);
    expect(lastScctlLine()).toBe('"$SCCTL" apply bypass --enabled false');
  });

  it('resetScope invokes reset <scope> without --json', async () => {
    mockExecJson({ ok: true, reset: 'sweetclock' });
    await gw.resetScope('sweetclock');
    expect(lastScctlLine()).toBe('"$SCCTL" reset sweetclock');
  });

  it('fetchIoStats invokes io-stats without --json and maps response', async () => {
    mockExecJson({
      enabled: true,
      apply_boot: true,
      devices: [
        {
          name: 'sda',
          active_scheduler: 'kyber',
          available_schedulers: ['mq-deadline', 'kyber', 'none'],
          default_scheduler: 'mq-deadline'
        }
      ]
    });

    const stats = await gw.fetchIoStats();
    expect(lastScctlLine()).toBe('"$SCCTL" io-stats');
    expect(stats).toEqual({
      enabled: true,
      applyBoot: true,
      defaultsMap: { sda: 'mq-deadline' },
      customMap: { sda: 'kyber' },
      blocks: [
        {
          dev: 'sda',
          active: 'kyber',
          avail: ['mq-deadline', 'kyber', 'none'],
          defaultSched: 'mq-deadline',
          customSched: 'kyber'
        }
      ]
    });
  });

  it('fetchNetStats invokes net-stats without --json and maps response', async () => {
    mockExecJson({
      enabled: true,
      apply_boot: false,
      active_congestion_control: 'bbr',
      available_congestion_controls: ['cubic', 'reno', 'bbr'],
      default_congestion_control: 'cubic'
    });

    const stats = await gw.fetchNetStats();
    expect(lastScctlLine()).toBe('"$SCCTL" net-stats');
    expect(stats).toEqual({
      enabled: true,
      applyBoot: false,
      currentAlgo: 'bbr',
      defaultAlgo: 'cubic',
      availAlgos: ['cubic', 'reno', 'bbr'],
      customAlgo: 'bbr'
    });
  });

  it('fetchProps invokes props list without --json and maps PropsState', async () => {
    mockExecJson({
      count: 2,
      props: [
        {
          key: 'ro.product.model',
          live_value: 'SM8735',
          default_value: 'SM8735',
          custom_value: null,
          boot_value: null
        },
        {
          key: 'dalvik.vm.heapsize',
          live_value: '768m',
          default_value: '512m',
          custom_value: '768m',
          boot_value: '768m'
        }
      ]
    });

    const state = await gw.fetchProps();
    expect(lastScctlLine()).toBe('"$SCCTL" props list');
    expect(state.defaultsMap).toEqual({
      'ro.product.model': 'SM8735',
      'dalvik.vm.heapsize': '512m'
    });
    expect(state.customMap).toEqual({ 'dalvik.vm.heapsize': '768m' });
    expect(state.bootMap).toEqual({ 'dalvik.vm.heapsize': '768m' });
    expect(state.props[0]).toMatchObject({
      key: 'ro.product.model',
      isReadOnly: true,
      isModified: false,
      applyBoot: false
    });
    expect(state.props[1]).toMatchObject({
      key: 'dalvik.vm.heapsize',
      value: '768m',
      defaultValue: '512m',
      customValue: '768m',
      isModified: true,
      applyBoot: true
    });
  });

  it('applyProp, resetProp, importProps, and exportProps match scctl props CLI', async () => {
    mockExecJson({ ok: true });
    expect(await gw.applyProp('debug.sf.hw', '1', true)).toBe(true);
    expect(lastScctlLine()).toBe(`"$SCCTL" props set 'debug.sf.hw' '1' --boot`);

    mockExecJson({ ok: true });
    expect(await gw.applyProp('debug.sf.hw', '0', false)).toBe(true);
    expect(lastScctlLine()).toBe(`"$SCCTL" props set 'debug.sf.hw' '0'`);

    mockExecJson({ ok: true });
    expect(await gw.resetProp('debug.sf.hw')).toBe(true);
    expect(lastScctlLine()).toBe(`"$SCCTL" props reset 'debug.sf.hw'`);

    mockExecJson({ ok: true, imported: 1 });
    expect(
      await gw.importProps(
        [
          { key: 'debug.sf.hw', currentValue: '0', newValue: '1', selected: true },
          { key: 'ignored.prop', currentValue: 'a', newValue: 'b', selected: false }
        ],
        true,
        true
      )
    ).toBe(true);
    expect(lastScctlLine()).toBe(`"$SCCTL" props import '{"debug.sf.hw":"1"}' --boot`);

    mockExecJson({ 'z.prop': '2', 'a.prop': '1' });
    const exported = await gw.exportProps(false);
    expect(lastScctlLine()).toBe('"$SCCTL" props export');
    expect(exported).toBe('a.prop=1\nz.prop=2\n');
  });

  it('readLogs and clearLogs invoke logs read/clear without --json', async () => {
    mockExecJson({
      path: '/data/local/tmp/sweetclocker.log',
      total_lines: 1,
      lines: ['[2026-12-02 10:00:01] [Info] Daemon started']
    });

    const logs = await gw.readLogs(100);
    expect(lastScctlLine()).toBe('"$SCCTL" logs read --tail 100');
    expect(logs.entries).toHaveLength(1);
    expect(logs.rawText).toBe('[2026-12-02 10:00:01] [Info] Daemon started');

    mockExecJson({ path: '/data/local/tmp/sweetclocker.log', total_lines: 0, lines: [] });
    const emptyLogs = await gw.readLogs(50);
    expect(emptyLogs.rawText).toBe('');
    expect(emptyLogs.entries[0]?.raw).toContain('No log entries found');

    mockExecJson({ ok: true, cleared: true });
    expect(await gw.clearLogs()).toBe(true);
    expect(lastScctlLine()).toBe('"$SCCTL" logs clear');
  });

  it('getDeviceMetadata invokes status without --json and maps DeviceMetadata', async () => {
    mockExecJson({
      ok: true,
      soc: { supported: true, bypassed: false, detected: 'SM8735' },
      active_mounts: 8,
      config: { version: 2, force_bypass: false }
    });

    const meta = await gw.getDeviceMetadata();
    expect(lastScctlLine()).toBe('"$SCCTL" status');
    expect(meta).toEqual({
      model: 'SM8735',
      soc: 'SM8735',
      socSupported: true,
      forceBypass: false,
      moduleVersion: undefined
    });
  });

  it('streamTelemetry polls oneshot scctl telemetry via exec instead of blocking ksu.spawn', async () => {
    vi.useFakeTimers();
    const sample = {
      timestamp_secs: 1700000000,
      cores: [],
      thermal_zones: [],
      cpu_stat: [],
      service_running: true,
      force_bypass: false,
      gpu: {
        busy_pct: 10,
        cur_freq: 264000000,
        min_freq: 264000000,
        max_freq: 937000000,
        model: 'Adreno825',
        governor: 'msm-adreno-tz',
        available_governors: ['msm-adreno-tz'],
        available_frequencies: [264000000]
      },
      policies: []
    };
    mockExecJson(sample);
    mockExecJson(sample);

    const onSnapshot = vi.fn();
    const handle = gw.streamTelemetry(onSnapshot, { intervalMs: 800 });

    await vi.advanceTimersByTimeAsync(0);
    expect(spawnMock).not.toHaveBeenCalled();
    expect(execMock).toHaveBeenCalledTimes(1);
    expect(lastScctlLine()).toBe('"$SCCTL" telemetry');
    expect(onSnapshot).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(800);
    expect(execMock).toHaveBeenCalledTimes(2);
    expect(onSnapshot).toHaveBeenCalledTimes(2);

    handle.stop();
    await vi.advanceTimersByTimeAsync(1600);
    expect(execMock).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
