import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { errorText } from 'dsh-world-core/internal/faults';
import { knownHost, sendJson } from 'dsh-world-core/internal/http';

/**
 * 岸桥（岸·潮生的电脑端连接层）内嵌进 World 控制台「手机端」页签。
 *
 * 由 dsh-world 插件进程自己托管 EasyTier 内核与配对二维码，用户不再需要单独运行一个电脑端程序。
 * 所有接口都在该世界的控制台前缀下（`<prefix>/phone-link/*`），沿用控制台登录态、knownHost 与
 * sec-fetch-site 检查；另起一个只读状态口（默认 18890，只有 /status 与 /reconnect，不含任何口令），
 * 供手机上的岸页面做「连接体检」。
 *
 * 运行时（EasyTier v2.7.2，LGPL-3.0）不随 npm 包分发：放在 `$DSH_HOME/an-shore-host/easytier/`
 * （或用 `AN_SHORE_RUNTIME` 指定目录，或 `assets/shore/easytier/`），按平台放 easytier-core 与 easytier-cli。
 * 配置在同目录 `config.json`：首次启动自动生成，之后沿用；不会改动世界或其它插件的数据与配置。
 */
export interface PhoneLinkStatus {
  ok: true;
  available: boolean;
  core: boolean;
  connected: boolean;
  p2p: boolean;
  attached: boolean;
  status: string;
  time: string;
  tunnel?: string;
  latency?: string;
  loss?: string;
}

export interface PhoneLinkPairing {
  ok: true;
  payload: string;
  qr: string | null;
  qrError: string;
  peers: string[];
  networkName: string;
  host: string;
  port: number;
  phoneIp: string;
  status: PhoneLinkStatus;
}

export interface PhoneLinkHost {
  /** 连接核心文件是否已就位；没有装运行时就不注册路由、不产生任何副作用。 */
  available(): boolean;
  boot(): void;
  status(force?: boolean): Promise<PhoneLinkStatus>;
  pairing(): Promise<PhoneLinkPairing>;
  reconnect(): Promise<PhoneLinkStatus>;
  regenerate(): Promise<PhoneLinkPairing>;
  setPeers(peers: unknown): Promise<PhoneLinkPairing>;
  dispose(): Promise<void>;
}

export interface PhoneLinkHostOptions {
  profileDir: string;
  /** 覆盖 $DSH_HOME（测试时用）。 */
  dshHome?: string;
  /** 覆盖连接核心所在目录（测试/打包时用）。 */
  runtimeDir?: string;
}

interface HostConfig {
  version: number;
  networkName: string;
  networkSecret: string;
  virtualIpv4: string;
  prefixLength: number;
  phoneIpv4: string;
  lanIp: string;
  lanCidr: string;
  hostname: string;
  instanceName: string;
  rpcPort: number;
  statusPort: number;
  peers: string[];
  shorePort: number;
  shorePath: string;
}

interface QrCodeLike {
  addData(data: string, mode?: 'Numeric' | 'Alphanumeric' | 'Byte' | 'Kanji'): void;
  make(): void;
  createDataURL(cellSize?: number, margin?: number): string;
}

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const WORLD_ROOT = resolve(MODULE_DIR, '..', '..');
const DEFAULT_PEERS = ['tcp://225284.xyz:11010', 'tcp://183.230.36.171:11010'];
const CORE_NAME = process.platform === 'win32' ? 'easytier-core.exe' : 'easytier-core';
const CLI_NAME = process.platform === 'win32' ? 'easytier-cli.exe' : 'easytier-cli';
const MAX_LOG = 512 * 1024;
const PEER_RE = /^(tcp|udp|ws|wss|tcp6|udp6):\/\/[^\s/]+:\d{1,5}$/;

const requireFromHere = createRequire(import.meta.url);
interface QrFactory {
  (typeNumber: number, errorCorrectionLevel: 'L' | 'M' | 'Q' | 'H'): QrCodeLike;
}

function hhmmss(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch { /* ignore */ }
      done(value);
    };
    socket.setTimeout(350, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/** 当前可能在用的局域网 IPv4（排除回环、link-local 与常见虚拟网卡），私网地址优先。 */
export function lanCandidates(): string[] {
  const out: string[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    if (/^(easytier|tailscale|radmin|zerotier|wintun|tun\d|utun|vEthernet|docker|vmware|virtual|loopback|zt|br-|virbr)/i.test(name)) continue;
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      out.push(a.address);
    }
  }
  const rank = (ip: string) => ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3;
  return out.sort((a, b) => rank(a) - rank(b));
}

/**
 * 从 profile 的 cordis.patch.yml 里取 dsh-an-shore 的 secret，用来拼配对码里的 `/an/<secret>` 入口路径。
 * 读不到时返回空串（不影响已写在 config.json 里的 shorePath）。
 */
export function readShoreSecret(profileDir: string): string {
  try {
    const file = join(profileDir, 'cordis.patch.yml');
    if (!existsSync(file)) return '';
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (!/^\s*-\s+id:\s*dsh-an-shore\s*$/.test(lines[i]!)) continue;
      for (let j = i + 1; j < lines.length && j < i + 40; j++) {
        if (/^\s*-\s+(id|name):/.test(lines[j]!)) break;
        const m = /^\s*secret:\s*['"]?([^'"#\s]+)['"]?\s*(#.*)?$/.exec(lines[j]!);
        if (m?.[1] && m[1].length >= 4) return m[1];
      }
    }
  } catch { /* ignore */ }
  return '';
}

export function validShorePath(p: unknown): p is string {
  return typeof p === 'string' && p.startsWith('/an/') && !p.includes('?') && !p.includes('#') && !p.includes('..') && p.length > 4;
}

/** 校验并规整共享节点列表（返回去重后的新数组；不合法抛错）。 */
export function normalizePeers(peers: unknown): string[] {
  if (!Array.isArray(peers)) throw new Error('peers 必须是数组');
  const clean: string[] = [];
  for (const item of peers) {
    const value = String(item ?? '').trim();
    if (!value) continue;
    if (!PEER_RE.test(value)) throw new Error('共享节点格式不对：' + value);
    if (!clean.includes(value)) clean.push(value);
  }
  if (clean.length > 8) throw new Error('共享节点最多 8 个');
  if (!clean.length) throw new Error('至少保留一个共享节点');
  return clean;
}

/** 构造手机端扫码的配对 JSON（v1，字段与岸 App 约定一致）。 */
export function buildPairingPayload(c: Pick<HostConfig, 'networkName' | 'networkSecret' | 'phoneIpv4' | 'prefixLength' | 'lanIp' | 'shorePort' | 'peers' | 'shorePath'>): string {
  if (!validShorePath(c.shorePath)) throw new Error('还没找到 dsh-an-shore 的口令配置：请在 profile 的 cordis.patch.yml 里给 dsh-an-shore 设置 secret 后重启 DSH');
  if (!c.lanIp) throw new Error('没找到这台电脑的局域网地址（请确认电脑已连上网络）');
  return JSON.stringify({ v: 1, n: c.networkName, s: c.networkSecret, i: c.phoneIpv4, p: c.prefixLength, r: c.lanIp, rp: c.shorePort, peers: c.peers, e: c.shorePath });
}

/** 解析 `easytier-cli -p 127.0.0.1:<rpc> peer` 的表格，看手机节点在不在、是不是 p2p。 */
export function parsePeerStatus(table: string, phoneIpv4: string, prefixLength: number): Pick<PhoneLinkStatus, 'connected' | 'p2p' | 'status' | 'tunnel' | 'latency' | 'loss'> {
  const wanted = `${phoneIpv4}/${prefixLength}`;
  for (const raw of table.replace(/\r/g, '').split('\n')) {
    if (!raw.includes('|')) continue;
    const cells = raw.split('|').map((cell) => cell.trim());
    if (!cells.some((cell) => cell === wanted || cell.startsWith(wanted + ' '))) continue;
    if (cells.length < 9) continue;
    const cost = cells[3]!, latency = cells[4]!, loss = cells[5]!, tunnel = cells[8]!;
    if (/^p2p/i.test(cost)) return { connected: true, p2p: true, tunnel, latency, loss, status: `手机已直连 · ${tunnel} · ${latency} ms · 丢包 ${loss}` };
    if (cost) return { connected: true, p2p: false, status: `手机已连接（中继 ${cost}） · ${latency} ms` };
  }
  return { connected: false, p2p: false, status: '等待手机连接…' };
}

function defaultConfig(profileDir: string, lanIp: string): HostConfig {
  const secret = readShoreSecret(profileDir);
  return {
    version: 1,
    networkName: 'shore-' + randomBytes(4).toString('hex'),
    networkSecret: randomBytes(6).toString('hex'),
    virtualIpv4: '10.88.88.1', prefixLength: 24, phoneIpv4: '10.88.88.2',
    lanIp, lanCidr: lanIp ? lanIp + '/32' : '',
    hostname: 'shore-pc', instanceName: 'shore-link',
    rpcPort: 15888, statusPort: 18890, peers: DEFAULT_PEERS.slice(), shorePort: 8899,
    shorePath: secret ? '/an/' + secret : '',
  };
}

function buildArgs(c: HostConfig): string[] {
  return [
    '--no-tun', 'true',
    '-i', `${c.virtualIpv4}/${c.prefixLength}`,
    '-n', c.lanCidr,
    '--network-name', c.networkName,
    '--network-secret', c.networkSecret,
    '--hostname', c.hostname,
    '--instance-name', c.instanceName,
    '--rpc-portal', String(c.rpcPort),
    ...c.peers.flatMap((peer) => ['-p', peer]),
  ];
}

/** 一个世界控制台专属的岸桥宿主：状态/内核/配置都在这个闭包里，不共享给别的世界。 */
export function createPhoneLinkHost(options: PhoneLinkHostOptions): PhoneLinkHost {
  let profileDir = options.profileDir;
  const dshHome = options.dshHome || process.env.DSH_HOME || resolve(profileDir, '..', '..');
  const root = join(dshHome, 'an-shore-host');
  const configPath = join(root, 'config.json');
  const logPath = join(root, 'shore-host.log');
  let booted = false;
  let disposed = false;
  let attached = false;
  let starting = false;
  let child: ChildProcess | null = null;
  let statusServer: Server | null = null;
  let statusServerStarted = false;
  let lastError = '';
  let statusCache: PhoneLinkStatus | null = null;
  let statusCacheAt = 0;
  let qrCache: { payload: string; url: string } | null = null;

  function runtimeDir(): string {
    const list = [
      options.runtimeDir,
      process.env.AN_SHORE_RUNTIME,
      join(root, 'easytier'),
      join(WORLD_ROOT, 'assets', 'shore', 'easytier'),
    ].filter((v): v is string => typeof v === 'string' && v.length > 0);
    return list.find((dir) => existsSync(join(dir, CORE_NAME))) ?? list[0]!;
  }
  const coreExe = () => join(runtimeDir(), CORE_NAME);
  const cliExe = () => join(runtimeDir(), CLI_NAME);

  function log(line: string): void {
    try {
      if (!existsSync(root)) mkdirSync(root, { recursive: true });
      if (existsSync(logPath) && statSync(logPath).size > MAX_LOG) renameSync(logPath, logPath + '.1');
      appendFileSync(logPath, `${hhmmss()} ${line}\n`);
    } catch { /* ignore */ }
  }

  function loadConfig(): HostConfig {
    try { mkdirSync(root, { recursive: true }); } catch { /* ignore */ }
    let cfg: HostConfig;
    if (existsSync(configPath)) {
      cfg = JSON.parse(readFileSync(configPath, 'utf8')) as HostConfig;
    } else {
      const candidates = lanCandidates();
      cfg = defaultConfig(profileDir, candidates[0] ?? '');
    }
    let changed = !existsSync(configPath);
    if (!Number.isInteger(cfg.rpcPort) || cfg.rpcPort < 1) { cfg.rpcPort = 15888; changed = true; }
    if (!Number.isInteger(cfg.statusPort) || cfg.statusPort < 1) { cfg.statusPort = 18890; changed = true; }
    if (!Array.isArray(cfg.peers) || !cfg.peers.length) { cfg.peers = DEFAULT_PEERS.slice(); changed = true; }
    if (!Number.isInteger(cfg.prefixLength)) { cfg.prefixLength = 24; changed = true; }
    if (!cfg.phoneIpv4) { cfg.phoneIpv4 = '10.88.88.2'; changed = true; }
    if (!cfg.virtualIpv4) { cfg.virtualIpv4 = '10.88.88.1'; changed = true; }
    if (!cfg.hostname) { cfg.hostname = 'shore-pc'; changed = true; }
    if (!cfg.instanceName) { cfg.instanceName = 'shore-link'; changed = true; }
    if (!Number.isInteger(cfg.shorePort)) { cfg.shorePort = 8899; changed = true; }
    const candidates = lanCandidates();
    if (candidates.length && (!cfg.lanIp || !candidates.includes(cfg.lanIp))) { cfg.lanIp = candidates[0]!; changed = true; }
    if (cfg.lanIp && cfg.lanCidr !== `${cfg.lanIp}/32`) { cfg.lanCidr = `${cfg.lanIp}/32`; changed = true; }
    const secret = readShoreSecret(profileDir);
    if (secret && cfg.shorePath !== '/an/' + secret) { cfg.shorePath = '/an/' + secret; changed = true; }
    if (changed) {
      try { writeFileSync(configPath, JSON.stringify(cfg, null, 2), 'utf8'); } catch (error) { log('[config] save failed: ' + errorText(error)); }
    }
    return cfg;
  }

  let cfg: HostConfig | null = null;
  const currentConfig = (): HostConfig => (cfg ??= loadConfig());

  async function persistConfig(next: HostConfig): Promise<void> {
    cfg = next;
    writeFileSync(configPath, JSON.stringify(next, null, 2), 'utf8');
  }

  const coreAlive = () => !!child && child.exitCode === null;

  async function startCore(): Promise<void> {
    if (coreAlive() || starting || disposed) return;
    starting = true;
    try {
      const exe = coreExe();
      if (!existsSync(exe)) { lastError = '未找到连接核心：' + exe; return; }
      const c = currentConfig();
      if (await portOpen(c.rpcPort)) {
        attached = true;
        log(`[host] rpc ${c.rpcPort} 已被占用（可能已有旧的岸桥程序在运行），先附着到它`);
        return;
      }
      attached = false;
      log(`[host] 启动核心 ${exe} (rpc ${c.rpcPort})`);
      const started = spawn(exe, buildArgs(c), { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      child = started;
      lastError = '';
      statusCache = null;
      started.stdout?.on('data', (d: Buffer | string) => log('[core] ' + String(d).trimEnd()));
      started.stderr?.on('data', (d: Buffer | string) => log('[core:err] ' + String(d).trimEnd()));
      started.on('error', (error) => { lastError = '连接核心启动失败：' + error.message; log('[host] ' + lastError); });
      started.on('exit', (code) => { if (child === started) child = null; statusCache = null; log(`[core] exited code=${code}`); });
    } catch (error) {
      lastError = '连接核心启动失败：' + errorText(error);
      log('[host] ' + lastError);
    } finally { starting = false; }
  }

  async function stopCore(): Promise<void> {
    const current = child;
    if (!current) return;
    child = null;
    try { current.kill(); } catch { /* ignore */ }
    for (let i = 0; i < 25 && current.exitCode === null; i++) await new Promise((r) => setTimeout(r, 80));
    try { if (current.exitCode === null) current.kill('SIGKILL'); } catch { /* ignore */ }
  }

  function runCli(args: string[]): Promise<string> {
    return new Promise((done) => {
      execFile(cliExe(), args, { encoding: 'utf8', timeout: 4000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (error, stdout) => done(error ? '' : String(stdout ?? '')));
    });
  }

  async function status(force = false): Promise<PhoneLinkStatus> {
    const now = Date.now();
    if (!force && statusCache && now - statusCacheAt < 600) return statusCache;
    const available = existsSync(coreExe());
    const base: PhoneLinkStatus = { ok: true, available, core: false, connected: false, p2p: false, attached: false, status: '', time: hhmmss() };
    let result: PhoneLinkStatus;
    // 没装连接核心时不碰配置、不起端口：普通 dsh-world 用户不该因为这里有副作用。
    if (!available && !booted && !attached) {
      result = { ...base, status: '未找到连接核心（把 easytier-core 与 easytier-cli 放到 $DSH_HOME/an-shore-host/easytier/ 后重启 DSH）' };
      statusCache = result;
      statusCacheAt = now;
      return result;
    }
    const c = currentConfig();
    const rpcUp = await portOpen(c.rpcPort);
    if (!available && !attached && !rpcUp) {
      result = { ...base, status: lastError || '未找到连接核心（请把 easytier-core 放进 $DSH_HOME/an-shore-host/easytier/）' };
    } else {
      const alive = coreAlive();
      base.core = rpcUp || alive;
      base.attached = attached;
      if (!rpcUp) result = { ...base, status: alive ? '正在启动连接核心…' : (lastError || '连接核心未运行') };
      else if (!existsSync(cliExe())) result = { ...base, status: '连接核心在运行（缺少 easytier-cli，读不到手机连接状态）' };
      else {
        const out = await runCli(['-p', `127.0.0.1:${c.rpcPort}`, 'peer']);
        result = out.trim() ? { ...base, ...parsePeerStatus(out, c.phoneIpv4, c.prefixLength) } : { ...base, status: '正在连接共享节点…' };
      }
    }
    statusCache = result;
    statusCacheAt = now;
    return result;
  }

  function qrDataUrl(payload: string): string {
    if (qrCache?.payload === payload) return qrCache.url;
    const qrcode = requireFromHere('qrcode-generator') as QrFactory;
    const qr = qrcode(0, 'M');
    qr.addData(payload, 'Byte');
    qr.make();
    const url = qr.createDataURL(8, 4);
    qrCache = { payload, url };
    return url;
  }

  async function pairing(): Promise<PhoneLinkPairing> {
    if (!existsSync(coreExe())) throw new Error('还没装连接核心（把 easytier-core 与 easytier-cli 放到 $DSH_HOME/an-shore-host/easytier/ 后重启 DSH）');
    const c = currentConfig();
    const payload = buildPairingPayload(c);
    let qr: string | null = null;
    let qrError = '';
    try { qr = qrDataUrl(payload); } catch (error) { qrError = errorText(error); log('[qr] ' + qrError); }
    return {
      ok: true, payload, qr, qrError, peers: c.peers.slice(), networkName: c.networkName,
      host: c.lanIp, port: c.shorePort, phoneIp: `${c.phoneIpv4}/${c.prefixLength}`, status: await status(),
    };
  }

  async function reconnect(): Promise<PhoneLinkStatus> {
    const c = currentConfig();
    if (attached && !coreAlive() && await portOpen(c.rpcPort)) {
      throw new Error('连接核心不是由 World 启动的（可能还在运行旧的岸桥程序），请先退出它再重启 DSH');
    }
    if (!attached) {
      qrCache = null;
      await stopCore();
      for (let i = 0; i < 25 && await portOpen(c.rpcPort); i++) await new Promise((r) => setTimeout(r, 80));
    } else {
      throw new Error('连接核心不是由 World 启动的，无法重启它');
    }
    await startCore();
    return status(true);
  }

  async function regenerate(): Promise<PhoneLinkPairing> {
    if (attached && !coreAlive()) throw new Error('连接核心不是由 World 启动的（可能还在运行旧的岸桥程序），请先退出它再重启 DSH');
    await persistConfig({ ...currentConfig(), networkSecret: randomBytes(9).toString('base64url') });
    await reconnect();
    return pairing();
  }

  async function setPeers(peers: unknown): Promise<PhoneLinkPairing> {
    const clean = normalizePeers(peers);
    await persistConfig({ ...currentConfig(), peers: clean });
    await reconnect();
    return pairing();
  }

  function listenStatus(): void {
    if (statusServerStarted || disposed) return;
    statusServerStarted = true;
    const port = currentConfig().statusPort;
    const server = createServer(async (req, res) => {
      const headers: Record<string, string> = {
        'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type', 'cache-control': 'no-store',
      };
      const send = (code: number, body: unknown) => {
        res.writeHead(code, { ...headers, 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(body));
      };
      try {
        if (req.method === 'OPTIONS') { res.writeHead(204, headers); res.end(); return; }
        const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
        if (pathname === '/status' && req.method === 'GET') {
          const s = await status();
          send(200, { ok: true, status: s.status, p2p: s.p2p, connected: s.connected, core: s.core, time: s.time });
          return;
        }
        if (pathname === '/reconnect' && req.method === 'POST') { await reconnect(); send(200, { ok: true }); return; }
        send(404, { ok: false, error: 'not found' });
      } catch (error) { send(500, { ok: false, error: errorText(error) }); }
    });
    server.on('error', (error: NodeJS.ErrnoException) => {
      statusServer = null;
      log(`[status] :${port} 监听失败（${error.code ?? 'error'}）：${errorText(error)}`);
    });
    server.listen(port, '0.0.0.0', () => { statusServer = server; log(`[status] 连接体检接口已开在 0.0.0.0:${port}`); });
  }

  function onExit(): void {
    try { statusServer?.close(); } catch { /* ignore */ }
    try { child?.kill(); } catch { /* ignore */ }
  }

  function boot(): void {
    if (booted) return;
    booted = true;
    // 没有运行时就不落盘、不监听、不拉进程；普通 world 用户不装这组文件时什么都不会发生。
    if (!existsSync(coreExe())) { lastError = '未找到连接核心：' + coreExe(); return; }
    listenStatus();
    process.once('exit', onExit);
    void startCore();
  }

  async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    process.off('exit', onExit);
    try { statusServer?.close(); } catch { /* ignore */ }
    statusServer = null;
    await stopCore();
  }

  return { available: () => existsSync(coreExe()), boot, status, pairing, reconnect, regenerate, setPeers, dispose };
}

export interface PhoneLinkRoute {
  kind: 'prefix';
  path: string;
  handler(req: IncomingMessage, res: ServerResponse): Promise<void>;
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 32768) throw new Error('请求体太大');
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

/** `<worldPrefix>/phone-link/*`：status / pairing / reconnect / regenerate / peers，全部要过控制台同款来源检查。 */
export function phoneLinkRoute(worldPrefix: string, allowedHosts: readonly string[], host: PhoneLinkHost): PhoneLinkRoute {
  const prefix = worldPrefix + '/phone-link';
  return {
    kind: 'prefix', path: prefix,
    async handler(req, res) {
      if (req.headers['sec-fetch-site'] === 'cross-site' || !knownHost(req.headers.host, allowedHosts)) {
        sendJson(res, { status: 403, body: { error: 'forbidden' } });
        return;
      }
      let sub = '/';
      try { sub = new URL(req.url ?? '/', 'http://localhost').pathname.slice(prefix.length) || '/'; } catch { /* '/' */ }
      try {
        if (sub === '/status' && req.method === 'GET') { sendJson(res, { status: 200, body: await host.status() }); return; }
        if (sub === '/pairing' && req.method === 'GET') { sendJson(res, { status: 200, body: await host.pairing() }); return; }
        if (sub === '/reconnect' && req.method === 'POST') { await host.reconnect(); sendJson(res, { status: 200, body: await host.status(true) }); return; }
        if (sub === '/regenerate' && req.method === 'POST') { sendJson(res, { status: 200, body: await host.regenerate() }); return; }
        if (sub === '/peers' && req.method === 'POST') {
          const body = await readJsonBody(req) as { peers?: unknown } | null;
          sendJson(res, { status: 200, body: await host.setPeers(body?.peers) });
          return;
        }
        sendJson(res, { status: 404, body: { error: 'not found' } });
      } catch (error) {
        sendJson(res, { status: 500, body: { ok: false, error: errorText(error) } });
      }
    },
  };
}
