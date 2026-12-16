// Only public paintings are shared across worlds. No photos or chat data here.
var artPreviews = /* AN_ATLAS */null
function artDatabase() {
  return new Promise((resolve,reject)=>{
    const request = indexedDB.open('an-public-art',1)
    request.onupgradeneeded=()=>request.result.createObjectStore('packs')
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>reject(request.error)
  })
}
async function paintings(file) {
  const db=await artDatabase()
  try {
    if (file) {
      if(file.size>25000000)throw Error('画册过大')
      const data=JSON.parse(await file.text())
      if(data.format!=='an-art-1' || !atlas.every(({id})=>{
        const value=data.pictures?.[id]
        return typeof value==='string' && value.startsWith('UklGR') && value.length<1000000 && /^[a-zA-Z0-9+/]+=*$/.test(value)
      }))throw Error('请选择完整的岸 108 景画册')
      const pictures=Object.fromEntries(atlas.map(({id})=>[id,'data:image/webp;base64,'+data.pictures[id]]))
      await new Promise((resolve,reject)=>{
        const tx=db.transaction('packs','readwrite')
        tx.oncomplete=resolve
        tx.onabort=()=>reject(Error('本机没有足够空间保存高清画册'))
        tx.objectStore('packs').put(pictures,'hd')
      })
      embeddedPaintings=pictures
    } else {
      embeddedPaintings=await new Promise((resolve,reject)=>{
        const q=db.transaction('packs').objectStore('packs').get('hd')
        q.onsuccess=()=>resolve(q.result)
        q.onerror=()=>reject(q.error)
      })
    }
    if (embeddedPaintings)document.querySelector('#art-menu span').textContent='已载入 108 景原画 · 重新选择画册'
  } finally {db.close()}
}
document.getElementById('art-menu').onclick=()=>{
  const picker=el('input')
  picker.type='file'
  picker.accept='.anart,application/json,application/octet-stream'
  picker.onchange=async ()=>{
    if(!picker.files.length)return
    try {await paintings(picker.files[0]);closeSheet();toast('108 景已导入，重新打开明信片即可查看')}
    catch(e){toast(e.message || '未能载入画册')}
  }
  picker.click()
}
void paintings().catch(()=>{})
