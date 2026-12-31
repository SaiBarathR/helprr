import { ServerResponse } from 'http';

/** Set this on a route's response instead of `Content-Length`, which Next drops. */
export const RESPONSE_LENGTH_HEADER = 'x-helprr-content-length';

/**
 * Lets a route handler say how long its body is.
 *
 * Next (since 16.4.6) removes `Content-Length` from every route handler's
 * response. Safari's engine does not play a video file served without it: the
 * player's direct play failed, and the film was converted instead. The length
 * comes back here, as the headers are written, unless the body was compressed
 * on the way out.
 */
export function restoreResponseLength(): void {
  const writeHead = ServerResponse.prototype.writeHead;
  ServerResponse.prototype.writeHead = function (this: ServerResponse, ...args: unknown[]) {
    const length = this.getHeader(RESPONSE_LENGTH_HEADER);
    if (length !== undefined && !this.headersSent) {
      this.removeHeader(RESPONSE_LENGTH_HEADER);
      if (!this.hasHeader('content-encoding')) this.setHeader('content-length', length);
    }
    return Reflect.apply(writeHead, this, args);
  } as typeof writeHead;
}
