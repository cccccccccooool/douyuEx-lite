let liveToolSocket = null;
let liveToolLifecycleBound = false;
function initPkg_LiveTool() {
	initPkg_LiveTool_Module();
	initPkg_LiveTool_HandleFunc();
}

function initPkg_LiveTool_Module() {
// 添加模块
initPkg_LiveTool_Vote();
initPkg_LiveTool_BarrageSpeed();
initPkg_LiveTool_BarrageSendCheck();
}

function initPkg_LiveTool_HandleFunc() {
	// 开启ws，并且设置处理函数的入口
	// 是否生效由每个处理函数决定，可以设置一个变量保存开启状态，判断是否要执行
	if (liveToolSocket) liveToolSocket.close();
	liveToolSocket = new Ex_WebSocket_UnLogin(rid, (ret) => {
		initPkg_LiveTool_Treasure_Handle(ret); // 自动抢宝箱
		initPkg_LiveTool_Vote_Handle(ret); // 投票
		initPkg_LiveTool_BarrageSpeed_Handle(ret); // 弹幕时速
		initPkg_LiveTool_BarrageSendCheck_Handle(ret); // 检查弹幕是否发送成功
		audienceStatsHandleMessage(ret); // 本地统计与可选记录
	}, audienceStatsSetConnectionState);
	if (!liveToolLifecycleBound) {
		liveToolLifecycleBound = true;
		window.addEventListener("pagehide", () => {
			if (liveToolSocket) liveToolSocket.close();
			if (audienceStatsController) audienceStatsController.destroy();
		});
		window.addEventListener("pageshow", event => {
			if (!event.persisted) return;
			initPkg_AudienceStats();
			initPkg_LiveTool_HandleFunc();
		});
	}
}

function getType(str) {
	return getStrMiddle(str, "type@=", "/");
}

function selectOptionByValue(selectId, checkValue) {
// 根据value值选择option
	let select = document.getElementById(selectId);
	for(let i = 0; i<select.options.length; i++){
			if(select.options[i].value == checkValue){
					select.options[i].selected = true;
					break;
			}
	}
}
