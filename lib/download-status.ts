import type { YtJobPublic } from "@/types/analysis";

// Only retry status reads. Resubmitting a POST could create a duplicate job.
export async function readDownloadStatus(jobId: string, cancelled: () => boolean): Promise<YtJobPublic> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    if (cancelled()) break;
    const response = await fetch(`/api/youtube/${encodeURIComponent(jobId)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
    }).catch(() => null);
    if (!response || response.status >= 500 || response.status === 408) continue;
    if (!response.ok) break;
    const job = await response.json().catch(() => null);
    if (job && ["starting", "downloading", "converting", "done", "error"].includes(job.status)) return job;
    break;
  }
  throw new Error("Download status unavailable");
}
