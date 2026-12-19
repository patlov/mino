/// <reference types="vite/client" />
import type { MailApi } from '../shared/ipc.js';

declare global {
  interface Window {
    mail: MailApi;
  }
}
