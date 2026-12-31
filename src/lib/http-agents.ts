import http from 'http';
import https from 'https';

// Shared keep-alive agents for every polled Axios client (Sonarr/Radarr/Lidarr,
// Prowlarr, qBittorrent, Jellyfin). A new client is created per request and per
// polling fan-out, and Node's default global agent does NOT keep sockets alive —
// so every call paid a fresh TCP/TLS handshake. These module-level agents pool
// sockets per origin across all client instances, so the frequent
// multi-instance fan-outs reuse connections (mirrors the web-push agent in
// notification-service.ts).
//
// `timeout` closes a connection nobody used for that long. It has to be shorter
// than the app's own limit: a request sent just as the app closes the
// connection fails, and one that changes something cannot be repeated safely.
// qBittorrent closes after 7 seconds and does not say so. An app that announces
// a shorter limit (`Keep-Alive: timeout=5`) is followed, which Node only does
// when `timeout` is set. A request that is being answered is not affected.
const IDLE_CONNECTION_MS = 5_000;
export const keepAliveHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 64, timeout: IDLE_CONNECTION_MS });
export const keepAliveHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64, timeout: IDLE_CONNECTION_MS });
