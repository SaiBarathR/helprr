/**
 * Keeps what Helprr sends a service on the host that service was configured at.
 *
 * The HTTP client follows redirects and resends the request as it stands. On a
 * redirect to another host it drops `Authorization` and `Cookie`, but not the
 * `X-Api-Key` header the *arr family and Seerr authenticate with, nor custom
 * proxy headers, nor a body resent on a 307 or 308, which for a sign-in is the
 * password. So a redirect that leaves the host is not followed at all: the
 * request fails, and the connection's URL is the thing to correct.
 *
 * The same host and port is still followed, including an upgrade from http to
 * https on the same port or from one default port to the other. The HTTP client
 * counts that upgrade as another origin and drops the two headers there too, so
 * they are put back once the address has passed. Pass this as
 * `beforeRedirect` to every client that carries a credential.
 */
export class RedirectRefusedError extends Error {}

/** Shown where a person is waiting on the answer, such as a connection test. */
export const REDIRECT_REFUSED_MESSAGE = 'This URL redirects to another address. Enter the address the service itself answers on.';

/** Whether a request failed because of the refusal below. The HTTP client wraps the error twice. */
export function isRefusedRedirect(error: unknown): boolean {
  for (let cause = error, depth = 0; cause && depth < 5; depth += 1) {
    if (cause instanceof RedirectRefusedError) return true;
    cause = (cause as { cause?: unknown }).cause;
  }
  return false;
}

export function refuseRedirectToAnotherHost(
  options: { href?: string; headers?: Record<string, unknown> },
  _response: unknown,
  request: { url?: string; headers?: Record<string, unknown> },
): void {
  let from: URL;
  let to: URL;
  try {
    from = new URL(request.url ?? '');
    to = new URL(options.href ?? '');
  } catch {
    throw new RedirectRefusedError('Refusing to follow a redirect whose address could not be read');
  }
  // `URL.port` is empty for a scheme's default port, so `http://h:443` and
  // `https://h:443` do not compare equal as written; compare the numbers.
  const portOf = (url: URL) => url.port || (url.protocol === 'https:' ? '443' : '80');
  const samePort = portOf(to) === portOf(from) || (to.port === '' && from.port === '');
  const sameOrSafer = to.protocol === from.protocol || to.protocol === 'https:';
  if (to.hostname !== from.hostname || !samePort || !sameOrSafer) {
    throw new RedirectRefusedError(
      `Refusing to follow a redirect from ${from.protocol}//${from.host} to ${to.protocol}//${to.host}: `
      + 'it would send this service\'s credentials to another address',
    );
  }
  for (const [name, value] of Object.entries(request.headers ?? {})) {
    if (options.headers && /^(?:authorization|cookie)$/i.test(name)) options.headers[name] = value;
  }
}
