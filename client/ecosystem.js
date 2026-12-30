/**
 * dsh-world — 外围渠道与小屋控制台扩展（由 scripts/build-client.mjs 与 packages/core/client/core.js 拼装）。
 */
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
      var confirmUninstallState = useState(false), confirmUninstall = confirmUninstallState[0], setConfirmUninstall = confirmUninstallState[1]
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
        chain.then(function (result) { setBusy(''); if (result && result.message) setMsg(result.message); if (props.onSaved) props.onSaved() }, function (e) { setBusy(''); setMsg('切换失败：' + (e.message || e)); if (props.onSaved) props.onSaved() })
      }
      /**
       * 她用电脑：关闭、后台、前台三选一。后台是默认的那种（只看一个窗口、不动你的鼠标）；前台是把电脑交给她（看整个屏幕、
       * 用真的鼠标键盘），每次开都要确认一次管理员权限，所以不记住。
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
        var canFront = d.foregroundAvailable !== false
        var mode = !d.enabled ? 'off' : f.enabled ? 'front' : 'back'
        function choose(next) {
          if (next === mode) return
          if (next === 'off') return steps('desktop', [{ desktop: false }])
          if (next === 'back') return steps('desktop', mode === 'off' ? [{ desktop: true }] : [{ foreground: false }])
          // Send `{ desktop: true, foreground: true }` atomically so a declined UAC prompt rolls back cleanly.
          steps('front', [mode === 'off' ? { desktop: true, foreground: true } : { foreground: true }])
        }
        var state = busy === 'front' ? '等你在弹出的 Windows 窗口里点「是」，确认管理员权限…' : busy === 'desktop' ? '切换中…'
          : mode === 'off' ? '已关闭'
          : !d.running ? (props.running ? '启动中' : '已开启，世界启动后生效')
          : mode === 'front' ? '前台模式'
          : officialReady ? '官方电脑使用（增强）'
          : officialStarting ? '官方电脑使用启动中'
          : canFront ? '后台模式' : '窗口聚焦模式'
        var options = canFront
          ? [['off', '关闭'], ['back', officialReady || officialStarting ? '官方' : '后台'], ['front', '前台']]
          : [['off', '关闭'], ['back', officialReady || officialStarting ? '官方' : '开启']]
        var about = mode === 'off'
          ? '我用不了你的电脑。' + (officialReady ? '（已检测到 DSH 官方「电脑使用」开启，打开这里即可在我的家会话中启用增强模式。）' : '')
          : mode === 'front'
            ? '前台模式下，我看整个屏幕，用真的鼠标和键盘操作，游戏和管理员程序也能用；你的鼠标会被我挪动，最前面的窗口会变。开前台要在弹出的 Windows 窗口里确认一次管理员权限；关掉、换回后台或重启 DSH 后就失效，下次再确认。我操作时屏幕顶上有提示，连按两下 Esc 或点「停下」就能叫停。'
            : officialReady
              ? '当前由 DSH 官方「电脑使用」接管（增强模式）：保留官方无障碍树与后台操作，由世界控制台统一总开关、限制仅家会话可用，并防止无人回合审批卡死。关闭官方「电脑使用」后会自动回退到内置模式。'
              : officialStarting
                ? 'DSH 官方「电脑使用」正在启动或切换准备中，就绪后自动接管。'
                : !canFront
                  ? '当前使用轻量化内置控制（KDE Wayland 窗口聚焦模式）：截图和操作会将目标窗口提到前台并移动鼠标，请避免同时抢占键鼠。'
                  : '后台模式下，我每次只看一个窗口的截图，点击和输入直接交给那个窗口，不动你的鼠标、不抢你的焦点，你用着电脑我也能用。以管理员权限运行的程序（很多游戏和它们的启动器）后台够不着，要用就切到前台。我操作时屏幕顶上有提示，连按两下 Esc 或点「停下」就能叫停。'
        return h('div', { key: 'desktop', className: 'dw-setting' },
          h('span', null, h('b', null, '我用电脑'), h('span', { className: 'dw-muted' }, ' · ' + state)),
          h('span', { className: 'dw-seg', role: 'group', 'aria-label': '我用电脑的模式' }, options.map(function (option) {
            return h('button', { key: option[0], className: mode === option[0] ? 'on' : '', disabled: !!busy, 'aria-pressed': mode === option[0], onClick: function () { choose(option[0]) } }, option[1])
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
      var confirmUninstallState = useState(false), confirmUninstall = confirmUninstallState[0], setConfirmUninstall = confirmUninstallState[1]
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
      var confirmUninstallState = useState(false), confirmUninstall = confirmUninstallState[0], setConfirmUninstall = confirmUninstallState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var now = props.now || 'sunny'
      function choose(next) {
        if (next === now) return
        setBusy(true); setMsg('')
        post('cottage/weather', { weather: next }).then(function () { props.refresh() }, function (e) { setMsg(String(e.message || e)) }).then(function () { setBusy(false) })
      }
      return h('div', { className: 'dw-setting' },
        h('span', null, h('b', null, '天气'), h('span', { className: 'dw-muted' }, ' · 你来定，我看得到')),
        h('span', { className: 'dw-seg', role: 'group', 'aria-label': '小屋的天气' }, (Array.isArray(props.weathers) && props.weathers.length ? props.weathers : [['sunny', '晴'], ['cloudy', '阴'], ['rain', '雨']]).map(function (option) {
          return h('button', { key: option[0], className: now === option[0] ? 'on' : '', disabled: busy, 'aria-pressed': now === option[0], onClick: function () { choose(option[0]) } }, option[1])
        })),
        h('div', { className: 'dw-muted', style: { flexBasis: '100%' } }, '下雨时菜圃不用浇，晾着的衣服会淋湿，雨停了才开始干。'),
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
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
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
        document.addEventListener('visibilitychange', onVisibility)
        window.addEventListener('pagehide', leave)
        return function () {
          detachFrame()
          leave()
          document.removeEventListener('visibilitychange', onVisibility)
          window.removeEventListener('pagehide', leave)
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
        room.life ? h(Weather, { now: room.life.weather && room.life.weather.kind, weathers: room.weathers, refresh: props.refresh }) : null)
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
          h('div', { className: 'dw-muted' }, '只控制会话顶部『小屋』快捷按钮是否显示，不会停用小屋功能本身。'),
          h(Status, { msg: msg })))
    }
    return {
      tabs: function (coreTabs) {
        var base = Array.isArray(coreTabs) ? coreTabs : []
        var after = {
          overview: [['room', '小屋']],
          // 「相册」不再是内核页签；渠道改挂在记录之后，避免落进「其它」。
          records: [['qq', 'QQ'], ['wechat', '微信'], ['telegram', 'Telegram'], ['phone', '手机端'], ['computer', '我的电脑'], ['inbox', '信箱']],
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
        if (tab === 'phone') return h(Phone, { worldId: snap.worldId })
        if (tab === 'computer') return h('div', { className: 'dw-pane' }, snap.computer ? h(Computer, { computer: snap.computer, zone: snap.timeZone }) : h(Card, { title: '我的浏览器' }, h('div', { className: 'dw-muted' }, '我的浏览器没有开启，请在概览的「接入」中检查配置和开关。')))
        if (tab === 'inbox' && inbox) return h('div', { className: 'dw-pane' }, h(Inbox, { inbox: inbox, onSaved: ctx.refresh }))
        if (tab === 'appearance') return h(Appearance, { entries: snap.headerEntries, refresh: ctx.refresh })
        return null
      },
      test: { Inbox: Inbox, Room: Room, Phone: Phone, Modules: Modules, Computer: Computer, Wechat: Wechat, Qq: Qq, Telegram: Telegram, Balcony: Balcony, Appearance: Appearance },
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
  function cottageUI(react, sessions, hostCtx) {
    var h = react.createElement, useState = react.useState, useRef = react.useRef, useEffect = react.useEffect
    var CSS = [
      '.dw-cottage-launch{display:inline-flex;flex:none;gap:5px;align-items:center;white-space:nowrap}',
      '.dw-cottage-launch>button{display:inline-flex;align-items:center;gap:4px;min-height:28px;padding:0 9px;border:1px solid var(--dsw-alias-border-l2,currentColor);border-radius:999px;background:var(--dsw-alias-border-l1,transparent);color:var(--dsw-alias-label-secondary,inherit);font:inherit;font-size:12px;font-weight:500;line-height:18px;cursor:pointer;transition:background-color .15s ease,color .15s ease}',
      '.dw-cottage-launch>button svg{width:13px;height:13px;flex:none}',
      '@media(hover:hover){.dw-cottage-launch>button:hover{background:var(--dsw-alias-interactive-bg-hover,color-mix(in srgb,currentColor 8%,transparent));color:var(--dsw-alias-label-primary,inherit)}}',
      '.dw-cottage-launch>button:active{background:var(--dsw-alias-interactive-bg-active,color-mix(in srgb,currentColor 12%,transparent))}',
      '.dw-cottage-launch>button:focus-visible{outline:2px solid var(--dsw-static-blue-500,currentColor);outline-offset:2px}',
      '@media(prefers-reduced-motion:reduce){.dw-cottage-launch>button{transition:none}}',
      '.dw-memory[open]{display:grid;grid-template-rows:auto minmax(0,1fr);overflow:hidden}.dw-memory-head{display:flex;align-items:center;gap:8px;padding:8px 12px;background:#171924;border-bottom:1px solid #e7cef63b}',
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
      // ── 2026-12-30 小屋宿主旧 UI 清理（只作用于 .dw-cottage:not(.dw-memory)；记忆星图不动）──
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
      // 粉色手账版 HomeChat 纸面（子 agent chat-pink-paper 草稿，只在 .dw-cottage:not(.dw-memory)）。
      "/* ==========================================================================\n   粉色手账版小屋 · 宿主 HomeChat 纸面草稿（只改外观，不改逻辑）\n   作用域：仅 html .dw-cottage:not(.dw-memory) 内的 .dw-cottage-chat 子树。\n   不触碰 .dw-memory / .dw-memory-chat；不写 html / body 全局。\n   色板：纸白 #fffaf7 · 暖纸 #fff3ee · 线 #ecd7d1 · 玫红 #a93a5b\n         深玫红 #8c304d · 软玫红 #d9a4ad · hover #fbe7e3 · ink #5b3a43\n         ink-soft #7c5a63 · 轻阴影 0 8px 22px rgba(108,50,68,.16), 0 2px 0 rgba(117,58,74,.06)\n   说明：收起/展开共用同一张面板（同宽同中心同纸面）；收起只省掉标题/消息/发送并缩成一行；\n         只换纸面、边线、阴影、字色与聚焦态。状态配色由原逻辑的\n         .is-collapsed / [role=\"status\"] / [role=\"alert\"] / :disabled / label 文案承载。\n   ========================================================================== */\n\n/* --------------------------------------------------------------------------\n   1) 展开面板：暖纸白底 + 细玫红线 + 圆角 16 + 轻纸影\n   -------------------------------------------------------------------------- */\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat {\n  align-self: center !important;\n  width: min(620px, calc(100% - 24px)) !important;\n  max-width: calc(100% - 24px) !important;\n  box-sizing: border-box !important;\n  background: linear-gradient(180deg, #fffaf7 0%, #fff3ee 100%) !important;\n  border: 1px solid #ecd7d1 !important;\n  border-radius: 16px !important;\n  box-shadow: 0 8px 22px rgba(108,50,68,.16), 0 2px 0 rgba(117,58,74,.06) !important;\n  color: #5b3a43 !important;\n  font-family: \"Microsoft YaHei UI\", system-ui, sans-serif !important;\n  color-scheme: light !important;\n  -webkit-backdrop-filter: none !important;\n  backdrop-filter: none !important;\n  transition: background-color .16s ease, border-color .16s ease, box-shadow .16s ease, color .16s ease !important;\n}\n\n/* label：深玫红 600；running 时逻辑追加的「· 正在回复」沿用同一高对比玫红 */\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat > label {\n  margin: 0 !important;\n  padding: 0 !important;\n  color: #8c304d !important;\n  font-family: \"Microsoft YaHei UI\", system-ui, sans-serif !important;\n  font-size: 13px !important;\n  font-weight: 600 !important;\n  line-height: 1.45 !important;\n  letter-spacing: .02em !important;\n}\n\n/* --------------------------------------------------------------------------\n   2) 消息区：纸白/淡玫红气泡、12px 圆角、细线、暖褐字、玫红说话人\n   -------------------------------------------------------------------------- */\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat > .dw-cottage-transcript {\n  color: #5b3a43 !important;\n  scrollbar-color: #d9a4ad transparent !important;\n  scrollbar-width: thin !important;\n}\n\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-transcript > p {\n  width: fit-content !important;\n  max-width: 90% !important;\n  align-self: flex-start !important;\n  padding: 7px 11px !important;\n  color: #5b3a43 !important;\n  background: #fff7f3 !important;\n  border: 1px solid #ecd7d1 !important;\n  border-radius: 12px !important;\n  box-shadow: 0 1px 0 rgba(117,58,74,.04) !important;\n  font-size: 13.5px !important;\n  line-height: 1.6 !important;\n}\n\n/* 我（user）：淡玫红纸，靠右；仍是暖褐 ink 字 */\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-transcript > p.user {\n  align-self: flex-end !important;\n  color: #5b3a43 !important;\n  background: #ffe9ec !important;\n  border-color: #e9c4cc !important;\n}\n\n/* 气泡里的「你： / 她的名字：」：玫红 700 */\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-transcript b {\n  color: #a93a5b !important;\n  font-weight: 700 !important;\n}\n\n/* --------------------------------------------------------------------------\n   3) 空态 / 成功回执 / 错误与发送未确认\n   - .dw-cottage-empty 普通空态：#8a6570\n   - 成功回执（.dw-cottage-empty[role=\"status\"]）：浅玫纸小回执 + ✓，深玫红字\n   - .dw-cottage-alert（含 [role=\"alert\"] 与发送未确认的 [role=\"status\"]）：淡红纸底 + 深玫红字\n   -------------------------------------------------------------------------- */\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-empty {\n  color: #8a6570 !important;\n  font-size: 12.5px !important;\n  line-height: 1.5 !important;\n}\n\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat > .dw-cottage-empty[role=\"status\"] {\n  justify-self: start !important;\n  padding: 4px 9px !important;\n  color: #8c304d !important;\n  background: #fbe7e3 !important;\n  border: 1px solid #ecd7d1 !important;\n  border-radius: 8px !important;\n  box-shadow: 0 1px 0 rgba(117,58,74,.04) !important;\n  font-size: 12px !important;\n  font-weight: 600 !important;\n  line-height: 1.45 !important;\n}\n\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat > .dw-cottage-empty[role=\"status\"]::before {\n  content: \"✓\" !important;\n  display: inline-block !important;\n  margin-right: 4px !important;\n  color: #a93a5b !important;\n  font-weight: 700 !important;\n}\n\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-alert {\n  padding: 6px 9px !important;\n  color: #8c304d !important;\n  background: #fdecea !important;\n  border: 1px solid #e9bcc3 !important;\n  border-radius: 8px !important;\n  box-shadow: none !important;\n  font-size: 12.5px !important;\n  font-weight: 600 !important;\n  line-height: 1.55 !important;\n}\n\n/* --------------------------------------------------------------------------\n   4) 输入区：浅纸底 #fffdfb、深暖褐字、软玫红细边；focus 玫红边\n   -------------------------------------------------------------------------- */\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-compose textarea {\n  background: #fffdfb !important;\n  color: #5b3a43 !important;\n  border: 1px solid #d9a4ad !important;\n  border-radius: 10px !important;\n  padding: 8px 10px !important;\n  font: inherit !important;\n  line-height: 1.5 !important;\n  caret-color: #a93a5b !important;\n  color-scheme: light !important;\n  box-shadow: inset 0 1px 2px rgba(117,58,74,.05) !important;\n  transition: border-color .16s ease, box-shadow .16s ease, background-color .16s ease !important;\n}\n\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-compose textarea::placeholder {\n  color: #8a6a72 !important;\n  opacity: 1 !important;\n  font-weight: 400 !important;\n}\n\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-compose textarea:focus {\n  background: #fffdfb !important;\n  border-color: #a93a5b !important;\n  box-shadow: 0 0 0 2px rgba(169,58,91,.14), inset 0 1px 2px rgba(117,58,74,.04) !important;\n  outline: none !important;\n}\n\n/* --------------------------------------------------------------------------\n   5) 发送按钮：玫红底白字；hover 深玫红；active 轻按；disabled 纸底软玫字\n   -------------------------------------------------------------------------- */\n/* 只在展开时显式用 inline-flex 居中；收起态仍由 base 的 display:none 隐藏 */\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat:not(.is-collapsed) .dw-cottage-compose button {\n  display: inline-flex !important;\n  align-items: center !important;\n  justify-content: center !important;\n}\n\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-compose button {\n  flex: 0 0 auto !important;\n  height: 38px !important;\n  min-height: 38px !important;\n  padding: 0 16px !important;\n  background: #a93a5b !important;\n  color: #ffffff !important;\n  border: 1px solid #a93a5b !important;\n  border-radius: 10px !important;\n  box-shadow: 0 3px 10px rgba(140,48,77,.22) !important;\n  font-family: \"Microsoft YaHei UI\", system-ui, sans-serif !important;\n  font-size: 13px !important;\n  font-weight: 600 !important;\n  line-height: 1.2 !important;\n  letter-spacing: .04em !important;\n  white-space: nowrap !important;\n  cursor: pointer !important;\n  transition: background-color .16s ease, border-color .16s ease, color .16s ease, box-shadow .16s ease, transform .1s ease !important;\n}\n\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-compose button:not(:disabled) {\n  background: #a93a5b !important;\n  color: #ffffff !important;\n  border-color: #a93a5b !important;\n  box-shadow: 0 3px 10px rgba(140,48,77,.22) !important;\n  opacity: 1 !important;\n  cursor: pointer !important;\n}\n\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-compose button:not(:disabled):hover {\n  background: #8c304d !important;\n  color: #ffffff !important;\n  border-color: #8c304d !important;\n  box-shadow: 0 4px 12px rgba(108,50,68,.26) !important;\n}\n\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-compose button:not(:disabled):active {\n  background: #7a2942 !important;\n  color: #ffffff !important;\n  border-color: #7a2942 !important;\n  transform: translateY(1px) !important;\n  box-shadow: inset 0 1px 3px rgba(70,22,38,.28) !important;\n}\n\n/* 未填字 / 未就绪 / 发送中…：低饱和纸底 + 软玫红字，仍可辨（取消 base 的 opacity:.48） */\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-compose button:disabled {\n  background: #f6e9e6 !important;\n  color: #9d6b77 !important;\n  border-color: #ecd7d1 !important;\n  box-shadow: none !important;\n  opacity: 1 !important;\n  transform: none !important;\n  cursor: default !important;\n}\n\n/* --------------------------------------------------------------------------\n   6) 收起态：同一张粉纸面板只露一行输入提示（2026-12-30 同宽同皮）\n   - 与展开态同宽同居中：min(620px, calc(100% - 24px))；同纸底渐变/同 16px 圆角/同边同影同字色\n   - 只缩成一行高度（保留轻量 padding 6px 8px），点开后向上长高，不横向跳宽\n   - 不再有收起态专属 hover 换底色/换边；键盘聚焦时保留玫红柔边\n   - textarea 透明底、ink 字、软暖褐 placeholder，保持 34px 高与 20px 行高\n   -------------------------------------------------------------------------- */\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat.is-collapsed {\n  align-self: center !important;\n  width: min(620px, calc(100% - 24px)) !important;\n  max-width: calc(100% - 24px) !important;\n  box-sizing: border-box !important;\n  padding: 6px 8px !important;\n  background: linear-gradient(180deg, #fffaf7 0%, #fff3ee 100%) !important;\n  border: 1px solid #ecd7d1 !important;\n  border-radius: 16px !important;\n  box-shadow: 0 8px 22px rgba(108,50,68,.16), 0 2px 0 rgba(117,58,74,.06) !important;\n  color: #5b3a43 !important;\n}\n\n\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat.is-collapsed .dw-cottage-compose textarea {\n  height: 34px !important;\n  min-height: 34px !important;\n  line-height: 20px !important;\n  padding: 6px 14px !important;\n  border-radius: 10px !important;\n  background: transparent !important;\n  border-color: transparent !important;\n  box-shadow: none !important;\n  color: #5b3a43 !important;\n  caret-color: #a93a5b !important;\n}\n\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat.is-collapsed .dw-cottage-compose textarea::placeholder {\n  color: #8a6a72 !important;\n  opacity: 1 !important;\n}\n\n/* --------------------------------------------------------------------------\n   7) 键盘 focus-visible：玫红描边（textarea + 发送按钮；收起纸条另有 :focus-within）\n   -------------------------------------------------------------------------- */\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-compose textarea:focus-visible,\nhtml .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-compose button:focus-visible {\n  outline: 2px solid #a93a5b !important;\n  outline-offset: 2px !important;\n}\n\n/* --------------------------------------------------------------------------\n   8) 减少动态：关掉纸面与按钮的过渡\n   -------------------------------------------------------------------------- */\n@media (prefers-reduced-motion: reduce) {\n  html .dw-cottage:not(.dw-memory) .dw-cottage-chat,\n  html .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-compose textarea,\n  html .dw-cottage:not(.dw-memory) .dw-cottage-chat .dw-cottage-compose button {\n    transition: none !important;\n    animation: none !important;\n  }\n}\n",
    ].join('')

    function HomeChat(props) {
      var homeId = props.homeId, bindingRef = useRef(null), sending = useRef(false), transcript = useRef(null)
      var dataState = useState(null), data = dataState[0], setData = dataState[1]
      // 小屋的草稿由 CottageLaunch 持有（收起/展开、书架让位、重渲染都不丢）；单独复用（MemoryChat）未传时用本地 state 兜底。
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

        // 只作用于当前现装房间；全部 !important 压过 room 里的 !important 规则。
        // 当前 room 的 body > header > button（粉色纸白）规则负责几何/底色/字体，这里只补：
        //   - 隐藏三个入口；
        //   - 玫红字 #8c304d（room 原按钮文字是 --ru-ink；返回箭头原为 --ru-rose，这里也统一成 #8c304d）；
        //   - order:4（现装无 order 时按钮在末尾；若以后有 room-ui.css 的 order 4/5，也能落在 #notes 后）；
        //   - 手记展开时让位（visibility 保留占位，不重排）。
        var css = [
          '/* dsh-world host-injected: room-left-cleanup 2026-12-30 */',
          '#fullscreen, #album-handbook, #album-gallery { display: none !important; }',
          'html body > header > #dw-room-back { order: 4 !important; color: #8c304d !important; }',
          'html body > header > #dw-room-back > svg { color: #8c304d !important; }',
          'body:has(#notes[open]) > header > #dw-room-back { visibility: hidden !important; pointer-events: none !important; }',
          '/* 2026-12-30 左栏字色统一（只作用 header / nav / #orbit / #garden-tools / #home；不碰 .bubble / #dsh-hot-label / 天气木牌）。 */',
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
          "/* ============================================================================================\n   dsh-world host-injected: 手账纸签统一（悬停标签 + 3D 场景位置气泡）  2026-12-30  (C-bubbles-frames)\n   目标：让下面五个元素是同一套手账小纸签——\n     悬停/位置提示：#dsh-hot-label（hover-labels.js 注入的悬停纸签；7 个 kind 共用这一个元素）\n     场景位置气泡：#alarm、#lock、#where、#crop-tag（index.html 里的 .bubble，由 main.js 的 createBubbles() 钉在 3D 点上）\n   只改外观：颜色 / 纸底 / 细边 / 圆角 / 纸影 / 字体字号字重 / 内边距 / 小玫红点 / 纸胶带。\n   不改：position / left / top / transform / z-index / opacity / visibility / display 的显隐语义 / JS。\n   规则用 !important 压过两处来源：\n     1) index.html 内联 base 的 .bubble / #crop-tag / #where.recent；\n     2) hover-labels.js 运行时注入的 #dsh-hot-label-style（它晚于宿主样式插入 head）。\n   ⚠ 故意不给 display 加 !important：保留 [hidden]{display:none!important} 与\n     .covered #alarm,.covered #lock,.covered #where.indoors{display:none} 的隐藏逻辑；\n     #dsh-hot-label 的显隐由 .is-on 控制，这里也不碰。\n   ============================================================================================ */\n\n/* 1) 五个纸签共用同一套纸面 / 字体 / 内边距 / 纸影。\n      值取自 hover-labels.js 现有纸签；字色从 #8e3a56 统一到小屋深玫红 #8c304d（两者都写在这一条里，\n      所以 #dsh-hot-label 与气泡的 computed style 完全一致）。 */\nhtml body #dsh-hot-label,\nhtml body #alarm,\nhtml body #lock,\nhtml body #where,\nhtml body #crop-tag {\n  box-sizing: border-box !important;\n  margin: 0 !important;\n  padding: 5px 11px 5px 9px !important;\n  border: 1px solid rgba(177, 98, 120, .52) !important;\n  border-radius: 10px !important;\n  background: linear-gradient(180deg, #fffdf8 0%, #fff5ec 100%) !important;\n  color: #8c304d !important;\n  font-family: \"Kaiti SC\", \"STKaiti\", \"KaiTi\", \"FangSong\", \"Songti SC\", \"SimSun\", serif !important;\n  font-size: 12.5px !important;\n  font-weight: 600 !important;\n  font-style: normal !important;\n  line-height: 1.2 !important;\n  letter-spacing: .04em !important;\n  white-space: nowrap !important;\n  text-align: left !important;\n  text-shadow: 0 1px 0 rgba(255, 255, 255, .7) !important;\n  box-shadow: 0 5px 12px rgba(91, 44, 57, .2), 0 1px 2px rgba(91, 44, 57, .14), inset 0 1px 0 rgba(255, 255, 255, .92) !important;\n}\n\n/* 2) 四个位置气泡排成一行（dot + 文字）；hover-label 已是 inline-flex/gap:6px，不用改。\n      这里不加 !important：display 仍受 [hidden] 与 .covered 的隐藏规则支配。 */\nhtml body #alarm,\nhtml body #lock,\nhtml body #where,\nhtml body #crop-tag {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n}\n\n/* 3) 小玫红点：与 hover-label 的 ::before 完全同款，五个纸签都带。\n      #crop-tag 原来的 ::before 是朝上的菱形小尖角（position:absolute; top:-4px; rotate(45deg)），\n      这里整个换成 flex 里的小圆点；原来的叶子 svg 在下一段隐藏。 */\nhtml body #dsh-hot-label::before,\nhtml body #alarm::before,\nhtml body #lock::before,\nhtml body #where::before,\nhtml body #crop-tag::before {\n  content: \"\" !important;\n  flex: none !important;\n  position: static !important;\n  inset: auto !important;\n  width: 4px !important;\n  height: 4px !important;\n  border: 0 !important;\n  border-radius: 50% !important;\n  background: #c47a8c !important;\n  box-shadow: 0 0 0 1.5px rgba(196, 122, 140, .16) !important;\n  transform: none !important;\n  pointer-events: none !important;\n}\n\n/* #crop-tag 原有的小叶子 svg（15px 绿色）不再显示，避免和统一的玫红点并列成两种图标。 */\nhtml body #crop-tag > svg {\n  display: none !important;\n}\n\n/* 4) 纸胶带：hover-label 的 ::after 已有；四个位置气泡补上同款，顶边居中、微微斜一点。\n      只给四个气泡加，不动 hover-label 的胶带。 */\nhtml body #alarm::after,\nhtml body #lock::after,\nhtml body #where::after,\nhtml body #crop-tag::after {\n  content: \"\" !important;\n  position: absolute !important;\n  left: 50% !important;\n  top: -4px !important;\n  width: 22px !important;\n  height: 6px !important;\n  border: 0 !important;\n  border-radius: 1px !important;\n  background: linear-gradient(90deg, rgba(223, 171, 165, .62), rgba(243, 213, 190, .7)) !important;\n  box-shadow: 0 1px 1px rgba(91, 44, 57, .08) !important;\n  transform: translateX(-50%) rotate(-1.5deg) !important;\n  pointer-events: none !important;\n}",
          '/* 2026-12-30 书架右上角只留「刷新」「关闭」：收掉全屏（不是 header 的 #fullscreen）与顶栏返回手账桌入口；手账内部返回不在此选择器。 */',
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
        // R3 全屏顺序（2026-12-28 热修，重做到 0.9.8）：Electron/Chromium 下若先 dialog.showModal() 再同一帧
        // requestFullscreen()，top-layer dialog 会停在 DOM 里却不绘制，看着像点了没反应。
        // 改为先申请整窗全屏，等 fullscreenchange / 成功后再 showModal；被拒或不支持时直接 showModal。
        function showDialogOnce() {
          if (!alive || shown || !dialog) return
          shown = true
          if (!dialog.open) { try { dialog.showModal() } catch (e) {} }
        }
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
        // 2026-12-30：星图左下角的返回键改为「返回小屋」，点击真正切回小屋 dialog（不是只关星图回标准模式）。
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

    return function CottageLaunch(slotProps) {
      var opened = useState(null), open = opened[0], setOpen = opened[1]
      var draftState = useState(''), draft = draftState[0], setDraft = draftState[1]
      var stateTuple = useState({ visible: true, entries: { cottage: true }, homeSessionId: null }), launch = stateTuple[0], setLaunch = stateTuple[1]
      var sessionId = slotProps && slotProps.sessionId
      var pendingWorldConsole = useRef(false)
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
            if (alive && id === seq) setLaunch({ visible: false, entries: { cottage: true }, homeSessionId: null })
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
      // 整张床 → 世界控制台：先把小屋 dialog 关掉（open=null，CottageWindow 卸载并退出全屏），
      // 等这次提交/关闭落定后再切 main 面板；切换失败由 openWorldConsole 自己安静记录。
      useEffect(function () {
        if (open !== null || !pendingWorldConsole.current) return
        var timer = setTimeout(function () {
          if (!pendingWorldConsole.current) return
          pendingWorldConsole.current = false
          try { requestConsolePresent() } catch (e) {}
          try {
            var result = openWorldConsole(hostCtx)
            if (result && typeof result.catch === 'function') result.catch(function (e) { worldConsoleFail(String(e && e.message || e)) })
          } catch (e) { worldConsoleFail(String(e && e.message || e)) }
        }, 0)
        return function () { clearTimeout(timer) }
      }, [open])
      function close() { setOpen(null) }
      function openWorldSettings() { pendingWorldConsole.current = true; setOpen(null) }
      // 2026-12-30: 顶部「记忆」快捷按钮彻底移除——任何会话、首帧、任意 entries.memory 值都不渲染它。
      // 只保留主会话的「小屋」入口；其它会话不再挂载任何顶部快捷按钮。记忆星图仍由小屋里的镜子打开。
      var showCottage = launch.entries && launch.entries.cottage !== false && launch.homeSessionId != null && launch.homeSessionId === sessionId
      if ((!launch.visible || !showCottage) && !open) return null
      function entry(id, label, path) {
        return h('button', { type: 'button', 'aria-haspopup': 'dialog', onClick: function () { setOpen(id) } },
          h('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.35, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false' },
            h('path', { d: path })), label)
      }
      return h('span', { className: 'dw-cottage-launch', ref: launchRef },
        showCottage ? entry('cottage', '小屋', 'M2 7 8 2l6 5M3.5 6v7.5h9V6M6.5 13.5V9.5h3v4') : null,
        h('style', null, CSS), open === 'cottage' ? h(CottageWindow, { close: close, draft: draft, setDraft: setDraft, onOpenMemory: function () { setOpen('memory') }, onOpenWorldSettings: openWorldSettings }) : open === 'memory' ? h(MemoryWindow, { close: close, onReturnCottage: function () { setOpen('cottage') } }) : null)
    }
  }
  async function selectedWorldHeader() {
    var result = await loadWorldSelection()
    var worldId = initialWorld(result)
    if (!worldId) return { visible: false, entries: { cottage: true }, homeSessionId: null }
    var response = await fetch(worldsPath + '/' + encodeURIComponent(worldId) + '/console/cottage-view', { cache: 'no-store' })
    if (!response.ok) return { visible: false, entries: { cottage: true }, homeSessionId: null }
    var view = await response.json()
    var raw = view && view.headerEntries
    return {
      visible: !!(view && view.running === true),
      homeSessionId: (view && view.homeSessionId) || null,
      entries: {
        cottage: !raw || raw.cottage !== false,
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
    var CottageLaunch = cottageUI(react, ctx.sessions, ctx)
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
