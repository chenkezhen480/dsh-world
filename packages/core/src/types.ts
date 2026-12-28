import type { OutletConfig } from './outlets.ts';
import type { SessionHeader } from '@deepseek-ai/dsh-session';
import type { SpeakerIdentity } from './channelIdentity.ts';
import type { ChannelRegistry } from './channelRegistry.ts';
import type { MemoryArchiveScope } from './archiveSelection.ts';

export interface WorldConfig {
  worldId: string;
  agentPreset: string;
  timeZone: string;
  /** Archive her current home alone, or ordinary sessions in its workspace (default). */
  archiveScope?: MemoryArchiveScope;
  /** The life line (home session, alarm, tools, console); on by default. */
  life?: boolean;
  /** VA-CfC is managed in the console by default. Explicitly setting experimental to false disables it. */
  cfc?: {
    experimental?: boolean;
    enabled?: boolean;
    observeOnly?: boolean;
    moodPrompt?: boolean;
    innerVoice?: boolean;
    /** Append private inner-voice samples and archive references locally unless explicitly disabled. */
    diagnosticLog?: boolean;
    privateRoute?: { provider: string; model: string; audited: boolean; finalOnly?: boolean };
    /** @deprecated Built-in Qwen embedding scorer was removed; kept so legacy configs still load. */
    embedding?: { modelPath: string; pythonPath?: string };
    proactive?: boolean;
    dream?: { enabled?: boolean };
    llm?: {
      preview?: boolean;
      reasoning?: { observe?: string; reflect?: string; proactive?: string };
      maxTokens?: { observe?: number; reflect?: number };
      observeContextTurns?: number;
      reflectionMaxCalls?: number;
    };
    scorer?: {
      /** @deprecated Built-in 'local-qwen' scorer was removed; runtime always uses 'llm-inline'. */
      type?: 'local-qwen' | 'llm-inline';
      calibration?: 'levels' | 'numeric';
      localQwen?: {
        modelPath?: string;
        pythonPath?: string;
        device?: 'auto' | 'cpu' | 'cuda';
        cpuDtype?: 'float32' | 'bfloat16';
        maxTokens?: number;
        idleTimeoutMinutes?: number;
      };
    };
    engine?: {
      type?: 'va-cfc-v4';
      weightsDir?: string;
    };
    policy?: {
      sleepWindow?: 'follow-life' | [string, string];
      unknownAckTimeoutMinutes?: number;
    };
  };
  /** On the first start in a profile, switch its stock compaction row to the tool-free one (restart to load it); on by default. */
  replaceCompaction?: boolean;
  /** Her diary directory; defaults to `<world>/diary`. */
  diaryDir?: string;
  /** Local HH:MM of the morning wake when no alarm is pending (she set none, or cancelled hers); 09:00 by default. */
  fallbackWakeTime?: string;
  /** Her own 「我」 file, part of the world prompt; defaults to `<world>/room/我.md`, or the `我是谁.md` an older world has. */
  selfFile?: string;
  /** Maximum characters of 「我」 injected into the world prompt. Defaults to 5,000. */
  selfMaxChars?: number;
  wikiCatalogMaxChars?: number;
  /** Her name (home title, notifications, memory labels); TA when unset. */
  companionName?: string;
  /** What she calls her partner in the plugin's own words; 伙伴 when unset. */
  partnerName?: string;
  /** Her layered persona, edited in the world console; defaults to `<world>/persona.md`. */
  personaFile?: string;
  /** The world prompt template; defaults to `<world>/world-prompt.md` when it exists, else the shipped one. */
  worldPromptFile?: string;
  /** The alarm wording template; defaults to `<world>/alarm.md` when it exists, else the shipped one. */
  alarmTemplateFile?: string;
  /** Where replies to bridged words and busy notices go outside DSH. */
  outlets?: OutletConfig[];
  /** Runs the bridge: a local app may hand her partner's words to her home. */
  bridge?: boolean;
  /** Independent balcony WebSocket channel (`src/ecosystem/bridge/balcony.ts`). */
  balcony?: { token?: string; title?: string; contextMessages?: number };
  /** Local audio analysis environment and optional music root. */
  listen?: {
    python?: string; ffmpeg?: string; demucsPython?: string; musicDir?: string;
    adapter?: 'builtin' | 'dsh-listen'; assets?: string; offline?: boolean;
    model?: 'tiny' | 'base' | 'small' | 'medium' | 'large-v3';
  };
  /** Asks npm once a day whether a newer release is out, for the console (default on); false sends nothing. */
  updateCheck?: boolean;
  /** Anonymous aggregate usage telemetry (default on / opt-out); false disables sending completely. */
  telemetry?: { enabled?: boolean };
  /** Built-in album tool group (`keep_photo` / `list_photos` / `forget_photo`); on by default. Existing saved photos stay untouched when disabled. */
  photos?: { enabled?: boolean };
  /** QQ straight to OneBot: no qq-bridge process, the plugin owns the sockets, the sessions and the state. */
  qqNative?: { wsUrl?: string; accessToken?: string; allowPrivate?: string[]; ownerQQ?: string; allowGroups?: string[]; autoReply?: boolean; batchQuietMs?: number; replyTimeoutMs?: number; contextMessages?: number; bindHomeSession?: 'owner' | 'all' | 'none' | '';
    /** 群里什么时候接话：mention 只接被叫到的（被 @ / 被引用她的话 / 命中关键词），all 每句都接。 */
    groupTrigger?: 'mention' | 'all';
    /** 每个群自己的规矩，键是群号；没写的群照 groupTrigger 走。 */
    groupTriggers?: Record<string, 'mention' | 'all'>;
    /** 群里命中这些词也算在叫她。 */
    groupKeywords?: string[];
    /** 只停嘴不停耳：这个时间（ISO）之前照收、照记上下文，但一句都不回；到点自己醒。空着就是没静默。 */
    mutedUntil?: string;
    /** 她自己在「自己的时间」里开的那轮（闹钟、世界线），说完要不要把那段话推到 ownerQQ。默认推。 */
    forwardOwn?: boolean;
    /** 群里主人（显式配置的 ownerQQ）说话时不用 @ 也必接。默认关。 */
    ownerAlwaysReply?: boolean;
    /** 回复按句末标点拆成多条短消息发（屏蔽代码块与 URL，短句合并，上限 12 条）。默认关。 */
    splitSentences?: boolean;
    /** 白名单号码的备注（比如 { "100100100": "小林" }），只影响面板显示，不参与任何判定。 */
    aliases?: Record<string, string>;
    /** Legacy balcony settings, read only during migration. */
    bridge?: { port?: number; token?: string; title?: string; contextMessages?: number };
  };
  /** Telegram: getUpdates long polling straight to the Bot API (v6 §5). `enabled` is the allow layer; the console's runtime switch is `telegramEnabled` in world.json. */
  telegram?: {
    enabled?: boolean;
    botToken?: string;
    allowUsers?: string[];
    ownerTelegramId?: string;
    allowGroups?: string[];
    autoReply?: boolean;
    forwardOwn?: boolean;
    contextMessages?: number;
    batchQuietMs?: number;
    groupTrigger?: 'mention' | 'all';
    groupTriggers?: Record<string, 'mention' | 'all'>;
    groupKeywords?: string[];
    mutedUntil?: string;
    bindHomeSession?: 'owner' | 'all' | 'none' | '';
  };
  /** Run the Windows adapter for as long as the WeChat module runs; naming both parameters here is the standing permission for it to send (`--allow-send`). */
  wechatAdapter?: { python?: string; config?: string };
  /** Names besides this machine the console and the bridge answer to (a LAN address or domain behind a reverse proxy). */
  allowedHosts?: string[];
  // 外面那个 qq-bridge 进程在 2026-10-27 拆掉了，它的五个配置键（qqBridgeDir/Port/Node/AutoStart/
  // BindHomeSession）一起没了：QQ 现在由 qqNative 自己直连 OneBot。
}
export interface DeliveryState { status: 'pending' | 'sent' | 'uncertain' | 'failed'; confirmed: number; total: number }
export interface ConversationRecord extends Partial<SpeakerIdentity> {
  schemaVersion: 1;
  worldId: string;
  recordId: string;
  sourceSessionId: string;
  sourceMessageId: string;
  sourceSeq: number;
  turnId: string;
  role: 'user' | 'assistant';
  occurredAt: string;
  sentAt?: string;
  content: string;
  status: 'complete' | 'interrupted';
  wechatDelivery?: DeliveryState;
  delivery?: DeliveryState;
}
export interface ArchiveScope {
  worldId: string;
  header: SessionHeader;
  inheritedEventCount: number;
  turn: number;
  reviewOnlyTurn?: boolean;
  channels?: ChannelRegistry;
}
export interface ArchiveCursor {
  date: string;
  occurredAt: string;
  recordId: string;
  maxSequence: number;
}
export interface PageQuery {
  before?: ArchiveCursor;
  limit: number;
}
export interface RecordPage {
  records: ConversationRecord[];
  nextCursor?: ArchiveCursor;
}
export interface ConversationTurn {
  turnId: string;
  occurredAt: string;
  messages: ConversationRecord[];
}
export interface ArchiveReader {
  readPage(query: PageQuery): Promise<RecordPage>;
  readTurn(turnId: string, afterSeq?: number, limit?: number): Promise<ConversationRecord[]>;
}
