'use strict';

function sourceFunction(source, name) {
  const start = source.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('Missing source function: ' + name);
  let i = source.indexOf('{', start) + 1, depth = 1;
  while (depth && i < source.length) {
    if (source[i] === '{') depth++;
    if (source[i] === '}') depth--;
    i++;
  }
  return source.slice(start, i);
}

function equal(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(label + ': expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
  }
}

function clock() {
  let next = 1;
  const pending = new Map();
  return {
    setTimeout(fn) { const id = next++; pending.set(id, fn); return id; },
    clearTimeout(id) { pending.delete(id); },
    tick() { const jobs = [...pending]; pending.clear(); jobs.forEach(([, fn]) => fn()); },
    get size() { return pending.size; }
  };
}

const makeDocument = () => document.implementation.createHTMLDocument('fixture');

async function runRegression() {
  const names = ['nav', 'theme', 'dark_fix', 'clip_kind', 'swipe_seek', 'media_save', 'bridge'];
  const sources = Object.fromEntries(await Promise.all(names.map(async name => [name, await (await fetch('/assets/' + name + '.js')).text()])));
  const results = [];
  async function test(name, fn) {
    try { await fn(); results.push({name, passed: true}); }
    catch (error) { results.push({name, passed: false, error: error.message}); }
  }
  const nav = sources.nav;
  const nf = name => sourceFunction(nav, name);
  const media = sources.swipe_seek;
  const mf = name => sourceFunction(media, name);
  const galleryFunctions = ['pad', 'fmt', 'speedLabel', 'rateText', 'mountSpeed', 'paintSpeed',
    'clipKind', 'canSeek', 'liveRoot', 'galVideo', 'buildGalBar', 'wireGalBar', 'syncGalBar', 'watchGalleryGlobals'];
  function buildGallery(d, w) {
    return new Function('document', 'window', 'innerWidth',
      'var RATES=[0.5,0.75,1,1.25,1.5,2],galCur=null;' + galleryFunctions.map(mf).join('\n') +
      ';return buildGalBar;')(d, w, 320);
  }
  function makeClip() {
    const w = {};
    new Function('window', 'document', sources.clip_kind)(w, document);
    return w.BwClip;
  }

  await test('登录复查更新缓存，已登录的我的入口不重新登录', async () => {
    let logins = 0, clicks = 0, requests = 0;
    const time = clock();
    const responses = [{data: {login: false}}, {data: {login: true, uid: 'TEST_UID'}}];
    const api = new Function('window', 'document', 'location', 'fetch', 'setTimeout',
      'var cfg=null,cfgRequested=false;' + ['profileUrl', 'loadConfig', 'goLogin', 'act'].map(nf).join('\n') +
      ';return {loadConfig,act};')(
      {BwNative: {requestLogin() { logins++; }}}, {querySelector() { return {click() { clicks++; }}; }},
      {hostname: 'm.weibo.cn', pathname: '/'}, () => Promise.resolve({json: () => Promise.resolve(responses[requests++])}), time.setTimeout);
    await new Promise(resolve => api.loadConfig(resolve));
    time.tick();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    api.act('me');
    equal({requests, logins, clicks}, {requests: 2, logins: 0, clicks: 1}, '复查后的导航');
  });

  await test('表情旧检查不得打断新手势', () => {
    const d = makeDocument(), time = clock();
    d.body.innerHTML = '<div id="app"><div class="emotionGroups"><div class="touchArea"></div></div></div>';
    let flips = 0;
    const vm = {init() {}, emotionPages: [{cur: true, deltaX: 0}, {cur: true, deltaX: 300}], pageIndex: 0,
      nextIndex: 1, prevIndex: 1, pageWidth: 300, dragging: false, goNext() { flips++; }, goPrev() { flips++; }};
    d.querySelector('.touchArea').__vue__ = vm;
    const guard = nav.slice(nav.indexOf('(function () {', nav.indexOf('/* ===== 表情面板卡死守卫')));
    new Function('window', 'document', 'setTimeout', 'clearTimeout', guard)({}, d, time.setTimeout, time.clearTimeout);
    d.dispatchEvent(new Event('touchend'));
    d.dispatchEvent(new Event('pointerdown'));
    d.dispatchEvent(new Event('touchstart'));
    vm.dragging = true;
    vm.emotionPages[0].deltaX = -150;
    time.tick();
    equal({dragging: vm.dragging, flips}, {dragging: true, flips: 0}, '新手势仍由手指控制');
    d.dispatchEvent(new Event('touchcancel'));
    time.tick();
    equal({dragging: vm.dragging, flips}, {dragging: false, flips: 1}, '真正取消仍能完成收尾');
  });

  for (const cancel of [false, true]) await test('搜索锚点恢复' + (cancel ? '中断' : '完成') + '后仍可记住新位置', () => {
    const d = makeDocument(), time = clock();
    const card = d.createElement('div'); card.className = 'card9'; d.body.appendChild(card);
    card.__vue__ = {item: {id: 'A'}};
    card.getBoundingClientRect = () => ({top: 200, height: 200});
    const w = {pageYOffset: 1000, innerHeight: 800, scrollBy() {}};
    const loc = {pathname: '/search', search: '?containerid=test'};
    const listenerStart = nav.lastIndexOf("document.addEventListener('touchstart'",
      nav.indexOf('if (anchorActive || isListRoute(location.pathname)) { anchorRun++'));
    const listener = nav.slice(listenerStart,
      nav.indexOf("document.addEventListener('click', function (e) {", listenerStart));
    const body = nav.slice(nav.indexOf("var LIST_PATH = '/search'"), nav.indexOf('function refresh()')) +
      'var lastRoute=location.pathname+location.search,lastY=0,scrollHide=false;' + nf('routeChanged') + listener +
      'return {note:noteListAnchor,restore:restoreListAnchor,route:routeChanged,get:()=>listAnchor};';
    const realRaf = window.requestAnimationFrame, realNow = Date.now;
    let now = realNow();
    window.requestAnimationFrame = fn => time.setTimeout(fn);
    Date.now = () => now;
    try {
      const api = new Function('window', 'document', 'location', 'setTimeout', body)(w, d, loc, time.setTimeout);
      api.note(); loc.pathname = '/status/1'; loc.search = ''; api.route();
      loc.pathname = '/search'; loc.search = '?containerid=test'; api.route(); api.restore();
      if (cancel) {
        d.dispatchEvent(new Event('touchstart'));
      } else {
        now += 7000;             // 让自动恢复流程超时结束
        time.tick();
      }
      for (let i = 0; i < 5; i++) time.tick();
      w.pageYOffset = 2500; card.__vue__.item.id = 'B'; api.note();
      equal({id: api.get().id, y: api.get().y}, {id: 'B', y: 2500}, '后续浏览位置');
    } finally {
      window.requestAnimationFrame = realRaf;
      Date.now = realNow;
    }
  });

  await test('深处双列前插保序并保持原卡位置，重复排布不漂移', () => {
    const frame = document.createElement('iframe'); document.body.appendChild(frame);
    try {
      const d = frame.contentDocument, w = frame.contentWindow; d.body.style.margin = '0';
      const wrap = d.createElement('div');
      wrap.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:2px;padding-top:1000px;padding-bottom:5000px';
      d.body.appendChild(wrap);
      const items = Object.fromEntries(['P', 'Q', 'A', 'B'].map(id => [id, {id, hei: 50, __bwHalf: 1}]));
      const cards = {};
      function add(id, prepend) {
        const el = d.createElement('div'); el.textContent = id; el.style.height = '100px'; cards[id] = el;
        if (prepend) wrap.insertBefore(el, wrap.firstChild); else wrap.appendChild(el);
      }
      add('A'); add('B');
      const vm = {padding_top: 1000, last_scrolltop: 1000, list_cur: [items.A, items.B], list_all: [{id: 'earlier'}, items.P, items.Q, items.A, items.B]};
      const st = {ourPad: 1000, nodeInfo: new Map(), stFresh: false};
      const layout = new Function('window', 'document',
        'var MASON_UNIT=2,REF_TOP_SLACK=160,REF_SCROLL_SLACK=120,REF_TTL=600000,contMem=null,placeMem=new Map(),placePad=null,PLACE_MAX=400,LOAD_AHEAD=10;' +
        'function syncHeiUnits(){}function setPadBottom(el,v){el.style.paddingBottom=v+"px";}' +
        ['domPlacement', 'cardKeyAt', 'refCard', 'layoutPinned'].map(nf).join('\n') + ';return layoutPinned;')(w, d);
      layout(wrap, st, vm); w.scrollTo(0, 1000);
      add('Q', true); add('P', true); vm.list_cur = [items.P, items.Q, items.A, items.B];
      for (let i = 0; i < 3; i++) {
        layout(wrap, st, vm);
        const top = id => cards[id].getBoundingClientRect().top + w.scrollY;
        equal([top('P'), top('Q'), top('A'), top('B')], [900, 900, 1000, 1000], '文档坐标');
        equal(cards.P.style.gridColumn === cards.Q.style.gridColumn, false, '前插分布在两列');
      }
    } finally { frame.remove(); }
  });

  for (const initialTop of [true, false]) await test('手动降画质保留：初始' + (initialTop ? '最高档' : '低档'), () => {
    let key = initialTop ? 'high' : 'low', promotions = 0;
    const root = {querySelector() { return {currentSrc: key}; }};
    const ctl = {btn: {options_: {qualityList: [{src: 'low'}, {src: 'high'}]}}};
    const host = {closest() { return root; }};
    const raise = new Function('playerOf', 'qualityCtl', 'readQuality', 'applyQuality', 'markQuality', 'setTimeout',
      'var Q_TRIES=5,Q_EVERY=400;' + mf('raiseQuality') + ';return raiseQuality;')(
      () => ({}), () => ctl, () => key === 'high' ? {top: null, atTop: true} : {top: {opt: {src: 'high'}}, atTop: false},
      () => { promotions++; key = 'high'; }, () => {}, () => {});
    raise(host); const initialPromotions = promotions; key = 'low'; raise(host);
    equal([key, promotions - initialPromotions], ['low', 0], '手动选择不被自动覆盖');
  });

  await test('图库全屏按钮在发起请求前上报当前视频比例', () => {
    const d = makeDocument(), p = d.createElement('div'); p.className = 'pswp'; d.body.appendChild(p);
    p.getBoundingClientRect = () => ({left: 0, top: 0, right: 320, bottom: 700, width: 320, height: 700});
    const events = []; p.requestFullscreen = () => events.push('fullscreen');
    const vid = d.createElement('video'); p.appendChild(vid);
    Object.defineProperty(vid, 'duration', {value: 120});
    Object.defineProperty(vid, 'videoWidth', {value: 720}); Object.defineProperty(vid, 'videoHeight', {value: 1280});
    vid.getBoundingClientRect = () => ({left: 0, right: 320, width: 320, bottom: 650, height: 500});
    const w = {addEventListener() {}, BwNative: {setVideoAspect(a, b) { events.push([a, b]); }}};
    const build = buildGallery(d, w);
    build(); d.querySelector('.vjs-fullscreen-control').click();
    equal(events, [[720, 1280], 'fullscreen'], '全屏请求顺序');
  });

  for (const early of [false, true]) await test('主题在深色令牌' + (early ? '早于head' : '正常位于head') + '时幂等注入', () => {
    const d = makeDocument(), token = d.createElement('style'); token.id = 'bw-dark-token';
    if (early) {
      d.head.remove(); d.documentElement.insertBefore(token, d.body);
      const head = d.createElement('head'); d.documentElement.insertBefore(head, d.body);
    } else d.head.appendChild(token);
    const apply = new Function('document', 'CSS', 'Node', sourceFunction(sources.theme, 'apply') + ';return apply;')(d, ':root{--test:1}', Node);
    for (let i = 0; i < 2; i++) {
      apply(); const style = d.getElementById('bw-theme');
      equal(style.textContent, ':root{--test:1}', '基础主题写入');
      equal(!!(style.compareDocumentPosition(token) & Node.DOCUMENT_POSITION_FOLLOWING), true, '深色令牌在后');
    }
  });

  await test('已切换src的图片不接受过期异步结果', () => {
    const d = makeDocument(), img = d.createElement('img'); d.body.appendChild(img);
    const pending = [];
    const fix = new Function('badge', 'bigEnough', 'isAvatar', sourceFunction(sources.dark_fix, 'fixImg') + ';return fixImg;')(
      (url, apply) => pending.push({url, apply}), () => true, () => false);
    img.src = location.origin + '/a.png'; fix(img);
    img.src = location.origin + '/b.png'; fix(img);
    pending[1].apply('data:image/png;base64,Qg=='); pending[0].apply('data:image/png;base64,QQ==');
    equal(img.src, 'data:image/png;base64,Qg==', '新图片保持不变');
  });

  await test('图片换源后尚未扫描，也拒绝旧结果', () => {
    const d = makeDocument(), img = d.createElement('img'); d.body.appendChild(img);
    let complete;
    const fix = new Function('badge', 'bigEnough', 'isAvatar', sourceFunction(sources.dark_fix, 'fixImg') + ';return fixImg;')(
      (url, apply) => { complete = apply; }, () => true, () => false);
    img.src = location.origin + '/a.png'; fix(img);
    img.src = location.origin + '/b.png'; complete('data:image/png;base64,QQ==');
    equal(img.src, location.origin + '/b.png', '新资源身份');
  });

  for (const changed of [false, true]) await test('底图' + (changed ? '换过之后重新处理' : '异步结果只写在原底图上'), () => {
    const d = makeDocument(), el = d.createElement('div'); d.body.appendChild(el);
    const a = location.origin + '/a.png', b = location.origin + '/b.png';
    let bgUrl = a, calls = 0, pending = null;
    const fix = new Function('badge', 'bigEnough', 'isAvatar', 'getComputedStyle', 'location',
      sourceFunction(sources.dark_fix, 'fixBg') + ';return fixBg;')(
      (url, apply) => { calls++; pending = apply; }, () => true, () => false,
      () => ({backgroundImage: 'url("' + bgUrl + '")'}), {href: location.origin + '/'});
    fix(el);
    bgUrl = b;
    if (changed) { fix(el); equal(calls, 2, '新底图仍被处理'); }
    else { pending('data:image/png;base64,QQ=='); equal(el.style.backgroundImage, '', '旧结果不覆盖新底图'); }
  });

  await test('桥 shim 把每次调用编成 [方法名, 参数…] 交给消息通道', () => {
    const sent = [], w = {BwBridge: {postMessage(s) { sent.push(s); }}};
    new Function('window', sources.bridge)(w);
    w.BwNative.toast('请先登录微博');
    w.BwNative.setGalleryOpen(true);
    w.BwNative.setPanelGesture(12, 340, 300, 120);
    w.BwNative.requestLogin();
    equal(sent, ['["toast","请先登录微博"]', '["setGalleryOpen",true]',
      '["setPanelGesture",12,340,300,120]', '["requestLogin"]'], '上行报文');
  });

  await test('原生桥已在时 shim 不接管，没有通道时也不造空桥', () => {
    const sent = [];
    const legacy = {toast() { sent.push('native'); }};
    const w1 = {BwNative: legacy, BwBridge: {postMessage(s) { sent.push(s); }}};
    new Function('window', sources.bridge)(w1);
    w1.BwNative.toast('x');
    equal([w1.BwNative === legacy, sent], [true, ['native']], '老 WebView 上的真桥');
    const w2 = {};
    new Function('window', sources.bridge)(w2);
    equal(typeof w2.BwNative, 'undefined', '第三方页面上不留可调用的壳');
  });

  await test('新文档没有表情面板时也会通知原生清除旧的排除区', () => {
    const sent = [], init = nav.match(/var lastPanelRect = ([^;]+);/);
    const native = {setPanelGesture(x, y, w, h) { sent.push([x, y, w, h]); }};
    const make = d => new Function('document', 'window', 'BwNative',
      'var lastPanelRect = ' + init[1] + ';' + nf('syncPanelGesture') + ';return syncPanelGesture;')(
      d, {BwNative: native}, native);
    const d1 = makeDocument();
    d1.body.innerHTML = '<div id="app"><div class="emotionGroups"></div></div>';
    const g = d1.querySelector('.emotionGroups');
    g.getBoundingClientRect = () => ({left: 10, top: 300, width: 100, height: 200});
    make(d1)();
    make(makeDocument())();
    equal(sent, [[10, 300, 100, 200], [0, 0, 0, 0]], '先报矩形再清除');
  });

  await test('图库翻到预加载的下一段视频时沿用已选倍速', () => {
    const d = makeDocument(), p = d.createElement('div');
    p.className = 'pswp pswp--open';
    d.body.appendChild(p);
    p.getBoundingClientRect = () => ({left: 0, top: 0, right: 320, bottom: 700, width: 320, height: 700});
    const a = d.createElement('video'), b = d.createElement('video');
    p.appendChild(a); p.appendChild(b);
    let aOn = true;
    const on = () => ({left: 0, top: 0, right: 320, bottom: 400, width: 320, height: 400});
    const off = () => ({left: 9000, top: 0, right: 9320, bottom: 400, width: 320, height: 400});
    a.getBoundingClientRect = () => aOn ? on() : off();
    b.getBoundingClientRect = () => aOn ? off() : on();
    const build = buildGallery(d, {addEventListener() {}, __bwSpeedPref: 2});
    build();
    aOn = false;
    build();
    equal([b.playbackRate], [2], 'B 继承 2×');
  });

  /* 为图库关闭流程提供可控的定时器、地址和页面节点，验证旧操作不会影响后来打开的内容。 */
  function galleryCloseScope(d, loc, time) {
    return new Function('document', 'location', 'setTimeout', 'clearTimeout',
      'var CLOSE_RETRY=[0];' +
      'var galleryGen=0,galleryClassOpen=false,galleryClassKey="",galleryAnimIn=false,' +
      'galleryEverSettled=false,closeTimers=[],dismissed=0;' +
      'var galleryPass={used:false,block:0};' +
      ['cancelCloseTimers', 'closeTimeout', 'galleryKey', 'gallerySlideKey', 'noteGalleryOpen',
        'galleryIntentAlive', 'galleryPassThrough', 'galleryPassThroughEnd',
        'closeGallery'].map(nf).join('\n') +
      ';function pswpOpen(){var el=document.querySelector(".pswp");' +
      'return !!(el&&el.className.indexOf("pswp--open")>=0&&el.style.display!=="none");}' +
      ';function dismissGallery(){dismissed++;}' +
      ';return {closeGallery:closeGallery,note:noteGalleryOpen,alive:galleryIntentAlive,' +
      'gen:function(){return galleryGen},pending:function(){return closeTimers.length},' +
      'dismissed:function(){return dismissed}};')(d, loc, time.setTimeout, time.clearTimeout);
  }

  await test('上一张图的关闭重试链不会关掉刚点开的下一张', () => {
    const d = makeDocument(), p = d.createElement('div');
    p.className = 'pswp pswp--open pswp--animated-in';
    p.style.display = 'block';
    const btn = d.createElement('div');
    btn.className = 'pswp__button--close';
    p.appendChild(btn);
    d.body.appendChild(p);
    let clicks = 0;
    btn.addEventListener('click', () => { clicks++; });
    const loc = {hash: '#&gid=1&pid=1', search: ''}, time = clock();
    const api = galleryCloseScope(d, loc, time);
    api.note();
    api.closeGallery();                       // 发起 A 的关闭操作，立即点击一次关闭按钮
    equal([clicks, api.pending()], [1, 1], 'A 的第一拍');
    p.className = 'pswp';                     // 站点收起 A
    api.note();
    loc.hash = '#&gid=1&pid=2';               // 用户紧接着打开 B
    p.className = 'pswp pswp--open pswp--animated-in';
    api.note();
    equal(api.pending(), 0, '新一代清掉上一代未到点的定时器');
    time.tick();
    equal([clicks, api.dismissed()], [1, 0], '没有对 B 补刀');
  });

  await test('开启动画中按下的关闭请求不会被这次动画完成作废', () => {
    const d = makeDocument(), p = d.createElement('div');
    p.className = 'pswp pswp--open';
    p.style.display = 'block';
    const btn = d.createElement('div');
    btn.className = 'pswp__button--close';
    p.appendChild(btn);
    d.body.appendChild(p);
    let clicks = 0;
    btn.addEventListener('click', () => { clicks++; });
    const loc = {hash: '#&gid=1&pid=1', search: ''}, time = clock();
    const api = galleryCloseScope(d, loc, time);
    api.note();
    const gen = api.gen();
    api.closeGallery();
    equal([clicks, api.pending()], [0, 1], '开启动画没跑完,先不按');
    p.className = 'pswp pswp--open pswp--animated-in';   // 同一组图片的开启动画完成
    api.note();
    equal(api.gen(), gen, '同一袋图开完不换代');
    time.tick();
    equal(clicks, 1, '动画完成后照常按下关闭键');
  });

  await test('同一节点同一图号换图重开时旧关闭链立即失效', () => {
    const d = makeDocument(), p = d.createElement('div');
    p.className = 'pswp pswp--open pswp--animated-in';
    /* 站点开始收起时移除 animated-in，但保留 pswp--open 和 hash。 */
    const img = d.createElement('img');
    img.className = 'pswp__img';
    img.setAttribute('src', 'https://wx1.sinaimg.cn/a.jpg');
    p.appendChild(img);
    /* 用户紧接着打开 B：节点和图号不变，只替换图片并重新进入开启动画。 */
    const btn = d.createElement('div');
    btn.className = 'pswp__button--close';
    p.appendChild(btn);
    d.body.appendChild(p);
    let clicks = 0;
    btn.addEventListener('click', () => { clicks++; });
    const loc = {hash: '#&gid=1&pid=1', search: ''}, time = clock();
    const api = galleryCloseScope(d, loc, time);
    api.note();
    api.closeGallery();
    /* 站点开始收起当前图片后，不再重复点击关闭按钮。 */
    p.className = 'pswp pswp--open';
    api.note();
    time.tick();
    equal([clicks, api.pending()], [1, 0], '站点已接单后不再补刀');
    /* 随后重新打开 B：节点和图号不变，但图片与动画状态已经改变。 */
    img.setAttribute('src', 'https://wx1.sinaimg.cn/b.jpg');
    p.className = 'pswp pswp--open pswp--animated-in';
    api.note();
    equal(api.pending(), 0, '新一次开启动画完成即换代');
    time.tick();
    equal([clicks, api.dismissed()], [1, 0], 'B 没被上一代按到');
  });

  /* 视频浮层收起时暂时允许点击穿透，重新打开后立即恢复。 */
  await test('视频浮层收起时让开点击、重新打开时还回', () => {
    const d = makeDocument(), time = clock();
    const ly = d.createElement('div');
    ly.className = 'video-player mwb-layer fade-leave fade-leave-active';
    ly.style.display = 'block';
    d.body.appendChild(ly);
    const api = new Function('document', 'setTimeout',
      'var videoLayerPass=false;' + nf('syncVideoLayerPass') +
      ';return {sync:syncVideoLayerPass};')(d, time.setTimeout);
    api.sync();
    equal(ly.style.pointerEvents, 'none', '收起过渡期间整层让开');
    ly.className = 'video-player mwb-layer fade-enter-active';
    api.sync();
    equal(ly.style.pointerEvents, '', '重新打开时立刻还回点击');
  });

  await test('关闭意图对不上节点或图号就放弃', () => {
    const d = makeDocument(), p = d.createElement('div'); p.className = 'pswp'; d.body.appendChild(p);
    const loc = {hash: '#&gid=1&pid=1', search: ''}, time = clock();
    const api = galleryCloseScope(d, loc, time);
    equal(api.alive({p: p, gen: 0, key: '1/1'}), true, '同代同图');
    loc.hash = '#&gid=1&pid=2';
    equal(api.alive({p: p, gen: 0, key: '1/1'}), false, '换了图号');
    loc.hash = '#&gid=1&pid=1';
    d.body.removeChild(p);
    const p2 = d.createElement('div'); p2.className = 'pswp'; d.body.appendChild(p2);
    equal(api.alive({p: p, gen: 0, key: '1/1'}), false, '换了节点');
    equal(api.alive({p: p2, gen: -1, key: '1/1'}), false, '换了代');
    equal(api.alive({p: p2, gen: 0, key: '1/1'}), true, '同代同图同节点');
  });

  async function buildDarkScanner(d, spies = {}) {
    const names = ['scanImg', 'scanRoot', 'fullScan', 'cleanShells', 'runScan', 'scheduleScan', 'scanSoon', 'scheduleFullScan'];
    let pending = null;
    const api = new Function('document', 'setTimeout', 'fixImg', 'fixSmallImg', 'fixPassportLogo', 'fixBg',
      'var timer=null,scanAll=false,pendingRoots=[],BG_TAGS={I:1,SPAN:1,DIV:1,A:1,EM:1};' +
      names.map(n => sourceFunction(sources.dark_fix, n)).join('\n') +
      ';return {scheduleScan, scanSoon, scheduleFullScan, roots: function () { return pendingRoots; }};')(
      d, fn => { pending = fn; return 1; }, spies.fixImg || (() => {}), spies.fixSmallImg || (() => {}),
      spies.fixPassportLogo || (() => {}), spies.fixBg || (() => {}));
    api.flush = () => { const fn = pending; pending = null; if (fn) fn(); };
    return api;
  }

  await test('站点只删图片时摘掉空的外壳，带图的壳保留', async () => {
    const d = makeDocument();
    d.body.innerHTML = '<div><span data-bw-avshell=""></span></div>' +
      '<div><span data-bw-avshell=""><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></span></div>';
    const api = await buildDarkScanner(d);
    api.scheduleScan();
    api.flush();
    equal(d.querySelectorAll('[data-bw-avshell]').length, 1, '只剩带图外壳');
  });

  await test('深色修正只检查新增子树，不重扫未变化的节点', async () => {
    const d = makeDocument();
    d.body.innerHTML = '<div id="old"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></div>' +
      '<div id="new"><span class="leaf"></span><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></div>';
    const seenImg = [], seenBg = [];
    const api = await buildDarkScanner(d, {
      fixImg: img => seenImg.push(img),
      fixBg: el => seenBg.push(el.className)
    });
    api.scanSoon(d.getElementById('new'));
    api.flush();
    equal(seenImg.length, 1, '只检查新增子树中的图片');
    equal(seenBg, ['leaf'], '只检查新增子树中的叶子节点');
    equal(api.roots().length, 0, '待检列表已清空');
    api.scheduleFullScan();
    api.flush();
    equal(seenImg.length, 3, '整页扫描覆盖所有图片');
  });

  await test('另一根手指抬起不结束长按倍速', () => {
    const api = new Function('clearTimeout', 'showBadge',
      'var hold={id:7,v:{playbackRate:1},back:null,timer:1};' +
      sourceFunction(sources.media_save, 'leaveHold') + sourceFunction(sources.media_save, 'endHold') +
      ';return {get:function(){return hold;},end:endHold};')(() => {}, () => {});
    api.end({pointerId: 9});
    equal(!!api.get(), true, '长按仍保持');
    api.end({pointerId: 7});
    equal(api.get(), null, '长按那根抬起才结束');
  });

  await test('主题重复注入不再累积 DOM 观察器', () => {
    const d = makeDocument(), w = {};
    let observers = 0;
    const start = sources.theme.indexOf('if (!window.__bwKbWatch)');
    const tail = sources.theme.slice(start, sources.theme.lastIndexOf('})();'));
    const inject = new Function('window', 'document', 'MutationObserver',
      'var kbTimer=null;function scheduleKb(){if(kbTimer)return;kbTimer=1;window.__kb=(window.__kb||0)+1;}' + tail);
    inject(w, d, function () { observers++; this.observe = () => {}; });
    inject(w, d, function () { observers++; this.observe = () => {}; });
    equal({observers, kb: w.__kb}, {observers: 1, kb: 1}, '只注册一次');
  });

  await test('图库重建后旧控件条不再跟着全局事件走', () => {
    const d = makeDocument();
    const p1 = d.createElement('div'); p1.className = 'pswp'; d.body.appendChild(p1);
    const p2 = d.createElement('div'); p2.className = 'pswp'; d.body.appendChild(p2);
    let which = 1;
    const rect = w => ({left: 0, top: 0, right: w, bottom: 700, width: w, height: 700});
    p1.getBoundingClientRect = () => rect(which === 1 ? 320 : 0);
    p2.getBoundingClientRect = () => rect(which === 2 ? 320 : 0);
    p1.appendChild(d.createElement('video'));
    const build = buildGallery(d, {addEventListener() {}});
    build();
    const bar1 = d.querySelector('.bw-gbar');
    which = 2;
    build();
    const bar2 = d.querySelectorAll('.bw-gbar')[1];
    bar1.classList.add('vjs-fullscreen');
    d.dispatchEvent(new Event('fullscreenchange'));
    equal([bar1.classList.contains('vjs-fullscreen'), bar2.classList.contains('vjs-fullscreen')],
      [true, false], '只同步当前条');
  });

  await test('直链标记区分 live、动图与真视频', () => {
    const bc = makeClip(), d = makeDocument();
    const mk = src => { const v = d.createElement('video'); if (src) v.src = src; return v; };
    const live = mk('https://video.weibo.com/media/play?livephoto=https%3A%2F%2Fm.weibo.cn%2Fa.mov');
    const gif = mk('https://video.weibo.com/media/play?label=gif_mp4&a=1');
    const mp4 = mk('https://video.weibo.com/x.mp4');
    Object.defineProperty(mp4, 'readyState', {value: 1});
    Object.defineProperty(mp4, 'duration', {value: 6});
    const blank = mk('');
    equal([bc.kindOf(live), bc.kindOf(gif), bc.kindOf(mp4), bc.kindOf(blank)],
      ['live', 'gif', 'video', 'unknown'], '四类判定');
  });

  await test('首帧没有直链时不先建条，直链到达后按标记定去留', () => {
    const bc = makeClip(), d = makeDocument();
    const p = d.createElement('div'); p.className = 'pswp'; d.body.appendChild(p);
    p.getBoundingClientRect = () => ({left: 0, top: 0, right: 320, bottom: 700, width: 320, height: 700});
    const v = d.createElement('video');
    v.getBoundingClientRect = () => ({left: 0, top: 0, right: 320, bottom: 400, width: 320, height: 400});
    p.appendChild(v);
    const build = buildGallery(d, {addEventListener() {}, BwClip: bc});
    const off = () => d.querySelector('.bw-gbar').classList.contains('bw-gbar-off');
    build();
    equal(off(), true, '首帧不建条');
    Object.defineProperty(v, 'readyState', {value: 1, configurable: true});
    Object.defineProperty(v, 'duration', {value: 6, configurable: true});
    v.src = 'https://video.weibo.com/a.mp4';
    build();
    equal(off(), false, '真视频出条');
    v.src = 'https://video.weibo.com/a?label=gif_mp4';
    build();
    equal(off(), true, '换成动图后收条');
  });

  await test('10 秒内的真视频仍可横滑，动图横滑交给翻页', () => {
    const bc = makeClip(), d = makeDocument();
    const canSeek = new Function('window',
      sourceFunction(media, 'clipKind') + sourceFunction(media, 'canSeek') + ';return canSeek;')(
      {BwClip: bc});
    const short = d.createElement('video'); short.src = 'https://video.weibo.com/a.mp4';
    Object.defineProperty(short, 'duration', {value: 6});
    Object.defineProperty(short, 'readyState', {value: 1});
    const gif = d.createElement('video'); gif.src = 'https://video.weibo.com/a?label=gif_mp4';
    Object.defineProperty(gif, 'duration', {value: 3});
    Object.defineProperty(gif, 'readyState', {value: 1});
    equal([canSeek(short, false), canSeek(short, true), canSeek(gif, true)],
      [true, true, false], '短真视频可横滑、动图不行');
  });

  await test('动图不长按倍速，上下文菜单从头重播', () => {
    const bc = makeClip(), d = makeDocument();
    const w = {__bwMediaReady: false, addEventListener() {}, innerWidth: 411, innerHeight: 840, BwClip: bc};
    let timers = 0;
    new Function('window', 'document', 'setTimeout', 'clearTimeout', sources.media_save)(
      w, d, () => { timers++; return timers; }, () => {});
    const p = d.createElement('div'); p.className = 'pswp'; d.body.appendChild(p);
    const gif = d.createElement('video'); gif.src = 'https://video.weibo.com/a?label=gif_mp4'; p.appendChild(gif);
    gif.dispatchEvent(new Event('pointerdown', {bubbles: true}));
    equal(timers, 0, '动图不长按倍速');
    let played = 0;
    gif.play = () => { played++; return Promise.resolve(); };
    gif.dispatchEvent(new Event('contextmenu', {bubbles: true}));
    equal([played, gif.currentTime], [1, 0], '从头重播');
  });

  await test('真视频长按仍走倍速，live 图不进入长按', () => {
    const bc = makeClip(), d = makeDocument();
    const w = {__bwMediaReady: false, addEventListener() {}, innerWidth: 411, innerHeight: 840, BwClip: bc};
    let timers = 0;
    new Function('window', 'document', 'setTimeout', 'clearTimeout', sources.media_save)(
      w, d, () => { timers++; return timers; }, () => {});
    const p = d.createElement('div'); p.className = 'pswp'; d.body.appendChild(p);
    const vid = d.createElement('video'); vid.src = 'https://video.weibo.com/a.mp4'; p.appendChild(vid);
    Object.defineProperty(vid, 'readyState', {value: 1, configurable: true});
    Object.defineProperty(vid, 'duration', {value: 6, configurable: true});
    vid.dispatchEvent(new Event('pointerdown', {bubbles: true}));
    equal(timers, 1, '真视频起长按计时');
    const live = d.createElement('video');
    live.src = 'https://video.weibo.com/media/play?livephoto=https%3A%2F%2Fm.weibo.cn%2Fa.mov';
    p.appendChild(live);
    live.dispatchEvent(new Event('pointerdown', {bubbles: true}));
    equal(timers, 1, 'live 图不起计时');
  });

  await test('进度条拖动：按住不动零重绘，突发移动按帧合并 seek 且松手落点准确', () => {
    const d = makeDocument();
    d.body.innerHTML = '<div class="mwb-layer"><div class="video-js">' +
      '<div class="vjs-progress-control"><div class="vjs-progress-holder">' +
      '<div class="vjs-play-progress"></div></div></div>' +
      '<span class="vjs-current-time-display">0:00</span></div><video></video></div>';
    const root = d.querySelector('.mwb-layer'), pc = d.querySelector('.vjs-progress-control');
    const holder = d.querySelector('.vjs-progress-holder'), vid = d.querySelector('video');
    const rect = (l, w, h) => ({left: l, top: 0, right: l + w, bottom: h, width: w, height: h});
    root.getBoundingClientRect = () => rect(0, 400, 200);
    pc.getBoundingClientRect = () => rect(0, 400, 20);
    holder.getBoundingClientRect = () => rect(0, 400, 10);
    let curT = 20, seeks = 0;
    Object.defineProperty(vid, 'duration', {value: 120});
    Object.defineProperty(vid, 'currentTime', {
      configurable: true, get: () => curT, set: v => { curT = v; seeks++; }
    });
    const rafQ = [], timers = [];
    const w = new EventTarget();
    w.innerWidth = 400; w.innerHeight = 200;
    w.requestAnimationFrame = fn => { rafQ.push(fn); return rafQ.length; };
    w.cancelAnimationFrame = id => { if (rafQ[id - 1]) rafQ[id - 1] = null; };
    const flushRafs = () => { const batch = rafQ.splice(0); batch.forEach(fn => { if (fn) fn(); }); };
    new Function('window', 'document', 'setTimeout', 'clearTimeout', media)(w, d,
      fn => { timers.push(fn); return timers.length; }, () => {});
    let ariaWrites = 0;
    const origSetAttr = holder.setAttribute.bind(holder);
    holder.setAttribute = (k, v) => { if (k === 'aria-valuenow') ariaWrites++; return origSetAttr(k, v); };
    holder.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, cancelable: true, clientX: 100, pointerId: 1, pointerType: 'touch'}));
    equal(seeks, 1, '按下立即 seek 一次');
    ariaWrites = 0;
    for (let i = 0; i < 20; i++) flushRafs();
    equal([seeks, ariaWrites], [1, 0], '按住不动不再反复 seek 或改写属性');
    for (let i = 1; i <= 120; i++) {
      w.dispatchEvent(new PointerEvent('pointermove', {bubbles: true, cancelable: true, clientX: 100 + i * 2, pointerId: 1, pointerType: 'touch'}));
    }
    equal(seeks, 1, '120 次突发移动期间 seek 尚未逐次执行');
    flushRafs();
    equal(seeks, 2, '一次动画帧只合并执行一次 seek');
    w.dispatchEvent(new PointerEvent('pointermove', {bubbles: true, cancelable: true, clientX: 360, pointerId: 1, pointerType: 'touch'}));
    equal(seeks, 2, '松手前的新移动仍在等待动画帧');
    w.dispatchEvent(new PointerEvent('pointerup', {bubbles: true, cancelable: true, clientX: 360, pointerId: 1, pointerType: 'touch'}));
    equal([Math.abs(curT - 108) < 0.01, seeks], [true, 3], '松手立即落到最新目标时间');
    d.body.innerHTML = '';
  });

  await test('看图器切到另一视频后解绑旧视频监听', () => {
    const d = makeDocument(), p = d.createElement('div');
    p.className = 'pswp pswp--open'; d.body.appendChild(p);
    p.getBoundingClientRect = () => ({left: 0, top: 0, right: 320, bottom: 700, width: 320, height: 700});
    const a = d.createElement('video'), b = d.createElement('video');
    p.appendChild(a); p.appendChild(b);
    let onA = true;
    const track = vid => {
      const ls = new Set(), add = vid.addEventListener.bind(vid), rm = vid.removeEventListener.bind(vid);
      vid.addEventListener = (t, fn, o) => { if (t === 'timeupdate') ls.add(fn); return add(t, fn, o); };
      vid.removeEventListener = (t, fn, o) => { if (t === 'timeupdate') ls.delete(fn); return rm(t, fn, o); };
      vid.getBoundingClientRect = () => {
        const vis = vid === a ? onA : !onA;
        return vis ? {left: 0, right: 320, top: 0, bottom: 400, width: 320, height: 400}
          : {left: 9000, right: 9320, top: 0, bottom: 400, width: 320, height: 400};
      };
      Object.defineProperty(vid, 'duration', {value: 60});
      Object.defineProperty(vid, 'readyState', {value: 1});
      vid.src = 'https://video.weibo.com/' + (vid === a ? 'a' : 'b') + '.mp4';
      return ls;
    };
    const la = track(a), lb = track(b);
    const w = {addEventListener() {}, BwClip: makeClip()};
    const build = buildGallery(d, w);
    build();
    equal([la.size, lb.size], [1, 0], '首条视频绑定');
    onA = false;
    build();
    equal([la.size, lb.size], [0, 1], '切走后旧监听移除，新视频只绑一份');
    p.remove();
  });

  await test('画质提升换源后旧的重试定时器直接退出', () => {
    let srcUrl = 'v1-low', promotions = 0;
    const timers = [];
    const root = {querySelector() { return {currentSrc: srcUrl}; }};
    const host = {closest() { return root; }};
    const raise = new Function('playerOf', 'qualityCtl', 'readQuality', 'applyQuality', 'markQuality', 'setTimeout',
      'var Q_TRIES=5,Q_EVERY=400;' + mf('raiseQuality') + ';return raiseQuality;')(
      () => ({}), () => ({btn: {options_: {qualityList: []}}}),
      () => srcUrl.indexOf('high') >= 0 ? {top: null, atTop: true} : (srcUrl === 'v2-low' ? {top: {opt: {src: 'high'}}, atTop: false} : {top: null, atTop: false}),
      () => { promotions++; }, () => {}, (fn) => { timers.push(fn); return timers.length; });
    raise(host);
    equal(timers.length, 1, '首源组件未就绪安排重试');
    srcUrl = 'v2-low';
    raise(host);
    equal(promotions, 1, '新源完成提升');
    timers[0]();
    equal(promotions, 1, '旧源重试不再重复切档');
  });

  await test('深色小图外壳支持样式重写恢复与换源后完整还原', () => {
    const d = document, box = d.createElement('div');
    box.style.cssText = 'position:fixed;left:-10000px;top:0;width:200px;height:200px;';
    d.body.appendChild(box);
    try {
      const host = d.createElement('div');
      host.style.cssText = 'width:120px;height:120px;';
      const img = d.createElement('img');
      img.style.cssText = 'width:40px;height:40px;max-width:none;border-radius:50%;display:inline-block;';
      img.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
      host.appendChild(img); box.appendChild(host);
      const names = ['saveSmallCss', 'restoreSmallCss', 'smallTfOk', 'applySmallStyles', 'smallInfo', 'restoreSmallImg', 'fixSmallImg'];
      const fix = new Function('document', 'getComputedStyle', 'var SMALL_PROPS=' + JSON.stringify(['width', 'height', 'max-width', 'max-height', 'transform', 'transform-origin']) + ';' +
        names.map(n => sourceFunction(sources.dark_fix, n)).join('\n') + ';return fixSmallImg;')(d, getComputedStyle);
      fix(img);
      equal(img.__bwAvMode, 's', '已装入放大外壳');
      img.style.cssText = 'width:40px;height:40px;';
      fix(img);
      const tfVal = parseFloat(img.style.getPropertyValue('transform').slice(6));
      equal(Math.abs(tfVal - 1 / 6) < 0.0001, true, '站点重写内联样式后恢复放大设置');
      let tfWrites = 0;
      const origSetP = img.style.setProperty.bind(img.style);
      img.style.setProperty = (k, v, p) => { if (k === 'transform') tfWrites++; return origSetP(k, v, p); };
      fix(img);
      equal(tfWrites, 0, '缩放比例未变时不重复写 transform');
      img.src = 'https://d.sinaimg.cn/ui-icon.png';
      fix(img);
      equal([img.parentElement === host, host.querySelector('[data-bw-avshell]'), img.style.transform, img.__bwAv],
        [true, null, '', false], '换为不需要处理的图片后移出外壳并还原样式');
    } finally { box.remove(); }
  });

  await test('登录输入框按当前 placeholder 更新键盘方式且相同值不重复写属性', () => {
    const d = makeDocument();
    d.body.innerHTML = '<div class="bg-card"><input placeholder="手机号"></div>';
    const el = d.querySelector('input');
    const fix = new Function('document',
      sourceFunction(sources.theme, 'setAttrIfDiff') + '\n' + sourceFunction(sources.theme, 'fixKeyboards') +
      ';return fixKeyboards;')(d);
    fix();
    equal([el.getAttribute('inputmode'), el.getAttribute('enterkeyhint')], ['tel', 'next'], '手机号键盘');
    el.setAttribute('placeholder', '请输入验证码');
    fix();
    equal([el.getAttribute('inputmode'), el.getAttribute('enterkeyhint')], ['numeric', 'done'], '验证码改为数字键盘');
    let writes = 0;
    const sa = el.setAttribute.bind(el);
    el.setAttribute = (k, v) => { writes++; return sa(k, v); };
    fix();
    equal(writes, 0, '值未变化时不再写属性');
  });

  const summary = {passed: results.filter(r => r.passed).length, total: results.length, results};
  document.getElementById('result').textContent = JSON.stringify(summary, null, 2);
  return summary;
}

window.runRegression = runRegression;
document.getElementById('run').addEventListener('click', runRegression);
