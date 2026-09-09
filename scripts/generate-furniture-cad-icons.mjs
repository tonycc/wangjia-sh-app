import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const outputDirectory = join(
  process.cwd(),
  "miniprogram/pkg-design/assets/furniture-cad",
);

const palette = {
  accent: "#e6e9e6",
  detail: "#a9afab",
  fill: "#fafbf9",
  ink: "#777e79",
  soft: "#f0f2ef",
};

function number(value) {
  return Number(value.toFixed(2));
}

function geometry(width, height) {
  const x = (value) => number((width * value) / 100);
  const y = (value) => number((height * value) / 100);
  const radius = (value) => number((Math.min(width, height) * value) / 100);
  return {
    circle(cx, cy, r, className = "detail") {
      return `<circle class="${className}" cx="${x(cx)}" cy="${y(cy)}" r="${radius(r)}"/>`;
    },
    ellipse(cx, cy, rx, ry, className = "outline") {
      return `<ellipse class="${className}" cx="${x(cx)}" cy="${y(cy)}" rx="${x(rx)}" ry="${y(ry)}"/>`;
    },
    line(x1, y1, x2, y2, className = "detail") {
      return `<line class="${className}" x1="${x(x1)}" y1="${y(y1)}" x2="${x(x2)}" y2="${y(y2)}"/>`;
    },
    path(points, className = "detail", close = false) {
      const commands = points.map(([px, py], index) => (
        `${index === 0 ? "M" : "L"}${x(px)} ${y(py)}`
      ));
      return `<path class="${className}" d="${commands.join(" ")}${close ? " Z" : ""}"/>`;
    },
    rect(left, top, boxWidth, boxHeight, corner = 0, className = "outline") {
      return `<rect class="${className}" x="${x(left)}" y="${y(top)}" width="${x(boxWidth)}" height="${y(boxHeight)}" rx="${radius(corner)}"/>`;
    },
  };
}

function sofa(g) {
  return [
    // 后沿从画布边界起画；求解器将这一侧贴墙，图标不能再自带透明留白。
    g.rect(2, 0, 96, 99, 6),
    g.rect(8, 0, 84, 26, 4, "accent"),
    g.rect(8, 28, 84, 62, 4, "soft"),
    g.rect(2, 18, 9, 68, 5, "accent"),
    g.rect(89, 18, 9, 68, 5, "accent"),
    g.line(36, 28, 36, 90),
    g.line(64, 28, 64, 90),
    g.rect(18, 46, 16, 23, 3, "detail-fill"),
    g.rect(66, 46, 16, 23, 3, "detail-fill"),
  ].join("");
}

function coffeeTable(g) {
  return [
    g.ellipse(50, 50, 47, 43),
    g.ellipse(50, 50, 37, 32, "soft"),
    g.circle(50, 50, 7),
  ].join("");
}

function tvCabinet(g) {
  return [
    g.rect(2, 8, 96, 84, 4),
    g.line(2, 62, 98, 62),
    g.line(34, 8, 34, 92),
    g.line(66, 8, 66, 92),
    g.circle(29, 48, 2),
    g.circle(71, 48, 2),
  ].join("");
}

function bed(g) {
  return [
    // 床头端必须从画布边界起画；求解器把该边贴到床头墙，SVG 不能再叠加留白。
    g.rect(3, 0, 94, 99, 4),
    g.rect(8, 8, 84, 87, 3, "soft"),
    g.rect(3, 0, 94, 13, 3, "accent"),
    g.rect(11, 15, 37, 22, 4, "detail-fill"),
    g.rect(52, 15, 37, 22, 4, "detail-fill"),
    g.line(8, 42, 92, 42),
    g.path([[8, 66], [28, 61], [50, 67], [72, 61], [92, 66]], "detail"),
  ].join("");
}

function kidsBed(g) {
  return [
    g.rect(4, 0, 92, 99, 4),
    g.rect(10, 8, 80, 87, 3, "soft"),
    g.rect(4, 0, 92, 13, 3, "accent"),
    g.rect(19, 15, 62, 21, 4, "detail-fill"),
    g.line(10, 42, 90, 42),
    g.line(18, 60, 82, 60),
    g.line(18, 69, 82, 69),
    g.line(18, 78, 82, 78),
  ].join("");
}

function nightstand(g) {
  return [
    g.rect(4, 4, 92, 92, 5),
    g.rect(12, 12, 76, 76, 3, "soft"),
    g.line(12, 52, 88, 52),
    g.circle(50, 69, 3),
  ].join("");
}

function wardrobe(g) {
  return [
    g.rect(2, 5, 96, 90, 2),
    g.rect(5, 12, 90, 76, 1, "soft"),
    g.line(25, 12, 25, 88),
    g.line(50, 12, 50, 88),
    g.line(75, 12, 75, 88),
    g.line(46, 50, 49, 50),
    g.line(51, 50, 54, 50),
  ].join("");
}

function desk(g) {
  return [
    g.rect(2, 6, 96, 62, 3),
    g.rect(6, 11, 88, 50, 2, "soft"),
    g.line(68, 11, 68, 61),
    g.line(81, 11, 81, 61),
    g.rect(37, 70, 26, 25, 5, "detail-fill"),
    g.line(41, 76, 59, 76),
  ].join("");
}

function bookshelf(g) {
  const parts = [g.rect(2, 5, 96, 90, 2), g.rect(5, 10, 90, 80, 1, "soft")];
  for (const divider of [24, 44, 64, 82]) {
    parts.push(g.line(divider, 10, divider, 90));
  }
  for (const mark of [12, 17, 30, 35, 50, 56, 70, 76, 88]) {
    parts.push(g.line(mark, 22, mark, 78));
  }
  return parts.join("");
}

function chair(g) {
  return [
    g.rect(9, 10, 82, 82, 11),
    g.rect(19, 23, 62, 59, 9, "soft"),
    g.rect(14, 7, 72, 19, 8, "accent"),
    g.rect(4, 29, 12, 48, 5, "accent"),
    g.rect(84, 29, 12, 48, 5, "accent"),
  ].join("");
}

function diningTable(g) {
  const chairs = [
    [22, 1, 18, 25], [60, 1, 18, 25],
    [22, 74, 18, 25], [60, 74, 18, 25],
  ].map(([left, top, width, height]) => g.rect(left, top, width, height, 5, "detail-fill"));
  return [
    `<g id="dining-chairs">${chairs.join("")}</g>`,
    g.rect(12, 18, 76, 64, 2),
    g.rect(16, 22, 68, 56, 1, "soft"),
  ].join("");
}

function sideboard(g) {
  return [
    g.rect(2, 6, 96, 88, 2),
    g.rect(5, 12, 90, 70, 1, "soft"),
    g.line(35, 12, 35, 82),
    g.line(65, 12, 65, 82),
    g.line(5, 82, 95, 82),
    g.circle(31, 48, 2),
    g.circle(69, 48, 2),
  ].join("");
}

function kitchenCabinet(g) {
  return [
    g.rect(1, 5, 98, 90, 2),
    g.rect(4, 10, 92, 28, 1, "accent"),
    g.line(4, 38, 96, 38),
    g.line(22, 10, 22, 95),
    g.line(48, 10, 48, 95),
    g.line(74, 10, 74, 95),
    g.circle(35, 66, 2),
    g.circle(61, 66, 2),
  ].join("");
}

function stove(g) {
  return [
    g.rect(3, 3, 94, 94, 4),
    g.rect(9, 9, 82, 82, 3, "soft"),
    g.circle(30, 31, 12),
    g.circle(70, 31, 10),
    g.circle(30, 68, 9),
    g.circle(70, 68, 13),
    g.circle(30, 31, 4),
    g.circle(70, 68, 4),
  ].join("");
}

function sink(g) {
  return [
    g.rect(3, 4, 94, 92, 4),
    g.rect(10, 13, 80, 72, 8, "soft"),
    g.ellipse(50, 49, 32, 24, "detail"),
    g.path([[50, 18], [50, 30], [58, 30]], "detail"),
    g.circle(50, 69, 3),
  ].join("");
}

function toilet(g) {
  return [
    g.rect(22, 4, 56, 24, 5),
    g.path([[28, 29], [20, 45], [24, 80], [36, 96], [64, 96], [76, 80], [80, 45], [72, 29]], "outline", true),
    g.ellipse(50, 60, 22, 28, "soft"),
    g.ellipse(50, 60, 13, 18, "detail"),
    g.circle(50, 16, 3),
  ].join("");
}

function washbasin(g) {
  return [
    g.rect(3, 5, 94, 90, 4),
    g.ellipse(50, 55, 35, 27, "soft"),
    g.ellipse(50, 55, 26, 18, "detail"),
    g.path([[50, 15], [50, 34], [59, 34]], "detail"),
    g.circle(50, 70, 3),
  ].join("");
}

function shower(g) {
  return [
    g.rect(3, 3, 94, 94, 3),
    g.rect(9, 9, 82, 82, 2, "soft"),
    g.line(12, 88, 88, 12),
    g.line(31, 91, 91, 31),
    g.circle(24, 24, 10),
    g.circle(24, 24, 3),
    g.circle(76, 76, 4),
  ].join("");
}

function loungeChair(g) {
  return [
    g.path([[18, 8], [82, 8], [94, 30], [88, 82], [68, 96], [32, 96], [12, 82], [6, 30]], "outline", true),
    g.rect(20, 18, 60, 67, 10, "soft"),
    g.rect(25, 13, 50, 24, 8, "accent"),
    g.line(20, 56, 80, 56),
  ].join("");
}

function washingMachine(g) {
  return [
    g.rect(3, 3, 94, 94, 5),
    g.rect(9, 9, 82, 20, 3, "accent"),
    g.circle(27, 19, 4),
    g.line(46, 19, 81, 19),
    g.circle(50, 61, 27),
    g.circle(50, 61, 19, "soft"),
  ].join("");
}

function shoeCabinet(g) {
  return [
    g.rect(2, 5, 96, 90, 2),
    g.rect(5, 11, 90, 72, 1, "soft"),
    g.line(35, 11, 35, 83),
    g.line(65, 11, 65, 83),
    g.line(5, 83, 95, 83),
    g.line(12, 28, 28, 66),
    g.line(42, 28, 58, 66),
    g.line(72, 28, 88, 66),
  ].join("");
}

function coatRack(g) {
  const hangers = [22, 40, 58, 76].flatMap((center) => [
    g.line(center, 25, center, 40),
    g.path([[center, 40], [center - 7, 57], [center + 7, 57]], "detail", true),
  ]);
  return [
    g.rect(2, 4, 96, 92, 3),
    g.line(8, 19, 92, 19),
    ...hangers,
    g.rect(8, 67, 84, 21, 2, "soft"),
  ].join("");
}

function storageCabinet(g) {
  return [
    g.rect(2, 3, 96, 94, 3),
    g.rect(6, 8, 88, 84, 2, "soft"),
    g.line(50, 8, 50, 92),
    g.line(6, 52, 94, 52),
    g.line(45, 31, 49, 31),
    g.line(51, 31, 55, 31),
    g.line(45, 73, 49, 73),
    g.line(51, 73, 55, 73),
  ].join("");
}

const iconSpecs = [
  ["sofa.svg", "沙发", 400, 164, sofa],
  ["coffee-table.svg", "茶几", 400, 200, coffeeTable],
  ["tv-cabinet.svg", "电视柜", 400, 89, tvCabinet],
  ["bed.svg", "床", 360, 400, bed],
  ["nightstand.svg", "床头柜", 320, 256, nightstand],
  ["wardrobe.svg", "衣柜", 400, 150, wardrobe],
  ["kids-bed.svg", "儿童床", 240, 400, kidsBed],
  ["desk.svg", "书桌", 400, 200, desk],
  ["bookshelf.svg", "书架", 400, 150, bookshelf],
  ["chair.svg", "座椅", 256, 256, chair],
  ["dining-table.svg", "餐桌", 400, 300, diningTable],
  ["sideboard.svg", "餐边柜", 400, 133, sideboard],
  ["kitchen-cabinet.svg", "橱柜", 400, 120, kitchenCabinet],
  ["stove.svg", "灶台", 350, 300, stove],
  ["sink.svg", "水槽", 400, 300, sink],
  ["toilet.svg", "马桶", 229, 400, toilet],
  ["washbasin.svg", "洗手台", 400, 250, washbasin],
  ["vanity.svg", "浴室柜", 400, 250, (g) => [
    g.rect(1, 1, 98, 98, 2), g.rect(8, 8, 84, 70, 3, "soft"),
    g.ellipse(50, 43, 29, 25), g.line(1, 83, 99, 83),
    g.line(50, 83, 50, 99), g.line(34, 91, 43, 91), g.line(57, 91, 66, 91),
  ].join("")],
  ["shower.svg", "淋浴", 360, 360, shower],
  ["lounge-chair.svg", "休闲椅", 280, 280, loungeChair],
  ["washing-machine.svg", "洗衣机", 300, 300, washingMachine],
  ["shoe-cabinet.svg", "鞋柜", 400, 140, shoeCabinet],
  ["coat-rack.svg", "挂衣架", 400, 240, coatRack],
  ["storage-cabinet.svg", "储物柜", 400, 200, storageCabinet],
];

// 靠墙家具的图纸上沿表示后沿；当绑定模型的真实宽深比与品类基准不同时，
// SVG 必须保持品类比例并把后沿对齐容器上沿，不能纵向拉伸或居中造成假空隙。
const rearAnchoredIcons = new Set([
  "sofa.svg",
  "tv-cabinet.svg",
  "bed.svg",
  "nightstand.svg",
  "wardrobe.svg",
  "kids-bed.svg",
  "desk.svg",
  "bookshelf.svg",
  "dining-table.svg",
  "sideboard.svg",
  "kitchen-cabinet.svg",
  "stove.svg",
  "sink.svg",
  "toilet.svg",
  "washbasin.svg",
  "shower.svg",
  "washing-machine.svg",
  "shoe-cabinet.svg",
  "coat-rack.svg",
  "storage-cabinet.svg",
]);

function svgDocument(fileName, label, width, height, draw) {
  const strokeWidth = number(Math.max(2.4, Math.min(width, height) * 0.025));
  const detailWidth = number(strokeWidth * 0.68);
  const body = draw(geometry(width, height));
  const preserveAspectRatio = rearAnchoredIcons.has(fileName)
    ? "xMidYMin meet"
    : "xMidYMid meet";
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="${preserveAspectRatio}">`,
    `<title>${label} CAD 俯视符号</title>`,
    `<style>`,
    `.outline{fill:${palette.fill};stroke:${palette.ink};stroke-width:${strokeWidth};stroke-linecap:round;stroke-linejoin:round}`,
    `.soft{fill:${palette.soft};stroke:${palette.detail};stroke-width:${detailWidth};stroke-linecap:round;stroke-linejoin:round}`,
    `.accent{fill:${palette.accent};stroke:${palette.ink};stroke-width:${detailWidth};stroke-linecap:round;stroke-linejoin:round}`,
    `.detail{fill:none;stroke:${palette.detail};stroke-width:${detailWidth};stroke-linecap:round;stroke-linejoin:round}`,
    `.detail-fill{fill:${palette.fill};stroke:${palette.detail};stroke-width:${detailWidth};stroke-linecap:round;stroke-linejoin:round}`,
    `</style>`,
    body,
    `</svg>`,
    "",
  ].join("\n");
}

mkdirSync(outputDirectory, { recursive: true });
for (const [fileName, label, width, height, draw] of iconSpecs) {
  writeFileSync(
    join(outputDirectory, fileName),
    svgDocument(fileName, label, width, height, draw),
    "utf8",
  );
}

console.log(`已生成 ${iconSpecs.length} 个 CAD 家具线稿图标`);
