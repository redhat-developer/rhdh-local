import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeStreak,
  buildWorkflowBlocks,
  buildDigestPayload,
} from './nightly-report.ts';

describe('computeStreak', () => {
  it('counts consecutive red runs newest-first and stops at green', () => {
    const runs = [
      { id: 3, run_number: 3, html_url: '', created_at: '2026-12-03T00:00:00Z', status: 'completed', conclusion: 'failure' },
      { id: 2, run_number: 2, html_url: '', created_at: '2026-12-02T00:00:00Z', status: 'completed', conclusion: 'failure' },
      { id: 1, run_number: 1, html_url: '', created_at: '2026-12-01T00:00:00Z', status: 'completed', conclusion: 'success' },
    ];
    const s = computeStreak(runs);
    assert.equal(s.n, 2);
    assert.equal(s.since, '2026-12-02T00:00:00Z');
  });

  it('skips in-progress and cancelled without ending the streak', () => {
    const runs = [
      { id: 4, run_number: 4, html_url: '', created_at: '2026-12-04T00:00:00Z', status: 'in_progress', conclusion: null },
      { id: 3, run_number: 3, html_url: '', created_at: '2026-12-03T00:00:00Z', status: 'completed', conclusion: 'cancelled' },
      { id: 2, run_number: 2, html_url: '', created_at: '2026-12-02T00:00:00Z', status: 'completed', conclusion: 'timed_out' },
    ];
    const s = computeStreak(runs);
    assert.equal(s.n, 1);
    assert.equal(s.since, '2026-12-02T00:00:00Z');
  });
});

describe('buildWorkflowBlocks', () => {
  it('builds history icons per failing leg', () => {
    const blocks = buildWorkflowBlocks({
      name: 'Nightly',
      since: '2026-12-01',
      streak: '2',
      runUrl: 'https://example/run',
      runNo: '9',
      runDate: '2026-12-03 00:00 UTC',
      jira: 'RHDHBUGS-1',
      runsJobs: [
        [
          { name: 'leg-a', html_url: 'https://example/job/a', conclusion: 'failure' },
          { name: 'leg-b', html_url: 'https://example/job/b', conclusion: 'success' },
        ],
        [
          { name: 'leg-a', html_url: 'https://example/job/a2', conclusion: 'success' },
        ],
      ],
    });
    const section = blocks[0]!;
    assert.match(section.text!.text, /leg-a/);
    assert.match(section.text!.text, /🔴🟢/);
    assert.equal(blocks.some((b) => b.type === 'context'), true);
  });

  it('escapes Slack mrkdwn in workflow names', () => {
    const blocks = buildWorkflowBlocks({
      name: 'Nightly <http://evil|x> & <@U123>',
      since: '2026-12-01',
      streak: '1',
      runUrl: 'https://example/run',
      runNo: '1',
      runDate: '2026-12-03 00:00 UTC',
      jira: '',
      runsJobs: [
        [{ name: 'leg-a', html_url: 'https://example/job/a', conclusion: 'failure' }],
      ],
    });
    const text = blocks[0]!.text!.text;
    assert.match(
      text,
      /\*Nightly &lt;http:\/\/evil\|x&gt; &amp; &lt;@U123&gt;\*/,
    );
    assert.doesNotMatch(text, /<http:\/\/evil\|x>/);
    assert.doesNotMatch(text, /<@U123>/);
  });
});

describe('buildDigestPayload', () => {
  it('uses failure header when failing > 0', () => {
    const p = buildDigestPayload('rhdh-operator', '2026-12-16', [], 2);
    assert.match(p.text, /🔴/);
    assert.match(p.text, /2 nightly/);
  });

  it('uses all-green payload when failing is 0', () => {
    const p = buildDigestPayload('rhdh-chart', '2026-12-16', [], 0);
    assert.match(p.text, /🟢/);
    assert.match(p.text, /all nightlies green/);
  });
});
