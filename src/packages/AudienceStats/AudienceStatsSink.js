// 云收集预留接口：当前只提供 disabled 的 nullSink，不含端点、凭据或网络实现。
/**
 * @typedef {Object} AudienceStatsSinkBatchItem
 * @property {1} schemaVersion
 * @property {"douyu-ws"|"provider"} source  当前实现值为 "xiongzhang"（历史数据契约值，仅内部标识，不展示给用户）
 * @property {{kind: "observation"|"provider-day", date: string|null, timeZone: "Asia/Shanghai", complete: false}} window
 * @property {number} observedAt Unix 毫秒，发送前必须降精度到分钟。
 * @property {{chatCount: number|null, chatUv: number|null, giftMessageCount: number|null,
 *   giftUv: number|null, paidUv: number|null, paidGiftValueYuan: number|null, vipPeak: number|null}} counts
 *
 * push(batch) 的 batch 为只读 AudienceStatsSinkBatchItem[]，每批最多 100 项；
 * 数值必须为非负有限数或 null（未知），计数为整数，金额单位元。
 * 禁止传入原始消息、UID、昵称、弹幕正文、消息 ID、房间 ID/URL、Cookie、凭据或设备标识；
 * 未来启用的实现必须在调用 push 前按白名单构造去标识化聚合值，取得用户主动选择，
 * 校验批次和时间精度，并约束重试/队列。不得直接转发 model.recent/history 记录或完整快照。
 * 当前没有 push 调用点；未来入口是 Controller.render() 取得聚合快照之后，
 * 单独构造合规批次并检查 isEnabled()。flush() 在既有五秒轮询和 destroy 调用。
 *
 * @typedef {Object} AudienceStatsSink
 * @property {function(): boolean} isEnabled
 * @property {function(): string} describe 面向调用者的实现说明。
 * @property {function(ReadonlyArray<AudienceStatsSinkBatchItem>): Promise<void>} push
 * @property {function(): Promise<void>} flush
 * @property {function(): {enabled: boolean, pending: number, error: string}} status
 */

/** @returns {AudienceStatsSink} */
function audienceStatsNullSink() {
    return Object.freeze({
        isEnabled: () => false,
        describe: () => "云收集未启用",
        async push(batch) { /* 有意不读取、不存储、不发送 batch。 */ },
        async flush() {},
        status: () => ({ enabled: false, pending: 0, error: "" })
    });
}
