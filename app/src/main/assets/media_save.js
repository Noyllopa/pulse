/**
 * 在单条视频观看场景中处理长按手势。
 *
 * - live 图和动图：长按后从头重播。
 * - 普通视频：按住后以 2 倍速播放，松手后恢复之前的倍速。
 *
 * 仅在看图器（.pswp）、视频浮层（.mwb-layer）和 HTML5 全屏播放器中生效。
 * 信息流中的视频不启用长按加速，以免误触。媒体类型统一由 clip_kind.js 判断。
 */
(function () {
  if (!document.documentElement) return;
  /* 脚本会在页面开始和结束加载时各注入一次。这里防止重复注册监听。 */
  if (window.__bwMediaReady) return;
  window.__bwMediaReady = true;

  var FAST = 2;
  var HOLD_MS = 450;      // 长按判定时间，与平台 contextmenu 的触发时机一致
  var MOVE_SLOP = 16;     // 移动超过此距离后，交给拖动快进或页面滚动处理
  var BADGE_MS = 900;     // 提示的显示时长，按住期间也会自动收起
  var BADGE_TOP = 0.22;   // 提示的纵向位置，按视口高度的比例计算
  var hold = null;        // {v, id, x, y, back, timer}
  var badge = null, badgeTimer = null;

  /* 全屏时只显示 :fullscreen 子树，因此提示要放进全屏宿主。 */
  function badgeHost() {
    return document.fullscreenElement || document.webkitFullscreenElement ||
      document.documentElement;
  }

  /** 在页面中上部短暂显示提示，不遮挡进度条和画面中心。 */
  function showBadge(text) {
    var parent = badgeHost();
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'bw-rate';
    }
    if (!badge.isConnected || badge.parentElement !== parent) parent.appendChild(badge);
    badge.textContent = text;
    badge.style.left = Math.round(window.innerWidth / 2) + 'px';
    badge.style.top = Math.round((window.innerHeight || 0) * BADGE_TOP) + 'px';
    badge.classList.add('on');
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(function () { badge.classList.remove('on'); }, BADGE_MS);
  }

  /** 只处理看图器、视频浮层和全屏播放器中的视频。
      用 fullscreenElement.contains 判断全屏，避免不支持的伪类导致 closest() 报错。 */
  function scopeVideo(t) {
    if (!t || !t.closest) return null;
    var v = t.tagName === 'VIDEO' ? t : t.closest('video');
    if (!v) return null;
    var fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (!(v.closest('.pswp') || v.closest('.mwb-layer') || (fsEl && fsEl.contains(v)))) return null;
    return v;
  }

  /* 类型尚未确定时不启用长按加速或重播，等元数据加载后再判断。 */
  function clipKind(v) {
    return window.BwClip && window.BwClip.kindOf ? window.BwClip.kindOf(v) : 'video';
  }

  function enterFast() {
    if (!hold) return;
    var v = hold.v;
    if (!v.isConnected) { hold = null; return; }
    hold.back = v.playbackRate || 1;         // 松手后恢复之前的倍速，不固定为 1
    try {
      v.playbackRate = FAST;
    } catch (e) { /* 忽略设置失败 */ }
    showBadge('2× 倍速');
  }

  /** 松手或移动超限时，恢复已经修改的倍速并显示提示。 */
  function leaveHold() {
    if (!hold) return;
    var v = hold.v, back = hold.back;
    clearTimeout(hold.timer);
    hold = null;
    if (back == null) return;                // 尚未进入倍速，说明只是短按，无需处理
    try {
      v.playbackRate = back;
    } catch (e) { /* 忽略设置失败 */ }
    showBadge(back === 1 ? '1× 原速' : back + '× 原速');
  }

  document.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (hold) leaveHold();                   // 新手指按下前，先结束上一次长按
    var v = scopeVideo(e.target);
    if (!v || clipKind(v) !== 'video') return;   // live 图和动图交给 contextmenu 处理重播
    hold = {
      v: v, id: e.pointerId, x: e.clientX, y: e.clientY, back: null,
      timer: setTimeout(enterFast, HOLD_MS)
    };
  }, true);

  document.addEventListener('pointermove', function (e) {
    if (!hold || (e.pointerId != null && e.pointerId !== hold.id)) return;
    if (Math.abs(e.clientX - hold.x) > MOVE_SLOP || Math.abs(e.clientY - hold.y) > MOVE_SLOP) {
      leaveHold();
    }
  }, true);

  /* 在 window 上监听抬起事件，确保手指移出播放器后仍能恢复倍速。
     多指操作时只处理发起长按的手指，避免其他手指提前结束加速。 */
  function endHold(e) {
    if (!hold) return;
    if (e && e.pointerId != null && e.pointerId !== hold.id) return;
    leaveHold();
  }
  window.addEventListener('pointerup', endHold, true);
  window.addEventListener('pointercancel', endHold, true);

  document.addEventListener('contextmenu', function (e) {
    var v = scopeVideo(e.target);
    if (!v) return;
    e.preventDefault();                       // 屏蔽原生的保存和复制链接菜单
    var k = clipKind(v);
    if (k !== 'live' && k !== 'gif') return;  // 普通视频的长按由上面的逻辑处理
    // 重播效果已经很明显，不再显示提示
    try {
      v.currentTime = 0;
      v.play();
    } catch (err) { /* 忽略设置失败 */ }
  }, true);
})();
