// Service connections section of a settings import.

import type { Prisma, ServiceType } from '@prisma/client';
import { parseCustomHeaders, isServiceType, isNonEmptyString, normalizeServiceUrl, REENTER_SECRET_MESSAGE } from '@/lib/service-connection-secrets';
import { isArrType, isMultiInstanceType } from '@/lib/arr-instances';
import { findServiceByType } from '@/lib/settings/service-config';
import { decryptTwitchToken } from '@/lib/twitch/token-cipher';
import type { ExportedServiceConnection } from '@/lib/settings-export';

export async function applyServiceConnectionInTxn(
  tx: Prisma.TransactionClient,
  conn: ExportedServiceConnection,
  skipped: string[],
  /** Set when Jellyfin is added or moved to another address (its linked accounts then sign in again). */
  changes?: { jellyfinAddress: boolean },
): Promise<ServiceType | null> {
  // YouTube stays out of isServiceType, which also opens the generic routes that would
  // store its key unencrypted.
  if (typeof conn.type !== 'string' || (conn.type !== 'YOUTUBE' && !isServiceType(conn.type))) {
    skipped.push(`Skipped service: invalid type "${String(conn.type)}"`);
    return null;
  }
  if (typeof conn.url !== 'string' || conn.url.trim().length === 0) {
    skipped.push(`Skipped ${conn.type}: missing URL`);
    return null;
  }
  // Encrypted with this install's secret, so a key from another Helprr cannot be read here
  // and must not replace one that works.
  if (conn.type === 'YOUTUBE' && isNonEmptyString(conn.apiKey) && !decryptTwitchToken(conn.apiKey)) {
    skipped.push('Skipped YouTube: its key came from another Helprr. Enter it again in Settings.');
    return null;
  }
  const url = normalizeServiceUrl(conn.url);
  const externalUrl = typeof conn.externalUrl === 'string' && conn.externalUrl.trim().length > 0
    ? conn.externalUrl.trim().replace(/\/+$/, '')
    : null;
  const username = typeof conn.username === 'string' && conn.username.length > 0
    ? conn.username
    : conn.type === 'QBITTORRENT' ? 'admin' : null;

  // Multi-instance: arr and qBittorrent connections are identified by (type,
  // label); other types are the single connection of their type. Older
  // (pre-multi-instance) exports carry no label — arr connections fall back to
  // the type name (the same value manual-fixups backfills existing rows to), so a
  // legacy single-instance backup restores onto (and idempotently updates) the
  // migrated connection instead of being skipped or duplicated. qBittorrent was
  // one connection named "qBittorrent" until it became multi-instance, so its
  // older exports match that name. Single-instance types match by type alone, so
  // their label is cosmetic.
  const isMulti = isMultiInstanceType(conn.type);
  const rawLabel = typeof conn.label === 'string' ? conn.label.trim() : '';
  let label = isMulti
    ? (rawLabel || (isArrType(conn.type) ? conn.type : findServiceByType(conn.type)?.label || conn.type))
    : (rawLabel || findServiceByType(conn.type)?.label || conn.type);

  let existing = isMulti
    ? await tx.serviceConnection.findFirst({ where: { type: conn.type, label } })
    : await tx.serviceConnection.findFirst({ where: { type: conn.type } });
  // Renamed since the export (or an older install's "QBITTORRENT", now
  // "qBittorrent"): the connection at the same address is the same app. A
  // second row for it would be polled twice and list everything it holds twice,
  // and the cleaners skip torrents that are "in two qBittorrents".
  if (!existing && isMulti) {
    const sameType = await tx.serviceConnection.findMany({ where: { type: conn.type } });
    existing = sameType.find((row) => normalizeServiceUrl(row.url) === url) ?? null;
    // A file without names (before there could be several) has none to give it.
    if (existing && !rawLabel) label = existing.label;
  }
  // Stored secrets and token state belong to the address they were saved for:
  // a file that moves a connection must bring its own key, as an edit must.
  // (metadata is non-secret configuration and is kept, as the edit route does.)
  const urlChanged = existing !== null && normalizeServiceUrl(existing.url) !== url;
  if (urlChanged && !isNonEmptyString(conn.apiKey)) {
    skipped.push(`Skipped ${conn.type} "${label}": URL changed. ${REENTER_SECRET_MESSAGE}.`);
    return null;
  }
  const apiKey = typeof conn.apiKey === 'string' && conn.apiKey.length > 0
    ? conn.apiKey
    : existing?.apiKey ?? null;

  if (!apiKey) {
    skipped.push(`Skipped ${conn.type}: no API key in file and no existing connection`);
    return null;
  }

  const accessToken = typeof conn.accessToken === 'string' && conn.accessToken.length > 0
    ? conn.accessToken
    : urlChanged ? null : existing?.accessToken ?? null;
  const refreshToken = typeof conn.refreshToken === 'string' && conn.refreshToken.length > 0
    ? conn.refreshToken
    : urlChanged ? null : existing?.refreshToken ?? null;
  // Present with at least one valid header → restore; absent, empty, or
  // all-invalid → leave any existing headers untouched (a hand-edited or empty
  // map must not silently wipe stored proxy headers), unless the URL changed.
  // A normal export writes
  // null when there are none, so legit round-trips are unaffected. Not gated by
  // HELPRR_CUSTOM_HEADERS: restoring data is independent of whether sending is on.
  const parsedHeaders = conn.customHeaders != null ? parseCustomHeaders(conn.customHeaders) : null;
  const customHeaders = parsedHeaders && Object.keys(parsedHeaders).length > 0 ? parsedHeaders : null;

  if (existing) {
    await tx.serviceConnection.update({
      where: { id: existing.id },
      data: {
        url, apiKey, username, label, externalUrl,
        ...((urlChanged || accessToken !== null) && { accessToken }),
        ...((urlChanged || refreshToken !== null) && { refreshToken }),
        ...(urlChanged && { tokenExpiresAt: null }),
        ...((urlChanged || customHeaders !== null) && { customHeaders: customHeaders ?? {} }),
      },
    });
  } else {
    // A label-less arr export (a pre-multi-instance backup) restored into a DB that
    // already has instances of this type can't be matched to a specific instance, so
    // it lands as a new one labeled by type. Warn so the operator can spot a possible
    // duplicate of an existing instance instead of it being created silently.
    if (isMulti && rawLabel === '') {
      const sameTypeCount = await tx.serviceConnection.count({ where: { type: conn.type } });
      if (sameTypeCount > 0) {
        skipped.push(`Imported ${conn.type} as a new instance "${label}" (backup predates instance labels) — verify it isn't a duplicate of an existing ${conn.type} instance.`);
      }
    }
    await tx.serviceConnection.create({
      data: {
        type: conn.type, label, isDefault: conn.isDefault === true, url, apiKey, username, externalUrl,
        ...(accessToken !== null && { accessToken }),
        ...(refreshToken !== null && { refreshToken }),
        ...(customHeaders !== null && { customHeaders }),
      },
    });
  }
  if (changes && conn.type === 'JELLYFIN' && (existing === null || urlChanged)) changes.jellyfinAddress = true;
  return conn.type;
}
