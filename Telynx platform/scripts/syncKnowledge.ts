import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { listFiles } from "../src/prompts/compose.js";
import { APPLY, loadEnv, ROOT, run, say, telnyx } from "./lib/cli.js";

const CONFIG = join(ROOT, "config/knowledge.json");
const POLL_MS = 3000;
const MAX_POLLS = 60;

const configSchema = z.object({
  sourceFolder: z.string(),
  upload: z.array(z.string()).min(1),
  websites: z.array(z.string()),
  sources: z.array(z.object({ file: z.string(), sha256: z.string() })),
});

const hashFile = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

run(async () => {
  const config = configSchema.parse(JSON.parse(readFileSync(CONFIG, "utf-8")));
  const folder = join(ROOT, config.sourceFolder);

  if (existsSync(folder)) {
    const current = listFiles(folder, /\.(pdf|docx?|txt|md)$/i).map((file) => ({ file, sha256: hashFile(join(folder, file)) }));
    if (process.argv.includes("--reviewed")) {
      writeFileSync(CONFIG, `${JSON.stringify({ ...config, sources: current }, null, 2)}\n`, "utf-8");
      say(`Marked ${current.length} Knowledge Bank files as reviewed.`);
    } else {
      const known = new Map(config.sources.map((entry) => [entry.file, entry.sha256]));
      const changed = current.filter((entry) => known.get(entry.file) !== entry.sha256);
      for (const { file } of changed) say(`${known.has(file) ? "Changed" : "New"} in Knowledge Bank: ${file}`);
      if (changed.length > 0) {
        say("Update the files in knowledge/ if needed, then run: npm run sync:knowledge -- --reviewed\n");
      }
    }
  }

  say("Files for Cara:");
  for (const file of config.upload) say(`  ${file} (${readFileSync(join(ROOT, file)).length.toLocaleString("en")} bytes)`);
  if (!APPLY) {
    say("\nPreview only. Nothing was uploaded. To upload: npm run sync:knowledge -- --apply");
    return;
  }

  const env = loadEnv(["TELNYX_API_KEY"]);
  const bucket = env.TELNYX_KNOWLEDGE_BUCKET;
  for (const file of config.upload) {
    const signed = await telnyx<{ content?: { presigned_url?: string }; data?: { presigned_url?: string } }>(
      env,
      "POST",
      `/storage/buckets/${encodeURIComponent(bucket)}/${encodeURIComponent(basename(file))}/presigned_url`,
      { ttl: 300 }
    );
    const url = signed.content?.presigned_url ?? signed.data?.presigned_url;
    if (!url) throw new Error("Telnyx returned no upload address.");
    const upload = await fetch(url, { method: "PUT", body: readFileSync(join(ROOT, file)) });
    if (!upload.ok) {
      throw new Error(`${file} was not uploaded (${upload.status}). Does the bucket "${bucket}" exist under Storage in the Telnyx portal?`);
    }
    say(`Uploaded ${file}`);
  }

  const task = await telnyx<{ data: { task_id: string } }>(env, "POST", "/ai/embeddings", {
    bucket_name: bucket,
    document_chunk_size: 1024,
    document_chunk_overlap_size: 128,
    embedding_model: "intfloat/multilingual-e5-large",
  });
  for (let poll = 0; poll < MAX_POLLS; poll += 1) {
    const { data } = await telnyx<{ data: { status: string } }>(env, "GET", `/ai/embeddings/${task.data.task_id}`);
    if (data.status === "success") return say("Cara can now use these files.");
    if (data.status === "failure" || data.status === "partial_success") {
      throw new Error(`Telnyx could not process every file (${data.status}).`);
    }
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
  throw new Error("Telnyx is still processing the files. Check Storage in the Telnyx portal.");
});
