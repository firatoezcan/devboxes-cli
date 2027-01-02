export const endedRunStatuses = ["succeeded", "failed", "cancelled", "paused"] as const;

export const activeRunStatuses = ["queued", "running"] as const;

export const unendedRunStatuses = [...activeRunStatuses, "cancel_requested"] as const;

export const runStatuses = [...unendedRunStatuses, ...endedRunStatuses] as const;

export type RunStatus = (typeof runStatuses)[number];

export const reviewStatuses = [
  "starting",
  "not_started",
  "reviewing",
  "working",
  "person_working",
  "waiting_for_checks",
  "ready",
  "held",
  "stuck",
  "merged",
  "closed",
  "passed",
  "handed_off",
] as const;

export type ReviewStatus = (typeof reviewStatuses)[number];

export const reviewWaitingStatuses = [
  "starting",
  "reviewing",
  "working",
  "person_working",
] as const satisfies readonly ReviewStatus[];

export const reviewStepRoleLabels = {
  review: "Check by devboxes",
  work_turn: "Work on the pull request",
} as const;

export type ReviewStepRole = keyof typeof reviewStepRoleLabels;

export const isHandedOffStep = (
  review: { readonly status: ReviewStatus; readonly steps: readonly unknown[] } | null | undefined,
  stepIndex: number,
) => review?.status === "stuck" && stepIndex === review.steps.length - 1;

export const reviewReasonText = (handoffReason: string | null) =>
  handoffReason?.replace(/^[A-Z][A-Z_]*: /, "") ?? null;

export const leftToPerson = (
  review:
    | { readonly status: ReviewStatus; readonly handoffReason: string | null }
    | null
    | undefined,
) =>
  review?.status === "ready" && !/^(REVIEW|CHECKS)_PASSED: /.test(review.handoffReason ?? "")
    ? reviewReasonText(review.handoffReason)
    : null;

export const checksUnreadableText =
  "devboxes can't read this pull request's checks with this access token, so it won't merge it. Look at them on GitHub and merge there.";

export const workUnchangedCode = "WORK_UNCHANGED";

export const runReviewLine = (
  review:
    | {
        readonly status: ReviewStatus;
        readonly reviews: boolean;
        readonly merges: boolean;
        readonly handoffReason: string | null;
        readonly steps: readonly {
          readonly role: ReviewStepRole;
          readonly status?: RunStatus;
        }[];
      }
    | null
    | undefined,
): string | null => {
  if (!review) return null;
  const why = reviewReasonText(review.handoffReason);
  const paused = review.steps.at(-1)?.status === "paused";
  const checked = review.reviews ? "devboxes checked the work" : null;
  const then = review.merges ? ", then devboxes merges it" : "";
  switch (review.status) {
    case "starting": {
      const line = review.reviews
        ? `About to check the work${then}`
        : "Waiting for the pull request's checks";
      return why ? `${line}. The last try failed: ${why}` : line;
    }
    case "not_started":
      return why && `devboxes didn't check the work: ${why}`;
    case "reviewing":
      return paused ? `${reviewStepRoleLabels.review} paused` : `Checking the work${then}`;
    case "working":
      return paused
        ? `${reviewStepRoleLabels.work_turn} paused`
        : `Working on the pull request${then}`;
    case "person_working":
      return `Waiting for the continued work to finish${then}`;
    case "waiting_for_checks":
      return `Waiting for the pull request's checks${then}`;
    case "ready":
      return leftToPerson(review) ?? checked;
    case "held":
      return why ?? "devboxes won't merge the pull request.";
    case "stuck":
      return review.handoffReason?.startsWith(`${workUnchangedCode}: `)
        ? "devboxes left the code as it is."
        : (why ?? "devboxes stopped and needs a person.");
    case "merged":
      return "Merged";
    case "closed":
      return "The Review ended when the pull request closed";
    case "passed":
      return checked;
    case "handed_off":
      return why ?? "devboxes stopped and needs a person.";
  }
};

export const unpassedChecks = ({
  failingChecks,
  checksNotRun,
}: {
  readonly failingChecks: readonly string[];
  readonly checksNotRun: readonly string[];
}) => ({
  failed: failingChecks.filter((name) => !checksNotRun.includes(name)),
  notRun: failingChecks.filter((name) => checksNotRun.includes(name)),
});

type Created = { readonly createdAt: string | Date };

export const byCreatedAt = (left: Created, right: Created) =>
  new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime();

type ReviewStepOf<Run> = Run extends {
  readonly review?: { readonly steps: readonly (infer Step)[] } | null;
}
  ? Step
  : never;

export const latestExecutionOf = <
  Run extends Created & {
    readonly review?: { readonly steps: readonly Created[] } | null;
  },
>(
  runs: readonly Run[] | undefined,
  match?: (execution: Run | ReviewStepOf<Run>) => boolean,
): Run | ReviewStepOf<Run> | undefined => {
  let latest: Run | ReviewStepOf<Run> | undefined;
  for (const run of runs ?? []) {
    if ((!match || match(run)) && (!latest || byCreatedAt(latest, run) <= 0)) latest = run;
    for (const step of (run.review?.steps ?? []) as readonly ReviewStepOf<Run>[]) {
      if ((!match || match(step)) && (!latest || byCreatedAt(latest, step) <= 0)) latest = step;
    }
  }
  return latest;
};
