#!/usr/bin/env node
// Portable DSH session slimmer CLI (Windows / macOS / Linux).
// Usage: node scripts/slim-home.mjs [sessionId] [--analyze] [--force] [--threshold-mb N] [--dsh-home <dir>]
import {
  analyzeSessionFile,
  discoverDefaultWorld,
  discoverSessionLog,
  listWorldSessions,
  resolveDshHomeDir,
  slimSessionFile,
} from '../lib/sessionSlim.js';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log('用法: node scripts/slim-home.mjs [sessionId] [--analyze] [--force] [--threshold-mb N] [--dsh-home <dir>]');
  process.exit(0);
}

function argValue(flag) {
  const idx = args.indexOf(flag);
  return idx !== -1 ? args[idx + 1] : undefined;
}

const analyzeOnly = args.includes('--analyze');
const force = args.includes('--force');
const thresholdRaw = argValue('--threshold-mb');
const thresholdMB = thresholdRaw !== undefined ? Number(thresholdRaw) : 80;
if (!Number.isFinite(thresholdMB) || thresholdMB < 1) {
  console.error('--threshold-mb 必须是正数');
  process.exit(2);
}

const explicitHome = argValue('--dsh-home');
const dshHome = resolveDshHomeDir({ explicitHome });
const world = discoverDefaultWorld(dshHome);

const valueIndexes = new Set();
for (const flag of ['--threshold-mb', '--dsh-home']) {
  const idx = args.indexOf(flag);
  if (idx !== -1) {
    valueIndexes.add(idx);
    valueIndexes.add(idx + 1);
  }
}
const explicitSession = args.find((a, i) => !a.startsWith('--') && !valueIndexes.has(i));

let targetId = explicitSession || world?.homeSessionId;
let found = targetId ? discoverSessionLog(dshHome, targetId) : null;

if (!found && !explicitSession) {
  const all = listWorldSessions(dshHome, {});
  if (all.length) {
    targetId = all[0].sessionId;
    found = { filePath: all[0].filePath, sizeBytes: all[0].sizeBytes };
  }
}

if (!found) {
  console.error(`在 ${dshHome} 下找不到可操作的会话日志文件`);
  process.exit(1);
}

const mb = (bytes) => `${(bytes / 1048576).toFixed(2)} MB`;

if (analyzeOnly) {
  const report = await analyzeSessionFile(found.filePath, { sessionId: targetId });
  console.log(`会话分析：${report.sessionId}`);
  console.log(`  文件路径：${report.filePath}`);
  console.log(`  当前总体积：${mb(report.sizeBytes)}（解压 ${mb(report.uncompressedBytes)}，${report.lines} 行 / ${report.frames} 帧）`);
  console.log(`  预计可瘦身：约可省 ${mb(report.estimatedReclaimableCompressedBytes)}（精确释放解压 ${mb(report.reclaimableUncompressedBytes)}）`);
  console.log(`    - 旧工具定义 (request/header)：${report.requestHeader.hollowableCount} / ${report.requestHeader.totalCount} 条`);
  console.log(`    - 旧系统提示词 (system/message)：${report.systemMessage.hollowableCount} / ${report.systemMessage.totalCount} 条`);
  process.exit(0);
}

const backupDir = world?.worldDir ? join(world.worldDir, 'session-backups') : join(dshHome, 'session-backups');
const res = slimSessionFile(found.filePath, {
  sessionId: targetId || 'session',
  backupDir,
  maxBackups: 2,
  thresholdMB,
  force,
});

if (res.status === 'skipped') {
  console.log(`跳过：${res.reason === 'below-threshold' ? `当前仅 ${mb(res.beforeBytes)}，低于阈值 ${thresholdMB} MB（加 --force 可强制执行）` : '当前已是最瘦状态'}`);
} else {
  console.log(`瘦身完成：${res.sessionId}`);
  console.log(`  文件路径：${res.filePath}`);
  console.log(`  压缩体积：${mb(res.beforeBytes)} -> ${mb(res.afterBytes)}`);
  console.log(`  解压体积：${mb(res.beforeUncompressedBytes)} -> ${mb(res.afterUncompressedBytes)}`);
  console.log(`  掏空旧请求头：${res.hollowedRequestHeaders} 条 | 清空旧系统消息：${res.hollowedSystemMessages} 条`);
  console.log(`  校验通过：${res.frames} 帧，${res.lines} 行`);
  if (res.backupPath) console.log(`  备份位置：${res.backupPath}`);
}
