import test from "node:test";
import assert from "node:assert/strict";
import { readDownloadStatus } from "../lib/download-status";

test("a temporary gateway failure resumes the same job without creating another", async (t) => {
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "/api/youtube/job");
    assert.equal(init.method ?? "GET", "GET");
    return ++reads === 1 ? new Response(null, { status: 502 }) : Response.json({ status: "done" });
  });
  assert.equal((await readDownloadStatus("job", () => false)).status, "done");
  assert.equal(reads, 2);
});

test("stop on cancellation, expired jobs and invalid status responses", async (t) => {
  let reads = 0;
  t.mock.method(globalThis, "fetch", async () =>
    ++reads === 1 ? new Response(null, { status: 404 }) : Response.json({ status: "unknown" }));
  for (const cancelled of [true, false, false]) {
    await assert.rejects(readDownloadStatus("job", () => cancelled));
  }
  assert.equal(reads, 2);
});
