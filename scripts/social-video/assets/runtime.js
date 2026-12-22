/* Runtime del video explainer (browser, dentro HyperFrames).
 *
 * Legge il PIANO (JSON nell'elemento #plan, prodotto da lib/compose.mjs: istanti
 * assoluti agganciati alle parole + numeri già calcolati dal dato) e costruisce UNA
 * timeline GSAP in pausa. Regole HyperFrames rispettate:
 *  - niente orologio, niente numeri casuali, niente rete, niente timer, niente cicli infiniti;
 *  - ogni stato visibile è funzione del tempo della timeline;
 *  - niente callback di aggiornamento: i contatori sono `set` discreti a 30 fps;
 *  - ogni fromTo ha immediateRender:false e stati iniziali in CSS.
 */
(function () {
  'use strict';
  var PLAN = JSON.parse(document.getElementById('plan').textContent);
  var TOTAL = PLAN.duration;
  var tl = gsap.timeline({ paused: true });
  var E = function (id) { return document.getElementById(id); };
  var qa = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var SPARK = '<svg width="40" height="40" viewBox="-20 -20 40 40"><path d="M0 -18 C2 -6 6 -2 18 0 C6 2 2 6 0 18 C-2 6 -6 2 -18 0 C-6 -2 -2 -6 0 -18 Z" fill="currentColor"/></svg>';
  var STEP = 1 / 30;
  var SNAP = 0.17;

  function fmt(v, dec) {
    var neg = v < 0, s = Math.abs(v).toFixed(dec || 0).split('.'), i = s[0];
    if (i.length > 3) i = i.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return (neg ? '\u2212' : '') + i + (s[1] ? ',' + s[1] : '');
  }
  function ft(target, from, to, at) {
    var t = {}; for (var k in to) t[k] = to[k]; t.immediateRender = false;
    return tl.fromTo(target, from, t, at);
  }
  function st(target, vars, at) { return tl.set(target, vars, at); }
  function reps(t0, t1, period) { return Math.max(0, Math.ceil((t1 - t0) / period) - 1); }
  // ripetizione yoyo finita (mai infinita)
  function yoyo(target, from, to, t0, t1, half, ease) {
    var n = Math.max(1, Math.ceil((t1 - t0) / half) - 1);
    var v = {}; for (var k in to) v[k] = to[k];
    v.duration = half; v.yoyo = true; v.repeat = n; v.ease = ease || 'sine.inOut'; v.immediateRender = false;
    return tl.fromTo(target, from, v, t0);
  }
  // ping che si espande, ripetuto
  function ping(el, t0, t1, period, from, to) {
    var v = { duration: period, repeat: reps(t0, t1, period), ease: 'power1.out', immediateRender: false };
    for (var k in to) v[k] = to[k];
    return tl.fromTo(el, from, v, t0);
  }
  // Testo che cambia nel tempo: UN <span> per valore, mostrato/nascosto con `display` sulla timeline.
  // Mai `textContent` in tween/set: GSAP legge le stringhe numeriche come numeri e «64.000» diventava «64».
  function textSteps(el, items) {
    el.textContent = '';
    var prev = null;
    items.forEach(function (it, k) {
      var sp = document.createElement('span');
      sp.textContent = it.s; sp.style.display = k === 0 ? 'inline' : 'none';
      el.appendChild(sp);
      if (k > 0) { st(prev, { display: 'none' }, it.t); st(sp, { display: 'inline' }, it.t); }
      prev = sp;
    });
  }
  function counter(el, t0, dur, from, to, dec, ease) {
    var n = Math.max(2, Math.ceil(dur / STEP)), items = [{ t: 0, s: fmt(from, dec) }];
    for (var k = 0; k <= n; k++) {
      var x = k / n, e = ease ? ease(x) : 1 - Math.pow(1 - x, 3);
      items.push({ t: t0 + (dur * k) / n, s: fmt(k === n ? to : from + (to - from) * e, dec) });
    }
    textSteps(el, items);
  }
  function mkSpark(parent, x, y, color, size) {
    var s = document.createElement('span');
    s.className = 'spk'; s.style.left = x + 'px'; s.style.top = y + 'px'; s.style.color = color || '#fbbf24';
    s.innerHTML = SPARK; if (size) { s.firstChild.setAttribute('width', size); s.firstChild.setAttribute('height', size); s.style.margin = (-size / 2) + 'px 0 0 ' + (-size / 2) + 'px'; }
    parent.appendChild(s); return s;
  }
  function popSpark(el, t, life) {
    life = life || 0.7;
    ft(el, { scale: 0, rotation: -40, opacity: 1 }, { scale: 1, rotation: 20, duration: 0.3, ease: 'back.out(2.6)' }, t);
    ft(el, { scale: 1, opacity: 1 }, { scale: 0, opacity: 0, rotation: 70, duration: life - 0.3, ease: 'power2.in' }, t + 0.3);
  }
  var ANG = [-90, -30, 30, 90, 150, 210, -60, 60];
  function burst(parent, cx, cy, t, n, colors) {
    n = n || 6;
    for (var k = 0; k < n; k++) {
      var a = (ANG[k % ANG.length] + (k > 7 ? 14 : 0)) * Math.PI / 180, d = 70 + (k % 3) * 22;
      var s = mkSpark(parent, cx, cy, (colors || ['#fbbf24', '#8f7dff', '#34d399'])[k % 3], 26);
      ft(s, { x: 0, y: 0, scale: 0.3, opacity: 1 }, { x: Math.cos(a) * d, y: Math.sin(a) * d, scale: 1, opacity: 0, rotation: 80, duration: 0.65, ease: 'power2.out' }, t);
    }
  }
  function centerIn(el, card) {
    var a = el.getBoundingClientRect(), b = card.getBoundingClientRect();
    return { x: a.left - b.left + a.width / 2, y: a.top - b.top + a.height / 2, w: a.width, h: a.height };
  }

  /* ───────────── fondale ───────────── */
  (function scenery() {
    var T = PLAN.tod, D = TOTAL;
    // camera: zoom lento + panning; parallasse a più livelli
    st('#cam', { svgOrigin: '540 1000' }, 0);
    ft('#cam', { scale: 1, x: 0 }, { scale: 1.075, x: -22, duration: D, ease: 'none' }, 0);
    st('#punch', { svgOrigin: '540 1000' }, 0);
    [['#L-far', 12], ['#L-mid', 24], ['#L-hill', 40], ['#L-lake', 14], ['#L-near', 74]].forEach(function (p) {
      ft(p[0], { x: p[1] }, { x: -p[1], duration: D, ease: 'none' }, 0);
    });
    // ore del giorno: si parte dall'alba, dal giorno o dal tramonto (dal seme), poi si arriva sempre alla notte
    var START = T.start || 'dawn', EN = PLAN.env;
    if (START === 'dawn') {
      st('#tintDawn', { opacity: 0.2 }, 0);
      ft('#skyDawn', { opacity: 1 }, { opacity: 0, duration: 1.6, ease: 'sine.inOut' }, Math.max(0.2, T.dawnToDay - 0.8));
      ft('#tintDawn', { opacity: 0.2 }, { opacity: 0, duration: 1.6, ease: 'sine.inOut' }, Math.max(0.2, T.dawnToDay - 0.8));
    } else { st('#skyDawn', { opacity: 0 }, 0); st('#tintDawn', { opacity: 0 }, 0); }
    if (START === 'dusk') {
      st('#skyDusk', { opacity: 1 }, 0); st('#tintDusk', { opacity: 0.2 }, 0);
    } else {
      ft('#skyDusk', { opacity: 0 }, { opacity: 1, duration: 1.8, ease: 'sine.inOut' }, T.dayToDusk - 0.9);
      ft('#tintDusk', { opacity: 0 }, { opacity: 0.2, duration: 1.8, ease: 'sine.inOut' }, T.dayToDusk - 0.9);
    }
    ft('#skyNight', { opacity: 0 }, { opacity: 1, duration: 1.6, ease: 'sine.inOut' }, T.duskToNight - 0.8);
    ft('#tintDusk', { opacity: 0.2 }, { opacity: 0, duration: 1.6, ease: 'sine.inOut' }, T.duskToNight - 0.8);
    ft('#tintNight', { opacity: 0 }, { opacity: 0.42, duration: 1.6, ease: 'sine.inOut' }, T.duskToNight - 0.8);
    ft('#wxSky', { opacity: EN.wxOpacity }, { opacity: EN.wxOpacity * 0.25, duration: 1.6, ease: 'sine.inOut' }, T.duskToNight - 0.8);
    // sole: sorge, sale, tramonta; luna e stelle di notte
    if (START === 'dawn') {
      st('#sun', { x: 170, y: 290 }, 0);
      ft('#sun', { x: 170, y: 290 }, { x: 320, y: 120, duration: Math.max(1, T.dawnToDay + 1), ease: 'sine.out' }, 0);
      ft('#sun', { x: 320, y: 120 }, { x: 810, y: 300, duration: Math.max(1, T.dayToDusk - T.dawnToDay), ease: 'sine.inOut' }, T.dawnToDay);
    } else if (START === 'day') {
      st('#sun', { x: 300, y: 130 }, 0);
      ft('#sun', { x: 300, y: 130 }, { x: 810, y: 300, duration: Math.max(1, T.dayToDusk), ease: 'sine.inOut' }, 0);
    } else st('#sun', { x: 800, y: 330 }, 0);
    ft('#sun', { x: START === 'dusk' ? 800 : 810, y: START === 'dusk' ? 330 : 300, opacity: 1 }, { x: 880, y: 520, opacity: 0, duration: 1.6, ease: 'sine.in' }, T.duskToNight - 0.8);
    st('#moon', { x: 830, y: 200 }, 0);
    ft('#moon', { opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1, duration: 1.4, ease: 'sine.out' }, T.duskToNight - 0.2);
    ft('#stars', { opacity: 0 }, { opacity: 1, duration: 1.4, ease: 'sine.inOut' }, T.duskToNight - 0.4);
    qa('.star').forEach(function (s, i) {
      var p = parseFloat(s.getAttribute('data-p')) || 0;
      yoyo(s, { opacity: 0.25 }, { opacity: 1 }, p, D, 0.9 + (i % 4) * 0.25);
    });
    // luci che si accendono al tramonto
    var LT = START === 'dusk' ? 0.05 : T.dayToDusk + 0.4;
    ft('.winlit', { opacity: 0 }, { opacity: 1, duration: 1.4, stagger: 0.06, ease: 'sine.inOut' }, LT);
    ft('.lamp-glow', { opacity: 0 }, { opacity: 0.7, duration: 1.2, ease: 'sine.inOut' }, LT + 0.2);
    ft('.beam', { opacity: 0 }, { opacity: 0.5, duration: 1.2, ease: 'sine.inOut' }, LT + 0.2);
    ft('.twin', { fill: '#27425f' }, { fill: '#ffd45e', duration: 1.2, ease: 'sine.inOut' }, LT + 0.2);
    // nuvole alla deriva, uccelli, luccichio dell'acqua
    qa('.cloud').forEach(function (c, i) {
      var dir = i % 2 ? -1 : 1;
      ft(c, { x: 0 }, { x: 150 * dir, duration: D, ease: 'none' }, 0);
    });
    ft('#clouds', { opacity: 0.92 }, { opacity: 0.22, duration: 1.6, ease: 'sine.inOut' }, T.duskToNight - 0.8);
    qa('.bird').forEach(function (b, i) {
      var wing = b.querySelector('.wing'), sp = 90 + i * 34, dir = i % 2 ? -1 : 1;
      ft(b, { x: 0 }, { x: dir * sp * D * 0.09, duration: D, ease: 'none' }, 0);
      yoyo(wing, { scaleY: 1, transformOrigin: '0px 0px' }, { scaleY: 0.25 }, 0, D, 0.16 + (i % 3) * 0.03, 'sine.inOut');
    });
    ft('#birds', { opacity: 1 }, { opacity: 0, duration: 1.0 }, T.duskToNight - 0.6);
    qa('.shim').forEach(function (s) {
      var p = parseFloat(s.getAttribute('data-p')) || 0, d = parseFloat(s.getAttribute('data-d')) || 1.8;
      yoyo(s, { opacity: 0 }, { opacity: 0.9 }, p, D, d / 2);
    });
    // barca sul Ceresio
    st('#boat', { x: -100, y: 1346 }, 0);
    ft('#boat', { x: -100 }, { x: 1180, duration: D, ease: 'none' }, 0);
    yoyo('#boat', { y: 1346, rotation: -1.5, svgOrigin: '0 1360' }, { y: 1354, rotation: 2.2 }, 0, D, 0.7);
    // treno viola sulla diga di Melide: due passaggi a tempo
    st('#trainBg', { x: -900, y: 1418 }, 0);
    PLAN.train.forEach(function (t) {
      ft('#trainBg', { x: -900 }, { x: 1400, duration: 5.2, ease: 'none' }, t);
      st('#trainBg', { x: -900 }, t + 5.25);
    });
    // meteo
    if (E('fog')) ['fog1', 'fog2', 'fog3'].forEach(function (f) { ft('#' + f, { x: -50 }, { x: 50, duration: D, ease: 'none' }, 0); });
    if (E('rain')) ft('#rain', { y: 0 }, { y: 150, duration: 0.36, repeat: Math.ceil(D / 0.36), ease: 'none' }, 0);
    if (E('snowfall')) {
      ft('#snowfall', { y: 0 }, { y: 210, duration: 2.6, repeat: Math.ceil(D / 2.6), ease: 'none' }, 0);
      yoyo('#snowSway', { x: -18 }, { x: 18 }, 0, D, 1.5);
    }
    // persone che vanno al lavoro (lungolago e stazione)
    qa('.ppl').forEach(function (p, i) {
      var dir = parseFloat(p.getAttribute('data-dir')), v = parseFloat(p.getAttribute('data-v')), f = parseFloat(p.getAttribute('data-f')), y = parseFloat(p.getAttribute('data-y'));
      var A = -140, Z = 1220, span = Z - A, x0 = dir > 0 ? A + f * span : Z - f * span, end = dir > 0 ? Z : A, start = dir > 0 ? A : Z;
      st(p, { x: x0, y: y, scaleX: dir }, 0);
      var d1 = Math.abs(end - x0) / v;
      ft(p, { x: x0 }, { x: end, duration: d1, ease: 'none' }, 0);
      var cross = span / v;
      if (d1 < D) ft(p, { x: start }, { x: end, duration: cross, repeat: Math.ceil((D - d1) / cross), ease: 'none' }, d1);
      var l0 = p.querySelector('.lg0'), l1 = p.querySelector('.lg1');
      st(l0, { transformOrigin: '50% 0%' }, 0); st(l1, { transformOrigin: '50% 0%' }, 0);
      yoyo(l0, { rotation: -26 }, { rotation: 26 }, 0, D, 0.26 + (i % 3) * 0.02);
      yoyo(l1, { rotation: 26 }, { rotation: -26 }, 0, D, 0.26 + (i % 3) * 0.02);
    });
    if (EN.fg === 'road') {
      // dogana: coda di auto e sbarra che si alza
      var Q = PLAN.queue, SLOT = 190, FRONT = 408, CY = 1748;
      qa('.car').forEach(function (c, j) { st(c, { x: FRONT - j * SLOT, y: CY }, 0); });
      st('#barrier', { svgOrigin: '706 1766', rotation: 0 }, 0);
      for (var k = 0; k < Q.cycles; k++) {
        var t0 = Q.t0 + k * Q.period;
        ft('#barrier', { rotation: 0 }, { rotation: 78, duration: 0.45, ease: 'back.out(1.6)' }, t0);
        ft('#barrier', { rotation: 78 }, { rotation: 0, duration: 0.5, ease: 'power2.inOut' }, t0 + 2.3);
        var out = E('car' + k);
        if (out) ft(out, { x: FRONT - 0 * SLOT }, { x: 1320, duration: 1.5, ease: 'power2.in' }, t0 + 0.6);
        for (var j = k + 1; j < Math.min(qa('.car').length, k + 6); j++) {
          var car = E('car' + j);
          if (car) ft(car, { x: FRONT - (j - k) * SLOT }, { x: FRONT - (j - k - 1) * SLOT, duration: 1.6, ease: 'power2.inOut' }, t0 + 0.9);
        }
      }
    } else if (EN.fg === 'work') {
      // gru: il braccio gira (in 2D si accorcia e si allunga) e il carico dondola
      st('#craneJib', { transformOrigin: '700px 1236px' }, 0);
      yoyo('#craneJib', { scaleX: 0.78 }, { scaleX: 1 }, 0, D, 2.4, 'sine.inOut');
      st('#craneLoad', { transformOrigin: '811px 1242px' }, 0);
      yoyo('#craneLoad', { rotation: -7 }, { rotation: 7 }, 0, D, 0.9, 'sine.inOut');
    } else if (EN.fg === 'station') {
      // il treno arriva, si ferma, riparte; la lancetta lunga dell'orologio gira
      var P0 = -980, PARK = 90, per = 15.5;
      st('#stTrain', { x: P0, y: 1690 }, 0);
      for (var c = 0, tt = -0.4; tt < D; c++, tt += per) {
        var ta = Math.max(0, tt);
        ft('#stTrain', { x: c ? P0 : -420 }, { x: PARK, duration: c ? 2.8 : 1.6, ease: 'power3.out' }, ta);
        ft('#stTrain', { x: PARK }, { x: 1500, duration: 2.6, ease: 'power2.in' }, tt + 9.4);
        st('#stTrain', { x: P0 }, tt + 12.1);
      }
      var turns = Math.max(1, Math.round(D / 6));
      st('#stClockH', { transformOrigin: '0px 0px' }, 0); st('#stClockM', { transformOrigin: '0px 0px' }, 0);
      ft('#stClockM', { rotation: 0 }, { rotation: 360 * turns, duration: D, ease: 'none' }, 0);
      ft('#stClockH', { rotation: 0 }, { rotation: 30 * turns, duration: D, ease: 'none' }, 0);
    }
  })();

  /* ───────────── card: ingressi, uscite, tendina del treno ───────────── */
  var cards = PLAN.scenes.map(function (s) { return E('c' + s.i); });
  var czone = '#czone';
  st(czone, { transformOrigin: '450px 690px' }, 0);
  function showCard(c, at) { st(c, { autoAlpha: 1 }, at); }
  function hideCard(c, at) { st(c, { autoAlpha: 0, x: 0, y: 0, rotation: 0, rotationY: 0, scale: 1 }, at); }
  // il primo: già in pagina al frame 0 (la card è la miniatura)
  ft(cards[0], { scale: 1 }, { scale: 1.018, duration: SNAP, yoyo: true, repeat: 1, ease: 'power2.out' }, 0);
  var ghostFlip = 1;
  PLAN.scenes.forEach(function (sc, i) {
    if (i === 0) return;
    var T = sc.tr, o = cards[i - 1], n = cards[i], c = T.c, v = T.variant;
    var gh = function () {
      ghostFlip = -ghostFlip;
      ft('#gh1', { y: -10, rotation: -2 * ghostFlip }, { y: -22, rotation: -3 * ghostFlip, duration: 0.55, ease: 'back.out(2.4)' }, c - 0.1);
      ft('#gh2', { y: -20, rotation: 3 * ghostFlip }, { y: -36, rotation: 4 * ghostFlip, duration: 0.6, ease: 'back.out(2.4)' }, c - 0.05);
    };
    if (v === 'slide') {
      ft(o, { x: 0, rotation: 0 }, { x: -950, rotation: -9, duration: 0.42, ease: 'power3.in' }, c - 0.3);
      hideCard(o, c + 0.14);
      showCard(n, c - 0.2);
      ft(n, { x: 950, rotation: 7 }, { x: 0, rotation: 0, duration: 0.62, ease: 'back.out(1.15)' }, c - 0.16);
      gh();
    } else if (v === 'flip') {
      ft(o, { rotationY: 0, transformPerspective: 1500 }, { rotationY: -92, duration: 0.3, ease: 'power2.in' }, c - 0.3);
      hideCard(o, c);
      showCard(n, c);
      ft(n, { rotationY: 92, transformPerspective: 1500 }, { rotationY: 0, duration: 0.46, ease: 'back.out(1.3)' }, c);
      gh();
    } else if (v === 'stack') {
      ft(o, { y: 0, scale: 1, rotation: 0, opacity: 1 }, { y: -70, scale: 0.9, rotation: -3, opacity: 0, duration: 0.46, ease: 'power2.in' }, c - 0.3);
      hideCard(o, c + 0.18);
      showCard(n, c - 0.15);
      ft(n, { y: 860, rotation: 5 }, { y: 0, rotation: 0, duration: 0.66, ease: 'back.out(1.05)' }, c - 0.15);
      ft('#gh1', { y: -10, rotation: -2 }, { y: -30, rotation: 2.4, duration: 0.5, ease: 'back.out(2.6)' }, c - 0.1);
      ft('#gh2', { y: -20, rotation: 3 }, { y: -50, rotation: -3, duration: 0.55, ease: 'back.out(2.6)' }, c - 0.06);
    } else if (v === 'drop') {
      ft(o, { y: 0, rotation: 0 }, { y: 1150, rotation: 14, duration: 0.5, ease: 'power3.in' }, c - 0.34);
      hideCard(o, c + 0.2);
      showCard(n, c - 0.2);
      ft(n, { y: -1050, rotation: -6 }, { y: 0, rotation: 0, duration: 0.85, ease: 'bounce.out' }, c - 0.2);
      gh();
    } else if (v === 'zoom') {
      ft(o, { scale: 1, opacity: 1 }, { scale: 1.32, opacity: 0, duration: 0.34, ease: 'power2.in' }, c - 0.28);
      hideCard(o, c + 0.1);
      showCard(n, c - 0.05);
      ft(n, { scale: 0.62, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.55, ease: 'back.out(1.8)' }, c - 0.05);
      gh();
    } else if (v === 'train') {
      var w0 = T.wipeStart, wd = PLAN.wipeDur;
      ft('#wipe', { x: 0 }, { x: 4680, duration: wd, ease: 'none' }, w0);
      st('#wipe', { x: 0 }, w0 + wd + 0.05);
      hideCard(o, c); showCard(n, c);
      // la corsa fa tremare il mondo
      yoyo('#punch', { x: -6 }, { x: 6 }, w0 + 0.1, w0 + wd - 0.1, 0.045, 'none');
      st('#punch', { x: 0 }, w0 + wd);
      ft(n, { scale: 0.96 }, { scale: 1, duration: 0.35, ease: 'back.out(2)' }, c + 0.05);
      gh();
    } else if (v === 'night') {
      ft(o, { y: 0, rotation: 0 }, { y: -1150, rotation: -10, duration: 0.55, ease: 'power3.in' }, c - 0.45);
      hideCard(o, c + 0.2);
    }
  });
  // l'ultima card → outro
  if (PLAN.outroTr) {
    var last = cards[cards.length - 1], oc = PLAN.outroTr.c;
    ft(last, { y: 0, rotation: 0 }, { y: -1150, rotation: -10, duration: 0.55, ease: 'power3.in' }, oc - 0.45);
    hideCard(last, oc + 0.2);
    ft('#pill', { opacity: 1 }, { opacity: 0, duration: 0.3 }, oc - 0.3);
    ft('#gh1', { opacity: 1 }, { opacity: 0, duration: 0.3 }, oc - 0.3);
    ft('#gh2', { opacity: 1 }, { opacity: 0, duration: 0.3 }, oc - 0.3);
  }
  // pillola del marchio: pop iniziale
  ft('#pill .in', { scale: 0.9 }, { scale: 1, duration: 0.4, ease: 'back.out(2.4)' }, 0);
  // barra di avanzamento di ogni scena
  PLAN.scenes.forEach(function (sc) {
    var b = document.querySelector('#c' + sc.i + ' .pbar i');
    if (b) ft(b, { scaleX: 0 }, { scaleX: 1, duration: Math.max(0.5, sc.end - sc.ready), ease: 'none' }, sc.ready);
  });

  (function rhythm() {
    var values = qa('.index-count span'), fill = E('scene-index').querySelector('.index-fill');
    var unit = 100 / PLAN.progress.length;
    PLAN.progress.slice(1).forEach(function (at, i) {
      st(values[i], { display: 'none' }, at);
      st(values[i + 1], { display: 'inline' }, at);
      ft(fill, { width: (i + 1) * unit + '%' }, { width: (i + 2) * unit + '%', duration: 0.13, ease: 'power3.out' }, at);
    });
    function snapLabel(el, at, until) {
      ft(el, { opacity: 0, x: -24, scale: 0.94 }, { opacity: 1, x: 0, scale: 1, duration: SNAP, ease: 'power3.out' }, at);
      ft(el, { opacity: 1 }, { opacity: 0, duration: SNAP, ease: 'power2.in' }, until - SNAP);
    }
    snapLabel(E('save-prompt'), PLAN.save.start, PLAN.save.end);
    PLAN.highlights.forEach(function (h) { snapLabel(E('feature-' + h.i), h.at, h.until); });
    var map = document.querySelector('.map-paper');
    if (map) ft(map, { opacity: 1 }, { opacity: 0, duration: SNAP }, PLAN.outro.start - SNAP);
  })();

  /* ───────────── contenuto di ogni tipo di scena ───────────── */
  var B = {};

  /* ───────────── oggetti animati del gancio ───────────── */
  var M = {};
  function setAll(sel, vars, at, root) { qa(sel, root).forEach(function (e) { st(e, vars, at); }); }
  M.clock = function (id, S, root, t0, end) {
    var clk = '#' + id + '-clk', mh = '#' + id + '-mh', hh = '#' + id + '-hh', arc = E(id + '-arc');
    st(clk, { transformOrigin: '0px 0px' }, 0);
    st(mh, { transformOrigin: '0px 0px' }, 0); st(hh, { transformOrigin: '0px 0px' }, 0);
    ft(clk, { scale: 0.2, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.55, ease: 'back.out(2.2)' }, S.inT);
    // lancette: corsa continua, la lunga fa giri interi
    var turns = Math.max(2, Math.round((end - t0) / 1.4));
    ft(mh, { rotation: 0 }, { rotation: 360 * turns, duration: end - t0 - 0.1, ease: 'none' }, t0 + 0.1);
    ft(hh, { rotation: 0 }, { rotation: 30 * turns, duration: end - t0 - 0.1, ease: 'none' }, t0 + 0.1);
    ft(arc, { strokeDashoffset: 100 }, { strokeDashoffset: 6, duration: Math.max(1.5, end - t0 - 0.7), ease: 'none' }, t0 + 0.3);
    ft(arc, { stroke: '#fbbf24' }, { stroke: '#ef4444', duration: Math.max(1, (end - t0) * 0.5), ease: 'sine.in' }, t0 + (end - t0) * 0.45);
    S.pops.forEach(function (t, i) { ft(clk, { scale: 1 }, { scale: 1.05, duration: 0.12, yoyo: true, repeat: 1, ease: 'power2.out' }, t); });
    S.rings.forEach(function (t, i) { ft('#' + id + '-p' + (i % 2), { scale: 0.9, opacity: 0.7, svgOrigin: '366 126' }, { scale: 1.9, opacity: 0, duration: 0.95, ease: 'power1.out' }, t); });
    qa('.m-spd', root).forEach(function (e, i) { var dir = i < 3 ? -1 : 1; yoyo(e, { opacity: 0, x: 0 }, { opacity: 0.55, x: dir * 36 }, S.inT + 0.3 + i * 0.12, end, 0.28); });
    S.bells.forEach(function (t, k) {
      [0, 1].forEach(function (b) { ft('#' + id + '-b' + b, { rotation: -22, svgOrigin: (b ? 518 : 214) + ' 12' }, { rotation: 22, duration: 0.085, yoyo: true, repeat: 9, ease: 'sine.inOut' }, t); });
    });
    [0, 1].forEach(function (b) { ft('#' + id + '-b' + b, { opacity: 0, y: -30 }, { opacity: 1, y: 0, duration: 0.4, ease: 'back.out(2)' }, S.inT + 0.3 + b * 0.1); });
  };
  M.queue = function (id, S, root, t0, end) {
    var SLOT = 158, X0 = 492, Y = 164;
    for (var k = 0; k < 8; k++) st('#' + id + '-car' + k, { x: -190, y: Y, scale: 1, transformOrigin: '0px 0px' }, 0);
    // all'inizio le auto arrivano una dopo l'altra e si accodano (freno acceso)
    S.arrive.forEach(function (t, j) {
      var c = '#' + id + '-car' + j, tx = X0 - j * SLOT;
      ft(c, { x: -190 }, { x: tx, duration: 0.9, ease: 'power3.out' }, t);
      ft(c, { y: Y }, { y: Y + 5, duration: 0.09, yoyo: true, repeat: 1, ease: 'power1.out' }, t + 0.82);
      ft('#' + id + '-car' + j + ' .m-brake', { opacity: 0 }, { opacity: 1, duration: 0.1 }, t + 0.7);
    });
    // poi, a ogni giro, la prima auto parte e le altre avanzano di un posto
    var carsLeft = 5, nextNew = 5;
    S.cycles.forEach(function (t, c) {
      var first = c % 8, lead = '#' + id + '-car' + first;
      ft(lead, { x: X0 }, { x: 900, duration: 0.85, ease: 'power2.in' }, t);
      st(lead + ' .m-brake', { opacity: 0 }, t);
      for (var j = 1; j < 5; j++) {
        var q = (c + j) % 8;
        ft('#' + id + '-car' + q, { x: X0 - j * SLOT }, { x: X0 - (j - 1) * SLOT, duration: 0.75, ease: 'power2.inOut' }, t + 0.25 + j * 0.05);
      }
      var nc = '#' + id + '-car' + ((c + 5) % 8);
      st(nc, { x: -190, y: Y }, t + 0.84);
      ft(nc, { x: -190 }, { x: X0 - 4 * SLOT, duration: 0.8, ease: 'power3.out' }, t + 0.9);
      ft(lead, { x: 900 }, { x: -190, duration: 0.01 }, t + 0.86);
    });
    S.light.forEach(function (t, i) {
      var red = i % 2 === 0;
      ft('#' + id + '-lr', { opacity: red ? 0.25 : 1 }, { opacity: red ? 1 : 0.25, duration: 0.1 }, t);
      ft('#' + id + '-lg', { opacity: red ? 1 : 0.25 }, { opacity: red ? 0.25 : 1, duration: 0.1 }, t);
    });
    ft('#' + id + '-light', { scale: 0.3, opacity: 0, svgOrigin: '676 150' }, { scale: 1, opacity: 1, duration: 0.5, ease: 'back.out(2)' }, t0 + 0.1);
  };
  M.money = function (id, S, root, t0, end) {
    var COLX = [200, 366, 532], BASE = 200, LV = 21;
    for (var k = 0; k < 15; k++) {
      var tx = COLX[k % 3], ty = BASE - Math.floor(k / 3) * LV, c = '#' + id + '-c' + k, t = S.drops[k];
      st(c, { x: tx, y: 20, opacity: 0, scale: 1.3 }, 0);
      if (t === undefined) continue;
      // le monete cadono DENTRO il palco (mai sul titolo): compaiono in alto e rimbalzano sulla pila
      ft(c, { y: 20, rotation: -30 }, { y: ty, rotation: 0, duration: 0.5, ease: 'bounce.out' }, t);
      ft(c, { opacity: 0 }, { opacity: 1, duration: 0.08 }, t);
    }
    for (var n = 0; n < 4; n++) {
      var nn = '#' + id + '-n' + n, tn = S.notes[n];
      st(nn, { x: 1000, y: 60, opacity: 0, scale: 1.1 }, 0);
      if (tn === undefined) continue;
      var ty2 = 92 + (n % 2) * 30, tx2 = 130 + (n % 3) * 190;
      ft(nn, { x: 900, y: ty2 - 50, rotation: 24 }, { x: tx2 + 100, y: ty2, rotation: -8 + n * 5, duration: 0.75, ease: 'power3.out' }, tn);
      ft(nn, { opacity: 0 }, { opacity: 1, duration: 0.1 }, tn);
      ft(nn, { x: tx2 + 100 }, { x: -240, duration: 0.8, ease: 'power2.in' }, tn + 1.05);
      ft(nn, { opacity: 1 }, { opacity: 0, duration: 0.2 }, tn + 1.65);
    }
    // sfarfallio delle monete già in pila
    for (var t2 = S.drops[Math.min(6, S.drops.length - 1)] + 1.2; t2 < end - 0.6; t2 += 0.9) {
      var j2 = Math.round(t2 * 5) % 15;
      ft('#' + id + '-c' + j2, { scale: 1.3 }, { scale: 1.55, duration: 0.14, yoyo: true, repeat: 1, ease: 'power2.out' }, t2);
    }
  };
  M.jobs = function (id, S, root, t0, end, card) {
    var CELL = 216;
    var lands = [[12, 13, 14], [24, 24, 24]];
    S.spins.forEach(function (sp, si) {
      for (var r = 0; r < 3; r++) {
        var from = si ? lands[0][r] : 0;
        ft('#' + id + '-s' + r, { y: -CELL * from }, { y: -CELL * lands[si][r], duration: sp.stops[r] - sp.start - r * 0.06, ease: 'power3.out' }, sp.start + r * 0.06);
      }
    });
    ft('#' + id + '-lev', { rotation: 0 }, { rotation: 32, duration: 0.18, yoyo: true, repeat: 1, ease: 'power2.out' }, S.spins[0].start);
    if (S.spins[1]) ft('#' + id + '-lev', { rotation: 0 }, { rotation: 32, duration: 0.18, yoyo: true, repeat: 1, ease: 'power2.out' }, S.spins[1].start);
    S.spins.forEach(function (sp) {
      sp.stops.forEach(function (t, r) { ft('#' + id + '-r' + r, { scale: 1 }, { scale: 1.06, duration: 0.1, yoyo: true, repeat: 1, ease: 'power2.out' }, t); });
    });
    var w = '#' + id + '-win', tw = S.win;
    ft(w, { opacity: 0, scale: 0.8 }, { opacity: 1, scale: 1, duration: 0.25, ease: 'back.out(2.4)' }, tw + 0.05);
    yoyo(w, { opacity: 1 }, { opacity: 0.35 }, tw + 0.4, end, 0.18);
    var cx = [124, 320, 516];
    cx.forEach(function (x, i) { burst(root, x + 8, 110, tw + 0.05 + i * 0.05, 6, ['#fbbf24', '#8f7dff', '#34d399']); });
    // dopo le scintille i rulli respirano fino alla fine del gancio (calcolo in motifs.mjs, waitPulse):
    // il solo lampeggio della cornice non basta a far vedere movimento. Numero PARI di mezze corse: tornano a scala 1.
    if (S.idle) {
      var ih = S.idle.halves + (S.idle.halves % 2), idur = S.idle.half * S.idle.halves / ih;
      for (var q = 0; q < 3; q++) ft('#' + id + '-r' + q, { scale: 1 }, { scale: 1.05, duration: idur, yoyo: true, repeat: ih - 1, ease: 'sine.inOut' }, S.idle.start);
    }
  };
  M.document = function (id, S, root, t0, end) {
    S.papers.forEach(function (tp, k) {
      var p = '#' + id + '-p' + k, ts = S.stamps[k], nxt = S.papers[k + 1];
      ft(p, { x: 520, y: 40, rotation: 14, opacity: 0 }, { x: 0, y: 0, rotation: (k % 2 ? 2.2 : -2.2), opacity: 1, duration: 0.55, ease: 'back.out(1.5)' }, tp);
      qa('.l', E(id + '-p' + k)).forEach(function (l, i) { ft(l, { scaleX: 0 }, { scaleX: 1, duration: 0.28, ease: 'power2.out' }, tp + 0.4 + i * 0.22); });
      ft(E(id + '-p' + k).querySelector('.mk'), { scaleX: 0 }, { scaleX: 1, duration: 0.4, ease: 'power2.inOut' }, tp + 0.85);
      var st1 = E(id + '-st' + k);
      ft(st1, { scale: 2.6, opacity: 0, rotation: -30 }, { scale: 1, opacity: 1, rotation: -12, duration: 0.2, ease: 'power4.in' }, ts - 0.1);
      ft(st1.querySelector('.draw'), { strokeDashoffset: 101 }, { strokeDashoffset: 0, duration: 0.3, ease: 'power2.out' }, ts + 0.1);
      ft(p, { y: 0 }, { y: 10, duration: 0.07, yoyo: true, repeat: 3, ease: 'none' }, ts + 0.1);
      burst(root, 470, 150, ts + 0.1, 6, ['#34d399', '#fbbf24', '#8f7dff']);
      if (nxt !== undefined) ft(p, { x: 0, opacity: 1 }, { x: -620, rotation: -14, opacity: 0, duration: 0.5, ease: 'power3.in' }, nxt - 0.1);
    });
  };
  M.question = function (id, S, root, t0, end) {
    var q = '#' + id + '-q';
    st(q, { svgOrigin: '0 0', transformOrigin: '50% 100%' }, 0);
    ft(q, { y: -300, scaleY: 1.2, opacity: 0 }, { y: 0, scaleY: 1, opacity: 1, duration: 0.9, ease: 'bounce.out' }, S.drop);
    ft(q, { scaleX: 1 }, { scaleX: 1.25, scaleY: 0.78, duration: 0.09, yoyo: true, repeat: 1, ease: 'power2.out' }, S.drop + 0.34);
    S.jumps.forEach(function (t, i) {
      ft(q, { y: 0, rotation: 0 }, { y: -80, rotation: i % 2 ? 7 : -7, duration: 0.3, ease: 'power2.out' }, t);
      ft(q, { y: -80 }, { y: 0, rotation: 0, duration: 0.55, ease: 'bounce.out' }, t + 0.3);
      ft('#' + id + '-qr' + (i % 2), { scale: 0.4, opacity: 0.7 }, { scale: 2.1, opacity: 0, duration: 0.8, ease: 'power1.out' }, t + 0.55);
    });
    ['q1', 'q2', 'q3'].forEach(function (k, i) {
      var e = '#' + id + '-' + k, t = S.pops[i] === undefined ? t0 + 1 + i * 0.4 : S.pops[i];
      ft(e, { scale: 0, rotation: -40, opacity: 0 }, { scale: 1, rotation: i % 2 ? 14 : -14, opacity: 1, duration: 0.5, ease: 'back.out(2.6)' }, t);
      yoyo(e, { y: 0 }, { y: -14 - i * 4 }, t + 0.5, end, 0.35 + i * 0.05);
    });
  };

  B.hook = function (sc, card) {
    var id = sc.id, b = sc.beats, d = sc.data, t0 = sc.ready;
    var words = qa('#' + id + '-title .wd');
    // le parole entrano mentre la voce le pronuncia; ognuna «sbatte» dentro la card
    if (!b.frameZeroTitle) words.forEach(function (w, i) {
      var t = b.words[i] === undefined ? t0 + i * 0.3 : b.words[i];
      st(w, { opacity: 0 }, 0);
      ft(w, { y: 70, scale: 1.9, rotation: i % 2 ? 5 : -5, opacity: 0 }, { y: 0, scale: 1, rotation: 0, opacity: 1, duration: SNAP, ease: 'back.out(2.2)' }, t);
    });
    // onda sul titolo completo, a intervalli
    var lastIn = b.words.length ? b.words[b.words.length - 1] + 0.5 : t0 + 1;
    for (var t = lastIn + 0.8; t < sc.end - 0.8; t += 2.0) {
      ft(words, { y: 0 }, { y: -10, duration: 0.2, stagger: 0.05, yoyo: true, repeat: 1, ease: 'sine.inOut' }, t);
    }
    var kick = E(id + '-kick'); if (kick) ft(kick, { opacity: 0, x: -30 }, { opacity: 1, x: 0, duration: 0.3, ease: 'power3.out' }, t0);
    // zoom deciso nel primo secondo: la card schiaccia dentro e il mondo dietro la segue
    if (sc.i === 0) {
      ft('#punch', { scale: 1 }, { scale: 1.12, duration: SNAP, ease: 'power3.out' }, 0.12);
      ft('#punch', { scale: 1.12 }, { scale: 1, duration: 0.45, ease: 'power2.inOut' }, 0.12 + SNAP);
    }
    if (b.motif) {
      var root = E(id + '-mot');
      M[d.motif](id, b.motif, root, t0, sc.end, card);
      ft(root, { opacity: 0, y: 40 }, { opacity: 1, y: 0, duration: 0.45, ease: 'power3.out' }, t0 + 0.05);
    }
    // quiz: le parole già entrate e le opzioni pulsano mentre aspettano la voce (calcolo in scenes.mjs, waitPulse).
    // Tutte le parole entrate, non solo l'ultima: una parola corta («o») da sola non si vede muovere.
    // Numero PARI di mezze corse: ogni tratto finisce a scala 1, anche nell'istante della copertina.
    function waitScale(el, p, peak) {
      var h = p.halves + (p.halves % 2);
      ft(el, { scale: 1 }, { scale: peak, duration: p.half * p.halves / h, yoyo: true, repeat: h - 1, ease: 'sine.inOut' }, p.start);
    }
    if (b.pulse) b.pulse.words.forEach(function (segs, k) { var inSoFar = words.slice(0, k + 1); (segs || []).forEach(function (p) { waitScale(inSoFar, p, 1.06); }); });
    for (var i = 0; i < d.n; i++) {
      var o = E(id + '-o' + i), ti = b.optIn[i];
      ft(o, { opacity: 0, x: 70, scale: 0.9 }, { opacity: 1, x: 0, scale: 1, duration: SNAP, ease: 'back.out(1.6)' }, ti);
      if (b.pulse) (b.pulse.options[i] || []).forEach(function (p) { waitScale(o, p, 1.03); });
      // l'opzione «si accende» mentre la voce la pronuncia
      ft(o, { borderColor: '#cfc7ff', backgroundColor: '#f5f3ff' }, { borderColor: '#533afd', backgroundColor: '#ebe7ff', duration: 0.18 }, ti + 0.7 + i * 0.05);
      ft(o, { borderColor: '#533afd', backgroundColor: '#ebe7ff' }, { borderColor: '#cfc7ff', backgroundColor: '#f5f3ff', duration: 0.3 }, ti + 1.25 + i * 0.05);
    }
    if (b.reveal !== null && b.reveal !== undefined) {
      var r = b.reveal;
      d.wrong.forEach(function (w, k) {
        var o = E(id + '-o' + w), tt = r + k * 0.14;
        ft(o.querySelector('.ocross'), { strokeDashoffset: 101 }, { strokeDashoffset: 0, duration: 0.3, ease: 'power2.out' }, tt);
        ft(o, { borderColor: '#cfc7ff', backgroundColor: '#f5f3ff' }, { borderColor: '#dc2626', backgroundColor: '#fee2e2', duration: 0.2 }, tt);
        ft(o, { x: 0 }, { x: 11, duration: 0.05, yoyo: true, repeat: 5, ease: 'none' }, tt);
        ft(o, { opacity: 1 }, { opacity: 0.5, duration: 0.4 }, tt + 0.45);
        st(o.querySelector('.ocheck'), { opacity: 0 }, 0);
      });
      d.right.forEach(function (w) {
        var o = E(id + '-o' + w), tt = r + 0.45;
        ft(o.querySelector('.ocheck'), { strokeDashoffset: 101 }, { strokeDashoffset: 0, duration: 0.4, ease: 'power2.out' }, tt);
        ft(o, { borderColor: '#cfc7ff', backgroundColor: '#f5f3ff', scale: 1 }, { borderColor: '#34d399', backgroundColor: '#d1fae5', scale: 1.04, duration: 0.3, ease: 'back.out(2)' }, tt);
        ft(o.querySelector('.ltr'), { backgroundColor: '#533afd' }, { backgroundColor: '#059669', duration: 0.2 }, tt);
        st(o.querySelector('.ocross'), { opacity: 0 }, 0);
        // dopo la risposta giusta: respiro continuo
        yoyo(o, { y: 0 }, { y: -6, rotation: 0 }, tt + 0.6, sc.end, 0.45);
        var ctr = centerIn(o, card);
        burst(card, ctr.x + ctr.w / 2 - 60, ctr.y, tt + 0.1, 6);
      });
    }
  };

  B.number = function (sc, card) {
    var id = sc.id, b = sc.beats, d = sc.data, t0 = sc.ready, c0 = b.count[0], c1 = b.count[1];
    ft(E(id + '-panel'), { opacity: 0, scale: 0.92 }, { opacity: 1, scale: 1, duration: 0.5, ease: 'power2.out' }, t0);
    ft(E(id + '-kick'), { opacity: 0, x: -20 }, { opacity: 1, x: 0, duration: 0.4, ease: 'power2.out' }, t0 + 0.05);
    ft(E(id + '-wrap'), { opacity: 0, scale: 0.55 }, { opacity: 1, scale: 1, duration: 0.5, ease: 'back.out(1.8)' }, t0 + 0.12);
    if (d.text) {
      ft(E(id + '-val'), { scale: 1.5, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.45, ease: 'back.out(2)' }, c0);
      st(E(id + '-val'), { opacity: 0 }, 0);
    } else {
      counter(E(id + '-val'), c0, c1 - c0, 0, d.value, d.decimals);
    }
    ft(E(id + '-line'), { scaleX: 0 }, { scaleX: 1, duration: 0.6, ease: 'power3.out' }, c1);
    if (E(id + '-unit')) ft(E(id + '-unit'), { y: 0, scale: 1 }, { y: -10, scale: 1.15, duration: 0.18, yoyo: true, repeat: 1, ease: 'power2.out' }, c1);
    if (b.note) ft(E(id + '-note'), { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.5, ease: 'power2.out' }, b.note);
    // anelli che si espandono dal numero, a ripetizione
    ping(E(id + '-ring'), c1, sc.end, 1.4, { scale: 0.62, opacity: 0.7 }, { scale: 1.6, opacity: 0 });
    ping(E(id + '-ring2'), c1 + 0.7, sc.end, 1.4, { scale: 0.62, opacity: 0.5 }, { scale: 1.6, opacity: 0 });
    var sp = [[96, 170], [640, 160], [600, 400], [130, 392]];
    sp.forEach(function (p, i) { popSpark(mkSpark(card, p[0], p[1], ['#fbbf24', '#8f7dff', '#34d399', '#f472b6'][i], 34), c1 + 0.1 + i * 0.16, 0.8); });
    for (var t = c1 + 1.6; t < sc.end - 0.6; t += 1.9) sp.forEach(function (p, i) { popSpark(mkSpark(card, p[0] + (i % 2 ? 12 : -12), p[1] + 8, ['#fbbf24', '#8f7dff', '#34d399', '#f472b6'][i], 30), t + i * 0.28, 0.7); });
  };

  // L'evidenziatore accompagna il parlato sull'elemento attivo della scena.
  // Un solo livello sotto il contenuto: i testi e le geometrie dei grafici restano indipendenti.
  function focusReading(sc, card, sections) {
    var mark = document.createElement('i');
    mark.setAttribute('aria-hidden', 'true');
    mark.setAttribute('data-layout-ignore', '');
    mark.className = 'reading-mark';
    card.prepend(mark);
    var active = sections.filter(function (section) { return section.el && section.at < sc.end; });
    active.forEach(function (section, i) {
      var until = i + 1 < active.length ? active[i + 1].at : sc.end;
      var at = Math.max(section.at, sc.ready);
      if (until - at < SNAP) return;
      var box = centerIn(section.el, card);
      var left = Math.max(15, box.x - box.w / 2 - 18);
      var top = Math.max(16, box.y - box.h / 2 - 10);
      var width = Math.min(717 - left, box.w + 36);
      var height = Math.min(662 - top, Math.max(62, box.h + 20));
      if (width <= 0 || height <= 0) return;
      st(mark, { x: left, y: top, width: width, height: height, opacity: 1 }, at);

      var beats = [at];
      PLAN.captions.forEach(function (group) {
        var cue = group.words[0].start;
        if (cue - beats[beats.length - 1] >= 0.3 && until - cue >= SNAP) beats.push(cue);
      });
      for (var k = 0; k < beats.length; k++) {
        var start = beats[k], stop = k + 1 < beats.length ? beats[k + 1] : until;
        var forward = (i + k) % 2 === 0;
        ft(mark, { backgroundPosition: forward ? '100% 0' : '0% 0' }, {
          backgroundPosition: forward ? '0% 0' : '100% 0',
          duration: stop - start, ease: 'none',
        }, start);
      }
    });
    st(mark, { opacity: 0 }, sc.end);
  }

  function markCompareTie(sc, card) {
    if (sc.data.winner !== -1 || !sc.data.sameUnit) return;
    var at = sc.beats.badge, until = sc.end;
    if (until - at < SNAP) return;
    // La parità è un segno unico, tracciato contemporaneamente nelle due colonne.
    var labels = [E(sc.id + '-lbl0'), E(sc.id + '-lbl1')];
    labels.forEach(function (label) {
      var mark = document.createElement('i');
      mark.setAttribute('aria-hidden', 'true');
      mark.setAttribute('data-layout-ignore', '');
      mark.style.cssText = 'position:absolute;bottom:-8px;left:5%;width:90%;height:8px;border-radius:8px;background:#533afd;opacity:0;transform-origin:center';
      label.appendChild(mark);
      ft(mark, { scaleX: 0, opacity: 0 }, { scaleX: 1, opacity: 1, duration: SNAP, ease: 'power3.out' }, at);
      var duration = until - at - SNAP;
      if (duration >= SNAP) {
        ft(mark, { scaleY: 1 }, { scaleY: 2.4, duration: duration / 2, yoyo: true, repeat: 1, ease: 'sine.inOut' }, at + SNAP);
      }
    });
    var first = centerIn(labels[0], card), second = centerIn(labels[1], card);
    var bridge = document.createElement('i');
    bridge.setAttribute('aria-hidden', 'true');
    bridge.setAttribute('data-layout-ignore', '');
    bridge.style.cssText = 'position:absolute;z-index:2;border:solid #533afd;border-width:0 5px 5px;border-radius:0 0 12px 12px;opacity:0;pointer-events:none';
    card.appendChild(bridge);
    var lowerEdge = Math.max(first.y + first.h / 2, second.y + second.h / 2) + 12;
    st(bridge, { left: first.x, width: second.x - first.x }, at);
    ft(bridge, { opacity: 0, scaleX: 0 }, { opacity: 1, scaleX: 1, duration: SNAP, ease: 'power3.out' }, at);
    ft(bridge, { top: lowerEdge - 68, height: 82 }, {
      top: lowerEdge, height: 14, duration: Math.min(0.65, until - at), ease: 'power2.out',
    }, at);
  }

  B.compare = function (sc, card) {
    var id = sc.id, b = sc.beats, d = sc.data, t0 = sc.ready;
    var kick = E(id + '-kick'); if (kick) ft(kick, { opacity: 0, x: -20 }, { opacity: 1, x: 0, duration: 0.4, ease: 'power2.out' }, t0);
    var right = E(id + '-col1'), handle = right.querySelector('.cmp-handle');
    ft(right, { '--cmp-reveal': '0%' }, { '--cmp-reveal': '100%', duration: b.dur, ease: 'power2.inOut' }, b.right);
    ft(handle, { opacity: 0 }, { opacity: 1, duration: SNAP }, b.right);
    ft(handle, { opacity: 1 }, { opacity: 0, duration: SNAP }, b.right + b.dur - SNAP);
    var T = [b.left, b.right];
    for (var i = 0; i < 2; i++) {
      var bar = E(id + '-bar' + i), val = E(id + '-val' + i), cv = val.querySelector('.cv'), h = parseFloat(bar.style.height), at = T[i];
      ft(bar, { scaleY: 0 }, { scaleY: 1, duration: b.dur, ease: 'power3.out' }, at);
      ft(val, { opacity: 0, y: h }, { opacity: 1, y: 0, duration: b.dur, ease: 'power3.out' }, at);
      counter(cv, at, b.dur, 0, d.values[i], d.decimals[i]);
      ft(E(id + '-lbl' + i), { opacity: 0, y: 22 }, { opacity: 1, y: 0, duration: 0.45, ease: 'power2.out' }, at + 0.15);
      var nt = E(id + '-note' + i); if (nt) ft(nt, { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.45, ease: 'power2.out' }, at + 0.4);
    }
    markCompareTie(sc, card);
    focusReading(sc, card, [
      { el: E(id + '-col0'), at: b.left },
      { el: E(id + '-col1'), at: b.right },
    ]);
    if (d.winner >= 0) {
      var win = E(id + '-bar' + d.winner);
      var cr = E(id + '-crown'); if (cr) {
        ft(cr, { opacity: 0, y: -90, rotation: -34 }, { opacity: 1, y: 0, rotation: -10, duration: 0.7, ease: 'bounce.out' }, b.badge);
        yoyo(cr, { rotation: -10 }, { rotation: 8 }, b.badge + 0.8, sc.end, 0.45);
      }
      var df = E(id + '-diff'); if (df) ft(df, { opacity: 0, scale: 0.4, y: 14 }, { opacity: 1, scale: 1, y: 0, duration: 0.55, ease: 'back.out(2.4)' }, b.badge);
      yoyo(win, { scaleY: 1 }, { scaleY: 1.045 }, b.badge + 0.7, sc.end, 0.5);
      var pos = centerIn(E(id + '-bar' + d.winner), card);
      burst(card, pos.x, pos.y - pos.h / 2 - 40, b.badge + 0.15, 8);
      for (var t = b.badge + 1.5; t < sc.end - 0.6; t += 1.6) {
        popSpark(mkSpark(card, pos.x + (Math.round(t * 10) % 2 ? 70 : -70), pos.y - pos.h / 2 - 90 + (Math.round(t * 7) % 30), '#fbbf24', 32), t, 0.7);
      }
    }
  };

  B.percent = function (sc, card) {
    var id = sc.id, b = sc.beats, d = sc.data, t0 = sc.ready, a0 = b.draw[0], a1 = b.draw[1];
    ft(E(id + '-kick'), { opacity: 0, x: -20 }, { opacity: 1, x: 0, duration: 0.4, ease: 'power2.out' }, t0);
    ft(E(id + '-ring'), { opacity: 0, scale: 0.7, rotation: -40 }, { opacity: 1, scale: 1, rotation: 0, duration: 0.6, ease: 'back.out(1.6)' }, t0 + 0.05);
    ft(E(id + '-center'), { opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1, duration: 0.5, ease: 'back.out(2)' }, t0 + 0.15);
    ft(E(id + '-arc'), { strokeDashoffset: d.C }, { strokeDashoffset: d.dashOffset, duration: a1 - a0, ease: 'power3.inOut' }, a0);
    counter(E(id + '-n'), a0, a1 - a0, 0, d.value, d.decimals, function (x) { return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; });
    // la perla bianca segue l'arco e poi gira all'infinito (finito: ripetuta fino a fine scena)
    st(E(id + '-orb'), { svgOrigin: '0 0', rotation: 0 }, 0);
    ft(E(id + '-orb'), { rotation: 0 }, { rotation: d.value * 3.6, duration: a1 - a0, ease: 'power3.inOut' }, a0);
    var n = Math.max(1, Math.ceil((sc.end - a1) / 2.6));
    ft(E(id + '-orb'), { rotation: d.value * 3.6 }, { rotation: d.value * 3.6 + 360, duration: 2.6, repeat: n, ease: 'none' }, a1);
    var rest = E(id + '-rest'); if (rest) ft(rest, { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.5, ease: 'power2.out' }, b.rest);
    focusReading(sc, card, [{ el: E(id + '-ring'), at: a0 }]);
    var cx = E(id + '-center');
    for (var t = a1 + 0.1; t < sc.end - 0.5; t += 1.5) ft(cx, { y: 0 }, { y: -8, duration: 0.18, yoyo: true, repeat: 1, ease: 'power2.out' }, t);
    var pts = [[110, 190], [622, 190], [96, 470], [636, 470]];
    pts.forEach(function (p, i) { popSpark(mkSpark(card, p[0], p[1], ['#fbbf24', '#8f7dff', '#34d399', '#f472b6'][i], 34), a1 + 0.1 + i * 0.2, 0.8); });
    for (var tt = a1 + 1.8; tt < sc.end - 0.6; tt += 2.0) pts.forEach(function (p, i) { popSpark(mkSpark(card, p[0] + 10, p[1] - 10, ['#fbbf24', '#8f7dff', '#34d399', '#f472b6'][i], 28), tt + i * 0.3, 0.7); });
  };

  B.date = function (sc, card) {
    var id = sc.id, b = sc.beats, t0 = sc.ready;
    var kick = E(id + '-kick'); if (kick) ft(kick, { opacity: 0, x: -20 }, { opacity: 1, x: 0, duration: 0.4, ease: 'power2.out' }, t0);
    var cal = E(id + '-cal');
    ft(cal, { opacity: 0, y: -640, rotation: -14 }, { opacity: 1, y: 0, rotation: 0, duration: 0.9, ease: 'bounce.out' }, b.drop);
    var day = E(id + '-day'), dn = sc.data.day;
    var n = Math.ceil((b.roll[1] - b.roll[0]) / STEP), dItems = [{ t: 0, s: '1' }];
    for (var k = 0; k <= n; k++) { var x = k / n; dItems.push({ t: b.roll[0] + k * (b.roll[1] - b.roll[0]) / n, s: String(k === n ? dn : 1 + Math.round((dn - 1) * (1 - Math.pow(1 - x, 3)))) }); }
    textSteps(day, dItems);
    ft(E(id + '-ell'), { strokeDashoffset: 101, opacity: 1 }, { strokeDashoffset: 0, duration: 0.6, ease: 'power2.out' }, b.mark);
    ft(E(id + '-mark'), { scale: 1, transformOrigin: '50% 50%' }, { scale: 1.06, duration: 0.45, yoyo: true, repeat: Math.max(1, reps(b.mark + 0.6, sc.end, 0.45)), ease: 'sine.inOut' }, b.mark + 0.6);
    yoyo(cal, { rotation: 0 }, { rotation: 2.2 }, b.mark + 0.3, sc.end, 0.55);
    var pts = [[88, 150], [644, 140], [90, 520], [650, 520]];
    pts.forEach(function (p, i) { popSpark(mkSpark(card, p[0], p[1], ['#fbbf24', '#8f7dff', '#f472b6', '#34d399'][i], 36), b.mark + 0.1 + i * 0.18, 0.8); });
    for (var t = b.mark + 1.8; t < sc.end - 0.5; t += 1.8) pts.forEach(function (p, i) { popSpark(mkSpark(card, p[0] - 10, p[1] + 12, ['#fbbf24', '#8f7dff', '#f472b6', '#34d399'][i], 30), t + i * 0.3, 0.7); });
  };

  B.steps = function (sc, card) {
    var id = sc.id, b = sc.beats, n = sc.data.n;
    ft(E(id + '-kick'), { opacity: 0, x: -20 }, { opacity: 1, x: 0, duration: 0.4, ease: 'power2.out' }, sc.ready);
    ft(card.querySelector('.stp-line'), { opacity: 0 }, { opacity: 1, duration: 0.3 }, sc.ready + 0.2);
    focusReading(sc, card, b.rows.map(function (at, i) { return { el: E(id + '-r' + i), at: at }; }));
    for (var i = 0; i < n; i++) {
      var r = E(id + '-r' + i), nb = E(id + '-n' + i), t = b.rows[i], nx = i + 1 < n ? b.rows[i + 1] : sc.end;
      ft(r, { opacity: 0, x: -80 }, { opacity: 1, x: 0, duration: 0.55, ease: 'back.out(1.3)' }, t);
      ft(nb, { scale: 0.3, rotation: -90 }, { scale: 1, rotation: 0, duration: 0.5, ease: 'back.out(2.2)' }, t + 0.05);
      ft(r, { backgroundColor: 'rgba(245,243,255,0)' }, { backgroundColor: 'rgba(235,231,255,1)', duration: 0.25 }, t + 0.1);
      if (i > 0) { ft(E(id + '-line').children[0], { scaleY: (i - 1) / (n - 1) }, { scaleY: i / (n - 1), duration: 0.5, ease: 'power2.out' }, t - 0.05); }
      // il passo precedente è «fatto»
      if (i + 1 < n) {
        ft(r, { backgroundColor: 'rgba(235,231,255,1)' }, { backgroundColor: 'rgba(245,243,255,0)', duration: 0.3 }, nx);
        ft(nb, { backgroundColor: '#ede9ff', color: '#533afd' }, { backgroundColor: '#059669', duration: 0.25 }, nx);
        ft(nb.querySelector('b'), { opacity: 1 }, { opacity: 0, duration: 0.15 }, nx);
        ft(nb.querySelector('.draw'), { strokeDashoffset: 101 }, { strokeDashoffset: 0, duration: 0.35, ease: 'power2.out' }, nx + 0.1);
      }
      // il passo attivo pulsa
      yoyo(nb, { y: 0 }, { y: -7 }, t + 0.6, nx, 0.38);
      var ring = document.createElement('i'); ring.style.cssText = 'position:absolute;left:0;top:0;width:68px;height:68px;border-radius:50%;border:5px solid #533afd;opacity:0'; nb.appendChild(ring);
      ping(ring, t + 0.5, nx, 0.9, { scale: 1, opacity: 0.7 }, { scale: 1.7, opacity: 0 });
    }
  };

  B.document = function (sc, card) {
    var id = sc.id, b = sc.beats, n = sc.data.n;
    var paper = E(id + '-paper');
    focusReading(sc, paper, b.lines.map(function (at, i) { return { el: E(id + '-l' + i), at: at }; }));
    ft(paper, { opacity: 0, y: 110, rotation: 5 }, { opacity: 1, y: 0, rotation: 0, duration: 0.6, ease: 'back.out(1.4)' }, sc.ready);
    ft(E(id + '-rule'), { scaleX: 0 }, { scaleX: 1, duration: 0.6, ease: 'power3.out' }, b.rule);
    for (var i = 0; i < n; i++) {
      var l = E(id + '-l' + i), t = b.lines[i], hl = E(id + '-hl' + i);
      ft(l, { opacity: 0, x: -26 }, { opacity: 1, x: 0, duration: 0.5, ease: 'power2.out' }, t);
      ft(hl, { scaleX: 0, opacity: 0.85 }, { scaleX: 1, duration: 0.5, ease: 'power2.out' }, t + 0.35);
      ft(hl, { opacity: 0.85 }, { opacity: 0, duration: 0.5 }, t + 1.0);
    }
    // la carta respira finché non arriva la prima riga (poi si muovono le righe); finisce prima di b.lines[0]
    if (b.idle) {
      // numero PARI di mezze corse: la carta torna dritta (rotation 0) prima delle righe
      var ih = b.idle.halves + (b.idle.halves % 2), idur = b.idle.half * b.idle.halves / ih;
      ft(paper, { rotation: 0 }, { rotation: -1.2, duration: idur, yoyo: true, repeat: ih - 1, ease: 'sine.inOut' }, b.idle.start);
    }
    // l'evidenziatore ripassa le righe finché la scena dura
    var per = 1.1 * n, t1 = b.stamp + 0.6;
    for (var tt = t1; tt < sc.end - 0.4; tt += per) for (var j = 0; j < n; j++) {
      var h2 = E(id + '-hl' + j), at = tt + j * 0.7;
      if (at > sc.end - 0.4) break;
      ft(h2, { scaleX: 0, opacity: 0.85 }, { scaleX: 1, duration: 0.45, ease: 'power2.out' }, at);
      ft(h2, { opacity: 0.85 }, { opacity: 0, duration: 0.45 }, at + 0.55);
    }
    var stamp = E(id + '-stamp');
    if (sc.data.stamp) {
      ft(stamp, { opacity: 0, scale: 2.8, rotation: -22 }, { opacity: 1, scale: 1, rotation: -9, duration: 0.22, ease: 'power4.in' }, b.stamp);
    } else {
      ft(stamp, { opacity: 0, scale: 2.4 }, { opacity: 1, scale: 1, duration: 0.25, ease: 'power4.in' }, b.stamp);
      ft(stamp.querySelector('.draw'), { strokeDashoffset: 101 }, { strokeDashoffset: 0, duration: 0.4, ease: 'power2.out' }, b.stamp + 0.2);
    }
    // micro-scossa all'impatto
    ft(paper, { x: 0, y: 0 }, { x: 9, y: 6, duration: 0.045, yoyo: true, repeat: 5, ease: 'none' }, b.stamp + 0.2);
    ft(E(id + '-paper'), { scale: 1 }, { scale: 1.015, duration: 0.1, yoyo: true, repeat: 1 }, b.stamp + 0.2);
    burst(card, 520, 470, b.stamp + 0.22, 8);
    yoyo(paper, { rotation: 0 }, { rotation: -1.4 }, b.stamp + 0.7, sc.end, 0.6);
    yoyo(stamp, { scale: 1 }, { scale: 1.07 }, b.stamp + 0.8, sc.end, 0.42);
    var dp = [[60, 90], [690, 120], [70, 560], [680, 590]];
    for (var tq = b.stamp + 0.9, qi = 0; tq < sc.end - 0.4; tq += 0.7, qi++) {
      var pp = dp[qi % 4];
      popSpark(mkSpark(card, pp[0], pp[1], ['#fbbf24', '#8f7dff', '#34d399', '#f472b6'][qi % 4], 32), tq, 0.7);
    }
  };

  B.map = function (sc, card) {
    var id = sc.id, b = sc.beats, d = sc.data, t0 = sc.ready;
    ft(E(id + '-kick'), { opacity: 0, x: -20 }, { opacity: 1, x: 0, duration: 0.4, ease: 'power2.out' }, t0);
    ft(E(id + '-map'), { opacity: 0, scale: 0.9, y: 30 }, { opacity: 1, scale: 1, y: 0, duration: 0.6, ease: 'back.out(1.5)' }, b.draw);
    // il confine: trattini che corrono
    ft(E(id + '-tic'), { strokeDashoffset: 0 }, { strokeDashoffset: -240, duration: Math.max(1, sc.end - t0), ease: 'none' }, t0);
    for (var i = 0; i < d.n; i++) {
      var p = E(id + '-p' + i), t = b.pins[i], lb = E(id + '-b' + i), rp = E(id + '-rp' + i);
      ft(p, { opacity: 0, y: -430 }, { opacity: 1, y: 0, duration: 0.7, ease: 'bounce.out' }, t);
      ft(p, { opacity: 0 }, { opacity: 1, duration: 0.05 }, t);
      ft(lb, { opacity: 0, scale: 0.6, y: 14 }, { opacity: 1, scale: 1, y: 0, duration: 0.45, ease: 'back.out(2.2)' }, t + 0.42);
      ping(rp, t + 0.45, sc.end, 1.3, { scale: 0.4, opacity: 0.9 }, { scale: 2.6, opacity: 0 });
      yoyo(p, { y: 0 }, { y: -7 }, t + 1.0 + i * 0.13, sc.end, 0.5);
      var seg = E(id + '-seg' + i);
      if (seg) ft(seg, { strokeDashoffset: 101, opacity: 1 }, { strokeDashoffset: 0, duration: 0.6, ease: 'power2.out' }, t);
    }
  };

  B.ranking = function (sc, card) {
    var id = sc.id, b = sc.beats, d = sc.data, t0 = sc.ready;
    var GLOW = '0 0 0 6px rgba(83,58,253,.6), 0 12px 28px rgba(83,58,253,.4)', NOGLOW = '0 0 0 0px rgba(83,58,253,0), 0 0 0 rgba(83,58,253,0)';
    ft(E(id + '-kick'), { opacity: 0, x: -20 }, { opacity: 1, x: 0, duration: 0.4, ease: 'power2.out' }, t0);
    // posizioni già svelate nelle scene precedenti: restano in elenco, attenuate
    d.before.forEach(function (rank, i) {
      var at = t0 + 0.1 + i * 0.07;
      ft(E(id + '-r' + rank), { opacity: 0, x: 60, scale: 0.94 }, { opacity: 0.6, x: 0, scale: 1, duration: 0.4, ease: 'back.out(1.4)' }, at);
      st(E(id + '-g' + rank), { opacity: 0 }, at);
    });
    var times = d.mine.map(function (r) { return b.times[r]; });
    var ranks = [{ el: E(id + '-g' + d.mine[0]), at: t0 }];
    d.mine.forEach(function (rank, index) {
      ranks.push({ el: E(id + '-r' + rank), at: times[index] });
    });
    focusReading(sc, card, ranks);
    d.mine.forEach(function (rank, k) {
      var r = E(id + '-r' + rank), g = E(id + '-g' + rank), nb = E(id + '-n' + rank), t = times[k], tn = k + 1 < times.length ? times[k + 1] : null;
      // il posto vuoto pulsa finché la voce non lo nomina: mezze corse uguali che riempiono l'attesa e finiscono PRIMA di `t`
      // (un tween ancora attivo dopo `t` batterebbe l'opacità 0 dell'istante t); il calcolo è in scenes.mjs (waitPulse)
      var wp = b.pulse && b.pulse[rank];
      if (wp) {
        ft(g, { opacity: 0.55 }, { opacity: 1, duration: wp.half, yoyo: true, repeat: wp.halves - 1, ease: 'sine.inOut' }, wp.start);
        // il numero del posto vuoto vira al viola dell'accento e respira: il solo opacità del posto, pallido, è quasi invisibile
        ft(g.querySelector('.rk-n'), { backgroundColor: '#c9c0ff', scale: 1 }, { backgroundColor: '#8f7dff', scale: 1.1, duration: wp.half, yoyo: true, repeat: wp.halves - 1, ease: 'sine.inOut' }, wp.start);
      }
      st(g, { opacity: 0 }, t);
      ft(r, { opacity: 0, x: 150, scale: 0.9 }, { opacity: 1, x: 0, scale: 1.04, duration: 0.5, ease: 'back.out(1.5)' }, t);
      ft(nb, { scale: 0.2, rotation: -120 }, { scale: 1, rotation: 0, duration: 0.5, ease: 'back.out(2.4)' }, t + 0.08);
      ft(r, { boxShadow: NOGLOW }, { boxShadow: GLOW, duration: 0.2 }, t + 0.1);
      var stopAt = tn === null ? sc.end : tn - 0.1;
      if (rank !== 1) yoyo(r, { scale: 1.04 }, { scale: 1.07 }, t + 0.6, stopAt, 0.4);
      // quando arriva la posizione dopo, questa si attenua
      if (tn !== null) ft(r, { opacity: 1, scale: 1.04, boxShadow: GLOW }, { opacity: 0.6, scale: 1, boxShadow: NOGLOW, duration: 0.3 }, tn);
    });
    // la prima posizione: corona, pulsazione, scintillio e coriandoli nella card (solo se questa scena la svela)
    if (!d.hasFirst) return;
    var first = E(id + '-r1'), tw = b.win, crown = E(id + '-crown');
    ft(crown, { opacity: 0, y: -120, rotation: -40 }, { opacity: 1, y: 0, rotation: -16, duration: 0.8, ease: 'bounce.out' }, tw + 0.3);
    yoyo(crown, { rotation: -16 }, { rotation: -6 }, tw + 1.2, sc.end, 0.4);
    ft(first, { scale: 1.04 }, { scale: 1.09, duration: 0.14, yoyo: true, repeat: 1, ease: 'power2.out' }, tw + 0.2);
    yoyo(first, { scale: 1.04 }, { scale: 1.065 }, tw + 0.9, sc.end, 0.4);
    var conf = E(id + '-conf'), cols = ['#533afd', '#fbbf24', '#34d399', '#f472b6', '#38bdf8'];
    var N = 28;
    for (var k = 0; k < N; k++) {
      var c = document.createElement('i'); c.style.left = (24 + ((k * 197) % 684)) + 'px'; c.style.background = cols[k % 5];
      c.style.width = (10 + (k % 3) * 4) + 'px'; conf.appendChild(c);
      var dly = tw + 0.3 + (k % 14) * 0.07, du = 1.3 + (k % 5) * 0.18;
      ft(c, { y: -20, rotation: 0, opacity: 1 }, { y: 700, rotation: 360 + k * 40, x: ((k % 7) - 3) * 18, opacity: 0.2, duration: du, ease: 'power1.in' }, dly);
      if (dly + du + 1.5 < sc.end) {
        ft(c, { y: -20, rotation: 0, opacity: 1 }, { y: 700, rotation: 400 + k * 30, x: ((k % 5) - 2) * 22, opacity: 0.2, duration: du + 0.2, ease: 'power1.in' }, dly + du + 1.1);
      }
    }
    for (var t = tw + 1.0; t < sc.end - 0.5; t += 1.4) {
      popSpark(mkSpark(card, 600 + ((Math.round(t * 10) % 3) * 30), 150 + ((Math.round(t * 7) % 3) * 12), '#f59e0b', 34), t, 0.7);
      popSpark(mkSpark(card, 70 + ((Math.round(t * 5) % 3) * 24), 130, '#8f7dff', 30), t + 0.4, 0.7);
    }
  };

  B.follow = function (sc, card) {
    var id = sc.id, b = sc.beats, t0 = sc.ready;
    ft(E(id + '-prof'), { opacity: 0, y: -30 }, { opacity: 1, y: 0, duration: 0.5, ease: 'back.out(1.6)' }, t0);
    ft(E(id + '-text'), { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.5, ease: 'power2.out' }, t0 + 0.3);
    var btn = E(id + '-btn'), cur = E(id + '-cursor');
    focusReading(sc, card, [
      { el: E(id + '-prof'), at: t0 },
      { el: E(id + '-text'), at: t0 + 0.3 },
      { el: btn, at: b.tap },
    ]);
    ft(btn, { opacity: 0, scale: 0.5 }, { opacity: 1, scale: 1, duration: 0.55, ease: 'back.out(2)' }, t0 + 0.7);
    // gentile pulsazione del bottone finché non viene toccato
    yoyo(E(id + '-la'), { scale: 1 }, { scale: 1.07 }, t0 + 1.3, b.tap, 0.4);
    var bc = centerIn(btn, card), tx = bc.x - 10 - 560, ty = bc.y - 6 - 640;
    ft(cur, { opacity: 0, x: 90, y: 150 }, { opacity: 1, x: 0, y: 0, duration: 0.3, ease: 'power2.out' }, b.move - 0.3);
    ft(cur, { x: 0 }, { x: tx, duration: 0.9, ease: 'power2.inOut' }, b.move);
    ft(cur, { y: 0 }, { y: ty, duration: 0.9, ease: 'power3.inOut' }, b.move);
    ft(cur, { scale: 1 }, { scale: 0.82, duration: 0.1, yoyo: true, repeat: 1, ease: 'power2.out' }, b.tap - 0.06);
    ft(cur, { opacity: 1 }, { opacity: 0, duration: 0.4 }, b.tap + 0.9);
    var ring = document.createElement('i'); ring.style.cssText = 'position:absolute;left:' + (bc.x - 60) + 'px;top:' + (bc.y - 60) + 'px;width:120px;height:120px;border-radius:50%;border:6px solid #533afd;opacity:0'; card.appendChild(ring);
    ping(ring, b.tap, b.tap + 0.9, 0.9, { scale: 0.5, opacity: 0.9 }, { scale: 3.2, opacity: 0 });
    // Segui → Seguito
    ft(E(id + '-la'), { opacity: 1 }, { opacity: 0, duration: 0.12 }, b.tap + 0.04);
    ft(E(id + '-lb'), { opacity: 0 }, { opacity: 1, duration: 0.18 }, b.tap + 0.06);
    ft(E(id + '-lb').querySelector('.draw'), { strokeDashoffset: 101 }, { strokeDashoffset: 0, duration: 0.4, ease: 'power2.out' }, b.tap + 0.18);
    ft(btn, { backgroundColor: '#533afd', boxShadow: '0 14px 30px rgba(83,58,253,.45)' }, { backgroundColor: '#059669', boxShadow: '0 14px 30px rgba(5,150,105,.45)', duration: 0.25 }, b.tap + 0.05);
    ft(btn, { scale: 1 }, { scale: 1.1, duration: 0.16, yoyo: true, repeat: 1, ease: 'back.out(3)' }, b.tap + 0.05);
    // campanella che suona e cuori che salgono
    var bell = E(id + '-bell');
    ft(bell, { opacity: 0, scale: 0.3 }, { opacity: 1, scale: 1, duration: 0.45, ease: 'back.out(2.6)' }, b.tap + 0.3);
    ft(bell, { rotation: -16, transformOrigin: '50% 8%' }, { rotation: 16, duration: 0.11, yoyo: true, repeat: Math.max(3, reps(b.tap + 0.8, sc.end, 0.11)), ease: 'sine.inOut' }, b.tap + 0.8);
    var hs = qa('.ht', card), hd = [-70, 20, 90, -20];
    for (var round = 0, t = b.tap + 0.2; t < sc.end - 0.6; round++, t += 1.5) {
      hs.forEach(function (h, i) {
        var hh = round ? h.cloneNode(true) : h; if (round) { h.parentNode.appendChild(hh); }
        ft(hh, { y: 0, x: 0, opacity: 1, scale: 0.4 }, { y: -230 - i * 24, x: hd[i], opacity: 0, scale: 1, duration: 1.1, ease: 'power1.out' }, t + i * 0.18);
        st(hh, { opacity: 0 }, 0);
      });
    }
    burst(card, bc.x, bc.y, b.tap + 0.1, 8, ['#fbbf24', '#f472b6', '#34d399']);
  };

  B.recap = function (sc, card) {
    var id = sc.id, b = sc.beats, n = sc.data.n;
    ft(E(id + '-kick'), { opacity: 0, x: -20 }, { opacity: 1, x: 0, duration: 0.4, ease: 'power2.out' }, sc.ready);
    for (var i = 0; i < n; i++) {
      var r = E(id + '-r' + i), t = b.rows[i], ck = E(id + '-ck' + i);
      ft(r, { opacity: 0, x: -90 }, { opacity: 1, x: 0, duration: 0.55, ease: 'back.out(1.3)' }, t);
      ft(r.querySelector('.rc-b'), { scale: 0.4, rotation: -12 }, { scale: 1, rotation: 0, duration: 0.45, ease: 'back.out(2.4)' }, t + 0.08);
      ft(ck, { opacity: 0, scale: 0.2 }, { opacity: 1, scale: 1, duration: 0.4, ease: 'back.out(2.6)' }, t + 0.35);
      ft(ck.querySelector('.draw'), { strokeDashoffset: 101 }, { strokeDashoffset: 0, duration: 0.35, ease: 'power2.out' }, t + 0.45);
    }
    // finito l'elenco: le spunte rimbalzano a turno, le righe si evidenziano
    var tEnd = b.rows[n - 1] + 1.0;
    for (var t2 = tEnd, round = 0; t2 < sc.end - 0.4; t2 += n * 0.5 + 0.4, round++) {
      for (var j = 0; j < n; j++) {
        var at = t2 + j * 0.5;
        if (at > sc.end - 0.4) break;
        var ck2 = E(id + '-ck' + j), r2 = E(id + '-r' + j);
        ft(ck2, { scale: 1 }, { scale: 1.3, duration: 0.16, yoyo: true, repeat: 1, ease: 'power2.out' }, at);
        ft(r2, { backgroundColor: '#f8fafc' }, { backgroundColor: '#ebe7ff', duration: 0.2, yoyo: true, repeat: 1 }, at);
        ft(r2, { x: 0 }, { x: 14, duration: 0.18, yoyo: true, repeat: 1, ease: 'power2.out' }, at);
        ft(r2.querySelector('.rc-b'), { scale: 1 }, { scale: 1.25, duration: 0.18, yoyo: true, repeat: 1, ease: 'power2.out' }, at);
        var c2 = centerIn(ck2, card); popSpark(mkSpark(card, c2.x, c2.y - 30, '#34d399', 30), at + 0.05, 0.6);
      }
    }
  };

  /* ───────────── accenti (rimbalzo + scintille) dove il piano ha un buco ───────────── */
  PLAN.scenes.forEach(function (sc) {
    var card = E('c' + sc.i), el = card.querySelector('[data-accent]');
    if (!el || !sc.accents) return;
    sc.accents.forEach(function (t) {
      var c = centerIn(el, card);
      ft(el, { scale: 1 }, { scale: 1.07, duration: 0.14, ease: 'power2.out' }, t);
      ft(el, { scale: 1.07 }, { scale: 1, duration: 0.45, ease: 'elastic.out(1,0.45)' }, t + 0.14);
      burst(card, c.x, c.y, t, 6);
    });
  });

  PLAN.scenes.forEach(function (sc) { var f = B[sc.type]; if (f) f(sc, E('c' + sc.i)); });

  /* ───────────── outro ───────────── */
  (function outro() {
    var O = PLAN.outro; if (!O) return;
    var a = O.start, b = O.beats;
    ft('#outro', { opacity: 0 }, { opacity: 1, duration: 0.5, ease: 'power2.out' }, a - 0.1);
    ft('#o-logo', { opacity: 0, y: -34 }, { opacity: 1, y: 0, duration: 0.5, ease: 'back.out(1.8)' }, a + 0.15);
    ft('#o-q .wd', { opacity: 0, scale: 0.4, y: 40 }, { opacity: 1, scale: 1, y: 0, duration: 0.5, stagger: 0.09, ease: 'back.out(2.2)' }, a + 0.3);
    for (var t = a + 2.2; t < TOTAL - 0.4; t += 2.2) ft('#o-q .wd', { y: 0 }, { y: -10, duration: 0.24, stagger: 0.06, yoyo: true, repeat: 1, ease: 'sine.inOut' }, t);
    ft('#o-btn', { opacity: 0, y: 50, scale: 0.7 }, { opacity: 1, y: 0, scale: 1, duration: 0.55, ease: 'back.out(2)' }, b.cta);
    yoyo('#o-btn .o-btn-in', { scale: 1 }, { scale: 1.07 }, b.cta + 0.7, TOTAL, 0.45);
    b.next.forEach(function (t, i) {
      ft('#o-c' + i, { opacity: 0, y: 30, scale: 0.7 }, { opacity: 1, y: 0, scale: 1, duration: 0.45, ease: 'back.out(2.2)' }, t);
      yoyo('#o-c' + i, { y: 0 }, { y: -7 }, t + 0.6, TOTAL, 0.5 + i * 0.07);
    });
    var cf = E('confetti');
    // i coriandoli non passano mai sulle righe di testo: ai lati cadono per tutta l'altezza,
    // al centro cadono solo sopra la fascia del testo (e svaniscono) oppure solo sotto (e compaiono)
    var Z = O.zone;
    PLAN.confetti.forEach(function (c, i) {
      var el = document.createElement('i');
      var side = c.x >= Z.right || c.x <= Z.left - 20, top = !side && i % 2 === 0;
      var x = side ? (c.x <= Z.left - 20 ? Math.max(8, Math.min(c.x, Z.left - 50)) : Math.max(Z.right + 20, Math.min(c.x, 1050))) : Math.max(Z.left + 10, c.x);
      el.style.cssText = 'left:' + x + 'px;width:' + c.w + 'px;height:' + c.h + 'px;background:' + c.color + ';border-radius:' + (c.round ? '50%' : '3px');
      cf.appendChild(el);
      var t0 = a + c.delay;
      var y0 = side ? -60 : (top ? -60 : Z.bottom + 6), y1 = side ? 1990 : (top ? Z.top - 24 : 1990);
      var dur = c.dur * (y1 - y0) / 2050 + 0.6, sway = side ? Math.max(-26, Math.min(26, c.sway)) : c.sway;
      var rep = Math.min(Math.max(0, Math.ceil((TOTAL - t0) / dur) - 1), 6);
      if (side) st(el, { opacity: 1 }, t0);
      ft(el, { y: y0, rotation: 0, x: 0 }, { y: y1, rotation: c.rot, x: sway, duration: dur, repeat: rep, ease: 'none' }, t0);
      if (top) ft(el, { opacity: 1 }, { opacity: 0, duration: dur, repeat: rep, ease: 'power4.in' }, t0);
      if (!side && !top) ft(el, { opacity: 0 }, { opacity: 1, duration: dur, repeat: rep, ease: 'power1.out' }, t0);
    });
    // la scena resta viva: due scintille che girano attorno al bottone
    var o = E('o-btn').getBoundingClientRect();
    for (var tt = b.cta + 0.9; tt < TOTAL - 0.5; tt += 1.3) {
      popSpark(mkSpark(E('outro'), 250 + ((Math.round(tt * 10)) % 3) * 40, o.top + 20, '#fbbf24', 36), tt, 0.7);
      popSpark(mkSpark(E('outro'), 820 - ((Math.round(tt * 7)) % 3) * 30, o.top + o.height - 10, '#a99bff', 32), tt + 0.5, 0.7);
    }
  })();

  /* ───────────── punch di zoom sulle parole chiave ───────────── */
  PLAN.punches.forEach(function (t) {
    ft('#punch', { scale: 1 }, { scale: 1.045, duration: 0.09, ease: 'power2.out' }, t);
    ft('#punch', { scale: 1.045 }, { scale: 1, duration: 0.34, ease: 'sine.inOut' }, t + 0.09);
    ft(czone, { scale: 1 }, { scale: 1.018, duration: 0.09, ease: 'power2.out' }, t);
    ft(czone, { scale: 1.018 }, { scale: 1, duration: 0.34, ease: 'sine.inOut' }, t + 0.09);
  });

  /* ───────────── fonti ───────────── */
  PLAN.sources.forEach(function (s) {
    ft('#' + s.id, { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.3, ease: 'power2.out' }, s.start);
    if (s.end < TOTAL - 0.05) ft('#' + s.id, { opacity: 1 }, { opacity: 0, duration: 0.2 }, s.end - 0.2);
  });

  /* ───────────── sottotitoli cinetici: ingresso per parola, parola attiva in pillola ───────────── */
  PLAN.captions.forEach(function (g) {
    var el = E(g.id);
    if (g.prominent) {
      // La clausola usa lo spazio sotto la scheda; testo e accento seguono gli stessi tempi della voce.
      ft(el, { opacity: 0, y: 48 }, { opacity: 1, y: 0, duration: SNAP, ease: 'power3.out' }, g.start);
      g.words.forEach(function (w) {
        var word = E(w.id);
        ft(word, { opacity: 0, y: 35, scale: 0.85 }, { opacity: 1, y: 0, scale: 1, duration: SNAP, ease: 'power3.out' }, w.start);
        st(word, { backgroundColor: w.key ? '#fbbf24' : '#fff', color: '#171236' }, w.start);
        st(word, { backgroundColor: 'transparent', color: '#fff' }, Math.max(w.start + SNAP, Math.min(w.end, g.end)));
      });
      st(el, { opacity: 0 }, g.end);
      return;
    }
    ft(el, { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.12, ease: 'power2.out' }, g.start);
    g.words.forEach(function (w, k) {
      var wel = E(w.id), on = w.key ? '#fbbf24' : '#533afd', fg = w.key ? '#1b1b3a' : '#ffffff';
      ft(wel, { opacity: 0, scale: 0.6, y: 16 }, { opacity: 1, scale: 1, y: 0, duration: 0.17, ease: 'back.out(2.8)' }, w.start - 0.02);
      st(wel, { backgroundColor: on, color: fg, webkitTextStrokeWidth: '0px', textShadow: 'none' }, w.start);
      ft(wel, { scale: w.key ? 1.28 : 1.16 }, { scale: 1, duration: 0.2, ease: 'back.out(2.6)' }, w.start);
      var nextStart = k + 1 < g.words.length ? g.words[k + 1].start : g.end;
      st(wel, { backgroundColor: 'rgba(83,58,253,0)', color: '#ffffff', webkitTextStrokeWidth: '9px', textShadow: '0 6px 18px rgba(10,20,50,.45)' }, Math.max(w.start + 0.08, Math.min(w.end + 0.04, nextStart)));
    });
    st(el, { opacity: 0 }, g.end);
  });

  window.__timelines = window.__timelines || {};
  window.__timelines.main = tl;
  // il primo fotogramma deve essere già nello stato del tempo 0 (un seek(0) da 0 non renderizza): avanti di un passo e indietro
  tl.seek(STEP);
  tl.seek(0);
}());
/* Regia articolo verticale */
(function () {
  'use strict';
  var plan = JSON.parse(document.getElementById('plan').textContent);
  var tl = window.__timelines.main;
  var byId = function (id) { return document.getElementById(id); };
  var textOf = function (word) { return byId(word.id)?.textContent ?? ''; };
  var groups = plan.captions;
  var snap = 0.17;

  function cuesFrom(at, end) {
    return groups.filter(function (g) { return g.words[0].start >= at && g.words[0].start < end; });
  }
  function scaleFocus(element, at, gain) {
    if (!element) return;
    tl.fromTo(element, { scale: 1 }, {
      scale: gain, duration: snap, yoyo: true, repeat: 1,
      immediateRender: false, ease: 'power2.out',
    }, at);
  }

  groups.forEach(function (g) {
    var el = byId(g.id);
    if (!el.classList.contains('clause')) return;
    el.classList.add('article-cue');
    if (g.start >= plan.outro.start) el.classList.add('article-action');
    // Il cartiglio apre ogni clausola con un raccordo netto e torna al centro per la lettura.
    tl.fromTo(el, { x: -28 }, { x: 0, duration: snap, immediateRender: false, ease: 'power2.out' }, g.start);
  });

  function mentionsPercent(word, suffix) {
    var raw = textOf(word);
    var attached = raw.match(/(?:^|[^\p{L}\p{N}])(\d+(?:[,.]\d+)?)\s*%(?:$|[^\p{L}\p{N}])/u);
    var separate = /^(?:%|per\s+cento)(?:$|\W)/u.test(suffix)
      ? raw.match(/(?:^|[^\p{L}\p{N}])(\d+(?:[,.]\d+)?)[.,]?$/u)
      : null;
    var value = (attached ?? separate)?.[1];
    return value === undefined ? null : Number(value.replace(',', '.'));
  }

  function terms(text) {
    return text.toLowerCase().replace(/(?<=\d)[.'’\u00a0](?=\d{3}(?:\D|$))/gu, '').match(/[\p{L}\p{N}]{4,}/gu) ?? [];
  }
  function labelOf(el) {
    return Array.from(el.querySelectorAll('.ln')).map(function (line) { return line.textContent; }).join(' ') || el.textContent;
  }
  function cueText(g) {
    return g.words.map(textOf).join(' ');
  }
  function cardCue(sc, text, at, until, lead) {
    var end = Math.min(sc.end - 0.14, until);
    if (!text || end - at < snap * 2) return;
    var panel = document.createElement('div');
    panel.className = 'article-panel';
    panel.setAttribute('aria-hidden', 'true');
    panel.setAttribute('data-layout-ignore', '');
    panel.dataset.spokenAt = String(at);
    if (/^\d+(?:[,.]\d+)?%[.!?,]?$/u.test(text)) panel.classList.add('article-panel-value');
    if (lead) {
      var datum = document.createElement('strong');
      datum.textContent = lead;
      panel.appendChild(datum);
    }
    var line = document.createElement('span');
    line.textContent = text;
    panel.appendChild(line);
    byId('c' + sc.i).appendChild(panel);
    tl.fromTo(panel, { opacity: 0, clipPath: 'inset(0 100% 0 0)' }, {
      opacity: 1, clipPath: 'inset(0 0% 0 0)', duration: snap, immediateRender: false, ease: 'power2.out',
    }, at);
    tl.to(panel, { opacity: 0, clipPath: 'inset(0 0 0 100%)', duration: snap, ease: 'power2.in' }, end - snap);
  }

  function selectRow(rows, g) {
    var chosen = null;
    var score = 0;
    var spoken = terms(cueText(g));
    rows.forEach(function (row) {
      var label = labelOf(row);
      var badge = row.closest('.rc')?.querySelector('.rc-b')?.textContent ?? '';
      var keywords = terms(label + ' ' + badge);
      if (badge.toLowerCase() === 'merci') keywords.push('franchigia');
      var match = keywords.filter(function (t, i) { return spoken.includes(t) && keywords.indexOf(t) === i; });
      if (match.length > score) {
        score = match.length;
        chosen = {
          label: label,
          element: row,
          word: g.words.find(function (w) { return terms(textOf(w)).some(function (t) { return match.includes(t); }); }),
        };
      }
    });
    return chosen;
  }

  var primaryWords = {
    document: /^(?:controlli|campione|documentazion\p{L}*|giustifich\p{L}*|provenienza|dichiara|merce|dogana|iva|italiana|dazi|scontrini|documenti)$/iu,
    steps: /^(?:svizzeri|giorno|persona|superi|soglia|dichiara|dogana|iva|italiana|dazi)$/iu,
    recap: /^(?:dichiara|contante|franchi|rispetta|franchigia|giornaliera|conserva|scontrini|documenti)$/iu,
  };

  function primarySurface(card) {
    var surface = document.createElement('div');
    surface.className = 'article-primary';
    surface.setAttribute('aria-hidden', 'true');
    surface.setAttribute('data-layout-ignore', '');
    card.appendChild(surface);
    return surface;
  }

  function primaryText(parent, tag, text, className) {
    var node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    parent.appendChild(node);
    return node;
  }

  function spokenSequence(words, sequence) {
    var expected = sequence.split(' ');
    var start = words.findIndex(function (_word, index) {
      return expected.every(function (token, offset) {
        var word = words[index + offset];
        return word && textOf(word).toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') === token;
      });
    });
    return start < 0 ? null : words.slice(start, start + expected.length);
  }

  function primaryClause(sc, card, source, phrase, pivot, end) {
    var at = phrase[0].start;
    var pivotAt = phrase[pivot].start;
    var surface = primarySurface(card);
    var row = document.createElement('div');
    row.className = 'article-primary-row article-clause-row';
    row.dataset.spokenAt = String(at);
    surface.appendChild(row);
    primaryText(row, 'span', phrase.slice(0, pivot).map(textOf).join(' '), 'article-clause-lead');
    var continuation = document.createElement('strong');
    continuation.className = 'article-clause-pivot';
    primaryText(continuation, 'span', phrase.slice(pivot).map(textOf).join(' '), 'article-clause-words');
    row.appendChild(continuation);
    tl.set(source, { display: 'none' }, at);
    tl.set(source, { display: '' }, end);
    tl.set(surface, { display: 'block' }, at);
    tl.set(surface, { display: 'none' }, end);
    tl.fromTo(row, { '--article-row-inset': '100%' }, {
      '--article-row-inset': '0%', duration: pivotAt - at, immediateRender: false, ease: 'none',
    }, at);
    // La seconda parte della frase prende il primo piano al suo attacco, senza spezzare la negazione.
    tl.fromTo(continuation, { '--article-clause-emphasis': '0%' }, {
      '--article-clause-emphasis': '100%', duration: end - pivotAt, immediateRender: false, ease: 'none',
    }, pivotAt);
  }

  function documentClauses(sc, card, words) {
    var declare = spokenSequence(words, 'dichiara la merce in dogana');
    var fees = spokenSequence(words, 'paghi l’iva italiana più eventuali dazi');
    var labels = Array.from(card.querySelectorAll('.doc-t')).map(labelOf);
    var hasChecklist = labels.some(function (text) { return /scontrini/iu.test(text); })
      && labels.some(function (text) { return /controlli/iu.test(text); });
    if (!hasChecklist || !declare || !fees) return;
    var source = [byId(sc.id + '-paper')];
    primaryClause(sc, card, source, declare, 2, Math.min(declare.at(-1).end, fees[0].start));
    primaryClause(sc, card, source, fees, 3, fees.at(-1).end);
  }

  function emphasizeFollow(sc, cues) {
    var line = byId(sc.id + '-text');
    if (!line || labelOf(line).trim().toLowerCase() !== 'limiti doganali e documenti') return;
    var phrase = spokenSequence(cues.flatMap(function (g) { return g.words; }), 'limiti doganali e documenti');
    if (!phrase) return;
    var limits = phrase[0], customs = phrase[1];
    line.classList.add('article-follow-phrase');
    tl.set(line, { '--article-follow-ink': '#fff', '--article-follow-blend': 'difference' }, limits.start);
    tl.fromTo(line, { '--article-follow-inset': '100%' }, {
      '--article-follow-inset': '0%', duration: customs.start - limits.start, immediateRender: false, ease: 'none',
    }, limits.start);
    tl.fromTo(line, { '--article-follow-focus': '0%' }, {
      '--article-follow-focus': '100%', duration: Math.min(0.54, customs.end - customs.start),
      immediateRender: false, ease: 'none',
    }, customs.start);
  }

  function focusRows(sc, card, cues, selector) {
    var rows = Array.from(card.querySelectorAll(selector));
    var anchors = [];
    var current;
    cues.forEach(function (g) {
      var row = selectRow(rows, g);
      var at = row?.word?.start ?? g.start;
      g.words.forEach(function (word, i) {
        var pivot = textOf(word).replace(/^\P{L}+|\P{L}+$/gu, '');
        if (row && word.start >= at) current = row;
        if (!current) return;
        var spokenAmount = sc.type === 'recap' && word === row?.word && /^\d/u.test(textOf(word));
        // Una clausola successiva può specificare uso o condizioni del documento già a fuoco.
        var documentClause = sc.type === 'document' && anchors.length > 0 && i === 0
          && (!row || row.element === current.element) && terms(cueText(g)).length > 1;
        if (!spokenAmount && !documentClause && !primaryWords[sc.type].test(pivot)) return;
        var spoken = g.words.slice(i).map(textOf).join(' ');
        // L'enunciato esistente affianca la riga solo quando ne esplicita un elemento diverso.
        var subtitle = terms(spoken).some(function (word) { return !terms(current.label).includes(word); })
          ? spoken : '';
        var previous = anchors.at(-1);
        if (previous?.row.element !== current.element || previous.subtitle !== subtitle) {
          anchors.push({ row: current, word: word, subtitle: subtitle });
        }
      });
    });
    var last = sc.end - 0.14;
    var views = anchors.map(function (cue, index) {
      return { cue: cue, until: Math.min(last, anchors[index + 1]?.word.start ?? last) };
    }).filter(function (view) { return view.until - view.cue.word.start >= 0.24; });
    if (!views.length) return;
    var source = Array.from(card.querySelectorAll('.paper, .stp, .stp-line, .rc'));
    var surface = primarySurface(card);
    var first = views[0].cue.word.start;
    tl.set(source, { visibility: 'hidden' }, first);
    tl.set(source, { visibility: 'visible' }, last);
    tl.set(surface, { display: 'block' }, first);
    tl.set(surface, { display: 'none' }, last);
    var previous;
    views.forEach(function (view) {
      var cue = view.cue;
      var at = cue.word.start;
      var panel = document.createElement('div');
      panel.className = 'article-primary-row';
      panel.dataset.spokenAt = String(at);
      var badge = cue.row.element.closest('.rc, .stp')?.querySelector('.rc-b, .stp-n b')?.textContent;
      if (badge) primaryText(panel, 'strong', badge, 'article-primary-badge');
      primaryText(panel, 'span', cue.row.label, 'article-primary-label');
      if (cue.subtitle) primaryText(panel, 'span', cue.subtitle, 'article-primary-detail');
      surface.appendChild(panel);

      if (previous) tl.set(previous, { visibility: 'hidden' }, at);
      tl.set(panel, { visibility: 'visible' }, at);
      // La riga primaria entra nel campo di lettura al proprio attacco, una volta per clausola.
      var duration = Math.min(view.until - at, 0.52, Math.max(0.24, cue.word.end - at));
      tl.fromTo(panel, { '--article-row-inset': '100%' }, {
        '--article-row-inset': '0%', duration: duration, immediateRender: false, ease: 'none',
      }, at);
      previous = panel;
    });
  }

  function excessLimit(words, index) {
    var qualifiers = words.slice(index + 1, index + 4);
    var limit = qualifiers[2];
    if (!/^fino$/iu.test(textOf(qualifiers[0] ?? {})) || !/^a(?:i|gli|lla)?$/iu.test(textOf(qualifiers[1] ?? {}))
        || !/^\d[\d.'’\u00a0]*$/u.test(textOf(limit ?? {}))) return null;
    return qualifiers;
  }

  function percentClauses(sc, card, words, graph) {
    var undeclared = spokenSequence(words, 'per contante non dichiarato');
    var penalty = spokenSequence(words, 'le sanzioni partono dal');
    var basisIndex = words.findIndex(function (word, index) {
      return /eccedenza/iu.test(textOf(word)) && excessLimit(words, index);
    });
    if (!undeclared || !penalty || basisIndex < 1) return;
    var rate = words[basisIndex - 1];
    if (mentionsPercent(rate, '') === null || penalty.at(-1).end > rate.start || undeclared.at(-1).end > penalty[0].start) return;
    primaryClause(sc, card, graph, undeclared, 2, undeclared.at(-1).end);
    primaryClause(sc, card, graph, penalty, 2, rate.start);
  }

  function explainExcess(sc, words, index, percent, graph) {
    var qualifiers = excessLimit(words, index);
    if (!qualifiers) return false;
    var basis = words[index];
    var limit = qualifiers.at(-1);
    var next = words[index + 4];
    var unit = next && /^euro[,.]?$/iu.test(textOf(next)) ? next : null;
    var surface = primarySurface(byId('c' + sc.i));
    surface.classList.add('article-excess');
    var row = document.createElement('div');
    row.className = 'article-primary-row';
    surface.appendChild(row);
    primaryText(row, 'strong', String(percent).replace('.', ',') + '%', 'article-primary-rate');
    var detail = primaryText(row, 'span', textOf(basis), 'article-primary-basis');
    var boundary = primaryText(row, 'span', qualifiers.concat(unit ? [unit] : []).map(textOf).join(' '), 'article-primary-limit');
    var until = Math.min(sc.end - 0.14, (unit ?? limit).end);
    tl.set(graph, { visibility: 'hidden' }, basis.start);
    tl.set(graph, { visibility: percent === sc.data.value ? 'visible' : 'hidden' }, until);
    tl.set(surface, { display: 'block' }, basis.start);
    tl.set(surface, { display: 'none' }, until);
    tl.fromTo(detail, { '--article-basis-inset': '100%' }, {
      '--article-basis-inset': '0%', duration: basis.end - basis.start, immediateRender: false, ease: 'none',
    }, basis.start);
    tl.set(boundary, { visibility: 'visible' }, limit.start);
    return true;
  }

  plan.scenes.forEach(function (sc) {
    var cues = cuesFrom(sc.ready, sc.end);
    if (sc.type === 'number') {
      cues.forEach(function (g, i) {
        var text = cueText(g);
        var matched = g.words.find(function (w) { return /soglia|dichiarazion|modulo|specific|obbligator|^sotto$/iu.test(textOf(w)); });
        if (!matched) return;
        var previous = cues[i - 1];
        // La negazione può essere alla fine del cartiglio precedente.
        if (/^(?:senza|su[,.]|obbligatori)/iu.test(text) && previous && !/[.!?]$/u.test(cueText(previous))) {
          text = cueText(previous) + ' ' + text;
        }
        cardCue(sc, text, matched.start, g.end);
      });
    }
    if (sc.type === 'percent') {
      var spokenPercent = null;
      var graph = byId(sc.id + '-ring');
      var value = byId(sc.id + '-center');
      var words = cues.flatMap(function (g) { return g.words; });
      percentClauses(sc, byId('c' + sc.i), words, [graph, value, byId(sc.id + '-rest')].filter(Boolean));
      cues.forEach(function (g) {
        g.words.forEach(function (w) {
          var index = words.indexOf(w);
          var suffix = words.slice(index + 1, index + 3).map(textOf).join(' ');
          var mentioned = mentionsPercent(w, suffix);
          if (mentioned !== null) {
            spokenPercent = mentioned;
            var nextWord = g.words[g.words.indexOf(w) + 1];
            cardCue(sc, String(mentioned).replace('.', ',') + '%', w.start, nextWord ? nextWord.start : g.end);
            var matchesGraph = mentioned === sc.data.value;
            tl.set([graph, value], { visibility: matchesGraph ? 'visible' : 'hidden' }, w.start);
            if (matchesGraph) {
              scaleFocus(graph, Math.max(w.start, sc.beats.draw[1]), 1.13);
              scaleFocus(value, Math.max(w.start, sc.beats.draw[1]), 1.14);
            }
          }
          if (spokenPercent !== null && /eccedenza/iu.test(textOf(w))) {
            if (explainExcess(sc, words, index, spokenPercent, [graph, value])) return;
            var from = g.words.indexOf(w);
            var phrase = g.words.slice(from).map(textOf).join(' ');
            cardCue(sc, phrase, w.start, g.end, String(spokenPercent).replace('.', ',') + '%');
          }
        });
      });
      tl.set([graph, value], { visibility: 'visible' }, sc.end - 0.12);
    }
    var selector = { document: '.doc-t', steps: '.stp-t', recap: '.rc-t' }[sc.type];
    if (sc.type === 'follow') emphasizeFollow(sc, cues);
    if (sc.type === 'document') documentClauses(sc, byId('c' + sc.i), cues.flatMap(function (g) { return g.words; }));
    if (selector) focusRows(sc, byId('c' + sc.i), cues, selector);
  });

  // La chiamata finale rimane la stessa e riprende fuoco sulla clausola dove entra.
  var cta = byId('o-btn');
  var action = cuesFrom(plan.outro.beats.cta + snap, plan.duration)[0];
  if (action && cta) scaleFocus(cta.querySelector('.o-btn-in'), action.words[0].start, 1.06);
  tl.seek(1 / 30);
  tl.seek(0);
}());
