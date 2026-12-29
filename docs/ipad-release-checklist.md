# iPad 发布检查清单（M6）

> 面向「支持 iPad」的第一个版本。自动化只产出截图与 e2e 结论；**App Store 上传、签名、TestFlight 分发均由有权限的人手动完成**，本仓库不自动提交商店。

## 1. 出包前（本地或 CI）

- [ ] `pnpm test` 全绿；`pnpm build`（tsc + vite）通过
- [ ] `grep TARGETED_DEVICE_FAMILY src-tauri/gen/apple/voltius.xcodeproj/project.pbxproj` 为 `"1,2"`
- [ ] iPhone 模拟器跑一遍默认 e2e（紧凑壳不回归）：
      `device=iphone`，Appium 流程全绿
- [ ] iPad 模拟器跑一遍布局验收：`device=ipad`（`TABS=1`），确认日志里
      `direction=row`、`listColumn/detailColumn`、`mode=dialog`、横竖屏均为 `row`
- [ ] 有会话时旋转：`ROTATE=1`，确认会话 id 不变、终端宽度变化后 refit

## 2. 截图

- [ ] iPad 13 英寸竖屏截图组（App Store Connect 槽位）：
      `workflow_dispatch` 勾选 `store` 且 `device=ipad` → artifact
      `voltius-ios-store-screenshots-ipad`
- [ ] iPhone 6.9 英寸截图组：`store` 且 `device=iphone`（不变）
- [ ] 检查截图里：侧边 rail、列表 + 终端并排、sheet 为居中对话框、无底部标签栏
- [ ] 截图上传到 App Store Connect 由有权限的人完成；**上传前不要提交审核**

## 3. 真机 / TestFlight 人工检查

- [ ] 四向旋转：竖屏、横屏、倒竖屏（iPad 支持倒竖屏）
- [ ] 分屏 / Stage Manager 连续改宽：导航状态不丢、终端不重连、不丢 tab、不残影
- [ ] 妙控键盘：按键后扩展键行收起、出现键盘抽屉按钮；断开后软键盘可正常输入
- [ ] 主机列表 → 终端并排：连接后停留在列表，终端出现在右列
- [ ] 编辑器 / SFTP 页面在详情列打开，列表仍可见，返回后回到列表
- [ ] 系统键盘弹出时扩展键行仍在键盘上方（不被盖住）
- [ ] 分享面板在 iPad 上仍是 popover（`ios_native.rs` 的 anchor）

## 4. 已知验收盲区

- 本机模拟器（Xcode 26 / iOS 26.3）底部约 52pt 露出原生白底；未改动的 iPhone 紧凑路径同样出现，
  判断为模拟器/工具链现象。**真机必须确认没有白条**；若复现，用窗口 `backgroundColor`
  或原生 view 背景色兜底。
- 分栏内 push/pop 暂无列内过渡动画；compact 动画未改动。
- App Store listing 的「iPhone & iPad」文案与 iPad 截图槽位属于商店后台，仓库只负责产物。
