import { useEffect, useState } from 'react';
import type { HealthResponse, StackRow } from '../shared/ipc.js';

interface BootState {
  health: HealthResponse | null;
  stacks: StackRow[];
  error: string | null;
}

export function App() {
  const [state, setState] = useState<BootState>({
    health: null,
    stacks: [],
    error: null,
  });

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const [health, stacks] = await Promise.all([
          window.mail.getHealth(),
          window.mail.listStacks(),
        ]);
        if (!cancelled) {
          setState({ health, stacks, error: null });
        }
      } catch (err) {
        if (!cancelled) {
          setState({
            health: null,
            stacks: [],
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="flex h-screen flex-col select-none">
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-neutral-200 px-4 dark:border-neutral-800">
        <div className="flex items-center gap-4 text-[13px] font-medium">
          <span className="text-neutral-900 dark:text-neutral-100">Inbox</span>
          <span className="text-neutral-400 dark:text-neutral-500">Starred</span>
          <span className="text-neutral-400 dark:text-neutral-500">Search</span>
        </div>
        <div className="flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
          <span
            className={`inline-block h-2 w-2 rounded-full ${
              state.error
                ? 'bg-red-500'
                : state.health
                  ? 'bg-emerald-500'
                  : 'bg-neutral-300 dark:bg-neutral-700'
            }`}
          />
          <span>
            {state.error
              ? 'Database error'
              : state.health
                ? `SQLite ${state.health.sqliteVersion} · Schema v${state.health.schemaVersion}`
                : 'Starting…'}
          </span>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center p-8">
        <div className="w-full max-w-sm space-y-4 text-center">
          <h1 className="text-base font-medium tracking-tight text-neutral-900 dark:text-neutral-100">
            Stack Mail
          </h1>
          {state.error ? (
            <p className="text-xs text-red-600 dark:text-red-400">{state.error}</p>
          ) : (
            <p className="text-[13px] text-neutral-500 dark:text-neutral-400">
              Your inbox is empty. No accounts connected yet.
            </p>
          )}
          {state.stacks.length > 0 && (
            <div className="pt-2 text-left">
              <div className="mb-1.5 text-[11px] font-medium tracking-wide text-neutral-400 uppercase dark:text-neutral-500">
                Default stacks ({state.stacks.length})
              </div>
              <ul className="divide-y divide-neutral-100 rounded-lg border border-neutral-200 dark:divide-neutral-800/80 dark:border-neutral-800">
                {state.stacks.map((stack) => (
                  <li
                    key={stack.key}
                    className="flex items-center justify-between px-3 py-1.5 text-[13px]"
                  >
                    <span className="text-neutral-800 dark:text-neutral-200">{stack.title}</span>
                    <span className="text-xs text-neutral-400 dark:text-neutral-500">0</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
