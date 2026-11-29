/*
 * rect 始终相对于原视频的完整可见内容归一化，不包含 contain 黑边。
 * 孔由 original 的屏幕内容坐标映射到 layer，位置不随替换视频宽高比改变。
 * 不移动、复制或采集 original；v1 拒绝 cover、非居中定位及被裁切的 none。
 * host 须由调用方提供定位上下文；视觉样式由同名 CSS 类提供。
 */
function StreamSwitcherRegion_normalize(rect) {
    if (!rect || typeof rect !== "object" || Array.isArray(rect)) return null;
    const { x, y, width, height } = rect;
    if (![x, y, width, height].every((value) => typeof value === "number" && Number.isFinite(value))) return null;
    if (x < 0 || y < 0 || width <= 0 || height <= 0 || x > 1 || y > 1 || width > 1 || height > 1) return null;
    if (x + width > 1 || y + height > 1) return null;
    return { x, y, width, height };
}

function StreamSwitcherRegion_bounds(element) {
    if (!element || typeof element.getBoundingClientRect !== "function") return null;
    const bounds = element.getBoundingClientRect();
    if (!bounds) return null;
    const rect = {
        x: bounds.left === undefined ? bounds.x : bounds.left,
        y: bounds.top === undefined ? bounds.y : bounds.top,
        width: bounds.width,
        height: bounds.height,
    };
    if (!Object.values(rect).every((value) => typeof value === "number" && Number.isFinite(value))) return null;
    return rect.width > 0 && rect.height > 0 ? rect : null;
}

function StreamSwitcherRegion_measure(video) {
    const fail = (reason) => ({ rect: null, reason });
    if (!video || !Number.isFinite(video.videoWidth) || !Number.isFinite(video.videoHeight) || video.videoWidth <= 0 || video.videoHeight <= 0) {
        return fail("视频尺寸尚未就绪，请等待视频加载后再设置挖孔。");
    }
    const bounds = StreamSwitcherRegion_bounds(video);
    if (!bounds) return fail("视频当前不可见，暂时无法计算挖孔区域。");
    const view = video.ownerDocument && video.ownerDocument.defaultView;
    let style;
    try {
        if (view && typeof view.getComputedStyle === "function") style = view.getComputedStyle(video);
        else if (typeof getComputedStyle === "function") style = getComputedStyle(video);
    } catch (_) {
        return fail("无法读取视频显示样式，暂时无法计算挖孔区域。");
    }
    if (!style) return fail("无法读取视频显示样式，暂时无法计算挖孔区域。");
    const position = (style.objectPosition || "50% 50%").trim().toLowerCase().replace(/\s+/g, " ");
    if (!["center", "center center", "50%", "50% 50%", "center 50%", "50% center"].includes(position)) {
        return fail("暂不支持非居中的 object-position，请使用 50% 50% 后再设置挖孔。");
    }
    const fit = (style.objectFit || "fill").trim().toLowerCase();
    if (fit === "cover") return fail("暂不支持 object-fit: cover，请使用 contain 或 fill 后再设置挖孔。");
    if (!["fill", "contain", "scale-down", "none"].includes(fit)) return fail("当前 object-fit 暂不支持挖孔，请使用 contain 或 fill。");

    const pixels = (value) => {
        const number = parseFloat(value);
        return Number.isFinite(number) && number >= 0 ? number : 0;
    };
    const left = pixels(style.borderLeftWidth) + pixels(style.paddingLeft);
    const right = pixels(style.borderRightWidth) + pixels(style.paddingRight);
    const top = pixels(style.borderTopWidth) + pixels(style.paddingTop);
    const bottom = pixels(style.borderBottomWidth) + pixels(style.paddingBottom);
    // computed width 保留小数；offsetWidth 用作无法取得 computed width 时的退路。
    const layoutSize = (value, offset, extra, fallback) => {
        if (typeof value === "string" && /^\d*\.?\d+px$/.test(value.trim())) {
            const size = parseFloat(value) + (style.boxSizing === "border-box" ? 0 : extra);
            if (Number.isFinite(size) && size > 0) return size;
        }
        return Number.isFinite(offset) && offset > 0 ? offset : fallback;
    };
    const layoutWidth = layoutSize(style.width, video.offsetWidth, left + right, bounds.width);
    const layoutHeight = layoutSize(style.height, video.offsetHeight, top + bottom, bounds.height);
    const boxWidth = layoutWidth - left - right;
    const boxHeight = layoutHeight - top - bottom;
    if (boxWidth <= 0 || boxHeight <= 0) return fail("视频内容区域为空，暂时无法设置挖孔。");
    const scaleX = bounds.width / layoutWidth;
    const scaleY = bounds.height / layoutHeight;
    let width = boxWidth;
    let height = boxHeight;
    if (fit !== "fill") {
        let scale = Math.min(boxWidth / video.videoWidth, boxHeight / video.videoHeight);
        if (fit === "scale-down") scale = Math.min(1, scale);
        if (fit === "none") scale = 1;
        width = video.videoWidth * scale;
        height = video.videoHeight * scale;
        if (width > boxWidth + 1e-7 || height > boxHeight + 1e-7) {
            return fail("当前 object-fit: none 裁切了视频，请使用 contain 或 fill 后再设置挖孔。");
        }
        width = Math.min(width, boxWidth);
        height = Math.min(height, boxHeight);
    }
    return {
        rect: {
            x: bounds.x + (left + (boxWidth - width) / 2) * scaleX,
            y: bounds.y + (top + (boxHeight - height) / 2) * scaleY,
            width: width * scaleX,
            height: height * scaleY,
        },
        reason: "",
    };
}

function StreamSwitcherRegion_contentRect(video) {
    return StreamSwitcherRegion_measure(video).rect;
}

// content 为 original 的屏幕内容矩形，bounds 为 layer 的屏幕边框盒。
function StreamSwitcherRegion_mapRect(rect, content, bounds) {
    rect = StreamSwitcherRegion_normalize(rect);
    if (!rect || !content || !bounds) return null;
    if (![content.x, content.y, content.width, content.height, bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) return null;
    if (content.width <= 0 || content.height <= 0 || bounds.width <= 0 || bounds.height <= 0) return null;
    const x = (content.x - bounds.x + rect.x * content.width) / bounds.width;
    const y = (content.y - bounds.y + rect.y * content.height) / bounds.height;
    const width = rect.width * content.width / bounds.width;
    const height = rect.height * content.height / bounds.height;
    if (x < -1e-9 || y < -1e-9 || x + width > 1 + 1e-9 || y + height > 1 + 1e-9) return null;
    const clampedX = Math.max(0, Math.min(1, x));
    const clampedY = Math.max(0, Math.min(1, y));
    return StreamSwitcherRegion_normalize({
        x: clampedX,
        y: clampedY,
        width: Math.min(width, 1 - clampedX),
        height: Math.min(height, 1 - clampedY),
    });
}

function StreamSwitcherRegion_polygon(rect) {
    const point = (x, y) => `${x * 100}% ${y * 100}%`;
    const a = point(rect.x, rect.y);
    const b = point(rect.x + rect.width, rect.y);
    const c = point(rect.x + rect.width, rect.y + rect.height);
    const d = point(rect.x, rect.y + rect.height);
    // 外环闭合后经重合的往返线进入内环；evenodd 只产生一个矩形孔。
    return `polygon(evenodd, 0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%, ${a}, ${b}, ${c}, ${d}, ${a}, 0% 0%)`;
}

function StreamSwitcherRegion_create({ original, layer, host, initial, onChange, onMessage }) {
    if (!original || !layer || !host || original === layer) throw new TypeError("挖孔需要独立的原视频、切换层和编辑容器。");
    const doc = host.ownerDocument || original.ownerDocument;
    const view = doc && doc.defaultView;
    if (!doc || !view) throw new TypeError("挖孔编辑器需要有效的文档容器。");
    const initialRect = StreamSwitcherRegion_normalize(initial && initial.rect);
    let saved = { enabled: !!(initial && initial.enabled === true && initialRect), rect: initialRect };
    let editing = null;
    let destroyed = false;
    let lastMessage = "";
    const listeners = [];
    const clone = (rect) => rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
    const largeEnough = (rect, content) => rect && rect.width * content.width >= 12 - 1e-7 && rect.height * content.height >= 12 - 1e-7;
    const report = (message) => {
        if (message !== lastMessage && typeof onMessage === "function") onMessage(message);
        lastMessage = message;
    };
    const listen = (target, type, callback, options, cleanup) => {
        target.addEventListener(type, callback, options);
        cleanup.push(() => target.removeEventListener(type, callback, options));
    };
    const clearClip = () => {
        layer.style.removeProperty("clip-path");
        layer.style.removeProperty("-webkit-clip-path");
    };
    const supported = () => {
        const css = view.CSS;
        return !!(css && typeof css.supports === "function" && css.supports("clip-path", StreamSwitcherRegion_polygon({ x: 0.2, y: 0.2, width: 0.6, height: 0.6 })));
    };
    const geometry = () => {
        const source = StreamSwitcherRegion_measure(original);
        if (!source.rect) return { reason: `原视频：${source.reason}已恢复全画面。` };
        const bounds = StreamSwitcherRegion_bounds(layer);
        if (!bounds) return { reason: "切换画面当前不可见，已恢复全画面。" };
        return { source: source.rect, bounds };
    };
    const finishDrag = (restore) => {
        if (!editing || !editing.drag) return;
        const current = editing;
        const drag = current.drag;
        current.drag = null;
        if (restore) current.draft = clone(drag.before);
        try {
            if (current.root.hasPointerCapture && current.root.hasPointerCapture(drag.id)) current.root.releasePointerCapture(drag.id);
        } catch (_) { /* 元素移除或浏览器已释放捕获。 */ }
    };
    const stopEditing = () => {
        if (!editing) return;
        const current = editing;
        finishDrag(false);
        editing = null;
        current.cleanup.forEach((remove) => remove());
        current.root.remove();
        if (current.visibility) layer.style.setProperty("visibility", current.visibility, current.visibilityPriority);
        else layer.style.removeProperty("visibility");
        if (current.focus && current.focus.isConnected && typeof current.focus.focus === "function") {
            current.focus.focus({ preventScroll: true });
        }
    };
    const draw = () => {
        if (!editing) return;
        const { box, root, draft, content } = editing;
        const bounds = StreamSwitcherRegion_bounds(root);
        if (!draft || !bounds) {
            box.style.display = "none";
            return;
        }
        const scaleX = root.offsetWidth > 0 ? bounds.width / root.offsetWidth : 1;
        const scaleY = root.offsetHeight > 0 ? bounds.height / root.offsetHeight : 1;
        box.style.display = "block";
        box.style.left = `${(content.x + draft.x * content.width - bounds.x) / scaleX}px`;
        box.style.top = `${(content.y + draft.y * content.height - bounds.y) / scaleY}px`;
        box.style.width = `${draft.width * content.width / scaleX}px`;
        box.style.height = `${draft.height * content.height / scaleY}px`;
    };
    function layout() {
        if (destroyed) return false;
        if (!saved.enabled && !editing) {
            clearClip();
            return true;
        }
        if (!supported()) {
            stopEditing();
            clearClip();
            report("当前浏览器不支持 polygon(evenodd) 挖孔，已恢复全画面。");
            return false;
        }
        const current = geometry();
        if (current.reason) {
            stopEditing();
            clearClip();
            report(current.reason);
            return false;
        }
        lastMessage = "";
        if (editing) {
            finishDrag(true);
            editing.content = current.source;
            clearClip();
            draw();
            return true;
        }
        const rect = StreamSwitcherRegion_mapRect(saved.rect, current.source, current.bounds);
        if (!rect) {
            clearClip();
            report("切换画面的区域映射失败，已恢复全画面。");
            return false;
        }
        const polygon = StreamSwitcherRegion_polygon(rect);
        layer.style.setProperty("clip-path", polygon);
        layer.style.setProperty("-webkit-clip-path", polygon);
        return true;
    }
    const cancel = () => {
        stopEditing();
        layout();
    };
    const confirm = () => {
        if (!editing || editing.drag) return;
        const current = geometry();
        if (current.reason) {
            stopEditing();
            clearClip();
            report(current.reason);
            return;
        }
        const rect = StreamSwitcherRegion_normalize(editing.draft);
        if (!largeEnough(rect, current.source)) {
            report("选区宽高均须至少 12 像素，请重新拖动后确认。");
            return;
        }
        saved = { enabled: true, rect };
        stopEditing();
        layout();
        if (typeof onChange === "function") onChange({ enabled: true, rect: clone(rect) });
    };
    const edit = () => {
        if (destroyed) return false;
        if (editing) return true;
        if (!supported()) {
            clearClip();
            report("当前浏览器不支持 polygon(evenodd) 挖孔，已恢复全画面。");
            return false;
        }
        const current = geometry();
        if (current.reason) {
            clearClip();
            report(current.reason);
            return false;
        }
        const root = doc.createElement("div");
        root.className = "ex-stream-region-editor";
        root.tabIndex = -1;
        root.setAttribute("role", "dialog");
        root.setAttribute("aria-label", "设置原画面透出区域");
        Object.assign(root.style, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%", touchAction: "none", userSelect: "none", pointerEvents: "auto" });
        const box = doc.createElement("div");
        box.className = "ex-stream-region-box";
        box.style.position = "absolute";
        ["nw", "ne", "sw", "se"].forEach((name) => {
            const handle = doc.createElement("div");
            handle.className = "ex-stream-region-handle";
            handle.setAttribute("data-handle", name);
            box.appendChild(handle);
        });
        const actions = doc.createElement("div");
        actions.className = "ex-stream-region-actions";
        const ok = doc.createElement("button");
        ok.type = "button";
        ok.textContent = "确认";
        ok.setAttribute("data-action", "confirm");
        const back = doc.createElement("button");
        back.type = "button";
        back.textContent = "取消";
        back.setAttribute("data-action", "cancel");
        actions.appendChild(ok);
        actions.appendChild(back);
        const hint = doc.createElement("div");
        hint.className = "ex-stream-region-hint";
        hint.textContent = "在视频内容内拖动建立选区，拖动选区可移动，拖动四角可缩放；确认保存，Esc 取消。";
        hint.style.pointerEvents = "none";
        root.appendChild(box);
        root.appendChild(actions);
        root.appendChild(hint);
        editing = {
            root, box, content: current.source, draft: clone(saved.rect), drag: null, cleanup: [],
            visibility: layer.style.getPropertyValue("visibility"),
            visibilityPriority: layer.style.getPropertyPriority("visibility"),
            focus: doc.activeElement,
        };
        layer.style.setProperty("visibility", "hidden", "important");
        host.appendChild(root);
        const contains = (parent, node) => parent === node || parent.contains(node);
        const point = (event, clamp) => {
            if (!editing || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return null;
            const content = editing.content;
            const x = (event.clientX - content.x) / content.width;
            const y = (event.clientY - content.y) / content.height;
            if (!clamp && (x < 0 || y < 0 || x > 1 || y > 1)) return null;
            return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
        };
        const updateDrag = (event) => {
            if (!editing || !editing.drag || event.pointerId !== editing.drag.id) return;
            const position = point(event, true);
            if (!position) return;
            const drag = editing.drag;
            const seed = drag.before;
            if (drag.mode === "move") {
                editing.draft = {
                    x: Math.max(0, Math.min(1 - seed.width, seed.x + position.x - drag.start.x)),
                    y: Math.max(0, Math.min(1 - seed.height, seed.y + position.y - drag.start.y)),
                    width: seed.width, height: seed.height,
                };
            } else {
                const x = Math.min(drag.anchor.x, position.x);
                const y = Math.min(drag.anchor.y, position.y);
                editing.draft = {
                    x, y,
                    width: Math.min(1 - x, Math.abs(position.x - drag.anchor.x)),
                    height: Math.min(1 - y, Math.abs(position.y - drag.anchor.y)),
                };
            }
            event.preventDefault();
            event.stopPropagation();
            draw();
        };
        const down = (event) => {
            if (!editing || editing.drag || event.isPrimary === false || event.button !== 0 || contains(actions, event.target)) return;
            let node = event.target;
            let handle = null;
            while (node && node !== root) {
                if (node.getAttribute && node.getAttribute("data-handle")) {
                    handle = node.getAttribute("data-handle");
                    break;
                }
                node = node.parentNode;
            }
            const before = clone(editing.draft);
            const mode = before && handle ? "resize" : before && contains(box, event.target) ? "move" : "new";
            // 边缘手柄可伸出内容边界；命中手柄时仍允许从边界处开始缩放。
            const position = point(event, mode !== "new");
            if (!position) return;
            let anchor = position;
            if (mode === "resize") {
                anchor = {
                    x: handle.includes("w") ? before.x + before.width : before.x,
                    y: handle.includes("n") ? before.y + before.height : before.y,
                };
            }
            editing.drag = { id: event.pointerId, mode, before, start: position, anchor };
            if (mode === "new") editing.draft = { x: position.x, y: position.y, width: 0, height: 0 };
            try { root.setPointerCapture(event.pointerId); } catch (_) { /* document 监听仍可完成或取消拖动。 */ }
            event.preventDefault();
            event.stopPropagation();
            lastMessage = "";
            draw();
        };
        const up = (event) => {
            if (!editing || !editing.drag || event.pointerId !== editing.drag.id) return;
            updateDrag(event);
            const rect = StreamSwitcherRegion_normalize(editing.draft);
            const small = !largeEnough(rect, editing.content);
            finishDrag(small);
            if (small) report("选区宽高均须至少 12 像素，已撤销本次拖动。");
            draw();
        };
        const abortDrag = (event) => {
            if (!editing || !editing.drag || event.pointerId !== editing.drag.id) return;
            finishDrag(true);
            draw();
            report("拖动已取消，未保存本次变更。");
        };
        const action = (callback) => (event) => {
            event.preventDefault();
            event.stopPropagation();
            callback();
        };
        listen(root, "pointerdown", down, false, editing.cleanup);
        listen(root, "click", (event) => event.stopPropagation(), false, editing.cleanup);
        listen(doc, "pointermove", updateDrag, true, editing.cleanup);
        listen(doc, "pointerup", up, true, editing.cleanup);
        listen(doc, "pointercancel", abortDrag, true, editing.cleanup);
        listen(root, "lostpointercapture", abortDrag, false, editing.cleanup);
        listen(ok, "click", action(confirm), false, editing.cleanup);
        listen(back, "click", action(cancel), false, editing.cleanup);
        listen(doc, "keydown", (event) => {
            if (event.key === "Escape") action(cancel)(event);
        }, true, editing.cleanup);
        clearClip();
        draw();
        root.focus({ preventScroll: true });
        return true;
    };
    const clear = () => {
        if (destroyed) return;
        stopEditing();
        saved = { enabled: false, rect: null };
        clearClip();
        if (typeof onChange === "function") onChange({ enabled: false, rect: null });
    };
    const destroy = () => {
        if (destroyed) return;
        destroyed = true;
        stopEditing();
        listeners.forEach((remove) => remove());
        if (observer) observer.disconnect();
        clearClip();
    };
    listen(view, "resize", layout, false, listeners);
    listen(doc, "fullscreenchange", layout, false, listeners);
    [original, layer].forEach((element) => {
        listen(element, "loadedmetadata", layout, false, listeners);
        listen(element, "resize", layout, false, listeners);
    });
    let observer = null;
    if (typeof view.ResizeObserver === "function") {
        observer = new view.ResizeObserver(layout);
        [original, layer, host].forEach((element) => observer.observe(element));
    }
    layout();
    return { edit, clear, layout, destroy, isEditing: () => !!editing };
}
