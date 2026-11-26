import {log, errorText} from "./log.js";
import {read, write} from "./storage.js";

// Each verified part uses its own transaction so a refresh or a dropped connection
// can resume the download. Game checkpoints use a separate object store.
export async function prepareDisc(db, disc, progress) {
  const {size, partSize, hashes} = disc;
  if (!(size > 0 && partSize > 0 && hashes?.length === Math.ceil(size / partSize))) {
    throw Error("Invalid disc manifest. Reload to check for an update.");
  }
  log("info", "Preparing disc", {bytes:size, parts:hashes.length});
  const parts = new Array(hashes.length);
  let reportedReadError = false;
  let reportedWriteError = false;
  let downloadStarted = false;
  let progressQuarter = 0;
  let next = 0, ready = 0, downloaded = 0, stored = 0, failed = false;
  // Leave room for manual and automatic checkpoints on the same origin.
  let writeBudget = Infinity;
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (estimate?.quota) writeBudget = Math.max(0, estimate.quota - (estimate.usage || 0) - 32 * 1024 * 1024);
  } catch {}
  async function loadParts() {
    while (!failed && next < hashes.length) {
      const i = next++;
      const hash = hashes[i];
      const expected = Math.min(partSize, size - i * partSize);
      const key = ["part", hash];
      let bytes;
      try { bytes = await read(db, "discs", key); }
      catch (err) {
        if (!reportedReadError) log("warn", "Disc cache read failed", {part:i+1, error:errorText(err)});
        reportedReadError = true;
      }
      if (bytes instanceof Uint8Array && bytes.byteLength === expected) {
        stored += expected;
      } else {
        if (!downloadStarted) {
          downloadStarted = true;
          log("info", "Downloading missing disc data", {firstPart:i+1});
        }
        const res = await fetch(new URL(hash + ".bin",disc.url));
        if (!res.ok) throw Error("Disc part " + (i+1) + " download failed (HTTP " + res.status + "). Tap Try again to resume.");
        bytes = new Uint8Array(await res.arrayBuffer());
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
        if (bytes.byteLength !== expected || Array.from(digest,b=>b.toString(16).padStart(2,"0")).join("") !== hash) {
          throw Error("Disc part " + (i+1) + " failed verification. Tap Try again to resume.");
        }
        downloaded += expected;
        if (writeBudget >= expected) {
          writeBudget -= expected;
          try { await write(db, "discs", key, bytes); stored += expected; }
          catch (err) {
            if (!reportedWriteError) log("warn", "Disc cache write failed", {part:i+1, error:errorText(err)});
            reportedWriteError = true;
            writeBudget = 0;
          }
        }
      }
      parts[i] = bytes;
      ready += expected;
      if (!failed) {
        const quarter = Math.floor(4 * ready / size);
        if (quarter > progressQuarter && quarter < 4) {
          log("debug", "Disc preparation progress", {readyBytes:ready, totalBytes:size, downloadedBytes:downloaded});
          progressQuarter = quarter;
        }
        progress({ready, size, downloaded, stored});
      }
    }
  }
  try {
    await Promise.all([loadParts(),loadParts(),loadParts()]);
  } catch (error) {
    failed = true;
    throw error;
  }
  log(stored < size ? "warn" : "info", "Disc ready", {
    cachedBytes:size-downloaded, downloadedBytes:downloaded, storedBytes:stored, totalBytes:size
  });
  return {parts, size, partSize};
}

// The core seeks within a read-only disc file. A read copies only the requested
// bytes into WASM, even when a read spans two parts of the compressed image.
export function mountDisc(fs, filename, disc) {
  const node = fs.create("/" + filename, 0o444);
  node.usedBytes = disc.size;
  node.stream_ops = {...node.stream_ops, read(stream, buffer, offset, length, position) {
    const count = Math.max(0, Math.min(length, disc.size - position));
    let copied = 0;
    while (copied < count) {
      const absolute = position + copied;
      const part = disc.parts[Math.floor(absolute / disc.partSize)];
      const start = absolute % disc.partSize;
      const take = Math.min(count - copied, part.byteLength - start);
      buffer.set(part.subarray(start, start + take), offset + copied);
      copied += take;
    }
    return count;
  }};
}
