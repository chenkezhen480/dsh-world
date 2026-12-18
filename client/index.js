/**
 * dsh-world — 浏览器半侧：设置里的「世界控制台」。
 * 模块 id 必须等于 bundle 行名 dsh-world；数据来自当前世界的路由。
 * 读取是 GET；会改变东西的（开始、停止、人设、世界提示词、额度、记忆轮数）是带 x-dsh-world 头的 JSON POST。
 */
;(function () {
  var worldsPath = '/dsh-world/worlds'

  function worldConsole(react, worldId) {
    var prefix = worldsPath + '/' + encodeURIComponent(worldId)
    var h = react.createElement
    var useState = react.useState
    var useEffect = react.useEffect
    var useRef = react.useRef

    function settle(r) {
      return r.json().then(function (body) { return { body: body } }, function () { return null }).then(function (parsed) {
        var body = parsed && parsed.body
        if (!r.ok) { var err = new Error((body && body.error) || ('HTTP ' + r.status)); err.status = r.status; if (body && body.code) err.code = body.code; throw err }
        if (!parsed) { var bad = new Error('回复不是 JSON'); bad.notJson = true; throw bad }
        return body
      })
    }
    function getFrom(base, path) { return fetch(base + path, { cache: 'no-store' }).then(settle) }
    function postTo(base, path, body, keepalive) {
      return fetch(base + path, { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json', 'x-dsh-world': '1' }, body: JSON.stringify(body || {}), keepalive: keepalive === true }).then(settle)
    }
    function api(path) { return getFrom(prefix + '/console/', path) }
    function post(path, body) { return postTo(prefix + '/console/', path, body) }
    /** QQ 那几扇门在自己的前缀下（…/qq/*），不和 console 混在一起。 */
    function qqGet(path) { return getFrom(prefix + '/qq/', path) }
    function qqPost(path, body) { return postTo(prefix + '/qq/', path, body) }
    /** 保存没成时的那句话。 */
    function failedTo(setMsg) { return function (e) { setMsg('保存失败：' + (e.message || e)) } }
    /** 设置卡下面那行状态：没成（失败、请填…）标红，其余灰色。 */
    function Status(props) { return props.msg ? h('div', { role: 'status', className: /失败|请填/.test(props.msg) ? 'dw-bad' : 'dw-muted' }, props.msg) : null }
    /** 快照，或 null 表示控制台不在（404、不是 JSON 的页面、没有 life 字段的回复）。 */
    function loadSnapshot() {
      return api('snapshot').then(function (s) {
        return s && typeof s === 'object' && typeof s.life === 'object' ? s : null
      }, function (e) { if (e && (e.status === 404 || e.notJson)) return null; throw e })
    }
    function clock(iso, zone) {
      try { return new Date(iso).toLocaleTimeString('zh-CN', { timeZone: zone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }) } catch (e) { return String(iso) }
    }
    function local(iso, zone) {
      if (!iso) return '—'
      try { return new Date(iso).toLocaleString('zh-CN', { timeZone: zone, hourCycle: 'h23', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) } catch (e) { return iso }
    }
    function remaining(iso) {
      var ms = Date.parse(iso) - Date.now()
      if (!(ms > 0)) return '马上'
      var m = Math.round(ms / 60000), d = Math.floor(m / 1440), hr = Math.floor(m % 1440 / 60), mi = m % 60
      return (d ? d + ' 天 ' : '') + (hr ? hr + ' 小时 ' : '') + mi + ' 分'
    }
    function list(value) { return Array.isArray(value) ? value : [] }
    var sourceLabel = { first: '新家', return: '回来', plan: '闹钟', fallback: '早上兜底', review: '回顾', silence: '屋里静了' }
    var statusLabel = { running: '正在做事', idle: '空闲', cold: '休息中' }

    var LAYERS = [
      { key: '名字', hint: '我叫什么。家的标题和记忆里我的署名都用它。', rows: 1 },
      { key: '我是谁', hint: '用一句话写我是什么样的存在。', rows: 2 },
      { key: '性格', hint: '我的脾气、偏好和小习惯。', rows: 4 },
      { key: '说话方式', hint: '口吻、句子长短、会不会用表情。', rows: 3 },
      { key: '愿景', hint: '你希望我成为什么样子。', rows: 4 },
      { key: '补充', hint: '其他想让我知道的底线、默契和约定。', rows: 3 },
    ]
    /** 和宿主半侧 renderPersona 一样拼：她读到的就是这段。 */
    function renderPersona(p) {
      var opening = (p['名字'] ? '我是' + p['名字'] + '。' : '') + (p['我是谁'] || '')
      var parts = [opening]
      ;['性格', '说话方式', '愿景'].forEach(function (k) { if (p[k]) parts.push('# ' + k + '\n' + p[k]) })
      if (p['补充']) parts.push(/^#\s/.test(p['补充']) ? p['补充'] : '# 补充\n' + p['补充'])
      return parts.filter(Boolean).join('\n\n')
    }

    var CSS = [
      '.dw{--ink:var(--dsw-alias-label-primary,#2a2620);--soft:var(--dsw-alias-label-tertiary,#8b8475);--gold:#c49a52;',
      '--line:color-mix(in srgb,currentColor 13%,transparent);--paper:color-mix(in srgb,currentColor 3.5%,transparent);',
      '--glow:color-mix(in srgb,var(--gold) 22%,transparent);--warn:#c4553a;--serif:"Noto Serif SC","Source Han Serif SC","Songti SC","STSong","SimSun",serif;',
      'max-width:780px;display:flex;flex-direction:column;gap:18px;font-size:13px;line-height:1.65;color:var(--ink)}',
      '.dw *{box-sizing:border-box}',
      '.dw-head{position:relative;display:flex;flex-wrap:wrap;align-items:flex-end;gap:14px 16px;padding:18px 20px 16px;border:1px solid var(--line);border-radius:14px;',
      'background:radial-gradient(120% 140% at 100% 0%,var(--glow),transparent 55%),var(--paper);overflow:hidden}',
      '.dw-head:after{content:"";position:absolute;left:20px;right:20px;bottom:0;height:1px;background:linear-gradient(90deg,transparent,var(--gold),transparent);opacity:.55}',
      '.dw-title{flex:1 1 200px;min-width:0}.dw-title small{display:block;letter-spacing:.24em;font-size:10px;text-transform:uppercase;color:var(--soft)}',
      '.dw-title h2{margin:2px 0 0;font:600 24px/1.25 var(--serif);letter-spacing:.04em}',
      '.dw-state{display:inline-flex;align-items:center;gap:7px;font-size:12px;color:var(--soft);margin-top:6px}',
      '.dw-dot{width:8px;height:8px;border-radius:50%;background:var(--soft);opacity:.6}',
      '.dw-on .dw-dot{background:var(--gold);opacity:1;box-shadow:0 0 0 0 var(--glow);animation:dw-breathe 2.6s ease-in-out infinite}',
      '@keyframes dw-breathe{0%,100%{box-shadow:0 0 0 0 var(--glow)}50%{box-shadow:0 0 0 7px transparent}}',
      '.dw-power{font:600 13px/1.2 var(--serif);letter-spacing:.2em;white-space:nowrap;padding:8px 20px 8px 22px;border-radius:999px;cursor:pointer;transition:transform .15s,box-shadow .2s,background .2s;',
      'border:1px solid var(--gold);background:var(--gold);color:#fffaf0;box-shadow:0 6px 18px -8px var(--gold)}',
      '.dw-power:hover{transform:translateY(-1px);box-shadow:0 10px 22px -8px var(--gold)}',
      '.dw-power.stop{background:transparent;color:var(--ink);border-color:var(--line);box-shadow:none}.dw-power.stop:hover{border-color:var(--warn);color:var(--warn)}',
      '.dw-power:disabled{opacity:.5;cursor:default;transform:none}',
      '.dw-turns{margin-top:10px;font-size:12px;font-variant-numeric:tabular-nums}.dw-turns-head{font-size:11px;letter-spacing:.04em;margin-bottom:2px}',
      '.dw-turn{padding:6px 0;border-top:1px solid var(--line)}.dw-turn-top{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:baseline}.dw-turn-top b{font-weight:600}',
      '.dw-turn-what{margin-top:2px;overflow-wrap:anywhere}.dw-turn-tools{font-size:11px;overflow-wrap:anywhere}.dw-turns .dw-miss{color:var(--warn)}',
      '.dw-acts{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-left:auto}',
      '.dw-ghost{font:500 12px/1.2 var(--serif);letter-spacing:.14em;white-space:nowrap;padding:8px 16px;border-radius:999px;cursor:pointer;border:1px solid var(--line);background:transparent;color:var(--soft);transition:border-color .2s,color .2s}',
      '.dw-ghost:hover,.dw-ghost.on{border-color:var(--gold);color:var(--ink)}',
      '.dw select.dw-world-select{appearance:base-select;min-width:104px;max-width:188px;font:500 12px/1.2 var(--serif);letter-spacing:.08em;padding:8px 14px;border-radius:999px;cursor:pointer;border:1px solid var(--line);background:color-mix(in srgb,currentColor 4%,transparent);color:var(--ink);transition:border-color .2s,background .2s,box-shadow .2s}',
      '.dw select.dw-world-select:hover,.dw select.dw-world-select:open{border-color:var(--gold);background:color-mix(in srgb,var(--gold) 10%,transparent)}',
      '.dw select.dw-world-select:focus-visible{outline:none;border-color:var(--gold);box-shadow:0 0 0 3px var(--glow)}',
      '.dw select.dw-world-select::picker-icon{color:var(--soft);transition:transform .2s,color .2s}',
      '.dw select.dw-world-select:open::picker-icon{color:var(--gold);transform:rotate(180deg)}',
      '.dw select.dw-world-select::picker(select){appearance:base-select;margin-top:6px;padding:4px;border-radius:12px;border:1px solid var(--line);background:var(--dsw-alias-background-primary,Canvas);color:var(--ink);box-shadow:0 14px 30px -12px color-mix(in srgb,#000 35%,transparent)}',
      '.dw select.dw-world-select option{padding:7px 12px;border-radius:8px;font:500 12px/1.4 var(--serif);letter-spacing:.05em;color:var(--ink);background:var(--dsw-alias-background-primary,Canvas);cursor:pointer}',
      '.dw select.dw-world-select option:hover,.dw select.dw-world-select option:focus-visible{background:var(--glow)}',
      '.dw select.dw-world-select option:checked{font-weight:600}',
      '.dw select.dw-world-select option::checkmark{color:var(--gold);font-size:11px}',
      '.dw-seg{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden}.dw-seg button{font:inherit;border:0;border-left:1px solid var(--line);background:transparent;color:inherit;padding:6px 14px;cursor:pointer;transition:background .2s}',
      '.dw-seg button:first-child{border-left:0}.dw-seg button:hover{background:var(--glow)}.dw-seg button.on{background:var(--gold);color:#fffaf0}.dw-seg button:disabled{opacity:.45;cursor:default}',
      '.dw-newworld{flex-basis:100%;display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:2px;padding-top:14px;border-top:1px dashed var(--line);animation:dw-rise .3s both}',
      '.dw-newworld input[type=text]{flex:1 1 160px;max-width:230px;min-width:0}.dw-newworld .dw-hint{flex-basis:100%;font-size:12px;color:var(--soft)}.dw-newworld .dw-btn{padding-top:9px;padding-bottom:9px}',
      '.dw-tabs{display:flex;flex-wrap:wrap;gap:4px;border-bottom:1px solid var(--line);padding:0 6px}',
      '.dw-tab{position:relative;font:500 13px var(--serif);letter-spacing:.12em;padding:8px 14px 10px;background:none;border:0;color:var(--soft);cursor:pointer}',
      '.dw-tab:after{content:"";position:absolute;left:50%;right:50%;bottom:-1px;height:2px;background:var(--gold);transition:left .25s,right .25s}',
      '.dw-tab.on{color:var(--ink)}.dw-tab.on:after{left:12px;right:12px}',
      '.dw-pane{display:flex;flex-direction:column;gap:14px}',
      '.dw-room{width:100%;aspect-ratio:3/2;border:1px solid var(--line);border-radius:10px;background:#F7EEE2}',
      '.dw-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px}',
      '.dw-card{min-width:0;border:1px solid var(--line);border-radius:12px;padding:14px 16px;background:var(--paper);animation:dw-rise .45s both}',
      '@keyframes dw-rise{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}',
      '.dw-card h4{margin:0 0 10px;font:600 13px var(--serif);letter-spacing:.14em;display:flex;align-items:center;gap:8px}',
      '.dw-card h4:before{content:"";width:14px;height:1px;background:var(--gold)}',
      '.dw-kv{display:grid;grid-template-columns:auto 1fr;gap:4px 14px}.dw-kv dt{color:var(--soft);white-space:nowrap}.dw-kv dd{margin:0;min-width:0;overflow-wrap:anywhere}',
      '.dw-big{font:600 20px/1.2 var(--serif)}.dw-muted{color:var(--soft)}.dw-bad{color:var(--warn)}.dw-ok{color:var(--gold)}',
      '.dw-quote{border-left:2px solid var(--gold);padding:2px 0 2px 10px;margin:8px 0 0;font-family:var(--serif)}',
      '.dw-meter{height:4px;border-radius:4px;background:var(--line);overflow:hidden;margin:8px 0 4px}.dw-meter i{display:block;height:100%;background:linear-gradient(90deg,var(--gold),color-mix(in srgb,var(--gold) 55%,#fff))}',
      '.dw-trail{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:4px}.dw-trail span{display:inline-flex;align-items:center;gap:6px}.dw-trail span:before{content:"";width:5px;height:5px;border-radius:50%;background:var(--gold)}',
      '.dw-welcome{text-align:center;padding:30px 20px}.dw-welcome h3{font:600 20px var(--serif);margin:0 0 8px;letter-spacing:.06em}',
      '.dw-steps{display:inline-flex;flex-direction:column;gap:6px;text-align:left;margin-top:12px;counter-reset:s}',
      '.dw-steps li{list-style:none;counter-increment:s;display:flex;gap:10px}.dw-steps li:before{content:counter(s);font:600 12px var(--serif);color:var(--gold);border:1px solid var(--gold);border-radius:50%;width:20px;height:20px;display:inline-grid;place-items:center;flex:none}',
      '.dw-layer{display:grid;grid-template-columns:96px 1fr;gap:4px 16px;padding:14px 0;border-bottom:1px dashed var(--line)}',
      '.dw-layer:last-child{border-bottom:0}.dw-layer label{font:600 14px var(--serif);letter-spacing:.1em;padding-top:6px}',
      '.dw-layer small{grid-column:2;color:var(--soft);font-size:11.5px}',
      '.dw textarea,.dw input[type=text]{width:100%;font:inherit;color:inherit;background:color-mix(in srgb,currentColor 2%,transparent);border:1px solid var(--line);border-radius:8px;padding:8px 10px;resize:vertical;transition:border-color .2s,box-shadow .2s}',
      '.dw textarea:focus,.dw input[type=text]:focus{outline:none;border-color:var(--gold);box-shadow:0 0 0 3px var(--glow)}',
      '.dw input.dw-name{font:600 18px var(--serif);letter-spacing:.06em}',
      '.dw-code{font-family:ui-monospace,"Cascadia Mono",Consolas,monospace;font-size:12px;line-height:1.6;min-height:340px}',
      '.dw-bar{position:sticky;bottom:0;display:flex;align-items:center;gap:10px;padding:10px 0 2px;background:linear-gradient(transparent,var(--dsw-alias-background-primary,transparent) 40%)}',
      '.dw-btn{flex-shrink:0;white-space:nowrap;font:inherit;cursor:pointer;border:1px solid var(--line);background:transparent;color:inherit;border-radius:8px;padding:6px 14px;transition:border-color .2s,background .2s}',
      '.dw-btn:hover{border-color:var(--gold)}.dw-btn.primary{background:var(--gold);border-color:var(--gold);color:#fffaf0}.dw-btn:disabled{opacity:.45;cursor:default}',
      '.dw-preview{white-space:pre-wrap;font-family:var(--serif);font-size:12.5px;margin:0;max-height:260px;overflow:auto}',
      '.dw-chip{display:inline-block;font-size:11px;padding:1px 8px;border-radius:999px;border:1px solid var(--line);color:var(--soft)}',
      '.dw table{width:100%;border-collapse:collapse}.dw td{padding:3px 6px;vertical-align:top;border-bottom:1px solid color-mix(in srgb,currentColor 6%,transparent)}',
      '.dw-activity{table-layout:fixed}.dw-activity td{overflow:hidden;overflow-wrap:anywhere}.dw-activity td:first-child{white-space:nowrap}',
      '.dw-clamp{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;font-family:ui-monospace,"Cascadia Mono",Consolas,monospace;font-size:12px}',
      '.dw-hit{padding:10px 0;border-top:1px solid var(--line);min-width:0}.dw-hit .dw-diary{max-height:320px;overflow:auto}',
      '.dw-setting{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;align-items:center}.dw-setting input[type=text]{flex:1 1 120px;max-width:200px;min-width:0}',
      '.dw-setting select{flex:1 1 140px;max-width:100%;min-width:0}',
      '.dw-block-limits{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,120px),1fr));gap:8px;margin-top:10px}.dw-block-limits label{display:grid;gap:4px;min-width:0}.dw-block-limits input{box-sizing:border-box;width:100%;min-width:0}',
      '.dw pre.dw-diary{white-space:pre-wrap;margin:10px 0 0;font-family:var(--serif)}',
      '.dw select{font:inherit;color:inherit;background:transparent;border:1px solid var(--line);border-radius:6px;padding:2px 6px}',
      '@media (prefers-reduced-motion:reduce){.dw *{animation:none!important;transition:none!important}}',
    ].join('')
    function ensureStyle() {
      if (document.getElementById('dsh-world-console-style')) return
      var tag = document.createElement('style'); tag.id = 'dsh-world-console-style'; tag.textContent = CSS; document.head.appendChild(tag)
    }

    function Card(props) {
      return h('section', { className: 'dw-card', style: { animationDelay: (props.delay || 0) + 'ms' } }, props.title ? h('h4', null, props.title) : null, props.children)
    }
    function KV(rows) {
      return h('dl', { className: 'dw-kv' }, rows.filter(Boolean).map(function (row, i) { return [h('dt', { key: 'k' + i }, row[0]), h('dd', { key: 'v' + i }, row[1])] }))
    }

    /** 活动记录一页固定 10 条，只影响控制台显示，接口仍给整天的记录。 */
    var ACTIVITY_PAGE = 10
    function Activity(props) {
      var days = props.days, zone = props.zone
      var dayState = useState(days[0] || ''), day = dayState[0], setDay = dayState[1]
      var outsideState = useState(false), outside = outsideState[0], setOutside = outsideState[1]
      var rowsState = useState([]), rows = rowsState[0], setRows = rowsState[1]
      var pageState = useState(0), page = pageState[0], setPage = pageState[1]
      var errState = useState(null), err = errState[0], setErr = errState[1]
      useEffect(function () {
        if (!day) return
        var alive = true
        api('activity?day=' + encodeURIComponent(day) + (outside ? '&outside=1' : '')).then(
          function (r) {
            if (!alive) return
            setRows(r); setErr(null)
            // 刷新后数据可能变少：页码不动，只把它收回最后一页。
            setPage(function (current) { return Math.min(current, Math.max(0, Math.ceil(r.length / ACTIVITY_PAGE) - 1)) })
          },
          function (e) { if (alive) { setRows([]); setErr(String(e.message || e)); setPage(0) } })
        return function () { alive = false }
      }, [day, outside, props.tick])
      var pages = Math.max(1, Math.ceil(rows.length / ACTIVITY_PAGE))
      var at = Math.min(page, pages - 1)
      var shown = rows.slice(at * ACTIVITY_PAGE, (at + 1) * ACTIVITY_PAGE)
      function chooseDay(value) { setDay(value); setPage(0) }
      function chooseOutside(checked) { setOutside(checked); setPage(0) }
      return h(Card, { title: '活动记录' },
        days.length === 0 ? h('div', { className: 'dw-muted' }, '还没有活动记录') : h('div', null,
          h('select', { value: day, onChange: function (e) { chooseDay(e.target.value) } }, days.map(function (d) { return h('option', { key: d, value: d }, d) })),
          ' ', h('label', { className: 'dw-muted' }, h('input', { type: 'checkbox', checked: outside, onChange: function (e) { chooseOutside(e.target.checked) } }), ' 只看房间外'),
          err ? h('div', { className: 'dw-bad' }, '读取失败：' + err) : null,
          h('table', { className: 'dw-activity' },
            h('colgroup', null, h('col', { style: { width: 48 } }), h('col', { style: { width: '22%' } }), h('col'), h('col', { style: { width: 40 } }), h('col', { style: { width: 64 } })),
            h('tbody', null, shown.map(function (r) {
            return h('tr', { key: r.callId + r.time }, h('td', { className: 'dw-muted' }, clock(r.time, zone)), h('td', null, r.tool), h('td', { title: r.summary }, h('div', { className: 'dw-clamp' }, r.summary)), h('td', { className: 'dw-bad' }, r.status === 'error' ? '失败' : ''), h('td', { className: r.outside ? 'dw-bad' : 'dw-muted' }, (r.gapBefore ? '（此前有缺口）' : '') + (r.outside ? '房间外' : '')))
          }))),
          h('div', { className: 'dw-setting' },
            h('button', { className: 'dw-btn', disabled: at === 0, onClick: function () { setPage(at - 1) } }, '上一页'),
            h('span', { className: 'dw-muted' }, '共 ' + rows.length + ' 条 · 第 ' + (at + 1) + ' / ' + pages + ' 页'),
            h('button', { className: 'dw-btn', disabled: at >= pages - 1, onClick: function () { setPage(at + 1) } }, '下一页'))))
    }
    function Diary(props) {
      var pageState = useState(null), page = pageState[0], setPage = pageState[1]
      var cursorState = useState([null]), cursors = cursorState[0], setCursors = cursorState[1]
      var openState = useState(null), open = openState[0], setOpen = openState[1]
      var textState = useState(''), text = textState[0], setText = textState[1]
      var errState = useState(null), err = errState[0], setErr = errState[1]
      var wanted = useRef(0)
      var before = cursors[cursors.length - 1]
      var current = page && page.before === before ? page : null
      var dates = current && current.result ? current.result.dates : []
      var next = current && current.result && current.result.nextCursor
      useEffect(function () {
        var alive = true
        api('diary-dates' + (before ? '?before=' + encodeURIComponent(before) : '')).then(
          function (result) { if (alive) setPage({ before: before, result: result }) },
          function (e) { if (alive) setPage({ before: before, error: String(e.message || e) }) })
        return function () { alive = false }
      }, [before, props.tick])
      function changePage(nextCursors) {
        setCursors(nextCursors); wanted.current++; setOpen(null); setErr(null)
      }
      function show(date) {
        var request = ++wanted.current
        setOpen(date); setText(''); setErr(null)
        api('diary?date=' + encodeURIComponent(date)).then(
          function (b) { if (wanted.current === request) setText(String(b.text || '')) },
          function (e) { if (wanted.current === request) setErr(String(e.message || e)) })
      }
      return h(Card, { title: '日记' },
        !current ? h('div', { className: 'dw-muted', role: 'status' }, '读取中…')
          : current.error ? h('div', { className: 'dw-bad', role: 'alert' }, '读取失败：' + current.error)
          : dates.length ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } }, dates.map(function (date) {
            return h('button', { key: date, className: 'dw-btn' + (open === date ? ' primary' : ''), onClick: function () { show(date) } }, date)
          })) : h('div', { className: 'dw-muted' }, before ? '这一页没有日记' : '还没有日记'),
        cursors.length > 1 || next ? h('div', { className: 'dw-setting' },
          h('button', { className: 'dw-btn', disabled: cursors.length === 1, onClick: function () { changePage(cursors.slice(0, -1)) } }, '上一页'),
          h('span', { className: 'dw-muted' }, '第 ' + cursors.length + ' 页'),
          h('button', { className: 'dw-btn', disabled: !next, onClick: function () { changePage(cursors.concat(next)) } }, '下一页')) : null,
        err ? h('div', { className: 'dw-bad', role: 'alert' }, '读取失败：' + err) : null,
        open && !err ? h('pre', { className: 'dw-diary' }, text) : null)
    }

    function PhotoAlbum(props) {
      var pageState = useState({ photos: [], total: 0, hasMore: false }), page = pageState[0], setPage = pageState[1]
      var offsetState = useState(0), offset = offsetState[0], setOffset = offsetState[1]
      var openState = useState(null), open = openState[0], setOpen = openState[1]
      var errorState = useState(''), error = errorState[0], setError = errorState[1]
      useEffect(function () {
        var alive = true
        api('photos?limit=12&offset=' + offset).then(function (value) { if (alive) { setPage(value); setError('') } }, function (e) { if (alive) setError(String(e.message || e)) })
        return function () { alive = false }
      }, [offset, props.tick])
      return h('div', { className: 'dw-pane' },
        h(Card, { title: '我收藏的照片' },
          h('div', { className: 'dw-muted' }, '我用 keep_photo 收藏照片。列表只读取说明，点开才加载图片。'),
          error ? h('div', { className: 'dw-bad', role: 'alert' }, error) : null,
          page.photos.length ? page.photos.map(function (photo) {
            return h('div', { className: 'dw-setting', key: photo.id },
              h('span', { style: { flex: '1 1 180px', overflowWrap: 'anywhere' } }, photo.description || '未写说明', ' · ', photo.width + '×' + photo.height, ' · ', local(photo.savedAt, props.zone), photo.tags.length ? ' · ' + photo.tags.join('、') : ''),
              h('button', { className: 'dw-btn', onClick: function () { setOpen(open === photo.id ? null : photo.id) } }, open === photo.id ? '收起照片' : '查看照片'),
              open === photo.id ? h('img', { src: prefix + '/console/photo?id=' + encodeURIComponent(photo.id), alt: photo.description || '收藏的照片', style: { display: 'block', width: '100%', maxHeight: 480, objectFit: 'contain' }, onError: function () { setError('照片读取失败，请刷新后重试。') } }) : null)
          }) : h('div', { className: 'dw-muted' }, '我还没有收藏照片。'),
          h('div', { className: 'dw-setting' },
            h('button', { className: 'dw-btn', disabled: offset === 0, onClick: function () { setOffset(Math.max(0, offset - 12)); setOpen(null) } }, '上一页'),
            h('span', { className: 'dw-muted' }, '共 ' + page.total + ' 张 · 第 ' + (Math.floor(offset / 12) + 1) + ' 页'),
            h('button', { className: 'dw-btn', disabled: !page.hasMore, onClick: function () { setOffset(offset + 12); setOpen(null) } }, '下一页'))))
    }
    /** 分层人设：每层一张卡，右边是她实际读到的样子。 */
    function PersonaEditor(props) {
      var state = useState(null), persona = state[0], setPersona = state[1]
      var savedState = useState(null), saved = savedState[0], setSaved = savedState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      useEffect(function () {
        api('prompts').then(function (b) { setPersona(b.persona); setSaved(b.persona) }, function (e) { setMsg('读取失败：' + (e.message || e)) })
      }, [])
      if (!persona) return h('div', { className: 'dw-muted' }, msg || '读取中…')
      var dirty = JSON.stringify(persona) !== JSON.stringify(saved)
      function set(key, value) { var next = Object.assign({}, persona); next[key] = value; setPersona(next); setMsg('') }
      function save() {
        setBusy(true)
        post('persona', persona).then(function () { setSaved(persona); setMsg('已保存。想让家会话下轮生效，可点击「仅应用已保存设置」。'); if (props.onSaved) props.onSaved() },
          failedTo(setMsg)).then(function () { setBusy(false) })
      }
      var preview = renderPersona(persona)
      return h('div', { className: 'dw-pane' },
        h(Card, { title: '我是谁' }, h('div', { className: 'dw-muted' }, '这里写的会取代 DSH 自带的默认身份（“You are an AI agent powered by DeepSeek Harness.”）。如果你已经在 DSH 里设过系统人设，这里写的会排在它后面。'), LAYERS.map(function (layer) {
          var common = { id: 'dw-' + layer.key, value: persona[layer.key] || '', onChange: function (e) { set(layer.key, e.target.value) } }
          return h('div', { className: 'dw-layer', key: layer.key },
            h('label', { htmlFor: common.id }, layer.key),
            layer.rows === 1 ? h('input', Object.assign({ type: 'text', className: 'dw-name', placeholder: '比如：鲸鲸' }, common)) : h('textarea', Object.assign({ rows: layer.rows }, common)),
            h('small', null, layer.hint))
        })),
        h(Card, { title: '我读到的样子', delay: 80 }, preview ? h('pre', { className: 'dw-preview' }, preview) : h('div', { className: 'dw-muted' }, '还什么都没写。我现在沿用 DSH 自带的默认身份和你在 DSH 里设的系统人设。')),
        h('div', { className: 'dw-bar' },
          h('button', { className: 'dw-btn primary', disabled: !dirty || busy, onClick: save }, busy ? '保存中…' : '保存人设'),
          h('span', { className: msg.indexOf('失败') >= 0 ? 'dw-bad' : 'dw-muted' }, msg || (dirty ? '有改动还没保存' : ''))))
    }
    function usePromptLimit(value, field, route, label, onSaved) {
      var state = useState({ draft: null, busy: false, message: '' }), limit = state[0], setLimit = state[1]
      var id = 'dw-' + route + '-' + worldId
      function save(event) {
        event.preventDefault()
        if (limit.busy || limit.draft === null) return
        var maxChars = Number(limit.draft.trim())
        if (!Number.isSafeInteger(maxChars) || maxChars < 1) { setLimit({ draft: limit.draft, busy: false, message: '请填正整数。' }); return }
        setLimit({ draft: limit.draft, busy: true, message: '' })
        post(route, { [field]: maxChars }).then(function (result) {
          onSaved(field, result[field])
          setLimit({ draft: null, busy: false, message: '已保存。家会话可点「仅应用已保存设置」。' })
        }, failedTo(function (message) { setLimit({ draft: limit.draft, busy: false, message: message }) }))
      }
      return [
        h('form', { key: field, className: 'dw-setting', onSubmit: save },
          h('label', { htmlFor: id }, label),
          h('input', { id: id, type: 'text', inputMode: 'numeric', 'aria-label': label, value: limit.draft === null ? String(value) : limit.draft, disabled: limit.busy, onChange: function (e) { setLimit({ draft: e.target.value, busy: false, message: '' }) } }),
          h('button', { type: 'submit', className: 'dw-btn', disabled: limit.busy || limit.draft === null }, '保存上限')),
        h(Status, { key: field + '-status', msg: limit.message })
      ]
    }

    /** 世界提示词模板：自己的一份，或插件自带的。升级不会改你自己的一份。 */
    function PromptEditor() {
      var state = useState(null), prompt = state[0], setPrompt = state[1]
      var textState = useState(''), text = textState[0], setText = textState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      function load() { api('prompts').then(function (b) { setPrompt(Object.assign({}, b.worldPrompt, { selfMaxChars: b.selfMaxChars, wikiCatalogMaxChars: b.wikiCatalogMaxChars })); setText(b.worldPrompt.text) }, function (e) { setMsg('读取失败：' + (e.message || e)) }) }
      function savedLimit(field, value) {
        setPrompt(function (current) { return Object.assign({}, current, { [field]: value }) })
      }
      var selfLimit = usePromptLimit(prompt && prompt.selfMaxChars, 'selfMaxChars', 'self-limit', '「我」注入上限（字）', savedLimit)
      var wikiLimit = usePromptLimit(prompt && prompt.wikiCatalogMaxChars, 'wikiCatalogMaxChars', 'wiki-catalog-limit', '「认识目录」注入上限（字）', savedLimit)
      useEffect(load, [])
      if (!prompt) return h('div', { className: 'dw-muted' }, msg || '读取中…')
      function save(value, done) {
        post('world-prompt', { text: value }).then(function () { setMsg(done); load() }, failedTo(setMsg))
      }
      return h('div', { className: 'dw-pane' },
        h(Card, { title: '世界提示词' },
          selfLimit, wikiLimit,
          h('div', { style: { marginBottom: 8 } }, h('span', { className: 'dw-chip' }, prompt.custom ? '你自己的一份' : '插件自带'), ' ',
            h('span', { className: 'dw-muted' }, '可用 {{name}} {{partner}} {{homeTitle}} {{roomDir}} {{diaryDir}} {{wikiDir}} {{selfFile}} {{selfMaxChars}} 和 {{#home}}…{{/home}} 等，见 README')),
          h('textarea', { className: 'dw-code', value: text, onChange: function (e) { setText(e.target.value); setMsg('') } })),
        h('div', { className: 'dw-bar' },
          h('button', { className: 'dw-btn primary', disabled: text === prompt.text, onClick: function () { save(text, '已保存。想让家会话下轮生效，可点击「仅应用已保存设置」。') } }, '保存'),
          prompt.custom ? h('button', { className: 'dw-btn', onClick: function () { if (window.confirm('删掉你自己的这份，换回插件自带的模板？')) save('', '已换回插件自带的模板。') } }, '恢复默认') : null,
          h('span', { className: msg.indexOf('失败') >= 0 ? 'dw-bad' : 'dw-muted' }, msg)))
    }

    function HomeApply(props) {
      var snap = props.snap, state = snap.homeApply || {}
      var engine = { world: 'dsh-world', host: '由预设或宿主提供', unavailable: '未加载' }[snap.homeCompaction]
      var sendingState = useState(false), sending = sendingState[0], setSending = sendingState[1]
      var errorState = useState(''), error = errorState[0], setError = errorState[1]
      var waiting = state.status === 'waiting', compacting = state.status === 'compacting'
      var disabled = sending || waiting || compacting || !snap.running || !snap.life || !snap.homeApply
      function request(path) {
        setSending(true); setError('')
        post(path).then(function () { props.refresh() }, function (e) { setError(String(e.message || e)) }).then(function () { setSending(false) })
      }
      return h(Card, { title: '家会话' },
        h('div', { className: 'dw-muted' }, '应用设置会在下轮刷新提示词和近期记忆。压缩会调用模型整理聊天历史。'),
        engine ? h('div', { className: 'dw-muted' }, '当前压缩引擎：' + engine) : null,
        h('div', { className: 'dw-setting' },
          h('button', { className: 'dw-btn', disabled: disabled, onClick: function () { request('apply-home') } }, '仅应用已保存设置'),
          h('button', { className: 'dw-btn', disabled: disabled, onClick: function () { request('compact-home') } }, '压缩家会话'),
          h('span', { role: 'status', 'aria-live': 'polite', className: error || state.status === 'failed' ? 'dw-bad' : 'dw-muted' }, error || (waiting ? '已排队，不打断当前对话。' : compacting ? '正在执行，请稍候。' : state.message) || (!snap.running || !snap.life ? '请先启动世界生活线。' : ''))))
    }

    var TRIGGERS_PER_PAGE = 12
    function SessionPreset(props) {
      var info = props.info
      var sendingState = useState(false), sending = sendingState[0], setSending = sendingState[1]
      var resultState = useState(null), result = resultState[0], setResult = resultState[1]
      var editable = typeof props.turnPrompt === 'string', saved = editable ? props.turnPrompt : ''
      var promptState = useState({ saved: saved, draft: saved }), prompt = promptState[0], setPrompt = promptState[1]
      var promptBusyState = useState(false), promptBusy = promptBusyState[0], setPromptBusy = promptBusyState[1]
      var promptMessageState = useState(''), promptMessage = promptMessageState[0], setPromptMessage = promptMessageState[1]
      var recallBusyState = useState(false), recallBusy = recallBusyState[0], setRecallBusy = recallBusyState[1]
      var recallMsgState = useState(''), recallMsg = recallMsgState[0], setRecallMsg = recallMsgState[1]
      var triggerPageState = useState(0), triggerPage = triggerPageState[0], setTriggerPage = triggerPageState[1]
      useEffect(function () {
        setPrompt(function (old) { return old.saved === saved ? old : { saved: saved, draft: old.draft === old.saved ? saved : old.draft } })
      }, [saved])
      function savePrompt() {
        if (promptBusy || prompt.draft.trim() === prompt.saved) return
        setPromptBusy(true); setPromptMessage('')
        post('turn-prompt', { text: prompt.draft }).then(function (body) {
          setPrompt({ saved: body.turnPrompt, draft: body.turnPrompt })
          setPromptMessage(body.turnPrompt ? '已保存，从下一轮开始使用。' : '已清空，从下一轮起停止追加。')
          props.refresh()
        }, failedTo(setPromptMessage)).then(function () { setPromptBusy(false) })
      }
      function restore() {
        if (!window.confirm('还原预设「' + info.preset + '」？这会移除该预设在当前 profile 中的整份覆盖（包括你自己改过的设置），操作前会备份。')) return
        setSending(true); setResult(null)
        post('restore-compaction-preset').then(function () {
          setResult({ text: '已移除覆盖并备份。请重启 DSH，让已有会话使用还原后的预设。' })
          props.refresh()
        }, function (e) { setResult({ text: e.message || String(e), error: true }) }).then(function () { setSending(false) })
      }
      var hasAutoRecall = typeof props.autoRecall === 'boolean'
      var triggers = Array.isArray(props.recallTriggers) ? props.recallTriggers : []
      var triggerPages = Math.max(1, Math.ceil(triggers.length / TRIGGERS_PER_PAGE))
      var triggerAt = Math.min(triggerPage, triggerPages - 1)
      function toggleAutoRecall() {
        if (recallBusy) return
        var next = props.autoRecall === false
        setRecallBusy(true); setRecallMsg('')
        post('memory', { autoRecall: next }).then(function () {
          setRecallMsg(next ? '已开启自动联想，下一轮生效。' : '已关闭自动联想，下一轮生效。')
          if (props.refresh) props.refresh()
        }, failedTo(setRecallMsg)).then(function () { setRecallBusy(false) })
      }
      if (!editable && !info && !result && !hasAutoRecall && !triggers.length) return null
      return h(Card, { title: '会话预设' },
        info ? h('div', { className: 'dw-muted' }, '预设「' + info.preset + '」正在使用 profile 中的压缩配置副本。DSH 升级时，自带预设的更新不会合入这份副本。') : null,
        info && info.canRestore ? h('div', { className: 'dw-setting' }, h('button', { className: 'dw-btn', disabled: sending, onClick: restore }, sending ? '还原中…' : '还原 DSH 预设')) : null,
        result ? h('div', { role: 'status', className: result.error ? 'dw-bad' : 'dw-muted' }, result.text) : null,
        editable ? h('form', { style: { marginTop: info ? 10 : 0 }, onSubmit: function (e) { e.preventDefault(); savePrompt() } },
          h('label', null, '每轮开头提示',
            h('textarea', { rows: 3, value: prompt.draft, disabled: promptBusy, style: { boxSizing: 'border-box', marginTop: 6 }, onChange: function (e) { setPrompt({ saved: prompt.saved, draft: e.target.value }); setPromptMessage('') } })),
          h('div', { className: 'dw-muted' }, '在每轮新消息前加一次。留空就停止追加。'),
          h('div', { className: 'dw-setting' },
            h('button', { className: 'dw-btn', type: 'submit', disabled: promptBusy || prompt.draft.trim() === prompt.saved }, promptBusy ? '保存中…' : '保存提示'),
            h(Status, { msg: promptMessage }))) : null,
        hasAutoRecall || triggers.length ? h('div', { style: { marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--line)' } },
          hasAutoRecall ? h('div', { className: 'dw-setting', style: { marginTop: 0 } },
            h('span', { style: { flex: 1 } }, h('b', null, '自动联想'), h('span', { className: 'dw-muted' }, ' · ' + (props.autoRecall ? '已开启' : '已关闭'))),
            h('button', { className: 'dw-btn', disabled: recallBusy, onClick: toggleAutoRecall }, recallBusy ? '保存中…' : props.autoRecall ? '关闭' : '开启')) : null,
          hasAutoRecall ? h('div', { className: 'dw-muted' }, '新消息命中下方关键词时，首步自动检索最多 3 条记忆引子。') : null,
          triggers.length ? h('div', { style: { marginTop: 8 } },
            h('div', { className: 'dw-muted' }, '联想关键词（共 ' + triggers.length + ' 个）'),
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 } },
              triggers.slice(triggerAt * TRIGGERS_PER_PAGE, (triggerAt + 1) * TRIGGERS_PER_PAGE).map(function (word, idx) {
                return h('span', { key: word + '-' + idx, style: { padding: '2px 8px', borderRadius: 999, border: '1px solid var(--line)', background: 'var(--paper)', fontSize: 12 } }, word)
              })),
            triggerPages > 1 ? h('div', { className: 'dw-setting' },
              h('button', { className: 'dw-btn', disabled: triggerAt === 0, onClick: function () { setTriggerPage(triggerAt - 1) } }, '上一页'),
              h('span', { className: 'dw-muted' }, '第 ' + (triggerAt + 1) + ' / ' + triggerPages + ' 页'),
              h('button', { className: 'dw-btn', disabled: triggerAt === triggerPages - 1, onClick: function () { setTriggerPage(triggerAt + 1) } }, '下一页')) : null) : null,
          h(Status, { msg: recallMsg })) : null)
    }

    /** 今日花费里一页列几次对话：卡片不被拉得太长。 */
    var TURNS_PER_PAGE = 3
    /** 今天家里花了多少，和每天的额度（留空不限）。 */
    function Budget(props) {
      var budget = props.budget || {}, daily = budget.daily, today = budget.today
      var spent = today ? today.yuan : 0
      var draftState = useState(daily == null ? '' : String(daily)), draft = draftState[0], setDraft = draftState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var pageState = useState(0), page = pageState[0], setPage = pageState[1]
      function save() {
        var text = String(draft).trim(), value = text === '' ? null : Number(text)
        if (value !== null && !(value >= 0)) { setMsg('请填一个不小于 0 的数，或留空表示不限'); return }
        post('budget', { daily: value }).then(function () { setMsg(value === null ? '已改为不限' : '已保存'); if (props.onSaved) props.onSaved() }, failedTo(setMsg))
      }
      var over = daily != null && spent >= daily
      var turns = list(today && today.turns).slice().reverse()
      // 新的一次对话排在最前；翻到后面时列表变短（换了一天），就停在最后一页。
      var pages = Math.max(1, Math.ceil(turns.length / TURNS_PER_PAGE)), at = Math.min(page, pages - 1)
      /** token 数：上百万写成 M，上千写成 k。 */
      function k(n) { return n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n) }
      function seconds(iso, zone) { try { return new Date(iso).toLocaleTimeString('zh-CN', { timeZone: zone, hourCycle: 'h23' }) } catch (e) { return iso } }
      /** 这一轮用了哪些工具，按次数从多到少。 */
      function tools(counts) {
        var names = Object.keys(counts || {}).sort(function (a, b) { return counts[b] - counts[a] })
        return names.length ? names.map(function (name) { return counts[name] > 1 ? name + '×' + counts[name] : name }).join('、') : '只回话'
      }
      return h(Card, { title: '今日花费', delay: 240 },
        h('div', null, h('span', { className: 'dw-big' + (over ? ' dw-bad' : '') }, '¥' + spent.toFixed(2)), h('span', { className: 'dw-muted' }, daily == null ? ' · 不限额' : ' / ¥' + Number(daily).toFixed(2) + ' 每天')),
        daily != null ? h('div', { className: 'dw-meter' }, h('i', { style: { width: Math.min(100, daily > 0 ? Math.round(spent / daily * 100) : 100) + '%' } })) : null,
        h('div', { className: 'dw-muted', style: { marginTop: 4 } }, '只算家里的花费，按 DeepSeek 官方价与峰谷时段估算。超过后提醒我一次。'),
        turns.length ? h('div', { className: 'dw-turns' },
          h('div', { className: 'dw-muted dw-turns-head' }, '最近 ' + turns.length + ' 次对话（每次从开始到结束）· token：命中缓存 / 未命中 / 输出'),
          turns.slice(at * TURNS_PER_PAGE, (at + 1) * TURNS_PER_PAGE).map(function (turn, i) {
            // 一次对话里没命中缓存的多，就是它贵的原因：标红。
            return h('div', { key: turn.at + i, className: 'dw-turn' },
              h('div', { className: 'dw-turn-top' },
                h('span', { className: 'dw-muted' }, seconds(turn.at, props.zone)),
                h('b', null, '¥' + turn.yuan.toFixed(2)),
                h('span', { className: 'dw-muted' }, turn.steps + ' 步'),
                h('span', { className: 'dw-muted', title: '命中缓存 / 未命中 / 输出（这一次对话所有步加起来）' }, k(turn.hit), ' / ', h('span', { className: turn.miss >= 50000 ? 'dw-miss' : '' }, k(turn.miss)), ' / ', k(turn.out)),
                turn.ended ? null : h('span', { className: 'dw-ok' }, '进行中')),
              h('div', { className: 'dw-turn-what' }, turn.trigger || '（看不出是什么开始的）'),
              h('div', { className: 'dw-muted dw-turn-tools' }, tools(turn.tools)))
          }),
          pages > 1 ? h('div', { className: 'dw-setting' },
            h('button', { className: 'dw-btn', disabled: at === 0, onClick: function () { setPage(at - 1) } }, '上一页'),
            h('span', { className: 'dw-muted' }, '第 ' + (at + 1) + ' / ' + pages + ' 页'),
            h('button', { className: 'dw-btn', disabled: at === pages - 1, onClick: function () { setPage(at + 1) } }, '下一页')) : null) : null,
        h('div', { className: 'dw-setting' },
          h('input', { type: 'text', inputMode: 'decimal', placeholder: '每天额度（元），留空不限', value: draft, onChange: function (e) { setDraft(e.target.value); setMsg('') } }),
          h('button', { className: 'dw-btn', onClick: save }, '保存')),
        h(Status, { msg: msg }))
    }
    function Memory(props) {
      var mem = props.mem, block = mem && mem.block
      var notes = mem && mem.notes, inBlock = notes && notes.inBlock || 0
      var turns = mem && mem.turns || 0, total = mem && mem.windowTurns || 0
      var activeScope = mem && mem.archiveScope || 'workspace'
      var scopeNames = { home: '仅家会话', workspace: '家所在工作区' }
      var scopeState = useState(mem && mem.selectedArchiveScope || activeScope), scope = scopeState[0], setScope = scopeState[1]
      var draftState = useState(null), draft = draftState[0], setDraft = draftState[1]
      var savingState = useState(false), saving = savingState[0], setSaving = savingState[1]
      var coldState = useState(String(mem && mem.coldHours || 24)), cold = coldState[0], setCold = coldState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      function limitText(key) {
        return draft && draft[key] !== undefined ? draft[key] : String(block.limits[key])
      }
      function limitField(key, label) {
        return h('label', { key: key }, label, h('input', { type: 'text', inputMode: 'numeric', 'aria-label': label, value: limitText(key), disabled: saving, onChange: function (e) {
          setDraft(Object.assign({}, draft, { [key]: e.target.value })); setMsg('')
        } }))
      }
      function saveBlock(reset) {
        if (saving) return
        var noteCount = limitText('notes').trim(), turnCount = limitText('turns').trim()
        var limits = reset ? null : { notes: Number(noteCount), turns: Number(turnCount) }
        if (limits && (!noteCount || !turnCount || !Number.isSafeInteger(limits.notes) || limits.notes < 0 || limits.notes > block.maxNotes || !Number.isSafeInteger(limits.turns) || limits.turns < 0)) {
          setMsg('笔记填 0 到 ' + block.maxNotes + ' 之间的整数，原文填非负整数。'); return
        }
        setSaving(true); setMsg('')
        post('memory-block', { limits: limits }).then(function () {
          setDraft(null)
          setMsg('已保存，下次重读记忆块时生效。')
          if (props.onSaved) return props.onSaved()
        }).catch(failedTo(setMsg)).finally(function () { setSaving(false) })
      }
      function saveCold() {
        var text = String(cold).trim(), value = text === '' ? null : Number(text)
        if (value !== null && !(Number.isInteger(value) && value >= 1 && value <= 720)) { setMsg('请填 1 到 720 之间的整数小时，留空恢复默认 24'); return }
        post('memory', { coldHours: value }).then(function () { setMsg('已保存。各窗口从下一轮开始按新时长判断。'); if (value === null) setCold('24'); if (props.onSaved) props.onSaved() }, failedTo(setMsg))
      }
      function saveScope() {
        post('archive-scope', { scope: scope }).then(function (result) {
          setMsg(result.restartRequired ? '已保存。请重启 DSH，启动后按新范围和消息时间重建记忆块。' : '归档范围已保存。')
          if (props.onSaved) props.onSaved()
        }, failedTo(setMsg))
      }
      return h(Card, { title: '记忆', delay: 180 }, mem ? [
        h('div', { key: 'm' }, h('span', { className: 'dw-big' }, inBlock + turns), h('span', { className: 'dw-muted' }, ' / ' + total + ' 个位置 · 笔记 ' + inBlock + ' 条 + 原文 ' + turns + ' 轮')),
        h('div', { key: 'b', className: 'dw-meter' }, h('i', { style: { width: (total ? Math.min(100, Math.round((inBlock + turns) / total * 100)) : 0) + '%' } })),
        h('div', { key: 'd', className: 'dw-muted' }, '约 ' + mem.approxTokens + ' token · 归档 ' + mem.records + ' 条 · 来自 ' + mem.sessions + ' 个会话' + (mem.retiredNotes ? ' · 移出笔记的 ' + mem.retiredNotes + ' 条' : '')),
        notes && notes.failure ? h('div', { key: 'nf', className: 'dw-muted', role: 'status' }, '笔记暂时读不到。' + notes.failure) : null,
        block ? h('div', { key: 'block' },
          h('div', { className: 'dw-block-limits' }, limitField('notes', '笔记条数'), limitField('turns', '原文轮数')),
          h('div', { className: 'dw-muted' }, block.custom ? '两项独立读取，填 0 可停用对应内容。' : '沿用以前的分配。保存后按两项分别读取，填 0 可停用对应内容。'),
          h('div', { className: 'dw-setting' },
            h('button', { className: 'dw-btn', disabled: saving, onClick: function () { saveBlock(false) } }, '保存记忆块'),
            h('button', { className: 'dw-btn', disabled: saving, onClick: function () { saveBlock(true) } }, '恢复默认'))) : null,
        h('div', { key: 'active', className: 'dw-muted' }, '当前归档：' + scopeNames[activeScope]),
        h('div', { key: 'scope', className: 'dw-setting' },
          h('select', { value: scope, 'aria-label': '记忆归档范围', onChange: function (e) { setScope(e.target.value); setMsg('') } },
            h('option', { value: 'home' }, '仅家会话'), h('option', { value: 'workspace' }, '家所在工作区')),
          h('button', { className: 'dw-btn', onClick: saveScope }, '保存范围')),
        mem.restartRequired ? h('div', { key: 'restart', className: 'dw-muted', role: 'status' }, '范围已修改，请重启 DSH。重启前继续使用当前范围。') : null,
        h('div', { key: 'cd', className: 'dw-muted' }, '一个窗口隔这么久再开口，就重新读一遍记忆块、人设和「我」；正在聊的窗口不受影响。'),
        h('div', { key: 'c', className: 'dw-setting' },
          h('input', { type: 'text', inputMode: 'numeric', 'aria-label': '久未开口后重新读取（小时）', placeholder: '小时，留空为 24', value: cold, onChange: function (e) { setCold(e.target.value); setMsg('') } }),
          h('button', { className: 'dw-btn', onClick: saveCold }, '保存')),
        h(Status, { key: 'x', msg: msg }),
      ] : h('div', { className: 'dw-muted' }, '—'))
    }
    function WorkspacePermission(props) {
      var workspace = props.workspace, permission = workspace && workspace.defaultPermission
      var selectionState = useState({ saved: permission, draft: permission }), selection = selectionState[0], setSelection = selectionState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      useEffect(function () {
        setSelection(function (current) { return current.saved === permission ? current : { saved: permission, draft: current.draft === current.saved ? permission : current.draft } })
      }, [permission])
      if (!workspace) return null
      var draft = selection.draft, selected = workspace.options.find(function (option) { return option.value === draft })
      function save() {
        setBusy(true)
        post('workspace-permission', { permission: draft }).then(function () {
          setSelection({ saved: draft, draft: draft }); setMsg('已保存。新建会话将使用所选权限。')
          if (props.onSaved) props.onSaved()
        }, failedTo(setMsg)).then(function () { setBusy(false) })
      }
      return h(Card, { title: '工作区权限' },
        h('div', { className: 'dw-muted' }, '仅用于此工作区新建的会话；已有会话保留各自的权限。'),
        h('div', { className: 'dw-setting' },
          h('select', { value: draft, disabled: busy, 'aria-label': '新建会话默认权限', onChange: function (e) { setSelection({ saved: selection.saved, draft: e.target.value }); setMsg('') } },
            workspace.options.map(function (option) { return h('option', { key: option.value, value: option.value, title: option.description }, option.name) })),
          h('button', { className: 'dw-btn', disabled: busy || draft === selection.saved || !selected, onClick: save }, busy ? '保存中…' : '保存')),
        selected && selected.description ? h('div', { className: 'dw-muted' }, selected.description) : null,
        h(Status, { msg: msg }))
    }
    /** 回顾之后是否自动应用她改过的「我」：开关即存，不需要再点保存。 */
    function CompactAfterReview(props) {
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      function toggle(on) {
        setBusy(true)
        post('compact-after-review', { on: on }).then(function () {
          setMsg(on ? '已开启。每晚回顾后会自动压缩家会话。' : '已关闭。我改过的「我」文件要等下一次压缩才生效。')
          if (props.onSaved) props.onSaved()
        }, failedTo(setMsg)).then(function () { setBusy(false) })
      }
      return h(Card, { title: '回顾后自动压缩' },
        h('div', { className: 'dw-muted' }, '每晚回顾结束、家空闲后，自动压缩一次家会话，换上我刚改写的「我」文件，再重读近期聊天。'),
        h('label', { className: 'dw-setting' },
          h('input', { type: 'checkbox', checked: props.on, disabled: busy, 'aria-label': '回顾后自动压缩', onChange: function (e) { toggle(e.target.checked) } }),
          ' ', props.on ? '已开启' : '已关闭'),
        h(Status, { msg: msg }))
    }
    /** 每日回顾和早上兜底的时间：留空恢复默认；保存后已排好的回顾和早上闹钟立刻改到新时间。 */
    /** Shown whether or not the life line runs; with `life: false` in the config there is nothing to schedule, so nothing to press. */
    function Schedule(props) {
      var s = props.schedule, off = s.life === false
      var reviewState = useState(s.review), review = reviewState[0], setReview = reviewState[1]
      var wakeState = useState(s.wake), wake = wakeState[0], setWake = wakeState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      function save() {
        var values = [String(review).trim(), String(wake).trim()]
        if (values.some(function (v) { return v !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v) })) { setMsg('请填 HH:MM 格式的时间（00:00–23:59），留空恢复默认'); return }
        post('schedule', { review: values[0] || null, wake: values[1] || null }).then(function () {
          if (!values[0]) setReview(s.defaults.review); if (!values[1]) setWake(s.defaults.wake)
          setMsg('已保存。回顾和早上闹钟已改到新时间。我自己定的闹钟照旧。')
          if (props.onSaved) props.onSaved()
        }, failedTo(setMsg))
      }
      return h(Card, { title: '作息' },
        h('div', { className: 'dw-muted' }, '每日回顾是我回头看一天、写日记的时间。定在中午以前就回顾前一天。我没定闹钟时会按设置的早上时间醒来。留空恢复默认（回顾 ' + s.defaults.review + '，早上 ' + s.defaults.wake + '）。'),
        h('div', { className: 'dw-setting' },
          h('label', null, '每日回顾 ', h('input', { type: 'time', 'aria-label': '每日回顾时间', value: review, disabled: off, onChange: function (e) { setReview(e.target.value); setMsg('') } })),
          h('label', null, '早上 ', h('input', { type: 'time', 'aria-label': '早上醒来时间', value: wake, disabled: off, onChange: function (e) { setWake(e.target.value); setMsg('') } })),
          h('button', { className: 'dw-btn', disabled: off, onClick: save }, '保存')),
        h('div', { className: 'dw-muted' }, off ? '配置里写了 life: false，生活线没有开启。我不会回顾，也不会被叫醒。在 cordis.patch.yml 里删掉这一行或改成 true，重启 DSH 后这里就能改。' : '我看到的工具说明里写的早上时间，要等新开的会话或重启 DSH 后才更新。'),
        h(Status, { msg: msg }))
    }
    /** 微信：适配器每约 2 秒来问一次，最近一次来问的时间就是连接状态；两个读取参数在它下次来问时同步。 */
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
    /** 接入：微信、QQ、她的浏览器、她用电脑、她住进小屋各一个开关，关闭即撤下，状态记在 world.json。 */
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
    function cfcStatusText(cfc) {
      if (!cfc) return ''
      var env = cfc.env || {}
      if (env.status === 'installing') {
        var pct = env.totalBytes > 0 && env.downloadedBytes >= 0 ? ' · ' + Math.min(100, Math.round(env.downloadedBytes * 100 / env.totalBytes)) + '%' : ''
        return '正在安装' + (env.stage ? ' · ' + env.stage : '') + pct
      }
      if (env.status === 'uninstalling') return '正在卸载本地环境'
      if (env.status === 'checking') return '检查环境中'
      if (cfc.running) {
        var st = cfc.state
        if (st && typeof st.valence === 'number' && typeof st.arousal === 'number') {
          var signed = function (n) { return Math.abs(n) < 0.005 ? '+0.00' : (n > 0 ? '+' : '') + Number(n).toFixed(2) }
          return (st.moodLabel || '运行中') + ' · V ' + signed(st.valence) + ' · A ' + signed(st.arousal)
            + (typeof st.reflectionUrge === 'number' && typeof st.expressionUrge === 'number'
              ? ' · 思考 ' + st.reflectionUrge.toFixed(3) + ' · 表达 ' + st.expressionUrge.toFixed(3)
              : ' · 追问 ' + Number(st.followupUrge || 0).toFixed(2) + ' · 回忆 ' + Number(st.recallUrge || 0).toFixed(2))
        }
        return '运行中'
      }
      if (env.status === 'failed') return '环境未就绪：' + (env.error || '检查或安装失败')
      if (!cfc.available) return '不可用：' + (cfc.reason || '未满足运行条件')
      if (env.status !== 'ready') return '未安装环境'
      if (!cfc.enabled) return '已关闭'
      return '已开启，世界启动后生效'
    }
    function VaCfc(props) {
      var cfc = props.cfc
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var confirmUninstallState = useState(false), confirmUninstall = confirmUninstallState[0], setConfirmUninstall = confirmUninstallState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var thrMsgState = useState(''), thrMsg = thrMsgState[0], setThrMsg = thrMsgState[1]
      var auditedState = useState(Boolean(cfc && cfc.audited)), audited = auditedState[0], setAudited = auditedState[1]
      var rcState = useState(String((cfc && cfc.recallThreshold) != null ? cfc.recallThreshold : 0.45)), rc = rcState[0], setRc = rcState[1]
      var exState = useState(String((cfc && cfc.expressionThreshold) != null ? cfc.expressionThreshold : 0.45)), ex = exState[0], setEx = exState[1]
      useEffect(function () { if (cfc) setAudited(Boolean(cfc.audited)) }, [cfc && cfc.audited])
      useEffect(function () { if (cfc && cfc.recallThreshold != null) setRc(String(cfc.recallThreshold)) }, [cfc && cfc.recallThreshold])
      useEffect(function () { if (cfc && cfc.expressionThreshold != null) setEx(String(cfc.expressionThreshold)) }, [cfc && cfc.expressionThreshold])
      if (!cfc) return h('div', { className: 'dw-pane' }, h(Card, { title: 'VA-CfC' }, h('div', { className: 'dw-muted' }, '当前世界快照未包含 VA-CfC 状态。')))
      var env = cfc.env || {}, installing = env.status === 'installing', checking = env.status === 'checking', uninstalling = env.status === 'uninstalling'
      var canUninstall = !installing && !checking && !uninstalling && (env.status === 'ready' || env.status === 'failed')
      var pct = env.totalBytes > 0 && env.downloadedBytes >= 0 ? Math.min(100, Math.round(env.downloadedBytes * 100 / env.totalBytes)) : null
      function runInstall(action) {
        setBusy(true); setMsg(''); setConfirmUninstall(false)
        post('cfc/install', { action: action }).then(function () { setBusy(false); props.refresh() }, function (e) { setBusy(false); setMsg('操作失败：' + (e.message || e)) })
      }
      function toggle() {
        setBusy(true); setMsg('')
        post('cfc/toggle', { enabled: !cfc.enabled, audited: audited }).then(function () { setBusy(false); props.refresh() }, function (e) { setBusy(false); setMsg('切换失败：' + (e.message || e)) })
      }
      function saveThresholds(reset) {
        var rcVal = Number(rc), exVal = Number(ex)
        if (!reset && ![rcVal, exVal].every(function (n) { return Number.isFinite(n) && n >= 0.05 && n <= 0.95 })) { setThrMsg('保存失败：请填入 0.05 到 0.95 之间的数字'); return }
        setBusy(true); setThrMsg('')
        var body = reset ? { recall: null, expression: null } : { recall: rcVal, expression: exVal }
        post('cfc/thresholds', body).then(function () {
          setBusy(false)
          if (reset) { setRc('0.45'); setEx('0.45') }
          setThrMsg(reset ? '已恢复默认 0.45' : '已保存')
          props.refresh()
        }, function (e) { setBusy(false); setThrMsg('保存失败：' + (e.message || e)) })
      }
      return h('div', { className: 'dw-pane' },
        h(Card, { title: 'VA-CfC 总开关' },
          h('div', { className: 'dw-muted' }, '开启后统一启用情绪心境、私有内心 OS、主动表达与夜训。' + (cfc.route && cfc.route.provider && cfc.route.model ? ' 当前绑定路由：' + cfc.route.provider + ' / ' + cfc.route.model + '。' : '')),
          h('label', { style: { display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 10 } },
            h('input', { type: 'checkbox', checked: audited, disabled: busy, onChange: function (e) { setAudited(e.target.checked) } }),
            h('span', null, '我已确认当前家会话模型服务商及本机不会留存私有独白原始请求。内心 OS 原文不落盘。世界私有状态会保存最近 3 条感受摘要，供后续思考、私聊、主动表达和闹钟使用。')),
          h('div', { className: 'dw-setting' },
            h('span', null, h('b', null, cfcStatusText(cfc))),
            h('button', { className: 'dw-btn primary', disabled: busy || (!cfc.enabled && (!cfc.available || env.status !== 'ready' || !audited)), onClick: toggle }, cfc.enabled ? '关闭 VA-CfC' : '开启 VA-CfC')),
          !cfc.available && cfc.reason ? h('div', { className: 'dw-bad', style: { marginTop: 6 } }, cfc.reason) : null,
          h(Status, { msg: msg })),
        h(Card, { title: '本地向量与 Python 环境' },
          KV([['共享目录', env.sharedDir || '—'], ['当前状态', cfcStatusText(cfc)]]),
          installing && pct != null ? h('div', { className: 'dw-meter' }, h('i', { style: { width: pct + '%' } })) : null,
          env.status === 'failed' && env.error ? h('div', { className: 'dw-bad', style: { marginTop: 6 } }, env.error) : null,
          h('div', { className: 'dw-setting' },
            installing
              ? h('button', { className: 'dw-btn', disabled: busy, onClick: function () { runInstall('cancel') } }, '取消安装')
              : h('button', { className: 'dw-btn primary', disabled: busy || checking || uninstalling, onClick: function () { runInstall(env.status === 'ready' ? 'recheck' : 'install') } }, env.status === 'ready' ? '重新检查' : env.status === 'failed' ? '重试安装' : '安装环境'),
            canUninstall && !confirmUninstall
              ? h('button', { className: 'dw-btn', disabled: busy, onClick: function () { setConfirmUninstall(true) } }, '卸载服务')
              : null),
          canUninstall && confirmUninstall
            ? h('div', { style: { marginTop: 8 } },
                h('div', { className: 'dw-muted' }, '确认卸载 VA-CfC 本地环境？将停止服务并删除共享目录内的 Python、向量模型与权重（保留心境存档）。'),
                h('div', { className: 'dw-setting', style: { marginTop: 6 } },
                  h('button', { className: 'dw-btn primary', disabled: busy, onClick: function () { runInstall('uninstall') } }, '确认卸载'),
                  h('button', { className: 'dw-btn', disabled: busy, onClick: function () { setConfirmUninstall(false) } }, '取消')))
            : null),
        h(Card, { title: '思考与表达阈值（0.05 – 0.95，默认 0.45）' },
          h('div', { className: 'dw-muted' }, '每次自主思考会调用家会话模型 1 至 3 次，可查阅获准的私聊记录。追问和分享共用一个表达阈值，达到阈值后仍可保持沉默。'),
          h('div', { className: 'dw-block-limits' },
            h('label', null, h('span', null, '思考与回忆阈值（仅内部唤醒）'), h('input', { type: 'text', value: rc, disabled: busy, onChange: function (e) { setRc(e.target.value) } })),
            h('label', null, h('span', null, '表达阈值（追问与分享）'), h('input', { type: 'text', value: ex, disabled: busy, onChange: function (e) { setEx(e.target.value) } }))),
          h('div', { className: 'dw-setting' },
            h('button', { className: 'dw-btn primary', disabled: busy, onClick: function () { saveThresholds(false) } }, '保存阈值'),
            h('button', { className: 'dw-btn', disabled: busy, onClick: function () { saveThresholds(true) } }, '恢复默认')),
          h(Status, { msg: thrMsg })))
    }
    function Health(props) {
      var faults = list(props.faults), listen = props.listen, cfc = props.cfc, sensesOpen = Boolean(listen || cfc)
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var confirmUninstallState = useState(false), confirmUninstall = confirmUninstallState[0], setConfirmUninstall = confirmUninstallState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      function flip(value) {
        setBusy(true); setMsg('')
        post('modules', { listen: value }).then(function () { setBusy(false); if (props.onSaved) props.onSaved() }, function (e) { setBusy(false); setMsg(e.message || String(e)); if (props.onSaved) props.onSaved() })
      }
      return h(Card, { title: '健康', delay: 120 },
        faults.length ? faults.map(function (f, i) { return h('div', { key: i, className: 'dw-bad' }, '● ' + f) }) : h('div', { className: 'dw-ok' }, '● 一切正常'),
        sensesOpen ? h('div', { style: { marginTop: 12 } },
          h('div', { className: 'dw-muted' }, '感官与表达'),
          listen ? h('div', { className: 'dw-setting' },
            h('span', null, h('b', null, '听歌'), h('span', { className: 'dw-muted' }, ' · ' + (busy || listen.checking ? '检查中' : !listen.enabled ? '已关闭' : listen.running ? '可用' : props.running ? '未就绪' : '世界启动后生效'))),
            h('button', { className: 'dw-btn', disabled: busy, onClick: function () { flip(!listen.enabled) } }, listen.enabled ? '关闭' : '开启')) : null,
          listen && listen.enabled && !listen.running && !listen.checking && props.running ? h('button', { className: 'dw-btn', disabled: busy, onClick: function () { flip(true) } }, '重新检查') : null,
          cfc ? h('div', { className: 'dw-setting' },
            h('span', null, h('b', null, 'VA-CfC'), h('span', { className: 'dw-muted' }, ' · ' + cfcStatusText(cfc)))) : null,
          msg ? h('div', { className: 'dw-bad', role: 'status' }, msg) : null) : null)
    }
    /** 有新版本时最上面的一行：只提示，升级要先退出 DSH，按升级说明做。没查到就说没查到，不冒充「已是最新」。 */
    function UpdateNotice(props) {
      var u = props.update
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      if (!u) return null
      /** 剪贴板在 DSH 的窗口里不一定能用：复制不了就说一声，命令在下面展开，可以自己选中复制。 */
      function copy() {
        var clipboard = typeof navigator !== 'undefined' && navigator.clipboard
        if (!clipboard) { setMsg('这里复制不了，展开下面的命令自己复制。'); return }
        clipboard.writeText(u.command).then(function () { setMsg('已复制。先正常退出 DSH，再粘贴到 ' + u.shell + ' 里运行；升级前会先备份，失败会自动恢复。') }, function () { setMsg('这里复制不了，展开下面的命令自己复制。') })
      }
      if (u.newer) return h(Card, { title: '有新版本' },
        h('div', null, 'dsh-world ' + u.latest + ' 已经发布，现在用的是 ' + u.current + '。'),
        h('div', { className: 'dw-muted', style: { marginTop: 6 } }, '升级要先正常退出 DSH，再用更新脚本装上；我的归档、日记和设置都会保留。'),
        u.command ? h('div', { style: { marginTop: 8 } },
          h('button', { className: 'dw-btn', onClick: copy }, '更新'),
          msg ? h('span', { className: 'dw-muted', role: 'status', style: { marginLeft: 10 } }, msg) : null,
          h('details', { style: { marginTop: 8 } }, h('summary', { className: 'dw-muted' }, '看看要运行的命令'), h('pre', { style: { whiteSpace: 'pre-wrap', userSelect: 'all' } }, u.command))) : null,
        h('div', { style: { marginTop: 8 } }, h('a', { href: u.changelog, target: '_blank', rel: 'noreferrer' }, '更新日志'), ' · ', h('a', { href: u.upgrade, target: '_blank', rel: 'noreferrer' }, '怎么升级')))
      // The last look failed: said even when an earlier one found nothing newer, so it never passes for being up to date.
      if (u.error) return h('div', { className: 'dw-muted', style: { margin: '0 0 12px' } }, '没查到有没有新版本：' + u.error + '（明天再查）')
      return null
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
    function AnAccess(props) {
      var info = props.an || {}, saved = info.port || 8899
      var portState = useState(String(saved)), port = portState[0], setPort = portState[1]
      var manageState = useState(!!info.management), manage = manageState[0], setManage = manageState[1]
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      useEffect(function () { setPort(String(saved)); setManage(!!info.management) }, [saved, info.management])
      function apply(enabled) {
        var num = Number(port)
        if (!Number.isInteger(num) || num < 1 || num > 65535) { setMsg('端口必须是 1 到 65535 的整数'); return }
        setBusy(true); setMsg('')
        post('an', { enabled: enabled, management: manage, port: num }).then(function (res) {
          var current = res && res.an
          setMsg(!enabled ? '本世界手机入口已关闭' : current && current.error ? current.error : '已保存')
          if (props.onSaved) props.onSaved()
        }, failedTo(setMsg)).then(function () { setBusy(false) })
      }
      function copyAddress() {
        setBusy(true); setMsg('')
        post('an/address', {}).then(function (res) {
          var addresses = res && res.urls || []
          if (!addresses.length) { setMsg('手机入口尚未就绪'); return }
          // The complete bearer URL is only returned by the desktop console write route.
          if (!navigator.clipboard) { setMsg(addresses[0]); return }
          return navigator.clipboard.writeText(addresses[0]).then(function () { setMsg('手机地址已复制，勿公开分享') }, function () { setMsg(addresses[0]) })
        }, failedTo(setMsg)).then(function () { setBusy(false) })
      }
      return h(Card, { title: '潮生 · 手机端', delay: 250 }, [
        h('div', { key: 'status', className: info.listening ? 'dw-ok' : 'dw-muted' }, info.enabled ? info.listening ? (info.ready ? '● 手机入口已开启' : '● 入口开启，等待世界生活线') : '已保存，尚未监听' : '默认关闭'),
        info.error ? h('div', { key: 'error', className: 'dw-bad' }, info.error) : null,
        h('div', { key: 'desc', className: 'dw-muted' }, '同一宿主共享局域网端口，只有手动开启的世界可以访问。手机地址含随机口令，请勿公开；不要直接暴露到公网。'),
        h('div', { key: 'ctrl', className: 'dw-setting', style: { flexWrap: 'wrap', gap: 8 } }, [
          h('input', { key: 'port', type: 'number', min: 1, max: 65535, value: port, disabled: busy || info.activeWorlds > 0, 'aria-label': '潮生共享端口', style: { width: 100 }, onChange: function (e) { setPort(e.target.value) } }),
          h('label', { key: 'manage' }, [h('input', { key: 'check', type: 'checkbox', checked: manage, disabled: busy, onChange: function (e) { setManage(e.target.checked) } }), ' 允许手机管理世界']),
          h('button', { key: 'on', className: 'dw-btn', disabled: busy, onClick: function () { apply(true) } }, info.enabled ? '保存 / 重试' : '开启'),
          info.enabled ? h('button', { key: 'off', className: 'dw-btn', disabled: busy, onClick: function () { apply(false) } }, '关闭') : null,
          info.listening ? h('button', { key: 'copy', className: 'dw-btn', disabled: busy, onClick: copyAddress }, '复制手机地址') : null
        ]),
        h(Status, { key: 'msg', msg: msg }),
      ])
    }
    function Overview(props) {
      var snap = props.snap, zone = snap.timeZone, life = snap.life, alarm = life && life.alarm, mem = snap.memory
      var welcome = !snap.running && !life
      return h('div', { className: 'dw-pane' },
        h(UpdateNotice, { update: snap.update }),
        welcome ? h(Card, null, h('div', { className: 'dw-welcome' },
          h('h3', null, '我还没有住进来'),
          h('div', { className: 'dw-muted' }, '先写下我是谁，再按右上角的「开始」。'),
          h('ol', { className: 'dw-steps' },
            h('li', null, '在「人设」里写我的名字、性格和你对我的愿景'),
            h('li', null, '需要的话，在「世界提示词」里写你想对我说的话'),
            h('li', null, '按「开始」建好我的房间和家，再叫醒我')))) : null,
        life ? h('div', { className: 'dw-grid' },
          h(Card, { title: '此刻', delay: 0 },
            h('div', { className: 'dw-big' }, statusLabel[life.status] || life.status),
            alarm ? h('div', { style: { marginTop: 8 } }, h('span', { className: 'dw-muted' }, (sourceLabel[alarm.source] || '闹钟') + ' · '), local(alarm.at, zone), h('span', { className: 'dw-muted' }, '（还有 ' + remaining(alarm.at) + '）')) : h('div', { className: 'dw-muted' }, '没有待定的闹钟'),
            alarm && alarm.note ? h('blockquote', { className: 'dw-quote' }, alarm.note) : null),
          h(Card, { title: '家', delay: 60 }, KV([
            ['会话', String(life.homeSessionId || '还没有家').replace(/^session-/, '').slice(0, 8)],
            ['下次回顾', life.review ? local(life.review.at, zone) : '—'],
            ['今日安排', life.dayPlan ? (life.dayPlan.items.length ? h('div', { className: 'dw-trail' }, life.dayPlan.items.map(function (item) {
              return h('div', { key: item.at, style: { opacity: item.status === 'delivered' || item.status === 'skipped' ? 0.55 : 1 } },
                h('span', { className: 'dw-muted' }, local(item.at, zone) + ' · '),
                item.note, item.label ? '（' + item.label + '）' : '')
            })) : h('span', { className: 'dw-muted' }, '今天没有预定安排')) : '—'],
          ]))) : null,
        h('div', { className: 'dw-grid' },
          h(Health, { faults: snap.health, listen: snap.modules && snap.modules.listen, cfc: snap.cfc, running: snap.running, onSaved: props.refresh }),
          h(Budget, { budget: snap.budget, zone: zone, onSaved: props.refresh }),
          h(Memory, { mem: mem, onSaved: props.refresh }),
          h(SessionPreset, { info: snap.compactionPreset, turnPrompt: snap.turnPrompt, autoRecall: mem && mem.autoRecall, recallTriggers: mem && mem.recallTriggers, refresh: props.refresh }),
          snap.workspace ? h(WorkspacePermission, { workspace: snap.workspace, onSaved: props.refresh }) : null,
          typeof snap.compactAfterReview === 'boolean' ? h(CompactAfterReview, { on: snap.compactAfterReview, onSaved: props.refresh }) : null,
          snap.schedule ? h(Schedule, { schedule: snap.schedule, onSaved: props.refresh }) : null,
          // Always listed, even with nothing allowed yet: a missing card leaves a new user nowhere to start.
          snap.modules ? h(Modules, { modules: snap.modules, running: snap.running, onSaved: props.refresh }) : null,
          h(Balcony, { balcony: snap.balcony, port: snap.balconyPort, running: snap.running, onSaved: props.refresh }),
          snap.an ? h(AnAccess, { an: snap.an, onSaved: props.refresh }) : null))
    }
    function Records(props) {
      var snap = props.snap, zone = snap.timeZone, life = snap.life, compactions = list(snap.compactions)
      return h('div', { className: 'dw-pane' },
        h(Activity, { days: list(snap.activityDays), zone: zone, tick: props.tick }),
        h(Diary, { tick: props.tick }),
        h(Card, { title: '压缩' }, compactions.length ? h('table', null, h('tbody', null, compactions.map(function (c, i) {
          return h('tr', { key: i }, h('td', { className: 'dw-muted' }, local(c.time, zone)), h('td', null, life && c.sessionId === life.homeSessionId ? '家' : String(c.sessionId || '').slice(-8)), h('td', { className: c.ok ? 'dw-ok' : 'dw-bad' }, c.ok ? '成功' : '失败：' + (c.error || '')), h('td', { className: 'dw-muted' }, c.shadowedTokens ? '缩掉约 ' + c.shadowedTokens + ' token' : ''))
        }))) : h('div', { className: 'dw-muted' }, '还没有压缩记录')))
    }

    /** 只认最后一次发出的请求：条件变了，迟到的旧回复不能盖掉新结果。 */
    function latest() {
      var n = 0
      return { next: function () { return ++n }, current: function (id) { return id === n } }
    }
    function searchMemory(guard, path, query, done, fail) {
      var id = guard.next()
      return api(path + '?' + query).then(function (b) { if (guard.current(id)) done(b) }, function (e) { if (guard.current(id)) fail(e) })
    }
    function zoneOffsetMs(at, zone) {
      var parts = {}
      new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(at)).forEach(function (p) { parts[p.type] = p.value })
      return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - Math.floor(at / 1000) * 1000
    }
    /** 配置时区里某一天的零点，写成 UTC 的 ISO 时间；date 是 YYYY-MM-DD，plusDays 取后面的日子。 */
    function dayStartIso(date, zone, plusDays) {
      var guess = Date.parse(date + 'T00:00:00Z') + (plusDays || 0) * 86400000
      var ms = guess - zoneOffsetMs(guess, zone)
      ms = guess - zoneOffsetMs(ms, zone)
      return new Date(ms).toISOString()
    }
    var KINDS = [['conversation', '聊天'], ['diary', '日记']]
    var basisLabel = { message: '发言时间', diaryDate: '日记日期', fileObserved: '看到文件的时间' }
    /** 筛选条件变成 memory/find 的查询串；结束日期含当天。 */
    function memoryQuery(f, zone, cursor) {
      var q = []
      function add(k, v) { q.push(k + '=' + encodeURIComponent(v)) }
      if (f.query) add('query', f.query)
      if (f.role) add('role', f.role)
      else if (f.kinds && f.kinds.length) add('kinds', f.kinds.join(','))
      if (f.from) add('from', dayStartIso(f.from, zone))
      if (f.to) add('to', dayStartIso(f.to, zone, 1))
      if (f.sourceId) add('sourceId', f.sourceId)
      if (f.turnId) add('turnId', f.turnId)
      if (f.linkedTo) add('linkedTo', f.linkedTo)
      if (f.order === 'oldest') add('order', 'oldest')
      add('limit', '20')
      if (cursor) add('cursor', cursor)
      return q.join('&')
    }
    function MemorySearch(props) {
      var zone = props.zone
      var formState = useState({ query: '', kinds: [], role: '', from: '', to: '', sourceId: '', order: 'newest' }), form = formState[0], setForm = formState[1]
      var viewState = useState(null), view = viewState[0], setView = viewState[1]
      var resultState = useState(null), result = resultState[0], setResult = resultState[1]
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var errState = useState(''), err = errState[0], setErr = errState[1]
      var openState = useState(null), open = openState[0], setOpen = openState[1]
      var guards = useRef(null)
      if (!guards.current) guards.current = { find: latest(), read: latest() }
      function resetResults() {
        setResult(null); setErr(''); setBusy(false); setOpen(null)
        guards.current.find.next(); guards.current.read.next()
      }
      function change(patch) {
        setForm(Object.assign({}, form, patch)); resetResults()
      }
      // 同一轮和关联是直接打开，不叠加查找条件；退出时回到原来的查找。
      function openView(next) {
        setView(next); resetResults(); run(next || form)
      }
      function narrowSource(sourceId) {
        if (view) return openView(Object.assign({}, view, { sourceId: sourceId }))
        change({ sourceId: sourceId }); run(Object.assign({}, form, { sourceId: sourceId }))
      }
      function run(next, cursor) {
        setBusy(true); setErr('')
        searchMemory(guards.current.find, 'memory/find', memoryQuery(next, zone, cursor), function (b) {
          setBusy(false); setResult(cursor && result ? { items: result.items.concat(b.items), remaining: b.remaining, nextCursor: b.nextCursor, coverage: b.coverage, search: b.search } : b)
        }, function (e) {
          setBusy(false)
          if (e && e.code === 'cursorExpired') { setResult(null); setErr('资料或范围有变化，请重新查询。') } else setErr('查找失败：' + (e.message || e))
        })
      }
      function show(item, offset) {
        setOpen({ ref: item.ref, title: item.title, loading: true, content: '' })
        searchMemory(guards.current.read, 'memory/read', 'ref=' + encodeURIComponent(item.ref) + (offset ? '&offset=' + offset : ''), function (b) {
          setOpen({ ref: item.ref, title: item.title, loading: false, content: (offset && open && open.ref === item.ref ? open.content : '') + b.content, nextOffset: b.nextOffset, total: b.totalChars, version: b.version, turnId: b.turnId, current: b.current, item: item })
        }, function (e) {
          setOpen({ ref: item.ref, title: item.title, loading: false, content: '', error: e.code === 'sourceChanged' ? '这条聊天后来被修订过，旧版正文没有保留。' : String(e.message || e) })
        })
      }
      function kindsToggle(kind) { change({ kinds: form.kinds.indexOf(kind) >= 0 ? form.kinds.filter(function (k) { return k !== kind }) : form.kinds.concat([kind]) }) }
      var cov = result && result.coverage
      return h('div', { className: 'dw-pane' },
        h(Card, { title: '总归档查找' },
          h('div', { className: 'dw-muted' }, '查我的聊天原文和日记。关键词按原文字面匹配、区分大小写；这里只读。'),
          view ? h('div', { className: 'dw-setting' },
            h('span', { className: 'dw-muted' }, view.turnId ? '同一轮：' + view.turnId : '只看关联的内容'),
            h('button', { className: 'dw-btn', onClick: function () { openView(null) } }, '返回查找结果')) : h('div', null,
            h('form', { className: 'dw-setting', onSubmit: function (e) { if (e && e.preventDefault) e.preventDefault(); run(form) } },
              h('input', { type: 'text', 'aria-label': '关键词', placeholder: '关键词（可留空，按时间翻）', value: form.query, style: { maxWidth: 'none' }, onChange: function (e) { change({ query: e.target.value }) } }),
              h('button', { className: 'dw-btn primary', type: 'submit', disabled: busy }, busy ? '查找中…' : '查找')),
            h('div', { className: 'dw-setting' },
              h('select', { value: form.role, 'aria-label': '发言方', onChange: function (e) { change({ role: e.target.value }) } },
                h('option', { value: '' }, '不限发言方'), h('option', { value: 'user' }, '用户发言'), h('option', { value: 'assistant' }, '助手发言')),
              form.role ? h('span', { className: 'dw-muted' }, form.role === 'user' ? '只查聊天，含群聊中其他成员。' : '只查聊天。') : KINDS.map(function (k) {
                return h('label', { key: k[0], className: 'dw-muted' }, h('input', { type: 'checkbox', checked: form.kinds.indexOf(k[0]) >= 0, onChange: function () { kindsToggle(k[0]) } }), ' ' + k[1])
              })),
            h('div', { className: 'dw-setting' },
              h('label', { className: 'dw-muted' }, '从 ', h('input', { type: 'date', value: form.from, onChange: function (e) { change({ from: e.target.value }) } })),
              h('label', { className: 'dw-muted' }, '到 ', h('input', { type: 'date', value: form.to, onChange: function (e) { change({ to: e.target.value }) } })),
              h('select', { value: form.order, 'aria-label': '排序', onChange: function (e) { change({ order: e.target.value }) } }, h('option', { value: 'newest' }, '新的在前'), h('option', { value: 'oldest' }, '旧的在前')))),
          (view || form).sourceId ? h('div', { className: 'dw-setting' },
            h('button', { className: 'dw-btn', onClick: function () { if (view) narrowSource(''); else change({ sourceId: '' }) } }, '来源：' + (view || form).sourceId + ' ×')) : null,
          err ? h('div', { className: 'dw-bad', role: 'alert' }, err) : null,
          cov && cov.state !== 'ready' ? h('div', { className: 'dw-muted', role: 'status' }, '有来源没能读到，零结果不代表没发生过：', list(cov.failures).map(function (f) { return ' ' + f.sourceId + '：' + f.message }).join('；')) : null,
          result ? h('div', { className: 'dw-muted' }, result.items.length ? '已显示 ' + result.items.length + ' 条' + (result.remaining ? '，还有 ' + result.remaining + ' 条' : '') : '没有找到。' + (cov && cov.state === 'ready' ? '（范围内完整查过了）' : '')) : null,
          result ? result.items.map(function (item) {
            return h('div', { className: 'dw-hit', key: item.ref },
              h('div', { className: 'dw-muted' }, [(KINDS.filter(function (k) { return k[0] === item.kind })[0] || [0, item.kind])[1], item.title, item.time + '（' + (basisLabel[item.timeBasis] || item.timeBasis) + '）', item.current ? '' : '旧版本'].filter(Boolean).join(' · ')),
              h('div', { style: { overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' } }, item.excerpt),
              item.missing ? h('div', { className: 'dw-muted' }, '缺：' + item.missing.join('、')) : null,
              h('div', { className: 'dw-setting' },
                h('button', { className: 'dw-btn', onClick: function () { show(item, 0) } }, '读原文'),
                h('button', { className: 'dw-btn', onClick: function () { openView({ linkedTo: item.ref }) } }, '看关联'),
                item.turnId ? h('button', { className: 'dw-btn', onClick: function () { openView({ turnId: item.turnId, order: 'oldest' }) } }, '同一轮') : null,
                h('button', { className: 'dw-btn', onClick: function () { narrowSource(item.sourceId) } }, '只看这个来源')),
              open && open.ref === item.ref ? h('div', null,
                open.loading ? h('div', { className: 'dw-muted' }, '读取中…') : null,
                open.error ? h('div', { className: 'dw-bad', role: 'alert' }, open.error) : null,
                open.content ? h('pre', { className: 'dw-diary' }, open.content) : null,
                open.nextOffset ? h('button', { className: 'dw-btn', onClick: function () { show(item, open.nextOffset) } }, '继续读（共 ' + open.total + ' 字）') : null) : null)
          }) : null,
          result && result.nextCursor ? h('button', { className: 'dw-btn', disabled: busy, onClick: function () { run(view || form, result.nextCursor) } }, '更多') : null))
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
        h('span', { className: 'dw-seg', role: 'group', 'aria-label': '小屋的天气' }, [['sunny', '晴'], ['cloudy', '阴'], ['rain', '雨']].map(function (option) {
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
        setBusy(true); setMsg('')
        post('room/install', {}).then(function () { props.refresh() }, function (e) { setMsg(String(e.message || e)) }).then(function () { setBusy(false) })
      }
      if (!room || !room.current) {
        var update = room && room.installed
        return h('div', { className: 'dw-pane' },
          h('div', null, update
            ? '装着的小屋是 ' + room.version + '，这一版插件要 ' + room.wanted + '，更新后才能打开。'
            : '小屋是另装的一部分：我的房间画成一间三渲二的小屋，我做事、休息、闲逛都在里面。约 10 MB，装进当前 profile，装一次所有世界都能用；不装也不影响别的功能。'),
          room && room.error ? h('div', { className: 'dw-bad' }, room.error) : null,
          h('div', null, h('button', { className: 'dw-btn primary', disabled: busy, onClick: install }, busy ? '正在安装…' : update ? '更新小屋' : '安装小屋')),
          h(Status, { msg: msg }))
      }
      return h('div', { className: 'dw-pane', onPointerDown: activity, onKeyDown: activity },
        h('iframe', { ref: frame, onLoad: watchFrame, className: 'dw-room', src: prefix + '/room/', title: (props.name || '我') + '的小屋', allow: 'fullscreen' }),
        h('div', null, h('button', { className: 'dw-btn', onClick: full }, '全屏'), h('span', { className: 'dw-muted' }, ' 拖动转一转，滚轮缩放，点家具凑近看。')),
        h('div', { className: 'dw-muted' }, room.life ? (props.name ? '我是' + props.name + '，住在这里。' : '我住在这里。') + '你可以看到我走到哪、锅里煮着什么，以及我晾的衣服和种的菜。' : '现在只供你观看。在概览的「接入」里打开「我住进小屋」，我就会住进来。'),
        room.life ? h(Weather, { now: room.life.weather && room.life.weather.kind, refresh: props.refresh }) : null)
    }

    var TABS = [['overview', '概览'], ['room', '小屋'], ['persona', '人设'], ['prompt', '世界提示词'], ['records', '记录'], ['archive', '档案'], ['photos', '相册'], ['qq', 'QQ'], ['wechat', '微信'], ['computer', '我的电脑'], ['inbox', '信箱'], ['cfc', 'VA-CfC']]
    /** 一份快照的画面；life 为 null（停着，或生活线没能启动）或缺了哪一块都不会崩。 */
    function View(props) {
      var snap = props.snap, error = props.error
      var tabState = useState('overview'), tab = tabState[0], setTab = tabState[1]
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var failState = useState(null), fail = failState[0], setFail = failState[1]
      var running = snap.running === true, inbox = snap.modules && snap.modules.inbox
      var name = snap.name && snap.name !== 'TA' ? snap.name : ''
      var addingState = useState(false), adding = addingState[0], setAdding = addingState[1]
      var newIdState = useState(''), newId = newIdState[0], setNewId = newIdState[1]
      var newNameState = useState(''), newName = newNameState[0], setNewName = newNameState[1]
      var addMsgState = useState(''), addMsg = addMsgState[0], setAddMsg = addMsgState[1]
      var addBusyState = useState(false), addBusy = addBusyState[0], setAddBusy = addBusyState[1]
      var worldOptions = list(props.worlds).length ? props.worlds : (snap.worldId ? [snap.worldId] : [])
      /** 新增的世界写进 profile 配置；宿主启动时才读配置，所以要重启 DSH 后才出现。 */
      function add() {
        if (!newId.trim()) { setAddMsg('请填世界的名字'); return }
        setAddBusy(true); setAddMsg('')
        addWorld(newId.trim(), newName.trim()).then(function (added) {
          setAddBusy(false); setNewId(''); setNewName('')
          setAddMsg('已添加「' + added.worldId + '」。重启 DSH 后在「新增世界」旁选它，再按「开始」。')
        }, function (e) { setAddBusy(false); setAddMsg('添加失败：' + (e.message || e)) })
      }
      function power() {
        if (running && !window.confirm('停止后，我不会再被叫醒，记忆块、人设和世界提示词都会撤下，这段时间的对话也不记。要停止吗？')) return
        setBusy(true); setFail(null)
        post(running ? 'stop' : 'start').then(function () { props.refresh(); notifyLaunchChange() }, function (e) { setFail(String(e.message || e)) }).then(function () { setBusy(false) })
      }
      return h('div', { className: 'dw' },
        h('header', { className: 'dw-head' + (running ? ' dw-on' : '') },
          h('div', { className: 'dw-title' },
            h('small', null, 'world · ' + snap.worldId),
            h('h2', null, (name || '我') + '的世界'),
            h('div', { className: 'dw-state' }, h('i', { className: 'dw-dot' }), running ? '运行中' : '已停止', ' · ', local(snap.now, snap.timeZone),
              error ? h('span', { className: 'dw-bad' }, ' · 刷新失败：' + error) : null,
              fail ? h('span', { className: 'dw-bad' }, ' · ' + fail) : null)),
          h('div', { className: 'dw-acts' },
            worldOptions.length ? h('select', {
              className: 'dw-world-select',
              name: 'world',
              'aria-label': '切换世界',
              title: '切换世界',
              value: snap.worldId || worldOptions[0],
              onChange: function (e) {
                var next = e.target.value
                if (typeof props.onSelectWorld === 'function' && next && next !== snap.worldId) props.onSelectWorld(next)
              },
            }, worldOptions.map(function (id) { return h('option', { key: id, value: id }, id) })) : null,
            h('button', { className: 'dw-ghost' + (adding ? ' on' : ''), onClick: function () { setAdding(!adding); setAddMsg('') } }, '＋ 新增世界'),
            h('button', { className: 'dw-power' + (running ? ' stop' : ''), disabled: busy, onClick: power }, busy ? '……' : running ? '停止' : '开始')),
          adding ? h('div', { className: 'dw-newworld' },
            h('input', { type: 'text', 'aria-label': '世界的名字', placeholder: '世界的名字：字母、数字、- _', value: newId, onChange: function (e) { setNewId(e.target.value) } }),
            h('input', { type: 'text', 'aria-label': '我叫什么', placeholder: '我叫什么（可以以后再填）', value: newName, onChange: function (e) { setNewName(e.target.value) } }),
            h('button', { className: 'dw-btn primary', disabled: addBusy, onClick: add }, addBusy ? '添加中…' : '添加'),
            h('button', { className: 'dw-btn', onClick: function () { setAdding(false); setAddMsg('') } }, '取消'),
            h('div', { className: 'dw-hint' }, addMsg ? h(Status, { msg: addMsg }) : '每个世界有自己的家、记忆和人设。添加后重启 DSH，在「新增世界」旁选它，再按「开始」。')) : null),
        h('nav', { className: 'dw-tabs' }, TABS.map(function (t) { return h('button', { key: t[0], className: 'dw-tab' + (tab === t[0] ? ' on' : ''), onClick: function () { setTab(t[0]) } }, t[1]) })),
        tab === 'persona' || tab === 'prompt' ? h('div', { className: 'dw-pane' },
          h(HomeApply, { snap: snap, refresh: props.refresh }),
          tab === 'persona' ? h(PersonaEditor, { onSaved: props.refresh }) : h(PromptEditor, null)) : null,
        tab === 'overview' ? h(Overview, { snap: snap, refresh: props.refresh }) : null,
        tab === 'room' ? h(Room, { name: name, room: snap.room, refresh: props.refresh }) : null,
        tab === 'records' ? h(Records, { snap: snap, tick: props.tick }) : null,
        tab === 'archive' ? h(MemorySearch, { zone: snap.timeZone }) : null,
        tab === 'photos' ? h(PhotoAlbum, { tick: props.tick, zone: snap.timeZone }) : null,
        tab === 'qq' ? h('div', { className: 'dw-pane' }, snap.native
          ? h(Qq, { native: snap.native, onSaved: props.refresh })
          : h(Card, { title: 'QQ' }, h('div', { className: 'dw-muted' }, 'QQ 通道未开启，请在概览的「接入」中检查配置和开关。'))) : null,
        tab === 'wechat' ? h('div', { className: 'dw-pane' }, snap.wechat
          ? h(Wechat, { wechat: snap.wechat, zone: snap.timeZone, onSaved: props.refresh })
          : h(Card, { title: '微信' }, h('div', { className: 'dw-muted' }, '微信通道未开启，请在概览的「接入」中检查配置和开关。'))) : null,
        tab === 'computer' ? h('div', { className: 'dw-pane' }, snap.computer
          ? h(Computer, { computer: snap.computer, zone: snap.timeZone })
          : h(Card, { title: '我的浏览器' }, h('div', { className: 'dw-muted' }, '我的浏览器没有开启，请在概览的「接入」中检查配置和开关。'))) : null,
        tab === 'inbox' && inbox ? h('div', { className: 'dw-pane' }, h(Inbox, { inbox: inbox, onSaved: props.refresh })) : null,
        tab === 'cfc' ? h(VaCfc, { cfc: snap.cfc, running: running, refresh: props.refresh }) : null)
    }

    function Console(props) {
      var snapState = useState(null), snap = snapState[0], setSnap = snapState[1]
      var errorState = useState(null), error = errorState[0], setError = errorState[1]
      var offState = useState(false), off = offState[0], setOff = offState[1]
      var tickState = useState(0), tick = tickState[0], setTick = tickState[1]
      var loadRef = useRef(null)
      useEffect(function () {
        ensureStyle()
        var alive = true, pending = false, timer = null
        function load() {
          if (!alive || pending) return
          pending = true
          loadSnapshot().then(function (s) {
            pending = false
            if (!alive) return
            if (s === null) { setOff(true); if (timer) { clearInterval(timer); timer = null } return }
            setSnap(s); setError(null); setTick(function (t) { return t + 1 })
          }, function (e) {
            pending = false
            if (alive) setError(String((e && e.message) || e))
          })
        }
        function onVisible() { if (document.visibilityState === 'visible') load() }
        loadRef.current = load
        load()
        timer = setInterval(onVisible, 10000)
        document.addEventListener('visibilitychange', onVisible)
        return function () { alive = false; loadRef.current = null; if (timer) clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
      }, [])
      var fastPoll = Boolean(snap && snap.cfc && snap.cfc.env && (snap.cfc.env.status === 'installing' || snap.cfc.env.status === 'checking'))
      useEffect(function () {
        if (!fastPoll || off) return
        var id = setInterval(function () { if (document.visibilityState === 'visible' && loadRef.current) loadRef.current() }, 1500)
        return function () { clearInterval(id) }
      }, [fastPoll, off])
      if (off) return h('div', { className: 'dw' }, h('div', { className: 'dw-muted' }, '世界控制台需要桌面版宿主'))
      if (!snap) return h('div', { className: 'dw' }, error ? h('div', { className: 'dw-bad' }, '读取失败：' + error) : h('div', { className: 'dw-muted' }, '读取中…'))
      return h(View, { snap: snap, error: error, tick: tick, worlds: props && props.worlds, onSelectWorld: props && props.onSelectWorld, refresh: function () { if (loadRef.current) loadRef.current() } })
    }

    return { Console: Console, test: { UpdateNotice: UpdateNotice, Inbox: Inbox, Room: Room, Budget: Budget, Health: Health, VaCfc: VaCfc, Memory: Memory, SessionPreset: SessionPreset, MemorySearch: MemorySearch, latest: latest, searchMemory: searchMemory, memoryQuery: memoryQuery, dayStartIso: dayStartIso, WorkspacePermission: WorkspacePermission, CompactAfterReview: CompactAfterReview, Schedule: Schedule, Modules: Modules, Computer: Computer, HomeApply: HomeApply, PhotoAlbum: PhotoAlbum, Wechat: Wechat, Activity: Activity, Diary: Diary, Qq: Qq, Balcony: Balcony, View: View, Overview: Overview, PersonaEditor: PersonaEditor, PromptEditor: PromptEditor, loadSnapshot: loadSnapshot, renderPersona: renderPersona } }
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

  function cottageUI(react, sessions) {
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
      '.dw-cottage-transcript{display:flex;flex-direction:column;gap:6px;max-height:min(23vh,200px);overflow:auto;overscroll-behavior:contain;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.dw-cottage-transcript p{padding:6px 9px;background:#211f32;border-radius:8px;max-width:90%}.dw-cottage-transcript .user{align-self:flex-end;background:#42334f}',
      '.dw-cottage-empty{color:#dcccd9}.dw-cottage-alert{color:#ffc4b8;white-space:pre-wrap;overflow-wrap:anywhere}.dw-cottage-compose{display:flex;align-items:flex-end;gap:8px}',
      '.dw-cottage-compose textarea{min-width:0;flex:1;resize:vertical;max-height:25vh;border:1px solid #e7cef646;border-radius:8px;background:#10203366;color:inherit;padding:7px 9px;font:inherit}',
      '.dw-cottage-compose button:not(:disabled){background:#e8c19f;color:#332134}.dw-cottage-compose button:not(:disabled):hover{background:#ffe0c5}',
      '@media(max-width:480px){.dw-cottage-ui{gap:12px}.dw-cottage-controls{max-width:66vw}.dw-cottage-back{white-space:normal}}',
    ].join('')

    function HomeChat(props) {
      var homeId = props.homeId, bindingRef = useRef(null), sending = useRef(false), transcript = useRef(null)
      var dataState = useState(null), data = dataState[0], setData = dataState[1]
      var draftState = useState(''), draft = draftState[0], setDraft = draftState[1]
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
      return h('form', { className: 'dw-cottage-chat', onSubmit: send },
        h('label', { htmlFor: 'dw-cottage-message' }, '和家里说话', current && current.running ? ' · 正在回复' : ''),
        messages.length ? h('div', { className: 'dw-cottage-transcript', ref: transcript, role: 'log', 'aria-label': '家会话近期消息' }, messages.map(function (m) {
          return h('p', { className: m.role, key: m.seq }, h('b', null, m.role === 'user' ? '你：' : (props.name || '她') + '：'), m.text)
        })) : h('p', { className: 'dw-cottage-empty' }, props.waiting || (!homeId ? '家会话还没就绪。' : current && !current.error ? '还没有可以显示的消息。' : current ? '家会话不可用。' : '正在打开家会话…')),
        h('div', { className: 'dw-cottage-compose' },
          h('textarea', { id: 'dw-cottage-message', rows: props.compact ? 1 : 2, maxLength: 12000, value: draft, readOnly: busy, placeholder: '只发送到这个世界的「家」', onChange: function (e) { setDraft(e.target.value) },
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
      var statusText = error || (!view ? '正在读取小屋…' : !view.running ? '世界未运行' : !view.homeSessionId ? '正在等待家会话' : status === 'running' ? '正在做事' : status === 'idle' ? '在家 · 空闲' : '在家 · 休息')
      return h('div', { className: 'dw-cottage-frame' },
        view && view.roomReady ? h('iframe', { className: 'dw-cottage-scene', src: worldsPath + '/' + encodeURIComponent(props.worldId) + '/room/', title: '小屋场景' }) : null,
        h('div', { className: 'dw-cottage-ui' },
          props.top(name, statusText, state.reload),
          h(HomeChat, { worldId: props.worldId, homeId: !error && view && view.running ? view.homeSessionId : null, name: name })))
    }

    function CottageWindow(props) {
      var self = useRef(null)
      var selectedState = useState(''), selected = selectedState[0], select = selectedState[1]
      var listState = useState(null), ids = listState[0], setIds = listState[1]
      var errorState = useState(''), error = errorState[0], setError = errorState[1]
      useEffect(function () {
        var alive = true
        self.current.showModal()
        loadWorldSelection().then(function (worlds) { if (alive) { setIds(worlds.ids); select(initialWorld(worlds)) } }, function (e) {
          if (alive) setError(String(e.message || e))
        })
        return function () { alive = false }
      }, [])
      function top(name, status, refresh) {
        return h('div', { className: 'dw-cottage-top' },
          h('section', { className: 'dw-cottage-controls', 'aria-label': '小控制台' },
            h('h2', { id: 'dw-cottage-title' }, name ? name + '的小屋' : '小屋'),
            h('div', { className: 'dw-cottage-status' }, h('p', { role: 'status' }, status),
              ids && ids.length > 1 ? h('select', { 'aria-label': '小屋所属世界', value: selected, onChange: function (e) { select(e.target.value) } }, ids.map(function (id) { return h('option', { key: id, value: id }, id) })) : null,
              refresh ? h('button', { type: 'button', onClick: refresh }, '刷新') : null)),
          h('button', { type: 'button', className: 'dw-cottage-back', autoFocus: true, onClick: function () { self.current.close() } }, '返回标准模式'))
      }
      return h('dialog', { className: 'dw-cottage', ref: self, 'aria-labelledby': 'dw-cottage-title', onClose: props.close },
        selected ? h(CottageWorld, { key: selected, worldId: selected, top: top }) : h('div', { className: 'dw-cottage-ui' }, top('', error || (ids ? '没有已加载的世界' : '正在加载世界…'))))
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
        if (back) { back.addEventListener('click', close); back.hidden = false }
        doc.addEventListener('keydown', esc)
        detach.current = function () {
          if (back) back.removeEventListener('click', close)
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

    return function CottageLaunch() {
      var opened = useState(null), open = opened[0], setOpen = opened[1]
      var visibleState = useState(true), visible = visibleState[0], setVisible = visibleState[1]
      useEffect(function () {
        var alive = true, seq = 0
        function check() {
          var id = ++seq
          selectedWorldRunning().then(function (ok) {
            if (alive && id === seq) setVisible(ok)
          }, function () {
            if (alive && id === seq) setVisible(false)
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
      if (!visible && !open) return null
      function entry(id, label, path) {
        return h('button', { type: 'button', 'aria-haspopup': 'dialog', onClick: function () { setOpen(id) } },
          h('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.35, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false' },
            h('path', { d: path })), label)
      }
      return h('span', { className: 'dw-cottage-launch' },
        entry('cottage', '小屋', 'M2 7 8 2l6 5M3.5 6v7.5h9V6M6.5 13.5V9.5h3v4'),
        entry('memory', '记忆', 'M7 2.5 8.35 6.15 12 7.5 8.35 8.85 7 12.5 5.65 8.85 2 7.5l3.65-1.35L7 2.5ZM12.7 10.5v3.4m-1.7-1.7h3.4'),
        h('style', null, CSS), open === 'cottage' ? h(CottageWindow, { close: close }) : open === 'memory' ? h(MemoryWindow, { close: close }) : null)
    }
  }

  var SELECTED_WORLD_KEY = 'dsh-world.selected'
  function readSavedWorld() {
    try { return (window.localStorage && window.localStorage.getItem(SELECTED_WORLD_KEY)) || '' } catch (e) { return '' }
  }
  function writeSavedWorld(worldId) {
    try { if (window.localStorage && worldId) window.localStorage.setItem(SELECTED_WORLD_KEY, worldId) } catch (e) {}
  }
  async function loadWorldSelection() {
    var ids = [], offset = 0, defaultWorldId = ''
    do {
      var response = await fetch(worldsPath + '?limit=100&offset=' + offset, { cache: 'no-store' })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      var page = await response.json()
      ids.push.apply(ids, page.worldIds)
      if (!defaultWorldId && typeof page.defaultWorldId === 'string') defaultWorldId = page.defaultWorldId
      offset = page.nextOffset
    } while (offset !== null)
    return { ids: ids, defaultWorldId: defaultWorldId }
  }
  function initialWorld(result) {
    var saved = readSavedWorld()
    return result.ids.indexOf(result.defaultWorldId) !== -1 ? result.defaultWorldId : result.ids.indexOf(saved) !== -1 ? saved : (result.ids[0] || '')
  }
  var launchListeners = []
  function notifyLaunchChange() {
    for (var i = 0; i < launchListeners.length; i++) launchListeners[i]()
  }
  function subscribeLaunchChange(fn) {
    launchListeners.push(fn)
    return function () {
      var idx = launchListeners.indexOf(fn)
      if (idx !== -1) launchListeners.splice(idx, 1)
    }
  }
  async function selectedWorldRunning() {
    var result = await loadWorldSelection()
    var worldId = initialWorld(result)
    if (!worldId) return false
    var response = await fetch(worldsPath + '/' + encodeURIComponent(worldId) + '/console/cottage-view', { cache: 'no-store' })
    if (!response.ok) return false
    var view = await response.json()
    return !!(view && view.running === true)
  }
  /** 记住上次选择的世界，关闭重开设置或重启 DSH 后默认打开它。 */
  async function saveWorldSelection(worldId) {
    writeSavedWorld(worldId)
    try {
      await fetch(worldsPath, { method: 'PUT', cache: 'no-store', headers: { 'content-type': 'application/json', 'x-dsh-world': '1' }, body: JSON.stringify({ worldId: worldId }) })
    } catch (e) {}
    notifyLaunchChange()
  }
  /** 往 profile 的配置里加一个世界；宿主启动时才读配置，所以要重启后才出现。 */
  async function addWorld(worldId, companionName) {
    var response = await fetch(worldsPath, { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json', 'x-dsh-world': '1' }, body: JSON.stringify({ worldId: worldId, companionName: companionName }) })
    var body = await response.json().catch(function () { return {} })
    if (!response.ok) throw new Error(body.error || 'HTTP ' + response.status)
    return body
  }

  window.__ModuleLoader__.load({
    id: 'dsh-world',
    factory: function (require) {
      var react = require('react')
      var h = react.createElement
      function SelectedWorld(props) {
        var components = react.useState(function () { return worldConsole(react, props.worldId) })[0]
        return h(components.Console, { worlds: props.worlds, onSelectWorld: props.onSelectWorld })
      }
      function WorldSettings() {
        var idsState = react.useState(null), ids = idsState[0], setIds = idsState[1]
        var selectedState = react.useState(''), selected = selectedState[0], select = selectedState[1]
        var errorState = react.useState(''), error = errorState[0], setError = errorState[1]
        react.useEffect(function () {
          var alive = true
          loadWorldSelection().then(function (result) {
            if (!alive) return
            var initial = initialWorld(result)
            if (initial) writeSavedWorld(initial)
            setIds(result.ids); select(initial)
          }, function (e) { if (alive) setError(String(e.message || e)) })
          return function () { alive = false }
        }, [])
        function choose(nextId) {
          if (!nextId || nextId === selected) return
          select(nextId)
          void saveWorldSelection(nextId)
        }
        if (error) return h('p', { role: 'alert' }, '读取世界列表失败：' + error)
        if (!ids) return h('p', null, '读取中…')
        if (!selected) return h('p', null, '没有已加载的世界')
        return h('div', null, h(SelectedWorld, { key: selected, worldId: selected, worlds: ids, onSelectWorld: choose }))
      }

      var exports = { inject: ['slots', 'sessions'] }
      Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
      exports.apply = function (ctx) {
        ctx.slots.inject('settings.section', function () {
          return ctx.slots.register({ name: 'settings.section', id: 'world-console', order: 28, label: '世界控制台' }, function () { return h(WorldSettings) })
        })
        var CottageLaunch = cottageUI(react, ctx.sessions)
        ;['conversation.hero.options', 'conversation.session.header.actions'].forEach(function (name) {
          ctx.slots.inject(name, function () {
            return ctx.slots.register({ name: name, id: 'dsh-world-cottage', order: -9 }, function () { return h(CottageLaunch) })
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
      Object.defineProperty(exports, '__test', { value: function (worldId) { return Object.assign(worldConsole(react, worldId).test, { sendCottagePrompt: sendCottagePrompt, cottageTranscript: cottageTranscript }) } })
      return exports
    }
  })
})()
