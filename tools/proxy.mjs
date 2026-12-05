#!/usr/bin/env node
/**
 * 本地 CONNECT 代理：绕过本机 DNS 污染（github.com 被解析到不可达 IP）。
 * 仅用于构建机推送，不对外暴露。
 *   node tools/proxy.mjs [port]
 */
import http from 'node:http';
import net from 'node:net';

const PORT = Number(process.argv[2] || 8898);
// 本机对 github.com 的 DNS 被污染，直连 IP 段可用性会随时间变化，按可用性排序并轮询
const MAP = {
  'github.com': [
    '140.82.112.4',
    '140.82.113.4',
    '140.82.114.4',
    '140.82.116.4',
    '20.200.245.247',
    '20.233.83.145',
    '140.82.121.4',
    '20.205.243.166',
  ],
};
const rr = new Map();

function pickIps(host) {
  const ips = MAP[host];
  if (!ips) return null;
  const k = (rr.get(host) || 0) % ips.length;
  rr.set(host, k + 1);
  return [...ips.slice(k), ...ips.slice(0, k)];
}

function connectWithFallback() { /* unused placeholder */ }

http.createServer((req, res) => {
  // 普通 HTTP 代理请求（git 一般不会用到）
  const url = new URL(req.url);
  const up = net.connect(Number(url.port) || 80, url.hostname, () => {
    up.write(`${req.method} ${url.pathname}${url.search} HTTP/1.1\r\n`);
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (req.rawHeaders[i].toLowerCase() === 'proxy-connection') continue;
      up.write(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`);
    }
    up.write('\r\n');
    req.pipe(up); up.pipe(res);
  });
  up.on('error', () => { res.writeHead(502); res.end(); });
}).on('connect', (req, client, head) => {
  const [host, portStr] = req.url.split(':');
  const port = Number(portStr) || 443;

  const ips = pickIps(host);
  if (!ips) {
    const up = net.connect(port, host, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) up.write(head);
      up.pipe(client); client.pipe(up);
    });
    up.on('error', () => client.destroy());
    client.on('error', () => up.destroy());
    return;
  }

  let i = 0;
  const attempt = () => {
    if (i >= ips.length) { console.log(`[proxy] ${host} all failed`); client.destroy(); return; }
    const ip = ips[i++];
    const up = net.connect(port, ip, () => {
      console.log(`[proxy] ${host}:${port} -> ${ip}`);
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) up.write(head);
      up.pipe(client); client.pipe(up);
    });
    up.on('error', () => { try { up.destroy(); } catch {} attempt(); });
    client.on('error', () => { try { up.destroy(); } catch {} });
  };
  attempt();
}).listen(PORT, '127.0.0.1', () => console.log(`proxy listening on 127.0.0.1:${PORT}`));
