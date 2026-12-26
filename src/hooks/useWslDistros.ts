import { useEffect, useState } from "react";
import { wslListDistros } from "@/services/sftp";

/** This machine's WSL distros; empty off Windows. */
export function useWslDistros(): string[] {
  const [distros, setDistros] = useState<string[]>([]);
  useEffect(() => { wslListDistros().then(setDistros).catch(() => {}); }, []);
  return distros;
}
