import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { encodeMp3FromChannels, encodeWavFromChannels } from "../lib/audio/mp3-encoder";
import { startYouTubeJob } from "../lib/server/ytdlp";
import { jobs } from "../lib/server/jobs";

const tone = Float32Array.from({ length: 44100 }, (_, i) => Math.sin(i * 440 * 2 * Math.PI / 44100) / 2);

test("local MP3 encodes mono and stereo with the shipped WASM", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(readFileSync("public/vendor/mp3/mp3.wasm"), {
    headers: { "Content-Type": "application/wasm" },
  }));
  for (const channels of [[tone], [tone, tone]]) {
    const blob = await encodeMp3FromChannels(channels, 44100, 320);
    assert.equal(blob.type, "audio/mpeg");
    assert.ok(blob.size > 39000 && blob.size < 43000, String(blob.size));
  }
});

test("link converter rejects a skipped download with a successful exit code", { skip: !existsSync("bin/yt-dlp") }, async (t) => {
  const wav = Buffer.from(await encodeWavFromChannels([tone], 44100).arrayBuffer());
  const server = createServer((_, res) => {
    res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": wav.length });
    res.end(wav);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const job = await startYouTubeJob(`http://127.0.0.1:${addr.port}/tone.wav`, "fixture", "320", "mp3", true);

  t.after(() => {
    job.child?.kill();
    jobs.delete(job.id);
    rmSync(job.workdir, { recursive: true, force: true });
  });
  for (let i = 0; i < 300 && job.status !== "done" && job.status !== "error"; i++) await sleep(100);
  assert.equal(job.status, "error");
  assert.match(job.error ?? "", /No file was created/);
});
