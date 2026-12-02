// tsc 只编 .ts，岸（an）的核心是既有 JS：把它的 index.js 和 web/ 资产拷进 lib/ecosystem/an/，
// 这样发布出来的包运行期也能读到页面、头像和小屋补丁。
// 运行时路径按 lib/ecosystem/an/ 解析，所以这里必须保持同样的相对结构。
//
// 不用 cpSync：中文路径 + 目标已存在时它在 Windows 上会崩（0xC0000409）。
// 逐文件 readFileSync/writeFileSync 稳一些。
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const from = join(root, '..', 'src', 'ecosystem', 'an');
const to = join(root, '..', 'lib', 'ecosystem', 'an');

if (!existsSync(from)) {
  console.error('找不到 src/ecosystem/an，跳过');
  process.exit(1);
}

// 清掉上一次的拷贝，免得删掉的文件还留着
if (existsSync(to)) rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });

let count = 0, bytes = 0;
function copyTree(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const a = join(src, entry.name);
    const b = join(dst, entry.name);
    if (entry.isDirectory()) { copyTree(a, b); continue; }
    writeFileSync(b, readFileSync(a));
    count += 1;
    bytes += statSync(a).size;
  }
}

for (const name of ['index.js', 'index.d.ts', 'README.md', '使用说明.md']) {
  const file = join(from, name);
  if (existsSync(file)) { writeFileSync(join(to, name), readFileSync(file)); count += 1; bytes += statSync(file).size; }
}
// web/ 里有 page.html、world.js、room-lite.js、avatar-*.png；pet/ 帧不进仓库，有才拷。
const web = join(from, 'web');
if (existsSync(web)) copyTree(web, join(to, 'web'));

console.log(`岸：已拷 ${count} 个文件到 lib/ecosystem/an（${(bytes / 1024).toFixed(0)} KB）`);
