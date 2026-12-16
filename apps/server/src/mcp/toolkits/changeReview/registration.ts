import * as Handlers from "./handlers.ts";
import { ChangeReviewToolkit } from "./tools.ts";

export const registration = [ChangeReviewToolkit, Handlers.layer] as const;

export const flags = (settings?: { readonly changeReviewEnabled: boolean }) => ({
  changeReview: settings?.changeReviewEnabled ?? false,
});
