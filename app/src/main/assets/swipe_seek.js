/**
 * pulse 视频播放器上的两项功能：滑动快进快退，以及点开播放时默认切换到最高画质。
 *
 * 只使用站点自身的接口：进度通过 video.js 现有的 currentTime 设置（进度条与时间文本由站点更新），
 * 画质通过站点播放器自身的 `player.src()` 及其 `qualityChange` 事件切换，不模拟点击，
 * 不弹出站点的清晰度菜单，用户看不到切换过程。不另外实现控制层。
 * 纵向手势仍交给页面滚动，进度条上的拖动仍由站点处理。
 * 全屏看图（.pswp）中只有真视频启用该手势，live 图与动图交给站点翻页。
 * 同一宿主下还处理一件事：按到播放器时把视频真实宽高比报给原生，全屏方向按此确定。
 */
(function () {
  if (!document.documentElement) return;
  if (window.__bwSeekReady) return;
  window.__bwSeekReady = true;

  var FULL_SWIPE_SECONDS = 60;   // 拖满整个播放器宽度 = 60s
  var START_THRESHOLD = 10;      // 超过这个横向位移才算拖动，避免拦截点击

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

  /* 只处理“点开后在播放”的那一层。信息流里的缩略图是 div.mwb-video.mwbv-play，挂在
     div.card-video 下，与站点实际播放使用的 div.video-player.mwb-layer 里的
     .video-js 是两个不同节点（实测）。在缩略图上横滑既不应切换进度，也不应拦截
     本应属于卡片的横向手势（绑定后还会额外写入 touch-action:pan-y）。
     看图器 .pswp 中仍按下文的时长规则决定是否让给翻页。 */
  function seekable(host) {
    /* 看图器中自建的控件容器也带有 video-js 类（为了复用站点样式），
       不要把它当作播放器重复绑定，它内部没有 video，绑定只会增加一套手势与重试。 */
    if (host.classList && host.classList.contains('bw-gbar')) return false;
    return !!(host.closest && host.closest('.mwb-layer, .pswp'));
  }

  /* 站点的全屏看图（photoswipe）本身是横向翻页容器，而 live 图/动图在其中
     渲染为一张视频卡片（见 mvGallery 给 slide 设置的内容）。该卡片上的横滑
     是翻页还是拖动进度，按视频时长判断：几秒的 live 图拖动进度没有实际意义，交给翻页；
     几十秒以上的真视频仍由手势拖动进度。时长要到手势发生时才能确定（元数据异步到达），
     拿不到时长时一律交给翻页，避免出现无法翻页的情况。 */
  function inGallery(el) {
    return !!(el.closest && el.closest('.pswp'));
  }

  /* ---- 拖动时的进度与目标时间示意（样式在 theme.js） ---- */
  var hud = null, hudTimer = null;

  /* 全屏时只有 :fullscreen 子树会被渲染，挂载在 <html> 上的节点不会显示
     （实测：往 documentElement 添加红色块、往 fullscreenElement 添加绿色块，截屏中只有绿色）。
     因此示意元素需要挂载到全屏元素内部，否则全屏后横滑看不到进度条。 */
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

  function showHud(host, target, dur, hold) {
    var el = ensureHud(), r = host.getBoundingClientRect();
    el.style.left = Math.round(r.left + r.width / 2) + 'px';
    el.style.top = Math.round(r.top + r.height / 2) + 'px';
    el.querySelector('.t').innerHTML = fmt(target) + ' <em>/ ' + fmt(dur) + '</em>';
    el.querySelector('.bar i').style.width = (dur > 0 ? Math.min(100, target / dur * 100) : 0) + '%';
    el.classList.add('on');
    clearTimeout(hudTimer);
    /* hold=true 用于按住拖动期间：保持显示，松手后由调用方重新计时隐藏 */
    if (!hold) hudTimer = setTimeout(function () { el.classList.remove('on'); }, 700);
  }

  /* ---- 按在进度条上的拖动 ----
     站点播放器的 video.js 在拖动时只在 seek 完成后刷新进度条和当前时间文本，
     拖动过程中两者会停在上一个位置；看图器自建的控件条只在进度控件自身监听移动，
     手指移出控件后收不到后续事件，拖动时也没有时间提示。
     这里统一在 document 捕获阶段接管两种进度条上的拖动：按手指横坐标直接换算时间，
     立即更新进度条、当前时间文本和居中提示框，松手后保留短暂时间显示落点。
     纵向滑动与视频画面上的横滑快进仍由原来的逻辑处理。 */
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
    if (holder.getBoundingClientRect().width < 20) return null;
    return {pc: pc, holder: holder, root: root, video: video};
  }

  /* 站点的当前时间节点由 video.js 在原有文本节点上改写；直接替换 textContent 会让它后续更新时
     不断追加新的文本节点，这里只改已有文本节点的内容，保持节点结构不变。 */
  function setTimeText(el, text) {
    if (!el) return;
    var node = el.firstChild;
    if (node && node.nodeType === 3) {
      if (node.nodeValue !== text) node.nodeValue = text;
    } else {
      el.textContent = text;
    }
  }

  function paintProgressDrag(d) {
    var dur = d.video.duration;
    if (!(dur > 0) || !isFinite(dur)) return;
    var pct = Math.max(0, Math.min(100, d.target / dur * 100));
    var pl = d.holder.querySelector('.vjs-play-progress');
    if (pl) pl.style.width = pct.toFixed(2) + '%';
    d.holder.setAttribute('aria-valuenow', pct.toFixed(2));
    d.holder.setAttribute('aria-valuetext', fmt(d.target) + '/' + fmt(dur));
    var box = d.pc.closest('.video-js') || d.root;
    var ct = box.querySelector('.vjs-current-time-display');
    setTimeText(ct, fmt(d.target));
    var pv = d.pc.closest('.video-js');
    if (pv && pv.classList.contains('vjs-user-inactive')) {
      pv.classList.remove('vjs-user-inactive');
      pv.classList.add('vjs-user-active');
    }
  }

  function applyDragTarget(d, clientX) {
    var dur = d.video.duration;
    if (!(dur > 0) || !isFinite(dur)) return;
    var r = d.holder.getBoundingClientRect();
    var ratio = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
    d.target = Math.max(0, Math.min(Math.max(0, dur - 0.05), ratio * dur));
    try { d.video.currentTime = d.target; } catch (e) { /* ignore */ }
    paintProgressDrag(d);
    showHud(d.root, d.target, dur, true);
    d.shown = d.target;
  }

  function onDragMove(e) {
    if (!pdrag) return;
    if (e.pointerId != null && pdrag.pointerId != null && e.pointerId !== pdrag.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    applyDragTarget(pdrag, e.clientX);
  }

  function finishProgressDrag(e, canceled) {
    if (!pdrag) return;
    if (e && e.pointerId != null && pdrag.pointerId != null && e.pointerId !== pdrag.pointerId) return;
    var d = pdrag;
    pdrag = null;
    if (d.raf) {
      try { (window.cancelAnimationFrame || clearTimeout)(d.raf); } catch (err) { /* ignore */ }
      d.raf = 0;
    }
    try { window.removeEventListener('pointermove', onDragMove, true); } catch (err) { /* ignore */ }
    try { window.removeEventListener('pointerup', onDragEnd, true); } catch (err) { /* ignore */ }
    try { window.removeEventListener('pointercancel', onDragCancel, true); } catch (err) { /* ignore */ }
    try {
      if (d.pc.releasePointerCapture && d.pointerId != null) d.pc.releasePointerCapture(d.pointerId);
    } catch (err) { /* ignore */ }
    if (d.target != null) {
      try { d.video.currentTime = d.target; } catch (err) { /* ignore */ }
      paintProgressDrag(d);
    }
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
    } catch (err) { /* ignore */ }
    try {
      window.addEventListener('pointermove', onDragMove, {capture: true, passive: false});
      window.addEventListener('pointerup', onDragEnd, true);
      window.addEventListener('pointercancel', onDragCancel, true);
    } catch (err) { /* ignore */ }
    applyDragTarget(d, e.clientX);
    /* 拖动期间站点自身的 timeupdate 仍会刷新进度条和时间文本，这里逐帧重写为手指位置，
       避免短暂跳回旧的播放位置；同时保持控件条处于展开状态。 */
    var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
    var loop = function () {
      if (!pdrag || pdrag.gen !== d.gen) return;
      paintProgressDrag(d);
      if (hud && !hud.classList.contains('on')) hud.classList.add('on');
      d.raf = raf(loop);
    };
    d.raf = raf(loop);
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

  /* ---- 点开播放时默认切换到最高画质：调用站点播放器接口，不模拟点击 ----
     站点默认选择“标清”（实测点开一条 720p 视频，正在播放的是 853×480 那一路）。
     清晰度控件是 video.js 组件 `QualityButton`，菜单项是其 MenuItem，
     站点自身切换档位的流程是：
       保存 currentTime → player.src({src,type:'video/mp4'}) → load() → play()
       → currentTime(恢复) → 对自身 addClass('vjs-selected')
       → trigger('toggleMenu') → trigger('qualityChange', options)
     其中 `toggleMenu` 会被 QualityButton.handleClick 处理并切换 `.mwb-show-menu`，
     导致清晰度菜单显示在屏幕上，这就是用户看到的点击过程。
     因此这里不 dispatch 任何 click，只按相同顺序执行切换步骤，
     并且不触发 toggleMenu：标签与选中态由站点自身的 `qualityChange` 监听（updateLabel）更新。
     档位高低使用站点自带的 `qualityList[].sign`（数值越大越高），不根据文案推断。 */
  var Q_TRIES = 5;      // 组件树是异步建起来的,读不到时最多再等几拍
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
      try { n = typeof c.name === 'function' ? c.name() : null; } catch (e) { /* ignore */ }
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
    /* 去重需按“这条视频的源地址”记录，不能只用一个布尔标记：
       `.mwb-layer` 节点在站点的 SPA 中常驻（关闭后再打开下一条，仍是同一个节点），
       布尔标记会跳过第一条之后的所有视频。实测第一条升到 1280x720，
       第二条仍停在站点默认的 853x480。
       这里记录当前视频已处理过的源地址集合：同一条视频会绑定两次（.mwb-video 与其内部的
       .video-js，play 的捕获阶段各进入一次），切换档位后站点还会再次触发 play；
       把该视频全部档位的地址都记录进去，也能保留用户或站点之后手动调节的档位，
       手动降到标清后不应立即切回最高档。
       如果记录中不包含当前地址，说明切换了视频，重新建立记录。 */
    var root = (host.closest && host.closest('.mwb-layer, .pswp')) || host;
    var vd = root.querySelector ? root.querySelector('video') : null;
    var key = vd ? (vd.currentSrc || vd.src || '') : '';
    var seen = root.__bwQSeen;
    if (seen && seen.indexOf(key) >= 0) return;
    seen = root.__bwQSeen = [key];
    var tries = 0;
    (function step() {
      var player = playerOf(host);
      var ctl = player ? qualityCtl(player) : null;
      var r = ctl ? readQuality(ctl) : {top: null, atTop: false};
      /* 先把全部档位地址记入记录，再判断是否需要升高，顺序相反时只会记录当前一路。
         视频一开始就在最高档时记录中只有高档地址，用户手动降到标清后 key 变为
         低档地址、记录中查不到，会被当成“切换了视频”重新记录，下一拍又切回最高档。 */
      if (ctl) {
        var list = (ctl.btn.options_ && ctl.btn.options_.qualityList) || [];
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].src && seen.indexOf(list[i].src) < 0) seen.push(list[i].src);
        }
      }
      if (r.atTop) return;
      if (!r.top) {                              // 组件树还没建好:再等一拍
        if (++tries < Q_TRIES) setTimeout(step, Q_EVERY);
        return;                                  // 等不到就不管这条片子
      }
      try {
        applyQuality(player, ctl, r.top);
        markQuality(host);
      } catch (e) { /* ignore */ }
    })();
  }

  /* 画质菜单中“当前档位”的标记。站点只给自己点中的 li 添加 vjs-selected，切换档位后会
     重建这批 li（类名随之丢失）。实测播放标清时菜单三项都是白色文字，无法看出当前档位；
     而倍速菜单的选中项带颜色，两处不一致。这里按倍速按钮旁显示的文字（即当前档位）
     给对应的 li 恢复标记，颜色与倍速菜单一致使用主题蓝（见 theme.js）。
     只需在两个时机处理：按下落在画质按钮上（菜单即将打开）、本脚本升档之后，
     菜单只在这两种情况下显示。只写类名与 aria，不改 video.js 的 selected()，
     因为那会 trigger('select')，站点可能据此再次切换源。 */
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

  /* ---- 倍速：插在站点画质按钮左侧，菜单沿用 video.js 的类名 ----
     站点的画质按钮是 `.mwb-quality-button`（绝对定位，right:60px、宽 24），弹层是
     `.vjs-menu > .vjs-menu-content > li.vjs-menu-item`，选中项添加 `vjs-selected`（站点原色为橙，
     两处菜单的文字颜色都改成主题蓝，见 theme.js）。倍速按钮按相同结构创建（形状、选中态、字号
     都使用站点自身的 CSS，不另写一份），
     只在自身节点上用 `bw-speed-open` 标记展开状态：站点的 `.mwb-show-menu` 只对它自己的按钮生效。
     变速只调用 video.js 现成的 `player.playbackRate()`（拿不到播放器时退回 video.playbackRate），
     不修改站点的画质组件，也不模拟点击。 */
  var RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

  /* 按钮上：未调整过显示“倍速”（与站点画质按钮同字号同字族），调整过显示当前档位。
     菜单每一项统一显示档位，“倍速”是控件名称，不对应某一档速度。 */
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
    var box = el.querySelector('.bw-speed-value');
    if (box) box.textContent = speedLabel(r);
    [].forEach.call(el.querySelectorAll('.vjs-menu-item'), function (li) {
      var on = parseFloat(li.getAttribute('data-bw-speed')) === r;
      li.classList.toggle('vjs-selected', on);
      li.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }

  /** 在 .bw-speed 节点上创建档位菜单；读写通过传入的 api 完成（播放器路径与看图器路径各一套） */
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
    if (v && v.playbackRate !== r) { try { v.playbackRate = r; } catch (e) { /* ignore */ } }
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
    // 点击其它位置时收起。监听绑定在宿主上：这一族播放器浮层铺满整屏，
    // 绑定在 document 上时，节点被替换后监听会保留旧元素引用。
    host.addEventListener('pointerdown', function (e) {
      if (!el.isConnected || !el.classList.contains('bw-speed-open')) return;
      if (el.contains(e.target)) return;
      el.classList.remove('bw-speed-open');
    }, true);
    return true;
  }

  /* 控制条与画质按钮都是异步创建的，与 raiseQuality 使用同一套重试节奏 */
  function ensureSpeed(host) {
    if (host.__bwSpeedEl && host.__bwSpeedEl.isConnected) return;
    if (buildSpeed(host)) { host.__bwSpeedTry = 0; return; }
    host.__bwSpeedTry = host.__bwSpeedTry || 0;
    if (++host.__bwSpeedTry < Q_TRIES * 2) setTimeout(function () { ensureSpeed(host); }, Q_EVERY);
  }

  /* ---- 看图器中真视频的控件条 ----
     多视频 / 图文混合的微博，站点使用看图器（.pswp）而不是自己的播放器，该层中只有未包装的
     <video>：0 个 video-js、0 条控制条，点击画面也无响应。浏览器自带的控件条无法修改样式
     （位于闭合的 shadow root 内），要统一成站点的样式只能自行搭建。
     做法是复用 video.js 的类名结构：容器标记为 video-js + vjs-controls-enabled/vjs-has-started/vjs-user-active，
     子节点使用 vjs-play-control / vjs-mute-control / vjs-current-time / vjs-time-divider /
     vjs-duration / vjs-progress-control(.vjs-progress-holder > .vjs-load-progress +
     .vjs-play-progress) / vjs-fullscreen-control。36 高、上透明下 50% 黑的渐变、白字、
     48 一格、VideoJS 图标字体，都来自站点已加载的 CSS，本脚本只负责定位与行为。
     每个按钮都要带 vjs-button：图标字号规则是 `.vjs-button > .vjs-icon-placeholder:before`，
     漏掉后音量按钮会退回 1em（12px），比播放/全屏按钮的 1.8em（21.6px）小一档。
     live 图与动图不在此列（见下文 clipKind）。 */
  /* 站点把“点开即循环播放一小段”的两种卡片都渲染成 <video>（live 图 / 动图），
     它们不应显示播放器控件条。判据统一放在 clip_kind.js（直链标记 livephoto= / gif_mp4，
     元数据未到之前不推断），这里只查询 BwClip；脚本未注入时按视频处理，与旧行为一致。 */
  function clipKind(v) {
    return window.BwClip && window.BwClip.kindOf ? window.BwClip.kindOf(v) : 'video';
  }

  /* 横滑 seek 需要满足两点：视频有正时长（可以 seek），且分类为“真视频”。
     看图器中 live 图/动图横滑要留给站点翻页。旧实现用 duration<10s 推断循环短片，
     会把 10 秒内的真视频也排除，现在改为查询同一套标记。 */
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

  /* 当前页的真视频：矩形位于视口内，且分类为 video。
     分类未知（直链未到/元数据未到）时也不创建控件条，避免动图先出现控件条再收回。 */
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

  /* 当前控件条。旧的“每创建一个条各挂一套 window/document 监听”会在图库重建后
     累积，且闭包一直引用旧控件条；改为全局只挂一套，通过 galCur 转发到当前条。 */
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
      /* 站点给 :fullscreen 内的 .video-js 写了占满整屏的规则（其视频页需要铺满），
         同为 !important 时优先级更高，只有内联 !important 可以覆盖。
         不覆盖时全屏下该控件条会被拉成整屏高，拦截画面上的所有点击。 */
      bar.style.setProperty('height', '36px', 'important');
      bar.style.setProperty('top', 'auto', 'important');
      wireGalBar(p, bar);
    }
    galCur = {p: p, bar: bar};
    syncGalBar(p, bar);
  }

  function wireGalBar(p, bar) {
    var cur = null;
    function v() { return cur; }
    bar.__bind = function (vid) {
      if (cur === vid) return;
      cur = vid;
      wake();
      /* 切换到下一段视频时再应用一次该层记录的倍速：预加载的视频可能早已元数据就绪，
         不会再次触发 loadedmetadata，如果只做“切换绑定”，它仍是 1×。 */
      if (vid && typeof window.__bwSpeedPref === 'number' && vid.playbackRate !== window.__bwSpeedPref) {
        try { vid.playbackRate = window.__bwSpeedPref; } catch (e) { /* ignore */ }
      }
      if (!vid || vid.__bwGalBound) return;
      vid.__bwGalBound = true;
      var once = function (fn) { return function () { if (cur === vid) fn(); }; };
      vid.addEventListener('timeupdate', once(paint));
      vid.addEventListener('durationchange', once(paint));
      vid.addEventListener('progress', once(paint));
      vid.addEventListener('ratechange', once(paint));
      vid.addEventListener('play', once(state));
      vid.addEventListener('pause', once(state));
      vid.addEventListener('ended', once(state));
      vid.addEventListener('volumechange', once(state));
    };
    function state() {
      var x = v();
      if (!x) return;
      bar.classList.toggle('vjs-playing', !x.paused);
      bar.classList.toggle('vjs-paused', !!x.paused);
      bar.classList.toggle('vjs-ended', !!x.ended);
      // 站点控件条在暂停时保持显示（其规则依赖 vjs-playing），暂停时恢复控件条显示
      if (x.paused) wake();
      /* 播放/暂停图标取决于**按钮上**的 vjs-playing（video.js 的选择器是
         `.video-js .vjs-play-control.vjs-playing .vjs-icon-placeholder:before`），
         只挂在容器上会一直显示“▶”。 */
      var pb = bar.querySelector('.vjs-play-control');
      if (pb) pb.classList.toggle('vjs-playing', !x.paused);
      var m = bar.querySelector('.vjs-mute-control');
      if (m) {
        m.classList.toggle('vjs-vol-0', !!x.muted || x.volume === 0);
        m.classList.toggle('vjs-vol-3', !(x.muted || x.volume === 0));
      }
      paint();
    }
    function paint() {
      var x = v();
      if (!x) return;
      var dur = isFinite(x.duration) ? x.duration : 0;
      bar.querySelector('.vjs-current-time-display').textContent = fmt(x.currentTime || 0);
      bar.querySelector('.vjs-duration-display').textContent = fmt(dur);
      var pl = bar.querySelector('.vjs-play-progress');
      var ld = bar.querySelector('.vjs-load-progress');
      pl.style.width = (dur > 0 ? Math.min(100, (x.currentTime || 0) / dur * 100) : 0) + '%';
      try {
        if (ld && x.buffered.length && dur > 0) {
          ld.style.width = Math.min(100, x.buffered.end(x.buffered.length - 1) / dur * 100) + '%';
        }
      } catch (e) { /* ignore */ }
      paintSpeed(bar.__speedEl, x.playbackRate || 1);
      /* 控件条位于**整层看图器的底边**（用户要求的“页面底部”），不随画面下沿移动：
         竖屏画面通常居中，贴着画面下沿会悬在屏幕中间。
         左右仍按画面矩形收缩，横屏全屏时控件条只占画面那一段。
         这三行必须是 important 的内联样式：站点给 :fullscreen 内的 .video-js 写了
         `width/height:100% !important`（其视频页需要铺满整屏），复用类名的容器也受此规则影响，
         普通内联样式无法覆盖。实测全屏后控件条被拉成整屏宽，最右侧全屏按钮超出屏幕 66px。 */
      var pr = p.getBoundingClientRect(), vr = x.getBoundingClientRect();
      bar.style.setProperty('left', Math.round(Math.max(0, vr.left - pr.left)) + 'px', 'important');
      bar.style.setProperty('width', Math.round(Math.min(pr.width, vr.width)) + 'px', 'important');
      bar.style.setProperty('bottom', Math.round(Math.min(0, pr.bottom - vr.bottom)) + 'px', 'important');
    }
    bar.querySelector('.vjs-play-control').addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      var x = v(); if (!x) return;
      if (x.ended) { try { x.currentTime = 0; } catch (err) { /* ignore */ } }
      if (x.paused) { try { x.play(); } catch (err) { /* ignore */ } } else { x.pause(); }
    });
    bar.querySelector('.vjs-mute-control').addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      var x = v(); if (!x) return;
      x.muted = !x.muted;
      state();
    });
    bar.querySelector('.vjs-fullscreen-control').addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      var fs = document.fullscreenElement || document.webkitFullscreenElement;
      if (fs) {
        try { (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch (err) { /* ignore */ }
        return;
      }
      /* 全屏请求发给整层看图器而不是 <video>：HTML5 全屏只渲染 :fullscreen 子树，
         只让 video 进入全屏时控件条不在子树中，全屏后没有控件。 */
      /* 该控件条挂在整层看图器上，不在播放器宿主内，点击不会经过 bind() 中 pushAspect
         的捕获链，原生侧可能仍保留上一条视频的比例，或者没有记录（默认横屏）。
         发请求前先按当前视频上报一次，避免竖屏视频被显示为横屏。 */
      var gx = v();
      if (gx && gx.videoWidth && window.BwNative && window.BwNative.setVideoAspect) {
        window.BwNative.setVideoAspect(gx.videoWidth, gx.videoHeight);
      }
      var rq = p.requestFullscreen || p.webkitRequestFullscreen || p.webkitRequestFullScreen;
      try { if (rq) rq.call(p); } catch (err) { /* ignore */ }
    });
    bar.__speedEl = mountSpeed(bar.querySelector('.bw-speed'), {
      set: function (r) {
        var x = v(); if (!x || !(r > 0)) return;
        x.playbackRate = r;
        window.__bwSpeedPref = r;
        paint();
      }
    });
    /* 进度条拖动统一由文首的全局 pointer 捕获处理（跟手更新进度、时间文本与提示框） */
    /* 收起倍速菜单：按下位置在控件条之外时收起 */
    p.addEventListener('pointerdown', function (e) {
      var el = bar.__speedEl;
      if (!el || !el.classList.contains('bw-speed-open')) return;
      if (el.contains(e.target)) return;
      el.classList.remove('bw-speed-open');
    }, true);
    /* ---- 闲置自动隐藏 + 点击画面切换显隐 ----
       站点控件条依赖 video.js 的 user-active 态：实测约 2s 无活动就添加 vjs-user-inactive，
       控制条 opacity 变为 0、pointer-events 变为 none（隐藏后不再接收点击）。这里切换同一对类，
       淡入淡出与隐藏后不拦截点击都由站点已加载的 CSS 实现。
       “点击画面”在看图器中原本没有处理（未包装的 <video> 点击不响应），因此用于切换显隐；
       判定依据按下-抬起的位移与时间：横滑翻页、拖动进度、长按倍速都不满足（>12px 或 >350ms）。 */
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
      // 菜单展开时不隐藏，同时顺延自动隐藏的计时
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
      // 暂停时站点控件条保持显示（其规则依赖 vjs-playing），此时点击画面只恢复控件条显示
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

  /* 站点的画质菜单只在自身按钮上切换 `.mwb-show-menu`（实测添加 display:block、移除 display:none），
     点击画面、进度条或其它位置都不收起，菜单会一直显示在屏幕上，需要再点一次画质按钮才收起。
     这里补充“点击空白处收起”：按下位置在按钮之外时移除该类。按在菜单项上不算“外面”
     （菜单是按钮的子节点），选择档位仍由站点自身处理。
     监听绑定在 document 而不是播放器宿主上：该行为与具体播放器无关，且整份脚本有 __bwSeekReady 守卫，
     一次页面加载只注册一个监听。 */
  document.addEventListener('pointerdown', function (e) {
    var open = document.querySelectorAll('.mwb-quality-button.mwb-show-menu');
    for (var i = 0; i < open.length; i++) {
      if (open[i].contains(e.target)) continue;
      open[i].classList.remove('mwb-show-menu');
    }
  }, true);

  function bind(host) {
    if (host.__bwSeekBound) return;
    host.__bwSeekBound = true;
    var gallery = inGallery(host);

    /* 按下哪个播放器，就把该视频的真实宽高比报给原生：全屏方向按此确定，
       而 onShowCustomView 时原生侧无法获取视频尺寸（容器树只有 0x0 的 FrameLayout）。
       loadedmetadata 不冒泡，但捕获阶段会经过宿主，所以两个事件都挂在 host 上。 */
    function pushAspect() {
      var v = videoOf(host);
      if (v && v.videoWidth && window.BwNative && window.BwNative.setVideoAspect) {
        window.BwNative.setVideoAspect(v.videoWidth, v.videoHeight);
      }
    }
    host.addEventListener('pointerdown', pushAspect, true);
    host.addEventListener('loadedmetadata', pushAspect, true);
    /* play 不冒泡，但捕获阶段会经过宿主。站点自身在换档后也会重新触发 play，
       raiseQuality 按“这条视频的源地址”去重，换档后的那次只会得到“已在最高档”的结果。 */
    host.addEventListener('play', function () { raiseQuality(host); }, true);
    /* 按下落在画质按钮上表示菜单即将打开，此时把“当前档”标记恢复（捕获阶段，站点打开菜单在之后） */
    host.addEventListener('pointerdown', function (e) {
      var t = e.target;
      if (t && t.closest && t.closest('.mwb-quality-button')) markQuality(host);
    }, true);

    /* 倍速按钮：控制条创建后才能插入，交给 ensureSpeed 自行重试。
       切换画质会执行 src()+load()，新元数据到达时播放速率会重置为 1x，因此在
       loadedmetadata 时重新应用该层记录的倍速（仅在确实不等于记录值时设置，
       避免与站点自身的 ratechange 处理反复触发）。 */
    ensureSpeed(host);
    host.addEventListener('loadedmetadata', function () {
      ensureSpeed(host);
      var want = speedOf(host);
      var v = videoElOf(host);
      if (want !== 1 && v && v.playbackRate !== want) setSpeed(host, want, false);
      paintSpeed(host, speedOf(host));
    }, true);

    var startX = 0, startY = 0, startTime = 0, scrubbing = false, video = null;

    host.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (isProgressBar(e.target)) return;
      video = videoOf(host);
      // 看图器里的 live 图/动图：横滑交给站点翻页（按标记判定，不再按播放时长）
      if (!canSeek(video, gallery)) { video = null; return; }
      startX = e.clientX;
      startY = e.clientY;
      startTime = video.currentTime;
      scrubbing = false;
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
      var t = startTime + dx * secondsPerPx(host);
      t = Math.max(0, Math.min(dur - 0.05, t));
      video.currentTime = t;
      showHud(host, t, dur);
    }, {passive: false, capture: true});

    function end() {
      if (scrubbing) {
        // 松手后尽快隐藏示意，但保留少量时间让用户看清落点
        clearTimeout(hudTimer);
        if (hud) hudTimer = setTimeout(function () { hud.classList.remove('on'); }, 450);
      }
      scrubbing = false;
      video = null;
    }

    host.addEventListener('pointerup', end, true);
    host.addEventListener('pointercancel', end, true);

    // 横向手势阻止页面跟随滚动，纵向仍正常滚动
    host.style.touchAction = 'pan-y';
    /* “点开播放”那一层是铺满整屏的浮层（实测 .mwb-layer 与其内的 .mwb-video 都是
       0,0,411,840）。在浮层上竖滑时，后面的微博列表也会滚动，这是用户反馈的
       “视频播放界面上下滑动，背后的微博也会上下滑动”。
       锁定方式尝试过三种（同一台 WebView、同一条 adb 竖滑、每次都确认手指落点在浮层上）：
         ① 浮层 touch-action:none → 仍滚动 Δ=330，这种方式在本 WebView 中无效；
         ② html,body{overflow:hidden} → Δ=0，但 scrollY 会立即从 1588 跳到 0，
            丢失列表原有位置，不可用；
         ③ 浮层挂非 passive 的 touchmove + preventDefault → Δ=0 且 scrollY 不变。
       采用 ③。菜单层例外：条目超出框时它自身需要滚动，这类目标放行。 */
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
    var hosts = document.querySelectorAll('.video-js, .mwb-video, .video-container');
    for (var i = 0; i < hosts.length; i++) {
      if (seekable(hosts[i])) {
        bind(hosts[i]);
        // 站点重建控制条（换源、重新打开浮层）后该按钮会被移除，bind 是幂等的，这里补一次
        if (hosts[i].__bwSeekBound) ensureSpeed(hosts[i]);
      }
    }
    var vids = document.querySelectorAll('video');
    for (var j = 0; j < vids.length; j++) {
      // 没有 video.js 包装的原始 video：自身作为手势宿主
      if (!vids[j].closest || !vids[j].closest('.video-js,.mwb-video,.video-container')) {
        if (seekable(vids[j])) bind(vids[j]);
      }
    }
    /* 多视频 / 图文混合的微博，点开使用站点看图器（.pswp）而不是 .mwb-layer 播放器：
       实测里面是未包装的 <video>、0 个 video-js、0 条控制条，点击画面也不响应，用户反馈的
       “这种微博的播放页下面没有进度条那一排”即此问题。控件条由 buildGalBar 自行创建
       （复用 video.js 的类名以应用站点样式），因此这里统一关闭浏览器原生控件：
       原生控件位于闭合的 shadow root 内无法修改样式，保留会与自建控件条同时显示。
       live 图与动图既不创建也不启用控件条（它们是循环短片），分辨统一调用 BwClip.kindOf。 */
    var groot = liveRoot();
    if (groot) {
      var gal = groot.querySelectorAll('video');
      for (var g = 0; g < gal.length; g++) { if (gal[g].controls) gal[g].controls = false; }
      buildGalBar();
      /* 翻页通过 transform 实现，不一定触发 MutationObserver，看图器打开时主动安排一次刷新 */
      setTimeout(schedule, 600);
    }
  }

  var timer = null;
  function schedule() {
    if (timer) return;
    timer = setTimeout(function () {
      timer = null;
      try { scan(); } catch (e) { /* ignore */ }
    }, 300);
  }

  schedule();
  try {
    new MutationObserver(schedule).observe(document.documentElement, {childList: true, subtree: true});
  } catch (e) { /* ignore */ }
})();
