// Playback positions and source identities are session-only; never persist this state.
var StreamSwitcherSync_MAX_OFFSET_SECONDS = 60;
var StreamSwitcherSync_SEEK_TOLERANCE_SECONDS = 0.25;
var StreamSwitcherSync_SEEK_TIMEOUT_MS = 1500;
var StreamSwitcherSync_LIVE_EDGE_MARGIN_SECONDS = 0.5;

/* V3 audio mapping helpers. They intentionally do not infer an offset from currentTime. */
function StreamSwitcherSync_mapAudioTime(clockAnchor, videoTimelineMs, audioDelayMs, source) {
    if (!clockAnchor || typeof clockAnchor !== "object" ||
        typeof videoTimelineMs !== "number" || !Number.isFinite(videoTimelineMs) || videoTimelineMs < 0 ||
        typeof audioDelayMs !== "number" || !Number.isFinite(audioDelayMs) ||
        typeof clockAnchor.videoTimelineMs !== "number" || !Number.isFinite(clockAnchor.videoTimelineMs) || clockAnchor.videoTimelineMs < 0) {
        return { ok: false, reason: "clock-unavailable", mappedAudioMs: null, targetAudioMs: null, basis: "unknown" };
    }
    if (source !== undefined && source !== "original" && source !== "external") {
        return { ok: false, reason: "clock-unavailable", mappedAudioMs: null, targetAudioMs: null, basis: "unknown" };
    }
    const basis = ["program-date-time", "session-anchor", "receive-estimate", "unknown"].includes(clockAnchor.basis) ? clockAnchor.basis : "unknown";
    const key = source === "external" ? "externalMediaTimeMs" : "originalMediaTimeMs";
    const mediaTimeMs = clockAnchor[key];
    if (basis === "unknown" || typeof mediaTimeMs !== "number" || !Number.isFinite(mediaTimeMs) || mediaTimeMs < 0) {
        return { ok: false, reason: "clock-unavailable", mappedAudioMs: null, targetAudioMs: null, basis };
    }
    const mappedAudioMs = mediaTimeMs + videoTimelineMs - clockAnchor.videoTimelineMs;
    const targetAudioMs = mappedAudioMs - audioDelayMs;
    if (!Number.isFinite(mappedAudioMs) || !Number.isFinite(targetAudioMs)) {
        return { ok: false, reason: "clock-unavailable", mappedAudioMs: null, targetAudioMs: null, basis };
    }
    return { ok: true, reason: "", mappedAudioMs, targetAudioMs, basis };
}

function StreamSwitcherSync_readMediaSeekableMs(video) {
    try {
        const range = video && video.seekable;
        if (!range || range.length !== 1) return null;
        const start = range.start(0) * 1000;
        const end = range.end(0) * 1000;
        if (![start, end].every(value => typeof value === "number" && Number.isFinite(value)) || start < 0 || end <= start) return null;
        return { start, end };
    } catch (error) { return null; }
}

function StreamSwitcherSync_eventIsCurrent(event, generation, segmentId) {
    if (!event || typeof event !== "object") return true;
    if (generation !== undefined && generation !== null && event.generation !== undefined && event.generation !== generation) return false;
    if (segmentId !== undefined && segmentId !== null && event.segmentId !== undefined && event.segmentId !== segmentId) return false;
    return true;
}

function StreamSwitcherSync_offset(value) {
    if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > StreamSwitcherSync_MAX_OFFSET_SECONDS) {
        throw new TypeError("相对延迟必须是 -60 到 60 秒之间的有限数值。");
    }
    return Object.is(value, -0) ? 0 : value;
}

function StreamSwitcherSync_validSnapshot(snapshot, allowSeeking) {
    if (!snapshot || !["original", "external"].includes(snapshot.role) ||
        !Number.isFinite(snapshot.currentTime) || !Number.isFinite(snapshot.readyState) || snapshot.readyState < 2 ||
        typeof snapshot.paused !== "boolean" || typeof snapshot.seeking !== "boolean" || (!allowSeeking && snapshot.seeking)) return "not-ready";
    const range = snapshot.seekable;
    if (!range || !Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start < 0 || range.end <= range.start ||
        snapshot.currentTime < range.start || snapshot.currentTime > range.end) return "not-seekable";
    return "";
}

function StreamSwitcherSync_readSnapshot(role, video, allowSeeking) {
    const reject = (reason, detail) => ({ ok: false, role, reason, detail: detail || reason, snapshot: null });
    try {
        if (!video || !["original", "external"].includes(role)) return reject("not-ready");
        if (video.readyState < 2 || !Number.isFinite(video.currentTime)) return reject("not-ready");
        if (video.seeking && !allowSeeking) return reject("not-ready", "seeking");
        const ranges = video.seekable;
        if (!ranges || ranges.length !== 1) return reject("not-seekable", ranges && ranges.length > 1 ? "multiple-ranges" : "not-seekable");
        const snapshot = {
            role, currentTime: video.currentTime, seekable: { start: ranges.start(0), end: ranges.end(0) },
            paused: video.paused, seeking: video.seeking, readyState: video.readyState,
        };
        const reason = StreamSwitcherSync_validSnapshot(snapshot, allowSeeking);
        return reason ? reject(reason) : { ok: true, role, reason: "", detail: "", snapshot };
    } catch (error) {
        return reject("not-seekable");
    }
}

// Positive delta rewinds; negative delta withdraws only the controller's prior rewind.
function StreamSwitcherSync_planRewind(snapshot, requested) {
    const reason = StreamSwitcherSync_validSnapshot(snapshot);
    if (reason || !Number.isFinite(requested)) return { ok: false, reason: reason || "not-ready" };
    const from = snapshot.currentTime;
    const to = Math.max(snapshot.seekable.start, Math.min(snapshot.seekable.end, from - requested));
    const applied = from - to;
    const clamped = Math.abs(applied - requested) > 1e-7;
    return { ok: true, role: snapshot.role, from, to, requested, applied, clamped, limitedBy: clamped ? "seekable-range" : null };
}

function StreamSwitcherSync_planLiveEdge(snapshot) {
    const reason = StreamSwitcherSync_validSnapshot(snapshot);
    if (reason) return { ok: false, reason };
    const range = snapshot.seekable;
    const margin = Math.min(StreamSwitcherSync_LIVE_EDGE_MARGIN_SECONDS, (range.end - range.start) / 4);
    const to = range.end - margin;
    return { ok: true, role: snapshot.role, from: snapshot.currentTime, to, requested: to - snapshot.currentTime, clamped: false, limitedBy: null };
}

function StreamSwitcherSync_create(options) {
    options = options || {};
    const media = options.videos || {};
    const roles = ["original", "external"];
    if (!media.original || !media.external || media.original === media.external || roles.some(role =>
        typeof media[role].addEventListener !== "function" || typeof media[role].removeEventListener !== "function")) {
        throw new TypeError("同步控制需要两个独立的视频元素。");
    }
    const state = {
        phase: "idle", requestedOffsetSeconds: 0, appliedRewindSeconds: { original: 0, external: 0 },
        effectiveOffsetSeconds: 0, limitedBy: null, estimate: null, lastVerifiedAt: null,
    };
    const owned = { original: null, external: null };
    const unconfirmed = { original: null, external: null };
    const listeners = [];
    const sourceKeys = {};
    let destroyed = false;
    let task = null;
    const clone = () => ({ ...state, appliedRewindSeconds: { ...state.appliedRewindSeconds } });
    const current = () => !destroyed && (typeof options.isCurrent !== "function" || options.isCurrent() !== false);
    const effective = () => { state.effectiveOffsetSeconds = state.appliedRewindSeconds.original - state.appliedRewindSeconds.external; };
    const notify = () => { if (current() && typeof options.onChange === "function") options.onChange(clone()); };
    const message = text => { if (current() && typeof options.onMessage === "function") options.onMessage(text); };
    const sourceKey = video => {
        try { return String(video.currentSrc || "") + "\n" + String(video.getAttribute ? video.getAttribute("src") || "" : video.src || ""); }
        catch (error) { return ""; }
    };

    function cancel(reason) {
        if (!task) return;
        task.cancelled = true;
        task.reason = reason;
        for (const role of roles) if (owned[role]) owned[role].finish(reason);
    }

    function resetBaseline(text) {
        if (destroyed) return;
        cancel("baseline-reset");
        state.phase = "idle";
        state.requestedOffsetSeconds = 0;
        state.appliedRewindSeconds = { original: 0, external: 0 };
        for (const role of roles) unconfirmed[role] = null;
        state.limitedBy = null;
        state.estimate = null;
        state.lastVerifiedAt = null;
        for (const role of roles) sourceKeys[role] = sourceKey(media[role]);
        effective();
        notify();
        if (text) message(text);
    }

    function refresh() {
        if (!current()) return;
        if (roles.some(role => sourceKey(media[role]) !== sourceKeys[role])) {
            resetBaseline("媒体源已更换，已清空同步基线，请重新调整。");
        } else {
            for (const role of roles) {
                const late = unconfirmed[role];
                const read = late && StreamSwitcherSync_readSnapshot(role, media[role]);
                if (!read || !read.ok) continue;
                unconfirmed[role] = null;
                account(role, late.plan, { confirmed: true, currentTime: read.snapshot.currentTime });
                state.phase = "partial";
                message("超时后的定位现已确认；已更新实际手动延迟，请重新确认请求值或撤销偏移。");
            }
            notify();
        }
    }

    function listen(video, name, handler) {
        video.addEventListener(name, handler);
        listeners.push(() => video.removeEventListener(name, handler));
    }

    for (const role of roles) {
        const video = media[role];
        sourceKeys[role] = sourceKey(video);
        listen(video, "seeking", () => {
            const pending = owned[role] || unconfirmed[role];
            if (pending && Math.abs(video.currentTime - pending.plan.to) <= StreamSwitcherSync_SEEK_TOLERANCE_SECONDS) return;
            resetBaseline("检测到" + (role === "original" ? "原直播" : "外部流") + "在面板外定位，已清空同步基线，请重新调整。");
        });
        for (const name of ["emptied", "loadstart", "error", "ended"]) listen(video, name, () => resetBaseline("媒体源已变化或播放中断，已清空同步基线，请重新调整。"));
        for (const name of ["progress", "loadedmetadata", "durationchange", "seeked", "canplay"]) listen(video, name, refresh);
    }

    function seek(role, plan, token) {
        if (Math.abs(plan.to - plan.from) < 1e-7) return Promise.resolve({ ok: true, confirmed: true, currentTime: plan.from, reason: "" });
        return new Promise(resolve => {
            const video = media[role];
            let settled = false;
            let timer;
            const check = () => {
                if (!current() || token.cancelled) return finish("cancelled");
                if (sourceKey(video) !== sourceKeys[role]) return resetBaseline("媒体源已更换，已清空同步基线，请重新调整。");
                if (!video.seeking) finish("");
            };
            const finish = reason => {
                if (settled) return;
                if ((!reason || reason === "seek-timeout") && sourceKey(video) !== sourceKeys[role]) {
                    resetBaseline("媒体源已更换，已清空同步基线，请重新调整。");
                    return;
                }
                if (!current() || token.cancelled) reason = token.reason || "cancelled";
                settled = true;
                clearTimeout(timer);
                video.removeEventListener("seeked", check);
                video.removeEventListener("timeupdate", check);
                const read = StreamSwitcherSync_readSnapshot(role, video);
                const confirmed = !reason || reason === "seek-timeout";
                const actual = read.ok && confirmed ? read.snapshot.currentTime : null;
                const ok = actual !== null && Math.abs(actual - plan.to) <= StreamSwitcherSync_SEEK_TOLERANCE_SECONDS;
                if (reason === "seek-timeout" && actual === null) unconfirmed[role] = { plan, token };
                if (owned[role] && owned[role].token === token) owned[role] = null;
                resolve({ ok, confirmed: actual !== null, currentTime: actual, reason: ok ? "" : reason || "seek-failed" });
            };
            owned[role] = { plan, token, finish };
            video.addEventListener("seeked", check);
            video.addEventListener("timeupdate", check);
            timer = setTimeout(() => finish("seek-timeout"), StreamSwitcherSync_SEEK_TIMEOUT_MS);
            try {
                video.currentTime = plan.to;
                // Some native sources confirm immediately without entering a seeking state.
                if (!video.seeking && Math.abs(video.currentTime - plan.from) > 1e-7) check();
            } catch (error) { finish("seek-failed"); }
        });
    }

    function account(role, plan, result) {
        if (!result.confirmed || !Number.isFinite(result.currentTime)) return;
        // Count only movement in the requested direction, bounded by the validated plan.
        const direction = Math.sign(plan.from - plan.to);
        const movement = direction * Math.max(0, Math.min(Math.abs(plan.from - plan.to), direction * (plan.from - result.currentTime)));
        state.appliedRewindSeconds[role] = Math.max(0, state.appliedRewindSeconds[role] + movement);
        effective();
    }

    function finishOffset(outcomes) {
        const target = { original: Math.max(0, state.requestedOffsetSeconds), external: Math.max(0, -state.requestedOffsetSeconds) };
        const incomplete = roles.some(role => Math.abs(target[role] - state.appliedRewindSeconds[role]) > 1e-6);
        const failures = outcomes.filter(item => !item.ok);
        const changed = outcomes.some(item => item.changed);
        state.limitedBy = outcomes.some(item => item.limitedBy === "seekable-range") ? "seekable-range" :
            failures.some(item => item.reason === "not-ready") ? "not-ready" : failures.some(item => item.reason === "not-seekable") ? "not-seekable" : null;
        state.phase = failures.length && !changed ? "failed" : failures.length || incomplete ? "partial" : "done";
        effective();
        if (state.phase === "done") message(state.effectiveOffsetSeconds === 0 ? "手动偏移已撤销；这不代表两路内容已经对齐。" :
            "已手动延迟" + (state.effectiveOffsetSeconds > 0 ? "原直播 " : "外部流 ") + Math.abs(state.effectiveOffsetSeconds).toFixed(1) + " 秒；这不是内容差值的测量结果。");
        else if (state.limitedBy === "seekable-range") message("请求 " + state.requestedOffsetSeconds.toFixed(1) + " 秒，实际相对偏移 " + state.effectiveOffsetSeconds.toFixed(1) + " 秒；缓冲范围不足，未撤回的逐路延迟仍保留。");
        else if (!failures.length) message("请求 " + state.requestedOffsetSeconds.toFixed(1) + " 秒，实际相对偏移 " + state.effectiveOffsetSeconds.toFixed(1) + " 秒；媒体确认的位置未精确达到请求值。");
        else message("手动偏移" + (state.phase === "partial" ? "部分完成" : "失败") + "：" + outcomes.filter(item => !item.ok).map(item =>
            (item.role === "original" ? "原直播" : "外部流") + "（" + ({ "not-ready": "未就绪或正在定位", "not-seekable": "无唯一可用缓冲范围", "seek-timeout": "定位超时", "seek-failed": "定位未达到目标" }[item.reason] || "定位失败") + "）").join("、") + "。实际延迟以已确认的结果为准。");
    }

    async function run(kind, requested) {
        if (kind === "offset") requested = StreamSwitcherSync_offset(requested);
        if (!current() || task) return clone();
        refresh();
        const token = { cancelled: false, reason: "" };
        task = token;
        const outcomes = [];
        state.phase = "planning";
        state.limitedBy = null;
        state.estimate = null;
        state.lastVerifiedAt = null;
        if (kind === "offset") state.requestedOffsetSeconds = requested;
        notify();
        try {
            const target = { original: Math.max(0, requested || 0), external: Math.max(0, -(requested || 0)) };
            // Withdraw existing rewinds first when crossing from a positive to negative offset or vice versa.
            const order = roles.slice().sort((a, b) => (target[a] - state.appliedRewindSeconds[a]) - (target[b] - state.appliedRewindSeconds[b]));
            for (const role of kind === "edge" ? roles : order) {
                if (token.cancelled || !current()) break;
                const delta = target[role] - state.appliedRewindSeconds[role];
                if (kind === "offset" && Math.abs(delta) < 1e-7) continue;
                const read = StreamSwitcherSync_readSnapshot(role, media[role]);
                if (!read.ok) { outcomes.push({ role, ok: false, reason: read.reason }); continue; }
                const plan = kind === "edge" ? StreamSwitcherSync_planLiveEdge(read.snapshot) : StreamSwitcherSync_planRewind(read.snapshot, delta);
                if (!plan.ok) { outcomes.push({ role, ok: false, reason: plan.reason }); continue; }
                state.phase = "applying";
                notify();
                const result = await seek(role, plan, token);
                if (token.cancelled || !current()) break;
                const before = state.appliedRewindSeconds[role];
                if (kind === "edge" && result.ok) state.appliedRewindSeconds[role] = 0;
                else account(role, plan, result);
                outcomes.push({ role, ok: result.ok, reason: result.reason, limitedBy: plan.limitedBy, changed: Math.abs(before - state.appliedRewindSeconds[role]) > 1e-7 });
            }
            if (token.cancelled || !current()) {
                if (token.reason !== "baseline-reset") state.phase = "cancelled";
            } else if (kind === "offset") finishOffset(outcomes);
            else {
                const failures = outcomes.filter(item => !item.ok);
                state.requestedOffsetSeconds = 0;
                state.phase = failures.length === roles.length ? "failed" : failures.length ? "partial" : "done";
                state.limitedBy = failures.length && ["not-ready", "not-seekable"].includes(failures[0].reason) ? failures[0].reason : null;
                effective();
                message(failures.length ? "追到直播边缘" + (state.phase === "partial" ? "部分完成" : "失败") + "：" + failures.map(item => (item.role === "original" ? "原直播" : "外部流") + "未能跳转").join("、") + "；未跳转路的手动延迟仍保留。" : "两路已分别追到各自直播边缘；这不代表两路内容已经对齐。");
            }
        } finally {
            if (task === token) task = null;
            notify();
        }
        return clone();
    }

    function capabilities(requested) {
        requested = StreamSwitcherSync_offset(requested === undefined ? state.requestedOffsetSeconds : requested);
        const target = { original: Math.max(0, requested), external: Math.max(0, -requested) };
        const result = { canApply: false, canSeekEdge: false, busy: !!task || destroyed };
        for (const role of roles) {
            const read = StreamSwitcherSync_readSnapshot(role, media[role]);
            const needsApply = Math.abs(target[role] - state.appliedRewindSeconds[role]) > 1e-7;
            result[role] = { available: read.ok, reason: read.reason, detail: read.detail, snapshot: read.snapshot, needsApply };
            result.canApply = result.canApply || (read.ok && needsApply);
            result.canSeekEdge = result.canSeekEdge || read.ok;
        }
        return result;
    }

    function destroy() {
        if (destroyed) return { restored: [], remaining: { ...state.appliedRewindSeconds } };
        // Capture an in-flight write before cancel removes its listeners. No work survives destroy.
        const pending = { original: owned.original || unconfirmed.original, external: owned.external || unconfirmed.external };
        destroyed = true;
        cancel("cancelled");
        task = null;
        for (const role of roles) unconfirmed[role] = null;
        listeners.splice(0).forEach(remove => remove());
        const restored = [];
        for (const role of roles) {
            const video = media[role];
            if (video.isConnected === false || sourceKey(video) !== sourceKeys[role] ||
                (typeof options.canRestore === "function" && options.canRestore(role) === false)) continue;
            const read = StreamSwitcherSync_readSnapshot(role, video, true);
            if (!read.ok) continue;
            let rewind = state.appliedRewindSeconds[role];
            if (pending[role]) rewind += pending[role].plan.from - read.snapshot.currentTime;
            if (Math.abs(rewind) < 1e-7) continue;
            const snapshot = { ...read.snapshot, seeking: false };
            const plan = StreamSwitcherSync_planRewind(snapshot, -rewind);
            if (!plan.ok || Math.abs(plan.to - plan.from) < 1e-7) continue;
            try {
                video.currentTime = plan.to;
                restored.push(role);
                // A best-effort restore is only reported as confirmed when the media is no longer seeking.
                if (!video.seeking && Math.abs(video.currentTime - plan.to) <= StreamSwitcherSync_SEEK_TOLERANCE_SECONDS) {
                    state.appliedRewindSeconds[role] = Math.max(0, rewind - (video.currentTime - plan.from));
                    pending[role] = null;
                }
            } catch (error) {}
        }
        effective();
        state.phase = "cancelled";
        return { restored, remaining: { ...state.appliedRewindSeconds }, unconfirmed: { original: !!pending.original, external: !!pending.external } };
    }

    return {
        getState: clone, getCapabilities: capabilities, isBusy: () => !!task || false,
        applyOffset: requested => run("offset", requested), undoOffset: () => run("offset", 0),
        seekLiveEdge: () => run("edge"), resetBaseline, refresh, destroy,
        mapAudioTime: StreamSwitcherSync_mapAudioTime,
        readMediaSeekableMs: StreamSwitcherSync_readMediaSeekableMs,
        eventIsCurrent: StreamSwitcherSync_eventIsCurrent,
        createAudioSync: options => {
            if (typeof StreamSwitcherAudioSync_create !== "function") throw new Error("音频同步模块未加载。");
            return StreamSwitcherAudioSync_create(options);
        },
    };
}
