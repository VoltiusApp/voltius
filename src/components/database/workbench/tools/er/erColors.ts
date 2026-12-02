// Colors of the entity-relationship drawings: the ER diagram tool and a table's
// relations view. Theme tokens only. The hover border token is fully
// transparent in some themes, so outlines use the regular border token and
// foreign key lines the dim text color.
export const ER_COLORS = {
  edge: "var(--t-text-dim)",
  lit: "var(--t-accent)",
  nodeBorder: "var(--t-border)",
  nodeFill: "var(--t-bg-card)",
} as const;
