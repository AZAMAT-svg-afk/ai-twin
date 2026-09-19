import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildInsights, calculateScores, categories, createLocalPrediction, createLocalReply, defaultPrivacy,
  filterMemories, makeMemory, questions, retrieveMemories, selectQuestion,
  type Memory, type Prediction, type Privacy,
} from '../src/index';

const date = '2026-09-12T10:00:00.000Z';
const later = '2026-09-12T11:00:00.000Z';
const privacy = (patch: Partial<Privacy> = {}): Privacy => ({ ...defaultPrivacy, disabledCategories: [], ...patch });
let serial = 0;
const memory = (text: string, patch: Partial<Memory> = {}): Memory => ({
  id: `m-${++serial}`, text, category: 'tastes', kind: 'fact', confidence: 1,
  source: 'manual', active: true, createdAt: date, updatedAt: date, versions: [{ text, at: date }], tags: [], ...patch,
});
const prediction = (patch: Partial<Prediction> = {}): Prediction => ({
  id: `p-${++serial}`, situation: 'Coffee or tea?', options: ['Coffee', 'Tea'], choice: 'Coffee',
  confidence: 0.8, reasoning: 'From explicit preference', memoryIds: [], createdAt: date,
  outcome: { choice: 'Coffee', correct: true, feedback: '', at: later }, ...patch,
});

test('cold start has zero coverage and unknown accuracy, without invented insights', () => {
  const scores = calculateScores([], [], privacy());
  assert.equal(scores.understanding, 0);
  assert.equal(scores.accuracy, null);
  assert.equal(scores.brierScore, null);
  assert.equal(scores.predictionCount, 0);
  assert.deepEqual(Object.values(scores.categories), Array(8).fill(0));
  assert.deepEqual(buildInsights([], 'ru'), []);
});

test('coverage has a documented denominator and counts a duplicate or repeated answer once', () => {
  const entry = memory('I prefer tea.', { source: 'question:tastes-first' });
  const repeated = memory('I now prefer coffee.', { source: entry.source, updatedAt: later });
  const scores = calculateScores([entry, entry, memory(' I prefer tea! '), repeated], [], privacy());
  // Both wordings are separate records, but the same question contributes once. The duplicate text also contributes once.
  assert.equal(scores.categories.tastes, 40);
  assert.equal(calculateScores([entry, repeated], [], privacy()).categories.tastes, 20);
  assert.equal(calculateScores([entry, memory(' I prefer tea! ')], [], privacy()).categories.tastes, 20);
  assert.equal(calculateScores([entry], [], privacy()).understanding, 3);
  assert.equal(calculateScores([memory('A hypothesis', { kind: 'inference', confidence: 1 })], [], privacy()).categories.tastes, 7);
});

test('coverage is bounded, confidence weighted, and disabled categories cannot inflate it', () => {
  const entries = categories.flatMap(category => Array.from({ length: 8 }, (_, i) => memory(`${category} fact ${i}`, { category })));
  assert.equal(calculateScores(entries, [], privacy()).understanding, 100);
  assert.equal(calculateScores(entries, [], privacy({ disabledCategories: ['tastes'] })).understanding, 88);
  assert.equal(calculateScores(entries, [], privacy({ memoryEnabled: false })).understanding, 0);
  assert.equal(calculateScores([memory('Low confidence', { confidence: 0.25 })], [], privacy()).categories.tastes, 5);
});

test('a newer tombstone wins over an older active copy and versions cannot resurrect a fact', () => {
  const entry = memory('I prefer coffee');
  const tombstone = { ...entry, updatedAt: later, active: false };
  assert.deepEqual(filterMemories([tombstone, entry], privacy()), []);
  assert.deepEqual(retrieveMemories('coffee', [entry, tombstone], privacy()), []);
  assert.deepEqual(buildInsights([tombstone, entry], 'en'), []);
  assert.equal(calculateScores([tombstone, entry], [], privacy()).understanding, 0);
});

test('privacy filtering applies before retrieval, replies, predictions and insights', () => {
  const secret = memory('I prefer coffee', { category: 'relationships', tags: ['coffee'] });
  const disabled = privacy({ disabledCategories: ['relationships'] });
  assert.deepEqual(retrieveMemories('coffee', [secret], disabled), []);
  assert.deepEqual(createLocalReply('coffee', [secret], disabled, 'en').memoryIds, []);
  const forecast = createLocalPrediction('A drink', ['Coffee', 'Tea'], [secret], disabled, 'en');
  assert.equal(forecast.choice, null);
  assert.deepEqual(forecast.memoryIds, []);
  assert.deepEqual(buildInsights([secret], 'en', disabled), []);
  assert.deepEqual(buildInsights([secret], 'en', privacy({ memoryEnabled: false })), []);
});

test('retrieval requires relevant body evidence and handles Russian word forms', () => {
  const home = memory('Я предпочитаю тихий вечер дома.');
  const unrelated = memory('I prefer coffee', { tags: ['home', 'quiet'], updatedAt: later });
  assert.deepEqual(retrieveMemories('Тишина домой', [home, unrelated], privacy()).map(item => item.id), [home.id]);
  assert.deepEqual(retrieveMemories('astronomy telescope', [home, unrelated], privacy()), []);
  assert.deepEqual(retrieveMemories('home', [home], privacy(), 0), []);
  assert.deepEqual(retrieveMemories('home', [home], privacy(), -1), []);
  assert.equal(retrieveMemories('', [home, unrelated], privacy(), 1).length, 1);
});

test('retrieval uses current text, never a superseded version', () => {
  const revised = memory('I prefer tea', { versions: [{ text: 'I prefer coffee', at: date }], updatedAt: later });
  assert.deepEqual(retrieveMemories('coffee', [revised], privacy()), []);
  assert.equal(retrieveMemories('tea', [revised], privacy())[0].id, revised.id);
});

test('measured accuracy ignores abstentions, pending predictions and duplicate IDs', () => {
  const correct = prediction();
  const wrong = prediction({ outcome: { choice: 'Tea', correct: true, feedback: 'Actually tea', at: later } });
  const scores = calculateScores([], [correct, correct, wrong, prediction({ choice: null }), prediction({ outcome: undefined })], privacy());
  assert.equal(scores.predictionCount, 2);
  assert.equal(scores.correctCount, 1);
  assert.equal(scores.accuracy, 50);
  // outcome.correct is not trusted; (0.8 - 1)^2 and (0.8 - 0)^2 average to .34.
  assert.equal(scores.brierScore, 0.34);
});

test('metrics reject impossible or precommitted outcomes and invalid probabilities do not contaminate Brier', () => {
  const invalidChoice = prediction({ outcome: { choice: 'Water', correct: false, feedback: '', at: later } });
  const early = prediction({ outcome: { choice: 'Coffee', correct: true, feedback: '', at: '2026-09-11T00:00:00.000Z' } });
  assert.equal(calculateScores([], [invalidChoice, early], privacy()).predictionCount, 0);
  const scores = calculateScores([], [prediction({ confidence: Number.NaN })], privacy());
  assert.equal(scores.accuracy, 100);
  assert.equal(scores.brierScore, null);
});

test('deleting memory does not erase a recorded mistake from aggregate accuracy', () => {
  const wrong = prediction({ memoryIds: ['forgotten'], outcome: { choice: 'Tea', correct: false, feedback: '', at: later } });
  const scores = calculateScores([], [wrong], privacy({ memoryEnabled: false }));
  assert.equal(scores.predictionCount, 1);
  assert.equal(scores.accuracy, 0);
});

test('question catalog covers all eight categories and every option in both languages', () => {
  assert.deepEqual([...new Set(questions.map(item => item.category))].sort(), [...categories].sort());
  assert.equal(new Set(questions.map(item => item.id)).size, questions.length);
  for (const question of questions) {
    assert.ok(question.text.ru && question.text.en);
    assert.ok(question.options.length >= 2);
    for (const option of question.options) assert.ok(option.text.ru && option.text.en && option.memory.ru && option.memory.en);
    if (question.followUp) {
      assert.ok(question.options.some(option => option.id === question.followUp!.optionId));
      assert.ok(questions.some(item => item.id === question.followUp!.questionId));
    }
  }
  assert.equal(questions.filter(item => item.followUp).length, 8);
});

test('question selection chooses unanswered categories and respects consent', () => {
  assert.equal(selectQuestion([], [], privacy())?.id, 'decisions-first');
  assert.equal(selectQuestion([], [], privacy({ memoryEnabled: false })), null);
  assert.equal(selectQuestion([], [], privacy({ disabledCategories: categories })), null);
  const answer = { questionId: 'decisions-first', optionId: 'intuition', at: date };
  const selected = selectQuestion([], [answer], privacy());
  assert.notEqual(selected?.id, answer.questionId);
  assert.notEqual(selected?.id, 'decisions-followup');
  assert.notEqual(selectQuestion([], [], privacy({ disabledCategories: ['decisions'] }))?.category, 'decisions');
});

test('follow-up is answer-dependent and requires its active source; forgetting removes the premise', () => {
  for (const parent of questions.filter(item => item.followUp)) {
    const selectedOption = parent.options.find(option => option.id === parent.followUp!.optionId)!;
    const source = memory(selectedOption.memory.en, { category: parent.category, tags: selectedOption.tags });
    const answers = [{ questionId: parent.id, optionId: selectedOption.id, at: later }];
    assert.equal(selectQuestion([source], answers, privacy())?.id, parent.followUp!.questionId, parent.id);
    assert.notEqual(selectQuestion([{ ...source, active: false }], answers, privacy())?.id, parent.followUp!.questionId);
  }
});

test('answering all catalog questions exhausts selection without repeats', () => {
  const answers = questions.map(question => ({ questionId: question.id, optionId: question.options[0].id, at: date }));
  assert.equal(selectQuestion([], answers, privacy()), null);
});

test('local prediction commits only to a choice supported by a self-reported preference', () => {
  const source = memory('After a busy week, I prefer a quiet evening at home.');
  const result = createLocalPrediction('Friday evening', ['A quiet evening at home', 'Meet friends'], [source], privacy(), 'en');
  assert.equal(result.choice, 'A quiet evening at home');
  assert.deepEqual(result.memoryIds, [source.id]);
  assert.ok(result.reasoning.includes(source.text));
  assert.ok(result.confidence >= 0.5 && result.confidence <= 0.75);
  assert.match(result.reasoning, /heuristic/);
});

test('negation is token-based: Мне does not contain a negative не, but не люблю blocks endorsement', () => {
  const positive = memory('Мне нравится кофе.');
  assert.equal(createLocalPrediction('Напиток', ['Кофе', 'Чай'], [positive], privacy(), 'ru').choice, 'Кофе');
  for (const text of ['Я не люблю кофе.', "I don't like coffee.", 'I never choose coffee.', 'Мне не нравится кофе.', 'I dislike coffee.']) {
    const result = createLocalPrediction('Drink', ['Coffee', 'Tea'], [memory(text)], privacy(), 'en');
    assert.equal(result.choice, null, text);
    assert.deepEqual(result.memoryIds, [], text);
  }
});

test('a negative clause does not reverse an explicitly positive later clause', () => {
  const source = memory('Я не люблю кофе, но я предпочитаю чай.');
  assert.equal(createLocalPrediction('Напиток', ['Кофе', 'Чай'], [source], privacy(), 'ru').choice, 'Чай');
});

test('local prediction abstains for ties, contradictory records, unrelated text and inferences', () => {
  const coffee = memory('I prefer coffee.');
  const tea = memory('I prefer tea.');
  const cases = [
    [coffee, tea], [coffee, memory('I do not like coffee.')],
    [memory('Coffee is grown in many countries.')], [memory('I prefer coffee', { kind: 'inference' })], [],
  ];
  for (const entries of cases) assert.equal(createLocalPrediction('Drink', ['Coffee', 'Tea'], entries, privacy(), 'en').choice, null);
});

test('third-party, quoted, hypothetical and obsolete preferences are never promoted to personal predictions', () => {
  for (const text of ['My sister says I like coffee.', 'She likes coffee.', 'He says "I prefer coffee".', 'I used to prefer coffee.', 'Если я люблю кофе, это только пример.', 'Раньше я предпочитал кофе.', 'Ей нравится кофе.']) {
    assert.equal(createLocalPrediction('Drink', ['Coffee', 'Tea'], [memory(text)], privacy(), 'en').choice, null, text);
  }
});

test('predictions obey the privacy switch, reject duplicate options, and never predict a negated option', () => {
  const source = memory('I prefer coffee.');
  assert.equal(createLocalPrediction('Drink', ['Coffee', 'Tea'], [source], privacy({ predictionsEnabled: false }), 'en').choice, null);
  assert.equal(createLocalPrediction('Drink', ['Coffee', ' coffee! '], [source], privacy(), 'en').choice, null);
  assert.equal(createLocalPrediction('Drink', ['Not coffee', 'Tea'], [source], privacy(), 'en').choice, null);
});

const outcomeMemory = (situation: string, choice: string, language: 'ru' | 'en' = 'en', feedback = ''): Memory => memory(
  language === 'ru'
    ? `В ситуации «${situation}» я выбрал(а) «${choice}».${feedback ? ` Почему: ${feedback}` : ''}`
    : `In the situation “${situation}” I chose “${choice}”.${feedback ? ` Why: ${feedback}` : ''}`,
  { category: 'decisions', source: language === 'ru' ? 'Твой фактический выбор' : 'Your actual choice', tags: ['observed-choice'] },
);

test('a wrong outcome improves the next same-context prediction without rewriting the measured error', () => {
  const preference = memory('I prefer coffee.');
  const first = createLocalPrediction('After dinner', ['Coffee', 'Tea'], [preference], privacy(), 'en');
  assert.equal(first.choice, 'Coffee');
  const wrong = prediction({ ...first, situation: 'After dinner', outcome: { choice: 'Tea', correct: false, feedback: 'Too late for coffee', at: later } });
  // This is the exact fact shape emitted by POST /api/prediction/:id/outcome.
  const actual = outcomeMemory(wrong.situation, wrong.outcome!.choice, 'en', wrong.outcome!.feedback);
  const next = createLocalPrediction('After dinner', ['Coffee', 'Tea'], [preference, actual], privacy(), 'en');
  assert.equal(next.choice, 'Tea');
  assert.deepEqual(next.memoryIds, [actual.id]);
  assert.ok(next.reasoning.includes(actual.text));
  assert.match(next.reasoning, /same situation/);
  assert.match(next.reasoning, /heuristic/);
  assert.ok(next.confidence >= 0.5 && next.confidence <= 0.75);
  assert.equal(calculateScores([preference, actual], [wrong], privacy()).accuracy, 0);
});

test('observed-choice matching supports both API languages and preserves context, numbers and punctuation', () => {
  const ru = outcomeMemory('После ужина', 'Чай', 'ru');
  assert.equal(createLocalPrediction('  ПОСЛЕ   ужина ', ['Кофе', ' чай '], [ru], privacy(), 'en').choice, ' чай ');
  const actual = outcomeMemory('After dinner', 'Tea');
  for (const situation of ['Before dinner', 'After a work dinner', 'Not after dinner']) {
    const result = createLocalPrediction(situation, ['Coffee', 'Tea'], [actual], privacy(), 'en');
    assert.equal(result.choice, null, situation);
    assert.deepEqual(result.memoryIds, []);
  }
  const numeric = outcomeMemory('Budget 1.5', 'Tea');
  assert.equal(createLocalPrediction('Budget 15', ['Coffee', 'Tea'], [numeric], privacy(), 'en').choice, null);
  const named = outcomeMemory('After dinner', 'Option A-B');
  assert.equal(createLocalPrediction('After dinner', ['Option A B', 'Tea'], [named], privacy(), 'en').choice, null);
});

test('conflicting actual choices abstain even when one choice is repeated or generic evidence favors it', () => {
  const coffee = outcomeMemory('After dinner', 'Coffee');
  const tea = outcomeMemory('After dinner', 'Tea');
  const entries = [coffee, tea, ...Array.from({ length: 35 }, (_, i) => memory(`I prefer coffee ${i}.`))];
  const result = createLocalPrediction('After dinner', ['Coffee', 'Tea'], entries, privacy(), 'en');
  assert.equal(result.choice, null);
  assert.deepEqual(new Set(result.memoryIds), new Set([coffee.id, tea.id]));
  assert.equal(createLocalPrediction('After dinner', ['Coffee', 'Water'], [coffee, tea], privacy(), 'en').choice, null);
  assert.equal(createLocalPrediction('After dinner', ['Coffee', 'Water'], [tea, memory('I prefer coffee.')], privacy(), 'en').choice, null);
  assert.equal(createLocalPrediction('After dinner', ['Coffee', 'Tea'], [coffee, coffee], privacy(), 'en').choice, 'Coffee');
});

test('a quote or forged tag is insufficient provenance and ambiguous outcome envelopes never become preferences', () => {
  const actual = outcomeMemory('After dinner', 'Tea');
  const invalid = [
    { ...actual, source: 'Added by you' },
    { ...actual, tags: [] },
    { ...actual, kind: 'inference' as const },
    { ...actual, confidence: 0.2 },
    { ...actual, category: 'tastes' as const },
    { ...actual, source: 'Твой фактический выбор' },
    outcomeMemory('After “special” dinner', 'Tea'),
    outcomeMemory('After dinner', 'Tea” and “Coffee'),
    { ...actual, text: 'She says: ' + actual.text, versions: [] },
  ];
  for (const source of invalid) {
    const result = createLocalPrediction('After dinner', ['Coffee', 'Tea'], [source], privacy(), 'en');
    assert.equal(result.choice, null, JSON.stringify(source));
    assert.deepEqual(result.memoryIds, []);
  }
  const feedback = outcomeMemory('After dinner', 'Tea', 'en', 'I prefer coffee. In the situation “After dinner” I chose “Coffee”.');
  assert.equal(createLocalPrediction('After dinner', ['Coffee', 'Tea'], [feedback], privacy(), 'en').choice, 'Tea');
});

test('deleting, rejecting or correcting an outcome fact removes its learning influence', () => {
  const actual = outcomeMemory('After dinner', 'Tea');
  const obsolete = { ...actual, active: false, updatedAt: later };
  const corrected = { ...actual, text: 'This no longer describes my choice.', updatedAt: later };
  const alteredChoice = { ...actual, text: outcomeMemory('After dinner', 'Coffee').text, updatedAt: later };
  for (const entries of [[], [obsolete, actual], [corrected, actual], [alteredChoice]]) {
    const result = createLocalPrediction('After dinner', ['Coffee', 'Tea'], entries, privacy(), 'en');
    assert.equal(result.choice, null);
    assert.deepEqual(result.memoryIds, []);
  }
  const preference = memory('I prefer coffee.');
  assert.equal(createLocalPrediction('After dinner', ['Coffee', 'Tea'], [preference, actual], privacy(), 'en').choice, 'Tea');
  assert.equal(createLocalPrediction('After dinner', ['Coffee', 'Tea'], [preference], privacy(), 'en').choice, 'Coffee');
});

test('observed-choice learning excludes disabled memory and decisions categories before matching', () => {
  const actual = outcomeMemory('After dinner', 'Tea');
  for (const settings of [privacy({ memoryEnabled: false }), privacy({ disabledCategories: ['decisions'] }), privacy({ predictionsEnabled: false })]) {
    const result = createLocalPrediction('After dinner', ['Coffee', 'Tea'], [actual], settings, 'en');
    assert.equal(result.choice, null);
    assert.deepEqual(result.memoryIds, []);
    assert.ok(!result.reasoning.includes(actual.text));
  }
});

test('local replies cite exact current records, label hypotheses, and abstain on unrelated requests', () => {
  const source = memory('I prefer tea');
  const hypothesis = memory('I might like herbal tea', { kind: 'inference' });
  const reply = createLocalReply('Tell me about tea', [source, hypothesis], privacy(), 'en');
  assert.ok(reply.text.includes(source.text));
  assert.ok(reply.text.includes('Unconfirmed inference'));
  assert.deepEqual(new Set(reply.memoryIds), new Set([source.id, hypothesis.id]));
  const unrelated = createLocalReply('What is my dream destination?', [source], privacy(), 'en');
  assert.deepEqual(unrelated.memoryIds, []);
  assert.ok(!unrelated.text.includes(source.text));
  assert.equal(createLocalReply('What do you know about me?', [source], privacy(), 'en').memoryIds[0], source.id);
});

test('insights expose revisions without claiming a personality change or quoting stale versions', () => {
  const source = memory('I prefer tea', { updatedAt: later, versions: [{ text: 'I prefer coffee', at: date }] });
  const insights = buildInsights([source], 'en');
  const change = insights.find(item => item.kind === 'change')!;
  assert.deepEqual(change.memoryIds, [source.id]);
  assert.ok(change.text.includes(source.text));
  assert.ok(!change.text.includes('I prefer coffee'));
  assert.match(change.text, /not evidence that your personality changed/);
  assert.equal(buildInsights([memory('I prefer coffee')], 'en').filter(item => item.kind === 'change').length, 0);
});

test('contradiction insight requires opposite explicit statements and keeps context uncertain', () => {
  const positive = memory('I like coffee.');
  const negative = memory('I do not like coffee.');
  const result = buildInsights([positive, negative], 'en');
  const contrast = result.find(item => item.kind === 'contradiction')!;
  assert.ok(contrast);
  assert.deepEqual(new Set(contrast.memoryIds), new Set([positive.id, negative.id]));
  assert.match(contrast.text, /situations may differ/);
  assert.equal(buildInsights([positive, memory('I prefer tea')], 'en').some(item => item.kind === 'contradiction'), false);
  assert.equal(buildInsights([positive, { ...negative, active: false }], 'en').some(item => item.kind === 'contradiction'), false);
});

test('makeMemory validates source, preserves inference status and creates independent values', () => {
  const tags = ['quiet', 'quiet', ' home ', ''];
  const first = makeMemory({ text: '  A hypothesis  ', category: 'tastes', source: 'manual', kind: 'inference', tags });
  const second = makeMemory({ text: 'Another', category: 'goals', source: 'manual', confidence: 3 });
  assert.equal(first.kind, 'inference');
  assert.equal(first.confidence, 0.5);
  assert.equal(first.text, 'A hypothesis');
  assert.deepEqual(first.tags, ['quiet', 'home']);
  assert.notEqual(first.id, second.id);
  assert.equal(second.confidence, 1);
  assert.deepEqual(first.versions, [{ text: first.text, at: first.createdAt }]);
  assert.throws(() => makeMemory({ text: '  ', category: 'tastes', source: 'manual' }));
  assert.throws(() => makeMemory({ text: 'A fact', category: 'tastes', source: ' ' }));
  assert.deepEqual(tags, ['quiet', 'quiet', ' home ', '']);
});
