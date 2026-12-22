import type {
  AllowedImageSender,
  AppSettings,
  LlmProviderKind,
  UpdateAppSettingsInput,
} from '../shared/ipc.js';
import type { MailDatabase } from './db/index.js';
import type { SecretStore } from './secrets.js';

export const GITHUB_UPDATE_TOKEN_SECRET = 'updates:github:token';

export function llmApiKeySecretName(provider: LlmProviderKind): string {
  return `llm:classifier:api-key:${provider}`;
}

export function getStoredSyncWindowDays(db: MailDatabase): number | null {
  const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'sync_window_days'`).get() as
    | { value: string }
    | undefined;
  if (!row) return null;
  const parsed = Number(row.value);
  if (!Number.isFinite(parsed) || parsed < 7 || parsed > 3650) return null;
  return Math.round(parsed);
}

const VALID_PROVIDERS: ReadonlySet<LlmProviderKind> = new Set([
  'ollama-decision',
  'ollama',
  'jev',
  'anthropic',
  'openai',
  'custom',
]);

export const DEFAULT_LLM_ENDPOINTS: Record<LlmProviderKind, string> = {
  'ollama-decision': 'http://127.0.0.1:11434/v1/systemone',
  ollama: 'http://127.0.0.1:11434/api/chat',
  jev: 'https://api.typesafe.ai/v1/systemone',
  anthropic: 'https://api.anthropic.com/v1/messages',
  openai: 'https://api.openai.com/v1/chat/completions',
  custom: 'https://api.openai.com/v1/chat/completions',
};

export const DEFAULT_LLM_MODELS: Record<LlmProviderKind, string> = {
  'ollama-decision': 'nimble',
  ollama: 'qwen3:4b',
  jev: 'jev-1',
  anthropic: 'claude-haiku-4-5',
  openai: 'gpt-4o-mini',
  custom: 'gpt-4o-mini',
};

function readRawSettings(db: MailDatabase): Map<string, string> {
  const rows = db.prepare('SELECT key, value FROM app_settings').all() as Array<{
    key: string;
    value: string;
  }>;
  return new Map(rows.map((r) => [r.key, r.value]));
}

function setRawSetting(db: MailDatabase, key: string, value: string): void {
  db.prepare(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}

export function getAppSettings(db: MailDatabase, secrets?: SecretStore): AppSettings {
  const raw = readRawSettings(db);
  const parsedWindow = Number(raw.get('sync_window_days'));
  const syncWindowDays =
    Number.isFinite(parsedWindow) && parsedWindow >= 7 && parsedWindow <= 3650
      ? Math.round(parsedWindow)
      : 90;

  const rawUndoDelay = raw.get('undo_send_delay_sec');
  const parsedUndoDelay =
    rawUndoDelay !== undefined && rawUndoDelay.trim() !== '' ? Number(rawUndoDelay) : Number.NaN;
  const undoSendDelaySec =
    Number.isFinite(parsedUndoDelay) && parsedUndoDelay >= 0 && parsedUndoDelay <= 30
      ? Math.round(parsedUndoDelay)
      : 5;

  const rawProvider = (raw.get('llm_provider') ?? 'ollama-decision') as LlmProviderKind;
  const llmProvider: LlmProviderKind = VALID_PROVIDERS.has(rawProvider)
    ? rawProvider
    : 'ollama-decision';

  const llmEndpoint = (raw.get('llm_endpoint') ?? '').trim() || DEFAULT_LLM_ENDPOINTS[llmProvider];
  const llmModel = (raw.get('llm_model') ?? '').trim() || DEFAULT_LLM_MODELS[llmProvider];
  const llmHasApiKey = Boolean(secrets?.get(llmApiKeySecretName(llmProvider))?.trim());
  const githubUpdateTokenSet = Boolean(secrets?.get(GITHUB_UPDATE_TOKEN_SECRET)?.trim());
  const rawUnknownPersonal = raw.get('llm_classify_unknown_personal');
  const llmClassifyUnknownPersonal =
    rawUnknownPersonal === undefined ? true : rawUnknownPersonal === 'true';

  return {
    syncWindowDays,
    undoSendDelaySec,
    paperCutRepo: (raw.get('papercut_repo') ?? '').trim(),
    githubUpdateTokenSet,
    llmEnabled: raw.get('llm_enabled') === 'true',
    llmProvider,
    llmEndpoint,
    llmModel,
    llmHasApiKey,
    llmClassifyUnknownPersonal,
  };
}

export function updateAppSettings(
  db: MailDatabase,
  secrets: SecretStore | undefined,
  input: UpdateAppSettingsInput,
): AppSettings {
  const tx = db.transaction(() => {
    if (input.syncWindowDays !== undefined && Number.isFinite(input.syncWindowDays)) {
      const clamped = Math.max(7, Math.min(3650, Math.round(input.syncWindowDays)));
      setRawSetting(db, 'sync_window_days', String(clamped));
    }
    if (input.undoSendDelaySec !== undefined && Number.isFinite(input.undoSendDelaySec)) {
      const clamped = Math.max(0, Math.min(30, Math.round(input.undoSendDelaySec)));
      setRawSetting(db, 'undo_send_delay_sec', String(clamped));
    }
    if (input.paperCutRepo !== undefined) {
      setRawSetting(db, 'papercut_repo', input.paperCutRepo.trim());
    }
    if (input.llmEnabled !== undefined) {
      setRawSetting(db, 'llm_enabled', input.llmEnabled ? 'true' : 'false');
    }
    if (input.llmProvider !== undefined && VALID_PROVIDERS.has(input.llmProvider)) {
      setRawSetting(db, 'llm_provider', input.llmProvider);
    }
    if (input.llmEndpoint !== undefined) {
      setRawSetting(db, 'llm_endpoint', input.llmEndpoint.trim());
    }
    if (input.llmModel !== undefined) {
      setRawSetting(db, 'llm_model', input.llmModel.trim());
    }
    if (input.llmClassifyUnknownPersonal !== undefined) {
      setRawSetting(
        db,
        'llm_classify_unknown_personal',
        input.llmClassifyUnknownPersonal ? 'true' : 'false',
      );
    }
  });
  tx();

  const currentSettings = getAppSettings(db, secrets);
  const secretKey = llmApiKeySecretName(currentSettings.llmProvider);

  if (secrets && input.llmApiKey !== undefined) {
    if (input.llmApiKey === null || input.llmApiKey.trim() === '') {
      secrets.delete(secretKey);
    } else {
      secrets.set(secretKey, input.llmApiKey.trim());
    }
  }

  if (secrets && input.githubUpdateToken !== undefined) {
    if (input.githubUpdateToken === null || input.githubUpdateToken.trim() === '') {
      secrets.delete(GITHUB_UPDATE_TOKEN_SECRET);
    } else {
      secrets.set(GITHUB_UPDATE_TOKEN_SECRET, input.githubUpdateToken.trim());
    }
  }

  return getAppSettings(db, secrets);
}

export function listAllowedImageSenders(db: MailDatabase): AllowedImageSender[] {
  const rows = db
    .prepare(
      'SELECT address, created_at AS createdAt FROM sender_image_allowlist ORDER BY created_at DESC, address ASC',
    )
    .all() as Array<{ address: string; createdAt: number }>;
  return rows;
}

export function allowImageSender(db: MailDatabase, address: string): AllowedImageSender[] {
  const normalized = address.trim().toLowerCase();
  if (normalized) {
    db.prepare(
      `INSERT INTO sender_image_allowlist (address, created_at) VALUES (?, ?)
       ON CONFLICT(address) DO UPDATE SET created_at = excluded.created_at`,
    ).run(normalized, Date.now());
  }
  return listAllowedImageSenders(db);
}

export function revokeImageSender(db: MailDatabase, address: string): AllowedImageSender[] {
  const normalized = address.trim().toLowerCase();
  if (normalized) {
    db.prepare('DELETE FROM sender_image_allowlist WHERE address = ?').run(normalized);
  }
  return listAllowedImageSenders(db);
}

export interface CachedLlmDecision {
  address: string;
  bucket: string;
  confidence: number;
  updatedAt: number;
}

export function getCachedLlmDecision(db: MailDatabase, address: string): CachedLlmDecision | null {
  const normalized = address.trim().toLowerCase();
  if (!normalized) return null;
  const row = db
    .prepare(
      'SELECT address, bucket, confidence, updated_at AS updatedAt FROM llm_sender_cache WHERE address = ?',
    )
    .get(normalized) as CachedLlmDecision | undefined;
  return row ?? null;
}

export function setCachedLlmDecision(
  db: MailDatabase,
  address: string,
  bucket: string,
  confidence: number,
): void {
  const normalized = address.trim().toLowerCase();
  if (!normalized) return;
  db.prepare(
    `INSERT INTO llm_sender_cache (address, bucket, confidence, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(address) DO UPDATE SET
       bucket = excluded.bucket,
       confidence = excluded.confidence,
       updated_at = excluded.updated_at`,
  ).run(normalized, bucket, confidence, Date.now());
}
