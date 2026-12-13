/**
 * @fileoverview Real SDWIS source jobs through schema, network and both tool response surfaces.
 * @module tests/tools/sdwis-source-tools.test
 */
import process from 'node:process';
import { config as coreConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Exchange,
  expectParity,
  network,
  paced,
  QUARTER_PROBE_PATH,
  QUARTER_PROBE_ROW,
} from '../services/sdwis/sdwis-fixtures.js';

let reference: typeof import('../../src/mcp-server/tools/definitions/list-reference.tool.js').listReferenceTool;
let search: typeof import('../../src/mcp-server/tools/definitions/search-water-systems.tool.js').searchWaterSystemsTool;
let profile: typeof import('../../src/mcp-server/tools/definitions/get-system-profile.tool.js').getSystemProfileTool;
let violations: typeof import('../../src/mcp-server/tools/definitions/get-violations.tool.js').getViolationsTool;
let enforcement: typeof import('../../src/mcp-server/tools/definitions/get-enforcement-actions.tool.js').getEnforcementActionsTool;
let contaminants: typeof import('../../src/mcp-server/tools/definitions/search-contaminants.tool.js').searchContaminantsTool;
let http: ReturnType<typeof network>;
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-10-25T00:00:00Z'));
  [reference, search, profile, violations, enforcement, contaminants] = await Promise.all([
    import('../../src/mcp-server/tools/definitions/list-reference.tool.js').then(
      (m) => m.listReferenceTool,
    ),
    import('../../src/mcp-server/tools/definitions/search-water-systems.tool.js').then(
      (m) => m.searchWaterSystemsTool,
    ),
    import('../../src/mcp-server/tools/definitions/get-system-profile.tool.js').then(
      (m) => m.getSystemProfileTool,
    ),
    import('../../src/mcp-server/tools/definitions/get-violations.tool.js').then(
      (m) => m.getViolationsTool,
    ),
    import('../../src/mcp-server/tools/definitions/get-enforcement-actions.tool.js').then(
      (m) => m.getEnforcementActionsTool,
    ),
    import('../../src/mcp-server/tools/definitions/search-contaminants.tool.js').then(
      (m) => m.searchContaminantsTool,
    ),
  ]);
  http = network([]);
});
afterEach(() => {
  http.verify();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
function data(result: Awaited<ReturnType<typeof runToolContract>>) {
  expect(result.isError).not.toBe(true);
  expectParity(result);
  return result.structuredContent as Record<string, unknown>;
}
function error(result: Awaited<ReturnType<typeof runToolContract>>, reason: string) {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({ error: { data: { reason } } });
  expect(JSON.stringify(result.content)).toContain(reason);
  expect(JSON.stringify(result)).not.toContain('CONTACT-CANARY');
}
const waterPath = /^\/dmapservice\/sdwis\.water_system\//;
const violationPath = /^\/dmapservice\/sdwis\.violation\//;
const dictionaryPath = /^\/dmapservice\/sdwis\.ref_code_value\//;
const hangResponse = (signal: AbortSignal) =>
  new Promise<Response>((_resolve, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
  );

describe('SDWIS source tool wiring', () => {
  it('keeps explicit discovery PWSID and default active inventory predicates together', async () => {
    http = network([
      {
        path: /water_system\/pwsid\/equals\/WA1234567\/and\/pws_activity_code\/equals\/A\//,
        rows: [{ pwsid: 'WA1234567', pws_activity_code: 'A' }],
      },
    ]);
    expect(data(await paced(runToolContract(search, { pwsid: 'wa1234567' })))).toMatchObject({
      items: [{ pwsid: 'WA1234567' }],
      source_complete: true,
    });
  });

  it('discovers distinct reported buyers across inventory batches and continuations', async () => {
    const ids = Array.from({ length: 51 }, (_, i) => `WA${String(i).padStart(7, '0')}`);
    const facilities = ids.map((pwsid) => ({
      pwsid,
      facility_id: '1',
      seller_pwsid: 'WA5377050',
      facility_activity_code: 'I',
    }));
    http = network([
      {
        path: /water_system_facility\/seller_pwsid\/equals\/WA5377050\/sort\/pwsid:asc,facility_id:asc\/1:1000\/json$/,
        rows: [facilities[0], { ...facilities[0], facility_id: '2' }, ...facilities.slice(1)],
      },
      {
        path: `/dmapservice/sdwis.water_system/pwsid/in/${ids.slice(0, 50).join('%2C')}/sort/pwsid/1:1000/json`,
        rows: ids.slice(0, 50).map((pwsid) => ({ pwsid })),
      },
      {
        path: '/dmapservice/sdwis.water_system/pwsid/in/WA0000050/sort/pwsid/1:1000/json',
        rows: [{ pwsid: 'WA0000050' }],
      },
    ]);
    const input = { seller_pwsid: ' wa5377050 ', activity: 'all', limit: 50 } as const;
    const first = data(await paced(runToolContract(search, input)));
    expect(first).toMatchObject({
      items: ids.slice(0, 50).map((pwsid) => expect.objectContaining({ pwsid })),
      has_more: true,
      source_complete: false,
      effective_filters: { seller_pwsid: 'WA5377050' },
    });
    expect(first.notices).toContain('Reported purchase connections include inactive facilities.');
    const cursor = String(first.next_cursor);
    error(
      await runToolContract(search, { ...input, seller_pwsid: 'WA5377051', cursor }),
      'cursor_invalid',
    );
    const second = data(await paced(runToolContract(search, { ...input, cursor })));
    expect(second).toMatchObject({
      items: [expect.objectContaining({ pwsid: 'WA0000050' })],
      has_more: false,
      source_complete: false,
    });
    expect(second).not.toHaveProperty('next_cursor');
  });

  it('rejects a malformed seller ID and intersects reported buyer, county and system activity', async () => {
    const invalid = await runToolContract(search, { seller_pwsid: 'bad/id' });
    error(invalid, 'invalid_selector');
    expect(JSON.stringify(invalid.content)).toContain('Recovery:');
    expect(http.calls).toEqual([]);
    http = network([
      {
        path: /water_system_facility\/seller_pwsid\/equals\/WA5377050\//,
        rows: [
          { pwsid: 'WA1234567', facility_id: '1', seller_pwsid: 'WA5377050' },
          { pwsid: 'WA1234568', facility_id: '1', seller_pwsid: 'WA5377050' },
        ],
      },
      {
        path: /geographic_area\/county_served\/equals\/KING\//,
        rows: [
          { pwsid: 'WA1234567', county_served: 'King' },
          { pwsid: 'WA1234569', county_served: 'King' },
        ],
      },
      {
        path: '/dmapservice/sdwis.water_system/pwsid/in/WA1234567/and/state_code/equals/WA/and/pws_activity_code/equals/A/sort/pwsid/1:1000/json',
        rows: [{ pwsid: 'WA1234567', state_code: 'WA', pws_activity_code: 'A' }],
      },
      { path: /water_system_facility\/seller_pwsid\/equals\/ZZZZZZZZZ\//, rows: [] },
    ]);
    const result = data(
      await paced(
        runToolContract(search, {
          seller_pwsid: 'WA5377050',
          state: 'WA',
          county: 'King',
        }),
      ),
    );
    expect(result).toMatchObject({ items: [{ pwsid: 'WA1234567' }], source_complete: true });
    const empty = data(await paced(runToolContract(search, { seller_pwsid: 'ZZZZZZZZZ' })));
    expect(empty).toMatchObject({ items: [], has_more: false, source_complete: true });
    expect(empty).not.toHaveProperty('next_cursor');
  });

  it('continues a capped seller scan at the next facility offset', async () => {
    const result = { pwsid: 'WA1234567', seller_pwsid: 'WA5377050' };
    const prefix =
      '/dmapservice/sdwis.water_system_facility/seller_pwsid/equals/WA5377050/sort/pwsid:asc,facility_id:asc';
    http = network([
      {
        path: `${prefix}/1:1000/json`,
        rows: Array.from({ length: 1000 }, (_, i) => ({
          ...result,
          facility_id: String(i).padStart(4, '0'),
        })),
      },
      {
        path: `${prefix}/1001:2000/json`,
        response: (signal) =>
          new Promise<Response>((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          ),
      },
      { path: `${prefix}/1001:2000/json`, rows: [] },
      {
        path: '/dmapservice/sdwis.water_system/pwsid/in/WA1234567/sort/pwsid/1:1000/json',
        rows: [{ pwsid: 'WA1234567' }],
      },
    ]);
    const input = { seller_pwsid: 'WA5377050', activity: 'all' } as const;
    const first = data(await paced(runToolContract(search, input)));
    expect(first).toMatchObject({ phase: 'membership', items: [], has_more: true });
    expect(first).not.toHaveProperty('selection_partition');
    const final = data(
      await paced(runToolContract(search, { ...input, cursor: String(first.next_cursor) })),
    );
    expect(final).toMatchObject({
      items: [{ pwsid: 'WA1234567' }],
      source_complete: true,
      has_more: false,
    });
  });

  it('checkpoints county confirmation at 200 IDs and only caches the completed scope', async () => {
    const ids = Array.from({ length: 201 }, (_, i) => `WA${String(i).padStart(7, '0')}`);
    const firstId = 'WA0000000';
    const lastId = 'WA0000200';
    const geography = {
      path: /geographic_area\/county_served\/equals\/KING\//,
      rows: ids.map((pwsid) => ({ pwsid, county_served: 'King' })).reverse(),
    };
    const firstConfirm = {
      path: `/dmapservice/sdwis.water_system/pwsid/in/${ids.slice(0, 200).join('%2C')}/and/state_code/equals/WA/sort/pwsid/1:1000/json`,
      rows: [{ pwsid: firstId, state_code: 'WA' }],
    };
    const lastConfirm = {
      path: '/dmapservice/sdwis.water_system/pwsid/in/WA0000200/and/state_code/equals/WA/sort/pwsid/1:1000/json',
      rows: [{ pwsid: lastId, state_code: 'WA' }],
    };
    const facts = {
      path: '/dmapservice/sdwis.violation/pwsid/in/WA0000000%2CWA0000200/sort/pwsid:asc,violation_id:asc/1:1000/json',
      rows: [
        { pwsid: firstId, violation_id: 'first' },
        { pwsid: lastId, violation_id: 'last' },
      ],
    };
    http = network([
      geography,
      firstConfirm,
      {
        path: lastConfirm.path,
        response: (signal) =>
          new Promise<Response>((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          ),
      },
      geography,
      firstConfirm,
      lastConfirm,
      facts,
      lastConfirm,
      facts,
      facts,
    ]);
    const input = { state: 'WA', county: 'King' };
    const checkpoint = data(await paced(runToolContract(violations, input)));
    expect(checkpoint).toMatchObject({ phase: 'membership', items: [], has_more: true });
    const cold = data(await paced(runToolContract(violations, input)));
    expect(cold).toMatchObject({ items: facts.rows, source_complete: true });
    const resumed = data(
      await paced(
        runToolContract(violations, { ...input, cursor: String(checkpoint.next_cursor) }),
      ),
    );
    const hit = data(await paced(runToolContract(violations, { ...input, county: 'King County' })));
    expect(hit).toMatchObject({ items: facts.rows, source_complete: true });
    expect(hit.notices).toEqual(
      expect.arrayContaining([expect.stringContaining('Reused reported')]),
    );
    expect(resumed.items).toEqual(hit.items);
    expect(resumed.selection_partition).not.toEqual(hit.selection_partition);
  });

  it('keeps restricted memberships out of the shared cache and evicts its oldest completed scope', async () => {
    const county = (i: number) => ({
      path: new RegExp(`sdwis\\.geographic_area/county_served/equals/TEST${i}/`),
      rows: [],
    });
    http = network([county(0), ...Array.from({ length: 33 }, (_, i) => county(i)), county(0)]);
    const base = { state: 'WA', county: 'test0' };
    expect(
      data(await paced(runToolContract(violations, { ...base, pwsid: 'WA1234567' }))),
    ).toMatchObject({ items: [], source_complete: true });
    for (let i = 0; i < 33; i++)
      expect(
        data(await paced(runToolContract(violations, { state: 'WA', county: `test${i}` }))),
      ).toMatchObject({ items: [], source_complete: true });
    const hit = data(await paced(runToolContract(violations, { ...base, county: 'test1' })));
    expect(hit.notices).toEqual(
      expect.arrayContaining([expect.stringContaining('Reused reported')]),
    );
    const evicted = data(await paced(runToolContract(violations, base)));
    expect(evicted.notices).not.toEqual(
      expect.arrayContaining([expect.stringContaining('Reused reported')]),
    );
  });

  it('reuses full state membership across distinct fact selections until acquisition expires', async () => {
    const inventory = {
      path: /water_system\/state_code\/equals\/WA\//,
      rows: [{ pwsid: 'WA1234567', state_code: 'WA' }],
    };
    const facts = (indicator: string) => ({
      path: `/dmapservice/sdwis.violation/pwsid/in/WA1234567/and/is_health_based_ind/equals/${indicator}/sort/pwsid:asc,violation_id:asc/1:1000/json`,
      rows: [],
    });
    http = network([inventory, facts('Y'), facts('N'), inventory, facts('N')]);
    const cold = data(
      await paced(runToolContract(violations, { state: 'WA', health_based: true })),
    );
    const hit = data(
      await paced(runToolContract(violations, { state: 'Washington', health_based: false })),
    );
    expect(hit).toMatchObject({
      items: [],
      source_complete: true,
      effective_filters: { state: 'WA' },
    });
    expect(hit.notices).toContain(
      'Reused reported geographic membership retrieved at 2026-10-25T00:00:00.000Z.',
    );
    expect(hit.selection_partition).not.toEqual(cold.selection_partition);
    expect(hit.provenance).toMatchObject({ url: expect.stringContaining('sdwis.violation') });
    vi.setSystemTime(new Date('2026-10-25T01:00:00Z'));
    const expired = data(
      await paced(runToolContract(violations, { state: 'WA', health_based: false })),
    );
    expect(expired.notices).not.toEqual(
      expect.arrayContaining([expect.stringContaining('Reused')]),
    );
  });
  it('rejects exactly ASCII controls while preserving C1 and Unicode literal selectors', async () => {
    const { normalizeSelectors } = await import('../../src/domain/source-inputs.js');
    for (let code = 0; code <= 159; code++) {
      const name_contains = `A${String.fromCharCode(code)}B`;
      if (code < 32 || code === 127)
        expect(() => normalizeSelectors({ name_contains })).toThrow(
          expect.objectContaining({ data: { reason: 'invalid_selector' } }),
        );
      else expect(normalizeSelectors({ name_contains }).name_contains).toBe(name_contains);
    }
    for (const name_contains of ['漢字🌊', 'A\u2028B', 'A\u2029B'])
      expect(normalizeSelectors({ name_contains }).name_contains).toBe(name_contains);
    const measurements = [5000, 20000, 80000, 320000].map((length) => {
      const values = [
        `${'A'.repeat(length)}\n`,
        '\r\n'.repeat(length / 2),
        '/#%('.repeat(length / 4),
        'A'.repeat(length),
      ];
      const check = () => {
        for (const name_contains of values) {
          try {
            normalizeSelectors({ name_contains });
          } catch (error) {
            expect(error).toMatchObject({ data: { reason: 'invalid_selector' } });
          }
        }
      };
      check();
      const start = process.threadCpuUsage();
      for (let repeat = 0; repeat < 5; repeat++) check();
      const cpu = process.threadCpuUsage(start);
      const used = cpu.user + cpu.system;
      expect(used).toBeLessThan(500000);
      return used;
    });
    expect(measurements[3]! / Math.max(measurements[0]!, 1)).toBeLessThan(256);
  });
  it('preserves treatment facility IDs as opaque strings without inventing a facility profile', async () => {
    http = network([
      { path: waterPath, rows: [{ pwsid: 'WA1234567' }] },
      {
        path: /sdwis\.treatment\//,
        rows: [{ pwsid: 'WA1234567', facility_id: '0007', treatment_id: 'T', comments_text: null }],
      },
    ]);
    const result = data(
      await paced(runToolContract(profile, { pwsid: 'WA1234567', section: 'treatment' })),
    );
    expect(result).toMatchObject({
      found: true,
      items: [{ facility_id: '0007', treatment_id: 'T', comments_text: null }],
    });
    expect(result.items).not.toMatchObject([{ facility_name: expect.anything() }]);
  });

  it('resolves an exact facility profile with its type label and retained source fields', async () => {
    http = network([
      { path: waterPath, rows: [{ pwsid: 'WA1234567' }] },
      {
        path: /sdwis\.water_system_facility\/pwsid\/in\/WA1234567\/and\/facility_id\/equals\/0007\/sort\/pwsid:asc,facility_id:asc\/1:1000\/json$/,
        rows: [
          {
            pwsid: 'WA1234567',
            facility_id: '0007',
            facility_name: 'Cedar',
            facility_type_code: 'TP',
            facility_activity_code: 'A',
            facility_deactivation_date: '2025-02-01 12:34:56',
            seller_pwsid: null,
            contact_name: 'CONTACT-CANARY',
          },
        ],
      },
      {
        path: /value_type\/equals\/FACILITY_TYPE_CODE\/sort\//,
        rows: [
          {
            value_type: 'FACILITY_TYPE_CODE',
            value_code: 'TP',
            value_description: 'Treatment Plant',
          },
        ],
      },
    ]);
    const result = data(
      await paced(
        runToolContract(profile, {
          pwsid: 'wa1234567',
          section: 'facilities',
          facility_id: ' 0007 ',
        }),
      ),
    );
    expect(result).toMatchObject({
      found: true,
      source_complete: true,
      items: [
        {
          facility_id: '0007',
          facility_name: 'Cedar',
          facility_type_label: 'Treatment Plant',
          facility_deactivation_date: '2025-02-01',
          facility_deactivation_date_raw: '2025-02-01 12:34:56',
          seller_pwsid: null,
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('CONTACT-CANARY');
  });

  it('filters punctuation-bearing facility IDs exactly and treats blank IDs as unset', async () => {
    http = network([
      { path: waterPath, rows: [{ pwsid: 'WA1234567' }] },
      {
        path: /water_system_facility\/pwsid\/in\/WA1234567\/and\/facility_id\/beginsWith\/ID\//,
        rows: [
          { pwsid: 'WA1234567', facility_id: 'ID-7' },
          { pwsid: 'WA1234567', facility_id: 'ID/7' },
        ],
      },
      { path: waterPath, rows: [{ pwsid: 'WA1234567' }] },
      {
        path: /water_system_facility\/pwsid\/in\/WA1234567\/sort\//,
        rows: [{ pwsid: 'WA1234567', facility_id: 'ID/7', facility_type_code: 'UNKNOWN' }],
      },
      { path: /value_type\/equals\/FACILITY_TYPE_CODE\//, rows: [] },
    ]);
    expect(
      data(
        await paced(
          runToolContract(profile, {
            pwsid: 'WA1234567',
            section: 'facilities',
            facility_id: ' ID/7 ',
          }),
        ),
      ),
    ).toMatchObject({
      items: [{ facility_id: 'ID/7', facility_type_label: null }],
      found: true,
      source_complete: true,
    });
    expect(
      data(
        await paced(
          runToolContract(profile, {
            pwsid: 'WA1234567',
            section: 'facilities',
            facility_id: ' \t\n ',
          }),
        ),
      ),
    ).toMatchObject({ items: [{ facility_id: 'ID/7', facility_type_label: null }], found: true });
  });

  it('pages facility identities across source and pending boundaries without duplicates', async () => {
    const rows = Array.from({ length: 1001 }, (_, i) => ({
      pwsid: 'WA1234567',
      facility_id: `F${String(i).padStart(4, '0')}`,
      facility_type_code: i % 2 ? 'UNKNOWN' : 'TP',
    }));
    http = network([
      { path: waterPath, rows: [{ pwsid: 'WA1234567' }] },
      { path: /water_system_facility\/.*\/1:1000\/json$/, rows: rows.slice(0, 1000) },
      {
        path: /value_type\/equals\/FACILITY_TYPE_CODE\//,
        rows: [
          {
            value_type: 'FACILITY_TYPE_CODE',
            value_code: 'TP',
            value_description: 'Treatment Plant',
          },
        ],
      },
      { path: waterPath, rows: [{ pwsid: 'WA1234567' }] },
      { path: /water_system_facility\/.*\/1001:2000\/json$/, rows: rows.slice(1000) },
      { path: waterPath, rows: [{ pwsid: 'WA1234567' }] },
    ]);
    const input = { pwsid: 'WA1234567', section: 'facilities', limit: 500 } as const;
    const first = data(await paced(runToolContract(profile, input)));
    const second = data(
      await paced(runToolContract(profile, { ...input, cursor: String(first.next_cursor) })),
    );
    const last = data(
      await paced(runToolContract(profile, { ...input, cursor: String(second.next_cursor) })),
    );
    const collected = [
      ...(first.items as unknown[]),
      ...(second.items as unknown[]),
      ...(last.items as unknown[]),
    ];
    expect(collected).toEqual(
      rows.map((row, i) => ({ ...row, facility_type_label: i % 2 ? null : 'Treatment Plant' })),
    );
    expect([first.returned, second.returned, last.returned]).toEqual([500, 500, 1]);
    expect(last).toMatchObject({
      found: true,
      has_more: false,
      source_complete: false,
      selection_partition: { partition: 2, final_partition: 2 },
    });
  });

  it('rejects a repeated facility identity at a source boundary even when its description changes', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      pwsid: 'WA1234567',
      facility_id: `F${String(i).padStart(4, '0')}`,
    }));
    http = network([
      { path: waterPath, rows: [{ pwsid: 'WA1234567' }] },
      { path: /water_system_facility\/.*\/1:1000\/json$/, rows },
      { path: waterPath, rows: [{ pwsid: 'WA1234567' }] },
      {
        path: /water_system_facility\/.*\/1001:2000\/json$/,
        rows: [{ pwsid: 'WA1234567', facility_id: 'F0999', facility_name: 'Changed source text' }],
      },
    ]);
    const input = { pwsid: 'WA1234567', section: 'facilities', limit: 500 } as const;
    const first = data(await paced(runToolContract(profile, input)));
    const result = await paced(
      runToolContract(profile, { ...input, cursor: String(first.next_cursor) }),
    );
    error(result, 'upstream_paging_changed');
    expect(JSON.stringify(result.content)).toContain('Recovery:');
  });

  it('rejects facility selectors on other sections before HTTP and preserves empty-child found semantics', async () => {
    for (const section of ['summary', 'geography', 'service_areas', 'treatment'] as const) {
      const result = await runToolContract(profile, {
        pwsid: 'WA1234567',
        section,
        facility_id: '0007',
      });
      error(result, 'invalid_selector');
      expect(JSON.stringify(result.content)).toContain('section facilities');
    }
    expect(http.calls).toEqual([]);
    http = network([
      { path: waterPath, rows: [{ pwsid: 'WA1234567' }] },
      { path: /water_system_facility\//, rows: [] },
    ]);
    expect(
      data(
        await paced(
          runToolContract(profile, {
            pwsid: 'WA1234567',
            section: 'facilities',
            facility_id: 'missing',
          }),
        ),
      ),
    ).toMatchObject({ found: true, items: [], source_complete: true });
    http.verify();
    http = network([
      { path: waterPath, rows: [] },
      { path: /water_system_facility\//, rows: [] },
    ]);
    expect(
      data(await paced(runToolContract(profile, { pwsid: 'ZZ0000000', section: 'facilities' }))),
    ).toMatchObject({ found: false, items: [], source_complete: true });
  });

  it.each([true, false])(
    'uses school_or_daycare %s as a sole narrowing selector and preserves indicators',
    async (flag) => {
      const indicator = flag ? 'Y' : 'N';
      http = network([
        {
          path: new RegExp(
            `/is_school_or_daycare_ind/equals/${indicator}/and/pws_activity_code/equals/A/`,
          ),
          rows: [
            {
              pwsid: 'WA1234567',
              pws_activity_code: 'A',
              is_school_or_daycare_ind: indicator,
              is_wholesaler_ind: null,
            },
          ],
        },
      ]);
      expect(data(await paced(runToolContract(search, { school_or_daycare: flag })))).toMatchObject(
        {
          returned: 1,
          effective_filters: { school_or_daycare: flag },
          items: [{ is_school_or_daycare_ind: indicator, is_wholesaler_ind: null }],
        },
      );
    },
  );

  it.each([null, undefined, '', 'U'])(
    'preserves sparse indicator %j in discovery and summary without treating it as false',
    async (indicator) => {
      const system = {
        pwsid: 'WA1234567',
        pws_activity_code: 'A',
        ...(indicator === undefined
          ? {}
          : { is_school_or_daycare_ind: indicator, is_wholesaler_ind: indicator }),
      };
      http = network([
        { path: waterPath, rows: [system] },
        { path: waterPath, rows: [system] },
      ]);
      const discovered = data(await paced(runToolContract(search, { pwsid: 'WA1234567' })));
      const summary = data(await paced(runToolContract(profile, { pwsid: 'WA1234567' })));
      expect(discovered.items).toEqual([system]);
      expect(summary.system).toEqual(system);
    },
  );

  it('includes inactive school systems only when all activity is requested and continues exactly', async () => {
    http = network([
      {
        path: /water_system\/is_school_or_daycare_ind\/equals\/Y\/sort\//,
        rows: [
          {
            pwsid: 'WA1234567',
            pws_activity_code: 'A',
            is_school_or_daycare_ind: 'Y',
            is_wholesaler_ind: 'N',
          },
          {
            pwsid: 'WA1234568',
            pws_activity_code: 'I',
            is_school_or_daycare_ind: 'Y',
            is_wholesaler_ind: 'Y',
          },
        ],
      },
    ]);
    const input = { school_or_daycare: true, activity: 'all', limit: 1 } as const;
    const first = data(await paced(runToolContract(search, input)));
    const last = data(
      await paced(runToolContract(search, { ...input, cursor: String(first.next_cursor) })),
    );
    expect(first).toMatchObject({
      items: [{ pwsid: 'WA1234567', is_school_or_daycare_ind: 'Y', is_wholesaler_ind: 'N' }],
      source_complete: false,
    });
    expect(last).toMatchObject({
      items: [
        {
          pwsid: 'WA1234568',
          pws_activity_code: 'I',
          is_school_or_daycare_ind: 'Y',
          is_wholesaler_ind: 'Y',
        },
      ],
      has_more: false,
      source_complete: false,
    });
    expect(http.calls).toHaveLength(1);
  });

  it('fails ignored school filters instead of turning unknown source flags into a false match', async () => {
    http = network([
      {
        path: /is_school_or_daycare_ind\/equals\/N\//,
        rows: [{ pwsid: 'WA1234567', pws_activity_code: 'A', is_school_or_daycare_ind: null }],
      },
    ]);
    const result = await paced(runToolContract(search, { school_or_daycare: false }));
    error(result, 'upstream_contract_changed');
    expect(JSON.stringify(result.content)).toContain('Recovery:');
  });

  it('selects jurisdiction actions through legal-state membership with exact action and date predicates', async () => {
    http = network([
      {
        path: /water_system\/state_code\/equals\/WA\//,
        rows: [{ pwsid: 'WA1234567', state_code: 'WA' }],
      },
      {
        path: /enforcement_action\/pwsid\/in\/WA1234567\/and\/enforcement_action_type_code\/equals\/SFJ\/and\/originator_code\/equals\/S\//,
        rows: [
          {
            pwsid: 'WA1234567',
            enforcement_id: 'before',
            enforcement_action_type_code: 'SFJ',
            originator_code: 'S',
            enforcement_date: '2024-12-31',
          },
          {
            pwsid: 'WA1234567',
            enforcement_id: 'start',
            enforcement_action_type_code: 'SFJ',
            originator_code: 'S',
            enforcement_date: '2025-01-01',
          },
          {
            pwsid: 'WA1234567',
            enforcement_id: 'end',
            enforcement_action_type_code: 'SFJ',
            originator_code: 'S',
            enforcement_date: '2025-12-31',
          },
          {
            pwsid: 'WA1234567',
            enforcement_id: 'after',
            enforcement_action_type_code: 'SFJ',
            originator_code: 'S',
            enforcement_date: '2026-01-01',
          },
        ],
      },
      { path: /value_type\/equals\/ENFORCEMENT_ACTION_TYPE_CODE\//, rows: [] },
      { path: /value_type\/equals\/ORIGINATOR_CODE\//, rows: [] },
    ]);
    const result = data(
      await paced(
        runToolContract(enforcement, {
          state: 'Washington',
          action_type: 'sfj',
          originator: 's',
          date_from: '2025-01-01',
          date_to: '2025-12-31',
        }),
      ),
    );
    expect(result).toMatchObject({
      items: [{ enforcement_id: 'start' }, { enforcement_id: 'end' }],
      effective_filters: { state: 'WA', state_basis: 'reported_legal_entity' },
      source_complete: true,
    });
  });

  it('rejects enforcement scopes missing their required identifiers before HTTP', async () => {
    for (const input of [
      {},
      { state: 'WA', section: 'associations' },
      { state: 'WA', violation_id: 'V' },
      { county: 'King' },
    ] as const) {
      const result = await runToolContract(enforcement, input);
      error(result, 'invalid_selector');
      expect(JSON.stringify(result.content)).toContain('Recovery:');
    }
    expect(http.calls).toEqual([]);
  });

  it.each(['actions', 'associations'] as const)(
    'intersects PWSID, state and punctuated county in section %s',
    async (section) => {
      http = network([
        {
          path: /geographic_area\/county_served\/beginsWith\/ST\//,
          rows: [
            { pwsid: 'OR1234567', county_served: 'St. Clair' },
            { pwsid: 'WA1234567', county_served: 'St. Clair' },
          ],
        },
        {
          path: /water_system\/pwsid\/in\/WA1234567\/and\/state_code\/equals\/WA\//,
          rows: [{ pwsid: 'WA1234567', state_code: 'WA' }],
        },
        ...(section === 'actions'
          ? [
              {
                path: /enforcement_action\/pwsid\/in\/WA1234567\/and\/enforcement_action_type_code\/beginsWith\/SO\//,
                rows: [
                  {
                    pwsid: 'WA1234567',
                    enforcement_id: 'wanted',
                    enforcement_action_type_code: 'SO+',
                  },
                  {
                    pwsid: 'WA1234567',
                    enforcement_id: 'broad',
                    enforcement_action_type_code: 'SOX',
                  },
                ],
              },
              {
                path: /value_type\/equals\/ENFORCEMENT_ACTION_TYPE_CODE\//,
                rows: [
                  {
                    value_type: 'ENFORCEMENT_ACTION_TYPE_CODE',
                    value_code: 'SO+',
                    value_description: 'Source action',
                  },
                ],
              },
            ]
          : [
              {
                path: /violation_enf_assoc\/pwsid\/in\/WA1234567\/and\/violation_id\/equals\/V\//,
                rows: [{ pwsid: 'WA1234567', violation_id: 'V', enforcement_id: 'wanted' }],
              },
            ]),
      ]);
      const result = data(
        await paced(
          runToolContract(enforcement, {
            pwsid: 'wa1234567',
            state: 'WA',
            county: 'St. Clair County',
            section,
            ...(section === 'actions' ? { action_type: 'SO+' } : { violation_id: 'V' }),
          }),
        ),
      );
      expect(result).toMatchObject({
        items: [{ pwsid: 'WA1234567', enforcement_id: 'wanted' }],
        returned: 1,
        has_more: false,
        source_complete: true,
        effective_filters: { pwsid: 'WA1234567', state: 'WA', county: 'ST. CLAIR' },
      });
    },
  );

  it.each(['actions', 'associations'] as const)(
    'returns empty section %s for unknown IDs or an excluded geographic intersection',
    async (section) => {
      for (const pwsid of ['ZZ0000000', 'OR1234567']) {
        http.verify();
        http = network([
          { path: /water_system\/pwsid\/equals\/.+\/and\/state_code\/equals\/WA\//, rows: [] },
        ]);
        expect(
          data(await paced(runToolContract(enforcement, { pwsid, state: 'WA', section }))),
        ).toMatchObject({ items: [], returned: 0, has_more: false, source_complete: true });
        expect(http.calls).toHaveLength(1);
      }
    },
  );

  it('keeps violation association joins exact after safe-prefix pushdown', async () => {
    http = network([
      { path: waterPath, rows: [{ pwsid: 'WA1234567', state_code: 'WA' }] },
      {
        path: /violation_enf_assoc\/pwsid\/equals\/WA1234567\/and\/violation_id\/beginsWith\/V\//,
        rows: [
          { pwsid: 'WA1234567', violation_id: 'V.1', enforcement_id: 'wanted' },
          { pwsid: 'WA1234567', violation_id: 'V.2', enforcement_id: 'broad' },
        ],
      },
      {
        path: /enforcement_action\/pwsid\/in\/WA1234567\//,
        rows: [
          { pwsid: 'WA1234567', enforcement_id: 'wanted' },
          { pwsid: 'WA1234567', enforcement_id: 'broad' },
        ],
      },
    ]);
    expect(
      data(
        await paced(
          runToolContract(enforcement, { pwsid: 'WA1234567', state: 'WA', violation_id: 'V.1' }),
        ),
      ),
    ).toMatchObject({ items: [{ enforcement_id: 'wanted' }], returned: 1, source_complete: true });
  });

  it('resumes jurisdiction enforcement after a membership checkpoint and replays the immutable result', async () => {
    const inventory = Array.from({ length: 1000 }, (_, i) => ({
      pwsid: `WA${String(i).padStart(7, '0')}`,
      state_code: 'WA',
    }));
    let aborted = false;
    http = network([
      { path: /water_system\/state_code\/equals\/WA\/.*\/1:1000\/json$/, rows: inventory },
      {
        path: /water_system\/state_code\/equals\/WA\/.*\/1001:2000\/json$/,
        response: (signal) =>
          new Promise<Response>((_resolve, reject) =>
            signal.addEventListener(
              'abort',
              () => {
                aborted = true;
                reject(signal.reason);
              },
              { once: true },
            ),
          ),
      },
    ]);
    const input = { state: 'WA', limit: 1 };
    const checkpoint = data(await paced(runToolContract(enforcement, input)));
    expect(checkpoint).toMatchObject({
      phase: 'membership',
      items: [],
      has_more: true,
      source_complete: false,
    });
    expect(aborted).toBe(true);
    http.verify();
    http = network([
      { path: /water_system\/state_code\/equals\/WA\/.*\/1001:2000\/json$/, rows: [] },
      {
        path: /enforcement_action\/pwsid\/in\//,
        rows: [
          { pwsid: 'WA0000000', enforcement_id: 'one' },
          { pwsid: 'WA0000000', enforcement_id: 'two' },
        ],
      },
    ]);
    const next = { ...input, cursor: String(checkpoint.next_cursor) };
    const resumed = data(await paced(runToolContract(enforcement, next)));
    expect(resumed).toMatchObject({
      items: [{ pwsid: 'WA0000000', enforcement_id: 'one' }],
      returned: 1,
      has_more: true,
      source_complete: false,
    });
    expect(data(await paced(runToolContract(enforcement, next)))).toEqual(resumed);
    error(await paced(runToolContract(enforcement, { ...next, state: 'OR' })), 'cursor_invalid');
    expect(http.calls).toHaveLength(2);
  });

  it.each(['violations', 'contaminants', 'enforcement'] as const)(
    'keeps staged %s work in membership and begins partition zero only after resolution',
    async (name) => {
      const { setStageProducer } = await import(
        '../../src/services/sdwis/drinking-water-service.js'
      );
      const stage = vi.fn<Parameters<typeof setStageProducer>[0]>(async (partition) => ({
        canvas_id: 'test',
        table_name: 'partition',
        row_count: partition.rows.length,
        source_complete: partition.output.source_complete,
        expires_at: '2026-10-25T01:00:00Z',
        pointer: 'Inspect partition.',
      }));
      setStageProducer(stage);
      const definition =
        name === 'enforcement' ? enforcement : name === 'contaminants' ? contaminants : violations;
      const input = {
        state: 'WA',
        county: 'KING',
        stage: true,
        ...(name === 'contaminants' ? { dataset: 'violations' as const } : {}),
      };
      http = network([
        {
          path: /geographic_area\/county_served\/equals\/KING\//,
          rows: [{ pwsid: 'WA1234567', county_served: 'KING' }],
        },
        {
          path: /water_system\/pwsid\/in\/WA1234567\/and\/state_code\/equals\/WA\//,
          response: (signal) =>
            new Promise<Response>((_resolve, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
            ),
        },
      ]);
      const result = data(await paced(runToolContract(definition, input)));
      expect(result).toMatchObject({
        phase: 'membership',
        items: [],
        has_more: true,
        source_complete: false,
      });
      expect(result.selection_partition).toBeUndefined();
      expect(result.dataset).toBeUndefined();
      expect(stage).not.toHaveBeenCalled();
      expect(JSON.stringify(result.notices)).not.toContain('No matching records');
      http.verify();
      http = network([
        {
          path: /water_system\/pwsid\/in\/WA1234567\/and\/state_code\/equals\/WA\//,
          rows: [{ pwsid: 'WA1234567', state_code: 'WA' }],
        },
        {
          path: name === 'enforcement' ? /sdwis\.enforcement_action\// : violationPath,
          rows: [
            {
              pwsid: 'WA1234567',
              ...(name === 'enforcement' ? { enforcement_id: 'one' } : { violation_id: 'one' }),
            },
          ],
        },
      ]);
      const next = { ...input, cursor: String(result.next_cursor) };
      const resumed = data(await paced(runToolContract(definition, next)));
      expect(resumed).toMatchObject({
        returned: 1,
        has_more: false,
        source_complete: true,
        phase: 'preview',
        dataset: { row_count: 1, source_complete: true },
        selection_partition: { partition: 0, final_partition: 0 },
      });
      expect(stage).toHaveBeenCalledTimes(1);
      expect(data(await paced(runToolContract(definition, next)))).toEqual(resumed);
      expect(stage).toHaveBeenCalledTimes(1);
      http.verify();
      http = network([{ path: waterPath, rows: [] }]);
      const empty = data(
        await paced(
          runToolContract(definition, {
            state: 'OR',
            stage: true,
            ...(name === 'contaminants' ? { dataset: 'violations' as const } : {}),
          }),
        ),
      );
      expect(empty).toMatchObject({
        items: [],
        has_more: false,
        source_complete: true,
        dataset: { row_count: 0, source_complete: true },
        selection_partition: { partition: 0, final_partition: 0 },
      });
      expect(stage).toHaveBeenCalledTimes(2);
      http.verify();
      const caller = new AbortController();
      http = network([
        {
          path: waterPath,
          response: () => {
            caller.abort(new DOMException('cancelled staged membership', 'AbortError'));
            return Response.json([]);
          },
        },
      ]);
      const cancelled = await paced(
        runToolContract(
          definition,
          {
            state: 'CA',
            stage: true,
            ...(name === 'contaminants' ? { dataset: 'violations' as const } : {}),
          },
          { context: { signal: caller.signal } },
        ),
      );
      expect(cancelled).toMatchObject({
        isError: true,
        structuredContent: { error: { code: -32011 } },
      });
      expect(JSON.stringify(cancelled.content)).toContain('cancelled staged membership');
      expect(stage).toHaveBeenCalledTimes(2);
    },
  );
  it.each([true, false])(
    'returns whole 500-row pages and handles 501 with clamping %s',
    async (clamp) => {
      vi.stubEnv('SDWIS_CLAMP_LIMITS', String(clamp));
      vi.resetModules();
      const scopedSearch = (
        await import('../../src/mcp-server/tools/definitions/search-water-systems.tool.js')
      ).searchWaterSystemsTool;
      const rows = Array.from({ length: 501 }, (_, i) => ({
        pwsid: `WA${String(i).padStart(7, '0')}`,
        pws_activity_code: 'A',
        state_code: 'WA',
      }));
      for (const limit of [500, 501]) {
        if (!clamp && limit === 501) {
          error(
            await paced(runToolContract(scopedSearch, { state: 'WA', limit })),
            'invalid_arguments',
          );
          continue;
        }
        http.verify();
        http = network([{ path: waterPath, rows }]);
        const input = { state: 'WA', limit };
        const first = data(await paced(runToolContract(scopedSearch, input)));
        expect(first).toMatchObject({
          items: rows.slice(0, 500),
          returned: 500,
          limit: 500,
          has_more: true,
          source_complete: false,
        });
        expect(
          (first.notices as string[]).filter((notice) => notice.includes('clamped')),
        ).toHaveLength(limit > 500 ? 1 : 0);
        const next = { ...input, cursor: String(first.next_cursor) };
        const last = data(await paced(runToolContract(scopedSearch, next)));
        expect(last).toMatchObject({
          items: rows.slice(500),
          returned: 1,
          has_more: false,
          source_complete: false,
        });
        expect([...(first.items as unknown[]), ...(last.items as unknown[])]).toEqual(rows);
        expect(data(await paced(runToolContract(scopedSearch, next)))).toEqual(last);
        expect(http.calls).toHaveLength(1);
      }
    },
  );

  it.each(['true', 'false'])(
    'wires row limits and strict legacy rejection through each SDWIS tool in clamp mode %s',
    async (mode) => {
      vi.stubEnv('SDWIS_CLAMP_LIMITS', mode);
      vi.resetModules();
      const [s, p, v, e, r] = await Promise.all([
        import('../../src/mcp-server/tools/definitions/search-water-systems.tool.js'),
        import('../../src/mcp-server/tools/definitions/get-system-profile.tool.js'),
        import('../../src/mcp-server/tools/definitions/get-violations.tool.js'),
        import('../../src/mcp-server/tools/definitions/get-enforcement-actions.tool.js'),
        import('../../src/mcp-server/tools/definitions/list-reference.tool.js'),
      ]);
      const cases = [
        [
          s.searchWaterSystemsTool,
          { pwsid: 'WA1234567' },
          { path: waterPath, rows: [{ pwsid: 'WA1234567', pws_activity_code: 'A' }] },
        ],
        [
          p.getSystemProfileTool,
          { pwsid: 'WA1234567' },
          { path: waterPath, rows: [{ pwsid: 'WA1234567' }] },
        ],
        [
          v.getViolationsTool,
          { pwsid: 'WA1234567' },
          { path: violationPath, rows: [{ pwsid: 'WA1234567', violation_id: 'one' }] },
        ],
        [
          e.getEnforcementActionsTool,
          { pwsid: 'WA1234567' },
          {
            path: /sdwis\.enforcement_action\//,
            rows: [{ pwsid: 'WA1234567', enforcement_id: 'one' }],
          },
        ],
        [
          r.listReferenceTool,
          { topic: 'violation_types' },
          { path: dictionaryPath, rows: [{ value_type: 'VIOLATION_CODE', value_code: 'X' }] },
        ],
      ] as const;
      for (const [tool, input, exchange] of cases) {
        expect(tool.errors?.map((contract) => contract.reason)).not.toContain('item_too_large');
        for (const limit of [500, 501]) {
          http.verify();
          if (mode === 'false' && limit === 501) {
            error(await paced(runToolContract(tool, { ...input, limit })), 'invalid_arguments');
            continue;
          }
          http = network([exchange]);
          const result = data(await paced(runToolContract(tool, { ...input, limit })));
          expect(result.limit).toBe(500);
          expect(
            (result.notices as string[]).filter((notice) => notice.includes('clamped')),
          ).toHaveLength(limit === 501 ? 1 : 0);
        }
        for (const legacy of [{ view: 'records' }, { view: 'text' }, { record_cursor: 'obsolete' }])
          error(await paced(runToolContract(tool, { ...input, ...legacy })), 'invalid_arguments');
        for (const limit of [0, -1, 1.5])
          error(await paced(runToolContract(tool, { ...input, limit })), 'invalid_arguments');
      }
    },
  );

  it('resolves a profile clamp once despite its inventory lookup and keeps large summaries whole', async () => {
    const ctx = createMockContext({ errors: profile.errors });
    const notice = vi.spyOn(ctx.log, 'notice');
    http = network([
      {
        path: /water_system\/pwsid\/equals\/WA1234567\/sort\/pwsid\/1:1\/json$/,
        rows: [{ pwsid: 'WA1234567' }],
      },
      { path: /sdwis\.geographic_area\//, rows: [] },
    ]);
    const output = await paced(
      Promise.resolve(
        profile.handler(
          profile.input.parse({ pwsid: 'WA1234567', section: 'geography', limit: 501 }),
          ctx,
        ),
      ),
    );
    expect(output).toMatchObject({ limit: 500, returned: 0, found: true, source_complete: true });
    expect(notice).toHaveBeenCalledTimes(1);
    http.verify();
    const system = { pwsid: 'WA1234567', pws_name: '漢字🌊 **source**'.repeat(6000) };
    http = network([{ path: waterPath, rows: [system] }]);
    expect(data(await paced(runToolContract(profile, { pwsid: 'WA1234567' })))).toMatchObject({
      system,
      items: [],
      returned: 0,
      found: true,
      source_complete: true,
    });
  });

  it('returns the full row-count preview of a larger staged partition and keeps coverage final', async () => {
    const { setStageProducer } = await import('../../src/services/sdwis/drinking-water-service.js');
    const rows = Array.from({ length: 501 }, (_, i) => ({
      pwsid: 'WA1234567',
      violation_id: String(i),
      facility_id: '🌊'.repeat(20),
    }));
    const partitions: unknown[] = [];
    setStageProducer(async (partition) => {
      partitions.push(partition);
      return {
        canvas_id: 'test',
        table_name: 'violations',
        row_count: partition.rows.length,
        source_complete: partition.output.source_complete,
        expires_at: '2026-10-25T01:00:00Z',
        pointer: 'Inspect violations.',
      };
    });
    http = network([{ path: violationPath, rows }]);
    const result = data(
      await paced(
        runToolContract(violations, {
          pwsid: 'WA1234567',
          stage: true,
          stage_max_rows: 501,
          limit: 500,
        }),
      ),
    );
    expect(result).toMatchObject({
      returned: 500,
      has_more: false,
      source_complete: true,
      truncated: true,
      phase: 'preview',
      dataset: { row_count: 501, source_complete: true },
      selection_partition: { partition: 0, final_partition: 0 },
    });
    expect(result.items).toMatchObject(rows.slice(0, 500));
    expect(partitions).toMatchObject([{ rows, output: { returned: 501, source_complete: true } }]);
    expect(result.next_cursor).toBeUndefined();
  });

  it.each([undefined, 100])(
    'returns final long membership provenance and whole rows at limit %s',
    async (limit) => {
      const ids = Array.from({ length: 50 }, (_, i) => `WA${String(i).padStart(7, '0')}`);
      const rows = Array.from({ length: 11 }, (_, i) => ({
        pwsid: ids[0],
        violation_id: String(i),
        facility_id: `![source](https://example.invalid/${'🌊'.repeat(900)})`,
      }));
      const etag = `"${'revision'.repeat(2000)}"`;
      http = network([
        { path: waterPath, rows: ids.map((pwsid) => ({ pwsid, state_code: 'WA' })) },
        {
          path: /sdwis\.violation\/pwsid\/in\//,
          response: () => Response.json(rows, { headers: { etag } }),
        },
      ]);
      const response = await paced(
        runToolContract(violations, { state: 'WA', ...(limit ? { limit } : {}) }),
      );
      expect(
        response.isError,
        JSON.stringify(
          typeof response.structuredContent === 'object' &&
            response.structuredContent !== null &&
            'error' in response.structuredContent
            ? response.structuredContent
            : {},
        ),
      ).not.toBe(true);
      const first = data(response);
      const actualUrl = `https://data.epa.gov${http.calls[1]}`;
      expect(first.provenance).toMatchObject({ url: actualUrl, etag });
      expect(actualUrl.length).toBeGreaterThan(600);
      expect(first).toMatchObject({
        items: rows.slice(0, limit ?? 10),
        returned: Math.min(limit ?? 10, rows.length),
      });
      if (first.has_more) {
        const last = data(
          await paced(
            runToolContract(violations, { state: 'WA', cursor: String(first.next_cursor) }),
          ),
        );
        expect(last).toMatchObject({
          items: rows.slice(10),
          source_complete: false,
          has_more: false,
          provenance: { url: actualUrl },
        });
      } else expect(first.source_complete).toBe(true);
    },
  );

  it.each(['violations', 'contaminant-violations', 'lcr'] as const)(
    'keeps final county provenance through %s wiring',
    async (mode) => {
      const ids = Array.from({ length: 50 }, (_, i) => `WA${String(i).padStart(7, '0')}`);
      const etag = `"${'revision'.repeat(2000)}"`;
      http = network([
        {
          path: /geographic_area\/county_served\/equals\/KING\//,
          rows: ids.map((pwsid) => ({ pwsid, county_served: 'KING' })),
        },
        {
          path: `/dmapservice/sdwis.water_system/pwsid/in/${ids.join('%2C')}/and/state_code/equals/WA/sort/pwsid/1:1000/json`,
          rows: ids.map((pwsid) => ({ pwsid, state_code: 'WA' })),
        },
        ...(mode === 'lcr'
          ? [
              {
                path: /sdwis\.lcr_sample\/pwsid\/in\//,
                rows: [
                  {
                    pwsid: ids[0],
                    sample_id: 'one',
                    sampling_start_date: '2025-01-01',
                    sampling_end_date: '2025-01-31',
                  },
                ],
              },
            ]
          : []),
        {
          path:
            mode === 'lcr'
              ? /sdwis\.lcr_sample_result\/pwsid\/in\//
              : /sdwis\.violation\/pwsid\/in\//,
          response: () =>
            Response.json(
              [
                {
                  pwsid: ids[0],
                  ...(mode === 'lcr'
                    ? { sample_id: 'one', sample_measure: 0 }
                    : { violation_id: 'one' }),
                },
              ],
              { headers: { etag } },
            ),
        },
      ]);
      const input = { state: 'WA', county: 'King County' };
      const result = data(
        await paced(
          runToolContract(mode === 'violations' ? violations : contaminants, {
            ...input,
            ...(mode === 'violations' ? {} : { dataset: mode === 'lcr' ? 'lcr' : 'violations' }),
          }),
        ),
      );
      expect(result).toMatchObject({
        returned: 1,
        has_more: false,
        source_complete: true,
        effective_filters: { state: 'WA', county: 'KING' },
        provenance: { url: `https://data.epa.gov${http.calls.at(-1)}`, etag },
      });
      expect((result.provenance as { url: string }).url.length).toBeGreaterThan(600);
      if (mode === 'lcr')
        expect(result.items).toMatchObject([
          { sample_id: 'one', sample_measure: 0, period_joined: true },
        ]);
    },
  );
  it('preserves exact row order and conservative completeness for a small pending-page slice', async () => {
    const rows = [0, 1, 2].map((i) => ({
      pwsid: `WA000000${i}`,
      state_code: 'WA',
      pws_activity_code: 'A',
    }));
    http = network([{ path: waterPath, rows }]);
    const input = { state: 'WA', limit: 2 };
    const first = data(await paced(runToolContract(search, input)));
    const last = data(
      await paced(runToolContract(search, { ...input, cursor: String(first.next_cursor) })),
    );
    expect(first).toMatchObject({
      items: rows.slice(0, 2),
      returned: 2,
      has_more: true,
      source_complete: false,
    });
    expect(last).toMatchObject({
      items: rows.slice(2),
      returned: 1,
      has_more: false,
      source_complete: false,
    });
    expect(http.calls).toHaveLength(1);
  });
  it.each(['EF/', 'SF%', 'SO+', 'UNKNOWN_CODE'])(
    'retrieves and labels literal action code %s',
    async (code) => {
      const prefix = code === 'UNKNOWN_CODE' ? 'UNKNOWN_CODE' : code.slice(0, 2);
      http = network([
        {
          path: new RegExp(
            `/enforcement_action_type_code/${code === 'UNKNOWN_CODE' ? 'equals' : 'beginsWith'}/${prefix}/`,
          ),
          rows: [
            {
              pwsid: 'WA1234567',
              enforcement_id: 'other',
              enforcement_action_type_code: code === 'UNKNOWN_CODE' ? code : `${prefix}X`,
            },
            { pwsid: 'WA1234567', enforcement_id: 'wanted', enforcement_action_type_code: code },
          ],
        },
        {
          path: /\/value_type\/equals\/ENFORCEMENT_ACTION_TYPE_CODE\/sort\/value_type:asc,value_code:asc\/1:1000\/json$/,
          rows: [
            {
              value_type: 'ENFORCEMENT_ACTION_TYPE_CODE',
              value_code: code,
              value_description: 'Literal action',
            },
          ],
        },
      ]);
      const result = data(
        await paced(
          runToolContract(enforcement, { pwsid: 'WA1234567', action_type: code.toLowerCase() }),
        ),
      );
      expect(result.items).toEqual(
        (code === 'UNKNOWN_CODE' ? ['other', 'wanted'] : ['wanted']).map((enforcement_id) => ({
          pwsid: 'WA1234567',
          enforcement_id,
          enforcement_action_type_code: code,
          enforcement_action_type_label: 'Literal action',
          originator_label: null,
        })),
      );
      expect(result).toMatchObject({
        effective_filters: { action_type: code },
        has_more: false,
        source_complete: true,
      });
    },
  );

  it('labels punctuated source codes without an action selector and caches the complete dictionary', async () => {
    const actions = ['EF/', 'SF%', 'SO+', 'MISSING'];
    const rows = actions.map((code, i) => ({
      pwsid: 'WA1234567',
      enforcement_id: String(i),
      enforcement_action_type_code: code,
    }));
    http = network([
      { path: /sdwis\.enforcement_action\/pwsid\/in\/WA1234567\/sort\//, rows },
      {
        path: /\/value_type\/equals\/ENFORCEMENT_ACTION_TYPE_CODE\/sort\//,
        rows: actions.slice(0, 3).map((value_code) => ({
          value_type: 'ENFORCEMENT_ACTION_TYPE_CODE',
          value_code,
          value_description: value_code,
        })),
      },
      { path: /sdwis\.enforcement_action\/pwsid\/in\/WA1234567\/sort\//, rows },
    ]);
    for (let i = 0; i < 2; i++) {
      const result = data(await paced(runToolContract(enforcement, { pwsid: 'WA1234567' })));
      expect(result.items).toEqual(
        rows.map((row, index) => ({
          ...row,
          enforcement_action_type_label: index === 3 ? null : actions[index],
          originator_label: null,
        })),
      );
    }
    expect(http.calls).toHaveLength(3);
  });

  it('pages label dictionaries to exhaustion and refreshes only after the one-hour TTL', async () => {
    const row = { pwsid: 'WA1234567', enforcement_id: 'one', enforcement_action_type_code: 'SO+' };
    const dictionary = Array.from({ length: 1000 }, (_, i) => ({
      value_type: 'ENFORCEMENT_ACTION_TYPE_CODE',
      value_code: `A${String(i).padStart(4, '0')}`,
      value_description: null,
    }));
    http = network([
      { path: /sdwis\.enforcement_action\//, rows: [row] },
      {
        path: /\/value_type\/equals\/ENFORCEMENT_ACTION_TYPE_CODE\/sort\/.*\/1:1000\/json$/,
        rows: dictionary,
      },
      {
        path: /\/value_type\/equals\/ENFORCEMENT_ACTION_TYPE_CODE\/sort\/.*\/1001:2000\/json$/,
        rows: [
          {
            value_type: 'ENFORCEMENT_ACTION_TYPE_CODE',
            value_code: 'SO+',
            value_description: 'Old label',
          },
        ],
      },
      { path: /sdwis\.enforcement_action\//, rows: [row] },
      {
        path: /\/value_type\/equals\/ENFORCEMENT_ACTION_TYPE_CODE\/sort\/.*\/1:1000\/json$/,
        rows: [
          {
            value_type: 'ENFORCEMENT_ACTION_TYPE_CODE',
            value_code: 'SO+',
            value_description: 'New label',
          },
        ],
      },
    ]);
    expect(data(await paced(runToolContract(enforcement, { pwsid: 'WA1234567' })))).toMatchObject({
      items: [{ enforcement_action_type_label: 'Old label' }],
    });
    vi.setSystemTime(Date.now() + 3600001);
    expect(data(await paced(runToolContract(enforcement, { pwsid: 'WA1234567' })))).toMatchObject({
      items: [{ enforcement_action_type_label: 'New label' }],
    });
  });

  it('loads literal star contaminant labels without widening the contaminant selector grammar', async () => {
    http = network([
      {
        path: violationPath,
        rows: [
          { pwsid: 'WA1234567', violation_id: 'one', contaminant_code: '1***' },
          { pwsid: 'WA1234567', violation_id: 'two', contaminant_code: '2***' },
        ],
      },
      {
        path: /\/value_type\/equals\/CONTAMINANT_CODE\/sort\//,
        rows: [
          { value_type: 'CONTAMINANT_CODE', value_code: '1***', value_description: 'Inorganic' },
          { value_type: 'CONTAMINANT_CODE', value_code: '2***', value_description: 'Organic' },
        ],
      },
    ]);
    expect(data(await paced(runToolContract(violations, { pwsid: 'WA1234567' })))).toMatchObject({
      items: [{ contaminant_label: 'Inorganic' }, { contaminant_label: 'Organic' }],
    });
    error(
      await runToolContract(violations, { pwsid: 'WA1234567', contaminant: '1***' }),
      'unknown_contaminant',
    );
  });

  it.each(['repeated', 'changed', 'cancelled'] as const)(
    'does not cache a %s partial dictionary',
    async (mode) => {
      const action = {
        pwsid: 'WA1234567',
        enforcement_id: 'one',
        enforcement_action_type_code: 'SO+',
      };
      const firstPage = Array.from({ length: 1000 }, (_, i) => ({
        value_type: 'ENFORCEMENT_ACTION_TYPE_CODE',
        value_code: `A${i}`,
        value_description: null,
      }));
      const caller = new AbortController();
      http = network([
        { path: /sdwis\.enforcement_action\//, rows: [action] },
        {
          path: /\/value_type\/equals\/ENFORCEMENT_ACTION_TYPE_CODE\/.*\/1:1000\/json$/,
          response: () => Response.json(firstPage, { headers: { etag: 'first' } }),
        },
        {
          path: /\/value_type\/equals\/ENFORCEMENT_ACTION_TYPE_CODE\/.*\/1001:2000\/json$/,
          response: () => {
            if (mode === 'cancelled')
              caller.abort(new DOMException('dictionary cancelled', 'AbortError'));
            return Response.json(mode === 'repeated' ? firstPage : [], {
              headers: { etag: mode === 'changed' ? 'changed' : 'first' },
            });
          },
        },
      ]);
      const result = await paced(
        runToolContract(
          enforcement,
          { pwsid: 'WA1234567' },
          { context: { signal: caller.signal } },
        ),
      );
      if (mode === 'cancelled') {
        expect(result).toMatchObject({
          isError: true,
          structuredContent: { error: { code: -32011 } },
        });
        expect(JSON.stringify(result.content)).toContain('dictionary cancelled');
      } else {
        error(result, mode === 'repeated' ? 'upstream_paging_changed' : 'source_changed');
        expect(JSON.stringify(result.content)).toContain('Recovery:');
      }
      http.verify();
      http = network([
        { path: /sdwis\.enforcement_action\//, rows: [action] },
        {
          path: /\/value_type\/equals\/ENFORCEMENT_ACTION_TYPE_CODE\/.*\/1:1000\/json$/,
          rows: [
            {
              value_type: 'ENFORCEMENT_ACTION_TYPE_CODE',
              value_code: 'SO+',
              value_description: 'Complete',
            },
          ],
        },
      ]);
      expect(data(await paced(runToolContract(enforcement, { pwsid: 'WA1234567' })))).toMatchObject(
        { items: [{ enforcement_action_type_label: 'Complete' }], source_complete: true },
      );
    },
  );

  it('matches a punctuation-only action selector locally and reports its dictionary miss without interpolating punctuation', async () => {
    http = network([
      {
        path: /enforcement_action\/pwsid\/in\/WA1234567\/sort\//,
        rows: [{ pwsid: 'WA1234567', enforcement_id: 'unrelated' }],
      },
      {
        path: /sdwis\.ref_code_value\/value_type\/equals\/ENFORCEMENT_ACTION_TYPE_CODE\/sort\//,
        rows: [
          {
            value_type: 'ENFORCEMENT_ACTION_TYPE_CODE',
            value_code: 'SO+',
            value_description: 'St No addtl Formal Action needed',
          },
        ],
      },
    ]);
    expect(
      data(await paced(runToolContract(enforcement, { pwsid: 'WA1234567', action_type: '/#%' }))),
    ).toMatchObject({
      items: [],
      returned: 0,
      has_more: false,
      source_complete: true,
      notices: expect.arrayContaining([
        'The action_type value "/#%" is absent from EPA\'s current ENFORCEMENT_ACTION_TYPE_CODE dictionary.',
      ]),
    });
  });

  it('exhausts broad county pages before intersecting exact membership and returns an empty match', async () => {
    http = network([
      {
        path: /geographic_area\/county_served\/beginsWith\/ST\/.*\/1:1000\/json$/,
        rows: Array.from({ length: 1000 }, (_, i) => ({
          pwsid: `WA${String(i).padStart(7, '0')}`,
          county_served: 'STEVENS',
        })),
      },
      { path: /geographic_area\/county_served\/beginsWith\/ST\/.*\/1001:2000\/json$/, rows: [] },
    ]);
    expect(
      data(await paced(runToolContract(violations, { state: 'WA', county: 'St. Clair' }))),
    ).toMatchObject({ items: [], returned: 0, has_more: false, source_complete: true });
    expect(http.calls).toHaveLength(2);
  });

  it('rejects control characters in literal selectors with recovery before HTTP', async () => {
    for (const result of [
      await runToolContract(search, { state: 'WA', name_contains: 'A\nB' }),
      await runToolContract(search, { state: 'WA', county: 'St.\rClair' }),
      await runToolContract(enforcement, { pwsid: 'WA1234567', action_type: 'SO+\0X' }),
    ]) {
      error(result, 'invalid_selector');
      expect(JSON.stringify(result.content)).toContain('Recovery:');
    }
    expect(http.calls).toEqual([]);
  });

  it.each([
    ["DIXIE'S", 'DIXIE'],
    ['CVS #3395', '3395'],
    ['A_B', 'A'],
    ['/#%', undefined],
  ])('matches name %s literally after safe substring pushdown', async (name, run) => {
    const wanted = {
      pwsid: 'WA1234567',
      pws_activity_code: 'A',
      state_code: 'WA',
      pws_name: `The ${name} system`,
    };
    http = network([
      {
        path: run
          ? new RegExp(`/pws_name/contains/${run}/`)
          : /water_system\/state_code\/equals\/WA\/and\/pws_activity_code\/equals\/A\/sort\//,
        rows: [
          { ...wanted, pwsid: 'WA1234568', pws_name: `${run ?? 'Other'} broadly matching` },
          wanted,
        ],
      },
    ]);
    const result = data(
      await paced(runToolContract(search, { state: 'WA', name_contains: name, limit: 1 })),
    );
    expect(result).toMatchObject({
      items: [wanted],
      returned: 1,
      has_more: false,
      source_complete: true,
    });
  });

  it('advances past fully excluded name pages and preserves literal continuation identity', async () => {
    http = network([
      {
        path: /\/pws_name\/contains\/A\/.*\/1:1000\/json$/,
        rows: Array.from({ length: 1000 }, (_, i) => ({
          pwsid: `WA${String(i).padStart(7, '0')}`,
          pws_activity_code: 'A',
          state_code: 'WA',
          pws_name: 'A BROAD CANDIDATE',
        })),
      },
      {
        path: /\/pws_name\/contains\/A\/.*\/1001:2000\/json$/,
        rows: [
          { pwsid: 'WA1000000', pws_activity_code: 'A', state_code: 'WA', pws_name: 'A_B one' },
          { pwsid: 'WA1000001', pws_activity_code: 'A', state_code: 'WA', pws_name: 'A_B two' },
        ],
      },
    ]);
    const input = { state: 'WA', name_contains: 'A_B', limit: 1 };
    const first = data(await paced(runToolContract(search, input)));
    expect(first).toMatchObject({
      items: [{ pwsid: 'WA1000000' }],
      has_more: true,
      source_complete: false,
    });
    const next = { ...input, cursor: String(first.next_cursor) };
    const last = data(await paced(runToolContract(search, next)));
    expect(last).toMatchObject({
      items: [{ pwsid: 'WA1000001' }],
      has_more: false,
      source_complete: false,
    });
    expect(data(await paced(runToolContract(search, next)))).toEqual(last);
    error(
      await paced(runToolContract(search, { ...next, name_contains: 'A-B' })),
      'cursor_invalid',
    );
    expect(http.calls).toHaveLength(2);
  });

  it.each(['search', 'violations'] as const)(
    'filters exact punctuated county membership for %s before selecting rows',
    async (kind) => {
      const inventory = [
        { pwsid: 'WA1234567', state_code: 'WA', pws_activity_code: 'A' },
        { pwsid: 'WA1234568', state_code: 'WA', pws_activity_code: 'A' },
      ];
      const geography = {
        path: /geographic_area\/county_served\/beginsWith\/ST\//,
        rows: [
          { pwsid: 'WA1234568', county_served: 'STEVENS' },
          { pwsid: 'OR1234567', county_served: 'St. Clair' },
          { pwsid: 'WA1234567', county_served: 'St. Clair' },
        ],
      };
      http = network(
        kind === 'search'
          ? [geography, { path: waterPath, rows: inventory }]
          : [
              geography,
              {
                path: /water_system\/pwsid\/in\/OR1234567%2CWA1234567\/and\/state_code\/equals\/WA\//,
                rows: [inventory[0]],
              },
              {
                path: /violation\/pwsid\/in\/WA1234567\//,
                rows: [{ pwsid: 'WA1234567', violation_id: 'one' }],
              },
            ],
      );
      const result = data(
        await paced(
          runToolContract(kind === 'search' ? search : violations, {
            state: 'WA',
            county: 'st. clair County',
          }),
        ),
      );
      expect(result).toMatchObject({
        items: [{ pwsid: 'WA1234567' }],
        has_more: false,
        source_complete: true,
        effective_filters: { county: 'ST. CLAIR' },
      });
      expect(result.returned).toBe(1);
    },
  );
  it('returns an LCR membership checkpoint before fact I/O', async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => ({
      pwsid: `WA${String(i).padStart(7, '0')}`,
      state_code: 'WA',
    }));
    let stopped = false;
    http = network([
      { path: /sdwis\.water_system\/.*\/1:1000\/json$/, rows: page1 },
      {
        path: /sdwis\.water_system\/.*\/1001:2000\/json$/,
        response: (signal) =>
          new Promise<Response>((_resolve, reject) =>
            signal.addEventListener(
              'abort',
              () => {
                stopped = true;
                reject(signal.reason);
              },
              { once: true },
            ),
          ),
      },
    ]);
    const result = data(
      await paced(runToolContract(contaminants, { state: 'WA', dataset: 'lcr' })),
    );
    expect(result).toMatchObject({
      phase: 'membership',
      items: [],
      returned: 0,
      has_more: true,
      source_complete: false,
    });
    expect(result.next_cursor).toEqual(expect.any(String));
    expect(stopped).toBe(true);
  });
  it.each(['cancelled', 'intersection'])(
    'preserves %s semantics at a county membership checkpoint',
    async (mode) => {
      const caller = new AbortController();
      http = network(
        mode === 'cancelled'
          ? [
              {
                path: /geographic_area\/county_served\/equals\/KING\//,
                response: (signal) =>
                  new Promise<Response>((_resolve, reject) =>
                    signal.addEventListener(
                      'abort',
                      () => {
                        caller.abort(new DOMException('caller stopped', 'AbortError'));
                        reject(signal.reason);
                      },
                      { once: true },
                    ),
                  ),
              },
            ]
          : [
              {
                path: /geographic_area\/county_served\/equals\/KING\//,
                rows: [{ pwsid: 'OR1234567', county_served: 'KING', state_served: 'WA' }],
              },
              {
                path: /water_system\/pwsid\/in\/OR1234567\/and\/state_code\/equals\/WA\//,
                response: (signal) =>
                  new Promise<Response>((_resolve, reject) =>
                    signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
                  ),
              },
            ],
      );
      const input = { state: 'WA', county: 'KING' };
      const result = await paced(
        runToolContract(violations, input, { context: { signal: caller.signal } }),
      );
      if (mode === 'cancelled') {
        expect(result).toMatchObject({
          isError: true,
          structuredContent: { error: { code: -32011 } },
        });
        expect(JSON.stringify(result.content)).toContain('caller stopped');
        return;
      }
      const first = data(result);
      expect(first).toMatchObject({
        phase: 'membership',
        items: [],
        has_more: true,
        source_complete: false,
      });
      http.verify();
      http = network([
        {
          path: /water_system\/pwsid\/in\/OR1234567\/and\/state_code\/equals\/WA\//,
          rows: [],
        },
      ]);
      expect(
        data(
          await paced(runToolContract(violations, { ...input, cursor: String(first.next_cursor) })),
        ),
      ).toMatchObject({ items: [], has_more: false, source_complete: true });
    },
  );
  it.each(['cancelled', 'upstream'])(
    'preserves %s failure after committed membership instead of returning partial success',
    async (mode) => {
      const caller = new AbortController();
      http = network([
        {
          path: waterPath,
          rows: Array.from({ length: 1000 }, (_, i) => ({
            pwsid: `WA${String(i).padStart(7, '0')}`,
            state_code: 'WA',
          })),
        },
        {
          path: /\/1001:2000\/json$/,
          response: () => {
            if (mode === 'cancelled')
              caller.abort(new DOMException('caller stopped', 'AbortError'));
            return new Response(mode === 'upstream' ? 'forbidden' : '[]', {
              status: mode === 'upstream' ? 403 : 200,
            });
          },
        },
      ]);
      const result = await paced(
        runToolContract(violations, { state: 'WA' }, { context: { signal: caller.signal } }),
      );
      expect(result).toMatchObject({ isError: true });
      expect(result.structuredContent).toMatchObject({
        error:
          mode === 'cancelled' ? { code: -32011 } : { data: { status: 403, retryable: false } },
      });
      expect(JSON.stringify(result.content)).toContain(
        mode === 'cancelled' ? 'caller stopped' : '403',
      );
      expect(http.calls).toHaveLength(2);
    },
  );
  it('checkpoints slow membership at the last committed page, awaits its abort, and resumes without skipping', async () => {
    const deadlines = vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => {
      const controller = new AbortController();
      setTimeout(
        () => controller.abort(new DOMException('deadline', 'TimeoutError')),
        milliseconds,
      );
      return controller.signal;
    });
    let aborted = false;
    http = network([
      ...Array.from({ length: 3 }, (_, page) => ({
        path: new RegExp(
          `/sdwis\\.water_system/state_code/equals/WA/sort/pwsid/${page * 1000 + 1}:${page * 1000 + 1000}/json$`,
        ),
        response: () =>
          new Promise<Response>((resolve) =>
            setTimeout(
              () =>
                resolve(
                  Response.json(
                    Array.from({ length: 1000 }, (_, i) => ({
                      pwsid: `WA${String(page * 1000 + i).padStart(7, '0')}`,
                      state_code: 'WA',
                    })),
                  ),
                ),
              10000,
            ),
          ),
      })),
      {
        path: /\/3001:4000\/json$/,
        response: (signal) =>
          new Promise<Response>((_resolve, reject) =>
            signal.addEventListener(
              'abort',
              () => {
                aborted = true;
                reject(signal.reason);
              },
              { once: true },
            ),
          ),
      },
      { path: /\/sdwis\.water_system\/.*\/3001:4000\/json$/, rows: [] },
      {
        path: violationPath,
        rows: [
          { pwsid: 'WA0000000', violation_id: 'first' },
          { pwsid: 'WA0000001', violation_id: 'second' },
        ],
      },
    ]);
    try {
      const input = { state: 'WA', limit: 1 };
      const first = data(await paced(runToolContract(violations, input)));
      expect(first).toMatchObject({
        phase: 'membership',
        items: [],
        has_more: true,
        source_complete: false,
      });
      expect(aborted).toBe(true);
      expect(http.calls).toHaveLength(4);
      const next = { ...input, cursor: String(first.next_cursor) };
      error(await paced(runToolContract(violations, { ...next, state: 'OR' })), 'cursor_invalid');
      const resumed = data(await paced(runToolContract(violations, next)));
      expect(resumed).toMatchObject({
        items: [{ violation_id: 'first' }],
        has_more: true,
        source_complete: false,
      });
      expect(data(await paced(runToolContract(violations, next)))).toEqual(resumed);
      expect(http.calls).toHaveLength(6);
    } finally {
      deadlines.mockRestore();
    }
  });
  it.each(['1030', '5000', '2A01'])('passes exact violation code %s unchanged', async (code) => {
    http = network([
      {
        path: new RegExp(`/contaminant_code/equals/${code}/`),
        rows: [{ pwsid: 'WA1234567', violation_id: 'exact', contaminant_code: code }],
      },
      { path: dictionaryPath, rows: [] },
    ]);
    expect(
      data(await paced(runToolContract(violations, { pwsid: 'WA1234567', contaminant: code }))),
    ).toMatchObject({
      effective_filters: { contaminant: code },
      items: [{ contaminant_code: code }],
    });
  });
  it.each([
    ['LeAd', 'PB90'],
    ['CoPpEr', 'CU90'],
  ])('retains the LCR alias %s as %s', async (alias, code) => {
    http = network([
      { path: /\/sdwis\.lcr_sample\//, rows: [] },
      {
        path: new RegExp(`/sdwis\\.lcr_sample_result/.*contaminant_code/equals/${code}/`),
        rows: [{ pwsid: 'WA1234567', sample_id: 'S', contaminant_code: code }],
      },
      { path: dictionaryPath, rows: [] },
    ]);
    expect(
      data(
        await paced(
          runToolContract(contaminants, { pwsid: 'WA1234567', dataset: 'lcr', contaminant: alias }),
        ),
      ),
    ).toMatchObject({
      effective_filters: { contaminant: code },
      items: [{ contaminant_code: code }],
    });
  });
  it.each(['violations', 'contaminants'])(
    'uses both lead namespaces through %s without per-request validation',
    async (name) => {
      http = network([
        {
          path: /\/contaminant_code\/in\/1030%2C5000\//,
          rows: [
            { pwsid: 'WA1234567', violation_id: 'chemical', contaminant_code: '1030' },
            { pwsid: 'WA1234567', violation_id: 'rule', contaminant_code: '5000' },
          ],
        },
        {
          path: /\/value_type\/equals\/CONTAMINANT_CODE\/sort\//,
          rows: [],
        },
      ]);
      const result = data(
        await paced(
          runToolContract(name === 'violations' ? violations : contaminants, {
            pwsid: 'WA1234567',
            contaminant: 'LeAd',
            ...(name === 'contaminants' ? { dataset: 'violations' } : {}),
          }),
        ),
      );
      expect(result).toMatchObject({
        effective_filters: { contaminant: '1030,5000' },
        items: [{ contaminant_code: '1030' }, { contaminant_code: '5000' }],
      });
      expect(http.calls).toHaveLength(2);
    },
  );
  it('retains a failed stage cursor and keeps later partitions incomplete after retry', async () => {
    const { setStageProducer } = await import('../../src/services/sdwis/drinking-water-service.js');
    let fail = false;
    setStageProducer(async ({ rows, output }) => {
      if (fail) throw new Error('stage admission failed');
      return {
        canvas_id: 'test',
        table_name: 'partition',
        row_count: rows.length,
        source_complete: output.source_complete,
        expires_at: '2026-10-25T01:00:00Z',
        pointer: 'Inspect partition.',
      };
    });
    http = network([
      {
        path: violationPath,
        rows: [
          { pwsid: 'WA1234567', violation_id: 'first' },
          { pwsid: 'WA1234567', violation_id: 'last' },
        ],
      },
    ]);
    const input = { pwsid: 'WA1234567', stage: true, stage_max_rows: 1 };
    const first = data(await paced(runToolContract(violations, input)));
    expect(first.selection_partition).toMatchObject({ partition: 0, final_partition: null });
    const next = { ...input, cursor: String(first.next_cursor) };
    fail = true;
    expect((await paced(runToolContract(violations, next))).isError).toBe(true);
    fail = false;
    const last = data(await paced(runToolContract(violations, next)));
    expect(last).toMatchObject({
      items: [{ violation_id: 'last' }],
      has_more: false,
      source_complete: false,
      dataset: { row_count: 1, source_complete: false },
      selection_partition: {
        selection_id: (first.selection_partition as { selection_id: string }).selection_id,
        partition: 1,
        final_partition: 1,
      },
    });
    expect(data(await paced(runToolContract(violations, next)))).toEqual(last);
  });
  it.each(['geography', 'service_areas', 'treatment'] as const)(
    'preserves duplicate %s rows across the network page seam',
    async (section) => {
      const table =
        section === 'geography'
          ? 'geographic_area'
          : section === 'service_areas'
            ? 'service_area'
            : 'treatment';
      const row = { pwsid: 'WA1234567' };
      const path = new RegExp(`/sdwis\\.${table}/`);
      const sourceOffsets: string[] = [];
      vi.stubGlobal('fetch', async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        expect(url.origin).toBe('https://data.epa.gov');
        if (waterPath.test(url.pathname)) {
          expect(url.pathname).toBe(
            '/dmapservice/sdwis.water_system/pwsid/equals/WA1234567/sort/pwsid/1:1/json',
          );
          return Response.json([row]);
        }
        expect(path.test(url.pathname)).toBe(true);
        const range = url.pathname.split('/').at(-2) ?? '';
        sourceOffsets.push(range);
        expect(['1:1000', '1001:2000', '2001:3000']).toContain(range);
        return Response.json(Array.from({ length: range === '2001:3000' ? 1 : 1000 }, () => row));
      });
      let page = data(
        await paced(runToolContract(profile, { pwsid: row.pwsid, section, limit: 100 })),
      );
      let count = Number(page.returned);
      while (page.has_more) {
        page = data(
          await paced(
            runToolContract(profile, {
              pwsid: row.pwsid,
              section,
              limit: 100,
              cursor: String(page.next_cursor),
            }),
          ),
        );
        count += Number(page.returned);
      }
      expect(count).toBe(2001);
      expect(sourceOffsets).toEqual(['1:1000', '1001:2000', '2001:3000']);
      expect(page.source_complete).toBe(false);
    },
  );
  it('returns incomplete membership without querying facts when the call page budget is exhausted', async () => {
    http = network(
      Array.from({ length: 17 }, (_, page) => ({
        path: new RegExp(
          `/sdwis\\.water_system/state_code/equals/WA/sort/pwsid/${page * 1000 + 1}:${page * 1000 + 1000}/json$`,
        ),
        rows: Array.from({ length: 1000 }, (_, index) => ({
          pwsid: `WA${String(page * 1000 + index).padStart(7, '0')}`,
          state_code: 'WA',
        })),
      })),
    );
    const result = data(await paced(runToolContract(violations, { state: 'WA' })));
    expect(result).toMatchObject({
      phase: 'membership',
      items: [],
      returned: 0,
      has_more: true,
      source_complete: false,
    });
    expect(result.next_cursor).toEqual(expect.any(String));
    expect(http.calls).toHaveLength(17);
  });

  it('hands the complete acquired partition to staging and returns its actual manifest', async () => {
    const { setStageProducer } = await import('../../src/services/sdwis/drinking-water-service.js');
    const partitions: unknown[] = [];
    setStageProducer(async (partition) => {
      partitions.push(partition);
      return {
        canvas_id: 'test-capability',
        table_name: 'violations_test',
        row_count: 2,
        source_complete: true,
        expires_at: '2026-10-25T01:00:00Z',
        pointer: 'Inspect the staged table.',
      };
    });
    http = network([
      {
        path: violationPath,
        rows: [
          { pwsid: 'WA1234567', violation_id: 'V1' },
          { pwsid: 'WA1234567', violation_id: 'V2' },
        ],
      },
    ]);
    const result = data(
      await paced(runToolContract(violations, { pwsid: 'WA1234567', stage: true, limit: 1 })),
    );
    expect(partitions).toMatchObject([
      { table: 'violation', rows: [{ violation_id: 'V1' }, { violation_id: 'V2' }] },
    ]);
    expect(result).toMatchObject({
      returned: 1,
      source_complete: true,
      truncated: true,
      phase: 'preview',
      dataset: { table_name: 'violations_test', row_count: 2 },
    });
  });

  it('reads static reference without HTTP and dynamic reference with missing descriptions', async () => {
    const bundled = data(
      await paced(runToolContract(reference, { topic: 'coverage', limit: 100 })),
    );
    expect(bundled.source_complete).toBe(true);
    expect(bundled.returned).toBeGreaterThan(0);
    http = network([
      {
        path: dictionaryPath,
        rows: [
          {
            value_type: 'CONTAMINANT_CODE',
            value_code: '1030',
            value_description: null,
            contact: 'CONTACT-CANARY',
          },
        ],
      },
    ]);
    const live = data(
      await paced(runToolContract(reference, { topic: 'contaminants', query: '1030' })),
    );
    expect(live.items).toEqual([
      { value_type: 'CONTAMINANT_CODE', value_code: '1030', value_description: null },
    ]);
    expect(live).toMatchObject({ has_more: false, source_complete: true });
  });

  it('normalizes discovery blanks and case, preserves null geography and unknown shaped IDs', async () => {
    http = network([
      {
        path: waterPath,
        rows: [
          {
            pwsid: '01234567A',
            pws_activity_code: 'A',
            state_code: null,
            population_served_count: null,
            pws_name: 'Synthetic',
            phone: 'CONTACT-CANARY',
          },
        ],
      },
    ]);
    const result = data(
      await paced(runToolContract(search, { pwsid: '01234567a', name_contains: ' ', limit: 501 })),
    );
    expect(result).toMatchObject({
      effective_filters: { pwsid: '01234567A', activity: 'active' },
      limit: 500,
      source_complete: true,
    });
    expect(JSON.stringify(result)).not.toContain('CONTACT-CANARY');
    expect(JSON.stringify(result.notices)).toContain('clamped');
    http.verify();
    http = network([{ path: waterPath, rows: [] }]);
    expect(data(await paced(runToolContract(profile, { pwsid: 'ZZ0000000' })))).toMatchObject({
      found: false,
      items: [],
      source_complete: true,
    });
  });

  it('distinguishes an existing system with empty children from an absent system', async () => {
    http = network([
      { path: waterPath, rows: [{ pwsid: 'WA1234567' }] },
      { path: /^\/dmapservice\/sdwis\.geographic_area\//, rows: [] },
    ]);
    expect(
      data(await paced(runToolContract(profile, { pwsid: 'WA1234567', section: 'geography' }))),
    ).toMatchObject({ found: true, items: [], returned: 0, source_complete: true });
    http.verify();
    http = network([
      { path: waterPath, rows: [{ pwsid: 'WA1234567', pws_name: 'Synthetic', state_code: null }] },
    ]);
    expect(data(await paced(runToolContract(profile, { pwsid: 'wa1234567' })))).toMatchObject({
      found: true,
      system: { pwsid: 'WA1234567', state_code: null },
      items: [],
      returned: 0,
    });
  });

  it('exhausts state and county membership before facts and retains composite IDs', async () => {
    http = network([
      {
        path: /geographic_area\/county_served\/equals\/KING\//,
        rows: [
          { pwsid: 'WA1234567', county_served: 'KING', geo_id: null, state_served: null },
          { pwsid: '01234567A', county_served: 'KING', geo_id: null },
        ],
      },
      {
        path: /water_system\/pwsid\/in\/01234567A%2CWA1234567\/and\/state_code\/equals\/WA\//,
        rows: [
          { pwsid: '01234567A', state_code: 'WA' },
          { pwsid: 'WA1234567', state_code: 'WA' },
        ],
      },
      {
        path: /violation\/pwsid\/in\/01234567A%2CWA1234567\//,
        rows: [
          {
            pwsid: 'WA1234567',
            violation_id: 'same',
            viol_measure: null,
            compl_per_begin_date: '2024-01-01',
            compl_per_end_date: '2024-02-29',
          },
          {
            pwsid: '01234567A',
            violation_id: 'same',
            compl_per_begin_date: '2024-02-29',
            compl_per_end_date: '2024-03-01',
          },
          {
            pwsid: 'WA1234567',
            violation_id: 'unknown-date',
            compl_per_begin_date: null,
            compl_per_end_date: null,
          },
        ],
      },
    ]);
    const result = data(
      await paced(
        runToolContract(violations, {
          state: 'Washington',
          county: 'King County',
          date_from: '2024-02-29',
          date_to: '2024-02-29',
        }),
      ),
    );
    expect(result.items).toEqual([
      expect.objectContaining({ pwsid: 'WA1234567', violation_id: 'same', viol_measure: null }),
      expect.objectContaining({ pwsid: '01234567A', violation_id: 'same' }),
    ]);
    expect(result).toMatchObject({
      source_complete: true,
      has_more: false,
      effective_filters: { state: 'WA', county: 'KING', state_basis: 'reported_legal_entity' },
    });
  });

  it('decodes identical codes by dictionary type and shares violation routing with contaminant search', async () => {
    http = network([
      {
        path: violationPath,
        rows: [
          {
            pwsid: 'WA1234567',
            violation_id: 'V',
            contaminant_code: '1030',
            violation_code: '1030',
            violation_category_code: '1030',
          },
        ],
      },
      {
        path: /value_type\/equals\/CONTAMINANT_CODE\//,
        rows: [{ value_type: 'CONTAMINANT_CODE', value_code: '1030', value_description: 'Lead' }],
      },
      {
        path: /value_type\/equals\/VIOLATION_CODE\//,
        rows: [
          {
            value_type: 'VIOLATION_CODE',
            value_code: '1030',
            value_description: 'Violation description',
          },
        ],
      },
      { path: /value_type\/equals\/VIOLATION_CATEGORY_CODE\//, rows: [] },
    ]);
    const result = data(
      await paced(
        runToolContract(contaminants, {
          dataset: 'violations',
          pwsid: 'WA1234567',
          contaminant: 'lead',
        }),
      ),
    );
    expect(result.items).toEqual([
      expect.objectContaining({
        contaminant_label: 'Lead',
        violation_label: 'Violation description',
        violation_category_label: null,
      }),
    ]);
    expect(http.calls[0]).toContain('/contaminant_code/in/1030%2C5000/');
  });

  it('joins LCR periods by system and sample, retaining unmatched results and null numbers', async () => {
    http = network([
      {
        path: waterPath,
        rows: [
          { pwsid: 'WA1234567', state_code: 'WA' },
          { pwsid: '01234567A', state_code: 'WA' },
        ],
      },
      {
        path: /sdwis\.lcr_sample\//,
        rows: [
          {
            pwsid: 'WA1234567',
            sample_id: 'S',
            sampling_start_date: '2024-01-01',
            sampling_end_date: '2024-06-30',
          },
          {
            pwsid: '01234567A',
            sample_id: 'S',
            sampling_start_date: '2025-01-01',
            sampling_end_date: '2025-06-30',
          },
        ],
      },
      {
        path: /sdwis\.lcr_sample_result\//,
        rows: [
          { pwsid: 'WA1234567', sample_id: 'S', sample_measure: null },
          { pwsid: '01234567A', sample_id: 'S', sample_measure: 0 },
          { pwsid: 'WA1234567', sample_id: 'unjoined', sample_measure: null },
        ],
      },
    ]);
    const result = data(
      await paced(runToolContract(contaminants, { dataset: 'lcr', state: 'WA' })),
    );
    expect(result.items).toEqual([
      expect.objectContaining({
        pwsid: 'WA1234567',
        sampling_start_date: '2024-01-01',
        sample_measure: null,
        period_joined: true,
      }),
      expect.objectContaining({
        pwsid: '01234567A',
        sampling_start_date: '2025-01-01',
        sample_measure: 0,
      }),
      expect.objectContaining({
        sample_id: 'unjoined',
        sampling_start_date: null,
        period_joined: false,
      }),
    ]);
  });

  it('selects actions through association keys and pages associations separately', async () => {
    http = network([
      {
        path: /violation_enf_assoc\/pwsid\/equals\/WA1234567\/and\/violation_id\/equals\/V\//,
        rows: [
          {
            pwsid: 'WA1234567',
            violation_id: 'V',
            enforcement_id: 'E',
            submissionyearquarter: '2024Q1',
          },
        ],
      },
      {
        path: /sdwis\.enforcement_action\//,
        rows: [
          {
            pwsid: 'WA1234567',
            enforcement_id: 'E',
            enforcement_comment_text: 'Public source text',
            enforcement_date: '2024-02-29',
          },
          { pwsid: 'WA1234567', enforcement_id: 'other', enforcement_date: '2024-02-29' },
        ],
      },
    ]);
    expect(
      data(
        await paced(
          runToolContract(enforcement, {
            pwsid: 'WA1234567',
            violation_id: 'V',
            date_from: '2024-02-29',
          }),
        ),
      ),
    ).toMatchObject({
      items: [{ enforcement_id: 'E', enforcement_comment_text: 'Public source text' }],
    });
    http.verify();
    http = network([
      {
        path: /sdwis\.violation_enf_assoc\//,
        rows: [
          {
            pwsid: 'WA1234567',
            violation_id: 'V',
            enforcement_id: 'E',
            submissionyearquarter: '2024Q1',
          },
        ],
      },
    ]);
    expect(
      data(
        await paced(runToolContract(enforcement, { pwsid: 'WA1234567', section: 'associations' })),
      ),
    ).toMatchObject({
      items: [{ violation_id: 'V', enforcement_id: 'E', submissionyearquarter: '2024Q1' }],
    });
  });

  it('rejects illegal selectors before fetching and exposes recovery on both surfaces', async () => {
    for (const result of [
      await runToolContract(search, { county: 'King' }),
      await runToolContract(violations, { pwsid: 'WA1234567', date_from: '2024-02-30' }),
      await runToolContract(enforcement, {
        pwsid: 'WA1234567',
        section: 'associations',
        date_from: '2024-01-01',
      }),
      await runToolContract(contaminants, {
        dataset: 'lcr',
        pwsid: 'WA1234567',
        detected_only: false,
      }),
    ])
      error(result, 'invalid_selector');
  });

  it('continues from the first unconsumed record, replays the previous cursor and rejects changed selectors', async () => {
    http = network([
      {
        path: waterPath,
        rows: Array.from({ length: 103 }, (_, index) => ({
          pwsid: `WA${String(index).padStart(7, '0')}`,
          pws_activity_code: 'A',
          state_code: 'WA',
        })),
      },
    ]);
    const first = data(await paced(runToolContract(search, { state: 'WA', limit: 100 })));
    expect(first).toMatchObject({
      returned: 100,
      has_more: true,
      source_complete: false,
      truncated: true,
    });
    const cursor = String(first.next_cursor);
    const secondResult = await paced(runToolContract(search, { state: 'WA', limit: 100, cursor }));
    const second = data(secondResult);
    expect(first.selection_partition).toMatchObject({ partition: 0, final_partition: null });
    expect(second.selection_partition).toEqual({
      selection_id: (first.selection_partition as { selection_id: string }).selection_id,
      partition: 1,
      final_partition: 1,
    });
    expect(second).toMatchObject({
      items: [{ pwsid: 'WA0000100' }, { pwsid: 'WA0000101' }, { pwsid: 'WA0000102' }],
      returned: 3,
      has_more: false,
      source_complete: false,
    });
    expect(second.next_cursor).toBeUndefined();
    const replay = data(await paced(runToolContract(search, { state: 'WA', limit: 100, cursor })));
    expect(replay).toEqual(second);
    error(
      await paced(runToolContract(search, { state: 'OR', limit: 100, cursor })),
      'cursor_invalid',
    );
  });

  it('keeps whole Unicode rows at the requested row boundary', async () => {
    const rows = Array.from({ length: 4 }, (_, index) => ({
      pwsid: `WA000000${index}`,
      pws_activity_code: 'A',
      pws_name: `${index}:${'🌊'.repeat(900)}`,
    }));
    http = network([{ path: waterPath, rows }]);
    let result = data(await paced(runToolContract(search, { pwsid_prefix: 'WA', limit: 2 })));
    const collected: unknown[] = [];
    expect(result.returned).toBe(2);
    for (let iteration = 0; iteration < 5; iteration++) {
      collected.push(...(result.items as unknown[]));
      if (!result.has_more) break;
      result = data(
        await paced(
          runToolContract(search, {
            pwsid_prefix: 'WA',
            limit: 2,
            cursor: String(result.next_cursor),
          }),
        ),
      );
    }
    expect(collected).toEqual(rows);
    expect(result.source_complete).toBe(false);
  });

  it('returns a large Unicode and markup record whole then continues at the next row', async () => {
    const row = {
      pwsid: 'WA1234567',
      pws_activity_code: 'A',
      pws_name: '🌊漢字![source](https://example.invalid)'.repeat(6000),
    };
    http = network([
      {
        path: waterPath,
        rows: [row, { pwsid: 'WA1234568', pws_activity_code: 'A', pws_name: 'next' }],
      },
    ]);
    const first = data(await paced(runToolContract(search, { pwsid_prefix: 'WA', limit: 1 })));
    expect(first).toMatchObject({
      items: [row],
      returned: 1,
      has_more: true,
      source_complete: false,
    });
    expect(first).not.toHaveProperty('text');
    const next = String(first.next_cursor);
    expect(
      data(await paced(runToolContract(search, { pwsid_prefix: 'WA', limit: 1, cursor: next }))),
    ).toMatchObject({
      items: [{ pwsid: 'WA1234568', pws_name: 'next' }],
      returned: 1,
      has_more: false,
      source_complete: false,
    });
  });

  it('expires continuations at idle TTL and reports tampering without HTTP', async () => {
    http = network([
      {
        path: waterPath,
        rows: [
          { pwsid: 'WA1234567', pws_activity_code: 'A' },
          { pwsid: 'WA1234568', pws_activity_code: 'A' },
        ],
      },
    ]);
    const first = data(await paced(runToolContract(search, { pwsid_prefix: 'WA', limit: 1 })));
    error(
      await paced(
        runToolContract(search, {
          pwsid_prefix: 'WA',
          limit: 1,
          cursor: `${String(first.next_cursor)}x`,
        }),
      ),
      'cursor_invalid',
    );
    vi.setSystemTime(new Date('2026-10-25T00:16:00Z'));
    error(
      await paced(
        runToolContract(search, {
          pwsid_prefix: 'WA',
          limit: 1,
          cursor: String(first.next_cursor),
        }),
      ),
      'cursor_invalid',
    );
  });

  it('returns schema and HTTP failures through the production dual-surface error envelope', async () => {
    http = network([{ path: violationPath, rows: [{ pwsid: 'WA1234567' }] }]);
    const invalid = await paced(runToolContract(violations, { pwsid: 'WA1234567' }));
    error(invalid, 'upstream_contract_changed');
    expect(JSON.stringify(invalid.content)).toContain('EPA response');
    http.verify();
    http = network([
      { path: waterPath, response: () => new Response('CONTACT-CANARY', { status: 403 }) },
    ]);
    const forbidden = await paced(runToolContract(search, { pwsid: 'WA1234567' }));
    expect(forbidden).toMatchObject({
      isError: true,
      structuredContent: { error: { data: { status: 403, retryable: false } } },
    });
    expect(JSON.stringify(forbidden.content)).toContain('403');
    expect(JSON.stringify(forbidden)).not.toContain('CONTACT-CANARY');
  });

  it('cancels a cursor call at the network boundary and permits retry of the same cursor', async () => {
    const rows = Array.from({ length: 1000 }, (_, index) => ({
      pwsid: `WA${String(index).padStart(7, '0')}`,
      pws_activity_code: 'A',
    }));
    http = network([{ path: waterPath, rows }]);
    let result = data(await paced(runToolContract(search, { pwsid_prefix: 'WA', limit: 100 })));
    for (let index = 0; index < 8; index++)
      result = data(
        await paced(
          runToolContract(search, {
            pwsid_prefix: 'WA',
            limit: 100,
            cursor: String(result.next_cursor),
          }),
        ),
      );
    http.verify();
    const cursor = String(result.next_cursor);
    const caller = new AbortController();
    http = network([
      {
        path: /\/1001:2000\/json$/,
        response: () => {
          caller.abort(new DOMException('caller stopped', 'AbortError'));
          return Response.json([]);
        },
      },
    ]);
    const cancelled = await paced(
      runToolContract(
        search,
        { pwsid_prefix: 'WA', limit: 100, cursor },
        { context: { signal: caller.signal } },
      ),
    );
    expect(cancelled).toMatchObject({
      isError: true,
      structuredContent: { error: { code: -32011 } },
    });
    expect(JSON.stringify(cancelled.content)).toContain('caller stopped');
    http.verify();
    http = network([{ path: /\/1001:2000\/json$/, rows: [] }]);
    expect(
      data(await paced(runToolContract(search, { pwsid_prefix: 'WA', limit: 100, cursor }))),
    ).toMatchObject({ returned: 100, source_complete: false });
  });

  it.each(['metadata', 'repeated'] as const)(
    'detects %s source paging changes rather than declaring complete',
    async (kind) => {
      const rows = Array.from({ length: 1000 }, (_, index) => ({
        pwsid: `WA${String(index).padStart(7, '0')}`,
        pws_activity_code: 'A',
      }));
      http = network([
        { path: waterPath, response: () => Response.json(rows, { headers: { etag: 'a' } }) },
      ]);
      let result = data(await paced(runToolContract(search, { pwsid_prefix: 'WA', limit: 100 })));
      for (let index = 0; index < 8; index++)
        result = data(
          await paced(
            runToolContract(search, {
              pwsid_prefix: 'WA',
              limit: 100,
              cursor: String(result.next_cursor),
            }),
          ),
        );
      http.verify();
      http = network([
        {
          path: /\/1001:2000\/json$/,
          response: () =>
            Response.json(kind === 'repeated' ? rows : [], {
              headers: { etag: kind === 'metadata' ? 'b' : 'a' },
            }),
        },
      ]);
      error(
        await paced(
          runToolContract(search, {
            pwsid_prefix: 'WA',
            limit: 100,
            cursor: String(result.next_cursor),
          }),
        ),
        kind === 'metadata' ? 'source_changed' : 'upstream_paging_changed',
      );
    },
  );

  it('classifies zero-page fact timeout as retryable upstream_timeout, frees the slot, and keeps caller TimeoutError cancelled', async () => {
    http = network([{ path: violationPath, response: hangResponse }]);
    const failed = await paced(runToolContract(violations, { pwsid: 'WA5377050' }));
    expect(failed).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: -32004,
          data: {
            reason: 'upstream_timeout',
            retryable: true,
            recovery: {
              hint: 'Retry the source tool with narrower selectors or try again later.',
            },
          },
        },
      },
    });
    expect(JSON.stringify(failed.content)).toContain('upstream_timeout');
    expect(JSON.stringify(failed.content)).toContain('narrower selectors');
    expect(vi.getTimerCount()).toBe(0);
    http.verify();

    // Caller aborting with a TimeoutError remains RequestCancelled (-32011), not upstream_timeout.
    const caller = new AbortController();
    http = network([
      {
        path: violationPath,
        response: (signal) =>
          new Promise<Response>((_resolve, reject) => {
            setTimeout(() => caller.abort(new DOMException('client timeout', 'TimeoutError')), 100);
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
      },
    ]);
    const cancelled = await paced(
      runToolContract(violations, { pwsid: 'WA5377050' }, { context: { signal: caller.signal } }),
    );
    expect(cancelled).toMatchObject({
      isError: true,
      structuredContent: { error: { code: -32011 } },
    });
    expect(vi.getTimerCount()).toBe(0);
    http.verify();

    // Failed first calls release their selection slot; 100 failed calls do not exhaust capacity.
    for (let i = 0; i < 100; i++) {
      http = network([
        { path: violationPath, response: () => new Response('forbidden', { status: 403 }) },
      ]);
      error(await paced(runToolContract(violations, { pwsid: 'WA5377050' })), 'upstream_forbidden');
      http.verify();
    }
    http = network([{ path: violationPath, rows: [{ pwsid: 'WA5377050', violation_id: 'v1' }] }]);
    expect(data(await paced(runToolContract(violations, { pwsid: 'WA5377050' })))).toMatchObject({
      returned: 1,
      has_more: false,
      source_complete: true,
    });
  });

  it('checkpoints fact reads and label enrichment at the reserve after committing a page, and keeps failed continuation cursors valid', async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => ({
      pwsid: 'WA5377050',
      violation_id: `v${String(i).padStart(4, '0')}`,
      violation_category_code: 'MR',
    }));
    const page2 = [{ pwsid: 'WA5377050', violation_id: 'v1000', violation_category_code: 'MR' }];
    let aborted = false;
    http = network([
      { path: /sdwis\.violation\/.*\/1:1000\/json$/, rows: page1 },
      {
        path: /sdwis\.ref_code_value\/value_type\/equals\/VIOLATION_CATEGORY_CODE\//,
        rows: [
          {
            value_type: 'VIOLATION_CATEGORY_CODE',
            value_code: 'MR',
            value_description: 'Monitoring and Reporting',
          },
        ],
      },
      {
        path: /sdwis\.violation\/.*\/1001:2000\/json$/,
        response: (signal) =>
          new Promise<Response>((_resolve, reject) =>
            signal.addEventListener(
              'abort',
              () => {
                aborted = true;
                reject(signal.reason);
              },
              { once: true },
            ),
          ),
      },
    ]);
    // Request a narrow query that does not fill limit+1 from page1 alone, so page2 starts and hits reserve.
    const first = data(
      await paced(
        runToolContract(violations, { pwsid: 'WA5377050', limit: 2, date_from: '2099-01-01' }),
      ),
    );
    expect(aborted).toBe(true);
    expect(first).toMatchObject({
      items: [],
      returned: 0,
      has_more: true,
      source_complete: false,
      phase: 'source',
    });
    expect(first.next_cursor).toEqual(expect.any(String));
    expect(JSON.stringify(first.notices)).not.toContain('No matching records');
    http.verify();

    // Continuation call times out with 0 committed pages -> upstream_timeout, cursor remains valid.
    const next = {
      pwsid: 'WA5377050',
      limit: 2,
      date_from: '2099-01-01',
      cursor: String(first.next_cursor),
    };
    http = network([{ path: /sdwis\.violation\/.*\/1001:2000\/json$/, response: hangResponse }]);
    error(await paced(runToolContract(violations, next)), 'upstream_timeout');
    http.verify();

    // Retrying the same cursor succeeds once EPA answers.
    http = network([{ path: /sdwis\.violation\/.*\/1001:2000\/json$/, rows: page2 }]);
    const second = data(await paced(runToolContract(violations, next)));
    expect(second).toMatchObject({
      items: [],
      returned: 0,
      has_more: false,
      source_complete: true,
    });
  });

  it('checkpoints companion reads at the reserve and skips staging when an incomplete fact checkpoint has zero pending rows', async () => {
    const { setStageProducer } = await import('../../src/services/sdwis/drinking-water-service.js');
    const stage = vi.fn<Parameters<typeof setStageProducer>[0]>(async (partition) => ({
      canvas_id: 'c-1',
      table_name: 'lcr_p0',
      row_count: partition.rows.length,
      source_complete: partition.output.source_complete,
      expires_at: '2026-10-25T01:00:00Z',
      pointer: 'Inspect staged rows.',
    }));
    setStageProducer(stage);
    const lcrPage1 = Array.from({ length: 1000 }, (_, i) => ({
      pwsid: 'WA5377050',
      sample_id: `s${String(i).padStart(4, '0')}`,
      sampling_start_date: '2024-01-01',
      sampling_end_date: '2024-06-30',
    }));
    http = network([
      { path: /sdwis\.lcr_sample\/.*\/1:1000\/json$/, rows: lcrPage1 },
      { path: /sdwis\.lcr_sample\/.*\/1001:2000\/json$/, response: hangResponse },
    ]);
    const input = { dataset: 'lcr' as const, pwsid: 'WA5377050', stage: true };
    const checkpoint = data(await paced(runToolContract(contaminants, input)));
    expect(checkpoint).toMatchObject({
      items: [],
      returned: 0,
      has_more: true,
      source_complete: false,
      phase: 'source',
    });
    expect(checkpoint.dataset).toBeUndefined();
    expect(checkpoint.selection_partition).toBeUndefined();
    expect(stage).not.toHaveBeenCalled();
    http.verify();

    http = network([
      { path: /sdwis\.lcr_sample\/.*\/1001:2000\/json$/, rows: [] },
      {
        path: /sdwis\.lcr_sample_result\/.*\/1:1000\/json$/,
        rows: [
          {
            pwsid: 'WA5377050',
            sample_id: 's0000',
            sar_id: '1',
            contaminant_code: 'PB90',
            sample_measure: 0.002,
          },
        ],
      },
      {
        path: /sdwis\.ref_code_value\/value_type\/equals\/CONTAMINANT_CODE\//,
        rows: [
          {
            value_type: 'CONTAMINANT_CODE',
            value_code: 'PB90',
            value_description: 'LEAD',
          },
        ],
      },
    ]);
    const finished = data(
      await paced(
        runToolContract(contaminants, { ...input, cursor: String(checkpoint.next_cursor) }),
      ),
    );
    expect(finished).toMatchObject({
      returned: 1,
      has_more: false,
      source_complete: true,
      phase: 'preview',
      dataset: { row_count: 1, source_complete: true },
      selection_partition: { partition: 0, final_partition: 0 },
    });
    expect(stage).toHaveBeenCalledTimes(1);
  });

  it('classifies profile inventory timeout as upstream_timeout and shares one deadline with child sections', async () => {
    http = network([
      {
        path: /sdwis\.water_system\/pwsid\/equals\/WA5377050\/sort\/pwsid\/1:1\/json$/,
        response: hangResponse,
      },
    ]);
    const invTimeout = await paced(
      runToolContract(profile, { pwsid: 'WA5377050', section: 'treatment' }),
    );
    expect(invTimeout).toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: -32004, data: { reason: 'upstream_timeout', retryable: true } },
      },
    });
    http.verify();

    // Inventory takes 41 s leaving < 5 s reserve: child section immediately fails upstream_timeout without hanging another 45 s.
    http = network([
      {
        path: /sdwis\.water_system\/pwsid\/equals\/WA5377050\/sort\/pwsid\/1:1\/json$/,
        response: () =>
          new Promise<Response>((resolve) =>
            setTimeout(() => resolve(Response.json([{ pwsid: 'WA5377050' }])), 41000),
          ),
      },
    ]);
    const sharedTimeout = await paced(
      runToolContract(profile, { pwsid: 'WA5377050', section: 'treatment' }),
    );
    expect(sharedTimeout).toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: -32004, data: { reason: 'upstream_timeout', retryable: true } },
      },
    });
  });

  it.each([
    ['associations section', { pwsid: 'MI0002310', section: 'associations' as const }],
    ['violation_id actions', { pwsid: 'MI0002310', violation_id: '212' }],
  ])(
    'surfaces tailored enforcement association recovery on both surfaces when %s exceeds the work budget',
    async (_label, input) => {
      http = network([{ path: /sdwis\.violation_enf_assoc\//, response: hangResponse }]);
      const result = await paced(runToolContract(enforcement, input));
      expect(result).toMatchObject({
        isError: true,
        structuredContent: {
          error: {
            code: -32004,
            data: {
              reason: 'upstream_timeout',
              retryable: true,
              recovery: {
                hint: expect.stringMatching(/minutes.*latest_enforcement_id.*rtc_enforcement_id/i),
              },
            },
          },
        },
      });
      const text = JSON.stringify(result.content);
      expect(text).toContain('upstream_timeout');
      expect(text).toContain('latest_enforcement_id');
      expect(text).toContain('rtc_enforcement_id');
      expect(text).toContain('sdwis_get_violations');
    },
  );

  it('releases finished single-page and multi-page SDWIS slots immediately while bounding final-cursor replay', async () => {
    // 105 finished single-page calls (profile summary, violations, reference) never hit selection_capacity_exhausted.
    for (let i = 0; i < 105; i++) {
      const pwsid = `OH${String(i).padStart(7, '0')}`;
      http = network([{ path: waterPath, rows: [{ pwsid }] }]);
      const res = data(
        await paced(runToolContract(profile, { pwsid, section: 'summary', limit: 10 })),
      );
      expect(res).toMatchObject({ found: true, has_more: false, source_complete: true });
      http.verify();
    }

    // 105 finished multi-page selections never hit selection_capacity_exhausted; latest final cursor replays, oldest evicted.
    const cursors: { index: number; cursor: string; last: Record<string, unknown> }[] = [];
    for (let i = 0; i < 105; i++) {
      const first = data(await runToolContract(reference, { topic: 'coverage', limit: 1 }));
      expect(first.has_more).toBe(true);
      const cursor = String(first.next_cursor);
      const last = data(await runToolContract(reference, { topic: 'coverage', limit: 1, cursor }));
      expect(last.has_more).toBe(false);
      cursors.push({ index: i, cursor, last });
    }
    const newest = cursors.at(-1)!;
    expect(
      data(
        await runToolContract(reference, { topic: 'coverage', limit: 1, cursor: newest.cursor }),
      ),
    ).toEqual(newest.last);
    // Changed selector on finished replay still fails cursor_invalid.
    error(
      await runToolContract(reference, { topic: 'sources', limit: 1, cursor: newest.cursor }),
      'cursor_invalid',
    );
    // Oldest replay (beyond 100-entry replay bound) was evicted cleanly without capacity errors.
    const oldest = cursors[0]!;
    error(
      await runToolContract(reference, { topic: 'coverage', limit: 1, cursor: oldest.cursor }),
      'cursor_invalid',
    );
    // Finished final-cursor replay expires after the 15-minute TTL.
    vi.setSystemTime(Date.now() + 900001);
    error(
      await runToolContract(reference, { topic: 'coverage', limit: 1, cursor: newest.cursor }),
      'cursor_invalid',
    );
  });

  it('aborts hung label enrichment at the reserve without committing the page, and classifies staging deadline expiry as upstream_timeout', async () => {
    // Page 1 readPage succeeds, but label enrichment hangs -> 0 pages committed -> upstream_timeout.
    http = network([
      {
        path: violationPath,
        rows: [{ pwsid: 'WA5377050', violation_id: 'v1', violation_category_code: 'MR' }],
      },
      {
        path: /sdwis\.ref_code_value\/value_type\/equals\/VIOLATION_CATEGORY_CODE\//,
        response: hangResponse,
      },
    ]);
    error(await paced(runToolContract(violations, { pwsid: 'WA5377050' })), 'upstream_timeout');
    http.verify();

    // Staging exceeding the 45-second work budget fails upstream_timeout and keeps a continuation cursor valid.
    const { setStageProducer } = await import('../../src/services/sdwis/drinking-water-service.js');
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('stage deadline', 'TimeoutError')), ms);
      return controller.signal;
    });
    let hangStage = false;
    setStageProducer(async (partition, ctx) => {
      if (hangStage) {
        await new Promise<never>((_resolve, reject) =>
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true }),
        );
      }
      return {
        canvas_id: 'c-stage',
        table_name: 'violations_p',
        row_count: partition.rows.length,
        source_complete: partition.output.source_complete,
        expires_at: '2026-10-25T01:00:00Z',
        pointer: 'Inspect staged rows.',
      };
    });
    try {
      http = network([
        {
          path: violationPath,
          rows: [
            { pwsid: 'WA5377050', violation_id: 'v1' },
            { pwsid: 'WA5377050', violation_id: 'v2' },
          ],
        },
      ]);
      const input = { pwsid: 'WA5377050', stage: true, stage_max_rows: 1 };
      const p0 = data(await paced(runToolContract(violations, input)));
      expect(p0).toMatchObject({ returned: 1, has_more: true });
      const next = { ...input, cursor: String(p0.next_cursor) };
      hangStage = true;
      error(await paced(runToolContract(violations, next)), 'upstream_timeout');
      hangStage = false;
      const p1 = data(await paced(runToolContract(violations, next)));
      expect(p1).toMatchObject({
        items: [{ violation_id: 'v2' }],
        returned: 1,
        has_more: false,
        dataset: { row_count: 1 },
      });
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it('pushes population_max via lessThanEqual on water-system discovery and rejects null or over-cap rows', async () => {
    http = network([
      {
        path: '/dmapservice/sdwis.water_system/state_code/equals/MS/and/population_served_count/greaterThanEqual/0/and/population_served_count/lessThanEqual/0/and/pws_activity_code/equals/A/sort/pwsid/1:1000/json',
        rows: [
          {
            pwsid: 'MS0000001',
            state_code: 'MS',
            population_served_count: 0,
            pws_activity_code: 'A',
          },
        ],
      },
      {
        path: '/dmapservice/sdwis.water_system/state_code/equals/MS/and/population_served_count/lessThanEqual/500/and/pws_activity_code/equals/A/sort/pwsid/1:1000/json',
        rows: [
          {
            pwsid: 'MS0000002',
            state_code: 'MS',
            population_served_count: null,
            pws_activity_code: 'A',
          },
        ],
      },
    ]);
    const zeroResult = data(
      await paced(runToolContract(search, { state: 'MS', population_min: 0, population_max: 0 })),
    );
    expect(zeroResult).toMatchObject({
      effective_filters: {
        state: 'MS',
        state_basis: 'reported_legal_entity',
        population_min: 0,
        population_max: 0,
        activity: 'active',
      },
      items: [{ pwsid: 'MS0000001', population_served_count: 0 }],
      source_complete: true,
    });
    error(
      await paced(runToolContract(search, { state: 'MS', population_max: 500 })),
      'upstream_contract_changed',
    );
  });

  it('applies all five state-mode system filters on violations, preserves sparse/historical violation populations, and binds cursors', async () => {
    http = network([
      {
        path: '/dmapservice/sdwis.water_system/state_code/equals/MS/and/population_served_count/greaterThanEqual/0/and/population_served_count/lessThanEqual/500/and/primary_source_code/equals/GW/and/pws_type_code/equals/CWS/and/is_school_or_daycare_ind/equals/N/sort/pwsid/1:1000/json',
        rows: [
          {
            pwsid: 'MS0000001',
            state_code: 'MS',
            pws_type_code: 'CWS',
            primary_source_code: 'GW',
            is_school_or_daycare_ind: 'N',
            population_served_count: 250,
            pws_activity_code: 'A',
          },
          {
            pwsid: 'MS0000002',
            state_code: 'MS',
            pws_type_code: 'CWS',
            primary_source_code: 'GW',
            is_school_or_daycare_ind: 'N',
            population_served_count: 0,
            pws_activity_code: 'I',
          },
        ],
      },
      {
        path: '/dmapservice/sdwis.violation/pwsid/in/MS0000001%2CMS0000002/sort/pwsid:asc,violation_id:asc/1:1000/json',
        rows: [
          {
            pwsid: 'MS0000001',
            violation_id: 'V-NULL-POP',
            population_served_count: null,
          },
          {
            pwsid: 'MS0000002',
            violation_id: 'V-HIST-POP',
            population_served_count: 9999,
          },
        ],
      },
    ]);
    const baseInput = {
      state: 'Mississippi',
      system_type: ' cws ',
      population_min: 0,
      population_max: 500,
      source: ' gw ',
      school_or_daycare: false,
      limit: 1,
    };
    const first = data(await paced(runToolContract(violations, baseInput)));
    expect(first).toMatchObject({
      effective_filters: {
        state: 'MS',
        state_basis: 'reported_legal_entity',
        system_type: 'CWS',
        population_min: 0,
        population_max: 500,
        source: 'GW',
        school_or_daycare: false,
      },
      items: [{ pwsid: 'MS0000001', violation_id: 'V-NULL-POP', population_served_count: null }],
      returned: 1,
      has_more: true,
      source_complete: false,
    });
    const cursor = String(first.next_cursor);
    for (const mutated of [
      { ...baseInput, system_type: 'NTNCWS', cursor },
      { ...baseInput, population_min: 1, cursor },
      { ...baseInput, population_max: 600, cursor },
      { ...baseInput, source: 'SW', cursor },
      { ...baseInput, school_or_daycare: true, cursor },
      { state: 'Mississippi', limit: 1, cursor },
    ])
      error(await paced(runToolContract(violations, mutated)), 'cursor_invalid');
    const second = data(await paced(runToolContract(violations, { ...baseInput, cursor })));
    expect(second).toMatchObject({
      items: [{ pwsid: 'MS0000002', violation_id: 'V-HIST-POP', population_served_count: 9999 }],
      returned: 1,
      has_more: false,
      source_complete: false,
    });
  });

  it('supports state-mode system filters on sdwis_search_contaminants dataset violations and skips fact reads on empty cohorts', async () => {
    http = network([
      {
        path: '/dmapservice/sdwis.water_system/state_code/equals/VT/and/is_school_or_daycare_ind/equals/Y/sort/pwsid/1:1000/json',
        rows: [
          {
            pwsid: 'VT0000001',
            state_code: 'VT',
            is_school_or_daycare_ind: 'Y',
          },
        ],
      },
      {
        path: '/dmapservice/sdwis.violation/pwsid/in/VT0000001/and/contaminant_code/in/1030%2C5000/sort/pwsid:asc,violation_id:asc/1:1000/json',
        rows: [
          {
            pwsid: 'VT0000001',
            violation_id: 'V-LEAD-1',
            contaminant_code: '5000',
            population_served_count: null,
          },
        ],
      },
      {
        path: /value_type\/equals\/CONTAMINANT_CODE\//,
        rows: [
          {
            value_type: 'CONTAMINANT_CODE',
            value_code: '5000',
            value_description: 'Lead and Copper Rule',
          },
        ],
      },
      {
        path: '/dmapservice/sdwis.water_system/state_code/equals/VT/and/pws_type_code/equals/TNCWS/and/is_school_or_daycare_ind/equals/Y/sort/pwsid/1:1000/json',
        rows: [],
      },
      {
        path: /sdwis\.ref_code_value\/value_type\/equals\/PWS_TYPE_CODE\/sort\//,
        rows: [
          {
            value_type: 'PWS_TYPE_CODE',
            value_code: 'TNCWS',
            value_description: 'Transient non-community system',
          },
        ],
      },
    ]);
    const found = data(
      await paced(
        runToolContract(contaminants, {
          dataset: 'violations',
          state: 'VT',
          school_or_daycare: true,
          contaminant: 'lead',
        }),
      ),
    );
    expect(found).toMatchObject({
      effective_filters: {
        dataset: 'violations',
        state: 'VT',
        state_basis: 'reported_legal_entity',
        school_or_daycare: true,
        contaminant: '1030,5000',
      },
      items: [expect.objectContaining({ pwsid: 'VT0000001', violation_id: 'V-LEAD-1' })],
      source_complete: true,
    });
    const empty = data(
      await paced(
        runToolContract(contaminants, {
          dataset: 'violations',
          state: 'VT',
          system_type: 'tncws',
          school_or_daycare: true,
        }),
      ),
    );
    expect(empty).toMatchObject({
      effective_filters: {
        dataset: 'violations',
        state: 'VT',
        system_type: 'TNCWS',
        school_or_daycare: true,
      },
      items: [],
      returned: 0,
      has_more: false,
      source_complete: true,
    });
  });

  it('rejects invalid state-mode system filter combinations before HTTP while treating blank strings as unset', async () => {
    const invalidCalls = [
      runToolContract(violations, { system_type: 'CWS' }),
      runToolContract(violations, { school_or_daycare: false }),
      runToolContract(violations, { population_min: 0 }),
      runToolContract(violations, { population_max: 0 }),
      runToolContract(violations, { pwsid: 'WA1234567', system_type: 'CWS' }),
      runToolContract(violations, { pwsid: 'WA1234567', state: 'WA', system_type: 'CWS' }),
      runToolContract(violations, { pwsid: 'WA1234567', school_or_daycare: false }),
      runToolContract(violations, { pwsid: 'WA1234567', population_max: 0 }),
      runToolContract(violations, { pwsid: 'WA1234567', population_min: 0 }),
      runToolContract(violations, { state: 'WA', population_min: 500, population_max: 100 }),
      runToolContract(violations, { state: 'WA', system_type: 'CWS/1' }),
      runToolContract(violations, { state: 'WA', source: 'GW?1' }),
      runToolContract(contaminants, { dataset: 'violations', system_type: 'CWS' }),
      runToolContract(contaminants, { dataset: 'violations', pwsid: 'WA1234567', source: 'GW' }),
      runToolContract(contaminants, {
        dataset: 'violations',
        pwsid: 'WA1234567',
        state: 'WA',
        population_max: 0,
      }),
      runToolContract(contaminants, {
        dataset: 'violations',
        state: 'WA',
        population_min: 200,
        population_max: 100,
      }),
      runToolContract(contaminants, { dataset: 'lcr', pwsid: 'WA1234567', system_type: 'CWS' }),
      runToolContract(contaminants, {
        dataset: 'lcr',
        pwsid: 'WA1234567',
        state: 'WA',
        school_or_daycare: false,
      }),
      runToolContract(contaminants, { dataset: 'ucmr5', state: 'WA', population_max: 0 }),
      runToolContract(contaminants, { dataset: 'ucmr5', zip: '98101', source: 'GW' }),
    ];
    for (const pending of invalidCalls) error(await pending, 'invalid_selector');
    const pwsidWithState = await runToolContract(violations, {
      pwsid: 'WA1234567',
      state: 'WA',
      system_type: 'CWS',
    });
    error(pwsidWithState, 'invalid_selector');
    expect(JSON.stringify(pwsidWithState.content)).toContain('state mode');
    expect(http.calls).toEqual([]);

    // Blank strings preprocess to unset, so pwsid queries remain valid.
    http = network([
      {
        path: '/dmapservice/sdwis.violation/pwsid/in/WA1234567/sort/pwsid:asc,violation_id:asc/1:1000/json',
        rows: [],
      },
    ]);
    const blankOk = data(
      await paced(
        runToolContract(violations, { pwsid: 'WA1234567', system_type: '   ', source: '\t' }),
      ),
    );
    expect(blankOk).toMatchObject({ items: [], source_complete: true });
    expect(blankOk.effective_filters).not.toHaveProperty('system_type');
    expect(blankOk.effective_filters).not.toHaveProperty('source');
  });

  it('applies all five system filters in county confirm membership phase and isolates filtered membership caches', async () => {
    const countyRows = [
      { pwsid: 'WA0000001', county_served: 'KING' },
      { pwsid: 'WA0000002', county_served: 'KING' },
    ];
    http = network([
      // 1. Filtered county violations call
      {
        path: /geographic_area\/county_served\/equals\/KING\//,
        rows: countyRows,
      },
      {
        path: '/dmapservice/sdwis.water_system/pwsid/in/WA0000001%2CWA0000002/and/state_code/equals/WA/and/population_served_count/greaterThanEqual/100/and/population_served_count/lessThanEqual/500/and/primary_source_code/equals/GW/and/pws_type_code/equals/CWS/and/is_school_or_daycare_ind/equals/Y/sort/pwsid/1:1000/json',
        rows: [
          {
            pwsid: 'WA0000001',
            state_code: 'WA',
            population_served_count: 250,
            primary_source_code: 'GW',
            pws_type_code: 'CWS',
            is_school_or_daycare_ind: 'Y',
          },
        ],
      },
      {
        path: '/dmapservice/sdwis.violation/pwsid/in/WA0000001/sort/pwsid:asc,violation_id:asc/1:1000/json',
        rows: [{ pwsid: 'WA0000001', violation_id: 'V-COUNTY-MATCH' }],
      },
      // 2. Same filtered cohort on search_contaminants reuses cached filtered membership (no water_system/geographic_area calls)
      {
        path: '/dmapservice/sdwis.violation/pwsid/in/WA0000001/sort/pwsid:asc,violation_id:asc/1:1000/json',
        rows: [{ pwsid: 'WA0000001', violation_id: 'V-COUNTY-MATCH' }],
      },
      // 3. Unfiltered county violations call MUST NOT reuse filtered membership
      {
        path: /geographic_area\/county_served\/equals\/KING\//,
        rows: countyRows,
      },
      {
        path: '/dmapservice/sdwis.water_system/pwsid/in/WA0000001%2CWA0000002/and/state_code/equals/WA/sort/pwsid/1:1000/json',
        rows: [
          { pwsid: 'WA0000001', state_code: 'WA' },
          { pwsid: 'WA0000002', state_code: 'WA' },
        ],
      },
      {
        path: '/dmapservice/sdwis.violation/pwsid/in/WA0000001%2CWA0000002/sort/pwsid:asc,violation_id:asc/1:1000/json',
        rows: [
          { pwsid: 'WA0000001', violation_id: 'V1' },
          { pwsid: 'WA0000002', violation_id: 'V2' },
        ],
      },
      // 4. Differently-filtered county call (school_or_daycare: false) MUST NOT reuse either cache
      {
        path: /geographic_area\/county_served\/equals\/KING\//,
        rows: countyRows,
      },
      {
        path: '/dmapservice/sdwis.water_system/pwsid/in/WA0000001%2CWA0000002/and/state_code/equals/WA/and/is_school_or_daycare_ind/equals/N/sort/pwsid/1:1000/json',
        rows: [{ pwsid: 'WA0000002', state_code: 'WA', is_school_or_daycare_ind: 'N' }],
      },
      {
        path: '/dmapservice/sdwis.violation/pwsid/in/WA0000002/sort/pwsid:asc,violation_id:asc/1:1000/json',
        rows: [{ pwsid: 'WA0000002', violation_id: 'V-NON-SCHOOL' }],
      },
    ]);
    const filtered = {
      state: 'WA',
      county: 'King County',
      system_type: 'CWS',
      population_min: 100,
      population_max: 500,
      source: 'GW',
      school_or_daycare: true,
    };
    const r1 = data(await paced(runToolContract(violations, filtered)));
    expect(r1.items).toEqual([
      expect.objectContaining({ pwsid: 'WA0000001', violation_id: 'V-COUNTY-MATCH' }),
    ]);
    expect(r1.notices).not.toEqual(
      expect.arrayContaining([expect.stringContaining('Reused reported')]),
    );

    const r2 = data(
      await paced(runToolContract(contaminants, { dataset: 'violations', ...filtered })),
    );
    expect(r2.items).toEqual([
      expect.objectContaining({ pwsid: 'WA0000001', violation_id: 'V-COUNTY-MATCH' }),
    ]);
    expect(r2.notices).toEqual(
      expect.arrayContaining([expect.stringContaining('Reused reported')]),
    );

    const r3 = data(await paced(runToolContract(violations, { state: 'WA', county: 'King' })));
    expect(r3.items).toHaveLength(2);
    expect(r3.notices).not.toEqual(
      expect.arrayContaining([expect.stringContaining('Reused reported')]),
    );

    const r4 = data(
      await paced(
        runToolContract(violations, { state: 'WA', county: 'King', school_or_daycare: false }),
      ),
    );
    expect(r4.items).toEqual([
      expect.objectContaining({ pwsid: 'WA0000002', violation_id: 'V-NON-SCHOOL' }),
    ]);
    expect(r4.notices).not.toEqual(
      expect.arrayContaining([expect.stringContaining('Reused reported')]),
    );

    // 5. Unfiltered resolveMembership (UCMR) shares the unfiltered [state, county] cache entry
    const { resolveMembership } = await import(
      '../../src/services/sdwis/drinking-water-service.js'
    );
    const ucmrMembership = await paced(
      resolveMembership({ state: 'WA', county: 'King' }, createMockContext()),
    );
    expect([...ucmrMembership.pwsids]).toEqual(['WA0000001', 'WA0000002']);
    expect(ucmrMembership.reuseNotice).toContain('Reused reported');
  });

  it('enforces exact system predicates locally during county confirm when pushdown reduces to a prefix', async () => {
    http = network([
      {
        path: /geographic_area\/county_served\/equals\/PIERCE\//,
        rows: [
          { pwsid: 'WA0000010', county_served: 'PIERCE' },
          { pwsid: 'WA0000011', county_served: 'PIERCE' },
        ],
      },
      {
        path: '/dmapservice/sdwis.water_system/pwsid/in/WA0000010%2CWA0000011/and/state_code/equals/WA/and/pws_type_code/beginsWith/CWS/sort/pwsid/1:1000/json',
        rows: [
          { pwsid: 'WA0000010', state_code: 'WA', pws_type_code: 'CWS' },
          { pwsid: 'WA0000011', state_code: 'WA', pws_type_code: 'CWS+1' },
        ],
      },
      {
        path: '/dmapservice/sdwis.violation/pwsid/in/WA0000011/sort/pwsid:asc,violation_id:asc/1:1000/json',
        rows: [{ pwsid: 'WA0000011', violation_id: 'V-EXACT-LOCAL' }],
      },
    ]);
    const result = data(
      await paced(
        runToolContract(violations, { state: 'WA', county: 'Pierce', system_type: 'CWS+1' }),
      ),
    );
    expect(result).toMatchObject({
      effective_filters: {
        state: 'WA',
        county: 'PIERCE',
        system_type: 'CWS+1',
      },
      items: [expect.objectContaining({ pwsid: 'WA0000011', violation_id: 'V-EXACT-LOCAL' })],
      source_complete: true,
    });
  });

  it('emits bundled reference provenance across all five topics on initial and cursor pages without SDWIS caveats', async () => {
    const expectedTopics = [
      ['identifiers', 'https://echo.epa.gov/tools/data-downloads/sdwis-download-summary'],
      ['system_types', 'https://www.epa.gov/dwreginfo/information-about-public-water-systems'],
      ['sources', 'https://www.epa.gov/enviro/envirofacts-data-service-api'],
      [
        'standards',
        'https://www.epa.gov/ground-water-and-drinking-water/national-primary-drinking-water-regulations',
      ],
      ['coverage', 'https://echo.epa.gov/tools/data-downloads/sdwis-download-summary'],
    ] as const;
    expect(reference.output.shape.provenance.shape.retrieved_at.description).toMatch(
      /bundled reference response time/i,
    );
    for (const [topic, url] of expectedTopics) {
      const firstResult = await runToolContract(reference, { topic, limit: 1 });
      const first = data(firstResult);
      const firstText = JSON.stringify(firstResult.content);
      const expectedProvenance = {
        source: 'epa-drinking-water-mcp-server bundled reference',
        url,
        published_release: coreConfig.mcpServerVersion,
        consistency: 'bundled_reference',
        caveats: [],
        retrieved_at: '2026-10-25T00:00:00.000Z',
      };
      expect(first.provenance).toEqual(expectedProvenance);
      expect(first.has_more).toBe(true);
      expect(JSON.stringify(first.notices)).not.toContain('quarterly publication');
      expect(firstText).toContain('bundled_reference');
      expect(firstText).toContain(url);
      expect(firstText).not.toContain('EPA SDWIS DMAP');
      expect(firstText).not.toContain('sdwa-download-summary');
      const cursor = String(first.next_cursor);
      vi.setSystemTime(new Date('2026-10-25T00:00:05Z'));
      const secondResult = await runToolContract(reference, { topic, limit: 100, cursor });
      const second = data(secondResult);
      const secondText = JSON.stringify(secondResult.content);
      expect(second.provenance).toEqual({
        ...expectedProvenance,
        retrieved_at: '2026-10-25T00:00:05.000Z',
      });
      expect(second.has_more).toBe(false);
      expect(JSON.stringify(second.notices)).not.toContain('quarterly publication');
      expect(secondText).toContain('bundled_reference');
      expect(secondText).not.toContain('EPA SDWIS DMAP');
      expect(secondText).not.toContain('sdwa-download-summary');
      // Replaying the finished final cursor keeps the same bundled provenance and zero SDWIS caveat.
      const replayed = data(await runToolContract(reference, { topic, limit: 100, cursor }));
      expect(replayed).toEqual(second);
      const allItems = [
        ...(first.items as Record<string, unknown>[]),
        ...(second.items as Record<string, unknown>[]),
      ];
      if (topic === 'identifiers' || topic === 'coverage')
        expect(JSON.stringify(allItems)).not.toContain('sdwa-download-summary');
      if (topic === 'system_types') for (const row of allItems) expect(row.source).toBe(url);
      vi.setSystemTime(new Date('2026-10-25T00:00:00Z'));
    }
    const clamped = data(await runToolContract(reference, { topic: 'standards', limit: 501 }));
    expect(clamped.notices).toEqual([expect.stringContaining('clamped to 500')]);
    expect(JSON.stringify(clamped.notices)).not.toContain('quarterly publication');
    expect(http.calls).toEqual([]);
  });

  it('emits a dedicated empty-reference notice for zero-match bundled and dynamic reference queries', async () => {
    const bundledEmptyResult = await runToolContract(reference, {
      topic: 'standards',
      query: 'NONEXISTENT_TERM_XYZ',
    });
    const bundledEmpty = data(bundledEmptyResult);
    expect(bundledEmpty).toMatchObject({
      items: [],
      returned: 0,
      has_more: false,
      source_complete: true,
      notices: ['No matching reference entries; broaden or omit query.'],
    });
    expect(JSON.stringify(bundledEmptyResult.content)).toContain(
      'No matching reference entries; broaden or omit query.',
    );
    expect(JSON.stringify(bundledEmptyResult.content)).not.toContain('sdwis_get_system_profile');
    expect(JSON.stringify(bundledEmptyResult.content)).not.toContain('topic coverage');
    http = network([{ path: dictionaryPath, rows: [] }]);
    const dynamicEmptyResult = await paced(
      runToolContract(reference, { topic: 'violation_types', query: 'NONEXISTENT_TERM_XYZ' }),
    );
    const dynamicEmpty = data(dynamicEmptyResult);
    expect(dynamicEmpty.provenance).toMatchObject({
      source: 'EPA SDWIS DMAP',
      consistency: 'quarterly_non_atomic',
    });
    expect(dynamicEmpty.notices).toEqual([
      expect.stringContaining('quarterly publication'),
      'No matching reference entries; broaden or omit query.',
    ]);
    expect(JSON.stringify(dynamicEmptyResult.content)).not.toContain('sdwis_get_system_profile');
    expect(JSON.stringify(dynamicEmptyResult.content)).not.toContain('topic coverage');
  });

  it('emits exact missing-system and empty-section profile notices without pointing back to profile or summary', async () => {
    const sectionPaths = {
      geography: /^\/dmapservice\/sdwis\.geographic_area\//,
      service_areas: /^\/dmapservice\/sdwis\.service_area\//,
      treatment: /^\/dmapservice\/sdwis\.treatment\//,
      facilities: /^\/dmapservice\/sdwis\.water_system_facility\//,
    } as const;

    // 1. found: false across all 5 sections -> single missing-system notice pointing to sdwis_search_water_systems
    for (const section of [
      'summary',
      'geography',
      'service_areas',
      'treatment',
      'facilities',
    ] as const) {
      http = network(
        section === 'summary'
          ? [{ path: waterPath, rows: [] }]
          : [
              { path: waterPath, rows: [] },
              { path: sectionPaths[section], rows: [] },
            ],
      );
      const raw = await paced(runToolContract(profile, { pwsid: 'ZZ9999999', section }));
      const parsed = data(raw);
      expect(parsed).toMatchObject({ found: false, items: [], returned: 0, source_complete: true });
      const notices = parsed.notices as string[];
      expect(notices).toHaveLength(2);
      expect(notices[0]).toContain('quarterly publication');
      expect(notices[1]).toContain('sdwis_search_water_systems');
      const rendered = JSON.stringify(raw.content);
      expect(rendered).toContain('sdwis_search_water_systems');
      expect(rendered).not.toContain('sdwis_get_system_profile');
      expect(rendered).not.toContain('section summary');
      expect(rendered).not.toContain('No matching records');
      http.verify();
    }

    // 2. found: true with empty child section across all 4 child sections -> single empty-section notice
    for (const section of ['geography', 'service_areas', 'treatment', 'facilities'] as const) {
      http = network([
        { path: waterPath, rows: [{ pwsid: 'WA1234567' }] },
        { path: sectionPaths[section], rows: [] },
      ]);
      const raw = await paced(runToolContract(profile, { pwsid: 'WA1234567', section }));
      const parsed = data(raw);
      expect(parsed).toMatchObject({ found: true, items: [], returned: 0, source_complete: true });
      const notices = parsed.notices as string[];
      expect(notices).toHaveLength(2);
      expect(notices[0]).toContain('quarterly publication');
      expect(notices[1]).toContain(section);
      expect(notices[1]).toContain('WA1234567');
      const rendered = JSON.stringify(raw.content);
      expect(rendered).not.toContain('sdwis_get_system_profile');
      expect(rendered).not.toContain('section summary');
      expect(rendered).not.toContain('sdwis_search_water_systems');
      expect(rendered).not.toContain('No matching records');
      http.verify();
    }

    // 3. found: true with empty facilities selection by facility_id -> mentions facility_id, no self-pointer
    http = network([
      { path: waterPath, rows: [{ pwsid: 'WA1234567' }] },
      { path: sectionPaths.facilities, rows: [] },
    ]);
    const filteredEmpty = await paced(
      runToolContract(profile, { pwsid: 'WA1234567', section: 'facilities', facility_id: 'F-404' }),
    );
    const filteredParsed = data(filteredEmpty);
    expect(filteredParsed).toMatchObject({ found: true, items: [], returned: 0 });
    expect((filteredParsed.notices as string[])[1]).toContain('F-404');
    expect(JSON.stringify(filteredEmpty.content)).not.toContain('sdwis_get_system_profile');
    expect(JSON.stringify(filteredEmpty.content)).not.toContain('section summary');
    http.verify();

    // 4. found: true on summary -> items is [] and returned is 0 by design, with NO empty notice
    http = network([{ path: waterPath, rows: [{ pwsid: 'WA1234567', pws_name: 'Found System' }] }]);
    const foundSummary = await paced(
      runToolContract(profile, { pwsid: 'WA1234567', section: 'summary' }),
    );
    const foundSummaryParsed = data(foundSummary);
    expect(foundSummaryParsed).toMatchObject({
      found: true,
      items: [],
      returned: 0,
      system: { pwsid: 'WA1234567', pws_name: 'Found System' },
    });
    expect(foundSummaryParsed.notices).toHaveLength(1);
    expect((foundSummaryParsed.notices as string[])[0]).toContain('quarterly publication');
    http.verify();
  });

  it('reports provenance.violation_enf_assoc_quarter across all live SDWIS surfaces with 1-hour caching and zero bundled probes', async () => {
    expect(search.output.shape.provenance.shape.violation_enf_assoc_quarter.description).toMatch(
      /violation_enf_assoc.*does not date other/i,
    );

    // 1. Cold call: required read + 1 unsorted quarter probe; provenance.url remains the fact/discovery URL.
    http = network(
      [
        { path: waterPath, rows: [{ pwsid: 'MS0250008', pws_activity_code: 'A' }] },
        { path: QUARTER_PROBE_PATH, rows: [QUARTER_PROBE_ROW] },
      ],
      { allowImplicitQuarterProbe: false },
    );
    const firstRaw = await paced(runToolContract(search, { pwsid: 'MS0250008' }));
    const first = data(firstRaw);
    expect(first.provenance).toMatchObject({
      source: 'EPA SDWIS DMAP',
      url: expect.stringContaining('sdwis.water_system'),
      violation_enf_assoc_quarter: '2026Q3',
    });
    expect(JSON.stringify(firstRaw.content)).toContain('violation_enf_assoc_quarter');
    expect(JSON.stringify(firstRaw.content)).toContain('2026Q3');
    expect(http.quarterProbes).toEqual([QUARTER_PROBE_PATH]);
    http.verify();

    // 2. Subsequent calls across profile (summary + child), violations, enforcement, contaminants (violations + lcr),
    // and live reference topics within 1 hour reuse the cached quarter with ZERO extra quarter probes.
    vi.setSystemTime(Date.now() + 3500000);
    http = network(
      [
        { path: waterPath, rows: [{ pwsid: 'MS0250008', pws_name: 'Jackson' }] },
        { path: waterPath, rows: [{ pwsid: 'MS0250008' }] },
        { path: /^\/dmapservice\/sdwis\.water_system_facility\//, rows: [] },
        { path: violationPath, rows: [{ pwsid: 'MS0250008', violation_id: 'V1' }] },
        {
          path: /^\/dmapservice\/sdwis\.enforcement_action\//,
          rows: [{ pwsid: 'MS0250008', enforcement_id: 'E1' }],
        },
        { path: violationPath, rows: [{ pwsid: 'MS0250008', violation_id: 'V2' }] },
        {
          path: /^\/dmapservice\/sdwis\.lcr_sample\//,
          rows: [{ pwsid: 'MS0250008', sample_id: 'S1' }],
        },
        {
          path: /^\/dmapservice\/sdwis\.lcr_sample_result\//,
          rows: [{ pwsid: 'MS0250008', sample_id: 'S1', sample_measure: 0.002 }],
        },
        {
          path: dictionaryPath,
          rows: [{ value_type: 'VIOLATION_CODE', value_code: '01', value_description: 'MCL' }],
        },
      ],
      { allowImplicitQuarterProbe: false },
    );
    for (const raw of [
      await paced(runToolContract(profile, { pwsid: 'MS0250008', section: 'summary' })),
      await paced(runToolContract(profile, { pwsid: 'MS0250008', section: 'facilities' })),
      await paced(runToolContract(violations, { pwsid: 'MS0250008' })),
      await paced(runToolContract(enforcement, { pwsid: 'MS0250008' })),
      await paced(runToolContract(contaminants, { dataset: 'violations', pwsid: 'MS0250008' })),
      await paced(runToolContract(contaminants, { dataset: 'lcr', pwsid: 'MS0250008' })),
      await paced(runToolContract(reference, { topic: 'violation_types' })),
    ]) {
      expect(data(raw).provenance).toMatchObject({ violation_enf_assoc_quarter: '2026Q3' });
    }
    expect(http.quarterProbes).toEqual([]);
    http.verify();

    // 3. After 1 hour TTL expires, the next live SDWIS call probes once and updates the cached quarter.
    vi.setSystemTime(Date.now() + 101000);
    http = network(
      [
        { path: waterPath, rows: [{ pwsid: 'MS0250008', pws_activity_code: 'A' }] },
        {
          path: QUARTER_PROBE_PATH,
          rows: [{ ...QUARTER_PROBE_ROW, submissionyearquarter: '2026Q4' }],
        },
      ],
      { allowImplicitQuarterProbe: false },
    );
    expect(
      data(await paced(runToolContract(search, { pwsid: 'MS0250008' }))).provenance,
    ).toMatchObject({
      violation_enf_assoc_quarter: '2026Q4',
    });
    expect(http.quarterProbes).toEqual([QUARTER_PROBE_PATH]);
    http.verify();

    // 4. All five bundled reference topics never probe DMAP and never emit violation_enf_assoc_quarter.
    http = network([], { allowImplicitQuarterProbe: false });
    for (const topic of [
      'identifiers',
      'system_types',
      'sources',
      'standards',
      'coverage',
    ] as const) {
      const bundledResult = data(await runToolContract(reference, { topic }));
      expect(bundledResult.provenance).not.toHaveProperty('violation_enf_assoc_quarter');
      expect(JSON.stringify(bundledResult.notices)).not.toContain('violation_enf_assoc');
    }
    expect(http.allCalls).toEqual([]);
    http.verify();
  });

  it('reuses submissionyearquarter from violation_enf_assoc reads with zero probe calls and falls back only when empty', async () => {
    // 1. Cold section: "associations" with non-empty rows -> 0 /1:1/json probes, seeds 1-hour cache.
    http = network(
      [
        {
          path: /^\/dmapservice\/sdwis\.violation_enf_assoc\/pwsid\/in\/MS0250008\/sort\//,
          rows: [
            {
              pwsid: 'MS0250008',
              violation_id: 'V1',
              enforcement_id: 'E1',
              submissionyearquarter: '2026Q3',
            },
          ],
        },
        { path: waterPath, rows: [{ pwsid: 'MS0250008', pws_activity_code: 'A' }] },
      ],
      { allowImplicitQuarterProbe: false },
    );
    const assoc = data(
      await paced(runToolContract(enforcement, { pwsid: 'MS0250008', section: 'associations' })),
    );
    expect(assoc.provenance).toMatchObject({ violation_enf_assoc_quarter: '2026Q3' });
    // Subsequent call reuses the seeded cache with 0 probe calls.
    const followUp = data(await paced(runToolContract(search, { pwsid: 'MS0250008' })));
    expect(followUp.provenance).toMatchObject({ violation_enf_assoc_quarter: '2026Q3' });
    expect(http.quarterProbes).toEqual([]);
    http.verify();

    // 2. Cold violation_id companion read -> reuses submissionyearquarter with 0 /1:1/json probes.
    vi.setSystemTime(Date.now() + 3600001);
    http = network(
      [
        {
          path: /^\/dmapservice\/sdwis\.violation_enf_assoc\/pwsid\/equals\/MS0250008\/and\/violation_id\/equals\/V1\/sort\//,
          rows: [
            {
              pwsid: 'MS0250008',
              violation_id: 'V1',
              enforcement_id: 'E1',
              submissionyearquarter: '2026Q4',
            },
          ],
        },
        {
          path: /^\/dmapservice\/sdwis\.enforcement_action\//,
          rows: [{ pwsid: 'MS0250008', enforcement_id: 'E1' }],
        },
      ],
      { allowImplicitQuarterProbe: false },
    );
    const byViolation = data(
      await paced(runToolContract(enforcement, { pwsid: 'MS0250008', violation_id: 'V1' })),
    );
    expect(byViolation.provenance).toMatchObject({
      url: expect.stringContaining('sdwis.enforcement_action'),
      violation_enf_assoc_quarter: '2026Q4',
    });
    expect(http.quarterProbes).toEqual([]);
    http.verify();

    // 3. Cold section: "associations" with empty rows falls back to /1:1/json once.
    vi.setSystemTime(Date.now() + 3600001);
    http = network(
      [
        {
          path: /^\/dmapservice\/sdwis\.violation_enf_assoc\/pwsid\/in\/MS0250008\/sort\//,
          rows: [],
        },
        { path: QUARTER_PROBE_PATH, rows: [QUARTER_PROBE_ROW] },
      ],
      { allowImplicitQuarterProbe: false },
    );
    const emptyAssoc = data(
      await paced(runToolContract(enforcement, { pwsid: 'MS0250008', section: 'associations' })),
    );
    expect(emptyAssoc.provenance).toMatchObject({ violation_enf_assoc_quarter: '2026Q3' });
    expect(http.quarterProbes).toEqual([QUARTER_PROBE_PATH]);
    http.verify();
  });

  it('coalesces concurrent cold quarter probes, keeps peer waiters alive on one abort, and aborts the fetch when the last waiter cancels', async () => {
    // 1. Three concurrent cold callers share exactly one /1:1/json probe.
    let probeCount = 0;
    const probeResolvers: (() => void)[] = [];
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const pathname = new URL(input instanceof Request ? input.url : String(input)).pathname;
      if (pathname === QUARTER_PROBE_PATH) {
        probeCount++;
        return new Promise<Response>((resolve) => {
          probeResolvers.push(() => resolve(Response.json([QUARTER_PROBE_ROW])));
        });
      }
      const match = /pwsid\/equals\/(WA\d{7})/.exec(pathname);
      return Response.json([{ pwsid: match?.[1] ?? 'WA0000001', pws_activity_code: 'A' }]);
    });
    const call1 = runToolContract(search, { pwsid: 'WA0000001' });
    const call2 = runToolContract(search, { pwsid: 'WA0000002' });
    const call3 = runToolContract(search, { pwsid: 'WA0000003' });
    await vi.advanceTimersByTimeAsync(4000);
    expect(probeCount).toBe(1);
    expect(probeResolvers).toHaveLength(1);
    probeResolvers.shift()?.();
    const settled = await paced(Promise.all([call1, call2, call3]));
    expect(probeCount).toBe(1);
    for (const raw of settled)
      expect(data(raw).provenance).toMatchObject({ violation_enf_assoc_quarter: '2026Q3' });

    // 2. Peer waiter survival: aborting caller 1 does NOT cancel the shared probe for caller 2.
    vi.setSystemTime(Date.now() + 3600001);
    probeCount = 0;
    let probeAborted = false;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const pathname = new URL(input instanceof Request ? input.url : String(input)).pathname;
      if (pathname === QUARTER_PROBE_PATH) {
        probeCount++;
        return new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              probeAborted = true;
              reject(init.signal?.reason);
            },
            { once: true },
          );
          probeResolvers.push(() => resolve(Response.json([QUARTER_PROBE_ROW])));
        });
      }
      const match = /pwsid\/equals\/(WA\d{7})/.exec(pathname);
      return Response.json([{ pwsid: match?.[1] ?? 'WA0000001', pws_activity_code: 'A' }]);
    });
    const abortA = new AbortController();
    const peerA = runToolContract(
      search,
      { pwsid: 'WA0000004' },
      { context: { signal: abortA.signal } },
    );
    const peerB = runToolContract(search, { pwsid: 'WA0000005' });
    await vi.advanceTimersByTimeAsync(3000);
    expect(probeCount).toBe(1);
    abortA.abort(new DOMException('caller A stopped', 'AbortError'));
    const resA = await peerA;
    expect(resA).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
    });
    expect(probeAborted).toBe(false);
    probeResolvers.shift()?.();
    const resB = await paced(peerB);
    expect(data(resB).provenance).toMatchObject({ violation_enf_assoc_quarter: '2026Q3' });
    expect(probeCount).toBe(1);

    // 3. Ref-count-0 cleanup: when the sole waiter aborts, the shared probe fetch aborts with no floating request.
    vi.setSystemTime(Date.now() + 3600001);
    probeCount = 0;
    probeAborted = false;
    const abortSole = new AbortController();
    const sole = runToolContract(
      search,
      { pwsid: 'WA0000006' },
      { context: { signal: abortSole.signal } },
    );
    await vi.advanceTimersByTimeAsync(2000);
    expect(probeCount).toBe(1);
    abortSole.abort(new DOMException('sole caller stopped', 'AbortError'));
    const soleRes = await sole;
    expect(soleRes).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
    });
    expect(probeAborted).toBe(true);
    http = network([], { allowImplicitQuarterProbe: false });
  });

  it('degrades without failing the main call or caching probe failures, and preserves continuation state on abort', async () => {
    const notice =
      'Could not read EPA DMAP violation_enf_assoc submission quarter; provenance.violation_enf_assoc_quarter is omitted.';
    const failures: Exchange[] = [
      { path: QUARTER_PROBE_PATH, response: () => new Response('nope', { status: 404 }) },
      { path: QUARTER_PROBE_PATH, response: () => new Response('nope', { status: 403 }) },
      { path: QUARTER_PROBE_PATH, response: () => new Response('nope', { status: 429 }) },
      { path: QUARTER_PROBE_PATH, response: () => new Response('nope', { status: 500 }) },
      { path: QUARTER_PROBE_PATH, response: () => new Response('NOT-JSON') },
      { path: QUARTER_PROBE_PATH, rows: [] },
      {
        path: QUARTER_PROBE_PATH,
        rows: [{ ...QUARTER_PROBE_ROW, submissionyearquarter: null }],
      },
      { path: QUARTER_PROBE_PATH, response: hangResponse },
    ];
    for (const failure of failures) {
      http = network(
        [{ path: waterPath, rows: [{ pwsid: 'WA1234567', pws_activity_code: 'A' }] }, failure],
        { allowImplicitQuarterProbe: false },
      );
      const raw = await paced(runToolContract(search, { pwsid: 'WA1234567' }));
      const parsed = data(raw);
      expect(parsed.items).toHaveLength(1);
      expect(parsed.provenance).not.toHaveProperty('violation_enf_assoc_quarter');
      expect(parsed.notices).toContain(notice);
      expect(JSON.stringify(raw.content)).not.toContain('violation_enf_assoc_quarter =');
      expect(JSON.stringify(raw.content)).not.toContain('undefined');
      expect(http.quarterProbes).toEqual([QUARTER_PROBE_PATH]);
      http.verify();
    }

    // Because failures are never cached, the next call probes again and succeeds.
    http = network(
      [
        { path: waterPath, rows: [{ pwsid: 'WA1234567', pws_activity_code: 'A' }] },
        { path: QUARTER_PROBE_PATH, rows: [QUARTER_PROBE_ROW] },
      ],
      { allowImplicitQuarterProbe: false },
    );
    const recovered = data(await paced(runToolContract(search, { pwsid: 'WA1234567' })));
    expect(recovered.provenance).toMatchObject({ violation_enf_assoc_quarter: '2026Q3' });
    expect(recovered.notices).not.toContain(notice);
    http.verify();

    // Cursor continuation aborted during a cold quarter probe leaves job.step/pending intact for retry.
    vi.setSystemTime(Date.now() + 3600001);
    http = network(
      [
        {
          path: waterPath,
          rows: [
            { pwsid: 'WA1234567', state_code: 'WA', pws_activity_code: 'A' },
            { pwsid: 'WA1234568', state_code: 'WA', pws_activity_code: 'A' },
          ],
        },
        { path: QUARTER_PROBE_PATH, response: () => new Response(null, { status: 500 }) },
      ],
      { allowImplicitQuarterProbe: false },
    );
    const page1Cold = data(await paced(runToolContract(search, { state: 'WA', limit: 1 })));
    expect(page1Cold.provenance).not.toHaveProperty('violation_enf_assoc_quarter');
    const cursorCold = String(page1Cold.next_cursor);
    const abortPage2 = new AbortController();
    http = network(
      [
        {
          path: QUARTER_PROBE_PATH,
          response: (sig) => {
            abortPage2.abort(new DOMException('page 2 cancelled', 'AbortError'));
            return hangResponse(sig);
          },
        },
      ],
      { allowImplicitQuarterProbe: false },
    );
    const cancelledPage2 = await paced(
      runToolContract(
        search,
        { state: 'WA', limit: 1, cursor: cursorCold },
        { context: { signal: abortPage2.signal } },
      ),
    );
    expect(cancelledPage2).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
    });
    http.verify();
    // Retrying the exact same cursor still delivers row 2 (job.step and job.pending were not corrupted!).
    http = network([{ path: QUARTER_PROBE_PATH, rows: [QUARTER_PROBE_ROW] }], {
      allowImplicitQuarterProbe: false,
    });
    const page2 = data(
      await paced(runToolContract(search, { state: 'WA', limit: 1, cursor: cursorCold })),
    );
    expect(page2).toMatchObject({
      items: [{ pwsid: 'WA1234568' }],
      has_more: false,
      provenance: { violation_enf_assoc_quarter: '2026Q3' },
    });
    // Finished final-cursor replay retains provenance.violation_enf_assoc_quarter with zero DMAP calls.
    http.verify();
    http = network([], { allowImplicitQuarterProbe: false });
    expect(
      data(await paced(runToolContract(search, { state: 'WA', limit: 1, cursor: cursorCold }))),
    ).toEqual(page2);
    expect(http.allCalls).toEqual([]);
    http.verify();
  });

  it('skips the quarter probe when remaining budget leaves no room above the staging reserve, but still serves a warm cache', async () => {
    const { setStageProducer } = await import('../../src/services/sdwis/drinking-water-service.js');
    setStageProducer(async (partition) => ({
      canvas_id: 'c-budget',
      table_name: 'violations_p0',
      row_count: partition.rows.length,
      source_complete: partition.output.source_complete,
      expires_at: '2026-10-25T01:00:00Z',
      pointer: 'Inspect staged rows.',
    }));
    const notice =
      'Could not read EPA DMAP violation_enf_assoc submission quarter; provenance.violation_enf_assoc_quarter is omitted.';
    const fullPage = Array.from({ length: 1000 }, (_, i) => ({
      pwsid: 'WA1234567',
      violation_id: `V${String(i).padStart(4, '0')}`,
    }));
    // Cold cache: page 1 commits 1000 rows, page 2 hangs until the 40s checkpoint reserve -> 0ms probe budget -> skip probe.
    http = network(
      [
        { path: /sdwis\.violation\/.*\/1:1000\/json$/, rows: fullPage },
        { path: /sdwis\.violation\/.*\/1001:2000\/json$/, response: hangResponse },
      ],
      { allowImplicitQuarterProbe: false },
    );
    const coldBudget = data(
      await paced(runToolContract(violations, { pwsid: 'WA1234567', stage: true })),
    );
    expect(coldBudget.dataset).toMatchObject({ row_count: 1000 });
    expect(coldBudget.provenance).not.toHaveProperty('violation_enf_assoc_quarter');
    expect(coldBudget.notices).toContain(notice);
    expect(http.quarterProbes).toEqual([]);
    http.verify();

    // Seed cache via a normal call, then verify a 40s checkpointed staged call still emits the cached quarter with 0 probes.
    http = network(
      [
        { path: violationPath, rows: [{ pwsid: 'WA1234567', violation_id: 'V1' }] },
        { path: QUARTER_PROBE_PATH, rows: [QUARTER_PROBE_ROW] },
      ],
      { allowImplicitQuarterProbe: false },
    );
    expect(
      data(await paced(runToolContract(violations, { pwsid: 'WA1234567' }))).provenance,
    ).toMatchObject({
      violation_enf_assoc_quarter: '2026Q3',
    });
    http.verify();

    http = network(
      [
        { path: /sdwis\.violation\/.*\/1:1000\/json$/, rows: fullPage },
        { path: /sdwis\.violation\/.*\/1001:2000\/json$/, response: hangResponse },
      ],
      { allowImplicitQuarterProbe: false },
    );
    const warmBudget = data(
      await paced(runToolContract(violations, { pwsid: 'WA1234567', stage: true })),
    );
    expect(warmBudget.provenance).toMatchObject({ violation_enf_assoc_quarter: '2026Q3' });
    expect(warmBudget.notices).not.toContain(notice);
    expect(http.quarterProbes).toEqual([]);
    http.verify();
  });

  it('emits primary_source_code and pws_type_code (including null) on both surfaces for violations and contaminants without extra dictionary reads', async () => {
    // Live-captured DMAP violation rows from MS0250008 (SW/CWS) and NY1120111 (null/CWS, inactive).
    const rows = [
      {
        pwsid: 'MS0250008',
        violation_id: '7100102',
        primary_source_code: 'SW',
        pws_type_code: 'CWS',
        population_served_count: 189673,
        pws_activity_code: 'A',
        pop_cat_5_code: '5',
      },
      {
        pwsid: 'NY1120111',
        violation_id: '8',
        primary_source_code: null,
        pws_type_code: 'CWS',
        population_served_count: 14,
        pws_activity_code: 'N',
        pop_cat_5_code: '1',
      },
    ];
    http = network([
      {
        path: '/dmapservice/sdwis.violation/pwsid/in/MS0250008/sort/pwsid:asc,violation_id:asc/1:1000/json',
        rows: [rows[0]],
      },
      {
        path: '/dmapservice/sdwis.violation/pwsid/in/NY1120111/sort/pwsid:asc,violation_id:asc/1:1000/json',
        rows: [rows[1]],
      },
    ]);
    const msViol = data(await paced(runToolContract(violations, { pwsid: 'MS0250008' })));
    expect(msViol.items).toEqual([
      {
        pwsid: 'MS0250008',
        violation_id: '7100102',
        primary_source_code: 'SW',
        pws_type_code: 'CWS',
        population_served_count: 189673,
        contaminant_label: null,
        violation_label: null,
        violation_category_label: null,
        compliance_status_label: null,
        rule_label: null,
      },
    ]);
    const nyContam = data(
      await paced(runToolContract(contaminants, { dataset: 'violations', pwsid: 'NY1120111' })),
    );
    expect(nyContam.items).toEqual([
      {
        pwsid: 'NY1120111',
        violation_id: '8',
        primary_source_code: null,
        pws_type_code: 'CWS',
        population_served_count: 14,
        contaminant_label: null,
        violation_label: null,
        violation_category_label: null,
        compliance_status_label: null,
        rule_label: null,
      },
    ]);
    expect(http.calls).toHaveLength(2);
  });

  it('applies state-mode system cohort filters on enforcement actions and LCR, binds cursors, and shares completedMemberships across violations, actions, and LCR', async () => {
    // Live-captured VT CWS population_min >= 10001 cohort (VT0005016, VT0005053) plus enforcement and LCR rows.
    http = network([
      {
        path: '/dmapservice/sdwis.water_system/state_code/equals/VT/and/population_served_count/greaterThanEqual/10001/and/population_served_count/lessThanEqual/50000/and/primary_source_code/equals/SW/and/pws_type_code/equals/CWS/and/is_school_or_daycare_ind/equals/N/sort/pwsid/1:1000/json',
        rows: [
          {
            pwsid: 'VT0005016',
            state_code: 'VT',
            pws_type_code: 'CWS',
            primary_source_code: 'SW',
            population_served_count: 13250,
            is_school_or_daycare_ind: 'N',
          },
          {
            pwsid: 'VT0005053',
            state_code: 'VT',
            pws_type_code: 'CWS',
            primary_source_code: 'SW',
            population_served_count: 42000,
            is_school_or_daycare_ind: 'N',
          },
        ],
      },
      {
        path: '/dmapservice/sdwis.violation/pwsid/in/VT0005016%2CVT0005053/sort/pwsid:asc,violation_id:asc/1:1000/json',
        rows: [
          {
            pwsid: 'VT0005016',
            violation_id: 'V1',
            primary_source_code: 'SW',
            pws_type_code: 'CWS',
          },
        ],
      },
      // Switching to enforcement_action on the exact same cohort makes 0 extra water_system reads!
      {
        path: '/dmapservice/sdwis.enforcement_action/pwsid/in/VT0005016%2CVT0005053/sort/pwsid:asc,enforcement_id:asc/1:1000/json',
        rows: [
          {
            pwsid: 'VT0005016',
            enforcement_id: '3438231',
            enforcement_action_type_code: 'SOX',
            originator_code: 'S',
            enforcement_date: '2019-09-03 00:00:00',
          },
          {
            pwsid: 'VT0005053',
            enforcement_id: '3438235',
            enforcement_action_type_code: 'SFJ',
            originator_code: 'S',
            enforcement_date: '2022-10-19 00:00:00',
          },
        ],
      },
      {
        path: /value_type\/equals\/ENFORCEMENT_ACTION_TYPE_CODE\//,
        rows: [
          {
            value_type: 'ENFORCEMENT_ACTION_TYPE_CODE',
            value_code: 'SOX',
            value_description: 'St Compliance achieved',
          },
          {
            value_type: 'ENFORCEMENT_ACTION_TYPE_CODE',
            value_code: 'SFJ',
            value_description: 'St Formal NOV issued',
          },
        ],
      },
      {
        path: /value_type\/equals\/ORIGINATOR_CODE\//,
        rows: [{ value_type: 'ORIGINATOR_CODE', value_code: 'S', value_description: 'State' }],
      },
      // Switching to LCR on the exact same cohort also makes 0 extra water_system reads!
      {
        path: '/dmapservice/sdwis.lcr_sample/pwsid/in/VT0005016%2CVT0005053/sort/pwsid:asc,sample_id:asc/1:1000/json',
        rows: [
          {
            pwsid: 'VT0005016',
            sample_id: 'VT17959',
            sampling_start_date: '2022-06-01 00:00:00',
            sampling_end_date: '2022-09-30 00:00:00',
          },
          {
            pwsid: 'VT0005053',
            sample_id: 'VT18780',
            sampling_start_date: '2022-06-01 00:00:00',
            sampling_end_date: '2022-09-30 00:00:00',
          },
        ],
      },
      {
        path: '/dmapservice/sdwis.lcr_sample_result/pwsid/in/VT0005016%2CVT0005053/sort/pwsid:asc,sample_id:asc,sar_id:asc/1:1000/json',
        rows: [
          {
            pwsid: 'VT0005016',
            sample_id: 'VT17959',
            contaminant_code: 'PB90',
            sample_measure: 0.0074,
            sar_id: 18605636,
            unit_of_measure: 'mg/L',
          },
          {
            pwsid: 'VT0005053',
            sample_id: 'VT18780',
            contaminant_code: 'PB90',
            sample_measure: 0.0027,
            sar_id: 18942757,
            unit_of_measure: 'mg/L',
          },
        ],
      },
      {
        path: /value_type\/equals\/CONTAMINANT_CODE\//,
        rows: [{ value_type: 'CONTAMINANT_CODE', value_code: 'PB90', value_description: 'Lead' }],
      },
    ]);

    const cohort = {
      state: 'Vermont',
      system_type: ' cws ',
      population_min: 10001,
      population_max: 50000,
      source: ' sw ',
      school_or_daycare: false,
    };
    const expectedFilters = {
      state: 'VT',
      state_basis: 'reported_legal_entity',
      system_type: 'CWS',
      population_min: 10001,
      population_max: 50000,
      source: 'SW',
      school_or_daycare: false,
    };

    const violRes = data(await paced(runToolContract(violations, cohort)));
    expect(violRes).toMatchObject({ effective_filters: expectedFilters, returned: 1 });
    expect(http.calls.filter((p) => p.includes('sdwis.water_system'))).toHaveLength(1);

    const enf1 = data(await paced(runToolContract(enforcement, { ...cohort, limit: 1 })));
    expect(enf1).toMatchObject({
      effective_filters: { ...expectedFilters, section: 'actions', stage: false },
      items: [expect.objectContaining({ pwsid: 'VT0005016', enforcement_id: '3438231' })],
      returned: 1,
      has_more: true,
      notices: expect.arrayContaining([
        expect.stringContaining('Reused reported geographic membership'),
      ]),
    });
    const enfCursor = String(enf1.next_cursor);
    for (const mutated of [
      { ...cohort, system_type: 'NTNCWS', limit: 1, cursor: enfCursor },
      { ...cohort, population_min: 10002, limit: 1, cursor: enfCursor },
      { ...cohort, population_max: 49999, limit: 1, cursor: enfCursor },
      { ...cohort, source: 'GW', limit: 1, cursor: enfCursor },
      { ...cohort, school_or_daycare: true, limit: 1, cursor: enfCursor },
      { state: 'Vermont', limit: 1, cursor: enfCursor },
    ])
      error(await paced(runToolContract(enforcement, mutated)), 'cursor_invalid');
    const enf2 = data(
      await paced(runToolContract(enforcement, { ...cohort, limit: 1, cursor: enfCursor })),
    );
    expect(enf2).toMatchObject({
      items: [expect.objectContaining({ pwsid: 'VT0005053', enforcement_id: '3438235' })],
      returned: 1,
      has_more: false,
    });

    const lcr1 = data(
      await paced(runToolContract(contaminants, { dataset: 'lcr', ...cohort, limit: 1 })),
    );
    expect(lcr1).toMatchObject({
      effective_filters: { ...expectedFilters, dataset: 'lcr', stage: false },
      items: [expect.objectContaining({ pwsid: 'VT0005016', sample_id: 'VT17959' })],
      returned: 1,
      has_more: true,
      notices: expect.arrayContaining([
        expect.stringContaining('Reused reported geographic membership'),
      ]),
    });
    const lcrCursor = String(lcr1.next_cursor);
    for (const mutated of [
      { dataset: 'lcr' as const, ...cohort, system_type: 'TNCWS', limit: 1, cursor: lcrCursor },
      { dataset: 'lcr' as const, ...cohort, population_min: 0, limit: 1, cursor: lcrCursor },
      { dataset: 'lcr' as const, ...cohort, school_or_daycare: true, limit: 1, cursor: lcrCursor },
    ])
      error(await paced(runToolContract(contaminants, mutated)), 'cursor_invalid');
    const lcr2 = data(
      await paced(
        runToolContract(contaminants, { dataset: 'lcr', ...cohort, limit: 1, cursor: lcrCursor }),
      ),
    );
    expect(lcr2).toMatchObject({
      items: [expect.objectContaining({ pwsid: 'VT0005053', sample_id: 'VT18780' })],
      returned: 1,
      has_more: false,
    });
    // Still only 1 water_system inventory read across all 3 tools!
    expect(http.calls.filter((p) => p.includes('sdwis.water_system'))).toHaveLength(1);
  });

  it('applies cohort filters in county confirm for enforcement actions and LCR and rejects disallowed modes pre-HTTP', async () => {
    const disallowed = [
      // Missing state
      runToolContract(enforcement, { system_type: 'CWS' }),
      runToolContract(enforcement, { school_or_daycare: false }),
      runToolContract(enforcement, { population_min: 0 }),
      runToolContract(enforcement, { population_max: 0 }),
      runToolContract(contaminants, { dataset: 'lcr', system_type: 'CWS' }),
      runToolContract(contaminants, { dataset: 'lcr', school_or_daycare: false }),
      runToolContract(contaminants, { dataset: 'lcr', population_min: 0 }),
      // PWSID mode (with or without state), including falsy false/0
      runToolContract(enforcement, { pwsid: 'WA1234567', system_type: 'CWS' }),
      runToolContract(enforcement, { pwsid: 'WA1234567', state: 'WA', system_type: 'CWS' }),
      runToolContract(enforcement, { pwsid: 'WA1234567', school_or_daycare: false }),
      runToolContract(enforcement, { pwsid: 'WA1234567', population_min: 0 }),
      runToolContract(enforcement, { pwsid: 'WA1234567', population_max: 0 }),
      runToolContract(contaminants, { dataset: 'lcr', pwsid: 'WA1234567', system_type: 'CWS' }),
      runToolContract(contaminants, {
        dataset: 'lcr',
        pwsid: 'WA1234567',
        state: 'WA',
        school_or_daycare: false,
      }),
      runToolContract(contaminants, { dataset: 'lcr', pwsid: 'WA1234567', population_max: 0 }),
      // Disallowed enforcement sections / violation_id
      runToolContract(enforcement, {
        pwsid: 'WA1234567',
        section: 'associations',
        system_type: 'CWS',
      }),
      runToolContract(enforcement, {
        state: 'WA',
        section: 'associations',
        school_or_daycare: false,
      }),
      runToolContract(enforcement, {
        pwsid: 'WA1234567',
        state: 'WA',
        section: 'associations',
        population_min: 0,
      }),
      runToolContract(enforcement, {
        pwsid: 'WA1234567',
        violation_id: 'V1',
        system_type: 'CWS',
      }),
      runToolContract(enforcement, {
        state: 'WA',
        violation_id: 'V1',
        school_or_daycare: false,
      }),
      runToolContract(enforcement, {
        pwsid: 'WA1234567',
        state: 'WA',
        violation_id: 'V1',
        population_max: 0,
      }),
      // Disallowed UCMR5 dataset
      runToolContract(contaminants, { dataset: 'ucmr5', state: 'WA', school_or_daycare: false }),
      runToolContract(contaminants, { dataset: 'ucmr5', zip: '98101', population_min: 0 }),
      // Reversed population bounds
      runToolContract(enforcement, { state: 'WA', population_min: 500, population_max: 100 }),
      runToolContract(contaminants, {
        dataset: 'lcr',
        state: 'WA',
        population_min: 500,
        population_max: 100,
      }),
    ];
    for (const pending of disallowed) error(await pending, 'invalid_selector');
    expect(http.calls).toEqual([]);

    // Blank strings preprocess to unset, so PWSID enforcement/LCR calls succeed.
    http = network([
      {
        path: '/dmapservice/sdwis.enforcement_action/pwsid/in/WA1234567/sort/pwsid:asc,enforcement_id:asc/1:1000/json',
        rows: [],
      },
      // County confirm applies all 5 cohort filters for enforcement actions and reuses membership for LCR.
      {
        path: /geographic_area\/county_served\/equals\/CHITTENDEN\//,
        rows: [
          { pwsid: 'VT0005053', county_served: 'CHITTENDEN' },
          { pwsid: 'VT0005091', county_served: 'CHITTENDEN' },
        ],
      },
      {
        path: '/dmapservice/sdwis.water_system/pwsid/in/VT0005053%2CVT0005091/and/state_code/equals/VT/and/population_served_count/greaterThanEqual/10000/and/population_served_count/lessThanEqual/50000/and/primary_source_code/equals/SW/and/pws_type_code/equals/CWS/and/is_school_or_daycare_ind/equals/N/sort/pwsid/1:1000/json',
        rows: [
          {
            pwsid: 'VT0005053',
            state_code: 'VT',
            population_served_count: 42000,
            primary_source_code: 'SW',
            pws_type_code: 'CWS',
            is_school_or_daycare_ind: 'N',
          },
        ],
      },
      {
        path: '/dmapservice/sdwis.enforcement_action/pwsid/in/VT0005053/sort/pwsid:asc,enforcement_id:asc/1:1000/json',
        rows: [{ pwsid: 'VT0005053', enforcement_id: 'E-CHITT' }],
      },
      {
        path: '/dmapservice/sdwis.lcr_sample/pwsid/in/VT0005053/sort/pwsid:asc,sample_id:asc/1:1000/json',
        rows: [{ pwsid: 'VT0005053', sample_id: 'S-CHITT' }],
      },
      {
        path: '/dmapservice/sdwis.lcr_sample_result/pwsid/in/VT0005053/sort/pwsid:asc,sample_id:asc,sar_id:asc/1:1000/json',
        rows: [{ pwsid: 'VT0005053', sample_id: 'S-CHITT', sar_id: 1 }],
      },
    ]);

    const blankEnf = data(
      await paced(
        runToolContract(enforcement, { pwsid: 'WA1234567', system_type: '  ', source: '\t' }),
      ),
    );
    expect(blankEnf.effective_filters).not.toHaveProperty('system_type');
    expect(blankEnf.effective_filters).not.toHaveProperty('source');

    const countyCohort = {
      state: 'VT',
      county: 'Chittenden County',
      system_type: 'CWS',
      population_min: 10000,
      population_max: 50000,
      source: 'SW',
      school_or_daycare: false,
    };
    const enfCounty = data(await paced(runToolContract(enforcement, countyCohort)));
    expect(enfCounty.items).toEqual([
      expect.objectContaining({ pwsid: 'VT0005053', enforcement_id: 'E-CHITT' }),
    ]);
    const lcrCounty = data(
      await paced(runToolContract(contaminants, { dataset: 'lcr', ...countyCohort })),
    );
    expect(lcrCounty.items).toEqual([
      expect.objectContaining({ pwsid: 'VT0005053', sample_id: 'S-CHITT' }),
    ]);
    expect(lcrCounty.notices).toEqual(
      expect.arrayContaining([expect.stringContaining('Reused reported geographic membership')]),
    );
  });
});
