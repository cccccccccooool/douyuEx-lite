function initRouter(href) {
    // 路由转发
    if (String(href).indexOf("template/") !== -1 || String(href).indexOf("h5/") !== -1) {
        return;
    }
    initRouter_DouyuRoom_Main();
}


function initRouter_DouyuRoom_Main() {
    // 主要
    document.domain = "douyu.com";
    init();
    let intID = setInterval(() => {
        let dom1 = document.getElementsByClassName("BackpackButton")[0];
        let dom2 = document.getElementsByClassName("Barrage-main")[0];
        let dom3 = document.querySelector("#js-backpack-enter")
        if (!dom2 || (!dom1 && !dom3)) {
            return;
        }
        setTimeout(() => {
            initStyles();
            initPkg();
            initPkg_Timer();
        }, 1500)
        clearInterval(intID);
    }, 1000);
}
