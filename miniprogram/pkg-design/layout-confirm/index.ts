import type {
  FloorPlanSearchResult,
  SelectedRoomNameOverride,
  StructureLayout,
  StructureSnapshot,
  StyleTemplate,
} from "../../services/api";
import {
  getErrorMessage,
  getSelectedPlan,
  getSelectedRoomNameOverrides,
  getSelectedStructureSnapshot,
  getSelectedStyleTemplate,
  getStructureLayout,
  getStructureSnapshot,
  isLayoutSolverError,
  postRoomPreviewArtifact,
  saveLayoutOverride,
} from "../../services/api";
import { ApiError } from "../../services/api";
import type { ConfirmStructure, PlanFurniture } from "../lib/floorplan/plan-view";
import {
  getSnapshotStageScale,
  isAcRoomName,
  toLocalFurnitureWallOpenings,
  toLocalFurnitureWalls,
  toConfirmStructure,
  toFurnitureOverlay,
  toFurnitureOverlayRoom,
  withNumberedRoomNames,
} from "../lib/floorplan/plan-view";
import type {
  EditableFurniture,
  FurnitureWallOpening,
  FurnitureWallSegment,
} from "../lib/floorplan/furniture-edit";
import {
  furnitureRequiresWallAttachment,
  snapFurnitureAgainstWall,
  toEditable,
  toOverrideItem,
  validateFurniture,
} from "../lib/floorplan/furniture-edit";
import {
  applyRoomMaterialProfile,
  didSettleAllLayoutFurnitureModels,
  hasPartialLayoutFailures,
  isCurrentLayoutFurnitureLoad,
  layoutFurnitureLoadProgressPercent,
  nextLayoutFurnitureDisplayProgress,
  toLayoutDecorStyle,
} from "../lib/floorplan/layout-preview";
import { layoutBindingsBySlot } from "../lib/floorplan/layout-asset-bindings";
import type { ThreeFurnitureItem, ThreeSceneData } from "../lib/floorplan/three-scene";
import {
  toThreeFurnitureItems,
  toThreeSceneData,
} from "../lib/floorplan/three-scene";
import type { PreviewLodSource } from "../lib/gltf/preview-artifact-furniture";
import {
  applyPreviewLodToFurniture,
  forEachPreviewArtifactRoom,
  furnitureAllowsLodCategory,
  previewLodReuseKey,
  previewLodSourcesBySlot,
  reusablePreviewLodSourcesByKey,
  selectPreviewArtifactRoomIds,
} from "../lib/gltf/preview-artifact-furniture";
import {
  getLayoutPreviewSources,
  layoutPreviewSourceScope,
  rememberLayoutPreviewSources,
} from "../lib/gltf/preview-source-cache";
import {
  clearRenderSpaceHandoff,
  stageRenderSpaceHandoff,
} from "../lib/render-space/handoff";

type LayoutPresentation = "structure" | "draft" | "final";

// 编辑态:按房间持有可变家具(x/y 为相对 origin_world 的局部坐标)
type EditRoomState = {
  items: EditableFurniture[];
  label: string;
  openingsLocal: FurnitureWallOpening[];
  wallsLocal: FurnitureWallSegment[];
  originX: number;
  originY: number;
  polygonLocal: Point2D[];
  roomId: string;
};

type LayoutValidationViolation = {
  kind: string;
  message: string;
  slot_id: string;
};

type DirtyLayoutItems = Map<string, Set<string>>;

const FURNITURE_WALL_SNAP_THRESHOLD_MM = 300;
const FURNITURE_PRESENTATION_EPSILON_MM = 0.5;
const FURNITURE_PRESENTATION_EPSILON_DEG = 0.05;

function toEditRooms(
  layout: StructureLayout,
  structureSnapshot: StructureSnapshot | null,
): EditRoomState[] {
  return layout.rooms
    .filter((room) => !isAcRoomName(room.room_label))
    .map((room) => ({
      items: room.items.map(toEditable),
      label: room.room_label,
      openingsLocal: structureSnapshot
        ? toLocalFurnitureWallOpenings(
          structureSnapshot,
          room.origin_world_x,
          room.origin_world_y,
        )
        : [],
      wallsLocal: structureSnapshot
        ? toLocalFurnitureWalls(
          structureSnapshot,
          room.origin_world_x,
          room.origin_world_y,
        )
        : [],
      originX: room.origin_world_x,
      originY: room.origin_world_y,
      polygonLocal: (room.polygon ?? []).map((point) => ({
        x: point[0],
        y: point[1],
      })),
      roomId: room.room_id,
    }));
}

function cloneEditRooms(rooms: EditRoomState[]): EditRoomState[] {
  return rooms.map((room) => ({
    ...room,
    items: room.items.map((item) => ({ ...item })),
    openingsLocal: room.openingsLocal.map((opening) => ({
      ...opening,
      p0: { ...opening.p0 },
      p1: { ...opening.p1 },
    })),
    wallsLocal: room.wallsLocal.map((wall) => ({
      ...wall,
      p0: { ...wall.p0 },
      p1: { ...wall.p1 },
    })),
    polygonLocal: room.polygonLocal.map((point) => ({ x: point.x, y: point.y })),
  }));
}

function furnitureLayoutChanged(before: EditRoomState[], after: EditRoomState[]): boolean {
  if (before.length !== after.length) {
    return true;
  }
  for (let index = 0; index < before.length; index += 1) {
    const left = before[index];
    const right = after[index];
    if (left.items.length !== right.items.length) {
      return true;
    }
    for (let itemIndex = 0; itemIndex < left.items.length; itemIndex += 1) {
      const previous = left.items[itemIndex];
      const next = right.items[itemIndex];
      if (
        previous.xMm !== next.xMm ||
        previous.yMm !== next.yMm ||
        previous.orientationDeg !== next.orientationDeg
      ) {
        return true;
      }
    }
  }
  return false;
}

function changedFurnitureSlots(
  before: EditRoomState[],
  after: EditRoomState[],
): Array<{ roomId: string; slotId: string }> {
  const previousByRoom = new Map(before.map((room) => [room.roomId, room]));
  const changed: Array<{ roomId: string; slotId: string }> = [];
  for (const room of after) {
    const previousBySlot = new Map(
      (previousByRoom.get(room.roomId)?.items ?? []).map((item) => [item.slotId, item]),
    );
    for (const item of room.items) {
      const previous = previousBySlot.get(item.slotId);
      if (
        !previous ||
        previous.xMm !== item.xMm ||
        previous.yMm !== item.yMm ||
        previous.orientationDeg !== item.orientationDeg
      ) {
        changed.push({ roomId: room.roomId, slotId: item.slotId });
      }
    }
  }
  return changed;
}

function cloneDirtyLayoutItems(source: DirtyLayoutItems): DirtyLayoutItems {
  return new Map([...source].map(([roomId, slotIds]) => [roomId, new Set(slotIds)]));
}

function mergeDirtyLayoutItems(target: DirtyLayoutItems, source: DirtyLayoutItems) {
  for (const [roomId, slotIds] of source) {
    const current = target.get(roomId) ?? new Set<string>();
    for (const slotId of slotIds) current.add(slotId);
    target.set(roomId, current);
  }
}

function layoutValidationViolations(error: ApiError): LayoutValidationViolation[] {
  if (typeof error.detail !== "object" || error.detail === null) return [];
  const violations = (error.detail as { violations?: unknown }).violations;
  if (!Array.isArray(violations)) return [];
  return violations.filter((item): item is LayoutValidationViolation => (
    typeof item === "object" && item !== null &&
    typeof (item as Partial<LayoutValidationViolation>).slot_id === "string" &&
    typeof (item as Partial<LayoutValidationViolation>).kind === "string" &&
    typeof (item as Partial<LayoutValidationViolation>).message === "string"
  ));
}

function furniturePresentationChanged(before: EditRoomState[], after: EditRoomState[]): boolean {
  if (before.length !== after.length) {
    return true;
  }
  for (let roomIndex = 0; roomIndex < before.length; roomIndex += 1) {
    const previousRoom = before[roomIndex];
    const nextRoom = after[roomIndex];
    if (
      previousRoom.roomId !== nextRoom.roomId ||
      previousRoom.items.length !== nextRoom.items.length ||
      Math.abs(previousRoom.originX - nextRoom.originX) > FURNITURE_PRESENTATION_EPSILON_MM ||
      Math.abs(previousRoom.originY - nextRoom.originY) > FURNITURE_PRESENTATION_EPSILON_MM
    ) {
      return true;
    }
    for (let itemIndex = 0; itemIndex < previousRoom.items.length; itemIndex += 1) {
      const previous = previousRoom.items[itemIndex];
      const next = nextRoom.items[itemIndex];
      if (
        previous.slotId !== next.slotId ||
        previous.name !== next.name ||
        previous.role !== next.role ||
        Math.abs(previous.xMm - next.xMm) > FURNITURE_PRESENTATION_EPSILON_MM ||
        Math.abs(previous.yMm - next.yMm) > FURNITURE_PRESENTATION_EPSILON_MM ||
        Math.abs(previous.widthMm - next.widthMm) > FURNITURE_PRESENTATION_EPSILON_MM ||
        Math.abs(previous.depthMm - next.depthMm) > FURNITURE_PRESENTATION_EPSILON_MM ||
        Math.abs(previous.orientationDeg - next.orientationDeg) >
          FURNITURE_PRESENTATION_EPSILON_DEG
      ) {
        return true;
      }
    }
  }
  return false;
}

const shownLayoutUpgradeNotices = new Set<string>();

function showLayoutUpgradeNoticeOnce(layout: StructureLayout): void {
  if (!layout.override_stale) {
    return;
  }
  const noticeKey = [
    layout.structure_snapshot_id,
    layout.structure_hash,
    layout.schema_version,
    layout.catalog_version,
    layout.ruleset_version,
  ].join(":");
  if (shownLayoutUpgradeNotices.has(noticeKey)) {
    return;
  }
  shownLayoutUpgradeNotices.add(noticeKey);
  wx.showToast({
    title: "布局已按新版规则重新生成",
    icon: "none",
    duration: 2600,
  });
}

type LayoutRoom = {
  areaText: string;
  id: string;
  name: string;
  typeClass: string;
};

type LayoutPreview = {
  rooms: LayoutRoom[];
};

type Point2D = {
  x: number;
  y: number;
};

type GeometryBounds = {
  maxX: number;
  maxY: number;
  minX: number;
  minY: number;
};

type RoomGeometry = {
  areaText: string;
  bounds: GeometryBounds;
  id: string;
  name: string;
  points: Point2D[];
  sortOrder: number;
  typeClass: string;
};

const ARC_SEGMENT_COUNT = 18;

function getString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function getNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function getRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
}

function getArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function getRecordList(value: unknown): Record<string, unknown>[] {
  return getArray(value)
    .map((item) => getRecord(item))
    .filter((item): item is Record<string, unknown> => item !== null);
}

function toPoint(value: unknown): Point2D | null {
  const point = getRecord(value);

  if (!point) {
    return null;
  }

  const x = getNumber(point.x);
  const y = getNumber(point.y);
  return x === null || y === null ? null : { x, y };
}

function toClassSuffix(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-zA-Z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function formatAreaText(area: number | null): string {
  return area === null ? "" : `${area.toFixed(2)}㎡`;
}

function pointsEqual(left: Point2D, right: Point2D): boolean {
  return Math.abs(left.x - right.x) < 0.001 && Math.abs(left.y - right.y) < 0.001;
}

function pushPoint(points: Point2D[], point: Point2D): void {
  const lastPoint = points[points.length - 1];

  if (!lastPoint || !pointsEqual(lastPoint, point)) {
    points.push(point);
  }
}

function toArcPoints(curve: Record<string, unknown>): Point2D[] {
  const circle = getRecord(curve.circle);
  const center = toPoint(circle?.c);
  const radius = getNumber(circle?.r);
  const start = getNumber(curve.s);
  let end = getNumber(curve.e);

  if (!center || radius === null || start === null || end === null || radius <= 0) {
    return [];
  }

  if (end < start) {
    end += Math.PI * 2;
  }

  const points: Point2D[] = [];
  for (let index = 0; index <= ARC_SEGMENT_COUNT; index += 1) {
    const angle = start + ((end - start) * index) / ARC_SEGMENT_COUNT;
    points.push({
      x: center.x + radius * Math.cos(angle),
      y: center.y + radius * Math.sin(angle),
    });
  }
  return points;
}

function toCurvePoints(curveValue: unknown): Point2D[] {
  const curve = getRecord(curveValue);

  if (!curve) {
    return [];
  }

  if (getString(curve.tp) === "ARC2") {
    return toArcPoints(curve);
  }

  const p0 = toPoint(curve.p0);
  const p1 = toPoint(curve.p1);
  return [p0, p1].filter((point): point is Point2D => point !== null);
}

function toCurveLoopPoints(loopValue: unknown): Point2D[] {
  const loop = getRecord(loopValue);
  const points: Point2D[] = [];

  if (!loop) {
    return points;
  }

  for (const curveValue of getArray(loop.curves)) {
    for (const point of toCurvePoints(curveValue)) {
      pushPoint(points, point);
    }
  }

  return points;
}

function toRoomPoints(room: Record<string, unknown>): Point2D[] {
  return toCurveLoopPoints(room.roomContour);
}

function buildGeometryBounds(pointGroups: Point2D[][]): GeometryBounds | null {
  const points = pointGroups.flat();

  if (points.length === 0) {
    return null;
  }

  return {
    maxX: Math.max(...points.map((point) => point.x)),
    maxY: Math.max(...points.map((point) => point.y)),
    minX: Math.min(...points.map((point) => point.x)),
    minY: Math.min(...points.map((point) => point.y)),
  };
}

function toBounds(points: Point2D[]): GeometryBounds | null {
  return buildGeometryBounds([points]);
}

function toRoomNameOverrideMap(overrides: SelectedRoomNameOverride[]): Map<string, string> {
  return new Map(
    overrides
      .map((override) => [override.room_id, getString(override.name)] as const)
      .filter(([, name]) => Boolean(name)),
  );
}

function toLayoutRooms(
  sourceRooms: Record<string, unknown>[],
  roomNameOverrides: SelectedRoomNameOverride[] = [],
): RoomGeometry[] {
  const overrideNames = toRoomNameOverrideMap(roomNameOverrides);

  const rooms = sourceRooms
    // 空调机位不是可查看空间(与户型图渲染同口径)
    .filter((room) => !isAcRoomName(getString(room.name) || getString(room.roomName)))
    .map((room, index): RoomGeometry | null => {
      const points = toRoomPoints(room);
      const bounds = toBounds(points);

      if (!bounds) {
        return null;
      }

      const id = getString(room.roomId) || getString(room.id) || `room-${index + 1}`;
      const roomType = getString(room.roomType) || getString(room.room_type) || "";
      const roomName = overrideNames.get(id) || getString(room.name) ||
        getString(room.roomName) || "未命名空间";
      return {
        areaText: formatAreaText(
          getNumber(room.area) ??
            getNumber(room.areaSquareMeters) ??
            getNumber(room.area_square_meters),
        ),
        bounds,
        id,
        name: roomName,
        points,
        sortOrder: getNumber(room.displayOrder) ?? getNumber(room.display_order) ?? index,
        typeClass: `room-type-${toClassSuffix(roomType) || "unknown"}`,
      };
    })
    .filter((room): room is RoomGeometry => room !== null)
    .sort((left, right) => left.sortOrder - right.sortOrder);
  return withNumberedRoomNames(rooms);
}

function toLayoutPreview(
  structureSnapshot: StructureSnapshot,
  roomNameOverrides: SelectedRoomNameOverride[] = [],
): LayoutPreview {
  const sourceRooms = getRecordList(structureSnapshot.rooms);
  return {
    rooms: toLayoutRooms(sourceRooms, roomNameOverrides).map((room) => ({
      areaText: room.areaText,
      id: room.id,
      name: room.name,
      typeClass: room.typeClass,
    })),
  };
}

Page({
  data: {
    pageVisible: true,
    creating: false,
    renderEntryFailed: false,
    createJobIdempotencyKey: "",
    errorMessage: "",
    loading: false,
    navigating: false,
    plan: null as FloorPlanSearchResult | null,
    rooms: [] as LayoutRoom[],
    style: null as StyleTemplate | null,
    previewStructure: null as ConfirmStructure | null,
    previewFurniture: [] as PlanFurniture[],
    previewScale: 1,
    layoutPresentation: "structure" as LayoutPresentation,
    layoutDecorStyle: "modern-minimal" as ReturnType<typeof toLayoutDecorStyle>,
    // 鸟瞰 3D:整屋娃娃屋(木地板+真实家具模型),与 2D 布局图切换。浏览态,家具编辑仍在 2D
    viewMode: "2d" as "2d" | "3d",
    threeSceneData: null as ThreeSceneData | null,
    threeFurniture: [] as ThreeFurnitureItem[],
    threeFurnitureLoadKey: 0,
    // 1 表示相对自动适配框的原始倍率；实际正交 zoom 由旋转后包围盒动态求得。
    threeScale: 1,
    threeFurnitureLoading: false,
    threeFurnitureProgress: 0,
    threeFurnitureLoaded: 0,
    threeFurnitureTotal: 0,
    focusRoomId: "",
    previewLoading: false,
    previewError: "",
    layoutReadOnly: false,
    spacePanelVisible: false,
    structureSnapshotId: "",
    canUndo: false,
    canRedo: false,
  },

  // 结构快照原始数据(实例属性,不进 data):家具叠加层与结构层共用同一映射
  structureSnapshot: null as StructureSnapshot | null,
  // 布局数据与常驻编辑态(实例属性):家具默认可拖,松手自动保存
  layoutData: null as StructureLayout | null,
  layoutRevision: 0,
  stageScale: 0,
  editRoomsState: [] as EditRoomState[],
  layoutDirty: false,
  // 保存接口支持增量覆盖：只记录本轮真正改动的 room/slot，服务端合并完整三维布局。
  layoutDirtyItems: new Map<string, Set<string>>() as DirtyLayoutItems,
  // 后端权威校验失败后保留具体家具高亮，下一次编辑或保存成功时清除。
  serverInvalidFurnitureIds: new Set<string>(),
  // GET 部分成功时 PUT 仍要求整户成功；锁定编辑，避免拖动后必然产生 422。
  layoutEditingLocked: false,
  layoutEditGeneration: 0,
  savingLayout: false,
  pendingSave: false,
  // 自动保存只允许一个串行 worker；渲染入口会等待该 Promise，避免 PUT 尚未完成
  // 就跳到效果页并读取到旧布局。
  layoutSavePromise: null as Promise<boolean> | null,
  layoutPresentationToken: 0,
  previewArtifactGeneration: 0,
  // preview-artifact 与真实 GLB 是连续两段加载；只有当前批次两段都结束才收起 3D 遮罩。
  threePreviewArtifactsPending: false,
  threeFurnitureExpectedTotal: 0,
  threeFurnitureExpectedLoadKey: 0,
  threeFurnitureLoadSequence: 0,
  threeFurnitureProgressTarget: 0,
  threeFurnitureProgressTimer: null as ReturnType<typeof setTimeout> | null,
  threePreviewSourceScope: "",
  threePreviewSourcesByReuseKey: new Map<string, PreviewLodSource>(),
  threePreviewSourcesBySlot: new Map<string, PreviewLodSource>(),
  furnitureUndoStack: [] as EditRoomState[][],
  furnitureRedoStack: [] as EditRoomState[][],
  furnitureDragSnapshot: null as EditRoomState[] | null,
  furnitureDragMoved: false,
  // 拖拽渲染采用 latest-only：视图层最多保留一个在途 setData，其间的 move 只覆盖最新坐标。
  furnitureDragRenderActiveId: "",
  furnitureDragRenderInFlight: false,
  furnitureDragRenderQueued: false,
  navigationPending: false,
  // 打开效果页的代次；离页、重新显示后，旧保存和路由回调不能恢复或跳转新状态。
  renderEntryGeneration: 0,
  pageAlive: false,
  threePreviewResumeNeeded: false,

  onLoad() {
    this.pageAlive = true;
    const plan = getSelectedPlan();
    const style = getSelectedStyleTemplate();

    if (!plan) {
      this.setData({ errorMessage: "请先选择户型" });
      return;
    }

    if (!style) {
      this.setData({ errorMessage: "请先选择装修风格" });
      return;
    }

    this.setData({
      errorMessage: "",
      layoutDecorStyle: toLayoutDecorStyle(style.code),
      plan,
      style,
    });
    void this.loadLayout(plan);
    // 双轨开关:进页时异步刷新缓存,跳转效果图页时按缓存选 3D/2D 链路
  },

  onUnload() {
    this.renderEntryGeneration += 1;
    this.pageAlive = false;
    this.navigationPending = false;
    this.furnitureDragRenderActiveId = "";
    this.furnitureDragRenderQueued = false;
    // 使离页后完成的 preview-artifact 失效，避免异步回写已销毁页面。
    this.layoutPresentationToken += 1;
    this.previewArtifactGeneration += 1;
    this.threePreviewArtifactsPending = false;
    this.threeFurnitureExpectedTotal = 0;
    this.threeFurnitureExpectedLoadKey = 0;
    this.resetThreeFurnitureProgress(0);
    this.threePreviewSourceScope = "";
    this.threePreviewSourcesByReuseKey.clear();
    this.threePreviewSourcesBySlot.clear();
  },

  onHide() {
    this.renderEntryGeneration += 1;
    // navigateTo 后仍保留保存 worker，只暂停预览；不能用 pageAlive=false 丢掉布局保存。
    this.setData({ pageVisible: false });
    this.threePreviewResumeNeeded = Boolean(this.layoutData);
    this.previewArtifactGeneration += 1;
    this.threePreviewArtifactsPending = false;
    this.threeFurnitureExpectedLoadKey = 0;
    this.resetThreeFurnitureProgress(this.data.threeFurnitureProgress);
    this.threePreviewSourceScope = "";
    this.threePreviewSourcesByReuseKey.clear();
    this.threePreviewSourcesBySlot.clear();
  },

  onShow() {
    this.pageAlive = true;
    this.renderEntryGeneration += 1;
    this.navigationPending = false;
    // navigateTo 成功后本页仍在页面栈中；仅在重新显示时允许下一次跳转。
    this.setData({ pageVisible: true, creating: false, navigating: false, renderEntryFailed: false });

    const plan = this.data.plan;
    if (!plan) {
      return;
    }
    // 几何布局与风格无关(求解器不吃风格),换风格仅重新绑定彩平材质,不重新求解。
    const style = getSelectedStyleTemplate();
    if (style && style.id !== this.data.style?.id) {
      this.setData({
        layoutDecorStyle: toLayoutDecorStyle(style.code),
        style,
      });
      this.setData({ previewStructure: this.buildStructureView() });
    }
    this.resumeThreePreviewIfNeeded();
  },

  resumeThreePreviewIfNeeded() {
    if (this.threePreviewResumeNeeded && this.layoutData) {
      this.threePreviewResumeNeeded = false;
      // 返回时继续展示本地未保存摆位，不以服务端旧坐标覆盖草稿。
      const draft = this.layoutDirty ? {
        ...this.layoutData,
        rooms: this.layoutData.rooms.map((room) => ({
          ...room,
          items: this.editRoomsState.find((edit) => edit.roomId === room.room_id)
            ?.items.map(toOverrideItem) ?? room.items,
        })),
      } : undefined;
      void this.loadThreePreviewFurniture(this.data.focusRoomId, draft);
    }
  },

  async loadLayout(plan: FloorPlanSearchResult) {
    this.layoutPresentationToken += 1;
    this.setData({
      errorMessage: "",
      layoutPresentation: "structure",
      loading: true,
      previewFurniture: [],
      rooms: [],
    });

    try {
      const selectedSnapshot = getSelectedStructureSnapshot(plan.plan_id);
      if (!selectedSnapshot) {
        throw new Error("当前流程缺少已确认的户型结构，请返回确认户型");
      }
      const structureSnapshot = await getStructureSnapshot(
        selectedSnapshot.structure_snapshot_id,
      );
      const overrides = getSelectedRoomNameOverrides();
      const preview = toLayoutPreview(structureSnapshot, overrides);

      if (preview.rooms.length === 0) {
        this.setData({
          errorMessage: "后端未返回可生成布局的空间数据",
          loading: false,
        });
        return;
      }

      // 结构层与户型确认页同一渲染(墙/门窗/飘窗符号),空间名应用用户命名
      this.structureSnapshot = structureSnapshot;
      this.setData({
        loading: false,
        previewStructure: this.buildStructureView(),
        // 鸟瞰 3D 结构数据(整屋墙体/门窗,与户型确认页 3D 同源);家具随布局到位再补
        threeSceneData: this.buildThreeSceneData(),
        rooms: preview.rooms,
        structureSnapshotId: structureSnapshot.id,
      });

      void this.loadGeometricPreview(structureSnapshot.id);
    } catch (error) {
      this.setData({
        errorMessage: getErrorMessage(error, "户型布局加载失败"),
        loading: false,
      });
    }
  },

  // 结构层视图:应用用户空间命名 + 当前聚焦空间
  buildStructureView(layout?: StructureLayout | null): ConfirmStructure | null {
    if (!this.structureSnapshot) {
      return null;
    }

    const resolvedLayout = layout === undefined ? this.layoutData : layout;
    const structure = toConfirmStructure(
      this.structureSnapshot,
      this.data.focusRoomId,
      resolvedLayout ?? undefined,
    );
    const nameById = new Map(
      getSelectedRoomNameOverrides().map((item) => [item.room_id, item.name]),
    );
    structure.rooms = structure.rooms.map((room) => {
      const name = nameById.get(room.id);
      return name ? { ...room, name } : room;
    });
    structure.rooms = withNumberedRoomNames(structure.rooms);
    structure.rooms = applyRoomMaterialProfile(structure.rooms, this.data.layoutDecorStyle);
    return structure;
  },

  // 家具层视图:当前布局(或编辑态)按聚焦空间渲染；平面图用品类固定 PNG,不绘制 plan_2d
  buildFurnitureView(): PlanFurniture[] {
    if (!this.structureSnapshot || !this.layoutData) {
      return [];
    }
    return toFurnitureOverlay(
      this.structureSnapshot,
      this.layoutData,
      undefined,
      this.data.focusRoomId,
    );
  },

  resetThreeFurnitureProgress(progress: number): number {
    if (this.threeFurnitureProgressTimer !== null) {
      clearTimeout(this.threeFurnitureProgressTimer);
      this.threeFurnitureProgressTimer = null;
    }
    const normalized = Math.max(0, Math.min(100, Math.round(progress) || 0));
    this.threeFurnitureProgressTarget = normalized;
    return normalized;
  },

  advanceThreeFurnitureProgress(targetProgress: number) {
    const normalized = Math.max(
      0,
      Math.min(100, Math.round(targetProgress) || 0),
    );
    this.threeFurnitureProgressTarget = Math.max(
      this.threeFurnitureProgressTarget,
      normalized,
    );
    if (
      this.threeFurnitureProgressTimer !== null
      || this.data.threeFurnitureProgress >= this.threeFurnitureProgressTarget
    ) {
      return;
    }
    const tick = () => {
      this.threeFurnitureProgressTimer = null;
      if (!this.pageAlive || !this.data.pageVisible) {
        return;
      }
      const next = nextLayoutFurnitureDisplayProgress(
        this.data.threeFurnitureProgress,
        this.threeFurnitureProgressTarget,
      );
      if (next > this.data.threeFurnitureProgress) {
        this.setData({ threeFurnitureProgress: next });
      }
      if (next < this.threeFurnitureProgressTarget) {
        this.threeFurnitureProgressTimer = setTimeout(tick, 80);
      }
    };
    this.threeFurnitureProgressTimer = setTimeout(tick, 80);
  },

  commitThreePreviewFurniture(
    baseFurniture: ThreeFurnitureItem[],
    lodSources: Map<string, PreviewLodSource>,
  ) {
    const finalFurniture = applyPreviewLodToFurniture(baseFurniture, lodSources);
    const expectedTotal = finalFurniture.filter((item) => Boolean(item.modelUrl)).length;
    const artifactsWerePending = this.threePreviewArtifactsPending;
    const finalLoadKey = this.threeFurnitureLoadSequence + 1;
    const modelStartProgress = expectedTotal === 0
      ? 100
      : layoutFurnitureLoadProgressPercent({
        artifactDone: true,
        artifactsLoaded: 1,
        artifactsTotal: 1,
        modelsLoaded: 0,
        modelsTotal: expectedTotal,
      });
    this.threeFurnitureLoadSequence = finalLoadKey;
    this.threePreviewArtifactsPending = false;
    this.threeFurnitureExpectedTotal = expectedTotal;
    this.threeFurnitureExpectedLoadKey = finalLoadKey;
    const displayedProgress = artifactsWerePending && expectedTotal > 0
      ? this.data.threeFurnitureProgress
      : this.resetThreeFurnitureProgress(modelStartProgress);
    this.setData({
      threeFurniture: finalFurniture,
      threeFurnitureLoaded: 0,
      threeFurnitureLoading: expectedTotal > 0,
      threeFurnitureLoadKey: finalLoadKey,
      threeFurnitureProgress: displayedProgress,
      threeFurnitureTotal: expectedTotal,
    });
    if (artifactsWerePending && expectedTotal > 0) {
      this.advanceThreeFurnitureProgress(modelStartProgress);
    }
  },

  /** 鸟瞰 3D：artifact 保留为 3D 真源，相同资产版本/家具语义只请求一个代表房间。 */
  async loadThreePreviewFurniture(focusRoomId: string, draftLayout?: StructureLayout): Promise<void> {
    if (!this.pageAlive || !this.data.pageVisible || this.data.creating) {
      this.threePreviewResumeNeeded = true;
      return;
    }
    const snapshotId = this.data.structureSnapshotId;
    const layout = draftLayout ?? this.layoutData;
    if (!snapshotId || !layout) {
      return;
    }
    const generation = this.previewArtifactGeneration + 1;
    this.previewArtifactGeneration = generation;
    const rooms = layout.rooms.filter((room) =>
      !isAcRoomName(room.room_label)
      && (!focusRoomId || room.room_id === focusRoomId),
    );
    const roomIds = rooms.map((room) => room.room_id);
    const baseFurniture = toThreeFurnitureItems(layout, focusRoomId || undefined);
    const sourceScope = layoutPreviewSourceScope(snapshotId, layout);
    if (sourceScope !== this.threePreviewSourceScope) {
      this.threePreviewSourceScope = sourceScope;
      this.threePreviewSourcesByReuseKey.clear();
      this.threePreviewSourcesBySlot = getLayoutPreviewSources(snapshotId, layout);
    }

    const hasBindingIndex = Array.isArray(layout.asset_bindings)
      && layout.asset_bindings.length > 0;
    const bindingsBySlot = layoutBindingsBySlot(layout.asset_bindings);
    const itemNameBySlot = new Map<string, string>();
    const lodSources = new Map<string, PreviewLodSource>();
    const candidates = rooms.map((room) => {
      let requiresExactRoom = !hasBindingIndex;
      const reuseKeys = new Set<string>();
      for (const item of room.items) {
        itemNameBySlot.set(item.slot_id, item.name);
        const cachedBySlot = this.threePreviewSourcesBySlot.get(item.slot_id);
        if (cachedBySlot && furnitureAllowsLodCategory(
          item.name,
          cachedBySlot.semanticCategory,
        )) {
          lodSources.set(item.slot_id, cachedBySlot);
          continue;
        }
        if (!hasBindingIndex) {
          continue;
        }
        const binding = bindingsBySlot.get(item.slot_id);
        if (!binding) {
          requiresExactRoom = true;
          continue;
        }
        if (binding.status !== "resolved") {
          continue;
        }
        const reuseKey = previewLodReuseKey(binding, item.name);
        if (!reuseKey) {
          requiresExactRoom = true;
          continue;
        }
        const cachedByAsset = this.threePreviewSourcesByReuseKey.get(reuseKey);
        if (cachedByAsset && furnitureAllowsLodCategory(
          item.name,
          cachedByAsset.semanticCategory,
        )) {
          lodSources.set(item.slot_id, cachedByAsset);
        } else {
          reuseKeys.add(reuseKey);
        }
      }
      return {
        requiresExactRoom,
        reuseKeys: [...reuseKeys],
        roomId: room.room_id,
      };
    });
    const initialRoomIds = selectPreviewArtifactRoomIds(candidates);

    if (initialRoomIds.length === 0) {
      rememberLayoutPreviewSources(snapshotId, layout, lodSources);
      this.commitThreePreviewFurniture(baseFurniture, lodSources);
      return;
    }

    const resetLoadKey = this.threeFurnitureLoadSequence + 1;
    const artifactStartProgress = this.resetThreeFurnitureProgress(
      layoutFurnitureLoadProgressPercent({
        artifactDone: false,
        artifactsLoaded: 0,
        artifactsTotal: initialRoomIds.length,
        modelsLoaded: 0,
        modelsTotal: 0,
      }),
    );
    this.threeFurnitureLoadSequence = resetLoadKey;
    this.threePreviewArtifactsPending = true;
    this.threeFurnitureExpectedTotal = 0;
    this.threeFurnitureExpectedLoadKey = 0;
    this.setData({
      // 资源准备阶段不向组件传入无 URL 的家具，避免额外产生一次 total=0 的伪加载批次。
      threeFurniture: [],
      threeFurnitureLoadKey: resetLoadKey,
      threeFurnitureLoaded: 0,
      threeFurnitureLoading: true,
      threeFurnitureProgress: artifactStartProgress,
      threeFurnitureTotal: 0,
    });

    const mergeArtifact = (
      artifact: Awaited<ReturnType<typeof postRoomPreviewArtifact>>,
    ) => {
      for (const [slotId, source] of previewLodSourcesBySlot(artifact)) {
        lodSources.set(slotId, source);
        this.threePreviewSourcesBySlot.set(slotId, source);
      }
      for (const [reuseKey, source] of reusablePreviewLodSourcesByKey(
        artifact,
        bindingsBySlot,
        itemNameBySlot,
      )) {
        this.threePreviewSourcesByReuseKey.set(reuseKey, source);
      }
      rememberLayoutPreviewSources(snapshotId, layout, lodSources);
    };

    const fetchArtifacts = async (
      requestedRoomIds: readonly string[],
      progressStart: number,
      progressEnd: number,
    ) => {
      let batchLoaded = 0;
      await forEachPreviewArtifactRoom(requestedRoomIds, async (roomId) => {
        if (this.previewArtifactGeneration !== generation) {
          return;
        }
        try {
          const artifact = await postRoomPreviewArtifact(snapshotId, roomId, layout.dependency_hash);
          if (this.previewArtifactGeneration !== generation) {
            return;
          }
          mergeArtifact(artifact);
        } catch (error) {
          if (this.previewArtifactGeneration !== generation) {
            return;
          }
          console.warn(
            `[layout-confirm] preview-artifact 不可用，该房跳过家具模型: ${roomId}`,
            error,
          );
        } finally {
          if (this.previewArtifactGeneration === generation) {
            batchLoaded += 1;
            this.advanceThreeFurnitureProgress(layoutFurnitureLoadProgressPercent({
              artifactDone: false,
              artifactEndPercent: progressEnd,
              artifactStartPercent: progressStart,
              artifactsLoaded: batchLoaded,
              artifactsTotal: requestedRoomIds.length,
              modelsLoaded: 0,
              modelsTotal: 0,
            }));
          }
        }
      });
    };

    // 可能需要第二轮精确回退时，为回退请求预留 15%～19% 的可见进度。
    const initialArtifactProgressEnd = initialRoomIds.length < roomIds.length ? 15 : 19;
    await fetchArtifacts(initialRoomIds, 8, initialArtifactProgressEnd);
    if (this.previewArtifactGeneration !== generation) {
      return;
    }

    const applyReusableSources = () => {
      for (const [slotId, itemName] of itemNameBySlot) {
        if (lodSources.has(slotId)) {
          continue;
        }
        const reuseKey = previewLodReuseKey(bindingsBySlot.get(slotId), itemName);
        const source = reuseKey
          ? this.threePreviewSourcesByReuseKey.get(reuseKey)
          : undefined;
        if (source && furnitureAllowsLodCategory(itemName, source.semanticCategory)) {
          lodSources.set(slotId, source);
        }
      }
    };
    applyReusableSources();

    // 代表房间绑定变更/缺 LOD 时，只对仍缺模型的房间做精确回退。
    const attemptedRoomIds = new Set(initialRoomIds);
    const fallbackRoomIds = rooms
      .filter((room) => !attemptedRoomIds.has(room.room_id))
      .filter((room) => room.items.some((item) => {
        const source = lodSources.get(item.slot_id);
        if (source && furnitureAllowsLodCategory(item.name, source.semanticCategory)) {
          return false;
        }
        const binding = bindingsBySlot.get(item.slot_id);
        return !binding || binding.status === "resolved";
      }))
      .map((room) => room.room_id);
    if (fallbackRoomIds.length > 0) {
      await fetchArtifacts(fallbackRoomIds, initialArtifactProgressEnd, 19);
      if (this.previewArtifactGeneration !== generation) {
        return;
      }
      applyReusableSources();
    }
    this.advanceThreeFurnitureProgress(19);

    // artifact 请求只更新进度，不把部分 LOD 提前注入 WebGL。否则某个房间先返回时，
    // 组件会把这一小批当作完整模型批次揭开，原生 Canvas 又会压住进度卡片。
    // 本轮代表/回退请求完成后统一生成唯一最终批次，加载计数与可见内容保持同一口径。
    rememberLayoutPreviewSources(snapshotId, layout, lodSources);
    this.commitThreePreviewFurniture(baseFurniture, lodSources);
  },

  // 鸟瞰 3D 场景:聚焦单空间时只渲染该空间(与 2D 聚焦同口径),空 id = 全屋
  buildThreeSceneData(): ThreeSceneData | null {
    if (!this.structureSnapshot) {
      return null;
    }
    return toThreeSceneData(this.structureSnapshot, this.data.focusRoomId || undefined);
  },

  // 构建常驻编辑态:布局加载即可自由拖动家具(无显式编辑模式)
  buildEditState(layout: StructureLayout) {
    this.editRoomsState = toEditRooms(layout, this.structureSnapshot);
    this.layoutDirty = false;
    this.layoutDirtyItems.clear();
    this.serverInvalidFurnitureIds.clear();
    this.layoutEditGeneration = 0;
    this.furnitureUndoStack = [];
    this.furnitureRedoStack = [];
    this.furnitureDragSnapshot = null;
    this.furnitureDragMoved = false;
    this.furnitureDragRenderActiveId = "";
    this.furnitureDragRenderQueued = false;
    this.syncFurnitureHistoryFlags();
  },

  syncFurnitureHistoryFlags() {
    const canUndo = !this.layoutEditingLocked && this.furnitureUndoStack.length > 0;
    const canRedo = !this.layoutEditingLocked && this.furnitureRedoStack.length > 0;
    if (canUndo !== this.data.canUndo || canRedo !== this.data.canRedo) {
      this.setData({ canUndo, canRedo });
    }
  },

  // 编辑态 → 临时布局 → 家具叠加层(出界红框)
  refreshEditOverlay() {
    if (!this.structureSnapshot || !this.layoutData) {
      return;
    }

    const invalidIds = [...this.serverInvalidFurnitureIds];
    const rooms = this.editRoomsState.map((room) => {
      const sourceRoom = this.layoutData?.rooms.find((item) => item.room_id === room.roomId);
      for (const violation of validateFurniture(
        room.items,
        room.polygonLocal,
        room.wallsLocal,
      )) {
        invalidIds.push(`${room.roomId}-${violation.slotId}`);
      }
      return {
        items: room.items.map(toOverrideItem),
        origin_world_x: room.originX,
        origin_world_y: room.originY,
        polygon: room.polygonLocal.map((p) => [p.x, p.y]),
        room_id: room.roomId,
        room_label: room.label,
        skipped: [],
        actual_coverage: sourceRoom?.actual_coverage ?? 0,
        target_coverage: sourceRoom?.target_coverage ?? 0,
        quality_warnings: sourceRoom?.quality_warnings ?? [],
      };
    });
    const draftLayout = { ...this.layoutData, rooms } as StructureLayout;
    this.setData({
      previewFurniture: toFurnitureOverlay(
        this.structureSnapshot,
        draftLayout,
        invalidIds,
        this.data.focusRoomId,
      ),
    });
  },

  resolveFurnitureDragTarget(id: string): {
    item: EditableFurniture;
    room: EditRoomState;
  } | null {
    const room = this.editRoomsState.find((candidate) =>
      id.startsWith(`${candidate.roomId}-`),
    );
    if (!room) {
      return null;
    }
    const slotId = id.slice(room.roomId.length + 1);
    const item = room.items.find((candidate) => candidate.slotId === slotId);
    return item ? { item, room } : null;
  },

  markFurnitureDirty(roomId: string, slotId: string) {
    const slotIds = this.layoutDirtyItems.get(roomId) ?? new Set<string>();
    slotIds.add(slotId);
    this.layoutDirtyItems.set(roomId, slotIds);
    this.layoutDirty = true;
  },

  presentLayoutValidationError(error: ApiError) {
    const violations = layoutValidationViolations(error);
    this.serverInvalidFurnitureIds.clear();
    let firstTarget: {
      item: EditableFurniture;
      room: EditRoomState;
      violation: LayoutValidationViolation;
    } | null = null;
    for (const violation of violations) {
      const room = this.editRoomsState.find((candidate) =>
        candidate.items.some((item) => item.slotId === violation.slot_id),
      );
      const item = room?.items.find((candidate) => candidate.slotId === violation.slot_id);
      if (!room || !item) continue;
      this.serverInvalidFurnitureIds.add(`${room.roomId}-${item.slotId}`);
      firstTarget ??= { item, room, violation };
    }
    if (firstTarget) {
      this.focusLayoutRoom(firstTarget.room.roomId);
    } else {
      this.refreshEditOverlay();
    }
    wx.showToast({
      icon: "none",
      title: firstTarget
        ? `${firstTarget.room.label}·${firstTarget.item.name}：${firstTarget.violation.message}`
        : "布局存在冲突，请在3D中检查位置、支撑和净空",
      duration: 3000,
    });
  },

  // touchmove 联合重算当前房间，只提交显示有变化的家具字段；每次等待上一次
  // setData 落到视图层再发送最新坐标，避免关联倍率不同步或松手后回放旧帧。
  queueFurnitureDragRender(id: string) {
    this.furnitureDragRenderActiveId = id;
    this.furnitureDragRenderQueued = true;
    this.flushFurnitureDragRender();
  },

  flushFurnitureDragRender() {
    if (
      !this.pageAlive ||
      this.furnitureDragRenderInFlight ||
      !this.furnitureDragRenderQueued ||
      !this.furnitureDragRenderActiveId ||
      !this.structureSnapshot
    ) {
      return;
    }
    const id = this.furnitureDragRenderActiveId;
    const target = this.resolveFurnitureDragTarget(id);
    if (!target || !this.data.previewFurniture.some(item => item.id === id)) {
      this.furnitureDragRenderQueued = false;
      return;
    }
    const invalidIds = validateFurniture(
      target.room.items,
      target.room.polygonLocal,
      target.room.wallsLocal,
    ).map(violation => `${target.room.roomId}-${violation.slotId}`);
    const overlays = toFurnitureOverlayRoom(this.structureSnapshot, {
      focusRoomId: this.data.focusRoomId || undefined,
      invalidIds,
      originX: target.room.originX,
      originY: target.room.originY,
      roomId: target.room.roomId,
      roomLabel: target.room.label,
      displayContext: {
        polygon: target.room.polygonLocal,
        items: target.room.items.map(toOverrideItem),
        walls: target.room.wallsLocal,
      },
    });
    const indices = new Map(this.data.previewFurniture.map((item, index) => [item.id, index]));
    const patch: Record<string, string | number | boolean> = {};
    for (const overlay of overlays) {
      const index = indices.get(overlay.id);
      if (index === undefined) continue;
      const previous = this.data.previewFurniture[index];
      for (const field of ["invalid", "styleText", "detailSizeRpx"] as const) {
        if (previous[field] !== overlay[field]) patch[`previewFurniture[${index}].${field}`] = overlay[field];
      }
    }

    this.furnitureDragRenderQueued = false;
    if (!Object.keys(patch).length) return;
    this.furnitureDragRenderInFlight = true;
    this.setData(patch, () => {
      this.furnitureDragRenderInFlight = false;
      if (
        this.pageAlive &&
        this.furnitureDragRenderQueued &&
        this.furnitureDragRenderActiveId
      ) {
        this.flushFurnitureDragRender();
      }
    });
  },

  // 组件家具拖拽回调:舞台位移 → 世界毫米(等比缩放,屏幕 y 与世界 y 相反);
  // 松手自动贴墙并静默保存,失败才提示
  handleFurnitureDrag(event: {
    detail: { id: string; phase: "start" | "move" | "end"; stageDx: number; stageDy: number };
  }) {
    const { id, phase, stageDx, stageDy } = event.detail;
    if (this.layoutEditingLocked || !this.stageScale || this.editRoomsState.length === 0) {
      if (phase === "end") {
        this.furnitureDragMoved = false;
        this.furnitureDragRenderActiveId = "";
        this.furnitureDragRenderQueued = false;
        this.furnitureDragSnapshot = null;
      }
      return;
    }

    if (phase === "start") {
      this.furnitureDragSnapshot = cloneEditRooms(this.editRoomsState);
      this.furnitureDragMoved = false;
      this.furnitureDragRenderActiveId = id;
      this.furnitureDragRenderQueued = false;
      this.serverInvalidFurnitureIds.clear();
      return;
    }

    const target = this.resolveFurnitureDragTarget(id);
    if (!target) {
      if (phase === "end") {
        this.furnitureDragMoved = false;
        this.furnitureDragRenderActiveId = "";
        this.furnitureDragRenderQueued = false;
        this.furnitureDragSnapshot = null;
      }
      return;
    }
    const { item, room } = target;

    if (phase === "move") {
      if (stageDx === 0 && stageDy === 0) {
        return;
      }
      this.furnitureDragMoved = true;
      item.xMm += stageDx / this.stageScale;
      item.yMm -= stageDy / this.stageScale;
      this.markFurnitureDirty(room.roomId, item.slotId);
      this.layoutEditGeneration += 1;
      this.queueFurnitureDragRender(id);
    } else {
      // touchend.changedTouches 可能比最后一帧 touchmove 更新，补上尾段位移，避免落点偏离手指。
      if (stageDx !== 0 || stageDy !== 0) {
        item.xMm += stageDx / this.stageScale;
        item.yMm -= stageDy / this.stageScale;
        this.markFurnitureDirty(room.roomId, item.slotId);
        this.layoutEditGeneration += 1;
        this.furnitureDragMoved = true;
      }
      const dragMoved = this.furnitureDragMoved;
      this.furnitureDragMoved = false;
      this.furnitureDragRenderActiveId = "";
      this.furnitureDragRenderQueued = false;
      if (!dragMoved) {
        this.furnitureDragSnapshot = null;
        if (this.layoutDirty || this.pendingSave) {
          void this.autoSaveLayout();
        }
        return;
      }
      // 沙发、床、柜体及设备等靠墙家具统一吸附。中心点按真实墙厚落到
      // 墙体内表面，但只吸附 30cm 内的候选，避免松手后跨越房间跳到远墙。
      if (furnitureRequiresWallAttachment(item)) {
        const snapped = snapFurnitureAgainstWall(
          item,
          room.polygonLocal,
          room.openingsLocal,
          room.wallsLocal,
          FURNITURE_WALL_SNAP_THRESHOLD_MM,
        );
        if (snapped) {
          const poseChanged =
            item.xMm !== snapped.xMm ||
            item.yMm !== snapped.yMm ||
            item.orientationDeg !== snapped.orientationDeg;
          item.xMm = snapped.xMm;
          item.yMm = snapped.yMm;
          item.orientationDeg = snapped.orientationDeg;
          if (poseChanged) {
            this.markFurnitureDirty(room.roomId, item.slotId);
            this.layoutEditGeneration += 1;
          }
        }
      }
      if (
        this.furnitureDragSnapshot &&
        furnitureLayoutChanged(this.furnitureDragSnapshot, this.editRoomsState)
      ) {
        this.furnitureUndoStack.push(this.furnitureDragSnapshot);
        if (this.furnitureUndoStack.length > 30) {
          this.furnitureUndoStack.shift();
        }
        this.furnitureRedoStack = [];
        this.syncFurnitureHistoryFlags();
      }
      this.furnitureDragSnapshot = null;
      this.refreshEditOverlay();
      void this.autoSaveLayout();
    }
  },

  // 自动保存:同一 worker 串行清空保存期间产生的新改动。所有调用方共享同一个
  // Promise，渲染入口因此可以等待最后一次布局真正落库。
  async autoSaveLayout(): Promise<boolean> {
    const snapshotId = this.data.structureSnapshotId;

    if (this.layoutEditingLocked) {
      // 部分布局只读：清除任何过期草稿，渲染成功空间时不应被保存流程阻断。
      this.layoutDirty = false;
      this.layoutDirtyItems.clear();
      this.pendingSave = false;
      return true;
    }
    if (this.layoutSavePromise) {
      if (this.layoutDirty) {
        this.pendingSave = true;
      }
      const saved = await this.layoutSavePromise;
      if (!saved) {
        return false;
      }
      if (this.layoutDirty || this.pendingSave) {
        return this.furnitureDragRenderActiveId ? false : this.autoSaveLayout();
      }
      return true;
    }
    if (this.furnitureDragRenderActiveId) {
      this.pendingSave = this.pendingSave || this.layoutDirty;
      return false;
    }
    if (!snapshotId || !this.layoutDirty) {
      return !this.layoutDirty;
    }

    const savePromise = this.flushPendingLayoutSaves(snapshotId);
    this.layoutSavePromise = savePromise;
    try {
      return await savePromise;
    } finally {
      if (this.layoutSavePromise === savePromise) {
        this.layoutSavePromise = null;
      }
    }
  },

  async flushPendingLayoutSaves(snapshotId: string): Promise<boolean> {
    while (this.layoutDirty || this.pendingSave) {
      // 上一笔保存回包时用户可能已开始下一次拖动；等本次 touchend 再保存最终坐标，
      // 避免拖动过程中连续 PUT 和旧回包刷新争抢逻辑线程。
      if (this.furnitureDragRenderActiveId) {
        this.pendingSave = true;
        return true;
      }
      this.pendingSave = false;
      if (!this.layoutDirty) {
        continue;
      }
      if (!(await this.saveLayoutOnce(snapshotId))) {
        return false;
      }
    }
    return true;
  },

  // 422 布局违规提示后保留本地摆位待用户继续调整；409 拉最新布局刷新。
  async saveLayoutOnce(snapshotId: string): Promise<boolean> {
    if (!this.layoutData) return false;
    const savingItems = cloneDirtyLayoutItems(this.layoutDirtyItems);
    const rooms = this.editRoomsState.flatMap((room) => {
      const slotIds = savingItems.get(room.roomId);
      if (!slotIds?.size) return [];
      const items = room.items
        .filter((item) => slotIds.has(item.slotId))
        .map(toOverrideItem);
      return items.length ? [{ items, room_id: room.roomId }] : [];
    });
    if (!rooms.length) {
      this.layoutDirty = false;
      this.layoutDirtyItems.clear();
      return true;
    }
    this.savingLayout = true;
    const saveGeneration = this.layoutEditGeneration;
    this.layoutDirty = false;
    this.layoutDirtyItems.clear();
    try {
      const updated = await saveLayoutOverride(snapshotId, {
        expected_revision: this.layoutRevision,
        expected_ruleset_version: this.layoutData.ruleset_version,
        expected_structure_hash: this.layoutData.structure_hash,
        rooms,
      });
      this.layoutData = updated;
      this.layoutRevision = updated.layout_revision;
      this.serverInvalidFurnitureIds.clear();
      // 没有更新的本地编辑时，以服务端归一化后的尺寸和坐标刷新 2D；若保存
      // 期间又发生拖动，则保留该编辑，待本轮结束后继续保存。
      const canApplySavedLayout = this.layoutEditGeneration === saveGeneration;
      let shouldRefreshSavedFurniture = false;
      if (canApplySavedLayout) {
        const normalizedRooms = toEditRooms(updated, this.structureSnapshot);
        shouldRefreshSavedFurniture = furniturePresentationChanged(
          this.editRoomsState,
          normalizedRooms,
        );
        this.editRoomsState = normalizedRooms;
      }
      // 保存后的布局同步给鸟瞰 3D,切到 3D 时家具位置与 2D 一致(聚焦时只取该空间)
      // 保存期间若又开始拖动，等待下一轮保存，禁止旧回包刷新 2D/3D 干扰当前手势。
      if (this.pageAlive && canApplySavedLayout) {
        if (shouldRefreshSavedFurniture) {
          this.refreshEditOverlay();
        }
        void this.loadThreePreviewFurniture(this.data.focusRoomId);
      }
      return true;
    } catch (error) {
      mergeDirtyLayoutItems(this.layoutDirtyItems, savingItems);
      this.layoutDirty = this.layoutDirtyItems.size > 0;
      if (error instanceof ApiError && error.statusCode === 409) {
        // 版本冲突(其它端已保存新布局):拉取最新覆盖本地,避免反复冲突
        if (this.pageAlive) {
          wx.showToast({ icon: "none", title: "布局或规则已更新，正在刷新" });
          void this.loadGeometricPreview(snapshotId);
        }
        return false;
      }
      if (isLayoutSolverError(error)) {
        if (this.pageAlive) {
          wx.showToast({
            icon: "none",
            title: getErrorMessage(error, "家具布局生成失败,请稍后重试"),
            duration: 2600,
          });
        }
        return false;
      }
      if (error instanceof ApiError && error.statusCode === 422) {
        if (this.pageAlive) {
          this.presentLayoutValidationError(error);
        }
        return false;
      }
      if (this.pageAlive) {
        wx.showToast({
          icon: "none",
          title: getErrorMessage(error, "布局保存失败,请稍后重试"),
        });
      }
      return false;
    } finally {
      this.savingLayout = false;
    }
  },

  // 家具布局层(含用户拖拽覆盖),与结构层共用同一坐标映射叠加渲染
  async loadGeometricPreview(snapshotId: string) {
    const presentationToken = ++this.layoutPresentationToken;
    this.layoutEditingLocked = false;
    this.setData({
      layoutPresentation: "structure",
      layoutReadOnly: false,
      previewLoading: true,
      previewError: "",
      previewFurniture: [],
    });
    try {
      const layout = await getStructureLayout(snapshotId);
      if (presentationToken !== this.layoutPresentationToken) {
        return;
      }
      const layoutReadOnly = hasPartialLayoutFailures(layout.failed_rooms);
      this.layoutEditingLocked = layoutReadOnly;
      this.layoutData = layout;
      this.layoutRevision = layout.layout_revision;
      this.stageScale = this.structureSnapshot
        ? getSnapshotStageScale(this.structureSnapshot, this.data.focusRoomId) ?? 0
        : 0;
      this.buildEditState(layout);
      this.setData({
        layoutPresentation: "final",
        previewStructure: this.buildStructureView(),
        previewFurniture: this.buildFurnitureView(),
        layoutReadOnly,
        previewLoading: false,
      });
      showLayoutUpgradeNoticeOnce(layout);
      void this.loadThreePreviewFurniture(this.data.focusRoomId);
    } catch (error) {
      if (presentationToken !== this.layoutPresentationToken) {
        return;
      }
      this.layoutEditingLocked = false;
      this.setData({
        layoutReadOnly: false,
        previewError: getErrorMessage(error, "户型布局图加载失败"),
        previewLoading: false,
      });
    }
  },

  handlePreviewScaleChange(event: { detail: { scale: number } }) {
    this.setData({ previewScale: event.detail.scale });
  },

  handleFitCanvas() {
    this.setData({ previewScale: 1, threeScale: 1 });
    const viewer = this.selectComponent("#layoutPlanViewer") as
      | { resetViewport?: () => void }
      | null;
    viewer?.resetViewport?.();
    this.resetThreeOverviewViewport();
  },

  resetThreeOverviewViewport() {
    const viewer = this.selectComponent("#layoutThreeViewer") as
      | { resetOverviewViewport?: () => void }
      | null;
    viewer?.resetOverviewViewport?.();
  },

  applyFurnitureSnapshot(rooms: EditRoomState[]) {
    if (this.layoutEditingLocked) {
      return;
    }
    const changed = changedFurnitureSlots(this.editRoomsState, rooms);
    this.editRoomsState = cloneEditRooms(rooms);
    for (const item of changed) this.markFurnitureDirty(item.roomId, item.slotId);
    if (!changed.length) return;
    this.layoutEditGeneration += 1;
    this.refreshEditOverlay();
    this.syncFurnitureHistoryFlags();
    void this.autoSaveLayout();
  },

  handleUndoFurniture() {
    if (this.layoutEditingLocked || this.navigationPending) {
      return;
    }
    const previous = this.furnitureUndoStack.pop();
    if (!previous) {
      return;
    }
    this.furnitureRedoStack.push(cloneEditRooms(this.editRoomsState));
    this.applyFurnitureSnapshot(previous);
  },

  handleRedoFurniture() {
    if (this.layoutEditingLocked || this.navigationPending) {
      return;
    }
    const next = this.furnitureRedoStack.pop();
    if (!next) {
      return;
    }
    this.furnitureUndoStack.push(cloneEditRooms(this.editRoomsState));
    this.applyFurnitureSnapshot(next);
  },

  // 2D 布局图 / 鸟瞰 3D 切换。3D 为整屋浏览(拖拽旋转 + 捏合缩放),家具编辑仍在 2D
  async handleSwitchLayoutMode(event: WechatMiniprogram.TouchEvent) {
    if (this.navigationPending) return;
    const mode = String(event.currentTarget.dataset.mode ?? "2d") === "3d" ? "3d" : "2d";
    if (mode !== this.data.viewMode) {
      this.setData({ viewMode: mode }, () => {
        if (mode === "3d") this.resetThreeOverviewViewport();
      });
    }
    if (mode === "3d" && (this.layoutDirty || this.savingLayout)) {
      const saved = await this.autoSaveLayout();
      if (!saved && this.pageAlive && this.data.viewMode === "3d" && this.layoutData) {
        // 保存校验失败仍允许查看完整草稿，便于检查二维隐藏物品；绝不替换已保存数据。
        const draft = {
          ...this.layoutData,
          rooms: this.layoutData.rooms.map(room => ({
            ...room,
            items: this.editRoomsState.find(edit => edit.roomId === room.room_id)
              ?.items.map(toOverrideItem) ?? room.items,
          })),
        };
        wx.showToast({ icon: "none", title: "3D展示未保存调整，请检查冲突后返回2D调整" });
        void this.loadThreePreviewFurniture(this.data.focusRoomId, draft);
      }
    }
  },

  handleThreeScaleChange(event: { detail: { scale: number } }) {
    this.setData({ threeScale: event.detail.scale });
  },

  handleThreeFurnitureProgress(
    event: WechatMiniprogram.CustomEvent<{
      completed: number;
      failed: number;
      loaded: number;
      loadKey: number;
      percent: number;
      total: number;
    }>,
  ) {
    const total = Math.max(0, Math.floor(Number(event.detail.total) || 0));
    const loaded = Math.max(0, Math.min(total, Math.floor(Number(event.detail.loaded) || 0)));
    const failed = Math.max(0, Math.min(total, Math.floor(Number(event.detail.failed) || 0)));
    const completed = Math.max(
      0,
      Math.min(total, Math.floor(Number(event.detail.completed) || loaded + failed)),
    );
    const loadKey = Math.max(0, Math.floor(Number(event.detail.loadKey) || 0));
    if (!isCurrentLayoutFurnitureLoad({
      artifactsPending: this.threePreviewArtifactsPending,
      expectedLoadKey: this.threeFurnitureExpectedLoadKey,
      expectedTotal: this.threeFurnitureExpectedTotal,
      loadKey,
      total,
    })) {
      return;
    }
    const progressTarget = layoutFurnitureLoadProgressPercent({
      artifactDone: true,
      artifactsLoaded: 1,
      artifactsTotal: 1,
      modelsLoaded: completed,
      modelsTotal: total,
    });
    // settled 后因结构资源变化而重新加载属于新一轮可见周期，可从模型阶段起点重新显示；
    // 同一可见周期内的旧回调或内部重建不得让百分比倒退。
    const restartedAfterSettled = !this.data.threeFurnitureLoading
      && total > 0
      && completed === 0;
    const displayedProgress = restartedAfterSettled
      ? this.resetThreeFurnitureProgress(progressTarget)
      : this.data.threeFurnitureProgress;
    this.setData({
      threeFurnitureLoaded: loaded,
      // 地板贴图或结构资源到位会触发内部重建；当前批次重新从 0 加载时必须恢复遮罩。
      threeFurnitureLoading: total > 0,
      threeFurnitureProgress: displayedProgress,
      threeFurnitureTotal: total,
    });
    if (!restartedAfterSettled) {
      this.advanceThreeFurnitureProgress(progressTarget);
    }
  },

  handleThreeFurnitureSettled(
    event: WechatMiniprogram.CustomEvent<{
      failed?: number;
      loaded?: number;
      loadKey?: number;
      total?: number;
    }>,
  ) {
    const total = Math.max(0, Math.floor(Number(event.detail.total) || 0));
    const loaded = Math.max(0, Math.min(total, Math.floor(Number(event.detail.loaded) || 0)));
    const failed = Math.max(0, Math.floor(Number(event.detail.failed) || 0));
    const loadKey = Math.max(0, Math.floor(Number(event.detail.loadKey) || 0));
    if (!isCurrentLayoutFurnitureLoad({
      artifactsPending: this.threePreviewArtifactsPending,
      expectedLoadKey: this.threeFurnitureExpectedLoadKey,
      expectedTotal: this.threeFurnitureExpectedTotal,
      loadKey,
      total,
    })) {
      return;
    }
    const allSettled = didSettleAllLayoutFurnitureModels({ failed, loaded, total });
    const settledProgress = allSettled
      ? 100
      : layoutFurnitureLoadProgressPercent({
        artifactDone: true,
        artifactsLoaded: 1,
        artifactsTotal: 1,
        modelsLoaded: Math.min(total, loaded + failed),
        modelsTotal: total,
      });
    const displayedProgress = this.resetThreeFurnitureProgress(
      Math.max(this.data.threeFurnitureProgress, settledProgress),
    );
    this.setData({
      threeFurnitureLoaded: loaded,
      threeFurnitureLoading: false,
      threeFurnitureProgress: displayedProgress,
      threeFurnitureTotal: total,
    });
  },

  handleSwitchStyle() {
    if (this.navigationPending) {
      return;
    }
    this.navigationPending = true;
    this.setData({ navigating: true });
    wx.navigateBack({
      delta: 1,
      fail: () => {
        this.navigationPending = false;
        this.setData({
          errorMessage: "风格页面返回失败，请重试",
          navigating: false,
        });
      },
    });
  },

  handleToggleSpacePanel() {
    if (this.navigationPending) return;
    this.setData({ spacePanelVisible: !this.data.spacePanelVisible });
  },

  // 按空间查看:聚焦单空间(只显示该空间的结构与家具并放大),空 id = 回到全屋。
  // 面板保持展开便于连续切换对比,由右上角关闭按钮手动收起
  handleSelectSpace(event: WechatMiniprogram.TouchEvent) {
    if (this.navigationPending) return;
    const roomId = String(event.currentTarget.dataset.roomId ?? "");

    this.focusLayoutRoom(roomId);
  },

  focusLayoutRoom(roomId: string) {
    if (roomId !== this.data.focusRoomId) {
      this.setData({
        focusRoomId: roomId,
        previewScale: 1,
        threeScale: 1,
      });
    }
    this.stageScale = this.structureSnapshot
      ? getSnapshotStageScale(this.structureSnapshot, roomId) ?? 0
      : 0;
    this.setData({
      previewStructure: this.buildStructureView(),
      threeSceneData: this.buildThreeSceneData(),
    });
    this.refreshEditOverlay();
    void this.loadThreePreviewFurniture(roomId);
  },

  isRenderEntryCurrent(generation: number): boolean {
    return this.pageAlive && this.data.pageVisible && this.data.creating
      && generation === this.renderEntryGeneration;
  },

  restoreLayoutAfterRenderEntryFailure(generation: number, snapshotId: string, message = "") {
    if (!this.isRenderEntryCurrent(generation)) return;
    clearRenderSpaceHandoff(snapshotId);
    this.navigationPending = false;
    // 打开失败不写入替换整页的 errorMessage，保留编辑状态和当前视角供重试。
    this.setData({ creating: false, navigating: false, renderEntryFailed: true });
    this.resumeThreePreviewIfNeeded();
    if (message) wx.showToast({ icon: "none", title: message, duration: 2400 });
  },

  async handleCreateRenderJob() {
    const plan = this.data.plan;
    const style = this.data.style;
    const snapshotId = this.data.structureSnapshotId;

    if (
      !this.pageAlive || !this.data.pageVisible ||
      this.data.loading || this.furnitureDragRenderActiveId ||
      this.navigationPending ||
      this.data.previewLoading ||
      this.data.layoutPresentation !== "final" ||
      this.data.rooms.length === 0
    ) {
      return;
    }

    if (!plan || !style || !snapshotId) {
      this.setData({ errorMessage: "请先选择户型和风格" });
      return;
    }

    const generation = ++this.renderEntryGeneration;
    this.navigationPending = true;
    let failureMessage = "布局保存失败，请重试";
    try {
      // 先让视图层隐藏原生画布并绘制过渡页，再开始保存和路由准备。
      await new Promise<void>((resolve) => this.setData({
        creating: true, errorMessage: "", navigating: true, renderEntryFailed: false,
      }, resolve));
      if (!this.isRenderEntryCurrent(generation)) return;

      // 渲染前等待正在进行或排队中的所有布局保存；失败时阻断跳转。
      if (!(await this.autoSaveLayout())) {
        // 保存入口已显示具体失败原因；这里恢复布局和重试按钮，避免重复提示。
        this.restoreLayoutAfterRenderEntryFailure(generation, snapshotId);
        return;
      }

      // 自动保存期间可能返回、切到后台或开始另一轮打开，旧任务不得继续路由。
      if (!this.isRenderEntryCurrent(generation)) return;
      failureMessage = "效果页面打开失败，请重试";

      // 上一页已经持有服务端确认后的结构与布局。通过同运行时的一次性交接让效果页
      // 同步构建首屏，避免跳转后为相同数据再次展示整页等待态。
      if (
        this.structureSnapshot?.id === snapshotId
        && this.layoutData?.structure_snapshot_id === snapshotId
      ) {
        stageRenderSpaceHandoff({
          layout: this.layoutData,
          sourcePlanId: plan.plan_id,
          snapshotId,
          structure: this.structureSnapshot,
          styleId: style.id,
        });
      }

      // 逐空间渲染:进入效果页(plan/style 已存于 storage),用户在页内选空间逐个渲染。
      // 带上当前聚焦空间,效果页固定该视图,不在缩略图加载时跳房。
      const focusRoomId = this.data.focusRoomId;
      const roomQuery = focusRoomId
        ? `&roomId=${encodeURIComponent(focusRoomId)}`
        : "";
      wx.navigateTo({
        url: `/pkg-design/render-space/index?snapshotId=${encodeURIComponent(snapshotId)}${roomQuery}`,
        fail: () => {
          this.restoreLayoutAfterRenderEntryFailure(generation, snapshotId, failureMessage);
        },
      });
    } catch {
      this.restoreLayoutAfterRenderEntryFailure(generation, snapshotId, failureMessage);
    }
  },
});
