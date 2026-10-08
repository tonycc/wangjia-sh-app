type Shape = {
  kind: string;
  attrs: Record<string, string>;
};
type Symbol = {
  view: number[];
  styles: Record<string, Record<string, string>>;
  shapes: Shape[];
};
import symbolData from "./symbols";
const symbols = symbolData as unknown as Record<string, Symbol>;
function path(ctx: CanvasRenderingContext2D, d: string) {
  const tokens = d.match(/[MLCQZmlcqz]|-?\d*\.?\d+/g) ?? [];
  let i = 0, x = 0, y = 0, startX = 0, startY = 0, command = "M";
  while (i < tokens.length) {
    if (/[A-Za-z]/.test(tokens[i]))
      command = tokens[i++];
    const relative = command === command.toLowerCase(), c = command.toUpperCase();
    if (c === "Z") {
      ctx.closePath();
      x = startX;
      y = startY;
      continue;
    }
    const pair = () => { const a = Number(tokens[i++]), b = Number(tokens[i++]); return [a + (relative ? x : 0), b + (relative ? y : 0)]; };
    if (c === "M" || c === "L") {
      const [a, b] = pair();
      if (c === "M") {
        ctx.moveTo(a, b);
        startX = a;
        startY = b;
        command = relative ? "l" : "L";
      }
      else
        ctx.lineTo(a, b);
      x = a;
      y = b;
    }
    else if (c === "Q") {
      const [a, b] = pair(), [e, f] = pair();
      ctx.quadraticCurveTo(a, b, e, f);
      x = e;
      y = f;
    }
    else if (c === "C") {
      const [a, b] = pair(), [c, d] = pair(), [e, f] = pair();
      ctx.bezierCurveTo(a, b, c, d, e, f);
      x = e;
      y = f;
    }
    else
      throw new Error("未知矢量指令");
  }
}
export function drawSymbol(ctx: CanvasRenderingContext2D, id: string, width: number, depth: number) {
  const symbol = symbols[id];
  if (!symbol) {
    ctx.strokeRect(-width / 2, -depth / 2, width, depth);
    return;
  }
  ctx.save();
  ctx.translate(-width / 2, -depth / 2);
  ctx.scale(width / symbol.view[2], depth / symbol.view[3]);
  for (const shape of symbol.shapes) {
    const a = shape.attrs, n = (key: string, fallback = 0) => Number(a[key] ?? fallback), style = symbol.styles[a.class] ?? {};
    ctx.beginPath();
    if (shape.kind === "rect") {
      const x = n("x"), y = n("y"), w = n("width"), h = n("height"), r = Math.min(n("rx"), w / 2, h / 2);
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    }
    else if (shape.kind === "line") {
      ctx.moveTo(n("x1"), n("y1"));
      ctx.lineTo(n("x2"), n("y2"));
    }
    else if (shape.kind === "circle" || shape.kind === "ellipse") {
      const rx = n("rx", n("r")), ry = n("ry", n("r"));
      for (let i = 0; i <= 48; i++) {
        const angle = i * Math.PI / 24, x = n("cx") + rx * Math.cos(angle), y = n("cy") + ry * Math.sin(angle);
        if (i === 0)
          ctx.moveTo(x, y);
        else
          ctx.lineTo(x, y);
      }
      ctx.closePath();
    }
    else if (shape.kind === "path")
      path(ctx, a.d);
    else {
      const points = a.points.split(/[ ,]+/).map(Number);
      for (let i = 0; i < points.length; i += 2) {
        if (i === 0)
          ctx.moveTo(points[i], points[i + 1]);
        else
          ctx.lineTo(points[i], points[i + 1]);
      }
      if (shape.kind === "polygon")
        ctx.closePath();
    }
    ctx.fillStyle = style.fill ?? "none";
    ctx.strokeStyle = style.stroke ?? "#777e79";
    ctx.lineWidth = Number(style["stroke-width"] ?? 2);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    if (style.fill && style.fill !== "none")
      ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}
