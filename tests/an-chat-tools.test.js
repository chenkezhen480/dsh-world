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
  assert.throws(()=>a.setStar(line,true))
  assert.equal(a.all().length,0)
})
test('an quotes plain text without splitting emoji or modifying original content',()=>{
  const a=create(storage(),'a')
  assert.equal(a.quote(line),'引用星遥的话「春天的海 <img> 🌊」\n')
  assert.equal(a.quote({...line,text:'🌊'.repeat(181)}),'引用星遥的话「'+'🌊'.repeat(180)+'…」\n')
})
