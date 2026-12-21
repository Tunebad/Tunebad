import { after, NextResponse } from "next/server";
import { warmDownloaders } from "@/lib/server/backends";

export async function GET() {
  // Keep the function alive until both bounded health checks finish.
  after(warmDownloaders);
  return new NextResponse(null, { status: 204 });
}
