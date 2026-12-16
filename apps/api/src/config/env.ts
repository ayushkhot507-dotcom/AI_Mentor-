import path from "node:path";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve(__dirname, "../../../../.env") });

const repoRoot = path.resolve(__dirname, "../../../..");

const parsedBcryptRounds = Number(process.env.BCRYPT_ROUNDS ?? 10);

export const env = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port: Number(process.env.PORT ?? 4000),
  databaseUrl:
    process.env.DATABASE_URL ??
    "postgres://ai_mentor:ai_mentor@localhost:5432/ai_mentor",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  jwtSecret: process.env.JWT_SECRET ?? "dev-only-secret-change-me",
  /** Comma-separated browser origins allowed by CORS. Empty means any origin outside production. */
  corsOrigins: (process.env.CORS_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? "30d",
  bcryptRounds:
    Number.isInteger(parsedBcryptRounds) && parsedBcryptRounds >= 4
      ? parsedBcryptRounds
      : 10,
  firebaseProjectId: process.env.FIREBASE_PROJECT_ID ?? "",
  firebaseClientEmail: process.env.FIREBASE_CLIENT_EMAIL ?? "",
  firebasePrivateKey: (process.env.FIREBASE_PRIVATE_KEY ?? "").replace(/\\n/g, "\n"),
  aiServiceUrl: process.env.AI_SERVICE_URL ?? "http://localhost:8000",
  /** Same variable and default as the AI service; part of every outline and lesson cache key (DT-04, DT-05). */
  promptVersion: process.env.PROMPT_VERSION ?? "v1",
  openAiApiKey: process.env.OPENAI_API_KEY ?? "",
  openAiTtsModel: process.env.OPENAI_TTS_MODEL ?? "gpt-4o-mini-tts",
  openAiTtsVoice: process.env.OPENAI_TTS_VOICE ?? "onyx",
  featureFlagsPath:
    process.env.FEATURE_FLAGS_PATH ??
    path.join(repoRoot, "config", "feature-flags.json"),
  repoRoot,
};
