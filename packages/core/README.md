# dsh-world-core

Standalone digital-life core for DSH (`dsh-world` core package).

## Included
- **Memory stack**: archive (`archive.sqlite` + daily JSONL), recent memory block + warm cross-session incremental delta sync, notes (`note_add`), diary & cognitive wiki (`认识/`), literal search (`memory_find`, `memory_read`, `wiki_open`), auto-recall triggers, and tool-free compaction (`dsh-world-core/compaction`).
- **World prompt & layered persona**: `world-prompt.md`, layered `persona.md`, self-evolving `我.md`, multi-world switching & workspace scope guard.
- **VA-CfC affect engine**: continuous-time Valence-Arousal state, inner-OS observation, proactive thought/expression/recall scheduling, and Qwen3 embedding worker (`assets/cfc/qwen-embedding.py`).
- **`plan-next` life core & album**: self-scheduled alarms, daily plan, evening review, partner contact clock, and local SQLite photo album (`photos/album.sqlite`).
- **Minimal World Console**: 7 core tabs (概览、人设、世界提示词、记录、档案、相册、VA-CfC).

## Excluded (provided by `dsh-world` full bundle or external plugins)
- External channels & senses: QQ, WeChat, Balcony/Bridge, Computer/CUA, Windows Inbox, Cottage (`dsh-world-room`), Listen (`listen_song` / `dsh-listen`), Mobile companion ([dsh-an-shore](https://github.com/lin12318nnn/dsh-an-shore)), and Memory Starmap video background.

## Data compatibility
Shares `~/.dsh/worlds/<worldId>` seamlessly with `dsh-world`. Do not enable both `dsh-world-core` and `dsh-world` for the same `worldId` simultaneously.
