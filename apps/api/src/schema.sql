PRAGMA foreign_keys = ON;
PRAGMA secure_delete = ON;
PRAGMA journal_mode = DELETE;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL, created_at TEXT NOT NULL, demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, locale TEXT NOT NULL CHECK(locale IN ('ru','en')),
  onboarded INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS privacy_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  memory_enabled INTEGER NOT NULL DEFAULT 1, predictions_enabled INTEGER NOT NULL DEFAULT 1,
  sound INTEGER NOT NULL DEFAULT 0, haptics INTEGER NOT NULL DEFAULT 1, reduced_motion INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS disabled_categories (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, category TEXT NOT NULL,
  PRIMARY KEY(user_id, category)
);
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL, category TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('fact','inference')),
  confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1), created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS memories_owner_category ON memories(user_id, category, active);
CREATE TABLE IF NOT EXISTS memory_sources (
  id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  source TEXT NOT NULL, reference_id TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_versions (
  id INTEGER PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  text TEXT NOT NULL, at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_tags (
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE, tag TEXT NOT NULL,
  PRIMARY KEY(memory_id,tag)
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE, created_at TEXT NOT NULL
);
-- Survives conversation erasure so pending replies cannot restore deleted chat.
CREATE TABLE IF NOT EXISTS chat_epochs (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('user','assistant')), text TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_owner_date ON messages(user_id,created_at);
-- A durable boundary prevents forgotten or newly restricted details from returning through chat history.
CREATE TABLE IF NOT EXISTS chat_context_epochs (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS message_context (
  message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS message_memories (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  PRIMARY KEY(message_id,memory_id)
);
CREATE TABLE IF NOT EXISTS predictions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  situation TEXT NOT NULL, choice TEXT, confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1),
  reasoning TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS predictions_owner_date ON predictions(user_id,created_at);
CREATE TABLE IF NOT EXISTS prediction_options (
  prediction_id TEXT NOT NULL REFERENCES predictions(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY(prediction_id,position), UNIQUE(prediction_id,text)
);
CREATE TABLE IF NOT EXISTS prediction_memories (
  prediction_id TEXT NOT NULL REFERENCES predictions(id) ON DELETE CASCADE,
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE, PRIMARY KEY(prediction_id,memory_id)
);
CREATE TABLE IF NOT EXISTS prediction_outcomes (
  prediction_id TEXT PRIMARY KEY REFERENCES predictions(id) ON DELETE CASCADE,
  choice TEXT NOT NULL, correct INTEGER NOT NULL, feedback TEXT NOT NULL, at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS question_answers (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, question_id TEXT NOT NULL,
  option_id TEXT NOT NULL, at TEXT NOT NULL,
  memory_id TEXT REFERENCES memories(id) ON DELETE CASCADE,
  PRIMARY KEY(user_id,question_id)
);
CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS relationships (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, context TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event TEXT NOT NULL, at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_owner_date ON audit_logs(user_id,at);
