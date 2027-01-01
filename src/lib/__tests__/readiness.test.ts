import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: { $queryRaw: mocks.queryRaw } }));

import { markShuttingDown } from '@/lib/shutdown-state';
import {
  assessReadiness,
  isMigrationHistoryCurrent,
  readExpectedMigrationNames,
  warnIfDatabaseIsNewer,
  type ReadinessDependencies,
} from '@/lib/readiness';

function successfulDependencies(): ReadinessDependencies {
  return {
    database: vi.fn().mockResolvedValue(undefined),
    redis: vi.fn().mockResolvedValue(undefined),
    migrations: vi.fn().mockResolvedValue(undefined),
  };
}

function migration(
  migrationName: string,
  state: 'applied' | 'failed' | 'rolled_back' = 'applied',
) {
  return {
    migration_name: migrationName,
    finished_at: state === 'applied' ? new Date('2026-07-14T00:00:00Z') : null,
    rolled_back_at: state === 'rolled_back' ? new Date('2026-07-14T00:01:00Z') : null,
  };
}

describe('readiness assessment', () => {
  afterEach(() => {
    delete (globalThis as { shutdownInProgress?: boolean }).shutdownInProgress;
  });

  it('reports stopping once a graceful shutdown has begun, even with healthy dependencies', async () => {
    markShuttingDown();
    await expect(assessReadiness(successfulDependencies(), 50)).resolves.toEqual({
      status: 'stopping',
      checks: { database: 'ok', redis: 'ok', migrations: 'ok' },
    });
  });

  it('reports ready only when every dependency check succeeds', async () => {
    await expect(assessReadiness(successfulDependencies(), 50)).resolves.toEqual({
      status: 'ready',
      checks: { database: 'ok', redis: 'ok', migrations: 'ok' },
    });
  });

  it('reports each failed component without exposing the underlying error', async () => {
    const secretError = 'postgresql://user:private-password@db.internal/helprr';
    const dependencies = successfulDependencies();
    dependencies.database = vi.fn().mockRejectedValue(new Error(secretError));
    dependencies.migrations = vi.fn().mockRejectedValue(new Error('private-migration-name'));

    const report = await assessReadiness(dependencies, 50);

    expect(report).toEqual({
      status: 'not_ready',
      checks: { database: 'error', redis: 'ok', migrations: 'error' },
    });
    expect(JSON.stringify(report)).not.toContain(secretError);
    expect(JSON.stringify(report)).not.toContain('private-migration-name');
  });

  it('bounds a dependency that does not settle', async () => {
    const dependencies = successfulDependencies();
    dependencies.redis = vi.fn(() => new Promise<void>(() => {}));

    const startedAt = Date.now();
    const report = await assessReadiness(dependencies, 10);

    expect(report.checks.redis).toBe('error');
    expect(Date.now() - startedAt).toBeLessThan(250);
  });
});

describe('an older Helprr on a newer database', () => {
  async function warnings(extra: ReturnType<typeof migration>[], leaveOut = 0) {
    const names = await readExpectedMigrationNames();
    mocks.queryRaw.mockResolvedValue([...names.slice(leaveOut).map((name) => migration(name)), ...extra]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await warnIfDatabaseIsNewer();
    const lines = warn.mock.calls.map(([line]) => String(line));
    warn.mockRestore();
    return lines;
  }

  it('names the reason and the two ways out at startup', async () => {
    const [line, ...rest] = await warnings([migration('20990101000000_from_a_newer_release')]);
    expect(rest).toEqual([]);
    expect(line).toContain('A newer Helprr has already updated this database');
    expect(line).toContain('HELPRR_VERSION');
    expect(line).toContain('/maintain/backup/');
  });

  it('says nothing on a database that is current, behind, or had the newer migration rolled back', async () => {
    expect(await warnings([])).toEqual([]);
    expect(await warnings([], 1)).toEqual([]);
    expect(await warnings([migration('20990101000000_from_a_newer_release', 'rolled_back')])).toEqual([]);
  });
});

describe('migration readiness', () => {
  it('accepts an exact applied migration history regardless of row order', () => {
    expect(
      isMigrationHistoryCurrent(
        ['0001_init', '0002_next'],
        [migration('0002_next'), migration('0001_init')],
      ),
    ).toBe(true);
  });

  it.each([
    ['pending migration', [migration('0001_init')]],
    ['failed migration', [migration('0001_init'), migration('0002_next', 'failed')]],
    ['unknown applied migration', [migration('0001_init'), migration('0002_next'), migration('0003_unknown')]],
  ])('rejects a %s', (_label, records) => {
    expect(isMigrationHistoryCurrent(['0001_init', '0002_next'], records)).toBe(false);
  });

  it('reads only the migration directories shipped with the application', async () => {
    const names = await readExpectedMigrationNames();
    expect(names).toContain('0001_init');
    expect(names).toContain('20260714140000_unified_operation_audit');
    expect(names).toContain('20260714170000_retention_session_index');
    expect(names).toContain('20260716100157_recommendation_events_taste_profile');
    expect(names).toContain('20260730050000_notification_unread_partial_indexes');
    expect(names).toContain('20261017120000_cleanup_actor_audit_request_fields');
    expect(names).toContain('20261018010000_cleanup_strike_torrent_added_at');
    expect(names).toContain('20261019120000_manual_downloads');
    expect(names).toContain('20261019140000_manual_download_files');
    expect(names).toContain('20261019160000_manual_download_import_sent_at');
    expect(names).toContain('20261020120000_taste_profile_marked_at');
    expect(names).toContain('20261104150000_setup_checklist');
    expect(names).toContain('20261106120000_blocklist_audit');
    expect(names).toContain('20261106174815_security_audit_events');
    expect(names).toContain('20261106190711_whats_new_last_seen_version');
    expect(names).toContain('20261107010000_password_links');
    expect(names).toContain('20261107160000_user_date_time_format');
    expect(names).toContain('20261107180000_move_media_audit');
    expect(names).toContain('20261107200000_mark_failed_audit');
    expect(names).toContain('20261107210000_calendar_feed_token');
    expect(names).toContain('20261107220000_last_database_backup');
    expect(names).toContain('20261107230000_user_totp');
    expect(names).toContain('20261108000000_in_app_database_backups');
    expect(names).toContain('20261108010000_queue_cleaner_apps');
    expect(names).toContain('20261108020000_calendar_feed_links');
    expect(names).toContain('20261108020100_whats_new_existing_users');
    expect(names).toContain('20261108030000_watchlist_available_notified_at');
    expect(names).toContain('20261108040000_api_tokens');
    expect(names).toContain('20261108050000_notification_channels');
    expect(names).toContain('20261108055000_watching_episode_alerts');
    expect(names).toContain('20261108060000_library_cleanup_leaving_soon');
    expect(names).toContain('20261108080000_tonight_pick_invite_default_off');
    expect(names).toContain('20261108090000_update_check_toggle_music_manage_files');
    expect(names).not.toContain('migration_lock.toml');
    expect(names).toContain('20261114120000_settings_updated_audit');
    expect(names).toContain('20261118120000_service_down_alert_delay');
    expect(names).toContain('20261124120000_upgraded_notification_event');
    expect(names).toContain('20261124140000_health_restored_preferences');
    expect(names).toContain('20261125120000_torrent_stalled_alert');
    expect(names).toContain('20261126120000_calendar_monitored_defaults');
    expect(names).toContain('20261231120000_new_video_count_settings');
    expect(names).toContain('20261231130000_queue_cleaner_unknown_privacy');
    expect(names).toContain('20261231140000_playlist_video_pending');
    expect(names).toHaveLength(54);
  });
});
