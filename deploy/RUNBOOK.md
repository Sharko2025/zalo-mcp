# Deploy Zalo MCP lên n8n-staging

| | |
|---|---|
| Máy | `n8n-staging` 101.99.25.162, Ubuntu 22.04, Docker 28 + Compose v2, nginx 1.18, certbot 1.21. Dùng chung với khoảng 27 container khác |
| Tên miền | `zalo-mcp.dev.pebsteel.com` (Route 53, bản ghi A trỏ thẳng về máy, không qua proxy) |
| SSH | `ssh -F ~/ClaudeOps/ssh/config n8n` (user `ubuntu`, key `claude_vtf_ed25519`) |
| Code | `~/zalo-mcp`: bản `git archive` của `origin/main`, đẩy từ máy anh Lợi. Commit đang chạy ghi trong `~/zalo-mcp/REVISION` |
| Image | `zalo-mcp:current` (build ngay trên máy). Một image cho cả gateway, provisioner và container từng người |
| Dịch vụ | `zalo-gateway` (127.0.0.1:3160), `zmcp-provisioner` (không mở cổng), `zmcp-u<số>` (mỗi người một container, do provisioner tạo). Mạng `zalo-mcp-net` 172.31.250.0/24 |
| Cấu hình bí mật | `~/zalo-mcp/.env.gateway` (quyền 600). Không commit, không in giá trị ra màn hình |
| Dữ liệu | Volume `zalo-mcp-gateway-data` (gateway.db, khóa mã hóa) và `zmcp-data-u<số>` (kho của từng người). Sao lưu: backlog (S3) |

Quy tắc: mỗi lần chạy, anh Lợi duyệt plan trước; Claude thực hiện. Lệnh đụng nginx luôn chạy `nginx -t` trước `reload`
(reload không ngắt kết nối của site khác).

## 1. Đưa code lên

```bash
git fetch origin
git archive --format=tar origin/main | ssh -F ~/ClaudeOps/ssh/config n8n 'mkdir -p ~/zalo-mcp && tar -x -C ~/zalo-mcp'
git rev-parse origin/main | ssh -F ~/ClaudeOps/ssh/config n8n 'cat > ~/zalo-mcp/REVISION'
```
`tar -x` ghi đè nhưng không xóa file đã bị xóa khỏi repo: nếu một PR xóa file, xóa tay trên máy.
Hoàn tác: `rm -rf ~/zalo-mcp` (chỉ khi chưa chạy dịch vụ).

## 2. Build image

```bash
cd ~/zalo-mcp && docker build -t zalo-mcp:current .
```

## 3. `.env.gateway` (chỉ làm lần đầu)

Khóa `SESSION_SECRET`, `PROVISIONER_SECRET` sinh ngay trên máy (`openssl rand -hex 32`). Google client chuyển từ
`~/ClaudeOps/zalo-mcp/google-oauth.env` trên máy anh Lợi qua SSH, không hiện ra màn hình. Mẫu: `.env.gateway.example`.
Kiểm tra: `grep -c '^DEV_LOGIN=false$' .env.gateway` phải ra 1.

## 4. Chạy gateway + provisioner

```bash
cd ~/zalo-mcp && DOCKER_GID=$(getent group docker | cut -d: -f3) docker compose --env-file .env.gateway -f docker-compose.server.yml up -d
curl -s http://127.0.0.1:3160/healthz
```
Hoàn tác: `docker compose -f docker-compose.server.yml down` (giữ volume dữ liệu).

## 5. nginx + Let's Encrypt (cần sudo)

Sudo tạm cho đúng các lệnh dưới đây nằm ở `/etc/sudoers.d/claude-zalo-mcp`; xóa sau khi xong.

```bash
# 5a. Bản HTTP để lấy chứng chỉ
sudo install -m 644 ~/zalo-mcp/deploy/nginx-zalo-mcp-http.conf /etc/nginx/sites-available/zalo-mcp.dev.pebsteel.com.conf
sudo ln -sfn /etc/nginx/sites-available/zalo-mcp.dev.pebsteel.com.conf /etc/nginx/sites-enabled/zalo-mcp.dev.pebsteel.com.conf
sudo nginx -t && sudo systemctl reload nginx
# 5b. Chứng chỉ (tài khoản Let's Encrypt đã có sẵn trên máy; certbot.timer tự gia hạn)
sudo certbot certonly --webroot -w /var/www/certbot -d zalo-mcp.dev.pebsteel.com --non-interactive
# 5c. Bản HTTPS đầy đủ
sudo install -m 644 ~/zalo-mcp/deploy/nginx-zalo-mcp.conf /etc/nginx/sites-available/zalo-mcp.dev.pebsteel.com.conf
sudo nginx -t && sudo systemctl reload nginx
```
Hoàn tác: xóa link trong `sites-enabled`, `nginx -t`, `reload`.

## 6. Kiểm tra

- `https://zalo-mcp.dev.pebsteel.com/healthz` trả 200, chứng chỉ hợp lệ, có header HSTS.
- Từ IP không phải văn phòng: trang web trả 403; `/mcp` trả 401 (không giới hạn IP, cần token).
- Từ văn phòng: trang đăng nhập Google.
- OAuth (ChatGPT web): `/.well-known/oauth-protected-resource/mcp-oauth` trả 200 có `authorization_servers`;
  `/.well-known/oauth-protected-resource/mcp` KHÔNG có `authorization_servers`; `/.well-known/oauth-authorization-server`
  ở gốc trả 404 (để Claude Desktop vẫn nhận `/mcp` là API key).

## Kết nối OAuth (ChatGPT web)

- Hai địa chỉ: `/mcp` (token tự tạo) và `/mcp-oauth` (token cấp qua OAuth). Mỗi loại token chỉ dùng ở địa chỉ của nó.
- Công khai (không giới hạn IP): `/mcp-oauth`, `/oauth/token`, `/oauth/register`, các `/.well-known`. Trang cấp quyền
  `/oauth/authorize` và trang đồng ý: chỉ IP văn phòng + đăng nhập Google.
- Ứng dụng được phép: `OAUTH_ALLOWED_HOSTS` trong `.env.gateway` (mặc định chatgpt.com, openai.com, claude.ai, claude.com).
- Bật / tắt: Quản trị › Hệ thống & Email › Kết nối OAuth. Tắt là mọi token OAuth thôi dùng được ngay; `/mcp` không ảnh hưởng.
- Nhật ký: Quản trị › Nhật ký › OAuth (liên kết, từ chối, thu hồi, chặn ứng dụng lạ).
- nginx: `location ~ ^/mcp(-oauth)?$` không đệm, chờ 15 phút như `/mcp` (deploy/nginx-zalo-mcp.conf).

## Cập nhật phiên bản

Bước 1 và 2, rồi `docker compose ... up -d` (tạo lại gateway + provisioner). Container của từng người lên bản mới khi
admin bấm **Khởi động lại** trên trang Quản trị (tạo lại từ image hiện tại, giữ dữ liệu và khóa ký).

## Sự cố

- **Khóa nhầm hết IP văn phòng:** trang Quản trị không cho xóa IP cuối cùng hay dải chứa IP admin đang dùng, nên chỉ xảy ra
  khi IP văn phòng đổi. Khi đó: dừng gateway, xóa bảng `office_ips` trong `gateway.db` (volume `zalo-mcp-gateway-data`),
  sửa `OFFICE_IPS` trong `.env.gateway`, chạy lại gateway: danh sách được nạp lại từ `OFFICE_IPS`.
- **Quản trị bằng dòng lệnh:** `docker exec zalo-gateway pnpm gateway:admin list | add-user <email> [--admin] | remove-user <email> [--delete-data]`.
- **Log:** `docker logs zalo-gateway`, `docker logs zmcp-provisioner`, `docker logs zmcp-u<số>`.
