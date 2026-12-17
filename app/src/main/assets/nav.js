/**
 * pulse 悬浮导航栏注入脚本。
 * 手机:底部悬浮胶囊(首页/搜索/消息/我的);平板(≥768px):同组按钮变左侧悬浮栏。
 * 点击动作优先复用微博页内既有元素(隐藏的搜索/消息/我的按钮),
 * 页内没有该入口时按站点路由直达目标页,不再退回首页。
 */
(function () {
  if (!document.documentElement) return;

  /* 一份文档中只允许存在一套控制实例。注入侧 onPageStarted 与 onPageFinished 各调用一次
     (实测同一份文档最多进入 5 次),而排布状态、观察器和悬浮件都保存在闭包中：
     第二套实例会用另一份状态改写同一批卡片,两边交替把同一张卡写到不同的
     grid-column / grid-row 上。实测单页出现 1.2 万次对写，文档高度来回变化 398px，
     渲染主线程占用 100%，CDP 120 秒无响应，用户看到的是微博卡片自行换位、页面卡住无法点击、
     全屏图片停留在页面上方无法关闭。
     守卫挂在 window 上：换文档（整页加载或刷新）时 window 重新创建，会自然重新注入。 */
  if (window.__bwNavReady) return;
  window.__bwNavReady = true;

  // 与原生 LOGIN_URL 保持一致:这个入口自带回跳 m.weibo.cn 的参数
  var LOGIN_PAGE = 'https://passport.weibo.cn/signin/login';
  var host = location.hostname;
  // 登录/SSO 页不注入
  if (host.indexOf('passport') !== -1) return;
  // 第三方授权页(微信登录等):微博导航在这里没有意义,只给一条必定回得到的返回路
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

  // /api/config 结果:{login, uid, user_token};本地 Cookie 可能已失效但仍在,以服务端为准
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

  /* 刷新提示的连续动画：首页图标缩小消失 → 环形进度条转满 → 环淡出 → 图标放大回来。
     环需要与图标完全重合，所以给图标套一个 22x22 的相对定位容器（这两个节点都
     由本脚本创建，不修改站点 DOM）。 */
  var RING = '<svg class="bw-ring" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
    '<circle class="trk" cx="12" cy="12" r="8.5"></circle>' +
    '<circle class="arc" cx="12" cy="12" r="8.5"></circle></svg>';

  /* 消息项的未读角标壳:内容与站点那颗 .m-bubble 同步(见 syncMsgBadge) */
  var BADGE = '<em class="bw-badge" aria-hidden="true"></em>';

  function build() {
    if (document.getElementById('bw-nav')) return;
    var nav = document.createElement('div');
    nav.id = 'bw-nav';
    var html = '';
    for (var i = 0; i < ITEMS.length; i++) {
      var ic = ITEMS[i].icon;
      /* 首页要套壳给刷新环定位,消息要套壳给角标定位 —— 都是"22x22 相对定位壳"同一用途 */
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
    /* 收尾时移除类：保留类会使状态不正确，而重新播放动画依赖“先移除再添加”。
       两条动画（图标 + 环）时长相同、在同一帧结束，任意一条报告结束都可以移除。 */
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

    /* 刷新球：站点在信息流上显示的 .refresh-btn 被 theme.js 隐藏（用于避免手机右下角
       与发博球重叠），这里还原为一个可见的圆球，放在发博球正上方、
       与它同尺寸（样式全部使用 --bw-fab-* 变量，见 theme.js 的 #bw-fres）。
       行为全部转发给站点控件，不另写一套：实测点击它会回到顶部并按站点自身的窗口化规则
       重建首页流（padTop/padBottom 归零、卡片补回），自行调用 scrollTo(0) 反而会使
       窗口化列表的窗口位置与视口不一致（见 dev-notes“回顶与下拉刷新”）。
       只在平板出现（theme.js 中手机档的 base 为 display:none）。 */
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

  /* 热搜结果页底部那条“和 N 人一起讨论”是站点的通栏 fixed 条，占据屏幕底部一条区域。
     这里改由右下角的悬浮球承担该入口：球本身在这页不接收 pointer-events，
     theme.js 把那条栏缩成球大小的透明点击层，放在球的下方 —— 用户点击仍
     落在站点自己的节点上，跳转目标和上下文无需本脚本复制。
     （尝试过隐藏该栏并让球调用 .click()：该控件不响应程序化 click，只响应真实手势。）
     判据使用头像域名：讨论部分的图是本人头像（tvax*.sinaimg.cn），
     “问智搜”部分是 simg.s.weibo.com 的运营图（已被 theme.js 隐藏）。
     只在 /search 与 /s/ 生效，超话页的同一条栏保持原样。 */
  function searchDiscuss() {
    if (!/(^\/search)|(^\/s\/)/.test(location.pathname)) return null;
    var btns = document.querySelectorAll('.m-bar-panel .m-diy-btn');
    for (var i = 0; i < btns.length; i++) {
      /* 只看结构，不看可见性 —— 这条栏正是被本脚本用 display:none 隐藏的，
         按可见性判断会自相矛盾（球接管后判断不到 → 类被移除 → 栏重新显示）。
         点击不需要元素可见：站点自己的 .lite-iconf-releas 也是 0x0 的隐藏节点 */
      if (btns[i].querySelector('img[src*="sinaimg.cn"]')) return btns[i];
    }
    return null;
  }

  var OFF_PAGE_URL = {
    search: 'https://m.weibo.cn/search?containerid=231583',
    msg: 'https://m.weibo.cn/message'
  };

  /* 撰写页的图标:站点用的是自家 iconfont(wb440),笔画与全站悬浮件那套线性 SVG
     (24 格 / 1.8 描边 / 圆头,与发博球的铅笔同源)不是一套。这里只往站点已有的按钮里
     **追加**一个 svg 并打 data-bw-ico(字形由 theme.js 用 ::before{content:none} 关掉),
     不移动节点、不修改结构、不修改点击处理，Vue 之后重渲染也不会与本脚本的修改冲突。
     注意:站点会在同一颗控件上换 class —— 表情面板展开时 `lite-iconf-emote`→`lite-iconf-edit`,
     可见性循环时 `iconf_compose_earth`→`heart`→`lock`。所以这些状态都要各配一枚图形,
     且要按"当前命中的 class"重画(见 paintComposeIcons 里的 key 判定),否则会停在旧图标。 */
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

  /* 只画撰写页(.m-main)那一排。原来按类名全文档扫,私信会话页底部的
     <i class="lite-iconf-pic/_emote"> 也被扫到 —— 那两颗的站点字形是画在 i 自己的
     ::before 上,而 theme.js 关字形的规则只罩 h4[data-bw-ico]::before,于是我们的 svg
     与站点的字形同时出现（用户反馈“表情与图片图标重复”）。会话页那两个图标仍由站点绘制。 */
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

  /* 站点换按钮语义时只改 class(表情⇄键盘、地球⇄心⇄锁),不改节点 ——
     主观察器只看 childList，这类变化不会触发 refresh，图标就会保持旧图标
     （实测切到“好友圈”仍显示地球）。所以给撰写页单独绑定一个只观察 class 属性的观察器。
     只监听 attributeFilter:class,我们自己写的 data-bw-ico 不会反过来触发它。 */
  var icoObs = null;
  function watchComposeIcons() {
    var host = document.querySelector('.m-main');
    if (!host || (icoObs && icoObs.__el === host)) return;
    try {
      if (icoObs) icoObs.disconnect();
      icoObs = new MutationObserver(function () {
        try { paintComposeIcons(); paintComposeCaret(); } catch (e) { /* ignore */ }
      });
      icoObs.observe(host, {attributes: true, subtree: true, attributeFilter: ['class']});
      icoObs.__el = host;
    } catch (e) { icoObs = null; }
  }

  /* 站点让输入框高度自增依赖一个克隆 textarea（absolute + z-index:-9999 + visibility:hidden），
     它读取克隆的 scrollHeight 再写回可见输入框的 height。问题在于克隆是绝对定位的，
     宽度占满整行（实测 391），而不是可见输入框的 311 —— 同样一段文字在克隆中换行更少，
     返回的数值偏小，输入框比内容矮一截（实测内容 206、框 177），最后一行文字被遮住。
     把克隆的宽度设为与可见输入框一致，测出的高度才准确。 */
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

  /* 撰写页点击缩略图查看大图：站点这条路径被 `if (this.isPCPlatform)` 阻止（该计算属性读取
     navigator.platform 与 ontouchstart），而它要发送的 mvGallery 位于一条独立的事件总线上 ——
     不在组件树中，实测从 self/parent/root 逐个 $emit 都没有接收者。所以只把该组件实例上的
     isPCPlatform 改为 true，站点自己的 @click 即可执行，不另建看图层。
     副作用只有 addPhoto 中那句 `isPCPlatform || URL.revokeObjectURL(src)`：blob 不会被提前
     回收，放大时仍有可用来源（实测 slide 使用的是上传后的 CDN 直链）。 */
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
    } catch (e) { /* ignore */ }
  }

  /* 站点在开启动画结束前会**忽略**这次点击（实测：点图后 150ms 内按返回，关闭键
     位于 367,0、44x44、visible 且 pointer-events:auto，点击后没有反应）。原生代码
     已经消费了这次返回操作，不会再有第二次 —— 所以点击后继续重试一段时间。
     这张表是**相邻两次尝试之间的间隔**（累计 0/120/320/600/1000/1600/2400ms），每一轮只在
     浮层仍打开时安排下一轮，关闭后停止。
     收尾**不能**写 `p.style.display='none'`：站点收起时只移除 `pswp--open` 类并清空内联
     style，`display:block` 完全依赖这个类 —— 本脚本写入的内联 none 站点永远不会清除，
     于是下次开图时站点仍认为浮层打开，第一次点击无效（用户反馈“需要点两次”），
     再次打开时又会成为 `display:block` 加接近 0 的 opacity 的不可见全屏层，整页无法点击，
     只能按返回（用户反馈“图片消失 + 界面卡住”）。强制收起改为调用站点自身的关闭流程。 */
  var CLOSE_RETRY = [0, 120, 200, 280, 400, 600, 800];

  /* 关闭操作的编号：`.pswp` 的 `pswp--open` 每出现一次就是新的一次打开。
     一次关闭流程最长持续 900（等待动画）+ 2400（重试）+ 600（复查）ms，而用户可能在
     此期间关闭 A 又打开 B；如果只按“浮层仍打开”判断是否继续，给 A 收尾的步骤会作用到 B 上。
     实测：打开 A → 立即返回 → 100~500ms 内打开 B，300ms 档位 10/10 次 B 刚全屏就被上一次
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

  /* 收起动画期间站点仍让 .pswp 铺满屏幕：实测从按下关闭到 display:none 约 400ms，
     这段时间 .pswp/.pswp__img 的 pointer-events 都是 auto，点击下一张图会被整层拦截
     —— 用户看到的是关掉图片后马上点击没有反应。收起开始时就把这一层的 pointer-events 关闭，
     让点击落到信息流上；重新打开或完全关闭后恢复。
     只修改 pointer-events，不修改 display/opacity，不影响站点自己的收起动画。 */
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

  /* 单条视频使用站点自己的播放浮层（.mwb-layer），不是看图器：它收起时会挂上 Vue 的
     fade-leave 过渡（实测该类一旦挂上，整层还有约 180ms 处于点击最上层、
     pointer-events 仍为 auto）。2026-11 实测：按返回后 50ms 点击同一条视频，
     这次点击被浮层拦截，没有反应 —— 与看图器收起时是同一类问题。
     根据站点的过渡类关闭点击：只修改 pointer-events，不修改 display/opacity，
     收起动画照常执行；打开（fade-enter*）或过渡类移除后立即恢复。 */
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

  /* 当前这张图在地址上的身份(站点看图时写 #&gid=…&pid=…);还没写就是空串 */
  function galleryKey() {
    var s = location.hash + ' ' + location.search;
    var g = /gid=(\d+)/.exec(s), d = /pid=(\d+)/.exec(s);
    if (!g && !d) return '';
    return (g ? g[1] : '') + '/' + (d ? d[1] : '');
  }

  /* 当前正在展示的那张图(src)。地址上的 gid/pid 在"关一张又开另一张"时可能一字不差
     —— 实测站点每次都写 #&gid=1&pid=1 —— 只比它认不出换了一张;这张图的 src 会变。 */
  function gallerySlideKey(p) {
    var im = p && p.querySelector('.pswp__img:not(.pswp__img--placeholder)');
    return im ? String(im.getAttribute('src') || im.src || '') : '';
  }

  function noteGalleryOpen(p) {
    p = p || document.querySelector('.pswp');
    var now = !!(p && p.classList.contains('pswp--open'));
    var anim = !!(p && p.classList.contains('pswp--animated-in'));
    var key = now ? galleryKey() : '';
    /* 三种情况都算新一次打开：关闭→打开；一直打开但换了图（pid 变化）；打开动画又完成一次
       （`pswp--animated-in` 重新出现）。
       最后一条用于处理“关 A 的动画还没结束、B 已经在同一个 .pswp 上打开”的情况：实测这条路径上
       `pswp--open` 一直没有移除、地址也可能完全相同 —— 2026-11 实测平板 100ms 档位 2/10 次
       B 被上一次关闭流程命中，原因就是类与地址都无法区分是否换了一次打开，只有动画完成标记
       会先被站点移除、再在 B 打开完成时重新加上。 */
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
    /* 同一组图片在“曾经打开完成过”之后 animated-in 再次出现才算重新打开。
       同一组图片打开动画刚完成不算新一次打开 —— 用户可能正是在动画中按的返回，那样会把
       刚安排的关闭流程作废，图片反而关不掉（实测回退到 midopen-close 状态）。 */
    if (!now) galleryEverSettled = false;
    else if (anim) galleryEverSettled = true;
    return now;
  }

  /* 这份意图还算不算数:代没换、节点还是那颗、还是同一张图 */
  function galleryIntentAlive(it) {
    if (it.gen !== galleryGen) return false;
    if (document.querySelector('.pswp') !== it.p) return false;
    /* 发起时地址上还没写 pid 的(开图中途按的返回)不比身份,交给后续逻辑处理 */
    if (it.key && galleryKey() !== it.key) return false;
    /* 同一个 gid/pid 下换了图(开了另一张,或用户自己翻页):不是该关的那一个 */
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
    /* 站点认为浮层打开（有 pswp--open），却被内联 display:none 隐藏 —— 这个组合只有
       本脚本早先的强制收起会写出来，站点自己从不写。先清除异常的内联值，让 CSS 接管，再走正常
       关闭；不清除的话这次返回无法处理，下一次点击开图还会被当成“已经打开”而拦截。 */
    if (p.classList.contains('pswp--open') && p.style.display === 'none') healPswp(it);
    var step = function (i) {
      if (!galleryIntentAlive(it) || !pswpOpen()) return;
      /* 见过打开完成状态之后 `pswp--animated-in` 消失，只有两种可能：站点已经处理这次点击、
         正在收起；或者已经换成新的一张正在打开。两种情况都不应再补一次关闭 —— 实测上一版就是
         这一步在 100~500ms 的“关 A 开 B”中作用到了 B 上。 */
      if (it.anim && !steady()) return;
      if (i >= CLOSE_RETRY.length) { dismissGallery(it); return; }
      var b = p.querySelector('.pswp__button--close') ||
        document.querySelector('.pswp__button--close');
      if (b) { galleryPassThrough(p); b.click(); }
      closeTimeout(function () { step(i + 1); }, CLOSE_RETRY[i]);
    };
    /* 打开动画未完成前先不点击（点击也不会生效，还可能干扰站点状态）：
       等待站点挂上 `pswp--animated-in`，最多等 900ms —— 等不到也照常点击，
       慢设备或异常状态下不能一直无法关闭。 */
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

  /* 所有重试都无效时的保底：Escape 是 PhotoSwipe 自身处理的关闭键（实测能连同 hash
     一起清理干净），但只在动画结束后才安全 —— 动画中发送会出现“先关又被重开”的竞态，
     所以放在最后，此时动画最晚也已等待 900ms + 2.4s。发送前再核对一次状态：
     编号/节点/pid 任何一个不匹配都放弃，避免关闭后来打开的那张。 */
  function dismissGallery(it) {
    if (!galleryIntentAlive(it) || !pswpOpen()) return;
    /* 站点正在执行打开/收起动画时不发送：动画中发送 Escape 会“先关又被重开”，也可能作用到下一张上 */
    if (!it.p.classList.contains('pswp--animated-in')) return;
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true
      }));
    } catch (e) { /* 老 WebView 不支持 KeyboardEvent 构造:交给 history */ }
    closeTimeout(function () {
      if (!galleryIntentAlive(it)) return;
      if (pswpOpen()) { galleryPassThroughEnd(it.p); healPswp(it); }
      else if (it.p.style.display === 'none') healPswp(it);
    }, 600);
  }

  /* 修正早先强制收起留下的异常内联值：内联 `display:none`（站点认为打开、本脚本隐藏了）或
     `opacity` 接近 0（不可见全屏层）站点自己永远不会写、也永远不会清，检测到就清除，
     让 CSS 类重新接管；清除后若浮层仍打开，趁站点仍认为打开时补一次正常关闭。 */
  function healPswp(it) {
    var p = it.p, dirty = false;
    if (p.style.display === 'none') { p.style.display = ''; dirty = true; }
    var op = parseFloat(p.style.opacity);
    if (!isNaN(op) && op < 0.02) { p.style.opacity = ''; dirty = true; }
    if (!dirty) return;
    closeTimeout(function () {
      if (!galleryIntentAlive(it) || !pswpOpen()) return;
      /* 修正时补的这次点击同样只在打开完成状态才执行：站点已在执行打开/收起动画时不要干预 */
      if (it.anim && !p.classList.contains('pswp--animated-in')) return;
      var b = p.querySelector('.pswp__button--close') ||
        document.querySelector('.pswp__button--close');
      if (b) b.click();
    }, 60);
  }
  /* 看图浮层不产生历史记录,原生返回回调开着它时要先关浮层,否则会直接跳出这一页 */
  window.__bwCloseGallery = closeGallery;

  /* .pswp 那颗节点是常驻的(收起只是 display:none),所以盯它自己:
     class/style 一变就同步一次状态,不等 refresh 的 250ms 防抖。 */
  var pswpObs = null, pswpEl = null, galleryWasOpen = null, obsLayer = null;

  /* 关图之后正文回到顶部（用户反馈）。在打开和关闭两个时点记录状态：开图时记住阅读位置、
     所在页面，关图时若文档确实回到了顶部而开图前不在顶部，就恢复原位置。
     ① 只在“确实回到顶部”时处理 —— 站点自己滚到别处（例如定位到被点击的评论）时不干预；
     ② 路由变化时不恢复：那是真的离开了这一页，恢复会把位置定位到一条已经不存在的深处；
     ③ 站点关图后还会重排几百毫秒，一次写入会被它覆盖，所以分几个时刻补写，
        每次先检查当前是否仍在顶部 —— 已经恢复位置就停止。判据使用“仍在顶部”这一
        状态，而不是“本脚本是否写过”：自己写入又自己读取的属性，用是否写过作守卫不可靠。 */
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
    /* 先认世代:`.pswp` 的开放态一变就把上一代的关闭链整体作废(见 noteGalleryOpen)。
       观察器、滚动的 refresh、250ms 调度都会进入这里，即使没有观察器回调也能执行。 */
    noteGalleryOpen();
    var open = pswpOpen();
    /* 只在真的换态时过一趟 JS→Java 桥:原来每次调用都无条件报一遍,
       而调用方是滚动事件 + 每 250ms 的调度 + .pswp 的变异观察器。 */
    if (open !== galleryWasOpen) {
      galleryWasOpen = open;
      if (window.BwNative && window.BwNative.setGalleryOpen) {
        try { window.BwNative.setGalleryOpen(open); } catch (e) { /* ignore */ }
      }
      if (open) {
        /* 记录开图前的阅读位置，供关图时对照（见 restoreAfterGallery） */
        gallerySavedY = window.pageYOffset || 0;
        gallerySavedPath = location.pathname;
        galleryClosedByPop = false;
      }
      /* 收起的那一刻补排:浮层开着时 layoutMasonry 直接 return(见那里的守卫),
         关闭的瞬间信息流要回到接管状态。站点自己的收起动画还要运行几百毫秒，
         期间它写的仍是单列口径的行位，所以之后再补一次，避免停留在中间状态。
         换态才补,不在每帧的 class/style 变异里补。 */
      if (!open) {
        try { masonry(); } catch (e) { /* ignore */ }
        setTimeout(function () { try { masonry(); } catch (e) { /* ignore */ } }, 420);
        restoreAfterGallery();
      }
    }
    var p = document.querySelector('.pswp');
    if (!p) {
      if (pswpObs) { try { pswpObs.disconnect(); } catch (e) { /* ignore */ } pswpObs = null; }
      pswpEl = null;
      obsLayer = null;
      return;
    }
    /* 换页时 .pswp 会被整体替换（SPA 重建），而旧节点仍在文档之外 —— 继续观察它等于
       永远看不到新浮层的开合。节点变化后重新绑定观察，同时清除视频层的引用。 */
    if (pswpObs && p !== pswpEl) {
      try { pswpObs.disconnect(); } catch (e) { /* ignore */ }
      pswpObs = null;
      obsLayer = null;
    }
    if (!pswpObs) {
      try {
        /* 这一趟除了向原生上报状态，还要按当前浮层状态重新设置悬浮件（overlayEdge）：
           浮层的开合直接写在这两个属性上，观察它们才能不依赖 refresh 的触发时机。 */
        pswpObs = new MutationObserver(function () {
          syncGalleryOverlay();
          syncVideoLayerPass();
          overlayEdge(overlayOpen());
        });
        /* 只看 .pswp 自己的 class/style —— 开关态就写在这两个属性上。
           原来带 subtree:true,而 PhotoSwipe 拖动时**每帧**都在写后代的 transform,
           实测一次拖动手势里观察器触发 60 次、每次一趟强制重排；漏掉的状态还有
           refresh()（滚动 + 250ms 调度）覆盖。 */
        pswpObs.observe(p, {attributes: true, attributeFilter: ['class', 'style']});
        pswpEl = p;
      } catch (e) { pswpObs = null; pswpEl = null; }
    }
    /* 全屏视频层同样只把开关态写在 class/style 上，一起盯；它是常驻节点，
       第一次进来才挂上(挂过就不重复 observe 同一个元素) */
    var ly = document.querySelector('.mwb-layer');
    if (pswpObs && ly && ly !== obsLayer) {
      obsLayer = ly;
      try { pswpObs.observe(ly, {attributes: true, attributeFilter: ['class', 'style']}); } catch (e) { /* ignore */ }
    }
    /* 左上角返回胶囊:站点自己的关闭键在右上,这条补的是"左上角也能退"。
       只在撰写页放 —— 信息流看图没这个要求,不去改它既有的样子。 */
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

  /* 未读角标:站点把数字写在顶栏消息入口里的 .m-bubble 上,而 theme.js 把
     `.lite-topbar .lite-iconf-msg` 整颗收掉了 —— 数字跟着一起看不见(红点同理)。
     这里不另算未读数，只把站点那个 em 的状态同步到本应用的消息项上，清除未读仍走站点流程。
     判据必须读**内联 style**:父盒被我们 display:none 之后,子节点的 computed
     display 恒为 none,拿 computed 当守卫等于永远判成"没有未读"。 */
  var badgeSrc = null, badgeObs = null;

  function syncMsgBadge() {
    var b = document.querySelector('#bw-nav .bw-badge');
    if (!b) return;
    var entry = document.querySelector('.lite-iconf-msg');
    var src = entry ? entry.querySelector('.m-bubble') : null;
    if (src !== badgeSrc) {
      badgeSrc = src;
      if (badgeObs) { try { badgeObs.disconnect(); } catch (e) { /* ignore */ } badgeObs = null; }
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
      /* 站点只在首页那条顶栏里放消息入口(实测 /messages、/mine 上都没有这颗节点),
         源不在不等于没有未读 —— 保持上一次镜像到的数字,回到首页自然再对齐。
         判成"清空"会让角标在三个 tab 上无故消失。 */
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

  /* 编辑卡按规则铺到功能区上方之后,卡里有一大块是空白,而站点只在 textarea 那一小截
     上响应点击 —— 空白处点了没反应会像坏了。补一条:点在卡里的非交互区域就把光标交给输入框。 */
  function watchComposeFocus() {
    var card = document.querySelector('.m-reles-nr');
    if (!card || card.__bwFocusBound) return;
    card.__bwFocusBound = true;
    card.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest || t.closest('a,button,input,label,textarea,.bw-avatar')) return;
      var ta = document.querySelector('.m-reles-con textarea');
      if (ta && document.activeElement !== ta) {
        try { ta.focus(); } catch (err) { /* ignore */ }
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

  /* 头像从顶栏移到编辑卡左上角：不移动站点那个 <img>（它在 Vue 管理下，移走会与它的
     重渲染冲突），而是插入一个本脚本的 img，src 每次刷新时从站点节点同步。
     外面再套一层本脚本的圆形容器 —— 尺寸/圆角/外边距都设在容器上，不设在 img 上：
     dark_fix.js 中“圆形小头像不做反相”的处理会把命中的 img 放大到 600% 再 scale 回来，
     边距若留在 img 上会被一起放大（实测头像超出圆形容器、下沿被裁切，显示不完整）；
     容器与原图同尺寸时，该处理只给容器补 overflow:hidden，不会再套第二层容器，位置保持稳定。 */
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
      /* no-store + 时间戳:这个响应用来决定要不要清 Cookie 跳登录,
         一旦命中旧缓存(比如上次未登录时留下的)就会把刚登好的会话误判成失效 */
      fetch('/api/config?_=' + Date.now(), {credentials: 'include', cache: 'no-store'})
        .then(function (r) { return r.json(); })
        .then(function (j) {
          cfg = (j && j.data) || null;
          /* 刚登录、SSO 回跳或 Cookie 正在落盘时,这个接口可能短暂返回 login:false。
             先等一小段再确认一次，仍为未登录才让原生跳登录页 —— 否则会把刚建立的
             会话当成失效，而纠正路径又会清 Cookie，用户被迫重新登录。 */
          if (cfg && !cfg.login) {
            setTimeout(function () {
              fetch('/api/config?_=' + Date.now(), {credentials: 'include', cache: 'no-store'})
                .then(function (r) { return r.json(); })
                .then(function (k) {
                  var again = (k && k.data) || null;
                  /* 复查结果就是新的权威:确认登录了要写回 cfg,否则"我的"仍按首次那份
                     未登录快照把人送去登录页 */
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
    } catch (e) { /* ignore */ if (cb) cb(null); }
  }

  var lastHomeTap = 0;
  var homeTapClicked = false;

  /* 未登录点"我的"要去登录页。不能自己 location.href 到 passport:实测带着访客 SUB
     过去会被直接 302 回 m.weibo.cn/（登录界面无法停留），必须走原生那条先清 Cookie
     再 loadUrl(LOGIN_URL) 的路(见 MainActivity#redirectToLogin)。 */
  function goLogin() {
    if (window.BwNative && window.BwNative.requestLogin) {
      window.BwNative.requestLogin();
      return;
    }
    if (window.BwNative && window.BwNative.toast) window.BwNative.toast('请先登录微博');
  }

  /* 刷新反馈：让首页图标与环形进度条依次播放动画（动画定义在 theme.js 的 .bw-refreshing 一组）。
     双击首页按钮时调用，无论当前在页面顶端还是滚动到中间，都先播放动画。
     重触发必须“移除类 → 强制回流 → 添加类”：只添加类名时浏览器认为动画已经在执行，
     连续两次刷新只有第一次会播放。void offsetWidth 同步使移除类生效。 */
  function cueRefresh() {
    var it = document.querySelector('.bw-nav-item[data-k="home"]');
    if (!it) return;
    it.classList.remove('bw-refreshing');
    void it.offsetWidth;
    it.classList.add('bw-refreshing');
  }

  /* 从其它主 tab 回首页:走站点自己的 vue-router,别整页跳转。
     整页跳转会把整份文档换掉:悬浮导航随旧页面一起消失,等新页面加载完、脚本重新注入才回来
     (用户看到的就是"点回首页,底栏先没了、过一会儿又冒出来");而且站点只在 history 后退
     (back_forward)时才认 change-href 的存档,普通 location.href 过去会把首页在 localStorage
     里的进度清掉、重新拉第一页(阅读位置丢失)。
     走路由后首页组件重建,站点自己按 h5_feed_data / h5_curscroll 把列表与 scrollTop 还原,
     文档与悬浮导航全程都在。滚动还原引起的跳变由 trackScroll 的 scrollRestoreGuard 处理。
     - 上一条历史就是首页(从首页点搜索/消息等 push 过来的,见 history.pushState 那层记的
       homeInBack):直接后退一步,和系统返回同一语义,不把搜索页再压进返回栈;
     - 其余情况(搜索结果/别的页过来、深链接进来)用路由 push 一条首页;
     - 找不到路由时退回整页跳转(原行为)。 */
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
      } catch (e) { /* fall through */ }
    }
    location.href = 'https://m.weibo.cn/';
  }

  function act(k) {
    if (k === 'home') {
      var p = location.pathname;
      if (/^\/(index(\.html)?)?$/.test(p)) {
        var y = window.pageYOffset || 0;
        var btn = document.querySelector('.refresh-btn');
        /* 回顶一律走站点自己的控件(.refresh-btn 被 theme.js 收掉了但仍可程序化点击),
           不再自己 scrollTo(0)。实测对照:
             点它  —— 从 y=54575 落到 y=0、padding-top 0、padding-bottom 0、
                      20 张卡、文档高 5221,和刚进页面的样本完全一致;
             自己滚 —— 一秒内跨 7 万 px,站点的窗口化列表一次只补插一页,追不上,
                      到顶时只剩 padding-top 366px(滚得越深剩得越多,可至一整屏),
                      卡片没补回来 → 就是"回到顶部间距不对 / 一整屏背景色"。
           顺带把"要连点两下"改成点一下即回顶,和常见 App 点当前 tab 的行为一致。 */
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
        /* 回顶一律走站点自己的控件(.refresh-btn 被 theme.js 收掉了但仍可程序化点击),
           不再自己 scrollTo(0)。实测对照:
             点它  —— 从 y=54575 落到 y=0、padding-top 0、padding-bottom 0、
                      20 张卡、文档高 5221,和刚进页面的样本完全一致;
             自己滚 —— 一秒内跨 7 万 px,站点的窗口化列表一次只补插一页,追不上,
                      到顶时只剩 padding-top 366px(滚得越深剩得越多,可至一整屏),
                      卡片没补回来 → 就是"回到顶部间距不对 / 一整屏背景色"。
           顺带把"要连点两下"改成点一下即回顶,和常见 App 点当前 tab 的行为一致。 */
        if (y > 4 && btn) {
          homeTapClicked = true;
          btn.click();
          return;
        }
        homeTapClicked = false;
        window.scrollTo({top: 0, behavior: 'smooth'});
        /* 保底：没有 .refresh-btn 时才自行滚动，滚动结束后轻微移动 2 像素（分两帧执行，
           合在一帧会被合并掉），触发站点重新执行回收/补插 */
        setTimeout(function () {
          try {
            if ((window.pageYOffset || 0) > 4 || document.querySelector('.refresh-btn')) return;
            window.scrollBy(0, 2);
            setTimeout(function () { try { window.scrollBy(0, -2); } catch (e) { /* ignore */ } }, 60);
          } catch (e) { /* ignore */ }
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
    /* 已知未登录时不再代理站点那个入口（实测未登录时它没有渲染，代理到别处也没有作用） */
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

  // 上滑(内容向上走)时顶栏、底部导航、发博球一起收起;反向下滑立刻放出。
  // 用锁存而不是纯阈值:否则滚过 200px 后导航就再也点不到,只能回顶部。
  var SCROLL_HIDE_AT = 200;
  var lastY = -1;
  var scrollHide = false;
  /* 换页后站点(以及我们自己的列表锚点复位)会把 scrollTop 直接设回离开时的位置 / 逐帧
     scrollBy 对齐,这不是用户上滑。若照方向算,回首页那一跳 0→离开位置会被当成"上滑超过
     200px",导航栏到首页后直接收起消失(点搜索再点回首页必现)。所以每次换页后先把方向判定
     挂起,等用户真的碰了屏幕 / 鼠标 / 滚轮 / 按键再恢复;挂起期间仍更新 lastY,手势第一帧
     就从还原后的位置起算,不会把还原距离算进手势。 */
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
  } catch (e) { /* ignore */ }

  /* 正文页(/status|/detail|/comments|/attitudes)的评论条有另一个阈值:
     2026-09-26 按需求"下滑到差不多返回按钮遮挡头像时就隐藏返回按钮与评论框,
     上滑显示逻辑不变";2026-10-24 手机档的返回钮改为页面内文档定位、随页面滚走
     (见 theme.js 的 max-width:767px 段),不再压头像,这条阈值只剩评论条
     在用。按同一需求"评论框逻辑不变",数值原样保留。

     40 的来历（固定版返回球）：球固定在 top:14 + --bw-topbar-pad（手机 16px）= y 14..54；
     作者头像(正文卡里第一枚 .m-img-box img)刚进页面时文档 y≈79、高 32
     —— 也就是 scrollY≈25 时球的下沿(54)就切到头像的上沿(79)。
     球继续下移就会遮挡头像,所以取"球压到头像一半"那一点:
       avatarTop(79) + 半高(16) - ballBottom(54) ≈ 41 → 取 40。
     球改成随页滚走后,它在 scrollY=54 离屏,与 40 仍在同一档,评论条收放的
     时机观感不变。站点各帖版的头部高度不完全一致(有的带来源/关注按钮),
     所以不写死 40,改成**按当前这帖的头像实测**;量不到头像时退回 40。 */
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
    // 头像未被滚走时:滚到"旧返回球覆盖头像中部"才算遮住(实测 79 + 32/2 - 54 = 41)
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

  /** 站点把视频层挂在 .mwb-layer 上(fixed、满屏、z 99999);信息流里的内联视频卡不算 */
  function videoLayerOpen() {
    var el = document.querySelector('.video-player.mwb-layer, .mwb-layer');
    if (!el) return false;
    /* 和 pswpOpen/sheetOpen 一样先看可见性再量尺寸：这一层收起时站点通常把尺寸变为 0x0，
       但并非每条路径都会这样（实测它的内联 display:none 要等自身收起动画结束才写入）。
       只判断尺寸的话，一个“不可见但仍占满屏”的容器会让悬浮件一直隐藏。 */
    if (el.style.display === 'none') return false;
    var cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    var r = el.getBoundingClientRect();
    return r.width >= window.innerWidth * .6 && r.height >= window.innerHeight * .6;
  }

  /* 全屏看图(photoswipe):.pswp 平时就在 DOM 里(display:none),
     打开时实测 display:block、1280x744 满屏、z-index 999999999。
     我们悬浮件的 z-index 是 2147483590,比它高 —— 不判它,导航栏和发博球
     就直接压在整屏图片上(实测 nav=flex / fab=flex) */
  function pswpOpen() {
    var el = document.querySelector('.pswp');
    if (!el) return false;
    /* 站点收起时写的是内联 display:none —— 先读内联值就能判掉,省一次强制重排。
       这条不是微优化:syncGalleryOverlay 挂在 refresh() 上,每个滚动事件都要进来
       一趟(实测单页 3114 次),每次都 getComputedStyle + getBoundingClientRect。 */
    if (el.style.display === 'none') return false;
    var cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    var r = el.getBoundingClientRect();
    return r.width >= window.innerWidth * .6 && r.height >= window.innerHeight * .6;
  }

  /* 卡片“...”菜单：站点自己的底部动作面板（.m-wpbtn-lbox + .m-wpop-box 遮罩，z 10000/10001）。
     本应用的悬浮导航是 2147483600，不判断它的话悬浮导航会显示在遮罩之上，层次不一致 */
  function sheetOpen() {
    var el = document.querySelector('.m-wpbtn-lbox');
    if (!el) return false;
    var cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  /* 最近一次 overlayOpen() 读到的"黑底那两层"状态。留这个数而不是让 syncMediaBars
     自己再判一遍:两个分量各要一次 querySelector + 可能两次 getComputedStyle,
     而 refresh 挂在每个滚动事件上(profiler 里 pswpOpen 一项就占 2.4%),不能量两遍。 */
  var mediaLayerWasOpen = false;

  function overlayOpen() {
    /* 黑底满屏的两个浮层单独记录一次，供 syncMediaBars 使用（见那里的注释） */
    var media = videoLayerOpen() || pswpOpen();
    mediaLayerWasOpen = media;
    /* 卡片"..."菜单那层是白底面板,只算“有元素遮挡悬浮件”,不算黑底 */
    return media || sheetOpen();
  }

  /* 系统栏那两条带是原生画的(网页被 content_holder 的 padding 顶在状态栏下面)。
     黑底那两层开着时不换,黑屏上面就压着一条页面底色 —— 实测深色 17 压 0、浅色 241 压 0。 */
  var mediaBarsSent = null;
  function syncMediaBars() {
    if (mediaLayerWasOpen === mediaBarsSent) return;
    if (!window.BwNative || !BwNative.setMediaBars) return;
    try {
      BwNative.setMediaBars(mediaLayerWasOpen);
      mediaBarsSent = mediaLayerWasOpen;
    } catch (e) { /* ignore */ }
  }

  /* 悬浮导航与发博按钮的显隐：只看"是不是主 tab"+"有没有浮层压在上面"。
     从 refresh() 中拆出来单独成函数，是因为浮层切换不能等待 refresh —— 见 overlayEdge。 */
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

  /* 浮层状态切换时要立即重新设置悬浮件，不能等下一次 refresh：
     refresh 只由滚动、路由变化和 childList 变异驱动，而站点收起看图器修改的是
     .pswp 自己的 class/style —— 属性变化不会触发该观察器。实测平板首页关掉大图：
     判定在 494ms 就变为“未打开”，导航栏到 746ms 才恢复，中间这 252ms 全靠
     信息流顺带重排产生的 childList 触发了一次更新。如果这次触发没有发生（收起时页面恰好没有
     增删节点），导航栏和发博球就会一直隐藏 —— 用户看到的是关掉图片后左侧
     导航和右下角发博球消失。 */
  var ovWasOpen = null;
  var ovFacts = { hasReleas: false, hasRefresh: false };

  function overlayEdge(ov) {
    /* 黑底那两层的换态不等合计 ov 的边沿:看图器关掉的同时卡片菜单可能正开着,
       ov 一直是 true,而系统栏该换回页面底色。放在这里是因为 refresh 与
       .pswp/.mwb-layer 的观察器两条路都过这里。 */
    syncMediaBars();
    if (ov === ovWasOpen) return;
    ovWasOpen = ov;
    syncOverlayChrome(ov);
    /* 返回球/操作条/设置入口的显隐也跟随浮层：它们不在 syncOverlayChrome 的
       范围内（那里只处理导航栏、发博球、刷新球），如果只靠 refresh 更新，浮层切换
       若没有伴随 DOM 增删，这些控件会停留在上一状态（实测关图后返回球仍显示在信息流上）。
       显隐判据在 syncFloatChrome 内部重新计算，这里只传入当前的 deep/hidden。 */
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

  /* 站点的"打开APP查看更多精彩内容"引导:WOUI 的 .woo-modal(z9999 满屏)
     带一层 .woo-modal__mask(z999),超话页进去就是它覆盖整屏,不点"取消"什么都动不了。
     按类名统一隐藏会误隐藏其它确认框，所以按文案识别：
     命中"打开APP/查看更多精彩内容/APP内打开"这类话的大块浮层才收 ——
     真确认框的文案不会带这些字。文案超过 120 字的也不动(那是页面本体)。 */
  var NAG_RE = /(打开|前往|进入|使用)\s*(微博)?\s*(APP|App|app)|查看更多精彩内容|(APP|App)\s*内(打开|查看)|下载\s*(微博)?\s*(APP|App|app)|微博内打开/;
  var NAG_TEXT = { '微博内打开': 1, '打开app': 1, '打开微博app': 1, '在app内打开': 1,
    '前往app': 1, '下载app': 1, 'app内打开': 1, '打开微博': 1, '查看更多精彩内容': 1 };

  /* 限流:这一趟要遍历全文档(实测滚动中的首页 820 个 div + 上千个 a/span/button),
     逐个 getComputedStyle 并取 rect —— CPU profiler 实测占滚动期主线程 **9.4%**,
     是排布之外的第一热点。而它要收的是"打开 APP"引导弹层,那是换页/换路由才出现的
     东西,与滚动无关;refresh 又挂在每个滚动事件上,等于一直在做无用功。
     250ms 一次足够（弹层多显示 0.25s 不易察觉）。 */
  var nagAt = 0;
  function killAppNags() {
    if (!document.body) return;
    var now = Date.now();
    if (now - nagAt < 250) return;
    nagAt = now;
    var all = document.body.getElementsByTagName('div');
    for (var i = 0; i < all.length; i++) {
      var e = all[i];
      /* 判据顺序按开销从低到高：原来第一句就是 getComputedStyle，而它正是这条
         循环的全部成本（整页 800+ 个 div 每个都计算一次）。文案与长度两条都不读取样式，
         先过滤掉绝大多数 div，再对少数候选计算样式/获取 rect。 */
      if (e.style.display === 'none') continue;
      var raw = e.textContent || '';
      if (!raw || raw.length > 600) continue;
      var t = raw.replace(/\s+/g, ' ');
      if (t.length > 120 || !NAG_RE.test(t)) continue;
      var cs = window.getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
      var z = parseInt(cs.zIndex, 10) || 0;
      if (z < 500) continue;
      var r = e.getBoundingClientRect();
      if (r.width < window.innerWidth * .5 || r.height < window.innerHeight * .25) continue;
      e.style.setProperty('display', 'none', 'important');
      /* 遮罩通常是它的兄弟节点；同时把同层带 mask/overlay/layer 字样的满屏兄弟节点一起隐藏 */
      var p = e.parentElement;
      if (!p) continue;
      for (var j = 0; j < p.children.length; j++) {
        var s = p.children[j];
        if (s === e) continue;
        var scs = window.getComputedStyle(s);
        if (scs.position !== 'fixed') continue;
        if (!/mask|overlay|layer|bg-mask/.test((s.className || '').toString())) continue;
        s.style.setProperty('display', 'none', 'important');
      }
    }
    /* 满屏弹窗里常还包含一个“微博内打开”胶囊：它本身只有一句话，和同一行中真正有用的动作
       （超话的“我也发一帖”）是兄弟节点。判据必须是“整块文案恰好等于一句引导文案” ——
       用长度上限会误隐藏：那条栏的合并文案“微博内打开我也发一帖”只有 11 字，
       按 ≤12 字 + 正则匹配会隐藏整条，连“我也发一帖”一起丢弃（实测遇到过）。 */
    var nodes = document.querySelectorAll('div, a, span, button');
    for (var k = 0; k < nodes.length; k++) {
      var e2 = nodes[k];
      /* 同上:文案判据放到样式之前。先按原文长度排掉大块容器(整页级节点动辄上千字),
         再做去空白与小写;NAG_TEXT 是整串精确匹配,取值用 `=== 1`,避免命中原型链上的键名。 */
      var raw2 = e2.textContent || '';
      if (raw2.length > 120) continue;
      var t2 = raw2.replace(/\s+/g, '').trim().toLowerCase();
      if (NAG_TEXT[t2] !== 1) continue;
      if (e2.style.display === 'none') continue;
      var cs2 = window.getComputedStyle(e2);
      if (cs2.display === 'none') continue;
      var r2 = e2.getBoundingClientRect();
      if (r2.width < 30 || r2.height < 16) continue;
      var up = e2, fixed = false;
      for (var d = 0; up && up !== document.body && d < 8; up = up.parentElement, d++) {
        if (window.getComputedStyle(up).position === 'fixed') { fixed = true; break; }
      }
      if (!fixed) continue;
      e2.style.setProperty('display', 'none', 'important');
    }
    /* 弹窗可能锁定了 body 的滚动，隐藏后要解除 */
    if (document.body.style.overflow === 'hidden' && !overlayOpen()) {
      document.body.style.overflow = '';
    }
  }

  /* ===== 内页悬浮件:返回球 / 设置胶囊(手机+平板) + 竖置操作栏(仅平板) ===== */
  /* 站点的内页顶栏与正文页底栏都是 position:fixed,theme.js 把它们收掉;
     这里造代理控件去点站点自己的按钮(返回/设置/发表评论/转发/赞),
     不复制任何行为,所以评论面板、点赞态都还是站点原逻辑 */
  var WIDE = window.matchMedia ? window.matchMedia('(min-width: 768px)') : {matches: false};
  /* .module-topbar 是老架构页面(设置及其子页,根节点是 div#box、没有 #app)的顶栏返回,
     a.back-header 是更老的服务端页(屏蔽设置/悄悄关注/编辑资料)那条"返回"文字链 ——
     两者本身就是 javascript:history.go(-1),代理点击即可,不另造返回逻辑。
     .m-reles-top .m-font-arrow-left 是撰写页(/compose,热搜那条讨论栏点进去的页)顶栏里
     站点自己的返回箭头:它不归我们收,列进来只为"站点已经给了返回就别再浮一颗球"这条判据。
     .ntop-nav .nt-left 是搜索条左端那颗返回箭头(热搜条目页/关键词页都有,平板上它落在
     条带里 x=100,我们的球在 x=14,两颗并排就是两个返回键)。
     注意 querySelector 可能命中 0x0 的那个（站点为每个 tab 面板各保留一条），
     所以要选择第一个“看得见”的。 */
  var BACK_SEL = '.lite-page-top .nav-left, .prf-topbar .nav-left, ' +
    '.module-topbar .iconf_navbar_back, a.back-header, .m-reles-top .m-font-arrow-left, ' +
    '.ntop-nav .nt-left, ' +
    /* 服务端直出卡片页(/p/…)顶栏里站点自己的返回:.m-top-bar .m-font-arrow-left
       —— 不列进来的话我们的球会浮上去叠在站点那颗箭头上(实测两棵都画在 12..48 一带) */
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

  /* 只有这四个主 tab 页保留悬浮导航与发博按钮,其余(二级页、子页)一律不显示。
     - 热搜条目页路由也是 /search,但带 q(落地页 containerid=231583 不带),据此区分;
       站点把参数整体编码过,所以 `q%3D` 也要认(实测 `%26q%3D%E4…`)。
     - /message 是主 tab,/message/chat 是会话页(底部输入框会被胶囊覆盖,实测重叠 388x39)。
     - /my、/profile 是"我的"页,导航栏在这儿有实际落点,保留。
     - /u/<uid> 是他人主页，页底本来就有站点自己的操作栏（关注/私信），导航栏会覆盖它，
       所以不列入。旧正则中的 `u\/` 后面还要求“必须再来一个 / 或结束”，实际上从未匹配过 /u/<uid>；
       这里按实际意图写清，行为不变。 */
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
  /* 主消息页(/message)留着底部导航,但也需要一颗返回球:它既可能从博主主页的
     "私信"按钮进来,也可能从底部导航进来 —— 两种来源都该能退回上一页。
     站点自己那条 .lite-page-top 被我们收掉了,球代理它的 .nav-left($router.back)。
     另外 /message/atme、/message/cmts、/message/notes 这些子页**不是**主 tab，
     isMainPath 只认 /message 本身，它们按二级页显示返回球并隐藏底部导航。 */
  var SET_SEL = '.prf-topbar .nav-right';
  var ACTS = [
    {k: 'cmt', label: '评论', icon: ICONS.cmt, sel: '.lite-page-editor .box-left'},
    {k: 'rt', label: '转发', icon: ICONS.rt, sel: '.lite-page-editor .lite-iconf-report'},
    {k: 'like', label: '赞', icon: ICONS.like, sel: '.lite-page-editor .lite-iconf-like'}
  ];

  /* 站点的编辑条/表情面板在 body 上挂 touchstart 做"点到框外就收起"。这里补一次这种
     触摸：target 直接给 body —— 它只会被 body 及其祖先上的监听收到，不会命中任何站内控件，
     所以不会误触其它元素。 */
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
        /* 评论框一展开，站点就把折叠那一排整体移除（换成 .composer-mini-wrap），
           转发/赞的目标节点临时不在 DOM 里 —— 直接返回就是"按了没反应"。
           收起这一步站点自己听的是 body 上的 touchstart(组件里 emit update:show),
           而我们的操作条挂在 documentElement 上:真触摸从这儿向上找不到 body 就抛了,
           收不掉。所以这里补一次"点到框外",等站点把折叠排挂回来再点它。
           实测：补的这次 touchstart 之后，下一个微任务里 .box-left 已经存在。 */
        var ta = document.querySelector('.lite-page-editor textarea');
        if (!ta) return;
        if (def.k === 'cmt') {
          /* 已经展开了,再点评论就是把光标交回输入框(不该收起重开,那会清掉正在写的字) */
          try { ta.focus(); } catch (err) { /* ignore */ }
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

  /* ===== 首页分组选择框:锚位 + 点击别处自动收起 ===== */
  /* 开合仍是站点自己的逻辑(点 ul.nav_item li.cur span 切换),这里只补两件事:
     1) 把弹层的纵向位置写进 --bw-drop-top（顶栏高度随平台、玻璃态、上滑收起而变，CSS 中无法固定写死）；
     2) 点到弹层以外时,再点一次触发器把它收起——不另造一套开关状态,所以不会出现"我们以为开着" */
  var DROP_SEL = '.lite-nav-sublist';
  var TRIG_SEL = 'ul.nav_item li.cur span';

  function dropAnchor() {
    var tb = document.querySelector('.lite-topbar.main-top');
    var bottom = tb ? tb.getBoundingClientRect().bottom : 0;
    if (!(bottom > 0)) return -1;          /* 顶栏已滚走/收起:返回 -1 表示不该再显示 */
    document.documentElement.style.setProperty('--bw-drop-top', Math.round(bottom + 6) + 'px');
    return bottom;
  }

  /* 站点用 v-if 挂载/移除这个节点，收起要等一次 Vue 渲染（一个微任务）才见到节点消失。
     滚动时 refresh 是逐事件触发的，不增加这个检查就会在一次惯性滚动里点击两次触发器 = 关了又开 */
  var dropClosing = false;
  function closeDrop() {
    if (dropClosing) return;
    var t = document.querySelector(TRIG_SEL);
    if (!t) return;
    dropClosing = true;
    t.click();
    setTimeout(function () { dropClosing = false; }, 400);
  }

  /* 弹层是 position:fixed 的内部滚动列表,展开时文档停在 y=0 —— 原生会以为「已在顶部」,
     用户在弹层里往上翻回列表头的手势被下拉刷新拦截（见 MainActivity.setGroupDrop） */
  var dropTold = null;
  function tellDrop(open) {
    if (dropTold === open) return;
    try {
      if (window.BwNative && window.BwNative.setGroupDrop) {
        window.BwNative.setGroupDrop(open);
      }
      dropTold = open;
    } catch (e) { /* ignore */ }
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

  /* 一个 document 里只绑一次:nav.js 会被多次 evaluateJavascript 注入,
     重复绑定会让同一次"点击外部"连点两次触发器 = 关了又开 */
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
  } catch (e) { /* ignore */ }

  /* 评论框展开时站点会在编辑条里插入 textarea。这个开合必须同步跟:
     若等 refresh 的 250ms 节流,收起瞬间会先以"站点原始底栏"的样子露出来再消失(闪一下) */
  var edObs = null, edTarget = null;
  function syncEditorClass() {
    var open = !!(edTarget && edTarget.querySelector('textarea'));
    document.documentElement.classList.toggle('bw-editor-open', open);
    syncPanelGesture();
  }
  /* 表情面板的视口矩形报给原生:setPanelGesture 把这块从系统返回手势里排除。
     面板左缘距屏幕边只有 ~6dp，起手偏左的右滑会被手势导航的返回区拦截 ——
     轻则 touchcancel 使翻页停止，重则整页被返回（2026-10-07 实测）。
     JS 侧按矩形字符串去重，原生侧再做一层等值判断；正文页走 edObs 的批次，
     撰写页没有 .lite-page-editor，由主观察器和 resize 负责上报。 */
  /* 初值必须是 null 而不是 '':去重键对"没有面板"也是空串,新文档里首次求值时
     空串 == 空串就被判成"没变化"、清除通知发不出去,原生还留着上一页的排除矩形。
     null 保证每份文档至少上报一次(没有面板就报 0,0,0,0 清掉)。 */
  var lastPanelRect = null;
  /* 翻页的两处收尾修补(2026-10-07 用户报"左拉顺、右拉总会卡一下")
     1) 判定:站点 onPanEnd 用「均速>5px每事件 / >0.5页宽 / >150px」,第一条在 60Hz
        触点采样下几乎打不到,此前只把右拉放宽到 0.3 页宽 —— 于是同一把力度右拉翻页、
        左拉被弹回,两向本来就不是一个手感。
        这里两向同档:行程过 0.3 页宽,或松手速度过 0.25px/ms 的快速滑动（且移动超过 24px）。
     2) 时长：站点收尾固定为 200ms ease。放宽阈值后会包含“慢拉一点就松手”的翻页，
        这时还剩 0.7 页宽要在 200ms 内走完 —— 逐帧实测末速 4px/帧、松手后 48.6px/帧，
        内容移动比手指快十倍以上，看起来是停顿一下再冲过去（同一段左拉因末速本就更快，
        衔接速度比为 1.3 倍，看起来是连续的）。时长按「剩余距离 / max(松手速度,0.9px每ms)」计算，
        限制在 200~460ms —— 即限制收尾阶段的平均速度：窄面板约 290ms，
        宽面板约 460ms，快速滑动仍为 200ms，与原行为一致。
        代价:站点在收尾动画里用 transiting 挡住"点表情"(怕点中正在动的格子),
        这一档从固定 200ms 变长到最长 460ms(窄面板那一把实测 288ms:松手后 200ms
        内点不进,300ms 起正常)。 */
  function patchRelease(vm) {
    if (vm.__bwRel || typeof vm.onPanEnd !== 'function') return;
    vm.__bwRel = true;
    var relDur = 0, until = 0;
    /* 只在“这一次翻页”的时间窗口内修改时长；翻页完成后自动失效，避免下次点击分类 tab
       的归位动画也被设为 460ms */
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
        try { if (d < 0) { vm.goNext(); } else { vm.goPrev(); } } catch (e) { /* ignore */ }
      }
      if (w > 0 && vm.pageIndex !== i0) {
        var ms = Math.round((w - dist) / Math.max(v, 0.9));
        setRel(ms < 200 ? 200 : (ms > 460 ? 460 : ms));
      }
    };
    /* 站点在 render 中按 calcTransitionDuration 写入每页的 transition-duration，
       只能在这里处理，才能与 transform 在同一次 DOM 更新中生效 —— 补丁之后再改
       transition-duration 会打断正在执行的 transition。 */
    var origDur = vm.calcTransitionDuration;
    vm.calcTransitionDuration = function (p) {
      var s = origDur.call(vm, p);
      return (s === '200ms' && relDur && performance.now() < until) ? relDur + 'ms' : s;
    };
  }
  function syncPanelGesture() {
    try {
      if (!(window.BwNative && BwNative.setPanelGesture)) return;
      var g = document.querySelector('#app .emotionGroups');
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
    } catch (e) { /* ignore */ }
  }
  try {
    window.addEventListener('resize', syncPanelGesture, true);
  } catch (e) { /* ignore */ }
  function watchEditor() {
    var ed = document.querySelector('.lite-page-editor');
    if (ed === edTarget) return;
    edTarget = ed;
    if (edObs) {
      try { edObs.disconnect(); } catch (e) { /* ignore */ }
      edObs = null;
    }
    if (!ed) { syncEditorClass(); return; }
    try {
      edObs = new MutationObserver(syncEditorClass);
      edObs.observe(ed, {childList: true, subtree: true, characterData: true, attributes: true});
    } catch (e) { /* ignore */ }
    syncEditorClass();
  }

  /* ===== 文档占位层：挂在 <html> 末尾的一段空白，保证指定滚动位置在“列表清空的空档期”仍然有效 =====
     站点换分组、从正文返回时都会清除整列再重建（实测换分组 127ms 内文档高 7011→854），
     这几百毫秒里 scrollY 大于文档可滚动高度，浏览器会把它限制回去 —— 限制后再恢复就会产生一次跳动。
     占位层让文档“暂时够高”，位置全程有效；等真实内容增长到足够高度，padCheck 将它移除。
     挂在 documentElement 上（与悬浮件相同），不受 #app 相关版式规则影响。 */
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
  /* 保证占位层至少为 h0：不看当前文档高度，只要求占位层不低于 h0（之后 padTo 会按真实缺口收缩到精确高度） */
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
  /* 真实内容增长到足够高度后移除占位层（refresh 每次都检查：换分组/返回之后内容分批加载）。
     两段逐帧观察进行中不移除：重建期间文档高度会来回变化，这一帧够高、下一帧又变矮，中间移除会限制滚动位置。 */
  function padCheck() {
    if (docPad && !tabHoldRaf && !anchorActive && naturalDocH() >= docPad.need) padClear();
  }

  /* ===== 在吸顶的切换栏上点击页签：避免跳回页面顶部 =====
     站点 PageChannels.clickChannelTab 的最后一句是 `document.scrollingElement.scrollTop = 0`，
     同一轮中 Vue 还会清空整列等待新结果（实测点击后 127ms 内：scrollY 984→0、卡 15→0、
     文档高 7011→854，540ms 后新列表才挂载）。栏已经吸顶时，表现为
     “切换分组后页面回到最顶部、搜索与返回栏重新出现”（2026-12-05 用户反馈）。
     不拦截站点的处理器（curChannel / 路由跳转都要照常执行），只在它前后维持位置。时序上有三处问题：
       ① 站点清空列表后文档只剩一屏高，scrollY 立即被限制回去 —— 所以占位层必须在
          capture 阶段（站点处理器**之前**）就先加高，保证位置全程有效；
       ② 下一帧的 scroll 事件排在 rAF 之前，站点那时判断一次吸顶（`fixed = 占位壳.top <= 0`）：
          scrollY 若还是 0，栏会被设为“未吸顶”再吸回，出现闪烁 —— 所以恢复吸顶位置要放在
          **同一个点击任务**的冒泡阶段，不等待下一帧；
       ③ 之后的几百毫秒逐帧观察（头部的话题卡可能随分组更换，吸顶位置以当前测量为准），
          新列表挂载并稳定十几帧后停止；占位层交给 padCheck 处理。观察期间每帧替站点判断一次吸顶
          （syncBarFixed），不让它等待自己那条 100ms 节流的 scroll 监听。
     栏未吸顶时不处理：那时“回到页顶、更换内容”本来就是正确的。
     用户一触碰屏幕就停止恢复（在 touchstart 监听中标记失效）。 */
  function pinnedBar() {
    /* 此刻确实固定在视口顶部的那条切换栏（按位置判断，不读取 .fixed 类：平板档站点仍会添加该类，
       但被 theme.js 改回文档流 / 左侧竖栏，不算吸顶）。 */
    var frag = document.querySelector('.m-top-nav');
    frag = frag && (frag.closest('.module-page-fragment') || frag);
    if (!frag) return null;
    if (window.getComputedStyle(frag).position !== 'fixed') return null;
    return frag.getBoundingClientRect().top <= 1 ? frag : null;
  }

  function barPinY() {
    /* 吸顶期间站点给占位壳 .m-top-nav-wrapper 留着高度,它在文档里的顶边就是这个数;
       栏在流里时壳高为 0,量不到(null)—— 那时也用不上。
       向上取整:站点判吸顶是 `壳.top <= 0`,壳的文档顶常带小数(热搜榜页封面高是宽的 49.87%,
       实测 269.226),取整拨到 269 时壳 top = +0.226,栏就成了"贴着顶却不算吸顶"。 */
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
    /* 同一个点击任务里先恢复位置（见上面 ②）。这里不按真实缺口重算占位层：站点的清空发生在
       微任务里，此刻列表可能还没更新，重算会立即撤掉 capture 阶段加上的占位层 —— 交给 rAF 那一帧处理。 */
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
      /* 站点自己有返回控件时代理它;像"意见反馈"(/p/…)那种整页没有任何返回入口的子页,
         也放行悬浮球 —— 球里没有可代理的目标时点击走 history.back(),语义与站点那条返回链一致。
         首页/搜索这两页由悬浮导航负责出口,不额外浮球;消息页例外:它保留底部导航,
         但同时给一颗返回球(主消息页与所有 /message/* 子页都要能退回上一页)。
         「我的」页(旧版 /profile 模板)也算例外:它的 .prf-topbar 被 theme.js 整条收掉
         （返回/设置改由悬浮件承担），但主 tab 判据又把球一起挡掉了 —— 两边都认为对方会提供返回入口，
         实测结果就是整页没有任何返回入口。顶栏确实不存在时，就必须显示返回球。 */
      var back = firstVisible(BACK_SEL);
      /* 站点自己的箭头还在屏幕上（撰写页顶栏那个不由本脚本隐藏），就不要再显示返回球
         （实测球 14..56 正好覆盖站点箭头 10,15 16x16）；被 CSS 隐藏的顶栏 rect 是 0x0，
         那种页面正是需要返回球的情况。
         主标签页只看 inner，不再用 back 作为保底：SPA 从正文页返回首页时，旧页那个
         .lite-page-top .nav-left 在同一帧里还没被移除（0x0），旧判据会把球以 fixed
         留在首页顶上一段(实测 253ms,直到首页 DOM 换完才消失)。 */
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
    /* 读内容的页面（个人主页与博主主页 / 服务端直出的卡片页）：左上返回球与评论条
       沿用上滑收起的锁定状态（下滑立即显示）。私信会话页不在名单中：该页面唯一的
       出口就是这颗球，而且它本来也不滚动。评论框展开时不能收起：用户正在输入，
       收起会直接隐藏输入框。
       正文页(deep)的返回钮在手机档不在这把锁里(2026-10-24 按需求"成为页面
       一部分,随页面上滑而上滑,评论框逻辑不变"):theme.js 把它改成文档绝对定位,
       随内容一起滚走,所以这里不再给它打 .bw-scroll-hide。平板仍保持固定返回球
       (它本来就不遮挡内容,需求的结论是不用改)。评论条仍按 deepHideAt 原阈值
       收放(2026-09-26 那条对评论条继续有效)。 */
    var fbEl = document.getElementById('bw-fback');
    var setEl = document.getElementById('bw-fset');
    if (fbEl) fbEl.classList.toggle('bw-scroll-hide', chrome && !deep);
    if (setEl) setEl.classList.toggle('bw-scroll-hide', chrome);
    if (editor) editor.classList.toggle('bw-scroll-hide', chrome);
    /* 卡片页（博主主页一族）底部站点自己的操作栏（已关注/私信/热门）使用同一套收起状态
       —— 它是这一页唯一的底部控件，阅读时与上面三个控件一起隐藏，反向滚动立即显示。
       只给这一族:搜索页那条讨论栏也是 .m-tab-bar.m-bar-panel,不在本次需求里。
       平板档不打(那条要么整条不出现、要么居中在条带里,位移语义不一样)。 */
    var tbar = floatRefs.tbar;
    if (tbar && !tbar.isConnected) tbar = floatRefs.tbar = null;
    if (tbar) tbar.classList.toggle('bw-scroll-hide', chrome && !wide && hcls.contains('bw-cardpage'));
    /* 搜索/热搜条目页的搜索壳不再由这里收放(2026-12-05):theme.js 把它改回常规流、随内容滑走,
       分类条滚到屏顶由站点自己的 .fixed 吸顶。原来那套 searchHeadAtTop + html.bw-bar-collapse
       (淡出壳、再把条从 68 升到 0)连同 theme.js 里的样式一起撤了。 */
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

  /* 搜索页分组条：12 项共 676px 放在 391px 内容列中，末尾部分会被圆角裁掉一半。
     站点自己的 .scroll-box.nav_item 是 overflow-x:scroll（实测真实手势能从 0 滑到 202，
     点选时也会把选中项滚入视野 —— 0→173），所以**可以滑动**，但**没有提示**。
     这里只补两件事,不去平行造站已有的机制:
     ① 按当前滑动位置给两端打 bw-tab-more-left / -right 标记,
        theme.js 用 mask 把"还有内容"的那一端淡出(纯 alpha 合成,不参与加深的颜色映射);
     ② 选中项因**非点击**的原因变化时(切页签后返回、深链落在靠后的分类)滚进视野。
        只在选中项文字真的变了的那一次动手 —— 用户手动横滑浏览时绝不干预。 */
  var tabStripSel = null;
  function syncTabStrip(bar) {
    var box = bar.querySelector('.scroll-box.nav_item') || bar;
    var max = box.scrollWidth - box.clientWidth;
    var x = box.scrollLeft;
    bar.classList.toggle('bw-tab-more-left', x > 2);
    bar.classList.toggle('bw-tab-more-right', x < max - 2);
    if (!box.__bwTabScroll) {
      box.__bwTabScroll = true;
      try { box.addEventListener('scroll', function () { syncTabStrip(bar); }, { passive: true }); } catch (e) { /* ignore */ }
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

  /* 一条微博超过 9 张图：只显示前 8 张，第 9 格换成一块同样大小的 "+x" 角标
     （x = 被隐藏的张数）。点击角标跳到第 9 张 —— 角标本身不接收点击
     （pointer-events:none），按下落到第 9 格那张图上，走站点自己的看图流程
     (实测点第 5 格 → #&gid=1&pid=5、计数器 "5 / 12"),不模拟点击也不拼路由。
     正好 9 张(以及更少的)一律不动。 */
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

  /* 裁剪降低了卡片高度，但站点的高度记录是**在本函数执行之前**测量的：它在
     $nextTick 中按 offsetHeight 测量一次并写进 item.hei，那时本脚本还没有裁剪。
     记录没有随之更新，站点回收这张卡时按裁剪前的高度增加 padding-top，实际只腾出裁剪后
     的高度，多出的部分会把整屏内容向下推一次 —— 惯性滚动中用手指截停时，
     这次位移最明显（实测单列误差 363px，正好是一张超过 9 图的卡片被裁掉的高度）。
     所以裁剪生效后以及此后每一趟，都把实测高度同步回 .hei，让记录与渲染高度一致。
     使用实测高度覆盖，而不是记录“裁掉了多少”：站点会重记（实测新一页返回时按
     offsetHeight 重记一遍，又写回裁剪前的高度），差值口径在重记之后会偏差；
     实测高度每次都准确，同时也能修正被重记的位置。 */
  function syncClampHei(cardEl) {
    var list = cardItemsOf(cardEl);
    if (!list) return;
    var h = Math.round(cardEl.getBoundingClientRect().height);
    if (h < 2) return;
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (!(it.hei > 1)) continue;
      /* 宽屏那套记录按行高单位记（.hei 已被 syncHeiUnits 减半），而且 layoutPinned
         每一趟都会按实测重写，这里不修改 */
      if (it.__bwHalf) continue;
      if (Math.abs(it.hei - h) >= 2) it.hei = h;
    }
  }

  /* 卡片对应的站点记录对象（可能不止一个：list_cur 中的一份、list_all 中同 id
     的那份；站点回收时读取的是 list_all 中的记录，两处都要写入）。卡片自身那一层是
     loadmore 组件，记录挂在它的 $parent 上；v-for 顺序与 DOM 子节点一致，按序号
     对齐取同一条 —— 主体排布（layoutPinned）也采用同样的方式。子节点数与 list_cur
     不相等时不处理：宁可漏改，也不能把记录写到错误的卡片上。 */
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

  /* ---- 路由返回时列表整体重建：先按原高度固定图片区域，避免内容上下跳动 ----
     实测（搜索页 → 点一条正文 → 返回）：返回后 87/87 个 <img> 都是新节点，当帧 53/93 张
     尚未加载完成；未加载完成的那张把容器从 115.4 收缩到 17，一页中几张这样的卡片先后恢复高度，
     scrollY 一直停在 420 不动、内容却上下移动（实测文档高 6508→7091→6710→6941 来回变化）。
     站点自己的九宫格有 .m-imghold-* 占位，收缩的只是 OG 单图这类高度由图片决定的容器。
     办法：按 src 记住加载完成后的显示高度，新节点解码完成之前先固定为这个高度，
     load 返回后立即清除（清除的那一帧高度与固定值相同，不会产生可见移动）。
     记录按 src + 显示宽度匹配，避免同一张图在别处作为小缩略图时使用错误的高度。 */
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
  /* 只观察新增节点（不看属性），一次改动只遍历新增的那些，不在观察器里做全文档查询 ——
     实测高频时一秒 380 轮会占满主线程。
     观察对象固定为 `document`：注入发生在 onPageStarted，那时 body 还不存在，
     `document.body` 是 null → observe(null) 抛出异常被 catch 捕获，整套高度固定功能静默失效
     （实测第一版就是这样，pins 恒为 0）。document 节点一定存在，subtree 覆盖到 #app。 */
  try {
    new MutationObserver(function (ms) {
      for (var i = 0; i < ms.length; i++) {
        var a = ms[i].addedNodes;
        if (a && a.length) holdAdded(a);
      }
    }).observe(document, {childList: true, subtree: true});
  } catch (e) { /* ignore */ }
  /* 注入之前就已经加载完的图不会再发 load,补一趟总的(只补没账的,读一次布局) */
  setTimeout(function () {
    var im = document.getElementsByTagName('img');
    for (var i = 0; i < im.length; i++) if (imgKey(im[i])) holdImg(im[i]);
  }, 1600);

  /* CSS Grid 不支持 masonry（Chrome 145 实测），将行轨切成 2px 细格、按卡片高度写入
     span 可以实现瀑布流效果，且完全不修改 DOM 结构（站点的无限追加、事件代理都不受影响）。

     站点虚拟列表（main.js 的 feed 组件）按**单列**记录：
       - 每卡高度 .hei 在首次渲染后测量一次（offsetHeight）存入数据；
       - 滚动增量 a（300ms 节流）按 .hei 1:1 消耗：回收顶部 Σhei≤a 的卡、
         padding_top += Σhei，底部补入等量新卡。
     双列网格中同样的卡片纵向只占约一半空间，1:1 消耗与 2:1 压缩比例不一致：
       - 每次回收，padding_top 的增量约为列内实际空出高度的两倍，
         内容被向下推“另一列的回收量”，这就是“新加载微博时页面向下移动”；
       - 视口每滚 1px 视觉上跨过 2px 单列内容，窗口却只前进 1px，
         视口移动快于窗口，只能通过“内容被推回”抵消，滚动进度只消耗一半。
     历史上两种替代方案均被实测否决（详见 README）：
       - 滚动补偿 scrollBy：fling 被打断、高度计算出现正反馈，整体为负收益；
       - padding-top 静态减半：视口快于窗口，滚动到底后不再加载。
     正确做法是把高度记录改为双列口径，两个操作都在 MutationObserver 回调
     （paint 之前的微任务）中同步完成：
       1) .hei 减半（__bwHalf 标记，幂等）：滚动 1px 消耗 2px 单列高度，
          与双列视觉消耗率一致，窗口与视口同步推进，padding_top 增量
          与列内空出高度对齐，平均位移为 0；
       2) 行位固定：每卡写显式 grid-column + 绝对 grid-row，保留的卡片在
          回收/补卡/回插时位置不变（新卡放在最短列末尾、回插卡叠放在列顶之上，
          高度变化只顺移同列下方），列间差异造成的位移也为 0。
     padding_top 同时接管为常量（站点的写入值只在重置时跟随一次），
     内容的文档坐标从此只由行号决定。站点从不回读 DOM 的 padding 也不回读
     .hei（只通过 style 绑定写入），两处修改都不会反馈进它的滚动逻辑；
     padding-bottom 不移动内容，保持站点原值。 */
  var MASON_UNIT = 2;      // 与 theme.js 的 grid-auto-rows 保持一致
  var masonTimer = null;
  // 凡是"直接子节点是信息流卡"的容器都走瀑布:首页 .pannelwrap 与我的页列表同一套
  var MASON_SEL = '#app div:has(> .wb-item-wrap)';

  /* 把元素现有的 inline 列/行读回为排布记录（记录查不到时的保底来源）。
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
      /* pinnedWraps 是**强引用数组**（feedStates 是 WeakMap，无法管理这里）：
         原先清理只发生在 clearMasonry 中，而那是“非宽屏”才执行的分支，
         平板始终是宽屏，因此每次容器更换（路由/整页重建）都会有一个已脱离文档的
         信息流子树永久保留在数组里。新状态建立时清理已断开的节点，数组长度
         随“当前存活的容器数”变化。 */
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

  /* 窗口顶相对视口顶的头部余量。站点的规则是 **窗口上下各留一半**
     （init 中 `first_scroll = .5*cont.offsetHeight - n/2`），因此平衡点
     `last_scrolltop ≈ scrollY - first_scroll` 天然把视口放在窗口正中。
     本脚本曾将其归零，等同于把视口顶推到窗口上沿，上方不留余量：
       - 站点补插是事件驱动，每 300ms 执行一次，一次快速滑动能冲过 1500~2500px，
         两次执行之间不补插，视口超出窗口上沿就会出现空白
         （实测上滑途中右列连续多帧整屏 744px 无卡，而手机单列同一判据最差 18px）；
       - 双列下两列顶还相差一张卡的高度（实测最高卡 1302px），余量小于它必然出现空白。
     因此这里按站点原有规则自行计算（站点那次是在渲染前测量，得到的是单列整高，
     双列下大到无法滚到，导致冷启动永远不触发窗口化，这正是当初归零的原因）：
     使用当前窗口的记录总高 Σhei 取一半，并用“内容内还能滚多远”作为上限。 */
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

  /* 双列下把站点的批量上限 count 提高到这个值。
     同样的 20 条微博，单列排出来是 12600px 滚动空间、双列只占一半（实测 Σhei 4700），
     因此窗口对视口的覆盖减半：手机实测 first_scroll=4166，一次快速 fling
     每拍冲 1800~2400px 也能覆盖（逐帧判据实测两向最大空白 89/18px）；
     平板按 Σhei/2 只有 2348，同一手势会出现空白（实测 534 / 744px）。
     需要量 = 2 × (每拍冲刺 + 一列顶的高度差) + 视口 ≈ 2×(2000+700)+744 ≈ 6100px，
     列内空间约 26~34 条。count 是站点 get_scroll_items 中唯一的批量口径，
     且首屏回插分支就是 `list_all.slice(0, count)`，提高它即可让窗口按双列口径变大。
     34 是实测值：继续提高到 38 反而更差（批量随 |a|≈fs 一起变大，窗口尾部一次性
     跳过的条目超过一页已加载量，向下滚动时底部出现空白，实测 34：下 335/上 2px，
     38：下 744/上 349px）。 */
  var WIN_ITEMS = 34;

  /* 已加载条目领先窗口尾部多少条时提前翻页（约 12×230 ≈ 2700px 列内空间，
     再加窗口自身的底部余量，足够覆盖一次网络往返）。 */
  var LOAD_AHEAD = 12;


  /** 门槛换算到记录口径：.hei 减半后，站点的 get_item_H 仍回读 DOM offsetHeight
      （整卡列内高 = 2 个 hei 单位），于是“是否补充”按整卡判断、“补多少”按半卡计算，
      补充速度只有消耗的一半，缺口持续扩大。包装为 ÷2，与 .hei 同口径。
      站点只在两个滚动门槛中调用它（main.b53719c4.js 实测 2 处），不驱动渲染。 */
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

  /* ===== 接管滚动时的定时推进：修复“快速上划/下划时卡片消失，约半秒后才恢复” =====
     逆向 main.b53719c4.js：站点把 window.onscroll 绑定到 scrolling()，它有两处固有问题：
     1) 定时推进由 is_scrolling 锁 + setTimeout(300) 控制，而 scrollTop 在**监听入口**读取，
        300ms 后才在定时推进中使用，快速滑动时前后两次执行相差 1000~2000px。换向后的第一次更是完全无效
        （保存的 s 仍是旧方向深处的位置，算出的 a≈0 不执行任何操作），第二拍（再 300ms）
        才真正补插。视口在这约 600ms 内冲出窗口，上/下部出现整段空白，停止后还要再等
        一拍才恢复 —— 与用户反馈的“卡片消失约半秒”逐帧对应（screencast 实测空白 0.4s 以上）。
     2) 向下分支要求 wb_list_top 与 wb_list_bottom 都非空才更新记录，否则整个定时推进静默跳过。
     修法：接管 vm.scrolling，记录分支逐行复刻站点逻辑（同一批函数 get_scroll_items /
     get_wb_hei / get_item_H / load_more，含 s===0、padding_top=0 的特殊分支），只改两点：
     s 改为**每次执行时**实时读取（换向后的第一次就能拿到新方向），执行间隔 300ms → 80ms。
     两次执行之间的视口移动由窗口头部余量（first_scroll≈4106px）与尾部余量（≈2900px）覆盖。
     v-for 带 key，提高执行频率只会增量挂载/移除头尾几张卡。仅在宽屏接管期内生效（与 .hei 减半
     同时启用和退出，见 syncHeiUnits/unscaleHeiUnits），退出时恢复原函数。 */
  /** 站点“窗口向前推进 delta 位移”的那段逻辑，逐行复刻其写法，提取出来供
      定时推进和周期检查共用。返回 true 表示这一次确实产生了移动。
      注意站点自身的守卫是 `wb_list_top.length>0 && wb_list_bottom.length>0` ——
      位于文档底时按当前位移询问它，得到的常常是“只进不出”（实测 {top:2,bot:0}），
      于是整块被跳过、窗口停止推进，而文档已经无法继续滚动，也不会再有下一次触发。 */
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
    /* 守卫使用**函数身份**比对，不只看标记：实测存在 scrolling 已被恢复为原函数而
       __bwPumped 标记残留的状态（多次注入实例的挂载/卸载交错），此时必须重新接管。
       __bwPumped 只在第一次接管时保存原函数，重新挂载不覆盖它，退出时才能恢复。 */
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
              /* 失败限流：网络失败时请求立即中断→catch→is_request 复位→下一拍（80ms）
                 再次发送，形成 12.5 次/秒的失败请求，快速滑动时主线程被占满（用户反馈“卡死”）。
                 同一次 load_more 3s 内不重发；慢网络下 is_request 本身限制并发。 */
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
    /* 站点若已把旧函数挂到 window.onscroll，替换为定时推进；仍为 null（尚未初始化）时不处理，
       站点自己会在 init_first_data 中把（已被替换的）vm.scrolling 挂上去 */
    if (window.onscroll) window.onscroll = vm.scrolling;
    /* 自动修复不只依附于滚动：补充内容到达上限时文档已经无法滚动，也就不会再有滚动事件。
       周期检查每份页面只有一个（见 armFeedHeal），不随接管/退出来回挂载。 */
    armFeedHeal();
  }

  /** 与滚动无关的信息流自动修复。两种情况都会导致“新内容无法加载”：
      ① 站点翻页失败会把 re_do 置为 true（模板据此显示“加载异常，稍后再试试~”），
        而重试只绑定在**用户点击该提示**和滚动上 —— 本脚本补充的内容到达上限后文档
        无法滚动，视口停在 padding 空白区（提示在视口上方），re_do 永远无法解除。
        这里直接调用站点自身的 load_more(nextPageApi)，与点击该提示是同一操作。
      ② 下拉刷新遇到断网 → 首页请求失败 → net_error 整页替换信息流。list_all
        已空时没有可保护的内容，每 5s 代为请求一次首屏，网络恢复后自动恢复；
        列表非空时绝不代为请求（pull_refresh 会清除滚动位置）。
      限流与定时推进/提前翻页共用 __bwLmAt 这道检查。 */
  function healFeed(e) {
    try {
      if (!e || !e.$refs || !e.$refs.cont) return;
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
      /* 页面静止时信息流的两个驱动会同时停止：内容补充挂在 DOM 变化上、
         提前翻页挂在 layoutPinned（同样由变化触发）中，定时推进挂在滚动事件上。
         位于文档底时三者都无法触发，页面停留在原地：
         · 实测一：y=14189 / roomLeft=0 / all=156，窗口前有 27 条已加载未渲染条目，
           不再补充内容 —— 调用一次 masonry() 即可让补充逻辑按自身上限补足、翻页按自身条件判断。
         · 实测二：y=123433 / docH=124177 / roomLeft=0 / all=524，记录中
           a = y-first_scroll-last_scrolltop = 9857 ≥ get_item_H(287)，定时推进调用
           get_scroll_items(9857,'max') 得到的是**标量**（条目不够填满这段位移），
           按站点规则该分支应请求下一页，但请求下一页这个动作也需要滚动事件
           才会再次执行。gap=524-497=27 > LOAD_AHEAD 12，因此只触发排布无法恢复
           （上一版在此处失败）。周期检查因此按定时推进的同一分支执行一次：位于底部、没有请求进行中、
           仍有下一页，就请求一页；限流仍共用 __bwLmAt。站点表示没有更多数据
           （no_data.flag）时不请求，避免接近列表末尾时持续预取。 */
      var de = document.scrollingElement || document.body;
      if (de && de.scrollHeight - (de.scrollTop + (window.innerHeight || 0)) <= 4) {
        masonry();
        if (!e.is_request && !e.is_loading && !e.is_refresh && !e.re_do &&
            e.nextPageApi && (!e.no_data || !e.no_data.flag) &&
            (!e.__bwLmAt || now - e.__bwLmAt > 2500)) {
          e.__bwLmAt = now;
          e.load_more(e.nextPageApi);
        }
      }
    } catch (err) { /* ignore */ }
  }

  function unpumpScrolling(vm) {
    if (!vm.__bwPumped) return;
    vm.scrolling = vm.__bwPumped;
    delete vm.__bwPumped;
    delete vm.__bwPumpFn;
    if (window.onscroll) window.onscroll = vm.scrolling;
  }

  /** 每份文档一个周期检查任务。站点推进窗口只挂在滚动事件上，而“位于文档底”正是
      不再有滚动事件的时刻 —— 手机单列不接管排布，原先连这道周期检查都没有：
      实测快速滑动把视口带到文档底时，记录中还有 12 条已加载未渲染条目，窗口 `fi`
      停在 32 不动，手动 load_more 把 list_all 从 60 增加到 79 也不渲染；
      手动调用一次站点自身的 scrolling() 立即 fi 32→36、文档高 23327→26375。
      因此这里在“确实到底”时补一次定时检查，仍使用站点自身的记录逻辑（见 applyMax），
      不另建窗口化实现。 */
  function feedHealTick() {
    try {
      var wrap = document.querySelector('#app .main-wrap .pannelwrap');
      if (!wrap) return;
      var de = document.scrollingElement || document.body;
      if (!de || de.scrollHeight - (de.scrollTop + (window.innerHeight || 0)) > 4) return;
      var vm = findFeedVm(wrap);
      if (!vm) return;
      healFeed(vm);
      /* 强制补一次检查只给手机单列：宽屏侧定时推进 + 周期检查本身可以正常工作（实测同一段程序化
         滚动 14 万像素中宽屏持续运行），额外推进反而增加一次整窗重排。 */
      if (WIDE.matches) return;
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
           得到的常常是只进不出（实测 {top:2,bot:0}），导致整块跳过、窗口停止推进，
           而文档已经无法滚动，不会再有下一次。按倍数放大后重试，最多 8 倍（约十张卡）。 */
        for (var m = 1; m <= 8; m++) {
          if (advanceMax(vm, d * m)) break;
        }
      }
      vm.__bwHealFi = fi;
    } catch (e) { /* ignore */ }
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
          if (it && it.hei > 1 && !it.__bwHalf) {
            it.hei = Math.max(1, Math.round(it.hei / 2));
            it.__bwHalf = 1;
          }
        }
      }
    } catch (e) { /* ignore */ }
  }

  /** 退出宽屏（转为手机单列）时把 .hei 恢复为单列口径，避免记录速度超过视口消耗 */
  function unscaleHeiUnits(vm) {
    try {
      unhookItemH(vm);
      unpumpScrolling(vm);
      if (vm.__bwFs !== undefined) {
        /* 门槛恢复给站点。不能直接写回接管时保存的快照：站点只在首屏那次
           `first_scroll = .5*cont.offsetHeight - clientHeight/2` 中写入它，
           保存的可能是中途的值（实测写回 -200，等于把窗口顶压到视口顶
           下方 200px，顶部出现一条空白）。因此按站点自身的公式就地重算一次，
           无法测量容器时才使用快照。 */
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
    } catch (e) { /* ignore */ }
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
     触发（实测 layoutPinned 循环执行 11000+ 次、每批 6 条 attr:style，渲染主线程 100%
     卡在骨架屏之后）。一律按数值比较，写回时零统一写成 ''。 */
  function setPadBottom(wrap, wantNum) {
    var cur = parseFloat(wrap.style.paddingBottom) || 0;
    if (cur === wantNum) return;
    wrap.style.paddingBottom = wantNum > 0 ? wantNum + 'px' : '';
  }

  /* —— 按卡片身份的连续性记录 ——
     行位记录(nodeInfo)按 DOM 节点记录，而进入正文再返回首页时 Vue 把整批卡片替换：
     保留的卡片归零 → 重新锚定。重锚只能测量“当前 DOM”，可站点在此之前已经把它自己的
     padding_top 写入了同一棵树（实测 domPT 33204 → 49630，正好等于 last_scrolltop），
     因此测量到的是**已经跳过之后**的位置，连续性等式会把这次跳动当成当前状态固定下来 ——
     用户看到“返回首页后卡片比进入前低 150~240px”。
     所以另外记录一份与节点无关的数据：最近一轮排版完成后，视口顶那张卡的
     {身份, 文档坐标, scrollY}。身份使用站点自身的 mblog.id（替换前后是同一张卡），
     重锚写完行位与 padding 之后，再测量一次那张卡的位置，把偏差补进 padding-top。
     只在“滚动位置基本未变”时校正（站点自身滚走时不覆盖它的滚动），
     并在下拉刷新/切换分组分支中清空（那里的位移是语义，不是缺陷）。 */
  var REF_TOP_SLACK = 160;      // 参考卡 = 上沿落在视口顶下方 160px 以内最靠下的那张
  var REF_SCROLL_SLACK = 120;   // 记忆只在 scrollY 相差小于此值时生效
  var REF_TTL = 600000;         // 记忆 10 分钟过期
  var contMem = null;           // {key, docTop, y, at}

  /* 排布本身也要跨“整份状态重建”保留。进入正文再返回首页时 feed 组件会重建，
     feedStates 按新 wrap 取到的是一份**空**记录 —— 因此每张卡都按“新卡”重排：
     实测返回首页后 23 张卡的行号全部重编、其中 3~6 张更换了列，
     用户反馈“右栏那条含图的微博，返回首页跑到左栏去了”。
     列/行/高按卡片身份另存一份模块级记录，新状态建立时先按它复位；
     下拉刷新/切换分组分支中清空（那里重排是语义，不是缺陷）。 */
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
    var i, el, recs = [];
    for (i = 0; i < children.length; i++) {
      el = children[i];
      var rr = el.getBoundingClientRect();
      var box = rr.height;
      if (box > 0) {
        var cs = window.getComputedStyle(el);
        box += (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
      }
      /* 文档坐标 = 视口坐标 + scrollY(rect 已经是视口坐标,别再乘一次) */
      recs.push({el: el, key: idOK ? cardKeyAt(vm, i) : null,
                 box: box, docTop: rr.top + (window.scrollY || 0),
                 col: -1, row: 0, span: 1, h: null});
    }
    /* 容器有子卡却一张都测量不到高度 = 它此刻尚未渲染
       （实测：进入正文再返回首页的路由切换期间，旧正文视图被整体包进 .main-pos 隐藏，
        所有 rect 都是 0）。这一轮不执行任何决定：既不能按测量保持连续（没有可测量的值），
        也不应按记录建立锚点 —— 记录与行号表示之间实测有 154~236px 的偏差，
        在隐藏帧中把它固定，回到可见时会产生一次可见跳动。
        等下一轮（可见后）再按测量建立锚点，连续性等式那时才成立。 */
    var anyBox = false;
    for (i = 0; i < recs.length; i++) { if (recs[i].box > 0) { anyBox = true; break; } }
    if (!anyBox) return;

    /* —— 连续性：本轮的参考卡，以及记录的那张卡此刻在哪 ——
       参考卡在**读取阶段**选择（写入之前测量到的才是用户这一轮实际看到的位置），
       memIdx 按身份匹配上一轮记录的那张卡。二者可以不是同一张：
       记忆用于把该保持原位的卡保持原位，参考卡用于确定下一轮以哪张卡作为基准。 */
    var yRef = window.scrollY || 0;
    var refIdx = refCard(recs, yRef);
    var refKey = (refIdx >= 0 && idOK) ? cardKeyAt(vm, refIdx) : null;
    var refDoc = refIdx >= 0 ? recs[refIdx].docTop : 0;
    var memIdx = -1;
    if (idOK && contMem && Math.abs(yRef - contMem.y) <= REF_SCROLL_SLACK &&
        Date.now() - contMem.at < REF_TTL) {
      for (i = 0; i < recs.length; i++) {
        if (recs[i].box > 0 && cardKeyAt(vm, i) === contMem.key) { memIdx = i; break; }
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
        /* 两份记录都查不到，但元素上还保留着上一轮写入的列与行 —— 以 DOM 当前值为准。
           否则这张卡会按“新卡”重排：一次保留卡较少的排布可能把屏幕上五六张已显示的卡
           **成批更换列**（2026-09-30 实测停止瞬间同帧 5 条 col 事件，3 张 2→1、2 张 1→2，
           用户看到“某张卡跳到另一栏”）。记录为空的原因另行处理（键取不到、状态更换），
           这里优先把“已经显示在屏幕上的位置”作为依据。 */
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
    /* 整窗替换（一次快速 fling 冲过一屏，站点把 list_cur 整个推进）时保留卡为 0：
       行号只能从 0 重排。不重新建立锚点的后果已经过实测：新窗口被固定在旧锚点的
       行 0 上，内容整体留在原处而视口已经离开 —— 整屏无卡约 0.5s，或者反过来把
       文档高度恢复到原处。
       锚值如何确定见下面这一分支：先按测量保持连续，无法测量时才退回记录
       （anchorOf = Σ 窗口之前条目的 .hei；它与站点 last_scrolltop 相差超过 200px
       时采用 last_scrolltop，因为 Σhei 会被 save_height 在隐藏容器中测出的单列整卡高
       影响 —— 条目的 __bwHalf 标记早已存在，syncHeiUnits 的减半会跳过，导致记录偏高）。 */
    /* 增加 st.nodeInfo.size 判断：重锚是**整窗替换**后的处理，只有“确实排过行位、
       而这一轮保留卡为 0”才成立。原来只看 firstSurv<0，而首轮（以及任何记录被清空的轮次）
       nodeInfo 本来就是空的，于是这一分支变成电平条件，每轮都重锚一次；它写入的又是
       padding-top（深度场景下 anchorOf 与 lst 实测能差 29 万 px，
       探针实测 re# 与轮次 1:1 同步、每轮 nInfo=0）。首轮应由下面 ourPad===null
       分支按站点的 padding_top 建立锚点，不应在这里处理。 */
    if (firstSurv < 0 && children.length && st.nodeInfo.size) {
      /* 重锚按**测量**保持连续，不按记录取偏移。
         这一分支之后行号从 0 重排，偏移全部由 padding-top 承担；
         若 padding-top 取站点记录（或 Σhei），而它们与行号当前表示的位置不一致，
         切换表示方式的那一瞬间差值会变成一次可见跳动 —— 实测进入正文再返回
         （list_all 被重建、fi 变成 -1，于是触发这一分支）时，同一张卡在同一个
         scrollY=10566 下从文档 7453 移到 7770，跳动 **317px**，用户看到
         “返回首页后不在原位”。
         测量得到的连续性等式：卡片边框顶 = wrap 边框顶 + paddingTop + 行号×UNIT，
         行号归零后要原地不动 => paddingTop_new = gridTop_now - wrapTop_now。
         记录只应决定“文档有多长”，不应决定“已经显示的内容是否跳动”。
         一张都测量不到（全 0 高）时才退回记录口径。 */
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
    /* 叠放到行 0 以上需要给整套行号腾出位置：CSS Grid 的负行号是从网格**末尾**倒数的，
       直接写负值会把回插卡移到文档另一头，而限制到 0 又会让下面的防重叠逻辑把它们
       依次推到保留卡**下方** —— 深处往上刷时新补的旧微博出现在已看内容之后，
       顺序相反。内容文档坐标 = padding-top + 行号×UNIT，所以行号整体下移多少，
       padding-top 就等量减少多少：回插获得上方的行位，已显示的卡位置不变。
       腾出的量以现有 padding 为上限；padding 不够（窗口已在列表头）时不移动，
       那一档交给下面的防重叠逻辑，与原来一致。 */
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
    // 条目"的分支里会把它直接写成 0(实测 fling 中触发),那时窗口还在列表中段,
    // 清行位会让文档高度缩回顶部、scrollY 被限制到 0（表现为“快速滑动两次后回到首页顶部”）。
    if (st.ourPad !== null && vm.padding_top === 0 &&
        Math.round(vm.last_scrolltop || 0) <= 2 &&
        (!(vm.list_cur && vm.list_all) || vm.list_all.indexOf(vm.list_cur[0]) === 0)) {
      /* 站点把记录归零且窗口确实回到已加载列表头部：下拉刷新/切换分组，以及大步上插
         的“回到列表头”分支（站点此时把 padding_top 清零并整窗替换为头部一页）。
         曾加过 (scrollY<60 || cur<5) 的额外保护 —— 实测排除了后者：定时推进（执行时实时读取 s）
         之后快速滑回顶部经常精确进入这个分支，y≈600 处 ourPad 仍保持在旧值（~2100px），
         网格整体被压到视口下方，顶部出现 1~2s 的整段空白（探针实测 1962ms）。
         “fling 中站点错误写入 padding_top=0”的假重置窗口在列表中段（fi>0），已被
         indexOf===0 排除；但又实测到恢复会话（h5_feed_data）等状态下 padTop=0 而
         last_scrolltop≠0 的组合，此时清除锚点会把文档拉回顶部 —— 所以再加一道
         last_scrolltop≤2：记录的窗口顶不在 0 就不算真正的“回到头”。 */
      /* 只在锚点确实位于别处时，补充高度才需要重置。这一分支是**电平**条件：窗口停在
         已加载列表头部时它每轮都成立（实测 y=3337 / fi=0 / lst=0 / padTop=0 的
         常态），无条件清除补充高度会与补充分支互相触发 —— 清成 0 → slack 少一屏 →
         补充逻辑补回 744 → 写 style 就是变化 → 观察器再次进入这一分支。实测单页循环
         41500 轮、补充高度写回 82500 次，渲染主线程 97% 停在微任务中，
         用户看到“触底不加载新微博、往上滑也滑不回去”。
         锚点本来就是 0 时不操作 DOM，循环自然停止；真正下拉刷新/切换分组时 ourPad 是旧
         深处的值（>0），该清的仍然清一次。 */
      /* 2026-09-30 同一道保护当时只加在 setPadBottom 上，四行**记录清理留在了外面**
         —— 而 ourPad 在首页头部本来就是 0，于是这一分支每轮都成立、每轮都清空
         nodeInfo 与 placeMem：下一轮所有卡都按“新卡”处理，整窗重新分栏。卡片高度一变
         （图片加载完成、或停止滚动时重排落在可见的一帧）就成批换列 —— 实测停止一次
         同帧 5 条换栏（3 张 2→1、2 张 1→2），而 reset 事件在浅处每轮都触发（13 次手势
         138 条，ourPad 全是 0）。清理必须与 padding 那一行使用同一个“锚确实位于别处”的
         边沿保护，否则它不再是电平条件，而是每轮都会执行的清理。 */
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
      /* stFresh 只有一个来源：这份状态是新建的 —— 容器节点已更换
         （实测：进入正文再返回首页，feed 组件重建，feedStates 按新 wrap 取不到旧状态）。
         这时卡片上还保留着**上一份状态**写入的行位与 padding，测量得到的顶就是用户此刻
         看到的位置；按测量建立锚点，内容原地不动。按站点记录建立锚点会产生跳动 —— 实测同一张卡在
         同一个 scrollY=17910 下从文档 14747 被固定到 14983（记录 lst=14874 与行号表示
         相差 236px），用户看到“返回首页后不在原位”。
         重置分支（下拉刷新/切换分组）也走 ourPad=null，但它不带 stFresh，
         所以仍然按记录归零 —— 那里“跳回顶部”是语义，不是缺陷。 */
      var g0 = 1e9;
      if (st.stFresh) {
        for (i = 0; i < recs.length; i++) {
          if (recs[i].box > 0 && recs[i].docTop < g0) g0 = recs[i].docTop;
        }
        st.stFresh = false;
      }
      if (restored) {
        /* 行位是从身份记录接过来的，那 padding 也必须使用它当初被记录时的那一份 ——
           两者是同一套坐标系（内容文档坐标 = pad + 行号×UNIT）。这时若按站点写入的
           padding_top 建立锚点，内容会整体移位：实测同一张卡的文档顶从 36596 变成
           44261（差 7665px），列虽然不换了，但页面表现为“返回首页后跳到别处”。 */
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

    /* —— 位置校正：重锚这一轮把“记录的那张卡”拉回原本的文档坐标 ——
       测量连续性等式确定的是**这一轮测量到的**网格顶，而站点可能已经在本脚本之前
       移动过整棵树（见上面 contMem 段）；按身份再补充一次，用户正在看的那张卡才真正不动。
       行号已写完、padding 已写完，这里读取一次 rect 会强制排版 —— 只在重锚这条罕见
       路径上发生（实测一整轮进入/退出首页 1~2 次），常态轮次 anchored=false 不执行这一步。
       校正后按实际位置重写记录：被限制在 0 处无法抵消的部分不结转，避免误差累积。 */
    /* 从身份记录复位 = 行位更换了坐标系（状态重建/整窗替换），与重锚同一种情形：
       站点在此期间可能已经把它自己的 padding_top 写入 DOM，内容整体移动过 ——
       实测只复位行位不做这一步时，同一张卡的文档顶从 36596 变成 44261（差 7665px），
       列是不换了，可整页表现为“返回首页后跳到很远的位置”。 */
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

    // —— padding-bottom 接管：滚动空间补充 ——
    // padTop 固定后，原版“文档随滚动净增”的机制不再存在：原版每次窗口推进
    // 都会 padTop += 回收量、容器增加补卡高度，文档持续增长，y 永远追不上底部。
    // 本方案行位固定 + padTop 常量，容器回收与补充等量，文档高度稳定 → y 迟早到达文档底
    // → 触底停止（实测静态补充高度版 docH 10379→8215，减少量 = 补进条目×hei，
    // 滚到 y=7472 后 24 次滑动 scrollPx=0）。
    // 动态补充方式：每帧检查视口底到文档底的余量，不足一屏就补足一屏 ——
    // 滚动消耗多少高度，补充多少，文档与 y 等速增长，不会触底；
    // 信息流的“无限”由补充高度的持续生成提供，翻页/补卡/回收都不需要特殊处理。
    // 写入条件单调（只增不减），不会与自身的 MutationObserver 形成循环。
    // 内容坐标仍由行位固定 + padTop 常量保证不动。 */
    var vh2 = window.innerHeight || 744;
    var docH2 = document.documentElement.scrollHeight;
    var slack = docH2 - ((window.scrollY || 0) + vh2);
    /* 补充高度必须有上限，且上限由“将来确实会被渲染出来的内容”决定：
       只按“还有已加载未渲染条目”放行不够 —— 实测断网下探时窗口停在
       fi=166/cur=27（all=196，剩余 3 条），每趟仍判定“还有剩余”继续补一屏，
       padding_bottom 从 744px 一路涨到 9672px、视口离开网格、inView=0。
       所以上限 = 窗口之后所有已加载条目的记录高 + 一屏在途余量；超出就回收
       （每趟封顶 2400px、只回收视口之外的部分，不碰滚动位置）。
       剩余为 0 时上限正好是一屏 —— 与原版“滚到底等待加载”的行为一致；
       翻页完成后条目进入 list_all，上限自动提高，不需要额外通知。 */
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

    // —— 提前翻页 ——
    // 站点翻页没有提前量：只有“窗口尾部碰到已加载末端”那一批才走 load_more 分支。
    // 双列每滚一屏约消耗两倍条目，极限手势（2400px/s 以上）会冲过已加载末端，
    // 底部短暂出现空白（实测 1.5~724px，取决于网络往返）。所以提前请求站点自身翻页。
    // 提前量必须按 **条数** 计算，不能按高度：list_all 里未渲染条目的 .hei 还没被测量
    // （=0），按高度估算会始终判定“快要见底”→ 每一批变化都触发一次请求 → 请求频繁
    // （实测 18 次下滑把 list_all 增加到 1282 条）。load_more 自带 is_request 检查，
    // 但它只防并发，不防这种“永远达不到阈值”的判定错误。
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

    // —— .hei 校准：记录 = 实际渲染高的一半 ——
    // 站点测量 .hei 有两条路径：初始页在实际渲染容器里测量（双列高 678），
    // 翻页增量在隐藏的单列测量容器里测量（~474）——统一减半后一个 339 一个 237，
    // 而两者的真实视觉半高都是 339。翻页条目记录比视觉慢 30%，消耗不足
    // 让视口先触底（实测滚到 y=5639 时窗口 [24..38] 只剩 15 张，耗尽线
    // 在视觉底之下 700+px）。v-for 顺序与 DOM 子节点一致，按索引对齐把
    // 已渲染卡的 hei 校准为 recs 测得的实际高/2，记录从此与视觉消耗 1:1；
    // 未渲染条目等渲染后自然被校准。 */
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

  function layoutMasonry() {
    /* 九宫格裁剪必须排在测量/落位**之前**：它会把第 9 张起的图隐藏、修改卡片高度
       （实测 12 图卡 799→665，差 134px；15 图卡差 267px）。原先它只挂在
       refresh()（滚动事件 + 250ms 防抖）上，而排布运行在 MutationObserver 的微任务里
       —— 新卡先按“尚未裁剪”的高度被测量、写上行位，约 84ms 后裁剪才生效，卡片变矮，
       同列下方的卡片被整体上移 134~267px，用户看到“滑动时上下跳动”。
       逐帧实测：新卡插入瞬间 row=8729/span 399，84ms 后变成
       span 333 —— 卡片顶没动、高度少了 134px，整列下方跟着移动。
       放在最前面，测量到的就是最终高度；clampNineGrid 自身幂等，重复调用无副作用。 */
    try { clampNineGrid(); } catch (e) { /* ignore */ }
    /* 手机单列绝不接管：watchFeed / ResizeObserver 的回调也会直接走到这里，
       不设守卫的话单列同样会被写行位、.hei 被减半 —— 记录消耗快一倍，
       窗口推进过早，手机反而出现平板才有的问题。恢复交给 masonry() 的
       clearMasonry（refresh 每 250ms 会调用到）。 */
    if (!WIDE.matches) return;
    /* 全屏看图浮层打开时不接管信息流：它覆盖整屏，这一轮排布没有可见收益，
       而站点在浮层开合期间每帧都在重写这些卡片节点，本脚本每收到一批变化就同步排一轮
       （19 个 rect + 19 个 getComputedStyle）。实测一次“开图 → 上滑 → 收起”的路径上
       排布执行 1100+ 轮、渲染主线程 100%。
       收起时 syncGalleryOverlay 在状态切换分支中补充排布，不依赖轮询。 */
    if (pswpOpen()) return;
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
  }

  /** 窗口首卡在文档里的偏移，按站点自身的记录口径现算（Σ 窗口之前条目的 .hei）。
      不读 vm.padding_top：站点在“回插拿不到条目”的分支里会把它直接写成 0
      （实测 fling 中它的 else 分支会 padding_top=0），那时它并不等于真实偏移。 */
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
        // 已渲染卡:布局已是单列,直接量实测高写回;未渲染条目:×2 近似回单列口径
        try {
          var vm2 = st.vm, kids2 = wrap.children;
          if (vm2.list_cur && vm2.list_cur.length === kids2.length) {
            for (var z2 = 0; z2 < kids2.length; z2++) {
              var it3 = vm2.list_cur[z2];
              var oh = kids2[z2].offsetHeight;
              if (it3 && oh > 0) { it3.hei = oh; delete it3.__bwHalf; }
            }
          }
        } catch (e) { /* ignore */ }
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
  var masonEl = null, masonObs = null;
  /* 变化驱动的排布需要限流：观察器回调是微任务，站点自身刷新信息流时一批接一批，
     每轮都同步排布。实测高频时一秒 380 轮，渲染主线程被这条“没有写入任何内容”的路径占满
     （CDP 120s 无响应，只剩合成器在滚动，页面看起来停止响应）。
     1 秒窗口内前 40 轮同步排布 —— 冷启动首批与整窗替换需要当帧落位，否则会先显示一屏
     未定位的卡再整屏移动（实测单卡 -185px）；超过 40 轮说明遇到高频变化，改走
     masonry() 的 120ms 防抖，把每秒排布次数降到个位数，高峰过去后自然恢复。 */
  var moPass = {n: 0, from: 0};
  function masonryFromMutation() {
    var now = Date.now();
    if (now - moPass.from > 1000) { moPass.from = now; moPass.n = 0; }
    if (++moPass.n <= 40) {
      try { layoutMasonry(); } catch (e) { /* ignore */ }
    } else {
      masonry();
    }
  }
  function watchFeed() {
    var el = document.querySelector('#app .main-wrap .pannelwrap');
    if (el === masonEl) return;
    if (masonObs) { try { masonObs.disconnect(); } catch (e) { /* ignore */ } masonObs = null; }
    masonEl = el;
    if (!el) return;
    /* 手机单列不接管排布，但“触底”的问题同样存在 —— 周期检查在见到 feed 容器时就安装 */
    armFeedHeal();
    try {
      masonObs = new MutationObserver(function () { masonryFromMutation(); });
      masonObs.observe(el, {attributes: true, childList: true, subtree: true});
      /* 挂上后立即排一次：冷启动首批卡（以及容器被整体替换后的保留卡）不能再等
         refresh 的 250ms + masonry 的 120ms 节流 —— 这 ~370ms 中未定位的卡
         会先显示，随后行位写入导致整屏移动（实测 t=894 单卡 -185px）。同一微任务中
         排完，首个绘制帧就是定位后的位置。 */
      try { layoutMasonry(); } catch (e) { /* ignore */ }
    } catch (e) { masonObs = null; }
  }

  function masonry() {
    if (!WIDE.matches) {
      /* 只在“确实接管过”的那一次执行恢复：clearMasonry 需要一次全文档查询
         （`.wb-item-wrap, .profile-header, .lite-btn-more`）、逐张卡读取 offsetHeight
         （强制布局）并把站点记录中的 .hei 按实测重写一遍 —— 而 masonry() 挂在每个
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
      try { layoutMasonry(); } catch (e) { /* ignore */ }
    }, 120);
  }

  /* 卡片高度会在图片加载完成后变化：ResizeObserver 在 layout 之后、paint 之前
     回调，直接重排（不走 120ms 防抖），高度变化的那一帧就把同列下方顺移完成 */
  try {
    if (window.ResizeObserver) {
      var masonRo = new ResizeObserver(function () {
        try { layoutMasonry(); } catch (e) { /* ignore */ }
      });
      new MutationObserver(function () {
        var wraps = document.querySelectorAll(MASON_SEL);
        for (var w = 0; w < wraps.length; w++) {
          var els = wraps[w].children;
          for (var i = 0; i < els.length; i++) {
            if (!els[i].__bwRo) { els[i].__bwRo = true; masonRo.observe(els[i]); }
          }
        }
      }).observe(document.documentElement, {childList: true, subtree: true});
    }
  } catch (e) { /* ignore */ }
  /* 转屏/分屏只修改视口不修改 DOM，变异观察器不会触发 refresh —— 博主主页的
     “窄屏还原结构”因此不会执行（实测 1280→411 之后三颗按钮仍留在卡片的
     .bw-prof-acts 中、底栏为空，手机上的“关注”按钮消失）。这里补充一次触发。 */
  try { window.addEventListener('resize', function () { masonry(); schedule(); }); } catch (e) { /* ignore */ }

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
        BwNative.setEditorOpen(/^\/compose/.test(p));
      }
      root.classList.toggle('bw-page-search', p.indexOf('/search') === 0 || p.indexOf('/s/') === 0);
      root.classList.toggle('bw-page-msg', p.indexOf('/msg') === 0 || p.indexOf('/message') === 0);
      root.classList.toggle('bw-page-me', p.indexOf('/profile') === 0 || p.indexOf('/my') === 0 || p.indexOf('/u/') === 0);
      root.classList.toggle('bw-page-home', !deep && !(p.indexOf('/search') === 0 || p.indexOf('/s/') === 0
        || p.indexOf('/msg') === 0 || p.indexOf('/message') === 0 || p.indexOf('/profile') === 0
        || p.indexOf('/my') === 0 || p.indexOf('/u/') === 0));
      /* 第四套页面架构：Tailwind 工具类编写的超话/话题页 —— 根节点是
         `#app > div.root.w-full.max-w-[750px]`，既没有 .main-wrap 也没有 .m-top-bar，
         于是路由标记回退为 bw-page-home，条带/卡片/顶栏规则**一条都不匹配**
         （实测 1280 下：根只有 797px 居中，而它的顶栏与底栏是
         `fixed top-0 w-full max-w-[750px]` —— fixed 的 100% 按视口计算为 1280，
         再被本脚本“内层 max-width 失效”的规则抹掉 750 上限，于是宽 1280、起点 241.5，
         右侧 241px 直接超出屏幕）。
         按**结构**识别这一族，不按路由字符串推断。判据使用三条低成本短路：
         根有 .root 类 + 类名中带 max-w- 前缀（Tailwind 特征）+ 没有 .main-wrap；
         只有前两条都通过才会查询 .main-wrap，因此信息流等页面不会增加查询成本。 */
      var appEl = document.getElementById('app');
      var firstEl = appEl && appEl.firstElementChild;
      var tw = !!(firstEl && firstEl.classList && firstEl.classList.contains('root') &&
        /(^|\s)max-w-/.test(firstEl.className) && !document.querySelector('.main-wrap'));
      root.classList.toggle('bw-tw', tw);
    } catch (e) { /* ignore */ }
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
       （实测一份文档中 310 层，而 side 的 gridRow 按子节点数计算，套到第二层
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
       全量扫描会同时取走内外两个（实测多出一个空按钮） */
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
    } catch (e) { /* ignore */ }
  }

  /* ---- 搜索/热搜条目页返回时的“内容锚点”复位 ----
     这两页从正文返回时站点把整列重建：实测返回那一帧文档高只有 1132，几百毫秒内恢复到 8056。
     路由器（vue-router 的 scrollBehavior）确实会把 scrollY 恢复为离开时的值，但它发生在文档还短、
     或者列还没重建完成的时候；而重建后的列与离开时并不总是一样（实测同一张卡在文档里低了 573px），
     按滚动量恢复与内容位置不一致。因此改为按**内容**复位：离开前记录“视口正中那张卡是谁、它位于视口的位置”，
     回到这一页后把那张卡移回原位。
     只处理 /search：首页信息流另有窗口化记录（见 refCard / placeMem），不在这里处理。

     2026-12-05 重写（用户反馈“点进正文再返回，页面没有回到原来的位置，且有上下跳动”），逐帧发现两处：
       ① 锚点的视口位置过期。原来“160px 内不重记”把 off 一起固定住了：记录后再小幅滚动就离开，
          回来时路由器已经把 scrollY 恢复正确，复位却按旧 off 再调整一次 —— 实测离开 y=40，
          回来 187ms 位于 40，212ms 被调整到 0；另一轮偏差 14px。
       ② 对齐慢一拍。原来 90ms 轮询一次：列表挂载的第一帧显示的是错位内容（实测卡在 786），
          下一拍才跳回 211。另外返回的前几帧正文页仍在，它自己的卡与锚点 id 相同，
          首次执行会用它计算出 -175 的位移，把正文页滚走。
     现在：位置每次滚动都测量；逐帧（rAF）对齐，在渲染之前抵消位移；只在列表页真正挂载后才执行。 */
  var LIST_PATH = '/search';
  var listAnchor = null, anchorFrozen = null, anchorRun = 0, anchorActive = false;

  function isListRoute(p) { return p.indexOf(LIST_PATH) === 0; }

  /* 这一页的“身份”。不能使用整条 location.search：站点在其中加入了 extparam
     （含 display_time、pre_seqid、内网 IP 等每次不同的参数），进出这一页时会被改写，
     用整串作为 key 永远无法匹配，复位静默失效。只取列表自身的两个参数。 */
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
    /* anchorFrozen 期间不记录：返回这一趟列表从空文档重建，首次执行往往只挂载一两张卡，
       此时扫描到的“正中那张”并不是用户离开时看的那张（实测 off 从 290 变为 44，
       复位按 44 对齐，用户看到“位置不对”）。 */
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
    for (var n = 0; q.length && n < 400; n++) {
      var v = q.shift();
      if (!v) continue;
      if (v.$data && v.$data.cards && typeof v.next === 'function') return v;
      var kids = v.$children || [];
      for (var i = 0; i < kids.length; i++) q.push(kids[i]);
    }
    return null;
  }

  /* 它的 next():滚到底自动取下一页走的就是它(实测直接调用卡 17→27)。 */
  function loadMore() {
    var v = pageVm();
    if (v && !v.loading && !v.failed) { try { v.next(); } catch (e) { /* ignore */ } }
  }

  /* ===== 返回列表：避免站点的“首屏加载”替换刚还原的那一列 =====
     站点列表组件（Page）每次重建，卡片容器上的 v-inf-scroll 指令都会在 bind 钩子中无条件调用一次
     vm.next()（app 包：`t.getAttribute("first-check") || o.vm[o.epr].call()`）。那一刻组件刚创建、
     data 还是初始值（info.page 为空），发出的是“第一页”请求；紧接着 mounted 把缓存的列
     （站点自带 2 分钟 / 5 条的 LRU）立即还原；约 0.5~1s 后请求返回，按 page 为空走替换分支
     `t.cards = i.cards`，整列被新请求的第一页替换。卡的 key 是 curPageId + itemid + 序号，
     热搜结果顺序一变 key 就全部改变，DOM 整列重建：头像重新解码，表现为“停顿半秒后闪一下”；
     原来在第二页以后、或此时掉出第一页的微博，从此从列表中消失
     （2026-12-05 1.0.10-alpha.1 验证版用户反馈的两个问题）。
     处理：从列表**点击进入**再回到**同一个列表**这一次，将这次首屏加载延后：
     mounted 之后 cards 中有内容（缓存已还原）就不重新请求，列表原样保留；没有缓存（过期/被挤出）
     照常加载，与站点原行为一致。
     - 只认“该实例的第一次 next()”：切换页签调用的 next() 在同一个实例上，不受影响；
     - 只认点击进入的返回（routeChanged 中按 pushState 时间戳区分）：按返回键离开列表后再从入口
       点击进入属于全新进入，应照常重新请求；
     - 包装在构造器的 methods 上：返回后列表组件是**新建**的实例，这是唯一能在它绑定方法之前
       处理的位置。实测按返回键之后：t=65 created、t=66 指令 bind 中调用 next()、t=74 mounted
       还原缓存，而 nav.js 自身的 popstate 监听 t=169 才执行（路由器的监听一返回，微任务检查点中
       组件就已重建完成），所以“这是一次返回”也必须在离开列表的那一刻记录。 */
  var pageNextPatched = false, pageHold = '';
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
        } catch (e) { /* ignore */ }
        return rawReplace.apply(this, arguments);
      };
    }
  } catch (e) { /* ignore */ }
  function patchPageNext() {
    if (pageNextPatched || !isListRoute(location.pathname)) return;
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
      try { v.scroll(); } catch (e) { /* ignore */ }
    }
  }

  function restoreListAnchor() {
    /* 不在列表页时：不执行操作，**已冻结的锚点需要保留**。离开列表进入正文时 routeChanged 刚冻结了锚点，
       紧接着会执行到这里（同一段中 build/refresh/restoreListAnchor 连续调用）—— 在这里清除它，
       返回时将没有锚点可用（2026-12-05 重写时出现过：返回后逐帧对齐一轮都没有执行）。 */
    if (!isListRoute(location.pathname)) return;
    var a = anchorFrozen;
    if (!a || a.key !== listKey()) { anchorFrozen = null; return; }   // 回到的不是冻着的那个列表
    var run = ++anchorRun;
    anchorActive = true;
    var t0 = Date.now(), still = 0, el = null, lastMore = 0, lastFix = Date.now();
    /* “这一页是否已经挂载”：路由先变化、DOM 后更新。popstate 那一刻文档中仍是上一页，那一拍测量到的任何卡
       都不是锚点。判据使用列表组件（Page）自身的列：它的 cards 被替换为其它数组（重建/还原缓存/清空）才算换页 ——
       同路径只更换查询串时站点**复用**同一个组件、同一批 DOM 节点，按“节点是否还在”判断会一直无法通过。
       正文页的外层容器（.lite-page-wrap）未移除前也不执行。
       例外：返回这一趟首屏加载被延后时（见 patchPageNext），缓存的列就是最终结果，
       不会再次换列，等它挂载稳定（mounted 之后）就执行，否则需要等到 6s 上限。 */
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
      /* 固定上限 6s；对齐后还要继续观察 1.5s：站点回到这一页时常把缓存的列立即还原，
         约 500ms 后又重新请求第一页整列替换（实测返回后 520ms 卡 21→11），替换后内容还会移动一次。 */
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
             （实测有一轮 1382→1956），紧接着再次离开时，深位置分支要按当前位置增加占位高度。 */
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
  var structDirty = true;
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
      var items = document.querySelectorAll('.bw-nav-item');
      for (var i = 0; i < items.length; i++) {
        if (items[i].getAttribute('data-k') === cur) items[i].classList.add('cur');
        else items[i].classList.remove('cur');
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
      killAppNags();
      var dirty = structDirty;
      if (dirty) {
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
           实测 1280 下内容是 750px / 640px 贴左、顶栏 797px 固定，与其它页面样式不一致。
           判据按“没有 #app”确定：passport 与站外主机在文件头已经 return，旧架构 #box 页
           由 bw-legacy 单独负责（它自带 #box 的留白规则，再叠加 bw-server 会变成双份顶距）。 */
        root.classList.toggle('bw-server', !document.getElementById('app') && !root.classList.contains('bw-legacy'));
        /* 设置首页还有第二种外壳：从“我的”点设置进入是 Vue 路由页（#app + 一串 .lite-setup 行），
           直接输入 /home/setting 才是旧架构 #box 页。Vue 那种的顶栏同样被本脚本隐藏了，
           但站点保留的 44px 留白不够，左上返回球（14..56）会覆盖第一行 */
        root.classList.toggle('bw-setup', !!document.querySelector('.lite-setup'));
        /* “服务端直出的卡片页”（/p/<containerid>）是另一套旧外壳：根节点是 .m-container-max、
           没有任何 .main-wrap/.lite-topbar，顶部一条原生 .m-top-bar.m-topbar-max。
           典型入口是“我的 → 查看全部微博”（/p/230413…_-_WEIBO_SECOND_PROFILE_WEIBO）、
           话题聚合、榜单卡等。它既不是 bw-legacy（没有 .module-topbar）也不是
           /setting 那族 bw-server，于是路由标记回退为 bw-page-home —— 顶栏版式、
           卡片描边、条带都没有匹配，整页仍是站点原样（实测顶栏 rgb(245,245,245)、
           搜索框带 rgb(248,248,248)、卡片虽有 18px 圆角但没描边）。
           判据按结构确定，不按路由推断：有 .m-top-bar 且没有 .main-wrap。 */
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
        paintComposeIcons();
        paintComposeCaret();
        watchComposeIcons();
        watchComposeFocus();
        syncComposeMirror();
        placeComposeAvatar();
        allowComposeThumbnails();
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
         正文页 / 私信会话（那条输入框在常规流里，胶囊覆盖上去实测重叠 388x39） / 撰写 /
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
    } catch (e) { /* ignore */ }
  }

  /* ===== 他人主页归一：站内统一使用带分栏的 /u/{uid} =====
     站点给他人主页下发两套模板：
       - /profile/{uid}：旧模板，只有 .profile-header + 一份自排网格，没有
         「精选 / 微博 / 相册」分栏（平板下实测还会出现内容不加载）；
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
  } catch (e) { /* ignore */ }

  /* 保底：有些入口通过脚本 router.push('/profile/…') 进入，没有可拦截的 <a>。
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
     schedule 才隐藏 —— 实测路由离开内页 +150ms，球到 +411ms 才消失（延迟 261ms，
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
      var queue = [root], seen = [];
      while (queue.length) {
        var el = queue.shift();
        if (!el || seen.indexOf(el) >= 0) continue;
        seen.push(el);
        var v = el.__vue__;
        while (v) {
          if (v.$data && v.$data.list_all && typeof v.scrolling === 'function') return v;
          v = v.$parent;
        }
        for (var i = 0; i < el.children.length; i++) queue.push(el.children[i]);
      }
    } catch (e) { /* ignore */ }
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
        try { window.scrollTo(0, y); } catch (e) { /* ignore */ }
      });
    } catch (e) { /* ignore */ }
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
    } catch (e) { /* ignore */ }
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
          try { homeGuardStage(gen, stage); } catch (e) { /* ignore */ }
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
      } catch (e2) { /* ignore */ }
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
    } catch (e) { /* ignore */ }
    /* 用户点击站点自身的 X 关闭图片时也放行收尾层的点击：否则紧接着点击下一张会被
       正在淡出的 .pswp 拦截（实测收尾约 400ms）。只在打开完成状态下执行，
       开启动画期间的点击不处理。 */
    document.addEventListener('click', function (e) {
      var p = document.querySelector('.pswp');
      var t = e.target;
      if (p && t && t.closest && t.closest('.pswp__button--close') &&
          p.classList.contains('pswp--animated-in')) {
        galleryPassThrough(p);
      }
    }, true);
    /* 收尾期放行的那一层只接受一次点击；之后再来的触摸（连点/双击的第二下）
       在信息流上直接忽略，既不会打开另一张，也不会落到正在打开的浮层上把它关闭。 */
    document.addEventListener('touchstart', function (e) {
      var p = document.querySelector('.pswp');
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
      var p = document.querySelector('.pswp');
      var t = e.target;
      if (!p || p.style.pointerEvents !== 'none' || !t || !t.closest || t.closest('.pswp')) return;
      galleryPass.used = true;
    }, true);
    document.addEventListener('click', function (e) {
      var p = document.querySelector('.pswp');
      var t = e.target;
      if (!p || p.style.pointerEvents !== 'none' || !t || !t.closest || t.closest('.pswp')) return;
      if (galleryPass.block && Date.now() < galleryPass.block) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      galleryPass.used = true;
    }, true);
    /* 用户操作后不再自动恢复：复位流程在本拍内失效。
       anchorFrozen 需要同时清除：被替换的 step 有 run 守卫、不会执行 stop()，
       保留它会导致 noteListAnchor 一直拒绝记录，这一趟浏览的新位置全部丢失。
       但只在**列表页上**清除：在正文页滑动两下不代表返回时不想回到原位（原来一律清除，那一趟的位置就丢了）。
       切页签的观察同样停止；占位层不动，等文档足够高由 padCheck 移除（此时移除反而会导致位置被限制）。 */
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
      requestAnimationFrame(function () { tabHoldStart(tabHoldPend); });   // 保底处理：冒泡路径被拦截时也能触发
    }, true);
    window.addEventListener('click', function () {
      tabHoldStart(tabHoldPend);                    // ② 同一个点击任务里拨回吸顶位
    });
    new MutationObserver(function () {
      /* 快速路径：宽屏下信息流容器一出现（或被整体替换）就立即单独监听，
         不等待 schedule 的 250ms 节流；挂载时 layoutMasonry 同步排首批。
         判空 + isConnected 两个检查开销很小，每次变化批次只多一次函数调用。 */
      if (WIDE.matches && (!masonEl || !masonEl.isConnected)) {
        try { watchFeed(); } catch (e) { /* ignore */ }
      }
      syncRouteClasses();
      syncPanelGesture();
      if (routeChanged()) {
        if (timer) { clearTimeout(timer); timer = null; }
        try { build(); refresh(); restoreListAnchor(); } catch (e) { /* ignore */ }
        if (isHomePath()) armHomeGuard(); else homeGuardCancel();
      }
      schedule();
    }).observe(document.documentElement, {
      childList: true, subtree: true
    });
  } catch (e) { /* ignore */ }
})();

/* ===== 表情面板卡住状态处理（2026-10-07 用户反馈“经常翻一半 + 停留”） =====
   站点翻页由 v-touch 的 pan/panend 驱动：onPan 每次事件写入 deltaX，onPanEnd
   按阈值 goNext/goPrev 或弹回 —— 两条路都落在整页位置（0/±pageWidth）。
   但 panend 依赖 touchend/touchcancel 送达；事件一旦丢失（手指划出面板/
   窗口、系统手势拦截、合成触摸序列不完整），dragging 一直为真、页面停在
   任意 offsetX —— 实测手机 -195/+184（dragging=true）、平板 -477
   （cur=true，229px 伸入面板内），表现为“翻一半”和边缘重叠停留。
   这里在触摸结束后校验一次：live 页的 deltaX 必须是 0/±pageWidth，否则按站点
   onPanEnd 的两条路收尾 —— 拖过 0.3 页宽就补 goNext/goPrev，不足则把当前页滑回 0、
   邻页滑回屏幕外（不使用站点的 init() 归位：它会把整页 cur 一起移除，半露在面板中的邻页会
   瞬间消失）。touchend 后 250ms（本次 panend 会自行收尾，等待它），
   touchcancel 后 16ms（Hammer 收到 cancel 不触发 panend，等待它就是保持冻结）。
   拖动中（屏幕上有触摸）不判断，避免打断正常手势；状态本已合法时等价于无操作。
   收尾事件完全没有送达（连 cancel 都没有）时 dragging 会一直为真，那种情况下一次
   单指起手先结算上一次，避免本次的跟随位移叠加到尚未结束的旧位移上。 */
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
    } catch (e) { /* ignore */ }
  }
  function schedule(ms) {
    if (timer) return;
    timer = setTimeout(check, ms);
  }
  function abort(e) {
    /* 存在未决检查 = 上一次已经收尾（手指确实已离开屏幕），只是本次起手早于检查时刻。
       这种情况下不能只丢弃检查：上一次的 panend 如果被系统遗漏，页面会停在半路，
       本次第一个 pan 会把当前页从“半路”直接写成新的 deltaX —— 先弹回再跟随，
       而 pageIndex 没有前进，这就是用户反馈的“连续快速右拉翻不动”（2026-10-07）。
       起手先结算上一次；状态本就合法时 check() 不执行任何操作。 */
    if (timer) { check(); return; }
    /* 没有未决检查，但站点的 dragging 仍为真：本次的收尾事件完全没有送达
       （手势中断在部分 ROM 上连 touchcancel 都不补发）。只有单指起手才结算 ——
       两根手指的 touchstart 表示用户正在拖动，绝不能处理。
       这里读取 dragging 是安全的：本监听在 document 的捕获阶段，站点自身的
       触摸处理挂在面板元素上，要到 target 阶段才执行，此刻仍属于上一次手势。 */
    if (e && e.touches && e.touches.length > 1) return;
    var v;
    try { v = emoVM(); } catch (err) { return; }
    if (v && v.dragging) check();
  }
  /* cancel 分支要立即收尾：实测 Hammer 收到 touchcancel 不触发 panend（合成的
     “拖到一半被中断”中只有 init 补偿那一条调用），手指已经确定离开屏幕，再等
     250ms 就会表现为“页面停在拉到的位置短暂停顿” —— 右拉起手贴近左侧返回区，最容易被
     系统拦截，所以只有右拉会感觉“总会卡一下”（2026-10-07 实测：冻结 252ms）。
     end/pointerup 仍走延迟处理：本次 panend 会在同一轮事件派发中执行完成，状态先完成更新。 */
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
