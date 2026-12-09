// Re-export of the durable job status reader (JobRun rows in the DB) so the
// admin page can show the latest run even after a restart or on a replica.
import type { JobStatus } from "@/lib/jobs";

export type { JobStatus as AdminJobStatus };

export async function readJobStatus(): Promise<JobStatus | null> {
  const { readJobStatus: read } = await import("@/lib/jobs");
  return read();
}
