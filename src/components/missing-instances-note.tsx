/** Above a list merged from several instances: one that did not answer must not look like one without entries. */
export function MissingInstancesNote({ show }: { show: boolean | undefined }) {
  if (!show) return null;
  return (
    <p className="py-2 text-xs text-amber-400 light:text-amber-700">Some instances could not be reached; their entries are missing.</p>
  );
}
