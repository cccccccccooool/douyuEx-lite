function StreamSwitcherAudio_create(original, external, preferences, onChange, onMessage) {
    if (!original || !external || original === external) {
        throw new TypeError("音频切换需要两个独立的视频元素。");
    }
    if (typeof original.addEventListener !== "function" || typeof original.removeEventListener !== "function" ||
        typeof external.addEventListener !== "function" || typeof external.removeEventListener !== "function") {
        throw new TypeError("音频切换需要支持 volumechange 事件的视频元素。");
    }

    const clamp = (value) => Math.max(0, Math.min(1, value));
    const readVolume = (video) => {
        if (!Number.isFinite(video.volume)) throw new TypeError("视频音量必须是有限数值。");
        return clamp(video.volume);
    };
    const readMuted = (video) => !!video.muted;
    const validateVolume = (value) => {
        if (typeof value !== "number" || !Number.isFinite(value)) {
            throw new TypeError("音量必须是有限数值。");
        }
        return clamp(value);
    };
    const validateMuted = (value) => {
        if (typeof value !== "boolean") throw new TypeError("muted 必须是布尔值。");
        return value;
    };
    const sourceOf = (name) => {
        if (name !== "original" && name !== "external") throw new TypeError("未知音频来源。");
        return name;
    };

    const snapshot = { muted: readMuted(original), volume: readVolume(original) };
    const prefs = preferences && typeof preferences === "object" ? preferences : {};
    const initialSource = (name, defaults) => {
        const supplied = prefs[name] && typeof prefs[name] === "object" ? prefs[name] : {};
        return {
            muted: supplied.muted === undefined ? defaults.muted : validateMuted(supplied.muted),
            volume: supplied.volume === undefined ? defaults.volume : validateVolume(supplied.volume),
        };
    };

    const state = {
        mode: "original",
        original: initialSource("original", { muted: false, volume: snapshot.volume }),
        external: initialSource("external", { muted: true, volume: 0.8 }),
        wheelTarget: "original",
    };
    let selectedSource = "original";
    const syncMode = () => {
        state.mode = state.original.muted ? (state.external.muted ? "muted" : "external") : (state.external.muted ? "original" : "mix");
        if (state.mode === "original" || state.mode === "external") {
            state.wheelTarget = state.mode;
            selectedSource = state.mode;
        }
    };
    syncMode();
    const media = { original, external };
    const expected = {
        original: { muted: snapshot.muted, volume: snapshot.volume },
        external: { muted: readMuted(external), volume: readVolume(external) },
    };
    const listeners = [];
    const audioSyncControllers = new Set();
    let syncedAudioSource = selectedSource;
    let destroyed = false;
    const syncAudioControllerSources = () => {
        if (selectedSource === syncedAudioSource) return;
        syncedAudioSource = selectedSource;
        audioSyncControllers.forEach(controller => controller.setSelectedSource(selectedSource));
    };

    const cloneState = () => ({
        mode: state.mode,
        original: { muted: state.original.muted, volume: state.original.volume },
        external: { muted: state.external.muted, volume: state.external.volume },
        wheelTarget: state.wheelTarget,
    });
    const sameSource = (a, b) => a.muted === b.muted && Math.abs(a.volume - b.volume) <= 1e-7;
    const applySource = (name) => {
        const video = media[name];
        const target = state[name];
        // expected is a value snapshot, not a temporary suppression flag: queued events
        // are ignored only while the media element still has the values we wrote.
        if (Math.abs(readVolume(video) - target.volume) > 1e-7) video.volume = target.volume;
        if (readMuted(video) !== target.muted) video.muted = target.muted;
        expected[name] = { muted: target.muted, volume: target.volume };
    };
    const notify = () => {
        if (!destroyed && typeof onChange === "function") onChange(cloneState());
    };
    const setSourceState = (name, next) => {
        if (sameSource(state[name], next)) return false;
        state[name] = { muted: next.muted, volume: next.volume };
        return true;
    };
    const pairMatchesExpected = (name) => {
        const video = media[name];
        const value = expected[name];
        return readMuted(video) === value.muted && Math.abs(readVolume(video) - value.volume) <= 1e-7;
    };

    const handleVolumeChange = (name) => {
        if (destroyed || pairMatchesExpected(name)) return;
        const video = media[name];
        if (name === "original" && state.wheelTarget === "external") {
            // The browser's native volume control is being used as the wheel/volume
            // input for the selected external source. Never adopt its mute toggle.
            const volumeChanged = Math.abs(readVolume(video) - expected.original.volume) > 1e-7;
            const changed = volumeChanged && setSourceState("external", { muted: state.external.muted, volume: readVolume(video) });
            applySource("original");
            if (changed) applySource("external");
            if (changed) notify();
            return;
        }

        const changed = setSourceState(name, { muted: readMuted(video), volume: readVolume(video) });
        syncMode();
        syncAudioControllerSources();
        // Rebase expected values to this native change, so its queued event cannot be
        // confused with a later controller write.
        applySource(name);
        if (changed) notify();
    };

    const originalListener = () => handleVolumeChange("original");
    const externalListener = () => handleVolumeChange("external");
    original.addEventListener("volumechange", originalListener);
    external.addEventListener("volumechange", externalListener);
    listeners.push(() => original.removeEventListener("volumechange", originalListener));
    listeners.push(() => external.removeEventListener("volumechange", externalListener));

    applySource("original");
    applySource("external");
    notify();

    const ensureAlive = () => !destroyed;
    const readMediaTimeMs = video => {
        try { return typeof video.currentTime === "number" && Number.isFinite(video.currentTime) && video.currentTime >= 0 ? video.currentTime * 1000 : null; }
        catch (error) { return null; }
    };
    const trackSnapshot = name => {
        const video = media[name];
        const sampleRateHz = video && Number.isFinite(video.sampleRateHz) && video.sampleRateHz > 0 ? video.sampleRateHz : null;
        return {
            muted: state[name].muted, volume: state[name].volume, mediaTimeMs: readMediaTimeMs(video),
            sampleRateHz, resampling: "native-decoder",
        };
    };
    const d3State = (alignment, clockAnchor) => {
        const suppliedAlignment = alignment && typeof alignment === "object" ? alignment : {};
        const basis = ["program-date-time", "session-anchor", "receive-estimate", "unknown"].includes(suppliedAlignment.basis) ? suppliedAlignment.basis :
            (clockAnchor && ["program-date-time", "session-anchor", "receive-estimate", "unknown"].includes(clockAnchor.basis) ? clockAnchor.basis : "unknown");
        const requestedPhase = ["idle", "applying", "applied", "partial", "failed", "cancelled"].includes(suppliedAlignment.phase) ? suppliedAlignment.phase : "idle";
        const confirmed = suppliedAlignment.confirmed === true && basis !== "unknown" && Number.isFinite(suppliedAlignment.audioDelayMs) &&
            (requestedPhase === "applied" || requestedPhase === "partial");
        // A completed but out-of-tolerance seek is not a confirmed requested delay,
        // though its observed partial compensation remains useful to report.
        const measuredPartial = requestedPhase === "partial" && basis !== "unknown" && Number.isFinite(suppliedAlignment.audioDelayMs);
        const phase = requestedPhase === "applied" && !confirmed ? "partial" : requestedPhase;
        return {
            mode: state.mode,
            selectedSource,
            tracks: { original: trackSnapshot("original"), external: trackSnapshot("external") },
            alignment: {
                phase,
                audioDelayMs: confirmed || measuredPartial ? suppliedAlignment.audioDelayMs : null,
                measuredDriftMs: (confirmed || measuredPartial) && Number.isFinite(suppliedAlignment.measuredDriftMs) ? suppliedAlignment.measuredDriftMs : null,
                basis,
                confirmed,
                limitedBy: suppliedAlignment.limitedBy || null,
            },
            lastConfirmedAt: confirmed && Number.isFinite(suppliedAlignment.lastConfirmedAt) ? suppliedAlignment.lastConfirmedAt : null,
        };
    };
    return {
        setMode(mode) {
            if (!ensureAlive()) return;
            if (!["original", "external", "mix", "muted"].includes(mode)) throw new TypeError("未知音频模式。");
            const enteringMode = state.mode !== mode;
            let changed = enteringMode;
            state.mode = mode;
            if (mode === "original") {
                state.wheelTarget = "original";
                selectedSource = "original";
                changed = setSourceState("original", { ...state.original, muted: false }) || changed;
                changed = setSourceState("external", { ...state.external, muted: true }) || changed;
            } else if (mode === "external") {
                state.wheelTarget = "external";
                selectedSource = "external";
                changed = setSourceState("original", { ...state.original, muted: true }) || changed;
                changed = setSourceState("external", { ...state.external, muted: false }) || changed;
            } else if (mode === "mix") {
                // On entry mix starts with original as the explicit wheel target; callers
                // may select external afterwards and retain that choice while in mix.
                if (enteringMode) state.wheelTarget = "original";
                changed = setSourceState("original", { ...state.original, muted: false }) || changed;
                changed = setSourceState("external", { ...state.external, muted: false }) || changed;
            } else {
                changed = setSourceState("original", { ...state.original, muted: true }) || changed;
                changed = setSourceState("external", { ...state.external, muted: true }) || changed;
            }
            applySource("original");
            applySource("external");
            syncAudioControllerSources();
            if (changed) notify();
        },
        setSource(name, patch) {
            if (!ensureAlive()) return;
            name = sourceOf(name);
            if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new TypeError("音频来源修改项必须是对象。");
            const next = { ...state[name] };
            let hasChange = false;
            if (Object.prototype.hasOwnProperty.call(patch, "muted")) {
                next.muted = validateMuted(patch.muted);
                hasChange = true;
            }
            if (Object.prototype.hasOwnProperty.call(patch, "volume")) {
                next.volume = validateVolume(patch.volume);
                hasChange = true;
            }
            if (!hasChange) return;
            const changed = setSourceState(name, next);
            syncMode();
            syncAudioControllerSources();
            applySource(name);
            if (changed) notify();
        },
        setSelectedSource(name) {
            if (!ensureAlive()) return;
            selectedSource = sourceOf(name);
            if (state.mode === "original") selectedSource = "original";
            if (state.mode === "external") selectedSource = "external";
            syncAudioControllerSources();
            notify();
        },
        getSelectedSource() { return selectedSource; },
        setWheelTarget(name) {
            if (!ensureAlive()) return;
            name = sourceOf(name);
            if (state.mode === "original") name = "original";
            else if (state.mode === "external") name = "external";
            if (state.wheelTarget === name) return;
            state.wheelTarget = name;
            notify();
        },
        getWheelTarget() {
            return state.wheelTarget;
        },
        getWheelVolume() {
            return state[state.wheelTarget].volume;
        },
        setWheelVolume(volume) {
            if (!ensureAlive()) return;
            const nextVolume = validateVolume(volume);
            const name = state.wheelTarget;
            const next = { ...state[name], volume: nextVolume };
            let shouldNotify = setSourceState(name, next);
            if (nextVolume > 0 && next.muted) {
                if (state.original.muted && state.external.muted) {
                    if (typeof onMessage === "function") onMessage("当前处于全静音状态，滚轮只调整音量；请切换音频模式以取消静音。");
                } else {
                    next.muted = false;
                    shouldNotify = setSourceState(name, next) || shouldNotify;
                }
            }
            applySource(name);
            if (shouldNotify) notify();
        },
        getState() {
            return cloneState();
        },
        // V3 runtime snapshot. It is deliberately separate from getState(), whose
        // legacy shape is persisted by StreamSwitcherConfig.
        getAudioState(alignment, clockAnchor) {
            return d3State(alignment, clockAnchor);
        },
        getSyncState(alignment, clockAnchor) {
            return d3State(alignment, clockAnchor);
        },
        createAudioSync(options) {
            if (typeof StreamSwitcherAudioSync_create !== "function") throw new Error("音频同步模块未加载。");
            options = options && typeof options === "object" ? options : {};
            const controller = StreamSwitcherAudioSync_create({
                ...options,
                media: options.media || { original, external },
                mode: options.mode || state.mode,
                selectedSource: options.selectedSource || selectedSource,
            });
            audioSyncControllers.add(controller);
            return controller;
        },
        destroy() {
            if (destroyed) return;
            destroyed = true;
            audioSyncControllers.forEach(controller => controller.destroy());
            audioSyncControllers.clear();
            listeners.splice(0).forEach((remove) => remove());
            // Restore only the original media element: it is borrowed from the player.
            original.volume = snapshot.volume;
            original.muted = snapshot.muted;
            expected.original = { muted: snapshot.muted, volume: snapshot.volume };
        },
    };
}
