// D1 input: legacy { url: "https://media.example.com/live.m3u8", type: "hls" }
// or a version-1 timeline; source evidence belongs to context.sources[segmentId].
// Output: { ok: true, timeline: { timelineSchemaVersion: 1, kind: "timeline",
// clock: "media", segments: [...] }, error: null }, or
// { ok: false, timeline: null, error: { code, message, path } }.
// T3 playback and T6 sessions consume this new API; legacy source JSON still works.
// The returned URLs are session data. This module never stores or loads them.
var StreamSwitcherTimeline = (function () {
  "use strict";

  var MEDIA_TYPES = {
    ".m3u8": "hls",
    ".flv": "flv",
    ".mp4": "native",
    ".webm": "native",
    ".ogg": "native",
  };
  var TIMELINE_FIELDS = ["timelineSchemaVersion", "kind", "clock", "segments"];
  var SEGMENT_FIELDS = ["segmentId", "url", "type", "inPointMs", "outPointMs", "independentBoundary"];

  function own(value, key) {
    return Object.prototype.hasOwnProperty.call(value, key);
  }

  function object(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function nonnegative(value) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
  }

  function required(value, fields) {
    return object(value) && fields.every(function (field) { return own(value, field); });
  }

  function reject(code, message, path) {
    return { ok: false, timeline: null, error: { code: code, message: message, path: path } };
  }

  function success(segments) {
    return {
      ok: true,
      timeline: { timelineSchemaVersion: 1, kind: "timeline", clock: "media", segments: segments },
      error: null,
    };
  }

  // Keep the existing engine's URL policy without depending on its media runtime.
  function isKnownLiveRoomPage(parsedUrl) {
    var host = parsedUrl.hostname.toLowerCase().replace(/^www\./, "");
    var pathname = parsedUrl.pathname.toLowerCase();
    if (/\.(?:m3u8|flv|mp4|webm|ogg)$/i.test(pathname)) return false;
    if (/\.(?:html?|xhtml|php|asp|aspx|jsp)$/i.test(pathname)) return true;
    if (/(^|\.)douyu\.com$/.test(host)) {
      return /^\/\d+(?:\/|$)/.test(pathname) || /^\/(?:topic|directory|g_)(?:\/|$)/.test(pathname);
    }
    if (/(^|\.)huya\.com$/.test(host)) {
      return /^\/\d+(?:\/|$)/.test(pathname) || /^\/(?:live|profile)(?:\/|$)/.test(pathname);
    }
    if (host === "live.bilibili.com" || host === "bilibili.com") {
      return /^\/(?:\d+|blanc\/\d+|h5\/[^/]+)(?:\/|$)/.test(pathname);
    }
    if (/(^|\.)twitch\.tv$/.test(host)) {
      return /^\/[^/]+\/?$/.test(pathname) || /^\/(?:videos|directory)(?:\/|$)/.test(pathname);
    }
    if (/(^|\.)youtube\.com$/.test(host)) {
      return /^\/(?:watch|live|embed)(?:\/|$)/.test(pathname);
    }
    if (host === "youtu.be") return /^\/[^/]+\/?$/.test(pathname);
    if (/(^|\.)live\.qq\.com$/.test(host)) return /^\/\d+(?:\/|$)/.test(pathname);
    if (/(^|\.)kuaishou\.com$/.test(host)) return /^\/(?:live|profile)(?:\/|$)/.test(pathname);
    return false;
  }

  function normalizeSource(value, allowAuto, path) {
    if (!required(value, ["url"])) {
      return reject("source:required-fields", "媒体源必须包含 url。", path);
    }
    if (typeof value.url !== "string" || !value.url.trim()) {
      return reject("source:url", "媒体地址必须是非空字符串。", path.concat("url"));
    }
    var parsedUrl;
    try {
      parsedUrl = new URL(value.url.trim());
    } catch (error) {
      return reject("source:url", "媒体地址无效，请提供 HTTPS 直链。", path.concat("url"));
    }
    if (parsedUrl.protocol !== "https:") {
      return reject("source:https", "仅支持 HTTPS 媒体直链。", path.concat("url"));
    }
    if (parsedUrl.username || parsedUrl.password) {
      return reject("source:credentials", "媒体地址不能包含用户名或密码。", path.concat("url"));
    }
    if (isKnownLiveRoomPage(parsedUrl)) {
      return reject("source:media-url", "不支持直播间网页地址，请提供媒体直链。", path.concat("url"));
    }
    var type = value.type;
    if (allowAuto && (type == null || type === "")) type = "auto";
    if (["hls", "flv", "native"].indexOf(type) === -1 && !(allowAuto && type === "auto")) {
      return reject("source:type", "媒体类型必须是 hls、flv 或 native。", path.concat("type"));
    }
    if (type === "auto") {
      var suffix = parsedUrl.pathname.toLowerCase().match(/\.[^./]+$/);
      if (!suffix || !own(MEDIA_TYPES, suffix[0])) {
        return reject("source:auto-type", "无法识别媒体类型，请手动选择 hls、flv 或 native。", path.concat("type"));
      }
      type = MEDIA_TYPES[suffix[0]];
    }
    return { ok: true, source: { url: parsedUrl.href, type: type } };
  }

  function containsCut(range, inPointMs, outPointMs) {
    return required(range, ["start", "end"]) && nonnegative(range.start) && nonnegative(range.end) &&
      range.end > range.start && range.start <= inPointMs && outPointMs <= range.end;
  }

  function hasCutKeyframes(times, inPointMs, outPointMs) {
    if (!Array.isArray(times)) return false;
    var hasIn = false;
    var hasOut = false;
    for (var index = 0; index < times.length; index += 1) {
      if (!own(times, index) || !nonnegative(times[index])) return false;
      if (times[index] === inPointMs) hasIn = true;
      if (times[index] === outPointMs) hasOut = true;
    }
    return hasIn && hasOut;
  }

  function normalizeInput(input, context) {
    if (!object(input)) {
      return reject("input:object", "输入必须是媒体源对象或时间线对象。", []);
    }
    if (context === undefined) context = {};
    if (!object(context)) {
      return reject("context:object", "能力与源证据上下文必须是对象。", ["context"]);
    }
    var isTimeline = TIMELINE_FIELDS.some(function (field) { return own(input, field); });
    if (!isTimeline) {
      var legacy = normalizeSource(input, true, []);
      if (!legacy.ok) return legacy;
      return success([{
        segmentId: "legacy-1",
        url: legacy.source.url,
        type: legacy.source.type,
        inPointMs: 0,
        outPointMs: null,
        timelineStartMs: 0,
        programDateTimeMs: null,
        independentBoundary: false,
      }]);
    }
    if (!required(input, TIMELINE_FIELDS)) {
      return reject("timeline:required-fields", "时间线缺少版本、kind、clock 或 segments。", []);
    }
    if (input.timelineSchemaVersion !== 1) {
      return reject("timeline:version", "仅支持 timelineSchemaVersion 为 1 的时间线。", ["timelineSchemaVersion"]);
    }
    if (input.kind !== "timeline") {
      return reject("timeline:kind", "清单 kind 必须是 timeline。", ["kind"]);
    }
    if (input.clock !== "media") {
      return reject("timeline:clock", "时间线 clock 必须是 media。", ["clock"]);
    }
    if (!Array.isArray(input.segments) || input.segments.length === 0) {
      return reject("timeline:segments", "segments 必须是非空片段数组。", ["segments"]);
    }

    var segments = [];
    var ids = Object.create(null);
    var urls = Object.create(null);
    var urlCount = 0;
    var cursor = 0;
    for (var index = 0; index < input.segments.length; index += 1) {
      var segment = input.segments[index];
      var path = ["segments", index];
      if (!required(segment, SEGMENT_FIELDS)) {
        return reject("segment:required-fields", "片段缺少标识、媒体源、入出点或独立边界声明。", path);
      }
      if (typeof segment.segmentId !== "string" || !segment.segmentId.trim() || own(ids, segment.segmentId)) {
        return reject("segment:id", "segmentId 必须是非空且唯一的字符串。", path.concat("segmentId"));
      }
      ids[segment.segmentId] = true;
      var sourceResult = normalizeSource(segment, false, path);
      if (!sourceResult.ok) return sourceResult;
      if (!nonnegative(segment.inPointMs)) {
        return reject("segment:in-point", "inPointMs 必须是非负有限毫秒数。", path.concat("inPointMs"));
      }
      if (typeof segment.independentBoundary !== "boolean") {
        return reject("segment:boundary", "independentBoundary 必须是布尔值。", path.concat("independentBoundary"));
      }
      var programTime = own(segment, "programDateTimeMs") ? segment.programDateTimeMs : null;
      if (programTime !== null && !nonnegative(programTime)) {
        return reject("segment:program-time", "programDateTimeMs 必须是非负有限 epoch 毫秒数或 null。", path.concat("programDateTimeMs"));
      }
      var start = own(segment, "timelineStartMs") ? segment.timelineStartMs : cursor;
      if (!nonnegative(start)) {
        return reject("segment:timeline-start", "timelineStartMs 必须是非负有限毫秒数。", path.concat("timelineStartMs"));
      }
      // Preserve declared playback order. Sorting would conceal overlap or reorder cuts.
      if (start < cursor) {
        return reject("timeline:overlap-or-order", "片段起点不能逆序或与前段重叠。", path.concat("timelineStartMs"));
      }
      if (segment.outPointMs === null) {
        if (index !== input.segments.length - 1 || segment.inPointMs !== 0) {
          return reject("segment:open-tail", "开放片段只允许出现在尾部，且必须从源内 0 开始。", path.concat("outPointMs"));
        }
      } else {
        if (!nonnegative(segment.outPointMs) || segment.outPointMs <= segment.inPointMs) {
          return reject("segment:out-point", "outPointMs 必须是大于 inPointMs 的有限毫秒数或尾段 null。", path.concat("outPointMs"));
        }
        var evidence = object(context.sources) && own(context.sources, segment.segmentId) ? context.sources[segment.segmentId] : null;
        // Structural preflight cannot authorize playback; integration must normalize again with browser evidence.
        if (context.structureOnly !== true) {
          if (!required(evidence, ["durationMs"]) || !nonnegative(evidence.durationMs) || segment.outPointMs > evidence.durationMs) {
            return reject("segment:duration", "有限片段必须具有已知时长，且出点不得超过时长。", path.concat("outPointMs"));
          }
          var resourceSwitch = typeof StreamSwitcherCutCapability !== "undefined" && StreamSwitcherCutCapability.distinctResources(input) &&
            StreamSwitcherCutCapability.fullResource(segment, evidence.resourceSwitch);
          if (!resourceSwitch && (!own(evidence, "seekableMs") || !containsCut(evidence.seekableMs, segment.inPointMs, segment.outPointMs))) {
            return reject("segment:seekable", "剪切两端必须落在同一个唯一合法的 seekable 范围内。", path);
          }
          if (!resourceSwitch && !segment.independentBoundary && !(own(evidence, "keyframeTimesMs") && hasCutKeyframes(evidence.keyframeTimesMs, segment.inPointMs, segment.outPointMs))) {
            return reject("segment:cut-boundary", "剪切必须声明独立协议边界，或提供两端的已知关键帧。", path);
          }
        }
        cursor = start + (segment.outPointMs - segment.inPointMs);
        if (!nonnegative(cursor) || cursor <= start) {
          return reject("timeline:finite-end", "片段逻辑结束时间必须有限且大于起点。", path);
        }
      }
      var source = sourceResult.source;
      if (!own(urls, source.url)) {
        urls[source.url] = true;
        urlCount += 1;
      }
      segments.push({
        segmentId: segment.segmentId,
        url: source.url,
        type: source.type,
        inPointMs: segment.inPointMs,
        outPointMs: segment.outPointMs,
        timelineStartMs: start,
        programDateTimeMs: programTime,
        independentBoundary: segment.independentBoundary,
      });
    }
    if (urlCount > 1 && context.multiUrlSupported !== true) {
      return reject("timeline:unsupported-combination", "多独立 URL 需要明确通过播放能力门槛。", ["segments"]);
    }
    return success(segments);
  }

  function normalize(input, context) {
    try {
      return normalizeInput(input, context);
    } catch (error) {
      // Unreadable properties must not crash the caller or expose private URL data.
      return reject("input:unreadable", "输入及上下文必须为可读取的纯数据对象。", []);
    }
  }

  return { normalize: normalize };
})();

var StreamSwitcherTimeline_normalize = StreamSwitcherTimeline.normalize;
