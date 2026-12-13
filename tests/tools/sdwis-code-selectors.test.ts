/** @fileoverview Exact SDWIS code selectors through the EPA fetch boundary and MCP output. */
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fixture } from '../services/dataframe/canvas-fixtures.js';
import { expectParity, network, paced } from '../services/sdwis/sdwis-fixtures.js';

let violations: typeof import('@/mcp-server/tools/definitions/get-violations.tool.js').getViolationsTool;
let enforcement: typeof import('@/mcp-server/tools/definitions/get-enforcement-actions.tool.js').getEnforcementActionsTool;
let search: typeof import('@/mcp-server/tools/definitions/search-water-systems.tool.js').searchWaterSystemsTool;
let contaminants: typeof import('@/mcp-server/tools/definitions/search-contaminants.tool.js').searchContaminantsTool;
let http: ReturnType<typeof network>;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  ({ getViolationsTool: violations } = await import(
    '@/mcp-server/tools/definitions/get-violations.tool.js'
  ));
  ({ getEnforcementActionsTool: enforcement } = await import(
    '@/mcp-server/tools/definitions/get-enforcement-actions.tool.js'
  ));
  ({ searchWaterSystemsTool: search } = await import(
    '@/mcp-server/tools/definitions/search-water-systems.tool.js'
  ));
  ({ searchContaminantsTool: contaminants } = await import(
    '@/mcp-server/tools/definitions/search-contaminants.tool.js'
  ));
  http = network([]);
});

afterEach(() => {
  http.verify();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const scope = { pwsid: 'WA1234567' };
const dictionary = (type: string, rows: readonly (readonly [string, string | null])[]) => ({
  path: new RegExp(`/sdwis\\.ref_code_value/value_type/equals/${type}/sort/`),
  rows: rows.map(([value_code, value_description]) => ({
    value_type: type,
    value_code,
    value_description,
  })),
});

function response(result: Awaited<ReturnType<typeof runToolContract>>) {
  expect(result.isError).not.toBe(true);
  expectParity(result);
  return z.record(z.string(), z.unknown()).parse(result.structuredContent);
}

it('passes a lowercase exact category through as its upstream code', async () => {
  http = network([
    {
      path: /sdwis\.violation\/pwsid\/in\/WA1234567\/and\/violation_category_code\/equals\/MR\//,
      rows: [{ ...scope, violation_id: 'V1', violation_category_code: 'MR' }],
    },
    dictionary('VIOLATION_CATEGORY_CODE', [['MR', 'Monitoring and Reporting']]),
  ]);

  expect(
    response(await paced(runToolContract(violations, { ...scope, category: 'mr' }))),
  ).toMatchObject({
    effective_filters: { category: 'MR' },
    items: [
      { violation_category_code: 'MR', violation_category_label: 'Monitoring and Reporting' },
    ],
  });
});

it('labels compliance status and rules without losing unknown raw codes', async () => {
  http = network([
    {
      path: /sdwis\.violation\//,
      rows: [
        { ...scope, violation_id: 'V1', compliance_status_code: 'R', rule_code: '310' },
        { ...scope, violation_id: 'V2', compliance_status_code: 'X', rule_code: '999' },
      ],
    },
    dictionary('COMPLIANCE_STATUS_CODE', [['R', 'Returned to Compliance']]),
    dictionary('RULE_CODE', [
      ['310', 'VOC'],
      ['999', null],
    ]),
  ]);

  expect(response(await paced(runToolContract(violations, scope)))).toMatchObject({
    items: [
      {
        compliance_status_code: 'R',
        compliance_status_label: 'Returned to Compliance',
        rule_code: '310',
        rule_label: 'VOC',
      },
      {
        compliance_status_code: 'X',
        compliance_status_label: null,
        rule_code: '999',
        rule_label: null,
      },
    ],
  });
});

it('preserves the verbatim enforcement originator description', async () => {
  http = network([
    {
      path: /sdwis\.enforcement_action\/.+\/originator_code\/equals\/H\//,
      rows: [{ ...scope, enforcement_id: 'E1', originator_code: 'H' }],
    },
    dictionary('ORIGINATOR_CODE', [['H', 'Headquater']]),
  ]);

  expect(
    response(await paced(runToolContract(enforcement, { ...scope, originator: 'h' }))),
  ).toMatchObject({
    effective_filters: { originator: 'H' },
    items: [{ originator_code: 'H', originator_label: 'Headquater' }],
  });
});

it('checks every supplied selector after a confirmed empty violation selection', async () => {
  http = network([
    { path: /sdwis\.violation\/.+\/compliance_status_code\/equals\/OPEN\// },
    dictionary('CONTAMINANT_CODE', [['1030', 'Lead']]),
    dictionary('VIOLATION_CATEGORY_CODE', [['MR', 'Monitoring and Reporting']]),
    dictionary('COMPLIANCE_STATUS_CODE', [['R', 'Returned to Compliance']]),
  ]);

  expect(
    response(
      await paced(
        runToolContract(violations, {
          ...scope,
          category: 'monitoring',
          compliance_status: 'open',
          contaminant: 'pfoa',
        }),
      ),
    ),
  ).toMatchObject({
    items: [],
    has_more: false,
    source_complete: true,
    notices: expect.arrayContaining([
      expect.stringMatching(/category.*MONITORING.*VIOLATION_CATEGORY_CODE/),
      expect.stringMatching(/compliance_status.*OPEN.*COMPLIANCE_STATUS_CODE/),
      expect.stringMatching(/contaminant.*PFOA.*CONTAMINANT_CODE/),
      expect.stringMatching(/PFOA.*sdwis_search_contaminants.*dataset.*ucmr5/),
    ]),
  });
});

it('reuses the complete dictionary and leaves a valid empty code with generic guidance', async () => {
  const empty = { path: /sdwis\.enforcement_action\/.+\/originator_code\/equals\/F\// };
  http = network([empty, dictionary('ORIGINATOR_CODE', [['f', null]]), empty]);

  for (const originator of ['f', 'F']) {
    expect(
      response(await paced(runToolContract(enforcement, { ...scope, originator }))),
    ).toMatchObject({
      items: [],
      source_complete: true,
      notices: [
        expect.stringContaining('quarterly publication'),
        expect.stringContaining('No matching records'),
      ],
    });
  }
});

it('keeps a confirmed empty selection successful when a later dictionary page fails', async () => {
  const first = dictionary(
    'VIOLATION_CATEGORY_CODE',
    Array.from({ length: 1000 }, (_, index) => [String(index), null] as const),
  );
  http = network([
    { path: /sdwis\.violation\// },
    { ...first, path: /VIOLATION_CATEGORY_CODE\/.+\/1:1000\/json$/ },
    {
      path: /VIOLATION_CATEGORY_CODE\/.+\/1001:2000\/json$/,
      response: () => new Response(null, { status: 403 }),
    },
  ]);

  expect(
    response(await paced(runToolContract(violations, { ...scope, category: 'monitoring' }))),
  ).toMatchObject({
    items: [],
    source_complete: true,
    notices: [
      expect.stringContaining('quarterly publication'),
      'Could not complete the EPA VIOLATION_CATEGORY_CODE dictionary lookup for category.',
      expect.stringContaining('No matching records'),
    ],
  });
  expect(http.calls).toHaveLength(3);
  const retry = { path: /sdwis\.violation\// };
  http.verify();
  http = network([retry, dictionary('VIOLATION_CATEGORY_CODE', [['OTHER', null]])]);
  expect(
    response(await paced(runToolContract(violations, { ...scope, category: 'monitoring' }))),
  ).toMatchObject({
    notices: expect.arrayContaining([
      expect.stringMatching(/category.*MONITORING.*VIOLATION_CATEGORY_CODE/),
    ]),
  });
});

it('propagates caller cancellation during optional dictionary acquisition', async () => {
  const abort = new AbortController();
  http = network([
    { path: /sdwis\.violation\// },
    {
      path: /VIOLATION_CATEGORY_CODE\//,
      response: (signal) => {
        abort.abort();
        expect(signal.aborted).toBe(true);
        signal.throwIfAborted();
        throw new Error('Expected the dictionary read to be cancelled.');
      },
    },
  ]);
  const result = await paced(
    runToolContract(
      violations,
      { ...scope, category: 'monitoring' },
      { context: { signal: abort.signal } },
    ),
  );
  expect(result).toMatchObject({
    isError: true,
    structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
  });
  expect(JSON.stringify(result.content)).toMatch(/abort|cancel/i);
});

it('does not diagnose an empty terminal continuation after delivering matching rows', async () => {
  const { setStageProducer } = await import('@/services/sdwis/drinking-water-service.js');
  const f = fixture();
  setStageProducer((partition, ctx) => f.service.stage(partition, ctx));
  http = network([
    {
      path: /sdwis\.violation\/.+\/1:1000\/json$/,
      rows: Array.from({ length: 1000 }, (_, i) => ({
        ...scope,
        violation_id: `v${String(i).padStart(4, '0')}`,
        violation_category_code: 'NEW',
        compl_per_begin_date: i === 0 ? '2025-01-01' : '2024-01-01',
        compl_per_end_date: i === 0 ? '2025-01-01' : '2024-01-01',
      })),
    },
    dictionary('VIOLATION_CATEGORY_CODE', [['MR', 'Monitoring and Reporting']]),
    { path: /sdwis\.violation\/.+\/1001:2000\/json$/ },
  ]);
  try {
    const input = {
      ...scope,
      category: 'new',
      date_from: '2025-01-01',
      stage: true,
      stage_max_rows: 1,
    };
    const first = response(await paced(runToolContract(violations, input)));
    expect(first).toMatchObject({
      items: [{ violation_id: 'v0000', violation_category_label: null }],
      source_complete: false,
      has_more: true,
      next_cursor: expect.any(String),
      notices: [
        expect.stringContaining('quarterly publication'),
        expect.stringContaining('incomplete'),
      ],
    });
    const last = response(
      await paced(
        runToolContract(violations, {
          ...input,
          cursor: z.string().parse(first.next_cursor),
        }),
      ),
    );
    expect(last).toMatchObject({
      items: [],
      source_complete: false,
      has_more: false,
      notices: [
        expect.stringContaining('quarterly publication'),
        expect.stringContaining('No matching records'),
        expect.stringContaining('earlier rows were delivered'),
      ],
    });
  } finally {
    await f.canvas.shutdown(f.ctx);
  }
});

it('defers diagnostics until an initially empty checkpoint is exhausted', async () => {
  const pages = Array.from({ length: 17 }, (_, page) => ({
    path: new RegExp(`/sdwis\\.violation/.+/${page * 1000 + 1}:${(page + 1) * 1000}/json$`),
    rows: Array.from({ length: 1000 }, (_, row) => ({
      ...scope,
      violation_id: `v${String(page * 1000 + row).padStart(5, '0')}`,
    })),
  }));
  http = network([
    ...pages,
    { path: /sdwis\.violation\/.+\/17001:18000\/json$/ },
    dictionary('VIOLATION_CATEGORY_CODE', [['MR', 'Monitoring and Reporting']]),
  ]);
  const input = { ...scope, category: '+++' };
  const first = response(await paced(runToolContract(violations, input)));
  expect(first).toMatchObject({
    items: [],
    has_more: true,
    source_complete: false,
  });
  expect(http.calls).toHaveLength(17);
  const last = response(
    await paced(
      runToolContract(violations, { ...input, cursor: z.string().parse(first.next_cursor) }),
    ),
  );
  expect(last).toMatchObject({
    items: [],
    has_more: false,
    source_complete: true,
    notices: expect.arrayContaining([expect.stringContaining('is absent from EPA')]),
  });
});

it('stages the new label columns in an empty first table and in rows with labels', async () => {
  const f = fixture();
  const { setStageProducer } = await import('@/services/sdwis/drinking-water-service.js');
  const canvasService = await import('@/services/dataframe/canvas-service.js');
  const { dataframeQueryTool } = await import(
    '@/mcp-server/tools/definitions/dataframe-query.tool.js'
  );
  canvasService.initCanvasService(f.canvas, 25000);
  setStageProducer((partition, ctx) => canvasService.getCanvasService().stage(partition, ctx));
  http = network([
    { path: /sdwis\.violation\// },
    {
      path: /VIOLATION_CATEGORY_CODE\//,
      response: () => new Response(null, { status: 403 }),
    },
    {
      path: /sdwis\.violation\//,
      rows: [{ ...scope, violation_id: 'V1', compliance_status_code: 'R', rule_code: '310' }],
    },
    dictionary('COMPLIANCE_STATUS_CODE', [['R', 'Returned to Compliance']]),
    dictionary('RULE_CODE', [['310', 'VOC']]),
    {
      path: /sdwis\.enforcement_action\//,
      rows: [{ ...scope, enforcement_id: 'E1', originator_code: 'H' }],
    },
    dictionary('ORIGINATOR_CODE', [['H', 'Headquater']]),
  ]);
  try {
    const input = { ...scope, stage: true };
    const dataset = z.object({ canvas_id: z.string(), table_name: z.string() });
    const first = response(
      await paced(runToolContract(violations, { ...input, category: 'monitoring' })),
    );
    expect(first).toMatchObject({
      items: [],
      dataset: { row_count: 0 },
      notices: expect.arrayContaining([
        'Could not complete the EPA VIOLATION_CATEGORY_CODE dictionary lookup for category.',
      ]),
    });
    const empty = dataset.parse(first.dataset);
    const next = { ...input, canvas_id: empty.canvas_id };
    const full = dataset.parse(response(await paced(runToolContract(violations, next))).dataset);
    const actions = dataset.parse(
      response(await paced(runToolContract(enforcement, next))).dataset,
    );
    const labels = 'compliance_status_label, rule_label';
    const queries = [
      [
        `SELECT ${labels} FROM ${empty.table_name} UNION ALL SELECT ${labels} FROM ${full.table_name}`,
        [{ compliance_status_label: 'Returned to Compliance', rule_label: 'VOC' }],
      ],
      [`SELECT originator_label FROM ${actions.table_name}`, [{ originator_label: 'Headquater' }]],
    ] as const;
    for (const [sql, items] of queries) {
      expect(
        response(
          await paced(runToolContract(dataframeQueryTool, { canvas_id: empty.canvas_id, sql })),
        ),
      ).toMatchObject({ items });
    }
  } finally {
    await f.canvas.shutdown(f.ctx);
  }
});

// Live-captured EPA DMAP reference rows for PWS_TYPE_CODE (5), PRIMARY_SOURCE_CODE (6), and punctuated ENFORCEMENT_ACTION_TYPE_CODE entries.
const LIVE_PWS_TYPE_CODES = [
  ['CWS', 'Community water system'],
  ['NP', 'Non-Public'],
  ['NTNCWS', 'Non-Transient non-community system'],
  ['TNCWS', 'Transient non-community system'],
  ['U', 'Unknown'],
] as const;
const LIVE_PRIMARY_SOURCE_CODES = [
  ['GU', 'Groundwater under influence of surface water'],
  ['GUP', 'Purchased ground water under influence of surface water source'],
  ['GW', 'Ground water'],
  ['GWP', 'Ground water purchased'],
  ['SW', 'Surface water'],
  ['SWP', 'Surface water purchased'],
] as const;
const LIVE_ENF_ACTION_CODES = [
  ['EF/', 'Fed 1431 (Emergency) Order'],
  ['SFJ', 'St Formal NOV issued'],
  ['SO+', 'St No addtl Formal Action needed'],
  ['SOX', 'St Compliance achieved'],
] as const;

it('diagnoses absent system_type and source on empty discovery without pointing to topic sources, and leaves valid NP/U/GU/GUP clean', async () => {
  http = network([
    { path: /sdwis\.water_system\/.*pws_type_code\/equals\/COMMUNITY\//, rows: [] },
    dictionary('PWS_TYPE_CODE', LIVE_PWS_TYPE_CODES),
    dictionary('PRIMARY_SOURCE_CODE', LIVE_PRIMARY_SOURCE_CODES),
    // Valid open codes reuse the cached dictionaries (0 extra ref_code_value reads).
    { path: /sdwis\.water_system\/.*pws_type_code\/equals\/NP\//, rows: [] },
    { path: /sdwis\.water_system\/.*pws_type_code\/equals\/U\//, rows: [] },
    { path: /sdwis\.water_system\/.*primary_source_code\/equals\/GU\//, rows: [] },
    { path: /sdwis\.water_system\/.*primary_source_code\/equals\/GUP\//, rows: [] },
  ]);

  const invalid = response(
    await paced(
      runToolContract(search, {
        state: 'VT',
        system_type: 'community',
        source: 'groundwater',
      }),
    ),
  );
  expect(invalid).toMatchObject({
    items: [],
    has_more: false,
    source_complete: true,
    notices: expect.arrayContaining([
      'The system_type value "COMMUNITY" is absent from EPA\'s current PWS_TYPE_CODE dictionary.',
      'The source value "GROUNDWATER" is absent from EPA\'s current PRIMARY_SOURCE_CODE dictionary.',
      'No discovery matches. Broaden sdwis_search_water_systems selectors.',
    ]),
  });
  expect(JSON.stringify(invalid.notices)).not.toMatch(/topic.*"sources"|topic sources/i);
  expect(http.calls).toHaveLength(3);

  for (const args of [
    { state: 'VT', system_type: 'np' },
    { state: 'VT', system_type: 'U' },
    { state: 'VT', source: 'gu' },
    { state: 'VT', source: 'GUP' },
  ]) {
    const valid = response(await paced(runToolContract(search, args)));
    expect(valid).toMatchObject({
      items: [],
      has_more: false,
      source_complete: true,
    });
    expect(JSON.stringify(valid.notices)).not.toContain('is absent from EPA');
    expect(valid.notices).toContain(
      'No discovery matches. Broaden sdwis_search_water_systems selectors.',
    );
  }
  expect(http.calls).toHaveLength(7);
});

it('diagnoses absent action_type on empty enforcement queries while keeping punctuated SO+ and EF/ free of false misses', async () => {
  http = network([
    { path: /sdwis\.enforcement_action\/.*enforcement_action_type_code\/equals\/QQQ\//, rows: [] },
    dictionary('ENFORCEMENT_ACTION_TYPE_CODE', LIVE_ENF_ACTION_CODES),
    // Punctuated codes use beginsWith pushdown and reuse cached ENFORCEMENT_ACTION_TYPE_CODE (0 extra dictionary reads).
    {
      path: /sdwis\.enforcement_action\/.*enforcement_action_type_code\/beginsWith\/SO\//,
      rows: [],
    },
    {
      path: /sdwis\.enforcement_action\/.*enforcement_action_type_code\/beginsWith\/EF\//,
      rows: [],
    },
  ]);

  const missing = response(
    await paced(runToolContract(enforcement, { pwsid: 'MS0250008', action_type: 'qqq' })),
  );
  expect(missing).toMatchObject({
    items: [],
    has_more: false,
    source_complete: true,
    notices: expect.arrayContaining([
      'The action_type value "QQQ" is absent from EPA\'s current ENFORCEMENT_ACTION_TYPE_CODE dictionary.',
    ]),
  });
  expect(http.calls).toHaveLength(2);

  for (const code of ['SO+', 'EF/']) {
    const valid = response(
      await paced(runToolContract(enforcement, { pwsid: 'MS0250008', action_type: code })),
    );
    expect(valid).toMatchObject({
      items: [],
      has_more: false,
      source_complete: true,
    });
    expect(JSON.stringify(valid.notices)).not.toContain('is absent from EPA');
  }
  expect(http.calls).toHaveLength(4);
});

it('diagnoses absent system_type and source across empty state-mode violations, enforcement, and LCR calls', async () => {
  http = network([
    { path: /sdwis\.water_system\/.*pws_type_code\/equals\/COMMUNITY\//, rows: [] },
    dictionary('PWS_TYPE_CODE', LIVE_PWS_TYPE_CODES),
    { path: /sdwis\.water_system\/.*primary_source_code\/equals\/GROUNDWATER\//, rows: [] },
    dictionary('PRIMARY_SOURCE_CODE', LIVE_PRIMARY_SOURCE_CODES),
    // Enforcement and LCR with the same empty state+cohort reuse cached completedMemberships AND cached dictionaries (0 extra DMAP calls!).
  ]);

  const violEmpty = response(
    await paced(runToolContract(violations, { state: 'VT', system_type: 'community' })),
  );
  expect(violEmpty.notices).toContain(
    'The system_type value "COMMUNITY" is absent from EPA\'s current PWS_TYPE_CODE dictionary.',
  );

  const enfEmpty = response(
    await paced(runToolContract(enforcement, { state: 'VT', source: 'groundwater' })),
  );
  expect(enfEmpty.notices).toContain(
    'The source value "GROUNDWATER" is absent from EPA\'s current PRIMARY_SOURCE_CODE dictionary.',
  );

  const lcrEmpty = response(
    await paced(
      runToolContract(contaminants, { dataset: 'lcr', state: 'VT', system_type: 'community' }),
    ),
  );
  expect(lcrEmpty.notices).toContain(
    'The system_type value "COMMUNITY" is absent from EPA\'s current PWS_TYPE_CODE dictionary.',
  );
  expect(lcrEmpty.notices).toEqual(
    expect.arrayContaining([expect.stringContaining('Reused reported geographic membership')]),
  );

  const violContamEmpty = response(
    await paced(
      runToolContract(contaminants, {
        dataset: 'violations',
        state: 'VT',
        source: 'groundwater',
      }),
    ),
  );
  expect(violContamEmpty.notices).toContain(
    'The source value "GROUNDWATER" is absent from EPA\'s current PRIMARY_SOURCE_CODE dictionary.',
  );
  expect(http.calls).toHaveLength(4);
});

it('never fetches PWS_TYPE_CODE or PRIMARY_SOURCE_CODE on non-empty calls and never adds derived system labels', async () => {
  http = network([
    {
      path: /sdwis\.water_system\/state_code\/equals\/VT\/and\/primary_source_code\/equals\/SW\/and\/pws_type_code\/equals\/CWS\/and\/pws_activity_code\/equals\/A\//,
      rows: [
        {
          pwsid: 'VT0005016',
          state_code: 'VT',
          pws_type_code: 'CWS',
          primary_source_code: 'SW',
          pws_activity_code: 'A',
        },
      ],
    },
    {
      path: /sdwis\.water_system\/state_code\/equals\/VT\/and\/primary_source_code\/equals\/SW\/and\/pws_type_code\/equals\/CWS\/sort\//,
      rows: [
        {
          pwsid: 'VT0005016',
          state_code: 'VT',
          pws_type_code: 'CWS',
          primary_source_code: 'SW',
        },
      ],
    },
    {
      path: /sdwis\.violation\/pwsid\/in\/VT0005016\//,
      rows: [
        {
          pwsid: 'VT0005016',
          violation_id: 'V1',
          pws_type_code: 'CWS',
          primary_source_code: 'SW',
        },
      ],
    },
    {
      path: /sdwis\.enforcement_action\/pwsid\/in\/VT0005016\//,
      rows: [{ pwsid: 'VT0005016', enforcement_id: '3438231', originator_code: 'S' }],
    },
    dictionary('ORIGINATOR_CODE', [['S', 'State']]),
    {
      path: /sdwis\.lcr_sample\/pwsid\/in\/VT0005016\//,
      rows: [{ pwsid: 'VT0005016', sample_id: 'VT17959', sampling_start_date: '2024-01-01' }],
    },
    {
      path: /sdwis\.lcr_sample_result\/pwsid\/in\/VT0005016\//,
      rows: [
        { pwsid: 'VT0005016', sample_id: 'VT17959', contaminant_code: 'PB90', sar_id: 18605636 },
      ],
    },
    dictionary('CONTAMINANT_CODE', [['PB90', 'Lead']]),
  ]);

  const wsRes = response(
    await paced(runToolContract(search, { state: 'VT', system_type: 'CWS', source: 'SW' })),
  );
  const violRes = response(
    await paced(runToolContract(violations, { state: 'VT', system_type: 'CWS', source: 'SW' })),
  );
  const enfRes = response(
    await paced(runToolContract(enforcement, { state: 'VT', system_type: 'CWS', source: 'SW' })),
  );
  const lcrRes = response(
    await paced(
      runToolContract(contaminants, {
        dataset: 'lcr',
        state: 'VT',
        system_type: 'CWS',
        source: 'SW',
      }),
    ),
  );

  for (const res of [wsRes, violRes, enfRes, lcrRes]) {
    const first = (res.items as Record<string, unknown>[])[0];
    expect(first).toBeDefined();
    expect(first).not.toHaveProperty('pws_type_label');
    expect(first).not.toHaveProperty('primary_source_label');
  }
  expect(
    http.calls.filter(
      (pathname) => pathname.includes('PWS_TYPE_CODE') || pathname.includes('PRIMARY_SOURCE_CODE'),
    ),
  ).toEqual([]);
});

it('defers PWS_TYPE_CODE diagnostics on incomplete discovery checkpoints and skips them on empty continuations after earlier rows', async () => {
  // 1. Incomplete 17-page discovery scan with 0 local matches defers PWS_TYPE_CODE until exhausted.
  const pages = Array.from({ length: 17 }, (_, page) => ({
    path: new RegExp(`/sdwis\\.water_system/.+/${page * 1000 + 1}:${(page + 1) * 1000}/json$`),
    rows: Array.from({ length: 1000 }, (_, row) => ({
      pwsid: `VT${String(page * 1000 + row).padStart(7, '0')}`,
      state_code: 'VT',
      pws_type_code: 'CWS',
      pws_activity_code: 'A',
    })),
  }));
  http = network([
    ...pages,
    { path: /sdwis\.water_system\/.+\/17001:18000\/json$/, rows: [] },
    dictionary('PWS_TYPE_CODE', LIVE_PWS_TYPE_CODES),
  ]);
  const checkpointInput = { state: 'VT', system_type: 'CWS+BAD' };
  const first = response(await paced(runToolContract(search, checkpointInput)));
  expect(first).toMatchObject({ items: [], has_more: true, source_complete: false });
  expect(http.calls).toHaveLength(17);
  expect(http.calls.some((p) => p.includes('PWS_TYPE_CODE'))).toBe(false);

  const exhausted = response(
    await paced(
      runToolContract(search, {
        ...checkpointInput,
        cursor: z.string().parse(first.next_cursor),
      }),
    ),
  );
  expect(exhausted).toMatchObject({
    items: [],
    has_more: false,
    source_complete: true,
    notices: expect.arrayContaining([
      'The system_type value "CWS+BAD" is absent from EPA\'s current PWS_TYPE_CODE dictionary.',
    ]),
  });
  http.verify();

  // 2. Empty terminal continuation after delivering rows on page 1 skips PWS_TYPE_CODE lookup completely.
  const oddPages = Array.from({ length: 17 }, (_, page) => ({
    path: new RegExp(`/sdwis\\.water_system/.+/${page * 1000 + 1}:${(page + 1) * 1000}/json$`),
    rows: Array.from({ length: 1000 }, (_, row) => ({
      pwsid: `VT${String(page * 1000 + row).padStart(7, '0')}`,
      state_code: 'VT',
      pws_type_code: page === 0 && row === 0 ? 'ODD+1' : 'ODD+2',
      pws_activity_code: 'A',
    })),
  }));
  http = network([...oddPages, { path: /sdwis\.water_system\/.+\/17001:18000\/json$/, rows: [] }]);
  const pagedInput = { state: 'VT', system_type: 'ODD+1', limit: 1 };
  const page1 = response(await paced(runToolContract(search, pagedInput)));
  expect(page1).toMatchObject({
    items: [{ pwsid: 'VT0000000', pws_type_code: 'ODD+1' }],
    has_more: true,
    source_complete: false,
  });
  const page2 = response(
    await paced(
      runToolContract(search, { ...pagedInput, cursor: z.string().parse(page1.next_cursor) }),
    ),
  );
  expect(page2).toMatchObject({ items: [], has_more: false, source_complete: false });
  expect(http.calls.some((p) => p.includes('PWS_TYPE_CODE'))).toBe(false);
});

it('reports lookup failure without claiming absence and propagates caller cancellation for PWS_TYPE_CODE', async () => {
  http = network([
    { path: /sdwis\.water_system\/.*pws_type_code\/equals\/COMMUNITY\//, rows: [] },
    {
      path: /PWS_TYPE_CODE\//,
      response: () => new Response(null, { status: 403 }),
    },
  ]);
  const failed = response(
    await paced(runToolContract(search, { state: 'VT', system_type: 'community' })),
  );
  expect(failed).toMatchObject({
    items: [],
    source_complete: true,
    notices: expect.arrayContaining([
      'Could not complete the EPA PWS_TYPE_CODE dictionary lookup for system_type.',
    ]),
  });
  expect(JSON.stringify(failed.notices)).not.toContain('is absent from EPA');
  http.verify();

  const abort = new AbortController();
  http = network([
    { path: /sdwis\.water_system\/.*primary_source_code\/equals\/BOGUS\//, rows: [] },
    {
      path: /PRIMARY_SOURCE_CODE\//,
      response: (signal) => {
        abort.abort();
        expect(signal.aborted).toBe(true);
        signal.throwIfAborted();
        throw new Error('Expected cancellation');
      },
    },
  ]);
  const cancelled = await paced(
    runToolContract(
      search,
      { state: 'VT', source: 'bogus' },
      { context: { signal: abort.signal } },
    ),
  );
  expect(cancelled).toMatchObject({
    isError: true,
    structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
  });
});

it('runs emptySelectorNotices dictionary reads at optional priority so they yield to required DMAP calls', async () => {
  const { emptySelectorNotices } = await import('@/services/sdwis/sdwis-code-labels.js');
  const { readPage } = await import('@/services/sdwis/sdwis-client.js');
  const events: string[] = [];
  const pending = new Map<string, () => void>();
  vi.stubGlobal('fetch', (input: string | URL | Request) => {
    const pathname = new URL(input instanceof Request ? input.url : String(input)).pathname;
    const tag = pathname.includes('PWS_TYPE_CODE')
      ? 'optional-dict'
      : pathname.includes('WA0000001')
        ? 'req-1'
        : 'req-2';
    events.push(tag);
    return new Promise<Response>((resolve) => {
      pending.set(tag, () =>
        resolve(
          Response.json(
            tag === 'optional-dict'
              ? LIVE_PWS_TYPE_CODES.map(([value_code, value_description]) => ({
                  value_type: 'PWS_TYPE_CODE',
                  value_code,
                  value_description,
                }))
              : [{ pwsid: tag === 'req-1' ? 'WA0000001' : 'WA0000002' }],
          ),
        ),
      );
    });
  });

  // Start req-1 (active = 1), then queue optional dictionary lookup, then queue req-2.
  const ac = new AbortController();
  const req1 = readPage(
    'water_system',
    [{ column: 'pwsid', operator: 'equals', value: 'WA0000001' }],
    1,
    1,
    ac.signal,
  );
  await Promise.resolve();
  expect(events).toEqual(['req-1']);

  const diagPromise = emptySelectorNotices(
    'water_system',
    { system_type: 'COMMUNITY' },
    ac.signal,
    ac.signal,
  );
  await vi.advanceTimersByTimeAsync(1500);
  // Optional lookup must still be waiting while req-1 holds a DMAP slot.
  expect(events).toEqual(['req-1']);

  const req2 = readPage(
    'water_system',
    [{ column: 'pwsid', operator: 'equals', value: 'WA0000002' }],
    1,
    1,
    ac.signal,
  );
  await Promise.resolve();
  // Required req-2 enters immediately ahead of the waiting optional dictionary read.
  expect(events).toEqual(['req-1', 'req-2']);

  pending.get('req-1')?.();
  pending.get('req-2')?.();
  await Promise.all([req1, req2]);
  await vi.advanceTimersByTimeAsync(1050);
  expect(events).toEqual(['req-1', 'req-2', 'optional-dict']);
  pending.get('optional-dict')?.();
  expect(await diagPromise).toEqual([
    'The system_type value "COMMUNITY" is absent from EPA\'s current PWS_TYPE_CODE dictionary.',
  ]);
});
