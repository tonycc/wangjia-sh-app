import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const outputDirectory = join(
  process.cwd(),
  "miniprogram/pkg-design/assets/furniture-cad",
);

// Match 换布局 CAD panel: thin dark strokes, white fill, light-blue wet areas.
const palette = {
  accent: "#ffffff",
  detail: "#3a3f3c",
  fill: "#ffffff",
  ink: "#3a3f3c",
  soft: "#ffffff",
  wet: "#dceaf4",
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
    rawPath(d, className = "detail") {
      return `<path class="${className}" d="${d}"/>`;
    },
    rect(left, top, boxWidth, boxHeight, corner = 0, className = "outline") {
      return `<rect class="${className}" x="${x(left)}" y="${y(top)}" width="${x(boxWidth)}" height="${y(boxHeight)}" rx="${radius(corner)}"/>`;
    },
    x,
    y,
    radius,
  };
}

function sofa(g) {
  // Wall-back at y=0. Three seat cushions, thin arms, backrest strip.
  return [
    g.rect(1, 0, 98, 99, 1.5),
    g.rect(10, 0, 80, 18, 0, "accent"),
    g.line(10, 18, 90, 18),
    g.rect(1, 18, 9, 72, 1, "accent"),
    g.rect(90, 18, 9, 72, 1, "accent"),
    g.line(36.5, 22, 36.5, 94),
    g.line(63.5, 22, 63.5, 94),
  ].join("");
}

function coffeeTable(g) {
  // Square CAD coffee table (stretches with furniture W×D).
  return [
    g.rect(8, 8, 84, 84, 0.5),
  ].join("");
}

function tvCabinet(g) {
  return [
    g.rect(1, 8, 98, 84, 0.5),
  ].join("");
}

function bed(g) {
  // Head at y=0 for wall snap. Double headboard line, two pillows, bedding inset.
  return [
    g.rect(2, 0, 96, 99, 1),
    g.rect(2, 0, 96, 10, 0, "accent"),
    g.line(2, 10, 98, 10),
    g.rect(8, 14, 38, 16, 1, "detail-fill"),
    g.rect(54, 14, 38, 16, 1, "detail-fill"),
    g.rect(6, 34, 88, 60, 1, "detail-fill"),
  ].join("");
}

function kidsBed(g) {
  return [
    g.rect(3, 0, 94, 99, 1),
    g.rect(3, 0, 94, 10, 0, "accent"),
    g.line(3, 10, 97, 10),
    g.rect(16, 14, 68, 16, 1, "detail-fill"),
    g.rect(8, 34, 84, 60, 1, "detail"),
  ].join("");
}

function nightstand(g) {
  // Small square with center lamp/handle circle.
  return [
    g.rect(4, 4, 92, 92, 1),
    g.circle(50, 50, 10),
  ].join("");
}

function wardrobe(g) {
  // Long closet with hanging-rail hangers (CAD style).
  const hangers = [];
  for (const cx of [12, 24, 36, 48, 60, 72, 88]) {
    hangers.push(g.line(cx, 22, cx, 78));
    hangers.push(g.path([[cx - 5, 28], [cx, 22], [cx + 5, 28]], "detail"));
  }
  return [
    g.rect(1, 4, 98, 92, 0.5),
    g.line(4, 22, 96, 22),
    ...hangers,
  ].join("");
}

function desk(g) {
  return [
    g.rect(2, 4, 96, 92, 0.5),
  ].join("");
}

function bookshelf(g) {
  const parts = [g.rect(1, 4, 98, 92, 0.5)];
  for (const divider of [25, 50, 75]) {
    parts.push(g.line(divider, 8, divider, 92));
  }
  return parts.join("");
}

function chair(g) {
  // Desk/side chair: seat square + backrest strip at top.
  return [
    g.rect(12, 18, 76, 74, 2),
    g.rect(12, 6, 76, 16, 2, "detail-fill"),
  ].join("");
}

function diningChair(g, left, top, width, height) {
  // Seat + backrest mid-line; slight round on outer edge.
  return [
    g.rect(left, top, width, height, 4, "detail-fill"),
    g.line(left + 2, top + height * 0.42, left + width - 2, top + height * 0.42),
  ].join("");
}

function diningSet(g) {
  const chairs = [
    diningChair(g, 18, 2, 26, 22),
    diningChair(g, 56, 2, 26, 22),
    diningChair(g, 18, 76, 26, 22),
    diningChair(g, 56, 76, 26, 22),
  ].join("");
  return [
    `<g id="dining-chairs">${chairs}</g>`,
    g.rect(10, 18, 80, 64, 3),
  ].join("");
}

function diningSet2(g) {
  const chairs = [
    diningChair(g, 28, 2, 44, 22),
    diningChair(g, 28, 76, 44, 22),
  ].join("");
  return [
    `<g id="dining-chairs">${chairs}</g>`,
    g.rect(10, 18, 80, 64, 3),
  ].join("");
}

function diningSet6(g) {
  const chairs = [
    diningChair(g, 6, 2, 24, 22),
    diningChair(g, 38, 2, 24, 22),
    diningChair(g, 70, 2, 24, 22),
    diningChair(g, 6, 76, 24, 22),
    diningChair(g, 38, 76, 24, 22),
    diningChair(g, 70, 76, 24, 22),
  ].join("");
  return [
    `<g id="dining-chairs">${chairs}</g>`,
    g.rect(8, 18, 84, 64, 3),
  ].join("");
}

function sideboard(g) {
  return [
    g.rect(1, 6, 98, 88, 0.5),
    g.line(34, 10, 34, 90),
    g.line(66, 10, 66, 90),
  ].join("");
}

function kitchenCabinet(g) {
  return [
    g.rect(1, 4, 98, 92, 0.5),
    g.line(25, 8, 25, 92),
    g.line(50, 8, 50, 92),
    g.line(75, 8, 75, 92),
  ].join("");
}

function stove(g) {
  // Two-burner cooktop.
  return [
    g.rect(4, 4, 92, 92, 1),
    g.circle(32, 50, 16),
    g.circle(68, 50, 16),
    g.circle(32, 50, 4),
    g.circle(68, 50, 4),
  ].join("");
}

function sink(g) {
  // Square basin + wet fill + drain + faucet tick.
  return [
    g.rect(4, 4, 92, 92, 1),
    g.rect(16, 18, 68, 60, 1, "wet"),
    g.circle(50, 52, 3),
    g.line(50, 8, 50, 18),
    g.line(50, 18, 58, 18),
  ].join("");
}

function toilet(g) {
  // Tank + rounded bowl (CAD plan).
  return [
    g.rect(22, 2, 56, 22, 2),
    g.path([
      [28, 24], [18, 40], [18, 72], [28, 92], [50, 98], [72, 92], [82, 72], [82, 40], [72, 24],
    ], "outline", true),
    g.ellipse(50, 62, 22, 28, "detail"),
  ].join("");
}

function washbasin(g) {
  return [
    g.rect(4, 4, 92, 92, 1),
    g.rect(18, 20, 64, 56, 1, "wet"),
    g.circle(50, 52, 3),
    g.line(50, 8, 50, 20),
  ].join("");
}

function shower(g) {
  // Shower box + center drain (no diagonal spray).
  return [
    g.rect(3, 3, 94, 94, 0.5, "wet"),
    g.rect(3, 3, 94, 94, 0.5),
    g.circle(50, 50, 5),
    g.circle(50, 50, 2),
  ].join("");
}

function loungeChair(g) {
  // 单人软椅：完整圆角轮廓、靠背与坐垫，避免旧 U 形空框像一截柜体。
  return [
    g.rect(9, 7, 82, 87, 16),
    g.rect(18, 27, 64, 56, 12, "soft"),
    g.rect(17, 10, 66, 20, 8, "accent"),
  ].join("");
}

function washingMachine(g) {
  return [
    g.rect(4, 4, 92, 92, 1),
    g.circle(50, 52, 28),
    g.circle(50, 52, 18, "soft"),
  ].join("");
}

function shoeCabinet(g) {
  return [
    g.rect(1, 4, 98, 92, 0.5),
    g.line(34, 8, 34, 92),
    g.line(66, 8, 66, 92),
  ].join("");
}

function coatRack(g) {
  const hangers = [20, 40, 60, 80].flatMap((center) => [
    g.line(center, 24, center, 70),
    g.path([[center - 6, 30], [center, 24], [center + 6, 30]], "detail"),
  ]);
  return [
    g.rect(2, 4, 96, 92, 0.5),
    g.line(8, 24, 92, 24),
    ...hangers,
  ].join("");
}

function storageCabinet(g) {
  return [
    g.rect(2, 3, 96, 94, 0.5),
    g.line(50, 6, 50, 94),
    g.line(6, 50, 94, 50),
  ].join("");
}

// 地毯：外框加内衬边线，两端短流苏；压在沙发、茶几下方绘制。
function rug(g) {
  return [
    g.rect(2, 3, 96, 94, 0.5, "soft"),
    g.rect(7, 9, 86, 82, 0.5, "detail"),
    ...[20, 35, 50, 65, 80].flatMap((v) => [g.line(v, 0, v, 3), g.line(v, 97, v, 100)]),
  ].join("");
}

// 梳妆台：台面、背侧镜面弧线和前方圆凳。
function dresser(g) {
  return [
    g.rect(3, 4, 94, 62, 1),
    g.path([[30, 4], [30, 14], [70, 14], [70, 4]]),
    g.circle(50, 84, 12),
  ].join("");
}

// 边几：方形台面加内圆（台灯或圆盘）。
function sideTable(g) {
  return [
    g.rect(6, 6, 88, 88, 1),
    g.circle(50, 50, 26),
  ].join("");
}

function diningTable(g) {
  return [g.rect(4, 4, 92, 92, 2)].join("");
}

function refrigerator(g) {
  // Simple box + side handle line.
  return [
    g.rect(4, 2, 92, 96, 1),
    g.line(12, 18, 12, 78),
  ].join("");
}

function vanity(g) {
  return [
    g.rect(2, 2, 96, 96, 1),
    g.rect(16, 12, 68, 52, 1, "wet"),
    g.circle(50, 40, 3),
    g.line(2, 72, 98, 72),
    g.line(50, 72, 50, 98),
  ].join("");
}

const iconSpecs = [
  ["sofa.svg", "沙发", 400, 164, sofa],
  ["coffee-table.svg", "茶几", 400, 400, coffeeTable],
  ["tv-cabinet.svg", "电视柜", 400, 89, tvCabinet],
  ["bed.svg", "床", 360, 400, bed],
  ["nightstand.svg", "床头柜", 320, 320, nightstand],
  ["wardrobe.svg", "衣柜", 400, 150, wardrobe],
  ["kids-bed.svg", "儿童床", 240, 400, kidsBed],
  ["desk.svg", "书桌", 400, 200, desk],
  ["bookshelf.svg", "书架", 400, 150, bookshelf],
  ["chair.svg", "座椅", 256, 256, chair],
  ["dining-table.svg", "餐桌", 400, 240, diningTable],
  ["dining-set.svg", "餐桌椅组合", 400, 300, diningSet],
  ["dining-set-2.svg", "2 座餐桌椅组合", 400, 300, diningSet2],
  ["dining-set-6.svg", "6 座餐桌椅组合", 400, 300, diningSet6],
  ["sideboard.svg", "餐边柜", 400, 133, sideboard],
  ["kitchen-cabinet.svg", "橱柜", 400, 120, kitchenCabinet],
  ["stove.svg", "灶台", 350, 300, stove],
  ["sink.svg", "水槽", 400, 300, sink],
  ["toilet.svg", "马桶", 229, 400, toilet],
  ["washbasin.svg", "洗手台", 400, 250, washbasin],
  ["vanity.svg", "浴室柜", 400, 250, vanity],
  ["shower.svg", "淋浴", 360, 360, shower],
  ["shower-open.svg", "开放式淋浴区", 360, 360, openShower],
  ["lounge-chair.svg", "休闲椅", 280, 280, loungeChair],
  ["washing-machine.svg", "洗衣机", 300, 300, washingMachine],
  ["refrigerator.svg", "冰箱", 300, 350, refrigerator],
  ["shoe-cabinet.svg", "鞋柜", 400, 140, shoeCabinet],
  ["coat-rack.svg", "挂衣架", 400, 240, coatRack],
  ["storage-cabinet.svg", "储物柜", 400, 200, storageCabinet],
  ["side-table.svg", "边几", 300, 300, sideTable],
  ["rug.svg", "地毯", 400, 280, rug],
  ["dresser.svg", "梳妆台", 400, 180, dresser],
];

// 开放湿区用角标和花洒表达，不画实体围挡或淋浴底盘。
function openShower(g) {
  return [g.path([[4,20],[4,4],[20,4]]),g.path([[80,4],[96,4],[96,20]]),
    g.path([[96,80],[96,96],[80,96]]),g.path([[20,96],[4,96],[4,80]]),
    g.line(50,4,50,20),g.ellipse(50,23,10,5,"detail"),g.circle(50,62,4),
    g.line(40,32,36,43),g.line(50,34,50,47),g.line(60,32,64,43)].join("");
}

function svgDocument(fileName, label, width, height, draw) {
  const strokeWidth = number(Math.max(2.0, Math.min(width, height) * 0.016));
  const detailWidth = number(strokeWidth * 0.85);
  const body = draw(geometry(width, height));
  const preserveAspectRatio = "none";
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="${preserveAspectRatio}">`,
    `<title>${label} CAD 俯视符号</title>`,
    `<style>`,
    `.outline{fill:${palette.fill};stroke:${palette.ink};stroke-width:${strokeWidth};stroke-linecap:square;stroke-linejoin:miter}`,
    `.soft{fill:${palette.soft};stroke:${palette.detail};stroke-width:${detailWidth};stroke-linecap:square;stroke-linejoin:miter}`,
    `.accent{fill:${palette.accent};stroke:${palette.ink};stroke-width:${detailWidth};stroke-linecap:square;stroke-linejoin:miter}`,
    `.detail{fill:none;stroke:${palette.detail};stroke-width:${detailWidth};stroke-linecap:square;stroke-linejoin:miter}`,
    `.detail-fill{fill:${palette.fill};stroke:${palette.detail};stroke-width:${detailWidth};stroke-linecap:square;stroke-linejoin:miter}`,
    `.wet{fill:${palette.wet};stroke:${palette.ink};stroke-width:${detailWidth};stroke-linecap:square;stroke-linejoin:miter}`,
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
