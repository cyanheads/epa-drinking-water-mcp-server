/** @fileoverview Reachable service failures retain actionable recovery on both tool surfaces. */
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixture, output } from '../services/dataframe/canvas-fixtures.js';
import { expectParity, network, paced } from '../services/sdwis/sdwis-fixtures.js';

async function definitions() {
  const [
    search,
    profile,
    violations,
    enforcement,
    contaminants,
    reference,
    query,
    describe,
    drop,
    service,
    source,
  ] = await Promise.all([
    import('@/mcp-server/tools/definitions/search-water-systems.tool.js'),
    import('@/mcp-server/tools/definitions/get-system-profile.tool.js'),
    import('@/mcp-server/tools/definitions/get-violations.tool.js'),
    import('@/mcp-server/tools/definitions/get-enforcement-actions.tool.js'),
    import('@/mcp-server/tools/definitions/search-contaminants.tool.js'),
    import('@/mcp-server/tools/definitions/list-reference.tool.js'),
    import('@/mcp-server/tools/definitions/dataframe-query.tool.js'),
    import('@/mcp-server/tools/definitions/dataframe-describe.tool.js'),
    import('@/mcp-server/tools/definitions/dataframe-drop.tool.js'),
    import('@/services/dataframe/canvas-service.js'),
    import('@/services/sdwis/drinking-water-service.js'),
  ]);
  return {
    search: search.searchWaterSystemsTool,
    profile: profile.getSystemProfileTool,
    violations: violations.getViolationsTool,
    enforcement: enforcement.getEnforcementActionsTool,
    contaminants: contaminants.searchContaminantsTool,
    reference: reference.listReferenceTool,
    query: query.dataframeQueryTool,
    describe: describe.dataframeDescribeTool,
    drop: drop.dataframeDropTool,
    ...service,
    ...source,
  };
}
let d: Awaited<ReturnType<typeof definitions>>;
beforeEach(async () => {
  vi.resetModules();
  d = await definitions();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function failure(
  result: Awaited<ReturnType<typeof runToolContract>>,
  reason: string,
  hint: string,
  code = JsonRpcErrorCode.RateLimited,
) {
  expect(result).toMatchObject({
    isError: true,
    structuredContent: { error: { code, data: { reason, recovery: { hint } } } },
  });
  expect(JSON.stringify(result.content)).toContain(reason);
  expect(JSON.stringify(result.content)).toContain(hint);
}
const selectionHint =
  'Wait fifteen minutes for source selections to expire, then retry with narrower selectors.';
const canvasHint =
  'Reuse a canvas_id you already hold, wait for expiry, or narrow the source selection.';
/** The framework's own refusal at its per-tenant canvas cap. */
const tenantCapHint =
  'Pass a canvas_id you already hold instead of omitting it to create another, or retry once idle canvases pass their TTL.';

describe('source error recovery', () => {
  it.each([
    [503, 3, 'upstream_unavailable', JsonRpcErrorCode.ServiceUnavailable, /retry/i],
    [408, 3, 'upstream_timeout', JsonRpcErrorCode.Timeout, /narrow/i],
    [429, 3, 'upstream_rate_limited', JsonRpcErrorCode.RateLimited, /wait/i],
    [403, 1, 'upstream_forbidden', JsonRpcErrorCode.Forbidden, /access/i],
    [400, 1, 'upstream_contract_changed', JsonRpcErrorCode.ServiceUnavailable, /retry/i],
    [404, 1, 'upstream_contract_changed', JsonRpcErrorCode.ServiceUnavailable, /retry/i],
    [501, 1, 'upstream_unavailable', JsonRpcErrorCode.ServiceUnavailable, /retry/i],
  ] as const)(
    'classifies EPA HTTP %i with recovery on both tool surfaces',
    async (status, attempts, reason, code, recovery) => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      const http = network(
        Array.from({ length: attempts }, () => ({
          path: /sdwis\.violation\//,
          response: () => new Response('BODY-CANARY', { status, headers: { 'retry-after': '0' } }),
        })),
      );
      const result = await paced(runToolContract(d.violations, { pwsid: 'WA1234567' }));
      expect(result).toMatchObject({
        structuredContent: { error: { data: { status, retryable: attempts > 1 } } },
      });
      const declaration = d.violations.errors?.find((entry) => entry.reason === reason);
      expect(declaration).toMatchObject({
        thrownBy: 'service',
        recovery: expect.stringMatching(recovery),
      });
      failure(result, reason, declaration!.recovery, code);
      expect(JSON.stringify(result)).not.toContain('BODY-CANARY');
      http.verify();
    },
  );

  it('advertises every EPA failure on each source tool', () => {
    for (const tool of [
      d.reference,
      d.search,
      d.profile,
      d.violations,
      d.enforcement,
      d.contaminants,
    ]) {
      expect(tool.errors?.map(({ reason }) => reason)).toEqual(
        expect.arrayContaining([
          'upstream_contract_changed',
          'upstream_forbidden',
          'upstream_rate_limited',
          'upstream_timeout',
          'upstream_unavailable',
        ]),
      );
      const timeoutContract = tool.errors?.find((entry) => entry.reason === 'upstream_timeout');
      expect(timeoutContract?.when).toMatch(/45-second budget/i);
    }
    expect(
      d.contaminants.errors?.find((entry) => entry.reason === 'upstream_timeout')?.when,
    ).toMatch(/180-second/i);
    expect(
      d.enforcement.errors?.find((entry) => entry.reason === 'upstream_timeout')?.recovery,
    ).toMatch(/latest_enforcement_id.*rtc_enforcement_id/i);
  });

  it('renders exhausted DMAP transport recovery without the private cause', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const http = network(
      Array.from({ length: 3 }, () => ({
        path: /sdwis\.violation\//,
        response: () => {
          throw new TypeError('NETWORK-CANARY');
        },
      })),
    );
    const result = await paced(runToolContract(d.violations, { pwsid: 'WA1234567' }));
    failure(
      result,
      'upstream_unavailable',
      'Retry the source tool later when the EPA endpoint is available.',
      JsonRpcErrorCode.ServiceUnavailable,
    );
    expect(JSON.stringify(result)).not.toContain('NETWORK-CANARY');
    http.verify();
  });

  it('renders non-retryable archive failure recovery through the UCMR tool', async () => {
    const { createUcmrProducer } = await import('@/services/ucmr5/ucmr5-producer.js');
    const { Ucmr5Service } = await import('@/services/ucmr5/ucmr5-service.js');
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () => new Response('BODY-CANARY', { status: 501 }),
    );
    const service = new Ucmr5Service({ fetch });
    d.setUcmrProducer(createUcmrProducer(service, () => {}));
    try {
      const result = await runToolContract(d.contaminants, {
        dataset: 'ucmr5',
        pwsid: 'WA1234567',
      });
      failure(
        result,
        'upstream_unavailable',
        'Retry the source tool later when the EPA endpoint is available.',
        JsonRpcErrorCode.ServiceUnavailable,
      );
      expect(result).toMatchObject({
        structuredContent: { error: { data: { status: 501, retryable: false } } },
      });
      expect(JSON.stringify(result)).not.toContain('BODY-CANARY');
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      await service.close();
    }
  });

  it('adds profile selector recovery without fetching malformed IDs', async () => {
    const http = network([]);
    failure(
      await runToolContract(d.profile, { pwsid: 'WA53' }),
      'invalid_selector',
      'Use sdwis_search_water_systems to obtain a nine-character PWSID, then retry this profile.',
      JsonRpcErrorCode.ValidationError,
    );
    http.verify();
  });

  it.each(['discovery', 'reference'] as const)(
    'renders revision-change recovery on a paged %s selection',
    async (surface) => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      const [tool, selectors, table, rows] =
        surface === 'discovery'
          ? ([
              d.search,
              { pwsid_prefix: 'WA' },
              'water_system',
              Array.from({ length: 1000 }, (_, index) => ({
                pwsid: `WA${String(index).padStart(7, '0')}`,
                pws_activity_code: 'A',
              })),
            ] as const)
          : ([
              d.reference,
              { topic: 'enforcement_types' },
              'ref_code_value',
              Array.from({ length: 1000 }, (_, index) => ({
                value_type: 'ENFORCEMENT_ACTION_TYPE_CODE',
                value_code: String(index).padStart(4, '0'),
              })),
            ] as const);
      const http = network([
        {
          path: new RegExp(`sdwis\\.${table}/.*/1:1000/json$`),
          response: () => Response.json(rows, { headers: { etag: 'revision-a' } }),
        },
        {
          path: new RegExp(`sdwis\\.${table}/.*/1001:2000/json$`),
          response: () => Response.json([], { headers: { etag: 'revision-b' } }),
        },
      ]);
      const args = { ...selectors, limit: 500 };
      const first = await paced(runToolContract(tool, args));
      expect(first.structuredContent).toMatchObject({ returned: 500, has_more: true });
      const { next_cursor: cursor } = z
        .object({ next_cursor: z.string() })
        .parse(first.structuredContent);
      failure(
        await paced(runToolContract(tool, { ...args, cursor })),
        'source_changed',
        'Repeat the same source tool without cursor to retrieve the newly published source revision.',
        JsonRpcErrorCode.Conflict,
      );
      http.verify();
    },
  );

  it('reaches selection capacity from all six EPA tools and recovers after actual expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const http = network([]);
    for (let i = 0; i < 100; i++) {
      const result = await runToolContract(d.reference, {
        topic: 'coverage',
        limit: 1,
      });
      expect(result.isError).not.toBe(true);
      expectParity(result);
      expect(result.structuredContent).toMatchObject({ returned: 1, has_more: true });
    }
    for (const [tool, args] of [
      [d.reference, { topic: 'coverage' }],
      [d.search, { pwsid: 'WA1234567' }],
      [d.profile, { pwsid: 'WA1234567' }],
      [d.violations, { pwsid: 'WA1234567' }],
      [d.enforcement, { pwsid: 'WA1234567' }],
      [d.contaminants, { dataset: 'violations', pwsid: 'WA1234567' }],
    ] as const)
      failure(await runToolContract(tool, args), 'selection_capacity_exhausted', selectionHint);
    vi.setSystemTime(Date.now() + 900001);
    const recovered = await runToolContract(d.reference, { topic: 'coverage' });
    expect(recovered.isError).not.toBe(true);
    expectParity(recovered);
    http.verify();
  });
});

describe('canvas error recovery', () => {
  let f: ReturnType<typeof fixture>;
  beforeEach(() => {
    f = fixture();
    d.initCanvasService(f.canvas, 25000);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    d.initCanvasService(undefined, 25000);
    await f.canvas.shutdown(f.ctx);
  });
  const relation = {
    relation: 'measurements',
    rows: [{ value: 1 }],
    schema: [{ name: 'value', type: 'INTEGER' as const, nullable: false }],
  };
  async function stage() {
    return d.getCanvasService().stageRelations({}, output(true), [relation], f.ctx);
  }

  it('reports query cache capacity and restores query admission after its immutable TTL', async () => {
    const h = await stage();
    for (let i = 0; i < 16; i++) {
      const result = await runToolContract(d.query, {
        canvas_id: h.canvas_id,
        sql: `SELECT ${i} AS value UNION ALL SELECT ${i + 100} AS value`,
        limit: 1,
      });
      expect(result.isError).not.toBe(true);
      expectParity(result);
      expect(result.structuredContent).toMatchObject({ returned: 1, has_more: true });
    }
    failure(
      await runToolContract(d.query, {
        canvas_id: h.canvas_id,
        sql: 'SELECT 17 AS value UNION ALL SELECT 117 AS value',
        limit: 1,
      }),
      'query_capacity_exhausted',
      'Wait fifteen minutes for retained queries to expire, then retry sdwis_dataframe_query with narrower SQL.',
    );
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 900001);
    const recovered = await runToolContract(d.query, {
      canvas_id: h.canvas_id,
      sql: 'SELECT 17 AS value',
    });
    expect(recovered.isError).not.toBe(true);
    expectParity(recovered);
  });

  it('declares accurate canvas_capacity_exhausted contracts across staging and dataframe tools', () => {
    for (const tool of [d.violations, d.enforcement, d.contaminants]) {
      const entry = tool.errors?.find((item) => item.reason === 'canvas_capacity_exhausted');
      expect(entry).toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        thrownBy: 'service',
      });
      expect(entry).not.toHaveProperty('retryable');
      expect(entry?.recovery).not.toContain('sdwis_dataframe_drop');
    }
    for (const tool of [d.query, d.describe, d.drop]) {
      const entry = tool.errors?.find((item) => item.reason === 'canvas_capacity_exhausted');
      expect(entry).toEqual({
        reason: 'canvas_capacity_exhausted',
        code: JsonRpcErrorCode.RateLimited,
        retryable: true,
        thrownBy: 'service',
        when: 'The per-canvas operation queue is full.',
        recovery: canvasHint,
      });
    }
  });

  it('exposes bounded operation-queue recovery through query, describe, drop and staging tools', async () => {
    const h = await stage();
    // All calls enter the real reservation queue before native DuckDB completes the first query.
    const pending = Array.from({ length: 5 }, () =>
      d.getCanvasService().query({ canvas_id: h.canvas_id, sql: 'SELECT 1', limit: 10 }, f.ctx),
    );
    const results = Promise.allSettled(pending);
    for (const [tool, args] of [
      [d.query, { canvas_id: h.canvas_id, sql: 'SELECT 2' }],
      [d.describe, { canvas_id: h.canvas_id }],
      [d.drop, { canvas_id: h.canvas_id, table_name: h.table_name }],
    ] as const) {
      const res = await runToolContract(tool, args);
      failure(res, 'canvas_capacity_exhausted', canvasHint);
      expect(res.structuredContent).toMatchObject({
        error: { data: { retryable: true } },
      });
      expect(JSON.stringify(res.content)).toContain(
        '(reason canvas_capacity_exhausted · retryable)',
      );
    }
    expect((await results).every((result) => result.status === 'fulfilled')).toBe(true);

    // Fill the real reservation queue at the staging boundary (after DMAP fetch) so staging hits queue-full deterministically.
    let stagingSettled: Promise<PromiseSettledResult<unknown>[]> | undefined;
    d.setStageProducer((partition, ctx) => {
      const stagingPending = Array.from({ length: 5 }, () =>
        d.getCanvasService().query({ canvas_id: h.canvas_id, sql: 'SELECT 1', limit: 10 }, f.ctx),
      );
      stagingSettled = Promise.allSettled(stagingPending);
      return d.getCanvasService().stage(partition, ctx);
    });
    const http = network([
      { path: /sdwis\.violation\//, rows: [{ pwsid: 'WA1234567', violation_id: 'v1' }] },
    ]);
    const stagingQueueRes = await runToolContract(d.violations, {
      pwsid: 'WA1234567',
      stage: true,
      canvas_id: h.canvas_id,
    });
    failure(stagingQueueRes, 'canvas_capacity_exhausted', canvasHint);
    expect(stagingQueueRes.structuredContent).toMatchObject({
      error: { data: { retryable: true } },
    });
    expect(JSON.stringify(stagingQueueRes.content)).toContain(
      '(reason canvas_capacity_exhausted · retryable)',
    );
    expect(stagingSettled).toBeDefined();
    expect((await stagingSettled!).every((result) => result.status === 'fulfilled')).toBe(true);
    http.verify();
  });

  it.each([false, true])(
    'renders non-retryable table-cap and row-cap refusals on both surfaces with dataframeDropEnabled=%s',
    async (dataframeDropEnabled) => {
      vi.resetModules();
      vi.stubEnv('SDWIS_DATAFRAME_DROP_ENABLED', String(dataframeDropEnabled));
      d = await definitions();
      await f.canvas.shutdown(f.ctx);
      f = fixture();
      d.initCanvasService(f.canvas, 25000);
      d.setStageProducer((partition, ctx) => d.getCanvasService().stage(partition, ctx));

      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      // Fill a canvas to 250 tables.
      const tableCanvas = await d.getCanvasService().stageRelations(
        {},
        output(true),
        Array.from({ length: 250 }, (_, i) => ({
          relation: `t_${i}`,
          rows: [],
          schema: [{ name: 'value', type: 'INTEGER' as const, nullable: false }],
        })),
        f.ctx,
      );
      const http = network([
        { path: /sdwis\.violation\//, rows: [{ pwsid: 'WA1234567', violation_id: 'v1' }] },
        { path: /sdwis\.violation\//, rows: [{ pwsid: 'WA1234567', violation_id: 'v2' }] },
      ]);

      const tableRes = await paced(
        runToolContract(d.violations, {
          pwsid: 'WA1234567',
          stage: true,
          canvas_id: tableCanvas.canvas_id,
        }),
      );
      const expectedTableHint = dataframeDropEnabled
        ? 'Query staged tables with sdwis_dataframe_query, drop a table with sdwis_dataframe_drop, or omit canvas_id to stage additional partitions into a new canvas.'
        : 'Query staged tables with sdwis_dataframe_query, or omit canvas_id to stage additional partitions into a new canvas.';
      failure(tableRes, 'canvas_capacity_exhausted', expectedTableHint);
      expect(tableRes.structuredContent).toMatchObject({
        error: {
          message: 'Canvas holds 250 of 250 tables and cannot stage 1 more.',
          data: { retryable: false },
        },
      });
      expect(JSON.stringify(tableRes.content)).toContain(
        'Canvas holds 250 of 250 tables and cannot stage 1 more.',
      );
      expect(JSON.stringify(tableRes.content)).toContain(
        '(reason canvas_capacity_exhausted · not retryable)',
      );
      expect(JSON.stringify(tableRes.content)).not.toContain('Reuse a canvas_id you already hold');

      // Fill a canvas to 250,000 rows, then stage 1 more violation row into it.
      const rowCanvas = await d.getCanvasService().stageRelations(
        {},
        output(true),
        [
          {
            relation: 'full_rows',
            rows: Array.from({ length: 250000 }, (_, i) => ({ i })),
            schema: [{ name: 'i', type: 'INTEGER' as const, nullable: false }],
          },
        ],
        f.ctx,
      );
      const rowRes = await paced(
        runToolContract(d.violations, {
          pwsid: 'WA1234567',
          stage: true,
          canvas_id: rowCanvas.canvas_id,
        }),
      );
      const expectedRowHint = dataframeDropEnabled
        ? 'Query staged tables with sdwis_dataframe_query, drop a table with sdwis_dataframe_drop, omit canvas_id to start a new canvas, or narrow the source selection or lower stage_max_rows.'
        : 'Query staged tables with sdwis_dataframe_query, omit canvas_id to start a new canvas, or narrow the source selection or lower stage_max_rows.';
      failure(rowRes, 'canvas_capacity_exhausted', expectedRowHint);
      expect(rowRes.structuredContent).toMatchObject({
        error: {
          message: 'Canvas holds 250000 of 250000 staged rows and cannot stage 1 more.',
          data: { retryable: false },
        },
      });
      expect(JSON.stringify(rowRes.content)).toContain(
        '(reason canvas_capacity_exhausted · not retryable)',
      );

      // Empty fresh canvas overflowing 250,000 rows in one partition.
      d.setStageProducer((partition, ctx) =>
        d.getCanvasService().stageRelations(
          partition.input,
          partition.output,
          [
            {
              relation: 'oversized_partition',
              rows: Array.from({ length: 250001 }, () => ({ i: 1 })),
              schema: [{ name: 'i', type: 'INTEGER' as const, nullable: false }],
            },
          ],
          ctx,
        ),
      );
      const httpEmpty = network([
        { path: /sdwis\.violation\//, rows: [{ pwsid: 'WA1234567', violation_id: 'v3' }] },
      ]);
      const emptyRes = await paced(
        runToolContract(d.violations, {
          pwsid: 'WA1234567',
          stage: true,
        }),
      );
      const expectedEmptyHint =
        'Narrow the source selection or lower stage_max_rows so the partition fits within 250000 staged rows.';
      failure(emptyRes, 'canvas_capacity_exhausted', expectedEmptyHint);
      expect(emptyRes.structuredContent).toMatchObject({
        error: {
          message: 'Canvas holds 0 of 250000 staged rows and cannot stage 250001 more.',
          data: { retryable: false },
        },
      });
      expect(JSON.stringify(emptyRes.content)).not.toContain('sdwis_dataframe_query');
      expect(JSON.stringify(emptyRes.content)).not.toContain('canvas_id');
      expect(JSON.stringify(emptyRes.content)).not.toContain('sdwis_dataframe_drop');
      http.verify();
      httpEmpty.verify();
    },
  );

  it('passes real staging admission failures through every staging producer', async () => {
    await f.canvas.shutdown(f.ctx);
    f = fixture(8);
    d.initCanvasService(f.canvas, 25000);
    const handles = [];
    for (let i = 0; i < 8; i++) handles.push(await stage());
    d.setStageProducer((partition, ctx) => d.getCanvasService().stage(partition, ctx));
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const http = network([
      { path: /sdwis\.violation\//, rows: [{ pwsid: 'WA1234567', violation_id: 'v1' }] },
      { path: /sdwis\.enforcement_action\//, rows: [{ pwsid: 'WA1234567', enforcement_id: 'e1' }] },
      { path: /sdwis\.violation\//, rows: [{ pwsid: 'WA1234567', violation_id: 'v1' }] },
    ]);
    for (const [tool, args] of [
      [d.violations, { pwsid: 'WA1234567', stage: true }],
      [d.enforcement, { pwsid: 'WA1234567', stage: true }],
      [d.contaminants, { dataset: 'violations', pwsid: 'WA1234567', stage: true }],
    ] as const) {
      const res = await paced(runToolContract(tool, args));
      failure(res, 'canvas_capacity_exhausted', tenantCapHint);
      expect(res.structuredContent).toMatchObject({ error: { data: { retryable: true } } });
    }
    http.verify();
    // Table removal does not release a canvas slot; reusing a held capability does.
    const removed = await runToolContract(d.drop, {
      canvas_id: handles[0]!.canvas_id,
      table_name: handles[0]!.table_name,
    });
    expect(removed.isError).not.toBe(true);
    const reused = await d
      .getCanvasService()
      .stageRelations({ canvas_id: handles[0]!.canvas_id }, output(true), [relation], f.ctx);
    expect(reused.canvas_id).toBe(handles[0]!.canvas_id);
  });
});
