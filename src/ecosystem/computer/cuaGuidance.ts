/*
 * Locally maintained guidance adapted from DeepSeek Harness dsh-v0.3.0-rc.1:
 * packages/experimental/cua/src/guidance.ts and the Windows/macOS guidance.
 * No host prompt assembly or installed bridge path is imported.
 *
 * MIT License
 * 
 * Copyright (c) 2026 DeepSeek
 * 
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * 
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * 
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import type { Agent } from '@deepseek-ai/dsh-agent';
import { officialCuaToolFor } from './cua.ts';

const RAW_GUIDANCE = [
  '# 官方电脑控制（cua）',
  '操作桌面应用时直接按 cua 工具自身 schema 调用（先用 getCapabilities 确认权限与可用能力，用 getApp 选应用、用返回的 windowId 选窗口）。',
  '优先走后台/低打扰路径（先无障碍树与 invoke，再考虑前台或系统输入）；动作返回只代表已派发，改后重新观察，不盲目重放不确定输入。',
  '遇锁屏、拒绝/撤销授权或 USER_ACTIVE 就立刻停下，不要绕过或换驱动强推；按下的键鼠用完立即抬起。',
].join('\n');

const PROGRAM_GUIDANCE = [
  '# 官方电脑控制（cua_run_code）',
  '操作桌面应用时在 cua_run_code 内使用全局 cua 对象与 inspect(...)；具体方法签名以工具自身 schema 与 cua.getCapabilities() 为准（其它会话工具在 cua_run_code 外直接调用）。',
  '优先走后台/低打扰路径（先无障碍树与 invoke，需要前台或系统键鼠时先说明再操作）；动作返回只代表已派发，改后重新观察，不盲目重放不确定输入。',
  '遇锁屏、拒绝/撤销授权或 USER_ACTIVE 就立刻停下，不要绕过或换驱动强推；按下的键鼠用完立即抬起。',
].join('\n');

/** Only the tool actually registered for this agent gets instructions. */
export function localCuaGuidance(agent: Agent): string | undefined {
  const tool = officialCuaToolFor(agent);
  return tool === 'cua_run_code' ? PROGRAM_GUIDANCE : tool === 'cua' ? RAW_GUIDANCE : undefined;
}
