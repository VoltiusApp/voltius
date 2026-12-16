import { Fragment, type ReactNode } from "react";
import type { Step, StepStatus } from "./types";
import { getStepTextClass } from "./utils";

export function ConnectionSteps({ steps, authPrompt }: { steps: Step[]; authPrompt?: ReactNode }) {
  // One shared middle column, as wide as the widest row (12rem to 22rem): every icon lines up and the group stays
  // centred. An auth prompt spans all three columns, so it keeps the full width of the overlay.
  return (
    <div className="grid w-full grid-cols-[1fr_fit-content(22rem)_1fr] gap-y-1 text-left">
      {steps.map((step) => (
        <Fragment key={step.id}>
          <div
            aria-current={step.status === "active" ? "step" : undefined}
            className={`col-start-2 flex items-center gap-3 min-h-10 min-w-[min(12rem,100%)] transition-opacity duration-200 ${
              step.status === "pending" ? "opacity-25" : "opacity-100"
            }`}
          >
            <StepIcon status={step.status} />
            <div className="min-w-0">
              <span className={`text-sm ${getStepTextClass(step.status)}`}>{step.label}</span>
              {step.detail && step.status !== "pending" && (
                <p className="text-text-muted text-xs truncate">{step.detail}</p>
              )}
            </div>
          </div>
          {step.id === "authenticating" && authPrompt && <div className="col-span-full">{authPrompt}</div>}
        </Fragment>
      ))}
    </div>
  );
}

function StepIcon({ status }: { status: StepStatus }) {
  if (status === "done") {
    return (
      <div className="w-5 h-5 rounded-full bg-status-online/15 flex items-center justify-center shrink-0">
        <svg width="9" height="9" viewBox="0 0 10 8" fill="none" stroke="#22c55e" strokeWidth="2">
          <polyline points="1,4 4,7 9,1" />
        </svg>
      </div>
    );
  }
  if (status === "active") {
    return <div className="w-5 h-5 rounded-full border-2 border-accent/30 border-t-accent shrink-0 animate-spin" />;
  }
  if (status === "error") {
    return (
      <div className="w-5 h-5 rounded-full bg-status-error/15 flex items-center justify-center shrink-0">
        <svg width="9" height="9" viewBox="0 0 10 10" stroke="#ef4444" strokeWidth="2">
          <line x1="2" y1="2" x2="8" y2="8" />
          <line x1="8" y1="2" x2="2" y2="8" />
        </svg>
      </div>
    );
  }
  return <div className="w-5 h-5 rounded-full border border-border/50 shrink-0" />;
}
