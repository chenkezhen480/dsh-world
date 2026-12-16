import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const web = name => readFileSync(new URL('../src/ecosystem/an/web/' + name, import.meta.url), 'utf8')
const { atlas, createJourneyStore } = runInNewContext(web('voyage-map.js') + '\n' + web('journey-store.js')
  + '\n;({atlas,createJourneyStore})', {crypto})
const action = {action:'depart', art:'cape', minutes:5, bag:'camera', writer:false, serial:0}
function setup() {
  let time=1000
  const store = new Map()
  const local = {getItem:k=>store.get(k)??null, setItem:(k,v)=>store.set(k,v)}
  const open = (key='a')=>createJourneyStore(atlas,local,key,()=>time)
  return {open,store,advance:ms=>{time+=ms}}
}

test('an includes all 18 travel volumes with local WebP previews and a usable first destination',()=>{
  const previews=JSON.parse(web('atlas.json'))
  assert.equal(new Set(atlas.map(r=>r.id)).size,108)
  assert.equal(atlas.filter(r=>r.id==='cape')[0].unlock,0)
  for(let i=0;i<18;i++) assert.equal(atlas.filter(r=>r.region===i).length,6)
  for(const r of atlas) assert.match(previews[r.id],/^data:image\/webp;base64,UklGR/)
})

test('an travel waits for manual departure and delivers once after reopening without using the bridge',()=>{
  const {open,advance}=setup()
  assert.equal(open().view().trip,null)
  open().change(action,'鲸',()=>assert.fail('local card should not be sent'))
  assert.throws(()=>open().change(action,'鲸'))
  advance(299999)
  assert.equal(open().view().cards.length,0)
  advance(1)
  assert.equal(open().view().cards[0].source,'shore')
  assert.equal(open().view().cards.length,1)
  assert.equal(open('b').view().cards.length,0)
  assert.throws(()=>open().change(action,'鲸'))
  open().change({action:'star',no:1,value:true})
  assert.equal(open().view().cards[0].star,true)
})

test('an binds a sealed answer to the invitation, handles a one-line location and rejects late answers',()=>{
  const {open,advance}=setup()
  const sends=[]
  const trip=open().change({...action,writer:true,art:'surprise'},'鲸',(...args)=>sends.push(args)).trip
  assert.equal(sends.length,1)
  assert.equal(sends[0][2],trip.id)
  assert.ok(Array.from(sends[0][0]).length<=2000)
  assert.equal(open().seal('another','写错地方'),false)
  const place=atlas.find(r=>trip.choices.includes(r.id)).place
  assert.equal(open().seal(trip.id,'地点：'+place+'，把风寄给你。'),true)
  assert.equal(open().seal(trip.id,'重复'),false)
  assert.ok(!JSON.stringify(open().view()).includes('把风寄给你'))
  advance(300000)
  assert.equal(open().view().cards[0].text,'把风寄给你。')
  assert.equal(open().view().cards[0].source,'world')
  assert.equal(open().seal(trip.id,'迟到'),false)
})

test('an does not overwrite damaged mail or start a trip if queueing fails',()=>{
  const {open,store}=setup()
  assert.throws(()=>open().change({...action,writer:true},'鲸',()=>false))
  assert.equal(open().view().trip,null)
  store.set('a','{')
  assert.throws(()=>open().change(action,'鲸'))
  assert.equal(store.get('a'),'{')
})

test('an follows the current persona without stale bridge names replacing it or rewriting sealed cards',()=>{
  const html=web('page.html')
  const code=html.slice(html.indexOf("  var personName ="),html.indexOf("  var sheet = document.getElementById('sheet')"))
  const labels=[{dataset:{person:'请{name}出去玩'}},{dataset:{person:'{name}的衣橱'}}]
  const options=['sea','lake'].map(value=>({value,dataset:{originalName:'星遥'}}))
  const nodes={title:{textContent:'旧名'}, 'menu-title':{},'s-name':{},'room-frame':{},'world-pick':{options}}
  const document={getElementById:id=>nodes[id],querySelectorAll:()=>labels}
  const mailState={cards:[{trip:{name:'原名'}}]}
  const rename=runInNewContext(code+'\nshowName',{document,selectedWorld:'sea',mailState})
  rename(' 星遥 ',true)
  rename('旧名')
  assert.equal(document.title,'星遥')
  assert.equal(nodes['menu-title'].textContent,'星遥')
  assert.equal(options[0].textContent,'星遥 · sea')
  assert.equal(options[1].textContent,'星遥 · lake')
  assert.equal(labels[0].textContent,'请星遥出去玩')
  rename('秋汐 $&',true)
  rename('',true)
  assert.equal(labels[1].textContent,'秋汐 $&的衣橱')
  assert.equal(options[0].textContent,'秋汐 $&')
  assert.equal(options[1].textContent,'星遥')
  assert.equal(mailState.name,'秋汐 $&')
  assert.equal(mailState.cards[0].trip.name,'原名')
})
