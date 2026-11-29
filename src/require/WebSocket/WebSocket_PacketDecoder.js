// 依据斗鱼包头长度解码，保留跨 WebSocket 消息的半包，不按 NUL 猜测边界。
class Ex_WebSocket_PacketDecoder {
    constructor() {
        this.buffer = new Uint8Array(0);
        this.decoder = new TextDecoder("utf-8");
    }

    push(chunk) {
        const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        const combined = new Uint8Array(this.buffer.length + bytes.length);
        combined.set(this.buffer);
        combined.set(bytes, this.buffer.length);
        const messages = [];
        let offset = 0;
        while (combined.length - offset >= 12) {
            const view = new DataView(combined.buffer, offset);
            const length = view.getUint32(0, true);
            if (length < 9 || length > 2097152 || view.getUint32(4, true) !== length) {
                this.buffer = new Uint8Array(0);
                throw new Error("斗鱼弹幕数据包长度无效");
            }
            const end = offset + length + 4;
            if (end > combined.length) break;
            if (combined[end - 1] !== 0) {
                this.buffer = new Uint8Array(0);
                throw new Error("斗鱼弹幕数据包缺少结束标记");
            }
            const message = this.decoder.decode(combined.subarray(offset + 12, end - 1));
            if (message) messages.push(message);
            offset = end;
        }
        this.buffer = combined.slice(offset);
        if (this.buffer.length > 2097156) {
            this.buffer = new Uint8Array(0);
            throw new Error("斗鱼弹幕缓冲区超出限制");
        }
        return messages;
    }
}
