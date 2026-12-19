# ADR-0011：provenance 退役——声明唯一归属，扫描纯化为观测，段改动走清单+通道

- **状态**：Accepted（Owner 2026-12-19 定案）
- **日期**：2026-12-19
- **关联**：现行条文 [module-boundaries.md §0](../architecture/module-boundaries.md)；[ADR-0001](0001-forge-console-four-layer-plan.md) 决策 2 与 [ADR-0009](0009-three-dimension-model.md) 决策 2 的 first-party/third-party 标签口径被本决策收编（归属唯一标签 = declared，边界语义与三维模型保留）；[ADR-0002](0002-asset-model-v2-files-and-compositions.md)、[ADR-0006](0006-asset-page-four-slices.md)、[ADR-0007](0007-version-tree-registry-only.md)；与 [ADR-0008](0008-segments-file-wrapping.md) 的边界：段级对象（文件内几行）不包装成资产（见决策 7），0008 的非文件平台对象包装不受影响

## 背景

采集器在扫描时给记录盖 `provenance: first-party | third-party`，与 registry.d 声明盖的 `declared` 戳语义重复。快照实测（2026-12-16，224 记录）：可声明资产上两标签 1:1（112 first-party = 87 declared + 25 机器派生观测；112 third-party 全部未声明）；唯一差集是 25 个观测记录（custom/env/project/service），而 intake 的 `INTAKE_SKIP_KINDS` 恰为这四个 kind——provenance 的真实职能只剩「货架判定」「观测标记」「同源判定」三个可替代项。双标签还制造了「自建未声明」中间态，催生独立的 Intake 收编页与文件页三类标签。

另：Files 切片 1:1 渲染记录，同文件多行——`~/.claude/settings.json` 一个文件 17 条（14 hook-registration + 2 custom + 1 env）、owned.yaml 被 7 条「未匹配声明」合成诊断占成假文件行、multica agent URI 被拆 1 agent + N mcp-endpoint。扫描器沿用「扫出来就是资产」旧语义，与 ADR-0007「文件是文件、资产是资产」相抵。

## 决策（Owner 2026-12-19 逐项定案）

1. **provenance 全量删除**（schema/采集器/UI/API）：扫描器纯化为按配置路径扫文件、产观测记录，不带归属标签。hooks 的 `devforge/hindsight/other` id 分类保留——它是身份段（registry.d 靠 idPrefix 匹配），不是归属戳。
2. **declared 是唯一归属标签，盖章路径唯一 = registry.d**：overlay 命中 → 盖 `payload.registry = { declared: true, declaredBy, declaredPlatforms? }`；未命中 = 未声明 = 外部，无中间态。单文件条目（`match.ids`）= 手动 declare；域条目（`pathPrefix`）= 批量 + 自动收编域内新文件——同一本账的两种条目形状，都走同一 overlay。
3. **Intake 页退役**：候选概念随中间态消失；确认机制保留为文件页未声明行上的 declare 动作（`POST /api/declare`，复用 confirmIntake/备份/读回校验机制）。
4. **真源库条件改 declared-only**（对齐 ADR-0002 阶段 E store 降级），观测类去归属标签：不进库、不进对账、不 declare，靠 kind 区分；自动采纳分支随之退役。
5. **Files 切片按文件坐标去重**：一文件一行，行尾标签注明扫到它的采集器（多采集器预留）；`registry:unmatched-*` 合成诊断不进文件层；文件级 declared = 该路径任一记录 declared（过渡口径）。
6. **同源判定改 declared 同态**：技能部署位置配对从「provenance 相同」改为「declared 状态相同 ∧ 非外部」。
7. **段级资产裁定：不做段文件化（否决项，防复议）**。hooks 链单路径：自建面 = 现有组合（清单 `bootstrap/hooks-registration.json` + 引擎 + 规则/脚本，已声明、git 历史承载版本）；生效通道 = 安装器 `registry-patch.js`（verify/merge 为判定与修复的**唯一实现**）；settings.json = 多主人共享平台文件，文件层一行、**永远未声明**、只观测；挂载点记录 = 观测记录；`devforge-hook-registrations` idPrefix 段声明条目删除。**漂移一条路径**（复用 patch-drift 模板）：判定 = verify（补 `--json`）→ reconcile 条目 `hook-registration-drift` → 修复 = 重跑安装器 merge（confirm 门）。settings.json 永不成为真源（不进树、无 adopt 通道）；想要的落点改动回流 = 修订清单 + 重跑安装器。
8. **不引入「观测项」新概念（否决项）**：扫描产物统一是文件记录（观测，ADR-0009 决策 1），唯一分类 declared/未声明；观测性由 kind 表达；行为差异挂通道（各自 reconcile 条目），不挂标签——防止三标签结构变名回归。
9. **「文件内段改动」通用范式（standing pattern，未来同类场景锚定）**：自建面 = 真源文件（清单/patch 脚本，进声明与 git 历史）→ 结构化通道 = 安装器/applier（判定与修复唯一实现，幂等、按所有权整块替换，身份锚所有权不锚内容相似度）→ 落点只观测（宿主文件永不声明、永不成为真源、不进树）→ 对账一条 = reconcile 条目消费通道判定、修复动作触发通道。

## 备选方案与否决理由

- **保留双标签**：与 declared 在可声明资产上 1:1，唯一差集是观测类，kind 已能区分；中间态催生 intake 独立页与三标签文件页。
- **账本负声明（`external: true`）标货架**：intake 退役后外部文件不进任何队列，uncovered/ledger 名册检查只看 declared，负声明没有消费方——不引入。
- **段文件化（wrapper 段文件 + 组合壳）**：资产 = 组合、成员是真文件，数据模型不支持段作为成员且无必要——挂载点变更历史由清单 git 历史承载，行级版本粒度收益≈0，通道成本（选择器/结构化写/组合壳）为负资产。
- **文本行级写（内容相似度幂等，"搜到就不写"）**：身份只能锚所有权不能锚内容——内容相同≠同一条（不同 event 的相同命令是两个资产），内容不同≠不是同一条（引擎升级换命令 → 重复部署、hook 双触发）。安装器按所有权整块替换 + 命令全等判幂等（SEE-1636 SPEC-013/014）是唯一正确形状。
- **漂移感知三层（每轮扫描 + verify + console 自算）**：违反单一实现；收敛为安装器 verify 单实现，console 只消费与触发。

## 后果与代价

- **收益**：归属单一答案；文件层干净（224 记录 → ~189 文件行，settings.json 一行）；Intake 页退役；声明面收敛到真实自建文件；hooks 判定/修复单一实现；「未登记」中间态消失。
- **代价与约束**：schema 破坏性变更（provenance 删除；旧快照/外部 push 的多余字段被非 strict zod strip，向后兼容）；Overview「自建 N/M」语义改「已声明 N/M」；first-party-store 自动采纳分支退役；服务启停门改 declared（grepai-watch-seed / multica-telegram-notifier / toolchain-start-all 已补单文件声明）。
- **风险与边界**：内容指纹不含 provenance 与 registry 戳（custom 除外）——未声明 custom 不再打 `declared:false` 后指纹一次性变化，由 store 淡出吸收；文件级 declared 取「任一记录 declared」的归并口径（呈现层口径；段级记录不包装、不单独声明，见决策 7）。
