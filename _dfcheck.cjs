// 核对 .dockerignore 与 Dockerfile 的一致性，用 node 避免 pwsh 的编码问题
const fs = require('node:fs');
const ign = fs.readFileSync('.dockerignore', 'utf8')
  .split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
const df = fs.readFileSync('Dockerfile', 'utf8');

console.log('dockerignore 规则: ' + ign.join(' | '));

// Dockerfile 里 COPY 的源
const copies = [...df.matchAll(/^COPY\s+(?:--from=\S+\s+)?(.+)$/gm)].map((m) => m[1].trim());
console.log('\nCOPY 指令:');
for (const c of copies) console.log('  ' + c);

// 检查每个 COPY 的源是否被 dockerignore 排掉
console.log('\n逐项检查 COPY 的源是否被忽略:');
for (const c of copies) {
  const parts = c.split(/\s+/);
  const srcs = parts.slice(0, -1);
  for (const s of srcs) {
    if (s.startsWith('--')) continue;
    const hit = ign.find((rule) => s === rule || s.startsWith(rule.replace(/\/$/, '') + '/'));
    console.log('  ' + (hit ? 'IGNORED' : 'ok     ') + '  ' + s + (hit ? '  (规则: ' + hit + ')' : ''));
  }
}

// 关键：COPY . . 会带进什么
console.log('\nCOPY . . 会带进来的顶层条目（按 dockerignore 过滤后）:');
const top = fs.readdirSync('.', { withFileTypes: true });
const kept = [];
for (const e of top) {
  const ignored = ign.some((rule) => e.name === rule || (rule.startsWith('*.') && e.name.endsWith(rule.slice(1))));
  if (!ignored) kept.push(e.name + (e.isDirectory() ? '/' : ''));
}
console.log('  ' + kept.join(', '));
console.log('\n被忽略的顶层条目:');
const gone = top.filter((e) => !kept.includes(e.name + (e.isDirectory() ? '/' : ''))).map((e) => e.name);
console.log('  ' + (gone.join(', ') || '(无)'));
