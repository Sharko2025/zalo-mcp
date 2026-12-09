import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DockerApi } from "./docker-engine-client.js";
import { provisionerApp } from "./provisioner-server.js";

const SECRET = "ab".repeat(32);
const config = { image: "zalo-mcp:current", network: "zalo-mcp-net", publicUrl: "https://zalo-mcp.dev.pebsteel.com", memoryMb: 512 };

function fakeDocker() {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const containers = new Map<string, { Env: string[]; Labels: Record<string, string> }>();
  const docker: DockerApi = async (method, path, body) => {
    calls.push({ method, path, body });
    const name = /\/containers\/(?:create\?name=)?(zmcp-u\d+)/.exec(path)?.[1];
    if (method === "POST" && path.startsWith("/containers/create")) {
      const b = body as { Env: string[]; Labels: Record<string, string> };
      containers.set(name!, { Env: b.Env, Labels: b.Labels });
      return { status: 201, json: {} };
    }
    if (method === "GET" && path.endsWith("/json") && name) {
      const c = containers.get(name);
      return c ? { status: 200, json: { Config: c } } : { status: 404, json: { message: "no such container" } };
    }
    if (method === "DELETE" && path.startsWith("/containers/")) {
      containers.delete(name!);
      return { status: 204, json: null };
    }
    return { status: method === "POST" && path.includes("/volumes/create") ? 201 : 204, json: {} };
  };
  return { docker, calls, containers };
}

const req = (app: ReturnType<typeof provisionerApp>, method: string, path: string, body?: unknown, secret = SECRET) =>
  app.request(path, { method, headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

describe("provisioner: 6 lệnh cố định", () => {
  it("sai / thiếu khóa: 401; lệnh lạ: 404", async () => {
    const { docker, calls } = fakeDocker();
    const app = provisionerApp({ docker, config, secretHex: SECRET });
    assert.equal((await req(app, "POST", "/instances", { instanceId: "u1", email: "a@pebsteel.com" }, "cd".repeat(32))).status, 401);
    assert.equal((await app.request("/stats")).status, 401);
    assert.equal((await req(app, "POST", "/containers/create")).status, 404);
    assert.equal((await req(app, "POST", "/exec")).status, 404);
    assert.equal(calls.length, 0, "không gọi Docker lần nào");
  });

  it("tạo: tên + image + mạng + trần RAM cố định, không cổng, không quyền đặc biệt, chỉ volume riêng; trả khóa ký một lần", async () => {
    const { docker, calls, containers } = fakeDocker();
    const app = provisionerApp({ docker, config, secretHex: SECRET });
    const r = await req(app, "POST", "/instances", { instanceId: "u3", email: "An.Tran@pebsteel.com", image: "evil:latest", binds: ["/:/host"] });
    assert.equal(r.status, 200);
    const { secretHex } = (await r.json()) as { secretHex: string };
    assert.match(secretHex, /^[0-9a-f]{64}$/);
    const create = calls.find((c) => c.path.startsWith("/containers/create"))!;
    assert.equal(create.path, "/containers/create?name=zmcp-u3");
    const spec = create.body as { Image: string; HostConfig: Record<string, unknown> };
    assert.equal(spec.Image, "zalo-mcp:current", "image do provisioner quyết, không theo yêu cầu");
    assert.equal(spec.HostConfig.Memory, 512 * 1024 * 1024);
    assert.equal(spec.HostConfig.NetworkMode, "zalo-mcp-net");
    assert.equal(spec.HostConfig.Privileged, false);
    assert.deepEqual(spec.HostConfig.PortBindings, {});
    assert.deepEqual(spec.HostConfig.Mounts, [{ Type: "volume", Source: "zmcp-data-u3", Target: "/app/data" }]);
    assert.ok(!("Binds" in spec.HostConfig));
    assert.ok(containers.get("zmcp-u3")!.Env.includes("GATEWAY_OWNER_EMAIL=an.tran@pebsteel.com"));
    assert.ok(containers.get("zmcp-u3")!.Env.includes(`GATEWAY_SHARED_SECRET=${secretHex}`));
  });

  it("mã người dùng / email sai dạng bị từ chối trước khi gọi Docker (chống chèn tên container, đường dẫn)", async () => {
    const { docker, calls } = fakeDocker();
    const app = provisionerApp({ docker, config, secretHex: SECRET });
    for (const instanceId of ["../x", "u1;rm", "zmcp-u1", "u", "U1"]) {
      assert.equal((await req(app, "POST", "/instances", { instanceId, email: "a@pebsteel.com" })).status, 400, instanceId);
    }
    assert.equal((await req(app, "POST", "/instances", { instanceId: "u1", email: "a@pebsteel.com\nX=1" })).status, 400);
    assert.equal((await req(app, "POST", "/instances/..%2Fetc/stop")).status, 400);
    assert.equal(calls.length, 0);
  });

  it("khởi động lại = tạo lại từ image hiện tại, GIỮ khóa ký + email; xóa giữ dữ liệu trừ khi chọn xóa", async () => {
    const { docker, calls, containers } = fakeDocker();
    const app = provisionerApp({ docker, config, secretHex: SECRET });
    const { secretHex } = (await (await req(app, "POST", "/instances", { instanceId: "u1", email: "a@pebsteel.com" })).json()) as { secretHex: string };
    calls.length = 0;
    assert.equal((await req(app, "POST", "/instances/u1/restart")).status, 200);
    assert.ok(containers.get("zmcp-u1")!.Env.includes(`GATEWAY_SHARED_SECRET=${secretHex}`));
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.path.split("?")[0]}`),
      ["GET /containers/zmcp-u1/json", "POST /containers/zmcp-u1/stop", "DELETE /containers/zmcp-u1", "POST /containers/create", "POST /containers/zmcp-u1/start"],
      "dừng êm trước khi xóa (daemon kịp dọn khóa)",
    );

    calls.length = 0;
    await req(app, "POST", "/instances/u1/delete", { deleteData: false });
    assert.ok(!calls.some((c) => c.path.startsWith("/volumes/")), "mặc định giữ dữ liệu");
    await req(app, "POST", "/instances/u1/delete", { deleteData: true });
    assert.ok(calls.some((c) => c.method === "DELETE" && c.path.startsWith("/volumes/zmcp-data-u1")));
  });
});
