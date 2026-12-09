import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addAdmin,
  addOfficeIp,
  createRequest,
  getUserByInstance,
  insertUser,
  isAdmin,
  latestRequest,
  listAdmins,
  listLog,
  listOfficeIps,
  log,
  nextInstanceId,
  openGatewayDb,
  pendingRequests,
  rejectRequest,
  removeAdmin,
  removeOfficeIp,
  seedOfficeIps,
} from "./gateway-store.js";

const BOOT = ["loi@pebsteel.com.vn"];
const DOMAINS = ["pebsteel.com", "pebsteel.com.vn"];

describe("dữ liệu gateway", () => {
  it("mã người dùng tăng dần, không dùng lại; tạo người dùng thì yêu cầu đang chờ chuyển sang đã duyệt", () => {
    const db = openGatewayDb(":memory:");
    assert.equal(nextInstanceId(db), "u1");
    assert.equal(nextInstanceId(db), "u2");
    assert.deepEqual(createRequest(db, "An.Tran@pebsteel.com", " Claude tổng hợp đơn "), { ok: true });
    assert.equal(createRequest(db, "an.tran@pebsteel.com", "lần 2").ok, false, "không gửi lặp khi đang chờ");
    insertUser(db, { email: "an.tran@pebsteel.com", instanceId: "u2", secretBox: "box" });
    assert.equal(latestRequest(db, "an.tran@pebsteel.com")?.status, "approved");
    assert.equal(getUserByInstance(db, "u2")?.email, "an.tran@pebsteel.com");
    assert.equal(createRequest(db, "an.tran@pebsteel.com", "x").ok, false, "đã có tài khoản");
  });

  it("từ chối yêu cầu: có lý do; gửi lại được sau khi bị từ chối", () => {
    const db = openGatewayDb(":memory:");
    createRequest(db, "b@pebsteel.com", "");
    const id = pendingRequests(db)[0]!.id;
    assert.ok(rejectRequest(db, id, "Dùng nick phụ trước"));
    assert.equal(rejectRequest(db, id, "lần 2"), null);
    assert.deepEqual([latestRequest(db, "b@pebsteel.com")?.status, latestRequest(db, "b@pebsteel.com")?.reason], ["rejected", "Dùng nick phụ trước"]);
    assert.equal(createRequest(db, "b@pebsteel.com", "xin lại").ok, true);
  });

  it("admin: admin ban đầu luôn là admin, không bỏ được; không tự bỏ quyền mình; chỉ email công ty", () => {
    const db = openGatewayDb(":memory:");
    assert.equal(isAdmin(db, "LOI@pebsteel.com.vn", BOOT), true);
    assert.equal(addAdmin(db, "x@gmail.com", DOMAINS).ok, false);
    assert.equal(addAdmin(db, "Minh.Le@pebsteel.com", DOMAINS).ok, true);
    assert.equal(isAdmin(db, "minh.le@pebsteel.com", BOOT), true);
    assert.deepEqual(listAdmins(db, BOOT).map((a) => [a.email, a.bootstrap]), [["loi@pebsteel.com.vn", true], ["minh.le@pebsteel.com", false]]);
    assert.equal(removeAdmin(db, "loi@pebsteel.com.vn", "minh.le@pebsteel.com", BOOT).ok, false);
    assert.equal(removeAdmin(db, "minh.le@pebsteel.com", "minh.le@pebsteel.com", BOOT).ok, false);
    assert.equal(removeAdmin(db, "minh.le@pebsteel.com", "loi@pebsteel.com.vn", BOOT).ok, true);
    assert.equal(isAdmin(db, "minh.le@pebsteel.com", BOOT), false);
  });

  it("IP văn phòng: lần đầu lấy từ OFFICE_IPS; không xóa IP cuối cùng; không xóa dải chứa IP mình (trừ khi dải khác vẫn chứa)", () => {
    const db = openGatewayDb(":memory:");
    seedOfficeIps(db, ["115.78.237.0/24"]);
    seedOfficeIps(db, ["9.9.9.9"]);
    assert.deepEqual(listOfficeIps(db).map((x) => x.text), ["115.78.237.0/24"], "đã có thì không seed lại");
    assert.equal(removeOfficeIp(db, "115.78.237.0/24", "8.8.8.8").ok, false, "IP cuối cùng");
    assert.equal(addOfficeIp(db, "sai", "x").ok, false);
    assert.equal(addOfficeIp(db, "203.0.113.10", "Nhà máy").ok, true);
    assert.equal(removeOfficeIp(db, "115.78.237.0/24", "115.78.237.244").ok, false, "đang dùng IP trong dải này");
    addOfficeIp(db, "115.78.237.244", "máy admin");
    assert.equal(removeOfficeIp(db, "115.78.237.0/24", "115.78.237.244").ok, true, "IP mình vẫn còn trong danh sách");
  });

  it("nhật ký: mới nhất trước, lọc theo loại", () => {
    const db = openGatewayDb(":memory:");
    log(db, "signin", "a@pebsteel.com", "đăng nhập");
    log(db, "admin", "loi@pebsteel.com.vn", "thêm người dùng");
    assert.deepEqual(listLog(db, null, 5).map((x) => x.kind), ["admin", "signin"]);
    assert.deepEqual(listLog(db, "signin", 5).map((x) => x.text), ["đăng nhập"]);
  });
});
