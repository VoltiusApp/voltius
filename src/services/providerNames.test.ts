import { expect, test } from "vitest";
import { offeredProviders } from "./providerNames";

test("the operator's provider comes first, under the name they gave it", () => {
  const external_sign_in = ["github", "google", "oidc", "later"];
  expect(offeredProviders({ external_sign_in, oidc_name: " Acme " }).map((p) => p.name)).toEqual(["Acme", "Google", "GitHub"]);
  for (const oidc_name of [null, undefined, " ", 4]) {
    expect(offeredProviders({ external_sign_in, oidc_name })[0]).toEqual({ id: "oidc", name: "SSO" });
  }
  expect(offeredProviders({ external_sign_in, oidc_name: "x".repeat(99) })[0].name).toHaveLength(40);
  expect(offeredProviders({})).toEqual([]);
});
