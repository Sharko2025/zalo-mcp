// Quản trị gateway bằng dòng lệnh - dự phòng khi trang Quản trị lỗi. Chạy TRONG container gateway:
//   docker exec zalo-gateway pnpm gateway:admin list
//   docker exec zalo-gateway pnpm gateway:admin add-user <email> [--admin]
//   docker exec zalo-gateway pnpm gateway:admin remove-user <email> [--delete-data]
import { openGatewayRuntime } from "../gateway/gateway-runtime.js";
import { addAdmin, deleteUser, getUser, insertUser, isAdmin, listUsers, log, nextInstanceId } from "../gateway/gateway-store.js";
import { encryptSecret } from "../gateway/signed-value.js";

const rt = openGatewayRuntime();
const [cmd, rawEmail, ...flags] = process.argv.slice(2);
const email = (rawEmail ?? "").trim().toLowerCase();

if (cmd === "list") {
  for (const u of listUsers(rt.db)) console.log(`${u.instanceId}\t${u.status}\t${isAdmin(rt.db, u.email, rt.env.BOOTSTRAP_ADMINS) ? "admin" : ""}\t${u.email}`);
} else if (cmd === "add-user" && email) {
  if (!rt.env.ALLOWED_EMAIL_DOMAINS.includes(email.split("@")[1] ?? "")) throw new Error("Chỉ email công ty");
  if (getUser(rt.db, email)) throw new Error("Email này đã có tài khoản");
  const id = nextInstanceId(rt.db);
  const { secretHex } = await rt.provisioner.create(id, email);
  insertUser(rt.db, { email, instanceId: id, secretBox: encryptSecret(rt.keyHex, secretHex) });
  if (flags.includes("--admin")) addAdmin(rt.db, email, rt.env.ALLOWED_EMAIL_DOMAINS);
  log(rt.db, "admin", "cli", `Tạo tài khoản ${email} (${id}) bằng dòng lệnh`);
  console.log(`Đã tạo ${email} -> zmcp-${id}`);
} else if (cmd === "remove-user" && email) {
  const u = getUser(rt.db, email);
  if (!u) throw new Error("Không có người dùng này");
  const deleteData = flags.includes("--delete-data");
  await rt.provisioner.remove(u.instanceId, deleteData);
  deleteUser(rt.db, email);
  log(rt.db, "admin", "cli", `Xóa người dùng ${email}${deleteData ? " và XÓA DỮ LIỆU" : " (giữ dữ liệu)"} bằng dòng lệnh`);
  console.log(`Đã xóa ${email}${deleteData ? " và dữ liệu" : " (giữ dữ liệu ở volume zmcp-data-" + u.instanceId + ")"}`);
} else {
  console.log("Dùng: list | add-user <email> [--admin] | remove-user <email> [--delete-data]");
  process.exit(1);
}
