#!/usr/bin/env node
/**
 * 端到端验收：真实等待（不依赖 virtual-time-budget），通过 CDP 驱动 Edge/Chrome。
 * 用法：先 node tools/serve.mjs 8899，再 node tools/e2e.mjs [baseUrl]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LIVE = process.argv.includes('--live');
const ROOT = LIVE
  ? 'https://pythonWsr-robot.github.io'
  : (process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'http://127.0.0.1:8899');
const REPOS_ROOT = LIVE ? ROOT : ROOT + '/repos';
const EDGE = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find((p) => fs.existsSync(p));
if (!EDGE) throw new Error('未找到浏览器');

const PORT = 9333;
const profile = path.join(os.tmpdir(), 'edgetest-' + Date.now());
const proc = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--autoplay-policy=no-user-gesture-required',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore', detached: false });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function targets() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await r.json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch {}
    await sleep(250);
  }
  throw new Error('CDP 未就绪');
}

class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); }
  async connect() {
    this.ws = new WebSocket(this.url);
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error');
    return r.result.value;
  }
  async goto(url, settle = 900) {
    await this.send('Page.navigate', { url });
    await sleep(settle);
  }
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? '  「' + detail + '」' : ''}`);
}

const enc = (s) => s.split('/').map(encodeURIComponent).join('/');

async function waitFor(fn, ok, timeout = 20000, step = 250) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    last = await fn();
    if (ok(last)) return last;
    await sleep(step);
  }
  return last;
}
const FOLDER = '维克多英语  2026高中英语听力强化训练 高三分册 MP3/01-26高三强化 词汇表';
const MP3 = FOLDER + '/01-26年高三强化（试题1）词汇表.mp3';
const REPO1 = REPOS_ROOT + '/English-Listening-File-1/index.html';
const MAIN = ROOT + '/English-Listening-File/';

(async () => {
  const t = await targets();
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  console.log('\n【主站】');
  await cdp.goto(MAIN, 1500);
  check('根目录显示 2 个文件夹', await cdp.evaluate("document.querySelectorAll('#view .row.dir').length") === 2);
  check('根目录不显示文件', await cdp.evaluate("document.querySelectorAll('#view .row.file').length") === 0);
  check('状态栏统计 916', (await cdp.evaluate("document.getElementById('status').textContent")).includes('916'));

  await cdp.goto(MAIN + '#' + enc(FOLDER), 900);
  check('进入子文件夹显示 60 个文件', await cdp.evaluate("document.querySelectorAll('#view .row.file').length") === 60);
  // 页面已从 <button> 改为 <a download>（第 1 批），故按 <a> 的 download / href 断言
  check('mp3 行同时有播放+下载', await cdp.evaluate(`(() => {
    const row = document.querySelectorAll('#view .row.file')[0];
    const as = [...row.querySelectorAll('a')];
    const dl = as.find(a => a.hasAttribute('download'));
    const pl = as.find(a => (a.getAttribute('href') || '').includes('/index.html?path='));
    if (!dl || !pl) return false;
    const name = dl.getAttribute('download') || '';
    const d = new URL(dl.href), p = new URL(pl.href);
    return /\.mp3$/i.test(name)
      && d.origin === p.origin
      && d.pathname.endsWith('/' + encodeURIComponent(name))
      && p.pathname.endsWith('/index.html')
      && (p.searchParams.get('path') || '').endsWith(name);
  })()`));
  check('面包屑含根目录', (await cdp.evaluate("document.getElementById('crumbs').textContent")).includes('根目录'));

  const ascFirst = await cdp.evaluate("document.querySelector('#view .row.file .nm span').textContent");
  await cdp.evaluate("document.getElementById('sortBtn').click()");
  const descFirst = await cdp.evaluate("document.querySelector('#view .row.file .nm span').textContent");
  check('排序切换生效', ascFirst !== descFirst, `${ascFirst.slice(0, 8)} → ${descFirst.slice(0, 8)}`);
  check('降序第一位为第60条', descFirst.startsWith('60-'));
  await cdp.evaluate("document.getElementById('sortBtn').click()");

  await cdp.evaluate(`(() => { const q = document.getElementById('q'); q.value = '试题3'; q.dispatchEvent(new Event('input')); })()`);
  await sleep(300);
  const hits = await cdp.evaluate("document.querySelectorAll('#view .row.file').length");
  check('搜索命中文件', hits > 0, hits + ' 条');
  check('搜索结果带路径', await cdp.evaluate("!!document.querySelector('#view .path-sub')"));
  await cdp.evaluate("document.getElementById('q').value=''; document.getElementById('q').dispatchEvent(new Event('input'))");

  const PDF_FOLDER = '维克多英语  2026高中英语听力强化训练 高三分册 电子版配套资源';
  await cdp.goto(MAIN + '#' + enc(PDF_FOLDER), 900);
  // 同上：按 <a download> 断言，pdf 行不应出现播放入口
  const pdfRows = await cdp.evaluate(`[...document.querySelectorAll('#view .row.file')]
    .filter(r => r.textContent.includes('.pdf'))
    .map(r => ({
      dl: !!r.querySelector('a[download]'),
      pl: [...r.querySelectorAll('a')].some(a => (a.getAttribute('href') || '').includes('/index.html?path='))
    }))`);
  check('pdf 只有下载、无播放', pdfRows.length > 0 && pdfRows.every((r) => r.dl && !r.pl), JSON.stringify(pdfRows));

  // PDF 预览弹层
  await cdp.evaluate(`(() => {
    const row = [...document.querySelectorAll('#view .row.file')].find(r => r.textContent.includes('.pdf'));
    row.querySelector('.acts .btn.primary').click();
  })()`);
  await sleep(500);
  check('pdf 预览弹层打开', await cdp.evaluate("!document.getElementById('pdfModal').hidden") === true);
  const pdfSrc = await cdp.evaluate("document.getElementById('pdfFrame').getAttribute('src') || ''");
  check('预览指向 pdf 文件', /\.pdf$/i.test(decodeURIComponent(pdfSrc)), decodeURIComponent(pdfSrc).slice(-36));
  check('预览弹层锁定页面滚动', await cdp.evaluate("document.body.classList.contains('modal-open')") === true);
  await cdp.evaluate("document.getElementById('pdfClose').click()");
  check('预览可关闭', await cdp.evaluate("document.getElementById('pdfModal').hidden") === true);


  const corsOk = await cdp.evaluate(`fetch('${REPOS_ROOT}/English-Listening-File-1/${enc(MP3)}').then(r=>r.ok)`);
  check('跨域 fetch 音频（下载按钮前置条件）', corsOk === true);

  console.log('\n【播放页】');
  const tLoad = Date.now();
  await cdp.goto(REPO1 + '?path=' + encodeURIComponent(MP3) + '&back=' + encodeURIComponent(FOLDER), 800);
  const dur = await waitFor(
    () => cdp.evaluate("document.getElementById('dur').textContent"),
    (t) => t && t !== '--:--' && t !== '0:00',
    30000,
  );
  check('读取到总时长', dur && dur !== '--:--', `${dur}  (${((Date.now() - tLoad) / 1000).toFixed(1)}s)`);
  check('标题正确', (await cdp.evaluate("document.getElementById('title').textContent")) === '01-26年高三强化（试题1）词汇表');
  check('序号 1/60', (await cdp.evaluate("document.getElementById('tag').textContent")).includes('第 1 / 60 首'));

  await cdp.evaluate("document.getElementById('audio').currentTime = 20");
  const cur = await waitFor(
    () => cdp.evaluate("document.getElementById('cur').textContent"),
    (t) => t === '0:20',
    8000,
  );
  check('拖动/跳转后当前时间更新', cur === '0:20', cur);

  await cdp.evaluate("document.getElementById('rate').value='1.5'; document.getElementById('rate').dispatchEvent(new Event('change'))");
  check('倍速设为 1.5', await cdp.evaluate("document.getElementById('audio').playbackRate") === 1.5);
  await cdp.evaluate("document.getElementById('rate').value='custom'; document.getElementById('rate').dispatchEvent(new Event('change'))");
  check('自定义倍速输入框出现', await cdp.evaluate("!document.getElementById('customRate').hidden"));
  await cdp.evaluate("const c=document.getElementById('customRate'); c.value='1.3'; c.dispatchEvent(new Event('change'))");
  check('自定义倍速生效 1.3', Math.abs((await cdp.evaluate("document.getElementById('audio').playbackRate")) - 1.3) < 1e-6);

  await cdp.evaluate("document.getElementById('next').click()");
  await sleep(600);
  check('下一首切到第 2 条', (await cdp.evaluate("document.getElementById('tag').textContent")).includes('第 2 / 60 首'));
  check('下一首标题=02…', (await cdp.evaluate("document.getElementById('title').textContent")).startsWith('02-'));
  await cdp.evaluate("document.getElementById('prev').click()");
  await sleep(600);
  check('上一首回到第 1 条', (await cdp.evaluate("document.getElementById('tag').textContent")).includes('第 1 / 60 首'));

  // 当前文件夹列表
  await cdp.evaluate("document.getElementById('listBtn').click()");
  await sleep(300);
  check('列表抽屉打开', await cdp.evaluate("!document.getElementById('drawer').hidden") === true);
  check('列表条目数 = 60', await cdp.evaluate("document.querySelectorAll('#drawerList .drawer-item').length") === 60);
  check('列表标记当前曲目', await cdp.evaluate("document.querySelector('#drawerList .drawer-item[aria-current=\"true\"]') !== null") === true);
  await cdp.evaluate("document.querySelectorAll('#drawerList .drawer-item')[2].click()");
  await sleep(800);
  check('点击列表项切到第 3 首', (await cdp.evaluate("document.getElementById('tag').textContent")).includes('第 3 / 60 首'));
  check('切换后抽屉关闭', await cdp.evaluate("document.getElementById('drawer').hidden") === true);
  await cdp.evaluate("document.getElementById('prev').click(); document.getElementById('prev').click();");
  await sleep(600);

  await cdp.evaluate("document.getElementById('cache').click()");
  const cached = await waitFor(
    () => cdp.evaluate("Object.keys(localStorage).some(k=>k.startsWith('elf.pos.'))"),
    (v) => v === true,
    5000,
  );
  check('缓存写入 localStorage', cached === true);
  check('缓存按钮显示已缓存', (await cdp.evaluate("document.getElementById('cache').textContent")).includes('已缓存'));
  await cdp.evaluate("document.getElementById('cache').click()");
  check('再次点击清除缓存', await waitFor(
    () => cdp.evaluate("Object.keys(localStorage).some(k=>k.startsWith('elf.pos.'))"),
    (v) => v === false, 4000) === false);

  check('下载链接指向 mp3', (await cdp.evaluate("document.getElementById('dl').getAttribute('href')")).endsWith('.mp3'));

  console.log('\n【重定向】');
  const isMain = "(location.href.toLowerCase().startsWith('https://pythonwsr-robot.github.io/english-listening-file/'))";
  const redirected = () => waitFor(() => cdp.evaluate(isMain), (v) => v === true, 20000);
  await cdp.goto(REPO1, 1200);
  check('无 path 参数 → 跳主站', await redirected() === true, await cdp.evaluate('document.title'));
  await cdp.goto(REPO1 + '?path=%E4%B8%8D%E5%AD%98%E5%9C%A8.mp3', 1200);
  check('无效 path → 跳主站', await redirected() === true, await cdp.evaluate('document.title'));

  const fail = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - fail.length}/${results.length} 通过`);
  if (fail.length) { console.log('失败项：', fail.map((f) => f.name).join('; ')); process.exitCode = 1; }

  try { cdp.ws.close(); } catch {}
  proc.kill();
  await sleep(300);
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); try { proc.kill(); } catch {} process.exit(1); });
