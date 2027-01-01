import { withoutAddress } from '@/lib/connection-hints';
import { redact } from '@/lib/logger';

/**
 * Text from Sonarr/Radarr kept on a download and shown to users: a rejection,
 * a queue status message, a failure reason. It can quote a download client or
 * indexer URL, so credentials, tracker passkeys and magnet links are removed.
 */
export function redactUpstreamText(text: string): string {
  return String(redact(text))
    .replace(/magnet:\?[^\s"'<>]+/gi, 'magnet:[REDACTED]')
    // A magnet whose name has unencoded spaces (Prowlarr writes them so) ends
    // the match above at the first space, leaving its trackers behind. They
    // are percent-encoded, so no URL rule sees them, and a private tracker's
    // carries its passkey: blank every tracker or source wherever it is, also
    // after `;`, an HTML-escaped `&amp;` or an encoded `%26`/`%3D`.
    .replace(/((?:[?&;]|%26)(?:tr|ws|xs|as)(?:\.\d+)?(?:=|%3d))[^&;\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:passkey|authkey|torrent_pass|pid|key|secret|sig|signature|apikey)=)[^&\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/(\/\/[^/\s:@]+:)[^@\s/]+@/g, '$1[REDACTED]@');
}

/** An error's text as kept on a download: without credentials, and without the app's address, as members read it. */
export function upstreamErrorText(error: unknown): string {
  return redactUpstreamText(withoutAddress(error instanceof Error ? error.message : String(error)));
}
