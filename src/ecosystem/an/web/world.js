/**
 * dsh-world 的运行期事实（只读）。
 *
 * 这里所有路径都只读，不写 DSH 数据目录下任何现存文件：
 *   - life.json    → homeSessionId（她此刻的家会话）
 *   - bridge.json  → 递话口的 origin / sayPath / token
 *
 * bridge.json 每次 DSH 启动都会重写、token 轮换，所以一律「用的时候现读」，
 * 只用一个很短的 TTL 挡住同一轮里的重复读盘。
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** DSH 数据根：环境变量优先，否则 ~/.dsh。本机真数据根可能被 DSH_HOME 指到别处。 */
export function resolveDshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() && existsSync(fromEnv)) return fromEnv.trim()
  return join(homedir(), '.dsh')
}

function readJson(file) {
  try {
    if (!existsSync(file)) return undefined
    const raw = readFileSync(file, 'utf8')
    if (!raw.trim()) return undefined
    const parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw)
    return parsed && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

/** worldId 会被拼进路径，只允许简单标识符。 */
export function validWorldId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id)
}

export function createWorldProbe(dshHome = resolveDshHome()) {
  const cache = new Map()
  const TTL_MS = 1000

  function cached(key, read) {
    const hit = cache.get(key)
    const now = Date.now()
    if (hit && now - hit.at < TTL_MS) return hit.value
    const value = read()
    cache.set(key, { at: now, value })
    return value
  }

  function worldDir(worldId) {
    if (!validWorldId(worldId)) throw new TypeError(`dsh-an-shore: 非法 worldId ${JSON.stringify(worldId)}`)
    return join(dshHome, 'worlds', worldId)
  }

  function homeSessionId(worldId) {
    return cached(`home:${worldId}`, () => {
      const life = readJson(join(worldDir(worldId), 'life.json'))
      const id = life?.homeSessionId
      return typeof id === 'string' && id ? id : undefined
    })
  }

  function bridge(worldId) {
    return cached(`bridge:${worldId}`, () => {
      const file = join(worldDir(worldId), 'bridge.json')
      const info = readJson(file)
      if (!info) return undefined
      const origin = typeof info.origin === 'string' ? info.origin.replace(/\/+$/, '') : undefined
      const sayPath = typeof info.sayPath === 'string' ? info.sayPath : undefined
      const token = typeof info.token === 'string' ? info.token : undefined
      if (!origin || !sayPath || !token) return undefined
      const name = typeof info.name === 'string' ? info.name.trim() || undefined : undefined
      return { file, origin, sayPath, token, name, pid: info.pid, startedAt: info.startedAt }
    })
  }

  return { dshHome, worldDir, homeSessionId, bridge }
}
