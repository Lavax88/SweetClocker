import type { M3eDialogElement } from '@m3e/web/dialog';
import type { M3eCheckboxElement } from '@m3e/web/checkbox';
import { overlayCoordinator } from '../overlayCoordinator';

const HIDE_WARNING_KEY = 'sweetclocker_hide_gpu_warning';

let releaseGpuOverlay: (() => void) | null = null;
let boundGpuDialog: M3eDialogElement | null = null;

export function showGpuWarningDialog(): void {
  if (localStorage.getItem(HIDE_WARNING_KEY) === 'true') {
    return;
  }
  const dialog = document.getElementById('gpu-warning-dialog') as M3eDialogElement | null;
  if (!dialog) return;

  if (boundGpuDialog !== dialog) {
    boundGpuDialog = dialog;
    dialog.addEventListener('closed', () => {
      const release = releaseGpuOverlay;
      releaseGpuOverlay = null;
      if (release) release();
      const dontShowCheckbox = document.getElementById(
        'gpu-dont-show-again-checkbox'
      ) as M3eCheckboxElement | null;
      if (dontShowCheckbox && dontShowCheckbox.checked) {
        localStorage.setItem(HIDE_WARNING_KEY, 'true');
      }
    });
  }

  releaseGpuOverlay = overlayCoordinator.push('gpu-warning-dialog', () => {
    releaseGpuOverlay = null;
    if (dialog.open) dialog.hide('dismiss');
  });
  dialog.show();
}

let applyBootResolve: ((result: boolean | null) => void) | null = null;
let releaseApplyBootOverlay: (() => void) | null = null;
let boundApplyBootDialog: M3eDialogElement | null = null;

export function askApplyBoot(opts: {
  title?: string;
  message: string;
}): Promise<boolean | null> {
  return new Promise((resolve) => {
    const dialog = document.getElementById('apply-boot-dialog') as M3eDialogElement | null;
    const titleEl = document.getElementById('apply-boot-dialog-title');
    const msgEl = document.getElementById('apply-boot-dialog-message');

    if (!dialog) {
      resolve(null);
      return;
    }

    if (boundApplyBootDialog !== dialog) {
      boundApplyBootDialog = dialog;
      dialog.addEventListener('closed', () => {
        const release = releaseApplyBootOverlay;
        releaseApplyBootOverlay = null;
        if (release) release();
        if (applyBootResolve) {
          const res = applyBootResolve;
          applyBootResolve = null;
          const result =
            dialog.returnValue === 'boot' ? true : dialog.returnValue === 'now' ? false : null;
          res(result);
        }
      });
    }

    if (titleEl && opts.title) titleEl.textContent = opts.title;
    if (msgEl) msgEl.textContent = opts.message;

    applyBootResolve = resolve;
    releaseApplyBootOverlay = overlayCoordinator.push('apply-boot-dialog', () => {
      releaseApplyBootOverlay = null;
      if (dialog.open) dialog.hide('cancel');
    });
    dialog.show();
  });
}
