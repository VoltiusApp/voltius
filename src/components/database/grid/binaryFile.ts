// Loading and saving binary cell values from/to files.
import { writeFileBytes } from "@/lib/database/files";
import { saveSystemDialog } from "@/services/systemDialog";
import { MAX_BINARY_FILE_BYTES } from "./cellValues";

export class FileTooLargeError extends Error {
  constructor() {
    super("File exceeds " + MAX_BINARY_FILE_BYTES + " bytes");
  }
}

/** Opens the file chooser and reads the chosen file. Resolves null when cancelled. */
export function pickBinaryFile(): Promise<Uint8Array | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.addEventListener("cancel", () => resolve(null));
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      if (file.size > MAX_BINARY_FILE_BYTES) return reject(new FileTooLargeError());
      file.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject);
    });
    input.click();
  });
}

/** Asks for a path and writes the bytes. Resolves false when the dialog was cancelled. */
export async function saveBinaryFile(bytes: Uint8Array, name: string): Promise<boolean> {
  const path = await saveSystemDialog({ defaultPath: name });
  if (!path) return false;
  await writeFileBytes(path, bytes);
  return true;
}
