import type { SerwistPlugin } from 'serwist';

// Cards scrolled past kept loading: their pictures held the browser's and the
// server's places, and those on screen waited behind them for 10 to 20 s.
export const CANCEL_IMAGE_MESSAGE_TYPE = 'helprr-cancel-image';

/** Stop loading the picture of a card that has left the page. */
export function cancelImageLoad(image: HTMLImageElement): void {
  if (image.complete) return;
  // Every size it may be loading: `currentSrc` stays empty until data arrives.
  const urls = [image.src, ...image.srcset.split(', ').map((size) => size.split(' ')[0])]
    .filter(Boolean).map((url) => new URL(url, document.baseURI).href);
  const { src } = image;
  image.removeAttribute('srcset');
  image.removeAttribute('src');
  // Another card still shows the same picture.
  if ([...document.images].some((other) => other.src === src)) return;
  // The service worker isn't told when a page drops a picture it is fetching.
  navigator.serviceWorker?.controller?.postMessage({ type: CANCEL_IMAGE_MESSAGE_TYPE, urls });
}

/** The service worker's half: a plugin for the picture route, and `cancel`. */
export function createImageLoadCancels() {
  // By page and address: another tab may be loading the same picture.
  const loading = new Map<string, AbortController>();
  const key = (client: string | undefined, url: string) => `${client} ${url}`;
  const plugin: SerwistPlugin = {
    requestWillFetch: async ({ request, event, state }) => {
      const controller = new AbortController();
      if (state) state.imageLoad = controller;
      loading.set(key((event as Event & { clientId?: string }).clientId, request.url), controller);
      return new Request(request, { signal: controller.signal });
    },
    handlerDidComplete: async ({ request, event, state }) => {
      const own = key((event as Event & { clientId?: string }).clientId, request.url);
      if (loading.get(own) === state?.imageLoad) loading.delete(own);
    },
  };
  return {
    plugin,
    cancel(client: string | undefined, urls: unknown) {
      if (Array.isArray(urls)) for (const url of urls) loading.get(key(client, url))?.abort();
    },
  };
}
