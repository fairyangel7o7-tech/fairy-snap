#!/usr/bin/env node
// Диагностика Obsidian vault: битые ссылки, сироты, теги, инбокс.
// Запуск из корня хранилища:  node .claude/scripts/vault-stats.mjs [--json] [путь]

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const root = path.resolve(args.find((a) => !a.startsWith('--')) || '.');

const SKIP_DIRS = new Set(['.obsidian', '.trash', '.git', '.claude', 'node_modules', 'templates']);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name), out);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

// Вырезаем блоки кода, чтобы примеры ссылок в них не считались настоящими.
function stripCode(text) {
  return text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
}

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    const [, key, rawValue] = kv;
    const value = rawValue.trim();
    fm[key] = value.startsWith('[') && value.endsWith(']')
      ? value.slice(1, -1).split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
      : value.replace(/^["']|["']$/g, '');
  }
  return fm;
}

const LINK_RE = /!?\[\[([^\]\n|#^]+)(?:[#^][^\]\n|]*)?(?:\|[^\]\n]*)?\]\]/g;
const TAG_RE = /(?:^|\s)#([\p{L}\d_/-]{2,})/gu;

const files = walk(root);
const notes = new Map();   // ключ поиска -> относительный путь
const records = [];

for (const file of files) {
  const rel = path.relative(root, file);
  const raw = fs.readFileSync(file, 'utf8');
  const body = stripCode(raw);
  const base = path.basename(rel, '.md');

  // Ссылаться можно и по имени файла, и по пути от корня.
  notes.set(base.toLowerCase(), rel);
  notes.set(rel.slice(0, -3).toLowerCase(), rel);

  const links = [];
  for (const m of body.matchAll(LINK_RE)) {
    const target = m[1].trim();
    if (target) links.push(target);
  }

  const fm = parseFrontmatter(raw);
  const tags = new Set();
  for (const t of [].concat(fm?.tags ?? [])) tags.add(String(t).replace(/^#/, ''));
  for (const m of body.matchAll(TAG_RE)) tags.add(m[1]);

  records.push({ rel, base, links, tags: [...tags], frontmatter: fm, size: raw.length });
}

const broken = [];
const inbound = new Map(records.map((r) => [r.rel, 0]));

for (const rec of records) {
  for (const link of rec.links) {
    const key = link.replace(/\.md$/i, '').toLowerCase();
    const target = notes.get(key) ?? notes.get(key.replace(/^\.?\//, ''));
    if (!target) {
      broken.push({ from: rec.rel, link });
    } else if (target !== rec.rel) {
      inbound.set(target, (inbound.get(target) ?? 0) + 1);
    }
  }
}

const orphans = records
  .filter((r) => (inbound.get(r.rel) ?? 0) === 0 && !r.rel.startsWith(`Journal${path.sep}`))
  .map((r) => r.rel);
const noFrontmatter = records.filter((r) => !r.frontmatter).map((r) => r.rel);
const inbox = records.filter((r) => r.rel.startsWith(`00-Inbox${path.sep}`)).map((r) => r.rel);

const tagCounts = {};
for (const rec of records) for (const t of rec.tags) tagCounts[t] = (tagCounts[t] ?? 0) + 1;
const topTags = Object.entries(tagCounts).sort((a, b) => b[1] - a[1]).slice(0, 15);

const report = {
  vault: root,
  notes: records.length,
  links: records.reduce((n, r) => n + r.links.length, 0),
  broken,
  orphans,
  noFrontmatter,
  inbox,
  topTags: Object.fromEntries(topTags),
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const list = (items, limit = 20) => items.slice(0, limit).map((s) => `  - ${s}`).join('\n') +
    (items.length > limit ? `\n  … и ещё ${items.length - limit}` : '');

  console.log(`Хранилище: ${report.vault}`);
  console.log(`Заметок: ${report.notes}   Ссылок: ${report.links}\n`);

  console.log(`Битые ссылки: ${broken.length}`);
  if (broken.length) console.log(list(broken.map((b) => `${b.from} → [[${b.link}]]`)));

  console.log(`\nСироты (нет входящих ссылок): ${orphans.length}`);
  if (orphans.length) console.log(list(orphans));

  console.log(`\nБез frontmatter: ${noFrontmatter.length}`);
  if (noFrontmatter.length) console.log(list(noFrontmatter));

  console.log(`\nВ инбоксе: ${inbox.length}`);
  if (inbox.length) console.log(list(inbox));

  if (topTags.length) {
    console.log('\nЧастые теги:');
    for (const [tag, n] of topTags) console.log(`  #${tag} — ${n}`);
  }
}
