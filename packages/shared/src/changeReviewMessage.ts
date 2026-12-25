import type { ChangeReviewSource } from "@t3tools/contracts/changeReview";

export function reviewHeading(
  source: Pick<ChangeReviewSource, "key" | "kind" | "branch" | "pullRequest">,
  status: string,
) {
  const detail =
    source.kind === "main" && source.branch && source.branch !== source.key
      ? ` · default branch \`${source.branch}\``
      : source.pullRequest
        ? ` · ${source.pullRequest.title}`
        : "";
  return `**Change Review · ${status}**  \nSource \`${source.key}\`${detail}`;
}

export function reviewQuote(label: string, text: string) {
  return `**${label}**\n\n${text
    .split(/\r\n?|\n/)
    .map((line) => `> ${line}`)
    .join("\n")}`;
}
