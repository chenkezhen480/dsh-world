// 新 3D 小屋 · 七处物件的「真实模型几何」描边 / hover 表面暖光 / 斜向扫光。
//
// 不再画任何屏幕热区框、椭圆、圆角矩形或凸包：从新屋真实 Three.js 网格的顶点里，按每件家具
// 实际所在的世界区域取出该物件自身的三角面（床、两幅画框、镜子、五斗柜、电脑、书架；天气牌从
// weatherBoard.board 的真实牌面/木板网格取）。随后：
//   - 描边 = 这些真实三角面复制的「背面沿法线外扩约 1.75px」反向外壳（旧 R5 同一做法），常亮超细暖金线，
//     hover 不改变外框、不额外画框；
//   - hover 暖光 + 斜向扫光 = 叠加在同一批真实三角面上的 additive 表面材质（depthTest 与场景一致，
//     被前景物件遮挡的背面不会透光）；扫光沿屏幕 NDC 斜向带移动，落在真实表面。
//
// 点击热区仍由 hotspots.js 的不可见命中区负责；本模块只替换视觉，不接管 pointer 事件。
// 依赖：window.__newCottage（含 THREE、groups、weatherBoard、canvas、stage）与 window.__dshHotspots。
(function () {
  'use strict';
  if (window.__dshHotspotGeometry && window.__dshHotspotGeometry.version) return;

  const errors = [];
  const note = (where, error) => {
    if (errors.length >= 20) return;
    try { errors.push(where + ': ' + String((error && error.message) || error)); }
    catch { errors.push(where + ': unknown error'); }
  };

  const KINDS = ['bed', 'frame', 'mirror', 'dresser', 'computer', 'shelf', 'weather'];
  // World selection volumes (upright scene coords: x right, y up, z front). These only decide which
  // real triangles belong to an object; all visible lines and lights are built from those triangles.
  const REGIONS = {
    bed: [{ group: 'zone_bed', min: [-1.15, 0.05, -2.25], max: [0.22, 1.22, -0.72] }],
    frame: [
      { group: 'zone_desk', min: [2.8, 1.55, -2.25], max: [3.68, 2.16, -2.08] },
    ],
    mirror: [{ group: 'zone_mirror', min: [1.22, 0.10, -2.28], max: [2.28, 1.98, -1.98] }],
    dresser: [{ group: 'zone_bed', min: [0.42, 0.05, -2.22], max: [1.2, 1.08, -1.45] }],
    computer: [{ group: 'zone_desk', min: [2.85, 0.45, -1.95], max: [3.45, 1.1, -1.5] }],
    shelf: [{ group: 'zone_desk', min: [2.78, 1.08, -2.2], max: [3.96, 1.62, -1.8] }],
  };

  // Old R5 pulse rhythm, reused so the sweeps stay staggered and slow.
  const SHEEN = {
    periods: [4.6, 4.8, 5.0, 4.6, 4.8, 5.0, 4.8],
    phases: [0.00, 0.17, 0.34, 0.51, 0.68, 0.85, 0.09],
    strengths: [0.34, 0.32, 0.35, 0.33, 0.31, 0.40, 0.19],
    hover: [0.52, 0.50, 0.54, 0.52, 0.50, 0.52, 0.36],
  };
  // 设计口径「一眼可见但不刺眼」：略提亮、略加粗，仍是细暖金线，hover 不再改变外框。
  const OUTLINE = { alpha: 0.76, width: 1.75, color: [1.0, 0.85, 0.57] };

  const OUTLINE_VERT = `
    uniform vec2 uRes;
    uniform float uPx;
    void main() {
      vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      vec3 n = normalize(normalMatrix * normal);
      vec2 d = (projectionMatrix * vec4(n, 0.0)).xy;
      float l = length(d);
      if (l > 0.00001) clip.xy += (d / l) * (uPx * 2.0 / uRes) * clip.w;
      gl_Position = clip;
    }`;
  const OUTLINE_FRAG = `
    uniform vec3 uColor;
    uniform float uAlpha;
    void main() { gl_FragColor = vec4(uColor, uAlpha); }`;

  const SHEEN_VERT = `
    varying vec2 vNdc;
    varying vec3 vN;
    varying vec3 vView;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vec4 clip = projectionMatrix * mv;
      vNdc = clip.xy / clip.w;
      vN = normalize(normalMatrix * normal);
      vView = -mv.xyz;
      gl_Position = clip;
    }`;
  const SHEEN_FRAG = `
    uniform float uTime;
    uniform float uPhase;
    uniform float uPeriod;
    uniform float uStrength;
    uniform float uHover;
    uniform float uHoverStrength;
    uniform float uRadius;
    uniform vec2 uCenter;
    uniform vec3 uColor;
    varying vec2 vNdc;
    varying vec3 vN;
    varying vec3 vView;
    void main() {
      vec2 dir = vec2(0.780869, 0.624695);
      float t = dot(vNdc - uCenter, dir) / max(uRadius, 0.02);
      float sweep = fract(uTime / uPeriod + uPhase);
      float c = mix(-1.45, 1.45, sweep);
      float d = (t - c) / 0.27;
      float band = exp(-d * d);
      float hv = clamp(uHover, 0.0, 1.0);
      float a = band * uStrength * (1.0 + 0.45 * hv);
      // hover：整面暖光，掠射角略亮；只在真实表面上叠加，绝不描任何外框。
      float facing = clamp(dot(normalize(vN), normalize(vView)), 0.0, 1.0);
      float rim = pow(1.0 - facing, 2.0);
      float wash = 0.42 + 0.58 * rim;
      a += hv * uHoverStrength * wash;
      if (a < 0.002) discard;
      gl_FragColor = vec4(uColor, a);
    }`;

  let bridge = null, THREE = null, canvas = null, camera = null, scene = null;
  let group = null, raf = 0, started = false, disposed = false, blank = null;
  const records = [];
  const hoverSmoothed = Object.fromEntries(KINDS.map((k) => [k, 0]));
  let lastNow = 0;
  let lastRedraw = 0;
  const tmpV = { v: null };

  function injectHideStyle() {
    try {
      if (document.getElementById('dsh-hotspot-geometry-style')) return;
      const style = document.createElement('style');
      style.id = 'dsh-hotspot-geometry-style';
      // The old screen-space outline/boxes are gone. Its pointer hit-test still works hidden.
      style.textContent = '#dsh-hotspots{display:none!important}';
      document.head.append(style);
    } catch (error) { note('style', error); }
  }

  function worldV(x, y, z) {
    const V = THREE.Vector3;
    return new V(x, y, z);
  }

  /** Collect real triangles from one mesh (optionally only triangles fully inside a world box). */
  function collectMesh(mesh, min, max, out) {
    const geo = mesh.geometry;
    if (!geo || !geo.attributes || !geo.attributes.position) return;
    const pos = geo.attributes.position;
    const nrm = geo.attributes.normal;
    const idx = geo.index;
    const triCount = (idx ? idx.count : pos.count) / 3;
    const mw = mesh.matrixWorld;
    const nm = new THREE.Matrix3().getNormalMatrix(mw);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const na = new THREE.Vector3(), nb = new THREE.Vector3(), nc = new THREE.Vector3();
    const face = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
    const P = new THREE.Vector3(), N = new THREE.Vector3();
    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      a.fromBufferAttribute(pos, i0).applyMatrix4(mw);
      b.fromBufferAttribute(pos, i1).applyMatrix4(mw);
      c.fromBufferAttribute(pos, i2).applyMatrix4(mw);
      if (min && max) {
        if (a.x < min[0] || a.x > max[0] || a.y < min[1] || a.y > max[1] || a.z < min[2] || a.z > max[2]) continue;
        if (b.x < min[0] || b.x > max[0] || b.y < min[1] || b.y > max[1] || b.z < min[2] || b.z > max[2]) continue;
        if (c.x < min[0] || c.x > max[0] || c.y < min[1] || c.y > max[1] || c.z < min[2] || c.z > max[2]) continue;
      }
      if (nrm) {
        na.fromBufferAttribute(nrm, i0).applyMatrix3(nm).normalize();
        nb.fromBufferAttribute(nrm, i1).applyMatrix3(nm).normalize();
        nc.fromBufferAttribute(nrm, i2).applyMatrix3(nm).normalize();
      } else {
        e1.copy(b).sub(a); e2.copy(c).sub(a); face.copy(e1).cross(e2).normalize();
        na.copy(face); nb.copy(face); nc.copy(face);
      }
      for (const [p, n] of [[a, na], [b, nb], [c, nc]]) {
        out.pos.push(p.x, p.y, p.z);
        out.nor.push(n.x, n.y, n.z);
        if (p.x < out.min[0]) out.min[0] = p.x;
        if (p.y < out.min[1]) out.min[1] = p.y;
        if (p.z < out.min[2]) out.min[2] = p.z;
        if (p.x > out.max[0]) out.max[0] = p.x;
        if (p.y > out.max[1]) out.max[1] = p.y;
        if (p.z > out.max[2]) out.max[2] = p.z;
      }
      out.tris++;
    }
    P.copy(a); N.copy(na);
  }

  function emptyOut() {
    return { pos: [], nor: [], tris: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  }

  function collectObject(kind) {
    const out = emptyOut();
    if (kind === 'weather') {
      const face = bridge.weatherBoard && bridge.weatherBoard.face;
      const body = face && face.parent;
      if (body) {
        body.updateWorldMatrix(true, true);
        body.traverse((o) => { if (o.isMesh) collectMesh(o, null, null, out); });
      }
      return out;
    }
    const regions = REGIONS[kind] || [];
    for (const r of regions) {
      const g = bridge.groups && bridge.groups.get(r.group);
      if (!g) continue;
      g.updateWorldMatrix(true, true);
      g.traverse((o) => { if (o.isMesh) collectMesh(o, r.min, r.max, out); });
    }
    return out;
  }

  function makeLineMaterial() {
    return new THREE.ShaderMaterial({
      uniforms: {
        uRes: { value: new THREE.Vector2(1, 1) },
        uPx: { value: OUTLINE.width },
        uColor: { value: new THREE.Color(...OUTLINE.color) },
        uAlpha: { value: OUTLINE.alpha },
      },
      vertexShader: OUTLINE_VERT,
      fragmentShader: OUTLINE_FRAG,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.BackSide,
      blending: THREE.NormalBlending,
      toneMapped: false,
      fog: false,
    });
  }

  function makeSheenMaterial(index, kind) {
    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPhase: { value: SHEEN.phases[index] },
        uPeriod: { value: SHEEN.periods[index] },
        uStrength: { value: SHEEN.strengths[index] },
        uHover: { value: 0 },
        uHoverStrength: { value: SHEEN.hover[index] },
        uRadius: { value: 1 },
        uCenter: { value: new THREE.Vector2(0.5, 0.5) },
        uColor: { value: new THREE.Color(1.0, 0.78, 0.47) },
      },
      vertexShader: SHEEN_VERT,
      fragmentShader: SHEEN_FRAG,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.FrontSide,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
  }

  function build() {
    const blankMat = new THREE.ShaderMaterial({
      vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
      colorWrite: false, depthWrite: false, depthTest: false, transparent: true,
    });
    blank = blankMat;
    const noRay = () => {};

    KINDS.forEach((kind, index) => {
      let out;
      try { out = collectObject(kind); }
      catch (error) { note('collect-' + kind, error); return; }
      if (!out.tris) { note('empty-' + kind, 'no real geometry selected'); return; }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(out.pos), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(out.nor), 3));
      geo.computeBoundingBox();
      geo.computeBoundingSphere();

      const lineMat = makeLineMaterial();
      const line = new THREE.Mesh(geo, lineMat);
      line.name = 'dsh-hot-outline-' + kind;
      line.frustumCulled = false;
      line.renderOrder = 2;
      line.raycast = noRay;
      line.castShadow = false;
      line.receiveShadow = false;
      line.userData.surface = blankMat;
      group.add(line);

      const sheenMat = makeSheenMaterial(index, kind);
      const sheen = new THREE.Mesh(geo, sheenMat);
      sheen.name = 'dsh-hot-sheen-' + kind;
      sheen.frustumCulled = false;
      sheen.renderOrder = 3;
      sheen.raycast = noRay;
      sheen.castShadow = false;
      sheen.receiveShadow = false;
      sheen.userData.surface = blankMat;
      group.add(sheen);

      records.push({
        kind, index, line, sheen, lineMat, sheenMat,
        bbox: { min: out.min.slice(), max: out.max.slice() }, tris: out.tris,
      });
    });
  }

  function updateUniforms(now) {
    const api = window.__dshHotspots;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, canvas.width || 1), h = Math.max(1, canvas.height || 1);
    const dpr = w / Math.max(1, rect.width || w);
    const dt = lastNow ? Math.min(0.12, Math.max(0, (now - lastNow) / 1000)) : 0.016;
    lastNow = now;
    const time = now / 1000;
    const V = THREE.Vector3;
    if (!tmpV.v) tmpV.v = new V();
    const tv = tmpV.v;
    const blocked = !api || api.blocked || api.active === false;
    let anyOn = false;
    for (const rec of records) {
      const live = api && api.byKind && api.byKind[rec.kind];
      const on = !blocked && live && live.visible;
      rec.line.visible = !!on;
      rec.sheen.visible = !!on;
      if (!on) { hoverSmoothed[rec.kind] = 0; continue; }
      anyOn = true;
      const target = api.hovered === rec.kind ? 1 : 0;
      hoverSmoothed[rec.kind] += (target - hoverSmoothed[rec.kind]) * Math.min(1, dt / 0.12);
      rec.sheenMat.uniforms.uHover.value = hoverSmoothed[rec.kind];
      rec.sheenMat.uniforms.uTime.value = time;
      rec.lineMat.uniforms.uRes.value.set(w, h);
      rec.lineMat.uniforms.uPx.value = OUTLINE.width * dpr;

      // Sheen centre + radius from the real selected mesh extents, re-projected every frame so the
      // diagonal band follows the object as the camera turns / zooms.
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let k = 0; k < 8; k++) {
        tv.set(
          k & 1 ? rec.bbox.max[0] : rec.bbox.min[0],
          k & 2 ? rec.bbox.max[1] : rec.bbox.min[1],
          k & 4 ? rec.bbox.max[2] : rec.bbox.min[2]
        ).project(camera);
        if (tv.x < minX) minX = tv.x;
        if (tv.x > maxX) maxX = tv.x;
        if (tv.y < minY) minY = tv.y;
        if (tv.y > maxY) maxY = tv.y;
      }
      const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
      rec.sheenMat.uniforms.uCenter.value.set(cx, cy);
      rec.sheenMat.uniforms.uRadius.value = Math.max(0.08, Math.hypot((maxX - minX) / 2, (maxY - minY) / 2));
    }
    // The room only redraws on change. The sheen + hover wash need frames, so ask main.js for a redraw
    // (~30 fps) while at least one real-geometry overlay is visible.
    if (anyOn && now - lastRedraw > 32) {
      lastRedraw = now;
      try { bridge.redraw(); } catch (error) { note('redraw', error); }
    }
  }

  function frame(now) {
    if (disposed) return;
    try { updateUniforms(Number.isFinite(now) ? now : performance.now()); }
    catch (error) { note('frame', error); }
    if (!disposed) raf = requestAnimationFrame(frame);
  }

  function start(b) {
    if (started) return;
    started = true;
    bridge = b;
    THREE = b.THREE;
    if (!THREE || !THREE.BufferGeometry || !THREE.ShaderMaterial) throw new Error('bridge.THREE unavailable');
    canvas = b.canvas || document.getElementById('room');
    camera = b.stage && b.stage.camera;
    scene = b.stage && b.stage.scene;
    if (!canvas || !camera || !scene) throw new Error('stage/canvas missing');
    injectHideStyle();
    group = new THREE.Group();
    group.name = 'dsh-hotspot-geometry';
    scene.add(group);
    build();
    window.__dshHotspotGeometry = {
      version: '2.0.0',
      kinds: KINDS.slice(),
      items: records,
      get errors() { return errors.slice(); },
      get hovered() { return window.__dshHotspots && window.__dshHotspots.hovered; },
      get triangles() { return Object.fromEntries(records.map((r) => [r.kind, r.tris])); },
      get bbox() { return Object.fromEntries(records.map((r) => [r.kind, r.bbox])); },
      get group() { return group; },
    };
    raf = requestAnimationFrame(frame);
  }

  function boot() {
    const attempt = () => {
      if (disposed) return true;
      const b = window.__newCottage;
      if (!b || b.ready === false || !b.THREE || !b.stage || !b.canvas) return false;
      if (!window.__dshHotspots || !window.__dshHotspots.version) return false;
      try { start(b); return true; }
      catch (error) {
        note('boot', error);
        try { console.warn('[dsh-hotspot-geometry] 未能初始化：' + ((error && error.message) || error)); } catch { /* noop */ }
        return true;
      }
    };
    if (attempt()) return;
    let tries = 0;
    const timer = setInterval(() => {
      if (attempt() || ++tries > 600) clearInterval(timer);
    }, 100);
    window.addEventListener('new-cottage-ready', () => { try { attempt(); } catch { /* noop */ } });
  }

  try { boot(); } catch (error) { note('outer', error); }
  if (!window.__dshHotspotGeometry) {
    try { window.__dshHotspotGeometryErrors = errors; } catch { /* noop */ }
  }
})();
