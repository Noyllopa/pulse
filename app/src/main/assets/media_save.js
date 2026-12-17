/**
 * pulse 的长按手势，仅在专门观看单条视频的场景生效，循环短片与真视频两类分别处理。
 *
 * live 图 / 动图：长按从头重播（live 图只自动播放一遍；动图是 gif 转出的 mp4，同样没有
 * 可拖动的进度）。真视频：按住不放以 2x 播放，松手立即恢复原倍速。倍速只在长按期间生效，
 * 不做 2x/1x 开关切换，松手后恢复按住之前的倍速（站点或用户设置的 1.5x 同样恢复）。
 *
 * 生效场景：`.pswp`（全屏看图器）、`.mwb-layer`（站点的视频浮层）以及 HTML5 全屏播放器
 * （`:fullscreen`）。信息流里的内联视频不启用长按加速，避免阅读时误触。
 *
 * 三类视频的判据统一在 clip_kind.js（直链标记 livephoto= / label=gif_mp4，其余按真视频），
 * 这里不再自行匹配字符串，也不按播放时长推断。
 */
(function () {
  if (!document.documentElement) return;
  /* 注入会在 onPageStarted 与 onPageFinished 各执行一次，缺少此守卫会注册两套监听：
     一次按下被处理两遍，倍速刚按下又立即恢复，表现为无反应 */
  if (window.__bwMediaReady) return;
  window.__bwMediaReady = true;

  var FAST = 2;
  var HOLD_MS = 450;      // 长按判定,与平台 contextmenu 的触发时机一致
  var MOVE_SLOP = 16;     // 超过这个位移就不算"按住":交给拖动快进与页面滚动处理
  var BADGE_MS = 900;     // 提示胶囊露多久(按住期间也会自己收起)
  var BADGE_TOP = 0.22;   // 竖向位置:视口高度的这个比例处,即页面中上部
  var hold = null;        // {v, id, x, y, back, timer}
  var badge = null, badgeTimer = null;

  /* 全屏时只有 :fullscreen 子树会被渲染，挂载在 <html> 上的节点不会显示，
     因此提示条需要挂载到全屏宿主内部（与 swipe_seek.js 的 #bw-scrub 相同的问题） */
  function badgeHost() {
    return document.fullscreenElement || document.webkitFullscreenElement ||
      document.documentElement;
  }

  /** 位于页面中上部（横向居中、竖向约 1/5 屏高），不遮挡进度条，也不覆盖画面正中；
      短暂显示后自动隐藏，按住不放时也会隐藏，提示只显示一次，不表示当前状态。 */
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

  /** 场景判据：看图器 / 站点视频浮层 / HTML5 全屏播放器内部。
      全屏通过 fullscreenElement.contains 判断，不使用 :fullscreen 伪类，
      选择器不支持时 closest() 会抛出 SyntaxError 并中断整个监听 */
  function scopeVideo(t) {
    if (!t || !t.closest) return null;
    var v = t.tagName === 'VIDEO' ? t : t.closest('video');
    if (!v) return null;
    var fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (!(v.closest('.pswp') || v.closest('.mwb-layer') || (fsEl && fsEl.contains(v)))) return null;
    return v;
  }

  /* 统一判据：live / gif / video / unknown。分类未定时（直链未到、元数据未到）
     按非真视频处理，不启用长按加速、不重播，元数据到达后自动归入对应分类。 */
  function clipKind(v) {
    return window.BwClip && window.BwClip.kindOf ? window.BwClip.kindOf(v) : 'video';
  }

  function enterFast() {
    if (!hold) return;
    var v = hold.v;
    if (!v.isConnected) { hold = null; return; }
    hold.back = v.playbackRate || 1;         // 松手还回这里,不写死 1
    try {
      v.playbackRate = FAST;
    } catch (e) { /* ignore */ }
    showBadge('2× 倍速');
  }

  /** 松手或手指移出判定半径时调用此函数：仅在已进入倍速时恢复原速并显示提示 */
  function leaveHold() {
    if (!hold) return;
    var v = hold.v, back = hold.back;
    clearTimeout(hold.timer);
    hold = null;
    if (back == null) return;                // 还没进倍速就抬了手:短按,什么都不做
    try {
      v.playbackRate = back;
    } catch (e) { /* ignore */ }
    showBadge(back === 1 ? '1× 原速' : back + '× 原速');
  }

  document.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (hold) leaveHold();                   // 上一根手指还没抬起就按新的:先还原
    var v = scopeVideo(e.target);
    if (!v || clipKind(v) !== 'video') return;   // live 图/动图仍交给 contextmenu 的重播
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

  /* 抬起事件需要绑定在 window 上，手指滑出播放器甚至浮层外再松开时也能恢复原速。
     多指操作时 window 会收到每次手指抬起事件，只处理发起长按的那根手指（pointerId），
     避免其它手指先抬起导致倍速提前恢复。 */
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
    e.preventDefault();                       // 挡掉原生"保存/复制链接"那层菜单
    var k = clipKind(v);
    if (k !== 'live' && k !== 'gif') return;  // 真视频的长按由上面的按下状态机处理
    // 重播效果本身可见，不再叠加提示条
    try {
      v.currentTime = 0;
      v.play();
    } catch (err) { /* ignore */ }
  }, true);
})();
