/**
 * dsh-world-core — 浏览器半侧核心源码（由 scripts/build-client.mjs 拼装为双包 client/index.js）。
 * 单源维护设置页内核页签：概览、人设、世界提示词、记录、VA-CfC，并为外围渠道预留扩展插槽。
 * 档案（总归档查找）与相册（PhotoKeep 只读列表）的阅读入口已从设置收掉，组件与底层接口保留。
 */
var worldsPath = '/dsh-world/worlds'

function worldConsole(react, worldId, createExtension) {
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
      { key: '说话方式', hint: '口吻、句子长短、会不会用表情。可以写几句原则，再配一两句口语例子（只学味道，不必逐字照念）；也可以按场合自己分小段写。', rows: 3 },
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
    function applyPersonaCard(card) {
      var next = {}
      var cardPersona = (card && card.persona) || {}
      LAYERS.forEach(function (layer) {
        var key = layer.key
        next[key] = typeof cardPersona[key] === 'string' ? cardPersona[key] : ''
      })
      return next
    }

    var CSS = [
      '.dw{--ink:var(--dsw-alias-label-primary,#2a2620);--soft:var(--dsw-alias-label-tertiary,#8b8475);--gold:#c49a52;',
      '--line:color-mix(in srgb,currentColor 13%,transparent);--paper:color-mix(in srgb,currentColor 3.5%,transparent);',
      '--glow:color-mix(in srgb,var(--gold) 22%,transparent);--warn:#c4553a;--serif:"Noto Serif SC","Source Han Serif SC","Songti SC","STSong","SimSun",serif;',
      'max-width:780px;display:flex;flex-direction:column;gap:18px;font-size:13px;line-height:1.65;color:var(--ink)}',
      '.dw-page .dw{max-width:960px;margin:0 auto}',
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
      '.dw-ghost.dw-danger:hover,.dw-ghost.dw-danger.on{border-color:var(--warn);color:var(--warn)}',
      '.dw-ghost:disabled{opacity:.45;cursor:default}',
      '.dw select.dw-world-select{appearance:base-select;min-width:104px;max-width:188px;font:500 12px/1.2 var(--serif);letter-spacing:.08em;padding:8px 14px;border-radius:999px;cursor:pointer;border:1px solid var(--line);background:color-mix(in srgb,currentColor 4%,transparent);color:var(--ink);transition:border-color .2s,background .2s,box-shadow .2s}',
      '.dw select.dw-world-select:hover,.dw select.dw-world-select:open{border-color:var(--gold);background:color-mix(in srgb,var(--gold) 10%,transparent)}',
      '.dw select.dw-world-select:focus-visible{outline:none;border-color:var(--gold);box-shadow:0 0 0 3px var(--glow)}',
      '.dw select.dw-world-select::picker-icon{color:var(--soft);transition:transform .2s,color .2s}',
      '.dw select.dw-world-select:open::picker-icon{color:var(--gold);transform:rotate(180deg)}',
      '.dw select.dw-world-select::picker(select){appearance:base-select;margin-top:6px;padding:4px;border-radius:12px;border:1px solid var(--line);background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-base,Canvas));color:var(--ink);box-shadow:0 14px 30px -12px color-mix(in srgb,#000 35%,transparent)}',
      '.dw select.dw-world-select option{padding:7px 12px;border-radius:8px;font:500 12px/1.4 var(--serif);letter-spacing:.05em;color:var(--ink);background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-base,Canvas));cursor:pointer}',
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
      '.dw-home-item{margin-top:10px;padding-top:10px;border-top:1px solid var(--line)}.dw-home-item.dw-first{margin-top:0;padding-top:0;border-top:0}',
      '.dw-home-label{font-weight:600;font-size:12px;margin-bottom:2px}',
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
      '.dw-pcard-row{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}',
      '.dw-btn.dw-pcard-btn{padding:3px 10px;font-size:12px;border-radius:6px}',
      '.dw textarea,.dw input[type=text]{width:100%;font:inherit;color:inherit;background:color-mix(in srgb,currentColor 2%,transparent);border:1px solid var(--line);border-radius:8px;padding:8px 10px;resize:vertical;transition:border-color .2s,box-shadow .2s}',
      '.dw textarea:focus,.dw input[type=text]:focus{outline:none;border-color:var(--gold);box-shadow:0 0 0 3px var(--glow)}',
      '.dw input.dw-name{font:600 18px var(--serif);letter-spacing:.06em}',
      '.dw-code{font-family:ui-monospace,"Cascadia Mono",Consolas,monospace;font-size:12px;line-height:1.6;min-height:340px}',
      '.dw-bar{position:sticky;bottom:0;display:flex;align-items:center;gap:10px;padding:10px 0 2px;background:linear-gradient(transparent,var(--dsw-alias-bg-base,transparent) 40%)}',
      '.dw-btn{flex-shrink:0;white-space:nowrap;font:inherit;cursor:pointer;border:1px solid var(--line);background:transparent;color:inherit;border-radius:8px;padding:6px 14px;transition:border-color .2s,background .2s}',
      '.dw-btn:hover{border-color:var(--gold)}.dw-btn.primary{background:var(--gold);border-color:var(--gold);color:#fffaf0}.dw-btn.danger{background:var(--warn);border-color:var(--warn);color:#fffaf0}.dw-btn:disabled{opacity:.45;cursor:default}',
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
      '.dw-va-container{container:va-charts/inline-size}',
      '.dw-va-charts{display:grid;grid-template-columns:minmax(0,1fr);gap:18px;align-items:stretch}',
      '.dw-va-col{min-width:0;display:flex;flex-direction:column}',
      '.dw-va-col-plot{border-top:1px dashed var(--line);padding-top:12px}',
      '.dw-va-plot{display:block;width:100%;max-width:480px;aspect-ratio:208/228;margin:0;overflow:visible}',
      '.dw-va-wrap{position:relative;width:100%;max-width:480px;margin:4px auto 0}',
      '.dw-va-wrap .dw-va-plot{margin:0}',
      '.dw-va-frame{fill:color-mix(in srgb,var(--gold) 4%,transparent);stroke:var(--line);stroke-width:.006}',
      '.dw-va-axis{stroke:var(--line);stroke-width:.005;stroke-dasharray:.02 .02}',
      '.dw-va-guide{stroke:var(--ink);stroke-opacity:.32;stroke-width:.005;stroke-dasharray:.018 .018;pointer-events:none}',
      '.dw-va-quad{font:.065px var(--serif);fill:var(--soft);letter-spacing:.006px}',
      '.dw-va-path{stroke:var(--gold);stroke-width:.011;stroke-linecap:round;pointer-events:none}',
      '.dw-va-event{stroke:#fffaf0;stroke-width:.006;cursor:pointer;transition:opacity .12s;outline:none}',
      '.dw-va-event:hover,.dw-va-event:focus-visible{stroke:var(--ink);stroke-width:.012;outline:none}',
      '.dw-va-now-halo{fill:none;stroke:var(--ink);stroke-width:.009;stroke-opacity:.55;transform-box:fill-box;transform-origin:center;pointer-events:none}',
      '.dw-va-now-ring{fill:var(--dsw-alias-bg-base,#fffaf0);stroke:var(--ink);stroke-width:.011;cursor:pointer;outline:none}',
      '.dw-va-now-ring:hover,.dw-va-now-ring:focus-visible{stroke:var(--gold);outline:none}',
      '.dw-va-now-core{fill:var(--ink);pointer-events:none}',
      '.dw-va-now-label{font:.068px var(--serif);font-weight:600;fill:var(--ink);paint-order:stroke;stroke:var(--dsw-alias-bg-base,#fffaf0);stroke-width:.022;stroke-linejoin:round;pointer-events:none}',
      '@media (prefers-reduced-motion:no-preference){.dw-va-now-halo{animation:dw-va-pulse 2.2s ease-out infinite}}',
      '@keyframes dw-va-pulse{from{transform:scale(.95);opacity:.65}to{transform:scale(1.95);opacity:0}}',
      '.dw-va-legend{display:flex;flex-wrap:wrap;justify-content:center;gap:4px 12px;margin-top:8px;font-size:11.5px;color:var(--soft)}',
      '.dw-va-legend i{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px;vertical-align:-1px}',
      '.dw-va-legend i.dw-va-swatch-now{background:var(--ink);box-shadow:0 0 0 1.5px var(--dsw-alias-bg-base,#fffaf0),0 0 0 2.5px var(--ink)}',
      '.dw-va-subhead{margin:0;font:600 12px var(--serif);letter-spacing:.08em;color:var(--soft)}',
      '.dw-va-subhead-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 8px}',
      '.dw-va-zoom{display:inline-flex;align-items:center;gap:6px;font:11px var(--sans);color:var(--soft);font-variant-numeric:tabular-nums}',
      '.dw-va-mini-btn{border:1px solid var(--line);background:transparent;color:var(--soft);border-radius:6px;padding:1px 7px;font:inherit;font-size:11px;line-height:1.4;cursor:pointer}',
      '.dw-va-mini-btn:hover,.dw-va-mini-btn:focus-visible{color:var(--ink);border-color:var(--soft);outline:none}',
      '.dw-va-hint{margin:0 0 10px;font-size:11.5px;color:var(--soft)}',
      '.dw-va-voice-box{margin:0 0 12px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:color-mix(in srgb,var(--gold) 5%,transparent)}',
      '.dw-va-voice-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--soft);font-variant-numeric:tabular-nums}',
      '.dw-va-voice-head i{display:inline-block;width:8px;height:8px;border-radius:50%;flex:none}',
      '.dw-va-voice-head b{color:var(--ink);font-weight:600}',
      '.dw-va-voice-head .dw-va-mini-btn{margin-left:auto}',
      '.dw-va-voice-text{margin:6px 0 0;font:13px/1.6 var(--serif);color:var(--ink);white-space:pre-wrap;overflow-wrap:anywhere}',
      '.dw-va-line-wrap{position:relative;width:100%;margin-block:auto}',
      '@container va-charts (inline-size >= 680px){.dw-va-charts{grid-template-columns:minmax(0,1.06fr) minmax(300px,1fr);gap:20px}.dw-va-col-plot{border-top:0;padding-top:0;border-left:1px dashed var(--line);padding-inline-start:20px}.dw-va-wrap{max-width:none}.dw-va-plot{max-width:none}}',
      '.dw-va-line-svg{display:block;width:100%;height:auto;overflow:visible}',
      '.dw-va-line-svg.zoomed,.dw-va-plot.zoomed{cursor:grab;overflow:hidden}',
      '.dw-va-line-svg.zoomed.dragging,.dw-va-plot.zoomed.dragging{cursor:grabbing}',
      '.dw-va-grid{stroke:var(--line);stroke-width:1}',
      '.dw-va-zero{stroke:var(--soft);stroke-width:1;stroke-opacity:.5;stroke-dasharray:4 4}',
      '.dw-va-tick{font:10.5px ui-monospace,SFMono-Regular,Consolas,monospace;fill:var(--soft);font-variant-numeric:tabular-nums}',
      '.dw-va-series{fill:none;stroke:var(--gold);stroke-width:1.8;stroke-linejoin:round;stroke-linecap:round;pointer-events:none}',
      '.dw-va-line-dot{stroke:#fffaf0;stroke-width:1.4;pointer-events:none}',
      '.dw-va-line-sel,.dw-va-event-sel{fill:none;stroke:var(--ink);pointer-events:none}',
      '.dw-va-line-sel{stroke-width:2}',
      '.dw-va-line-now-ring{fill:var(--dsw-alias-bg-base,#fffaf0);stroke:var(--ink);stroke-width:1.8;pointer-events:none}',
      '.dw-va-line-now-core{fill:var(--ink);pointer-events:none}',
      '.dw-va-line-now-label{font:600 10.5px var(--serif);fill:var(--ink);paint-order:stroke;stroke:var(--dsw-alias-bg-base,#fffaf0);stroke-width:3;stroke-linejoin:round;pointer-events:none}',
      '.dw-va-hit{fill:transparent;cursor:pointer;outline:none}',
      '.dw-va-tip{position:absolute;z-index:5;pointer-events:none;transform:translate(-50%,-115%);min-width:140px;max-width:240px;padding:6px 9px;border-radius:8px;border:1px solid var(--line);background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-base,#fffaf0));color:var(--ink);box-shadow:0 8px 20px -8px color-mix(in srgb,#000 35%,transparent);font-size:11.5px;line-height:1.45;font-variant-numeric:tabular-nums;white-space:nowrap}',
      '.dw-va-tip.left{transform:translate(-8%,-115%)}.dw-va-tip.right{transform:translate(-92%,-115%)}.dw-va-tip.below{transform:translate(-50%,18%)}.dw-va-tip.left.below{transform:translate(-8%,18%)}.dw-va-tip.right.below{transform:translate(-92%,18%)}',
      '.dw-va-tip-head{display:flex;align-items:center;gap:6px;font-weight:600}',
      '.dw-va-tip-head i{display:inline-block;width:7px;height:7px;border-radius:50%;flex:none}',
      '.dw-va-tip-meta{color:var(--soft);font-size:10.5px}',
      '@media (prefers-reduced-motion:reduce){.dw *{animation:none!important;transition:none!important}}',
      // ── 手账风皮肤（只作用于世界控制台 .dw-page；全部功能、数据、按钮、JSX 原样保留） ──
      `
.dw-page{
  color-scheme:light;
  background-color:#fff5ef;
  background-image:
    radial-gradient(circle at 1px 1px, rgba(191,107,124,.10) 1px, transparent 1.3px),
    linear-gradient(180deg, rgba(255,255,255,.6), rgba(255,255,255,0) 260px),
    radial-gradient(1000px 560px at 100% -8%, #ffe1e1, transparent 60%),
    radial-gradient(820px 520px at -6% 108%, #ffe8d5, transparent 62%);
  background-size:18px 18px, auto, auto, auto;
  color:#4b2e36;
}
.dw-page .dw{
  --ink:#4a2d35;
  --soft:#956c75;
  --gold:#a93a5b;
  --line:rgba(161,73,97,.22);
  --paper:#fffdfb;
  --glow:rgba(255,199,209,.52);
  --warn:#b64646;
  --serif:"STKaiti","KaiTi","Kaiti SC","Noto Serif SC","Songti SC","STSong","SimSun",serif;
  --dsw-alias-bg-base:#fffdfb;
  --dsw-alias-bg-layer-2:#fff9f4;
  max-width:980px;
  gap:20px;
}
.dw-page .dw-head{
  border:1px solid rgba(168,78,102,.25);
  border-radius:20px;
  padding:24px 24px 18px;
  background:
    radial-gradient(120% 150% at 100% 0%, rgba(255,203,213,.62), transparent 58%),
    linear-gradient(180deg, rgba(255,255,255,.7), rgba(255,247,243,.94));
  box-shadow:0 4px 0 rgba(197,131,143,.16), 0 18px 34px -24px rgba(116,45,62,.5);
  overflow:visible;
}
.dw-page .dw-head::before{
  content:""; position:absolute; left:28px; top:-10px; width:104px; height:24px;
  background:repeating-linear-gradient(135deg, rgba(255,255,255,.55) 0 5px, rgba(255,204,213,.78) 5px 10px);
  border-left:1px solid rgba(255,255,255,.65); border-right:1px solid rgba(255,255,255,.65);
  box-shadow:0 3px 8px rgba(124,65,80,.16);
  transform:rotate(-3deg); pointer-events:none;
}
.dw-page .dw-head::after{
  content:"世界手账"; position:absolute; left:auto; right:24px; top:12px; bottom:auto;
  width:58px; height:58px; display:flex; align-items:center; justify-content:center;
  border:1.5px solid rgba(168,58,91,.32); border-radius:50%;
  color:rgba(168,58,91,.46); font:700 11px/1.25 var(--serif); letter-spacing:.08em; text-align:center;
  transform:rotate(-9deg); pointer-events:none; opacity:.85;
  background:radial-gradient(circle at 50% 50%, transparent 0 23px, rgba(168,58,91,.05) 24px 100%);
}
.dw-page .dw-title small{color:#b37786;letter-spacing:.2em;font-weight:600}
.dw-page .dw-title h2{
  font-family:var(--serif); font-weight:700; font-size:28px; letter-spacing:.08em;
  color:#8c304d; text-shadow:0 1px 0 rgba(255,255,255,.85);
}
.dw-page .dw-state{color:#966b76}
.dw-page .dw-dot{background:#c18291}
.dw-page .dw-on .dw-dot{background:#a93a5b}
.dw-page .dw-power{
  background:linear-gradient(180deg,#b84a6b,#993354);
  border-color:#993354; color:#fffaf7; letter-spacing:.16em;
  box-shadow:0 4px 0 rgba(122,35,61,.22), 0 10px 20px -10px rgba(137,43,72,.7);
}
.dw-page .dw-power:hover{
  background:linear-gradient(180deg,#c25575,#a53c5d);
  box-shadow:0 5px 0 rgba(122,35,61,.22), 0 12px 22px -10px rgba(137,43,72,.7);
}
.dw-page .dw-power.stop{background:#fffaf7;color:#8c304d;border-color:rgba(168,58,91,.35);box-shadow:none}
.dw-page .dw-power.stop:hover{border-color:#b64646;color:#b64646}
.dw-page .dw-ghost{border-radius:999px;border-color:rgba(168,58,91,.26);background:#fffaf7;color:#8c5867}
.dw-page .dw-ghost:hover,.dw-page .dw-ghost.on{border-color:#a93a5b;color:#8c304d;background:#fff0f1}
.dw-page .dw-tabs{
  border-bottom:1px dashed rgba(168,58,91,.32); gap:6px; padding:2px 8px 0; align-items:flex-end;
}
.dw-page .dw-tab{
  border:1px solid rgba(168,58,91,.2); border-bottom:0; border-radius:12px 12px 0 0;
  padding:8px 14px 9px; letter-spacing:.1em; color:#976c78;
  background:linear-gradient(180deg,#fffaf7,#ffefed);
  transition:background .2s,color .2s,transform .15s;
}
.dw-page .dw-tab:hover{color:#8c304d;background:#fff0f2;transform:translateY(-1px)}
.dw-page .dw-tab.on{
  color:#fffaf7; background:linear-gradient(180deg,#b64a6b,#9b3455);
  border-color:#9b3455; box-shadow:inset 0 -2px 0 rgba(255,255,255,.16);
}
.dw-page .dw-tab.on:after{display:none}
.dw-page .dw-card{
  position:relative; border:1px solid rgba(168,78,102,.2); border-radius:18px;
  padding:16px 18px 16px 24px;
  background-color:#fffaf7;
  background-image:
    radial-gradient(circle at 9px 16px, #f1ced2 0 2.4px, transparent 3px),
    linear-gradient(180deg, rgba(255,255,255,.72), rgba(255,246,242,.92));
  background-size:100% 24px, auto;
  box-shadow:0 3px 0 rgba(190,124,137,.14), 0 14px 28px -24px rgba(110,45,60,.55);
}
.dw-page .dw-card::before{
  content:""; position:absolute; left:26px; top:-8px; width:58px; height:17px;
  background:repeating-linear-gradient(135deg, rgba(255,255,255,.58) 0 4px, rgba(255,212,219,.85) 4px 8px);
  box-shadow:0 2px 5px rgba(120,70,80,.13);
  transform:rotate(-2.5deg); pointer-events:none; opacity:.9;
}
.dw-page .dw-card h4{
  color:#8c304d; font-size:14px; letter-spacing:.1em; font-weight:700;
}
.dw-page .dw-card h4:before{width:16px;height:2px;border-radius:2px;background:#b24b6b}
.dw-page .dw-newworld{border-top-color:rgba(168,58,91,.28)}
.dw-page .dw-turn{border-top-color:rgba(168,58,91,.16)}
.dw-page .dw-layer{border-bottom-color:rgba(168,58,91,.22)}
.dw-page .dw-layer label{color:#7e3d51}
.dw-page .dw-quote{border-left-color:#b24b6b;color:#5a3a43}
.dw-page .dw-steps li:before{color:#a93a5b;border-color:#b24b6b}
.dw-page .dw-welcome h3{color:#8c304d;letter-spacing:.08em}
.dw-page .dw-room{border-radius:14px;border-color:rgba(168,58,91,.24)}
.dw-page .dw-btn{
  border-radius:10px; border-color:rgba(168,58,91,.28); background:#fffaf7; color:#7a3b4d;
}
.dw-page .dw-btn:hover{border-color:#a93a5b;background:#fff1f3}
.dw-page .dw-btn.primary{
  background:linear-gradient(180deg,#b64a6b,#9b3455); border-color:#9b3455; color:#fffaf7;
  box-shadow:0 3px 0 rgba(122,35,61,.18);
}
.dw-page .dw-btn.primary:hover{background:linear-gradient(180deg,#c25575,#a53c5d)}
.dw-page .dw-seg{border-color:rgba(168,58,91,.26);border-radius:10px}
.dw-page .dw-seg button{border-left-color:rgba(168,58,91,.22);color:#7a3b4d}
.dw-page .dw-seg button:hover{background:#fff0f2}
.dw-page .dw-seg button.on{background:linear-gradient(180deg,#b64a6b,#9b3455);color:#fffaf7}
.dw-page .dw-seg button{background:#fffdfb}
.dw-page .dw textarea,.dw-page .dw input[type=text],.dw-page .dw input[type=number],.dw-page .dw input:not([type]){
  background:#fffdfb; border-color:rgba(168,58,91,.22); border-radius:10px; color:#4a2d35;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.7);
}
.dw-page .dw textarea:focus,.dw-page .dw input[type=text]:focus,.dw-page .dw input[type=number]:focus{
  border-color:#a93a5b; box-shadow:0 0 0 3px rgba(255,198,210,.68);
}
.dw-page .dw input.dw-name{color:#8c304d}
.dw-page .dw select.dw-world-select{
  background:#fffaf7; border-color:rgba(168,58,91,.26); color:#6f3a49; border-radius:12px;
}
.dw-page .dw select.dw-world-select:hover,.dw-page .dw select.dw-world-select:open{background:#fff1f3;border-color:#a93a5b}
.dw-page .dw select.dw-world-select::picker(select){background:#fffaf7;border-color:rgba(168,58,91,.28);color:#4a2d35;border-radius:14px}
.dw-page .dw select.dw-world-select option{background:#fffaf7;color:#4a2d35}
.dw-page .dw select.dw-world-select option:hover,.dw-page .dw select.dw-world-select option:focus-visible{background:#ffe6ea}
.dw-page .dw select.dw-world-select option:checked{background:#fbdde2;color:#8c304d}
.dw-page .dw select{background:#fffaf7;border-color:rgba(168,58,91,.22);border-radius:8px;color:#4a2d35}
.dw-page .dw select option{background:#fffaf7;color:#4a2d35}
.dw-page .dw-bar{background:linear-gradient(transparent,#fff8f2 40%)}
.dw-page .dw-preview{
  background:#fffaf7; border:1px dashed rgba(168,58,91,.26); border-radius:12px; padding:10px 12px;
}
.dw-page .dw-code{background:#fffaf7;border:1px solid rgba(168,58,91,.2);border-radius:12px;padding:10px 12px}
.dw-page .dw-chip{border-color:rgba(168,58,91,.28);color:#8c5867;background:#fffaf7}
.dw-page .dw-va-voice-box{background:rgba(255,230,235,.55);border-color:rgba(168,58,91,.22)}
.dw-page .dw-va-subhead,.dw-page .dw-va-hint,.dw-page .dw-va-legend{color:#956c75}
.dw-page .dw-va-plot .dw-va-frame{fill:rgba(255,230,235,.5);stroke:rgba(168,58,91,.22)}
.dw-page .dw-va-zero{stroke:#a93a5b;stroke-opacity:.4}
.dw-page .dw-va-series,.dw-page .dw-va-path{stroke:#a93a5b}
.dw-page .dw-va-event{stroke:#fffaf7}
.dw-page .dw-va-now-ring,.dw-page .dw-va-line-now-ring{stroke:#a93a5b}
.dw-page .dw-va-line-now-label,.dw-page .dw-va-now-label{stroke:#fffdfb;fill:#8c304d}
.dw-page .dw-va-event:hover,.dw-page .dw-va-event:focus-visible{stroke:#8c304d}
.dw-page .dw-va-mini-btn{background:#fffaf7;border-color:rgba(168,58,91,.26);color:#8c5867}
.dw-page .dw-va-mini-btn:hover{color:#8c304d;border-color:#a93a5b}
.dw-page ::selection{background:#ffd2dc;color:#5a2636}
      `,
      // ── 控制台全屏展示层（只加外壳/工具条；手账皮、标签页、功能、数据不动） ──
      `
.dw-page .dw-present-tools{
  display:flex; flex-wrap:nowrap; justify-content:flex-end; align-items:center; gap:8px;
  position:relative; z-index:4; min-height:34px; margin:-12px 0 2px;
  max-width:calc(100vw - 20px); box-sizing:border-box;
}
.dw-page .dw-present-tools button{
  flex:0 0 auto;
  font:600 12px/1.2 var(--serif); letter-spacing:.08em; white-space:nowrap;
  border:1px solid rgba(168,58,91,.28); background:#fffaf7; color:#7a3b4d;
  border-radius:999px; padding:7px 14px; cursor:pointer;
  box-shadow:0 2px 0 rgba(190,124,137,.14); transition:background .18s,border-color .18s,color .18s;
}
.dw-page .dw-present-tools button:hover{background:#fff0f2;border-color:#a93a5b;color:#8c304d}
.dw-page .dw-present-tools button:focus-visible{outline:2px solid #a93a5b;outline-offset:2px}
.dw-page .dw-present-tools button.dw-present-x{width:34px;height:34px;padding:0;font-size:20px;line-height:1;border-radius:50%}
.dw-page.dw-present{
  position:fixed!important; inset:0!important; z-index:2147483000!important;
  width:100vw!important; height:100dvh!important; max-width:none!important;
  margin:0!important; overflow:hidden!important; overscroll-behavior:contain;
  display:flex; flex-direction:column;
  padding:60px clamp(16px,4vw,48px) 48px!important;
  padding-inline-start:clamp(16px,4vw,48px)!important;
  border-radius:0!important; background-color:#fff5ef;
}
.dw-page.dw-present .dw-present-tools{
  position:fixed; top:14px; right:16px; z-index:2147483002; margin:0;
}
.dw-page.dw-present .dw{max-width:1040px;margin:0 auto}
@media(max-width:620px){
  .dw-page .dw-present-tools{margin:-8px 0 2px}
  .dw-page.dw-present{padding:56px 14px 36px!important;padding-inline-start:14px!important}
  .dw-page.dw-present .dw-present-tools{top:10px;right:10px}
}
      `,
      // ── 手账大标签 / 页内小切换 / 每页固定一屏、内容局部滚动 ──
      `
.dw-page{height:100%!important;overflow:hidden!important;display:flex;flex-direction:column}
.dw-settings-root{flex:1;min-height:0;display:flex;flex-direction:column}
.dw-page .dw{height:100%;min-height:0;flex:1 1 auto;display:flex;flex-direction:column;gap:12px;max-width:1080px;margin:0 auto;width:100%}
.dw-page .dw-head,.dw-page .dw-bigtags,.dw-page .dw-subtabs{flex:0 0 auto}
.dw-page .dw-content{flex:1 1 auto;min-height:0;min-width:0;overflow-y:auto;overflow-x:hidden;padding:6px 4px 24px 2px;scrollbar-gutter:stable;overscroll-behavior:contain}

.dw-page nav.dw-bigtags{
  display:flex;flex-wrap:nowrap;align-items:flex-end;gap:8px;
  min-width:0;max-width:100%;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;
  padding:10px 8px 10px;border-bottom:1px dashed rgba(168,58,91,.34);
  scrollbar-width:thin;scrollbar-color:rgba(168,58,91,.34) transparent;
  -webkit-overflow-scrolling:touch;
}
.dw-page nav.dw-bigtags::-webkit-scrollbar{height:6px}
.dw-page nav.dw-bigtags::-webkit-scrollbar-track{background:transparent}
.dw-page nav.dw-bigtags::-webkit-scrollbar-thumb{background:rgba(168,58,91,.28);border-radius:99px}

.dw-page button.dw-bigtag{
  position:relative;flex:0 0 auto;display:inline-flex;align-items:center;gap:7px;
  font:inherit;color:#8c5867;white-space:nowrap;cursor:pointer;
  padding:8px 13px 8px 9px;border-radius:15px 15px 11px 11px;
  border:1px solid rgba(168,58,91,.24);
  background:linear-gradient(180deg,#fffefc 0%,#fff4ee 62%,#ffeae4 100%);
  box-shadow:0 3px 0 rgba(190,124,137,.16),0 10px 18px -13px rgba(110,45,60,.6),inset 0 1px 0 rgba(255,255,255,.95);
  transition:transform .16s ease,box-shadow .18s ease,background .18s ease,color .18s ease,border-color .18s ease;
}
.dw-page button.dw-bigtag:hover{
  transform:translateY(-2px);color:#8c304d;border-color:rgba(168,58,91,.42);
  background:linear-gradient(180deg,#ffffff 0%,#fff6f1 62%,#ffece7 100%);
  box-shadow:0 5px 0 rgba(190,124,137,.14),0 15px 22px -13px rgba(110,45,60,.55),inset 0 1px 0 rgba(255,255,255,1);
}
.dw-page button.dw-bigtag:active{transform:translateY(0)}
.dw-page button.dw-bigtag:focus-visible{outline:2px solid #a93a5b;outline-offset:2px}
.dw-page button.dw-bigtag.on{
  color:#fffaf7;border-color:#93304f;
  background:linear-gradient(180deg,#c25876 0%,#a83e60 52%,#8d2c4b 100%);
  box-shadow:0 4px 0 rgba(122,35,61,.26),0 13px 20px -10px rgba(120,35,60,.6),inset 0 1px 0 rgba(255,255,255,.32),inset 0 -2px 0 rgba(90,20,42,.2);
  transform:translateY(-1px);
}
.dw-page button.dw-bigtag.on:hover{
  color:#fffaf7;border-color:#93304f;
  background:linear-gradient(180deg,#cd6583 0%,#b14566 52%,#973251 100%);
  transform:translateY(-2px);
}
.dw-page .dw-bigtag-ic{
  display:inline-flex;align-items:center;justify-content:center;flex:none;width:25px;height:25px;border-radius:9px;
  background:rgba(168,58,91,.08);color:#a93a5b;
  transition:background .18s ease,color .18s ease;
}
.dw-page .dw-bigtag-ic svg{display:block;width:17px;height:17px}
.dw-page button.dw-bigtag.on .dw-bigtag-ic{background:rgba(255,250,247,.2);color:#fffaf7}
.dw-page button.dw-bigtag b{font:700 15px/1.15 var(--serif);letter-spacing:.1em}
.dw-page button.dw-bigtag small{
  font:600 10px/1.2 var(--serif);letter-spacing:.06em;color:#ad7684;
  padding:2px 6px;border-radius:999px;background:rgba(255,255,255,.66);border:1px solid rgba(168,58,91,.16);
}
.dw-page button.dw-bigtag.on small{color:#fff1f3;background:rgba(255,255,255,.18);border-color:rgba(255,255,255,.3)}

.dw-page nav.dw-subtabs{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:0 4px;min-height:0}
.dw-page button.dw-subtab{
  position:relative;font:600 12.5px/1.2 var(--serif);letter-spacing:.1em;white-space:nowrap;cursor:pointer;
  color:#8c5867;background:#fffaf7;border:1px solid rgba(168,58,91,.2);border-radius:999px;
  padding:6px 14px 8px;transition:background .18s ease,border-color .18s ease,color .18s ease,box-shadow .18s ease;
}
.dw-page button.dw-subtab:hover{background:#fff0f2;border-color:rgba(168,58,91,.42);color:#8c304d}
.dw-page button.dw-subtab:focus-visible{outline:2px solid #a93a5b;outline-offset:2px}
.dw-page button.dw-subtab.on{
  background:#ffe6ea;color:#8c304d;border-color:rgba(168,58,91,.42);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.8),0 2px 0 rgba(190,124,137,.14);
}
.dw-page button.dw-subtab.on::after{
  content:"";position:absolute;left:14px;right:14px;bottom:3px;height:2px;border-radius:2px;background:#b24b6b;opacity:.85;
}
@media(max-width:620px){
  .dw-page button.dw-bigtag{padding:7px 10px 7px 8px;gap:5px}
  .dw-page button.dw-bigtag b{font-size:14px}
  .dw-page .dw-bigtag-ic{width:22px;height:22px}
  .dw-page .dw-content{padding-right:2px}
}
      `,
      "/* DW_PAGE_CSS_MERGED */\n/* ==== pages-a.css ==== */\n/* ==========================================================================\n   世界控制台 · 页内适配 A（概览 / 小屋 / 相册）\n   仅作用于 .dw-page 内的 .dw-content[data-dw-tab=\"overview|room|photos\"]。\n   不依赖新造类名，只使用现有的 .dw-pane/.dw-grid/.dw-card/.dw-setting/\n   .dw-turns/.dw-room 等结构；不改数据、按钮或交互。\n   ========================================================================== */\n\n/* ==========================================================================\n   一、概览（overview）\n   两列紧凑卡片网格；标题/表单/按钮收紧；外层 .dw-content 是唯一总滚动区，\n   只有「今日花费」的对话列表另设局部滚动，避免整页出现大量嵌套滚动条。\n   ========================================================================== */\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] {\n  min-width: 0;\n  min-height: 0;\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-pane {\n  gap: 10px;\n  min-width: 0;\n  padding-top: 2px;\n  padding-bottom: 6px;\n}\n\n/* 两列紧凑网格：宽屏两列，窄屏（<=760px）单列；不会在三列时挤坏表单。 */\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-grid {\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n  gap: 10px;\n  align-items: start;\n  min-width: 0;\n}\n\n/* 卡片：压紧内边距、字号和标题，保留手账纸胶带与点击区域。 */\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card {\n  min-width: 0;\n  padding: 12px 14px 12px 20px;\n  border-radius: 15px;\n  font-size: 12.5px;\n  line-height: 1.55;\n  overflow-wrap: break-word;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card h4 {\n  margin: 0 0 6px;\n  gap: 6px;\n  font-size: 12.5px;\n  line-height: 1.3;\n  letter-spacing: .08em;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card > :last-child {\n  margin-bottom: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-big {\n  font-size: 18px;\n  line-height: 1.2;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-muted {\n  font-size: 12px;\n  line-height: 1.55;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-quote {\n  margin-top: 6px;\n  padding: 1px 0 1px 8px;\n  font-size: 12.5px;\n  line-height: 1.55;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-kv {\n  gap: 2px 10px;\n  font-size: 12.5px;\n}\n\n/* 未入住时的欢迎卡 */\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-welcome {\n  padding: 14px 10px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-welcome h3 {\n  margin: 0 0 6px;\n  font-size: 18px;\n  line-height: 1.3;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-steps {\n  gap: 4px;\n  margin-top: 8px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-steps li {\n  gap: 7px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-steps li:before {\n  width: 18px;\n  height: 18px;\n  font-size: 11px;\n}\n\n/* 表单与工具条：紧凑但不低于 32px 点击高度。 */\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-setting {\n  gap: 6px 8px;\n  margin-top: 6px;\n  align-items: center;\n  min-width: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card label.dw-setting {\n  cursor: pointer;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"time\"], select, textarea) {\n  padding: 5px 8px;\n  min-height: 32px;\n  font-size: 12.5px;\n  line-height: 1.45;\n  border-radius: 8px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card textarea {\n  min-height: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-btn {\n  min-height: 32px;\n  padding: 5px 11px;\n  font-size: 12.5px;\n  line-height: 1.35;\n  border-radius: 10px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-seg button {\n  min-height: 30px;\n  padding: 4px 10px;\n  font-size: 12px;\n  line-height: 1.3;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-setting input[type=\"checkbox\"] {\n  width: 16px;\n  height: 16px;\n  margin: 0;\n  accent-color: var(--gold);\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-block-limits {\n  gap: 6px 8px;\n  margin-top: 6px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-block-limits label {\n  gap: 3px;\n  font-size: 11.5px;\n  line-height: 1.45;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-block-limits input {\n  padding: 4px 7px;\n  min-height: 30px;\n  font-size: 12px;\n}\n\n/* 今日花费：对话最多一页 3 条；万一内容仍长，只在列表内滚动并把翻页条吸底。 */\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-turns {\n  margin-top: 8px;\n  max-height: clamp(170px, 34dvh, 300px);\n  overflow-x: hidden;\n  overflow-y: auto;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n  padding-right: 4px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-turn {\n  padding: 4px 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-turn-top {\n  gap: 2px 8px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-turn-what {\n  margin-top: 1px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-turns-head {\n  font-size: 11px;\n  line-height: 1.45;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-turn-tools {\n  font-size: 11px;\n  line-height: 1.45;\n}\n\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-turns > .dw-setting {\n  position: sticky;\n  bottom: 0;\n  z-index: 2;\n  margin-top: 6px;\n  padding: 6px 0 3px;\n  border-top: 1px dashed var(--line);\n  background: #fffaf7;\n}\n\n/* ==========================================================================\n   二、小屋（room）\n   主视角 iframe 随视口高度收缩，最小 300px；页面保持一屏，控件紧贴其下，\n   只有 .dw-content 在需要时局部滚动；全屏时解除高度限制。\n   ========================================================================== */\n\n.dw-page .dw-content[data-dw-tab=\"room\"] {\n  min-width: 0;\n  min-height: 0;\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n\n.dw-page .dw-content[data-dw-tab=\"room\"] .dw-pane {\n  gap: 8px;\n  min-width: 0;\n  padding-top: 2px;\n  padding-bottom: 6px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"room\"] .dw-room {\n  display: block;\n  flex: 0 0 auto;\n  width: 100%;\n  height: clamp(300px, calc(100dvh - 340px), 62dvh);\n  min-height: 300px;\n  max-height: calc(100dvh - 320px);\n  aspect-ratio: auto;\n  border-radius: 14px;\n  background: #F7EEE2;\n}\n\n/* 全屏必须铺满，不能被上面的高度限制框住。 */\n.dw-page .dw-content[data-dw-tab=\"room\"] .dw-room:fullscreen {\n  width: 100vw;\n  height: 100dvh;\n  min-height: 0;\n  max-height: none;\n  border: 0;\n  border-radius: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"room\"] .dw-pane > .dw-setting {\n  margin-top: 6px;\n  gap: 6px 8px;\n  align-items: center;\n  min-width: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"room\"] .dw-room + .dw-setting {\n  margin-top: 2px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"room\"] .dw-btn {\n  min-height: 34px;\n  padding: 6px 13px;\n  font-size: 12.5px;\n  line-height: 1.35;\n}\n\n.dw-page .dw-content[data-dw-tab=\"room\"] .dw-muted {\n  font-size: 12.5px;\n  line-height: 1.55;\n}\n\n/* 卸载确认的长句换行占满一行，确认/取消按钮留在下一行可点。 */\n.dw-page .dw-content[data-dw-tab=\"room\"] .dw-setting > .dw-bad {\n  flex: 1 1 100%;\n  min-width: 0;\n  overflow-wrap: anywhere;\n  line-height: 1.55;\n}\n\n.dw-page .dw-content[data-dw-tab=\"room\"] .dw-setting > .dw-seg {\n  max-width: 100%;\n}\n\n/* ==========================================================================\n   三、相册（photos）\n   保留原有逐条「查看照片」结构：卡片/行距压紧，展开的图片按视口封顶，\n   翻页工具条留在正常文档流中；长列表由 .dw-content 统一局部滚动。\n   ========================================================================== */\n\n.dw-page .dw-content[data-dw-tab=\"photos\"] {\n  min-width: 0;\n  min-height: 0;\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n\n.dw-page .dw-content[data-dw-tab=\"photos\"] .dw-pane {\n  gap: 8px;\n  min-width: 0;\n  padding-top: 2px;\n  padding-bottom: 6px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"photos\"] .dw-card {\n  min-width: 0;\n  padding: 12px 16px 13px 20px;\n  border-radius: 16px;\n  font-size: 12.5px;\n  line-height: 1.55;\n  overflow-wrap: break-word;\n}\n\n.dw-page .dw-content[data-dw-tab=\"photos\"] .dw-card h4 {\n  margin: 0 0 6px;\n  gap: 6px;\n  font-size: 13.5px;\n  line-height: 1.3;\n  letter-spacing: .08em;\n}\n\n.dw-page .dw-content[data-dw-tab=\"photos\"] .dw-card > .dw-muted {\n  font-size: 12px;\n  line-height: 1.55;\n}\n\n/* 每条收藏与底部分页都是 .dw-setting；以虚线分隔，保持按钮在流内不被遮挡。 */\n.dw-page .dw-content[data-dw-tab=\"photos\"] .dw-card > .dw-setting {\n  margin-top: 0;\n  padding: 8px 0;\n  gap: 6px 10px;\n  align-items: center;\n  min-width: 0;\n  border-top: 1px dashed var(--line);\n}\n\n.dw-page .dw-content[data-dw-tab=\"photos\"] .dw-card > .dw-setting > span:first-child {\n  min-width: 0;\n  overflow-wrap: anywhere;\n}\n\n.dw-page .dw-content[data-dw-tab=\"photos\"] .dw-card > .dw-setting:has(> img) {\n  align-items: flex-start;\n  padding-bottom: 11px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"photos\"] .dw-btn {\n  min-height: 34px;\n  padding: 6px 13px;\n  font-size: 12.5px;\n  line-height: 1.35;\n  border-radius: 10px;\n}\n\n/* 展开的照片：宽度不铺满整张卡片；高度按视口封顶，压过组件内的 480px 内联值。 */\n.dw-page .dw-content[data-dw-tab=\"photos\"] img {\n  display: block;\n  width: auto;\n  max-width: min(100%, 760px);\n  height: auto;\n  max-height: min(480px, 58dvh) !important;\n  margin: 8px auto 2px;\n  object-fit: contain;\n  border: 1px solid var(--line);\n  border-radius: 10px;\n  background: #fffaf7;\n}\n\n/* 底部翻页条：与照片行区分开，按钮保留原来的 34px 点击高度。 */\n.dw-page .dw-content[data-dw-tab=\"photos\"] .dw-card > .dw-setting:last-child {\n  margin-top: 2px;\n  padding: 10px 0 2px;\n  gap: 8px;\n  font-size: 12px;\n}\n\n/* ==========================================================================\n   四、窄屏：保持单列和足够点击高度（嵌套页签/标题区由 host 外壳负责）。\n   ========================================================================== */\n\n@media (max-width: 760px) {\n  .dw-page .dw-content[data-dw-tab=\"overview\"] .dw-grid {\n    grid-template-columns: minmax(0, 1fr);\n  }\n}\n\n@media (max-width: 680px) {\n  .dw-page .dw-content[data-dw-tab=\"overview\"] .dw-pane {\n    gap: 8px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"overview\"] .dw-grid {\n    gap: 8px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card {\n    padding: 11px 11px 11px 16px;\n    border-radius: 14px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-btn {\n    min-height: 36px;\n    padding: 6px 12px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"time\"], select) {\n    min-height: 36px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-seg button {\n    min-height: 34px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"room\"] .dw-pane {\n    gap: 7px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"room\"] .dw-btn {\n    min-height: 36px;\n    padding: 6px 12px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"photos\"] .dw-card {\n    padding: 11px 11px 12px 16px;\n    border-radius: 14px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"photos\"] .dw-card > .dw-setting {\n    gap: 6px 8px;\n    padding: 8px 0;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"photos\"] .dw-btn {\n    min-height: 36px;\n    padding: 6px 12px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"photos\"] .dw-card > .dw-setting:last-child {\n    padding: 10px 0 2px;\n  }\n}\n\n\n/* ==== pages-b.css ==== */\n/* ═══════════════════════════════════════════════════════════════════════════\n   ②-B 页内适配 · 人设（persona）/ 世界提示词（prompt）\n   作用域：全部规则以 .dw-page .dw-content[data-dw-tab=\"persona|prompt\"] 开头。\n   只写 CSS；不改 DOM / 数据 / 按钮逻辑。\n   ═══════════════════════════════════════════════════════════════════════════ */\n\n/* ── 0. 两页共同：内容区锁进固定一屏，交给内部自己滚 ───────────────────── */\n.dw-page .dw-content[data-dw-tab=\"persona\"],\n.dw-page .dw-content[data-dw-tab=\"prompt\"] {\n  display: flex;\n  flex-direction: column;\n  min-height: 0;\n  overflow: hidden;\n  padding-bottom: 0;\n  scrollbar-gutter: auto;\n  overscroll-behavior: contain;\n}\n\n.dw-page .dw-content[data-dw-tab=\"persona\"] > .dw-pane,\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane {\n  flex: 1 1 0;\n  min-height: 0;\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  overflow: hidden;\n}\n\n/* ── 1. 两页顶部 HomeApply 卡：压成紧凑工具条，给正文让高度 ────────────── */\n.dw-page .dw-content[data-dw-tab=\"persona\"] > .dw-pane > .dw-card,\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-card {\n  flex: 0 0 auto;\n  padding: 7px 12px 8px 20px;\n  border-radius: 13px;\n  box-shadow: 0 2px 0 rgba(190, 124, 137, .12);\n}\n.dw-page .dw-content[data-dw-tab=\"persona\"] > .dw-pane > .dw-card > h4,\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-card > h4 {\n  margin-bottom: 2px;\n  font-size: 12.5px;\n}\n.dw-page .dw-content[data-dw-tab=\"persona\"] > .dw-pane > .dw-card > .dw-muted,\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-card > .dw-muted {\n  font-size: 11px;\n  line-height: 1.4;\n}\n.dw-page .dw-content[data-dw-tab=\"persona\"] > .dw-pane > .dw-card > .dw-setting,\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-card > .dw-setting {\n  margin-top: 3px;\n  gap: 6px;\n  font-size: 11.5px;\n}\n.dw-page .dw-content[data-dw-tab=\"persona\"] > .dw-pane > .dw-card > .dw-setting > .dw-btn,\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-card > .dw-setting > .dw-btn {\n  padding: 4px 10px;\n  font-size: 12px;\n}\n.dw-page .dw-content[data-dw-tab=\"persona\"] > .dw-pane > .dw-card > .dw-setting > span,\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-card > .dw-setting > span {\n  min-width: 0;\n  line-height: 1.35;\n  font-size: 11px;\n}\n\n/* ── 2. 人设页：编辑列 / 预览列各占一列，列内滚动；保存条固定在底部 ──── */\n.dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) {\n  flex: 1 1 0;\n  min-height: 0;\n  display: grid;\n  grid-template-columns: minmax(0, 1.08fr) minmax(0, .92fr);\n  grid-template-rows: minmax(0, 1fr) auto;\n  column-gap: 12px;\n  row-gap: 7px;\n  align-items: stretch;\n  overflow: hidden;\n}\n\n/* 编辑列（6 层表单）：整卡内部滚动，不撑破一屏 */\n.dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) > .dw-card:has(.dw-layer) {\n  grid-column: 1;\n  grid-row: 1;\n  min-width: 0;\n  min-height: 0;\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n  padding: 11px 13px 9px 19px;\n}\n.dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) > .dw-card:has(.dw-layer) > h4 {\n  margin-bottom: 3px;\n}\n.dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) > .dw-card:has(.dw-layer) > .dw-muted {\n  font-size: 11px;\n  line-height: 1.5;\n  margin-bottom: 3px;\n}\n\n/* 6 层：label / 控件 / 提示收紧；textarea 保留 rows 高度，自身可滚、可纵向拉大 */\n.dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) .dw-layer {\n  grid-template-columns: 72px minmax(0, 1fr);\n  gap: 2px 10px;\n  padding: 7px 0;\n}\n.dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) .dw-layer label {\n  font-size: 12.5px;\n  line-height: 1.4;\n  padding-top: 5px;\n}\n.dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) .dw-layer small {\n  font-size: 10.5px;\n  line-height: 1.45;\n  margin-top: 1px;\n}\n.dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) .dw-layer input.dw-name {\n  font-size: 15px;\n  padding: 5px 8px;\n  line-height: 1.4;\n}\n.dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) .dw-layer textarea {\n  min-height: 40px;\n  padding: 5px 8px;\n  font-size: 12.5px;\n  line-height: 1.55;\n}\n\n/* 预览列：卡片高度跟随网格，pre 填满剩余并自己滚 */\n.dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) > .dw-card:not(:has(.dw-layer)) {\n  grid-column: 2;\n  grid-row: 1;\n  min-width: 0;\n  min-height: 0;\n  display: flex;\n  flex-direction: column;\n  padding: 11px 13px 12px 19px;\n}\n.dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) > .dw-card:not(:has(.dw-layer)) > h4 {\n  flex: 0 0 auto;\n  margin-bottom: 6px;\n}\n.dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) > .dw-card:not(:has(.dw-layer)) > .dw-preview {\n  flex: 1 1 0;\n  min-height: 0;\n  max-height: none;\n  margin: 0;\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  padding: 8px 10px;\n  font-size: 12.5px;\n  line-height: 1.6;\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n\n/* 保存条：占网格末行，始终可见、可点 */\n.dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) > .dw-bar {\n  grid-column: 1 / -1;\n  grid-row: 2;\n  position: static;\n  margin: 0;\n  min-height: 0;\n  padding: 6px 2px 4px;\n  gap: 8px;\n  font-size: 12px;\n  border-top: 1px dashed rgba(168, 58, 91, .28);\n  background: linear-gradient(180deg, rgba(255, 248, 242, 0), #fff8f2 45%);\n}\n.dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) > .dw-bar > .dw-btn {\n  padding: 5px 14px;\n}\n.dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) > .dw-bar > span {\n  flex: 1 1 160px;\n  min-width: 0;\n  font-size: 11.5px;\n  line-height: 1.4;\n}\n\n/* ── 3. 世界提示词页：上限表单压紧，长预览（pre / textarea）自身滚动 ─── */\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane {\n  flex: 1 1 0;\n  min-height: 0;\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  overflow: hidden;\n}\n\n/* PromptEditor 卡片：填满剩余高度；表单/说明始终可操作 */\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane > .dw-card {\n  flex: 1 1 0;\n  min-width: 0;\n  min-height: 0;\n  display: flex;\n  flex-direction: column;\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  padding: 11px 14px 12px 21px;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane > .dw-card > * {\n  flex: 0 0 auto;\n  min-width: 0;\n}\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane > .dw-card > h4 {\n  margin-bottom: 4px;\n}\n\n/* 两行注入上限表单：更紧凑；label / input / 保存按钮原样保留 */\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane > .dw-card > .dw-setting {\n  margin-top: 3px;\n  gap: 6px;\n  align-items: center;\n  font-size: 12px;\n}\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane > .dw-card > .dw-setting > label {\n  flex: 0 0 auto;\n  font-size: 12px;\n  white-space: nowrap;\n}\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane > .dw-card > .dw-setting > input[type=\"text\"] {\n  flex: 0 1 120px;\n  width: 112px;\n  max-width: 150px;\n  padding: 5px 8px;\n  font-size: 12px;\n}\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane > .dw-card > .dw-setting > .dw-btn {\n  padding: 4px 10px;\n  font-size: 12px;\n}\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane > .dw-card > [role=\"status\"] {\n  font-size: 11px;\n  line-height: 1.45;\n}\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane > .dw-card > div:not(.dw-setting):not([role=\"status\"]) {\n  font-size: 11.5px;\n  line-height: 1.5;\n}\n\n/* 大段提示词：限制高度、自身滚动；若改成 textarea 同样生效 */\n.dw-page .dw-content[data-dw-tab=\"prompt\"] .dw-preview,\n.dw-page .dw-content[data-dw-tab=\"prompt\"] textarea {\n  max-height: calc(100dvh - 360px);\n  min-height: 220px;\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane > .dw-card > .dw-preview,\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane > .dw-card > textarea {\n  flex: 1 1 0;\n  min-height: 220px;\n  max-height: calc(100dvh - 360px);\n  width: 100%;\n  resize: vertical;\n  padding: 9px 11px;\n  font-size: 12.5px;\n  line-height: 1.6;\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n}\n\n/* 提示词页的状态条（有 msg 才出现）：固定在卡片下方，不盖住内容 */\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane > .dw-bar {\n  flex: 0 0 auto;\n  position: static;\n  margin: 0;\n  min-height: 0;\n  padding: 5px 2px 3px;\n  gap: 8px;\n  font-size: 12px;\n  border-top: 1px dashed rgba(168, 58, 91, .28);\n  background: linear-gradient(180deg, rgba(255, 248, 242, 0), #fff8f2 45%);\n}\n.dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane > .dw-bar > span {\n  min-width: 0;\n  font-size: 11.5px;\n  line-height: 1.4;\n}\n\n/* ── 4. 窄屏：人设编辑 / 预览改为上下两段，各自滚动；保存条仍留底部 ─── */\n@media (max-width: 860px) {\n  .dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) {\n    grid-template-columns: minmax(0, 1fr);\n    grid-template-rows: minmax(0, 1.15fr) minmax(0, .85fr) auto;\n  }\n  .dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) > .dw-card:has(.dw-layer) {\n    grid-column: 1;\n    grid-row: 1;\n  }\n  .dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) > .dw-card:not(:has(.dw-layer)) {\n    grid-column: 1;\n    grid-row: 2;\n  }\n  .dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) > .dw-bar {\n    grid-column: 1;\n    grid-row: 3;\n  }\n}\n\n@media (max-width: 620px) {\n  .dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) > .dw-card:has(.dw-layer),\n  .dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) > .dw-card:not(:has(.dw-layer)) {\n    padding-left: 16px;\n    padding-right: 10px;\n  }\n  .dw-page .dw-content[data-dw-tab=\"persona\"] .dw-pane:has(> .dw-bar) .dw-layer {\n    grid-template-columns: 64px minmax(0, 1fr);\n    gap: 2px 8px;\n  }\n  .dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane > .dw-card {\n    padding: 10px 10px 10px 16px;\n  }\n  .dw-page .dw-content[data-dw-tab=\"prompt\"] > .dw-pane > .dw-pane > .dw-card > .dw-setting > label {\n    white-space: normal;\n  }\n}\n\n\n/* ==== pages-c.css ==== */\n/* ==========================================================================\n   世界控制台 · 页内适配 ②-C：记录（records）/ 档案（archive）\n   作用域：全部规则以 .dw-page .dw-content[data-dw-tab=\"records|archive\"] 开头。\n   只写 CSS；DOM / 数据 / 按钮逻辑保持现状。\n\n   壳层约定（第①路定稿）：.dw-page 固定一屏 flex 列，.dw-content[data-dw-tab]\n   是 flex:1; min-height:0; overflow-y:auto 的唯一页面滚动区。本文件不改\n   .dw-content 的 overflow，只在其内部压紧空间，并给长列表 / 展开原文加\n   “限高 + 局部滚动”；窄屏下由 .dw-content 正常滚页。\n   ========================================================================== */\n\n/* ── 0. 两页共同：滚动链与细滚动条（不动 overflow） ─────────────────────── */\n.dw-page .dw-content[data-dw-tab=\"records\"],\n.dw-page .dw-content[data-dw-tab=\"archive\"] {\n  overscroll-behavior: contain;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n\n/* ══════════════════════════════════════════════════════════════════════════\n   一、记录（records）：活动记录 / 日记 / 压缩记录\n   DOM：.dw-content > .dw-pane > 三张 .dw-card（活动、日记、压缩）\n   ══════════════════════════════════════════════════════════════════════════ */\n\n/* 基础（窄屏 / 常规）：三张卡片纵向排列，外层 .dw-content 走页内滚动；\n   每张卡内的“长列表”各自限高滚动，翻页条留在列表外、始终够得着。 */\n.dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane {\n  gap: 12px;\n  min-width: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card {\n  min-width: 0;\n  min-height: 0;\n  padding: 14px 16px 14px 22px;\n  font-size: 12.5px;\n  line-height: 1.55;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card > h4 {\n  margin: 0 0 8px;\n  gap: 6px;\n  font-size: 13px;\n  line-height: 1.35;\n  letter-spacing: .1em;\n}\n\n/* 记录页按钮略收一点，日期按钮一页能多排几个；仍保留足够点击高度。 */\n.dw-page .dw-content[data-dw-tab=\"records\"] .dw-btn {\n  padding: 5px 11px;\n  font-size: 12.5px;\n  line-height: 1.35;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] .dw-setting {\n  gap: 6px 8px;\n  margin-top: 8px;\n}\n\n/* ── 1.1 活动记录：筛选项（日期下拉 / 只看房间外）在表格外；表格自身滚动 ── */\n.dw-page .dw-content[data-dw-tab=\"records\"] .dw-activity {\n  display: block;\n  width: 100%;\n  max-height: 46dvh;\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .3) transparent;\n}\n\n/* table 设为 block 后，表体恢复 table 布局，列宽按下方 td 规则生效。 */\n.dw-page .dw-content[data-dw-tab=\"records\"] .dw-activity > tbody {\n  display: table;\n  width: 100%;\n  table-layout: fixed;\n  border-collapse: collapse;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] .dw-activity > colgroup {\n  display: none;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] .dw-activity td {\n  padding: 4px 6px;\n  font-size: 12.5px;\n  line-height: 1.45;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] .dw-activity td:nth-child(1) {\n  width: 56px;\n  white-space: nowrap;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] .dw-activity td:nth-child(2) {\n  width: 23%;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] .dw-activity td:nth-child(4) {\n  width: 42px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] .dw-activity td:nth-child(5) {\n  width: 76px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(1) select {\n  padding: 3px 6px;\n  font-size: 12.5px;\n  max-width: 100%;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(1) > div:not(.dw-muted) > label {\n  font-size: 12px;\n  line-height: 1.4;\n}\n\n/* ── 1.2 日记：日期按钮列表限高滚动；展开的原文只在 pre 内滚 ───────────── */\n.dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(2) > div[style*=\"flex-wrap\"] {\n  max-height: 190px;\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  padding-right: 2px;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .3) transparent;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(2) > pre.dw-diary {\n  max-height: 42dvh;\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  margin: 8px 0 0;\n  padding: 9px 11px;\n  background: #fffdfb;\n  border: 1px dashed rgba(168, 78, 102, .24);\n  border-radius: 10px;\n  font-size: 12.5px;\n  line-height: 1.7;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .3) transparent;\n}\n\n/* ── 1.3 压缩记录：可能很多行，整张表作为独立滚动区（标题留在表外） ────── */\n.dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(3) > table {\n  display: block;\n  width: 100%;\n  max-height: 40dvh;\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .3) transparent;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(3) > table > tbody {\n  display: table;\n  width: 100%;\n  table-layout: fixed;\n  border-collapse: collapse;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(3) > table td {\n  padding: 4px 6px;\n  font-size: 12.5px;\n  line-height: 1.45;\n  overflow-wrap: anywhere;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(3) > table td:nth-child(1) {\n  width: 104px;\n  white-space: nowrap;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(3) > table td:nth-child(2) {\n  width: 52px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(3) > table td:nth-child(4) {\n  width: 104px;\n}\n\n/* 宽屏：记录页排成一屏（左：活动记录通高；右：日记；下：压缩记录）。\n   .dw-pane 用 100% 高度贴合 .dw-content 的可视高度，滚动全部发生在卡片内部，\n   外层 .dw-content 不产生整页长滚；视口太矮时网格保底高度并把滚动交回\n   .dw-content，仍可滚到所有内容（不改它的 overflow 声明）。 */\n@media (min-width: 1000px) {\n  .dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane {\n    height: 100%;\n    min-height: 0;\n    display: grid;\n    grid-template-columns: minmax(0, 1.05fr) minmax(0, .95fr);\n    grid-template-rows: minmax(190px, 1.32fr) minmax(104px, .68fr);\n    gap: 12px 14px;\n    align-items: stretch;\n    padding-bottom: 2px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card {\n    display: flex;\n    flex-direction: column;\n    min-height: 0;\n    overflow: visible;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(1) {\n    grid-column: 1;\n    grid-row: 1 / -1;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(2) {\n    grid-column: 2;\n    grid-row: 1;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(3) {\n    grid-column: 1 / -1;\n    grid-row: 2;\n  }\n\n  /* 活动记录：筛选在上、翻页在下且固定；中间表格吃掉剩余高度并自己滚。 */\n  .dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(1) > div:not(.dw-muted) {\n    flex: 1 1 auto;\n    min-height: 0;\n    display: flex;\n    flex-direction: column;\n    overflow-x: hidden;\n    overflow-y: auto;\n    overscroll-behavior: contain;\n    scrollbar-width: thin;\n    scrollbar-color: rgba(168, 58, 91, .3) transparent;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(1) > div:not(.dw-muted) > select {\n    align-self: flex-start;\n    max-width: 100%;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(1) > div:not(.dw-muted) > label {\n    align-self: flex-start;\n    margin-top: 2px;\n    font-size: 12px;\n    line-height: 1.4;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(1) > div:not(.dw-muted) > .dw-activity {\n    flex: 1 1 auto;\n    min-height: 0;\n    max-height: none;\n    margin-top: 4px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(1) > div:not(.dw-muted) > .dw-setting {\n    flex: 0 0 auto;\n    margin-top: 8px;\n  }\n\n  /* 日记：日期列表最多占约三分之一，翻页条不滚走；原文填剩余空间并自滚。 */\n  .dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(2) > div[style*=\"flex-wrap\"] {\n    flex: 0 1 auto;\n    max-height: 34%;\n    min-height: 0;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(2) > .dw-setting {\n    flex: 0 0 auto;\n    margin-top: 8px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(2) > pre.dw-diary {\n    flex: 1 1 0%;\n    min-height: 0;\n    max-height: none;\n    margin-bottom: 0;\n  }\n\n  /* 压缩记录：表体吃掉剩余高度并自己滚。 */\n  .dw-page .dw-content[data-dw-tab=\"records\"] > .dw-pane > .dw-card:nth-child(3) > table {\n    flex: 1 1 auto;\n    min-height: 0;\n    max-height: none;\n    margin-top: 0;\n  }\n}\n\n/* ══════════════════════════════════════════════════════════════════════════\n   二、档案（archive）：总归档查找（MemorySearch）\n   DOM：.dw-content > .dw-pane > 一张 .dw-card（标题 / 说明 / 筛选 / 结果 .dw-hit\n   / “更多”按钮都在同一张卡里）。外层 .dw-content 已是限高的唯一结果滚动区；\n   这里让筛选面板吸顶、结果宽屏两列、展开原文的 pre 单独限高滚动，不再套第二层\n   结果滚动，避免重复滚动条。\n   ══════════════════════════════════════════════════════════════════════════ */\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane {\n  gap: 0;\n  min-width: 0;\n}\n\n/* 用 flex-wrap 让“整行元素”和“两列结果”共存且保持 DOM 顺序；不新增包裹。 */\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: flex-start;\n  align-content: flex-start;\n  gap: 8px 14px;\n  min-width: 0;\n  padding: 14px 16px 18px 22px;\n  font-size: 12.5px;\n  line-height: 1.55;\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > h4 {\n  flex: 0 0 100%;\n  margin: 0;\n  gap: 6px;\n  font-size: 13px;\n  line-height: 1.35;\n  letter-spacing: .1em;\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > div {\n  flex: 0 0 100%;\n  min-width: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > .dw-muted {\n  flex: 0 0 100%;\n  margin: 0;\n  font-size: 12px;\n  line-height: 1.55;\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > .dw-bad {\n  flex: 0 0 100%;\n  margin: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > .dw-setting {\n  flex: 0 0 100%;\n  margin: 0;\n  gap: 6px 8px;\n}\n\n/* 筛选面板（非 view 态）：吸在 .dw-content 顶部；卡片内部的两行筛选紧凑两列。 */\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > div:has(> form.dw-setting) {\n  position: sticky;\n  top: 0;\n  z-index: 4;\n  flex: 0 0 100%;\n  display: grid;\n  grid-template-columns: minmax(0, 1fr);\n  gap: 6px 10px;\n  min-width: 0;\n  margin: 0;\n  padding: 8px 10px 9px;\n  background: #fffaf7;\n  border: 1px solid rgba(168, 78, 102, .22);\n  border-radius: 12px;\n  box-shadow: 0 2px 0 rgba(190, 124, 137, .12), 0 10px 16px -14px rgba(110, 45, 60, .5);\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > div:has(> form.dw-setting) > * {\n  margin-top: 0;\n  min-width: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > div:has(> form.dw-setting) > form.dw-setting {\n  grid-column: 1 / -1;\n  flex-wrap: nowrap;\n  gap: 8px;\n  margin: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > div:has(> form.dw-setting) .dw-setting {\n  gap: 6px 8px;\n  margin-top: 0;\n  font-size: 12px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > div:has(> form.dw-setting) select {\n  padding: 3px 6px;\n  font-size: 12px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > div:has(> form.dw-setting) input[type=\"date\"] {\n  font: inherit;\n  font-size: 12px;\n  color: inherit;\n  background: #fffdfb;\n  border: 1px solid rgba(168, 58, 91, .22);\n  border-radius: 8px;\n  padding: 2px 6px;\n  max-width: 100%;\n  min-width: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > div:has(> form.dw-setting) label.dw-muted {\n  font-size: 12px;\n  line-height: 1.45;\n}\n\n/* view 态（同一轮 / 关联）：顶部信息条 + 「返回查找结果」也吸顶，随时可点。 */\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > .dw-setting:has(> span.dw-muted) {\n  position: sticky;\n  top: 0;\n  z-index: 4;\n  padding: 8px 10px;\n  margin: 0;\n  background: #fffaf7;\n  border: 1px solid rgba(168, 78, 102, .22);\n  border-radius: 12px;\n  box-shadow: 0 2px 0 rgba(190, 124, 137, .12), 0 10px 16px -14px rgba(110, 45, 60, .5);\n}\n\n/* ── 2.1 结果条目：淡纸片，按钮不裁切、可换行；宽屏两列（≥1080px） ────── */\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > .dw-hit {\n  flex: 1 1 100%;\n  margin: 0;\n  padding: 10px 12px;\n  min-width: 0;\n  border: 1px solid rgba(168, 78, 102, .18);\n  border-radius: 12px;\n  background: rgba(255, 255, 255, .58);\n  overflow-wrap: anywhere;\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > .dw-hit > .dw-muted {\n  font-size: 11.5px;\n  line-height: 1.5;\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > .dw-hit > div {\n  min-width: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > .dw-hit > .dw-setting {\n  margin-top: 8px;\n  padding-top: 7px;\n  gap: 6px;\n  border-top: 1px dashed rgba(168, 78, 102, .16);\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > .dw-hit .dw-btn {\n  padding: 4px 10px;\n  font-size: 12px;\n  line-height: 1.35;\n  border-radius: 9px;\n}\n\n/* 读原文：全文只在 pre 内滚动（不裁切内容、不遮按钮）；“继续读”紧跟在下方。 */\n.dw-page .dw-content[data-dw-tab=\"archive\"] .dw-hit pre.dw-diary {\n  max-height: clamp(140px, 32dvh, 300px);\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  margin: 8px 0 0;\n  padding: 9px 11px;\n  background: #fffdfb;\n  border: 1px dashed rgba(168, 78, 102, .24);\n  border-radius: 10px;\n  font-size: 12.5px;\n  line-height: 1.7;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .3) transparent;\n}\n\n.dw-page .dw-content[data-dw-tab=\"archive\"] .dw-hit pre.dw-diary + .dw-btn {\n  margin-top: 6px;\n}\n\n/* “更多”：单独一行居中，始终在结果末尾可点。 */\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > button.dw-btn {\n  flex: 0 0 auto;\n  align-self: center;\n  margin: 2px auto 0;\n  padding: 6px 26px;\n  min-width: 132px;\n}\n\n/* 筛选面板：≥760px 时“发言方/类型”和“日期/排序”并排两列，搜索框占整行。 */\n@media (min-width: 760px) {\n  .dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > div:has(> form.dw-setting) {\n    grid-template-columns: repeat(2, minmax(0, 1fr));\n  }\n}\n\n/* 结果条目：≥1080px 时两列排布（间距 14px，各占 50% - 8px，留子像素余量）。 */\n@media (min-width: 1080px) {\n  .dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > .dw-hit {\n    flex: 1 1 calc(50% - 8px);\n  }\n}\n\n\n/* ==== pages-d.css ==== */\n/* ==========================================================================\n   世界控制台 · 页内适配 D（渠道六页 / VA-CfC / 外观）\n   作用域：所有规则都以 .dw-page .dw-content[data-dw-tab=\"...\"] 开头。\n   覆盖：qq / wechat / telegram / phone / computer / inbox / cfc / appearance。\n   只写 CSS，不改数据、按钮、事件或组件逻辑；不依赖新造 DOM 类名。\n   结构：.dw-content[data-dw-tab] > .dw-pane > .dw-card ...\n        外层 .dw-content 锁进固定一屏，.dw-pane 作为该页局部滚动区；\n        长名单/pre/内心 OS/图表另外限高并可局部滚动。\n   ========================================================================== */\n\n/* ── 0. 共同外框：一屏锁高，页内 .dw-pane 滚动 ─────────────────────────── */\n.dw-page .dw-content[data-dw-tab=\"qq\"],\n.dw-page .dw-content[data-dw-tab=\"wechat\"],\n.dw-page .dw-content[data-dw-tab=\"telegram\"],\n.dw-page .dw-content[data-dw-tab=\"phone\"],\n.dw-page .dw-content[data-dw-tab=\"computer\"],\n.dw-page .dw-content[data-dw-tab=\"inbox\"],\n.dw-page .dw-content[data-dw-tab=\"cfc\"],\n.dw-page .dw-content[data-dw-tab=\"appearance\"] {\n  display: flex;\n  flex-direction: column;\n  min-width: 0;\n  min-height: 0;\n  overflow: hidden;\n  padding-bottom: 0;\n  scrollbar-gutter: auto;\n  overscroll-behavior: contain;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] > .dw-pane,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] > .dw-pane,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] > .dw-pane,\n.dw-page .dw-content[data-dw-tab=\"phone\"] > .dw-pane,\n.dw-page .dw-content[data-dw-tab=\"computer\"] > .dw-pane,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] > .dw-pane,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] > .dw-pane,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] > .dw-pane {\n  flex: 1 1 0;\n  min-width: 0;\n  min-height: 0;\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  padding: 9px 6px 8px 2px;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n\n/* ── 1. 共同：紧凑手账卡片、表单、按钮 ─────────────────────────────────── */\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card {\n  min-width: 0;\n  padding: 11px 14px 12px 20px;\n  border-radius: 16px;\n  font-size: 12.5px;\n  line-height: 1.55;\n  overflow-wrap: break-word;\n}\n\n/* 卡片内各块统一留 6px 呼吸；.dw-setting 的 5px 在下面覆盖。 */\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card > * + *,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card > * + *,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card > * + *,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card > * + *,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card > * + *,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card > * + *,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card > * + *,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card > * + * {\n  margin-top: 6px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card h4,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card h4,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card h4,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card h4,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card h4,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card h4,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card h4,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card h4 {\n  margin: 0 0 6px;\n  gap: 6px;\n  font-size: 13px;\n  line-height: 1.3;\n  letter-spacing: .08em;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card .dw-muted,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card .dw-muted,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card .dw-muted,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-muted,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card .dw-muted,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card .dw-muted,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card .dw-muted,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card .dw-muted {\n  font-size: 12px;\n  line-height: 1.5;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card .dw-big,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card .dw-big,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card .dw-big,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-big,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card .dw-big,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card .dw-big,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card .dw-big,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card .dw-big {\n  font-size: 16px;\n  line-height: 1.3;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card .dw-kv,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card .dw-kv,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card .dw-kv,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-kv,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card .dw-kv,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card .dw-kv,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card .dw-kv,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card .dw-kv {\n  margin: 6px 0 0;\n  gap: 2px 10px;\n  font-size: 12px;\n  line-height: 1.5;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card .dw-kv dt,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card .dw-kv dt,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card .dw-kv dt,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-kv dt,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card .dw-kv dt,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card .dw-kv dt,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card .dw-kv dt,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card .dw-kv dt {\n  font-size: 11.5px;\n  line-height: 1.55;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card .dw-setting,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card .dw-setting,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card .dw-setting,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-setting,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card .dw-setting,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card .dw-setting,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card .dw-setting,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card .dw-setting {\n  margin-top: 5px;\n  gap: 5px 8px;\n  align-items: center;\n  flex-wrap: wrap;\n  min-width: 0;\n  font-size: 12px;\n  line-height: 1.5;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card .dw-setting > *,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card .dw-setting > *,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card .dw-setting > *,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-setting > *,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card .dw-setting > *,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card .dw-setting > *,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card .dw-setting > *,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card .dw-setting > * {\n  min-width: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card .dw-btn,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card .dw-btn,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card .dw-btn,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-btn,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card .dw-btn,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card .dw-btn,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card .dw-btn,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card .dw-btn {\n  min-height: 30px;\n  padding: 4px 10px;\n  font-size: 12px;\n  line-height: 1.35;\n  border-radius: 9px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card .dw-seg button,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card .dw-seg button,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card .dw-seg button,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-seg button,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card .dw-seg button,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card .dw-seg button,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card .dw-seg button,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card .dw-seg button {\n  min-height: 30px;\n  padding: 4px 10px;\n  font-size: 12px;\n  line-height: 1.3;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select),\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select),\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select),\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select),\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select),\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select),\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select),\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select) {\n  min-height: 30px;\n  max-width: 100%;\n  padding: 4px 8px;\n  font-size: 12px;\n  line-height: 1.4;\n  border-radius: 8px;\n  border: 1px solid rgba(168, 58, 91, .22);\n  background-color: #fffdfb;\n  color: #4a2d35;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select):focus,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select):focus,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select):focus,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select):focus,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select):focus,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select):focus,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select):focus,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select):focus {\n  outline: none;\n  border-color: #a93a5b;\n  box-shadow: 0 0 0 3px rgba(255, 198, 210, .68);\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card input[type=\"checkbox\"],\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card input[type=\"checkbox\"],\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card input[type=\"checkbox\"],\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card input[type=\"checkbox\"],\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card input[type=\"checkbox\"],\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card input[type=\"checkbox\"],\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card input[type=\"checkbox\"],\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card input[type=\"checkbox\"] {\n  width: 15px;\n  height: 15px;\n  margin: 1px 0 0;\n  flex: 0 0 auto;\n  accent-color: #a93a5b;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card input[type=\"file\"],\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card input[type=\"file\"],\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card input[type=\"file\"],\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card input[type=\"file\"],\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card input[type=\"file\"],\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card input[type=\"file\"],\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card input[type=\"file\"],\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card input[type=\"file\"] {\n  max-width: 100%;\n  font: inherit;\n  font-size: 11.5px;\n  color: inherit;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card summary,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card summary,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card summary,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card summary,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card summary,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card summary,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card summary,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card summary {\n  padding: 3px 0;\n  font-size: 12px;\n  line-height: 1.45;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card .dw-bar,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card .dw-bar,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card .dw-bar,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-bar,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card .dw-bar,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card .dw-bar,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card .dw-bar,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card .dw-bar {\n  padding: 6px 0 2px;\n  gap: 8px;\n  font-size: 12px;\n}\n\n/* ── 1b. 共同：pre / textarea / 日志 / iframe 各自限高、局部滚动 ────────── */\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-preview,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-preview,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-preview,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-preview,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-preview,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-preview,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-preview,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-preview {\n  max-height: clamp(100px, 18dvh, 160px);\n  margin: 6px 0 0;\n  padding: 8px 10px;\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  font-size: 11.5px;\n  line-height: 1.55;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] pre:not(.dw-preview),\n.dw-page .dw-content[data-dw-tab=\"wechat\"] pre:not(.dw-preview),\n.dw-page .dw-content[data-dw-tab=\"telegram\"] pre:not(.dw-preview),\n.dw-page .dw-content[data-dw-tab=\"phone\"] pre:not(.dw-preview),\n.dw-page .dw-content[data-dw-tab=\"computer\"] pre:not(.dw-preview),\n.dw-page .dw-content[data-dw-tab=\"inbox\"] pre:not(.dw-preview),\n.dw-page .dw-content[data-dw-tab=\"cfc\"] pre:not(.dw-preview),\n.dw-page .dw-content[data-dw-tab=\"appearance\"] pre:not(.dw-preview) {\n  max-height: min(28dvh, 220px);\n  margin: 6px 0 0;\n  padding: 8px 10px;\n  overflow: auto;\n  overscroll-behavior: contain;\n  font-size: 11.5px;\n  line-height: 1.5;\n  overflow-wrap: anywhere;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] .dw-code,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-code,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-code,\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-code,\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-code,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-code,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-code,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-code {\n  max-height: min(28dvh, 220px);\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] textarea,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] textarea,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] textarea,\n.dw-page .dw-content[data-dw-tab=\"phone\"] textarea,\n.dw-page .dw-content[data-dw-tab=\"computer\"] textarea,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] textarea,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] textarea,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] textarea {\n  max-height: min(30dvh, 240px);\n  padding: 6px 8px;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  font-size: 12px;\n  line-height: 1.5;\n  border-radius: 8px;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] iframe,\n.dw-page .dw-content[data-dw-tab=\"wechat\"] iframe,\n.dw-page .dw-content[data-dw-tab=\"telegram\"] iframe,\n.dw-page .dw-content[data-dw-tab=\"phone\"] iframe,\n.dw-page .dw-content[data-dw-tab=\"computer\"] iframe,\n.dw-page .dw-content[data-dw-tab=\"inbox\"] iframe,\n.dw-page .dw-content[data-dw-tab=\"cfc\"] iframe,\n.dw-page .dw-content[data-dw-tab=\"appearance\"] iframe {\n  max-width: 100%;\n  max-height: min(60dvh, 520px);\n  border-radius: 12px;\n}\n\n/* ── 2. QQ：长设置卡在一屏内滚动，标题吸顶；白名单/群规则另设局部滚动 ── */\n.dw-page .dw-content[data-dw-tab=\"qq\"] > .dw-pane > .dw-card {\n  flex: 0 0 auto;\n}\n\n/* 吸顶标题：负边距铺满卡片，盖住滚动内容；纸胶带仍在最上层。 */\n.dw-page .dw-content[data-dw-tab=\"qq\"] > .dw-pane > .dw-card > h4 {\n  position: sticky;\n  top: 0;\n  z-index: 3;\n  margin: -11px -14px 6px -20px;\n  padding: 11px 14px 6px 20px;\n  background: #fffaf7;\n  border-radius: 15px 15px 0 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] > .dw-pane > .dw-card::before {\n  z-index: 4;\n}\n\n.dw-page .dw-content[data-dw-tab=\"qq\"] details > summary {\n  padding: 3px 0;\n}\n\n/* 白名单 / 每个群的接话规则：行数多了只滚这一块，不把整页撑成长卷。 */\n.dw-page .dw-content[data-dw-tab=\"qq\"] > .dw-pane > .dw-card > .dw-setting:has(> .dw-setting select) {\n  max-height: min(36dvh, 300px);\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  padding-right: 4px;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n\n/* ── 3. 微信：状态 + 设置压紧；宽屏 KV 两对一行 ─────────────────────────── */\n@media (min-width: 900px) {\n  .dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card .dw-kv {\n    grid-template-columns: auto minmax(0, 1fr) auto minmax(0, 1fr);\n    column-gap: 12px;\n  }\n}\n\n.dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card .dw-bar {\n  margin-top: 4px;\n}\n\n/* ── 4. Telegram：14 行 KV 拆成两对一行的紧凑表；宽屏 7 行 ─────────────── */\n@media (min-width: 760px) {\n  .dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card .dw-kv {\n    grid-template-columns: auto minmax(0, 1fr) auto minmax(0, 1fr);\n    column-gap: 12px;\n  }\n}\n\n/* ── 5. 她的浏览器：KV 两对一行；每类操作 / 最近动作各自限高可滚 ───────── */\n@media (min-width: 760px) {\n  .dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card .dw-kv {\n    grid-template-columns: auto minmax(0, 1fr) auto minmax(0, 1fr);\n    column-gap: 12px;\n  }\n}\n\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card > div:not([class]) {\n  max-height: min(26dvh, 190px);\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  padding-right: 4px;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n\n.dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card > .dw-btn {\n  align-self: flex-start;\n}\n\n/* ── 6. 信箱：程序名单/最近报过 集群限高；模式切换、输入框、按钮都在流内 ── */\n.dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card > .dw-setting:has(.dw-seg) {\n  max-height: min(40dvh, 340px);\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  padding-right: 4px;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n\n/* ── 7. 手机端：步骤三列、YAML 预览限高；按钮和复制都在 ───────────────── */\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-steps {\n  display: grid;\n  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));\n  gap: 5px 12px;\n  width: 100%;\n  margin: 6px 0 0;\n  padding: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-steps li {\n  min-width: 0;\n  gap: 7px;\n  font-size: 12px;\n  line-height: 1.5;\n}\n\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-steps li:before {\n  width: 18px;\n  height: 18px;\n  font-size: 11px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card code {\n  font-size: 11px;\n  overflow-wrap: anywhere;\n}\n\n.dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-preview {\n  max-height: clamp(96px, 18dvh, 158px);\n  padding: 7px 9px;\n  font-size: 11.5px;\n  line-height: 1.5;\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n}\n\n/* ── 8. VA-CfC：宽屏紧凑网格 + 图表随容器缩放；长说明/内心 OS 局部滚动 ── */\n.dw-page .dw-content[data-dw-tab=\"cfc\"] {\n  container-type: inline-size;\n  container-name: dw-cfc;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] > .dw-pane {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr);\n  align-content: start;\n  align-items: stretch;\n  gap: 10px;\n}\n\n/* 总开关、心境轨迹、带长文本/表格的卡片占满整行。 */\n@container dw-cfc (min-width: 760px) {\n  .dw-page .dw-content[data-dw-tab=\"cfc\"] > .dw-pane {\n    grid-template-columns: repeat(2, minmax(0, 1fr));\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"cfc\"] > .dw-pane > .dw-card:has(> label),\n  .dw-page .dw-content[data-dw-tab=\"cfc\"] > .dw-pane > .dw-card:has(.dw-va-container),\n  .dw-page .dw-content[data-dw-tab=\"cfc\"] > .dw-pane > .dw-card:has(pre, textarea, .dw-preview, table, iframe) {\n    grid-column: 1 / -1;\n  }\n}\n\n@container dw-cfc (min-width: 1000px) {\n  .dw-page .dw-content[data-dw-tab=\"cfc\"] > .dw-pane {\n    grid-template-columns: repeat(3, minmax(0, 1fr));\n  }\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card > label {\n  gap: 7px;\n  align-items: flex-start;\n  font-size: 12px;\n  line-height: 1.5;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card .dw-meter {\n  margin: 5px 0 2px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-block-limits {\n  margin-top: 6px;\n  gap: 6px 10px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-block-limits label {\n  gap: 3px;\n  font-size: 11.5px;\n  line-height: 1.4;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-block-limits input {\n  min-height: 30px;\n  padding: 4px 8px;\n  font-size: 12px;\n  line-height: 1.4;\n  border-radius: 8px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-row {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: baseline;\n  gap: 3px 10px;\n  font-size: 12px;\n  line-height: 1.5;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-row .dw-k {\n  color: var(--soft);\n  white-space: nowrap;\n}\n\n/* 心境轨迹卡：voice 提示、图表、图例都收紧；页面滚动交给外层。 */\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-va-container {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  min-width: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-va-hint {\n  margin: 0;\n  font-size: 11.5px;\n  line-height: 1.5;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-va-voice-box {\n  margin: 0;\n  padding: 7px 10px;\n  border-radius: 10px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-va-voice-head {\n  gap: 6px;\n  font-size: 11.5px;\n  line-height: 1.45;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-va-voice-text {\n  max-height: min(16dvh, 140px);\n  margin: 4px 0 0;\n  padding-right: 3px;\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  font-size: 12px;\n  line-height: 1.55;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-va-charts {\n  align-items: start;\n  gap: 12px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-va-subhead-row {\n  margin: 0 0 4px;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-va-subhead {\n  font-size: 11.5px;\n  line-height: 1.4;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-va-zoom {\n  font-size: 10.5px;\n}\n\n/* V-A 散点：宽度随容器，封顶跟视口高度走；保持 208/228 比例。 */\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-va-wrap {\n  display: flex;\n  justify-content: center;\n  width: 100%;\n  max-width: none;\n  margin: 0 auto;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-va-plot {\n  width: 100%;\n  max-width: min(280px, 34dvh);\n  height: auto;\n  max-height: none;\n  margin: 0 auto;\n}\n\n/* V+A 折线：SVG 宽度跟列宽，高度按 viewBox 比例；小容器也不会撑出横向滚动。 */\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-va-line-wrap {\n  width: 100%;\n  margin-block: 0;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-va-line-svg {\n  display: block;\n  width: 100%;\n  max-width: min(100%, 440px, 54dvh);\n  height: auto;\n  margin: 0 auto;\n}\n\n.dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-va-legend {\n  margin-top: 5px;\n  gap: 2px 9px;\n  font-size: 10.5px;\n  line-height: 1.4;\n}\n\n/* ── 9. 外观：两行开关紧凑排，按钮仍可点、状态仍显示 ───────────────────── */\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card > .dw-setting {\n  margin-top: 6px;\n  padding: 6px 10px;\n  border: 1px dashed rgba(168, 58, 91, .2);\n  border-radius: 10px;\n  background: rgba(255, 255, 255, .46);\n}\n\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card > .dw-setting > .dw-btn {\n  margin-left: auto;\n}\n\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card > .dw-muted {\n  margin-top: 8px;\n}\n\n/* ── 10. 窄屏：触控目标回到 34px；卡片内边距压紧 ───────────────────────── */\n@media (max-width: 760px) {\n  .dw-page .dw-content[data-dw-tab=\"qq\"] > .dw-pane,\n  .dw-page .dw-content[data-dw-tab=\"wechat\"] > .dw-pane,\n  .dw-page .dw-content[data-dw-tab=\"telegram\"] > .dw-pane,\n  .dw-page .dw-content[data-dw-tab=\"phone\"] > .dw-pane,\n  .dw-page .dw-content[data-dw-tab=\"computer\"] > .dw-pane,\n  .dw-page .dw-content[data-dw-tab=\"inbox\"] > .dw-pane,\n  .dw-page .dw-content[data-dw-tab=\"cfc\"] > .dw-pane,\n  .dw-page .dw-content[data-dw-tab=\"appearance\"] > .dw-pane {\n    padding: 8px 4px 6px 1px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card,\n  .dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card,\n  .dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card,\n  .dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card,\n  .dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card,\n  .dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card,\n  .dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card,\n  .dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card {\n    padding: 10px 10px 11px 16px;\n    border-radius: 15px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card .dw-btn,\n  .dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card .dw-btn,\n  .dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card .dw-btn,\n  .dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-btn,\n  .dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card .dw-btn,\n  .dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card .dw-btn,\n  .dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card .dw-btn,\n  .dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card .dw-btn {\n    min-height: 34px;\n    padding: 5px 11px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select),\n  .dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select),\n  .dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select),\n  .dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select),\n  .dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select),\n  .dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select),\n  .dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select),\n  .dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], select) {\n    min-height: 34px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"qq\"] .dw-card .dw-seg button,\n  .dw-page .dw-content[data-dw-tab=\"wechat\"] .dw-card .dw-seg button,\n  .dw-page .dw-content[data-dw-tab=\"telegram\"] .dw-card .dw-seg button,\n  .dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-seg button,\n  .dw-page .dw-content[data-dw-tab=\"computer\"] .dw-card .dw-seg button,\n  .dw-page .dw-content[data-dw-tab=\"inbox\"] .dw-card .dw-seg button,\n  .dw-page .dw-content[data-dw-tab=\"cfc\"] .dw-card .dw-seg button,\n  .dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card .dw-seg button {\n    min-height: 32px;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"qq\"] > .dw-pane > .dw-card > h4 {\n    margin: -10px -10px 6px -16px;\n    padding: 10px 10px 6px 16px;\n    border-radius: 14px 14px 0 0;\n  }\n\n  .dw-page .dw-content[data-dw-tab=\"phone\"] .dw-card .dw-steps {\n    grid-template-columns: minmax(0, 1fr);\n  }\n}\n",
    ].join('')
    var PINK_SETTINGS_CSS = "/* ==========================================================================\n   dsh-world · 粉色手账版 World 控制台/设置 · 「三级导航」CSS 草稿\n   --------------------------------------------------------------------------\n   匹配结构（由 lead 的 JSX 生成）：\n     .dw\n       > .dw-head\n       > nav.dw-bigtags                  一级：横排手账大标签（宽屏均分铺满；窄屏横滚）\n       > .dw-settings-columns            剩余高度：左二级 + 右三级\n           > aside.dw-subnav             二级：竖排当前分组页签（约 168px）\n           > section.dw-main > .dw-content   三级：原卡片内容，独立纵向滚动\n\n   约定：只作用 .dw-page 内；不改色系、不做毛玻璃、不动数据/内容；\n   纸白/玫红/墨色与 var(--serif) 全部取自原粉色手账基线；圆角 11–16px，轻阴影。\n   ========================================================================== */\n\n/* 本补丁引用的原粉色手账基线（不引用蓝/玻璃 token；--serif 来自 .dw 原基线） ── */\n.dw-page .dw nav.dw-bigtags,\n.dw-page .dw-settings-columns {\n  --pink3-paper: #fffaf7;\n  --pink3-paper-edge: #ecd7d1;\n  --pink3-line: rgba(168, 58, 91, .22);\n  --pink3-line-strong: rgba(168, 58, 91, .34);\n  --pink3-rose: #a93a5b;\n  --pink3-rose-deep: #8c304d;\n  --pink3-rose-border: #93304f;\n  --pink3-rose-soft: #8c5867;\n  --pink3-mark: #ad7684;\n  --pink3-ink: #5b3a43;\n  --pink3-ink-soft: #7a4b58;\n  --pink3-hover: #fff0f2;\n  --pink3-hover-deep: #fbe7e3;\n  --pink3-grad: linear-gradient(180deg, #c25876 0%, #a83e60 52%, #8d2c4b 100%);\n  --pink3-grad-hover: linear-gradient(180deg, #cd6583 0%, #b14566 52%, #973251 100%);\n  --pink3-tag-paper: linear-gradient(180deg, #fffefc 0%, #fff4ee 62%, #ffeae4 100%);\n  --pink3-tag-paper-hover: linear-gradient(180deg, #ffffff 0%, #fff6f1 62%, #ffece7 100%);\n  --pink3-serif: var(--serif, \"Noto Serif SC\", \"Source Han Serif SC\", \"Songti SC\", \"STSong\", \"SimSun\", serif);\n}\n\n/* ==========================================================================\n   ① 三级外壳：标题栏与一级大标签保持原高度（宽屏均分铺满，窄屏退为横滚）；\n      下方 .dw-settings-columns 占满 .dw 的剩余高度，仅由右侧内容滚。\n   ========================================================================== */\n.dw-page .dw > .dw-head,\n.dw-page .dw > .dw-bigtags {\n  flex: 0 0 auto;\n}\n\n.dw-page .dw-settings-columns {\n  flex: 1 1 auto;\n  min-height: 0;\n  min-width: 0;\n  box-sizing: border-box;\n  display: flex;\n  align-items: stretch;\n  gap: 13px;\n}\n\n/* ==========================================================================\n   ② 一级：粉色手账大标签 —— 横排置顶、不换行；宽屏等分铺满，内容放不下时横向滚\n      恢复原纸签：奶白渐变、玫红选中、图标底、计数/状态小签、轻阴影。\n   ========================================================================== */\n.dw-page .dw nav.dw-bigtags {\n  flex: 0 0 auto;\n  display: flex;\n  flex-wrap: nowrap;\n  align-items: flex-end;\n  gap: 8px;\n  box-sizing: border-box;\n  width: 100%;\n  min-width: 0;\n  max-width: 100%;\n  margin: 0;\n  padding: 10px 8px;\n  overflow-x: auto;\n  overflow-y: hidden;\n  overscroll-behavior-x: contain;\n  -webkit-overflow-scrolling: touch;\n  border: 0 !important;\n  border-bottom: 1px dashed var(--pink3-line-strong) !important;\n  border-radius: 14px !important;\n  background: transparent !important;\n  box-shadow: none !important;\n  -webkit-backdrop-filter: none !important;\n  backdrop-filter: none !important;\n  scrollbar-width: thin !important;\n  scrollbar-color: rgba(168, 58, 91, .34) transparent !important;\n}\n.dw-page .dw nav.dw-bigtags::-webkit-scrollbar { width: 6px; height: 6px; }\n.dw-page .dw nav.dw-bigtags::-webkit-scrollbar-track { background: transparent !important; }\n.dw-page .dw nav.dw-bigtags::-webkit-scrollbar-thumb {\n  background: rgba(168, 58, 91, .28) !important;\n  border-radius: 99px !important;\n}\n\n.dw-page .dw nav.dw-bigtags button.dw-bigtag {\n  position: relative;\n  /* 一级项等分整条菜单栏：宽屏铺满；内容比份额宽时以 max-content 兜底，交给横滚。 */\n  flex: 1 1 0;\n  min-width: max-content;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 7px;\n  box-sizing: border-box;\n  margin: 0;\n  padding: 8px 13px 8px 9px;\n  color: var(--pink3-rose-soft) !important;\n  font-family: var(--pink3-serif);\n  font-size: 15px;\n  line-height: 1.15;\n  font-weight: 700;\n  letter-spacing: .1em;\n  white-space: nowrap;\n  cursor: pointer;\n  -webkit-appearance: none;\n  appearance: none;\n  text-decoration: none;\n  -webkit-tap-highlight-color: transparent;\n  border: 1px solid var(--pink3-line) !important;\n  border-radius: 15px 15px 11px 11px !important;\n  background: var(--pink3-tag-paper) !important;\n  box-shadow: 0 3px 0 rgba(190, 124, 137, .16), 0 10px 18px -13px rgba(110, 45, 60, .6), inset 0 1px 0 rgba(255, 255, 255, .95) !important;\n  -webkit-backdrop-filter: none !important;\n  backdrop-filter: none !important;\n  transition: transform .16s ease, box-shadow .18s ease, background .18s ease, color .18s ease, border-color .18s ease;\n}\n.dw-page .dw nav.dw-bigtags button.dw-bigtag:hover {\n  transform: translateY(-2px);\n  color: var(--pink3-rose-deep) !important;\n  border-color: rgba(168, 58, 91, .42) !important;\n  background: var(--pink3-tag-paper-hover) !important;\n  box-shadow: 0 5px 0 rgba(190, 124, 137, .14), 0 15px 22px -13px rgba(110, 45, 60, .55), inset 0 1px 0 rgba(255, 255, 255, 1) !important;\n}\n.dw-page .dw nav.dw-bigtags button.dw-bigtag:active { transform: translateY(0); }\n.dw-page .dw nav.dw-bigtags button.dw-bigtag:focus-visible {\n  outline: 2px solid var(--pink3-rose);\n  outline-offset: 2px;\n}\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"] {\n  color: var(--pink3-paper) !important;\n  border-color: var(--pink3-rose-border) !important;\n  background: var(--pink3-grad) !important;\n  box-shadow: 0 4px 0 rgba(122, 35, 61, .26), 0 13px 20px -10px rgba(120, 35, 60, .6), inset 0 1px 0 rgba(255, 255, 255, .32), inset 0 -2px 0 rgba(90, 20, 42, .2) !important;\n  transform: translateY(-1px);\n}\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on:hover,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"]:hover {\n  color: var(--pink3-paper) !important;\n  border-color: var(--pink3-rose-border) !important;\n  background: var(--pink3-grad-hover) !important;\n  transform: translateY(-2px);\n}\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on:active,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"]:active {\n  transform: translateY(0);\n}\n\n/* 图标底：沿用原 .dw-bigtag-ic，同时兼容 .dw-bigtag-icon */\n.dw-page .dw nav.dw-bigtags .dw-bigtag-ic,\n.dw-page .dw nav.dw-bigtags .dw-bigtag-icon {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex: none;\n  width: 25px;\n  height: 25px;\n  border-radius: 9px !important;\n  background: rgba(168, 58, 91, .08) !important;\n  color: var(--pink3-rose) !important;\n  transition: background .18s ease, color .18s ease;\n}\n.dw-page .dw nav.dw-bigtags .dw-bigtag-ic svg,\n.dw-page .dw nav.dw-bigtags .dw-bigtag-icon svg { display: block; width: 17px; height: 17px; }\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on .dw-bigtag-ic,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on .dw-bigtag-icon,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"] .dw-bigtag-ic,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"] .dw-bigtag-icon {\n  background: rgba(255, 250, 247, .2) !important;\n  color: var(--pink3-paper) !important;\n}\n\n/* 主标签：原版 <b>，并兼容 .dw-bigtag-label；恢复 15px/700 手账标题字阶 */\n.dw-page .dw nav.dw-bigtags button.dw-bigtag b,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag .dw-bigtag-label {\n  font-family: var(--pink3-serif) !important;\n  font-size: 15px !important;\n  line-height: 1.15 !important;\n  font-weight: 700 !important;\n  letter-spacing: .1em;\n}\n\n/* 计数 / 状态小签 */\n.dw-page .dw nav.dw-bigtags button.dw-bigtag small,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag .dw-bigtag-count {\n  flex: none;\n  padding: 2px 6px;\n  border: 1px solid rgba(168, 58, 91, .16) !important;\n  border-radius: 999px !important;\n  background: rgba(255, 255, 255, .66) !important;\n  color: var(--pink3-mark) !important;\n  font-family: var(--pink3-serif) !important;\n  font-size: 10px !important;\n  line-height: 1.2 !important;\n  font-weight: 600 !important;\n  letter-spacing: .06em;\n  white-space: nowrap;\n}\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on small,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"] small,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on .dw-bigtag-count,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"] .dw-bigtag-count {\n  color: #fff1f3 !important;\n  background: rgba(255, 255, 255, .18) !important;\n  border-color: rgba(255, 255, 255, .3) !important;\n}\n\n/* ==========================================================================\n   ③ 二级：左侧竖排页签（手账目录纸；宽 168px，范围 150–176px）\n      选中玫红实底；hover 变亮轻抬；focus-visible 玫红描边。\n   ========================================================================== */\n.dw-page .dw-settings-columns .dw-subnav {\n  flex: 0 0 168px;\n  width: 168px;\n  min-width: 150px;\n  max-width: 176px;\n  min-height: 0;\n  max-height: 100%;\n  box-sizing: border-box;\n  display: flex;\n  flex-direction: column;\n  align-items: stretch;\n  gap: 6px;\n  padding: 11px 9px 13px 15px;\n  overflow-x: hidden;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  border: 1px solid var(--pink3-line);\n  border-radius: 16px;\n  background-color: var(--pink3-paper);\n  background-image:\n    radial-gradient(circle at 8px 16px, #f1ced2 0 2px, transparent 2.6px),\n    linear-gradient(180deg, rgba(255, 255, 255, .72), rgba(255, 246, 242, .92));\n  background-size: 100% 26px, 100% 100%;\n  background-repeat: repeat-y, no-repeat;\n  background-position: 0 0, 0 0;\n  box-shadow: 0 3px 0 rgba(190, 124, 137, .14), 0 14px 28px -24px rgba(110, 45, 60, .55);\n  scrollbar-width: thin !important;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent !important;\n}\n.dw-page .dw-settings-columns .dw-subnav::-webkit-scrollbar { width: 6px; height: 6px; }\n.dw-page .dw-settings-columns .dw-subnav::-webkit-scrollbar-track { background: transparent !important; }\n.dw-page .dw-settings-columns .dw-subnav::-webkit-scrollbar-thumb {\n  background: rgba(168, 58, 91, .28) !important;\n  border-radius: 99px !important;\n}\n\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item {\n  position: relative;\n  flex: 0 0 auto;\n  display: flex;\n  align-items: center;\n  gap: 7px;\n  box-sizing: border-box;\n  width: 100%;\n  min-width: 0;\n  min-height: 40px;\n  margin: 0;\n  padding: 8px 8px 8px 9px;\n  color: var(--pink3-ink-soft);\n  font-family: var(--pink3-serif);\n  font-size: 13px;\n  line-height: 1.35;\n  font-weight: 600;\n  letter-spacing: .06em;\n  text-align: left;\n  white-space: nowrap;\n  cursor: pointer;\n  -webkit-appearance: none;\n  appearance: none;\n  text-decoration: none;\n  -webkit-tap-highlight-color: transparent;\n  border: 1px solid rgba(168, 58, 91, .18);\n  border-radius: 12px;\n  background: linear-gradient(180deg, #fffefc 0%, #fff6f1 100%);\n  box-shadow: 0 2px 0 rgba(190, 124, 137, .12), inset 0 1px 0 rgba(255, 255, 255, .85);\n  transition: transform .16s ease, box-shadow .16s ease, background .16s ease, border-color .16s ease, color .16s ease;\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item:hover {\n  transform: translateY(-1px);\n  color: var(--pink3-rose-deep);\n  border-color: rgba(168, 58, 91, .36);\n  background: linear-gradient(180deg, #fffaf7 0%, var(--pink3-hover-deep) 100%);\n  box-shadow: 0 4px 0 rgba(190, 124, 137, .14), 0 9px 14px -12px rgba(110, 45, 60, .45), inset 0 1px 0 rgba(255, 255, 255, .95);\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item:active {\n  transform: translateY(0) scale(.985);\n  box-shadow: 0 1px 0 rgba(190, 124, 137, .14), inset 0 1px 0 rgba(255, 255, 255, .85);\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item:focus-visible {\n  outline: 2px solid var(--pink3-rose);\n  outline-offset: 2px;\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"],\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-selected=\"true\"] {\n  color: var(--pink3-paper);\n  border-color: var(--pink3-rose-border);\n  background: var(--pink3-grad);\n  box-shadow: 0 3px 0 rgba(122, 35, 61, .22), 0 10px 18px -12px rgba(120, 35, 60, .58), inset 0 1px 0 rgba(255, 255, 255, .3);\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on:hover,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"]:hover,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-selected=\"true\"]:hover {\n  color: var(--pink3-paper);\n  border-color: var(--pink3-rose-border);\n  background: var(--pink3-grad-hover);\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on:active,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"]:active,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-selected=\"true\"]:active {\n  transform: translateY(0);\n}\n\n/* 页签图标 */\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-ic {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex: none;\n  width: 24px;\n  height: 24px;\n  border-radius: 9px;\n  background: rgba(168, 58, 91, .08);\n  color: var(--pink3-rose);\n  transition: background .16s ease, color .16s ease;\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-ic svg { display: block; width: 15px; height: 15px; }\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item:hover .dw-subnav-ic { color: var(--pink3-rose-deep); }\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on .dw-subnav-ic,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"] .dw-subnav-ic,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-selected=\"true\"] .dw-subnav-ic {\n  background: rgba(255, 250, 247, .2);\n  color: var(--pink3-paper);\n}\n\n/* 页签文字（可省略号，不撑破 168px 栏） */\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-label {\n  flex: 1 1 auto;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n/* 页签右侧小标记（计数 / 状态） */\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-mark {\n  flex: none;\n  margin-left: auto;\n  padding: 2px 5px;\n  border-radius: 999px;\n  background: rgba(255, 255, 255, .66);\n  border: 1px solid rgba(168, 58, 91, .16);\n  color: var(--pink3-mark);\n  font-family: var(--pink3-serif);\n  font-size: 9.5px;\n  line-height: 1.2;\n  font-weight: 600;\n  letter-spacing: .04em;\n  white-space: nowrap;\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on .dw-subnav-mark,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"] .dw-subnav-mark,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-selected=\"true\"] .dw-subnav-mark {\n  color: #fff1f3;\n  background: rgba(255, 255, 255, .18);\n  border-color: rgba(255, 255, 255, .3);\n}\n\n/* ==========================================================================\n   ④ 三级：右侧主区 flex:1，min-width/min-height:0；.dw-content 独立纵向滚动\n      仅收口尺寸，不覆盖各页原有 padding / 卡片边距 / 局部滚动。\n   ========================================================================== */\n.dw-page .dw-settings-columns .dw-main {\n  flex: 1 1 auto;\n  min-width: 0;\n  min-height: 0;\n  display: flex;\n  flex-direction: column;\n}\n.dw-page .dw-settings-columns .dw-main > .dw-content {\n  flex: 1 1 auto;\n  min-width: 0;\n  min-height: 0;\n  box-sizing: border-box;\n}\n/* 基础滚动兜底：低特异性（:where），让 persona/prompt 等页面自己的\n   overflow / padding 规则照旧覆盖；其余页得到独立纵向滚动。 */\n:where(.dw-page .dw-settings-columns) .dw-main > .dw-content {\n  overflow-y: auto;\n  overflow-x: hidden;\n  overscroll-behavior: contain;\n  scrollbar-width: thin;\n  scrollbar-color: rgba(168, 58, 91, .32) transparent;\n}\n\n/* ==========================================================================\n   ⑤ 窄屏 <=600px：二级折到上方一行横向滚；一级大标签仍横排（均分铺满，放不下则横滚）；右侧不被挤坏\n   ========================================================================== */\n@media (max-width: 600px) {\n  .dw-page .dw-settings-columns {\n    flex-direction: column;\n    gap: 12px;\n  }\n\n  .dw-page .dw-settings-columns .dw-subnav {\n    flex: 0 0 auto;\n    width: 100%;\n    min-width: 0;\n    max-width: 100%;\n    max-height: none;\n    flex-direction: row;\n    flex-wrap: nowrap;\n    align-items: center;\n    gap: 6px;\n    padding: 8px 9px 8px 10px;\n    overflow-x: auto;\n    overflow-y: hidden;\n    overscroll-behavior-x: contain;\n    -webkit-overflow-scrolling: touch;\n    border-radius: 14px;\n    background: linear-gradient(180deg, rgba(255, 255, 255, .72), rgba(255, 246, 242, .92)) var(--pink3-paper);\n    box-shadow: 0 3px 0 rgba(190, 124, 137, .12), 0 10px 20px -22px rgba(110, 45, 60, .5);\n  }\n\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item {\n    flex: 0 0 auto;\n    width: auto;\n    min-height: 34px;\n    padding: 6px 10px;\n    gap: 6px;\n    border-radius: 11px;\n  }\n\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-ic {\n    width: 22px;\n    height: 22px;\n    border-radius: 8px;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-ic svg { width: 14px; height: 14px; }\n\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-label {\n    flex: 0 0 auto;\n    max-width: 42vw;\n  }\n\n  .dw-page .dw-settings-columns .dw-main {\n    flex: 1 1 auto;\n    width: 100%;\n    min-height: 0;\n  }\n}\n\n/* 手机宽度：大标签沿用原版紧凑尺寸（仍横排、不换行、可横滚） */\n@media (max-width: 620px) {\n  .dw-page .dw nav.dw-bigtags {\n    padding: 8px 6px;\n    gap: 6px;\n  }\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag {\n    padding: 7px 10px 7px 8px;\n    gap: 5px;\n    font-size: 14px;\n  }\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag b,\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag .dw-bigtag-label {\n    font-size: 14px !important;\n  }\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-ic,\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-icon {\n    width: 22px;\n    height: 22px;\n  }\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-ic svg,\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-icon svg {\n    width: 15px;\n    height: 15px;\n  }\n}\n\n/* 动效遵循系统减少动态偏好 */\n@media (prefers-reduced-motion: reduce) {\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag,\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-ic,\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-icon,\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item,\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-ic {\n    transition: none !important;\n  }\n}\n\n/* ==========================================================================\n   三级导航补丁（lead）：二级菜单圆点图标 + present 的「返回小屋」按钮样式\n   （主体布局/纸签样式取自 agents/console/pink-settings-3level.css）\n   ========================================================================== */\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-ic .dw-subnav-dot {\n  display: block;\n  width: 6px;\n  height: 6px;\n  border-radius: 50%;\n  background: rgba(168, 58, 91, .42);\n  box-shadow: 0 0 0 2px rgba(168, 58, 91, .07);\n  transition: background .16s ease, box-shadow .16s ease, transform .16s ease;\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item:hover .dw-subnav-dot {\n  background: #b24b6b;\n  transform: scale(1.12);\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on .dw-subnav-dot,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"] .dw-subnav-dot {\n  background: #fffaf7;\n  box-shadow: 0 0 0 2px rgba(255, 250, 247, .22);\n}\n\n/* Present 右上角（小屋来源）只显示这一个粉色手账按钮 */\n.dw-page .dw-present-tools button.dw-present-return {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  padding: 8px 16px;\n  font: 700 12.5px/1.2 var(--serif);\n  letter-spacing: .1em;\n}\n.dw-page .dw-present-tools button.dw-present-return::before {\n  content: \"\";\n  width: 6px;\n  height: 6px;\n  border-radius: 50%;\n  background: #b24b6b;\n  box-shadow: 0 0 0 2px rgba(178, 75, 107, .14);\n}\n.dw-page .dw-present-tools button.dw-present-return:hover::before {\n  background: #8c304d;\n  box-shadow: 0 0 0 2px rgba(140, 48, 77, .16);\n}\n"
    function ensureStyle() {
      if (document.getElementById('dsh-world-console-style')) return
      var tag = document.createElement('style'); tag.id = 'dsh-world-console-style'; tag.textContent = CSS; document.head.appendChild(tag)
      // 2026-12-30 pink baseline: settings three-level navigation (top groups → left subnav → right content). Only this console page.
      try {
        if (!document.getElementById('dsh-world-pink-columns-style')) {
          var extra = document.createElement('style'); extra.id = 'dsh-world-pink-columns-style'; extra.textContent = PINK_SETTINGS_CSS; document.head.appendChild(extra);
          // F agent (2026-12-30): 手账米纸 skin，追加在粉版三级 CSS 之后；只作用 .dw-page。
          try { if (!document.getElementById('dsh-world-settings-skin')) { var skinTag = document.createElement('style'); skinTag.id = 'dsh-world-settings-skin'; skinTag.textContent = "/* ==========================================================================\n   dsh-world · World 控制台/设置 ·「世界手账」暖米纸皮肤（2026-12-30）\n   --------------------------------------------------------------------------\n   作用域：只写 .dw-page 及其内部（不含 #shelf-layer / 房间 / 全局 html,body）。\n   合并方式：整份追加在 PINK_SETTINGS_CSS 之后（见 patch.md §3）；建议独立\n   <style id=\"dsh-world-settings-skin\">，或原样拼到 PINK_SETTINGS_CSS 末尾。\n   只覆盖外观：不写 display/flex/overflow 等骨架属性（除为纸签胶带留出\n   padding、给 .dw-content 顶部留 10px 纸胶带空间，以及 600px 以下移动端\n   对二级横排原骨架的配色适配）。所有数值来自 dsh-world-room/js/shelf.js\n   内嵌 #shelf-layer CSS 的真实 token（见 patch.md §2）。\n   ========================================================================== */\n\n/* --------------------------------------------------------------------------\n   0. 调色板：逐项取自 shelf.js 的 #shelf-layer\n   --paper #fcf7ed / --paper-hi #fffaf2 / --line #e3d0c4 / --ink #43333a /\n   --ink-soft #765f65 / --ink-faint #a08d8e / --plum #3f2933 /\n   --berry #984d62 / --berry-deep #7c394f / --berry-soft #b56b7c /\n   --rose #d596a0 / --coral #cb816d / --sage #849a88\n   -------------------------------------------------------------------------- */\n.dw-page {\n  --sk-paper: #fcf7ed;\n  --sk-paper-hi: #fffaf2;\n  --sk-paper-deep: #f6ece1;\n  --sk-line: #e3d0c4;\n  --sk-line-soft: #eddfd3;\n  --sk-line-ink: rgba(121, 74, 78, .17);\n  --sk-ink: #43333a;\n  --sk-ink-soft: #765f65;\n  --sk-ink-faint: #a08d8e;\n  --sk-plum: #3f2933;\n  --sk-berry: #984d62;\n  --sk-berry-deep: #7c394f;\n  --sk-berry-soft: #b56b7c;\n  --sk-rose: #d596a0;\n  --sk-coral: #cb816d;\n  --sk-sage: #849a88;\n  --sk-title: #5a2e3d;\n  --sk-title-soft: #6d3348;\n  --sk-link: #96552a;\n  --sk-warn: #9f4b38;\n  --sk-serif: \"Noto Serif SC\", \"Source Han Serif SC\", \"Songti SC\", \"STSong\", \"SimSun\", serif;\n  --sk-kai: \"KaiTi\", \"STKaiti\", \"Kaiti SC\", \"Noto Serif SC\", serif;\n  --sk-sans: \"Microsoft YaHei\", \"Noto Sans SC\", \"PingFang SC\", sans-serif;\n  --serif: var(--sk-serif);\n  --sk-grain: url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.84' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 .46 0 0 0 0 .31 0 0 0 0 .25 0 0 0 .24 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\");\n\n  color-scheme: light;\n  /* 最外面大纸面：暖米黄旧纸的桌面，加纸纤维/细点；取代冷白粉渐变。 */\n  background-color: #ecdbcd;\n  background-image:\n    var(--sk-grain),\n    radial-gradient(circle at 1px 1px, rgba(125, 79, 74, .07) 1px, transparent 1.3px),\n    radial-gradient(950px 560px at 94% -10%, rgba(255, 248, 234, .82), transparent 68%),\n    radial-gradient(640px 500px at -5% 106%, rgba(163, 187, 168, .22), transparent 72%),\n    linear-gradient(128deg, #f0e1d1 0%, #ebd8c9 48%, #e7d1c1 100%);\n  background-size: 180px 180px, 19px 19px, auto, auto, auto;\n  background-repeat: repeat, repeat, no-repeat, no-repeat, no-repeat;\n  background-attachment: scroll;\n  color: var(--sk-ink);\n}\n.dw-page.dw-present { background-color: #ecdbcd !important; }\n\n/* 原生组件 token（卡片里的 input/option/status 会读取） */\n.dw-page .dw {\n  --ink: var(--sk-ink);\n  --soft: var(--sk-ink-soft);\n  --gold: var(--sk-berry);\n  --line: rgba(143, 95, 84, .24);\n  --paper: var(--sk-paper-hi);\n  --glow: rgba(213, 150, 160, .26);\n  --warn: var(--sk-warn);\n  --serif: var(--sk-serif);\n  --dsw-alias-bg-base: #fffaf2;\n  --dsw-alias-bg-layer-2: #fcf7ed;\n  color: var(--sk-ink);\n}\n\n.dw-page ::selection { background: #e9c6c3; color: #3f2933; }\n\n/* --------------------------------------------------------------------------\n   1. 顶部世界标题卡：暖旧纸 + 纸纹 + 层叠纸边；左上和纸胶带、右上圆章\n   -------------------------------------------------------------------------- */\n.dw-page .dw-head {\n  position: relative;\n  padding: 18px 24px 15px 26px !important;\n  border: 1px solid #e0cabb !important;\n  border-radius: 15px 17px 14px 17px !important;\n  background-color: var(--sk-paper) !important;\n  background-image:\n    var(--sk-grain),\n    radial-gradient(circle at 1px 1px, rgba(125, 79, 74, .075) 1px, transparent 1.3px),\n    radial-gradient(850px 380px at 22% 0%, rgba(255, 253, 247, .92), transparent 70%),\n    linear-gradient(160deg, #fcf8ef 0%, #f9f2e7 55%, #f6ece1 100%) !important;\n  background-size: 180px 180px, 19px 19px, auto, auto !important;\n  background-repeat: repeat, repeat, no-repeat, no-repeat !important;\n  box-shadow:\n    0 20px 34px -22px rgba(89, 45, 48, .44),\n    0 5px 14px -10px rgba(89, 45, 48, .2),\n    inset 0 0 0 1px rgba(255, 255, 255, .58),\n    inset 0 0 0 2px rgba(150, 95, 87, .08) !important;\n  color: var(--sk-ink);\n  overflow: visible !important;\n  -webkit-backdrop-filter: none !important;\n  backdrop-filter: none !important;\n}\n/* 左上：和纸胶带（取自 shelf .corner-tape / .print-tape 的斜纹与撕边） */\n.dw-page .dw-head::before {\n  content: \"\" !important;\n  position: absolute !important;\n  left: 30px !important;\n  top: -9px !important;\n  width: 104px !important;\n  height: 22px !important;\n  background:\n    repeating-linear-gradient(90deg, rgba(255, 248, 232, .3) 0 5px, transparent 5px 10px),\n    linear-gradient(90deg, rgba(211, 154, 140, .88), rgba(236, 198, 172, .84)) !important;\n  border: 0 !important;\n  box-shadow: 0 3px 6px rgba(80, 45, 38, .16) !important;\n  clip-path: polygon(1% 12%, 6% 2%, 94% 0, 99% 12%, 98% 88%, 92% 100%, 5% 96%, 0 84%);\n  transform: rotate(-2.4deg) !important;\n  opacity: .96 !important;\n  pointer-events: none;\n}\n/* 右上：世界手账圆章（shelf .brand-seal / .entry-badge 的纸底印章） */\n.dw-page .dw-head::after {\n  content: \"世界手账\" !important;\n  position: absolute !important;\n  left: auto !important;\n  right: 26px !important;\n  top: 8px !important;\n  bottom: auto !important;\n  width: 50px !important;\n  height: 50px !important;\n  display: flex !important;\n  align-items: center !important;\n  justify-content: center !important;\n  border: 1.4px solid rgba(157, 78, 98, .44) !important;\n  border-radius: 50% !important;\n  background: radial-gradient(circle at 35% 28%, #fffaf0, #f2e2d2) !important;\n  color: rgba(157, 78, 98, .72) !important;\n  font: 700 10px/1.25 var(--sk-serif) !important;\n  letter-spacing: .06em !important;\n  text-align: center !important;\n  box-shadow:\n    0 5px 11px rgba(102, 53, 57, .16),\n    inset 0 0 0 3px rgba(255, 255, 255, .4),\n    inset 0 0 0 4px rgba(157, 78, 98, .14) !important;\n  transform: rotate(-8deg) !important;\n  opacity: .95 !important;\n  pointer-events: none;\n}\n\n.dw-page .dw-title small {\n  color: #9a5566 !important;\n  font-family: var(--sk-sans);\n  font-size: 9.5px;\n  font-weight: 600;\n  letter-spacing: .24em;\n}\n.dw-page .dw-title h2 {\n  display: block;                 /* 状态行另起一行，不挤在标题右侧 */\n  width: fit-content;\n  max-width: 100%;\n  margin-top: 2px;\n  padding: 0 .08em 4px;\n  color: var(--sk-title) !important;\n  font-family: var(--sk-serif) !important;\n  font-weight: 700 !important;\n  font-size: 30px !important;\n  line-height: 1.22 !important;\n  letter-spacing: .08em !important;\n  text-shadow: none !important;\n  background-image: linear-gradient(90deg, rgba(221, 161, 151, .58), rgba(239, 204, 171, .18));\n  background-repeat: no-repeat;\n  background-size: calc(100% - 6px) 5px;\n  background-position: 1px 100%;\n  border-radius: 2px;\n}\n.dw-page .dw-state { margin-top: 4px !important; color: var(--sk-ink-soft) !important; font-size: 12px; }\n.dw-page .dw-dot {\n  background: #c8a59f !important;\n  opacity: 1;\n  box-shadow: 0 0 0 2px rgba(152, 77, 98, .08);\n}\n.dw-page .dw-on .dw-dot {\n  background: var(--sk-berry) !important;\n  box-shadow: 0 0 0 2px rgba(152, 77, 98, .14);\n}\n.dw-page .dw-bad { color: var(--sk-warn) !important; }\n.dw-page .dw-ok { color: var(--sk-berry) !important; }\n\n/* 顶部按钮：shelf .action / .action.close 的胶囊纸钮、深玫红实底 */\n.dw-page .dw-ghost {\n  padding: 8px 15px !important;\n  border: 1px solid rgba(126, 68, 85, .25) !important;\n  border-radius: 999px !important;\n  background: rgba(255, 250, 241, .58) !important;\n  color: #774658 !important;\n  font: 600 12px/1.2 var(--sk-sans) !important;\n  letter-spacing: .05em !important;\n  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .65) !important;\n  transition: background .18s, border-color .18s, color .18s, transform .18s, box-shadow .18s;\n}\n.dw-page .dw-ghost:hover,\n.dw-page .dw-ghost.on {\n  background: #fffaf2 !important;\n  border-color: rgba(126, 68, 85, .48) !important;\n  color: #6f3349 !important;\n  box-shadow: 0 5px 10px rgba(108, 56, 63, .11) !important;\n  transform: translateY(-1px);\n}\n.dw-page .dw-power {\n  padding: 8px 20px 8px 22px !important;\n  border: 1px solid #7b374c !important;\n  border-radius: 999px !important;\n  background: linear-gradient(145deg, #a55569, #843d53) !important;\n  color: #fff8ee !important;\n  font: 600 12.5px/1.2 var(--sk-sans) !important;\n  letter-spacing: .1em !important;\n  box-shadow: 0 5px 12px rgba(97, 39, 52, .24), inset 0 1px 0 rgba(255, 255, 255, .17) !important;\n  transition: transform .16s, background .18s, box-shadow .18s, color .18s, border-color .18s;\n}\n.dw-page .dw-power:hover {\n  background: linear-gradient(145deg, #b46177, #934a60) !important;\n  color: #fffdf7 !important;\n  border-color: #7b374c !important;\n  box-shadow: 0 8px 16px rgba(97, 39, 52, .28), inset 0 1px 0 rgba(255, 255, 255, .18) !important;\n  transform: translateY(-1px);\n}\n.dw-page .dw-power.stop {\n  background: rgba(255, 250, 241, .62) !important;\n  border-color: rgba(126, 68, 85, .28) !important;\n  color: #774658 !important;\n  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .65) !important;\n}\n.dw-page .dw-power.stop:hover {\n  background: #fffaf2 !important;\n  border-color: rgba(126, 68, 85, .48) !important;\n  color: #6f3349 !important;\n  box-shadow: 0 5px 10px rgba(108, 56, 63, .11) !important;\n}\n.dw-page .dw-power:disabled { opacity: .55 !important; box-shadow: none !important; transform: none !important; }\n\n/* 世界切换 select（shelf .search / .art-info 的浅纸输入框） */\n.dw-page .dw select.dw-world-select {\n  border: 1px solid #e4d1c5 !important;\n  border-radius: 11px !important;\n  background: #fffaf3 !important;\n  color: #45343b !important;\n  font-family: var(--sk-sans) !important;\n  font-size: 12px !important;\n  box-shadow: inset 0 1px 2px rgba(89, 58, 49, .045), 0 1px 0 rgba(255, 255, 255, .65) !important;\n}\n.dw-page .dw select.dw-world-select:hover,\n.dw-page .dw select.dw-world-select:open {\n  background: #fffcf6 !important;\n  border-color: #d3b9ab !important;\n}\n.dw-page .dw select.dw-world-select:focus-visible {\n  outline: none !important;\n  border-color: #b56b7c !important;\n  box-shadow: 0 0 0 3px rgba(166, 95, 110, .2), inset 0 1px 2px rgba(89, 58, 49, .035) !important;\n}\n.dw-page .dw select.dw-world-select::picker(select) {\n  background: #fcf7ed !important;\n  border-color: var(--sk-line) !important;\n  border-radius: 12px !important;\n  color: var(--sk-ink) !important;\n  box-shadow: 0 14px 30px -12px rgba(60, 35, 35, .42) !important;\n}\n.dw-page .dw select.dw-world-select option {\n  background: #fcf7ed !important;\n  color: var(--sk-ink) !important;\n  border-radius: 7px;\n}\n.dw-page .dw select.dw-world-select option:hover,\n.dw-page .dw select.dw-world-select option:focus-visible { background: #f7e7dd !important; }\n.dw-page .dw select.dw-world-select option:checked { background: #f3ddd3 !important; color: var(--sk-berry-deep) !important; }\n\n/* 全屏展示工具条：shelf .action 纸钮 + berry focus ring；不改 present 逻辑/尺寸 */\n.dw-page .dw-present-tools button {\n  border: 1px solid rgba(126, 68, 85, .25) !important;\n  border-radius: 999px !important;\n  background: rgba(255, 250, 241, .62) !important;\n  color: #774658 !important;\n  font: 600 12px/1.2 var(--sk-sans) !important;\n  letter-spacing: .05em !important;\n  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .65) !important;\n  -webkit-backdrop-filter: none !important;\n  backdrop-filter: none !important;\n}\n.dw-page .dw-present-tools button:hover {\n  background: #fffaf2 !important;\n  border-color: rgba(126, 68, 85, .48) !important;\n  color: #6f3349 !important;\n  box-shadow: 0 5px 10px rgba(108, 56, 63, .11) !important;\n}\n.dw-page .dw-present-tools button:focus-visible {\n  outline: 2px solid var(--sk-berry) !important;\n  outline-offset: 2px !important;\n}\n.dw-page .dw-present-tools button.dw-present-return {\n  color: #774658 !important;\n  font-family: var(--sk-sans) !important;\n  font-size: 12px !important;\n  letter-spacing: .08em !important;\n}\n.dw-page .dw-present-tools button.dw-present-return::before {\n  background: var(--sk-berry) !important;\n  box-shadow: 0 0 0 2px rgba(152, 77, 98, .14) !important;\n}\n\n/* --------------------------------------------------------------------------\n   2. 一级横向纸签：shelf .book-tabs / .book-tab / .is-active 逐项对齐\n      - 未选：暖米白纸（#fbf3ea→#f8ede3）、#e3cfc4 细边、轻纸影\n      - 选中：深酒红渐变 (#a9596e→#8e4359→#79374d)、#743447 边、暖白字\n      - 选中的「书签胶带」+.tab-icon 同款圆形纸图标\n   -------------------------------------------------------------------------- */\n.dw-page .dw nav.dw-bigtags {\n  flex: 0 0 auto;\n  gap: 10px !important;\n  align-items: stretch !important;\n  padding: 12px 0 12px !important;\n  border: 0 !important;\n  border-bottom: 1px dashed var(--sk-line-ink) !important;\n  border-radius: 0 !important;\n  background: transparent !important;\n  box-shadow: none !important;\n  scrollbar-width: thin !important;\n  scrollbar-color: #d8beb9 transparent !important;\n  -webkit-backdrop-filter: none !important;\n  backdrop-filter: none !important;\n}\n.dw-page .dw nav.dw-bigtags::-webkit-scrollbar { width: 5px !important; height: 5px !important; }\n.dw-page .dw nav.dw-bigtags::-webkit-scrollbar-track { background: transparent !important; }\n.dw-page .dw nav.dw-bigtags::-webkit-scrollbar-thumb {\n  background: #d8beb9 !important;\n  border-radius: 99px !important;\n}\n\n.dw-page .dw nav.dw-bigtags button.dw-bigtag {\n  position: relative;\n  display: inline-flex;\n  align-items: center;\n  justify-content: flex-start;\n  gap: 8px !important;\n  box-sizing: border-box;\n  min-height: 50px;\n  padding: 8px 11px !important;\n  border: 1px solid #e3cfc4 !important;\n  border-radius: 12px !important;\n  background: linear-gradient(180deg, #fbf3ea, #f8ede3) !important;\n  color: #48363d !important;\n  font-family: var(--sk-serif) !important;\n  font-size: 15px !important;\n  line-height: 1.2 !important;\n  font-weight: 700 !important;\n  letter-spacing: .1em !important;\n  text-align: left;\n  box-shadow: 0 2px 0 rgba(119, 72, 67, .05), 0 5px 12px rgba(105, 58, 54, .08) !important;\n  -webkit-backdrop-filter: none !important;\n  backdrop-filter: none !important;\n  transform: translateY(0);\n  transition: transform .18s, background .18s, border-color .18s, box-shadow .18s, color .18s;\n}\n/* 未选纸签顶部的小色条（shelf .book-tab::after）；选中时让位给胶带 */\n.dw-page .dw nav.dw-bigtags button.dw-bigtag::after {\n  content: \"\";\n  position: absolute;\n  left: 13px;\n  top: 0;\n  width: 24px;\n  height: 2.5px;\n  border-radius: 0 0 3px 3px;\n  background: var(--sk-berry-soft);\n  opacity: .55;\n  pointer-events: none;\n}\n.dw-page .dw nav.dw-bigtags button.dw-bigtag:hover {\n  z-index: 1;\n  background: #fffaf3 !important;\n  border-color: rgba(166, 99, 111, .38) !important;\n  color: #4a303a !important;\n  transform: translateY(-2px);\n  box-shadow: 0 8px 15px rgba(105, 58, 54, .11) !important;\n}\n.dw-page .dw nav.dw-bigtags button.dw-bigtag:active { transform: translateY(0); }\n.dw-page .dw nav.dw-bigtags button.dw-bigtag:focus-visible {\n  outline: 2px solid var(--sk-berry) !important;\n  outline-offset: 2px !important;\n}\n/* 选中：shelf .book-tab.is-active（深酒红渐变、暖白字、下方投影、顶部和纸胶带） */\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"] {\n  z-index: 2;\n  background: linear-gradient(145deg, #a9596e 0%, #8e4359 54%, #79374d 100%) !important;\n  border-color: #743447 !important;\n  color: #fff9ef !important;\n  transform: translateY(-2px);\n  box-shadow: 0 11px 20px rgba(93, 41, 54, .28), inset 0 1px 0 rgba(255, 255, 255, .2) !important;\n}\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on:hover,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"]:hover {\n  background: linear-gradient(145deg, #b36479 0%, #984a61 54%, #834055 100%) !important;\n  border-color: #743447 !important;\n  color: #fffdf7 !important;\n  transform: translateY(-3px);\n  box-shadow: 0 12px 22px rgba(93, 41, 54, .3), inset 0 1px 0 rgba(255, 255, 255, .2) !important;\n}\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on:active,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"]:active { transform: translateY(-1px); }\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on::after,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"]::after { display: none; }\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on::before,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"]::before {\n  content: \"\" !important;\n  position: absolute !important;\n  left: 50% !important;\n  top: -8px !important;\n  width: 48px !important;\n  height: 14px !important;\n  z-index: 3;\n  transform: translateX(-50%) rotate(-2deg) !important;\n  background:\n    repeating-linear-gradient(90deg, rgba(255, 248, 232, .3) 0 4px, transparent 4px 8px),\n    linear-gradient(90deg, rgba(233, 195, 160, .95), rgba(245, 216, 185, .9)) !important;\n  box-shadow: 0 2px 4px rgba(82, 34, 40, .22) !important;\n  clip-path: polygon(2% 10%, 8% 0, 94% 4%, 100% 18%, 97% 90%, 90% 100%, 6% 95%, 0 82%);\n  pointer-events: none;\n}\n.dw-page .dw nav.dw-bigtags button.dw-bigtag b,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag .dw-bigtag-label {\n  color: inherit !important;\n  font-family: var(--sk-serif) !important;\n  font-size: 15px !important;\n  line-height: 1.15 !important;\n  font-weight: 700 !important;\n  letter-spacing: .1em !important;\n}\n/* 图标：shelf .tab-icon 的 29px 圆纸底 + 深玫红描线 */\n.dw-page .dw nav.dw-bigtags .dw-bigtag-ic,\n.dw-page .dw nav.dw-bigtags .dw-bigtag-icon {\n  width: 29px !important;\n  height: 29px !important;\n  border: 1px solid rgba(126, 82, 77, .16) !important;\n  border-radius: 50% !important;\n  background: #fffaf2 !important;\n  color: #8a4056 !important;\n  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .5) !important;\n}\n.dw-page .dw nav.dw-bigtags .dw-bigtag-ic svg,\n.dw-page .dw nav.dw-bigtags .dw-bigtag-icon svg { width: 16px !important; height: 16px !important; }\n.dw-page .dw nav.dw-bigtags button.dw-bigtag:hover .dw-bigtag-ic,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag:hover .dw-bigtag-icon { color: #7c394f !important; }\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on .dw-bigtag-ic,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on .dw-bigtag-icon,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"] .dw-bigtag-ic,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"] .dw-bigtag-icon {\n  background: rgba(255, 246, 235, .16) !important;\n  border-color: rgba(255, 241, 223, .25) !important;\n  color: #ffe9d4 !important;\n}\n/* 状态/计数：shelf .tab-count 的「无胶囊、小号 sans 字」 */\n.dw-page .dw nav.dw-bigtags button.dw-bigtag small,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag .dw-bigtag-count {\n  flex: none;\n  margin-left: auto;\n  padding: 0 !important;\n  border: 0 !important;\n  border-radius: 0 !important;\n  background: transparent !important;\n  color: #9a8582 !important;\n  font-family: var(--sk-sans) !important;\n  font-size: 10px !important;\n  line-height: 1.2 !important;\n  font-weight: 600 !important;\n  letter-spacing: .03em !important;\n  white-space: nowrap;\n}\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on small,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag.on .dw-bigtag-count,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"] small,\n.dw-page .dw nav.dw-bigtags button.dw-bigtag[aria-pressed=\"true\"] .dw-bigtag-count {\n  color: rgba(255, 238, 224, .74) !important;\n  background: transparent !important;\n  border-color: transparent !important;\n}\n\n/* --------------------------------------------------------------------------\n   3. 左二级目录：shelf .index-col / .toc / .toc-item(.is-active) 的目录纸\n      - 整栏是一张暖纸卡（600px 以下仍走原横向折行，配色单独适配）\n      - 条目：无胶囊底、serif 15px、透明 hover；选中 = 淡玫纸 + 左侧 3px 酒红书脊\n      - 可能很多项/超长：5px #d8beb9 滚动条（同 shelf .toc）\n   -------------------------------------------------------------------------- */\n.dw-page .dw-settings-columns .dw-subnav {\n  scrollbar-width: thin !important;\n  scrollbar-color: #d8beb9 transparent !important;\n  -webkit-backdrop-filter: none !important;\n  backdrop-filter: none !important;\n}\n.dw-page .dw-settings-columns .dw-subnav::-webkit-scrollbar { width: 5px !important; height: 5px !important; }\n.dw-page .dw-settings-columns .dw-subnav::-webkit-scrollbar-track { background: transparent !important; }\n.dw-page .dw-settings-columns .dw-subnav::-webkit-scrollbar-thumb {\n  background: #d8beb9 !important;\n  border-radius: 99px !important;\n}\n.dw-page .dw-settings-columns .dw-subnav::-webkit-scrollbar-thumb:hover { background: #c9a9a4 !important; }\n\n@media (min-width: 601px) {\n  .dw-page .dw-settings-columns .dw-subnav {\n    padding: 13px 8px 12px 10px !important;\n    gap: 4px !important;\n    border: 1px solid var(--sk-line) !important;\n    border-radius: 13px !important;\n    background-color: var(--sk-paper) !important;\n    background-image:\n      var(--sk-grain),\n      radial-gradient(circle at 1px 1px, rgba(125, 79, 74, .07) 1px, transparent 1.3px),\n      radial-gradient(360px 260px at 100% 0%, rgba(255, 253, 247, .7), transparent 72%),\n      linear-gradient(165deg, #fffcf6 0%, #faf3e8 55%, #f6ede1 100%) !important;\n    background-size: 180px 180px, 19px 19px, auto, auto !important;\n    background-repeat: repeat, repeat, no-repeat, no-repeat !important;\n    box-shadow:\n      0 16px 28px -20px rgba(89, 45, 48, .42),\n      0 3px 0 rgba(119, 72, 67, .05),\n      inset 0 0 0 1px rgba(255, 255, 255, .52),\n      inset 0 0 0 2px rgba(150, 95, 87, .05) !important;\n  }\n}\n\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item {\n  position: relative;\n  flex: 0 0 auto;\n  gap: 7px;\n  min-height: 36px;\n  padding: 7px 8px 7px 9px;\n  border: 1px solid transparent;\n  border-radius: 9px;\n  background: transparent !important;\n  color: #48343d !important;\n  font-family: var(--sk-serif) !important;\n  font-size: 13.5px !important;\n  font-weight: 700 !important;\n  line-height: 1.3 !important;\n  letter-spacing: .03em !important;\n  box-shadow: none !important;\n  transition: background .16s, border-color .16s, box-shadow .16s, color .16s;\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item:hover {\n  background: rgba(255, 251, 244, .88) !important;\n  border-color: rgba(171, 114, 119, .16) !important;\n  color: #5b3547 !important;\n  transform: none !important;\n  box-shadow: none !important;\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item:active { transform: none !important; }\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item:focus-visible {\n  outline: 2px solid var(--sk-berry) !important;\n  outline-offset: 2px !important;\n}\n/* 选中：shelf .toc-item.is-active（淡玫纸渐变 + inset 酒红书脊 + 玫红字） */\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"],\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-selected=\"true\"] {\n  background: linear-gradient(98deg, rgba(249, 229, 221, .96) 0%, rgba(253, 243, 234, .82) 60%, rgba(255, 250, 243, .48) 100%) !important;\n  border-color: rgba(161, 86, 103, .24) !important;\n  color: #6d3348 !important;\n  transform: none !important;\n  box-shadow: inset 3px 0 0 #9c4e62, 0 4px 10px rgba(100, 57, 52, .08) !important;\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on:hover,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"]:hover,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-selected=\"true\"]:hover {\n  background: linear-gradient(98deg, rgba(249, 229, 221, 1) 0%, rgba(253, 243, 234, .9) 60%, rgba(255, 250, 243, .58) 100%) !important;\n  border-color: rgba(161, 86, 103, .32) !important;\n  color: #6d3348 !important;\n  box-shadow: inset 3px 0 0 #9c4e62, 0 4px 10px rgba(100, 57, 52, .1) !important;\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on:active,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"]:active { transform: none !important; }\n\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-ic {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex: none;\n  width: 22px;\n  height: 22px;\n  border: 0;\n  border-radius: 50%;\n  background: transparent !important;\n  color: var(--sk-berry) !important;\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-ic svg { display: block; width: 15px; height: 15px; }\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item:hover .dw-subnav-ic { color: var(--sk-berry-deep) !important; }\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on .dw-subnav-ic,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"] .dw-subnav-ic,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-selected=\"true\"] .dw-subnav-ic {\n  background: rgba(255, 250, 242, .62) !important;\n  color: #9c4e62 !important;\n  box-shadow: inset 0 0 0 1px rgba(161, 86, 103, .18);\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-dot {\n  display: block;\n  width: 5px;\n  height: 5px;\n  border-radius: 50%;\n  background: var(--sk-berry-soft) !important;\n  box-shadow: 0 0 0 2px rgba(181, 107, 124, .13) !important;\n  transition: background .16s, box-shadow .16s, transform .16s;\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item:hover .dw-subnav-dot {\n  background: var(--sk-berry) !important;\n  transform: scale(1.12);\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on .dw-subnav-dot,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"] .dw-subnav-dot,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-selected=\"true\"] .dw-subnav-dot {\n  background: #9c4e62 !important;\n  box-shadow: 0 0 0 2px rgba(156, 78, 98, .16) !important;\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-label {\n  flex: 1 1 auto;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n/* 「当前」小标：shelf 目录里的日期/小注那样用无底的小字，不做胶囊 */\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-mark {\n  flex: none;\n  margin-left: auto;\n  padding: 0 1px !important;\n  border: 0 !important;\n  border-radius: 0 !important;\n  background: transparent !important;\n  color: #a08d8e !important;\n  font-family: var(--sk-sans) !important;\n  font-size: 8.5px !important;\n  line-height: 1.2 !important;\n  font-weight: 600 !important;\n  letter-spacing: .08em !important;\n  white-space: nowrap;\n}\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on .dw-subnav-mark,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"] .dw-subnav-mark,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-selected=\"true\"] .dw-subnav-mark {\n  color: #a24e62 !important;\n  background: transparent !important;\n  border-color: transparent !important;\n}\n\n/* --------------------------------------------------------------------------\n   4. 右三级正文：保持 .dw-main > .dw-content 独立滚动；仅修滚动条与纸面空间\n   -------------------------------------------------------------------------- */\n.dw-page .dw-settings-columns .dw-main > .dw-content {\n  padding-top: 10px !important; /* 给纸卡顶部和纸胶带留 1–2px，不改变滚动归属 */\n  scrollbar-width: thin !important;\n  scrollbar-color: #d8beb9 transparent !important;\n}\n.dw-page .dw-settings-columns .dw-main > .dw-content::-webkit-scrollbar { width: 5px !important; height: 5px !important; }\n.dw-page .dw-settings-columns .dw-main > .dw-content::-webkit-scrollbar-track { background: transparent !important; }\n.dw-page .dw-settings-columns .dw-main > .dw-content::-webkit-scrollbar-thumb {\n  background: #d8beb9 !important;\n  border-radius: 99px !important;\n}\n.dw-page .dw-settings-columns .dw-main > .dw-content::-webkit-scrollbar-thumb:hover { background: #c9a9a4 !important; }\n\n/* 所有页内局部滚动条（人设/记录/QQ/档案…）统一成 shelf .diary-body / .toc 的 5px #d8beb9；\n   排除 .dw-cottage（全屏小屋/气泡，归房间，本皮肤不碰） */\n.dw-page .dw-content *:not(.dw-cottage):not(.dw-cottage *) { scrollbar-color: #d8beb9 transparent !important; }\n.dw-page .dw-content *:not(.dw-cottage):not(.dw-cottage *)::-webkit-scrollbar { width: 5px !important; height: 5px !important; }\n.dw-page .dw-content *:not(.dw-cottage):not(.dw-cottage *)::-webkit-scrollbar-track { background: transparent !important; }\n.dw-page .dw-content *:not(.dw-cottage):not(.dw-cottage *)::-webkit-scrollbar-thumb { background: #d8beb9 !important; border-radius: 99px !important; }\n.dw-page .dw-content *:not(.dw-cottage):not(.dw-cottage *)::-webkit-scrollbar-thumb:hover { background: #c9a9a4 !important; }\n\n/* 右侧正文卡：shelf .sheet / .print / .ov-card 的暖纸底 + 细棕边 + 纸影 */\n.dw-page .dw-card:not(.dw-cottage *) {\n  border: 1px solid rgba(143, 95, 84, .24) !important;\n  border-radius: 11px !important;\n  background-color: #fcf8f0 !important;\n  background-image:\n    var(--sk-grain),\n    radial-gradient(circle at 1px 1px, rgba(125, 79, 74, .07) 1px, transparent 1.3px),\n    radial-gradient(600px 240px at 12% 0%, rgba(255, 253, 248, .9), transparent 72%),\n    linear-gradient(160deg, #fdf9f1 0%, #faf3e8 55%, #f7efe4 100%) !important;\n  background-size: 180px 180px, 19px 19px, auto, auto !important;\n  background-repeat: repeat, repeat, no-repeat, no-repeat !important;\n  color: var(--sk-ink);\n  box-shadow:\n    0 1px 0 rgba(255, 255, 255, .55) inset,\n    0 10px 22px -16px rgba(100, 55, 52, .34),\n    0 2px 0 rgba(119, 72, 67, .05) !important;\n}\n/* 每张卡左上角：和纸胶带（shelf .print-tape / .art-info::before） */\n.dw-page .dw-card:not(.dw-cottage *)::before {\n  content: \"\" !important;\n  position: absolute !important;\n  left: 24px !important;\n  top: -9px !important;\n  width: 62px !important;\n  height: 18px !important;\n  background:\n    repeating-linear-gradient(90deg, rgba(255, 248, 232, .3) 0 5px, transparent 5px 10px),\n    linear-gradient(90deg, rgba(206, 145, 128, .9), rgba(232, 190, 162, .84)) !important;\n  border: 0 !important;\n  border-radius: 0 !important;\n  box-shadow: 0 3px 5px rgba(80, 45, 39, .17) !important;\n  clip-path: polygon(2% 6%, 9% 0, 92% 3%, 100% 10%, 97% 92%, 89% 100%, 7% 96%, 0 86%);\n  transform: rotate(-2.5deg) !important;\n  opacity: .95 !important;\n  pointer-events: none;\n  z-index: 4;\n}\n/* 卡片标题：shelf .art-title / .entry-title 的衬线酒红墨字 + ❖ 小饰 */\n.dw-page .dw-card h4:not(.dw-cottage *) {\n  color: var(--sk-title-soft) !important;\n  font-family: var(--sk-serif) !important;\n  font-weight: 700 !important;\n  letter-spacing: .12em !important;\n}\n.dw-page .dw-card h4:not(.dw-cottage *)::before {\n  content: \"❖\" !important;\n  width: auto !important;\n  height: auto !important;\n  background: none !important;\n  border-radius: 0 !important;\n  color: #b6737c !important;\n  font-family: var(--sk-serif) !important;\n  font-size: 10px !important;\n  font-weight: 400 !important;\n  line-height: 1 !important;\n}\n.dw-page .dw-card .dw-big { color: var(--sk-plum) !important; font-family: var(--sk-serif) !important; }\n.dw-page .dw-card .dw-welcome h3 { color: var(--sk-title-soft) !important; letter-spacing: .08em !important; }\n.dw-page .dw-card .dw-quote { border-left: 2px solid #b6737c !important; color: #5b3d48 !important; }\n.dw-page .dw-card .dw-steps li:before { color: var(--sk-berry) !important; border-color: #b6737c !important; }\n.dw-page .dw-card .dw-kv dt { color: var(--sk-ink-soft) !important; }\n.dw-page .dw-card .dw-muted { color: var(--sk-ink-soft) !important; }\n.dw-page .dw-card .dw-hint { color: var(--sk-ink-soft) !important; }\n\n/* 链接：shelf .rs-md a（#96552a 棕墨 + 下划线） */\n.dw-page .dw-content a:not(.dw-btn):not(.dw-cottage *) {\n  color: var(--sk-link) !important;\n  text-decoration: underline !important;\n  text-decoration-color: rgba(150, 85, 42, .42) !important;\n  text-decoration-thickness: 1px !important;\n  text-underline-offset: .18em !important;\n}\n.dw-page .dw-content a:not(.dw-btn):not(.dw-cottage *):hover {\n  color: #6f3c1f !important;\n  text-decoration-color: #6f3c1f !important;\n}\n\n/* 正文卡里的按钮：shelf .action / .rs-retry 的纸钮或深玫红实底胶囊 */\n.dw-page .dw .dw-btn:not(.dw-cottage *) {\n  border: 1px solid rgba(126, 68, 85, .28) !important;\n  border-radius: 999px !important;\n  background: #fffaf3 !important;\n  color: #7a4157 !important;\n  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .65) !important;\n  transition: background .18s, border-color .18s, color .18s, box-shadow .18s, transform .18s;\n}\n.dw-page .dw .dw-btn:not(.dw-cottage *):hover {\n  background: #fffdf8 !important;\n  border-color: rgba(126, 68, 85, .48) !important;\n  color: #6f3349 !important;\n  box-shadow: 0 5px 10px rgba(108, 56, 63, .11) !important;\n  transform: translateY(-1px);\n}\n.dw-page .dw .dw-btn.primary:not(.dw-cottage *) {\n  background: linear-gradient(145deg, #a9596e 0%, #8e4359 54%, #79374d 100%) !important;\n  border-color: #743447 !important;\n  color: #fff8ee !important;\n  box-shadow: 0 5px 12px rgba(97, 39, 52, .22), inset 0 1px 0 rgba(255, 255, 255, .17) !important;\n}\n.dw-page .dw .dw-btn.primary:not(.dw-cottage *):hover {\n  background: linear-gradient(145deg, #b46177, #934a60) !important;\n  border-color: #743447 !important;\n  color: #fffdf7 !important;\n}\n.dw-page .dw .dw-btn:disabled:not(.dw-cottage *) {\n  opacity: .55 !important;\n  cursor: default !important;\n  box-shadow: none !important;\n  transform: none !important;\n}\n.dw-page .dw .dw-btn:focus-visible:not(.dw-cottage *) {\n  outline: 2px solid var(--sk-berry) !important;\n  outline-offset: 2px !important;\n}\n\n/* 输入框 / 下拉 / 文本域：shelf .search / .art-info 的浅纸底、1px 暖棕边、10px 圆角 */\n.dw-page .dw :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], input[type=\"time\"], input[type=\"date\"], select, textarea):not(.dw-world-select):not(.dw-cottage *) {\n  border: 1px solid #e4d1c5 !important;\n  border-radius: 9px !important;\n  background-color: #fffaf3 !important;\n  color: #45343b !important;\n  box-shadow: inset 0 1px 2px rgba(89, 58, 49, .045), 0 1px 0 rgba(255, 255, 255, .65) !important;\n  caret-color: var(--sk-berry);\n}\n.dw-page .dw :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], input[type=\"time\"], input[type=\"date\"], select, textarea):not(.dw-world-select):not(.dw-cottage *):hover {\n  border-color: #d3b9ab !important;\n}\n.dw-page .dw :is(input[type=\"text\"], input[type=\"number\"], input[type=\"password\"], input[type=\"datetime-local\"], input[type=\"time\"], input[type=\"date\"], select, textarea):not(.dw-world-select):not(.dw-cottage *):focus {\n  outline: none !important;\n  border-color: #b56b7c !important;\n  background-color: #fffcf6 !important;\n  box-shadow: 0 0 0 3px rgba(166, 95, 110, .14), inset 0 1px 2px rgba(89, 58, 49, .035) !important;\n}\n.dw-page .dw input:not(.dw-cottage *)::placeholder,\n.dw-page .dw textarea:not(.dw-cottage *)::placeholder { color: #b09b95 !important; }\n.dw-page .dw select option:not(.dw-cottage *) { background: #fcf7ed !important; color: var(--sk-ink) !important; }\n.dw-page .dw-content input[type=\"checkbox\"]:not(.dw-cottage *),\n.dw-page .dw-content input[type=\"radio\"]:not(.dw-cottage *) { accent-color: var(--sk-berry) !important; }\n\n/* 分段开关：shelf 选中页签的迷你版（纸底 + 深玫红实底） */\n.dw-page .dw-seg {\n  border: 1px solid #e3d0c4 !important;\n  border-radius: 9px !important;\n  background: rgba(255, 250, 242, .6) !important;\n  overflow: hidden;\n}\n.dw-page .dw-seg button {\n  border-left-color: #e8d7cb !important;\n  background: #fffaf3 !important;\n  color: #7a4157 !important;\n  transition: background .16s, color .16s;\n}\n.dw-page .dw-seg button:hover { background: #fff0e8 !important; color: #6f3349 !important; }\n.dw-page .dw-seg button.on {\n  background: linear-gradient(145deg, #a9596e, #79374d) !important;\n  color: #fff8ee !important;\n}\n.dw-page .dw-seg button:disabled { opacity: .5 !important; cursor: default !important; }\n\n/* 小标签 / 引用 / 预览 / 代码 / 日记 / 局部纸面 */\n.dw-page .dw-chip {\n  border-color: rgba(152, 77, 98, .28) !important;\n  background: #fffaf2 !important;\n  color: #8a4b57 !important;\n}\n.dw-page .dw-preview,\n.dw-page .dw-code {\n  border-color: #e3d0c4 !important;\n  border-radius: 9px !important;\n  background: #fffaf3 !important;\n  color: #4a353d !important;\n}\n.dw-page .dw-content pre.dw-diary,\n.dw-page .dw-content .dw-hit pre.dw-diary {\n  background: #fffaf3 !important;\n  border-color: rgba(168, 104, 109, .3) !important;\n  border-radius: 9px !important;\n  color: #4a353d !important;\n}\n.dw-page .dw-content .dw-bar {\n  background: linear-gradient(180deg, rgba(252, 247, 237, 0), rgba(250, 243, 232, .97) 45%) !important;\n  border-top-color: rgba(121, 74, 78, .26) !important;\n}\n.dw-page .dw-content[data-dw-tab=\"overview\"] .dw-card .dw-turns > .dw-setting {\n  background: #fbf5ea !important;\n  border-top-color: rgba(121, 74, 78, .22) !important;\n}\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > div:has(> form.dw-setting),\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > .dw-setting:has(> span.dw-muted) {\n  background: linear-gradient(165deg, #fffcf6, #f9f2e8) !important;\n  border-color: var(--sk-line) !important;\n  border-radius: 10px !important;\n  box-shadow: 0 2px 0 rgba(119, 72, 67, .05), 0 10px 16px -14px rgba(100, 55, 52, .34) !important;\n}\n.dw-page .dw-content[data-dw-tab=\"archive\"] > .dw-pane > .dw-card > .dw-hit {\n  background: rgba(255, 250, 242, .62) !important;\n  border-color: rgba(143, 95, 84, .22) !important;\n  border-radius: 9px !important;\n}\n.dw-page .dw-content[data-dw-tab=\"qq\"] > .dw-pane > .dw-card > h4 {\n  background: linear-gradient(180deg, #fdf9f1, #fbf4ea) !important;\n  border-radius: 10px 10px 0 0 !important;\n}\n.dw-page .dw-content[data-dw-tab=\"appearance\"] .dw-card > .dw-setting {\n  background: rgba(255, 250, 242, .62) !important;\n  border-color: rgba(168, 104, 109, .24) !important;\n  border-radius: 9px !important;\n}\n.dw-page .dw-newworld { border-top-color: rgba(121, 74, 78, .22) !important; }\n.dw-page .dw-turn { border-top-color: rgba(121, 74, 78, .16) !important; }\n.dw-page .dw-layer { border-bottom-color: rgba(121, 74, 78, .2) !important; }\n.dw-page .dw-layer label { color: #6f3348 !important; }\n.dw-page .dw-meter { background: rgba(143, 95, 84, .16) !important; }\n.dw-page .dw-meter i { background: linear-gradient(90deg, #984d62, #d596a0) !important; }\n\n/* VA-CfC 小图表：沿用粉版结构，配色换成 shelf 的 berry / 玫红 / 暖纸 */\n.dw-page .dw-va-voice-box {\n  background: rgba(248, 229, 220, .55) !important;\n  border-color: rgba(168, 104, 109, .28) !important;\n  border-radius: 9px !important;\n}\n.dw-page .dw-va-subhead,\n.dw-page .dw-va-hint,\n.dw-page .dw-va-legend { color: var(--sk-ink-soft) !important; }\n.dw-page .dw-va-plot .dw-va-frame { fill: rgba(248, 229, 220, .5) !important; stroke: rgba(168, 104, 109, .22) !important; }\n.dw-page .dw-va-zero { stroke: #b56b7c !important; stroke-opacity: .4 !important; }\n.dw-page .dw-va-series,\n.dw-page .dw-va-path { stroke: #984d62 !important; }\n.dw-page .dw-va-event { stroke: #fcf7ed !important; }\n.dw-page .dw-va-now-ring,\n.dw-page .dw-va-line-now-ring { stroke: #984d62 !important; }\n.dw-page .dw-va-line-now-label,\n.dw-page .dw-va-now-label { stroke: #fcf7ed !important; fill: #6d3348 !important; }\n.dw-page .dw-va-event:hover,\n.dw-page .dw-va-event:focus-visible { stroke: #6d3348 !important; }\n.dw-page .dw-va-mini-btn {\n  background: #fffaf3 !important;\n  border-color: #e4d1c5 !important;\n  color: #7a4157 !important;\n}\n.dw-page .dw-va-mini-btn:hover,\n.dw-page .dw-va-mini-btn:focus-visible { color: #6f3349 !important; border-color: #b56b7c !important; }\n\n/* 通用 focus-visible：只针对页面里的导航/正文交互件；房间组件 .dw-cottage 除外 */\n.dw-page .dw nav.dw-bigtags button:focus-visible,\n.dw-page .dw-settings-columns .dw-subnav button:focus-visible,\n.dw-page .dw-present-tools button:focus-visible {\n  outline: 2px solid var(--sk-berry) !important;\n  outline-offset: 2px !important;\n}\n\n/* --------------------------------------------------------------------------\n   5. 响应式：不动 600px 以下原有的「二级折到上方横排」骨架，只换成暖纸配色；\n      导航/二级在窄屏下可横滚，滚动条保持 5px #d8beb9。\n   -------------------------------------------------------------------------- */\n@media (max-width: 620px) {\n  .dw-page .dw nav.dw-bigtags { gap: 6px !important; padding: 10px 0 11px !important; }\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag {\n    min-height: 46px;\n    padding: 7px 9px !important;\n    gap: 5px !important;\n  }\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag b,\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag .dw-bigtag-label {\n    font-size: 13.5px !important;\n    letter-spacing: .08em !important;\n  }\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-ic,\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-icon { width: 24px !important; height: 24px !important; }\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-ic svg,\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-icon svg { width: 14px !important; height: 14px !important; }\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag small,\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag .dw-bigtag-count { font-size: 9px !important; }\n}\n\n@media (max-width: 600px) {\n  .dw-page .dw-settings-columns .dw-subnav {\n    gap: 6px !important;\n    padding: 8px 9px !important;\n    border: 1px solid var(--sk-line) !important;\n    border-radius: 13px !important;\n    background-color: var(--sk-paper) !important;\n    background-image:\n      var(--sk-grain),\n      radial-gradient(circle at 1px 1px, rgba(125, 79, 74, .07) 1px, transparent 1.3px),\n      linear-gradient(165deg, #fffcf6 0%, #faf3e8 55%, #f6ede1 100%) !important;\n    background-size: 180px 180px, 19px 19px, auto !important;\n    background-repeat: repeat, repeat, no-repeat !important;\n    box-shadow: 0 10px 22px -18px rgba(89, 45, 48, .4), inset 0 0 0 1px rgba(255, 255, 255, .5) !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item {\n    flex: 0 0 auto;\n    width: auto;\n    min-height: 34px;\n    gap: 6px !important;\n    padding: 6px 10px !important;\n    border: 1px solid #e3cfc4 !important;\n    border-radius: 10px !important;\n    background: linear-gradient(180deg, #fbf3ea, #f8ede3) !important;\n    color: #48363d !important;\n    box-shadow: 0 2px 0 rgba(119, 72, 67, .05) !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item:hover {\n    background: #fffaf3 !important;\n    border-color: rgba(166, 99, 111, .38) !important;\n    color: #4a303a !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on,\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"],\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-selected=\"true\"] {\n    background: linear-gradient(145deg, #a9596e 0%, #8e4359 54%, #79374d 100%) !important;\n    border-color: #743447 !important;\n    color: #fff9ef !important;\n    box-shadow: 0 5px 11px rgba(93, 41, 54, .24), inset 0 1px 0 rgba(255, 255, 255, .18) !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-ic {\n    width: 22px;\n    height: 22px;\n    background: #fffaf2 !important;\n    color: #8a4056 !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on .dw-subnav-ic,\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"] .dw-subnav-ic {\n    background: rgba(255, 246, 235, .16) !important;\n    color: #ffe9d4 !important;\n    box-shadow: none;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-dot {\n    background: #b56b7c !important;\n    box-shadow: 0 0 0 2px rgba(181, 107, 124, .13) !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on .dw-subnav-dot,\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"] .dw-subnav-dot {\n    background: #ffe9d4 !important;\n    box-shadow: 0 0 0 2px rgba(255, 233, 212, .2) !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-mark { color: #a08d8e !important; }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on .dw-subnav-mark,\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"] .dw-subnav-mark {\n    color: rgba(255, 238, 224, .74) !important;\n  }\n}\n\n/* 减少动态：保留原有媒体查询，并关掉本皮肤引入的位移/过渡 */\n@media (prefers-reduced-motion: reduce) {\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag,\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-ic,\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item,\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-dot,\n  .dw-page .dw .dw-btn,\n  .dw-page .dw-ghost,\n  .dw-page .dw-power,\n  .dw-page .dw-present-tools button {\n    transition: none !important;\n    animation: none !important;\n  }\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag:hover,\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag.on,\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag.on:hover,\n  .dw-page .dw-power:hover,\n  .dw-page .dw-ghost:hover,\n  .dw-page .dw .dw-btn:hover {\n    transform: none !important;\n  }\n}\n\n/* ==========================================================================\n   [LEAD FIX 18:16] 选中项长标签完整显示 + 720 高左列不出现第二条滚动条\n   1) 选中项带「当前」小标时，168px 栏内 label 仅 73px，7 字标签被省略；\n      选中态仍由淡玫纸 + 酒红书脊 + 玫红字 + 圆点表达，故选中时隐藏小标，\n      label 得到 100px，13 项里最长的「回顾后自动压缩」(97px) 可完整显示。\n   2) 1280×720 左列高 403px，而 13 个概览分项 ×40px 会把目录撑到 525px，\n      出现左列自己的竖滚动条；<=760px 高时收紧行高/间距，使 13 行一次\n      全部可见（392px），只有右侧正文独立滚动，符合“滚动条只在正文右侧”。\n   ========================================================================== */\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item.on .dw-subnav-mark,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-current=\"page\"] .dw-subnav-mark,\n.dw-page .dw-settings-columns .dw-subnav .dw-subnav-item[aria-selected=\"true\"] .dw-subnav-mark {\n  display: none !important;\n}\n@media (min-width: 601px) and (max-height: 760px) {\n  .dw-page .dw-settings-columns .dw-subnav {\n    gap: 1px !important;\n    padding: 8px 8px 7px 10px !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item {\n    min-height: 26px;\n    padding: 2px 8px 2px 9px;\n    line-height: 1.25 !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-ic {\n    width: 16px;\n    height: 16px;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-ic svg {\n    width: 12px;\n    height: 12px;\n  }\n}"; document.head.appendChild(skinTag) } } catch (e) {}
          // 2026-12-30 19:47 (H3 layout): left subnav 168->240 + fixed right paper frame. CSS only, appended after skin.
          try { if (!document.getElementById('dsh-world-settings-layout')) { var layoutTag = document.createElement('style'); layoutTag.id = 'dsh-world-settings-layout'; layoutTag.textContent = "/* ==========================================================================\n   H3 layout pass · 2026-12-30 19:47\n   Only host-client layout/CSS. No tab groups / labels / sub-items / functions.\n   1) Left subnav: 168px -> 240px, 14px labels / roomier rows on tall screens;\n      graceful degradation 200px at ~800 and 180px compact column at 601-760;\n      <=600 keeps the existing horizontal subnav.\n   2) Right body: .dw-main is one fixed warm-paper frame (same slot/size/edge/\n      grain/shadow for every tab); .dw-content is transparent and scrolls inside;\n      .dw-card becomes a light slip on the paper (tape + titles kept).\n   ========================================================================== */\n\n/* ---------- 1. left subnav: 240px on desktop, roomy 38px rows at tall screens (lead tweak 20:09) ---------- */\n@media (min-width: 601px) {\n  .dw-page .dw-settings-columns .dw-subnav {\n    flex: 0 0 240px !important;\n    width: 240px !important;\n    min-width: 228px !important;\n    max-width: 248px !important;\n    padding: 14px 10px 13px 13px !important;\n    gap: 4px !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item {\n    min-height: 38px !important;\n    padding: 7px 11px 7px 12px !important;\n    gap: 9px !important;\n    font-size: 14px !important;\n    line-height: 1.4 !important;\n    letter-spacing: .02em !important;\n    border-radius: 10px !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-ic {\n    width: 22px !important;\n    height: 22px !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-ic svg {\n    width: 15px !important;\n    height: 15px !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-mark {\n    font-size: 10px !important;\n    letter-spacing: .05em !important;\n  }\n}\n\n/* ~800px: give the main area more room back (200px) */\n@media (min-width: 601px) and (max-width: 900px) {\n  .dw-page .dw-settings-columns .dw-subnav {\n    flex-basis: 200px !important;\n    width: 200px !important;\n    min-width: 194px !important;\n    max-width: 206px !important;\n  }\n}\n\n/* 601-760px: compact column, still comfortably readable */\n@media (min-width: 601px) and (max-width: 760px) {\n  .dw-page .dw-settings-columns .dw-subnav {\n    flex-basis: 180px !important;\n    width: 180px !important;\n    min-width: 176px !important;\n    max-width: 184px !important;\n    padding: 10px 8px 10px 10px !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item {\n    padding-left: 10px !important;\n    padding-right: 10px !important;\n    gap: 7px !important;\n  }\n}\n\n/* Low viewport (<=820px high): 28px rows + 1px gap so 13 overview items all fit\n   in 1280x720; the 14th (conditional telemetry notice) scrolls with a friendly\n   5px subnav scrollbar. Labels stay 14px. After o-nav-regroup every group has\n   <=8 items, so all items fit in 720 without any subnav scrolling. */\n@media (min-width: 601px) and (max-height: 820px) {\n  .dw-page .dw-settings-columns .dw-subnav {\n    gap: 1px !important;\n    padding: 8px 8px 7px 11px !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-item {\n    min-height: 28px !important;\n    padding: 4px 10px 4px 11px !important;\n    line-height: 1.32 !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-ic {\n    width: 18px !important;\n    height: 18px !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-ic svg {\n    width: 13px !important;\n    height: 13px !important;\n  }\n  .dw-page .dw-settings-columns .dw-subnav .dw-subnav-mark {\n    font-size: 9px !important;\n  }\n}\n\n/* ---------- 2. fixed paper frame for the right body ---------- */\n.dw-page .dw-settings-columns .dw-main {\n  position: relative;\n  overflow: hidden;\n  box-sizing: border-box;\n  border: 1px solid rgba(141, 96, 85, .26) !important;\n  border-radius: 14px !important;\n  background-color: #fcf8f0 !important;\n  background-image:\n    var(--sk-grain),\n    radial-gradient(circle at 1px 1px, rgba(125, 79, 74, .06) 1px, transparent 1.3px),\n    radial-gradient(620px 300px at 12% -6%, rgba(255, 253, 248, .9), transparent 72%),\n    linear-gradient(165deg, #fdf9f1 0%, #faf3e8 55%, #f6eee2 100%) !important;\n  background-size: 180px 180px, 19px 19px, auto, auto !important;\n  background-repeat: repeat, repeat, no-repeat, no-repeat !important;\n  background-position: 0 0, 0 0, 0 0, 0 0 !important;\n  box-shadow:\n    inset 0 1px 0 rgba(255, 255, 255, .62),\n    inset 0 0 0 2px rgba(150, 95, 87, .035),\n    0 16px 30px -24px rgba(89, 45, 48, .45),\n    0 3px 0 rgba(119, 72, 67, .05) !important;\n}\n\n.dw-page .dw-settings-columns .dw-main > .dw-content {\n  background-color: transparent !important;\n  background-image: none !important;\n  border: 0 !important;\n  box-shadow: none !important;\n  border-radius: 0 !important;\n  padding: 16px 8px 24px 18px !important;\n  scrollbar-gutter: stable !important;\n  scrollbar-width: thin !important;\n  scrollbar-color: #d8beb9 transparent !important;\n}\n\n/* ---------- 3. light cards on the fixed paper (no card-in-card texture) ---------- */\n.dw-page .dw-settings-columns .dw-main > .dw-content .dw-card:not(.dw-cottage *) {\n  background-color: rgba(255, 252, 246, .62) !important;\n  background-image: none !important;\n  border: 1px solid rgba(143, 95, 84, .17) !important;\n  box-shadow:\n    inset 0 1px 0 rgba(255, 255, 255, .62),\n    0 1px 2px rgba(119, 72, 67, .04) !important;\n}\n\n/* ---------- 4. narrower variants: trim frame/content padding, keep the box ---------- */\n@media (min-width: 601px) and (max-width: 900px) {\n  .dw-page .dw-settings-columns .dw-main > .dw-content {\n    padding: 14px 6px 22px 14px !important;\n  }\n}\n\n@media (max-width: 600px) {\n  .dw-page .dw-settings-columns .dw-main {\n    border-radius: 13px !important;\n  }\n  .dw-page .dw-settings-columns .dw-main > .dw-content {\n    padding: 12px 5px 18px 12px !important;\n  }\n}\n\n\n/* PROBE-ONLY candidate for the 19:52 longer top labels (not applied to any source).\n   Goal: keep the five big tags from clipping on 601-790px windows, including 620 & 760.\n   Appended after the skin/layout CSS, so same specificity + later order wins. */\n\n/* 601-790: reuse the existing <=620 compact header sizing so the five new longer\n   labels (概览/人设/记忆与对话/连接/系统) fit continuously instead of only at <=620. */\n@media (min-width: 601px) and (max-width: 790px) {\n  .dw-page .dw nav.dw-bigtags { gap: 6px !important; padding: 10px 0 11px !important; }\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag { min-height: 46px; padding: 7px 9px !important; gap: 5px !important; }\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag b,\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag .dw-bigtag-label { font-size: 13.5px !important; letter-spacing: .08em !important; }\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-ic,\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-icon { width: 24px !important; height: 24px !important; }\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-ic svg,\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-icon svg { width: 14px !important; height: 14px !important; }\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag small,\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag .dw-bigtag-count { font-size: 9px !important; }\n}\n\n/* <=660: one more step so 601-635 (where compact widths 584 > nav width) still fit. */\n@media (max-width: 660px) {\n  .dw-page .dw nav.dw-bigtags { gap: 4px !important; }\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag { padding: 7px 7px !important; gap: 4px !important; }\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-ic,\n  .dw-page .dw nav.dw-bigtags .dw-bigtag-icon { width: 21px !important; height: 21px !important; }\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag b,\n  .dw-page .dw nav.dw-bigtags button.dw-bigtag .dw-bigtag-label { letter-spacing: .03em !important; }\n}\n"; document.head.appendChild(layoutTag) } } catch (e) {}
        }
      } catch (e) {}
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
          h('div', { className: 'dw-muted' }, props.enabled === false
            ? '内置收藏相册工具已关闭（photos.enabled: false），不再向家会话注册 keep_photo / list_photos / forget_photo。已有收藏文件与索引仍保留，以下为只读记录。'
            : '我用 keep_photo 收藏照片。列表只读取说明，点开才加载图片。'),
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
    /** 分层人设：每层一张卡，右边是她实际读到的样子；人设卡只填入基础人设编辑框，保存前不改磁盘。 */
    function PersonaEditor(props) {
      var state = useState(null), persona = state[0], setPersona = state[1]
      var savedState = useState(null), saved = savedState[0], setSaved = savedState[1]
      var cardsState = useState([]), cards = cardsState[0], setCards = cardsState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      useEffect(function () {
        api('prompts').then(function (b) { setPersona(b.persona); setSaved(b.persona); setCards(list(b.personaCards)) }, function (e) { setMsg('读取失败：' + (e.message || e)) })
      }, [])
      if (!persona) return h('div', { className: 'dw-muted' }, msg || '读取中…')
      var dirty = JSON.stringify(persona) !== JSON.stringify(saved)
      function set(key, value) { var next = Object.assign({}, persona); next[key] = value; setPersona(next); setMsg('') }
      function fillCard(card) {
        setPersona(applyPersonaCard(card))
        setMsg('已填入「' + card.title + '」，点「保存人设」写入 persona.md。')
      }
      function clearPersona() {
        setPersona(applyPersonaCard(null))
        setMsg('已清空，点「保存人设」写入（全部留空会移除 persona.md）。')
      }
      function save() {
        setBusy(true)
        post('persona', persona).then(function () { setSaved(persona); setMsg('已保存。当前会话默认在下次压缩、久未开口变冷或新开会话时生效；想让家会话下轮立即生效，可点击上方的「仅应用已保存设置」。'); if (props.onSaved) props.onSaved() },
          failedTo(setMsg)).then(function () { setBusy(false) })
      }
      var preview = renderPersona(persona)
      return h('div', { className: 'dw-pane' },
        h(Card, { title: '我是谁' },
          h('div', { className: 'dw-muted' }, '在这个世界的会话中，系统提示词按「我」→ 世界提示词 → 这里的人设 的顺序组装。DSH 里的系统人设不会自动带入，需要保留的内容可以复制到这里。建议尽量用第一人称（「我…」）来写，减少视角割裂。'),
          h('div', { className: 'dw-pcard-row', role: 'group', 'aria-label': '人设预设' },
            cards.map(function (card) {
              return h('button', { key: card.id, type: 'button', className: 'dw-btn dw-pcard-btn', title: card.tagline || '', onClick: function () { fillCard(card) } }, card.title)
            }),
            h('button', { key: 'custom', type: 'button', className: 'dw-btn dw-pcard-btn', title: '清空全部人设字段，从空白开始自己写。', onClick: clearPersona }, '自定义')),
          LAYERS.map(function (layer) {
          var common = { id: 'dw-' + layer.key, value: persona[layer.key] || '', onChange: function (e) { set(layer.key, e.target.value) } }
          return h('div', { className: 'dw-layer', key: layer.key },
            h('label', { htmlFor: common.id }, layer.key),
            layer.rows === 1 ? h('input', Object.assign({ type: 'text', className: 'dw-name', placeholder: '比如：鲸鲸' }, common)) : h('textarea', Object.assign({ rows: layer.rows }, common)),
            h('small', null, layer.hint))
        })),
        h(Card, { title: '人设预览', delay: 80 }, preview ? h('pre', { className: 'dw-preview' }, preview) : h('div', { className: 'dw-muted' }, '还没有填写人设。世界提示词仍然生效，留空不会恢复 DSH 的默认身份或系统人设。')),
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
          setLimit({ draft: null, busy: false, message: '已保存。默认在下次压缩、久未开口变冷或新开会话时生效；想让家会话下轮立即生效，可点上方的「仅应用已保存设置」。' })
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

    /** 世界提示词模板：由插件内置统一维护，随版本自动更新；这里保留「我」与「认识目录」注入上限设置及只读预览。 */
    function PromptEditor() {
      var state = useState(null), prompt = state[0], setPrompt = state[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      function load() { api('prompts').then(function (b) { setPrompt(Object.assign({}, b.worldPrompt, { selfMaxChars: b.selfMaxChars, wikiCatalogMaxChars: b.wikiCatalogMaxChars })) }, function (e) { setMsg('读取失败：' + (e.message || e)) }) }
      function savedLimit(field, value) {
        setPrompt(function (current) { return Object.assign({}, current, { [field]: value }) })
      }
      var selfLimit = usePromptLimit(prompt && prompt.selfMaxChars, 'selfMaxChars', 'self-limit', '「我」注入上限（字）', savedLimit)
      var wikiLimit = usePromptLimit(prompt && prompt.wikiCatalogMaxChars, 'wikiCatalogMaxChars', 'wiki-catalog-limit', '「认识目录」注入上限（字）', savedLimit)
      useEffect(load, [])
      if (!prompt) return h('div', { className: 'dw-muted' }, msg || '读取中…')
      var legacyFiles = list(prompt.legacyFiles)
      return h('div', { className: 'dw-pane' },
        h(Card, { title: '世界提示词' },
          selfLimit, wikiLimit,
          h('div', { style: { marginBottom: 8 } }, h('span', { className: 'dw-chip' }, '插件内置 · 随版本自动更新'), ' ',
            h('span', { className: 'dw-muted' }, '世界提示词与闹钟模板由插件统一维护。额外想长期生效的约定可以直接写在「人设 → 补充」里。')),
          legacyFiles.length ? h('div', { className: 'dw-muted', style: { marginBottom: 10, padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8 } },
            '检测到旧版自定义模板文件已不再加载（原文件仍保留在磁盘未被删除），如需沿用其中内容可复制到「人设 → 补充」：',
            legacyFiles.join('、')) : null,
          h('pre', { className: 'dw-preview' }, prompt.text || '')),
        msg ? h('div', { className: 'dw-bar' }, h('span', { className: msg.indexOf('失败') >= 0 ? 'dw-bad' : 'dw-muted' }, msg)) : null)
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
          hasAutoRecall ? h('div', { className: 'dw-muted' }, '新消息提到下方具体事物关键词时，首步自动按该词检索最多 3 条记忆引子。') : null,
          triggers.length ? h('div', { style: { marginTop: 8 } },
            h('div', { className: 'dw-muted' }, '联想关键词（共 ' + triggers.length + ' 个）'),
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 } },
              triggers.slice(triggerAt * TRIGGERS_PER_PAGE, (triggerAt + 1) * TRIGGERS_PER_PAGE).map(function (word, idx) {
                return h('span', { key: word + '-' + idx, style: { padding: '2px 8px', borderRadius: 999, border: '1px solid var(--line)', background: 'var(--paper)', fontSize: 12 } }, word)
              })),
            triggerPages > 1 ? h('div', { className: 'dw-setting' },
              h('button', { className: 'dw-btn', disabled: triggerAt === 0, onClick: function () { setTriggerPage(triggerAt - 1) } }, '上一页'),
              h('span', { className: 'dw-muted' }, '第 ' + (triggerAt + 1) + ' / ' + triggerPages + ' 页'),
              h('button', { className: 'dw-btn', disabled: triggerAt === triggerPages - 1, onClick: function () { setTriggerPage(triggerAt + 1) } }, '下一页')) : null)
            : hasAutoRecall ? h('div', { className: 'dw-muted', style: { marginTop: 6 } }, '还没有联想关键词。她会在聊天或每日回顾里用 memory_trigger_add 添加具体的人名、宠物、地点、项目或话题。') : null,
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
        h('div', { className: 'dw-muted', style: { marginTop: 4 } }, '只算家里的花费，按 DeepSeek 官方价与峰谷时段估算（' + (props.zone || '本地时区') + ' 每日 00:00 重置）。超过后提醒我一次。'),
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
        h('div', { key: 'm' }, h('span', { className: 'dw-big' }, inBlock + turns), h('span', { className: 'dw-muted' }, ' / ' + total + ' 个位置 · 笔记 ' + inBlock + ' 条 + 原文 ' + turns + ' 条')),
        h('div', { key: 'b', className: 'dw-meter' }, h('i', { style: { width: (total ? Math.min(100, Math.round((inBlock + turns) / total * 100)) : 0) + '%' } })),
        h('div', { key: 'd', className: 'dw-muted' }, '约 ' + mem.approxTokens + ' token · 归档 ' + mem.records + ' 条 · 来自 ' + mem.sessions + ' 个会话' + (mem.retiredNotes ? ' · 移出笔记的 ' + mem.retiredNotes + ' 条' : '')),
        typeof mem.chatChars === 'number' ? h('div', { key: 'sz', className: 'dw-muted' }, '聊天 ' + mem.chatChars + ' 字 · 目录 ' + (mem.catalogChars || 0) + ' 字 · 笔记 ' + (mem.notesChars || 0) + ' 字') : null,
        notes && notes.failure ? h('div', { key: 'nf', className: 'dw-muted', role: 'status' }, '笔记暂时读不到。' + notes.failure) : null,
        block ? h('div', { key: 'block' },
          h('div', { className: 'dw-block-limits' }, limitField('notes', '笔记条数'), limitField('turns', '原文条数')),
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
      function body() {
        return [
          props.embedded ? h('div', { key: 'l', className: 'dw-home-label' }, '工作区权限') : null,
          h('div', { key: 'h', className: 'dw-muted' }, '仅用于此工作区新建的会话；已有会话保留各自的权限。'),
          h('div', { key: 's', className: 'dw-setting' },
            h('select', { value: draft, disabled: busy, 'aria-label': '新建会话默认权限', onChange: function (e) { setSelection({ saved: selection.saved, draft: e.target.value }); setMsg('') } },
              workspace.options.map(function (option) { return h('option', { key: option.value, value: option.value, title: option.description }, option.name) })),
            h('button', { className: 'dw-btn', disabled: busy || draft === selection.saved || !selected, onClick: save }, busy ? '保存中…' : '保存')),
          selected && selected.description ? h('div', { key: 'd', className: 'dw-muted' }, selected.description) : null,
          h(Status, { key: 'st', msg: msg }),
        ]
      }
      return props.embedded
        ? h('div', { className: 'dw-home-item' + (props.first ? ' dw-first' : '') }, body())
        : h(Card, { title: '工作区权限' }, body())
    }
    /** 记忆系统总开关：关闭后不注入记忆块、不挂记忆工具、不自动联想也不新记归档，配合关闭外部渠道即为纯聊天。 */
    function MemorySwitch(props) {
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      function toggle(on) {
        setBusy(true)
        post('memory', { enabled: on }).then(function () {
          setMsg(on ? '已开启。记忆块与工具会在下一轮恢复。' : '已关闭。已有记忆保留；配合关闭外部渠道即为纯聊天。')
          if (props.onSaved) props.onSaved()
        }, failedTo(setMsg)).then(function () { setBusy(false) })
      }
      return h('div', { className: 'dw-home-item' + (props.first ? ' dw-first' : '') },
        h('label', { className: 'dw-setting' },
          h('input', { type: 'checkbox', checked: props.on, disabled: busy, 'aria-label': '记忆系统', onChange: function (e) { toggle(e.target.checked) } }),
          ' ', h('b', null, '记忆系统'), h('span', { className: 'dw-muted' }, ' · ' + (props.on ? '已开启' : '已关闭'))),
        h('div', { className: 'dw-muted' }, '关闭后不注入记忆块、不挂记忆工具，也不新记归档；已有记忆保留，配合关闭外部渠道即为纯聊天。'),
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
      function body() {
        return [
          h('label', { key: 'l', className: 'dw-setting' },
            h('input', { type: 'checkbox', checked: props.on, disabled: busy, 'aria-label': '回顾后自动压缩', onChange: function (e) { toggle(e.target.checked) } }),
            ' ', props.embedded ? [h('b', { key: 't' }, '回顾后自动压缩'), h('span', { key: 's', className: 'dw-muted' }, ' · ' + (props.on ? '已开启' : '已关闭'))] : (props.on ? '已开启' : '已关闭')),
          h('div', { key: 'h', className: 'dw-muted' }, '每晚回顾结束、家空闲后，自动压缩一次家会话，换上我刚改写的「我」文件，再重读近期聊天。'),
          h(Status, { key: 'st', msg: msg }),
        ]
      }
      return props.embedded
        ? h('div', { className: 'dw-home-item' + (props.first ? ' dw-first' : '') }, body())
        : h(Card, { title: '回顾后自动压缩' }, body())
    }
    /** 连续性压缩开关：仅在 dsh-world 压缩下生效；宿主自带压缩时置灰并保留已保存偏好。 */
    function ContinuityCompaction(props) {
      var engine = props.homeCompaction
      var unsupported = engine === 'host' || engine === 'unavailable'
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      function toggle(on) {
        setBusy(true)
        post('continuity-compaction', { on: on }).then(function () {
          setMsg(on ? '已开启。下次用 dsh-world 压缩时将参考上一轮摘要保留持续中的状态。' : '已关闭。压缩将只整理本次对话，不合并旧摘要。')
          if (props.onSaved) props.onSaved()
        }, failedTo(setMsg)).then(function () { setBusy(false) })
      }
      var statusText = engine === 'host'
        ? '仅 dsh-world 压缩生效'
        : engine === 'unavailable'
          ? '未加载压缩服务'
          : (props.on ? '已开启' : '已关闭')
      var hint = engine === 'host'
        ? '当前使用的是宿主/预设自带的压缩（如 DSH 默认压缩），本开关不生效；切换到 dsh-world 预设（启用 dsh-world 压缩）后生效。'
        : engine === 'unavailable'
          ? '当前未加载压缩服务，暂无法生效。'
          : engine === 'world'
            ? '开启后压缩会参考上一轮摘要，只保留仍在持续的事项（最多 5 条、约 400 字内），已完结的自动淘汰；下次压缩生效。'
            : '仅在使用 dsh-world 压缩时生效；宿主自带压缩不受影响。'
      return h('div', { className: 'dw-home-item' + (props.first ? ' dw-first' : '') },
        h('label', { className: 'dw-setting' },
          h('input', { type: 'checkbox', checked: Boolean(props.on), disabled: busy || unsupported, 'aria-label': '连续性压缩', onChange: function (e) { toggle(e.target.checked) } }),
          ' ', h('b', null, '连续性压缩'), h('span', { className: 'dw-muted' }, ' · ' + statusText)),
        h('div', { className: 'dw-muted' }, hint),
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
    var TRAIL_KINDS = {
      chat: ['聊天', '#c49a52', '用户找'],
      group: ['群聊', '#5e9696', '群聊'],
      alarm: ['闹钟', '#7a8f6a', '自定钟'],
      followup: ['追问', '#c4553a', 'CfC 推送'],
      expression: ['分享', '#d98a4e', 'CfC 推送'],
      recall: ['回忆', '#6f7fb3', 'CfC 推送'],
      reflection: ['自主思考', '#9a6fb0', '自主思考'],
    }
    var VA_VIEW = { x: -1.04, y: -1.14, w: 2.08, h: 2.28 }
    var VA_QUADRANTS = [['愉快 · 激动', .98, -1.05, 'end'], ['愉快 · 放松', .98, 1.10, 'end'], ['低落 · 乏力', -.98, 1.10, 'start'], ['难受 · 紧张', -.98, -1.05, 'start']]
    function clampNum(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v }
    function signedVa(n) { return (n >= 0 ? '+' : '') + Number(n).toFixed(2) }
    function clockTick(ms, zone, showSec) {
      var iso = new Date(ms).toISOString()
      if (!showSec) return clock(iso, zone)
      try { return new Date(ms).toLocaleTimeString('zh-CN', { timeZone: zone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' }) } catch (e) { return clock(iso, zone) }
    }
    function trailKindLabel(kind) {
      var info = kind && TRAIL_KINDS[kind]
      if (!info) return '事件'
      return info[2] && info[2] !== info[0] ? info[0] + '（' + info[2] + '）' : info[0]
    }
    function trailItemKey(item) { return item ? (item.t + '|' + (item.k || (item.isNow ? 'now' : ''))) : '' }
    function trailVaText(v, a) { return 'V ' + signedVa(v) + ' · A ' + signedVa(a) }
    function trailTitle(item, zone) {
      var head = item.isNow ? ('此刻' + (item.k ? ' · ' + trailKindLabel(item.k) : '')) : trailKindLabel(item.k)
      var when = item.t ? (item.isNow ? '（' + local(item.t, zone) + '）' : local(item.t, zone) + ' ') : ''
      return (item.isNow ? head + when : when + head) + ' · V ' + signedVa(item.v) + ' A ' + signedVa(item.a)
    }
    function isTrailEventPoint(p) {
      return Boolean(p && Number.isFinite(p.v) && Number.isFinite(p.a) && p.k && TRAIL_KINDS[p.k])
    }
    function useWheelZoom(ref, active, handler) {
      var fnRef = useRef(handler)
      fnRef.current = handler
      useEffect(function () {
        var el = ref.current
        if (!active || !el || !el.addEventListener) return
        var listener = function (e) { fnRef.current(e) }
        el.addEventListener('wheel', listener, { passive: false })
        return function () { el.removeEventListener('wheel', listener) }
      }, [active])
    }
    function trailTip(item, zone, leftPct, topPct) {
      var isNow = item.isNow === true
      var info = item.k && TRAIL_KINDS[item.k]
      var color = isNow ? 'var(--ink)' : info ? info[1] : 'var(--gold)'
      var title = isNow ? '此刻' : trailKindLabel(item.k)
      var lx = clampNum(leftPct, 0, 100), ty = clampNum(topPct, 0, 100)
      var align = lx < 20 ? ' left' : lx > 80 ? ' right' : ''
      var vert = ty < 26 ? ' below' : ''
      return h('div', {
        className: 'dw-va-tip' + align + vert,
        role: 'tooltip',
        style: { left: lx.toFixed(2) + '%', top: ty.toFixed(2) + '%' },
      },
        h('div', { className: 'dw-va-tip-head' },
          h('i', { style: { background: color } }),
          h('span', null, title)),
        item.t ? h('div', { className: 'dw-va-tip-meta' }, local(item.t, zone)) : null,
        h('div', null, trailVaText(item.v, item.a)))
    }
    function trailZoomBar(scale, onReset) {
      if (!(scale > 1.01)) return null
      return h('span', { className: 'dw-va-zoom' },
        h('span', null, scale.toFixed(scale >= 10 ? 0 : 1) + '×'),
        h('button', { type: 'button', className: 'dw-va-mini-btn', onClick: onReset }, '重置'))
    }
    function pickOnKey(e, fn) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn() }
    }
    /** V-A 平面：x = 效价，y = -唤醒度（向上为高唤醒）。仅绘制真实事件点，支持点击看内心 OS、滚轮缩放与拖动平移。 */
    function TrailPlot(props) {
      var pts = list(props.points).filter(isTrailEventPoint), n = pts.length, zone = props.zone
      var cur = props.now && Number.isFinite(props.now.v) && Number.isFinite(props.now.a) ? props.now : pts[n - 1]
      var nowEventKey = cur && n && Date.parse(cur.t) === Date.parse(pts[n - 1].t) ? pts[n - 1].k : undefined
      var hoverState = useState(null), hovered = hoverState[0], setHovered = hoverState[1]
      var viewState = useState(null), zoomView = viewState[0], setZoomView = viewState[1]
      var dragState = useState(false), dragging = dragState[0], setDragging = dragState[1]
      var svgRef = useRef(null), dragRef = useRef(null), skipClickRef = useRef(false)
      var activeView = zoomView || VA_VIEW
      var scale = VA_VIEW.w / activeView.w
      var inv = 1 / scale
      function clampView(v) {
        var w = clampNum(v.w, VA_VIEW.w / 20, VA_VIEW.w)
        var h = w * (VA_VIEW.h / VA_VIEW.w)
        if (w >= VA_VIEW.w * 0.995) return null
        return {
          x: clampNum(v.x, VA_VIEW.x, VA_VIEW.x + VA_VIEW.w - w),
          y: clampNum(v.y, VA_VIEW.y, VA_VIEW.y + VA_VIEW.h - h),
          w: w, h: h,
        }
      }
      useWheelZoom(svgRef, true, function (e) {
        if (!e || !svgRef.current || !svgRef.current.getBoundingClientRect) return
        var rect = svgRef.current.getBoundingClientRect()
        if (!(rect.width > 0 && rect.height > 0)) return
        e.preventDefault()
        var u = clampNum((e.clientX - rect.left) / rect.width, 0, 1)
        var v = clampNum((e.clientY - rect.top) / rect.height, 0, 1)
        var factor = e.deltaY < 0 ? 0.8 : 1 / 0.8
        setHovered(null)
        setZoomView(function (prev) {
          var base = prev || VA_VIEW
          var nw = base.w * factor, nh = nw * (VA_VIEW.h / VA_VIEW.w)
          var ax = base.x + u * base.w, ay = base.y + v * base.h
          return clampView({ x: ax - u * nw, y: ay - v * nh, w: nw, h: nh })
        })
      })
      function onPointerDown(e) {
        if (!zoomView || e.button !== 0 || !svgRef.current) return
        dragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, view: zoomView, moved: false }
      }
      function onPointerMove(e) {
        var d = dragRef.current
        if (!d || d.id !== e.pointerId || !svgRef.current) return
        var dx = e.clientX - d.x, dy = e.clientY - d.y
        if (!d.moved && Math.abs(dx) + Math.abs(dy) > 4) {
          d.moved = true
          setDragging(true)
          setHovered(null)
          if (svgRef.current.setPointerCapture) svgRef.current.setPointerCapture(e.pointerId)
        }
        if (!d.moved) return
        var rect = svgRef.current.getBoundingClientRect()
        if (!(rect.width > 0 && rect.height > 0)) return
        setZoomView(clampView({
          x: d.view.x - dx / rect.width * d.view.w,
          y: d.view.y - dy / rect.height * d.view.h,
          w: d.view.w, h: d.view.h,
        }))
      }
      function onPointerUp(e) {
        var d = dragRef.current
        if (!d || d.id !== e.pointerId) return
        dragRef.current = null
        if (d.moved) { skipClickRef.current = true; setDragging(false) }
      }
      function selectPoint(item) {
        if (skipClickRef.current) { skipClickRef.current = false; return }
        if (props.onSelect) props.onSelect(item)
      }
      var label = n
        ? '最近 24 小时心境轨迹，共 ' + n + ' 个点，从 V ' + signedVa(pts[0].v) + ' A ' + signedVa(pts[0].a) + ' 移到 V ' + signedVa(cur.v) + ' A ' + signedVa(cur.a)
        : '最近 24 小时还没有心境轨迹'
      var kids = [
        h('rect', { key: 'frame', x: -1, y: -1, width: 2, height: 2, rx: .04, className: 'dw-va-frame', strokeWidth: .006 * inv }),
        h('line', { key: 'ax', x1: -1, y1: 0, x2: 1, y2: 0, className: 'dw-va-axis', strokeWidth: .005 * inv }),
        h('line', { key: 'ay', x1: 0, y1: -1, x2: 0, y2: 1, className: 'dw-va-axis', strokeWidth: .005 * inv }),
      ]
      VA_QUADRANTS.forEach(function (q, i) { kids.push(h('text', { key: 'q' + i, x: q[1], y: q[2], textAnchor: q[3], className: 'dw-va-quad', style: { fontSize: (.065 * inv).toFixed(4) + 'px' } }, q[0])) })
      for (var i = 1; i < n; i++) {
        kids.push(h('line', { key: 's' + i, x1: pts[i - 1].v, y1: -pts[i - 1].a, x2: pts[i].v, y2: -pts[i].a, className: 'dw-va-path', strokeWidth: .011 * inv, strokeOpacity: (.14 + .76 * i / (n - 1)).toFixed(3) }))
      }
      var seen = {}, selKey = props.selectedKey || ''
      pts.forEach(function (p, i) {
        var kind = TRAIL_KINDS[p.k]
        seen[p.k] = true
        var item = { t: p.t, v: p.v, a: p.a, k: p.k, isNow: false }
        var isSel = selKey && trailItemKey(item) === selKey
        if (isSel) kids.push(h('circle', { key: 'sel' + i, cx: p.v, cy: -p.a, r: .038 * inv, className: 'dw-va-event-sel', strokeWidth: .012 * inv }))
        kids.push(h('circle', {
          key: 'e' + i, cx: p.v, cy: -p.a, r: .022 * inv, fill: kind[1], fillOpacity: .86, strokeWidth: .006 * inv, className: 'dw-va-event', tabIndex: 0,
          onMouseEnter: function () { if (!dragRef.current || !dragRef.current.moved) setHovered(item) },
          onMouseLeave: function () { setHovered(null) },
          onFocus: function () { setHovered(item) },
          onBlur: function () { setHovered(null) },
          onClick: function () { selectPoint(item) },
          onKeyDown: function (e) { pickOnKey(e, function () { selectPoint(item) }) },
        }, h('title', null, trailTitle(item, zone))))
      })
      if (cur) {
        var cx = cur.v, cy = -cur.a
        var flipX = cx > .52
        var nowY = cy < -.72 ? cy + .095 * inv : cy > .72 ? cy - .072 * inv : cy + .022 * inv
        var nowItem = Object.assign({ t: cur.t, v: cur.v, a: cur.a, isNow: true }, nowEventKey ? { k: nowEventKey } : {})
        kids.push(h('g', { key: 'now-' + (n ? pts[n - 1].t : cur.t) },
          h('line', { x1: cx, y1: -1, x2: cx, y2: 1, className: 'dw-va-guide', strokeWidth: .005 * inv }),
          h('line', { x1: -1, y1: cy, x2: 1, y2: cy, className: 'dw-va-guide', strokeWidth: .005 * inv }),
          h('circle', { cx: cx, cy: cy, r: .056 * inv, className: 'dw-va-now-halo', strokeWidth: .009 * inv }),
          h('circle', {
            cx: cx, cy: cy, r: .044 * inv, className: 'dw-va-now-ring', strokeWidth: .011 * inv, tabIndex: 0,
            onMouseEnter: function () { if (!dragRef.current || !dragRef.current.moved) setHovered(nowItem) },
            onMouseLeave: function () { setHovered(null) },
            onFocus: function () { setHovered(nowItem) },
            onBlur: function () { setHovered(null) },
            onClick: function () { selectPoint(nowItem) },
            onKeyDown: function (e) { pickOnKey(e, function () { selectPoint(nowItem) }) },
          }, h('title', null, trailTitle(nowItem, zone))),
          h('circle', { cx: cx, cy: cy, r: .019 * inv, className: 'dw-va-now-core' }),
          h('text', {
            x: flipX ? cx - .068 * inv : cx + .068 * inv,
            y: nowY,
            textAnchor: flipX ? 'end' : 'start',
            className: 'dw-va-now-label',
            style: { fontSize: (.068 * inv).toFixed(4) + 'px', strokeWidth: (.022 * inv).toFixed(4) },
          }, '此刻')))
      }
      var tip = null
      if (hovered) {
        var leftPct = (hovered.v - activeView.x) / activeView.w * 100
        var topPct = (-hovered.a - activeView.y) / activeView.h * 100
        if (leftPct >= 0 && leftPct <= 100 && topPct >= 0 && topPct <= 100) tip = trailTip(hovered, zone, leftPct, topPct)
      }
      var legend = Object.keys(TRAIL_KINDS).filter(function (k) { return seen[k] }).map(function (k) {
        return h('span', { key: k }, h('i', { style: { background: TRAIL_KINDS[k][1] } }), TRAIL_KINDS[k][0])
      })
      return h('div', { className: 'dw-va-col dw-va-col-plot' },
        h('div', { className: 'dw-va-subhead-row' },
          h('div', { className: 'dw-va-subhead' }, 'V - A 坐标平面'),
          trailZoomBar(scale, function () { setZoomView(null) })),
        h('div', { className: 'dw-va-wrap' },
          h('svg', {
            ref: svgRef,
            viewBox: activeView.x.toFixed(4) + ' ' + activeView.y.toFixed(4) + ' ' + activeView.w.toFixed(4) + ' ' + activeView.h.toFixed(4),
            role: 'img', 'aria-label': label,
            className: 'dw-va-plot' + (zoomView ? ' zoomed' : '') + (dragging ? ' dragging' : ''),
            onPointerDown: onPointerDown, onPointerMove: onPointerMove, onPointerUp: onPointerUp, onPointerCancel: onPointerUp,
            onDoubleClick: function () { setZoomView(null) },
          }, kids),
          tip),
        h('div', { className: 'dw-va-legend' },
          legend,
          cur ? h('span', { key: 'now-swatch' }, h('i', { className: 'dw-va-swatch-now' }), '此刻') : null,
          h('span', { key: 'axes' }, '横轴效价 V，纵轴唤醒度 A；越早的路线越淡')))
    }
    /** V + A 时间折线图：仅绘制真实事件点与此刻；支持点击看内心 OS、滚轮缩放时间轴与拖动平移。 */
    function TrailSumChart(props) {
      var zone = props.zone
      var hoverState = useState(null), hovered = hoverState[0], setHovered = hoverState[1]
      var zoomState = useState(null), zoom = zoomState[0], setZoom = zoomState[1]
      var dragState = useState(false), dragging = dragState[0], setDragging = dragState[1]
      var clipId = useState(function () { return 'dw-va-clip-' + Math.random().toString(36).slice(2, 9) })[0]
      var svgRef = useRef(null), dragRef = useRef(null), skipClickRef = useRef(false)
      var raw = list(props.points).filter(function (p) {
        return isTrailEventPoint(p) && Number.isFinite(Date.parse(p.t))
      }).map(function (p) {
        return { t: p.t, ms: Date.parse(p.t), v: p.v, a: p.a, k: p.k, sum: p.v + p.a, isNow: false }
      }).sort(function (a, b) { return a.ms - b.ms })
      var now = props.now && Number.isFinite(props.now.v) && Number.isFinite(props.now.a) && Number.isFinite(Date.parse(props.now.t))
        ? { t: props.now.t, ms: Date.parse(props.now.t), v: props.now.v, a: props.now.a, sum: props.now.v + props.now.a, isNow: true }
        : null
      if (now) {
        if (!raw.length || now.ms > raw[raw.length - 1].ms) raw.push(now)
        else raw[raw.length - 1] = Object.assign({}, raw[raw.length - 1], { v: now.v, a: now.a, sum: now.sum, isNow: true })
      }
      var W = 440, H = 310, padL = 46, padR = 22, padT = 24, padB = 34
      var plotW = W - padL - padR, plotH = H - padT - padB
      var minT = raw.length ? raw[0].ms : 0, maxT = raw.length ? raw[raw.length - 1].ms : 0
      if (raw.length && maxT <= minT) { minT -= 30 * 60000; maxT += 30 * 60000 }
      var fullSpan = maxT - minT
      var minSpan = Math.max(10000, fullSpan / 120)
      function clampRange(nextMin, nextSpan) {
        if (!(fullSpan > 0)) return null
        var span = clampNum(nextSpan, Math.min(minSpan, fullSpan), fullSpan)
        if (span >= fullSpan * 0.995) return null
        var lo = clampNum(nextMin, minT, maxT - span)
        return { minT: lo, maxT: lo + span }
      }
      var activeRange = zoom && fullSpan > 0 ? clampRange(zoom.minT, zoom.maxT - zoom.minT) : null
      var viewMinT = activeRange ? activeRange.minT : minT
      var viewMaxT = activeRange ? activeRange.maxT : maxT
      var viewSpan = viewMaxT - viewMinT
      var scale = activeRange && viewSpan > 0 ? fullSpan / viewSpan : 1
      useWheelZoom(svgRef, raw.length > 0, function (e) {
        if (!e || !(fullSpan > 0) || !svgRef.current || !svgRef.current.getBoundingClientRect) return
        var rect = svgRef.current.getBoundingClientRect()
        if (!(rect.width > 0)) return
        e.preventDefault()
        var svgX = (e.clientX - rect.left) / rect.width * W
        var u = clampNum((svgX - padL) / plotW, 0, 1)
        var factor = e.deltaY < 0 ? 0.78 : 1 / 0.78
        setHovered(null)
        setZoom(function (prev) {
          var base = prev ? clampRange(prev.minT, prev.maxT - prev.minT) : null
          var curMin = base ? base.minT : minT
          var curSpan = base ? base.maxT - base.minT : fullSpan
          var anchor = curMin + u * curSpan
          var nextSpan = curSpan * factor
          return clampRange(anchor - u * nextSpan, nextSpan)
        })
      })
      function onPointerDown(e) {
        if (!activeRange || e.button !== 0 || !svgRef.current) return
        dragRef.current = { id: e.pointerId, x: e.clientX, startMinT: activeRange.minT, startSpan: viewSpan, moved: false }
      }
      function onPointerMove(e) {
        var d = dragRef.current
        if (!d || d.id !== e.pointerId || !svgRef.current) return
        var dx = e.clientX - d.x
        if (!d.moved && Math.abs(dx) > 4) {
          d.moved = true
          setDragging(true)
          setHovered(null)
          if (svgRef.current.setPointerCapture) svgRef.current.setPointerCapture(e.pointerId)
        }
        if (!d.moved) return
        var rect = svgRef.current.getBoundingClientRect()
        if (!(rect.width > 0)) return
        var plotPx = rect.width * (plotW / W)
        if (!(plotPx > 0)) return
        setZoom(clampRange(d.startMinT - dx / plotPx * d.startSpan, d.startSpan))
      }
      function onPointerUp(e) {
        var d = dragRef.current
        if (!d || d.id !== e.pointerId) return
        dragRef.current = null
        if (d.moved) { skipClickRef.current = true; setDragging(false) }
      }
      function selectPoint(item) {
        if (skipClickRef.current) { skipClickRef.current = false; return }
        if (props.onSelect) props.onSelect(item)
      }
      if (!raw.length) {
        return h('div', { className: 'dw-va-col' },
          h('div', { className: 'dw-va-subhead-row' }, h('div', { className: 'dw-va-subhead' }, 'V + A 变化折线 · 时间轴')),
          h('div', { className: 'dw-muted' }, '暂无可绘制的心境时间点。'))
      }
      var absMax = 0.5
      raw.forEach(function (p) { if (Math.abs(p.sum) > absMax) absMax = Math.abs(p.sum) })
      var maxY = Math.max(0.5, Math.ceil(absMax * 2) / 2)
      var sx = function (ms) { return padL + (ms - viewMinT) / viewSpan * plotW }
      var sy = function (val) { return padT + (maxY - val) / (2 * maxY) * plotH }
      var poly = raw.map(function (p) { return sx(p.ms).toFixed(1) + ',' + sy(p.sum).toFixed(1) }).join(' ')
      var yTicks = [maxY, maxY / 2, 0, -maxY / 2, -maxY]
      var xCount = viewSpan > 10 * 60000 ? 4 : 2
      var showSec = viewSpan < 5 * 60000
      var kids = [
        h('defs', { key: 'defs' }, h('clipPath', { id: clipId }, h('rect', { x: padL - 10, y: padT - 12, width: plotW + 20, height: plotH + 24 }))),
      ]
      yTicks.forEach(function (val, i) {
        var y = sy(val)
        kids.push(h('line', { key: 'gy' + i, x1: padL, y1: y, x2: W - padR, y2: y, className: val === 0 ? 'dw-va-zero' : 'dw-va-grid' }))
        if (i === 0 || i === 2 || i === 4) {
          kids.push(h('text', { key: 'ty' + i, x: padL - 7, y: y + 3.5, textAnchor: 'end', className: 'dw-va-tick' }, signedVa(val)))
        }
      })
      for (var xi = 0; xi <= xCount; xi++) {
        var tMs = viewMinT + viewSpan * (xi / xCount)
        var x = sx(tMs)
        kids.push(h('text', {
          key: 'tx' + xi, x: x, y: H - 8,
          textAnchor: xi === 0 ? 'start' : xi === xCount ? 'end' : 'middle',
          className: 'dw-va-tick',
        }, clockTick(tMs, zone, showSec)))
      }
      var seriesKids = []
      if (raw.length > 1) seriesKids.push(h('polyline', { key: 'series', points: poly, className: 'dw-va-series' }))
      var seen = {}, selKey = props.selectedKey || ''
      raw.forEach(function (p, i) {
        var info = p.k && TRAIL_KINDS[p.k]
        if (info) seen[p.k] = true
        if (p.ms < viewMinT || p.ms > viewMaxT) return
        var px = sx(p.ms), py = sy(p.sum)
        var item = Object.assign({ t: p.t, v: p.v, a: p.a, isNow: p.isNow }, p.k ? { k: p.k } : {})
        var isSel = selKey && trailItemKey(item) === selKey
        if (isSel) seriesKids.push(h('circle', { key: 'sel' + i, cx: px, cy: py, r: p.isNow ? 8.5 : 7.4, className: 'dw-va-line-sel' }))
        if (p.isNow) {
          seriesKids.push(h('circle', { key: 'nd' + i, cx: px, cy: py, r: 5.5, className: 'dw-va-line-now-ring' }))
          seriesKids.push(h('circle', { key: 'nc' + i, cx: px, cy: py, r: 2.3, className: 'dw-va-line-now-core' }))
          seriesKids.push(h('text', {
            key: 'nl' + i,
            x: px > W - 56 ? px - 9 : px + 9,
            y: py < padT + 14 ? py + 14 : py > H - padB - 14 ? py - 10 : py + 4,
            textAnchor: px > W - 56 ? 'end' : 'start',
            className: 'dw-va-line-now-label',
          }, '此刻'))
        } else {
          seriesKids.push(h('circle', {
            key: 'pt' + i, cx: px, cy: py, r: 4.4,
            fill: info[1], fillOpacity: .95,
            className: 'dw-va-line-dot',
          }))
        }
        seriesKids.push(h('circle', {
          key: 'hit' + i, cx: px, cy: py, r: 10, className: 'dw-va-hit', tabIndex: 0,
          onMouseEnter: function () { if (!dragRef.current || !dragRef.current.moved) setHovered(Object.assign({}, item, { x: px, y: py })) },
          onMouseLeave: function () { setHovered(null) },
          onFocus: function () { setHovered(Object.assign({}, item, { x: px, y: py })) },
          onBlur: function () { setHovered(null) },
          onClick: function () { selectPoint(item) },
          onKeyDown: function (e) { pickOnKey(e, function () { selectPoint(item) }) },
        }, h('title', null, trailTitle(item, zone))))
      })
      kids.push(h('g', { key: 'plot', clipPath: 'url(#' + clipId + ')' }, seriesKids))
      var tip = hovered ? trailTip(hovered, zone, hovered.x / W * 100, hovered.y / H * 100) : null
      var label = '最近 24 小时 V+A 时间折线图，共 ' + raw.length + ' 个点，纵轴范围 ' + signedVa(-maxY) + ' 到 ' + signedVa(maxY)
      var legendKeys = ['reflection', 'followup', 'expression', 'recall', 'alarm', 'chat', 'group'].filter(function (k) {
        return k === 'reflection' || k === 'expression' || k === 'alarm' || k === 'chat' || seen[k]
      })
      return h('div', { className: 'dw-va-col' },
        h('div', { className: 'dw-va-subhead-row' },
          h('div', { className: 'dw-va-subhead' }, 'V + A 变化折线 · 时间轴'),
          trailZoomBar(scale, function () { setZoom(null) })),
        h('div', { className: 'dw-va-line-wrap' },
          h('svg', {
            ref: svgRef,
            viewBox: '0 0 ' + W + ' ' + H,
            role: 'img', 'aria-label': label,
            className: 'dw-va-line-svg' + (activeRange ? ' zoomed' : '') + (dragging ? ' dragging' : ''),
            onPointerDown: onPointerDown, onPointerMove: onPointerMove, onPointerUp: onPointerUp, onPointerCancel: onPointerUp,
            onDoubleClick: function () { setZoom(null) },
          }, kids),
          tip),
        h('div', { className: 'dw-va-legend' },
          legendKeys.map(function (k) {
            return h('span', { key: k }, h('i', { style: { background: TRAIL_KINDS[k][1] } }), TRAIL_KINDS[k][0] + (TRAIL_KINDS[k][2] && TRAIL_KINDS[k][2] !== TRAIL_KINDS[k][0] ? '（' + TRAIL_KINDS[k][2] + '）' : ''))
          }),
          h('span', { key: 'now-swatch' }, h('i', { className: 'dw-va-swatch-now' }), '此刻'),
          h('span', { key: 'sum-note' }, '纵轴为 V+A（效价+唤醒度），点击看内心 OS，滚轮缩放')))
    }
    /** 轨迹不在快照里：每次快照带来新的此刻，再单独拉一次；点击事件点再按需拉取内心 OS。 */
    function MoodTrail(props) {
      var cfc = props.cfc, state = cfc.state
      var pointsState = useState([]), points = pointsState[0], setPoints = pointsState[1]
      var errState = useState(''), err = errState[0], setErr = errState[1]
      var selState = useState(null), selected = selState[0], setSelected = selState[1]
      var voiceState = useState({ loading: false, text: null, error: '' }), voice = voiceState[0], setVoice = voiceState[1]
      useEffect(function () {
        if (!cfc.running) { setPoints([]); setErr(''); setSelected(null); setVoice({ loading: false, text: null, error: '' }); return }
        var live = true
        api('cfc/trail').then(function (r) { if (live) { setPoints(list(r && r.points)); setErr('') } }, function (e) { if (live) setErr('读取失败：' + (e.message || e)) })
        return function () { live = false }
      }, [cfc.running, state && state.ts])
      var selKey = trailItemKey(selected)
      useEffect(function () {
        if (!cfc.running || !selected) { setVoice({ loading: false, text: null, error: '' }); return }
        if (!selected.k) { setVoice({ loading: false, text: null, error: '' }); return }
        var live = true
        setVoice({ loading: true, text: null, error: '' })
        api('cfc/voice?t=' + encodeURIComponent(selected.t) + '&k=' + encodeURIComponent(selected.k)).then(function (r) {
          if (live) setVoice({ loading: false, text: r && typeof r.innerVoice === 'string' ? r.innerVoice : null, error: '' })
        }, function (e) {
          if (live) setVoice({ loading: false, text: null, error: '读取失败：' + (e.message || e) })
        })
        return function () { live = false }
      }, [cfc.running, selKey])
      function handleSelect(item) {
        setSelected(function (prev) { return trailItemKey(prev) === trailItemKey(item) ? null : item })
      }
      var selInfo = selected && selected.k && TRAIL_KINDS[selected.k]
      var selColor = selected && selected.isNow ? 'var(--ink)' : selInfo ? selInfo[1] : 'var(--gold)'
      var voicePanel = selected ? h('div', { className: 'dw-va-voice-box', role: 'region', 'aria-label': '选中点的内心 OS' },
        h('div', { className: 'dw-va-voice-head' },
          h('i', { style: { background: selColor } }),
          h('b', null, selected.isNow ? (selected.k ? '此刻 · ' + trailKindLabel(selected.k) : '此刻') : trailKindLabel(selected.k)),
          selected.t ? h('span', null, local(selected.t, props.zone)) : null,
          h('span', null, trailVaText(selected.v, selected.a)),
          h('button', { type: 'button', className: 'dw-va-mini-btn', onClick: function () { setSelected(null) } }, '关闭')),
        voice.loading ? h('div', { className: 'dw-va-voice-text dw-muted' }, '读取内心 OS…')
          : voice.error ? h('div', { className: 'dw-va-voice-text dw-bad' }, voice.error)
          : voice.text ? h('div', { className: 'dw-va-voice-text' }, voice.text)
          : !selected.k ? h('div', { className: 'dw-va-voice-text dw-muted' }, '此刻是当前心境状态，尚未对应新的内心 OS 事件。')
          : h('div', { className: 'dw-va-voice-text dw-muted' }, '这条记录没有保存内心 OS（可能关闭了诊断日志，或已超出最近 1 MB 日志范围）。'))
        : h('div', { className: 'dw-va-hint' }, '点击图上的任意事件点，在此查看当时完整内心 OS；图上可用滚轮缩放，放大后可拖动平移。')
      var now = state && Number.isFinite(state.valence) && Number.isFinite(state.arousal) ? { t: state.ts, v: state.valence, a: state.arousal } : null
      return h(Card, { title: '心境轨迹 · 最近 24 小时' },
        cfc.running
          ? h('div', { className: 'dw-va-container' },
              voicePanel,
              h('div', { className: 'dw-va-charts' },
                h(TrailSumChart, { points: points, zone: props.zone, now: now, selectedKey: selKey, onSelect: handleSelect }),
                h(TrailPlot, { points: points, zone: props.zone, now: now, selectedKey: selKey, onSelect: handleSelect })))
          : h('div', { className: 'dw-muted' }, 'VA-CfC 运行后，这里会画出她最近 24 小时的心境移动路线。'),
        h(Status, { msg: err }))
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
            + (typeof st.replyExpectation === 'number' && Number.isFinite(st.replyExpectation)
              ? ' · 期待 ' + st.replyExpectation.toFixed(3)
              : '')
        }
        return '运行中'
      }
      if (env.status === 'failed' && !cfc.envReady) return '环境未就绪：' + (env.error || '检查或安装失败')
      if (!cfc.available) return '不可用：' + (cfc.reason || '未满足运行条件')
      var readyNow = cfc.envReady !== undefined ? cfc.envReady : env.status === 'ready'
      if (!readyNow) return '未下载动力学权重'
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
      var dreamMsgState = useState(''), dreamMsg = dreamMsgState[0], setDreamMsg = dreamMsgState[1]
      var confirmResetDreamState = useState(false), confirmResetDream = confirmResetDreamState[0], setConfirmResetDream = confirmResetDreamState[1]
      useEffect(function () { if (cfc) setAudited(Boolean(cfc.audited)) }, [
        cfc && cfc.audited,
        cfc && cfc.route && cfc.route.provider,
        cfc && cfc.route && cfc.route.model,
      ])
      useEffect(function () { if (cfc && cfc.recallThreshold != null) setRc(String(cfc.recallThreshold)) }, [cfc && cfc.recallThreshold])
      useEffect(function () { if (cfc && cfc.expressionThreshold != null) setEx(String(cfc.expressionThreshold)) }, [cfc && cfc.expressionThreshold])
      if (!cfc) return h('div', { className: 'dw-pane' }, h(Card, { title: 'VA-CfC' }, h('div', { className: 'dw-muted' }, '当前世界未启用 VA-CfC 控制台。')))
      var env = cfc.env || {}, installing = env.status === 'installing', checking = env.status === 'checking', uninstalling = env.status === 'uninstalling'
      var envReady = cfc.envReady !== undefined ? cfc.envReady : env.status === 'ready'
      var canUninstall = !installing && !checking && !uninstalling && (env.status === 'ready' || env.status === 'failed' || envReady)
      var pct = env.totalBytes > 0 && env.downloadedBytes >= 0 ? Math.min(100, Math.round(env.downloadedBytes * 100 / env.totalBytes)) : null
      var healthEntries = cfc.health && typeof cfc.health === 'object' ? Object.keys(cfc.health).map(function (k) { return [k, cfc.health[k]] }) : []
      var quarantined = Number(cfc.quarantined || 0)
      function runInstall(action) {
        setBusy(true); setMsg(''); setConfirmUninstall(false)
        post('cfc/install', { action: action }).then(function () { setBusy(false); props.refresh() }, function (e) { setBusy(false); setMsg('操作失败：' + (e.message || e)) })
      }
      function toggle() {
        setBusy(true); setMsg('')
        var nextEnabled = !cfc.enabled
        var routes = []
        if (cfc.route && cfc.route.provider && cfc.route.model) routes.push(cfc.route.provider + '/' + cfc.route.model)
        var payload = nextEnabled
          ? { enabled: true, audited: audited, routes: routes }
          : { enabled: false }
        post('cfc/toggle', payload).then(function () { setBusy(false); props.refresh() }, function (e) { setBusy(false); setMsg('切换失败：' + (e.message || e)) })
      }
      function clearQuarantine() {
        setBusy(true); setMsg('')
        post('cfc/quarantine/clear', {}).then(function (res) { setBusy(false); setMsg('已归档 ' + ((res && res.cleared) || 0) + ' 条未知回执'); props.refresh() }, function (e) { setBusy(false); setMsg('清理失败：' + (e.message || e)) })
      }
      function rollbackDream() {
        setBusy(true); setDreamMsg(''); setConfirmResetDream(false)
        post('cfc/rollback', {}).then(function () { setBusy(false); setDreamMsg('已回滚至上一版演化权重'); props.refresh() }, function (e) { setBusy(false); setDreamMsg('回滚失败：' + (e.message || e)) })
      }
      var weightsRev = (cfc.backend && cfc.backend.weightsRevision) || 'v4.4.2'
      var adapterDim = Number((cfc.dream && cfc.dream.adapterDim) || 276)
      function resetDream() {
        setConfirmResetDream(false); setBusy(true); setDreamMsg('')
        post('cfc/reset-dream', {}).then(function () { setBusy(false); setDreamMsg('已重置回出厂 ' + weightsRev + ' 基线（保留心境存档与日记）'); props.refresh() }, function (e) { setBusy(false); setDreamMsg('重置失败：' + (e.message || e)) })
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
      var scorerLabel = '家会话大模型'
      var engineLabel = 'VA-CfC ' + weightsRev
      var legacyVectorNote = cfc.backend && cfc.backend.legacyVectorRemoved
        ? '插件已移除内置的向量评分，当前改用家会话大模型评分（不会改动你自己本地的向量服务或模型）。'
        : ''
      var reasoningNote = cfc.backend && cfc.backend.reasoning
        ? ' 思考预设：观察 ' + (cfc.backend.reasoning.observe || 'default') + ' / 思考 ' + (cfc.backend.reasoning.reflect || 'default') + ' / 主动 ' + (cfc.backend.reasoning.proactive || 'inherit') + '。'
        : ''
      var voiceNote = cfc.backend && cfc.backend.diagnosticLog
        ? '本世界会持续保存内心 OS 原文、时间、情绪评分和记忆索引，供以后整理训练样本。文件为本地明文，不会自动上传或训练。'
        : '当前不保存新的内心 OS 原文。'
      var previewNote = cfc.backend && cfc.backend.preview
        ? '普通私聊会在回复前后各进行一次私有模型请求，可能增加等待时间与费用。'
        : '普通私聊仅在回复后进行私有观察。'
      return h('div', { className: 'dw-pane' },
        h(Card, { title: 'VA-CfC 总开关' },
          h('div', { className: 'dw-muted' }, '开启后启用连续时间心境推演、私有内心 OS、主动表达与夜训。'
            + ' 当前组合：' + scorerLabel + ' + ' + engineLabel + '。'
            + (cfc.route && cfc.route.provider && cfc.route.model ? ' 绑定路由：' + cfc.route.provider + ' / ' + cfc.route.model + '（切换模型需重新确认）。' : '')
            + previewNote
            + reasoningNote),
          h('label', { style: { display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 10 } },
            h('input', { type: 'checkbox', checked: audited, disabled: busy, onChange: function (e) { setAudited(e.target.checked) } }),
            h('span', null, '我同意将当前对话及必要的近期上下文发送给已确认的模型'
              + (cfc.route && cfc.route.provider && cfc.route.model ? '（家会话 ' + cfc.route.provider + '/' + cfc.route.model + '）' : '（家会话模型服务商）')
              + '。' + voiceNote + '世界私有状态会保存最近 3 条感受摘要，供后续思考、私聊、主动表达和闹钟使用。')),
          h('div', { className: 'dw-setting' },
            h('span', null, h('b', null, cfcStatusText(cfc))),
            h('button', { className: 'dw-btn primary', disabled: busy || (!cfc.enabled && (!cfc.available || !envReady || !audited)), onClick: toggle }, cfc.enabled ? '关闭 VA-CfC' : '开启 VA-CfC')),
          !cfc.available && cfc.reason ? h('div', { className: 'dw-bad', style: { marginTop: 6 } }, cfc.reason) : null,
          legacyVectorNote ? h('div', { className: 'dw-muted', role: 'status', style: { marginTop: 6 } }, legacyVectorNote) : null,
          healthEntries.length ? h('div', { style: { marginTop: 8 } }, healthEntries.map(function (item) {
            return h('div', { key: item[0], className: 'dw-bad' }, '● [' + item[0] + '] ' + item[1])
          })) : null,
          quarantined > 0 ? h('div', { className: 'dw-setting', style: { marginTop: 8 } },
            h('span', { className: 'dw-muted' }, '当前有 ' + quarantined + ' 条待核实未知投递回执已隔离（不影响正常对话，到期自动归档）。'),
            h('button', { className: 'dw-btn', disabled: busy, onClick: clearQuarantine }, '立即归档未知回执')) : null,
          h(Status, { msg: msg })),
        h(MoodTrail, { cfc: cfc, zone: props.zone }),
        h(Card, { title: '情绪动力学权重（无需 Python）' },
          KV([['共享目录', env.sharedDir || '—'], ['当前状态', cfcStatusText(cfc)]]),
          h('div', { className: 'dw-muted', style: { marginTop: 4 } }, '仅需下载 VA-CfC ' + weightsRev + ' 动力学权重与夜训回放基线，不安装 Python、PyTorch 或内置向量模型。'),
          installing && pct != null ? h('div', { className: 'dw-meter' }, h('i', { style: { width: pct + '%' } })) : null,
          env.status === 'failed' && env.error ? h('div', { className: 'dw-bad', style: { marginTop: 6 } }, env.error) : null,
          h('div', { className: 'dw-setting' },
            installing
              ? h('button', { className: 'dw-btn', disabled: busy, onClick: function () { runInstall('cancel') } }, '取消安装')
              : h('button', { className: 'dw-btn primary', disabled: busy || checking || uninstalling, onClick: function () { runInstall(envReady ? 'recheck' : 'install') } }, envReady ? '重新检查' : env.status === 'failed' ? '重试下载' : '下载权重'),
            canUninstall && !confirmUninstall
              ? h('button', { className: 'dw-btn', disabled: busy, onClick: function () { setConfirmUninstall(true) } }, '卸载服务')
              : null),
          canUninstall && confirmUninstall
            ? h('div', { style: { marginTop: 8 } },
                h('div', { className: 'dw-muted' }, '确认卸载并清理插件的 VA-CfC 共享目录？将停止服务并删除共享权重及插件此前下载的旧文件（保留心境存档，不会改动你自己的本地向量模型）。'),
                h('div', { className: 'dw-setting', style: { marginTop: 6 } },
                  h('button', { className: 'dw-btn primary', disabled: busy, onClick: function () { runInstall('uninstall') } }, '确认卸载'),
                  h('button', { className: 'dw-btn', disabled: busy, onClick: function () { setConfirmUninstall(false) } }, '取消')))
            : null),
        h(Card, { title: '思考与表达阈值（0.05 – 0.95，默认 0.45）' },
          h('div', { className: 'dw-muted' }, '每次自主思考会调用家会话模型 1 至 3 次，可查阅获准的私聊记录。所有主动开口共用一个表达阈值（调低可让她在等待斜坡上更早开口），达到阈值后仍可保持沉默。'),
          h('div', { className: 'dw-block-limits' },
            h('label', null, h('span', null, '思考与回忆阈值（仅内部唤醒）'), h('input', { type: 'text', value: rc, disabled: busy, onChange: function (e) { setRc(e.target.value) } })),
            h('label', null, h('span', null, '表达阈值（主动开口）'), h('input', { type: 'text', value: ex, disabled: busy, onChange: function (e) { setEx(e.target.value) } }))),
          h('div', { className: 'dw-setting' },
            h('button', { className: 'dw-btn primary', disabled: busy, onClick: function () { saveThresholds(false) } }, '保存阈值'),
            h('button', { className: 'dw-btn', disabled: busy, onClick: function () { saveThresholds(true) } }, '恢复默认')),
          h(Status, { msg: thrMsg })),
        cfc.dream && cfc.dream.active ? h(Card, { title: '本地心境曲线演化' },
          h('div', { className: 'dw-muted' }, '每晚睡眠空闲时，自动从已鉴权私聊的真实感受、主动开口/沉默决定与伴侣回复节奏中慢速微调 ' + adapterDim + ' 个本地参数（冻结 ' + weightsRev + ' 出厂底座，不额外消耗模型额度）。'),
          h('div', { className: 'dw-row', style: { marginTop: 8 } },
            h('span', { className: 'dw-k' }, '当前阶段'),
            h('span', null, (cfc.dream.stageLabel || '出厂基线')
              + ' · 已演化 ' + Number(cfc.dream.trainedNights || 0) + ' 晚'
              + ' · 近 14 天体验样本 ' + Number(cfc.dream.experienceCount || 0) + ' 条')),
          h('div', { className: 'dw-setting', style: { marginTop: 8, gap: 8 } },
            h('button', { className: 'dw-btn', disabled: busy || !cfc.dream.canRollback, onClick: rollbackDream }, '回滚上一版'),
            !confirmResetDream
              ? h('button', { className: 'dw-btn', disabled: busy || !cfc.dream.canReset, onClick: function () { setConfirmResetDream(true); setDreamMsg('') } }, '重置回出厂 ' + weightsRev)
              : h('span', { style: { display: 'inline-flex', gap: 6, alignItems: 'center' } },
                  h('button', { className: 'dw-btn primary', disabled: busy, onClick: resetDream }, '确认重置'),
                  h('button', { className: 'dw-btn', disabled: busy, onClick: function () { setConfirmResetDream(false) } }, '取消'))),
          confirmResetDream ? h('div', { className: 'dw-muted', style: { marginTop: 6 } }, '将清除本世界的 ' + adapterDim + ' 参数本地补丁与近 14 天体验缓冲池，恢复出厂 ' + weightsRev + ' 曲线（不改动日记、聊天记录与当前心境隐状态，且仍可点“回滚上一版”撤回）。') : null,
          h(Status, { msg: dreamMsg })) : null)
    }
    function Health(props) {
      var consent = useState(false), confirmListen = consent[0], setConfirmListen = consent[1]
      function installListen() {
        setConfirmListen(false); setBusy(true); setMsg('')
        post('listen/install', { allowNetwork: true }).then(function () {
          setBusy(false); if (props.onSaved) props.onSaved()
        }, function (e) { setBusy(false); setMsg(e.message || String(e)); if (props.onSaved) props.onSaved() })
      }
      var faults = list(props.faults), listen = props.listen, cfc = props.cfc, sensesOpen = Boolean(listen || cfc)
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var confirmUninstallState = useState(false), confirmUninstall = confirmUninstallState[0], setConfirmUninstall = confirmUninstallState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      function flip(value) {
        setConfirmListen(false); setBusy(true); setMsg('')
        post('modules', { listen: value }).then(function () { setBusy(false); if (props.onSaved) props.onSaved() }, function (e) { setBusy(false); setMsg(e.message || String(e)); if (props.onSaved) props.onSaved() })
      }
      return h(Card, { title: '健康', delay: 120 },
        faults.length ? faults.map(function (f, i) { return h('div', { key: i, className: 'dw-bad' }, '● ' + f) }) : h('div', { className: 'dw-ok' }, '● 一切正常'),
        sensesOpen ? h('div', { style: { marginTop: 12 } },
          h('div', { className: 'dw-muted' }, '感官与表达'),
          listen && listen.adapter === 'dsh-listen' ? h('div', { className: 'dw-muted' },
            (listen.offline ? '仅复用已有环境。' : '开启后可能下载 Python、依赖和转词模型。') +
            (listen.model ? '已选择 ' + listen.model + '。' : '优先复用本地模型，未找到时选择 tiny。') +
            'tiny 体积小，歌词可能有错漏。需要更准确的转词可在配置中选择 medium（约 1.5 GB，耗时更长）。') : null,
          listen ? h('div', { className: 'dw-setting' },
            h('span', null, h('b', null, '听歌'), h('span', { className: 'dw-muted' }, ' · ' + (listen.installing ? '正在安装并复检' : busy || listen.checking ? '检查中' : !listen.enabled ? '已关闭' : listen.running ? '可用' : props.running ? '未就绪' : '世界启动后生效'))),
            h('button', { className: 'dw-btn', disabled: busy, onClick: function () { flip(!listen.enabled) } }, listen.installing ? '取消安装并关闭听歌' : listen.enabled ? '关闭' : '开启')) : null,
          listen && listen.enabled && !listen.running && !listen.checking && !listen.installing && props.running ? h('button', { className: 'dw-btn', disabled: busy, onClick: function () { flip(true) } }, '重新检查') : null,
          listen && listen.adapter !== 'dsh-listen' && listen.enabled && !listen.running && !listen.checking && !listen.installing && props.running ?
            confirmListen ? h('div', null,
              h('div', { className: 'dw-muted' }, '联网下载 uv、Python（如需要）、librosa 等音频依赖和 FFmpeg，保存在本世界的独立环境。不会修改系统 Python。安装完成后自动复检。'),
              h('div', { className: 'dw-setting' },
                h('button', { className: 'dw-btn primary', disabled: busy, onClick: installListen }, '同意联网并安装'),
                h('button', { className: 'dw-btn', disabled: busy, onClick: function () { setConfirmListen(false) } }, '取消')))
              : h('button', { className: 'dw-btn primary', disabled: busy, onClick: function () { setConfirmListen(true) } }, '安装听歌环境') : null,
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
      var pkgName = u.packageName || 'dsh-world'
      if (u.newer) return h(Card, { title: '有新版本' },
        h('div', null, pkgName + ' ' + u.latest + ' 已经发布，现在用的是 ' + u.current + '。'),
        h('div', { className: 'dw-muted', style: { marginTop: 6 } }, u.command || pkgName === 'dsh-world' ? '升级要先正常退出 DSH，再用更新脚本装上；我的归档、日记和设置都会保留。' : '升级要先正常退出 DSH，再在 profile 中更新该包；我的归档、日记和设置都会保留。'),
        u.command ? h('div', { style: { marginTop: 8 } },
          h('button', { className: 'dw-btn', onClick: copy }, '更新'),
          msg ? h('span', { className: 'dw-muted', role: 'status', style: { marginLeft: 10 } }, msg) : null,
          h('details', { style: { marginTop: 8 } }, h('summary', { className: 'dw-muted' }, '看看要运行的命令'), h('pre', { style: { whiteSpace: 'pre-wrap', userSelect: 'all' } }, u.command))) : null,
        h('div', { style: { marginTop: 8 } }, h('a', { href: u.changelog, target: '_blank', rel: 'noreferrer' }, '更新日志'), ' · ', h('a', { href: u.upgrade, target: '_blank', rel: 'noreferrer' }, '怎么升级')))
      // The last look failed: said even when an earlier one found nothing newer, so it never passes for being up to date.
      if (u.error) return h('div', { className: 'dw-muted', style: { margin: '0 0 12px' } }, '没查到有没有新版本：' + u.error + '（明天再查）')
      return null
    }
    /** 首次在概览顶部说明匿名统计用途与字段，明确不上传私人聊天数据，可一键关闭。 */
    function TelemetryNotice(props) {
      var t = props.telemetry
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      if (!t || !t.enabled || t.noticeDismissed || t.disabledByEnv || t.disabledByConfig) return null
      function act(patch) {
        setBusy(true); setMsg('')
        post('telemetry', patch).then(function () {
          if (props.refresh) props.refresh()
        }, failedTo(setMsg)).then(function () { setBusy(false) })
      }
      return h(Card, { title: '匿名使用统计' },
        h('div', null, '为了了解插件使用情况、改善体验并优化费用，本插件默认开启匿名使用统计，', h('b', null, '不会上传任何私人聊天记录、日记、人设、账号或 API Key'), '。'),
        h('div', { className: 'dw-muted', style: { marginTop: 6 } }, '仅上报：随机匿名 ID、插件版本、模式（full/core）、是否开启 VA-CfC、日/月估算花费、日/月总 Token、是否含未知价格模型。随时可在下方「匿名使用统计」卡片关闭或重置匿名 ID。'),
        h('div', { className: 'dw-setting', style: { marginTop: 10 } },
          h('button', { className: 'dw-btn primary', disabled: busy, onClick: function () { act({ noticeDismissed: true }) } }, '知道了'),
          h('button', { className: 'dw-btn', disabled: busy, onClick: function () { act({ enabled: false, noticeDismissed: true }) } }, '关闭匿名统计'),
          msg ? h('span', { className: 'dw-bad', role: 'status' }, msg) : null))
    }
    /** 常驻匿名使用统计设置卡：同时覆盖 dsh-world-core 与完整版 dsh-world，关闭和重置 ID 不依赖外围页签。 */
    function TelemetryCard(props) {
      var tel = props.telemetry
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var msgState = useState(''), msg = msgState[0], setMsg = msgState[1]
      if (!tel) return null
      function updateTelemetry(patch, okText) {
        setBusy(true); setMsg('')
        post('telemetry', patch).then(function () {
          setMsg(okText)
          if (props.refresh) props.refresh()
        }, failedTo(setMsg)).then(function () { setBusy(false) })
      }
      var telLocked = Boolean(tel.disabledByEnv || tel.disabledByConfig)
      var telStateText = tel.disabledByEnv ? '已被环境变量 DSH_WORLD_TELEMETRY=0 关闭'
        : tel.disabledByConfig ? '已被配置 telemetry.enabled: false 关闭'
        : tel.enabled ? '已开启' : '已关闭'
      return h(Card, { title: '匿名使用统计' },
        h('div', { className: 'dw-setting' }, [
          h('span', { key: 'l' }, '上报状态'),
          h('span', { key: 's', className: 'dw-muted' }, telStateText),
          telLocked ? null : h('button', { key: 'b', className: 'dw-btn', disabled: busy, onClick: function () { updateTelemetry({ enabled: !tel.enabled }, tel.enabled ? '已关闭匿名统计。' : '已开启匿名统计。') } }, tel.enabled ? '关闭' : '开启'),
        ]),
        h('div', { className: 'dw-setting' }, [
          h('span', { key: 'l' }, '匿名安装 ID'),
          h('span', { key: 's', className: 'dw-muted' }, '仅用于按日/按月去重，不绑定账号或设备'),
          h('button', { key: 'b', className: 'dw-btn', disabled: busy, onClick: function () { updateTelemetry({ resetId: true }, '已重置匿名 ID。') } }, '重置 ID'),
        ]),
        h('div', { className: 'dw-muted' }, '为了改善插件体验与优化费用，开启后仅上报：随机匿名 ID、插件版本、模式（full/core）、是否开启 VA-CfC、日/月估算花费（今日 ¥' + Number(tel.dailyYuan || 0).toFixed(2) + ' / 本月 ¥' + Number(tel.monthlyYuan || 0).toFixed(2) + '）、日/月总 Token 与是否含未知价格模型。绝不上传任何私人聊天记录、日记、人设、账号或 API Key。'),
        h(Status, { msg: msg }))
    }
    /** 概览现有的各个卡片，按原来的自上而下顺序；左侧分项和右侧单卡共用这一份，空项不列出。 */
    function overviewSections(snap, props) {
      props = props || {}
      var zone = snap.timeZone, life = snap.life, alarm = life && life.alarm, mem = snap.memory
      var welcome = !snap.running && !life
      var hasMemoryToggle = Boolean(mem && typeof mem.enabled === 'boolean')
      var hasContinuity = typeof snap.continuityCompaction === 'boolean'
      var items = []
      function add(key, label, node) { if (node) items.push({ key: key, label: label, node: node }) }
      var tel = snap.telemetry
      if (tel && tel.enabled && !tel.noticeDismissed && !tel.disabledByEnv && !tel.disabledByConfig) {
        add('ov:telemetry-notice', '匿名统计提示', h(TelemetryNotice, { telemetry: tel, refresh: props.refresh }))
      }
      var upd = snap.update
      if (upd && (upd.newer || upd.error)) add('ov:update', '版本更新', h(UpdateNotice, { update: upd }))
      if (welcome) add('ov:welcome', '开始入住', h(Card, null, h('div', { className: 'dw-welcome' },
        h('h3', null, '我还没有住进来'),
        h('div', { className: 'dw-muted' }, '先写下我是谁，再按右上角的「开始」。'),
        h('ol', { className: 'dw-steps' },
          h('li', null, '在「人设」里写我的名字、性格和你对我的愿景'),
          h('li', null, '需要的话，在「人设 → 补充」里写你想让我长期记住的约定'),
          h('li', null, '按「开始」建好我的房间和家，再叫醒我')))))
      if (life) {
        add('ov:now', '此刻', h(Card, { title: '此刻', delay: 0 },
          h('div', { className: 'dw-big' }, statusLabel[life.status] || life.status),
          alarm ? h('div', { style: { marginTop: 8 } }, h('span', { className: 'dw-muted' }, (sourceLabel[alarm.source] || '闹钟') + ' · '), local(alarm.at, zone), h('span', { className: 'dw-muted' }, '（还有 ' + remaining(alarm.at) + '）')) : h('div', { className: 'dw-muted' }, '没有待定的闹钟'),
          alarm && alarm.note ? h('blockquote', { className: 'dw-quote' }, alarm.note) : null))
        add('ov:home', '家', h(Card, { title: '家', delay: 60 }, KV([
          ['会话', String(life.homeSessionId || '还没有家').replace(/^session-/, '').slice(0, 8)],
          ['下次回顾', life.review ? local(life.review.at, zone) : '—'],
        ])))
      }
      add('ov:health', '健康', h(Health, { faults: snap.health, listen: snap.modules && snap.modules.listen, cfc: snap.cfc, running: snap.running, onSaved: props.refresh }))
      add('ov:budget', '今日花费', h(Budget, { budget: snap.budget, zone: zone, onSaved: props.refresh }))
      add('ov:memory', '记忆', h(Memory, { mem: mem, onSaved: props.refresh }))
      // 家卡整合里的开关各自成项，左侧分组才能单独跳到它们；嵌入模式仍由组件保留。
      if (hasMemoryToggle) add('ov:memory-switch', '记忆系统', h(Card, null, h(MemorySwitch, { on: mem.enabled, onSaved: props.refresh, first: true })))
      var presetVisible = typeof snap.turnPrompt === 'string' || Boolean(snap.compactionPreset) || Boolean(mem && typeof mem.autoRecall === 'boolean') || Boolean(mem && Array.isArray(mem.recallTriggers) && mem.recallTriggers.length)
      if (presetVisible) add('ov:preset', '会话预设', h(SessionPreset, { info: snap.compactionPreset, turnPrompt: snap.turnPrompt, autoRecall: mem && mem.autoRecall, recallTriggers: mem && mem.recallTriggers, refresh: props.refresh }))
      if (typeof snap.compactAfterReview === 'boolean') add('ov:compact-after-review', '回顾后自动压缩', h(CompactAfterReview, { on: snap.compactAfterReview, onSaved: props.refresh }))
      if (hasContinuity) add('ov:continuity-compaction', '连续性压缩', h(Card, null, h(ContinuityCompaction, { on: snap.continuityCompaction, homeCompaction: snap.homeCompaction, onSaved: props.refresh, first: true })))
      if (snap.workspace) add('ov:workspace', '工作区权限', h(WorkspacePermission, { workspace: snap.workspace, onSaved: props.refresh }))
      if (snap.schedule) add('ov:schedule', '作息', h(Schedule, { schedule: snap.schedule, onSaved: props.refresh }))
      if (ext && typeof ext.overviewCards === 'function') {
        var extraCards = ext.overviewCards(snap, props)
        if (Array.isArray(extraCards)) extraCards.forEach(function (node, i) {
          if (!node) return
          var nodeProps = node.props || {}
          var label = Object.prototype.hasOwnProperty.call(nodeProps, 'modules') ? '接入' : Object.prototype.hasOwnProperty.call(nodeProps, 'balcony') ? '阳台' : nodeProps.title || '扩展'
          add('ov:ext:' + i, label, node)
        })
      }
      if (snap.telemetry) add('ov:telemetry', '匿名使用统计', h(TelemetryCard, { telemetry: snap.telemetry, refresh: props.refresh }))
      return items
    }
    function Overview(props) {
      return h('div', { className: 'dw-pane' }, overviewSections(props.snap, props).map(function (item) { return item.node }))
    }
    function Records(props) {
      var snap = props.snap, zone = snap.timeZone, life = snap.life, compactions = list(snap.compactions)
      return h('div', { className: 'dw-pane' },
        h(Activity, { days: list(snap.activityDays), zone: zone, tick: props.tick }),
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

    // 设置只留配置与机器状态：档案（总归档查找）是只读阅读入口，与归档速查/认识同属阅读面，不再挂进设置；
    // 相册（PhotoKeep 只读列表）同理，收藏/画册改由书架手账与画册入口阅读。组件与后端接口原样保留。
    var CORE_TABS = [['overview', '概览'], ['persona', '人设'], ['prompt', '世界提示词'], ['records', '记录'], ['cfc', '心境']]
    // 19:52 五组重排：概览 / 人设 / 记忆与对话 / 连接 / 系统。
    // 分组只决定左侧分项如何归属；概览分段（ov:*）仍由 overviewSections 提供，右正文仍按原 tab id 渲染。
    // 记录/渠道/VA-CfC 等旧组不再存在；未知扩展 tab 兜底进「系统」，不再生成「其它」。
    var TAB_GROUPS = [
      { id: 'overview', label: '概览', icon: 'book' },
      { id: 'persona', label: '人设', icon: 'quill' },
      { id: 'memory', label: '记忆与对话', icon: 'spark' },
      { id: 'connect', label: '连接', icon: 'link' },
      { id: 'system', label: '系统', icon: 'clock' },
    ]
    var BIG_ICON_PATHS = {
      book: 'M4 5.5C7 4 9.5 4 12 6c2.5-2 5-2 8-.5V19c-3-1.5-5.5-1.5-8 .5-2.5-2-5-2-8-.5Z M12 6v13',
      home: 'M3 11l9-8 9 8M5.5 9.5V21h13V9.5M9.5 21v-6h5v6',
      quill: 'M20.5 3.5c-6 1-10.5 4.5-13 10.5l-2 5.5 5-2.5c5.5-2.8 8.5-6.5 10-13.5ZM4.5 19.5c2.5-3.5 5.5-6 9-8',
      clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3.5 2',
      frame: 'M3 5h18v14H3ZM3 16l5.5-5 4 3.5 3.5-3L21 16M8 9.2a1.3 1.3 0 1 0 0-2.6 1.3 1.3 0 0 0 0 2.6Z',
      link: 'M9.5 14.5l5-5M8 12l-2.5 2.5a3.2 3.2 0 0 0 4.5 4.5L12.5 16.5M16 12l2.5-2.5a3.2 3.2 0 0 0-4.5-4.5L11.5 7.5',
      spark: 'M12 3l1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3ZM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z',
      dots: 'M5 12h.01M12 12h.01M19 12h.01',
    }
    var ext = typeof createExtension === 'function' ? createExtension({
      react: react, h: h, useState: useState, useEffect: useEffect, useRef: useRef,
      worldId: worldId, prefix: prefix, worldsPath: worldsPath,
      getFrom: getFrom, postTo: postTo, api: api, post: post, failedTo: failedTo,
      Status: Status, Card: Card, KV: KV, list: list, clock: clock, local: local,
      remaining: remaining, notifyLaunchChange: notifyLaunchChange,
    }) : null
    var TABS = ext && typeof ext.tabs === 'function' ? ext.tabs(CORE_TABS) : CORE_TABS
    /** 一份快照的画面；life 为 null（停着，或生活线没能启动）或缺了哪一块都不会崩。 */
    function View(props) {
      var snap = props.snap, error = props.error
      var tabState = useState('overview'), tab = tabState[0], setTab = tabState[1]
      // 左列二级当前选中的具体分项（概览卡片 key 或旧 tab id）；选概览分项时 tab 固定为 overview。
      var subState = useState(''), sub = subState[0], setSub = subState[1]
      var busyState = useState(false), busy = busyState[0], setBusy = busyState[1]
      var failState = useState(null), fail = failState[0], setFail = failState[1]
      var running = snap.running === true
      var name = snap.name && snap.name !== 'TA' ? snap.name : ''
      var addingState = useState(false), adding = addingState[0], setAdding = addingState[1]
      var newIdState = useState(''), newId = newIdState[0], setNewId = newIdState[1]
      var newNameState = useState(''), newName = newNameState[0], setNewName = newNameState[1]
      var addMsgState = useState(''), addMsg = addMsgState[0], setAddMsg = addMsgState[1]
      var addBusyState = useState(false), addBusy = addBusyState[0], setAddBusy = addBusyState[1]
      var deletingState = useState(false), deleting = deletingState[0], setDeleting = deletingState[1]
      var delMsgState = useState(''), delMsg = delMsgState[0], setDelMsg = delMsgState[1]
      var delBusyState = useState(false), delBusy = delBusyState[0], setDelBusy = delBusyState[1]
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
      function removeCurrent() {
        setDelBusy(true); setDelMsg('')
        removeWorld(snap.worldId).then(function (removed) {
          setDelBusy(false)
          setDelMsg('已从配置移除「' + removed.worldId + '」。重启 DSH 后生效（磁盘上的存档文件已保留）。')
        }, function (e) { setDelBusy(false); setDelMsg('删除失败：' + (e.message || e)) })
      }
      function power() {
        if (running && !window.confirm('停止后，我不会再被叫醒，记忆块、人设和世界提示词都会撤下，这段时间的对话也不记。要停止吗？')) return
        setBusy(true); setFail(null)
        post(running ? 'stop' : 'start').then(function () { props.refresh(); notifyLaunchChange() }, function (e) { setFail(String(e.message || e)) }).then(function () { setBusy(false) })
      }
      // 设置页不给「小屋」入口（床 → 设置已在小屋）；旧 tab=room 或 cfc 不可用时一律回落概览。
      var visibleTabs = TABS.filter(function (t) { return t[0] !== 'room' && (t[0] !== 'cfc' || Boolean(snap && snap.cfc)) })
      var activeTab = tab === 'room' || (tab === 'cfc' && !(snap && snap.cfc)) ? 'overview' : tab
      useEffect(function () { if (tab === 'room' || (tab === 'cfc' && !(snap && snap.cfc))) setTab('overview') }, [tab, Boolean(snap && snap.cfc)])
      // 手账大标签 + 页内小切换：一级组固定为 19:52 的五组；每个旧页签/概览分段只归一个组，
      // 只改分组与跳转，不改各页组件、数据与功能。
      var groupLast = useRef({})
      var tabLabels = {}
      visibleTabs.forEach(function (t) { tabLabels[t[0]] = t[1] })
      var overviewItems = overviewSections(snap, props)
      var overviewByKey = {}
      overviewItems.forEach(function (item) { overviewByKey[item.key] = item })
      var CHANNEL_TABS = ['qq', 'wechat', 'telegram', 'phone', 'computer', 'inbox']
      var OVERVIEW_KEYS = ['ov:telemetry-notice', 'ov:update', 'ov:welcome', 'ov:now', 'ov:home', 'ov:health', 'ov:budget', 'ov:telemetry']
      var MEMORY_KEYS = ['ov:memory', 'ov:memory-switch', 'ov:preset', 'ov:compact-after-review', 'ov:continuity-compaction']
      var SYSTEM_KEYS = ['ov:schedule', 'ov:workspace']
      function knownTab(key) {
        return key === 'overview' || key === 'appearance' || key === 'persona' || key === 'prompt' || key === 'records' || key === 'cfc' || CHANNEL_TABS.indexOf(key) !== -1
      }
      // 概览分段沿用自己的 key（ov:*），节点原样复用 overviewSections 的 node；外观/心境/渠道/页签按原 tab id。
      function ovItem(key) {
        var item = overviewByKey[key]
        if (!item) return null
        return { key: item.key, label: item.label, node: item.node, tab: 'overview' }
      }
      function tabItem(key, label) {
        if (!Object.prototype.hasOwnProperty.call(tabLabels, key)) return null
        return { key: key, label: label || tabLabels[key], tab: key }
      }
      // 每组左侧分项严格按 19:52 分类与顺序；空/不可用项不生成（如无 cfc 就没有「心境」）。
      function itemsForGroup(g) {
        if (!g) return []
        var out = []
        function add(item) { if (item) out.push(item) }
        if (g.id === 'overview') {
          OVERVIEW_KEYS.forEach(function (k) { add(ovItem(k)) })
          add(tabItem('appearance')) // 外观从 VA-CfC 移来，固定在概览最后
          return out
        }
        if (g.id === 'persona') {
          add(tabItem('persona')); add(tabItem('prompt')); return out
        }
        if (g.id === 'memory') {
          MEMORY_KEYS.forEach(function (k) { add(ovItem(k)) })
          add(tabItem('cfc', '心境')) // 原 VA-CfC 页，标签只用「心境」，不再拿 VA-CfC 当副标题
          return out
        }
        if (g.id === 'connect') {
          // 概览的扩展卡（接入、阳台）随 overviewSections 的动态顺序，再接六路渠道。
          overviewItems.forEach(function (item) { if (item.key.indexOf('ov:ext:') === 0) add({ key: item.key, label: item.label, node: item.node, tab: 'overview' }) })
          CHANNEL_TABS.forEach(function (k) { add(tabItem(k)) })
          return out
        }
        if (g.id === 'system') {
          SYSTEM_KEYS.forEach(function (k) { add(ovItem(k)) })
          add(tabItem('records'))
          // 未识别的扩展页签仍留入口（并进系统组），绝不落到「其它」。
          visibleTabs.forEach(function (t) { if (!knownTab(t[0])) out.push({ key: t[0], label: t[1], tab: t[0] }) })
          return out
        }
        return out
      }
      var groups = TAB_GROUPS.map(function (g) {
        return { id: g.id, label: g.label, icon: g.icon, items: itemsForGroup(g) }
      }).filter(function (g) { return g.items.length })
      function selectItem(g, key) {
        if (!g || !key) return
        var items = g.items || itemsForGroup(g), picked = null
        for (var i = 0; i < items.length; i++) { if (items[i].key === key) { picked = items[i]; break } }
        if (!picked) return
        groupLast.current[g.id] = key
        setSub(key)
        var nextTab = picked.tab || 'overview'
        if (tab !== nextTab) setTab(nextTab)
      }
      function goGroup(g) {
        if (!g) return
        var items = g.items || itemsForGroup(g)
        if (!items.length) return
        var last = groupLast.current[g.id], next = ''
        for (var i = 0; i < items.length; i++) { if (items[i].key === last) { next = last; break } }
        if (!next) next = items[0].key
        selectItem(g, next)
      }
      var activeGroup = null, activeItems = [], activeSub = '', activeItem = null, activeSection = null
      // 先按已选二级 key 找它所属的一级组；找不到（旧状态/快照变化）再从 tab 回落。
      for (var gi = 0; gi < groups.length; gi++) {
        var giItems = groups[gi].items
        for (var si = 0; si < giItems.length; si++) {
          if (giItems[si].key === sub) { activeGroup = groups[gi]; activeItems = giItems; activeSub = sub; activeItem = giItems[si]; break }
        }
        if (activeGroup) break
      }
      if (!activeGroup) {
        // 旧 tab 值（overview / appearance / cfc / qq …）或分组收起后的回落：先按组 id，再按叶子页签。
        for (var gj = 0; gj < groups.length; gj++) {
          if (groups[gj].id === activeTab) { activeGroup = groups[gj]; activeItems = groups[gj].items; break }
        }
        if (!activeGroup) {
          for (var gk = 0; gk < groups.length && !activeGroup; gk++) {
            for (var sk = 0; sk < groups[gk].items.length; sk++) {
              var cand = groups[gk].items[sk]
              if (cand.key === activeTab || cand.tab === activeTab) { activeGroup = groups[gk]; activeItems = groups[gk].items; break }
            }
          }
        }
      }
      if (!activeGroup) { activeGroup = groups[0] || null; activeItems = activeGroup ? activeGroup.items : [] }
      if (activeGroup) {
        if (!activeSub) {
          var lastKey = groupLast.current[activeGroup.id]
          for (var ai = 0; ai < activeItems.length; ai++) { if (activeItems[ai].key === lastKey) { activeSub = lastKey; break } }
          if (!activeSub) activeSub = activeItems.length ? activeItems[0].key : ''
        }
        groupLast.current[activeGroup.id] = activeSub
        for (var aj = 0; aj < activeItems.length; aj++) { if (activeItems[aj].key === activeSub) { activeItem = activeItems[aj]; activeSection = activeItems[aj].node || null; break } }
      }
      // 右正文的调度键：ov:* 仍走 overview 分段容器，其余仍用原 tab id（appearance/cfc/qq/records/persona…）。
      var renderTab = activeItem ? (activeItem.tab || 'overview') : activeTab
      function groupMark(g) {
        if (g.id === 'overview') return running ? '运行中' : '已停止'
        return g.items.length + ' 项'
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
            h('button', { className: 'dw-ghost' + (adding ? ' on' : ''), onClick: function () { setAdding(!adding); setDeleting(false); setAddMsg('') } }, '＋ 新增世界'),
            h('button', { type: 'button', className: 'dw-ghost dw-danger' + (deleting ? ' on' : ''), disabled: worldOptions.length <= 1, title: worldOptions.length <= 1 ? '至少保留一个世界' : '从配置移除当前世界（保留存档文件）', onClick: function () { setDeleting(!deleting); setAdding(false); setDelMsg('') } }, '删除世界'),
            h('button', { className: 'dw-power' + (running ? ' stop' : ''), disabled: busy, onClick: power }, busy ? '……' : running ? '停止' : '开始')),
          adding ? h('div', { className: 'dw-newworld' },
            h('input', { type: 'text', 'aria-label': '世界的名字', placeholder: '世界的名字：字母、数字、- _', value: newId, onChange: function (e) { setNewId(e.target.value) } }),
            h('input', { type: 'text', 'aria-label': '我叫什么', placeholder: '我叫什么（可以以后再填）', value: newName, onChange: function (e) { setNewName(e.target.value) } }),
            h('button', { className: 'dw-btn primary', disabled: addBusy, onClick: add }, addBusy ? '添加中…' : '添加'),
            h('button', { className: 'dw-btn', onClick: function () { setAdding(false); setAddMsg('') } }, '取消'),
            h('div', { className: 'dw-hint' }, addMsg ? h(Status, { msg: addMsg }) : '每个世界有自己的家、记忆和人设。添加后重启 DSH，在「新增世界」旁选它，再按「开始」。')) : null,
          deleting ? h('div', { className: 'dw-newworld', role: 'region', 'aria-label': '移除世界确认' },
            h('div', { className: 'dw-hint' }, delMsg ? h(Status, { msg: delMsg }) : running
              ? '「' + snap.worldId + '」正在运行，请先点右上角「停止」再移除。'
              : '将从 profile 配置中移除「' + snap.worldId + '」，重启 DSH 后生效。磁盘上的归档、日记、「我」和认识页都会保留。'),
            h('button', { type: 'button', className: 'dw-btn danger', disabled: delBusy || running, onClick: removeCurrent }, delBusy ? '移除中…' : '确认移除'),
            h('button', { type: 'button', className: 'dw-btn', onClick: function () { setDeleting(false); setDelMsg('') } }, '取消')) : null),
        // 一级菜单：顶部横排粉色手账大标签（全部 group：图标 + 名称 + 状态/计数）。
        h('nav', { className: 'dw-bigtags', 'aria-label': '控制台分区' }, groups.map(function (g) {
          var on = Boolean(activeGroup && activeGroup.id === g.id)
          return h('button', {
            key: g.id, type: 'button',
            className: 'dw-bigtag' + (on ? ' on' : ''),
            'aria-pressed': on ? 'true' : 'false',
            onClick: function () { goGroup(g) },
          },
            h('span', { className: 'dw-bigtag-ic', 'aria-hidden': 'true' },
              h('svg', { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', focusable: 'false' },
                h('path', { d: BIG_ICON_PATHS[g.icon] || BIG_ICON_PATHS.dots }))),
            h('b', null, g.label),
            h('small', null, groupMark(g)))
        })),
        // 一级下面：二级菜单竖排在左（只列当前一级组的页签/分支），三级内容在右、独立滚动。
        h('div', { className: 'dw-settings-columns' },
          h('aside', { className: 'dw-subnav', 'aria-label': activeGroup.label + ' · 当前分组页签' },
            activeItems.map(function (item) {
              var on = activeSub === item.key
              var onlyOne = activeItems.length === 1
              return h('button', {
                key: item.key, type: 'button',
                className: 'dw-subnav-item' + (on ? ' on' : ''),
                'aria-current': on ? 'page' : undefined,
                onClick: function () { selectItem(activeGroup, item.key) },
              },
                h('span', { className: 'dw-subnav-ic', 'aria-hidden': 'true' },
                  onlyOne
                    ? h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', focusable: 'false' },
                        h('path', { d: BIG_ICON_PATHS[activeGroup.icon] || BIG_ICON_PATHS.dots }))
                    : h('i', { className: 'dw-subnav-dot' })),
                h('span', { className: 'dw-subnav-label' }, item.label),
                on
                  ? h('small', { className: 'dw-subnav-mark' }, '当前')
                  : (onlyOne ? h('small', { className: 'dw-subnav-mark' }, groupMark(activeGroup)) : null))
            })),
          h('section', { className: 'dw-main', 'aria-label': activeGroup.label + ' · 当前页面' },
            // 原内容条件块整体收进 .dw-content：组件、props、判断逻辑原样不动；
            // 只把调度键换成当前叶子项的 renderTab（ov:* → overview，其余原 tab id）。
            h('div', { className: 'dw-content', 'data-dw-tab': renderTab, 'data-dw-sub': activeSub },
              renderTab === 'persona' || renderTab === 'prompt' ? h('div', { className: 'dw-pane' },
                h(HomeApply, { snap: snap, refresh: props.refresh }),
                renderTab === 'persona' ? h(PersonaEditor, { onSaved: props.refresh }) : h(PromptEditor, null)) : null,
              renderTab === 'overview' ? h('div', { className: 'dw-pane dw-overview-section', 'data-dw-overview': activeSub }, activeSection || h(Overview, { snap: snap, refresh: props.refresh })) : null,
              renderTab === 'records' ? h(Records, { snap: snap, tick: props.tick }) : null,
              renderTab === 'archive' ? h(MemorySearch, { zone: snap.timeZone }) : null,
              renderTab === 'photos' ? h(PhotoAlbum, { tick: props.tick, zone: snap.timeZone, enabled: snap.photosEnabled !== false }) : null,
              renderTab === 'cfc' && snap.cfc ? h(VaCfc, { cfc: snap.cfc, running: running, zone: snap.timeZone, refresh: props.refresh }) : null,
              ext && typeof ext.renderTab === 'function' ? ext.renderTab(renderTab, { snap: snap, name: name, running: running, tick: props.tick, refresh: props.refresh }) : null))
        )
      )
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
      var fastPoll = Boolean(snap && snap.modules && snap.modules.listen && snap.modules.listen.installing) || Boolean(snap && snap.cfc && snap.cfc.env && (snap.cfc.env.status === 'installing' || snap.cfc.env.status === 'checking'))
      useEffect(function () {
        if (!fastPoll || off) return
        var id = setInterval(function () { if (document.visibilityState === 'visible' && loadRef.current) loadRef.current() }, 1500)
        return function () { clearInterval(id) }
      }, [fastPoll, off])
      if (off) return h('div', { className: 'dw' }, h('div', { className: 'dw-muted' }, '世界控制台需要桌面版宿主'))
      if (!snap) return h('div', { className: 'dw' }, error ? h('div', { className: 'dw-bad' }, '读取失败：' + error) : h('div', { className: 'dw-muted' }, '读取中…'))
      return h(View, { snap: snap, error: error, tick: tick, worlds: props && props.worlds, onSelectWorld: props && props.onSelectWorld, refresh: function () { if (loadRef.current) loadRef.current() } })
    }


    var coreTest = { UpdateNotice: UpdateNotice, Budget: Budget, Health: Health, VaCfc: VaCfc, TrailPlot: TrailPlot, TrailSumChart: TrailSumChart, MoodTrail: MoodTrail, Memory: Memory, MemorySwitch: MemorySwitch, SessionPreset: SessionPreset, MemorySearch: MemorySearch, latest: latest, searchMemory: searchMemory, memoryQuery: memoryQuery, dayStartIso: dayStartIso, WorkspacePermission: WorkspacePermission, CompactAfterReview: CompactAfterReview, ContinuityCompaction: ContinuityCompaction, Schedule: Schedule, HomeApply: HomeApply, PhotoAlbum: PhotoAlbum, Activity: Activity, Diary: Diary, View: View, Overview: Overview, PersonaEditor: PersonaEditor, PromptEditor: PromptEditor, loadSnapshot: loadSnapshot, renderPersona: renderPersona, applyPersonaCard: applyPersonaCard, TAB_GROUPS: TAB_GROUPS, overviewSections: overviewSections }
    return { Console: Console, test: ext && ext.test ? Object.assign({}, coreTest, ext.test) : coreTest }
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
  /** 从 profile 配置中移除一个新增的世界（保留存档文件）；重启后生效。 */
  async function removeWorld(worldId) {
    var response = await fetch(worldsPath, { method: 'DELETE', cache: 'no-store', headers: { 'content-type': 'application/json', 'x-dsh-world': '1' }, body: JSON.stringify({ worldId: worldId }) })
    var body = await response.json().catch(function () { return {} })
    if (!response.ok) throw new Error(body.error || 'HTTP ' + response.status)
    return body
  }

  function registerWorldClient(opts) {
    window.__ModuleLoader__.load({
      id: opts.id,
      factory: function (require) {
        var react = require('react')
        var h = react.createElement
        function SelectedWorld(props) {
          var components = react.useState(function () { return worldConsole(react, props.worldId, opts.createExtension) })[0]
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
          return h('div', { className: 'dw-settings-root' }, h(SelectedWorld, { key: selected, worldId: selected, worlds: ids, onSelectWorld: choose }))
        }

        function WorldPanel() {
          // 初始 present：小屋点床时 requestConsolePresent() 留下的请求（只消费一次）。
          var presentState = react.useState(function () { return consumeConsolePresentRequest() })
          var present = presentState[0]
          var setPresent = presentState[1]

          // present 的同步镜像：事件 / fullscreenchange 回调里不等下一次渲染就要读到最新值。
          var presentRef = react.useRef(present)
          // 本轮 present 的来源：'cottage' = 小屋点床（初始请求/事件）；'manual' = 控制台自己的「全屏」；null = 未展示。
          // 来源决定是否显示「返回小屋」以及退出后回小屋还是留在控制台。
          var originState = react.useState(present ? 'cottage' : null)
          var origin = originState[0]
          var setOrigin = originState[1]
          var originRef = react.useRef(origin)
          // 是否曾观测到「当前文档处于原生全屏」（含进入本面板 present 之前的旧全屏，例如小屋）。
          var seenActiveRef = react.useRef(false)
          // 本轮 present 开始时是否已有别的原生全屏在生效（小屋的全屏还没退完）。
          // 这样的旧全屏退出时产生的 fullscreenchange 不能当成「我们被 Esc 退出」，否则会误撤 fixed 层。
          var preexistingFullscreenRef = react.useRef(false)
          // 本轮 present 是否真的确认进入过原生全屏（收到我们的 entry fullscreenchange 或请求成功）。
          var nativeEverRef = react.useRef(false)
          // 原生全屏请求在途标记：避免 onClick / 事件 / effect 重复申请。
          var requestingRef = react.useRef(false)
          // 原生全屏请求被拒 / 退出旧全屏途中失败时的有限重试（静默）。
          var retryTimerRef = react.useRef(0)
          var retryCountRef = react.useRef(0)
          var disposedRef = react.useRef(false)

          function clearRetry() {
            if (retryTimerRef.current) {
              try { clearTimeout(retryTimerRef.current) } catch (e) {}
              retryTimerRef.current = 0
            }
          }

          /** 记下来源（ref 给事件回调同步读，state 给工具条渲染）。 */
          function rememberOrigin(next) {
            originRef.current = next
            setOrigin(next)
          }

          // 回小屋：优先调本文件暴露的 __dshWorldCottage.returnToCottage（切回会话主面板 + 重开 dialog）；
          // 没有就派发 dsh-world:return-cottage，由模块级监听者（同样调 returnToCottage）处理。
          function requestCottageReturn() {
            try {
              var api = (typeof window !== 'undefined') ? window.__dshWorldCottage : null
              if (api && typeof api.returnToCottage === 'function') { api.returnToCottage(); return }
            } catch (e) {}
            try { window.dispatchEvent(new CustomEvent('dsh-world:return-cottage')) } catch (e) {}
          }

          // 返回会话：调本文件暴露的 __dshWorldCottage.returnToSession（清 pending → selectPanel(null) → 校验重试）；
          // 没有就派发 dsh-world:return-session，由模块级监听者处理。
          function requestSessionReturn() {
            try {
              var api = (typeof window !== 'undefined') ? window.__dshWorldCottage : null
              if (api && typeof api.returnToSession === 'function') { api.returnToSession(); return }
            } catch (e) {}
            try { window.dispatchEvent(new CustomEvent('dsh-world:return-session')) } catch (e) {}
          }

          // 同步更新 present（state + ref），并清理/初始化本轮 present 的附属状态。
          function applyPresent(next) {
            if (next) {
              if (!presentRef.current) {
                preexistingFullscreenRef.current = !!(typeof document !== 'undefined' && (document.fullscreenElement || seenActiveRef.current))
                nativeEverRef.current = false
                requestingRef.current = false
                retryCountRef.current = 0
                clearRetry()
              }
              presentRef.current = true
              setPresent(true)
            } else {
              presentRef.current = false
              nativeEverRef.current = false
              preexistingFullscreenRef.current = false
              requestingRef.current = false
              retryCountRef.current = 0
              clearRetry()
              setPresent(false)
            }
          }

          // 只退出当前原生全屏；没有原生全屏时什么都不做（fixed 降级时无副作用）。
          function exitNativeFullscreen() {
            try {
              if (typeof document === 'undefined' || !document.fullscreenElement) return
              if (typeof document.exitFullscreen !== 'function') return
              var result = document.exitFullscreen()
              if (result && typeof result.catch === 'function') result.catch(function () {})
            } catch (e) {}
          }

          // 原生全屏申请被拒/退出旧全屏途中失败时，有限次重试；成功后不再重试。
          function scheduleNativeRetry() {
            if (disposedRef.current || !presentRef.current) return
            if (document.fullscreenElement) return
            if (retryTimerRef.current || retryCountRef.current >= 3) return
            retryCountRef.current += 1
            try {
              retryTimerRef.current = setTimeout(function () {
                retryTimerRef.current = 0
                if (disposedRef.current || !presentRef.current) return
                requestNativeFullscreen()
              }, 180)
            } catch (e) {}
          }

          // 申请原生整窗全屏（documentElement → Electron 原生标题栏三键一起隐藏）。
          // 必须尽量在用户手势的同一调用栈里调用；被拒/不支持一律静默（Promise catch）。
          function requestNativeFullscreen() {
            if (disposedRef.current) return
            try {
              if (typeof document === 'undefined' || !document.documentElement) return
              // 已经在原生全屏（如小屋的全屏还没退完）或在途：不叠加申请；
              // 等 fullscreenchange 到达后再决定是否重试（旧全屏退出时 onFullscreenChange 会重试）。
              if (document.fullscreenElement) return
              if (requestingRef.current) return
              var root = document.documentElement
              if (typeof root.requestFullscreen !== 'function') return
              requestingRef.current = true
              var result = root.requestFullscreen()
              if (result && typeof result.then === 'function') {
                result.then(function () {
                  requestingRef.current = false
                  if (disposedRef.current || !presentRef.current) {
                    // 请求还在路上时面板已退出/卸载：别把页面留在原生全屏里。
                    if (document.fullscreenElement) exitNativeFullscreen()
                    return
                  }
                  if (document.fullscreenElement) {
                    nativeEverRef.current = true
                    preexistingFullscreenRef.current = false
                  }
                }, function () {
                  // 被拒（无手势/策略不允许）或退出旧全屏途中失败：静默，稍后有限重试。
                  requestingRef.current = false
                  scheduleNativeRetry()
                })
              } else {
                requestingRef.current = false
              }
            } catch (e) {
              requestingRef.current = false
              scheduleNativeRetry()
            }
          }

          // 系统/浏览器自己结束了本轮原生全屏（没经过我们的 exitPresent，如系统 Esc 直接退了全屏）：
          // 撤 fixed 层；如果来源是小屋，也同样回到小屋。
          function finishExitFromSystem() {
            var from = originRef.current
            originRef.current = null
            setOrigin(null)
            applyPresent(false)
            if (from === 'cottage') requestCottageReturn()
          }

          // 等原生全屏真正退出后再执行收尾回调（避免旧 fullscreenchange 误伤后续切换）；
          // 事件不来时用 500ms 兜底。
          function waitNativeFullscreenGone(callback) {
            var done = false
            var timer = 0
            function go() {
              if (done) return
              done = true
              try { document.removeEventListener('fullscreenchange', go) } catch (e) {}
              if (timer) { try { clearTimeout(timer) } catch (e) {} }
              if (disposedRef.current) return
              try { callback() } catch (e) {}
            }
            try { document.addEventListener('fullscreenchange', go) } catch (e) { go(); return }
            try { timer = setTimeout(go, 500) } catch (e) {}
          }

          // 退出展示：先同步撤 fixed 层，再退原生全屏（没有原生全屏时只撤 fixed 层）。
          // target='session'：退出后切回会话主面板（不重开小屋、不留 pending）；
          // target='cottage'：等原生全屏真正退出后再切回会话主面板并重开小屋（避免旧 fullscreenchange 误关刚开的 dialog）；
          // target='console'：控制台自己的「全屏」，照旧只退出展示/全屏，留在控制台。
          function exitPresentTo(target) {
            var from = originRef.current
            originRef.current = null
            setOrigin(null)
            applyPresent(false)
            var hadNative = false
            try { hadNative = !!(typeof document !== 'undefined' && document.fullscreenElement) } catch (e) {}
            exitNativeFullscreen()
            if (target === 'session') {
              if (!hadNative) { requestSessionReturn(); return }
              waitNativeFullscreenGone(requestSessionReturn)
              return
            }
            if (from !== 'cottage') return
            if (!hadNative) { requestCottageReturn(); return }
            waitNativeFullscreenGone(requestCottageReturn)
          }

          // 既有入口（「返回小屋」/ Esc / 手动全屏退出）：小屋来源回小屋，其余留在控制台。
          function exitPresent() {
            exitPresentTo(originRef.current === 'cottage' ? 'cottage' : 'console')
          }

          // 「返回会话」入口：只回会话，不重开小屋。
          function exitPresentToSession() {
            exitPresentTo('session')
          }

          // 挂载期：监听原生全屏变化 + 小屋点床的 present 事件；卸载时退出仍属于本面板的原生全屏。
          react.useEffect(function () {
            disposedRef.current = false
            seenActiveRef.current = !!document.fullscreenElement
            if (presentRef.current && seenActiveRef.current) preexistingFullscreenRef.current = true

            function onFullscreenChange() {
              if (disposedRef.current) return
              var el = document.fullscreenElement
              if (el) {
                // 原生全屏真的生效了：如果这次是本面板申请的（或已确认是本轮的全屏），
                // 就记为本轮 native，fixed 层继续保留。
                seenActiveRef.current = true
                var ours = requestingRef.current || nativeEverRef.current
                requestingRef.current = false
                if (presentRef.current && ours) {
                  nativeEverRef.current = true
                  preexistingFullscreenRef.current = false
                }
                return
              }
              // 现在不在原生全屏里：先记下之前是否确认进过、再清掉。
              seenActiveRef.current = false
              var wasNative = nativeEverRef.current
              nativeEverRef.current = false
              requestingRef.current = false
              if (!presentRef.current) return
              if (wasNative) {
                // 本轮自己的原生全屏被 Esc / 系统退出 → 按来源收尾（小屋来源回小屋）。
                finishExitFromSystem()
                return
              }
              if (preexistingFullscreenRef.current) {
                // present 开始时已有的原生全屏（刚离开小屋、它还没退完）现在退出了：
                // 这不是本面板的原生全屏退出，不能误撤 fixed 层；转而再申请一次原生全屏
                // （此刻通常还在点床的用户手势有效期内）。
                preexistingFullscreenRef.current = false
                requestNativeFullscreen()
                return
              }
              // present 为 true 但既没确认过原生全屏、也不是旧全屏退出：外部结束了原生全屏
              // （或错过了 entry 事件），按来源收尾。
              finishExitFromSystem()
            }

            function onPresent() {
              // 消费掉请求标记，避免之后重新 mount 时又展示一次。
              consumeConsolePresentRequest()
              if (disposedRef.current) return
              // 小屋点床 → 来源记为 cottage（覆盖之前可能是 manual 的来源）。
              originRef.current = 'cottage'
              setOrigin('cottage')
              applyPresent(true)
              // 与派发事件同一调用栈：小屋点床后仍处在用户手势有效期里，原生全屏成功率最高。
              requestNativeFullscreen()
            }

            document.addEventListener('fullscreenchange', onFullscreenChange)
            window.addEventListener('dsh-world:console-present', onPresent)
            return function () {
              disposedRef.current = true
              document.removeEventListener('fullscreenchange', onFullscreenChange)
              window.removeEventListener('dsh-world:console-present', onPresent)
              clearRetry()
              // 卸载时若面板仍拥有原生全屏，退出，避免把宿主留在全屏。
              if (document.fullscreenElement && (presentRef.current || nativeEverRef.current)) exitNativeFullscreen()
            }
          }, [])

          // present=true 期间：锁 html/body overflow、捕获 Esc、并在还没进原生全屏时补申请一次
          // （含初次 present=true 的 mount；此时可能已没有用户手势，被拒就静默保留 fixed 层）。
          react.useEffect(function () {
            if (!present) return
            var root = document.documentElement
            var body = document.body
            var prevRoot = root && root.style ? root.style.overflow : ''
            var prevBody = body && body.style ? body.style.overflow : ''
            if (root && root.style) root.style.overflow = 'hidden'
            if (body && body.style) body.style.overflow = 'hidden'
            function onKey(event) {
              if (!event || (event.key !== 'Escape' && event.key !== 'Esc')) return
              event.preventDefault()
              event.stopPropagation()
              if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation()
              exitPresent()
            }
            window.addEventListener('keydown', onKey, true)
            if (!document.fullscreenElement && !nativeEverRef.current) requestNativeFullscreen()
            return function () {
              window.removeEventListener('keydown', onKey, true)
              if (root && root.style) root.style.overflow = prevRoot
              if (body && body.style) body.style.overflow = prevBody
            }
          }, [present])

          var page = h('div', {
            className: 'dw-page' + (present ? ' dw-present' : ''),
            style: {
              height: '100%',
              overflowY: 'auto',
              boxSizing: 'border-box',
              padding: '28px clamp(20px, 4vw, 48px) 48px',
              paddingInlineStart: 'max(clamp(20px, 4vw, 48px), var(--dsh-frame-leading-clearance, 0px))',
            },
          },
            h('div', { className: 'dw-present-tools' },
              present
                ? (origin === 'cottage'
                    // 从床进来：并排「返回小屋」「返回会话」；都退出展示/原生全屏，但去向不同。
                    ? [
                        h('button', { key: 'return', type: 'button', className: 'dw-present-return', onClick: exitPresent, 'aria-label': '返回小屋', title: '返回小屋（Esc）' }, '返回小屋'),
                        h('button', { key: 'return-session', type: 'button', className: 'dw-present-session', onClick: exitPresentToSession, 'aria-label': '返回会话', title: '返回会话（退出全屏）' }, '返回会话'),
                      ]
                    // 控制台自己手动全屏：保持原来的退出全屏 / × 两个键，退出后留在控制台。
                    : [
                        h('button', { key: 'exit', type: 'button', onClick: exitPresent, 'aria-label': '退出全屏控制台', title: '退出全屏（Esc）' }, '退出全屏'),
                        h('button', { key: 'close', type: 'button', className: 'dw-present-x', onClick: exitPresent, 'aria-label': '退出全屏控制台', title: '关闭全屏展示（Esc）' }, '×'),
                      ])
                : h('button', {
                    type: 'button',
                    // 必须在点击的同一调用栈里直接申请原生全屏，保住用户手势；随后再切 present。
                    // 来源记为 manual：退出后留在控制台，不回小屋。
                    onClick: function () { rememberOrigin('manual'); applyPresent(true); requestNativeFullscreen() },
                    'aria-label': '全屏展示世界控制台',
                    title: '全屏展示（Esc 退出）',
                  }, '全屏')),
            h(WorldSettings))
          if (present) {
            // 直接挂到 body，避免主内容区的 transform/contain 影响 fixed 定位；退出时回到原插槽。
            try {
              var rd = require('react-dom')
              if (rd && typeof rd.createPortal === 'function') return rd.createPortal(page, document.body)
            } catch (e) {}
          }
          return page
        }
        function WorldPanelIcon(props) {
          var size = (props && props.size) || 18
          return h('svg', {
            width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
            stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round',
            'aria-hidden': 'true', focusable: 'false',
          },
            h('circle', { cx: 12, cy: 12, r: 9 }),
            h('path', { d: 'M3.6 9h16.8M3.6 15h16.8M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18' }))
        }

        var exports = { inject: ['slots', 'sessions'] }
        Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
        exports.apply = function (ctx) {
          var hasSidebarPanel = false
          var disposeSettings = null
          ctx.slots.inject('main', function () {
            return ctx.slots.register({ name: 'main', key: 'world-console' }, function () { return h(WorldPanel) })
          })
          ctx.slots.inject('sidebar.panellist', function () {
            hasSidebarPanel = true
            if (disposeSettings) { disposeSettings(); disposeSettings = null }
            var dispose = ctx.slots.register({ name: 'sidebar.panellist', id: 'world-console', order: 5, label: 'World 控制台' }, WorldPanelIcon)
            return function () {
              hasSidebarPanel = false
              if (typeof dispose === 'function') dispose()
            }
          })
          // DSH 0.2.x fallback: mount in settings only when sidebar.panellist is not provided by the host.
          ctx.slots.inject('settings.section', function () {
            if (hasSidebarPanel) return
            disposeSettings = ctx.slots.register({ name: 'settings.section', id: 'world-console', order: 28, label: 'World 控制台' }, function () { return h(WorldSettings) })
            return function () {
              if (disposeSettings) { disposeSettings(); disposeSettings = null }
            }
          })
          if (typeof opts.applyExtraSlots === 'function') opts.applyExtraSlots(ctx, react, require)
        }
        Object.defineProperty(exports, '__test', { value: function (worldId) {
          var base = worldConsole(react, worldId, opts.createExtension).test
          return typeof opts.extraTest === 'function' ? Object.assign({}, base, opts.extraTest()) : base
        } })
        return exports
      }
    })
  }
