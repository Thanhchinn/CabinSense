// Access code for the FastAPI backend. Kept in sessionStorage (per tab, cleared when the tab closes)
// rather than baked into the bundle via NEXT_PUBLIC_*, so it never ships to every visitor.
const STORAGE_KEY = 'cabinguard_api_token';

export function getAccessToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setAccessToken(token: string): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, token);
  } catch {
    // Storage blocked: token simply won't persist across reloads
  }
}

export function clearAccessToken(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
}
