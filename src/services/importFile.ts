import { clearStaged, stageContentFile, uploadPick } from "@/services/uploads";
import { openSystemDialog } from "@/services/systemDialog";
import { getPlatformSync } from "@/utils/platform";

export interface PickedImportFile {
  path: string;
  name: string;
  release(): Promise<void>;
}

const IMPORT_EXTENSIONS = ["csv", "tsv", "txt"];

function baseName(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

async function pickStaged(onStaging: () => void): Promise<PickedImportFile | null> {
  const [file] = await uploadPick();
  if (!file) return null;
  onStaging();
  const tid = crypto.randomUUID();
  try {
    const path = await stageContentFile(file, tid);
    return { path, name: file.name, release: () => clearStaged(tid) };
  } catch (e) {
    await clearStaged(tid);
    throw e;
  }
}

/** `onStaging` runs once a mobile pick starts being copied, which can take a while for a large file. */
export async function pickLocalFile(
  { extensions }: { extensions: string[] },
  onStaging: () => void = () => {},
): Promise<PickedImportFile | null> {
  const platform = getPlatformSync();
  if (platform === "android" || platform === "ios") return pickStaged(onStaging);
  const path = await openSystemDialog({ multiple: false, filters: [{ name: extensions.join(", "), extensions }] });
  if (typeof path !== "string") return null;
  return { path, name: baseName(path), release: async () => {} };
}

export const pickImportFile = (onStaging?: () => void) => pickLocalFile({ extensions: IMPORT_EXTENSIONS }, onStaging);
