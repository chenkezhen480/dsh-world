// src/ecosystem/computer/desktop/actions.ts
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { errorText } from 'dsh-world-core/internal/faults';
import { desktopKey, DRAG_MS, DRAG_PAUSE_MS, dragged, holdMs, MAX_SWIPE_POINTS, NOTCHES, pressed, SWIPE_PAUSE_MS, swipeMs, type DesktopInput, type Point } from './input.ts';
import type { DesktopResult } from './turns.ts';

/** The screenshot's long edge; her coordinates are in this image's pixels and are mapped back to real ones. */
const IMAGE_EDGE = 1280;
/** A zoomed part is enlarged at most this many times, past which it only gets blurrier. */
const ZOOM_GROW = 4;
/** How long a program has to repaint after input before the next picture. */
export const SETTLE_MS = 400;

/**
 * What the helper is asked to picture: a part (all of it when `w` is 0), fitted to `edge`, with her last input marked:
 * `marks` is x, y pairs on the pictured area, one for a click, the whole path for a drag or a swipe, none otherwise.
 */
export interface Framing { file: string; edge: number; grow: number; x: number; y: number; w: number; h: number; marks: number[] }
/** How a mode sends input. Positions are real pixels: the window's client area in the background, the screen in front. */
export interface Input {
  click(at: Point, how: { right: boolean; count: number; hold: number }, foreground?: number): Promise<unknown>;
  /** Pressed at the first point, `pause` there, through the rest in `ms`, let go at the last: a drag or a swipe. */
  stroke(points: Point[], how: { right: boolean; pause: number; ms: number }, foreground?: number): Promise<unknown>;
  type(text: string, how: { at: Point | undefined; submit: boolean; foreground: number | undefined }, check: () => void): Promise<unknown>;
  /** Without `hold`, a plain stroke. */
  key(key: { vk: number; modifiers: number[] }, hold?: number, foreground?: number): Promise<unknown>;
  scroll(at: Point, up: number, right: number, foreground?: number): Promise<unknown>;
}
/**
 * The last picture she was given: how many real pixels one of its pixels is, its size, where it starts, its print, and
 * the window that was in front when it was taken (where that can change under her).
 */
interface View { scale: number; width: number; height: number; left: number; top: number; print: string; front?: number }
type Action = (input: DesktopInput, check: () => void) => Promise<DesktopResult>;

/**
 * What she does with what she sees, the same in both modes: she is given a picture and acts by its pixels, and every
 * action is answered with a fresh picture, so a wrong click is caught by her, not assumed fine. A mode says how it
 * pictures (`picture`) and how it sends input (`input`).
 */
export function createActions(deps: {
  input: Input;
  /** Pictures what she is on into `framing.file`; `also` is said after the picture. Throws when nothing can be pictured. */
  picture(framing: Framing): Promise<{ shot: Record<string, unknown>; also?: string }>;
  /** What a picture is of, as she is told it (`微信 `, `整个屏幕`), asked once it is taken. */
  subject(): string;
  /** Throws, before her pixels are read, when she has nothing to act on. */
  ready?(): void;
  /** Why her pixels mean nothing yet. */
  unseen: string;
  /** Said when a held press or a drag left the picture exactly as it was, in a mode where that may mean it was never felt. */
  unmoved?: string;
  /**
   * The window in front now, where input goes to whatever is in front (the whole screen). One other than when she last
   * looked means her picture is stale: the partner typing in another window took the front, and her clicks then landed
   * there while she took them for not working.
   */
  front?(): Promise<{ hwnd: number; title?: string }>;
  /** Names the temporary picture files. */
  kind: string;
  settleMs: number;
}) {
  let view: View | undefined, shots = 0;

  async function take(region?: { x: number; y: number; w: number; h: number }, marks: Point[] = []) {
    const file = join(tmpdir(), `dsh-world-${deps.kind}-${process.pid}-${++shots}.png`);
    try {
      const { shot, also = '' } = await deps.picture({ file, edge: IMAGE_EDGE, grow: region ? ZOOM_GROW : 1, ...(region ?? { x: 0, y: 0, w: 0, h: 0 }), marks: marks.flatMap(mark => [mark.x, mark.y]) });
      const foreground = typeof shot.foreground === 'number' && shot.foreground > 0 ? shot.foreground : undefined;
      return { data: readFileSync(file), width: Number(shot.width), height: Number(shot.height), clientWidth: Number(shot.clientWidth), left: Number(shot.left ?? 0), top: Number(shot.top ?? 0), print: String(shot.print ?? ''), foreground, also };
    } finally { rmSync(file, { force: true }); }
  }
  /** A picture pixel to a real one (`local` is on the pictured area itself); outside the picture is refused, it would land somewhere she never saw. */
  function at(x: unknown, y: unknown): { real: Point; local: Point } {
    deps.ready?.();
    if (!view) throw new Error(deps.unseen);
    if (typeof x !== 'number' || typeof y !== 'number') throw new Error('要给 x、y（截图上的像素）');
    if (x < 0 || y < 0 || x > view.width || y > view.height) throw new Error(`x、y 要在截图里面（${view.width}×${view.height}）`);
    const local = { x: Math.round(x * view.scale), y: Math.round(y * view.scale) };
    return { local, real: { x: local.x + view.left, y: local.y + view.top } };
  }
  /** `before`: the print of the picture a held press or a drag started from, to tell her when nothing at all changed. */
  async function shot(said = '', marks: Point[] = [], before?: string): Promise<DesktopResult> {
    if (deps.front) view = undefined;
    const taken = await take(undefined, marks);
    const front = taken.foreground;
    if (deps.front && front === undefined) throw new Error('截图时最前面的窗口换了，先 desktop shot 看看现在的样子');
    view = { scale: taken.clientWidth / taken.width, width: taken.width, height: taken.height, left: taken.left, top: taken.top, print: taken.print, ...(front === undefined ? {} : { front }) };
    if (deps.unmoved && before && taken.print === before) said += deps.unmoved;
    if (marks.length === 1) said += '图上的红圈是刚才点到的地方，没点中就看偏了多少，改了再点。';
    if (marks.length > 1) said += '图上的红线是刚才的路线：圆圈是按下的地方，十字是松开的地方；起点没按在要拖的东西上，就看偏了多少，改了再来。';
    return { text: `${said}${deps.subject()}的截图附在下一条消息里（${taken.width}×${taken.height}）。按图上的像素用 desktop click 带 x、y；字太小就 desktop zoom。${taken.also}`, image: { data: taken.data, mediaType: 'image/png' } };
  }
  /** After acting she sees the result; `held` is a press held down or dragged. */
  async function after(done: string, marks: Point[] = [], held = false): Promise<DesktopResult> {
    const before = held ? view?.print : undefined;
    await pause(deps.settleMs);
    return shot(done, marks, before);
  }
  /** Checked just before her input is sent, once it is known to be well formed: what she saw must still be in front. */
  async function stillInFront(): Promise<number | undefined> {
    if (!deps.front) return;
    if (view?.front === undefined) throw new Error(deps.unseen);
    const now = await deps.front();
    if (now.hwnd === view.front) return view.front;
    view = undefined;
    throw new Error(`最前面的窗口换成了「${now.title || '别的窗口'}」，刚才那张截图已经不是现在的样子，这一下没做。先 desktop shot 看看现在的样子；可能是伙伴在用电脑，要接着操作原来的程序就 desktop open 它，会把伙伴正在用的窗口挤到后面。`);
  }
  /** [x, y] points on her picture, as she gives them for a swipe. */
  function path(points: unknown): { real: Point; local: Point }[] {
    if (!Array.isArray(points) || points.length < 2 || points.length > MAX_SWIPE_POINTS || !points.every(point => Array.isArray(point) && point.length === 2)) {
      throw new Error(`path 是一串 [x, y]（截图上的像素），从按下的地方经过每个点到松开的地方，2 到 ${MAX_SWIPE_POINTS} 个点`);
    }
    return points.map(([x, y]) => at(x, y));
  }
  const length = (points: number[][]) => points.slice(1).reduce((sum, [x, y], i) => sum + Math.hypot(x! - points[i]![0]!, y! - points[i]![1]!), 0);

  const run = {
    shot: () => shot(),
    click: async (input, check) => {
      const { real, local } = at(input.x, input.y), hold = holdMs(input.hold);
      const front = await stillInFront();
      check();
      await deps.input.click(real, { right: input.right === true, count: input.double ? 2 : 1, hold }, front);
      return after(pressed('点击', input.hold), [local], hold > 0);
    },
    drag: async (input, check) => {
      const from = at(input.x, input.y), to = at(input.x2, input.y2), hold = holdMs(input.hold);
      const front = await stillInFront();
      check();
      await deps.input.stroke([from.real, to.real], { right: input.right === true, pause: hold || DRAG_PAUSE_MS, ms: DRAG_MS }, front);
      return after(dragged(input.hold), [from.local, to.local], true);
    },
    swipe: async (input, check) => {
      const points = path(input.path), ms = swipeMs(input.seconds, length(input.path!));
      const front = await stillInFront();
      check();
      await deps.input.stroke(points.map(point => point.real), { right: input.right === true, pause: SWIPE_PAUSE_MS, ms }, front);
      return after('已滑过去。', points.map(point => point.local), true);
    },
    type: async (input, check) => {
      if (typeof input.text !== 'string' || !input.text) throw new Error('text 不能是空的');
      const point = input.x !== undefined || input.y !== undefined ? at(input.x, input.y) : undefined;
      const foreground = await stillInFront();
      check();
      await deps.input.type(input.text, { at: point?.real, submit: input.submit === true, foreground }, check);
      return after(input.submit ? '已输入并回车。' : '已输入。', point ? [point.local] : []);
    },
    press: async (input, check) => {
      const key = desktopKey(String(input.key ?? '')), hold = holdMs(input.hold);
      const front = await stillInFront();
      check();
      await deps.input.key(key, hold, front);
      return after(pressed(`按 ${input.key}`, input.hold), [], hold > 0);
    },
    scroll: async (input, check) => {
      const step = { up: [NOTCHES, 0], down: [-NOTCHES, 0], left: [0, -NOTCHES], right: [0, NOTCHES] }[String(input.direction)];
      if (!step) throw new Error('direction 只能是 up、down、left 或 right');
      deps.ready?.();
      if (!view) throw new Error(deps.unseen);
      const point = input.x === undefined && input.y === undefined ? at(view.width / 2, view.height / 2) : at(input.x, input.y);
      const front = await stillInFront();
      check();
      await deps.input.scroll(point.real, step[0]!, step[1]!, front);
      return after('已滚动。');
    },
    zoom: async input => {
      const from = at(input.x, input.y).local, to = at(input.x2, input.y2).local;
      if (!(to.x > from.x && to.y > from.y)) throw new Error('zoom 要给左上角 x、y 和右下角 x2、y2（截图上的像素）');
      const part = await take({ x: from.x, y: from.y, w: to.x - from.x, h: to.y - from.y });
      return { text: '放大的局部附在下一条消息里；在它上面量的坐标不能直接点，回到整张截图上点。', image: { data: part.data, mediaType: 'image/png' } };
    },
  } satisfies Record<string, Action>;

  return {
    run, shot, after,
    /** What she saw no longer holds (another window, or none): her pixels mean nothing until the next picture. */
    forget(): void { view = undefined; },
  };
}

/**
 * The sign the partner sees while she acts: a banner the program words (never her text) over `target()`, the window
 * she is on or 0 for the whole screen; nothing while she is on nothing yet. One that cannot be drawn is said in the
 * console's health, never a failed action of hers.
 */
export function createSign(deps: { call(op: string, args: Record<string, unknown>): Promise<unknown>; target(): number | undefined; companion?(): string; signFault?(text: string | undefined): void }) {
  return async (show: boolean): Promise<void> => {
    const hwnd = deps.target();
    if (!deps.companion || (show && hwnd === undefined)) return;
    try {
      await deps.call('sign', show ? { show: true, hwnd, text: `${deps.companion()}正在操作`, hint: '连按两下 Esc 停下', stop: '停下', stopped: '已停下' } : { show: false });
      deps.signFault?.(undefined);
    } catch (error) { deps.signFault?.(`她操作时的提示没能显示：${errorText(error)}`); }
  };
}
