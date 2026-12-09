import http from "node:http";

/** Gọi Docker Engine API qua unix socket (không thêm thư viện). Chỉ provisioner dùng; test thay bằng bản giả */
export type DockerApi = (method: string, path: string, body?: unknown) => Promise<{ status: number; json: unknown }>;

export function dockerSocketApi(socketPath = "/var/run/docker.sock"): DockerApi {
  return (method, path, body) =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = http.request(
        { socketPath, path: `/v1.43${path}`, method, headers: payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {} },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let json: unknown = null;
            try {
              json = text ? JSON.parse(text) : null;
            } catch {
              json = { message: text };
            }
            resolve({ status: res.statusCode ?? 0, json });
          });
        },
      );
      req.on("error", reject);
      req.setTimeout(60_000, () => req.destroy(new Error("Docker không trả lời sau 60 giây")));
      if (payload) req.write(payload);
      req.end();
    });
}
