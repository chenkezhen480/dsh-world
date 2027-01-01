/**
 * dsh-world — 外围渠道与小屋控制台扩展（由 scripts/build-client.mjs 与 packages/core/client/core.js 拼装）。
 */
function createHandbookSettingsWindow(react) {
  var h = react.createElement, useState = react.useState, useEffect = react.useEffect, useRef = react.useRef
  var DIALOG_CSS = '.dw-handbook-dialog{position:fixed;inset:0;margin:0;width:100%;height:100%;max-width:none;max-height:none;box-sizing:border-box;padding:0;border:0;background:transparent;overflow:hidden}.dw-handbook-dialog[open]{display:flex;flex-direction:column}.dw-handbook-dialog::backdrop{background:#171b28}'
  function SelectedHandbookWorld(props) {
    var components = useState(function () { return worldConsole(react, props.worldId, createEcosystemConsole) })[0]
    return h(components.HandbookConsole, {
      worlds: props.worlds,
      onSelectWorld: props.onSelectWorld,
      onReturnCottage: props.onReturnCottage,
      onReturnSession: props.onReturnSession,
    })
  }
  return function CottageSettingsWindow(props) {
    var dialog = useRef(null)
    var worldState = useState(function () { return props.worldId ? { ids: [props.worldId], id: props.worldId } : null }), selection = worldState[0], setWorld = worldState[1]
    var errorState = useState(''), error = errorState[0], setError = errorState[1]
    useEffect(function () {
      var alive = true
      if (dialog.current && !dialog.current.open) { try { dialog.current.showModal() } catch (e) {} }
      loadWorldSelection().then(function (result) {
        if (!alive) return
        var id = props.worldId && result.ids.indexOf(props.worldId) !== -1 ? props.worldId : initialWorld(result)
        setWorld({ ids: result.ids, id: id })
      }, function (e) { if (alive) setError(String(e.message || e)) })
      return function () { alive = false }
    }, [])
    function choose(nextId) {
      if (!nextId || (selection && nextId === selection.id)) return
      setWorld(function (prev) { return { ids: prev ? prev.ids : [nextId], id: nextId } })
      void saveWorldSelection(nextId)
    }
    function returnCottage() {
      if (props.onReturnCottage) props.onReturnCottage()
      else if (props.close) props.close()
    }
    return h('dialog', {
      className: 'dw-cottage dw-handbook-dialog',
      ref: dialog,
      'aria-label': '小屋手账设置',
      onCancel: function (event) { event.preventDefault(); returnCottage() },
    },
      h('style', null, DIALOG_CSS),
      selection && selection.id
        ? h(SelectedHandbookWorld, {
            key: selection.id,
            worldId: selection.id,
            worlds: selection.ids,
            onSelectWorld: choose,
            onReturnCottage: returnCottage,
            onReturnSession: props.close,
          })
        : h('div', { className: 'dw-memory-status' },
            h('p', { role: error ? 'alert' : 'status' }, error || (selection ? '没有已加载的世界' : '正在打开小屋设置…')),
            h('button', { type: 'button', onClick: returnCottage }, '返回小屋')))
  }
}

function createEcosystemConsole(c) {
    var h = c.h, useState = c.useState, useEffect = c.useEffect, useRef = c.useRef
    var prefix = c.prefix, getFrom = c.getFrom, postTo = c.postTo, api = c.api, post = c.post, failedTo = c.failedTo
    var Status = c.Status, Card = c.Card, KV = c.KV, list = c.list, clock = c.clock, local = c.local, remaining = c.remaining
    var notifyLaunchChange = c.notifyLaunchChange
    /** QQ 那几扇门在自己的前缀下（…/qq/*），不和 console 混在一起。 */
    function qqGet(path) { return getFrom(prefix + '/qq/', path) }
    function qqPost(path, body) { return postTo(prefix + '/qq/', path, body) }
    function Wechat(props) {
      var w = props.wechat, zone = props.zone
      var contextState = useState(String(w.contextMessages)), context = contextState[0], setContext = contextState[1]
      var bufferState = useState(String(w.bufferSeconds)), buffer = bufferState[0], setBuffer = bufferState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var age = w.lastContactAt ? Date.now() - new Date(w.lastContactAt).getTime() : null
      var contacted = age != null && age < 30000, offline = contacted && w.account === 'offline'
      var ad = w.adapter
      var blocked = ad && ad.needsHuman
      var stateText = blocked ? '● 有消息待核对，适配器已停' : !contacted ? (ad && ad.building ? '● 正在重新构建原生桥' : ad && ad.running ? '● 适配器启动中' : ad && ad.error ? '● 适配器没能启动' : w.lastContactAt ? '● 适配器已断开' : '● 等待适配器') : offline ? '● 微信离线，等待重新登录' : '● 已连接'
      var adMsgState = useState(''), adMsg = adMsgState[0], setAdMsg = adMsgState[1]
      function restartAdapter() {
        setAdMsg('正在重启…')
        post('wechat-adapter', {}).then(function () { setAdMsg('已重启'); if (props.onSaved) props.onSaved() }, function (e) { setAdMsg('重启失败：' + (e.message || e)) })
      }
      function save() {
        var c = String(context).trim() === '' ? null : Number(context), b = String(buffer).trim() === '' ? null : Number(buffer)
        if (c !== null && !(Number.isInteger(c) && c >= 1 && c <= 20)) { setMsg('请填 1–20 的整数，留空恢复默认 5'); return }
        if (b !== null && !(b >= 0 && b <= 30)) { setMsg('请填 0–30 秒，留空恢复默认 3'); return }
        post('wechat', { contextMessages: c, bufferSeconds: b }).then(function () {
          setMsg('已保存。适配器下次轮询时同步，当前这一批沿用原值。')
          if (c === null) setContext('5'); if (b === null) setBuffer('3')
          if (props.onSaved) props.onSaved()
        }, failedTo(setMsg))
      }
      // 选的是哪个私聊是伙伴自己的微信；适配器没连上时名单是空的，已选的那个照样列着。
      var partnerMsgState = useState(''), partnerMsg = partnerMsgState[0], setPartnerMsg = partnerMsgState[1]
      var chats = (w.privateChats || []).slice()
      if (w.partner && !chats.some(function (c) { return c.id === w.partner })) chats.unshift({ id: w.partner, name: w.partner })
      function choosePartner(e) {
        var id = e.target.value
        setPartnerMsg('正在保存…')
        post('wechat', { partner: id || null }).then(function () {
          setPartnerMsg(id ? '已保存。我下次重读记忆时（新会话、压缩后），你在微信上说的话就写成你说的。' : '已取消。')
          if (props.onSaved) props.onSaved()
        }, failedTo(setPartnerMsg))
      }
      return h(Card, { title: '微信', delay: 300 },
        h('div', null, h('span', { className: 'dw-big ' + (contacted && !offline ? 'dw-ok' : 'dw-bad') }, stateText)),
        KV([
          ['最近联系', w.lastContactAt ? local(w.lastContactAt, zone) : '—'],
          ['绑定账号', w.accountId || '—'],
          ad ? ['适配器', ad.running ? '由插件管理 · 运行中' + (ad.restarts ? '（已重启 ' + ad.restarts + ' 次）' : '') : '由插件管理 · 已退出' + (ad.error ? '：' + ad.error : ad.lastExit ? '（' + ad.lastExit + '），等待重启' : '')] : null,
          ['聊天', w.accountId ? w.chats + ' 个' : '—'],
          ['待发送', String(w.pending)],
          ['待核对', h('span', { className: w.uncertain ? 'dw-bad' : '' }, String(w.uncertain))],
        ]),
        w.uncertain ? h('div', { className: 'dw-muted' }, '发送结果不明的消息不会自动重发，请在微信里核对后用适配器 acknowledge 确认。') : null,
        blocked ? h('div', { className: 'dw-bad' }, '上次有消息处理到一半、结果不明。先在微信里核对是否真的发出，再用适配器的 acknowledge 确认（见适配器 README），然后点下面的重启。') : null,
        ad ? h('div', { className: 'dw-bar' }, h('button', { className: 'dw-btn', onClick: restartAdapter }, '重启适配器'), adMsg ? h('span', { className: adMsg.indexOf('失败') >= 0 ? 'dw-bad' : 'dw-muted' }, adMsg) : null) : null,
        h('div', { className: 'dw-setting' },
          h('input', { type: 'text', inputMode: 'numeric', 'aria-label': '群聊读取上文条数', placeholder: '上文条数，默认 5', value: context, onChange: function (e) { setContext(e.target.value); setMsg('') } }),
          h('input', { type: 'text', inputMode: 'decimal', 'aria-label': '消息缓冲秒数', placeholder: '缓冲秒数，默认 3', value: buffer, onChange: function (e) { setBuffer(e.target.value); setMsg('') } }),
          h('button', { className: 'dw-btn', onClick: save }, '保存')),
        h('div', { className: 'dw-muted' }, '群聊里被 @ 时，上文按消息条数算。缓冲是收到消息后等对方说完的秒数。同一个人又发来消息时重新计时，安静下来再合成一条交给我，最多等 30 秒。填 0 就直接交给我。'),
        h(Status, { msg: msg }),
        h('div', { className: 'dw-setting' },
          h('label', null, '你的微信 ', h('select', { value: w.partner || '', 'aria-label': '伙伴的微信', onChange: choosePartner },
            h('option', { value: '' }, '不设'),
            chats.map(function (c) { return h('option', { key: c.id, value: c.id }, c.name || c.id) })))),
        h('div', { className: 'dw-muted' }, '选你和我的那个私聊，我的记忆里就会把你在微信上说的话记为你说的。留空时用这个私聊里对方的微信昵称。'),
        h(Status, { msg: partnerMsg }))
    }
    /** QQ：她自己那条 OneBot 通道（原生）。 */
    function Qq(props) {
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      /** 改通道的开关：一次给的几项一起生效；`done` 拿到通道的新状态，说一句结果。 */
      function change(body, done) {
        setBusy(true); setMsg('')
        qqPost('native', body).then(function (state) {
          setMsg(done ? done(state) : '')
          if (props.onSaved) props.onSaved()
        }, function (e) { setMsg('失败：' + ((e && e.message) || e)) }).then(function () { setBusy(false) })
      }
      // 静默：给一个时间点，到点前只收不回，到点自己醒；null 立刻恢复。
      var muteState = useState(''), muteAt = muteState[0], setMuteAt = muteState[1]
      function muteUntil(local) {
        var at = new Date(local)
        if (isNaN(at.getTime())) { setMsg('这个时间看不懂，重挑一下'); return }
        change({ mutedUntil: at.toISOString() })
      }
      // 合批窗口：同一个人在这么多秒内连发几句，合成一次问。填 0 就是每句单独回。
      var quietState = useState(''), quiet = quietState[0], setQuiet = quietState[1]
      useEffect(function () {
        var ms = props.native && typeof props.native.batchQuietMs === 'number' ? String(Math.round(props.native.batchQuietMs / 1000)) : ''
        setQuiet(function (cur) { return cur === '' ? ms : cur })
      }, [props.native && props.native.batchQuietMs])
      function saveQuiet() {
        var sec = Number(String(quiet).trim())
        if (!isFinite(sec) || sec < 0 || sec > 30) { setMsg('填 0 到 30 之间的秒数（一批最多等 30 秒）'); return }
        change({ batchQuietMs: Math.round(sec * 1000) })
      }
      // 单轮回复超时：默认 10 分钟，允许 1–60 分钟。
      var timeoutState = useState(''), timeoutMin = timeoutState[0], setTimeoutMin = timeoutState[1]
      useEffect(function () {
        var ms = props.native && typeof props.native.replyTimeoutMs === 'number' ? String(Math.round(props.native.replyTimeoutMs / 60000)) : ''
        setTimeoutMin(function (cur) { return cur === '' ? ms : cur })
      }, [props.native && props.native.replyTimeoutMs])
      function saveTimeout(nextMin) {
        var min = nextMin !== undefined ? nextMin : Number(String(timeoutMin).trim())
        if (!Number.isInteger(min) || min < 1 || min > 60) { setMsg('填 1 到 60 之间的整数分钟数'); return }
        setTimeoutMin(String(min))
        change({ replyTimeoutMs: min * 60000 })
      }
      // 白名单：谁的话能进来。一行一个号（私聊或群）加备注，存的时候仍是 allowPrivate/allowGroups 两个数组；
      // 备注走 aliases，只影响显示。每行有自己的 key：号码是正在改的字，拿它当 key 的话每敲一个字输入框都会重建。
      var savedAliases = (props.native && props.native.aliases) || {}
      var savedPrivate = props.native ? props.native.allowPrivateIds || [] : []
      var allowIds = props.native ? savedPrivate.concat(props.native.allowGroupsIds || []) : []
      var allowRowsFrom = allowIds.join('|') + '|' + JSON.stringify(savedAliases)
      var allowRowsState = useState({ from: '', rows: [], next: 0 }), allowRows = allowRowsState[0], setAllowRows = allowRowsState[1]
      useEffect(function () {
        setAllowRows(function (current) {
          if (current.from === allowRowsFrom) return current
          var rows = allowIds.map(function (id, index) {
            return { key: current.next + index, id: id, kind: index < savedPrivate.length ? 'private' : 'group', note: savedAliases[id] || '' }
          })
          return { from: allowRowsFrom, rows: rows, next: current.next + rows.length }
        })
      }, [allowRowsFrom])
      function patchRow(key, patch) {
        setAllowRows(function (current) {
          var rows = current.rows.map(function (row) { return row.key === key ? Object.assign({}, row, patch) : row })
          return { from: current.from, rows: rows, next: current.next }
        })
      }
      function addAllowRow() {
        setAllowRows(function (current) {
          return { from: current.from, rows: current.rows.concat([{ key: current.next, id: '', kind: 'private', note: '' }]), next: current.next + 1 }
        })
      }
      function dropAllowRow(key) {
        setAllowRows(function (current) {
          return { from: current.from, rows: current.rows.filter(function (row) { return row.key !== key }), next: current.next }
        })
      }
      function saveAllow() {
        var aliasesOut = {}, people = [], groups = [], wrong = ''
        allowRows.rows.forEach(function (row) {
          var id = String(row.id).trim()
          if (!/^[0-9]+$/.test(id)) { if (!wrong) wrong = id || '(空)'; return }
          if (row.note.trim()) aliasesOut[id] = row.note.trim().slice(0, 100)
          var list = row.kind === 'group' ? groups : people
          if (list.indexOf(id) < 0) list.push(id)
        })
        if (wrong) { setMsg('请填 QQ 号：「' + wrong + '」不是号码'); return }
        change({ allowPrivate: people, allowGroups: groups, aliases: aliasesOut }, function () {
          return people.length || groups.length ? '名单存好了：私聊 ' + people.length + ' 个、群 ' + groups.length + ' 个' : '名单存好了：现在谁的话都不收'
        })
      }
      // 每个群自己的接话规矩。map 里没有这个群 = 跟着全局 groupTrigger 走；
      // 只交 mention/all 上去，选「跟着默认」就把这个键从 map 里删掉。
      var groups = (function (n) {
        var list = []
        if (!n) return list
        ;(n.allowGroupsIds || []).forEach(function (id) { if (list.indexOf(id) < 0) list.push(id) })
        Object.keys(n.groupTriggers || {}).forEach(function (id) { if (list.indexOf(id) < 0) list.push(id) })
        return list
      })(props.native)
      var savedTriggers = (props.native && props.native.groupTriggers) || {}
      var triggersFrom = groups.join('|') + '|' + JSON.stringify(savedTriggers)
      var triggerState = useState({ from: '', map: {} }), triggerMap = triggerState[0].map, setTrigger = triggerState[1]
      // 唤醒词：打开时填上已存的词，之后只在存下的词变了时重填，不覆盖正在加的那个。
      var kwState = useState({ from: '', words: null, draft: '' }), kw = kwState[0], setKw = kwState[1]
      var kwFrom = props.native ? JSON.stringify(props.native.groupKeywords || []) : ''
      useEffect(function () {
        setKw(function (old) { return old.from === kwFrom ? old : { from: kwFrom, words: kwFrom ? JSON.parse(kwFrom) : null, draft: '' } })
      }, [kwFrom])
      useEffect(function () {
        setTrigger(function (current) {
          if (current.from === triggersFrom) return current
          var map = {}
          Object.keys(savedTriggers).forEach(function (id) { map[id] = savedTriggers[id] })
          return { from: triggersFrom, map: map }
        })
      }, [triggersFrom])
      function pickTrigger(id, value) {
        setTrigger(function (current) {
          var map = {}
          Object.keys(current.map).forEach(function (key) { map[key] = current.map[key] })
          if (value === 'mention' || value === 'all') map[id] = value
          else delete map[id]
          return { from: current.from, map: map }
        })
      }
      function saveTriggers() {
        var map = {}, wrong = ''
        Object.keys(triggerMap).forEach(function (id) {
          if (!/^[0-9]+$/.test(id)) { if (!wrong) wrong = id; return }
          if (triggerMap[id] === 'mention' || triggerMap[id] === 'all') map[id] = triggerMap[id]
        })
        if (wrong) { setMsg('群号只能是数字：「' + wrong + '」不是号码'); return }
        change({ groupTriggers: map }, function () {
          var count = Object.keys(map).length
          return count ? '存好了：' + count + ' 个群有自己的规矩，其余跟着默认' : '存好了：现在每个群都跟着默认走'
        })
      }
      function saveKeywords() {
        var words = (kw.words || []).filter(function (w) { return w && w.trim() })
        var draft = kw.draft.trim()
        if (draft) words.push(draft)
        var bad = words.find(function (w) { return w.length > 32 })
        if (bad) { setMsg('唤醒词最长 32 个字：「' + bad.slice(0, 12) + '…」太长了'); return }
        change({ groupKeywords: words }, function () {
          return words.length ? '已保存 ' + words.length + ' 个唤醒词。群聊设为「只接被叫到的」时，带其中一个就算在叫我。' : '已清空唤醒词。群聊设为「只接被叫到的」时，只认 @ 和引用我的消息。'
        })
      }
      function dropKeyword(i) {
        setKw(function (old) { var words = (old.words || []).slice(); words.splice(i, 1); return { from: old.from, words: words, draft: old.draft } })
      }
      // 热配置：wsUrl / accessToken / ownerQQ / groupTrigger
      var connFrom = props.native ? JSON.stringify([props.native.url || '', props.native.ownerQQ || '', props.native.groupTrigger || 'mention']) : ''
      var connState = useState({ from: '', wsUrl: '', accessToken: '', ownerQQ: '', groupTrigger: 'mention' })
      var conn = connState[0], setConn = connState[1]
      useEffect(function () {
        if (!props.native) return
        setConn(function (old) {
          if (old.from === connFrom) return old
          return {
            from: connFrom,
            wsUrl: props.native.url || '',
            accessToken: '',
            ownerQQ: props.native.ownerQQ || '',
            groupTrigger: props.native.groupTrigger || 'mention',
          }
        })
      }, [connFrom])
      var clientPathFrom = (props.native && props.native.clientPath) || ''
      var clientPathState = useState({ from: '', value: '' }), clientPathBox = clientPathState[0], setClientPathBox = clientPathState[1]
      var webuiFrom = (props.native && props.native.webuiUrl) || ''
      var webuiState = useState({ from: '', value: '' }), webuiBox = webuiState[0], setWebuiBox = webuiState[1]
      var launchingState = useState(false), launching = launchingState[0], setLaunching = launchingState[1]
      var launchMsgState = useState({ ok: true, text: '' }), launchMsg = launchMsgState[0], setLaunchMsg = launchMsgState[1]
      useEffect(function () {
        if (!props.native) return
        setClientPathBox(function (old) {
          if (old.from === clientPathFrom) return old
          return { from: clientPathFrom, value: clientPathFrom }
        })
      }, [clientPathFrom])
      useEffect(function () {
        if (!props.native) return
        setWebuiBox(function (old) {
          if (old.from === webuiFrom) return old
          return { from: webuiFrom, value: webuiFrom }
        })
      }, [webuiFrom])
      function saveClientPath() {
        setLaunchMsg({ ok: true, text: '' })
        change({ clientPath: clientPathBox.value.trim() }, function () {
          setLaunchMsg({ ok: true, text: '路径已保存' })
          return 'OneBot 客户端路径已保存'
        })
      }
      function saveWebuiUrl() {
        setLaunchMsg({ ok: true, text: '' })
        change({ webuiUrl: webuiBox.value.trim() }, function () {
          setLaunchMsg({ ok: true, text: 'WebUI 地址已保存' })
          return 'OneBot WebUI 地址已保存'
        })
      }
      function openWebui() {
        var url = webuiBox.value.trim()
        if (!url) { setLaunchMsg({ ok: false, text: '请先填写 OneBot WebUI 地址（如 http://127.0.0.1:5099）' }); return }
        if (!/^https?:\/\//i.test(url)) { setLaunchMsg({ ok: false, text: 'WebUI 地址需要以 http:// 或 https:// 开头' }); return }
        if (url !== webuiFrom) change({ webuiUrl: url })
        if (typeof window !== 'undefined' && typeof window.open === 'function') {
          window.open(url, '_blank', 'noopener,noreferrer')
        }
        setLaunchMsg({ ok: true, text: '已打开 WebUI：' + url })
      }
      function launchOneBotClient() {
        var target = clientPathBox.value.trim()
        if (!target) { setLaunchMsg({ ok: false, text: '请先填写 OneBot 客户端启动路径' }); return }
        if (launching || busy) return
        setLaunching(true); setBusy(true); setMsg(''); setLaunchMsg({ ok: true, text: '' })
        qqPost('launch-client', { clientPath: target }).then(function (res) {
          var text = (res && res.message) || '已发送启动指令'
          setLaunchMsg({ ok: true, text: text })
          setMsg(text)
          if (props.onSaved) props.onSaved()
        }, function (e) {
          var text = '启动失败：' + ((e && e.message) || e)
          setLaunchMsg({ ok: false, text: text })
          setMsg(text)
        }).then(function () {
          setLaunching(false); setBusy(false)
        })
      }
      function patchConn(p) {
        setConn(function (old) { return Object.assign({}, old, p) })
      }
      function saveConn() {
        var patch = {
          wsUrl: conn.wsUrl.trim(),
          ownerQQ: conn.ownerQQ.trim(),
          groupTrigger: conn.groupTrigger,
        }
        if (conn.accessToken) patch.accessToken = conn.accessToken
        change(patch, function () {
          setConn(function (old) { return Object.assign({}, old, { accessToken: '' }) })
          return '连接设置已保存并热生效'
        })
      }
      function allowBlocked(item) {
        var label = (item.kind === 'group' ? '群 ' : '私聊 ') + item.id + (item.name && item.name !== item.id ? '（' + item.name + '）' : '')
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm('确定把 ' + label + ' 加入白名单并放行吗？')) return
        var n = props.native || {}
        var people = (n.allowPrivateIds || []).slice()
        var groupsList = (n.allowGroupsIds || []).slice()
        var aliasesOut = Object.assign({}, n.aliases || {})
        if (item.kind === 'group') {
          if (groupsList.indexOf(item.id) < 0) groupsList.push(item.id)
        } else {
          if (people.indexOf(item.id) < 0) people.push(item.id)
        }
        if (item.name && !aliasesOut[item.id]) aliasesOut[item.id] = item.name
        change({ allowPrivate: people, allowGroups: groupsList, aliases: aliasesOut }, function () {
          return '已放行 ' + (item.kind === 'group' ? '群 ' : 'QQ ') + item.id
        })
      }
      return h(Card, { title: 'QQ', delay: 240 }, [
        props.native ? (function (n) {
          if (!n) return h('div', { key: 'n', className: 'dw-muted' }, '我的通道没开')
          return h('div', { key: 'n' }, [
            h('span', { key: 'a', className: n.connected ? 'dw-ok' : 'dw-muted' }, n.connected ? '● 我连着 ' + n.url : '● 我的通道没连上'),
            h('span', { key: 'b', className: 'dw-muted' }, ' · 收 ' + (n.conversations || 0) + ' 个会话 · 发 ' + (n.sent || 0) + ' 条' + (n.failed ? ' · 失败 ' + n.failed : '') + (n.rejected ? ' · 排满被拒 ' + n.rejected : '') + (n.dropped ? ' · 放弃 ' + n.dropped + (n.lastDroppedReason === 'stop' ? '（通道关掉）' : n.lastDroppedReason === 'ttl' ? '（等太久）' : n.lastDroppedReason === 'cancelled' ? '（开关已变取消）' : '') : '') + (n.outbox ? ' · 排队待发 ' + n.outbox : '') + (n.blocked ? ' · 挡下 ' + n.blocked : '') + (n.autoReply ? ' · 会自己回' : ' · 只看不回')),
            n.lastError ? h('span', { key: 'c', className: 'dw-bad' }, ' · ' + n.lastError) : null,
          ])
        })(props.native) : h('div', { key: 'n', className: 'dw-muted' }, '我的通道没开（在概览 → 接入开启 QQ，并开始世界）'),
        props.native ? (function (n) {
          return h('div', { key: 'launch', className: 'dw-setting', style: { flexWrap: 'wrap', gap: 8 } }, [
            h('span', { key: 'l', className: 'dw-muted' }, 'OneBot 客户端：'),
            h('input', {
              key: 'i', type: 'text', 'aria-label': 'OneBot 客户端启动路径',
              placeholder: '填可执行文件或脚本路径，如 D:\\NapCat\\NapCatWinBootMain.exe',
              disabled: busy || launching, style: { flex: 1, minWidth: 220 },
              value: clientPathBox.value,
              onChange: function (e) { var v = e.target.value; setClientPathBox(function (old) { return { from: old.from, value: v } }) },
            }),
            h('button', { key: 's', className: 'dw-btn', disabled: busy || launching, onClick: saveClientPath }, '存路径'),
            h('button', {
              key: 'r', className: 'dw-btn',
              disabled: busy || launching || !clientPathBox.value.trim(),
              onClick: launchOneBotClient,
            }, launching ? '启动中…' : '启动 OneBot 客户端'),
            n.connected
              ? h('span', { key: 'st', className: 'dw-ok' }, '● 已连上')
              : (n.clientRunning ? h('span', { key: 'st', className: 'dw-muted' }, '● 客户端运行中') : null),
            h('div', { key: 'wu', className: 'dw-setting', style: { width: '100%', gap: 8 } }, [
              h('span', { key: 'wl', className: 'dw-muted' }, 'OneBot WebUI：'),
              h('input', {
                key: 'wi', type: 'text', 'aria-label': 'OneBot WebUI 地址',
                placeholder: '填客户端 WebUI 地址，如 http://127.0.0.1:5099',
                disabled: busy || launching, style: { flex: 1, minWidth: 220 },
                value: webuiBox.value,
                onChange: function (e) { var v = e.target.value; setWebuiBox(function (old) { return { from: old.from, value: v } }) },
              }),
              h('button', { key: 'ws', className: 'dw-btn', disabled: busy || launching, onClick: saveWebuiUrl }, '存地址'),
              h('button', { key: 'wo', className: 'dw-btn', disabled: busy || launching || !webuiBox.value.trim(), onClick: openWebui }, '打开 WebUI'),
            ]),
            launchMsg.text ? h('div', { key: 'lm', className: launchMsg.ok ? 'dw-muted' : 'dw-bad', style: { width: '100%' } }, launchMsg.text) : null,
          ])
        })(props.native) : null,
        (function (n) {
          if (!n) return null
          // 自动回复是个闸门，不是状态展示：文案固定，动作是明确的按钮。
          // 关掉会让后来的人白说一顿（他们的话只记上下文、不回、不落会话），所以关之前问一次。
          function closeGate() {
            if (!window.confirm('关掉后，收到的消息只记上下文、不回也不落会话，对方不知道你关了。确定先不回话吗？')) return
            change({ autoReply: false }, function () { return '自动回复已关：只收不回，需要时再开' })
          }
          function openGate() { change({ autoReply: true }, function () { return '自动回复已开：来话就回' }) }
          return h('div', { key: 'nt', className: 'dw-setting' }, [
            h('span', { key: 's', className: n.autoReply === true ? 'dw-ok' : 'dw-bad' }, n.autoReply === true ? '● 自动回复开着' : '○ 自动回复关着（只收不回）'),
            n.autoReply === true
              ? h('button', { key: 'x', className: 'dw-btn', disabled: busy, onClick: closeGate }, '先不回')
              : h('button', { key: 'o', className: 'dw-btn', disabled: busy, onClick: openGate }, '开始回话'),
          ])
        })(props.native),
        // 单独控制 DSH 排程的结果推送。
        props.native ? (function (n) {
          return h('div', { key: 'fo', className: 'dw-setting' }, [
            h('span', { key: 's', className: 'dw-muted' }, n.forwardOwn === false ? 'DSH 排程结果留在家里' : 'DSH 排程结果也推到你的 QQ'),
            n.forwardOwn === false
              ? h('button', { key: 'on', className: 'dw-btn', disabled: busy, onClick: function () { change({ forwardOwn: true }, function () { return '已开启 DSH 排程结果推送。' }) } }, '要推')
              : h('button', { key: 'off', className: 'dw-btn', disabled: busy, onClick: function () { change({ forwardOwn: false }, function () { return '已关闭 DSH 排程结果推送。' }) } }, '不推'),
          ])
        })(props.native) : null,
        props.native ? (function (n) {
          return h('div', { key: 'qzone-watch', className: 'dw-setting' }, [
            h('span', { key: 's', className: 'dw-muted' }, '空间评论唤醒 · ' + (n.qzoneStatus || '未开启')),
            h('button', { key: 'toggle', className: 'dw-btn', disabled: busy, onClick: function () {
              change({ qzoneWatch: !n.qzoneWatch }, function (state) { return state.qzoneWatch ? '首次检查只建立基线。' : '已停止空间检查。' })
            } }, n.qzoneWatch ? '关闭' : '开启'),
            h('span', { key: 'detail', className: 'dw-muted' }, '需适配器支持。每 5 分钟检查最近 3 条说说，新增评论会唤醒家会话并消耗模型额度。只报数量，不自动公开回复。'),
          ])
        })(props.native) : null,
        props.native ? (function (n) {
          return h('div', { key: 'oar', className: 'dw-setting' }, [
            h('span', { key: 's', className: 'dw-muted' }, n.ownerAlwaysReply ? '群里主人（ownerQQ）说话不用 @ 也必接' : '群里主人说话照常按触发规则判断'),
            n.ownerAlwaysReply
              ? h('button', { key: 'off', className: 'dw-btn', disabled: busy, onClick: function () { change({ ownerAlwaysReply: false }, function () { return '已关闭群内主人必接。' }) } }, '关掉')
              : h('button', { key: 'on', className: 'dw-btn', disabled: busy, onClick: function () { change({ ownerAlwaysReply: true }, function () { return '已开启：群里主人说话必接。' }) } }, '开启'),
          ])
        })(props.native) : null,
        props.native ? (function (n) {
          return h('div', { key: 'ss', className: 'dw-setting' }, [
            h('span', { key: 's', className: 'dw-muted' }, n.splitSentences ? '回复按句末标点拆成多条短消息发（最多 12 条）' : '回复按空行分段发送（默认）'),
            n.splitSentences
              ? h('button', { key: 'off', className: 'dw-btn', disabled: busy, onClick: function () { change({ splitSentences: false }, function () { return '已切回按空行分段发送。' }) } }, '关掉')
              : h('button', { key: 'on', className: 'dw-btn', disabled: busy, onClick: function () { change({ splitSentences: true }, function () { return '已开启按句拆泡发送。' }) } }, '开启'),
          ])
        })(props.native) : null,
        (function (n) {
          if (!n) return null
          var ms = typeof n.batchQuietMs === 'number' ? n.batchQuietMs : 10000
          return h('div', { key: 'quiet', className: 'dw-setting' }, [
            h('span', { key: 's', className: 'dw-muted' }, ms ? '连着发几句：' + (ms / 1000) + ' 秒内合成一次问' : '连着发几句：每句单独回'),
            h('input', { key: 'i', type: 'number', min: 0, max: 30, step: 1, 'aria-label': '合批窗口（秒）', style: { width: 64 }, disabled: busy, value: quiet, onChange: function (e) { setQuiet(e.target.value) } }),
            h('button', { key: 'b', className: 'dw-btn', disabled: busy, onClick: saveQuiet }, '存'),
          ])
        })(props.native),
        (function (n) {
          if (!n) return null
          var ms = typeof n.replyTimeoutMs === 'number' ? n.replyTimeoutMs : 600000
          return h('div', { key: 'timeout', className: 'dw-setting' }, [
            h('span', { key: 's', className: 'dw-muted' }, '回复超时：' + Math.round(ms / 60000) + ' 分钟'),
            [10, 20, 30].map(function (m) {
              return h('button', { key: 'p' + m, className: 'dw-btn', disabled: busy, onClick: function () { saveTimeout(m) } }, m + ' 分钟')
            }),
            h('input', { key: 'i', type: 'number', min: 1, max: 60, step: 1, 'aria-label': '回复超时（分钟）', style: { width: 64 }, disabled: busy, value: timeoutMin, onChange: function (e) { setTimeoutMin(e.target.value) } }),
            h('button', { key: 'b', className: 'dw-btn', disabled: busy, onClick: function () { saveTimeout() } }, '存'),
          ])
        })(props.native),
        (function (n) {
          if (!n) return null
          return h('div', { key: 'mute', className: 'dw-setting' }, [
            h('span', { key: 's', className: n.mutedUntil ? 'dw-bad' : 'dw-muted' }, n.mutedUntil ? '静默到 ' + new Date(n.mutedUntil).toLocaleString() + '（只收不回）' : '现在会出声'),
            h('input', { key: 'i', type: 'datetime-local', 'aria-label': '静默到', disabled: busy, value: muteAt, onChange: function (e) { setMuteAt(e.target.value) } }),
            h('button', { key: 'b', className: 'dw-btn', disabled: busy || !muteAt, onClick: function () { muteUntil(muteAt) } }, '静默到这个点'),
            n.mutedUntil ? h('button', { key: 'r', className: 'dw-btn', disabled: busy, onClick: function () { change({ mutedUntil: null }) } }, '立刻恢复') : null,
          ])
        })(props.native),
        props.native ? h('div', { key: 'allow', className: 'dw-setting', style: { flexWrap: 'wrap' } }, [
          h('div', { key: 'h', className: 'dw-muted', style: { width: '100%' } }, '谁的话能进来：一行一个人或一个群，备注只给你自己看。表里没有的号谁都进不来。改完不用重启。'),
          allowRows.rows.map(function (row, index) {
            return h('div', { key: 'r' + row.key, className: 'dw-setting', style: { width: '100%', gap: 8 } }, [
              h('select', { key: 'k', 'aria-label': '第 ' + (index + 1) + ' 行是私聊还是群', disabled: busy, value: row.kind, onChange: function (e) { patchRow(row.key, { kind: e.target.value }) } }, [
                h('option', { key: 'p', value: 'private' }, '私聊'),
                h('option', { key: 'g', value: 'group' }, '群'),
              ]),
              h('input', { key: 'i', type: 'text', inputMode: 'numeric', 'aria-label': '第 ' + (index + 1) + ' 行的号码', placeholder: 'QQ 号', disabled: busy, value: row.id, style: { width: 140, fontVariantNumeric: 'tabular-nums' }, onChange: function (e) { patchRow(row.key, { id: e.target.value }) } }),
              h('input', { key: 'n', type: 'text', 'aria-label': '第 ' + (index + 1) + ' 行的备注', placeholder: '备注（只是给自己看）', disabled: busy, value: row.note, onChange: function (e) { patchRow(row.key, { note: e.target.value }) } }),
              h('button', { key: 'x', className: 'dw-btn', disabled: busy, onClick: function () { dropAllowRow(row.key) }, title: '从表里删掉这一行（存了才会生效）' }, '删'),
            ])
          }),
          h('button', { key: 'a', className: 'dw-btn', disabled: busy, onClick: addAllowRow }, '加一行'),
          h('button', { key: 'b', className: 'dw-btn', disabled: busy, onClick: saveAllow }, '存名单'),
        ]) : null,
        // 每个群单独一行：谁在列表里就都有自己的一格，选「跟着默认」就不写进 groupTriggers。
        // 群号来源 = 群白名单 + 已经存过规矩的群（后者可能已经不在白名单里，也要能改回来）。
        groups.length ? h('div', { key: 'triggers', className: 'dw-setting', style: { flexWrap: 'wrap' } }, [
          h('div', { key: 'h', className: 'dw-muted', style: { width: '100%' } },
            '每个群自己定：默认是' + ((props.native && props.native.groupTrigger) === 'all' ? '每句都接' : '只接被叫到的') + '。改完不用重启。'),
          groups.map(function (id) {
            return h('div', { key: 'g' + id, className: 'dw-setting', style: { width: '100%', gap: 8 } }, [
              h('span', { key: 'i', style: { minWidth: 110, fontVariantNumeric: 'tabular-nums' } }, id),
              h('select', {
                key: 's', 'aria-label': '群 ' + id + ' 的接话规矩', disabled: busy, value: triggerMap[id] || '',
                onChange: function (e) { pickTrigger(id, e.target.value) },
              }, [
                h('option', { key: 'd', value: '' }, '跟着默认'),
                h('option', { key: 'm', value: 'mention' }, '只接被叫到的'),
                h('option', { key: 'a', value: 'all' }, '每句都接'),
              ]),
            ])
          }),
          h('button', { key: 'b', className: 'dw-btn', disabled: busy, onClick: saveTriggers }, '存群的规矩'),
        ]) : null,
        kw.words ? h('div', { key: 'keywords', className: 'dw-setting', style: { flexWrap: 'wrap' } }, [
          h('div', { key: 'note', style: { flexBasis: '100%' } }, '群聊设为「只接被叫到的」时，带一个唤醒词就算在叫我。清空后只认 @ 和引用。'),
          kw.words.length ? kw.words.map(function (w, i) {
            return h('span', { key: w + '.' + i }, [
              h('span', { key: 'w' }, w),
              h('button', { key: 'x', onClick: function () { dropKeyword(i) }, title: '删掉这个词', disabled: busy }, '×'),
            ])
          }) : h('span', { key: 'none', className: 'dw-muted' }, '（还没有）'),
          h('input', { key: 'add', value: kw.draft, placeholder: '加一个唤醒词', 'aria-label': '加一个唤醒词', disabled: busy,
            onChange: function (e) { var v = e.target.value; setKw(function (old) { return { from: old.from, words: old.words, draft: v } }) } }),
          h('button', { key: 'save', className: 'dw-btn', disabled: busy, onClick: saveKeywords }, '存唤醒词'),
        ]) : null,
        props.native && props.native.recentBlocked && props.native.recentBlocked.length ? h('div', { key: 'rb', className: 'dw-setting', style: { flexWrap: 'wrap' } }, [
          h('div', { key: 'h', className: 'dw-muted', style: { width: '100%' } }, '最近拦截的白名单外消息（放行前会弹出确认）：'),
          props.native.recentBlocked.map(function (item) {
            return h('div', { key: item.kind + ':' + item.id, className: 'dw-setting', style: { width: '100%', gap: 8 } }, [
              h('span', { key: 'l', style: { fontVariantNumeric: 'tabular-nums' } }, (item.kind === 'group' ? '群 ' : '私聊 ') + item.id + (item.name && item.name !== item.id ? '（' + item.name + '）' : '')),
              h('button', { key: 'a', className: 'dw-btn', disabled: busy, onClick: function () { allowBlocked(item) } }, '放行'),
            ])
          }),
        ]) : null,
        props.native ? h('details', { key: 'conn', style: { marginTop: 8 } }, [
          h('summary', { key: 's', className: 'dw-muted', style: { cursor: 'pointer' } }, '连接与全局默认设置（改完热生效）'),
          h('div', { key: 'body', className: 'dw-setting', style: { flexWrap: 'wrap', gap: 8, marginTop: 8 } }, [
            h('label', { key: 'ws', style: { width: '100%', display: 'flex', gap: 8, alignItems: 'center' } }, [
              h('span', { style: { minWidth: 110 } }, 'OneBot WS'),
              h('input', { type: 'text', value: conn.wsUrl, disabled: busy, style: { flex: 1 }, onChange: function (e) { patchConn({ wsUrl: e.target.value }) } }),
            ]),
            h('label', { key: 'tok', style: { width: '100%', display: 'flex', gap: 8, alignItems: 'center' } }, [
              h('span', { style: { minWidth: 110 } }, 'Access Token'),
              h('input', { type: 'password', value: conn.accessToken, placeholder: props.native.hasAccessToken ? '已设置（留空表示不修改）' : '可选', disabled: busy, style: { flex: 1 }, onChange: function (e) { patchConn({ accessToken: e.target.value }) } }),
            ]),
            h('label', { key: 'own', style: { width: '100%', display: 'flex', gap: 8, alignItems: 'center' } }, [
              h('span', { style: { minWidth: 110 } }, '主人 QQ'),
              h('input', { type: 'text', inputMode: 'numeric', value: conn.ownerQQ, placeholder: '留空取私聊白名单第一个', disabled: busy, style: { width: 180 }, onChange: function (e) { patchConn({ ownerQQ: e.target.value }) } }),
            ]),
            h('label', { key: 'gt', style: { width: '100%', display: 'flex', gap: 8, alignItems: 'center' } }, [
              h('span', { style: { minWidth: 110 } }, '全局群触发'),
              h('select', { value: conn.groupTrigger, disabled: busy, onChange: function (e) { patchConn({ groupTrigger: e.target.value }) } }, [
                h('option', { value: 'mention' }, '只接被叫到的（mention）'),
                h('option', { value: 'all' }, '每句都接（all）'),
              ]),
            ]),
            h('button', { key: 'save', className: 'dw-btn', disabled: busy, onClick: saveConn }, '保存连接设置'),
          ]),
        ]) : null,
        h('div', { key: 'b', className: 'dw-setting' },
          h('button', { className: 'dw-btn', disabled: busy, onClick: function () { if (props.onSaved) props.onSaved() } }, '刷新')),
        h(Status, { key: 'x', msg: msg }),
      ])
    }
    /** Telegram：插件自己直连 Bot API（getUpdates 长轮询）的通道卡。 */
    function Telegram(props) {
      var t = props.telegram, zone = props.zone
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      function flip() {
        setBusy(true); setMsg('')
        post('modules', { telegram: !t.enabled }).then(function () { setBusy(false); if (props.onSaved) props.onSaved() }, function (e) { setBusy(false); setMsg('切换失败：' + (e.message || e)) })
      }
      var counts = t.counters || {}
      var keywords = (t.groupKeywords || []).join('、')
      var stateText = !t.available ? '未配置' : t.running ? '运行中' : t.enabled ? '已开启，世界启动后生效' : '已关闭'
      var bind = t.bindHomeSession === 'all' ? '都用家会话' : t.bindHomeSession === 'none' ? '各建独立会话' : '只有主人私聊用家会话'
      return h(Card, { title: 'Telegram', delay: 300 },
        h('div', null, h('span', { className: 'dw-big ' + (t.running ? 'dw-ok' : 'dw-bad') }, '● ' + stateText)),
        KV([
          ['账号', t.botUsername ? '@' + t.botUsername + (t.botId ? '（' + t.botId + '）' : '') : '—'],
          ['最近轮询', t.lastPollAt ? local(t.lastPollAt, zone) : '—'],
          ['收到 / 发出', String(counts.received || 0) + ' / ' + String(counts.sent || 0)],
          ['忽略 / 错误', String(counts.ignored || 0) + ' / ' + String(counts.errors || 0)],
          ['偏移', String(t.offset || 0)],
          ['私聊白名单', String(t.allowUsers || 0) + ' 人'],
          ['群 / 频道白名单', String(t.allowGroups || 0) + ' 个'],
          ['群触发', t.groupTrigger === 'all' ? '每句都接' : '只接被叫到的'],
          ['群关键词', keywords || '—'],
          ['自动回复', t.autoReply === false ? '只看不回' : '会回话'],
          ['排程转发', t.forwardOwn === false ? '不推给 owner' : '推给 owner'],
          ['静默到', t.mutedUntil ? local(t.mutedUntil, zone) : '未静默'],
          ['群聊上文', String(t.contextMessages == null ? 6 : t.contextMessages) + ' 条 · 合批 ' + String(t.batchQuietMs == null ? 10000 : t.batchQuietMs) + ' ms'],
          ['会话绑定', bind],
        ]),
        h('div', { className: 'dw-setting' },
          h('span', null, h('b', null, 'Telegram 通道'), h('span', { className: 'dw-muted' }, ' · ' + (t.enabled ? '已开启' : '已关闭'))),
          h('button', { className: 'dw-btn', disabled: busy || !t.available, onClick: flip }, t.enabled ? '关闭' : '开启')),
        t.message ? h('div', { className: 'dw-bad' }, t.message) : null,
        t.lastError ? h('div', { className: 'dw-muted' }, '上次错误：' + t.lastError) : null,
        h('div', { className: 'dw-muted' }, '在 profile 的 telegram 段填 botToken 并把 enabled 设为 true 才能开；私聊和群都要先写进白名单。同一个 bot 的 getUpdates 只能有一个消费者。'),
        msg ? h('div', { className: 'dw-bad', role: 'status' }, msg) : null)
    }
    function Inbox(props) {
      var inbox = props.inbox, allowlist = inbox.mode === 'allowlist'
      var names = allowlist ? inbox.allow : inbox.ignore
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var draftState = useState(''), draft = draftState[0], setDraft = draftState[1]
      var has = function (name) { return names.some(function (each) { return each.toLowerCase() === name.toLowerCase() }) }
      var told = inbox.told.filter(function (name) { return !has(name) })
      function save(path, patch, done) {
        setBusy(true); setMsg('')
        post(path, patch).then(function () { setBusy(false); setMsg(done); if (props.onSaved) props.onSaved() },
          function (e) { setBusy(false); setMsg('保存失败：' + (e.message || e)) })
      }
      function saveNames(next, done) {
        save('inbox', allowlist ? { allow: next } : { ignore: next }, done)
      }
      function add(name) {
        name = name.trim()
        if (!name) return
        if (has(name)) { setMsg('「' + name + '」已经在名单里'); return }
        saveNames(names.concat([name]), allowlist ? '已允许「' + name + '」' : '信箱不再报「' + name + '」')
        setDraft('')
      }
      return h(Card, { title: '信箱', delay: 60 },
        !inbox.available ? h('div', { className: 'dw-muted' }, inbox.reason) : h('div', { className: 'dw-setting' },
          h('span', null, inbox.running ? '监听中' : inbox.enabled ? '已开启，世界运行时监听' : '已关闭'),
          h('button', { className: 'dw-btn', disabled: busy, onClick: function () { save('modules', { inbox: !inbox.enabled }, inbox.enabled ? '信箱已关闭' : '信箱已开启') } }, inbox.enabled ? '关闭信箱' : '开启信箱')),
        h('div', { className: 'dw-muted', style: { marginBottom: 8 } }, '任务栏闪烁和系统通知会在安静 10 秒后汇总给我。有独立通道的程序会由各自的通道处理。'),
        h('div', { className: 'dw-setting', style: { flexWrap: 'wrap' } }, [
          h('span', { key: 'mode', className: 'dw-seg', role: 'group', 'aria-label': '信箱过滤模式' }, [['blocklist', '黑名单'], ['allowlist', '白名单']].map(function (option) {
            var selected = inbox.mode === option[0]
            return h('button', { key: option[0], className: selected ? 'on' : '', 'aria-pressed': selected, disabled: busy,
              onClick: function () { if (!selected) save('inbox', { mode: option[0] }, '已切换到' + option[1]) } }, option[1])
          })),
          h('div', { key: 'note', style: { flexBasis: '100%' } }, allowlist ? '信箱只报告这些程序。' : '信箱不理会这些程序。'),
          names.length ? names.map(function (name) {
            return h('span', { key: name }, [
              h('span', { key: 'w' }, name),
              h('button', { key: 'x', onClick: function () { saveNames(names.filter(function (each) { return each !== name }), '已移除「' + name + '」') }, 'aria-label': '移除 ' + name, disabled: busy }, '×'),
            ])
          }) : h('span', { key: 'none', className: 'dw-muted' }, allowlist ? '名单为空，信箱不会报告任何程序。' : '黑名单为空。'),
          h('input', { key: 'add', type: 'text', value: draft, placeholder: '程序名称或 exe 文件名', 'aria-label': '添加程序到信箱名单', disabled: busy,
            onChange: function (e) { setDraft(e.target.value) }, onKeyDown: function (e) { if (e.key === 'Enter') add(draft) } }),
          h('button', { key: 'save', className: 'dw-btn', disabled: busy || !draft.trim(), onClick: function () { add(draft) } }, '加上'),
          !allowlist && inbox.custom ? h('button', { key: 'reset', className: 'dw-btn', disabled: busy, onClick: function () { saveNames(null, '已恢复默认黑名单') } }, '恢复默认') : null,
          told.length ? h('div', { key: 'told', style: { flexBasis: '100%' } }, ['最近报过：'].concat(told.map(function (name) {
            return h('button', { key: name, className: 'dw-btn', disabled: busy, onClick: function () { add(name) } }, (allowlist ? '允许「' : '不再报「') + name + '」')
          }))) : null,
          h('div', { key: 'about', className: 'dw-muted', style: { flexBasis: '100%' } }, '程序名称、exe 文件名和通知 ID 都可以匹配，忽略大小写。DSH 自己的通知会跳过。'),
        ]),
        msg ? h('div', { className: msg.indexOf('失败') >= 0 ? 'dw-bad' : 'dw-muted', role: 'status' }, msg) : null)
    }
    /** 接入：微信、QQ、Telegram、她的浏览器、她用电脑、她住进小屋各一个开关，关闭即撤下，状态记在 world.json。 */
    function Modules(props) {
      var m = props.modules
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var busyState = useState(''), busy = busyState[0], setBusy = busyState[1]
      function flip(name, value) {
        var body = {}; body[name] = value
        steps(name, [body])
      }
      /** 按顺序发几次切换，前一次成了才发下一次；busy 是这次切换的名字，用来显示「切换中」。 */
      function steps(name, bodies) {
        setBusy(name); setMsg('')
        var chain = Promise.resolve({})
        bodies.forEach(function (body) { chain = chain.then(function () { return post('modules', body) }) })
        chain.then(function (result) { setBusy(''); if (result && result.message) setMsg(result.message); if (props.onSaved) props.onSaved(); if (typeof notifyLaunchChange === 'function') notifyLaunchChange() }, function (e) { setBusy(''); setMsg('切换失败：' + (e.message || e)); if (props.onSaved) props.onSaved(); if (typeof notifyLaunchChange === 'function') notifyLaunchChange() })
      }
      /**
       * 她用电脑：
       * - Windows：关闭 / 官方 / 前台（老后台模式已移除；后台统一走 DSH 官方「电脑使用」，前台是独立的管理员接管模式）。
       * - Linux (KDE Wayland)：关闭 / 开启（窗口聚焦模式）或官方。
       */
      function desktopRow() {
        var d = m.desktop, f = m.foreground || {}
        // Unsupported platform without official CUA: still listed, and let the partner clear a saved `enabled` switch.
        if (!d.available) return h('div', { key: 'desktop', className: 'dw-setting' },
          h('span', null, h('b', null, '我用电脑'), h('span', { className: 'dw-muted' }, d.enabled ? ' · 当前不可用（开关仍为开启）' : ' · 这台电脑用不了')),
          d.enabled ? h('button', { className: 'dw-btn', disabled: !!busy, onClick: function () { steps('desktop', [{ desktop: false }]) } }, '关闭') : null,
          h('div', { className: 'dw-muted', style: { flexBasis: '100%' } }, d.reason))
        var officialReady = d.official === 'ready' || d.backend === 'official'
        var officialStarting = d.official === 'starting' || d.backend === 'starting'
        var officialAvailable = officialReady || officialStarting
        var canFront = d.foregroundAvailable !== false
        var mode = !d.enabled ? 'off' : f.enabled ? 'front' : officialAvailable ? 'official' : canFront ? 'waiting' : 'focus'
        function choose(next) {
          if (next === mode) return
          if (next === 'off') return steps('desktop', [{ desktop: false }])
          if (next === 'official' || next === 'focus') return steps('desktop', mode === 'off' ? [{ desktop: true }] : [{ foreground: false }])
          // Send `{ desktop: true, foreground: true }` atomically so a declined UAC prompt rolls back cleanly.
          steps('front', [mode === 'off' ? { desktop: true, foreground: true } : { foreground: true }])
        }
        var state = busy === 'front' ? '等你在弹出的 Windows 窗口里点「是」，确认管理员权限…' : busy === 'desktop' ? '切换中…'
          : mode === 'off' ? '已关闭'
          : mode === 'waiting' ? '等待官方「电脑使用」或切到前台'
          : !d.running ? (props.running ? '启动中' : '已开启，世界启动后生效')
          : mode === 'front' ? '前台模式'
          : officialReady ? '官方电脑使用（增强）'
          : officialStarting ? '官方电脑使用启动中'
          : '窗口聚焦模式'
        var options = canFront
          ? [['off', '关闭'], ['official', '官方', !officialAvailable], ['front', '前台']]
          : [['off', '关闭'], [officialAvailable ? 'official' : 'focus', officialAvailable ? '官方' : '开启']]
        var active = mode === 'waiting' ? 'off' : mode
        var about = mode === 'off'
          ? '我用不了你的电脑。' + (officialReady ? '（已检测到 DSH 官方「电脑使用」开启，点「官方」即可在我的家会话中启用。）' : canFront ? '（Windows 老后台模式已移除：日常后台操作请开启 DSH 官方「电脑使用」，游戏/全屏接管请直接点「前台」。）' : '')
          : mode === 'waiting'
            ? '开关已开，但 DSH 官方「电脑使用」当前未开启；Windows 老后台模式已移除，请开启官方「电脑使用」或点「前台」。'
            : mode === 'front'
              ? '前台模式下，我看整个屏幕，用真的鼠标和键盘操作，游戏和管理员程序也能用；你的鼠标会被我挪动，最前面的窗口会变。开前台要在弹出的 Windows 窗口里确认一次管理员权限；关掉、换回官方或重启 DSH 后就失效，下次再确认。我操作时屏幕顶上有提示，连按两下 Esc 或点「停下」就能叫停。'
              : officialReady
                ? '当前由 DSH 官方「电脑使用」接管：保留官方无障碍树与后台操作，由世界控制台统一总开关、限制仅家会话可用，并防止无人回合审批卡死。'
                : officialStarting
                  ? 'DSH 官方「电脑使用」正在启动或切换准备中，就绪后自动接管。'
                  : '当前使用轻量化内置控制（KDE Wayland 窗口聚焦模式）：截图和操作会将目标窗口提到前台并移动鼠标，请避免同时抢占键鼠。'
        return h('div', { key: 'desktop', className: 'dw-setting' },
          h('span', null, h('b', null, '我用电脑'), h('span', { className: 'dw-muted' }, ' · ' + state)),
          h('span', { className: 'dw-seg', role: 'group', 'aria-label': '我用电脑的模式' }, options.map(function (option) {
            var optDisabled = !!busy || option[2] === true
            return h('button', { key: option[0], className: active === option[0] ? 'on' : '', disabled: optDisabled, title: option[2] === true ? '需先在 DSH 设置中开启官方「电脑使用」' : undefined, 'aria-pressed': active === option[0], onClick: function () { choose(option[0]) } }, option[1])
          })),
          h('div', { className: 'dw-muted', style: { flexBasis: '100%' } }, about))
      }
      /**
       * Every row is always listed; only its button follows what the config and this machine allow. `setup` says what is
       * missing and how to get it, `missing` names that state (the config, by default).
       */
      function row(name, label, info, onText, offText, setup, missing) {
        // Unavailable for a reason this machine gives (no browser) or because the config does not have it.
        var state = busy === name ? '切换中…' : !info.available ? (info.reason ? '这台电脑用不了' : missing || '未配置') : !info.enabled ? '已关闭' : info.running ? '运行中' : props.running ? '启动中' : '已开启，世界启动后生效'
        return h('div', { key: name, className: 'dw-setting' },
          h('span', null, h('b', null, label), h('span', { className: 'dw-muted' }, ' · ' + state)),
          h('button', { className: 'dw-btn', disabled: !info.available || busy === name, onClick: function () { flip(name, !info.enabled) } }, info.enabled ? '关闭' : '开启'),
          h('div', { className: 'dw-muted', style: { flexBasis: '100%' } }, !info.available ? info.reason || setup : info.enabled ? onText : offText))
      }
      return h(Card, { title: '接入', delay: 270 },
        m.voice ? row('voice', '实时语音', m.voice, '本地 CPU 实时语音转写已开启（0 显存），长按 F8 或对话栏麦克风即可说话，并为 QQ / Telegram / 微信提供统一语音管线。', '默认关闭，首次开启会按需下载模型到 DSH_HOME/dsh-world/voice（默认 ~/.dsh/dsh-world/voice/）。', '实时语音开关可用，参数在「实时语音」页。') : null,
        row('wechat', '微信', m.wechat, '可用 wechat_chats、wechat_history、wechat_image 和 wechat_send 看群聊和发消息。发不出去时会另行通知。关闭后会停掉微信适配器。', '工具未注册，适配器已停。开启后立即注册，无需重启。',
          '微信需要 Windows 适配器，见 README 的微信一节。'),
        row('qq', 'QQ', m.qq, '插件自己直连 OneBot：状态和设置在 QQ 页面。关闭就断开这条通道。', '开启后连接 OneBot，地址和 token 在 QQ 页设置。',
          'OneBot 的连接参数在 QQ 页设置。'),
        m.telegram ? row('telegram', 'Telegram', m.telegram, '连接 Telegram 的私聊、群聊和频道帖；账号和状态在 Telegram 页查看。', '开启后开始 getUpdates 长轮询；bot token 在 profile 的 telegram 段。', 'Telegram 要先在 profile 的 telegram 段填入 botToken 并把 enabled 设为 true。') : null,
        m.computer ? row('computer', '我的浏览器', m.computer, '我有一个自己的 Edge 浏览器，是单独的窗口，登录的是我自己的账号，不用你的鼠标键盘；我学会的操作也存在这里，可以直接再跑。只在我的家里能用。', '我还没有自己的浏览器。开启后下一步就能用。') : null,
        m.desktop ? desktopRow() : null,
        m.inbox ? row('inbox', '信箱', m.inbox, '监听任务栏闪烁和系统通知。名单在「信箱」页设置。', '开启后监听任务栏闪烁和系统通知。') : null,
        m.cottage ? row('cottage', '我住进小屋', m.cottage, '我有一个 cottage 工具：在小屋和院子里走动、做饭、晾衣服、种菜种花；锅里的好了、衣服干了、菜熟了或缺水了，我下一次醒着时会在「别处的动静」里看到（不会叫醒我）。我在哪、在忙什么，小屋里看得到。只在我的家里能用。', '小屋只是画面，我自己看不到也用不了。开启后我才住进去，我的小屋记在这个世界的 cottage.json 里，关掉也留着。', '小屋还没装：先在顶部「小屋」标签里安装，装好这里就能开。', '未安装') : null,
        msg ? h('div', { className: msg.indexOf('失败') >= 0 ? 'dw-bad' : 'dw-muted', role: 'status' }, msg) : null)
    }
    /** 她的浏览器：Edge 在不在、她按分类学会了哪些操作、各自最近一次结果；按钮把窗口拿到前面来扫码。 */
    function Computer(props) {
      var c = props.computer, categories = list(c.categories)
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var stateLabel = { missing: '找不到 Edge', stopped: '未打开', running: '运行中' }
      function open() { setMsg(''); post('computer/open', {}).then(function () { setMsg('窗口已拿到前面') }, function (e) { setMsg('打不开：' + (e.message || e)) }) }
      return h(Card, { title: '我的浏览器', delay: 300 },
        KV([['浏览器', stateLabel[c.browser.state] || c.browser.state], ['操作目录', c.dir]]),
        categories.length ? categories.map(ComputerCategory) : h('div', { className: 'dw-muted' }, '我还没学会任何操作'),
        c.desktop ? ComputerDesktop(c.desktop, props.zone) : null,
        h('button', { className: 'dw-btn', disabled: c.browser.state === 'missing', onClick: open }, '打开我的浏览器'),
        msg ? h('div', { className: msg.indexOf('打不开') >= 0 ? 'dw-bad' : 'dw-muted', role: 'status' }, msg) : null)
    }
    /** 她用电脑：驱动在不在跑，和她最近做的几个动作（不含她输入的文字）。 */
    function ComputerDesktop(desktop, zone) {
      var recent = list(desktop.recent)
      var label = desktop.backend === 'official'
        ? (desktop.running ? ' · 官方电脑使用运行中' : ' · 官方电脑使用未就绪')
        : desktop.backend === 'starting'
          ? ' · 官方电脑使用启动中'
          : desktop.backend === 'foreground'
            ? (desktop.running ? ' · 前台模式运行中' : ' · 前台模式未启动')
            : desktop.running ? ' · 驱动运行中' : ' · 还没开始用'
      return h('div', { key: 'desktop', style: { marginTop: 8 } },
        h('div', null, h('b', null, '我用电脑'), h('span', { className: 'dw-muted' }, label)),
        recent.map(function (a, i) { return h('div', { key: i, className: a.ok ? 'dw-muted' : 'dw-bad' }, clock(a.at, zone) + ' ' + a.action + (a.app ? ' · ' + a.app : '') + (a.ok ? '' : ' · 没做成')) }))
    }
    function ComputerCategory(category) {
      var operations = list(category.operations)
      return h('div', { key: category.name, style: { marginTop: 8 } },
        h('div', null, h('b', null, category.name), h('span', { className: 'dw-muted' }, category.guide ? ' · 我写了说明' : ' · 还没写说明')),
        operations.length ? operations.map(function (p) { return h('div', { key: p.name, className: p.last && !p.last.ok ? 'dw-bad' : 'dw-muted' }, p.name + ' · ' + p.description + (p.onAlarm ? '（闹钟前）' : '') + (p.last ? (p.last.ok ? ' · 最近成功' : ' · 最近失败：' + (p.last.detail || '')) : '')) }) : h('div', { className: 'dw-muted' }, '这一类还没有操作'))
    }
    function Balcony(props) {
      var b = props.balcony, saved = props.port || 0
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var portState = useState(saved ? String(saved) : '3210'), port = portState[0], setPort = portState[1]
      var lastPort = useRef(saved ? String(saved) : '3210')
      useEffect(function () {
        var next = saved ? String(saved) : '3210'
        if (next && next !== lastPort.current) {
          if (port === lastPort.current || port === '3210') setPort(next)
          lastPort.current = next
        }
      }, [saved])
      function setBridgePort(nextPort) {
        var num = Number(nextPort)
        if (!Number.isInteger(num) || num < 0 || num > 65535) { setMsg('端口必须是 0 到 65535 之间的整数'); return }
        setBusy(true); setMsg('')
        post('bridge', { port: num }).then(function () {
          setMsg(num === 0 ? '阳台已关闭' : props.running ? '已切到端口 ' + num : '已保存端口 ' + num + '（世界启动后生效）')
          if (props.onSaved) props.onSaved()
        }, failedTo(setMsg)).then(function () { setBusy(false) })
      }
      function copyLine() {
        if (!navigator.clipboard) { setMsg('这个浏览器不给复制，请从本机阳台口令文件查看'); return }
        setBusy(true); setMsg('')
        post('bridge/line', {}).then(function (res) {
          var line = res && res.line
          if (!line) { setMsg('这条命令还没生出来'); return }
          return navigator.clipboard.writeText(line).then(function () { setMsg('命令已复制') }, function () { setMsg('复制失败，请从本机阳台口令文件查看') })
        }, failedTo(setMsg)).then(function () { setBusy(false) })
      }
      return h(Card, { title: '阳台', delay: 250 }, [
        b ? h('div', { key: 'st' }, [
          h('div', { key: 'l', className: 'dw-muted' },
            h('span', { className: b.serving ? 'dw-ok' : 'dw-muted' }, b.serving ? '● 阳台开着 ' + (b.url || '') : '● 阳台关着'),
            ' · ' + ((b.lines || 0) ? '连着 ' + b.lines + ' 条线' : '还没人敲门')
              + ' · 收了 ' + (b.received || 0) + ' 句、回了 ' + (b.relayed || 0) + ' 句、我开口 ' + (b.spoken || 0) + ' 次'),
          b.lastError ? h('div', { key: 'e', className: 'dw-bad' }, ' · ' + b.lastError) : null,
          h('div', { key: 'c', className: 'dw-muted', style: { wordBreak: 'break-all', fontSize: 12 } }, b.line || ''),
        ]) : h('div', { key: 'off', className: 'dw-muted' }, saved ? '阳台：已保存端口 ' + saved + (props.running ? '（尚未监听）' : '（世界启动后生效）') : '阳台：关着'),
        h('div', { key: 'ctrl', className: 'dw-setting', style: { flexWrap: 'wrap', gap: 8 } }, [
          h('input', { key: 'p', type: 'number', min: 1, max: 65535, 'aria-label': '阳台端口', value: port, disabled: busy, style: { width: 100 }, onChange: function (e) { setPort(e.target.value) } }),
          h('button', { key: 'on', className: 'dw-btn', disabled: busy, onClick: function () { setBridgePort(port || 3210) } }, saved ? '切换端口' : '开这条线'),
          b ? h('button', { key: 'cp', className: 'dw-btn', disabled: busy, onClick: copyLine }, '复制这条命令') : null,
          saved || b ? h('button', { key: 'off', className: 'dw-btn', disabled: busy, onClick: function () { setBridgePort(0) } }, '关掉这条线') : null,
        ]),
        h(Status, { key: 'msg', msg: msg }),
      ])
    }
    /**
     * 小屋的天气由你来定，她 look 时看得到，刚变的那几个小时会在「别处的动静」里说一次。下雨时菜圃不用浇，晾着的衣服
     * 会淋湿，雨停了才开始干。
     */
    function Weather(props) {
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var options = Array.isArray(props.weathers) && props.weathers.length ? props.weathers : [['sunny', '晴'], ['cloudy', '阴'], ['rain', '雨']]
      var now = props.now || 'sunny', selected = props.mode === 'simulated' ? 'simulated' : now
      var current = options.find(function (option) { return option[0] === now })
      function choose(next) {
        if (next === selected) return
        setBusy(true); setMsg('')
        post('cottage/weather', { weather: next }).then(function () { props.refresh() }, function (e) { setMsg(String(e.message || e)) }).then(function () { setBusy(false) })
      }
      return h('div', { className: 'dw-setting' },
        h('span', null, h('b', null, '天气'), h('span', { className: 'dw-muted' }, selected === 'simulated' && current ? ' · 现在是' + current[1] + '天' : ' · 你来定，我看得到')),
        h('span', { className: 'dw-seg', role: 'group', 'aria-label': '小屋的天气' }, options.map(function (option) {
          return h('button', { key: option[0], className: selected === option[0] ? 'on' : '', disabled: busy, 'aria-pressed': selected === option[0], onClick: function () { choose(option[0]) } }, option[1])
        })),
        h('div', { className: 'dw-muted', style: { flexBasis: '100%' } },
          selected === 'simulated' ? '每六小时模拟一次天气，点晴、阴或雨可切回手动。' : '',
          '下雨时菜圃不用浇，晾着的衣服会淋湿，雨停了才开始干。'),
        h(Status, { msg: msg }))
    }
    /**
     * 她的小屋：另装的一个包（dsh-world-room），装进 profile 后在这个世界自己的前缀下打开，可以全屏看。
     * 没装、或装的版本和这一版插件对不上时，这里只给说明和安装按钮；room 为 null 是旧快照，按没装算。
     */
    function Room(props) {
      var room = props.room
      var frame = useRef(null)
      var releaseFrame = useRef(null), presence = useRef({ client: null, lastAt: -Infinity, sequence: 0 })
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var confirmUninstallState = useState(false), confirmUninstall = confirmUninstallState[0], setConfirmUninstall = confirmUninstallState[1]
      var settingsOpenState = useState(false), settingsOpen = settingsOpenState[0], setSettingsOpen = settingsOpenState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var CottageSettingsWindow = useState(function () { return createHandbookSettingsWindow(c.react) })[0]
      function activity(event) {
        if (!(event.nativeEvent || event).isTrusted || document.visibilityState !== 'visible') return
        var current = presence.current, now = Date.now()
        if (now - current.lastAt < 15000) return
        if (!current.client) current.client = Array.from(window.crypto.getRandomValues(new Uint8Array(16)), function (byte) { return byte.toString(16).padStart(2, '0') }).join('')
        current.lastAt = now
        post('room/activity', { client: current.client, sequence: ++current.sequence, active: true }).catch(function () {})
      }
      function detachFrame() {
        if (releaseFrame.current) releaseFrame.current()
        releaseFrame.current = null
      }
      function watchFrame() {
        detachFrame()
        var child = frame.current && frame.current.contentDocument
        if (!child) return
        child.addEventListener('pointerdown', activity)
        child.addEventListener('keydown', activity)
        child.addEventListener('wheel', activity, { passive: true })
        releaseFrame.current = function () {
          child.removeEventListener('pointerdown', activity)
          child.removeEventListener('keydown', activity)
          child.removeEventListener('wheel', activity)
        }
      }
      useEffect(function () {
        function leave() {
          var current = presence.current
          if (!current.client || current.lastAt === -Infinity) return
          current.lastAt = -Infinity
          postTo(prefix + '/console/', 'room/activity', { client: current.client, sequence: ++current.sequence, active: false }, true).catch(function () {})
        }
        function onVisibility() { if (document.visibilityState !== 'visible') leave() }
        function onMessage(event) {
          if (!frame.current || event.source !== frame.current.contentWindow) return
          var message = event.data
          if (message && message.type === 'dsh-world:open-world-settings') setSettingsOpen(true)
        }
        document.addEventListener('visibilitychange', onVisibility)
        window.addEventListener('pagehide', leave)
        window.addEventListener('message', onMessage)
        return function () {
          detachFrame()
          leave()
          document.removeEventListener('visibilitychange', onVisibility)
          window.removeEventListener('pagehide', leave)
          window.removeEventListener('message', onMessage)
        }
      }, [])
      function full() { var el = frame.current; if (el && el.requestFullscreen) el.requestFullscreen() }
      function install() {
        setBusy(true); setMsg(''); setConfirmUninstall(false)
        post('room/install', {}).then(function () { props.refresh(); notifyLaunchChange() }, function (e) { setMsg(String(e.message || e)) }).then(function () { setBusy(false) })
      }
      function uninstall() {
        setBusy(true); setMsg(''); setConfirmUninstall(false)
        post('room/uninstall', {}).then(function () { setMsg('已卸载小屋。'); props.refresh(); notifyLaunchChange() }, function (e) { setMsg(String(e.message || e)) }).then(function () { setBusy(false) })
      }
      var uninstallConfirm = confirmUninstall ? h('div', { className: 'dw-setting', style: { flexWrap: 'wrap', gap: 8 } },
        h('span', { className: 'dw-bad' }, '卸载会从当前 profile 移除 dsh-world-room（所有世界共用），并关闭「我住进小屋」，不影响记忆与人设。确定卸载？'),
        h('button', { className: 'dw-btn primary', disabled: busy, onClick: uninstall }, busy ? '正在卸载…' : '确认卸载'),
        h('button', { className: 'dw-btn', disabled: busy, onClick: function () { setConfirmUninstall(false) } }, '取消')) : null
      if (!room || !room.current) {
        var update = room && room.installed
        return h('div', { className: 'dw-pane' },
          h('div', null, update
            ? '装着的小屋是 ' + room.version + '，这一版插件要 ' + room.wanted + '，更新后才能打开。'
            : '小屋是另装的一部分：我的房间画成一间三渲二的小屋，我做事、休息、闲逛都在里面。约 10 MB，装进当前 profile，装一次所有世界都能用；不装也不影响别的功能。'),
          room && room.error ? h('div', { className: 'dw-bad' }, room.error) : null,
          h('div', { className: 'dw-setting' },
            h('button', { className: 'dw-btn primary', disabled: busy, onClick: install }, busy ? '正在处理…' : update ? '更新小屋' : '安装小屋'),
            update ? h('button', { className: 'dw-btn', disabled: busy, onClick: function () { setConfirmUninstall(true); setMsg('') } }, '卸载小屋') : null),
          uninstallConfirm,
          h(Status, { msg: msg }))
      }
      return h('div', { className: 'dw-pane', onPointerDown: activity, onKeyDown: activity },
        h('iframe', { ref: frame, onLoad: watchFrame, className: 'dw-room', src: prefix + '/room/', title: (props.name || '我') + '的小屋', allow: 'fullscreen' }),
        h('div', { className: 'dw-setting' },
          h('button', { className: 'dw-btn', onClick: full }, '全屏'),
          h('button', { className: 'dw-btn', disabled: busy, onClick: function () { setConfirmUninstall(true); setMsg('') } }, '卸载小屋'),
          h('span', { className: 'dw-muted' }, ' 拖动转一转，滚轮缩放，点家具凑近看。')),
        uninstallConfirm,
        h(Status, { msg: msg }),
        h('div', { className: 'dw-muted' }, room.life ? (props.name ? '我是' + props.name + '，住在这里。' : '我住在这里。') + '你可以看到我走到哪、锅里煮着什么，以及我晾的衣服和种的菜。' : '现在只供你观看。在概览的「接入」里打开「我住进小屋」，我就会住进来。'),
        room.life ? h(Weather, { mode: room.life.weatherMode, now: room.life.weather && room.life.weather.kind, weathers: room.weathers, refresh: props.refresh }) : null,
        settingsOpen ? h(CottageSettingsWindow, {
          worldId: c.worldId,
          close: function () { setSettingsOpen(false); returnToSessionNow() },
          onReturnCottage: function () { setSettingsOpen(false) },
        }) : null)
    }

    var PHONE_REPO = 'https://github.com/lin12318nnn/dsh-an-shore'
    var PHONE_APK = 'https://www.npmjs.com/package/an-shore-apk'
    var PHONE_BUNDLE = 'https://github.com/lin12318nnn/dsh-an-shore/releases/latest/download/an-shore-desktop-bundle.zip'
    function Phone(props) {
      var id = props.worldId || 'default'
      var copyState = useState(''), copyMsg = copyState[0], setCopyMsg = copyState[1]
      var yaml = [
        '- id: dsh-an-shore',
        '  name: dsh-an-shore',
        '  config:',
        '    worldId: ' + id,
        '    host: 0.0.0.0',
        '    port: 8899',
        "    secret: '请换成至少16位随机口令'",
        '    allowRemoteManagement: false',
        '    shoreHost: true',
      ].join('\n')
      function copyYaml() {
        if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(yaml).then(function () { setCopyMsg('已复制配置示例。') }, function () { setCopyMsg('复制失败，请手动复制下方配置。') })
        } else {
          setCopyMsg('当前环境不支持自动复制，请手动复制下方配置。')
        }
      }
      return h('div', { className: 'dw-pane' },
        h(Card, { title: '岸 · 潮生（独立手机端插件）' },
          h('div', null, '手机端通道已拆分为独立开源 DSH 插件 ', h('code', null, 'dsh-an-shore'), '（由社区维护），直接复用 dsh-world 已有桥接与控制台接口，不修改主包。支持手机聊天、看小屋、写手账、查看世界状态与 108 景出游；dsh-world 侧只需开启 ', h('code', null, 'bridge: true'), '，其余手机配置均写在 ', h('code', null, 'dsh-an-shore'), ' 配置段内。'),
          h('div', { className: 'dw-setting', style: { flexWrap: 'wrap', gap: 10 } },
            h('a', { className: 'dw-btn primary', href: PHONE_BUNDLE, target: '_blank', rel: 'noopener noreferrer', style: { textDecoration: 'none' } }, '一键下载电脑端依赖（Windows）'),
            h('a', { className: 'dw-btn', href: PHONE_APK, target: '_blank', rel: 'noopener noreferrer', style: { textDecoration: 'none' } }, 'Android 客户端（an-shore-apk）'),
            h('a', { className: 'dw-btn', href: PHONE_REPO, target: '_blank', rel: 'noopener noreferrer', style: { textDecoration: 'none' } }, '打开源码仓库（GitHub）')),
          h('div', { className: 'dw-muted', style: { marginTop: 10 } }, '最省事：点「一键下载电脑端依赖（Windows）」，把 zip 解压后双击 install-windows.cmd（自动安装 dsh-an-shore 插件与内置 EasyTier、写入配置），然后完整退出并重新打开 DSH，再按脚本最后打印的地址打开配对二维码页。'),
          h('div', { className: 'dw-muted', style: { marginTop: 10 } }, '手动安装与接入步骤（Linux / macOS 或不想用安装脚本时）：'),
          h('ol', { className: 'dw-steps' },
            h('li', null, '在当前 DSH profile 安装 ', h('code', null, 'dsh-an-shore'), '（可从 npm 安装 / ', h('code', null, 'npm pack dsh-an-shore'), '，或克隆 ', h('code', null, PHONE_REPO), ' 自行打包），确认 ', h('code', null, 'dsh.profile.bundles'), ' 中仅保留一份。'),
            h('li', null, '确认当前世界的 dsh-world 配置已开启 ', h('code', null, 'bridge: true'), '，在 profile 的 ', h('code', null, 'cordis.patch.yml'), ' 中加入下方配置（替换至少 16 位随机字母/数字/_/- 口令）。如需不走局域网的扫码连接（岸桥），再把 EasyTier v2.7.2 的 ', h('code', null, 'easytier-core'), ' 与 ', h('code', null, 'easytier-cli'), ' 放到 ', h('code', null, '$DSH_HOME/an-shore-host/easytier/'), '。'),
            h('li', null, '完整重启 DSH：局域网用手机浏览器打开 ', h('code', null, 'http://<电脑局域网IP>:8899/an/<secret>/chat'), '；跨网扫码则在电脑打开 ', h('code', null, 'http://127.0.0.1:8899/an/<secret>/pair'), ' 用 Android 客户端（an-shore-apk）扫码（', h('code', null, 'host'), ' 需填 ', h('code', null, '0.0.0.0'), ' 或电脑局域网 IP；含口令的地址与二维码等同凭证，勿公开或外传）。')),
          h('pre', { className: 'dw-preview', style: { marginTop: 8 } }, yaml),
          h('div', { className: 'dw-setting' },
            h('button', { className: 'dw-btn', type: 'button', onClick: copyYaml }, '复制配置示例'),
            h(Status, { msg: copyMsg }))))
    }
    function Appearance(props) {
      var saved = props.entries || {}
      var entriesState = useState({ cottage: saved.cottage !== false, memory: saved.memory !== false }), entries = entriesState[0], setEntries = entriesState[1]
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      useEffect(function () {
        var next = props.entries || {}
        setEntries({ cottage: next.cottage !== false, memory: next.memory !== false })
      }, [props.entries && props.entries.cottage, props.entries && props.entries.memory])
      function toggle(key, nextVal, label) {
        var patch = {}
        patch[key] = nextVal
        setBusy(true); setMsg('')
        post('appearance', patch).then(function (state) {
          var merged = state && typeof state === 'object' ? { cottage: state.cottage !== false, memory: state.memory !== false } : { cottage: key === 'cottage' ? nextVal : entries.cottage, memory: key === 'memory' ? nextVal : entries.memory }
          setEntries(merged)
          setMsg('已' + (nextVal ? '显示' : '隐藏') + '顶部「' + label + '」入口。')
          notifyLaunchChange()
          if (props.refresh) props.refresh()
        }, failedTo(setMsg)).then(function () { setBusy(false) })
      }
      function row(key, label) {
        var shown = entries[key]
        return h('div', { key: key, className: 'dw-setting' }, [
          h('span', { key: 'l' }, label),
          h('span', { key: 's', className: 'dw-muted' }, shown ? '当前显示在会话顶部' : '当前已隐藏'),
          h('button', { key: 'b', className: 'dw-btn', disabled: busy, onClick: function () { toggle(key, !shown, label) } }, shown ? '隐藏' : '显示'),
        ])
      }
      return h('div', { className: 'dw-pane' },
        h(Card, { title: '会话顶部入口' },
          row('cottage', '小屋'),
          row('memory', '记忆'),
          h('div', { className: 'dw-muted' }, '只控制会话顶部快捷按钮是否显示，不会停用小屋或记忆功能本身。'),
          h(Status, { msg: msg })))
    }
    function fmtMb(bytes) {
      if (typeof bytes !== 'number' || !isFinite(bytes) || bytes <= 0) return '0 MB'
      return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
    }
    /** 实时语音：开关触发本地 Sherpa-ONNX 0 显存流式转写，同时展示 QQ / Telegram / 微信统一管线状态。 */
    function Voice(props) {
      var v = props.voice, zone = props.zone
      var cfg = v.settings || {}
      var env = v.env || {}
      var sched = v.scheduler || {}
      var models = list(v.models)
      var channels = list(v.channels)
      var microphones = list(v.microphones)
      var recent = list(v.recent)
      var micAutoProbed = useRef(false)
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var formState = useState({
        mode: cfg.mode || 'always',
        modelId: cfg.modelId || 'x-asr-160ms-punct-int8',
        denoise: cfg.denoise !== false,
        voiceprint: cfg.voiceprint === true,
        askEveryMs: String(cfg.askEveryMs == null ? 1000 : cfg.askEveryMs),
        pauseMs: String(cfg.pauseMs == null ? 700 : cfg.pauseMs),
        microphone: cfg.microphone || '',
      })
      var form = formState[0], setForm = formState[1]
      useEffect(function () {
        setForm({
          mode: cfg.mode || 'always',
          modelId: cfg.modelId || 'x-asr-160ms-punct-int8',
          denoise: cfg.denoise !== false,
          voiceprint: cfg.voiceprint === true,
          askEveryMs: String(cfg.askEveryMs == null ? 1000 : cfg.askEveryMs),
          pauseMs: String(cfg.pauseMs == null ? 700 : cfg.pauseMs),
          microphone: cfg.microphone || '',
        })
      }, [cfg.mode, cfg.modelId, cfg.denoise, cfg.voiceprint, cfg.askEveryMs, cfg.pauseMs, cfg.microphone])
      useEffect(function () {
        if (micAutoProbed.current || !env.pythonReady || microphones.length) return
        micAutoProbed.current = true
        postTo(prefix + '/console/voice/', 'microphones', {}).then(function () {
          if (props.refresh) props.refresh()
        }, function () {})
      }, [env.pythonReady, microphones.length])
      function patchForm(patch) { setForm(function (cur) { return Object.assign({}, cur, patch) }) }
      function voicePost(path, body, okText) {
        setBusy(true); setMsg('')
        postTo(prefix + '/console/voice/', path, body || {}).then(function () {
          if (okText) setMsg(okText)
          if (props.refresh) props.refresh()
        }, failedTo(setMsg)).then(function () { setBusy(false) })
      }
      function toggleMaster() {
        setBusy(true); setMsg('')
        post('modules', { voice: !v.enabled }).then(function () {
          setMsg(!v.enabled ? '已开启实时语音，首次开启将自动检查并下载本地模型。' : '已关闭实时语音。')
          if (props.refresh) props.refresh()
          if (typeof notifyLaunchChange === 'function') notifyLaunchChange()
        }, failedTo(setMsg)).then(function () { setBusy(false) })
      }
      function saveSettings() {
        var ask = Number(String(form.askEveryMs).trim())
        var pause = Number(String(form.pauseMs).trim())
        if (!Number.isInteger(ask) || ask < 0 || ask > 10000) { setMsg('抢跑间隔 askEveryMs 必须是 0 到 10000 的整数'); return }
        if (!Number.isInteger(pause) || pause < 200 || pause > 10000) { setMsg('停顿判定 pauseMs 必须是 200 到 10000 的整数'); return }
        voicePost('settings', {
          mode: form.mode,
          modelId: form.modelId,
          denoise: form.denoise,
          voiceprint: form.voiceprint,
          askEveryMs: ask,
          pauseMs: pause,
          microphone: form.microphone.trim(),
        }, '语音设置已保存。')
      }
      var stateLabels = {
        off: '已关闭',
        installing: '正在下载 / 准备环境',
        starting: '正在启动',
        listening: '正在实时聆听',
        ptt: '按住说话收音中',
        paused: '已暂停',
        ready: '已就绪',
        failed: '异常',
      }
      var envLabels = { missing: '未安装', checking: '检查中', installing: '下载 / 安装中', ready: '已就绪', failed: '安装失败' }
      var modeLabels = { 'provider-first': '平台转写优先', 'local-decode': '本地解码转写', 'awaiting-adapter-audio': '边界已接通 · 待适配器音频' }
      var pct = env.totalBytes > 0 ? Math.min(100, Math.round((env.downloadedBytes || 0) * 100 / env.totalBytes)) : 0
      var activeState = stateLabels[v.state] || v.state || '未知'
      var isOk = v.state === 'listening' || v.state === 'ready'
      var isBad = v.state === 'failed' || env.status === 'failed'
      return h('div', { className: 'dw-pane' },
        h(Card, { title: '实时语音（流式语音转写）', delay: 60 },
          h('div', { className: 'dw-setting' },
            h('span', null, h('span', { className: 'dw-big ' + (isOk ? 'dw-ok' : isBad ? 'dw-bad' : 'dw-muted') }, '● ' + activeState)),
            h('button', { className: 'dw-btn primary', disabled: busy, onClick: toggleMaster }, v.enabled ? '关闭实时语音' : '开启实时语音（首次自动下载模型）')),
          h('div', { className: 'dw-muted' }, '本功能为本地 CPU 0 显存实时语音转写（speech-to-text，中英混说与自动标点），不是机器翻译。模型与 Python 依赖隔离存放在 ' + (env.sharedDir || '~/.dsh/dsh-world/voice') + '，不改动插件依赖清单。开启后，DSH 对话栏、小屋与记忆星图会出现专属麦克风按钮，在 DSH 窗口内长按 F8 或按钮即可语音输入（松开自动发往家会话，Esc 取消）。'),
          env.status === 'installing' || env.status === 'checking' ? h('div', { style: { marginTop: 8 } },
            h('div', { className: 'dw-muted' }, (env.stage || '正在准备本地语音环境') + (env.totalBytes > 0 ? ' · ' + fmtMb(env.downloadedBytes) + ' / ' + fmtMb(env.totalBytes) + ' (' + pct + '%)' : '')),
            env.totalBytes > 0 ? h('div', { style: { height: 6, background: 'rgba(128,128,128,0.2)', borderRadius: 3, overflow: 'hidden', marginTop: 4 } },
              h('div', { style: { height: '100%', width: pct + '%', background: 'currentColor', opacity: 0.7 } })) : null) : null,
          KV([
            ['环境状态', envLabels[env.status] || env.status || '—'],
            ['模型文件', env.modelsReady ? '已就绪' : '未就绪'],
            ['可选辅助模型', 'VAD ' + (env.vadReady ? '已下' : '未下') + ' · 降噪 ' + (env.denoiseReady ? '已下' : '未下') + ' · 声纹 ' + (env.speakerReady ? '已下' : '未下') + '（暂未接入推理，不阻塞启动）'],
            ['隔离 Python', env.pythonReady ? '已就绪' : '未就绪'],
            ['当前模型', cfg.modelId || '—'],
            ['实时预览', v.lastPartial ? v.lastPartial : '—'],
            ['调度统计', '派发 ' + String(sched.dispatches || 0) + ' 次 · 抢占取消 ' + String(sched.canceledSpeculative || 0) + ' 次 · 在途尾帧 ' + String(sched.inFlightTails || 0) + (typeof sched.lastDispatchLatencyMs === 'number' ? ' · 上次延迟 ' + sched.lastDispatchLatencyMs + ' ms' : '')],
          ]),
          v.lastError || env.error ? h('div', { className: 'dw-bad' }, '错误：' + (v.lastError || env.error)) : null,
          h('div', { className: 'dw-bar' },
            h('button', { className: 'dw-btn', disabled: busy || env.status === 'installing', onClick: function () { voicePost('install', {}, '已开始检查并下载语音模型。') } }, '下载 / 重检模型'),
            h('button', { className: 'dw-btn', disabled: busy, onClick: function () { voicePost('recheck', {}, '已重新探测本地语音环境。') } }, '重新探测'),
            v.state === 'listening' ? h('button', { className: 'dw-btn', disabled: busy || env.status === 'installing', onClick: function () { voicePost('pause', {}, '已暂停麦克风聆听。') } }, '暂停聆听') : null,
            v.state === 'paused' ? h('button', { className: 'dw-btn', disabled: busy || env.status === 'installing', onClick: function () { voicePost('resume', {}, '已恢复麦克风聆听。') } }, '继续聆听') : null,
            recent.length ? h('button', { className: 'dw-btn', disabled: busy, onClick: function () { voicePost('clear', {}, '已清空最近记录。') } }, '清空记录') : null),
          h(Status, { msg: msg })),
        h(Card, { title: '模型与低延迟参数', delay: 120 },
          h('div', { className: 'dw-setting', style: { flexWrap: 'wrap', gap: 8 } },
            h('label', { style: { width: '100%', display: 'flex', gap: 8, alignItems: 'center' } },
              h('span', { style: { minWidth: 110 } }, '识别模型'),
              h('select', { value: form.modelId, disabled: busy, style: { flex: 1 }, onChange: function (e) { patchForm({ modelId: e.target.value }) } },
                models.map(function (m) { return h('option', { key: m.id, value: m.id }, m.label + '（' + fmtMb(m.sizeBytes) + '）') }))),
            h('label', { style: { width: '100%', display: 'flex', gap: 8, alignItems: 'center' } },
              h('span', { style: { minWidth: 110 } }, '麦克风模式'),
              h('select', { value: form.mode, disabled: busy, onChange: function (e) { patchForm({ mode: e.target.value }) } },
                h('option', { value: 'always' }, '持续聆听（流式断点）'),
                h('option', { value: 'ptt' }, '按住说话（仅 F8 / 按钮收音）'))),
            h('div', { className: 'dw-muted', style: { flexBasis: '100%' } }, '以上模式只控制本地麦克风触发方式；QQ / Telegram / 微信的语音文件解析只复用本地模型，不依赖这两个模式。'),
            h('label', { style: { width: '100%', display: 'flex', gap: 8, alignItems: 'center' } },
              h('span', { style: { minWidth: 110 } }, '抢跑间隔 ms'),
              h('input', { type: 'number', min: 0, max: 10000, value: form.askEveryMs, disabled: busy, style: { width: 120 }, onChange: function (e) { patchForm({ askEveryMs: e.target.value }) } }),
              h('span', { className: 'dw-muted' }, '默认 1000（参考 SayHand 流式抢跑）')),
            h('label', { style: { width: '100%', display: 'flex', gap: 8, alignItems: 'center' } },
              h('span', { style: { minWidth: 110 } }, '停顿判定 ms'),
              h('input', { type: 'number', min: 200, max: 10000, value: form.pauseMs, disabled: busy, style: { width: 120 }, onChange: function (e) { patchForm({ pauseMs: e.target.value }) } }),
              h('span', { className: 'dw-muted' }, '默认 700（尾句停顿检查）')),
            h('label', { style: { width: '100%', display: 'flex', gap: 8, alignItems: 'center' } },
              h('span', { style: { minWidth: 110 } }, '麦克风筛选'),
              h('select', { value: form.microphone, disabled: busy, style: { flex: 1 }, onChange: function (e) { patchForm({ microphone: e.target.value }) } },
                h('option', { value: '' }, '系统默认设备'),
                form.microphone && !microphones.some(function (m) { return m && m.name === form.microphone })
                  ? h('option', { value: form.microphone }, form.microphone + '（当前保存 / 未检测到）')
                  : null,
                microphones.map(function (m) {
                  return h('option', { key: String(m.index) + ':' + m.name, value: m.name }, m.name + (m.default ? '（默认）' : ''))
                })),
              h('button', { type: 'button', className: 'dw-btn', disabled: busy, onClick: function () { voicePost('microphones', {}, '已刷新麦克风列表。') } }, '刷新')),
            h('label', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
              h('input', { type: 'checkbox', checked: form.denoise, disabled: busy, onChange: function (e) { patchForm({ denoise: e.target.checked }) } }),
              '预下载 GTCRN 降噪模型（0.5 MB）'),
            h('label', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
              h('input', { type: 'checkbox', checked: form.voiceprint, disabled: busy, onChange: function (e) { patchForm({ voiceprint: e.target.checked }) } }),
              '预下载 3D-Speaker 声纹模型（27.0 MB，预留）'),
            h('div', { style: { flexBasis: '100%' } },
              h('button', { className: 'dw-btn primary', disabled: busy, onClick: saveSettings }, '保存设置')))),
        h(Card, { title: '渠道统一语音管线', delay: 180 },
          channels.map(function (ch) {
            return h('div', { key: ch.channel, className: 'dw-setting' },
              h('span', null, h('b', null, ch.label), h('span', { className: 'dw-muted' }, ' · ' + (modeLabels[ch.mode] || ch.mode))),
              h('div', { className: 'dw-muted', style: { flexBasis: '100%' } }, ch.detail))
          })),
        h(Card, { title: '最近转写记录（不存原始音频）', delay: 240 },
          recent.length ? recent.map(function (item, idx) {
            var label = item.source === 'mic' ? '麦克风' : (item.channel || '渠道')
            return h('div', { key: idx, className: item.status === 'failed' ? 'dw-bad' : 'dw-muted' },
              clock(item.at, zone) + ' · ' + label + ' · ' + item.status + ' · ' + item.engine + ' · ' + String(item.chars || 0) + ' 字' + (typeof item.latencyMs === 'number' ? ' · ' + item.latencyMs + ' ms' : '') + (item.error ? ' · ' + item.error : ''))
          }) : h('div', { className: 'dw-muted' }, '暂无记录')))
    }
    return {
      tabs: function (coreTabs) {
        var base = Array.isArray(coreTabs) ? coreTabs : []
        var after = {
          overview: [['room', '小屋']],
          photos: [['qq', 'QQ'], ['wechat', '微信'], ['telegram', 'Telegram'], ['voice', '实时语音'], ['phone', '手机端'], ['computer', '我的电脑'], ['inbox', '信箱']],
          cfc: [['appearance', '外观']],
        }
        return base.reduce(function (out, tab) {
          out.push(tab)
          var extra = after[tab[0]]
          if (extra) out.push.apply(out, extra)
          return out
        }, [])
      },
      overviewCards: function (snap, props) {
        return [
          snap.modules ? h(Modules, { key: 'modules', modules: snap.modules, running: snap.running, onSaved: props.refresh }) : null,
          h(Balcony, { key: 'balcony', balcony: snap.balcony, port: snap.balconyPort, running: snap.running, onSaved: props.refresh }),
        ]
      },
      renderTab: function (tab, ctx) {
        var snap = ctx.snap, name = ctx.name, inbox = snap.modules && snap.modules.inbox
        if (tab === 'room') return h(Room, { name: name, room: snap.room, refresh: ctx.refresh })
        if (tab === 'qq') return h('div', { className: 'dw-pane' }, snap.native ? h(Qq, { native: snap.native, onSaved: ctx.refresh }) : h(Card, { title: 'QQ' }, h('div', { className: 'dw-muted' }, 'QQ 通道未开启，请在概览的「接入」中检查配置和开关。')))
        if (tab === 'wechat') return h('div', { className: 'dw-pane' }, snap.wechat ? h(Wechat, { wechat: snap.wechat, zone: snap.timeZone, onSaved: ctx.refresh }) : h(Card, { title: '微信' }, h('div', { className: 'dw-muted' }, '微信通道未开启，请在概览的「接入」中检查配置和开关。')))
        if (tab === 'telegram') return h('div', { className: 'dw-pane' }, snap.telegram ? h(Telegram, { telegram: snap.telegram, zone: snap.timeZone, onSaved: ctx.refresh }) : h(Card, { title: 'Telegram' }, h('div', { className: 'dw-muted' }, 'Telegram 通道未开启，请在概览的「接入」中检查配置和开关。')))
        if (tab === 'voice') return snap.voice ? h(Voice, { voice: snap.voice, zone: snap.timeZone, refresh: ctx.refresh }) : h('div', { className: 'dw-pane' }, h(Card, { title: '实时语音' }, h('div', { className: 'dw-muted' }, '实时语音模块未就绪，请检查世界是否正在运行。')))
        if (tab === 'phone') return h(Phone, { worldId: snap.worldId })
        if (tab === 'computer') return h('div', { className: 'dw-pane' }, snap.computer ? h(Computer, { computer: snap.computer, zone: snap.timeZone }) : h(Card, { title: '我的浏览器' }, h('div', { className: 'dw-muted' }, '我的浏览器没有开启，请在概览的「接入」中检查配置和开关。')))
        if (tab === 'inbox' && inbox) return h('div', { className: 'dw-pane' }, h(Inbox, { inbox: inbox, onSaved: ctx.refresh }))
        if (tab === 'appearance') return h(Appearance, { entries: snap.headerEntries, refresh: ctx.refresh })
        return null
      },
      test: { Inbox: Inbox, Room: Room, Phone: Phone, Modules: Modules, Computer: Computer, Wechat: Wechat, Qq: Qq, Telegram: Telegram, Voice: Voice, Balcony: Balcony, Appearance: Appearance },
      channelTabs: ['qq', 'wechat', 'telegram', 'voice', 'phone', 'computer', 'inbox'],
    }
  }

  function loadCottageView(worldId) {
    return fetch(worldsPath + '/' + encodeURIComponent(worldId) + '/console/cottage-view', { cache: 'no-store' }).then(function (response) {
      if (!response.ok) throw new Error('读取世界状态失败（HTTP ' + response.status + '）')
      return response.json()
    })
  }
  async function sendCottagePrompt(binding, worldId, text, canSend) {
    var view = await loadCottageView(worldId)
    if (!canSend()) throw new Error('页面已切换或关闭，消息未发送')
    if (!view.running || !view.homeSessionId || view.homeSessionId !== binding.sessionId) throw new Error('家会话已变更或未就绪，消息未发送')
    var result = await binding.session.prompt([{ type: 'text', text: text }], 'queue')
    if (!result.ok) throw new Error(result.error && result.error.message || '宿主未确认收到消息')
  }
  function cottageTranscript(entries) {
    var messages = []
    for (var i = entries.length - 1; i >= 0 && messages.length < 8; i--) {
      var entry = entries[i]
      if (entry.type !== 'event') continue
      var e = entry.event, data = e.data, text, role
      if (e.type === 'user/message' && data.source.kind === 'user') { role = 'user'; text = data.content }
      else if (e.type === 'assistant/message') { role = 'assistant'; text = data.message.content }
      else continue
      text = text.filter(function (part) { return part.type === 'text' }).map(function (part) { return part.text }).join('')
      if (text.trim()) messages.push({ seq: e.seq, role: role, text: text })
    }
    return messages.reverse()
  }

  function createVoicePttController() {
    var listeners = []
    var pollTimer = null
    var toastTimer = null
    var holdTimer = null
    var holdSeq = 0
    var wantHold = false
    var refCount = 0
    var keyBound = false
    var state = {
      worldId: '',
      enabled: false,
      worldRunning: false,
      canPtt: false,
      envStatus: 'missing',
      runtimeState: 'off',
      holding: false,
      finishing: false,
      elapsedMs: 0,
      partial: '',
      toast: '',
      toastError: false,
      startedAt: 0,
    }
    function notify() {
      var snap = Object.assign({}, state)
      for (var i = 0; i < listeners.length; i++) listeners[i](snap)
    }
    function set(patch) {
      state = Object.assign({}, state, patch)
      notify()
    }
    function clearTimers() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
      if (holdTimer) { clearInterval(holdTimer); holdTimer = null }
    }
    function showToast(text, isError) {
      if (toastTimer) clearTimeout(toastTimer)
      set({ toast: text, toastError: !!isError })
      toastTimer = setTimeout(function () {
        toastTimer = null
        set({ toast: '', toastError: false })
      }, isError ? 3600 : 2600)
    }
    function voiceUrl(path) {
      return worldsPath + '/' + encodeURIComponent(state.worldId) + '/console/voice/' + (path || '')
    }
    function postVoice(path) {
      return fetch(voiceUrl(path), {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', 'x-dsh-world': '1' },
        body: '{}',
      }).then(function (response) {
        return response.json().catch(function () { return {} }).then(function (body) {
          if (!response.ok) throw new Error(body.error || 'HTTP ' + response.status)
          return body
        })
      })
    }
    function refresh() {
      return loadWorldSelection().then(function (worlds) {
        var worldId = initialWorld(worlds)
        if (!worldId) {
          clearTimers()
          wantHold = false
          set({ worldId: '', enabled: false, worldRunning: false, canPtt: false, holding: false, finishing: false, envStatus: 'missing', runtimeState: 'off', partial: '' })
          return null
        }
        return fetch(worldsPath + '/' + encodeURIComponent(worldId) + '/console/voice/', { cache: 'no-store' }).then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status)
          return res.json()
        }).then(function (v) {
          var enabled = v && v.enabled === true
          var worldRunning = v && v.worldRunning === true
          var canPtt = v && v.canPtt === true
          var envStatus = (v && v.env && v.env.status) || 'missing'
          var runtimeState = (v && v.state) || 'off'
          var partial = (v && v.lastPartial) || ''
          set({ worldId: worldId, enabled: enabled, worldRunning: worldRunning, canPtt: canPtt, envStatus: envStatus, runtimeState: runtimeState, partial: state.holding ? partial : state.partial })
          if ((!enabled || !worldRunning) && state.holding) {
            wantHold = false
            clearTimers()
            set({ holding: false, finishing: false, partial: '', elapsedMs: 0 })
          }
          return v
        })
      }).catch(function () {
        set({ enabled: false, worldRunning: false, canPtt: false, holding: false, finishing: false })
        return null
      })
    }
    function notifyInactive() {
      if (!state.worldRunning) {
        showToast('请先启动世界，并在「实时语音」页开启实时语音。', false)
        return
      }
      if (!state.enabled) {
        showToast('请先在世界控制台 →「实时语音」页开启实时语音。', false)
      }
    }
    function startHold() {
      if (!state.enabled || !state.worldRunning || !state.worldId || state.holding || state.finishing) return
      if (!state.canPtt) {
        showToast(state.envStatus === 'installing' ? '语音模型正在下载中，请稍候…' : '语音模型尚未就绪，请先到「实时语音」页下载模型', true)
        return
      }
      wantHold = true
      var seq = ++holdSeq
      var startedAt = Date.now()
      clearTimers()
      set({ holding: true, finishing: false, partial: '', elapsedMs: 0, startedAt: startedAt, toast: '', toastError: false })
      holdTimer = setInterval(function () {
        if (!wantHold) return
        set({ elapsedMs: Date.now() - startedAt })
      }, 100)
      var seenPtt = false
      pollTimer = setInterval(function () {
        if (!wantHold || !state.worldId) return
        fetch(voiceUrl(''), { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null }).then(function (v) {
          if (!wantHold || seq !== holdSeq || !v) return
          if (!v.enabled || !v.worldRunning) { cancelHold(); return }
          if (v.state === 'ptt') seenPtt = true
          if (v.state === 'failed' || (seenPtt && v.state !== 'ptt')) {
            wantHold = false
            holdSeq++
            clearTimers()
            set({ holding: false, finishing: false, partial: '', elapsedMs: 0, runtimeState: v.state || 'failed' })
            showToast('语音中断：' + (v.lastError || '麦克风已停止'), true)
            return
          }
          set({ partial: v.lastPartial || '', runtimeState: v.state || state.runtimeState })
        }).catch(function () {})
      }, 350)
      postVoice('ptt/start').then(function () {
        if (!wantHold && seq === holdSeq) {
          void postVoice('ptt/cancel').catch(function () {})
        }
      }, function (e) {
        if (seq !== holdSeq) return
        wantHold = false
        clearTimers()
        set({ holding: false, finishing: false, partial: '', elapsedMs: 0 })
        showToast('无法开启麦克风：' + ((e && e.message) || e), true)
      })
    }
    function stopHold() {
      if (!wantHold && !state.holding) return
      wantHold = false
      var seq = holdSeq
      clearTimers()
      set({ holding: false, finishing: true })
      postVoice('ptt/stop').then(function (res) {
        if (seq !== holdSeq) return
        var text = (res && typeof res.text === 'string' && res.text.trim()) || ''
        var dispatched = !!(res && res.dispatched === true)
        set({ finishing: false, partial: '', elapsedMs: 0 })
        if (text && dispatched) showToast('已发送：' + text, false)
        else if (text) showToast('已识别但未发送：' + text, false)
        else showToast('未检测到有效语音', false)
      }, function (e) {
        if (seq !== holdSeq) return
        set({ finishing: false, partial: '', elapsedMs: 0 })
        showToast('语音结束失败：' + ((e && e.message) || e), true)
      })
    }
    function cancelHold() {
      if (!wantHold && !state.holding) return
      wantHold = false
      holdSeq++
      clearTimers()
      set({ holding: false, finishing: false, partial: '', elapsedMs: 0 })
      if (state.worldId) void postVoice('ptt/cancel').catch(function () {})
      showToast('已取消本次语音输入', false)
    }
    function onKeyDown(e) {
      if (e.key !== 'F8' && e.code !== 'F8') {
        if (e.key === 'Escape' && (wantHold || state.holding)) { e.preventDefault(); cancelHold() }
        return
      }
      if (!state.enabled || !state.worldRunning) return
      if (e.repeat || e.isComposing) { e.preventDefault(); return }
      e.preventDefault()
      startHold()
    }
    function onKeyUp(e) {
      if (e.key !== 'F8' && e.code !== 'F8') return
      if (!wantHold && !state.holding) return
      e.preventDefault()
      stopHold()
    }
    function onSafetyRelease() {
      if (wantHold || state.holding) cancelHold()
    }
    function onVisibility() {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') onSafetyRelease()
      else refresh()
    }
    var unsubLaunch = null
    function bindGlobal() {
      if (keyBound || typeof window === 'undefined') return
      keyBound = true
      window.addEventListener('keydown', onKeyDown, true)
      window.addEventListener('keyup', onKeyUp, true)
      window.addEventListener('blur', onSafetyRelease)
      window.addEventListener('focus', refresh)
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
      unsubLaunch = subscribeLaunchChange(refresh)
      void refresh()
    }
    function unbindGlobal() {
      if (!keyBound || typeof window === 'undefined') return
      keyBound = false
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', onSafetyRelease)
      window.removeEventListener('focus', refresh)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      if (unsubLaunch) { unsubLaunch(); unsubLaunch = null }
      if (wantHold || state.holding) cancelHold()
      clearTimers()
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = null }
    }
    return {
      getState: function () { return state },
      subscribe: function (fn) {
        listeners.push(fn)
        refCount++
        if (refCount === 1) bindGlobal()
        fn(Object.assign({}, state))
        return function () {
          var idx = listeners.indexOf(fn)
          if (idx !== -1) listeners.splice(idx, 1)
          refCount = Math.max(0, refCount - 1)
          if (refCount === 0) unbindGlobal()
        }
      },
      start: startHold,
      stop: stopHold,
      cancel: cancelHold,
      notifyInactive: notifyInactive,
      refresh: refresh,
    }
  }

  // ---- 整张床 → dsh-world「世界控制台」 --------------------------------------
  // 0.9.8 仍把全局面板暴露成 ctx.layout；正式切换入口是
  // ctx.layout.selectPanel('world-console')（main keyed slot key = 'world-console'，
  // 由 registerWorldClient 注册；侧栏入口 sidebar.panellist id = 'world-console'）。
  // 本包没有把 layout 写进 inject，所以用 ctx.inject(['layout'], ...) 可选拿到它
  // （dshmarket / dsh-archive-manager 在 DSH 0.4.0-rc.1 就是这么拿的），同时保留
  // ctx.get('layout') 的兜底。读不到就退回点侧栏的「World 控制台」按钮，最后再试
  // 「更多」菜单。失败只 console.warn 一次，状态可在 window.__dshWorldCottage.worldConsoleStatus() 查。
  var worldConsoleState = { attempts: 0, ok: null, via: '', lastError: '', at: 0 }
  var worldConsoleWarned = false
  var lateWorldLayout = null
  // 全屏展示层（只改展示）：从小屋点床 → 控制台时请求整窗铺满；控制台自身也可切换。
  var consolePresentRequested = false
  function requestConsolePresent() {
    cancelSessionReturnRetry()
    consolePresentRequested = true
    try { window.dispatchEvent(new Event('dsh-world:console-present')) } catch (e) {}
  }
  function consumeConsolePresentRequest() {
    var was = consolePresentRequested
    consolePresentRequested = false
    return was
  }
  function worldConsoleStatus() {
    return { attempts: worldConsoleState.attempts, ok: worldConsoleState.ok, via: worldConsoleState.via, lastError: worldConsoleState.lastError, at: worldConsoleState.at }
  }
  function worldConsoleFail(message) {
    worldConsoleState.ok = false
    worldConsoleState.via = ''
    worldConsoleState.lastError = message || '未知错误'
    if (!worldConsoleWarned) {
      worldConsoleWarned = true
      try { console.warn('[dsh-world] 打开 World 控制台失败：' + worldConsoleState.lastError) } catch (e) {}
    }
    return false
  }
  function consoleLabel(value) { return String(value || '').replace(/\s+/g, ' ').trim() }
  function findWorldConsoleEntry() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return null
    var nodes = document.querySelectorAll('button, a, [role="menuitem"], [role="button"]')
    var loose = null
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i]
      if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') continue
      var aria = consoleLabel(el.getAttribute('aria-label') || el.getAttribute('title'))
      var text = consoleLabel(el.textContent)
      if (aria === 'World 控制台' || text === 'World 控制台' || aria === 'World Console' || text === 'World Console') return el
      var hay = (aria + ' ' + text).toLowerCase()
      if (!loose && /world/.test(hay) && /控制台|console/.test(hay)) loose = el
    }
    return loose
  }
  function findMorePanelsEntry() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return null
    // 只认侧栏导航里的「更多」，别误点页面别处的 More 菜单。
    var nodes = document.querySelectorAll('nav button[aria-haspopup="menu"], nav button, nav [role="button"]')
    var loose = null
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i]
      if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') continue
      if (el.getAttribute('aria-haspopup') === 'menu') return el
      if (!loose && /更多|more/i.test(consoleLabel(el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent))) loose = el
    }
    return loose
  }
  function pause(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms) }) }
  async function openWorldConsole(ctx) {
    cancelSessionReturnRetry()
    worldConsoleState.attempts += 1
    worldConsoleState.at = Date.now()
    worldConsoleState.ok = null
    worldConsoleState.via = ''
    worldConsoleState.lastError = ''
    var problem = ''
    // 0.9.8 / DSH 0.4.0-rc.1：layout 是 Cordis 服务，优先用 ctx.inject(['layout']) 捕获的实例
    // （dshmarket / dsh-archive-manager 同款）；旧式 ctx.get('layout') 与 ctx.layout 作为兜底。
    var layouts = []
    try { if (lateWorldLayout) layouts.push(lateWorldLayout) } catch (e) {}
    try { if (ctx && typeof ctx.get === 'function') { var viaGet = ctx.get('layout'); if (viaGet) layouts.push(viaGet) } } catch (e) { problem = String(e && e.message || e) }
    try { if (ctx && ctx.layout) layouts.push(ctx.layout) } catch (e) {}
    for (var li = 0; li < layouts.length; li++) {
      var layout = layouts[li]
      if (!layout || typeof layout.selectPanel !== 'function') continue
      try {
        layout.selectPanel('world-console')
        worldConsoleState.ok = true
        worldConsoleState.via = 'layout'
        return true
      } catch (e) { problem = String(e && e.message || e) }
    }
    var entry = findWorldConsoleEntry()
    if (entry) {
      try {
        entry.click()
        worldConsoleState.ok = true
        worldConsoleState.via = 'dom-sidebar'
        return true
      } catch (e) { problem = String(e && e.message || e) }
    }
    // 面板被收进侧栏「更多」菜单时，先展开菜单再找一次；没找到就合上菜单，不留空菜单。
    var more = findMorePanelsEntry()
    if (more) {
      try {
        more.click()
        await pause(160)
        entry = findWorldConsoleEntry()
        if (entry) {
          entry.click()
          worldConsoleState.ok = true
          worldConsoleState.via = 'dom-more'
          return true
        }
        more.click()
      } catch (e) { problem = String(e && e.message || e) }
    }
    return worldConsoleFail(problem || '找不到 World 控制台入口（layout 服务与侧栏按钮都不可用）')
  }

  // 从控制台「返回小屋」的跨挂载交接：已挂载的 CottageLaunch 直接 setOpen('cottage')；
  // 若主面板还在 world-console（CottageLaunch 被卸掉），由 applyEcosystemSlots 切回会话主面板，
  // 重挂载后的 CottageLaunch 看到 pending 自动打开小屋 dialog。
  var cottageReturn = { pending: false, timer: 0, openers: [] }
  // 从控制台「返回会话」后的切换校验/重试：selectPanel(null) 偶发没生效（main 正在重挂）时补切，
  // 直到控制台 .dw-page 真正卸载或重试上限。新开控制台 / 回小屋前会取消。
  var sessionReturnRetry = { timer: 0, tries: 0 }
  function cancelSessionReturnRetry() {
    if (sessionReturnRetry.timer) { try { clearTimeout(sessionReturnRetry.timer) } catch (e) {} }
    sessionReturnRetry.timer = 0
    sessionReturnRetry.tries = 0
  }
  function cottageUI(react, sessions, hostCtx, voiceCtrl) {
    var h = react.createElement, useState = react.useState, useRef = react.useRef, useEffect = react.useEffect
    function useVoicePtt() {
      var st = useState(function () { return voiceCtrl ? voiceCtrl.getState() : { enabled: false, worldRunning: false, canPtt: false, holding: false, finishing: false, envStatus: 'missing', elapsedMs: 0, partial: '', toast: '', toastError: false } })
      var voice = st[0], setVoice = st[1]
      useEffect(function () {
        if (!voiceCtrl) return
        return voiceCtrl.subscribe(setVoice)
      }, [])
      return voice
    }
    function MicIcon() {
      return h('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false' },
        h('rect', { x: 5.5, y: 2, width: 5, height: 8, rx: 2.5 }),
        h('path', { d: 'M3.2 7.8a4.8 4.8 0 0 0 9.6 0M8 12.6v1.9M5.8 14.5h4.4' }))
    }
    function VoiceMicButton(props) {
      var v = useVoicePtt()
      if (!voiceCtrl) return null
      var compact = props && props.compact
      var inactive = !v.enabled || !v.worldRunning
      if (inactive) {
        return h('button', {
          type: 'button',
          className: 'dw-voice-pill is-dim is-off' + (compact ? ' is-compact' : ''),
          'aria-label': '实时语音未开启，点击提示开启位置',
          'aria-disabled': 'true',
          title: !v.worldRunning ? '世界未运行，启动后可在「实时语音」页开启' : '实时语音未开启，点击查看提示（开启后可按住 F8 说话）',
          onClick: function () { if (voiceCtrl.notifyInactive) voiceCtrl.notifyInactive() },
        }, h(MicIcon), h('span', null, '语音'))
      }
      var holding = v.holding
      var label = holding ? '松开发送' : v.finishing ? '识别中…' : v.canPtt ? (compact ? 'F8' : '按住 F8') : (v.envStatus === 'installing' ? '下载中' : '语音未就绪')
      function down(e) {
        if (e.button !== undefined && e.button !== 0) return
        e.preventDefault()
        if (e.currentTarget && e.currentTarget.setPointerCapture && e.pointerId !== undefined) {
          try { e.currentTarget.setPointerCapture(e.pointerId) } catch (err) {}
        }
        voiceCtrl.start()
      }
      function up(e) {
        if (e && e.preventDefault) e.preventDefault()
        voiceCtrl.stop()
      }
      function cancel() {
        voiceCtrl.cancel()
      }
      return h('button', {
        type: 'button',
        className: 'dw-voice-pill' + (holding ? ' is-holding' : '') + (compact ? ' is-compact' : '') + (!v.canPtt ? ' is-dim' : ''),
        'aria-label': '按住 F8 或长按按钮进行实时语音输入',
        'aria-pressed': holding,
        title: v.canPtt ? '在 DSH 窗口内长按 F8 或按住此按钮说话，松开自动发往家会话（Esc 取消）' : (v.envStatus === 'installing' ? '本地语音模型下载中…' : '请在「实时语音」页下载本地模型'),
        onPointerDown: down,
        onPointerUp: up,
        onPointerCancel: cancel,
        onLostPointerCapture: up,
      }, h(MicIcon), h('span', null, label), holding ? h('i', { className: 'dw-voice-dot', 'aria-hidden': 'true' }) : null)
    }
    function VoiceHud() {
      var v = useVoicePtt()
      if (!voiceCtrl || (!v.holding && !v.finishing && !v.toast)) return null
      var sec = (v.elapsedMs / 1000).toFixed(1)
      return h('div', { className: 'dw-voice-hud' + (v.holding ? ' is-holding' : '') + (v.toastError ? ' is-error' : ''), role: 'status', 'aria-live': 'polite' },
        h('span', { className: 'dw-voice-hud-ring', 'aria-hidden': 'true' }, h(MicIcon)),
        h('div', { className: 'dw-voice-hud-body' },
          h('strong', null, v.holding ? ('正在听写 · ' + sec + 's') : v.finishing ? '正在收尾并发送…' : v.toast),
          v.holding ? h('span', { className: 'dw-voice-hud-sub' }, v.partial || '松开 F8 发送 · Esc 取消') : null))
    }
    var CSS = [
      '.dw-cottage-launch{display:inline-flex;flex:none;gap:5px;align-items:center;white-space:nowrap}',
      '.dw-cottage-launch>button{display:inline-flex;align-items:center;gap:4px;min-height:28px;padding:0 9px;border:1px solid var(--dsw-alias-border-l2,currentColor);border-radius:999px;background:var(--dsw-alias-border-l1,transparent);color:var(--dsw-alias-label-secondary,inherit);font:inherit;font-size:12px;font-weight:500;line-height:18px;cursor:pointer;transition:background-color .15s ease,color .15s ease}',
      '.dw-cottage-launch>button svg,.dw-voice-pill svg{width:13px;height:13px;flex:none}',
      '.dw-voice-pill{display:inline-flex;align-items:center;gap:5px;min-height:28px;padding:0 10px;border:1px solid color-mix(in srgb,#8b7cf6 45%,var(--dsw-alias-border-l2,currentColor));border-radius:999px;background:color-mix(in srgb,#8b7cf6 12%,transparent);color:inherit;font:inherit;font-size:12px;font-weight:500;line-height:18px;cursor:pointer;touch-action:none;user-select:none;transition:background-color .15s ease,border-color .15s ease,box-shadow .15s ease}',
      '.dw-voice-pill.is-compact{min-height:32px;padding:0 10px}',
      '.dw-voice-pill.is-dim{opacity:.65}',
      '.dw-voice-pill.is-off{background:var(--dsw-alias-border-l1,transparent);border-color:var(--dsw-alias-border-l2,currentColor);color:var(--dsw-alias-label-secondary,inherit);opacity:.62}',
      '.dw-voice-pill.is-holding{background:#e05666;border-color:#ff8fa0;color:#fff;box-shadow:0 0 0 4px #e0566638}',
      '.dw-voice-dot{width:6px;height:6px;border-radius:50%;background:#fff;animation:dw-voice-pulse 1s ease-in-out infinite}',
      '.dw-voice-hud{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:9999;display:flex;align-items:center;gap:11px;min-width:220px;max-width:min(460px,calc(100vw - 32px));padding:10px 16px;border-radius:999px;background:#171828e8;border:1px solid #bbb1ff4a;color:#f5f2ff;box-shadow:0 10px 30px #0d0a2066;backdrop-filter:blur(12px);font:13px/1.35 system-ui,sans-serif;pointer-events:none}',
      '.dw-voice-hud.is-holding{border-color:#ff8fa088;box-shadow:0 10px 32px #52132566}',
      '.dw-voice-hud.is-error{border-color:#ff8a8a99;background:#2a171ce8}',
      '.dw-voice-hud-ring{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;flex:none;border-radius:50%;background:#8b7cf630;color:#d6ceff}',
      '.dw-voice-hud.is-holding .dw-voice-hud-ring{background:#e05666;color:#fff;animation:dw-voice-pulse 1s ease-in-out infinite}',
      '.dw-voice-hud-ring svg{width:15px;height:15px}',
      '.dw-voice-hud-body{display:grid;gap:2px;min-width:0}.dw-voice-hud-body strong{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dw-voice-hud-sub{font-size:12px;color:#d7d0ee;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '@keyframes dw-voice-pulse{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.08);opacity:.78}}',
      '@media(prefers-reduced-motion:reduce){.dw-voice-dot,.dw-voice-hud.is-holding .dw-voice-hud-ring{animation:none}.dw-voice-pill{transition:none}}',
      '@media(hover:hover){.dw-cottage-launch>button:hover{background:var(--dsw-alias-interactive-bg-hover,color-mix(in srgb,currentColor 8%,transparent));color:var(--dsw-alias-label-primary,inherit)}}',
      '.dw-cottage-launch>button:active{background:var(--dsw-alias-interactive-bg-active,color-mix(in srgb,currentColor 12%,transparent))}',
      '.dw-cottage-launch>button:focus-visible{outline:2px solid var(--dsw-static-blue-500,currentColor);outline-offset:2px}',
      '@media(prefers-reduced-motion:reduce){.dw-cottage-launch>button{transition:none}}',
      '.dw-memory[open]{display:grid;grid-template-rows:auto minmax(0,1fr);overflow:hidden}.dw-memory-head{display:flex;align-items:center;gap:8px;padding:8px 12px;background:#171924;border-bottom:1px solid #e7cef63b}',
      '.dw-handbook-dialog{padding:0;border:0;background:transparent;overflow:hidden}.dw-handbook-dialog[open]{display:flex;flex-direction:column}',
      '.dw-memory-head strong{margin-right:auto}.dw-memory-head select{max-width:32vw;color-scheme:dark}.dw-memory iframe{width:100%;height:100%;min-height:0;border:0}.dw-memory-status{margin:1em}',
      '.dw-memory-chat{position:absolute;left:16px;bottom:84px;width:min(340px,calc(100% - 24px));color:#f0edff}',
      '.dw-memory-chat .dw-cottage-chat{width:100%;gap:6px;padding:9px 10px;background:#18182be3;border-color:#bbb1ff42;box-shadow:0 5px 20px #110b2540;backdrop-filter:blur(8px)}',
      '.dw-memory-chat .dw-cottage-transcript{max-height:min(10vh,80px)}.dw-memory-chat .dw-cottage-transcript .user{background:#373153}',
      '@media(max-width:1180px){.dw-memory-chat{bottom:104px}}@media(max-width:600px){.dw-memory-chat{left:12px;bottom:118px}}',
      '.dw-memory-chat .dw-cottage-compose textarea{background:#131326}.dw-memory-chat .dw-cottage-compose button:not(:disabled){background:#c4b9fa;color:#24203f}.dw-memory-chat .dw-cottage-compose button:not(:disabled):hover{background:#dbd2ff}',
      '.dw-cottage button,.dw-cottage select{font:inherit;border:1px solid color-mix(in srgb,currentColor 20%,transparent);border-radius:8px;background:transparent;color:inherit;padding:5px 10px;cursor:pointer}',
      '.dw-cottage button:disabled{opacity:.48;cursor:default}',
      '.dw-cottage{position:fixed;inset:0;margin:0;width:100%;height:100%;max-width:none;max-height:none;box-sizing:border-box;border:0;padding:0;overflow:auto;',
      'color:#f5ede3;background:radial-gradient(ellipse at 70% 20%,#4e4142,#282433 58%,#171b28);font:14px/1.5 system-ui,sans-serif}',
      '.dw-cottage *, .dw-cottage-launch *{box-sizing:border-box}.dw-cottage::backdrop{background:#171b28}',
      '.dw-cottage-scene{position:absolute;inset:0;width:100%;height:100%;border:0;display:block}.dw-cottage-frame{position:relative;min-height:100%;isolation:isolate}',
      '.dw-cottage-frame:before{content:"";position:absolute;inset:0;z-index:1;pointer-events:none;background:linear-gradient(180deg,#0d102548,transparent 30%,transparent 56%,#0d102582)}',
      '.dw-cottage-ui{z-index:2;position:relative;pointer-events:none;display:flex;flex-direction:column;justify-content:space-between;min-height:100dvh;gap:16px;padding:clamp(10px,2.4vw,28px)}',
      '.dw-cottage-top{display:flex;flex-direction:column;align-items:flex-start;gap:8px}.dw-cottage-controls,.dw-cottage .dw-cottage-back,.dw-cottage-chat{pointer-events:auto;background:#171924ef;border:1px solid #e7cef63b;border-radius:12px;box-shadow:0 5px 20px #16132260}',
      '.dw-cottage-back{min-height:34px}',
      '.dw-cottage-controls{padding:10px 12px;max-width: min(320px, 72vw)}.dw-cottage-controls h2{font:600 17px/1.2 system-ui;margin:0 0 6px}.dw-cottage-controls p,.dw-cottage-chat p{margin:0}',
      '.dw-cottage-status{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.dw-cottage-controls select{max-width:150px;color-scheme:dark}.dw-cottage button:not(:disabled):hover{background:#3d3549}',
      '.dw-cottage button:focus-visible,.dw-cottage select:focus-visible,.dw-cottage textarea:focus-visible{outline:2px solid #f3bb93;outline-offset:3px}',
      '.dw-cottage-chat{align-self:center;width:min(620px,100%);padding:10px 12px;display:grid;gap:8px}.dw-cottage-chat label{font-weight:600}',
      '.dw-cottage-chat.is-collapsed{align-self:center;width:min(440px,calc(100% - 12px));padding:6px 8px;border-radius:999px;display:flex;align-items:center;gap:6px;cursor:text;background:#171924e8;border-color:#e7cef64a;box-shadow:0 8px 26px #0d0b1c66,inset 0 1px 0 #ffffff12}',
      '.dw-cottage-chat.is-collapsed>label,.dw-cottage-chat.is-collapsed>.dw-cottage-transcript,.dw-cottage-chat.is-collapsed>.dw-cottage-empty,.dw-cottage-chat.is-collapsed>.dw-cottage-alert,.dw-cottage-chat.is-collapsed>[role="status"]{display:none}',
      '.dw-cottage-chat.is-collapsed .dw-cottage-compose{width:100%;align-items:center;gap:6px}',
      '.dw-cottage-chat.is-collapsed .dw-cottage-compose textarea{height:34px;min-height:34px;line-height:20px;padding:6px 14px;border-radius:999px;resize:none;background:#ffffff0d;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;cursor:pointer}',
      '.dw-cottage-chat.is-collapsed .dw-cottage-compose button{display:none}',
      '@media(hover:hover){.dw-cottage-chat.is-collapsed:hover{border-color:#f3bb93aa;background:#1d1e2ce8}}',
      '.dw-cottage-transcript{display:flex;flex-direction:column;gap:6px;max-height:min(23vh,200px);overflow:auto;overscroll-behavior:contain;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.dw-cottage-transcript p{padding:6px 9px;background:#211f32;border-radius:8px;max-width:90%}.dw-cottage-transcript .user{align-self:flex-end;background:#42334f}',
      '.dw-cottage-empty{color:#dcccd9}.dw-cottage-alert{color:#ffc4b8;white-space:pre-wrap;overflow-wrap:anywhere}.dw-cottage-compose{display:flex;align-items:flex-end;gap:8px}',
      '.dw-cottage-compose textarea{min-width:0;flex:1;resize:vertical;max-height:25vh;border:1px solid #e7cef646;border-radius:8px;background:#10203366;color:inherit;padding:7px 9px;font:inherit}',
      '.dw-cottage-compose button:not(:disabled){background:#e8c19f;color:#332134}.dw-cottage-compose button:not(:disabled):hover{background:#ffe0c5}',
      '@media(max-width:480px){.dw-cottage-ui{gap:12px}.dw-cottage-controls{max-width:66vw}.dw-cottage-back{white-space:normal}}',
      // ── 小屋宿主旧 UI 清理（只作用于 .dw-cottage:not(.dw-memory)；记忆星图不动）──
      // 1) 隐藏旧黑色「小屋 / 在家·空闲 / 刷新 / 世界下拉」整块控件（房间自己的粉色左栏保留）。
      'html .dw-cottage:not(.dw-memory) .dw-cottage-controls{display:none!important}',
      // 2) 宿主暗色渐变遮罩去掉，让房子恢复原本亮度；底部聊天自身还有深色玻璃底，不受影响。
      'html .dw-cottage:not(.dw-memory) .dw-cottage-frame:before{background:none!important}',
      // 3) 旧 top 脱离文档流，聊天栏继续贴底；旧右上返回只留不可见焦点目标，可见返回按钮由房间左栏注入（见下方收尾）。
      'html .dw-cottage:not(.dw-memory) .dw-cottage-ui{justify-content:flex-end!important}',
      'html .dw-cottage:not(.dw-memory) .dw-cottage-top{position:absolute!important;top:clamp(12px,2.5vw,32px)!important;right:clamp(12px,2.5vw,32px)!important;left:auto!important;align-items:flex-end!important;gap:0!important;margin:0!important;padding:0!important;z-index:6!important;pointer-events:none!important}',
      // 4) 「返回标准模式」旧按钮的纸面样式（现仅作 1px 可聚焦占位，真正的可见按钮在房间左栏；保留样式便于对照与回退）。
      'html .dw-cottage:not(.dw-memory) .dw-cottage-back{pointer-events:auto!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;gap:7px!important;width:auto!important;max-width:none!important;height:38px!important;min-height:38px!important;margin:0!important;padding:0 14px!important;box-sizing:border-box!important;border:1px solid #ecd7d1!important;border-radius:11px!important;background:#fffaf7!important;color:#8c304d!important;box-shadow:0 8px 22px rgba(108,50,68,.16),0 2px 0 rgba(117,58,74,.06)!important;font:600 13px/1.2 "Microsoft YaHei UI",system-ui,sans-serif!important;letter-spacing:.04em!important;white-space:nowrap!important;cursor:pointer!important;transform:none!important;translate:none!important;transition:background .16s ease,border-color .16s ease,color .16s ease,box-shadow .16s ease,transform .12s ease!important}',
      'html .dw-cottage:not(.dw-memory) .dw-cottage-back::before{content:""!important;display:block!important;flex:none!important;width:15px!important;height:15px!important;background:currentColor!important;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 24 24%22%3E%3Cpath fill=%22black%22 d=%22M10 17l5-5-5-5v3H4v4h6v3z%22/%3E%3C/svg%3E") center/contain no-repeat!important;mask:url("data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 24 24%22%3E%3Cpath fill=%22black%22 d=%22M10 17l5-5-5-5v3H4v4h6v3z%22/%3E%3C/svg%3E") center/contain no-repeat!important}',
      'html .dw-cottage:not(.dw-memory) .dw-cottage-back:hover{background:#fbe7e3!important;border-color:#d9a4ad!important;color:#8c304d!important;box-shadow:0 8px 22px rgba(108,50,68,.18),0 2px 0 rgba(117,58,74,.08)!important}',
      'html .dw-cottage:not(.dw-memory) .dw-cottage-back:active{transform:translateY(1px)!important;background:#f6dcd7!important}',
      'html .dw-cottage:not(.dw-memory) .dw-cottage-back:focus-visible{outline:2px solid #a93a5b!important;outline-offset:2px!important}',
      // 左栏接管收尾：宿主旧 top 仍绝对定位但内容不可见；旧「返回标准模式」做成 1px 可聚焦隐藏按钮，
      // 保留 React autoFocus（避免隐藏后焦点落到 textarea 把聊天自动展开），点击由房间内 #dw-room-back 转调。
      'html .dw-cottage:not(.dw-memory) .dw-cottage-back{position:absolute!important;display:inline-flex!important;width:1px!important;height:1px!important;min-height:0!important;padding:0!important;margin:-1px!important;overflow:hidden!important;clip:rect(0 0 0 0)!important;clip-path:inset(50%)!important;white-space:nowrap!important;border:0!important;opacity:0!important;pointer-events:none!important}',
      // 粉色手账版 HomeChat 纸面（只在 .dw-cottage:not(.dw-memory)）。
      /*@css:ecosystem-cottage-theme.css*/'',
    ].join('')

    function HomeChat(props) {
      var homeId = props.homeId, bindingRef = useRef(null), sending = useRef(false), transcript = useRef(null)
      var dataState = useState(null), data = dataState[0], setData = dataState[1]
      // 小屋的聊天展开态由 CottageLaunch 持有（收起/展开、书架让位、重渲染都不丢）；单独复用（MemoryChat）未传时用本地 state 兜底。
      var localDraftState = useState(''), localDraft = localDraftState[0], setLocalDraft = localDraftState[1]
      var draftBound = typeof props.setDraft === 'function' && typeof props.draft === 'string'
      var draft = draftBound ? props.draft : localDraft
      var setDraft = draftBound ? props.setDraft : setLocalDraft
      var expanded = props.expanded !== false
      var sendState = useState(''), sendStatus = sendState[0], setSendStatus = sendState[1]
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      useEffect(function () {
        if (!homeId) return
        var alive = true, ref, offEvents, offSession
        function failure(e) { if (alive) setData({ id: homeId, error: String(e.message || e) }) }
        try { ref = sessions.retain(homeId, { source: 'dshWorldCottage' }) } catch (e) { failure(e); return }
        ref.ready.then(function (binding) {
          if (!alive) return
          if (binding.sessionId !== homeId) throw new Error('无法打开当前世界的家会话')
          bindingRef.current = binding
          function refresh() {
            var state = binding.session.getSnapshot()
            setData({ id: homeId, running: state.running, error: state.openState === 'error' ? String(state.openError || '无法读取家会话') : '',
              removed: state.removed, messages: cottageTranscript(binding.eventSource.getSnapshot().entries) })
          }
          offEvents = binding.eventSource.subscribe(refresh)
          offSession = binding.session.subscribe(refresh)
          refresh()
        }).catch(failure)
        return function () { alive = false; bindingRef.current = null; if (offEvents) offEvents(); if (offSession) offSession(); ref.release() }
      }, [homeId])
      var current = data && data.id === homeId ? data : null
      var messages = current && current.messages || []
      var last = messages.length ? messages[messages.length - 1].seq : 0
      useEffect(function () { if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight }, [homeId, last])
      var ready = !!(homeId && current && !current.removed && !current.error && bindingRef.current && bindingRef.current.sessionId === homeId)
      async function send(event) {
        event.preventDefault()
        var text = draft.trim(), binding = bindingRef.current, dialog = event.currentTarget.closest('dialog')
        if (!text || !ready || sending.current || !binding || binding.sessionId !== homeId) return
        sending.current = true; setBusy(true); setSendStatus('')
        try {
          await sendCottagePrompt(binding, props.worldId, text, function () { return !!dialog && dialog.open && bindingRef.current === binding })
          if (bindingRef.current === binding) { setDraft(''); setSendStatus('已送到家') }
        } catch (e) { setSendStatus('发送未确认：' + (e.message || e)) }
        finally { sending.current = false; setBusy(false) }
      }
      return h('form', { className: 'dw-cottage-chat' + (expanded ? '' : ' is-collapsed'), onSubmit: send, 'aria-expanded': expanded ? 'true' : 'false', onClick: function () { if (!expanded && props.onExpand) props.onExpand() } },
        h('label', { htmlFor: 'dw-cottage-message' }, '和家里说话', current && current.running ? ' · 正在回复' : ''),
        messages.length ? h('div', { className: 'dw-cottage-transcript', ref: transcript, role: 'log', 'aria-label': '家会话近期消息' }, messages.map(function (m) {
          return h('p', { className: m.role, key: m.seq }, h('b', null, m.role === 'user' ? '你：' : (props.name || '她') + '：'), m.text)
        })) : h('p', { className: 'dw-cottage-empty' }, props.waiting || (!homeId ? '家会话还没就绪。' : current && !current.error ? '还没有可以显示的消息。' : current ? '家会话不可用。' : '正在打开家会话…')),
        h('div', { className: 'dw-cottage-compose' },
          h('textarea', { id: 'dw-cottage-message', rows: props.compact ? 1 : expanded ? 2 : 1, maxLength: 12000, value: draft, readOnly: busy, placeholder: expanded ? '只发送到这个世界的「家」' : '和家里说话 · 点开', onChange: function (e) { setDraft(e.target.value) },
            onFocus: function () { if (!expanded && props.onExpand) props.onExpand() },
            onKeyDown: function (e) { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !(e.nativeEvent || e).isComposing) send(e) } }),
          h(VoiceMicButton, { compact: true }),
          h('button', { type: 'submit', disabled: !ready || !draft.trim() || busy }, busy ? '发送中…' : '发送')),
        current && current.error ? h('p', { className: 'dw-cottage-alert', role: 'alert' }, current.error) : null,
        sendStatus ? h('p', { role: 'status', className: sendStatus === '已送到家' ? 'dw-cottage-empty' : 'dw-cottage-alert' }, sendStatus) : null)
    }

    function useCottageView(worldId) {
      var viewState = useState(null), view = viewState[0], setView = viewState[1]
      var errorState = useState(''), error = errorState[0], setError = errorState[1]
      var reload = useRef(null)
      useEffect(function () {
        var alive = true, inFlight = false
        function load() {
          if (inFlight) return
          inFlight = true
          loadCottageView(worldId).then(function (next) { if (alive) { setView(next); setError('') } }, function (e) {
            if (alive) { setView(null); setError(String(e.message || e)) }
          }).finally(function () { inFlight = false })
        }
        reload.current = load; load()
        var timer = setInterval(function () { if (document.visibilityState === 'visible') load() }, 8000)
        return function () { alive = false; clearInterval(timer); reload.current = null }
      }, [worldId])
      return { view: view, error: error, reload: function () { if (reload.current) reload.current() } }
    }

    function CottageWorld(props) {
      var state = useCottageView(props.worldId), view = state.view, error = state.error
      var name = (view && view.name) || '', status = view && view.status
      var chatState = useState(false), chatExpanded = chatState[0], setChatExpanded = chatState[1]
      var frame = useRef(null), chatExpandedRef = useRef(false), shelfRestoreRef = useRef(0)
      chatExpandedRef.current = chatExpanded
      // 占满房间的浮层会给父页 <html> 加一个让位 class：书架/画册用 roomshelf-parent-open，
      // 五斗柜的「归档速查」用 archive-quick-parent-open（新版两套并存的父页隐藏 CSS 各管各的）。
      function shelfOpen() {
        try {
          var root = document.documentElement
          return root.classList.contains('roomshelf-parent-open') || root.classList.contains('archive-quick-parent-open')
        } catch (e) { return false }
      }
      function expandChat() { shelfRestoreRef.current = 0; setChatExpanded(true) }
      useEffect(function () {
        function onMessage(event) {
          if (!frame.current || event.source !== frame.current.contentWindow) return
          var message = event.data
          if (!message || typeof message !== 'object') return
          if (message.type === 'dsh-world:open-memory') {
            if (props.onOpenMemory) props.onOpenMemory(props.worldId)
          } else if (message.type === 'dsh-world:open-world-settings') {
            // 整张床 → dsh-world 世界控制台（不是 DSH 桌面设置）。来源已在上面的 event.source 校验。
            if (props.onOpenWorldSettings) props.onOpenWorldSettings(props.worldId)
          } else if (message.type === 'dsh-world:room-pointer') {
            // 书架/归档速查开着时房间里的点击都发 room-pointer：别把它们背后的聊天收起来，合上后要回到原样。
            if (shelfOpen()) return
            // 记下这次点击前是不是展开的：若它就是点开书架/归档速查的那一下，让位时把展开态还回去（见下一个 effect）。
            shelfRestoreRef.current = chatExpandedRef.current ? Date.now() : 0
            setChatExpanded(false)
          }
        }
        window.addEventListener('message', onMessage)
        return function () { window.removeEventListener('message', onMessage) }
      }, [props.worldId, props.onOpenMemory, props.onOpenWorldSettings])
      // 点书架/归档速查时房间先发 room-pointer，再给父页 <html> 加让位 class（roomshelf-parent-open / archive-quick-parent-open）。若这次点击前聊天是展开的，让位时把展开态还回去（纯 CSS 隐藏），合上后聊天仍是展开的。1.5s 的窗口只用来认「刚点的那一下」；过期不清会误恢复。
      useEffect(function () {
        if (typeof MutationObserver !== 'function') return
        var root = document.documentElement
        function reliefOpen() { return root.classList.contains('roomshelf-parent-open') || root.classList.contains('archive-quick-parent-open') }
        var wasOpen = reliefOpen()
        var observer = new MutationObserver(function () {
          var isOpen = reliefOpen()
          if (isOpen === wasOpen) return
          wasOpen = isOpen
          if (isOpen && shelfRestoreRef.current && Date.now() - shelfRestoreRef.current < 1500) { shelfRestoreRef.current = 0; setChatExpanded(true) } else if (!isOpen || shelfRestoreRef.current) shelfRestoreRef.current = 0
        })
        observer.observe(root, { attributes: true, attributeFilter: ['class'] })
        return function () { observer.disconnect() }
      }, [])
      useEffect(function () {
        if (!chatExpanded) return
        function onPointerDown(event) {
          var target = event.target
          if (target && target.closest && target.closest('.dw-cottage-chat')) return
          shelfRestoreRef.current = 0
          setChatExpanded(false)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        return function () { document.removeEventListener('pointerdown', onPointerDown, true) }
      }, [chatExpanded])
      // 只取布尔值进依赖：view 每 8s 轮询换新对象，不能直接依赖整个 view（会反复拆装按钮）。
      var roomReady = !!(view && view.roomReady)
      useEffect(function () {
        if (!roomReady) return
        var el = frame.current
        if (!el) return

        var STYLE_ID = 'dw-room-left-cleanup-style'
        var BTN_ID = 'dw-room-back'
        var MAX_TRIES = 150          // 200ms × 150 ≈ 30s；成功后/超时后都停定时器
        var disposed = false
        var timer = 0
        var tries = 0
        var doc = null               // 最近一次访问到的房间 document，清理时用
        var insertedStyle = false
        var insertedButton = false

        // 只作用于当前小屋房间；全部 !important 压过 room 里的 !important 规则。
        // 当前 room 的 body > header > button（粉色纸白）规则负责几何/底色/字体，这里只补：
        //   - 隐藏三个入口；
        //   - 玫红字 #8c304d（room 原按钮文字是 --ru-ink；返回箭头原为 --ru-rose，这里也统一成 #8c304d）；
        //   - order:4（房间无 order 时按钮在末尾；若以后有 room-ui.css 的 order 4/5，也能落在 #notes 后）；
        //   - 手记展开时让位（visibility 保留占位，不重排）。
        var css = [
          '/* dsh-world host-injected: room-left-cleanup */',
          '#fullscreen, #album-handbook, #album-gallery { display: none !important; }',
          'html body > header > #dw-room-back { order: 4 !important; color: #8c304d !important; }',
          'html body > header > #dw-room-back > svg { color: #8c304d !important; }',
          'body:has(#notes[open]) > header > #dw-room-back { visibility: hidden !important; pointer-events: none !important; }',
          '/* 左栏字色统一（只作用 header / nav / #orbit / #garden-tools / #home；不碰 .bubble / #dsh-hot-label / 天气木牌）。 */',
          'body > header, body > nav, body > #orbit, body > #garden-tools, body > #home { --ru-ink: #8c304d !important; --ru-ink-soft: #a35b6e !important; }',
          'body > header, body > header > #day, body > nav, body > #orbit, body > #garden-tools, body > #home { color: #8c304d !important; }',
          'body > header > #day #whale { stroke: #8c304d !important; }',
          '/* 鲸鱼插画子路径有硬编码蓝/米色（presentation attribute 会压过继承），逐项收进玫红墨色系。 */',
          'body > header > #day #whale path[stroke="#608fc3"] { stroke: #a93a5b !important; }',
          'body > header > #day #whale path[fill="#648fc5"] { fill: #8c304d !important; }',
          'body > header > #day #whale path[fill="#fff9e5"] { fill: #fbe7e3 !important; }',
          'body > header > #day #whale path[fill="#4773a5"] { fill: #a93a5b !important; }',
          'body > header > #day #whale circle[fill="#283554"] { fill: #fffaf7 !important; }',
          'body > header > details > summary svg, body > header > button svg, body > nav button svg, body > #orbit button svg, body > #garden-tools svg, body > #home svg { color: #8c304d !important; }',
          'body > #orbit button:not(#recenter) { color: #8c304d !important; }',
          'body > header > details[open] > summary svg, body > nav button[aria-pressed="true"] svg, body > #orbit #recenter svg, body > #garden-tools > #roof svg { color: #fffaf7 !important; }',
          /*@css:ecosystem-room-theme.css*/'',
          '/* 书架右上角只留「刷新」「关闭」：收掉全屏（不是 header 的 #fullscreen）与顶栏返回手账桌入口；手账内部返回不在此选择器。 */',
          '#shelf-layer .topbar .top-actions button[data-act="fullscreen"], #shelf-layer .topbar .top-actions button[data-act="back"] { display: none !important; }',
        ].join('\n')

        function onBack(event) {
          // 防冒泡：这是宿主控制，不要触发房间里的热区/文档级点击监听。
          try { if (event) { event.preventDefault(); event.stopPropagation() } } catch (e) {}
          // 找父页（宿主）的返回按钮。它仍在 DOM，只是被宿主 CSS 做成不可见可聚焦占位；
          // 程序化 .click() 照样触发 React onClick=closeDialog。
          var hostBack = null
          try {
            var host = el.closest ? el.closest('.dw-cottage') : null
            if (host) hostBack = host.querySelector('.dw-cottage-back')
          } catch (e) {}
          if (!hostBack) {
            try { hostBack = document.querySelector('.dw-cottage:not(.dw-memory) .dw-cottage-back') } catch (e) { hostBack = null }
          }
          if (hostBack && typeof hostBack.click === 'function') hostBack.click()
        }

        // 成功 = 样式已在 + 按钮已在；返回 false 仅表示「还不是最终房间文档 / header 还没出来」，等重试。
        function ensure() {
          if (disposed) return false
          var d = null
          try { d = el.contentDocument || (el.contentWindow && el.contentWindow.document) } catch (e) { d = null }
          if (!d || !d.head || !d.documentElement || typeof d.getElementById !== 'function') return false
          doc = d

          // 1) 样式：按 id 只注一次；#album-* 迟后插入也自动被隐藏。
          if (!d.getElementById(STYLE_ID)) {
            var style = d.createElement('style')
            style.id = STYLE_ID
            style.textContent = css
            ;(d.head || d.documentElement).appendChild(style)
            insertedStyle = true
          }

          // header 可能还不在（about:blank / 解析早期）→ 留给 load + 轮询。
          var header = d.querySelector ? d.querySelector('body > header') : null
          if (!header) return false

          // 2) 按钮：按 id 只建一次；append 到 body > header 末尾，即「小屋手记」下面。
          if (!d.getElementById(BTN_ID)) {
            var btn = d.createElement('button')
            btn.id = BTN_ID
            btn.type = 'button'
            btn.className = 'paper action'
            btn.title = '返回标准模式'
            btn.setAttribute('aria-label', '返回标准模式')

            // 与旧宿主 .dw-cottage-back::before 同一个返回箭头；用 DOM API 建，不拼 innerHTML。
            var svgNS = 'http://www.w3.org/2000/svg'
            var svg = d.createElementNS(svgNS, 'svg')
            svg.setAttribute('viewBox', '0 0 24 24')
            svg.setAttribute('aria-hidden', 'true')
            svg.setAttribute('focusable', 'false')
            var path = d.createElementNS(svgNS, 'path')
            path.setAttribute('fill', 'currentColor')
            path.setAttribute('d', 'M10 17l5-5-5-5v3H4v4h6v3z')
            svg.appendChild(path)
            btn.appendChild(svg)
            btn.appendChild(d.createTextNode('返回标准模式'))

            btn.addEventListener('click', onBack)
            header.appendChild(btn)
            insertedButton = true
          }
          return !!d.getElementById(BTN_ID)
        }

        function stopPoll() { if (timer) { clearInterval(timer); timer = 0 } }
        function tick() {
          if (disposed) return
          if (ensure()) { tries = 0; stopPoll(); return }
          if (!timer) { tries = 0; timer = setInterval(tick, 200) }
          tries += 1
          if (tries >= MAX_TRIES) stopPoll()   // 超时停掉；之后 iframe load 若再来，tick 会重新试
        }

        // load：换文档 / 刷新后旧注入节点随旧 document 消失，这里重新注入；
        // 立即 tick 一次 + 200ms 轮询兜底首载。成功后立即停轮询。
        el.addEventListener('load', tick)
        tick()

        return function () {
          disposed = true
          stopPoll()
          try { el.removeEventListener('load', tick) } catch (e) {}
          try {
            if (doc) {
              var style = doc.getElementById(STYLE_ID)
              if (style && insertedStyle) style.remove()
              var btn = doc.getElementById(BTN_ID)
              if (btn) {
                btn.removeEventListener('click', onBack)
                if (insertedButton) btn.remove()
              }
            }
          } catch (e) {}
          doc = null
        }
      }, [roomReady, props.worldId])
      var statusText = error || (!view ? '正在读取小屋…' : !view.running ? '世界未运行' : !view.homeSessionId ? '正在等待家会话' : status === 'running' ? '正在做事' : status === 'idle' ? '在家 · 空闲' : '在家 · 休息')
      return h('div', { className: 'dw-cottage-frame' },
        view && view.roomReady ? h('iframe', { ref: frame, className: 'dw-cottage-scene', src: worldsPath + '/' + encodeURIComponent(props.worldId) + '/room/', title: '小屋场景', allow: 'fullscreen' }) : null,
        h('div', { className: 'dw-cottage-ui' },
          props.top(name, statusText, state.reload),
          h(HomeChat, { worldId: props.worldId, homeId: !error && view && view.running ? view.homeSessionId : null, name: name,
            draft: props.draft, setDraft: props.setDraft, expanded: chatExpanded, onExpand: expandChat })))
    }

    function CottageWindow(props) {
      var self = useRef(null), leavingRef = useRef(false)
      var selectedState = useState(''), selected = selectedState[0], select = selectedState[1]
      var listState = useState(null), ids = listState[0], setIds = listState[1]
      var errorState = useState(''), error = errorState[0], setError = errorState[1]
      useEffect(function () {
        var alive = true
        var dialog = self.current
        var shown = false
        // 全屏顺序：Electron/Chromium 下若先 dialog.showModal() 再同一帧
        // requestFullscreen()，top-layer dialog 会停在 DOM 里却不绘制，看着像点了没反应。
        // 改为先申请整窗全屏，等 fullscreenchange / 成功后再 showModal；被拒或不支持时直接 showModal。
        var showTimer = 0
        function showDialogOnce() {
          if (showTimer) { try { clearTimeout(showTimer) } catch (e) {} showTimer = 0 }
          if (!alive || shown || !dialog) return
          shown = true
          if (!dialog.open) { try { dialog.showModal() } catch (e) {} }
        }
        // 在无全屏权限或 requestFullscreen 挂起的宿主/WebView 里兜底弹出 dialog，避免点击「小屋」无反应。
        try { showTimer = setTimeout(showDialogOnce, 180) } catch (e) {}
        // 进小屋 = 整窗全屏：Electron/Windows 原生标题栏三键在全屏时自动不显示。
        // requestFullscreen 需要用户手势，被拒或不支持时静默降级（小屋照常可用）。
        var wasFullscreen = false
        function exitCottageFullscreen() {
          try {
            if (typeof document.exitFullscreen !== 'function') return
            if (!wasFullscreen && document.fullscreenElement !== document.documentElement) return
            var result = document.exitFullscreen()
            if (result && typeof result.catch === 'function') result.catch(function () {})
          } catch (e) {}
        }
        function onFullscreenChange() {
          if (!alive) return
          if (document.fullscreenElement) { wasFullscreen = true; showDialogOnce(); return }
          if (!wasFullscreen) return
          wasFullscreen = false
          if (leavingRef.current || !dialog || !dialog.open) return
          // Esc（或系统）退出全屏时小屋还开着：把 dialog 也收起，回到标准模式。
          leavingRef.current = true
          try { dialog.close() } catch (e) {}
        }
        document.addEventListener('fullscreenchange', onFullscreenChange)
        try {
          var root = document.documentElement
          if (root && typeof root.requestFullscreen === 'function') {
            var request = root.requestFullscreen()
            if (document.fullscreenElement === root) { wasFullscreen = true; showDialogOnce() }
            if (request && typeof request.then === 'function') {
              request.then(function () {
                wasFullscreen = true
                // 请求还在路上时小屋就关了/切了：别把页面留在全屏里。
                if (!alive) { exitCottageFullscreen(); return }
                showDialogOnce()
              }, function () { showDialogOnce() })
            } else {
              showDialogOnce()
            }
          } else {
            showDialogOnce()
          }
        } catch (e) { showDialogOnce() }
        loadWorldSelection().then(function (worlds) { if (alive) { setIds(worlds.ids); select(initialWorld(worlds)) } }, function (e) {
          if (alive) setError(String(e.message || e))
        })
        return function () {
          alive = false
          if (showTimer) { try { clearTimeout(showTimer) } catch (e) {} showTimer = 0 }
          document.removeEventListener('fullscreenchange', onFullscreenChange)
          // 返回标准模式 / 关小屋 / 切去记忆星图 / 切去世界控制台，都从这里退出全屏。
          exitCottageFullscreen()
        }
      }, [])
      function closeDialog() {
        if (self.current && self.current.open) self.current.close()
      }
      function top(name, status, refresh) {
        return h('div', { className: 'dw-cottage-top' },
          h('section', { className: 'dw-cottage-controls', 'aria-label': '小控制台' },
            h('h2', { id: 'dw-cottage-title' }, name ? name + '的小屋' : '小屋'),
            h('div', { className: 'dw-cottage-status' }, h('p', { role: 'status' }, status),
              ids && ids.length > 1 ? h('select', { 'aria-label': '小屋所属世界', value: selected, onChange: function (e) { select(e.target.value) } }, ids.map(function (id) { return h('option', { key: id, value: id }, id) })) : null,
              refresh ? h('button', { type: 'button', onClick: refresh }, '刷新') : null)),
          h('button', { type: 'button', className: 'dw-cottage-back', autoFocus: true, onClick: closeDialog }, '返回标准模式'))
      }
      return h('dialog', { className: 'dw-cottage', ref: self, 'aria-labelledby': 'dw-cottage-title', onClose: props.close,
        onCancel: function (event) { event.preventDefault(); leavingRef.current = true; closeDialog() } },
        selected ? h(CottageWorld, { key: selected, worldId: selected, top: top, draft: props.draft, setDraft: props.setDraft, onOpenMemory: props.onOpenMemory, onOpenWorldSettings: props.onOpenWorldSettings }) : h('div', { className: 'dw-cottage-ui' }, top('', error || (ids ? '没有已加载的世界' : '正在加载世界…'))))
    }

    function MemoryChat(props) {
      var state = useCottageView(props.worldId), view = state.view
      return h('footer', { className: 'dw-memory-chat' },
        h(HomeChat, { worldId: props.worldId, homeId: !state.error && view && view.running ? view.homeSessionId : null,
          name: view && view.name, compact: true, waiting: state.error || (view && !view.running ? '世界未运行，启动后可发送到家。' : '') }))
    }

    function MemoryWindow(props) {
      var dialog = useRef(null), frame = useRef(null), detach = useRef(null)
      var world = useState(null), selection = world[0], setWorld = world[1]
      var failure = useState(''), error = failure[0], setError = failure[1]
      function close() { if (dialog.current) dialog.current.close() }
      function watchFrame() {
        if (detach.current) detach.current()
        var doc = frame.current && frame.current.contentDocument
        if (!doc) return
        var back = doc.getElementById('starmapReturn')
        function esc(e) { if (e.key === 'Escape') { e.preventDefault(); close() } }
        // 星图左下角的返回键为「返回小屋」，点击真正切回小屋 dialog（不是只关星图回标准模式）。
        function returnToCottage() {
          if (typeof props.onReturnCottage === 'function') { props.onReturnCottage(); return }
          close()
        }
        if (back) {
          back.textContent = '返回小屋'
          back.title = '返回小屋'
          back.setAttribute('aria-label', '返回小屋')
          back.addEventListener('click', returnToCottage)
          back.hidden = false
        }
        doc.addEventListener('keydown', esc)
        detach.current = function () {
          if (back) back.removeEventListener('click', returnToCottage)
          doc.removeEventListener('keydown', esc)
          detach.current = null
        }
      }
      useEffect(function () {
        var alive = true
        if (!dialog.current.open) dialog.current.showModal()
        loadWorldSelection().then(function (result) { if (alive) setWorld({ ids: result.ids, id: initialWorld(result) }) }, function (e) { if (alive) setError(String(e.message || e)) })
        return function () { alive = false; if (detach.current) detach.current() }
      }, [])
      return h('dialog', { className: 'dw-cottage dw-memory', ref: dialog, 'aria-label': '记忆星图', onClose: props.close },
        h('header', { className: 'dw-memory-head' }, h('strong', null, '记忆星图'),
          selection && selection.ids.length > 1 ? h('select', { value: selection.id, 'aria-label': '记忆所属世界', onChange: function (e) { setWorld({ ids: selection.ids, id: e.target.value }) } }, selection.ids.map(function (id) { return h('option', { key: id, value: id }, id) })) : null),
        selection && selection.id ? h('iframe', { ref: frame, onLoad: watchFrame, key: selection.id, title: '世界记忆星图', sandbox: 'allow-scripts allow-same-origin', src: worldsPath + '/' + encodeURIComponent(selection.id) + '/memory-starmap/' })
          : h('div', { className: 'dw-memory-status' }, h('p', { role: error ? 'alert' : 'status' }, error || (selection ? '没有已加载的世界' : '正在加载世界…')),
            h('button', { type: 'button', onClick: close }, '返回标准模式')),
        selection && selection.id ? h(MemoryChat, { key: 'chat-' + selection.id, worldId: selection.id }) : null)
    }

    var CottageSettingsWindow = createHandbookSettingsWindow(react)

    function CottageLaunch() {
      var opened = useState(null), open = opened[0], setOpen = opened[1]
      var draftState = useState(''), draft = draftState[0], setDraft = draftState[1]
      var settingsWorldState = useState(''), settingsWorldId = settingsWorldState[0], setSettingsWorldId = settingsWorldState[1]
      var stateTuple = useState({ visible: true, entries: { cottage: true, memory: true }, homeSessionId: null }), launch = stateTuple[0], setLaunch = stateTuple[1]
      var v = useVoicePtt()
      var launchRef = useRef(null)
      // 从控制台「返回小屋」：已挂载时由 returnToCottage 直接调 opener.open()；
      // 若随主面板切换被卸载、回来重新挂载，则看到 cottageReturn.pending 后自动 setOpen('cottage')。
      useEffect(function () {
        function isVisible() {
          var el = launchRef.current
          try { return !!(el && el.isConnected && el.getClientRects().length > 0) } catch (e) { return false }
        }
        function openFromReturn() {
          cottageReturn.pending = false
          if (cottageReturn.timer) { try { clearTimeout(cottageReturn.timer) } catch (e) {} cottageReturn.timer = 0 }
          setOpen('cottage')
        }
        var opener = { open: openFromReturn, isVisible: isVisible }
        cottageReturn.openers.push(opener)
        var retry = 0
        if (cottageReturn.pending) {
          if (isVisible()) openFromReturn()
          else {
            try { retry = setTimeout(function () { if (cottageReturn.pending && isVisible()) openFromReturn() }, 80) } catch (e) {}
          }
        }
        return function () {
          if (retry) { try { clearTimeout(retry) } catch (e) {} }
          var idx = cottageReturn.openers.indexOf(opener)
          if (idx !== -1) cottageReturn.openers.splice(idx, 1)
        }
      }, [])
      useEffect(function () {
        var alive = true, seq = 0
        function check() {
          var id = ++seq
          selectedWorldHeader().then(function (next) {
            if (alive && id === seq) setLaunch(next)
          }, function () {
            if (alive && id === seq) setLaunch({ visible: false, entries: { cottage: true, memory: true }, homeSessionId: null })
          })
        }
        check()
        var unsub = subscribeLaunchChange(check)
        var onFocus = function () { check() }
        if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('focus', onFocus)
        return function () {
          alive = false
          unsub()
          if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('focus', onFocus)
        }
      }, [])
      function close() { setOpen(null) }
      // 整张床 → 小屋专属手账设置 dialog（不跳转到外部扁平世界控制台）。
      function openWorldSettings(worldId) { setSettingsWorldId(worldId || ''); setOpen('settings') }
      var showCottage = launch.visible && launch.entries.cottage !== false
      var showMemory = launch.visible && launch.entries.memory !== false
      var showVoice = !!(voiceCtrl && v.enabled && v.worldRunning)
      if (!showCottage && !showMemory && !showVoice && !open) return null
      function entry(id, label, path) {
        return h('button', { type: 'button', 'aria-haspopup': 'dialog', onClick: function () { setOpen(id) } },
          h('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.35, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false' },
            h('path', { d: path })), label)
      }
      return h('span', { className: 'dw-cottage-launch', ref: launchRef },
        showCottage ? entry('cottage', '小屋', 'M2 7 8 2l6 5M3.5 6v7.5h9V6M6.5 13.5V9.5h3v4') : null,
        showMemory ? entry('memory', '记忆', 'M7 2.5 8.35 6.15 12 7.5 8.35 8.85 7 12.5 5.65 8.85 2 7.5l3.65-1.35L7 2.5ZM12.7 10.5v3.4m-1.7-1.7h3.4') : null,
        voiceCtrl ? h(VoiceMicButton) : null,
        h('style', null, CSS),
        open === 'cottage'
          ? h(CottageWindow, { close: close, draft: draft, setDraft: setDraft, onOpenMemory: function () { setOpen('memory') }, onOpenWorldSettings: openWorldSettings })
          : open === 'memory'
            ? h(MemoryWindow, { close: close, onReturnCottage: function () { setOpen('cottage') } })
            : open === 'settings'
              ? h(CottageSettingsWindow, { worldId: settingsWorldId, close: close, onReturnCottage: function () { setOpen('cottage') } })
              : null)
    }
    return { CottageLaunch: CottageLaunch, VoiceHud: VoiceHud, CSS: CSS }
  }
  async function selectedWorldHeader() {
    var result = await loadWorldSelection()
    var worldId = initialWorld(result)
    if (!worldId) return { visible: false, entries: { cottage: true, memory: true }, homeSessionId: null }
    var response = await fetch(worldsPath + '/' + encodeURIComponent(worldId) + '/console/cottage-view', { cache: 'no-store' })
    if (!response.ok) return { visible: false, entries: { cottage: true, memory: true }, homeSessionId: null }
    var view = await response.json()
    var raw = view && view.headerEntries
    return {
      visible: !!(view && view.running === true),
      homeSessionId: (view && view.homeSessionId) || null,
      entries: {
        cottage: !raw || raw.cottage !== false,
        memory: !raw || raw.memory !== false,
      },
    }
  }

  function applyEcosystemSlots(ctx, react, require) {
    var h = react.createElement
    // 0.9.8 / DSH 0.4.0-rc.1：layout 是 Cordis 服务，用 ctx.inject(['layout']) 拿当前实例；
    // 床 → World 控制台的 selectPanel('world-console') 走它（DOM 侧栏点击是兜底）。
    try {
      if (ctx && typeof ctx.inject === 'function') {
        ctx.inject(['layout'], function (scoped) {
          if (scoped && scoped.layout) lateWorldLayout = scoped.layout
        })
      }
    } catch (e) {}
    var voiceCtrl = createVoicePttController()
    var ui = cottageUI(react, ctx.sessions, ctx, voiceCtrl)
    var CottageLaunch = ui.CottageLaunch
    var VoiceHud = ui.VoiceHud
    // 从控制台回小屋：优先让已挂载的 CottageLaunch 直接 setOpen('cottage')；
    // 若主面板还在 world-console（CottageLaunch 随会话界面被卸掉），就 selectPanel(null) 切回
    // 会话界面并留下 cottageReturn.pending，重新挂载的 CottageLaunch 会自动打开 dialog。
    function returnToCottageNow() {
      cancelSessionReturnRetry()
      cottageReturn.pending = true
      if (cottageReturn.timer) { try { clearTimeout(cottageReturn.timer) } catch (e) {} }
      try {
        cottageReturn.timer = setTimeout(function () {
          cottageReturn.timer = 0
          cottageReturn.pending = false
        }, 8000)
      } catch (e) {}
      var openers = cottageReturn.openers.slice()
      var chosen = null
      for (var oi = 0; oi < openers.length; oi++) {
        var vis = false
        try { vis = !!openers[oi].isVisible() } catch (e) {}
        if (vis) { chosen = openers[oi]; break }
      }
      if (chosen) {
        try { chosen.open(); return true } catch (e) {}
      }
      // 没有可见的会话界面：切回会话主面板（不是留在控制台里）。
      // pending 会在 CottageLaunch 重挂载时自动开屋；若它只是被隐藏、没有重挂载，
      // 下面 waitOpen 等主面板切回来后看到它可见，再调 open()。
      var layouts = []
      try { if (lateWorldLayout) layouts.push(lateWorldLayout) } catch (e) {}
      try { if (ctx && typeof ctx.get === 'function') { var viaGet = ctx.get('layout'); if (viaGet) layouts.push(viaGet) } } catch (e) {}
      try { if (ctx && ctx.layout) layouts.push(ctx.layout) } catch (e) {}
      var switched = false
      for (var li = 0; li < layouts.length; li++) {
        var layout = layouts[li]
        if (!layout || typeof layout.selectPanel !== 'function') continue
        try { layout.selectPanel(null); switched = true; break } catch (e) {}
      }
      function waitOpen(tries) {
        if (!cottageReturn.pending) return
        var ops = cottageReturn.openers.slice()
        for (var oi = 0; oi < ops.length; oi++) {
          var v = false
          try { v = !!ops[oi].isVisible() } catch (e) {}
          if (v) { try { ops[oi].open() } catch (e) {} return }
        }
        if (tries < 50) { try { setTimeout(function () { waitOpen(tries + 1) }, 80) } catch (e) {} }
      }
      if (switched) { try { setTimeout(function () { waitOpen(0) }, 80) } catch (e) {} ; return true }
      // 兜底：layout 不可用时，若还有挂载的 opener 也尝试直接开（至少不留在控制台画面）。
      if (openers.length) { try { openers[0].open(); return true } catch (e) {} }
      return false
    }
    // 从控制台「返回会话」：只切回会话主面板（不重开小屋 dialog、不开记忆星图），
    // 与「返回小屋」不同，这里不留 cottageReturn.pending（否则重挂的 CottageLaunch 会自动开屋）。
    function returnToSessionNow() {
      cancelSessionReturnRetry()
      // 清掉可能残留的「回小屋」交接（pending + 8s 兜底计时器），并让旧的 waitOpen 轮询自行退出。
      cottageReturn.pending = false
      if (cottageReturn.timer) { try { clearTimeout(cottageReturn.timer) } catch (e) {} cottageReturn.timer = 0 }

      function selectConversation() {
        var layouts = []
        try { if (lateWorldLayout) layouts.push(lateWorldLayout) } catch (e) {}
        try { if (ctx && typeof ctx.get === 'function') { var viaGet = ctx.get('layout'); if (viaGet) layouts.push(viaGet) } } catch (e) {}
        try { if (ctx && ctx.layout) layouts.push(ctx.layout) } catch (e) {}
        var called = false
        for (var li = 0; li < layouts.length; li++) {
          var layout = layouts[li]
          if (!layout || typeof layout.selectPanel !== 'function') continue
          try { layout.selectPanel(null); called = true; break } catch (e) {}
        }
        return called
      }

      // 控制台是否仍可见地挂在文档里。是 → selectPanel(null) 还没生效（main 可能在重挂或被切回）。
      function consoleStillVisible() {
        try {
          if (typeof document === 'undefined' || !document.querySelector) return false
          var page = document.querySelector('.dw-page')
          if (!page || !page.isConnected) return false
          if (typeof page.getClientRects === 'function' && page.getClientRects().length === 0) return false
          return true
        } catch (e) { return false }
      }

      function attempt() {
        sessionReturnRetry.tries += 1
        selectConversation()
        try {
          sessionReturnRetry.timer = setTimeout(function () {
            sessionReturnRetry.timer = 0
            if (!consoleStillVisible()) { sessionReturnRetry.tries = 0; return }
            // 最多重试约 1.5 秒（12 次 × 120ms）；仍不生效就停，避免无限打扰 layout。
            if (sessionReturnRetry.tries >= 12) { sessionReturnRetry.tries = 0; return }
            attempt()
          }, 120)
        } catch (e) {}
      }
      attempt()
      return true
    }
    // 控制台也可以不依赖 window.__dshWorldCottage 直接派发事件。
    try {
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('dsh-world:return-cottage', function () { returnToCottageNow() })
        window.addEventListener('dsh-world:return-session', function () { returnToSessionNow() })
      }
    } catch (e) {}
    // 可查询的调试口：window.__dshWorldCottage.worldConsoleStatus() / openWorldConsole() / returnToCottage() / returnToSession()。
    // 只读状态 + 手动重试；切换本身由房间床的 postMessage 或这里手动触发。
    try {
      if (typeof window !== 'undefined') {
        window.__dshWorldCottage = {
          openWorldConsole: function () { return openWorldConsole(ctx) },
          returnToCottage: returnToCottageNow,
          openCottage: returnToCottageNow,
          returnToSession: returnToSessionNow,
          worldConsoleStatus: worldConsoleStatus,
        }
      }
    } catch (e) {}
    ;['conversation.hero.options', 'conversation.session.header.actions'].forEach(function (name) {
      ctx.slots.inject(name, function () {
        return ctx.slots.register({ name: name, id: 'dsh-world-cottage', order: -9 }, function (slotProps) { return h(CottageLaunch, { sessionId: slotProps && slotProps.sessionId }) })
      })
    })
    ctx.slots.inject('shell.overlay', function () {
      return ctx.slots.register({ name: 'shell.overlay', id: 'dsh-world-voice-hud' }, function () {
        return h(react.Fragment || 'span', null, h('style', null, ui.CSS), h(VoiceHud))
      })
    })
    // On first launch the native hero options do not render until a workspace binds a Session.
    // Keep just this empty-screen fallback beside the preset; if the shell changes, leave it alone.
    ctx.slots.inject('shell.overlay', function () {
      return ctx.slots.register({ name: 'shell.overlay', id: 'dsh-world-cottage-unbound' }, function ColdCottage() {
        var anchorState = react.useState(null), anchor = anchorState[0], setAnchor = anchorState[1]
        react.useEffect(function () {
          function locate() {
            setAnchor(document.querySelector('[data-conversation-content]:not([data-conversation-session]) [class$="_heroWorkspaceRow"]'))
          }
          locate()
          var observer = new MutationObserver(locate)
          observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-conversation-session'] })
          return function () { observer.disconnect() }
        }, [])
        return anchor ? require('react-dom').createPortal(h(CottageLaunch), anchor) : null
      })
    })
  }
