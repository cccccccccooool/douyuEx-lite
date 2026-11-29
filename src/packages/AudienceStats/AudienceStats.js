let audienceStatsController = null;

function initPkg_AudienceStats() {
    if (audienceStatsController) audienceStatsController.destroy();
    const room = audienceStatsRoomId(rid);
    audienceStatsController = room ? new ExAudienceStatsController(room) : null;
}

function audienceStatsHandleMessage(raw) {
    if (!audienceStatsController) return;
    const record = audienceStatsController.model.handle(raw);
    if (record) audienceStatsController.history.enqueue(record);
}

function audienceStatsSetConnectionState(state) {
    if (audienceStatsController) audienceStatsController.model.setConnectionState(state);
}

function audienceStatsBindUserPanel(parent, nickname) {
    if (!audienceStatsController || !parent) return;
    let button = parent.querySelector(".audience-stats-user");
    if (!button) {
        button = document.createElement("div");
        button.className = "button-7e1395 audience-stats-user";
        button.textContent = "查本地记录";
        button.setAttribute("role", "button");
        button.tabIndex = 0;
        parent.appendChild(button);
    }
    const open = () => {
        if (!audienceStatsController) return;
        const uid = audienceStatsController.model.findUid(nickname);
        audienceStatsController.open(uid, uid ? "" : "本页没有可唯一确认的该昵称 UID；可手动输入 UID，不能按重名猜测身份。");
    };
    button.onclick = open;
    button.onkeydown = event => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            open();
        }
    };
}

class ExAudienceStatsController {
    constructor(roomId) {
        this.model = new ExAudienceStatsModel(roomId);
        this.provider = new ExAudienceStatsProvider();
        this.history = new ExAudienceStatsHistory();
        this.settings = this.readSettings();
        this.root = null;
        this.dialog = null;
        this.queryGeneration = 0;
        this.destroyed = false;
        this.settingsError = "";
        this.applySettings();
        this.render();
        this.timer = setInterval(() => { this.render(); void this.provider.tick(); }, 1000);
        this.flushTimer = setInterval(() => { void this.history.flush(); }, 5000);
        this.onStorage = event => {
            if (event.key !== "ExSave_AudienceStats") return;
            this.settings = this.readSettings();
            this.applySettings();
        };
        window.addEventListener("storage", this.onStorage);
        void this.provider.tick();
    }

    readSettings() {
        try {
            return audienceStatsSettings(JSON.parse(localStorage.getItem("ExSave_AudienceStats")));
        } catch (error) {
            return audienceStatsSettings(null);
        }
    }

    applySettings() {
        this.provider.configure(this.settings.providerEnabled, this.model.roomId);
        this.history.configure(this.settings.historyEnabled);
    }

    saveSettings() {
        try {
            localStorage.setItem("ExSave_AudienceStats", JSON.stringify(this.settings));
            this.settingsError = "";
        } catch (error) {
            this.settingsError = "设置无法保存，本次页面仍按当前选择运行";
        }
        this.applySettings();
        this.render();
        void this.provider.tick();
    }

    ensureDom() {
        if (!this.root || !this.root.isConnected) {
            const host = document.querySelector(".layout-Player-announce")
                || document.querySelector(".layout-Player-title")
                || document.querySelector(".Title")
                || document.querySelector(".ex-panel__wrap");
            if (!host) return;
            this.root = document.createElement("div");
            this.root.className = "audience-stats";
            this.root.innerHTML = '<span data-stat="local"></span><span data-stat="nobles"></span><button type="button">统计与记录</button>';
            this.root.querySelector("button").onclick = () => this.open();
            host.appendChild(this.root);
        }
    }

    ensureDialog() {
        if (this.dialog && this.dialog.isConnected) return;
        const dialog = document.createElement("dialog");
        dialog.className = "audience-stats-dialog";
        dialog.setAttribute("aria-label", "DouyuEx 房间统计与本地记录");
        dialog.innerHTML = `
            <form method="dialog" class="audience-stats-dialog__heading"><strong>房间统计与本地记录</strong><button type="submit" aria-label="关闭">×</button></form>
            <section><h3>本次采集 · 斗鱼实时消息</h3><p data-stat="local-detail"></p><p data-stat="coverage"></p>
            <p class="audience-stats-note">仅统计本页收到的消息，不是全部观众或真实在线人数；礼物仅计广播，不推断收入。</p></section>
            <section><label><input type="checkbox" data-option="providerEnabled"> 启用熊掌今日数据（实验性，默认关闭）</label>
            <p class="audience-stats-note">启用后向 13.xiebin.best 查询当前房间聚合快照，不发送斗鱼 Cookie。仅覆盖已收录房间；接口可能调整。</p>
            <p data-stat="provider-status"></p><p data-stat="provider-data"></p></section>
            <section><h3>本地弹幕记录</h3><label><input type="checkbox" data-option="historyEnabled"> 跨刷新保存记录（仅本浏览器，七天、最多一万条）</label>
            <p class="audience-stats-note">默认只缓存本页最近 500 条。关闭保存不会删除已有记录；无法补回未采集或外站停服前的历史。</p>
            <div class="audience-stats-actions"><label>水友 UID <input type="search" inputmode="numeric" data-stat="uid" placeholder="留空查本房间"></label><button type="button" data-action="query">查询</button><button type="button" data-action="clear">清空记录</button></div>
            <p data-stat="history-status" role="status"></p><p data-stat="storage-status" role="status"></p><ol data-stat="records"></ol></section>`;
        dialog.querySelectorAll("[data-option]").forEach(input => {
            input.onchange = () => {
                this.settings[input.dataset.option] = input.checked;
                this.saveSettings();
                if (input.dataset.option === "historyEnabled" && input.checked) {
                    void this.history.prune().catch(error => { this.history.error = error.message; });
                }
            };
        });
        dialog.querySelector('[data-action="query"]').onclick = () => { void this.queryRecords(); };
        dialog.querySelector('[data-stat="uid"]').onkeydown = event => {
            if (event.key === "Enter") { event.preventDefault(); void this.queryRecords(); }
        };
        dialog.querySelector('[data-action="clear"]').onclick = () => { void this.clearRecords(); };
        document.body.appendChild(dialog);
        this.dialog = dialog;
    }

    setText(name, value) {
        const node = this.dialog && this.dialog.querySelector('[data-stat="' + name + '"]');
        if (node) node.textContent = value;
    }

    render() {
        if (this.destroyed) return;
        this.ensureDom();
        const now = Date.now();
        const local = this.model.snapshot(now);
        const states = { connecting: "连接中", connected: "采集中", disconnected: "已断线", exhausted: "重试已停止", unavailable: "连接不可用", closed: "已停止" };
        const count = value => value === null ? "—" : String(value);
        const prefix = local.usersTruncated ? "≥" : "";
        const localText = local.observationStartedAt === null ? "本次采集：等待连接" : "本次采集：" + local.chatCount + " 条 / " + prefix + local.chatUv + " 人";
        if (this.root) {
            this.root.querySelector('[data-stat="local"]').textContent = localText + "（" + (states[local.connectionState] || "未知") + "）";
            this.root.querySelector('[data-stat="nobles"]').textContent = "当前贵宾：" + count(local.currentNobles);
        }
        if (!this.dialog) return;
        this.dialog.classList.toggle("audience-stats-dialog--dark", typeof currentMode !== "undefined" && currentMode === 1);
        this.setText("local-detail", localText + "；礼物消息 " + local.giftMessageCount + " 条 / " + prefix + local.giftUv + " 位送礼用户；当前贵宾 " + count(local.currentNobles));
        this.setText("coverage", "房间 " + local.roomId + " · " + (states[local.connectionState] || "未知") + (local.observationStartedAt === null ? "" : " · 开始于 " + new Date(local.observationStartedAt).toLocaleString()) + " · 采集中断 " + local.interruptions + " 次");
        this.dialog.querySelectorAll("[data-option]").forEach(input => { input.checked = this.settings[input.dataset.option]; });
        const provider = this.provider.view(now);
        const retry = provider.error ? "；约 " + Math.max(1, Math.ceil((provider.nextFetchAt - now) / 60000)) + " 分钟后重试" : "";
        this.setText("provider-status", !provider.enabled ? "未启用第三方数据源" : provider.pending ? "正在获取快照…" : provider.error ? provider.error + retry : "每五分钟更新；快照不保证完整覆盖");
        const snapshot = provider.snapshot;
        this.setText("provider-data", !snapshot ? "" : "熊掌 · " + snapshot.window.date + (provider.stale ? "（缓存/过期）" : "") + "：弹幕人数 " + count(snapshot.chatUv) + "，付费人数 " + count(snapshot.paidUv) + "，付费礼物流水 " + (snapshot.paidGiftValueYuan === null ? "—" : "¥" + snapshot.paidGiftValueYuan.toFixed(2)) + "，贵宾峰值 " + count(snapshot.vipPeak) + "。本页获取于 " + new Date(snapshot.fetchedAt).toLocaleTimeString());
        this.setText("storage-status", [this.settingsError, this.history.error].filter(Boolean).join("；"));
    }

    open(uid = "") {
        this.ensureDialog();
        this.render();
        this.dialog.querySelector('[data-stat="uid"]').value = uid;
        if (!this.dialog.open) this.dialog.showModal();
        void this.queryRecords();
    }

    async queryRecords() {
        const generation = ++this.queryGeneration;
        const uid = this.dialog.querySelector('[data-stat="uid"]').value.trim();
        if (uid && !audienceStatsRoomId(uid)) { this.setText("history-status", "请输入数字 UID"); return; }
        this.setText("history-status", "正在查询本地已记录内容…");
        let saved = [];
        let error = "";
        try {
            await this.history.flush();
            saved = await this.history.query(this.model.roomId, uid);
        } catch (failure) {
            error = "；持久记录不可用，仅显示本页缓存";
        }
        if (this.destroyed || generation !== this.queryGeneration) return;
        const records = new Map(saved.map(record => [record.id, record]));
        this.model.recent.filter(record => !uid || record.uid === uid).forEach(record => records.set(record.id, record));
        const results = Array.from(records.values()).sort((a, b) => b.receivedAt - a.receivedAt).slice(0, 100);
        const list = this.dialog.querySelector('[data-stat="records"]');
        list.replaceChildren();
        results.forEach(record => {
            const item = document.createElement("li");
            item.textContent = new Date(record.receivedAt).toLocaleString() + " · " + record.nickname + "（UID " + record.uid + "）：" + record.text;
            list.appendChild(item);
        });
        this.setText("history-status", "房间 " + this.model.roomId + (uid ? " · UID " + uid : "") + " · 最近 " + results.length + " 条已记录弹幕" + error + "。本地记录不代表完整历史。");
    }

    async clearRecords() {
        if (!confirm("清空本浏览器已保存的全部房间弹幕记录和本页缓存？不会删除弹幕收藏。")) return;
        this.queryGeneration++;
        this.history.configure(false);
        try {
            await this.history.clear();
            this.model.recent = [];
            this.dialog.querySelector('[data-stat="records"]').replaceChildren();
            this.setText("history-status", "本地记录已清空");
        } catch (error) {
            this.setText("history-status", error.message);
        } finally {
            this.history.configure(this.settings.historyEnabled);
        }
    }

    destroy() {
        this.destroyed = true;
        this.queryGeneration++;
        clearInterval(this.timer);
        clearInterval(this.flushTimer);
        this.provider.configure(false, this.model.roomId);
        window.removeEventListener("storage", this.onStorage);
        void this.history.flush();
        if (this.root) this.root.remove();
        if (this.dialog) this.dialog.remove();
    }
}
