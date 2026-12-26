export const PAGE_NAV_ITEMS = ["hosts", "keychain", "port-forwarding", "snippets", "known-hosts", "members", "logs"] as const;
export type PageNavItem = (typeof PAGE_NAV_ITEMS)[number];
export type NavItem = PageNavItem | "terminal";
export const isPageNav = (nav: unknown): nav is PageNavItem => (PAGE_NAV_ITEMS as readonly unknown[]).includes(nav);
