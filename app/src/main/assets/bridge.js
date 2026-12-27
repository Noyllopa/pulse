/**
 * 统一处理页面对原生功能的调用。
 *
 * 页面通过 window.BwNative.xxx(...) 调用原生功能：
 * - 新版 WebView 使用 window.BwBridge，将方法和参数编码为 JSON 数组后发送。
 *   原生收到消息后，会校验页面来源和主框架。
 * - 旧版 WebView 使用 addJavascriptInterface 注入 window.BwNative，无需再次包装。
 *
 * 第三方页面不会注入 BwBridge。此时也不创建占位对象，让页面使用自己的降级方案。
 */
(function () {
  if (window.BwNative || !window.BwBridge) return;

  var METHODS = ['toast', 'mediaMenu', 'setVideoAspect', 'needLogin', 'requestLogin',
    'setGroupDrop', 'setGalleryOpen', 'setMediaBars', 'setEditorOpen', 'setPanelGesture'];

  var api = {};
  METHODS.forEach(function (name) {
    api[name] = function () {
      var args = [name];
      for (var i = 0; i < arguments.length; i++) args.push(arguments[i]);
      try { window.BwBridge.postMessage(JSON.stringify(args)); } catch (e) { /* 忽略发送失败 */ }
    };
  });
  window.BwNative = api;
})();