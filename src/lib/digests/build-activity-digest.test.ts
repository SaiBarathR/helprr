import { describe, expect, it } from 'vitest';
import { buildActivityDigest } from './build-activity-digest';

const row = (eventType: string, body: string) => ({ eventType, body, metadata: { source: 'radarr' }, createdAt: new Date('2026-11-24T10:00:00Z') });

describe('activity digest', () => {
  it('counts upgrades apart from imports, and does not name them as highlights', () => {
    const digest = buildActivityDigest({
      period: 'daily',
      rows: [row('imported', 'Dune'), row('upgraded', 'WEBDL-1080p → Bluray-2160p: Arrival'), row('upgraded', 'Better WEBDL-2160p: Heat')],
    });
    expect(digest.body).toContain('1 import · 2 upgrades');
    expect(digest.body).toContain('Dune');
    expect(digest.body).not.toContain('Arrival');
  });

  it('counts titles added and deleted and files deleted', () => {
    const digest = buildActivityDigest({
      period: 'daily',
      rows: [
        row('titleAdded', 'Pluribus (2025)'),
        { ...row('titleAdded', '5 Movies Added'), metadata: { source: 'radarr', grouped: true, groupCount: 5 } },
        row('titleDeleted', 'Monster (2004)'),
        row('fileDeleted', 'Monster S01E03 (Bluray-720p): deleted'),
      ],
    });
    expect(digest.body).toContain('6 titles added · 1 title deleted · 1 file deleted');
  });

  it('does not tell everybody who asked for a title', () => {
    const digest = buildActivityDigest({ period: 'daily', rows: [row('requestAvailable', 'Dune (2021) is now available (requested by Ann (kids))'), row('requestAvailable', 'Dune (2021) is now available (requested by Ben)')] });
    expect(digest.body).toContain('fulfilled. Dune (2021) is now available');
    expect(digest.body).not.toMatch(/Ann|Ben|available · Dune/);
  });

  it('names where the notices came from in words', () => {
    const from = (source: string) => ({ ...row('healthWarning', `Notice of ${source}`), metadata: { source } });
    const digest = buildActivityDigest({ period: 'daily', rows: ['service-health', 'helprr-pending', 'security', 'prowlarr', 'twitch'].map(from) });
    expect(digest.body).toContain('via 1 Service status, 1 Requests, 1 Security, 1 Prowlarr, 1 Twitch');
  });
});
