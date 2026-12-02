import type { Profile } from "@/lib/database/client";
import type { SavedConnection } from "@/lib/database/profiles";
import type { LibraryMeta } from "../meta";
import type { FormDraft } from "./draft";

export interface SectionProps {
  draft: FormDraft;
  editing: SavedConnection | null;
  update: (patch: Partial<FormDraft>) => void;
  updateProfile: (patch: Partial<Profile>) => void;
  updateMeta: (patch: Partial<LibraryMeta>) => void;
  /** Reports a problem in the form's status line. */
  onError: (message: string) => void;
}
