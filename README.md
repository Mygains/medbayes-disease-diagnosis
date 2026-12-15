# MedBayes Lab：基于贝叶斯网络的疾病诊断系统

面向《人工智能导论》知识表达与推理实验的教学项目。系统使用课程 `ddrplus.js` 呼吸道子集，从零实现贝叶斯网络的 CPT 估计、因子运算、变量消元精确推理、测试集评估与可解释诊断界面。

> 仅用于课程教学，不构成医疗建议或临床决策依据。

## 在线体验与仓库

- GitHub 仓库：<https://github.com/Mygains/medbayes-disease-diagnosis>
- 在线页面：<https://mygains.github.io/medbayes-disease-diagnosis/>
- 实验报告：[report/实验报告.docx](report/实验报告.docx) · [report/实验报告.md](report/实验报告.md)

## 项目亮点

- **只聚焦贝叶斯网络**：17 节点结构由 1 个五值疾病类别节点与 16 个二值证据节点组成。
- **从零实现核心算法**：不依赖任何机器学习或图模型库，`src/core.js` 显式实现 CPT 估计、因子受限、因子相乘、求和消元与归一化。
- **三态证据交互**：每项证据都可以设为“未知 / 是 / 否”，直观展示“未观测”不等于“阴性”。
- **可解释推理过程**：显示每步消元的因子作用域、中间表行数，以及前两名疾病之间的证据对数似然比贡献。
- **完整留出集评估**：在 1,000 条测试病例上实时计算准确率、Macro F1、混淆矩阵、分类别指标、证据组消融与平滑系数敏感性。
- **零第三方运行时依赖**：原生 HTML、CSS 与 JavaScript，直接打开 `index.html` 或使用本地静态服务器即可运行。

![诊断工作台](screenshots/01-diagnosis.png)

## 核心算法

模型采用课程教程的条件独立结构：

```text
疾病类别 Disease（5 类）
   ├── 症状证据 12 项
   └── 风险因素 4 项
```

联合分布分解为：

```text
P(D, E1, ..., E16) = P(D) × ∏ P(Ei | D)
```

实现按以下步骤完成：

1. **解码数据**：将每条 `[年龄, 性别, 疾病索引, 证据位掩码]` 展开为可读的 16 项 0/1 证据。
2. **估计 CPT**：只用 4,000 条训练记录计数，并使用拉普拉斯平滑（默认 `α = 1`）：

   ```text
   P(D = d) = (count(d) + α) / (N + α × 5)
   P(Ei = 1 | D = d) = (count(Ei = 1, D = d) + α) / (count(D = d) + 2α)
   ```

3. **构造因子**：每个 CPT 表示为一个显式赋值表 `{ vars, rows }`，固定已观测证据并移除对应列。
4. **变量消元**：对每个隐藏变量，把包含它的因子相乘，再对该变量的取值求和，并把新因子放回。
5. **归一化**：除以证据联合概率 `Z`，得到五类疾病的后验分布并按概率降序输出。
6. **解释与评估**：用对数似然比分解疾病间对数几率变化，并在留出集计算准确率、F1 和混淆矩阵。

## 运行方法

### 方式一：直接打开

双击根目录的 `index.html`。项目不依赖网络、后端、API Key 或第三方包，离线也可以运行。

### 方式二：本地静态服务器

```bash
node scripts/serve.cjs
```

浏览器访问 `http://127.0.0.1:4173/`。也可使用：

```bash
python -m http.server 4173
```

### 自动化测试

```bash
node tests/bayes.test.cjs
# 或
npm test
```

测试共 14 项，覆盖数据解码、CPT 归一化、拉普拉斯平滑、因子手算、单个证据的贝叶斯公式、与穷举 oracle 对比、不同消元顺序一致性、缺失证据语义、留出集指标与对数几率恒等式。

## 实验结果

以下结果均由系统在页面加载时实时计算，与报告一致：

| 指标 | 结果 |
| --- | ---: |
| 训练集 / 测试集 | 4,000 / 1,000 |
| 疾病类别 | 5 类，每类 800 / 200 |
| 二值证据 | 12 项症状 + 4 项风险因素 |
| 测试准确率 | 97.8%（978 / 1,000） |
| Macro F1 | 97.8% |
| 预测错误 | 22 例（2.2%） |
| 平均最高后验置信度 | 98.1% |

证据组消融结果：

| 输入证据 | 准确率 |
| --- | ---: |
| 全部 16 项证据 | 97.8% |
| 仅 12 项症状 | 96.3% |
| 仅 4 项风险因素 | 66.9% |
| 完全不观测（仅先验） | 20.0% |

示例病例 `test-547`：

- 完整观测 16 项证据：支气管炎 87.2%，肺炎 12.8%。
- 仅保留 7 项阳性证据，其余设为“未知”：肺炎 54.2%，支气管炎 45.8%，并触发 9 个隐藏变量的消元步骤。

这说明“未观测”会作为隐藏变量被积分掉，与明确观测到“否”具有不同语义。

## 页面截图

| 诊断工作台 | 缺失证据与变量消元 |
| --- | --- |
| ![诊断工作台](screenshots/01-diagnosis.png) | ![缺失证据](screenshots/02-missing-evidence.png) |

| 网络结构与 CPT | 留出集评估 |
| --- | --- |
| ![网络与 CPT](screenshots/03-network-cpt.png) | ![模型评估](screenshots/04-model-evaluation.png) |

## 项目结构

```text
.
├── index.html                  # 单页交互系统
├── assets/
│   ├── app.js                  # 界面渲染、交互、导出与评估图表
│   └── styles.css              # 响应式界面样式
├── src/
│   └── core.js                 # 贝叶斯网络与变量消元核心（浏览器 / Node 共用）
├── data/
│   └── ddxplus.js              # 课程提供的 DDXPlus 教学子集
├── tests/
│   └── bayes.test.cjs          # 14 项自动化检查
├── scripts/
│   └── serve.cjs               # 零依赖本地静态服务器
├── screenshots/                # 项目实际运行截图
└── report/                     # Markdown 与 Word 实验报告
```

## 数据来源与使用边界

- **数据集**：DDXPlus 呼吸道教学子集，5 类疾病、16 项二值证据、4,000 条训练记录与 1,000 条测试记录。
- **原始工作**：Tchango et al., *DDXPlus: A new dataset for automated medical diagnosis*, NeurIPS 2022 Datasets & Benchmarks Track。
- **项目地址**：<https://github.com/mila-iqia/ddxplus>。
- **许可说明**：课程数据按其原始发布协议 CC BY 4.0 署名使用；代码采用 MIT License。

模型边界：

1. 模型在 5 类互斥疾病中做单选，不支持共病。
2. 给定疾病后假设各证据条件独立，忽略了症状间相关性。
3. 网络边表示概率分解方向，不代表医学因果关系。
4. 训练与测试类别按每类 800 / 200 等量抽样，先验不代表真实发病率；高分只代表在该封闭教学子集和模型假设下的表现。
5. 本系统仅用于知识表达课程实验，不可用于真实医疗诊断。

## 参考材料

- 课程知识表达与推理教程：<https://relumeow.top/AIIntroduceCourse/ch4-kr/tutorial.html>
- 课程交互 Playground：<https://relumeow.top/AIIntroduceCourse/ch4-kr/playground.html>
- DDXPlus 官方项目：<https://github.com/mila-iqia/ddxplus>

## License

代码采用 [MIT License](LICENSE)。`data/ddxplus.js` 的版权与许可遵循其原始 DDXPlus 发布协议（CC BY 4.0）。
