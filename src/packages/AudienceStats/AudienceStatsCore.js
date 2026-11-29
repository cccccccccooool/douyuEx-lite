// 房间统计的数据契约与聚合逻辑，不依赖 DOM 或网络。
function audienceStatsRoomId(value) {
    const text = value == null ? "" : String(value).trim();
    return /^[1-9][0-9]{0,14}$/.test(text) ? text : "";
}

function audienceStatsNumber(value, integer = false) {
    if ((typeof value !== "number" && typeof value !== "string") || String(value).trim() === "") return null;
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || number > Number.MAX_SAFE_INTEGER) return null;
    return integer && !Number.isSafeInteger(number) ? null : number;
}

function audienceStatsDate(now = Date.now()) {
    return new Date(now + 8 * 3600000).toISOString().slice(0, 10);
}

function audienceStatsParseMessage(raw) {
    if (typeof raw !== "string") return null;
    const start = raw.indexOf("type@=");
    if (start < 0) return null;
    const message = Object.create(null);
    raw.slice(start).split("/").forEach(part => {
        const split = part.indexOf("@=");
        if (split > 0) {
            message[part.slice(0, split)] = part.slice(split + 2).replace(/@S/g, "/").replace(/@A/g, "@");
        }
    });
    return message;
}

function audienceStatsSettings(value) {
    const data = value && typeof value === "object" && value.schemaVersion === 1 ? value : {};
    return {
        schemaVersion: 1,
        providerEnabled: data.providerEnabled !== false,
        historyEnabled: data.historyEnabled === true
    };
}

function audienceStatsNormalizeProvider(response, roomId, now = Date.now()) {
    const room = audienceStatsRoomId(roomId);
    const data = response && response.code === 0 && response.data;
    if (!room || !data || String(data.streamer && data.streamer.roomId) !== room || !Array.isArray(data.daily)) {
        throw new Error("数据源未返回当前房间的有效快照");
    }
    const date = audienceStatsDate(now);
    const day = data.daily.find(item => item && item.revenueDate === date);
    if (!day) throw new Error("数据源暂无北京时间今日记录");
    const snapshot = {
        schemaVersion: 1,
        roomId: room,
        source: "xiongzhang",
        window: { kind: "provider-day", date, timeZone: "Asia/Shanghai", complete: false },
        fetchedAt: now,
        chatCount: audienceStatsNumber(day.danmakuCount, true),
        chatUv: audienceStatsNumber(day.danmakuUserCount, true),
        paidUv: audienceStatsNumber(day.payingUserCount, true),
        paidGiftValueYuan: audienceStatsNumber(day.revenue),
        vipPeak: audienceStatsNumber(day.vipPeak, true),
        activeUv: null,
        concurrentViewers: null
    };
    if ([snapshot.chatCount, snapshot.chatUv, snapshot.paidUv, snapshot.paidGiftValueYuan, snapshot.vipPeak].every(value => value === null)) {
        throw new Error("今日记录缺少可展示的统计字段");
    }
    return snapshot;
}

class ExAudienceStatsModel {
    constructor(roomId, now = Date.now(), userLimit = 200000) {
        this.roomId = audienceStatsRoomId(roomId);
        this.startedAt = now;
        this.observationStartedAt = null;
        this.lastMessageAt = null;
        this.connectionState = "connecting";
        this.connectionOpened = false;
        this.interruptions = 0;
        this.chatCount = 0;
        this.giftMessageCount = 0;
        this.chatUsers = new Set();
        this.giftUsers = new Set();
        this.userLimit = userLimit;
        this.usersTruncated = false;
        this.messageIds = new Map();
        this.recent = [];
        this.sequence = 0;
        this.instanceId = Math.random().toString(36).slice(2);
        this.nobleCount = null;
        this.nobleUpdatedAt = null;
    }

    setConnectionState(state, now = Date.now()) {
        if (state === "connected") {
            this.connectionOpened = true;
            if (this.observationStartedAt === null) this.observationStartedAt = now;
        } else if (["disconnected", "closed", "exhausted"].includes(state) && this.connectionState === "connected") {
            this.interruptions++;
        }
        this.connectionState = state;
        if (state !== "connected") {
            this.nobleCount = null;
            this.nobleUpdatedAt = null;
        }
    }

    addUser(collection, uid) {
        if (!uid || collection.has(uid)) return;
        if (collection.size >= this.userLimit) {
            this.usersTruncated = true;
            return;
        }
        collection.add(uid);
    }

    handle(raw, now = Date.now()) {
        const message = audienceStatsParseMessage(raw);
        if (!message || audienceStatsRoomId(message.rid) !== this.roomId) return null;
        this.lastMessageAt = now;
        if (message.type === "oni") {
            const count = audienceStatsNumber(message.vn, true);
            if (count !== null) {
                this.nobleCount = count;
                this.nobleUpdatedAt = now;
            }
            return null;
        }
        if (message.type === "dgb" || message.type === "gdp") {
            // 这是广播条数，不推断连击数量、付费属性或收入。
            this.giftMessageCount++;
            this.addUser(this.giftUsers, audienceStatsRoomId(message.uid));
            return null;
        }
        if (message.type !== "chatmsg") return null;
        const uid = audienceStatsRoomId(message.uid);
        const messageId = typeof message.cid === "string" ? message.cid.slice(0, 128) : "";
        if (messageId) {
            if (this.messageIds.has(messageId)) return null;
            this.messageIds.set(messageId, true);
            if (this.messageIds.size > 10000) this.messageIds.delete(this.messageIds.keys().next().value);
        }
        this.chatCount++;
        this.addUser(this.chatUsers, uid);
        if (!uid || typeof message.txt !== "string") return null;
        const record = {
            schemaVersion: 1,
            id: this.roomId + ":" + (messageId || this.instanceId + ":" + now + ":" + (++this.sequence)),
            roomId: this.roomId,
            uid,
            nickname: String(message.nn || "").slice(0, 100),
            text: message.txt.slice(0, 2000),
            messageId,
            receivedAt: now
        };
        this.recent.push(record);
        if (this.recent.length > 500) this.recent.shift();
        return record;
    }

    findUid(nickname) {
        const users = new Set(this.recent.filter(item => item.nickname === nickname).map(item => item.uid));
        return users.size === 1 ? users.values().next().value : "";
    }

    snapshot(now = Date.now()) {
        return {
            schemaVersion: 1,
            roomId: this.roomId,
            source: "douyu-ws",
            window: { kind: "observation", timeZone: "Asia/Shanghai", complete: false },
            observationStartedAt: this.observationStartedAt,
            observedAt: this.lastMessageAt,
            connectionState: this.connectionState,
            interruptions: this.interruptions,
            status: this.connectionState === "connected" ? "partial" : "unavailable",
            chatCount: this.chatCount,
            chatUv: this.chatUsers.size,
            giftMessageCount: this.giftMessageCount,
            giftUv: this.giftUsers.size,
            usersTruncated: this.usersTruncated,
            currentNobles: this.connectionState === "connected" && this.nobleUpdatedAt !== null && now - this.nobleUpdatedAt <= 90000 ? this.nobleCount : null,
            paidUv: null,
            paidGiftValueYuan: null,
            activeUv: null,
            concurrentViewers: null
        };
    }
}
