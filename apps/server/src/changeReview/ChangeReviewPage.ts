// oxlint-disable effecttsgo/node-builtin-import -- hands raw sockets from a second listener to the app's own Node HTTP server
import type * as NodeHttp from "node:http";
import * as NodeNet from "node:net";

import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as ServerSettings from "../serverSettings.ts";

/**
 * Barmaja: the standalone change review page gets a loopback port of its own, so a tailnet port
 * (`tailscale serve`) can map to it. Its connections go to the same HTTP server as the app's, so
 * the API, sign-in and WebSocket are the app's own; only its pages are limited to `/review`.
 */

export const PAGE_PATH = "/review";

const pageSockets = new WeakSet<object>();
let appServer: NodeHttp.Server | undefined;

/** Keeps the server the app listens on, which the page port hands its connections to. */
export const attachAppServer = <S extends NodeHttp.Server>(server: S): S => {
  appServer = server;
  return server;
};

/** Whether the request came in on the change review page's port. */
export const isPageRequest = (request: HttpServerRequest.HttpServerRequest) =>
  pageSockets.has(NodeHttpServerRequest.toIncomingMessage(request).socket);

// Signing in a new phone happens on /pair, which then returns to the review.
const PAGE_PATHS = [PAGE_PATH, "/pair"];

/** A page of the app other than the review, which the page's port sends to the review instead. */
export const isOutsidePage = (pathname: string) =>
  !PAGE_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));

const listen = (port: number) =>
  Effect.callback<NodeNet.Server, Error>((resume) => {
    const listener = NodeNet.createServer((socket) => {
      if (appServer === undefined) {
        socket.destroy();
        return;
      }
      pageSockets.add(socket);
      appServer.emit("connection", socket);
    });
    listener.once("error", (error) => resume(Effect.fail(error)));
    listener.listen(port, "127.0.0.1", () => resume(Effect.succeed(listener)));
  });

const close = (listener: NodeNet.Server) =>
  Effect.callback<void>((resume) => {
    listener.close(() => resume(Effect.void));
  });

/** Opens the page's port while Change review is on and a port is set, and follows Settings. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const changes = yield* settings.subscribeChanges;
    const current = yield* settings.getSettings.pipe(Effect.option);
    let open: { readonly port: number; readonly listener: NodeNet.Server } | null = null;
    const apply = Effect.fn("ChangeReviewPage.apply")(function* (port: number | null) {
      if (open !== null && open.port === port) return;
      if (open !== null) {
        yield* close(open.listener);
        open = null;
      }
      if (port === null) return;
      const listener = yield* listen(port).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("The change review page port could not be opened", { port, cause }),
        ),
        Effect.option,
      );
      if (listener._tag === "Some") open = { port, listener: listener.value };
    });
    const wanted = (value: ServerSettingsValue) =>
      value.changeReviewEnabled ? value.changeReviewPagePort : null;
    yield* Stream.concat(
      current._tag === "Some" ? Stream.make(current.value) : Stream.empty,
      changes,
    ).pipe(Stream.map(wanted), Stream.changes, Stream.runForEach(apply), Effect.forkScoped);
    yield* Effect.addFinalizer(() => (open === null ? Effect.void : close(open.listener)));
  }),
);
