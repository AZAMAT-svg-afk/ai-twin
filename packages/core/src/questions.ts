import type { Category, Locale, Question } from './types';

const l = (ru: string, en: string): Record<Locale, string> => ({ ru, en });
const option = (id: string, ru: string, en: string, memoryRu: string, memoryEn: string, ...tags: string[]) => ({
  id, text: l(ru, en), memory: l(memoryRu, memoryEn), tags,
});
const question = (
  id: string, category: Category, ru: string, en: string, options: Question['options'],
  informationGain = 0.8, sensitivity = 0.1, followUp?: Question['followUp'],
): Question => ({ id, category, text: l(ru, en), options, informationGain, sensitivity, ...(followUp ? { followUp } : {}) });

/** Every memory is an explicit self-report, not a diagnosis inferred from an option. */
export const questions: Question[] = [
  question('decisions-first', 'decisions', 'Когда нужно принять важное решение, с чего ты начинаешь?', 'When making an important decision, where do you start?', [
    option('research', 'Собираю факты', 'Gather facts', 'При важных решениях я предпочитаю сначала собирать факты.', 'For important decisions, I prefer to gather facts first.', 'deliberate', 'facts'),
    option('intuition', 'Прислушиваюсь к себе', 'Trust my intuition', 'При важных решениях я предпочитаю сначала прислушиваться к интуиции.', 'For important decisions, I prefer to start with my intuition.', 'intuition'),
    option('discuss', 'Обсуждаю с близким', 'Talk it through', 'При важных решениях я предпочитаю обсудить варианты с близким человеком.', 'For important decisions, I prefer to discuss options with someone close.', 'discussion'),
  ], 1, 0.05, { optionId: 'research', questionId: 'decisions-followup' }),
  question('values-first', 'values', 'Что для тебя важнее при выборе работы?', 'What matters most when choosing work?', [
    option('freedom', 'Свобода решений', 'Autonomy', 'При выборе работы я предпочитаю свободу решений.', 'When choosing work, I prefer autonomy.', 'autonomy'),
    option('stability', 'Стабильность', 'Stability', 'При выборе работы я предпочитаю стабильность.', 'When choosing work, I prefer stability.', 'stability'),
    option('meaning', 'Ощущение пользы', 'Making a difference', 'При выборе работы я предпочитаю ощущение пользы для других.', 'When choosing work, I prefer making a difference to others.', 'meaning'),
  ], 0.92, 0.1, { optionId: 'freedom', questionId: 'values-followup' }),
  question('tastes-first', 'tastes', 'Свободный вечер после насыщенной недели. Что выберешь?', 'A free evening after a busy week. What would you choose?', [
    option('quiet', 'Тихий вечер дома', 'A quiet evening at home', 'После насыщенной недели я предпочитаю тихий вечер дома.', 'After a busy week, I prefer a quiet evening at home.', 'quiet', 'home'),
    option('social', 'Встречу с друзьями', 'Meet friends', 'После насыщенной недели я предпочитаю встречу с друзьями.', 'After a busy week, I prefer meeting friends.', 'social', 'friends'),
    option('explore', 'Попробовать новое', 'Try something new', 'После насыщенной недели я предпочитаю попробовать новое занятие.', 'After a busy week, I prefer trying a new activity.', 'novelty'),
  ], 0.96, 0, { optionId: 'quiet', questionId: 'tastes-followup' }),
  question('communication-first', 'communication', 'Как тебе удобнее обсуждать сложную тему?', 'How do you prefer to discuss a difficult topic?', [
    option('write', 'Сначала написать', 'Write first', 'Для обсуждения сложной темы я предпочитаю сначала написать сообщение.', 'To discuss a difficult topic, I prefer to write a message first.', 'written'),
    option('talk', 'Поговорить лично', 'Talk in person', 'Для обсуждения сложной темы я предпочитаю поговорить лично.', 'To discuss a difficult topic, I prefer to talk in person.', 'in-person'),
    option('pause', 'Взять время подумать', 'Take time to think', 'Перед обсуждением сложной темы я предпочитаю взять время подумать.', 'Before discussing a difficult topic, I prefer to take time to think.', 'pause'),
  ], 0.85, 0.15, { optionId: 'write', questionId: 'communication-followup' }),
  question('emotions-first', 'emotions', 'Что обычно помогает тебе восстановиться после напряжённого дня?', 'What usually helps you recover after a stressful day?', [
    option('alone', 'Побыть в тишине', 'Spend time in quiet', 'После напряжённого дня мне помогает побыть в тишине.', 'After a stressful day, spending time in quiet helps me.', 'quiet', 'recovery'),
    option('share', 'Рассказать близкому', 'Share with someone close', 'После напряжённого дня мне помогает рассказать о нём близкому человеку.', 'After a stressful day, sharing it with someone close helps me.', 'support', 'recovery'),
    option('move', 'Прогулка или движение', 'A walk or movement', 'После напряжённого дня мне помогает прогулка или движение.', 'After a stressful day, walking or moving helps me.', 'movement', 'recovery'),
  ], 0.85, 0.35, { optionId: 'alone', questionId: 'emotions-followup' }),
  question('habits-first', 'habits', 'Когда тебе легче сосредоточиться?', 'When is it easier for you to focus?', [
    option('morning', 'Утром', 'In the morning', 'Мне легче сосредоточиться утром.', 'It is easier for me to focus in the morning.', 'morning', 'focus'),
    option('evening', 'Вечером', 'In the evening', 'Мне легче сосредоточиться вечером.', 'It is easier for me to focus in the evening.', 'evening', 'focus'),
    option('flexible', 'Зависит от дня', 'It depends on the day', 'Время, когда мне легче сосредоточиться, зависит от дня.', 'The time when I focus best depends on the day.', 'flexible', 'focus'),
  ], 0.8, 0.05, { optionId: 'morning', questionId: 'habits-followup' }),
  question('goals-first', 'goals', 'Какую перемену ты хотел бы поддержать сейчас?', 'What change would you like to support right now?', [
    option('learn', 'Освоить новый навык', 'Learn a new skill', 'Сейчас моя цель — освоить новый навык.', 'My current goal is to learn a new skill.', 'learning', 'goal'),
    option('balance', 'Освободить время для себя', 'Make time for myself', 'Сейчас моя цель — освободить больше времени для себя.', 'My current goal is to make more time for myself.', 'balance', 'goal'),
    option('finish', 'Завершить начатое', 'Finish what I started', 'Сейчас моя цель — завершить начатый проект.', 'My current goal is to finish a project I started.', 'completion', 'goal'),
  ], 0.85, 0.1, { optionId: 'learn', questionId: 'goals-followup' }),
  question('relationships-first', 'relationships', 'Что для тебя важнее в поддержке близкого человека?', 'What matters most in support from someone close?', [
    option('listen', 'Чтобы меня выслушали', 'Being listened to', 'В поддержке близкого человека я предпочитаю, чтобы меня сначала выслушали.', 'For support from someone close, I prefer to be listened to first.', 'listening'),
    option('advice', 'Честный совет', 'Honest advice', 'В поддержке близкого человека я предпочитаю честный совет.', 'For support from someone close, I prefer honest advice.', 'advice'),
    option('help', 'Практическая помощь', 'Practical help', 'В поддержке близкого человека я предпочитаю практическую помощь.', 'For support from someone close, I prefer practical help.', 'practical-help'),
  ], 0.8, 0.4, { optionId: 'listen', questionId: 'relationships-followup' }),

  question('decisions-followup', 'decisions', 'Ты начинаешь с фактов. Что помогает остановить сбор информации?', 'You start with facts. What helps you stop researching?', [
    option('deadline', 'Срок для решения', 'A decision deadline', 'Когда я собираю факты для решения, остановиться помогает заранее выбранный срок.', 'When gathering facts for a decision, a deadline helps me stop.', 'deadline', 'facts'),
    option('criteria', 'Понятные критерии', 'Clear criteria', 'Когда я собираю факты для решения, остановиться помогают понятные критерии.', 'When gathering facts for a decision, clear criteria help me stop.', 'criteria', 'facts'),
  ], 0.82, 0.05),
  question('values-followup', 'values', 'Ты выбрал свободу решений. В чём она особенно важна?', 'You chose autonomy. Where does it matter most?', [
    option('schedule', 'В своём расписании', 'My schedule', 'В работе мне особенно важна свобода выбирать своё расписание.', 'At work, choosing my own schedule matters especially to me.', 'autonomy', 'schedule'),
    option('method', 'В способе выполнять задачи', 'How I do my work', 'В работе мне особенно важна свобода выбирать способ выполнения задач.', 'At work, choosing how I carry out tasks matters especially to me.', 'autonomy', 'method'),
  ], 0.8, 0.1),
  question('tastes-followup', 'tastes', 'Что делает тихий вечер дома хорошим для тебя?', 'What makes a quiet evening at home good for you?', [
    option('book', 'Книга и минимум отвлечений', 'A book and few distractions', 'Для тихого вечера дома я предпочитаю книгу и минимум отвлечений.', 'For a quiet evening at home, I prefer a book and few distractions.', 'quiet', 'reading'),
    option('film', 'Фильм или сериал', 'A film or series', 'Для тихого вечера дома я предпочитаю фильм или сериал.', 'For a quiet evening at home, I prefer a film or series.', 'quiet', 'film'),
    option('company', 'Компания близкого человека', 'Someone close beside me', 'Для тихого вечера дома я предпочитаю компанию близкого человека.', 'For a quiet evening at home, I prefer the company of someone close.', 'quiet', 'company'),
  ], 0.75, 0),
  question('communication-followup', 'communication', 'Ты предпочитаешь сначала написать. Что это тебе даёт?', 'You prefer to write first. What does that give you?', [
    option('clarity', 'Время сформулировать мысль', 'Time to find the words', 'В сложном разговоре письменное сообщение даёт мне время сформулировать мысль.', 'In a difficult conversation, writing gives me time to find the words.', 'written', 'clarity'),
    option('space', 'Меньше давления в моменте', 'Less pressure in the moment', 'В сложном разговоре письменное сообщение помогает мне уменьшить давление в моменте.', 'In a difficult conversation, writing helps me reduce pressure in the moment.', 'written', 'space'),
  ], 0.8, 0.15),
  question('emotions-followup', 'emotions', 'Когда тебе нужна тишина, как близким лучше поддержать тебя?', 'When you need quiet, how can people close to you help?', [
    option('space', 'Дать мне время', 'Give me time', 'Когда мне нужна тишина после напряжённого дня, я предпочитаю, чтобы мне дали время.', 'When I need quiet after a stressful day, I prefer to be given time.', 'space', 'support'),
    option('present', 'Просто быть рядом', 'Just be nearby', 'Когда мне нужна тишина после напряжённого дня, я предпочитаю, чтобы близкий человек просто был рядом.', 'When I need quiet after a stressful day, I prefer someone close to just be nearby.', 'presence', 'support'),
  ], 0.8, 0.35),
  question('habits-followup', 'habits', 'Ты лучше сосредоточиваешься утром. Что обычно этому помогает?', 'You focus more easily in the morning. What usually helps?', [
    option('plan', 'План с вечера', 'A plan from the night before', 'Утром мне помогает сосредоточиться план, составленный с вечера.', 'A plan made the night before helps me focus in the morning.', 'morning', 'planning'),
    option('quiet', 'Время без уведомлений', 'Time without notifications', 'Утром мне помогает сосредоточиться время без уведомлений.', 'Time without notifications helps me focus in the morning.', 'morning', 'focus'),
  ], 0.8, 0.05),
  question('goals-followup', 'goals', 'Для нового навыка какой первый шаг тебе ближе?', 'For a new skill, which first step suits you better?', [
    option('practice', 'Небольшая практика', 'A small practical exercise', 'При освоении нового навыка я предпочитаю начать с небольшой практики.', 'When learning a new skill, I prefer to start with a small practical exercise.', 'learning', 'practice'),
    option('course', 'Структурированный курс', 'A structured course', 'При освоении нового навыка я предпочитаю начать со структурированного курса.', 'When learning a new skill, I prefer to start with a structured course.', 'learning', 'structure'),
  ], 0.8, 0.1),
  question('relationships-followup', 'relationships', 'Ты хочешь быть выслушанным. Когда совет будет уместен?', 'You want to be listened to. When would advice be welcome?', [
    option('ask', 'Когда я попрошу', 'When I ask for it', 'При поддержке близкого человека я предпочитаю получать совет, когда сам об этом попрошу.', 'For support from someone close, I prefer advice when I ask for it.', 'listening', 'boundaries'),
    option('after', 'После того как выговорюсь', 'After I have said my piece', 'При поддержке близкого человека я предпочитаю получать совет после того, как выговорюсь.', 'For support from someone close, I prefer advice after I have said my piece.', 'listening', 'advice'),
  ], 0.8, 0.35),
];
