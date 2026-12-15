(function () {
  'use strict';

  const core = window.BayesCore;
  const raw = window.DDXPLUS;

  const DISEASE_COLORS = {
    urti: '#0f766e',
    bron: '#2563eb',
    pneu: '#e11d48',
    flu: '#d97706',
    sinu: '#7c3aed'
  };
  const VALID_VIEWS = ['workspace', 'network', 'evaluation', 'about'];
  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));
  const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

  const state = {
    dataset: null,
    network: null,
    prior: [],
    priorMap: {},
    trainCounts: {},
    evaluation: null,
    alphaResults: [],
    ablationResults: [],
    caseIndex: 547,
    row: null,
    evidence: {},
    mode: 'full',
    selectedFeature: 'E_123',
    inference: null,
    explanation: null,
    toastTimer: null,
    initialized: false
  };

  function escapeHtml(value) {
    return String(value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  function diseaseColor(label) {
    return DISEASE_COLORS[label] || '#0f766e';
  }

  function formatPercent(probability, digits = 1) {
    if (probability > 0 && probability < 0.0005) return '<0.1%';
    return `${(probability * 100).toFixed(digits)}%`;
  }

  function formatPercentPointDelta(probability, baseline) {
    const delta = (probability - baseline) * 100;
    if (Math.abs(delta) < 0.05) return '0.0 pp';
    return `${delta > 0 ? '+' : '−'}${Math.abs(delta).toFixed(1)} pp`;
  }

  function signed(value, digits = 2) {
    return `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(digits)}`;
  }

  function formatNumber(value) {
    return new Intl.NumberFormat('zh-CN').format(value);
  }

  function hexToRgba(hex, alpha) {
    const normalized = hex.replace('#', '');
    const number = parseInt(normalized, 16);
    const red = (number >> 16) & 255;
    const green = (number >> 8) & 255;
    const blue = number & 255;
    return `rgba(${red}, ${green}, ${blue}, ${alpha.toFixed(3)})`;
  }

  function shortScopeName(variable) {
    return variable === 'Disease' ? 'D' : variable;
  }

  function scopeToPills(vars) {
    if (!vars.length) return '<span class="scope-pill">标量</span>';
    if (vars.length === 1) {
      return `<span class="scope-pill">${escapeHtml(shortScopeName(vars[0]))}</span>`;
    }
    return vars
      .map((variable) => `<span class="scope-pill">${escapeHtml(shortScopeName(variable))}</span>`)
      .join('<span class="scope-plus">×</span>');
  }

  function showToast(message) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 2400);
  }

  /* ------------------------------------------------------------------ */
  /* Initialization and model training                                   */
  /* ------------------------------------------------------------------ */

  function initialize() {
    try {
      state.dataset = core.decodeDataset(raw);
      state.network = core.estimateNetwork(
        state.dataset.train,
        state.dataset.binaryFeatures,
        state.dataset.labels,
        1
      );
      core.validateNetwork(state.network);
      state.prior = core.getPrior(state.network);
      state.priorMap = Object.fromEntries(state.prior.map((item) => [item.value, item.p]));
      state.trainCounts = core.countLabels(state.dataset.train);

      state.evaluation = core.evaluateNetwork(
        state.network,
        state.dataset.test,
        state.dataset.labels,
        state.dataset.featureKeys
      );

      state.alphaResults = [0.1, 0.5, 1, 2, 5, 10].map((alpha) => {
        const candidate = core.estimateNetwork(
          state.dataset.train,
          state.dataset.binaryFeatures,
          state.dataset.labels,
          alpha
        );
        const evaluation = core.evaluateNetwork(
          candidate,
          state.dataset.test,
          state.dataset.labels,
          state.dataset.featureKeys
        );
        return { alpha, accuracy: evaluation.accuracy, macroF1: evaluation.macroF1 };
      });

      const symptomKeys = state.dataset.binaryFeatures
        .filter((feature) => feature.type === 'symptom')
        .map((feature) => feature.k);
      const riskKeys = state.dataset.binaryFeatures
        .filter((feature) => feature.type === 'risk')
        .map((feature) => feature.k);

      state.ablationResults = [
        {
          key: 'all',
          label: '全部证据',
          detail: '12 项症状 + 4 项风险',
          features: state.dataset.featureKeys,
          start: '#0f766e',
          end: '#41b3a6'
        },
        {
          key: 'symptom',
          label: '仅症状',
          detail: '12 项二值症状',
          features: symptomKeys,
          start: '#2563eb',
          end: '#70a1f3'
        },
        {
          key: 'risk',
          label: '仅风险因素',
          detail: '吸烟 / COPD / 二手烟 / 接触史',
          features: riskKeys,
          start: '#d97706',
          end: '#efb252'
        },
        {
          key: 'none',
          label: '完全不观测',
          detail: '仅使用疾病先验',
          features: [],
          start: '#64748b',
          end: '#9aa8ba'
        }
      ].map((group) => {
        const evaluation = core.evaluateNetwork(
          state.network,
          state.dataset.test,
          state.dataset.labels,
          group.features
        );
        return {
          ...group,
          accuracy: evaluation.accuracy,
          macroF1: evaluation.macroF1,
          averageConfidence: evaluation.averageConfidence
        };
      });

      renderStaticDatasetInfo();
      renderEvidenceGroups();
      renderFeatureSelect();
      renderPrior();
      renderNetwork();
      renderCPT();
      renderEvaluation();
      bindEvents();
      loadCase(547, { silent: true });
      switchView(viewFromHash(), { syncHash: false });

      const status = $('#model-status');
      status.classList.remove('is-loading');
      status.querySelector('span').textContent = '模型已就绪 · α = 1';
      state.initialized = true;
    } catch (error) {
      console.error(error);
      const status = $('#model-status');
      status.querySelector('span').textContent = '初始化失败';
      showToast(`初始化失败：${error.message}`);
      $('#diagnosis-summary').textContent = `初始化失败：${error.message}`;
    }
  }

  function renderStaticDatasetInfo() {
    $('#metric-train').textContent = formatNumber(state.dataset.train.length);
    $('#metric-test').textContent = formatNumber(state.dataset.test.length);
    $('#metric-accuracy').textContent = formatPercent(state.evaluation.accuracy);
  }

  /* ------------------------------------------------------------------ */
  /* Evidence editor                                                     */
  /* ------------------------------------------------------------------ */

  function evidenceItemHtml(feature) {
    return `
      <div class="evidence-item" data-key="${escapeHtml(feature.k)}">
        <div class="evidence-item-head">
          <span class="evidence-item-name" title="${escapeHtml(feature.n)}">${escapeHtml(feature.n)}</span>
          <span class="evidence-item-code">${escapeHtml(feature.k)}</span>
        </div>
        <div class="tri-toggle" role="group" aria-label="${escapeHtml(feature.n)}证据状态">
          <button type="button" data-value="unknown" aria-pressed="false">未知</button>
          <button type="button" data-value="1" aria-pressed="false">是</button>
          <button type="button" data-value="0" aria-pressed="false">否</button>
        </div>
      </div>`;
  }

  function renderEvidenceGroups() {
    const symptomFeatures = state.dataset.binaryFeatures.filter((feature) => feature.type === 'symptom');
    const riskFeatures = state.dataset.binaryFeatures.filter((feature) => feature.type === 'risk');
    $('#evidence-groups').innerHTML = `
      <section class="evidence-group" aria-label="症状">
        <h3 class="evidence-group-title">症状证据 · ${symptomFeatures.length} 项</h3>
        <div class="evidence-grid">${symptomFeatures.map(evidenceItemHtml).join('')}</div>
      </section>
      <section class="evidence-group" aria-label="风险因素">
        <h3 class="evidence-group-title">风险因素 · ${riskFeatures.length} 项</h3>
        <div class="evidence-grid">${riskFeatures.map(evidenceItemHtml).join('')}</div>
      </section>`;
  }

  function updateEvidenceAppearance() {
    const observed = Object.keys(state.evidence).length;
    $('#observed-count').textContent = `${observed} / ${state.dataset.featureKeys.length} 已观测`;

    $$('.evidence-item').forEach((item) => {
      const key = item.dataset.key;
      const known = hasOwn(state.evidence, key);
      const value = known ? state.evidence[key] : null;
      item.classList.toggle('is-positive', known && value === 1);
      item.classList.toggle('is-negative', known && value === 0);
      $$('.tri-toggle button', item).forEach((button) => {
        const buttonValue = button.dataset.value;
        const selected =
          (buttonValue === 'unknown' && !known) ||
          (buttonValue === '1' && known && value === 1) ||
          (buttonValue === '0' && known && value === 0);
        button.classList.toggle('is-selected', selected);
        button.setAttribute('aria-pressed', String(selected));
      });
    });

    const modeMap = { full: 'preset-full', positive: 'preset-positive', clear: 'preset-clear' };
    ['preset-full', 'preset-positive', 'preset-clear'].forEach((id) => {
      $(`#${id}`).classList.toggle('is-active', modeMap[state.mode] === id);
    });
  }

  function updateCaseContext() {
    const row = state.row;
    const diseaseName = state.dataset.diseaseNames[row.y];
    $('#case-context').innerHTML = `
      <span><strong>${escapeHtml(row.id)}</strong> · ${escapeHtml(row.x.age)} · ${row.sex}</span>
      <span class="reference-tag">参考标签：${escapeHtml(diseaseName)}</span>`;
  }

  function loadCase(index, options = {}) {
    const numeric = Number(index);
    if (!Number.isInteger(numeric) || numeric < 0 || numeric >= state.dataset.test.length) {
      showToast(`病例编号须为 0–${state.dataset.test.length - 1}`);
      return;
    }

    const row = state.dataset.test[numeric];
    state.caseIndex = numeric;
    state.row = row;
    state.evidence = core.evidenceFromRow(row, state.dataset.featureKeys);
    state.mode = 'full';
    $('#case-input').value = String(numeric);
    updateCaseContext();
    updateEvidenceAppearance();
    runInference();

    if (!options.silent) showToast(`已载入 ${row.id}（参考标签：${state.dataset.diseaseNames[row.y]}）`);
  }

  function applyPreset(mode) {
    if (!state.row) return;
    if (mode === 'full') {
      state.evidence = core.evidenceFromRow(state.row, state.dataset.featureKeys);
    } else if (mode === 'positive') {
      state.evidence = Object.fromEntries(
        Object.entries(state.row.evidence).filter(([, value]) => value === 1)
      );
    } else {
      state.evidence = {};
    }
    state.mode = mode;
    updateEvidenceAppearance();
    runInference();
  }

  function toggleEvidence(key, rawValue) {
    if (!state.dataset.featureKeys.includes(key)) return;
    if (rawValue === 'unknown') {
      delete state.evidence[key];
    } else {
      state.evidence[key] = Number(rawValue);
    }
    state.mode = 'custom';
    updateEvidenceAppearance();
    runInference();
  }

  /* ------------------------------------------------------------------ */
  /* Workspace results                                                   */
  /* ------------------------------------------------------------------ */

  function runInference() {
    if (!state.network) return;
    const evidence = {};
    for (const key of state.dataset.featureKeys) {
      if (hasOwn(state.evidence, key)) evidence[key] = state.evidence[key];
    }
    state.evidence = evidence;

    state.inference = core.infer(state.network, 'Disease', evidence);
    const posterior = state.inference.posterior;
    const top = posterior[0];
    const runnerUp = posterior[1];
    state.explanation = core.explainEvidence(state.network, evidence, top.value, runnerUp.value);

    renderDiagnosis();
    renderPosterior();
    renderDrivers();
    renderTrace();
  }

  function renderDiagnosis() {
    const result = state.inference;
    const top = result.posterior[0];
    const runnerUp = result.posterior[1];
    const topName = state.dataset.diseaseNames[top.value];
    const runnerName = state.dataset.diseaseNames[runnerUp.value];
    const disease = state.dataset.diseases.find((item) => item.k === top.value);
    const observed = Object.keys(state.evidence).length;
    const gap = (top.p - runnerUp.p) * 100;
    const referenceName = state.dataset.diseaseNames[state.row.y];
    const matchesReference = top.value === state.row.y;

    let confidenceText;
    if (top.p >= 0.95) confidenceText = `当前证据模式与${topName}高度一致`;
    else if (top.p >= 0.65) confidenceText = `当前证据明显更支持${topName}，但仍存在其他候选`;
    else confidenceText = `候选疾病的后验概率较接近，建议补充或复核证据`;

    const referenceText = matchesReference
      ? `参考标签为${referenceName}，预测一致。`
      : `参考标签为${referenceName}，当前预测不一致。`;

    $('#top-disease').textContent = topName;
    $('#top-code').textContent = disease.en;
    $('#top-probability').textContent = formatPercent(top.p);
    $('#diagnosis-summary').textContent = `${confidenceText}；${referenceText}`;
    $('#top-confidence-bar').style.width = `${Math.max(1.5, top.p * 100)}%`;
    $('#top-gap').textContent = `领先 ${runnerName} ${gap.toFixed(1)} 个百分点`;
    $('#evidence-impact-note').textContent =
      observed === 0
        ? '尚无观测证据，当前等于先验分布'
        : `已观测 ${observed} / ${state.dataset.featureKeys.length} 项证据`;
  }

  function renderPosterior() {
    const posterior = state.inference.posterior;
    $('#posterior-list').innerHTML = posterior
      .map((item, index) => {
        const name = state.dataset.diseaseNames[item.value];
        const color = diseaseColor(item.value);
        const delta = formatPercentPointDelta(item.p, state.priorMap[item.value] ?? 0.2);
        const width = item.p > 0 ? Math.max(item.p * 100, 0.7) : 0;
        return `
          <div class="posterior-row ${index === 0 ? 'is-top' : ''}" style="--disease-color:${color}">
            <div class="posterior-name">
              <strong>${escapeHtml(name)}</strong>
              <span>${escapeHtml(item.value)} · 较先验 ${delta}</span>
            </div>
            <div class="posterior-track" aria-hidden="true"><span style="width:${width}%"></span></div>
            <div class="posterior-value">${formatPercent(item.p)}</div>
          </div>`;
      })
      .join('');
  }

  function renderDrivers() {
    const posterior = state.inference.posterior;
    const top = posterior[0].value;
    const runnerUp = posterior[1].value;
    const topName = state.dataset.diseaseNames[top];
    const runnerName = state.dataset.diseaseNames[runnerUp];
    const explanation = state.explanation;
    const contributions = explanation.contributions.slice(0, 5);

    $('#driver-intro').innerHTML = `
      <strong>${escapeHtml(topName)}</strong> 相对 <strong>${escapeHtml(runnerName)}</strong>
      的后验对数几率变化为 <strong>${signed(explanation.llrSum)}</strong>；
      每一行是该证据贡献的 ln 似然比。`;

    if (!contributions.length) {
      $('#driver-list').innerHTML =
        '<div class="driver-empty">尚无已观测证据，所有疾病保持先验概率 20.0%。</div>';
      return;
    }

    const maxAbs = Math.max(...contributions.map((item) => Math.abs(item.llr)), 1e-9);
    $('#driver-list').innerHTML = contributions
      .map((item) => {
        const againstTop = item.favors !== top;
        const width = Math.max(7, (Math.abs(item.llr) / maxAbs) * 100);
        const valueLabel = item.value === 1 ? '阳性' : '阴性';
        const favoredName = againstTop ? runnerName : topName;
        return `
          <div class="driver-row ${againstTop ? 'is-against' : ''}">
            <div class="driver-name">
              <strong>${escapeHtml(item.name)}</strong>
              <small>${valueLabel} · 支持${escapeHtml(favoredName)}</small>
            </div>
            <div class="driver-track" aria-hidden="true"><span style="width:${width}%"></span></div>
            <div class="driver-score">${signed(item.llr)}</div>
          </div>`;
      })
      .join('');
  }

  function renderTrace() {
    const result = state.inference;
    const trace = result.trace;
    $('#trace-summary').innerHTML = `
      <span class="summary-chip">隐藏变量 <strong>${result.order.length}</strong></span>
      <span class="summary-chip">初始因子 <strong>${result.initialFactorCount}</strong></span>
      <span class="summary-chip">因子乘法 <strong>${result.multiplications}</strong></span>
      <span class="summary-chip">中间表峰值 <strong>${result.peakRows}</strong> 行</span>`;

    let html = '';
    if (!trace.length) {
      html += `
        <div class="trace-empty">
          当前 ${Object.keys(state.evidence).length} / ${state.dataset.featureKeys.length} 项证据均已观测，
          没有隐藏变量需要求和消元。推理器直接对 17 个受限因子逐项相乘，再除以证据联合概率
          Z = ${result.normalizer.toExponential(3)} 完成归一化。
        </div>`;
    } else {
      const rows = trace
        .map((step, index) => {
          const nodeName = state.dataset.featureNames[step.variable] || step.variable;
          return `
            <tr>
              <td>${index + 1}. ${escapeHtml(nodeName)}<br><span class="scope-pill">${escapeHtml(step.variable)}</span></td>
              <td>${step.inputScopes.map(scopeToPills).join('<span class="scope-plus"> · </span>')}</td>
              <td>${scopeToPills(step.productScope)} · <b>${step.productRows}</b> 行</td>
              <td>${scopeToPills(step.resultScope)} · <b>${step.resultRows}</b> 行</td>
            </tr>`;
        })
        .join('');
      html += `
        <table class="trace-table">
          <thead>
            <tr>
              <th>消元变量</th>
              <th>参与运算的因子作用域</th>
              <th>相乘后的中间因子</th>
              <th>求和后的新因子</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>`;
    }

    const factorPreview = result.initialFactors
      .map((factor) => {
        const label =
          factor.nodeId === 'Disease'
            ? 'P(Disease)'
            : `P(${factor.nodeId} | Disease)`;
        const scope = factor.vars.length
          ? factor.vars.map(shortScopeName).join(' × ')
          : '已全部固定';
        return `<div class="factor-preview"><b>${escapeHtml(label)}</b>${escapeHtml(scope)} · ${factor.rows} 行</div>`;
      })
      .join('');

    html += `
      <details class="trace-factor-details">
        <summary>查看推理开始时的 ${result.initialFactorCount} 个受限因子</summary>
        <div class="factor-preview-grid">${factorPreview}</div>
      </details>`;
    $('#trace-content').innerHTML = html;
  }

  /* ------------------------------------------------------------------ */
  /* Network and CPT                                                     */
  /* ------------------------------------------------------------------ */

  function renderPrior() {
    $('#prior-list').innerHTML = state.prior
      .map(
        (item) => `
          <div class="prior-row" style="--disease-color:${diseaseColor(item.value)}">
            <strong>${escapeHtml(state.dataset.diseaseNames[item.value])}</strong>
            <div class="mini-track" aria-hidden="true"><span style="width:${item.p * 100}%"></span></div>
            <b>${formatPercent(item.p, 0)}</b>
          </div>`
      )
      .join('');
  }

  function renderNetwork() {
    const allFeatures = state.dataset.binaryFeatures;
    const symptoms = allFeatures.filter((feature) => feature.type === 'symptom');
    const risks = allFeatures.filter((feature) => feature.type === 'risk');
    const slots = new Array(allFeatures.length).fill(null);
    const riskSlots = [2, 6, 10, 14];
    riskSlots.forEach((slot, index) => {
      if (risks[index]) slots[slot] = risks[index];
    });
    let symptomIndex = 0;
    for (let index = 0; index < slots.length; index += 1) {
      if (!slots[index] && symptoms[symptomIndex]) slots[index] = symptoms[symptomIndex++];
    }

    const centerX = 480;
    const centerY = 336;
    const radiusX = 372;
    const radiusY = 264;
    const nodeWidth = 138;
    const nodeHeight = 44;

    const positions = slots.map((feature, index) => {
      const angle = (-90 + index * (360 / slots.length)) * (Math.PI / 180);
      return {
        feature,
        x: centerX + radiusX * Math.cos(angle),
        y: centerY + radiusY * Math.sin(angle)
      };
    });

    const edges = positions
      .map(({ feature, x, y }) => {
        const selected = feature.k === state.selectedFeature;
        return `<line class="network-edge ${selected ? 'is-selected' : ''}" x1="${centerX}" y1="${centerY}" x2="${x}" y2="${y}"></line>`;
      })
      .join('');

    const nodes = positions
      .map(({ feature, x, y }) => {
        const selected = feature.k === state.selectedFeature;
        const isRisk = feature.type === 'risk';
        return `
          <g class="network-node ${isRisk ? 'is-risk' : ''} ${selected ? 'is-selected' : ''}"
             data-feature="${escapeHtml(feature.k)}" tabindex="0" role="button"
             aria-label="查看 ${escapeHtml(feature.n)} 的条件概率表">
            <rect x="${(x - nodeWidth / 2).toFixed(1)}" y="${(y - nodeHeight / 2).toFixed(1)}"
                  width="${nodeWidth}" height="${nodeHeight}" rx="12"></rect>
            <circle class="node-dot" cx="${(x - 51).toFixed(1)}" cy="${(y - 4).toFixed(1)}" r="4"></circle>
            <text class="node-name" x="${(x - 39).toFixed(1)}" y="${(y - 1).toFixed(1)}">${escapeHtml(feature.n)}</text>
            <text class="node-code" x="${(x - 39).toFixed(1)}" y="${(y + 13).toFixed(1)}">${escapeHtml(feature.k)}</text>
          </g>`;
      })
      .join('');

    $('#network-canvas').innerHTML = `
      <svg viewBox="0 0 960 660" role="img" aria-label="包含一个疾病节点和十六个证据节点的贝叶斯网络结构图">
        <defs>
          <linearGradient id="diseaseNodeGradient" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#0d3941"></stop>
            <stop offset="100%" stop-color="#0f766e"></stop>
          </linearGradient>
        </defs>
        <circle class="network-center-ring" cx="${centerX}" cy="${centerY}" r="110"></circle>
        <circle class="network-center-ring" cx="${centerX}" cy="${centerY}" r="90" stroke-dasharray="3 6"></circle>
        ${edges}
        <g class="network-center" aria-label="疾病类别节点，取值域包含五种疾病">
          <rect x="${centerX - 88}" y="${centerY - 39}" width="176" height="78" rx="22" fill="url(#diseaseNodeGradient)"></rect>
          <text x="${centerX}" y="${centerY - 8}" text-anchor="middle" fill="white" font-size="16" font-weight="700">疾病类别</text>
          <text x="${centerX}" y="${centerY + 13}" text-anchor="middle" fill="rgba(255,255,255,.68)" font-size="10.5" font-family="Cascadia Code, Consolas, monospace">Disease · 5 类</text>
        </g>
        ${nodes}
      </svg>`;
  }

  function renderFeatureSelect() {
    $('#feature-select').innerHTML = state.dataset.binaryFeatures
      .map(
        (feature) =>
          `<option value="${escapeHtml(feature.k)}" ${feature.k === state.selectedFeature ? 'selected' : ''}>${escapeHtml(feature.k)} · ${escapeHtml(feature.n)}</option>`
      )
      .join('');
  }

  function selectFeature(key) {
    if (!state.dataset.binaryFeatures.some((feature) => feature.k === key)) return;
    state.selectedFeature = key;
    $('#feature-select').value = key;
    renderNetwork();
    renderCPT();
  }

  function renderCPT() {
    const key = state.selectedFeature;
    const feature = state.dataset.binaryFeatures.find((item) => item.k === key);
    const node = state.network.nodes.find((item) => item.id === key);
    if (!feature || !node) return;

    $('#cpt-title').textContent = `${feature.k} · ${feature.n}`;
    $('#cpt-explainer').textContent =
      `在给定疾病类别的条件下，观察到“${feature.n} = 是/否”的概率。使用 α = ${state.network.alpha} 的拉普拉斯平滑，表中同时给出反推的训练阳性计数。`;

    const rows = state.dataset.labels
      .map((label) => {
        const positiveProbability = core.cptProbability(state.network, key, label, 1);
        const negativeProbability = core.cptProbability(state.network, key, label, 0);
        const total = state.trainCounts[label] || 0;
        const positiveCount = Math.round(
          positiveProbability * (total + 2 * state.network.alpha) - state.network.alpha
        );
        return `
          <tr>
            <td>${escapeHtml(state.dataset.diseaseNames[label])}</td>
            <td class="num">${positiveCount} / ${total}</td>
            <td class="num">
              <span class="cpt-bar"><i style="width:${Math.max(3, positiveProbability * 46).toFixed(1)}px"></i>${formatPercent(positiveProbability)}</span>
            </td>
            <td class="num">
              <span class="cpt-bar is-negative"><i style="width:${Math.max(3, negativeProbability * 46).toFixed(1)}px"></i>${formatPercent(negativeProbability)}</span>
            </td>
          </tr>`;
      })
      .join('');

    $('#cpt-table').innerHTML = `
      <table class="cpt-table">
        <thead>
          <tr><th>疾病</th><th>训练阳性</th><th>P(${escapeHtml(feature.n)}=是 | 疾病)</th><th>P(${escapeHtml(feature.n)}=否 | 疾病)</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>`;
  }

  /* ------------------------------------------------------------------ */
  /* Evaluation view                                                     */
  /* ------------------------------------------------------------------ */

  function renderEvaluation() {
    const evaluation = state.evaluation;
    $('#eval-kpis').innerHTML = `
      <article class="eval-kpi">
        <div class="eval-kpi-icon">ACC</div>
        <div class="eval-kpi-copy"><span>测试准确率</span><strong>${formatPercent(evaluation.accuracy)}</strong><small>${evaluation.correct} / ${evaluation.total} 例预测正确</small></div>
      </article>
      <article class="eval-kpi">
        <div class="eval-kpi-icon">F1</div>
        <div class="eval-kpi-copy"><span>Macro F1</span><strong>${formatPercent(evaluation.macroF1)}</strong><small>五类疾病宏平均</small></div>
      </article>
      <article class="eval-kpi">
        <div class="eval-kpi-icon">ERR</div>
        <div class="eval-kpi-copy"><span>预测错误</span><strong>${evaluation.errors}</strong><small>错误率 ${formatPercent(1 - evaluation.accuracy)}</small></div>
      </article>
      <article class="eval-kpi">
        <div class="eval-kpi-icon">CONF</div>
        <div class="eval-kpi-copy"><span>平均最高置信度</span><strong>${formatPercent(evaluation.averageConfidence)}</strong><small>每例 top-1 后验的均值</small></div>
      </article>`;

    renderConfusionMatrix();
    renderClassMetrics();
    renderAblationChart();
    renderAlphaChart();
  }

  function renderConfusionMatrix() {
    const evaluation = state.evaluation;
    const labels = evaluation.labels;
    const matrix = evaluation.matrix;
    const maxCorrect = Math.max(...labels.map((_, index) => matrix[index][index]), 1);
    let maxWrong = 1;
    matrix.forEach((row, rowIndex) =>
      row.forEach((value, columnIndex) => {
        if (rowIndex !== columnIndex) maxWrong = Math.max(maxWrong, value);
      })
    );

    const header = labels
      .map(
        (label) =>
          `<th><span>${escapeHtml(state.dataset.diseaseNames[label])}</span><br><small>${escapeHtml(label)}</small></th>`
      )
      .join('');

    const body = matrix
      .map((row, rowIndex) => {
        const label = labels[rowIndex];
        const cells = row
          .map((value, columnIndex) => {
            if (rowIndex === columnIndex) {
              const alpha = 0.68 + 0.32 * (value / maxCorrect);
              const rgba = hexToRgba(diseaseColor(label), alpha);
              return `<td class="confusion-cell is-correct" style="--disease-color:${rgba}" title="真实：${escapeHtml(state.dataset.diseaseNames[label])}；预测：${escapeHtml(state.dataset.diseaseNames[labels[columnIndex]])}">${value}</td>`;
            }
            if (value === 0) {
              return `<td class="confusion-cell is-zero" title="无错误样本">0</td>`;
            }
            const alpha = 0.09 + 0.3 * (value / maxWrong);
            const color = alpha > 0.22 ? '#ffffff' : '#7f1d1d';
            return `<td class="confusion-cell" style="background:rgba(225,29,72,${alpha.toFixed(3)});color:${color}" title="错分 ${value} 例">${value}</td>`;
          })
          .join('');
        return `
          <tr>
            <th>${escapeHtml(state.dataset.diseaseNames[label])}<br><small>${escapeHtml(label)}</small></th>
            ${cells}
          </tr>`;
      })
      .join('');

    $('#confusion-matrix').innerHTML = `
      <table class="confusion-table">
        <thead><tr><th class="confusion-corner">真实 \\ 预测</th>${header}</tr></thead>
        <tbody>${body}</tbody>
      </table>`;
  }

  function renderClassMetrics() {
    const perClass = state.evaluation.perClass;
    $('#class-metrics').innerHTML = perClass
      .map((metric) => {
        const color = diseaseColor(metric.label);
        const name = state.dataset.diseaseNames[metric.label];
        const line = (shortName, value) => `
          <div class="metric-line">
            <b>${shortName}</b>
            <div class="mini-track"><span style="width:${(value * 100).toFixed(1)}%"></span></div>
            <em>${formatPercent(value)}</em>
          </div>`;
        return `
          <div class="class-metric-row" style="--disease-color:${color}">
            <div class="class-metric-name"><strong>${escapeHtml(name)}</strong><small>${metric.support} 例 · ${escapeHtml(metric.label)}</small></div>
            <div class="class-metric-bars">
              ${line('P', metric.precision)}
              ${line('R', metric.recall)}
            </div>
            <div class="class-f1"><strong>${formatPercent(metric.f1)}</strong><small>F1 分数</small></div>
          </div>`;
      })
      .join('');
  }

  function renderAblationChart() {
    $('#ablation-chart').innerHTML = state.ablationResults
      .map(
        (item) => `
          <div class="ablation-row" style="--bar-start:${item.start};--bar-end:${item.end}">
            <div class="ablation-label">
              <strong>${escapeHtml(item.label)}</strong>
              <small>${escapeHtml(item.detail)}</small>
            </div>
            <div class="ablation-track" aria-hidden="true">
              <span style="width:${(item.accuracy * 100).toFixed(1)}%"></span>
            </div>
            <div class="ablation-value">${formatPercent(item.accuracy)}</div>
          </div>`
      )
      .join('');
  }

  function renderAlphaChart() {
    const panel = $('#alpha-chart').closest('.chart-panel');
    const explainer = $('.chart-explainer', panel);
    explainer.textContent =
      'α 越小越贴近训练频率；α 越大，概率越向均匀分布收缩。当前实验使用 α = 1；为突出差异，柱高以 96% 为基线。';

    $('#alpha-chart').innerHTML = state.alphaResults
      .map((item) => {
        const scaled = Math.max(8, Math.min(100, ((item.accuracy - 0.96) / 0.04) * 100));
        const selected = Math.abs(item.alpha - 1) < 1e-9;
        return `
          <div class="alpha-column ${selected ? 'is-selected' : ''}" title="α = ${item.alpha}，准确率 ${formatPercent(item.accuracy)}">
            <div class="alpha-bar-wrap">
              <span style="height:${scaled.toFixed(1)}%"></span>
              <em class="alpha-value">${formatPercent(item.accuracy)}</em>
            </div>
            <div class="alpha-label">α=${item.alpha}</div>
          </div>`;
      })
      .join('');
  }

  /* ------------------------------------------------------------------ */
  /* Navigation, export and events                                       */
  /* ------------------------------------------------------------------ */

  function viewFromHash() {
    const hash = window.location.hash.replace(/^#/, '');
    return VALID_VIEWS.includes(hash) ? hash : 'workspace';
  }

  const VIEW_TITLES = {
    workspace: 'MedBayes Lab · 贝叶斯疾病诊断系统',
    network: '网络与 CPT · MedBayes Lab',
    evaluation: '模型评估 · MedBayes Lab',
    about: '实验说明 · MedBayes Lab'
  };

  function switchView(view, options = {}) {
    const target = VALID_VIEWS.includes(view) ? view : 'workspace';
    $$('.nav-item').forEach((button) => {
      const active = button.dataset.view === target;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    });
    $$('.view').forEach((section) => {
      const active = section.id === `view-${target}`;
      section.hidden = !active;
      section.classList.toggle('is-active', active);
    });
    document.title = VIEW_TITLES[target];
    if (options.syncHash !== false && window.location.hash !== `#${target}`) {
      window.history.replaceState(null, '', `#${target}`);
    }
    window.scrollTo(0, 0);
  }

  function exportCurrentResult() {
    if (!state.inference || !state.row) {
      showToast('模型尚未初始化完成');
      return;
    }
    const payload = {
      disclaimer: '仅用于教学，不构成医疗建议或临床决策依据。',
      exportedAt: new Date().toISOString(),
      case: {
        id: state.row.id,
        testIndex: state.caseIndex,
        ageGroup: state.row.x.age,
        sex: state.row.sex,
        referenceLabel: state.row.y,
        referenceDisease: state.dataset.diseaseNames[state.row.y],
        evidence: state.inference.evidence
      },
      model: {
        name: state.network.name,
        structure: state.network.structure,
        nodes: state.network.nodes.length,
        evidenceCount: state.dataset.binaryFeatures.length,
        alpha: state.network.alpha,
        trainingRows: state.network.trainingRows
      },
      inference: {
        posterior: state.inference.posterior.map((item) => ({
          ...item,
          disease: state.dataset.diseaseNames[item.value]
        })),
        normalizer: state.inference.normalizer,
        eliminationOrder: state.inference.order,
        trace: state.inference.trace,
        peakRows: state.inference.peakRows,
        multiplications: state.inference.multiplications
      },
      explanation: state.explanation,
      evaluationSummary: {
        accuracy: state.evaluation.accuracy,
        macroF1: state.evaluation.macroF1,
        errors: state.evaluation.errors,
        total: state.evaluation.total
      }
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `bayes-diagnosis-${state.row.id}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`已导出 ${state.row.id} 的推理结果`);
  }

  function bindEvents() {
    $$('.nav-item').forEach((button) => {
      button.addEventListener('click', () => switchView(button.dataset.view));
    });
    window.addEventListener('hashchange', () => switchView(viewFromHash(), { syncHash: false }));

    $('#load-case').addEventListener('click', () => loadCase($('#case-input').value));
    $('#case-input').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') loadCase($('#case-input').value);
    });
    $('#random-case').addEventListener('click', () => {
      const next = Math.floor(Math.random() * state.dataset.test.length);
      loadCase(next === state.caseIndex ? (next + 1) % state.dataset.test.length : next);
    });
    $('#preset-full').addEventListener('click', () => applyPreset('full'));
    $('#preset-positive').addEventListener('click', () => applyPreset('positive'));
    $('#preset-clear').addEventListener('click', () => applyPreset('clear'));
    $('#preset-demo').addEventListener('click', () => loadCase(156));

    $('#evidence-groups').addEventListener('click', (event) => {
      const button = event.target.closest('.tri-toggle button');
      if (!button) return;
      const item = button.closest('.evidence-item');
      if (!item) return;
      toggleEvidence(item.dataset.key, button.dataset.value);
    });

    $('#network-canvas').addEventListener('click', (event) => {
      const node = event.target.closest('.network-node');
      if (node) selectFeature(node.dataset.feature);
    });
    $('#network-canvas').addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const node = event.target.closest('.network-node');
      if (!node) return;
      event.preventDefault();
      selectFeature(node.dataset.feature);
    });
    $('#feature-select').addEventListener('change', (event) => selectFeature(event.target.value));
    $('#export-result').addEventListener('click', exportCurrentResult);
  }

  window.setTimeout(initialize, 20);
})();
