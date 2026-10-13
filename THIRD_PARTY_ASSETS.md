# 第三方素材说明

小程序家具 **3D** 预览消费平台设计资产签名 URL（`preview_lod1` / `preview_lod2`），
不再捆绑本地或硬编码 COS 家具模型。

户型布局页 **2D** 家具符号由 `pkg-design/lib/plan-editor/view2d/furniture-shapes.ts`
按真实尺寸在 Canvas 上现算绘制（黑白 CAD 线稿），不使用图片或 SVG 素材，也不绘制派生
`plan_2d`。未登记的类别回退为占地外框。

第三方模型许可与素材治理以平台设计资产目录为准。
