import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";

const MAX_CONCURRENT = 2;
const TIMEOUT_MS = 5 * 60 * 1000;
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;
let active = 0;

// No shell is used. Slots are released only after the child actually exits,
// even when cancellation or a timeout has requested termination.
const compressVideo = (inputPath, outputPath, { signal, timeoutMs = TIMEOUT_MS, spawnProcess = spawn, inputFormat } = {}) => {
    if (signal?.aborted || active >= MAX_CONCURRENT) return Promise.resolve(null);
    active++;
    return new Promise((resolve) => {
        let child;
        let ended = false;
        let cancelled = false;
        let timer;
        const finish = (result) => {
            if (ended) return;
            ended = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", stop);
            active--;
            resolve(result);
        };
        const stop = () => { cancelled = true; if (child && !ended) child.kill("SIGKILL"); };
        try {
            child = spawnProcess("ffmpeg", ["-v", "error", "-max_alloc", "268435456", "-threads", "2", "-protocol_whitelist", "file,pipe",
                ...(inputFormat ? ["-f", inputFormat] : []), ...(inputFormat === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []), "-i", inputPath,
                "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-crf", "28", "-c:a", "aac", "-b:a", "128k",
                "-movflags", "+faststart", "-fs", String(MAX_OUTPUT_BYTES), "-y", outputPath],
            { shell: false, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
            child.stderr?.resume();
            child.once("error", () => { if (!child.pid) finish(null); else cancelled = true; });
            child.once("close", async (code) => {
                if (cancelled || code !== 0) return finish(null);
                // FFmpeg may exit successfully after reaching -fs; reject outputs
                // near the cap rather than silently publishing a truncated file.
                try { finish((await stat(outputPath)).size < MAX_OUTPUT_BYTES * 0.99 ? outputPath : null); }
                catch { finish(null); }
            });
            signal?.addEventListener("abort", stop, { once: true });
            timer = setTimeout(stop, timeoutMs);
            if (signal?.aborted) stop();
        } catch { finish(null); }
    });
};
export { compressVideo, MAX_CONCURRENT, TIMEOUT_MS, MAX_OUTPUT_BYTES };
