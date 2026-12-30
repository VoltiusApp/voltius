import type { PageNavItem } from "@/stores/navItems";
import { PORT_FORWARDING_ICON } from "@/lib/conceptIcons";

/** Every page, for the tabs and the command palette. The name is `layout.nav.<id>`. */
export const PAGES: Record<PageNavItem, { icon: string; keywords: string[] }> = {
  hosts: { icon: "lucide:server", keywords: ["server", "connection", "ssh"] },
  keychain: { icon: "lucide:key-round", keywords: ["key", "identity", "password", "credential"] },
  "port-forwarding": { icon: PORT_FORWARDING_ICON, keywords: ["tunnel", "forward", "port", "proxy"] },
  snippets: { icon: "lucide:braces", keywords: ["command", "script", "macro"] },
  "known-hosts": { icon: "lucide:fingerprint-pattern", keywords: ["known", "hosts", "fingerprint", "trust", "security"] },
  members: { icon: "lucide:users-round", keywords: ["team", "members", "people", "invite", "manage", "roles"] },
  logs: { icon: "lucide:scroll-text", keywords: ["log", "debug", "console", "output", "trace"] },
};
