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
  function counter(el, t0, dur, from, to, dec, ease) {
    var n = Math.max(2, Math.ceil(dur / STEP));
    for (var k = 0; k <= n; k++) {
      var x = k / n, e = ease ? ease(x) : 1 - Math.pow(1 - x, 3);
      st(el, { textContent: fmt(from + (to - from) * e, dec) }, t0 + (dur * k) / n);
    }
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
    // ore del giorno: alba → giorno → tramonto → notte
    st('#tintDawn', { opacity: 0.2 }, 0);
    ft('#skyDawn', { opacity: 1 }, { opacity: 0, duration: 1.6, ease: 'sine.inOut' }, T.dawnToDay - 0.8);
    ft('#tintDawn', { opacity: 0.2 }, { opacity: 0, duration: 1.6, ease: 'sine.inOut' }, T.dawnToDay - 0.8);
    ft('#skyDusk', { opacity: 0 }, { opacity: 1, duration: 1.8, ease: 'sine.inOut' }, T.dayToDusk - 0.9);
    ft('#tintDusk', { opacity: 0 }, { opacity: 0.2, duration: 1.8, ease: 'sine.inOut' }, T.dayToDusk - 0.9);
    ft('#skyNight', { opacity: 0 }, { opacity: 1, duration: 1.6, ease: 'sine.inOut' }, T.duskToNight - 0.8);
    ft('#tintDusk', { opacity: 0.2 }, { opacity: 0, duration: 1.6, ease: 'sine.inOut' }, T.duskToNight - 0.8);
    ft('#tintNight', { opacity: 0 }, { opacity: 0.42, duration: 1.6, ease: 'sine.inOut' }, T.duskToNight - 0.8);
    // sole: sorge, sale, tramonta; luna e stelle di notte
    st('#sun', { x: 170, y: 290 }, 0);
    ft('#sun', { x: 170, y: 290 }, { x: 320, y: 120, duration: Math.max(1, T.dawnToDay + 1), ease: 'sine.out' }, 0);
    ft('#sun', { x: 320, y: 120 }, { x: 810, y: 300, duration: Math.max(1, T.dayToDusk - T.dawnToDay), ease: 'sine.inOut' }, T.dawnToDay);
    ft('#sun', { x: 810, y: 300, opacity: 1 }, { x: 880, y: 520, opacity: 0, duration: 1.6, ease: 'sine.in' }, T.duskToNight - 0.8);
    st('#moon', { x: 830, y: 200 }, 0);
    ft('#moon', { opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1, duration: 1.4, ease: 'sine.out' }, T.duskToNight - 0.2);
    ft('#stars', { opacity: 0 }, { opacity: 1, duration: 1.4, ease: 'sine.inOut' }, T.duskToNight - 0.4);
    qa('.star').forEach(function (s, i) {
      var p = parseFloat(s.getAttribute('data-p')) || 0;
      yoyo(s, { opacity: 0.25 }, { opacity: 1 }, p, D, 0.9 + (i % 4) * 0.25);
    });
    // luci che si accendono al tramonto
    ft('.winlit', { opacity: 0 }, { opacity: 1, duration: 1.4, stagger: 0.06, ease: 'sine.inOut' }, T.dayToDusk + 0.4);
    ft('.lamp-glow', { opacity: 0 }, { opacity: 0.7, duration: 1.2, ease: 'sine.inOut' }, T.dayToDusk + 0.6);
    ft('.beam', { opacity: 0 }, { opacity: 0.5, duration: 1.2, ease: 'sine.inOut' }, T.dayToDusk + 0.6);
    ft('.twin', { fill: '#27425f' }, { fill: '#ffd45e', duration: 1.2, ease: 'sine.inOut' }, T.dayToDusk + 0.6);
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
    // TILO sulla diga di Melide: due passaggi a tempo
    st('#trainBg', { x: -900, y: 1418 }, 0);
    PLAN.train.forEach(function (t) {
      ft('#trainBg', { x: -900 }, { x: 1400, duration: 5.2, ease: 'none' }, t);
      st('#trainBg', { x: -900 }, t + 5.25);
    });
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
  })();

  /* ───────────── card: ingressi, uscite, tendina TILO ───────────── */
  var cards = PLAN.scenes.map(function (s) { return E('c' + s.i); });
  var czone = '#czone';
  st(czone, { transformOrigin: '450px 690px' }, 0);
  function showCard(c, at) { st(c, { autoAlpha: 1 }, at); }
  function hideCard(c, at) { st(c, { autoAlpha: 0, x: 0, y: 0, rotation: 0, rotationY: 0, scale: 1 }, at); }
  // il primo: già in pagina al frame 0 (la card è la miniatura)
  ft(cards[0], { scale: 0.94 }, { scale: 1, duration: 0.55, ease: 'back.out(1.8)' }, 0);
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

  /* ───────────── contenuto di ogni tipo di scena ───────────── */
  var B = {};

  B.hook = function (sc, card) {
    var id = sc.id, b = sc.beats, d = sc.data, t0 = sc.ready;
    var words = qa('#' + id + '-title .wd');
    ft(words, { y: 26, scale: 0.86 }, { y: 0, scale: 1, duration: 0.42, stagger: 0.055, ease: 'back.out(2.2)' }, t0);
    // onda sulle parole del titolo, a intervalli
    for (var k = 0, t = t0 + 1.7; t < sc.end - 0.8; k++, t += 2.1) {
      ft(words, { y: 0 }, { y: -9, duration: 0.24, stagger: 0.07, yoyo: true, repeat: 1, ease: 'sine.inOut' }, t);
    }
    var kick = E(id + '-kick'); if (kick) ft(kick, { opacity: 0, x: -20 }, { opacity: 1, x: 0, duration: 0.4, ease: 'power2.out' }, t0);
    var shine = E(id + '-shine');
    if (shine) {
      st(shine, { opacity: 1 }, 0);
      ft(shine, { x: -320 }, { x: 1000, duration: 0.95, ease: 'power2.inOut', repeat: Math.max(1, Math.ceil((sc.end - t0 - 0.4) / 1.9) - 1), repeatDelay: 0.95 }, t0 + 0.4);
    }
    for (var i = 0; i < d.n; i++) {
      var o = E(id + '-o' + i), ti = b.optIn[i];
      ft(o, { opacity: 0, x: 70, scale: 0.9 }, { opacity: 1, x: 0, scale: 1, duration: 0.5, ease: 'back.out(1.6)' }, ti);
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
    st(E(id + '-val'), { textContent: fmt(0, d.decimals) }, 0);
    counter(E(id + '-val'), c0, c1 - c0, 0, d.value, d.decimals);
    ft(E(id + '-line'), { scaleX: 0 }, { scaleX: 1, duration: 0.6, ease: 'power3.out' }, c1);
    ft(E(id + '-unit'), { y: 0, scale: 1 }, { y: -10, scale: 1.15, duration: 0.18, yoyo: true, repeat: 1, ease: 'power2.out' }, c1);
    if (b.note) ft(E(id + '-note'), { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.5, ease: 'power2.out' }, b.note);
    // anelli che si espandono dal numero, a ripetizione
    ping(E(id + '-ring'), c1, sc.end, 1.4, { scale: 0.62, opacity: 0.7 }, { scale: 1.6, opacity: 0 });
    ping(E(id + '-ring2'), c1 + 0.7, sc.end, 1.4, { scale: 0.62, opacity: 0.5 }, { scale: 1.6, opacity: 0 });
    var sp = [[96, 170], [640, 160], [600, 400], [130, 392]];
    sp.forEach(function (p, i) { popSpark(mkSpark(card, p[0], p[1], ['#fbbf24', '#8f7dff', '#34d399', '#f472b6'][i], 34), c1 + 0.1 + i * 0.16, 0.8); });
    for (var t = c1 + 1.6; t < sc.end - 0.6; t += 1.9) sp.forEach(function (p, i) { popSpark(mkSpark(card, p[0] + (i % 2 ? 12 : -12), p[1] + 8, ['#fbbf24', '#8f7dff', '#34d399', '#f472b6'][i], 30), t + i * 0.28, 0.7); });
  };

  B.compare = function (sc, card) {
    var id = sc.id, b = sc.beats, d = sc.data, t0 = sc.ready;
    var kick = E(id + '-kick'); if (kick) ft(kick, { opacity: 0, x: -20 }, { opacity: 1, x: 0, duration: 0.4, ease: 'power2.out' }, t0);
    var T = [b.left, b.right];
    for (var i = 0; i < 2; i++) {
      var bar = E(id + '-bar' + i), val = E(id + '-val' + i), cv = val.querySelector('.cv'), h = parseFloat(bar.style.height), at = T[i];
      ft(bar, { scaleY: 0 }, { scaleY: 1, duration: b.dur, ease: 'power3.out' }, at);
      ft(val, { opacity: 0, y: h }, { opacity: 1, y: 0, duration: b.dur, ease: 'power3.out' }, at);
      st(cv, { textContent: fmt(0, d.decimals[i]) }, 0);
      counter(cv, at, b.dur, 0, d.values[i], d.decimals[i]);
      ft(E(id + '-lbl' + i), { opacity: 0, y: 22 }, { opacity: 1, y: 0, duration: 0.45, ease: 'power2.out' }, at + 0.15);
      var nt = E(id + '-note' + i); if (nt) ft(nt, { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.45, ease: 'power2.out' }, at + 0.4);
    }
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
    st(E(id + '-n'), { textContent: '0' }, 0);
    counter(E(id + '-n'), a0, a1 - a0, 0, d.value, 0, function (x) { return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; });
    // la perla bianca segue l'arco e poi gira all'infinito (finito: ripetuta fino a fine scena)
    st(E(id + '-orb'), { svgOrigin: '0 0', rotation: 0 }, 0);
    ft(E(id + '-orb'), { rotation: 0 }, { rotation: d.value * 3.6, duration: a1 - a0, ease: 'power3.inOut' }, a0);
    var n = Math.max(1, Math.ceil((sc.end - a1) / 2.6));
    ft(E(id + '-orb'), { rotation: d.value * 3.6 }, { rotation: d.value * 3.6 + 360, duration: 2.6, repeat: n, ease: 'none' }, a1);
    var rest = E(id + '-rest'); if (rest) ft(rest, { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.5, ease: 'power2.out' }, b.rest);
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
    st(day, { textContent: '1' }, 0);
    var n = Math.ceil((b.roll[1] - b.roll[0]) / STEP);
    for (var k = 0; k <= n; k++) { var x = k / n; st(day, { textContent: String(1 + Math.round((dn - 1) * (1 - Math.pow(1 - x, 3)))) }, b.roll[0] + k * (b.roll[1] - b.roll[0]) / n); }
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
    ft(paper, { opacity: 0, y: 110, rotation: 5 }, { opacity: 1, y: 0, rotation: 0, duration: 0.6, ease: 'back.out(1.4)' }, sc.ready);
    ft(E(id + '-rule'), { scaleX: 0 }, { scaleX: 1, duration: 0.6, ease: 'power3.out' }, b.rule);
    for (var i = 0; i < n; i++) {
      var l = E(id + '-l' + i), t = b.lines[i], hl = E(id + '-hl' + i);
      ft(l, { opacity: 0, x: -26 }, { opacity: 1, x: 0, duration: 0.5, ease: 'power2.out' }, t);
      ft(hl, { scaleX: 0, opacity: 0.85 }, { scaleX: 1, duration: 0.5, ease: 'power2.out' }, t + 0.35);
      ft(hl, { opacity: 0.85 }, { opacity: 0, duration: 0.5 }, t + 1.0);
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
    var id = sc.id, b = sc.beats, n = sc.data.n;
    ft(E(id + '-kick'), { opacity: 0, x: -20 }, { opacity: 1, x: 0, duration: 0.4, ease: 'power2.out' }, sc.ready);
    for (var i = 0; i < n; i++) {
      var r = E(id + '-r' + i), t = b.rows[i], nb = E(id + '-n' + i);
      ft(r, { opacity: 0, x: 140, scale: 0.9 }, { opacity: 1, x: 0, scale: 1, duration: 0.55, ease: 'back.out(1.5)' }, t);
      ft(nb, { scale: 0.2, rotation: -120 }, { scale: 1, rotation: 0, duration: 0.5, ease: 'back.out(2.4)' }, t + 0.08);
      if (i !== 0) { yoyo(r, { rotation: 0 }, { rotation: (i % 2 ? 0.9 : -0.9) }, t + 1.0 + i * 0.11, sc.end, 0.7); }
    }
    // la prima posizione: corona, pulsazione, scintillio e coriandoli nella card
    var first = E(id + '-r0'), tw = b.win, crown = E(id + '-crown');
    ft(crown, { opacity: 0, y: -120, rotation: -40 }, { opacity: 1, y: 0, rotation: -16, duration: 0.8, ease: 'bounce.out' }, tw + 0.3);
    yoyo(crown, { rotation: -16 }, { rotation: -6 }, tw + 1.2, sc.end, 0.4);
    ft(first, { scale: 1 }, { scale: 1.035, duration: 0.14, yoyo: true, repeat: 1, ease: 'power2.out' }, tw + 0.2);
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
    PLAN.confetti.forEach(function (c, i) {
      var el = document.createElement('i');
      el.style.cssText = 'left:' + c.x + 'px;width:' + c.w + 'px;height:' + c.h + 'px;background:' + c.color + ';border-radius:' + (c.round ? '50%' : '3px');
      cf.appendChild(el);
      var t0 = a + c.delay;
      var dur = c.dur, loops = Math.max(0, Math.ceil((TOTAL - t0) / dur) - 1);
      ft(el, { y: -60, rotation: 0, opacity: 1, x: 0 }, { y: 1990, rotation: c.rot, x: c.sway, opacity: 1, duration: dur, repeat: Math.min(loops, 3), ease: 'none' }, t0);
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
  tl.seek(0);
}());
