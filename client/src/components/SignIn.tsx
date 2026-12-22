import { useState } from "react";
import { api } from "../api";

interface SignInProps {
  onSignedIn: (email: string) => void;
}

export default function SignIn({ onSignedIn }: SignInProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const me = await api.signIn(email, password);
      onSignedIn(me.email);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not sign in.");
      setPassword("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-50 px-4 py-10 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <form
        onSubmit={(event) => void submit(event)}
        data-sign-in
        className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900"
      >
        <h1 className="m-0 text-xl font-semibold">Notes</h1>
        <p className="mt-1 mb-5 text-[0.875rem] text-slate-500 dark:text-slate-400">
          Sign in to your notes and tasks.
        </p>

        <label className="block text-[0.8125rem] font-medium text-slate-700 dark:text-slate-300">
          Email address
          <input
            type="email"
            name="email"
            autoComplete="username"
            autoFocus
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="mt-1 mb-3 block h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-[0.9375rem] outline-none focus:border-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:focus:border-slate-500"
          />
        </label>

        <label className="block text-[0.8125rem] font-medium text-slate-700 dark:text-slate-300">
          Password
          <input
            type="password"
            name="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="mt-1 block h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-[0.9375rem] outline-none focus:border-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:focus:border-slate-500"
          />
        </label>

        {error !== null && (
          <p
            className="mt-4 mb-0 rounded-lg bg-red-50 px-3 py-2 text-[0.8125rem] text-red-700 dark:bg-red-950/50 dark:text-red-300"
            role="alert"
            data-signin-error
          >
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy || email.trim().length === 0 || password.length === 0}
          className="mt-5 h-11 w-full rounded-lg bg-slate-900 px-4 text-[0.9375rem] font-medium text-white hover:bg-slate-700 active:bg-slate-700 disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
        >
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
