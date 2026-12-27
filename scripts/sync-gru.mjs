#!/usr/bin/env node
/**
 * Sync Gru (docs/tree-3d.html & profile/gru-banner.svg) with live GitHub repositories.
 * - Zero external dependencies (Node 20+)
 * - Automatically anonymizes all private repositories (no name, description, or URL exposed)
 * - Reads GITHUB_TOKEN / GRU_SYNC_TOKEN from env, or falls back to local `git credential fill`
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const USERNAME = 'redsunjin';

function resolveToken() {
  if (process.env.GRU_SYNC_TOKEN) return process.env.GRU_SYNC_TOKEN.trim();
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  try {
    const out = execFileSync('git', ['credential', 'fill'], {
      input: 'protocol=https\nhost=github.com\n\n',
      encoding: 'utf8'
    });
    const m = out.match(/^password=(.+)$/m);
    if (m) return m[1].trim();
  } catch {}
  return '';
}

const token = resolveToken();
if (!token) {
  console.error('Missing GitHub token (set GRU_SYNC_TOKEN or GITHUB_TOKEN).');
  process.exit(1);
}

const headers = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'User-Agent': 'redsunjin-gru-sync'
};

async function fetchAllPages(url) {
  const results = [];
  let page = 1;
  while (true) {
    const sep = url.includes('?') ? '&' : '?';
    const res = await fetch(`${url}${sep}per_page=100&page=${page}`, { headers });
    if (!res.ok) throw new Error(`GitHub API ${res.status} on ${url}`);
    const batch = await res.json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    results.push(...batch);
    if (batch.length < 100) break;
    page++;
  }
  return results;
}

function normalizeRepos(repos) {
  const pub = [];
  let privCount = 0;
  for (const r of repos) {
    if (r.private) {
      privCount++;
    } else {
      pub.push({
        name: r.name,
        private: false,
        archived: Boolean(r.archived),
        url: r.html_url
      });
    }
  }
  pub.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  for (let i = 1; i <= privCount; i++) {
    pub.push({ name: `비공개 저장소 ${i}`, private: true });
  }
  return pub;
}

async function main() {
  // 1. Fetch personal repos
  const userRepos = await fetchAllPages('https://api.github.com/user/repos?affiliation=owner');
  const owners = [{ name: USERNAME, repos: normalizeRepos(userRepos) }];

  // 2. Fetch all accessible organizations dynamically
  const orgs = await fetchAllPages('https://api.github.com/user/orgs');
  orgs.sort((a, b) => a.login.localeCompare(b.login, 'en', { sensitivity: 'base' }));
  for (const org of orgs) {
    const orgRepos = await fetchAllPages(`https://api.github.com/orgs/${encodeURIComponent(org.login)}/repos?type=all`);
    if (orgRepos.length > 0) {
      owners.push({ name: org.login, repos: normalizeRepos(orgRepos) });
    }
  }

  // Format KST date YYYY-MM-DD
  const nowKst = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const snapshot = { date: nowKst, owners };

  // Privacy safety assertion
  const allRepos = owners.flatMap(o => o.repos);
  const leaks = allRepos.filter(r => r.private && (r.url || r.description));
  if (leaks.length > 0) throw new Error(`Privacy assertion failed: ${leaks.length} leaks`);

  const releasesPath = path.join(ROOT, 'data/releases.json');
  const releases = JSON.parse(fs.readFileSync(releasesPath, 'utf8'));
  const totalFruits = Object.values(releases).reduce((s, arr) => s + arr.length, 0);

  // 3. Update docs/tree-3d.html (#snapshot and releases)
  const treePath = path.join(ROOT, 'docs/tree-3d.html');
  let treeHtml = fs.readFileSync(treePath, 'utf8');
  const safeSnap = JSON.stringify(snapshot).replace(/<\/script>/gi, '<\\/script>');
  treeHtml = treeHtml.replace(
    /<script id="snapshot" type="application\/json">[\s\S]*?<\/script>/,
    `<script id="snapshot" type="application/json">${safeSnap}</script>`
  );
  treeHtml = treeHtml.replace(
    /const releases = \{[\s\S]*?\n\};/,
    `const releases = ${JSON.stringify(releases, null, 2)};`
  );
  fs.writeFileSync(treePath, treeHtml, 'utf8');

  // 4. Update profile/gru-banner.svg counts automatically
  const svgPath = path.join(ROOT, 'profile/gru-banner.svg');
  let svg = fs.readFileSync(svgPath, 'utf8');
  svg = svg.replace(
    /배움과 작업의 나무 · 잎 \d+ · 열매 \d+/,
    `배움과 작업의 나무 · 잎 ${allRepos.length} · 열매 ${totalFruits}`
  );
  fs.writeFileSync(svgPath, svg, 'utf8');

  const privCount = allRepos.filter(r => r.private).length;
  console.log(`✅ Synced Gru (${nowKst}): ${owners.length} owners, ${allRepos.length} repos (${allRepos.length - privCount} public, ${privCount} private anonymized), ${totalFruits} releases.`);
}

main().catch(err => {
  console.error('❌ Sync failed:', err.message);
  process.exit(1);
});
