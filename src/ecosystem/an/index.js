/**
 * dsh-an-shore · 岸
 *
 * 给 dsh-world 的鲸鲸开一个手机直连的极简聊天口。关键点：**端口开在 DSH 自己的进程里**，
 * 随 DSH 启停，不需要另起任何程序（没有 .bat、没有第二个 node 进程）。
 *
 * 两头都走 dsh-world 已经给出的口子，一行它的源码都不改：
 *   递话：读 worlds/<世界>/bridge.json 的 origin + sayPath + token，
 *        POST 过去（头 x-dsh-world-token），拿到 words.id。
 *   拿回话：监听 ctx.on('session/event')，用 words.id 认出「这句是我递进去的」，
 *        再从 assistant/message 里取她这一轮真正说出口的话，turn/end 收口。
 *        （判定规则照抄 dsh-world 自己的出站逻辑，见 lib/ecosystem/bridge/bridge.js）
 *
 * 手机地址形如 http://<局域网 IP>:8899/an/<secret>，App 会在后面拼 /chat。
 */
import http from 'node:http'
import { createHash } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { gzipSync } from 'node:zlib'
import { readFileSync, existsSync, writeFileSync, statSync, mkdirSync, readdirSync, openSync, closeSync, unlinkSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import { createWorldProbe, validWorldId } from './web/world.js'

/**
 * 岸现在由 dsh-world 的 createAnModule 按控制台开关拉起，不再是一个独立 Cordis 插件：
 * 配置 schema 挪进了 dsh-world 的 Config，这里只留核心逻辑和一个显式 start/stop 的工厂。
 * 聊天、多世界隔离、表情/照片、pet、小屋代理这些原样保留，改的只是生命周期那几处。
 */
const pluginRequire = createRequire(import.meta.url)

/** 缩略图要 sharp；宿主没装就退回原图（相册会慢，但不至于不能用）。 */
let sharp
try {
  sharp = pluginRequire('sharp')
} catch {
  sharp = undefined
}

const DEFAULTS = {
  worldId: 'default',
  worldIds: [],
  host: '0.0.0.0',
  port: 8899,
  secret: '',
  busyAfterSec: 180,
  replyTimeoutSec: 600,
  pageTitle: '岸',
  tunnel: 'cloudflare',
  cloudflaredPath: '',
}

const RESULT_KEEP_MS = 30 * 60_000

/**
 * 岸的核心工厂。deps：
 *   ctx      —— 只用来 ctx.on('session/event')，start 时挂、stop 时撤；
 *   config   —— 端口/口令/世界等，由 createAnModule 把配置默认值和控制台改过的合并后给出；
 *   log      —— 宿主日志；不给就退回 console；
 *   dshHome  —— 数据根，跟宿主用同一个，免得手机读到的世界和插件写的不是同一处。
 * 返回 { start, stop, status }：start 起 http 服务并挂事件监听，stop 关服务、撤监听、停隧道。
 */
export function createAnShore(deps) {
  const { ctx, config = {}, dshHome } = deps
  const opts = { ...DEFAULTS, ...(config ?? {}) }
  if (!validWorldId(opts.worldId)) throw new Error(`worldId 非法：${JSON.stringify(opts.worldId)}`)
  const log = deps.log ?? { info: console.info, warn: console.warn, error: console.error }

  const world = createWorldProbe(dshHome)
  /**
   * 多世界：请求里用 ?w=<worldId> 指定，没给就用配置里的默认那个。
   * 用 AsyncLocalStorage 存，省得把 worldId 顺着二十来个函数签名一路传下去。
   */
  const worldCtx = new AsyncLocalStorage()
  function worldId() {
    const picked = worldCtx.getStore()
    return typeof picked === 'string' && picked ? picked : opts.worldId
  }
  const pluginDir = dirname(fileURLToPath(import.meta.url))
  /**
   * 页面每次按 mtime 重读：改 web/page.html 不用重启 DSH，也不用等插件重新加载。
   */
  let pageCache = { at: -1, text: '' }
  function pageText() {
    const file = join(pluginDir, 'web', 'page.html')
    try {
      const mtime = statSync(file).mtimeMs
      if (mtime !== pageCache.at) pageCache = { at: mtime, text: readFileSync(file, 'utf8') }
      return pageCache.text
    } catch {
      return '<!doctype html><meta charset="utf-8"><body style="background:#0b1018;color:#d6e2ef;font:15px sans-serif;padding:24px">页面文件读不出来：web/page.html</body>'
    }
  }
  /**
   * 小屋低画质补丁（注入到 room-lite 页面 head 里的那段脚本）。
   * 同样按 mtime 重读：改 web/room-lite.js 不用重启 DSH，手机上重开一次小屋就是新的。
   */
  let liteCache = { at: -1, text: '' }
  function liteScript() {
    const file = join(pluginDir, 'web', 'room-lite.js')
    try {
      const mtime = statSync(file).mtimeMs
      if (mtime !== liteCache.at) liteCache = { at: mtime, text: readFileSync(file, 'utf8') }
      return liteCache.text
    } catch {
      return '/* web/room-lite.js 读不出来，本次按原画质跑 */'
    }
  }
  const base = opts.secret ? `/an/${opts.secret}` : '/an'
  const busyAfterMs = Math.max(1, opts.busyAfterSec) * 1000
  const replyTimeoutMs = Math.max(5, opts.replyTimeoutSec) * 1000

  /** 待取的回答：手机不能一直挂着一条连接，所以贴上去只回编号，结果另取。 */
  const jobs = new Map()
  /**
   * 每个世界一条独立车道：自己一个队列、一个「在等回复」的 job。
   * 在 A 世界发的消息不会因为切到 B 就串线。
   */
  const lanes = new Map()
  function laneOf(wid = worldId()) {
    let lane = lanes.get(wid)
    if (!lane) {
      lane = { queue: [], inflight: undefined, seq: 0 }
      lanes.set(wid, lane)
    }
    return lane
  }

  /** 配置里所有世界的 id（默认世界永远在里面）。 */
  function configuredWorlds() {
    const extra = Array.isArray(opts.worldIds) ? opts.worldIds : []
    return Array.from(new Set([opts.worldId, ...extra])).filter((id) => validWorldId(id))
  }

  /**
   * 反查一个会话属于哪个世界。
   * session/event 是全局的，没有请求上下文，只能拿 session.id 去比各世界的家会话。
   * 比不到就返回 undefined —— 那多半不是她的会话，别乱认领。
   *
   * 这个函数每个 session 事件都会跑一次，所以命中过的缓存起来（只缓存命中：
   * 没命中的可能是刚建的新会话，下次也许就命中了）。
   */
  const sessionWorldCache = new Map()
  function worldOfSession(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return undefined
    const hit = sessionWorldCache.get(sessionId)
    if (hit) return hit
    for (const id of configuredWorlds()) {
      if (world.homeSessionId(id) === sessionId) {
        sessionWorldCache.set(sessionId, id)
        return id
      }
    }
    return undefined
  }
  /** 她主动找你、或者没有对应问题的回话，进这里等页面来取。 */
  /** 她主动找你说的话，按世界分开：切到另一条鱼时不能看到这条鱼的话。 */
  const inboxes = new Map()
  function inboxOf(wid = worldId()) {
    let box = inboxes.get(wid)
    if (!box) {
      box = { items: [], seq: 0 }
      inboxes.set(wid, box)
    }
    return box
  }

  /**
   * 能从手机上改的设置：静态配置是默认值，改了之后落一份到
   * $DSH_HOME/an-shore-settings.json，下次启动以文件为准。
   */
  const SETTINGS_FILE = join(world.dshHome, 'an-shore-settings.json')
  const settings = { tunnel: opts.tunnel, pageTitle: opts.pageTitle, background: '', listen: false }
  try {
    const saved = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8'))
    if (saved?.tunnel === '' || saved?.tunnel === 'cloudflare') settings.tunnel = saved.tunnel
    if (typeof saved?.pageTitle === 'string' && saved.pageTitle.trim()) settings.pageTitle = saved.pageTitle.trim()
    if (typeof saved?.background === 'string') settings.background = saved.background
    // 她在别处（QQ、生活线唤醒）真正说出口的话，要不要也推到手机上
    if (typeof saved?.listen === 'boolean') settings.listen = saved.listen
  } catch {
    /* 没有或者坏了就用配置里的默认值 */
  }

  function saveSettings() {
    try {
      writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2) + '\n', 'utf8')
      return true
    } catch (error) {
      log.warn(`[dsh-an-shore] 设置没存下来：${error?.message ?? error}`)
      return false
    }
  }

  /**
   * 聊天历史不用自己另存——dsh-world 的 `worlds/<id>/conversations/` 就是全量，
   * 而且连 QQ 那边的一起记着。这里只留一个按天取键的小工具。
   */
  function dayKey(at) {
    const d = new Date(at)
    const two = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
  }

  /**
   * 通知队列：她每次说出口的话都塞一条进来，给手机的常驻服务轮询。
   * 走纯文本不给 JSON，是为了让安卓那边的 Service 不用带 JSON 解析。
   */
  const notifyQueue = []
  let notifySeq = 0

  function pushNotify(wid, text) {
    const said = String(text ?? '').trim()
    if (!said) return
    // 多条鱼时，通知里得说清是谁说的；只有一条鱼也这么显示，不刺眼
    const name = world.bridge(wid)?.name ?? wid
    const line = `${name}｜${said.replace(/[\r\n]+/g, ' ').slice(0, 180)}`
    notifyQueue.push({ seq: ++notifySeq, world: wid, text: line, at: Date.now() })
    if (notifyQueue.length > 50) notifyQueue.splice(0, notifyQueue.length - 50)
  }

  function settle(job, patch) {
    Object.assign(job, patch, { at: Date.now() })
    if (job.timer) clearTimeout(job.timer)
    if (job.busyTimer) clearTimeout(job.busyTimer)
    const lane = laneOf(job.world)
    if (lane.inflight === job) lane.inflight = undefined
    if (patch?.status === 'done' && patch.reply) pushNotify(job.world ?? worldId(), patch.reply)
    pump(job.world)
  }

  /** 递一句进她的家。返回 dsh-world 给的 words.id。 */
  async function hand(text, wid = worldId()) {
    const door = world.bridge(wid)
    if (!door) throw new Error('找不到 bridge.json：她的世界生活线没开，或 dsh-world 没开 bridge')
    const res = await fetch(new URL(door.sayPath, door.origin), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dsh-world-token': door.token },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(20_000),
    })
    if (res.status === 403) throw new Error('递话口不认令牌（她那边刚重启过？等几秒再发）')
    if (res.status === 503) throw new Error('她的家没开：世界生活线没启动')
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`)
    if (!body?.id) throw new Error('递话口没给编号')
    return String(body.id)
  }

  async function pump(wid = worldId()) {
    const lane = laneOf(wid)
    if (lane.inflight || !lane.queue.length) return
    const job = lane.queue.shift()
    lane.inflight = job
    job.status = 'sent'
    job.sentAt = Date.now()
    try {
      job.wordsId = await hand(job.text, wid)
      job.timer = setTimeout(() => {
        if (lane.inflight === job && job.status === 'sent') {
          settle(job, { status: 'error', error: `等了 ${Math.round(replyTimeoutMs / 60000)} 分钟没等到回话` })
        }
      }, replyTimeoutMs)
      job.busyTimer = setTimeout(() => {
        if (lane.inflight === job && job.status === 'sent') job.busy = true
      }, busyAfterMs)
    } catch (error) {
      settle(job, { status: 'error', error: error?.message ?? String(error) })
    }
  }

  function enqueue(text) {
    const wid = worldId()
    const lane = laneOf(wid)
    // id 带上世界前缀：两个世界的 seq 各自从 1 开始，不加会撞
    const id = `${wid}-${++lane.seq}-${Date.now().toString(36)}`
    const job = { id, text, status: 'queued', at: Date.now(), busy: false, world: wid }
    jobs.set(id, job)
    lane.queue.push(job)
    void pump(wid)
    return job
  }

  /** 她这一轮真正说出口的话：带 tool-call 的 assistant/message 只是旁白，丢掉。 */
  function speechOf(message) {
    const content = Array.isArray(message?.content) ? message.content : []
    if (!content.length) return undefined
    if (content.some((block) => block?.type === 'tool-call')) return undefined
    const text = content
      .flatMap((block) => (block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []))
      .join('\n')
      .trim()
    return text || undefined
  }

  function jobOfSession(sessionId) {
    for (const lane of lanes.values()) {
      const job = lane.inflight
      if (job && job.status === 'sent' && job.admitted && job.sessionId === sessionId) return job
    }
    return undefined
  }

  /** 她主动说的一句，排队等页面来取；只留最近 50 条，免得越攒越多。 */
  function pushInbox(kind, text, wid = worldId()) {
    const box = inboxOf(wid)
    box.items.push({ seq: ++box.seq, kind, text, at: Date.now() })
    if (box.items.length > 50) box.items.splice(0, box.items.length - 50)
  }

  /** 没在等我回话时，她在别处说的那一段先按会话攒着，等 turn 结束再入队。 */
  const heardElsewhere = new Map()

  function onSessionEvent(session, event) {
    if (!event || typeof event.type !== 'string') return
    const sid = session?.id
    // 事件是全局来的，先认出它属于哪个世界；认不出就当默认世界
    const wid = worldOfSession(sid) ?? opts.worldId

    // 1) 认出「这条是我递进去的」：任何世界的 user/message 都试着认领。
    //    必须放在最前——认领之后 jobOfSession 才认得这个会话。
    if (event.type === 'user/message') {
      for (const lane of lanes.values()) {
        const job = lane.inflight
        if (job && job.wordsId && job.wordsId === event.data?.id) {
          job.admitted = true
          job.sessionId = sid
        }
      }
      return
    }

    // 2) 这个会话是不是「正在等回复」的那条？是 → 当作回复。
    //    按会话判断，不能用全局 anyInflight：否则 A 在等回复时，B 主动说的话会被当成
    //    「不是回复」又找不到 job 而丢掉。
    const job = jobOfSession(sid)
    if (job) {
      if (event.type === 'assistant/message') {
        // 同一回合多次 assistant/message：最后一条才是她这一轮的话
        job.finalText = speechOf(event.data?.message)
        return
      }
      if (event.type === 'turn/end') {
        const text = job.finalText
        job.finalText = undefined
        if (event.data?.reason?.kind !== 'completed') return
        if (!text) return
        settle(job, { status: 'done', reply: text })
      }
      return
    }

    // 3) 不是等回复的会话 → 她自己在别处说的（QQ、生活线唤醒、想起什么）。
    //    默认不推，免得她在家自言自语也刷到手机上；要在设置里打开「她主动说的」。
    //    按世界进各自的 inbox，A 的话不会跑到 B 那儿。
    if (!settings.listen) return
    const key = sid ?? ''
    if (event.type === 'assistant/message') {
      const said = speechOf(event.data?.message)
      if (said) heardElsewhere.set(key, said)
      return
    }
    if (event.type === 'turn/end') {
      const said = heardElsewhere.get(key)
      heardElsewhere.delete(key)
      if (said && event.data?.reason?.kind === 'completed') pushInbox('say', said, wid)
    }
  }

  // ---- HTTP ----
  function send(res, status, body, type = 'application/json; charset=utf-8') {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
    res.end(typeof body === 'string' ? body : JSON.stringify(body))
  }

  function readBody(req, limit = 64 * 1024) {
    return new Promise((resolve, reject) => {
      let raw = ''
      let tooBig = false
      req.on('data', (chunk) => {
        if (tooBig) return
        raw += chunk
        if (raw.length > limit) tooBig = true
      })
      req.on('end', () => {
        if (tooBig) reject(Object.assign(new Error('太大了'), { tooBig: true }))
        else resolve(raw)
      })
      req.on('error', reject)
    })
  }

  /** 二进制版：背景图要原样收下，不能当字符串拼。 */
  function readBinary(req, limit) {
    return new Promise((resolve, reject) => {
      const chunks = []
      let size = 0
      req.on('data', (chunk) => {
        size += chunk.length
        if (size > limit) {
          reject(Object.assign(new Error('太大了'), { tooBig: true }))
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => resolve(Buffer.concat(chunks)))
      req.on('error', reject)
    })
  }

  /** 只看文件头，别信 content-type。 */
  function sniffImage(buf) {
    if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { ext: 'png', type: 'image/png' }
    if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', type: 'image/jpeg' }
    if (buf.length > 6 && buf.slice(0, 4).toString('latin1') === 'GIF8') return { ext: 'gif', type: 'image/gif' }
    if (buf.length > 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return { ext: 'webp', type: 'image/webp' }
    return undefined
  }

  function lanUrls() {
    const urls = []
    for (const list of Object.values(networkInterfaces())) {
      for (const one of list ?? []) {
        if (one.family === 'IPv4' && !one.internal) urls.push(`http://${one.address}:${opts.port}${base}`)
      }
    }
    return urls
  }

  /**
   * 自检：把「靠外部提供的东西」逐个摸一遍。
   * 出问题时最怕静默降级——页面上只是显示空白，看不出是「真的没有」还是「路径错了」。
   * 这里替人先看一眼。
   */
  function probeAdb() {
    const exe = 'D:\\platform-tools\\adb.exe'
    if (!existsSync(exe)) return { ok: true, note: '没装 adb（不用手机控制就正常）' }
    const tmp = join(world.dshHome, '_adb-check.txt')
    try {
      const fd = openSync(tmp, 'w')
      try {
        spawnSync(exe, ['devices'], { stdio: ['ignore', fd, 'ignore'], timeout: 6000 })
      } finally {
        closeSync(fd)
      }
      const text = readFileSync(tmp, 'utf8')
      unlinkSync(tmp)
      const ready = /\tdevice(\s|$)/m.test(text)
      return ready
        ? { ok: true, note: '手机连着' }
        : { ok: false, note: '没连上（手机重启过？要插一次线跑 phone.mjs up）' }
    } catch (error) {
      try { unlinkSync(tmp) } catch { /* 已经不在了 */ }
      return { ok: false, note: `检查失败：${error?.message ?? error}` }
    }
  }

  /** 小屋的低画质是靠替换 stage.js 里那几行实现的，dsh-world 一升级就可能对不上。 */
  async function probeRoomPatch(door) {
    if (!door) return { ok: false, note: '没有 bridge.json，查不了' }
    const prefix = door.sayPath.replace(/\/bridge\/say$/, '') || `/dsh-world/worlds/${worldId()}`
    try {
      const r = await fetch(`${door.origin}${prefix}/room/js/stage.js`, { signal: AbortSignal.timeout(6000) })
      if (!r.ok) return { ok: false, note: `取不到 stage.js（HTTP ${r.status}）` }
      const text = await r.text()
      const missing = []
      if (!text.includes('renderer.shadowMap.enabled = true;')) missing.push('shadowMap 开关')
      if (!text.includes('key.shadow.mapSize.set(4096, 4096);')) missing.push('主光阴影尺寸')
      if (!text.includes('beam.shadow.mapSize.set(2048, 2048);')) missing.push('射灯阴影尺寸')
      if (!text.includes('samples: 4')) missing.push('MSAA')
      return missing.length
        ? { ok: false, note: `这几处找不到，低画质补丁失效了：${missing.join('、')}（dsh-world 可能升过级）` }
        : { ok: true, note: '四处替换点都在' }
    } catch (error) {
      return { ok: false, note: `检查失败：${error?.message ?? error}` }
    }
  }

  async function selfCheck() {
    const out = []
    const room = join(world.dshHome, 'worlds', worldId(), 'room')
    const door = world.bridge(worldId())
    const push = (name, ok, note) => out.push({ name, ok, note })

    push('世界的桥', Boolean(door), door ? door.origin : '找不到 bridge.json —— 她的生活线没开')

    try {
      const names = readdirSync(convDir()).filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort()
      push('对话记录', names.length > 0, names.length
        ? `${names.length} 天，最新 ${names[names.length - 1].slice(0, 10)}`
        : '目录是空的')
    } catch {
      push('对话记录', false, `读不到 ${convDir()}`)
    }

    try {
      const list = scanMemes()
      push('表情库', list.items.length > 0, list.items.length
        ? `${list.items.length} 张 / ${list.tags.length} 个情绪`
        : 'meme-packs 里没有图')
    } catch (error) {
      push('表情库', false, error?.message ?? '读不到')
    }

    for (const [label, file] of [['作息', '作息.md'], ['我是谁', '我是谁.md']]) {
      const ok = existsSync(join(room, file))
      push(`她的${label}`, ok, ok ? '在' : `缺 room/${file}`)
    }

    const roomPatch = await probeRoomPatch(door)
    push('小屋低画质补丁', roomPatch.ok, roomPatch.note)

    const adb = probeAdb()
    push('手机控制', adb.ok, adb.note)

    return out
  }

  async function diag() {
    const door = world.bridge(worldId())
    return {
      now: new Date().toISOString(),
      world: worldId(),
      home: world.homeSessionId(worldId()) ?? null,
      listen: `${opts.host}:${opts.port}${base}`,
      urls: lanUrls(),
      door: door ? { file: door.file, origin: door.origin, sayPath: door.sayPath, name: door.name, token: `…${door.token.slice(-6)}` } : null,
      inflight: (() => {
        const job = laneOf().inflight
        return job ? { id: job.id, status: job.status, busy: job.busy, admitted: Boolean(job.admitted), waitedMs: Date.now() - (job.sentAt ?? job.at) } : null
      })(),
      queued: laneOf().queue.length,
      lanes: [...lanes.entries()].map(([wid, lane]) => ({ world: wid, queued: lane.queue.length, busy: Boolean(lane.inflight && lane.inflight.status === 'sent') })),
      inbox: inboxOf().items.length,
      inboxes: [...inboxes.entries()].map(([wid, box]) => ({ world: wid, pending: box.items.length })),
      tunnel: {
        mode: settings.tunnel || 'off',
        on: tunnel.on,
        publicUrl: tunnel.url ? `${tunnel.url}${base}` : null,
        since: tunnel.since,
        restarts: tunnel.restarts,
        lastError: tunnel.lastError,
        exe: tunnel.exe,
      },
      settings: { ...settings },
      checks: await selfCheck(),
    }
  }

  /**
   * 反向代理 dsh-world 的页面与接口。
   * 她的 web 服务只绑 127.0.0.1，手机够不着；插件在同一个进程里，所以由它转一手。
   * 顺带把 CSP 头摘掉，小屋页面才能被手机页面用 iframe 框住。
   */
  async function proxyWorld(req, res, rest, search = '') {
    const door = world.bridge(worldId())
    if (!door) return send(res, 503, { error: '找不到 bridge.json：她的世界生活线没开' })
    const worldPrefix = door.sayPath.replace(/\/bridge\/say$/, '') || `/dsh-world/worlds/${worldId()}`
    // 低画质版本：手机上直接跑原画质会卡，这里注入一点改动，路径仍映射到 /room/
    const lite = rest.startsWith('/room-lite/')
    const upstreamRest = lite ? rest.replace('/room-lite/', '/room/') : rest
    let target
    try {
      target = new URL(worldPrefix + upstreamRest + search, door.origin)
    } catch {
      return send(res, 400, { error: '路径不对' })
    }
    const headers = {}
    for (const key of ['content-type', 'accept', 'range', 'x-dsh-world']) {
      const value = req.headers[key]
      if (typeof value === 'string') headers[key] = value
    }
    let body
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      try {
        body = await readBody(req, 2 * 1024 * 1024)
      } catch (error) {
        return send(res, error?.tooBig ? 413 : 400, { error: 'body 太大或读不出来' })
      }
    }
    let upstream
    try {
      upstream = await fetch(target, { method: req.method, headers, body, signal: AbortSignal.timeout(30_000) })
    } catch (error) {
      return send(res, 502, { error: `转不出去：${error?.message ?? error}` })
    }
    // 静态资源（脚本、她的立绘和视频）给一小段缓存：手机上每次重开小屋不用把 three.js
    // 那 678 KB 再下一遍。页面本身和接口仍然不缓存，改完刷新就能看见。
    const staticAsset = /\/(vendor|js|her|assets)\//.test(upstreamRest)
    const out = {
      'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
      'cache-control': staticAsset ? 'public, max-age=300' : 'no-store',
      'x-content-type-options': 'nosniff',
    }
    for (const key of ['content-range', 'accept-ranges', 'content-length']) {
      const value = upstream.headers.get(key)
      if (value) out[key] = value
    }
    const location = upstream.headers.get('location')
    if (location) out.location = location.split(door.origin + worldPrefix).join(`${base}/w`)
    let buf = Buffer.from(await upstream.arrayBuffer())
    if (lite) {
      const type = String(out['content-type'] || '')
      if (type.includes('text/html')) {
        // 补丁脚本放 web/room-lite.js，按 mtime 热读：改它不用重启 DSH。
        const cap = `<script>\n${liteScript()}\n</script>`
        buf = Buffer.from(buf.toString('utf8').replace('</head>', cap + '</head>'), 'utf8')
        delete out['content-length']
      } else if (upstreamRest.endsWith('/js/stage.js')) {
        // 手机上最贵的三样：4096² 的阴影贴图、两盏投影灯、MSAA 4x 的离屏缓冲。
        // 逐条降下来；哪一句将来改了写法没命中，也只是没降，不影响能看。
        let text = buf.toString('utf8')
        text = text.replace('renderer.shadowMap.enabled = true;', 'renderer.shadowMap.enabled = false;')
        text = text.replace('key.shadow.mapSize.set(4096, 4096);', 'key.shadow.mapSize.set(1024, 1024);')
        text = text.replace('beam.shadow.mapSize.set(2048, 2048);', 'beam.shadow.mapSize.set(1024, 1024);')
        text = text.replace('samples: 4', 'samples: 0')
        buf = Buffer.from(text, 'utf8')
        delete out['content-length']
      }
    }
    // 手机上走 Tailscale/公网时压一下：three.js 那 678 KB 能压到 ~170 KB，
    // 小屋页上那几段 JSON 也一样。视频和图片本来压不动，跳过。
    const contentType = String(out['content-type'] || '')
    const compressible = /^(text\/|application\/(javascript|json|xml)|image\/svg)/.test(contentType)
    if (compressible && buf.length > 800 && !out['content-range']
      && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
      buf = gzipSync(buf)
      out['content-encoding'] = 'gzip'
      out['content-length'] = String(buf.length)
      out.vary = 'accept-encoding'
    }
    res.writeHead(upstream.status, out)
    res.end(buf)
  }

  // ---- 表情包 ----
  // 直接读 $DSH_HOME/meme-packs/<库>/memes/<情绪>/<图>，跟 dsh-meme 用同一份图库：
  // 不复制、不接管，用户往目录里丢张新图，这边 10 秒内就能看见。
  const MEME_EXT = /\.(gif|png|jpe?g|webp)$/i
  const MEME_TYPE = { gif: 'image/gif', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }
// 她房间里唱出来的歌（`听歌\` 底下）也在 worlds 白名单里，只是以前被扩展名挡掉。这里补上音频。
const AUDIO_TYPE = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', oga: 'audio/ogg', flac: 'audio/flac' }
  let memeCache = { at: 0, items: [], tags: [] }

  function scanMemes() {
    const now = Date.now()
    if (now - memeCache.at < 10_000) return memeCache
    const root = join(world.dshHome, 'meme-packs')
    const items = []
    const counts = new Map()
    let packs = []
    try {
      packs = readdirSync(root, { withFileTypes: true }).filter((one) => one.isDirectory()).map((one) => one.name)
    } catch {
      packs = []
    }
    for (const pack of packs) {
      const dir = join(root, pack, 'memes')
      let tags = []
      try {
        tags = readdirSync(dir, { withFileTypes: true }).filter((one) => one.isDirectory()).map((one) => one.name)
      } catch {
        continue
      }
      for (const tag of tags) {
        let files = []
        try {
          files = readdirSync(join(dir, tag))
        } catch {
          continue
        }
        for (const name of files) {
          if (!MEME_EXT.test(name)) continue
          items.push({ id: `${pack}/${tag}/${name}`, pack, tag, name })
          counts.set(tag, (counts.get(tag) ?? 0) + 1)
        }
      }
    }
    memeCache = {
      at: now,
      items,
      tags: [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count })),
    }
    return memeCache
  }

  /** 表情 id 是 `<库>/<情绪>/<文件名>`：三段都不许带路径分隔符，第三段必须是图片扩展名。 */
  function memeFile(id) {
    const hit = /^([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,64})\/([^/\\]{1,160})$/.exec(id)
    if (!hit || !MEME_EXT.test(hit[3])) return undefined
    return { file: join(world.dshHome, 'meme-packs', hit[1], 'memes', hit[2], hit[3]), ext: (hit[3].split('.').pop() ?? '').toLowerCase() }
  }

  /**
   * 页面发出来的两种标记，翻成她能直接看懂的话（带绝对路径，她会自己打开）：
   *   [[表情:库/情绪/文件]]  → 表情库里的那张
   *   [[img:绝对路径]]       → 手机发上来的照片
   */
  function memeToSpeech(text) {
    const face = /^\s*\[\[表情:([^\]]{1,200})\]\]\s*$/.exec(text)
    if (face) {
      const found = memeFile(face[1])
      if (!found) return text
      return `[表情] 我发了个表情，文件在 ${found.file}，你打开看看。`
    }
    const img = /^\s*\[\[img:([^\]]{1,400})\]\]\s*$/.exec(text)
    if (img) {
      return `[图片] 我发了张照片，文件在 ${img[1].trim()}，你打开看看。`
    }
    return text
  }

  /**
   * 她的习惯：作息表、「三条不挪的」、从自述里抽出来的每天小动作，
   * 外加「她这会儿是高峰还是空闲」——这些全来自她自己写的那两个文件。
   */
  /**
   * 她世界自己的对话记录：`worlds/<id>/conversations/YYYY-MM-DD.jsonl`，
   * 一天一个文件，QQ 的和家会话的都在里面（带 channel 的就是从 QQ 来的）。
   * 手机上的「聊天记录」直接读这份，从世界建立那天起就不会缺。
   */
  // 注意：这里必须是函数。写成 const 就只在启动时算一次，切世界后会一直读默认世界的目录。
  function convDir() {
    return join(world.dshHome, 'worlds', worldId(), 'conversations')
  }

  /** 读一天，转成页面要的形状。scope='shore' 时把 QQ 的滤掉。 */
  function readConvDay(text, scope) {
    const out = []
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let one
      try { one = JSON.parse(line) } catch { continue }
      const qq = Boolean(one.channel)
      if (scope === 'shore' && qq) continue
      const said = String(one.content ?? '').trim()
      if (!said) continue
      out.push({
        at: Date.parse(one.occurredAt) || 0,
        who: one.role === 'user' ? 'me' : 'her',
        text: said,
        qq,
        from: one.speakerName || '',
      })
    }
    return out
  }

  /**
   * 日期索引：每天多少条、第一句是什么。
   * 缓存靠 conversations 目录的 mtime 判断——刚发的消息会落盘，
   * 目录一变就重算，不用等超时（以前固定 20 秒，发完立刻翻记录会看不到）。
   */
  let convCache = { key: '', days: undefined }

  /** 目录里最新那个文件的 mtime，用作缓存键 */
  function convStamp() {
    let newest = 0
    try {
      for (const name of readdirSync(convDir())) {
        if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)) continue
        const at = statSync(join(convDir(), name)).mtimeMs
        if (at > newest) newest = at
      }
    } catch {
      return 'none'
    }
    return String(newest)
  }

  function convDays(scope) {
    // 键里必须带 worldId：两条鱼的目录 mtime 可能撞，撞了就会把 A 的索引发给 B
    const key = `${worldId()}:${scope}:${convStamp()}`
    if (convCache.days && convCache.key === key) return convCache.days
    const days = []
    let names = []
    try {
      names = readdirSync(convDir()).filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
    } catch {
      names = []
    }
    for (const name of names) {
      const day = name.slice(0, 10)
      let items = []
      try { items = readConvDay(readFileSync(join(convDir(), name), 'utf8'), scope) } catch { continue }
      if (!items.length) continue
      const first = items.find((one) => one.who === 'me') || items[0]
      const flat = String(first.text).replace(/\s+/g, ' ')
      // 图片/表情那条进去的是「[图片] 我发了张照片，文件在…」，列表里只留个标签
      const preview = flat.startsWith('[图片]') ? '[图片]' : flat.startsWith('[表情]') ? '[表情]' : flat.slice(0, 28)
      days.push({
        day,
        count: items.length,
        mine: items.filter((one) => one.who === 'me').length,
        preview,
      })
    }
    days.sort((a, b) => (a.day < b.day ? 1 : -1))
    convCache = { key, days }
    return days
  }

  function habitsOf() {
    const room = join(world.dshHome, 'worlds', worldId(), 'room')
    const read = (name) => {
      try { return readFileSync(join(room, name), 'utf8') } catch { return '' }
    }
    const scheduleText = read('作息.md')
    const selfText = read('我是谁.md')

    const day = []
    const rules = []
    let section = ''
    for (const raw of scheduleText.split(/\r?\n/)) {
      const line = raw.trim()
      const head = /^##\s+(.+)$/.exec(line)
      if (head) { section = head[1]; continue }
      const item = /^[-*]\s+(.+)$/.exec(line)
      const num = /^\d+\.\s+(.+)$/.exec(line)
      if (section.includes('我的一天') && item) day.push(item[1].replace(/\*\*/g, ''))
      else if (section.includes('不挪') && num) rules.push(num[1].replace(/\*\*/g, ''))
    }

    // 从自述里挑「每天/每晚/每次…」这类重复性的句子：她的固定小动作就在这儿
    const habits = []
    for (const piece of selfText.split(/[。！；\n]/)) {
      const one = piece.replace(/\*/g, '').trim()
      if (one.length < 8 || one.length > 70) continue
      if (!/每天|每晚|每次|醒后|睡前|三到四次|一天一次/.test(one)) continue
      if (habits.some((had) => had === one)) continue
      habits.push(one)
    }

    const now = new Date()
    const weekend = now.getDay() === 0 || now.getDay() === 6
    const hour = now.getHours() + now.getMinutes() / 60
    const peak = !weekend && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18))
    return {
      now: now.toISOString(),
      weekend,
      phase: peak
        ? { kind: 'peak', label: '高峰', note: '她静着不动手：不读书、不画图、不翻网页。你找她，她照回。' }
        : { kind: 'idle', label: weekend ? '周末 · 全天空闲' : '空闲', note: '她可以读书、画图、自己找事做。' },
      day,
      rules,
      habits: habits.slice(0, 8),
    }
  }

  /**
   * 她回话里可以写 [[img:绝对路径]]；这里把图端出来，但只放行她自己的几个目录。
   * 加 w 参数可以要一张缩图：聊天记录里几十张原图一起解码会卡，气泡里用 480 宽的缩图，
   * 点开看大图再要原图。缩图落盘缓存，同一张只算一次。
   */
  function serveLocalImage(res, raw, width = 0) {
    if (!raw) return send(res, 400, { error: '没给路径' })
    let abs
    try { abs = resolve(raw) } catch { return send(res, 400, { error: '路径不对' }) }
    const allowed = [
      join(world.dshHome, 'worlds'),
      join(world.dshHome, 'meme-packs'),
      join(world.dshHome, 'an-shore-photos'),
    ]
    const ok = allowed.some((root) => abs === root || abs.startsWith(root.endsWith(sep) ? root : root + sep))
    if (!ok) return send(res, 403, { error: '这个路径不在允许的范围里' })
    if (!/\.(gif|png|jpe?g|webp|mp3|wav|m4a|ogg|oga|flac)$/i.test(abs)) return send(res, 400, { error: '只放行图片和音频' })

    // —— 要缩图 ——
    if (width > 0 && sharp) {
      const w = Math.min(960, Math.max(80, Math.round(width)))
      // 用路径本身当缓存 key（去掉分隔符），避免同名文件撞车
      const stamp = createHash('sha1').update(abs).digest('hex').slice(0, 16)
      const dir = join(world.dshHome, 'an-shore-thumbs')
      const file = join(dir, `${stamp}-${w}.jpg`)
      try {
        if (existsSync(file)) {
          const data = readFileSync(file)
          res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': data.byteLength, 'cache-control': 'public, max-age=86400' })
          return res.end(data)
        }
        mkdirSync(dir, { recursive: true })
        void sharp(abs)
          .rotate()
          .resize({ width: w, withoutEnlargement: true })
          .jpeg({ quality: 78 })
          .toFile(file)
          .then(() => {
            const data = readFileSync(file)
            res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': data.byteLength, 'cache-control': 'public, max-age=86400' })
            res.end(data)
          })
          .catch(() => send(res, 500, { error: '缩图失败' }))
        return
      } catch {
        // 缩图挂了就退回原图
      }
    }

    try {
      const data = readFileSync(abs)
      const ext = (abs.split('.').pop() ?? '').toLowerCase()
      res.writeHead(200, {
        'content-type': MEME_TYPE[ext] ?? AUDIO_TYPE[ext] ?? 'application/octet-stream',
        'cache-control': 'public, max-age=600',
        'content-length': data.byteLength,
      })
      return res.end(data)
    } catch {
      return send(res, 404, { error: '这张图不在了' })
    }
  }

  /**
   * 最小一套 markdown：粗体、# 标题、行内代码、列表、[[页间链接]]。
   * 页面那边有一份等价的 DOM 版（renderRich），改规则记得两边一起改。
   */
  function mdToHtml(text) {
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const inline = (s) => esc(s)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\[\[(?!表情:|img:)([^\]]+)\]\]/g, '<a class="know-link">$1</a>')

    const out = []
    let list = null
    let fence = false
    let fenceBuf = []
    const closeList = () => { if (list) { out.push(`</${list}>`); list = null } }
    const closeFence = () => {
      if (!fence) return
      // 代码块里只做转义，不再过 inline——不然 < 会被转义两遍
      out.push(`<pre class="md-code"><code>${esc(fenceBuf.join('\n').replace(/^\n+|\n+$/g, ''))}</code></pre>`)
      fence = false
      fenceBuf = []
    }

    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.replace(/\s+$/, '')

      // 三反引号代码块：里面的行原样，不当标题、不当列表
      if (/^\s*```/.test(line)) {
        if (fence) closeFence()
        else { closeList(); fence = true; fenceBuf = [] }
        continue
      }
      if (fence) { fenceBuf.push(raw); continue }

      const head = /^(#{1,3})\s+(.+)$/.exec(line)
      if (head) {
        closeList()
        const n = head[1].length
        out.push(`<h${n}>${inline(head[2])}</h${n}>`)
        continue
      }
      // 引用：一行一条竖线就够，不追求把连续几行并成一块
      const quote = /^\s*>\s?(.*)$/.exec(line)
      if (quote) {
        closeList()
        out.push(`<blockquote>${inline(quote[1])}</blockquote>`)
        continue
      }

      const bullet = /^\s*[-*]\s+(.+)$/.exec(line)
      if (bullet) {
        if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul' }
        out.push(`<li>${inline(bullet[1])}</li>`)
        continue
      }
      const num = /^\s*\d+\.\s+(.+)$/.exec(line)
      if (num) {
        if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol' }
        out.push(`<li>${inline(num[1])}</li>`)
        continue
      }
      closeList()
      if (!line.trim()) continue
      out.push(`<p>${inline(line)}</p>`)
    }
    closeList()
    closeFence()
    return out.join('\n')
  }

  /** 渲染后会显示成什么样（去掉标签、只留人眼看到的字），给她自己核对用。 */
  function mdToPlain(text) {
    return mdToHtml(text)
      .replace(/<li>/g, '· ')
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/\n{2,}/g, '\n')
      .trim()
  }

  /**
   * 她的「认识」：room/认识/*.md，一页一个主题。
   * 目录.md 里用 [[页名]] 互链，所以这里也把名字对回文件名。
   * 同样必须是函数——切世界后要跟着变。
   */
  function knowDir() {
    return join(world.dshHome, 'worlds', worldId(), 'room', '认识')
  }

  function knowPages() {
    let names = []
    try {
      names = readdirSync(knowDir()).filter((name) => name.endsWith('.md'))
    } catch {
      return []
    }
    return names
      .map((name) => {
        const file = join(knowDir(), name)
        let stat = { size: 0, mtimeMs: 0 }
        try { stat = statSync(file) } catch { /* 拿不到就算了 */ }
        const page = name.slice(0, -3)
        // 第一行如果是 # 标题就用它，否则用文件名
        let title = page
        try {
          const head = readFileSync(file, 'utf8').match(/^\s*#\s+(.+)$/m)
          if (head) title = head[1].trim()
        } catch { /* 读不动就用文件名 */ }
        return { page, title, bytes: stat.size, at: stat.mtimeMs }
      })
      .sort((a, b) => {
        // 目录排最前，其余按改动时间倒序
        if (a.page === '目录') return -1
        if (b.page === '目录') return 1
        return b.at - a.at
      })
  }

  function knowPage(page) {
    if (!/^[^/\\:*?"<>|]{1,80}$/.test(page)) return undefined
    const file = join(knowDir(), `${page}.md`)
    if (!existsSync(file)) return undefined
    const text = readFileSync(file, 'utf8')
    return { page, text, html: mdToHtml(text) }
  }

  function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname
    // 这个请求属于哪个世界：手机上切换世界时所有请求都会带上 ?w=<worldId>
    // 这个请求属于哪个世界：手机上切换世界时所有请求都会带上 ?world=<worldId>
    // 用 world 而不是 w，是因为 /file?w=480 里的 w 是图片宽度，会撞。
    // 兜底必须用 opts.worldId，不能用 worldId()——那会读到上一个请求的世界。
    // 也不认配置里没有的 id：手机上存过一个后来被删掉的世界时，退回默认。
    const wantWorld = url.searchParams.get('world')
    const allowedWorlds = [opts.worldId, ...(Array.isArray(opts.worldIds) ? opts.worldIds : [])]
    worldCtx.enterWith(wantWorld && allowedWorlds.includes(wantWorld) ? wantWorld : opts.worldId)

    // 把 dsh-world 自己的页面和接口原样转给手机：/an/<secret>/w/<rest> → {她的 origin}{世界前缀}/<rest>
    // 小屋（room）、快照、相册、日记都靠这一条，不用改 dsh-world 一行代码。
    if (path === `${base}/w` || path.startsWith(`${base}/w/`)) {
      void proxyWorld(req, res, path.slice(base.length + 2) || '/', url.search)
      return
    }

    if (path === '/' || path === '') {
      res.writeHead(302, { location: `${base}/chat`, 'cache-control': 'no-store' })
      return res.end()
    }
    if (path === `${base}/chat` && req.method === 'GET') {
      return send(res, 200, pageText().replaceAll('__TITLE__', escapeHtml(settings.pageTitle)), 'text/html; charset=utf-8')
    }
    if (path === `${base}/health` && req.method === 'GET') {
      const door = world.bridge(worldId())
      return send(res, 200, { ok: true, name: door?.name ?? null, port: opts.port })
    }
    /**
     * 可选的世界列表。默认世界永远在里面，worldIds 只用来补「还能切到哪」。
     * 手机上靠这个画切换器；ready=false 表示那个世界现在没开 bridge。
     */
    if (path === `${base}/worlds` && req.method === 'GET') {
      const extra = Array.isArray(opts.worldIds) ? opts.worldIds : []
      const ids = Array.from(new Set([opts.worldId, ...extra])).filter((id) => validWorldId(id))
      const list = ids.map((id) => {
        const door = world.bridge(id)
        return { id, name: door?.name ?? id, ready: Boolean(door) }
      })
      return send(res, 200, { current: worldId(), list })
    }
    if (path === `${base}/diag` && req.method === 'GET') {
      // 自检里有 fetch，得等一下；出错了也要把能给的给出去
      void (async () => {
        try {
          return send(res, 200, await diag())
        } catch (error) {
          return send(res, 500, { error: `自检失败：${error?.message ?? error}` })
        }
      })()
      return
    }
    if (path === `${base}/settings` && req.method === 'GET') {
      return send(res, 200, {
        world: worldId(),
        settings,
        urls: lanUrls(),
        publicUrl: tunnel.url ? `${tunnel.url}${base}` : null,
        tunnel: { on: tunnel.on, restarts: tunnel.restarts, lastError: tunnel.lastError },
        name: world.bridge(worldId())?.name ?? null,
        home: world.homeSessionId(worldId()) ?? null,
        inflight: (() => {
          const job = laneOf().inflight
          return job ? { status: job.status, busy: job.busy, waitedMs: Date.now() - (job.sentAt ?? job.at) } : null
        })(),
        queued: laneOf().queue.length,
      })
    }
    if (path === `${base}/settings` && req.method === 'POST') {
      void (async () => {
        try {
          const body = JSON.parse((await readBody(req, 8192)) || '{}')
          if (body?.tunnel !== undefined) {
            if (body.tunnel !== '' && body.tunnel !== 'cloudflare') return send(res, 400, { error: "tunnel 只能是 '' 或 'cloudflare'" })
            settings.tunnel = body.tunnel
            settings.tunnel === 'cloudflare' ? startTunnel() : stopTunnel()
          }
          if (typeof body?.pageTitle === 'string' && body.pageTitle.trim()) settings.pageTitle = body.pageTitle.trim().slice(0, 24)
          if (typeof body?.background === 'string') {
            // '' = 默认底色；'photo:<id>' = 她相册里那张
            if (body.background !== '' && !/^(photo:[A-Za-z0-9_-]{1,64}|file:an-shore-bg\.(png|jpg|webp|gif))$/.test(body.background)) return send(res, 400, { error: 'background 只能是 \'\'、photo:<id> 或 file:an-shore-bg.<ext>' })
            settings.background = body.background
          }
          if (typeof body?.listen === 'boolean') settings.listen = body.listen
          const saved = saveSettings()
          return send(res, 200, { ok: true, saved, settings, publicUrl: tunnel.url ? `${tunnel.url}${base}` : null })
        } catch (error) {
          return send(res, error?.tooBig ? 413 : 400, { error: error?.message ?? 'bad request' })
        }
      })()
      return
    }
    if (path === `${base}/tunnel` && req.method === 'POST') {
      void (async () => {
        try {
          stopTunnel()
          if (settings.tunnel === 'cloudflare') startTunnel()
          return send(res, 202, { ok: true, on: tunnel.on })
        } catch (error) {
          return send(res, 500, { error: error?.message ?? 'restart failed' })
        }
      })()
      return
    }
    if (path === `${base}/bg` && req.method === 'GET') {
      const hit = /^file:(an-shore-bg\.(png|jpg|webp|gif))$/.exec(settings.background || '')
      if (!hit) return send(res, 404, { error: '还没上传过背景图' })
      const type = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[hit[2]]
      try {
        const data = readFileSync(join(world.dshHome, hit[1]))
        res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'content-length': data.byteLength })
        return res.end(data)
      } catch {
        return send(res, 404, { error: '背景文件不见了' })
      }
    }
    if (path === `${base}/bg` && req.method === 'POST') {
      void (async () => {
        try {
          const buf = await readBinary(req, 12 * 1024 * 1024)
          const kind = sniffImage(buf)
          if (!kind) return send(res, 400, { error: '只收 png / jpg / webp / gif' })
          writeFileSync(join(world.dshHome, `an-shore-bg.${kind.ext}`), buf)
          settings.background = `file:an-shore-bg.${kind.ext}`
          const saved = saveSettings()
          return send(res, 200, { ok: true, saved, bytes: buf.length, type: kind.type, background: settings.background })
        } catch (error) {
          return send(res, error?.tooBig ? 413 : 400, { error: error?.message ?? '上传失败' })
        }
      })()
      return
    }
    /**
     * 手机给她发照片：收下来存在 $DSH_HOME/an-shore-photos/ 下，把绝对路径回给页面，
     * 页面再把路径写进一句话递给她 —— 她那边是 agent，会自己 read_image 打开看。
     * 不经过 dsh-world 的桥，也不用改它一行。
     */
    if (path === `${base}/photo` && req.method === 'POST') {
      void (async () => {
        try {
          const buf = await readBinary(req, 16 * 1024 * 1024)
          const kind = sniffImage(buf)
          if (!kind) return send(res, 400, { error: '只收 png / jpg / webp / gif' })
          const dir = join(world.dshHome, 'an-shore-photos', worldId())
          mkdirSync(dir, { recursive: true })
          const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
          const file = join(dir, `${stamp}-${Math.random().toString(36).slice(2, 6)}.${kind.ext}`)
          writeFileSync(file, buf)
          return send(res, 200, { ok: true, path: file, bytes: buf.length, type: kind.type })
        } catch (error) {
          return send(res, error?.tooBig ? 413 : 400, { error: error?.message ?? '上传失败' })
        }
      })()
      return
    }
    /**
     * 手机给她发文件（不限图片）：收下来存 $DSH_HOME/an-shore-files/，回绝对路径。
     * 和 /photo 的区别只有一条——不认图片格式，什么都能传。
     * 她那边拿到路径，文本她自己 read、图片 read_image，别的看有没有对应工具。
     */
    if (path === `${base}/upload` && req.method === 'POST') {
      void (async () => {
        try {
          const buf = await readBinary(req, 20 * 1024 * 1024)
          if (!buf.length) return send(res, 400, { error: '空文件' })
          const raw = url.searchParams.get('name') ?? 'file.bin'
          // 只留文件名常用字符，长度截到 60，别让路径跑出目录
          const safe = raw.replace(/[\\/:*?"<>|\r\n]/g, '_').trim().slice(-60) || 'file.bin'
          const dir = join(world.dshHome, 'an-shore-files', worldId())
          mkdirSync(dir, { recursive: true })
          const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
          const file = join(dir, `${stamp}-${Math.random().toString(36).slice(2, 6)}-${safe}`)
          writeFileSync(file, buf)
          return send(res, 200, { ok: true, path: file, name: safe, bytes: buf.length })
        } catch (error) {
          return send(res, error?.tooBig ? 413 : 400, { error: error?.message ?? '上传失败' })
        }
      })()
      return
    }
    // ---- 她的认识 ----
    if (path === `${base}/know` && req.method === 'GET') {
      const page = url.searchParams.get('page')
      if (page) {
        const one = knowPage(page)
        if (!one) return send(res, 404, { error: `没有「${page}」这一页` })
        return send(res, 200, one)
      }
      return send(res, 200, { pages: knowPages() })
    }
    /**
     * 预览：她把一段话发过来，回渲染后的 HTML 和「人眼看到的字」。
     * 她要的是「发出去之前能自己看一眼」——plain 里没有星号和井号就说明渲染生效了。
     */
    if (path === `${base}/preview` && req.method === 'POST') {
      void (async () => {
        try {
          const body = JSON.parse((await readBody(req, 64 * 1024)) || '{}')
          const text = String(body?.text ?? '')
          if (!text.trim()) return send(res, 400, { error: 'text 不能为空' })
          return send(res, 200, {
            ok: true,
            html: mdToHtml(text),
            plain: mdToPlain(text),
            chars: text.length,
          })
        } catch (error) {
          return send(res, error?.tooBig ? 413 : 400, { error: error?.message ?? 'bad request' })
        }
      })()
      return
    }
    // ---- 她的习惯 ----
    if (path === `${base}/habits` && req.method === 'GET') {
      return send(res, 200, habitsOf())
    }
    // 她回话里的 [[img:绝对路径]]：只放行她自己的目录
    if (path === `${base}/file` && req.method === 'GET') {
      const wantW = Number(url.searchParams.get('w') ?? 0) || 0
      return serveLocalImage(res, url.searchParams.get('path') ?? '', wantW)
    }
    // ---- 她的小动画：预抠好 alpha 的 WebP 帧序列（_tools/pet/export-frames.cjs 导的）----
    // 一帧一个文件：web/pet/<动作>/<NNN>.webp，12 帧/秒、每动作 60 帧、264x314。
    if (path === `${base}/pet-frame` && req.method === 'GET') {
      const name = url.searchParams.get('name') ?? 'idle'
      const n = Number(url.searchParams.get('n'))
      const known = { idle: 1, thinking: 1, sleep: 1, wave: 1, shy: 1, jump: 1, tickle: 1, angry: 1, startled: 1, mirror: 1, cat: 1, balloon: 1, flower: 1, dance: 1, swing: 1, maid: 1, whalebubble: 1, bluewhale: 1, tailslap: 1, stretch: 1, yawn: 1, lookaround: 1, hum: 1, float: 1, spin: 1, mutter: 1, celebrate: 1, doze: 1, curtsey: 1, ghost: 1, lion: 1 }
      if (!known[name] || !Number.isInteger(n) || n < 0 || n >= 60) return send(res, 404, { error: '没有这一帧' })
      try {
        const data = readFileSync(join(pluginDir, 'web', 'pet', name, `${String(n).padStart(3, '0')}.webp`))
        res.writeHead(200, {
          'content-type': 'image/webp',
          'cache-control': 'public, max-age=86400',
          'content-length': data.byteLength,
        })
        return res.end(data)
      } catch {
        return send(res, 404, { error: '帧文件不见了' })
      }
    }
    // ---- 顶栏那个 Q 版头像（三种状态各一张）----
    if (path === `${base}/avatar` && req.method === 'GET') {
      const want = url.searchParams.get('state')
      const state = want === 'thinking' || want === 'off' ? want : 'ok'
      try {
        const data = readFileSync(join(pluginDir, 'web', `avatar-${state}.png`))
        res.writeHead(200, {
          'content-type': 'image/png',
          'cache-control': 'public, max-age=3600',
          'content-length': data.byteLength,
        })
        return res.end(data)
      } catch {
        return send(res, 404, { error: '头像文件不见了' })
      }
    }
    // ---- 表情包：清单 + 取图 ----
    if (path === `${base}/memes` && req.method === 'GET') {
      const list = scanMemes()
      return send(res, 200, { count: list.items.length, tags: list.tags, items: list.items })
    }
    if (path === `${base}/meme` && req.method === 'GET') {
      const found = memeFile(url.searchParams.get('id') ?? '')
      if (!found) return send(res, 400, { error: '表情 id 不对' })
      try {
        const data = readFileSync(found.file)
        res.writeHead(200, {
          'content-type': MEME_TYPE[found.ext] ?? 'application/octet-stream',
          'cache-control': 'public, max-age=86400',
          'content-length': data.byteLength,
        })
        return res.end(data)
      } catch {
        return send(res, 404, { error: '这张表情不在了' })
      }
    }
    /**
     * 表情面板的缩略图：只取静帧、缩到 180 宽。
     * 图库里 GIF 单张近 1 MB，一屏十几张就是十几 MB，手机上根本转不动；
     * 面板里只要认得出是哪张，点下去才加载原图。
     */
    if (path === `${base}/memethumb` && req.method === 'GET') {
      void (async () => {
        const found = memeFile(url.searchParams.get('id') ?? '')
        if (!found) return send(res, 400, { error: '表情 id 不对' })
        if (!sharp) return send(res, 501, { error: '这个环境没有 sharp' })
        const width = Math.min(360, Math.max(80, Number(url.searchParams.get('w') ?? 180) || 180))
        const dir = join(world.dshHome, 'an-shore-meme-thumbs')
        const key = createHash('md5').update(found.file).digest('hex')
        const cacheFile = join(dir, `${key}-${width}.jpg`)
        try {
          if (existsSync(cacheFile)) {
            const data = readFileSync(cacheFile)
            res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': data.byteLength, 'cache-control': 'public, max-age=86400' })
            return res.end(data)
          }
          const original = readFileSync(found.file)
          const small = await sharp(original, { animated: false }).resize({ width, withoutEnlargement: true }).jpeg({ quality: 72 }).toBuffer()
          mkdirSync(dir, { recursive: true })
          writeFileSync(cacheFile, small)
          res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': small.byteLength, 'cache-control': 'public, max-age=86400' })
          return res.end(small)
        } catch (error) {
          return send(res, 500, { error: `缩略图失败：${error?.message ?? error}` })
        }
      })()
      return
    }
    /**
     * 聊天里显示的表情：GIF 转成「会动的 webp」并缩到 240 宽。
     * 原图动辄 600 KB~1 MB，手机上（尤其走 Tailscale）等得肉眼可见；
     * 转完大概 200 KB 上下，动效还在。转不动就退回原图，不让气泡空着。
     */
    if (path === `${base}/memesmall` && req.method === 'GET') {
      void (async () => {
        const found = memeFile(url.searchParams.get('id') ?? '')
        if (!found) return send(res, 400, { error: '表情 id 不对' })
        const raw = () => {
          try {
            const data = readFileSync(found.file)
            res.writeHead(200, {
              'content-type': MEME_TYPE[found.ext] ?? 'application/octet-stream',
              'cache-control': 'public, max-age=86400',
              'content-length': data.byteLength,
            })
            res.end(data)
          } catch {
            send(res, 404, { error: '这张表情不在了' })
          }
        }
        // 只有 GIF 值得转；静态图给原图，本来就不大
        if (found.ext !== 'gif' || !sharp) return raw()
        const width = Math.min(320, Math.max(120, Number(url.searchParams.get('w') ?? 240) || 240))
        const dir = join(world.dshHome, 'an-shore-meme-thumbs')
        const key = createHash('md5').update(found.file).digest('hex')
        const cacheFile = join(dir, `${key}-${width}.webp`)
        try {
          if (existsSync(cacheFile)) {
            const data = readFileSync(cacheFile)
            res.writeHead(200, { 'content-type': 'image/webp', 'content-length': data.byteLength, 'cache-control': 'public, max-age=86400' })
            return res.end(data)
          }
          const original = readFileSync(found.file)
          const small = await sharp(original, { animated: true }).resize({ width, withoutEnlargement: true }).webp({ quality: 70, effort: 2 }).toBuffer()
          mkdirSync(dir, { recursive: true })
          writeFileSync(cacheFile, small)
          res.writeHead(200, { 'content-type': 'image/webp', 'content-length': small.byteLength, 'cache-control': 'public, max-age=86400' })
          return res.end(small)
        } catch {
          return raw()
        }
      })()
      return
    }
    if (path === `${base}/thumb` && req.method === 'GET') {
      // 相册缩略图：原图动辄 2 MB，手机上解一张就卡；这里用 sharp 缩到 w 宽，落盘缓存
      void (async () => {
        const id = url.searchParams.get('id') ?? ''
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return send(res, 400, { error: '照片 id 不对' })
        if (!sharp) return send(res, 501, { error: '这个环境没有 sharp，没法缩图' })
        const width = Math.min(640, Math.max(80, Number(url.searchParams.get('w') ?? 320) || 320))
        const dir = join(world.dshHome, 'an-shore-thumbs')
        // 缓存名带世界：两条鱼的照片 id 可能撞，不带会把 A 的缩略图发给 B
        const file = join(dir, `${worldId()}-${id}-${width}.jpg`)
        if (existsSync(file)) {
          const data = readFileSync(file)
          res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': data.byteLength, 'cache-control': 'public, max-age=86400' })
          return res.end(data)
        }
        const door = world.bridge(worldId())
        if (!door) return send(res, 503, { error: '找不到 bridge.json' })
        const prefix = door.sayPath.replace(/\/bridge\/say$/, '') || `/dsh-world/worlds/${worldId()}`
        try {
          const upstream = await fetch(`${door.origin}${prefix}/console/photo?id=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(20_000) })
          if (!upstream.ok) return send(res, upstream.status, { error: '取原图失败' })
          const original = Buffer.from(await upstream.arrayBuffer())
          const small = await sharp(original).rotate().resize({ width, withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer()
          mkdirSync(dir, { recursive: true })
          writeFileSync(file, small)
          res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': small.byteLength, 'cache-control': 'public, max-age=86400' })
          return res.end(small)
        } catch (error) {
          return send(res, 500, { error: `缩图失败：${error?.message ?? error}` })
        }
      })()
      return
    }
    if (path === `${base}/say` && req.method === 'POST') {
      void (async () => {
        try {
          const body = JSON.parse((await readBody(req)) || '{}')
          const raw = String(body?.text ?? '').trim()
          if (!raw) return send(res, 400, { error: 'text 不能为空' })
          // 整条是 [[表情:id]] / [[img:路径]] 的话，换成一句她能看懂的话
          const job = enqueue(memeToSpeech(raw))
          return send(res, 202, { id: job.id, status: 'pending' })
        } catch (error) {
          return send(res, error?.tooBig ? 413 : 400, { error: error?.message ?? 'bad request' })
        }
      })()
      return
    }
    if (path === `${base}/result` && req.method === 'GET') {
      const job = jobs.get(url.searchParams.get('id') ?? '')
      // 只认本世界的 job：拿着 A 的编号来 B 这儿取，当不存在
      if (!job || (job.world && job.world !== worldId())) return send(res, 404, { status: 'unknown' })
      if (job.status === 'done') return send(res, 200, { status: 'done', text: job.reply ?? '' })
      if (job.status === 'error') return send(res, 200, { status: 'error', error: job.error })
      return send(res, 200, {
        status: 'pending',
        queued: job.status === 'queued',
        busy: job.busy === true,
        waited: Math.round((Date.now() - (job.sentAt ?? job.at)) / 1000),
      })
    }
    // ---- 搜聊天记录：从最新往回扫，够了就停 ----
    if (path === `${base}/history/search` && req.method === 'GET') {
      const q = (url.searchParams.get('q') ?? '').trim()
      if (!q) return send(res, 400, { error: 'q 不能为空' })
      if (q.length > 60) return send(res, 400, { error: '关键词太长' })
      const scope = url.searchParams.get('scope') === 'all' ? 'all' : 'shore'
      const limit = Math.min(200, Math.max(5, Number(url.searchParams.get('limit') ?? 60) || 60))
      const needle = q.toLowerCase()
      const hits = []
      let names = []
      try {
        names = readdirSync(convDir()).filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort().reverse()
      } catch {
        names = []
      }
      let scanned = 0
      for (const name of names) {
        if (hits.length >= limit) break
        const day = name.slice(0, 10)
        let items = []
        try { items = readConvDay(readFileSync(join(convDir(), name), 'utf8'), scope) } catch { continue }
        for (const one of items) {
          scanned++
          if (!one.text.toLowerCase().includes(needle)) continue
          hits.push({ day, at: one.at, who: one.who, text: one.text })
          if (hits.length >= limit) break
        }
      }
      return send(res, 200, { q, scope, limit, scanned, hits })
    }
    // ---- 聊天记录：读她世界自己的 conversations，按天 ----
    if (path === `${base}/history/days` && req.method === 'GET') {
      const scope = url.searchParams.get('scope') === 'all' ? 'all' : 'shore'
      return send(res, 200, { scope, days: convDays(scope).slice(0, 400) })
    }
    if (path === `${base}/history` && req.method === 'GET') {
      const day = url.searchParams.get('day') ?? dayKey(Date.now())
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return send(res, 400, { error: 'day 要 YYYY-MM-DD' })
      const scope = url.searchParams.get('scope') === 'all' ? 'all' : 'shore'
      const limit = Math.min(400, Math.max(20, Number(url.searchParams.get('limit') ?? 100) || 100))
      const before = Number(url.searchParams.get('before') ?? 0) || 0
      let items = []
      try {
        items = readConvDay(readFileSync(join(convDir(), `${day}.jsonl`), 'utf8'), scope)
      } catch {
        items = []
      }
      // before 是「比这个时间更早」的游标，用来往上翻
      const older = before ? items.filter((one) => one.at < before) : items
      const slice = older.slice(-limit)
      return send(res, 200, { day, scope, total: items.length, items: slice, hasMore: older.length > slice.length })
    }
    /**
     * 给手机的常驻服务用：纯文本，第一行是当前序号，后面每行「序号|她说的话」。
     * 服务拿 since=上次看到的序号 来问，只回新的。
     */
    if (path === `${base}/notify` && req.method === 'GET') {
      const since = Number(url.searchParams.get('since') ?? 0) || 0
      const fresh = notifyQueue.filter((one) => one.seq > since)
      const lines = [String(notifySeq)]
      for (const one of fresh) lines.push(`${one.seq}|${one.text}`)
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      return res.end(lines.join('\n'))
    }
    if (path === `${base}/inbox` && req.method === 'GET') {
      const since = Number(url.searchParams.get('since') ?? 0) || 0
      const box = inboxOf()
      const items = box.items.filter((one) => one.seq > since).map((one) => ({ seq: one.seq, kind: one.kind, text: one.text, at: one.at }))
      return send(res, 200, { cursor: box.seq, items })
    }
    return send(res, 404, { error: 'not found' })
  }

  const server = http.createServer((req, res) => {
    try {
      handle(req, res)
    } catch (error) {
      log.warn(`[dsh-an-shore] 请求出错：${error?.message ?? error}`)
      try {
        send(res, 500, { error: 'internal' })
      } catch {
        /* 已经发过头了 */
      }
    }
  })
  // 生命周期不再挂在 ctx.effect 上：控制台开关决定 start/stop，关掉开关不必卸载整个插件。
  let lastError = null
  let listening = false
  let disposed = false
  let disposeEvent
  let gcTimer
  server.on('error', (error) => {
    lastError = error?.message ?? String(error)
    log.error(`[dsh-an-shore] 端口 ${opts.host}:${opts.port} 起不来：${lastError}`)
  })

  // ---- 跨网：启动时顺手拉一条 cloudflared quick tunnel（不用手动起任何东西） ----
  const tunnel = { on: false, url: undefined, since: undefined, restarts: 0, lastError: undefined, exe: undefined }
  let tunnelChild
  let tunnelTimer

  function resolveCloudflared() {
    const candidates = [
      opts.cloudflaredPath,
      join(pluginDir, 'bin', 'cloudflared.exe'),
      join(pluginDir, 'bin', 'cloudflared'),
    ].filter((one) => typeof one === 'string' && one)
    for (const one of candidates) if (existsSync(one)) return one
    return undefined
  }

  function noteTunnel() {
    if (!tunnel.url) return
    try {
      writeFileSync(join(world.dshHome, 'an-shore-tunnel.txt'),
        `手机地址（不在同一个网络时用这条）：\n${tunnel.url}${base}\n\n更新于 ${new Date().toISOString()}\n`, 'utf8')
    } catch {
      /* 写不进去不影响隧道 */
    }
  }

  function startTunnel() {
    if (disposed || settings.tunnel !== 'cloudflare') return
    if (tunnelChild) return
    const exe = resolveCloudflared()
    tunnel.exe = exe
    if (!exe) {
      tunnel.lastError = '找不到 cloudflared.exe'
      log.warn('[dsh-an-shore] 想开隧道但找不到 cloudflared.exe：放到 <插件目录>/bin/ 下，或在配置里填 cloudflaredPath')
      return
    }
    let child
    try {
      child = spawn(exe, ['tunnel', '--url', `http://127.0.0.1:${opts.port}`, '--no-autoupdate'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      // 宿主环境不允许起子进程时（比如被沙箱挡住），隧道降级掉，绝不能连累插件本身
      tunnel.on = false
      tunnel.lastError = `起不来 cloudflared：${error?.message ?? error}`
      log.warn(`[dsh-an-shore] ${tunnel.lastError}；局域网那条照常可用`)
      return
    }
    tunnelChild = child
    tunnel.on = true
    tunnel.since = new Date().toISOString()

    const scan = (buf) => {
      const hit = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(String(buf))
      if (!hit || hit[0] === tunnel.url) return
      tunnel.url = hit[0]
      tunnel.restarts = 0
      tunnel.lastError = undefined
      noteTunnel()
      log.info(`[dsh-an-shore] 跨网地址：${tunnel.url}${base}`)
    }
    child.stdout?.on('data', scan)
    child.stderr?.on('data', scan)
    child.on('error', (error) => {
      tunnel.lastError = error?.message ?? String(error)
      log.warn(`[dsh-an-shore] cloudflared 起不来：${tunnel.lastError}`)
    })
    child.on('exit', (code) => {
      tunnel.on = false
      tunnelChild = undefined
      if (disposed) return
      tunnel.restarts += 1
      const wait = Math.min(60_000, 3000 * 2 ** (tunnel.restarts - 1))
      tunnel.lastError = `隧道断了（exit ${code ?? '?'}），${Math.round(wait / 1000)} 秒后重连`
      log.warn(`[dsh-an-shore] ${tunnel.lastError}`)
      tunnelTimer = setTimeout(() => {
        tunnelTimer = undefined
        startTunnel()
      }, wait)
      tunnelTimer.unref?.()
    })
  }

  function stopTunnel() {
    if (tunnelTimer) {
      clearTimeout(tunnelTimer)
      tunnelTimer = undefined
    }
    try {
      tunnelChild?.kill()
    } catch {
      /* 已经没了 */
    }
    tunnelChild = undefined
    tunnel.on = false
    tunnel.url = undefined
    tunnel.since = undefined
    tunnel.restarts = 0
  }

  /** 起服务、挂事件监听、开隧道。端口被占用等启动失败会 reject，由上层登记成故障。 */
  function start() {
    if (listening || disposed) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const fail = (error) => {
        server.removeListener('error', fail)
        reject(error)
      }
      server.once('error', fail)
      server.listen(opts.port, opts.host, () => {
        server.removeListener('error', fail)
        listening = true
        lastError = null
        const urls = lanUrls()
        log.info(`[dsh-an-shore] ${opts.pageTitle} 的门开了：${opts.host}:${opts.port}${base}`)
        for (const url of urls) log.info(`[dsh-an-shore] 手机地址：${url}`)
        if (!opts.secret) log.warn('[dsh-an-shore] 没设 secret，同一个网络里谁都能连进来；建议在控制台填一段口令')
        // 她的回话靠这条事件流认领；stop 时撤掉，关掉开关就不再听。
        disposeEvent = ctx.on('session/event', onSessionEvent)
        gcTimer = setInterval(() => {
          const now = Date.now()
          for (const [id, job] of jobs) if (now - job.at > RESULT_KEEP_MS) jobs.delete(id)
          for (const box of inboxes.values()) {
            while (box.items.length && now - box.items[0].at > RESULT_KEEP_MS) box.items.shift()
          }
        }, 5 * 60_000)
        gcTimer.unref?.()
        startTunnel()
        resolve()
      })
    })
  }

  /** 关服务、撤监听、停隧道、清掉还在等的计时器；幂等。 */
  function stop() {
    if (disposed) return
    disposed = true
    listening = false
    if (disposeEvent) { disposeEvent(); disposeEvent = undefined }
    if (gcTimer) { clearInterval(gcTimer); gcTimer = undefined }
    for (const job of jobs.values()) {
      if (job.timer) clearTimeout(job.timer)
      if (job.busyTimer) clearTimeout(job.busyTimer)
    }
    if (tunnelTimer) clearTimeout(tunnelTimer)
    stopTunnel()
    server.close()
  }

  /** 控制台快照要的那几样：开没开、端口口令、手机地址、隧道和最近一次错。 */
  function status() {
    return {
      running: listening,
      port: opts.port,
      host: opts.host,
      secret: opts.secret,
      worldId: opts.worldId,
      worldIds: configuredWorlds(),
      base,
      urls: lanUrls(),
      publicUrl: tunnel.url ? `${tunnel.url}${base}` : null,
      tunnel: { mode: settings.tunnel || 'off', on: tunnel.on, lastError: tunnel.lastError ?? null },
      pageTitle: settings.pageTitle,
      listen: settings.listen,
      lastError,
      queued: laneOf().queue.length,
    }
  }

  return { start, stop, status }
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (one) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[one])
}