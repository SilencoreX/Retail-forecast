/*
 * Stockcast – 3D hero: five black bars for the last N days, five blue for the next N,
 * with soft studio light and shadows. Needs three.min.js.
 */
(function () {
  'use strict';
  const T = window.THREE;
  const canvas = document.getElementById('scene');
  const tip = document.getElementById('stageTip');
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let renderer;
  try {
    renderer = new T.WebGLRenderer({ canvas: canvas, antialias: true, alpha: true });
  } catch (e) { // no WebGL: the page works without the picture
    canvas.parentNode.hidden = true; // the card keeps its two totals
    window.Scene = { set: function () {}, replay: function () {}, snapshot: function () { return null; } };
    return;
  }
  renderer.outputEncoding = T.sRGBEncoding;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;

  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(24, 1, 0.1, 200);
  const group = new T.Group();
  scene.add(group);

  // studio reflections from a few bright panels, no image files
  const studio = new T.Scene();
  studio.background = new T.Color(0x8d8c88);
  [[0, 9, 0, 10, 0.2, 10], [-9, 3, 4, 0.2, 6, 5], [9, 4, -2, 0.2, 7, 3]].forEach(function (p) {
    const m = new T.Mesh(new T.BoxGeometry(p[3], p[4], p[5]), new T.MeshBasicMaterial({ color: new T.Color(3, 3, 3) }));
    m.position.set(p[0], p[1], p[2]);
    studio.add(m);
  });
  scene.environment = new T.PMREMGenerator(renderer).fromScene(studio, 0.04).texture;

  const sun = new T.DirectionalLight(0xffffff, 0.75);
  sun.position.set(-3, 16, 6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 6;
  Object.assign(sun.shadow.camera, { left: -10, right: 10, top: 10, bottom: -10 });
  scene.add(sun, new T.AmbientLight(0xffffff, 0.15));

  const floor = new T.Mesh(new T.PlaneGeometry(60, 60), new T.ShadowMaterial({ opacity: 0.12 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  group.add(floor);

  // rounded square, extruded upwards to height 1
  const R = 0.2, S = 0.5, B = 0.07;
  const shape = new T.Shape();
  shape.moveTo(-S + R, -S);
  shape.lineTo(S - R, -S); shape.quadraticCurveTo(S, -S, S, -S + R);
  shape.lineTo(S, S - R); shape.quadraticCurveTo(S, S, S - R, S);
  shape.lineTo(-S + R, S); shape.quadraticCurveTo(-S, S, -S, S - R);
  shape.lineTo(-S, -S + R); shape.quadraticCurveTo(-S, -S, -S + R, -S);
  function pillarGeometry(h) {
    const g = new T.ExtrudeGeometry(shape, { depth: h - B * 2, bevelThickness: B, bevelSize: B, bevelSegments: 5, curveSegments: 12 });
    g.rotateX(-Math.PI / 2);
    g.translate(0, B, 0);
    return g;
  }
  const black = new T.MeshStandardMaterial({ color: new T.Color(0x07080a).convertSRGBToLinear(), roughness: 0.24, metalness: 0.3, envMapIntensity: 0.45 });
  const blue = new T.MeshStandardMaterial({ color: new T.Color(0x2451e6).convertSRGBToLinear(), roughness: 0.28, metalness: 0.15, envMapIntensity: 0.7 });

  const bars = [];
  for (let i = 0; i < 10; i++) {
    const m = new T.Mesh(pillarGeometry(1), i < 5 ? black : blue);
    m.castShadow = m.receiveShadow = true;
    // a shallow arc, with a small gap between sold and forecast
    const x = (i - 4.5) * 1.34 + (i < 5 ? -0.3 : 0.3);
    m.position.set(x, 0, x * x * 0.035);
    m.scale.set(0.98, 0.001, 0.98);
    m.userData = { h: 1, delay: i * 0.08 };
    group.add(m);
    bars.push(m);
  }

  // trend line over the bar tops; it draws itself once the bars are up
  const trend = new T.Mesh(new T.BufferGeometry(), new T.MeshBasicMaterial({ color: new T.Color(0x2451e6).convertSRGBToLinear() }));
  const dot = new T.Mesh(new T.SphereGeometry(0.17, 24, 16), blue);
  let curve = null;
  group.add(trend, dot);

  let born = 0, raf = 0, visible = true, W = 0, H = 0, hover = null, drag = null, spin = 0, px = 0, pointer = null;
  const ray = new T.Raycaster();

  function chunks(values) { // five equal stretches
    return [0, 1, 2, 3, 4].map(function (i) {
      const a = Math.round(i * values.length / 5), b = Math.round((i + 1) * values.length / 5);
      let s = 0;
      for (let j = a; j < b; j++) s += values[j];
      return { from: a, to: b - 1, value: s };
    });
  }

  function set(d) {
    const n = d.forecast.length;
    const past = d.y.slice(Math.max(0, d.y.length - n));
    const pastStart = d.minDay + d.y.length - past.length;
    const all = chunks(past).map(function (c) { c.start = pastStart; return c; })
      .concat(chunks(d.forecast).map(function (c) { c.start = d.minDay + d.y.length; c.next = true; return c; }));
    const vals = all.map(function (c) { return c.value; });
    const max = Math.max.apply(null, vals) || 1;
    // illustration only: heights start near the smallest value so differences show; the tooltip has the real figure
    const base = Math.min.apply(null, vals) * 0.75;
    all.forEach(function (c, i) {
      const h = 0.8 + 3.4 * Math.max(0, (c.value - base) / (max - base || 1));
      const m = bars[i];
      const shown = m.scale.y * m.userData.h;
      m.geometry.dispose();
      m.geometry = pillarGeometry(h);
      m.userData.h = h;
      m.userData.label = d.date(c.start + c.from) + ' to ' + d.date(c.start + c.to) + (c.next ? ' (forecast)' : '');
      m.userData.value = d.value(c.value);
      m.scale.y = Math.max(0.001, shown / h);
    });
    curve = new T.CatmullRomCurve3(bars.map(function (m) { return new T.Vector3(m.position.x, m.userData.h + 0.55, m.position.z); }));
    trend.geometry.dispose();
    trend.geometry = new T.TubeGeometry(curve, 160, 0.045, 8);
    wake();
  }

  // back off far enough for the whole row on narrow stages
  function aim(aspect, room) {
    camera.aspect = aspect;
    const half = Math.tan(camera.fov * Math.PI / 360);
    const dist = Math.max(7.9 / (half * aspect), 3.5 / half) * (room || 1);
    camera.position.set(0, 2.1 + dist * 0.4, dist * 0.92);
    camera.lookAt(0, 1.8, 0);
    camera.updateProjectionMatrix();
  }

  function resize() {
    W = canvas.clientWidth; H = canvas.clientHeight;
    if (!W || !H) return;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(W, H, false);
    aim(W / H);
    wake();
  }

  // a still of the finished bars for the report
  function snapshot(w, h) {
    if (!curve) return null;
    renderer.setPixelRatio(1);
    renderer.setSize(w, h, false);
    aim(w / h, 1.2); // a little air around the bars
    group.rotation.y = -0.42;
    bars.forEach(function (m) { m.scale.y = 1; });
    trend.geometry.setDrawRange(0, Infinity);
    dot.visible = false;
    renderer.render(scene, camera);
    const url = canvas.toDataURL('image/png'); // must run in the same task as render
    dot.visible = true;
    resize();
    return url;
  }

  function frame(now) {
    raf = 0;
    if (!W || !H) return;
    if (!born) born = now;
    const t = (now - born) / 1000;
    const scroll = Math.min(1, window.scrollY / 700);
    const yaw = -0.42 + spin + (calm ? 0 : px * 0.22 + Math.sin(t * 0.4) * 0.05 + scroll * 0.5);
    group.rotation.y += (yaw - group.rotation.y) * (calm ? 1 : 0.08);
    let moving = false;
    bars.forEach(function (m) {
      const lift = hover === m ? 1.07 : 1;
      if (calm) m.scale.y = lift;
      else if (t > m.userData.delay) m.scale.y += (lift - m.scale.y) * 0.09;
      if (Math.abs(lift - m.scale.y) > 0.002) moving = true;
    });
    if (curve) {
      const drawn = calm ? 1 : Math.min(1, Math.max(0, (t - 1) / 1.4));
      trend.geometry.setDrawRange(0, Math.floor(drawn * 160) * 48); // 48 indices per tube segment
      dot.visible = drawn > 0;
      dot.position.copy(curve.getPointAt(drawn < 1 || calm ? drawn : (t * 0.16) % 1));
    }
    renderer.render(scene, camera);
    pick();
    if (visible && !document.hidden && (!calm || moving)) wake();
  }

  function pick() {
    let found = null;
    if (pointer && !drag) {
      ray.setFromCamera({ x: pointer[0] / W * 2 - 1, y: 1 - pointer[1] / H * 2 }, camera);
      const hit = ray.intersectObjects(bars)[0];
      found = hit ? hit.object : null;
    }
    if (found !== hover) { hover = found; wake(); }
    tip.hidden = !found;
    if (!found) return;
    tip.textContent = '';
    const b = document.createElement('b');
    b.textContent = found.userData.label;
    tip.append(b, found.userData.value);
    const half = tip.offsetWidth / 2;
    tip.style.left = Math.min(W - half, Math.max(half, pointer[0])) + 'px';
    tip.style.top = Math.max(60, pointer[1]) + 'px';
  }

  function wake() { if (!raf) raf = requestAnimationFrame(frame); }
  function move(e) {
    const r = canvas.getBoundingClientRect();
    pointer = [e.clientX - r.left, e.clientY - r.top];
    px = pointer[0] / W - 0.5;
    if (drag != null) { spin = Math.max(-1, Math.min(1.2, spin + (e.clientX - drag) * 0.006)); drag = e.clientX; }
    wake();
  }
  function leave() { pointer = null; drag = null; px = 0; wake(); }
  canvas.addEventListener('pointerdown', function (e) { drag = e.clientX; canvas.setPointerCapture(e.pointerId); move(e); });
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', function () { drag = null; wake(); });
  canvas.addEventListener('pointercancel', leave);
  canvas.addEventListener('pointerleave', leave);
  new IntersectionObserver(function (es) { visible = es[0].isIntersecting; if (visible) wake(); }).observe(canvas);
  new ResizeObserver(resize).observe(canvas);
  document.addEventListener('visibilitychange', wake);

  window.Scene = {
    set: set,
    snapshot: snapshot,
    replay: function () { born = 0; spin = 0; bars.forEach(function (m) { m.scale.y = 0.001; }); wake(); },
  };
})();
