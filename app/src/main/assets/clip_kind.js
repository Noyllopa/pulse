/**
 * 统一判断“真视频 / 动图 / live 图”。
 *
 * 站点把三种内容都渲染成 <video>。此前多处各写一份判据：swipe_seek 依据 livephoto= 与
 * gif_mp4，media_save 只依据 livephoto=；看图器手势还额外按 duration<10s 推断循环短片，
 * 这会把 10 秒内的真视频也误判为动图。现在只保留这一处判定，其它脚本统一调用 BwClip.kindOf。
 *
 * 判据：
 *   live   : 直链含 livephoto=      —— 实测，站点固定写法
 *   gif    : 直链含 label=gif_mp4   —— 实测，gif 转出的 mp4
 *   video  : 元数据已到达（readyState>=1）且直链上没有上述两个标记 —— 推断
 *   unknown: 首帧尚未拿到直链（空 src / 只有 blob:）且元数据未到达
 *
 * 判定原则：unknown 一律不创建控件条，避免动图先出现控件条再收回；
 * 元数据到达且没有 loop 标记时按真视频处理，不为了避开循环短片让真视频缺少进度条。
 * 不按播放时长判断：任何时长的真视频都按视频处理，10 秒以内同样如此。
 *
 * 边界情况（推断，非实测）：只有 blob:/空直链、且 data-* 也无法获取原始直链的循环短片，
 * 元数据到达后会按真视频处理，误判结果是多一条控件条，不会出现反向漏判。
 */
(function () {
  if (!document.documentElement) return;
  if (window.__bwClipKindReady) return;
  window.__bwClipKindReady = true;

  /* 直链不一定在 currentSrc 上：首帧为空，或已被站点替换为 blob:。
     按优先级收集候选字段；data-src / data-url / data-original 是推断出的常见位置，
     存在时用于找回 livephoto= / gif_mp4 标记。 */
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
    var m = marker(v);
    if (m) { v.__bwClipKind = m; return m; }
    /* 元数据未到达前不判定为视频：src 可能被改为 blob:，或补上 gif_mp4 参数。
       提前判定会让控件条先出现再收回。readyState>=1 表示元数据或首帧已就绪。 */
    if (v.readyState >= 1) { v.__bwClipKind = 'video'; return 'video'; }
    /* 此前出现过 loop 标记、之后直链被替换为 blob: 的情况，沿用已有标记 */
    if (v.__bwClipKind === 'live' || v.__bwClipKind === 'gif') return v.__bwClipKind;
    return 'unknown';
  }

  window.BwClip = {
    kindOf: kindOf,
    isLoop: function (v) { var k = kindOf(v); return k === 'live' || k === 'gif'; }
  };
})();
