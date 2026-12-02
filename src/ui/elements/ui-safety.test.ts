// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { VirtualLogList } from '../../logs/virtual-list';
import { parseLineToEntry } from '../../logs/parser';
import { VirtualPropList } from '../components/virtualPropList';
import type { SystemPropItem } from '../../telemetry/types';

describe('VirtualLogList & XSS/escaping safety', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    Object.defineProperty(container, 'clientHeight', { value: 220, configurable: true });
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it('virtualizes log entries instead of rendering all rows into DOM', () => {
    const list = new VirtualLogList({ container, itemHeight: 22, overscan: 4 });
    const entries = Array.from({ length: 500 }, (_, i) =>
      parseLineToEntry(`[INFO] log line number ${i}`)
    );

    list.setEntries(entries, false);

    const renderedLines = container.querySelectorAll('.log-line');
    expect(renderedLines.length).toBeGreaterThan(0);
    expect(renderedLines.length).toBeLessThan(30);

    const range = list.getVisibleRange();
    expect(range.start).toBe(0);
    expect(range.end).toBeLessThan(30);

    list.destroy();
  });

  it('escapes HTML/XSS payloads in VirtualLogList', () => {
    const list = new VirtualLogList({ container, itemHeight: 22, overscan: 4 });
    const malicious = parseLineToEntry('<script>window.__xss=1</script><img src=x onerror=alert(1)>');
    list.setEntries([malicious], false);

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<script>window.__xss=1</script>');

    list.destroy();
  });

  it('escapes HTML/XSS payloads in VirtualPropList keys and values', () => {
    const propList = new VirtualPropList({
      container,
      itemHeight: 68,
      overscan: 4,
      onSelectProp: () => {}
    });

    const props: SystemPropItem[] = [
      {
        key: 'ro.evil"<script>alert(1)</script>',
        value: '<img src=x onerror=alert(2)>',
        defaultValue: '',
        customValue: null,
        isReadOnly: true,
        isCustom: false,
        isModified: false,
        applyBoot: false
      }
    ];

    propList.setProps(props);

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('ro.evil"<script>alert(1)</script>');
    expect(container.textContent).toContain('<img src=x onerror=alert(2)>');
  });
});
