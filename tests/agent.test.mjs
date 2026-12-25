import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePR, parseDecision, makeTools, runAgent, callGemini, MAX_STEPS, TOOLS, TOOL_DEFINITIONS } from '../agent.js';

const sha = 'a'.repeat(40);
const context = { page: { url: 'https://github.com/example/repo/pull/42/files', name: 'Example PR' }, accessibilityTree: { nodes: [{ id: 1 }], omittedNodes: 0 } };
const PR = { title: 'Fix calculation', body: 'PR body', user: { login: 'author' }, head: { sha }, base: { ref: 'main' },
  state: 'open', merged: false, mergeable: true, additions: 90, deletions: 30, changed_files: 4 };
const response = (data, link = '') => new Response(JSON.stringify(data), { status: 200, headers: { link } });
function fixtureFetch(url, options) {
  assert.equal(options.method, 'GET');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'error');
  assert.ok(url.startsWith('https://api.github.com/repos/example/repo/'));
  if (url.includes('/reviews?')) return response([{ user: { login: 'reviewer' }, state: 'CHANGES_REQUESTED', commit_id: 'b'.repeat(40), body: 'Fix edge case' }]);
  if (url.includes('/comments?')) return response([{ path: 'calc.js', body: 'Edge case', line: 3 }]);
  if (url.includes('/check-runs?')) return response({ total_count: 1, check_runs: [{ name: 'test', status: 'completed', conclusion: 'failure' }] });
  if (url.includes('/status?')) return response({ state: 'pending', statuses: [] });
  if (url.includes('/files?')) return response([{ filename: 'calc.js', status: 'modified', additions: 90, deletions: 30, patch: '+return 1;' }], '<next>; rel="next"');
  return response(PR);
}
const tool = name => JSON.stringify({ action: 'tool', tool: name, answer: '' });
const final = answer => JSON.stringify({ action: 'final', tool: '', answer });
const options = { context, tokenCount: 120, question: 'Review PR', model: 'mock', apiKey: 'fake-key', fetchImpl: fixtureFetch };
const scripted = (...raws) => {
  let i = 0;
  return async () => ({ raw: raws[i++], usage: { promptTokenCount: 100 } });
};

test('only valid github.com PR URLs are accepted', () => {
  assert.equal(parsePR(context.page.url).number, 42);
  for (const url of ['https://github.com.evil.test/a/b/pull/1','http://github.com/a/b/pull/1','https://github.com/a/b/issues/1','https://x@github.com/a/b/pull/1','https://github.com/a/b/pull/999999999999999999999']) assert.equal(parsePR(url), null);
});
test('schemas and invalid actions', () => {
  assert.equal(TOOL_DEFINITIONS.length, Object.keys(TOOLS).length);
  assert.throws(() => parseDecision(tool('delete_pr')));
  assert.throws(() => parseDecision('invalid'));
  assert.throws(() => parseDecision(final('')));
  assert.equal(parseDecision(tool('get_ci_checks')).tool, 'get_ci_checks');
});
test('tools compute exact metrics, label stale reviews and partial results', async () => {
  let prCalls = 0;
  const tools = makeTools({ context, fetchImpl: (url, opt) => {
    if (url.endsWith('/pulls/42')) prCalls++;
    return fixtureFetch(url, opt);
  } });
  const r = await tools.execute('calculate_pr_metrics');
  assert.equal(r.totalLinesChanged, 120);
  assert.equal(r.netLinesChanged, 60);
  assert.equal(r.meanLinesChangedPerFile, 30);
  assert.equal((await tools.execute('get_pr_reviews')).reviews[0].onCurrentHead, false);
  assert.equal((await tools.execute('get_ci_checks')).checkRuns[0].conclusion, 'failure');
  assert.equal((await tools.execute('get_changed_files')).partial, true);
  assert.equal((await tools.execute('get_page_context')).nodeCount, 1);
  assert.equal(prCalls, 1);
  assert.equal((await tools.execute('get_pr_details', { url: 'https://example.org' })).ok, false);
  assert.equal((await tools.execute('constructor')).ok, false);
});
test('multi-call history includes all previous model decisions and tool evidence; trace exports safely', async () => {
  const choices = ['get_page_context','get_pr_details','get_pr_reviews','get_ci_checks','get_changed_files','calculate_pr_metrics'].map(tool).concat(final('CI failure; changes requested on older SHA. 120 changed lines.'));
  let call = 0;
  const trace = await runAgent({ ...options, modelCall: async ({ contents }) => {
    assert.equal(contents.length, 1 + call * 2);
    assert.match(contents[0].parts[0].text, /Review PR/);
    if (call > 0) assert.equal(JSON.parse(contents.at(-1).parts[0].text).result.ok, true);
    return { raw: choices[call++], usage: { promptTokenCount: 100 } };
  } });
  assert.equal(trace.status, 'completed');
  assert.equal(call, 7);
  assert.equal(trace.events.filter(e => e.type === 'tool_result').length, 6);
  assert.match(trace.answer, /get_changed_files/);
  assert.doesNotMatch(JSON.stringify(trace), /fake-key/);
});
test('premature final rejected and invalid JSON can recover', async () => {
  const trace = await runAgent({ ...options, modelCall: scripted(final('unsupported'), 'bad json', tool('get_pr_details'), tool('get_pr_reviews'), tool('get_ci_checks'), final('Evidence collected')) });
  assert.equal(trace.status, 'completed');
  assert.equal(trace.events.filter(e => e.type === 'validation_error').length, 2);
});
test('friendly errors, no unsupported CI conclusions, and bounded loop', async () => {
  const denied = async () => new Response('{}', { status: 403 });
  const trace = await runAgent({ ...options, fetchImpl: denied, modelCall: scripted(tool('get_pr_details'), tool('get_pr_reviews'), tool('get_ci_checks'), final('Cannot verify')) });
  assert.match(trace.answer, /Evidence unavailable/);
  assert.match(trace.events.find(e => e.type === 'tool_result').result.error, /rate limit/);
  const limited = await runAgent({ ...options, modelCall: async () => ({ raw: tool('get_pr_details') }) });
  assert.equal(limited.status, 'step_limit');
  assert.equal(limited.events.filter(e => e.type === 'model_request').length, MAX_STEPS);
});
test('cancelled runs return an exportable trace', async () => {
  const ctl = new AbortController(); ctl.abort();
  const trace = await runAgent({ ...options, signal: ctl.signal, modelCall: async () => { throw Error('must not call'); } });
  assert.equal(trace.status, 'cancelled');
});
test('Gemini adapter sends JSON schema and discards thought parts', async () => {
  const result = await callGemini({ model: 'example', apiKey: 'local', contents: [], fetchImpl: async (url, opts) => {
    assert.match(url, /:generateContent$/);
    assert.equal(opts.headers['x-goog-api-key'], 'local');
    assert.equal(JSON.parse(opts.body).generationConfig.responseMimeType, 'application/json');
    return response({ candidates: [{ content: { parts: [{ thought: true, text: 'not logged' }, { text: final('done') }] } }] });
  } });
  assert.equal(result.raw, final('done'));
});
test('manual PR URL works on non-PR pages or with no capture and rejects invalid overrides', async () => {
  const trimmed = parsePR('  https://github.com/example/repo/pull/42  ');
  assert.equal(trimmed.number, 42);

  const nonPRContext = { page: { url: 'https://example.org/docs', name: 'Docs' }, accessibilityTree: { nodes: [{ id: 1 }], omittedNodes: 0 } };
  const manualTools = makeTools({ context: nonPRContext, tokenCount: 55, prUrl: 'https://github.com/example/repo/pull/42', fetchImpl: fixtureFetch });
  assert.equal(manualTools.targetSource, 'manual');
  assert.equal(manualTools.target.number, 42);
  const pageCtx = await manualTools.execute('get_page_context');
  assert.equal(pageCtx.targetSource, 'manual');
  assert.equal(pageCtx.pageName, 'Docs');
  assert.equal(pageCtx.pageUrl, 'https://example.org/docs');
  assert.equal(pageCtx.tokenCount, 55);

  const noCaptureTrace = await runAgent({
    context: null,
    prUrl: 'https://github.com/example/repo/pull/42',
    question: 'Review PR',
    model: 'mock',
    apiKey: 'fake-key',
    fetchImpl: fixtureFetch,
    modelCall: scripted(tool('get_pr_details'), tool('get_pr_reviews'), tool('get_ci_checks'), final('Manual review complete')),
  });
  assert.equal(noCaptureTrace.status, 'completed');
  assert.equal(noCaptureTrace.targetSource, 'manual');
  assert.equal(noCaptureTrace.target.number, 42);

  assert.throws(() => makeTools({ context, prUrl: 'https://example.org/not-a-pr', fetchImpl: fixtureFetch }));
  assert.throws(() => makeTools({ context: nonPRContext, fetchImpl: fixtureFetch }));
});
