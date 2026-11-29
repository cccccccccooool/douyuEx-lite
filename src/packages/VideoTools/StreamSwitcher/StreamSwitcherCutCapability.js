// Session-only browser evidence; never persisted into the timeline/config payload.
// Whole distinct resources use resource-switch. Trims require container keyframes AND real seeks.
var StreamSwitcherCutCapability = (function () {
    "use strict";

    var TRIM_TOLERANCE_MS = 40, MAX_WEBM_BYTES = 8 * 1024 * 1024;
    function distinctResources(input) {
        var segments = input && input.segments || [];
        return segments.length > 1 && new Set(segments.map(function (item) { return item.url; })).size === segments.length;
    }
    function fullResource(segment, proof) {
        return !!segment && !!proof && proof.verified === true && proof.basis === "resource-switch" &&
            proof.url === segment.url && proof.type === segment.type && proof.readyState >= 3 &&
            proof.videoWidth > 0 && proof.videoHeight > 0 && Number.isFinite(proof.durationMs) && proof.durationMs > 0 &&
            segment.inPointMs === 0 && segment.outPointMs !== null &&
            Math.abs(segment.outPointMs - proof.durationMs) <= 0.001;
    }
    function trimBoundary(segment, proof, pointMs) {
        return !!segment && !!proof && proof.verified === true && proof.basis === "trim-confirmed" &&
            proof.url === segment.url && proof.type === segment.type && proof.pointMs === pointMs &&
            Number.isFinite(proof.measuredMs) && Number.isFinite(proof.toleranceMs) && proof.toleranceMs >= 0 &&
            Math.abs(proof.measuredMs - pointMs) <= proof.toleranceMs &&
            (proof.frameTimeMs === null || (Number.isFinite(proof.frameTimeMs) && Math.abs(proof.frameTimeMs - pointMs) <= proof.toleranceMs)) &&
            proof.boundaryBasis === "webm-block-keyframe" && proof.keyframeMs === pointMs &&
            !!proof.seekableMs && proof.seekableMs.start <= segment.inPointMs && proof.seekableMs.end >= segment.outPointMs;
    }

    // Read EBML element boundaries, never search byte patterns inside compressed frames.
    // Only a single supported video track's non-laced SimpleBlock keyframe flags count.
    function webmKeyframes(buffer) {
        var bytes = new Uint8Array(buffer), scale = 1000000, tracks = [], blocks = [], webm = false;
        function vint(at, keepMarker) {
            if (at >= bytes.length || !bytes[at]) throw new Error("Invalid EBML integer");
            var mask = 128, length = 1;
            while (!(bytes[at] & mask)) { mask /= 2; length++; }
            if (length > 8 || at + length > bytes.length || (keepMarker && length > 4)) throw new Error("Invalid EBML length");
            var value = keepMarker ? bytes[at] : bytes[at] & (mask - 1), unknown = !keepMarker && value === mask - 1;
            for (var i = 1; i < length; i++) { value = value * 256 + bytes[at + i]; unknown = unknown && bytes[at + i] === 255; }
            if (!unknown && !Number.isSafeInteger(value)) throw new Error("Unsafe EBML size");
            return { value: value, length: length, unknown: unknown };
        }
        function uint(start, end) {
            var n = 0;
            for (var i = start; i < end; i++) n = n * 256 + bytes[i];
            if (!Number.isSafeInteger(n)) throw new Error("Unsafe EBML value");
            return n;
        }
        function text(start, end) { return String.fromCharCode.apply(null, bytes.subarray(start, end)); }
        function walk(start, end, track, cluster, depth) {
            if (depth > 5) throw new Error("EBML nesting");
            for (var at = start; at < end;) {
                var id = vint(at, true), size = vint(at + id.length, false), body = at + id.length + size.length;
                if (size.unknown && id.value !== 0x18538067) throw new Error("Unknown EBML extent");
                var next = size.unknown ? end : body + size.value;
                if (next > end || next <= at) throw new Error("Truncated EBML");
                switch (id.value) {
                case 0x4282: webm = text(body, next) === "webm"; break;
                case 0x1a45dfa3: case 0x18538067: case 0x1549a966: case 0x1654ae6b:
                    walk(body, next, track, cluster, depth + 1); break;
                case 0x2ad7b1: scale = uint(body, next); break;
                case 0xae:
                    var entry = {};
                    walk(body, next, entry, cluster, depth + 1); tracks.push(entry); break;
                case 0xd7: if (track) track.number = uint(body, next); break;
                case 0x83: if (track) track.type = uint(body, next); break;
                case 0x86: if (track) track.codec = text(body, next); break;
                case 0x56aa: if (track) track.delay = uint(body, next); break;
                case 0x1f43b675: walk(body, next, track, { time: null }, depth + 1); break;
                case 0xe7: if (cluster) cluster.time = uint(body, next); break;
                case 0xa3:
                    if (!cluster || cluster.time === null) break;
                    var number = vint(body, false), header = body + number.length;
                    if (header + 3 >= next) throw new Error("Truncated video block");
                    var relative = bytes[header] * 256 + bytes[header + 1];
                    if (relative >= 32768) relative -= 65536;
                    var flags = bytes[header + 2];
                    if ((flags & 128) && !(flags & 6)) blocks.push({ track: number.value, time: cluster.time + relative });
                    break;
                }
                at = next;
            }
        }
        if (bytes.length > MAX_WEBM_BYTES) return [];
        try {
            walk(0, bytes.length, null, null, 0);
            var videoTracks = tracks.filter(function (t) { return t.type === 1; });
            if (!webm || videoTracks.length !== 1 || !/^(V_VP8|V_VP9|V_AV1)$/.test(videoTracks[0].codec) || !(scale > 0)) return [];
            var video = videoTracks[0];
            return blocks.filter(function (b) { return b.track === video.number; }).map(function (b) {
                return (b.time * scale - (video.delay || 0)) / 1000000;
            }).filter(function (t) { return Number.isFinite(t) && t >= 0; });
        } catch (ignored) { return []; }
    }

    function probeTimeline(input, options) {
        options = options || {};
        var doc = options.document || document, signal = options.signal;
        var timeoutMs = Math.min(8000, Math.max(1, options.timeoutMs || 8000));
        var seekTimeoutMs = Math.min(8000, Math.max(1, options.seekTimeoutMs || 1500));
        var toleranceMs = Number.isFinite(options.toleranceMs) && options.toleranceMs >= 0 ? options.toleranceMs : TRIM_TOLERANCE_MS;
        var probes = Object.create(null), sources = Object.create(null), videos = [], boundaryChecks = [];
        var cancelled = false, pendingCancel = null, fetchController = null;
        var distinct = distinctResources(input);
        var unique = new Set(input.segments.map(function (s) { return s.url; })).size === input.segments.length;
        function errorFor(code, message, index, segment, mediaErrorCode, edge, proof) {
            var error = new Error(message);
            error.code = code; error.streamSwitcherMessage = message;
            error.path = ["segments", index, edge ? edge === "in" ? "inPointMs" : "outPointMs" : "url"];
            error.segmentId = segment.segmentId; error.segmentIndex = index;
            error.mediaErrorCode = mediaErrorCode || null;
            if (proof) { error.proof = proof; error.pointMs = proof.pointMs; error.measuredMs = proof.measuredMs; error.toleranceMs = proof.toleranceMs; }
            return error;
        }
        function dispose() {
            if (cancelled) return;
            cancelled = true;
            if (signal) signal.removeEventListener("abort", dispose);
            if (fetchController) fetchController.abort();
            if (pendingCancel) pendingCancel();
            videos.forEach(function (video) {
                try { video.pause(); video.removeAttribute("src"); video.load(); } catch (ignored) {}
            });
            videos.length = 0;
        }
        if (signal) signal.addEventListener("abort", dispose, { once: true });
        if (signal && signal.aborted) dispose();

        function probe(segment, index) {
            return new Promise(function (resolve, reject) {
                if (cancelled) return reject(errorFor("probe:cancelled", "媒体探测已取消。", index, segment));
                var video = doc.createElement("video"), settled = false, timer;
                videos.push(video);
                video.preload = "auto"; video.muted = true; video.playsInline = true;
                var events = ["loadedmetadata", "loadeddata", "canplay", "durationchange"];
                function finish(error, result) {
                    if (settled) return;
                    settled = true; clearTimeout(timer);
                    events.forEach(function (name) { video.removeEventListener(name, check); });
                    video.removeEventListener("error", failed); pendingCancel = null;
                    if (error) reject(error); else resolve(result);
                }
                function failed() {
                    var code = video.error && video.error.code || null;
                    var category = code === 4 ? "unsupported-type" : code === 3 ? "decode" : "load";
                    finish(errorFor("probe:" + category, code === 4 ? "浏览器不支持该媒体类型或编码。" : code === 3 ? "视频帧解码失败。" : "媒体加载失败（网络、地址或访问权限）。", index, segment, code));
                }
                function check() {
                    if (video.error) return failed();
                    if (video.readyState < 1) return;
                    var durationMs = Number(video.duration) * 1000;
                    if (!Number.isFinite(durationMs) || durationMs <= 0) return finish(errorFor("probe:duration", "资源时长未知或无效，无法建立片段时钟。", index, segment));
                    if (video.readyState < 3) return;
                    if (!(video.videoWidth > 0 && video.videoHeight > 0)) return finish(errorFor("probe:decode", "浏览器未确认可解码的视频画面。", index, segment));
                    var ranges = [];
                    for (var i = 0; video.seekable && i < video.seekable.length; i++) {
                        var start = video.seekable.start(i) * 1000, end = video.seekable.end(i) * 1000;
                        if (Number.isFinite(start) && Number.isFinite(end) && end > start) ranges.push({ start: start, end: end });
                    }
                    var proof = { verified: true, basis: "resource-switch", url: segment.url, type: segment.type,
                        durationMs: durationMs, videoWidth: video.videoWidth, videoHeight: video.videoHeight, readyState: video.readyState };
                    var suffix = new URL(segment.url).pathname.toLowerCase().match(/\.[^./]+$/);
                    finish(null, { video: video, playable: true, type: segment.type, suffix: suffix ? suffix[0] : "", durationMs: durationMs,
                        seekableMs: video.seekable && video.seekable.length === 1 && ranges.length === 1 ? ranges[0] : null, resourceSwitch: proof });
                }
                pendingCancel = function () { finish(errorFor("probe:cancelled", "媒体探测已取消。", index, segment)); };
                events.forEach(function (name) { video.addEventListener(name, check); });
                video.addEventListener("error", failed);
                timer = setTimeout(function () { finish(errorFor("probe:timeout", "媒体探测超时（上限 " + timeoutMs + " ms）。", index, segment)); }, timeoutMs);
                try { video.src = segment.url; video.load(); check(); }
                catch (error) { finish(errorFor("probe:load", "媒体资源无法加载。", index, segment)); }
            });
        }

        async function keyframes(segment) {
            var fetchMedia = options.fetch || (typeof fetch === "function" ? fetch : null);
            if (!fetchMedia || segment.type !== "native" || !/\.webm(?:[?#]|$)/i.test(segment.url)) return [];
            fetchController = new AbortController();
            var timer = setTimeout(function () { fetchController && fetchController.abort(); }, timeoutMs), reader = null;
            try {
                var response = await fetchMedia(segment.url, { signal: fetchController.signal, headers: { Range: "bytes=0-" + (MAX_WEBM_BYTES - 1) } });
                if (!response.ok || Number(response.headers.get("content-length")) > MAX_WEBM_BYTES || !response.body) return [];
                // A partial file cannot prove absence of later keyframes or tracks.
                var extent = response.headers.get("content-range");
                if (response.status === 206 && (!extent || !/^bytes 0-(\d+)\/\d+$/.test(extent) || Number(extent.split("/")[1]) > MAX_WEBM_BYTES)) return [];
                reader = response.body.getReader();
                var chunks = [], total = 0;
                while (true) {
                    var chunk = await reader.read();
                    if (chunk.done) break;
                    total += chunk.value.byteLength;
                    if (total > MAX_WEBM_BYTES) return [];
                    chunks.push(chunk.value);
                }
                var bytes = new Uint8Array(total), cursor = 0;
                chunks.forEach(function (chunk) { bytes.set(chunk, cursor); cursor += chunk.byteLength; });
                return webmKeyframes(bytes.buffer);
            } catch (ignored) { return []; }
            finally { if (reader) { try { await reader.cancel(); } catch (ignored) {} } clearTimeout(timer); fetchController.abort(); fetchController = null; }
        }

        function seekPoint(segment, index, result, edge, times) {
            var pointMs = edge === "in" ? segment.inPointMs : segment.outPointMs, video = result.video;
            return new Promise(function (resolve, reject) {
                var settled = false, seeked = false, frameTimeMs = null, frameId = null, timer;
                var proof = { verified: false, basis: "trim-confirmed", pointMs: pointMs, measuredMs: null,
                    toleranceMs: toleranceMs, frameTimeMs: null, keyframeMs: times.indexOf(pointMs) >= 0 ? pointMs : null,
                    boundaryBasis: "webm-block-keyframe", url: segment.url, type: segment.type, seekableMs: result.seekableMs };
                function finish(reason) {
                    if (settled) return;
                    settled = true; clearTimeout(timer);
                    video.removeEventListener("seeked", onSeeked); video.removeEventListener("error", onError);
                    if (frameId !== null && typeof video.cancelVideoFrameCallback === "function") video.cancelVideoFrameCallback(frameId);
                    pendingCancel = null;
                    proof.measuredMs = Number.isFinite(Number(video.currentTime)) ? Number(video.currentTime) * 1000 : null;
                    proof.frameTimeMs = frameTimeMs;
                    proof.reason = reason || null; proof.verified = !reason;
                    boundaryChecks.push(Object.assign({ segmentId: segment.segmentId, edge: edge, targetMs: pointMs, actualMs: proof.measuredMs }, proof));
                    if (reason) reject(errorFor(reason, reason === "trim-seek-timeout" ? "裁剪切点 seek/呈现帧确认超时。" : reason === "probe:cancelled" ? "媒体探测已取消。" : "裁剪切点不是已知关键帧，或实际定位偏差超过 " + toleranceMs + " ms。", index, segment, null, edge, proof));
                    else resolve(proof);
                }
                function check() {
                    if (!seeked || video.seeking || (typeof video.requestVideoFrameCallback === "function" && frameTimeMs === null)) return;
                    var actual = Number(video.currentTime) * 1000;
                    finish(!Number.isFinite(actual) || Math.abs(actual - pointMs) > toleranceMs ||
                        (frameTimeMs !== null && Math.abs(frameTimeMs - pointMs) > toleranceMs) || proof.keyframeMs === null ? "trim-point-not-keyframe" : null);
                }
                function onSeeked() { seeked = true; check(); }
                function onError() { finish("trim-point-out-of-range"); }
                video.addEventListener("seeked", onSeeked); video.addEventListener("error", onError);
                if (typeof video.requestVideoFrameCallback === "function") {
                    frameId = video.requestVideoFrameCallback(function (now, metadata) {
                        frameTimeMs = Number.isFinite(metadata.mediaTime) ? metadata.mediaTime * 1000 : null; check();
                    });
                }
                pendingCancel = function () { finish("probe:cancelled"); };
                timer = setTimeout(function () { finish("trim-seek-timeout"); }, seekTimeoutMs);
                // Always issue a real seek, even when currentTime already equals the requested point.
                try { video.currentTime = pointMs / 1000; } catch (ignored) { finish("trim-point-out-of-range"); }
            });
        }

        return (async function () {
            try {
                for (var index = 0; index < input.segments.length; index++) {
                    var segment = input.segments[index], result = await probe(segment, index);
                    if (cancelled) throw errorFor("probe:cancelled", "媒体探测已取消。", index, segment);
                    probes[segment.segmentId] = result;
                    var source = sources[segment.segmentId] = { durationMs: result.durationMs, seekableMs: result.seekableMs,
                        resourceSwitch: distinct ? result.resourceSwitch : null };
                    var trimmed = segment.outPointMs !== null && segment.outPointMs <= result.durationMs &&
                        (segment.inPointMs > 0 || segment.outPointMs < result.durationMs - 0.001);
                    if (!trimmed || !unique) continue;
                    if (!result.seekableMs || result.seekableMs.start > segment.inPointMs || result.seekableMs.end < segment.outPointMs) {
                        throw errorFor("seekable-range", "唯一 seekable 范围必须同时覆盖裁剪入点和出点。", index, segment);
                    }
                    var times = await keyframes(segment);
                    if (cancelled) throw errorFor("probe:cancelled", "媒体探测已取消。", index, segment);
                    // Missing metadata never becomes keyframe evidence from a successful accurate seek.
                    if (!times.length) continue;
                    source.keyframeTimesMs = times;
                    var inProof = await seekPoint(segment, index, result, "in", times);
                    var outProof = await seekPoint(segment, index, result, "out", times);
                    // Return to the entry point and confirm it again after the outgoing seek.
                    inProof = await seekPoint(segment, index, result, "in", times);
                    result.trimConfirmed = source.trimConfirmed = { in: inProof, out: outProof };
                }
                return { context: { multiUrlSupported: distinct, sources: sources }, probes: probes, boundaryChecks: boundaryChecks, dispose: dispose,
                    verifyBoundary: function (segment, edge, pointMs) {
                        var result = probes[segment.segmentId];
                        if (!cancelled && distinct && result && fullResource(segment, result.resourceSwitch)) {
                            return { verified: true, basis: "resource-switch", pointMs: pointMs, mediaTimeMs: pointMs, resource: result.resourceSwitch };
                        }
                        var proof = result && result.trimConfirmed && result.trimConfirmed[edge];
                        return !cancelled && trimBoundary(segment, proof, pointMs) ? proof : null;
                    },
                    verifyResourceSwitch: function (from, to) {
                        var left = probes[from.segmentId], right = probes[to.segmentId];
                        var verified = !cancelled && distinct && left && right && fullResource(from, left.resourceSwitch) && fullResource(to, right.resourceSwitch);
                        return { verified: !!verified, basis: "resource-switch", from: left && left.resourceSwitch, to: right && right.resourceSwitch };
                    } };
            } catch (error) { dispose(); throw error; }
        })();
    }
    return { probeTimeline: probeTimeline, fullResource: fullResource, distinctResources: distinctResources,
        trimBoundary: trimBoundary, webmKeyframes: webmKeyframes, TRIM_TOLERANCE_MS: TRIM_TOLERANCE_MS };
})();
