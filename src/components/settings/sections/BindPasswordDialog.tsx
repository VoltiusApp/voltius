import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { usePasswordPrompt } from "@/hooks/usePasswordPrompt";
import { AdaptiveDialog } from "@/components/shared/AdaptiveDialog";
import { ErrorMsg, Input, SubmitBtn } from "@/components/layout/authParts";

/** `onSubmit` resolves to null when done, or to the error to show. */
export function BindPasswordDialog({ title, body, onSubmit, onClose }: {
  title: string;
  body: string;
  onSubmit: (password: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const passwordPrompt = usePasswordPrompt();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError((await onSubmit(passwordPrompt.read(password))) ?? "");
    setLoading(false);
  };

  return (
    <AdaptiveDialog onClose={onClose} title={title} subtitle={body} className="w-80 p-5 flex flex-col gap-4">
      <form onSubmit={submit} className="space-y-2">
        <Input type="password" placeholder={passwordPrompt.placeholder} value={password}
          onChange={setPassword} autoFocus />
        <ErrorMsg msg={error} />
        <SubmitBtn loading={loading} label={t("settings.account.sessionSecurity.systemAuth.confirm")} />
      </form>
    </AdaptiveDialog>
  );
}
