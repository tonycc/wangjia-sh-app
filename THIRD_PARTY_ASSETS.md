# 第三方素材说明

户型编辑器的 **3D** 家具由 `@tonycc/plan-editor/furniture3d` 按尺寸现算，不含模型文件；
建模代码移植自 floorplan-3d，许可见文末。效果图结果页的缩略图优先使用平台设计资产签名
URL（`preview_lod2`），没有可用资产的家具同样现算。

户型布局页 **2D** 家具符号由 `pkg-design/lib/plan-editor/view2d/furniture-shapes.ts`
按真实尺寸在 Canvas 上现算绘制（黑白 CAD 线稿），不使用图片或 SVG 素材，也不绘制派生
`plan_2d`。未登记的类别回退为占地外框。

第三方模型许可与素材治理以平台设计资产目录为准。

## floorplan-3d

```text
家具模型移植自 floorplan-3d（https://github.com/wy51ai/floorplan-3d），按 TypeScript 改写并适配可变尺寸。

MIT License

Copyright (c) 2026 wuyi

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
