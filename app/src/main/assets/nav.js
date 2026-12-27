/**
 * 添加悬浮导航、页面手势和信息流布局调整。
 *
 * 手机端在底部显示首页、搜索、消息和我的入口，平板端改为左侧导航栏。
 * 点击时优先调用页面已有按钮；没有对应按钮时，直接跳转到目标路由。
 */
(function () {
  if (!document.documentElement) return;

  /* 同一文档只保留一套实例，避免重复注入后注册多份观察器、手势和布局任务。
     标记放在 window 上，加载新文档时会自动重置。 */
  if (window.__bwNavReady) return;
  window.__bwNavReady = true;

  // 与原生的 LOGIN_URL 保持一致，登录成功后返回微博首页
  var LOGIN_PAGE = 'https://passport.weibo.cn/signin/login';
  var host = location.hostname;
  // 登录和 SSO 页面不添加导航
  if (host.indexOf('passport') !== -1) return;
  // 第三方授权页只提供返回微博或返回登录的入口
  if (!/(^|\.)(weibo\.(cn|com)|sina\.com\.cn|sina\.cn)$/.test(host)) {
    if (!document.getElementById('bw-back')) {
      var logged = !!window.__bwLoggedIn;
      var back = document.createElement('a');
      back.id = 'bw-back';
      back.href = logged ? 'https://m.weibo.cn/' : LOGIN_PAGE;
      back.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
        'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M15 5l-7 7 7 7"/></svg><span>' +
        (logged ? '返回微博' : '返回登录') + '</span>';
      document.documentElement.appendChild(back);
    }
    return;
  }

  // /api/config 返回 {login, uid, user_token}，登录状态以服务端结果为准
  var cfg = null;
  var cfgRequested = false;

  var ICONS = {
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10.5V20h13v-9.5"/><path d="M10 20v-5h4v5"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.6-4.6"/></svg>',
    msg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3.5 7.5 8.5 6 8.5-6"/></svg>',
    me: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c.9-4 3.9-6 7.5-6s6.6 2 7.5 6"/></svg>',
    cmt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12.5a7.5 7.5 0 0 1-10.9 6.7L4 20l1-4.1A7.5 7.5 0 1 1 20 12.5Z"/></svg>',
    rt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 2.5 20.5 6 17 9.5"/><path d="M20.5 6H8a4 4 0 0 0-4 4v1"/><path d="M7 21.5 3.5 18 7 14.5"/><path d="M3.5 18H16a4 4 0 0 0 4-4v-1"/></svg>',
    like: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 21V9.5l4.2-7A2 2 0 0 1 14.8 5l-.9 4.5H20a2 2 0 0 1 2 2.4l-1.5 7A2 2 0 0 1 18.5 21H7Z"/><path d="M7 10H3v11h4"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 12a8.5 8.5 0 1 1-2.5-6"/><path d="M20.8 4.4v5.4h-5.4"/></svg>'
  };
  var ITEMS = [
    {k: 'home', label: '首页', icon: ICONS.home},
    {k: 'search', label: '搜索', icon: ICONS.search},
    {k: 'msg', label: '消息', icon: ICONS.msg},
    {k: 'me', label: '我的', icon: ICONS.me}
  ];

  /* 刷新动画依次切换首页图标和环形进度条。
     两者放在同一个 22×22 的相对定位容器中，确保位置重合。 */
  var RING = '<svg class="bw-ring" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
    '<circle class="trk" cx="12" cy="12" r="8.5"></circle>' +
    '<circle class="arc" cx="12" cy="12" r="8.5"></circle></svg>';

  /* 未读角标与站点消息入口中的 .m-bubble 同步 */
  var BADGE = '<em class="bw-badge" aria-hidden="true"></em>';

  function build() {
    if (document.getElementById('bw-nav')) return;
    var nav = document.createElement('div');
    nav.id = 'bw-nav';
    var html = '';
    for (var i = 0; i < ITEMS.length; i++) {
      var ic = ITEMS[i].icon;
      /* 首页和消息图标各需要一个相对定位容器，分别放置刷新环和未读角标 */
      if (ITEMS[i].k === 'home') ic = '<span class="bw-icowrap">' + ic + RING + '</span>';
      else if (ITEMS[i].k === 'msg') ic = '<span class="bw-icowrap">' + ic + BADGE + '</span>';
      html += '<div class="bw-nav-item" data-k="' + ITEMS[i].k + '">' +
        ic + '<span>' + ITEMS[i].label + '</span></div>';
    }
    nav.innerHTML = html;
    document.documentElement.appendChild(nav);
    nav.addEventListener('click', function (e) {
      var item = e.target && e.target.closest ? e.target.closest('.bw-nav-item') : null;
      if (item) act(item.getAttribute('data-k'));
    });
    /* 动画结束后移除状态类，下次刷新才能重新播放。 */
    nav.addEventListener('animationend', function (e) {
      var item = e.target && e.target.closest ? e.target.closest('.bw-nav-item') : null;
      if (item) item.classList.remove('bw-refreshing');
    });

    // 发微博悬浮球:复用页内"写微博"按钮
    var fab = document.createElement('div');
    fab.id = 'bw-fab';
    fab.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
    document.documentElement.appendChild(fab);
    fab.addEventListener('click', function (e) {
      e.stopPropagation();
      var rel = document.querySelector('.lite-iconf-releas');
      if (rel) {
        rel.click();
      } else if (window.BwNative && window.BwNative.toast) {
        window.BwNative.toast('请先回到首页');
      }
    });

    /* 平板端刷新按钮显示在发微博按钮上方，样式复用 --bw-fab-* 变量。
       点击仍交给站点的 .refresh-btn 处理，确保返回顶部和信息流重建使用站点原有逻辑。 */
    var fres = document.createElement('div');
    fres.id = 'bw-fres';
    fres.innerHTML = ICONS.refresh;
    document.documentElement.appendChild(fres);
    fres.addEventListener('click', function (e) {
      e.stopPropagation();
      var btn = document.querySelector('.refresh-btn');
      if (btn) btn.click();
    });
  }

  /* 搜索和热搜结果页的讨论入口保留站点节点，由右下角悬浮按钮提供点击位置。
     这样可以直接使用站点原有的跳转逻辑。通过头像地址区分讨论入口和运营内容。 */
  function searchDiscuss() {
    if (!/(^\/search)|(^\/s\/)/.test(location.pathname)) return null;
    var btns = document.querySelectorAll('.m-bar-panel .m-diy-btn');
    for (var i = 0; i < btns.length; i++) {
      /* 只检查节点结构，不检查可见性。该入口会被脚本隐藏，但仍可响应程序化点击。 */
      if (btns[i].querySelector('img[src*="sinaimg.cn"]')) return btns[i];
    }
    return null;
  }

  var OFF_PAGE_URL = {
    search: 'https://m.weibo.cn/search?containerid=231583',
    msg: 'https://m.weibo.cn/message'
  };

  /* 为撰写页按钮添加与其他悬浮控件一致的 SVG 图标。
     只追加图标节点，不移动按钮或修改点击逻辑。站点通过 class 切换按钮含义，
     因此表情、键盘和可见范围等状态都要按当前 class 重新绘制。 */
  var COMPOSE_ICONS = {
    'lite-iconf-pic': '<rect x="3" y="4.5" width="18" height="15" rx="3"></rect>' +
      '<circle cx="8.6" cy="9.8" r="1.7"></circle><path d="M21 15.3l-4.7-4.5-9.6 8.9"></path>',
    'lite-iconf-emote': '<circle cx="12" cy="12" r="8.6"></circle>' +
      '<path d="M8.7 14.1a4.3 4.3 0 0 0 6.6 0"></path><path d="M9.3 9.9h.01M14.7 9.9h.01"></path>',
    'lite-iconf-edit': '<rect x="2.6" y="6.6" width="18.8" height="10.8" rx="2.6"></rect>' +
      '<path d="M6.4 10.2h.01M9.6 10.2h.01M12.8 10.2h.01M16 10.2h.01' +
      'M6.4 13.4h.01M9.6 13.4h.01M12.8 13.4h.01M16 13.4h.01"></path>' +
      '<path d="M8.4 15.6h7.2"></path>',
    'iconf_compose_earth': '<circle cx="12" cy="12" r="8.6"></circle>' +
      '<path d="M3.4 12h17.2"></path><path d="M12 3.4c2.5 2.6 2.5 14.6 0 17.2M12 3.4c-2.5 2.6-2.5 14.6 0 17.2"></path>',
    'iconf_compose_heart': '<path d="M12 20.1l-6.8-6.6a4.6 4.6 0 0 1 6.4-6.6l.4.4.4-.4a4.6 4.6 0 0 1 6.4 6.6z"></path>',
    'iconf_compose_lock': '<rect x="4.6" y="10.6" width="14.8" height="9.4" rx="2.6"></rect>' +
      '<path d="M8.2 10.6V8.4a3.8 3.8 0 0 1 7.6 0v2.2"></path>'
  };

  /* 只处理撰写页 .m-main 中的按钮，避免改动私信会话页使用的同名图标。 */
  function paintComposeIcons() {
    for (var k in COMPOSE_ICONS) {
      if (!Object.prototype.hasOwnProperty.call(COMPOSE_ICONS, k)) continue;
      var list = document.querySelectorAll('.m-main .' + k);
      for (var i = 0; i < list.length; i++) {
        var el = list[i];
        /* 一颗控件可能同时命中多个 key 的历史残留,取它 class 上当前真正有的那一个 */
        var key = '';
        for (var j = 0; j < el.classList.length; j++) {
          if (Object.prototype.hasOwnProperty.call(COMPOSE_ICONS, el.classList[j])) { key = el.classList[j]; break; }
        }
        if (key !== k || el.getAttribute('data-bw-ico') === key) continue;
        el.setAttribute('data-bw-ico', key);
        var box = el.querySelector('.bw-ico:not(.bw-caret)');
        if (!box) {
          box = document.createElement('span');
          box.className = 'bw-ico';
          el.insertBefore(box, el.firstChild);
        }
        box.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
          'stroke-linecap="round" stroke-linejoin="round">' + COMPOSE_ICONS[key] + '</svg>';
      }
    }
  }

  /* 站点切换按钮含义时只修改 class，不替换节点。
     单独观察撰写页的 class 变化，确保图标及时更新。 */
  var icoObs = null;
  function watchComposeIcons() {
    var host = document.querySelector('.m-main');
    if (!host || (icoObs && icoObs.__el === host)) return;
    try {
      if (icoObs) icoObs.disconnect();
      icoObs = new MutationObserver(function () {
        try { paintComposeIcons(); paintComposeCaret(); } catch (e) { /* 忽略处理失败 */ }
      });
      icoObs.observe(host, {attributes: true, subtree: true, attributeFilter: ['class']});
      icoObs.__el = host;
    } catch (e) { icoObs = null; }
  }

  /* 站点通过隐藏的克隆输入框测量文字高度。
     克隆输入框必须与可见输入框同宽，否则换行位置不同，计算出的高度会偏小。 */
  function syncComposeMirror() {
    var all = document.querySelectorAll('.m-wz-def textarea');
    if (all.length < 2) return;
    var vis = null, mir = null;
    for (var i = 0; i < all.length; i++) {
      if (getComputedStyle(all[i]).zIndex === '-9999') mir = all[i]; else vis = all[i];
    }
    if (!vis || !mir) return;
    var w = Math.round(vis.getBoundingClientRect().width);
    if (w > 10 && mir.style.width !== w + 'px') mir.style.width = w + 'px';
  }

  /* 允许在撰写页点击缩略图查看大图。
     将组件的 isPCPlatform 设为 true，使站点原有的点击处理继续执行，不另外创建看图器。 */
  function allowComposeThumbnails() {
    var host = document.querySelector('.image-list');
    if (!host) return;
    var v = null, n = host;
    while (n && !v) { v = n.__vue__; n = n.parentElement; }
    if (!v || v.__bwPc) return;
    try {
      Object.defineProperty(v, 'isPCPlatform',
        {configurable: true, get: function () { return true }});
      v.__bwPc = true;
    } catch (e) { /* 忽略处理失败 */ }
  }

  /* 开启动画期间站点可能不响应关闭点击，因此按 CLOSE_RETRY 的间隔重试。
     浮层关闭或已经打开另一张图片时停止。不要直接写入 display:none，
     必须调用站点的关闭流程，避免内联样式影响下次打开。 */
  var CLOSE_RETRY = [0, 120, 200, 280, 400, 600, 800];

  /* 关闭操作的编号：`.pswp` 的 `pswp--open` 每出现一次就是新的一次打开。
     一次关闭流程最长持续 900（等待动画）+ 2400（重试）+ 600（复查）ms，而用户可能在
     此期间关闭 A 又打开 B；如果只按“浮层仍打开”判断是否继续，给 A 收尾的步骤会作用到 B 上。
     打开 A → 立即返回 → 100~500ms 内打开 B，300ms 档位 10/10 次 B 刚全屏就被上一次
     关闭流程的点击关闭（点击事件落在本文件的 step 中，点击时 B 的 opacity 仍在 0.001~0.04）。
     因此这里做三件事：
     ① 新一次打开开始时清除上一次所有未触发的定时器；
     ② 每次关闭都附带一份状态快照（编号 + 节点 + 当前 gid/pid），不匹配时立即放弃；
     ③ 自愈、Escape、复查都只对发起它的那一次打开有效。 */
  var galleryGen = 0, galleryClassOpen = false, galleryClassKey = '', galleryAnimIn = false,
    galleryEverSettled = false, closeTimers = [];

  function cancelCloseTimers() {
    for (var i = 0; i < closeTimers.length; i++) clearTimeout(closeTimers[i]);
    closeTimers.length = 0;
  }

  function closeTimeout(fn, ms) {
    var id = setTimeout(function () {
      var k = closeTimers.indexOf(id);
      if (k >= 0) closeTimers.splice(k, 1);
      fn();
    }, ms);
    closeTimers.push(id);
  }

  /* 看图器收起动画期间仍可能覆盖页面并拦截点击。
     收起时暂时将 pointer-events 设为 none，让后续点击到达信息流；
     重新打开或完全关闭后恢复。不要修改 display 或 opacity，以免影响站点动画。 */
  var galleryPass = {used: false, block: 0};

  function galleryPassThrough(p) {
    if (!p || p.style.pointerEvents === 'none') return;
    p.style.pointerEvents = 'none';
    galleryPass.used = false;
    galleryPass.block = 0;
    /* 如果这次点击站点没有处理（图片仍打开），700ms 后恢复点击，避免点击一直被该层拦截 */
    setTimeout(function () {
      if (p.classList.contains('pswp--open') && p.classList.contains('pswp--animated-in')) {
        galleryPassThroughEnd(p);
      }
    }, 700);
  }

  function galleryPassThroughEnd(p) {
    if (p && p.style.pointerEvents === 'none') p.style.pointerEvents = '';
    galleryPass.used = false;
    galleryPass.block = 0;
  }

  /* 视频浮层收起动画期间暂时允许点击穿透，避免遮挡下一次点击。
     根据 fade-leave 和 fade-enter 状态切换 pointer-events，不修改显示和透明度。 */
  var videoLayerPass = false;

  function syncVideoLayerPass() {
    var ly = document.querySelector('.mwb-layer');
    if (!ly) return;
    if (/leave/.test(ly.className || '')) {
      if (!videoLayerPass) {
        ly.style.pointerEvents = 'none';
        videoLayerPass = true;
        /* 如果过渡类未被移除，700ms 后恢复点击，避免整页点击一直被拦截 */
        setTimeout(function () {
          if (ly.style.pointerEvents === 'none' && !/leave/.test(ly.className || '')) {
            ly.style.pointerEvents = '';
            videoLayerPass = false;
          }
        }, 700);
      }
      return;
    }
    if (videoLayerPass) {
      ly.style.pointerEvents = '';
      videoLayerPass = false;
    }
  }

  /* 使用地址中的 gid 和 pid 标识当前图片；尚未写入地址时返回空字符串 */
  function galleryKey() {
    var s = location.hash + ' ' + location.search;
    var g = /gid=(\d+)/.exec(s), d = /pid=(\d+)/.exec(s);
    if (!g && !d) return '';
    return (g ? g[1] : '') + '/' + (d ? d[1] : '');
  }

  /* 使用图片 src 辅助区分不同图片。站点复用相同 gid/pid 时，src 仍会变化。 */
  function gallerySlideKey(p) {
    var im = p && p.querySelector('.pswp__img:not(.pswp__img--placeholder)');
    return im ? String(im.getAttribute('src') || im.src || '') : '';
  }

  function noteGalleryOpen(p) {
    p = p || document.querySelector('.pswp');
    var now = !!(p && p.classList.contains('pswp--open'));
    var anim = !!(p && p.classList.contains('pswp--animated-in'));
    var key = now ? galleryKey() : '';
    /* 以下情况视为打开新内容：浮层从关闭变为打开、图片标识变化，
       或同一节点重新完成一次开启动画。发现新内容后，取消此前安排的关闭操作。 */
    if (now && (!galleryClassOpen ||
        (key && galleryClassKey && key !== galleryClassKey) ||
        (anim && !galleryAnimIn && galleryEverSettled))) {
      galleryGen++;
      cancelCloseTimers();
    }
    galleryClassOpen = now;
    galleryClassKey = key;
    galleryAnimIn = anim;
    /* 打开动画完成或完全关闭后恢复点击；收起动画进行中（open 但没有 animated-in）保持关闭 */
    if (!now || anim) galleryPassThroughEnd(p);
    /* 记录开启动画是否已经完成。只有曾经完成后再次出现 animated-in，
       才视为重新打开，避免取消动画期间发起的关闭操作。 */
    if (!now) galleryEverSettled = false;
    else if (anim) galleryEverSettled = true;
    return now;
  }

  /* 只有打开批次、浮层节点和图片标识都未变化时，才继续执行原关闭操作 */
  function galleryIntentAlive(it) {
    if (it.gen !== galleryGen) return false;
    if (document.querySelector('.pswp') !== it.p) return false;
    // 开启动画期间可能尚未写入图片标识，此时交给后续逻辑判断
    if (it.key && galleryKey() !== it.key) return false;
    // gid/pid 相同时仍可能换图，因此还要比较图片 src
    if (it.slide && gallerySlideKey(it.p) !== it.slide) return false;
    return true;
  }

  function closeGallery() {
    var p = document.querySelector('.pswp');
    if (!p) return;
    noteGalleryOpen(p);
    var steady = function () { return p.classList.contains('pswp--animated-in'); };
    var it = {p: p, gen: galleryGen, key: galleryKey(), slide: gallerySlideKey(p),
      anim: steady()};
    /* 如果旧逻辑留下内联 display:none，先清除异常样式，再调用站点关闭流程。 */
    if (p.classList.contains('pswp--open') && p.style.display === 'none') healPswp(it);
    var step = function (i) {
      if (!galleryIntentAlive(it) || !pswpOpen()) return;
      /* animated-in 消失表示站点正在收起或打开新内容，不再重复关闭。 */
      if (it.anim && !steady()) return;
      if (i >= CLOSE_RETRY.length) { dismissGallery(it); return; }
      var b = p.querySelector('.pswp__button--close') ||
        document.querySelector('.pswp__button--close');
      if (b) { galleryPassThrough(p); b.click(); }
      closeTimeout(function () { step(i + 1); }, CLOSE_RETRY[i]);
    };
    /* 开启动画未完成时最多等待 900ms，之后仍尝试关闭，避免异常状态下无法退出。 */
    var waited = 0;
    (function begin() {
      if (!galleryIntentAlive(it) || !pswpOpen()) return;
      if (!steady() && waited < 900) {
        waited += 60;
        closeTimeout(begin, 60);
        return;
      }
      it.anim = it.anim || steady();
      step(0);
    })();
  }

  /* 重试结束后发送 PhotoSwipe 支持的 Escape 关闭事件。
     只在打开动画完成且仍属于原打开批次时发送，避免影响后来打开的内容。 */
  function dismissGallery(it) {
    if (!galleryIntentAlive(it) || !pswpOpen()) return;
    // 打开或收起动画期间不发送 Escape
    if (!it.p.classList.contains('pswp--animated-in')) return;
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true
      }));
    } catch (e) { /* 旧 WebView 不支持 KeyboardEvent 构造时，继续执行后续恢复逻辑 */ }
    closeTimeout(function () {
      if (!galleryIntentAlive(it)) return;
      if (pswpOpen()) { galleryPassThroughEnd(it.p); healPswp(it); }
      else if (it.p.style.display === 'none') healPswp(it);
    }, 600);
  }

  /* 清除旧逻辑留下的 display:none 或低 opacity 内联样式，恢复由 CSS 类控制显示。
     如果浮层仍处于打开状态，再调用一次站点关闭流程。 */
  function healPswp(it) {
    var p = it.p, dirty = false;
    if (p.style.display === 'none') { p.style.display = ''; dirty = true; }
    var op = parseFloat(p.style.opacity);
    if (!isNaN(op) && op < 0.02) { p.style.opacity = ''; dirty = true; }
    if (!dirty) return;
    closeTimeout(function () {
      if (!galleryIntentAlive(it) || !pswpOpen()) return;
      // 站点正在播放打开或收起动画时不再点击
      if (it.anim && !p.classList.contains('pswp--animated-in')) return;
      var b = p.querySelector('.pswp__button--close') ||
        document.querySelector('.pswp__button--close');
      if (b) b.click();
    }, 60);
  }
  /* 看图器不会产生历史记录，原生返回操作应先关闭浮层。 */
  window.__bwCloseGallery = closeGallery;

  /* 直接观察 .pswp 的 class 和 style，及时同步开合状态。 */
  var pswpObs = null, pswpEl = null, galleryWasOpen = null, obsLayer = null;

  /* 关闭看图器后恢复原阅读位置。
     只有原位置不在顶部、路由未变化且当前文档确实回到顶部时才恢复。
     站点关闭动画后仍会重排，因此在多个时间点检查并恢复，避免被站点覆盖。 */
  var gallerySavedY = 0, gallerySavedPath = '', galleryClosedByPop = false;

  function restoreAfterGallery() {
    var want = gallerySavedY, path = gallerySavedPath;
    if (want <= 4 || path !== location.pathname) return;
    [0, 120, 320, 600, 1000].forEach(function (t) {
      setTimeout(function () {
        if (pswpOpen() || location.pathname !== path) return;
        if ((window.pageYOffset || 0) > 4) return;
        window.scrollTo(0, want);
      }, t);
    });
  }

  function syncGalleryOverlay() {
    /* 先更新看图器状态，取消已经失效的关闭操作。
       该函数会由观察器、滚动事件和定时任务重复调用。 */
    noteGalleryOpen();
    var open = pswpOpen();
    /* 只在开合状态变化时通知原生，避免滚动和定时任务重复调用桥接。 */
    if (open !== galleryWasOpen) {
      galleryWasOpen = open;
      if (window.BwNative && window.BwNative.setGalleryOpen) {
        try { window.BwNative.setGalleryOpen(open); } catch (e) { /* 忽略处理失败 */ }
      }
      if (open) {
        /* 记录开图前的阅读位置，供关图时对照（见 restoreAfterGallery） */
        gallerySavedY = window.pageYOffset || 0;
        gallerySavedPath = location.pathname;
        galleryClosedByPop = false;
      }
      /* 浮层关闭后立即重排信息流，并在收起动画结束后再执行一次，
         避免保留动画期间的旧布局。 */
      if (!open) {
        try { masonry(); } catch (e) { /* 忽略处理失败 */ }
        setTimeout(function () { try { masonry(); } catch (e) { /* 忽略处理失败 */ } }, 420);
        restoreAfterGallery();
      }
    }
    var p = document.querySelector('.pswp');
    if (!p) {
      if (pswpObs) { try { pswpObs.disconnect(); } catch (e) { /* 忽略处理失败 */ } pswpObs = null; }
      pswpEl = null;
      obsLayer = null;
      return;
    }
    /* 页面切换后 .pswp 节点可能被替换，需要重新绑定观察器并清除旧视频层引用。 */
    if (pswpObs && p !== pswpEl) {
      try { pswpObs.disconnect(); } catch (e) { /* 忽略处理失败 */ }
      pswpObs = null;
      obsLayer = null;
    }
    if (!pswpObs) {
      try {
        /* 浮层状态变化时同步原生状态、悬浮控件位置和视频层点击行为。 */
        pswpObs = new MutationObserver(function () {
          syncGalleryOverlay();
          syncVideoLayerPass();
          overlayEdge(overlayOpen());
        });
        /* 只观察 .pswp 自身的 class 和 style，避免后代动画频繁触发回调。 */
        pswpObs.observe(p, {attributes: true, attributeFilter: ['class', 'style']});
        pswpEl = p;
      } catch (e) { pswpObs = null; pswpEl = null; }
    }
    /* 视频浮层也通过 class 和 style 表示开合状态，使用同一个观察器监听。 */
    var ly = document.querySelector('.mwb-layer');
    if (pswpObs && ly && ly !== obsLayer) {
      obsLayer = ly;
      try { pswpObs.observe(ly, {attributes: true, attributeFilter: ['class', 'style']}); } catch (e) { /* 忽略处理失败 */ }
    }
    /* 撰写页的看图器在左上角提供返回按钮，其他页面保持站点原样。 */
    var chip = p.querySelector('.bw-pswp-back');
    var want = open && !!document.querySelector('.m-reles-top');
    if (want && !chip) {
      chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'bw-pswp-back';
      chip.setAttribute('aria-label', '返回');
      chip.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ' +
        'stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 5.5 8 12l6.5 6.5"></path></svg>';
      chip.addEventListener('click', closeGallery);
      p.appendChild(chip);
    } else if (!want && chip) {
      chip.remove();
    }
    syncVideoLayerPass();
  }

  /* 将站点消息入口中的未读角标同步到悬浮导航。
     未读数仍由站点维护，这里只读取节点的内联 style 和文本。 */
  var badgeSrc = null, badgeObs = null;

  function syncMsgBadge() {
    var b = document.querySelector('#bw-nav .bw-badge');
    if (!b) return;
    var entry = document.querySelector('.lite-iconf-msg');
    var src = entry ? entry.querySelector('.m-bubble') : null;
    if (src !== badgeSrc) {
      badgeSrc = src;
      if (badgeObs) { try { badgeObs.disconnect(); } catch (e) { /* 忽略处理失败 */ } badgeObs = null; }
      /* 站点修改这个数字只改 em 的 style 与文本，不会触发 refresh 的 childList 观察器，
         所以单独观察它；节点被 Vue 替换时上面那段会重新绑定。 */
      if (src && window.MutationObserver) {
        try {
          badgeObs = new MutationObserver(function () { syncMsgBadge(); });
          badgeObs.observe(src, {attributes: true, attributeFilter: ['style', 'class'],
            characterData: true, childList: true, subtree: true});
        } catch (e) { badgeObs = null; }
      }
    }
    if (!entry) {
      /* 其他页面可能没有消息入口，此时保留上次同步的未读数，回到首页后再更新。 */
      return;
    }
    /* 入口还在、角标节点不存在 = 未读已清空（读完消息后站点会移除 em）。
       只认入口不认 em,否则清空那一刻数字会一直挂在导航栏上。 */
    if (!src) {
      if (b.textContent) b.textContent = '';
      return;
    }
    var on = src.style.display !== 'none';
    var txt = on ? (src.textContent || '').trim() : '';
    if (b.textContent !== txt) b.textContent = txt;
  }

  /* 点击编辑卡中的空白区域时，将焦点移到输入框，避免只有输入框本身可以聚焦。 */
  function watchComposeFocus() {
    var card = document.querySelector('.m-reles-nr');
    if (!card || card.__bwFocusBound) return;
    card.__bwFocusBound = true;
    card.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest || t.closest('a,button,input,label,textarea,.bw-avatar')) return;
      var ta = document.querySelector('.m-reles-con textarea');
      if (ta && document.activeElement !== ta) {
        try { ta.focus(); } catch (err) { /* 忽略处理失败 */ }
      }
    });
    /* 输入时先在捕获阶段把克隆的宽度设为与可见输入框一致 —— 站点的自增就在这次 input 中测量，
       等不到下一次 refresh */
    card.addEventListener('input', function () { syncComposeMirror(); }, true);
  }

  /* 站点给的"公开"只有一个地球图标 + 两个字,读起来像两件东西、也不知道能点。
     在字样后面补一枚矢量下拉箭头,让"地球 + 公开 + ▾"读成一个可见性选择器。 */
  function paintComposeCaret() {
    var list = document.querySelectorAll('.m-fcb-col .visible h4');
    for (var i = 0; i < list.length; i++) {
      if (list[i].querySelector('.bw-caret')) continue;
      var box = document.createElement('span');
      box.className = 'bw-ico bw-caret';
      box.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ' +
        'stroke-linecap="round" stroke-linejoin="round"><path d="M6.4 9.8 12 15.2l5.6-5.4"></path></svg>';
      list[i].appendChild(box);
    }
  }

  /* 在编辑卡左上角插入头像副本，不移动 Vue 管理的原节点。
     尺寸和圆角设置在外层容器上，避免 dark_fix.js 的图片处理放大头像边距。 */
  function placeComposeAvatar() {
    var card = document.querySelector('.m-reles-nr');
    var src = document.querySelector('.m-ruser-img');
    if (!card || !src || !src.src) return;
    var box = card.querySelector('.bw-avatar');
    if (!box) {
      box = document.createElement('span');
      box.className = 'bw-avatar';
      var im = document.createElement('img');
      im.alt = '';
      box.appendChild(im);
      card.insertBefore(box, card.firstChild);
    }
    var img = box.querySelector('img');
    if (img && img.getAttribute('src') !== src.src) img.setAttribute('src', src.src);
  }

  function profileUrl(c) {
    if (!c || !c.uid) return '';
    return 'https://m.weibo.cn/profile/' + c.uid +
      (c.user_token ? '?user_token=' + encodeURIComponent(c.user_token) : '');
  }

  function loadConfig(cb) {
    cfgRequested = true;
    if (location.hostname !== 'm.weibo.cn') {
      if (cb) cb(null);
      return;
    }
    try {
      /* 登录状态用于决定是否清除 Cookie，必须禁用缓存并附加时间戳。 */
      fetch('/api/config?_=' + Date.now(), {credentials: 'include', cache: 'no-store'})
        .then(function (r) { return r.json(); })
        .then(function (j) {
          cfg = (j && j.data) || null;
          /* 登录或 SSO 返回后，接口可能短暂返回未登录。延迟复查一次，
             确认仍未登录才通知原生，避免误清 Cookie。 */
          if (cfg && !cfg.login) {
            setTimeout(function () {
              fetch('/api/config?_=' + Date.now(), {credentials: 'include', cache: 'no-store'})
                .then(function (r) { return r.json(); })
                .then(function (k) {
                  var again = (k && k.data) || null;
                  // 复查结果需要写回 cfg，供“我的”入口使用最新登录状态
                  if (again) cfg = again;
                  if (again && !again.login && window.BwNative && window.BwNative.needLogin) {
                    window.BwNative.needLogin();
                  }
                })
                .catch(function () { /* 网络失败不当作未登录 */ });
            }, 1200);
          }
          if (cb) cb(cfg);
        })
        .catch(function () { if (cb) cb(null); });
    } catch (e) { /* 忽略处理失败 */ if (cb) cb(null); }
  }

  var lastHomeTap = 0;
  var homeTapClicked = false;

  /* 未登录时通过原生打开登录页，由原生按需清除 Cookie，避免访客会话导致重定向。 */
  function goLogin() {
    if (window.BwNative && window.BwNative.requestLogin) {
      window.BwNative.requestLogin();
      return;
    }
    if (window.BwNative && window.BwNative.toast) window.BwNative.toast('请先登录微博');
  }

  /* 双击首页按钮时播放刷新动画。
     重新触发前移除类并读取 offsetWidth，确保浏览器再次执行动画。 */
  function cueRefresh() {
    var it = document.querySelector('.bw-nav-item[data-k="home"]');
    if (!it) return;
    it.classList.remove('bw-refreshing');
    void it.offsetWidth;
    it.classList.add('bw-refreshing');
  }

  /* 从其他主入口返回首页时优先使用站点路由，保留文档、导航和阅读位置。
     上一条历史是首页时直接后退；其他情况通过路由打开首页，失败后再整页跳转。 */
  var homeNavAt = 0;
  function goHomeInApp() {
    var navNow = Date.now();
    /* 连点两下时第一下已经在切路由,第二下要忽略:否则 back 尚未落地又 push 一条首页 */
    if (navNow - homeNavAt < 500) return;
    homeNavAt = navNow;
    var appEl = document.getElementById('app');
    var vm = appEl && appEl.__vue__;
    var router = vm && vm.$router;
    if (router && typeof router.push === 'function') {
      if (homeInBack) {
        homeInBack = false;
        history.back();
        return;
      }
      try {
        var ret = router.push('/');
        if (ret && typeof ret.catch === 'function') {
          ret.catch(function () {
            if (!/^\/(index(\.html)?)?$/.test(location.pathname)) location.href = 'https://m.weibo.cn/';
          });
        }
        return;
      } catch (e) { /* 路由跳转失败时继续使用整页跳转 */ }
    }
    location.href = 'https://m.weibo.cn/';
  }

  function act(k) {
    if (k === 'home') {
      var p = location.pathname;
      if (/^\/(index(\.html)?)?$/.test(p)) {
        var y = window.pageYOffset || 0;
        var btn = document.querySelector('.refresh-btn');
        /* 优先点击站点的 .refresh-btn 返回顶部并刷新列表，
           让站点同步处理窗口化列表，避免自行滚动留下空白间距。 */
        var now = Date.now();
        /* 双击判定放在回顶分支之前：页面滚动到中间时，第一下已经通过站点控件回到顶部并
           刷新列表，第二下仍要播放刷新动画，不再因为 y 已经变成 0 而只走一次空滚动。 */
        if (now - lastHomeTap < 500) {
          var alreadyClicked = homeTapClicked;
          lastHomeTap = 0;
          homeTapClicked = false;
          cueRefresh();
          if (!alreadyClicked && btn) btn.click();
          return;
        }
        lastHomeTap = now;
        /* 优先点击站点的 .refresh-btn 返回顶部并刷新列表，
           让站点同步处理窗口化列表，避免自行滚动留下空白间距。 */
        if (y > 4 && btn) {
          homeTapClicked = true;
          btn.click();
          return;
        }
        homeTapClicked = false;
        window.scrollTo({top: 0, behavior: 'smooth'});
        /* 备用处理：没有 .refresh-btn 时才自行滚动，滚动结束后轻微移动 2 像素（分两帧执行，
           合在一帧会被合并掉），触发站点重新执行回收/补插 */
        setTimeout(function () {
          try {
            if ((window.pageYOffset || 0) > 4 || document.querySelector('.refresh-btn')) return;
            window.scrollBy(0, 2);
            setTimeout(function () { try { window.scrollBy(0, -2); } catch (e) { /* 忽略处理失败 */ } }, 60);
          } catch (e) { /* 忽略处理失败 */ }
        }, 700);
        return;
      }
      lastHomeTap = 0;
      homeTapClicked = false;
      goHomeInApp();
      return;
    }
    lastHomeTap = 0;
    homeTapClicked = false;
    var map = {search: '.nav-search', msg: '.lite-iconf-msg', me: '.lite-iconf-profile'};
    /* 已知未登录时不再代理站点那个入口（未登录时它没有渲染，代理到别处也没有作用） */
    if (k === 'me' && cfg && !cfg.uid) {
      goLogin();
      return;
    }
    var target = document.querySelector(map[k]);
    if (target) {
      target.click();
      return;
    }
    // 当前页面顶栏没有该入口(消息页/搜索页/正文页):走站点路由直达
    if (k !== 'me') {
      location.href = OFF_PAGE_URL[k];
      return;
    }
    if (cfg && cfg.uid) {
      location.href = profileUrl(cfg);
      return;
    }
    loadConfig(function (c) {
      var url = profileUrl(c);
      if (url) {
        location.href = url;
      } else if (c) {
        /* 查到了、确实没登录 */
        goLogin();
      } else if (window.BwNative && window.BwNative.toast) {
        /* 没查到（/api/config 请求失败）：不能当成未登录并跳转到登录页、清除 Cookie */
        window.BwNative.toast('请先登录微博');
      }
    });
  }

  // 向上滚动内容时收起导航和发博按钮，反向滚动时恢复。
  // 使用状态保持，避免滚动超过阈值后导航无法再次显示。
  var SCROLL_HIDE_AT = 200;
  var lastY = -1;
  var scrollHide = false;
  /* 页面切换和滚动位置恢复期间，不按滚动方向收起导航。
     检测到用户主动滚动后再恢复判断，避免位置还原被当作用户上滑。 */
  var scrollRestoreGuard = true;
  function noteUserScrollIntent() { scrollRestoreGuard = false; }
  try {
    document.addEventListener('touchstart', noteUserScrollIntent, {passive: true, capture: true});
    document.addEventListener('mousedown', noteUserScrollIntent, {passive: true, capture: true});
    document.addEventListener('wheel', noteUserScrollIntent, {passive: true, capture: true});
    document.addEventListener('keydown', function (e) {
      var k = e.key;
      if (k === 'ArrowUp' || k === 'ArrowDown' || k === 'PageUp' || k === 'PageDown' ||
          k === ' ' || k === 'Spacebar' || k === 'Home' || k === 'End') scrollRestoreGuard = false;
    }, true);
  } catch (e) { /* 忽略处理失败 */ }

  /* 正文页根据当前头像位置计算评论条的隐藏阈值。
     无法取得头像位置时使用 40；平板不启用该阈值。 */
  var DEEP_HIDE_FALLBACK = 40;
  function deepHideAt() {
    /* 平板不参与收起:悬浮导航/操作栏本来就不在内容列上;评论条本身也只在
       手机档有"压在评论列表上"的问题。这里给一个大到不会触发的值,让平板的
       收起状态与改动前一致。 */
    if (window.matchMedia('(min-width: 768px)').matches) return SCROLL_HIDE_AT;
    var img = document.querySelector('.lite-page-wrap .m-img-box img');
    if (!img) return DEEP_HIDE_FALLBACK;
    var r = img.getBoundingClientRect();
    if (!r.height) return DEEP_HIDE_FALLBACK;
    var ballBottom = 54;                       // 固定版返回球下沿(14 + 40),只用于这条阈值
    var docTop = r.top + (window.pageYOffset || 0);
    // 头像未被滚走时:滚到"旧返回球覆盖头像中部"才算遮住( 79 + 32/2 - 54 = 41)
    return Math.max(12, Math.round(docTop + r.height / 2 - ballBottom));
  }

  function trackScroll(y) {
    if (lastY >= 0 && Math.abs(y - lastY) > 3) {
      if (!scrollRestoreGuard) {
        var at = SCROLL_HIDE_AT;
        if (/^\/(status|detail|comments|attitudes)\//.test(location.pathname)) {
          at = deepHideAt();
        }
        scrollHide = y > lastY ? y > at : false;
      }
    }
    lastY = y;
    return scrollHide;
  }

  /** 判断站点视频浮层是否正在全屏显示；信息流中的内联视频不算 */
  function videoLayerOpen() {
    var el = document.querySelector('.video-player.mwb-layer, .mwb-layer');
    if (!el) return false;
    /* 和 pswpOpen/sheetOpen 一样先看可见性再量尺寸：这一层收起时站点通常把尺寸变为 0x0，
       但并非每条路径都会这样（它的内联 display:none 要等自身收起动画结束才写入）。
       只判断尺寸的话，一个“不可见但仍占满屏”的容器会让悬浮件一直隐藏。 */
    if (el.style.display === 'none') return false;
    var cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    var r = el.getBoundingClientRect();
    return r.width >= window.innerWidth * .6 && r.height >= window.innerHeight * .6;
  }

  function pswpCachedEl() {
    var el = pswpOpen.__el;
    if (el && el.isConnected) return el;
    var now = Date.now();
    if (!el && pswpOpen.__missAt && now - pswpOpen.__missAt < 400) return null;
    el = document.querySelector('.pswp');
    pswpOpen.__el = el || null;
    pswpOpen.__missAt = el ? 0 : now;
    return el;
  }

  /* 判断全屏看图器是否打开，打开时隐藏悬浮导航和发博按钮。 */
  function pswpOpen() {
    var el = pswpCachedEl();
    if (!el) return false;
    // 先检查内联样式与开合类，未打开时不计算样式和尺寸
    if (el.style.display === 'none' || !el.classList.contains('pswp--open')) return false;
    var cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    var r = el.getBoundingClientRect();
    return r.width >= window.innerWidth * .6 && r.height >= window.innerHeight * .6;
  }

  /* 判断卡片“更多”菜单是否打开，打开时隐藏悬浮导航，避免显示在遮罩上方。 */
  function sheetOpen() {
    var el = document.querySelector('.m-wpbtn-lbox');
    if (!el) return false;
    var cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  /* 缓存黑底浮层状态，供系统栏颜色同步使用，避免在滚动处理中重复查询。 */
  var mediaLayerWasOpen = false;

  function overlayOpen() {
    /* 黑底满屏的两个浮层单独记录一次，供 syncMediaBars 使用（见那里的注释） */
    var media = videoLayerOpen() || pswpOpen();
    mediaLayerWasOpen = media;
    /* 卡片"..."菜单那层是白底面板,只算“有元素遮挡悬浮件”,不算黑底 */
    return media || sheetOpen();
  }

  /* 黑底视频层和看图器打开时，通知原生切换系统栏颜色。 */
  var mediaBarsSent = null;
  function syncMediaBars() {
    if (mediaLayerWasOpen === mediaBarsSent) return;
    if (!window.BwNative || !BwNative.setMediaBars) return;
    try {
      BwNative.setMediaBars(mediaLayerWasOpen);
      mediaBarsSent = mediaLayerWasOpen;
    } catch (e) { /* 忽略处理失败 */ }
  }

  /* 根据主入口和浮层状态更新导航、发博按钮与刷新按钮的显示状态。 */
  var lastHidden = false;

  function syncOverlayChrome(ov, light) {
    var immersive = !isMainTab() || ov;
    var navEl = document.getElementById('bw-nav');
    if (navEl) {
      navEl.style.display = immersive ? 'none' : 'flex';
      navEl.classList.toggle('bw-scroll-hide', lastHidden);
    }
    var root = document.documentElement;
    var fabEl = document.getElementById('bw-fab');
    var disc = searchDiscuss();
    var hasReleas, hasRefresh;
    if (light) {
      hasReleas = ovFacts.hasReleas;
      hasRefresh = ovFacts.hasRefresh;
    } else {
      hasReleas = !!document.querySelector('.lite-iconf-releas');
      hasRefresh = !!document.querySelector('.refresh-btn');
      ovFacts.hasReleas = hasReleas;
      ovFacts.hasRefresh = hasRefresh;
    }
    /* 有那条讨论栏时:球顶替它(主题样式在 theme.js 按这个类切换) */
    root.classList.toggle('bw-fab-disc', !!disc);
    if (fabEl) {
      fabEl.classList.toggle('bw-hide',
        disc ? ov : (immersive || !hasReleas));
      fabEl.classList.toggle('bw-scroll-hide', lastHidden);
    }
    /* 刷新球只在“站点自己的 .refresh-btn 在页面中”时显示 —— 它代理该控件，
       没有目标控件就无法工作。讨论条那页（球替代讨论条）也不算信息流页，一并隐藏。
       与发博球在同一处判定，避免两条路径分别判断、相差 250ms。 */
    var fresEl = document.getElementById('bw-fres');
    if (fresEl) {
      fresEl.classList.toggle('bw-hide',
        !!disc || immersive || !hasRefresh);
    }
  }

  /* 浮层状态变化时立即更新悬浮控件，不等待下一次滚动或 DOM 变化。 */
  var ovWasOpen = null;
  var ovFacts = { hasReleas: false, hasRefresh: false };

  function overlayEdge(ov) {
    /* 黑底浮层和其他浮层可能先后打开，需要单独同步系统栏颜色。 */
    syncMediaBars();
    if (ov === ovWasOpen) return;
    ovWasOpen = ov;
    syncOverlayChrome(ov);
    // 同步返回、设置和操作控件的显示状态
    syncFloatChrome(document.documentElement.classList.contains('bw-deep'), lastHidden);
    /* 收起这一头沿用看图器收合动画的时长再补一次：动画期间尺寸还是满屏 */
    if (!ov) {
      setTimeout(function () {
        syncOverlayChrome(overlayOpen());
        syncFloatChrome(document.documentElement.classList.contains('bw-deep'), lastHidden);
        syncMediaBars();
      }, 420);
    }
  }

  /* 隐藏“打开 App 查看更多精彩内容”等引导浮层。
     按文案、尺寸和层级共同判断，避免误隐藏普通确认框。 */
  var NAG_RE = /(打开|前往|进入|使用)\s*(微博)?\s*(APP|App|app)|查看更多精彩内容|(APP|App)\s*内(打开|查看)|下载\s*(微博)?\s*(APP|App|app)|微博内打开/;
  var NAG_TEXT = { '微博内打开': 1, '打开app': 1, '打开微博app': 1, '在app内打开': 1,
    '前往app': 1, '下载app': 1, 'app内打开': 1, '打开微博': 1, '查看更多精彩内容': 1 };

  /* 引导浮层通常在页面或路由变化时出现，限制检查频率，避免滚动时反复遍历文档。
     文案只读零子元素或小容器节点的文本，不对整页卡片容器拼接 textContent。 */
  var nagAt = 0;
  function killAppNags() {
    if (!document.body) return;
    var now = Date.now();
    if (now - nagAt < 1500) return;
    nagAt = now;
    var hidAny = false;
    var vw = window.innerWidth, vh = window.innerHeight;
    var nodes = document.querySelectorAll('div, a, span, button');
    for (var k = 0; k < nodes.length; k++) {
      var e = nodes[k];
      var ce = e.childElementCount;
      var isLeaf = ce === 0;
      if (!isLeaf) {
        if (ce > 3) continue;
        var kids = e.children, allLeaf = true;
        for (var c = 0; c < kids.length; c++) { if (kids[c].childElementCount > 0) { allLeaf = false; break; } }
        if (!allLeaf) continue;
      }
      var raw = e.textContent || '';
      if (raw.length < 4 || raw.length > 90) continue;
      var tLow = raw.replace(/\s+/g, '').toLowerCase();
      var exact = NAG_TEXT[tLow] === 1;
      if (!exact && !NAG_RE.test(raw)) continue;
      if (e.style.display === 'none' || window.getComputedStyle(e).display === 'none') continue;

      if (exact && isLeaf) {
        var r2 = e.getBoundingClientRect();
        if (r2.width < 30 || r2.height < 16) continue;
        var up = e, fixed = false;
        for (var d = 0; up && up !== document.body && d < 8; up = up.parentElement, d++) {
          if (window.getComputedStyle(up).position === 'fixed') { fixed = true; break; }
        }
        if (!fixed) continue;
        e.style.setProperty('display', 'none', 'important');
        hidAny = true;
        continue;
      }

      /* 组合文案向上找到最近的定位弹层容器再判断，不把整页根节点误判为弹窗 */
      var target = null;
      for (var u = e; u && u !== document.body && u !== document.documentElement; u = u.parentElement) {
        var cs = window.getComputedStyle(u);
        if (cs.display === 'none' || cs.visibility === 'hidden') break;
        if (cs.position === 'fixed' || cs.position === 'absolute') {
          var z = parseInt(cs.zIndex, 10) || 0;
          if (z >= 500) {
            var r = u.getBoundingClientRect();
            if (r.width >= vw * .5 && r.height >= vh * .25) target = u;
          }
          break;
        }
      }
      if (!target) continue;
      target.style.setProperty('display', 'none', 'important');
      hidAny = true;
      var p = target.parentElement;
      if (p) {
        for (var j = 0; j < p.children.length; j++) {
          var s = p.children[j];
          if (s === target) continue;
          var scs = window.getComputedStyle(s);
          if (scs.position !== 'fixed') continue;
          if (!/mask|overlay|layer|bg-mask/.test((s.className || '').toString())) continue;
          s.style.setProperty('display', 'none', 'important');
        }
      }
    }
    /* 只在本次确实隐藏了弹层时才解除滚动锁定，不碰站点其它弹层设置的 overflow */
    if (hidAny && document.body.style.overflow === 'hidden' && !overlayOpen()) {
      document.body.style.overflow = '';
    }
  }

  /* ===== 内页悬浮控件 ===== */
  /* 代理站点的返回、设置、评论、转发和点赞按钮，保留站点原有行为。 */
  var WIDE = window.matchMedia ? window.matchMedia('(min-width: 768px)') : {matches: false};
  /* 不同页面使用不同的站点返回入口。
     优先选择可见节点，避免与页面已有的返回按钮重复显示。 */
  var BACK_SEL = '.lite-page-top .nav-left, .prf-topbar .nav-left, ' +
    '.module-topbar .iconf_navbar_back, a.back-header, .m-reles-top .m-font-arrow-left, ' +
    '.ntop-nav .nt-left, ' +
    /* 服务端卡片页的返回按钮也加入判断，避免重复显示。 */
    '.m-top-bar .m-font-arrow-left, .m-top-bar .m-top-bar__back';

  function firstVisible(sel) {
    var all = document.querySelectorAll(sel);
    for (var i = 0; i < all.length; i++) {
      var r = all[i].getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return all[i];
    }
    return all.length ? all[0] : null;
  }

  /* firstVisible 在"全都不可见"时会退回第一个节点(那正是要代理点击的目标),
     所以"站点自己的返回是否真的在屏幕上"要单独量一次 */
  function onScreen(e) {
    if (!e) return false;
    var r = e.getBoundingClientRect();
    return r.width > 4 && r.height > 4;
  }

  /* 仅首页、搜索落地页、消息主页和我的页面保留底部导航。
     搜索结果、私信会话和他人主页按内页处理。 */
  function isMainPath(p, s) {
    s = s || '';
    if (/^\/(index\.html)?$/.test(p)) return true;
    if (/^\/(my|profile)(\/|\?|$)/.test(p)) return true;
    if (/^\/message\/?$/.test(p)) return true;
    if (/^\/search/.test(p) && s.indexOf('q=') === -1 && s.indexOf('q%3D') === -1) return true;
    return false;
  }
  function isMainTab() {
    return isMainPath(location.pathname, location.search || '');
  }
  /* 消息主页保留底部导航和返回按钮；消息子页按内页处理。 */
  var SET_SEL = '.prf-topbar .nav-right';
  var ACTS = [
    {k: 'cmt', label: '评论', icon: ICONS.cmt, sel: '.lite-page-editor .box-left'},
    {k: 'rt', label: '转发', icon: ICONS.rt, sel: '.lite-page-editor .lite-iconf-report'},
    {k: 'like', label: '赞', icon: ICONS.like, sel: '.lite-page-editor .lite-iconf-like'}
  ];

  /* 向 body 发送一次框外触摸，让站点收起已展开的编辑条或表情面板。 */
  function tapOutsideBody() {
    try {
      var t = new Touch({identifier: 1, target: document.body, clientX: 1, clientY: 1});
      document.body.dispatchEvent(new TouchEvent('touchstart', {
        bubbles: true, cancelable: true, touches: [t], changedTouches: [t]}));
      return true;
    } catch (e) { return false; }
  }

  function buildFloatChrome() {
    if (!document.getElementById('bw-fback')) {
      var b = document.createElement('div');
      b.id = 'bw-fback';
      b.innerHTML = ICONS.back;
      document.documentElement.appendChild(b);
      b.addEventListener('click', function () {
        var t = firstVisible(BACK_SEL);
        if (t) { t.click(); return; }
        history.back();
      });
    }
    // 主页顶栏右侧还有"设置"入口,收掉顶栏时不能把它一起丢掉
    if (!document.getElementById('bw-fset')) {
      var st = document.createElement('div');
      st.id = 'bw-fset';
      st.textContent = '设置';
      document.documentElement.appendChild(st);
      st.addEventListener('click', function () {
        var t = document.querySelector(SET_SEL);
        if (t) t.click();
      });
    }
    if (!document.getElementById('bw-acts')) {
      var a = document.createElement('div');
      a.id = 'bw-acts';
      var html = '';
      for (var i = 0; i < ACTS.length; i++) {
        html += '<div class="bw-act" data-k="' + ACTS[i].k + '">' +
          ACTS[i].icon + '<span>' + ACTS[i].label + '</span></div>';
      }
      a.innerHTML = html;
      document.documentElement.appendChild(a);
      a.addEventListener('click', function (e) {
        var item = e.target && e.target.closest ? e.target.closest('.bw-act') : null;
        if (!item) return;
        var def = null;
        for (var i = 0; i < ACTS.length; i++) if (ACTS[i].k === item.getAttribute('data-k')) def = ACTS[i];
        if (!def) return;
        var target = firstVisible(def.sel);
        if (target) { target.click(); return; }
        /* 评论框展开后，转发和点赞按钮可能暂时不在 DOM 中。
           先让站点收起评论框，再重新查找目标按钮。 */
        var ta = document.querySelector('.lite-page-editor textarea');
        if (!ta) return;
        if (def.k === 'cmt') {
          /* 已经展开了,再点评论就是把光标交回输入框(不该收起重开,那会清掉正在写的字) */
          try { ta.focus(); } catch (err) { /* 忽略处理失败 */ }
          return;
        }
        if (!tapOutsideBody()) return;
        setTimeout(function () {
          var el = firstVisible(def.sel);
          if (el) el.click();
        }, 0);
      });
    }
  }

  /* ===== 首页分组选择框 ===== */
  /* 弹层开合仍由站点处理。这里同步纵向位置，并在点击外部时关闭弹层。 */
  var DROP_SEL = '.lite-nav-sublist';
  var TRIG_SEL = 'ul.nav_item li.cur span';

  function dropAnchor() {
    var tb = document.querySelector('.lite-topbar.main-top');
    var bottom = tb ? tb.getBoundingClientRect().bottom : 0;
    if (!(bottom > 0)) return -1;          /* 顶栏已滚走/收起:返回 -1 表示不该再显示 */
    document.documentElement.style.setProperty('--bw-drop-top', Math.round(bottom + 6) + 'px');
    return bottom;
  }

  /* 等待 Vue 移除弹层，避免同一次连续操作重复点击触发器。 */
  var dropClosing = false;
  function closeDrop() {
    if (dropClosing) return;
    var t = document.querySelector(TRIG_SEL);
    if (!t) return;
    dropClosing = true;
    t.click();
    setTimeout(function () { dropClosing = false; }, 400);
  }

  /* 分组弹层使用内部滚动，展开时通知原生暂停下拉刷新。 */
  var dropTold = null;
  function tellDrop(open) {
    if (dropTold === open) return;
    try {
      if (window.BwNative && window.BwNative.setGroupDrop) {
        window.BwNative.setGroupDrop(open);
      }
      dropTold = open;
    } catch (e) { /* 忽略处理失败 */ }
  }

  function syncDrop() {
    var pop = document.querySelector(DROP_SEL);
    if (!pop) {
      dropClosing = false;
      tellDrop(false);
      return;
    }
    tellDrop(true);
    if (dropClosing) return;
    if (dropAnchor() < 0) closeDrop();     /* 顶栏不在屏幕上了,弹层不该独自飘着 */
  }

  /* 每份文档只注册一次，避免重复注入后多次点击触发器。 */
  try {
    if (!window.__bwDropBound) {
      window.__bwDropBound = true;
      document.addEventListener('click', function (e) {
        var pop = document.querySelector(DROP_SEL);
        var t = e && e.target;
        if (!pop || !t || t.nodeType !== 1) return;
        var trig = document.querySelector(TRIG_SEL);
        if (trig && (t === trig || trig.contains(t))) { dropAnchor(); return; }  /* 触发器自己管开合 */
        if (pop === t || pop.contains(t)) return;                                /* 选中分组由站点自己关闭 */
        if (t.closest && t.closest('#bw-nav, #bw-fab, #bw-fres, #bw-fback, #bw-fset, #bw-acts')) return;
        closeDrop();
      }, true);
    }
  } catch (e) { /* 忽略处理失败 */ }

  /* 及时同步评论框展开状态，避免站点底栏短暂显示。 */
  var edObs = null, edTarget = null;
  function syncEditorClass() {
    var open = !!(edTarget && edTarget.querySelector('textarea'));
    document.documentElement.classList.toggle('bw-editor-open', open);
    syncPanelGesture(true);
  }
  /* 向原生上报表情面板位置，避免面板内的横向滑动触发系统返回。
     每份文档至少上报一次；没有面板时发送空矩形。 */
  var lastPanelRect = null;
  /* 调整表情面板翻页：移动超过 0.3 页宽，或快速滑动且移动超过 24px 时翻页。
     收尾时长按剩余距离和松手速度计算，限制为 200~460ms，仅在本次翻页中生效。 */
  function patchRelease(vm) {
    if (vm.__bwRel || typeof vm.onPanEnd !== 'function') return;
    vm.__bwRel = true;
    var relDur = 0, until = 0;
    /* 仅在本次翻页期间修改时长，避免影响分类切换动画。 */
    function setRel(n) {
      relDur = n;
      until = n ? performance.now() + n + 60 : 0;
    }
    var origEnd = vm.onPanEnd;
    vm.onPanEnd = function (t) {
      var i0 = vm.pageIndex;
      var d = (t && t.deltaX) || 0;
      var dist = Math.abs(d);
      /* velocityX：Hammer 按最后两个采样点计算的瞬时速度（px/ms），即松手时的速度 */
      var v = Math.abs((t && t.velocityX) || 0);
      var w = vm.pageWidth || 0;
      var flip = w > 0 && dist > w * 0.3;
      if (!flip && v > 0.25 && dist > 24) flip = true;
      setRel(0);
      origEnd.call(vm, t);
      if (flip && vm.pageIndex === i0) {
        try { if (d < 0) { vm.goNext(); } else { vm.goPrev(); } } catch (e) { /* 忽略处理失败 */ }
      }
      if (w > 0 && vm.pageIndex !== i0) {
        var ms = Math.round((w - dist) / Math.max(v, 0.9));
        setRel(ms < 200 ? 200 : (ms > 460 ? 460 : ms));
      }
    };
    /* 与站点在同一次 DOM 更新中写入动画时长，避免后续修改中断动画。 */
    var origDur = vm.calcTransitionDuration;
    vm.calcTransitionDuration = function (p) {
      var s = origDur.call(vm, p);
      return (s === '200ms' && relDur && performance.now() < until) ? relDur + 'ms' : s;
    };
  }
  function syncPanelGesture(forceQuery) {
    try {
      if (!(window.BwNative && BwNative.setPanelGesture)) return;
      var g = (syncPanelGesture.__el && syncPanelGesture.__el.isConnected) ? syncPanelGesture.__el : null;
      if (!g && (forceQuery || lastPanelRect !== '')) {
        g = document.querySelector('#app .emotionGroups');
      }
      syncPanelGesture.__el = g || null;
      if (g) {
        var ta = g.querySelector('.touchArea');
        var v = ta && ta.__vue__;
        for (var i = 0; v && i < 4; i++) {
          if (typeof v.onPanEnd === 'function' && v.emotionPages) { patchRelease(v); break; }
          v = v.$parent;
        }
      }
      var key = '';
      if (g) {
        var r = g.getBoundingClientRect();
        if (r.width > 10 && r.height > 10) {
          key = [Math.round(r.left), Math.round(r.top),
                 Math.round(r.width), Math.round(r.height)].join(',');
        }
      }
      if (key === lastPanelRect) return;
      lastPanelRect = key;
      if (key) {
        var a = key.split(',');
        BwNative.setPanelGesture(+a[0], +a[1], +a[2], +a[3]);
      } else {
        BwNative.setPanelGesture(0, 0, 0, 0);
      }
    } catch (e) { /* 忽略处理失败 */ }
  }
  try {
    window.addEventListener('resize', syncPanelGesture, true);
  } catch (e) { /* 忽略处理失败 */ }
  function watchEditor() {
    var ed = document.querySelector('.lite-page-editor');
    if (ed === edTarget) return;
    edTarget = ed;
    if (edObs) {
      try { edObs.disconnect(); } catch (e) { /* 忽略处理失败 */ }
      edObs = null;
    }
    if (!ed) { syncEditorClass(); return; }
    try {
      edObs = new MutationObserver(syncEditorClass);
      edObs.observe(ed, {childList: true, subtree: true, characterData: true, attributes: true});
    } catch (e) { /* 忽略处理失败 */ }
    syncEditorClass();
  }

  /* ===== 文档占位层 =====
     列表清空或重建时临时补足文档高度，避免目标滚动位置被浏览器截断。
     真实内容达到所需高度后，由 padCheck 移除占位层。 */
  var docPad = null;   // {el, h, need}
  function naturalDocH() {
    return (document.documentElement.scrollHeight || 0) - (docPad ? docPad.h : 0);
  }
  function padTo(need) {
    var h = Math.max(0, Math.ceil(need - naturalDocH()));
    if (!h) { padClear(); return; }
    if (!docPad) padCreate();
    docPad.need = need;
    if (docPad.h !== h) { docPad.el.style.height = h + 'px'; docPad.h = h; }
  }
  /* 先将占位层提高到 h0，后续 padTo 再按实际缺口调整。 */
  function padForce(h0) {
    if (!docPad) { padCreate(); docPad.h = 0; }
    if (docPad.h < h0) { docPad.el.style.height = h0 + 'px'; docPad.h = h0; }
  }
  function padCreate() {
    var el = document.createElement('div');
    el.className = 'bw-doc-pad';
    document.documentElement.appendChild(el);
    docPad = {el: el, h: 0, need: 0};
  }
  function padClear() {
    if (!docPad) return;
    if (docPad.el.parentNode) docPad.el.parentNode.removeChild(docPad.el);
    docPad = null;
  }
  /* 内容足够高后移除占位层；列表重建或位置恢复期间继续保留。 */
  function padCheck() {
    if (docPad && !tabHoldRaf && !anchorActive && naturalDocH() >= docPad.need) padClear();
  }

  /* ===== 吸顶分组栏 =====
     点击已吸顶的页签时保留滚动位置，避免站点清空和重建列表导致页面跳回顶部。
     捕获阶段先补足文档高度，点击任务内恢复位置，再观察列表重建并同步吸顶状态。
     未吸顶的页签不处理，用户触摸屏幕后停止恢复。 */
  function pinnedBar() {
    /* 按实际位置判断是否吸顶，不只读取 .fixed 类。 */
    var frag = document.querySelector('.m-top-nav');
    frag = frag && (frag.closest('.module-page-fragment') || frag);
    if (!frag) return null;
    if (window.getComputedStyle(frag).position !== 'fixed') return null;
    return frag.getBoundingClientRect().top <= 1 ? frag : null;
  }

  function barPinY() {
    /* 返回分组栏占位壳的文档顶位置；向上取整与站点吸顶判断保持一致。 */
    var ph = document.querySelector('.m-top-nav-wrapper');
    if (!ph) return null;
    var r = ph.getBoundingClientRect();
    if (!r.height) return null;
    return Math.ceil(r.top + (window.pageYOffset || 0));
  }

  function listCards() {
    /* "新列表挂上了没有":搜索结果页看微博卡 .card9,热搜榜那族看榜单行 */
    return document.querySelectorAll('.card9, .card-list .card4').length;
  }

  var tabHoldRun = 0, tabHoldRaf = 0, tabHoldPend = null;
  function tabHoldStep(y) {
    /* 头部(话题卡之类)跟着分组换,吸顶位会变:以当下量到的为准 */
    syncBarFixed();
    var now = barPinY();
    if (now !== null) y = now;
    padTo(y + window.innerHeight);
    if (Math.abs((window.pageYOffset || 0) - y) > 1) window.scrollTo(0, y);
    return y;
  }
  function tabHoldStart(y) {
    if (tabHoldPend === null) return;
    y = tabHoldPend;
    tabHoldPend = null;
    var run = ++tabHoldRun;
    if (tabHoldRaf) { cancelAnimationFrame(tabHoldRaf); tabHoldRaf = 0; }
    /* 点击任务内先恢复位置，占位高度由后续动画帧重新计算。 */
    if (Math.abs((window.pageYOffset || 0) - y) > 1) window.scrollTo(0, y);
    var t0 = Date.now(), seen = 0;
    var step = function () {
      tabHoldRaf = 0;
      if (run !== tabHoldRun) return;
      y = tabHoldStep(y);
      if (Date.now() - t0 > 4000 || (listCards() && ++seen > 12)) { tabHoldRun++; padCheck(); return; }
      tabHoldRaf = requestAnimationFrame(step);
    };
    tabHoldRaf = requestAnimationFrame(step);
  }
  function tabHoldStop() {
    tabHoldRun++;
    tabHoldPend = null;
    if (tabHoldRaf) { cancelAnimationFrame(tabHoldRaf); tabHoldRaf = 0; }
  }

  var floatRefs = { back: null, editor: null, tbar: null, prf: false };
  function syncFloatChrome(deep, hidden, ov, light) {
    var wide = WIDE.matches;
    var hcls = document.documentElement.classList;
    var inner = !isMainTab() || /^\/message\/?$/.test(location.pathname) || floatRefs.prf;
    var reading = deep || hcls.contains('bw-page-me') || hcls.contains('bw-cardpage');
    var chrome = hidden && reading && !hcls.contains('bw-editor-open');
    if (!light) {
      var editorQ = document.querySelector('.lite-page-editor');
      watchEditor();
      buildFloatChrome();
      var fb = document.getElementById('bw-fback');
      var acts = document.getElementById('bw-acts');
      var set = document.getElementById('bw-fset');
      var video = ov !== undefined ? ov : overlayOpen();
      /* 内页优先代理站点返回控件，没有目标时使用 history.back()。
         消息主页保留返回按钮；旧版个人主页隐藏顶栏后也需要返回入口。 */
      var back = firstVisible(BACK_SEL);
      /* 站点返回箭头可见时不再显示悬浮返回按钮。
         主页面按 inner 判断，避免路由切换时读取到上一页的旧节点。 */
      fb.style.display = (!video && inner && !onScreen(back)) ? 'flex' : 'none';
      set.style.display = (!video && document.querySelector(SET_SEL)) ? 'flex' : 'none';
      // 手机端保留站点那条底栏(已改成横向悬浮),所以竖置操作栏只在平板出现
      acts.style.display = (wide && deep && !video && editorQ) ? 'flex' : 'none';
      floatRefs.back = back;
      floatRefs.editor = editorQ;
      floatRefs.tbar = document.querySelector('.m-tab-bar.m-bar-panel');
      floatRefs.prf = !!document.querySelector('.prf-topbar .nav-left');
    } else {
      /* 滚动路径的轻量更新:只改随滚动收放的类;返回球在需要它的页面复核一下目标可见性 */
      var fib = document.getElementById('bw-fback');
      if (fib) {
        if (!inner) {
          if (fib.style.display !== 'none') fib.style.display = 'none';
        } else {
          var bk = floatRefs.back;
          if (bk && (!bk.isConnected || !onScreen(bk))) bk = firstVisible(BACK_SEL);
          floatRefs.back = bk;
          var vid = ov === undefined ? overlayOpen() : ov;
          fib.style.display = (!vid && !onScreen(bk)) ? 'flex' : 'none';
        }
      }
    }
    var editor = floatRefs.editor;
    if (editor && !editor.isConnected) editor = floatRefs.editor = document.querySelector('.lite-page-editor');
    /* 阅读页面随滚动收起部分悬浮控件，反向滚动时显示。
       私信会话不处理，评论框展开时保持输入区可见。
       手机端正文返回按钮随内容滚动，平板端保持固定。 */
    var fbEl = document.getElementById('bw-fback');
    var setEl = document.getElementById('bw-fset');
    if (fbEl) fbEl.classList.toggle('bw-scroll-hide', chrome && !deep);
    if (setEl) setEl.classList.toggle('bw-scroll-hide', chrome);
    if (editor) editor.classList.toggle('bw-scroll-hide', chrome);
    /* 博主主页底部操作栏与悬浮控件使用相同的滚动显隐状态。
       平板布局不处理。 */
    var tbar = floatRefs.tbar;
    if (tbar && !tbar.isConnected) tbar = floatRefs.tbar = null;
    if (tbar) tbar.classList.toggle('bw-scroll-hide', chrome && !wide && hcls.contains('bw-cardpage'));
    /* 搜索栏随内容滚动，分组栏的吸顶状态由站点处理。 */
  }

  /* 站点会把搜索提示换成滚动的"大家都在搜：…",统一成一句朴素的占位 */
  function fixSearchHint() {
    var box = document.querySelector('.nt-search input');
    if (box) {
      if (box.placeholder && box.placeholder.indexOf('大家都在搜') === 0) box.placeholder = '搜索微博';
      // 手机键盘:回车键直接显示"搜索",关闭自动大写/纠错(搜中文用不上)
      if (box.getAttribute('enterkeyhint') !== 'search') box.setAttribute('enterkeyhint', 'search');
      if (box.getAttribute('inputmode') !== 'search') box.setAttribute('inputmode', 'search');
      if (box.getAttribute('autocapitalize') !== 'none') box.setAttribute('autocapitalize', 'none');
      if (box.getAttribute('autocorrect') !== 'off') box.setAttribute('autocorrect', 'off');
    }
    var hot = document.querySelectorAll('.nav-search .m-text-cut, .m-search .m-text-cut');
    for (var i = 0; i < hot.length; i++) {
      if ((hot[i].textContent || '').indexOf('大家都在搜') === 0) hot[i].textContent = '搜索微博';
    }
  }

  /* 搜索页分组栏按滚动位置显示两端遮罩。
     仅在选中项文字变化且项目不可见时，将其滚动到视野内。 */
  var tabStripSel = null;
  function syncTabStrip(bar) {
    var box = bar.querySelector('.scroll-box.nav_item') || bar;
    var max = box.scrollWidth - box.clientWidth;
    var x = box.scrollLeft;
    bar.classList.toggle('bw-tab-more-left', x > 2);
    bar.classList.toggle('bw-tab-more-right', x < max - 2);
    if (!box.__bwTabScroll) {
      box.__bwTabScroll = true;
      try { box.addEventListener('scroll', function () { syncTabStrip(bar); }, { passive: true }); } catch (e) { /* 忽略处理失败 */ }
    }
    var cur = bar.querySelector('li.m-cur');
    var key = cur ? (cur.textContent || '').trim() : '';
    if (!key || key === tabStripSel) return;
    tabStripSel = key;
    if (!cur) return;
    var cr = cur.getBoundingClientRect(), br = box.getBoundingClientRect();
    if (cr.left >= br.left - 1 && cr.right <= br.right + 1) return;   // 已经可见，不要干扰用户滑动
    box.scrollLeft = Math.max(0, Math.min(max,
      x + (cr.left - br.left) - (br.width - cr.width) / 2));
  }
  function syncSearchTabStrip() {
    var bar = document.querySelector('.m-top-nav');
    if (bar) syncTabStrip(bar);
  }

  /* 列表中超过 9 张图片时，第 9 格显示剩余数量，点击后仍由站点打开图片。
     正文页和不超过 9 张的列表不处理。 */
  var NINE_KEEP = 8;
  var DEEP_RE = /^\/(status|detail|comments|attitudes)\//;
  function clampNineGrid() {
    /* 只管列表卡。正文页(/status|/detail|/comments|/attitudes)一条都不动 ——
       用户要的是“列表里只显示 9 张，点进去有多少张显示多少张”；再加一道结构检查
       (必须挂在列表卡 .wb-item-wrap 里),正文页那套媒体本来也不在这个壳里。 */
    if (DEEP_RE.test(location.pathname)) return;
    var lists = document.querySelectorAll(
      '.wb-item-wrap .weibo-media-wraps ul.m-auto-list');
    for (var i = 0; i < lists.length; i++) {
      var ul = lists[i];
      var n = ul.children.length;
      if (n <= 9) {
        if (ul.__bwClamp !== n) { ul.__bwClamp = n; ul.__bwTile = null; }
        continue;
      }
      var cardEl = ul.closest ? ul.closest('.wb-item-wrap') : null;
      if (ul.__bwClamp === n && ul.__bwTile && ul.__bwTile.isConnected) {
        /* 已经裁剪过：站点会在某些时机（新一页返回时按 offsetHeight 重记一遍）
           把记录写回“裁剪前”的高度，所以每一趟都对照实际渲染高度核对一次 */
        if (cardEl) syncClampHei(cardEl);
        continue;
      }
      ul.__bwClamp = n;
      var tile = null;
      for (var k = NINE_KEEP; k < n; k++) {
        var li = ul.children[k];
        if (k === NINE_KEEP) {
          li.style.display = '';
          tile = moreTile(li, n - NINE_KEEP);
        } else {
          if (li.style.display !== 'none') li.style.display = 'none';
        }
      }
      ul.__bwTile = tile;
      if (cardEl) syncClampHei(cardEl);
    }
  }

  /* 图片裁剪后，将卡片实际高度写回站点记录，避免虚拟列表按裁剪前高度回收。
     直接记录当前高度，兼容站点后续重新测量。 */
  function syncClampHei(cardEl) {
    var list = cardItemsOf(cardEl);
    if (!list) return;
    var h = Math.round(cardEl.getBoundingClientRect().height);
    if (h < 2) return;
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (!(it.hei > 1)) continue;
      /* 宽屏那套记录按行高单位记（.hei 已被 syncHeiUnits 减半），而且 layoutPinned
         每一趟都会按重写，这里不修改 */
      if (it.__bwHalf) continue;
      if (Math.abs(it.hei - h) >= 2) it.hei = h;
    }
  }

  /* 按 DOM 顺序查找卡片对应的站点记录，并同步 list_cur 和 list_all 中的同一条数据。
     DOM 子节点数与记录数不一致时不处理，避免写错卡片。 */
  function cardItemsOf(el) {
    var v = null, n = el;
    while (n && !v) { v = n.__vue__; n = n.parentElement; }
    for (var i = 0; i < 8 && v; i++) {
      var cont = v.$refs && v.$refs.cont;
      if (cont && v.list_cur && cont.contains(el) &&
          cont.children.length === v.list_cur.length) {
        var ix = Array.prototype.indexOf.call(cont.children, el);
        var cur = ix >= 0 ? v.list_cur[ix] : null;
        if (!cur) return null;
        var id = cur.id || cur.mid;
        var out = [cur];
        for (var j = 0; j < v.list_all.length; j++) {
          var a = v.list_all[j];
          if (a !== cur && (a.id || a.mid) === id) out.push(a);
        }
        return out;
      }
      v = v.$parent;
    }
    return null;
  }

  /** 在第 9 格的图片容器上覆盖一块 "+x" 角标（格子的圆角/裁切由站点那层 .m-img-box 自带） */
  function moreTile(li, hidden) {
    var box = li.querySelector('.m-img-box') || li;
    var t = box.querySelector('.bw-more');
    if (!t) {
      t = document.createElement('div');
      t.className = 'bw-more';
      box.appendChild(t);
    }
    var txt = '+' + hidden;
    if (t.textContent !== txt) t.textContent = txt;
    return t;
  }

  /* 返回列表时，新图片节点按 src 和显示宽度复用已记录的高度，加载完成后恢复自适应。
     避免图片尚未加载时容器高度变化导致内容跳动。 */
  var IMG_H = Object.create(null);
  var IMG_N = 0;
  function imgKey(im) {
    var src = im.currentSrc || im.src;
    if (!src || src.indexOf('data:') === 0) return null;
    return src;
  }
  function noteImg(im, src) {
    var r = im.getBoundingClientRect();
    var h = Math.round(r.height * 10) / 10, w = Math.round(r.width * 10) / 10;
    if (!(h > 1) || !(w > 1)) return;
    if (!IMG_H[src]) IMG_N++;
    IMG_H[src] = [w, h];
    // 一次会话中不要累积太多：超过上限就全部重新记录（代价是再滚动一趟列表才会重新有记录）
    if (IMG_N > 900) { IMG_H = Object.create(null); IMG_N = 0; }
  }
  function holdImg(im) {
    var src = imgKey(im);
    if (!src) return;
    if (im.complete && im.naturalWidth) {
      if (im.__bwHoldH) { im.__bwHoldH = 0; im.style.height = ''; }
      if (!IMG_H[src]) noteImg(im, src);
      return;
    }
    var rec = IMG_H[src];
    if (!rec) return;
    if (Math.abs(im.getBoundingClientRect().width - rec[0]) > 2) return;
    if (im.__bwHoldH === rec[1]) return;
    im.__bwHoldH = rec[1];
    im.style.height = rec[1] + 'px';
  }
  function holdAdded(nodes) {
    for (var i = 0; i < nodes.length; i++) {
      var k = nodes[i];
      if (!k || k.nodeType !== 1) continue;
      if (k.tagName === 'IMG') holdImg(k);
      if (k.getElementsByTagName) {
        var im = k.getElementsByTagName('img');
        for (var j = 0; j < im.length; j++) holdImg(im[j]);
      }
    }
  }
  function releaseHold(im, src) {
    if (im.__bwHoldH) { im.__bwHoldH = 0; im.style.height = ''; }
    if (src) noteImg(im, src);
  }
  document.addEventListener('load', function (e) {
    var im = e.target;
    if (!im || im.tagName !== 'IMG') return;
    releaseHold(im, imgKey(im));
  }, true);
  document.addEventListener('error', function (e) {
    var im = e.target;
    if (!im || im.tagName !== 'IMG') return;
    if (im.__bwHoldH) { im.__bwHoldH = 0; im.style.height = ''; }
  }, true);
  /* 只处理新增节点，观察 document 以覆盖 body 创建前注入的情况。 */
  try {
    new MutationObserver(function (ms) {
      for (var i = 0; i < ms.length; i++) {
        var a = ms[i].addedNodes;
        if (a && a.length) holdAdded(a);
      }
    }).observe(document, {childList: true, subtree: true});
  } catch (e) { /* 忽略处理失败 */ }
  /* 注入之前就已经加载完的图不会再发 load,补一趟总的(只补没账的,读一次布局) */
  setTimeout(function () {
    var im = document.getElementsByTagName('img');
    for (var i = 0; i < im.length; i++) if (imgKey(im[i])) holdImg(im[i]);
  }, 1600);

  /* 使用 CSS Grid 的 2px 行轨实现双列信息流，不修改站点 DOM 结构。
     站点虚拟列表按单列高度记录；双列模式下 .hei 减半，使滚动距离与窗口推进保持一致。
     每张卡片保存固定的 grid-column 和 grid-row，避免回收、补入和回插时改变位置。
     padding-top 在接管期间保持固定，退出双列模式时恢复站点记录。 */
  var MASON_UNIT = 2;      // 与 theme.js 的 grid-auto-rows 保持一致
  var masonTimer = null;
  // 凡是"直接子节点是信息流卡"的容器都走瀑布:首页 .pannelwrap 与我的页列表同一套
  var MASON_SEL = '#app div:has(> .wb-item-wrap)';

  /* 把元素现有的 inline 列/行读回为排布记录（记录查不到时的备用处理来源）。
     行位写作 "N / span M"，N 是 1 起的网格行号；记录中存 0 起的 row 与高度 h。 */
  function domPlacement(el) {
    var gc = el.style.gridColumn, gr = el.style.gridRow;
    if (!gc || !gr) return null;
    var m = /^(\d+)\s*\/\s*span\s*(\d+)$/.exec(gr);
    var col = parseInt(gc, 10) - 1;
    if (!m || !(col === 0 || col === 1)) return null;
    var span = Math.max(1, parseInt(m[2], 10) || 1);
    return {col: col, row: Math.max(0, (parseInt(m[1], 10) || 1) - 1), h: span * MASON_UNIT};
  }

  // —— 固定行位状态（只挂在带虚拟列表记录的信息流 wrap 上）——
  function FeedState() {
    this.vm = null;            // 站点 feed 组件($refs.cont 指回 wrap 且带 list_all)
    this.nodeInfo = new Map(); // Node -> {col, row, h};h = 上次量到的外边距盒高
    this.ourPad = null;        // 接管后的 padding-top(px);null = 尚未接管
  }
  var feedStates = new WeakMap();
  var pinnedWraps = [];

  function feedStateOf(wrap) {
    var st = feedStates.get(wrap);
    if (!st) {
      st = new FeedState();
      /* 新状态首次建立锚点前先按测量值保持连续（见 layoutPinned 中 stFresh 部分）：
         容器更换时卡片上还保留着上一份状态写入的行位，直接按站点记录建立锚点会产生位置跳动 */
      st.stFresh = true;
      feedStates.set(wrap, st);
      /* 清理已脱离文档的容器，避免 pinnedWraps 保留无用节点。 */
      for (var q = pinnedWraps.length - 1; q >= 0; q--) {
        if (!pinnedWraps[q].isConnected) pinnedWraps.splice(q, 1);
      }
      pinnedWraps.push(wrap);
    }
    return st;
  }

  /** 沿 DOM 向上找 __vue__,再沿 $parent 找 $refs.cont 指回 wrap 的 feed 组件 */
  function findFeedVm(wrap) {
    try {
      var n = wrap;
      while (n && !n.__vue__) n = n.parentElement;
      var vm = n && n.__vue__;
      while (vm && !(vm.$refs && vm.$refs.cont === wrap &&
          vm.list_all && vm.padding_top !== undefined)) {
        vm = vm.$parent;
      }
      return vm || null;
    } catch (e) { return null; }
  }

  /* 计算窗口顶部余量，让视口两侧都有可渲染内容。
     余量不超过当前内容可滚动深度。 */
  function sumHei(arr) {
    var t = 0;
    if (arr) for (var i = 0; i < arr.length; i++) t += (arr[i] && arr[i].hei) || 0;
    return t;
  }

  function leadOf(vm) {
    var vh = window.innerHeight || 744;
    var sum = sumHei(vm.list_cur);
    var cap = sum - vh;                       // 头部余量再大也不能超过内容可滚深度
    if (cap <= 0) return 0;
    return Math.min(Math.max(Math.round(sum / 2), Math.round(vh * 1.5)), Math.round(cap));
  }

  /* 双列模式的窗口条目数，保证快速滚动时视口前后都有内容。 */
  var WIN_ITEMS = 34;

  /* 已加载条目领先窗口尾部多少条时提前翻页（约 12×230 ≈ 2700px 列内空间，
     再加窗口自身的底部余量，足够覆盖一次网络往返）。 */
  var LOAD_AHEAD = 12;


  /** 将站点读取的 DOM 高度除以 2，与双列模式的 .hei 单位保持一致。 */
  function hookItemH(vm) {
    if (vm.__bwGih) return;
    var orig = vm.get_item_H;
    vm.__bwGih = orig;
    vm.get_item_H = function (t, e) {
      return Math.max(1, Math.round(orig.apply(this, arguments) / 2));
    };
  }

  function unhookItemH(vm) {
    if (vm.__bwGih) {
      vm.get_item_H = vm.__bwGih;
      delete vm.__bwGih;
    }
  }

  /* ===== 定时推进虚拟列表窗口 =====
     沿用站点的记录更新和加载逻辑，每次执行时读取最新滚动位置，并将间隔缩短为 80ms。
     仅在宽屏模式接管，退出时恢复原函数。 */
  /** 按站点逻辑推进窗口，返回是否发生移动。 */
  function applyMax(e, i) {
    if (!i || typeof i !== 'object') return false;
    if (!i.wb_list_top.length || !i.wb_list_bottom.length) return false;
    var hTop = e.get_wb_hei(i.wb_list_top);
    var hBot = e.get_wb_hei(i.wb_list_bottom);
    e.padding_top += hTop;
    e.padding_bottom = e.padding_bottom > hBot ? e.padding_bottom - hBot : 0;
    e.list_cur = e.list_cur.slice(i.diff_wb_list.length).concat(i.add_wb_list);
    e.max = e.list_cur[e.list_cur.length - 1].feed_id;
    e.since = e.list_cur[0].feed_id;
    e.last_scrolltop += hTop;
    e.is_loading = false;
    return true;
  }

  function advanceMax(e, delta) {
    return applyMax(e, e.get_scroll_items(delta, 'max'));
  }

  function pumpScrolling(vm) {
    /* 按函数身份检查接管状态，避免重复注入时残留标记造成误判。 */
    if (vm.__bwPumpFn && vm.scrolling === vm.__bwPumpFn) return;
    /* 记录机制不完整的组件（其它页面恰好也有 list_all/padding_top）不接管：
       定时推进中要调用它的 get_scroll_items/get_wb_hei，缺失时会抛错 */
    if (typeof vm.get_scroll_items !== 'function' ||
        typeof vm.get_wb_hei !== 'function' ||
        typeof vm.get_item_H !== 'function') return;
    if (!vm.__bwPumped) vm.__bwPumped = vm.scrolling;
    vm.__bwPumpFn = function () {
      var e = vm;
      var doc = document.scrollingElement || document.body;
      var s = doc.scrollTop;
      if (!e.is_refresh && s > 0) {
        e.is_upglide = s >= e.lastHeight;
      }
      e.lastHeight = s;
      if (e.is_scrolling) return;
      e.is_scrolling = true;
      setTimeout(function () {
        e.is_scrolling = false;
        if (!e.$refs.cont) return;
        /* 每次执行时实时读取位置：换向后的第一次拿到的是新方向（原版使用入口处的过期值） */
        var s2 = doc.scrollTop;
        if (e.padding_top === 0 && s2 < e.first_scroll) return;
        var a = s2 - e.first_scroll - e.last_scrolltop;
        if (a > 0 && s2 - e.last_scrolltop > 0) {
          if (Math.abs(a) >= e.get_item_H('start', 1)) {
            var i = e.get_scroll_items(a, 'max');
            if (i && typeof i === 'object') {
              applyMax(e, i);
            } else if (e.nextPageApi) {
              /* 限制失败请求频率，同一次加载在短时间内不重复发送。 */
              var now = Date.now();
              if (!e.__bwLmAt || now - e.__bwLmAt > 2500) {
                e.__bwLmAt = now;
                e.load_more(e.nextPageApi);
                e.is_loading = true;
              }
            }
          }
        } else if (a < 0 && s2 - (e.last_scrolltop + e.first_scroll) < 0 &&
                   Math.abs(a) >= e.get_item_H('end', 1)) {
          var n = e.get_scroll_items(Math.abs(a), 'since');
          if (n && typeof n === 'object') {
            if (n.wb_list_top.length > 0 && n.wb_list_bottom.length > 0) {
              e.padding_bottom += e.get_wb_hei(n.wb_list_bottom);
              e.padding_top = e.padding_top > e.get_wb_hei(n.wb_list_top)
                ? e.padding_top - e.get_wb_hei(n.wb_list_top) : 0;
              var o = e.list_cur.length;
              var l = e.list_cur.slice(0, o - n.diff_wb_list.length);
              e.list_cur = n.add_wb_list.concat(l);
              e.max = e.list_cur[e.list_cur.length - 1].feed_id;
              e.since = e.list_cur[0].feed_id;
              if (s2 === 0) e.last_scrolltop = 0;
              else e.last_scrolltop -= e.get_wb_hei(n.wb_list_top);
            }
          } else {
            e.padding_top = 0;
          }
        }
        healFeed(e);
      }, 80);
    };
    vm.scrolling = vm.__bwPumpFn;
    /* 只在 window.onscroll 仍是该组件原滚动函数时替换为定时推进，不覆盖其它页面或模块的监听 */
    if (window.onscroll && window.onscroll === vm.__bwPumped) window.onscroll = vm.__bwPumpFn;
    /* 自动修复不只依附于滚动：补充内容到达上限时文档已经无法滚动，也就不会再有滚动事件。
       周期检查每份页面只有一个（见 armFeedHeal），不随接管/退出来回挂载。 */
    armFeedHeal();
  }

  /* 记录最近一次用户输入时间：停在底部挂机时不持续自动拉取新页 */
  var lastUserInputAt = 0;
  try {
    var noteUserInput = function () { lastUserInputAt = Date.now(); };
    window.addEventListener('touchstart', noteUserInput, {passive: true, capture: true});
    window.addEventListener('touchmove', noteUserInput, {passive: true, capture: true});
    window.addEventListener('wheel', noteUserInput, {passive: true, capture: true});
    window.addEventListener('keydown', noteUserInput, {passive: true, capture: true});
  } catch (e) { /* 忽略处理失败 */ }

  /** 在滚动事件不足时重试加载，并在网络恢复后重建空列表。
      列表已有内容时不自动下拉刷新，避免清除阅读位置。 */
  function healFeed(e) {
    try {
      if (!e || !e.$refs || !e.$refs.cont) return;
      if (document.hidden) return;
      var now = Date.now();
      if (e.re_do && !e.is_request && !e.is_loading && e.nextPageApi &&
          (!e.__bwLmAt || now - e.__bwLmAt > 2500)) {
        e.__bwLmAt = now;
        e.load_more(e.nextPageApi);
      }
      if (e.net_error && e.net_error.flag && e.list_all && !e.list_all.length &&
          !e.is_request && !e.is_refresh && now - (e.__bwHealAt || 0) > 5000) {
        e.__bwHealAt = now;
        e.pull_refresh();
      }
      /* 到达文档底部后，滚动和 DOM 变化可能不再触发。
         用户近期有操作或底部内容仍在增长时继续补页；持续无操作且无增长时暂停自动拉取。 */
      var de = document.scrollingElement || document.body;
      if (de && de.scrollHeight - (de.scrollTop + (window.innerHeight || 0)) <= 4) {
        masonry();
        var sig = de.scrollHeight + '|' + (e.list_all ? e.list_all.length : 0);
        if (sig === e.__bwBottomSig) e.__bwBottomStill = (e.__bwBottomStill || 0) + 1;
        else { e.__bwBottomSig = sig; e.__bwBottomStill = 0; }
        var activeUser = (now - lastUserInputAt < 8000);
        if ((activeUser || (e.__bwBottomStill || 0) < 2) &&
            !e.is_request && !e.is_loading && !e.is_refresh && !e.re_do &&
            e.nextPageApi && (!e.no_data || !e.no_data.flag) &&
            (!e.__bwLmAt || now - e.__bwLmAt > 2500)) {
          e.__bwLmAt = now;
          e.load_more(e.nextPageApi);
        }
      }
    } catch (err) { /* 忽略处理失败 */ }
  }

  function unpumpScrolling(vm) {
    if (!vm.__bwPumped) return;
    var pumpFn = vm.__bwPumpFn;
    vm.scrolling = vm.__bwPumped;
    /* 只把仍指向我们接管函数的 window.onscroll 还原；已被其它页面替换的监听保持原样 */
    if (pumpFn && window.onscroll === pumpFn) window.onscroll = vm.__bwPumped;
    delete vm.__bwPumped;
    delete vm.__bwPumpFn;
  }

  /** 每份文档保留一个周期检查任务，在到达底部且窗口停止推进时补做检查。 */
  function feedHealTick() {
    try {
      if (document.hidden) return;
      var wrap = document.querySelector('#app .main-wrap .pannelwrap');
      if (!wrap) return;
      var de = document.scrollingElement || document.body;
      if (!de) return;
      var atBottom = de.scrollHeight - (de.scrollTop + (window.innerHeight || 0)) <= 4;
      var vm = findFeedVm(wrap);
      if (!vm) return;
      if (atBottom) healFeed(vm);
      /* 强制补一次检查只给手机单列：宽屏侧定时推进 + 周期检查本身可以正常工作（同一段程序化
         滚动 14 万像素中宽屏持续运行），额外推进反而增加一次整窗重排。 */
      if (!atBottom || WIDE.matches) return;
      /* 用户在底部持续无操作时不再反复推进窗口位置 */
      if (Date.now() - lastUserInputAt > 15000 && (vm.__bwBottomStill || 0) >= 3) return;
      var cur = vm.list_cur, all = vm.list_all;
      if (!cur || !cur.length || !all || !all.length ||
          all.indexOf(cur[cur.length - 1]) >= all.length - 1 ||
          typeof vm.get_scroll_items !== 'function' ||
          typeof vm.get_wb_hei !== 'function' ||
          typeof vm.get_item_H !== 'function') return;
      /* 只在“这一次检查窗口没有任何移动”时补充，正常推进时不干预，避免干扰站点自身的定时推进。
         fi 与上一拍相同才算停止推进。 */
      var fi = all.indexOf(cur[0]);
      if (vm.__bwHealFi === fi) {
        var top = (document.scrollingElement || document.body).scrollTop;
        var a = top - (vm.first_scroll || 0) - (vm.last_scrolltop || 0);
        var d = Math.max(a, vm.get_item_H('start', 1) || 0, 1);
        /* 站点这条推进要求“进窗/出窗两端都有条目”。位于文档底时按当前位移询问它，
           得到的常常是只进不出（ {top:2,bot:0}），导致整块跳过、窗口停止推进，
           而文档已经无法滚动，不会再有下一次。按倍数放大后重试，最多 8 倍（约十张卡）。 */
        for (var m = 1; m <= 8; m++) {
          if (advanceMax(vm, d * m)) break;
        }
      }
      vm.__bwHealFi = fi;
    } catch (e) { /* 忽略处理失败 */ }
  }

  function armFeedHeal() {
    if (window.__bwFeedHeal) return;
    window.__bwFeedHeal = setInterval(feedHealTick, 2000);
  }

  /** 记录同步到双列口径：.hei 减半 + 门槛同口径 + 窗口化留出头部余量。
      .hei 减半是幂等的：__bwHalf 标记随数据一起被站点持久化，恢复后不会再次减半；
      未经测量（hei 缺失）的条目等测量完成后再替换。 */
  function syncHeiUnits(vm) {
    try {
      var lead = leadOf(vm);
      if (vm.__bwFs === undefined) vm.__bwFs = vm.first_scroll;   // 退出宽屏时归还
      if (vm.first_scroll !== lead) vm.first_scroll = lead;
      if (vm.__bwCount === undefined) vm.__bwCount = vm.count;
      if (vm.count !== WIN_ITEMS) vm.count = WIN_ITEMS;
      hookItemH(vm);
      pumpScrolling(vm);
      var lists = [vm.list_all, vm.list_cur, vm.diff_items];
      for (var l = 0; l < lists.length; l++) {
        var arr = lists[l];
        if (!arr) continue;
        for (var i = 0; i < arr.length; i++) {
          var it = arr[i];
          /* 先查普通标记 __bwHalf，已完成口径转换的条目不再读取 Vue 响应式属性 it.hei */
          if (it && !it.__bwHalf && it.hei > 1) {
            it.hei = Math.max(1, Math.round(it.hei / 2));
            it.__bwHalf = 1;
          }
        }
      }
    } catch (e) { /* 忽略处理失败 */ }
  }

  /** 退出宽屏（转为手机单列）时把 .hei 恢复为单列口径，避免记录速度超过视口消耗 */
  function unscaleHeiUnits(vm) {
    try {
      unhookItemH(vm);
      unpumpScrolling(vm);
      if (vm.__bwFs !== undefined) {
        /* 优先按站点公式重新计算窗口余量，无法测量容器时使用保存值。 */
        var fs = vm.__bwFs, cont = vm.$refs && vm.$refs.cont;
        if (cont && cont.offsetHeight > 0) {
          fs = Math.max(0, Math.round(0.5 * cont.offsetHeight -
              (document.documentElement.clientHeight || window.innerHeight || 744) / 2));
        }
        if (vm.first_scroll !== fs) vm.first_scroll = fs;
        delete vm.__bwFs;
      }
      if (vm.__bwCount !== undefined) {
        vm.count = vm.__bwCount;          // 批量口径也还给站点(单列 20 条够用)
        delete vm.__bwCount;
      }
      var lists = [vm.list_all, vm.list_cur, vm.diff_items];
      for (var l = 0; l < lists.length; l++) {
        var arr = lists[l];
        if (!arr) continue;
        for (var i = 0; i < arr.length; i++) {
          var it = arr[i];
          if (it && it.__bwHalf) {
            it.hei = Math.round((it.hei || 0) * 2);
            delete it.__bwHalf;
          }
        }
      }
    } catch (e) { /* 忽略处理失败 */ }
  }

  /** 较早的自动排布（跨两列的稀疏 span）：用于没有虚拟列表记录的非首屏容器（我的页等） */
  function layoutAuto(wrap) {
    var els = wrap.children;
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var h = el.getBoundingClientRect().height;
      if (h <= 0) continue;
      var cs = window.getComputedStyle(el);
      var box = h + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
      var span = 'span ' + Math.max(1, Math.round(box / MASON_UNIT));
      /* 值未变化时不写入：观察器回调中同步执行，无条件写入等于自己触发下一轮变化；
         比对行内实际值而不是缓存 —— 站点整批重写 style 时会清除本脚本写入的值 */
      if (el.style.gridRowEnd !== span) el.style.gridRowEnd = span;
    }
  }

  /** 固定行位布局：保留的卡片位置不变，新卡按最短列落位，顶部回插卡叠放在列顶之上 */
  /* padding-bottom 的“零”有两种写法：重置/站点归零写 ''（没有内联值），补充逻辑归零
     时写 '0px'。数值相同、字符串不同 —— 按字符串判断“是否变化”会导致重置与回收互相
     触发（ layoutPinned 循环执行 11000+ 次、每批 6 条 attr:style，渲染主线程 100%
     卡在骨架屏之后）。一律按数值比较，写回时零统一写成 ''。 */
  function setPadBottom(wrap, wantNum) {
    var cur = parseFloat(wrap.style.paddingBottom) || 0;
    if (cur === wantNum) return;
    wrap.style.paddingBottom = wantNum > 0 ? wantNum + 'px' : '';
  }

  /* 按卡片身份保存视口顶部附近的卡片位置。
     DOM 节点替换后，重新排布并校正 padding-top，使同一卡片保持原来的文档位置。
     仅在滚动位置接近且记录未过期时校正，刷新和切换分组时清空。 */
  var REF_TOP_SLACK = 160;      // 参考卡 = 上沿落在视口顶下方 160px 以内最靠下的那张
  var REF_SCROLL_SLACK = 120;   // 记忆只在 scrollY 相差小于此值时生效
  var REF_TTL = 600000;         // 记忆 10 分钟过期
  var contMem = null;           // {key, docTop, y, at}

  /* 按卡片身份保存列、行和高度，供信息流状态重建后恢复。
     刷新和切换分组时清空。 */
  var placeMem = new Map();     // id -> {col, row, h}
  var placePad = null;          // 这套行位当初是配着哪个 padding-top 写的
  var PLACE_MAX = 400;

  /** 卡片身份:DOM 子节点与 vm.list_cur 同序(站点 v-for,原代码的 .hei 校准也这么对),
      按索引回查站点自己的 id。取不到返回 null(不同序 / 无 feed 组件时不校正)。 */
  function cardKeyAt(vm, idx) {
    try {
      var it = vm && vm.list_cur && vm.list_cur[idx];
      if (!it) return null;
      var k = (it.mblog && (it.mblog.id || it.mblog.mid)) || it.id || it.feed_id;
      return k === undefined || k === null || k === '' ? null : String(k);
    } catch (e) { return null; }
  }

  /** 本轮读到的参考卡:优先"上沿在折叠线附近的最靠下那张",全在下方时退到最顶一张 */
  function refCard(recs, y) {
    var lowIdx = -1, lowTop = -1e9, minIdx = -1, minTop = 1e9;
    for (var q = 0; q < recs.length; q++) {
      if (recs[q].box <= 0) continue;
      if (recs[q].docTop < minTop) { minTop = recs[q].docTop; minIdx = q; }
      if (recs[q].docTop <= y + REF_TOP_SLACK && recs[q].docTop > lowTop) {
        lowTop = recs[q].docTop; lowIdx = q;
      }
    }
    return lowIdx >= 0 ? lowIdx : minIdx;
  }

  function layoutPinned(wrap, st, vm) {
    var children = wrap.children;
    if (!children.length) return;
    syncHeiUnits(vm);

    /* DOM 子节点与 vm.list_cur 严格同序时，按索引回查到的 id 才可信
       （与下面 .hei 校准同一项检查）；不同序时改为按节点记录。 */
    var idOK = !!(vm.list_cur && vm.list_cur.length === children.length);
    // —— 读:本帧全部子项的外边距盒高(先读后写,只强排一次)——
    var i, el, recs = [], marginCache = {};
    for (i = 0; i < children.length; i++) {
      el = children[i];
      var rr = el.getBoundingClientRect();
      var box = rr.height;
      if (box > 0) {
        var cn = String(el.className || '');
        var mv = marginCache[cn];
        if (mv === undefined) {
          var cs = window.getComputedStyle(el);
          mv = (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
          marginCache[cn] = mv;
        }
        box += mv;
      }
      /* 文档坐标 = 视口坐标 + scrollY(rect 已经是视口坐标,别再乘一次) */
      recs.push({el: el, key: idOK ? cardKeyAt(vm, i) : null,
                 box: box, docTop: rr.top + (window.scrollY || 0),
                 col: -1, row: 0, span: 1, h: null});
    }
    /* 所有卡片都不可测量时跳过本轮，等待容器可见后再建立位置。 */
    var anyBox = false;
    for (i = 0; i < recs.length; i++) { if (recs[i].box > 0) { anyBox = true; break; } }
    if (!anyBox) return;

    /* —— 连续性：本轮的参考卡，以及记录的那张卡此刻在哪 ——
       参考卡在**读取阶段**选择（写入之前测量到的才是用户这一轮实际看到的位置），
       memIdx 按身份匹配上一轮记录的那张卡。二者可以不是同一张：
       记忆用于把该保持原位的卡保持原位，参考卡用于确定下一轮以哪张卡作为基准。 */
    var yRef = window.scrollY || 0;
    var refIdx = refCard(recs, yRef);
    var refKey = (refIdx >= 0 && idOK) ? recs[refIdx].key : null;
    var refDoc = refIdx >= 0 ? recs[refIdx].docTop : 0;
    var memIdx = -1;
    if (idOK && contMem && Math.abs(yRef - contMem.y) <= REF_SCROLL_SLACK &&
        Date.now() - contMem.at < REF_TTL) {
      for (i = 0; i < recs.length; i++) {
        if (recs[i].box > 0 && recs[i].key === contMem.key) { memIdx = i; break; }
      }
    }
    var anchored = false;   // 本轮是否重新定了锚(只有这一支才做落点校正)
    var restored = 0;       // 本轮有多少张卡是从**身份排布记忆**复位的(状态换了人)

    // —— 幸存卡:沿用 {col,row};高度变化量累计成同列下方的顺移 ——
    var cols = [[], []], c, j;
    for (i = 0; i < recs.length; i++) {
      /* 按身份查询记录而不是按节点：站点重新渲染会替换 DOM 节点，按节点记录会把它当成
         “新卡”重新排位 —— 同一张卡在两次排布中落到不同列、行号相差几百，
         这就是“已显示的微博位置突然变化”的情况。 */
      var pkey = recs[i].key || recs[i].el;
      var prev = st.nodeInfo.get(pkey);
      if (!prev && recs[i].key) {
        prev = placeMem.get(recs[i].key);
        if (prev) restored++;      // 行位是从上一份状态那儿接过来的
      }
      if (!prev) {
        /* 两份记录都查不到时，沿用 DOM 中已有的列和行，避免已显示卡片被重新分栏。 */
        prev = domPlacement(recs[i].el);
        if (prev) {
          if (recs[i].key) placeMem.set(recs[i].key, prev);
          st.nodeInfo.set(pkey, prev);
        }
      }
      if (!prev) continue;
      recs[i].col = prev.col; recs[i].row = prev.row; recs[i].h = prev.h;
      cols[prev.col].push(recs[i]);
    }
    for (c = 0; c < 2; c++) {
      var list = cols[c].sort(function (a, b) { return a.row - b.row; });
      var shift = 0;
      for (j = 0; j < list.length; j++) {
        var it = list[j];
        it.row += shift;
        var span = it.box > 0 ? Math.max(1, Math.round(it.box / MASON_UNIT)) : 1;
        if (it.h != null && it.h > 0) {
          shift += span - Math.max(1, Math.round(it.h / MASON_UNIT));
        }
        it.span = span; it.h = it.box;
      }
    }

    // —— 新卡:出现在幸存卡之前的 = 上方回插(倒序向上摞),其余落最短列末尾 ——
    var firstSurv = -1;
    for (i = 0; i < recs.length; i++) {
      if (recs[i].col >= 0) { firstSurv = i; break; }
    }
    /* 仅在已有排布记录且整窗卡片都被替换时重新建立锚点。
       优先按当前 DOM 测量保持位置，无法测量时使用站点记录。 */
    if (firstSurv < 0 && children.length && st.nodeInfo.size) {
      /* 行号归零后，padding-top 按卡片当前位置计算，保持已显示内容不动。
         全部不可测量时改用站点记录。 */
      var wb = wrap.getBoundingClientRect();
      var gTop = 1e9;
      for (i = 0; i < recs.length; i++) {
        if (recs[i].box > 0 && recs[i].docTop < gTop) gTop = recs[i].docTop;
      }
      st.nodeInfo.clear();
      anchored = true;
      if (gTop < 1e8) {
        st.ourPad = Math.max(0, Math.ceil(gTop - (wb.top + (window.scrollY || 0))));
      } else {
        var a0 = Math.max(0, Math.ceil(anchorOf(vm)));
        var lstV = Math.max(0, Math.round(vm.last_scrolltop || 0));
        if (lstV > 0 && Math.abs(a0 - lstV) > 200) a0 = lstV;
        st.ourPad = a0;
      }
    }
    var colEnd = [0, 0], colTop = [0, 0];
    for (c = 0; c < 2; c++) {
      for (j = 0; j < cols[c].length; j++) {
        var s0 = cols[c][j];
        if (s0.row + s0.span > colEnd[c]) colEnd[c] = s0.row + s0.span;
      }
      colTop[c] = cols[c].length ? cols[c][0].row : 0;
    }
    var upTop = [colTop[0], colTop[1]];
    var headCut = 0;
    var prepends = [], appends = [];
    for (i = 0; i < recs.length; i++) {
      if (recs[i].col >= 0) continue;
      (firstSurv >= 0 && i < firstSurv ? prepends : appends).push(recs[i]);
    }
    // 回插按 DOM 倒序向上摞:越靠后的条目离幸存卡越近,最先落位
    for (i = prepends.length - 1; i >= 0; i--) {
      var p = prepends[i];
      p.span = p.box > 0 ? Math.max(1, Math.round(p.box / MASON_UNIT)) : 1;
      var pc = upTop[0] >= upTop[1] ? 0 : 1;      // 填"列顶更低"的那列,镜像底部的 argmin
      p.col = pc; p.row = upTop[pc] - p.span; p.h = p.box;
      upTop[pc] = p.row;
      cols[pc].push(p);
    }
    /* 回插卡片需要行 0 以上的空间时，整体下移行号并等量减少 padding-top，
       保持已显示卡片位置不变。 */
    var upMin = Math.min(0, upTop[0], upTop[1]);
    if (upMin < 0) {
      /* 行位是从身份记忆接过来的那一趟,ourPad 还没定,但它必然取 placePad
         (见下面 restored 那一支)——坐标系就是那一份,拿它算上限。 */
      var padAvail = st.ourPad !== null ? st.ourPad
        : (restored && placePad !== null ? placePad : 0);
      var lift = Math.min(-upMin, Math.floor(Math.max(0, padAvail) / MASON_UNIT));
      if (lift > 0) {
        for (c = 0; c < 2; c++) {
          for (j = 0; j < cols[c].length; j++) cols[c][j].row += lift;
          colEnd[c] += lift;
        }
        headCut = lift * MASON_UNIT;
      }
    }
    for (i = 0; i < appends.length; i++) {
      var a2 = appends[i];
      a2.span = a2.box > 0 ? Math.max(1, Math.round(a2.box / MASON_UNIT)) : 1;
      var ac = colEnd[0] <= colEnd[1] ? 0 : 1;
      a2.col = ac; a2.row = colEnd[ac]; a2.h = a2.box;
      colEnd[ac] = a2.row + a2.span;
      cols[ac].push(a2);
    }

    // —— 防重叠处理：同列按行序推挤，任何原因造成的重叠都依次下推（罕见路径）——
    for (c = 0; c < 2; c++) {
      var list2 = cols[c].sort(function (a, b) { return a.row - b.row; });
      for (j = 1; j < list2.length; j++) {
        var minRow = list2[j - 1].row + list2[j - 1].span;
        if (list2[j].row < minRow) list2[j].row = minRow;
      }
    }

    // —— 写:显式列 + 绝对行位;值没变不写(理由同 layoutAuto)——
    for (c = 0; c < 2; c++) {
      for (j = 0; j < cols[c].length; j++) {
        var it2 = cols[c][j];
        var want = (it2.row + 1) + ' / span ' + it2.span;
        if (it2.el.style.gridRow !== want) it2.el.style.gridRow = want;
        var wantCol = String(c + 1);
        if (it2.el.style.gridColumn !== wantCol) it2.el.style.gridColumn = wantCol;
        var wkey = it2.key || it2.el;
        st.nodeInfo.set(wkey, {col: c, row: it2.row, h: it2.h});
        if (it2.key) placeMem.set(it2.key, {col: c, row: it2.row, h: it2.h});
      }
    }
    /* 身份记录只按条数修剪：窗口推进后旧卡可能又被站点回插，那时它应回到
       原来那一列那一行，而不是当新卡重排。 */
    if (placeMem.size > PLACE_MAX) {
      var over = placeMem.size - PLACE_MAX, it0 = placeMem.keys();
      while (over-- > 0) { var dk = it0.next(); if (dk.done) break; placeMem.delete(dk.value); }
    }
    // 离场节点清账(Map 迭代中删除是安全的)
    st.nodeInfo.forEach(function (info, node) {
      var alive = false;
      for (var q = 0; q < recs.length; q++) {
        if ((recs[q].key || recs[q].el) === node) { alive = true; break; }
      }
      if (!alive) st.nodeInfo.delete(node);
    });

    // —— padding-top 接管:内容文档坐标只由行号决定,站点的写值不再生效 ——
    // 重置判定:站点数据归零**且窗口真的回到已加载列表头部**(下拉刷新/切分组/大步上插回顶)。
    // 只按 padding_top===0 判不够 —— 站点在"回插拿不到
    // 条目"的分支里会把它直接写成 0( fling 中触发),那时窗口还在列表中段,
    // 清行位会让文档高度缩回顶部、scrollY 被限制到 0（表现为“快速滑动两次后回到首页顶部”）。
    if (st.ourPad !== null && vm.padding_top === 0 &&
        Math.round(vm.last_scrolltop || 0) <= 2 &&
        (!(vm.list_cur && vm.list_all) || vm.list_all.indexOf(vm.list_cur[0]) === 0)) {
      /* 仅在站点记录归零、窗口位于已加载列表头部且原锚点不为 0 时重置。
         重置后清除位置记录和 DOM 中残留的行列样式。 */
      if (Math.round(st.ourPad) > 0) {
        setPadBottom(wrap, 0);
        st.ourPad = null;
        st.nodeInfo.clear();
        contMem = null;   // 回顶是语义不是缺陷:别让按身份的记忆把校正做回来
        placeMem.clear(); // 重排同理:刷新/切分组之后没有"原来那一列"要保住
        placePad = null;
        /* 配套：刷新/切换分组后 DOM 上残留的旧列/行也必须清除 —— 否则下一轮
           domPlacement 的回退逻辑会把“上一批微博的位置”应用到新卡片上。 */
        for (var q = 0; q < wrap.children.length; q++) {
          var kid = wrap.children[q];
          if (kid.style.gridColumn) kid.style.gridColumn = '';
          if (kid.style.gridRow) kid.style.gridRow = '';
        }
      }
    }
    if (st.ourPad === null) {
      /* 新容器优先按当前 DOM 位置建立锚点。
         从身份记录恢复时，padding-top 必须与该记录使用同一组值。 */
      var g0 = 1e9;
      if (st.stFresh) {
        for (i = 0; i < recs.length; i++) {
          if (recs[i].box > 0 && recs[i].docTop < g0) g0 = recs[i].docTop;
        }
        st.stFresh = false;
      }
      if (restored) {
        /* 行位与 padding 必须来自同一次记录，优先恢复 placePad。 */
        anchored = true;
        st.ourPad = placePad === null ? Math.max(0, Math.ceil(vm.padding_top || 0)) : placePad;
      } else if (g0 < 1e8) {
        anchored = true;      // 容器换人:同样按测量起锚,交给下面的身份校正保连续
        st.ourPad = Math.max(0, Math.ceil(g0 - (wrap.getBoundingClientRect().top + (window.scrollY || 0))));
      } else {
        st.ourPad = Math.max(0, Math.ceil(vm.padding_top || 0));
      }
    }
    if (headCut > 0) st.ourPad = Math.max(0, st.ourPad - headCut);
    var wantPad = Math.ceil(st.ourPad) + 'px';
    if (wrap.style.paddingTop !== wantPad) wrap.style.paddingTop = wantPad;

    /* 重新建立锚点或恢复身份记录后，按记录卡片的位置偏差校正 padding-top。
       只在这条路径读取布局，并更新最终记录。 */
    if ((anchored || restored) && memIdx >= 0) {
      var gotDoc = recs[memIdx].el.getBoundingClientRect().top + (window.scrollY || 0);
      var errDoc = contMem.docTop - gotDoc;
      if (Math.abs(errDoc) > 2) {
        var fixPad = Math.max(0, Math.ceil(st.ourPad) + errDoc);
        if (Math.abs(fixPad - st.ourPad) > 0.5) {
          st.ourPad = fixPad;
          wrap.style.paddingTop = Math.ceil(fixPad) + 'px';
        }
      }
    }
    if (refIdx >= 0 && refKey) {
      var memDoc = refDoc;
      if (anchored || restored) {
        // 重锚轮:内容整体挪过,量过一次的落点才算数
        memDoc = recs[refIdx].el.getBoundingClientRect().top + (window.scrollY || 0);
      }
      contMem = {key: refKey, docTop: memDoc, y: window.scrollY || 0, at: Date.now()};
    }
    /* 行位与 padding 是一套坐标系，最后一起记录（位置校正可能又修改过 padding） */
    placePad = st.ourPad;

    /* padding-top 固定后，用 padding-bottom 保持足够的可滚动空间。
       视口底部余量不足一屏时补足，超过可渲染内容所需高度时逐步回收。 */
    var vh2 = window.innerHeight || 744;
    var docH2 = document.documentElement.scrollHeight;
    var slack = docH2 - ((window.scrollY || 0) + vh2);
    /* 补充高度上限为窗口后已加载条目的记录高度加一屏。
       剩余条目加载后自动提高上限，没有更多数据时停止增长。 */
    var curFi = (vm.list_cur && vm.list_cur.length && vm.list_all)
      ? vm.list_all.indexOf(vm.list_cur[0]) : -1;
    var allL = vm.list_all || [], curL = vm.list_cur || [], sumH = 0, nH = 0;
    for (var mi = 0; mi < curL.length; mi++) {
      var mh = curL[mi] && curL[mi].hei;
      if (mh > 0) { sumH += mh; nH++; }
    }
    var meanH = nH ? sumH / nH : 0;          // 没量过高的条目按窗口均值估
    var tailH = 0;
    if (curFi >= 0) {
      for (var ti = curFi + curL.length; ti < allL.length; ti++) {
        tailH += (allL[ti] && allL[ti].hei) || meanH;
      }
    }
    var capH = tailH + vh2;
    var pbNum = parseFloat(wrap.style.paddingBottom) || 0;
    if (pbNum > capH) {
      setPadBottom(wrap, Math.max(0, Math.floor(pbNum - Math.min(2400, pbNum - capH))));
    } else if (slack < vh2) {
      setPadBottom(wrap, Math.min(capH, Math.ceil(pbNum + (vh2 - slack))));
    }

    /* 窗口尾部接近已加载列表末端时提前请求下一页。
       按条目数判断，因为未渲染条目的高度尚未测量。 */
    if (!vm.is_request && !vm.is_refresh && !vm.re_do && vm.nextPageApi &&
        vm.list_all && vm.list_cur && vm.list_cur.length) {
      var tail = vm.list_all.indexOf(vm.list_cur[vm.list_cur.length - 1]);
      if (tail >= 0 && vm.list_all.length - tail <= LOAD_AHEAD) {
        /* 与定时推进的失败限流共用同一道检查（3s）：网络失败时请求立即中断，re_do 只拦住本函数
           一拍，下一批变化又进入 —— 两个发起入口一起限流才有效 */
        var nowLm = Date.now();
        if (!vm.__bwLmAt || nowLm - vm.__bwLmAt > 2500) {
          vm.__bwLmAt = nowLm;
          vm.load_more(vm.nextPageApi);
        }
      }
    }

    /* 按 DOM 顺序将已渲染卡片的 .hei 校准为实际高度的一半。
       未渲染条目等显示后再校准。 */
    if (vm.list_cur && vm.list_cur.length === children.length) {
      for (var z = 0; z < children.length; z++) {
        var item = vm.list_cur[z];
        if (item && recs[z] && recs[z].box > 0) {
          var wantH = Math.max(1, Math.round(recs[z].box / 2));
          if (item.hei !== wantH) item.hei = wantH;
          item.__bwHalf = 1;
        }
      }
    }
  }

  var masonWriting = false;
  function layoutMasonry() {
    if (masonWriting) return;
    /* 先完成九宫格裁剪，再测量卡片高度和排布位置。 */
    try { clampNineGrid(); } catch (e) { /* 忽略处理失败 */ }
    /* 手机单列不接管排布，已有宽屏状态由 clearMasonry 恢复。 */
    if (!WIDE.matches) return;
    /* 全屏看图时暂停信息流排布，关闭浮层后再恢复。 */
    if (pswpOpen()) return;
    masonWriting = true;
    try {
      var wraps = document.querySelectorAll(MASON_SEL);
      for (var w = 0; w < wraps.length; w++) {
        var wrap = wraps[w];
        var st = feedStates.get(wrap);
        var vm = st ? st.vm : null;
        if (!vm) vm = findFeedVm(wrap);   // 每次重试直到找到 feed 组件
        if (vm) {
          if (!st) st = feedStateOf(wrap);
          st.vm = vm;
          layoutPinned(wrap, st, vm);
        } else {
          layoutAuto(wrap);               // 我的页等:沿用自动排布
        }
      }
      if (observeMasonCards) { try { observeMasonCards(wraps); } catch (e) { /* 忽略 */ } }
    } finally {
      masonWriting = false;
    }
  }

  /** 窗口首卡在文档里的偏移，按站点自身的记录口径现算（Σ 窗口之前条目的 .hei）。
      不读 vm.padding_top：站点在“回插拿不到条目”的分支里会把它直接写成 0
      （ fling 中它的 else 分支会 padding_top=0），那时它并不等于真实偏移。 */
  function anchorOf(vm) {
    try {
      var all = vm.list_all, cur = vm.list_cur;
      if (!all || !cur || !cur.length) return 0;
      var fi = all.indexOf(cur[0]);
      if (fi < 0) return Math.max(0, vm.padding_top || 0);
      var t = 0;
      for (var i = 0; i < fi; i++) t += (all[i] && all[i].hei) || 0;
      return t;
    } catch (e) { return Math.max(0, vm.padding_top || 0); }
  }

  function clearMasonry() {
    contMem = null;      // 交还布局:按身份的记忆随之作废,恢复由站点自己管理
    placeMem.clear();
    placePad = null;
    var els = document.querySelectorAll('.wb-item-wrap, .profile-header, .lite-btn-more');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.style.gridRow) el.style.gridRow = '';
      if (el.style.gridRowEnd) el.style.gridRowEnd = '';
      if (el.style.gridColumn) el.style.gridColumn = '';
    }
    // 恢复 padding-top / padding-bottom 与 .hei 口径：退回单列后，站点自身的记录逻辑必须原样恢复
    for (var w = pinnedWraps.length - 1; w >= 0; w--) {
      var wrap = pinnedWraps[w];
      if (!wrap.isConnected) { pinnedWraps.splice(w, 1); continue; }
      var st = feedStates.get(wrap);
      if (!st) { pinnedWraps.splice(w, 1); continue; }
      if (st.vm) {
        // 已渲染卡:布局已是单列,直接量高写回;未渲染条目:×2 近似回单列口径
        try {
          var vm2 = st.vm, kids2 = wrap.children;
          if (vm2.list_cur && vm2.list_cur.length === kids2.length) {
            for (var z2 = 0; z2 < kids2.length; z2++) {
              var it3 = vm2.list_cur[z2];
              var oh = kids2[z2].offsetHeight;
              if (it3 && oh > 0) { it3.hei = oh; delete it3.__bwHalf; }
            }
          }
        } catch (e) { /* 忽略处理失败 */ }
        unscaleHeiUnits(st.vm);
      }
      if (st.ourPad !== null) {
        st.ourPad = null;
        st.nodeInfo.clear();
        wrap.style.paddingTop = (st.vm && st.vm.padding_top !== undefined)
            ? Math.ceil(st.vm.padding_top) + 'px' : '';
        wrap.style.paddingBottom = (st.vm && st.vm.padding_bottom !== undefined)
            ? Math.ceil(st.vm.padding_bottom) + 'px' : '';
      } else {
        wrap.style.paddingBottom = (st.vm && st.vm.padding_bottom !== undefined)
            ? Math.ceil(st.vm.padding_bottom) + 'px' : '';
      }
    }
  }
  var masonEl = null, masonObs = null, masonMutRaf = 0;
  var scheduleFrame = window.requestAnimationFrame
    ? function (fn) { return window.requestAnimationFrame(fn); }
    : function (fn) { return setTimeout(fn, 16); };
  /* 子节点变化合并到下一渲染帧最多排布一次；不监听 attributes，自身写样式不会回流触发 */
  function masonryFromMutation() {
    if (!WIDE.matches || masonWriting || masonMutRaf) return;
    masonMutRaf = scheduleFrame(function () {
      masonMutRaf = 0;
      if (masonWriting || !WIDE.matches || pswpOpen()) return;
      try { layoutMasonry(); } catch (e) { /* 忽略处理失败 */ }
    });
  }
  function watchFeed() {
    if (masonEl && masonEl.isConnected) return;
    var el = document.querySelector('#app .main-wrap .pannelwrap');
    if (el === masonEl && masonObs) return;
    if (masonObs) { try { masonObs.disconnect(); } catch (e) { /* 忽略处理失败 */ } masonObs = null; }
    masonEl = el;
    if (!el) return;
    /* 手机单列不接管排布，但“触底”的问题同样存在 —— 周期检查在见到 feed 容器时就安装 */
    armFeedHeal();
    try {
      masonObs = new MutationObserver(function () { masonryFromMutation(); });
      masonObs.observe(el, {childList: true, subtree: true});
      /* 挂上后立即排一次：冷启动首批卡（以及容器被整体替换后的保留卡）不能再等
         refresh 的 250ms + masonry 的 120ms 节流 —— 这 ~370ms 中未定位的卡
         会先显示，随后行位写入导致整屏移动（ t=894 单卡 -185px）。同一微任务中
         排完，首个绘制帧就是定位后的位置。 */
      try { layoutMasonry(); } catch (e) { /* 忽略处理失败 */ }
    } catch (e) { masonObs = null; }
  }

  function masonry() {
    if (!WIDE.matches) {
      /* 只在“确实接管过”的那一次执行恢复：clearMasonry 需要一次全文档查询
         （`.wb-item-wrap, .profile-header, .lite-btn-more`）、逐张卡读取 offsetHeight
         （强制布局）并把站点记录中的 .hei 按重写一遍 —— 而 masonry() 挂在每个
         滚动事件上，窄屏下每个事件都重来一遍没有意义，还会反复覆盖站点自身的测量值。
         `st.ourPad !== null` 正是“这套状态仍由本脚本管理”的标记，恢复后归 null，
         这里自然不再进入；重新进入宽屏时 layoutPinned 又会重新设置。 */
      for (var q = 0; q < pinnedWraps.length; q++) {
        var stq = feedStates.get(pinnedWraps[q]);
        if (stq && stq.ourPad !== null) { clearMasonry(); break; }
      }
      return;
    }
    if (masonTimer) return;
    masonTimer = setTimeout(function () {
      masonTimer = null;
      try { layoutMasonry(); } catch (e) { /* 忽略处理失败 */ }
    }, 120);
  }

  /* 卡片高度会在图片加载完成后变化：ResizeObserver 回调合并到一帧一次重排。
     观察集合由 layoutMasonry 排布后增量维护，移除已离开文档的卡片，不再监听整页 DOM 做 :has() 查询。 */
  var masonRo = null, observeMasonCards = null, masonRoRaf = 0, masonRoSet = new Set();
  try {
    if (window.ResizeObserver) {
      masonRo = new ResizeObserver(function () {
        /* 手机单列不接管列式排布，卡片尺寸变化不需要重排。 */
        if (!WIDE.matches || masonWriting || masonRoRaf) return;
        masonRoRaf = scheduleFrame(function () {
          masonRoRaf = 0;
          if (!WIDE.matches || masonWriting || pswpOpen()) return;
          try { layoutMasonry(); } catch (e) { /* 忽略处理失败 */ }
        });
      });
      observeMasonCards = function (wraps) {
        if (!wraps) wraps = document.querySelectorAll(MASON_SEL);
        var next = new Set(), w, i, els;
        for (w = 0; w < wraps.length; w++) {
          els = wraps[w].children;
          for (i = 0; i < els.length; i++) next.add(els[i]);
        }
        var prevArr = Array.from(masonRoSet);
        for (i = 0; i < prevArr.length; i++) {
          var old = prevArr[i];
          if (!next.has(old) || !old.isConnected) {
            try { masonRo.unobserve(old); } catch (e) { /* 忽略 */ }
            masonRoSet.delete(old);
          }
        }
        next.forEach(function (el) {
          if (!masonRoSet.has(el)) {
            masonRoSet.add(el);
            masonRo.observe(el);
          }
        });
      };
    }
  } catch (e) { /* 忽略处理失败 */ }
  /* 转屏/分屏只修改视口不修改 DOM，变异观察器不会触发 refresh —— 博主主页的
     “窄屏还原结构”因此不会执行（ 1280→411 之后三颗按钮仍留在卡片的
     .bw-prof-acts 中、底栏为空，手机上的“关注”按钮消失）。这里补充一次触发。 */
  try {
    window.addEventListener('resize', function () {
      /* 从窄屏切到宽屏时，新布局下已有的卡片需要补上尺寸监听。 */
      if (WIDE.matches && observeMasonCards) { try { observeMasonCards(); } catch (e) { /* 忽略处理失败 */ } }
      masonry(); schedule();
    });
  } catch (e) { /* 忽略处理失败 */ }

  /* 路由派生的结构标记：只看 location.pathname，不碰 DOM，因此可以在注入的那一刻
     和每次 DOM 变化时同步写入。原来这些标记要等 schedule() 的 250ms 节流执行完 refresh()
     才写入，导致点开正文时先看到 0.2s 没有页边框的版式再跳到最终版式 —— 首帧就应是最终状态。
     refresh() 中仍会按同样判据重算一遍（幂等），这里只负责“第一时间”。 */
  function syncRouteClasses() {
    try {
      var p = location.pathname;
      var deep = /^\/(status|detail|comments|attitudes)\//.test(p);
      var root = document.documentElement;
      if (!root) { return; }
      root.classList.toggle('bw-deep', deep);
      /* 编辑页（撰写/转发/讨论）整页是 .m-main 这类固定列，文档永远停在 y=0，
         下拉手势会被外层 SwipeRefreshLayout 整个拦截 —— 输入时向下拖动就会触发刷新。
         SPA 换路由不重走页面加载，原生无法感知 URL 变化，只能由这里上报。 */
      if (window.BwNative && BwNative.setEditorOpen) {
        var edOpen = /^\/compose/.test(p);
        if (window.__bwEditorOpenSent !== edOpen) {
          window.__bwEditorOpenSent = edOpen;
          BwNative.setEditorOpen(edOpen);
        }
      }
      root.classList.toggle('bw-page-search', p.indexOf('/search') === 0 || p.indexOf('/s/') === 0);
      root.classList.toggle('bw-page-msg', p.indexOf('/msg') === 0 || p.indexOf('/message') === 0);
      root.classList.toggle('bw-page-me', p.indexOf('/profile') === 0 || p.indexOf('/my') === 0 || p.indexOf('/u/') === 0);
      root.classList.toggle('bw-page-home', !deep && !(p.indexOf('/search') === 0 || p.indexOf('/s/') === 0
        || p.indexOf('/msg') === 0 || p.indexOf('/message') === 0 || p.indexOf('/profile') === 0
        || p.indexOf('/my') === 0 || p.indexOf('/u/') === 0));
      /* 超话和话题页使用 Tailwind 工具类。
         按根节点类名和是否存在 .main-wrap 识别，供样式统一内容宽度。 */
      var appEl = document.getElementById('app');
      var firstEl = appEl && appEl.firstElementChild;
      var tw = !!(firstEl && firstEl.classList && firstEl.classList.contains('root') &&
        /(^|\s)max-w-/.test(firstEl.className) && !document.querySelector('.main-wrap'));
      root.classList.toggle('bw-tw', tw);
    } catch (e) { /* 忽略处理失败 */ }
  }
  syncRouteClasses();

  /* ===== 博主主页(/p/<uid> 那一族)大屏重排:左侧常驻资料卡 + 右侧微博流 ===== */
  /* 站点把这一页做成一整条竖列：头部（封面+头像+资料）、切换栏、微博卡片，
     三者都是同一个父容器下的**兄弟节点**。要在大屏上变成“左边一张常驻卡、
     右边微博流”，需要把它们分成两组 —— CSS 没有“包一层”的能力，因此这里移动节点，
     CSS 只负责两栏与卡片样式（见 theme.js 的 html.bw-prof 段）。
     只调整结构、不复制内容、不修改事件：按钮整体移入卡片，点击/菜单全由站点自身处理。
     窄屏（<768px）会还原结构，手机版式保持不变。 */
  /** 往上走到 container 的直接子节点(不在这一族里返回 null) */
  function upTo(container, node) {
    var cur = node;
    while (cur && cur.parentElement !== container) cur = cur.parentElement;
    return cur;
  }

  /* 移除旧版生成的嵌套左列：每一层容器只容纳一棵子树，先把子节点移上来再删除容器 */
  function unwrapSides(side) {
    var shells = side.querySelectorAll('.bw-prof-side');
    for (var q = 0; q < shells.length; q++) {
      var sh = shells[q];
      if (!sh.isConnected) continue;
      while (sh.firstChild) sh.parentElement.insertBefore(sh.firstChild, sh);
      sh.remove();
    }
  }

  function profParts() {
    var nav = document.querySelector('nav.m-top-nav');
    var cov = document.querySelector('.profile-cover');
    if (!nav || !cov) return null;
    /* 容器不能按“切换栏往上数两级”识别：分组完成后这两级正好位于自建的
       .bw-prof-side 中，于是每次 refresh 都会在左列内部再套一层左列
       （一份文档中 310 层，而 side 的 gridRow 按子节点数计算，套到第二层
       就只剩 span 3 —— 左列滚动两屏后不再吸顶）。先识别已有的 side，容器取其父级。 */
    var side = document.querySelector('.bw-prof-side');   // 树序第一个 = 最外那层
    if (side) unwrapSides(side);
    var W = side ? side.parentElement : (nav.parentElement && nav.parentElement.parentElement);
    if (!W || !W.children) return null;
    var A = upTo(side || W, cov) || upTo(W, cov);         // 头部那一块(里面是 .profile-cover)
    var B = upTo(side || W, nav) || upTo(W, nav);         // 切换栏那一行
    return (A && B && A !== B) ? {W: W, A: A, B: B, cov: cov, side: side} : null;
  }

  /** 底栏里要移入卡片的三个按钮：关注/已关注 / 私信 / “的热门”弹出菜单里的“全部微博” */
  function profActions() {
    var bar = document.querySelector('.m-tab-bar.m-bar-panel');
    if (!bar) return [];
    var out = [];
    /* 只取操作行的**直接**子项：站点的“私信”按钮内部还包含一个同名 .m-diy-btn，
       全量扫描会同时取走内外两个（多出一个空按钮） */
    var btns = bar.querySelectorAll('.m-ctrl-box > .m-diy-btn');
    for (var i = 0; i < btns.length; i++) {
      var t = (btns[i].innerText || '').replace(/\s+/g, '');
      /* 关注那颗按站点自己的 .m-followBtn 认,不按文案:未关注时它写"关注"、
         已关注时写"已关注",只比"已关注"会把博主主页上唯一那颗关注按钮留在底栏里,
         而大屏档底栏整条 display:none —— 入口直接不见了 */
      if (btns[i].querySelector('.m-followBtn') || t === '关注' || t === '已关注') {
        btns[i].classList.add('bw-act-follow');
        out.push(btns[i]);
      } else if (t === '私信') {
        btns[i].classList.add('bw-act-dm');
        out.push(btns[i]);
      }
    }
    var all = null, els = bar.querySelectorAll('a, li, h4, span');
    for (var j = 0; j < els.length; j++) {
      if ((els[j].innerText || '').replace(/\s+/g, '') === '全部微博') { all = els[j]; break; }
    }
    if (all) {
      /* 站点项是菜单项（li/a），外层套一层容器才有按钮的排布与描边。
         已经套过就复用：这段每次 refresh 都会执行，套用新容器会出现重复按钮 */
      var host = all.parentElement;
      if (host && host.classList && host.classList.contains('bw-prof-act')) {
        out.push(host);
      } else {
        var wrap = document.createElement('div');
        wrap.className = 'bw-prof-act bw-prof-all';
        wrap.appendChild(all);
        out.push(wrap);
      }
    }
    return out;
  }

  /** 只给底栏那两个按钮添加样式类，不移动节点 —— 窄屏档按钮本来就留在底栏中，
   *  CSS 依靠这两个类给“私信”补充站点未绘制的图标。宽屏档它们已经被移走，
   *  `.m-ctrl-box > .m-diy-btn` 自然查询不到，重复调用无副作用。 */
  function tagBarActions() {
    var bar = document.querySelector('.m-tab-bar.m-bar-panel');
    if (!bar) return;
    var btns = bar.querySelectorAll('.m-ctrl-box > .m-diy-btn');
    for (var i = 0; i < btns.length; i++) {
      var t = (btns[i].innerText || '').replace(/\s+/g, '');
      if (btns[i].querySelector('.m-followBtn') || t === '关注' || t === '已关注') {
        btns[i].classList.add('bw-act-follow');
      } else if (t === '私信') {
        btns[i].classList.add('bw-act-dm');
      }
    }
    /* 站点给这个菜单按钮的文案是动态拼接的（正常是“他的热门”/“她的热门”），个别资料
       只下发“的热门” —— 开头的“的”没有主语。只修这一种残缺字符串，其余原样保留。
       不能只取第一个 .toolbar_menu_list：已关注时“已关注”自己也是一个菜单，
       热门菜单排在它后面。同时修改 Vue 的 btn.name：只改 DOM 下次重渲染会写回来。 */
    var menus = bar.querySelectorAll('.toolbar_menu_list');
    for (var k = 0; k < menus.length; k++) {
      var mh = menus[k].querySelector('h4');
      if (!mh || (mh.textContent || '').trim() !== '的热门') continue;
      var vm = menus[k].__vue__;
      if (vm && vm.btn && vm.btn.name === '的热门') vm.btn.name = '热门';
      mh.textContent = '热门';
    }
  }

  function layoutBlogger() {
    try {
      var root = document.documentElement;
      if (!root.classList.contains('bw-cardpage')) { return; }
      var pt = profParts();
      if (!pt) { return; }
      var W = pt.W, A = pt.A, B = pt.B;
      tagBarActions();
      /* 窄屏:还原结构(头部与切换栏回到原父容器,去掉常驻容器) */
      if (!WIDE.matches) {
        if (!root.classList.contains('bw-prof')) { return; }
        var s0 = W.querySelector(':scope > .bw-prof-side');
        if (s0) {
          if (A.parentElement === s0) W.insertBefore(A, s0);
          if (B.parentElement === s0) {
            W.insertBefore(B, A.nextSibling === s0 ? s0 : A.nextSibling);
          }
          /* 按钮一颗颗还回底栏的操作行(连同我们给“全部微博”套的那层壳) */
          var acts0 = pt.cov.querySelector('.bw-prof-acts');
          if (acts0) {
            var box = document.querySelector('.m-tab-bar.m-bar-panel .m-ctrl-box') ||
              document.querySelector('.m-tab-bar.m-bar-panel');
            if (box) { while (acts0.firstChild) box.appendChild(acts0.firstChild); }
            acts0.remove();
          }
          /* 封面带是我们在大屏档多画的一层,窄屏档用不到(站点那份内联图一直没动) */
          var band0 = pt.cov.querySelector(':scope > .bw-prof-band');
          if (band0) { band0.remove(); }
          s0.remove();
        }
        W.classList.remove('bw-prof-wrap');
        root.classList.remove('bw-prof');
        return;
      }
      /* 真正的容器是“切换栏的父节点”（头部/切换栏/微博卡都是它的子节点），
         外面还套着一层 —— CSS 无法选中无类名的那一层，这里给它添加标记 */
      W.classList.add('bw-prof-wrap');
      var side = W.querySelector(':scope > .bw-prof-side');
      if (!side) {
        side = document.createElement('div');
        side.className = 'bw-prof-side';
        W.insertBefore(side, A);
      }
      if (A.parentElement !== side) side.appendChild(A);
      if (B.parentElement !== side) side.appendChild(B);
      /* sticky 的约束是这一项自己的网格区:要跨到最后一排,微博卡一多(无限下拉)
         就跟着加 —— 这一串都是同一个父容器的子节点,数一下就是行数 */
      var rows = Math.max(2, W.children.length + 2);
      if (side.style.gridRow !== '1 / span ' + rows) {
        side.style.gridRow = '1 / span ' + rows;
      }
      /* 封面带：站点把封面图作为元素自身的 background 内联写在 .profile-cover 上。
         大屏档这张卡是“上沿一条 150 的封面 + 下方资料”，整卡 cover 会把图铺到文字下方，
         而 background-size 又只能按整卡计算裁切基准 —— 所以复制一条独立的封面区域来绘制，
         基准回到那 150（与手机档 211 高的封面格同一套）。theme.js 负责隐藏整卡那份。 */
      var band = pt.cov.querySelector(':scope > .bw-prof-band');
      if (!band) {
        band = document.createElement('div');
        band.className = 'bw-prof-band';
        pt.cov.insertBefore(band, pt.cov.firstChild);
      }
      var src = pt.cov.style.backgroundImage;
      if (!src || src === 'none') { src = getComputedStyle(pt.cov).backgroundImage; }
      if (src && src !== 'none' && band.style.backgroundImage !== src) {
        band.style.backgroundImage = src;
      }
      /* 操作按钮移入卡片（卡片 = .profile-cover，它是两列网格，按钮行由 CSS 跨列） */
      var acts = pt.cov.querySelector('.bw-prof-acts');
      if (!acts) {
        acts = document.createElement('div');
        acts.className = 'bw-prof-acts';
        pt.cov.appendChild(acts);
      }
      var wants = profActions();
      for (var k = 0; k < wants.length; k++) {
        if (wants[k].parentElement !== acts) acts.appendChild(wants[k]);
      }
      if (wants.length) root.classList.add('bw-prof');
    } catch (e) { /* 忽略处理失败 */ }
  }

  /* ---- 返回搜索列表时按内容恢复位置 ----
     离开前记录视口中部卡片的身份和视口偏移，返回后逐帧将同一卡片移回原位。
     首页信息流使用独立的位置记录，不在这里处理。 */
  var LIST_PATH = '/search';
  var listAnchor = null, anchorFrozen = null, anchorRun = 0, anchorActive = false;

  function isListRoute(p) { return p.indexOf(LIST_PATH) === 0; }

  /* 路由键只保留路径、containerid 和 q，忽略进出页面时会变化的查询参数。 */
  function keyOfRoute(r) {
    var m = /[?&]containerid=([^&]*)/.exec(r);
    var q = /[?&]q=([^&]*)/.exec(r);
    var i = r.indexOf('?');
    return (i < 0 ? r : r.slice(0, i)) + '|' + (m ? m[1] : '') + '|' + (q ? q[1] : '');
  }
  function listKey() { return keyOfRoute(location.pathname + location.search); }
  function pathOf(r) { var i = r.indexOf('?'); return i < 0 ? r : r.slice(0, i); }

  function cardIdOf(el) {
    var n = el, v = null;
    while (n && !v) { v = n.__vue__; n = n.parentElement; }
    var it = v && (v.item || v.mblog);
    var k = it && (it.id || it.mid);
    return k ? String(k) : null;
  }

  function anchorOff(a) {
    /* 锚点卡此刻位于视口的什么位置；卡已不在文档中（列表重建过）返回 null */
    var el = a.el;
    if (!el || !el.isConnected || el.closest('.lite-page-wrap')) return null;
    var r = el.getBoundingClientRect();
    return r.height ? Math.round(r.top) : null;
  }

  function noteListAnchor() {
    /* 返回恢复期间不重新记录锚点，避免把列表重建中的临时卡片作为目标。 */
    if (anchorActive || anchorFrozen || location.pathname.indexOf(LIST_PATH) !== 0) return;
    var y = window.pageYOffset || 0;
    /* 锚点卡仍在文档中：每次滚动都刷新它当前的视口位置（一次 rect，不扫描卡片）。
       160px 阈值只决定“是否更换锚点卡”—— 更换需要扫描一遍卡片盒，避免每帧都扫描才是这个阈值的作用。 */
    var off = listAnchor ? anchorOff(listAnchor) : null;
    if (off !== null) {
      listAnchor.off = off;
      listAnchor.y = y;
      if (Math.abs(y - listAnchor.sy) < 160) return;
    }
    var cards = document.querySelectorAll('.card9');
    var mid = window.innerHeight / 2, best = null;
    for (var i = 0; i < cards.length; i++) {
      var el = cards[i];
      if (el.closest('.lite-page-wrap')) continue;        // 正文页自己那张卡(返回途中路由已是 /search)
      var r = el.getBoundingClientRect();
      if (r.height < 40) continue;
      var id = cardIdOf(el);
      if (!id) continue;
      var d = Math.abs(r.top + r.height / 2 - mid);
      if (!best || d < best.d) best = {d: d, id: id, off: Math.round(r.top), el: el};
    }
    if (best) listAnchor = {key: listKey(), id: best.id, off: best.off, y: y, sy: y, el: best.el};
    else if (listAnchor) listAnchor.y = y;
  }

  /* 锚点卡:只认列表里的(见 anchorOff 里同一条判据) */
  function findCard(id) {
    var cs = document.querySelectorAll('.card9');
    for (var i = 0; i < cs.length; i++) {
      if (cs[i].closest('.lite-page-wrap')) continue;
      if (cardIdOf(cs[i]) === id) return cs[i];
    }
    return null;
  }

  /* 站点的列表组件(Page):$data 里有 cards、原型上有 next()。从根组件广度优先找,找不到回 null。 */
  function pageVm() {
    var app = document.getElementById('app');
    var q = app && app.__vue__ ? [app.__vue__] : [];
    for (var n = 0; n < q.length && n < 400; n++) {
      var v = q[n];
      if (!v) continue;
      if (v.$data && v.$data.cards && typeof v.next === 'function') return v;
      var kids = v.$children || [];
      for (var i = 0; i < kids.length; i++) q.push(kids[i]);
    }
    return null;
  }

  /* 它的 next():滚到底自动取下一页走的就是它(直接调用卡 17→27)。 */
  function loadMore() {
    var v = pageVm();
    if (v && !v.loading && !v.failed) { try { v.next(); } catch (e) { /* 忽略处理失败 */ } }
  }

  /* ===== 返回列表时延后首屏请求 =====
     从列表进入正文再返回同一列表时，如果缓存已还原，就跳过一次首屏请求，避免覆盖缓存内容。
     没有缓存时照常请求，只影响新实例的第一次 next()。 */
  var pageNextPatched = false, pageHold = '', pageNextTryAt = 0;
  var lastPushAt = 0;
  /* 当前历史条目的上一条是否为首页：供 goHomeInApp 决定“后退一步”还是“路由 push 首页”。
     只记录本份文档中看到的 push/replace（整页加载会重新开始）；popstate 之后上一条无法确定，
     保守设为 false（执行 push，同样不重载）。 */
  var homeInBack = false;
  function repoHomePath(p) { return /^\/(index(\.html)?)?$/.test(p); }
  function repoUrlPath(u) {
    try { return new URL(String(u), location.href).pathname; } catch (e) { return ''; }
  }
  try {
    var rawPush = history.pushState;
    history.pushState = function () {
      lastPushAt = Date.now();
      /* 从首页 push 到其它页面（点击搜索框/消息入口）：记录上一条是首页 */
      try {
        var tp = arguments[2] != null ? repoUrlPath(arguments[2]) : '';
        homeInBack = repoHomePath(location.pathname) && !!tp && !repoHomePath(tp);
      } catch (e) { homeInBack = false; }
      return rawPush.apply(this, arguments);
    };
    var rawReplace = history.replaceState;
    if (typeof rawReplace === 'function') {
      history.replaceState = function () {
        /* 首页条目被替换或替换为首页时，上一条不再是首页；普通页内 replace（补参数等）不处理 */
        try {
          if (arguments[2] != null &&
              (repoHomePath(location.pathname) || repoHomePath(repoUrlPath(arguments[2])))) {
            homeInBack = false;
          }
        } catch (e) { /* 忽略处理失败 */ }
        return rawReplace.apply(this, arguments);
      };
    }
  } catch (e) { /* 忽略处理失败 */ }
  function patchPageNext() {
    if (pageNextPatched || !isListRoute(location.pathname)) return;
    var nowPn = Date.now();
    if (nowPn - pageNextTryAt < 800) return;
    pageNextTryAt = nowPn;
    var v = pageVm();
    var m = v && v.constructor && v.constructor.options && v.constructor.options.methods;
    if (!m || typeof m.next !== 'function') return;
    pageNextPatched = true;
    if (m.next.__bwHold) return;
    var orig = m.next;
    var wrapped = function () {
      var vm = this;
      if (!vm.__bwNextSeen) {
        vm.__bwNextSeen = true;                      // 这个实例的第一次 next():就是指令 bind 里的首屏加载
        if (pageHold && pageHold === listKey()) {
          pageHold = '';
          vm.__bwHeld = true;                       // restoreListAnchor 的 wait() 认它:这一列不会再被换
          setTimeout(function () {
            /* bind 与 mounted 在同一轮任务里,走到这里缓存还原已经发生 */
            if (isListRoute(location.pathname) && vm.cards && vm.cards.length) return;
            vm.__bwHeld = false;
            orig.apply(vm, arguments);
          }, 0);
          return;
        }
      }
      return orig.apply(vm, arguments);
    };
    wrapped.__bwHold = true;
    m.next = wrapped;
  }

  /* 分组栏的吸顶判定跟随对齐后的位置：站点那条挂在 100ms 节流的 scroll 监听上，
     返回后的前一两次渲染栏仍按“刚挂载、未吸顶”绘制，要等它自身触发。这里代它判断一次（与它自身的
     scroll() 等价，幂等），DOM 更新在微任务中，赶在本帧渲染之前。找不到组件则不处理。 */
  function syncBarFixed() {
    var ph = document.querySelector('.m-top-nav-wrapper');
    var v = ph && ph.parentElement && ph.parentElement.__vue__;
    if (v && typeof v.scroll === 'function' && v.$data && 'fixed' in v.$data) {
      try { v.scroll(); } catch (e) { /* 忽略处理失败 */ }
    }
  }

  function restoreListAnchor() {
    /* 不在列表页时保留已冻结的锚点，供返回后使用。 */
    if (!isListRoute(location.pathname)) return;
    var a = anchorFrozen;
    if (!a || a.key !== listKey()) { anchorFrozen = null; return; }   // 回到的不是冻着的那个列表
    var run = ++anchorRun;
    anchorActive = true;
    var t0 = Date.now(), still = 0, el = null, lastMore = 0, lastFix = Date.now();
    /* 等列表组件和卡片数组完成更新后再恢复位置。
       正文容器尚未移除时不处理，延后首屏请求时等待缓存挂载完成。 */
    var vm0 = pageVm(), oldCards = vm0 && vm0.cards;
    var wait = function () {
      if (document.querySelector('.lite-page-wrap')) return true;
      var vm = pageVm();
      if (!vm) return !oldCards;                      // 上一页本来就没有这一列(正文页):等列表组件挂上
      if (vm !== vm0 || vm.cards !== oldCards) return false;   // 换过页 / 换过列
      return !(vm.__bwHeld && vm._isMounted && vm.cards && vm.cards.length);
    };
    var stop = function (keepPad) {
      if (run !== anchorRun) return;                 // 被新一轮/用户接手顶掉了:他们自己收尾
      anchorActive = false;
      anchorFrozen = null;
      if (keepPad) {
        if (typeof padCheck === 'function') padCheck();
      } else if (typeof padClear === 'function') padClear();
    };
    var step = function () {
      if (run !== anchorRun) return;
      /* 最长观察 6s；对齐后继续观察 1.5s，覆盖列表再次替换的情况。 */
      if (Date.now() - t0 > 6000 || !isListRoute(location.pathname) || a.key !== listKey()) { stop(still > 0); return; }
      if (wait()) { requestAnimationFrame(step); return; }
      var vh = window.innerHeight, y = window.pageYOffset || 0;
      if (!el || !el.isConnected) el = findCard(a.id);
      if (el) {
        var r = el.getBoundingClientRect();
        var delta = Math.round(r.top - a.off);
        /* 文档至少要有“卡的文档顶 + 一屏 - off”那么高，这张卡才能回到原位：返回后站点只重建了第一页，
           锚点卡靠近页尾时缺少的那一截由占位层补上（随后 next() 取回下一页，占位层自动移除）。 */
        padTo(Math.ceil(r.top + y + vh - a.off));
        if (Math.abs(delta) > 1) { window.scrollBy(0, delta); still = 0; lastFix = Date.now(); }
        else {
          still++;
          /* 对齐后同步记录：重建后的列与离开前不同时 scrollY 会随之变化
             （有一轮 1382→1956），紧接着再次离开时，深位置分支要按当前位置增加占位高度。 */
          a.y = Math.round(y);
          if (listAnchor && listAnchor.key === a.key) { listAnchor.off = a.off; listAnchor.y = a.y; }
        }
      } else if (document.querySelector('.card9')) {
        /* 列表已挂载、锚点卡却不在其中（离开时位于很深的位置，重建只到第一页）：
           先用占位层保持离开时的滚动位置，再让站点继续向下请求，直到取到锚点卡。 */
        padTo(a.y + vh);
        if (Math.abs(y - a.y) > 1) { window.scrollTo(0, a.y); still = 0; lastFix = Date.now(); }
      }
      /* 高度不足时请求下一页（节流 400ms；到末尾后站点自身会返回空结果） */
      if (docPad && Date.now() - lastMore > 400) { lastMore = Date.now(); loadMore(); }
      syncBarFixed();
      /* 对齐、不需要占位层、并且 1.5s 内没有再次变化后停止 */
      if (still >= 10 && !docPad && Date.now() - lastFix > 1500) { stop(true); return; }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /* DOM 或路由变过之后,下一次 refresh 要做一遍结构整理;纯滚动事件只走轻量部分 */
  var structDirty = true, lastNavCur = '', lastComposePath = null;
  function refresh() {
    try {
      var p = location.pathname;
      /* 落到他人旧版主页(/profile/{uid})时统一换成 /u/{uid}(见 normalizeProfileRoute) */
      if (normalizeProfileRoute()) return;
      var cur = 'home';
      if (p.indexOf('/search') === 0 || p.indexOf('/s/') === 0) cur = 'search';
      // 站点的消息路由是 /message,不是 /msg —— 之前只比 '/msg' 会漏判(高亮和版式都受影响)
      else if (p.indexOf('/msg') === 0 || p.indexOf('/message') === 0) cur = 'msg';
      else if (p.indexOf('/profile') === 0 || p.indexOf('/my') === 0 || p.indexOf('/u/') === 0) cur = 'me';
      if (structDirty || cur !== lastNavCur) {
        lastNavCur = cur;
        var items = document.querySelectorAll('.bw-nav-item');
        for (var i = 0; i < items.length; i++) {
          if (items[i].getAttribute('data-k') === cur) items[i].classList.add('cur');
          else items[i].classList.remove('cur');
        }
      }
      var y = window.pageYOffset || document.documentElement.scrollTop || 0;
      /* “上滑收起悬浮件”只针对手机底部横栏：该横栏会遮挡内容。
         平板上导航是左侧竖栏、发博球位于右下角，两者位于不同角落、都不遮挡内容，
         收起反而让用户找不到入口，所以宽屏下不收起（顶栏在平板本来就随内容滚走） */
      var hidden = trackScroll(y) && !WIDE.matches;
      // 撰写页、正文页(正文/评论/点赞列表)与打开的视频层要沉浸式观看,隐藏悬浮件;
      // 这些页面/图层自带返回箭头,配合系统返回键足够退出。
      // 同时在 <html> 上打 bw-deep 标记,theme.js 据此套用正文页的大屏双栏布局
      var deep = /^\/(status|detail|comments|attitudes)\//.test(p);
      // 私信会话页(见下方 immersive 的注释)
      var chat = p.indexOf('/message/chat') === 0;
      document.documentElement.classList.toggle('bw-deep', deep);
      // 给 theme.js 一个明确的路由钩子,免得用 :has(结构选择器) 猜页面
      var root = document.documentElement;
      root.classList.toggle('bw-page-search', cur === 'search');
      root.classList.toggle('bw-page-msg', cur === 'msg');
      root.classList.toggle('bw-page-me', cur === 'me');
      root.classList.toggle('bw-page-home', cur === 'home' && !deep);
      /* 热点直播活动页(weibo.com/l/wblive/act):站点脚本要一个只有微博客户端才有的
         `wbx` 全局,在 WebView 里抛 ReferenceError 后永久停在 "loading..."。
         这里只在**确实没渲染出内容**时打标记,真能加载的直播页不受影响。
         只有这一族路径需要读整块文案,其余页面直接跳过(不读 #app.textContent)。 */
      if (/^\/l\/wblive\//.test(p)) {
        var liveApp = document.getElementById('app');
        var liveTxt = liveApp ? (liveApp.textContent || '').trim() : '';
        root.classList.toggle('bw-livefail', /^loading\.{0,3}$/i.test(liveTxt));
      } else if (root.classList.contains('bw-livefail')) {
        root.classList.remove('bw-livefail');
      }
      var dirty = structDirty;
      if (dirty) {
        killAppNags();
        /* 设置及其子页是另一套旧架构（根节点 div#box、没有 #app），按结构标记而不是按路由推断：
           凡是带 .module-topbar 的页面都走 theme.js 中 html.bw-legacy 那一组版式 */
        root.classList.toggle('bw-legacy', !document.getElementById('app') && !!document.querySelector('.module-topbar'));
        /* 出错页（404/500）：站点服务端直出的 .h5-4box（标题“微博 - 出错了404”），
           既没有 #app 也不是 .module-topbar，标记会回退为 bw-server —— 而 bw-server
           那组是按“设置族列表页”排版的（64px 顶距 + 通栏卡片），套到只有图和文字链的
           错误页上只会让它贴顶左对齐。theme.js 的 html.bw-404 单独一套（居中卡片）。 */
        root.classList.toggle('bw-404', !!document.querySelector('.h5-4box'));
        /* 还有一批更早的“服务端直出页”（隐私设置 /setting/priset、屏蔽设置 /setting?tab=block、
           悄悄关注、编辑资料 /users/…?set=1、账号安全 security.weibo.com/account/security）：
           既没有 #app 也没有 .module-topbar，根节点是 .m-container-max / #h5_page_wrap /
           未加样式的 div>form / div.card11。全站那套 #app 作用域的边距/卡片规则不适用于它们，
            1280 下内容是 750px / 640px 贴左、顶栏 797px 固定，与其它页面样式不一致。
           判据按“没有 #app”确定：passport 与站外主机在文件头已经 return，旧架构 #box 页
           由 bw-legacy 单独负责（它自带 #box 的留白规则，再叠加 bw-server 会变成双份顶距）。 */
        root.classList.toggle('bw-server', !document.getElementById('app') && !root.classList.contains('bw-legacy'));
        /* 设置首页还有第二种外壳：从“我的”点设置进入是 Vue 路由页（#app + 一串 .lite-setup 行），
           直接输入 /home/setting 才是旧架构 #box 页。Vue 那种的顶栏同样被本脚本隐藏了，
           但站点保留的 44px 留白不够，左上返回球（14..56）会覆盖第一行 */
        root.classList.toggle('bw-setup', !!document.querySelector('.lite-setup'));
        /* 服务端卡片页按结构识别：存在 .m-top-bar 且没有 .main-wrap。
           供样式统一顶栏、卡片和内容宽度。 */
        root.classList.toggle('bw-cardpage',
          !!document.querySelector('.m-top-bar') && !document.querySelector('.main-wrap'));
        /* 头条文章页(card.weibo.com/article/m/show/…):也是 .m-container-max 壳,
           但版式要单独按阅读栏排,给 theme.js 一个结构标记 */
        root.classList.toggle('bw-article', !!document.querySelector('.m-feed .f-art, h2.f-art-tit'));
        /* 微服务落地页(/c/wbox?id=…):只有一块 .m-v8-m2(App 图标 + "打开微博客户端"
           按钮),在纯 WebView 里就是一张打不开的插画。标记给 theme.js 收成可读的一屏。 */
        root.classList.toggle('bw-wbox',
          p.indexOf('/c/wbox') === 0 && !!document.querySelector('.m-v8-m2'));
        layoutBlogger();      /* 大屏两栏:先分组再让 masonry 认容器(这一族其实没有信息流网格,顺序只为稳妥) */
      }
      masonry();
      watchFeed();
      if (dirty) {
        var composeNow = p.indexOf('/compose') === 0;
        if (composeNow || lastComposePath !== p) {
          lastComposePath = p;
          paintComposeIcons();
          paintComposeCaret();
          watchComposeIcons();
          watchComposeFocus();
          syncComposeMirror();
          placeComposeAvatar();
          allowComposeThumbnails();
        }
        syncGalleryOverlay();
        syncMsgBadge();
      }
      noteListAnchor();
      patchPageNext();      /* 趁人在列表页上,把 next() 的钩子挂到列表组件的构造器上(见"返回列表"那段) */
      padCheck();          /* 占位层只等到真内容够高为止(见"文档占位层"那段) */
      if (dirty) {
        clampNineGrid();
        syncSearchTabStrip();
        structDirty = false;
      }
      /* 悬浮导航与发博按钮只在四个主 tab 出现，其余一律隐藏：
         正文页 / 私信会话（那条输入框在常规流里，胶囊覆盖上去重叠 388x39） / 撰写 /
         设置族（旧架构 #box + 服务端直出子页） / 头条文章 / 超话 / 热搜条目页
         都自然落在 !isMainTab() 中，不用逐个枚举。
         全屏看图与全屏视频层即使在主 tab 上也要临时隐藏（悬浮件 z-index 比它们高）。 */
      /* overlayOpen() 在这一次 refresh 里只算一遍：它内部是三个 querySelector +
         可能两次 getComputedStyle，而 refresh 挂在每个滚动事件上(profiler 里
         pswpOpen 一项就占 2.4%)。同一个同步批次里结果不可能变，算一次分给
         overlayEdge 与 syncOverlayChrome 共用。 */
      var ov = overlayOpen();
      lastHidden = hidden;
      /* 状态切换时 overlayEdge 会立即自行设置一遍；没有切换时这一趟也照常设置，
         路由/滚动带来的变化同样需要反映到悬浮件上 */
      overlayEdge(ov);
      syncOverlayChrome(ov, !dirty);
      var tb = document.querySelector('.lite-topbar.main-top');
      if (tb) {
        /* 玻璃底已在 theme.js 常驻(不再按滚动位置切换),这里只管上滑隐藏 */
        tb.classList.toggle('bw-hidden', hidden);
      }
      syncFloatChrome(deep, hidden, ov, !dirty);
      syncDrop();
      fixSearchHint();
    } catch (e) { /* 忽略处理失败 */ }
  }

  /* ===== 他人主页归一：站内统一使用带分栏的 /u/{uid} =====
     站点给他人主页下发两套模板：
       - /profile/{uid}：旧模板，只有 .profile-header + 一份自排网格，没有
         「精选 / 微博 / 相册」分栏（平板下还会出现内容不加载）；
       - /u/{uid}：cardpage 模板，左栏资料 + 右栏 feed + 分栏 —— /n/{nick}
         也是站点自身 302 过去的那一套。
     站内所有入口（头像、昵称、@、转发链）的 href 都写成 /profile/{uid}，
     所以统一在这里改写，不为旧模板单独修改。
     自己主页（/profile/{自己的 uid}，链接常带 user_token）保持站点原样；
     /p/ 那些“全部微博 / 超话 / 话题”卡片页不是个人主页，不处理。 */
  function profileTarget(a) {
    var raw = a && a.getAttribute && a.getAttribute('href');
    if (!raw) return null;
    var u;
    try { u = new URL(raw, location.href); } catch (e) { return null; }
    if (u.hostname !== 'm.weibo.cn') return null;
    var m = /^\/profile\/(\d+)\/?$/.exec(u.pathname);
    if (!m) return null;
    /* cfg 是 /api/config 的结果。未取得之前不判断（无法区分自己与他人），
       这次点击交给站点原样跳转 —— 配置获取后再点击则执行改写 */
    if (!cfg || !cfg.uid) return null;
    if (String(cfg.uid) === m[1]) return null;
    return 'https://m.weibo.cn/u/' + m[1];
  }

  /* 捕获阶段拦截：站点自身的 SPA 跳转挂在元素上（冒泡阶段），先一步 preventDefault
     并 stopPropagation，它就不会把 /profile 压入历史、也不会先渲染旧模板。
     使用整页加载落地 /u/，历史中留下的是 /u/ 这一条 —— 返回直接回到上一页，
     不会被“改写到 /profile 再跳回来”形成死循环。 */
  try {
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || (e.button || 0) !== 0) return;
      var n = e.target;
      while (n && n !== document && !(n.tagName === 'A' && n.getAttribute('href'))) n = n.parentElement;
      if (!n || n === document) return;
      var to = profileTarget(n);
      if (!to) return;
      e.preventDefault();
      e.stopPropagation();
      location.href = to;
    }, true);
  } catch (e) { /* 忽略处理失败 */ }

  /* 备用处理：有些入口通过脚本 router.push('/profile/…') 进入，没有可拦截的 <a>。
     落地后把这条历史**替换**为 /u/ 版本（replace 不新增记录，返回仍回到上一页）。 */
  var profileRedirecting = false;
  function normalizeProfileRoute() {
    if (profileRedirecting || !cfg || !cfg.uid) return false;
    var m = /^\/profile\/(\d+)\/?$/.exec(location.pathname);
    if (!m || String(cfg.uid) === m[1]) return false;
    profileRedirecting = true;
    location.replace('https://m.weibo.cn/u/' + m[1] + location.hash);
    return true;
  }

  var timer = null;
  function schedule() {
    if (timer) return;
    structDirty = true;
    timer = setTimeout(function () {
      timer = null;
      build();
      refresh();
      if (!cfgRequested) loadConfig(null);
    }, 250);
  }

  /* 换页不能等待 250ms 节流：从正文页/个人页返回首页时，返回球要等下一次
     schedule 才隐藏 —— 路由离开内页 +150ms，球到 +411ms 才消失（延迟 261ms，
     接近防抖的 250ms），用户看到“球显示在信息流上方，短暂停留后才消失”。
     路由键一变就在同一批变化中同步一次，并取消待执行的防抖，不再执行第二遍。 */
  var lastRoute = location.pathname + location.search;
  function routeChanged() {
    var now = location.pathname + location.search;
    if (now === lastRoute) return false;
    var prev = lastRoute;
    /* 列表身份一变就更换页面的记录（身份 = 路径 + containerid + q，见 keyOfRoute。“同路径只更换查询串”
       也算换页：热搜结果页点击话题链接进入的话题流同样位于 /search 下）。
       - 离开一个列表去别处（正文 / 另一个列表）：冻结锚点 —— 回来后重建期间它不能被
         “当下扫描到的那张卡”改写（见 noteListAnchor 的 anchorFrozen 注释）；
       - 回到冻结的那个列表：保留，马上由 restoreListAnchor 使用；
       - 落到别的列表上：上一份冻结的锚点与这一页无关，清除，否则 noteListAnchor 会一直拒绝记录。 */
    var kNow = keyOfRoute(now), kPrev = keyOfRoute(prev);
    if (isListRoute(pathOf(prev)) && kPrev !== kNow && listAnchor && listAnchor.key === kPrev) {
      var off = anchorOff(listAnchor);            // 列表还在屏上(返回途中 DOM 还没换):用此刻的位置
      if (off !== null) listAnchor.off = off;
      anchorFrozen = {key: listAnchor.key, id: listAnchor.id, off: listAnchor.off, y: listAnchor.y};
    } else if (isListRoute(location.pathname) && !(anchorFrozen && anchorFrozen.key === kNow)) {
      anchorFrozen = null;
    }
    /* 从列表点击离开（前进导航）：回到同一个列表这一趟，避免站点的首屏加载替换缓存的列
       （见 patchPageNext）。按 pushState 的时间戳识别“点击离开”：按返回键离开列表时路由器不走
       pushState，之后再从入口点击进入属于全新进入，照常重新请求。 */
    if (isListRoute(pathOf(prev)) && kPrev !== kNow && Date.now() - lastPushAt < 3000) pageHold = kPrev;
    /* 更换的是路径而不是查询串：上一页留下的占位层与“切页签观察”失效
       （切换页签 / 列表之间互跳只改查询串，那一层还需要保留以覆盖列表清空期间） */
    if (location.pathname !== pathOf(prev)) {
      if (typeof padClear === 'function') padClear();
      if (typeof tabHoldStop === 'function') tabHoldStop();
    }
    lastRoute = now;
    /* 上一页留下的“上滑收起”状态不能带入新页面：SPA 换路由常发生在滚动过程中，
       新页第一帧的 y 与旧页最后一帧的 y 比较会得到错误的收起状态（甚至一直收起）。
       新页挂载后站点会还原离开时的 scrollTop（首页）或由锚点逐帧对齐（搜索页），
       这类程序化跳变也不属于上滑：暂停方向判断，等用户实际操作后再恢复（见 scrollRestoreGuard）。 */
    lastY = -1;
    scrollHide = false;
    scrollRestoreGuard = true;
    structDirty = true;
    homeNavAt = 0;
    return true;
  }

  /* ===== 首页返回后的显示检查 =====
     站点首页只渲染滚动位置附近的一段卡片，窗口位置由站点自己的滚动事件维护（300ms 一次）。
     从正文返回首页时，站点会还原离开前保存的窗口和滚动位置；如果两者对不上（保存时窗口还在
     旧位置，或者浏览器把滚动位置还原成了另一个值），视口会落在 padding 撑出的空白区，
     要等用户再次滑动触发站点滚动处理才会补回卡片。
     这里在回到首页后检查视口内是否能命中卡片；不能命中就调用站点自己的滚动处理按当前
     滚动位置补回，仍无效时按站点记录的数据重建一次窗口，最后才用站点自己的首屏请求恢复。 */
  var homeGuardGen = 0, homeGuardTimers = [];

  function isHomePath() {
    return location.pathname === '/' || location.pathname === '/beta';
  }

  function homeGuardCancel() {
    homeGuardGen++;
    for (var hgi = 0; hgi < homeGuardTimers.length; hgi++) clearTimeout(homeGuardTimers[hgi]);
    homeGuardTimers = [];
  }

  /** 视口内是否有能响应点击的卡片（不仅看矩形相交，还做命中测试排除不可见节点） */
  function homeCardVisible() {
    var cards = document.querySelectorAll('#app .wb-item-wrap');
    var vh = window.innerHeight || document.documentElement.clientHeight || 0;
    var vw = window.innerWidth || 360;
    if (!vh || !cards.length) return false;
    for (var i = 0; i < cards.length; i++) {
      var el = cards[i], r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || r.bottom <= 2 || r.top >= vh - 2) continue;
      var top = Math.max(2, r.top), bottom = Math.min(vh - 2, r.bottom);
      if (bottom - top < 4) continue;
      var x = Math.round(Math.min(vw - 6, Math.max(6, (r.left + r.right) / 2)));
      var pad = Math.min(16, (bottom - top) / 4);
      var ys = [top + pad, (top + bottom) / 2, bottom - pad];
      for (var j = 0; j < ys.length; j++) {
        var hit = document.elementFromPoint(x, ys[j]);
        if (hit && (hit === el || el.contains(hit) ||
            (hit.closest && hit.closest('.wb-item-wrap') === el))) return true;
      }
    }
    return false;
  }

  /** 找首页信息流组件：优先用容器上的 $refs.cont 定位，容器还没挂上时再沿组件树查找 */
  function findHomeFeedVm() {
    try {
      var root = document.getElementById('app');
      if (!root) return null;
      var queue = [root], seen = new Set();
      for (var qi = 0; qi < queue.length && qi < 600; qi++) {
        var el = queue[qi];
        if (!el || seen.has(el)) continue;
        seen.add(el);
        var v = el.__vue__;
        while (v) {
          if (v.$data && v.$data.list_all && typeof v.scrolling === 'function') return v;
          v = v.$parent;
        }
        for (var i = 0; i < el.children.length; i++) queue.push(el.children[i]);
      }
    } catch (e) { /* 忽略处理失败 */ }
    return null;
  }

  /** 滚动 1px 后立即还原：触发浏览器的滚动重绘和站点的滚动处理，不改变最终位置 */
  function nudgeHomeScroll() {
    try {
      var doc = document.scrollingElement || document.body;
      if (!doc) return;
      var y = window.pageYOffset || doc.scrollTop || 0;
      var max = Math.max(0, doc.scrollHeight - (window.innerHeight || 0));
      var dir = y < max ? 1 : (y > 0 ? -1 : 0);
      if (!dir) return;
      var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
      window.scrollTo(0, y + dir);
      raf(function () {
        if (!isHomePath()) return;
        try { window.scrollTo(0, y); } catch (e) { /* 忽略处理失败 */ }
      });
    } catch (e) { /* 忽略处理失败 */ }
  }

  /** 调用站点自身的滚动处理；strong 时额外重置滚动锁并做一次滚动往返 */
  function kickHomeFeed(vm, strong) {
    try {
      if (!vm) {
        if (strong) nudgeHomeScroll();
        return;
      }
      if (typeof vm.scrolling === 'function') {
        if (window.onscroll !== vm.scrolling) window.onscroll = vm.scrolling;
        vm.is_scrolling = false;
        vm.scrolling();
      }
      if (strong) {
        var cont = vm.$refs && vm.$refs.cont;
        if ((!cont || !cont.children.length) && typeof vm.$forceUpdate === 'function') {
          vm.$forceUpdate();
        }
        nudgeHomeScroll();
      }
    } catch (e) { /* 忽略处理失败 */ }
  }

  /** 按站点保存的 list_all 与每条卡片的 hei，重建覆盖当前滚动位置的渲染窗口（仅手机单列使用） */
  function rebuildHomeWindow(vm) {
    if (WIDE.matches) return false;
    try {
      var all = vm.list_all;
      if (!all || !all.length) return false;
      var doc = document.scrollingElement || document.body;
      var y = window.pageYOffset || doc.scrollTop || 0;
      var vh = window.innerHeight || 600;
      var fs = vm.first_scroll;
      var lead = (fs && fs > 0) ? fs : Math.round(vh * 2);
      var total = 0, i, h;
      for (i = 0; i < all.length; i++) total += Math.max(0, (all[i] && all[i].hei) || 0);
      if (total <= 0) return false;
      var from = Math.max(0, y - lead);
      var to = Math.min(total, y + vh + lead);
      var acc = 0, start = -1, pt = 0, end = all.length;
      for (i = 0; i < all.length; i++) {
        h = Math.max(1, (all[i] && all[i].hei) || 1);
        if (start < 0 && acc + h > from) { start = i; pt = acc; }
        acc += h;
        if (acc >= to) { end = i + 1; break; }
      }
      if (start < 0) { start = Math.max(0, all.length - 1); pt = Math.max(0, total - 1); }
      if (end <= start) end = Math.min(all.length, start + 1);
      var maxCount = Math.max(24, ((vm.count | 0) || 20) + 6);
      if (end - start > maxCount) end = start + maxCount;
      var curH = 0;
      for (i = start; i < end; i++) curH += Math.max(1, (all[i] && all[i].hei) || 1);
      var cur = all.slice(start, end);
      if (!cur.length) return false;
      vm.padding_top = Math.round(pt);
      vm.padding_bottom = Math.round(Math.max(0, total - pt - curH));
      vm.list_cur = cur;
      vm.since = cur[0].feed_id;
      vm.max = cur[cur.length - 1].feed_id;
      vm.last_scrolltop = Math.round(pt);
      vm.is_scrolling = false;
      vm.is_loading = false;
      if (typeof vm.$forceUpdate === 'function') vm.$forceUpdate();
      return true;
    } catch (e) { return false; }
  }

  function homeGuardStage(gen, stage) {
    if (gen !== homeGuardGen || !isHomePath()) return;
    /* 正文页 DOM 还没换掉时留给后续检查点 */
    if (document.querySelector('.lite-page-wrap') || document.querySelector('#app .lite-page-top')) return;
    var main = document.querySelector('#app .main-wrap');
    if (!main) return;
    if (homeCardVisible()) return;
    var wrap = main.querySelector('.pannelwrap');
    var vm = wrap ? findFeedVm(wrap) : null;
    if (!vm) vm = findHomeFeedVm();
    var hasDom = !!(wrap && wrap.children.length);
    var hasCur = !!(vm && vm.list_cur && vm.list_cur.length);
    /* 列表还没有任何已渲染内容（首屏加载或骨架屏）时不处理 */
    if (!hasDom && !hasCur) return;
    if (stage === 0) { kickHomeFeed(vm, false); return; }
    if (stage <= 2) { kickHomeFeed(vm, true); return; }
    if (stage === 3) {
      if (!(vm && rebuildHomeWindow(vm))) kickHomeFeed(vm, true);
      return;
    }
    if (stage === 4) { kickHomeFeed(vm, true); return; }
    /* 多轮恢复后仍无可见卡片：用站点自己的首屏请求重新取一页，避免停在空白页 */
    if (vm && !vm.is_request && !vm.is_refresh && typeof vm.pull_refresh === 'function' &&
        !homeCardVisible()) {
      vm.pull_refresh();
    } else if (!vm) {
      schedule();
    }
  }

  function armHomeGuard() {
    if (!isHomePath()) return;
    homeGuardCancel();
    var gen = homeGuardGen;
    var delays = [110, 430, 860, 1350, 1900, 2500];
    for (var i = 0; i < delays.length; i++) {
      (function (stage, delay) {
        homeGuardTimers.push(setTimeout(function () {
          if (gen !== homeGuardGen) return;
          try { homeGuardStage(gen, stage); } catch (e) { /* 忽略处理失败 */ }
        }, delay));
      })(i, delays[i]);
    }
  }

  schedule();
  try {
    window.addEventListener('scroll', refresh, {passive: true});
    window.addEventListener('popstate', function () {
      /* 历史里退/进了一格:上一格是什么不再能由 pushState 那层的记录保证,保守清掉 */
      homeInBack = false;
      structDirty = true;
      homeGuardCancel();
      /* 浏览器/系统返回不一定伴随 DOM 变异,路由变化也立刻同步一次 */
      syncRouteClasses();
      /* 原生的返回操作可能早于开关状态上报（浮层已经打开、原生仍判断为“未打开”），于是这次返回
         被当作页面后退处理。看图器会把 #&gid=… 写到地址上，历史后退时应由它关闭 ——
         站点自身的关闭路径并不总能处理，这里补充一次。每次开图只补充一次：
         站点收合时还会再次回退历史，再补充一次会把用户退回上一页。 */
      if (pswpOpen() && !galleryClosedByPop) {
        galleryClosedByPop = true;
        closeGallery();
      }
      if (routeChanged()) {
        if (timer) { clearTimeout(timer); timer = null; }
        build();
        refresh();
        restoreListAnchor();
        if (isHomePath()) armHomeGuard();
      }
    }, {passive: true});
    /* 用户开始触摸说明已经在自行滚动，停止后台检查，不与其抢滚动位置 */
    document.addEventListener('touchstart', function () {
      if (homeGuardTimers.length) homeGuardCancel();
    }, {capture: true, passive: true});
    /* 整页返回（包括从缓存恢复的页面）：站点在离开时清掉了 window.onscroll，
       缓存恢复不会重新执行它的 mounted，这里补回滚动处理并检查一次显示 */
    window.addEventListener('pageshow', function (e) {
      if (!e || !e.persisted || !isHomePath()) return;
      try {
        var wrap = document.querySelector('#app .main-wrap .pannelwrap');
        var vm = wrap ? findFeedVm(wrap) : findHomeFeedVm();
        if (vm) {
          if (window.onscroll !== vm.scrolling) window.onscroll = vm.scrolling;
          vm.is_scrolling = false;
          vm.is_loading = false;
          vm.is_request = false;
        }
      } catch (e2) { /* 忽略处理失败 */ }
      armHomeGuard();
    });
    /* 整页返回时文档重新加载，站点要到 mounted 里才还原列表；等页面加载完成后再检查 */
    try {
      var navEntry = (window.performance && window.performance.getEntriesByType)
        ? window.performance.getEntriesByType('navigation')[0] : null;
      var navType = navEntry ? navEntry.type
        : (window.performance && window.performance.navigation ? window.performance.navigation.type : 0);
      if ((navType === 'back_forward' || navType === 2) && isHomePath()) {
        armHomeGuard();
        if (document.readyState !== 'complete') {
          window.addEventListener('load', function () {
            if (isHomePath()) armHomeGuard();
          });
        }
      }
    } catch (e) { /* 忽略处理失败 */ }
    /* 用户点击站点自身的 X 关闭图片时也放行收尾层的点击：否则紧接着点击下一张会被
       正在淡出的 .pswp 拦截（收尾约 400ms）。只在打开完成状态下执行，
       开启动画期间的点击不处理。 */
    document.addEventListener('click', function (e) {
      var p = pswpCachedEl();
      var t = e.target;
      if (p && t && t.closest && t.closest('.pswp__button--close') &&
          p.classList.contains('pswp--animated-in')) {
        galleryPassThrough(p);
      }
    }, true);
    /* 收尾期放行的那一层只接受一次点击；之后再来的触摸（连点/双击的第二下）
       在信息流上直接忽略，既不会打开另一张，也不会落到正在打开的浮层上把它关闭。 */
    document.addEventListener('touchstart', function (e) {
      var p = pswpCachedEl();
      var t = e.target;
      if (!p || p.style.pointerEvents !== 'none' || !t || !t.closest || t.closest('.pswp')) return;
      if (!p.classList.contains('pswp--open') || p.classList.contains('pswp--animated-in')) {
        galleryPassThroughEnd(p);
        return;
      }
      if (galleryPass.used) {
        galleryPass.block = Date.now() + 800;
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
    document.addEventListener('touchend', function (e) {
      var p = pswpCachedEl();
      var t = e.target;
      if (!p || p.style.pointerEvents !== 'none' || !t || !t.closest || t.closest('.pswp')) return;
      galleryPass.used = true;
    }, true);
    document.addEventListener('click', function (e) {
      var p = pswpCachedEl();
      var t = e.target;
      if (!p || p.style.pointerEvents !== 'none' || !t || !t.closest || t.closest('.pswp')) return;
      if (galleryPass.block && Date.now() < galleryPass.block) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      galleryPass.used = true;
    }, true);
    /* 用户开始操作后停止自动恢复。
       仅在列表页清除冻结锚点，正文页保留；占位层等文档高度足够后再移除。 */
    document.addEventListener('touchstart', function () {
      if (anchorActive || isListRoute(location.pathname)) { anchorRun++; anchorActive = false; anchorFrozen = null; }
      tabHoldStop();
      padCheck();
    }, {passive: true, capture: true});
    /* 切换栏吸顶时点页签:见上面"吸顶的切换栏上点页签"那一段(① capture ② 冒泡 ③ rAF)。 */
    document.addEventListener('click', function (e) {
      var t = e.target;
      var li = t && t.closest && t.closest('.m-top-nav ul.nav-item li');
      if (!li || !pinnedBar()) return;             // 栏没吸顶:站点"回页顶、换内容"本来就是对的
      var y = barPinY();
      if (y === null) return;
      /* 列表要整列替换：旧锚点失效，返回复位不参与 */
      anchorRun++; anchorActive = false; anchorFrozen = null; listAnchor = null;
      padForce(y);                                  // ① 赶在站点清空列表之前把文档垫高
      docPad.need = y + window.innerHeight;
      tabHoldPend = y;
      requestAnimationFrame(function () { tabHoldStart(tabHoldPend); });   // 备用处理：冒泡路径被拦截时也能触发
    }, true);
    window.addEventListener('click', function () {
      tabHoldStart(tabHoldPend);                    // ② 同一个点击任务里拨回吸顶位
    });
    new MutationObserver(function (records) {
      var nowMs = Date.now(), routeNow = routeChanged();
      /* 快速路径：宽屏下信息流容器一出现（或被整体替换）就立即单独监听 */
      if (WIDE.matches && (!masonEl || !masonEl.isConnected)) {
        try { watchFeed(); } catch (e) { /* 忽略处理失败 */ }
      }
      var panelHint = false, pswpHint = false, structural = routeNow || !records || records.length > 40;
      if (location.pathname.indexOf('/compose') === 0) panelHint = true;
      for (var i = 0; i < records.length && i < 400; i++) {
        var rt = records[i].target;
        if (rt && rt.nodeType === 1 && rt.classList && rt.classList.contains('emotionGroups')) panelHint = true;
        var added = records[i].addedNodes;
        if (!added || !added.length) continue;
        if (added.length > 8) structural = true;
        for (var j = 0; j < added.length; j++) {
          var n = added[j];
          if (!n || n.nodeType !== 1) continue;
          var cn = n.className ? String(n.className) : '';
          if (n.tagName === 'DIV' || n.tagName === 'MAIN' || n.tagName === 'SECTION' || n.tagName === 'UL') {
            if (/card|wb-item|pannelwrap|main-wrap|m-top|lite-page|m-reles|m-fcb|m-wz|lite-setup|module-topbar|h5-4box|profile-header/.test(cn)) {
              structural = true;
            }
          }
          if (cn.indexOf('emotion') >= 0) panelHint = true;
          if (cn.indexOf('pswp') >= 0) { pswpHint = true; structural = true; }
        }
      }
      if (pswpHint) { pswpOpen.__missAt = 0; pswpOpen.__el = null; }
      if (routeNow || nowMs - (window.__bwRouteClsAt || 0) > 1200) {
        window.__bwRouteClsAt = nowMs;
        syncRouteClasses();
      }
      try { syncPanelGesture(panelHint || lastPanelRect !== ''); } catch (e) { /* 忽略处理失败 */ }
      if (routeNow) {
        if (timer) { clearTimeout(timer); timer = null; }
        try { build(); refresh(); restoreListAnchor(); } catch (e) { /* 忽略处理失败 */ }
        if (isHomePath()) armHomeGuard(); else homeGuardCancel();
      } else if (structural) {
        schedule();
      }
    }).observe(document.documentElement, {
      childList: true, subtree: true
    });
  } catch (e) { /* 忽略处理失败 */ }
})();

/* ===== 表情面板卡死守卫 =====
   触摸结束或取消后检查面板位置；页面停在非法偏移时，按 0.3 页宽阈值完成翻页或回弹。
   正常拖动中不处理，下一次单指触摸先结算未结束的旧手势。 */
(function () {
  if (window.__bwEmoGuard) return;
  window.__bwEmoGuard = true;
  var timer = null;
  function emoVM() {
    var ta = document.querySelector('#app .emotionGroups .touchArea');
    var v = ta && ta.__vue__;
    for (var i = 0; v && i < 4; i++) {
      if (typeof v.init === 'function' && v.emotionPages) return v;
      v = v.$parent;
    }
    return null;
  }
  function check() {
    /* 提前结算（起手分支）时必须同时撤销待触发的检查：只清除 timer 变量会留下一个未取消的回调，
       它落在新手势中途，把正在跟随的 deltaX 当作“冻结”收尾 —— 用户看到这一次拉到一半自行弹回 */
    if (timer) { clearTimeout(timer); timer = null; }
    var v;
    try { v = emoVM(); } catch (e) { return; }
    if (!v || !v.emotionPages || !v.emotionPages.length) return;
    if (v.dragging) v.dragging = false;   /* 指已离而 dragging 悬着:收尾丢了 */
    var w = v.pageWidth || 0;
    var stuck = v.emotionPages.some(function (p) {
      return p.cur && Math.abs(p.deltaX) > 1 && Math.abs(Math.abs(p.deltaX) - w) > 1;
    });
    if (!stuck) return;
    /* 拖过 0.3 页宽的手势补完成，不足则回弹 —— 与 patchRelease 的判定同档。
       快速向右滑动时手指常移出窗口或被系统中断，touchend 没有产生 panend，页面停在
       60%~80% 处；此时补上 goNext/goPrev，表现就是“这一次成功了”。 */
    var cur = v.emotionPages[v.pageIndex];
    var d = cur ? cur.deltaX : 0;
    try {
      if (w && Math.abs(d) > w * 0.3) {
        if (d < 0) v.goNext(); else v.goPrev();
      } else if (cur) {
        /* 回弹使用站点 onPanEnd 回弹分支的写法：邻页保留 cur 一起滑回屏幕外。
           站点自身的 init() 会把半露在面板中的邻页瞬间 display:none —— 在“拖到
           一半被中断”的情况下，表现为半张表情图当场消失，比滑走更突兀。 */
        cur.deltaX = 0;
        var nb = v.emotionPages[d < 0 ? v.nextIndex : v.prevIndex];
        if (nb && w) { nb.cur = true; nb.deltaX = d < 0 ? w : -w; }
      }
      /* 两种收尾都会同时清理更早遗留的非法页（多次中断可能残留多个） */
      v.emotionPages.forEach(function (p) {
        if (p.cur && Math.abs(p.deltaX) > 1 && Math.abs(Math.abs(p.deltaX) - w) > 1) {
          p.cur = false;
          p.deltaX = 0;
        }
      });
    } catch (e) { /* 忽略处理失败 */ }
  }
  function schedule(ms) {
    if (timer) return;
    timer = setTimeout(check, ms);
  }
  function abort(e) {
    /* 有未决检查时先结算上一次手势。
       没有未决检查但 dragging 仍为真时，仅在单指触摸下处理。 */
    if (timer) { check(); return; }
    /* 多指触摸表示手势仍在进行，不处理。
       捕获阶段读取的是站点更新前的状态。 */
    if (e && e.touches && e.touches.length > 1) return;
    var v;
    try { v = emoVM(); } catch (err) { return; }
    if (v && v.dragging) check();
  }
  /* cancel 事件后尽快检查；end 和 pointerup 延迟等待站点完成本次翻页。 */
  [['touchend', 250], ['pointerup', 250], ['touchcancel', 16], ['pointercancel', 16]]
    .forEach(function (ev) {
      document.addEventListener(ev[0], function (e) {
        /* 多指拖动:还有手指按着就不排检查,等最后一根抬起 */
        if (e && e.touches && e.touches.length > 0) return;
        schedule(ev[1]);
      }, true);
    });
  document.addEventListener('touchstart', abort, true);
  /* pointerdown 中没有 touches 可用于分辨第几根手指，只执行“有未决检查就结算”这一档，
     避免第二指的 pointerdown 把其它手指正在拖动的手势判为遗留 */
  document.addEventListener('pointerdown', function () {
    if (timer) check();
  }, true);
})();
