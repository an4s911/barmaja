import { msg } from "gt-react";

export const barmajaSettings = [
  {
    id: "change-review",
    title: msg("Change review"),
    to: "/settings/barmaja",
    scope: "environment-defaults",
    searchTerms: [msg("change review review changes approve request changes pull request")],
  },
  {
    id: "change-review-page-port",
    title: msg("Change review page port"),
    to: "/settings/barmaja",
    scope: "environment-defaults",
    searchTerms: [msg("standalone loopback localhost tailnet")],
  },
  {
    id: "change-review-phone-address",
    title: msg("Change review phone address"),
    to: "/settings/barmaja",
    scope: "environment-defaults",
    searchTerms: [msg("mobile QR code URL tailnet")],
  },
  {
    id: "pinch-zoom",
    title: msg("Pinch to zoom"),
    to: "/settings/barmaja",
    searchTerms: [msg("touchpad trackpad gesture magnify zoom in place grain")],
  },
  {
    id: "middle-click-autoscroll",
    title: msg("Middle-click autoscroll"),
    to: "/settings/barmaja",
    searchTerms: [msg("mouse wheel button scroll threads timeline browser pages pan")],
  },
  {
    id: "fork-sync-warnings",
    title: msg("Sync warnings"),
    to: "/settings/barmaja",
    searchTerms: [msg("fork upstream merge conflict update yellow dot")],
  },
] as const;
