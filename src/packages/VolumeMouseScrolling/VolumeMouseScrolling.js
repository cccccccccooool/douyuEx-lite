let VolumeMouseScrolling_timer = null;
let VolumeMouseScrolling_disposers = [];
let VolumeMouseScrolling_lifecycleBound = false;

function VolumeMouseScrolling_destroy() {
    if (VolumeMouseScrolling_timer) clearInterval(VolumeMouseScrolling_timer);
    VolumeMouseScrolling_timer = null;
    VolumeMouseScrolling_disposers.splice(0).forEach(dispose => { try { dispose(); } catch (error) {} });
}

function initPkg_VolumeMouseScrolling() {
    VolumeMouseScrolling_destroy();
    VolumeMouseScrolling_timer = setInterval(() => {
        const volumeElement = document.querySelector(".volume-07c230");
        const video = document.getElementById("__video2");
        if (!volumeElement || !video) return;
        VolumeMouseScrolling_destroy();
        const onWheel = function (e) {
            e.preventDefault();
            e.stopPropagation();
            let currentVol = video.volume;
            if (typeof StreamSwitcher !== "undefined" && StreamSwitcher.session && StreamSwitcher.session.audio) {
                currentVol = StreamSwitcher.session.audio.getWheelVolume();
            }
            const nextVol = e.deltaY < 0 ? Math.min(currentVol + 0.05, 1) : Math.max(currentVol - 0.05, 0);
            VolumeMouseScrolling_Handler(nextVol);
        };
        const onVolumeChange = () => VolumeMouseScrolling_SyncVolumeUI(video.volume);
        volumeElement.addEventListener("wheel", onWheel, { passive: false, capture: true });
        video.addEventListener("volumechange", onVolumeChange);
        VolumeMouseScrolling_disposers.push(() => volumeElement.removeEventListener("wheel", onWheel, true));
        VolumeMouseScrolling_disposers.push(() => video.removeEventListener("volumechange", onVolumeChange));
        VolumeMouseScrolling_SyncVolumeUI(video.volume);
    }, 500);
    if (!VolumeMouseScrolling_lifecycleBound && typeof window !== "undefined") {
        VolumeMouseScrolling_lifecycleBound = true;
        window.addEventListener("pagehide", VolumeMouseScrolling_destroy);
        window.addEventListener("pageshow", event => { if (event.persisted) initPkg_VolumeMouseScrolling(); });
    }
}

function VolumeMouseScrolling_SyncVolumeUI(volume) {
    let volumeLabel = "音量";
    if (typeof StreamSwitcher !== "undefined" && StreamSwitcher.session && StreamSwitcher.session.audio) {
        const audio = StreamSwitcher.session.audio;
        const target = audio.getWheelTarget();
        const state = audio.getState()[target];
        volume = state.muted ? 0 : state.volume;
        volumeLabel = target === "external" ? "外部流音量" : "原直播音量";
    }
    try {
        const volumeElement = document.querySelector(".volume-07c230");
        const volume_front = document.querySelector(".volume-bar-93f0b0 .front-99e2aa");
        const volume_point = document.querySelector(".volume-bar-93f0b0 .point-6ef744");
        const volume_tips_text = document.querySelector(".volume-bar-93f0b0 .tips2-9bb064");
        if (volume_front) volume_front.style.height = `${volume * 100}px`;
        if (volume_point) volume_point.style.bottom = `${volume * 100 + 7}px`;
        if (volume_tips_text) volume_tips_text.textContent = `${volumeLabel}${Math.round(volume * 100)}%`;
        if (volumeElement) {
            if (volume === 0) {
                volumeElement.classList.add("custom-muted");
                volumeElement.classList.remove("custom-normal");
            } else {
                volumeElement.classList.add("custom-normal");
                volumeElement.classList.remove("custom-muted");
            }
        }
    } catch (e) { }
}

function VolumeMouseScrolling_Handler(volume) {
    if (typeof StreamSwitcher !== "undefined" && StreamSwitcher.session && StreamSwitcher.session.audio) {
        StreamSwitcher.session.audio.setWheelVolume(volume);
        VolumeMouseScrolling_SyncVolumeUI(volume);
        return;
    }
    const video = document.getElementById("__video2");
    if (!video) return;
    video.muted = (volume === 0);
    video.volume = volume;
    try {
        const keys = ["volume_muted_before_key", "player_storage_volume_h5p_room"];
        keys.forEach(key => {
            let raw = localStorage.getItem(key);
            if (raw) {
                let data = JSON.parse(raw);
                data.v = volume;
                localStorage.setItem(key, JSON.stringify(data));
            }
        });
    } catch (e) { }
}
