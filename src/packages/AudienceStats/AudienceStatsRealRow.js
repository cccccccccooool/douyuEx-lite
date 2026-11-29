// 复用 f380c1b^ 的 RealAudience 框位、四个 SVG 和原生 title 提示。
// 生命周期由 AudienceStats 已有的一秒轮询管理，不再建立观察器或计时器。
class ExAudienceStatsRealRow {
    constructor() {
        this.root = null;
        this.destroyed = false;
        this.detail = "";
        this.timingRoomId = null;
        this.timingLoadedAt = 0;
        this.timing = { showTimeMs: null, todayWatchSec: null, error: "", offLine: false };
    }

    ensureDom() {
        if (this.destroyed) return;
        const host = getValidDom([".layout-Player-announce", ".layout-Player-rankAll", ".layout-Player-title"]);
        if (!host) {
            if (this.root) this.root.remove();
            return;
        }
        if (!this.root) {
            const row = document.createElement("div");
            row.className = "real-audience";
            row.setAttribute("data-audience-stats-real-row", "");
            row.setAttribute("aria-label", AUDIENCE_STATS_SOURCE_LABEL + "今日数据");
            row.innerHTML = `<div class="real-audience__values">
                <div id="real-audience__t" class="real-audience__metric" title="付费人数（第三方今日快照）"><svg style="width:16px;height:16px" t="1566119680547" class="icon" viewBox="0 0 1024 1024" version="1.1" xmlns="http://www.w3.org/2000/svg" p-id="3494" width="128" height="128" aria-hidden="true"><path d="M712.820909 595.224609C807.907642 536.686746 870.40537 437.74751 870.40537 325.549212 870.400378 145.753547 709.943392 0 511.997503 0 314.055363 0 153.599626 145.753547 153.599626 325.549212 153.599626 437.74751 216.092361 536.686746 311.179092 595.219615 149.961841 657.72608 31.268214 793.205446 5.334335 955.968198 1.926253 962.195123 0 969.212275 0 976.638899 0 1002.324352 22.919038 1023.151098 51.198627 1023.151098 79.476967 1023.151098 102.396005 1002.324352 102.396005 976.638899L102.396005 1023.151098C102.396005 817.669984 285.787009 651.099674 511.997503 651.099674 738.212992 651.099674 921.602746 817.669984 921.602746 1023.151098L921.602746 976.638899C921.602746 1002.324352 944.523034 1023.151098 972.801376 1023.151098 1001.07472 1023.151098 1024 1002.324352 1024 976.638899 1024 969.212275 1022.073747 962.195123 1018.659424 955.968198 992.731789 793.205446 874.038157 657.72608 712.820909 595.224609ZM511.997503 558.080262C370.618285 558.080262 256.000624 453.967732 256.000624 325.545467 256.000624 197.121954 370.618285 93.009424 511.997503 93.009424 653.386707 93.009424 767.993133 197.121954 767.993133 325.545467 767.993133 453.972726 653.386707 558.080262 511.997503 558.080262L511.997503 558.080262Z" p-id="3495"></path></svg><span id="real-audience__total" data-provider-field="paidUv" style="color:#ed5a65">—</span></div>
                <div class="real-audience__metric" title="弹幕人数（第三方今日快照）"><svg t="1587796804183" class="icon" viewBox="0 0 1024 1024" version="1.1" xmlns="http://www.w3.org/2000/svg" p-id="20780" width="16" height="16" aria-hidden="true"><path d="M811.8272 62.6176H212.1728c-79.9232 0-149.8624 69.9392-149.8624 149.9136v599.6032a150.3232 150.3232 0 0 0 149.8624 149.9136h599.6544a150.3232 150.3232 0 0 0 149.8624-149.9136V212.5312c0-79.9744-69.9392-149.9136-149.8624-149.9136zM263.5264 367.104c30.0032 0 49.9712 19.968 49.9712 49.9712s-19.968 49.92-49.9712 49.92-49.9712-19.968-49.9712-49.92 20.0192-49.9712 49.9712-49.9712z m449.6896 294.8096H263.5264c-24.9856 0-49.9712-24.9856-49.9712-49.9712s24.9856-49.9712 49.9712-49.9712h449.6896c24.9856 0 49.9712 24.9856 49.9712 49.9712s-24.9856 49.9712-49.9712 49.9712z m99.9424-199.68H463.4112c-24.9856 0-49.9712-24.9856-49.9712-49.9712s24.9856-49.9712 49.9712-49.9712h349.7472c24.9856 0 49.9712 24.9856 49.9712 49.9712s-24.9856 49.7664-49.9712 49.7664z" p-id="20781" fill="#1296db"></path></svg><span id="real-audience__barrage" data-provider-field="chatUv">—</span></div>
                <div id="real-audience__noble-wrap" class="real-audience__metric" title="贵宾数（第三方今日峰值）"><svg t="1779268394045" class="icon" viewBox="0 0 1170 1024" version="1.1" xmlns="http://www.w3.org/2000/svg" p-id="5245" width="16" height="16" aria-hidden="true"><path d="M270.579175 30.138897S391.031549-36.125391 427.208548 36.176998c36.125391 18.062695 114.46588 463.798407 132.528575 548.176999 18.062695 90.365084 60.226187 120.452374 84.326983 84.326983s114.46588-126.490475 174.692068-265.057152-18.062695-156.629372-42.163492-150.591271c-24.100796 6.038101-150.591271 12.024594-108.427779-42.163491 48.201593-54.188086 156.629372-150.591271 186.716661-162.615866 54.188086-36.125391 138.566677-84.326983 210.817458-6.038101 42.163492 30.138897 144.55317 150.591271 48.201593 319.245238-96.403185 174.692067-475.874609 614.389678-475.87461 614.389678s-138.566677 90.365084-192.754762 0c-54.188086-84.326983-240.956355-554.163492-246.994456-614.389678 0-60.226187-18.062695-72.302389-48.201593-60.226187-30.138897 18.062695-90.365084 102.389678-96.403185 78.288882-5.986493-24.100796-60.174579-60.277795-24.049189-114.465881 30.138897-48.201593 216.855559-216.855559 240.956355-234.918254z" fill="#CCB88F" p-id="5246"></path></svg><span id="real-audience__noble" data-provider-field="vipPeak">—</span></div>
                <div id="real-audience__money" class="real-audience__metric" title="今日累计礼物价值（付费礼物，元）"><svg t="1579155265981" class="icon" viewBox="0 0 1024 1024" version="1.1" xmlns="http://www.w3.org/2000/svg" p-id="6949" width="16" height="16" aria-hidden="true"><path d="M136.96 67.413h181.76L512 452.693l193.28-385.28h181.76l-245.76 445.44h163.84v84.48h-211.2l-1.28 1.28v106.24h212.48v84.48H592.64v192H431.36v-192h-211.2v-84.48h211.2v-106.24l-1.28-1.28H220.16v-84.48h162.56z" fill="#F54330" p-id="6950"></path></svg><span id="real-audience__money_yc" data-provider-field="paidGiftValueYuan">—</span></div>
                </div><span id="real-audience__watched"></span><span id="real-audience__watchtime"></span><span id="real-audience__time"></span>`;
            this.root = row;
        }
        // SPA 可能复制整个宿主；只移除本模块标记的副本，不碰原生子节点或样式。
        host.querySelectorAll("[data-audience-stats-real-row]").forEach(node => {
            if (node !== this.root) node.remove();
        });
        if (host.firstChild !== this.root) host.insertBefore(this.root, host.childNodes[0] || null);
    }

    // 复用 f380c1b^ RealAudience 的两个数据源：开播时间与今日观看时长。
    async loadTiming(roomId) {
        if (this.destroyed || !roomId || typeof fetch !== "function") return;
        const now = Date.now();
        if (this.timingRoomId === roomId && now - this.timingLoadedAt < 60000) return;
        this.timingRoomId = roomId;
        this.timingLoadedAt = now;
        try {
            const room = await fetch("https://www.douyu.com/swf_api/h5room/" + roomId, { method: "GET", credentials: "include" })
                .then(res => res.json());
            const data = room && room.data;
            if (!data) throw new Error("房间信息不可用");
            this.timing.offLine = String(data.show_status) === "2";
            const showTime = Number(data.show_time);
            this.timing.showTimeMs = Number.isFinite(showTime) && showTime > 0 ? showTime * 1000 : null;
            this.timing.error = "";
        } catch (error) {
            this.timing.showTimeMs = null;
            this.timing.error = "房间信息获取失败";
        }
        try {
            const watch = await fetch("https://www.douyu.com/japi/interactnc/web/fsjk/getCardTaskInfo?rid=" + roomId, { method: "GET", credentials: "include" })
                .then(res => res.json());
            const seconds = watch && watch.data ? Number(watch.data.todayWatch) : NaN;
            this.timing.todayWatchSec = Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
        } catch (error) {
            this.timing.todayWatchSec = null;
        }
        this.timingLoadedAt = Date.now();
    }

    renderTiming() {
        if (!this.root) return;
        const watched = this.root.querySelector("#real-audience__watched");
        const watchtime = this.root.querySelector("#real-audience__watchtime");
        if (!watched || !watchtime) return;
        const showTimeMs = this.timing.showTimeMs;
        if (this.timing.offLine) {
            watched.textContent = "已播:未开播";
            watched.title = "本房间当前未开播";
        } else if (showTimeMs === null) {
            watched.textContent = "已播:—";
            watched.title = this.timing.error || "房间信息获取中";
        } else {
            const seconds = Math.max(0, Math.floor((Date.now() - showTimeMs) / 1000));
            watched.textContent = "已播:" + formatSeconds(seconds);
            watched.title = "开播时间:" + new Date(showTimeMs).toLocaleString("zh-CN", { hour12: false });
        }
        watchtime.textContent = this.timing.todayWatchSec === null ? "已观看:—" : "已观看:" + formatSeconds(this.timing.todayWatchSec);
        watchtime.title = "本账号今日在本房间的观看时长（斗鱼接口）";
    }

    render(provider, roomId) {
        if (this.destroyed) return;
        const snapshot = provider.enabled ? provider.snapshot : null;
        const stale = !!snapshot && (provider.stale || snapshot.stale || !!provider.error);
        const reason = !provider.enabled ? "未启用" : provider.error ? "获取失败" : provider.pending ? "获取中" : "暂无快照";
        const label = typeof AUDIENCE_STATS_SOURCE_LABEL === "string" ? AUDIENCE_STATS_SOURCE_LABEL : "第三方数据";
        const status = !snapshot ? label + " — · " + reason : label + " · " + snapshot.window.date
            + (stale ? "（缓存/过期" + (provider.error ? "；获取失败" : "") + "）" : provider.pending ? "（缓存/更新中）" : "（快照）");
        const details = [status, label + "第三方今日聚合快照，不代表实时在线人数；贵宾数为今日峰值，礼物价值为付费礼物流水（元）；覆盖可能不完整。"];
        if (snapshot) details.push("本页获取于 " + new Date(snapshot.fetchedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }));
        if (provider.enabled && provider.error) details.push(provider.error);
        this.detail = details.join("\n");
        this.ensureDom();
        if (!this.root) return;
        this.root.title = this.detail;
        this.root.querySelector("#real-audience__time").textContent = !snapshot ? label + " — · " + reason
            : stale ? snapshot.window.date + "（缓存/过期）" : provider.pending ? snapshot.window.date + "（更新中）" : label + " " + snapshot.window.date;
        this.root.querySelector("#real-audience__time").title = this.root.title;
        this.root.querySelectorAll("[data-provider-field]").forEach(node => {
            const value = snapshot && snapshot[node.dataset.providerField];
            node.textContent = value == null ? "—" : node.dataset.providerField === "paidGiftValueYuan" ? "¥" + value.toFixed(2) : String(value);
            node.setAttribute("aria-label", node.parentElement.title + "：" + node.textContent);
        });
        this.renderTiming();
        void this.loadTiming(roomId || this.timingRoomId);
    }

    destroy() {
        this.destroyed = true;
        if (this.root) this.root.remove();
        this.root = null;
    }
}
