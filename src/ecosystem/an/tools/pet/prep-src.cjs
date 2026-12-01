// 把精选的 dsh-pet 动作裁切重编成 264x314 带 alpha 的源，放进 src/<key>.webm
// 用法：node prep-src.cjs [key...]   不带参数=全部
const { spawn } = require('node:child_process');
const { mkdirSync } = require('node:fs');
const { join } = require('node:path');

const { homedir } = require('node:os');
const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
const PET = process.env.DSH_PET_WEBM || join(dshHome, 'profiles', 'desktop', 'node_modules', 'dsh-pet', 'assets', 'webm');
const SRC = join(__dirname, 'src');
mkdirSync(SRC, { recursive: true });

// key -> dsh-pet 原片名。state 三个 + 点击反应池
const MANIFEST = {
  idle: '待机呼吸休闲',
  thinking: '工作状态-思考冒泡',
  sleep: '原地小憩沉眠',
  wave: '点击回应-元气挥手',
  shy: '点击回应-害羞惊讶',
  jump: '点击回应-开心跃动',
  tickle: '点击回应-挠痒咯咯笑',
  angry: '点击回应-傲娇生气',
  startled: '被吓一跳',
  mirror: '照镜子',
  cat: '撸猫',
  balloon: '吹气球',
  flower: '凭空生花',
  dance: '可爱宅舞',
  swing: '轻快摇摆舞',
  maid: '优雅女仆舞',
  whalebubble: '鲸鱼吐泡泡特效',
  bluewhale: '蓝鲸现世',
  tailslap: '用鲸鱼尾巴拍打地面',
  stretch: '超大伸懒腰',
  yawn: '哈欠连天',
  lookaround: '东张西望',
  hum: '悠闲哼歌',
  float: '原地漂浮踏步',
  spin: '小幅度原地360度旋转展示',
  mutter: '碎碎念-发呆碎碎念',
  celebrate: '工作状态-雀跃庆祝',
  doze: '打瞌睡被惊醒',
  curtsey: '女仆屈膝礼仪',
  ghost: '萌化小幽灵',
  lion: '舞狮头',
};

const keys = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(MANIFEST);
for (const k of keys) if (!MANIFEST[k]) { console.error('不认识 ' + k); process.exit(1); }

function prep(key) {
  const src = join(PET, MANIFEST[key] + '.webm');
  const out = join(SRC, key + '.webm');
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', ['-y', '-v', 'error', '-c:v', 'libvpx-vp9', '-i', src,
      '-vf', 'crop=260:310:190:44,scale=264:314',
      '-c:v', 'libvpx-vp9', '-crf', '24', '-b:v', '0', '-an', out],
      { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    ff.stderr.on('data', c => { err += c; });
    ff.on('close', code => code === 0 ? resolve(out) : reject(new Error(key + ': ' + err.trim())));
  });
}

(async () => {
  const t0 = Date.now();
  // 串行跑，避免 30 路 ffmpeg 抢 CPU；每个约几秒
  for (const k of keys) {
    try { await prep(k); console.log('  ✓ ' + k); }
    catch (e) { console.log('  ✗ ' + e.message); }
  }
  console.log('用了 ' + ((Date.now() - t0) / 1000).toFixed(0) + ' 秒');
})();