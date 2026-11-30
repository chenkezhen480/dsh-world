// 把 src/*.webm（264x314、自带 alpha 的源）导成逐帧透明 WebP，给 page.html 右下角的小人轮播用。
// 用法：node export-frames.cjs [动作...]   不带参数=全部 30 个，并行跑。
//
// 为什么是帧序列：这个 WebView 解不出 VP9 的 alpha，页面逐像素抠黑底太贵（掉帧）。
// 导出时就把透明算好，页面只 drawImage。为什么 WebP 不是 PNG：PNG 一帧 94KB，WebP 一帧 ~13KB。
//
// 改了帧数/帧率/内容，要同步改 page.html 的 PET_FPS / PET_FRAMES，并把 PET_VERSION 加一。

const { spawn, execFileSync } = require('node:child_process');
const { rmSync, mkdirSync, readdirSync, statSync } = require('node:fs');
const { join } = require('node:path');

const SRC = join(__dirname, 'src');
const OUT = join(__dirname, '..', '..', 'web', 'pet');
const ALL = ['idle', 'thinking', 'sleep', 'wave', 'shy', 'jump', 'tickle', 'angry',
  'startled', 'mirror', 'cat', 'balloon', 'flower', 'dance', 'swing', 'maid',
  'whalebubble', 'bluewhale', 'tailslap', 'stretch', 'yawn', 'lookaround', 'hum',
  'float', 'spin', 'mutter', 'celebrate', 'doze', 'curtsey', 'ghost', 'lion'];
const FPS = 12;
const FRAMES = 60;        // 5 秒；反应动作够播，体积可控（30 个约 23MB）
const QUALITY = 58;
const W = 264, H = 314;

const names = process.argv.slice(2).length ? process.argv.slice(2) : ALL;
for (const name of names) if (!ALL.includes(name)) { console.error('不认识的动作：' + name); process.exit(1); }

// 背景 alpha 实测是 1/255 而不是 0，归零；人物边缘 2~19 的柔边原样留着
const FILTER = `fps=${FPS},format=bgra,lutrgb=a='if(eq(val,1),0,val)'`;

function exportOne(name) {
  const dir = join(OUT, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', ['-y', '-v', 'error', '-c:v', 'libvpx-vp9', '-i', join(SRC, name + '.webm'),
      '-vf', FILTER, '-frames:v', String(FRAMES),
      '-c:v', 'libwebp', '-lossless', '0', '-quality', String(QUALITY), '-compression_level', '4', '-an',
      '-start_number', '0', join(dir, '%03d.webp')], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    ff.stderr.on('data', (c) => { err += c; });
    ff.on('close', (code) => (code === 0 ? resolve(dir) : reject(new Error(name + '：' + err.trim()))));
  });
}

function check(name, dir) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.webp')).sort();
  const bytes = files.reduce((sum, f) => sum + statSync(join(dir, f)).size, 0);
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', join(dir, files[0]), '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 24 });
  let background = 0;
  for (let i = 3; i < raw.length; i += 4) if (raw[i] === 1) background++;
  const sizeOk = raw.length === W * H * 4;
  const bad = files.length !== FRAMES || background !== 0 || !sizeOk;
  console.log(`${bad ? '✗' : '✓'} ${name.padEnd(12)} ${String(files.length).padStart(3)} 帧  ${(bytes / 1024).toFixed(0).padStart(5)} KB  ${sizeOk ? W + 'x' + H : '尺寸错'}  残留背景 ${background}`);
  return bad;
}

(async () => {
  const t0 = Date.now();
  // 并行 4 路一批，免得 30 路 ffmpeg 抢爆 CPU
  const dirs = [];
  for (let i = 0; i < names.length; i += 4) {
    const batch = names.slice(i, i + 4);
    const res = await Promise.all(batch.map(exportOne));
    dirs.push(...res);
  }
  const bad = names.map((name, i) => check(name, dirs[i])).some(Boolean);
  const total = dirs.reduce((s, d) => s + readdirSync(d).filter(f => f.endsWith('.webp')).reduce((a, f) => a + statSync(join(d, f)).size, 0), 0);
  console.log(`用了 ${((Date.now() - t0) / 1000).toFixed(0)} 秒，总 ${(total / 1024 / 1024).toFixed(1)} MB${bad ? '，有问题 ✗' : '，都好 ✓'}`);
  process.exit(bad ? 1 : 0);
})().catch((error) => { console.error(error.message); process.exit(1); });