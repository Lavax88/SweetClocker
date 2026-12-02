import { M3eSnackbar } from '@m3e/web/snackbar';
import { exec, isKsuAvailable } from '../gateway/ksuTransport';

/**
 * Display a short Material 3 Expressive snackbar notification.
 */
export function toast(message: string): void {
  M3eSnackbar.open(message, { duration: 2200 });
}

/**
 * Open an external URL in the Android browser via KernelSU, am start, or window.open.
 */
export async function openUrl(url: string): Promise<void> {
  if (!url) return;
  try {
    if (isKsuAvailable() && typeof window.ksu?.openUrl === 'function') {
      window.ksu.openUrl(url);
      return;
    }
  } catch (e) {
    console.warn('ksu.openUrl failed, using am start fallback:', e);
  }

  if (isKsuAvailable()) {
    const safeUrl = url.replace(/'/g, "'\\''");
    const cmd = `am start -a android.intent.action.VIEW -d '${safeUrl}' 2>/dev/null`;
    try {
      const res = await exec(cmd);
      if (res.errno === 0) return;
    } catch {
      // fall through to window.open
    }
  }

  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(url, '_blank');
  }
}
