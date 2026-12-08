declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'agent-preset/selected': { agentPreset: string };
  }
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap { compaction: true; }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** `scope`: the archive scope the block was read under; a block without it predates 0.8.1 and is read again. */
    'dsh-world-history': { kind: 'dsh-world-history'; form: 'recall'; worldId?: string; scope?: string };
    'dsh-world-summary-input': { kind: 'dsh-world-summary-input' };
    'dsh-world-life': { kind: 'dsh-world-life'; alarmWake?: true; quietWake?: true; wakeClosing?: true; reviewWake?: true; reflection?: true };
    /** 她在 mood.md 里写的心情值（0.8.4 起不再有）：快照，不是谁说的话，不进归档；旧会话里留着的压缩时清掉。 */
    'dsh-world-mood': { kind: 'dsh-world-mood'; form: 'snapshot'; worldId: string };
    /** 别处的动静：她不在场的地方攒下多少条、最后是谁，只是事实，不是谁说的话，不进归档。 */
    'dsh-world-elsewhere': { kind: 'dsh-world-elsewhere'; form: 'notice'; worldId: string };
    /** 控制台设置的提示，放在对方开口的每轮首步。 */
    'dsh-world-turn-prompt': { kind: 'dsh-world-turn-prompt'; form: 'notice'; worldId: string };
    /** 他每次说话前的一句提醒：笔记里没有的去长期记忆里找。插件说的，不是谁说的话，不进归档，压缩时清掉。 */
    'dsh-world-look-back': { kind: 'dsh-world-look-back'; form: 'notice'; worldId: string };
    'dsh-world-channel-context': { kind: 'dsh-world-channel-context'; form: 'recall'; worldId?: string; forMessageId?: import('@deepseek-ai/dsh-llm').MessageId };
    /** 门外有程序敲了一下门（阳台那条线）：「外面有人等着」，不是谁发来的话。 */
    'dsh-world-outside': { kind: 'dsh-world-outside'; form: 'ring' };
    /** QQ 的一轮完成了却没说出能发的话：提醒她对方还在等，不是谁发来的话，不进归档。 */
    'dsh-world-reply-nudge': { kind: 'dsh-world-reply-nudge' };
    /** 伙伴在控制台请她把新版自带的提示词融进自己的模板：插件转达的请求，不是谁说的话，不进归档。 */
    'dsh-world-prompt-merge': { kind: 'dsh-world-prompt-merge' };
  }
}
export {};
