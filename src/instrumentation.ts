export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // Disable Happy Eyeballs before anything opens a socket. Node 19+ defaults
    // autoSelectFamily to true with a 250ms per-attempt budget, which is
    // shorter than the TCP connect time to some upstream push services
    // (notably web.push.apple.com from networks without IPv6) and causes
    // AggregateError: ETIMEDOUT. Restoring Node 18 behaviour keeps every
    // outbound HTTPS client (web-push, Sonarr/Radarr/qBittorrent/Jellyfin,
    // Anilist, TMDB) on a single deterministic IPv4 connect.
    const net = await import('net');
    const dns = await import('dns');
    net.setDefaultAutoSelectFamily(false);
    dns.setDefaultResultOrder('ipv4first');
    // With the internet down, unanswered lookups must not hold up the local apps'.
    const { shareConcurrentLookups } = await import('@/lib/shared-lookups');
    shareConcurrentLookups();

    // Before the first request: the media proxy's answers need their length.
    const { restoreResponseLength } = await import('@/lib/response-length');
    restoreResponseLength();

    // Configuration failures are permanent until the operator fixes the
    // environment. Validate before logging timers, bootstrap work, polling,
    // push initialization, or cleanup jobs start, and do not put these errors
    // on the transient database retry path below.
    const { validateRuntimeConfigOrExit } = await import('@/lib/startup-config');
    validateRuntimeConfigOrExit();

    const { initializeServerLogging, configureLogger } = await import('@/lib/logger');
    initializeServerLogging();

    // A bad trusted-header setting turns that sign-in off; it never stops startup.
    const { getTrustedAuthConfig, trustedAuthConfigProblem } = await import('@/lib/trusted-auth');
    const trustedAuthProblem = trustedAuthConfigProblem();
    if (trustedAuthProblem) {
      console.warn(`[Helprr] Trusted-header sign-in is off: ${trustedAuthProblem}. Secret values were not logged.`);
    } else if (getTrustedAuthConfig()) {
      console.info(`[Helprr] Trusted-header sign-in is on, reading ${process.env.HELPRR_TRUSTED_AUTH_HEADER?.trim()}.`);
    }

    const { getJwtSecret } = await import('@/lib/jwt-secret');
    const { registerShutdownHandlers } = await import('@/lib/shutdown');

    getJwtSecret();
    registerShutdownHandlers();

    const { initializeImageCacheStorage } = await import('@/lib/cache/image-cache-health');
    const imageCacheHealth = await initializeImageCacheStorage();
    if (imageCacheHealth.status !== 'healthy') {
      console.warn(`[Helprr] Image cache started in ${imageCacheHealth.status} mode; validated bypass remains available.`);
    }

    try {
      const { ensureBootstrapAdmin } = await import('@/lib/bootstrap-admin');
      await ensureBootstrapAdmin();
    } catch (adminErr) {
      console.warn('[Helprr] Could not ensure bootstrap admin:', adminErr);
    }

    try {
      const { checkGeneratedSecretsAtStartup } = await import('@/lib/generated-secrets');
      await checkGeneratedSecretsAtStartup();
    } catch (secretsErr) {
      console.warn('[Helprr] Could not check the generated secrets:', secretsErr);
    }

    const { pollingService } = await import('@/lib/polling-service');
    const { getOrCreateAppSettings } = await import('@/lib/app-settings');
    const { configureApiLogging } = await import('@/lib/api-logger');

    const startBackgroundServices = async () => {
      const settings = await getOrCreateAppSettings();
      const { setAppTimeZone } = await import('@/lib/timezone');
      setAppTimeZone(settings.timeZone);
      const VALID_LOG_LEVELS = new Set(['debug', 'info', 'warn', 'error']);
      let level: 'debug' | 'info' | 'warn' | 'error' = 'info';
      if (typeof settings.logLevel === 'string' && VALID_LOG_LEVELS.has(settings.logLevel)) {
        level = settings.logLevel as 'debug' | 'info' | 'warn' | 'error';
      } else {
        console.warn(`[Helprr] Invalid logLevel "${settings.logLevel}", defaulting to "info"`);
      }
      configureLogger({
        timeZone: settings.timeZone,
        level,
        maxFileMb: settings.logMaxFileMb,
        retentionDays: settings.logRetentionDays,
        enabled: settings.logEnabled,
      });
      configureApiLogging({
        enabled: settings.logEnabled,
        failedRequestBodies: settings.logFailedRequestBodies,
        failedResponseBodies: settings.logFailedResponseBodies,
      });

      const intervalMs = settings.pollingIntervalSecs * 1000;
      const { initVapid } = await import('@/lib/notification-service');
      initVapid();
      pollingService.start(intervalMs);
      console.log('[Helprr] Polling service started');

      try {
        const { seedInitialLayouts } = await import('@/lib/dashboard-layouts');
        await seedInitialLayouts();
      } catch (seedErr) {
        console.warn('[Helprr] Could not seed dashboard layouts:', seedErr);
      }

      try {
        // A player that is killed rather than closed never sends its Stopped
        // report, which leaves the Jellyfin session listed and its transcode
        // running. Nothing else notices, because Jellyfin keeps its own
        // check-in moving while the encoder lives.
        const { startPlaybackSessionReaper } = await import('@/lib/jellyfin-playback/session-reaper');
        startPlaybackSessionReaper();
        console.log('[Helprr] Playback session reaper started');
      } catch (reaperErr) {
        console.warn('[Helprr] Could not start playback session reaper:', reaperErr);
      }

      try {
        const { startCleanupJobs } = await import('@/lib/cleanup/scheduler');
        // Idempotent — startCleanupJobs internally restarts timers, and the
        // scheduler stashes its state on globalThis so dev hot-reload of this
        // module does not stack additional timers.
        await startCleanupJobs();
        console.log('[Helprr] Cleanup jobs started');
      } catch (cleanupErr) {
        console.warn('[Helprr] Could not start cleanup jobs:', cleanupErr);
      }

      // Here, where the database has answered; startup never waits on it.
      void import('@/lib/generated-secrets')
        .then(({ checkStoredSecretsAtStartup }) => checkStoredSecretsAtStartup())
        .catch((secretsErr) => console.warn('[Helprr] Could not check the stored secrets:', secretsErr));

      // Only a hint, so startup never waits on it.
      void import('@/lib/startup-guide')
        .then(({ logStartupGuide }) => logStartupGuide())
        .catch((guideErr) => console.warn('[Helprr] Could not print the startup guide:', guideErr));
    };

    // A DB that isn't reachable yet (e.g. Postgres restart racing app boot)
    // must not leave polling, push, and cleanup silently dead until a manual
    // restart — retry with capped backoff until the settings load succeeds.
    // pollingService.start is idempotent, so a retry firing after an admin
    // already restarted the service via the settings API is harmless.
    const START_RETRY_MAX_MS = 5 * 60_000;
    const startWithRetry = async (attempt: number): Promise<void> => {
      try {
        await startBackgroundServices();
      } catch (e) {
        const delayMs = Math.min(5_000 * 2 ** attempt, START_RETRY_MAX_MS);
        console.warn(`[Helprr] Could not start polling service (attempt ${attempt + 1}, retrying in ${Math.round(delayMs / 1000)}s):`, e);
        setTimeout(() => void startWithRetry(attempt + 1), delayMs).unref();
      }
    };
    // Before the settings load, which a newer database could make fail.
    void import('@/lib/readiness')
      .then(({ warnIfDatabaseIsNewer }) => warnIfDatabaseIsNewer())
      .catch((newerErr) => console.warn('[Helprr] Could not check the database version:', newerErr));
    await startWithRetry(0);
  }
}
