import { renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { useVaultStore } from "@/stores/vaultStore";
import { useSingleVaultSelection } from "./useSingleVaultSelection";

test("a_synced_selection_of_several_vaults_keeps_only_the_one_the_header_shows", () => {
  useVaultStore.setState({ selectedVaultIds: ["personal", "team-vault"] });
  renderHook(() => useSingleVaultSelection());
  expect(useVaultStore.getState().selectedVaultIds).toEqual(["personal"]);
});

test("a_single_selection_is_left_alone", () => {
  useVaultStore.setState({ selectedVaultIds: ["team-vault"] });
  renderHook(() => useSingleVaultSelection());
  expect(useVaultStore.getState().selectedVaultIds).toEqual(["team-vault"]);
});
