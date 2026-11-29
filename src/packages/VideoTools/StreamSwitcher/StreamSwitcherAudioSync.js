/* V3 audio clock mapping and compensation. Session-only; never persist this state. */
function StreamSwitcherAudioSync_isFinite(value) {
    return typeof value === "number" && Number.isFinite(value);
}

function StreamSwitcherAudioSync_clone(value) {
    if (value === null || value === undefined || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(StreamSwitcherAudioSync_clone);
    const result = {};
    Object.keys(value).forEach(key => { result[key] = StreamSwitcherAudioSync_clone(value[key]); });
    return result;
}

function StreamSwitcherAudioSync_validateDelay(value) {
    if (!StreamSwitcherAudioSync_isFinite(value)) throw new TypeError("audioDelayMs 必须是有限数值。");
    return Object.is(value, -0) ? 0 : value;
}

function StreamSwitcherAudioSync_validateAnchor(anchor) {
    if (!anchor || typeof anchor !== "object") return null;
    const basis = ["program-date-time", "session-anchor", "receive-estimate", "unknown"].includes(anchor.basis) ? anchor.basis : "unknown";
    const videoTimelineMs = StreamSwitcherAudioSync_isFinite(anchor.videoTimelineMs) ? anchor.videoTimelineMs : null;
    const originalMediaTimeMs = StreamSwitcherAudioSync_isFinite(anchor.originalMediaTimeMs) ? anchor.originalMediaTimeMs : null;
    const externalMediaTimeMs = StreamSwitcherAudioSync_isFinite(anchor.externalMediaTimeMs) ? anchor.externalMediaTimeMs : null;
    if (videoTimelineMs === null || originalMediaTimeMs === null || videoTimelineMs < 0 || originalMediaTimeMs < 0 ||
        (externalMediaTimeMs !== null && externalMediaTimeMs < 0)) return null;
    return {
        videoTimelineMs, originalMediaTimeMs, externalMediaTimeMs,
        monotonicMs: StreamSwitcherAudioSync_isFinite(anchor.monotonicMs) ? anchor.monotonicMs : null,
        programDateTimeMs: StreamSwitcherAudioSync_isFinite(anchor.programDateTimeMs) ? anchor.programDateTimeMs : null,
        basis,
    };
}

/* Positive delay means the selected audio is late: seek it to an earlier time. */
function StreamSwitcherAudioSync_mapAudioTarget(anchor, videoTimelineMs, audioDelayMs, source) {
    const normalized = StreamSwitcherAudioSync_validateAnchor(anchor);
    const delay = StreamSwitcherAudioSync_validateDelay(audioDelayMs);
    if (!normalized || !StreamSwitcherAudioSync_isFinite(videoTimelineMs) || videoTimelineMs < 0) {
        return { ok: false, reason: "clock-unavailable", mappedAudioMs: null, targetAudioMs: null, basis: "unknown" };
    }
    source = source === undefined || source === null ? "original" : source;
    if (source !== "original" && source !== "external") {
        return { ok: false, reason: "clock-unavailable", mappedAudioMs: null, targetAudioMs: null, basis: normalized.basis };
    }
    const sourceTime = source === "external" ? normalized.externalMediaTimeMs : normalized.originalMediaTimeMs;
    if (sourceTime === null || normalized.basis === "unknown") {
        return { ok: false, reason: "clock-unavailable", mappedAudioMs: null, targetAudioMs: null, basis: normalized.basis };
    }
    const mappedAudioMs = sourceTime + videoTimelineMs - normalized.videoTimelineMs;
    const targetAudioMs = mappedAudioMs - delay;
    if (!StreamSwitcherAudioSync_isFinite(mappedAudioMs) || !StreamSwitcherAudioSync_isFinite(targetAudioMs)) {
        return { ok: false, reason: "clock-unavailable", mappedAudioMs: null, targetAudioMs: null, basis: normalized.basis };
    }
    return { ok: true, reason: "", mappedAudioMs, targetAudioMs, basis: normalized.basis };
}

function StreamSwitcherAudioSync_mediaTimeMs(media) {
    try {
        return media && StreamSwitcherAudioSync_isFinite(media.currentTime) && media.currentTime >= 0 ? media.currentTime * 1000 : null;
    } catch (error) { return null; }
}

function StreamSwitcherAudioSync_readRangeMs(media) {
    // A cached/input range is only a snapshot, never authority for a new seek.
    // Compensation is safe only against the media element's current unique range.
    try {
        const ranges = media && media.seekable;
        if (!ranges || !Number.isInteger(ranges.length) || ranges.length !== 1) return null;
        const start = ranges.start(0) * 1000;
        const end = ranges.end(0) * 1000;
        if (StreamSwitcherAudioSync_isFinite(start) && StreamSwitcherAudioSync_isFinite(end) && start >= 0 && end > start) return { start, end };
    } catch (error) {}
    return null;
}

function StreamSwitcherAudioSync_now(options) {
    if (typeof options.now === "function") {
        try { const value = options.now(); if (StreamSwitcherAudioSync_isFinite(value)) return value; } catch (error) {}
    }
    try {
        if (typeof performance !== "undefined" && performance && typeof performance.now === "function") return performance.now();
    } catch (error) {}
    return Date.now();
}

function StreamSwitcherAudioSync_create(options) {
    options = options || {};
    const input = options.input && typeof options.input === "object" ? options.input : {};
    const suppliedTracks = input.tracks || options.tracks || {};
    const media = options.media || options.videos || {};
    const roles = ["original", "external"];
    const timeoutMs = StreamSwitcherAudioSync_isFinite(options.seekTimeoutMs) && options.seekTimeoutMs >= 0 ? options.seekTimeoutMs : 1500;
    const toleranceMs = StreamSwitcherAudioSync_isFinite(options.seekToleranceMs) && options.seekToleranceMs >= 0 ? options.seekToleranceMs : 250;
    const verificationMs = StreamSwitcherAudioSync_isFinite(options.seekVerificationMs) && options.seekVerificationMs >= 0 ? options.seekVerificationMs : 250;
    const setTimer = options.setTimeout || (typeof setTimeout === "function" ? setTimeout : null);
    const clearTimer = options.clearTimeout || (typeof clearTimeout === "function" ? clearTimeout : null);
    const setVerificationTimer = options.setVerificationTimeout || (typeof setTimeout === "function" ? setTimeout : null);
    const clearVerificationTimer = options.clearVerificationTimeout || (typeof clearTimeout === "function" ? clearTimeout : null);
    const notifyChange = typeof options.onChange === "function" ? options.onChange : null;
    const isCurrent = typeof options.isCurrent === "function" ? options.isCurrent : () => true;

    let anchor = StreamSwitcherAudioSync_validateAnchor(input.clockAnchor || options.clockAnchor);
    let videoTimelineMs = StreamSwitcherAudioSync_isFinite(options.videoTimelineMs) ? options.videoTimelineMs :
        (StreamSwitcherAudioSync_isFinite(input.videoTimelineMs) ? input.videoTimelineMs : anchor ? anchor.videoTimelineMs : null);
    let requestedDelay = StreamSwitcherAudioSync_isFinite(input.requestedAudioDelayMs) ?
        StreamSwitcherAudioSync_validateDelay(input.requestedAudioDelayMs) :
        StreamSwitcherAudioSync_validateDelay(options.requestedAudioDelayMs === undefined ? 0 : options.requestedAudioDelayMs);
    let mode = ["original", "external", "mix", "muted"].includes(input.mode) ? input.mode :
        (["original", "external", "mix", "muted"].includes(options.mode) ? options.mode : "original");
    let selectedSource = input.selectedSource === "external" || options.selectedSource === "external" ? "external" : "original";
    let generation = options.generation === undefined ? null : options.generation;
    let segmentId = options.segmentId === undefined ? null : options.segmentId;
    let destroyed = false;
    let task = null;
    let pendingLate = null;
    let lateVerificationTimer = null;
    let timer = null;
    const listeners = [];
    const sourceKeys = { original: null, external: null };

    function sourceKey(role) {
        const video = media[role];
        if (!video) return null;
        try {
            const attributeSource = video.getAttribute ? video.getAttribute("src") : video.src;
            return String(video.currentSrc || "") + "\n" + String(attributeSource || "");
        } catch (error) { return ""; }
    }

    function initialTrack(role) {
        const supplied = suppliedTracks[role] && typeof suppliedTracks[role] === "object" ? suppliedTracks[role] : {};
        const track = {
            muted: typeof supplied.muted === "boolean" ? supplied.muted : role === "external",
            volume: StreamSwitcherAudioSync_isFinite(supplied.volume) ? Math.max(0, Math.min(1, supplied.volume)) : 0.8,
            mediaTimeMs: StreamSwitcherAudioSync_isFinite(supplied.mediaTimeMs) ? supplied.mediaTimeMs : null,
            sampleRateHz: StreamSwitcherAudioSync_isFinite(supplied.sampleRateHz) && supplied.sampleRateHz > 0 ? supplied.sampleRateHz : null,
            resampling: "native-decoder",
            seekableMs: supplied.seekableMs && typeof supplied.seekableMs === "object" ? StreamSwitcherAudioSync_clone(supplied.seekableMs) : null,
            hadSampleRateField: true,
        };
        const current = StreamSwitcherAudioSync_mediaTimeMs(media[role]);
        if (current !== null) track.mediaTimeMs = current;
        if (media[role] && StreamSwitcherAudioSync_isFinite(media[role].sampleRateHz) && media[role].sampleRateHz > 0) {
            track.sampleRateHz = media[role].sampleRateHz;
        }
        sourceKeys[role] = sourceKey(role);
        return track;
    }

    const tracks = { original: initialTrack("original"), external: initialTrack("external") };
    const state = {
        mode, selectedSource,
        tracks,
        alignment: {
            phase: "idle", audioDelayMs: null, measuredDriftMs: null,
            basis: anchor ? anchor.basis : "unknown", confirmed: false, limitedBy: null,
        },
        lastConfirmedAt: null,
    };

    function cloneTrack(track) {
        const output = { muted: track.muted, volume: track.volume, mediaTimeMs: track.mediaTimeMs };
        if (track.hadSampleRateField || track.sampleRateHz !== undefined) {
            output.sampleRateHz = track.sampleRateHz === undefined ? null : track.sampleRateHz;
            output.resampling = track.resampling || "native-decoder";
        }
        return output;
    }
    function cloneState() {
        return {
            mode: state.mode, selectedSource: state.selectedSource,
            tracks: { original: cloneTrack(tracks.original), external: cloneTrack(tracks.external) },
            alignment: StreamSwitcherAudioSync_clone(state.alignment), lastConfirmedAt: state.lastConfirmedAt,
        };
    }
    function notify() {
        if (!destroyed && isCurrent() !== false && notifyChange) notifyChange(cloneState());
    }
    function message(text) {
        if (!destroyed && isCurrent() !== false && typeof options.onMessage === "function") options.onMessage(text);
    }
    function updateTrack(role) {
        const track = tracks[role];
        const video = media[role];
        const current = StreamSwitcherAudioSync_mediaTimeMs(video);
        if (current !== null) track.mediaTimeMs = current;
        const range = StreamSwitcherAudioSync_readRangeMs(video, track.seekableMs);
        if (range) track.seekableMs = range;
        if (video && StreamSwitcherAudioSync_isFinite(video.sampleRateHz) && video.sampleRateHz > 0) {
            track.sampleRateHz = video.sampleRateHz;
            track.hadSampleRateField = true;
        }
    }
    function updateTracks() { roles.forEach(updateTrack); }
    function clearTimerSafe() { if (timer !== null && clearTimer) clearTimer(timer); timer = null; }
    function removePendingListeners(pending) {
        if (!pending) return;
        pending.entries.forEach(entry => {
            try { entry.media.removeEventListener(entry.name, entry.handler); } catch (error) {}
        });
        pending.entries = [];
    }
    function clearLateVerification() {
        if (lateVerificationTimer !== null && clearVerificationTimer) clearVerificationTimer(lateVerificationTimer);
        lateVerificationTimer = null;
    }
    function invalidateTask(reason, preserveLate) {
        if (task) {
            const oldTask = task;
            task.cancelled = true;
            task.reason = reason || "cancelled";
            if (oldTask.token) {
                oldTask.token.cancelled = true;
                oldTask.token.reason = task.reason;
            }
            if (typeof oldTask.finish === "function") oldTask.finish(task.reason, false);
            else removePendingListeners(oldTask);
        }
        clearTimerSafe();
        if (!preserveLate) { pendingLate = null; clearLateVerification(); }
        task = null;
    }
    function readEventCurrent(event) {
        if (!event || typeof event !== "object") return true;
        if (generation !== null && event.generation !== undefined && event.generation !== generation) return false;
        if (segmentId !== null && event.segmentId !== undefined && event.segmentId !== segmentId) return false;
        return true;
    }
    function checkSource(role) {
        const current = sourceKey(role);
        return current === sourceKeys[role];
    }
    function currentTimeline() { return typeof options.getVideoTimelineMs === "function" ? options.getVideoTimelineMs() : videoTimelineMs; }
    function mapTarget(delay) {
        return StreamSwitcherAudioSync_mapAudioTarget(anchor, currentTimeline(), delay, selectedSource);
    }
    function failAlignment(reason, basis) {
        updateTracks();
        state.alignment = { phase: "failed", audioDelayMs: null, measuredDriftMs: null, basis: basis || (anchor ? anchor.basis : "unknown"), confirmed: false, limitedBy: reason };
        state.lastConfirmedAt = null;
        notify();
        return cloneState();
    }
    function settle(role, token, targetInfo, actual, wasLimited, reason) {
        if (token && token.cancelled) return { ok: false, confirmed: false, currentTimeMs: actual, reason: token.reason || "cancelled" };
        if (!StreamSwitcherAudioSync_isFinite(actual)) return { ok: false, confirmed: false, currentTimeMs: null, reason: reason || "seek-failed" };
        // Compare and measure at completion, not only against the timeline snapshot
        // from before an asynchronous seek. A playing/live source may advance meanwhile.
        const mappedAtConfirmation = StreamSwitcherAudioSync_mapAudioTarget(anchor, currentTimeline(), 0, role);
        const mappedAudioMs = mappedAtConfirmation.ok ? mappedAtConfirmation.mappedAudioMs : targetInfo.mappedAudioMs;
        const confirmedTargetMs = wasLimited ? targetInfo.targetMediaMs : mappedAudioMs - targetInfo.requestedDelayMs;
        const difference = actual - confirmedTargetMs;
        const close = Math.abs(difference) <= toleranceMs;
        const applied = mappedAudioMs - actual;
        updateTracks();
        state.alignment = {
            phase: wasLimited || !close ? "partial" : "applied",
            audioDelayMs: applied,
            measuredDriftMs: Math.abs(targetInfo.requestedDelayMs) < 1e-9 ? null : difference,
            basis: targetInfo.basis,
            // A seek event proves completion, but only an in-tolerance position confirms
            // the requested compensation. Keep an out-of-tolerance measurement as partial.
            confirmed: close,
            limitedBy: wasLimited ? "seekable-range" : (close ? null : "seek-confirmation"),
        };
        state.lastConfirmedAt = close ? StreamSwitcherAudioSync_now(options) : null;
        notify();
        return { ok: close, confirmed: close, currentTimeMs: actual, reason: close ? "" : "seek-inexact" };
    }

    function confirmLate(role, event) {
        const late = pendingLate;
        if (!late || late.role !== role || destroyed || !checkSource(role)) return false;
        const video = media[role];
        let seeking = false;
        try { seeking = !!video.seeking; } catch (error) { seeking = true; }
        if (seeking) return false;
        const actual = StreamSwitcherAudioSync_mediaTimeMs(video);
        if (actual === null) return false;
        const targetReached = Math.abs(actual - late.targetInfo.targetMediaMs) <= toleranceMs;
        const eventConfirmsSeek = late.sawSeeking && !!event && (event.type === "seeked" || event.type === "timeupdate");
        const verificationElapsed = !!event && event.type === "verification";
        if (!targetReached && !eventConfirmsSeek && !verificationElapsed) return false;
        if (!verificationElapsed) {
            if (lateVerificationTimer !== null || !setVerificationTimer) return false;
            lateVerificationTimer = setVerificationTimer(() => {
                lateVerificationTimer = null;
                let stillSeeking = false;
                try { stillSeeking = !!video.seeking; } catch (error) { stillSeeking = true; }
                if (!stillSeeking) confirmLate(role, { type: "verification" });
            }, verificationMs);
            return true;
        }
        clearLateVerification();
        pendingLate = null;
        const result = settle(role, late.token, late.targetInfo, actual, late.wasLimited, "");
        state.alignment.phase = result.ok && !late.wasLimited ? "applied" : "partial";
        message(result.confirmed ? "超时后的音频定位现已确认；实际补偿已更新。" : "超时后的定位未达到请求容差；已报告实测偏移。");
        notify();
        return true;
    }

    function seek(role, targetInfo, wasLimited, token) {
        const video = media[role];
        if (!video || typeof video.addEventListener !== "function" || typeof video.removeEventListener !== "function") {
            return Promise.resolve({ ok: false, confirmed: false, currentTimeMs: null, reason: "media-unavailable" });
        }
        return new Promise(resolve => {
            let settled = false;
            let sawSeeking = false;
            let verificationTimer = null;
            const pending = { role, targetInfo, wasLimited, token, entries: [], finish: null, sawSeeking: false };
            task = pending;
            const finish = (reason, keepLate, verified) => {
                if (settled) return;
                if (!reason && !verified) {
                    if (verificationTimer !== null || !setVerificationTimer) return;
                    verificationTimer = setVerificationTimer(() => {
                        verificationTimer = null;
                        let seeking = false;
                        try { seeking = !!video.seeking; } catch (error) { seeking = true; }
                        if (seeking) { sawSeeking = true; pending.sawSeeking = true; return; }
                        finish("", false, true);
                    }, verificationMs);
                    return;
                }
                settled = true;
                if (verificationTimer !== null && clearVerificationTimer) clearVerificationTimer(verificationTimer);
                verificationTimer = null;
                if (task === pending) task = null;
                clearTimerSafe();
                removePendingListeners(pending);
                if (token.cancelled || destroyed || isCurrent() === false) {
                    pendingLate = null;
                    resolve({ ok: false, confirmed: false, currentTimeMs: null, reason: "cancelled" });
                    return;
                }
                if (reason === "seek-timeout" && keepLate) {
                    pending.sawSeeking = sawSeeking;
                    pendingLate = pending;
                    updateTracks();
                    state.alignment = { phase: "applying", audioDelayMs: null, measuredDriftMs: null, basis: targetInfo.basis, confirmed: false, limitedBy: wasLimited ? "seekable-range" : null };
                    state.lastConfirmedAt = null;
                    notify();
                    resolve({ ok: false, confirmed: false, currentTimeMs: null, reason });
                    return;
                }
                if (reason) {
                    resolve({ ok: false, confirmed: false, currentTimeMs: null, reason });
                    return;
                }
                const actual = StreamSwitcherAudioSync_mediaTimeMs(video);
                const result = settle(role, token, targetInfo, actual, wasLimited, "");
                resolve(result);
            };
            pending.finish = finish;
            const check = event => {
                if (token.cancelled) return finish(token.reason || "cancelled", false);
                if (!checkSource(role)) return finish("source-changed", false);
                let seeking = false;
                try { seeking = !!video.seeking; } catch (error) { seeking = true; }
                if (seeking || (event && event.type === "seeking")) {
                    sawSeeking = true;
                    pending.sawSeeking = true;
                }
                const actual = StreamSwitcherAudioSync_mediaTimeMs(video);
                const eventConfirmsSeek = sawSeeking && !!event && (event.type === "seeked" || event.type === "timeupdate");
                const targetReached = actual !== null && Math.abs(actual - targetInfo.targetMediaMs) <= toleranceMs;
                // Ignore stale events and unchanged getters after a rejected assignment.
                if (!seeking && actual !== null && (eventConfirmsSeek || targetReached)) finish("", false);
            };
            ["seeking", "seeked", "timeupdate", "loadedmetadata", "canplay"].forEach(name => {
                video.addEventListener(name, check);
                pending.entries.push({ media: video, name, handler: check });
            });
            timer = setTimer ? setTimer(() => finish("seek-timeout", true), timeoutMs) : null;
            try {
                video.currentTime = targetInfo.targetMediaMs / 1000;
                check();
            } catch (error) { finish("seek-failed", false); }
        });
    }

    async function apply(value) {
        if (value !== undefined) requestedDelay = StreamSwitcherAudioSync_validateDelay(value);
        if (destroyed || isCurrent() === false) return cloneState();
        if (task) return cloneState();
        pendingLate = null;
        updateTracks();
        const mapped = mapTarget(requestedDelay);
        state.alignment = { phase: "applying", audioDelayMs: null, measuredDriftMs: null, basis: mapped.basis, confirmed: false, limitedBy: null };
        state.lastConfirmedAt = null;
        notify();
        if (!mapped.ok) return failAlignment(mapped.reason, mapped.basis);
        const role = selectedSource;
        if (!checkSource(role)) return failAlignment("source-changed", mapped.basis);
        const track = tracks[role];
        const range = StreamSwitcherAudioSync_readRangeMs(media[role], track.seekableMs);
        if (!range) return failAlignment("seekable-unavailable", mapped.basis);
        const target = Math.max(range.start, Math.min(range.end, mapped.targetAudioMs));
        const wasLimited = Math.abs(target - mapped.targetAudioMs) > 1e-7;
        const targetInfo = { mappedAudioMs: mapped.mappedAudioMs, targetMediaMs: target, requestedDelayMs: requestedDelay, basis: mapped.basis };
        const current = StreamSwitcherAudioSync_mediaTimeMs(media[role]);
        // Zero movement still needs a real media position, but does not need a setter.
        if (current !== null && Math.abs(current - target) <= 1e-7) {
            const token = { cancelled: false, reason: "" };
            settle(role, token, targetInfo, current, wasLimited, "");
            return cloneState();
        }
        const token = { cancelled: false, reason: "" };
        const result = await seek(role, targetInfo, wasLimited, token);
        if (!result.confirmed && result.reason !== "seek-timeout" && result.reason !== "cancelled" && result.reason !== "seek-inexact") {
            return failAlignment(result.reason, mapped.basis);
        }
        return cloneState();
    }

    function resetAlignment() {
        invalidateTask("anchor-reset", false);
        updateTracks();
        state.alignment = { phase: "idle", audioDelayMs: null, measuredDriftMs: null, basis: anchor ? anchor.basis : "unknown", confirmed: false, limitedBy: null };
        state.lastConfirmedAt = null;
        notify();
    }
    function setAnchor(next, nextTimeline) {
        const normalized = StreamSwitcherAudioSync_validateAnchor(next);
        anchor = normalized;
        if (nextTimeline !== undefined) {
            if (!StreamSwitcherAudioSync_isFinite(nextTimeline) || nextTimeline < 0) throw new TypeError("videoTimelineMs 必须是非负有限数值。");
            videoTimelineMs = nextTimeline;
        } else if (normalized) videoTimelineMs = normalized.videoTimelineMs;
        resetAlignment();
    }
    function setTimeline(next) {
        if (!StreamSwitcherAudioSync_isFinite(next) || next < 0) throw new TypeError("videoTimelineMs 必须是非负有限数值。");
        videoTimelineMs = next;
        resetAlignment();
    }
    function acceptEvent(event) { return !destroyed && readEventCurrent(event); }

    roles.forEach(role => {
        const video = media[role];
        if (!video || typeof video.addEventListener !== "function") return;
        ["progress", "loadedmetadata", "durationchange", "canplay", "seeked", "timeupdate"].forEach(name => {
            const handler = event => { updateTrack(role); confirmLate(role, event); };
            video.addEventListener(name, handler);
            listeners.push(() => video.removeEventListener(name, handler));
        });
        const sourceHandler = () => {
            if (!checkSource(role)) {
                invalidateTask("source-changed", false);
                state.alignment = { phase: "failed", audioDelayMs: null, measuredDriftMs: null, basis: anchor ? anchor.basis : "unknown", confirmed: false, limitedBy: "source-changed" };
                state.lastConfirmedAt = null;
                notify();
            }
        };
        ["emptied", "loadstart", "error"].forEach(name => {
            video.addEventListener(name, sourceHandler);
            listeners.push(() => video.removeEventListener(name, sourceHandler));
        });
    });

    const api = {
        getState: cloneState,
        getRequestedAudioDelayMs: () => requestedDelay,
        getClockAnchor: () => StreamSwitcherAudioSync_clone(anchor),
        getVideoTimelineMs: () => currentTimeline(),
        getTargetMediaTimeMs: () => {
            const mapped = mapTarget(requestedDelay);
            return mapped.ok ? mapped.targetAudioMs : null;
        },
        mapAudioTarget: (delay, source) => StreamSwitcherAudioSync_mapAudioTarget(anchor, currentTimeline(), delay, source || selectedSource),
        setRequestedAudioDelayMs(value) { requestedDelay = StreamSwitcherAudioSync_validateDelay(value); resetAlignment(); },
        setClockAnchor: setAnchor,
        rebuildAnchor: setAnchor,
        setVideoTimelineMs: setTimeline,
        setMode(next) { if (!["original", "external", "mix", "muted"].includes(next)) throw new TypeError("未知音频模式。"); mode = next; state.mode = next; notify(); },
        setSelectedSource(next) { if (next !== "original" && next !== "external") throw new TypeError("未知音频来源。"); selectedSource = next; state.selectedSource = next; resetAlignment(); },
        acceptEvent,
        refresh() { updateTracks(); confirmLate(selectedSource); notify(); return cloneState(); },
        cancel(reason) { invalidateTask(reason || "cancelled", false); state.alignment.phase = "cancelled"; state.alignment.audioDelayMs = null; state.alignment.confirmed = false; state.alignment.measuredDriftMs = null; state.lastConfirmedAt = null; notify(); return cloneState(); },
        apply,
        undo() { return apply(0); },
        isBusy: () => !!task,
        destroy() {
            if (destroyed) return;
            destroyed = true;
            invalidateTask("destroyed", false);
            listeners.splice(0).forEach(remove => { try { remove(); } catch (error) {} });
        },
    };
    return api;
}

var StreamSwitcherAudioSync_public = {
    create: StreamSwitcherAudioSync_create,
    mapAudioTarget: StreamSwitcherAudioSync_mapAudioTarget,
};
