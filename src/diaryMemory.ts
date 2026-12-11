import type { AuthorDoc } from './memoryFiles.ts';
import { capOwn } from './self.ts';

const RECENT_DAYS = 24, CATALOG_CHARS = 700, INTRO_CHARS = 18, TITLES_PER_DAY = 3, TITLE_CHARS = 32;
const DIARY_NAME = /^(\d{4}-\d{2}-\d{2})\.(?:md|txt)$/i;
const HEADING = /^ {0,3}#{1,6}[ \t]+/;
const SECTION_TITLE = /^ {0,3}#{2,3}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const DATE_LINE = /^(?:日期[：:]\s*)?\d{4}[-/]\d{2}[-/]\d{2}$/;

function datedDiaries(docs: readonly AuthorDoc[]): { date: string; doc: AuthorDoc }[] {
  const entries = docs.flatMap(doc => {
    const date = doc.kind === 'diary' && doc.timeBasis === 'diaryDate' ? DIARY_NAME.exec(doc.title)?.[1] : undefined;
    return date ? [{ date, doc }] : [];
  });
  return entries.sort((a, b) => b.date.localeCompare(a.date) || a.doc.title.localeCompare(b.doc.title));
}

function diaryLines(content: string): string[] {
  // Markdown headings in fenced examples describe the example, not this diary.
  return content.replace(/^ {0,3}(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?(?:^ {0,3}\1[ \t]*(?:\r?$)|(?![\s\S]))/gm, '\n').split(/\r?\n/);
}

const prose = (line: string) => line.trim() && !HEADING.test(line) && !DATE_LINE.test(line.trim()) && !/^[-*_]{3,}$/.test(line.trim());

export function recentDiaryCatalog(docs: readonly AuthorDoc[], dir: string): string | undefined {
  const rows: string[] = [];
  const seen = new Set<string>();
  for (const { date, doc } of datedDiaries(docs)) {
    if (seen.has(date)) continue;
    const lines = diaryLines(doc.diaryIndex?.body ?? doc.content);
    const titles = lines.flatMap(line => {
      const title = SECTION_TITLE.exec(line)?.[1]?.trim();
      return title && !DATE_LINE.test(title) ? [capOwn(title, TITLE_CHARS).text] : [];
    }).slice(0, TITLES_PER_DAY);
    const intro = titles.length ? titles.join(' / ') : capOwn(lines.find(prose)?.trim() ?? '', INTRO_CHARS).text;
    if (!intro) continue;
    rows.push(`- ${date}：${intro}`);
    seen.add(date);
    if (rows.length === RECENT_DAYS) break;
  }
  if (!rows.length) return undefined;
  const header = `【最近的日记】日记在 ${dir}，想看哪天细节自己用 memory_find 或读文件翻：`;
  const { text, rest } = capOwn([header, ...rows].join('\n'), CATALOG_CHARS);
  if (!rest) return text;
  const lastBreak = text.lastIndexOf('\n');
  return lastBreak > header.length ? text.slice(0, lastBreak) : undefined;
}

export function sampleDiaryMemory(docs: readonly AuthorDoc[], fromDate: string, toDate: string, random: () => number): { date: string; text: string } | undefined {
  const days = datedDiaries(docs).filter(({ date }) => date >= fromDate && date <= toDate);
  if (!days.length) return undefined;
  const start = Math.floor(random() * days.length);
  for (let offset = 0; offset < days.length; offset++) {
    const { date, doc } = days[(start + offset) % days.length]!;
    const paragraphs = diaryLines(doc.diaryIndex?.body ?? doc.content).map(line => prose(line) ? line.trim() : '').join('\n')
      .split(/\n{2,}/).map(paragraph => paragraph.trim()).filter(Boolean);
    const text = paragraphs[Math.floor(random() * paragraphs.length)];
    if (text) return { date, text };
  }
  return undefined;
}
