import type { LogEntry } from './types';

export interface VirtualListOptions {
  container: HTMLElement;
  itemHeight?: number;
  overscan?: number;
}

export class VirtualLogList {
  private container: HTMLElement;
  private itemHeight: number;
  private overscan: number;
  private allEntries: LogEntry[] = [];
  private filteredEntries: LogEntry[] = [];
  private searchTerm = '';
  private spacer: HTMLDivElement;
  private content: HTMLDivElement;
  private isTicking = false;
  private lastStartIndex = -1;
  private lastEndIndex = -1;
  private readonly rowGap = 3;

  private get stride(): number {
    return this.itemHeight + this.rowGap;
  }

  private handleScroll = (): void => {
    if (!this.isTicking) {
      this.isTicking = true;
      requestAnimationFrame(() => {
        this.render(false);
        this.isTicking = false;
      });
    }
  };

  constructor(options: VirtualListOptions) {
    this.container = options.container;
    this.itemHeight = options.itemHeight ?? 22;
    this.overscan = options.overscan ?? 12;

    this.container.innerHTML = '';
    this.container.style.position = 'relative';
    this.container.style.overflowY = 'auto';

    this.spacer = document.createElement('div');
    this.spacer.className = 'virtual-log-spacer';
    this.spacer.style.width = '100%';

    this.content = document.createElement('div');
    this.content.className = 'virtual-log-content';
    this.content.style.position = 'absolute';
    this.content.style.top = '0';
    this.content.style.left = '0';
    this.content.style.right = '0';

    this.container.appendChild(this.spacer);
    this.container.appendChild(this.content);

    this.container.addEventListener('scroll', this.handleScroll, { passive: true });
  }

  public setEntries(entries: LogEntry[], autoScrollBottom = false): void {
    this.allEntries = entries;
    this.applyFilter();
    if (autoScrollBottom && !this.searchTerm) {
      this.scrollToBottom();
    }
  }

  public setSearchTerm(term: string): void {
    this.searchTerm = term.toLowerCase().trim();
    this.applyFilter();
  }

  public getFilteredCount(): number {
    return this.filteredEntries.length;
  }

  public getVisibleRange(): { start: number; end: number } {
    return {
      start: Math.max(0, this.lastStartIndex),
      end: Math.max(0, this.lastEndIndex)
    };
  }

  public scrollToBottom(): void {
    requestAnimationFrame(() => {
      this.container.scrollTop = this.container.scrollHeight;
      this.render(true);
    });
  }

  public destroy(): void {
    this.container.removeEventListener('scroll', this.handleScroll);
  }

  private applyFilter(): void {
    if (!this.searchTerm) {
      this.filteredEntries = this.allEntries;
    } else {
      this.filteredEntries = this.allEntries.filter((e) =>
        e.raw.toLowerCase().includes(this.searchTerm)
      );
    }

    this.lastStartIndex = -1;
    this.lastEndIndex = -1;

    const totalHeight =
      this.filteredEntries.length > 0 ? this.filteredEntries.length * this.stride - this.rowGap : 0;
    this.spacer.style.height = `${totalHeight}px`;

    this.render(true);
  }

  public render(force = false): void {
    const total = this.filteredEntries.length;
    if (total === 0) {
      this.lastStartIndex = 0;
      this.lastEndIndex = 0;
      this.content.style.transform = 'translateY(0px)';
      this.content.innerHTML = '<div class="log-line log-line-info">No matching log lines.</div>';
      return;
    }

    const scrollTop = this.container.scrollTop;
    const clientHeight = this.container.clientHeight || 400;

    const rawStart = Math.floor(scrollTop / this.stride);
    const rawEnd = Math.ceil((scrollTop + clientHeight) / this.stride);
    const startIndex = Math.max(0, rawStart - this.overscan);
    const endIndex = Math.min(total, Math.max(startIndex, rawEnd + this.overscan));

    if (
      !force &&
      this.lastStartIndex >= 0 &&
      rawStart >= this.lastStartIndex &&
      rawEnd <= this.lastEndIndex
    ) {
      return;
    }

    this.lastStartIndex = startIndex;
    this.lastEndIndex = endIndex;

    const offsetY = startIndex * this.stride;
    this.content.style.transform = `translateY(${offsetY}px)`;

    const visible = this.filteredEntries.slice(startIndex, endIndex);
    this.content.innerHTML = visible
      .map(
        (entry) =>
          `<div class="log-line log-line-${entry.level}" style="min-height: ${this.itemHeight}px;">${entry.highlightedHtml}</div>`
      )
      .join('');
  }
}
