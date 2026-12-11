import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const loadPlugin=async()=>{
  const states=[],effects=[];
  let cursor=0;
  const React={
    Fragment:Symbol('Fragment'),
    createElement:(type,props,...children)=>({type,props:props||{},children}),
    useState:(initial)=>{
      const i=cursor++;
      if(!(i in states))states[i]=initial;
      return [states[i],next=>{states[i]=typeof next==='function'?next(states[i]):next;}];
    },
    useEffect:fn=>effects.push(fn)
  };
  const issued=[],revoked=[];
  const objectUrls={
    createObjectURL:blob=>{assert.equal(blob.size,4);issued.push('blob:original');return 'blob:original';},
    revokeObjectURL:url=>revoked.push(url)
  };
  let calls=0,plugin;
  const context={
    window:{__ModuleLoader__:{load:p=>{plugin=p.factory(()=>React)}}},
    URL:objectUrls,AbortController,
    fetch:async (_url,options)=>{
      calls++;assert.equal(options.credentials,'same-origin');
      return {ok:true,blob:async()=>new Blob(['test'],{type:'audio/mpeg'})};
    }
  };
  vm.runInNewContext(await readFile(new URL('../lib/client.js',import.meta.url),'utf8'),context);
  return {plugin,React,cursor:()=>cursor,reset:()=>{cursor=0;effects.length=0;},effects,objectUrls,issued,revoked,count:()=>calls};
};

test('详情页只播原曲，听感挪到「分析报告和听感」浮层里', async()=>{
  const {plugin,effects,revoked,issued,count,reset}=await loadPlugin();
  const song={
    id:'song',version:'v1',title:'测试',artist:'未记',durationSec:60,
    audio:[{kind:'source',key:'source-key',sha256:'source-hash',file:'orig.mp3',source:null},
      {kind:'mix',key:'mix-key',sha256:'mix-hash',file:'mix.mp3'}],
    lyrics:{available:false,key:null,origin:'未记',method:'未记',hit:null},
    problems:[],training:{label:'已学',state:'done',voice:'未记',model:'未记',modelVersion:'未记'},
    source:{status:'unverified'},machine:{estimatedBpm:null},
    judgments:[{audioSha256:'source-hash',text:'原曲听感',at:'今天'},
      {audioSha256:'mix-hash',text:'演唱版听感',at:'昨天'}],
    records:[{id:'rec-1',createdAt:'2026-12-07T04:42:48.878Z',conditions:{source:'本地音源',hasLocalLrc:true},marker:'',
      stale:false,reports:[],judgments:[{text:'原曲听感',at:'2026-12-07T04:50:00.000Z'}]}],
    legacyJudgments:[],reports:[]
  };
  const render=()=>{reset();return plugin.__test.Detail({song});};
  const walk=node=>{
    if(Array.isArray(node))return node.flatMap(walk);
    if(!node||typeof node!=='object')return [];
    return [node,...(node.children||[]).flatMap(walk)];
  };
  const first=render();
  assert.equal(walk(first).filter(x=>x.type==='audio').length,0);
  assert.equal(effects.length,2);
  const dispose=effects[1]();
  await new Promise(resolve=>setTimeout(resolve,0));
  const nodes=walk(render());
  const audios=nodes.filter(x=>x.type==='audio');
  assert.equal(audios.length,1);
  assert.equal(audios[0].props.src,'blob:original');
  assert.equal(audios[0].props.controls,true);
  assert.equal(audios[0].props.preload,'metadata');
  assert.equal(audios[0].props.autoPlay,undefined);
  assert.equal(count(),1);
  // 报告和听感不再铺在详情页，只有一个按钮开着它。
  assert.ok(nodes.some(x=>x.children?.includes('戳我戳我戳我')));
  assert.ok(nodes.some(x=>x.children?.includes('分析报告和听感')));
  assert.ok(!nodes.some(x=>x.children?.includes('原曲听感')));
  assert.ok(!nodes.some(x=>x.children?.includes('演唱版听感')));
  // 机器测量留在外面：学歌之前要扫一眼。
  assert.ok(nodes.some(x=>x.children?.includes('机器测量')));
  const fieldLabels=nodes.map(x=>x.props?.label).filter(Boolean);
  assert.ok(fieldLabels.includes('学歌插件估速'));
  assert.ok(fieldLabels.includes('调性'));
  // 学习记录旁边那两个筛选栏（Learning 是组件引用，得单独渲染）。
  reset();
  const learning=walk(plugin.__test.Learning({song}));
  const selects=learning.filter(x=>x.type==='select');
  assert.equal(selects.length,2);
  assert.deepEqual(selects.map(s=>s.props['aria-label']),['筛选学习记录的嗓子','筛选学习记录的来源或版本']);
  dispose();
  assert.deepEqual(revoked,issued);
});

test('记录按旧到新排，条件文字写清来源、LRC 和自定义标记', async()=>{
  const {plugin}=await loadPlugin();
  const {sortedRecords,conditionText,trainingRows,matchingRecords}=plugin.__test;
  const records=[
    {id:'b',createdAt:'2026-12-08T02:00:00.000Z',conditions:{source:'本地音源',hasLocalLrc:true}},
    {id:'a',createdAt:'2026-12-07T02:00:00.000Z',conditions:{source:'本地音源',hasLocalLrc:false}}
  ];
  assert.deepEqual(sortedRecords(records).map(r=>r.id),['a','b']);
  assert.equal(conditionText({conditions:{source:'本地音源',hasLocalLrc:false}}),'本地音源 · 无本地 LRC');
  assert.equal(conditionText({conditions:{source:'本地音源',hasLocalLrc:null}}),'本地音源 · 当时 LRC 未记录');
  assert.equal(conditionText({conditions:{source:'本地音源',hasLocalLrc:true},marker:'耳机听'}),'本地音源 · 有本地 LRC · 标记：耳机听');
  assert.deepEqual(matchingRecords(records,'标记').map(r=>r.id),[]);
  const rows=trainingRows({training:{label:'已学',state:'done',voice:'jingjing1204b',model:'m',modelVersion:'mv',endedAt:1},version:'0123456789abcdef',source:{origin:'青鱼提供的本地音源'}});
  assert.equal(rows[0].sourceVersion,'青鱼提供的本地音源 · 版本 01234567');
  assert.equal(rows[0].voice,'jingjing1204b');
});
