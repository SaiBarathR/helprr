import { toast } from 'sonner';

/**
 * A save that failed. When it was refused because something else is stored by now (409), what was typed stays
 * on screen, and the button replaces it with what is stored.
 */
export function toastSaveError(status: number, message: string, loadCurrent: () => void): void {
  if (status !== 409) {
    toast.error(message);
    return;
  }
  toast.error(message, { duration: 15_000, action: { label: 'Load current', onClick: loadCurrent } });
}
