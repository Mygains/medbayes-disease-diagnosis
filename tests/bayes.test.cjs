/* Automated checks for the Bayesian diagnosis system. Run: node tests/bayes.test.cjs */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../src/core.js');

function loadRawDataset() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'data', 'ddxplus.js'), 'utf8');
  const marker = 'window.DDXPLUS =';
  const markerIndex = source.indexOf(marker);
  assert.notEqual(markerIndex, -1, 'data/ddxplus.js 缺少 DDXPLUS 数据包装');
  return JSON.parse(source.slice(markerIndex + marker.length).trim().replace(/;$/, ''));
}

const raw = loadRawDataset();
const dataset = core.decodeDataset(raw);
const network = core.estimateNetwork(dataset.train, dataset.binaryFeatures, dataset.labels, 1);

function closeTo(actual, expected, tolerance = 1e-10, message = '') {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${message} expected ${expected}, received ${actual}`
  );
}

function bruteForcePosterior(model, query, evidence) {
  const nodeById = Object.fromEntries(model.nodes.map((node) => [node.id, node]));
  const queryNode = nodeById[query];
  const jointWeights = Object.fromEntries(queryNode.domain.map((value) => [value, 0]));
  const freeNodes = model.nodes.filter((node) => !(node.id in evidence) && node.id !== query);
  const nodeDomain = (node) => (node.id in evidence ? [evidence[node.id]] : node.domain);

  function visit(freeIndex, assignment) {
    if (freeIndex === freeNodes.length) {
      for (const queryValue of queryNode.domain) {
        const full = { ...evidence, ...assignment, [query]: queryValue };
        let weight = 1;
        for (const node of model.nodes) {
          const probability = node.cpt.find(
            (entry) =>
              entry.value === full[node.id] &&
              node.parents.every((parentId) => entry.when[parentId] === full[parentId])
          ).p;
          weight *= probability;
        }
        jointWeights[queryValue] += weight;
      }
      return;
    }
    const node = freeNodes[freeIndex];
    for (const value of nodeDomain(node)) {
      assignment[node.id] = value;
      visit(freeIndex + 1, assignment);
    }
    delete assignment[node.id];
  }

  visit(0, {});
  const normalizer = Object.values(jointWeights).reduce((total, value) => total + value, 0);
  return Object.fromEntries(
    Object.entries(jointWeights).map(([label, weight]) => [label, weight / normalizer])
  );
}

const checks = [];
function test(name, fn) {
  checks.push({ name, fn });
}

test('1. 数据集按 4,000 / 1,000 解码，包含 16 项二值证据与 5 类疾病', () => {
  assert.equal(dataset.train.length, 4000);
  assert.equal(dataset.test.length, 1000);
  assert.equal(dataset.binaryFeatures.length, 16);
  assert.equal(dataset.labels.length, 5);
  assert.deepEqual(
    [...new Set(dataset.train.map((row) => row.y))].sort(),
    dataset.labels.slice().sort()
  );
  for (const label of dataset.labels) {
    assert.equal(dataset.train.filter((row) => row.y === label).length, 800);
    assert.equal(dataset.test.filter((row) => row.y === label).length, 200);
  }
});

test('2. 位掩码解码与年龄分组符合约定', () => {
  const first = dataset.train[0];
  assert.equal(first.id, 'train-0');
  assert.equal(first.age, 33);
  assert.equal(first.x.age, '18–39');
  assert.equal(first.sex, '男');
  assert.equal(first.y, 'urti');
  assert.equal(first.x.E_181, 1);
  assert.equal(first.x.E_123, 0);
  assert.equal(core.ageGroup(17), '未成年');
  assert.equal(core.ageGroup(18), '18–39');
  assert.equal(core.ageGroup(40), '40–64');
  assert.equal(core.ageGroup(65), '65+');
});

test('3. 估计出的网络含 17 个节点，CPT 完整且归一化', () => {
  assert.equal(network.nodes.length, 17);
  assert.equal(network.nodes[0].id, 'Disease');
  assert.equal(network.nodes[0].domain.length, 5);
  assert.equal(core.validateNetwork(network), true);
  for (const label of dataset.labels) {
    for (const feature of dataset.binaryFeatures) {
      const p1 = core.cptProbability(network, feature.k, label, 1);
      const p0 = core.cptProbability(network, feature.k, label, 0);
      closeTo(p0 + p1, 1, 1e-12, `${feature.k}/${label}`);
    }
  }
});

test('4. 拉普拉斯平滑公式与训练计数一致', () => {
  const label = 'pneu';
  const feature = 'E_123';
  const total = dataset.train.filter((row) => row.y === label).length;
  const positives = dataset.train.filter(
    (row) => row.y === label && row.evidence[feature] === 1
  ).length;
  const expected = (positives + 1) / (total + 2);
  closeTo(core.cptProbability(network, feature, label, 1), expected, 1e-12);

  const prior = core.getPrior(network);
  assert.equal(prior.length, 5);
  prior.forEach((item) => closeTo(item.p, 0.2, 1e-12));
});

test('5. 网络校验会拒绝缺失 CPT、非法概率与环', () => {
  const broken = JSON.parse(JSON.stringify(network));
  broken.nodes[1].cpt.pop();
  assert.throws(() => core.validateNetwork(broken), /缺行|多余行/);

  const unnormalized = JSON.parse(JSON.stringify(network));
  unnormalized.nodes[0].cpt[0].p += 0.05;
  assert.throws(() => core.validateNetwork(unnormalized), /未归一化/);

  const cyclic = JSON.parse(JSON.stringify(network));
  cyclic.nodes[0].parents = [cyclic.nodes[1].id];
  assert.throws(() => core.validateNetwork(cyclic), /拓扑顺序/);
});

test('6. 因子 restrict / multiply / sum-out 的手算结果正确', () => {
  const left = {
    vars: ['Disease', 'E_201'],
    rows: [
      { a: { Disease: 'A', E_201: 1 }, p: 0.4 },
      { a: { Disease: 'A', E_201: 0 }, p: 0.1 },
      { a: { Disease: 'B', E_201: 1 }, p: 0.1 },
      { a: { Disease: 'B', E_201: 0 }, p: 0.4 }
    ]
  };
  const restricted = core.factorRestrict(left, { E_201: 1 });
  assert.deepEqual(restricted.vars, ['Disease']);
  assert.equal(restricted.rows[0].p, 0.4);
  assert.equal(restricted.rows[1].p, 0.1);

  const right = {
    vars: ['Disease', 'E_97'],
    rows: [
      { a: { Disease: 'A', E_97: 1 }, p: 0.8 },
      { a: { Disease: 'B', E_97: 1 }, p: 0.25 }
    ]
  };
  const product = core.factorMultiply(restricted, right);
  assert.deepEqual(product.vars, ['Disease', 'E_97']);
  closeTo(
    product.rows.find((row) => row.a.Disease === 'A').p,
    0.32,
    1e-12,
    'A factor product'
  );
  closeTo(
    product.rows.find((row) => row.a.Disease === 'B').p,
    0.025,
    1e-12,
    'B factor product'
  );
  const summed = core.factorSumOut(product, 'E_97');
  assert.deepEqual(summed.vars, ['Disease']);
  closeTo(
    summed.rows.find((row) => row.a.Disease === 'A').p,
    0.32,
    1e-12,
    'sum-out A'
  );
  closeTo(
    summed.rows.find((row) => row.a.Disease === 'B').p,
    0.025,
    1e-12,
    'sum-out B'
  );
});

test('7. 无证据时后验等于先验（每类 20%）', () => {
  const result = core.infer(network, 'Disease', {});
  assert.equal(result.order.length, 16);
  assert.equal(result.trace.length, 16);
  result.posterior.forEach((item) => closeTo(item.p, 0.2, 1e-12));
  assert.ok(result.peakRows <= 10);
});

test('8. 单个证据的后验与贝叶斯公式手算一致', () => {
  const evidence = { E_201: 1 };
  const result = core.infer(network, 'Disease', evidence);
  const weights = dataset.labels.map(
    (label) => 0.2 * core.cptProbability(network, 'E_201', label, 1)
  );
  const z = weights.reduce((total, value) => total + value, 0);
  closeTo(result.normalizer, z, 1e-12);
  result.posterior.forEach((item) => {
    const expected = weights[dataset.labels.indexOf(item.value)] / z;
    closeTo(item.p, expected, 1e-12, `posterior ${item.value}`);
  });
  closeTo(result.posterior.reduce((total, item) => total + item.p, 0), 1, 1e-12);
});

test('9. 变量消元结果与穷举所有隐藏变量赋值得到的 oracle 一致', () => {
  const cases = [
    dataset.test[156],
    dataset.test[547],
    dataset.test[18],
    dataset.test[723]
  ];
  const proofs = [
    { E_181: 1, E_97: 1, E_201: 0 },
    { E_181: 1, E_201: 1, E_123: 1, E_214: 0 },
    { E_201: 1, E_97: 1 },
    {}
  ];
  cases.forEach((row, index) => {
    const evidence = proofs[index];
    const inference = core.infer(network, 'Disease', evidence);
    const oracle = bruteForcePosterior(network, 'Disease', evidence);
    inference.posterior.forEach((item) => {
      closeTo(item.p, oracle[item.value], 2e-10, `${row.id}/${item.value}`);
    });
  });
});

test('10. “未观测”不等于“阴性”，改变证据会改变后验', () => {
  const row = dataset.test[547];
  const full = core.infer(network, 'Disease', row.evidence);
  assert.equal(full.posterior[0].value, 'bron');

  const positiveOnly = Object.fromEntries(
    Object.entries(row.evidence).filter(([, value]) => value === 1)
  );
  const partial = core.infer(network, 'Disease', positiveOnly);
  assert.equal(partial.posterior[0].value, 'pneu');
  assert.ok(partial.order.includes('E_97'));

  const missingCopd = { ...full.evidence };
  delete missingCopd.E_123;
  const hidden = core.infer(network, 'Disease', missingCopd);
  const negative = core.infer(network, 'Disease', { ...missingCopd, E_123: 0 });
  assert.ok(hidden.order.includes('E_123'));
  assert.notEqual(
    hidden.posterior.find((item) => item.value === 'pneu').p,
    negative.posterior.find((item) => item.value === 'pneu').p
  );
});

test('11. 任意合法消元顺序得到相同后验', () => {
  const evidence = { E_181: 1, E_201: 1, E_123: 1, E_214: 0 };
  const hidden = network.nodes
    .map((node) => node.id)
    .filter((variable) => variable !== 'Disease' && !(variable in evidence));
  const forward = core.infer(network, 'Disease', evidence, hidden);
  const backward = core.infer(network, 'Disease', evidence, hidden.slice().reverse());
  forward.posterior.forEach((item, index) => {
    assert.equal(backward.posterior[index].value, item.value);
    closeTo(backward.posterior[index].p, item.p, 1e-12);
  });
  assert.throws(() => core.infer(network, 'Disease', evidence, hidden.slice(1)), /消元顺序/);
});

test('12. 非法查询、证据变量或取值会明确报错', () => {
  assert.throws(() => core.infer(network, 'Unknown', {}), /查询变量不存在/);
  assert.throws(() => core.infer(network, 'Disease', { E_NOPE: 1 }), /证据变量不存在/);
  assert.throws(() => core.infer(network, 'Disease', { E_123: 2 }), /证据取值非法/);
  assert.throws(() => core.infer(network, 'Disease', { Disease: 'urti' }), /查询变量/);
});

test('13. 留出集评估：准确率 97.8%，错误 22 例，五类各 200 例', () => {
  const evaluation = core.evaluateNetwork(
    network,
    dataset.test,
    dataset.labels,
    dataset.featureKeys
  );
  assert.equal(evaluation.total, 1000);
  assert.equal(evaluation.correct, 978);
  assert.equal(evaluation.errors, 22);
  closeTo(evaluation.accuracy, 0.978, 1e-12);
  closeTo(evaluation.macroF1, 0.9779930316818796, 1e-12);
  assert.deepEqual(
    evaluation.matrix.map((row) => row.reduce((total, value) => total + value, 0)),
    [200, 200, 200, 200, 200]
  );
  assert.deepEqual(evaluation.matrix, [
    [196, 0, 0, 4, 0],
    [1, 198, 0, 0, 1],
    [1, 10, 189, 0, 0],
    [5, 0, 0, 195, 0],
    [0, 0, 0, 0, 200]
  ]);
});

test('14. 证据贡献的 ln 似然比满足对数几率恒等式', () => {
  const row = dataset.test[547];
  const result = core.infer(network, 'Disease', row.evidence);
  const top = result.posterior[0];
  const runner = result.posterior[1];
  const explanation = core.explainEvidence(network, row.evidence, top.value, runner.value);
  const posteriorLogOdds = Math.log(top.p / runner.p);
  closeTo(
    explanation.priorLogOdds + explanation.llrSum,
    posteriorLogOdds,
    2e-10,
    'log-odds identity'
  );
  assert.equal(explanation.contributions.length, dataset.binaryFeatures.length);
});

let passed = 0;
for (const { name, fn } of checks) {
  try {
    fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}`);
    console.error(error.stack || error);
    process.exitCode = 1;
  }
}

if (!process.exitCode) {
  console.log(`\n${passed}/${checks.length} checks passed.`);
}
