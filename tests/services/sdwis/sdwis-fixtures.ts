/**
 * @fileoverview Strict DMAP network fixtures with assertion failures retained outside retries.
 * @module tests/services/sdwis/sdwis-fixtures
 */
import MarkdownIt from 'markdown-it';
import { expect, vi } from 'vitest';

const commonmark = new MarkdownIt('commonmark');
const blockTypes = new Set(['paragraph_open', 'inline', 'paragraph_close']);
const inlineTypes = new Set(['text', 'softbreak', 'hardbreak', 'link_open', 'link_close']);

/** Read visible CommonMark text independently of the production Markdown encoder. */
export function renderedText(text: string): string {
  const parts: string[] = [];
  for (const block of commonmark.parse(text, {})) {
    if (!blockTypes.has(block.type)) throw new Error(`Unexpected Markdown block: ${block.type}`);
    for (const token of block.children ?? []) {
      if (!inlineTypes.has(token.type))
        throw new Error(`Unexpected inline Markdown: ${token.type}`);
      if (token.type === 'text') parts.push(token.content);
      if (token.type === 'softbreak' || token.type === 'hardbreak') parts.push('\n');
    }
  }
  return parts.join('');
}

/** Unsorted single-row DMAP path used to read the `violation_enf_assoc` submission quarter. */
export const QUARTER_PROBE_PATH = '/dmapservice/sdwis.violation_enf_assoc/1:1/json';
/** Live-captured EPA DMAP row for the unsorted single-row quarter probe. */
export const QUARTER_PROBE_ROW = {
  enforcement_id: 'CM1224',
  pwsid: 'WA53AA139',
  submissionquarter: 3,
  submissionyear: 2026,
  submissionyearquarter: '2026Q3',
  violation_id: '05067552380',
} as const;

/** One expected request, including its full production URL path. */
export interface Exchange {
  path: string | RegExp;
  response?: (signal: AbortSignal) => Response | Promise<Response>;
  rows?: unknown;
}
/** Optional controls for the sequential DMAP network fixture. */
export interface NetworkOptions {
  /** Auto-answer unlisted quarter probes with the captured 2026Q3 row; set false to require explicit expectations. */
  allowImplicitQuarterProbe?: boolean;
}
function matchesExchangePath(expected: Exchange, pathname: string): boolean {
  return typeof expected.path === 'string'
    ? pathname === expected.path
    : expected.path.test(pathname);
}
function isExplicitQuarterProbe(expected: Exchange | undefined): boolean {
  if (!expected) return false;
  if (typeof expected.path === 'string') return expected.path === QUARTER_PROBE_PATH;
  return (
    expected.path.test(QUARTER_PROBE_PATH) &&
    !expected.path.test('/dmapservice/sdwis.violation_enf_assoc/sort/pwsid/1:1000/json')
  );
}
/** Install a sequential network boundary; unexpected fetches always fail final verification. */
export function network(exchanges: Exchange[], options: NetworkOptions = {}) {
  const allowImplicitQuarterProbe = options.allowImplicitQuarterProbe ?? true;
  const pending = [...exchanges];
  const failures: string[] = [];
  const calls: string[] = [];
  const quarterProbes: string[] = [];
  const allCalls: string[] = [];
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    allCalls.push(url.pathname);
    const signal =
      url.origin === 'https://data.epa.gov' && init?.redirect === 'manual'
        ? init.signal
        : undefined;
    if (
      allowImplicitQuarterProbe &&
      url.pathname === QUARTER_PROBE_PATH &&
      !isExplicitQuarterProbe(pending[0])
    ) {
      quarterProbes.push(url.pathname);
      if (!signal) {
        failures.push(`Unexpected DMAP request: ${url.href}`);
        return new Response(null, { status: 403 });
      }
      return Response.json([QUARTER_PROBE_ROW]);
    }
    calls.push(url.pathname);
    if (url.pathname === QUARTER_PROBE_PATH) quarterProbes.push(url.pathname);
    const expected = pending.shift();
    if (!signal || !expected || !matchesExchangePath(expected, url.pathname)) {
      failures.push(`Unexpected DMAP request: ${url.href}`);
      return new Response(null, { status: 403 });
    }
    try {
      return expected.response
        ? await expected.response(signal)
        : Response.json(expected.rows ?? []);
    } catch (error) {
      if (error instanceof Error && error.name === 'AssertionError') failures.push(error.message);
      throw error;
    }
  });
  return {
    allCalls,
    calls,
    quarterProbes,
    verify() {
      expect(failures).toEqual([]);
      expect(pending.map((entry) => String(entry.path))).toEqual([]);
    },
  };
}

/** Advance only the production pacing/backoff timers, never real elapsed time. */
export async function paced<T>(operation: Promise<T>): Promise<T> {
  const outcome = operation.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await vi.runAllTimersAsync();
  const result = await outcome;
  if ('error' in result) throw result.error;
  return result.value;
}

/** Verify each primitive on the reversible text surface against its structured counterpart. */
export function expectParity(result: { structuredContent?: unknown; content: unknown[] }) {
  const lines = new Set<string>();
  for (const block of result.content)
    if (block && typeof block === 'object' && 'text' in block && typeof block.text === 'string')
      for (const line of renderedText(block.text).split('\n')) lines.add(line);
  const requireLine = (line: string) => {
    if (!lines.has(line)) throw new Error(`Missing rendered line: ${line}`);
  };
  const visit = (value: unknown, path: string) => {
    if (Array.isArray(value)) {
      if (!value.length) requireLine(`${path} = []`);
      for (const [index, child] of value.entries()) visit(child, `${path}[${index}]`);
    } else if (value !== null && typeof value === 'object') {
      const entries = Object.entries(value);
      if (!entries.length) requireLine(`${path} = {}`);
      for (const [key, child] of entries)
        visit(child, path ? `${path}.${JSON.stringify(key)}` : JSON.stringify(key));
    } else if (value !== undefined) requireLine(`${path} = ${JSON.stringify(value)}`);
  };
  visit(result.structuredContent, '');
}
