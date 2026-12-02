// 岸（手机端）的对外接口。核心是 index.js（既有 JS 实现），这里只补类型，便于 dsh-world 的 TS 侧接入。

export interface AnShoreConfig {
  worldId?: string
  worldIds?: string[]
  host?: string
  port?: number
  secret?: string
  busyAfterSec?: number
  replyTimeoutSec?: number
  pageTitle?: string
  tunnel?: string
  cloudflaredPath?: string
}

export interface AnShoreStatus {
  running: boolean
  port: number
  host: string
  secret: string
  worldId: string
  worldIds: string[]
  base: string
  urls: string[]
  publicUrl: string | null
  tunnel: { mode: string; on: boolean; lastError: string | null }
  pageTitle: string
  listen: boolean
  lastError?: string
  queued: number
}

export interface AnShoreDeps {
  ctx?: unknown
  config?: AnShoreConfig
  dshHome?: string
  log?: { info(message: string): void; warn(message: string): void; error(message: string): void }
}

export interface AnShore {
  start(): void
  stop(): void
  status(): AnShoreStatus
}

export function createAnShore(deps: AnShoreDeps): AnShore