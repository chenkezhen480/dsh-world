import { OneBotApiError } from './onebot-ws.ts';

export interface QzoneSnapshot { account: string; keys: string[] }
type Call = (action: string, params: Record<string, unknown>) => Promise<unknown>;
const interval = 5 * 60_000;
const page = 20;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('QQ 空间数据格式异常');
  return value as Record<string, unknown>;
}

function id(value: unknown): string {
  if (typeof value === 'string' && value.length && value.length <= 128) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  throw new Error('QQ 空间缺少标识');
}

function rows(value: unknown, limit: number) {
  if (!Array.isArray(value)) throw new Error('QQ 空间缺少列表');
  return value.slice(0, limit).map(record);
}

/** SnowLuma extensions, not standard OneBot. Never retain or forward third-party text. */
export async function readQzone(call: Call): Promise<QzoneSnapshot> {
  const account = id(record(await call('get_login_info', {})).user_id);
  if (!/^[1-9]\d*$/.test(account)) throw new Error('未登录');
  const list = record(await call('get_qzone_msg_list', { pos: 0, num: 3 }));
  const keys = new Set<string>();
  for (const post of rows(list.msglist, 3)) {
    const tid = id(post.tid);
    // Some providers return oldest first. Bound both ends instead of walking the whole archive.
    const tail = Number.isSafeInteger(post.comment_num) ? Number(post.comment_num) - page : 0;
    for (const pos of tail > 0 ? [0, tail] : [0]) {
      const detail = record(await call('get_qzone_msg_detail', { tid, pos, num: page }));
      if (id(detail.tid) !== tid) throw new Error('说说标识不匹配');
      for (const comment of rows(detail.comments, page)) {
        const parent = id(comment.comment_id);
        if (id(comment.uin) !== account) keys.add(JSON.stringify([tid, parent, id(comment.uin), id(comment.time)]));
        for (const reply of rows(comment.replies ?? [], 10)) {
          if (id(reply.uin) !== account) keys.add(JSON.stringify([tid, parent, id(reply.comment_id), id(reply.uin), id(reply.time)]));
        }
      }
    }
  }
  return { account, keys: [...keys] };
}

export function createQzoneWatch(deps: {
  online(): boolean;
  read(active: () => boolean): Promise<QzoneSnapshot>;
  wake(): Promise<boolean>;
  warn(message: string): void;
}) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let account = '';
  let seen = new Set<string>();
  let pending = 0;
  let mark = 0;
  let notice: { mark: string; text: string } | undefined;
  let failures = 0;
  let status = '未开启';

  function schedule(epoch: number, delay: number) {
    timer = setTimeout(() => { void check(epoch); }, delay);
    timer.unref?.();
  }

  async function check(epoch: number) {
    const active = () => epoch === generation && deps.online();
    let delay = interval;
    let paused = false;
    try {
      if (!active()) {
        status = '等待 QQ 上线或解除静默';
        delay = 30_000;
        return;
      }
      const data = await deps.read(active);
      if (!active()) return;
      if (account !== data.account) {
        // First use, restart and account changes must not replay history.
        account = data.account;
        seen = new Set(data.keys);
        pending = 0;
        notice = undefined;
        status = '已建立基线，等待新评论';
      } else {
        for (const key of data.keys) {
          if (!seen.has(key)) pending++;
          seen.delete(key);
          seen.add(key);
        }
        if (seen.size > 2048) seen = new Set([...seen].slice(-2048));
        status = '正在监听';
      }
      if (pending) {
        // Only an idle home receives a generic knock. The event itself belongs in Elsewhere.
        notice = { mark: [generation, mark, pending].join(':'), text: 'QQ 空间近期说说有 ' + pending + ' 条新评论或回复。' };
        let accepted: boolean;
        try { accepted = await deps.wake(); }
        catch {
          // tell() may already have queued the wake before flushing failed. Never replay an ambiguous wake.
          if (epoch !== generation) return;
          pending = 0;
          mark++;
          status = '空间唤醒结果未知，未重发';
          deps.warn(status);
          return;
        }
        if (epoch !== generation) return;
        if (accepted) {
          status = '已通知家会话';
          pending = 0;
          mark++;
        } else status = '有新评论，等待家会话空闲';
      } else notice = undefined;
      failures = 0;
    } catch (error) {
      if (epoch !== generation) return;
      if (error instanceof OneBotApiError && (error.retcode === 1404 || /unknown action|not (?:found|supported)|unsupported|不支持|未实现/i.test(error.message))) {
        paused = true;
        status = '适配器不支持空间读取，已暂停；更换后请重新开启';
        deps.warn(status);
        return;
      }
      delay = Math.min(60 * 60_000, interval * 2 ** Math.min(++failures, 4));
      status = '空间检查或通知失败，' + delay / 60_000 + ' 分钟后重试';
      // OneBot wording may contain signed URLs or private content.
      deps.warn(status);
    } finally {
      if (epoch === generation && !paused) schedule(epoch, delay);
    }
  }

  return {
    restart(enabled: boolean) {
      generation++;
      clearTimeout(timer);
      seen.clear();
      notice = undefined;
      account = '';
      pending = failures = mark = 0;
      status = enabled ? '等待首次检查' : '未开启';
      if (enabled) schedule(generation, 5_000);
    },
    status: () => status,
    news: () => notice && deps.online() ? [{ key: 'qq:qzone', ...notice }] : [],
  };
}
