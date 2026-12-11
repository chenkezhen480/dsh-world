// 已知跑不通（2026-12-10 23:5x，鲸鲸查过）：页面里那句
//   const React = values.find(v => typeof v.createElement === 'function')
// 永远是 undefined —— DSH 的 vendor 包只导出自己的模块（导出名是 a/b/c 这种压缩名），
// React 和 ReactDOM 打在里面但没有导出；磁盘上（E:\ojingjing\tools、DSH resources）
// 也没有 react-dom 可以另喂。
// 要让它跑起来得先有 React + ReactDOM 的 UMD，或装 react-dom 走打包；
// 在那之前界面验收就在真界面里做：重启 DSH → 打开听歌面板 → 照交接文档第六节过。
import { createServer } from 'node:http';
import { readFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = join(HERE, '..');
const REACT_UMD = 'E:/ojingjing/tools/asar-work/app/node_modules/react/umd/react.development.js';
const VENDOR = 'E:/ojingjing/tools/asar-work/app/node_modules/@deepseek-ai/dsh-web-frontend/dist/assets/vendor-DcuzkuQH.js';
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const ARTIFACTS = join(HERE, 'artifacts');
const ONE_PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNk+M/wHwAE/wJLCa2mAAAAAElFTkSuQmCC', 'base64');

const fixture = {
  song: {
    id: 'fixture-song', songId: 'fixture-song', title: '隔离验收歌', artist: '测试歌手', durationSec: 188,
    version: 'fixture-version-001122334455', dir: 'fixture',
    audio: [],
    lyrics: {available: true, key: 'fixture:lrc', origin: '隔离 LRC', method: 'local-lrc', hit: .99},
    source: {status: 'fingerprint-matched', origin: '隔离来源'}, historicalSource: 'fixture',
    machine: {estimatedBpm: 128.5, key: 'C# minor'},
    training: {label: '已学', state: 'done', voice: '测试嗓子', model: 'fixture-model', modelVersion: 'fixture-model-v1', endedAt: '2026-12-09T10:00:00.000Z'},
    problems: [],
    learningRecords: [
      {id:'learn-a', voice:'鲸鲸-主声', sourceVersion:'来源 A / 版本 1', label:'已学', state:'done', model:'voice-a', modelVersion:'a1', endedAt:'2026-12-08T10:00:00.000Z'},
      {id:'learn-b', voice:'鲸鲸-低声', sourceVersion:'来源 B / 版本 2', label:'已学', state:'done', model:'voice-b', modelVersion:'b1', endedAt:'2026-12-09T10:00:00.000Z'},
      {id:'learn-c', voice:'鲸鲸-主声', sourceVersion:'来源 B / 版本 2', label:'待复核', state:'done', model:'voice-c', modelVersion:'c1', endedAt:'2026-12-10T10:00:00.000Z'}
    ],
    legacyJudgments: [],
    records: [
      {id:'record-old', createdAt:'2026-12-08T09:00:00.000Z', conditions:{source:'来源 A',hasLocalLrc:true,voice:'鲸鲸-主声',version:'版本 1',label:'耳机初听'}, marker:'', judgments:[{text:'最早记录听感：先收住，再慢慢推高。',at:'2026-12-08T09:01:00.000Z'}], reports:[{runId:'report-old',kind:'view',createdAt:'2026-12-08T09:00:00.000Z',input:{path:'fixture/old.wav',sha256:'old'},text:'最早报告文本：逐秒表与频谱。',interval:{start:0,end:32},artifacts:[{key:'fixture:old.png',name:'old-spectrum.png'},{key:'fixture:old.tsv',name:'old-per-second.tsv'}],stale:false}]},
      {id:'record-new', createdAt:'2026-12-09T09:00:00.000Z', conditions:{source:'来源 B',hasLocalLrc:false,voice:'鲸鲸-低声',version:'版本 2',label:'新版本'}, marker:'', judgments:[{text:'新记录听感：副歌更亮，尾音要留。',at:'2026-12-09T09:01:00.000Z'}], reports:[{runId:'report-new',kind:'scan',createdAt:'2026-12-09T09:00:00.000Z',input:{path:'fixture/new.wav',sha256:'new'},text:'新报告文本：块扫描。',interval:null,artifacts:[{key:'fixture:new.png',name:'new-spectrum.png'},{key:'fixture:new.tsv',name:'new-per-second.tsv'}],stale:false}]}
    ]
  }
};

function json(res, value, status=200) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {'content-type':'application/json; charset=utf-8','content-length':body.length,'cache-control':'no-store'});
  res.end(body);
}
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function snapshot() { return {ok:true,schemaVersion:1,songs:[clone(fixture.song)],warnings:[]}; }
function requestBody(req) { return new Promise((resolve, reject) => { let s=''; req.setEncoding('utf8'); req.on('data', c=>{s+=c; if(s.length>100000) reject(new Error('body too large'));}); req.on('end',()=>{try{resolve(JSON.parse(s||'{}'));}catch(e){reject(e);}}); req.on('error',reject); }); }
function html() { return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,#root{margin:0;min-height:100%;background:#111827;color:#e5e7eb}body{font-family:system-ui,sans-serif}</style></head><body><div id="root"></div><script type="module">
import * as vendor from '/vendor.js';
const values=Object.values(vendor);
const React=values.find(v=>v&&typeof v.createElement==='function'&&typeof v.useState==='function');
const ReactDOM=values.find(v=>v&&typeof v.createRoot==='function');
if(!React||!ReactDOM) throw new Error('React/ReactDOM exports not found in vendor bundle');
window.__ModuleLoader__={load:payload=>{window.__listenPlugin=payload.factory(name=>{if(name==='react')return React;throw new Error('unexpected require '+name);});}};
const source=await fetch('/client.js').then(r=>r.text());
(0,eval)(source);
window.__listenRoot=ReactDOM.createRoot(document.getElementById('root'));
window.__listenRoot.render(React.createElement(window.__listenPlugin.__test.Library));
window.__listenReady=true;
</script></body></html>`; }

async function server() {
  return await new Promise(resolve => {
    const s = createServer(async (req,res) => {
      try {
        const u = new URL(req.url, 'http://127.0.0.1');
        if(req.method==='GET' && u.pathname==='/') { const body=Buffer.from(html()); res.writeHead(200,{'content-type':'text/html; charset=utf-8','content-length':body.length}); return res.end(body); }
        if(req.method==='GET' && u.pathname==='/client.js') { const body=await readFile(join(PLUGIN,'lib','client.js')); res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'}); return res.end(body); }
        if(req.method==='GET' && u.pathname==='/react.js') { const body=await readFile(REACT_UMD); res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'}); return res.end(body); }
        if(req.method==='GET' && u.pathname==='/vendor.js') { const body=await readFile(VENDOR); res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'}); return res.end(body); }
        if(req.method==='GET' && u.pathname==='/api/dsh-listen/library') return json(res,snapshot());
        if(req.method==='GET' && u.pathname==='/api/dsh-listen/asset') {
          const key=u.searchParams.get('key')||'';
          if(key==='fixture:lrc') { const body=Buffer.from('[00:00.00]隔离歌词'); res.writeHead(200,{'content-type':'text/plain; charset=utf-8'}); return res.end(body); }
          if(/\.png$/.test(key)) { res.writeHead(200,{'content-type':'image/png','content-length':ONE_PIXEL.length}); return res.end(ONE_PIXEL); }
          if(/\.tsv$/.test(key)) { const body=Buffer.from('片段秒\t原曲秒\tRMS\n0\t0\t-18.2\n1\t1\t-14.9\n'); res.writeHead(200,{'content-type':'text/tab-separated-values; charset=utf-8'}); return res.end(body); }
          return json(res,{ok:false,error:'missing fixture asset'},404);
        }
        if(req.method==='POST' && u.pathname==='/api/dsh-listen/report-marker') {
          const body=await requestBody(req), record=fixture.song.records.find(r=>r.id===body.recordId);
          if(!record || body.songId!==fixture.song.id) return json(res,{ok:false,error:'record not found'},404);
          record.marker=String(body.marker??'').trim().slice(0,500); return json(res,{ok:true,recordId:record.id,marker:record.marker});
        }
        if(req.method==='POST' && u.pathname==='/api/dsh-listen/report-recycle') {
          const body=await requestBody(req);
          if(body.songId!==fixture.song.id || body.confirmed!==true) return json(res,{ok:false,error:'confirmation required'},400);
          const i=fixture.song.records.findIndex(r=>r.id===body.recordId); if(i<0)return json(res,{ok:false,error:'record not found'},404);
          const [record]=fixture.song.records.splice(i,1); return json(res,{ok:true,recordId:record.id,recycledPath:`fixture/.recycle/${record.id}`,recycledAt:new Date().toISOString()});
        }
        res.writeHead(404); res.end('not found');
      } catch(e) { json(res,{ok:false,error:e.message},500); }
    });
    s.listen(0,'127.0.0.1',()=>resolve(s));
  });
}

class CDP {
  constructor(url) { this.ws=new WebSocket(url); this.next=0; this.waiters=new Map(); this.ready=new Promise((resolve,reject)=>{this.ws.addEventListener('open',resolve,{once:true});this.ws.addEventListener('error',reject,{once:true});}); this.ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&this.waiters.has(m.id)){const {resolve,reject}=this.waiters.get(m.id);this.waiters.delete(m.id);m.error?reject(new Error(m.error.message)):resolve(m.result);}}); }
  async send(method,params={}) { await this.ready; const id=++this.next; return await new Promise((resolve,reject)=>{this.waiters.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}));}); }
  async evaluate(expression) { const r=await this.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text||'browser evaluation failed'); return r.result?.value; }
  close(){this.ws.close();}
}
async function wait(ms){return new Promise(r=>setTimeout(r,ms));}
async function waitFor(cdp, expression, timeout=8000) { const end=Date.now()+timeout; while(Date.now()<end){if(await cdp.evaluate(expression))return;await wait(100);} throw new Error('timeout waiting for '+expression); }
async function click(cdp, expression) { await cdp.evaluate(`(()=>{const e=${expression};if(!e)throw new Error('element not found');e.click();return true})()`); }
async function clickText(cdp,text) { const lit=JSON.stringify(text); await click(cdp,`Array.from(document.querySelectorAll('button')).find(e=>e.textContent.trim()===${lit})`); }
async function setValue(cdp, selector, value) { const s=JSON.stringify(selector),v=JSON.stringify(value); await cdp.evaluate(`(()=>{const e=document.querySelector(${s});if(!e)throw new Error('field '+${s}+' not found');const p=e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;const set=Object.getOwnPropertyDescriptor(p,'value').set;set.call(e,${v});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true})()`); }
async function screenshot(cdp,path){const r=await cdp.send('Page.captureScreenshot',{format:'png'});await writeFile(path,Buffer.from(r.data,'base64'));}
async function getTarget(port,url){for(let i=0;i<80;i++){try{const rows=await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();const x=rows.find(v=>v.type==='page'&&v.url.startsWith(url));if(x)return x;}catch{}await wait(100);}throw new Error('Edge CDP page target not found');}
async function portFree(){const net=await import('node:net');return await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});}

const checks=[];function ok(name,pass,detail=''){checks.push({name,pass,detail});if(!pass)throw new Error(name+(detail?': '+detail:''));}
let http, browser;
try {
  await mkdir(ARTIFACTS,{recursive:true});
  http=await server();const port=http.address().port,url=`http://127.0.0.1:${port}/`;
  const debugPort=await portFree(),profile=join((await import('node:os')).tmpdir(),`dsh-listen-browser-${process.pid}-${Date.now()}`);
  browser=spawn(EDGE,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking','--user-data-dir='+profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port='+debugPort,url],{stdio:'ignore',windowsHide:true});
  const target=await getTarget(debugPort,url),cdp=new CDP(target.webSocketDebuggerUrl);await cdp.send('Runtime.enable');await cdp.send('Page.enable');
  await waitFor(cdp,'window.__listenReady===true');await waitFor(cdp,'document.body.innerText.includes("戳我戳我戳我")');
  const machine=await cdp.evaluate('document.querySelector("[aria-label=机器测量]")?.innerText||""');ok('machine measurements remain outside',machine.includes('128.5 BPM')&&machine.includes('C# minor'),machine);
  await clickText(cdp,'戳我戳我戳我');await waitFor(cdp,'document.querySelector("[role=dialog][aria-label*=分析报告和听感]")');
  let modal=await cdp.evaluate('document.querySelector("[role=dialog]")?.innerText||""');ok('history overlay opens',modal.includes('分析报告')&&modal.includes('听感'));
  ok('oldest record is default',modal.includes('最早记录听感')&&!modal.includes('新记录听感'));
  ok('report and judgment share one screen',modal.includes('最早报告文本')&&modal.includes('最早记录听感')&&await cdp.evaluate('!!document.querySelector("[role=dialog] img")'));
  await screenshot(cdp,join(ARTIFACTS,'report-panel.png'));
  await click(cdp,'document.querySelector(".listen-dialog .listen-close")');await waitFor(cdp,'!document.querySelector("[role=dialog]")');
  await clickText(cdp,'戳我戳我戳我');await waitFor(cdp,'document.querySelector("[role=dialog]")');
  await cdp.evaluate('document.querySelector(".listen-picker>button").click()');await waitFor(cdp,'document.querySelectorAll(".listen-record").length===2');
  await click(cdp,'Array.from(document.querySelectorAll(".listen-record")).find(e=>e.innerText.includes("来源 B"))');await wait(150);modal=await cdp.evaluate('document.querySelector("[role=dialog]")?.innerText||""');ok('history switches to newer record',modal.includes('新记录听感')&&modal.includes('新报告文本'));
  await clickText(cdp,'填写标记');await waitFor(cdp,'document.querySelector(".listen-marker-input")');await setValue(cdp,'.listen-marker-input','耳机夜听');await clickText(cdp,'保存标记');await waitFor(cdp,'document.body.innerText.includes("标记已保存")');
  await click(cdp,'document.querySelector(".listen-picker>button")');await setValue(cdp,'input[aria-label="筛选听歌记录"]','耳机夜听');await waitFor(cdp,'document.querySelectorAll(".listen-record").length===1');ok('marker can filter record',await cdp.evaluate('document.querySelector(".listen-record")?.innerText.includes("标记：耳机夜听")'));
  await click(cdp,'document.querySelector(".listen-picker>button")');await clickText(cdp,'删除这次记录');await waitFor(cdp,'document.querySelector("[role=dialog][aria-label="删除这次记录？"]")');await clickText(cdp,'取消');await waitFor(cdp,'document.body.innerText.includes("新记录听感")');ok('delete cancel leaves record',true);
  await clickText(cdp,'删除这次记录');await clickText(cdp,'确认删除这次记录');await waitFor(cdp,'document.body.innerText.includes("这次记录已放进回收目录")');
  await clickText(cdp,'删除这次记录');await clickText(cdp,'确认删除这次记录');await waitFor(cdp,'document.body.innerText.includes("还没有听歌记录")');ok('delete success reaches empty state',true);
  await click(cdp,'document.querySelector(".listen-dialog .listen-close")');await waitFor(cdp,'!document.querySelector("[role=dialog]")');
  const voiceSel='select[aria-label="筛选学习记录的嗓子"]',versionSel='select[aria-label="筛选学习记录的来源或版本"]';
  await setValue(cdp,voiceSel,'鲸鲸-主声');await wait(100);ok('voice filter narrows learning records',await cdp.evaluate('document.querySelector(".listen-training-head").parentElement.innerText.includes("2 / 3 条")'));
  await setValue(cdp,versionSel,'来源 B / 版本 2');await wait(100);ok('source/version filter combines',await cdp.evaluate('document.querySelector(".listen-training-head").parentElement.innerText.includes("1 / 3 条")'));
  await clickText(cdp,'刷新');await waitFor(cdp,'document.body.innerText.includes("隔离验收歌")');
  await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:850,deviceScaleFactor:1,mobile:false});await cdp.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'}]});await clickText(cdp,'戳我戳我戳我');await waitFor(cdp,'document.querySelector("[role=dialog]")');const narrow=await cdp.evaluate('(()=>{const d=document.querySelector(".listen-dialog"),b=document.querySelector(".listen-dialog-body");return {dialog:d?.scrollWidth<=d?.clientWidth,body:b?.scrollWidth<=b?.clientWidth}})()');ok('narrow dark dialog is not horizontally clipped',narrow.dialog&&narrow.body,JSON.stringify(narrow));await screenshot(cdp,join(ARTIFACTS,'report-panel-narrow-dark.png'));await cdp.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'light'}]});await screenshot(cdp,join(ARTIFACTS,'report-panel-narrow-light.png'));
  cdp.close();browser.kill();await rm(profile,{recursive:true,force:true});http.close();
  console.log(JSON.stringify({ok:true,checks,artifacts:[join(ARTIFACTS,'report-panel.png'),join(ARTIFACTS,'report-panel-narrow-dark.png'),join(ARTIFACTS,'report-panel-narrow-light.png')]}));
} catch(e) {
  try{browser?.kill();}catch{} try{http?.close();}catch{} console.error(JSON.stringify({ok:false,error:e.message,checks,artifacts:ARTIFACTS}));process.exitCode=1;
}

