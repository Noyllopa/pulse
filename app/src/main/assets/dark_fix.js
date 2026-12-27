/**
 * 修复 WebView 深色模式下的图片显示。
 *
 * 自动加深可能提亮透明图片中的暗色，或让颜色失真。顶栏微博标志使用调整过
 * 瞳孔颜色的 SVG；其他较大的透明图片添加白色圆角底。头像不做此处理，
 * 以免圆形头像外出现白色方块。
 *
 * 修复失败时直接跳过，不影响页面原有内容。
 */
(function () {
  /* 页面开始加载时，DOM 可能尚未创建。等待 <html> 出现后再执行，
     让登录页标志在首次绘制前完成隐藏，避免原图闪现。 */
  function boot() {
    if (!document.documentElement || window.__bwDarkFixReady) return;
    window.__bwDarkFixReady = true;

    var MIN_SIZE = 36;   // 小图标继续由 WebView 自动加深
    var MAX_SIDE = 1200; // 海报等超大图片不做处理

    function hasAlpha(im) {
      try {
        var probe = document.createElement('canvas');
        probe.width = 48;
        probe.height = 48;
        var ctx = probe.getContext('2d');
        ctx.drawImage(im, 0, 0, 48, 48);
        var data = ctx.getImageData(0, 0, 48, 48).data;
        for (var i = 3; i < data.length; i += 4) {
          if (data[i] < 250) return true;
        }
      } catch (e) { /* 跨域限制导致无法读取像素时，跳过该图 */ }
      return false;
    }

    /* 添加圆角底需要跨域读取像素，但部分图片 CDN 不支持 CORS。
       为避免失败请求拖慢图片加载：同一地址只请求一次；某域名失败后不再请求该域名；
       相同地址的后续处理共用当前请求。失败的图片保持原样。 */
    var BADGE_DONE = Object.create(null);    // 图片地址 -> 处理结果；null 表示已尝试但不适用
    var BADGE_ORDER = [];                    // 按写入顺序淘汰旧条目，避免长会话累积 base64 字符串
    var BADGE_MAX = 160;                     // 缓存总条目上限（含不适用记录）
    var BADGE_BAD = Object.create(null);     // 不支持 CORS 或请求失败的来源
    var BADGE_GOING = Object.create(null);   // 图片地址 -> 等待同一请求的回调列表
    var badgeGoingCount = 0;
    var BADGE_CONCURRENT = 24;               // 同时探测的图片数上限

    /* 这些微博图片域名不支持 CORS，直接跳过，避免并发扫描产生大量失败请求。 */
    var NO_CORS_HOST = /(^|\.)(sinaimg\.cn|sinajs\.cn)$/;

    function settleBadge(url, data) {
      if (!(url in BADGE_GOING)) return;
      if (!Object.prototype.hasOwnProperty.call(BADGE_DONE, url)) BADGE_ORDER.push(url);
      BADGE_DONE[url] = data || null;
      while (BADGE_ORDER.length > BADGE_MAX) {
        var oldest = BADGE_ORDER.shift();
        delete BADGE_DONE[oldest];
      }
      var cbs = BADGE_GOING[url] || [];
      delete BADGE_GOING[url];
      if (badgeGoingCount > 0) badgeGoingCount--;
      if (!data) return;
      for (var i = 0; i < cbs.length; i++) {
        try { cbs[i](data); } catch (e) { /* 忽略处理失败 */ }
      }
    }

    function badge(url, apply) {
      var origin, host;
      try {
        var u = new URL(url, location.href);
        origin = u.origin;
        host = u.hostname;
      } catch (e) { return; }
      if (NO_CORS_HOST.test(host) || BADGE_BAD[origin]) return;
      if (url in BADGE_DONE) {
        if (BADGE_DONE[url]) apply(BADGE_DONE[url]);
        return;
      }
      if (BADGE_GOING[url]) { BADGE_GOING[url].push(apply); return; }
      if (badgeGoingCount >= BADGE_CONCURRENT) return;
      BADGE_GOING[url] = [apply];
      badgeGoingCount++;
      var im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload = function () {
        try {
          var w = im.naturalWidth, h = im.naturalHeight;
          if (!w || !h || Math.max(w, h) > MAX_SIDE || !hasAlpha(im)) {
            settleBadge(url, null);
            return;
          }
          var c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          var ctx = c.getContext('2d');
          ctx.fillStyle = '#ffffff';
          var r = Math.min(28, Math.min(w, h) * 0.24);
          ctx.beginPath();
          ctx.moveTo(r, 0);
          ctx.arcTo(w, 0, w, h, r);
          ctx.arcTo(w, h, 0, h, r);
          ctx.arcTo(0, h, 0, 0, r);
          ctx.arcTo(0, 0, w, 0, r);
          ctx.closePath();
          ctx.fill();
          ctx.drawImage(im, 0, 0, w, h);
          settleBadge(url, c.toDataURL('image/png'));
        } catch (e) { settleBadge(url, null); }
      };
      im.onerror = function () {
        BADGE_BAD[origin] = 1;
        settleBadge(url, null);
      };
      im.src = url;
    }

    function bigEnough(el) {
      var rect = el.getBoundingClientRect();
      return Math.max(rect.width, rect.height) >= MIN_SIZE;
    }

    /** 跳过近正方形且带圆形裁切的头像，避免出现白色方块底。 */
    function isAvatar(el) {
      var node = el;
      for (var depth = 0; node && depth < 3; node = node.parentElement, depth++) {
        if (/face|avator|avatar/i.test(node.className || '')) return true;
        var rect = node.getBoundingClientRect();
        var side = Math.min(rect.width, rect.height);
        if (side <= 0 || Math.abs(rect.width - rect.height) / side > 0.15) continue;
        var radius = 0;
        try { radius = parseFloat(getComputedStyle(node).borderRadius) || 0; } catch (e) { continue; }
        if (radius >= side * 0.4) return true;
      }
      return false;
    }

    function fixImg(img) {
      var src = img.currentSrc || img.src || '';
      if (!src || /^data:/i.test(src) || /\.gif(\?|#|$)/i.test(src)) return;
      if (img.__bwSrc === src) return; // 同一地址只处理一次
      if (!bigEnough(img) || isAvatar(img)) return;
      img.__bwSrc = src;
      /* 读取像素是异步操作，期间图片地址可能变化。
         写回前核对 src 和 srcset，避免把旧图结果应用到新图。 */
      var wasSrc = img.getAttribute('src'), wasSet = img.getAttribute('srcset');
      badge(src, function (data) {
        if (img.getAttribute('src') !== wasSrc || img.getAttribute('srcset') !== wasSet) return;
        img.src = data;
      });
    }

    /**
     * 修复被自动加深误判的小头像和微博缩略图。
     *
     * 通过形状和图片来源识别内容，不依赖会随设备变化的尺寸阈值。需要放大图片时，
     * 先用同尺寸外壳限制布局范围，避免影响周围内容。站点重建节点后，下次扫描会重新处理。
     * 整个过程不读取像素、不修改图片地址，也不发起额外请求。
     */
    var SMALL_PROPS = ['width', 'height', 'max-width', 'max-height', 'transform', 'transform-origin'];

    function saveSmallCss(img) {
      var out = {};
      for (var i = 0; i < SMALL_PROPS.length; i++) {
        var p = SMALL_PROPS[i];
        out[p] = [img.style.getPropertyValue(p), img.style.getPropertyPriority(p)];
      }
      return out;
    }

    function restoreSmallCss(img, saved) {
      if (!saved) return;
      for (var i = 0; i < SMALL_PROPS.length; i++) {
        var p = SMALL_PROPS[i], item = saved[p];
        if (!item || !item[0]) img.style.removeProperty(p);
        else img.style.setProperty(p, item[0], item[1] || '');
      }
    }

    /* 浏览器会把 .16666667 规范化为近似小数文本，按数值比较，避免每次都重写样式 */
    function smallTfOk(img) {
      var tf = img.style.getPropertyValue('transform') || '';
      if (tf.indexOf('scale(') !== 0) return false;
      var v = parseFloat(tf.slice(6));
      return isFinite(v) && Math.abs(v - 1 / 6) < 0.0001;
    }

    function applySmallStyles(img) {
      img.style.setProperty('width', '600%', 'important');
      img.style.setProperty('height', '600%', 'important');
      img.style.setProperty('max-width', 'none', 'important');
      img.style.setProperty('max-height', 'none', 'important');
      img.style.setProperty('transform', 'scale(.16666667)', 'important');
      img.style.setProperty('transform-origin', '0 0', 'important');
    }

    /** 计算当前小图是否适合放大防反相；已处理时取外壳尺寸，避免量到 600% 中间态 */
    function smallInfo(img) {
      if (!img.isConnected) return null;
      var inShell = !!(img.parentElement && img.parentElement.hasAttribute('data-bw-avshell'));
      var box = inShell ? img.parentElement : img;
      var r = box.getBoundingClientRect();
      var side = Math.min(r.width, r.height);
      if (side < 12 || side > 96) return null;
      if (Math.abs(r.width - r.height) / side > 0.15) return null;
      if (img.closest('.m-avatar-box') && img.closest('.m-img-box')) return null;
      var rad = '50%';
      try { rad = (inShell ? box.style.borderRadius : '') || getComputedStyle(img).borderRadius || '50%'; } catch (e) { /* 忽略 */ }
      var host = box.parentElement;
      if (!host) return null;
      var hostRad = 0;
      try { hostRad = parseFloat(getComputedStyle(host).borderRadius) || 0; } catch (e) { /* 忽略 */ }
      var round = Math.max(parseFloat(rad) || 0, hostRad) >= side * 0.35;
      var src = img.currentSrc || img.src || '';
      if (/^https?:\/\/d\.sinaimg\.[a-z.]+\//i.test(src)) return null;
      var photo = /sinaimg\.[a-z.]+\//i.test(src) &&
        !/\/(crop\.|square\.)/i.test(src) &&
        !/face\.t\.sinajs|h5\.sinaimg\.[a-z.]+\/upload\//i.test(src);
      if (!round && !photo) return null;
      var hr = host.getBoundingClientRect();
      var snug = Math.abs(hr.width - r.width) <= 4 && Math.abs(hr.height - r.height) <= 4;
      var sig = src + '|' + Math.round(r.width * 2) / 2 + 'x' + Math.round(r.height * 2) / 2 + '|' + rad;
      return {snug: snug, host: host, box: box, r: r, rad: rad, sig: sig};
    }

    function restoreSmallImg(img) {
      var mode = img.__bwAvMode;
      if (mode === 's') {
        var shell = img.__bwAvShell;
        if (shell) {
          if (shell.parentNode && img.parentElement === shell) {
            shell.parentNode.insertBefore(img, shell);
            shell.parentNode.removeChild(shell);
          } else if (shell.parentNode && !shell.querySelector('img')) {
            shell.parentNode.removeChild(shell);
          }
        }
      } else if (mode === 'h') {
        var h = img.__bwAvHost;
        var saved = h && h.__bwAvOvSaved;
        if (saved) {
          saved.n = Math.max(0, saved.n - 1);
          if (saved.n === 0) {
            if (h.style.getPropertyValue('overflow') === 'hidden') {
              if (saved.v) h.style.setProperty('overflow', saved.v, saved.p || '');
              else h.style.removeProperty('overflow');
            }
            h.__bwAvOvSaved = null;
          }
        }
      }
      restoreSmallCss(img, img.__bwAvCss);
      img.__bwAv = false;
      img.__bwAvMode = '';
      img.__bwAvSig = '';
      img.__bwAvCss = null;
      img.__bwAvShell = null;
      img.__bwAvHost = null;
    }

    function fixSmallImg(img) {
      var info = smallInfo(img);
      if (!info) {
        if (img.__bwAvMode) restoreSmallImg(img);
        return;
      }
      var wantMode = info.snug ? 'h' : 's';
      if (img.__bwAvMode && img.__bwAvMode !== wantMode) restoreSmallImg(img);
      if (img.__bwAvMode === 's') {
        var shell = img.__bwAvShell;
        /* 站点重建节点可能把图片移出原外壳或清空外壳，先还原再重新建立 */
        if (!shell || !shell.isConnected || img.parentElement !== shell) {
          restoreSmallImg(img);
        } else {
          var w = info.r.width + 'px', h = info.r.height + 'px';
          if (shell.style.width !== w) shell.style.width = w;
          if (shell.style.height !== h) shell.style.height = h;
          if (shell.style.borderRadius !== info.rad) shell.style.borderRadius = info.rad;
          if (img.__bwAvSig !== info.sig || !smallTfOk(img)) {
            applySmallStyles(img);
            img.__bwAvSig = info.sig;
          }
          img.__bwAv = true;
          return;
        }
      } else if (img.__bwAvMode === 'h') {
        if (info.host.style.getPropertyValue('overflow') !== 'hidden') {
          info.host.style.setProperty('overflow', 'hidden', 'important');
        }
        if (img.__bwAvSig !== info.sig || !smallTfOk(img)) {
          applySmallStyles(img);
          img.__bwAvSig = info.sig;
        }
        img.__bwAv = true;
        return;
      }

      img.__bwAvCss = saveSmallCss(img);
      if (info.snug) {
        if (!info.host.__bwAvOvSaved) {
          info.host.__bwAvOvSaved = {
            n: 0, v: info.host.style.getPropertyValue('overflow'),
            p: info.host.style.getPropertyPriority('overflow')
          };
        }
        info.host.__bwAvOvSaved.n++;
        info.host.style.setProperty('overflow', 'hidden', 'important');
        img.__bwAvMode = 'h';
        img.__bwAvHost = info.host;
      } else {
        var newShell = document.createElement('span');
        newShell.setAttribute('data-bw-avshell', '');
        var disp = 'inline-block';
        try {
          var d = getComputedStyle(img).display;
          if (d && d !== 'inline' && d !== 'inline-block') disp = d;
        } catch (e) { /* 忽略处理失败 */ }
        newShell.style.cssText =
          'display:' + disp + ';position:relative;flex:none;' +
          'width:' + info.r.width + 'px;height:' + info.r.height + 'px;' +
          'border-radius:' + info.rad + ';overflow:hidden;';
        info.host.insertBefore(newShell, img);
        newShell.appendChild(img);
        img.__bwAvMode = 's';
        img.__bwAvShell = newShell;
      }
      img.__bwAv = true;
      img.__bwAvSig = info.sig;
      applySmallStyles(img);
    }

    function fixBg(el) {
      if (el.classList && el.classList.contains('unlogin-logo')) return; // 由内置徽章替代
      /* 先读取背景图地址。绝大多数叶子节点没有背景图，直接返回可以省掉
         isAvatar 和 bigEnough 里的布局读取。 */
      var bg = '';
      try { bg = getComputedStyle(el).backgroundImage || ''; } catch (e) { return; }
      var m = bg.match(/url\(["']?([^"')]+)/);
      if (!m) return;
      var url;
      try { url = new URL(m[1], location.href).href; } catch (e) { url = m[1]; }
      if (/^data:/i.test(url) || /\.gif(\?|#|$)/i.test(url)) return;
      if (isAvatar(el)) return;
      if (!bigEnough(el)) return;
      /* 记录已处理的地址，让复用节点更换背景图后可以重新处理。 */
      if (el.__bwBg === url) return;
      el.__bwBg = url;
      var token = m[1];
      badge(url, function (data) {
        /* 写回前确认背景图没有变化，避免旧结果覆盖新背景。 */
        var now = '';
        try { now = getComputedStyle(el).backgroundImage || ''; } catch (e) { return; }
        var nm = now.match(/url\(["']?([^"')]+)/);
        if (!nm || nm[1] !== token) return;
        el.style.setProperty('background-image', 'url("' + data + '")', 'important');
      });
    }

    /**
     * 用覆盖层显示登录页微博标志的深色版本，不修改 img.src。
     *
     * 滤镜会被自动加深抵消，直接替换 src 又会被 Vue 写回或再次反相。
     * 因此隐藏原图，并在相同位置绘制覆盖层。覆盖层需要放大后再缩回，
     * 避免背景图因尺寸较小而被再次反相。
     */
    var PASSPORT_LOGO_DARK = 'data:image/png;base64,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';

    /* 覆盖层与原图使用同一个定位父元素。每次扫描都重新核对位置和尺寸，
       以适应转屏和窗口变化；值未变化时不重复写样式。返回 false 表示布局尚未完成。 */
    function placePassportLogo(img, span) {
      var r = img.getBoundingClientRect();
      if (r.width < 10 || r.height < 5) return false;
      var bw = Math.round(r.width), bh = Math.round(r.height);
      var sig = img.offsetLeft + ',' + img.offsetTop + ',' + bw + 'x' + bh;
      if (span.__bwAt === sig) return true;
      span.__bwAt = sig;
      span.style.left = img.offsetLeft + 'px';
      span.style.top = img.offsetTop + 'px';
      span.style.width = (bw * 6) + 'px';
      span.style.height = (bh * 6) + 'px';
      return true;
    }

    /* 首次扫描可能早于图片布局完成。定位失败时重试，最多持续 6 秒。 */
    var placeRetries = 0;
    function retryPlace(img) {
      if (placeRetries++ > 30) return;
      setTimeout(function () { scanSoon(img); }, 200);
    }

    function fixPassportLogo(img) {
      var hit = false;
      try { hit = img.matches('div.bg-card > div[class*="top-10"] img'); } catch (e) { /* 忽略处理失败 */ }
      if (!hit) return;
      var host = img.parentElement;
      if (!host) return;
      var span = document.getElementById('bw-dark-passport-logo');
      if (!span) {
        span = document.createElement('span');
        span.id = 'bw-dark-passport-logo';
        /* 小尺寸背景图可能被自动加深反相。先将布局尺寸放大 6 倍，
           再用 transform 缩回，既保持外观，也避免覆盖层被反相。 */
        span.style.cssText = 'position:absolute;transform:scale(.16666667);transform-origin:0 0;' +
          'background:url("' + PASSPORT_LOGO_DARK + '") no-repeat center / contain;' +
          'pointer-events:none;z-index:1;';
        host.appendChild(span);
        // 隐藏原图但保留 src，避免影响 Vue 更新
        img.style.opacity = '0';
      } else if (span.parentElement !== host) {
        host.appendChild(span); // Vue 重建宿主后，重新挂载覆盖层
      }
      if (!placePassportLogo(img, span)) retryPlace(img);
    }

    /* 扫描按变化范围进行：变异记录只把新增或变化过的节点加入待检列表，
       定时器到点后只检查这些节点的子树；启动、转屏和脚本再次注入时做一次整页扫描。
       这样滚动加载或信息流刷新期间不再反复遍历整页的图片和叶子节点。 */
    var BG_TAGS = { I: 1, SPAN: 1, DIV: 1, A: 1, EM: 1 };
    var timer = null;
    var scanAll = false;
    var pendingRoots = [];

    function scanImg(img) {
      fixImg(img);
      fixSmallImg(img);
      fixPassportLogo(img);
    }

    function scanRoot(root) {
      if (!root || root.nodeType !== 1 || !root.isConnected) return;
      if (root.tagName === 'IMG') { scanImg(root); return; }
      var imgs = root.getElementsByTagName('img');
      for (var i = 0; i < imgs.length; i++) scanImg(imgs[i]);
      if (root.firstChild === null && BG_TAGS[root.tagName]) fixBg(root);
      var all = root.getElementsByTagName('*');
      for (var j = 0; j < all.length; j++) {
        if (all[j].firstChild === null && BG_TAGS[all[j].tagName]) fixBg(all[j]);
      }
    }

    function fullScan() {
      var imgs = document.images;
      for (var i = 0; i < imgs.length; i++) scanImg(imgs[i]);
      // 只检查叶子节点的背景图，减少样式计算
      var leaves = document.querySelectorAll('i,span,div,a,em');
      for (var j = 0; j < leaves.length; j++) {
        if (leaves[j].firstChild === null) fixBg(leaves[j]);
      }
    }

    /* 站点回收图片后可能留下空外壳，及时移除，避免留下占位空间。 */
    function cleanShells() {
      var shells = document.querySelectorAll('[data-bw-avshell]');
      for (var k = 0; k < shells.length; k++) {
        if (!shells[k].querySelector('img') && shells[k].parentNode) {
          shells[k].parentNode.removeChild(shells[k]);
        }
      }
    }

    function runScan() {
      timer = null;
      try {
        if (scanAll) {
          scanAll = false;
          pendingRoots.length = 0;
          fullScan();
        } else {
          var roots = pendingRoots;
          pendingRoots = [];
          for (var i = 0; i < roots.length; i++) scanRoot(roots[i]);
        }
        cleanShells();
      } catch (e) { /* 忽略处理失败 */ }
    }

    function scheduleScan() {
      if (timer) return;
      timer = setTimeout(runScan, 200);
    }

    function scanSoon(node) {
      if (node && node.nodeType === 1 && pendingRoots.indexOf(node) < 0 && pendingRoots.length < 500) {
        pendingRoots.push(node);
      }
      scheduleScan();
    }

    function scheduleFullScan() {
      scanAll = true;
      scheduleScan();
    }

    window.__bwDarkScan = scheduleFullScan;

    try {
      new MutationObserver(function (records) {
        var needScan = false;
        for (var i = 0; i < records.length; i++) {
          var rec = records[i];
          if (rec.type === 'attributes') {
            /* 只检查属性变化的节点本身：图片换源后重新检查；叶子节点重新读取背景图。
               容器的内联样式变化（例如信息流列表的 padding）不改变后代的图片地址。 */
            var at = rec.target;
            if (at && at.nodeType === 1 && (at.tagName === 'IMG' || at.firstChild === null)) {
              scanSoon(at);
            }
          } else if (rec.type === 'childList') {
            var added = rec.addedNodes, needScan = false;
            for (var j = 0; j < added.length; j++) {
              if (added[j].nodeType === 1) { scanSoon(added[j]); needScan = true; }
            }
            if (!needScan && rec.removedNodes && rec.removedNodes.length) scheduleScan();
          }
        }
        // 登录页标志的覆盖层需要立即补充，避免原图隐藏后出现空白。
        // 位置更新交给 scheduleScan，避免在频繁回调中重复读取布局。
        try {
          if (!document.getElementById('bw-dark-passport-logo') &&
              document.getElementsByClassName('bg-card').length) {
            var pim = document.querySelector('div.bg-card > div[class*="top-10"] img');
            if (pim) fixPassportLogo(pim);
          }
        } catch (e) { /* 忽略处理失败 */ }
        if (needScan) scheduleScan();
      }).observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src', 'style']
      });
    } catch (e) { /* 忽略处理失败 */ }

    /* 图片加载完成后尺寸才确定，此时重新检查一次，避免首次扫描时因尺寸不足被跳过。 */
    try {
      document.addEventListener('load', function (e) {
        var t = e.target;
        if (t && t.tagName === 'IMG' && t.isConnected) scanSoon(t);
      }, true);
    } catch (e) { /* 忽略处理失败 */ }

    /* 转屏和分屏不会改变 DOM，单独监听 resize 来更新覆盖层位置。 */
    try {
      window.addEventListener('resize', scheduleFullScan, true);
    } catch (e) { /* 忽略处理失败 */ }

    try {
      // 根据登录状态替换顶栏标志，确保自动加深后仍显示为浅色。
      // 提高选择器优先级，并复用样式节点，避免重复注入。
      var style = document.getElementById('bw-dark-logo') || document.createElement('style');
      style.id = 'bw-dark-logo';
      style.textContent =
        '.unlogin-logo{background-image:url("data:image/svg+xml;base64,PHN2ZyB2ZXJzaW9uPSIxLjEiIGlkPSLlm77lsYJfMSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIiB4bWxuczp4bGluaz0iaHR0cDovL3d3dy53My5vcmcvMTk5OS94bGluayIgeD0iMHB4IiB5PSIwcHgiIHZpZXdCb3g9IjAgMCAxMDAgODEiIHN0eWxlPSJlbmFibGUtYmFja2dyb3VuZDpuZXcgMCAwIDEwMCA4MTsiIHhtbDpzcGFjZT0icHJlc2VydmUiPiA8c3R5bGUgdHlwZT0idGV4dC9jc3MiPiAuc3Qwe2ZpbGw6I0ZGRkZGRjt9IC5zdDF7ZmlsbDojRDYyQjJBO30gLnN0MntmaWxsOiNFODkyMTQ7fSAuc3Qze2ZpbGw6IzgwODA4MDt9IDwvc3R5bGU+IDx0aXRsZT5uYXZpZ2F0aW9uYmFyX3JlbGVhc2U8L3RpdGxlPiA8ZGVzYz5DcmVhdGVkIHdpdGggU2tldGNoLjwvZGVzYz4gPGcgaWQ9IlBhZ2UtMSI+IDxnIGlkPSLmnKrnmbvlvZVf6aaW6aG1IiB0cmFuc2Zvcm09InRyYW5zbGF0ZSgtMTAuMDAwMDAwLCAtMjcuMDAwMDAwKSI+IDxnIGlkPSJ0YWIiPiA8ZyBpZD0ibmF2aWdhdGlvbmJhcl9yZWxlYXNlLWNvcHkiIHRyYW5zZm9ybT0idHJhbnNsYXRlKDEwLjAwMDAwMCwgMjcuMDAwMDAwKSI+IDxnIGlkPSJHcm91cCIgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoMi41MDAwMDAsIDQuNTAwMDAwKSI+IDxwYXRoIGlkPSJTaGFwZSIgY2xhc3M9InN0MCIgZD0iTTkuMSw0OS44YzAsMTAuNCwxMy43LDE5LDMwLjQsMTljMTYuOSwwLDMwLjQtOC41LDMwLjQtMTlTNTYuMiwzMC43LDM5LjUsMzAuNyBTOS4xLDM5LjMsOS4xLDQ5LjgiLz4gPHBhdGggaWQ9IlNoYXBlXzFfIiBjbGFzcz0ic3QxIiBkPSJNNzAsMzQuN2MtMS4zLTAuNC0yLjItMC42LTEuNC0yLjJjMS40LTMuNiwxLjUtNi43LDAtOC45Yy0zLTQuMS0xMS00LTIwLjEtMC4xIGMwLDAtMi45LDEuMy0yLjItMS4xYzEuNC00LjUsMS4yLTguMy0xLTEwLjZDNDAuNCw2LjgsMjcuMywxMiwxNS45LDIzLjJDNy41LDMxLjcsMi41LDQwLjcsMi41LDQ4LjYgYzAsMTQuOCwxOS4yLDIzLjksMzcuOCwyMy45YzI0LjUsMCw0MC44LTE0LjMsNDAuOC0yNS41QzgxLDQwLjEsNzUuMSwzNi4zLDcwLDM0Ljd6IE00MC4yLDY3LjFDMjUuNCw2OC42LDEyLjQsNjEuOSwxMS40LDUyIGMtMS05LjcsMTAuMy0xOC45LDI1LjItMjAuM3MyNy44LDUuMiwyOC44LDE1LjFDNjYuNSw1Ni41LDU1LjEsNjUuNyw0MC4yLDY3LjF6Ii8+IDxwYXRoIGlkPSJTaGFwZV8yXyIgY2xhc3M9InN0MiIgZD0iTTg2LjMsNy40Yy01LjktNi41LTE0LjYtOS0yMi43LTcuM2wwLDBjLTEuOSwwLjQtMy4xLDIuMi0yLjYsNGMwLjQsMS45LDIuMiwzLjEsNCwyLjYgYzUuNy0xLjIsMTEuOSwwLjYsMTYuMiw1LjJjNC4xLDQuNyw1LjMsMTEuMSwzLjYsMTYuNmwwLDBjLTAuNiwxLjgsMC40LDMuOCwyLjIsNC40YzEuOCwwLjYsMy44LTAuNCw0LjQtMi4ybDAsMCBDOTMuOCwyMi45LDkyLjIsMTQsODYuMyw3LjQiLz4gPHBhdGggaWQ9IlNoYXBlXzNfIiBjbGFzcz0ic3QyIiBkPSJNNzcuMiwxNS43Yy0yLjktMy4yLTcuMS00LjQtMTEuMS0zLjZjLTEuNSwwLjQtMi42LDEuOS0yLjIsMy42YzAuNCwxLjUsMS45LDIuNiwzLjYsMi4yIGwwLDBjMS45LTAuNCw0LDAuMyw1LjMsMS44YzEuNCwxLjUsMS44LDMuNywxLjIsNS42bDAsMGMtMC40LDEuNSwwLjQsMy4yLDEuOSwzLjdjMS41LDAuNCwzLjItMC40LDMuNy0xLjkgQzgwLjksMjMuMSw4MC4yLDE4LjgsNzcuMiwxNS43Ii8+IDxwYXRoIGlkPSJTaGFwZV80XyIgY2xhc3M9InN0MyIgZD0iTTQxLjcsMzkuM2MtNy4xLTEuOS0xNS4xLDEuNi0xOC4yLDhzLTAuMSwxMy40LDcsMTUuOGM3LjQsMi4zLDE2LjItMS4zLDE5LjMtOC4yIEM1Mi44LDQ4LjEsNDkuMSw0MS4yLDQxLjcsMzkuM3ogTTM2LjMsNTUuNWMtMS40LDIuMi00LjUsMy4zLTYuOSwyLjJjLTIuMi0xLjEtMy0zLjctMS41LTUuOWMxLjQtMi4yLDQuNC0zLjIsNi43LTIuMiBDMzcsNTAuNiwzNy43LDUzLjIsMzYuMyw1NS41eiBNNDEsNDkuNGMtMC40LDEtMS42LDEuMy0yLjYsMWMtMC44LTAuNC0xLjItMS4zLTAuNy0yLjJjMC40LTAuOCwxLjYtMS4zLDIuNS0xIEM0MS4zLDQ3LjUsNDEuNSw0OC42LDQxLDQ5LjR6Ii8+IDwvZz4gPC9nPiA8L2c+IDwvZz4gPC9nPiA8L3N2Zz4=") !important}' +
        '#app .main-wrap .lite-topbar div.nav-left{background-image:url("data:image/png;base64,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") !important}' +
        '#app .main-wrap .lite-topbar div.nav-left.unlogin-logo{background-image:url("data:image/png;base64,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") !important}' +
        /* 关于页原图的深色文字不明显，替换为同尺寸的浅色文字版本。 */
        'html.bw-setup .lite-logo{background-image:url("data:image/png;base64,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") !important}';
      /* 每次都将深色标志样式移到主题样式之后，确保它能覆盖浅色规则。 */
      (document.head || document.documentElement).appendChild(style);

      /* 自动加深会让部分 border 变成亮线，因此深色下移除这些边框。
         卡片轮廓改用不会被加深的 box-shadow，表面颜色使用深色实色。
         顶栏半透明背景与页面底色一致，避免出现横向分界线。 */
      var lineStyle = document.getElementById('bw-dark-token') || document.createElement('style');
      lineStyle.id = 'bw-dark-token';
      lineStyle.textContent =
        ':root{--bw-page:#111111;--bw-card:#191919;--bw-rp:#131313;--bw-line:#222222;' +
        '--bw-card-active:#1F1F1F;--bw-glass:rgba(17,17,17,.72);' +
        /* 悬浮控件使用与卡片相同的实色背景，并用细边框区分页面边界。 */
        '--bw-chip:#191919;' +
        /* 悬浮控件边框与卡片边框使用相同颜色。 */
        '--bw-chip-line:#222222;' +
        /* 使用纯黑遮罩，避免浅色主题的蓝色遮罩让深色页面偏蓝。 */
        '--bw-scrim:rgba(0,0,0,.62);' +
        /* 多图微博的“+x”遮罩使用中性灰，与卡片保持足够对比，
           同时保留图片轮廓。描边使用较暗的灰色，文字保持白色。 */
        '--bw-more-veil:rgba(92,92,92,.84);' +
        '--bw-more-line:rgba(191,191,191,.35);' +
        /* 深色下使用较短、只向下的黑色投影，避免悬浮导航周围出现硬边。 */
        '--bw-chip-shadow:0 1px 4px rgba(0,0,0,.22);' +
        /* 正文统一使用 #BFBFBF，避免自动加深产生多种不一致的浅色。
           来源、计数和占位符等弱化文字保持原样。 */
        /* “编辑个人资料”按钮改用深色背景和浅色文字。 */
        '--bw-btn-neutral:#2c2c2c;--bw-btn-neutral-text:#BFBFBF;' +
        /* 悬浮导航使用略高于卡面亮度的半透明背景，并保留细边框，
           避免与页面底色融为一体。 */
        '--bw-nav-glass:rgba(32,32,32,.70);' +
        /* 悬浮控件文字与正文使用相同的浅色。 */
        '--bw-chip-text:#BFBFBF;' +
        /* 消息页入口图标在深色背景上恢复为白色。 */
        '--bw-msg-glyph:#FFFFFF;' +
        /* 二级页标题在深色背景下改用浅色。 */
        '--bw-page-title:#BFBFBF;' +
        '}' +
        '.weibo-text,.name,.f-art-tit,.cmt-wrapper .txt,.cmt-sub-txt,.weibo-rp .txt' +
        '{color:#BFBFBF !important;}' +
        /* 只降低字标明度，让文字接近正文颜色，同时保留蓝点。 */
        '#app .main-wrap .lite-topbar .nav-left{filter:brightness(.78) !important;}' +
        /* 覆盖层出现前先隐藏登录页原图，避免首帧闪烁。隐藏不会改变布局，
           覆盖层仍可按原图位置对齐。
           注意：本注释块不能以“注释结束符 + 加号”收尾，否则会把字符串转成 NaN，
           导致这条 CSS 规则失效。 */
        'div.bg-card > div[class*="top-10"] img{opacity:0 !important;}' +
        'html.bw-deep #app .lite-page-wrap .lite-page-tab{border-bottom:0 !important;}' +
        '.comment-content .lite-line{border-top:0 !important;}' +
        /* 自动加深会把透明边框显示为亮线。深色下移除这些原本不可见的边框。 */
        '#app .lite-line,#app .lite-li{border-top:0 !important;border-bottom:0 !important;}' +
        /* 表情分类的选中背景改为半透明白，避免切换分类时出现白色闪块。 */
        '#app .emotionGroups .nav li.cur{background:rgba(255,255,255,.10) !important;}' +
        /* 仅在表情面板上声明 color-scheme: dark，避免雪碧图中的部分表情变色。
           不要写到 :root，否则会关闭整页的自动加深。 */
        '#app .emotionGroups{color-scheme:dark !important;}' +
        /* 表情面板自行处理深色后，需要同时覆盖站点写死的浅色背景。
           分类栏改为透明，非当前页圆点改为半透明白；当前页圆点仍由主题脚本处理。 */
        '#app .emotionGroups .nav{background:transparent !important;}' +
        /* 只修改非当前页圆点，保留主题脚本设置的当前页颜色。 */
        '#app .emotionGroups .dots .dot:not(.cur){background:rgba(255,255,255,.10) !important;}' +
        /* 表情按下状态使用半透明白，避免深色卡片上出现亮灰色块。 */
        '#app .emotionGroups .face-wrap.m-active{background:rgba(255,255,255,.105) !important;}' +
        /* 开关子树自行处理深色，保持圆钮为白色；关闭状态使用深色轨道。 */
        '.woo-switch__main{color-scheme:dark !important;}' +
        '.woo-switch__main:not(.is-checked){background:#222222 !important;}';
      /* 保持深色变量在主题样式之后，确保覆盖顺序正确。
         两个脚本无论谁先执行，都要把 #bw-theme 放在深色变量之前。 */
      (document.head || document.documentElement).appendChild(lineStyle);
      var themeStyle = document.getElementById('bw-theme');
      if (themeStyle && themeStyle.compareDocumentPosition(lineStyle) & Node.DOCUMENT_POSITION_PRECEDING) {
        (document.head || document.documentElement).insertBefore(themeStyle, lineStyle);
      }
    } catch (e) { /* 忽略处理失败 */ }
  }

  /* DOM 已存在时立即执行；否则等待 <html> 创建。
     readystatechange 用作观察器创建失败时的备用方案。 */
  if (document.documentElement) {
    boot();
  } else {
    try {
      var mo = new MutationObserver(function () {
        if (document.documentElement) { mo.disconnect(); boot(); }
      });
      mo.observe(document, { childList: true });
    } catch (e) { /* 忽略处理失败 */ }
    document.addEventListener('readystatechange', function () { boot(); });
  }
  if (window.__bwDarkScan) window.__bwDarkScan();
})();
