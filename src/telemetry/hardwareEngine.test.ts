import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { InMemoryGateway } from '../gateway/memoryGateway';
import { HardwareModule } from './hardwareEngine';

describe('HardwareModule', () => {
  let gw: InMemoryGateway;
  let engine: HardwareModule;

  beforeEach(() => {
    gw = new InMemoryGateway({ deterministic: true });
    engine = new HardwareModule(gw);
  });

  afterEach(() => {
    engine.destroy();
  });

  it('reconciles CPU, GPU, I/O, Net, and bypass intents', async () => {
    const snap = await engine.reconcile({
      bypass: true,
      cpu: { policy7: { min: 1017600, max: 2803200, gov: 'performance' } },
      gpu: { min: 355, max: 855, gov: 'performance' },
      io: { enabled: true, applyBoot: true, config: { sda: 'kyber' } },
      net: { enabled: true, applyBoot: true, algo: 'bbr' }
    });

    expect(snap.bypassActive).toBe(true);
    expect(snap.cores[7]?.minFreq).toBe(1017600);
    expect(snap.cores[7]?.maxFreq).toBe(2803200);
    expect(snap.gpu.maxFreq).toBe(855);

    const io = await engine.fetchIoStats();
    expect(io?.blocks.find((b) => b.dev === 'sda')?.active).toBe('kyber');

    const net = await engine.fetchNetStats();
    expect(net?.currentAlgo).toBe('bbr');
  });

  it('scoped reset(cpu) does not wipe GPU, I/O, or Net', async () => {
    await engine.reconcile({
      cpu: { policy0: { max: 1593600 } },
      gpu: { max: 650, gov: 'powersave' },
      io: { enabled: true, applyBoot: false, config: { sda: 'bfq' } },
      net: { enabled: true, applyBoot: false, algo: 'westwood' }
    });

    const afterCpuReset = await engine.reset('cpu');
    expect(afterCpuReset.cores[0]?.maxFreq).toBe(2016000);
    expect(afterCpuReset.gpu.maxFreq).toBe(650);
    expect(afterCpuReset.gpu.governor).toBe('powersave');
    expect((await engine.fetchIoStats())?.blocks.find((b) => b.dev === 'sda')?.active).toBe('bfq');
    expect((await engine.fetchNetStats())?.currentAlgo).toBe('westwood');
  });

  it('scoped reset(gpu) does not wipe CPU, I/O, or Net', async () => {
    await engine.reconcile({
      cpu: { policy2: { max: 2400000 } },
      gpu: { max: 540 },
      net: { enabled: true, applyBoot: false, algo: 'bbr' }
    });

    const afterGpuReset = await engine.reset('gpu');
    expect(afterGpuReset.gpu.maxFreq).toBe(937);
    expect(afterGpuReset.cores[2]?.maxFreq).toBe(2400000);
    expect((await engine.fetchNetStats())?.currentAlgo).toBe('bbr');
  });

  it('applies sweetclock and defaults presets', async () => {
    const sweet = await engine.applyPreset('sweetclock');
    expect(sweet.cores[0]?.maxFreq).toBe(1804800);
    expect(sweet.gpu.maxFreq).toBe(738);

    const defaults = await engine.applyPreset('defaults');
    expect(defaults.cores[0]?.maxFreq).toBe(2016000);
    expect(defaults.gpu.maxFreq).toBe(937);
  });

  it('notifies observers and supports pause/resume', async () => {
    const snapshots: number[] = [];
    const unsub = engine.observe('cpu', (cpu) => {
      snapshots.push(cpu.totalLoad);
    });

    await new Promise((r) => setTimeout(r, 30));
    expect(snapshots.length).toBeGreaterThanOrEqual(1);

    engine.pause();
    const countAtPause = snapshots.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(snapshots.length).toBe(countAtPause);

    unsub();
  });
});
