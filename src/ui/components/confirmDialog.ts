import type { M3eDialogElement } from '@m3e/web/dialog';
import type { M3eButtonElement } from '@m3e/web/button';
import { overlayCoordinator } from '../overlayCoordinator';

export interface ConfirmDialogOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  isDanger?: boolean;
}

let activeResolver: ((confirmed: boolean) => void) | null = null;
let releaseOverlay: (() => void) | null = null;
let boundDialog: M3eDialogElement | null = null;

function ensureBound(dialog: M3eDialogElement): void {
  if (boundDialog === dialog) return;
  boundDialog = dialog;
  dialog.addEventListener('closed', () => {
    const release = releaseOverlay;
    releaseOverlay = null;
    if (release) release();
    if (activeResolver) {
      const resolver = activeResolver;
      activeResolver = null;
      resolver(dialog.returnValue === 'confirm');
    }
  });
}

export function showConfirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const dialog = document.getElementById('m3-confirm-dialog') as M3eDialogElement | null;
    const titleEl = document.getElementById('m3-confirm-dialog-title');
    const messageEl = document.getElementById('m3-confirm-dialog-message');
    const confirmBtn = document.getElementById(
      'm3-confirm-dialog-confirm-btn'
    ) as M3eButtonElement | null;
    const cancelBtn = document.getElementById(
      'm3-confirm-dialog-cancel-btn'
    ) as M3eButtonElement | null;

    if (!dialog || !titleEl || !messageEl || !confirmBtn || !cancelBtn) {
      resolve(typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm(`${options.title}\n\n${options.message}`)
        : false);
      return;
    }

    ensureBound(dialog);

    titleEl.textContent = options.title;
    messageEl.textContent = options.message;
    const confirmAction = confirmBtn.querySelector<HTMLElement>('m3e-dialog-action');
    if (confirmAction) confirmAction.textContent = options.confirmLabel || 'Confirm';
    const cancelAction = cancelBtn.querySelector<HTMLElement>('m3e-dialog-action');
    if (cancelAction) cancelAction.textContent = options.cancelLabel || 'Cancel';

    confirmBtn.classList.toggle('danger-filled-btn', Boolean(options.isDanger));

    activeResolver = resolve;
    releaseOverlay = overlayCoordinator.push('confirm-dialog', () => {
      releaseOverlay = null;
      if (dialog.open) dialog.hide('cancel');
    });
    dialog.show();
  });
}
