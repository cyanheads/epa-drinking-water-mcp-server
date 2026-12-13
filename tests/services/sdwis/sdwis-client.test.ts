/**
 * @fileoverview DMAP retry, projection, abort and upstream contract boundaries.
 * @module tests/services/sdwis/sdwis-client.test
 */
import process from 'node:process';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { network, paced, QUARTER_PROBE_PATH, QUARTER_PROBE_ROW } from './sdwis-fixtures.js';

let client: typeof import('../../../src/services/sdwis/sdwis-client.js');
let http: ReturnType<typeof network>;
const path = '/dmapservice/sdwis.water_system/pwsid/equals/WA1234567/sort/pwsid/1:1000/json';
const signal = () => new AbortController().signal;
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-10-25T00:00:00Z'));
  client = await import('../../../src/services/sdwis/sdwis-client.js');
  http = network([]);
});
afterEach(() => {
  http.verify();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function read(caller = signal()) {
  return client.readPage(
    'water_system',
    [{ column: 'pwsid', operator: 'equals', value: 'WA1234567' }],
    1,
    1000,
    caller,
  );
}

describe('DMAP network boundary', () => {
  it('preserves accepted selector normalization and rejects embedded controls', async () => {
    const { normalizeSelectors } = await import('../../../src/domain/source-inputs.js');
    expect(
      normalizeSelectors({
        pwsid: ' wa1234567 ',
        state: 'Washington',
        county: 'King County',
        name_contains: ' AB-12 ',
        action_type: 'unknown_code',
      }),
    ).toEqual({
      pwsid: 'WA1234567',
      state: 'WA',
      state_basis: 'reported_legal_entity',
      county: 'KING',
      name_contains: 'AB-12',
      action_type: 'UNKNOWN_CODE',
    });
    expect(() => normalizeSelectors({ name_contains: 'A\nB' })).toThrow(
      'Selector contains path or control characters.',
    );
  });
  it.each(['SO+', "DIXIE'S", 'ST. CLAIR', 'SF%', 'EF/', 'A_B', 'A,B', 'A\n', 'A\r\nB'])(
    'rejects grammar-unsafe contains value %j before HTTP',
    async (value) => {
      await expect(
        client.readPage(
          'water_system',
          [{ column: 'pws_name', operator: 'contains', value }],
          1,
          1,
          signal(),
        ),
      ).rejects.toMatchObject({ data: { reason: 'invalid_selector' } });
      expect(http.calls).toEqual([]);
    },
  );
  it('keeps safe exact underscores, comma-separated in values and normal substring predicates', async () => {
    const predicates = [
      { column: 'pwsid', operator: 'in' as const, value: 'WA1234567,WA1234568' },
      { column: 'pws_name', operator: 'equals' as const, value: 'A_B-12' },
    ];
    http = network([
      {
        path: '/dmapservice/sdwis.water_system/pwsid/in/WA1234567%2CWA1234568/and/pws_name/equals/A_B-12/sort/pwsid/1:1/json',
        rows: [{ pwsid: 'WA1234567', pws_name: 'A_B-12' }],
      },
    ]);
    expect(client.pushdownPredicates(predicates)).toEqual(predicates);
    expect((await paced(client.readPage('water_system', predicates, 1, 1, signal()))).rows).toEqual(
      [{ pwsid: 'WA1234567', pws_name: 'A_B-12' }],
    );
  });
  it('rechecks only a pushed superset and leaves the full literal match to the caller', async () => {
    const literal = [{ column: 'pws_name', operator: 'contains' as const, value: 'A_B' }];
    const pushed = client.pushdownPredicates(literal);
    expect(pushed).toEqual([{ column: 'pws_name', operator: 'contains', value: 'A' }]);
    http = network([
      {
        path: '/dmapservice/sdwis.water_system/pws_name/contains/A/sort/pwsid/1:1/json',
        rows: [{ pwsid: 'WA1234567', pws_name: 'MARBLE' }],
      },
    ]);
    const page = await paced(client.readPage('water_system', pushed, 1, 1, signal()));
    expect(client.matchesPredicates(page.rows[0]!, literal)).toBe(false);
    http.verify();
    http = network([
      {
        path: '/dmapservice/sdwis.water_system/pws_name/contains/A/sort/pwsid/2:2/json',
        rows: [{ pwsid: 'WA1234568', pws_name: 'OTHER' }],
      },
    ]);
    await expect(
      paced(client.readPage('water_system', pushed, 2, 1, signal())),
    ).rejects.toMatchObject({ data: { reason: 'upstream_contract_changed' } });
  });
  it('chooses a trimmed longest run and an underscore-free leading prefix without wildcard leaks', () => {
    expect(
      client.pushdownPredicates([
        { column: 'pws_name', operator: 'contains', value: '  #    AB CD   #EF  ' },
        { column: 'enforcement_action_type_code', operator: 'equals', value: 'A_B+' },
        { column: 'county_served', operator: 'equals', value: '/#%' },
        { column: 'pws_name', operator: 'contains', value: ' #\r\n/# ' },
      ]),
    ).toEqual([
      { column: 'pws_name', operator: 'contains', value: 'AB CD' },
      { column: 'enforcement_action_type_code', operator: 'beginsWith', value: 'A' },
    ]);
  });
  it('keeps unsafe selector scans below quadratic growth over a 64-fold input span', () => {
    const measurements = [5000, 10000, 20000, 40000, 80000, 160000, 320000].map((length) => {
      const values = [
        'A'.repeat(length) + '!',
        'A'.repeat(length) + '\n',
        ' \r\n'.repeat(Math.ceil(length / 3)),
        '/#%('.repeat(Math.ceil(length / 4)),
        'A_('.repeat(Math.ceil(length / 3)),
        ' '.repeat(length) + '!ABC',
      ];
      const predicates = values.flatMap((value) => [
        { column: 'pws_name', operator: 'contains' as const, value },
        { column: 'county_served', operator: 'equals' as const, value },
      ]);
      for (let i = 0; i < 5; i++) client.pushdownPredicates(predicates);
      const start = process.threadCpuUsage();
      for (let i = 0; i < 10; i++) client.pushdownPredicates(predicates);
      const cpu = process.threadCpuUsage(start);
      const used = cpu.user + cpu.system;
      expect(used).toBeLessThan(500000);
      return used;
    });
    console.info('Selector scan thread CPU microseconds:', measurements);
    expect(measurements[6]! / Math.max(measurements[0]!, 1)).toBeLessThan(256);
    expect(
      client.pushdownPredicates([
        { column: 'pws_name', operator: 'contains', value: '/#%('.repeat(20000) + 'LONGEST' },
      ]),
    ).toEqual([{ column: 'pws_name', operator: 'contains', value: 'LONGEST' }]);
  });
  it('accepts a fully read empty JSON array as an exhausted page on the first attempt', async () => {
    http = network([{ path, response: () => new Response('[]') }]);
    expect((await paced(read())).rows).toEqual([]);
    expect(http.calls).toHaveLength(1);
  });
  it('rejects a fully read empty HTTP 200 body without retry', async () => {
    http = network([{ path, response: () => new Response('') }]);
    await expect(paced(read())).rejects.toMatchObject({
      data: { reason: 'upstream_contract_changed' },
    });
    expect(http.calls).toHaveLength(1);
  });
  it('uses explicit directions for EPA composite ordering before the inclusive range', async () => {
    const expectedPath =
      '/dmapservice/sdwis.violation/pwsid/equals/WA1234567/sort/pwsid:asc,violation_id:asc/1:2/json';
    http = network([{ path: expectedPath, rows: [{ pwsid: 'WA1234567', violation_id: 'V1' }] }]);
    await paced(
      client.readPage(
        'violation',
        [{ column: 'pwsid', operator: 'equals', value: 'WA1234567' }],
        1,
        2,
        signal(),
      ),
    );
    expect(http.calls).toEqual([expectedPath]);
  });

  it('encodes a fixed projected path and strips unknown contact fields before retention', async () => {
    http = network([
      {
        path,
        response: () =>
          Response.json(
            [{ pwsid: 'WA1234567', population_served_count: null, phone: 'CONTACT-CANARY' }],
            { headers: { etag: 'revision-a', 'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT' } },
          ),
      },
    ]);
    const page = await paced(read());
    expect(page).toMatchObject({
      rows: [{ pwsid: 'WA1234567', population_served_count: null }],
      etag: 'revision-a',
      last_modified: 'Wed, 01 Jan 2025 00:00:00 GMT',
    });
    expect(JSON.stringify(page)).not.toContain('CONTACT-CANARY');
  });
  it('retries a 429 and a body read failure, including the body in the retry boundary', async () => {
    http = network([
      {
        path,
        response: () => new Response(null, { status: 429, headers: { 'retry-after': '1' } }),
      },
      {
        path,
        response: () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.error(new Error('CONTACT-CANARY'));
              },
            }),
          ),
      },
      { path, rows: [{ pwsid: 'WA1234567' }] },
    ]);
    expect((await paced(read())).rows).toEqual([{ pwsid: 'WA1234567' }]);
    expect(http.calls).toHaveLength(3);
  });
  it('retains rate limit status after the bounded attempts and does not expose a response body', async () => {
    http = network(
      Array.from({ length: 3 }, () => ({
        path,
        response: () => new Response('CONTACT-CANARY', { status: 429 }),
      })),
    );
    await expect(paced(read())).rejects.toMatchObject({ data: { status: 429, retryable: true } });
    expect(http.calls).toHaveLength(3);
  });
  it('does not retry a 403 or expose the upstream body', async () => {
    http = network([{ path, response: () => new Response('CONTACT-CANARY', { status: 403 }) }]);
    const failure = await paced(read()).catch((cause: unknown) => cause);
    expect(failure).toMatchObject({ data: { status: 403, retryable: false } });
    expect(JSON.stringify(failure)).not.toContain('CONTACT-CANARY');
  });
  it.each([
    [403, 1, 'upstream_forbidden'],
    [429, 3, 'upstream_rate_limited'],
  ] as const)(
    'preserves HTTP %i when discarding an errored body',
    async (status, attempts, reason) => {
      http = network(
        Array.from({ length: attempts }, () => ({
          path,
          response: () =>
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.error(new TypeError('BODY-CANARY'));
                },
              }),
              { status, headers: { 'retry-after': '2' } },
            ),
        })),
      );
      const expected = expect(paced(read())).rejects.toMatchObject({
        data: { status, reason, retryable: attempts > 1 },
      });
      await expected;
      expect(http.calls).toHaveLength(attempts);
    },
  );
  it('preserves caller abort while discarding a failed HTTP response', async () => {
    const caller = new AbortController();
    const reason = new DOMException('caller stopped', 'AbortError');
    http = network([
      {
        path,
        response: () =>
          new Response(
            new ReadableStream({
              cancel() {
                caller.abort(reason);
                throw new TypeError('BODY-CANARY');
              },
            }),
            { status: 403 },
          ),
      },
    ]);
    await expect(paced(read(caller.signal))).rejects.toBe(reason);
    expect(http.calls).toHaveLength(1);
  });
  it.each([
    { rows: [{ pwsid: 'WA1234567', population_served_count: '1' }] },
    { rows: [{ pwsid: 'OR1234567' }] },
    { rows: { error: 'CONTACT-CANARY' } },
  ])('rejects invalid schema or ignored predicates without retry: %j', async ({ rows }) => {
    http = network([{ path, rows }]);
    await expect(paced(read())).rejects.toMatchObject({
      data: { reason: 'upstream_contract_changed' },
    });
    expect(http.calls).toHaveLength(1);
  });
  it('rejects invalid JSON without retry', async () => {
    http = network([{ path, response: () => new Response('CONTACT-CANARY') }]);
    await expect(paced(read())).rejects.toMatchObject({
      data: { reason: 'upstream_contract_changed' },
    });
  });
  it('rethrows caller cancellation during a body read without starting another request', async () => {
    const caller = new AbortController();
    http = network([
      {
        path,
        response: () => {
          caller.abort(new DOMException('caller stopped', 'AbortError'));
          return new Response('[]');
        },
      },
    ]);
    await expect(paced(read(caller.signal))).rejects.toMatchObject({
      name: 'AbortError',
      message: 'caller stopped',
    });
    expect(http.calls).toHaveLength(1);
  });
  it('rejects path selectors before issuing a request', async () => {
    await expect(
      client.readPage(
        'water_system',
        [{ column: 'pwsid', operator: 'equals', value: 'bad/path' }],
        1,
        1,
        signal(),
      ),
    ).rejects.toMatchObject({ data: { reason: 'invalid_selector' } });
  });
  it('bounds each hung attempt and stops after three timeouts', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => {
      const controller = new AbortController();
      setTimeout(
        () => controller.abort(new DOMException('deadline', 'TimeoutError')),
        milliseconds,
      );
      return controller.signal;
    });
    const aborted: boolean[] = [];
    vi.stubGlobal('fetch', async (_input: unknown, init?: RequestInit) => {
      const requestSignal = init?.signal;
      if (!requestSignal) throw new Error('Expected deadline signal');
      return new Promise<Response>((_resolve, reject) => {
        requestSignal.addEventListener(
          'abort',
          () => {
            aborted.push(requestSignal.aborted);
            reject(requestSignal.reason);
          },
          { once: true },
        );
      });
    });
    try {
      await expect(paced(read())).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        message: 'EPA DMAP could not complete after three attempts.',
        data: { reason: 'upstream_unavailable', retryable: true },
      });
      expect(aborted).toEqual([true, true, true]);
    } finally {
      vi.restoreAllMocks();
    }
  });
  it('keeps exhausted network causes internal and marks the transport failure retryable', async () => {
    const cause = new TypeError('NETWORK-CANARY');
    http = network(
      Array.from({ length: 3 }, () => ({
        path,
        response: () => {
          throw cause;
        },
      })),
    );
    const error = await paced(read()).catch((failure: unknown) => failure);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      cause,
      data: { reason: 'upstream_unavailable', retryable: true },
    });
    expect(JSON.stringify(error)).not.toContain('NETWORK-CANARY');
  });
  it('pushes lessThanEqual alone and alongside greaterThanEqual, excludes nulls, and rejects ignored bounds', async () => {
    const maxPop = {
      column: 'population_served_count',
      operator: 'lessThanEqual' as const,
      value: '500',
    };
    const bounds = [
      { column: 'population_served_count', operator: 'greaterThanEqual' as const, value: '100' },
      maxPop,
    ];
    expect(client.pushdownPredicates(bounds)).toEqual(bounds);
    expect(
      client.matchesPredicates({ pwsid: 'WA1234567', population_served_count: 500 }, [maxPop]),
    ).toBe(true);
    expect(
      client.matchesPredicates({ pwsid: 'WA1234567', population_served_count: 0 }, [
        { column: 'population_served_count', operator: 'lessThanEqual' as const, value: '0' },
      ]),
    ).toBe(true);
    expect(
      client.matchesPredicates({ pwsid: 'WA1234567', population_served_count: 501 }, [maxPop]),
    ).toBe(false);
    expect(
      client.matchesPredicates({ pwsid: 'WA1234567', population_served_count: null }, [maxPop]),
    ).toBe(false);
    expect(client.matchesPredicates({ pwsid: 'WA1234567' }, [maxPop])).toBe(false);
    const boundedPath =
      '/dmapservice/sdwis.water_system/population_served_count/greaterThanEqual/100/and/population_served_count/lessThanEqual/500/sort/pwsid/1:1000/json';
    http = network([
      {
        path: boundedPath,
        rows: [
          { pwsid: 'WA1234567', population_served_count: 100 },
          { pwsid: 'WA1234568', population_served_count: 500 },
        ],
      },
      {
        path: boundedPath,
        rows: [{ pwsid: 'WA1234569', population_served_count: 501 }],
      },
      {
        path: boundedPath,
        rows: [{ pwsid: 'WA1234570', population_served_count: null }],
      },
    ]);
    const page = await paced(client.readPage('water_system', bounds, 1, 1000, signal()));
    expect(page.rows).toEqual([
      { pwsid: 'WA1234567', population_served_count: 100 },
      { pwsid: 'WA1234568', population_served_count: 500 },
    ]);
    await expect(
      paced(client.readPage('water_system', bounds, 1, 1000, signal())),
    ).rejects.toMatchObject({ data: { reason: 'upstream_contract_changed' } });
    await expect(
      paced(client.readPage('water_system', bounds, 1, 1000, signal())),
    ).rejects.toMatchObject({ data: { reason: 'upstream_contract_changed' } });
  });

  it('paces required reads at 1 req/s and caps concurrent in-flight required requests at 2', async () => {
    const started: number[] = [];
    const resolvers: (() => void)[] = [];
    vi.stubGlobal('fetch', () => {
      started.push(Date.now());
      return new Promise<Response>((resolve) => {
        resolvers.push(() => resolve(Response.json([{ pwsid: 'WA1234567' }])));
      });
    });
    const first = read();
    const second = read();
    const third = read();
    await Promise.resolve();
    expect(started).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(started).toHaveLength(2);
    // While 2 required requests remain in flight, a 3rd waits even after the 1s pacing window.
    await vi.advanceTimersByTimeAsync(2000);
    expect(started).toHaveLength(2);
    resolvers.shift()?.();
    await vi.advanceTimersByTimeAsync(50);
    expect(started).toHaveLength(3);
    while (resolvers.length) resolvers.shift()?.();
    await Promise.all([first, second, third]);
  });

  it('yields optional DMAP reads to active and waiting required calls while leaving one slot open for required work', async () => {
    const events: string[] = [];
    const pending = new Map<string, () => void>();
    vi.stubGlobal('fetch', (input: string | URL | Request) => {
      const pathname = new URL(input instanceof Request ? input.url : String(input)).pathname;
      const tag =
        pathname === QUARTER_PROBE_PATH
          ? 'optional-probe'
          : pathname.includes('WA0000001')
            ? 'req-1'
            : pathname.includes('WA0000002')
              ? 'req-2'
              : 'optional-page';
      events.push(`${tag}@${Date.now()}`);
      return new Promise<Response>((resolve) => {
        pending.set(tag, () =>
          resolve(
            Response.json(
              pathname === QUARTER_PROBE_PATH
                ? [QUARTER_PROBE_ROW]
                : [
                    {
                      pwsid: pathname.includes('WA0000001')
                        ? 'WA0000001'
                        : pathname.includes('WA0000002')
                          ? 'WA0000002'
                          : 'WA0000003',
                    },
                  ],
            ),
          ),
        );
      });
    });

    // 1. Optional call in flight (active=1) never blocks a required call from entering slot #2 once pacing clears.
    const optProbe = client.readViolationEnfAssocQuarter(signal());
    await Promise.resolve();
    expect(events).toEqual(['optional-probe@1792886400000']);
    const req1 = client.readPage(
      'water_system',
      [{ column: 'pwsid', operator: 'equals', value: 'WA0000001' }],
      1,
      1,
      signal(),
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(events).toHaveLength(2);
    expect(events[1]).toBe('req-1@1792886401000');

    // 2. While req-1 is still active, a second optional read waits even after pacing clears.
    pending.get('optional-probe')?.();
    await optProbe;
    const optPage = client.readPage(
      'water_system',
      [{ column: 'pwsid', operator: 'equals', value: 'WA0000003' }],
      1,
      1,
      signal(),
      { priority: 'optional' },
    );
    await vi.advanceTimersByTimeAsync(1500);
    expect(events).toHaveLength(2);

    // 3. A waiting required call wins the next pacing window ahead of a waiting optional call.
    const req2 = client.readPage(
      'water_system',
      [{ column: 'pwsid', operator: 'equals', value: 'WA0000002' }],
      1,
      1,
      signal(),
    );
    await Promise.resolve();
    expect(events).toHaveLength(3);
    expect(events[2]).toMatch(/^req-2@/);

    // Release both required calls -> optional read finally proceeds once active=0 and pacing clears.
    pending.get('req-1')?.();
    pending.get('req-2')?.();
    await Promise.all([req1, req2]);
    await vi.advanceTimersByTimeAsync(1050);
    expect(events).toHaveLength(4);
    expect(events[3]).toMatch(/^optional-page@/);
    pending.get('optional-page')?.();
    expect((await optPage).rows).toEqual([{ pwsid: 'WA0000003' }]);
  });

  it('releases pendingRequired when a waiting required call aborts so optional reads are not starved', async () => {
    const events: string[] = [];
    const resolvers: (() => void)[] = [];
    vi.stubGlobal('fetch', (input: string | URL | Request) => {
      const pathname = new URL(input instanceof Request ? input.url : String(input)).pathname;
      events.push(pathname === QUARTER_PROBE_PATH ? 'optional' : 'required');
      return new Promise<Response>((resolve) => {
        resolvers.push(() =>
          resolve(
            Response.json(
              pathname === QUARTER_PROBE_PATH ? [QUARTER_PROBE_ROW] : [{ pwsid: 'WA1234567' }],
            ),
          ),
        );
      });
    });
    const first = read();
    await Promise.resolve();
    const abortRequired = new AbortController();
    const second = read(abortRequired.signal);
    const opt = client.readViolationEnfAssocQuarter(signal());
    // Finish first required call while second is waiting on pacing, then abort the waiting required call.
    resolvers.shift()?.();
    await first;
    abortRequired.abort(new DOMException('cancelled', 'AbortError'));
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    // Now optional probe must advance at the 1s pacing window rather than hanging forever on pendingRequired.
    await vi.advanceTimersByTimeAsync(1050);
    expect(events).toEqual(['required', 'optional']);
    resolvers.shift()?.();
    expect(await opt).toBe('2026Q3');
  });

  it('reads unsorted violation_enf_assoc/1:1/json in one bounded attempt without retries', async () => {
    http = network(
      [
        {
          path: QUARTER_PROBE_PATH,
          rows: [{ ...QUARTER_PROBE_ROW, phone: 'CONTACT-CANARY' }],
        },
      ],
      { allowImplicitQuarterProbe: false },
    );
    const quarter = await paced(client.readViolationEnfAssocQuarter(signal()));
    expect(quarter).toBe('2026Q3');
    expect(http.calls).toEqual([QUARTER_PROBE_PATH]);
    http.verify();

    // Empty array, null, and whitespace-only submissionyearquarter return undefined without guessing.
    for (const rows of [
      [],
      [{ ...QUARTER_PROBE_ROW, submissionyearquarter: null }],
      [{ ...QUARTER_PROBE_ROW, submissionyearquarter: '   ' }],
    ]) {
      http = network([{ path: QUARTER_PROBE_PATH, rows }], { allowImplicitQuarterProbe: false });
      expect(await paced(client.readViolationEnfAssocQuarter(signal()))).toBeUndefined();
      expect(http.calls).toEqual([QUARTER_PROBE_PATH]);
      http.verify();
    }

    // Non-2xx statuses (including normally-retryable 429 and 500) do NOT retry and discard error bodies.
    for (const [status, reason] of [
      [404, 'upstream_contract_changed'],
      [403, 'upstream_forbidden'],
      [429, 'upstream_rate_limited'],
      [500, 'upstream_unavailable'],
    ] as const) {
      let bodyCancelled = false;
      http = network(
        [
          {
            path: QUARTER_PROBE_PATH,
            response: () =>
              new Response(
                new ReadableStream({
                  cancel() {
                    bodyCancelled = true;
                  },
                }),
                { status },
              ),
          },
        ],
        { allowImplicitQuarterProbe: false },
      );
      await expect(paced(client.readViolationEnfAssocQuarter(signal()))).rejects.toMatchObject({
        data: { status, reason },
      });
      expect(bodyCancelled).toBe(true);
      expect(http.calls).toHaveLength(1);
      http.verify();
    }

    // Invalid JSON and schema mismatch fail cleanly on the single attempt.
    http = network([{ path: QUARTER_PROBE_PATH, response: () => new Response('NOT-JSON') }], {
      allowImplicitQuarterProbe: false,
    });
    await expect(paced(client.readViolationEnfAssocQuarter(signal()))).rejects.toMatchObject({
      data: { reason: 'upstream_contract_changed' },
    });
    expect(http.calls).toHaveLength(1);
    http.verify();

    http = network([{ path: QUARTER_PROBE_PATH, rows: [{ pwsid: 'BAD' }] }], {
      allowImplicitQuarterProbe: false,
    });
    await expect(paced(client.readViolationEnfAssocQuarter(signal()))).rejects.toMatchObject({
      data: { reason: 'upstream_contract_changed' },
    });
    expect(http.calls).toHaveLength(1);
    http.verify();

    // 5s attempt timeout stops in a single attempt and releases the active slot.
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('probe timeout', 'TimeoutError')), ms);
      return controller.signal;
    });
    try {
      http = network(
        [
          {
            path: QUARTER_PROBE_PATH,
            response: (requestSignal) =>
              new Promise<Response>((_resolve, reject) =>
                requestSignal.addEventListener('abort', () => reject(requestSignal.reason), {
                  once: true,
                }),
              ),
          },
        ],
        { allowImplicitQuarterProbe: false },
      );
      await expect(paced(client.readViolationEnfAssocQuarter(signal()))).rejects.toMatchObject({
        data: { reason: 'upstream_unavailable', retryable: true },
      });
      expect(http.calls).toHaveLength(1);
      http.verify();
    } finally {
      timeoutSpy.mockRestore();
    }

    // Helper extracts the first non-empty trimmed string across rows.
    expect(
      client.extractSubmissionQuarter([
        { pwsid: 'WA1234567', submissionyearquarter: null },
        { pwsid: 'WA1234567', submissionyearquarter: '  ' },
        { pwsid: 'WA1234567', submissionyearquarter: ' 2026Q3 ' },
        { pwsid: 'WA1234567', submissionyearquarter: '2026Q2' },
      ]),
    ).toBe('2026Q3');
  });
});
