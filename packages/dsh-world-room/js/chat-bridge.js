// 新小屋（3D 房间）→ 父页的轻量点击桥。
//
// 房间 iframe 里任意一次 pointerdown（捕获阶段、只读、不拦事件）都告诉父页：
//   { type: 'dsh-world:room-pointer' }
// 父页 dsh-world 收到后把展开的小屋聊天收成一行；书架/归档/画册打开时父页会自己忽略它。
// 同一件事不在这里做别的（不判断点到了什么、不改 DOM、不 preventDefault / stopPropagation）。
//
// 幂等：用 window 上的一个标记记录已安装；同一页面重复 import / 重复执行也只会挂一个监听。
// 若页面不在 iframe 里（或没有 DOM，例如 Node 下 import）则安静地什么都不做。

const FLAG = '__dshRoomChatBridge'
const win = typeof window !== 'undefined' ? window : null
const doc = typeof document !== 'undefined' ? document : win && win.document ? win.document : null

if (win && doc && !win[FLAG]) {
  const state = { installed: true, attached: false, posted: 0, handler: null }

  function onPointerDown() {
    // 只在被 iframe 嵌入时才通知父页；顶层窗口自己点自己不发。
    if (!win.parent || win.parent === win) return
    try {
      win.parent.postMessage({ type: 'dsh-world:room-pointer' }, '*')
      state.posted += 1
    } catch (e) {
      // 父页已经走了：安静忽略，绝不把异常抛回房间的事件流。
    }
  }

  state.handler = onPointerDown
  win[FLAG] = state

  function attach() {
    if (state.attached) return
    state.attached = true
    // capture: true 只抢“先看到”；监听器本身不调用 stopPropagation / preventDefault，事件照常走完。
    doc.addEventListener('pointerdown', onPointerDown, true)
  }

  // 等 DOM 就绪即可（脚本以 module 方式在 </body> 前引入时通常已经 interactive）。
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', attach, { once: true })
  else attach()
}
