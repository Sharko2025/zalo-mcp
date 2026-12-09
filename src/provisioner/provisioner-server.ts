import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import type { DockerApi } from "./docker-engine-client.js";
import {
  createInstance,
  deleteInstance,
  ProvisionError,
  readStats,
  recreateInstance,
  startInstance,
  stopInstance,
  type ProvisionerConfig,
} from "./provisioner-core.js";

/**
 * API nội bộ của provisioner: chỉ gateway gọi (mạng Docker nội bộ, không qua nginx), phải kèm `Authorization: Bearer
 * <PROVISIONER_SECRET>`. Đúng 6 route ứng với 6 việc; mọi đường khác 404.
 */
export function provisionerApp(o: { docker: DockerApi; config: ProvisionerConfig; secretHex: string }): Hono {
  const app = new Hono();
  const want = Buffer.from(`Bearer ${o.secretHex}`);
  app.use("*", async (c, next) => {
    const got = Buffer.from(c.req.header("authorization") ?? "");
    if (got.length !== want.length || !timingSafeEqual(got, want)) return c.json({ error: "Sai khóa provisioner" }, 401);
    await next();
  });
  const run = async (c: { json: (b: unknown, s?: number) => Response }, f: () => Promise<unknown>) => {
    try {
      return c.json((await f()) ?? { ok: true });
    } catch (err) {
      if (err instanceof ProvisionError) return c.json({ error: err.message }, err.status as 400);
      return c.json({ error: err instanceof Error ? err.message : "Lỗi provisioner" }, 502);
    }
  };
  const body = async (c: { req: { json: () => Promise<unknown> } }) => ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;

  app.post("/instances", async (c) => {
    const b = await body(c);
    return run(c, () => createInstance(o.docker, o.config, String(b.instanceId ?? ""), String(b.email ?? "")));
  });
  app.post("/instances/:id/start", (c) => run(c, () => startInstance(o.docker, c.req.param("id"))));
  app.post("/instances/:id/stop", (c) => run(c, () => stopInstance(o.docker, c.req.param("id"))));
  app.post("/instances/:id/restart", (c) => run(c, () => recreateInstance(o.docker, o.config, c.req.param("id"))));
  app.post("/instances/:id/delete", async (c) => {
    const b = await body(c);
    return run(c, () => deleteInstance(o.docker, c.req.param("id"), b.deleteData === true));
  });
  app.get("/stats", (c) => run(c, () => readStats(o.docker)));
  app.all("*", (c) => c.json({ error: "Không có lệnh này" }, 404));
  return app;
}
