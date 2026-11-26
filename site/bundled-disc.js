import {read, write} from "./storage.js";

// Each verified part uses its own transaction so a refresh or a dropped connection
// can resume the download. Game checkpoints use a separate object store.
export async function prepareDisc(db, disc, progress) {
  const {size, partSize, hashes} = disc;
  if (!(size > 0 && partSize > 0 && hashes?.length === Math.ceil(size / partSize))) {
    throw Error("Invalid disc manifest. Reload to check for an update.");
  }
  const parts = new Array(hashes.length);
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
      try { bytes = await read(db, "discs", key); } catch {}
      if (bytes instanceof Uint8Array && bytes.byteLength === expected) {
        stored += expected;
      } else {
        const res = await fetch(new URL(hash + ".bin",disc.url));
        if (!res.ok) throw Error("Disc download interrupted. Tap Try again to resume.");
        bytes = new Uint8Array(await res.arrayBuffer());
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
        if (bytes.byteLength !== expected || Array.from(digest,b=>b.toString(16).padStart(2,"0")).join("") !== hash) {
          throw Error("Part of the download was incomplete. Tap Try again to resume.");
        }
        downloaded += expected;
        if (writeBudget >= expected) {
          writeBudget -= expected;
          try { await write(db, "discs", key, bytes); stored += expected; }
          catch { writeBudget = 0; }
        }
      }
      parts[i] = bytes;
      ready += expected;
      if (!failed) progress({ready, size, downloaded, stored});
    }
  }
  try {
    await Promise.all([loadParts(),loadParts(),loadParts()]);
  } catch (error) {
    failed = true;
    throw error;
  }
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
