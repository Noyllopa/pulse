/**
 * 为视频播放器添加横滑调整进度、画质切换、倍速菜单和全屏方向处理。
 *
 * 进度和画质通过 video.js 接口设置，不模拟点击，也不重复创建站点已有的控制层。
 * 纵向手势仍用于页面滚动。看图器中的普通视频可以横滑调整进度，
 * live 图和动图的横滑仍用于翻页。按下播放器时，将视频宽高比传给原生，
 * 用于确定全屏方向。
 */
(function () {
  if (!document.documentElement) return;
  if (window.__bwSeekReady) return;
  window.__bwSeekReady = true;

  var FULL_SWIPE_SECONDS = 60;   // 横向拖过整个播放器宽度时调整 60 秒
  var START_THRESHOLD = 10;      // 横向位移超过此值才识别为拖动，避免拦截点击

  function secondsPerPx(host) {
    var w = host.getBoundingClientRect().width || 1;
    return FULL_SWIPE_SECONDS / w;
  }

  function isProgressBar(target) {
    var n = target;
    for (var d = 0; n && d < 5; n = n.parentElement, d++) {
      var c = String(n.className || '');
      if (/progress|seek|vjs-slider/i.test(c)) return true;
    }
    return false;
  }

  function videoOf(host) {
    return host.querySelector('video') || host;
  }

  /* 只处理 .mwb-layer 播放浮层和 .pswp 看图器。
     信息流中的视频缩略图使用其他节点，不应绑定进度手势或修改触摸行为。 */
  function seekable(host) {
    /* .bw-gbar 是看图器中复用站点样式的控件容器，不是播放器，不能重复绑定。 */
    if (host.classList && host.classList.contains('bw-gbar')) return false;
    return !!(host.closest && host.closest('.mwb-layer, .pswp'));
  }

  /* 看图器也用横滑翻页。live 图和动图交给翻页，普通视频用于调整进度；
     媒体类型尚未确定时不拦截手势。 */
  function inGallery(el) {
    return !!(el.closest && el.closest('.pswp'));
  }

  /* 拖动时显示目标时间和进度，样式定义在 theme.js */
  var hud = null, hudTimer = null;

  /* 全屏时只显示全屏元素的子树，因此提示必须挂载到全屏元素内部。 */
  function hudHost() {
    return document.fullscreenElement || document.webkitFullscreenElement ||
      document.documentElement;
  }

  function ensureHud() {
    var host = hudHost();
    if (hud && hud.isConnected && hud.parentElement === host) return hud;
    if (!hud) {
      hud = document.createElement('div');
      hud.id = 'bw-scrub';
      hud.innerHTML = '<div class="t"></div><div class="bar"><i></i></div>';
    }
    host.appendChild(hud);
    return hud;
  }

  function pad(n) {
    return n < 10 ? '0' + n : '' + n;
  }

  function fmt(t) {
    t = Math.max(0, Math.floor(t));
    var s = t % 60, m = Math.floor(t / 60), h = Math.floor(m / 60);
    return h ? h + ':' + pad(m % 60) + ':' + pad(s) : m + ':' + pad(s);
  }

  var raf = window.requestAnimationFrame
    ? function (fn) { return window.requestAnimationFrame(fn); }
    : function (fn) { return setTimeout(fn, 16); };
  var caf = window.cancelAnimationFrame
    ? function (id) { window.cancelAnimationFrame(id); }
    : function (id) { clearTimeout(id); };

  function showHud(host, target, dur, hold, rect) {
    var el = ensureHud(), r = rect || host.getBoundingClientRect();
    var left = Math.round(r.left + r.width / 2) + 'px', top = Math.round(r.top + r.height / 2) + 'px';
    var posKey = left + ',' + top;
    if (el.__bwPosKey !== posKey) {
      el.__bwPosKey = posKey;
      el.style.left = left;
      el.style.top = top;
    }
    if (!el.__tEl) {
      el.__tEl = el.querySelector('.t');
      el.__barEl = el.querySelector('.bar i');
    }
    var html = fmt(target) + ' <em>/ ' + fmt(dur) + '</em>';
    if (el.__bwHtml !== html && el.__tEl) {
      el.__bwHtml = html;
      el.__tEl.innerHTML = html;
    }
    var bw = (dur > 0 ? Math.min(100, Math.round(target / dur * 1000) / 10) : 0) + '%';
    if (el.__bwBarW !== bw && el.__barEl) {
      el.__bwBarW = bw;
      el.__barEl.style.width = bw;
    }
    el.classList.add('on');
    clearTimeout(hudTimer);
    /* hold=true 用于按住拖动期间：保持显示，松手后由调用方重新计时隐藏 */
    if (!hold) hudTimer = setTimeout(function () { el.classList.remove('on'); }, 700);
  }

  /* 统一处理站点播放器和看图器的进度条拖动。
     拖动过程中根据手指位置更新播放时间、进度条和提示，松手后短暂保留提示。
     监听放在 document 的捕获阶段，确保手指移出进度条后仍能继续处理。 */
  var pdrag = null, pdragSeq = 0, swallowClickUntil = 0;

  function progressContext(target) {
    if (!target || !target.closest) return null;
    var pc = target.closest('.vjs-progress-control');
    if (!pc) return null;
    var root = pc.closest('.mwb-layer, .pswp');
    if (!root) return null;
    var rr = root.getBoundingClientRect();
    if (rr.width < 40 || rr.height < 40) return null;
    var pr = pc.getBoundingClientRect();
    if (pr.width < 40 || pr.height < 1) return null;
    var gallery = !!pc.closest('.pswp');
    var video = gallery ? galVideo(root) : root.querySelector('video');
    if (!video || !canSeek(video, gallery)) return null;
    var holder = pc.querySelector('.vjs-progress-holder') || pc;
    var hr = holder.getBoundingClientRect();
    if (hr.width < 20) return null;
    var box = pc.closest('.video-js') || root;
    return {
      pc: pc, holder: holder, root: root, video: video,
      hleft: hr.left, hw: hr.width, hudRect: rr,
      pl: holder.querySelector('.vjs-play-progress'),
      ct: box.querySelector('.vjs-current-time-display'),
      pv: pc.closest('.video-js'),
      seekRaf: 0, onTimeUpdate: null
    };
  }

  /* 更新已有文本节点的内容，保持站点时间节点的 DOM 结构不变。 */
  function setTimeText(el, text) {
    if (!el) return;
    var node = el.firstChild;
    if (node && node.nodeType === 3) {
      if (node.nodeValue !== text) node.nodeValue = text;
    } else {
      el.textContent = text;
    }
  }

  function setAttrIfDiff(el, name, val) {
    if (el.getAttribute(name) !== val) el.setAttribute(name, val);
  }

  function paintProgressDrag(d) {
    var dur = d.video.duration;
    if (!(dur > 0) || !isFinite(dur)) return;
    var pct = Math.max(0, Math.min(100, d.target / dur * 100));
    if (d.pl) {
      var pw = pct.toFixed(2) + '%';
      if (d.pl.style.width !== pw) d.pl.style.width = pw;
    }
    setAttrIfDiff(d.holder, 'aria-valuenow', pct.toFixed(2));
    setAttrIfDiff(d.holder, 'aria-valuetext', fmt(d.target) + '/' + fmt(dur));
    setTimeText(d.ct, fmt(d.target));
    if (d.pv && d.pv.classList.contains('vjs-user-inactive')) {
      d.pv.classList.remove('vjs-user-inactive');
      d.pv.classList.add('vjs-user-active');
    }
  }

  /* 播放器在 timeupdate 中会按实际播放位置回写进度，拖动期间用监听同步回目标位置，
     替代逐帧无条件重绘；一次拖动只在时间推进或手指移动时更新界面。 */
  function flushDragSeek(d) {
    if (d.seekRaf) { try { caf(d.seekRaf); } catch (e) { /* 忽略 */ } d.seekRaf = 0; }
    if (d.target == null) return;
    try {
      if (Math.abs((d.video.currentTime || 0) - d.target) > 0.01) d.video.currentTime = d.target;
    } catch (e) { /* 忽略处理失败 */ }
  }

  function applyDragTarget(d, clientX, immediate) {
    var dur = d.video.duration;
    if (!(dur > 0) || !isFinite(dur)) return;
    var ratio = Math.max(0, Math.min(1, (clientX - d.hleft) / Math.max(1, d.hw)));
    d.target = Math.max(0, Math.min(Math.max(0, dur - 0.05), ratio * dur));
    /* 界面立即跟手，解码器 seek 合并到每帧最多一次 */
    paintProgressDrag(d);
    showHud(d.root, d.target, dur, true, d.hudRect);
    d.shown = d.target;
    if (immediate) {
      flushDragSeek(d);
      return;
    }
    if (!d.seekRaf) {
      d.seekRaf = raf(function () {
        d.seekRaf = 0;
        if (pdrag === d) {
          flushDragSeek(d);
          if (d.target != null) paintProgressDrag(d);
        }
      });
    }
  }

  function onDragMove(e) {
    if (!pdrag) return;
    if (e.pointerId != null && pdrag.pointerId != null && e.pointerId !== pdrag.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    applyDragTarget(pdrag, e.clientX, false);
  }

  function finishProgressDrag(e, canceled) {
    if (!pdrag) return;
    if (e && e.pointerId != null && pdrag.pointerId != null && e.pointerId !== pdrag.pointerId) return;
    var d = pdrag;
    pdrag = null;
    flushDragSeek(d);
    if (d.video && d.onTimeUpdate) {
      try { d.video.removeEventListener('timeupdate', d.onTimeUpdate); } catch (err) { /* 忽略 */ }
      d.onTimeUpdate = null;
    }
    try { window.removeEventListener('pointermove', onDragMove, true); } catch (err) { /* 忽略处理失败 */ }
    try { window.removeEventListener('pointerup', onDragEnd, true); } catch (err) { /* 忽略处理失败 */ }
    try { window.removeEventListener('pointercancel', onDragCancel, true); } catch (err) { /* 忽略处理失败 */ }
    try {
      if (d.pc.releasePointerCapture && d.pointerId != null) d.pc.releasePointerCapture(d.pointerId);
    } catch (err) { /* 忽略处理失败 */ }
    if (d.target != null) paintProgressDrag(d);
    clearTimeout(hudTimer);
    hudTimer = setTimeout(function () { if (hud) hud.classList.remove('on'); }, canceled ? 200 : 650);
    swallowClickUntil = Date.now() + 400;
    if (e) {
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    }
  }

  function onDragEnd(e) { finishProgressDrag(e, false); }
  function onDragCancel(e) { finishProgressDrag(e, true); }

  document.addEventListener('pointerdown', function (e) {
    if (pdrag) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    var d = progressContext(e.target);
    if (!d) return;
    var dur = d.video.duration;
    if (!(dur > 0) || !isFinite(dur)) return;
    d.pointerId = e.pointerId;
    d.target = d.video.currentTime || 0;
    d.gen = ++pdragSeq;
    d.shown = -1;
    pdrag = d;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    try {
      if (d.pc.setPointerCapture && e.pointerId != null) d.pc.setPointerCapture(e.pointerId);
    } catch (err) { /* 忽略处理失败 */ }
    try {
      window.addEventListener('pointermove', onDragMove, {capture: true, passive: false});
      window.addEventListener('pointerup', onDragEnd, true);
      window.addEventListener('pointercancel', onDragCancel, true);
    } catch (err) { /* 忽略处理失败 */ }
    applyDragTarget(d, e.clientX, true);
    d.onTimeUpdate = function () {
      if (!pdrag || pdrag.gen !== d.gen) return;
      paintProgressDrag(d);
      if (hud && !hud.classList.contains('on')) hud.classList.add('on');
    };
    try { d.video.addEventListener('timeupdate', d.onTimeUpdate); } catch (err) { /* 忽略处理失败 */ }
  }, {capture: true, passive: false});

  /* 拖动结束后的兼容点击不再交给站点进度条处理，避免按松手位置再跳一次 */
  document.addEventListener('click', function (e) {
    if (Date.now() > swallowClickUntil) return;
    var t = e.target;
    if (t && t.closest && t.closest('.vjs-progress-control')) {
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      swallowClickUntil = 0;
    }
  }, true);

  /* 打开视频时通过 video.js 接口切换到最高画质，不模拟点击，也不展开画质菜单。
     切换时保留播放进度和暂停状态，并通过 qualityChange 让站点更新标签与选中状态。
     画质高低按 qualityList[].sign 判断，数值越大，画质越高。 */
  var Q_TRIES = 5;      // 播放器组件异步创建，读取失败时进行有限次重试
  var Q_EVERY = 400;

  function playerOf(host) {
    if (!window.videojs) return null;
    var el = (host.classList && host.classList.contains('video-js'))
      ? host : host.querySelector('.video-js');
    if (!el) return null;
    try { return window.videojs(el) || null; } catch (e) { return null; }
  }

  /** 组件树里的 QualityButton 及其菜单下的档位项 */
  function qualityCtl(player) {
    var btn = null;
    (function walk(c) {
      if (btn) return;
      var n = null;
      try { n = typeof c.name === 'function' ? c.name() : null; } catch (e) { /* 忽略处理失败 */ }
      if (n === 'QualityButton') { btn = c; return; }
      (c.children_ || []).forEach(walk);
    })(player);
    if (!btn) return null;
    var items = [];
    (btn.children_ || []).forEach(function (k) {
      if (k.el_ && k.el_.classList && k.el_.classList.contains('vjs-menu')) {
        items = k.children_ || [];
      }
    });
    return {btn: btn, items: items};
  }

  /** {top, atTop}：top = 应切换到的项；atTop = 已经在最高档 */
  function readQuality(ctl) {
    var list = (ctl.btn.options_ && ctl.btn.options_.qualityList) || [];
    var topSrc = null, topSign = -1, i;
    for (i = 0; i < list.length; i++) {
      var q = list[i];
      if (q && q.src && (q.sign || 0) > topSign) { topSign = q.sign || 0; topSrc = q.src; }
    }
    if (!topSrc) return {top: null, atTop: false};
    var out = null, selSrc = null;
    for (i = 0; i < ctl.items.length; i++) {
      var mi = ctl.items[i];
      var o = mi.options || mi.options_;
      if (!o || !o.src) continue;
      if (mi.el_ && mi.el_.classList.contains('vjs-selected')) selSrc = o.src;
      if (o.src === topSrc) out = {item: mi, opt: o};
    }
    if (!out) return {top: null, atTop: false};
    return out.opt.src === selSrc ? {top: null, atTop: true} : {top: out, atTop: false};
  }

  /** 站点自身的切档流程，按原顺序执行：不丢失进度与播放状态，也不操作弹层 */
  function applyQuality(player, ctl, out) {
    var keep = player.currentTime();
    var wasPaused = player.paused();
    player.src({src: out.opt.src, type: 'video/mp4'});
    player.load();
    if (!wasPaused) player.play();
    player.currentTime(keep);
    out.item.addClass('vjs-selected');            // 站点在 handleClick 里就是这一句
    player.trigger('qualityChange', out.opt);     // 标签/其余项的选中态交回站点
  }

  function raiseQuality(host) {
    /* 按视频源地址记录处理状态，因为站点会复用 .mwb-layer 节点播放下一条视频。
       同时记录当前视频的全部画质地址，避免用户手动降低画质后又被自动切回最高画质。
       当前地址不在记录中时，说明已经切换视频，需要重新建立记录。 */
    var root = (host.closest && host.closest('.mwb-layer, .pswp')) || host;
    var vd = root.querySelector ? root.querySelector('video') : null;
    var key = vd ? (vd.currentSrc || vd.src || '') : '';
    var seen = root.__bwQSeen;
    if (seen && seen.indexOf(key) >= 0) return;
    seen = root.__bwQSeen = [key];
    /* 换源后旧的重试定时器不得再改动新视频 */
    var run = root.__bwQRun = {};
    var tries = 0;
    (function step() {
      if (root.__bwQRun !== run) return;
      var player = playerOf(host);
      var ctl = player ? qualityCtl(player) : null;
      var r = ctl ? readQuality(ctl) : {top: null, atTop: false};
      /* 先记录全部画质地址，再判断是否切换。这样即使用户从最高画质手动降低，
         新地址也已在记录中，不会被误认为下一条视频。 */
      if (ctl) {
        var list = (ctl.btn.options_ && ctl.btn.options_.qualityList) || [];
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].src && seen.indexOf(list[i].src) < 0) seen.push(list[i].src);
        }
      }
      if (r.atTop) return;
      if (!r.top) {                              // 组件树还没建好:再等一拍
        if (++tries < Q_TRIES && root.__bwQRun === run) setTimeout(step, Q_EVERY);
        return;                                  // 等不到就不管这条片子
      }
      try {
        applyQuality(player, ctl, r.top);
        markQuality(host);
      } catch (e) { /* 忽略处理失败 */ }
    })();
  }

  /* 画质菜单会随站点重建，当前项的选中类可能丢失。
     打开菜单或自动切换画质后，根据按钮文字恢复选中类和 aria-checked。
     不调用 video.js 的 selected()，避免再次触发视频源切换。 */
  function markQuality(host) {
    var btn = host.querySelector ? host.querySelector('.mwb-quality-button') : null;
    if (!btn && host.classList && host.classList.contains('mwb-quality-button')) btn = host;
    if (!btn) return;
    var val = btn.querySelector('.mwb-quality-button-value');
    var cur = (val ? val.innerText : '').replace(/\s+/g, '');
    if (!cur) return;
    var items = btn.querySelectorAll('.vjs-menu-item');
    for (var i = 0; i < items.length; i++) {
      var t = items[i].querySelector('.vjs-menu-item-text') || items[i];
      var on = (t.innerText || '').replace(/\s+/g, '') === cur;
      items[i].classList.toggle('vjs-selected', on);
      items[i].setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }

  /* 在画质按钮左侧添加倍速菜单，复用 video.js 的类名和站点样式。
     菜单展开状态使用独立的 bw-speed-open，避免影响站点的画质菜单。
     倍速通过 player.playbackRate() 设置；无法取得播放器时，直接设置 video.playbackRate。 */
  var RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

  /* 按钮在默认速度下显示“倍速”，调整后显示当前倍速。菜单始终显示具体数值。 */
  function speedLabel(r) {
    return r === 1 ? '倍速' : String(r) + 'x';
  }

  function rateText(r) {
    return String(r) + 'x';
  }

  function ctlBarOf(host) {
    var q = host.querySelector ? host.querySelector('.mwb-quality-button') : null;
    if (!q && host.classList && host.classList.contains('mwb-quality-button')) q = host;
    return q && q.parentElement ? q.parentElement : null;
  }

  function videoElOf(host) {
    var v = host.querySelector ? host.querySelector('video') : null;
    if (!v && host.tagName === 'VIDEO') v = host;
    return v;
  }

  function speedOf(host) {
    var v = videoElOf(host);
    if (typeof host.__bwSpeed === 'number') return host.__bwSpeed;
    if (v && isFinite(v.playbackRate) && v.playbackRate !== 1) return v.playbackRate;
    return typeof window.__bwSpeedPref === 'number' ? window.__bwSpeedPref : 1;
  }

  function paintSpeed(el, r) {
    if (!el) return;
    var box = el.querySelector('.bw-speed-value');
    var label = speedLabel(r);
    if (box && box.textContent !== label) box.textContent = label;
    [].forEach.call(el.querySelectorAll('.vjs-menu-item'), function (li) {
      var on = parseFloat(li.getAttribute('data-bw-speed')) === r;
      li.classList.toggle('vjs-selected', on);
      var aria = on ? 'true' : 'false';
      if (li.getAttribute('aria-checked') !== aria) li.setAttribute('aria-checked', aria);
    });
  }

  /** 在 .bw-speed 中创建倍速菜单，具体读写由传入的 api 完成 */
  function mountSpeed(el, api) {
    if (el.querySelector('.vjs-menu')) return el;      // 装过了
    el.classList.add('vjs-menu-button', 'vjs-menu-button-popup', 'vjs-control');
    el.innerHTML = '<span class="bw-speed-value"></span>' +
      '<div class="vjs-menu"><ul class="vjs-menu-content" role="menu"></ul></div>';
    var ul = el.querySelector('.vjs-menu-content');
    RATES.forEach(function (r) {
      var li = document.createElement('li');
      li.className = 'vjs-menu-item';
      li.setAttribute('role', 'menuitemradio');
      li.setAttribute('tabindex', '-1');
      li.setAttribute('data-bw-speed', String(r));
      li.innerHTML = '<span class="vjs-menu-item-text"></span>';
      li.firstChild.textContent = rateText(r);
      ul.appendChild(li);
    });
    el.addEventListener('click', function (e) {
      var li = e.target.closest ? e.target.closest('.vjs-menu-item') : null;
      if (li && el.contains(li)) {
        api.set(parseFloat(li.getAttribute('data-bw-speed')));
        el.classList.remove('bw-speed-open');
      } else {
        el.classList.toggle('bw-speed-open');
      }
      e.preventDefault();
      e.stopPropagation();
    });
    return el;
  }

  function setSpeed(host, r, remember) {
    if (!(r > 0)) return;
    host.__bwSpeed = r;
    if (remember) window.__bwSpeedPref = r;   // 同一会话里后续打开的播放器跟着走
    var player = playerOf(host);
    var v = videoElOf(host);
    try {
      if (player && player.playbackRate) player.playbackRate(r);
      else if (v) v.playbackRate = r;
    } catch (e) {
      if (v) v.playbackRate = r;
    }
    if (v && v.playbackRate !== r) { try { v.playbackRate = r; } catch (e) { /* 忽略处理失败 */ } }
    paintSpeed(host.__bwSpeedEl, r);
  }

  function buildSpeed(host) {
    var bar = ctlBarOf(host);
    if (!bar) return false;
    var el = bar.querySelector('.bw-speed');
    if (el && el.isConnected) { host.__bwSpeedEl = el; return true; }
    el = document.createElement('div');
    el.className = 'bw-speed';
    mountSpeed(el, { set: function (r) { setSpeed(host, r, true); } });
    bar.insertBefore(el, bar.querySelector('.mwb-quality-button'));
    host.__bwSpeedEl = el;
    paintSpeed(el, speedOf(host));
    // 点击其他位置时收起菜单。宿主只绑定一次，回调内动态读取当前倍速节点。
    if (!host.__bwSpeedDismissBound) {
      host.__bwSpeedDismissBound = true;
      host.addEventListener('pointerdown', function (e) {
        var cur = host.__bwSpeedEl;
        if (!cur || !cur.isConnected || !cur.classList.contains('bw-speed-open')) return;
        if (cur.contains(e.target)) return;
        cur.classList.remove('bw-speed-open');
      }, true);
    }
    return true;
  }

  /* 控制条和画质按钮异步创建，使用与 raiseQuality 相同的重试间隔 */
  function ensureSpeed(host) {
    if (!host || !host.isConnected) return;
    if (host.__bwSpeedEl && host.__bwSpeedEl.isConnected) return;
    if (buildSpeed(host)) { host.__bwSpeedTry = 0; return; }
    host.__bwSpeedTry = host.__bwSpeedTry || 0;
    if (++host.__bwSpeedTry < Q_TRIES * 2) {
      var token = {};
      host.__bwSpeedToken = token;
      setTimeout(function () {
        if (host.__bwSpeedToken === token && host.isConnected) ensureSpeed(host);
      }, Q_EVERY);
    }
  }

  /* 为看图器中的普通视频创建控制条。
     看图器使用未包装的 <video>，浏览器原生控件又无法复用站点样式，因此这里按照
     video.js 的类名结构创建播放、静音、时间、进度、倍速和全屏控件。
     样式由站点已有 CSS 提供，本脚本只处理位置和行为。live 图和动图不创建控制条。 */
  /* 媒体类型统一由 clip_kind.js 判断。脚本未注入时按普通视频处理。 */
  function clipKind(v) {
    return window.BwClip && window.BwClip.kindOf ? window.BwClip.kindOf(v) : 'video';
  }

  /* 只有时长有效的普通视频可以调整进度。
     看图器中的 live 图和动图保留横滑翻页，不按视频时长推断类型。 */
  function canSeek(video, gallery) {
    if (!video || !isFinite(video.duration) || video.duration <= 0) return false;
    return !gallery || clipKind(video) === 'video';
  }

  function liveRoot() {
    var p = null;
    [].forEach.call(document.querySelectorAll('.pswp'), function (k) {
      if (k.getBoundingClientRect().width > 0) p = p || k;
    });
    return p;
  }

  /* 只处理视口内且已确认是普通视频的元素。
     媒体类型尚未确定时不创建控制条，避免动图短暂显示控件。 */
  function galVideo(p) {
    var vs = p.querySelectorAll('video');
    for (var i = 0; i < vs.length; i++) {
      var r = vs[i].getBoundingClientRect();
      if (r.width < 40 || r.right < 20 || r.left > innerWidth - 20) continue;
      if (clipKind(vs[i]) !== 'video') continue;
      return vs[i];
    }
    return null;
  }

  /* 全局只注册一套看图器事件监听，再通过 galCur 转发给当前控制条，
     避免图库重建后累积监听和旧节点引用。 */
  var galCur = null;

  function watchGalleryGlobals() {
    if (watchGalleryGlobals.bound) return;
    watchGalleryGlobals.bound = true;
    document.addEventListener('fullscreenchange', function () {
      if (galCur && galCur.bar && galCur.bar.__fsSync) galCur.bar.__fsSync();
    });
  }

  function buildGalBar() {
    var p = liveRoot();
    if (!p) return;
    var bar = null;
    for (var i = 0; i < p.children.length; i++) {
      if (p.children[i].classList.contains('bw-gbar')) bar = p.children[i];
    }
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'video-js bw-gbar vjs-controls-enabled vjs-has-started vjs-user-active vjs-paused';
      bar.innerHTML =
        '<div class="vjs-control-bar">' +
          '<button type="button" class="vjs-play-control vjs-control vjs-button" tabindex="0">' +
            '<span class="vjs-icon-placeholder"></span><span class="vjs-control-text">播放</span></button>' +
          '<button type="button" class="vjs-mute-control vjs-control vjs-button vjs-vol-3" tabindex="0">' +
            '<span class="vjs-icon-placeholder"></span><span class="vjs-control-text">静音</span></button>' +
          '<div class="vjs-current-time vjs-time-control vjs-control">' +
            '<span class="vjs-current-time-display">0:00</span></div>' +
          '<div class="vjs-time-control vjs-time-divider"><div><span>/</span></div></div>' +
          '<div class="vjs-duration vjs-time-control vjs-control">' +
            '<span class="vjs-duration-display">0:00</span></div>' +
          '<div class="vjs-progress-control vjs-control"><div class="vjs-progress-holder vjs-slider">' +
            '<div class="vjs-load-progress"></div>' +
            '<div class="vjs-play-progress"><div class="vjs-slider-handle"></div></div>' +
          '</div></div>' +
          '<div class="bw-speed"></div>' +
          '<button type="button" class="vjs-fullscreen-control vjs-control vjs-button" tabindex="0">' +
            '<span class="vjs-icon-placeholder"></span><span class="vjs-control-text">全屏</span></button>' +
        '</div>';
      p.appendChild(bar);
      /* 站点会为全屏 .video-js 设置铺满屏幕的样式。
         使用内联 !important 覆盖这些规则，防止控制条占满全屏并拦截点击。 */
      bar.style.setProperty('height', '36px', 'important');
      bar.style.setProperty('top', 'auto', 'important');
      wireGalBar(p, bar);
    }
    galCur = {p: p, bar: bar};
    syncGalBar(p, bar);
  }

  function wireGalBar(p, bar) {
    var cur = null;
    var pb = bar.querySelector('.vjs-play-control');
    var muteBtn = bar.querySelector('.vjs-mute-control');
    var fsBtn = bar.querySelector('.vjs-fullscreen-control');
    var curTimeEl = bar.querySelector('.vjs-current-time-display');
    var durEl = bar.querySelector('.vjs-duration-display');
    var pl = bar.querySelector('.vjs-play-progress');
    var ld = bar.querySelector('.vjs-load-progress');
    function v() { return cur; }
    function putTime(el, text) {
      if (!el) return;
      var n = el.firstChild;
      if (n && n.nodeType === 3) {
        if (n.nodeValue !== text) n.nodeValue = text;
      } else if (el.textContent !== text) {
        el.textContent = text;
      }
    }
    function onTime() { paint(); }
    function onState() { state(); }
    function unbindVideo(vid) {
      if (!vid) return;
      try {
        vid.removeEventListener('timeupdate', onTime);
        vid.removeEventListener('durationchange', onTime);
        vid.removeEventListener('progress', onTime);
        vid.removeEventListener('ratechange', onTime);
        vid.removeEventListener('play', onState);
        vid.removeEventListener('pause', onState);
        vid.removeEventListener('ended', onState);
        vid.removeEventListener('volumechange', onState);
      } catch (e) { /* 忽略处理失败 */ }
    }
    bar.__bind = function (vid) {
      if (cur === vid) return;
      unbindVideo(cur);
      cur = vid;
      wake();
      /* 切换到预加载的视频时，重新应用当前看图器记录的倍速。
         这些视频可能不会再次触发 loadedmetadata。 */
      if (vid && typeof window.__bwSpeedPref === 'number' && vid.playbackRate !== window.__bwSpeedPref) {
        try { vid.playbackRate = window.__bwSpeedPref; } catch (e) { /* 忽略处理失败 */ }
      }
      if (!vid) return;
      vid.addEventListener('timeupdate', onTime);
      vid.addEventListener('durationchange', onTime);
      vid.addEventListener('progress', onTime);
      vid.addEventListener('ratechange', onTime);
      vid.addEventListener('play', onState);
      vid.addEventListener('pause', onState);
      vid.addEventListener('ended', onState);
      vid.addEventListener('volumechange', onState);
    };
    function state() {
      var x = v();
      if (!x) return;
      bar.classList.toggle('vjs-playing', !x.paused);
      bar.classList.toggle('vjs-paused', !!x.paused);
      bar.classList.toggle('vjs-ended', !!x.ended);
      // 站点控件条在暂停时保持显示（其规则依赖 vjs-playing），暂停时恢复控件条显示
      if (x.paused) wake();
      // 播放按钮使用自身的 vjs-playing 类切换图标
      if (pb) pb.classList.toggle('vjs-playing', !x.paused);
      if (muteBtn) {
        muteBtn.classList.toggle('vjs-vol-0', !!x.muted || x.volume === 0);
        muteBtn.classList.toggle('vjs-vol-3', !(x.muted || x.volume === 0));
      }
      paint();
    }
    function paint() {
      var x = v();
      if (!x) return;
      var dur = isFinite(x.duration) ? x.duration : 0;
      putTime(curTimeEl, fmt(x.currentTime || 0));
      putTime(durEl, fmt(dur));
      if (pl) {
        var pw = (dur > 0 ? Math.min(100, (x.currentTime || 0) / dur * 100) : 0) + '%';
        if (pl.style.width !== pw) pl.style.width = pw;
      }
      try {
        if (ld && x.buffered.length && dur > 0) {
          var lw = Math.min(100, x.buffered.end(x.buffered.length - 1) / dur * 100) + '%';
          if (ld.style.width !== lw) ld.style.width = lw;
        }
      } catch (e) { /* 忽略处理失败 */ }
      paintSpeed(bar.__speedEl, x.playbackRate || 1);
      /* 控制条固定在看图器底边，左右宽度与当前画面对齐。
         使用内联 !important 覆盖站点的全屏 .video-js 尺寸规则。 */
      var pr = p.getBoundingClientRect(), vr = x.getBoundingClientRect();
      var left = Math.round(Math.max(0, vr.left - pr.left)) + 'px';
      var width = Math.round(Math.min(pr.width, vr.width)) + 'px';
      var bottom = Math.round(Math.min(0, pr.bottom - vr.bottom)) + 'px';
      if (bar.style.left !== left) bar.style.setProperty('left', left, 'important');
      if (bar.style.width !== width) bar.style.setProperty('width', width, 'important');
      if (bar.style.bottom !== bottom) bar.style.setProperty('bottom', bottom, 'important');
    }
    if (pb) pb.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      var x = v(); if (!x) return;
      if (x.ended) { try { x.currentTime = 0; } catch (err) { /* 忽略处理失败 */ } }
      if (x.paused) { try { x.play(); } catch (err) { /* 忽略处理失败 */ } } else { x.pause(); }
    });
    if (muteBtn) muteBtn.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      var x = v(); if (!x) return;
      x.muted = !x.muted;
      state();
    });
    if (fsBtn) fsBtn.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      var fs = document.fullscreenElement || document.webkitFullscreenElement;
      if (fs) {
        try { (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch (err) { /* 忽略处理失败 */ }
        return;
      }
      /* 请求整个看图器进入全屏，确保控制条也位于全屏子树中。
         请求前先上报当前视频宽高比，避免沿用上一条视频的方向。 */
      var gx = v();
      if (gx && gx.videoWidth && window.BwNative && window.BwNative.setVideoAspect) {
        window.BwNative.setVideoAspect(gx.videoWidth, gx.videoHeight);
      }
      var rq = p.requestFullscreen || p.webkitRequestFullscreen || p.webkitRequestFullScreen;
      try { if (rq) rq.call(p); } catch (err) { /* 忽略处理失败 */ }
    });
    bar.__speedEl = mountSpeed(bar.querySelector('.bw-speed'), {
      set: function (r) {
        var x = v(); if (!x || !(r > 0)) return;
        x.playbackRate = r;
        window.__bwSpeedPref = r;
        paint();
      }
    });
    // 进度拖动由全局 pointer 监听统一处理
    // 点击控制条以外的位置时收起倍速菜单
    p.addEventListener('pointerdown', function (e) {
      var el = bar.__speedEl;
      if (!el || !el.classList.contains('bw-speed-open')) return;
      if (el.contains(e.target)) return;
      el.classList.remove('bw-speed-open');
    }, true);
    /* 无操作两秒后隐藏控制条，点击画面切换显示状态。
       拖动进度、横滑翻页和长按倍速不按点击处理；倍速菜单展开时保持控制条可见。 */
    var hideAt = 0;
    function wake() {
      bar.classList.remove('vjs-user-inactive');
      bar.classList.add('vjs-user-active');
      hideAt = Date.now() + 2000;
    }
    function sleep() {
      bar.classList.remove('vjs-user-active');
      bar.classList.add('vjs-user-inactive');
    }
    bar.__idle = function () {
      if (!hideAt || Date.now() < hideAt) return;
      var el = bar.__speedEl;
      // 菜单展开时保持控制条可见，并重新计算自动隐藏时间
      if (el && el.classList.contains('bw-speed-open')) { hideAt = Date.now() + 2000; return; }
      sleep();
    };
    bar.__wake = wake;
    bar.addEventListener('pointerdown', wake, true);
    bar.addEventListener('pointermove', wake, true);
    var tx = 0, ty = 0, tt = 0;
    p.addEventListener('pointerdown', function (e) {
      if (bar.contains(e.target)) { tt = 0; return; }
      tx = e.clientX; ty = e.clientY; tt = Date.now();
    }, true);
    p.addEventListener('pointerup', function (e) {
      if (!tt) return;
      var moved = Math.abs(e.clientX - tx) + Math.abs(e.clientY - ty);
      var dur = Date.now() - tt;
      tt = 0;
      if (bar.contains(e.target) || moved > 12 || dur > 350) return;
      var x = v();
      // 暂停时保持控制条可见，点击画面只负责恢复显示
      if (bar.classList.contains('vjs-user-inactive') || !x || x.paused) wake();
      else sleep();
    }, true);
    p.addEventListener('pointercancel', function () { tt = 0; }, true);
    bar.__fsSync = function () {
      var fs = document.fullscreenElement || document.webkitFullscreenElement;
      bar.classList.toggle('vjs-fullscreen', !!fs);
      syncGalBar(p, bar);
    };
    watchGalleryGlobals();
    bar.__state = state;
  }

  function syncGalBar(p, bar) {
    var v = galVideo(p);
    if (!v) {
      bar.classList.add('bw-gbar-off');
      return;
    }
    bar.classList.remove('bw-gbar-off');
    bar.__bind(v);
    if (bar.__state) bar.__state();
    if (bar.__idle) bar.__idle();
  }

  /* 点击画质按钮以外的位置时收起菜单。
     菜单项位于按钮内部，选择画质仍由站点处理。该监听每份文档只注册一次。 */
  /* 看图器打开或切换视频后刷新已展开菜单缓存；平时点击页面其它位置不查全页 DOM。 */
  var openQualBtns = [];
  function refreshOpenQual() {
    openQualBtns = [].slice.call(document.querySelectorAll('.mwb-quality-button.mwb-show-menu'));
  }

  document.addEventListener('pointerdown', function (e) {
    if (!openQualBtns.length) return;
    for (var i = openQualBtns.length - 1; i >= 0; i--) {
      var b = openQualBtns[i];
      if (!b || !b.isConnected || !b.classList.contains('mwb-show-menu')) {
        openQualBtns.splice(i, 1);
        continue;
      }
      if (!b.contains(e.target)) {
        b.classList.remove('mwb-show-menu');
        openQualBtns.splice(i, 1);
      }
    }
  }, true);
  document.addEventListener('click', function (e) {
    if (e.target && e.target.closest && e.target.closest('.mwb-quality-button')) {
      setTimeout(refreshOpenQual, 0);
    }
  }, false);

  function bind(host) {
    if (host.__bwSeekBound) return;
    host.__bwSeekBound = true;
    var gallery = inGallery(host);

    /* 按下播放器或读取到视频元数据时，向原生上报真实宽高比，用于确定全屏方向。
       两个事件都在捕获阶段监听，确保能够经过播放器宿主。 */
    function pushAspect() {
      var v = videoOf(host);
      if (v && v.videoWidth && window.BwNative && window.BwNative.setVideoAspect) {
        window.BwNative.setVideoAspect(v.videoWidth, v.videoHeight);
      }
    }
    host.addEventListener('pointerdown', pushAspect, true);
    host.addEventListener('loadedmetadata', pushAspect, true);
    /* play 不冒泡，因此使用捕获阶段监听。
       切换画质后站点会再次触发 play，raiseQuality 按视频源地址去重。 */
    host.addEventListener('play', function () { raiseQuality(host); }, true);
    // 打开画质菜单前恢复当前画质的选中标记
    host.addEventListener('pointerdown', function (e) {
      var t = e.target;
      if (t && t.closest && t.closest('.mwb-quality-button')) markQuality(host);
    }, true);

    /* 创建倍速按钮后，在切换画质导致播放速率重置时恢复当前倍速。 */
    ensureSpeed(host);
    host.addEventListener('loadedmetadata', function () {
      ensureSpeed(host);
      var want = speedOf(host);
      var v = videoElOf(host);
      if (want !== 1 && v && v.playbackRate !== want) setSpeed(host, want, false);
      paintSpeed(host, speedOf(host));
    }, true);

    var startX = 0, startY = 0, startTime = 0, scrubbing = false, video = null;
    var spp = FULL_SWIPE_SECONDS / 320, hostRect = null, targetT = 0, seekRaf = 0;

    function flushSwipeSeek() {
      if (seekRaf) { try { caf(seekRaf); } catch (err) { /* 忽略 */ } seekRaf = 0; }
      if (video && targetT != null) {
        try {
          if (Math.abs((video.currentTime || 0) - targetT) > 0.01) video.currentTime = targetT;
        } catch (err) { /* 忽略处理失败 */ }
      }
    }

    host.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (isProgressBar(e.target)) return;
      video = videoOf(host);
      // 看图器中的 live 图和动图保留横滑翻页，媒体类型按地址标记判断
      if (!canSeek(video, gallery)) { video = null; return; }
      startX = e.clientX;
      startY = e.clientY;
      startTime = video.currentTime;
      scrubbing = false;
      spp = secondsPerPx(host);
      hostRect = host.getBoundingClientRect();
      targetT = startTime;
    }, true);

    host.addEventListener('pointermove', function (e) {
      if (!video) return;
      var dx = e.clientX - startX;
      var dy = e.clientY - startY;
      if (!scrubbing) {
        // 横向位移不占优时交给页面处理（点击 / 纵向滚动）
        if (Math.abs(dx) < START_THRESHOLD || Math.abs(dx) < Math.abs(dy)) return;
        scrubbing = true;
      }
      e.preventDefault();
      e.stopPropagation();
      var dur = video.duration;
      targetT = startTime + dx * spp;
      targetT = Math.max(0, Math.min(dur - 0.05, targetT));
      showHud(host, targetT, dur, false, hostRect);
      if (!seekRaf) {
        seekRaf = raf(function () {
          seekRaf = 0;
          if (scrubbing) flushSwipeSeek();
        });
      }
    }, {passive: false, capture: true});

    function end() {
      flushSwipeSeek();
      if (scrubbing) {
        // 松手后短暂保留目标时间，便于确认调整位置
        clearTimeout(hudTimer);
        if (hud) hudTimer = setTimeout(function () { hud.classList.remove('on'); }, 450);
      }
      scrubbing = false;
      video = null;
      targetT = null;
    }

    host.addEventListener('pointerup', end, true);
    host.addEventListener('pointercancel', end, true);

    // 横向调整进度时阻止页面滚动，纵向手势保持不变
    host.style.touchAction = 'pan-y';
    /* 视频浮层打开时阻止底层微博列表跟随竖滑。
       使用非 passive 的 touchmove 监听并调用 preventDefault，保留当前滚动位置。
       菜单内容超出高度时仍允许菜单自身滚动。 */
    var layer = host.closest ? host.closest('.mwb-layer') : null;
    if (layer && !layer.__bwScrollLock) {
      layer.__bwScrollLock = true;
      layer.addEventListener('touchmove', function (e) {
        var t = e.target;
        var box = t && t.closest ? t.closest('.vjs-menu-content') : null;
        if (box && box.scrollHeight > box.clientHeight + 1) return;
        e.preventDefault();
      }, {passive: false});
    }
  }

  function scan() {
    /* 一次查询同时取出播放器宿主和裸视频元素，避免每轮扫描整份文档两遍。 */
    var found = document.querySelectorAll('.video-js, .mwb-video, .video-container, video');
    for (var i = 0; i < found.length; i++) {
      var el = found[i];
      if (el.tagName === 'VIDEO') {
        var selfHost = !!(el.classList && (el.classList.contains('video-js')
          || el.classList.contains('mwb-video') || el.classList.contains('video-container')));
        if (!selfHost) {
          // 宿主内的视频交给宿主处理；未经 video.js 包装的视频直接作为手势宿主
          if (el.closest && el.closest('.video-js,.mwb-video,.video-container')) continue;
          if (seekable(el)) bind(el);
          continue;
        }
      }
      if (seekable(el)) {
        bind(el);
        // 站点重建控制条后重新添加倍速按钮；bind 已做过去重
        if (el.__bwSeekBound) ensureSpeed(el);
      }
    }
    /* 看图器中的视频使用自建控制条，因此关闭浏览器原生控件，避免重复显示。
       live 图和动图不创建控制条，媒体类型由 BwClip.kindOf 判断。 */
    var groot = liveRoot();
    if (groot) {
      var gal = groot.querySelectorAll('video');
      for (var g = 0; g < gal.length; g++) { if (gal[g].controls) gal[g].controls = false; }
      buildGalBar();
    }
    refreshOpenQual();
  }

  var timer = null;
  function schedule() {
    if (timer) return;
    timer = setTimeout(function () {
      timer = null;
      try { scan(); } catch (e) { /* 忽略处理失败 */ }
    }, 300);
  }

  function relevantEl(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.tagName;
    if (tag === 'VIDEO') return true;
    var cls = el.classList;
    if (cls && (cls.contains('video-js') || cls.contains('mwb-video') || cls.contains('video-container')
      || cls.contains('mwb-layer') || cls.contains('pswp') || cls.contains('mwb-quality-button')
      || cls.contains('vjs-control-bar') || cls.contains('pswp__item'))) return true;
    if (el.querySelector) {
      try { return !!el.querySelector('video, .video-js, .mwb-video, .video-container, .mwb-layer, .pswp, .vjs-control-bar'); }
      catch (e) { return false; }
    }
    return false;
  }

  schedule();
  try {
    new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var tg = records[i].target;
        /* 忽略自建控制条、倍速菜单和提示框自身的节点变动，避免互相触发扫描 */
        if (tg && tg.nodeType === 1 && tg.closest && tg.closest('.bw-gbar, .bw-speed, #bw-scrub')) continue;
        var added = records[i].addedNodes, removed = records[i].removedNodes, j;
        for (j = 0; j < added.length; j++) { if (relevantEl(added[j])) { schedule(); return; } }
        for (j = 0; j < removed.length; j++) { if (relevantEl(removed[j])) { schedule(); return; } }
      }
    }).observe(document.documentElement, {childList: true, subtree: true});
  } catch (e) { /* 忽略处理失败 */ }
  /* 看图器翻页主要通过 hash / 历史状态与 transform 完成，不产生新增播放器节点 */
  window.addEventListener('hashchange', schedule, {passive: true});
  window.addEventListener('popstate', schedule, {passive: true});
  window.addEventListener('resize', schedule, {passive: true});
  document.addEventListener('fullscreenchange', schedule, {passive: true});
})();
