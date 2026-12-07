/**
 * @fileoverview Awaited, leased UCMR revision lifecycle with shared cancellable acquisition.
 * @module services/ucmr5/ucmr5-service
 */
import { McpError, serviceUnavailable, timeout } from '@cyanheads/mcp-ts-core/errors';
import { withRetry } from '@cyanheads/mcp-ts-core/utils';
import { discardEpaBody, epaHttpError } from '@/services/epa-http-error.js';
import type { Ucmr5Occurrence } from '../../domain/ucmr5-schemas.js';
import {
  archiveRequest,
  downloadArchive,
  parseArchive,
  type Ucmr5Revision,
} from './ucmr5-archive.js';
import type { Ucmr5Index, Ucmr5Selection } from './ucmr5-index.js';

const FRESH_MS = 6 * 60 * 60 * 1000;
const LOAD_MS = 180000;

function isTransportFailure(cause: unknown): boolean {
  return (
    cause instanceof Error &&
    cause.name !== 'AbortError' &&
    (cause instanceof TypeError ||
      cause.name === 'TimeoutError' ||
      ('code' in cause &&
        ['ECONNRESET', 'ETIMEDOUT', 'ERR_STREAM_PREMATURE_CLOSE', 'ConnectionClosed'].includes(
          String(cause.code),
        )))
  );
}

/** Shared by the revalidation HEAD and the archive download. */
async function retryArchive<T>(
  read: (signal: AbortSignal) => Promise<T>,
  deadlineMs: number,
  signal: AbortSignal,
): Promise<T> {
  try {
    return await withRetry(
      async ({ signal: attemptSignal }) => {
        try {
          return await read(attemptSignal);
        } catch (cause) {
          if (attemptSignal.aborted || !isTransportFailure(cause)) throw cause;
          throw serviceUnavailable(
            'EPA UCMR transport failed.',
            { reason: 'upstream_unavailable', retryable: true },
            { cause },
          );
        }
      },
      {
        maxRetries: 2,
        baseDelayMs: 1000,
        maxDelayMs: 5000,
        isTransient: (error) => error instanceof McpError && error.data?.retryable === true,
        deadlineMs,
        signal,
      },
    );
  } catch (cause) {
    if (cause instanceof McpError && cause.data?.reason === 'retry_deadline_exceeded')
      throw timeout(
        'EPA UCMR request exceeded its deadline.',
        { reason: 'upstream_timeout', retryable: true },
        { cause },
      );
    throw cause;
  }
}

function waitFor<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (cause: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(cause);
      },
    );
  });
}

/** A caller must release its read lease after completing selection and companion retrieval. */
export interface Ucmr5Lease {
  companions(
    rows: readonly Ucmr5Occurrence[],
    signal: AbortSignal,
  ): ReturnType<Ucmr5Index['companions']>;
  contaminants(): string[];
  measurements(): ReturnType<Ucmr5Index['measurements']>;
  release(): void;
  revision: Ucmr5Revision;
  search(
    selection: Ucmr5Selection,
    offset: number,
    limit: number,
    signal: AbortSignal,
  ): ReturnType<Ucmr5Index['search']>;
  zipPwsids(zip: string): ReadonlySet<string>;
}
interface ActiveLoad {
  controller: AbortController;
  promise: Promise<void>;
  timeoutReason: DOMException;
  waiters: number;
}

/** Public EPA index; dependency injection is limited to the actual HTTP boundary. */
export class Ucmr5Service {
  private readonly fetcher: typeof fetch;
  private index: Ucmr5Index | undefined;
  private revision: Ucmr5Revision | undefined;
  private checkedAt = 0;
  private loading: ActiveLoad | undefined;
  private readers = 0;
  private drained: (() => void)[] = [];
  private closed = false;

  constructor(options: { fetch?: typeof fetch } = {}) {
    this.fetcher = options.fetch ?? fetch;
  }

  /** Revalidate only on an awaited request; never start detached refresh work. */
  async acquire(signal: AbortSignal): Promise<Ucmr5Lease> {
    signal.throwIfAborted();
    if (this.closed) throw new Error('UCMR service is closed.');
    if (!this.index || Date.now() - this.checkedAt >= FRESH_MS || this.loading) {
      if (!this.loading) {
        const controller = new AbortController();
        const timeoutReason = new DOMException(
          'UCMR archive acquisition exceeded 180 seconds.',
          'TimeoutError',
        );
        const timer = setTimeout(() => controller.abort(timeoutReason), LOAD_MS);
        const load: ActiveLoad = {
          controller,
          timeoutReason,
          waiters: 0,
          promise: Promise.resolve(),
        };
        this.loading = load;
        load.promise = this.refresh(controller.signal).finally(() => {
          clearTimeout(timer);
          if (this.loading === load) this.loading = undefined;
        });
      }
      const load = this.loading;
      load.waiters++;
      try {
        await waitFor(load.promise, signal);
      } catch (cause) {
        if (
          signal.aborted &&
          signal.reason instanceof Error &&
          signal.reason.name === 'TimeoutError' &&
          load.waiters > 1
        )
          throw serviceUnavailable(
            'UCMR acquisition continues for another active caller; retry with a longer client timeout.',
            { reason: 'dataset_loading', retryable: true },
          );
        if (
          !signal.aborted &&
          load.controller.signal.aborted &&
          load.controller.signal.reason === load.timeoutReason
        )
          throw timeout('UCMR archive acquisition exceeded 180 seconds.', {
            reason: 'upstream_timeout',
            retryable: true,
          });
        throw cause;
      } finally {
        load.waiters--;
        if (load.waiters === 0 && this.loading === load) {
          load.controller.abort(
            new DOMException('No UCMR acquisition callers remain.', 'AbortError'),
          );
          // The wait above carries the failure; observe cleanup without replacing caller cancellation.
          await Promise.allSettled([load.promise]);
        }
      }
    }
    signal.throwIfAborted();
    if (!this.index || !this.revision)
      throw serviceUnavailable('UCMR archive is not available.', {
        reason: 'dataset_loading',
        retryable: true,
      });
    let held: Ucmr5Index | undefined = this.index;
    const current = () => {
      if (!held) throw new Error('UCMR read lease was released.');
      return held;
    };
    this.readers++;
    return {
      revision: { ...this.revision },
      search: (selection, offset, limit, requestSignal) =>
        current().search(selection, offset, limit, requestSignal),
      companions: (rows, requestSignal) => current().companions(rows, requestSignal),
      contaminants: () => current().contaminants(),
      zipPwsids: (zip) => current().zipPwsids(zip),
      measurements: () => current().measurements(),
      release: () => {
        if (!held) return;
        held = undefined;
        this.readers--;
        if (this.readers === 0) {
          const drained = this.drained;
          this.drained = [];
          for (const resolve of drained) resolve();
        }
      },
    };
  }

  private async refresh(signal: AbortSignal): Promise<void> {
    if (this.index && this.revision && (this.revision.etag || this.revision.last_modified)) {
      const revision = this.revision;
      const metadata = await retryArchive(
        async (attemptSignal) => {
          const response = await archiveRequest(
            this.fetcher,
            'HEAD',
            attemptSignal,
            revision.etag
              ? { 'If-None-Match': revision.etag }
              : revision.last_modified
                ? { 'If-Modified-Since': revision.last_modified }
                : {},
          );
          await discardEpaBody(response, attemptSignal);
          if (!response.ok && ![304, 405, 501].includes(response.status))
            throw await epaHttpError(response, 'UCMR');
          return response;
        },
        45000,
        signal,
      );
      // A 405/501 HEAD falls through to a full download and SHA-256 comparison.
      if (
        metadata.status === 304 ||
        (metadata.ok &&
          ((revision.etag && metadata.headers.get('etag') === revision.etag) ||
            (!revision.etag &&
              revision.last_modified &&
              metadata.headers.get('last-modified') === revision.last_modified)))
      ) {
        this.checkedAt = Date.now();
        return;
      }
    }
    const downloaded = await retryArchive(
      (attemptSignal) => downloadArchive(this.fetcher, attemptSignal),
      LOAD_MS,
      signal,
    );
    try {
      if (this.index && this.revision?.archive_sha256 === downloaded.revision.archive_sha256) {
        this.revision = downloaded.revision;
        this.checkedAt = Date.now();
        return;
      }
      if (this.readers > 0) {
        const drained = Promise.withResolvers<void>();
        this.drained.push(drained.resolve);
        try {
          await waitFor(drained.promise, signal);
        } finally {
          this.drained = this.drained.filter((resolve) => resolve !== drained.resolve);
        }
      }
      signal.throwIfAborted();
      // Drop the old revision before allocating replacement columns under the one-index budget.
      this.index = undefined;
      this.revision = undefined;
      this.index = await parseArchive(downloaded.path, signal);
      this.revision = downloaded.revision;
      this.checkedAt = Date.now();
    } finally {
      await downloaded.cleanup();
    }
  }

  /** Abort active acquisition and await scratch/stream cleanup before shutdown completes. */
  async close(): Promise<void> {
    this.closed = true;
    const load = this.loading;
    if (load) {
      load.controller.abort(new DOMException('UCMR service is shutting down.', 'AbortError'));
      try {
        await load.promise;
      } catch (cause) {
        if (!load.controller.signal.aborted) throw cause;
      }
    }
    this.index = undefined;
    this.revision = undefined;
  }
}

/** Initialize once during runtime setup; returns the instance for awaited teardown. */
export function initUcmr5Service(options: { fetch?: typeof fetch } = {}): Ucmr5Service {
  return new Ucmr5Service(options);
}
