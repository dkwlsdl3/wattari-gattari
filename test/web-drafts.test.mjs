import assert from "node:assert/strict";
import test from "node:test";
import { DraftStore } from "../src/web/drafts.mjs";

test("drafts survive page reload and remain isolated by work step and native recipient", () => {
  const storage = new Map(), api = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  const first = new DraftStore(api);
  first.set("flow:edit:claude:A", "A에게 보낼 내용"); first.set("flow:edit:codex:B", "B에게 보낼 내용");
  const reloaded = new DraftStore(api);
  assert.equal(reloaded.get("flow:edit:claude:A"), "A에게 보낼 내용"); assert.equal(reloaded.get("flow:edit:codex:B"), "B에게 보낼 내용");
  assert.equal(reloaded.get("flow:verify:claude:A"), undefined);
  reloaded.delete("flow:edit:claude:A"); assert.equal(new DraftStore(api).get("flow:edit:claude:A"), undefined);
});

test("attachments survive an empty text draft, reload and editing another recipient", () => {
  const storage = new Map([["waga.drafts.v1", JSON.stringify([["codex:A", "이전 초안"]])]]);
  const api = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  const first = new DraftStore(api);
  const screenshot = { name: "화면.png", path: "/tmp/waga-proof/화면.png" };
  assert.equal(first.get("codex:A"), "이전 초안");
  first.setFiles("codex:A", [screenshot]);
  first.set("codex:A", "");
  first.set("claude:B", "다른 세션 초안");

  const reloaded = new DraftStore(api);
  assert.equal(reloaded.get("codex:A"), undefined);
  assert.deepEqual(reloaded.getFiles("codex:A"), [screenshot]);
  assert.deepEqual(reloaded.getFiles("claude:B"), []);
  reloaded.set("codex:A", "새 설명");
  reloaded.setFiles("codex:A", []);
  const edited = new DraftStore(api);
  assert.equal(edited.get("codex:A"), "새 설명");
  assert.deepEqual(edited.getFiles("codex:A"), []);
  assert.equal(edited.get("claude:B"), "다른 세션 초안");
});

test("disabled or corrupt browser storage keeps drafts usable in memory", () => {
  const drafts = new DraftStore({ getItem() { return "broken"; }, setItem() { throw new Error("denied"); } });
  drafts.set("key", "input"); assert.equal(drafts.get("key"), "input");
});

test("open tabs preserve each other's drafts and attachments and can clear a legacy draft", () => {
  const attachment = { name: "화면.png", path: "/tmp/waga-proof/화면.png" };
  const storage = new Map([["waga.drafts.v1", JSON.stringify([["codex:A", "이전 초안", [attachment]]])]]);
  const api = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
  const left = new DraftStore(api), right = new DraftStore(api);
  left.set("codex:A", "수정한 초안");
  right.set("claude:B", "다른 초안");
  assert.deepEqual(new DraftStore(api).getFiles("codex:A"), [attachment]);
  right.setFiles("codex:A", []);
  assert.equal(left.get("codex:A"), "수정한 초안");
  left.delete("codex:A");
  const reloaded = new DraftStore(api);
  assert.equal(reloaded.get("codex:A"), undefined);
  assert.deepEqual(reloaded.getFiles("codex:A"), []);
  assert.equal(reloaded.get("claude:B"), "다른 초안");
});
