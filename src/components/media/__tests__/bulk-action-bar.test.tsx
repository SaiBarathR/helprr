// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { BulkActionBar } from '../bulk-action-bar';

it.each([
  [0, null],
  [1, "Your selection includes 1 the list doesn't show: it is hidden by the search or a filter."],
  [3, "The list doesn't show what you selected: they are hidden by the search or a filter."],
])('says in the delete prompt when %i of 3 selected titles are hidden', async (hiddenCount, note) => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  render(<BulkActionBar count={3} hiddenCount={hiddenCount} allSelected={false} onToggleSelectAll={vi.fn()} onCancel={vi.fn()} canDelete onSearch={vi.fn()} onDelete={vi.fn()} itemNoun="movie" />);
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog.textContent).toContain('Delete 3 movies?');
  if (note) expect(dialog.textContent).toContain(note);
  else expect(dialog.textContent).not.toContain('hidden');
});
