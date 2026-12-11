import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';
import {createTools,apply} from '../lib/index.js';
import {readLibrary,serveAsset} from '../lib/library.js';

const fixture=async()=>{
  const dir=await mkdtemp(join(tmpdir(),'dsh-listen-test-'));
  await mkdir(join(dir,'songs','sample'),{recursive:true});
  await writeFile(join(dir,'songs','sample','song.json'),JSON.stringify({title:'测试歌',artist:'歌手',durationSec:2,bpm:90,lyricsFrom:{method:'local-lrc'}}));
  await writeFile(join(dir,'songs','sample','mix.mp3'),'0123456789');
  await writeFile(join(dir,'songs','sample','lyrics.lrc'),'[00:00.00]测试歌词');
  await writeFile(join(dir,'input.wav'),'audio');
  return {dir,config:{singingDir:dir,dataDir:join(dir,'listen'),outputRoot:join(dir,'reports')}};
};
const toolsFor=(config,runner)=>Object.fromEntries(createTools(config,runner).map(t=>[t.name,t.execute]));
const fail=async()=>({code:1,out:'failure on stdout',err:''});
test('doctor aggregates failures but optional tools do not block core',async()=>{
  const {config}=await fixture();
  assert.equal((await toolsFor(config,fail).listen_doctor()).ok,false);
  const ready=await toolsFor(config,async(cmd,args)=>({code:args.includes('-version')||String(args).includes('import librosa')?0:1,out:'probe',err:''})).listen_doctor();
  assert.equal(ready.ok,true); assert.equal(ready.optional.demucs,false);
});
test('invalid parameters and missing paths do not start processes',async()=>{
  const {dir,config}=await fixture();let calls=0;
  const t=toolsFor(config,async()=>{calls++;return {code:0,out:'',err:''}});
  for(const win of [0,-1,NaN,Infinity])assert.equal((await t.listen_scan({path:join(dir,'input.wav'),win})).ok,false);
  assert.equal((await t.listen_scan({path:join(dir,'missing.wav')})).ok,false);
  assert.equal((await t.listen_scan({path:dir})).ok,false);
  assert.equal((await t.listen_view({path:join(dir,'input.wav'),start:2,end:1})).ok,false);
  assert.equal(calls,0);
});
test('blocks failure and stdout-only errors are retained in failed report',async()=>{
  const {dir,config}=await fixture();
  const r=await toolsFor(config,async(_cmd,args)=>({code:args[0].endsWith('blocks.py')?1:0,out:'stage diagnostic',err:''})).listen_scan({path:join(dir,'input.wav')});
  assert.equal(r.ok,false);assert.match(r.text,/块扫描失败/);assert.match(r.text,/stage diagnostic/);
  assert.equal(JSON.parse(await readFile(r.report,'utf8')).status,'failed');
});
test('exit zero without output files is a failure',async()=>{
  const {dir,config}=await fixture();
  const r=await toolsFor(config,async()=>({code:0,out:'fake success',err:''})).listen_view({path:join(dir,'input.wav'),end:1});
  assert.equal(r.ok,false); assert.match(r.text,/产物缺失/);
});
test('independent report directories and ffmpeg configuration propagate',async()=>{
  const {dir,config}=await fixture();const environments=[];
  const runner=async(_cmd,args,_timeout,env)=>{
    environments.push(env);
    if(args.includes('--json'))await writeFile(args.at(-1),JSON.stringify({durationSec:2,estimatedBpm:90,blocks:[],bandsHz:[[0,250],[250,4000],[4000,null]]}));
    return {code:0,out:'real stage output',err:''};
  };
  const t=toolsFor({...config,ffmpegPath:'C:/custom/ffmpeg.exe'},runner);
  const a=await t.listen_scan({path:join(dir,'input.wav')}),b=await t.listen_scan({path:join(dir,'input.wav')});
  assert.equal(a.ok,true);assert.equal(b.ok,true);assert.notEqual(a.report,b.report);
  assert.equal(environments[0].FFMPEG_PATH,'C:/custom/ffmpeg.exe');
  assert.equal(JSON.parse(await readFile(a.report,'utf8')).status,'completed');
});
test('host cancellation stops the current stage and marks the report cancelled',async()=>{
  const {dir,config}=await fixture();let calls=0;
  const runner=async(_cmd,_args,_timeout,_env,signal)=>{
    calls++;
    await new Promise(resolve=>signal?.addEventListener('abort',resolve,{once:true}));
    return {code:-1,out:'',err:'',cancelled:true};
  };
  const t=toolsFor(config,runner), controller=new AbortController();
  const pending=t.listen_scan({path:join(dir,'input.wav')},{signal:controller.signal});
  setTimeout(()=>controller.abort(),5);
  const result=await pending;
  assert.equal(result.ok,false);assert.equal(result.cancelled,true);assert.equal(calls,1);
  assert.equal(JSON.parse(await readFile(result.report,'utf8')).status,'cancelled');
});

test('library distinguishes missing audio, lyrics and learned output',async()=>{
  const {config}=await fixture();const x=await readLibrary(config);
  assert.equal(x.songs.length,1);assert.equal(x.songs[0].audio[0].kind,'mix');
  assert.equal(x.songs[0].lyrics.available,true);assert.ok(x.songs[0].problems.some(p=>p.includes('缺失')));
  assert.equal(x.songs[0].historicalSourceVerified,false);assert.equal(x.songs[0].machine.key,null);
});
test('asset range, suffix, HEAD, malformed ranges and missing keys',async()=>{
  const {dir}=await fixture();const item={path:join(dir,'songs','sample','mix.mp3')};
  for(const [range,status,body] of [['bytes=0-3',206,'0123'],['bytes=-3',206,'789'],['bytes=9-',206,'9'],['bytes=10-',416,''],['bytes=3-1',416,''],['bytes=0-1,3-4',416,''],['bytes=-0',416,'']]){
    const r=await serveAsset(new Request('http://local/asset',{headers:{range}}),item);
    assert.equal(r.status,status,range);assert.equal(await r.text(),body,range);
  }
  const ranged=await serveAsset(new Request('http://local/asset',{headers:{range:'bytes=2-5'}}),item);
  assert.equal(ranged.status,206); assert.equal(ranged.headers.get('content-range'),'bytes 2-5/10');
  assert.equal(ranged.headers.get('content-length'),'4'); assert.equal(ranged.headers.get('accept-ranges'),'bytes');
  assert.equal(ranged.headers.get('content-type'),'audio/mpeg');
  const full=await serveAsset(new Request('http://local/asset'),item);
  assert.equal(full.status,200);assert.equal(full.headers.get('content-length'),'10');assert.equal(await full.text(),'0123456789');
  const headRange=await serveAsset(new Request('http://local/asset',{method:'HEAD',headers:{range:'bytes=bad'}}),item);
  assert.equal(headRange.status,200);assert.equal(headRange.headers.get('content-length'),'10');assert.equal(await headRange.text(),'');
  const head=await serveAsset(new Request('http://local/asset',{method:'HEAD'}),item);
  assert.equal(head.headers.get('content-length'),'10');assert.equal(await head.text(),'');
  assert.equal((await serveAsset(new Request('http://local/asset'),null)).status,404);
});
test('backend and client register read-only routes and panel slots',async()=>{
  const registered=[],effects=[],toolNames=[];
  const ctx={connection:{fetch:{register:r=>{registered.push(r);return()=>{}}}},tools:{register:t=>toolNames.push(t.name)},effect:fn=>{effects.push(fn);return fn()}};
  apply({inject:(_deps,cb)=>cb(ctx)});
  assert.equal(toolNames.length,6);
  assert.deepEqual(registered.map(r=>r.path),['/api/dsh-listen/library','/api/dsh-listen/asset','/api/dsh-listen/report-marker','/api/dsh-listen/report-recycle','/api/dsh-listen/recycle','/api/dsh-listen/recycle-restore']);
  // 写操作只有三处：打标记、移进回收目录、从回收目录还原；其余都只读。
  assert.deepEqual(registered.filter(r=>r.methods.includes('POST')).map(r=>r.path),['/api/dsh-listen/report-marker','/api/dsh-listen/report-recycle','/api/dsh-listen/recycle-restore']);
  let plugin;const mounts=[],tabs=[];
  const React={createElement:(type,props,...children)=>({type,props,children}),useState:()=>{},useEffect:()=>{}};
  const context={window:{__ModuleLoader__:{load:p=>{plugin=p.factory(()=>React)}}}};
  vm.runInNewContext(await readFile(new URL('../lib/client.js',import.meta.url),'utf8'),context);
  plugin.apply({slots:{inject:(_slot,cb)=>cb(),register:(options,component)=>mounts.push({options,component})},inject:(_deps,cb)=>cb({effect:fn=>fn(),betterSidebar:{registerTab:tab=>{tabs.push(tab);return()=>{}}}})});
  assert.equal(mounts.length,2);assert.equal(tabs.length,1);
  assert.equal(plugin.__test.duration(254),'4:14');
});

