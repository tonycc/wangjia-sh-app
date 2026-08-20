import {
  SMART_HOME_STATUS,
  SMART_ROOMS,
  SMART_SCENES,
  type SmartDevice,
  type SmartRoom,
} from "../../data/smart-home";

interface RoomView extends SmartRoom {
  deviceCount: number;
  runningCount: number;
  summaryText: string;
}

function toRoomViews(rooms: SmartRoom[]): RoomView[] {
  return rooms.map((room) => {
    const deviceCount = room.devices.length;
    const runningCount = room.devices.filter((device) => device.on).length;
    return {
      ...room,
      deviceCount,
      runningCount,
      summaryText: `${deviceCount} 台设备 · ${runningCount} 台运行中`,
    };
  });
}

function catalogDevice(deviceId: string): SmartDevice | undefined {
  for (const room of SMART_ROOMS) {
    const found = room.devices.find((device) => device.id === deviceId);
    if (found) {
      return found;
    }
  }
  return undefined;
}

function toggleDevice(device: SmartDevice): SmartDevice {
  const nextOn = !device.on;
  const catalog = catalogDevice(device.id);
  if (nextOn) {
    return {
      ...device,
      on: true,
      stateText: catalog?.on ? catalog.stateText : "已开启",
      dimmerPercent: catalog?.dimmerPercent,
      dimmerText: catalog?.dimmerText,
    };
  }
  return {
    ...device,
    on: false,
    stateText: device.icon === "sensor" ? "撤防中" : "已关闭",
    dimmerPercent: undefined,
    dimmerText: undefined,
  };
}

function countDevices(rooms: SmartRoom[]): { total: number; running: number } {
  let total = 0;
  let running = 0;
  for (const room of rooms) {
    for (const device of room.devices) {
      total += 1;
      if (device.on) running += 1;
    }
  }
  return { total, running };
}

Page({
  data: {
    status: SMART_HOME_STATUS,
    scenes: SMART_SCENES,
    activeScene: "home",
    rooms: [] as RoomView[],
    deviceTotal: 0,
    deviceRunning: 0,
    sceneTotal: SMART_SCENES.length,
    statusBarHeight: 44,
  },

  onLoad() {
    const { statusBarHeight } = wx.getWindowInfo();
    const { total, running } = countDevices(SMART_ROOMS);
    this.setData({
      statusBarHeight,
      rooms: toRoomViews(SMART_ROOMS),
      deviceTotal: total,
      deviceRunning: running,
    });
  },

  onPullDownRefresh() {
    const { total, running } = countDevices(SMART_ROOMS);
    this.setData({
      rooms: toRoomViews(SMART_ROOMS),
      deviceTotal: total,
      deviceRunning: running,
    });
    wx.stopPullDownRefresh();
  },

  handleSceneTap(event: WechatMiniprogram.TouchEvent) {
    const key = String(event.currentTarget.dataset.key ?? "");
    if (!key) return;

    if (key === this.data.activeScene) {
      wx.showToast({ title: "场景已激活", icon: "none" });
      return;
    }

    this.setData({ activeScene: key });
    const scene = SMART_SCENES.find((item) => item.key === key);
    wx.showToast({ title: `已切换「${scene?.label ?? key}」`, icon: "none" });
  },

  handleDeviceToggle(event: WechatMiniprogram.TouchEvent) {
    const roomKey = String(event.currentTarget.dataset.room ?? "");
    const deviceId = String(event.currentTarget.dataset.id ?? "");
    if (!roomKey || !deviceId) return;

    const rooms = this.data.rooms.map((room) => {
      if (room.key !== roomKey) return room;
      return {
        ...room,
        devices: room.devices.map((device) =>
          device.id === deviceId ? toggleDevice(device) : device
        ),
      };
    });

    const { total, running } = countDevices(rooms);
    this.setData({
      rooms: toRoomViews(rooms),
      deviceTotal: total,
      deviceRunning: running,
    });
  },
});
