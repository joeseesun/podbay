# ui/
> L2 | Parent: /src/GEMINI.md

自绘表单原语。整个前端不再用原生 `<select>`、`<input type="range|checkbox|radio">`：系统控件在 WebView 里外观不统一、深色下难看。
新代码只用这里的组件；文本输入仍用原生 `<input>` / `<textarea>`，外观由 ui.css 统一（28px 高、无数字微调箭头、柔和焦点环）。
墨色表示「选中 / 开」，不用朱红（DESIGN.md §8）。

Member list
Select.tsx: 自绘下拉，取代 <select>：按钮 + 挂在 body 上的面板（固定定位，不被裁切，下面放不下往上翻），每项可带一行说明；↑↓ / Enter / 空格 / Esc / Tab；compact 22px 用在工具条
Switch.tsx: 开关，取代单个 checkbox 与互斥 radio 的「开/关」：role="switch"，带 label 时整行可点
Slider.tsx: 自绘滑杆，取代 range：走过的部分墨色、可拖、点轨道跳、方向键步进（Shift 十步）、Home/End、双击 onReset 复位
Checkbox.tsx: 清单多选（「从一组里勾几项」，如发布包），单个开关一律用 Switch
TooltipLayer.tsx: 全局事件委托自定义 Tooltip 浮层，零包裹节点自动接管 data-tip 与原生 title 属性，避让视口且零抖动
ui.css: 以上原语、文本输入框与全局 Tooltip 的样式；由 src/styles.css 最后引入

[PROTOCOL]: Update this header on change, then check GEMINI.md
