// Conformance (prototype): given a change, does it conform to the governance of its scope?
// Three-valued evaluation (pass | fail | unknown); unknown blocks like fail. See docs/design/scoped-constitution.md.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import * as L from './rulings.mjs';
import * as Sc from './scopes.mjs';
import { loadConfig } from './config.mjs';

export const RULES_VERSION = 1;
const SURFACES = ['api', 'worker', 'runtime', 'frontend', 'infra', 'docs', 'schema', 'config'];
const DEFAULT_SURFACE_PATTERNS = {
  api: [/^src\/apps\/api-server\//],
  worker: [/^src\/apps\/worker\//],
  runtime: [/^src\/apps\/(?:agent-runtime|event-handler|blossom-runtime)\//, /^agent-runtime\//],
  frontend: [/^src\/apps\/frontend\//],
  infra: [/^(?:infra|deploy|nix)\//],
  docs: [/^docs\//, /\.md$/],
  schema: [/schema|migration/i],
  config: [/^config\//],
};
const TRUTH = { pass: 'true', fail: 'false', unknown: 'unknown' };

// ---------- rule block parsing ----------
// Each rule: "rule <name>:" then indented "key: value" lines; values may continue on
// more-indented lines. Supported keys: when, forbid, require, invariant, evidence, message.
export function parseRules(text, version = RULES_VERSION) {
  const errors = [];
  if (version !== RULES_VERSION) { errors.push(`unsupported rules version ${version} (this evaluator understands ${RULES_VERSION})`); return { rules: [], errors }; }
  const rules = [];
  let cur = null; let key = null;
  for (const raw of String(text || '').split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const head = raw.match(/^rule\s+([\w-]+)\s*:\s*$/);
    if (head) { cur = { name: head[1], line: raw }; rules.push(cur); key = null; continue; }
    if (!cur) { errors.push(`rule block: "${raw.trim()}" is outside a rule`); continue; }
    const kv = raw.match(/^\s+([a-z]+):\s*(.*)$/);
    if (kv && ['when', 'forbid', 'require', 'invariant', 'evidence', 'message'].includes(kv[1])) {
      key = kv[1];
      cur[key] = cur[key] ? `${cur[key]}\n${kv[2]}` : kv[2];
    } else if (key && /^\s+/.test(raw)) {
      cur[key] = `${cur[key]}\n${raw.trim()}`;
    } else { errors.push(`rule ${cur.name}: cannot parse "${raw.trim()}"`); }
  }
  for (const r of rules) {
    const preds = ['forbid', 'require', 'invariant'].filter((k) => r[k] !== undefined);
    if (preds.length !== 1) errors.push(`rule ${r.name}: needs exactly one of forbid, require, invariant`);
    const p = parsePredicate(r[preds[0]] || '', errors, r.name);
    r.predicate = p;
    r.evidence = parseEvidence(r.evidence, errors, r.name);
    if (r.message) r.message = r.message.replace(/\s+/g, ' ').trim();
  }
  return { rules, errors };
}

function parseEvidence(text, errors, name) {
  if (!text) return null;
  const s = text.replace(/\s+/g, ' ').trim();
  const m = s.match(/^(check|review)\("((?:[^"\\]|\\.)*)"\)$/);
  if (!m) { errors.push(`rule ${name}: evidence must be check("…") or review("…")`); return null; }
  return { kind: m[1], arg: m[2].replace(/\\"/g, '"') };
}

function parsePredicate(src, errors, name) {
  const s = String(src || '').replace(/\s+/g, ' ').trim();
  if (!s) { errors.push(`rule ${name}: empty predicate`); return null; }
  const p = { kind: 'pred', src: s, when: null };
  try { p.node = parseExpr(s); } catch (e) { errors.push(`rule ${name}: ${e.message}`); return null; }
  return p;
}

function tokenize(s) {
  const toks = []; let i = 0;
  while (i < s.length) {
    if (/\s/.test(s[i])) { i++; continue; }
    if (s.startsWith('->', i)) { toks.push({ t: 'op', v: '->' }); i += 2; continue; }
    if (s[i] === '(' || s[i] === ')' || s[i] === ',' || s[i] === '|' || s[i] === '{' || s[i] === '}') { toks.push({ t: 'op', v: s[i] }); i++; continue; }
    if (s[i] === '"') { let j = i + 1; let v = ''; while (j < s.length && s[j] !== '"') { v += s[j++]; } if (s[j] !== '"') throw new Error('unterminated string'); toks.push({ t: 'str', v }); i = j + 1; continue; }
    if (s[i] === '/') { let j = i + 1; let v = ''; while (j < s.length && s[j] !== '/') { v += s[j++]; } if (s[j] !== '/') throw new Error('unterminated pattern'); toks.push({ t: 'str', v }); i = j + 1; continue; }
    if (s[i] === '*') { toks.push({ t: 'op', v: '*' }); i++; continue; }
    const m = s.slice(i).match(/^[A-Za-z_][\w.-]*/);
    if (m) { toks.push({ t: 'id', v: m[0] }); i += m[0].length; continue; }
    throw new Error(`unexpected character "${s[i]}"`);
  }
  return toks;
}

function parseExpr(s) {
  const toks = tokenize(s); let pos = 0;
  const peek = () => toks[pos];
  const take = () => toks[pos++];
  const expect = (v) => { const t = take(); if (!t || t.v !== v) throw new Error(`expected "${v}"`); return t; };
  const isOp = (v) => peek()?.t === 'op' && peek().v === v;
  const isWord = (v) => peek()?.t === 'id' && peek().v === v;

  function orExpr() {
    let left = andExpr();
    while (isWord('or')) { take(); left = { k: 'or', a: left, b: andExpr() }; }
    return left;
  }
  function andExpr() {
    let left = notExpr();
    while (isWord('and') || isWord('unless')) {
      const w = take().v;
      const right = notExpr();
      left = w === 'and' ? { k: 'and', a: left, b: right } : { k: 'unless', a: left, b: right };
    }
    return left;
  }
  function notExpr() {
    if (isWord('not')) { take(); return { k: 'not', a: notExpr() }; }
    return atom();
  }
  function atom() {
    const t = peek();
    if (!t) throw new Error('unexpected end of predicate');
    if (t.t === 'op' && t.v === '(') { take(); const e = orExpr(); expect(')'); return e; }
    if (t.t !== 'id') throw new Error(`unexpected "${t.v}"`);
    const fn = take().v;
    if (!BUILTIN[fn]) throw new Error(`unknown predicate "${fn}"`);
    if (!isOp('(')) {
      // in_scope(any descendant) style is parenthesised; bare words are errors
      throw new Error(`predicate "${fn}" needs parentheses`);
    }
    take();
    const args = [];
    while (!isOp(')')) {
      const a = peek();
      if (!a) throw new Error(`missing ")" after ${fn}`);
      if (a.t === 'id' && (a.v === 'any' || a.v === 'descendant')) { args.push(a.v); take(); }
      else if (a.t === 'id' && peek(1) && toks[pos + 1].v === '->') { args.push(a.v); take(); expect('->'); const b = take(); args.push('->', b.v); }
      else if (a.t === 'op' && a.v === '{') {
        take(); const set = []; while (!isOp('}')) { const x = take(); if (!x) throw new Error('unterminated set'); if (x.v !== ',') set.push(x.v); } take(); args.push({ set });
      } else { args.push(a.v); take(); }
      if (isOp(',')) take();
    }
    take();
    // trailing "in path(...)" / "in glossary.x" for symbol predicates
    let scope = null;
    if (isWord('in')) { take(); const n = peek(); if (!n) throw new Error('expected target after "in"'); if (n.t === 'id' && BUILTIN[n.v] && toks[pos + 1]?.v === '(') { scope = atom(); } else { scope = { k: 'term', name: take().v }; } }
    return { k: 'call', fn, args, scope };
  }
  const e = orExpr();
  if (pos < toks.length) throw new Error(`unexpected "${toks[pos].v}" after predicate`);
  return e;
}

// ---------- three-valued logic ----------
const and3 = (a, b) => (a === 'fail' || b === 'fail' ? 'fail' : a === 'unknown' || b === 'unknown' ? 'unknown' : 'pass');
const or3 = (a, b) => (a === 'pass' || b === 'pass' ? 'pass' : a === 'unknown' || b === 'unknown' ? 'unknown' : 'fail');
const not3 = (a) => (a === 'pass' ? 'fail' : a === 'fail' ? 'pass' : 'unknown');

// ---------- change context ----------
export function git(root, args, opts = {}) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28, ...opts });
}
export function buildChange(root, { base, head } = {}) {
  const rootAbs = resolve(root);
  const headRev = head || 'WORKTREE';
  let baseRev = base;
  if (!baseRev) {
    try { baseRev = git(rootAbs, ['merge-base', 'HEAD', 'origin/main']).trim(); } catch { try { baseRev = git(rootAbs, ['rev-parse', 'HEAD~1']).trim(); } catch { baseRev = git(rootAbs, ['rev-list', '--max-parents=0', 'HEAD']).trim(); } }
  }
  const diffArgs = head ? [baseRev, head] : [baseRev];
  const names = git(rootAbs, ['diff', '--name-only', ...diffArgs]).split('\n').map((s) => s.trim()).filter(Boolean);
  const status = git(rootAbs, ['diff', '--name-status', ...diffArgs]).split('\n').filter(Boolean).map((l) => l.split('\t'));
  const files = names.map((p) => {
    let diff = '';
    try { diff = git(rootAbs, ['diff', '-U0', ...diffArgs, '--', p]); } catch {}
    let content = '';
    try { content = head ? git(rootAbs, ['show', `${head}:${p}`]) : (existsSync(join(rootAbs, p)) ? readFileSync(join(rootAbs, p), 'utf8') : ''); } catch {}
    return { path: p, diff, content, added: diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)) };
  });
  return { root: rootAbs, base: baseRev, head: headRev, files, headRev: head || git(rootAbs, ['rev-parse', 'HEAD']).trim() };
}

export function surfacesOf(change) {
  const patterns = { ...DEFAULT_SURFACE_PATTERNS, ...(loadConfig(change.root).surfaces || {}) };
  const hit = new Set();
  for (const f of change.files) {
    for (const [s, pats] of Object.entries(patterns)) {
      for (const pat of pats) { const re = pat instanceof RegExp ? pat : new RegExp(pat); if (re.test(f.path)) hit.add(s); }
    }
    const ext = f.path.split('.').pop();
    if (['ts', 'tsx', 'js', 'mjs'].includes(ext) && !hit.size) hit.add('code');
  }
  // surface names are open: any segment of a changed path that equals a surface name (or its plural) counts
  for (const f of change.files) for (const seg of f.path.toLowerCase().split('/')) { if (SURFACES.includes(seg)) hit.add(seg); else if (seg.endsWith('s') && SURFACES.includes(seg.slice(0, -1))) hit.add(seg.slice(0, -1)); }
  return [...hit];
}

const globToRe = (g) => new RegExp('^' + String(g).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$');

// ---------- predicate evaluation ----------
function makeContext(change, { glossary, owners, runChecks, timeoutMs, reviews }) {
  const changedSurfaces = new Set(surfacesOf(change));
  const ctx = {
    changed: (s) => changedSurfaces.has(s),
    path: (glob) => change.files.some((f) => globToRe(glob).test(f.path)),
    imports: (sym) => { const re = new RegExp(`(?:import[^\\n]*\\b${escapeRe(sym)}\\b|\\b${escapeRe(sym)}\\s*\\()`, 'm'); return change.files.some((f) => re.test(f.diff)); },
    symbol_defined: (name) => change.files.some((f) => f.added.some((l) => new RegExp(`(?:function|const|let|class|interface|type)\\s+${escapeRe(name)}\\b`).test(l))),
    symbol_in: (name, term) => (glossary?.[term]?.symbols || []).includes(name),
    owning_file: (term) => (p) => (glossary?.[term]?.paths || []).some((g) => globToRe(g).test(p)),
    route_registered: (pat) => { const re = new RegExp(escapeRe(pat).replace(/\\\*\\\*/g, '.*').replace(/\\\*/g, '[^/]*')); return change.files.some((f) => f.added.some((l) => re.test(l) && /registry|operation|route/i.test(f.path + l))); },
    field_present: (f) => { const [schema, field] = String(f).split('.'); return change.files.some((x) => new RegExp(escapeRe(schema), 'i').test(x.path) && x.added.some((l) => l.includes(field || schema))); },
    test_exists: (pat) => { const re = globToRe(pat); const walk = (d) => { if (!existsSync(d)) return false; for (const e of readdirSync(d, { withFileTypes: true })) { if (e.name === 'node_modules' || e.name === '.git') continue; const p = join(d, e.name); if (e.isDirectory()) { if (walk(p)) return true; } else if (re.test(relative(change.root, p))) return true; } return false; }; return walk(change.root); },
    has_owner: (pat) => (owners?.length ? owners.some((o) => o.pattern && (o.pattern === '*' || globToRe(o.pattern).test(pat) || String(pat).includes(o.pattern))) : false),
    in_scope: (a, b) => a === 'descendant' || a === 'any' ? true : a === b,
    changed_symbol: (set) => change.files.some((f) => f.added.some((l) => set.some((s) => new RegExp(`\\b${escapeRe(s)}\\s*\\(`).test(l)))),
    policy_change: (from, to) => change.files.some((f) => /\/rulings\/[^/]+\.md$/.test(f.path) && new RegExp(`^-?policy:\\s*${from}\\s*$`, 'm').test(f.diff) && new RegExp(`^\\+policy:\\s*${to}\\s*$`, 'm').test(f.diff)),
    check: (cmd) => runChecks ? runCheck(change.root, cmd, timeoutMs) : 'unknown',
    review: (subject) => (reviews?.some((r) => r.subject === subject && (r.revision === change.headRev || r.revision === change.head)) ? 'pass' : 'unknown'),
  };
  return ctx;
}
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function runCheck(root, cmd, timeoutMs) {
  const res = spawnSync(cmd, { cwd: root, shell: true, encoding: 'utf8', timeout: timeoutMs || 60000 });
  if (res.error?.code === 'ETIMEDOUT' || res.error?.code === 'ETIMEOUT' || res.error) return 'unknown';
  if (res.status === 127) return 'unknown'; // command not found
  return res.status === 0 ? 'pass' : 'fail';
}

const truth = (b) => (b === true ? 'pass' : b === false ? 'fail' : 'unknown');

// Three-valued evaluation. A missing input (unknown glossary term, a check that cannot run) is unknown, never pass.
function evalNode(node, ctx, change) {
  switch (node.k) {
    case 'or': return or3(evalNode(node.a, ctx, change), evalNode(node.b, ctx, change));
    case 'and': return and3(evalNode(node.a, ctx, change), evalNode(node.b, ctx, change));
    case 'unless': { const a = evalNode(node.a, ctx, change); return a === 'fail' ? 'pass' : and3(a, not3(evalNode(node.b, ctx, change))); }
    case 'not': return not3(evalNode(node.a, ctx, change));
    case 'term': return 'unknown';
    case 'call': {
      const { fn, args, scope } = node;
      if (fn === 'in_scope') { const a = args[0]; if (a === 'descendant' || a === 'any') return 'pass'; return truth(a === change.scope || (ctx.isUnder(change.scope, a) && ctx.descendants)); }
      if (fn === 'changed_symbol') {
        const v = truth(ctx.changed_symbol(args[0]?.set || [args[0]]));
        if (scope?.k === 'term') {
          if (!ctx.glossary || !ctx.glossary[scope.name]) return 'unknown';
          return and3(v, truth(change.files.some((f) => ctx.owning_file(scope.name)(f.path))));
        }
        return v;
      }
      if (fn === 'owning_file') {
        const term = args[0];
        if (!ctx.glossary || !ctx.glossary[term]) return 'unknown';
        return truth(change.files.some((f) => ctx.owning_file(term)(f.path)));
      }
      if (fn === 'symbol_in') {
        const [name, term] = args;
        if (!ctx.glossary || !ctx.glossary[term]) return 'unknown';
        return truth((ctx.glossary[term].symbols || []).includes(name));
      }
      const impl = ctx[fn];
      if (!impl) return 'unknown';
      try { const r = impl(...args.map((a) => (a && typeof a === 'object' ? a.set : a))); return truth(r); } catch (e) { return 'unknown'; }
    }
    default: return 'unknown';
  }
}

const BUILTIN = {
  changed: 1, path: 1, imports: 1, symbol_defined: 1, symbol_in: 1, owning_file: 1, route_registered: 1,
  field_present: 1, test_exists: 1, has_owner: 1, in_scope: 1, changed_symbol: 1, policy_change: 1,
  check: 1, review: 1,
};

// ---------- conformance ----------
export function scopeForPaths(tree, paths) {
  // deepest scope whose path segments (the part after the last ":") match a changed path segment
  let best = 'root'; let bestScore = 0;
  for (const name of Sc.scopeNames(tree)) {
    const segs = name.toLowerCase().split(':').pop().split('/').filter(Boolean);
    if (!segs.length) continue;
    const score = paths.reduce((n, p) => n + (p.toLowerCase().split('/').some((x) => segs.some((seg) => x === seg || x === seg + 's' || x.startsWith(seg + '-') || x.includes(seg))) ? 1 : 0), 0);
    if (score > bestScore || (score === bestScore && score > 0 && name.split(':').length > best.split(':').length)) { best = name; bestScore = score; }
  }
  return best;
}

export function conform(r, { scope, base, head, changeClass, runChecks = true, timeoutMs, projectRoot } = {}) {
  const tree = Sc.loadScopes(r.root);
  const scopeErrors = Sc.validateScopes(tree, r.root);
  if (scopeErrors.length) return { conformance: { result: 'error', error: scopeErrors.join('; '), findings: [], obligations: [] }, exitCode: 2 };
  const change = buildChange(projectRoot || r.root, { base, head });
  const resolvedScope = scope || scopeForPaths(tree, change.files.map((f) => f.path).filter((p) => !p.startsWith('rulings/') && !p.startsWith('evidence/') && !p.startsWith('proposals/')));
  if (!tree.scopes?.[resolvedScope]) return { conformance: { result: 'error', error: `unknown scope "${resolvedScope}"`, findings: [], obligations: [] }, exitCode: 2 };
  change.scope = resolvedScope;
  const cfg = loadConfig(r.root);
  const glossary = cfg.glossary || null;
  const owners = readOwners(r.root);
  const reviews = cfg.reviews || [];
  const metas = Sc.allMetas(r);
  const eff = Sc.resolveEffective(metas, tree, resolvedScope);
  const ctx = makeContext(change, { glossary, owners, runChecks, timeoutMs, reviews });
  ctx.__glossary = glossary;
  ctx.glossary = glossary;
  ctx.descendants = false;
  ctx.isUnder = (a, b) => Sc.isUnder(tree, a, b);
  const findings = []; const obligations = [];
  const surfaces = surfacesOf(change);

  for (const m of eff.effective) {
    if (!m.rules) {
      if (m.type === 'law' || m.type === 'amendment') {
        findings.push({ item: m.name, outcome: 'needs_decision', kind: 'ruleless-law', question: `Law ${m.name} has no rules; a human must judge whether this change conforms.`, scope: m.scope });
      }
      continue;
    }
    const parsed = parseRules(m.rules, m.rulesVersion || RULES_VERSION);
    if (parsed.errors.length) { findings.push({ item: m.name, outcome: 'needs_decision', kind: 'rule-error', errors: parsed.errors }); continue; }
    for (const rule of parsed.rules) {
      if (rule.when) {
        const w = parsePredicate(rule.when, [], rule.name);
        if (!w) { findings.push({ item: m.name, rule: rule.name, outcome: 'needs_decision', reason: 'bad when condition' }); continue; }
        const wv = evalNode(w.node, ctx, change);
        if (wv === 'fail') continue; // not applicable
        if (wv === 'unknown') { findings.push({ item: m.name, rule: rule.name, outcome: 'needs_decision', reason: `when condition could not be decided: ${rule.when.trim()}` }); continue; }
      }
      let v = evalNode(rule.predicate.node, ctx, change);
      if (rule.forbid !== undefined) v = v === 'pass' ? 'fail' : v === 'fail' ? 'pass' : 'unknown';
      let ev = null;
      if (rule.evidence) {
        ev = rule.evidence.kind === 'check' ? (runChecks ? runCheck(r.root, rule.evidence.arg, timeoutMs) : 'unknown') : ctx.review(rule.evidence.arg);
      }
      if (v === 'pass' && rule.evidence && ev !== 'pass') v = ev === 'fail' ? 'fail' : 'unknown';
      const outcome = v === 'fail' ? 'violates' : v === 'unknown' ? 'needs_decision' : 'conforms';
      const f = { item: m.name, rule: rule.name, outcome, ...(rule.message ? { message: rule.message } : {}), predicate: rule.predicate.src, ...(rule.evidence ? { evidence: `${rule.evidence.kind}(${JSON.stringify(rule.evidence.arg)}): ${ev}` } : {}) };
      if (f.outcome === 'violates') {
        const ex = activeException(m, change);
        if (ex) { f.outcome = 'excepted'; f.exception = ex.id; }
      }
      findings.push(f);
      if (f.outcome === 'violates') obligations.push(`fix the change, or record a ruling that changes ${m.name} (rule ${rule.name})`);
    }
  }
  for (const c of eff.conflicts) findings.push({ item: c.ids.join(' / '), outcome: 'needs_decision', kind: 'conflict', question: c.reason });
  const overridden = eff.overridden.map((id) => ({ item: id, outcome: 'overridden', by: eff.effective.find((m) => m.overrides.includes(id) || m.narrows.includes(id))?.name }));
  const anyViolation = findings.some((f) => f.outcome === 'violates');
  const anyDecision = findings.some((f) => f.outcome === 'needs_decision');
  const result = anyViolation ? 'blocked' : anyDecision ? 'needs_human_decision' : obligations.length ? 'conforms_with_obligations' : 'conforms';
  const verdict = {
    conformance: {
      scope: resolvedScope, scope_chain: eff.chain, revision: { base: change.base, head: change.head, head_sha: change.headRev },
      change_class: changeClass || null, surfaces, changed_files: change.files.map((f) => f.path),
      result, findings, obligations, overridden,
    },
  };
  verdict.exitCode = result === 'blocked' ? 1 : 0;
  return verdict;
}
function activeException(ruling, change) {
  const today = new Date().toISOString().slice(0, 10);
  for (const ex of ruling.exceptions) {
    const m = ex.raw.match(/expires:\s*(\d{4}-\d{2}-\d{2})/);
    const expired = m && m[1] < today;
    if (!expired) return { id: ex.id };
  }
  return null;
}

function readOwners(root) {
  for (const name of ['CODEOWNERS', '.github/CODEOWNERS', 'docs/CODEOWNERS']) {
    const p = join(root, name);
    if (existsSync(p)) {
      return readFileSync(p, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => { const [pattern, ...owners] = l.split(/\s+/); return { pattern, owners }; });
    }
  }
  return null;
}

export function formatVerdict(v) {
  const c = v.conformance;
  const lines = [`Conformance: ${c.result} (scope ${c.scope}; ${c.revision.base?.slice(0, 7)}..${c.revision.head_sha?.slice(0, 7) || c.revision.head})`];
  if (c.error) lines.push(`error: ${c.error}`);
  for (const f of c.findings || []) lines.push(`- ${f.item}${f.rule ? ` / ${f.rule}` : ''}: ${f.outcome}${f.message ? ` — ${f.message}` : ''}${f.evidence ? ` [${f.evidence}]` : ''}${f.question ? ` — ${f.question}` : ''}`);
  for (const o of c.obligations || []) lines.push(`  obligation: ${o}`);
  return lines.join('\n');
}
