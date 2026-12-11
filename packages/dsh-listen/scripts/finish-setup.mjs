
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
const root = 'C:/Users/msi/.dsh/plugins/dsh-listen';
const pkg = JSON.parse(await fs.readFile(join(root,'package.json'),'utf8'));
pkg.version='0.2.0';
pkg.description='本地听歌分析与只读歌架：明确音源版本、歌词、机器测量和听感。';
pkg.exports['./client']='./lib/client.js';
pkg.dsh.client={platform:'web'};
pkg.scripts={test:'node --test tests/*.test.mjs',check:'node --check lib/index.js && node --check lib/library.js && node --check lib/client.js'};
await fs.writeFile(join(root,'package.json'),JSON.stringify(pkg,null,2)+'\n');
const view=join(root,'scripts','看听.py');
let s=await fs.readFile(view,'utf8');
s=s.replace('import shutil\n','').replace('import subprocess\n','').replace('import tempfile\n','').replace('import soundfile as sf\n','');
const a=s.indexOf('FFMPEG_CANDIDATES = ['),b=s.indexOf('def cmap_lut():');
if(a>=0 && b>a)s=s.slice(0,a)+'from audio_common import load_audio as load\n\n\n'+s.slice(b);
await fs.writeFile(view,s);
await fs.writeFile(join(root,'requirements.txt'),'librosa\nsoundfile\nnumpy\npillow\n');
await fs.writeFile(join(root,'requirements-demucs.txt'),'# 可选；可装在独立 Python 环境，并通过 demucsPython 指定。\ndemucs\n');
if(!pkg.files.includes('requirements-demucs.txt'))pkg.files.push('requirements-demucs.txt');
await fs.writeFile(join(root,'package.json'),JSON.stringify(pkg,null,2)+'\n');
const data='C:/Users/msi/.dsh/dsh-listen';
await fs.mkdir(data,{recursive:true});
const sha=async path=>createHash('sha256').update(await fs.readFile(path)).digest('hex');
const base='C:/Users/msi/.dsh/dsh-singinglab/songs';
const sources=[
 ['BV118411B7XU-p1','E:/ojingjing/music/ncm-out/杨丞琳 - 雨爱.mp3','青鱼提供的网易本地文件解码音源','2026-12-06 22:25–22:27：青鱼要求只用本地音源及旁边 LRC；本次核对保留的解码文件。'],
 ['BV1C3uz66EHJ-p1','E:/ojingjing/music/ncm-out/蔡依林 - 说爱你.mp3','青鱼提供的网易本地文件解码音源','2026-12-06 22:25–22:27：青鱼要求只用本地音源及旁边 LRC；本次核对保留的解码文件。'],
 ['BV1Uv4y1z727-p1','E:/ojingjing/music/ncm-out/林俊杰 - 美人鱼.mp3','青鱼提供的网易本地文件解码音源','2026-12-06 22:12、22:15：实际换回本地 4分14秒版本；本次核对保留的解码文件。']
];
const catalog={schemaVersion:1,createdAt:new Date().toISOString(),songs:{}};
for(const [id,path,origin,evidence] of sources){
 catalog.songs[id]={songSha256:await sha(join(base,id,'song.json')),source:{path,sha256:await sha(path),origin,evidence},judgments:[]};
}
const dest=join(data,'catalog.json');
try{await fs.access(dest);throw new Error('catalog.json already exists; review before replacing');}catch(e){if(e.code!=='ENOENT')throw e;}
await fs.writeFile(dest,JSON.stringify(catalog,null,2)+'\n');
console.log(JSON.stringify({version:pkg.version,client:pkg.exports['./client'],catalog:dest,sources:sources.length,legacyLoadRemoved:!s.includes('_legacy_load')}));
