// Prototype tests: scoped constitution, enriched format, rule language, conformance.
// Run: RULINGS_EMBED_LOCAL_ONLY=1 node --test test/scoped.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import * as L from '../src/lib/rulings.mjs';
import * as Sc from '../src/lib/scopes.mjs';
import { parseRules, conform } from '../src/lib/conform.mjs';

const TOOL = new URL('../bin/rulings.mjs', import.meta.url).pathname;
const OFF = { ...process.env, RULINGS_ONE_TIME_GATE: 'off' };
const g = (d, ...a) => execFileSync('git', ['-C', d, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function repo() {
  const d = mkdtempSync(join(tmpdir(), 'rulings-scoped-'));
  g(d, 'init', '-q', '-b', 'main');
  mkdirSync(join(d, 'rulings')); writeFileSync(join(d, 'rulings', '.gitkeep'), '');
  writeFileSync(join(d, '.gitignore'), '.cache/\n');
  g(d, 'config', 'user.email', 't@example.invalid'); g(d, 'config', 'user.name', 't');
  g(d, 'add', '-A'); g(d, 'commit', '-qm', 'seed');
  return d;
}
const cli = (d, args, input) => spawnSync('node', [TOOL, '--repo', d, ...args], { encoding: 'utf8', env: OFF, input });
let seq = 0;
const rec = (over = {}) => ({ date: '2026-12-30', session: 's', message: `m-${++seq}`, kind: 'typed', words: `Words ${seq}`, question: `Question ${seq}?`, ...over });
function record(d, r, extra = []) {
  const f = join(mkdtempSync(join(tmpdir(), 'rec-')), 'r.json'); writeFileSync(f, JSON.stringify(r));
  return cli(d, ['record', f, '--no-push', '--json', ...extra]);
}

test('scope tree: add, validate, depth limit, cycles', () => {
  const d = repo();
  assert.equal(cli(d, ['scope', 'add', 'root', '--parent', 'null', '--owner', 'alice']).status, 0);
  assert.equal(cli(d, ['scope', 'add', 'org:acme', '--parent', 'root', '--owner', 'alice']).status, 0);
  assert.equal(cli(d, ['scope', 'add', 'product:arboretum', '--parent', 'org:acme', '--owner', 'alice']).status, 0);
  assert.equal(cli(d, ['scope', 'add', 'domain:authorization', '--parent', 'product:arboretum', '--owner', 'bob']).status, 0);
  const tree = Sc.loadScopes(d);
  assert.deepEqual(Sc.scopeChain(tree, 'domain:authorization'), ['root', 'org:acme', 'product:arboretum', 'domain:authorization']);
  assert.deepEqual(Sc.validateScopes(tree, d), []);
  const deep = { scopes: { root: { owner: 'a', parent: null } } };
  let parent = 'root';
  for (let i = 1; i <= 7; i++) { const n = `s${i}`; deep.scopes[n] = { owner: 'a', parent }; parent = n; }
  assert.ok(Sc.validateScopes(deep, d).some((e) => /deeper than the limit/.test(e)));
  const cyc = { scopes: { root: { owner: 'a', parent: null }, a: { owner: 'a', parent: 'b' }, b: { owner: 'a', parent: 'a' } } };
  assert.ok(Sc.validateScopes(cyc, d).some((e) => /cycle/.test(e)));
  assert.equal(cli(d, ['scope', 'add', 'x', '--parent', 'nope', '--owner', 'a']).status, 2);
});

test('laws are immutable below their scope; owner must record them', () => {
  const d = repo();
  cli(d, ['scope', 'add', 'root', '--parent', 'null', '--owner', 'alice']);
  cli(d, ['scope', 'add', 'org:acme', '--parent', 'root', '--owner', 'alice']);
  cli(d, ['scope', 'add', 'domain:auth', '--parent', 'org:acme', '--owner', 'bob']);
  const law = record(d, rec({ decider: 'bob', words: 'Scopes attenuate authority' }), ['--scope', 'root', '--type', 'law', '--policy', 'immutable']);
  assert.notEqual(law.status, 0);
  assert.match(law.stderr, /owner of root \(alice\)/);
  const okLaw = record(d, rec({ decider: 'alice', words: 'Scopes attenuate authority' }), ['--scope', 'root', '--type', 'law', '--policy', 'immutable']);
  assert.equal(okLaw.status, 0, okLaw.stderr);
  // a child scope cannot override an immutable law
  const id = JSON.parse(okLaw.stdout).id;
  const child = record(d, rec({ decider: 'bob' }), ['--scope', 'domain:auth', '--overrides', id]);
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /immutable|law/i);
});

test('narrowable can be narrowed, overridable can be overridden; effective set resolves', () => {
  const d = repo();
  for (const [n, p] of [['root', 'null'], ['org:acme', 'root'], ['domain:auth', 'org:acme']]) cli(d, ['scope', 'add', n, '--parent', p, '--owner', 'alice']);
  const r1 = record(d, rec({ words: 'Postgres only' }), ['--scope', 'org:acme', '--policy', 'narrowable']);
  assert.equal(r1.status, 0, r1.stderr);
  const id = JSON.parse(r1.stdout).id;
  const over = record(d, rec({ words: 'Use Redis for queues' }), ['--scope', 'domain:auth', '--overrides', id]);
  assert.notEqual(over.status, 0, 'overrides must be refused on narrowable');
  const narrow = record(d, rec({ words: 'Postgres only, and no Redis for queues either' }), ['--scope', 'domain:auth', '--narrows', id]);
  assert.equal(narrow.status, 0, narrow.stderr);
  const eff = Sc.resolveEffective(Sc.allMetas(L.repo(d)), Sc.loadScopes(d), 'domain:auth');
  assert.ok(eff.effective.some((m) => m.narrows.includes(id)));
  const view = JSON.parse(cli(d, ['scope', 'effective', '--scope', 'domain:auth', '--json']).stdout);
  assert.deepEqual(view.chain, ['root', 'org:acme', 'domain:auth']);
  const chk = cli(d, ['check']);
  assert.equal(chk.status, 0, chk.stderr);
});

test('record-v2 format: headers and maintained sections; immutable headers cannot change', () => {
  const d = repo();
  cli(d, ['scope', 'add', 'root', '--parent', 'null', '--owner', 'alice']);
  const r = record(d, rec({ decider: 'alice', appliesTo: { surfaces: ['api'], paths: ['src/**'] }, rules: 'rule no_grant:\n  forbid: imports("grant")' }), ['--scope', 'root']);
  assert.equal(r.status, 0, r.stderr);
  const p = join(d, JSON.parse(r.stdout).path);
  const src = readFileSync(p, 'utf8');
  assert.match(src, /^scope: root$/m); assert.match(src, /^type: ruling$/m); assert.match(src, /^policy: narrowable$/m); assert.match(src, /^rules: 1$/m);
  assert.match(src, /## Applies to/); assert.match(src, /~~~rulings/); assert.match(src, /- format: record-v2/);
  assert.equal(cli(d, ['check']).status, 0);
  // tamper with an immutable header field
  writeFileSync(p, src.replace('scope: root', 'scope: other'));
  g(d, 'commit', '-qam', 'tamper');
  const chk = cli(d, ['check']);
  assert.notEqual(chk.status, 0);
  assert.match(chk.stderr, /immutable header field "scope" changed/);
});

test('rule parser: closed vocabulary, structure errors', () => {
  assert.deepEqual(parseRules('rule a:\n  when: changed(api)\n  forbid: imports("grant")\n  evidence: check("true")\n  message: hi').errors, []);
  assert.ok(parseRules('rule a:\n  forbid: made_up("x")').errors.some((e) => /unknown predicate/.test(e)));
  assert.ok(parseRules('rule a:\n  forbid: imports("x")', 2).errors.some((e) => /unsupported rules version/.test(e)));
  assert.ok(parseRules('rule a:\n  forbid: imports("x")\n  require: path("y")').errors.some((e) => /exactly one/.test(e)));
});

function changeRepo() {
  const d = repo();
  for (const [n, p] of [['root', 'null'], ['org:acme', 'root'], ['domain:auth', 'org:acme']]) cli(d, ['scope', 'add', n, '--parent', p, '--owner', 'alice']);
  const law = record(d, rec({ decider: 'alice', words: 'Scopes never create authority', rules: 'rule no_grant:\n  when: changed(api)\n  forbid: imports("grant")\n  evidence: check("test -f src/ok.flag")\n  message: "Use the authority builder."' }), ['--scope', 'org:acme', '--type', 'law', '--policy', 'immutable']);
  assert.equal(law.status, 0, law.stderr);
  writeFileSync(join(d, 'src-file.txt'), 'x\n');
  g(d, 'add', '-A'); g(d, 'commit', '-qm', 'change');
  return { d, lawId: JSON.parse(law.stdout).id };
}
const change = (d, files) => { for (const [p, c] of Object.entries(files)) { mkdirSync(join(d, p.split('/').slice(0, -1).join('/')), { recursive: true }); writeFileSync(join(d, p), c); } g(d, 'add', '-A'); g(d, 'commit', '-qm', 'c'); };

test('conform: violates, needs_decision (evidence missing), conforms', () => {
  const { d } = changeRepo();
  change(d, { 'acme/api/handler.ts': 'import { grant } from "./auth";\ngrant();\n' });
  let v = conform(L.repo(d), { base: 'HEAD~1', head: 'HEAD' });
  assert.equal(v.conformance.result, 'blocked');
  assert.equal(v.conformance.scope, 'org:acme');
  assert.ok(v.conformance.findings.some((f) => f.rule === 'no_grant' && f.outcome === 'violates'));
  // evidence check missing -> unknown blocks even though the rule passes
  change(d, { 'acme/api/other.ts': 'export const x = 1;\n' });
  v = conform(L.repo(d), { base: 'HEAD~1', head: 'HEAD' });
  assert.equal(v.conformance.result, 'blocked');
  change(d, { 'acme/api/ok.flag': 'ok\n' });
  v = conform(L.repo(d), { base: 'HEAD~1', head: 'HEAD', runChecks: false });
  assert.equal(v.conformance.result, 'needs_human_decision', 'checks disabled -> unknown, never pass');
});

test('conform: ruleless law needs a human; exception covers a violation; CLI exit codes', () => {
  const d = repo();
  cli(d, ['scope', 'add', 'root', '--parent', 'null', '--owner', 'alice']);
  cli: {
    const law = record(d, rec({ decider: 'alice', words: 'Keep the kernel small' }), ['--scope', 'root', '--type', 'law', '--policy', 'immutable']);
    assert.equal(law.status, 0, law.stderr);
  }
  change(d, { 'docs/x.md': 'hello\n' });
  const out = cli(d, ['conform', '--base', 'HEAD~1', '--head', 'HEAD', '--json']);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(JSON.parse(out.stdout).result, 'needs_human_decision');
  assert.equal(JSON.parse(out.stdout).findings[0].kind, 'ruleless-law');
  // blocked exits 1
  const r = record(d, rec({ decider: 'alice', words: 'No docs', rules: 'rule no_docs:\n  forbid: path("docs/**")' }), ['--scope', 'root']);
  assert.equal(r.status, 0, r.stderr);
  change(d, { 'docs/y.md': 'more\n' });
  const blocked = cli(d, ['conform', '--base', 'HEAD~1', '--head', 'HEAD']);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stdout, /blocked/);
  // evidence record writes a dated, non-binding record
  const ev = cli(d, ['evidence', 'record', '--revision', 'HEAD']);
  assert.equal(ev.status, 0, ev.stderr);
  assert.match(ev.stdout, /evidence\/conformance\//);
});

test('conform: invalid change file surfaces; unknown scope is an error', () => {
  const { d } = changeRepo();
  const v = conform(L.repo(d), { scope: 'nope', base: 'HEAD~1', head: 'HEAD' });
  assert.equal(v.conformance.result, 'error');
  assert.equal(v.exitCode, 2);
});

test('MCP: rulings_conform returns the verdict for a change and fails closed on bad input', async () => {
  const { createMcpServer } = await import('../src/lib/mcp-core.mjs');
  const d = repo();
  cli(d, ['scope', 'add', 'root', '--parent', 'null', '--owner', 'alice']);
  cli(d, ['scope', 'add', 'org:acme', '--parent', 'root', '--owner', 'alice']);
  const law = record(d, rec({ decider: 'alice', words: 'Scopes never create authority', rules: 'rule no_grant:\n  when: changed(api)\n  forbid: imports("grant")\n  message: "Use the authority builder."' }), ['--scope', 'org:acme', '--type', 'law', '--policy', 'immutable']);
  assert.equal(law.status, 0, law.stderr);
  const project = mkdtempSync(join(tmpdir(), 'rulings-project-'));
  g(project, 'init', '-q', '-b', 'main'); g(project, 'config', 'user.email', 't@example.invalid'); g(project, 'config', 'user.name', 't');
  mkdirSync(join(project, 'acme/api'), { recursive: true });
  writeFileSync(join(project, 'acme/api/handler.ts'), 'export const a = 1;\n');
  g(project, 'add', '-A'); g(project, 'commit', '-qm', 'c1');
  writeFileSync(join(project, 'acme/api/other.ts'), 'import { grant } from "./auth";\ngrant();\n');
  g(project, 'add', '-A'); g(project, 'commit', '-qm', 'c2');
  const server = createMcpServer({ repoRoot: d });
  const call = async (args) => { const t = (await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'rulings_conform', arguments: args } })).result.content[0].text; try { return JSON.parse(t); } catch { throw new Error('tool error: ' + t); } };
  const listed = (await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).result.tools.map((t) => t.name);
  assert.ok(listed.includes('rulings_conform'));
  const v1 = await call({ repo: project, base: 'HEAD~1', head: 'HEAD' });
  assert.equal(v1.scope, 'org:acme');
  assert.equal(v1.result, 'blocked');
  assert.ok(v1.findings.some((f) => f.rule === 'no_grant' && f.outcome === 'violates'));
  assert.match(v1.formatted, /blocked/);
  const v2 = await call({ repo: project, base: 'HEAD', head: 'HEAD' });
  assert.equal(v2.result, 'conforms');
  const bad = await server.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'rulings_conform', arguments: { repo: project, scope: 'nope', base: 'HEAD~1', head: 'HEAD' } } });
  assert.match(bad.result.content[0].text, /unknown scope|Cannot read|error/);
  await assert.rejects(() => call({ repo: project, timeout_ms: 0 }), /timeout_ms/);
  await server.shutdown();
});

test('documentation: the instructions block mentions conform, and the governance guide exists', async () => {
  const { existsSync } = await import('node:fs');
  const block = spawnSync(process.execPath, [TOOL, 'instructions'], { encoding: 'utf8' }).stdout;
  assert.match(block, /rulings_conform/);
  assert.match(block, /needs_human_decision/);
  assert.ok(existsSync(new URL('../docs/governance.md', import.meta.url)));
  const guide = readFileSync(new URL('../docs/governance.md', import.meta.url), 'utf8');
  for (const word of ['scopes.yaml', 'record-v2', 'rulings conform', 'rulings_conform', 'governance.yml', 'forbid', 'needs_human_decision']) assert.ok(guide.includes(word), word);
});
