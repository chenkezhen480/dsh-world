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
import { readFileSync, existsSync, writeFileSync, statSync, mkdirSync, readdirSync, openSync, closeSync, unlinkSync, realpathSync } from 'node:fs'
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
  // 默认只绑本机；要局域网/公网用，配置里显式写 0.0.0.0（控制台改端口那栏旁边说明）。
  host: '127.0.0.1',
  port: 8899,
  secret: '',
  busyAfterSec: 180,
  replyTimeoutSec: 600,
  pageTitle: '岸',
  tunnel: 'cloudflare',
  cloudflaredPath: '',
}

const RESULT_KEEP_MS = 30 * 60_000
/** 每个世界的排队上限：出故障时不能让队列无限长下去。 */
const MAX_QUEUE_PER_WORLD = 20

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
  const rawLog = deps.log ?? { info: console.info, warn: console.warn, error: console.error }
  /**
   * 口令不进日志：手机地址是给人看的，但日志会被翻、被截图、被收集。
   * 所有经这里的消息把路径里的口令段换成 ***，控制台和页面照常显示完整地址。
   */
  const log = (() => {
    const mask = (msg) => opts.secret ? String(msg).split(`/an/${opts.secret}`).join('/an/***') : String(msg)
    const wrap = (fn) => (msg, ...rest) => fn(mask(msg), ...rest)
    return { info: wrap(rawLog.info), warn: wrap(rawLog.warn), error: wrap(rawLog.error) }
  })()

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

  /**
   * 结算：这个 job 不再等回话了。终态只有 done / error 两种。
   * 清计时器、放开车道、把它从队列里也摘掉（还没被取走的排队项也要摘，
   * 否则它既不在 inflight 也不会再被 pump 取，成了谁也不管的孤儿）。
   */
  function settle(job, patch) {
    Object.assign(job, patch, { at: Date.now() })
    if (job.timer) clearTimeout(job.timer)
    if (job.busyTimer) clearTimeout(job.busyTimer)
    job.timer = undefined
    job.busyTimer = undefined
    const lane = laneOf(job.world)
    if (lane.inflight === job) lane.inflight = undefined
    dropFromQueue(lane, job)
    if (patch?.status === 'done' && patch.reply) pushNotify(job.world ?? worldId(), patch.reply)
    pump(job.world)
  }

  /** 把某个 job 从车道队列里删掉（还在排队就被放弃时用）。 */
  function dropFromQueue(lane, job) {
    const at = lane.queue.indexOf(job)
    if (at >= 0) lane.queue.splice(at, 1)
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

  /**
   * 递话进去之后、words.id 还没回来之前，她那边可能已经把 user/message 发过来了
   * （bridge 收到就立刻播事件，而 hand() 要等 HTTP 202 才拿到 id）。这时 job.wordsId
   * 还是空的，认领比对必然落空，这条消息就再也没人认领、这一问永远等不到回答。
   * 所以先按会话把「暂时无主的 user/message」记下来，wordsId 一到就补认。
   */
  const unclaimed = new Map()
  const UNCLAIMED_KEEP_MS = 60_000
  const UNCLAIMED_MAX = 20

  function rememberUnclaimed(sid, messageId, wid) {
    if (!sid || !messageId) return
    unclaimed.set(`${wid}:${messageId}`, { sid, wid, at: Date.now() })
    // 只留最近一批：Map 按插入顺序迭代，第一个就是最老的，不用排序。
    while (unclaimed.size > UNCLAIMED_MAX) {
      const oldest = unclaimed.keys().next()
      if (oldest.done) break
      unclaimed.delete(oldest.value)
    }
  }

  /** wordsId 拿到后补认：这条消息如果是刚才那条无主的，就认到 job 上。 */
  function claimLate(job, wid) {
    if (!job.wordsId) return
    for (const [key, one] of unclaimed) {
      if (one.wid !== wid) continue
      // 用 slice 而不是 split(':')[1]：消息 id 本身可能含冒号，split 会截断。
      if (key.slice(wid.length + 1) !== job.wordsId) continue
      unclaimed.delete(key)
      job.admitted = true
      job.sessionId = one.sid
      return
    }
  }

  async function pump(wid = worldId()) {
    const lane = laneOf(wid)
    if (lane.inflight || !lane.queue.length) return
    // 已经关掉了就别再往下递：stop 之后 in-flight 的 hand 回来不能继续排程
    if (disposed) return
    const job = lane.queue.shift()
    lane.inflight = job
    job.status = 'sent'
    job.sentAt = Date.now()
    try {
      job.wordsId = await hand(job.text, wid)
      // 递进去了才发现插件已经被关掉：这一问不该再挂着
      if (disposed) {
        settle(job, { status: 'error', error: '手机端已关闭，这一句没有送到' })
        return
      }
      claimLate(job, wid)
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
    // 每个世界一条队列要有上限：坏掉的时候会一直往里塞，最后拖垮整个插件。
    // 满了就如实拒绝（调用方回 429），不静默丢——静默丢她会以为自己在等。
    if (lane.queue.length >= MAX_QUEUE_PER_WORLD) {
      const error = new Error(`排队的消息太多了（${MAX_QUEUE_PER_WORLD} 条），等她回完再发`)
      error.tooMany = true
      throw error
    }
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
      const messageId = event.data?.id ? String(event.data.id) : undefined
      let claimed = false
      for (const lane of lanes.values()) {
        const inflight = lane.inflight
        if (inflight && inflight.wordsId && messageId && inflight.wordsId === messageId) {
          inflight.admitted = true
          inflight.sessionId = sid
          claimed = true
        }
      }
      // 没认到：可能 wordsId 还没回来（见 claimLate）。先按世界记一笔，等 id 到了补认。
      if (!claimed && messageId) rememberUnclaimed(sid, messageId, wid)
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
        // 不管这轮是怎么结束的都要结算：被中断、出错、空回复也结算，
        // 否则这一问永远停在「在想」，后面排队的话全都堵死。
        if (event.data?.reason?.kind === 'completed' && text) {
          settle(job, { status: 'done', reply: text })
          return
        }
        settle(job, { status: 'error', error: text ? '这一轮被中断了，没说完' : '这一轮没有回话' })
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

  /**
   * 收请求体。必须按 Buffer 收、最后一次性解码：
   * `raw += chunk` 会把 chunk 隐式转成字符串，一个汉字的三个字节正好跨在两个 chunk 之间时
   * 就被切成两个乱码（她写的每个中文字都可能中招，表现为 "text 不能为空" 或半截话）。
   * 上限按字节算，超了标记 tooBig 让调用方回 413。
   */
  function readBody(req, limit = 64 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = []
      let size = 0
      let tooBig = false
      req.on('data', (chunk) => {
        if (tooBig) return
        size += chunk.length
        if (size > limit) {
          tooBig = true
          chunks.length = 0
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        if (tooBig) reject(Object.assign(new Error('太大了'), { tooBig: true }))
        else resolve(Buffer.concat(chunks).toString('utf8'))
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

    for (const [label, files] of [['作息', ['作息.md']], ['我是谁', SELF_FILES]]) {
      const hit = files.find((name) => existsSync(join(room, name)))
      push(`她的${label}`, Boolean(hit), hit ? '在' : `缺 room/${files.join(' 或 ')}`)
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
  /**
   * 手机能经 /w/* 碰到的 dsh-world 接口，按「方法 + 路径」精确放行。
   * 口令是聊天用的钥匙，不该等于控制台管理权：任意转发会把 qq/native（能起任意脚本）、
   * world-prompt、workspace-permission、cordis 补丁这些全暴露给拿到口令的人——
   * 手机丢了、口令截图漏了、公网隧道被扫到，都等于把整台机器交出去。
   * 这张表就是手机页面（page.html）实际用到的全部；要加新接口，先在这里过一遍
   * 「拿到口令的人该不该有这个权」。qq/native、qq/console 永远不进这张表。
   */
  const WORLD_READ = new Set([
    '/console/snapshot', '/console/activity', '/console/diary',
    '/console/prompts', '/console/photos', '/console/photo',
  ])
  const WORLD_WRITE = new Set([
    '/console/start', '/console/stop', '/console/apply-home', '/console/persona',
    '/console/budget', '/console/memory', '/console/modules', '/console/schedule',
    '/console/cottage/weather', '/console/room/install',
  ])
  function worldAllowed(method, rest) {
    if (method === 'GET' || method === 'HEAD') {
      if (WORLD_READ.has(rest)) return true
      // 小屋页面和它的静态资源。资源要允许多级子路径：index.html 的 importmap 会去取
      // ./vendor/three/build/three.module.js 和 ./vendor/three/examples/jsm/controls/…，
      // 只放一层文件名的正则会把 three.js 挡掉，小屋整个白屏。
      // 每段只收字母数字和 . _ -，所以 ../ 和 %2e%2e 混不进来。
      const seg = '[A-Za-z0-9._-]+'
      return new RegExp(`^/(room|room-lite)/?$`).test(rest)
        || new RegExp(`^/(room|room-lite)/(?:${seg}/)*${seg}$`).test(rest)
    }
    return method === 'POST' && WORLD_WRITE.has(rest)
  }

  async function proxyWorld(req, res, rest, search = '') {
    if (!worldAllowed(req.method, rest)) return send(res, 403, { error: '这个接口不对手机开放' })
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
        // 用回调替换而不是字符串：脚本内容里只要出现 $& / $' / $` 这类序列，
        // 字符串形式的 replace 会把它当替换模式展开，注入进去的脚本就被改坏了。
        const cap = `<script>\n${liteScript()}\n</script>`
        buf = Buffer.from(buf.toString('utf8').replace('</head>', () => cap + '</head>'), 'utf8')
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

  /**
   * 她房间里的那几份自述。0.8 起叫「我.md」，更早的版本叫「我是谁.md」，
   * 升级过的世界可能两个都在或只剩一个，所以两个都找，谁先找到用谁。
   */
  const SELF_FILES = ['我.md', '我是谁.md']
  function readSelf(room) {
    for (const name of SELF_FILES) {
      try {
        const text = readFileSync(join(room, name), 'utf8')
        if (text.trim()) return text
      } catch { /* 这个没有，试下一个 */ }
    }
    return ''
  }

  function habitsOf() {
    const room = join(world.dshHome, 'worlds', worldId(), 'room')
    const read = (name) => {
      try { return readFileSync(join(room, name), 'utf8') } catch { return '' }
    }
    const scheduleText = read('作息.md')
    const selfText = readSelf(room)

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
    // 用 realpath 判边界：只看字符串前缀的话，/worlds/x/../../.ssh/id_rsa 这种能穿出去。
    let real
    try { real = realpathSync(abs) } catch { return send(res, 404, { error: '文件不在了' }) }
    const ok = allowed.some((root) => {
      let realRoot
      try { realRoot = realpathSync(root) } catch { return false }
      return real === realRoot || real.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep)
    })
    if (!ok) return send(res, 403, { error: '这个路径不在允许的范围里' })
    if (!/\.(gif|png|jpe?g|webp|mp3|wav|m4a|ogg|oga|flac)$/i.test(real)) return send(res, 400, { error: '只放行图片和音频' })
    // 后面都按 realpath 读：软链接指到哪里就按哪里判过边界了
    abs = real
    let isFile = false
    try { isFile = statSync(real).isFile() } catch { /* 下面按不存在处理 */ }
    if (!isFile) return send(res, 404, { error: '不是文件' })

    // —— 要缩图 ——
    if (width > 0 && sharp) {
      const w = Math.min(960, Math.max(80, Math.round(width)))
      // 用路径本身当缓存 key（去掉分隔符），避免同名文件撞车。
      // 但缓存会过期成「照片删了还能看见」：键里带上原图的 mtime+大小，
      // 原图一改或一删，缓存自然不再命中（删掉的文件根本走不到取缓存这一步）。
      let stamp
      try {
        const info = statSync(real)
        stamp = createHash('sha1').update(`${real}|${info.mtimeMs}|${info.size}`).digest('hex').slice(0, 16)
      } catch {
        return send(res, 404, { error: '文件不在了' })
      }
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
    // 只认文件名，不收路径分隔符和 : * ? 等保留字符；再加上 realpath 兜一层，
    // 免得有人往「认识」目录里放软链接指到外面去。
    if (!/^[^/\\:*?"<>|]{1,80}$/.test(page) || page === '.' || page === '..') return undefined
    const root = knowDir()
    const file = join(root, `${page}.md`)
    let real
    try { real = realpathSync(file) } catch { return undefined }
    let realRoot
    try { realRoot = realpathSync(root) } catch { return undefined }
    if (real !== realRoot && !real.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep)) return undefined
    let isFile = false
    try { isFile = statSync(real).isFile() } catch { return undefined }
    if (!isFile) return undefined
    const text = readFileSync(real, 'utf8')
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
      // 必须自己收住：proxyWorld 是 async，医生（handle）外层那个 try/catch 接不到里面
      // 抛出来的 promise，未处理的 rejection 会直接把进程带走。
      proxyWorld(req, res, path.slice(base.length + 2) || '/', url.search).catch((error) => {
        log.warn(`[dsh-an-shore] 转发失败 ${req.method} ${path}：${error?.message ?? error}`)
        try {
          if (!res.headersSent) send(res, 502, { error: '转发失败' })
          else res.end()
        } catch {
          /* 已经断了 */
        }
      })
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
        // 缓存键带上 mtime+大小：图库里的图被换掉或删掉之后，旧缩略图不能再被端出来冒充新图。
        let key
        try {
          const info = statSync(found.file)
          key = createHash('md5').update(`${found.file}|${info.mtimeMs}|${info.size}`).digest('hex')
        } catch {
          return send(res, 404, { error: '表情图不在了' })
        }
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
        const door = world.bridge(worldId())
        if (!door) return send(res, 503, { error: '找不到 bridge.json' })
        const prefix = door.sayPath.replace(/\/bridge\/say$/, '') || `/dsh-world/worlds/${worldId()}`
        // 缓存不能只认自己：照片删掉之后缩略图还躺在磁盘上，谁拿旧 id 来要都会拿到一张
        // 已经不存在的照片。所以先问上游「这张还在吗」，在才用缓存。
        // 用 GET 而不是 HEAD：上游的 console 路由只认 GET，HEAD 会回 405，
        // 那样每张缩略图都会被判成「不在了」，第二次请求就开始 404。
        // 只要状态码，所以拿到响应就把 body 丢掉，不把整张原图读进内存。
        if (existsSync(file)) {
          const alive = await (async () => {
            try {
              const probe = await fetch(`${door.origin}${prefix}/console/photo?id=${encodeURIComponent(id)}`, {
                signal: AbortSignal.timeout(5_000),
              })
              probe.body?.cancel().catch(() => { })
              return probe.ok
            } catch {
              return undefined   // 上游没答上来：不当作「删了」，退回缓存，别把能看的图弄丢
            }
          })()
          if (alive === false) {
            // 原图确实不在了，顺手把过期缩略图删掉
            try { unlinkSync(file) } catch { /* 删不掉就算了 */ }
            return send(res, 404, { error: '这张照片不在了' })
          }
          const data = readFileSync(file)
          res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': data.byteLength, 'cache-control': 'public, max-age=86400' })
          return res.end(data)
        }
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
          if (error?.tooMany) return send(res, 429, { error: error.message })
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
      // before 是「到这个时间为止」的游标，用来往上翻。
      // 用 <= 而不是 <：同一毫秒里可能落好几条，用 < 会把这一毫秒剩下的全漏掉，
      // 往上翻时表现为「有几条永远看不到」。代价是边界那条会重复取一次，
      // 所以按 (at, text, who) 去重后再给。
      const older = before ? items.filter((one) => one.at <= before) : items
      const seen = new Set()
      const unique = older.filter((one) => {
        const key = `${one.at}|${one.who}|${one.text}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      const slice = unique.slice(-limit)
      return send(res, 200, { day, scope, total: items.length, items: slice, hasMore: unique.length > slice.length })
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
    // 没设口令就不开公网隧道：quick tunnel 的地址谁扫到谁进，等于把门开到整个互联网。
    // 局域网那条不受影响，照常可用。
    if (!opts.secret) {
      tunnel.on = false
      tunnel.lastError = '没设口令，不开公网隧道；先在控制台「接入」里给手机端填一段口令'
      log.warn(`[dsh-an-shore] ${tunnel.lastError}`)
      return
    }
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
    // 每次回调都先确认「我还是现在那个子进程」：stopTunnel 之后旧 child 的 exit 会迟到，
    // 迟到的那一下会清掉新隧道的状态、还会再排一次重连，把刚停掉的隧道又拉起来。
    child.on('error', (error) => {
      if (child !== tunnelChild) return
      tunnel.on = false
      tunnel.lastError = error?.message ?? String(error)
      log.warn(`[dsh-an-shore] cloudflared 起不来：${tunnel.lastError}`)
    })
    child.on('exit', (code) => {
      if (child !== tunnelChild) return
      tunnel.on = false
      tunnelChild = undefined
      if (disposed) return
      tunnel.restarts += 1
      const wait = Math.min(60_000, 3000 * 2 ** (tunnel.restarts - 1))
      tunnel.lastError = `隧道断了（exit ${code ?? '?'}），${Math.round(wait / 1000)} 秒后重连`
      log.warn(`[dsh-an-shore] ${tunnel.lastError}`)
      if (tunnelTimer) clearTimeout(tunnelTimer)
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
          // 只收终态的老结果；还挂着计时器的 job 有人管，别在这里删（删了计时器还在跑）
          for (const [id, job] of jobs) {
            if (job.timer || job.busyTimer) continue
            if (now - job.at > RESULT_KEEP_MS) jobs.delete(id)
          }
          for (const box of inboxes.values()) {
            while (box.items.length && now - box.items[0].at > RESULT_KEEP_MS) box.items.shift()
          }
          for (const [key, one] of unclaimed) if (now - one.at > UNCLAIMED_KEEP_MS) unclaimed.delete(key)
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
    // 在飞的和排队的都要收干净：只清计时器而把 job 留在 jobs/queue 里，
    // 下一次 start 会看到一堆永远「sent」的僵尸，队列也被它们堵着。
    for (const lane of lanes.values()) {
      for (const job of lane.queue) {
        if (job.timer) clearTimeout(job.timer)
        if (job.busyTimer) clearTimeout(job.busyTimer)
        job.status = 'error'
        job.error = '手机端已关闭'
      }
      lane.queue.length = 0
      const inflight = lane.inflight
      if (inflight) {
        if (inflight.timer) clearTimeout(inflight.timer)
        if (inflight.busyTimer) clearTimeout(inflight.busyTimer)
        inflight.status = 'error'
        inflight.error = '手机端已关闭'
        lane.inflight = undefined
      }
    }
    // 已结束的结果留着（页面可能还要取），只清掉挂着计时器的
    for (const job of jobs.values()) {
      if (job.timer) clearTimeout(job.timer)
      if (job.busyTimer) clearTimeout(job.busyTimer)
      job.timer = undefined
      job.busyTimer = undefined
    }
    unclaimed.clear()
    heardElsewhere.clear()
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