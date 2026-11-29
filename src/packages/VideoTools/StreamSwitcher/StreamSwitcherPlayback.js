var StreamSwitcherPlayback = (function () {
  "use strict";

  var SEEK_TOLERANCE_MS = 250;

  function playbackError(code, message) {
    var error = new Error(message);
    error.code = code;
    error.streamSwitcherMessage = message;
    return error;
  }

  function finiteNonNegative(value) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
  }

  function validateTimeline(timeline) {
    if (!timeline || timeline.timelineSchemaVersion !== 1 || timeline.kind !== "timeline" || timeline.clock !== "media" ||
        !Array.isArray(timeline.segments) || timeline.segments.length === 0) {
      throw playbackError("invalid-timeline", "媒体时间线格式无效。");
    }
    var ids = Object.create(null);
    var previousEnd = 0;
    timeline.segments.forEach(function (segment, index) {
      if (!segment || typeof segment.segmentId !== "string" || !segment.segmentId.trim() || ids[segment.segmentId] ||
          typeof segment.url !== "string" || !segment.url || ["hls", "flv", "native"].indexOf(segment.type) === -1 ||
          !finiteNonNegative(segment.inPointMs) || !finiteNonNegative(segment.timelineStartMs) ||
          typeof segment.independentBoundary !== "boolean" ||
          (segment.outPointMs !== null && (!finiteNonNegative(segment.outPointMs) || segment.outPointMs <= segment.inPointMs)) ||
          (segment.outPointMs === null && index !== timeline.segments.length - 1)) {
        throw playbackError("invalid-segment", "媒体片段字段或顺序无效。");
      }
      if (segment.outPointMs === null && segment.inPointMs !== 0) {
        throw playbackError("invalid-live-tail", "持续直播尾段不能设置源内剪切点。");
      }
      if (index > 0 && segment.timelineStartMs < previousEnd) {
        throw playbackError("overlapping-timeline", "媒体片段时间线不能重叠或逆序。");
      }
      ids[segment.segmentId] = true;
      previousEnd = segment.outPointMs === null ? Infinity : segment.timelineStartMs + segment.outPointMs - segment.inPointMs;
    });
  }

  function verifiedBoundary(proof, expectedTime, segment) {
    if (proof && proof.basis === "trim-confirmed") {
      return typeof StreamSwitcherCutCapability !== "undefined" && StreamSwitcherCutCapability.trimBoundary(segment, proof, expectedTime);
    }
    if (proof && proof.basis === "resource-switch") {
      return proof.verified === true && proof.pointMs === expectedTime && typeof StreamSwitcherCutCapability !== "undefined" &&
        StreamSwitcherCutCapability.fullResource(segment, proof.resource);
    }
    return !!proof && proof.verified === true && Number.isFinite(proof.mediaTimeMs) &&
      Math.abs(proof.mediaTimeMs - expectedTime) <= 0.001 &&
      (proof.basis === "keyframe" || proof.basis === "protocol-boundary");
  }

  function verifiedCompatibility(proof) {
    return !!proof && proof.verified === true && proof.compatible === true &&
      typeof proof.basis === "string" && proof.basis.length > 0;
  }

  function create(timeline, adapter, options) {
    options = options || {};
    validateTimeline(timeline);
    if (!adapter || typeof adapter.activate !== "function" || typeof adapter.deactivate !== "function" ||
        typeof adapter.seekToMs !== "function" || typeof adapter.getCurrentTimeMs !== "function" ||
        typeof adapter.subscribe !== "function") {
      throw new TypeError("媒体调度需要完整的可注入播放适配器。");
    }
    var segments = timeline.segments;
    var generation = options.generation === undefined ? 0 : options.generation;
    if (!Number.isSafeInteger(generation) || generation < 0) throw new TypeError("generation 必须是非负安全整数。");
    var destroyed = false;
    var switching = false;
    var startPromise = null;
    var trimTolerances = Object.create(null);
    function seekTolerance(segment) { return trimTolerances[segment.segmentId] === undefined ? (options.seekToleranceMs || SEEK_TOLERANCE_MS) : trimTolerances[segment.segmentId]; }
    var unsubscribe = null;
    var state = {
      phase: "idle", visualSource: "none", activeSegmentId: null,
      logicalVideoTimeMs: null, clockBasis: options.clockBasis || "unknown", generation: generation,
      mediaStatus: "stopped", message: null,
    };

    function clone() { return Object.assign({}, state); }
    function current(context) {
      return !destroyed && !!context && context.generation === state.generation &&
        context.segmentId === state.activeSegmentId && state.activeSegmentId !== null;
    }
    function notify() {
      if (destroyed) return;
      if (typeof options.onState === "function") {
        try { options.onState(clone()); } catch (error) {}
      }
    }
    function segmentAt(index) { return segments[index] || null; }
    function contextFor(segment, currentGeneration) {
      return { generation: currentGeneration, segmentId: segment.segmentId };
    }
    function setLogicalTime(segment, mediaTimeMs) {
      if (!Number.isFinite(mediaTimeMs)) return;
      state.logicalVideoTimeMs = segment.timelineStartMs + mediaTimeMs - segment.inPointMs;
    }

    async function verifyCuts() {
      // Also verify the outer endpoints and single trimmed clips, not just adjacent cuts.
      if (typeof options.verifyBoundary === "function") {
        for (var segmentIndex = 0; segmentIndex < segments.length; segmentIndex++) {
          var candidate = segments[segmentIndex];
          if (candidate.outPointMs === null) continue;
          var entry = await options.verifyBoundary(candidate, "in", candidate.inPointMs);
          var exit = await options.verifyBoundary(candidate, "out", candidate.outPointMs);
          if ((entry && entry.basis === "trim-confirmed") || (exit && exit.basis === "trim-confirmed")) {
            if (!verifiedBoundary(entry, candidate.inPointMs, candidate) || !verifiedBoundary(exit, candidate.outPointMs, candidate)) {
              throw playbackError("trim-point-not-keyframe", "裁剪两端的实际定位与关键帧证据未同时确认。");
            }
            trimTolerances[candidate.segmentId] = Math.min(entry.toleranceMs, exit.toleranceMs);
          }
        }
      }
      if (segments.length < 2) return;
      if (typeof options.verifyResourceSwitch !== "function" && (typeof options.verifyBoundary !== "function" || typeof options.verifyCompatibility !== "function")) {
        throw playbackError("cut-capability-unverified", "多片段切换因关键帧或编解码能力未验证而拒绝。");
      }
      for (var index = 0; index < segments.length - 1; index++) {
        var from = segments[index];
        var to = segments[index + 1];
        // A fresh decoder for complete resources needs no keyframe at the outgoing EOF.
        // Never accept this proof for trimming or repeated positions within one playlist.
        if (typeof options.verifyResourceSwitch === "function" && typeof StreamSwitcherCutCapability !== "undefined" &&
            StreamSwitcherCutCapability.distinctResources(timeline)) {
          var resourceProof = await options.verifyResourceSwitch(from, to);
          if (resourceProof && resourceProof.verified === true && resourceProof.basis === "resource-switch" &&
              StreamSwitcherCutCapability.fullResource(from, resourceProof.from) && StreamSwitcherCutCapability.fullResource(to, resourceProof.to)) continue;
        }
        if (typeof options.verifyBoundary !== "function" || typeof options.verifyCompatibility !== "function") {
          throw playbackError("cut-boundary-unverified", "媒体切点没有可确认的关键帧或协议分片边界。");
        }
        var outProof = await options.verifyBoundary(from, "out", from.outPointMs);
        var inProof = await options.verifyBoundary(to, "in", to.inPointMs);
        var compatibility = await options.verifyCompatibility(from, to);
        if (!verifiedBoundary(outProof, from.outPointMs, from) || !verifiedBoundary(inProof, to.inPointMs, to)) {
          throw playbackError("cut-boundary-unverified", "媒体切点没有可确认的关键帧或协议分片边界。");
        }
        if (!verifiedCompatibility(compatibility)) {
          throw playbackError("incompatible-codec", "媒体片段的容器或编解码器兼容性未验证，已拒绝切换。");
        }
      }
    }

    function failSession(error, context) {
      if (destroyed || (context && context.generation !== state.generation)) return;
      state.phase = "failed";
      state.mediaStatus = "error";
      state.activeSegmentId = null;
      state.visualSource = "none";
      state.message = error && error.streamSwitcherMessage || "媒体片段播放失败，时间线已停止。";
      notify();
      try { adapter.deactivate(context || { generation: state.generation, segmentId: null }); } catch (ignored) {}
    }

    async function activate(index, currentGeneration) {
      var segment = segmentAt(index);
      if (!segment || destroyed) return false;
      var context = contextFor(segment, currentGeneration);
      state.phase = "loading";
      state.mediaStatus = "loading";
      state.visualSource = "external";
      state.activeSegmentId = segment.segmentId;
      state.logicalVideoTimeMs = segment.timelineStartMs;
      state.message = null;
      notify();
      await adapter.activate(segment, context);
      if (!current(context)) return false;

      if (segment.inPointMs > 0) {
        var result = await adapter.seekToMs(segment.inPointMs, context);
        if (!current(context)) return false;
        if (!result || result.confirmed !== true || !Number.isFinite(result.mediaTimeMs) ||
            Math.abs(result.mediaTimeMs - segment.inPointMs) > seekTolerance(segment)) {
          throw playbackError("seek-unconfirmed", "片段入点定位未能实际确认，已停止时间线。");
        }
        setLogicalTime(segment, result.mediaTimeMs);
      } else {
        var currentTimeMs = adapter.getCurrentTimeMs(context);
        if (Number.isFinite(currentTimeMs)) setLogicalTime(segment, currentTimeMs);
      }
      if (!current(context)) return false;
      if (options.autoplay !== false && typeof adapter.play === "function") await adapter.play(context);
      if (!current(context)) return false;
      state.phase = "playing";
      state.mediaStatus = "playing";
      notify();
      return true;
    }

    async function advance(index, context, finalMediaTimeMs) {
      if (!current(context) || switching) return false;
      switching = true;
      var oldSegment = segmentAt(index);
      var next = segmentAt(index + 1);
      var nextGeneration = state.generation + 1;
      if (!Number.isSafeInteger(nextGeneration)) {
        switching = false;
        failSession(playbackError("generation-overflow", "媒体会话代次超出安全范围。"), context);
        return false;
      }
      if (oldSegment && oldSegment.outPointMs !== null && Number.isFinite(finalMediaTimeMs) &&
          Math.abs(finalMediaTimeMs - oldSegment.outPointMs) > seekTolerance(oldSegment)) {
        try {
          // Media timeupdate events can skip over the declared cut point. Do not silently
          // report a legal cut at the requested time: seek back and require actual confirmation.
          if (typeof adapter.pause === "function") adapter.pause(context);
          var boundaryResult = await adapter.seekToMs(oldSegment.outPointMs, context);
          if (!current(context)) return false;
          if (!boundaryResult || boundaryResult.confirmed !== true || !Number.isFinite(boundaryResult.mediaTimeMs) ||
              Math.abs(boundaryResult.mediaTimeMs - oldSegment.outPointMs) > seekTolerance(oldSegment)) {
            throw playbackError("cut-boundary-unconfirmed", "切换边界定位未能实际确认，已停止时间线。");
          }
          finalMediaTimeMs = boundaryResult.mediaTimeMs;
        } catch (error) {
          failSession(error, context);
          switching = false;
          return false;
        }
      }
      if (oldSegment && Number.isFinite(finalMediaTimeMs)) setLogicalTime(oldSegment, finalMediaTimeMs);
      state.generation = nextGeneration;
      state.activeSegmentId = null;
      state.visualSource = "none";
      state.phase = next ? "transitioning" : "ended";
      state.mediaStatus = next ? "loading" : "stopped";
      notify();
      try {
        await adapter.deactivate(context);
        if (destroyed || state.generation !== nextGeneration) return false;
        if (!next) {
          state.phase = "ended";
          state.mediaStatus = "stopped";
          notify();
          return true;
        }
        var oldEnd = oldSegment.timelineStartMs + oldSegment.outPointMs - oldSegment.inPointMs;
        var gapMs = Math.max(0, next.timelineStartMs - oldEnd);
        if (gapMs > 0) {
          state.phase = "gap";
          state.logicalVideoTimeMs = oldEnd;
          notify();
          if (typeof adapter.wait !== "function") throw playbackError("gap-unsupported", "显式时间线空档无法安全调度，已停止时间线。");
          await adapter.wait(gapMs, { generation: nextGeneration, segmentId: null });
          if (destroyed || state.generation !== nextGeneration || state.phase === "destroyed") return false;
        }
        await activate(index + 1, nextGeneration);
        return true;
      } catch (error) {
        failSession(error, { generation: nextGeneration, segmentId: next && next.segmentId });
        return false;
      } finally {
        switching = false;
      }
    }

    function handleMediaEvent(event) {
      if (!event || !current(event)) return false;
      var index = segments.findIndex(function (item) { return item.segmentId === event.segmentId; });
      if (index < 0) return false;
      var segment = segments[index];
      if (event.type === "error") {
        failSession(event.error || playbackError("media-error", "媒体播放失败，时间线已停止。"), event);
        return true;
      }
      if (event.type === "playing") {
        state.phase = "playing";
        state.mediaStatus = "playing";
        notify();
        return true;
      }
      if (event.type === "waiting" || event.type === "buffering") {
        state.mediaStatus = "buffering";
        notify();
        return true;
      }
      if (event.type === "timeupdate" || event.type === "ended") {
        var mediaTimeMs = Number.isFinite(event.mediaTimeMs) ? event.mediaTimeMs : adapter.getCurrentTimeMs(event);
        if (Number.isFinite(mediaTimeMs)) setLogicalTime(segment, mediaTimeMs);
        notify();
        if (segment.outPointMs === null) {
          if (event.type === "ended") advance(index, event, mediaTimeMs);
          return true;
        }
        if (Number.isFinite(mediaTimeMs) && mediaTimeMs >= segment.outPointMs) {
          advance(index, event, mediaTimeMs);
          return true;
        }
        if (event.type === "ended") {
          failSession(playbackError("segment-ended-early", "媒体片段在计划出点前结束，时间线已停止。"), event);
        }
        return true;
      }
      return false;
    }

    if (typeof adapter.subscribe === "function") {
      var dispose = adapter.subscribe(handleMediaEvent);
      unsubscribe = typeof dispose === "function" ? dispose : null;
    }

    async function start() {
      if (destroyed) throw playbackError("destroyed", "媒体调度器已销毁。");
      if (startPromise) return startPromise;
      startPromise = (async function () {
        try {
          await verifyCuts();
          if (destroyed) return clone();
          await activate(0, state.generation);
        } catch (error) {
          failSession(error, { generation: state.generation, segmentId: state.activeSegmentId });
          throw error;
        }
        return clone();
      })();
      return startPromise;
    }

    function destroy() {
      if (destroyed) return Promise.resolve();
      var context = { generation: state.generation, segmentId: state.activeSegmentId };
      destroyed = true;
      state.generation += 1;
      state.phase = "destroyed";
      state.mediaStatus = "stopped";
      state.visualSource = "none";
      state.activeSegmentId = null;
      if (unsubscribe) { try { unsubscribe(); } catch (error) {} unsubscribe = null; }
      if (typeof adapter.cancelPending === "function") { try { adapter.cancelPending(context); } catch (error) {} }
      try { return Promise.resolve(adapter.deactivate(context)); } catch (error) { return Promise.resolve(); }
    }

    return {
      start: start,
      destroy: destroy,
      getState: clone,
      handleMediaEvent: handleMediaEvent,
    };
  }

  function createBrowserAdapter(video, createEngine, options) {
    options = options || {};
    if (!video || typeof video.addEventListener !== "function" || typeof video.removeEventListener !== "function" ||
        typeof createEngine !== "function") throw new TypeError("浏览器播放适配器需要 video 与引擎工厂。");
    var child = null;
    var activeContext = null;
    var eventSink = null;
    var listeners = [];
    var waits = [];

    function matches(context) {
      return !!activeContext && !!context && activeContext.generation === context.generation &&
        activeContext.segmentId === context.segmentId;
    }
    function mediaTimeMs() {
      var seconds = Number(video.currentTime);
      return Number.isFinite(seconds) ? seconds * 1000 : null;
    }
    function emit(type) {
      var context = activeContext;
      if (!context || !eventSink) return;
      var event = { generation: context.generation, segmentId: context.segmentId, type: type, mediaTimeMs: mediaTimeMs() };
      if (type === "error") event.error = playbackError("media-error", "媒体播放失败，时间线已停止。");
      eventSink(event);
    }
    function subscribe(handler) {
      eventSink = handler;
      [["timeupdate", "timeupdate"], ["playing", "playing"], ["waiting", "waiting"],
        ["stalled", "buffering"], ["ended", "ended"], ["error", "error"]].forEach(function (item) {
        var listener = function () { emit(item[1]); };
        video.addEventListener(item[0], listener);
        listeners.push([item[0], listener]);
      });
      return function () {
        listeners.forEach(function (item) { try { video.removeEventListener(item[0], item[1]); } catch (error) {} });
        listeners = [];
        eventSink = null;
      };
    }
    function waitForMetadata(context) {
      if (Number(video.readyState) >= 1) return Promise.resolve();
      return new Promise(function (resolve, reject) {
        var settled = false;
        var timer;
        function finish(error) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          video.removeEventListener("loadedmetadata", check);
          video.removeEventListener("canplay", check);
          video.removeEventListener("error", failed);
          if (error) reject(error); else resolve();
        }
        function check() { if (matches(context) && Number(video.readyState) >= 1) finish(); }
        function failed() { finish(playbackError("media-load-failed", "媒体元数据加载失败，已停止时间线。")); }
        video.addEventListener("loadedmetadata", check);
        video.addEventListener("canplay", check);
        video.addEventListener("error", failed);
        timer = setTimeout(function () { finish(playbackError("media-load-timeout", "媒体元数据加载超时，已停止时间线。")); }, options.loadTimeoutMs || 10000);
        check();
      });
    }
    function seekToMs(targetMs, context) {
      if (!matches(context) || !Number.isFinite(targetMs) || targetMs < 0) return Promise.resolve({ confirmed: false, mediaTimeMs: null });
      var before = mediaTimeMs();
      if (!video.seeking && Number.isFinite(before) && Math.abs(before - targetMs) <= 1) {
        return Promise.resolve({ confirmed: true, mediaTimeMs: before });
      }
      return new Promise(function (resolve) {
        var settled = false;
        var timer;
        function finish(actual) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          video.removeEventListener("seeked", check);
          video.removeEventListener("timeupdate", check);
          resolve({ confirmed: Number.isFinite(actual) && Math.abs(actual - targetMs) <= (options.seekToleranceMs || SEEK_TOLERANCE_MS),
            mediaTimeMs: Number.isFinite(actual) ? actual : null });
        }
        function check() {
          if (!matches(context)) return finish(null);
          var actual = mediaTimeMs();
          if (!video.seeking && Number.isFinite(actual)) finish(actual);
        }
        video.addEventListener("seeked", check);
        video.addEventListener("timeupdate", check);
        timer = setTimeout(function () { finish(null); }, options.seekTimeoutMs || 1500);
        try { video.currentTime = targetMs / 1000; check(); } catch (error) { finish(null); }
      });
    }

    return {
      subscribe: subscribe,
      getCurrentTimeMs: mediaTimeMs,
      activate: function (segment, context) {
        if (child) {
          var previous = child;
          child = null;
          activeContext = null;
          previous.destroy();
        }
        activeContext = context;
        child = createEngine(video, { url: segment.url, type: segment.type }, function (mediaState) {
          if (!matches(context)) return;
          if (typeof options.onMediaState === "function") {
            try { options.onMediaState(Object.assign({}, mediaState, context)); } catch (error) {}
          }
          if (mediaState.mediaStatus === "error" && eventSink) {
            eventSink({ generation: context.generation, segmentId: context.segmentId, type: "error",
              error: playbackError("media-error", mediaState.message || "媒体播放失败，时间线已停止。") });
          }
        }, { autoplay: false });
        return child.start().then(function () { return waitForMetadata(context); });
      },
      seekToMs: seekToMs,
      pause: function (context) { if (matches(context)) video.pause(); },
      play: function (context) {
        if (!matches(context) || !child) return Promise.reject(playbackError("stale-generation", "媒体片段代次已过期。"));
        return child.play();
      },
      deactivate: function (context) {
        if (!matches(context)) return;
        var previous = child;
        child = null;
        activeContext = null;
        if (previous) previous.destroy();
      },
      wait: function (durationMs) {
        return new Promise(function (resolve) {
          var item = { timer: null, resolve: resolve };
          item.timer = setTimeout(function () {
            waits = waits.filter(function (value) { return value !== item; });
            resolve();
          }, durationMs);
          waits.push(item);
        });
      },
      cancelPending: function () {
        waits.forEach(function (item) { clearTimeout(item.timer); item.resolve(); });
        waits = [];
      },
    };
  }

  return { create: create, validateTimeline: validateTimeline, createBrowserAdapter: createBrowserAdapter };
})();

var StreamSwitcherPlayback_create = StreamSwitcherPlayback.create;

var StreamSwitcherPlayback_validateTimeline = StreamSwitcherPlayback.validateTimeline;
