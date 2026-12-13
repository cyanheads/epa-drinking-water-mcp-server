/**
 * @fileoverview Fixed-origin, paced DMAP reads with one deadline and public projection.
 * @module services/sdwis/sdwis-client
 */
import { McpError, serviceUnavailable, validationError } from '@cyanheads/mcp-ts-core/errors';
import {
  type PublicRow,
  parseRows,
  sortColumns,
  type Table,
  tableSchemas,
} from '@/domain/sdwis-contracts.js';
import { discardEpaBody, epaHttpError } from '@/services/epa-http-error.js';

const operators = [
  'equals',
  'contains',
  'beginsWith',
  'greaterThan',
  'greaterThanEqual',
  'lessThanEqual',
  'in',
] as const;
const operatorSet = new Set<string>(operators);
/** Verified DMAP predicate spellings. */
type Operator = (typeof operators)[number];
/** One allowlisted column predicate; values are encoded as a single segment. */
export interface Predicate {
  column: string;
  operator: Operator;
  value: string;
}
/** A page with explicitly public rows and available HTTP metadata. */
export interface SourcePage {
  etag?: string;
  last_modified?: string;
  retrieved_at: string;
  rows: PublicRow[];
  url: string;
}
/** Admission priority for shared EPA DMAP pacing. */
export type DmapPriority = 'required' | 'optional';
/** Optional admission controls for `readPage`. */
export interface ReadPageOptions {
  priority?: DmapPriority;
}
const origin = 'https://data.epa.gov';
const QUARTER_PROBE_PATH = '/dmapservice/sdwis.violation_enf_assoc/1:1/json';
let nextStart = 0;
let active = 0;
let pendingRequired = 0;

/** DMAP parses decoded values; substring operators also interpret underscores as wildcards. */
function safeCharacter(code: number, operator: Operator): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 32 ||
    code === 45 ||
    (code === 95 && (operator === 'equals' || operator === 'in')) ||
    (code === 44 && operator === 'in')
  );
}
function safeValue(value: string, operator: Operator): boolean {
  for (let i = 0; i < value.length; i++)
    if (!safeCharacter(value.charCodeAt(i), operator)) return false;
  return true;
}
/** Reduce literal predicates to grammar-safe supersets; callers must still match full predicates. */
export function pushdownPredicates(predicates: Predicate[]): Predicate[] {
  return predicates.flatMap((predicate) => {
    if (safeValue(predicate.value, predicate.operator)) return [predicate];
    if (predicate.operator === 'contains') {
      let start = 0;
      let end = 0;
      let bestStart = 0;
      let bestEnd = 0;
      for (let i = 0; i < predicate.value.length; i++) {
        const code = predicate.value.charCodeAt(i);
        if (!safeCharacter(code, 'contains')) {
          start = i + 1;
          end = start;
        } else if (code !== 32) {
          end = i + 1;
          if (end - start > bestEnd - bestStart) {
            bestStart = start;
            bestEnd = end;
          }
        } else if (start === end) {
          start = i + 1;
          end = start;
        }
      }
      return bestEnd > bestStart
        ? [{ ...predicate, value: predicate.value.slice(bestStart, bestEnd) }]
        : [];
    }
    if (predicate.operator === 'equals' || predicate.operator === 'beginsWith') {
      let end = 0;
      while (
        end < predicate.value.length &&
        safeCharacter(predicate.value.charCodeAt(end), 'beginsWith')
      )
        end++;
      const value = predicate.value.slice(0, end).trimEnd();
      return value ? [{ ...predicate, operator: 'beginsWith' as const, value }] : [];
    }
    return [];
  });
}

/** Abort-aware wait used by both admission and bounded retries. */
async function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    };
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', abort, { once: true });
  });
}
/** Build paths only from fixed tables, projected columns and verified operators. */
function dmapUrl(table: Table, predicates: Predicate[], first: number, size: number): URL {
  const columns = new Set(Object.keys(tableSchemas[table].shape));
  const paths = [`sdwis.${table}`];
  for (const [index, predicate] of predicates.entries()) {
    if (
      !columns.has(predicate.column) ||
      !operatorSet.has(predicate.operator) ||
      !safeValue(predicate.value, predicate.operator)
    )
      throw validationError('Unsupported DMAP selector.', { reason: 'invalid_selector' });
    if (index) paths.push('and');
    paths.push(predicate.column, predicate.operator, encodeURIComponent(predicate.value));
  }
  const ordering = sortColumns(table);
  // EPA requires explicit directions when a sort contains multiple columns.
  paths.push(
    'sort',
    ordering.length > 1 ? ordering.map((column) => `${column}:asc`).join(',') : ordering.join(','),
    `${first}:${first + size - 1}`,
    'json',
  );
  return new URL(`/dmapservice/${paths.join('/')}`, origin);
}
function matches(row: PublicRow, predicate: Predicate): boolean {
  const actual = row[predicate.column];
  if (actual === null || actual === undefined) return false;
  const value = String(actual).toUpperCase();
  const expected = predicate.value.toUpperCase();
  switch (predicate.operator) {
    case 'equals':
      return value === expected;
    case 'contains':
      return value.includes(expected);
    case 'beginsWith':
      return value.startsWith(expected);
    case 'in':
      return expected.split(',').includes(value);
    case 'greaterThan':
      return typeof actual === 'number' ? actual > Number(expected) : value > expected;
    case 'greaterThanEqual':
      return typeof actual === 'number' ? actual >= Number(expected) : value >= expected;
    case 'lessThanEqual':
      return typeof actual === 'number' ? actual <= Number(expected) : value <= expected;
  }
}
/** Match complete literal selectors independently of any reduced upstream predicate. */
export function matchesPredicates(row: PublicRow, predicates: Predicate[]): boolean {
  return predicates.every((predicate) => matches(row, predicate));
}
/** Acquire one paced DMAP slot; optional work yields to waiting or active required calls. */
async function acquireDmapSlot(priority: DmapPriority, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (priority === 'required') {
    pendingRequired++;
    try {
      while (active >= 2 || Date.now() < nextStart)
        await wait(Math.max(1, nextStart - Date.now(), active >= 2 ? 25 : 0), signal);
      nextStart = Date.now() + 1000;
      active++;
    } finally {
      pendingRequired--;
    }
    return;
  }
  while (pendingRequired > 0 || active >= 1 || Date.now() < nextStart)
    await wait(
      Math.max(1, nextStart - Date.now(), pendingRequired > 0 || active >= 1 ? 25 : 0),
      signal,
    );
  nextStart = Date.now() + 1000;
  active++;
}
/** Extract the first non-empty `submissionyearquarter` value from validated DMAP rows. */
export function extractSubmissionQuarter(rows: readonly PublicRow[]): string | undefined {
  for (const row of rows) {
    const value = row.submissionyearquarter;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
  }
  return undefined;
}
/** Read one unsorted `sdwis.violation_enf_assoc` row at optional priority with a single bounded attempt. */
export async function readViolationEnfAssocQuarter(
  signal: AbortSignal,
): Promise<string | undefined> {
  const url = new URL(QUARTER_PROBE_PATH, origin);
  await acquireDmapSlot('optional', signal);
  let text: string;
  try {
    const attemptSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const response = await fetch(url, { signal: attemptSignal, redirect: 'manual' });
    if (!response.ok) {
      await discardEpaBody(response, signal);
      throw await epaHttpError(response, 'DMAP');
    }
    text = await response.text();
    attemptSignal.throwIfAborted();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof McpError) throw error;
    throw serviceUnavailable(
      'EPA DMAP violation_enf_assoc quarter probe failed.',
      { reason: 'upstream_unavailable', retryable: true },
      { cause: error },
    );
  } finally {
    active--;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw serviceUnavailable('EPA returned invalid JSON.', {
      reason: 'upstream_contract_changed',
    });
  }
  return extractSubmissionQuarter(parseRows('violation_enf_assoc', raw));
}
/** Read one sorted, one-based inclusive page; retry only transport/transient status failures. */
export async function readPage(
  table: Table,
  predicates: Predicate[],
  first: number,
  size: number,
  signal: AbortSignal,
  options?: ReadPageOptions,
): Promise<SourcePage> {
  const url = dmapUrl(table, predicates, first, size);
  const priority = options?.priority ?? 'required';
  let lastFailure: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    await acquireDmapSlot(priority, signal);
    let text: string;
    let response: Response | undefined;
    let retryAfterMs = 0;
    try {
      const attemptSignal = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
      response = await fetch(url, { signal: attemptSignal, redirect: 'manual' });
      if (!response.ok) {
        await discardEpaBody(response, signal);
        const retryAfter = response.headers.get('retry-after');
        if (retryAfter) {
          const seconds = Number(retryAfter);
          retryAfterMs = Math.min(
            5000,
            Math.max(
              0,
              Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now(),
            ),
          );
        }
        const error = await epaHttpError(response, 'DMAP');
        if (!error.data?.retryable) throw error;
        lastFailure = error;
        text = '';
      } else {
        text = await response.text();
        attemptSignal.throwIfAborted();
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof McpError && error.data?.retryable === false) throw error;
      lastFailure = error;
      text = '';
      response = undefined;
    } finally {
      active--;
    }
    if (response?.ok) {
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw serviceUnavailable('EPA returned invalid JSON.', {
          reason: 'upstream_contract_changed',
        });
      }
      const rows = parseRows(table, raw);
      if (rows.some((row) => !matchesPredicates(row, predicates)))
        throw serviceUnavailable('EPA did not apply the requested table predicates.', {
          reason: 'upstream_contract_changed',
        });
      const etag = response.headers.get('etag');
      const modified = response.headers.get('last-modified');
      return {
        rows,
        url: url.href,
        retrieved_at: new Date().toISOString(),
        ...(etag ? { etag } : {}),
        ...(modified ? { last_modified: modified } : {}),
      };
    }
    if (attempt < 2)
      await wait(
        Math.max(retryAfterMs, Math.min(5000, 500 * 2 ** attempt + Math.random() * 200)),
        signal,
      );
  }
  signal.throwIfAborted();
  if (lastFailure instanceof McpError) throw lastFailure;
  throw serviceUnavailable(
    'EPA DMAP could not complete after three attempts.',
    { reason: 'upstream_unavailable', retryable: true },
    { cause: lastFailure },
  );
}
