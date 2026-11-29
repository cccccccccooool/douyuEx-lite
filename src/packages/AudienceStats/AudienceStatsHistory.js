// 与弹幕收藏分开存储；跨刷新保存默认关闭，保留七天、最多一万条。
class ExAudienceStatsHistory {
    constructor() {
        this.database = null;
        this.opening = null;
        this.pending = [];
        this.writing = false;
        this.enabled = false;
        this.error = "";
        this.lastPruneAt = 0;
        this.generation = 0;
    }

    open() {
        if (this.database) return Promise.resolve(this.database);
        if (this.opening) return this.opening;
        this.opening = new Promise((resolve, reject) => {
            if (typeof indexedDB === "undefined") {
                reject(new Error("浏览器不支持 IndexedDB，仅保留本页缓存"));
                return;
            }
            const request = indexedDB.open("DouyuEx_AudienceHistory", 1);
            let failed = false;
            request.onupgradeneeded = () => {
                const database = request.result;
                const store = database.createObjectStore("messages", { keyPath: "id" });
                store.createIndex("receivedAt", "receivedAt");
                store.createIndex("roomTime", ["roomId", "receivedAt"]);
                store.createIndex("roomUserTime", ["roomId", "uid", "receivedAt"]);
            };
            request.onsuccess = () => {
                if (failed) {
                    request.result.close();
                    return;
                }
                this.database = request.result;
                this.database.onversionchange = () => {
                    this.database.close();
                    this.database = null;
                };
                resolve(this.database);
            };
            request.onerror = () => { failed = true; reject(new Error("无法打开本地记录数据库")); };
            request.onblocked = () => { failed = true; reject(new Error("请关闭其他旧版斗鱼页面后重试本地记录")); };
        }).finally(() => { this.opening = null; });
        return this.opening;
    }

    configure(enabled) {
        this.enabled = enabled === true;
        if (!this.enabled) this.pending = [];
    }

    enqueue(record) {
        if (!this.enabled) return;
        if (this.pending.length >= 1000) {
            this.pending.shift();
            this.error = "写入队列已满，部分记录未保存";
        }
        this.pending.push(record);
    }

    async flush() {
        if (!this.enabled || this.writing || !this.pending.length) return;
        this.writing = true;
        const generation = this.generation;
        const batch = this.pending.splice(0, 200);
        try {
            const database = await this.open();
            if (!this.enabled || generation !== this.generation) return;
            await new Promise((resolve, reject) => {
                const transaction = database.transaction("messages", "readwrite");
                const store = transaction.objectStore("messages");
                batch.forEach(record => store.put(record));
                transaction.oncomplete = resolve;
                transaction.onerror = () => reject(new Error("本地记录写入失败，可能已达存储配额"));
                transaction.onabort = () => reject(new Error("本地记录写入中断"));
            });
            await this.prune();
        } catch (error) {
            this.error = error.message || "本地记录不可用，仅保留本页缓存";
        } finally {
            this.writing = false;
        }
    }

    async prune() {
        const database = await this.open();
        const cutoff = Date.now() - 7 * 86400000;
        await new Promise((resolve, reject) => {
            const transaction = database.transaction("messages", "readwrite");
            const index = transaction.objectStore("messages").index("receivedAt");
            const expired = index.openCursor(IDBKeyRange.upperBound(cutoff, true));
            expired.onsuccess = () => {
                const cursor = expired.result;
                if (!cursor) return;
                cursor.delete();
                cursor.continue();
            };
            const overflow = index.openCursor(null, "prev");
            let skipped = false;
            overflow.onsuccess = () => {
                const cursor = overflow.result;
                if (!cursor) return;
                if (!skipped) {
                    skipped = true;
                    cursor.advance(10000);
                    return;
                }
                cursor.delete();
                cursor.continue();
            };
            transaction.oncomplete = resolve;
            transaction.onerror = () => reject(new Error("清理过期本地记录失败"));
            transaction.onabort = () => reject(new Error("清理过期本地记录中断"));
        });
    }

    async query(roomId, uid = "", limit = 100) {
        const database = await this.open();
        const room = audienceStatsRoomId(roomId);
        if (!room || (uid && !audienceStatsRoomId(uid))) return [];
        return new Promise((resolve, reject) => {
            const transaction = database.transaction("messages", "readonly");
            const store = transaction.objectStore("messages");
            const index = store.index(uid ? "roomUserTime" : "roomTime");
            const prefix = uid ? [room, uid] : [room];
            const cutoff = Date.now() - 7 * 86400000;
            const range = IDBKeyRange.bound(prefix.concat(cutoff), prefix.concat(Number.MAX_SAFE_INTEGER));
            const request = index.openCursor(range, "prev");
            const records = [];
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor || records.length >= limit) return;
                if (cursor.value.schemaVersion === 1) records.push(cursor.value);
                cursor.continue();
            };
            transaction.oncomplete = () => resolve(records);
            transaction.onerror = () => reject(new Error("查询本地记录失败"));
            transaction.onabort = () => reject(new Error("查询本地记录中断"));
        });
    }

    async clear() {
        this.generation++;
        this.pending = [];
        const database = await this.open();
        await new Promise((resolve, reject) => {
            const transaction = database.transaction("messages", "readwrite");
            transaction.objectStore("messages").clear();
            transaction.oncomplete = resolve;
            transaction.onerror = () => reject(new Error("清空本地记录失败"));
            transaction.onabort = () => reject(new Error("清空本地记录中断"));
        });
        this.error = "";
    }
}
