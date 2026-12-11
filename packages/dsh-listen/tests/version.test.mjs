import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createTools,run} from '../lib/index.js';
import {readLibrary,fileHash} from '../lib/library.js';

async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'dsh-listen-version-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const song=join(dir,'songs','sample');
  await mkdir(song,{recursive:true});
  await mkdir(join(dir,'listen'));
  await writeFile(join(song,'song.json'),JSON.stringify({title:'版本测试',lyricsFrom:{method:'local-lrc',hit:.99}}));
  await writeFile(join(song,'mix.mp3'),'original-mix');
  await writeFile(join(song,'lyrics.lrc'),'[00:01]旧歌词');
  await writeFile(join(dir,'original.mp3'),'pinned-source');
  const config={singingDir:dir,dataDir:join(dir,'listen'),outputRoot:join(dir,'reports')};
  const first=(await readLibrary(config)).songs[0];
  const entry={dir:await realpath(song),songSha256:first.metadataHash,judgments:[]};
  const catalog={schemaVersion:2,songs:{[first.id]:entry}};
  const save=()=>writeFile(join(config.dataDir,'catalog.json'),JSON.stringify(catalog));
  return {dir,song,config,first,entry,catalog,save};
}
const toolsFor=(config,runner)=>Object.fromEntries(createTools(config,runner).map(t=>[t.name,t.execute]));

test('replacing audio invalidates its key, version and version-bound judgments',async t=>{
  const f=await fixture(t);
  const old=f.first;
  f.entry.judgments=[{text:'仅属于旧音频',at:'2026-12-07T00:00:00Z',version:old.version,audioSha256:old.audio[0].sha256}];
  await f.save();
  assert.equal((await readLibrary(f.config)).songs[0].judgments.length,1);
  await writeFile(join(f.song,'mix.mp3'),'replaced-mix');
  const now=(await readLibrary(f.config)).songs[0];
  assert.notEqual(now.version,old.version);
  assert.notEqual(now.audio[0].key,old.audio[0].key);
  assert.equal(now.metadataHash,old.metadataHash);
  assert.equal(now.judgments.length,0);
});

test('replacing LRC changes the fetch key while historical scores remain explicitly unverified',async t=>{
  const f=await fixture(t),old=f.first;
  f.entry.judgments=[{text:'属于同一音频',at:'2026-12-07T00:00:00Z',audioSha256:old.audio[0].sha256}];
  await f.save();
  await writeFile(join(f.song,'lyrics.lrc'),'[00:01]新歌词');
  const now=(await readLibrary(f.config)).songs[0];
  assert.notEqual(now.lyrics.key,old.lyrics.key);
  assert.notEqual(now.version,old.version);
  assert.equal(now.lyrics.bindingVerified,false);
  assert.equal(now.judgments.length,1);
  const client=await readFile(new URL('../lib/client.js',import.meta.url),'utf8');
  assert.match(client,/song\.id,song\.version,song\.lyrics\.key/);
  assert.match(client,/历史对词命中/);
});

test('same-named song directories in separate libraries cannot borrow catalog records',async t=>{
  const f=await fixture(t);
  f.entry.source={path:join(f.dir,'original.mp3'),sha256:await fileHash(join(f.dir,'original.mp3')),origin:'仅第一歌库'};
  await f.save();
  const otherRoot=join(f.dir,'other'),other=join(otherRoot,'sample');
  await mkdir(other,{recursive:true});
  await writeFile(join(other,'song.json'),await readFile(join(f.song,'song.json')));
  await writeFile(join(other,'mix.mp3'),'different-mix');
  const result=await readLibrary({...f.config,libraryDirs:[otherRoot]});
  assert.equal(result.songs.length,2);
  const a=result.songs.find(s=>s.id===f.first.id),b=result.songs.find(s=>s.id!==f.first.id);
  assert.equal(a.source.status,'fingerprint-matched');
  assert.equal(a.source.provenanceVerified,false);
  assert.equal(b.source.status,'unverified');
  assert.equal(b.audio.some(v=>v.kind==='source'),false);
  assert.notEqual(a.id,b.id);
});

test('changed or missing source fingerprints disable playback and verified source labels',async t=>{
  const f=await fixture(t),path=join(f.dir,'original.mp3');
  f.entry.source={path,sha256:await fileHash(path),origin:'固定本地音源'};
  await f.save();
  assert.equal((await readLibrary(f.config)).songs[0].source.status,'fingerprint-matched');
  await writeFile(path,'changed-source');
  let song=(await readLibrary(f.config)).songs[0];
  assert.equal(song.source.status,'invalid');assert.equal(song.source.origin,null);
  assert.equal(song.audio.some(v=>v.kind==='source'),false);
  delete f.entry.source.sha256;await f.save();
  song=(await readLibrary(f.config)).songs[0];
  assert.equal(song.source.status,'invalid');
  assert.equal(song.audio.some(v=>v.kind==='source'),false);
});

test('segment reports bind mix, vocals and sections; equal-sized replacements are stale',async t=>{
  const f=await fixture(t),stemDir=join(f.dir,'stems'),sections=join(f.dir,'sections.json');
  await mkdir(stemDir);
  const vocals=join(stemDir,'vocals.wav');
  await writeFile(vocals,'vocals-one');
  const secA=JSON.stringify({sections:[{name:'A',a:0,b:1}]}),secB=JSON.stringify({sections:[{name:'B',a:0,b:1}]});
  await writeFile(sections,secA);
  const result=await toolsFor(f.config,async()=>({code:0,out:'segment measurements',err:''})).listen_segments({mix:join(f.song,'mix.mp3'),stemDir,sections});
  assert.equal(result.ok,true,result.text);
  const manifest=JSON.parse(await readFile(result.report,'utf8'));
  assert.equal(manifest.inputs.length,3);
  let song=(await readLibrary(f.config)).songs[0];assert.equal(song.reports[0].stale,false);
  await writeFile(vocals,'vocals-two');
  song=(await readLibrary(f.config)).songs[0];assert.equal(song.reports[0].stale,true);
  await writeFile(vocals,'vocals-one');await writeFile(sections,secB);
  song=(await readLibrary(f.config)).songs[0];assert.equal(song.reports[0].stale,true);
  await writeFile(sections,secA);
  song=(await readLibrary(f.config)).songs[0];assert.equal(song.reports[0].stale,false);
});

test('cropped view reports preserve the original interval on the shelf',async t=>{
  const f=await fixture(t);
  const runner=async(_cmd,args)=>{
    const dir=args[args.indexOf('--out')+1];
    await Promise.all(['spectrogram.png','deviation.png','per_second.tsv','摘要.md'].map(p=>writeFile(join(dir,p),'artifact')));
    return {code:0,out:'view',err:''};
  };
  const result=await toolsFor(f.config,runner).listen_view({path:join(f.song,'mix.mp3'),start:20,end:23});
  assert.equal(result.ok,true,result.text);
  const song=(await readLibrary(f.config)).songs[0];
  assert.deepEqual(song.reports[0].interval,{start:20,end:23});
  assert.equal(song.reports[0].stale,false);
});

test('doctor forwards cancellation and never launches later probes',async t=>{
  const f=await fixture(t),controller=new AbortController();let calls=0;
  const doctor=toolsFor(f.config,async(_cmd,_args,_timeout,_env,signal)=>{
    calls++;assert.equal(signal,controller.signal);controller.abort();return {code:0,out:'probe',err:''};
  }).listen_doctor;
  const result=await doctor({},{signal:controller.signal});
  assert.equal(result.ok,false);assert.equal(result.cancelled,true);assert.equal(calls,1);
});

test('Windows host cancellation kills the spawned descendant process tree',async t=>{
  if(process.platform!=='win32'){t.skip('Windows taskkill process-tree behavior only');return;}
  const dir=await mkdtemp(join(tmpdir(),'dsh-listen-kill-tree-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const marker=join(dir,'grandchild-survived.txt');
  const grandchild=`setTimeout(()=>require('node:fs').writeFileSync(process.argv[1],'alive'),2500)`;
  const parent=`const {spawn}=require('node:child_process');spawn(process.execPath,['-e',${JSON.stringify(grandchild)},${JSON.stringify(marker)}],{stdio:'ignore'});setTimeout(()=>{},10000);`;
  const controller=new AbortController();
  const pending=run(process.execPath,['-e',parent],10000,{},controller.signal);
  setTimeout(()=>controller.abort(),350);
  const result=await pending;
  assert.equal(result.cancelled,true);
  assert.equal(result.timedOut,false);
  await new Promise(resolve=>setTimeout(resolve,2800));
  assert.equal(await readFile(marker,'utf8').catch(()=>null),null,'grandchild survived host cancellation');
});

test('pre-aborted executions never spawn a process',async()=>{
  const controller=new AbortController();controller.abort();
  const result=await run('a-command-that-does-not-exist',[],1000,{},controller.signal);
  assert.equal(result.cancelled,true);assert.equal(result.code,-1);
});
