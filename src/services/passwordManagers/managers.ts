// The password managers Voltius can import from. Kept apart from api.ts, which talks to Rust.

export type PmManager = "onepassword" | "bitwarden" | "protonpass";
export const PM_MANAGERS: readonly PmManager[] = ["onepassword", "bitwarden", "protonpass"];
export const PM_NAMES: Record<PmManager, string> = {
  onepassword: "1Password",
  bitwarden: "Bitwarden",
  protonpass: "Proton Pass",
};
/** The managers Voltius unlocks with a password the user types; the others unlock in their own CLI. */
export type PmPasswordManager = Extract<PmManager, "bitwarden">;
export const unlocksHere = (m: PmManager): m is PmPasswordManager => m === "bitwarden";
