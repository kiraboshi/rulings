// Scoped immutability (prototype): for record-v2 rulings the immutable header fields
// (scope, type, decided, decider, authority) must match the commit that added the ruling;
// maintained fields (status, policy) may change, and policy may only tighten.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const IMMUTABLE = ['scope', 'type', 'decided', 'decider', 'authority'];
const POLICY_RANK = { immutable: 3, narrowable: 2, overridable: 1 };
const headerField = (header, k) => (header.match(new RegExp(`^${k}: (.*)$`, 'm')) || [])[1]?.trim() ?? null;

export function checkBodyImmutability(r) {
  const errors = [];
  const git = (args) => execFileSync('git', ['-C', r.root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  let firstAdd;
  try { firstAdd = new Map(); let cur = null; for (const line of git(['log', '--diff-filter=A', '--format=%x00%H', '--name-only', '--', 'rulings']).split('\n')) { if (line.startsWith('\0')) cur = line.slice(1); else if (line.trim() && cur) firstAdd.set(line.trim(), cur); } } catch { return errors; }
  for (const [rel, sha] of firstAdd) {
    if (!rel.endsWith('.md')) continue;
    let orig; try { orig = git(['show', `${sha}:${rel}`]); } catch { continue; }
    const m = orig.match(/^---\n([\s\S]*?)\n---\n/); if (!m) continue;
    const h = m[1];
    if (!/^scope: /m.test(h)) continue; // record-v1: legacy rules only
    let cur; try { cur = readFileSync(join(r.root, rel), 'utf8'); } catch { continue; }
    const cm = cur.match(/^---\n([\s\S]*?)\n---\n/); if (!cm) continue;
    for (const k of IMMUTABLE) {
      const a = headerField(h, k), b = headerField(cm[1], k);
      if (a !== b) errors.push(`${rel}: immutable header field "${k}" changed since ${sha.slice(0, 10)} (${a} -> ${b})`);
    }
    const pa = headerField(h, 'policy'), pb = headerField(cm[1], 'policy');
    if (pa !== pb && !(POLICY_RANK[pb] > POLICY_RANK[pa])) errors.push(`${rel}: policy may only tighten (${pa} -> ${pb})`);
  }
  return errors;
}
