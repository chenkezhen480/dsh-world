import fs from 'node:fs/promises';
const p='C:/Users/msi/.dsh/plugins/dsh-listen/lib/index.js';
let s=await fs.readFile(p,'utf8');
s=s.replace("import { randomUUID } from 'node:crypto';", "import { randomUUID } from 'node:crypto';\nimport { AsyncLocalStorage } from 'node:async_hooks';");
const begin=s.indexOf('export function run('),end=s.indexOf('\nasync function outputs',begin);
if(begin<0||end<0)throw new Error('run markers not found');
s=s.slice(0,begin)+`export function run(cmd,args,timeoutMs=900000,env={},signal) {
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
}`+s.slice(end);
s=s.replace("const errorText = r => [r.timedOut?", "const errorText = r => [r.cancelled?'运行已取消':null,r.timedOut?");
s=s.replace("  const invoke=(cmd,args,timeout)=>runner(cmd,args,timeout,env);",`  const execution = new AsyncLocalStorage();
  const checkCancelled=()=>{const signal=execution.getStore()?.signal;if(signal?.aborted)throw new Error('运行已取消');};
  const invoke=async(cmd,args,timeout)=>{
    checkCancelled();
    const r=await runner(cmd,args,timeout,env,execution.getStore()?.signal);
    checkCancelled();
    if(r.cancelled)throw new Error('运行已取消');
    return r;
  };`);
s=s.replace("  const safe = fn => async (args={}) => { try{return await fn(args);}catch(e){return {ok:false,text:e.message || String(e)};} };",`  const safe = fn => async (args={},exec={}) => execution.run({signal:exec?.signal},async()=>{
    try{checkCancelled();const result=await fn(args);checkCancelled();return result;}
    catch(e){return {ok:false,cancelled:!!exec?.signal?.aborted,text:e.message || String(e)};}
  });`);
s=s.replace("    path=await file(path);", "    checkCancelled();\n    path=await file(path);");
s=s.replace("      const result=await action(path,dir);", "      const result=await action(path,dir);\n      checkCancelled();");
s=s.replace("data={...data,status:'failed',error:e.message", "data={...data,status:execution.getStore()?.signal?.aborted?'cancelled':'failed',error:e.message");
await fs.writeFile(p,s);
console.log('Added per-execution cancellation propagation and process-tree cleanup.');
