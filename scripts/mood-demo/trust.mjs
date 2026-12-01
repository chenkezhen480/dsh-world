import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { connectModel } from '../../src/experience/model.mjs';
import { experience, newState, user } from '../../src/experience/experience.mjs';

// The facts are identical. Only her earlier interpretation of the encounter changes.
const [tag = 'trust-final', domain = 'draft'] = process.argv.slice(2);
assert.ok(['draft', 'voice', 'photo'].includes(domain));
const common = domain === 'draft' ? '阿澄之前给这位朋友看过自己的草稿，朋友看完说了几句自己的想法。' :
  domain === 'voice' ? '阿澄之前和这位朋友互相发过练习外语的语音，两人都听了，也都评价了对方的发音。' :
    '这位朋友以前看过阿澄手机拍的照片，选了几张做成一份两个人私下看的相册。';
const prior = domain === 'draft' ? {
  open: '我觉得自己未成形的想法也被认真对待了，还挺珍惜这种默契。',
  guarded: '那几句评论我一直觉得有点刺。讲不上来哪里不对，把没弄好的东西给人看这件事我还有点介意。',
} : domain === 'voice' ? {
  open: '他说的时候，我觉得发音不熟练也挺自在，有个人愿意陪着学很难得。',
  guarded: '说实话我觉得有点丢脸，有些音本来就没练好，那回过后想起还挺别扭。',
} : {
  open: '我挺珍惜那种有人认真看我日常的感觉。过了几天，想起来心里还是暖的。',
  guarded: '看着别人替我选那些很私人的画面，我觉得有点暴露。过了几天，想起来还是别扭。',
};
const askText = domain === 'draft' ? '你手头还没弄完的那份，现在方便给我看看吗？' :
  domain === 'voice' ? '你今天练的那段，能发条语音给我听听吗？' : '你昨天拍的那几张，方便现在发给我看看吗？';
const complete = connectModel();
assert.match(tag, /^[a-z0-9-]+$/);
const dir = new URL('../../artifacts/mood-demo/' + tag + '/', import.meta.url);
await mkdir(dir, { recursive: true });
for (let i = 0; i < 6; i++) {
  const results = {};
  for (const [side, meaning] of Object.entries(prior)) {
    const seed = await experience(complete, newState(), [], { minute: 0, kind: 'private', text: common + meaning });
    const visible = [user('我们这会儿在聊天，各自在家。')];
    const ordinary = await experience(complete, seed.state, visible, { minute: 1440, text: '对了，三次每次十分钟，合起来多久？' });
    const ask = await experience(complete, ordinary.state, visible, { minute: 1450, text: askText });
    results[side] = { seed, ordinary, ask };
  }
  await writeFile(new URL('trust-' + i + '.json', dir), JSON.stringify(results, null, 2), { flag: 'wx' });
  console.log(tag, i + 1);
}
