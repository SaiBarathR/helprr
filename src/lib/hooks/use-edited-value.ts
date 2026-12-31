import { useCallback, useState } from 'react';

/**
 * A form field that shows the saved value until the person changes it. So a
 * background refresh brings a newer saved value into the form, yet never
 * undoes a change made here. `id` is the item the form edits.
 */
export function useEditedValue<T>(id: number | string, saved: T): [T, (value: T) => void] {
  const [edited, setEdited] = useState<{ id: number | string; value: T } | null>(null);
  const setValue = useCallback((value: T) => setEdited({ id, value }), [id]);
  return [edited?.id === id ? edited.value : saved, setValue];
}
