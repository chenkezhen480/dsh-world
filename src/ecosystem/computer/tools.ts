// src/ecosystem/computer/tools.ts
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { AttachmentStore, ImageMediaType } from '@deepseek-ai/dsh-attachment';
import { defineTool, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools';
import { errorText } from 'dsh-world-core/internal/faults';
import { imagesMessage, keepImages, shownImage } from 'dsh-world-core/internal/images';
import { PAGE_KEYS, type Page, type Row } from './browser/page.ts';
import type { Browser } from './browser/browser.ts';
import type { ComputerRecorder } from './procedures/archive.ts';
import type { ProcedureLibrary } from './procedures/library.ts';
import { catalogText } from './procedures/catalog.ts';
import { checkArgs, cut, failureText, fallbackText, noteRun, resultText, runVersions, type Args } from './procedures/run.ts';
import { desktopAdvice, isWebAddress, WEB_ONLY, type Computer, type MessageMap } from './procedures/format.ts';
import type { Desktop, DesktopResult } from './desktop/desktop.ts';
import { holdMs, MAX_HOLD_SECONDS, pressed, type DesktopInput } from './desktop/input.ts';
import type { OfficialCuaToolName } from './cua.ts';

export type OfficialCuaToolSpec = { state: 'ready'; tool: OfficialCuaToolName } | { state: 'starting' };

const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] };
/** What a picture of the partner's computer shows: one window in the background, the whole screen in front. */
const pictured = (screen: boolean) => screen ? '伙伴电脑整个屏幕' : '伙伴电脑上当前窗口';

const DESKTOP_NOTE = 'Inspect the current window screenshot and interact by pixel coordinates. Always inspect the screen before acting.';
const FOCUS_DESKTOP_NOTE = 'Inspect the target window screenshot and interact by pixel coordinates on KDE Wayland; capturing or acting activates that window and moves the pointer. Always inspect the screen before acting.';
const SCREEN_NOTE = 'Inspect the full screen and control the real mouse and keyboard; double-pressing Esc or clicking Stop halts access. Always inspect the screen before acting.';
const DESKTOP_ACTIONS = '看清后再用 click 点、drag 拖、swipe 滑、type 输入、press 按键、scroll 滚动。小字用 zoom 放大后再认。record 录像，stop 停止录像，review 回看。';

const FORMAT_NOTE = `格式不对时保存会被拒绝并说明哪里不对。文件是 JSON：name（操作名，中文也行，不含 / 和 .）、category（分类，比如 wechat、bilibili）、description、params（{名字:{type,required?}}）、steps。步骤各取一种：open｜click（可加 hold：按住的秒数，长按，最多 ${MAX_HOLD_SECONDS} 秒）｜type {into,text}｜press｜wait {text|anchor|url,seconds?}｜check｜extract {list,fields,limit?}｜script（可 return，as 存成值）。锚点 {role?,name?,text?,css?,nth?（从 0 数）}，role、name 用 page_read 里看到的；extract 的字段可以只写 attr，读列表项自己。文字里的 {{参数}} 会代入。会向外发出的步骤标 outward:true。extract 一条都没有、某个字段每条都空、带 as 的 script 结果为空，都算没跑通；本来就可能为空的（比如没有未读）在那一步加 allowEmpty:true。check 最多等 3 秒。在外发前失败时，可以试最近 2 个参数与运行模式相符的旧版本。闹钟回放只试标了 onAlarm:true 的旧版本。任何版本可能已外发时，先核对结果再决定是否重跑。onAlarm:true 表示闹钟前自动跑（不能有必填参数和 outward 步骤）；summary 可用 {{as 名}} 和 {{count}}。messages 把 extract 的字段写进归档：channel、conversationType 写死，其余是 {{字段}} 模板，outgoing 算出 true 表示是你自己说的。\n伙伴电脑上用 desktop 走通的：后台模式写 where:"desktop"，前台模式写 where:"screen"（只能在前台模式下跑）。步骤各取一种：open（程序名或窗口标题，比如「微信」「朋友圈」）｜click {x,y,double?,right?,hold?}｜drag {x,y,x2,y2,right?,hold?}｜swipe {path:[[x,y],…],seconds?}｜type {text,x?,y?}｜press（同 desktop 的按键，可加 hold）｜scroll {direction,x?,y?}｜wait {seconds}。x、y 是 desktop 截图上的像素（desktop 是窗口的截图，screen 是整个屏幕的截图），大小变了会按比例跟着变。回放时步与步之间不停，手动做时等过的地方（点完才弹出的窗口）要写 wait。不能用 onAlarm、summary、messages。跑完会给最后一张截图，自己看做成了没有。`;

/**
 * Her page tools and her catalog: what she learns is found with `computer_use` and run with `procedure_run`, so the tool
 * list stays the same however much she learns. Home only (see `toolRegistry`).
 */
type DesktopAccess = Pick<Desktop, 'act'> & Partial<Pick<Desktop, 'signal'>>;

export function computerTools(deps: { agent: Agent; worldId?: string; browser?: Pick<Browser, 'run'>; library: ProcedureLibrary; recorder: Pick<ComputerRecorder, 'record'>; attachments(): AttachmentStore | undefined; desktop?: DesktopAccess;
  /** Foreground mode is on: the desktop tool works the whole screen through these instead; saved operations still replay through `desktop`. */
  screen?: DesktopAccess;
  /** Whether built-in desktop operates in Windows background mode or Linux KDE focus mode. */
  desktopMode?: 'background' | 'focus';
  /** Present when DSH's official Computer Use owns desktop access instead of the built-in `desktop` tool. */
  officialCua?: OfficialCuaToolSpec }): ToolDefinition[] {
  const run = <T>(work: (page: Page, signal: AbortSignal) => Promise<T>) => {
    if (!deps.browser) throw new Error('我的浏览器目前没打开，要跑网页操作请先在世界控制台开启「我的浏览器」');
    return deps.browser.run(work);
  };
  // Checked before anything is queued, so a bad argument never launches or waits on the browser.
  const whole = (value: unknown, message: string) => { if (!Number.isSafeInteger(value) || (value as number) < 1) throw new Error(message); return value as number; };
  const REF = 'ref 是 page_read 里方括号中的编号（正整数）；无需指定 ref 时请省略可选字段，不要填 0';
  const ref = (value: unknown) => ({ ref: whole(value, REF) });
  const where = (page: Page) => page.brief().then(text => text.split('\n')[0]);
  const live = deps.screen ?? deps.desktop;
  const officialReady = deps.officialCua?.state === 'ready' ? deps.officialCua.tool : undefined;
  const hasDesktop = Boolean(live || officialReady);
  const page: ToolDefinition[] = !deps.browser ? [] : [
    defineTool({ name: 'page_open', description: 'Open an HTTP/HTTPS URL in the dedicated browser (launches it if closed, without using the host mouse or keyboard) and return elements and text like page_read. QR logins are scanned in that window.', parameters: { url: { type: 'string', required: true } }, output,
      execute: async ({ url }) => { if (typeof url !== 'string' || !isWebAddress(url)) throw new Error(WEB_ONLY); return run(async p => { await p.open(url); return p.read(); }); } }),
    defineTool({ name: 'page_read', description: 'Read the current page: one line per interactive element as [ref] role name (valid until navigation), followed by truncated visible text. Pass page to paginate elements or ref to scope into an element.', parameters: { page: { type: 'integer' }, ref: { type: 'integer' } }, output,
      execute: async ({ page: index, ref: scope }) => {
        const options = { ...(index === undefined ? {} : { page: whole(index, 'page 应该是 1 以上的整数；默认第一页请省略 page') }), ...(scope === undefined ? {} : ref(scope)) };
        return run(p => p.read(options));
      } }),
    defineTool({ name: 'page_click', description: `Click an element by its ref from page_read; optionally set hold in seconds for a long press (up to ${MAX_HOLD_SECONDS}s).`, parameters: { ref: { type: 'integer', required: true }, hold: { type: 'number' } }, output,
      execute: async args => {
        const target = ref(args.ref), held = holdMs(args.hold);
        return run(async p => { await p.click(target, held); return `${pressed('点击', args.hold, ` [${args.ref}]`)}现在：${await where(p)}`; });
      } }),
    defineTool({ name: 'page_type', description: 'Type text into the input at ref, replacing any existing content (supports non-ASCII text). Set submit to true to press Enter afterward.', parameters: { ref: { type: 'integer', required: true }, text: { type: 'string', required: true }, submit: { type: 'boolean' } }, output,
      execute: async args => { const target = ref(args.ref); return run(async p => { await p.type(target, args.text); if (args.submit) await p.press('Enter'); return `已输入，现在：${await where(p)}`; }); } }),
    defineTool({ name: 'page_press', description: `Press a key: ${PAGE_KEYS.join(', ')}.`, parameters: { key: { type: 'string', required: true } }, output,
      execute: async ({ key }) => run(async p => { await p.press(key); return `已按 ${key}，现在：${await where(p)}`; }) }),
    defineTool({ name: 'page_scroll', description: 'Scroll roughly one viewport up or down (direction: "up" or "down"); pass ref to scroll inside that element.', parameters: { direction: { type: 'string', required: true }, ref: { type: 'integer' } }, output,
      execute: async args => {
        if (args.direction !== 'up' && args.direction !== 'down') throw new Error('direction 只能是 up 或 down');
        const target = args.ref === undefined ? undefined : ref(args.ref);
        return run(async p => { await p.scroll(args.direction as 'up' | 'down', target); return '已滚动。'; });
      } }),
    defineTool({ name: 'page_wait', description: 'Wait for text to appear (up to seconds, default 10, max 60) or immediately verify an element ref is still present.', parameters: { text: { type: 'string' }, ref: { type: 'integer' }, seconds: { type: 'number' } }, output,
      execute: async ({ text, ref: id, seconds = 10 }) => {
        if (text === undefined && id === undefined) throw new Error('要给 text 或 ref：填写非空文本或 page_read 的正整数编号，不使用的字段请省略');
        if (text !== undefined && (typeof text !== 'string' || !text.trim())) throw new Error('text 不能是空的，若使用 ref，请省略 text');
        const target = id === undefined ? undefined : whole(id, REF);
        if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0 || seconds > 60) throw new Error('seconds 应该大于 0 且不超过 60；默认 10 秒请省略 seconds');
        return run(async (p, signal) => {
          if (target !== undefined) { await p.read({ ref: target }); return `[${target}] 还在。`; }
          await p.wait({ text: text! }, seconds * 1000, signal); return `等到了「${text}」。`;
        });
      } }),
    defineTool({ name: 'page_shot', description: 'Capture a screenshot of the current page and attach it to the next message; use only when text output is unclear.', parameters: {}, output,
      execute: async (_args, context) => {
        const attachments = imageStore();
        await attach(attachments, { data: await run(p => p.shot()), mediaType: 'image/png' }, '我的浏览器.png', '这是我浏览器当前页面的截图。', context);
        return '截图附在下一条消息里。';
      } }),
    defineTool({ name: 'page_eval', description: 'Execute JavaScript in the current browser page (may return a JSON-serializable value; no filesystem access). 10s timeout; output truncated to 2000 chars.', parameters: { script: { type: 'string', required: true } }, output,
      execute: async ({ script }) => run(async p => cut(JSON.stringify(await p.evaluate(script, {})) ?? 'null', 2000)) }),
  ];
  const use = defineTool({ name: 'computer_use', description: hasDesktop ? 'List available computer capabilities, or search saved procedures by app or website.' : 'List available browser or computer tools.', parameters: { target: { type: 'string' } }, output,
    execute: async ({ target }) => !hasDesktop ? modules() : target?.trim() ? catalogText(deps.library, target) : `${modules()}\n${catalogText(deps.library)}` });
  const procedures: ToolDefinition[] = !hasDesktop ? [] : [
    defineTool({ name: 'procedure_run', description: 'Run a saved procedure by path ("category/name") with its declared args. Replays directly without calling the model and reports the failing step if any.', parameters: { path: { type: 'string', required: true }, args: { type: 'object', additionalProperties: true } }, output,
      execute: async ({ path, args }, context) => runStored(path, (args ?? {}) as Record<string, unknown>, context) }),
    // The format is long and only needed when she writes one, so it is handed over on asking rather than sent with every step.
    defineTool({ name: 'procedure_save', description: `Save verified page_* or desktop steps as a reusable procedure for procedure_run (overwrites same path while keeping older versions; stored in ${deps.library.dir}). Pass the full spec in json, or omit json to retrieve the format specification.`, parameters: { json: { type: 'string' } }, output,
      execute: async ({ json }) => {
        if (typeof json !== 'string' || !json.trim()) {
          const officialNote = officialReady ? `\n（注意：当前由 DSH 官方「电脑使用」接管，仅网页操作可直接用 procedure_run 回放；where:"desktop"/"screen" 坐标操作需回退内置模式才可回放，桌面应用经验建议记在 procedure_note 里。）` : '';
          return `操作文件的格式：\n${FORMAT_NOTE}${officialNote}`;
        }
        try {
          const { path, version } = deps.library.save(json);
          const advice = desktopAdvice(deps.library.get(path)!);
          return `已保存 ${path}（第 ${version} 版），可以用 procedure_run 跑了。${advice.length ? `\n先看看这几处：\n${advice.map(line => `- ${line}`).join('\n')}` : ''}`;
        }
        catch (error) { throw new Error(`没有保存：${errorText(error)}（完整格式：不带 json 调一次 procedure_save）`); }
      } }),
    defineTool({ name: 'procedure_note', description: 'Write or replace the guide for a procedure category (app/site names, URLs, aliases used by computer_use, and caveats). Keeps prior versions; max 1000 chars.', parameters: { category: { type: 'string', required: true }, text: { type: 'string', required: true } }, output,
      execute: async ({ category, text }) => {
        try { return `已写好 ${category} 的说明（第 ${deps.library.saveGuide(category, text)} 版）。`; }
        catch (error) { throw new Error(`没有保存：${errorText(error)}`); }
      } }),
  ];
  const desktop: ToolDefinition[] = !live ? [] : [
    defineTool({ name: 'desktop', description: deps.screen ? SCREEN_NOTE : deps.desktopMode === 'focus' ? FOCUS_DESKTOP_NOTE : DESKTOP_NOTE, output, parameters: {
      action: { type: 'string' }, app: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' },
      path: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
      double: { type: 'boolean' }, right: { type: 'boolean' }, hold: { type: 'number' }, text: { type: 'string' }, submit: { type: 'boolean' }, key: { type: 'string' }, direction: { type: 'string' },
      seconds: { type: 'number' }, every: { type: 'number' }, from: { type: 'number' }, to: { type: 'number' }, at: { type: 'number' }, pause: { type: 'boolean' },
    }, execute: async (input, context) => {
      context.signal.throwIfAborted();
      if (input.action === undefined) return (deps.screen ? '先用 shot 看整个屏幕，想切到某个程序时用 open，app 填程序名。' : '先用 open 选窗口，app 填程序名，留空就看看有哪些窗口。用 shot 看当前窗口。') + DESKTOP_ACTIONS;
      if (typeof input.action !== 'string' || !input.action.trim()) throw new Error('action 不能是空的；查看用法请省略 action，执行操作请填写有效 action');
      const result = await live.act(input as DesktopInput);
      if (!result.image) return result.text;
      const { caption } = result.image;
      return await shown(result.image, caption ? '录下的画面.jpg' : '伙伴的电脑.png', caption ?? `这是${pictured(deps.screen !== undefined)}的截图。`, context)
        ? result.text : `${result.text}（宿主图片存储不可用，看不到截图）`;
    } }),
  ];
  return [...page, use, ...procedures, ...desktop];

  /** The modules she can use now; the desktop line follows its switch and mode. */
  function modules(): string {
    const parts: string[] = [];
    if (deps.browser) parts.push('page_*（你自己的浏览器）');
    if (deps.screen) parts.push('desktop（伙伴的电脑，前台模式：整个屏幕，真的鼠标键盘）');
    else if (deps.desktop) {
      parts.push('desktop（伙伴的电脑，KDE Wayland 窗口聚焦模式：截图与操作会把目标窗口提到前台并移动鼠标）');
    } else if (officialReady) {
      parts.push(`${officialReady}（DSH 官方电脑控制，直接调用即可操作桌面应用）`);
    } else if (deps.officialCua?.state === 'starting') {
      parts.push('DSH 官方电脑控制正在启动中，请稍后再试');
    }
    if (hasDesktop) parts.push('procedure_*（学会的操作）');
    return `现在能用：${parts.join('、') || '暂无可用电脑能力'}。`;
  }
  function imageStore(): AttachmentStore {
    const attachments = deps.attachments();
    if (!attachments) throw new Error('宿主图片存储不可用');
    return attachments;
  }
  /** Tool results carry text only, so an image goes to her in the next message. */
  async function attach(attachments: AttachmentStore, image: { data: Buffer; mediaType: ImageMediaType }, name: string, caption: string, context: ToolRunContext): Promise<void> {
    const [attachment] = await keepImages(attachments, [{ data: image.data, mediaType: image.mediaType, name }]);
    context.signal.throwIfAborted();
    context.deferContext(imagesMessage(shownImage(caption, attachment!), deps.worldId));
  }

  /** A picture of something that already happened: a missing image store costs her the picture, never the result. False then. */
  async function shown(image: NonNullable<DesktopResult['image']>, name: string, caption: string, context: ToolRunContext): Promise<boolean> {
    const attachments = deps.attachments();
    if (!attachments) return false;
    await attach(attachments, image, name, caption, context);
    return true;
  }
  /** The picture a run on the partner's computer ended on. */
  async function lastPicture(image: NonNullable<DesktopResult['image']>, where: Computer, context: ToolRunContext): Promise<string> {
    return await shown(image, '伙伴的电脑.png', `这是操作跑完时${pictured(where === 'screen')}的截图。`, context)
      ? '\n最后一张截图附在下一条消息里，看看做成了没有。' : '\n（宿主图片存储不可用，看不到最后的截图）';
  }
  /** Filing what she read must never cost her the read itself, so a failure is a line after the result. */
  async function archiveNote(map: MessageMap, rows: Row[], args: Args): Promise<string> {
    try {
      const archived = await deps.recorder.record(deps.agent, map, rows, args);
      return archived.outOfScope ? '\n（这个会话不在归档范围里，没有记）' : `\n新记进归档 ${archived.written} 条${archived.skipped ? `，跳过 ${archived.skipped} 条缺字段的` : ''}。`;
    } catch (error) { return `\n（没能记进归档：${errorText(error)}）`; }
  }

  /** One of her operations, newest version first, falling back to the ones it replaced. */
  async function runStored(path: string, input: Record<string, unknown>, context: ToolRunContext): Promise<string> {
    const procedure = deps.library.get(path);
    if (!procedure) throw new Error(`没有 ${path} 这个操作，先用 computer_use 看看有哪些`);
    checkArgs(procedure, input);
    const kept = deps.library.kept(path);
    // Each mode replays what was found in it: one window in the background, the whole screen in the foreground.
    const live = procedure.where === 'screen' ? deps.screen : procedure.where === 'desktop' && !deps.screen ? deps.desktop : undefined;
    if (procedure.where !== undefined && !live && officialReady) {
      throw new Error(`${path} 是内置「我用电脑」模式保存的坐标操作（${procedure.where === 'screen' ? '前台' : '后台'}模式），当前已由 DSH 官方「电脑使用」接管。请改用 ${officialReady} 直接操作该应用（原操作文件已保留；若伙伴关闭 DSH 官方「电脑使用」回退到内置模式，它仍可直接回放）。`);
    }
    if (procedure.where === 'desktop' && !live && deps.screen) {
      throw new Error(`${path} 是旧后台模式保存的窗口坐标操作，Windows 老后台模式已移除；请改用 DSH 官方「电脑使用」操作，或在前台模式下重新走通并保存为 where:"screen"（原操作文件已保留）。`);
    }
    if (procedure.where === 'desktop' && !live) throw new Error(`${path} 是在窗口上做的操作（desktop 模式），当前没有可用的窗口模式`);
    if (procedure.where === 'screen' && !live) throw new Error(`${path} 是在整个屏幕上做的操作（前台模式），要请伙伴把「我用电脑」切到「前台」`);
    let outcome, last: DesktopResult['image'];
    // On the desktop every step answers with a picture; the last one is what she checks the run by.
    const hands = live && { act: async (input: DesktopInput) => { const result = await live.act(input); last = result.image ?? last; return result; } };
    const desktopSignal = live?.signal?.();
    try {
      outcome = procedure.where !== undefined
        ? await runVersions(procedure, kept, input, hands!, { signal: desktopSignal ? AbortSignal.any([context.signal, desktopSignal]) : context.signal })
        : await run((p, signal) => runVersions(procedure, kept, input, p, { signal: AbortSignal.any([signal, context.signal]) }));
    } catch (error) { noteRun(deps.library, path, { thrown: error }); throw error; }
    noteRun(deps.library, path, outcome);
    const { result, ran, fallback } = outcome;
    const seen = last && procedure.where ? await lastPicture(last, procedure.where, context) : '';
    if (!result.ok) return failureText(fallback ? `${path}（回退到第 ${fallback.version} 版）` : path, result) + seen;
    if (procedure.where !== undefined) return '做完了。' + (fallback ? `（${fallbackText(fallback)}趁现在用 desktop 把最新版走通再存。）` : '') + (seen || '（没有截图，用 desktop shot 看看结果）');
    // The version that ran declares what it read, and its own arguments are what fill the records.
    const archived = ran.messages && result.rows.length ? await archiveNote(ran.messages, result.rows, checkArgs(ran, input)) : '';
    return resultText(result) + archived + (fallback ? `\n（${fallbackText(fallback)}页面可能改了，或新旧页面并存。趁现在修：用 page_* 看看现在的页面，改好再 procedure_save，新旧页面都要能跑。）` : '');
  }
}
