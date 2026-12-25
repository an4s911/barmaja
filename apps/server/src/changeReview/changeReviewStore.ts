import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ChangeReview,
  ChangeReviewStart,
  ChangeReviewError,
  ChangeReviewProgress,
  ChangeReviewPullRequestRef,
  type ChangeReviewBox,
  type ChangeReviewImage,
} from "@t3tools/contracts/changeReview";
import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@t3tools/contracts/chatAttachment";
import {
  IMAGE_DIMENSIONS_HEADER_BYTES,
  readImageDimensions,
} from "@t3tools/shared/imageDimensions";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { createAttachmentId } from "../attachmentStore.ts";
import { SavedAgentReview } from "./agentReview.ts";

const SCREENSHOT_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const CLIP_EXTENSIONS = new Set([".mp4", ".webm"]);

/** Barmaja: one review's requests, comments and note as last sent to an agent. */
export const SentReviewFeedback = Schema.Struct({
  requests: Schema.Record(Schema.String, Schema.String),
  comments: Schema.Record(Schema.String, Schema.String),
  note: Schema.String,
});
export type SentReviewFeedback = typeof SentReviewFeedback.Type;

export const SentFeedback = Schema.Struct({
  /** `approved:<diff hash>` or `rejected:<diff hash>`, as last sent. */
  verdict: Schema.NullOr(Schema.String),
  /** Review id (its diff hash) → what was sent of its progress. */
  reviews: Schema.Record(Schema.String, SentReviewFeedback),
});
export type SentFeedback = typeof SentFeedback.Type;

/** Barmaja: what one source of a project's change review keeps between visits. */
export const StoredSource = Schema.Struct({
  agent: Schema.NullOr(SavedAgentReview),
  generated: Schema.NullOr(ChangeReview),
  /** Review id (its diff hash) → the reviewer's progress through it. */
  progress: Schema.Record(Schema.String, ChangeReviewProgress),
  /** The source's diff hash when it was approved; a new diff brings it back. */
  approvedDiffHash: Schema.NullOr(Schema.String),
  /** Barmaja: the same for a rejection; approval and rejection exclude each other. */
  rejectedDiffHash: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Barmaja: the feedback already sent to an agent; absent in state saved before it existed. */
  sent: Schema.optionalKey(SentFeedback),
  /** Barmaja: where a branch's review starts; set on its agent's first save. */
  start: Schema.optionalKey(ChangeReviewStart),
  /** Barmaja: the source's diff hash at the agent's last save; another one makes it outdated. */
  savedDiffHash: Schema.optionalKey(Schema.String),
});
export type StoredSource = typeof StoredSource.Type;

export const EMPTY_STORED_SOURCE: StoredSource = {
  agent: null,
  generated: null,
  progress: {},
  approvedDiffHash: null,
};

/** A project's change review: its sources' saved state and the PRs added to it. */
export const StoredProject = Schema.Struct({
  sources: Schema.Record(Schema.String, StoredSource),
  pullRequests: Schema.Array(
    Schema.Struct({ ...ChangeReviewPullRequestRef.fields, addedAt: Schema.String }),
  ),
  /** Where requests go when no thread is open beside the review. */
  requestThreadId: Schema.optionalKey(ThreadId),
});
export type StoredProject = typeof StoredProject.Type;
const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(StoredProject));
const encodeStored = Schema.encodeSync(Schema.fromJsonString(StoredProject));
export const EMPTY_STORED: StoredProject = { sources: {}, pullRequests: [] };

const storeFailure = (cause: unknown) =>
  new ChangeReviewError({ message: "The saved review could not be read or written.", cause });

const storePath = Effect.fn("ChangeReviewStore.storePath")(function* (
  storeDir: string,
  projectId: string,
) {
  const path = yield* Path.Path;
  const hash = yield* (yield* Digest.Digest).digestHex(
    Digest.sha256,
    new TextEncoder().encode(projectId),
  );
  return path.join(storeDir, `${hash.slice(0, 32)}.json`);
});

export const readStored = Effect.fn("ChangeReviewStore.read")(function* (
  storeDir: string,
  projectId: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const text = yield* fileSystem
    .readFileString(yield* storePath(storeDir, projectId))
    .pipe(Effect.option);
  return Option.match(text, {
    onNone: () => EMPTY_STORED,
    onSome: (value) => Option.getOrElse(decodeStored(value), () => EMPTY_STORED),
  });
});

/** Callers serialize writes per server, so one temp file per thread is enough. */
export const writeStored = Effect.fn("ChangeReviewStore.write")(function* (
  storeDir: string,
  projectId: string,
  stored: StoredProject,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const file = yield* storePath(storeDir, projectId);
  // Written beside and renamed over, so a crash never leaves half a review.
  const temporary = `${file}.tmp`;
  yield* fileSystem.makeDirectory(storeDir, { recursive: true });
  yield* fileSystem.writeFileString(temporary, encodeStored(stored));
  yield* fileSystem.rename(temporary, file);
}, Effect.mapError(storeFailure));

/** Copies an agent's screenshot into the thread's attachments; the agent's file stays. */
export const copyScreenshot = Effect.fn("ChangeReviewStore.copyScreenshot")(function* (input: {
  readonly attachmentsDir: string;
  readonly threadId: ThreadId;
  readonly cwd: string | undefined;
  readonly file: string;
  readonly alt: string;
  readonly box?: ChangeReviewBox | undefined;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const failure = (message: string) => new ChangeReviewError({ message });
  const source = path.isAbsolute(input.file)
    ? input.file
    : input.cwd === undefined
      ? undefined
      : path.resolve(input.cwd, input.file);
  const extension = path.extname(input.file).toLowerCase();
  if (source === undefined) {
    return yield* failure(`Give an absolute path for the screenshot ${input.file}.`);
  }
  const clip = CLIP_EXTENSIONS.has(extension);
  if (!SCREENSHOT_EXTENSIONS.has(extension) && !clip) {
    return yield* failure(
      `The screenshot ${input.file} must be a PNG, JPEG, WebP or GIF image, or an MP4 or WebM recording.`,
    );
  }
  const info = yield* fileSystem
    .stat(source)
    .pipe(Effect.mapError(() => failure(`The screenshot ${input.file} could not be read.`)));
  if (info.type !== "File" || Number(info.size) > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
    return yield* failure(`The screenshot ${input.file} must be a file under 10 MB.`);
  }
  const header = clip
    ? Option.none()
    : yield* fileSystem.open(source).pipe(
        Effect.flatMap((file) => file.readAlloc(IMAGE_DIMENSIONS_HEADER_BYTES)),
        Effect.scoped,
        Effect.option,
      );
  const size = Option.flatten(header).pipe(
    Option.flatMap((bytes) => Option.fromNullishOr(readImageDimensions(bytes))),
    Option.getOrNull,
  );
  // Only image ids resolve without a suffix; a recording keeps its extension in its id.
  const attachmentId = createAttachmentId(input.threadId, clip ? extension.slice(1) : undefined);
  if (attachmentId === null) return yield* failure("The screenshot could not be stored.");
  yield* fileSystem
    .makeDirectory(input.attachmentsDir, { recursive: true })
    .pipe(Effect.mapError(storeFailure));
  yield* fileSystem
    .copyFile(
      source,
      path.join(
        input.attachmentsDir,
        `${attachmentId}${extension === ".jpeg" ? ".jpg" : extension}`,
      ),
    )
    .pipe(Effect.mapError(storeFailure));
  return {
    attachmentId,
    alt: input.alt,
    ...(size === null ? {} : { width: size.width, height: size.height }),
    ...(input.box === undefined ? {} : { box: input.box }),
    ...(clip ? { clip: true as const } : {}),
  } satisfies ChangeReviewImage;
});
