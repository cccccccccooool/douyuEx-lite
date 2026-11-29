// 默认启用，尊重用户手动关闭；第三方聚合快照可能过期/不全，不携带斗鱼 Cookie。
function audienceStatsRequestSnapshot(roomId) {
    let request;
    let settled = false;
    let rejectRequest;
    const promise = new Promise((resolve, reject) => {
        rejectRequest = reject;
        const fail = message => {
            if (settled) return;
            settled = true;
            reject(new Error(message));
        };
        if (typeof GM_xmlhttpRequest !== "function") {
            fail("当前脚本管理器没有跨域请求权限");
            return;
        }
        try {
            request = GM_xmlhttpRequest({
                method: "GET",
                url: "https://13.xiebin.best/api/revenue/live/snapshot?key=" + encodeURIComponent("profile:" + roomId),
                anonymous: true,
                timeout: 10000,
                responseType: "json",
                headers: { Accept: "application/json" },
                onload: response => {
                    if (settled) return;
                    if (response.status !== 200) {
                        fail(response.status === 503 ? "暂无快照：房间可能未收录，或并非真实房间号" : "数据源响应 HTTP " + response.status);
                        return;
                    }
                    try {
                        const data = typeof response.response === "string" ? JSON.parse(response.response) : response.response;
                        settled = true;
                        resolve(data);
                    } catch (error) {
                        fail("数据源返回了无效 JSON");
                    }
                },
                onerror: () => fail("数据源连接失败"),
                ontimeout: () => fail("数据源请求超时"),
                onabort: () => fail("请求已取消")
            });
        } catch (error) {
            fail("无法请求数据源，请检查脚本跨域授权");
        }
    });
    return {
        promise,
        abort() {
            if (settled) return;
            settled = true;
            if (request && typeof request.abort === "function") request.abort();
            rejectRequest(new Error("请求已取消"));
        }
    };
}

class ExAudienceStatsProvider {
    constructor(request = audienceStatsRequestSnapshot, clock = () => Date.now()) {
        this.request = request;
        this.clock = clock;
        this.enabled = false;
        this.roomId = "";
        this.snapshot = null;
        this.error = "";
        this.pending = false;
        this.nextFetchAt = 0;
        this.failures = 0;
        this.generation = 0;
        this.activeRequest = null;
    }

    configure(enabled, roomId) {
        const room = audienceStatsRoomId(roomId);
        enabled = enabled === true && !!room;
        if (this.enabled === enabled && this.roomId === room) return;
        this.generation++;
        if (this.activeRequest) this.activeRequest.abort();
        this.activeRequest = null;
        this.enabled = enabled;
        this.roomId = room;
        this.snapshot = null;
        this.error = "";
        this.pending = false;
        this.nextFetchAt = 0;
        this.failures = 0;
    }

    async tick() {
        if (!this.enabled || this.pending || this.clock() < this.nextFetchAt) return;
        const generation = this.generation;
        const room = this.roomId;
        this.pending = true;
        try {
            this.activeRequest = this.request(room);
            const response = await this.activeRequest.promise;
            if (generation !== this.generation) return;
            this.snapshot = audienceStatsNormalizeProvider(response, room, this.clock());
            this.error = "";
            this.failures = 0;
            this.nextFetchAt = this.clock() + 300000;
        } catch (error) {
            if (generation !== this.generation) return;
            this.error = error.message || "数据源暂不可用";
            this.failures++;
            this.nextFetchAt = this.clock() + Math.min(300000 * Math.pow(2, this.failures - 1), 1800000);
        } finally {
            if (generation === this.generation) {
                this.pending = false;
                this.activeRequest = null;
            }
        }
    }

    view(now = this.clock()) {
        const snapshot = this.snapshot;
        return {
            enabled: this.enabled,
            pending: this.pending,
            error: this.error,
            nextFetchAt: this.nextFetchAt,
            snapshot,
            stale: !!snapshot && (snapshot.window.date !== audienceStatsDate(now) || now - snapshot.fetchedAt > 600000 || !!this.error)
        };
    }
}
