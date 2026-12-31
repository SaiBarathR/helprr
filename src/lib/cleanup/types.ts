import type { CleanupAction } from '@prisma/client';
import type { QBittorrentTorrent, QBittorrentTorrentInfo, QueueItem } from '@/types';
import type { AuditActor } from '@/lib/file-audit';

export type PrivacyType = 'public' | 'private' | 'both';
export type PatternMode = 'include' | 'exclude';

// 'library' is library cleanup's "Delete now" (src/lib/library-cleanup); it shares the preview token store.
export type CleanerKind = 'queue' | 'download' | 'library';
export type StrikeType = 'stall' | 'slow' | 'failedImport' | 'downloadingMetadata';
// Source-of-truth is the Prisma-generated `CleanupAction` enum
// (prisma/schema.prisma); this alias keeps existing imports working.
export type RemovalAction = CleanupAction;
export type TriggeredBy = 'auto' | 'manual' | 'dryRun';
export type AutoRunMode = 'disabled' | 'dryRun' | 'enabled';
export const AUTO_RUN_MODES: AutoRunMode[] = ['disabled', 'dryRun', 'enabled'];

/** A stored or imported auto-run mode; anything unknown is disabled. */
export function toAutoRunMode(value: unknown): AutoRunMode {
  return (AUTO_RUN_MODES as unknown[]).includes(value) ? value as AutoRunMode : 'disabled';
}

/**
 * A stored, sent or imported per-app switch. Anything but a boolean (an older export,
 * or a form from an older cached app) keeps `fallback`: on, or the stored value.
 */
export function toIncludeApp(value: unknown, fallback = true): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export type QueueCleanerApps = Pick<QueueCleanerConfigShape, 'includeSonarr' | 'includeRadarr' | 'includeLidarr'>;

// How a cycle was started, carried into every Cleanup History and
// operation-audit row it writes.
export interface CleanupRunContext {
  triggeredBy: TriggeredBy;
  // The signed-in user for previews and manual runs;
  // systemAuditActor('cleanup-scheduler') for scheduled ones.
  actor: AuditActor;
  previewId?: string;
}

export interface FailedImportConfig {
  maxStrikes: number; // 0 = disabled, else >= 3
  ignorePrivate: boolean;
  deletePrivate: boolean;
  // Legacy, no longer surfaced in the UI: evaluation is client-driven, so a
  // queue item missing from qBittorrent is never processed regardless of this
  // flag. Retained so stored configs and settings exports keep validating.
  skipIfNotFoundInClient: boolean;
  patternMode: PatternMode;
  patterns: string[];
  changeCategory: boolean;
}

export const DEFAULT_FAILED_IMPORT: FailedImportConfig = {
  maxStrikes: 0,
  ignorePrivate: false,
  deletePrivate: false,
  skipIfNotFoundInClient: true,
  patternMode: 'exclude',
  patterns: [],
  changeCategory: false,
};

export interface QueueCleanerConfigShape {
  enabled: boolean;
  intervalMinutes: number;
  ignoredDownloads: string[];
  processNoContentId: boolean;
  downloadingMetadataMaxStrikes: number;
  // The metadata rule may also remove a torrent whose privacy qBittorrent can't tell yet.
  removeUnknownPrivacyMetadata: boolean;
  failedImport: FailedImportConfig;
  reSearchAfterRemoval: boolean;
  autoRunMode: AutoRunMode;
  // Which Arr queues the cleaner reads. An app turned off is skipped: its
  // torrents look unlinked, and its being unreachable no longer aborts a cycle.
  includeSonarr: boolean;
  includeRadarr: boolean;
  includeLidarr: boolean;
}

export interface StallRuleShape {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  maxStrikes: number;
  privacyType: PrivacyType;
  minCompletionPercentage: number;
  maxCompletionPercentage: number;
  resetStrikesOnProgress: boolean;
  minimumProgressBytes: number | null;
  changeCategory: boolean;
  deletePrivate: boolean;
  reSearchOverride: boolean | null;
}

export interface SlowRuleShape {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  maxStrikes: number;
  privacyType: PrivacyType;
  minCompletionPercentage: number;
  maxCompletionPercentage: number;
  minSpeedKbps: number | null;
  maxTimeHours: number | null;
  ignoreAboveSizeBytes: number | null;
  resetStrikesOnProgress: boolean;
  changeCategory: boolean;
  deletePrivate: boolean;
  reSearchOverride: boolean | null;
}

export interface SeedingRuleShape {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  categories: string[];
  trackerPatterns: string[];
  tagsAny: string[];
  tagsAll: string[];
  privacyType: PrivacyType;
  maxRatio: number; // -1 disables
  minSeedTimeHours: number;
  maxSeedTimeHours: number; // -1 disables
  deleteSourceFiles: boolean;
  requireImportedConfirmation: boolean;
  isSystem: boolean;
}

export interface DownloadCleanerConfigShape {
  enabled: boolean;
  intervalMinutes: number;
  ignoredDownloads: string[];
  autoRemoveImportedEnabled: boolean;
  autoRemoveImportedCategories: string[];
  autoRemoveImportedDeleteFiles: boolean;
  autoRemoveImportedPrivacyType: PrivacyType;
  autoRunMode: AutoRunMode;
}

export interface LinkedArr {
  source: 'sonarr' | 'radarr' | 'lidarr';
  instanceId: string;
  instanceLabel: string;
  queueItem: QueueItem;
  contentId: number | null; // seriesId, movieId or albumId
  title: string;
}

export interface PendingStrike {
  hash: string;
  torrentName: string;
  strikeType: StrikeType;
  ruleId: string | null;
  ruleName: string | null;
  count: number;
  maxStrikes: number;
  lastSeenAt: Date;
}

/**
 * A torrent as a cleaner sees it: with the qBittorrent instance that lists it,
 * which every re-read, strike clear and removal for it goes to.
 */
export type CleanupTorrent = QBittorrentTorrent
  & Pick<QBittorrentTorrentInfo, 'content_path' | 'download_path'>
  & { qbitInstanceId: string };

export interface QueueDecision {
  torrent: CleanupTorrent;
  strikeType: StrikeType;
  ruleId: string | null;
  ruleName: string | null;
  strikeCount: number;
  maxStrikes: number;
  reason: string;
  linked: LinkedArr | null;
  // Every instance whose queue holds this hash (cross-seed / HD+4K both grabbed it).
  // Removal acts on all of them; `linked` stays the representative for display.
  linkedAll?: LinkedArr[];
  /** Another torrent using the same files: they stay on disk. */
  sharedWith?: string;
  options: {
    changeCategory: boolean;
    deletePrivate: boolean;
    // Only the metadata rule sets it, by the owner's setting (removeUnknownPrivacyMetadata).
    deleteUnknownPrivacy?: boolean;
    reSearch: boolean;
  };
}

export interface DownloadDecision {
  torrent: CleanupTorrent;
  rule: SeedingRuleShape;
  reason: string;
  seedingHours: number;
  removalKind: 'imported' | 'seeding';
  /** Another torrent using the same files: they stay on disk. */
  sharedWith?: string;
}

export interface QueueEvaluationResult {
  triggeredBy: TriggeredBy;
  dryRun: boolean;
  decisions: QueueDecision[];
  pendingStrikes: PendingStrike[];
  skippedFailedImport: number;
  durationMs: number;
  succeeded: number;
  failed: number;
  outcomes: CleanupItemOutcome[];
  binding: CleanupExecutionBinding;
  // Human-readable reasons the cycle evaluated less than the full picture
  // (upstream unavailable, aborted fail-safe, torrents skipped). Surfaced in
  // the manual preview dialog and the dashboard's last-cycle status.
  warnings: string[];
}

export interface DownloadEvaluationResult {
  triggeredBy: TriggeredBy;
  dryRun: boolean;
  decisions: DownloadDecision[];
  durationMs: number;
  succeeded: number;
  failed: number;
  outcomes: CleanupItemOutcome[];
  binding: CleanupExecutionBinding;
  // See QueueEvaluationResult.warnings.
  warnings: string[];
}

export type CleanupOutcomeStatus = 'succeeded' | 'partial' | 'failed' | 'stale' | 'skipped';

export interface CleanupTargetOutcome {
  target: 'qbittorrent' | 'sonarr' | 'radarr' | 'lidarr' | 'reSearch';
  instanceId?: string;
  queueItemId?: number;
  attempted: boolean;
  before: 'present' | 'absent' | 'unknown';
  after: 'present' | 'absent' | 'unknown';
  errorMessage?: string;
}

export interface CleanupItemOutcome {
  hash: string;
  torrentName: string;
  status: CleanupOutcomeStatus;
  action: RemovalAction;
  filesDeleted: boolean;
  reSearched: boolean;
  message: string;
  errorMessage: string | null;
  targets: CleanupTargetOutcome[];
}

export interface QueueCandidateBinding {
  cleaner: 'queue';
  hash: string;
  qbitInstanceId: string;
  strikeType: StrikeType;
  ruleId: string | null;
  strikeCount: number;
  maxStrikes: number;
  filesShared: boolean;
  options: QueueDecision['options'];
  links: Array<{
    source: LinkedArr['source'];
    instanceId: string;
    queueItemId: number;
  }>;
}

export interface DownloadCandidateBinding {
  cleaner: 'download';
  hash: string;
  qbitInstanceId: string;
  ruleId: string;
  removalKind: DownloadDecision['removalKind'];
  deleteSourceFiles: boolean;
  filesShared: boolean;
}

export interface LibraryCandidateBinding {
  cleaner: 'library';
  // The title's "<SERVICE>:<instanceId>:<arrId>" key, under the name the shared sort uses.
  hash: string;
  leavingSoonId: string;
  deleteAfter: string;
  addImportListExclusion: boolean;
}

export type CleanupCandidateBinding = QueueCandidateBinding | DownloadCandidateBinding | LibraryCandidateBinding;

export interface CleanupExecutionBinding {
  cleaner: CleanerKind;
  configFingerprint: string;
  scopeFingerprint: string;
  candidatesFingerprint: string;
  candidates: CleanupCandidateBinding[];
}
