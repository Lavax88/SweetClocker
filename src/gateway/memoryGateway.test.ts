import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryGateway } from './memoryGateway';

describe('InMemoryGateway', () => {
  let gw: InMemoryGateway;

  beforeEach(() => {
    gw = new InMemoryGateway({ deterministic: true });
  });

  it('returns deterministic telemetry snapshot with 8 cores and 3 clusters', async () => {
    const snap = await gw.queryTelemetry();
    expect(snap.cores).toHaveLength(8);
    expect(Object.keys(snap.clusters)).toEqual(['policy0', 'policy2', 'policy7']);
    expect(snap.serviceRunning).toBe(true);
    expect(snap.bypassActive).toBe(false);
    expect(snap.gpu.model).toBe('Adreno 825');
  });

  it('streams telemetry snapshots until stopped', async () => {
    const received: number[] = [];
    const handle = gw.streamTelemetry(
      (snap) => {
        received.push(snap.totalLoad);
      },
      { intervalMs: 20 }
    );

    await new Promise((r) => setTimeout(r, 60));
    handle.stop();
    const exitCode = await handle.done;

    expect(exitCode).toBe(0);
    expect(received.length).toBeGreaterThanOrEqual(2);
  });

  it('applies CPU, GPU, I/O, Net, and forceBypass mutations', async () => {
    await gw.applyCpu({ policy0: { min: 499200, max: 1804800, gov: 'performance' } });
    await gw.applyGpu({ min: 355, max: 738, gov: 'performance' });
    await gw.applyIo({ enabled: true, applyBoot: true, config: { sda: 'kyber' } });
    await gw.applyNet({ enabled: true, applyBoot: true, algo: 'bbr' });
    await gw.setForceBypass(true);

    const snap = await gw.queryTelemetry();
    expect(snap.cores[0]?.minFreq).toBe(499200);
    expect(snap.cores[0]?.maxFreq).toBe(1804800);
    expect(snap.cores[0]?.governor).toBe('performance');
    expect(snap.clusters['policy0']?.governor).toBe('performance');
    expect(snap.gpu.minFreq).toBe(355);
    expect(snap.gpu.maxFreq).toBe(738);
    expect(snap.gpu.governor).toBe('performance');
    expect(snap.bypassActive).toBe(true);

    const io = await gw.fetchIoStats();
    expect(io.enabled).toBe(true);
    expect(io.blocks.find((b) => b.dev === 'sda')?.active).toBe('kyber');

    const net = await gw.fetchNetStats();
    expect(net.enabled).toBe(true);
    expect(net.currentAlgo).toBe('bbr');
  });

  it('performs scoped resets without affecting other subsystems', async () => {
    await gw.applyCpu({ policy0: { max: 1593600, gov: 'powersave' } });
    await gw.applyGpu({ max: 650, gov: 'powersave' });
    await gw.applyIo({ enabled: true, applyBoot: false, config: { sda: 'bfq' } });
    await gw.applyNet({ enabled: true, applyBoot: false, algo: 'reno' });

    await gw.resetScope('cpu');

    const snap = await gw.queryTelemetry();
    expect(snap.cores[0]?.maxFreq).toBe(2016000);
    expect(snap.cores[0]?.governor).toBe('schedutil');
    // GPU, IO, Net remain untouched
    expect(snap.gpu.maxFreq).toBe(650);
    expect(snap.gpu.governor).toBe('powersave');
    expect((await gw.fetchIoStats()).blocks.find((b) => b.dev === 'sda')?.active).toBe('bfq');
    expect((await gw.fetchNetStats()).currentAlgo).toBe('reno');
  });

  it('supports props CRUD, import, export, and logs read/clear', async () => {
    await gw.applyProp('debug.sf.hw', '0', true);
    await gw.applyProp('custom.sweet.prop', '42', true);

    let state = await gw.fetchProps();
    expect(state.customMap['debug.sf.hw']).toBe('0');
    expect(state.props.find((p) => p.key === 'custom.sweet.prop')?.isCustom).toBe(true);

    const exported = await gw.exportProps(false);
    expect(exported).toContain('debug.sf.hw=0');
    expect(exported).toContain('custom.sweet.prop=42');

    await gw.resetProp('custom.sweet.prop');
    state = await gw.fetchProps();
    expect(state.props.find((p) => p.key === 'custom.sweet.prop')).toBeUndefined();

    const logsBefore = await gw.readLogs();
    expect(logsBefore.entries.length).toBeGreaterThan(0);

    await gw.clearLogs();
    const logsAfter = await gw.readLogs();
    expect(logsAfter.rawText).toBe('');
  });

  it('returns device metadata and theme wallpapers', async () => {
    const meta = await gw.getDeviceMetadata();
    expect(meta.soc).toBe('SM8735');
    expect(meta.socSupported).toBe(true);

    const wp = await gw.getThemeWallpapers();
    expect(wp.monetSeed).toBe('#6750A4');
  });
});
