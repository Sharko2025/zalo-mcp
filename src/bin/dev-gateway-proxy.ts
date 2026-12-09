// CHỈ ĐỂ CHẠY THỬ TRÊN MÁY (giai đoạn 1, chưa có zalo-gateway thật): giả gateway trước một container ở chế độ gateway.
// Nghe 127.0.0.1:<DEV_PROXY_PORT>, chuyển mọi yêu cầu tới DEV_TARGET và ký email DEV_GATEWAY_EMAIL bằng DEV_GATEWAY_SECRET,
// như gateway thật làm sau khi đăng nhập Google. Không bao giờ nghe ngoài 127.0.0.1.
// Cách dùng: DEV_GATEWAY_SECRET=... pnpm dev:gateway-proxy
import http from "node:http";
import { GATEWAY_IDENTITY_HEADER, signGatewayIdentity } from "../dashboard/gateway-identity.js";

const secret = process.env.DEV_GATEWAY_SECRET ?? "";
if (!/^[0-9a-fA-F]{64,}$/.test(secret)) {
  console.error("Thiếu DEV_GATEWAY_SECRET (hex >= 64 ký tự) - dùng đúng giá trị đã đặt cho docker-compose.dev.yml");
  process.exit(1);
}
const email = process.env.DEV_GATEWAY_EMAIL ?? "dev@pebsteel.com";
const target = new URL(process.env.DEV_TARGET ?? "http://127.0.0.1:3211");
const port = Number(process.env.DEV_PROXY_PORT ?? 3300);

const server = http.createServer((req, res) => {
  const headers = { ...req.headers };
  delete headers[GATEWAY_IDENTITY_HEADER]; // trình duyệt không được tự gửi danh tính
  headers.host = target.host;
  headers[GATEWAY_IDENTITY_HEADER] = signGatewayIdentity(secret, email);
  headers["x-real-ip"] = req.socket.remoteAddress ?? "";
  const upstream = http.request({ hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers }, (up) => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.pipe(res); // kể cả SSE (/api/events): chảy thẳng, không đệm
  });
  upstream.on("error", (err) => {
    res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end(`Không tới được container ${target.href}: ${err.message}`);
  });
  req.pipe(upstream);
});
server.listen(port, "127.0.0.1", () => console.log(`Gateway giả: http://127.0.0.1:${port} -> ${target.href} (đăng nhập như ${email})`));
