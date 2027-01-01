// Files a desktop hands over by URL: a drop, or a copy made in a file manager. The runtime lets
// the app read what the user dropped or pasted, whatever `capabilities.fs.read` declares.

import { readFile } from "fs/promises";

const IMAGE_TYPES: Record<string, string> = {
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

function localPath(url: string): string {
  const path = decodeURIComponent(new URL(url).pathname);
  return /^\/[A-Za-z]:/.test(path) ? path.slice(1) : path;
}

/** The files at `urls`, in order, and the names of those that could not be read. */
export async function readLocalFiles(urls: readonly string[], types: readonly string[] = []) {
  const files: File[] = [];
  const failed: string[] = [];
  for (const [index, url] of urls.entries()) {
    const path = localPath(url);
    const name = path.split(/[/\\]/).pop() || "file";
    const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
    try {
      const bytes = await readFile(path);
      files.push(new File([bytes], name, { type: types[index] || IMAGE_TYPES[extension] || "" }));
    } catch {
      failed.push(name);
    }
  }
  return { files, failed };
}
