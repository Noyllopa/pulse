/**
 * 向原生能力发起调用的统一入口。
 *
 * 页面脚本统一调用 window.BwNative.xxx(...)，由这里转发给原生：
 *  - 新 WebView：原生通过 addWebMessageListener 注册了带来源白名单的对象
 *    （window.BwBridge），这里把调用编码为 JSON 数组 ["方法名", 参数…] 发送。
 *    来源与是否为主框架由原生在每次收到消息时校验。
 *  - 旧 WebView（不支持 WEB_MESSAGE_LISTENER）：原生退回 addJavascriptInterface，
 *    window.BwNative 就是原生注入的接口对象，这里不做处理。
 *
 * 两者都不存在时（第三方页面不会注入 BwBridge）不创建占位对象：
 * 页面脚本会检查 window.BwNative 是否存在，缺失时使用自身的降级分支。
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
      try { window.BwBridge.postMessage(JSON.stringify(args)); } catch (e) { /* ignore */ }
    };
  });
  window.BwNative = api;
})();