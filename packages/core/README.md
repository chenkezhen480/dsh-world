# dsh-world-core

Standalone digital-life core for DSH (`dsh-world` core package).

## Included
- **Memory stack**: archive (`archive.sqlite` + daily JSONL), recent memory block + warm cross-session incremental delta sync, notes (`note_add`), diary & cognitive wiki (`认识/`), literal search (`memory_find`, `memory_read`, `wiki_open`), auto-recall triggers, and tool-free compaction (`dsh-world-core/compaction`).
- **World prompt & layered persona**: `world-prompt.md`, layered `persona.md`, self-evolving `我.md`, multi-world switching & workspace scope guard.
- **VA-CfC v4.4.0** uses a Jump-Flow continuous-time CfC (48-dim hidden state, 20,068 params) with pure 4-dim outputs (valence, arousal, unified expression urge, reflection urge) and a 276-param dynamic local nightly adapter (`cfc-adapter-v3`), driving independent reflection and proactive contact (preprint: [Zenodo DOI: 10.5281/zenodo.25276087](https://doi.org/10.5281/zenodo.25276087)). Affect scoring runs inline on the confirmed home model (no local Python or Qwen embedding worker required).
- **`plan-next` life core & album**: self-scheduled alarms, daily plan, evening review, partner contact clock, and local SQLite photo album (`photos/album.sqlite`).
- **Minimal World Console**: 7 core tabs (概览、人设、世界提示词、记录、档案、相册、VA-CfC).
- **Channel registry**: `createChannelRegistry(descriptors)` / `EMPTY_CHANNEL_REGISTRY` (`src/channelRegistry.ts`) lets outer bundles inject external channel labels, aliases, send tools, partner-contact flags, tool-group descriptions, and activity summaries with zero hardcoded channel lists in core.

## Using VA-CfC in 0.9.4

Open the VA-CfC tab in World Console, download the v4.4.0 weights and confirm the provider and model before enabling the feature. Existing v4.0.0 / v4.1.0 / v4.2.0 / v4.3.0 files can stay in place. No local Python or built-in vector model is needed. Legacy `local-qwen` or `cfc.embedding.modelPath` configs automatically fall back to the home model with a console notice (your own local vector services or models are untouched).

With VA-CfC enabled, all sessions (partner chat, proactive wake, solo alarm, and group chat) share one post-turn private observation exit that commits one pulse update without adding pre-reply latency (group chat strips private context and forces `reach_impulse = 0`). Pre-reply preview is disabled by default (`cfc.llm.preview: true` opts in). LLM prompts inject neither mood adjectives nor numeric affect/rhythm levels—only objective context and her own `【最近的念头】`.

During private reflection, the model can finish immediately or follow multiple leads in authorized records. Set `cfc.llm.reflectionMaxCalls` to an integer from 1 to 12 to limit paid requests per reflection. The default is 7 including the final response. All rounds share a 90-second deadline. Only the completed thought updates CfC.

Private observations are appended as **plaintext** to `<DSH_HOME>/worlds/<worldId>/cfc/inner-voice.jsonl` with timestamps and references to archived messages. Completed reflections include the request count in `reflectionCalls`. Set `cfc.diagnosticLog` to `false` to stop new entries. Existing records are retained. See the [upgrade guide](https://github.com/chenkezhen480/dsh-world/blob/dev/CHANGELOG.md#升级前请看) for configuration and migration details.

## Excluded (provided by `dsh-world` full bundle or external plugins)
- External channels & senses: QQ, WeChat, Balcony/Bridge, Computer/CUA, Windows Inbox, Cottage (`dsh-world-room`), Listen (`listen_song` / `dsh-listen`), Mobile companion ([dsh-an-shore](https://github.com/lin12318nnn/dsh-an-shore)), and Memory Starmap video background.

## Data compatibility
Shares `~/.dsh/worlds/<worldId>` seamlessly with `dsh-world`. Do not enable both `dsh-world-core` and `dsh-world` for the same `worldId` simultaneously.
