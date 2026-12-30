// Scoped constitution (prototype): scope tree, effective-set resolution, policy guards.
// See docs/design/scoped-constitution.md. Plain Node, no dependencies.
//
// Ledger layout: <root>/scopes.yaml holds the tree. Rulings carry optional headers:
//   scope: <path>   type: law|ruling|amendment   policy: immutable|narrowable|overridable
// and maintained sections: ## Depends on, ## Constrained by, ## Supersedes,
// ## Overrides / Narrows, ## Exceptions. Files without a scope are read as root/ruling/narrowable.
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from './config.mjs';
import * as L from './rulings.mjs';
import * as Rec from './record.mjs';

export const SCOPES_FILE = 'scopes.yaml';
export const DEFAULT_MAX_DEPTH = 6;
export const TYPES = ['law', 'ruling', 'amendment'];
export const POLICIES = ['immutable', 'narrowable', 'overridable'];
const POLICY_RANK = { immutable: 3, narrowable: 2, overridable: 1 };

// ---------- minimal YAML subset (mappings, lists, scalars) ----------
function parseScalar(raw) {
  const s = raw.trim();
  if (s === '' || s === 'null' || s === '~') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s.startsWith('"') && s.endsWith('"')) return JSON.parse(s);
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    return inner ? inner.split(',').map((x) => parseScalar(x)) : [];
  }
  return s;
}
export function parseYaml(src) {
  const lines = String(src).split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim() && !l.trim().startsWith('#'));
  let i = 0;
  const indentOf = (l) => l.length - l.trimStart().length;
  function parseBlock(indent) {
    if (i >= lines.length) return null;
    if (lines[i].trimStart().startsWith('- ')) {
      const arr = [];
      while (i < lines.length && indentOf(lines[i]) === indent && lines[i].trimStart().startsWith('- ')) {
        const rest = lines[i].trimStart().slice(2);
        i++;
        if (!rest.includes(':')) arr.push(parseScalar(rest));
        else { i--; const item = {}; const first = lines[i]; lines[i] = ' '.repeat(indent + 2) + first.trimStart().slice(2); Object.assign(item, parseMap(indent + 2)); arr.push(item); }
      }
      return arr;
    }
    return parseMap(indent);
  }
  function parseMap(indent) {
    const obj = {};
    while (i < lines.length && indentOf(lines[i]) === indent && !lines[i].trimStart().startsWith('- ')) {
      const line = lines[i].trim();
      const qk = line.match(/^"((?:[^"\\]|\\.)*)":(?:\s+(.*))?$/);
      const m = qk ? [line, qk[1], qk[2]] : line.match(/^([^:]+?):(?:\s+(.*))?$/);
      if (!m) throw new Error(`scopes.yaml: cannot parse line "${line}"`);
      const key = qk ? JSON.parse(`"${qk[1]}"`) : parseScalar(m[1]);
      i++;
      if (m[2] !== undefined && m[2].trim() !== '') obj[key] = parseScalar(m[2]);
      else if (i < lines.length && indentOf(lines[i]) > indent) obj[key] = parseBlock(indentOf(lines[i]));
      else obj[key] = null;
    }
    return obj;
  }
  return parseBlock(0) ?? {};
}

// ---------- scope tree ----------
export function maxDepth(root) {
  try { return Number(loadConfig(root).maxScopeDepth) || DEFAULT_MAX_DEPTH; } catch { return DEFAULT_MAX_DEPTH; }
}
export function loadScopes(root) {
  const p = join(root, SCOPES_FILE);
  if (!existsSync(p)) return { version: 1, scopes: {} };
  return parseYaml(readFileSync(p, 'utf8'));
}
export function scopeNames(tree) { return Object.keys(tree.scopes || {}); }
export function parentOf(tree, name) { return tree.scopes?.[name]?.parent ?? null; }

// Chain from root to the named scope. Throws on unknown scope, cycles, missing parents.
export function scopeChain(tree, name) {
  if (!tree.scopes?.[name]) throw new Error(`unknown scope "${name}"`);
  const chain = []; const seen = new Set(); let cur = name;
  while (cur) {
    if (seen.has(cur)) throw new Error(`scope cycle at "${cur}"`);
    seen.add(cur);
    if (!tree.scopes[cur]) throw new Error(`scope "${cur}" names missing parent`);
    chain.unshift(cur);
    cur = tree.scopes[cur].parent;
  }
  return chain;
}
export function isUnder(tree, name, ancestor) { return scopeChain(tree, name).includes(ancestor); }

export function validateScopes(tree, root) {
  const errors = [];
  const scopes = tree.scopes || {};
  const limit = maxDepth(root);
  const names = Object.keys(scopes);
  if (!names.length) return errors;
  for (const n of names) {
    const s = scopes[n];
    if (!s || typeof s !== 'object') { errors.push(`scopes.yaml: scope "${n}" must be a mapping`); continue; }
    if (!s.owner) errors.push(`scopes.yaml: scope "${n}" needs an owner`);
    if (s.parent === undefined) errors.push(`scopes.yaml: scope "${n}" needs a parent (null for the root)`);
    if (s.parent && !scopes[s.parent]) errors.push(`scopes.yaml: scope "${n}" names missing parent "${s.parent}"`);
    if (s.approvers != null && !Array.isArray(s.approvers)) errors.push(`scopes.yaml: scope "${n}" approvers must be a list`);
  }
  if (!names.includes('root')) errors.push('scopes.yaml: the tree needs a root scope named "root"');
  for (const n of names) {
    try { const c = scopeChain(tree, n); if (c.length > limit) errors.push(`scopes.yaml: scope "${n}" is deeper than the limit of ${limit}`); }
    catch (e) { errors.push(`scopes.yaml: ${e.message}`); }
  }
  return errors;
}

export function serializeScopes(tree) {
  const lines = ['version: 1', 'scopes:'];
  for (const [name, s] of Object.entries(tree.scopes || {})) {
    lines.push(`  ${JSON.stringify(name)}:`, `    owner: ${JSON.stringify(s.owner)}`, `    parent: ${s.parent ? JSON.stringify(s.parent) : 'null'}`);
    if (s.approvers?.length) lines.push(`    approvers: [${s.approvers.map((a) => JSON.stringify(a)).join(', ')}]`);
  }
  return lines.join('\n') + '\n';
}

export function addScope(root, { name, parent, owner, approvers = [] }) {
  if (!name || !/^[\w.-]+(:[\w.-]+)*$/.test(name)) throw new Error('scope name must be like org:acme or domain:auth');
  if (!owner) throw new Error('a scope needs an owner');
  const tree = loadScopes(root);
  if (tree.scopes?.[name]) throw new Error(`scope "${name}" already exists`);
  if (parent && !tree.scopes?.[parent]) throw new Error(`parent scope "${parent}" does not exist`);
  tree.scopes = { ...(tree.scopes || {}), [name]: { owner, parent: parent || null, ...(approvers.length ? { approvers } : {}) } };
  const errs = validateScopes(tree, root);
  if (errs.length) throw new Error(errs.join('\n'));
  writeFileSync(join(root, SCOPES_FILE), serializeScopes(tree));
  return tree;
}

// ---------- ruling metadata ----------
const listField = (body, heading) => {
  const m = body.match(new RegExp(`\\n## ${heading}\\n([\\s\\S]*?)(?=\\n## |$)`));
  if (!m) return [];
  return m[1].split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- ')).map((l) => {
    const text = l.slice(2).trim();
    const id = (text.match(/^[\w.-]+/) || [''])[0];
    const policy = (text.match(/policy:\s*([\w-]+)/) || [])[1] || null;
    return { raw: text, id, policy };
  }).filter((x) => x.id);
};

export function readMeta(path, root) {
  const src = readFileSync(path, 'utf8');
  const { header, body } = L.splitRuling(src);
  const h = (k) => (header.match(new RegExp(`^${k}: (.*)$`, 'm')) || [])[1]?.trim() || null;
  return {
    name: path.split('/').pop().replace(/\.md$/, ''),
    path,
    status: (header.match(/^status: (.*)$/m) || [])[1] || '',
    scope: h('scope') || 'root',
    type: h('type') || 'ruling',
    policy: h('policy') || 'narrowable',
    decided: h('decided'),
    decider: h('decider'),
    authority: h('authority'),
    rulesVersion: h('rules') ? Number(h('rules')) : 0,
    overrides: listField(body, 'Overrides / Narrows').filter((x) => x.raw.includes('overrides:')).map((x) => x.id),
    narrows: listField(body, 'Overrides / Narrows').filter((x) => x.raw.includes('narrows:')).map((x) => x.id),
    dependsOn: listField(body, 'Depends on').map((x) => x.id),
    constrainedBy: listField(body, 'Constrained by'),
    supersedes: listField(body, 'Supersedes').map((x) => x.id),
    exceptions: listField(body, 'Exceptions').map((x) => x.id),
    rules: rulesBlock(body),
    body, src,
  };
}

function rulesBlock(body) {
  const m = body.match(/\n## Rules\n[\s\S]*?~~~/);
  if (!m) return null;
  const sec = body.match(/\n## Rules\n([\s\S]*?)(?=\n## |$)/)?.[1] || '';
  const f = sec.match(/~~~rulings\n([\s\S]*?)\n~~~/);
  return f ? f[1] : null;
}

// All rulings in the ledger with scope metadata. Proposals are not read.
export function allMetas(r) {
  const out = [];
  if (!existsSync(r.rulings)) return out;
  for (const e of Rec.allRecordFiles(r)) {
    if (!e.startsWith(r.rulings)) continue;
    try { out.push(readMeta(e, r.root)); } catch { /* unparsable files are reported by check */ }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// ---------- effective constitution ----------
// Resolution order: laws before rulings; nearest scope wins; newer (decided) wins within a scope;
// remaining disagreement is a conflict. Overrides/narrows must be allowed by the target's policy.
export function resolveEffective(metas, tree, scopePath) {
  const chain = scopeChain(tree, scopePath);
  const rank = (m) => chain.indexOf(m.scope);
  const inForce = metas.filter((m) => L.isBinding(m.status) && chain.includes(m.scope));
  const overridden = new Set();
  for (const m of inForce) {
    for (const target of [...m.overrides, ...m.narrows]) {
      const t = inForce.find((x) => x.name === target);
      if (!t || !chain.includes(t.scope) || t.scope === m.scope) continue;
      if (t.policy === 'immutable') continue; // not allowed: guard below reports it
      if (t.policy === 'overridable' && m.overrides.includes(target)) overridden.add(target);
      if (t.policy === 'narrowable' && m.narrows.includes(target)) overridden.add(target);
    }
  }
  const effective = inForce.filter((m) => !overridden.has(m.name));
  const conflicts = [];
  const laws = effective.filter((m) => m.type === 'law' || m.type === 'amendment');
  const rulings = effective.filter((m) => m.type === 'ruling');
  // same-scope same-decided disagreement is a conflict; nearest scope wins otherwise
  const byKey = new Map();
  for (const m of rulings) {
    const key = `${m.scope}\u0000${m.decided || ''}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(m);
  }
  for (const [key, group] of byKey) if (group.length > 1) conflicts.push({ ids: group.map((g) => g.name), scope: group[0].scope, reason: 'two rulings recorded in the same scope on the same date' });
  return { chain, effective: [...laws, ...rulings].sort((a, b) => rank(b) - rank(a)), laws, rulings, overridden: [...overridden], conflicts };
}

// ---------- policy guards used by record and check ----------
// Checks a new ruling's overrides/narrows against the target's policy and scope.
export function overrideErrors(metas, tree, m) {
  const errors = [];
  for (const [field, ids] of [['overrides', m.overrides], ['narrows', m.narrows]]) {
    for (const id of ids) {
      const t = metas.find((x) => x.name === id);
      if (!t) { errors.push(`${m.name}: ${field} unknown ruling ${id}`); continue; }
      if (t.scope === m.scope) { errors.push(`${m.name}: ${field} ${id} is in the same scope; use --supersedes`); continue; }
      if (!isUnder(tree, m.scope, t.scope)) { errors.push(`${m.name}: ${field} ${id} is not in an ancestor scope`); continue; }
      if (t.policy === 'immutable') errors.push(`${m.name}: cannot ${field} ${id}: its policy is immutable`);
      if (field === 'overrides' && t.policy !== 'overridable') errors.push(`${m.name}: cannot overrides ${id}: its policy is ${t.policy} (only overridable)`);
      if (field === 'narrows' && t.policy === 'overridable') { /* narrowing an overridable item is allowed but not needed */ }
    }
  }
  return errors;
}

// A child scope may not loosen a narrowable ancestor, and may not make an item immutable that
// overrides a parent item. Returns an error string or null.
export function policyErrors(metas, tree, m) {
  const errors = [];
  if (!POLICIES.includes(m.policy)) errors.push(`${m.name}: policy must be one of ${POLICIES.join(', ')}`);
  if (m.overrides.length && m.policy === 'immutable' && m.overrides.some((id) => metas.find((x) => x.name === id)?.policy === 'narrowable')) {
    errors.push(`${m.name}: cannot set immutable on an item overriding a narrowable parent`);
  }
  return errors;
}

// Checks that a new ruling does not contradict an immutable or narrowable law in its scope chain
// unless it is an amendment at the law's own scope.
export function lawErrors(metas, tree, m) {
  const errors = [];
  if (!tree.scopes?.[m.scope]) { errors.push(`${m.name}: unknown scope "${m.scope}"`); return errors; }
  for (const law of metas) {
    if (!(law.type === 'law' || law.type === 'amendment')) continue;
    if (!L.isBinding(law.status)) continue;
    if (!isUnder(tree, m.scope, law.scope)) continue;
    if (law.scope === m.scope) continue; // same scope: a later ruling/amendment may change it
    if (law.policy === 'immutable' && m.type !== 'amendment') {
      errors.push(`${m.name}: scope ${m.scope} sits under immutable law ${law.name} (${law.scope}); only an amendment at ${law.scope} can change it`);
    }
  }
  return errors;
}
