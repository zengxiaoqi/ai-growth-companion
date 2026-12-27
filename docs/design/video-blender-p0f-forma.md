# P0-F：Forma 快速资产路线对照实施记录

> 状态：**已完成（2026-12-27）**；决策采用 **F1（离线构建期 `.forma → GLB`）**，F2（GLB 导入 Blender 模板）已验证可行并保留为备选；未接入后端运行时或课程队列。
> 关联方案：`docs/video/Blender高质量3D视频生成方案.md` §14 P0-F（工作项、退出条件、决策门槛）。
> 适用版本：Forma `forma-3d@0.4.5`（上游 tag `afa9ca56b33616542f741b6ebda256ad27cc92d1`），Blender `5.3.0`。

## 1. 版本与运行方式

| 项 | 记录 |
| --- | --- |
| 固定版本 | npm `forma-3d@0.4.5`；上游仓库 `wrong-nebula/forma`（已记录改名 `wrong-nebula/sculta`），固定 tag `afa9ca56b33616542f741b6ebda256ad27cc92d1` |
| 许可证 | `GPL-3.0-or-later`，包内 `LICENSE` 为 GPLv3 全文 |
| 运行方式 | npm 包内置 WASM CLI，跨平台；本机无 Rust/cargo，未编译原生二进制 |
| 调用命令 | `npx -y forma-3d@0.4.5 eval --strict --critique --scene --out <x.glb> --render <x.png> --view quad <src.forma>` |
| 网络说明 | 本机首次下载/运行需要本地代理 `HTTP_PROXY=http://127.0.0.1:10808`、`HTTPS_PROXY=http://127.0.0.1:10808`；包缓存后可重复离线执行 |
| 可重复性 | 三个源文件重复导出到临时目录，GLB SHA-256 与 `out/` 完全一致 |

## 2. 受控 `.forma` 源与产物

源文件在 `docs/design/forma-poc/src/`，产物在 `docs/design/forma-poc/out/`。全部源均以 `units("mm")` 显式建模，导出后逐个部件检查水密流形（`WT=ok NM=0`）与包围盒。

| 资产 | 源文件 | 部件 | 尺寸（mm，X/Y/Z） | 流形 | GLB（字节 / SHA-256 前 16 位） | 4-view PNG |
| --- | --- | --- | --- | --- | --- | --- |
| 滑梯支架 | `src/slider-frame.forma` | 10（地脚梁×2、立柱×4、平台、护栏横梁、护栏柱×2） | 550 × 620 × 990；底面 Z=0 | 全部 `WT=ok NM=0` | `out/slider-frame.glb`（12488 / `6dfd720b5b7807d5`） | `out/slider-frame.png` 512×512 |
| 滑梯斜坡 | `src/ramp.forma` | 3（滑道、左/右挡板；25° 倾斜后平移） | 420 × 1682.07 × 869.47；底面 Z≈6.05 | 全部 `WT=ok NM=0` | `out/ramp.glb`（4248 / `40ca71c0a9d989e3`） | `out/ramp.png` 512×512 |
| 蹄形磁铁 | `src/magnet.forma` | 3（半圆环+直腿磁轭、N 极帽、S 极帽） | 184 × 44 × 129；底面 Z=0 | 全部 `WT=ok NM=0` | `out/magnet.glb`（23572 / `d1bbc4464313fcb3`） | `out/magnet.png` 512×512 |

说明：

- 滑梯斜坡保留两条独立挡板与滑道，部件之间不做布尔合并，便于后续单独替换材质或拆分动作。
- 磁铁磁轭由 `arc_tube` 与两条 `cyl` 用 `add` 合并，磁极帽与磁腿有 7 mm 轴向重叠，避免仅共面接触导致导入后出现缝隙；导出仍为独立水密部件。
- 4-view PNG 仅用于模型验收，不计为动画视频产物，也未接入课程产物目录。像素抽检：三件 PNG 均为 512×512，四个象限都有非背景内容，各资产的预期材质色（如 `#388cd9`、`#f2b852`、`#facc33`、`#9ea8b8`、`#e64038`、`#3373e6`）均能在渲染结果中找到；人工观感评分未执行。

## 3. Three.js 预览与动作驱动验证

验证脚本 `docs/design/forma-poc/verify-glb.ts` 使用现有 `three` + `GLTFLoader`，并直接导入 Remotion 现有 `slidePose` / `dribblePose` 动作函数，按现有 `ThreeActionStage` 的 `position={pose.root}`、`rotation={[0, pose.rotY, pose.rotZ]}` 方式驱动根节点。结果写入 `out/verify-report.json`（`ok: true, failures: []`）。

| 检查项 | 结果 |
| --- | --- |
| 单位与比例 | Forma mm 导出 GLB 后为米：滑梯支架 0.55 × 0.99 × 0.62（Y-up），斜坡 0.42 × 0.8695 × 1.6821，磁铁 0.184 × 0.129 × 0.044 |
| 朝向与落地 | Y-up 包围盒有限；底面 `minY` 为 0 / 0.006 / 0（斜坡倾斜后底面略高于 0，与设计一致） |
| 材质名与颜色 | `frame_blue #388cd9`、`platform_wood #f2b852`、`safety_yellow #facc33`、`slide_yellow #facc33`、`slide_blue #388cd9`、`magnet_steel #9ea8b8`、`pole_north #e64038`、`pole_south #3373e6` 全部匹配；`metallic/roughness` 保留 |
| 现有动作驱动 | `slide` 驱动滑梯支架根节点从 `[-2.76, 2.855, 0]`、`rotZ=-0.281` 运动到 `[3.7, 0.66, 0]`、`rotZ=0`；`dribble` 驱动斜坡与 `hand` 驱动磁铁均产生预期位移 |
| 节点/网格 | 节点名与源部件名一致，网格数分别为 10 / 3 / 3 |

边界：当前 `ThreeActionStage.tsx` 尚无 GLB 分支，本次验证是复用现有 Three.js 与动作函数的 Node 验证脚本，不代表课程渲染链路已加载 GLB；如正式采用 F1，需要在 Three.js 舞台补 GLB 加载分支并纳入 `sync-three-stage` 契约。

## 4. F2：GLB 导入 Blender 模板验证

验证脚本 `docs/design/forma-poc/blender_import_check.py`，运行环境 Blender `5.3.0`（本机 `/d/Program Files/Blender Foundation/Blender 5.3/blender.exe`），报告写入 `out/blender-import-report.json`。

- 三个 GLB 分别导入空场景：Blender Z-up 尺寸与 Forma 设计尺寸逐项一致（滑梯支架 `[0.55, 0.62, 0.99]`、斜坡 `[0.42, 1.6821, 0.8695]`、磁铁 `[0.184, 0.044, 0.129]`）；`minZ` 为 0 / 0.006 / 0。
- 材质：Principled BSDF 的线性 Base Color 与 GLB sRGB 值换算一致（如 `frame_blue` 线性 `[0.0397, 0.2633, 0.6921]` 对应 `#388cd9`），`metallic/roughness` 保持；对象位置/旋转均为 0（几何已在世界坐标）。
- 模板导入：将 `magnet.glb` 导入现有 `src/blender-renderer/templates/magnet-attract.blend` 副本后保存为 `out/magnet-attract-with-forma.blend`，场景共 37 个对象，原模板对象（`Backdrop`、`Bush`、`Cloud`、`FillLight`、`Ground` 等）保留，导入的三个磁铁部件坐标/材质稳定。

结论：F2 在 Blender 5.3 上可行；正式接入模板时仍需美术确认现有相机/灯光下的比例与风格，并重新走模板构建与 registry 流程。

## 5. 建模耗时对比（不与视频渲染耗时混同）

可复现数据见 `out/blender-equiv-timing.json` 与本记录；计时均不含 Blender 视频渲染、灯光、序列帧合成或 Remotion 合成。

| 方式 | 对象 | 计时口径 | 结果 |
| --- | --- | --- | --- |
| Forma 源 → 校验 → GLB | 滑梯支架（10 部件） | `eval --strict --critique` 内部耗时 | 32.41 ms |
| Forma 源 → 校验 → GLB | 斜坡（3 部件） | 同上 | 25.51 ms |
| Forma 源 → 校验 → GLB | 磁铁（3 部件） | 同上 | 55.00 ms |
| Forma CLI 完整调用（含 Node/npx 启动、GLB + 512 4-view PNG 导出） | 三件资产 | 进程墙钟 | 2.91 s / 2.68 s / 3.44 s |
| Blender 程序化等价建模基线 | 滑梯支架（10 个倒角立方体 + 材质） | `blender -b --python blender_equiv_build.py` 内建模段，不含 Blender 启动与渲染 | 93.4 ms |
| Blender 手工 GUI 建模 | 同质量刚体 | 人工计时 | **未执行**（需美术实测；不伪造人工数值） |

对比结论：

- Forma 的建模/校验内核（25–55 ms）与 Blender 程序化基线（93.4 ms / 10 部件）处于同一量级，但 Forma CLI 墙钟主要花在 Node/npx 启动与 4-view 渲染上；两者都不构成"分钟级"差异。
- Forma 的真实优势是源文件紧凑、文本可审查、无 GUI 交互、可重复导出和自带水密/流形校验；代价是必须遵守 GPL 使用边界（见 §6）。
- 与 Blender 手工 GUI 建模的耗时对比尚未取得人工实测数据，不能把程序化基线冒充手工对比；该门槛建议由美术在正式资产上补测后最终确认。

## 6. 许可证审查（GPL-3.0-or-later）

> 以下是工程合规分析，不替代法务意见。Forma 包 `package.json` 声明 `GPL-3.0-or-later`，`LICENSE` 为 GPLv3 全文。

| 使用场景 | GPLv3 义务判断 | 工程约束 |
| --- | --- | --- |
| 离线资产生成（开发机/CI 调用 CLI，产出 `.glb`/`.png`） | 使用工具生成输出不使输出成为 Forma 的衍生作品；我们的 `.forma` 源与 GLB 可继续按项目条款分发。若把 Forma CLI/WASM 本身打包进仓库、镜像或分发给第三方，则触发 GPL 分发义务 | 不把 Forma 包或二进制提交进仓库；生成物保留 `.forma` 源和版本记录；固定 `0.4.5`/tag，升级需重新跑验收 |
| 后端运行 | 以独立进程调用且不随服务分发 Forma 时，GPLv3 不因网络服务本身触发（无 AGPL 网络条款）；若后端生产镜像分发 Forma，或把 Forma WASM 作为库链入后端进程，则可能需要按 GPL 提供对应源码/许可，组合作品还可能被要求以 GPL 兼容方式分发 | 禁止后端运行时执行 `.forma`、禁止将 Forma 引入 `src/backend` 依赖或打包产物；维持 P1 约束"不新增 forma-video 引擎" |
| 分发 | 仅分发视频/GLB/PNG 不触发 Forma 的 GPL 源码义务；分发含 Forma 的工具链镜像/二进制则必须附许可证、版权声明与对应源码（固定 tag，无修改则指向该 tag） | 若未来制作含 Forma 的开发镜像，需单独登记第三方许可与源码提供方式；不复制 Forma 源码进项目代码 |

结论：在"离线构建期使用 CLI、后端与课程运行时不依赖、不分发 Forma"的约束下，许可证门槛可通过。若未来要求把 Forma 作为在线服务或打包分发，必须重新做法务评估，不能直接沿用本结论。

## 7. 刚体场景清单与不适合场景

### 7.1 适合：刚体/机械/几何道具

| 类别 | 候选资产 | 说明 |
| --- | --- | --- |
| 滑梯与游乐设施 | 滑梯支架、斜坡、护栏、攀爬架、台阶 | 本次已产出支架/斜坡；现有 `slide` 动作可驱动 |
| 磁铁与物理教具 | 蹄形/条形磁铁、磁极块、铁屑盒（静态几何） | 本次已产出蹄形磁铁；`magnet-attract` 模板可消费 |
| 几何与数学教具 | 立方体/长方体/圆柱/圆锥/球、七巧板、积木、算珠、尺子/三角板、天平、时钟、数字块 | 以 `box/cyl/cone/sphere/torus/extrude2d/revolve` 为主，尺寸精确可控 |
| 机械与简单结构 | 齿轮、滑轮、杠杆/跷跷板、轮子、小车车体、轨道、管道、桥/拱门、风扇静态叶片 | `gear/pipe/arc_tube/pattern/mirror` 可覆盖；运动由现有动作函数或 Blender 动画驱动 |
| 场景与容器 | 桌子、椅子、书架、围栏、房子外壳、箱子/抽屉、画框、花盆、工具外形 | 静态刚体，材质与色板可控；适合作为背景或可操作道具 |
| 简单符号化物体 | 太阳、云朵轮廓、星星、简单食物/水果外形 | 仅限几何化外形，不追求有机细节 |

### 7.2 不适合：有机角色/复杂动作

| 类别 | 不适用原因 | 继续使用的方案 |
| --- | --- | --- |
| 小熊/小兔等有机角色 | 需要圆润有机曲面、耳朵/脸部表情、毛绒质感与角色绑定；Forma 以多面体/水密实体建模为主，不提供骨骼、蒙皮与角色动画 | 保留现有 Blender 模板角色（`bear-slide`、`bear-dribble`）或 Remotion 2D 角色 |
| 多关节角色动作（拍球、挥手、攀爬） | 需要骨架、权重、关键帧与接触关系；Forma 只输出静态 GLB，不包含动画/约束/物理 | Blender 模板 + 动作烘焙 |
| 植物生长（`grow`） | 茎叶生长是形态变化/有机曲面，不是刚体变换 | Blender `plant-growth` 模板或 2D/白板动画 |
| 水循环、流体、雨滴、烟雾、粒子 | 需要流体/粒子/体积效果与形变，不属于刚体建模 | Blender 模板/2D 场景；Forma 仅可做烧杯、云朵等静态容器轮廓 |
| 布料、绳子、旗帜、头发 | 需要软体/布料模拟或曲线形变 | Blender 或 2D 动画 |
| 白板手绘笔画、2D 插画 | 属于矢量/手绘动画链路，不是 3D 资产 | 现有 SVG/白板/Remotion 链路 |
| 高模雕刻、有机拓扑、UV 贴图与烘焙 PBR | Forma 适合程序化受控几何，不适合雕刻与复杂贴图资产 | Blender 建模/雕刻与材质流程 |

## 8. 决策结论

1. **采用 F1 作为刚体道具的离线资产路线**：`.forma` 源入库、离线构建期生成 GLB（及仅用于验收的 4-view PNG），由 Three.js 或 Blender 消费；固定 `forma-3d@0.4.5` / tag `afa9ca56b33616542f741b6ebda256ad27cc92d1`。后续按 P1 第 7 项补构建期生成与 CI 校验时，再决定是否把 GLB 纳入课程模板资产目录。
2. **F2 作为已验证备选**：GLB 导入 Blender 5.3 后坐标/尺寸/材质稳定，可直接进入模板副本；正式使用前需美术确认风格与模板流程。
3. **不进入运行时链路**：不新增 `forma-video` 视频引擎，后端不执行任意 `.forma` 文本，不在生产镜像中打包/分发 Forma；因此当前无需在课程服务中增加 Forma 依赖。
4. **有机角色与复杂动作继续走 Blender/Remotion**：Forma 只承担刚体、机械和几何道具；不把角色、植物生长、流体或白板笔画迁移到 Forma。
5. **待补门槛**：Blender 手工 GUI 建模人工计时、美术对 4-view/GLB 的观感评分尚未执行；这两项属于人工验证，不影响离线工具链与许可证边界结论，但正式扩大资产范围前应补记录。

## 9. 复现命令

```bash
cd /d/project/github/ai-growth-companion
export HTTP_PROXY=http://127.0.0.1:10808 HTTPS_PROXY=http://127.0.0.1:10808
for name in slider-frame ramp magnet; do
  npx -y forma-3d@0.4.5 eval --strict --critique --scene \
    --out docs/design/forma-poc/out/$name.glb \
    --render docs/design/forma-poc/out/$name.png --view quad \
    docs/design/forma-poc/src/$name.forma
done
sha256sum docs/design/forma-poc/out/*.glb

# Three.js 预览 + 现有动作驱动
NODE_PATH="D:\project\github\ai-growth-companion\src\video-remotion\node_modules" \
  npx --prefix src/video-remotion esbuild docs/design/forma-poc/verify-glb.ts \
  --bundle --platform=node --format=esm --outfile=docs/design/forma-poc/.tmp/verify-glb.mjs
node docs/design/forma-poc/.tmp/verify-glb.mjs

# Blender 5.3 导入验证与程序化建模基线
"/d/Program Files/Blender Foundation/Blender 5.3/blender.exe" -b --factory-startup \
  --python docs/design/forma-poc/blender_import_check.py
"/d/Program Files/Blender Foundation/Blender 5.3/blender.exe" -b --factory-startup \
  --python docs/design/forma-poc/blender_equiv_build.py
```
