-- Production schema DESIGN. The running API currently uses the SQLite adapter.
-- Apply through a migration role; connect the future API as a non-owner role.
-- Each transaction must SET LOCAL app.user_id = '<authenticated UUID>'.
BEGIN;
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TYPE memory_category AS ENUM ('decisions','values','tastes','communication','emotions','habits','goals','relationships');
CREATE TYPE knowledge_kind AS ENUM ('fact','inference');

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL,
  password_hash text NOT NULL, demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(id)
);
CREATE UNIQUE INDEX users_email ON users(lower(email));
CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user_expiry ON sessions(user_id,expires_at);
CREATE TABLE profiles (
  user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  name text NOT NULL, locale text NOT NULL DEFAULT 'ru' CHECK(locale IN ('ru','en')),
  onboarded boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE privacy_settings (
  user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  memory_enabled boolean NOT NULL DEFAULT true, predictions_enabled boolean NOT NULL DEFAULT true,
  sound boolean NOT NULL DEFAULT false, haptics boolean NOT NULL DEFAULT true,
  reduced_motion boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE disabled_categories (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, category memory_category NOT NULL,
  PRIMARY KEY(user_id,category)
);
CREATE TABLE memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  text text NOT NULL, category memory_category NOT NULL, kind knowledge_kind NOT NULL,
  confidence real NOT NULL CHECK(confidence BETWEEN 0 AND 1), active boolean NOT NULL DEFAULT true,
  importance real NOT NULL DEFAULT 0.5 CHECK(importance BETWEEN 0 AND 1),
  embedding vector(1536), embedding_model text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id,user_id)
);
CREATE INDEX memories_owner_category ON memories(user_id,category) WHERE active;
CREATE INDEX memories_text ON memories USING gin(to_tsvector('simple',text));
CREATE INDEX memories_vector ON memories USING hnsw(embedding vector_cosine_ops) WHERE active;
CREATE TABLE memory_tags (
  memory_id uuid NOT NULL, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, tag text NOT NULL,
  PRIMARY KEY(memory_id,tag), FOREIGN KEY(memory_id,user_id) REFERENCES memories(id,user_id) ON DELETE CASCADE
);
CREATE TABLE memory_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  memory_id uuid NOT NULL, source_type text NOT NULL CHECK(source_type IN ('answer','manual','outcome','goal','relationship','correction')),
  label text NOT NULL, reference_id text, created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(memory_id,user_id) REFERENCES memories(id,user_id) ON DELETE CASCADE
);
CREATE INDEX memory_sources_reference ON memory_sources(user_id,reference_id);
CREATE TABLE memory_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  memory_id uuid NOT NULL, text text NOT NULL, kind knowledge_kind NOT NULL,
  confidence real NOT NULL CHECK(confidence BETWEEN 0 AND 1), at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(memory_id,user_id) REFERENCES memories(id,user_id) ON DELETE CASCADE
);
CREATE TABLE preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  memory_id uuid NOT NULL, subject text NOT NULL, direction smallint NOT NULL CHECK(direction IN (-1,0,1)),
  FOREIGN KEY(memory_id,user_id) REFERENCES memories(id,user_id) ON DELETE CASCADE
);
CREATE TABLE "values" (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  memory_id uuid NOT NULL, label text NOT NULL,
  FOREIGN KEY(memory_id,user_id) REFERENCES memories(id,user_id) ON DELETE CASCADE
);
CREATE TABLE patterns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  memory_id uuid NOT NULL, description text NOT NULL, occurrences integer NOT NULL DEFAULT 1 CHECK(occurrences > 0),
  FOREIGN KEY(memory_id,user_id) REFERENCES memories(id,user_id) ON DELETE CASCADE
);
CREATE TABLE relationships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name text NOT NULL, context text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(id,user_id)
);
CREATE TABLE goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  text text NOT NULL, done boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(id,user_id)
);
CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(id,user_id)
);
CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  conversation_id uuid NOT NULL, role text NOT NULL CHECK(role IN ('user','assistant')),
  text text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(id,user_id),
  FOREIGN KEY(conversation_id,user_id) REFERENCES conversations(id,user_id) ON DELETE CASCADE
);
CREATE INDEX messages_conversation_time ON messages(user_id,conversation_id,created_at);
CREATE TABLE message_memories (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, message_id uuid NOT NULL, memory_id uuid NOT NULL,
  PRIMARY KEY(message_id,memory_id),
  FOREIGN KEY(message_id,user_id) REFERENCES messages(id,user_id) ON DELETE CASCADE,
  FOREIGN KEY(memory_id,user_id) REFERENCES memories(id,user_id) ON DELETE CASCADE
);
CREATE TABLE predictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  situation text NOT NULL, choice text, confidence real NOT NULL CHECK(confidence BETWEEN 0 AND 1),
  reasoning text NOT NULL, provider text NOT NULL CHECK(provider IN ('local','remote')),
  model_version text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(id,user_id)
);
CREATE INDEX predictions_owner_time ON predictions(user_id,created_at DESC);
CREATE TABLE prediction_options (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, prediction_id uuid NOT NULL,
  position smallint NOT NULL CHECK(position BETWEEN 0 AND 4), text text NOT NULL,
  PRIMARY KEY(prediction_id,position), UNIQUE(prediction_id,text),
  FOREIGN KEY(prediction_id,user_id) REFERENCES predictions(id,user_id) ON DELETE CASCADE
);
CREATE TABLE prediction_memories (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, prediction_id uuid NOT NULL, memory_id uuid NOT NULL,
  PRIMARY KEY(prediction_id,memory_id),
  FOREIGN KEY(prediction_id,user_id) REFERENCES predictions(id,user_id) ON DELETE CASCADE,
  FOREIGN KEY(memory_id,user_id) REFERENCES memories(id,user_id) ON DELETE CASCADE
);
CREATE TABLE prediction_outcomes (
  prediction_id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  choice text NOT NULL, correct boolean NOT NULL, feedback text NOT NULL DEFAULT '', at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(prediction_id,user_id) REFERENCES predictions(id,user_id) ON DELETE CASCADE,
  FOREIGN KEY(prediction_id,choice) REFERENCES prediction_options(prediction_id,text) ON DELETE CASCADE
);
CREATE TABLE insights (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('observation','contradiction','change')),
  title text NOT NULL, text text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(id,user_id)
);
CREATE TABLE insight_memories (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, insight_id uuid NOT NULL, memory_id uuid NOT NULL,
  PRIMARY KEY(insight_id,memory_id),
  FOREIGN KEY(insight_id,user_id) REFERENCES insights(id,user_id) ON DELETE CASCADE,
  FOREIGN KEY(memory_id,user_id) REFERENCES memories(id,user_id) ON DELETE CASCADE
);
CREATE TABLE questions (
  id text PRIMARY KEY, category memory_category NOT NULL, text_ru text NOT NULL, text_en text NOT NULL,
  information_gain real NOT NULL CHECK(information_gain BETWEEN 0 AND 1), sensitivity real NOT NULL CHECK(sensitivity BETWEEN 0 AND 1)
);
CREATE TABLE question_options (
  question_id text NOT NULL REFERENCES questions ON DELETE CASCADE, id text NOT NULL,
  text_ru text NOT NULL, text_en text NOT NULL, memory_ru text NOT NULL, memory_en text NOT NULL,
  follow_up_id text REFERENCES questions, PRIMARY KEY(question_id,id)
);
CREATE TABLE question_answers (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, question_id text NOT NULL, option_id text NOT NULL,
  memory_id uuid NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,question_id),
  FOREIGN KEY(question_id,option_id) REFERENCES question_options(question_id,id),
  FOREIGN KEY(memory_id,user_id) REFERENCES memories(id,user_id) ON DELETE CASCADE
);
CREATE TABLE confidence_scores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  category memory_category, value real NOT NULL CHECK(value BETWEEN 0 AND 100),
  sample_size integer NOT NULL CHECK(sample_size >= 0), metric_version text NOT NULL, computed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE twin_states (
  user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  state text NOT NULL CHECK(state IN ('IDLE','CURIOUS','LISTENING','THINKING','CONFIDENT','UNCERTAIN','HAPPY','CONCERNED','SURPRISED','LEARNING')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE subscriptions (
  user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  plan text NOT NULL DEFAULT 'free', external_customer_id text,
  status text NOT NULL DEFAULT 'inactive', expires_at timestamptz
);
CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  event text NOT NULL, at timestamptz NOT NULL DEFAULT now()
  -- Event names only: never store message bodies, model prompts, credentials or raw IPs here.
);
CREATE INDEX audit_owner_time ON audit_logs(user_id,at DESC);

-- Default-deny tenant isolation, including for the table owner. An application
-- role must not be superuser or BYPASSRLS. Auth uses a narrowly privileged role.
DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['profiles','privacy_settings','disabled_categories','memories','memory_tags','memory_sources','memory_versions','preferences','values','patterns','relationships','goals','conversations','messages','message_memories','predictions','prediction_options','prediction_memories','prediction_outcomes','insights','insight_memories','question_answers','confidence_scores','twin_states','subscriptions','audit_logs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY tenant_owner ON %I USING (user_id = NULLIF(current_setting(''app.user_id'',true),'''')::uuid) WITH CHECK (user_id = NULLIF(current_setting(''app.user_id'',true),'''')::uuid)', table_name);
  END LOOP;
END $$;
COMMIT;
