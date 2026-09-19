import { questions } from './questions';
import type { Answer, Category, Insight, Locale, Memory, Prediction, Privacy, Question, Scores } from './types';
export * from './types';
export { questions } from './questions';

export const categories: Category[] = ['decisions', 'values', 'tastes', 'communication', 'emotions', 'habits', 'goals', 'relationships'];
export const defaultPrivacy: Privacy = {
  memoryEnabled: true,
  predictionsEnabled: true,
  disabledCategories: [],
  sound: false,
  haptics: true,
  reducedMotion: false,
};

const clamp = (value: number, low = 0, high = 1): number => Number.isFinite(value) ? Math.max(low, Math.min(high, value)) : low;
const normalize = (text: string): string => text.toLocaleLowerCase().normalize('NFKC').replace(/ё/g, 'е');
const words = (text: string): string[] => normalize(text).match(/[\p{L}\p{N}]+/gu) ?? [];
const identity = (text: string): string => words(text).join(' ');
const time = (date: string): number => Number.isFinite(Date.parse(date)) ? Date.parse(date) : 0;
const localized = (locale: Locale, ru: string, en: string): string => locale === 'ru' ? ru : en;

// These are lexical equivalences, not claims about someone's personality.
const equivalentGroups = [
  ['home', 'дом', 'дома', 'домой'],
  ['quiet', 'тихо', 'тихий', 'тихая', 'тихое', 'тихом', 'тихого', 'тишина', 'тишине', 'тишину'],
  ['friend', 'friends', 'друг', 'друзья', 'друзьями', 'друзей'],
  ['meet', 'meeting', 'встреча', 'встречу', 'встречи', 'встретиться'],
  ['evening', 'вечер', 'вечером', 'вечера'],
  ['morning', 'утро', 'утром', 'утра'],
  ['fact', 'facts', 'факты', 'фактов', 'фактами'],
  ['book', 'books', 'книга', 'книгу', 'книги', 'книгой'],
  ['film', 'movie', 'фильм', 'фильма', 'фильмы'],
  ['walk', 'walking', 'прогулка', 'прогулку', 'прогулки', 'гулять'],
  ['work', 'работа', 'работу', 'работе', 'работы'],
  ['stability', 'стабильность', 'стабильности'],
  ['autonomy', 'свобода', 'свободу', 'свободы'],
  ['write', 'writing', 'написать', 'писать', 'письменно', 'письменное'],
  ['message', 'messages', 'сообщение', 'сообщения'],
  ['coffee', 'кофе'],
  ['tea', 'чай', 'чая'],
  ['party', 'parties', 'вечеринка', 'вечеринку', 'вечеринки'],
  ['advice', 'совет', 'совета', 'советы'],
  ['learn', 'learning', 'учиться', 'учеба', 'учебу'],
];
const equivalents = new Map(equivalentGroups.flatMap(group => group.map(word => [word, group[0]] as const)));
const stopWords = new Set(words(`i me my mine you your we our the a an and or to of for in on at is are am be it this that these those do does did would should can could will have has had what how when where about tell know remember after with first usually prefer choose like enjoy want
я мне меня мое мой мои ты тебе тебя твои твой мы наш это этот эта что как когда где о об про и или а но в во на по при для из к с со у за ли бы уже еще после перед чтобы который которая какие какой нужно мне тебя себе себя сначала обычно предпочитаю выбираю люблю нравится хочу`));
function tokens(text: string): Set<string> {
  return new Set(words(text).filter(word => word.length > 1 && !stopWords.has(word)).map(word => equivalents.get(word) ?? word));
}
function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared++;
  return shared / a.size;
}

/** Last version of an ID wins, including a tombstone. Never revive an old active copy. */
export function filterMemories(memories: Memory[], privacy: Privacy): Memory[] {
  if (!privacy.memoryEnabled) return [];
  const latest = new Map<string, Memory>();
  for (const memory of memories) {
    const previous = latest.get(memory.id);
    if (!previous || time(memory.updatedAt) >= time(previous.updatedAt)) latest.set(memory.id, memory);
  }
  return [...latest.values()].filter(memory => memory.active && categories.includes(memory.category)
    && !privacy.disabledCategories.includes(memory.category) && memory.text.trim().length > 0);
}

export function makeMemory(input: {
  text: string; category: Category; source: string; kind?: Memory['kind']; confidence?: number; tags?: string[];
}): Memory {
  const text = input.text.trim();
  if (!text) throw new Error('Memory text is required');
  if (!categories.includes(input.category)) throw new Error('Unknown memory category');
  if (!input.source.trim()) throw new Error('Memory source is required');
  if (input.kind !== undefined && input.kind !== 'fact' && input.kind !== 'inference') throw new Error('Unknown memory kind');
  const now = new Date().toISOString();
  const kind = input.kind ?? 'fact';
  // An entity ID is not an authentication token; native fallback has no Node dependency.
  const id = globalThis.crypto?.randomUUID?.() ?? `memory-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  return {
    id, text, category: input.category, source: input.source.trim(), kind,
    confidence: clamp(input.confidence ?? (kind === 'fact' ? 1 : 0.5)),
    createdAt: now, updatedAt: now, active: true, versions: [{ text, at: now }],
    tags: [...new Set((input.tags ?? []).map(tag => tag.trim()).filter(Boolean))].slice(0, 30),
  };
}

function coverage(memories: Memory[], privacy: Privacy): Record<Category, number> {
  const result = Object.fromEntries(categories.map(category => [category, 0])) as Record<Category, number>;
  const seenText = new Set<string>();
  const seenAnswers = new Set<string>();
  const relevant = filterMemories(memories, privacy).sort((a, b) => time(b.updatedAt) - time(a.updatedAt));
  for (const memory of relevant) {
    const textKey = `${memory.category}:${identity(memory.text)}`;
    const answerKey = /^(question|answer)[:/]/i.test(memory.source) ? memory.source : null;
    if (seenText.has(textKey) || (answerKey && seenAnswers.has(answerKey))) continue;
    seenText.add(textKey);
    if (answerKey) seenAnswers.add(answerKey);
    result[memory.category] += clamp(memory.confidence) * (memory.kind === 'fact' ? 1 : 0.35);
  }
  for (const category of categories) result[category] = Math.round(clamp(result[category] / 5) * 100);
  return result;
}

/** Coverage is an explicit heuristic; Brier is for the event "the committed choice was correct". */
export function calculateScores(memories: Memory[], predictions: Prediction[], privacy: Privacy): Scores {
  const categoryScores = coverage(memories, privacy);
  const seen = new Set<string>();
  let predictionCount = 0;
  let correctCount = 0;
  let brierSum = 0;
  let brierCount = 0;
  for (const prediction of predictions) {
    if (seen.has(prediction.id) || prediction.choice === null || !prediction.outcome) continue;
    if (!prediction.options.includes(prediction.choice) || !prediction.options.includes(prediction.outcome.choice)) continue;
    if (!time(prediction.createdAt) || !time(prediction.outcome.at) || time(prediction.outcome.at) < time(prediction.createdAt)) continue;
    seen.add(prediction.id);
    predictionCount++;
    const correct = prediction.choice === prediction.outcome.choice;
    correctCount += Number(correct);
    if (Number.isFinite(prediction.confidence) && prediction.confidence >= 0 && prediction.confidence <= 1) {
      brierSum += (prediction.confidence - Number(correct)) ** 2;
      brierCount++;
    }
  }
  return {
    understanding: Math.round(categories.reduce((sum, category) => sum + categoryScores[category], 0) / categories.length),
    categories: categoryScores,
    accuracy: predictionCount ? Math.round(correctCount / predictionCount * 100) : null,
    predictionCount, correctCount,
    brierScore: brierCount ? Math.round(brierSum / brierCount * 10_000) / 10_000 : null,
  };
}

export function retrieveMemories(query: string, memories: Memory[], privacy: Privacy, limit = 6): Memory[] {
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.min(100, Math.floor(limit))) : 6;
  if (!safeLimit) return [];
  const available = filterMemories(memories, privacy).filter(memory => clamp(memory.confidence) > 0);
  const queryTokens = tokens(query);
  const queryHasContent = query.trim().length > 0;
  if (queryHasContent && queryTokens.size === 0) return [];
  const newest = Math.max(0, ...available.map(memory => time(memory.updatedAt)));
  const repeated = new Map<string, number>();
  for (const memory of available) for (const token of tokens(memory.text)) repeated.set(token, (repeated.get(token) ?? 0) + 1);
  return available.map(memory => {
    const body = tokens(memory.text);
    const textMatch = overlap(queryTokens, body);
    const tagMatch = overlap(queryTokens, tokens(memory.tags.join(' ')));
    const match = textMatch + tagMatch * 0.15;
    // Tags alone never establish that a personal assertion is relevant.
    if (queryHasContent && textMatch === 0) return { memory, score: -1 };
    const daysOld = Math.max(0, newest - time(memory.updatedAt)) / 86_400_000;
    const recency = 1 / (1 + daysOld / 90);
    const frequency = body.size ? [...body].reduce((sum, token) => sum + Math.min(3, repeated.get(token) ?? 1), 0) / body.size / 3 : 0;
    const importance = memory.source.startsWith('prediction:') || memory.tags.includes('important') ? 1 : 0.5;
    return { memory, score: match * 10 + clamp(memory.confidence) * 0.3 + recency * 0.15 + importance * 0.1 + frequency * 0.05 };
  }).filter(item => item.score >= 0).sort((a, b) => b.score - a.score || a.memory.id.localeCompare(b.memory.id))
    .slice(0, safeLimit).map(item => item.memory);
}

export function selectQuestion(memories: Memory[], answers: Answer[], privacy: Privacy): Question | null {
  if (!privacy.memoryEnabled) return null;
  const allowed = filterMemories(memories, privacy);
  const categoryScores = coverage(allowed, privacy);
  const answered = new Map<string, Answer>();
  for (const answer of answers) {
    const previous = answered.get(answer.questionId);
    if (!previous || time(answer.at) >= time(previous.at)) answered.set(answer.questionId, answer);
  }
  const followups = new Map(questions.filter(item => item.followUp).map(item => [item.followUp!.questionId, item]));
  const lastAnswerTime = Math.max(0, ...answers.map(answer => time(answer.at)));
  const candidates: Array<{ question: Question; score: number }> = [];
  for (const candidate of questions) {
    if (answered.has(candidate.id) || privacy.disabledCategories.includes(candidate.category)) continue;
    const parent = followups.get(candidate.id);
    let followsLatest = false;
    if (parent?.followUp) {
      const answer = answered.get(parent.id);
      if (answer?.optionId !== parent.followUp.optionId) continue;
      // The contextual assertion in a follow-up must still be supported by an active memory.
      const selected = parent.options.find(option => option.id === answer.optionId);
      const supported = selected && allowed.some(memory => memory.kind === 'fact' && memory.category === parent.category
        && Object.values(selected.memory).some(text => identity(text) === identity(memory.text)));
      if (!supported) continue;
      followsLatest = time(answer.at) === lastAnswerTime;
    }
    const gap = Math.max(0.1, 1 - categoryScores[candidate.category] / 100);
    const relevant = followsLatest ? 2.1 : 1;
    const evidence = allowed.filter(memory => memory.category === candidate.category);
    const averageConfidence = evidence.length ? evidence.reduce((sum, memory) => sum + clamp(memory.confidence), 0) / evidence.length : 0;
    const confidenceImpact = 1 + (1 - averageConfidence) * 0.2;
    candidates.push({ question: candidate, score: candidate.informationGain * gap * relevant * confidenceImpact - candidate.sensitivity * 0.2 });
  }
  return candidates.sort((a, b) => b.score - a.score)[0]?.question ?? null;
}

const negation = new Set(['не', 'нет', 'никогда', 'ни', 'без', 'избегаю', 'not', 'never', 'no', 'without', 'avoid', 'hate', 'dislike', 'don', 'doesn', 'isn', 'aren', 'won', 'wouldn', 'can', 'cannot']);
const preference = new Set(['предпочитаю', 'выбираю', 'люблю', 'нравится', 'хочу', 'избегаю', 'ненавижу', 'prefer', 'choose', 'like', 'enjoy', 'want', 'dislike', 'hate', 'avoid']);
function clauses(text: string): string[] {
  return text.split(/[.!?;\n]+|\s+(?:но|зато|but|however)\s+|,\s*(?:а|а вот|instead)\s+/iu).map(value => value.trim()).filter(Boolean);
}
function hasNegation(text: string): boolean { return words(text).some(word => negation.has(word)); }
function preferenceClauses(memory: Memory): Array<{ text: string; negative: boolean }> {
  if (memory.kind !== 'fact' || clamp(memory.confidence) < 0.5) return [];
  // Do not turn a quote, a third person's preference, a hypothetical or a past preference into a claim about the user now.
  if (/[«»“”"]/.test(memory.text) || /(?:^|\s)(?:если|раньше|прежде|например|сказал|сказала|говорит|сестра|брат|мама|папа|он|она|if|example|said|says|sister|brother|mother|father|he|she)(?:\s|[,.:])/iu.test(memory.text)
    || /\bused to\b/iu.test(memory.text)) return [];
  return clauses(memory.text).flatMap(clause => {
    const list = words(clause);
    const start = list.findIndex(word => preference.has(word));
    if (start < 0) return [];
    const verb = list[start];
    if (/^[a-z]+$/.test(verb) && !list.slice(Math.max(0, start - 4), start).includes('i')) return [];
    if (verb === 'нравится' && !list.slice(0, start).includes('мне')) return [];
    return [{ text: list.slice(start + 1).join(' '), negative: hasNegation(clause) || verb === 'ненавижу' }];
  });
}

export interface LocalPrediction { choice: string | null; confidence: number; reasoning: string; memoryIds: string[] }

// Outcome text is a server-authored envelope. Neither arbitrary quotations nor a tag alone
// establish an observed choice. Edits lose this provenance in the API; also reject old versions here.
function observedChoice(memory: Memory): { situation: string; choice: string } | null {
  if (memory.category !== 'decisions' || memory.kind !== 'fact' || clamp(memory.confidence) < 0.5
    || !memory.tags.includes('observed-choice') || memory.versions.some(version => version.text !== memory.text)) return null;
  const pattern = memory.source === 'Твой фактический выбор'
    ? /^В ситуации «([^«»“”"\r\n]+)» я выбрал\(а\) «([^«»“”"\r\n]+)»\.(?: Почему: [\s\S]*)?$/u
    : memory.source === 'Your actual choice'
      ? /^In the situation “([^«»“”"\r\n]+)” I chose “([^«»“”"\r\n]+)”\.(?: Why: [\s\S]*)?$/u
      : null;
  const match = pattern?.exec(memory.text);
  return match ? { situation: match[1], choice: match[2] } : null;
}

// Keep punctuation, numbers, and word order: semantic/token overlap would transfer a choice
// into a different situation (or turn e.g. 1.5 into 15). Only casing and spacing may differ.
const observedIdentity = (text: string): string => normalize(text).trim().replace(/\s+/gu, ' ');

export function createLocalPrediction(situation: string, options: string[], memories: Memory[], privacy: Privacy, locale: Locale): LocalPrediction {
  const abstain = (ru: string, en: string, memoryIds: string[] = []): LocalPrediction => ({ choice: null, confidence: 0, reasoning: localized(locale, ru, en), memoryIds });
  if (!privacy.predictionsEnabled) return abstain('Прогнозы выключены в настройках приватности.', 'Predictions are disabled in your privacy settings.');
  if (options.length < 2 || options.length > 8 || options.some(option => !option.trim()) || new Set(options.map(identity)).size !== options.length) {
    return abstain('Для прогноза нужны от двух до восьми разных вариантов.', 'A prediction needs two to eight distinct options.');
  }
  const observations = filterMemories(memories, privacy).flatMap(memory => {
    const observed = observedChoice(memory);
    return observed && observedIdentity(observed.situation) === observedIdentity(situation) ? [{ memory, ...observed }] : [];
  });
  if (observations.length) {
    const choices = new Set(observations.map(observed => observedIdentity(observed.choice)));
    const memoryIds = observations.map(observed => observed.memory.id);
    if (choices.size !== 1) return abstain(
      'Для этой ситуации ты сохранил разные фактические выборы. Мне нужно уточнение, прежде чем предсказывать следующий.',
      'You recorded different actual choices for this situation. I need clarification before predicting the next one.', memoryIds);
    const choice = options.find(option => observedIdentity(option) === observedIdentity(observations[0].choice));
    if (!choice) return abstain(
      'Твоего прошлого выбора для этой ситуации нет среди текущих вариантов. Нужен новый контекст.',
      'Your previous choice for this situation is absent from the current options. I need new context.', memoryIds);
    const supporting = observations.slice(0, 3);
    const quote = supporting.map(observed => `«${observed.memory.text}»`).join('\n');
    return {
      choice, confidence: 0.62, memoryIds: supporting.map(observed => observed.memory.id),
      reasoning: localized(locale,
        `Предварительно — «${choice}». В этой же ситуации ты уже сообщал такой фактический выбор:\n${quote}\nУчитываю этот результат только для совпадающей ситуации. Следующий выбор может отличаться; уверенность — эвристика, а не проверенная вероятность.`,
        `Tentatively, “${choice}”. You previously reported this actual choice in the same situation:\n${quote}\nI use this outcome only for a matching situation. Your next choice can differ; confidence is a heuristic, not a calibrated probability.`),
    };
  }
  const evidence = retrieveMemories(`${situation} ${options.join(' ')}`, memories, privacy, 30);
  const scored = options.map(option => {
    const optionTokens = tokens(option);
    const supporting: Memory[] = [];
    const contradicting: Memory[] = [];
    let score = 0;
    if (hasNegation(option) || optionTokens.size === 0) return { option, score, supporting, contradicting };
    const seen = new Set<string>();
    for (const memory of evidence) {
      if (seen.has(identity(memory.text))) continue;
      seen.add(identity(memory.text));
      const statements = preferenceClauses(memory);
      let strongest = 0;
      let negative = false;
      for (const statement of statements) {
        const match = overlap(optionTokens, tokens(statement.text));
        // A shared generic word is insufficient when the option has several meaningful words.
        if (match < 0.6) continue;
        if (statement.negative) negative = true;
        else strongest = Math.max(strongest, match * clamp(memory.confidence));
      }
      if (negative) contradicting.push(memory);
      if (strongest > 0) { supporting.push(memory); score += strongest; }
    }
    if (contradicting.length > 0) score = 0;
    return { option, score, supporting, contradicting };
  }).sort((a, b) => b.score - a.score);
  const best = scored[0];
  const next = scored[1];
  if (best.score < 0.5 || best.supporting.length === 0 || best.score - next.score < 0.25) {
    const conflicts = scored.flatMap(item => item.contradicting.length && item.supporting.length ? [...item.contradicting, ...item.supporting] : []);
    if (conflicts.length) return abstain('В памяти есть разные высказывания об этих вариантах. Нужен контекст: я пока не фиксирую выбор.', 'Your saved statements differ about these options. I need more context before committing to a choice.', [...new Set(conflicts.map(memory => memory.id))]);
    return abstain('В доступной памяти нет достаточно однозначного предпочтения для этих вариантов. Я пока не могу обоснованно предсказать выбор.', 'The available memories do not contain a clear enough preference for these options. I cannot make an evidence-based prediction yet.');
  }
  const supporting = best.supporting.slice(0, 3);
  const quote = supporting.map(memory => `«${memory.text}»`).join('\n');
  const confidence = Math.min(0.75, Math.round((0.52 + Math.min(best.score, 3) * 0.06) * 100) / 100);
  return {
    choice: best.option, confidence,
    reasoning: localized(locale,
      `Предварительно — «${best.option}». Опираюсь на твои сохранённые слова:\n${quote}\nЭто локальное сопоставление явного предпочтения с вариантом. Контекст может изменить выбор; уверенность — эвристика, а не проверенная вероятность.`,
      `Tentatively, “${best.option}”. This is based on your saved words:\n${quote}\nThis is a local match between an explicit preference and an option. Context can change the choice; confidence is a heuristic, not a calibrated probability.`),
    memoryIds: supporting.map(memory => memory.id),
  };
}

export function createLocalReply(text: string, memories: Memory[], privacy: Privacy, locale: Locale): { text: string; memoryIds: string[] } {
  if (!privacy.memoryEnabled) return {
    text: localized(locale, 'Использование памяти выключено. Я не использую сохранённые сведения. Включить память можно в настройках приватности.', 'Memory use is disabled. I am not using saved information. You can enable memory in privacy settings.'), memoryIds: [],
  };
  const inventory = /(?:что (?:ты )?(?:обо мне )?(?:знаешь|помнишь)|что ты знаешь обо мне|what do you (?:know|remember) about me|summari[sz]e (?:my|me))/iu.test(text);
  const evidence = retrieveMemories(inventory ? '' : text, memories, privacy, 3);
  if (!evidence.length) return {
    text: localized(locale,
      'В доступной памяти нет сведений, на которые я могу опереться в этом ответе. Расскажи о конкретном случае или добавь факт в Память. Локальный режим не делает выводов о тебе без источников.',
      'The available memories do not contain evidence I can use for this answer. Tell me about a specific situation or add a fact to Memory. Local mode does not make personal claims without sources.'), memoryIds: [],
  };
  const citations = evidence.map(memory => `${memory.kind === 'inference' ? localized(locale, 'Неподтверждённая гипотеза', 'Unconfirmed inference') : localized(locale, 'Твои сохранённые слова', 'Your saved words')}: «${memory.text}»`).join('\n\n');
  return {
    text: `${citations}\n\n${localized(locale, 'Это сведения из памяти, а не самостоятельный вывод. Какой контекст важно учесть сейчас?', 'These are saved statements, not a new conclusion. What context matters now?')}`,
    memoryIds: evidence.map(memory => memory.id),
  };
}

/** Pass privacy, or pass an already consent-filtered list. Historical versions are never treated as current facts. */
export function buildInsights(memories: Memory[], locale: Locale, privacy: Privacy = defaultPrivacy): Insight[] {
  const available = filterMemories(memories, privacy).filter(memory => clamp(memory.confidence) > 0)
    .sort((a, b) => time(b.updatedAt) - time(a.updatedAt));
  const insights: Insight[] = [];
  for (const memory of available) {
    const current = identity(memory.text);
    const changed = memory.versions.some(version => identity(version.text) !== current && time(version.at) <= time(memory.updatedAt));
    if (changed) insights.push({
      id: `change:${memory.id}`, kind: 'change', memoryIds: [memory.id],
      title: localized(locale, 'Ты уточнил запись', 'You revised a memory'),
      text: localized(locale, `Текущая версия: «${memory.text}». Предыдущая формулировка сохранена в истории. Это изменение записи, а не доказательство изменения характера.`, `Current version: “${memory.text}”. An earlier wording is saved in its history. This is a change to a record, not evidence that your personality changed.`),
    });
  }
  const compared = new Set<string>();
  for (let i = 0; i < available.length; i++) {
    const left = available[i];
    const leftStatements = preferenceClauses(left);
    for (let j = i + 1; j < available.length; j++) {
      const right = available[j];
      if (left.category !== right.category) continue;
      const differs = leftStatements.some(a => preferenceClauses(right).some(b => a.negative !== b.negative
        && tokens(a.text).size > 0 && overlap(tokens(a.text), tokens(b.text)) >= 0.8 && overlap(tokens(b.text), tokens(a.text)) >= 0.8));
      if (!differs) continue;
      const key = [left.id, right.id].sort().join(':');
      if (compared.has(key)) continue;
      compared.add(key);
      insights.push({
        id: `contrast:${key}`, kind: 'contradiction', memoryIds: [left.id, right.id],
        title: localized(locale, 'Стоит уточнить контекст', 'Worth clarifying the context'),
        text: localized(locale, `В двух записях разные формулировки: «${left.text}» и «${right.text}». Возможно, различаются ситуации; я не делаю вывода, какая запись верна.`, `Two records use different wording: “${left.text}” and “${right.text}”. Their situations may differ; I am not deciding which statement is correct.`),
      });
    }
  }
  const seen = new Set<string>();
  for (const memory of available) {
    if (seen.has(identity(memory.text))) continue;
    seen.add(identity(memory.text));
    insights.push({
      id: `observation:${memory.id}`, kind: 'observation', memoryIds: [memory.id],
      title: memory.kind === 'fact' ? localized(locale, 'Из твоих слов', 'In your words') : localized(locale, 'Гипотеза, которую нужно проверить', 'An inference to check'),
      text: memory.kind === 'fact' ? `«${memory.text}»` : localized(locale, `Неподтверждённая гипотеза: «${memory.text}». Она не считается установленным фактом.`, `Unconfirmed inference: “${memory.text}”. This is not treated as an established fact.`),
    });
  }
  return insights.slice(0, 12);
}
