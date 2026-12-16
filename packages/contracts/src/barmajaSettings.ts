import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { PortSchema } from "./baseSchemas.ts";

export const client = {
  pinchZoomEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  forkSyncWarningsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  middleClickAutoscrollEnabled: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
};

export const server = {
  // Barmaja: Change review (panel, PR buttons, palette entry, agent save tool) is opt-in.
  changeReviewEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // Barmaja: a loopback port that serves only the standalone change review page; null is off.
  changeReviewPagePort: Schema.NullOr(PortSchema).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  // Barmaja: the page's address on the phone, such as a tailnet URL, shown as a QR code.
  changeReviewPhoneAddress: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
};

export const patch = {
  changeReviewEnabled: Schema.optionalKey(Schema.Boolean),
  changeReviewPagePort: Schema.optionalKey(Schema.NullOr(PortSchema)),
  changeReviewPhoneAddress: Schema.optionalKey(Schema.String),
};
