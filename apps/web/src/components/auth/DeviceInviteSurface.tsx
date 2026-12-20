import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { connectPairing } from "../../connection/onboarding";
import { fetchSessionState, submitServerAuthCredential } from "../../environments/primary";
import { type DeviceInviteMachine, readDeviceInvite } from "../../lib/deviceInvite";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";

type MachineState =
  | { readonly phase: "waiting" | "connecting" | "connected" }
  | { readonly phase: "failed"; readonly message: string };

/** Where a scanned device code lands: connects this browser to every machine the code names. */
export function DeviceInviteSurface() {
  const gt = useGT();
  const m = useMessages();
  const pair = useAtomCommand(connectPairing, { reportFailure: false });
  const [machines] = useState(() => readDeviceInvite(new URL(window.location.href)));
  const [states, setStates] = useState<ReadonlyArray<MachineState>>(() =>
    machines.map(() => ({ phase: "waiting" })),
  );
  const [phase, setPhase] = useState<"confirm" | "connecting" | "done">("confirm");
  // A code for another machine alone still needs this page's own sign-in to be used.
  const [signedIn, setSignedIn] = useState(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- another code opened in this tab only changes the hash, so the page starts over with it
  useEffect(() => {
    const onHashChange = () => {
      if (readDeviceInvite(new URL(window.location.href)).length > 0) window.location.reload();
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const connect = async (machine: DeviceInviteMachine): Promise<MachineState> => {
    try {
      if (machine.host === null) {
        await submitServerAuthCredential(machine.token);
        return { phase: "connected" };
      }
      const result = await pair({ host: machine.host, pairingCode: machine.token });
      if (result._tag === "Success") return { phase: "connected" };
      throw squashAtomCommandFailure(result);
    } catch (error) {
      return {
        phase: "failed",
        message: errorDisplayMessage(error, m) ?? gt`It did not answer`,
      };
    }
  };
  const connectAll = async () => {
    setPhase("connecting");
    setStates(machines.map(() => ({ phase: "connecting" })));
    // The codes work once, so they do not stay in the address.
    window.history.replaceState(window.history.state, document.title, "/pair");
    const results = await Promise.all(
      machines.map(async (machine, index) => {
        const state = await connect(machine);
        setStates((current) => current.map((old, at) => (at === index ? state : old)));
        return state;
      }),
    );
    const authenticated = await fetchSessionState().then(
      (session) => session.authenticated,
      () => false,
    );
    setSignedIn(authenticated);
    if (authenticated && results.every((state) => state.phase === "connected")) {
      window.location.href = "/";
      return;
    }
    setPhase("done");
  };

  const needsOwnCode = !signedIn && states.every((state) => state.phase === "connected");
  return (
    <StandalonePage>
      <StandalonePageHeader
        title={
          phase === "confirm"
            ? gt`Connect this device?`
            : phase === "connecting"
              ? gt`Connecting…`
              : needsOwnCode
                ? gt`One more code to scan`
                : gt`Some machines did not connect`
        }
        description={
          phase === "done" && needsOwnCode
            ? gt`This device is not signed in to ${{ host: window.location.host }} yet. Scan the code of that machine too.`
            : phase === "done"
              ? gt`Make a new code on the other device to try them again.`
              : gt`It gets access to these machines. Continue only if you made this code.`
        }
      />
      <ul className="mt-5 divide-y divide-border/60 rounded-lg border border-border/70">
        {machines.map((machine, index) => {
          const state = states[index]!;
          return (
            <li key={machine.host ?? "own"} className="flex items-center gap-2.5 px-3 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-mono text-sm text-foreground">
                  {machine.host === null
                    ? window.location.host
                    : machine.host.replace(/^https?:\/\//, "")}
                </span>
                {state.phase === "failed" ? (
                  <span className="block text-xs text-destructive">{state.message}</span>
                ) : null}
              </span>
              {state.phase === "connecting" ? (
                <Spinner size="sm" />
              ) : state.phase === "connected" ? (
                <CheckIcon className="size-4 shrink-0 text-success" aria-label={gt`Connected`} />
              ) : state.phase === "failed" ? (
                <XIcon className="size-4 shrink-0 text-destructive" aria-label={gt`Failed`} />
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="mt-6 flex flex-wrap gap-2">
        {phase === "confirm" ? (
          <Button onClick={() => void connectAll()}>
            <T>Connect</T>
          </Button>
        ) : phase === "done" && signedIn ? (
          <Button onClick={() => (window.location.href = "/")}>
            <T>Open T3 Code</T>
          </Button>
        ) : null}
      </div>
    </StandalonePage>
  );
}
