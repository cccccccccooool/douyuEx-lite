function initPkg_BarragePanel() {
	let timer = setInterval(() => {
        if (document.getElementsByClassName("danmuTips-1ee820").length > 0) {
            clearInterval(timer);
            document.getElementsByClassName("danmuTips-1ee820")[0].parentElement.id = "Ex_BarragePanel";
            setBarragePanelCallBack();
        }
    }, 1500);

    initPkg_BarragePanel_Tip();
}

let barragePanel__isUpdating = false;

function barragePanel__withGuard(fn) {
    if (barragePanel__isUpdating) return;
    barragePanel__isUpdating = true;
    try {
        fn();
    } finally {
        setTimeout(() => {
            barragePanel__isUpdating = false;
        }, 0);
    }
}

function setBarragePanelCallBack() {
    let a = new DomHook("#Ex_BarragePanel", true, (m) => {
        barragePanel__withGuard(() => {
            let isAttributes = false;
            if (m.length > 0) {
                for (let i = 0; i < m.length; i++) {
                    if (m[i].type == "attributes") {
                        isAttributes = true;
                        break;
                    }
                }
                if (isAttributes == false) {
                    let addedNodes = m[0].addedNodes;
                    if (addedNodes.length > 0) {
                        let barragePanel = addedNodes[0];
                        if ("getElementsByClassName" in barragePanel == false) {
                            return;
                        }
                        const barragePanelButton = barragePanel.getElementsByClassName("buttonGroup-de6b66")[0];
                        let userNameDom = barragePanel.getElementsByClassName("danmuAuthor-3d7b4a");
                        let id = "";
                        if (userNameDom.length > 0) {
                            id = userNameDom[0].innerText;
                            setUserFansMedal(userNameDom[0], id);
                            setReplyBarrageButton(barragePanelButton);
                            setSearchBarrageButton(barragePanelButton);
                            setBarragePanelButtonSplit(barragePanelButton);
                            setBarrgePanelFunc(barragePanelButton, id);
                        }
                    }
                } else {
                    let tmp = document.getElementsByClassName("barragePanel__funcPanel");
                    if (tmp.length > 0) {
                        tmp[0].remove();
                    }
                    let barragePanel = document.getElementsByClassName("danmudiv-32f498")[0];
                    if (barragePanel == undefined) {
                        return;
                    }
                    const barragePanelButton = barragePanel.getElementsByClassName("buttonGroup-de6b66")[0];
                    let userNameDom = barragePanel.getElementsByClassName("danmuAuthor-3d7b4a");

                    let id = "";
                    if (userNameDom.length > 0) {
                        id = userNameDom[0].innerText;
                        setUserFansMedal(userNameDom[0], id);
                        setReplyBarrageButton(barragePanelButton);
                        setSearchBarrageButton(barragePanelButton);
                        setBarragePanelButtonSplit(barragePanelButton);
                        setBarrgePanelFunc(barragePanelButton, id);
                    }
                }
            }
        });
    });
}

function getUserFansMedal(userName) {
    let ret = false;
    let barrageList = document.getElementsByClassName("Barrage-listItem");
    for (let i = barrageList.length - 1; i >= 0; i--) {
        let barragePanel = barrageList[i].lastElementChild;
        if (barragePanel != null && barragePanel != undefined && barragePanel.innerHTML.indexOf(userName) != -1) {
            let fansElement = barragePanel.getElementsByClassName("FansMedalWrap");
            if (fansElement.length > 0) {
                ret = fansElement[0].cloneNode(true);
                break;
            }
        }
    }
    return ret;
}
function getUserLevelText(userName) {
    let ret = "";
    let barrageList = document.getElementsByClassName("Barrage-listItem");
    for (let i = barrageList.length - 1; i >= 0; i--) {
        let barragePanel = barrageList[i].lastElementChild;
        if (barragePanel != null && barragePanel != undefined && barragePanel.innerHTML.indexOf(userName) != -1) {
            let roomAdmin = barragePanel.getElementsByClassName("Barrage-icon--roomAdmin");
            if (roomAdmin.length > 0) {
                ret += "【房管】";
            }
            let noble = barragePanel.getElementsByClassName("Barrage-nobleImg");
            if (noble.length > 0) {
                ret += `【${ noble[0].title }】`;
            }
            let level = barragePanel.getElementsByClassName("UserLevel");
            if (level.length > 0) {
                ret += level[0].title;
            }
            break;
        }
    }
    return ret;
}

function setUserFansMedal(dom, userName) {
    if (dom.querySelector("#barragePanel__id") == undefined) {
        if (dom.childNodes && dom.childNodes.length > 0) dom.removeChild(dom.childNodes[0]);
        let userLevel = getUserLevelText(userName);
        let a = document.createElement("span");
        a.innerHTML = userName;
        a.title = userLevel;
        a.id = "barragePanel__id";
        dom.insertBefore(a, dom.childNodes[0] || null);
    }
    

    let fansMedal = getUserFansMedal(userName);
    if (fansMedal != false) {
        let medalWrap = dom.querySelector("#barragePanel__fansMedal");
        if (!medalWrap) {
            medalWrap = document.createElement("div");
            medalWrap.id = "barragePanel__fansMedal";
            medalWrap.style = "display:inline-block";
            dom.insertBefore(medalWrap, dom.childNodes[0] || null);
        } else {
            medalWrap.innerHTML = "";
        }
        medalWrap.appendChild(fansMedal);
    }
}

function setBarragePanelButtonSplit(dom) {
    if (document.getElementById("barragePanel__split") != null) {
        return;
    }
    let a = document.createElement("br");
    a.id = "barragePanel__split";
    dom.appendChild(a);
}

function setReplyBarrageButton(dom) {
    if (document.getElementById("barragePanel__reply") != null) {
        return;
    }
    let a = document.createElement("div");
    a.className = "button-7e1395";
    a.innerText = "回复";
    a.id = "barragePanel__reply";
    a.style = "z-index:5";
    dom.appendChild(a);
}

function setBarrgePanelFunc(parentDom, id) {
    document.getElementById("barragePanel__reply").onclick = () => {
        let txt = document.getElementsByClassName("danmuContent-25f266")[0].innerText;
        const chatDom = document.getElementsByClassName("ChatSend-txt")[0];
        const value = `@${ id }：${ txt }`;
        if (chatDom.tagName == "TEXTAREA") {
            chatDom.value = value;
        } else {
            chatDom.innerText = value;
        }
        chatDom.focus();
    };
}


