#!/usr/bin/env node
/**
 * 英语听力资源库 · 构建脚本
 *
 *   node tools/build.mjs            构建全部（主站 + 7 个子站）
 *   node tools/build.mjs --main     只构建主站
 *   node tools/build.mjs --repos    只构建子站
 *
 * 输入：<workspace>/file  （原始素材，.exe 安装包会被跳过）
 * 输出：<workspace>/English-Listening-File  主仓库内容（file/**.url + manifest.json + index.html）
 *      <workspace>/repos/English-Listening-File-<n>  子仓库内容（原文件硬链接 + index.html + manifest.json）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE = path.resolve(__dirname, '..', '..');
const SOURCE = path.join(WORKSPACE, 'file');
const MAIN = path.join(WORKSPACE, 'English-Listening-File');
const REPOS = path.join(WORKSPACE, 'repos');
const TPL = path.join(__dirname, 'templates');
const STATIC = path.join(__dirname, 'static');

const ORG = 'pythonWsr-robot';
const MAIN_REPO = 'English-Listening-File';
const SITE = `https://${ORG}.github.io/`;
const MAIN_SITE = `${SITE}${MAIN_REPO}/`;
const subRepoName = (n) => `English-Listening-File-${n}`;
const subRepoLabel = (n) => `English Listening File ${n}`;
const subRepoUrl = (n) => `${SITE}${subRepoName(n)}/`;

const EXCLUDE_EXT = new Set(['.exe']);
const PLAYABLE = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'flac', 'opus', 'wma', 'm4b']);

const args = process.argv.slice(2);
const doMain = !args.includes('--repos');
const doRepos = !args.includes('--main');

/* ---------------------------------------------------------------- 扫描 */

function walk(dir, base = '', out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '.git') continue;
    const abs = path.join(dir, ent.name);
    const rel = base ? `${base}/${ent.name}` : ent.name;
    if (ent.isDirectory()) walk(abs, rel, out);
    else if (ent.isFile() && !EXCLUDE_EXT.has(path.extname(ent.name).toLowerCase())) {
      out.push({ rel, abs, size: fs.statSync(abs).size });
    }
  }
  return out;
}

/* ---------------------------------------------------------------- 分片规则 */

function head2(name) {
  const m = /^(\d{2})-/.exec(name);
  return m ? Number(m[1]) : 0;
}

/** 返回该文件应归属的仓库编号 1..7 */
function repoOf(rel) {
  const parts = rel.split('/');
  const top = parts[0] || '';
  if (!top.includes('MP3')) return 1;              // 电子版配套资源
  const cat = parts[1] || '';
  if (/^01-/.test(cat)) return 1;                  // 词汇表
  if (/^06-/.test(cat)) return 1;                  // 加背景音
  if (/^02-/.test(cat)) return head2(parts[parts.length - 1]) <= 30 ? 1 : 2;
  if (/^03-/.test(cat)) return 5;                  // 快版音频 整体
  if (/^04-/.test(cat)) {
    const n = head2(parts[parts.length - 1]);
    return n <= 20 ? 2 : n <= 40 ? 3 : 4;
  }
  if (/^07-/.test(cat)) return head2(parts[parts.length - 1]) <= 30 ? 3 : 4;
  if (/^05-/.test(cat)) return head2(parts[2] || '') <= 30 ? 6 : 7;   // 按试题文件夹
  throw new Error(`无法归类: ${rel}`);
}

/* ---------------------------------------------------------------- 工具 */

const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');
const extOf = (p) => path.extname(p).slice(1).toLowerCase();
const mb = (n) => (n / 1024 / 1024).toFixed(1);

const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });

function rimraf(target, keep = []) {
  if (!fs.existsSync(target)) return;
  for (const name of fs.readdirSync(target)) {
    if (keep.includes(name)) continue;
    fs.rmSync(path.join(target, name), { recursive: true, force: true });
  }
}

function writeFileEnsured(abs, content) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

/** 清单内容未变时保留旧时间戳，避免每次构建都产生无意义 diff */
function writeManifest(file, manifest) {
  try {
    const prev = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (prev && prev.generated) {
      const strip = (o) => JSON.stringify({ ...o, generated: '' });
      if (strip(prev) === strip(manifest)) manifest.generated = prev.generated;
    }
  } catch { /* 首次构建或文件损坏，直接写新时间戳 */ }
  fs.writeFileSync(file, JSON.stringify(manifest));
  // 同源脚本副本：直接双击 index.html（file://）时 fetch 会被拦，<script> 加载不受此限制
  fs.writeFileSync(file.replace(/\.json$/, '.js'), `window.__MANIFEST__=${JSON.stringify(manifest)};\n`);
}

function hardlink(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  if (fs.existsSync(dst)) fs.unlinkSync(dst);
  fs.linkSync(src, dst);
}

/* ---------------------------------------------------------------- 主站 */

function buildMain(files) {
  console.log('\n▶ 构建主站 …');
  const fileDir = path.join(MAIN, 'file');
  fs.mkdirSync(fileDir, { recursive: true });
  rimraf(fileDir);

  let done = 0;
  for (const f of files) {
    const url = subRepoUrl(f.repo) + encPath(f.rel);
    const body = `[InternetShortcut]\r\nURL=${url}\r\n`;
    writeFileEnsured(path.join(fileDir, f.rel + '.url'), body);
    if (++done % 100 === 0) process.stdout.write(`\r  写入 .url ${done}/${files.length}`);
  }
  process.stdout.write(`\r  写入 .url ${files.length}/${files.length}\n`);

  const manifest = {
    generated: new Date().toISOString(),
    site: {
      main: MAIN_SITE,
      repos: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [String(n), subRepoUrl(n)])),
    },
    files: files.map((f) => ({ p: f.rel, r: f.repo, n: f.size, e: extOf(f.rel) })),
  };
  writeManifest(path.join(MAIN, 'manifest.json'), manifest);

  fs.copyFileSync(path.join(TPL, 'main.html'), path.join(MAIN, 'index.html'));
  fs.copyFileSync(path.join(STATIC, '404.html'), path.join(MAIN, '404.html'));
  fs.copyFileSync(path.join(STATIC, 'robots.txt'), path.join(MAIN, 'robots.txt'));
  fs.writeFileSync(path.join(MAIN, '.nojekyll'), '');
  fs.writeFileSync(
    path.join(MAIN, '.gitignore'),
    ['repos/', 'Thumbs.db', 'desktop.ini', '.DS_Store', ''].join('\n')
  );
  console.log(`  ✓ index.html / manifest.json / .nojekyll / .gitignore / 404.html / robots.txt（${files.length} 条 .url）`);
}

/* ---------------------------------------------------------------- 子站 */

function buildRepos(files) {
  console.log('\n▶ 构建 7 个子站 …');
  const playerTpl = fs.readFileSync(path.join(TPL, 'player.html'), 'utf8');
  const byRepo = new Map();
  for (const f of files) {
    if (!byRepo.has(f.repo)) byRepo.set(f.repo, []);
    byRepo.get(f.repo).push(f);
  }

  for (const n of [1, 2, 3, 4, 5, 6, 7]) {
    const list = byRepo.get(n) || [];
    const dir = path.join(REPOS, subRepoName(n));
    fs.mkdirSync(dir, { recursive: true });
    rimraf(dir, ['.git', 'manifest.json']);   // 保留 .git 历史与旧清单（用于比较时间戳）

    for (const f of list) hardlink(f.abs, path.join(dir, ...f.rel.split('/')));

    const manifest = {
      generated: new Date().toISOString(),
      site: {
        main: MAIN_SITE,
        repos: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((k) => [String(k), subRepoUrl(k)])),
      },
      files: list.map((f) => ({ p: f.rel, r: f.repo, n: f.size, e: extOf(f.rel) })),
    };
    writeManifest(path.join(dir, 'manifest.json'), manifest);

    const html = playerTpl
      .replaceAll('__MAIN_SITE__', MAIN_SITE)
      .replaceAll('__REPO_LABEL__', subRepoLabel(n));
    fs.writeFileSync(path.join(dir, 'index.html'), html);
    fs.writeFileSync(path.join(dir, '.nojekyll'), '');

    const bytes = list.reduce((s, f) => s + f.size, 0);
    console.log(`  ✓ ${subRepoName(n).padEnd(26)} ${String(list.length).padStart(4)} 个文件  ${mb(bytes).padStart(7)} MB`);
  }
}

/* ---------------------------------------------------------------- main */

function main() {
  if (!fs.existsSync(SOURCE)) throw new Error(`素材目录不存在: ${SOURCE}`);
  const raw = walk(SOURCE);
  const files = raw
    .filter((f) => !EXCLUDE_EXT.has(path.extname(f.rel).toLowerCase()))
    .map((f) => ({ ...f, rel: f.rel.split(path.sep).join('/') }))
    .map((f) => ({ ...f, repo: repoOf(f.rel) }))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const total = files.reduce((s, f) => s + f.size, 0);
  console.log(`素材: ${files.length} 个文件, ${mb(total)} MB（已排除 .exe）`);

  if (doMain) buildMain(files);
  if (doRepos) buildRepos(files);

  console.log('\n■ 分片汇总');
  const head = (rel) => {
    const p = rel.split('/');
    return p[0] && p[0].includes('MP3') ? `${p[1]}` : p[0];
  };
  for (const n of [1, 2, 3, 4, 5, 6, 7]) {
    const list = files.filter((f) => f.repo === n);
    const bytes = list.reduce((s, f) => s + f.size, 0);
    const cats = [...new Set(list.map((f) => head(f.rel)))].sort(collator.compare);
    console.log(`  File ${n}: ${String(list.length).padStart(4)} files  ${mb(bytes).padStart(7)} MB  ← ${cats.join(' | ')}`);
  }
  console.log(`\n主站: ${MAIN_SITE}`);
}

main();
