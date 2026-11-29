/*
   DouyuEx WebSocket UnLogin
    By: 小淳
*/
class Ex_WebSocket_UnLogin {
    constructor(rid, msgHandler, stateHandler = null) {
        this.timer = 0;
        this.retryTimer = 0;
        this.connectTimer = 0;
        this.rid = rid;
        this.msgHandler = msgHandler;
        this.stateHandler = stateHandler;
        this.reconnectCount = 0;
        this.maxReconnect = 10;
        this.closed = false;
        this.ws = null;
        this.connect();
    }

    notify(state) {
        if (typeof this.stateHandler === "function") this.stateHandler(state);
    }

    connect() {
        if (this.closed || !("WebSocket" in window)) {
            this.notify(this.closed ? "closed" : "unavailable");
            return;
        }
        clearTimeout(this.retryTimer);
        this.notify("connecting");
        const socket = new WebSocket("wss://danmuproxy.douyu.com:850" + String(getRandom(2, 6)));
        const decoder = new Ex_WebSocket_PacketDecoder();
        let queue = Promise.resolve();
        this.ws = socket;
        socket.binaryType = "arraybuffer";
        this.connectTimer = setTimeout(() => {
            if (this.ws === socket && !this.closed) socket.close();
        }, 15000);
        socket.onopen = () => {
            if (this.ws !== socket || this.closed) return;
            clearTimeout(this.connectTimer);
            this.reconnectCount = 0;
            socket.send(WebSocket_Packet("type@=loginreq/roomid@=" + this.rid + "/"));
            socket.send(WebSocket_Packet("type@=joingroup/rid@=" + this.rid + "/gid@=-9999/"));
            this.notify("connected");
            this.timer = setInterval(() => {
                if (this.ws === socket && socket.readyState === WebSocket.OPEN) socket.send(WebSocket_Packet("type@=mrkl/"));
            }, 40000);
        };
        socket.onerror = () => {
            if (this.ws === socket && !this.closed) socket.close();
        };
        socket.onmessage = event => {
            queue = queue.then(async () => {
                if (this.closed || this.ws !== socket) return;
                const bytes = event.data instanceof ArrayBuffer ? event.data : await event.data.arrayBuffer();
                if (this.closed || this.ws !== socket) return;
                const messages = decoder.push(bytes);
                messages.forEach(message => {
                    try {
                        this.msgHandler(message);
                    } catch (error) {
                        console.warn("[DouyuEx] 弹幕处理失败", error);
                    }
                });
            }).catch(() => {
                if (!this.closed && this.ws === socket) socket.close();
            });
        };
        socket.onclose = () => {
            if (this.ws !== socket) return;
            clearTimeout(this.connectTimer);
            clearInterval(this.timer);
            this.timer = 0;
            this.ws = null;
            if (!this.closed) {
                this.notify("disconnected");
                this.reconnect();
            }
        };
    }

    reconnect() {
        if (this.closed) return;
        if (this.reconnectCount >= this.maxReconnect) {
            this.notify("exhausted");
            return;
        }
        this.reconnectCount++;
        const delay = Math.min(3000 * Math.pow(1.5, this.reconnectCount - 1), 60000);
        this.retryTimer = setTimeout(() => this.connect(), delay);
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        clearInterval(this.timer);
        clearTimeout(this.retryTimer);
        clearTimeout(this.connectTimer);
        this.timer = 0;
        const socket = this.ws;
        this.ws = null;
        if (socket) {
            socket.onclose = null;
            socket.onerror = null;
            socket.onmessage = null;
            socket.onopen = null;
            if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close();
        }
        this.notify("closed");
    }
}
