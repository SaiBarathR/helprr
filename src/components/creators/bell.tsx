import { Bell, BellOff } from 'lucide-react';
import { cn } from '@/lib/utils';

/** What the bell does, in the same words wherever it is: it is more than notifications. */
export const bellLabel = (on: boolean) => `Turn ${on ? 'off' : 'on'} notifications and new count`;

/** The bell of a followed channel or playlist, on its own page. */
export function BellSwitch({ on, disabled, onChange }: { on: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  const Icon = on ? Bell : BellOff;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="press-feedback flex min-h-11 w-full items-center gap-3 rounded-xl bg-card px-3 py-2 text-left text-sm"
    >
      <Icon className={cn('h-4 w-4 shrink-0', on ? 'text-primary' : 'text-muted-foreground')} />
      <span className="min-w-0 flex-1 font-medium">Notifications and new count</span>
      <span aria-hidden className={cn('shrink-0', on ? 'text-primary' : 'text-muted-foreground')}>{on ? 'On' : 'Off'}</span>
    </button>
  );
}
