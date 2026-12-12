import {
  ChangeReview,
  ChangeReviewError,
  type ChangeReviewImage,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type ThreadId,
} from "@t3tools/contracts";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { createAttachmentId } from "../attachmentStore.ts";
import { SavedAgentReview } from "./agentReview.ts";

const SCREENSHOT_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

/** Barmaja: a thread's saved reviews, one JSON file per thread beside the attachments. */
export const StoredReviews = Schema.Struct({
  agent: Schema.NullOr(SavedAgentReview),
  generated: Schema.NullOr(ChangeReview),
});
export type StoredReviews = typeof StoredReviews.Type;
const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(StoredReviews));
const encodeStored = Schema.encodeSync(Schema.fromJsonString(StoredReviews));
export const EMPTY_STORED: StoredReviews = { agent: null, generated: null };

const storeFailure = (cause: unknown) =>
  new ChangeReviewError({ message: "The saved review could not be read or written.", cause });

const storePath = Effect.fn("ChangeReviewStore.storePath")(function* (
  storeDir: string,
  threadId: ThreadId,
) {
  const path = yield* Path.Path;
  const hash = yield* (yield* Digest.Digest).digestHex(
    Digest.sha256,
    new TextEncoder().encode(threadId),
  );
  return path.join(storeDir, `${hash.slice(0, 32)}.json`);
});

export const readStored = Effect.fn("ChangeReviewStore.read")(function* (
  storeDir: string,
  threadId: ThreadId,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const text = yield* fileSystem
    .readFileString(yield* storePath(storeDir, threadId))
    .pipe(Effect.option);
  return Option.match(text, {
    onNone: () => EMPTY_STORED,
    onSome: (value) => Option.getOrElse(decodeStored(value), () => EMPTY_STORED),
  });
});

/** Callers serialize writes per server, so one temp file per thread is enough. */
export const writeStored = Effect.fn("ChangeReviewStore.write")(function* (
  storeDir: string,
  threadId: ThreadId,
  stored: StoredReviews,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const file = yield* storePath(storeDir, threadId);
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
  if (!SCREENSHOT_EXTENSIONS.has(extension)) {
    return yield* failure(`The screenshot ${input.file} must be a PNG, JPEG, WebP or GIF file.`);
  }
  const info = yield* fileSystem
    .stat(source)
    .pipe(Effect.mapError(() => failure(`The screenshot ${input.file} could not be read.`)));
  if (info.type !== "File" || Number(info.size) > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
    return yield* failure(`The screenshot ${input.file} must be a file under 10 MB.`);
  }
  const attachmentId = createAttachmentId(input.threadId);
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
  return { attachmentId, alt: input.alt } satisfies ChangeReviewImage;
});
