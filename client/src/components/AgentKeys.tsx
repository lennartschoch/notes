import { useCallback, useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { api, type ApiKeyInfo } from "../api";
import { day, usedAgo } from "../format";
import Dialog from "./Dialog";

interface AgentKeysProps {
  onClose: () => void;
}

export default function AgentKeys({ onClose }: AgentKeysProps) {
  const [keys, setKeys] = useState<ApiKeyInfo[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const canCopy =
    typeof navigator !== "undefined" && Boolean(navigator.clipboard);

  const refresh = useCallback(() => {
    api.listKeys().then(
      (list) => {
        setKeys(list);
        setError(null);
      },
      () => {
        setKeys([]);
        setError("Could not read your keys.");
      },
    );
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function createKey() {
    if (busy) return;
    setBusy(true);
    try {
      const created = await api.createKey(name.trim() || "unnamed key");
      setSecret(created.secret);
      setCopied(false);
      setName("");
      setError(null);
      setKeys(await api.listKeys());
    } catch {
      setError("Could not create a key.");
    } finally {
      setBusy(false);
    }
  }

  async function revokeKey(key: ApiKeyInfo) {
    const sure = window.confirm(
      `Revoke “${key.name}”? An agent using it loses access immediately.`,
    );
    if (!sure) return;
    try {
      await api.revokeKey(key.id);
      setError(null);
      setKeys(await api.listKeys());
    } catch {
      setError("Could not revoke that key.");
    }
  }

  async function copySecret() {
    if (!secret || !canCopy) return;
    await navigator.clipboard.writeText(secret).then(
      () => setCopied(true),
      () => setError("Could not copy — select the key and copy it by hand."),
    );
  }

  return (
    <Dialog
      label="Agent keys"
      title="Agent keys"
      subtitle="Let an AI agent read and write your notes & tasks as you."
      onClose={onClose}
      footer={
        <>
          <input
            type="text"
            value={name}
            maxLength={48}
            placeholder="Name this key, e.g. laptop agent"
            aria-label="Key name"
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void createKey();
            }}
            className="h-11 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 text-[0.875rem] outline-none focus:border-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:focus:border-slate-500"
          />
          <button
            type="button"
            className="h-11 flex-none rounded-lg bg-slate-900 px-4 text-[0.875rem] font-medium text-white hover:bg-slate-700 active:bg-slate-700 disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
            onClick={() => void createKey()}
            disabled={busy}
          >
            Create key
          </button>
        </>
      }
    >
      {secret !== null && (
        <div
          className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-800/70 dark:bg-emerald-950/50"
          data-api-key-created
        >
          <p className="m-0 text-[0.8125rem] font-medium text-emerald-900 dark:text-emerald-200">
            Copy it now — this is the only time it is shown.
          </p>
          <div className="mt-2 flex items-center gap-2">
            <code
              data-api-secret
              className="min-w-0 flex-1 select-all overflow-x-auto whitespace-nowrap rounded bg-white px-2 py-1.5 font-mono text-[0.75rem] dark:bg-slate-900"
            >
              {secret}
            </code>
            {canCopy && (
              <button
                type="button"
                className="flex h-9 flex-none items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 text-[0.8125rem] font-medium text-emerald-900 hover:bg-emerald-100 active:bg-emerald-100 dark:border-emerald-700 dark:bg-slate-900 dark:text-emerald-200 dark:hover:bg-emerald-950"
                onClick={() => void copySecret()}
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
                {copied ? "Copied" : "Copy"}
              </button>
            )}
          </div>
        </div>
      )}

      <p className="m-0 mb-3 text-[0.8125rem] text-slate-500 dark:text-slate-400">
        A key acts as your whole account, including deleting notes or tasks and
        making them public. Give one to a machine you trust, and revoke it the
        moment you stop trusting it.
      </p>

      {keys === null ? (
        <p className="m-0 py-2 text-[0.8125rem] text-slate-500 dark:text-slate-400">
          Loading…
        </p>
      ) : keys.length === 0 ? (
        <p className="m-0 py-2 text-[0.8125rem] text-slate-500 dark:text-slate-400">
          No keys yet.
        </p>
      ) : (
        <ul className="m-0 list-none p-0">
          {keys.map((key) => (
            <li
              key={key.id}
              className="flex items-center gap-3 border-b border-slate-100 py-2.5 last:border-b-0 dark:border-slate-800"
              data-api-key={key.id}
            >
              <div className="min-w-0 flex-1">
                <p className="m-0 truncate text-[0.875rem] font-medium">
                  {key.name}
                </p>
                <p className="m-0 truncate text-[0.75rem] text-slate-500 dark:text-slate-400">
                  ends {key.hint} · created {day(key.createdAt)} · used{" "}
                  {usedAgo(key.lastUsedAt)}
                </p>
              </div>
              <button
                type="button"
                className="h-9 flex-none rounded-lg border border-slate-200 px-3 text-[0.8125rem] font-medium text-slate-700 hover:bg-red-50 hover:text-red-600 active:bg-red-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                onClick={() => void revokeKey(key)}
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}

      {error !== null && (
        <p
          className="m-0 pt-2 text-[0.8125rem] text-red-600 dark:text-red-400"
          aria-live="polite"
        >
          {error}
        </p>
      )}
    </Dialog>
  );
}
