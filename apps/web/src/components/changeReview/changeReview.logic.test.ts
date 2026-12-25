import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type ChangeReview,
  changeReviewStepKeys,
  UNDESCRIBED_CHANGE_REVIEW_STEP_ID,
} from "@t3tools/contracts/changeReview";
import { describe, expect, it } from "vite-plus/test";

import {
  buildReviewRequestMessage,
  currentPosition,
  EMPTY_CHANGE_REVIEW_SESSION,
  FINISH_POSITION,
  hasFeedback,
  hunkRows,
  linesSkippedBefore,
  partCodeBlocks,
  plainText,
  splitMarkedText,
  splitTerms,
  MINOR_STEP_ID,
  reviewSteps,
  viewKey,
  visit,
} from "./changeReview.logic";

const hunk = (id: string, additions: number) => ({
  id,
  header: "@@ -1 +1 @@",
  lines: "+x",
  additions,
  deletions: 0,
});

const review: ChangeReview = {
  projectId: ProjectId.make("project-1"),
  sourceKey: "branch:feature/yearly",
  diffHash: "abc",
  generatedAt: "2026-12-12T00:00:00.000Z",
  source: "model",
  title: "Yearly prices",
  files: [
    {
      path: "src/price.ts",
      status: "modified",
      additions: 3,
      deletions: 0,
      hunks: [hunk("h1", 1), hunk("h2", 2)],
    },
    { path: "logo.png", status: "modified", additions: 0, deletions: 0, binary: true, hunks: [] },
  ],
  changes: [
    {
      id: "c1",
      kind: "logic",
      title: "Added yearly prices",
      why: "So customers can pay yearly.",
      details: [],
      parts: [{ title: "Yearly price", before: "", after: "", hunkIds: ["h1"] }],
    },
    {
      id: "c2",
      kind: "visual",
      title: "Updated logo.png",
      why: "",
      details: [],
      parts: [{ title: "logo.png", before: "", after: "", hunkIds: [] }],
    },
    {
      id: "c3",
      kind: "minor",
      title: "Renamed a constant",
      why: "",
      details: [],
      parts: [{ title: "Rename", before: "", after: "", hunkIds: ["h2"] }],
    },
  ],
};

describe("change review position", () => {
  it("gathers minor changes into one last step and keeps their text", () => {
    const steps = reviewSteps(review);
    expect(steps.map((step) => step.id)).toEqual(["c1", "c2", MINOR_STEP_ID]);
    expect(steps.at(-1)?.members).toEqual([review.changes[2]]);
  });

  it("gathers files the saved review does not describe into one step after minor changes", () => {
    const undescribed = { ...review.changes[0]!, id: "c9", undescribed: true };
    const steps = reviewSteps({ ...review, changes: [undescribed, ...review.changes] });
    expect(steps.map((step) => step.id)).toEqual([
      "c1",
      "c2",
      MINOR_STEP_ID,
      UNDESCRIBED_CHANGE_REVIEW_STEP_ID,
    ]);
    expect(steps.at(-1)?.members).toEqual([undescribed]);
    expect(changeReviewStepKeys([undescribed, ...review.changes])).toEqual(
      steps.map((step) => step.id),
    );
  });

  it("falls back to the first step when the saved one no longer exists", () => {
    expect(currentPosition(review, { ...EMPTY_CHANGE_REVIEW_SESSION, position: "c3" })).toBe("c1");
    expect(
      currentPosition(review, { ...EMPTY_CHANGE_REVIEW_SESSION, position: MINOR_STEP_ID }),
    ).toBe(MINOR_STEP_ID);
    expect(
      currentPosition(review, { ...EMPTY_CHANGE_REVIEW_SESSION, position: FINISH_POSITION }),
    ).toBe(FINISH_POSITION);
  });
});

describe("partCodeBlocks", () => {
  it("groups a part's hunks by file and names hunkless files by path", () => {
    const [first] = review.changes;
    expect(
      partCodeBlocks(review.files, first!.parts[0]!).map((block) => [
        block.file.path,
        block.hunks.map((item) => item.id),
        block.additions,
      ]),
    ).toEqual([["src/price.ts", ["h1"], 1]]);
    expect(
      partCodeBlocks(review.files, review.changes[1]!.parts[0]!).map((block) => block.file.path),
    ).toEqual(["logo.png"]);
  });
});

describe("hunkRows", () => {
  it("numbers old and new lines from the header and counts the gap to the next hunk", () => {
    const first = {
      ...hunk("h1", 1),
      header: "@@ -10,3 +10,3 @@ function price()",
      lines: " a\n-b\n+c\n d",
    };
    expect(hunkRows(first).map((row) => [row.kind, row.oldLine, row.newLine])).toEqual([
      ["context", 10, 10],
      ["delete", 11, null],
      ["add", null, 11],
      ["context", 12, 12],
    ]);
    const second = { ...hunk("h2", 1), header: "@@ -40,2 +40,3 @@" };
    expect(linesSkippedBefore(undefined, first)).toBe(9);
    expect(linesSkippedBefore(first, second)).toBe(27);
  });
});

describe("splitMarkedText", () => {
  it("marks «named» terms and leaves stray or empty markers as plain text", () => {
    expect(splitMarkedText("Adds a «Between moves» field «")).toEqual([
      { text: "Adds a ", marked: false },
      { text: "Between moves", marked: true },
      { text: " field «", marked: false },
    ]);
    expect(splitMarkedText("Tap «i» or «»")).toEqual([
      { text: "Tap ", marked: false },
      { text: "i", marked: true },
      { text: " or «»", marked: false },
    ]);
    expect(plainText("Tap the «i» on «Plank»")).toBe("Tap the i on Plank");
  });
});

describe("splitTerms", () => {
  it("matches whole terms in any case, longest first, and leaves the rest as text", () => {
    const owes = { term: "Owes", meaning: "who owes you money" };
    const owesTab = { term: "Owes tab", meaning: "the bar button" };
    expect(splitTerms("Hold the owes tab; Owesome stays plain.", [owes, owesTab])).toEqual([
      { text: "Hold the " },
      { text: "owes tab", term: owesTab },
      { text: "; Owesome stays plain." },
    ]);
    expect(splitTerms("Nothing here", [])).toEqual([{ text: "Nothing here" }]);
  });
});

describe("hasFeedback", () => {
  it("counts a request, a comment or a note", () => {
    expect(hasFeedback({ ...EMPTY_CHANGE_REVIEW_SESSION, note: "Thanks!" })).toBe(true);
  });

  it("has no feedback for an empty session", () => {
    expect(hasFeedback(EMPTY_CHANGE_REVIEW_SESSION)).toBe(false);
  });

  it("marks an updated change unviewed until it is visited again", () => {
    const viewed = {
      ...EMPTY_CHANGE_REVIEW_SESSION,
      ...visit(review, EMPTY_CHANGE_REVIEW_SESSION, "c1"),
    };
    const updated: ChangeReview = {
      ...review,
      changes: review.changes.map((change) =>
        change.id === "c1"
          ? { ...change, updates: { count: 1, lastAt: review.generatedAt } }
          : change,
      ),
    };
    const step = reviewSteps(updated).find((candidate) => candidate.id === "c1");
    expect(step && viewed.viewed.includes(viewKey(step))).toBe(false);
    expect(visit(updated, viewed, "c1").viewed).toEqual(["c1", "c1@1"]);
  });
});

describe("buildReviewRequestMessage", () => {
  it("targets the same exact source once for both tools and keeps update instructions", () => {
    const source = {
      key: "branch:feature/yearly",
      kind: "branch",
      name: "feature/yearly",
      branch: "feature/yearly",
      worktreePath: "/work/yearly",
      files: 1,
      additions: 1,
      deletions: 0,
      uncommitted: false,
      review: "none",
      steps: 0,
      unviewed: 0,
      approved: false,
    } as const;
    const write = buildReviewRequestMessage(source, "write");
    const update = buildReviewRequestMessage(source, "update");
    for (const message of [write, update]) {
      expect(message).toContain("Source `branch:feature/yearly`");
      expect(message.split("feature/yearly")).toHaveLength(2);
      expect(message).not.toContain("/work/yearly");
      expect(message).toContain("`t3_change_review_read` then `t3_change_review_save`");
    }
    expect(write).toContain("screenshots for visual changes");
    expect(update).toContain("resend an existing change with its ID");
  });
});
