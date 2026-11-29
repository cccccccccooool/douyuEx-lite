// V3 D4: pure adaptation of messages from the existing Douyu room message chain.
// No socket, DOM, renderer, timer or persistence is owned by this module.
// Script globals (like the other StreamSwitcher modules):
//   StreamSwitcherDanmaku_mapMessage(message, context) -> normalized message | null
//   StreamSwitcherDanmaku_create(options) -> { ingest, drain, resetSession, getState, destroy }
// Both inputs require roomId + sessionGeneration; context identifies the CURRENT session.
// context: { roomId, sessionGeneration, sessionAnchor?, programAnchor?,
//            serverTimestampTrusted?: false, danmakuOffsetMs?: 0,
//            latePolicy?: "native-passthrough" }
// Anchors use the frozen D4 fields; timestamps/offsets are milliseconds. Timestamp
// trust comes from context, never from a message. Raw protocol parsing stays upstream.
// A return value decorates the existing message path; it is not a second render request.
// Invalid fields throw TypeError/RangeError; stale room/generation returns null.
// create-only options: now = performance.now, dedupWindowMs = 3000,
// maxCacheSize/maxQueueSize = 800, queueExpiryMs = 5000, maxLatenessMs = 1000.
// Queue policies require the existing consumer to opt into one scheduling path;
// these bounded defaults are implementation choices, not verified sync thresholds.
// T6 supplies the existing room events and owns session changes. Legacy config JSON
// is untouched; a legacy message needs a receive time and captured session identity
// at the existing event boundary before it can enter this runtime adapter.
function StreamSwitcherDanmaku_mapMessage(message, context) {
    return StreamSwitcherDanmaku_private.mapMessage(message, context);
}

function StreamSwitcherDanmaku_create(options) {
    return StreamSwitcherDanmaku_private.create(options);
}

const StreamSwitcherDanmaku_private = (() => {
    const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
    const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
    const finite = value => typeof value === "number" && Number.isFinite(value);
    const policies = ["native-passthrough", "queue-with-expiry", "drop-too-late"];
    const requireValue = (condition, field) => {
        if (!condition) throw new TypeError("无效的弹幕字段：" + field);
    };
    const nonnegative = (value, field) => {
        requireValue(finite(value) && value >= 0, field);
        return value;
    };
    const identity = value => {
        requireValue(object(value), "session/message");
        requireValue(own(value, "roomId") && typeof value.roomId === "string" && /^\d{1,20}$/.test(value.roomId), "roomId");
        requireValue(own(value, "sessionGeneration") && Number.isSafeInteger(value.sessionGeneration) &&
            value.sessionGeneration >= 0, "sessionGeneration");
    };
    const anchor = (value, clockField, field) => {
        if (value === undefined || value === null) return null;
        requireValue(object(value) && own(value, "videoTimelineMs") && own(value, clockField), field);
        return {
            videoTimelineMs: nonnegative(value.videoTimelineMs, field + ".videoTimelineMs"),
            [clockField]: nonnegative(value[clockField], field + "." + clockField),
        };
    };
    const readContext = value => {
        identity(value);
        const offset = own(value, "danmakuOffsetMs") ? value.danmakuOffsetMs : 0;
        const policy = own(value, "latePolicy") ? value.latePolicy : "native-passthrough";
        const trusted = own(value, "serverTimestampTrusted") ? value.serverTimestampTrusted : false;
        requireValue(finite(offset), "danmakuOffsetMs");
        requireValue(policies.includes(policy), "latePolicy");
        requireValue(typeof trusted === "boolean", "serverTimestampTrusted");
        return {
            roomId: value.roomId,
            sessionGeneration: value.sessionGeneration,
            sessionAnchor: anchor(own(value, "sessionAnchor") ? value.sessionAnchor : null, "monotonicMs", "sessionAnchor"),
            programAnchor: anchor(own(value, "programAnchor") ? value.programAnchor : null, "programDateTimeMs", "programAnchor"),
            serverTimestampTrusted: trusted,
            danmakuOffsetMs: offset === 0 ? 0 : offset,
            latePolicy: policy,
        };
    };
    const sameSession = (a, b) => a.roomId === b.roomId && a.sessionGeneration === b.sessionGeneration;
    const cloneMessage = message => ({
        ...message,
        ...(message.source ? { source: { ...message.source } } : {}),
        time: { ...message.time },
    });

    function mapWithContext(message, context) {
        identity(message);
        // A late event keeps its captured identity. Never re-label it with the
        // current room/generation, and do not let its payload affect current state.
        if (!sameSession(message, context)) return null;
        requireValue(own(message, "text") && typeof message.text === "string", "text");
        requireValue(own(message, "receivedMonotonicMs"), "receivedMonotonicMs");
        const received = nonnegative(message.receivedMonotonicMs, "receivedMonotonicMs");
        const sourceId = "douyu-room:" + message.roomId;
        if (own(message, "sourceId")) requireValue(message.sourceId === sourceId, "sourceId");
        if (own(message, "source")) {
            requireValue(object(message.source) && message.source.platform === "douyu" &&
                message.source.sourceId === sourceId, "source");
        }
        for (const field of ["senderId", "messageId"]) {
            if (own(message, field)) requireValue(message[field] === null ||
                typeof message[field] === "string" || finite(message[field]), field);
        }
        if (own(message, "senderName")) requireValue(typeof message.senderName === "string", "senderName");
        if (own(message, "serverTimestampMs") && message.serverTimestampMs !== null) {
            nonnegative(message.serverTimestampMs, "serverTimestampMs");
        }

        let basis = "receive-estimate";
        let target = null;
        if (context.serverTimestampTrusted && own(message, "serverTimestampMs") &&
            finite(message.serverTimestampMs) && context.programAnchor) {
            const a = context.programAnchor;
            basis = "program-date-time";
            target = a.videoTimelineMs + (message.serverTimestampMs - a.programDateTimeMs) + context.danmakuOffsetMs;
        } else if (context.sessionAnchor) {
            const a = context.sessionAnchor;
            target = a.videoTimelineMs + (received - a.monotonicMs) + context.danmakuOffsetMs;
        }
        if (target !== null && !finite(target)) throw new RangeError("弹幕目标时间超出有限数值范围。");

        const result = {
            roomId: message.roomId,
            text: message.text,
            sourceId,
            time: {
                basis,
                receivedMonotonicMs: received,
                targetVideoTimeMs: target,
                offsetMs: context.danmakuOffsetMs,
                // Neither receiving a packet nor trusting its timestamp proves
                // delivery latency or clock accuracy. Unknown is not zero.
                uncertaintyMs: null,
            },
            sessionGeneration: message.sessionGeneration,
            latePolicy: target === null ? "native-passthrough" : context.latePolicy,
        };
        for (const field of ["senderId", "messageId", "senderName", "serverTimestampMs"]) {
            if (own(message, field)) result[field] = message[field];
        }
        if (own(message, "source")) result.source = { platform: "douyu", sourceId };
        return result;
    }

    function mapMessage(message, context) {
        return mapWithContext(message, readContext(context));
    }

    function create(options) {
        let context = readContext(options);
        const now = own(options, "now") ? options.now : () => performance.now();
        requireValue(typeof now === "function", "now");
        const positiveOption = (name, fallback, integer = false) => {
            const value = own(options, name) ? options[name] : fallback;
            requireValue(finite(value) && value > 0 && (!integer || Number.isSafeInteger(value)), name);
            return value;
        };
        const dedupWindowMs = positiveOption("dedupWindowMs", 3000);
        const maxCacheSize = positiveOption("maxCacheSize", 800, true);
        const maxQueueSize = positiveOption("maxQueueSize", 800, true);
        const queueExpiryMs = positiveOption("queueExpiryMs", 5000);
        const maxLatenessMs = own(options, "maxLatenessMs") ? nonnegative(options.maxLatenessMs, "maxLatenessMs") : 1000;
        // Bounded mapping cache doubles as duplicate suppression. Only receipt
        // clock values control eviction; epoch timestamps never enter this clock.
        const cache = new Map();
        let queue = [];
        let destroyed = false;
        let lastNow = null;
        let order = 0;
        const readNow = () => {
            const value = nonnegative(now(), "now()");
            if (lastNow !== null && value < lastNow) throw new RangeError("弹幕接收时钟必须单调递增。");
            lastNow = value;
            return value;
        };
        const prune = current => {
            for (const [key, entry] of cache) {
                if (current - entry.cachedAt >= dedupWindowMs) cache.delete(key);
            }
            queue = queue.filter(entry => current - entry.queuedAt < queueExpiryMs);
        };
        const dedupKey = message => {
            const prefix = [message.roomId, message.sessionGeneration];
            // Numeric 0 is a real ID, and numeric/string IDs stay distinct.
            if (message.messageId !== undefined && message.messageId !== null && message.messageId !== "") {
                return JSON.stringify(["id", ...prefix, message.messageId]);
            }
            const trustedTime = context.serverTimestampTrusted && finite(message.serverTimestampMs);
            return JSON.stringify(["fallback", ...prefix, message.senderId === undefined ? null : message.senderId,
                trustedTime ? "server" : "receive", trustedTime ? message.serverTimestampMs : message.time.receivedMonotonicMs,
                message.text]);
        };
        const remember = (key, message, current) => {
            cache.delete(key);
            cache.set(key, { cachedAt: current, message: cloneMessage(message) });
            while (cache.size > maxCacheSize) cache.delete(cache.keys().next().value);
        };
        const clear = () => {
            cache.clear();
            queue = [];
            order = 0;
        };

        return {
            // Native policy: return one normalized message immediately, never queue.
            // Explicit queue policies: return null here; drain is their only output.
            // null also means stale/duplicate/destroyed. A missing anchor always
            // returns native-passthrough instead of holding or inventing a timestamp.
            ingest(message) {
                if (destroyed) return null;
                const mapped = mapWithContext(message, context);
                if (!mapped) return null;
                const current = readNow();
                prune(current);
                const key = dedupKey(mapped);
                // Pending ownership outlives the short/size-limited cache.
                if (cache.has(key) || queue.some(entry => entry.key === key)) return null;
                remember(key, mapped, current);
                if (mapped.latePolicy === "native-passthrough") return mapped;
                queue.push({ key, message: mapped, queuedAt: current, order: order++ });
                if (queue.length > maxQueueSize) queue.shift();
                return null;
            },
            // Called by an existing scheduler, with its observed logical video
            // time. No timers or rendering are started by the adapter itself.
            drain(videoTimelineMs) {
                if (destroyed) return [];
                nonnegative(videoTimelineMs, "videoTimelineMs");
                const current = readNow();
                prune(current);
                const ready = [];
                const pending = [];
                for (const entry of queue) {
                    const message = entry.message;
                    const target = message.time.targetVideoTimeMs;
                    if (!sameSession(message, context)) continue;
                    if (target > videoTimelineMs) {
                        pending.push(entry);
                    } else {
                        // Renew duplicate suppression when scheduling finishes,
                        // including deliberately dropped late messages.
                        remember(entry.key, message, current);
                        if (message.latePolicy !== "drop-too-late" || videoTimelineMs - target <= maxLatenessMs) ready.push(entry);
                    }
                }
                queue = pending;
                ready.sort((a, b) => a.message.time.targetVideoTimeMs - b.message.time.targetVideoTimeMs || a.order - b.order);
                return ready.map(entry => cloneMessage(entry.message));
            },
            // Owner-only lifecycle transition. This is not inferred from incoming
            // messages: a stale packet must never switch the active room back.
            // Supply new anchors explicitly; omitted anchors become null, offset
            // becomes 0 and trust becomes false. Validation precedes all mutation.
            resetSession(next) {
                if (destroyed) return false;
                const nextContext = readContext(next);
                clear();
                context = nextContext;
                return true;
            },
            getState() {
                if (!destroyed) prune(readNow());
                return {
                    ...context,
                    sessionAnchor: context.sessionAnchor ? { ...context.sessionAnchor } : null,
                    programAnchor: context.programAnchor ? { ...context.programAnchor } : null,
                    queueSize: queue.length,
                    mappingCacheSize: cache.size,
                    destroyed,
                };
            },
            destroy() {
                if (destroyed) return;
                destroyed = true;
                clear();
                context.sessionAnchor = null;
                context.programAnchor = null;
                context.serverTimestampTrusted = false;
                context.danmakuOffsetMs = 0;
            },
        };
    }
    return { mapMessage, create };
})();
