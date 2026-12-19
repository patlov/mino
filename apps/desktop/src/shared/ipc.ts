export const IPC_CHANNELS = {
  getHealth: 'mail:get-health',
  listStacks: 'mail:list-stacks',
} as const;

export interface StackRow {
  key: string;
  title: string;
  sortOrder: number;
  icon: string;
}

export interface HealthResponse {
  ok: true;
  schemaVersion: number;
  stackCount: number;
  sqliteVersion: string;
}

export interface MailApi {
  getHealth(): Promise<HealthResponse>;
  listStacks(): Promise<StackRow[]>;
}
