import { afterEach, expect, it, vi } from "vitest";
import { adjustCameraView, cameraMatches, camerasEqual, estimateProgress, moveCameraPosition, planRoomView, planTaskState, planTasksFromJobs, sanitizeDocumentForRender } from "../miniprogram/pages/render-result/plan-rooms";

const api=vi.hoisted(()=>({ApiError:class ApiError extends Error { constructor(message:string, public statusCode:number, public detail?:unknown){ super(message); } },getErrorMessage:vi.fn((e:unknown,f:string)=>e instanceof Error&&e.message?e.message:f),getLatestRenderJob:vi.fn(()=>null),getRenderJob:vi.fn(),listUserRenderJobs:vi.fn(),saveLatestRenderJob:vi.fn(),
  getSelectedPlan:vi.fn(()=>({plan_id:"plan-1",name:"保利·天汇",area_square_meters:110})),getSelectedStyleTemplate:vi.fn(()=>({id:"s",name:"温暖原木"})),getSession:vi.fn(()=>({user_id:"u1"})),
  createIdempotencyKey:vi.fn((scope:string)=>`${scope}-key`),createPlanRenderJob:vi.fn(),getRenderSpaceTaskSummary:vi.fn(),retryRenderScene:vi.fn(),previewPlanRenderCameras:vi.fn(),
  getApiErrorCode:vi.fn((e:{detail?:{code?:string}})=>e?.detail?.code??null)}));
const {ApiError}=api;
const document={source:{kujialePlanId:"plan-1",structureSnapshotId:"snap-1"},rooms:{
  d:{type:"bathroom",name:"卫生间"},b:{type:"bedroom",name:"主卧"},c:{type:"window_recess",name:"主卧飘窗"},a:{type:"living_dining",name:"客餐厅"}}};
const local=vi.hoisted(()=>({planStorage:vi.fn()}));
vi.mock("../miniprogram/services/api",()=>api);
vi.mock("../miniprogram/services/plan-document/local",()=>local);
const loader=vi.hoisted(()=>({loadThumbnailModule:vi.fn(()=>Promise.reject(new Error("未加载")))}));
vi.mock("../miniprogram/pages/render-result/thumbnail-loader",()=>loader);
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();});

const scene=(over:Record<string,unknown>={})=>({id:"sc1",job_id:"j1",room_type:"卧室",status:"PENDING",assets:[],plan_room_id:"b",...over});
const job=(over:Record<string,unknown>={},sceneOver:Record<string,unknown>={})=>({id:"j1",status:"QUEUED",scenes:[scene(sceneOver)],...over});
const readyAsset={id:"as1",scene_id:"sc1",image_url:"https://img/a.png",width:768,height:1024,status:"selected"};

async function page(){
  let definition:Record<string,unknown>={};vi.stubGlobal("Page",(v:Record<string,unknown>)=>{definition=v;});
  const wx={getWindowInfo:()=>({statusBarHeight:44,windowWidth:375}),getMenuButtonBoundingClientRect:()=>({left:280}),showToast:vi.fn(),
    showModal:vi.fn((o:{success:(r:{confirm:boolean})=>void})=>o.success({confirm:true}))};
  vi.stubGlobal("wx",wx);vi.stubGlobal("setInterval",vi.fn(()=>7));vi.stubGlobal("clearInterval",vi.fn());
  local.planStorage.mockReturnValue({read:()=>({id:"r",importIssues:[],document})});
  vi.resetModules();
  await import("../miniprogram/pages/render-result/index");
  const h={...definition,data:{...(definition.data as object)},setData(p:object){Object.assign(this.data,p);}} as Record<string,any>;
  return {h,wx};
}
const flush=()=>new Promise(r=>setTimeout(r,0));

it("房间状态：未生成、生成中、已出图、失败分别给出对应按钮", () => {
  expect(planRoomView("b","主卧").actionText).toBe("生成主卧效果图");
  expect(planTaskState({jobId:"j1",jobStatus:"RENDERING",scene:scene({status:"RENDERING"})} as never)).toBe("running");
  const ready=planRoomView("b","主卧",{jobId:"j1",jobStatus:"SUCCEEDED",scene:scene({status:"SUCCEEDED",assets:[readyAsset],selected_asset_id:"as1"})} as never);
  expect([ready.planState,ready.isReady,ready.imageUrl,ready.actionText]).toEqual(["ready",true,"https://img/a.png","重新生成"]);
  const failed=planRoomView("b","主卧",{jobId:"j1",jobStatus:"FAILED",scene:scene({status:"FAILED",failure_code:"provider_timeout"})} as never);
  expect([failed.planState,failed.actionText]).toEqual(["failed","重试"]);
  // 任务已终止但场景仍为待处理时按失败处理，避免永远显示生成中。
  expect(planTaskState({jobId:"j1",jobStatus:"EXPIRED",scene:scene()} as never)).toBe("failed");
  const tasks=planTasksFromJobs([job({id:"new"}),job({id:"old"}),job({id:"legacy"},{plan_room_id:null})] as never);
  expect(Object.keys(tasks)).toEqual(["b"]);expect(tasks.b.jobId).toBe("new");
});

it("从风格页进入按本机方案列出房间，并恢复服务端已有的房间任务", async () => {
  const {h}=await page();
  api.getRenderSpaceTaskSummary.mockResolvedValue({jobs:[job({status:"SUCCEEDED"},{status:"SUCCEEDED",assets:[readyAsset],selected_asset_id:"as1"})],active_job_ids:[]});
  h.onLoad({mode:"plan"});h.onShow();
  expect(local.planStorage).toHaveBeenCalledWith("u1","plan-1");
  expect(h.data.rooms.map((r:{roomName:string})=>r.roomName)).toEqual(["客餐厅","主卧","卫生间"]);
  expect(h.data.activeRoom.actionText).toBe("生成客餐厅效果图");expect(h.data.styleName).toBe("温暖原木");
  await flush();
  expect(api.getRenderSpaceTaskSummary).toHaveBeenCalledWith("snap-1","s");
  h.handleSelectIndex({currentTarget:{dataset:{index:1}}});
  expect(h.data.heroMode).toBe("image");expect(h.data.activeRoom.imageUrl).toBe("https://img/a.png");
  expect(setInterval).not.toHaveBeenCalled();
});

it("点击生成提交本房间并开始轮询，完成后展示效果图", async () => {
  const {h}=await page();
  api.getRenderSpaceTaskSummary.mockResolvedValue({jobs:[],active_job_ids:[]});
  api.createPlanRenderJob.mockResolvedValue(job({},{plan_room_id:"a"}));
  h.onLoad({mode:"plan"});h.onShow();await flush();
  await h.handleGenerateRoom();
  expect(api.createPlanRenderJob).toHaveBeenCalledWith(
    {plan_id:"plan-1",document,room_id:"a",style_template_id:"s"},"plan-render-a-key");
  expect(h.data.activeRoom.planState).toBe("running");expect(h.data.generating).toBe(false);
  // 一个轮询任务状态，一个每秒刷新估算进度。
  const delays=vi.mocked(setInterval).mock.calls.map(call=>call[1]);
  expect(delays.filter(delay=>delay===1000)).toHaveLength(1);
  expect(delays.filter(delay=>delay!==1000)).toHaveLength(1);
  expect(h.data.rendering).toBe(true);
  api.getRenderJob.mockResolvedValue(job({status:"SUCCEEDED"},{plan_room_id:"a",status:"SUCCEEDED",assets:[readyAsset],selected_asset_id:"as1"}));
  await h.pollPlanTasks();
  expect(api.getRenderJob).toHaveBeenCalledWith("j1");
  expect(h.data.heroMode).toBe("image");expect(h.data.rendering).toBe(false);
  expect(clearInterval).toHaveBeenCalledTimes(2);
});

it("失败房间先走免费重试；重试次数用完时确认后才新建任务", async () => {
  const {h,wx}=await page();
  api.getRenderSpaceTaskSummary.mockResolvedValue({jobs:[job({status:"FAILED"},{plan_room_id:"a",status:"FAILED"})],active_job_ids:[]});
  h.onLoad({mode:"plan"});h.onShow();await flush();
  expect(h.data.activeRoom.actionText).toBe("重试");
  api.retryRenderScene.mockRejectedValueOnce(new ApiError("该空间重试次数已用完",409,"该空间重试次数已用完"));
  api.createPlanRenderJob.mockResolvedValue(job({id:"j2"},{plan_room_id:"a"}));
  await h.handleGenerateRoom();
  expect(api.retryRenderScene).toHaveBeenCalledWith("j1","sc1");
  expect(wx.showModal).toHaveBeenCalledTimes(1);
  expect(api.createPlanRenderJob).toHaveBeenCalledTimes(1);
  expect(h.data.activeRoom.planState).toBe("running");
});

it("同一房间正在生成时提示并重新同步服务端状态", async () => {
  const {h,wx}=await page();
  api.getRenderSpaceTaskSummary.mockResolvedValue({jobs:[],active_job_ids:[]});
  h.onLoad({mode:"plan"});h.onShow();await flush();
  api.createPlanRenderJob.mockRejectedValue(new ApiError("该房间正在生成，请稍候",409,{code:"room_render_in_progress",message:"该房间正在生成，请稍候"}));
  await h.handleGenerateRoom();
  expect(wx.showToast).toHaveBeenCalledWith({title:"该房间正在生成，请稍候",icon:"none"});
  expect(api.getRenderSpaceTaskSummary).toHaveBeenCalledTimes(2);
});

it("底部空间栏按服务端出图机位绘制视角缩略图，已出图房间仍显示效果图", async () => {
  const {h,wx}=await page();
  const camera={eye:{x:1,y:2},target:{x:3,y:4},eye_height_mm:1350,target_height_mm:750,fov_horizontal_deg:68};
  api.previewPlanRenderCameras.mockResolvedValue({cameras:[{room_id:"a",camera},{room_id:"b",camera},{room_id:"d",camera:null,error_code:"no_safe_camera"}]});
  api.getRenderSpaceTaskSummary.mockResolvedValue({jobs:[job({status:"SUCCEEDED"},{status:"SUCCEEDED",assets:[readyAsset],selected_asset_id:"as1"})]});
  const capture=vi.fn((_d:unknown,_c:unknown)=>Promise.resolve(`wxfile://thumb-${capture.mock.calls.length}`));
  const Renderer=class{capture=capture;dispose=vi.fn();};
  loader.loadThumbnailModule.mockResolvedValue({RoomThumbnailRenderer:Renderer} as never);
  Object.assign(wx,{getWindowInfo:()=>({statusBarHeight:44,windowWidth:375,pixelRatio:2}),createSelectorQuery:()=>({select:()=>({fields:()=>({exec:(cb:(r:unknown[])=>void)=>cb([{node:{},width:240,height:320}])})})})});
  h.onLoad({mode:"plan"});
  for(let i=0;i<6;i++)await flush();
  expect(api.previewPlanRenderCameras).toHaveBeenCalledWith(expect.objectContaining({plan_id:"plan-1",room_ids:["a","b","d"]}));
  expect(capture).toHaveBeenCalledTimes(2);
  const rooms=h.data.rooms as {id:string;thumbUrl:string;isReady:boolean;imageUrl:string}[];
  expect(rooms.find(r=>r.id==="a")?.thumbUrl).toMatch(/^wxfile:\/\/thumb-/);
  // 无安全机位且无历史任务的小空间自动从空间栏隐藏。
  expect(rooms.find(r=>r.id==="d")).toBeUndefined();
  const bedroom=rooms.find(r=>r.id==="b")!;
  expect([bedroom.isReady,bedroom.imageUrl]).toEqual([true,"https://img/a.png"]);
  h.onUnload();
});

it("生成进度按等待时间估算，未完成前不超过 95%，并随阶段切换文案", () => {
  expect(estimateProgress(0)).toEqual({percent:0,stage:"正在提交生成任务"});
  const mid=estimateProgress(60_000);
  expect(mid.percent).toBeGreaterThan(55);expect(mid.percent).toBeLessThan(85);expect(mid.stage).toBe("AI 正在绘制效果图");
  expect(estimateProgress(10*60_000).percent).toBe(95);
  expect(planTasksFromJobs([{...job(),created_at:"2026-10-12T00:00:00Z"}] as never).b.startedAt).toBe(Date.parse("2026-10-12T00:00:00Z"));
});

it("未出图房间以出图视角为底；提交后显示进度；我的户型图显示本机方案平面", async () => {
  const {h,wx}=await page();
  const camera={eye:{x:1,y:2},target:{x:3,y:4},eye_height_mm:1350,target_height_mm:750,fov_horizontal_deg:68};
  api.previewPlanRenderCameras.mockResolvedValue({cameras:[{room_id:"a",camera}]});
  api.getRenderSpaceTaskSummary.mockResolvedValue({jobs:[]});
  const exportFloorplan=vi.fn(()=>Promise.resolve("wxfile://plan-a"));
  const Renderer=class{capture=vi.fn(()=>Promise.resolve("wxfile://view-a"));dispose=vi.fn();};
  loader.loadThumbnailModule.mockResolvedValue({RoomThumbnailRenderer:Renderer,exportFloorplan} as never);
  Object.assign(wx,{getWindowInfo:()=>({statusBarHeight:44,windowWidth:375,pixelRatio:3}),createSelectorQuery:()=>({select:()=>({fields:()=>({exec:(cb:(r:unknown[])=>void)=>cb([{node:{},width:375,height:500}])})})})});
  h.onLoad({mode:"plan"});h.onShow();
  for(let i=0;i<6;i++)await flush();
  expect(h.data.activeRoom.id).toBe("a");
  expect([h.data.heroMode,h.data.heroThumb,h.data.rendering]).toEqual(["placeholder","wxfile://view-a",false]);

  let submit:(v:unknown)=>void=()=>undefined;
  api.createPlanRenderJob.mockReturnValue(new Promise(r=>{submit=r;}));
  const pending=h.handleGenerateRoom();
  expect([h.data.generating,h.data.rendering,h.data.renderStage]).toEqual([true,true,"正在提交生成任务"]);
  submit(job({status:"QUEUED"},{plan_room_id:"a",status:"PENDING"}));await pending;
  expect([h.data.activeRoom.planState,h.data.rendering]).toEqual(["running",true]);

  h.handleToggleFloorplan();
  for(let i=0;i<4;i++)await flush();
  expect(exportFloorplan).toHaveBeenCalledWith({},375,500,3,expect.anything(),"a");
  expect([h.data.heroMode,h.data.floorplanUrl,h.data.rendering]).toEqual(["floorplan","wxfile://plan-a",false]);
  h.onUnload();
});

it("相机调节纯函数：保持安全机位 eye 不动，旋转朝向并限制高度与视野在后端合法范围内", () => {
  const base={eye:{x:1000,y:2000},target:{x:3000,y:2000},eye_height_mm:1350,target_height_mm:750,fov_horizontal_deg:68};
  const rotated=adjustCameraView(base,Math.PI/2,5000,-100);
  expect(rotated.eye).toEqual({x:1000,y:2000});
  expect(rotated.target).toEqual({x:1000,y:4000});
  expect(rotated.target_height_mm).toBe(1800);
  expect(rotated.fov_horizontal_deg).toBe(50);
  expect(camerasEqual(base,rotated)).toBe(false);
  const low=adjustCameraView(base,0,-5000,100);
  expect([low.target_height_mm,low.fov_horizontal_deg]).toEqual([300,74]);
  expect(camerasEqual(base,adjustCameraView(base,0,0,0))).toBe(true);

  // 水平移动机位：同步平移 eye 和 target，撞墙时阻止穿墙并尝试单轴滑动。
  const moved=moveCameraPosition(base,500,200);
  expect(moved.eye).toEqual({x:1500,y:1800});
  expect(moved.target).toEqual({x:3500,y:1800});
  const slid=moveCameraPosition(base,500,200,p=>p.x<=1200);
  expect(slid.eye).toEqual({x:1000,y:1800});
  expect(slid.target).toEqual({x:3000,y:1800});
  const blocked=moveCameraPosition(base,500,200,()=>false);
  expect(blocked.eye).toEqual(base.eye);
});

it("默认单视角直接可调：未出图空间在主视图直接拖动旋转与调节视野，渲染时传入自定义机位，并支持恢复默认与已出图切换", async () => {
  const {h,wx}=await page();
  const baseCam={eye:{x:1000,y:2000},target:{x:3000,y:2000},eye_height_mm:1350,target_height_mm:750,fov_horizontal_deg:68};
  api.previewPlanRenderCameras.mockResolvedValue({cameras:[{room_id:"a",camera:baseCam}]});
  api.getRenderSpaceTaskSummary.mockResolvedValue({jobs:[]});
  const capture=vi.fn((_d:unknown,c:{target:{x:number;y:number};fov_horizontal_deg:number})=>Promise.resolve(`wxfile://a-${c.target.x}-${c.target.y}-${c.fov_horizontal_deg}`));
  const previewRender=vi.fn();
  const previewDispose=vi.fn();
  const Renderer=class{capture=capture;dispose=vi.fn();};
  const Previewer=class{render=previewRender;dispose=previewDispose;};
  loader.loadThumbnailModule.mockResolvedValue({RoomThumbnailRenderer:Renderer,RoomCameraPreviewer:Previewer,exportFloorplan:vi.fn()} as never);
  Object.assign(wx,{getWindowInfo:()=>({statusBarHeight:44,windowWidth:375,pixelRatio:2}),createSelectorQuery:()=>({select:()=>({fields:()=>({exec:(cb:(r:unknown[])=>void)=>cb([{node:{},width:360,height:480}])})})})});
  h.onLoad({mode:"plan"});
  // 机位和缩略图尚未返回时，右下角「渲染」按钮已立即可用。
  expect(h.data.renderAction).toBe("渲染");
  for(let i=0;i<12;i++)await flush();
  expect(api.previewPlanRenderCameras).toHaveBeenCalledWith(expect.objectContaining({candidate_count:1}));
  expect(capture).toHaveBeenCalledTimes(1);
  expect([h.data.heroMode,h.data.live3dActive,h.data.hasCustomCamera,h.data.liveFovText]).toEqual(["live3d",true,false,"68°"]);
  expect(previewRender).toHaveBeenCalledTimes(1);

  // 直接在默认页主视图拖动旋转 + 点击拉近视野，松手后自动更新缩略图并在渲染时传入自定义机位。
  h.handleViewTouchStart({touches:[{clientX:100,clientY:200}]});
  h.handleViewTouchMove({touches:[{clientX:200,clientY:220}]});
  h.handleViewTouchEnd({touches:[]});
  for(let i=0;i<4;i++)await flush();
  h.handleViewFovStep({currentTarget:{dataset:{delta:-4}}});
  for(let i=0;i<4;i++)await flush();
  expect([h.data.liveFovText,h.data.hasCustomCamera]).toEqual(["64°",true]);
  expect(previewRender.mock.calls.length).toBeGreaterThanOrEqual(3);
  const customCam=h.chosenCamera("a");
  expect(customCam.eye).toEqual(baseCam.eye);
  expect(customCam.fov_horizontal_deg).toBe(64);
  expect(customCam.target).not.toEqual(baseCam.target);

  // 切到「移动」模式，单指拖动可平移水平机位（受房间边界保护）。
  h.handleCameraMode({currentTarget:{dataset:{mode:"move"}}});
  expect(h.data.cameraMode).toBe("move");
  h.handleViewTouchStart({touches:[{clientX:100,clientY:200}]});
  h.handleViewTouchMove({touches:[{clientX:100,clientY:170}]});
  h.handleViewTouchEnd({touches:[]});
  for(let i=0;i<4;i++)await flush();
  const movedCam=h.chosenCamera("a");
  expect(movedCam.eye).not.toEqual(baseCam.eye);

  api.createPlanRenderJob.mockResolvedValue(job({},{plan_room_id:"a",camera_params:{eye:[movedCam.eye.x,movedCam.eye.y],target:[movedCam.target.x,movedCam.target.y],target_height_mm:movedCam.target_height_mm,fov_horizontal_deg:movedCam.fov_horizontal_deg,selection_mode:"user"}}));
  await h.handleGenerateRoom();
  expect(api.createPlanRenderJob).toHaveBeenCalledWith(expect.objectContaining({room_id:"a",camera:movedCam}),"plan-render-a-key");
  expect([h.data.rendering,h.data.live3dActive,h.data.renderAction]).toEqual([true,false,""]);
  expect(previewDispose).toHaveBeenCalledTimes(1);

  // 出图后显示效果图；点「换个视角」可切回实时 3D 并支持恢复默认（不传自定义 camera）。
  api.getRenderJob.mockResolvedValue(job({status:"SUCCEEDED"},{plan_room_id:"a",status:"SUCCEEDED",assets:[readyAsset],selected_asset_id:"as1",camera_params:{eye:[customCam.eye.x,customCam.eye.y],target:[customCam.target.x,customCam.target.y],target_height_mm:customCam.target_height_mm,fov_horizontal_deg:customCam.fov_horizontal_deg,selection_mode:"user"}}));
  await h.pollPlanTasks();
  expect([h.data.heroMode,h.data.canToggleLive3d,h.data.renderAction]).toEqual(["image",true,"重新渲染"]);

  h.handleToggleLive3d();
  for(let i=0;i<4;i++)await flush();
  expect([h.data.heroMode,h.data.live3dActive]).toEqual(["live3d",true]);
  h.handleResetCamera();
  for(let i=0;i<4;i++)await flush();
  expect(h.data.hasCustomCamera).toBe(false);
  expect(h.chosenCamera("a")).toBeUndefined();
  expect(cameraMatches({eye:[0,0],target:[2000,0]},baseCam)).toBe(false);
  h.onUnload();
});

it("视角缩略图到达前显示加载效果，取不到机位或截图失败时回到文字占位，不会一直加载", async () => {
  const {h,wx}=await page();
  const camera={eye:{x:1,y:2},target:{x:3,y:4},eye_height_mm:1350,target_height_mm:750,fov_horizontal_deg:68};
  let answer:(v:unknown)=>void=()=>undefined;
  api.previewPlanRenderCameras.mockReturnValue(new Promise(r=>{answer=r;}));
  api.getRenderSpaceTaskSummary.mockResolvedValue({jobs:[]});
  // 客餐厅截图成功，主卧截图失败，卫生间取不到机位。
  const capture=vi.fn((_d:unknown,c:{eye:{x:number}})=>c.eye.x===1?Promise.resolve("wxfile://view-a"):Promise.reject(new Error("截图失败")));
  const Renderer=class{capture=capture;dispose=vi.fn();};
  loader.loadThumbnailModule.mockResolvedValue({RoomThumbnailRenderer:Renderer} as never);
  Object.assign(wx,{getWindowInfo:()=>({statusBarHeight:44,windowWidth:375,pixelRatio:2}),createSelectorQuery:()=>({select:()=>({fields:()=>({exec:(cb:(r:unknown[])=>void)=>cb([{node:{},width:240,height:320}])})})})});
  h.onLoad({mode:"plan"});
  await flush();
  // 机位未取回：当前房间与底部空间栏都在加载。
  expect([h.data.heroMode,h.data.heroLoading]).toEqual(["placeholder",true]);
  expect((h.data.rooms as {thumbLoading:boolean}[]).every(r=>r.thumbLoading)).toBe(true);

  answer({cameras:[{room_id:"a",camera},{room_id:"b",camera:{...camera,eye:{x:9,y:2}}},{room_id:"d",camera:null,error_code:"no_safe_camera"}]});
  for(let i=0;i<8;i++)await flush();
  expect([h.data.activeRoom.id,h.data.heroThumb,h.data.heroLoading]).toEqual(["a","wxfile://view-a",false]);
  const loading=Object.fromEntries((h.data.rooms as {id:string;thumbLoading:boolean}[]).map(r=>[r.id,r.thumbLoading]));
  expect(loading).toEqual({a:false,b:false});
  h.handleSelectIndex({currentTarget:{dataset:{index:1}}});
  expect([h.data.activeRoom.id,h.data.heroLoading]).toEqual(["b",false]);
  h.onUnload();
});

it("机位预览请求失败时结束加载效果", async () => {
  const {h}=await page();
  api.previewPlanRenderCameras.mockRejectedValue(new Error("网络错误"));
  api.getRenderSpaceTaskSummary.mockResolvedValue({jobs:[]});
  h.onLoad({mode:"plan"});
  expect(h.data.heroLoading).toBe(true);
  for(let i=0;i<4;i++)await flush();
  expect(h.data.heroLoading).toBe(false);
  h.onUnload();
});

it("提交渲染文档规范化：将负墙底标高钳位为 0，且不修改原文档", () => {
  const cleanDoc = { walls: { w1: { a: "n1", b: "n2", thickness: 240, bottom: 0, top: 2800, structure: "partition" } } } as never;
  expect(sanitizeDocumentForRender(cleanDoc)).toBe(cleanDoc);

  const negDoc = {
    walls: {
      w1: { a: "n1", b: "n2", thickness: 240, bottom: -120, top: 2800, structure: "partition" },
      w2: { a: "n2", b: "n3", thickness: 240, bottom: 100, top: 2800, structure: "partition" },
    },
  } as never;
  const sanitized = sanitizeDocumentForRender(negDoc) as { walls: Record<string, { bottom: number; top: number }> };
  expect(sanitized.walls.w1.bottom).toBe(0);
  expect(sanitized.walls.w2.bottom).toBe(100);
  expect((negDoc as { walls: Record<string, { bottom: number }> }).walls.w1.bottom).toBe(-120);
});
