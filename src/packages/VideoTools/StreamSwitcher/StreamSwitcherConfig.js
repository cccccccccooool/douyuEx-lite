// Only preferences and room-relative rectangles are persisted; media URLs stay in memory.
// schemaVersion: 1 remains readable as-is; preserveRegion is legacy data only and is never applied to V3 output.
function StreamSwitcherConfig_defaults() {
    return {
        schemaVersion: 1,
        audio: { original: { muted: false, volume: 0.8 }, external: { muted: true, volume: 0.8 } },
        rooms: {}
    };
}

function StreamSwitcherConfig_validate(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.schemaVersion !== 1) return null;
    const result = StreamSwitcherConfig_defaults();
    for (const name of ["original", "external"]) {
        const source = raw.audio && raw.audio[name];
        if (!source || typeof source.muted !== "boolean" || typeof source.volume !== "number" || !Number.isFinite(source.volume) || source.volume < 0 || source.volume > 1) return null;
        result.audio[name] = { muted: source.muted, volume: source.volume };
    }
    if (!raw.rooms || typeof raw.rooms !== "object" || Array.isArray(raw.rooms)) return null;
    for (const roomId of Object.keys(raw.rooms)) {
        if (!/^\d{1,20}$/.test(roomId)) continue;
        const region = raw.rooms[roomId] && raw.rooms[roomId].preserveRegion;
        if (!region || typeof region.enabled !== "boolean") continue;
        const rect = StreamSwitcherRegion_normalize(region.rect);
        if (region.enabled && !rect) continue;
        result.rooms[roomId] = { preserveRegion: { enabled: region.enabled, rect } };
    }
    return result;
}

function StreamSwitcherConfig_load(storage) {
    const defaults = StreamSwitcherConfig_defaults();
    try {
        const text = storage.getItem("ExSave_StreamSwitcher");
        if (!text) return { config: defaults, writable: true, warning: "" };
        const raw = JSON.parse(text);
        if (raw && raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
            return { config: defaults, writable: false, warning: "自定义流配置版本较新或无法识别，本次使用默认设置且不覆盖原配置。" };
        }
        const config = StreamSwitcherConfig_validate(raw);
        if (!config) throw new Error("invalid config");
        return { config, writable: true, warning: "" };
    } catch (error) {
        return { config: defaults, writable: true, warning: "自定义流配置损坏或存储不可用，本次使用默认设置。" };
    }
}

function StreamSwitcherConfig_save(storage, settings) {
    if (!settings.writable) return false;
    // Revalidate and select known fields so a URL can never accidentally enter this record.
    const config = StreamSwitcherConfig_validate(settings.config);
    if (!config) return false;
    try {
        storage.setItem("ExSave_StreamSwitcher", JSON.stringify(config));
        return true;
    } catch (error) {
        return false;
    }
}

function StreamSwitcherConfig_roomRegion(config, roomId) {
    const room = config && config.rooms && typeof roomId === "string" ? config.rooms[roomId] : null;
    const region = room && room.preserveRegion;
    if (!region || typeof region.enabled !== "boolean") return { enabled: false, rect: null };
    return { enabled: region.enabled, rect: StreamSwitcherRegion_normalize(region.rect) };
}
