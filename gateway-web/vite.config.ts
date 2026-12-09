import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Trang của zalo-gateway (đăng nhập, chưa có tài khoản, tạm dừng, Quản trị). Gateway phục vụ ở /gw/ (và /admin).
// Dùng chung logo / favicon với app chính (web/public).
export default defineConfig({
  base: "/gw/",
  plugins: [react(), tailwindcss()],
  publicDir: "../web/public",
  build: { outDir: "dist", emptyOutDir: true },
});
