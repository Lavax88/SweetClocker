export interface OverlayEntry {
  id: string;
  close: () => void;
}

export interface PickerOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
}

export interface PickerSheetOptions<T extends string = string> {
  id?: string;
  title: string;
  options: PickerOption<T>[];
  selectedValue?: T;
}

/**
 * Centralized coordinator for modal/bottom-sheet history.pushState + popstate back-stack.
 */
export class OverlayCoordinator {
  private stack: OverlayEntry[] = [];
  private listenerAttached = false;
  private ignoreNextPops = 0;
  private subviewBackHandler: (() => void) | null = null;

  private handlePopState = (): void => {
    if (this.ignoreNextPops > 0) {
      this.ignoreNextPops--;
      return;
    }
    const top = this.stack.pop();
    if (top) {
      top.close();
      return;
    }
    this.subviewBackHandler?.();
  };

  public setSubviewBackHandler(handler: (() => void) | null): void {
    this.subviewBackHandler = handler;
    if (handler) {
      this.ensureListener();
    }
  }

  private ensureListener(): void {
    if (this.listenerAttached || typeof window === 'undefined') return;
    window.addEventListener('popstate', this.handlePopState);
    this.listenerAttached = true;
  }

  public get depth(): number {
    return this.stack.length;
  }

  public hasOpenOverlay(): boolean {
    return this.stack.length > 0;
  }

  public push(id: string, close: () => void): () => void {
    this.ensureListener();
    const entry: OverlayEntry = { id, close };
    this.stack.push(entry);

    if (typeof window !== 'undefined' && window.history?.pushState) {
      window.history.pushState({ sweetclockerOverlay: id }, '');
    }

    return () => {
      const idx = this.stack.indexOf(entry);
      if (idx === -1) return;
      this.stack.splice(idx, 1);
      if (typeof window !== 'undefined' && window.history?.back) {
        this.ignoreNextPops++;
        window.history.back();
      }
    };
  }

  public closeTop(): boolean {
    const top = this.stack.pop();
    if (!top) return false;
    top.close();
    if (typeof window !== 'undefined' && window.history?.back) {
      this.ignoreNextPops++;
      window.history.back();
    }
    return true;
  }

  public clear(): void {
    this.stack = [];
    this.ignoreNextPops = 0;
  }

  /**
   * Shared PickerSheet presenter backed by an M3E bottom sheet + selection list.
   */
  public presentPickerSheet<T extends string = string>(
    opts: PickerSheetOptions<T>
  ): Promise<T | null> {
    if (typeof document === 'undefined') {
      return Promise.resolve(null);
    }

    return new Promise<T | null>((resolve) => {
      const sheetId = opts.id ?? `picker-sheet-${Date.now()}`;
      const sheet = document.createElement('m3e-bottom-sheet') as HTMLElement & {
        open?: boolean;
        hide?: () => void;
      };
      sheet.id = sheetId;

      const header = document.createElement('div');
      header.slot = 'header';
      header.textContent = opts.title;
      sheet.appendChild(header);

      const list = document.createElement('m3e-selection-list');
      list.setAttribute('selection-mode', 'single');

      let settled = false;
      let releaseOverlay: (() => void) | null = null;

      const finish = (value: T | null, fromPopstate = false) => {
        if (settled) return;
        settled = true;
        if (!fromPopstate && releaseOverlay) {
          releaseOverlay();
        }
        sheet.open = false;
        sheet.remove();
        resolve(value);
      };

      for (const option of opts.options) {
        const item = document.createElement('m3e-list-option') as HTMLElement & {
          selected: boolean;
        };
        item.setAttribute('value', option.value);
        const isSelected = option.value === opts.selectedValue;
        item.selected = isSelected;
        item.toggleAttribute('selected', isSelected);
        item.textContent = option.description
          ? `${option.label} — ${option.description}`
          : option.label;
        item.addEventListener('click', () => finish(option.value));
        list.appendChild(item);
      }

      sheet.appendChild(list);
      sheet.addEventListener('closed', () => finish(null));
      document.body.appendChild(sheet);

      releaseOverlay = this.push(sheetId, () => finish(null, true));
      sheet.open = true;
    });
  }
}

export const overlayCoordinator = new OverlayCoordinator();
