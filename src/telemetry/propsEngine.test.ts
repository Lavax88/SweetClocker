import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryGateway } from '../gateway/memoryGateway';
import {
  PropsModule,
  computeImportDiffs,
  parsePropLine,
  parsePropsText,
  formatPropsMap
} from './propsEngine';

describe('PropsModule & pure helpers', () => {
  let gw: InMemoryGateway;
  let props: PropsModule;

  beforeEach(() => {
    gw = new InMemoryGateway({ deterministic: true });
    props = new PropsModule(gw);
  });

  it('parses both getprop and key=value formats', () => {
    expect(parsePropLine('[ro.product.model]: [SM8735]')).toEqual({
      key: 'ro.product.model',
      value: 'SM8735'
    });
    expect(parsePropLine('dalvik.vm.heapsize=512m')).toEqual({
      key: 'dalvik.vm.heapsize',
      value: '512m'
    });
    expect(parsePropLine('# comment')).toBeNull();
    expect(parsePropLine('')).toBeNull();
  });

  it('parses and formats prop maps deterministically', () => {
    const parsed = parsePropsText('b.prop=2\n# skip\na.prop=1\n');
    expect(parsed).toEqual({ 'b.prop': '2', 'a.prop': '1' });
    expect(formatPropsMap(parsed)).toBe('a.prop=1\nb.prop=2\n');
  });

  it('computes pure import diffs with add, modify, and unchanged statuses', async () => {
    const state = await props.fetchProps();
    const diffs = computeImportDiffs(
      {
        'dalvik.vm.heapsize': '512m', // unchanged
        'debug.sf.hw': '0', // modify (default is 1)
        'persist.sweet.new': 'enabled' // add
      },
      state
    );

    expect(diffs).toEqual([
      {
        key: 'dalvik.vm.heapsize',
        currentValue: '512m',
        newValue: '512m',
        status: 'unchanged',
        selected: false
      },
      {
        key: 'debug.sf.hw',
        currentValue: '1',
        newValue: '0',
        status: 'modify',
        selected: true
      },
      {
        key: 'persist.sweet.new',
        currentValue: '',
        newValue: 'enabled',
        status: 'add',
        selected: true
      }
    ]);
  });

  it('imports selected diffs and exports modified props', async () => {
    const state = await props.fetchProps();
    const diffs = computeImportDiffs(
      {
        'debug.sf.hw': '0',
        'dalvik.vm.heapsize': '512m'
      },
      state
    );

    const ok = await props.importProps(diffs, true, true);
    expect(ok).toBe(true);

    const updated = await props.fetchProps();
    expect(updated.bootMap['debug.sf.hw']).toBe('0');
    expect(updated.bootMap['dalvik.vm.heapsize']).toBeUndefined();

    const exported = props.exportProps(false);
    expect(exported).toContain('debug.sf.hw=0');
    expect(exported).not.toContain('dalvik.vm.heapsize');
  });

  it('resets single and all modified props', async () => {
    await props.applyProp('debug.sf.hw', '0', true);
    await props.applyProp('custom.one', '1', true);
    expect((await props.fetchProps()).props.find((p) => p.key === 'debug.sf.hw')?.value).toBe('0');

    await props.resetAllProps();
    const after = await props.fetchProps();
    expect(after.props.find((p) => p.key === 'debug.sf.hw')?.value).toBe('1');
    expect(after.props.find((p) => p.key === 'custom.one')).toBeUndefined();
  });
});
