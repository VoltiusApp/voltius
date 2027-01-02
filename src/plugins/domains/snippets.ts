import type { Snippet, SnippetFormData } from "@/types";
import type { RunTarget } from "@/services/sftpTarget";
import type { SequencePreview, SequencePrompt, SequenceRunResult } from "@/services/snippetSequence";
import type { PluginObjectPlacement, PluginSnippet, PluginSnippetInput, PluginSnippetRunResult, PluginSnippetTargetRef } from "../api";
import type { NoExtra } from "../objectFields";
import { SNIPPET } from "../objectTables";
import { checkRefiled, type Placement } from "./folders";
import { vaultOf } from "./vaultOf";

export interface SnippetPorts {
  /**
   * The Snippets page loads this store itself, so a headless read of it on a
   * cold app reports an empty list — "this vault has no snippets" for a vault
   * full of them. Every read here hydrates first.
   */
  hydrate(): Promise<void>;
  list(): Snippet[];
  create(data: SnippetFormData): Promise<Snippet>;
  update(id: string, data: SnippetFormData): Promise<void>;
  remove(id: string): Promise<void>;
  isTeamVault(vaultId: string): boolean;
  /** Where a snippet goes, or a refusal. */
  place(input: PluginObjectPlacement): Promise<Placement>;
  /** Whether a snippet can run on this host; false for an id that matches none. */
  isShellHost(connectionId: string): boolean;
  /** Resolve target references to the engine's RunTargets. `unknown` names the
   *  references that matched nothing, so the caller can refuse by name. */
  resolveTargets(refs: PluginSnippetTargetRef[]): { targets: RunTarget[]; unknown: string[] };
  /** The app's own sequence engine. Returns "prompting" when user variables are
   *  still unfilled after `variables` is applied. */
  run(
    snippet: Snippet,
    targets: RunTarget[],
    onPrompt: (p: SequencePrompt) => void,
    variables?: Record<string, string>,
  ): Promise<SequenceRunResult | "prompting">;
  /** The steps a run would execute per target, resolved but not executed. */
  preview(
    snippet: Snippet,
    targets: RunTarget[],
    variables?: Record<string, string>,
  ): SequencePreview;
}

const project = (s: Snippet): NoExtra<PluginSnippet, ReturnType<typeof SNIPPET.view>> => SNIPPET.view(s);

export function createSnippetsAPI(ports: SnippetPorts) {
  const find = async (id: string): Promise<Snippet> => {
    await ports.hydrate();
    const found = ports.list().find((s) => s.id === id);
    if (!found) throw new Error(`Snippet "${id}" not found`);
    return found;
  };

  /** Refused on the object's OWN vault, the way every other write verb does:
   *  rewriting a team record changes it for every teammate. */
  const refuseTeam = (s: Snippet, verb: string): void => {
    if (ports.isTeamVault(vaultOf(s))) {
      throw new Error(`Snippet "${s.name}" is in a team vault and cannot be ${verb} from here`);
    }
  };

  /** A name the patch does not mention is left alone; one it blanks is refused. */
  const checkInput = (input: Partial<PluginSnippetInput>): void => {
    if (input.name !== undefined && !input.name.trim()) {
      throw new Error("A snippet name cannot be empty");
    }
  };

  /** The record to save, with its saved hosts checked and tied to their vault as the form does. */
  const formFrom = (base: Snippet | null, input: Partial<PluginSnippetInput>): SnippetFormData => {
    const form = SNIPPET.merge(base, input);
    if (!input.targets) return form;
    const { connection_ids, tags } = input.targets;
    // A host deleted since it was saved must not block the other changes.
    const unknown = connection_ids.filter((id) => !base?.targets?.connection_ids.includes(id) && !ports.isShellHost(id));
    if (unknown.length > 0) throw new Error(`Not a host a snippet can run on: ${unknown.join(", ")}`);
    const vault_id = vaultOf(form);
    return { ...form, targets: { ...input.targets, tags: tags.map((tag) => ({ ...tag, vault_id: tag.vault_id ?? vault_id })) } };
  };

  return {
    list: async (): Promise<PluginSnippet[]> => {
      await ports.hydrate();
      return ports.list().map(project);
    },

    create: async (input: PluginSnippetInput): Promise<PluginSnippet> => {
      if (!input.name?.trim()) throw new Error("A snippet name cannot be empty");
      checkInput(input);
      const placed = { ...input, ...(await ports.place(input)) };
      return project(await ports.create(formFrom(null, placed)));
    },

    update: async (id: string, patch: Partial<PluginSnippetInput>): Promise<void> => {
      const current = await find(id);
      refuseTeam(current, "changed");
      checkInput(patch);
      const form = formFrom(current, patch);
      await checkRefiled(ports.place, current, form);
      await ports.update(id, form);
    },

    delete: async (id: string): Promise<void> => {
      refuseTeam(await find(id), "deleted");
      await ports.remove(id);
    },

    run: async (input: {
      snippetId: string;
      targets: PluginSnippetTargetRef[];
      variables?: Record<string, string>;
      dryRun?: boolean;
    }): Promise<PluginSnippetRunResult> => {
      const snippet = await find(input.snippetId);
      const { targets, unknown } = ports.resolveTargets(input.targets ?? []);
      if (unknown.length > 0) throw new Error(`No session or connection for: ${unknown.join(", ")}`);
      if (targets.length === 0) throw new Error("No targets given");

      if (input.dryRun) {
        const preview = ports.preview(snippet, targets, input.variables);
        return {
          targets: [],
          flatten_errors: preview.errors,
          opened_session_ids: [],
          steps: preview.targets,
        };
      }

      // The engine prompts for user variables it still lacks. There is no UI on
      // this path, so a prompt is a refusal naming what is missing — never a
      // modal nobody is there to answer.
      let missing: string[] = [];
      const outcome = await ports.run(
        snippet,
        targets,
        (p) => {
          // The prompt's initialValues already carry the caller's variables, so
          // a user var absent from them is one nobody supplied.
          missing = p.userVars.filter((v) => p.initialValues[v.name] === undefined).map((v) => v.name);
          if (missing.length === 0) missing = p.userVars.map((v) => v.name);
        },
        input.variables,
      );
      if (outcome === "prompting") {
        throw new Error(`Missing variables: ${missing.join(", ")}. Pass them in \`variables\`.`);
      }
      return {
        targets: outcome.targets.map((t) => ({ label: t.label, ok: t.ok, error: t.error })),
        flatten_errors: outcome.flattenErrors,
        opened_session_ids: outcome.openedSessionIds ?? [],
      };
    },
  };
}

export type SnippetsAPI = ReturnType<typeof createSnippetsAPI>;
