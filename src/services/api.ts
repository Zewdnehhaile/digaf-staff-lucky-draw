let memoryBearerToken: string | null = null;

export function setMemoryToken(token: string | null) {
  memoryBearerToken = token;
}

export async function apiFetch<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    "X-Requested-With": "XMLHttpRequest",
    ...(options.headers as Record<string, string> | undefined),
  };
  if (options.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  if (memoryBearerToken) {
    headers["Authorization"] = `Bearer ${memoryBearerToken}`;
  }

  const res = await fetch(path, {
    ...options,
    credentials: "include",
    headers,
  });

  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}
