var StreamSwitcher = { initialized: false, generation: 0, session: null, settings: null, panel: null, status: "尚未启用，当前播放斗鱼原直播。" };

function StreamSwitcher_hasSession() {
    return !!(StreamSwitcher.session && StreamSwitcher.session.sessionStatus !== "disposing");
}

function StreamSwitcher_getOriginal() {
    return document.querySelector('.layout-Player-videoEntity video:not([data-ex-stream-video])');
}

function StreamSwitcher_roomId() {
    // The existing global rid is parsed only once, so never reuse it for a different route.
    if (StreamSwitcher.initialPath === location.pathname && typeof rid !== "undefined" && /^\d+$/.test(String(rid).trim())) return String(rid).trim();
    const match = location.pathname.match(/^\/(?:beta\/)?(\d+)\/?$/);
    return match ? match[1] : "";
}

function StreamSwitcher_message(message, open) {
    StreamSwitcher.status = message;
    if (open) StreamSwitcher_open();
    StreamSwitcher_render();
}

function StreamSwitcher_syncFormat(value) {
    value = Number(value);
    if (!Number.isFinite(value) || Math.abs(value) < 0.05) return "0.0";
    return (value > 0 ? "+" : "") + value.toFixed(1);
}

function StreamSwitcher_syncReason(reason) {
    return {
        "not-ready": "媒体未就绪或正在定位",
        "not-seekable": "当前没有唯一可用的 seek 缓冲范围",
        "seek-timeout": "定位超时，未确认实际位置",
        "seek-failed": "媒体拒绝定位",
    }[reason] || "暂不可定位";
}

function StreamSwitcher_syncValue(value) {
    if (typeof value === "string" && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) throw new TypeError("请输入 -60 到 +60 之间的带符号秒数。");
    return StreamSwitcherSync_offset(typeof value === "number" ? value : Number(value));
}

function StreamSwitcher_syncApply(value) {
    const session = StreamSwitcher.session;
    if (!session || !session.sync || session.sync.isBusy()) return;
    let offset;
    try { offset = StreamSwitcher_syncValue(value); }
    catch (error) { StreamSwitcher_message(error.message, true); return; }
    Promise.resolve(session.sync.applyOffset(offset)).catch(error => {
        if (StreamSwitcher_isCurrent(session)) StreamSwitcher_message(error.message || "无法应用手动偏移。", true);
    });
}

function StreamSwitcher_syncInput() {
    return StreamSwitcher.panel && StreamSwitcher.panel.querySelector('[name="sync-offset"]');
}

function StreamSwitcher_syncStep(delta) {
    const input = StreamSwitcher_syncInput();
    try { StreamSwitcher_syncApply(StreamSwitcher_syncValue(input ? input.value : 0) + delta); }
    catch (error) { StreamSwitcher_message(error.message, true); }
}

function StreamSwitcher_syncEdge() {
    const session = StreamSwitcher.session;
    if (!session || !session.sync) return;
    Promise.resolve(session.sync.seekLiveEdge()).catch(error => {
        if (StreamSwitcher_isCurrent(session)) StreamSwitcher_message(error.message || "无法追到直播边缘。", true);
    });
}

function StreamSwitcher_syncUndo() {
    StreamSwitcher_syncApply(0);
}

function StreamSwitcher_audioApply(value) {
    const session = StreamSwitcher.session;
    if (!session || !session.audioSync || session.audioSync.isBusy()) return;
    const input = StreamSwitcher.panel && StreamSwitcher.panel.querySelector('[name="audio-delay-ms"]');
    const draft = input && input.value;
    const requested = value === undefined ? draft : value;
    const parsed = Number(requested);
    if (requested === null || String(requested).trim() === "" || !Number.isFinite(parsed)) { StreamSwitcher_message("请输入有限的音频延迟毫秒数。", true); return; }
    // Undo explicitly replaces the draft; ordinary renders and pending seeks do not.
    if (value === 0 && input) input.value = "0";
    try {
        session.audioSync.setRequestedAudioDelayMs(parsed);
        Promise.resolve(session.audioSync.apply()).then(state => {
            if (!StreamSwitcher_isCurrent(session)) return;
            if (input && input.value === draft && state.alignment.confirmed) input.value = String(parsed);
            StreamSwitcher_render();
        });
    } catch (error) { StreamSwitcher_message(error.message || "无法应用音频延迟。", true); }
}

function StreamSwitcher_createTimeline(source) {
    if (typeof StreamSwitcherTimeline_normalize !== "function") return null;
    const normalized = StreamSwitcherTimeline_normalize(source, {});
    if (!normalized || normalized.ok !== true) throw new Error(normalized && normalized.error && normalized.error.message || "媒体时间线无效。");
    return normalized.timeline;
}

function StreamSwitcher_videoTimelineMs(session) {
    if (!session || !session.video) return null;
    const current = Number(session.video.currentTime);
    if (!Number.isFinite(current) || current < 0) return null;
    const segment = session.timeline && session.timeline.segments && session.timeline.segments.find(item => item.segmentId === (session.playbackState && session.playbackState.activeSegmentId));
    if (!segment) return current * 1000;
    return segment.timelineStartMs + current * 1000 - segment.inPointMs;
}

function StreamSwitcher_audioSource(session) {
    if (!session || !session.audio) return "original";
    return typeof session.audio.getSelectedSource === "function" ? session.audio.getSelectedSource() : session.audio.getState().mode === "external" ? "external" : "original";
}

function StreamSwitcher_audioStatus(session) {
    const state = session && session.audioSync ? session.audioSync.getState() : null;
    const audio = StreamSwitcher_audioSource(session);
    const alignment = state && state.alignment;
    const basis = alignment ? alignment.basis : "unknown";
    const basisText = basis === "program-date-time" ? "可信节目时间戳" : basis === "session-anchor" ? "会话锚点估计" : basis === "receive-estimate" ? "接收时刻估计" : "未知时钟";
    const actual = alignment && Number.isFinite(alignment.audioDelayMs) ? (alignment.audioDelayMs > 0 ? "+" : "") + alignment.audioDelayMs.toFixed(0) + " ms" : "未确认";
    const status = alignment && alignment.phase === "partial" && !alignment.confirmed ? "请求未达到容差（未确认）；已报告实测位置" :
        alignment && alignment.phase === "partial" ? "部分应用；定位已确认，不代表内容相似度验证" :
        alignment && alignment.confirmed ? "定位已确认，不代表内容相似度验证" : "尚未验证音频内容同步";
    return "音频来源：" + (audio === "external" ? "替换视频流（外部）" : "斗鱼原直播") + "；实际偏移：" + actual + "；basis：" + basisText + "；" + status + "。";
}

function StreamSwitcher_bindDanmaku(session) {
    if (typeof StreamSwitcherDanmaku_create !== "function" || !session.roomId) return;
    const monotonic = () => typeof performance !== "undefined" && performance && typeof performance.now === "function" ? performance.now() : Date.now();
    const timelineMs = StreamSwitcher_videoTimelineMs(session);
    const receivedAnchor = monotonic();
    const context = {
        roomId: session.roomId,
        sessionGeneration: session.generation,
        sessionAnchor: Number.isFinite(timelineMs) ? { videoTimelineMs: timelineMs, monotonicMs: receivedAnchor } : null,
        latePolicy: "native-passthrough",
        now: monotonic,
    };
    try { session.danmaku = StreamSwitcherDanmaku_create(context); } catch (error) { return; }
    session.danmakuStatus = "斗鱼当前房间弹幕；实际偏移：0 ms（默认）；basis：接收时刻估计（不等同内容时钟）；保持原生时序，未对齐替换画面";

    // Tap the already-running room socket's existing callback. Do not open another
    // connection or render a second copy; the native consumer remains authoritative.
    let socket = null;
    try { if (typeof liveToolSocket !== "undefined") socket = liveToolSocket; } catch (error) {}
    if (!socket || String(socket.rid) !== session.roomId || typeof socket.msgHandler !== "function") return;
    const previous = socket.msgHandler;
    const wrapped = function (raw) {
        const result = previous.apply(this, arguments);
        if (!StreamSwitcher_isCurrent(session) || location.pathname !== session.path || StreamSwitcher_roomId() !== session.roomId || typeof raw !== "string" || !raw.startsWith("type@=chatmsg/")) return result;
        const fields = Object.create(null);
        raw.split("/").forEach(part => {
            const split = part.indexOf("@=");
            if (split > 0) fields[part.slice(0, split)] = part.slice(split + 2).replace(/@S/g, "/").replace(/@A/g, "@");
        });
        let text = fields.txt || "";
        try { text = decodeURIComponent(text); } catch (error) {}
        if (!text) return result;
        const message = {
            roomId: session.roomId,
            text,
            receivedMonotonicMs: monotonic(),
            sessionGeneration: session.generation,
            senderId: fields.uid || null,
            messageId: fields.cid || fields.hash || fields.dmid || null,
        };
        try { session.danmaku.ingest(message); } catch (error) {}
        return result;
    };
    socket.msgHandler = wrapped;
    session.disposers.push(() => { if (socket.msgHandler === wrapped) socket.msgHandler = previous; });
}

function StreamSwitcher_save() {
    if (!StreamSwitcherConfig_save(localStorage, StreamSwitcher.settings) && StreamSwitcher.settings.writable) {
        StreamSwitcher.settings.warning = "偏好未能写入本地存储，本次会话仍可继续。";
    }
}

function initPkg_VideoTools_StreamSwitcher() {
    if (StreamSwitcher.initialized) return;
    StreamSwitcher.initialized = true;
    StreamSwitcher.initialPath = location.pathname;
    StreamSwitcher.lastPath = location.pathname;
    StreamSwitcher.settings = StreamSwitcherConfig_load(localStorage);
    StreamSwitcher_mountEntries();
    // Capture before the site's delegated handlers, without mirroring buffering/pause media events.
    window.addEventListener("keydown", StreamSwitcher_onKeydown, true);
    window.addEventListener("click", StreamSwitcher_onClick, true);
    window.addEventListener("pointerdown", StreamSwitcher_onPointerdown, true);
    window.addEventListener("mousedown", StreamSwitcher_onPointerdown, true);
    window.addEventListener("wheel", StreamSwitcher_onWheel, { capture: true, passive: false });
    document.addEventListener("fullscreenchange", StreamSwitcher_onFullscreen);
    StreamSwitcher_startTimer();
    window.addEventListener("pagehide", StreamSwitcher_onPageHide);
    window.addEventListener("pageshow", StreamSwitcher_onPageShow);
}

function StreamSwitcher_startTimer() {
    if (StreamSwitcher.timer) return;
    StreamSwitcher.timer = setInterval(() => {
        const session = StreamSwitcher.session;
        if (location.pathname !== StreamSwitcher.lastPath) {
            StreamSwitcher_restore("房间已切换，已退出自定义流。", true);
            StreamSwitcher.lastPath = location.pathname;
            if (StreamSwitcher.panel) {
                StreamSwitcher.timelineSubmissionGeneration = (StreamSwitcher.timelineSubmissionGeneration || 0) + 1;
                StreamSwitcher.panel.querySelector('[name="url"]').value = "";
                StreamSwitcher.panel.querySelector('[name="timeline-json"]').value = "";
                StreamSwitcher.panel.close();
            }
        } else if (session && (!session.original.isConnected || !session.host.isConnected || StreamSwitcher_getOriginal() !== session.original)) {
            StreamSwitcher_restore("原播放器已重建，已退出自定义流，请重新应用地址。", true);
        } else if (session) {
            const conflict = StreamSwitcher_findConflict(session.original);
            if (!conflict && session.sync) session.sync.refresh();
            if (conflict) StreamSwitcher_restore(conflict + "，已恢复斗鱼原直播。", true);
        }
        StreamSwitcher_mountEntries();
    }, 1000);
}

function StreamSwitcher_onPageHide(event) {
    StreamSwitcher_restore("页面已离开，已恢复斗鱼原直播。");
    if (StreamSwitcher.timer) clearInterval(StreamSwitcher.timer);
    StreamSwitcher.timer = null;
    if (event && event.persisted === false) {
        window.removeEventListener("keydown", StreamSwitcher_onKeydown, true);
        window.removeEventListener("click", StreamSwitcher_onClick, true);
        window.removeEventListener("pointerdown", StreamSwitcher_onPointerdown, true);
        window.removeEventListener("mousedown", StreamSwitcher_onPointerdown, true);
        window.removeEventListener("wheel", StreamSwitcher_onWheel, true);
        document.removeEventListener("fullscreenchange", StreamSwitcher_onFullscreen);
        window.removeEventListener("pageshow", StreamSwitcher_onPageShow);
    }
}

function StreamSwitcher_onPageShow(event) {
    if (!event || event.persisted !== false) {
        window.addEventListener("keydown", StreamSwitcher_onKeydown, true);
        window.addEventListener("click", StreamSwitcher_onClick, true);
        window.addEventListener("pointerdown", StreamSwitcher_onPointerdown, true);
        window.addEventListener("mousedown", StreamSwitcher_onPointerdown, true);
        window.addEventListener("wheel", StreamSwitcher_onWheel, { capture: true, passive: false });
        document.addEventListener("fullscreenchange", StreamSwitcher_onFullscreen);
        StreamSwitcher_startTimer();
    }
}

function StreamSwitcher_mountEntries() {
    const dropdown = document.querySelector("#ex-vtoolbar-menu .vtoolbar-menu__dropdown");
    if (dropdown && !dropdown.querySelector("[data-ex-stream-entry]")) {
        const button = StreamSwitcher_entry("open", false);
        button.className = "vtoolbar-menu__item";
        dropdown.appendChild(button);
    }
    // Best-effort native integration: only a small list whose existing items actually name lines.
    const player = document.querySelector(".layout-Player-video") || document.querySelector(".layout-Player");
    let nativeFound = false;
    if (player) {
        const candidates = player.querySelectorAll('[role="menu"], [class*="line-"], [class*="route-"], [class*="lineList"]');
        for (const candidate of candidates) {
            const items = Array.from(candidate.children).filter(item => !item.hasAttribute("data-ex-stream-entry"));
            if (!items.length || items.length > 24 || candidate.querySelector("video")) continue;
            if (!items.some(item => /^(?:线路\s*[一二三四五六七八九十\d]+|主线路|备用线路)(?:\s*.*)?$/.test(item.textContent.trim()))) continue;
            nativeFound = true;
            if (!candidate.querySelector("[data-ex-stream-entry]")) {
                for (const action of ["open", "restore"]) {
                    const button = StreamSwitcher_entry(action, true);
                    if (/^(UL|OL)$/.test(candidate.tagName)) {
                        const li = document.createElement("li");
                        li.setAttribute("data-ex-stream-entry", action);
                        li.appendChild(button);
                        candidate.appendChild(li);
                    } else candidate.appendChild(button);
                }
            }
        }
    }
    StreamSwitcher.nativeEntry = nativeFound;
    for (const entry of document.querySelectorAll('[data-ex-stream-entry="restore"]')) entry.hidden = !StreamSwitcher_hasSession();
    const status = StreamSwitcher.panel && StreamSwitcher.panel.querySelector("[data-entry-status]");
    if (status) status.textContent = nativeFound ? "已识别原生线路列表，同时可从 DouyuEx 菜单打开。" : "入口：DouyuEx 菜单；打开原生线路菜单后会尝试追加入口。";
}

function StreamSwitcher_entry(action, native) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-ex-stream-entry", action);
    button.className = native ? "ex-stream-native-entry" : "";
    button.textContent = action === "restore" ? "恢复斗鱼原直播" : "自定义视频流…";
    button.addEventListener("click", event => {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (typeof VideoToolbarMenu_close === "function") VideoToolbarMenu_close();
        if (action === "restore") StreamSwitcher_restore("已恢复斗鱼原直播。");
        else StreamSwitcher_open();
    });
    return button;
}

function StreamSwitcher_open() {
    if (!StreamSwitcher.settings) StreamSwitcher.settings = StreamSwitcherConfig_load(localStorage);
    if (!StreamSwitcher.panel) StreamSwitcher_createPanel();
    if (!StreamSwitcher.panel.open) StreamSwitcher.panel.showModal();
    StreamSwitcher_mountEntries();
    StreamSwitcher_render();
}

function StreamSwitcher_createPanel() {
    const panel = document.createElement("dialog");
    panel.id = "ex-stream-panel";
    panel.setAttribute("aria-labelledby", "ex-stream-title");
    panel.innerHTML = `
        <form method="dialog" class="ex-stream-panel-body">
            <header><h2 id="ex-stream-title">自定义视频流 · 试用版</h2><button type="button" data-action="close" aria-label="关闭">×</button></header>
            <label>媒体直链（仅本次使用，不保存地址；填写后优先使用）<input name="url" type="url" placeholder="https://media.example.com/index.m3u8" autocomplete="off" spellcheck="false"></label>
            <details class="ex-stream-timeline"><summary>多片段时间线（JSON，仅本次使用）</summary><p class="ex-stream-note">单 URL 优先。每段需 segmentId、url、type、inPointMs、outPointMs（末段可为 null）、independentBoundary。完整独立资源须从 0 播至各自已知时长，经逐段解码探测后按序切源，可能短暂黑屏，非无缝拼接。同一播放列表或源内裁剪仍需关键帧/协议边界证据。时间均为毫秒。</p><textarea name="timeline-json" rows="8" spellcheck="false" autocomplete="off" aria-label="多片段时间线 JSON" placeholder='{"schemaVersion":1,"timeline":[{"segmentId":"red","url":"https://media.example.com/red.webm","type":"native","inPointMs":0,"outPointMs":5000,"independentBoundary":true},{"segmentId":"blue","url":"https://media.example.com/blue.webm","type":"native","inPointMs":0,"outPointMs":5000,"independentBoundary":true}]}'></textarea><p data-timeline-error role="alert" aria-live="assertive"></p><p data-timeline-progress aria-live="polite">片段进度：尚未开始。</p></details>
            <label>播放类型<select name="type"><option value="auto">自动识别</option><option value="hls">HLS / m3u8</option><option value="flv">HTTP-FLV</option><option value="native">原生视频 / MP4</option></select></label>
            <p class="ex-stream-note">需要 HTTPS 媒体直链，直播间网页地址不能直接播放。源站需允许浏览器访问，签名过期、跨域或编码不支持均可能播放失败。</p>
            <div class="ex-stream-actions"><button type="submit" class="ex-stream-primary">应用地址</button><button type="button" data-action="restore">恢复斗鱼原直播</button><button type="button" data-action="play" data-loading-play>点击播放 / 重试</button></div>
            <p data-status role="status" aria-live="polite"></p><p data-warning class="ex-stream-note"></p>
            <section class="ex-stream-source-status" aria-live="polite"><p data-video-source>视频来源：尚未启用。</p><p data-audio-source>音频来源：斗鱼原直播；实际偏移：未确认；basis：未知时钟。</p><p data-danmaku-source>弹幕来源：当前斗鱼房间（原生时序，未对齐替换画面）。</p></section>
            <fieldset data-session-controls disabled><legend>声音与播放</legend>
                <div class="ex-stream-actions"><button type="button" data-mode="original">原直播声音</button><button type="button" data-mode="external">外部流声音</button><button type="button" data-mode="mix">混合</button><button type="button" data-mode="muted">全部静音</button></div>
                <label class="ex-stream-audio"><input type="checkbox" data-audio="original">原直播声音<input aria-label="原直播音量" type="range" min="0" max="100" data-volume="original"><output data-volume-label="original"></output></label>
                <label class="ex-stream-audio"><input type="checkbox" data-audio="external">外部流声音<input aria-label="外部流音量" type="range" min="0" max="100" data-volume="external"><output data-volume-label="external"></output></label>
                <label>滚轮与原生音量按钮控制<select name="wheel"><option value="original">原直播</option><option value="external">外部流</option></select></label>
                <p data-audio-status class="ex-stream-note"></p>
                <label>音频延迟（毫秒，会话内）<input name="audio-delay-ms" type="number" step="50" value="0"></label>
                <div class="ex-stream-actions"><button type="button" data-action="audio-apply">应用音频延迟</button><button type="button" data-action="audio-undo">撤销音频延迟</button></div>
                <p data-audio-sync-status class="ex-stream-note"></p>
                <div class="ex-stream-actions"><button type="button" data-action="play">播放两路 / 启用声音</button><button type="button" data-action="pause">暂停两路</button></div>
            </fieldset>
            <fieldset data-sync-controls disabled><legend>同步控制（V2.0 手动）</legend>
                <p class="ex-stream-note">当前值是本工具施加的手动延迟，不是两路内容差值的测量结果。正值延迟原直播，负值延迟外部流。</p>
                <div class="ex-stream-actions"><button type="button" data-sync-step="-5">−5 秒</button><button type="button" data-sync-step="-0.5">−0.5 秒</button><button type="button" data-sync-step="0.5">+0.5 秒</button><button type="button" data-sync-step="5">+5 秒</button></div>
                <label>相对延迟（秒）<input name="sync-offset" type="text" aria-describedby="ex-stream-sync-direction" autocomplete="off" value="0.0" inputmode="decimal"></label>
                <p id="ex-stream-sync-direction" class="ex-stream-note"></p>
                <div class="ex-stream-actions"><button type="button" data-action="sync-apply">应用偏移</button><button type="button" data-action="sync-undo">撤销手动偏移</button><button type="button" data-action="sync-edge">两路追到直播边缘</button></div>
                <p data-sync-status class="ex-stream-note"></p><p data-sync-capability-original class="ex-stream-note"></p><p data-sync-capability-external class="ex-stream-note"></p>
            </fieldset>
            <fieldset data-session-controls disabled><legend>旧区域配置</legend><p data-region-status class="ex-stream-note">旧区域设置仅保留于配置，不应用；单画面替换模式不支持原画面挖孔。</p></fieldset>
            <p class="ex-stream-note">保留当前房间弹幕。两路独立加载；同步控制只记录本次会话内的手动偏移，不代表两路内容已经对齐。混音可能产生回声，也会增加流量与解码开销。试用版启用时暂不支持画中画、截图、倍速、缩放、滤镜、影院比例和 Joysound。播放区域单击 / 空格控制两路；不适配的原生入口请使用此面板。</p>
            <p data-entry-status class="ex-stream-note"></p>
        </form>`;
    document.body.appendChild(panel);
    StreamSwitcher.panel = panel;
    panel.querySelector("form").addEventListener("submit", event => {
        event.preventDefault();
        const url = panel.querySelector('[name="url"]').value.trim();
        if (url) StreamSwitcher_apply(url, panel.querySelector('[name="type"]').value);
        else StreamSwitcher_applyTimelineText(panel.querySelector('[name="timeline-json"]').value);
    });
    panel.addEventListener("click", event => {
        const button = event.target.closest("button");
        if (!button) return;
        if (button.dataset.syncStep !== undefined) { StreamSwitcher_syncStep(Number(button.dataset.syncStep)); return; }
        const session = StreamSwitcher.session;
        if (button.dataset.mode && session && session.audio) {
            session.audio.setMode(button.dataset.mode);
            StreamSwitcher_play(true);
        }
        switch (button.dataset.action) {
            case "close": panel.close(); break;
            case "restore": StreamSwitcher_restore("已恢复斗鱼原直播。"); break;
            case "play": StreamSwitcher_play(true); break;
            case "pause": StreamSwitcher_play(false); break;
            case "audio-apply": StreamSwitcher_audioApply(); break;
            case "audio-undo": StreamSwitcher_audioApply(0); break;
            case "region": case "clear-region": break;
            case "sync-apply": {
                const input = StreamSwitcher_syncInput();
                StreamSwitcher_syncApply(input ? input.value : 0);
                break;
            }
            case "sync-undo": StreamSwitcher_syncUndo(); break;
            case "sync-edge": StreamSwitcher_syncEdge(); break;
        }
    });
    panel.addEventListener("change", event => {
        const audio = StreamSwitcher.session && StreamSwitcher.session.audio;
        if (!audio) return;
        if (event.target.dataset.audio) {
            audio.setSource(event.target.dataset.audio, { muted: !event.target.checked });
            if (event.target.checked) StreamSwitcher_play(true);
        }
        if (event.target.name === "wheel") { audio.setWheelTarget(event.target.value); StreamSwitcher_render(); }
        // Keep the user's draft through blur/change: the following apply-button click
        // must read the entered delay, not a render-restored previous request value.
        if (event.target.name === "audio-delay-ms") return;
    });
    panel.addEventListener("keydown", event => {
        if (event.target.name === "audio-delay-ms" && event.key === "Enter") { event.preventDefault(); event.stopPropagation(); StreamSwitcher_audioApply(event.target.value); }
        if (event.target.name === "sync-offset" && event.key === "Enter") { event.preventDefault(); event.stopPropagation(); StreamSwitcher_syncApply(event.target.value); }
    });
    panel.addEventListener("input", event => {
        if (event.target.name === "sync-offset") { StreamSwitcher_renderSync(StreamSwitcher.session, !!(StreamSwitcher.session && StreamSwitcher.session.sessionStatus === "active")); return; }
        if (event.target.name === "audio-delay-ms") return;
        const audio = StreamSwitcher.session && StreamSwitcher.session.audio;
        if (audio && event.target.dataset.volume) audio.setSource(event.target.dataset.volume, { volume: Number(event.target.value) / 100 });
    });
}

function StreamSwitcher_renderSync(session, active) {
    const panel = StreamSwitcher.panel;
    const sync = active && session && session.sync;
    panel.querySelector("[data-sync-controls]").disabled = !sync;
    const state = sync ? sync.getState() : { phase: "idle", requestedOffsetSeconds: 0, effectiveOffsetSeconds: 0, appliedRewindSeconds: { original: 0, external: 0 } };
    const input = StreamSwitcher_syncInput();
    const generation = session ? String(session.generation) : "none";
    if (input.dataset.generation !== generation || input.dataset.requested !== String(state.requestedOffsetSeconds)) {
        input.value = StreamSwitcher_syncFormat(state.requestedOffsetSeconds);
        input.dataset.generation = generation;
        input.dataset.requested = String(state.requestedOffsetSeconds);
    }
    let draft;
    let valid = true;
    try { draft = StreamSwitcher_syncValue(input.value); } catch (error) { valid = false; }
    const direction = !valid ? "请输入 -60 到 +60 之间的秒数；超出范围会被拒绝。" : draft > 0 ? "正值：延迟原直播。" : draft < 0 ? "负值：延迟外部流。" : "零值：尽可能撤销本工具施加的延迟。";
    panel.querySelector("#ex-stream-sync-direction").textContent = direction;
    const phases = { idle: "待调整", planning: "正在规划", applying: "正在定位", done: "操作完成", partial: "部分完成", failed: "定位失败", cancelled: "操作已取消" };
    const applied = state.appliedRewindSeconds;
    let status = "启用自定义流后可调整；同步状态只存在当前会话。";
    if (sync) {
        status = (phases[state.phase] || "待调整") + "；请求 " + StreamSwitcher_syncFormat(state.requestedOffsetSeconds) + " 秒，实际手动相对延迟 " + StreamSwitcher_syncFormat(state.effectiveOffsetSeconds) + " 秒。";
        if (applied.original > 0 || applied.external > 0) status += " 逐路已施加：原直播 " + applied.original.toFixed(1) + " 秒，外部流 " + applied.external.toFixed(1) + " 秒。";
        if (state.limitedBy === "seekable-range") status += " 当前缓冲不足，剩余偏移仍可尝试撤销。";
        if (state.limitedBy === "not-ready") status += " 请等待媒体就绪或定位完成。";
        if (state.limitedBy === "not-seekable") status += " 当前缺少唯一可用的 seek 缓冲范围。";
        status += " 这不是内容差值的测量结果。";
    }
    panel.querySelector("[data-sync-status]").textContent = status;
    const capabilities = sync ? sync.getCapabilities(valid ? draft : 0) : { original: { available: false, reason: "not-ready" }, external: { available: false, reason: "not-ready" }, canApply: false, canSeekEdge: false, busy: false };
    for (const role of ["original", "external"]) {
        const item = capabilities[role];
        const reason = item.detail === "seeking" ? "正在定位，请等待" : item.detail === "multiple-ranges" ? "存在多个缓冲区间，无法安全选定" : StreamSwitcher_syncReason(item.reason);
        panel.querySelector("[data-sync-capability-" + role + "]").textContent = (role === "original" ? "原直播：" : "外部流：") + (item.available ? "可定位，当前可回退 " + (item.snapshot.currentTime - item.snapshot.seekable.start).toFixed(1) + " 秒。" : reason + "。");
    }
    const busy = !sync || capabilities.busy;
    input.disabled = busy;
    panel.querySelector('[data-action="sync-apply"]').disabled = busy || !valid || !capabilities.canApply;
    const zero = sync ? sync.getCapabilities(0) : capabilities;
    panel.querySelector('[data-action="sync-undo"]').disabled = busy || !zero.canApply;
    panel.querySelector('[data-action="sync-edge"]').disabled = busy || !capabilities.canSeekEdge;
    for (const button of panel.querySelectorAll("[data-sync-step]")) {
        const next = draft + Number(button.dataset.syncStep);
        button.disabled = busy || !valid || Math.abs(next) > 60 || !sync.getCapabilities(next).canApply;
    }
}

function StreamSwitcher_render() {
    const panel = StreamSwitcher.panel;
    if (!panel) return;
    const session = StreamSwitcher.session;
    const active = !!(session && session.sessionStatus === "active");
    panel.querySelector("[data-status]").textContent = StreamSwitcher.status;
    panel.querySelector("[data-warning]").textContent = StreamSwitcher.settings ? StreamSwitcher.settings.warning : "";
    panel.querySelector('[data-action="restore"]').disabled = !session && !StreamSwitcher.timelineProbeController;
    panel.querySelector("[data-loading-play]").disabled = !session;
    panel.querySelector("[data-loading-play]").hidden = active;
    StreamSwitcher_renderSync(session, active);
    panel.querySelector("[data-sync-controls]").hidden = !!(active && session && session.timeline && session.audioSync);
    for (const fieldset of panel.querySelectorAll("[data-session-controls]")) fieldset.disabled = !active;
    panel.querySelector("[data-video-source]").textContent = session && session.timeline ? "视频来源：替换视频流（" + ((session.playbackState && session.playbackState.activeSegmentId) || session.timeline.segments[0].segmentId) + "；单一画面）；实际偏移：无（未施加）；basis：媒体逻辑时间线。" : "视频来源：斗鱼原画面；实际偏移：无；basis：原播放器时钟。";
    const progress = panel.querySelector("[data-timeline-progress]");
    if (progress) {
        if (!session || !session.useScheduler || !session.timeline) progress.textContent = "片段进度：尚未开始。";
        else {
            const segments = session.timeline.segments;
            const index = segments.findIndex(item => item.segmentId === (session.playbackState && session.playbackState.activeSegmentId));
            if (index < 0) progress.textContent = "片段进度：正在准备时间线。";
            else {
                const segment = segments[index], nowMs = Number(session.video.currentTime) * 1000;
                const elapsed = Number.isFinite(nowMs) ? Math.max(0, nowMs - segment.inPointMs) : 0;
                const duration = segment.outPointMs === null ? null : segment.outPointMs - segment.inPointMs;
                progress.textContent = "片段进度：" + (index + 1) + "/" + segments.length + "；本段 " + (elapsed / 1000).toFixed(1) + " 秒" + (duration === null ? "（开放尾段）" : " / " + (duration / 1000).toFixed(1) + " 秒（" + Math.min(100, Math.round(elapsed / duration * 100)) + "%）");
            }
        }
    }
    panel.querySelector("[data-audio-source]").textContent = session && session.audio ? StreamSwitcher_audioStatus(session) : "音频来源：斗鱼原直播；实际偏移：未确认；basis：未知时钟。";
    panel.querySelector("[data-danmaku-source]").textContent = session && session.danmakuStatus ? "弹幕来源：" + session.danmakuStatus : "弹幕来源：当前斗鱼房间；实际偏移：0 ms（默认）；basis：接收时刻估计或未知；采用原生时序，未对齐替换画面。";
    panel.querySelector("[data-region-status]").textContent = "旧区域设置仅保留于配置，不应用；单画面替换模式不支持原画面挖孔。";
    if (!active || !session.audio) return;
    const state = session.audio.getState();
    for (const name of ["original", "external"]) {
        panel.querySelector(`[data-audio="${name}"]`).checked = !state[name].muted;
        panel.querySelector(`[data-volume="${name}"]`).value = Math.round(state[name].volume * 100);
        panel.querySelector(`[data-volume-label="${name}"]`).textContent = Math.round(state[name].volume * 100) + "%";
    }
    if (typeof VolumeMouseScrolling_SyncVolumeUI === "function") VolumeMouseScrolling_SyncVolumeUI(session.audio.getWheelVolume());
    panel.querySelector('[name="wheel"]').value = session.audio.getWheelTarget();
    const audioStatus = session.hasAudio === "no" ? "该外部流无可用音轨。" : session.hasAudio === "yes" ? "外部流已识别到音轨。" : "外部流音轨状态未知；无法确认是否含声音。";
    panel.querySelector("[data-audio-status]").textContent = audioStatus + " 当前滚轮控制：" + (session.audio.getWheelTarget() === "external" ? "外部流。" : "原直播。");
    const audioInput = panel.querySelector('[name="audio-delay-ms"]');
    // Initialize once per session. A blurred draft still belongs to the user:
    // polling, media events and unrelated controls must not restore an old request.
    if (audioInput && session.audioSync && audioInput.dataset.generation !== String(session.generation)) {
        audioInput.value = String(session.audioSync.getRequestedAudioDelayMs());
        audioInput.dataset.generation = String(session.generation);
    }
    panel.querySelector("[data-audio-sync-status]").textContent = session.audioSync ? StreamSwitcher_audioStatus(session) : "音频时钟映射未建立，未声称同步。";
}

function StreamSwitcher_findConflict(original) {
    if (window.__pip_is_active__ || document.pictureInPictureElement) return "请先退出画中画";
    if (typeof panorama !== "undefined" && panorama) return "请先退出全景模式";
    if (typeof videoScale !== "undefined" && Math.abs(videoScale - 1) > 0.001) return "请先复位局部缩放（或刷新页面）";
    if (typeof isEnhanceQuality !== "undefined" && isEnhanceQuality) return "请先关闭画质增强";
    if (typeof Joysound_isEnabled === "function" && Joysound_isEnabled()) return "请先关闭 Joysound 音效";
    if (original.playbackRate !== 1) return "请先将原直播倍速设为 1.0";
    for (let element = original; element && element !== document.body; element = element.parentElement) {
        const style = getComputedStyle(element);
        if ((style.transform && style.transform !== "none" && !/^matrix\(1,\s*0,\s*0,\s*1,/.test(style.transform)) || (style.filter && style.filter !== "none") || (style.perspective && style.perspective !== "none")) return "请先重置原画面的缩放、旋转或滤镜";
        if (element.classList.contains("layout-Player-video")) break;
    }
    if (getComputedStyle(original).objectFit === "cover" || document.getElementById("Ex_Style_Cinema")) return "请先将影院比例恢复默认";
    if (document.fullscreenElement === original) return "请先退出视频元素全屏，改用播放器容器全屏";
    return "";
}

function StreamSwitcher_timelineReject(code, message, path) {
    return { ok: false, timeline: null, error: { code, message, path: Array.isArray(path) ? path : [] } };
}

function StreamSwitcher_timelineErrorText(error) {
    const item = error || { code: "timeline:invalid", message: "时间线无效。", path: [] };
    const pathParts = Array.isArray(item.path) ? item.path.slice() : [];
    if (pathParts[0] === "segments") pathParts[0] = "timeline";
    const path = pathParts.length ? pathParts.map((part, index) => index === 0 ? String(part) : typeof part === "number" ? "[" + part + "]" : "." + String(part)).join("") : "$";
    const measured = Number.isFinite(item.pointMs) ? "；请求 " + item.pointMs + "ms，实测 " + (Number.isFinite(item.measuredMs) ? item.measuredMs + "ms" : "未知") + "，容差 " + item.toleranceMs + "ms" : "";
    return "清单拒绝：" + item.code + "；字段路径：" + path + (item.segmentId ? "；片段：" + item.segmentId : "") + (item.mediaErrorCode ? "；媒体错误码：" + item.mediaErrorCode : "") + measured + "；" + item.message;
}

function StreamSwitcher_timelineInput(text) {
    if (typeof text !== "string" || !text.trim()) return StreamSwitcher_timelineReject("ui:empty", "请输入版本化时间线 JSON。", []);
    let value;
    try { value = JSON.parse(text); }
    catch (error) { return StreamSwitcher_timelineReject("json:parse", "无法解析 JSON。", ["$"]); }
    if (!value || typeof value !== "object" || Array.isArray(value)) return StreamSwitcher_timelineReject("input:object", "清单必须是 JSON 对象。", []);
    if (Object.prototype.hasOwnProperty.call(value, "schemaVersion")) {
        if (value.schemaVersion !== 1) return StreamSwitcher_timelineReject("ui:version", "仅支持 schemaVersion 为 1。", ["schemaVersion"]);
        if (!Array.isArray(value.timeline)) return StreamSwitcher_timelineReject("ui:timeline", "timeline 必须是片段数组。", ["timeline"]);
        return { ok: true, input: { timelineSchemaVersion: 1, kind: "timeline", clock: "media", segments: value.timeline }, error: null };
    }
    if (value.timelineSchemaVersion === 1 && value.kind === "timeline" && value.clock === "media" && Array.isArray(value.segments)) return { ok: true, input: value, error: null };
    return StreamSwitcher_timelineReject("ui:version", "需要 {schemaVersion:1,timeline:[...]} 或冻结的 timelineSchemaVersion 清单。", ["schemaVersion"]);
}

function StreamSwitcher_probeTimelineSources(input, options) {
    return StreamSwitcherCutCapability.probeTimeline(input, options);
}

function StreamSwitcher_cancelTimelineProbe() {
    if (StreamSwitcher.timelineProbeController) StreamSwitcher.timelineProbeController.abort();
    StreamSwitcher.timelineProbeController = null;
}

function StreamSwitcher_verifyTimelineBoundary(segment, edge, timeMs, prepared) {
    if (prepared && typeof prepared.verifyBoundary === "function") {
        const proof = prepared.verifyBoundary(segment, edge, timeMs);
        if (proof) return Promise.resolve(proof);
    }
    const probe = prepared && prepared.probes && prepared.probes[segment.segmentId];
    if (!segment || segment.independentBoundary !== true || !probe || !Array.isArray(probe.boundaryTimesMs) || !probe.boundaryTimesMs.some(value => Math.abs(value - timeMs) <= 0.001) || !["keyframe", "protocol-boundary"].includes(probe.boundaryBasis) || !probe.seekableMs || !Number.isFinite(timeMs) || timeMs < probe.seekableMs.start || timeMs > probe.seekableMs.end) {
        if (prepared && prepared.boundaryChecks) prepared.boundaryChecks.push({ segmentId: segment && segment.segmentId || null, edge, targetMs: timeMs, verified: false, reason: "missing-boundary-or-range" });
        return Promise.resolve({ verified: false, mediaTimeMs: null, basis: "unknown" });
    }
    const video = probe.video, target = timeMs / 1000;
    if (!video.seeking && Math.abs(Number(video.currentTime) - target) <= 0.001) {
        if (prepared.boundaryChecks) prepared.boundaryChecks.push({ segmentId: segment.segmentId, edge, targetMs: timeMs, actualMs: Number(video.currentTime) * 1000, verified: true });
        return Promise.resolve({ verified: true, mediaTimeMs: timeMs, basis: probe.boundaryBasis });
    }
    return new Promise(resolve => {
        let settled = false;
        const finish = ok => {
            if (settled) return;
            settled = true; clearTimeout(timer); video.removeEventListener("seeked", check); video.removeEventListener("timeupdate", check);
            const actual = Number(video.currentTime) * 1000;
            const verified = ok && Number.isFinite(actual) && Math.abs(actual - timeMs) <= 250;
            if (prepared.boundaryChecks) prepared.boundaryChecks.push({ segmentId: segment.segmentId, edge, targetMs: timeMs, actualMs: Number.isFinite(actual) ? actual : null, verified });
            resolve({ verified, mediaTimeMs: verified ? timeMs : actual, basis: probe.boundaryBasis });
        };
        const check = () => { if (!video.seeking && Math.abs(Number(video.currentTime) - target) <= 0.25) finish(true); };
        const timer = setTimeout(() => finish(false), 1500);
        video.addEventListener("seeked", check); video.addEventListener("timeupdate", check);
        try { video.currentTime = target; check(); } catch (error) { finish(false); }
    });
}

function StreamSwitcher_verifyTimelineCompatibility(from, to, prepared) {
    const left = prepared && prepared.probes && prepared.probes[from.segmentId], right = prepared && prepared.probes && prepared.probes[to.segmentId];
    const compatible = !!left && !!right && left.playable && right.playable && left.type === right.type && !!left.suffix && left.suffix === right.suffix;
    return Promise.resolve({ verified: compatible, compatible, basis: compatible ? "decoded-same-container" : "unverified" });
}

function StreamSwitcher_createTimelineAdapter(session) {
    return StreamSwitcherPlayback.createBrowserAdapter(session.video, StreamSwitcherEngine_create, {
        onMediaState: state => StreamSwitcher_onMedia(session, state), loadTimeoutMs: 10000, seekTimeoutMs: 1500, seekToleranceMs: 250,
    });
}

function StreamSwitcher_applyTimelineText(text) {
    StreamSwitcher_cancelTimelineProbe();
    const token = (StreamSwitcher.timelineSubmissionGeneration || 0) + 1;
    StreamSwitcher.timelineSubmissionGeneration = token;
    const parsed = StreamSwitcher_timelineInput(text);
    const reject = error => {
        const message = StreamSwitcher_timelineErrorText(error);
        StreamSwitcher.panel.querySelector("[data-timeline-error]").textContent = message;
        StreamSwitcher_message(message, true);
        return false;
    };
    if (!parsed.ok) return Promise.resolve(reject(parsed.error));
    const controller = new AbortController();
    StreamSwitcher.timelineProbeController = controller;
    const errorNode = StreamSwitcher.panel.querySelector("[data-timeline-error]");
    errorNode.textContent = "正在检查 JSON 字段…";
    const structural = StreamSwitcherTimeline_normalize(parsed.input, { multiUrlSupported: true, structureOnly: true });
    if (!structural || structural.ok !== true) { StreamSwitcher.timelineProbeController = null; return Promise.resolve(reject(structural && structural.error)); }
    StreamSwitcher_render();
    errorNode.textContent = "正在探测时长、唯一可寻址范围、关键帧及裁剪两端的实际 seek…";
    return StreamSwitcher_probeTimelineSources(parsed.input, { signal: controller.signal, timeoutMs: 8000 }).then(prepared => {
        if (StreamSwitcher.timelineProbeController === controller) StreamSwitcher.timelineProbeController = null;
        if (token !== StreamSwitcher.timelineSubmissionGeneration) { prepared.dispose(); return false; }
        const normalized = StreamSwitcherTimeline_normalize(parsed.input, prepared.context);
        if (!normalized || normalized.ok !== true) { prepared.dispose(); return reject(normalized && normalized.error); }
        errorNode.textContent = "";
        const session = StreamSwitcher_apply("", "", { timeline: normalized.timeline, prepared, scheduler: true });
        if (!session && prepared) prepared.dispose();
        return !!session;
    }).catch(error => {
        if (token !== StreamSwitcher.timelineSubmissionGeneration) return false;
        if (StreamSwitcher.timelineProbeController === controller) StreamSwitcher.timelineProbeController = null;
        return reject(error && error.code ? error : { code: "probe:media", message: error.message || "媒体探测失败。", path: ["timeline"] });
    });
}

function StreamSwitcher_apply(url, type, options) {
    if (!(options && options.scheduler)) {
        StreamSwitcher_cancelTimelineProbe();
        StreamSwitcher.timelineSubmissionGeneration = (StreamSwitcher.timelineSubmissionGeneration || 0) + 1;
    }
    let source, timeline;
    try {
        if (options && options.scheduler === true) { source = null; timeline = options.timeline; }
        else { source = StreamSwitcherEngine_parseSource(url, type); timeline = StreamSwitcher_createTimeline(source); }
    } catch (error) { StreamSwitcher_message(error.message, true); return; }
    if (StreamSwitcher.panel && !(options && options.scheduler)) StreamSwitcher.panel.querySelector("[data-timeline-error]").textContent = "";
    const original = StreamSwitcher_getOriginal();
    if (!original || !original.parentElement) { StreamSwitcher_message("未找到斗鱼原视频，请等待直播播放器加载完成。", true); return; }
    const conflict = StreamSwitcher_findConflict(original);
    if (conflict) { StreamSwitcher_message(conflict + "，再应用自定义流。", true); return; }
    StreamSwitcher_restore("", true);
    const host = original.parentElement;
    const layer = document.createElement("div");
    layer.className = "ex-stream-layer";
    layer.style.visibility = "hidden";
    const video = document.createElement("video");
    video.setAttribute("data-ex-stream-video", "");
    video.setAttribute("playsinline", "");
    video.disablePictureInPicture = true;
    video.muted = true;
    video.preload = "auto";
    layer.appendChild(video);
    const session = {
        generation: ++StreamSwitcher.generation, sessionStatus: "loading", mediaStatus: "loading",
        original, host, layer, video, timeline, prepared: options && options.prepared || null, useScheduler: !!(options && options.scheduler), activeSegmentId: timeline && timeline.segments[0] ? timeline.segments[0].segmentId : null, roomId: StreamSwitcher_roomId(), path: location.pathname,
        wasPaused: original.paused, hasAudio: "unknown", disposers: [],
        oldOriginalVisibility: original.style.getPropertyValue("visibility"),
        oldOriginalVisibilityPriority: original.style.getPropertyPriority("visibility"),
        oldHostPosition: host.style.getPropertyValue("position"), oldHostPriority: host.style.getPropertyPriority("position")
    };
    StreamSwitcher.session = session;
    if (getComputedStyle(host).position === "static") {
        host.style.setProperty("position", "relative");
        session.ownsHostPosition = true;
    }
    // Same stacking level as the original, inserted immediately after it: do not leap over danmaku/control layers.
    layer.style.zIndex = getComputedStyle(original).zIndex;
    original.insertAdjacentElement("afterend", layer);
    session.loadTimer = setTimeout(() => StreamSwitcher_fail(session, "加载超过 30 秒，已恢复原直播。请检查地址、鉴权、跨域和编码。"), 30000);
    const onFrame = () => StreamSwitcher_tryActivate(session);
    video.addEventListener("playing", onFrame);
    session.disposers.push(() => video.removeEventListener("playing", onFrame));
    try {
        if (session.useScheduler) {
            session.playback = StreamSwitcherPlayback_create(timeline, StreamSwitcher_createTimelineAdapter(session), {
                generation: session.generation,
                verifyResourceSwitch: (from, to) => session.prepared && typeof session.prepared.verifyResourceSwitch === "function" ? session.prepared.verifyResourceSwitch(from, to) : null,
                verifyBoundary: (segment, edge, timeMs) => StreamSwitcher_verifyTimelineBoundary(segment, edge, timeMs, session.prepared),
                verifyCompatibility: (from, to) => StreamSwitcher_verifyTimelineCompatibility(from, to, session.prepared),
                onState: state => StreamSwitcher_onPlayback(session, state),
            });
            StreamSwitcher_message("正在验证切点并准备首片段；就绪前继续显示斗鱼原直播。", true);
            Promise.resolve(session.playback.start()).then(() => {
                if (session.prepared) { session.prepared.dispose(); session.prepared = null; }
            }).catch(error => {
                if (!StreamSwitcher_isCurrent(session) && StreamSwitcher.session) return;
                const checks = session.prepared && session.prepared.boundaryChecks || [];
                if (StreamSwitcher.panel) StreamSwitcher.panel.querySelector("[data-timeline-error]").textContent = "调度拒绝：" + (error.code || "playback:failed") + "；" + (error.streamSwitcherMessage || error.message || "时间线校验失败。") + (checks.length ? "；切点检查：" + checks.map(item => item.segmentId + "/" + item.edge + " 请求 " + item.targetMs + "ms 实测 " + (item.actualMs === null || item.actualMs === undefined ? "未知" : item.actualMs + "ms") + "（" + (item.verified ? "通过" : "拒绝") + "）").join("；") : "");
                if (session.prepared) { session.prepared.dispose(); session.prepared = null; }
                if (StreamSwitcher_isCurrent(session)) StreamSwitcher_fail(session, error.streamSwitcherMessage || error.message || "时间线拒绝播放，已恢复斗鱼原直播。");
            });
        } else {
            session.engine = StreamSwitcherEngine_create(video, source, state => StreamSwitcher_onMedia(session, state));
            StreamSwitcher_message("正在加载外部流，首帧出现前继续显示斗鱼原直播。", true);
            Promise.resolve(session.engine.start()).then(() => {
                if (session.timeline && typeof StreamSwitcherPlayback_create === "function" && StreamSwitcher_isCurrent(session)) StreamSwitcher_play(true);
            }).catch(error => {
                if (!StreamSwitcher_isCurrent(session)) return;
                if (error && error.name === "NotAllowedError") StreamSwitcher_message("浏览器阻止自动播放，请点击“播放两路 / 启用声音”，或重新应用地址。", true);
                else StreamSwitcher_fail(session, "外部流启动失败，已恢复原直播。请检查网络、跨域和播放类型。");
            });
        }
    } catch (error) {
        if (session.prepared) { session.prepared.dispose(); session.prepared = null; }
        StreamSwitcher_fail(session, error.message || "无法创建外部流播放器，已恢复斗鱼原直播。");
    }
    return StreamSwitcher_isCurrent(session) ? session : null;
}

function StreamSwitcher_isCurrent(session) {
    return StreamSwitcher.session === session && session.generation === StreamSwitcher.generation;
}

function StreamSwitcher_onPlayback(session, state) {
    if (!StreamSwitcher_isCurrent(session) || !state) return;
    session.playbackState = state;
    session.activeSegmentId = state.activeSegmentId || session.activeSegmentId || null;
    if (state.mediaStatus === "error" || state.phase === "failed") {
        StreamSwitcher_fail(session, state.message || "外部流时间线播放失败，已恢复斗鱼原直播。");
        return;
    }
    if (state.phase === "ended") {
        StreamSwitcher_restore("时间线播放完成，已恢复斗鱼原直播。", true);
        return;
    }
    if (state.phase === "playing") StreamSwitcher_tryActivate(session);
    if (session.sessionStatus === "active") StreamSwitcher_render();
}

function StreamSwitcher_onMedia(session, state) {
    if (!StreamSwitcher_isCurrent(session)) return;
    session.mediaStatus = state.mediaStatus;
    session.hasAudio = state.hasAudio || session.hasAudio;
    if (state.mediaStatus === "error") {
        StreamSwitcher_fail(session, state.message || "外部流播放出错，已恢复斗鱼原直播。");
        return;
    }
    if (state.mediaStatus === "stopped") { if (session.useScheduler) return; StreamSwitcher_fail(session, "外部流已结束，已恢复斗鱼原直播。"); return; }
    if (state.mediaStatus === "buffering" && session.sessionStatus === "active") {
        if (!session.stallTimer) session.stallTimer = setTimeout(() => StreamSwitcher_fail(session, "外部流持续缓冲超过 30 秒，已恢复斗鱼原直播。"), 30000);
    } else {
        clearTimeout(session.stallTimer);
        session.stallTimer = null;
    }
    if (state.mediaStatus === "playing") StreamSwitcher_tryActivate(session);
    if (session.sessionStatus === "active") {
        const labels = { playing: "播放中", paused: "已暂停", buffering: "正在缓冲" };
        StreamSwitcher_message("自定义流" + (labels[state.mediaStatus] || "加载中") + (state.message ? "：" + state.message : "。"));
    } else if (state.message) StreamSwitcher_message(state.message);
    StreamSwitcher_render();
}

function StreamSwitcher_tryActivate(session) {
    if (!StreamSwitcher_isCurrent(session) || session.sessionStatus !== "loading" || session.video.readyState < 2 || !session.video.videoWidth || session.video.paused) return;
    // HAVE_CURRENT_DATA + playing confirms a decoded frame; a hidden layer may never
    // receive requestVideoFrameCallback, so do not wait for a compositor presentation.
    StreamSwitcher_activate(session);
}

function StreamSwitcher_activate(session) {
    if (!StreamSwitcher_isCurrent(session) || session.sessionStatus !== "loading") return;
    try {
        session.sessionStatus = "active";
        clearTimeout(session.loadTimer);
        session.audio = StreamSwitcherAudio_create(session.original, session.video, StreamSwitcher.settings.config.audio, state => {
            if (!StreamSwitcher_isCurrent(session)) return;
            StreamSwitcher.settings.config.audio = state;
            if (session.audioSync) {
                session.audioSync.setMode(state.mode);
                session.audioSync.setSelectedSource(StreamSwitcher_audioSource(session));
            }
            StreamSwitcher_save();
            StreamSwitcher_render();
        }, message => StreamSwitcher_message(message, true));
        session.preserveRegion = StreamSwitcherConfig_roomRegion(StreamSwitcher.settings.config, session.roomId);
        // Compatibility handle only: legacy region data is retained, never applied in V3.
        session.region = { isEditing: () => false, clear: () => false, destroy: () => {} };
        session.original.style.setProperty("visibility", "hidden");
        const timelineNow = StreamSwitcher_videoTimelineMs(session);
        const originalTimeMs = Number.isFinite(Number(session.original.currentTime)) && session.original.currentTime >= 0 ? session.original.currentTime * 1000 : null;
        const externalTimeMs = Number.isFinite(Number(session.video.currentTime)) && session.video.currentTime >= 0 ? session.video.currentTime * 1000 : null;
        const monotonicNow = typeof performance !== "undefined" && performance && typeof performance.now === "function" ? performance.now() : Date.now();
        session.clockAnchor = {
            videoTimelineMs: Number.isFinite(timelineNow) ? timelineNow : 0,
            originalMediaTimeMs: originalTimeMs,
            externalMediaTimeMs: externalTimeMs,
            monotonicMs: monotonicNow,
            basis: Number.isFinite(timelineNow) && originalTimeMs !== null ? "session-anchor" : "unknown",
        };
        if (session.audio && typeof session.audio.createAudioSync === "function" && typeof StreamSwitcherAudioSync_create === "function") {
            try {
                session.audioSync = session.audio.createAudioSync({
                    clockAnchor: session.clockAnchor,
                    videoTimelineMs: session.clockAnchor.videoTimelineMs,
                    generation: session.generation,
                    segmentId: session.activeSegmentId || (session.timeline && session.timeline.segments[0].segmentId) || "legacy-1",
                    isCurrent: () => StreamSwitcher_isCurrent(session),
                    getVideoTimelineMs: () => StreamSwitcher_videoTimelineMs(session),
                    onChange: () => { if (StreamSwitcher_isCurrent(session)) StreamSwitcher_render(); },
                });
            } catch (error) { session.audioSync = null; }
        }
        StreamSwitcher_bindDanmaku(session);
        session.sync = StreamSwitcherSync_create({
            videos: { original: session.original, external: session.video },
            isCurrent: () => StreamSwitcher_isCurrent(session) && location.pathname === session.path && session.original.isConnected && session.video.isConnected && StreamSwitcher_getOriginal() === session.original,
            canRestore: role => role === "external" || (location.pathname === session.path && StreamSwitcher_getOriginal() === session.original),
            onChange: state => { if (StreamSwitcher_isCurrent(session)) { session.syncState = state; StreamSwitcher_render(); } },
            onMessage: message => { if (StreamSwitcher_isCurrent(session)) StreamSwitcher_message(message, true); },
        });
        session.layer.style.visibility = "visible";
        StreamSwitcher_message("自定义流已启用；当前仅显示替换视频，音频与斗鱼房间弹幕来源独立，均未自动宣称对齐。", true);
        StreamSwitcher_play(true);
    } catch (error) { StreamSwitcher_fail(session, "无法激活组合播放器，已恢复原直播。"); }
}

function StreamSwitcher_play(play) {
    const session = StreamSwitcher.session;
    if (!session) return;
    const videos = session.sessionStatus === "active" ? [session.original, session.video] : [session.video];
    if (!play) { videos.forEach(video => video.pause()); return; }
    const attempts = videos.map(video => {
        try { return Promise.resolve(video.play()); } catch (error) { return Promise.reject(error); }
    });
    Promise.allSettled(attempts).then(results => {
        if (!StreamSwitcher_isCurrent(session)) return;
        const failed = results.map((result, index) => result.status === "rejected" ? (videos[index] === session.original ? "原直播" : "外部流") : "").filter(Boolean);
        if (failed.length) StreamSwitcher_message(failed.join("、") + "播放被拒绝，请点击“播放两路 / 启用声音”重试；也可切换静音。", true);
    });
}

function StreamSwitcher_fail(session, message) {
    if (StreamSwitcher_isCurrent(session)) StreamSwitcher_restore(message, true);
}

function StreamSwitcher_restore(message, open) {
    StreamSwitcher_cancelTimelineProbe();
    StreamSwitcher.timelineSubmissionGeneration = (StreamSwitcher.timelineSubmissionGeneration || 0) + 1;
    const session = StreamSwitcher.session;
    let syncWarning = "";
    if (session) {
        session.sessionStatus = "disposing";
        ++StreamSwitcher.generation;
        StreamSwitcher.session = null;
        clearTimeout(session.loadTimer);
        clearTimeout(session.stallTimer);
        for (const dispose of session.disposers) { try { dispose(); } catch (error) {} }
        if (session.sync) {
            try {
                const result = session.sync.destroy();
                if ((result.remaining.original > 0.05 || (result.unconfirmed && result.unconfirmed.original)) && session.original.isConnected && StreamSwitcher_getOriginal() === session.original) syncWarning = " 原直播的手动延迟尚未确认完全撤回，请检查原播放器位置。";
            } catch (error) { syncWarning = " 原直播的手动延迟未能确认撤回，请检查原播放器位置。"; }
        }
        if (session.prepared) { try { session.prepared.dispose(); } catch (error) {} session.prepared = null; }
        for (const controller of [session.region, session.audioSync, session.audio, session.danmaku, session.playback, session.engine]) { try { if (controller) controller.destroy(); } catch (error) {} }
        session.layer.remove();
        if (session.original && session.original.style) {
            if (session.oldOriginalVisibility) session.original.style.setProperty("visibility", session.oldOriginalVisibility, session.oldOriginalVisibilityPriority);
            else session.original.style.removeProperty("visibility");
        }
        if (session.ownsHostPosition && session.host.style.position === "relative") {
            if (session.oldHostPosition) session.host.style.setProperty("position", session.oldHostPosition, session.oldHostPriority);
            else session.host.style.removeProperty("position");
        }
        if (session.original.isConnected && session.sessionStatus === "disposing") {
            if (session.wasPaused) session.original.pause();
            else if (session.original.paused) {
                const restoreGeneration = StreamSwitcher.generation;
                try { Promise.resolve(session.original.play()).catch(() => {
                    if (StreamSwitcher.generation === restoreGeneration && !StreamSwitcher.session) StreamSwitcher_message("原画面已恢复，浏览器阻止播放，请点击原播放器播放按钮。", true);
                }); } catch (error) {}
            }
        }
        session.sessionStatus = "idle";
    }
    if (message || syncWarning) StreamSwitcher_message((message || "已恢复斗鱼原直播。") + syncWarning, open);
    StreamSwitcher_render();
}

function StreamSwitcher_conflictTarget(target) {
    return target && target.closest && target.closest('#ex-camera, #ex-videosync, #ex-cinema, [id^="videospeed__"], [id^="filter__"], #switch__enhance, #vtoolbar-menu-filter, #vtoolbar-menu-joysound, #vtoolbar-menu-enhanced-pip, [id*="pip-native"], [id*="pip-enhanced"], [class*="pip-"], [title*="画中画"]');
}

function StreamSwitcher_stopEvent(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
}

function StreamSwitcher_onPointerdown(event) {
    const session = StreamSwitcher.session;
    if (!session) return;
    const zoom = event.ctrlKey && event.button === 0 && session.host.contains(event.target);
    if (!zoom && !StreamSwitcher_conflictTarget(event.target)) return;
    StreamSwitcher_stopEvent(event);
    StreamSwitcher_message("此工具暂未适配自定义流，请先恢复斗鱼原直播。", true);
}

function StreamSwitcher_onClick(event) {
    const session = StreamSwitcher.session;
    if (!session || !event.target.closest || event.target.closest('#ex-stream-panel, .ex-stream-region-editor, [data-ex-stream-entry]')) return;
    if (StreamSwitcher_conflictTarget(event.target)) { StreamSwitcher_onPointerdown(event); return; }
    if (session.sessionStatus !== "active") return;
    const volume = event.target.closest('.volume-07c230');
    if (volume && !event.target.closest('[class*="volume-bar"]')) {
        StreamSwitcher_stopEvent(event);
        const name = session.audio.getWheelTarget();
        session.audio.setSource(name, { muted: !session.audio.getState()[name].muted });
        StreamSwitcher_render();
        return;
    }
    const playButton = event.target.closest('[title="播放"], [title="暂停"], [aria-label="播放"], [aria-label="暂停"], [class^="play-"], [class^="pause-"]');
    const surface = session.host.contains(event.target) && !event.target.closest('button, a, input, select, [role="button"], [class*="controlbar"], [class*="menu-"]');
    if (surface || playButton) {
        StreamSwitcher_stopEvent(event);
        StreamSwitcher_play(session.original.paused || session.video.paused);
    }
}

function StreamSwitcher_onKeydown(event) {
    const session = StreamSwitcher.session;
    if (!session || !event.target || event.target.isContentEditable || event.target.closest('input, textarea, select, button, #ex-stream-panel, .ex-stream-region-editor')) return;
    if (session.region && session.region.isEditing()) return;
    if (event.code === "Space" || event.key === " ") {
        StreamSwitcher_stopEvent(event);
        if (!event.repeat) StreamSwitcher_play(session.original.paused || session.video.paused);
    } else if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
        StreamSwitcher_stopEvent(event);
        StreamSwitcher_message("请在“自定义视频流 → 同步控制”中调整手动延迟或分别追到直播边缘。", true);
    } else if (["ArrowUp", "ArrowDown"].includes(event.key) && session.audio) {
        StreamSwitcher_stopEvent(event);
        session.audio.setWheelVolume(session.audio.getWheelVolume() + (event.key === "ArrowUp" ? 0.05 : -0.05));
    } else if (event.key.toLowerCase() === "m" && session.audio && !event.ctrlKey && !event.altKey && !event.metaKey) {
        StreamSwitcher_stopEvent(event);
        const target = session.audio.getWheelTarget();
        session.audio.setSource(target, { muted: !session.audio.getState()[target].muted });
    }
}

function StreamSwitcher_onWheel(event) {
    const session = StreamSwitcher.session;
    if (!session || !event.target.closest) return;
    if (event.ctrlKey && session.host.contains(event.target)) {
        StreamSwitcher_stopEvent(event);
        StreamSwitcher_message("自定义流启用期间不支持 Ctrl + 滚轮缩放，请先恢复原直播。", true);
    } else if (session.audio && event.target.closest('.volume-07c230') && event.deltaY) {
        StreamSwitcher_stopEvent(event);
        session.audio.setWheelVolume(session.audio.getWheelVolume() + (event.deltaY < 0 ? 0.05 : -0.05));
        StreamSwitcher_render();
    }
}

function StreamSwitcher_onFullscreen() {
    const session = StreamSwitcher.session;
    if (session && document.fullscreenElement === session.original) {
        StreamSwitcher_restore("原生视频元素全屏无法包含覆盖层，已恢复原直播。请使用播放器容器全屏。", true);
    }
}

function StreamSwitcher_attachVideoTools() {
    if (StreamSwitcher.initialized) StreamSwitcher_mountEntries();
}

function StreamSwitcher_attachVideoTools() {
    if (StreamSwitcher.initialized) StreamSwitcher_mountEntries();
}
