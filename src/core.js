/*
 * Bayesian disease-diagnosis core.
 *
 * The implementation follows the experiment steps from scratch:
 *   1. Decode DDXPlus bit-mask records.
 *   2. Estimate prior and conditional probability tables (CPTs).
 *   3. Represent each CPT as a factor and support restrict / multiply / sum-out.
 *   4. Perform exact inference by variable elimination.
 *   5. Evaluate posterior predictions on a held-out test set.
 *
 * No third-party algorithm library is used. The file works in browsers and Node.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BayesCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const AGE_GROUPS = [
    { max: 18, label: '未成年' },
    { max: 40, label: '18–39' },
    { max: 65, label: '40–64' },
    { max: Infinity, label: '65+' }
  ];

  function ageGroup(age) {
    return AGE_GROUPS.find((bucket) => age < bucket.max).label;
  }

  function assert(condition, message) {
    if (!condition) throw new Error(message);
  }

  function sum(values) {
    let total = 0;
    for (const value of values) total += value;
    return total;
  }

  /**
   * Decode the compact course dataset wrapper into readable records.
   * Raw rows are [age, sex, diseaseIndex, evidenceMask].
   */
  function decodeDataset(raw) {
    assert(raw && Array.isArray(raw.features), '数据集缺少 features');
    assert(Array.isArray(raw.diseases) && raw.diseases.length, '数据集缺少 diseases');
    assert(Array.isArray(raw.train) && Array.isArray(raw.test), '数据集缺少 train / test');

    const binaryFeatures = raw.features.map((feature) => ({ ...feature }));
    const displayFeatures = binaryFeatures.concat(
      [
        { k: 'age', n: '年龄段', type: 'demographic' },
        { k: 'sex', n: '性别', type: 'demographic' }
      ]
    );
    const diseases = raw.diseases.map((disease) => ({ ...disease }));
    const labels = diseases.map((disease) => disease.k);
    const featureNames = Object.fromEntries(displayFeatures.map((feature) => [feature.k, feature.n]));
    const diseaseNames = Object.fromEntries(diseases.map((disease) => [disease.k, disease.n]));
    const featureKeys = binaryFeatures.map((feature) => feature.k);

    function decodeSplit(rows, split) {
      return rows.map((row, index) => {
        const [age, sexCode, diseaseIndex, mask] = row;
        const evidence = {};
        for (let bit = 0; bit < featureKeys.length; bit += 1) {
          evidence[featureKeys[bit]] = (mask >>> bit) & 1;
        }
        return {
          id: `${split}-${index}`,
          split,
          sourceIndex: index,
          y: labels[diseaseIndex],
          yIndex: diseaseIndex,
          age,
          sex: sexCode ? '男' : '女',
          mask,
          x: {
            ...evidence,
            age: ageGroup(age),
            sex: sexCode ? '男' : '女'
          },
          evidence
        };
      });
    }

    return {
      meta: { ...(raw.meta || {}) },
      binaryFeatures,
      displayFeatures,
      featureKeys,
      featureNames,
      diseases,
      diseaseNames,
      labels,
      train: decodeSplit(raw.train, 'train'),
      test: decodeSplit(raw.test, 'test')
    };
  }

  function countLabels(rows) {
    const result = {};
    for (const row of rows) result[row.y] = (result[row.y] || 0) + 1;
    return result;
  }

  /**
   * STEP 2 — Learn P(Disease) and P(Evidence_i | Disease) from training rows only.
   * Alpha is the Laplace smoothing pseudo-count for each discrete state.
   */
  function estimateNetwork(rows, binaryFeatures, labels, alpha = 1) {
    assert(Array.isArray(rows) && rows.length > 0, '训练集不能为空');
    assert(Array.isArray(binaryFeatures) && binaryFeatures.length > 0, '至少需要一个证据特征');
    assert(Array.isArray(labels) && labels.length > 0, '至少需要一个疾病类别');
    assert(Number.isFinite(alpha) && alpha > 0, '拉普拉斯平滑系数 α 必须大于 0');

    const labelTotals = countLabels(rows);
    const positiveCounts = new Map();

    for (const row of rows) {
      for (const feature of binaryFeatures) {
        if (row.evidence[feature.k] === 1) {
          const key = `${row.y}\u241f${feature.k}`;
          positiveCounts.set(key, (positiveCounts.get(key) || 0) + 1);
        }
      }
    }

    const diseaseNode = {
      id: 'Disease',
      name: '疾病类别',
      type: 'disease',
      parents: [],
      domain: labels.slice(),
      cpt: labels.map((label) => ({
        when: {},
        value: label,
        p: ((labelTotals[label] || 0) + alpha) / (rows.length + alpha * labels.length)
      }))
    };

    const evidenceNodes = binaryFeatures.map((feature) => {
      const cpt = [];
      for (const label of labels) {
        const diseaseTotal = labelTotals[label] || 0;
        const positives = positiveCounts.get(`${label}\u241f${feature.k}`) || 0;
        const pPositive = (positives + alpha) / (diseaseTotal + 2 * alpha);
        cpt.push(
          { when: { Disease: label }, value: 0, p: 1 - pPositive },
          { when: { Disease: label }, value: 1, p: pPositive }
        );
      }
      return {
        id: feature.k,
        name: feature.n,
        type: feature.type,
        parents: ['Disease'],
        domain: [0, 1],
        cpt
      };
    });

    return {
      name: '17 节点教学贝叶斯网络',
      structure: 'naive-bayes',
      alpha,
      trainingRows: rows.length,
      nodes: [diseaseNode, ...evidenceNodes]
    };
  }

  /**
   * STEP 3 — Validate topology, domains, CPT completeness and normalization.
   */
  function validateNetwork(network) {
    assert(network && Array.isArray(network.nodes) && network.nodes.length > 0, '网络没有任何节点');
    const seen = new Set();
    const ids = new Set(network.nodes.map((node) => node.id));
    assert(ids.size === network.nodes.length, '节点 ID 重复');

    for (const node of network.nodes) {
      assert(Array.isArray(node.domain) && node.domain.length > 0, `节点 ${node.id} 的取值域为空`);
      assert(new Set(node.domain).size === node.domain.length, `节点 ${node.id} 的取值域重复`);
      assert(Array.isArray(node.parents), `节点 ${node.id} 缺少 parents`);
      assert(Array.isArray(node.cpt), `节点 ${node.id} 缺少 CPT`);

      for (const parentId of node.parents) {
        assert(ids.has(parentId), `节点 ${node.id} 引用了不存在的父节点 ${parentId}`);
        assert(seen.has(parentId), `节点 ${node.id} 未按拓扑顺序排列（父节点 ${parentId} 尚未出现）`);
      }

      const parentNodes = node.parents.map((parentId) =>
        network.nodes.find((candidate) => candidate.id === parentId)
      );
      let parentAssignments = [{}];
      for (const parent of parentNodes) {
        parentAssignments = parentAssignments.flatMap((assignment) =>
          parent.domain.map((value) => ({ ...assignment, [parent.id]: value }))
        );
      }

      for (const parentAssignment of parentAssignments) {
        let probabilitySum = 0;
        for (const value of node.domain) {
          const matches = node.cpt.filter(
            (entry) =>
              entry.value === value &&
              Object.keys(entry.when || {}).length === node.parents.length &&
              node.parents.every((parentId) => entry.when[parentId] === parentAssignment[parentId])
          );
          assert(matches.length === 1, `节点 ${node.id} 的 CPT 缺行或重复`);
          const probability = matches[0].p;
          assert(
            Number.isFinite(probability) && probability >= 0 && probability <= 1,
            `节点 ${node.id} 存在非法概率`
          );
          probabilitySum += probability;
        }
        assert(Math.abs(probabilitySum - 1) <= 1e-10, `节点 ${node.id} 的 CPT 未归一化`);
      }

      assert(
        node.cpt.length === parentAssignments.length * node.domain.length,
        `节点 ${node.id} 的 CPT 含多余行`
      );
      seen.add(node.id);
    }
    return true;
  }

  /**
   * Factor representation:
   *   { vars: ['Disease', 'E_201'], rows: [{ a: { Disease: 'urti', E_201: 1 }, p: 0.2 }] }
   * Keeping every assignment explicit makes each operation inspectable in the UI.
   */
  function factorRestrict(factor, evidence) {
    const keptIndexes = [];
    const remainingVars = [];
    factor.vars.forEach((variable, index) => {
      if (Object.prototype.hasOwnProperty.call(evidence, variable)) return;
      keptIndexes.push(index);
      remainingVars.push(variable);
    });

    const fixed = factor.vars
      .map((variable, index) => ({ variable, value: evidence[variable], index }))
      .filter((item) => item.value !== undefined);
    const rows = [];

    for (const row of factor.rows) {
      if (fixed.every((item) => row.a[item.variable] === item.value)) {
        const assignment = {};
        for (const index of keptIndexes) assignment[factor.vars[index]] = row.a[factor.vars[index]];
        rows.push({ a: assignment, p: row.p });
      }
    }
    return { vars: remainingVars, rows };
  }

  function factorMultiply(left, right) {
    const vars = left.vars.concat(right.vars.filter((variable) => !left.vars.includes(variable)));
    const shared = left.vars.filter((variable) => right.vars.includes(variable));
    const rightOnly = right.vars.filter((variable) => !left.vars.includes(variable));

    // Index the right factor by shared-variable assignments to avoid a blind nested scan.
    const rightIndex = new Map();
    for (const row of right.rows) {
      const key = shared.map((variable) => String(row.a[variable])).join('\u241f');
      if (!rightIndex.has(key)) rightIndex.set(key, []);
      rightIndex.get(key).push(row);
    }

    const rows = [];
    for (const leftRow of left.rows) {
      const key = shared.map((variable) => String(leftRow.a[variable])).join('\u241f');
      const matches = rightIndex.get(key);
      if (!matches) continue;
      for (const rightRow of matches) {
        const assignment = { ...leftRow.a };
        for (const variable of rightOnly) assignment[variable] = rightRow.a[variable];
        rows.push({ a: assignment, p: leftRow.p * rightRow.p });
      }
    }
    return { vars, rows };
  }

  function factorSumOut(factor, variable) {
    const variableIndex = factor.vars.indexOf(variable);
    assert(variableIndex >= 0, `因子中不存在变量 ${variable}`);
    const remainingVars = factor.vars.filter((candidate) => candidate !== variable);
    const groups = new Map();

    for (const row of factor.rows) {
      const assignment = {};
      for (const key of remainingVars) assignment[key] = row.a[key];
      const mapKey = JSON.stringify(remainingVars.map((key) => row.a[key]));
      if (!groups.has(mapKey)) groups.set(mapKey, { a: assignment, p: 0 });
      groups.get(mapKey).p += row.p;
    }
    return { vars: remainingVars, rows: Array.from(groups.values()) };
  }

  function nodeToFactor(node, evidence) {
    return {
      vars: node.parents.concat(node.id).filter((variable) => !(variable in evidence)),
      rows: node.cpt
        .map((entry) => ({
          a: { ...(entry.when || {}), [node.id]: entry.value },
          p: entry.p
        }))
        .filter((row) =>
          Object.keys(evidence).every(
            (variable) => !(variable in row.a) || row.a[variable] === evidence[variable]
          )
        )
        .map((row) => {
          const assignment = {};
          for (const [key, value] of Object.entries(row.a)) {
            if (!(key in evidence)) assignment[key] = value;
          }
          return { a: assignment, p: row.p };
        })
    };
  }

  /**
   * STEP 4 — Exact inference by variable elimination.
   * Restriction is folded into factor creation for compactness, then each hidden
   * variable is eliminated by multiplying its bucket and summing it out.
   */
  function infer(network, query, evidence = {}, order) {
    const byId = Object.fromEntries(network.nodes.map((node) => [node.id, node]));
    assert(byId[query], `查询变量不存在：${query}`);
    assert(!(query in evidence), '查询变量已被观测，不能同时作为证据');

    for (const [variable, value] of Object.entries(evidence)) {
      assert(byId[variable], `证据变量不存在：${variable}`);
      assert(byId[variable].domain.includes(value), `证据取值非法：${variable}=${String(value)}`);
    }

    const hidden = network.nodes
      .map((node) => node.id)
      .filter((variable) => variable !== query && !(variable in evidence));
    const eliminationOrder = order ? order.slice() : hidden.slice();

    assert(
      eliminationOrder.length === hidden.length &&
        new Set(eliminationOrder).size === hidden.length &&
        eliminationOrder.every((variable) => hidden.includes(variable)),
      '消元顺序必须恰好包含全部隐藏变量'
    );

    let factors = network.nodes.map((node) => nodeToFactor(node, evidence));
    const initialFactors = factors.map((factor, index) => ({
      nodeId: network.nodes[index].id,
      vars: factor.vars.slice(),
      rows: factor.rows.length
    }));
    const trace = [];
    let peakRows = Math.max(1, ...factors.map((factor) => factor.rows.length));
    let multiplications = 0;

    for (const variable of eliminationOrder) {
      const bucket = factors.filter((factor) => factor.vars.includes(variable));
      let product = { vars: [], rows: [{ a: {}, p: 1 }] };
      for (const factor of bucket) {
        product = factorMultiply(product, factor);
        multiplications += 1;
      }
      peakRows = Math.max(peakRows, product.rows.length);
      const reduced = factorSumOut(product, variable);
      trace.push({
        variable,
        inputScopes: bucket.map((factor) => factor.vars.slice()),
        productScope: product.vars.slice(),
        productRows: product.rows.length,
        resultScope: reduced.vars.slice(),
        resultRows: reduced.rows.length,
        result: reduced.rows.map((row) => ({ a: { ...row.a }, p: row.p }))
      });
      factors = factors.filter((factor) => !factor.vars.includes(variable)).concat(reduced);
    }

    let finalFactor = { vars: [], rows: [{ a: {}, p: 1 }] };
    for (const factor of factors) {
      finalFactor = factorMultiply(finalFactor, factor);
      multiplications += 1;
    }
    peakRows = Math.max(peakRows, finalFactor.rows.length);

    const normalizer = sum(finalFactor.rows.map((row) => row.p));
    assert(normalizer > 0, '证据的联合概率为 0，无法归一化后验');

    const posterior = byId[query].domain
      .map((value, domainIndex) => ({
        value,
        domainIndex,
        p:
          sum(
            finalFactor.rows
              .filter((row) => row.a[query] === value)
              .map((row) => row.p)
          ) / normalizer
      }))
      .sort((left, right) => right.p - left.p || left.domainIndex - right.domainIndex)
      .map(({ value, p }) => ({ value, p }));

    return {
      query,
      evidence: { ...evidence },
      posterior,
      normalizer,
      order: eliminationOrder,
      trace,
      peakRows,
      multiplications,
      initialFactorCount: network.nodes.length,
      initialFactors,
      finalFactorRows: finalFactor.rows.length
    };
  }

  function getPrior(network, query = 'Disease') {
    const node = network.nodes.find((candidate) => candidate.id === query);
    assert(node, `查询变量不存在：${query}`);
    return node.cpt.map((entry) => ({ value: entry.value, p: entry.p }));
  }

  function cptProbability(network, featureId, disease, value) {
    const node = network.nodes.find((candidate) => candidate.id === featureId);
    assert(node, `证据节点不存在：${featureId}`);
    const row = node.cpt.find(
      (entry) => entry.when.Disease === disease && entry.value === value
    );
    assert(row, `CPT 中不存在 ${featureId}(${disease}, ${value})`);
    return row.p;
  }

  /**
   * Explain the posterior odds between the top two diseases with log-likelihood ratios.
   * For this network:
   *   log P(T | e) / P(R | e) - log P(T) / P(R) = Σ log P(e_i | T) / P(e_i | R)
   */
  function explainEvidence(network, evidence, topLabel, runnerUpLabel) {
    const prior = Object.fromEntries(getPrior(network).map((item) => [item.value, item.p]));
    const contributions = [];

    for (const [featureId, value] of Object.entries(evidence)) {
      const node = network.nodes.find((candidate) => candidate.id === featureId);
      if (!node || node.id === 'Disease') continue;
      const pTop = cptProbability(network, featureId, topLabel, value);
      const pRunner = cptProbability(network, featureId, runnerUpLabel, value);
      const llr = Math.log(pTop / pRunner);
      contributions.push({
        featureId,
        name: node.name,
        value,
        pTop,
        pRunner,
        llr,
        log2Ratio: llr / Math.LN2,
        favors: llr >= 0 ? topLabel : runnerUpLabel
      });
    }

    contributions.sort((left, right) => Math.abs(right.llr) - Math.abs(left.llr));
    return {
      top: topLabel,
      runnerUp: runnerUpLabel,
      priorLogOdds: Math.log(prior[topLabel] / prior[runnerUpLabel]),
      contributions,
      llrSum: sum(contributions.map((item) => item.llr))
    };
  }

  function predict(network, evidence, query = 'Disease') {
    const result = infer(network, query, evidence);
    return { label: result.posterior[0].value, confidence: result.posterior[0].p, ...result };
  }

  function safeDivide(numerator, denominator) {
    return denominator === 0 ? 0 : numerator / denominator;
  }

  /**
   * STEP 5 — Evaluate on held-out rows. The classifier receives evidence only;
   * the true label is read solely by this evaluation function.
   */
  function evaluateNetwork(network, rows, labels, featureKeys) {
    assert(Array.isArray(rows) && rows.length > 0, '评估集不能为空');
    const labelIndex = Object.fromEntries(labels.map((label, index) => [label, index]));
    const matrix = labels.map(() => labels.map(() => 0));
    const cases = [];
    let correct = 0;
    let confidenceTotal = 0;

    for (const row of rows) {
      const evidence = {};
      for (const key of featureKeys) evidence[key] = row.evidence[key];
      const inference = infer(network, 'Disease', evidence);
      const prediction = inference.posterior[0];
      const isCorrect = prediction.value === row.y;
      matrix[labelIndex[row.y]][labelIndex[prediction.value]] += 1;
      if (isCorrect) correct += 1;
      confidenceTotal += prediction.p;
      cases.push({
        id: row.id,
        gold: row.y,
        predicted: prediction.value,
        confidence: prediction.p,
        match: isCorrect
      });
    }

    const perClass = labels.map((label, index) => {
      const truePositive = matrix[index][index];
      const support = sum(matrix[index]);
      const predictedPositive = sum(matrix.map((row) => row[index]));
      const precision = safeDivide(truePositive, predictedPositive);
      const recall = safeDivide(truePositive, support);
      const f1 = safeDivide(2 * precision * recall, precision + recall);
      return { label, support, predictedPositive, truePositive, precision, recall, f1 };
    });

    return {
      total: rows.length,
      correct,
      errors: rows.length - correct,
      accuracy: correct / rows.length,
      averageConfidence: confidenceTotal / rows.length,
      macroPrecision: sum(perClass.map((item) => item.precision)) / labels.length,
      macroRecall: sum(perClass.map((item) => item.recall)) / labels.length,
      macroF1: sum(perClass.map((item) => item.f1)) / labels.length,
      matrix,
      labels: labels.slice(),
      perClass,
      cases
    };
  }

  function evidenceFromRow(row, featureKeys) {
    const evidence = {};
    for (const key of featureKeys) evidence[key] = row.evidence[key];
    return evidence;
  }

  return {
    ageGroup,
    decodeDataset,
    countLabels,
    estimateNetwork,
    validateNetwork,
    factorRestrict,
    factorMultiply,
    factorSumOut,
    nodeToFactor,
    infer,
    getPrior,
    cptProbability,
    explainEvidence,
    predict,
    evaluateNetwork,
    evidenceFromRow
  };
});
