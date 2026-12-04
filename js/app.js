/* ============================================================
   平行板电容器 · 数字孪生实验平台
   核心物理：C = ε₀εᵣS / d ，E = U/d ，Q = CU ，W = ½CU²
   ============================================================ */
(function () {
  'use strict';

  /* ---------------- 常量 ---------------- */
  const EPS0 = 8.8541878128e-12;   // 真空介电常数 F/m
  const D_MIN = 0.5, D_MAX = 20;   // 极板间距 mm
  const S_MIN = 1, S_MAX = 200;    // 极板面积 cm²
  const U_MIN = 1, U_MAX = 500;    // 电压 V
  const ER_MIN = 1, ER_MAX = 10;   // 相对介电常数

  /* ---------------- 状态 ---------------- */
  const state = {
    mode: 'voltage',   // voltage: 接电源 U 恒定 | charge: 断开电源 Q 恒定
    S: 100,            // cm²
    d: 5,              // mm
    U: 100,            // V
    epsr: 1,
    fixedQ: 0,         // 断路模式下锁定的电荷量 C
    tab: 'lab'
  };

  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  /* ================= 物理计算 ================= */
  function physics() {
    const S = state.S * 1e-4;          // m²
    const d = state.d * 1e-3;          // m
    const C = EPS0 * state.epsr * S / d;
    let U, Q;
    if (state.mode === 'voltage') {
      U = state.U;
      Q = C * U;
    } else {
      Q = state.fixedQ;
      U = Q / C;
    }
    const E = U / d;
    const W = 0.5 * C * U * U;
    const sigma = Q / S;
    const dCdd = -EPS0 * state.epsr * S / (d * d);   // F/m
    return { C, U, Q, E, W, sigma, dCdd, S, d };
  }

  /* ================= 数值格式化 ================= */
  function fmtSI(v, unit) {
    if (!isFinite(v)) return '—';
    const a = Math.abs(v);
    let div = 1, pre = '';
    if (a >= 1e6) { div = 1e6; pre = 'M'; }
    else if (a >= 1e3) { div = 1e3; pre = 'k'; }
    else if (a >= 1) { div = 1; pre = ''; }
    else if (a >= 1e-3) { div = 1e-3; pre = 'm'; }
    else if (a >= 1e-6) { div = 1e-6; pre = 'µ'; }
    else if (a >= 1e-9) { div = 1e-9; pre = 'n'; }
    else { div = 1e-12; pre = 'p'; }

    const x = v / div;
    const ax = Math.abs(x);
    let dg = 2;
    if (ax >= 100) dg = 0;
    else if (ax >= 10) dg = 1;
    const sign = v < 0 ? '-' : '';
    return sign + ax.toFixed(dg) + ' ' + pre + unit;
  }

  function capDisplay(C) {
    if (C >= 1e-9) return { v: (C / 1e-9).toFixed(3), u: 'nF' };
    if (C >= 1e-12) return { v: (C / 1e-12).toFixed(2), u: 'pF' };
    return { v: (C / 1e-15).toFixed(2), u: 'fF' };
  }

  function sci(x, digits) {
    digits = digits || 3;
    if (x === 0) return '0';
    const e = Math.floor(Math.log10(Math.abs(x)));
    const m = x / Math.pow(10, e);
    return m.toFixed(digits - 1) + '×10<sup>' + e + '</sup>';
  }

  /* ================= 通用 UI 工具 ================= */
  function setRangeFill(el) {
    const p = ((+el.value - +el.min) / (+el.max - +el.min)) * 100;
    el.style.setProperty('--p', p + '%');
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function fitCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return null;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx: ctx, W: rect.width, H: rect.height };
  }

  /* ============================================================
     一、Three.js 三维孪生场景
     ============================================================ */
  let renderer, scene, camera, raycaster, threeReady = false;
  let topGroup, bottomGroup, dielectricGroup;
  let fieldArrows = [], fieldMat, fieldHeadMat, fieldBaseOpacity = 0.5, fieldBaseHead = 0.8;
  let topDots, bottomDots, dotMatTop, dotMatBottom;
  let dimLine, dimPositions, dLabel, plusLabel, minusLabel;
  let camTheta = 0.88, camPhi = 1.02, camDist = 5.0;
  const camTarget = { x: 0, y: 0, z: 0 };

  let drag = { active: false, type: '', lastX: 0, lastY: 0 };
  let currentL = 1.2, currentGap = 1.0;
  let lastDLabelText = '';

  function initThree() {
    if (typeof THREE === 'undefined') {
      $('viewport').innerHTML =
        '<div style="position:absolute;inset:0;display:grid;place-items:center;color:#7b98b8;font-size:14px;text-align:center;line-height:2">' +
        '三维引擎加载失败<br><span style="font-size:12px">请确认 lib/three.min.js 文件存在</span></div>';
      return;
    }

    const container = $('viewport');
    const w = Math.max(container.clientWidth, 10);
    const h = Math.max(container.clientHeight, 10);

    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h);
    renderer.setClearColor(0x040d18, 1);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    container.appendChild(renderer.domElement);

    scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x040d18, 10, 20);

    camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 100);
    updateCamera();

    const raycasterNew = new THREE.Raycaster();
    raycaster = raycasterNew;

    /* ---------- 灯光 ---------- */
    scene.add(new THREE.AmbientLight(0x88b4ff, 0.75));
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.5);
    dirLight.position.set(5, 8, 6);
    scene.add(dirLight);
    const cyanLight = new THREE.PointLight(0x36d6ff, 18, 18);
    cyanLight.position.set(-4.5, 3.2, -3.5);
    scene.add(cyanLight);
    const pinkLight = new THREE.PointLight(0xff5f8d, 10, 15);
    pinkLight.position.set(4.5, -1.5, 3.5);
    scene.add(pinkLight);

    /* ---------- 地面网格 ---------- */
    const grid = new THREE.GridHelper(18, 36, 0x1a5570, 0x0a2234);
    grid.position.y = -2.6;
    grid.material.transparent = true;
    grid.material.opacity = 0.55;
    scene.add(grid);

    /* ---------- 极板 ---------- */
    topGroup = buildPlate(0xa8cfe6, 0x0b3a55, 0x53d8ff);
    bottomGroup = buildPlate(0xe9c2cf, 0x3d1220, 0xff7fa8);
    scene.add(topGroup, bottomGroup);

    /* ---------- 电场线 ---------- */
    fieldMat = new THREE.MeshBasicMaterial({ color: 0x45dcff, transparent: true, opacity: 0.5 });
    fieldHeadMat = new THREE.MeshBasicMaterial({ color: 0xa8f1ff, transparent: true, opacity: 0.8 });
    const shaftGeo = new THREE.CylinderGeometry(0.006, 0.006, 1, 6);
    const headGeo = new THREE.ConeGeometry(0.028, 0.085, 8);

    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 5; j++) {
        const g = new THREE.Group();
        const shaft = new THREE.Mesh(shaftGeo, fieldMat);
        const head = new THREE.Mesh(headGeo, fieldHeadMat);
        head.rotation.x = Math.PI;
        g.add(shaft, head);
        g.userData = { shaft: shaft, head: head, ci: i, cj: j };
        fieldArrows.push(g);
        scene.add(g);
      }
    }

    /* ---------- 电荷指示点 ---------- */
    const dotGeo = new THREE.SphereGeometry(0.017, 8, 6);
    dotMatTop = new THREE.MeshBasicMaterial({ color: 0xff6b9d, transparent: true, opacity: 0.9 });
    dotMatBottom = new THREE.MeshBasicMaterial({ color: 0x4f8cff, transparent: true, opacity: 0.9 });
    topDots = new THREE.Group();
    bottomDots = new THREE.Group();
    for (let i = 0; i < 36; i++) {
      topDots.add(new THREE.Mesh(dotGeo, dotMatTop));
      bottomDots.add(new THREE.Mesh(dotGeo, dotMatBottom));
    }
    scene.add(topDots, bottomDots);

    /* ---------- 电介质板 ---------- */
    dielectricGroup = new THREE.Group();
    const dielMat = new THREE.MeshStandardMaterial({
      color: 0x2dd4bf, transparent: true, opacity: 0.16,
      metalness: 0.1, roughness: 0.15,
      emissive: 0x0e7f72, emissiveIntensity: 0.6,
      side: THREE.DoubleSide, depthWrite: false
    });
    const dielMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), dielMat);
    dielectricGroup.add(dielMesh);
    const dielEdge = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
      new THREE.LineBasicMaterial({ color: 0x4ff0d8, transparent: true, opacity: 0.55 })
    );
    dielectricGroup.add(dielEdge);
    dielectricGroup.userData = { mat: dielMat, edge: dielEdge.material };
    scene.add(dielectricGroup);

    /* ---------- 标注 ---------- */
    dLabel = makeLabel('d = 5.0 mm', '#7fe9ff', 0.3);
    plusLabel = makeLabel('+Q', '#ff8fb3', 0.3);
    minusLabel = makeLabel('−Q', '#7fb0ff', 0.3);
    scene.add(dLabel, plusLabel, minusLabel);

    /* ---------- 间距标注线 ---------- */
    dimPositions = new Float32Array(18);
    const dimGeo = new THREE.BufferGeometry();
    dimGeo.setAttribute('position', new THREE.BufferAttribute(dimPositions, 3));
    dimLine = new THREE.LineSegments(dimGeo, new THREE.LineBasicMaterial({
      color: 0x63cdf0, transparent: true, opacity: 0.6
    }));
    scene.add(dimLine);

    /* ---------- 交互 ---------- */
    bindSceneEvents();

    /* ---------- 自适应 ---------- */
    const ro = new ResizeObserver(function () {
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      if (cw < 2 || ch < 2) return;
      renderer.setSize(cw, ch);
      camera.aspect = cw / ch;
      camera.updateProjectionMatrix();
    });
    ro.observe(container);

    threeReady = true;
    layoutScene();
  }

  function buildPlate(color, emissive, edgeColor) {
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({
        color: color, metalness: 0.88, roughness: 0.28,
        emissive: emissive, emissiveIntensity: 0.6
      })
    );
    g.add(mesh);

    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
      new THREE.LineBasicMaterial({ color: edgeColor, transparent: true, opacity: 0.95 })
    );
    g.add(edge);
    g.userData.mesh = mesh;
    return g;
  }

  function makeLabel(text, color, height) {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const tex = new THREE.CanvasTexture(canvas);
    tex.anisotropy = 4;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false });
    const sp = new THREE.Sprite(mat);
    sp.scale.set(height * 4, height, 1);
    sp.renderOrder = 10;
    sp.userData = { canvas: canvas, tex: tex, color: color, text: '' };
    setLabelText(sp, text);
    return sp;
  }

  function setLabelText(sp, text) {
    const u = sp.userData;
    if (u.text === text) return;
    u.text = text;
    const canvas = u.canvas;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const font = '600 52px "HarmonyOS Sans SC","Microsoft YaHei",sans-serif';
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const tw = Math.min(ctx.measureText(text).width, 460);
    const w = tw + 56;
    const h = 80;
    const x = (canvas.width - w) / 2;
    const y = (canvas.height - h) / 2;

    ctx.fillStyle = 'rgba(4,16,29,0.82)';
    roundRectPath(ctx, x, y, w, h, 20);
    ctx.fill();
    ctx.strokeStyle = u.color + '66';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.shadowColor = u.color;
    ctx.shadowBlur = 16;
    ctx.fillStyle = u.color;
    ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 2);
    ctx.shadowBlur = 0;

    u.tex.needsUpdate = true;
  }

  function updateCamera() {
    const sinp = Math.sin(camPhi);
    camera.position.set(
      camTarget.x + camDist * sinp * Math.sin(camTheta),
      camTarget.y + camDist * Math.cos(camPhi),
      camTarget.z + camDist * sinp * Math.cos(camTheta)
    );
    camera.lookAt(camTarget.x, camTarget.y, camTarget.z);
  }

  function bindSceneEvents() {
    const el = renderer.domElement;
    el.style.touchAction = 'none';

    function pickPlate(clientX, clientY) {
      const rect = el.getBoundingClientRect();
      const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera({ x: nx, y: ny }, camera);
      const hits = raycaster.intersectObjects([topGroup.userData.mesh, bottomGroup.userData.mesh], false);
      if (!hits.length) return '';
      return hits[0].object === topGroup.userData.mesh ? 'top' : 'bottom';
    }

    el.addEventListener('pointerdown', function (e) {
      el.setPointerCapture(e.pointerId);
      const which = pickPlate(e.clientX, e.clientY);
      drag.active = true;
      drag.type = which || 'orbit';
      drag.lastX = e.clientX;
      drag.lastY = e.clientY;
      el.style.cursor = which ? 'ns-resize' : 'grabbing';
    });

    el.addEventListener('pointermove', function (e) {
      if (!drag.active) {
        el.style.cursor = pickPlate(e.clientX, e.clientY) ? 'ns-resize' : 'grab';
        return;
      }

      const dx = e.clientX - drag.lastX;
      const dy = e.clientY - drag.lastY;
      drag.lastX = e.clientX;
      drag.lastY = e.clientY;

      if (drag.type === 'top') {
        state.d = clamp(+(state.d - dy * 0.045).toFixed(1), D_MIN, D_MAX);
        $('dInput').value = state.d;
        syncAll();
      } else if (drag.type === 'bottom') {
        state.d = clamp(+(state.d + dy * 0.045).toFixed(1), D_MIN, D_MAX);
        $('dInput').value = state.d;
        syncAll();
      } else {
        camTheta -= dx * 0.006;
        camPhi = clamp(camPhi - dy * 0.005, 0.3, 1.42);
        updateCamera();
      }
    });

    function endDrag(e) {
      drag.active = false;
      el.style.cursor = 'grab';
      try { el.releasePointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
    }
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);

    el.addEventListener('wheel', function (e) {
      e.preventDefault();
      camDist = clamp(camDist * (1 + e.deltaY * 0.0011), 3.1, 11);
      updateCamera();
    }, { passive: false });

    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    el.style.cursor = 'grab';
  }

  /* ---------- 三维场景布局随参数更新 ---------- */
  function layoutScene() {
    if (!threeReady) return;

    const L = 0.5 + 0.95 * Math.sqrt(state.S / S_MAX);                        // 极板边长
    const gap = 0.3 + 1.9 * ((state.d - D_MIN) / (D_MAX - D_MIN));            // 可视化间距
    currentL = L;
    currentGap = gap;

    const topY = gap / 2 + 0.03;
    const botY = -gap / 2 - 0.03;

    topGroup.scale.set(L, 0.06, L);
    topGroup.position.y = topY;
    bottomGroup.scale.set(L, 0.06, L);
    bottomGroup.position.y = botY;

    /* 电场线 */
    const span = L * 0.7;
    const step = span / 4;
    const shaftLen = Math.max(gap - 0.12, 0.05);
    fieldArrows.forEach(function (g) {
      const u = g.userData;
      const x = -span / 2 + u.ci * step;
      const z = -span / 2 + u.cj * step;
      g.position.set(x, 0, z);
      u.shaft.scale.y = shaftLen;
      u.shaft.position.y = 0.04;
      u.head.position.y = -gap / 2 + 0.1;
    });

    /* 电荷指示点 */
    const dSpan = L * 0.78;
    const dStep = dSpan / 5;
    for (let i = 0; i < 36; i++) {
      const r = Math.floor(i / 6);
      const c = i % 6;
      const x = -dSpan / 2 + c * dStep;
      const z = -dSpan / 2 + r * dStep;
      topDots.children[i].position.set(x, gap / 2 + 0.075, z);
      bottomDots.children[i].position.set(x, -gap / 2 + 0.015, z);
    }

    /* 介质板 */
    dielectricGroup.scale.set(L * 0.96, gap * 0.92, L * 0.96);
    dielectricGroup.position.y = 0;
    const visible = state.epsr > 1.02;
    dielectricGroup.visible = visible;
    if (visible) {
      const k = (state.epsr - ER_MIN) / (ER_MAX - ER_MIN);
      dielectricGroup.userData.mat.opacity = 0.07 + 0.3 * k;
      dielectricGroup.userData.edge.opacity = 0.25 + 0.45 * k;
    }

    /* 间距标注 */
    const dimX = L / 2 + 0.28;
    const p = dimPositions;
    p[0] = dimX; p[1] = -gap / 2; p[2] = 0;
    p[3] = dimX; p[4] = gap / 2; p[5] = 0;
    p[6] = dimX - 0.055; p[7] = gap / 2; p[8] = 0;
    p[9] = dimX + 0.055; p[10] = gap / 2; p[11] = 0;
    p[12] = dimX - 0.055; p[13] = -gap / 2; p[14] = 0;
    p[15] = dimX + 0.055; p[16] = -gap / 2; p[17] = 0;
    dimLine.geometry.attributes.position.needsUpdate = true;

    dLabel.position.set(dimX + 0.62, 0, 0);
    plusLabel.position.set(-L / 2 - 0.55, topY + 0.12, L * 0.28);
    minusLabel.position.set(-L / 2 - 0.55, botY - 0.12, L * 0.28);

    const newText = 'd = ' + state.d.toFixed(1) + ' mm';
    if (newText !== lastDLabelText) {
      setLabelText(dLabel, newText);
      lastDLabelText = newText;
    }
  }

  function updateScenePhysics(p) {
    if (!threeReady) return;

    /* 场强 → 电场线亮度 */
    const en = clamp((Math.log10(Math.max(p.E, 1)) - 1.5) / 4.5, 0, 1);
    fieldBaseOpacity = clamp(0.16 + 0.62 * en, 0.16, 0.9);
    fieldBaseHead = clamp(0.25 + 0.7 * en, 0.25, 1);

    /* 电荷量 → 电荷点亮度 */
    const qn = clamp((Math.log10(Math.max(p.Q, 1e-13)) + 10) / 4, 0.1, 1);
    dotMatTop.opacity = 0.2 + 0.75 * qn;
    dotMatBottom.opacity = 0.2 + 0.75 * qn;
  }

  /* ============================================================
     二、实验平台 UI 同步
     ============================================================ */
  let lastChartMetrics = null;

  function syncAll() {
    const p = physics();

    /* ---- 滑块与徽标 ---- */
    $('sVal').textContent = state.S + ' cm²';
    $('dVal').textContent = state.d.toFixed(1) + ' mm';
    $('uSliderVal').textContent = state.U.toFixed(0) + ' V';
    $('erVal').textContent = state.epsr.toFixed(1);

    ['sInput', 'dInput', 'uInput', 'erInput'].forEach(function (id) { setRangeFill($(id)); });

    $('vpChips').innerHTML =
      '<span>S = ' + state.S + ' cm²</span>' +
      '<span>d = ' + state.d.toFixed(1) + ' mm</span>' +
      '<span>U = ' + p.U.toFixed(1) + ' V</span>' +
      '<span>εᵣ = ' + state.epsr.toFixed(1) + '</span>' +
      '<span>C = ' + fmtSI(p.C, 'F') + '</span>';

    /* ---- 主读数 ---- */
    const cap = capDisplay(p.C);
    $('cVal').textContent = cap.v;
    $('cUnit').textContent = cap.u;

    $('qVal').textContent = fmtSI(p.Q, 'C');
    $('uVal').textContent = fmtSI(p.U, 'V');
    $('eVal').textContent = fmtSI(p.E, 'V/m');
    $('wVal').textContent = fmtSI(p.W, 'J');
    $('sigmaVal').textContent = fmtSI(p.sigma, 'C/m²');
    $('dcddVal').textContent = fmtSI(p.dCdd, 'F/m');

    $('capSub').textContent = 'εᵣ = ' + state.epsr.toFixed(1) + ' · ' +
      (state.mode === 'voltage' ? '恒压充电' : '电荷锁定') + ' · 理想模型';

    $('modeHint').innerHTML = state.mode === 'voltage'
      ? '接电源：<b>U 恒定</b>。d 增大 → C 减小 → Q 减小；场强 E = U/d 减小。'
      : '断开电源：<b>Q 恒定</b>。d 增大 → C 减小 → U = Q/C 升高；场强 E = σ/ε₀εᵣ 保持不变。';

    /* ---- 公式展开 ---- */
    $('formulaSub').innerHTML =
      '= 8.854×10⁻¹² × ' + state.epsr.toFixed(1) +
      ' × ' + sci(p.S, 3) + ' m² ÷ ' + sci(p.d, 3) + ' m' +
      '<br>≈ ' + fmtSI(p.C, 'F') + ' &nbsp;|&nbsp; Q ≈ ' + fmtSI(p.Q, 'C');

    /* ---- 三维 ---- */
    layoutScene();
    updateScenePhysics(p);

    /* ---- 曲线 ---- */
    drawChart(p);
  }

  /* ============================================================
     三、C–d 特性曲线
     ============================================================ */
  function drawChart(p) {
    const canvas = $('chart');
    const fit = fitCanvas(canvas);
    if (!fit) return;
    const ctx = fit.ctx;
    const W = fit.W, H = fit.H;
    ctx.clearRect(0, 0, W, H);

    const pad = { l: 42, r: 12, t: 14, b: 22 };
    const plotW = W - pad.l - pad.r;
    const plotH = H - pad.t - pad.b;

    const Cmax = EPS0 * state.epsr * (state.S * 1e-4) / (D_MIN * 1e-3);
    const useNf = Cmax >= 1e-9;
    const unit = useNf ? 'nF' : 'pF';
    const k = useNf ? 1e9 : 1e12;
    const yMax = Cmax * k * 1.08;

    const xOf = function (d) { return pad.l + ((d - D_MIN) / (D_MAX - D_MIN)) * plotW; };
    const yOf = function (c) { return pad.t + plotH - (c * k / yMax) * plotH; };

    /* 网格 */
    ctx.strokeStyle = 'rgba(90,160,230,0.1)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 5]);
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (plotH / 4) * i;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - pad.r, y); ctx.stroke();
    }
    for (let i = 0; i <= 4; i++) {
      const x = pad.l + (plotW / 4) * i;
      ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, H - pad.b); ctx.stroke();
    }
    ctx.setLineDash([]);

    /* 坐标轴 */
    ctx.strokeStyle = 'rgba(110,175,235,0.35)';
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t);
    ctx.lineTo(pad.l, H - pad.b);
    ctx.lineTo(W - pad.r, H - pad.b);
    ctx.stroke();

    /* 曲线填充 */
    const grad = ctx.createLinearGradient(0, pad.t, 0, H - pad.b);
    grad.addColorStop(0, 'rgba(61,220,255,0.28)');
    grad.addColorStop(1, 'rgba(61,220,255,0)');
    ctx.beginPath();
    for (let i = 0; i <= 100; i++) {
      const d = D_MIN + (D_MAX - D_MIN) * (i / 100);
      const c = EPS0 * state.epsr * (state.S * 1e-4) / (d * 1e-3);
      const x = xOf(d), y = yOf(c);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.lineTo(xOf(D_MAX), H - pad.b);
    ctx.lineTo(xOf(D_MIN), H - pad.b);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    /* 曲线 */
    const strokeGrad = ctx.createLinearGradient(pad.l, 0, W - pad.r, 0);
    strokeGrad.addColorStop(0, '#6ff0ff');
    strokeGrad.addColorStop(1, '#3d8cff');
    ctx.beginPath();
    for (let i = 0; i <= 140; i++) {
      const d = D_MIN + (D_MAX - D_MIN) * (i / 140);
      const c = EPS0 * state.epsr * (state.S * 1e-4) / (d * 1e-3);
      const x = xOf(d), y = yOf(c);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = strokeGrad;
    ctx.lineWidth = 2;
    ctx.shadowColor = 'rgba(61,220,255,0.55)';
    ctx.shadowBlur = 8;
    ctx.stroke();
    ctx.shadowBlur = 0;

    /* 当前工作点 */
    const cx = xOf(p.d), cy = yOf(p.C);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx, H - pad.b); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(pad.l, cy); ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.arc(cx, cy, 5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffd166';
    ctx.shadowColor = '#ffd166';
    ctx.shadowBlur = 12;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    /* 刻度文字 */
    ctx.fillStyle = '#7b98b8';
    ctx.font = '10px "HarmonyOS Sans SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    [0.5, 5, 10, 15, 20].forEach(function (d) {
      ctx.fillText(String(d), xOf(d), H - pad.b + 4);
    });
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const val = (yMax * (4 - i) / 4);
      const y = pad.t + (plotH / 4) * i;
      ctx.fillText(val.toFixed(yMax < 20 ? 1 : 0), pad.l - 6, y);
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#9dc0de';
    ctx.font = '10.5px "HarmonyOS Sans SC","Microsoft YaHei",sans-serif';
    ctx.fillText('C / ' + unit, pad.l - 34, 0);
    ctx.textAlign = 'right';
    ctx.fillText('d / mm', W - pad.r, H - pad.b + 6);

    lastChartMetrics = { pad: pad, W: W, H: H, xOf: xOf };
  }

  function bindChartDrag() {
    const canvas = $('chart');
    canvas.style.cursor = 'crosshair';
    let on = false;

    function apply(e) {
      if (!lastChartMetrics) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const t = clamp((x - lastChartMetrics.pad.l) / (lastChartMetrics.W - lastChartMetrics.pad.l - lastChartMetrics.pad.r), 0, 1);
      state.d = +(D_MIN + t * (D_MAX - D_MIN)).toFixed(1);
      $('dInput').value = state.d;
      syncAll();
    }

    canvas.addEventListener('pointerdown', function (e) {
      on = true;
      canvas.setPointerCapture(e.pointerId);
      apply(e);
    });
    canvas.addEventListener('pointermove', function (e) { if (on) apply(e); });
    canvas.addEventListener('pointerup', function (e) {
      on = false;
      try { canvas.releasePointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
    });
  }

  /* ============================================================
     四、控件绑定
     ============================================================ */
  function bindControls() {
    const labInputs = [
      ['sInput', 'S', 1, function (v) { state.S = v; }],
      ['dInput', 'd', 0.1, function (v) { state.d = v; }],
      ['uInput', 'U', 1, function (v) { state.U = v; }],
      ['erInput', 'epsr', 0.1, function (v) { state.epsr = v; }]
    ];

    labInputs.forEach(function (item) {
      $(item[0]).addEventListener('input', function (e) {
        item[3](parseFloat(e.target.value));
        syncAll();
      });
    });

    /* 模式切换 */
    $('modeSwitch').addEventListener('click', function (e) {
      const btn = e.target.closest('button[data-mode]');
      if (!btn) return;
      const m = btn.dataset.mode;
      if (m === state.mode) return;

      if (m === 'charge') {
        state.fixedQ = physics().Q;
      }
      state.mode = m;
      Array.prototype.forEach.call(this.children, function (b) {
        b.classList.toggle('active', b.dataset.mode === m);
      });
      $('uInput').disabled = (m === 'charge');
      syncAll();
    });

    /* 预设 */
    document.querySelectorAll('[data-preset]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const p = btn.dataset.preset;
        if (p === 'default') { state.S = 100; state.d = 5; state.U = 100; state.epsr = 1; }
        else if (p === 'precise') { state.S = 20; state.d = 2; state.U = 50; state.epsr = 1; }
        else if (p === 'dielectric') { state.S = 150; state.d = 3; state.U = 200; state.epsr = 6; }

        $('sInput').value = state.S;
        $('dInput').value = state.d;
        $('uInput').value = state.U;
        $('erInput').value = state.epsr;

        if (state.mode === 'charge') {
          state.fixedQ = EPS0 * state.epsr * (state.S * 1e-4) / (state.d * 1e-3) * state.U;
        }
        syncAll();
      });
    });

    bindChartDrag();

    /* 顶部标签页 */
    $('tabs').addEventListener('click', function (e) {
      const btn = e.target.closest('button[data-tab]');
      if (!btn) return;
      switchTab(btn.dataset.tab);
    });

    /* 传感器滑块 */
    $('deltaInput').addEventListener('input', function (e) {
      sensor.delta = parseFloat(e.target.value);
      sensorSync();
    });

    document.querySelectorAll('[data-delta]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        sensor.delta = parseFloat(btn.dataset.delta);
        $('deltaInput').value = sensor.delta;
        sensorSync();
      });
    });

    /* 传感器画布拖拽 */
    const sc = $('sensorCanvas');
    let dragging = false, lastY = 0;
    sc.addEventListener('pointerdown', function (e) {
      dragging = true;
      lastY = e.clientY;
      sc.setPointerCapture(e.pointerId);
    });
    sc.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      const dy = e.clientY - lastY;
      lastY = e.clientY;
      sensor.delta = clamp(Math.round(sensor.delta - dy * 1.5), 20, 500);
      $('deltaInput').value = sensor.delta;
      sensorSync();
    });
    function stop() { dragging = false; }
    sc.addEventListener('pointerup', stop);
    sc.addEventListener('pointercancel', stop);
  }

  function switchTab(name) {
    state.tab = name;
    Array.prototype.forEach.call($('tabs').children, function (b) {
      b.classList.toggle('active', b.dataset.tab === name);
    });
    $('tab-lab').classList.toggle('active', name === 'lab');
    $('tab-sensor').classList.toggle('active', name === 'sensor');

    if (name === 'lab') {
      syncAll();
      if (threeReady) {
        const c = $('viewport');
        renderer.setSize(c.clientWidth, c.clientHeight);
        camera.aspect = c.clientWidth / Math.max(c.clientHeight, 1);
        camera.updateProjectionMatrix();
      }
    } else {
      sensorSync();
    }
  }

  /* ============================================================
     五、微创手术电容式位移传感器
     ============================================================ */
  const sensor = {
    delta: 250,     // µm 当前极板间距
    delta0: 250,    // µm 基准间距
    A: 25e-6,       // m² 极板面积
    epsr: 1
  };

  function sensorPhysics() {
    const d = sensor.delta * 1e-6;
    const d0 = sensor.delta0 * 1e-6;
    const C = EPS0 * sensor.epsr * sensor.A / d;
    const C0 = EPS0 * sensor.epsr * sensor.A / d0;
    const rel = C / C0 - 1;
    const sens = -EPS0 * sensor.epsr * sensor.A / (d * d);   // F/m
    return { C: C, C0: C0, rel: rel, sens: sens, d: d };
  }

  function sensorSync() {
    const p = sensorPhysics();

    $('deltaVal').textContent = sensor.delta + ' µm';
    setRangeFill($('deltaInput'));

    $('scVal').textContent = (p.C * 1e12).toFixed(3);
    $('scDelta').textContent = (p.rel >= 0 ? '+' : '') + (p.rel * 100).toFixed(1) + '%';
    $('scSens').textContent = fmtSI(p.sens, 'F/m');
    $('scStep').textContent = fmtSI(Math.abs(p.sens) * 1e-6, 'F') + '/µm';

    const st = $('sensorStatus');
    st.className = 'sensor-status ' + (sensor.delta < 80 ? 'danger' : sensor.delta < 150 ? 'warn' : 'ok');
    st.textContent = sensor.delta < 80
      ? '接触风险 · 力反馈紧急回撤'
      : sensor.delta < 150
        ? '接近组织 · 减速并启用阻尼'
        : '安全距离 · 可继续精细操作';

    drawSensorChart(p);
  }

  function drawSensor(time) {
    const fit = fitCanvas($('sensorCanvas'));
    if (!fit) return;
    const ctx = fit.ctx;
    const W = fit.W, H = fit.H;

    ctx.clearRect(0, 0, W, H);

    /* 背景 */
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#061525');
    bg.addColorStop(1, '#040f1b');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = 'rgba(80,150,220,0.06)';
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 34) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let y = 0; y < H; y += 34) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }

    const S = Math.min(W / 900, H / 560);
    const ox = (W - 900 * S) / 2;
    const oy = (H - 560 * S) / 2;
    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(S, S);

    const surfaceY = 420;
    const cx = 460;
    const plateW = 260;
    const gapPx = 20 + 230 * (sensor.delta / 500);
    const topPlateY = surfaceY - gapPx - 12;
    const danger = sensor.delta < 80;

    /* ---------- 组织 ---------- */
    const tissueGrad = ctx.createLinearGradient(0, surfaceY, 0, 560);
    tissueGrad.addColorStop(0, '#a33d57');
    tissueGrad.addColorStop(0.45, '#6d2137');
    tissueGrad.addColorStop(1, '#2c0c17');
    ctx.beginPath();
    ctx.moveTo(0, surfaceY + 36);
    ctx.bezierCurveTo(130, surfaceY - 16, 250, surfaceY + 8, 390, surfaceY);
    ctx.bezierCurveTo(520, surfaceY - 8, 640, surfaceY + 6, 900, surfaceY - 6);
    ctx.lineTo(900, 560);
    ctx.lineTo(0, 560);
    ctx.closePath();
    ctx.fillStyle = tissueGrad;
    ctx.fill();

    /* 组织表面高光 */
    ctx.beginPath();
    ctx.moveTo(0, surfaceY + 36);
    ctx.bezierCurveTo(130, surfaceY - 16, 250, surfaceY + 8, 390, surfaceY);
    ctx.bezierCurveTo(520, surfaceY - 8, 640, surfaceY + 6, 900, surfaceY - 6);
    ctx.strokeStyle = 'rgba(255,150,175,0.5)';
    ctx.lineWidth = 2;
    ctx.stroke();

    /* 组织纹理 */
    ctx.strokeStyle = 'rgba(255,160,185,0.1)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 5; i++) {
      ctx.beginPath();
      ctx.ellipse(180 + i * 140, surfaceY + 60 + (i % 2) * 30, 90, 22, 0.2, 0, Math.PI * 2);
      ctx.stroke();
    }

    /* ---------- 底部固定极板 ---------- */
    ctx.fillStyle = '#b9d4e4';
    ctx.shadowColor = danger ? '#ff5470' : 'rgba(61,220,255,0.7)';
    ctx.shadowBlur = danger ? 26 : 14;
    roundRectPath(ctx, cx - plateW / 2, surfaceY - 12, plateW, 12, 4);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(255,127,168,0.9)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    /* ---------- 电场线 ---------- */
    ctx.strokeStyle = 'rgba(61,220,255,0.75)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([7, 7]);
    ctx.lineDashOffset = -(time || 0) * 0.04;
    const yTop = topPlateY + 12;
    const yBot = surfaceY - 12;
    for (let i = 0; i <= 8; i++) {
      const x = cx - plateW / 2 + 16 + i * ((plateW - 32) / 8);
      ctx.beginPath();
      ctx.moveTo(x, yTop);
      ctx.lineTo(x, yBot);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;

    /* 箭头 */
    ctx.fillStyle = 'rgba(120,235,255,0.9)';
    for (let i = 0; i <= 8; i++) {
      const x = cx - plateW / 2 + 16 + i * ((plateW - 32) / 8);
      ctx.beginPath();
      ctx.moveTo(x - 4, yBot - 9);
      ctx.lineTo(x + 4, yBot - 9);
      ctx.lineTo(x, yBot - 1);
      ctx.closePath();
      ctx.fill();
    }

    /* ---------- 上部传感极板 ---------- */
    const plateGrad = ctx.createLinearGradient(cx, topPlateY, cx, topPlateY + 12);
    plateGrad.addColorStop(0, '#e6f4ff');
    plateGrad.addColorStop(1, '#7fa4bd');
    ctx.fillStyle = plateGrad;
    ctx.shadowColor = danger ? '#ff5470' : 'rgba(61,220,255,0.8)';
    ctx.shadowBlur = danger ? 30 : 16;
    roundRectPath(ctx, cx - plateW / 2, topPlateY, plateW, 12, 4);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#53d8ff';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    /* ---------- 器械臂 ---------- */
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#1d2f42';
    ctx.lineWidth = 30;
    ctx.beginPath();
    ctx.moveTo(210, 30);
    ctx.lineTo(cx, topPlateY - 26);
    ctx.stroke();

    const armGrad = ctx.createLinearGradient(cx - 120, topPlateY, cx + 60, 60);
    armGrad.addColorStop(0, '#334a60');
    armGrad.addColorStop(0.5, '#a7c1d6');
    armGrad.addColorStop(1, '#5c7a91');
    ctx.strokeStyle = armGrad;
    ctx.lineWidth = 20;
    ctx.beginPath();
    ctx.moveTo(210, 30);
    ctx.lineTo(cx, topPlateY - 26);
    ctx.stroke();

    /* 臂高光 */
    ctx.strokeStyle = 'rgba(235,248,255,0.65)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(200, 22);
    ctx.lineTo(cx - 9, topPlateY - 34);
    ctx.stroke();

    /* 器械末端连接座 */
    const mountGrad = ctx.createLinearGradient(cx - 18, 0, cx + 18, 0);
    mountGrad.addColorStop(0, '#5c7288');
    mountGrad.addColorStop(0.5, '#cfe2f0');
    mountGrad.addColorStop(1, '#5c7288');
    ctx.fillStyle = mountGrad;
    roundRectPath(ctx, cx - 17, topPlateY - 28, 34, 20, 5);
    ctx.fill();
    ctx.strokeStyle = 'rgba(120,220,255,0.4)';
    ctx.lineWidth = 1;
    ctx.stroke();

    /* 关节 */
    const jointGrad = ctx.createRadialGradient(208, 28, 2, 208, 28, 22);
    jointGrad.addColorStop(0, '#dcecfa');
    jointGrad.addColorStop(1, '#274057');
    ctx.beginPath();
    ctx.arc(208, 28, 21, 0, Math.PI * 2);
    ctx.fillStyle = jointGrad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(120,220,255,0.5)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    /* 器械标识带 */
    ctx.fillStyle = '#e0455f';
    ctx.fillRect(cx - 46, topPlateY - 92, 14, 46);
    ctx.fillStyle = '#cfe9ff';
    ctx.font = '600 13px "HarmonyOS Sans SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('微创器械', cx - 22, topPlateY - 70);

    /* ---------- 间距标注 ---------- */
    const dimX = cx + plateW / 2 + 34;
    const midY = (topPlateY + 12 + surfaceY - 12) / 2;
    ctx.strokeStyle = 'rgba(120,220,255,0.7)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(dimX, topPlateY + 12);
    ctx.lineTo(dimX, surfaceY - 12);
    ctx.stroke();
    /* 双向箭头 */
    ctx.fillStyle = 'rgba(120,220,255,0.9)';
    [[topPlateY + 12, 1], [surfaceY - 12, -1]].forEach(function (pt) {
      ctx.beginPath();
      ctx.moveTo(dimX - 4, pt[0] + pt[1] * 8);
      ctx.lineTo(dimX + 4, pt[0] + pt[1] * 8);
      ctx.lineTo(dimX, pt[0]);
      ctx.closePath();
      ctx.fill();
    });

    const deltaText = 'δ = ' + sensor.delta + ' µm';
    ctx.font = '600 14px "HarmonyOS Sans SC","Microsoft YaHei",sans-serif';
    const tw = ctx.measureText(deltaText).width;
    ctx.fillStyle = 'rgba(4,16,29,0.85)';
    roundRectPath(ctx, dimX + 10, midY - 14, tw + 20, 28, 8);
    ctx.fill();
    ctx.strokeStyle = 'rgba(120,220,255,0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = danger ? '#ff8098' : '#9feaff';
    ctx.textAlign = 'left';
    ctx.fillText(deltaText, dimX + 20, midY + 1);

    /* ---------- 标签 ---------- */
    ctx.font = '600 13px "HarmonyOS Sans SC","Microsoft YaHei",sans-serif';
    ctx.fillStyle = 'rgba(170,220,255,0.85)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('电容传感极板 · A = 25 mm²', cx - plateW / 2 - 14, topPlateY + 4);

    ctx.fillStyle = 'rgba(255,170,195,0.85)';
    ctx.textAlign = 'center';
    ctx.fillText('固定极板（组织表面）', cx, surfaceY + 34);

    /* 监测点 */
    ctx.beginPath();
    ctx.arc(cx + 96, surfaceY + 14, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffd166';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,209,102,0.5)';
    ctx.beginPath();
    ctx.moveTo(cx + 96, surfaceY + 14);
    ctx.lineTo(cx + 158, surfaceY + 52);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,224,150,0.9)';
    ctx.textAlign = 'left';
    ctx.fillText('位移监测点', cx + 164, surfaceY + 56);

    /* ---------- 右上角读数 ---------- */
    const sp = sensorPhysics();
    ctx.fillStyle = 'rgba(5,18,32,0.9)';
    roundRectPath(ctx, 640, 20, 238, 100, 12);
    ctx.fill();
    ctx.strokeStyle = 'rgba(61,220,255,0.28)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#7b98b8';
    ctx.font = '11px "HarmonyOS Sans SC","Microsoft YaHei",sans-serif';
    ctx.fillText('实时传感电容', 660, 44);

    ctx.fillStyle = danger ? '#ff8098' : '#9feaff';
    ctx.font = '200 30px "HarmonyOS Sans SC","Microsoft YaHei",sans-serif';
    ctx.fillText((sp.C * 1e12).toFixed(3), 658, 76);
    ctx.font = '13px "HarmonyOS Sans SC","Microsoft YaHei",sans-serif';
    ctx.fillStyle = '#3ddcff';
    ctx.fillText('pF', 744, 76);

    ctx.font = '12px "HarmonyOS Sans SC","Microsoft YaHei",sans-serif';
    ctx.fillStyle = '#7b98b8';
    ctx.fillText('ΔC/C₀', 660, 100);
    ctx.fillStyle = sp.rel >= 0 ? '#ffd166' : '#7fe9ff';
    ctx.font = '600 14px "HarmonyOS Sans SC","Microsoft YaHei",sans-serif';
    ctx.fillText((sp.rel >= 0 ? '+' : '') + (sp.rel * 100).toFixed(1) + '%', 716, 100);

    /* ---------- 危险提示 ---------- */
    if (danger) {
      const a = 0.55 + 0.45 * Math.sin((time || 0) * 0.008);
      ctx.globalAlpha = a;
      ctx.fillStyle = '#ff5470';
      ctx.font = '600 16px "HarmonyOS Sans SC","Microsoft YaHei",sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('⚠ 组织接触风险 · 力反馈紧急回撤', 450, 140);
      ctx.globalAlpha = 1;
    }

    ctx.restore();
  }

  function drawSensorChart(p) {
    const fit = fitCanvas($('sensorChart'));
    if (!fit) return;
    const ctx = fit.ctx;
    const W = fit.W, H = fit.H;
    ctx.clearRect(0, 0, W, H);

    const pad = { l: 40, r: 12, t: 14, b: 22 };
    const plotW = W - pad.l - pad.r;
    const plotH = H - pad.t - pad.b;

    const D0 = 20, D1 = 500;
    const Cmax = EPS0 * sensor.epsr * sensor.A / (D0 * 1e-6);   // pF 上限
    const yMax = Cmax * 1e12 * 1.08;

    const xOf = function (d) { return pad.l + ((d - D0) / (D1 - D0)) * plotW; };
    const yOf = function (c) { return pad.t + plotH - (c * 1e12 / yMax) * plotH; };

    /* 危险 / 警告分区 */
    ctx.fillStyle = 'rgba(255,84,112,0.09)';
    ctx.fillRect(xOf(D0), pad.t, xOf(80) - xOf(D0), plotH);
    ctx.fillStyle = 'rgba(255,181,71,0.07)';
    ctx.fillRect(xOf(80), pad.t, xOf(150) - xOf(80), plotH);

    /* 网格 */
    ctx.strokeStyle = 'rgba(90,160,230,0.1)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 5]);
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (plotH / 4) * i;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - pad.r, y); ctx.stroke();
    }
    ctx.setLineDash([]);

    /* 坐标轴 */
    ctx.strokeStyle = 'rgba(110,175,235,0.35)';
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t);
    ctx.lineTo(pad.l, H - pad.b);
    ctx.lineTo(W - pad.r, H - pad.b);
    ctx.stroke();

    /* 曲线 */
    const grad = ctx.createLinearGradient(pad.l, 0, W - pad.r, 0);
    grad.addColorStop(0, '#ff6b9d');
    grad.addColorStop(0.35, '#6ff0ff');
    grad.addColorStop(1, '#3d8cff');
    ctx.beginPath();
    for (let i = 0; i <= 140; i++) {
      const d = D0 + (D1 - D0) * (i / 140);
      const c = EPS0 * sensor.epsr * sensor.A / (d * 1e-6);
      const x = xOf(d), y = yOf(c);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = grad;
    ctx.lineWidth = 2;
    ctx.shadowColor = 'rgba(61,220,255,0.4)';
    ctx.shadowBlur = 8;
    ctx.stroke();
    ctx.shadowBlur = 0;

    /* 当前点 */
    const cx = xOf(sensor.delta);
    const cy = clamp(yOf(p.C), pad.t, H - pad.b);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx, H - pad.b); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(pad.l, cy); ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.arc(cx, cy, 5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffd166';
    ctx.shadowColor = '#ffd166';
    ctx.shadowBlur = 12;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    /* 刻度 */
    ctx.fillStyle = '#7b98b8';
    ctx.font = '10px "HarmonyOS Sans SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    [20, 150, 300, 500].forEach(function (d) {
      ctx.fillText(String(d), xOf(d), H - pad.b + 4);
    });
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const val = yMax * (4 - i) / 4;
      const y = pad.t + (plotH / 4) * i;
      ctx.fillText(val.toFixed(1), pad.l - 6, y);
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#9dc0de';
    ctx.font = '10.5px "HarmonyOS Sans SC","Microsoft YaHei",sans-serif';
    ctx.fillText('C / pF', pad.l - 34, 0);
    ctx.textAlign = 'right';
    ctx.fillText('δ / µm', W - pad.r, H - pad.b + 6);
  }

  /* ============================================================
     六、动画主循环与启动
     ============================================================ */
  function animate(t) {
    requestAnimationFrame(animate);

    if (state.tab === 'lab') {
      if (!threeReady) return;
      const pulse = 0.82 + 0.18 * Math.sin(t * 0.0028);
      fieldMat.opacity = fieldBaseOpacity * pulse;
      fieldHeadMat.opacity = fieldBaseHead * pulse;
      renderer.render(scene, camera);
    } else {
      drawSensor(t);
    }
  }

  function boot() {
    bindControls();
    initThree();
    syncAll();
    sensorSync();
    requestAnimationFrame(animate);

    window.addEventListener('resize', function () {
      if (state.tab === 'lab') syncAll();
      else sensorSync();
    });
  }

  boot();

})();
