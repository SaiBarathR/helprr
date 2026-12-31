// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { DEFAULT_DATE_TIME_PREFS, setDateTimePrefs, type DateFormat } from '@/lib/date-format';
import { AnimeScheduleWeekNav } from './anime-schedule-week-nav';

afterEach(() => setDateTimePrefs(DEFAULT_DATE_TIME_PREFS));

it.each<[DateFormat, string]>([
  ['dmy', '28 Dec – 3 Jan 2027'],
  ['mdy', 'Dec 28 – Jan 3, 2027'],
  ['iso', 'Dec 28 – 2027-01-03'],
])('writes the week in the chosen date format (%s)', (dateFormat, label) => {
  setDateTimePrefs({ timeFormat: 'auto', dateFormat });
  render(<AnimeScheduleWeekNav weekStart={new Date(2026, 11, 28)} weekEnd={new Date(2027, 0, 3, 23, 59, 59)} totalCount={0} isCurrentWeek onPrev={() => {}} onNext={() => {}} onToday={() => {}} />);
  expect(screen.getByText(label)).toBeTruthy();
});
