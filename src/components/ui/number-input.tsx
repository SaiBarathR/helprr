'use client';

import { useState } from 'react';
import { Input } from '@/components/ui/input';

interface NumberInputProps extends Omit<React.ComponentProps<typeof Input>, 'type' | 'value' | 'onChange' | 'min' | 'max'> {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
}

/**
 * A number field that keeps what is typed on screen while it is typed. The
 * value given out always lies within `min` and `max`, but correcting the text
 * on each key turned "30" into "130" (clearing the field put a 1 back), and
 * made "-1" impossible to type. Leaving the field shows the value it settled on;
 * an empty one goes back to the last number, as blank is not a value here.
 */
export function NumberInput({ value, onChange, min = -Infinity, max = Infinity, onBlur, ...props }: NumberInputProps) {
  // The text belongs to the value it produced: once the value is changed from
  // outside (Discard, a refresh), that is what shows.
  const [draft, setDraft] = useState<{ text: string; value: number } | null>(null);
  const text = draft && draft.value === value ? draft.text : String(value);
  return (
    <Input
      {...props}
      type="number"
      min={Number.isFinite(min) ? min : undefined}
      max={Number.isFinite(max) ? max : undefined}
      value={text}
      onChange={(event) => {
        const raw = event.target.value;
        // Also empty for text that is no number yet, such as "-".
        const next = raw === '' ? value : Math.min(max, Math.max(min, Number(raw)));
        setDraft({ text: raw, value: next });
        if (next !== value) onChange(next);
      }}
      onBlur={(event) => {
        setDraft(null);
        onBlur?.(event);
      }}
    />
  );
}
