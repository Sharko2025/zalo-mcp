import type { HostStats } from "../provisioner/provisioner-core.js";

/** Gateway gọi provisioner (mạng Docker nội bộ) - chỉ 6 lệnh. Lỗi thì ném Error kèm lời của provisioner */
export type ProvisionerClient = {
  create: (instanceId: string, email: string) => Promise<{ secretHex: string }>;
  start: (instanceId: string) => Promise<void>;
  stop: (instanceId: string) => Promise<void>;
  restart: (instanceId: string) => Promise<void>;
  remove: (instanceId: string, deleteData: boolean) => Promise<void>;
  stats: () => Promise<HostStats>;
};

export function provisionerClient(baseUrl: string, secretHex: string, fetchImpl: typeof fetch = fetch): ProvisionerClient {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${secretHex}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(90_000),
    });
    const json = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) throw new Error(json.error ?? `Provisioner trả ${res.status}`);
    return json;
  };
  return {
    create: (id, email) => call("POST", "/instances", { instanceId: id, email }),
    start: async (id) => void (await call("POST", `/instances/${id}/start`)),
    stop: async (id) => void (await call("POST", `/instances/${id}/stop`)),
    restart: async (id) => void (await call("POST", `/instances/${id}/restart`)),
    remove: async (id, deleteData) => void (await call("POST", `/instances/${id}/delete`, { deleteData })),
    stats: () => call("GET", "/stats"),
  };
}
