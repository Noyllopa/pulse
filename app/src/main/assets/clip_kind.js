/**
 * 统一区分视频、动图和 live 图，其他脚本通过 BwClip.kindOf 获取结果。
 *
 * 站点都用 <video> 展示这三类内容，因此需要根据直链和加载状态判断：
 * - live：直链包含 livephoto=。
 * - gif：直链包含 label=gif_mp4。
 * - video：元数据已加载（readyState >= 1），且没有以上标记。
 * - unknown：直链为空或只有 blob:，且元数据尚未加载。
 *
 * 类型未知时不显示控件，避免控件先出现又消失。元数据加载后，没有动图标记的内容
 * 一律按视频处理，不根据时长判断，以免短视频被误认为动图。
 *
 * 如果循环短片只有 blob: 或空直链，data-* 中也没有原始地址，它可能被识别为视频。
 * 此时只会多显示一条控件，不会漏掉视频控件。
 */
(function () {
  if (!document.documentElement) return;
  if (window.__bwClipKindReady) return;
  window.__bwClipKindReady = true;

  /* 直链可能不在 currentSrc 中，也可能已被替换为 blob:。
     按优先级检查常见字段，尽量找回 livephoto= 或 gif_mp4 标记。 */
  function candidates(v) {
    var out = [];
    function push(x) { if (x && out.indexOf(x) < 0) out.push(String(x)); }
    push(v.currentSrc);
    push(v.src);
    if (v.getAttribute) {
      push(v.getAttribute('src'));
      push(v.getAttribute('data-src'));
      push(v.getAttribute('data-url'));
      push(v.getAttribute('data-original'));
    }
    if (v.querySelectorAll) {
      var so = v.querySelectorAll('source');
      for (var i = 0; i < so.length; i++) {
        push(so[i].src);
        push(so[i].getAttribute('src'));
      }
    }
    return out;
  }

  function marker(v) {
    var c = candidates(v);
    for (var i = 0; i < c.length; i++) {
      if (/livephoto=/i.test(c[i])) return 'live';
      if (/label=gif_mp4/i.test(c[i])) return 'gif';
    }
    return '';
  }

  function kindOf(v) {
    if (!v) return 'unknown';
    /* 同一元素同一地址与加载阶段会被进度条、长按和扫描反复查询，结果一致时直接复用 */
    var key = (v.currentSrc || '') + '\n' + (v.src || '') + '\n'
      + (v.getAttribute ? (v.getAttribute('src') || '') : '') + '\n'
      + (v.getAttribute ? (v.getAttribute('data-src') || '') : '') + '\n'
      + (v.getAttribute ? (v.getAttribute('data-url') || '') : '') + '\n'
      + (v.getAttribute ? (v.getAttribute('data-original') || '') : '') + '\n'
      + (v.readyState >= 1 ? '1' : '0');
    if (v.children && v.children.length) {
      var s0 = v.querySelector('source');
      if (s0) key += '|' + (s0.src || s0.getAttribute('src') || '');
    }
    if (v.__bwClipCacheKey === key && v.__bwClipCacheVal) return v.__bwClipCacheVal;
    var m = marker(v), result;
    if (m) {
      result = m;
    } else if (v.readyState >= 1) {
      result = 'video';
    } else if (v.__bwClipKind === 'live' || v.__bwClipKind === 'gif') {
      result = v.__bwClipKind;
    } else {
      result = 'unknown';
    }
    v.__bwClipKind = result;
    v.__bwClipCacheKey = key;
    v.__bwClipCacheVal = result;
    return result;
  }

  window.BwClip = {
    kindOf: kindOf,
    isLoop: function (v) { var k = kindOf(v); return k === 'live' || k === 'gif'; }
  };
})();
