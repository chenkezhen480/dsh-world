import { spawn } from 'node:child_process';
import { mkdir, stat, writeFile, rename } from 'node:fs/promises';
import { dirname, join, resolve, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { DATA, readLibrary, serveAsset, fileHash, jsonFile, loadReports, groupRecords, reportsRootOf, recycleRootOf, purgeRecycle, readRecordState, writeRecordState, listRecycle, restoreRecycle } from './library.js';

export const name = 'dsh-listen';
const SCRIPTS = fileURLToPath(new URL('../scripts/', import.meta.url));
export const DEFAULTS = {
  pythonPath: 'E:\\ojingjing\\tools\\venv\\Scripts\\python.exe',
  ffmpegPath: 'E:\\ojingjing\\tools\\ffmpeg-full\\bin\\ffmpeg.exe',
  demucsPython: 'E:\\ojingjing\\tools\\rvc\\venv310\\Scripts\\python.exe',
  ytdlpPath: 'E:\\ojingjing\\tools\\yt-dlp.exe',
  outputRoot: join(DATA, 'reports'), dataDir: DATA, music: false,
};
const tail = (s,n=3000) => String(s || '').trim().slice(-n);
const errorText = r => [r.cancelled?'运行已取消':null,r.timedOut?'运行超时':null,tail(r.err),tail(r.out),`退出码：${r.code}`].filter(Boolean).join('\n');
const schema = { schema:{type:'object',additionalProperties:true,required:['ok'],properties:{ok:{type:'boolean'},text:{type:'string'}}},render:(_args,value)=>[{type:'text',text:String(value?.text || '')}] };
const file = async p => {
  if (typeof p !== 'string' || !p.trim() || /^\w+:\/\//.test(p)) throw new Error('请提供本地文件路径。');
  const path = resolve(p), s = await stat(path).catch(()=>null);
  if(!s?.isFile() || !s.size) throw new Error(`本地文件不存在或为空：${path}`);
  if(/\.ncm$/i.test(path)) throw new Error('请先把 NCM 解码成本地音频；原文件不会被修改。');
  return path;
};
const positive = (v,label) => { if(!Number.isFinite(v)||v<=0) throw new Error(`${label}必须是大于零的有限数。`); };
export function run(cmd,args,timeoutMs=900000,env={},signal) {
  if(signal?.aborted) return Promise.resolve({code:-1,out:'',err:'运行已取消',cancelled:true});
  return new Promise(resolveResult=>{
    let out='',err='',timedOut=false,cancelled=false,done=false,timer,child,killer=null;
    const finish = async result => {
      if(done)return; done=true; clearTimeout(timer); signal?.removeEventListener('abort',abort);
      if(killer)await killer;
      resolveResult({...result,timedOut,cancelled});
    };
    const terminate=()=>{
      if(!child?.pid || killer)return;
      if(process.platform==='win32') killer=new Promise(ok=>{
        const task=spawn('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
        task.once('error',()=>{child.kill('SIGKILL');ok();});
        task.once('close',code=>{if(code!==0&&!done)child.kill('SIGKILL');ok();});
      });
      else child.kill('SIGKILL');
    };
    const abort=()=>{cancelled=true;terminate();};
    try{child=spawn(cmd,args,{windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1',...env}});}
    catch(e){finish({code:-1,out,err:String(e)});return;}
    child.stdout.on('data',d=>{out=(out+d).slice(-1000000);});
    child.stderr.on('data',d=>{err=(err+d).slice(-32000);});
    child.once('error',e=>finish({code:-1,out,err:String(e)}));
    child.once('close',code=>finish({code,out,err}));
    signal?.addEventListener('abort',abort,{once:true});
    timer=setTimeout(()=>{timedOut=true;terminate();},timeoutMs);
    if(signal?.aborted)abort();
  });
}
async function outputs(paths) {
  for(const p of paths) { const s=await stat(p).catch(()=>null); if(!s?.isFile()||!s.size) throw new Error(`进程结束但产物缺失或为空：${p}`); }
  return paths;
}
export function createTools(config={},runner=run) {
  const cfg={...DEFAULTS,...config};
  const env={FFMPEG_PATH:cfg.ffmpegPath,PATH:[dirname(cfg.ffmpegPath),process.env.PATH || ''].join(delimiter)};
  const execution = new AsyncLocalStorage();
  const checkCancelled=()=>{const signal=execution.getStore()?.signal;if(signal?.aborted)throw new Error('运行已取消');};
  const invoke=async(cmd,args,timeout)=>{
    checkCancelled();
    const r=await runner(cmd,args,timeout,env,execution.getStore()?.signal);
    checkCancelled();
    if(r.cancelled)throw new Error('运行已取消');
    return r;
  };
  const py=(script,args=[],timeout=600000)=>invoke(cfg.pythonPath,[join(SCRIPTS,script),...args],timeout);
  const safe = fn => async (args={},exec={}) => execution.run({signal:exec?.signal},async()=>{
    try{checkCancelled();return await fn(args);}
    catch(e){return {ok:false,cancelled:!!exec?.signal?.aborted,text:e.message || String(e)};}
  });
  async function report(kind,path,action,outRoot) {
    checkCancelled();
    path=await file(path);
    const runId=`${new Date().toISOString().replace(/[:.]/g,'-')}-${randomUUID().slice(0,8)}`;
    const dir=join(resolve(outRoot || cfg.outputRoot),runId);
    await mkdir(dir,{recursive:true});
    const input={path,sha256:await fileHash(path)};
    // 这一次的条件也记下来：当时旁边有没有同名 LRC。旧报告没有这一段，
    // 界面就显示“当时 LRC 未记录”——不拿今天的状态往回补。
    const lrcPath=/\.[^.\\/]+$/.test(path)?path.replace(/\.[^.\\/]+$/,'.lrc'):path+'.lrc';
    const siblingLrc=await stat(lrcPath).catch(()=>null);
    const conditions={hasLocalLrc:!!siblingLrc?.isFile(),source:null};
    let data={schemaVersion:1,runId,kind,status:'running',createdAt:new Date().toISOString(),input,inputs:[input],artifacts:[],conditions};
    await writeFile(join(dir,'report.json'),JSON.stringify(data,null,2),'utf8');
    try {
      const result=await action(path,dir);
      checkCancelled();
      if (await fileHash(path) !== input.sha256) throw new Error('分析期间源文件发生变化，本次结果不能绑定到原版本，请重新运行。');
      data={...data,...result,status:'completed',finishedAt:new Date().toISOString()};
      await writeFile(join(dir,'report.json'),JSON.stringify(data,null,2),'utf8');
      return {ok:true,text:result.text+'\n报告：'+join(dir,'report.json'),report:join(dir,'report.json'),artifacts:result.artifacts,measurements:result.measurements,stemDir:result.stemDir};
    } catch(e) {
      data={...data,status:execution.getStore()?.signal?.aborted?'cancelled':'failed',error:e.message,finishedAt:new Date().toISOString()};
      await writeFile(join(dir,'report.json'),JSON.stringify(data,null,2),'utf8');
      return {ok:false,cancelled:data.status==='cancelled',text:e.message+'\n诊断：'+join(dir,'report.json'),report:join(dir,'report.json')};
    }
  }
  const tools=[];
  const add=(name,description,properties,required,execute)=>tools.push({name,description,parameters:{type:'object',properties,required},output:schema,execute:safe(execute)});
  const str=description=>({type:'string',description});
  const num=description=>({type:'number',description});
  add('listen_doctor','检查本地分析依赖，并分别显示可选分轨与下载工具的就绪状态。',{},[],async()=>{
    const checks=[];
    const check=async(label,cmd,args)=>{
      const r=await invoke(cmd,args,120000);
      const item={label,ok:r.code===0&&!r.timedOut,detail:r.code===0?tail(r.out||r.err,180):tail(errorText(r),400)};
      checks.push(item); return item.ok;
    };
    const analysis=await check('分析 Python（librosa / numpy / soundfile / Pillow）',cfg.pythonPath,['-c','import librosa,numpy,soundfile,PIL; print("librosa",librosa.__version__,"numpy",numpy.__version__,"soundfile",soundfile.__version__,"Pillow",PIL.__version__)']);
    const ffmpeg=await check('ffmpeg 解码',cfg.ffmpegPath,['-version']);
    const scripts=await Promise.all(['basic.py','blocks.py','audio_common.py','看听.py','分段量.py','table.py'].map(async s=>({label:'脚本 '+s,ok:!!(await stat(join(SCRIPTS,s)).catch(()=>null))})));
    checks.push(...scripts);
    const demucs=await check('可选：demucs 包',cfg.demucsPython,['-c','import demucs;print("demucs",demucs.__version__)']);
    const download=await check('可选：yt-dlp',cfg.ytdlpPath,['--version']);
    const coreReady=analysis&&ffmpeg&&scripts.every(x=>x.ok);
    return {ok:coreReady,coreReady,optional:{demucs,download,weights:'未验证模型缓存或 GPU；首次分轨可能需要下载权重'},checks,
      text:[coreReady?'本地分析依赖通过':'本地分析依赖未就绪',...checks.map(x=>`${x.ok?'✓':'✗'} ${x.label} ${x.detail||''}`),'分轨模型缓存和 GPU 尚未验证。下载工具仅作检查，本插件不会自动下载歌曲。'].join('\n')};
  });
  add('listen_scan','粗扫本地音频或视频：时长、估速、主导音级和连续频带块扫描；保存可回看的报告。',{path:str('本地音频或视频；NCM 请先解码'),win:num('块窗口秒数，默认 10，必须大于零'),out:str('报告根目录；每次创建独立运行目录')},['path'],async({path,win=10,out})=>{
    positive(win,'win');
    return report('scan',path,async(path,dir)=>{
      const a=await py('basic.py',[path,'4','--json',join(dir,'basic.json')],300000);
      const b=await py('blocks.py',[path,String(win),'--json',join(dir,'blocks.json')],300000);
      const failures=[a.code!==0||a.timedOut?'基础量失败：'+errorText(a):null,b.code!==0||b.timedOut?'块扫描失败：'+errorText(b):null].filter(Boolean);
      if(failures.length) throw new Error(failures.join('\n'));
      const artifacts=await outputs([join(dir,'basic.json'),join(dir,'blocks.json')]);
      const basic=await jsonFile(artifacts[0]),blocks=await jsonFile(artifacts[1]);
      await writeFile(join(dir,'scan.txt'),a.out+'\n'+b.out,'utf8');artifacts.push(join(dir,'scan.txt'));
      return {text:tail(a.out+'\n'+b.out,9000),artifacts,measurements:{...basic,blocks:blocks.blocks,bandsHz:blocks.bandsHz}};
    },out);
  });
  add('listen_view','频谱、逐秒表和乖离率图；报告使用独立目录，裁剪不覆盖整曲。',{path:str('本地音频或视频'),out:str('报告根目录'),start:num('起点秒，默认0'),end:num('终点秒，大于起点')},['path'],async({path,out,start=0,end})=>{
    if(!Number.isFinite(start)||start<0||(end!=null&&(!Number.isFinite(end)||end<=start))) throw new Error('范围须满足 0 <= start < end。');
    return report('view',path,async(path,dir)=>{
      const args=[path,'--out',dir,'--start',String(start)]; if(end!=null)args.push('--end',String(end));
      const r=await py('看听.py',args);
      if(r.code!==0||r.timedOut)throw new Error(errorText(r));
      const artifacts=await outputs(['spectrogram.png','deviation.png','per_second.tsv','摘要.md'].map(p=>join(dir,p)));
      return {text:tail(r.out),artifacts,interval:{start,end:end??null}};
    },out);
  });
  add('listen_stems','demucs 分轨，核验并返回 vocals / no_vocals 的绝对路径。',{path:str('本地音频文件'),out:str('报告根目录')},['path'],async({path,out})=>report('stems',path,async(path,dir)=>{
    const r=await invoke(cfg.demucsPython,['-m','demucs','--two-stems=vocals','-n','htdemucs','-o',dir,path],1800000);
    if(r.code!==0||r.timedOut)throw new Error(errorText(r));
    const base=path.split(/[\\/]/).pop().replace(/\.[^.]+$/,'');
    const stemDir=join(dir,'htdemucs',base);
    const artifacts=await outputs(['vocals.wav','no_vocals.wav'].map(p=>join(stemDir,p)));
    return {text:'分轨完成：'+stemDir,artifacts,stemDir};
  },out));
  add('listen_segments','按 sections JSON 量混音和人声；时间与轨长必须匹配。',{mix:str('混音文件'),stemDir:str('含 vocals.wav 的分轨目录'),sections:str('JSON：{sections:[{name,a,b}]}'),out:str('报告根目录')},['mix','stemDir','sections'],async({mix,stemDir,sections,out})=>{
    const sec=await file(sections);
    const vocals=await file(join(stemDir,'vocals.wav'));
    const dependencies=await Promise.all([sec,vocals].map(async path=>({path,sha256:await fileHash(path)})));
    return report('segments',mix,async(path,dir)=>{
      const r=await py('分段量.py',[path,resolve(stemDir),sec],900000);
      if(r.code!==0||r.timedOut)throw new Error(errorText(r));
      for(const d of dependencies) if(await fileHash(d.path)!==d.sha256)throw new Error('分段量的歌词段落或人声在运行期间变化，请重跑。');
      const dest=join(dir,'segments.txt');await writeFile(dest,r.out,'utf8');
      return {text:tail(r.out,8000),artifacts:await outputs([dest]),dependencies,inputs:[{kind:'mix',path,sha256:await fileHash(path)},...dependencies],notes:['同长度只排除明显时长错误；人声是否来自同一版本仍须核对。']};
    },out);
  });
  add('listen_table','把三列 rows JSON 画成表图；创建输出父目录并核验产物。',{rows:str('JSON 数组：[[时间,段落,读成什么],...]'),out:str('输出 PNG 路径')},['rows','out'],async({rows,out})=>{
    rows=await file(rows);
    const value=await jsonFile(rows);
    if(!Array.isArray(value)||!value.length||value.some(r=>!Array.isArray(r)||r.length!==3||r.some(v=>typeof v!=='string')))throw new Error('rows 须为非空三列字符串数组。');
    if(typeof out!=='string'||!out.trim()||!out.toLowerCase().endsWith('.png'))throw new Error('请指定输出 PNG 路径。');
    out=resolve(out);await mkdir(dirname(out),{recursive:true});
    if(await stat(out).catch(()=>null))throw new Error('输出已存在，请换一个文件名，避免覆盖旧表图。');
    const r=await py('table.py',[rows,out],300000);
    if(r.code!==0||r.timedOut)throw new Error(errorText(r));
    return {ok:true,text:'表图：'+out,artifacts:await outputs([out])};
  });
  return tools;
}
const json = (value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
export function apply(root,config={}) {
  const cfg={...DEFAULTS,...config};
  root.inject(['tools'],ctx=>{for(const tool of createTools(cfg))ctx.tools.register(tool);});
  root.inject(['connection'],ctx=>{
    const register=(path,methods,fetch)=>ctx.effect(()=>ctx.connection.fetch.register({path,methods,requestBody:'buffered',fetch:async request=>{
      try{return await fetch(request);}catch(e){return json({ok:false,error:e.message},500);}
    }}),'dsh-listen '+path);
    register('/api/dsh-listen/library',['GET'],async()=>{
      const {songs,warnings}=await readLibrary(cfg);
      return json({ok:true,schemaVersion:1,songs,warnings});
    });
    register('/api/dsh-listen/asset',['GET','HEAD'],async request=>{
      const key=new URL(request.url).searchParams.get('key');
      const {assets}=await readLibrary(cfg);
      return serveAsset(request,assets.get(key));
    });
    register('/api/dsh-listen/report-marker',['POST'],async request=>{
      const body=await request.json().catch(()=>({}));
      const recordId=typeof body.recordId==='string'?body.recordId.trim():'';
      if(!/^[A-Za-z0-9._:-]{4,160}$/.test(recordId)) throw new Error('记录编号无效。');
      const marker=typeof body.marker==='string'?body.marker.trim().slice(0,200):'';
      const state=await readRecordState(cfg);
      if(marker) state.markers[recordId]=marker; else delete state.markers[recordId];
      const saved=await writeRecordState(cfg,state);
      return json({ok:true,recordId,marker:saved.markers[recordId]||''});
    });
    register('/api/dsh-listen/report-recycle',['POST'],async request=>{
      const body=await request.json().catch(()=>({}));
      if(body.confirmed!==true) throw new Error('删除前需要确认一次。');
      const recordId=typeof body.recordId==='string'?body.recordId.trim():'';
      if(!recordId) throw new Error('缺少记录编号。');
      const record=groupRecords(await loadReports(reportsRootOf(cfg),[])).find(r=>r.id===recordId);
      if(!record) throw new Error('找不到这条记录，可能已经删过。');
      const stamp=new Date().toISOString().replace(/[:.]/g,'-');
      const target=join(recycleRootOf(cfg),stamp+'-'+recordId.replace(/[^A-Za-z0-9._-]/g,'_'));
      await mkdir(target,{recursive:true});
      const moved=[];
      for(const r of record.reports){await rename(r.dir,join(target,r.runId));moved.push(r.runId);}
      await writeFile(join(target,'recycled.json'),JSON.stringify({schemaVersion:1,recordId,songId:typeof body.songId==='string'?body.songId:null,recycledAt:new Date().toISOString(),runIds:moved},null,2),'utf8');
      const state=await readRecordState(cfg);
      if(state.markers[recordId]){delete state.markers[recordId];await writeRecordState(cfg,state);}
      const purged=await purgeRecycle(cfg).catch(()=>0);
      return json({ok:true,recordId,moved,recycleDir:target,purged});
    });
    register('/api/dsh-listen/recycle',['GET'],async()=>json({ok:true,items:await listRecycle(cfg)}));
    register('/api/dsh-listen/recycle-restore',['POST'],async request=>{
      const body=await request.json().catch(()=>({}));
      if(body.confirmed!==true) throw new Error('还原前需要确认一次。');
      const result=await restoreRecycle(cfg,String(body.recycleId||''));
      return json({ok:true,...result});
    });
  });
}
