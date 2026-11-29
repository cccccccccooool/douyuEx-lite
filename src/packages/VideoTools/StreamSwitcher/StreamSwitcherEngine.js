var StreamSwitcher_VendorSources = /* STREAM_SWITCHER_VENDOR */ {};

var StreamSwitcherEngine = (function () {
  "use strict";

  var vendorCache = Object.create(null);
  var MEDIA_TYPES = {
    ".m3u8": "hls",
    ".flv": "flv",
    ".mp4": "native",
    ".webm": "native",
    ".ogg": "native",
  };
  var MIME_HLS = "application/vnd.apple.mpegurl";

  function fail(message) {
    var error = new Error(message);
    error.streamSwitcherMessage = message;
    return error;
  }

  function isKnownLiveRoomPage(parsedUrl, pathname) {
    var host = parsedUrl.hostname.toLowerCase().replace(/^www\./, "");
    var path = pathname.toLowerCase();
    var hasMediaSuffix = /\.(?:m3u8|flv|mp4|webm|ogg)$/i.test(path);

    if (hasMediaSuffix) return false;
    if (/\.(?:html?|xhtml|php|asp|aspx|jsp)$/i.test(path)) return true;

    if (/(^|\.)douyu\.com$/.test(host)) {
      return /^\/\d+(?:\/|$)/.test(path) || /^\/(?:topic|directory|g_)(?:\/|$)/.test(path);
    }
    if (/(^|\.)huya\.com$/.test(host)) {
      return /^\/\d+(?:\/|$)/.test(path) || /^\/(?:live|profile)(?:\/|$)/.test(path);
    }
    if (host === "live.bilibili.com" || host === "bilibili.com") {
      return /^\/(?:\d+|blanc\/\d+|h5\/[^/]+)(?:\/|$)/.test(path);
    }
    if (/(^|\.)twitch\.tv$/.test(host)) {
      return /^\/[^/]+\/?$/.test(path) || /^\/(?:videos|directory)(?:\/|$)/.test(path);
    }
    if (/(^|\.)youtube\.com$/.test(host)) {
      return /^\/(?:watch|live|embed)(?:\/|$|\?)/.test(path);
    }
    if (host === "youtu.be") return /^\/[^/]+\/?$/.test(path);
    if (/(^|\.)live\.qq\.com$/.test(host)) return /^\/\d+(?:\/|$)/.test(path);
    if (/(^|\.)kuaishou\.com$/.test(host)) return /^\/(?:live|profile)(?:\/|$)/.test(path);
    return false;
  }

  function parseSource(url, type) {
    if (typeof url !== "string" || !url.trim()) {
      throw new TypeError("媒体地址不能为空。");
    }
    var requestedType = type == null || type === "" ? "auto" : type;
    if (["auto", "hls", "flv", "native"].indexOf(requestedType) === -1) {
      throw new TypeError("媒体类型必须是 auto、hls、flv 或 native。");
    }

    var parsedUrl;
    try {
      parsedUrl = new URL(url.trim());
    } catch (error) {
      throw new TypeError("媒体地址无效，请提供 HTTPS 直链。");
    }
    if (parsedUrl.protocol !== "https:") {
      throw new TypeError("仅支持 HTTPS 媒体直链。");
    }
    if (parsedUrl.username || parsedUrl.password) {
      throw new TypeError("媒体地址不能包含用户名或密码。");
    }

    var pathname = parsedUrl.pathname || "/";
    if (isKnownLiveRoomPage(parsedUrl, pathname)) {
      throw new TypeError("不支持直播间网页地址，请提供媒体直链。");
    }

    var resolvedType = requestedType;
    if (requestedType === "auto") {
      var match = pathname.toLowerCase().match(/\.[^./]+$/);
      resolvedType = match && MEDIA_TYPES[match[0]];
      if (!resolvedType) {
        throw new TypeError("无法从地址识别媒体类型，请手动选择 HLS、FLV 或原生格式。");
      }
    }

    return { url: parsedUrl.href, type: resolvedType };
  }

  function loadVendor(name) {
    if (Object.prototype.hasOwnProperty.call(vendorCache, name)) return vendorCache[name];
    var source = StreamSwitcher_VendorSources && StreamSwitcher_VendorSources[name];
    if (typeof source !== "string" || !source.trim()) {
      throw fail("播放器组件未加载，请检查构建产物。");
    }

    try {
      var privateModule = { exports: {} };
      new Function("module", "exports", source)(privateModule, privateModule.exports);
      var exported = privateModule.exports;
      if (exported && exported.default) {
        if (name === "hls" && typeof exported.isSupported !== "function") exported = exported.default;
        if (name === "flv" && typeof exported.createPlayer !== "function") exported = exported.default;
      }
      if (!exported) throw new Error("empty export");
      vendorCache[name] = exported;
      return exported;
    } catch (error) {
      throw fail("播放器组件初始化失败。");
    }
  }

  function supportsNativeHls(video) {
    try {
      return !!(video && typeof video.canPlayType === "function" && video.canPlayType(MIME_HLS));
    } catch (error) {
      return false;
    }
  }

  function getErrorText(error) {
    if (error && error.streamSwitcherMessage) return error.streamSwitcherMessage;
    var parts = [];
    if (error) {
      ["name", "message", "type", "details", "detail", "code", "status", "error", "reason"].forEach(function (key) {
        if (error[key] != null) parts.push(String(error[key]));
      });
      if (error.response && error.response.code != null) parts.push(String(error.response.code));
      if (error.networkDetails) {
        ["status", "statusText", "message", "responseText"].forEach(function (key) {
          if (error.networkDetails[key] != null) parts.push(String(error.networkDetails[key]));
        });
      }
      if (error.info && typeof error.info === "object") {
        ["code", "status", "message", "detail", "type"].forEach(function (key) {
          if (error.info[key] != null) parts.push(String(error.info[key]));
        });
      }
    }
    return parts.join(" ").toLowerCase();
  }

  function publicErrorMessage(error) {
    if (error && error.streamSwitcherMessage) return error.streamSwitcherMessage;
    var text = getErrorText(error);
    if (/notallowederror|play\(\).*not allowed|playback.*not allowed|user gesture|autoplay/.test(text)) {
      return "播放被浏览器拒绝，请点击播放后重试。";
    }
    if (/cors|cross.?origin|access.control.allow.origin|blocked by.*policy/.test(text)) {
      return "跨域访问被拒绝，请检查媒体服务器的 CORS 配置。";
    }
    if (/401|403|unauthori[sz]ed|forbidden|token|signature|expired|authentication|auth error/.test(text)) {
      return "媒体鉴权失败或链接已过期，请刷新媒体直链。";
    }
    if (/codec|demux|decode|decoding|unsupported|format|mime|media_err_decode|media_err_src_not_supported/.test(text)) {
      return "媒体编码或格式不受支持。";
    }
    if (/network|timeout|timed out|fetch|load error|connection|media_err_network|status 0/.test(text)) {
      return "媒体网络连接失败，请检查网络或媒体服务器。";
    }
    return "媒体播放失败，请检查媒体地址和浏览器支持情况。";
  }

  function create(video, inputSource, onState, options) {
    options = options || {};
    var autoPlay = options.autoplay !== false;
    if (!video || typeof video.addEventListener !== "function") {
      throw new TypeError("video 必须是 HTMLVideoElement。");
    }
    if (!inputSource || typeof inputSource !== "object") {
      throw new TypeError("source 必须包含 url 和 type。");
    }
    var source = parseSource(inputSource.url, inputSource.type);
    var stateCallback = typeof onState === "function" ? onState : function () {};
    var engine = source.type === "flv" ? "flv" : source.type === "native" ? "native" : "hls";
    var hasAudio = "unknown";
    var lastStatus = "loading";
    var disposed = false;
    var startPromise = null;
    var hlsInstance = null;
    var flvPlayer = null;
    var nativeListeners = [];
    var hlsListeners = [];
    var flvListeners = [];

    function emit(mediaStatus, message) {
      if (disposed) return;
      lastStatus = mediaStatus;
      var state = { mediaStatus: mediaStatus, engine: engine, hasAudio: hasAudio };
      if (message) state.message = message;
      try {
        stateCallback(state);
      } catch (error) {
        // Consumer callbacks must not interrupt media cleanup or playback.
      }
    }

    function emitError(error) {
      emit(error && error.name === "NotAllowedError" ? "paused" : "error", publicErrorMessage(error));
    }

    function addNativeListener(eventName, handler) {
      video.addEventListener(eventName, handler);
      nativeListeners.push([eventName, handler]);
    }

    function removeNativeListeners() {
      nativeListeners.forEach(function (entry) {
        try {
          video.removeEventListener(entry[0], entry[1]);
        } catch (error) {}
      });
      nativeListeners = [];
    }

    function bindNativeEvents() {
      addNativeListener("loadstart", function () { emit("loading"); });
      addNativeListener("playing", function () { emit("playing"); });
      addNativeListener("pause", function () { emit("paused"); });
      addNativeListener("waiting", function () { emit("buffering"); });
      addNativeListener("stalled", function () { emit("buffering"); });
      addNativeListener("ended", function () { emit("stopped"); });
      addNativeListener("error", function () {
        var mediaError = video.error || {};
        var message = mediaError.message || "";
        if (mediaError.code === 2) message += " MEDIA_ERR_NETWORK";
        if (mediaError.code === 3) message += " MEDIA_ERR_DECODE";
        if (mediaError.code === 4) message += " MEDIA_ERR_SRC_NOT_SUPPORTED";
        emitError({ message: message, code: mediaError.code });
      });
    }

    function tryPlay(rejectToCaller, target) {
      var playResult;
      try {
        playResult = (target || video).play();
      } catch (error) {
        if (!disposed) emitError(error);
        return rejectToCaller ? Promise.reject(error) : Promise.resolve();
      }
      return Promise.resolve(playResult).then(function () {}, function (error) {
        if (!disposed) emitError(error);
        if (rejectToCaller) throw error;
      });
    }

    function startNative() {
      engine = "native";
      bindNativeEvents();
      video.src = source.url;
      if (typeof video.load === "function") video.load();
      return autoPlay ? tryPlay(true) : Promise.resolve();
    }

    function startHls() {
      engine = "hls";
      bindNativeEvents();
      var Hls = loadVendor("hls");
      if (!Hls || typeof Hls.isSupported !== "function" || !Hls.isSupported()) {
        throw fail("当前浏览器不支持 HLS 播放。");
      }
      hlsInstance = new Hls();
      if (!hlsInstance || typeof hlsInstance.on !== "function") {
        throw fail("HLS 播放器初始化失败。");
      }
      var events = Hls.Events || {};
      var errorEvent = events.ERROR || "hlsError";
      var codecsEvent = events.BUFFER_CODECS || "hlsBufferCodecs";
      var onError = function (event, data) {
        if (disposed || !data) return;
        if (data.fatal) emitError(data);
        else if (/network/i.test(String(data.type || data.details || ""))) emit("buffering");
      };
      var onCodecs = function (event, data) {
        if (disposed || !data) return;
        var tracks = data.tracks || data;
        if (tracks.audio && typeof tracks.audio === "object") hasAudio = "yes";
        else if (data.trackType === "audio" || data.audioTrack) hasAudio = "yes";
        else if (data.audio === false || data.hasAudio === false) hasAudio = "no";
        else if (data.audio === true || data.hasAudio === true) hasAudio = "yes";
        emit(lastStatus);
      };
      hlsInstance.on(errorEvent, onError);
      hlsListeners.push([errorEvent, onError]);
      hlsInstance.on(codecsEvent, onCodecs);
      hlsListeners.push([codecsEvent, onCodecs]);

      var manifestEvent = events.MANIFEST_PARSED || "hlsManifestParsed";
      var onManifest = function () {
        if (!disposed && autoPlay) tryPlay(false);
      };
      hlsInstance.on(manifestEvent, onManifest);
      hlsListeners.push([manifestEvent, onManifest]);
      hlsInstance.attachMedia(video);
      hlsInstance.loadSource(source.url);
      return Promise.resolve();
    }

    function startFlv() {
      engine = "flv";
      bindNativeEvents();
      var mpegts = loadVendor("flv");
      if (!mpegts || typeof mpegts.getFeatureList !== "function" || typeof mpegts.createPlayer !== "function") {
        throw fail("FLV 播放器初始化失败。");
      }
      var features = mpegts.getFeatureList();
      if (!features || !features.mseLivePlayback) {
        throw fail("当前浏览器不支持 FLV 的 MSE 实时播放。");
      }
      flvPlayer = mpegts.createPlayer({ type: "flv", url: source.url, isLive: true }, { enableWorker: false });
      if (!flvPlayer || typeof flvPlayer.on !== "function") {
        throw fail("FLV 播放器初始化失败。");
      }
      var events = mpegts.Events || {};
      var errorEvent = events.ERROR || "error";
      var mediaInfoEvent = events.MEDIA_INFO || "media_info";
      var onError = function (type, detail, info) {
        if (disposed) return;
        emitError({ type: type, detail: detail, info: info });
      };
      var onMediaInfo = function (mediaInfo) {
        if (disposed || !mediaInfo) return;
        if (mediaInfo.hasAudio === true) hasAudio = "yes";
        else if (mediaInfo.hasAudio === false) hasAudio = "no";
        emit(lastStatus);
      };
      flvPlayer.on(errorEvent, onError);
      flvListeners.push([errorEvent, onError]);
      flvPlayer.on(mediaInfoEvent, onMediaInfo);
      flvListeners.push([mediaInfoEvent, onMediaInfo]);
      if (typeof flvPlayer.attachMediaElement !== "function" || typeof flvPlayer.load !== "function" || typeof flvPlayer.play !== "function") {
        throw fail("FLV 播放器初始化失败。");
      }
      flvPlayer.attachMediaElement(video);
      flvPlayer.load();
      return autoPlay ? tryPlay(true, flvPlayer) : Promise.resolve();
    }

    function start() {
      if (disposed) return Promise.reject(fail("播放器已销毁。"));
      if (startPromise) return startPromise;
      startPromise = Promise.resolve().then(function () {
        if (disposed) return;
        if (source.type === "hls") engine = supportsNativeHls(video) ? "native" : "hls";
        emit("loading");
        if (source.type === "flv") return startFlv();
        if (source.type === "native" || engine === "native") return startNative();
        return startHls();
      }).catch(function (error) {
        if (!disposed) emitError(error);
        throw error;
      });
      return startPromise;
    }

    function play() {
      if (disposed) return Promise.reject(fail("播放器已销毁。"));
      return tryPlay(true, flvPlayer || video);
    }

    function pause() {
      try { if (video && typeof video.pause === "function") video.pause(); } catch (error) {}
      try { if (flvPlayer && typeof flvPlayer.pause === "function") flvPlayer.pause(); } catch (error) {}
    }

    function removePlayerListeners(player, entries) {
      if (player && typeof player.off === "function") {
        entries.forEach(function (entry) {
          try {
            player.off(entry[0], entry[1]);
          } catch (error) {}
        });
      }
      entries.length = 0;
    }

    function destroy() {
      if (disposed) return;
      var stoppedState = { mediaStatus: "stopped", engine: engine, hasAudio: hasAudio };
      disposed = true;
      try {
        stateCallback(stoppedState);
      } catch (error) {}

      removeNativeListeners();
      removePlayerListeners(hlsInstance, hlsListeners);
      removePlayerListeners(flvPlayer, flvListeners);

      if (hlsInstance && typeof hlsInstance.destroy === "function") {
        try { hlsInstance.destroy(); } catch (error) {}
      }
      if (flvPlayer) {
        ["unload", "detachMediaElement", "destroy"].forEach(function (method) {
          if (typeof flvPlayer[method] === "function") {
            try { flvPlayer[method](); } catch (error) {}
          }
        });
      }

      try {
        if (typeof video.removeAttribute === "function") video.removeAttribute("src");
        else video.src = "";
        if (typeof video.load === "function") video.load();
      } catch (error) {}
      hlsInstance = null;
      flvPlayer = null;
    }

    return { start: start, play: play, pause: pause, destroy: destroy };
  }

  function normalizeTimeline(input, context) {
    if (typeof StreamSwitcherTimeline_normalize === "function") {
      var result = StreamSwitcherTimeline_normalize(input, context || {});
      if (!result || result.ok !== true || !result.timeline) {
        var reason = result && result.error && result.error.message || "媒体时间线格式无效。";
        throw fail(reason);
      }
      return result.timeline;
    }
    if (input && typeof input === "object" && typeof input.url === "string") {
      var legacy = parseSource(input.url, input.type);
      return {
        timelineSchemaVersion: 1, kind: "timeline", clock: "media",
        segments: [{ segmentId: "legacy-source", url: legacy.url, type: legacy.type, inPointMs: 0, outPointMs: null,
          timelineStartMs: 0, programDateTimeMs: null, independentBoundary: true }],
      };
    }
    if (!input || !Array.isArray(input.segments)) throw new TypeError("timeline 必须包含 segments。");
    var cursor = 0;
    var segments = input.segments.map(function (segment) {
      var parsed = parseSource(segment && segment.url, segment && segment.type);
      var start = segment.timelineStartMs === undefined ? cursor : segment.timelineStartMs;
      var normalized = {
        segmentId: segment.segmentId, url: parsed.url, type: parsed.type,
        inPointMs: segment.inPointMs, outPointMs: segment.outPointMs, timelineStartMs: start,
        programDateTimeMs: segment.programDateTimeMs === undefined ? null : segment.programDateTimeMs,
        independentBoundary: segment.independentBoundary,
      };
      cursor = normalized.outPointMs === null ? Infinity : start + normalized.outPointMs - normalized.inPointMs;
      return normalized;
    });
    var fallback = { timelineSchemaVersion: input.timelineSchemaVersion, kind: input.kind, clock: input.clock, segments: segments };
    if (typeof StreamSwitcherPlayback_validateTimeline === "function") StreamSwitcherPlayback_validateTimeline(fallback);
    return fallback;
  }

  function createTimeline(video, inputTimeline, onState, options) {
    options = options || {};
    if (typeof StreamSwitcherPlayback_create !== "function") throw fail("分段媒体调度器未加载。");
    var timeline = normalizeTimeline(inputTimeline, options.timelineContext || options.context || {});
    var adapter = options.adapter || StreamSwitcherPlayback.createBrowserAdapter(video, create, options);
    return StreamSwitcherPlayback_create(timeline, adapter, {
      generation: options.generation,
      clockBasis: options.clockBasis,
      seekToleranceMs: options.seekToleranceMs,
      verifyBoundary: options.verifyBoundary,
      verifyCompatibility: options.verifyCompatibility,
      autoplay: options.autoplay,
      onState: typeof onState === "function" ? onState : function () {},
    });
  }

  return { parseSource: parseSource, create: create, createTimeline: createTimeline, normalizeTimeline: normalizeTimeline };
})();

var StreamSwitcherEngine_parseSource = StreamSwitcherEngine.parseSource;
var StreamSwitcherEngine_create = StreamSwitcherEngine.create;
var StreamSwitcherEngine_createTimeline = StreamSwitcherEngine.createTimeline;
