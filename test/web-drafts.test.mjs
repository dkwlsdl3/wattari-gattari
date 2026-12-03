import assert from "node:assert/strict";
import test from "node:test";
import { DraftStore, ServerDraftStore } from "../src/web/drafts.mjs";

function browserStorage(initial = []) {
  const values = new Map(initial);
  return {
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

test("a late server restore preserves a draft already being edited and saves against the loaded revision", async () => {
  const loading = Promise.withResolvers();
  const writes = [];
  const drafts = new ServerDraftStore({
    read: () => loading.promise,
    write: async (id, revision, text) => {
      writes.push({ id, revision, text });
      return { revision: "saved-revision" };
    },
    changed() {},
  });
  drafts.load("codex:A", "");
  drafts.set("codex:A", "입력 중인 초안");
  assert.equal(drafts.status("codex:A"), "");
  loading.resolve({ revision: "loaded-revision", text: "서버의 이전 초안" });
  await loading.promise;
  await drafts.flush("codex:A");
  assert.equal(drafts.get("codex:A"), "입력 중인 초안");
  assert.deepEqual(writes, [{ id: "codex:A", revision: "loaded-revision", text: "입력 중인 초안" }]);
  assert.equal(drafts.hasUnsaved(), false);
});

test("drafts survive page reload and remain isolated by work step and native recipient", () => {
  const api = browserStorage();
  const first = new DraftStore(api);
  const longDraft = "A에게 보낼 내용 🙂\n".repeat(1800) + "끝";
  first.set("flow:edit:claude:A", longDraft); first.set("flow:edit:codex:B", "B에게 보낼 내용");
  const reloaded = new DraftStore(api);
  assert.equal(reloaded.get("flow:edit:claude:A"), longDraft); assert.equal(reloaded.get("flow:edit:codex:B"), "B에게 보낼 내용");
  assert.equal(reloaded.get("flow:verify:claude:A"), undefined);
  reloaded.delete("flow:edit:claude:A"); assert.equal(new DraftStore(api).get("flow:edit:claude:A"), undefined);
});

test("attachments survive an empty text draft, reload and editing another recipient", () => {
  const api = browserStorage([["waga.drafts.v1", JSON.stringify([["codex:A", "이전 초안"]])]]);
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
  const api = browserStorage([["waga.drafts.v1", JSON.stringify([["codex:A", "이전 초안", [attachment]]])]]);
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

test("retains the 100 most recently saved drafts across tabs without reviving evicted legacy rows", () => {
  const attachment = { name: "old.png", path: "/tmp/waga-proof/old.png" };
  const api = browserStorage([["waga.drafts.v1", JSON.stringify([["legacy", "", [attachment]]])]]);
  const left = new DraftStore(api), right = new DraftStore(api);
  for (let index = 0; index < 99; index++) left.set(`recipient-${index}`, `draft-${index}`);
  left.set("recipient-0", "updated");
  right.set("newest", "new draft");
  assert.deepEqual(left.getFiles("legacy"), []);
  right.set("last", "another draft");
  const reload = new DraftStore(api);
  assert.deepEqual(reload.getFiles("legacy"), []);
  assert.equal(reload.get("recipient-0"), "updated");
  assert.equal(reload.get("recipient-1"), undefined);
  assert.equal(reload.get("last"), "another draft");
  assert.equal(api.length, 102); // Legacy bundle and its tombstone, plus 100 active drafts.
});
