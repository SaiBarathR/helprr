'use client';

import Image, { type ImageProps } from 'next/image';
import { ImageOff } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { cancelImageLoad } from '@/lib/image-load-cancel';
import { isProtectedApiImageSrc, setProtectedImageWidth, toProtectedImageSrcSet } from '@/lib/image';
import { cn } from '@/lib/utils';

type FadeInImageProps = Omit<ImageProps, 'loading' | 'priority' | 'onLoad' | 'onError'> & {
  /** Eager-load with high fetch priority for above-the-fold posters. Never combined with lazy loading. */
  priority?: boolean;
  /** Invoked once, only after all retry attempts have failed. */
  onError?: ImageProps['onError'];
  /** Generate same-origin protected proxy srcset buckets instead of a single unoptimized URL. */
  responsiveProxy?: boolean;
};

const RETRY_DELAYS_MS = [750, 2_000, 5_000] as const;
const RETRY_JITTER = 0.15;

// Srcs that finished loading at least once this session. Virtualized grids
// unmount/remount cards on scroll; without this, every remount restarted the
// fade from opacity 0 and cached posters visibly flickered back in.
const loadedSrcs = new Set<string>();

function imageSourceKey(src: ImageProps['src']): string {
  if (typeof src === 'string') return src;
  return 'src' in src ? src.src : src.default.src;
}

function jitteredDelay(delayMs: number): number {
  const factor = 1 - RETRY_JITTER + Math.random() * RETRY_JITTER * 2;
  return Math.max(0, Math.round(delayMs * factor));
}

function RetryableImage({
  priority = false,
  responsiveProxy = false,
  className,
  alt,
  onError,
  style,
  ...props
}: FadeInImageProps) {
  const srcKey = imageSourceKey(props.src);
  const [loaded, setLoaded] = useState(() => loadedSrcs.has(srcKey));
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const retryPendingRef = useRef(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onlineListenerRef = useRef<(() => void) | null>(null);

  const clearPendingRetry = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (onlineListenerRef.current) {
      window.removeEventListener('online', onlineListenerRef.current);
      onlineListenerRef.current = null;
    }
    retryPendingRef.current = false;
  }, []);

  useEffect(() => clearPendingRetry, [clearPendingRetry]);

  const markLoaded = useCallback(() => {
    clearPendingRetry();
    loadedSrcs.add(srcKey);
    setLoaded(true);
  }, [clearPendingRetry, srcKey]);

  const imageRef = useCallback((node: HTMLImageElement | null) => {
    // `complete` is also true for terminally broken images. Only decoded bytes
    // have a positive natural width and may enter the remount fast path.
    if (!node) return;
    if (node.complete && node.naturalWidth > 0) markLoaded();
    // React calls this before it takes the node out, and in development also
    // for a node that stays, so look again once it is done.
    return () => queueMicrotask(() => { if (!node.isConnected) cancelImageLoad(node); });
  }, [markLoaded]);

  const advanceRetry = useCallback(() => {
    clearPendingRetry();
    setLoaded(false);
    setAttempt((current) => current + 1);
  }, [clearPendingRetry]);

  const scheduleRetry = useCallback(() => {
    if (retryPendingRef.current) return;
    retryPendingRef.current = true;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const resume = () => advanceRetry();
      onlineListenerRef.current = resume;
      window.addEventListener('online', resume, { once: true });
      return;
    }

    retryTimerRef.current = setTimeout(
      advanceRetry,
      jitteredDelay(RETRY_DELAYS_MS[attempt]!),
    );
  }, [advanceRetry, attempt]);

  if (failed) {
    // Consumers with a domain-specific fallback (MediaCard, for example) swap
    // it in through onError. Everyone else gets a neutral, truthful fallback.
    if (onError) return null;
    return (
      <span
        className="absolute inset-0 flex items-center justify-center bg-muted text-muted-foreground"
        {...(alt
          ? { role: 'img', 'aria-label': `${alt} image unavailable` }
          : { 'aria-hidden': true })}
        data-image-fallback="true"
      >
        <ImageOff className="h-1/4 w-1/4 min-h-5 min-w-5 max-h-12 max-w-12" />
      </span>
    );
  }

  const useResponsiveProxy =
    responsiveProxy
    && typeof props.src === 'string'
    && isProtectedApiImageSrc(props.src);
  const imgClassName = cn(
    'transition-opacity duration-300',
    loaded ? 'opacity-100' : 'opacity-0',
    className,
  );

  if (useResponsiveProxy && typeof props.src === 'string') {
    const {
      src,
      fill,
      sizes,
      width,
      height,
      unoptimized,
      overrideSrc,
      preload,
      loader,
      quality,
      placeholder,
      blurDataURL,
      onLoadingComplete,
      layout,
      objectFit,
      objectPosition,
      lazyBoundary,
      lazyRoot,
      ...imgProps
    } = props;
    void unoptimized;
    void overrideSrc;
    void preload;
    void loader;
    void quality;
    void placeholder;
    void blurDataURL;
    void onLoadingComplete;
    void layout;
    void objectFit;
    void objectPosition;
    void lazyBoundary;
    void lazyRoot;

    const fillStyle = fill
      ? {
          position: 'absolute',
          height: '100%',
          width: '100%',
          inset: 0,
          color: 'transparent',
        } satisfies CSSProperties
      : undefined;

    return (
      <>
        {!loaded && (
          <span
            aria-hidden="true"
            data-image-loading="true"
            className="image-shimmer absolute inset-0"
          />
        )}
        {/* eslint-disable-next-line @next/next/no-img-element -- sets its own protected-proxy src and srcSet, which next/image would rewrite */}
        <img
          {...imgProps}
          key={`${srcKey}:${attempt}`}
          ref={imageRef}
          src={setProtectedImageWidth(src, 320)}
          srcSet={toProtectedImageSrcSet(src)}
          sizes={sizes}
          width={fill ? undefined : width}
          height={fill ? undefined : height}
          alt={alt}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : undefined}
          decoding="async"
          onLoad={markLoaded}
          onError={(event) => {
            setLoaded(false);
            if (attempt < RETRY_DELAYS_MS.length) {
              scheduleRetry();
              return;
            }
            clearPendingRetry();
            setFailed(true);
            onError?.(event);
          }}
          style={{ ...fillStyle, ...style }}
          className={imgClassName}
        />
      </>
    );
  }

  return (
    <>
      {!loaded && (
        <span
          aria-hidden="true"
          data-image-loading="true"
          className="image-shimmer absolute inset-0"
        />
      )}
      <Image
        {...props}
        key={`${srcKey}:${attempt}`}
        ref={imageRef}
        alt={alt}
        priority={priority}
        loading={priority ? undefined : 'lazy'}
        onLoad={markLoaded}
        onError={(event) => {
          setLoaded(false);
          if (attempt < RETRY_DELAYS_MS.length) {
            scheduleRetry();
            return;
          }
          clearPendingRetry();
          setFailed(true);
          onError?.(event);
        }}
        className={imgClassName}
      />
    </>
  );
}

/**
 * Poster image with visible loading state, bounded same-URL retries, and a
 * built-in final fallback. Changing src remounts the retry state at attempt 0.
 */
export function FadeInImage(props: FadeInImageProps) {
  return <RetryableImage key={imageSourceKey(props.src)} {...props} />;
}
