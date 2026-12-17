import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import test from 'node:test'
import assert from 'node:assert/strict'

const code = readFileSync(new URL('../src/ecosystem/an/web/chat-tools.js',import.meta.url),'utf8')
const create = runInNewContext(code + '\ncreateChatTools')
function storage() {
  const map = new Map()
  return {
    getItem:key=>map.get(key)??null,
    setItem:(key,value)=>map.set(key,value),
    removeItem:key=>map.delete(key)
  }
}
const line = {mine:false,at:1234,by:'星遥',text:'春天的海 <img> 🌊'}
test('an restores a chat draft only inside its connection and world',()=>{
  const local=storage()
  const a=create(local,'one:shore')
  assert.equal(a.restore(),'')
  assert.ok(a.save('  继续写\n'))
  assert.equal(create(local,'one:shore').restore(),'  继续写\n')
  assert.equal(create(local,'two:shore').restore(),'')
  assert.equal(create(local,'one:other').restore(),'')
  assert.ok(a.save(''))
  assert.equal(local.getItem(a.draftKey),null)
})
test('an does not overwrite or clear a newer draft in another tab',()=>{
  const local=storage()
  const a=create(local,'one'), b=create(local,'one')
  a.restore()
  b.restore()
  assert.ok(a.save('刚写的草稿'))
  assert.equal(b.save('旧页面'),false)
  assert.equal(b.save(''),false)
  assert.equal(b.restore(),'刚写的草稿')
})
test('an stars retain the original name, search text and allow repeated lines at different times',()=>{
  const local=storage()
  const a=create(local,'one')
  a.setStar(line,true)
  a.setStar({...line,by:'秋汐'},true)
  a.setStar({...line,at:5555},true)
  assert.equal(a.all().length,2)
  assert.equal(create(local,'other').all().length,0)
  assert.equal(a.search(a.all(),'星遥').length,2)
  assert.equal(a.search(a.all(),' IMG ').length,2)
  assert.equal(a.search(a.all(),'秋汐').length,0)
  assert.equal(a.setStar(line,false)[0].at,5555)
  assert.equal(a.all().length,1)
})
test('an leaves damaged or full local storage intact',()=>{
  const local=storage(), a=create(local,'scope')
  local.setItem(a.starKey,'bad')
  assert.throws(()=>a.setStar(line,true))
  assert.equal(local.getItem(a.starKey),'bad')
  local.removeItem(a.starKey)
  local.setItem=()=>{throw Error('storage full')}
  a.restore()
  assert.throws(()=>a.save('hello'))
  assert.throws(()=>a.setStar(line,true))
  assert.equal(a.all().length,0)
})
test('an quotes plain text without splitting emoji or modifying original content',()=>{
  const a=create(storage(),'a')
  assert.equal(a.quote(line),'引用星遥的话「春天的海 <img> 🌊」\n')
  assert.equal(a.quote({...line,text:'🌊'.repeat(181)}),'引用星遥的话「'+'🌊'.repeat(180)+'…」\n')
})

test('an draft recovery checks quota, conflicting edits and readback before handing off',()=>{
  const local=storage(), tools=create(local,'first:home')
  tools.restore()
  const put=local.setItem
  local.setItem=()=>{throw Error('quota')}
  assert.equal(tools.recoverDraft('留给明天'),false)
  local.setItem=()=>{}
  assert.equal(tools.recoverDraft('留给明天'),false)
  local.setItem=put
  put(tools.draftKey,'另一页')
  assert.equal(tools.recoverDraft('留给明天'),false)
  assert.equal(local.getItem(tools.draftKey),'另一页')
  local.removeItem(tools.draftKey)
  assert.ok(tools.recoverDraft('留给明天'))
  assert.equal(create(local,'first:home').restore(),'留给明天')
})
