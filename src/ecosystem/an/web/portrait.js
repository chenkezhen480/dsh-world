// The header portrait is independent from the animated companion.
var portraitKey = 'an.avatar:' + currentWorld()
var portraitOverride = '', companionFace = 'avatar?state=ok'
try {
  const saved = localStorage.getItem(portraitKey)
  if (saved?.startsWith('data:image/webp;base64,') || saved?.startsWith('data:image/png;base64,')) portraitOverride = saved
} catch {}
function setPortrait(src) {
  companionFace = src
  document.getElementById('dot-img').src = portraitOverride || src
}
setPortrait(companionFace)
function editAvatar() {
  const dialog = el('dialog','portrait')
  dialog.setAttribute('aria-label','头像和形象')
  const picker = el('input')
  picker.type = 'file'
  picker.accept = 'image/jpeg,image/png,image/webp,image/gif,image/avif'
  picker.hidden = true
  const canvas = el('canvas'), ctx = canvas.getContext('2d')
  canvas.width = canvas.height = 320
  const zoom = el('input'), error = el('small')
  zoom.type = 'range'
  zoom.setAttribute('aria-label','缩放头像')
  zoom.min = 1
  zoom.max = 4
  zoom.step = 0.02
  zoom.value = 1
  let img, x = 0, y = 0, drag, ticket = 0
  function draw() {
    if (!img) return
    const scale = 320 * zoom.value / Math.min(img.width,img.height)
    const w = img.width * scale, h = img.height * scale
    x = Math.max(160 - w/2,Math.min(w/2 - 160,x))
    y = Math.max(160 - h/2,Math.min(h/2 - 160,y))
    ctx.clearRect(0,0,320,320)
    ctx.drawImage(img,160 - w/2 + x,160 - h/2 + y,w,h)
  }
  canvas.onpointerdown = e => {
    canvas.setPointerCapture(e.pointerId)
    drag = [e.clientX,e.clientY,x,y]
  }
  canvas.onlostpointercapture = () => {drag = null}
  canvas.onpointermove = e => {
    if (!drag) return
    x = drag[2]+(e.clientX-drag[0])*320/canvas.clientWidth
    y = drag[3]+(e.clientY-drag[1])*320/canvas.clientWidth
    draw()
  }
  zoom.oninput = draw
  async function preview(file) {
    const serial = ++ticket
    const source = new Image()
    save.disabled = true
    error.textContent = ''
    try {
      if (file && (file.size > 20*1024*1024 || !/^image\/(png|jpeg|webp|gif|avif)$/.test(file.type))) throw Error()
      source.src = file ? URL.createObjectURL(file) : portraitOverride || companionFace
      await source.decode()
      if (serial !== ticket || !dialog.open) return
      img = source
      x = y = 0
      zoom.value = 1
      draw()
      save.disabled = !file
    } catch { if(serial === ticket) error.textContent = '请换一张 20 MB 以内的图片' }
    finally { if (source.src.startsWith('blob:')) URL.revokeObjectURL(source.src) }
  }
  picker.onchange = () => {if (picker.files.length) preview(picker.files[0]);picker.value=''}
  function commit(value) {
    try {
      if(value) localStorage.setItem(portraitKey,value)
      else localStorage.removeItem(portraitKey)
      portraitOverride = value
      setPortrait(companionFace)
      dialog.close()
    } catch { error.textContent = '本机存储不足，头像未变更' }
  }
  const save = button('保存头像',()=>commit(canvas.toDataURL('image/webp',.9)),'primary')
  dialog.append(personLabel(el('h2'),'{name}的头像和形象'),canvas,zoom,
    el('small','','拖动调整位置 · 仅在本机当前世界生效'),picker,
    button('从相册选择',()=>picker.click()),save,error,
    button('恢复跟随形象',()=>commit('')),
    personLabel(button('',()=>{dialog.close();wardrobe.open()}),'打开{name}的衣橱'),
    button('取消',()=>dialog.close()))
  document.body.append(dialog)
  dialog.onclose = ()=>dialog.remove()
  dialog.showModal()
  preview()
}
