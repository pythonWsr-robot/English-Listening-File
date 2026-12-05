#!/usr/bin/env node
/**
 * 分批提交并推送子仓库：把大仓库拆成 ~120MB 的多次 push，避免单次请求超时。
 *   node tools/push-batches.mjs --repos 1,2,3 [--force] [--batch 120]
 * 需要环境变量：GITHUB_TOKEN、可选 GIT_PROXY
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE = path.resolve(__dirname, '..', '..');
const REPOS = path.join(WORKSPACE, 'repos');

const argv = process.argv.slice(2);
const argOf = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : def;
};
const repoNames = argOf('--repos', '1,2,3,4,5,6,7').split(',').map((s) => s.trim()).filter(Boolean);
const BATCH_MB = Number(argOf('--batch', '120'));
const FORCE = argv.includes('--force');
const TRANSPORT = argOf('--transport', 'https');   // https | ssh
const TOKEN = process.env.GITHUB_TOKEN;
const PROXY = process.env.GIT_PROXY || '';

if (TRANSPORT === 'https' && !TOKEN) throw new Error('GITHUB_TOKEN missing');

const ORG = 'pythonWsr-robot';
const BATCH_BYTES = BATCH_MB * 1024 * 1024;

function envFor(n) {
  const cfg = [['http.postBuffer', '524288000']];
  if (TRANSPORT === 'https') {
    cfg.push(['http.extraHeader', 'AUTHORIZATION: basic ' + Buffer.from(`x-access-token:${TOKEN}`).toString('base64')]);
    if (PROXY) cfg.push(['http.proxy', PROXY]);
  }
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  env.GIT_CONFIG_COUNT = String(cfg.length);
  cfg.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${i}`] = k; env[`GIT_CONFIG_VALUE_${i}`] = v; });
  if (TRANSPORT === 'ssh') {
    const key = path.join(WORKSPACE, '.deploy-keys', `repo${n}_ed25519`);
    if (!fs.existsSync(key)) throw new Error(`missing deploy key ${key}`);
    env.GIT_SSH_COMMAND = `ssh -i "${key}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o BatchMode=yes -o ConnectTimeout=20`;
  }
  return env;
}

const PACK_ARGS = ['-c', 'core.bigFileThreshold=1m', '-c', 'pack.window=0', '-c', 'pack.depth=0', '-c', 'pack.threads=4'];

function git(dir, args, env) {
  const r = spawnSync('git', [...PACK_ARGS, '-C', dir, ...args], {
    encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env, cwd: dir,
  });
  if (r.status !== 0) throw new Error(`git ${args.slice(0, 2).join(' ')} failed:\n${(r.stdout || '') + (r.stderr || '')}`);
  return (r.stdout || '') + (r.stderr || '');
}

function walk(dir, base = '', out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git') continue;
    const abs = path.join(dir, e.name);
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) walk(abs, rel, out);
    else out.push({ rel, size: fs.statSync(abs).size });
  }
  return out;
}

const mb = (n) => (n / 1024 / 1024).toFixed(1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const el = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;

for (const n of repoNames) {
  const name = `English-Listening-File-${n}`;
  const dir = path.join(REPOS, name);
  if (!fs.existsSync(dir)) throw new Error(`missing dir ${dir}`);

  const files = walk(dir).sort((a, b) => a.rel.localeCompare(b.rel, 'zh-Hans-CN', { numeric: true }));
  const total = files.reduce((s, f) => s + f.size, 0);

  const env = envFor(n);
  // 重建历史（这些仓库都是本次新建、内容只由本脚本产生）
  fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true });
  git(dir, ['init', '-b', 'main'], env);
  git(dir, ['config', 'core.autocrlf', 'false'], env);
  git(dir, ['config', 'core.quotepath', 'false'], env);
  git(dir, ['config', 'user.name', 'pythonWsr-robot'], env);
  git(dir, ['config', 'user.email', '289222273+pythonWsr-robot@users.noreply.github.com'], env);

  const url = TRANSPORT === 'ssh'
    ? `git@github.com:${ORG}/${name}.git`
    : `https://github.com/${ORG}/${name}.git`;
  const generated = files.filter((f) => ['index.html', 'manifest.json', '.nojekyll'].includes(f.rel));
  const media = files.filter((f) => !generated.includes(f));

  const batches = [];
  let cur = [], curSize = 0;
  for (const f of media) {
    cur.push(f); curSize += f.size;
    if (curSize >= BATCH_BYTES) { batches.push(cur); cur = []; curSize = 0; }
  }
  if (cur.length) batches.push(cur);

  console.log(`\n=== ${name} · ${files.length} files · ${mb(total)} MB · ${batches.length} batches ===`);

  // 第一批带上页面与清单
  const first = [...generated, ...batches[0]];
  batches[0] = first;

  let pushed = 0;
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    const size = batch.reduce((s, f) => s + f.size, 0);
    git(dir, ['add', '--', ...batch.map((f) => f.rel)], env);
    const msg = `Add ${name} part ${i + 1}/${batches.length} (${mb(size)} MB, ${batch.length} files)`;
    git(dir, ['commit', '-q', '-m', msg], env);

    let attempt = 0, ok = false, err = '';
    while (attempt < 4 && !ok) {
      attempt++;
      const s = Date.now();
      const pushArgs = ['push', ...(FORCE ? ['--force'] : []), url, 'main'];
      const r = spawnSync('git', [...PACK_ARGS, '-C', dir, ...pushArgs], {
        encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env,
      });
      if (r.status === 0) {
        ok = true;
        pushed += size;
        console.log(`  [${i + 1}/${batches.length}] ${mb(size).padStart(6)} MB  ${((Date.now() - s) / 1000).toFixed(0)}s  total ${mb(pushed)} / ${mb(total)} MB  (${el()})`);
      } else {
        err = (r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' | ');
        console.log(`  [${i + 1}/${batches.length}] attempt ${attempt} failed: ${err}`);
        if (attempt < 4) await sleep(4000 * attempt);
      }
    }
    if (!ok) throw new Error(`push failed after 4 attempts: ${err}`);
  }
  console.log(`  ✓ ${name} done`);
}

console.log(`\nAll done in ${el()}`);
