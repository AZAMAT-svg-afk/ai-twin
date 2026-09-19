export type Locale = 'ru' | 'en';
export type Category = 'decisions' | 'values' | 'tastes' | 'communication' | 'emotions' | 'habits' | 'goals' | 'relationships';
export interface Memory {
  id: string;
  text: string;
  category: Category;
  kind: 'fact' | 'inference';
  confidence: number;
  source: string;
  createdAt: string;
  updatedAt: string;
  active: boolean;
  versions: Array<{ text: string; at: string }>;
  tags: string[];
}
export interface Message {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  memoryIds: string[];
}
export interface Prediction {
  id: string;
  situation: string;
  options: string[];
  choice: string | null;
  confidence: number;
  reasoning: string;
  memoryIds: string[];
  createdAt: string;
  outcome?: { choice: string; correct: boolean; feedback: string; at: string };
}
export interface Profile { id: string; name: string; locale: Locale; onboarded: boolean; demo: boolean }
export interface Privacy {
  memoryEnabled: boolean;
  predictionsEnabled: boolean;
  disabledCategories: Category[];
  sound: boolean;
  haptics: boolean;
  reducedMotion: boolean;
}
export interface Question {
  id: string;
  text: Record<Locale, string>;
  category: Category;
  options: Array<{ id: string; text: Record<Locale, string>; memory: Record<Locale, string>; tags: string[] }>;
  informationGain: number;
  sensitivity: number;
  followUp?: { optionId: string; questionId: string };
}
export interface Answer { questionId: string; optionId: string; at: string }
export interface Insight {
  id: string;
  title: string;
  text: string;
  memoryIds: string[];
  kind: 'observation' | 'contradiction' | 'change';
}
export interface Scores {
  understanding: number;
  categories: Record<Category, number>;
  accuracy: number | null;
  predictionCount: number;
  correctCount: number;
  brierScore: number | null;
}
export interface Goal { id: string; text: string; createdAt: string; done: boolean }
export interface Relationship { id: string; name: string; context: string; createdAt: string }
export interface AIStatus {
  engine: 'local' | 'ollama' | 'anthropic' | 'gateway';
  model?: string;
  status: 'unconfigured' | 'ready' | 'unavailable';
}
export interface Snapshot {
  profile: Profile;
  memories: Memory[];
  messages: Message[];
  predictions: Prediction[];
  privacy: Privacy;
  scores: Scores;
  question: Question | null;
  insights: Insight[];
  answers: Answer[];
  goals: Goal[];
  relationships: Relationship[];
  provider: 'local' | 'remote';
  ai?: AIStatus;
}
