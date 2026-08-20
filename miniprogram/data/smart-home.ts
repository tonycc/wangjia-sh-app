export type SmartDeviceIcon = "light" | "curtain" | "ac" | "humidifier" | "sensor";

export interface SmartDevice {
  id: string;
  name: string;
  icon: SmartDeviceIcon;
  on: boolean;
  stateText: string;
  dimmerPercent?: number;
  dimmerText?: string;
}

export interface SmartRoom {
  key: string;
  name: string;
  devices: SmartDevice[];
}

export interface SmartScene {
  key: string;
  label: string;
  icon: "home" | "shield" | "movie" | "sleep";
}

export const SMART_HOME_STATUS = {
  hubOnline: true,
  homeName: "我的家",
  temperatureText: "客厅 26℃",
  humidityText: "湿度 48%",
};

export const SMART_SCENES: SmartScene[] = [
  { key: "home", label: "回家", icon: "home" },
  { key: "away", label: "离家布防", icon: "shield" },
  { key: "movie", label: "观影", icon: "movie" },
  { key: "sleep", label: "睡眠", icon: "sleep" },
];

export const SMART_ROOMS: SmartRoom[] = [
  {
    key: "living",
    name: "客厅",
    devices: [
      {
        id: "dev-light-living",
        name: "客厅主灯",
        icon: "light",
        on: true,
        stateText: "已开启",
        dimmerPercent: 65,
        dimmerText: "亮度 65% · 色温 4000K",
      },
      {
        id: "dev-curtain-living",
        name: "电动窗帘",
        icon: "curtain",
        on: true,
        stateText: "已开启 · 开度 80%",
      },
      {
        id: "dev-ac-living",
        name: "空调",
        icon: "ac",
        on: true,
        stateText: "制冷 26℃ · 中风速",
      },
      {
        id: "dev-humidifier-living",
        name: "加湿器",
        icon: "humidifier",
        on: false,
        stateText: "已关闭",
      },
    ],
  },
  {
    key: "bedroom",
    name: "主卧",
    devices: [
      {
        id: "dev-light-bedroom",
        name: "床头灯",
        icon: "light",
        on: true,
        stateText: "夜灯模式 · 亮度 20%",
      },
      {
        id: "dev-sensor-bedroom",
        name: "门窗传感器",
        icon: "sensor",
        on: false,
        stateText: "撤防中",
      },
    ],
  },
];
