import { TOOL_FIND_LIMIT } from '../memory.ts';
import type { ReflectionRoom } from './reflection.ts';

interface Entry {
  id: number;
  ref: string;
  text?: string;
  offset?: number;
}

// IDs last for one reflection. Only this host-side table holds refs and cursors.
export function createReflectionMemory(room: Pick<ReflectionRoom, 'memory' | 'excerpt'>,
  excluded: ReadonlySet<string>, check: () => void) {
  const entries: Entry[] = [];
  const cursors = new Map<string, string | undefined>();
  let selected: Entry | undefined;

  function register(ref: string) {
    const entry: Entry = { id: entries.length + 1, ref, offset: 0 };
    entries.push(entry);
    return entry;
  }

  function assertAccess() {
    check();
    if (entries.some(entry => !room.excerpt(entry.ref))) throw new Error('Memory revoked');
  }

  function initial(ref: string | null) {
    if (!ref || excluded.has(ref)) return;
    const text = room.excerpt(ref);
    if (!text) return;
    selected = register(ref);
    selected.text = text;
    return { id: selected.id, text };
  }

  async function find(raw: unknown) {
    if (typeof raw !== 'string' || !raw.trim() || [...raw].length > 64) throw new Error('Invalid memory query');
    const query = raw.trim();
    const cursor = cursors.get(query);
    if (cursors.has(query) && !cursor) return { query, items: [], more: false };
    const page = await room.memory.find({ query, kinds: ['conversation', 'diary', 'wiki'], limit: TOOL_FIND_LIMIT, cursor });
    check();
    cursors.set(query, page.nextCursor);
    const items = page.items.flatMap(item => {
      if (excluded.has(item.ref) || !room.excerpt(item.ref)) return [];
      const { id } = entries.find(e => e.ref === item.ref) ?? register(item.ref);
      return [{ id, kind: item.kind, title: item.title, date: item.time, text: item.excerpt.slice(0, 80) }];
    });
    return { query, items, more: !!page.nextCursor };
  }

  function resolve(id: unknown) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || !entries[id - 1]) throw new Error('Invalid memory choice');
    return entries[id - 1]!;
  }

  async function read(id: unknown) {
    const entry = resolve(id);
    if (entry.offset === undefined) throw new Error('Memory already read');
    const record = await room.memory.read({ ref: entry.ref, offset: entry.offset, limit: 480 });
    check();
    if (record.ref !== entry.ref || !room.excerpt(entry.ref)) throw new Error('Memory revoked');
    entry.offset = record.nextOffset;
    entry.text = record.content;
    selected = entry;
    return { id: entry.id, text: entry.text, more: entry.offset !== undefined };
  }

  function finish(id: unknown) {
    const focus = id === null ? undefined : id === undefined ? selected : resolve(id);
    if (focus && focus.text === undefined) throw new Error('Memory not opened');
    return { ref: focus?.ref ?? null, text: focus?.text, memoryRefs: entries.map(entry => entry.ref) };
  }

  return {
    initial, assertAccess, find, read, finish,
    readable: () => entries.filter(e => e.offset !== undefined).map(e => e.id),
    opened: () => entries.filter(e => e.text !== undefined).map(e => e.id),
  };
}
